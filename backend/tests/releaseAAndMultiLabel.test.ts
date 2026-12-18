import { validateIsolatedTestDatabaseEnv } from '../src/utils/safeDbGuard';
import {
  deriveEmergencyAndHoursIntegrity,
  evaluateMultiLabelFacilityProfile,
  getSpecialtyDisplayTrustTier,
  inferEvidenceSupportedMissingSpecialties,
  isSpecialtyCompatibleWithFacility,
} from '../src/services/hospitalIntegrity';

describe('safeDbGuard — fail-closed production database protection', () => {
  it('blocks when explicit opt-in is missing', () => {
    const res = validateIsolatedTestDatabaseEnv({
      NODE_ENV: 'development',
      DATABASE_URL: 'postgresql://postgres@127.0.0.1:5434/pulse_test',
    });
    expect(res.allowed).toBe(false);
  });

  it('blocks when NODE_ENV is production even with opt-in', () => {
    const res = validateIsolatedTestDatabaseEnv({
      NODE_ENV: 'production',
      ALLOW_NON_PROD_DB_MUTATION: 'YES_ISOLATED_TEST_DB',
      DATABASE_URL: 'postgresql://postgres@127.0.0.1:5434/pulse_test',
    });
    expect(res.allowed).toBe(false);
  });

  it('blocks Supabase / cloud production hosts even with opt-in', () => {
    const res = validateIsolatedTestDatabaseEnv({
      NODE_ENV: 'development',
      ALLOW_NON_PROD_DB_MUTATION: 'YES_ISOLATED_TEST_DB',
      DATABASE_URL: 'postgresql://user:pass@aws-1-ap-south-1.pooler.supabase.com:6543/postgres',
    });
    expect(res.allowed).toBe(false);
  });

  it('blocks local DB whose name lacks test/local/dev/isolated marker', () => {
    const res = validateIsolatedTestDatabaseEnv({
      NODE_ENV: 'test',
      ALLOW_NON_PROD_DB_MUTATION: 'YES_ISOLATED_TEST_DB',
      DATABASE_URL: 'postgresql://postgres@127.0.0.1:5434/postgres',
    });
    expect(res.allowed).toBe(false);
  });

  it('allows explicit isolated local test database', () => {
    const res = validateIsolatedTestDatabaseEnv({
      NODE_ENV: 'test',
      ALLOW_NON_PROD_DB_MUTATION: 'YES_ISOLATED_TEST_DB',
      DATABASE_URL: 'postgresql://postgres@127.0.0.1:5434/pulse_test',
    });
    expect(res.allowed).toBe(true);
  });
});

describe('v2.2 multi-label specialty intelligence engine', () => {
  it('preserves genuine mixed-specialty facilities (Dental + ENT / Dental + Eye)', () => {
    expect(isSpecialtyCompatibleWithFacility('ENT', 'DENTAL_CLINIC', 'Smile Dental & ENT Clinic')).toBe(true);
    expect(isSpecialtyCompatibleWithFacility('Eye Care', 'DENTAL_CLINIC', 'Rajani Eye and Dental Clinic')).toBe(true);
    expect(isSpecialtyCompatibleWithFacility('Orthopedics', 'DENTAL_CLINIC', 'City Dental Clinic', null, { 'healthcare:speciality': 'dentistry;orthopaedics' })).toBe(true);
    // Still blocks unsupported ENT substring leak on plain dental clinics
    expect(isSpecialtyCompatibleWithFacility('ENT', 'DENTAL_CLINIC', 'Milkos Cosmetic Dental Clinic')).toBe(false);
  });

  it('separates facility type, clinical specialty, diagnostic services and procedures', () => {
    const profile = evaluateMultiLabelFacilityProfile('Nova IVF Fertility & Ultrasound Diagnostic Centre');
    expect(profile.facilityTypes).toEqual(expect.arrayContaining(['IVF_FERTILITY', 'DIAGNOSTIC']));
    expect(profile.clinicalSpecialties.map((s) => s.name)).toEqual(
      expect.arrayContaining(['Fertility & Reproductive Medicine', 'Gynecology'])
    );
    expect(profile.diagnosticServices.length).toBeGreaterThan(0);
    expect(profile.treatmentsAndProcedures.map((p) => p.name)).toContain('IVF / ART');
  });

  it('adds dedicated Fertility & Reproductive Medicine alongside Gynecology for IVF centres', () => {
    const added = inferEvidenceSupportedMissingSpecialties('Prime IVF Centre', 'IVF_FERTILITY', []);
    const names = added.map((a) => a.specialty);
    expect(names).toContain('Fertility & Reproductive Medicine');
    expect(names).toContain('Gynecology');
  });

  it('classifies legacy null provenance explicitly as LEGACY_UNVERIFIED', () => {
    expect(getSpecialtyDisplayTrustTier(null)).toBe('LEGACY_UNVERIFIED');
    expect(getSpecialtyDisplayTrustTier('INFERRED_CANDIDATE')).toBe('INFERRED');
    expect(getSpecialtyDisplayTrustTier('EXPLICIT_SOURCE')).toBe('SOURCE_REPORTED');
    expect(getSpecialtyDisplayTrustTier('VERIFIED')).toBe('CONFIRMED');
  });

  it('never promotes OSM emergency=yes to VERIFIED_24X7', () => {
    const res = deriveEmergencyAndHoursIntegrity({
      emergencyAvailable: true,
      emergencyVerified: false,
      rawSourceTags: { emergency: 'yes', opening_hours: '24/7' },
    });
    expect(res.emergencyStatus).toBe('SOURCE_REPORTED');
    expect(res.emergencyVerified).toBe(false);
  });
});
