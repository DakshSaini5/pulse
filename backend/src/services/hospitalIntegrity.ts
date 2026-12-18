export type FacilityClassification =
  | 'MULTISPECIALITY'
  | 'SUPER_SPECIALITY'
  | 'GOVERNMENT'
  | 'MEDICAL_COLLEGE'
  | 'CARDIAC'
  | 'ORTHOPAEDIC'
  | 'EYE'
  | 'MATERNITY'
  | 'IVF_FERTILITY'
  | 'NURSING_HOME'
  | 'GENERAL_CLINIC'
  | 'DENTAL_CLINIC'
  | 'DIAGNOSTIC'
  | 'AYUSH'
  | 'PHARMACY'
  | 'VETERINARY'
  | 'OTHER';

export type SpecialtyProvenance =
  | 'VERIFIED'
  | 'EXPLICIT_SOURCE'
  | 'INFERRED_CANDIDATE'
  | 'LEGACY_UNVERIFIED'
  | 'UNKNOWN';

export type EmergencyStatus =
  | 'VERIFIED_24X7'
  | 'VERIFIED_HOURS_UNKNOWN'
  | 'SOURCE_REPORTED'
  | 'LEGACY_UNVERIFIED'
  | 'UNKNOWN'
  | 'NONE';

export const EMERGENCY_FRESHNESS_DAYS = Math.max(
  1,
  parseInt(process.env.EMERGENCY_FRESHNESS_DAYS || '180', 10) || 180
);

export const ENT_WORD_BOUNDARY_RE = /\b(ent|ear\s*,?\s*nose\s*(?:&|and)\s*throat|otolaryngolog\w*|rhinolog\w*|sinus)\b/i;

export const MAJOR_BRAND_WORD_BOUNDARY_RE = /\b(apollo|fortis|max|manipal|medanta|narayana|aiims|columbia\s+asia|aster|sakra|blk|ganga\s+ram|safdarjung|ram\s+manohar\s+lohia|lok\s+nayak)\b/i;

export const SPECIALIST_EXCLUSION_RE = /\b(dental|dentist|orthodont\w*|tooth|teeth|oral\s+care|eye|ophthalm\w*|vision|optical|netra\w*|retina|lasik|diagnostic\w*|pathology|lab|laboratory|scan\w*|imaging|x-?ray|mri|ivf|fertility|infertility|test\s+tube|cradle|clinic|polyclinic|ayurved\w*|homeo\w*|unani|siddha|naturopath\w*|vet|veterinary|animal|pashu|pet\s+clinic|pharmacy|chemist|druggist|medicos)\b/i;

export function isHumanHealthcareFacility(classification: FacilityClassification): boolean {
  return classification !== 'VETERINARY' && classification !== 'PHARMACY';
}

export type RatingSource = 'PULSE_REVIEWS' | 'UNRATED';

const MAJOR_MULTISPECIALITY_BRANDS = [
  'apollo',
  'fortis',
  'max',
  'manipal',
  'medanta',
  'narayana',
  'aiims',
  'columbia asia',
  'aster',
  'sakra',
  'blk',
  'ganga ram',
  'safdarjung',
  'ram manohar lohia',
  'lok nayak',
  'hindu rao',
  'jayadeva',
  'nimhans',
  'kims',
  'mallya',
  'sparsh',
  'prakriya',
  'venkateshwar',
  'kokilaben',
  'lilavati',
  'jaslok',
  'artemis',
  'ruby hall',
  'care hospital',
  'yashoda',
  'rainbow',
  'kauvery',
  'miot',
  'cmri',
];

const SPECIALIST_EXCLUSIONS = [
  'dental',
  'dentist',
  'orthodont',
  'eye',
  'ophthalm',
  'vision',
  'optical',
  'netra',
  'diagnostic',
  'pathology',
  'lab',
  'scan',
  'imaging',
  'x-ray',
  'mri',
  'ct scan',
  'dialysis',
  'physio',
  'clinic',
  'polyclinic',
  'dispensary',
  'pharmacy',
  'chemist',
];

export const MULTISPECIALITY_CANDIDATE_SPECIALTIES = [
  'Cardiology',
  'Orthopedics',
  'Neurology',
  'General Medicine',
  'General Surgery',
  'Pediatrics',
  'Gynecology',
  'ENT',
  'Dermatology',
  'Gastroenterology',
  'Urology',
];

const GIS_ARTIFACT_NAME_PATTERNS = [
  /^site\s+boundary$/i,
  /\bboundary\b/i,
  /^plot\s*#?\d*/i,
  /^sector\s*\d+\s*boundary/i,
  /^parking(\s+area|\s+lot)?$/i,
  /^gate\s*#?\d*$/i,
  /^hospital\s+boundary$/i,
  /^campus\s+boundary$/i,
];

