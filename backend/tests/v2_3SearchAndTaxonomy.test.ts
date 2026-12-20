import { classifyFacilityV23, interpretHealthcareQuery } from '../src/services/v2_3Classifier';

describe('v2.3.1 Taxonomy & Multilingual Search Engine (Acceptance Regression Suite)', () => {
  it('never classifies Dawakhana or mixed clinical/lab+pharmacy facilities as retail pharmacy', () => {
    const daant = classifyFacilityV23({ name: 'Daant ka Dawakhana' });
    expect(daant.excludeFromHumanDiscovery).toBe(false);
    expect(daant.facilityType).toBe('DENTAL_CLINIC');
    expect(daant.medicalSystems).toContain('DENTAL');

    const uhp = classifyFacilityV23({ name: 'PMC-Shivshankar Pote Dawakhana (Urban Health Post)' });
    expect(uhp.excludeFromHumanDiscovery).toBe(false);
    expect(uhp.facilityType).toBe('URBAN_HEALTH_POST');
    expect(uhp.ownership).toBe('GOVERNMENT');

    const medplusLab = classifyFacilityV23({ name: 'Medplus Path Labs' });
    expect(medplusLab.excludeFromHumanDiscovery).toBe(false);
    expect(medplusLab.facilityType).toBe('DIAGNOSTIC_LAB');

    const dawasLab = classifyFacilityV23({ name: 'Dawas laboratory and pharmacy' });
    expect(dawasLab.excludeFromHumanDiscovery).toBe(false);
    expect(dawasLab.facilityType).toBe('DIAGNOSTIC_LAB');

    const bijaya = classifyFacilityV23({ name: 'Bijaya Health Care Center and Bijaya Pharmacy' });
    expect(bijaya.excludeFromHumanDiscovery).toBe(false);
    expect(bijaya.facilityType).toBe('CLINIC');

    const genericDawakhana = classifyFacilityV23({ name: 'Shanti Dawakhana' });
    expect(genericDawakhana.excludeFromHumanDiscovery).toBe(false);
    expect(genericDawakhana.facilityType).toBe('CLINIC');
  });

  it('catches pure veterinary facilities including Pashu Chikitsalay while keeping human hospitals', () => {
    const pashu = classifyFacilityV23({ name: 'Rajkiya Pashu Chikitsalay' });
    expect(pashu.facilityType).toBe('VETERINARY');
    expect(pashu.excludeFromHumanDiscovery).toBe(true);
    expect(pashu.exclusionReason).toBe('VETERINARY_ONLY');

    const govtVet = classifyFacilityV23({ name: 'GOVERNMENT VETERINARY HOSPITAL' });
    expect(govtVet.facilityType).toBe('VETERINARY');
    expect(govtVet.ownership).toBe('GOVERNMENT');
    expect(govtVet.excludeFromHumanDiscovery).toBe(true);

    const retail = classifyFacilityV23({ name: 'Apollo Pharmacy' });
    expect(retail.facilityType).toBe('PHARMACY_RETAIL');
    expect(retail.excludeFromHumanDiscovery).toBe(true);
  });

  it('does NOT infer IVF solely from fertility or infertility terminology', () => {
    const fert = classifyFacilityV23({ name: 'Shree Fertility & Infertility Centre' });
    expect(fert.specialties).toContain('Fertility & Reproductive Medicine');
    expect(fert.procedures).not.toContain('IVF');

    const ivf = classifyFacilityV23({ name: 'Nova IVF Fertility Center' });
    expect(ivf.specialties).toContain('Fertility & Reproductive Medicine');
    expect(ivf.procedures).toContain('IVF');

    expect(interpretHealthcareQuery('infertility').procedures).not.toContain('IVF');
    expect(interpretHealthcareQuery('ivf').procedures).toContain('IVF');
  });

  it('does NOT infer general Pediatrics from pediatric ophthalmology / pediatric eye', () => {
    const pedEye = classifyFacilityV23({ name: 'Pediatric Ophthalmology Clinic' });
    expect(pedEye.specialties).not.toContain('Pediatrics');

    const genPed = classifyFacilityV23({ name: 'Rainbow Children Hospital' });
    expect(genPed.specialties).toContain('Pediatrics');
  });

  it('distinguishes Blood Banks from blood-testing laboratories', () => {
    const bb = classifyFacilityV23({ name: 'Rotary Blood Bank' });
    expect(bb.facilityType).toBe('BLOOD_BANK');
    expect(bb.diagnostics).not.toContain('Blood Test / Pathology');

    const lab = classifyFacilityV23({ name: 'SRL Pathology Lab' });
    expect(lab.facilityType).toBe('DIAGNOSTIC_LAB');
    expect(lab.diagnostics).toContain('Blood Test / Pathology');
  });

  it('does NOT infer ENT department solely from audiology or hearing-aid centres', () => {
    const hearing = classifyFacilityV23({ name: 'Amplifon Hearing Aid Centre' });
    expect(hearing.diagnostics).toContain('Audiology / Hearing Test');
    expect(hearing.specialties).not.toContain('ENT');
    expect(interpretHealthcareQuery('hearing aid').specialties).not.toContain('ENT');

    const ent = classifyFacilityV23({ name: 'Delhi ENT Hospital' });
    expect(ent.specialties).toContain('ENT');
  });

  it('keeps Neurosurgery, Neuropsychiatry, and Neurology strictly distinguishable', () => {
    const ns = classifyFacilityV23({ name: 'Brain Neurosurgery Centre' });
    expect(ns.specialties).toContain('Neurosurgery');
    expect(ns.specialties).not.toContain('Neurology');

    const np = classifyFacilityV23({ name: 'MindCare Neuropsychiatry Clinic' });
    expect(np.specialties).toContain('Neuropsychiatry');
    expect(np.specialties).not.toContain('Neurology');

    const neu = classifyFacilityV23({ name: 'City Neurology Clinic' });
    expect(neu.specialties).toContain('Neurology');
    expect(neu.specialties).not.toContain('Neurosurgery');

    expect(interpretHealthcareQuery('neurosurgery').specialties).toEqual(['Neurosurgery']);
    expect(interpretHealthcareQuery('neuropsychiatry').specialties).toEqual(['Neuropsychiatry']);
    expect(interpretHealthcareQuery('neurology').specialties).toEqual(['Neurology']);
  });

  it('does NOT assume dental implants from generic implant queries', () => {
    expect(interpretHealthcareQuery('implant').procedures).not.toContain('Dental Implants');
    expect(interpretHealthcareQuery('dental implant').procedures).toContain('Dental Implants');
  });

  it('does NOT infer government ownership solely from PHC or CHC abbreviations', () => {
    const phc = classifyFacilityV23({ name: 'PHC Rampur' });
    expect(phc.facilityType).toBe('PHC');
    expect(phc.ownership).toBe('UNKNOWN');

    const chc = classifyFacilityV23({ name: 'CHC Kosgi' });
    expect(chc.facilityType).toBe('CHC');
    expect(chc.ownership).toBe('UNKNOWN');

    const dh = classifyFacilityV23({ name: 'District Hospital, Jaipur' });
    expect(dh.ownership).toBe('GOVERNMENT');
    expect(dh.facilityType).toBe('HOSPITAL');
  });

  it('requires verified hours and current freshness before VERIFIED_24X7 emergency & uses claim-level statuses', () => {
    const loneFlag = classifyFacilityV23({ name: 'City Hospital', emergencyVerified: true });
    expect(loneFlag.emergencyCapability).toBe('SOURCE_REPORTED');
    expect(loneFlag.evidenceStatus).not.toBe('VERIFIED');

    const fullVerified = classifyFacilityV23({
      name: 'City Hospital',
      emergencyVerified: true,
      emergencyHoursVerified: true,
      emergencyVerificationCurrent: true,
    });
    expect(fullVerified.emergencyCapability).toBe('VERIFIED_24X7');
    expect(fullVerified.claims.find((c) => c.dimension === 'emergency')?.status).toBe('VERIFIED');
    expect(fullVerified.claims.find((c) => c.dimension === 'facilityType')?.status).toBe('NAME_INFERRED');
  });

  it('strictly separates Ayurveda, Homeopathy, Unani, and Siddha', () => {
    expect(classifyFacilityV23({ name: 'Pracheta Ayurvedic Clinic' }).medicalSystems).toEqual(['AYURVEDA']);
    expect(classifyFacilityV23({ name: 'Life Care Homeopathy Clinic' }).medicalSystems).toEqual(['HOMEOPATHY']);
    expect(classifyFacilityV23({ name: 'Hamdard Unani Clinic' }).medicalSystems).toEqual(['UNANI']);
    expect(classifyFacilityV23({ name: 'Tamil Siddha Clinic' }).medicalSystems).toEqual(['SIDDHA']);
  });
});
