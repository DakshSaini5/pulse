/**
 * Pulse Healthcare — Corrected v2.3 Taxonomy & Multi-Dimensional Facility Classifier.
 *
 * Separates independent clinical and operational dimensions:
 *  - facilityType (never overridden by government ownership)
 *  - ownership (GOVERNMENT | PRIVATE | CHARITABLE | UNKNOWN)
 *  - medicalSystems[] (AYURVEDA, HOMEOPATHY, UNANI, SIDDHA, YOGA_NATUROPATHY, DENTAL, MODERN_ALLOPATHIC, VETERINARY)
 *  - specialties[] (multi-label; NEVER defaults to General Medicine)
 *  - diagnostics[] (evidence-tagged; never falsely claims availability without evidence)
 *  - procedures[] (evidence-tagged; NAME_INFERRED vs SOURCE_REPORTED vs VERIFIED)
 *  - emergencyCapability (never inferred from 24-hour opening hours)
 *  - evidenceStatus (NAME_INFERRED | SOURCE_REPORTED | VERIFIED | UNKNOWN)
 *
 * Behind ENABLE_V2_CLASSIFICATION feature flag in routes/hospitals.ts.
 */

export const CLASSIFIER_VERSION = 'pulse-intel-v2.3';

export type V23FacilityType =
  | 'HOSPITAL'
  | 'CLINIC'
  | 'DIAGNOSTIC_LAB'
  | 'PHC'
  | 'CHC'
  | 'SUB_CENTRE'
  | 'URBAN_HEALTH_POST'
  | 'NURSING_HOME'
  | 'MEDICAL_COLLEGE'
  | 'DISPENSARY'
  | 'DENTAL_CLINIC'
  | 'EYE_HOSPITAL'
  | 'MATERNITY_HOME'
  | 'FERTILITY_CENTRE'
  | 'AYUSH_CLINIC'
  | 'VETERINARY'
  | 'PHARMACY_RETAIL'
  | 'UNKNOWN';

export type V23Ownership = 'GOVERNMENT' | 'PRIVATE' | 'CHARITABLE' | 'UNKNOWN';

export type V23MedicalSystem =
  | 'MODERN_ALLOPATHIC'
  | 'AYURVEDA'
  | 'HOMEOPATHY'
  | 'UNANI'
  | 'SIDDHA'
  | 'YOGA_NATUROPATHY'
  | 'DENTAL'
  | 'VETERINARY';

export type V23EvidenceStatus = 'NAME_INFERRED' | 'SOURCE_REPORTED' | 'VERIFIED' | 'UNKNOWN';

export type V23EmergencyCapability = 'VERIFIED_24X7' | 'SOURCE_REPORTED' | 'NONE' | 'UNKNOWN';

export interface V23Classification {
  facilityType: V23FacilityType;
  ownership: V23Ownership;
  medicalSystems: V23MedicalSystem[];
  specialties: string[];
  diagnostics: string[];
  procedures: string[];
  emergencyCapability: V23EmergencyCapability;
  evidenceStatus: V23EvidenceStatus;
  confidence: 'HIGH_VERIFIED' | 'MEDIUM_NAME_MULTILABEL' | 'MEDIUM_NAME_EXPLICIT' | 'LOW_TYPE_ONLY' | 'UNRESOLVED';
  excludeFromHumanDiscovery: boolean;
  exclusionReason: 'VETERINARY_ONLY' | 'RETAIL_PHARMACY_ONLY' | null;
  evidence: string[];
  version: typeof CLASSIFIER_VERSION;
}

export interface V23Input {
  name: string;
  tags?: Record<string, string | undefined>;
  emergencyVerified?: boolean;
  emergencyStatus?: string | null;
  hasVerifiedSource?: boolean;
}

const VET_RE =
  /\b(veterinar\w*|vet\s+(clinic|hospital|care|centre|center)|animal\s+(hospital|clinic|care|dispensary|health)|pet\s+(clinic|hospital|care)|pashu\s*(chikitsal\w*|aspataal|hospital|dawa\w*)|gau\s*shala)\b/i;

