import express from 'express';
import request from 'supertest';
import {
  classifyHospital,
  deriveEmergencyAndHoursIntegrity,
  deriveRatingIntegrity,
  deriveSpecialtyCostAndSchedule,
  isConfirmedGisArtifact,
  isMultispecialityCandidate,
} from '../src/services/hospitalIntegrity';
import { scoreHospital } from '../src/services/recommendation';
import { findMappedSpecialty, findMatchingTests } from '../src/utils/intentMapper';
import { prisma } from '../src/db';
import hospitalRoutes from '../src/routes/hospitals';

describe('Hospital Data Integrity & Classification', () => {
  it('classifies specialist branches accurately without promoting Apollo Dental to multispeciality', () => {
    expect(classifyHospital('Apollo Dental Clinic')).toBe('DENTAL_CLINIC');
    expect(isMultispecialityCandidate('Apollo Dental Clinic', 'DENTAL_CLINIC')).toBe(false);

    expect(classifyHospital('Max Eye Care Centre')).toBe('EYE');
    expect(isMultispecialityCandidate('Max Eye Care Centre', 'EYE')).toBe(false);

    expect(classifyHospital('Fortis Memorial Research Institute')).toBe('MULTISPECIALITY');
    expect(isMultispecialityCandidate('Fortis Memorial Research Institute', 'MULTISPECIALITY')).toBe(true);

    expect(classifyHospital('AIIMS New Delhi')).toBe('MEDICAL_COLLEGE');
    expect(isMultispecialityCandidate('AIIMS New Delhi', 'MEDICAL_COLLEGE')).toBe(true);

    expect(classifyHospital('District Government Hospital')).toBe('GOVERNMENT');
    expect(classifyHospital('Dr Lal PathLabs Diagnostics')).toBe('DIAGNOSTIC');
    expect(classifyHospital('Sunil Memorial Nursing Home')).toBe('NURSING_HOME');
  });

  it('quarantines confirmed GIS artifacts while preserving clinics missing phone/externalId', () => {
    expect(isConfirmedGisArtifact({ name: 'SITE BOUNDARY', address: 'North India Area', phone: null, externalId: null })).toBe(true);
    expect(isConfirmedGisArtifact({ name: 'Parking Lot', address: 'Sector 18', phone: null, externalId: null })).toBe(true);
    expect(isConfirmedGisArtifact({ name: 'Dr Sharma Clinic', address: 'North India Area', phone: null, externalId: null })).toBe(false);
    expect(isConfirmedGisArtifact({ name: 'Safdarjung Hospital', address: '', phone: null, externalId: null })).toBe(false);
  });

  it('preserves genuine 4.0 Pulse reviews and returns UNRATED when reviewCount is 0', () => {
    expect(deriveRatingIntegrity(0, 4.6)).toEqual({
      rating: 0,
      reviewCount: 0,
      ratingSource: 'UNRATED',
      ratingVerified: false,
    });

    expect(deriveRatingIntegrity(3, 4.0)).toEqual({
      rating: 4.0,
      reviewCount: 3,
      ratingSource: 'PULSE_REVIEWS',
      ratingVerified: true,
    });
  });

  it('distinguishes reported-unverified emergency and strips seeded Open 24 Hours fallback', () => {
    const legacyOsm = deriveEmergencyAndHoursIntegrity({
      emergencyAvailable: true,
      workingHours: 'Open 24 Hours',
      externalId: null,
    });
    expect(legacyOsm.emergencyAvailable).toBe(true);
    expect(legacyOsm.emergencyVerified).toBe(false);
    expect(legacyOsm.emergencyStatus).toBe('LEGACY_UNVERIFIED');
    expect(legacyOsm.workingHours).toBeNull();
    expect(legacyOsm.hoursVerified).toBe(false);

    const verified = deriveEmergencyAndHoursIntegrity({
      emergencyAvailable: true,
      emergencyVerified: true,
      emergencyVerifiedAt: new Date(),
      workingHours: 'Mon-Sun 00:00-24:00',
      externalId: 'osm-relation-123',
    });
    expect(verified.emergencyVerified).toBe(true);
    expect(verified.emergencyStatus).toBe('VERIFIED_24X7');
    expect(verified.workingHours).toBe('Mon-Sun 00:00-24:00');
  });

  it('preserves custom consultation fees and suppresses seeded 9-5 OPD timings', () => {
    const res = deriveSpecialtyCostAndSchedule({
      averageCost: 800,
      opdTimings: '09:00 AM - 05:00 PM (Mon - Sat)',
    });
    expect(res.averageCost).toBe(800);
    expect(res.costVerified).toBe(false);
    expect(res.opdTimings).toBeNull();
    expect(res.scheduleVerified).toBe(false);
  });

  it('scores hospitals contextually without boosting unreviewed seeded ratings', () => {
    const unreviewedClose = {
      id: 'h1',
      name: 'Apollo Hospital',
      latitude: 28.614,
      longitude: 77.209,
      rating: 4.9, // seeded noise, 0 reviews
      emergencyAvailable: true,
      specialties: [],
    };
    const res = scoreHospital(unreviewedClose, 'Cardiology', 28.6139, 77.2090, {
      mode: 'specialty',
      reviewCount: 0,
      emergencyVerified: false,
    });
    expect(res.distance).not.toBeNull();
    expect(res.explanation).toContain('multispeciality candidate for Cardiology');

    const noOrigin = scoreHospital(unreviewedClose, 'Cardiology', null, null, { mode: 'nearby' });
    expect(noOrigin.distance).toBeNull();
  });
});

