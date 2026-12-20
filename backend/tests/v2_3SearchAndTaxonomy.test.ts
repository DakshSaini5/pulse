import { classifyFacilityV23, interpretHealthcareQuery } from '../src/services/v2_3Classifier';

describe('v2.3 Taxonomy & Multilingual Search Engine', () => {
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

    const retail = classifyFacilityV23({ name: 'Apollo Pharmacy' });
    expect(retail.facilityType).toBe('PHARMACY_RETAIL');
    expect(retail.excludeFromHumanDiscovery).toBe(true);
  });

  it('separates government ownership from clinical facility type', () => {
    const dh = classifyFacilityV23({ name: 'District Hospital, Jaipur' });
    expect(dh.ownership).toBe('GOVERNMENT');
    expect(dh.facilityType).toBe('HOSPITAL');

    const phc = classifyFacilityV23({ name: 'Primary Health Centre Rampur' });
    expect(phc.ownership).toBe('GOVERNMENT');
    expect(phc.facilityType).toBe('PHC');

    const chc = classifyFacilityV23({ name: 'Community Health Centre Kosgi' });
    expect(chc.ownership).toBe('GOVERNMENT');
    expect(chc.facilityType).toBe('CHC');
  });

  it('strictly separates Ayurveda, Homeopathy, Unani, and Siddha', () => {
    const ayur = classifyFacilityV23({ name: 'Pracheta Ayurvedic Clinic' });
    expect(ayur.medicalSystems).toEqual(['AYURVEDA']);

    const homeo = classifyFacilityV23({ name: 'Life Care Homeopathy Clinic' });
    expect(homeo.medicalSystems).toEqual(['HOMEOPATHY']);

    const unani = classifyFacilityV23({ name: 'Hamdard Unani Clinic' });
    expect(unani.medicalSystems).toEqual(['UNANI']);

    const siddha = classifyFacilityV23({ name: 'Tamil Siddha Clinic' });
    expect(siddha.medicalSystems).toEqual(['SIDDHA']);
  });

  it('never infers MODERN_ALLOPATHIC, General Medicine, or verified emergency from generic names', () => {
    const generic = classifyFacilityV23({ name: 'City Hospital' });
    expect(generic.facilityType).toBe('HOSPITAL');
    expect(generic.medicalSystems).toEqual([]);
    expect(generic.specialties).toEqual([]);
    expect(generic.emergencyCapability).toBe('UNKNOWN');
    expect(generic.evidenceStatus).toBe('NAME_INFERRED');
  });

  it('interprets English, Hindi, Hinglish, spelling variants, and abbreviations accurately', () => {
    expect(interpretHealthcareQuery('ayurveda').medicalSystems).toEqual(['AYURVEDA']);
    expect(interpretHealthcareQuery('homeopathy').medicalSystems).toEqual(['HOMEOPATHY']);
    expect(interpretHealthcareQuery('daant ka doctor').specialties).toContain('Dental');
    expect(interpretHealthcareQuery('motiyabind').procedures).toContain('Cataract Surgery');
    expect(interpretHealthcareQuery('mri').diagnostics).toContain('MRI');
    expect(interpretHealthcareQuery('rct').procedures).toContain('Root Canal');
    expect(interpretHealthcareQuery('sarkari phc').ownership).toBe('GOVERNMENT');
    expect(interpretHealthcareQuery('sarkari phc').facilityTypes).toContain('PHC');
    expect(interpretHealthcareQuery('हृदय अस्पताल').specialties).toContain('Cardiology');
  });
});