const HUMAN_CLINICAL_RE =
  /\b(hospital|hosp\.?|nursing\s+home|polyclinic|poly\s+clinic|clinic|health\s+(care|post|cent\w*)|dispensary|diagnostic\w*|path\s*lab\w*|patholog\w*|laboratory|labs?\b|imaging|radiolog\w*|mri\b|ct\s*scan|ultrasound|sonograph\w*|x[\s-]?ray|scan\s+cent\w*|dental|dentist|orthodont\w*|daant|eye\s+(care|clinic|hosp\w*)|maternity|children|pediatric|cardiac|ortho\w*|ivf|fertility|multispecial\w*|phc\b|chc\b|uphc\b|hwc\b|urban\s+health|sub[\s-]?cent\w*|chikitsalay\w*|aspataal|aspatal|dawakhana|dawa\s*khana)\b/i;

// Note: Dawakhana is intentionally EXCLUDED from retail pharmacy — it commonly denotes a clinic or health post in India.
const PURE_RETAIL_PHARMACY_RE =
  /\b(pharmacy|pharmacies|chemist\w*|druggist\w*|medical\s+store\w*|medical\s+hall|apollo\s+pharmacy|medplus\s+pharmacy|janaushadhi|jan\s*aushadhi|pharma\s+store)\b/i;

const NON_PHARMACY_DAWAKHANA_RE = /\b(dawakhana|dawa\s*khana)\b/i;

