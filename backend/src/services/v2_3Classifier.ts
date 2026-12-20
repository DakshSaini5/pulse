/**
 * Pulse Healthcare — Corrected v2.3 Taxonomy & Multi-Dimensional Facility Classifier.
 *
 * Acceptance-hardened rules:
 *  - Fertility / infertility does NOT prove IVF availability.
 *  - Pediatric ophthalmology / pediatric eye does NOT imply general Pediatrics.
 *  - Blood banks are NOT automatically classified as blood-testing laboratories.
 *  - Audiology / hearing-aid centres do NOT automatically imply an ENT department.
 *  - Neurosurgery, Neuropsychiatry, and Neurology stay strictly distinguishable.
 *  - Generic "implant" queries do NOT automatically mean dental implants.
 *  - Government ownership is NOT established solely from PHC/CHC abbreviations.
 *  - Dawakhana is NOT treated as retail pharmacy.
 *  - Verified 24x7 emergency requires verified hours + current freshness, never a lone flag.
 *  - Claim-level evidence & verification (`claims[]`) replace blanket facility-level VERIFIED.
 *
 * Integrated behind ENABLE_V2_CLASSIFICATION feature flag in routes/hospitals.ts.
 */

export const CLASSIFIER_VERSION = 'pulse-intel-v2.3.1';

export type V23FacilityType =
  | 'HOSPITAL'
  | 'CLINIC'
  | 'DIAGNOSTIC_LAB'
  | 'BLOOD_BANK'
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

export type V23EvidenceStatus = 'NAME_INFERRED' | 'SOURCE_REPORTED' | 'PARTIALLY_VERIFIED' | 'VERIFIED' | 'UNKNOWN';

export type V23EmergencyCapability = 'VERIFIED_24X7' | 'SOURCE_REPORTED' | 'NONE' | 'UNKNOWN';

export interface V23Claim {
  dimension: 'facilityType' | 'ownership' | 'medicalSystem' | 'specialty' | 'diagnostic' | 'procedure' | 'emergency';
  value: string;
  status: 'NAME_INFERRED' | 'SOURCE_REPORTED' | 'VERIFIED';
  source: string;
}

export interface V23Classification {
  facilityType: V23FacilityType;
  ownership: V23Ownership;
  medicalSystems: V23MedicalSystem[];
  specialties: string[];
  diagnostics: string[];
  procedures: string[];
  emergencyCapability: V23EmergencyCapability;
  evidenceStatus: V23EvidenceStatus;
  claims: V23Claim[];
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
  emergencyHoursVerified?: boolean;
  emergencyVerificationCurrent?: boolean;
  emergencyStatus?: string | null;
}

const VET_RE =
  /\b(veterinar\w*|vet\s+(clinic|hospital|care|centre|center)|animal\s+(hospital|clinic|care|dispensary|health)|pet\s+(clinic|hospital|care)|pashu\s*(chikitsal\w*|aspataal|hospital|dawa\w*)|gau\s*shala)\b/i;

// Dawakhana is intentionally excluded from retail pharmacy — commonly denotes a clinic or health post in India.
const PURE_RETAIL_PHARMACY_RE =
  /\b(pharmacy|pharmacies|chemist\w*|druggist\w*|medical\s+store\w*|medical\s+hall|apollo\s+pharmacy|medplus\s+pharmacy|janaushadhi|jan\s*aushadhi|pharma\s+store)\b/i;

const NON_PHARMACY_DAWAKHANA_RE = /\b(dawakhana|dawa\s*khana)\b/i;

