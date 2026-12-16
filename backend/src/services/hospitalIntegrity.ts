export type FacilityClassification =
  | 'MULTISPECIALITY'
  | 'SUPER_SPECIALITY'
  | 'GOVERNMENT'
  | 'MEDICAL_COLLEGE'
  | 'CARDIAC'
  | 'ORTHOPAEDIC'
  | 'EYE'
  | 'MATERNITY'
  | 'NURSING_HOME'
  | 'GENERAL_CLINIC'
  | 'DENTAL_CLINIC'
  | 'DIAGNOSTIC'
  | 'OTHER';

export type SpecialtyProvenance =
  | 'VERIFIED'
  | 'EXPLICIT_SOURCE'
  | 'INFERRED_CANDIDATE'
  | 'UNKNOWN';

export type EmergencyStatus =
  | 'CONFIRMED_24X7'
  | 'EMERGENCY_UNKNOWN_HOURS'
  | 'REPORTED_UNVERIFIED'
  | 'UNKNOWN'
  | 'UNAVAILABLE';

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
  options?: { isClinicTag?: boolean; specialtyNames?: string[]; operator?: string }
): FacilityClassification {
  const lower = (name || '').toLowerCase().trim();
  const operatorLower = (options?.operator || '').toLowerCase();
  const combined = `${lower} ${operatorLower}`;

  if (/(diagnostic|pathology|laboratory|\blab\b|imaging|radiology|scan\s+centre|scan\s+center|mri|ct\s+scan)/i.test(lower)) {
    return 'DIAGNOSTIC';
  }
  if (/(dental|dentist|orthodont|oral\s+care)/i.test(lower)) {
    return 'DENTAL_CLINIC';
  }
  if (/(eye\s+hospital|eye\s+care|eye\s+centre|eye\s+center|ophthalm|netralaya|netra|vision\s+centre)/i.test(lower)) {
    return 'EYE';
  }
  if (/(heart|cardiac|cardiology|cardiovascular)/i.test(lower) && !/(multi|super)/i.test(lower)) {
    return 'CARDIAC';
  }
  if (/(ortho|orthopaedic|orthopedic|bone\s*&\s*joint|spine)/i.test(lower) && !/(multi|super)/i.test(lower)) {
    return 'ORTHOPAEDIC';
  }
  if (/(maternity|women|gynae|gyne|obstetric|motherhood|cradle|child\s*&\s*maternity)/i.test(lower)) {
    return 'MATERNITY';
  }
  if (/(medical\s+college|institute\s+of\s+medical|aiims|pgimer|jipmer)/i.test(combined)) {
    return 'MEDICAL_COLLEGE';
  }
  if (/(government\s+hospital|govt\.?\s+hospital|district\s+hospital|civil\s+hospital|municipal\s+hospital|phc|chc|esi\s+hospital|sadar\s+hospital)/i.test(combined)) {
    return 'GOVERNMENT';
  }
  if (/(nursing\s+home|maternity\s+home)/i.test(lower)) {
    return 'NURSING_HOME';
  }
  if (/(super\s*-?\s*specialit|superspecialit)/i.test(lower)) {
    return 'SUPER_SPECIALITY';
  }
  if (/(multi\s*-?\s*specialit|multispecialit|general\s+hospital|hospital\s*&\s*research)/i.test(lower)) {
    return 'MULTISPECIALITY';
  }

  const isClinicOrDispensary =
    Boolean(options?.isClinicTag) ||
    /(clinic|polyclinic|dispensary|health\s+centre|health\s+center)/i.test(lower);

  if (isClinicOrDispensary && !/hospital/i.test(lower)) {
    return 'GENERAL_CLINIC';
  }

  const hasMajorBrand = MAJOR_MULTISPECIALITY_BRANDS.some((b) => lower.includes(b));
  const hasSpecialistExclusion = SPECIALIST_EXCLUSIONS.some((ex) => lower.includes(ex));

  if (hasMajorBrand && !hasSpecialistExclusion) {
    return 'MULTISPECIALITY';
  }

  if (options?.specialtyNames && options.specialtyNames.length >= 4) {
    return 'MULTISPECIALITY';
  }

  if (isClinicOrDispensary) {
    return 'GENERAL_CLINIC';
  }

  return 'OTHER';
}

/**
 * Determines whether a facility is eligible for broad multispeciality candidate inference.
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
  const hasMajorBrand = MAJOR_MULTISPECIALITY_BRANDS.some((b) => lower.includes(b));
  const hasSpecialistExclusion = SPECIALIST_EXCLUSIONS.some((ex) => lower.includes(ex));
  return hasMajorBrand && !hasSpecialistExclusion;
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
  workingHours?: string | null;
  externalId?: string | null;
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
  const hasExplicitExternalProvenance = Boolean(hospital.externalId);

  const hoursVerified = Boolean(rawHours && !isGeneric24x7Default && !isContactPlaceholder);
  const workingHours = hoursVerified ? rawHours : null;

  if (!hospital.emergencyAvailable) {
    return {
      emergencyAvailable: false,
      emergencyStatus: 'UNKNOWN',
      emergencyVerified: false,
      workingHours,
      hoursVerified,
    };
  }

  if (hasExplicitExternalProvenance && hoursVerified) {
    return {
      emergencyAvailable: true,
      emergencyStatus: 'CONFIRMED_24X7',
      emergencyVerified: true,
      workingHours,
      hoursVerified,
    };
  }

  return {
    emergencyAvailable: true,
    emergencyStatus: 'REPORTED_UNVERIFIED',
    emergencyVerified: false,
    workingHours,
    hoursVerified,
  };
}

export function deriveSpecialtyCostAndSchedule(spec: {
  averageCost?: number | null;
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
  const cost = typeof spec.averageCost === 'number' && spec.averageCost > 0 ? spec.averageCost : null;
  const rawOpd = (spec.opdTimings || '').trim();
  const isDefaultOpd = !rawOpd || SEEDED_OPD_DEFAULT_PATTERNS.some((re) => re.test(rawOpd));
  const opdTimings = isDefaultOpd ? null : rawOpd;

  return {
    averageCost: cost,
    costVerified: false, // Legacy DB rows lack verified fee provenance; preserved honestly without claiming verified
    opdTimings,
    scheduleVerified: Boolean(opdTimings),
    provenance: 'INFERRED_CANDIDATE',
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