export function classifyFacilityV23(input: V23Input): V23Classification {
  const name = (input.name || '').trim();
  const tags = input.tags || {};
  const evidence: string[] = [];
  const systems = new Set<V23MedicalSystem>();
  const specialties = new Set<string>();
  const diagnostics = new Set<string>();
  const procedures = new Set<string>();

  let facilityType: V23FacilityType = 'UNKNOWN';
  let ownership: V23Ownership = 'UNKNOWN';

  // --- 1. Ownership (independent from clinical facility type!) ---
  const isGovt =
    /\b(government|govt\.?|district\s+hospital|civil\s+hospital|sarkari|phc\b|chc\b|primary\s+health|community\s+health|sub[\s-]?cent\w*|health\s+and\s+wellness|hwc\b|uphc\b|uhc\b|urban\s+health\s+post|uhp\b|pmc[-\s]|bmc\b|mcd\b|ndmc\b|esic?\b|cghs\b|railway\s+hospital|aiims\b|sadar\s+hospital|taluk\w*\s+hospital|zilla\s+parishad|municipal\s+hospital|corporation\s+hospital)\b|सरकारी|जिला\s*अस्पताल|प्राथमिक\s*स्वास्थ्य|सामुदायिक\s*स्वास्थ्य|उप\s*स्वास्थ्य/i.test(
      name
    );
  const isCharitable =
    /\b(charitable|charity|trust\s+hospital|mission\s+hospital|red\s+cross|ramakrishna|seva\s+sadan)\b/i.test(name);

  if (isGovt) {
    ownership = 'GOVERNMENT';
    evidence.push('name:ownership_government');
  } else if (isCharitable) {
    ownership = 'CHARITABLE';
    evidence.push('name:ownership_charitable');
  }

  // --- 2. Veterinary & Pure Retail Pharmacy checks (conservative!) ---
  const isVet = VET_RE.test(name) || tags.amenity === 'veterinary';
  const nameWithoutVetTerms = name.replace(VET_RE, ' ');
  const hasStrongHumanCue = HUMAN_CLINICAL_RE.test(nameWithoutVetTerms) && !NON_PHARMACY_DAWAKHANA_RE.test(nameWithoutVetTerms);
  const hasMixedClinicalOrLab =
    /\b(path\s*labs?|patholog\w*|laborator\w*|labs?\b|diagnostic\w*|health\s*care\s*(cent\w*|clinic|hospital)|clinic|hospital|nursing\s+home|dispensary|urban\s+health\s+post|phc\b|chc\b)\b/i.test(
      name
    );
  const isRetailPharmacy =
    (PURE_RETAIL_PHARMACY_RE.test(name) || tags.amenity === 'pharmacy') &&
    !hasMixedClinicalOrLab &&
    !NON_PHARMACY_DAWAKHANA_RE.test(name);

  if (isVet && !hasStrongHumanCue) {
    return {
      facilityType: 'VETERINARY',
      ownership,
      medicalSystems: ['VETERINARY'],
      specialties: [],
      diagnostics: [],
      procedures: [],
      emergencyCapability: 'UNKNOWN',
      evidenceStatus: tags.amenity === 'veterinary' ? 'SOURCE_REPORTED' : 'NAME_INFERRED',
      confidence: 'MEDIUM_NAME_EXPLICIT',
      excludeFromHumanDiscovery: true,
      exclusionReason: 'VETERINARY_ONLY',
      evidence: [...evidence, 'name:veterinary_only'],
      version: CLASSIFIER_VERSION,
    };
  }

  if (isRetailPharmacy) {
    return {
      facilityType: 'PHARMACY_RETAIL',
      ownership,
      medicalSystems: [],
      specialties: [],
      diagnostics: [],
      procedures: [],
      emergencyCapability: 'UNKNOWN',
      evidenceStatus: tags.amenity === 'pharmacy' ? 'SOURCE_REPORTED' : 'NAME_INFERRED',
      confidence: 'MEDIUM_NAME_EXPLICIT',
      excludeFromHumanDiscovery: true,
      exclusionReason: 'RETAIL_PHARMACY_ONLY',
      evidence: [...evidence, 'name:retail_pharmacy_only'],
      version: CLASSIFIER_VERSION,
    };
  }

  // --- 3. Separate Medical Systems (Ayurveda ≠ Homeopathy ≠ Unani ≠ Siddha!) ---
  if (/\b(ayurved\w*|panchakarma|vaidya\w*)\b|आयुर्वेद/i.test(name)) {
    systems.add('AYURVEDA');
    evidence.push('name:system_ayurveda');
  }
  if (/\b(homeopath\w*|homoeopath\w*|homoeo\w*|homeo\b)\b|होम्योपैथ/i.test(name)) {
    systems.add('HOMEOPATHY');
    evidence.push('name:system_homeopathy');
  }
  if (/\b(unani|hakim\b|tibbi\w*)\b|यूनानी/i.test(name)) {
    systems.add('UNANI');
    evidence.push('name:system_unani');
  }
  if (/\bsiddha\b/i.test(name)) {
    systems.add('SIDDHA');
    evidence.push('name:system_siddha');
  }
  if (/\b(naturopath\w*|yoga\s+(cent\w*|clinic|hospital))\b/i.test(name)) {
    systems.add('YOGA_NATUROPATHY');
    evidence.push('name:system_yoga_naturopathy');
  }

  // --- 4. Clinical Specialties, Diagnostics, Procedures (multi-label!) ---
  if (/\b(dental|dentist|orthodont\w*|endodont\w*|oral\s+(care|surgery|health)|tooth|teeth|daant|dant\s*chikits\w*|smile\s+(dental|care))\b|दंत/i.test(name)) {
    systems.add('DENTAL');
    specialties.add('Dental');
    evidence.push('name:spec_dental');
    if (/\b(orthodont\w*|braces)\b/i.test(name)) {
      procedures.add('Braces / Orthodontics');
      evidence.push('name:proc_braces');
    }
    if (/\b(root\s*canal|endodont\w*)\b/i.test(name)) {
      procedures.add('Root Canal');
      evidence.push('name:proc_root_canal');
    }
    if (/\bimplant\w*\b/i.test(name)) {
      procedures.add('Dental Implants');
      evidence.push('name:proc_implants');
    }
  }

  if (/\b(eye\s+(hospital|clinic|care|cent\w*|institute|infirmary|dawakhana)|ophthalm\w*|nethralaya|netralaya|drishti|vision\s+(care|cent\w*)|cataract|lasik|retina|aankh)\b|नेत्र|आंख/i.test(name)) {
    specialties.add('Eye Care');
    evidence.push('name:spec_eye');
    if (/\bcataract\b/i.test(name)) {
      procedures.add('Cataract Surgery');
      evidence.push('name:proc_cataract');
    }
    if (/\blasik\b/i.test(name)) {
      procedures.add('LASIK');
      evidence.push('name:proc_lasik');
    }
  }

  if (/\b(ivf|infertility|fertility|test\s*tube\s*baby|reproductive\s+medicine|art\s+cent\w*)\b/i.test(name)) {
    specialties.add('Fertility & Reproductive Medicine');
    procedures.add('IVF');
    evidence.push('name:spec_fertility');
  }

  if (/\b(maternity|gynae\w*|gynec\w*|obstet\w*|women[\x27’]?s?\s+(hospital|clinic|care)|prasuti|matritva)\b|प्रसूति|महिला/i.test(name)) {
    specialties.add('Gynecology');
    evidence.push('name:spec_gynecology');
  }

  if (/\b(cardiac|heart|cardiol\w*|hridaya)\b|हृदय/i.test(name)) {
    specialties.add('Cardiology');
    evidence.push('name:spec_cardiology');
  }

  if (/\b(ortho\w*|bone\s+and\s+joint|joint\s+replacement|spine\s+(care|cent\w*|hospital)|fracture|haddi)\b/i.test(name)) {
    specialties.add('Orthopedics');
    evidence.push('name:spec_orthopedics');
  }

  if (/\b(physio\w*|rehab\w*|physical\s+therapy)\b/i.test(name)) {
    procedures.add('Physiotherapy');
    evidence.push('name:proc_physiotherapy');
  }

  if (/\b(pediatric\w*|paediatric\w*|children[\x27’]?s?\s+(hospital|clinic)|child\s+(care|hospital|clinic)|nicu\b|shishu|bal\s+rog)\b|शिशु|बाल/i.test(name)) {
    specialties.add('Pediatrics');
    evidence.push('name:spec_pediatrics');
  }

  if (/\b(ent\s+(hospital|clinic|care|cent\w*|specialist)|ear\s+nose|otorhino\w*|audiolog\w*|hearing\s+(aid|care|cent\w*|clinic))\b|कान\s*नाक/i.test(name)) {
    specialties.add('ENT');
    evidence.push('name:spec_ent');
    if (/\b(hearing|audiolog\w*)\b/i.test(name)) {
      diagnostics.add('Audiology / Hearing Test');
      evidence.push('name:diag_hearing');
    }
  }

  if (/\b(neuro\w*|brain\s+and\s+spine)\b/i.test(name)) {
    specialties.add('Neurology');
    evidence.push('name:spec_neurology');
  }

  if (/\b(dermat\w*|skin\s+(care|clinic|hospital|cent\w*)|hair\s+(clinic|transplant)|cosmetolog\w*)\b|त्वचा/i.test(name)) {
    specialties.add('Dermatology');
    evidence.push('name:spec_dermatology');
  }

  if (/\b(nephrol\w*|kidney|dialysis)\b/i.test(name)) {
    specialties.add('Nephrology');
    evidence.push('name:spec_nephrology');
    if (/\bdialysis\b/i.test(name)) {
      procedures.add('Dialysis');
      evidence.push('name:proc_dialysis');
    }
  }

  if (/\b(urolog\w*|stone\s+clinic)\b/i.test(name)) {
    specialties.add('Urology');
    evidence.push('name:spec_urology');
  }

  if (/\b(psychiat\w*|mental\s+health|de[\s-]?addiction|nashamukti|neuropsych\w*)\b/i.test(name)) {
    specialties.add('Psychiatry');
    evidence.push('name:spec_psychiatry');
  }

  if (/\b(chest|pulmon\w*|tb\s+hospital|respiratory|asthma)\b/i.test(name)) {
    specialties.add('Pulmonology');
    evidence.push('name:spec_pulmonology');
  }

  if (/\b(oncol\w*|cancer\s+(hospital|cent\w*|institute))\b/i.test(name)) {
    specialties.add('Oncology');
    evidence.push('name:spec_oncology');
  }

  if (/\b(gastro\w*|liver\s+(hospital|cent\w*|institute))\b/i.test(name)) {
    specialties.add('Gastroenterology');
    evidence.push('name:spec_gastroenterology');
  }

  // Diagnostics (never claim a specific test unless named or source-reported!)
  if (/\bmri\b/i.test(name)) {
    diagnostics.add('MRI');
    evidence.push('name:diag_mri');
  }
  if (/\bct\s*scan\b/i.test(name)) {
    diagnostics.add('CT Scan');
    evidence.push('name:diag_ct');
  }
  if (/\becg\b/i.test(name)) {
    diagnostics.add('ECG');
    evidence.push('name:diag_ecg');
  }
  if (/\b(ultrasound|sonograph\w*)\b/i.test(name)) {
    diagnostics.add('Ultrasound');
    evidence.push('name:diag_ultrasound');
  }
  if (/\bx[\s-]?ray\b/i.test(name)) {
    diagnostics.add('X-Ray');
    evidence.push('name:diag_xray');
  }
  if (/\b(path\s*labs?|patholog\w*|blood\s+(test|bank|cent\w*))\b|पैथोलॉजी/i.test(name)) {
    diagnostics.add('Blood Test / Pathology');
    evidence.push('name:diag_pathology');
  }

  // --- 5. Clinical Facility Type (independent of government ownership!) ---
  const isDiagnosticLab =
    /\b(diagnostic\w*|path\s*labs?|patholog\w*|laboratory|imaging\s+cent\w*|radiolog\w*|scan\s+cent\w*|mri\b|ct\s*scan)\b|पैथोलॉजी|डायग्नोस्टिक/i.test(
      name
    );

  if (/\bmedical\s+college\b/i.test(name)) {
    facilityType = 'MEDICAL_COLLEGE';
    evidence.push('name:type_medical_college');
  } else if (/\b(urban\s+health\s+post|uhp\b|pmc[-\s].*dawakhana)\b/i.test(name)) {
    facilityType = 'URBAN_HEALTH_POST';
    evidence.push('name:type_urban_health_post');
  } else if (/\b(primary\s+health\s+cent\w*|phc\b|uphc\b)\b|प्राथमिक\s*स्वास्थ्य/i.test(name)) {
    facilityType = 'PHC';
    evidence.push('name:type_phc');
  } else if (/\b(community\s+health\s+cent\w*|chc\b)\b|सामुदायिक\s*स्वास्थ्य/i.test(name)) {
    facilityType = 'CHC';
    evidence.push('name:type_chc');
  } else if (/\b(sub[\s-]?cent\w*|hwc\b|health\s+and\s+wellness)\b|उप\s*स्वास्थ्य/i.test(name)) {
    facilityType = 'SUB_CENTRE';
    evidence.push('name:type_sub_centre');
  } else if (isDiagnosticLab) {
    facilityType = 'DIAGNOSTIC_LAB';
    evidence.push('name:type_diagnostic_lab');
  } else if (/\bnursing\s+home\b/i.test(name)) {
    facilityType = 'NURSING_HOME';
    evidence.push('name:type_nursing_home');
  } else if (specialties.has('Fertility & Reproductive Medicine') && !/\bhospital\b/i.test(name)) {
    facilityType = 'FERTILITY_CENTRE';
  } else if (specialties.has('Dental') && !/\bhospital\b/i.test(name)) {
    facilityType = 'DENTAL_CLINIC';
  } else if (specialties.has('Eye Care') && /\b(eye|nethralaya|netralaya)\b/i.test(name)) {
    facilityType = 'EYE_HOSPITAL';
  } else if (specialties.has('Gynecology') && /\b(maternity|prasuti)\b/i.test(name) && !/\bhospital\b/i.test(name)) {
    facilityType = 'MATERNITY_HOME';
  } else if (
    (systems.has('AYURVEDA') || systems.has('HOMEOPATHY') || systems.has('UNANI') || systems.has('SIDDHA') || systems.has('YOGA_NATUROPATHY')) &&
    !/\bhospital\b/i.test(name)
  ) {
    facilityType = 'AYUSH_CLINIC';
  } else if (/\bdispensary\b/i.test(name)) {
    facilityType = 'DISPENSARY';
    evidence.push('name:type_dispensary');
  } else if (/\b(hospital|hosp\.?|aspatal|aspataal|seva\s+sadan)\b|अस्पताल|हॉस्पिटल|ఆసుపత్రి|ஆஸ்பத்திரி|হাসপাতাল/i.test(name)) {
    facilityType = 'HOSPITAL';
    evidence.push('name:type_hospital');
  } else if (/\b(polyclinic|poly\s+clinic|clinic|dawakhana|dawa\s*khana|chikitsalay\w*|health\s+care\s+cent\w*)\b|क्लिनिक|चिकित्सालय/i.test(name)) {
    facilityType = 'CLINIC';
    evidence.push('name:type_clinic');
  }

  // Note: NEVER infer MODERN_ALLOPATHIC or General Medicine from generic hospital names!
  // Only set MODERN_ALLOPATHIC when explicit allopathic / modern medical tags or super/multi-speciality cues exist.
  if (
    systems.size === 0 &&
    /\b(allopathic|super\s*-?\s*special\w*|multi\s*-?\s*special\w*|mbbs|md\b|icu\b|surgical)\b/i.test(name)
  ) {
    systems.add('MODERN_ALLOPATHIC');
    evidence.push('name:system_modern_explicit');
  }

  // --- 6. Emergency Capability (never inferred from 24h opening hours!) ---
  let emergencyCapability: V23EmergencyCapability = 'UNKNOWN';
  if (input.emergencyVerified) emergencyCapability = 'VERIFIED_24X7';
  else if (input.emergencyStatus === 'SOURCE_REPORTED' || tags.emergency === 'yes') emergencyCapability = 'SOURCE_REPORTED';
  else if (input.emergencyStatus === 'NONE' || tags.emergency === 'no') emergencyCapability = 'NONE';

  const hasClinicalSignals = specialties.size > 0 || diagnostics.size > 0 || procedures.size > 0 || systems.size > 0;
  const evidenceStatus: V23EvidenceStatus = input.hasVerifiedSource
    ? 'VERIFIED'
    : evidence.length > 0
      ? 'NAME_INFERRED'
      : 'UNKNOWN';

  const confidence: V23Classification['confidence'] = input.hasVerifiedSource
    ? 'HIGH_VERIFIED'
    : hasClinicalSignals
      ? evidence.length >= 2
        ? 'MEDIUM_NAME_MULTILABEL'
        : 'MEDIUM_NAME_EXPLICIT'
      : facilityType !== 'UNKNOWN'
        ? 'LOW_TYPE_ONLY'
        : 'UNRESOLVED';

  return {
    facilityType,
    ownership,
    medicalSystems: [...systems],
    specialties: [...specialties],
    diagnostics: [...diagnostics],
    procedures: [...procedures],
    emergencyCapability,
    evidenceStatus,
    confidence,
    excludeFromHumanDiscovery: false,
    exclusionReason: null,
    evidence,
    version: CLASSIFIER_VERSION,
  };
}