const GENERIC_ADDRESS_PATTERNS = [
  /^north india area$/i,
  /^south india area$/i,
  /^east india area$/i,
  /^west india area$/i,
  /^central india area$/i,
  /^location via osm$/i,
  /\barea$/i,
];

const SEEDED_OPD_DEFAULT_PATTERNS = [
  /^09:00\s*am\s*-\s*05:00\s*pm(\s*\(mon\s*-\s*sat\))?$/i,
  /^contact facility/i,
];

/**
 * Classifies a healthcare facility from its complete name and optional metadata.
 * Never classifies specialist/dental/eye/clinic branches of major brands as full multispeciality hospitals.
 */
export function classifyHospital(
  name: string,
  options?: { isClinicTag?: boolean; specialtyNames?: string[]; operator?: string; osmAmenity?: string; osmHealthcare?: string }
): FacilityClassification {
  const lower = (name || '').toLowerCase().trim();
  const operatorLower = (options?.operator || '').toLowerCase();
  const combined = `${lower} ${operatorLower}`;
  const osmAmenity = (options?.osmAmenity || '').toLowerCase();
  const osmHealthcare = (options?.osmHealthcare || '').toLowerCase();

  // Explicit non-human / retail pharmacy gates first
  if (osmAmenity === 'veterinary' || /\b(vet|veterinary|animal\s+hospital|pet\s+clinic|pashu\s+chikitsalaya|pashu)\b/i.test(lower)) {
    return 'VETERINARY';
  }
  if ((osmAmenity === 'pharmacy' || /\b(pharmacy|medical\s+store|chemist|druggist|medicos)\b/i.test(lower)) && !/\bhospital\b/i.test(lower)) {
    return 'PHARMACY';
  }
  if (/\b(ayurved\w*|homeo\w*|homoeo\w*|unani|siddha|naturopath\w*|panchakarma|yoga\s+cent(?:re|er))\b/i.test(lower)) {
    return 'AYUSH';
  }
  if (osmHealthcare === 'laboratory' || /\b(diagnostic\w*|pathology|laboratory|lab|imaging|radiology|scan\s+cent(?:re|er)|mri|ct\s+scan)\b/i.test(lower)) {
    return 'DIAGNOSTIC';
  }
  if (osmHealthcare === 'dentist' || /\b(dental|dentist|orthodont\w*|oral\s+care|maxdent)\b/i.test(lower)) {
    return 'DENTAL_CLINIC';
  }
  if (/\b(ivf|fertility|infertility|test\s+tube|reproductive)\b/i.test(lower)) {
    return 'IVF_FERTILITY';
  }
  if (/\b(eye\s+hospital|eye\s+care|eye\s+cent(?:re|er)|eye\s+clinic|ophthalm\w*|netralaya|netra|vision\s+cent(?:re|er)|retina|lasik|cataract)\b/i.test(lower)) {
    return 'EYE';
  }
  if (/\b(heart|cardiac|cardiology|cardiovascular)\b/i.test(lower) && !/\b(multi|super)\b/i.test(lower)) {
    return 'CARDIAC';
  }
  if (/\b(ortho|orthopaedic|orthopedic|bone\s*&\s*joint|spine)\b/i.test(lower) && !/\b(multi|super)\b/i.test(lower)) {
    return 'ORTHOPAEDIC';
  }
  if (/\b(maternity|women|gynae|gyne|obstetric|motherhood|cradle|child\s*&\s*maternity)\b/i.test(lower)) {
    return 'MATERNITY';
  }
  if (/\b(medical\s+college|institute\s+of\s+medical|aiims|pgimer|jipmer)\b/i.test(combined)) {
    return 'MEDICAL_COLLEGE';
  }
  if (/\b(government\s+hospital|govt\.?\s+hospital|district\s+hospital|civil\s+hospital|municipal\s+hospital|phc|chc|esi\s+hospital|sadar\s+hospital)\b/i.test(combined)) {
    return 'GOVERNMENT';
  }
  if (/\b(nursing\s+home|maternity\s+home)\b/i.test(lower)) {
    return 'NURSING_HOME';
  }
  if (/\b(super\s*-?\s*specialit\w*|superspecialit\w*)\b/i.test(lower)) {
    return 'SUPER_SPECIALITY';
  }
  if (/\b(multi\s*-?\s*specialit\w*|multispecialit\w*|general\s+hospital|hospital\s*&\s*research)\b/i.test(lower)) {
    return 'MULTISPECIALITY';
  }

  const isClinicOrDispensary =
    Boolean(options?.isClinicTag) ||
    osmAmenity === 'clinic' ||
    /\b(clinic|polyclinic|dispensary|health\s+cent(?:re|er))\b/i.test(lower);

  if (isClinicOrDispensary && !/\bhospital\b/i.test(lower)) {
    return 'GENERAL_CLINIC';
  }

  // Word-boundary brand match ONLY when not a specialist/clinic branch (prevents CluMAX/IMAX/Apollo Dental leakage)
  const hasMajorBrand = MAJOR_BRAND_WORD_BOUNDARY_RE.test(lower);
  const hasSpecialistExclusion = SPECIALIST_EXCLUSION_RE.test(lower);

  if (hasMajorBrand && !hasSpecialistExclusion && /\b(hospitals?|research\s+institute)\b/i.test(lower)) {
    return 'MULTISPECIALITY';
  }

  if (isClinicOrDispensary) {
    return 'GENERAL_CLINIC';
  }

  return 'OTHER';
}

