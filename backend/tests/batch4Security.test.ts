import request from 'supertest';
import * as bcrypt from 'bcryptjs';
import * as jwt from 'jsonwebtoken';
import app from '../src/index';
import { prisma } from '../src/db';
import * as aiService from '../src/services/ai';
import * as fileSecurity from '../src/utils/fileSecurity';
import {
  processPendingCloudinaryCleanups,
  computeCleanupBackoffMs,
  startCloudinaryCleanupWorker,
  stopCloudinaryCleanupWorker,
  MAX_CLEANUP_RETRIES,
  MAX_CLEANUP_BACKOFF_MS,
} from '../src/routes/user';

const JWT_SECRET = process.env.JWT_SECRET || 'pulse-test-jwt-secret-key-32-chars!!';

let _ipCounter = 50;
const nextIp = () => `198.51.100.${(_ipCounter++ % 200) + 10}`;

describe('Batch 4: Cookie/CSRF Auth, Transactional Medical Integrity & Cloudinary Outbox Worker', () => {
  jest.setTimeout(45000);

  let userAId: string;
  let userAEmail: string;
  let userAToken: string;
  let userBId: string;
  let userBToken: string;

  beforeAll(async () => {
    userAEmail = `b4_user_a_${Date.now()}@example.com`;
    const passwordHash = await bcrypt.hash('CanonicalSecurePass123!', 10);

    const userA = await prisma.user.create({
      data: {
        email: userAEmail,
        name: 'Batch 4 Alice',
        passwordHash,
        role: 'USER',
        authProvider: 'EMAIL',
      }
    });
    userAId = userA.id;
    userAToken = jwt.sign({ id: userA.id, email: userA.email, role: userA.role, v: 1, purpose: 'access' }, JWT_SECRET, { expiresIn: '1h' });

    const userB = await prisma.user.create({
      data: {
        email: `b4_user_b_${Date.now()}@example.com`,
        name: 'Batch 4 Bob',
        passwordHash,
        role: 'USER',
        authProvider: 'EMAIL',
      }
    });
    userBId = userB.id;
    userBToken = jwt.sign({ id: userB.id, email: userB.email, role: userB.role, v: 1, purpose: 'access' }, JWT_SECRET, { expiresIn: '1h' });
  });

  afterAll(async () => {
    stopCloudinaryCleanupWorker();
    await prisma.accountLockout.deleteMany({ where: { identifier: { contains: 'b4_' } } });
    await prisma.medicalReport.deleteMany({ where: { userId: { in: [userAId, userBId] } } });
    await prisma.prescription.deleteMany({ where: { userId: { in: [userAId, userBId] } } });
    await prisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ==========================================================================
  // PART 1 — HttpOnly Cookie Refresh & CSRF Protection
  // ==========================================================================
  describe('Part 1: HttpOnly Refresh Cookie & CSRF Protection', () => {
    it('should set HttpOnly pulse_rf cookie on login, enforce X-Requested-With CSRF on cookie refresh/logout, and clear cookie on logout', async () => {
      const loginRes = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', nextIp())
        .send({ identifier: userAEmail, password: 'CanonicalSecurePass123!' });
      expect(loginRes.status).toBe(200);

      const cookies = loginRes.headers['set-cookie'] as unknown as string[];
      expect(Array.isArray(cookies)).toBe(true);
      const rfCookie = cookies.find((c) => c.startsWith('pulse_rf='));
      expect(rfCookie).toBeDefined();
      expect(rfCookie).toContain('HttpOnly');

      // Cookie refresh WITHOUT X-Requested-With header -> 403 CSRF rejected
      const csrfFail = await request(app)
        .post('/api/auth/refresh')
        .set('X-Forwarded-For', nextIp())
        .set('Cookie', rfCookie!.split(';')[0])
        .send({});
      expect(csrfFail.status).toBe(403);

      // Cookie refresh WITH X-Requested-With: PulseClient -> 200 and rotates cookie
      const refreshOk = await request(app)
        .post('/api/auth/refresh')
        .set('X-Forwarded-For', nextIp())
        .set('Cookie', rfCookie!.split(';')[0])
        .set('X-Requested-With', 'PulseClient')
        .send({});
      expect(refreshOk.status).toBe(200);
      expect(refreshOk.body.token).toBeDefined();

      const rotatedCookies = refreshOk.headers['set-cookie'] as unknown as string[];
      const rotatedRfCookie = rotatedCookies.find((c) => c.startsWith('pulse_rf='));
      expect(rotatedRfCookie).toBeDefined();

      // Cookie logout WITHOUT X-Requested-With -> 403
      const logoutCsrfFail = await request(app)
        .post('/api/auth/logout')
        .set('Cookie', rotatedRfCookie!.split(';')[0])
        .send({});
      expect(logoutCsrfFail.status).toBe(403);

      // Cookie logout WITH X-Requested-With -> 200 and clears DB refreshToken
      const logoutOk = await request(app)
        .post('/api/auth/logout')
        .set('Cookie', rotatedRfCookie!.split(';')[0])
        .set('X-Requested-With', 'PulseClient')
        .send({});
      expect(logoutOk.status).toBe(200);

      const userInDb = await prisma.user.findUnique({ where: { id: userAId } });
      expect(userInDb!.refreshToken).toBeNull();
    });
  });

  // ==========================================================================
  // PART 2 — Medical Data Integrity (Transactional Verification)
  // ==========================================================================
  describe('Part 2: Transactional Report & Prescription Verification (Finding 11)', () => {
    it('should atomically verify a medical report and preserve prior valid records if transaction fails', async () => {
      const report = await prisma.medicalReport.create({
        data: {
          userId: userAId,
          fileUrl: 'https://res.cloudinary.com/demo/image/authenticated/b4_rep.jpg',
          publicId: 'pulse_reports/b4_rep',
          reportType: 'CBC',
          status: 'ANALYZED',
          ocrResult: { create: { rawText: 'Hemoglobin 13.5 g/dL' } },
          values: {
            create: [{
              key: 'Hemoglobin',
              value: 13.5,
              unit: 'g/dL',
              referenceRange: '12-16',
              isAbnormal: false,
              description: 'Original valid value',
              category: 'CBC',
            }]
          },
          summary: {
            create: {
              healthSummary: 'Original valid summary',
              normalFindingsCount: 1,
              abnormalFindingsCount: 0,
              overallStatus: 'STABLE',
            }
          }
        }
      });

      // Cross-user access -> 404
      const crossUser = await request(app)
        .post(`/api/reports/${report.id}/verify`)
        .set('Authorization', `Bearer ${userBToken}`)
        .send({ verifiedData: { reportType: 'CBC' } });
      expect(crossUser.status).toBe(404);

      // Unauthenticated -> 401
      const noAuth = await request(app)
        .post(`/api/reports/${report.id}/verify`)
        .send({ verifiedData: { reportType: 'CBC' } });
      expect(noAuth.status).toBe(401);

      // Simulate transaction failure after Gemini returns -> original values MUST be preserved!
      jest.spyOn(aiService, 'parseMedicalReportWithGemini').mockResolvedValueOnce({
        tokensUsed: 100,
        result: {
          summary: 'New summary that should roll back',
          status: 'STABLE',
          values: [{ key: 'WBC', value: 7000, unit: '/uL', referenceRange: '4000-11000', isAbnormal: false, description: '' }],
          specialists: [],
          healthHabits: [],
        }
      } as any);
      jest.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('Simulated DB insert failure'));
      const errSpy = jest.spyOn(console, 'error').mockImplementation();

      const failRes = await request(app)
        .post(`/api/reports/${report.id}/verify`)
        .set('Authorization', `Bearer ${userAToken}`)
        .send({ verifiedData: { reportType: 'CBC' } });
      expect(failRes.status).toBe(500);
      errSpy.mockRestore();

      // Original valid value & summary MUST still be intact!
      const preservedValues = await prisma.medicalReportValue.findMany({ where: { medicalReportId: report.id } });
      expect(preservedValues).toHaveLength(1);
      expect(preservedValues[0].description).toBe('Original valid value');

      // Now succeed cleanly
      jest.spyOn(aiService, 'parseMedicalReportWithGemini').mockResolvedValueOnce({
        tokensUsed: 150,
        result: {
          summary: 'Updated verified summary',
          status: 'STABLE',
          values: [{ key: 'Hemoglobin', value: 14.0, unit: 'g/dL', referenceRange: '12-16', isAbnormal: false, description: 'Updated' }],
          specialists: [{ specialtyName: 'General Medicine', confidenceScore: 0.9, reason: 'Routine' }],
          healthHabits: ['Stay hydrated'],
        }
      } as any);

      const okRes = await request(app)
        .post(`/api/reports/${report.id}/verify`)
        .set('Authorization', `Bearer ${userAToken}`)
        .send({ verifiedData: { reportType: 'CBC' } });
      expect(okRes.status).toBe(200);
      expect(okRes.body.summary.healthSummary).toBe('Updated verified summary');
      expect(okRes.body.fileUrl).toContain(`/api/reports/${report.id}/file`);

      // Concurrent verification requests must serialize via FOR UPDATE without duplicating child rows
      jest.spyOn(aiService, 'parseMedicalReportWithGemini').mockResolvedValue({
        tokensUsed: 120,
        result: {
          summary: 'Concurrent serialized summary',
          status: 'STABLE',
          values: [{ key: 'Hemoglobin', value: 14.1, unit: 'g/dL', referenceRange: '12-16', isAbnormal: false, description: 'Serialized' }],
          specialists: [{ specialtyName: 'General Medicine', confidenceScore: 0.9, reason: 'Routine' }],
          healthHabits: [],
        }
      } as any);

      const [cRes1, cRes2] = await Promise.all([
        request(app).post(`/api/reports/${report.id}/verify`).set('Authorization', `Bearer ${userAToken}`).send({ verifiedData: { reportType: 'CBC' } }),
        request(app).post(`/api/reports/${report.id}/verify`).set('Authorization', `Bearer ${userAToken}`).send({ verifiedData: { reportType: 'CBC' } }),
      ]);
      expect(cRes1.status).toBe(200);
      expect(cRes2.status).toBe(200);
      expect(await prisma.medicalReportValue.count({ where: { medicalReportId: report.id } })).toBe(1);
      expect(await prisma.medicalReportSummary.count({ where: { medicalReportId: report.id } })).toBe(1);
      expect(await prisma.specialistRecommendation.count({ where: { medicalReportId: report.id } })).toBe(1);
      jest.restoreAllMocks();
    });

    it('should atomically verify a prescription and preserve prior valid analysis on transaction rollback', async () => {
      const pres = await prisma.prescription.create({
        data: {
          userId: userAId,
          fileUrl: 'https://res.cloudinary.com/demo/image/authenticated/b4_rx.jpg',
          publicId: 'pulse_prescriptions/b4_rx',
          status: 'ANALYZED',
          ocrResult: { create: { rawText: 'Metformin 500mg' } },
          prescriptionAnalysis: {
            create: [{
              medicineName: 'OriginalMed',
              dosage: '500mg',
              instructions: 'Once daily',
              simplifiedExplanation: 'Original explanation',
              sideEffects: 'None',
              drugInteractions: 'None',
            }]
          }
        }
      });

      // Simulated DB transaction failure -> OriginalMed MUST be preserved!
      jest.spyOn(aiService, 'enrichMedicinesWithGemini').mockResolvedValueOnce({
        tokensUsed: 100,
        medicines: [{ name: 'NewMed', dosage: '250mg', instructions: 'BID' }]
      } as any);
      jest.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('Simulated prescription tx failure'));
      const errSpy = jest.spyOn(console, 'error').mockImplementation();

      const failRes = await request(app)
        .post(`/api/prescriptions/${pres.id}/verify`)
        .set('Authorization', `Bearer ${userAToken}`)
        .send({ verifiedData: { medicines: [{ name: 'NewMed' }] } });
      expect(failRes.status).toBe(500);
      errSpy.mockRestore();

      const preserved = await prisma.prescriptionAnalysis.findMany({ where: { prescriptionId: pres.id } });
      expect(preserved).toHaveLength(1);
      expect(preserved[0].medicineName).toBe('OriginalMed');

      // Successful verification
      jest.spyOn(aiService, 'enrichMedicinesWithGemini').mockResolvedValueOnce({
        tokensUsed: 120,
        medicines: [{ name: 'Metformin', dosage: '500mg', instructions: 'Twice daily' }]
      } as any);

      const okRes = await request(app)
        .post(`/api/prescriptions/${pres.id}/verify`)
        .set('Authorization', `Bearer ${userAToken}`)
        .send({ verifiedData: { medicines: [{ name: 'Metformin' }] } });
      expect(okRes.status).toBe(200);
      expect(okRes.body.prescriptionAnalysis[0].medicineName).toBe('Metformin');
    });
  });

  // ==========================================================================
  // PART 3 — Cloudinary Outbox Retry Worker (Backoff, Locking, Dead-Letter)
  // ==========================================================================
  describe('Part 3: Cloudinary Deletion Outbox Retry Worker', () => {
    it('should compute bounded exponential backoff capped at MAX_CLEANUP_BACKOFF_MS', () => {
      expect(computeCleanupBackoffMs(1)).toBe(60_000);
      expect(computeCleanupBackoffMs(2)).toBe(120_000);
      expect(computeCleanupBackoffMs(3)).toBe(240_000);
      expect(computeCleanupBackoffMs(20)).toBe(MAX_CLEANUP_BACKOFF_MS);
    });

    it('should process already-missing assets, apply exponential backoff on failure, respect concurrent claim leases, and dead-letter after max retries', async () => {
      const kMissing = 'cleanup_asset:authenticated:image:b4_missing_asset';
      const kFail = 'cleanup_asset:authenticated:image:b4_failing_asset';
      const kLocked = 'cleanup_asset:authenticated:image:b4_locked_asset';
      const kDead = 'cleanup_asset:authenticated:image:b4_dead_asset';
      const dlKey = 'cleanup_deadletter:authenticated:image:b4_dead_asset';

      await prisma.accountLockout.deleteMany({
        where: { identifier: { in: [kMissing, kFail, kLocked, kDead, dlKey] } }
      });

      await prisma.accountLockout.createMany({
        data: [
          { identifier: kMissing, failedAttempts: 0, lockedUntil: null },
          { identifier: kFail, failedAttempts: 0, lockedUntil: null },
          { identifier: kLocked, failedAttempts: 0, lockedUntil: new Date(Date.now() + 120_000) },
          { identifier: kDead, failedAttempts: MAX_CLEANUP_RETRIES - 1, lockedUntil: null },
        ]
      });

      const errSpy = jest.spyOn(console, 'error').mockImplementation();
      const destroySpy = jest.spyOn(fileSecurity, 'destroyCloudinaryAsset').mockImplementation(async (pubId) => {
        if (pubId === 'b4_missing_asset') return { success: true, result: 'not found', notFound: true };
        return { success: false, result: 'timeout' };
      });

      const res = await processPendingCloudinaryCleanups([kMissing, kFail, kLocked, kDead]);
      expect(res.processed).toBe(1);
      expect(res.failed).toBe(1);
      expect(res.deadLettered).toBe(1);

      // Locked asset was NOT processed concurrently
      expect(destroySpy).not.toHaveBeenCalledWith('b4_locked_asset', expect.any(String), expect.any(String));

      // Missing asset removed from outbox
      expect(await prisma.accountLockout.findUnique({ where: { identifier: kMissing } })).toBeNull();

      // Failing asset retained with failedAttempts=1 and future lockedUntil
      const failRow = await prisma.accountLockout.findUnique({ where: { identifier: kFail } });
      expect(failRow).not.toBeNull();
      expect(failRow!.failedAttempts).toBe(1);
      expect(failRow!.lockedUntil!.getTime()).toBeGreaterThan(Date.now());

      // Max-retried asset moved to dead-letter
      expect(await prisma.accountLockout.findUnique({ where: { identifier: kDead } })).toBeNull();
      expect(await prisma.accountLockout.findUnique({ where: { identifier: dlKey } })).not.toBeNull();

      // Worker start/stop lifecycle
      startCloudinaryCleanupWorker(60_000);
      await stopCloudinaryCleanupWorker();

      errSpy.mockRestore();
      await prisma.accountLockout.deleteMany({
        where: { identifier: { in: [kMissing, kFail, kLocked, kDead, dlKey] } }
      });
    });

    it('should prevent a stale worker from deleting/overwriting a job after its lease was reclaimed', async () => {
      const staleKey = 'cleanup_asset:authenticated:image:pulse_reports/b4_stale_lease';
      await prisma.accountLockout.deleteMany({ where: { identifier: staleKey } });
      await prisma.accountLockout.create({
        data: { identifier: staleKey, failedAttempts: 0, lockedUntil: null }
      });

      // Simulate another worker overwriting lockedUntil while destroyCloudinaryAsset is in flight
      const destroySpy = jest.spyOn(fileSecurity, 'destroyCloudinaryAsset').mockImplementationOnce(async () => {
        await prisma.accountLockout.update({
          where: { identifier: staleKey },
          data: { lockedUntil: new Date(Date.now() + 300_000) }
        });
        return { success: true, result: 'ok' };
      });

      const res = await processPendingCloudinaryCleanups([staleKey]);
      expect(res.processed).toBe(0);
      // Record remains intact because lease was no longer owned by this worker
      expect(await prisma.accountLockout.findUnique({ where: { identifier: staleKey } })).not.toBeNull();

      destroySpy.mockRestore();
      await prisma.accountLockout.deleteMany({ where: { identifier: staleKey } });
    });
  });

  describe('Audit Hardening: CORS Origin Allowlist & Web Refresh Token Body Isolation', () => {
    it('should reject null origin and localhost prefix-spoofed origins in production CORS', async () => {
      const { isAllowedCorsOrigin } = await import('../src/index');
      expect(isAllowedCorsOrigin('null')).toBe(false);
      expect(isAllowedCorsOrigin('http://localhost.evil.com')).toBe(false);
      expect(isAllowedCorsOrigin('https://localhost.attacker.org:8443')).toBe(false);
      expect(isAllowedCorsOrigin('https://pulsehealthcare.in')).toBe(true);
      expect(isAllowedCorsOrigin('capacitor://localhost')).toBe(true);
      expect(isAllowedCorsOrigin('http://localhost:5173')).toBe(true);
    });

    it('should omit refreshToken from JSON body for web browser logins and cookie refreshes while setting HttpOnly cookie', async () => {
      const email = `b4_web_iso_${Date.now()}@example.com`;
      const hash = await bcrypt.hash('Batch4WebPass123!', 10);
      const user = await prisma.user.create({
        data: { name: 'Web Iso User', email, passwordHash: hash, role: 'USER', authProvider: 'EMAIL' }
      });

      try {
        const loginRes = await request(app)
          .post('/api/auth/login')
          .set('X-Client-Platform', 'web')
          .send({ identifier: email, password: 'Batch4WebPass123!' });
        expect(loginRes.status).toBe(200);
        expect(loginRes.body.token).toBeTruthy();
        expect(loginRes.body.refreshToken).toBeUndefined();
        const setCookie = loginRes.headers['set-cookie'];
        const rfCookie = Array.isArray(setCookie) ? setCookie.find((c: string) => c.startsWith('pulse_rf=')) : '';
        expect(rfCookie).toContain('HttpOnly');

        const refreshRes = await request(app)
          .post('/api/auth/refresh')
          .set('Cookie', rfCookie!)
          .set('X-Requested-With', 'PulseClient')
          .set('X-Client-Platform', 'web')
          .send({});
        expect(refreshRes.status).toBe(200);
        expect(refreshRes.body.token).toBeTruthy();
        expect(refreshRes.body.refreshToken).toBeUndefined();
      } finally {
        await prisma.user.deleteMany({ where: { id: user.id } });
      }
    });
  });
});
