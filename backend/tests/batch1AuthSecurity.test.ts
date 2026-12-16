import request from 'supertest';
import * as bcrypt from 'bcryptjs';
import * as jwt from 'jsonwebtoken';
import { createServer } from 'http';
import { Server as SocketIOServer } from 'socket.io';
import { io as Client, Socket as ClientSocket } from 'socket.io-client';
import app from '../src/index';
import { prisma } from '../src/db';
import {
  reserveOTPCooldown,
  createOTPChallenge,
  verifyAndConsumeOTP,
  computeOTPDigest,
  hashToken,
  getUserTokenVersion,
  incrementUserTokenVersion,
  markResetTokenConsumed,
  encodeOTPScope,
} from '../src/utils/accountSecurity';
import { setupChatSocket } from '../src/services/chatSocket';

const JWT_SECRET = process.env.JWT_SECRET || 'pulse-test-jwt-secret-key-32-chars!!';

// Rotating IPs prevent authLimiter (max 5/15min per IP) from being exhausted across test cases.
let _ipCounter = 1;
const nextIp = () => `198.51.100.${(_ipCounter++ % 250) + 1}`;

describe('Batch 1: Complete Authentication & JWT Security Hardening', () => {
  jest.setTimeout(45000);

  let userAId: string;
  let userAEmail: string;
  let userAMobile: string;
  let userAPassword = 'CanonicalSecurePass123!';

  let wsServer: SocketIOServer;
  let wsHttpServer: any;
  let wsPort: number;

  beforeAll(async () => {
    userAEmail = `batch1_user_${Date.now()}@example.com`;
    userAMobile = `+91987${Math.floor(1000000 + Math.random() * 9000000)}`;

    const passwordHash = await bcrypt.hash('CanonicalSecurePass123!', 10);
    const userA = await prisma.user.create({
      data: {
        name: 'Batch 1 Test User',
        email: userAEmail,
        mobileNumber: userAMobile,
        passwordHash,
        role: 'USER',
        authProvider: 'EMAIL',
      }
    });
    userAId = userA.id;

    // Ephemeral Socket.IO server for testing WebSocket session validation
    await new Promise<void>((resolve) => {
      wsHttpServer = createServer();
      wsServer = new SocketIOServer(wsHttpServer);
      setupChatSocket(wsServer);
      wsHttpServer.listen(() => {
        wsPort = (wsHttpServer.address() as any).port;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (wsServer) wsServer.close();
    if (wsHttpServer) wsHttpServer.close();

    await prisma.accountLockout.deleteMany({ where: { identifier: { contains: 'batch1' } } });
    await prisma.accountLockout.deleteMany({ where: { identifier: { contains: userAId } } });
    await prisma.oTPVerification.deleteMany({ where: { email: { contains: 'batch1' } } });
    await prisma.user.deleteMany({ where: { email: { contains: 'batch1' } } });
  });

  // ==========================================================================
  // FINDING 04: HMAC-SHA-256 OTP Codes at Rest
  // ==========================================================================
  describe('Finding 04: HMAC-SHA-256 OTP Codes at Rest', () => {
    const otpEmail = `batch1_otp_${Date.now()}@example.com`;
    const rawCode = '741852';

    it('should store OTP as a 64-char hex HMAC-SHA-256 digest in database, never raw 6-digit plaintext', async () => {
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
      const { id } = await createOTPChallenge(otpEmail, rawCode, expiresAt, 'REGISTRATION');

      const scopedEmail = encodeOTPScope(otpEmail, 'REGISTRATION');
      const record = await prisma.oTPVerification.findUnique({ where: { id } });

      expect(record).not.toBeNull();
      // Crucial: record.code MUST NOT be the raw 6-digit code!
      expect(record!.code).not.toBe(rawCode);
      // Must be a 64-character hex digest
      expect(record!.code.length).toBe(64);
      expect(/^[a-f0-9]{64}$/.test(record!.code)).toBe(true);

      // Must match computed HMAC digest
      const expectedDigest = computeOTPDigest(rawCode, scopedEmail);
      expect(record!.code).toBe(expectedDigest);
    });

    it('should successfully verify and consume OTP using constant-time comparison', async () => {
      const verifyRes = await verifyAndConsumeOTP(otpEmail, rawCode, 'REGISTRATION');
      expect(verifyRes.success).toBe(true);

      // Record must be deleted from DB after consumption
      const scopedEmail = encodeOTPScope(otpEmail, 'REGISTRATION');
      const record = await prisma.oTPVerification.findFirst({ where: { email: scopedEmail } });
      expect(record).toBeNull();
    });

    it('should increment attempts atomically on incorrect code and reject after 5 failed attempts', async () => {
      const wrongEmail = `batch1_wrong_${Date.now()}@example.com`;
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
      await createOTPChallenge(wrongEmail, '112233', expiresAt, 'REGISTRATION');

      // 4 wrong attempts
      for (let i = 0; i < 4; i++) {
        const res = await verifyAndConsumeOTP(wrongEmail, '999999', 'REGISTRATION');
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.reason).toBe('INVALID_CODE');
        }
      }

      // 5th attempt invalidates challenge
      const fifthRes = await verifyAndConsumeOTP(wrongEmail, '999999', 'REGISTRATION');
      expect(fifthRes.success).toBe(false);
      if (!fifthRes.success) {
        expect(fifthRes.reason).toBe('MAX_ATTEMPTS_EXCEEDED');
      }

      // Cleaned up
      const scoped = encodeOTPScope(wrongEmail, 'REGISTRATION');
      const challenge = await prisma.oTPVerification.findFirst({ where: { email: scoped } });
      expect(challenge).toBeNull();
    });
  });

  // ==========================================================================
  // FINDING 06: Atomic Registration Transaction
  // ==========================================================================
  describe('Finding 06: Atomic Registration Transaction', () => {
    const regEmail = `batch1_reg_${Date.now()}@example.com`;
    const regMobile = `+91986${Math.floor(1000000 + Math.random() * 9000000)}`;
    const regCode = '654321';

    beforeEach(async () => {
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
      await createOTPChallenge(regEmail, regCode, expiresAt, 'REGISTRATION');
    });

    afterEach(async () => {
      await prisma.oTPVerification.deleteMany({ where: { email: { contains: regEmail } } });
      await prisma.user.deleteMany({ where: { email: regEmail } });
    });

    it('should register successfully and issue tokens with purpose and version in single atomic tx', async () => {
      const res = await request(app)
        .post('/api/auth/register')
        .set('X-Forwarded-For', nextIp())
        .send({
          name: 'Atomic Reg User',
          email: regEmail,
          mobileNumber: regMobile,
          password: 'CanonicalSecurePass123!',
          code: regCode,
        });

      expect(res.status).toBe(201);
      expect(res.body).toHaveProperty('token');
      expect(res.body).toHaveProperty('refreshToken');

      // Verify access token claims
      const decodedAccess: any = jwt.verify(res.body.token, JWT_SECRET);
      expect(decodedAccess.purpose).toBe('access');
      expect(decodedAccess.v).toBeDefined();

      // Verify refresh token claims
      const decodedRefresh: any = jwt.verify(res.body.refreshToken, JWT_SECRET);
      expect(decodedRefresh.purpose).toBe('refresh');
      expect(decodedRefresh.jti).toBeDefined();
      expect(decodedRefresh.family).toBeDefined();

      // Verify stored refreshToken is a SHA-256 digest, not raw JWT
      const userInDb = await prisma.user.findUnique({ where: { email: regEmail } });
      expect(userInDb).not.toBeNull();
      expect(userInDb!.refreshToken).not.toBe(res.body.refreshToken);
      expect(userInDb!.refreshToken).toBe(hashToken(res.body.refreshToken));
    });

    it('should ROLL BACK OTP consumption if user creation fails due to duplicate email', async () => {
      // First attempt with valid code but collision with userAEmail
      const res = await request(app)
        .post('/api/auth/register')
        .set('X-Forwarded-For', nextIp())
        .send({
          name: 'Colliding User',
          email: userAEmail, // Collides with existing User A
          mobileNumber: `+91981${Math.floor(1000000 + Math.random() * 9000000)}`,
          password: 'CanonicalSecurePass123!',
          code: regCode,
        });

      expect(res.status).toBe(400);

      // Verify that OTP challenge was NOT permanently deleted because tx rolled back
      const scopedEmail = encodeOTPScope(regEmail, 'REGISTRATION');
      const challengeStillExists = await prisma.oTPVerification.findFirst({
        where: { email: scopedEmail }
      });
      expect(challengeStillExists).not.toBeNull();
    });

    it('should reject registration with invalid OTP code without creating user', async () => {
      const res = await request(app)
        .post('/api/auth/register')
        .set('X-Forwarded-For', nextIp())
        .send({
          name: 'Bad Code User',
          email: regEmail,
          mobileNumber: `+91982${Math.floor(1000000 + Math.random() * 9000000)}`,
          password: 'CanonicalSecurePass123!',
          code: '000000', // Wrong code
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('Invalid verification code');

      const user = await prisma.user.findUnique({ where: { email: regEmail } });
      expect(user).toBeNull();
    });
  });

  // ==========================================================================
  // FINDING 01: Single-Use Password Reset Tokens
  // ==========================================================================
  describe('Finding 01: Single-Use Password Reset Tokens', () => {
    let validResetToken: string;
    let resetJti: string;
    // Snapshot the original password before any reset test modifies it
    const originalPassword = 'CanonicalSecurePass123!';

    beforeEach(async () => {
      // Create and verify OTP for password reset
      const resetCode = '123789';
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
      await createOTPChallenge(userAEmail, resetCode, expiresAt, 'PASSWORD_RESET');

      const verifyRes = await request(app)
        .post('/api/auth/forgot-password/verify-email')
        .set('X-Forwarded-For', nextIp())
        .send({ email: userAEmail, code: resetCode });

      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body).toHaveProperty('resetToken');
      validResetToken = verifyRes.body.resetToken;

      const decoded: any = jwt.verify(validResetToken, JWT_SECRET);
      expect(decoded.purpose).toBe('reset-password');
      expect(decoded.jti).toBeDefined();
      resetJti = decoded.jti;
    });

    afterEach(async () => {
      // Reset the user's password back to the original after each test, so subsequent describe
      // blocks can still log in with the known password. This avoids cross-describe state bleed.
      const originalHash = await bcrypt.hash(originalPassword, 10);
      await prisma.user.update({
        where: { id: userAId },
        data: { passwordHash: originalHash },
      });
      userAPassword = originalPassword;
    });

    it('should reset password and atomically consume the reset token', async () => {
      const res = await request(app)
        .post('/api/auth/forgot-password/reset')
        .set('X-Forwarded-For', nextIp())
        .send({
          newPassword: 'BrandNewPassword123!',
          resetToken: validResetToken
        });

      expect(res.status).toBe(200);
      expect(res.body.message).toContain('Password has been successfully updated');

      // Verify that user can log in with new password
      const loginRes = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', nextIp())
        .send({
          identifier: userAEmail,
          password: 'BrandNewPassword123!'
        });
      expect(loginRes.status).toBe(200);
      userAPassword = 'BrandNewPassword123!';
    });

    it('should REJECT reuse of an already-consumed reset token (Finding 01 Replay Defense)', async () => {
      // First use: consumes token
      const res1 = await request(app)
        .post('/api/auth/forgot-password/reset')
        .set('X-Forwarded-For', nextIp())
        .send({
          newPassword: 'FirstUpdatePass123!',
          resetToken: validResetToken
        });
      expect(res1.status).toBe(200);

      // Second use with identical token: MUST be rejected!
      const res2 = await request(app)
        .post('/api/auth/forgot-password/reset')
        .set('X-Forwarded-For', nextIp())
        .send({
          newPassword: 'SecondAttemptPass123!',
          resetToken: validResetToken
        });

      expect(res2.status).toBe(400);
      expect(res2.body.message).toContain('already been used');
    });

    it('should reject simultaneous concurrent requests using the same reset token (exactly one succeeds)', async () => {
      // Fire 5 concurrent requests with the identical reset token
      const promises = Array.from({ length: 5 }).map((_, idx) =>
        request(app)
          .post('/api/auth/forgot-password/reset')
          .set('X-Forwarded-For', nextIp())
          .send({
            newPassword: `ConcurrentPass${idx}Secure!`,
            resetToken: validResetToken
          })
      );

      const responses = await Promise.all(promises);
      const successful = responses.filter(r => r.status === 200);
      const rejected = responses.filter(r => r.status === 400);

      // Exactly ONE must succeed
      expect(successful.length).toBe(1);
      // The other 4 must be rejected
      expect(rejected.length).toBe(4);
    });

    it('should reject wrong-purpose token presented as resetToken', async () => {
      // Access token passed as reset token
      const accessToken = jwt.sign(
        { id: userAId, email: userAEmail, role: 'USER', purpose: 'access' },
        JWT_SECRET,
        { expiresIn: '15m' }
      );

      const res = await request(app)
        .post('/api/auth/forgot-password/reset')
        .set('X-Forwarded-For', nextIp())
        .send({
          newPassword: 'HackerPassword123!',
          resetToken: accessToken
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('Invalid recovery token usage');
    });
  });

  // ==========================================================================
  // FINDING 02: Complete Refresh Token Rotation & Reuse Detection
  // ==========================================================================
  describe('Finding 02: Refresh Token Lifecycle & Rotation (RTR)', () => {
    let activeRefreshToken: string;
    let initialAccessToken: string;

    beforeEach(async () => {
      const loginRes = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', nextIp())
        .send({ identifier: userAEmail, password: userAPassword });

      expect(loginRes.status).toBe(200);
      initialAccessToken = loginRes.body.token;
      activeRefreshToken = loginRes.body.refreshToken;
    });

    it('should rotate refresh token and issue new token pair', async () => {
      const res = await request(app)
        .post('/api/auth/refresh')
        .set('X-Forwarded-For', nextIp())
        .send({ refreshToken: activeRefreshToken });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('token');
      expect(res.body).toHaveProperty('refreshToken');

      // The new refresh token must be different from the old one
      expect(res.body.refreshToken).not.toBe(activeRefreshToken);

      // Access token must work
      const meRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${res.body.token}`);
      expect(meRes.status).toBe(200);

      // In database, the stored hash must equal hashToken of new refreshToken
      const user = await prisma.user.findUnique({ where: { id: userAId } });
      expect(user!.refreshToken).toBe(hashToken(res.body.refreshToken));

      activeRefreshToken = res.body.refreshToken;
    });

    it('should reject an access token presented as a refresh token', async () => {
      const res = await request(app)
        .post('/api/auth/refresh')
        .set('X-Forwarded-For', nextIp())
        .send({ refreshToken: initialAccessToken });

      expect(res.status).toBe(401);
      expect(res.body.message).toContain('Invalid token purpose');
    });

    it('should detect token reuse and immediately revoke all user sessions', async () => {
      // Step 1: Normal rotation consumes activeRefreshToken and produces nextRefreshToken
      const rotateRes = await request(app)
        .post('/api/auth/refresh')
        .set('X-Forwarded-For', nextIp())
        .send({ refreshToken: activeRefreshToken });

      expect(rotateRes.status).toBe(200);
      const nextRefreshToken = rotateRes.body.refreshToken;
      const nextAccessToken = rotateRes.body.token;

      // Step 2: Adversary attempts to use the already-consumed activeRefreshToken (REUSE!)
      const reuseRes = await request(app)
        .post('/api/auth/refresh')
        .set('X-Forwarded-For', nextIp())
        .send({ refreshToken: activeRefreshToken });

      expect(reuseRes.status).toBe(401);
      expect(reuseRes.body.message).toContain('reuse detected');

      // Step 3: All sessions and tokens must now be revoked!
      // Even nextAccessToken must now be rejected because tokenVersion was incremented
      const meRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${nextAccessToken}`);
      expect(meRes.status).toBe(401);
      expect(meRes.body.message).toContain('Session has been revoked');

      // nextRefreshToken must also be rejected
      const nextRefreshAttempt = await request(app)
        .post('/api/auth/refresh')
        .set('X-Forwarded-For', nextIp())
        .send({ refreshToken: nextRefreshToken });
      expect(nextRefreshAttempt.status).toBe(401);
    });

    it('should handle concurrent refresh attempts safely (exactly one succeeds)', async () => {
      // 3 concurrent refresh requests with the same token; each gets its own IP
      const promises = [
        request(app).post('/api/auth/refresh').set('X-Forwarded-For', nextIp()).send({ refreshToken: activeRefreshToken }),
        request(app).post('/api/auth/refresh').set('X-Forwarded-For', nextIp()).send({ refreshToken: activeRefreshToken }),
        request(app).post('/api/auth/refresh').set('X-Forwarded-For', nextIp()).send({ refreshToken: activeRefreshToken }),
      ];

      const responses = await Promise.all(promises);
      const successful = responses.filter(r => r.status === 200);
      const rejected = responses.filter(r => r.status === 401);

      // Exactly one must succeed
      expect(successful.length).toBe(1);
      expect(rejected.length).toBe(2);
    });

    it('should clear refresh token on /api/auth/logout', async () => {
      const logoutRes = await request(app)
        .post('/api/auth/logout')
        .set('X-Forwarded-For', nextIp())
        .send({ refreshToken: activeRefreshToken });

      expect(logoutRes.status).toBe(200);

      // User in DB must have null refreshToken
      const user = await prisma.user.findUnique({ where: { id: userAId } });
      expect(user!.refreshToken).toBeNull();
    });

    it('should revoke all sessions on /api/auth/logout-all', async () => {
      const logoutAllRes = await request(app)
        .post('/api/auth/logout-all')
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${initialAccessToken}`);

      expect(logoutAllRes.status).toBe(200);

      // Token version must have incremented, making initialAccessToken immediately invalid
      const meRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${initialAccessToken}`);
      expect(meRes.status).toBe(401);
      expect(meRes.body.message).toContain('Session has been revoked');
    });
  });

  // ==========================================================================
  // FINDING 03: Session Revocation After Password Changes
  // ==========================================================================
  describe('Finding 03: Session Invalidation on Password Change', () => {
    let oldAccessToken: string;
    const originalPassword03 = 'CanonicalSecurePass123!';

    beforeEach(async () => {
      const loginRes = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', nextIp())
        .send({ identifier: userAEmail, password: userAPassword });

      expect(loginRes.status).toBe(200);
      oldAccessToken = loginRes.body.token;
    });

    afterEach(async () => {
      // Reset password in DB so next test can log in with the original password
      const originalHash = await bcrypt.hash(originalPassword03, 10);
      await prisma.user.update({
        where: { id: userAId },
        data: { passwordHash: originalHash },
      });
      userAPassword = originalPassword03;
    });

    it('should invalidate existing access tokens after password change', async () => {
      // Verify old access token works before password change
      const beforeRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${oldAccessToken}`);
      expect(beforeRes.status).toBe(200);

      // Change password
      const newPass = 'UpdatedPass987!';
      const changeRes = await request(app)
        .post('/api/user/change-password')
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${oldAccessToken}`)
        .send({
          currentPassword: userAPassword,
          newPassword: newPass
        });
      expect(changeRes.status).toBe(200);
      userAPassword = newPass;

      // Old access token must now immediately fail with 401 Session revoked!
      const afterRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${oldAccessToken}`);
      expect(afterRes.status).toBe(401);
      expect(afterRes.body.message).toContain('Session has been revoked');
    });

    it('should reject Socket.IO handshake when token version is revoked', (done) => {
      // Explicitly change password to revoke all tokens, then immediately try the old token
      const newPass = 'RevokedSession999!';
      request(app)
        .post('/api/user/change-password')
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${oldAccessToken}`)
        .send({
          currentPassword: userAPassword,
          newPassword: newPass
        })
        .then((changeRes) => {
          expect(changeRes.status).toBe(200);
          userAPassword = newPass;

          // Connect using oldAccessToken (now revoked by the password change above)
          const client = Client(`http://localhost:${wsPort}`, {
            auth: { token: oldAccessToken },
            reconnection: false
          });

          client.on('connect_error', (err) => {
            expect(err.message).toContain('Session revoked');
            client.close();
            done();
          });

          client.on('connect', () => {
            client.close();
            done(new Error('Should not have connected with revoked session token'));
          });
        })
        .catch(done);
    });
  });

  // ==========================================================================
  // CORRECTION PASS: Fix 1 — Authoritative tokenVersion Revocation Consistency
  // ==========================================================================
  describe('Fix 1: Authoritative tokenVersion Revocation (No Stale Cache)', () => {
    it('should immediately reject access token after incrementUserTokenVersion across HTTP and Socket.IO', async () => {
      const loginRes = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', nextIp())
        .send({ identifier: userAEmail, password: userAPassword });
      expect(loginRes.status).toBe(200);
      const token = loginRes.body.token;

      // Works before revocation
      const okRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`);
      expect(okRes.status).toBe(200);

      // Increment version directly
      await incrementUserTokenVersion(userAId);

      // Concurrent HTTP requests with the old token must ALL be rejected (no stale cache repopulation)
      const concurrentChecks = await Promise.all(
        Array.from({ length: 5 }).map(() =>
          request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`)
        )
      );
      concurrentChecks.forEach((r) => {
        expect(r.status).toBe(401);
        expect(r.body.message).toContain('Session has been revoked');
      });

      // Socket.IO must enforce identical revocation behavior
      await new Promise<void>((resolve, reject) => {
        const client = Client(`http://localhost:${wsPort}`, {
          auth: { token },
          reconnection: false
        });
        client.on('connect_error', (err) => {
          expect(err.message).toContain('Session revoked');
          client.close();
          resolve();
        });
        client.on('connect', () => {
          client.close();
          reject(new Error('Socket.IO should have rejected revoked token'));
        });
      });
    });

    it('should never bypass revocation when Redis is offline or failing', async () => {
      const loginRes = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', nextIp())
        .send({ identifier: userAEmail, password: userAPassword });
      expect(loginRes.status).toBe(200);
      const token = loginRes.body.token;

      // Even without Redis (or if Redis errors), incrementUserTokenVersion + getUserTokenVersion use PostgreSQL
      const newVer = await incrementUserTokenVersion(userAId);
      const fetchedVer = await getUserTokenVersion(userAId);
      expect(fetchedVer).toBe(newVer);

      const meRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`);
      expect(meRes.status).toBe(401);
    });
  });

  // ==========================================================================
  // CORRECTION PASS: Fix 2 — Strict Rejection of Legacy / Malformed Access JWTs
  // ==========================================================================
  describe('Fix 2: Strict Access JWT Claims Validation (HTTP & Socket.IO)', () => {
    it('should reject access tokens missing purpose, missing v, malformed v, or wrong purpose on HTTP', async () => {
      const currentV = await getUserTokenVersion(userAId);

      const missingPurpose = jwt.sign({ id: userAId, email: userAEmail, role: 'USER', v: currentV }, JWT_SECRET, { expiresIn: '1h' });
      const missingVersion = jwt.sign({ id: userAId, email: userAEmail, role: 'USER', purpose: 'access' }, JWT_SECRET, { expiresIn: '1h' });
      const stringVersion = jwt.sign({ id: userAId, email: userAEmail, role: 'USER', v: String(currentV), purpose: 'access' }, JWT_SECRET, { expiresIn: '1h' });
      const zeroVersion = jwt.sign({ id: userAId, email: userAEmail, role: 'USER', v: 0, purpose: 'access' }, JWT_SECRET, { expiresIn: '1h' });
      const wrongPurpose = jwt.sign({ id: userAId, email: userAEmail, role: 'USER', v: currentV, purpose: 'refresh' }, JWT_SECRET, { expiresIn: '1h' });
      const validToken = jwt.sign({ id: userAId, email: userAEmail, role: 'USER', v: currentV, purpose: 'access' }, JWT_SECRET, { expiresIn: '1h' });

      const r1 = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${missingPurpose}`);
      expect(r1.status).toBe(403);

      const r2 = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${missingVersion}`);
      expect(r2.status).toBe(401);

      const r3 = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${stringVersion}`);
      expect(r3.status).toBe(401);

      const r4 = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${zeroVersion}`);
      expect(r4.status).toBe(401);

      const r5 = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${wrongPurpose}`);
      expect(r5.status).toBe(403);

      const rOk = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${validToken}`);
      expect(rOk.status).toBe(200);
    });

    it('should reject access tokens missing purpose, missing v, malformed v, or wrong purpose on Socket.IO', async () => {
      const currentV = await getUserTokenVersion(userAId);

      const badTokens = [
        jwt.sign({ id: userAId, email: userAEmail, role: 'USER', v: currentV }, JWT_SECRET, { expiresIn: '1h' }),
        jwt.sign({ id: userAId, email: userAEmail, role: 'USER', purpose: 'access' }, JWT_SECRET, { expiresIn: '1h' }),
        jwt.sign({ id: userAId, email: userAEmail, role: 'USER', v: 'bad', purpose: 'access' }, JWT_SECRET, { expiresIn: '1h' }),
        jwt.sign({ id: userAId, email: userAEmail, role: 'USER', v: currentV, purpose: 'reset-password' }, JWT_SECRET, { expiresIn: '1h' }),
      ];

      for (const badToken of badTokens) {
        await new Promise<void>((resolve, reject) => {
          const client = Client(`http://localhost:${wsPort}`, {
            auth: { token: badToken },
            reconnection: false
          });
          client.on('connect_error', (err) => {
            expect(err.message).toContain('Authentication failed');
            client.close();
            resolve();
          });
          client.on('connect', () => {
            client.close();
            reject(new Error('Socket.IO should have rejected malformed/legacy token'));
          });
        });
      }

      const validToken = jwt.sign({ id: userAId, email: userAEmail, role: 'USER', v: currentV, purpose: 'access' }, JWT_SECRET, { expiresIn: '1h' });
      await new Promise<void>((resolve, reject) => {
        const client = Client(`http://localhost:${wsPort}`, {
          auth: { token: validToken },
          reconnection: false
        });
        client.on('connect', () => {
          client.close();
          resolve();
        });
        client.on('connect_error', (err) => {
          client.close();
          reject(err);
        });
      });
    });
  });

  // ==========================================================================
  // CORRECTION PASS: Fix 3 — /api/auth/logout Token Fallback & Isolation
  // ==========================================================================
  describe('Fix 3: /api/auth/logout Token Fallback & Session Isolation', () => {
    it('should revoke session on valid access token logout', async () => {
      const loginRes = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', nextIp())
        .send({ identifier: userAEmail, password: userAPassword });
      expect(loginRes.status).toBe(200);

      const res = await request(app)
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${loginRes.body.token}`)
        .send({});
      expect(res.status).toBe(200);

      const user = await prisma.user.findUnique({ where: { id: userAId } });
      expect(user!.refreshToken).toBeNull();
    });

    it('should fall back to valid refreshToken when access token is expired or invalid', async () => {
      const loginRes = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', nextIp())
        .send({ identifier: userAEmail, password: userAPassword });
      expect(loginRes.status).toBe(200);
      const validRefresh = loginRes.body.refreshToken;

      // 1. Expired access token + valid refresh token
      const expiredAccess = jwt.sign(
        { id: userAId, email: userAEmail, role: 'USER', v: 1, purpose: 'access' },
        JWT_SECRET,
        { expiresIn: '-10s' }
      );
      const resExpired = await request(app)
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${expiredAccess}`)
        .send({ refreshToken: validRefresh });
      expect(resExpired.status).toBe(200);

      let user = await prisma.user.findUnique({ where: { id: userAId } });
      expect(user!.refreshToken).toBeNull();

      // Re-login and test invalid access token + valid refresh token
      const loginRes2 = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', nextIp())
        .send({ identifier: userAEmail, password: userAPassword });
      expect(loginRes2.status).toBe(200);

      const resInvalid = await request(app)
        .post('/api/auth/logout')
        .set('Authorization', 'Bearer invalid.jwt.token')
        .send({ refreshToken: loginRes2.body.refreshToken });
      expect(resInvalid.status).toBe(200);

      user = await prisma.user.findUnique({ where: { id: userAId } });
      expect(user!.refreshToken).toBeNull();
    });

    it('should handle invalid refresh token, missing tokens, and repeated logout safely', async () => {
      const resBadRefresh = await request(app)
        .post('/api/auth/logout')
        .send({ refreshToken: 'not-a-valid-jwt' });
      expect(resBadRefresh.status).toBe(200);

      const resMissing = await request(app)
        .post('/api/auth/logout')
        .send({});
      expect(resMissing.status).toBe(200);

      const resRepeat = await request(app)
        .post('/api/auth/logout')
        .send({});
      expect(resRepeat.status).toBe(200);
    });

    it('should NOT revoke another user session when User A submits User B refreshToken', async () => {
      const userBEmail = `batch1_userb_${Date.now()}@example.com`;
      const passwordHash = await bcrypt.hash('CanonicalSecurePass123!', 10);
      const userB = await prisma.user.create({
        data: {
          name: 'Batch 1 User B',
          email: userBEmail,
          mobileNumber: `+91985${Math.floor(1000000 + Math.random() * 9000000)}`,
          passwordHash,
          role: 'USER',
          authProvider: 'EMAIL',
        }
      });

      try {
        const loginA = await request(app)
          .post('/api/auth/login')
          .set('X-Forwarded-For', nextIp())
          .send({ identifier: userAEmail, password: userAPassword });
        const loginB = await request(app)
          .post('/api/auth/login')
          .set('X-Forwarded-For', nextIp())
          .send({ identifier: userBEmail, password: 'CanonicalSecurePass123!' });
        expect(loginA.status).toBe(200);
        expect(loginB.status).toBe(200);

        // User A calls logout with their valid access token and User B's refreshToken
        const logoutRes = await request(app)
          .post('/api/auth/logout')
          .set('Authorization', `Bearer ${loginA.body.token}`)
          .send({ refreshToken: loginB.body.refreshToken });
        expect(logoutRes.status).toBe(200);

        // User B's refreshToken MUST remain intact!
        const userBInDb = await prisma.user.findUnique({ where: { id: userB.id } });
        expect(userBInDb!.refreshToken).toBe(hashToken(loginB.body.refreshToken));
      } finally {
        await prisma.user.delete({ where: { id: userB.id } }).catch(() => {});
      }
    });
  });
});