/**
 * Determines whether a facility is eligible for broad multispeciality candidate inference.
 * Never uses contaminated DB specialty counts as circular proof.
 */
export function isMultispecialityCandidate(
  name: string,
  classification: FacilityClassification
): boolean {
  if (
    classification === 'MULTISPECIALITY' ||
    classification === 'SUPER_SPECIALITY' ||
    classification === 'MEDICAL_COLLEGE' ||
    classification === 'GOVERNMENT'
  ) {
    return true;
  }
  const lower = (name || '').toLowerCase();
  return MAJOR_BRAND_WORD_BOUNDARY_RE.test(lower) && !SPECIALIST_EXCLUSION_RE.test(lower) && /\b(hospitals?|research\s+institute)\b/i.test(lower);
}

export type SpecialtyTrustTier = 'CONFIRMED' | 'SOURCE_REPORTED' | 'INFERRED' | 'LEGACY_UNVERIFIED';

export interface MultiLabelEvidenceItem {
  name: string;
  provenance: SpecialtyProvenance;
  evidence: string;
}

export interface MultiLabelFacilityProfile {
  primaryFacilityType: FacilityClassification;
  facilityTypes: FacilityClassification[];
  clinicalSpecialties: MultiLabelEvidenceItem[];
  diagnosticServices: MultiLabelEvidenceItem[];
  treatmentsAndProcedures: MultiLabelEvidenceItem[];
}

export function getSpecialtyDisplayTrustTier(provenance?: string | null): SpecialtyTrustTier {
  if (provenance === 'VERIFIED' || provenance === 'ADMIN_VERIFIED') return 'CONFIRMED';
  if (provenance === 'EXPLICIT_SOURCE') return 'SOURCE_REPORTED';
  if (provenance === 'INFERRED_CANDIDATE') return 'INFERRED';
  return 'LEGACY_UNVERIFIED';
}