export function classifyFacilityV23(input: V23Input): V23Classification {
  const name = (input.name || '').trim();
  const tags = input.tags || {};
  const evidence: string[] = [];
  const claims: V23Claim[] = [];
  const systems = new Set<V23MedicalSystem>();
  const specialties = new Set<string>();
  const diagnostics = new Set<string>();
  const procedures = new Set<string>();

  const addClaim = (
    dimension: V23Claim['dimension'],
    value: string,
    status: V23Claim['status'],
    source: string
  ) => {
    claims.push({ dimension, value, status, source });
  };

  let facilityType: V23FacilityType = 'UNKNOWN';
  let ownership: V23Ownership = 'UNKNOWN';

  // --- 1. Ownership (independent of facilityType; PHC/CHC abbreviations alone do NOT prove govt ownership!) ---
  const isGovt =
    /\b(government|govt\.?|district\s+hospital|civil\s+hospital|sarkari|pmc[-\s]|bmc\b|mcd\b|ndmc\b|esic?\b|cghs\b|railway\s+hospital|aiims\b|sadar\s+hospital|taluk\w*\s+hospital|zilla\s+parishad|municipal\s+hospital|corporation\s+hospital|state\s+hospital)\b|सरकारी|जिला\s*अस्पताल/i.test(
      name
    );
  const isCharitable =
    /\b(charitable|charity|trust\s+hospital|mission\s+hospital|red\s+cross|ramakrishna|seva\s+sadan)\b/i.test(name);

  if (isGovt) {
    ownership = 'GOVERNMENT';
    evidence.push('name:ownership_government');
    addClaim('ownership', 'GOVERNMENT', 'NAME_INFERRED', 'name:ownership_government');
  } else if (isCharitable) {
    ownership = 'CHARITABLE';
    evidence.push('name:ownership_charitable');
    addClaim('ownership', 'CHARITABLE', 'NAME_INFERRED', 'name:ownership_charitable');
  }

  // --- 2. Veterinary & Pure Retail Pharmacy checks (require HUMAN-specific specialty cue to override vet!) ---
  const isVet = VET_RE.test(name) || tags.amenity === 'veterinary';
  const HUMAN_SPECIFIC_CUE_RE = /\b(dental|dentist|orthodont\w*|eye\s+care|ophthalm\w*|maternity|gynae\w*|gynec\w*|children[\x27’]?s?|pediatric\w*|paediatric\w*|cardiac|cardiol\w*|ortho\w*|ivf|fertility|multispecial\w*|human)\b/i;
  const hasStrongHumanCue = HUMAN_SPECIFIC_CUE_RE.test(name);
  const hasMixedClinicalOrLab =
    /\b(path\s*labs?|patholog\w*|laborator\w*|labs?\b|diagnostic\w*|health\s*care\s*(cent\w*|clinic|hospital)|clinic|hospital|nursing\s+home|dispensary|urban\s+health\s+post|phc\b|chc\b)\b/i.test(
      name
    );
  const isRetailPharmacy =
    (PURE_RETAIL_PHARMACY_RE.test(name) || tags.amenity === 'pharmacy') &&
    !hasMixedClinicalOrLab &&
    !NON_PHARMACY_DAWAKHANA_RE.test(name);

  if (isVet && !hasStrongHumanCue) {
    const status = tags.amenity === 'veterinary' ? 'SOURCE_REPORTED' : 'NAME_INFERRED';
    addClaim('facilityType', 'VETERINARY', status, tags.amenity === 'veterinary' ? 'osm:amenity=veterinary' : 'name:veterinary_only');
    return {
      facilityType: 'VETERINARY',
      ownership,
      medicalSystems: ['VETERINARY'],
      specialties: [],
      diagnostics: [],
      procedures: [],
      emergencyCapability: 'UNKNOWN',
      evidenceStatus: status,
      claims,
      confidence: 'MEDIUM_NAME_EXPLICIT',
      excludeFromHumanDiscovery: true,
      exclusionReason: 'VETERINARY_ONLY',
      evidence: [...evidence, 'name:veterinary_only'],
      version: CLASSIFIER_VERSION,
    };
  }

  if (isRetailPharmacy) {
    const status = tags.amenity === 'pharmacy' ? 'SOURCE_REPORTED' : 'NAME_INFERRED';
    addClaim('facilityType', 'PHARMACY_RETAIL', status, tags.amenity === 'pharmacy' ? 'osm:amenity=pharmacy' : 'name:retail_pharmacy_only');
    return {
      facilityType: 'PHARMACY_RETAIL',
      ownership,
      medicalSystems: [],
      specialties: [],
      diagnostics: [],
      procedures: [],
      emergencyCapability: 'UNKNOWN',
      evidenceStatus: status,
      claims,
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
    addClaim('medicalSystem', 'AYURVEDA', 'NAME_INFERRED', 'name:system_ayurveda');
  }
  if (/\b(homeopath\w*|homoeopath\w*|homoeo\w*|homeo\b)\b|होम्योपैथ/i.test(name)) {
    systems.add('HOMEOPATHY');
    evidence.push('name:system_homeopathy');
    addClaim('medicalSystem', 'HOMEOPATHY', 'NAME_INFERRED', 'name:system_homeopathy');
  }
  if (/\b(unani|hakim\b|tibbi\w*)\b|यूनानी/i.test(name)) {
    systems.add('UNANI');
    evidence.push('name:system_unani');
    addClaim('medicalSystem', 'UNANI', 'NAME_INFERRED', 'name:system_unani');
  }
  if (/\bsiddha\b/i.test(name)) {
    systems.add('SIDDHA');
    evidence.push('name:system_siddha');
    addClaim('medicalSystem', 'SIDDHA', 'NAME_INFERRED', 'name:system_siddha');
  }
  if (/\b(naturopath\w*|yoga\s+(cent\w*|clinic|hospital))\b/i.test(name)) {
    systems.add('YOGA_NATUROPATHY');
    evidence.push('name:system_yoga_naturopathy');
    addClaim('medicalSystem', 'YOGA_NATUROPATHY', 'NAME_INFERRED', 'name:system_yoga_naturopathy');
  }

  // --- 4. Clinical Specialties, Diagnostics, Procedures (multi-label, claim-level!) ---
  if (/\b(dental|dentist|orthodont\w*|endodont\w*|oral\s+(care|surgery|health)|tooth|teeth|daant|dant\s*chikits\w*|smile\s+(dental|care))\b|दंत/i.test(name)) {
    systems.add('DENTAL');
    specialties.add('Dental');
    evidence.push('name:spec_dental');
    addClaim('medicalSystem', 'DENTAL', 'NAME_INFERRED', 'name:spec_dental');
    addClaim('specialty', 'Dental', 'NAME_INFERRED', 'name:spec_dental');
    if (/\b(orthodont\w*|braces)\b/i.test(name)) {
      procedures.add('Braces / Orthodontics');
      evidence.push('name:proc_braces');
      addClaim('procedure', 'Braces / Orthodontics', 'NAME_INFERRED', 'name:proc_braces');
    }
    if (/\b(root\s*canal|endodont\w*)\b/i.test(name)) {
      procedures.add('Root Canal');
      evidence.push('name:proc_root_canal');
      addClaim('procedure', 'Root Canal', 'NAME_INFERRED', 'name:proc_root_canal');
    }
    if (/\bimplant\w*\b/i.test(name)) {
      procedures.add('Dental Implants');
      evidence.push('name:proc_dental_implants');
      addClaim('procedure', 'Dental Implants', 'NAME_INFERRED', 'name:proc_dental_implants');
    }
  }

  if (/\b(eye\s+(hospital|clinic|care|cent\w*|institute|infirmary|dawakhana)|ophthalm\w*|nethralaya|netralaya|drishti|vision\s+(care|cent\w*)|cataract|lasik|retina|aankh)\b|नेत्र|आंख/i.test(name)) {
    specialties.add('Eye Care');
    evidence.push('name:spec_eye');
    addClaim('specialty', 'Eye Care', 'NAME_INFERRED', 'name:spec_eye');
    if (/\bcataract\b/i.test(name)) {
      procedures.add('Cataract Surgery');
      evidence.push('name:proc_cataract');
      addClaim('procedure', 'Cataract Surgery', 'NAME_INFERRED', 'name:proc_cataract');
    }
    if (/\blasik\b/i.test(name)) {
      procedures.add('LASIK');
      evidence.push('name:proc_lasik');
      addClaim('procedure', 'LASIK', 'NAME_INFERRED', 'name:proc_lasik');
    }
  }

  // Fertility / infertility MUST NOT automatically establish IVF availability!
  if (/\b(ivf|infertility|fertility|test\s*tube\s*baby|reproductive\s+medicine|art\s+cent\w*)\b/i.test(name)) {
    specialties.add('Fertility & Reproductive Medicine');
    evidence.push('name:spec_fertility');
    addClaim('specialty', 'Fertility & Reproductive Medicine', 'NAME_INFERRED', 'name:spec_fertility');
    if (/\b(ivf|test\s*tube\s*baby)\b/i.test(name)) {
      procedures.add('IVF');
      evidence.push('name:proc_ivf');
      addClaim('procedure', 'IVF', 'NAME_INFERRED', 'name:proc_ivf');
    }
  }

  if (/\b(maternity|gynae\w*|gynec\w*|obstet\w*|women[\x27’]?s?\s+(hospital|clinic|care)|prasuti|matritva)\b|प्रसूति|महिला/i.test(name)) {
    specialties.add('Gynecology');
    evidence.push('name:spec_gynecology');
    addClaim('specialty', 'Gynecology', 'NAME_INFERRED', 'name:spec_gynecology');
  }

  if (/\b(cardiac|heart|cardiol\w*|hridaya)\b|हृदय/i.test(name)) {
    specialties.add('Cardiology');
    evidence.push('name:spec_cardiology');
    addClaim('specialty', 'Cardiology', 'NAME_INFERRED', 'name:spec_cardiology');
  }

  if (/\b(ortho\w*|bone\s+and\s+joint|joint\s+replacement|spine\s+(care|cent\w*|hospital)|fracture|haddi)\b/i.test(name)) {
    specialties.add('Orthopedics');
    evidence.push('name:spec_orthopedics');
    addClaim('specialty', 'Orthopedics', 'NAME_INFERRED', 'name:spec_orthopedics');
  }

  if (/\b(physio\w*|rehab\w*|physical\s+therapy)\b/i.test(name)) {
    procedures.add('Physiotherapy');
    evidence.push('name:proc_physiotherapy');
    addClaim('procedure', 'Physiotherapy', 'NAME_INFERRED', 'name:proc_physiotherapy');
  }

  // Pediatric ophthalmology / pediatric eye MUST NOT imply general Pediatrics!
  const nameWithoutPedSubspecialty = name.replace(
    /\b(p[ae]?diatric\s+(ophthalm\w*|eye|retina|dental|ortho\w*|cardio\w*|neuro\w*|urolog\w*|surgery|oncol\w*))\b/gi,
    ' '
  );
  if (
    /\b(pediatric\w*|paediatric\w*|children[\x27’]?s?\s+(hospital|clinic)|child\s+(care|hospital|clinic)|nicu\b|shishu|bal\s+rog)\b|शिशु|बाल/i.test(
      nameWithoutPedSubspecialty
    )
  ) {
    specialties.add('Pediatrics');
    evidence.push('name:spec_pediatrics');
    addClaim('specialty', 'Pediatrics', 'NAME_INFERRED', 'name:spec_pediatrics');
  }

  // Audiology / hearing-aid centres MUST NOT automatically imply an ENT department!
  if (/\b(ent\s+(hospital|clinic|care|cent\w*|specialist)|ear\s+nose|otorhino\w*)\b|कान\s*नाक/i.test(name)) {
    specialties.add('ENT');
    evidence.push('name:spec_ent');
    addClaim('specialty', 'ENT', 'NAME_INFERRED', 'name:spec_ent');
  }
  if (/\b(hearing(\s+aid|\s+care|\s+cent\w*|\s+clinic)?|audiolog\w*)\b/i.test(name)) {
    diagnostics.add('Audiology / Hearing Test');
    evidence.push('name:diag_hearing');
    addClaim('diagnostic', 'Audiology / Hearing Test', 'NAME_INFERRED', 'name:diag_hearing');
  }

  // Neurosurgery, Neuropsychiatry, and Neurology stay strictly distinguishable!
  if (/\bneuro\s*surg\w*\b/i.test(name)) {
    specialties.add('Neurosurgery');
    evidence.push('name:spec_neurosurgery');
    addClaim('specialty', 'Neurosurgery', 'NAME_INFERRED', 'name:spec_neurosurgery');
  }
  if (/\bneuro\s*psych\w*\b/i.test(name)) {
    specialties.add('Neuropsychiatry');
    evidence.push('name:spec_neuropsychiatry');
    addClaim('specialty', 'Neuropsychiatry', 'NAME_INFERRED', 'name:spec_neuropsychiatry');
  }
  const nameWithoutNeuroSubs = name.replace(/\bneuro\s*(surg\w*|psych\w*)\b/gi, ' ');
  if (/\b(neurolog\w*|neuro\s+(clinic|hospital|care|cent\w*|institute)|brain\s+and\s+spine)\b/i.test(nameWithoutNeuroSubs)) {
    specialties.add('Neurology');
    evidence.push('name:spec_neurology');
    addClaim('specialty', 'Neurology', 'NAME_INFERRED', 'name:spec_neurology');
  }

  if (/\b(dermat\w*|skin\s+(care|clinic|hospital|cent\w*)|hair\s+(clinic|transplant)|cosmetolog\w*)\b|त्वचा/i.test(name)) {
    specialties.add('Dermatology');
    evidence.push('name:spec_dermatology');
    addClaim('specialty', 'Dermatology', 'NAME_INFERRED', 'name:spec_dermatology');
  }

  if (/\b(nephrol\w*|kidney|dialysis)\b/i.test(name)) {
    specialties.add('Nephrology');
    evidence.push('name:spec_nephrology');
    addClaim('specialty', 'Nephrology', 'NAME_INFERRED', 'name:spec_nephrology');
    if (/\bdialysis\b/i.test(name)) {
      procedures.add('Dialysis');
      evidence.push('name:proc_dialysis');
      addClaim('procedure', 'Dialysis', 'NAME_INFERRED', 'name:proc_dialysis');
    }
  }

  if (/\b(urolog\w*|stone\s+clinic)\b/i.test(name)) {
    specialties.add('Urology');
    evidence.push('name:spec_urology');
    addClaim('specialty', 'Urology', 'NAME_INFERRED', 'name:spec_urology');
  }

  if (/\b(psychiat\w*|mental\s+health|de[\s-]?addiction|nashamukti)\b/i.test(name)) {
    specialties.add('Psychiatry');
    evidence.push('name:spec_psychiatry');
    addClaim('specialty', 'Psychiatry', 'NAME_INFERRED', 'name:spec_psychiatry');
  }

  if (/\b(chest|pulmon\w*|tb\s+hospital|respiratory|asthma)\b/i.test(name)) {
    specialties.add('Pulmonology');
    evidence.push('name:spec_pulmonology');
    addClaim('specialty', 'Pulmonology', 'NAME_INFERRED', 'name:spec_pulmonology');
  }

  if (/\b(oncol\w*|cancer\s+(hospital|cent\w*|institute))\b/i.test(name)) {
    specialties.add('Oncology');
    evidence.push('name:spec_oncology');
    addClaim('specialty', 'Oncology', 'NAME_INFERRED', 'name:spec_oncology');
  }

  if (/\b(gastro\w*|liver\s+(hospital|cent\w*|institute))\b/i.test(name)) {
    specialties.add('Gastroenterology');
    evidence.push('name:spec_gastroenterology');
    addClaim('specialty', 'Gastroenterology', 'NAME_INFERRED', 'name:spec_gastroenterology');
  }

  // Diagnostics — blood bank MUST NOT automatically be classified as blood-testing laboratory!
  if (/\bmri\b/i.test(name)) {
    diagnostics.add('MRI');
    evidence.push('name:diag_mri');
    addClaim('diagnostic', 'MRI', 'NAME_INFERRED', 'name:diag_mri');
  }
  if (/\bct\s*scan\b/i.test(name)) {
    diagnostics.add('CT Scan');
    evidence.push('name:diag_ct');
    addClaim('diagnostic', 'CT Scan', 'NAME_INFERRED', 'name:diag_ct');
  }
  if (/\becg\b/i.test(name)) {
    diagnostics.add('ECG');
    evidence.push('name:diag_ecg');
    addClaim('diagnostic', 'ECG', 'NAME_INFERRED', 'name:diag_ecg');
  }
  if (/\b(ultrasound|sonograph\w*)\b/i.test(name)) {
    diagnostics.add('Ultrasound');
    evidence.push('name:diag_ultrasound');
    addClaim('diagnostic', 'Ultrasound', 'NAME_INFERRED', 'name:diag_ultrasound');
  }
  if (/\bx[\s-]?ray\b/i.test(name)) {
    diagnostics.add('X-Ray');
    evidence.push('name:diag_xray');
    addClaim('diagnostic', 'X-Ray', 'NAME_INFERRED', 'name:diag_xray');
  }
  const isBloodBank = /\bblood\s+bank\b/i.test(name);
  if (/\b(path\s*labs?|patholog\w*|blood\s+test)\b|पैथोलॉजी/i.test(name)) {
    diagnostics.add('Blood Test / Pathology');
    evidence.push('name:diag_pathology');
    addClaim('diagnostic', 'Blood Test / Pathology', 'NAME_INFERRED', 'name:diag_pathology');
  }
  if (isBloodBank) {
    evidence.push('name:blood_bank');
    addClaim('diagnostic', 'Blood Bank', 'NAME_INFERRED', 'name:blood_bank');
  }

  // --- 5. Clinical Facility Type (independent of ownership!) ---
  const isDiagnosticLab =
    /\b(diagnostic\w*|path\s*labs?|patholog\w*|laboratory|imaging\s+cent\w*|radiolog\w*|scan\s+cent\w*|mri\b|ct\s*scan)\b|पैथोलॉजी|डायग्नोस्टिक/i.test(
      name
    );

  if (/\bmedical\s+college\b/i.test(name)) {
    facilityType = 'MEDICAL_COLLEGE';
  } else if (/\b(urban\s+health\s+post|uhp\b|pmc[-\s].*dawakhana)\b/i.test(name)) {
    facilityType = 'URBAN_HEALTH_POST';
  } else if (/\b(primary\s+health\s+cent\w*|phc\b|uphc\b)\b|प्राथमिक\s*स्वास्थ्य/i.test(name)) {
    facilityType = 'PHC';
  } else if (/\b(community\s+health\s+cent\w*|chc\b)\b|सामुदायिक\s*स्वास्थ्य/i.test(name)) {
    facilityType = 'CHC';
  } else if (/\b(sub[\s-]?cent\w*|hwc\b|health\s+and\s+wellness)\b|उप\s*स्वास्थ्य/i.test(name)) {
    facilityType = 'SUB_CENTRE';
  } else if (isDiagnosticLab) {
    facilityType = 'DIAGNOSTIC_LAB';
  } else if (isBloodBank && !/\bhospital\b/i.test(name)) {
    facilityType = 'BLOOD_BANK';
  } else if (/\bnursing\s+home\b/i.test(name)) {
    facilityType = 'NURSING_HOME';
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
  } else if (/\b(hospital|hosp\.?|aspatal|aspataal|seva\s+sadan)\b|अस्पताल|हॉस्पिटल|ఆసుపత్రి|ஆஸ்பத்திரி|হাসপাতাল/i.test(name)) {
    facilityType = 'HOSPITAL';
  } else if (/\b(polyclinic|poly\s+clinic|clinic|dawakhana|dawa\s*khana|chikitsalay\w*|health\s+care\s+cent\w*)\b|क्लिनिक|चिकित्सालय/i.test(name)) {
    facilityType = 'CLINIC';
  }

  if (facilityType !== 'UNKNOWN') {
    evidence.push(`name:type_${facilityType.toLowerCase()}`);
    addClaim('facilityType', facilityType, 'NAME_INFERRED', `name:type_${facilityType.toLowerCase()}`);
  }

  // Only infer MODERN_ALLOPATHIC on explicit modern cues — never from generic hospital names!
  if (
    systems.size === 0 &&
    /\b(allopathic|super\s*-?\s*special\w*|multi\s*-?\s*special\w*|mbbs|md\b|icu\b|surgical)\b/i.test(name)
  ) {
    systems.add('MODERN_ALLOPATHIC');
    evidence.push('name:system_modern_explicit');
    addClaim('medicalSystem', 'MODERN_ALLOPATHIC', 'NAME_INFERRED', 'name:system_modern_explicit');
  }

  // --- 6. Emergency Capability (require verified hours + current freshness for VERIFIED_24X7!) ---
  let emergencyCapability: V23EmergencyCapability = 'UNKNOWN';
  if (input.emergencyVerified && input.emergencyHoursVerified && input.emergencyVerificationCurrent) {
    emergencyCapability = 'VERIFIED_24X7';
    addClaim('emergency', 'VERIFIED_24X7', 'VERIFIED', 'verified_hours_and_current');
  } else if (input.emergencyVerified || input.emergencyStatus === 'SOURCE_REPORTED' || tags.emergency === 'yes') {
    emergencyCapability = 'SOURCE_REPORTED';
    addClaim(
      'emergency',
      'SOURCE_REPORTED',
      'SOURCE_REPORTED',
      input.emergencyVerified ? 'emergency_flag_without_verified_current_hours' : 'osm:emergency=yes'
    );
  } else if (input.emergencyStatus === 'NONE' || tags.emergency === 'no') {
    emergencyCapability = 'NONE';
    addClaim('emergency', 'NONE', 'SOURCE_REPORTED', 'osm:emergency=no');
  }

  const anyClaimVerified = claims.some((c) => c.status === 'VERIFIED');
  const allClaimsVerified = claims.length > 0 && claims.every((c) => c.status === 'VERIFIED');
  const hasClinicalSignals = specialties.size > 0 || diagnostics.size > 0 || procedures.size > 0 || systems.size > 0;
  // Never mark an entire facility VERIFIED merely because one individual claim is verified!
  const evidenceStatus: V23EvidenceStatus = allClaimsVerified
    ? 'VERIFIED'
    : anyClaimVerified
      ? 'PARTIALLY_VERIFIED'
      : evidence.length > 0
        ? 'NAME_INFERRED'
        : 'UNKNOWN';

  const confidence: V23Classification['confidence'] = allClaimsVerified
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
    claims,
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

  if (/\b(ayurved\w*|ayurvada|ayur)\b|आयुर्वेद/i.test(normalized)) medicalSystems.add('AYURVEDA');
  if (/\b(homeopath\w*|homoeo\w*|homeo|homopathy)\b|होम्योपैथ/i.test(normalized)) medicalSystems.add('HOMEOPATHY');
  if (/\bunani\b|यूनानी/i.test(normalized)) medicalSystems.add('UNANI');
  if (/\bsiddha\b/i.test(normalized)) medicalSystems.add('SIDDHA');
  if (/\b(naturopath\w*|yoga)\b/i.test(normalized)) medicalSystems.add('YOGA_NATUROPATHY');

  // Generic "implant" MUST NOT automatically mean dental implants!
  const hasDentalContext = /\b(dental|dentist|braces|orthodont\w*|root\s*canal|rct|daant|dant|tooth|teeth|dento)\b|दंत/i.test(normalized);
  if (hasDentalContext) {
    specialties.add('Dental');
    medicalSystems.add('DENTAL');
  }
  if (/\b(braces|orthodont\w*)\b/i.test(normalized)) procedures.add('Braces / Orthodontics');
  if (/\b(root\s*canal|rct)\b/i.test(normalized)) procedures.add('Root Canal');
  if (hasDentalContext && /\bimplant\w*\b/i.test(normalized)) procedures.add('Dental Implants');

  if (/\b(eye|ophthalm\w*|cataract|lasik|retina|aankh|ankh|netra|drishti|motiyabind)\b|नेत्र|आंख/i.test(normalized)) {
    specialties.add('Eye Care');
  }
  if (/\b(cataract|motiyabind)\b/i.test(normalized)) procedures.add('Cataract Surgery');
  if (/\blasik\b/i.test(normalized)) procedures.add('LASIK');

  if (/\b(ivf|infertility|fertility|test\s*tube)\b/i.test(normalized)) {
    specialties.add('Fertility & Reproductive Medicine');
  }
  if (/\b(ivf|test\s*tube)\b/i.test(normalized)) procedures.add('IVF');
  if (/\b(maternity|gynae\w*|gynec\w*|gynac\w*|pregnancy|delivery|prasuti|obgyn)\b|प्रसूति|महिला/i.test(normalized)) {
    specialties.add('Gynecology');
  }

  if (/\b(cardio\w*|heart|hridaya|dil\s+ka)\b|हृदय/i.test(normalized)) specialties.add('Cardiology');
  if (/\becg\b/i.test(normalized)) diagnostics.add('ECG');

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

  // Hearing / audiology alone must NOT add ENT specialty!
  if (/\b(ent\b|ear|nose|throat|kaan)\b|कान\s*नाक/i.test(normalized)) specialties.add('ENT');
  if (/\b(hearing|audiolog\w*)\b/i.test(normalized)) diagnostics.add('Audiology / Hearing Test');

  if (/\b(ortho\w*|bone|joint|fracture|knee|spine|haddi)\b/i.test(normalized)) specialties.add('Orthopedics');
  if (/\b(physio\w*|physical\s+therapy)\b/i.test(normalized)) procedures.add('Physiotherapy');

  // Keep Neurosurgery, Neuropsychiatry, and Neurology distinct!
  if (/\bneuro\s*surg\w*\b/i.test(normalized)) specialties.add('Neurosurgery');
  else if (/\bneuro\s*psych\w*\b/i.test(normalized)) specialties.add('Neuropsychiatry');
  else if (/\b(neuro\w*|brain|migraine)\b/i.test(normalized)) specialties.add('Neurology');

  // Government ownership NOT inferred solely from PHC/CHC!
  if (/\b(government|govt\.?|sarkari|public\s+hospital|civil\s+hospital|district\s+hospital|aiims)\b|सरकारी|जिला\s*अस्पताल/i.test(normalized)) {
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