export interface QueryInterpretation {
  normalized: string;
  medicalSystems: V23MedicalSystem[];
  specialties: string[];
  diagnostics: string[];
  procedures: string[];
  facilityTypes: V23FacilityType[];
  ownership: V23Ownership | null;
}

/**
 * Interprets English, Hindi, Hinglish, spelling variants, and common medical abbreviations.
 */
export function interpretHealthcareQuery(rawQuery: string): QueryInterpretation {
  const normalized = (rawQuery || '').trim().toLowerCase();
  const medicalSystems = new Set<V23MedicalSystem>();
  const specialties = new Set<string>();
  const diagnostics = new Set<string>();
  const procedures = new Set<string>();
  const facilityTypes = new Set<V23FacilityType>();
  let ownership: V23Ownership | null = null;

  if (!normalized) {
    return { normalized, medicalSystems: [], specialties: [], diagnostics: [], procedures: [], facilityTypes: [], ownership };
  }

  // Distinct traditional systems (Ayurveda ≠ Homeopathy ≠ Unani ≠ Siddha!)
  if (/\b(ayurved\w*|ayurvada|ayur)\b|आयुर्वेद/i.test(normalized)) medicalSystems.add('AYURVEDA');
  if (/\b(homeopath\w*|homoeo\w*|homeo|homopathy)\b|होम्योपैथ/i.test(normalized)) medicalSystems.add('HOMEOPATHY');
  if (/\bunani\b|यूनानी/i.test(normalized)) medicalSystems.add('UNANI');
  if (/\bsiddha\b/i.test(normalized)) medicalSystems.add('SIDDHA');
  if (/\b(naturopath\w*|yoga)\b/i.test(normalized)) medicalSystems.add('YOGA_NATUROPATHY');

  // Dental / Hinglish / typos
  if (/\b(dental|dentist|braces|orthodont\w*|root\s*canal|rct|implant\w*|daant|dant|tooth|teeth|dento)\b|दंत/i.test(normalized)) {
    specialties.add('Dental');
    medicalSystems.add('DENTAL');
  }
  if (/\b(braces|orthodont\w*)\b/i.test(normalized)) procedures.add('Braces / Orthodontics');
  if (/\b(root\s*canal|rct)\b/i.test(normalized)) procedures.add('Root Canal');
  if (/\bimplant\w*\b/i.test(normalized)) procedures.add('Dental Implants');

  // Eye / Cataract / LASIK / Hinglish
  if (/\b(eye|ophthalm\w*|cataract|lasik|retina|aankh|ankh|netra|drishti|motiyabind)\b|नेत्र|आंख/i.test(normalized)) {
    specialties.add('Eye Care');
  }
  if (/\b(cataract|motiyabind)\b/i.test(normalized)) procedures.add('Cataract Surgery');
  if (/\blasik\b/i.test(normalized)) procedures.add('LASIK');

  // Fertility / Maternity / Gynecology
  if (/\b(ivf|infertility|fertility|test\s*tube)\b/i.test(normalized)) {
    specialties.add('Fertility & Reproductive Medicine');
    procedures.add('IVF');
  }
  if (/\b(maternity|gynae\w*|gynec\w*|gynac\w*|pregnancy|delivery|prasuti|obgyn)\b|प्रसूति|महिला/i.test(normalized)) {
    specialties.add('Gynecology');
  }

  // Cardiology / ECG
  if (/\b(cardio\w*|heart|hridaya|dil\s+ka)\b|हृदय/i.test(normalized)) specialties.add('Cardiology');
  if (/\becg\b/i.test(normalized)) diagnostics.add('ECG');

  // Diagnostics
  if (/\bmri\b/i.test(normalized)) {
    diagnostics.add('MRI');
    facilityTypes.add('DIAGNOSTIC_LAB');
  }
  if (/\b(ct\s*scan|ct\b)\b/i.test(normalized)) {
    diagnostics.add('CT Scan');
    facilityTypes.add('DIAGNOSTIC_LAB');
  }
  if (/\b(blood\s*test|cbc|sugar\s*test|thyroid|patholog\w*|path\s*lab|lab\s*test|khoon\s*janch)\b|पैथोलॉजी/i.test(normalized)) {
    diagnostics.add('Blood Test / Pathology');
    facilityTypes.add('DIAGNOSTIC_LAB');
  }
  if (/\b(ultrasound|usg|sonograph\w*)\b/i.test(normalized)) {
    diagnostics.add('Ultrasound');
    facilityTypes.add('DIAGNOSTIC_LAB');
  }
  if (/\bx[\s-]?ray\b/i.test(normalized)) {
    diagnostics.add('X-Ray');
    facilityTypes.add('DIAGNOSTIC_LAB');
  }

  // ENT / Hearing
  if (/\b(ent\b|ear|nose|throat|hearing|audiolog\w*|kaan)\b|कान\s*नाक/i.test(normalized)) specialties.add('ENT');
  if (/\b(hearing|audiolog\w*)\b/i.test(normalized)) diagnostics.add('Audiology / Hearing Test');

  // Ortho / Physio / Neuro
  if (/\b(ortho\w*|bone|joint|fracture|knee|spine|haddi)\b/i.test(normalized)) specialties.add('Orthopedics');
  if (/\b(physio\w*|physical\s+therapy)\b/i.test(normalized)) procedures.add('Physiotherapy');
  if (/\b(neuro\w*|brain|migraine)\b/i.test(normalized)) specialties.add('Neurology');

  // Ownership / Public facilities
  if (/\b(government|govt\.?|sarkari|public\s+hospital|civil\s+hospital|district\s+hospital|phc|chc|aiims)\b|सरकारी|जिला\s*अस्पताल/i.test(normalized)) {
    ownership = 'GOVERNMENT';
  }
  if (/\bphc\b/i.test(normalized)) facilityTypes.add('PHC');
  if (/\bchc\b/i.test(normalized)) facilityTypes.add('CHC');

  return {
    normalized,
    medicalSystems: [...medicalSystems],
    specialties: [...specialties],
    diagnostics: [...diagnostics],
    procedures: [...procedures],
    facilityTypes: [...facilityTypes],
    ownership,
  };
}