const SPECIALTY_NAME_EVIDENCE_PATTERNS: Array<{ specialty: string; re: RegExp; tag: string }> = [
  { specialty: 'Dental', re: /\b(dental|dentist|orthodont\w*|endodont\w*|prosthodont\w*|tooth|teeth|oral\s+care|maxdent)\b/i, tag: 'name:dental' },
  { specialty: 'ENT', re: ENT_WORD_BOUNDARY_RE, tag: 'name:ent' },
  { specialty: 'Eye Care', re: /\b(eye|ophthalm\w*|netralaya|netra|vision\s+cent(?:re|er)|retina|lasik|cataract)\b/i, tag: 'name:eye' },
  { specialty: 'Cardiology', re: /\b(heart|cardiac|cardiology|cardiovascular)\b/i, tag: 'name:cardiology' },
  { specialty: 'Orthopedics', re: /\b(ortho|orthopaedic\w*|orthopedic\w*|bone\s*(?:&|and)\s*joint|spine)\b/i, tag: 'name:orthopedics' },
  { specialty: 'Gynecology', re: /\b(gynae\w*|gyne\w*|maternity|obstetric\w*|women(?:'s)?\s+hospital|ivf|fertility|infertility)\b/i, tag: 'name:gynecology' },
  { specialty: 'Fertility & Reproductive Medicine', re: /\b(ivf|fertility|infertility|reproductive\s+medicine|test\s+tube\s+baby)\b/i, tag: 'name:fertility' },
  { specialty: 'Pediatrics', re: /\b(pediatric\w*|paediatric\w*|child(?:ren)?(?:'s)?\s+(?:hospital|clinic|care)|neonat\w*|nicu)\b/i, tag: 'name:pediatrics' },
  { specialty: 'Dermatology', re: /\b(dermatolog\w*|skin\s+(?:clinic|hospital|care|centre|center)|cosmetolog\w*)\b/i, tag: 'name:dermatology' },
  { specialty: 'Neurology', re: /\b(neurolog\w*|neuro\s*(?:care|hospital|clinic|spine|centre|center)|brain)\b/i, tag: 'name:neurology' },
  { specialty: 'Oncology', re: /\b(cancer|oncolog\w*|tumour|tumor)\b/i, tag: 'name:oncology' },
  { specialty: 'Urology', re: /\b(urolog\w*|androlog\w*)\b/i, tag: 'name:urology' },
  { specialty: 'Nephrology', re: /\b(nephrolog\w*|kidney|renal)\b/i, tag: 'name:nephrology' },
  { specialty: 'Gastroenterology', re: /\b(gastro\w*|liver|hepatolog\w*)\b/i, tag: 'name:gastroenterology' },
  { specialty: 'Pulmonology', re: /\b(pulmonolog\w*|chest\s+(?:clinic|hospital|centre)|respiratory|asthma)\b/i, tag: 'name:pulmonology' },
  { specialty: 'Psychiatry', re: /\b(psychiatr\w*|mental\s+health|de-?addiction)\b/i, tag: 'name:psychiatry' },
  { specialty: 'General Medicine', re: /\b(general\s+medicine|internal\s+medicine|physician|polyclinic)\b/i, tag: 'name:general_medicine' },
  { specialty: 'Emergency Medicine', re: /\b(trauma|emergency\s+(?:hospital|care|centre|center)|casualty)\b/i, tag: 'name:emergency' },
  { specialty: 'AYUSH', re: /\b(ayurved\w*|homeo\w*|homoeo\w*|unani|siddha|naturopath\w*|panchakarma)\b/i, tag: 'name:ayush' },
];

const DIAGNOSTIC_SERVICE_PATTERNS: Array<{ name: string; re: RegExp; tag: string }> = [
  { name: 'Pathology / Blood Lab', re: /\b(pathology|path\s+lab|laboratory|blood\s+test|diagnostic\w*)\b/i, tag: 'name:pathology' },
  { name: 'Radiology / Imaging', re: /\b(radiolog\w*|imaging|sonograph\w*|ultrasound|x-?ray)\b/i, tag: 'name:radiology' },
  { name: 'MRI', re: /\bmri\b/i, tag: 'name:mri' },
  { name: 'CT Scan', re: /\bct\s*scan\b/i, tag: 'name:ct_scan' },
  { name: 'Diagnostic Screening', re: /\bscan\s+cent(?:re|er)\b/i, tag: 'name:scan' },
];

const PROCEDURE_TREATMENT_PATTERNS: Array<{ name: string; re: RegExp; tag: string }> = [
  { name: 'IVF / ART', re: /\b(ivf|test\s+tube\s+baby|icsi|iui)\b/i, tag: 'name:ivf_procedure' },
  { name: 'Orthodontics / Braces', re: /\b(orthodont\w*|braces|aligner\w*)\b/i, tag: 'name:orthodontics' },
  { name: 'Dental Implants', re: /\b(dental\s+implant\w*|implantolog\w*)\b/i, tag: 'name:dental_implants' },
  { name: 'Cataract / LASIK', re: /\b(cataract|lasik|phaco)\b/i, tag: 'name:eye_surgery' },
  { name: 'Dialysis', re: /\bdialysis\b/i, tag: 'name:dialysis' },
  { name: 'Physiotherapy', re: /\b(physiotherap\w*|physio)\b/i, tag: 'name:physiotherapy' },
  { name: 'Endoscopy', re: /\bendoscop\w*\b/i, tag: 'name:endoscopy' },
  { name: 'Cosmetic Dentistry', re: /\bcosmetic\s+dent\w*\b/i, tag: 'name:cosmetic_dentistry' },
];

const OSM_SPECIALITY_TO_PULSE: Record<string, string> = {
  cardiology: 'Cardiology',
  orthopaedics: 'Orthopedics',
  orthopedics: 'Orthopedics',
  paediatrics: 'Pediatrics',
  pediatrics: 'Pediatrics',
  gynaecology: 'Gynecology',
  gynecology: 'Gynecology',
  obstetrics: 'Gynecology',
  fertility: 'Fertility & Reproductive Medicine',
  reproductive_medicine: 'Fertility & Reproductive Medicine',
  ophthalmology: 'Eye Care',
  dentistry: 'Dental',
  dental: 'Dental',
  dermatology: 'Dermatology',
  ent: 'ENT',
  otolaryngology: 'ENT',
  neurology: 'Neurology',
  oncology: 'Oncology',
  nephrology: 'Nephrology',
  gastroenterology: 'Gastroenterology',
  pulmonology: 'Pulmonology',
  urology: 'Urology',
  endocrinology: 'Endocrinology',
  hematology: 'Hematology',
  psychiatry: 'Psychiatry',
  general: 'General Medicine',
  emergency: 'Emergency Medicine',
};

function hasIndependentSpecialtyEvidence(
  specialtyName: string,
  hospitalName: string,
  rawSourceTags?: Record<string, any> | null
): boolean {
  const lowerSpec = (specialtyName || '').trim().toLowerCase();
  const osmSpecRaw = String(rawSourceTags?.['healthcare:speciality'] || '');
  if (osmSpecRaw) {
    const tokens = osmSpecRaw.split(';').map((t) => t.trim().toLowerCase()).filter(Boolean);
    for (const tok of tokens) {
      if ((OSM_SPECIALITY_TO_PULSE[tok] || '').toLowerCase() === lowerSpec) return true;
      if (tok === 'fertility' && lowerSpec === 'gynecology') return true;
    }
  }
  const lowerName = (hospitalName || '').toLowerCase();
  for (const p of SPECIALTY_NAME_EVIDENCE_PATTERNS) {
    if (p.specialty.toLowerCase() === lowerSpec && p.re.test(lowerName)) return true;
  }
  return false;
}

export function evaluateMultiLabelFacilityProfile(
  name: string,
  options?: {
    isClinicTag?: boolean;
    operator?: string;
    osmAmenity?: string;
    osmHealthcare?: string;
    rawSourceTags?: Record<string, any> | null;
  }
): MultiLabelFacilityProfile {
  const lower = (name || '').toLowerCase().trim();
  const primaryFacilityType = classifyHospital(name, options);
  const facilityTypesSet = new Set<FacilityClassification>([primaryFacilityType]);

  // Multi-label facility types for genuine mixed facilities (e.g. "Hospital & Diagnostic Centre", "Dental & ENT Clinic")
  if (/\b(diagnostic\w*|pathology|laboratory|imaging|scan\s+cent(?:re|er))\b/i.test(lower)) facilityTypesSet.add('DIAGNOSTIC');
  if (/\b(dental|dentist|orthodont\w*)\b/i.test(lower)) facilityTypesSet.add('DENTAL_CLINIC');
  if (/\b(ivf|fertility|infertility|reproductive)\b/i.test(lower)) facilityTypesSet.add('IVF_FERTILITY');
  if (/\b(eye|ophthalm\w*|netralaya)\b/i.test(lower)) facilityTypesSet.add('EYE');
  if (/\b(maternity|motherhood|obstetric\w*)\b/i.test(lower)) facilityTypesSet.add('MATERNITY');
  if (/\b(heart|cardiac|cardiology)\b/i.test(lower)) facilityTypesSet.add('CARDIAC');
  if (/\b(ortho|orthopaedic\w*|orthopedic\w*|spine)\b/i.test(lower)) facilityTypesSet.add('ORTHOPAEDIC');
  if (/\b(ayurved\w*|homeo\w*|homoeo\w*|unani|siddha)\b/i.test(lower)) facilityTypesSet.add('AYUSH');
  if (/\b(nursing\s+home)\b/i.test(lower)) facilityTypesSet.add('NURSING_HOME');
  if (/\b(multi\s*-?\s*specialit\w*|general\s+hospital)\b/i.test(lower)) facilityTypesSet.add('MULTISPECIALITY');

  const clinicalSpecialties: MultiLabelEvidenceItem[] = [];
  const seenSpecs = new Set<string>();
  const addSpec = (itemName: string, provenance: SpecialtyProvenance, evidence: string) => {
    const key = itemName.toLowerCase();
    if (!seenSpecs.has(key)) {
      seenSpecs.add(key);
      clinicalSpecialties.push({ name: itemName, provenance, evidence });
    }
  };

  // Explicit OSM healthcare:speciality tags first
  const osmSpecRaw = String(options?.rawSourceTags?.['healthcare:speciality'] || '');
  if (osmSpecRaw) {
    const tokens = osmSpecRaw.split(';').map((t) => t.trim().toLowerCase()).filter(Boolean);
    for (const tok of tokens) {
      if (OSM_SPECIALITY_TO_PULSE[tok]) {
        addSpec(OSM_SPECIALITY_TO_PULSE[tok], 'EXPLICIT_SOURCE', `osm:healthcare:speciality=${tok}`);
      }
    }
  }

  for (const p of SPECIALTY_NAME_EVIDENCE_PATTERNS) {
    if (p.re.test(lower)) addSpec(p.specialty, 'INFERRED_CANDIDATE', p.tag);
  }

  const diagnosticServices: MultiLabelEvidenceItem[] = DIAGNOSTIC_SERVICE_PATTERNS
    .filter((p) => p.re.test(lower))
    .map((p) => ({ name: p.name, provenance: 'INFERRED_CANDIDATE', evidence: p.tag }));

  const treatmentsAndProcedures: MultiLabelEvidenceItem[] = PROCEDURE_TREATMENT_PATTERNS
    .filter((p) => p.re.test(lower))
    .map((p) => ({ name: p.name, provenance: 'INFERRED_CANDIDATE', evidence: p.tag }));

  return {
    primaryFacilityType,
    facilityTypes: Array.from(facilityTypesSet),
    clinicalSpecialties,
    diagnosticServices,
    treatmentsAndProcedures,
  };
}

/**
 * Validates whether a specialty association is compatible with the facility's classification & name.
 * Preserves explicitly verified/confirmed associations AND any mixed-specialty facility with
 * independent name or OSM source-tag evidence (avoids blanket exclusions suppressing e.g. Dental + ENT).
 */
export function isSpecialtyCompatibleWithFacility(
  specialtyName: string,
  facilityType: FacilityClassification,
  hospitalName: string,
  provenance?: string | null,
  rawSourceTags?: Record<string, any> | null
): boolean {
  if (provenance === 'VERIFIED' || provenance === 'ADMIN_VERIFIED' || provenance === 'EXPLICIT_SOURCE') {
    return true;
  }
  const spec = (specialtyName || '').trim();
  const lowerName = (hospitalName || '').toLowerCase();

  // Never show human clinical departments on veterinary/pharmacy facilities
  if (facilityType === 'VETERINARY' || facilityType === 'PHARMACY') {
    return false;
  }

  // Independent name or explicit OSM source tag always overrides blanket specialist exclusions
  // (e.g., "Smile Dental & ENT Clinic" legitimately retains both Dental and ENT).
  if (hasIndependentSpecialtyEvidence(spec, hospitalName, rawSourceTags)) {
    return true;
  }

  // Fix ENT substring contamination ("C*ent*re", "D*ent*al", "Treatm*ent*", etc.)
  if (spec === 'ENT') {
    return ENT_WORD_BOUNDARY_RE.test(lowerName) || facilityType === 'MULTISPECIALITY' || facilityType === 'SUPER_SPECIALITY' || facilityType === 'MEDICAL_COLLEGE';
  }

  // Suppress unconditional legacy General Medicine default on dedicated specialist clinics
  if (spec === 'General Medicine') {
    const dedicatedNonGeneral: FacilityClassification[] = [
      'DENTAL_CLINIC',
      'IVF_FERTILITY',
      'EYE',
      'DIAGNOSTIC',
      'AYUSH',
      'CARDIAC',
      'ORTHOPAEDIC',
    ];
    if (dedicatedNonGeneral.includes(facilityType)) {
      return /\b(general|internal\s+medicine|multi\s*-?\s*specialit\w*|super\s*-?\s*specialit\w*|polyclinic)\b/i.test(lowerName);
    }
  }

  // Specialist facility compatibility checks (only when NO independent evidence exists for other specialty)
  if (facilityType === 'DENTAL_CLINIC') {
    return spec === 'Dental';
  }
  if (facilityType === 'IVF_FERTILITY') {
    return (
      spec === 'Fertility & Reproductive Medicine' ||
      spec === 'Gynecology' ||
      spec === 'Fertility' ||
      spec === 'Obstetrics & Gynecology' ||
      spec === 'Reproductive Medicine'
    );
  }
  if (facilityType === 'EYE') {
    return spec === 'Eye Care' || spec === 'Ophthalmology';
  }
  if (facilityType === 'DIAGNOSTIC') {
    return spec === 'Diagnostic' || spec === 'Pathology' || spec === 'Radiology';
  }
  if (facilityType === 'AYUSH') {
    return spec === 'AYUSH' || spec === 'Ayurveda' || spec === 'Homeopathy';
  }

  return true;
}

/**
 * Infers missing clearly evidenced specialties from facility name & explicit OSM healthcare:speciality tags.
 * Supports dedicated Fertility & Reproductive Medicine discovery alongside Gynecology.
 * Never fabricates unrelated departments or treats missing keywords as proof of absence.
 */
export function inferEvidenceSupportedMissingSpecialties(
  hospitalName: string,
  facilityType: FacilityClassification,
  existingSpecialtyNames: string[],
  rawSourceTags?: Record<string, any> | null
): Array<{ specialty: string; provenance: SpecialtyProvenance; evidence: string }> {
  const existing = new Set(existingSpecialtyNames.map((s) => s.toLowerCase()));
  const suggestions: Array<{ specialty: string; provenance: SpecialtyProvenance; evidence: string }> = [];
  const add = (specialty: string, provenance: SpecialtyProvenance, evidence: string) => {
    if (!existing.has(specialty.toLowerCase())) {
      existing.add(specialty.toLowerCase());
      suggestions.push({ specialty, provenance, evidence });
    }
  };

  // Explicit OSM healthcare:speciality tags first
  const osmSpecRaw = String(rawSourceTags?.['healthcare:speciality'] || '');
  if (osmSpecRaw) {
    const tokens = osmSpecRaw.split(';').map((t) => t.trim().toLowerCase()).filter(Boolean);
    for (const tok of tokens) {
      if (OSM_SPECIALITY_TO_PULSE[tok]) {
        add(OSM_SPECIALITY_TO_PULSE[tok], 'EXPLICIT_SOURCE', `osm:healthcare:speciality=${tok}`);
      }
      if (tok === 'fertility' || tok === 'reproductive_medicine') {
        add('Gynecology', 'EXPLICIT_SOURCE', `osm:healthcare:speciality=${tok}`);
      }
    }
  }

  // Name-evidenced facility type recovery (dedicated Fertility & Reproductive Medicine + Gynecology)
  if (facilityType === 'IVF_FERTILITY') {
    add('Fertility & Reproductive Medicine', 'INFERRED_CANDIDATE', 'facility_type:IVF_FERTILITY');
    add('Gynecology', 'INFERRED_CANDIDATE', 'facility_type:IVF_FERTILITY');
  } else if (facilityType === 'DENTAL_CLINIC') {
    add('Dental', 'INFERRED_CANDIDATE', 'facility_type:DENTAL_CLINIC');
  } else if (facilityType === 'EYE') {
    add('Eye Care', 'INFERRED_CANDIDATE', 'facility_type:EYE');
  } else if (facilityType === 'CARDIAC') {
    add('Cardiology', 'INFERRED_CANDIDATE', 'facility_type:CARDIAC');
  } else if (facilityType === 'ORTHOPAEDIC') {
    add('Orthopedics', 'INFERRED_CANDIDATE', 'facility_type:ORTHOPAEDIC');
  } else if (facilityType === 'MATERNITY') {
    add('Gynecology', 'INFERRED_CANDIDATE', 'facility_type:MATERNITY');
  }

  // Multi-label recovery for mixed-specialty names (e.g. "City Dental & ENT Clinic")
  const lowerName = (hospitalName || '').toLowerCase();
  for (const p of SPECIALTY_NAME_EVIDENCE_PATTERNS) {
    if (p.re.test(lowerName)) {
      add(p.specialty, 'INFERRED_CANDIDATE', p.tag);
    }
  }

  return suggestions;
}

/**
 * Multi-signal check for non-facility GIS boundary/artifact records.
 * Preserves legitimate OSM multipolygons, clinics, and hospitals missing phone/website/externalId.
 */
export function isConfirmedGisArtifact(hospital: {
  name?: string | null;
  address?: string | null;
  phone?: string | null;
  website?: string | null;
  externalId?: string | null;
}): boolean {
  const name = (hospital.name || '').trim();
  if (!name) return true;

  const matchesArtifactName = GIS_ARTIFACT_NAME_PATTERNS.some((re) => re.test(name));
  if (!matchesArtifactName) return false;

  const hasHospitalWord = /\b(hospital|clinic|medical|nursing|health|dispensary|centre|center|institute)\b/i.test(name);
  const hasContactIdentity = Boolean((hospital.phone || '').trim() || (hospital.website || '').trim());

  // If it matches an explicit boundary/parking/gate name AND lacks healthcare naming & contact identity, quarantine it.
  if (!hasHospitalWord && !hasContactIdentity) {
    return true;
  }
  // Exact "SITE BOUNDARY" or "HOSPITAL BOUNDARY" is always a GIS polygon artifact.
  if (/^(site|hospital|campus)\s+boundary$/i.test(name)) {
    return true;
  }
  return false;
}

export function isGenericPlaceholderAddress(address?: string | null): boolean {
  const trimmed = (address || '').trim();
  if (!trimmed) return true;
  return GENERIC_ADDRESS_PATTERNS.some((re) => re.test(trimmed));
}

export function deriveRatingIntegrity(
  reviewCount: number,
  reviewAvg?: number | null
): {
  rating: number;
  reviewCount: number;
  ratingSource: RatingSource;
  ratingVerified: boolean;
} {
  if (reviewCount > 0 && typeof reviewAvg === 'number' && Number.isFinite(reviewAvg) && reviewAvg > 0) {
    return {
      rating: Number(reviewAvg.toFixed(1)),
      reviewCount,
      ratingSource: 'PULSE_REVIEWS',
      ratingVerified: true,
    };
  }
  return {
    rating: 0,
    reviewCount: 0,
    ratingSource: 'UNRATED',
    ratingVerified: false,
  };
}

export function deriveEmergencyAndHoursIntegrity(hospital: {
  emergencyAvailable?: boolean | null;
  emergencyVerified?: boolean | null;
  emergencyVerifiedAt?: Date | string | null;
  workingHours?: string | null;
  externalId?: string | null;
  dataSource?: string | null;
  rawSourceTags?: Record<string, any> | null;
}): {
  emergencyAvailable: boolean;
  emergencyStatus: EmergencyStatus;
  emergencyVerified: boolean;
  workingHours: string | null;
  hoursVerified: boolean;
} {
  const rawHours = (hospital.workingHours || '').trim();
  const isGeneric24x7Default = /^open\s*24\s*hours$/i.test(rawHours);
  const isContactPlaceholder = /^contact facility/i.test(rawHours);
  const hoursVerified = Boolean(rawHours && !isGeneric24x7Default && !isContactPlaceholder);
  const workingHours = hoursVerified ? rawHours : null;

  const osmEmergency = String(hospital.rawSourceTags?.emergency || '').toLowerCase();
  if (osmEmergency === 'no') {
    return {
      emergencyAvailable: false,
      emergencyStatus: 'NONE',
      emergencyVerified: false,
      workingHours,
      hoursVerified,
    };
  }

  const verifiedAtMs = hospital.emergencyVerifiedAt ? new Date(hospital.emergencyVerifiedAt).getTime() : NaN;
  const maxAgeMs = EMERGENCY_FRESHNESS_DAYS * 24 * 60 * 60 * 1000;
  const isFreshVerification =
    Boolean(hospital.emergencyVerified) &&
    Number.isFinite(verifiedAtMs) &&
    Date.now() - verifiedAtMs <= maxAgeMs;

  if (isFreshVerification) {
    return {
      emergencyAvailable: true,
      emergencyStatus: hoursVerified || /^24\/7$/i.test(String(hospital.rawSourceTags?.opening_hours || ''))
        ? 'VERIFIED_24X7'
        : 'VERIFIED_HOURS_UNKNOWN',
      emergencyVerified: true,
      workingHours,
      hoursVerified,
    };
  }

  if (osmEmergency === 'yes') {
    return {
      emergencyAvailable: true,
      emergencyStatus: 'SOURCE_REPORTED',
      emergencyVerified: false,
      workingHours,
      hoursVerified,
    };
  }

  if (hospital.emergencyAvailable) {
    return {
      emergencyAvailable: true,
      emergencyStatus: 'LEGACY_UNVERIFIED',
      emergencyVerified: false,
      workingHours,
      hoursVerified,
    };
  }

  return {
    emergencyAvailable: false,
    emergencyStatus: 'UNKNOWN',
    emergencyVerified: false,
    workingHours,
    hoursVerified,
  };
}

export function deriveSpecialtyCostAndSchedule(spec: {
  averageCost?: number | null;
  costVerified?: boolean | null;
  opdTimings?: string | null;
  hospitalName?: string;
  classification?: FacilityClassification;
}): {
  averageCost: number | null;
  costVerified: boolean;
  opdTimings: string | null;
  scheduleVerified: boolean;
  provenance: SpecialtyProvenance;
} {
  // Placeholder ₹10 rows (100% of legacy non-zero rows in production) must never surface as real fees
  const isVerifiedCost = Boolean(spec.costVerified);
  const rawCost = typeof spec.averageCost === 'number' && spec.averageCost > 0 ? spec.averageCost : null;
  const cost = isVerifiedCost ? rawCost : (rawCost === 10 ? null : rawCost);
  const rawOpd = (spec.opdTimings || '').trim();
  const isDefaultOpd = !rawOpd || SEEDED_OPD_DEFAULT_PATTERNS.some((re) => re.test(rawOpd));
  const opdTimings = isDefaultOpd ? null : rawOpd;

  return {
    averageCost: cost,
    costVerified: isVerifiedCost,
    opdTimings,
    scheduleVerified: Boolean(opdTimings),
    provenance: 'LEGACY_UNVERIFIED',
  };
}

export function isValidLatitudeLongitude(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    !(lat === 0 && lng === 0)
  );
}
