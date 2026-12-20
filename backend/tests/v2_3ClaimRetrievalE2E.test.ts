import express from 'express';
import request from 'supertest';
import crypto from 'crypto';
import { prisma } from '../src/db';
import hospitalRoutes from '../src/routes/hospitals';
import { evaluatePublicationEligibility } from '../src/scripts/enrich-multispeciality-batch';

describe('E2E Persistent Claim Retrieval, Isolation & Hardening (ENABLE_V2_CLASSIFICATION=true)', () => {
  const prevFlag = process.env.ENABLE_V2_CLASSIFICATION;
  const prevNodeEnv = process.env.NODE_ENV;
  const prevStaging = process.env.ALLOW_STAGING_CLAIMS;
  const app = express();
  app.use(express.json());
  app.use('/api/hospitals', hospitalRoutes);

  let evidenceHospId = '';
  let nameInferredHospId = '';
  let rejectedClaimHospId = '';
  let malformedClaimHospId = '';
  let stagingClaimHospId = '';
  let entEvidenceHospId = '';
  let genericFertilityHospId = '';

  beforeAll(async () => {
    process.env.ENABLE_V2_CLASSIFICATION = 'true';
    delete process.env.ALLOW_STAGING_CLAIMS;
    evidenceHospId = crypto.randomUUID();
    nameInferredHospId = crypto.randomUUID();
    rejectedClaimHospId = crypto.randomUUID();
    malformedClaimHospId = crypto.randomUUID();
    stagingClaimHospId = crypto.randomUUID();
    entEvidenceHospId = crypto.randomUUID();
    genericFertilityHospId = crypto.randomUUID();

    await prisma.hospital.createMany({
      data: [
        { id: evidenceHospId, name: 'Apex Multi Speciality Hospital', address: 'E2E Delhi', latitude: 28.6139, longitude: 77.2090, rating: 0, reviewCount: 0, emergencyAvailable: false, emergencyVerified: false, isExcludedFromSearch: false, dataSource: 'TEST_FIXTURE_E2E_CLAIM' },
        { id: nameInferredHospId, name: 'Heart Care Clinic', address: 'E2E Delhi', latitude: 28.6139, longitude: 77.2090, rating: 0, reviewCount: 0, emergencyAvailable: false, emergencyVerified: false, isExcludedFromSearch: false, dataSource: 'TEST_FIXTURE_E2E_CLAIM' },
        { id: rejectedClaimHospId, name: 'Unverified Multi Hospital', address: 'E2E Delhi', latitude: 28.6139, longitude: 77.2090, rating: 0, reviewCount: 0, emergencyAvailable: false, emergencyVerified: false, isExcludedFromSearch: false, dataSource: 'TEST_FIXTURE_E2E_CLAIM' },
        { id: malformedClaimHospId, name: 'Malformed Evidence Multi Hospital', address: 'E2E Delhi', latitude: 28.6139, longitude: 77.2090, rating: 0, reviewCount: 0, emergencyAvailable: false, emergencyVerified: false, isExcludedFromSearch: false, dataSource: 'TEST_FIXTURE_E2E_CLAIM' },
        { id: stagingClaimHospId, name: 'Staging Only Multi Hospital', address: 'E2E Delhi', latitude: 28.6139, longitude: 77.2090, rating: 0, reviewCount: 0, emergencyAvailable: false, emergencyVerified: false, isExcludedFromSearch: false, dataSource: 'TEST_FIXTURE_E2E_CLAIM' },
        { id: entEvidenceHospId, name: 'Sunrise Multi Speciality Hospital', address: 'E2E Delhi', latitude: 28.6139, longitude: 77.2090, rating: 0, reviewCount: 0, emergencyAvailable: false, emergencyVerified: false, isExcludedFromSearch: false, dataSource: 'TEST_FIXTURE_E2E_CLAIM' },
        { id: genericFertilityHospId, name: 'Bloom Fertility Centre', address: 'E2E Delhi', latitude: 28.6139, longitude: 77.2090, rating: 0, reviewCount: 0, emergencyAvailable: false, emergencyVerified: false, isExcludedFromSearch: false, dataSource: 'TEST_FIXTURE_E2E_CLAIM' },
      ],
    });

    await prisma.hospitalFieldEvidence.createMany({
      data: [
        {
          id: crypto.randomUUID(),
          hospitalId: evidenceHospId,
          fieldName: 'claim:specialty:Cardiology',
          fieldValue: JSON.stringify({ value: 'Cardiology', sourceUrl: 'https://apexhospital.example/departments', excerpt: 'Departments: Cardiology Department, Orthopedics Department' }),
          source: 'OFFICIAL_WEBSITE', trustLevel: 'SOURCE_REPORTED', status: 'ACTIVE', enrichmentBatchId: 'TEST_E2E_CLAIM_BATCH',
        },
        {
          id: crypto.randomUUID(),
          hospitalId: rejectedClaimHospId,
          fieldName: 'claim:specialty:Cardiology',
          fieldValue: JSON.stringify({ value: 'Cardiology', sourceUrl: 'https://spam.example/', excerpt: 'Rejected claim excerpt text' }),
          source: 'OFFICIAL_WEBSITE', trustLevel: 'UNKNOWN', status: 'REJECTED', enrichmentBatchId: 'TEST_E2E_CLAIM_BATCH',
        },
        {
          id: crypto.randomUUID(),
          hospitalId: malformedClaimHospId,
          fieldName: 'claim:specialty:Cardiology',
          fieldValue: JSON.stringify({ value: 'Cardiology', sourceUrl: '', excerpt: '' }),
          source: 'OFFICIAL_WEBSITE', trustLevel: 'SOURCE_REPORTED', status: 'ACTIVE', enrichmentBatchId: 'TEST_E2E_CLAIM_BATCH',
        },
        {
          id: crypto.randomUUID(),
          hospitalId: stagingClaimHospId,
          fieldName: 'claim:specialty:Cardiology',
          fieldValue: JSON.stringify({ value: 'Cardiology', sourceUrl: 'https://staging.example/dept', excerpt: 'Departments: Cardiology Department' }),
          source: 'OFFICIAL_WEBSITE', trustLevel: 'SOURCE_REPORTED', status: 'STAGING', enrichmentBatchId: 'TEST_E2E_CLAIM_BATCH',
        },
        {
          id: crypto.randomUUID(),
          hospitalId: entEvidenceHospId,
          fieldName: 'claim:specialty:ENT',
          fieldValue: JSON.stringify({ value: 'ENT', sourceUrl: 'https://sunrise.example/dept', excerpt: 'Departments: ENT Department and Head & Neck Surgery' }),
          source: 'OFFICIAL_WEBSITE', trustLevel: 'SOURCE_REPORTED', status: 'ACTIVE', enrichmentBatchId: 'TEST_E2E_CLAIM_BATCH',
        },
      ],
    });
  });

  afterAll(async () => {
    if (prevFlag === undefined) delete process.env.ENABLE_V2_CLASSIFICATION;
    else process.env.ENABLE_V2_CLASSIFICATION = prevFlag;
    process.env.NODE_ENV = prevNodeEnv;
    if (prevStaging === undefined) delete process.env.ALLOW_STAGING_CLAIMS;
    else process.env.ALLOW_STAGING_CLAIMS = prevStaging;
    await prisma.hospitalFieldEvidence.deleteMany({ where: { enrichmentBatchId: 'TEST_E2E_CLAIM_BATCH' } });
    await prisma.hospital.deleteMany({
      where: {
        id: {
          in: [
            evidenceHospId, nameInferredHospId, rejectedClaimHospId,
            malformedClaimHospId, stagingClaimHospId, entEvidenceHospId, genericFertilityHospId,
          ],
        },
      },
    });
    await prisma.$disconnect();
  });

  it('retrieves SOURCE_REPORTED claim absent from name, ranks above NAME_INFERRED, and blocks REJECTED / malformed / STAGING claims', async () => {
    const res = await request(app).get('/api/hospitals?lat=28.6139&lng=77.2090&maxDistance=5&query=cardiology');
    expect(res.status).toBe(200);
    const ids = res.body.data.map((h: any) => h.id);
    expect(ids).toContain(evidenceHospId);
    expect(ids).toContain(nameInferredHospId);
    expect(ids).not.toContain(rejectedClaimHospId);
    expect(ids).not.toContain(malformedClaimHospId);
    expect(ids).not.toContain(stagingClaimHospId);
    expect(ids.indexOf(evidenceHospId)).toBeLessThan(ids.indexOf(nameInferredHospId));
  });

  it('retrieves evidence-backed ENT hospital even without ENT in name', async () => {
    const res = await request(app).get('/api/hospitals?lat=28.6139&lng=77.2090&maxDistance=5&query=ent');
    expect(res.status).toBe(200);
    expect(res.body.data.map((h: any) => h.id)).toContain(entEvidenceHospId);
  });

  it('strictly enforces procedure filtering for IVF (excludes generic fertility without IVF)', async () => {
    const res = await request(app).get('/api/hospitals?lat=28.6139&lng=77.2090&maxDistance=5&query=ivf');
    expect(res.status).toBe(200);
    expect(res.body.data.map((h: any) => h.id)).not.toContain(genericFertilityHospId);
  });

  it('retrieves persistent claim in autocomplete (q=cardiology)', async () => {
    const res = await request(app).get('/api/hospitals/autocomplete?q=cardiology&lat=28.6139&lng=77.2090');
    expect(res.status).toBe(200);
    expect(res.body.hospitals.map((h: any) => h.id)).toContain(evidenceHospId);
  });

  it('returns identical merged SOURCE_REPORTED claim metadata on detail and compare endpoints', async () => {
    const detail = await request(app).get(`/api/hospitals/${evidenceHospId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.classificationV23.specialties).toContain('Cardiology');
    expect(detail.body.classificationV23.evidenceStatus).toBe('SOURCE_REPORTED');

    const cmp = await request(app).get(`/api/hospitals/compare?ids=${evidenceHospId},${nameInferredHospId}`);
    expect(cmp.status).toBe(200);
    expect(cmp.body.find((h: any) => h.id === evidenceHospId).classificationV23.evidenceStatus).toBe('SOURCE_REPORTED');
  });

  it('blocks Karnavati historical inauguration and stray HTML comment endings in evidence gate', () => {
    const karnavati = evaluatePublicationEligibility({
      excerpt: 'Karnavati Hospital and Maternity Hospital were inaugurated by the Governor of Gujarat',
      claimValue: 'Gynecology',
      identityStatus: 'MATCHED_BRANCH',
      heuristicStrength: 0.8,
      truncated: false,
      relation: 'OFFERS_DEPARTMENT',
    });
    expect(karnavati.eligibleForPublication).toBe(false);
    expect(karnavati.rejectionReasons).toContain('HISTORICAL_INAUGURATION_CONTEXT');

    const strayComment = evaluatePublicationEligibility({
      excerpt: 'Coming soon --> Departments Cardiology',
      claimValue: 'Cardiology',
      identityStatus: 'MATCHED_BRANCH',
      heuristicStrength: 0.8,
      truncated: false,
      relation: 'OFFERS_DEPARTMENT',
    });
    expect(strayComment.eligibleForPublication).toBe(false);
    expect(strayComment.rejectionReasons).toContain('HIDDEN_OR_COMMENT_HTML');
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
  });
});
