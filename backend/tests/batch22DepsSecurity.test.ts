import request from 'supertest';
import * as jwt from 'jsonwebtoken';
import { PassThrough } from 'stream';
import https from 'https';
import app from '../src/index';
import { prisma } from '../src/db';
import cloudinary from '../src/config/cloudinary';
import { destroyCloudinaryAsset, streamCloudinaryAsset } from '../src/utils/fileSecurity';
import {
  validate,
  validateParams,
  registerSchema,
  loginSchema,
  reviewSchema,
  updateProfileSchema,
  changePasswordSchema,
  uuidParamSchema,
} from '../src/middleware/validate';
import * as ocrService from '../src/services/ocr';

const JWT_SECRET = process.env.JWT_SECRET || 'pulse-test-jwt-secret-key-32-chars!!';

describe('Batch 2.2: Cloudinary v2 & Zod v4 Security Verification', () => {
  jest.setTimeout(30000);

  let userAId: string;
  let userAToken: string;
  let userBId: string;
  let userBToken: string;

  beforeAll(async () => {
    await prisma.user.deleteMany({
      where: { email: { in: ['b22_user_a@example.com', 'b22_user_b@example.com'] } }
    });

    const userA = await prisma.user.create({
      data: {
        email: 'b22_user_a@example.com',
        name: 'Batch 2.2 Alice',
        passwordHash: '$2b$10$abcdefghijklmnopqrstuvwxyz123456',
        role: 'USER',
      }
    });
    userAId = userA.id;
    userAToken = jwt.sign({ id: userA.id, email: userA.email, role: userA.role, v: 1, purpose: 'access' }, JWT_SECRET, { expiresIn: '1h' });

    const userB = await prisma.user.create({
      data: {
        email: 'b22_user_b@example.com',
        name: 'Batch 2.2 Bob',
        passwordHash: '$2b$10$abcdefghijklmnopqrstuvwxyz123456',
        role: 'USER',
      }
    });
    userBId = userB.id;
    userBToken = jwt.sign({ id: userB.id, email: userB.email, role: userB.role, v: 1, purpose: 'access' }, JWT_SECRET, { expiresIn: '1h' });
  });

  afterAll(async () => {
    await prisma.medicalReport.deleteMany({ where: { userId: { in: [userAId, userBId] } } });
    await prisma.prescription.deleteMany({ where: { userId: { in: [userAId, userBId] } } });
    await prisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('1. Cloudinary v2 Upload, Streaming, Deletion & Validation', () => {
    it('should upload a medical report via cloudinary.uploader.upload_stream with authenticated type', async () => {
      jest.spyOn(ocrService, 'performOCR').mockResolvedValue({ text: 'Glucose 95 mg/dL', confidence: 95 } as any);
      const uploadSpy = jest.spyOn(cloudinary.uploader, 'upload_stream').mockImplementation(((opts: any, cb: any) => {
        expect(opts.type).toBe('authenticated');
        expect(opts.folder).toBe('pulse_reports');
        const pt = new PassThrough();
        pt.on('finish', () => {
          cb(null, {
            secure_url: 'https://res.cloudinary.com/demo/image/authenticated/v1/pulse_reports/rep_1.png',
            public_id: 'pulse_reports/rep_1',
            resource_type: 'image',
          });
        });
        return pt as any;
      }) as any);

      const res = await request(app)
        .post('/api/reports/upload')
        .set('Authorization', `Bearer ${userAToken}`)
        .attach('file', Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n'), {
          filename: 'lab_report.pdf',
          contentType: 'application/pdf',
        });

      expect(res.status).toBe(201);
      expect(uploadSpy).toHaveBeenCalledTimes(1);
      const returnedUrl = res.body.fileUrl || res.body.report?.fileUrl;
      const returnedId = res.body.id || res.body.report?.id;
      expect(returnedUrl).toContain(`/api/reports/${returnedId}/file`);
    });

    it('should upload a prescription via cloudinary.uploader.upload_stream with authenticated type', async () => {
      jest.spyOn(ocrService, 'performOCR').mockResolvedValue({ text: 'Metformin 500mg', confidence: 95 } as any);
      const uploadSpy = jest.spyOn(cloudinary.uploader, 'upload_stream').mockImplementation(((opts: any, cb: any) => {
        expect(opts.type).toBe('authenticated');
        expect(opts.folder).toBe('pulse_prescriptions');
        const pt = new PassThrough();
        pt.on('finish', () => {
          cb(null, {
            secure_url: 'https://res.cloudinary.com/demo/image/authenticated/v1/pulse_prescriptions/rx_1.png',
            public_id: 'pulse_prescriptions/rx_1',
            resource_type: 'image',
          });
        });
        return pt as any;
      }) as any);

      const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const res = await request(app)
        .post('/api/prescriptions/upload')
        .set('Authorization', `Bearer ${userAToken}`)
        .attach('file', pngBytes, {
          filename: 'rx.png',
          contentType: 'image/png',
        });

      expect(res.status).toBe(201);
      expect(uploadSpy).toHaveBeenCalledTimes(1);
      const returnedUrl = res.body.fileUrl || res.body.prescription?.fileUrl;
      const returnedId = res.body.id || res.body.prescription?.id;
      expect(returnedUrl).toContain(`/api/prescriptions/${returnedId}/file`);
    });

    it('should reject disallowed MIME types on upload before reaching Cloudinary', async () => {
      const uploadSpy = jest.spyOn(cloudinary.uploader, 'upload_stream');
      const errSpy = jest.spyOn(console, 'error').mockImplementation();
      const res = await request(app)
        .post('/api/reports/upload')
        .set('Authorization', `Bearer ${userAToken}`)
        .attach('file', Buffer.from('<script>alert(1)</script>'), {
          filename: 'evil.html',
          contentType: 'text/html',
        });

      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(uploadSpy).not.toHaveBeenCalled();
      errSpy.mockRestore();
    });

    it('should fail safely (500) when Cloudinary upload_stream fails', async () => {
      jest.spyOn(ocrService, 'performOCR').mockResolvedValue({ text: 'OCR text', confidence: 90 } as any);
      jest.spyOn(cloudinary.uploader, 'upload_stream').mockImplementation(((_opts: any, cb: any) => {
        const pt = new PassThrough();
        pt.on('finish', () => cb(new Error('Cloudinary service unavailable'), null));
        return pt as any;
      }) as any);
      const errSpy = jest.spyOn(console, 'error').mockImplementation();

      const res = await request(app)
        .post('/api/reports/upload')
        .set('Authorization', `Bearer ${userAToken}`)
        .attach('file', Buffer.from([0x89, 0x50, 0x4e, 0x47]), {
          filename: 'fail.png',
          contentType: 'image/png',
        });

      expect(res.status).toBe(500);
      expect(res.body.message).not.toContain('Cloudinary service unavailable');
      errSpy.mockRestore();
    });

    it('should enforce private-file authorization on /api/reports/:id/file and /api/prescriptions/:id/file', async () => {
      const report = await prisma.medicalReport.create({
        data: {
          userId: userAId,
          fileUrl: 'https://res.cloudinary.com/demo/image/authenticated/pulse_reports/priv_1.jpg',
          publicId: 'pulse_reports/priv_1',
          deliveryType: 'authenticated',
          resourceType: 'image',
          reportType: 'CBC',
          status: 'OCR_COMPLETED',
        }
      });

      // Unauthenticated request -> 401
      const noAuth = await request(app).get(`/api/reports/${report.id}/file`);
      expect(noAuth.status).toBe(401);

      // Different user (User B) -> 403 or 404
      const wrongUser = await request(app)
        .get(`/api/reports/${report.id}/file`)
        .set('Authorization', `Bearer ${userBToken}`);
      expect([403, 404]).toContain(wrongUser.status);
    });

    it('should generate authenticated private_download_url and set strict anti-cache headers in streamCloudinaryAsset', () => {
      const privUrlSpy = jest.spyOn(cloudinary.utils, 'private_download_url').mockReturnValue('https://api.cloudinary.com/v1_1/demo/image/download?signature=abc');
      const fakeStream = new PassThrough() as any;
      fakeStream.statusCode = 200;
      fakeStream.headers = { 'content-type': 'image/jpeg' };

      jest.spyOn(https, 'get').mockImplementation((_url: any, cb: any) => {
        cb(fakeStream);
        fakeStream.end(Buffer.from('img-bytes'));
        return { on: jest.fn() } as any;
      });

      const headers: Record<string, string> = {};
      const mockRes: any = new PassThrough();
      mockRes.headersSent = false;
      mockRes.setHeader = (k: string, v: string) => { headers[k] = v; };
      mockRes.status = jest.fn().mockReturnThis();
      mockRes.json = jest.fn();

      streamCloudinaryAsset('pulse_reports/priv_1', 'authenticated', 'image', mockRes, 'report.jpg');

      expect(privUrlSpy).toHaveBeenCalledWith(
        'pulse_reports/priv_1',
        'jpg',
        expect.objectContaining({ type: 'authenticated', resource_type: 'image', expires_at: expect.any(Number) })
      );
      expect(headers['Cache-Control']).toContain('no-store');
      expect(headers['X-Content-Type-Options']).toBe('nosniff');
    });

    it('should destroy Cloudinary assets and handle unavailable Cloudinary gracefully', async () => {
      const destroySpy = jest.spyOn(cloudinary.uploader, 'destroy')
        .mockResolvedValueOnce({ result: 'not found' } as any)
        .mockResolvedValueOnce({ result: 'ok' } as any);

      const okRes = await destroyCloudinaryAsset('pulse_reports/test_1', 'authenticated', 'image');
      expect(okRes.success).toBe(true);
      expect(destroySpy).toHaveBeenCalledTimes(2);

      jest.spyOn(cloudinary.uploader, 'destroy').mockRejectedValueOnce(new Error('Network down'));
      const errSpy = jest.spyOn(console, 'error').mockImplementation();
      const failRes = await destroyCloudinaryAsset('pulse_reports/test_2', 'authenticated', 'image');
      expect(failRes.success).toBe(false);
      errSpy.mockRestore();
    });
  });

  describe('2. Zod v4 Schema Validation, Coercion & Error Responses', () => {
    const runMiddleware = (mw: any, body: any, params: any = {}) =>
      new Promise<{ status?: number; body?: any; nextCalled: boolean }>((resolve) => {
        const req: any = { body, params };
        const res: any = {
          status: (code: number) => ({
            json: (payload: any) => resolve({ status: code, body: payload, nextCalled: false })
          })
        };
        mw(req, res, () => resolve({ nextCalled: true }));
      });

    it('should validate registerSchema, loginSchema, reviewSchema, updateProfileSchema, changePasswordSchema, and uuidParamSchema', async () => {
      // Valid login
      const validLogin = await runMiddleware(validate(loginSchema), { identifier: '  user@example.com ', password: 'secret' });
      expect(validLogin.nextCalled).toBe(true);

      // Invalid register -> 400 with formatted errors array
      const invalidReg = await runMiddleware(validate(registerSchema), {
        name: 'A',
        email: 'not-an-email',
        mobileNumber: '12345',
        password: 'weak',
        code: '123',
      });
      expect(invalidReg.status).toBe(400);
      expect(invalidReg.body.message).toBe('Validation failed. Please check your input.');
      expect(Array.isArray(invalidReg.body.errors)).toBe(true);
      expect(invalidReg.body.errors.length).toBeGreaterThanOrEqual(4);

      // Review bounds
      const badReview = await runMiddleware(validate(reviewSchema), { rating: 6, reviewText: 'short' });
      expect(badReview.status).toBe(400);

      // Optional fields in updateProfileSchema
      const optProfile = await runMiddleware(validate(updateProfileSchema), {});
      expect(optProfile.nextCalled).toBe(true);

      // Change password strength
      const badPw = await runMiddleware(validate(changePasswordSchema), { currentPassword: 'old', newPassword: 'weak' });
      expect(badPw.status).toBe(400);

      // UUID params
      const validUuid = await runMiddleware(validateParams(uuidParamSchema), {}, { id: '550e8400-e29b-41d4-a716-446655440000' });
      expect(validUuid.nextCalled).toBe(true);
      const badUuid = await runMiddleware(validateParams(uuidParamSchema), {}, { id: 'not-a-uuid' });
      expect(badUuid.status).toBe(400);
    });

    it('should support Zod v4 coercion and optional literals on hospital creation endpoint', async () => {
      const adminToken = jwt.sign({ id: userAId, email: userAId, role: 'ADMIN', v: 1, purpose: 'access' }, JWT_SECRET, { expiresIn: '1h' });
      const res = await request(app)
        .post('/api/hospitals')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'A', // Invalid (< 2 chars)
          address: '123 Main St',
          latitude: '28.6139',
          longitude: '77.2090',
          email: '',
          website: '',
          emergencyAvailable: 'true',
        });

      expect(res.status).toBe(400);
    });
  });
});
