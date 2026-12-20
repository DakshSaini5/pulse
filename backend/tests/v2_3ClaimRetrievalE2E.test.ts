import express from 'express';
import request from 'supertest';
import crypto from 'crypto';
import { prisma } from '../src/db';
import hospitalRoutes from '../src/routes/hospitals';

describe('E2E Persistent Claim Retrieval & Evidence-Aware Ranking (ENABLE_V2_CLASSIFICATION=true)', () => {
  const prevFlag = process.env.ENABLE_V2_CLASSIFICATION;
  const app = express();
  app.use(express.json());
  app.use('/api/hospitals', hospitalRoutes);

  let evidenceHospId = '';
  let nameInferredHospId = '';
  let rejectedClaimHospId = '';

  beforeAll(async () => {
    process.env.ENABLE_V2_CLASSIFICATION = 'true';
    evidenceHospId = crypto.randomUUID();
    nameInferredHospId = crypto.randomUUID();
    rejectedClaimHospId = crypto.randomUUID();

    // Place all 3 at virtually identical coordinates so ranking reflects evidence tier cleanly
    await prisma.hospital.createMany({
      data: [
        {
          id: evidenceHospId,
          name: 'Apex Multi Speciality Hospital', // NOTE: NO "Cardiology" in name!
          address: 'Claim Retrieval Test, Delhi',
          latitude: 28.6139,
          longitude: 77.2090,
          rating: 0,
          reviewCount: 0,
          emergencyAvailable: false,
          emergencyVerified: false,
          isExcludedFromSearch: false,
          dataSource: 'TEST_FIXTURE_E2E_CLAIM',
        },
        {
          id: nameInferredHospId,
          name: 'Heart Care Clinic', // NAME_INFERRED Cardiology
          address: 'Claim Retrieval Test, Delhi',
          latitude: 28.6139,
          longitude: 77.2090,
          rating: 0,
          reviewCount: 0,
          emergencyAvailable: false,
          emergencyVerified: false,
          isExcludedFromSearch: false,
          dataSource: 'TEST_FIXTURE_E2E_CLAIM',
        },
        {
          id: rejectedClaimHospId,
          name: 'Unverified Multi Hospital', // REJECTED Cardiology claim
          address: 'Claim Retrieval Test, Delhi',
          latitude: 28.6139,
          longitude: 77.2090,
          rating: 0,
          reviewCount: 0,
          emergencyAvailable: false,
          emergencyVerified: false,
          isExcludedFromSearch: false,
          dataSource: 'TEST_FIXTURE_E2E_CLAIM',
        },
      ],
    });

    await prisma.hospitalFieldEvidence.createMany({
      data: [
        {
          id: crypto.randomUUID(),
          hospitalId: evidenceHospId,
          fieldName: 'claim:specialty:Cardiology',
          fieldValue: JSON.stringify({
            value: 'Cardiology',
            sourceUrl: 'https://apexhospital.example/departments',
            excerpt: 'Departments: Cardiology Department, Orthopedics Department',
          }),
          source: 'OFFICIAL_WEBSITE',
          trustLevel: 'SOURCE_REPORTED',
          status: 'ACTIVE',
          enrichmentBatchId: 'TEST_E2E_CLAIM_BATCH',
        },
        {
          id: crypto.randomUUID(),
          hospitalId: rejectedClaimHospId,
          fieldName: 'claim:specialty:Cardiology',
          fieldValue: JSON.stringify({
            value: 'Cardiology',
            sourceUrl: 'https://spam.example/',
            excerpt: 'Rejected claim',
          }),
          source: 'OFFICIAL_WEBSITE',
          trustLevel: 'UNKNOWN',
          status: 'REJECTED',
          enrichmentBatchId: 'TEST_E2E_CLAIM_BATCH',
        },
      ],
    });
  });

  afterAll(async () => {
    if (prevFlag === undefined) delete process.env.ENABLE_V2_CLASSIFICATION;
    else process.env.ENABLE_V2_CLASSIFICATION = prevFlag;
    await prisma.hospitalFieldEvidence.deleteMany({ where: { enrichmentBatchId: 'TEST_E2E_CLAIM_BATCH' } });
    await prisma.hospital.deleteMany({
      where: { id: { in: [evidenceHospId, nameInferredHospId, rejectedClaimHospId] } },
    });
    await prisma.$disconnect();
  });

  it('retrieves a multispeciality hospital absent the specialty in its name and ranks SOURCE_REPORTED above NAME_INFERRED', async () => {
    const res = await request(app).get('/api/hospitals?lat=28.6139&lng=77.2090&maxDistance=5&query=cardiology');
    expect(res.status).toBe(200);

    const ids = res.body.data.map((h: any) => h.id);
    expect(ids).toContain(evidenceHospId);
    expect(ids).toContain(nameInferredHospId);
    expect(ids).not.toContain(rejectedClaimHospId);

    const idxEv = ids.indexOf(evidenceHospId);
    const idxName = ids.indexOf(nameInferredHospId);
    expect(idxEv).toBeLessThan(idxName);

    const evHit = res.body.data[idxEv];
    expect(evHit.classificationV23.specialties).toContain('Cardiology');
    expect(evHit.classificationV23.evidenceStatus).toBe('SOURCE_REPORTED');
    const claim = evHit.classificationV23.claims.find((c: any) => c.value === 'Cardiology' && c.status === 'SOURCE_REPORTED');
    expect(claim).toBeDefined();
    expect(claim.source).toBe('https://apexhospital.example/departments');
  });

  it('returns identical merged SOURCE_REPORTED claim metadata on detail and compare endpoints', async () => {
    const detail = await request(app).get(`/api/hospitals/${evidenceHospId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.classificationV23.specialties).toContain('Cardiology');
    expect(detail.body.classificationV23.evidenceStatus).toBe('SOURCE_REPORTED');

    const cmp = await request(app).get(`/api/hospitals/compare?ids=${evidenceHospId},${nameInferredHospId}`);
    expect(cmp.status).toBe(200);
    const evCmp = cmp.body.find((h: any) => h.id === evidenceHospId);
    expect(evCmp.classificationV23.specialties).toContain('Cardiology');
    expect(evCmp.classificationV23.evidenceStatus).toBe('SOURCE_REPORTED');
  });

  it('enforces deterministic non-overlapping pagination', async () => {
    const p1a = await request(app).get('/api/hospitals?lat=28.6139&lng=77.2090&maxDistance=5&query=cardiology&page=1&limit=1');
    const p1b = await request(app).get('/api/hospitals?lat=28.6139&lng=77.2090&maxDistance=5&query=cardiology&page=1&limit=1');
    const p2 = await request(app).get('/api/hospitals?lat=28.6139&lng=77.2090&maxDistance=5&query=cardiology&page=2&limit=1');
    expect(p1a.status).toBe(200);
    expect(p1b.status).toBe(200);
    expect(p2.status).toBe(200);
    expect(p1a.body.data[0].id).toBe(p1b.body.data[0].id);
    expect(p2.body.data[0].id).not.toBe(p1a.body.data[0].id);
    expect(p1a.body.pagination.total).toBeGreaterThanOrEqual(2);
  });
});