describe('Hospitals API Routes Integrity', () => {
  const app = express();
  app.use(express.json());
  app.use('/api/hospitals', hospitalRoutes);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('removes hash ratings, Pusa override, and SITE BOUNDARY on GET /api/hospitals', async () => {
    jest.spyOn(prisma.hospital, 'findMany').mockResolvedValue([
      {
        id: '1386e3a9-767d-49f4-94a6-aaed55b7ab9e',
        name: 'SITE BOUNDARY',
        address: 'North India Area',
        latitude: 28.614,
        longitude: 77.209,
        rating: 4.6,
        phone: null,
        email: null,
        website: null,
        workingHours: 'Open 24 Hours',
        emergencyAvailable: true,
        externalId: null,
        photoUrl: null,
        recommendationScore: 80,
        specialties: [],
      },
      {
        id: 'hosp-pusa',
        name: 'Pusa Medical Clinic',
        address: 'Pusa Road, New Delhi',
        latitude: 28.638,
        longitude: 77.175,
        rating: 4.0,
        phone: '011-25780000',
        email: null,
        website: null,
        workingHours: '09:00 AM - 08:00 PM',
        emergencyAvailable: false,
        externalId: null,
        photoUrl: null,
        recommendationScore: 70,
        specialties: [],
      },
    ] as any);

    const res = await request(app).get('/api/hospitals?lat=28.6139&lng=77.2090');
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].id).toBe('hosp-pusa');
    expect(res.body.data[0].rating).toBe(0);
    expect(res.body.data[0].ratingSource).toBe('UNRATED');
    expect(res.body.data[0].reviewCount).toBe(0);
  });

  it('returns distance: null on GET /api/hospitals/:id when lat/lng are omitted (no Delhi fallback)', async () => {
    jest.spyOn(prisma.hospital, 'findUnique').mockResolvedValue({
      id: 'hosp-blr',
      name: 'Manipal Hospital',
      address: 'HAL Old Airport Road, Bengaluru',
      latitude: 12.9592,
      longitude: 77.648,
      rating: 4.5,
      phone: null,
      email: null,
      website: null,
      workingHours: 'Open 24 Hours',
      emergencyAvailable: true,
      externalId: null,
      photoUrl: null,
      recommendationScore: 90,
      specialties: [],
    } as any);

    const res = await request(app).get('/api/hospitals/hosp-blr');
    expect(res.status).toBe(200);
    expect(res.body.distance).toBeNull();
    expect(res.body.rating).toBe(0);
    expect(res.body.ratingSource).toBe('UNRATED');
    expect(res.body.emergencyStatus).toBe('LEGACY_UNVERIFIED');
    expect(res.body.workingHours).toBeNull();
  });

  it('preserves intelligent search mappings (Braces, Root canal, ECG, MRI, Blood test, Cataract surgery)', async () => {
    expect(findMappedSpecialty('Braces')).toBe('Dental');
    expect(findMappedSpecialty('Root canal')).toBe('Dental');
    expect(findMappedSpecialty('Cataract surgery')).toBe('Eye Care');
    expect(findMappedSpecialty('Blood test')).toBe('General Medicine');
    expect(findMatchingTests('ECG').some((t) => t.specialty === 'Cardiology')).toBe(true);
    expect(findMatchingTests('MRI').some((t) => t.specialty === 'Neurology')).toBe(true);

    jest.spyOn(prisma.hospital, 'findMany').mockResolvedValue([{ id: 'h-ap', name: 'Apollo Hospital', phone: null, website: null }] as any);
    jest.spyOn(prisma.specialty, 'findMany').mockResolvedValue([{ name: 'Dental' }] as any);

    const autoRes = await request(app).get('/api/hospitals/autocomplete?q=Braces&lat=28.6139&lng=77.2090');
    expect(autoRes.status).toBe(200);
    expect(autoRes.body.specialties.some((s: any) => s.name === 'Dental')).toBe(true);
  });

  it('handles empty confirmedEmergency=true results safely and honors stored provenance', async () => {
    jest.spyOn(prisma.hospital, 'findMany').mockResolvedValue([
      {
        id: 'h-unverified',
        name: 'General City Hospital',
        address: 'Delhi',
        latitude: 28.614,
        longitude: 77.209,
        rating: 4.1,
        phone: null,
        email: null,
        website: null,
        workingHours: 'Open 24 Hours',
        emergencyAvailable: true,
        emergencyVerified: false,
        hoursVerified: false,
        dataSource: 'OSM',
        externalId: null,
        photoUrl: null,
        recommendationScore: 80,
        specialties: [],
      },
    ] as any);

    const confirmedRes = await request(app).get('/api/hospitals?lat=28.6139&lng=77.2090&confirmedEmergency=true');
    expect(confirmedRes.status).toBe(200);
    expect(confirmedRes.body.data).toHaveLength(0);

    const generalRes = await request(app).get('/api/hospitals?lat=28.6139&lng=77.2090');
    expect(generalRes.status).toBe(200);
    expect(generalRes.body.data).toHaveLength(1);
    expect(generalRes.body.data[0].emergencyStatus).toBe('LEGACY_UNVERIFIED');
    expect(generalRes.body.data[0].dataSource).toBe('OSM');
  });
});
