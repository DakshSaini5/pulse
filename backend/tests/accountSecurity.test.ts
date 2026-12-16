import request from 'supertest';
import * as bcrypt from 'bcryptjs';
import * as jwt from 'jsonwebtoken';
import app from '../src/index';
import { prisma } from '../src/db';
import * as accountSecurityUtils from '../src/utils/accountSecurity';
import {
  reserveOTPCooldown,
  createOTPChallenge,
  verifyAndConsumeOTP,
  recordFailedLogin,
  resetAccountLockout,
  normalizeEmail,
  encodeOTPScope,
  computeOTPDigest,
  MAX_OTP_ATTEMPTS,
  OTP_COOLDOWN_SECONDS,
} from '../src/utils/accountSecurity';

describe('Phase 3 Security Corrections & Verification', () => {
  jest.setTimeout(45000);

  let ipCounter = 1;
  const nextIp = () => `198.51.100.${ipCounter++ % 250 + 1}`;

  const testEmail = `sec_final_${Date.now()}@example.com`;
  const testMobile = `+91988${Math.floor(1000000 + Math.random() * 9000000)}`;
  let testUserId: string;
  let testUserToken: string;

  const testUserBEmail = `sec_user_b_${Date.now()}@example.com`;
  const testUserBMobile = `+91989${Math.floor(1000000 + Math.random() * 9000000)}`;
  let testUserBId: string;
  let testUserBToken: string;

  beforeAll(async () => {
    // Clean up any test leftovers
    await prisma.accountLockout.deleteMany({ where: { identifier: { contains: 'sec_' } } });
    await prisma.oTPVerification.deleteMany({ where: { email: { contains: 'sec_' } } });
    await prisma.user.deleteMany({ where: { email: { contains: 'sec_' } } });

    // Seed User A with strong password
    const passwordHash = await bcrypt.hash('CanonicalSecurePass123!', 10);
    const userA = await prisma.user.create({
      data: {
        name: 'Final Security Test User A',
        email: testEmail,
        mobileNumber: testMobile,
        passwordHash,
        role: 'USER',
        authProvider: 'EMAIL',
      },
    });
    testUserId = userA.id;

    testUserToken = jwt.sign(
      { id: userA.id, email: userA.email, role: userA.role, v: 1, purpose: 'access' },
      process.env.JWT_SECRET!,
      { expiresIn: '1h' }
    );

    // Seed User B (peer / attacker user)
    const userB = await prisma.user.create({
      data: {
        name: 'Final Security Test User B',
        email: testUserBEmail,
        mobileNumber: testUserBMobile,
        passwordHash,
        role: 'USER',
        authProvider: 'EMAIL',
      },
    });
    testUserBId = userB.id;

    testUserBToken = jwt.sign(
      { id: userB.id, email: userB.email, role: userB.role, v: 1, purpose: 'access' },
      process.env.JWT_SECRET!,
      { expiresIn: '1h' }
    );
  });

  afterAll(async () => {
    await prisma.accountLockout.deleteMany({ where: { identifier: { contains: 'sec_' } } });
    await prisma.oTPVerification.deleteMany({ where: { email: { contains: 'sec_' } } });
    await prisma.user.deleteMany({ where: { email: { contains: 'sec_' } } });
  });

  describe('Finding 1: Atomic OTP Cooldown Reservation (TOCTOU Defense)', () => {
    const raceEmail = `sec_race_${Date.now()}@example.com`;

    afterEach(async () => {
      await prisma.accountLockout.deleteMany({ where: { identifier: { contains: raceEmail } } });
      await prisma.oTPVerification.deleteMany({ where: { email: { contains: raceEmail } } });
    });

    it('should allow exactly ONE reservation among 10 concurrent requests to PostgreSQL', async () => {
      // 10 concurrent reservation attempts for the same email and purpose
      const promises = Array.from({ length: 10 }).map(() =>
        reserveOTPCooldown(raceEmail, 'REGISTRATION', 60)
      );

      const results = await Promise.all(promises);

      const allowed = results.filter((r) => r.allowed);
      const rejected = results.filter((r) => !r.allowed);

      // Exactly ONE must succeed
      expect(allowed.length).toBe(1);
      // Exactly 9 must be rejected
      expect(rejected.length).toBe(9);

      // All rejected results must return retryAfterSeconds
      for (const rej of rejected) {
        expect(rej.retryAfterSeconds).toBeGreaterThan(0);
        expect(rej.retryAfterSeconds).toBeLessThanOrEqual(60);
      }
    });

    it('should reject a subsequent request during an active cooldown', async () => {
      const first = await reserveOTPCooldown(raceEmail, 'REGISTRATION', 60);
      expect(first.allowed).toBe(true);

      const second = await reserveOTPCooldown(raceEmail, 'REGISTRATION', 60);
      expect(second.allowed).toBe(false);
      expect(second.retryAfterSeconds).toBeGreaterThan(0);
    });

    it('should maintain independent cooldowns for distinct purposes', async () => {
      // Reserve cooldown for REGISTRATION
      const regRes = await reserveOTPCooldown(raceEmail, 'REGISTRATION', 60);
      expect(regRes.allowed).toBe(true);

      // PASSWORD_RESET for the same email must have its own independent cooldown
      const resetRes = await reserveOTPCooldown(raceEmail, 'PASSWORD_RESET', 60);
      expect(resetRes.allowed).toBe(true);

      // EMAIL_CHANGE for the same email must also be independent
      const changeRes = await reserveOTPCooldown(raceEmail, 'EMAIL_CHANGE', 60);
      expect(changeRes.allowed).toBe(true);

      // But a second REGISTRATION attempt must still be blocked
      const regRes2 = await reserveOTPCooldown(raceEmail, 'REGISTRATION', 60);
      expect(regRes2.allowed).toBe(false);
    });

    it('should persist cooldown state even after OTP challenge is deleted', async () => {
      const code = '123456';
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

      // 1. Reserve cooldown
      const reserved = await reserveOTPCooldown(raceEmail, 'REGISTRATION', 60);
      expect(reserved.allowed).toBe(true);

      // 2. Create challenge
      const challenge = await createOTPChallenge(raceEmail, code, expiresAt, 'REGISTRATION');

      // 3. Delete challenge (simulating failed delivery or consumption or 5 bad guesses)
      await prisma.oTPVerification.deleteMany({ where: { id: challenge.id } });

      // 4. Cooldown reservation attempt must STILL be blocked
      const attempt = await reserveOTPCooldown(raceEmail, 'REGISTRATION', 60);
      expect(attempt.allowed).toBe(false);
      expect(attempt.retryAfterSeconds).toBeGreaterThan(0);
    });
  });

  describe('Finding 2: Login Account Enumeration Protection', () => {
    const unknownEmail = `sec_unknown_${Date.now()}@example.com`;
    const unknownMobile = '+919123456789';

    it('should return identical 401 status and body for unknown email vs incorrect password on existing user', async () => {
      const unknownRes = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', nextIp())
        .send({ identifier: unknownEmail, password: 'ArbitraryWrongPassword1!' });

      const existingRes = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', nextIp())
        .send({ identifier: testEmail, password: 'ArbitraryWrongPassword1!' });

      expect(unknownRes.status).toBe(401);
      expect(existingRes.status).toBe(401);

      expect(unknownRes.body.message).toBe('Invalid identifier or password.');
      expect(existingRes.body.message).toBe('Invalid identifier or password.');

      // Neither response must leak Retry-After or account existence
      expect(unknownRes.headers['retry-after']).toBeUndefined();
      expect(existingRes.headers['retry-after']).toBeUndefined();
    });

    it('should return identical 401 status and body for unknown mobile number', async () => {
      const res = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', nextIp())
        .send({ identifier: unknownMobile, password: 'ArbitraryWrongPassword1!' });

      expect(res.status).toBe(401);
      expect(res.body.message).toBe('Invalid identifier or password.');
      expect(res.headers['retry-after']).toBeUndefined();
    });

    it('should NOT return 429 or disclose existence after repeated failed attempts against registered user', async () => {
      // Send 6 failed attempts against registered user
      for (let i = 0; i < 6; i++) {
        const res = await request(app)
          .post('/api/auth/login')
          .set('X-Forwarded-For', nextIp())
          .send({ identifier: testEmail, password: 'WrongPassword99!' });

        expect(res.status).toBe(401);
        expect(res.body.message).toBe('Invalid identifier or password.');
        expect(res.headers['retry-after']).toBeUndefined();
      }
    });
  });

  describe('Finding 3: Account Denial-of-Service Elimination & Legitimate Login Resilience', () => {
    it('should allow legitimate user to log in immediately with correct password despite previous failed attempts', async () => {
      const canonicalId = `user:${testUserId}`;

      // Simulate an attacker sending 8 failed attempts from rotating IPs
      for (let i = 0; i < 8; i++) {
        await request(app)
          .post('/api/auth/login')
          .set('X-Forwarded-For', nextIp())
          .send({ identifier: testEmail, password: 'AttackerWrongPassword!' });
      }

      // Legitimate user arrives with correct password: must succeed with 200 and issue token!
      const validRes = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', nextIp())
        .send({ identifier: testEmail, password: 'CanonicalSecurePass123!' });

      expect(validRes.status).toBe(200);
      expect(validRes.body.token).toBeDefined();
      expect(validRes.body.user.email).toBe(testEmail);

      // Audit tracking row should be reset
      const tracking = await prisma.accountLockout.findUnique({
        where: { identifier: canonicalId }
      });
      expect(tracking).toBeNull();
    });

    it('should allow legitimate user to log in via mobile number after failed attempts via email', async () => {
      // 5 failed attempts via email
      for (let i = 0; i < 5; i++) {
        await request(app)
          .post('/api/auth/login')
          .set('X-Forwarded-For', nextIp())
          .send({ identifier: testEmail, password: 'WrongPassword99!' });
      }

      // Legitimate user logs in with mobile number and correct password
      const validRes = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', nextIp())
        .send({ identifier: testMobile, password: 'CanonicalSecurePass123!' });

      expect(validRes.status).toBe(200);
      expect(validRes.body.token).toBeDefined();
    });
  });

  describe('Finding 4 & SEC-06: Email Change User-Binding & Atomic Transaction Safety', () => {
    it('should request email-change OTP bound to User A and enforce atomic cooldown', async () => {
      const emailA = `sec_dest_a_${Date.now()}@example.com`;

      // User A requests email change to emailA
      const firstRes = await request(app)
        .post('/api/user/request-email-change')
        .set('Authorization', `Bearer ${testUserToken}`)
        .send({ newEmail: emailA });

      expect(firstRes.status).toBe(200);
      expect(firstRes.body.message).toContain('Verification code sent');

      // Retrieve the generated challenge to verify user-bound scope format
      const scopedEmail = encodeOTPScope(emailA, 'EMAIL_CHANGE', testUserId);
      expect(scopedEmail).toBe(`EMAIL_CHANGE:${testUserId}:${normalizeEmail(emailA)}`);

      const challenge = await prisma.oTPVerification.findFirst({
        where: { email: scopedEmail }
      });
      expect(challenge).not.toBeNull();

      // Second request immediately is rejected with 429 cooldown
      const secondRes = await request(app)
        .post('/api/user/request-email-change')
        .set('Authorization', `Bearer ${testUserToken}`)
        .send({ newEmail: emailA });

      expect(secondRes.status).toBe(429);
      expect(secondRes.body.message).toContain('Please wait');

      // Clean up
      await prisma.accountLockout.deleteMany({ where: { identifier: { contains: emailA } } });
      await prisma.oTPVerification.deleteMany({ where: { email: { contains: emailA } } });
    });

    it('should PREVENT User B from confirming or consuming User A email-change OTP, then allow User A to confirm', async () => {
      const emailShared = `sec_dest_shared_${Date.now()}@example.com`;

      let capturedPlaintextCode = '';
      const originalCreateOTPChallenge = accountSecurityUtils.createOTPChallenge;
      const createSpy = jest.spyOn(accountSecurityUtils, 'createOTPChallenge').mockImplementation(
        async (email, code, expiresAt, purpose, userId) => {
          capturedPlaintextCode = code;
          return originalCreateOTPChallenge(email, code, expiresAt, purpose, userId);
        }
      );

      // 1. User A requests email change
      const reqRes = await request(app)
        .post('/api/user/request-email-change')
        .set('Authorization', `Bearer ${testUserToken}`)
        .send({ newEmail: emailShared });
      createSpy.mockRestore();
      expect(reqRes.status).toBe(200);
      expect(capturedPlaintextCode).toMatch(/^\d{6}$/);

      // 2. Verify the OTP stored in DB is the HMAC-SHA-256 digest (not plaintext)
      const scopedEmail = encodeOTPScope(emailShared, 'EMAIL_CHANGE', testUserId);
      const challenge = await prisma.oTPVerification.findFirst({
        where: { email: scopedEmail }
      });
      expect(challenge).not.toBeNull();
      const expectedDigest = computeOTPDigest(capturedPlaintextCode, scopedEmail);
      expect(challenge!.code).toBe(expectedDigest);
      const code = capturedPlaintextCode;

      // 3. User B attempts to confirm using User A's destination email and code
      const hijackRes = await request(app)
        .post('/api/user/confirm-email-change')
        .set('Authorization', `Bearer ${testUserBToken}`)
        .send({ newEmail: emailShared, code });

      // Must fail with 400
      expect(hijackRes.status).toBe(400);
      expect(hijackRes.body.message).toBe('Invalid or expired verification code.');

      // User B email must NOT be changed
      const userBInDb = await prisma.user.findUnique({ where: { id: testUserBId } });
      expect(userBInDb!.email).toBe(testUserBEmail);

      // User A OTP challenge must still exist untouched
      const challengeStillExists = await prisma.oTPVerification.findFirst({
        where: { email: scopedEmail }
      });
      expect(challengeStillExists).not.toBeNull();
      expect(challengeStillExists!.code).toBe(expectedDigest);

      // 4. Now User A confirms using their own token and code: must succeed!
      const userAConfirm = await request(app)
        .post('/api/user/confirm-email-change')
        .set('Authorization', `Bearer ${testUserToken}`)
        .send({ newEmail: emailShared, code });

      expect(userAConfirm.status).toBe(200);
      expect(userAConfirm.body.message).toBe('Email address updated successfully.');
      expect(userAConfirm.body.user.email).toBe(emailShared);

      // User A in DB has new email
      const userAInDb = await prisma.user.findUnique({ where: { id: testUserId } });
      expect(userAInDb!.email).toBe(emailShared);

      // OTP is now consumed
      const consumedChallenge = await prisma.oTPVerification.findFirst({
        where: { email: scopedEmail }
      });
      expect(consumedChallenge).toBeNull();

      // Reset User A email back to testEmail
      await prisma.user.update({
        where: { id: testUserId },
        data: { email: testEmail }
      });
      await prisma.accountLockout.deleteMany({ where: { identifier: { contains: emailShared } } });
    });

    it('should ROLL BACK OTP consumption and return 409 when destination email is already claimed', async () => {
      const conflictCode = '654321';
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

      // Create challenge for User A attempting to change email to User B's registered email
      await createOTPChallenge(testUserBEmail, conflictCode, expiresAt, 'EMAIL_CHANGE', testUserId);

      // User A attempts to confirm change to testUserBEmail
      const conflictRes = await request(app)
        .post('/api/user/confirm-email-change')
        .set('Authorization', `Bearer ${testUserToken}`)
        .send({ newEmail: testUserBEmail, code: conflictCode });

      // Must return HTTP 409 Conflict
      expect(conflictRes.status).toBe(409);
      expect(conflictRes.body.message).toContain('already registered');

      // OTP consumption must be ROLLED BACK (challenge still exists in DB)
      const scopedEmail = encodeOTPScope(testUserBEmail, 'EMAIL_CHANGE', testUserId);
      const challenge = await prisma.oTPVerification.findFirst({
        where: { email: scopedEmail }
      });
      expect(challenge).not.toBeNull();
      expect(challenge!.code).toBe(computeOTPDigest(conflictCode, scopedEmail));
    });

    it('should ROLL BACK OTP consumption if user update transaction throws an unexpected error', async () => {
      const rollbackEmail = `sec_rollback_${Date.now()}@example.com`;
      const rollbackCode = '112233';
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

      // Create challenge
      await createOTPChallenge(rollbackEmail, rollbackCode, expiresAt, 'EMAIL_CHANGE', testUserId);

      // Execute a transaction where verifyAndConsumeOTP succeeds, but an error is thrown before commit
      await expect(
        prisma.$transaction(async (tx) => {
          const otpResult = await verifyAndConsumeOTP(rollbackEmail, rollbackCode, 'EMAIL_CHANGE', testUserId, tx);
          expect(otpResult.success).toBe(true);

          // Force an artificial database failure before commit
          throw new Error('Simulated database error during user update');
        })
      ).rejects.toThrow('Simulated database error during user update');

      // The OTP deletion must be ROLLED BACK: challenge remains available in database!
      const scopedEmail = encodeOTPScope(rollbackEmail, 'EMAIL_CHANGE', testUserId);
      const challenge = await prisma.oTPVerification.findFirst({
        where: { email: scopedEmail }
      });
      expect(challenge).not.toBeNull();
      expect(challenge!.code).toBe(computeOTPDigest(rollbackCode, scopedEmail));

      // Clean up
      await prisma.oTPVerification.deleteMany({ where: { email: scopedEmail } });
    });

    it('should allow exactly ONE successful confirmation under concurrent requests', async () => {
      const concurrentEmail = `sec_conc_${Date.now()}@example.com`;
      const concurrentCode = '334455';
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

      await createOTPChallenge(concurrentEmail, concurrentCode, expiresAt, 'EMAIL_CHANGE', testUserId);

      // Fire 2 concurrent confirmation requests for User A
      const [res1, res2] = await Promise.all([
        request(app)
          .post('/api/user/confirm-email-change')
          .set('Authorization', `Bearer ${testUserToken}`)
          .send({ newEmail: concurrentEmail, code: concurrentCode }),
        request(app)
          .post('/api/user/confirm-email-change')
          .set('Authorization', `Bearer ${testUserToken}`)
          .send({ newEmail: concurrentEmail, code: concurrentCode }),
      ]);

      const statuses = [res1.status, res2.status];
      // Exactly ONE must succeed (200), and the other must fail (400)
      expect(statuses).toContain(200);
      expect(statuses).toContain(400);

      // Reset User A email back to testEmail
      await prisma.user.update({
        where: { id: testUserId },
        data: { email: testEmail }
      });
      await prisma.oTPVerification.deleteMany({ where: { email: { contains: concurrentEmail } } });
    });

    it('should limit wrong attempts to 5 and invalidate challenge', async () => {
      const attemptEmail = `sec_attempt_${Date.now()}@example.com`;
      const attemptCode = '556677';
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

      await createOTPChallenge(attemptEmail, attemptCode, expiresAt, 'EMAIL_CHANGE', testUserId);

      // 4 wrong attempts via API
      for (let i = 1; i <= 4; i++) {
        const res = await request(app)
          .post('/api/user/confirm-email-change')
          .set('Authorization', `Bearer ${testUserToken}`)
          .send({ newEmail: attemptEmail, code: '000000' });

        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Invalid verification code.');
      }

      // 5th wrong attempt invalidates the challenge
      const fifthRes = await request(app)
        .post('/api/user/confirm-email-change')
        .set('Authorization', `Bearer ${testUserToken}`)
        .send({ newEmail: attemptEmail, code: '000000' });

      expect(fifthRes.status).toBe(400);
      expect(fifthRes.body.message).toContain('invalidated due to too many failed attempts');

      // Challenge in database must now be deleted
      const scopedEmail = encodeOTPScope(attemptEmail, 'EMAIL_CHANGE', testUserId);
      const inDb = await prisma.oTPVerification.findFirst({
        where: { email: scopedEmail }
      });
      expect(inDb).toBeNull();
    });

    it('should prevent cross-purpose replay between EMAIL_CHANGE and other purposes', async () => {
      const replayEmail = `sec_replay_${Date.now()}@example.com`;
      const replayCode = '889900';
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

      // Create challenge specifically for EMAIL_CHANGE
      await createOTPChallenge(replayEmail, replayCode, expiresAt, 'EMAIL_CHANGE', testUserId);

      // Attempt to verify with REGISTRATION purpose must fail
      const regVerify = await verifyAndConsumeOTP(replayEmail, replayCode, 'REGISTRATION');
      expect(regVerify.success).toBe(false);

      // Attempt to verify with PASSWORD_RESET purpose must fail
      const resetVerify = await verifyAndConsumeOTP(replayEmail, replayCode, 'PASSWORD_RESET');
      expect(resetVerify.success).toBe(false);

      // Verify with matching EMAIL_CHANGE purpose and testUserId succeeds
      const changeVerify = await verifyAndConsumeOTP(replayEmail, replayCode, 'EMAIL_CHANGE', testUserId);
      expect(changeVerify.success).toBe(true);
    });
  });

  describe('Finding 5: Atomic Failed Login Auditing Tracking', () => {
    const auditTargetId = `user:sec_audit_${Date.now()}`;

    afterEach(async () => {
      await resetAccountLockout(auditTargetId);
    });

    it('should atomically increment failed attempts without lost updates under concurrent load', async () => {
      // 5 concurrent calls to recordFailedLogin
      const results = await Promise.all([
        recordFailedLogin(auditTargetId),
        recordFailedLogin(auditTargetId),
        recordFailedLogin(auditTargetId),
        recordFailedLogin(auditTargetId),
        recordFailedLogin(auditTargetId),
      ]);

      expect(results.length).toBe(5);

      // In database, counter must show exactly 5
      const record = await prisma.accountLockout.findUnique({
        where: { identifier: auditTargetId }
      });
      expect(record).not.toBeNull();
      expect(record!.failedAttempts).toBe(5);
      expect(record!.lockedUntil).toBeNull(); // No hard lockout set
    });
  });

  describe('Finding 6: Atomic OTP Verification Failed-Attempt Concurrency & Lockout Enforcement', () => {
    it('should atomically increment failed attempts under concurrent invalid submissions without lost updates', async () => {
      const concEmail = `sec_conc_wrong_${Date.now()}@example.com`;
      const correctCode = '123456';
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

      await createOTPChallenge(concEmail, correctCode, expiresAt, 'REGISTRATION');

      // Fire 3 concurrent wrong submissions
      const results = await Promise.all([
        verifyAndConsumeOTP(concEmail, '999991', 'REGISTRATION'),
        verifyAndConsumeOTP(concEmail, '999992', 'REGISTRATION'),
        verifyAndConsumeOTP(concEmail, '999993', 'REGISTRATION'),
      ]);

      // All 3 should report failed verification
      for (const res of results) {
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.reason).toBe('INVALID_CODE');
        }
      }

      // Check PostgreSQL directly: attempts counter must be exactly 3 (no lost updates)
      const scopedEmail = encodeOTPScope(concEmail, 'REGISTRATION');
      const challenge = await prisma.oTPVerification.findFirst({
        where: { email: scopedEmail }
      });
      expect(challenge).not.toBeNull();
      expect(challenge!.attempts).toBe(3);

      // Clean up
      await prisma.oTPVerification.deleteMany({ where: { email: scopedEmail } });
    });

    it('should enforce 5-attempt limit atomically under concurrent load and invalidate challenge', async () => {
      const concEmail5 = `sec_conc_5_${Date.now()}@example.com`;
      const correctCode = '654321';
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

      await createOTPChallenge(concEmail5, correctCode, expiresAt, 'REGISTRATION');

      // Fire 5 concurrent wrong submissions
      const results = await Promise.all([
        verifyAndConsumeOTP(concEmail5, '000001', 'REGISTRATION'),
        verifyAndConsumeOTP(concEmail5, '000002', 'REGISTRATION'),
        verifyAndConsumeOTP(concEmail5, '000003', 'REGISTRATION'),
        verifyAndConsumeOTP(concEmail5, '000004', 'REGISTRATION'),
        verifyAndConsumeOTP(concEmail5, '000005', 'REGISTRATION'),
      ]);

      // All 5 must fail
      for (const res of results) {
        expect(res.success).toBe(false);
      }

      // At least one must be MAX_ATTEMPTS_EXCEEDED (the 5th)
      const reasons = results.map(r => (!r.success ? r.reason : 'SUCCESS'));
      expect(reasons).toContain('MAX_ATTEMPTS_EXCEEDED');

      // In database, the challenge must now be completely deleted (invalidated)
      const scopedEmail = encodeOTPScope(concEmail5, 'REGISTRATION');
      const inDb = await prisma.oTPVerification.findFirst({
        where: { email: scopedEmail }
      });
      expect(inDb).toBeNull();
    });

    it('should permanently prevent challenge revival after reaching max attempts', async () => {
      const deadEmail = `sec_dead_${Date.now()}@example.com`;
      const correctCode = '778899';
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

      await createOTPChallenge(deadEmail, correctCode, expiresAt, 'PASSWORD_RESET');

      // Exhaust 5 attempts
      for (let i = 0; i < 5; i++) {
        await verifyAndConsumeOTP(deadEmail, `00000${i}`, 'PASSWORD_RESET');
      }

      // Now attempt verification with the actual CORRECT code
      const revivalAttempt = await verifyAndConsumeOTP(deadEmail, correctCode, 'PASSWORD_RESET');

      // Must be rejected
      expect(revivalAttempt.success).toBe(false);
      if (!revivalAttempt.success) {
        expect(['EXPIRED_OR_NOT_FOUND', 'MAX_ATTEMPTS_EXCEEDED', 'ALREADY_CONSUMED']).toContain(revivalAttempt.reason);
      }

      // Database record remains deleted
      const scopedEmail = encodeOTPScope(deadEmail, 'PASSWORD_RESET');
      const inDb = await prisma.oTPVerification.findFirst({
        where: { email: scopedEmail }
      });
      expect(inDb).toBeNull();
    });

    it('should prevent valid code consumption if max failed attempts occurred', async () => {
      const raceEmail = `sec_race_${Date.now()}@example.com`;
      const correctCode = '112233';
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

      await createOTPChallenge(raceEmail, correctCode, expiresAt, 'REGISTRATION');

      // Exhaust 5 failed attempts sequentially to set attempts = 5
      for (let i = 0; i < 5; i++) {
        await verifyAndConsumeOTP(raceEmail, `99999${i}`, 'REGISTRATION');
      }

      // Submitting valid code now must fail because challenge was invalidated
      const validRes = await verifyAndConsumeOTP(raceEmail, correctCode, 'REGISTRATION');
      expect(validRes.success).toBe(false);
    });
  });
});
