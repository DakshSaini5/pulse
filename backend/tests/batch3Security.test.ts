import request from 'supertest';
import * as bcrypt from 'bcryptjs';
import * as jwt from 'jsonwebtoken';
import https from 'https';
import { EventEmitter } from 'events';
import { OAuth2Client } from 'google-auth-library';
import app from '../src/index';
import { prisma } from '../src/db';
import * as fileSecurity from '../src/utils/fileSecurity';
import * as redisConfig from '../src/config/redis';
import { getUserTokenVersion, hashToken } from '../src/utils/accountSecurity';
import { processPendingCloudinaryCleanups } from '../src/routes/user';

const JWT_SECRET = process.env.JWT_SECRET || 'pulse-test-jwt-secret-key-32-chars!!';

let _ipCounter = 10;
const nextIp = () => `198.51.100.${(_ipCounter++ % 230) + 10}`;

describe('Batch 3: Account Deletion, SOS & Geocoding Security', () => {
  jest.setTimeout(45000);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ==========================================================================
  // PART 1 — Account Deletion Security (Finding 07)
  // ==========================================================================
  describe('Finding 07: Account Deletion Re-Authentication & Safe Cleanup', () => {
    const createdUserIds: string[] = [];

    const createTestUser = async (overrides: any = {}) => {
      const passwordHash = overrides.authProvider === 'GOOGLE'
        ? null
        : await bcrypt.hash('CanonicalSecurePass123!', 10);
      const user = await prisma.user.create({
        data: {
          email: `b3_del_${Date.now()}_${Math.random().toString(36).slice(2, 7)}@example.com`,
          name: 'Batch 3 Delete User',
          passwordHash,
          role: 'USER',
          authProvider: overrides.authProvider || 'EMAIL',
          googleId: overrides.googleId || null,
        }
      });
      createdUserIds.push(user.id);
      const v = await getUserTokenVersion(user.id);
      const token = jwt.sign(
        { id: user.id, email: user.email, role: user.role, v, purpose: 'access' },
        JWT_SECRET,
        { expiresIn: '1h' }
      );
      return { user, token };
    };

    afterAll(async () => {
      await prisma.accountLockout.deleteMany({ where: { identifier: { contains: 'b3_' } } });
      await prisma.medicalReport.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    });

    it('should reject unauthenticated, missing-password, and incorrect-password deletion requests', async () => {
      const { user, token } = await createTestUser();

      // Unauthenticated
      const noAuth = await request(app).delete('/api/user/account').send({ password: 'CanonicalSecurePass123!' });
      expect(noAuth.status).toBe(401);

      // Missing password
      const missingPw = await request(app)
        .delete('/api/user/account')
        .set('Authorization', `Bearer ${token}`)
        .send({});
      expect(missingPw.status).toBe(401);
      expect(missingPw.body.requiresReauth).toBe(true);

      // Incorrect password
      const wrongPw = await request(app)
        .delete('/api/user/account')
        .set('Authorization', `Bearer ${token}`)
        .send({ password: 'WrongPassword123!' });
      expect(wrongPw.status).toBe(401);

      // Account must still exist
      const stillExists = await prisma.user.findUnique({ where: { id: user.id } });
      expect(stillExists).not.toBeNull();
    });

    it('should never allow deleting another user account via body userId', async () => {
      const userA = await createTestUser();
      const userB = await createTestUser();

      // User A passes userB.id in body -> must only ever delete User A (and fail if password is wrong for A)
      const res = await request(app)
        .delete('/api/user/account')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ userId: userB.user.id, password: 'CanonicalSecurePass123!' });
      expect(res.status).toBe(200);

      expect(await prisma.user.findUnique({ where: { id: userA.user.id } })).toBeNull();
      expect(await prisma.user.findUnique({ where: { id: userB.user.id } })).not.toBeNull();
    });

    it('should reject refreshed/stale access tokens, invalid Google credentials, and mismatched Google sub; allow matching fresh Google credential', async () => {
      const prevClientId = process.env.GOOGLE_CLIENT_ID;
      process.env.GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';

      try {
        const { user, token } = await createTestUser({ authProvider: 'GOOGLE', googleId: 'google-sub-123' });

        // Give user a refresh token and perform /api/auth/refresh to obtain a freshly-issued access token (new iat)
        const crypto = await import('crypto');
        const rf = jwt.sign(
          { id: user.id, jti: crypto.randomUUID(), family: crypto.randomUUID(), purpose: 'refresh' },
          JWT_SECRET,
          { expiresIn: '90d' }
        );
        await prisma.user.update({ where: { id: user.id }, data: { refreshToken: hashToken(rf) } });

        const refreshRes = await request(app)
          .post('/api/auth/refresh')
          .set('X-Forwarded-For', nextIp())
          .send({ refreshToken: rf });
        expect(refreshRes.status).toBe(200);
        const refreshedAccessToken = refreshRes.body.token;

        // 1. Recently refreshed access token alone (even with confirmDeletion:'DELETE') MUST be rejected!
        const refreshedAttempt = await request(app)
          .delete('/api/user/account')
          .set('Authorization', `Bearer ${refreshedAccessToken}`)
          .send({ confirmDeletion: 'DELETE' });
        expect(refreshedAttempt.status).toBe(401);
        expect(refreshedAttempt.body.requiresReauth).toBe(true);

        // 2. Old/stale access token without googleCredential -> 401
        const oldAttempt = await request(app)
          .delete('/api/user/account')
          .set('Authorization', `Bearer ${token}`)
          .send({});
        expect(oldAttempt.status).toBe(401);

        // 3. Invalid Google credential -> 401
        jest.spyOn(OAuth2Client.prototype as any, 'verifyIdToken').mockRejectedValueOnce(new Error('Invalid token'));
        const invalidCredRes = await request(app)
          .delete('/api/user/account')
          .set('Authorization', `Bearer ${refreshedAccessToken}`)
          .send({ googleCredential: 'bad-id-token' });
        expect(invalidCredRes.status).toBe(401);

        // 4. Credential belonging to a DIFFERENT Google sub (even with matching email!) -> 401
        jest.spyOn(OAuth2Client.prototype as any, 'verifyIdToken').mockResolvedValueOnce({
          getPayload: () => ({
            iss: 'https://accounts.google.com',
            sub: 'different-google-sub-999',
            email: user.email,
            email_verified: true,
          }),
        } as any);
        const wrongSubRes = await request(app)
          .delete('/api/user/account')
          .set('Authorization', `Bearer ${refreshedAccessToken}`)
          .send({ googleCredential: 'wrong-account-token' });
        expect(wrongSubRes.status).toBe(401);

        // 5. Valid fresh Google credential for exact matching sub -> 200 & revokes JWT!
        jest.spyOn(OAuth2Client.prototype as any, 'verifyIdToken').mockResolvedValueOnce({
          getPayload: () => ({
            iss: 'https://accounts.google.com',
            sub: 'google-sub-123',
            email: user.email,
            email_verified: true,
          }),
        } as any);
        const okRes = await request(app)
          .delete('/api/user/account')
          .set('Authorization', `Bearer ${refreshedAccessToken}`)
          .send({ googleCredential: 'valid-matching-google-token' });
        expect(okRes.status).toBe(200);

        const meAfter = await request(app)
          .get('/api/user/profile')
          .set('Authorization', `Bearer ${refreshedAccessToken}`);
        expect(meAfter.status).toBe(401);
      } finally {
        process.env.GOOGLE_CLIENT_ID = prevClientId;
      }
    });

    it('should handle partial Cloudinary failure via durable outbox, survive restart, and recover on retry', async () => {
      const { user, token } = await createTestUser();
      await prisma.medicalReport.createMany({
        data: [
          {
            userId: user.id,
            fileUrl: 'https://res.cloudinary.com/demo/image/authenticated/pulse_reports/b3_part1.jpg',
            publicId: 'pulse_reports/b3_part1',
            deliveryType: 'authenticated',
            resourceType: 'image',
            reportType: 'CBC',
            status: 'OCR_COMPLETED',
          },
          {
            userId: user.id,
            fileUrl: 'https://res.cloudinary.com/demo/image/authenticated/pulse_reports/b3_part2.jpg',
            publicId: 'pulse_reports/b3_part2',
            deliveryType: 'authenticated',
            resourceType: 'image',
            reportType: 'CBC',
            status: 'OCR_COMPLETED',
          },
        ]
      });

      const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
      // Asset 1 succeeds, Asset 2 fails -> User deleted atomically, Asset 2 remains in durable outbox
      jest.spyOn(fileSecurity, 'destroyCloudinaryAsset')
        .mockResolvedValueOnce({ success: true, result: 'ok' })
        .mockResolvedValueOnce({ success: false, result: 'cloudinary_timeout' });

      const delRes = await request(app)
        .delete('/api/user/account')
        .set('Authorization', `Bearer ${token}`)
        .send({ password: 'CanonicalSecurePass123!' });
      expect(delRes.status).toBe(200);

      // User and DB records deleted; JWT revoked
      expect(await prisma.user.findUnique({ where: { id: user.id } })).toBeNull();
      const meAfter = await request(app).get('/api/user/profile').set('Authorization', `Bearer ${token}`);
      expect(meAfter.status).toBe(401);

      // Asset 2 outbox entry survived in PostgreSQL
      const outboxKey2 = 'cleanup_asset:authenticated:image:pulse_reports/b3_part2';
      expect(await prisma.accountLockout.findUnique({ where: { identifier: outboxKey2 } })).not.toBeNull();
      expect(await prisma.accountLockout.findUnique({ where: { identifier: 'cleanup_asset:authenticated:image:pulse_reports/b3_part1' } })).toBeNull();

      // Simulate server restart / retry window elapsed calling processPendingCloudinaryCleanups
      await prisma.accountLockout.update({ where: { identifier: outboxKey2 }, data: { lockedUntil: null } });
      jest.spyOn(fileSecurity, 'destroyCloudinaryAsset').mockResolvedValueOnce({ success: true, result: 'ok' });
      const retryResult = await processPendingCloudinaryCleanups([outboxKey2]);
      expect(retryResult.processed).toBe(1);
      expect(retryResult.failed).toBe(0);
      expect(await prisma.accountLockout.findUnique({ where: { identifier: outboxKey2 } })).toBeNull();
      warnSpy.mockRestore();
    });

    it('should preserve both DB user and Cloudinary assets if PostgreSQL transaction fails', async () => {
      const { user, token } = await createTestUser();
      await prisma.medicalReport.create({
        data: {
          userId: user.id,
          fileUrl: 'https://res.cloudinary.com/demo/image/authenticated/pulse_reports/b3_txfail.jpg',
          publicId: 'pulse_reports/b3_txfail',
          deliveryType: 'authenticated',
          resourceType: 'image',
          reportType: 'CBC',
          status: 'OCR_COMPLETED',
        }
      });

      const destroySpy = jest.spyOn(fileSecurity, 'destroyCloudinaryAsset');
      const errSpy = jest.spyOn(console, 'error').mockImplementation();
      jest.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('Simulated DB failure'));

      const res = await request(app)
        .delete('/api/user/account')
        .set('Authorization', `Bearer ${token}`)
        .send({ password: 'CanonicalSecurePass123!' });
      expect(res.status).toBe(500);
      // Cloudinary was never touched because DB tx aborted first
      expect(destroySpy).not.toHaveBeenCalled();
      expect(await prisma.user.findUnique({ where: { id: user.id } })).not.toBeNull();
      errSpy.mockRestore();
    });

    it('should reject duplicate concurrent deletion requests cleanly', async () => {
      const { user, token } = await createTestUser();
      await prisma.medicalReport.create({
        data: {
          userId: user.id,
          fileUrl: 'https://res.cloudinary.com/demo/image/authenticated/pulse_reports/b3_dup.jpg',
          publicId: 'pulse_reports/b3_dup',
          deliveryType: 'authenticated',
          resourceType: 'image',
          reportType: 'CBC',
          status: 'OCR_COMPLETED',
        }
      });

      // Delay Cloudinary slightly so second request races while lock is held
      jest.spyOn(fileSecurity, 'destroyCloudinaryAsset').mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve({ success: true, result: 'ok' }), 150))
      );

      const [r1, r2] = await Promise.all([
        request(app).delete('/api/user/account').set('Authorization', `Bearer ${token}`).send({ password: 'CanonicalSecurePass123!' }),
        request(app).delete('/api/user/account').set('Authorization', `Bearer ${token}`).send({ password: 'CanonicalSecurePass123!' }),
      ]);

      const statuses = [r1.status, r2.status].sort();
      expect(statuses).toContain(200);
      expect(statuses.some((s) => s === 409 || s === 401)).toBe(true);
    });
  });

  // ==========================================================================
  // PART 2 — SOS Security (Finding 08)
  // ==========================================================================
  describe('Finding 08: SOS Coordinate Validation & Redis-Backed Rate Limiting', () => {
    let sosUserId: string;
    let sosToken: string;

    beforeAll(async () => {
      const user = await prisma.user.create({
        data: {
          email: `b3_sos_${Date.now()}@example.com`,
          name: 'Batch 3 SOS User',
          passwordHash: '$2b$10$abcdefghijklmnopqrstuvwxyz123456',
          role: 'USER',
        }
      });
      sosUserId = user.id;
      sosToken = jwt.sign({ id: user.id, email: user.email, role: user.role, v: 1, purpose: 'access' }, JWT_SECRET, { expiresIn: '1h' });

      await prisma.emergencyContact.create({
        data: {
          userId: sosUserId,
          name: 'Emergency Contact',
          phoneNumber: '+919876543210',
          relationship: 'Family',
        }
      });
    });

    afterAll(async () => {
      await prisma.accountLockout.deleteMany({ where: { identifier: { contains: sosUserId } } });
      await prisma.emergencyContact.deleteMany({ where: { userId: sosUserId } });
      await prisma.user.deleteMany({ where: { id: sosUserId } });
    });

    it('should reject unauthenticated SOS requests', async () => {
      const res = await request(app).post('/api/emergency/panic').send({ lat: 12.97, lng: 77.59 });
      expect(res.status).toBe(401);
    });

    it('should reject invalid, missing, NaN, Infinity, and out-of-range coordinates', async () => {
      const badCoordsUser = await prisma.user.create({
        data: {
          email: `b3_sos_bad_${Date.now()}@example.com`,
          name: 'Batch 3 SOS Bad Coords User',
          passwordHash: '$2b$10$abcdefghijklmnopqrstuvwxyz123456',
          role: 'USER',
        }
      });
      const badCoordsToken = jwt.sign(
        { id: badCoordsUser.id, email: badCoordsUser.email, role: badCoordsUser.role, v: 1, purpose: 'access' },
        JWT_SECRET,
        { expiresIn: '1h' }
      );

      try {
        const badPayloads = [
          {},
          { lat: 91, lng: 77 },
          { lat: -91, lng: 77 },
          { lat: 12, lng: 181 },
          { lat: 12, lng: -181 },
          { lat: '12.97', lng: '77.59' },
          { lat: NaN, lng: 77.59 },
          { lat: Infinity, lng: 77.59 },
          { lat: 'bad', lng: 'bad' },
        ];

        // Test first 3 with badCoordsToken (within sosUserLimiter max=3) and remaining with fresh user
        for (let i = 0; i < badPayloads.length; i++) {
          const tok = i < 3
            ? badCoordsToken
            : jwt.sign({ id: `sos-bad-${i}`, email: 'x@example.com', role: 'USER', v: 1, purpose: 'access' }, JWT_SECRET, { expiresIn: '1h' });
          const res = await request(app)
            .post('/api/emergency/panic')
            .set('Authorization', `Bearer ${tok}`)
            .set('X-Forwarded-For', nextIp())
            .send(badPayloads[i]);
          expect(res.status).toBe(400);
        }
      } finally {
        await prisma.user.deleteMany({ where: { id: badCoordsUser.id } });
      }
    });

    it('should accept valid coordinates (including 0,0) and block immediate duplicate submission', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation();

      const res1 = await request(app)
        .post('/api/emergency/panic')
        .set('Authorization', `Bearer ${sosToken}`)
        .set('X-Forwarded-For', nextIp())
        .send({ lat: 0, lng: 0 });
      expect(res1.status).toBe(200);
      expect(res1.body.results).toHaveLength(1);

      // Never log coordinates or phone numbers
      const loggedText = logSpy.mock.calls.map(c => c.join(' ')).join('\n');
      expect(loggedText).not.toContain('9876543210');
      expect(loggedText).not.toContain('maps.google.com');

      // Immediate duplicate within 15s -> 429
      const dupRes = await request(app)
        .post('/api/emergency/panic')
        .set('Authorization', `Bearer ${sosToken}`)
        .set('X-Forwarded-For', nextIp())
        .send({ lat: 12.9716, lng: 77.5946 });
      expect(dupRes.status).toBe(429);

      logSpy.mockRestore();
    });

    it('should fail closed (503) in production when Redis is unavailable for SOS panic', async () => {
      const prevEnv = process.env.NODE_ENV;
      const errSpy = jest.spyOn(console, 'error').mockImplementation();
      try {
        process.env.NODE_ENV = 'production';
        jest.spyOn(redisConfig, 'isRedisReady').mockReturnValue(false);

        const res = await request(app)
          .post('/api/emergency/panic')
          .set('Authorization', `Bearer ${sosToken}`)
          .set('X-Forwarded-For', nextIp())
          .send({ lat: 12.9716, lng: 77.5946 });
        expect(res.status).toBe(503);
      } finally {
        process.env.NODE_ENV = prevEnv;
        errSpy.mockRestore();
      }
    });
  });

  // ==========================================================================
  // PART 3 — Geocoding Security (Finding 09)
  // ==========================================================================
  describe('Finding 09: Geocoding Auth, Input Validation, SSRF & Rate Limiting', () => {
    let geoUserId: string;
    let geoToken: string;

    beforeAll(async () => {
      const user = await prisma.user.create({
        data: {
          email: `b3_geo_${Date.now()}@example.com`,
          name: 'Batch 3 Geo User',
          passwordHash: '$2b$10$abcdefghijklmnopqrstuvwxyz123456',
          role: 'USER',
        }
      });
      geoUserId = user.id;
      geoToken = jwt.sign({ id: user.id, email: user.email, role: user.role, v: 1, purpose: 'access' }, JWT_SECRET, { expiresIn: '1h' });
    });

    afterAll(async () => {
      await prisma.user.deleteMany({ where: { id: geoUserId } });
    });

    it('should reject unauthenticated requests to /api/geocoding/geocode', async () => {
      const res = await request(app).get('/api/geocoding/geocode?q=Bengaluru');
      expect(res.status).toBe(401);
    });

    it('should reject excessively long input, URL injection, and malformed coordinates', async () => {
      const longQuery = 'a'.repeat(205);
      const rLong = await request(app)
        .get(`/api/geocoding/geocode?q=${longQuery}`)
        .set('Authorization', `Bearer ${geoToken}`)
        .set('X-Forwarded-For', nextIp());
      expect(rLong.status).toBe(400);

      const rUrlInj = await request(app)
        .get('/api/geocoding/geocode?q=https://evil.example.com/ssrf')
        .set('Authorization', `Bearer ${geoToken}`)
        .set('X-Forwarded-For', nextIp());
      expect(rUrlInj.status).toBe(400);

      const rBadCoords = await request(app)
        .get('/api/geocoding/reverse-geocode?lat=999&lng=abc')
        .set('X-Forwarded-For', nextIp());
      expect(rBadCoords.status).toBe(400);
    });

    it('should proxy valid /geocode to Nominatim without hardcoded developer email and sanitize errors/timeouts', async () => {
      jest.spyOn(https, 'get').mockImplementation((opts: any, cb: any) => {
        expect(opts.hostname).toBe('nominatim.openstreetmap.org');
        expect(opts.headers['User-Agent']).not.toContain('deepa@pulseapp.com');

        const fakeRes = new EventEmitter() as any;
        cb(fakeRes);
        fakeRes.emit('data', Buffer.from(JSON.stringify([{
          lat: '12.9716',
          lon: '77.5946',
          display_name: 'Bengaluru, Karnataka, India',
          address: { city: 'Bengaluru', state: 'Karnataka' },
        }])));
        fakeRes.emit('end');
        return { on: jest.fn() } as any;
      });

      const okRes = await request(app)
        .get('/api/geocoding/geocode?q=Bengaluru')
        .set('Authorization', `Bearer ${geoToken}`)
        .set('X-Forwarded-For', nextIp());
      expect(okRes.status).toBe(200);
      expect(okRes.body.city).toBe('Bengaluru');

      // Timeout simulation -> 504
      jest.spyOn(https, 'get').mockImplementation((_opts: any, _cb: any) => {
        const reqEmitter = new EventEmitter() as any;
        reqEmitter.destroy = jest.fn();
        setImmediate(() => reqEmitter.emit('timeout'));
        return reqEmitter;
      });
      const timeoutRes = await request(app)
        .get('/api/geocoding/geocode?q=Bengaluru')
        .set('Authorization', `Bearer ${geoToken}`)
        .set('X-Forwarded-For', nextIp());
      expect(timeoutRes.status).toBe(504);
    });

    it('should enforce fail-closed 503 on geocoding in production when Redis is unavailable', async () => {
      const prevEnv = process.env.NODE_ENV;
      const errSpy = jest.spyOn(console, 'error').mockImplementation();
      try {
        process.env.NODE_ENV = 'production';
        jest.spyOn(redisConfig, 'isRedisReady').mockReturnValue(false);

        const res = await request(app)
          .get('/api/geocoding/reverse-geocode?lat=12.9716&lng=77.5946')
          .set('X-Forwarded-For', nextIp());
        expect(res.status).toBe(503);
      } finally {
        process.env.NODE_ENV = prevEnv;
        errSpy.mockRestore();
      }
    });
  });
});
