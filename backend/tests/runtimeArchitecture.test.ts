import {
  classifyHospital,
  deriveEmergencyAndHoursIntegrity,
  deriveSpecialtyCostAndSchedule,
  isHumanHealthcareFacility,
  isMultispecialityCandidate,
  isSpecialtyCompatibleWithFacility,
} from '../src/services/hospitalIntegrity';

describe('Facility Intelligence Engine & 6-State Emergency Contract', () => {
  it('fixes brand substring collisions (CluMAX, IMAX, Maxdent) and specialist branches', () => {
    expect(classifyHospital('CluMAX Diagnostics')).toBe('DIAGNOSTIC');
    expect(isMultispecialityCandidate('CluMAX Diagnostics', 'DIAGNOSTIC')).toBe(false);
    expect(classifyHospital('IMAX Clinic')).toBe('GENERAL_CLINIC');
    expect(isMultispecialityCandidate('IMAX Clinic', 'GENERAL_CLINIC')).toBe(false);
    expect(classifyHospital('Maxdent Ortho')).toBe('DENTAL_CLINIC');
    expect(classifyHospital('Apollo Dental')).toBe('DENTAL_CLINIC');
    expect(classifyHospital('Apollo Diagnostics')).toBe('DIAGNOSTIC');
    expect(classifyHospital('Prime IVF Centre')).toBe('IVF_FERTILITY');
    expect(classifyHospital('Milkos Cosmetic Dental Clinic')).toBe('DENTAL_CLINIC');
    // Genuine multispecialty hospitals preserved
    expect(classifyHospital('Apollo Hospitals Indraprastha')).toBe('MULTISPECIALITY');
    expect(classifyHospital('Fortis Memorial Research Institute Multi Speciality Hospital')).toBe('MULTISPECIALITY');
  });

  it('prevents circular reclassification from contaminated DB specialty counts', () => {
    const fake10Specs = ['Cardiology', 'ENT', 'General Medicine', 'Dental', 'Eye Care', 'Neurology'];
    expect(classifyHospital('Apollo Diagnostics', { specialtyNames: fake10Specs })).toBe('DIAGNOSTIC');
    expect(classifyHospital('Prime IVF Centre', { specialtyNames: fake10Specs })).toBe('IVF_FERTILITY');
  });

  it('filters incompatible ENT substring and unconditional General Medicine rows while preserving verified exceptions', () => {
    expect(isSpecialtyCompatibleWithFacility('ENT', 'IVF_FERTILITY', 'Prime IVF Centre', null)).toBe(false);
    expect(isSpecialtyCompatibleWithFacility('General Medicine', 'IVF_FERTILITY', 'Prime IVF Centre', null)).toBe(false);
    expect(isSpecialtyCompatibleWithFacility('ENT', 'DENTAL_CLINIC', 'Milkos Cosmetic Dental Clinic', null)).toBe(false);
    expect(isSpecialtyCompatibleWithFacility('General Medicine', 'DENTAL_CLINIC', 'Milkos Cosmetic Dental Clinic', null)).toBe(false);
    expect(isSpecialtyCompatibleWithFacility('Dental', 'DENTAL_CLINIC', 'Milkos Cosmetic Dental Clinic', null)).toBe(true);
    expect(isSpecialtyCompatibleWithFacility('ENT', 'OTHER', 'City ENT Clinic', null)).toBe(true);
    // Verified source exception always preserved
    expect(isSpecialtyCompatibleWithFacility('General Medicine', 'DENTAL_CLINIC', 'Verified Combined Clinic', 'VERIFIED')).toBe(true);
  });

  it('excludes veterinary and pharmacy facilities from human hospital discovery', () => {
    expect(isHumanHealthcareFacility(classifyHospital('Government Veterinary Hospital'))).toBe(false);
    expect(isHumanHealthcareFacility(classifyHospital('Apollo Pharmacy'))).toBe(false);
    expect(isHumanHealthcareFacility(classifyHospital('AYUSH Wellness Centre'))).toBe(true);
  });

  it('enforces 6-state emergency contract and 180-day freshness downgrade', () => {
    const freshDate = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
    const staleDate = new Date(Date.now() - 250 * 24 * 60 * 60 * 1000);

    expect(deriveEmergencyAndHoursIntegrity({
      emergencyAvailable: true,
      emergencyVerified: true,
      emergencyVerifiedAt: freshDate,
      workingHours: '24/7 (verified)',
    }).emergencyStatus).toBe('VERIFIED_24X7');

    expect(deriveEmergencyAndHoursIntegrity({
      emergencyAvailable: true,
      emergencyVerified: true,
      emergencyVerifiedAt: freshDate,
      workingHours: 'Open 24 Hours',
    }).emergencyStatus).toBe('VERIFIED_HOURS_UNKNOWN');

    expect(deriveEmergencyAndHoursIntegrity({
      emergencyAvailable: true,
      emergencyVerified: true,
      emergencyVerifiedAt: staleDate,
      workingHours: '24/7',
    }).emergencyStatus).toBe('LEGACY_UNVERIFIED');

    expect(deriveEmergencyAndHoursIntegrity({
      rawSourceTags: { emergency: 'yes' },
    }).emergencyStatus).toBe('SOURCE_REPORTED');

    expect(deriveEmergencyAndHoursIntegrity({
      rawSourceTags: { emergency: 'no' },
    }).emergencyStatus).toBe('NONE');

    expect(deriveEmergencyAndHoursIntegrity({
      emergencyAvailable: false,
    }).emergencyStatus).toBe('UNKNOWN');
  });

  it('suppresses placeholder averageCost=10 when costVerified is false', () => {
    expect(deriveSpecialtyCostAndSchedule({ averageCost: 10, costVerified: false }).averageCost).toBeNull();
    expect(deriveSpecialtyCostAndSchedule({ averageCost: 800, costVerified: true }).averageCost).toBe(800);
  });
});
