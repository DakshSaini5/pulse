import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { prisma } from '../src/db';
import hospitalRoutes from '../src/routes/hospitals';

describe('Server-authorized v2.3.1 test cohort override', () => {
  const JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
  const prevGlobal = process.env.ENABLE_V2_CLASSIFICATION;
  const prevEmails = process.env.V2_CLASSIFICATION_TEST_EMAILS;
  const app = express();
  app.use(express.json());
  app.use('/api/hospitals', hospitalRoutes);

  let allowedUserId = '';
  let blockedUserId = '';
  let hospitalId = '';
  let allowedEmail = '';
  let blockedEmail = '';

  function signAccessToken(id: string, email: string, v: number) {
    return jwt.sign({ id, email, role: 'USER', purpose: 'access', v }, JWT_SECRET, { expiresIn: '15m' });
  }

  beforeAll(async () => {
    delete process.env.ENABLE_V2_CLASSIFICATION;
    allowedUserId = crypto.randomUUID();
    blockedUserId = crypto.randomUUID();
    hospitalId = crypto.randomUUID();
    allowedEmail = `cohort_allowed_${Date.now()}@example.com`;
    blockedEmail = `cohort_blocked_${Date.now()}@example.com`;
    process.env.V2_CLASSIFICATION_TEST_EMAILS = allowedEmail;

    await prisma.user.createMany({
      data: [
        { id: allowedUserId, email: allowedEmail, passwordHash: 'x', name: 'Allowed Cohort' },
        { id: blockedUserId, email: blockedEmail, passwordHash: 'x', name: 'Blocked User' },
      ],
    });
    await prisma.hospital.create({
      data: {
        id: hospitalId,
        name: 'Pracheta Cohort Test Ayurvedic Clinic',
        address: 'Cohort Test, Delhi',
        latitude: 28.6139,
        longitude: 77.2090,
        rating: 0,
        reviewCount: 0,
        emergencyAvailable: false,
        emergencyVerified: false,
        isExcludedFromSearch: false,
        dataSource: 'TEST_FIXTURE_COHORT',
      },
    });
  });

  afterAll(async () => {
    if (prevGlobal === undefined) delete process.env.ENABLE_V2_CLASSIFICATION;
    else process.env.ENABLE_V2_CLASSIFICATION = prevGlobal;
    if (prevEmails === undefined) delete process.env.V2_CLASSIFICATION_TEST_EMAILS;
    else process.env.V2_CLASSIFICATION_TEST_EMAILS = prevEmails;
    await prisma.hospital.deleteMany({ where: { id: hospitalId } });
    await prisma.user.deleteMany({ where: { id: { in: [allowedUserId, blockedUserId] } } });
    await prisma.$disconnect();
  });

  it('rejects unauthenticated requests even with spoofed headers or query parameters', async () => {
    const res = await request(app)
      .get('/api/hospitals?lat=28.6139&lng=77.2090&maxDistance=5&query=Pracheta&v2=true&ENABLE_V2_CLASSIFICATION=true')
      .set('X-Enable-V2', 'true')
      .set('X-V2-Classification', 'true');
    expect(res.status).toBe(200);
    const hit = res.body.data.find((h: any) => h.id === hospitalId);
    expect(hit).toBeDefined();
    expect(hit.classificationV23).toBeUndefined();
  });

  it('keeps v2.3 disabled for authenticated users NOT in the allowlist', async () => {
    const token = signAccessToken(blockedUserId, blockedEmail, 1);
    const res = await request(app)
      .get(`/api/hospitals/${hospitalId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.classificationV23).toBeUndefined();
  });

  it('enables v2.3 consistently across search, autocomplete, compare, and detail for allowlisted JWT users', async () => {
    const token = signAccessToken(allowedUserId, allowedEmail, 1);

    const search = await request(app)
      .get('/api/hospitals?lat=28.6139&lng=77.2090&maxDistance=5&query=ayurveda')
      .set('Authorization', `Bearer ${token}`);
    expect(search.status).toBe(200);
    const hit = search.body.data.find((h: any) => h.id === hospitalId);
    expect(hit).toBeDefined();
    expect(hit.classificationV23.medicalSystems).toEqual(['AYURVEDA']);

    const ac = await request(app)
      .get('/api/hospitals/autocomplete?q=Pracheta%20Cohort&lat=28.6139&lng=77.2090')
      .set('Authorization', `Bearer ${token}`);
    expect(ac.status).toBe(200);
    const acHit = ac.body.hospitals.find((h: any) => h.id === hospitalId);
    expect(acHit).toBeDefined();
    expect(acHit.classificationV23.medicalSystems).toEqual(['AYURVEDA']);

    const detail = await request(app)
      .get(`/api/hospitals/${hospitalId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(detail.status).toBe(200);
    expect(detail.body.classificationV23.medicalSystems).toEqual(['AYURVEDA']);

    const cmp = await request(app)
      .get(`/api/hospitals/compare?ids=${hospitalId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(cmp.status).toBe(200);
    expect(cmp.body[0].classificationV23.medicalSystems).toEqual(['AYURVEDA']);
  });
});
