import express from 'express';
import request from 'supertest';
import crypto from 'crypto';
import { prisma } from '../src/db';
import hospitalRoutes from '../src/routes/hospitals';

describe('Flag-enabled v2.3.1 HTTP API Integration (ENABLE_V2_CLASSIFICATION=true)', () => {
  const prevFlag = process.env.ENABLE_V2_CLASSIFICATION;
  const fixtureIds: string[] = [];
  const app = express();
  app.use(express.json());
  app.use('/api/hospitals', hospitalRoutes);

  // Cluster all fixtures around a synthetic isolated coordinate in Delhi
  const fixtures = [
    { name: 'Pracheta Ayurvedic Clinic', lat: 28.6139, lng: 77.2090 },
    { name: 'Life Care Homeopathy Clinic', lat: 28.6140, lng: 77.2091 },
    { name: 'Daant ka Dawakhana', lat: 28.6141, lng: 77.2092 },
    { name: 'Rotary Blood Bank', lat: 28.6142, lng: 77.2093 },
    { name: 'SRL Pathology Lab', lat: 28.6143, lng: 77.2094 },
    { name: 'Nova IVF Fertility Center', lat: 28.6144, lng: 77.2095 },
    { name: 'Shree Fertility Centre', lat: 28.6145, lng: 77.2096 },
    { name: 'Brain Neurosurgery Centre', lat: 28.6146, lng: 77.2097 },
    { name: 'City Neurology Clinic', lat: 28.6147, lng: 77.2098 },
    { name: 'District Hospital, Jaipur Test', lat: 28.6148, lng: 77.2099 },
    { name: 'PHC Rampur Test', lat: 28.6149, lng: 77.2100 },
    { name: 'Rajkiya Pashu Chikitsalay', lat: 28.6150, lng: 77.2101 },
    { name: 'Apollo Pharmacy', lat: 28.6151, lng: 77.2102 },
    { name: 'Amplifon Hearing Aid Centre', lat: 28.6152, lng: 77.2103 },
    { name: 'Delhi ENT Hospital', lat: 28.6153, lng: 77.2104 },
    { name: 'Eye Care Cataract Hospital', lat: 28.6154, lng: 77.2105 },
  ];

  beforeAll(async () => {
    process.env.ENABLE_V2_CLASSIFICATION = 'true';
    for (const f of fixtures) {
      const id = crypto.randomUUID();
      fixtureIds.push(id);
      await prisma.hospital.create({
        data: {
          id,
          name: f.name,
          address: 'V23 Integration Test Address, Delhi',
          latitude: f.lat,
          longitude: f.lng,
          rating: 0,
          reviewCount: 0,
          emergencyAvailable: false,
          emergencyVerified: false,
          isExcludedFromSearch: false,
          dataSource: 'TEST_FIXTURE_V23',
        },
      });
    }
  });

  afterAll(async () => {
    if (prevFlag === undefined) delete process.env.ENABLE_V2_CLASSIFICATION;
    else process.env.ENABLE_V2_CLASSIFICATION = prevFlag;
    await prisma.hospital.deleteMany({ where: { id: { in: fixtureIds } } });
    await prisma.$disconnect();
  });

  it('strictly separates Ayurveda and Homeopathy in real API results', async () => {
    const ayur = await request(app).get('/api/hospitals?lat=28.614&lng=77.209&maxDistance=5&query=ayurveda');
    expect(ayur.status).toBe(200);
    const ayurNames = ayur.body.data.map((h: any) => h.name);
    expect(ayurNames).toContain('Pracheta Ayurvedic Clinic');
    expect(ayurNames).not.toContain('Life Care Homeopathy Clinic');

    const homeo = await request(app).get('/api/hospitals?lat=28.614&lng=77.209&maxDistance=5&query=homeopathy');
    expect(homeo.status).toBe(200);
    const homeoNames = homeo.body.data.map((h: any) => h.name);
    expect(homeoNames).toContain('Life Care Homeopathy Clinic');
    expect(homeoNames).not.toContain('Pracheta Ayurvedic Clinic');
  });

  it('recovers Hinglish query "daant ka doctor" via query-first retrieval and rescues Daant ka Dawakhana', async () => {
    const res = await request(app).get('/api/hospitals?lat=28.614&lng=77.209&maxDistance=5&query=daant%20ka%20doctor');
    expect(res.status).toBe(200);
    const hit = res.body.data.find((h: any) => h.name === 'Daant ka Dawakhana');
    expect(hit).toBeDefined();
    expect(hit.classificationV23.facilityType).toBe('DENTAL_CLINIC');
    expect(hit.classificationV23.claims.length).toBeGreaterThan(0);
  });

  it('excludes Blood Bank from blood test searches, separates Neurosurgery vs Neurology, and separates ENT vs Hearing Aid', async () => {
    const blood = await request(app).get('/api/hospitals?lat=28.614&lng=77.209&maxDistance=5&query=blood%20test');
    expect(blood.status).toBe(200);
    const bloodNames = blood.body.data.map((h: any) => h.name);
    expect(bloodNames).toContain('SRL Pathology Lab');
    expect(bloodNames).not.toContain('Rotary Blood Bank');

    const ns = await request(app).get('/api/hospitals?lat=28.614&lng=77.209&maxDistance=5&query=neurosurgery');
    expect(ns.status).toBe(200);
    const nsNames = ns.body.data.map((h: any) => h.name);
    expect(nsNames).toContain('Brain Neurosurgery Centre');
    expect(nsNames).not.toContain('City Neurology Clinic');

    const ent = await request(app).get('/api/hospitals?lat=28.614&lng=77.209&maxDistance=5&query=ent');
    expect(ent.status).toBe(200);
    const entNames = ent.body.data.map((h: any) => h.name);
    expect(entNames).toContain('Delhi ENT Hospital');
    expect(entNames).not.toContain('Amplifon Hearing Aid Centre');
  });

  it('excludes veterinary & retail pharmacy and respects explicit government ownership', async () => {
    const all = await request(app).get('/api/hospitals?lat=28.614&lng=77.209&maxDistance=5&limit=50');
    expect(all.status).toBe(200);
    const allNames = all.body.data.map((h: any) => h.name);
    expect(allNames).not.toContain('Rajkiya Pashu Chikitsalay');
    expect(allNames).not.toContain('Apollo Pharmacy');

    const govt = await request(app).get('/api/hospitals?lat=28.614&lng=77.209&maxDistance=5&query=government');
    expect(govt.status).toBe(200);
    const govtNames = govt.body.data.map((h: any) => h.name);
    expect(govtNames).toContain('District Hospital, Jaipur Test');
    expect(govtNames).not.toContain('PHC Rampur Test');
  });

  it('strictly filters IVF procedure queries to explicit IVF facilities and applies pagination AFTER filtering/ranking', async () => {
    const res = await request(app).get('/api/hospitals?lat=28.614&lng=77.209&maxDistance=5&query=ivf&page=1&limit=1');
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(1);
    expect(res.body.data[0].name).toBe('Nova IVF Fertility Center');
    expect(res.body.pagination.total).toBe(1);
  });

  it('attaches consistent classificationV23 metadata on detail and compare endpoints', async () => {
    const detail = await request(app).get(`/api/hospitals/${fixtureIds[0]}`);
    expect(detail.status).toBe(200);
    expect(detail.body.classificationV23.medicalSystems).toEqual(['AYURVEDA']);

    const cmp = await request(app).get(`/api/hospitals/compare?ids=${fixtureIds[0]},${fixtureIds[1]}`);
    expect(cmp.status).toBe(200);
    expect(cmp.body.length).toBe(2);
    expect(cmp.body[0].classificationV23).toBeDefined();
    expect(cmp.body[1].classificationV23).toBeDefined();
  });
});
