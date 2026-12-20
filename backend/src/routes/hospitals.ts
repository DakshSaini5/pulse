import { Router, Request, Response } from 'express';
import { prisma } from '../db';
import { scoreHospital, calculateDistance, RecommendationContextMode } from '../services/recommendation';
import {
  classifyHospital,
  deriveEmergencyAndHoursIntegrity,
  deriveRatingIntegrity,
  deriveSpecialtyCostAndSchedule,
  ENT_WORD_BOUNDARY_RE,
  isConfirmedGisArtifact,
  isGenericPlaceholderAddress,
  isHumanHealthcareFacility,
  isSpecialtyCompatibleWithFacility,
  isValidLatitudeLongitude,
} from '../services/hospitalIntegrity';
import { authenticateToken, optionalAuthenticateToken, AuthenticatedRequest } from '../middleware/auth';
import { generalLimiter } from '../middleware/rateLimiter';
import { hospitalService } from '../services/HospitalService';
import { findMappedSpecialty, findMatchingTests } from '../utils/intentMapper';
import { classifyFacilityV23, interpretHealthcareQuery, QueryInterpretation } from '../services/v2_3Classifier';
import { z } from 'zod';
import https from 'https';

const router = Router();

// Release C feature gate: global flag OR server-authorized test cohort allowlist (never client headers/query params!)
function isV2ClassificationEnabledForRequest(req?: AuthenticatedRequest): boolean {
  if (process.env.ENABLE_V2_CLASSIFICATION === 'true') {
    return true;
  }
  const user = req?.user;
  if (!user) return false;
  const emailList = (process.env.V2_CLASSIFICATION_TEST_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (user.email && emailList.includes(user.email.trim().toLowerCase())) {
    return true;
  }
  const idList = (process.env.V2_CLASSIFICATION_TEST_USER_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (user.id && idList.includes(user.id)) {
    return true;
  }
  return false;
}

function getAllowedClaimStatuses(): string[] {
  // Never serve STAGING claims in production!
  if (process.env.NODE_ENV !== 'production' && process.env.ALLOW_STAGING_CLAIMS === 'true') {
    return ['ACTIVE', 'STAGING'];
  }
  return ['ACTIVE'];
}

function buildV23Classification(h: any) {
  const tags: Record<string, string | undefined> = {};
  if (h.tags && typeof h.tags === 'object') {
    Object.assign(tags, h.tags);
  }
  if (!tags.emergency && h.emergencyStatus === 'SOURCE_REPORTED') {
    tags.emergency = 'yes';
  } else if (!tags.emergency && h.emergencyStatus === 'NONE') {
    tags.emergency = 'no';
  }
  const base = classifyFacilityV23({
    name: h.name || '',
    tags,
    emergencyVerified: Boolean(h.emergencyVerified),
    emergencyHoursVerified: Boolean(h.hoursVerified),
    emergencyVerificationCurrent: h.emergencyStatus === 'VERIFIED_24X7',
    emergencyStatus: h.emergencyStatus || null,
  });

  // Merge accepted persistent HospitalFieldEvidence claims (never let REJECTED/UNKNOWN enter!)
  const feRows: any[] = Array.isArray(h.fieldEvidence) ? h.fieldEvidence : [];
  if (feRows.length === 0) return base;

  const specSet = new Set(base.specialties);
  const diagSet = new Set(base.diagnostics);
  const procSet = new Set(base.procedures);
  const mergedClaims = [...base.claims];
  let anyVerifiedClaim = false;
  let anySourceReportedClaim = false;

  const allowedStatuses = new Set(getAllowedClaimStatuses());
  for (const row of feRows) {
    if (!row || typeof row.fieldName !== 'string' || !row.fieldName.startsWith('claim:')) continue;
    if (!allowedStatuses.has(row.status)) continue;
    if (row.trustLevel !== 'SOURCE_REPORTED' && row.trustLevel !== 'VERIFIED') continue;

    const parts = row.fieldName.split(':');
    const dim = parts[1];
    const value = parts.slice(2).join(':').trim();
    if (!value) continue;

    // Strictly validate supporting evidence payload (never accept malformed or missing excerpt/URL!)
    let sourceUrl = '';
    let excerpt = '';
    try {
      const parsed = row.fieldValue ? JSON.parse(row.fieldValue) : null;
      if (!parsed || typeof parsed !== 'object') continue;
      sourceUrl = typeof parsed.sourceUrl === 'string' ? parsed.sourceUrl.trim() : '';
      excerpt = typeof parsed.excerpt === 'string' ? parsed.excerpt.trim() : '';
    } catch {
      continue;
    }
    if (!/^https?:\/\//i.test(sourceUrl) || excerpt.length < 8) {
      continue;
    }

    const claimStatus = row.trustLevel === 'VERIFIED' ? 'VERIFIED' : 'SOURCE_REPORTED';
    if (claimStatus === 'VERIFIED') anyVerifiedClaim = true;
    else anySourceReportedClaim = true;

    if (dim === 'specialty') specSet.add(value);
    else if (dim === 'diagnostic') diagSet.add(value);
    else if (dim === 'procedure') procSet.add(value);

    mergedClaims.push({
      dimension: (dim === 'diagnostic' || dim === 'procedure' || dim === 'specialty' ? dim : 'specialty') as any,
      value,
      status: claimStatus,
      source: sourceUrl || row.source || 'OFFICIAL_WEBSITE',
      ...(excerpt ? { excerpt } : {}),
    } as any);
  }

  const allClaimsVerified = mergedClaims.length > 0 && mergedClaims.every((c) => c.status === 'VERIFIED');
  return {
    ...base,
    specialties: [...specSet],
    diagnostics: [...diagSet],
    procedures: [...procSet],
    claims: mergedClaims,
    evidenceStatus: allClaimsVerified
      ? ('VERIFIED' as const)
      : anyVerifiedClaim
        ? ('PARTIALLY_VERIFIED' as const)
        : anySourceReportedClaim
          ? ('SOURCE_REPORTED' as const)
          : base.evidenceStatus,
  };
}

function buildV23CandidateTerms(qi: QueryInterpretation, rawQuery: string): string[] {
  const terms = new Set<string>();
  const raw = rawQuery.trim();
  if (raw) terms.add(raw);
  for (const ms of qi.medicalSystems) {
    if (ms === 'AYURVEDA') ['ayurved', 'panchakarma', 'vaidya', 'आयुर्वेद'].forEach((t) => terms.add(t));
    if (ms === 'HOMEOPATHY') ['homeo', 'homoeo', 'होम्योपैथ'].forEach((t) => terms.add(t));
    if (ms === 'UNANI') ['unani', 'hakim', 'यूनानी'].forEach((t) => terms.add(t));
    if (ms === 'SIDDHA') terms.add('siddha');
    if (ms === 'DENTAL') ['dental', 'dentist', 'orthodont', 'tooth', 'teeth', 'daant', 'dant', 'smile', 'दंत'].forEach((t) => terms.add(t));
  }
  for (const sp of qi.specialties) {
    if (sp === 'Eye Care') ['eye', 'ophthalm', 'nethralaya', 'netralaya', 'drishti', 'cataract', 'lasik', 'aankh', 'नेत्र', 'आंख'].forEach((t) => terms.add(t));
    if (sp === 'Fertility & Reproductive Medicine') ['ivf', 'fertility', 'infertility', 'test tube', 'reproductive'].forEach((t) => terms.add(t));
    if (sp === 'Gynecology') ['maternity', 'gynae', 'gynec', 'obstet', 'women', 'prasuti', 'प्रसूति', 'महिला'].forEach((t) => terms.add(t));
    if (sp === 'Cardiology') ['cardiac', 'cardio', 'heart', 'hridaya', 'हृदय'].forEach((t) => terms.add(t));
    if (sp === 'Orthopedics') ['ortho', 'bone', 'joint', 'spine', 'fracture', 'haddi'].forEach((t) => terms.add(t));
    if (sp === 'Neurosurgery') ['neurosurg', 'neuro surg'].forEach((t) => terms.add(t));
    if (sp === 'Neuropsychiatry') ['neuropsych', 'neuro psych'].forEach((t) => terms.add(t));
    if (sp === 'Neurology') ['neurolog', 'neuro ', 'brain'].forEach((t) => terms.add(t));
    if (sp === 'ENT') ['ent ', 'ear nose', 'otorhino'].forEach((t) => terms.add(t));
    if (sp === 'Pediatrics') ['pediatric', 'paediatric', 'children', 'child ', 'shishu', 'शिशु', 'बाल'].forEach((t) => terms.add(t));
  }
  for (const dg of qi.diagnostics) {
    if (dg === 'MRI') terms.add('mri');
    if (dg === 'CT Scan') ['ct scan', 'diagnostic', 'imaging'].forEach((t) => terms.add(t));
    if (dg === 'ECG') ['ecg', 'cardiac', 'heart', 'diagnostic'].forEach((t) => terms.add(t));
    if (dg === 'Blood Test / Pathology') ['path', 'blood test', 'diagnostic', 'laboratory', 'पैथोलॉजी'].forEach((t) => terms.add(t));
    if (dg === 'Audiology / Hearing Test') ['hearing', 'audiolog'].forEach((t) => terms.add(t));
  }
  for (const pr of qi.procedures) {
    if (pr === 'Physiotherapy') ['physio', 'rehab'].forEach((t) => terms.add(t));
    if (pr === 'IVF') ['ivf', 'test tube'].forEach((t) => terms.add(t));
    if (pr === 'Cataract Surgery') ['cataract', 'eye', 'nethralaya', 'netralaya'].forEach((t) => terms.add(t));
    if (pr === 'LASIK') ['lasik', 'eye', 'nethralaya'].forEach((t) => terms.add(t));
    if (pr === 'Braces / Orthodontics') ['orthodont', 'braces', 'dental'].forEach((t) => terms.add(t));
    if (pr === 'Root Canal') ['root canal', 'endodont', 'dental'].forEach((t) => terms.add(t));
    if (pr === 'Dental Implants') ['implant', 'dental'].forEach((t) => terms.add(t));
  }
  if (qi.ownership === 'GOVERNMENT') {
    ['government', 'govt', 'district hospital', 'civil hospital', 'sarkari', 'aiims', 'esic', 'cghs', 'pmc-', 'bmc', 'municipal', 'सरकारी', 'जिला अस्पताल'].forEach((t) => terms.add(t));
  }
  for (const ft of qi.facilityTypes) {
    if (ft === 'PHC') ['phc', 'primary health'].forEach((t) => terms.add(t));
    if (ft === 'CHC') ['chc', 'community health'].forEach((t) => terms.add(t));
    if (ft === 'DIAGNOSTIC_LAB') ['diagnostic', 'path', 'lab', 'imaging', 'scan'].forEach((t) => terms.add(t));
  }
  return [...terms];
}

function fetchCityName(lat: number, lng: number): Promise<string> {
  return new Promise((resolve) => {
    const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lng}&localityLanguage=en`;
    
    // 3-second timeout to prevent indefinite hangs if BigDataCloud is down
    const timeoutId = setTimeout(() => {
      console.warn('[geocoding] BigDataCloud request timed out after 3s');
      resolve('');
    }, 3000);

    https.get(url, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        clearTimeout(timeoutId);
        try {
          const json = JSON.parse(data);
          resolve(json.city || json.locality || json.principalSubdivision || '');
        } catch (e) {
          resolve('');
        }
      });
    }).on('error', () => {
      clearTimeout(timeoutId);
      resolve('');
    });
  });
}

// Zod schema for admin hospital creation
const hospitalCreateSchema = z.object({
  name: z.string().min(2, 'Hospital name must be at least 2 characters.').max(200),
  address: z.string().min(5, 'Address must be at least 5 characters.').max(500),
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180),
  phone: z.string().optional(),
  email: z.email('Invalid email format.').optional().or(z.literal('')),
  website: z.url('Invalid website URL.').optional().or(z.literal('')),
  workingHours: z.string().optional(),
  emergencyAvailable: z.coerce.boolean().optional(),
  rating: z.coerce.number().min(0).max(5).optional(),
});

async function fetchReviewAggregates(hospitalIds: string[]): Promise<Map<string, { count: number; avg: number | null }>> {
  const map = new Map<string, { count: number; avg: number | null }>();
  if (!hospitalIds.length) return map;
  try {
    const groupByFn = (prisma as any)?.hospitalReview?.groupBy;
    if (typeof groupByFn !== 'function') return map;
    const rows = await groupByFn.call((prisma as any).hospitalReview, {
      by: ['hospitalId'],
      where: { hospitalId: { in: hospitalIds } },
      _count: { id: true },
      _avg: { rating: true },
    });
    if (Array.isArray(rows)) {
      for (const r of rows) {
        map.set(r.hospitalId, {
          count: Number(r._count?.id || 0),
          avg: typeof r._avg?.rating === 'number' ? r._avg.rating : null,
        });
      }
    }
  } catch {
    // Safe fallback if review aggregate query is unavailable in mocked unit tests
  }
  return map;
}

function enrichHospitalRecord(
  hosp: any,
  reviewAggMap: Map<string, { count: number; avg: number | null }>
) {
  const agg = reviewAggMap.get(hosp.id) || { count: 0, avg: null };
  const ratingInfo = deriveRatingIntegrity(agg.count, agg.avg);
  const emergencyInfo = deriveEmergencyAndHoursIntegrity({
    emergencyAvailable: hosp.emergencyAvailable,
    emergencyVerified: hosp.emergencyVerified,
    emergencyVerifiedAt: hosp.emergencyVerifiedAt,
    workingHours: hosp.workingHours,
    externalId: hosp.externalId,
    dataSource: hosp.dataSource,
    rawSourceTags: hosp.rawSourceTags,
  });
  const v2Enabled = isV2ClassificationEnabledForRequest();
  // Classify purely from facility name/metadata — never circularly from contaminated DB specialty counts
  const facilityType = v2Enabled ? classifyHospital(hosp.name) : null;

  const normalizedSpecialties = Array.isArray(hosp.specialties)
    ? hosp.specialties
        .filter((s: any) => {
          if (!v2Enabled || !facilityType) return true;
          const specName = s?.specialty?.name || '';
          return isSpecialtyCompatibleWithFacility(specName, facilityType, hosp.name, s.provenance, hosp.rawSourceTags);
        })
        .map((s: any) => {
          const specMeta = deriveSpecialtyCostAndSchedule({
            averageCost: s.averageCost,
            costVerified: s.costVerified,
            opdTimings: s.opdTimings,
            hospitalName: hosp.name,
            classification: facilityType || undefined,
          });
          return {
            ...s,
            averageCost: specMeta.averageCost ?? 0,
            costVerified: specMeta.costVerified,
            opdTimings: s.scheduleVerified && s.opdTimings ? s.opdTimings : (specMeta.opdTimings ?? ''),
            scheduleVerified: Boolean(s.scheduleVerified) || specMeta.scheduleVerified,
            provenance: s.provenance || specMeta.provenance,
          };
        })
    : [];

  return {
    ...hosp,
    facilityType,
    dataSource: hosp.dataSource || null,
    rating: ratingInfo.rating,
    reviewCount: ratingInfo.reviewCount,
    ratingSource: ratingInfo.ratingSource,
    ratingVerified: ratingInfo.ratingVerified,
    emergencyAvailable: emergencyInfo.emergencyAvailable,
    emergencyStatus: emergencyInfo.emergencyStatus,
    emergencyVerified: emergencyInfo.emergencyVerified,
    workingHours: emergencyInfo.workingHours,
    hoursVerified: emergencyInfo.hoursVerified,
    addressIsGeneric: isGenericPlaceholderAddress(hosp.address),
    specialties: normalizedSpecialties,
  };
}

// GET /api/hospitals (Public - search hospitals with pagination)
router.get('/', generalLimiter, optionalAuthenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { query, specialty, maxDistance, lat, lng, city, page: pageStr, limit: limitStr, emergency, confirmedEmergency, sort } = req.query;

  // BUG-04 FIX: Require lat/lng — do not silently default to Delhi for any user
  if (!lat || !lng) {
    return res.status(400).json({ message: 'Location coordinates (lat, lng) are required to search hospitals.' });
  }

  const userLat = parseFloat(lat as string);
  const userLng = parseFloat(lng as string);

  if (!isValidLatitudeLongitude(userLat, userLng)) {
    return res.status(400).json({ message: 'Invalid location coordinates provided.' });
  }

  const rawRadius = maxDistance ? parseFloat(maxDistance as string) : 15;
  const radius = Number.isFinite(rawRadius) ? Math.min(100, Math.max(1, rawRadius)) : 15; // bounded 1..100km
  const page = Math.max(1, parseInt(pageStr as string) || 1);
  // Increased limit from 20/50 to 150/300 so more hospitals appear on the map when radius increases
  const limit = Math.min(300, Math.max(1, parseInt(limitStr as string) || 150));

  try {
    const t0 = Date.now();
    // Search history logging if logged in
    if (req.user && (query || specialty)) {
      await prisma.searchHistory.create({
        data: {
          userId: req.user.id,
          query: (query as string) || (specialty as string) || 'Map Filter',
          category: specialty ? 'SPECIALTY' : 'GENERAL'
        }
      });
    }

    // Calculate bounding box for the search radius to prevent loading all 3,500+ records from DB
    const latDiff = radius / 111;
    const cosLat = Math.cos((userLat * Math.PI) / 180);
    const lngDiff = radius / (111 * (cosLat > 0.1 ? cosLat : 0.1));

    const andConditions: any[] = [
      { isExcludedFromSearch: false },
      {
        latitude: {
          gte: userLat - latDiff,
          lte: userLat + latDiff,
        }
      },
      {
        longitude: {
          gte: userLng - lngDiff,
          lte: userLng + lngDiff,
        }
      }
    ];

    const targetSpecialty = specialty ? (findMappedSpecialty(specialty as string) || specialty as string) : null;
    const querySpecialty = query ? findMappedSpecialty(query as string) : null;
    const isTestOrSymptomQuery = !!query && (findMatchingTests(query as string).length > 0 || !!querySpecialty);
    const v23Enabled = isV2ClassificationEnabledForRequest(req);
    const v23QueryIntent = v23Enabled ? interpretHealthcareQuery([query, specialty].filter(Boolean).join(' ')) : null;

    if (v23Enabled && v23QueryIntent && (query || specialty)) {
      // Query-first v2.3 retrieval: expand intent synonyms BEFORE querying the DB so relevant Hinglish/Hindi/typo facilities are NOT dropped!
      const rawTerms = buildV23CandidateTerms(v23QueryIntent, String(query || specialty || ''));
      const orConds: any[] = [];
      for (const t of rawTerms) {
        orConds.push({ name: { contains: t, mode: 'insensitive' } });
      }
      if (query) {
        orConds.push({ address: { contains: String(query), mode: 'insensitive' } });
      }
      for (const sp of v23QueryIntent.specialties) {
        orConds.push({ specialties: { some: { specialty: { name: { equals: sp, mode: 'insensitive' } } } } });
        orConds.push({
          fieldEvidence: {
            some: {
              status: { in: getAllowedClaimStatuses() },
              trustLevel: { in: ['SOURCE_REPORTED', 'VERIFIED'] },
              fieldName: { equals: `claim:specialty:${sp}`, mode: 'insensitive' },
            },
          },
        });
      }
      for (const dg of v23QueryIntent.diagnostics) {
        orConds.push({
          fieldEvidence: {
            some: {
              status: { in: getAllowedClaimStatuses() },
              trustLevel: { in: ['SOURCE_REPORTED', 'VERIFIED'] },
              fieldName: { equals: `claim:diagnostic:${dg}`, mode: 'insensitive' },
            },
          },
        });
      }
      for (const pr of v23QueryIntent.procedures) {
        orConds.push({
          fieldEvidence: {
            some: {
              status: { in: getAllowedClaimStatuses() },
              trustLevel: { in: ['SOURCE_REPORTED', 'VERIFIED'] },
              fieldName: { equals: `claim:procedure:${pr}`, mode: 'insensitive' },
            },
          },
        });
      }
      if (orConds.length > 0) {
        andConditions.push({ OR: orConds });
      }
    } else if (targetSpecialty) {
      const specialtyKeywords: { [key: string]: string[] } = {
        'Cardiology': ['cardio', 'heart', 'cardiac', 'ecg'],
        'Orthopedics': ['ortho', 'bone', 'joint', 'spine', 'fracture'],
        'Pediatrics': ['child', 'pediatric', 'paedia', 'pedia', 'baby', 'infant'],
        'Gynecology': ['women', 'maternity', 'gynae', 'gyneco', 'obstet', 'mother'],
        'Eye Care': ['eye', 'vision', 'ophthal', 'drishti', 'netra', 'cataract', 'optician'],
        'Dental': ['dental', 'dentist', 'tooth', 'teeth', 'smile', 'oral'],
        'Neurology': ['neuro', 'brain'],
        'Dermatology': ['skin', 'derma'],
        // Omit short substring 'ent'/'ear' from raw SQL contains (causes cENTre/dENTal/hEARt false positives);
        // matched with strict word-boundary ENT_WORD_BOUNDARY_RE post-fetch instead.
        'ENT': ['otolaryng', 'nose', 'throat'],
      };

      const kws = specialtyKeywords[targetSpecialty] || [];
      const specConditions: any[] = [
        {
          specialties: {
            some: {
              specialty: {
                name: { equals: targetSpecialty, mode: 'insensitive' }
              }
            }
          }
        }
      ];

      for (const kw of kws) {
        specConditions.push({
          name: { contains: kw, mode: 'insensitive' }
        });
      }

      if (targetSpecialty === 'General Medicine' || isTestOrSymptomQuery) {
        const testFacilityKeywords = ['diagnostic', 'lab', 'pathology', 'hospital', 'clinic', 'multispeciality', 'multi specialty', 'healthcare'];
        for (const kw of testFacilityKeywords) {
          specConditions.push({
            name: { contains: kw, mode: 'insensitive' }
          });
        }
      }

      andConditions.push({ OR: specConditions });

      // Only filter by hospital brand name if query is NOT a medical test or symptom
      if (query && !isTestOrSymptomQuery) {
        andConditions.push({
          OR: [
            { name: { contains: query as string, mode: 'insensitive' } },
            { address: { contains: query as string, mode: 'insensitive' } }
          ]
        });
      }
    } else if (query) {
      if (querySpecialty) {
        const queryConditions: any[] = [
          { name: { contains: query as string, mode: 'insensitive' } },
          { address: { contains: query as string, mode: 'insensitive' } },
          {
            specialties: {
              some: {
                specialty: {
                  name: { equals: querySpecialty, mode: 'insensitive' }
                }
              }
            }
          }
        ];

        // If the query is mapped to General Medicine or diagnostic tests, also match diagnostic centers, labs & general medical facilities
        if (querySpecialty === 'General Medicine') {
          const testFacilityKeywords = ['diagnostic', 'lab', 'pathology', 'hospital', 'clinic', 'multispeciality', 'multi specialty', 'healthcare'];
          for (const kw of testFacilityKeywords) {
            queryConditions.push({
              name: { contains: kw, mode: 'insensitive' }
            });
          }
        }

        andConditions.push({ OR: queryConditions });
      } else {
        andConditions.push({
          OR: [
            { name: { contains: query as string, mode: 'insensitive' } },
            { address: { contains: query as string, mode: 'insensitive' } }
          ]
        });
      }
    }

    const whereClause = { AND: andConditions };

    // Load hospitals with slim field projection (omits heavy specialty.description)
    const dbStart = Date.now();
    let hospitalsList = await prisma.hospital.findMany({
      where: whereClause,
      select: {
        id: true,
        name: true,
        address: true,
        latitude: true,
        longitude: true,
        rating: true,
        reviewCount: true,
        phone: true,
        email: true,
        website: true,
        workingHours: true,
        emergencyAvailable: true,
        emergencyVerified: true,
        hoursVerified: true,
        dataSource: true,
        externalId: true,
        photoUrl: true,
        recommendationScore: true,
        specialties: {
          select: {
            departments: true,
            averageCost: true,
            opdTimings: true,
            provenance: true,
            costVerified: true,
            scheduleVerified: true,
            specialty: {
              select: {
                id: true,
                name: true,
                category: true,
              },
            },
          },
        },
        ...(v23Enabled
          ? {
              fieldEvidence: {
                where: {
                  status: { in: getAllowedClaimStatuses() },
                  trustLevel: { in: ['SOURCE_REPORTED', 'VERIFIED'] },
                  fieldName: { startsWith: 'claim:' },
                },
                select: {
                  fieldName: true,
                  fieldValue: true,
                  source: true,
                  trustLevel: true,
                  status: true,
                  observedAt: true,
                },
              },
            }
          : {}),
      },
    });
    const dbDur = Date.now() - dbStart;

    // Non-destructive GIS artifact filter (preserves clinics missing phone/externalId and OSM multipolygons)
    const validHospitals = hospitalsList.filter((h: any) => !isConfirmedGisArtifact(h));
    // Transactionally maintained Hospital.reviewCount avoids an extra DB round-trip when all results have 0 reviews
    const idsWithReviews = validHospitals.filter((h: any) => Number(h.reviewCount || 0) > 0).map((h: any) => h.id);
    const reviewAggMap = idsWithReviews.length > 0 ? await fetchReviewAggregates(idsWithReviews) : new Map<string, { count: number; avg: number | null }>();

    // Score and filter by distance radius
    const scoreStart = Date.now();
    const activeSpecialty = targetSpecialty || querySpecialty || 'General Medicine';
    const isEmergencyFilter = emergency === 'true' || confirmedEmergency === 'true';
    const sortMode = typeof sort === 'string' ? sort : 'recommended';
    const mode: RecommendationContextMode = isEmergencyFilter
      ? 'emergency'
      : sortMode === 'rating'
        ? 'rating'
        : targetSpecialty || querySpecialty
          ? 'specialty'
          : 'nearby';

    let scored = validHospitals
      .map((rawHosp: any) => {
        const enriched = enrichHospitalRecord(rawHosp, reviewAggMap);
        if (isV2ClassificationEnabledForRequest(req) && enriched.facilityType && !isHumanHealthcareFacility(enriched.facilityType)) {
          return null;
        }
        // Strict word-boundary guard for ENT specialty search
        if (targetSpecialty === 'ENT') {
          const hasValidEntSpec = enriched.specialties.some((s: any) => s?.specialty?.name === 'ENT');
          // Skip legacy ENT rejection when v2.3 is enabled so evidence-backed ENT claims survive!
          if (!v23Enabled && !hasValidEntSpec && !ENT_WORD_BOUNDARY_RE.test(enriched.name || '')) {
            return null;
          }
        }
        const { score, distance, explanation } = scoreHospital(
          enriched,
          activeSpecialty,
          userLat,
          userLng,
          {
            mode,
            reviewCount: enriched.reviewCount,
            verifiedRating: enriched.rating,
            emergencyVerified: enriched.emergencyVerified,
          }
        );

        return {
          ...enriched,
          distance,
          recommendationScore: score,
          explanation,
        };
      })
      .filter((h: any): h is NonNullable<typeof h> => h !== null && typeof h.distance === 'number' && h.distance <= radius);

    if (confirmedEmergency === 'true') {
      scored = scored.filter((h: any) => h.emergencyStatus === 'VERIFIED_24X7');
    } else if (emergency === 'true') {
      scored = scored.filter((h: any) => h.emergencyAvailable === true);
    }

    // Release C v2.3 multi-dimensional taxonomy & multilingual query filter (strictly behind ENABLE_V2_CLASSIFICATION=true)
    if (v23Enabled && v23QueryIntent) {
      const qi = v23QueryIntent;
      const escapedRawQ = query ? String(query).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
      const rawWordBoundaryRe = escapedRawQ ? new RegExp(`\\b${escapedRawQ}\\b`, 'i') : null;
      scored = scored
        .map((h: any) => {
          const v23 = buildV23Classification(h);
          if (v23.excludeFromHumanDiscovery) return null;
          if (qi.medicalSystems.length > 0 && !qi.medicalSystems.some((ms) => v23.medicalSystems.includes(ms))) {
            return null;
          }
          if (qi.ownership === 'GOVERNMENT' && v23.ownership !== 'GOVERNMENT') {
            return null;
          }
          if (qi.facilityTypes.length > 0 && qi.diagnostics.length === 0 && !qi.facilityTypes.some((ft) => v23.facilityType === ft)) {
            return null;
          }
          if (qi.diagnostics.length > 0 && qi.specialties.length === 0 && !qi.diagnostics.some((dg) => v23.diagnostics.includes(dg))) {
            return null;
          }
          if (qi.procedures.length > 0 && !qi.procedures.some((pr) => v23.procedures.includes(pr))) {
            return null;
          }
          if (qi.specialties.length > 0 && !qi.specialties.some((sp) => v23.specialties.includes(sp)) && !(rawWordBoundaryRe && rawWordBoundaryRe.test(h.name || ''))) {
            return null;
          }
          // Evidence-aware 4-tier ranking: VERIFIED (+30) > SOURCE_REPORTED (+20) > NAME_INFERRED proc/diag (+15) > NAME_INFERRED spec (+8)
          const wantedValues = new Set([...qi.specialties, ...qi.diagnostics, ...qi.procedures].map((x) => x.toLowerCase()));
          const hasVerifiedMatch = v23.claims.some(
            (c: any) => c.status === 'VERIFIED' && wantedValues.has(String(c.value || '').toLowerCase())
          );
          const hasSourceReportedMatch = v23.claims.some(
            (c: any) => c.status === 'SOURCE_REPORTED' && wantedValues.has(String(c.value || '').toLowerCase())
          );
          const matchedProcOrDiag =
            qi.procedures.some((pr) => v23.procedures.includes(pr)) ||
            qi.diagnostics.some((dg) => v23.diagnostics.includes(dg));
          const boost = hasVerifiedMatch
            ? 30
            : hasSourceReportedMatch
              ? 20
              : matchedProcOrDiag
                ? 15
                : qi.specialties.some((sp) => v23.specialties.includes(sp))
                  ? 8
                  : 0;
          return {
            ...h,
            recommendationScore: (h.recommendationScore || 0) + boost,
            classificationV23: {
              facilityType: v23.facilityType,
              ownership: v23.ownership,
              medicalSystems: v23.medicalSystems,
              specialties: v23.specialties,
              diagnostics: v23.diagnostics,
              procedures: v23.procedures,
              emergencyCapability: v23.emergencyCapability,
              evidenceStatus: v23.evidenceStatus,
              claims: v23.claims,
              confidence: v23.confidence,
              version: v23.version,
            },
          };
        })
        .filter((h: any): h is NonNullable<typeof h> => h !== null);
    }

    if (sortMode === 'distance') {
      scored.sort((a: any, b: any) => {
        const d = (a.distance ?? Infinity) - (b.distance ?? Infinity);
        if (d !== 0) return d;
        return String(a.id).localeCompare(String(b.id));
      });
    } else if (sortMode === 'rating') {
      scored.sort((a: any, b: any) => {
        if ((b.reviewCount > 0 ? 1 : 0) !== (a.reviewCount > 0 ? 1 : 0)) {
          return (b.reviewCount > 0 ? 1 : 0) - (a.reviewCount > 0 ? 1 : 0);
        }
        if (b.rating !== a.rating) return b.rating - a.rating;
        const d = (a.distance ?? Infinity) - (b.distance ?? Infinity);
        if (d !== 0) return d;
        return String(a.id).localeCompare(String(b.id));
      });
    } else {
      scored.sort((a: any, b: any) => {
        const s = b.recommendationScore - a.recommendationScore;
        if (s !== 0) return s;
        const d = (a.distance ?? Infinity) - (b.distance ?? Infinity);
        if (d !== 0) return d;
        return String(a.id).localeCompare(String(b.id));
      });
    }

    // Apply pagination after scoring and filtering
    const total = scored.length;
    const start = (page - 1) * limit;
    const paginated = scored.slice(start, start + limit);
    const scoreDur = Date.now() - scoreStart;
    const totalDur = Date.now() - t0;
    res.setHeader('Server-Timing', `db;dur=${dbDur}, score;dur=${scoreDur}, total;dur=${totalDur}`);

    return res.json({
      data: paginated,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'Error retrieving hospital records.' });
  }
});

// GET /api/hospitals/saved (Guarded - retrieve bookmarked hospitals)
router.get('/saved', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user!.id;
  const { lat, lng } = req.query;
  const parsedLat = lat !== undefined ? parseFloat(lat as string) : NaN;
  const parsedLng = lng !== undefined ? parseFloat(lng as string) : NaN;
  const hasCoords = Number.isFinite(parsedLat) && Number.isFinite(parsedLng) && parsedLat >= -90 && parsedLat <= 90 && parsedLng >= -180 && parsedLng <= 180;

  try {
    const saved = await prisma.savedHospital.findMany({
      where: { userId },
      include: {
        hospital: {
          include: {
            specialties: {
              include: {
                specialty: true
              }
            },
            ...(isV2ClassificationEnabledForRequest(req)
              ? {
                  fieldEvidence: {
                    where: {
                      status: { in: getAllowedClaimStatuses() },
                      trustLevel: { in: ['SOURCE_REPORTED', 'VERIFIED'] },
                      fieldName: { startsWith: 'claim:' },
                    },
                    select: {
                      fieldName: true,
                      fieldValue: true,
                      source: true,
                      trustLevel: true,
                      status: true,
                      observedAt: true,
                    },
                  },
                }
              : {}),
          }
        }
      }
    });

    const savedIdsWithReviews = saved.filter(s => Number(s.hospital.reviewCount || 0) > 0).map(s => s.hospital.id);
    const savedReviewAggMap = savedIdsWithReviews.length > 0 ? await fetchReviewAggregates(savedIdsWithReviews) : new Map<string, { count: number; avg: number | null }>();
    const result = saved.map(s => {
      const enriched = enrichHospitalRecord(s.hospital, savedReviewAggMap);
      const { score, distance, explanation } = scoreHospital(
        enriched,
        'General Medicine',
        hasCoords ? parsedLat : null,
        hasCoords ? parsedLng : null,
        {
          mode: 'nearby',
          reviewCount: enriched.reviewCount,
          verifiedRating: enriched.rating,
          emergencyVerified: enriched.emergencyVerified,
        }
      );
      return {
        ...enriched,
        distance: hasCoords ? distance : null,
        recommendationScore: score,
        explanation,
        ...(isV2ClassificationEnabledForRequest(req) ? { classificationV23: buildV23Classification(enriched) } : {}),
      };
    });

    return res.json(result);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'Error loading saved care lists.' });
  }
});

// GET /api/hospitals/compare (Public - side-by-side matrices)
router.get('/compare', optionalAuthenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { ids, lat, lng } = req.query;
  if (!ids) {
    return res.status(400).json({ message: 'Please provide comma-separated hospital ids.' });
  }

  const idsArray = (ids as string).split(',');
  const parsedLat = lat !== undefined ? parseFloat(lat as string) : NaN;
  const parsedLng = lng !== undefined ? parseFloat(lng as string) : NaN;
  const hasCoords = Number.isFinite(parsedLat) && Number.isFinite(parsedLng) && parsedLat >= -90 && parsedLat <= 90 && parsedLng >= -180 && parsedLng <= 180;

  try {
    const hospitals = await prisma.hospital.findMany({
      where: { id: { in: idsArray }, isExcludedFromSearch: false },
      include: {
        specialties: {
          include: {
            specialty: true,
          },
        },
        ...(isV2ClassificationEnabledForRequest(req)
          ? {
              fieldEvidence: {
                where: {
                  status: { in: getAllowedClaimStatuses() },
                  trustLevel: { in: ['SOURCE_REPORTED', 'VERIFIED'] },
                  fieldName: { startsWith: 'claim:' },
                },
                select: {
                  fieldName: true,
                  fieldValue: true,
                  source: true,
                  trustLevel: true,
                  status: true,
                  observedAt: true,
                },
              },
            }
          : {}),
      },
    });

    const compareIdsWithReviews = hospitals.filter(h => Number(h.reviewCount || 0) > 0).map(h => h.id);
    const compareReviewAggMap = compareIdsWithReviews.length > 0 ? await fetchReviewAggregates(compareIdsWithReviews) : new Map<string, { count: number; avg: number | null }>();
    const scored = hospitals.map(hosp => {
      const enriched = enrichHospitalRecord(hosp, compareReviewAggMap);
      const { score, distance, explanation } = scoreHospital(
        enriched,
        'General Medicine',
        hasCoords ? parsedLat : null,
        hasCoords ? parsedLng : null,
        {
          mode: 'comparison',
          reviewCount: enriched.reviewCount,
          verifiedRating: enriched.rating,
          emergencyVerified: enriched.emergencyVerified,
        }
      );
      return {
        ...enriched,
        distance: hasCoords ? distance : null,
        recommendationScore: score,
        explanation,
        ...(isV2ClassificationEnabledForRequest(req) ? { classificationV23: buildV23Classification(enriched) } : {}),
      };
    });

    return res.json(scored);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'Error loading comparison datasets.' });
  }
});

// GET /api/hospitals/autocomplete (Public - real-time matching dropdown results, city-scoped)
router.get('/autocomplete', optionalAuthenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { q, lat, lng, city } = req.query;
  if (!q || typeof q !== 'string' || q.trim().length === 0) {
    return res.json({ hospitals: [], specialties: [] });
  }

  const queryText = q.trim();

  try {
    // BUG-05 FIX: Build a city-scoped where clause for hospitals so autocomplete
    // only returns results from the user's actual city, not the entire DB.
    let hospitalWhereClause: any = {
      isExcludedFromSearch: false,
      name: { contains: queryText, mode: 'insensitive' }
    };

    if (lat && lng) {
      const userLat = parseFloat(lat as string);
      const userLng = parseFloat(lng as string);
      if (!isNaN(userLat) && !isNaN(userLng)) {
        // Use a ~50km bounding box to scope results to the user's metro area
        const boundRadius = 50;
        const latDiff = boundRadius / 111;
        const cosLat = Math.cos((userLat * Math.PI) / 180);
        const lngDiff = boundRadius / (111 * (cosLat > 0.1 ? cosLat : 0.1));
        hospitalWhereClause = {
          AND: [
            { isExcludedFromSearch: false },
            { name: { contains: queryText, mode: 'insensitive' } },
            { latitude: { gte: userLat - latDiff, lte: userLat + latDiff } },
            { longitude: { gte: userLng - lngDiff, lte: userLng + lngDiff } },
          ]
        };
      }
    } else if (city && typeof city === 'string' && city.trim().length > 0) {
      // Fallback: filter by city name in address if no coordinates
      hospitalWhereClause = {
        AND: [
          { isExcludedFromSearch: false },
          { name: { contains: queryText, mode: 'insensitive' } },
          { address: { contains: city.trim(), mode: 'insensitive' } },
        ]
      };
    }

    const acV23Enabled = isV2ClassificationEnabledForRequest(req);
    if (acV23Enabled) {
      const acQi = interpretHealthcareQuery(queryText);
      const acTerms = buildV23CandidateTerms(acQi, queryText);
      const acOr: any[] = acTerms.map((t) => ({ name: { contains: t, mode: 'insensitive' } }));
      for (const sp of acQi.specialties) {
        acOr.push({
          fieldEvidence: {
            some: {
              status: { in: getAllowedClaimStatuses() },
              trustLevel: { in: ['SOURCE_REPORTED', 'VERIFIED'] },
              fieldName: { equals: `claim:specialty:${sp}`, mode: 'insensitive' },
            },
          },
        });
      }
      for (const dg of acQi.diagnostics) {
        acOr.push({
          fieldEvidence: {
            some: {
              status: { in: getAllowedClaimStatuses() },
              trustLevel: { in: ['SOURCE_REPORTED', 'VERIFIED'] },
              fieldName: { equals: `claim:diagnostic:${dg}`, mode: 'insensitive' },
            },
          },
        });
      }
      for (const pr of acQi.procedures) {
        acOr.push({
          fieldEvidence: {
            some: {
              status: { in: getAllowedClaimStatuses() },
              trustLevel: { in: ['SOURCE_REPORTED', 'VERIFIED'] },
              fieldName: { equals: `claim:procedure:${pr}`, mode: 'insensitive' },
            },
          },
        });
      }
      const baseAnd: any[] = [{ isExcludedFromSearch: false }, { OR: acOr }];
      if (lat && lng) {
        const userLat = parseFloat(lat as string);
        const userLng = parseFloat(lng as string);
        if (!isNaN(userLat) && !isNaN(userLng)) {
          const boundRadius = 50;
          const latDiff = boundRadius / 111;
          const cosLat = Math.cos((userLat * Math.PI) / 180);
          const lngDiff = boundRadius / (111 * (cosLat > 0.1 ? cosLat : 0.1));
          baseAnd.push({ latitude: { gte: userLat - latDiff, lte: userLat + latDiff } });
          baseAnd.push({ longitude: { gte: userLng - lngDiff, lte: userLng + lngDiff } });
        }
      } else if (city && typeof city === 'string' && city.trim().length > 0) {
        baseAnd.push({ address: { contains: city.trim(), mode: 'insensitive' } });
      }
      hospitalWhereClause = { AND: baseAnd };
    }
    // 1. Search matching hospitals in the user's city (top 5, filtering GIS artifacts & vet/pharmacy under v2.3)
    const rawHospitals = await prisma.hospital.findMany({
      where: hospitalWhereClause,
      select: {
        id: true,
        name: true,
        phone: true,
        website: true,
        emergencyVerified: true,
        hoursVerified: true,
        ...(acV23Enabled
          ? {
              fieldEvidence: {
                where: {
                  status: { in: getAllowedClaimStatuses() },
                  trustLevel: { in: ['SOURCE_REPORTED', 'VERIFIED'] },
                  fieldName: { startsWith: 'claim:' },
                },
                select: {
                  fieldName: true,
                  fieldValue: true,
                  source: true,
                  trustLevel: true,
                  status: true,
                  observedAt: true,
                },
              },
            }
          : {}),
      },
      take: 10
    });
    const hospitals = rawHospitals
      .filter((h) => !isConfirmedGisArtifact(h))
      .map((h) => {
        if (!acV23Enabled) return { id: h.id, name: h.name };
        const v23 = buildV23Classification(h);
        if (v23.excludeFromHumanDiscovery) return null;
        return {
          id: h.id,
          name: h.name,
          classificationV23: {
            facilityType: v23.facilityType,
            ownership: v23.ownership,
            medicalSystems: v23.medicalSystems,
            specialties: v23.specialties,
            evidenceStatus: v23.evidenceStatus,
            version: v23.version,
          },
        };
      })
      .filter((h): h is NonNullable<typeof h> => h !== null)
      .slice(0, 5);

    // 2. Search matching tests & specialties (top 6 — global, not city-scoped)
    const matchingTests = findMatchingTests(queryText).slice(0, 4).map(t => ({
      name: t.name,
      category: t.category,
      specialty: t.specialty,
      isTest: true
    }));

    const dbSpecialties = await prisma.specialty.findMany({
      where: {
        name: { contains: queryText, mode: 'insensitive' }
      },
      select: { name: true },
      take: 4
    });

    const specialties: any[] = [...matchingTests, ...dbSpecialties];
    const mappedSpecialtyName = findMappedSpecialty(queryText);
    if (mappedSpecialtyName && !specialties.some(s => s.name.toLowerCase() === mappedSpecialtyName.toLowerCase())) {
      specialties.unshift({ name: mappedSpecialtyName });
    }

    return res.json({ hospitals, specialties: specialties.slice(0, 6) });
  } catch (err) {
    console.error('Error in autocomplete route:', err);
    return res.status(500).json({ message: 'Error performing autocomplete search.' });
  }
});

// GET /api/hospitals/data-sources (Public - ODbL 1.0 attribution & derived dataset policy)
router.get('/data-sources', (_req: Request, res: Response) => {
  return res.json({
    attribution: '© OpenStreetMap contributors',
    license: 'Open Database License (ODbL) 1.0',
    licenseUrl: 'https://opendatacommons.org/licenses/odbl/1-0/',
    primarySource: 'https://download.geofabrik.de/asia/india-latest.osm.pbf',
    derivedDatasetVersion: 'pulse-osm-derived-v1',
    publicFieldsAllowlist: [
      'externalSourceId',
      'osmType',
      'name',
      'address',
      'latitude',
      'longitude',
      'facilityType',
      'source',
      'sourceLicense',
      'observedAt',
    ],
    excludedPrivateData: 'User accounts, saved hospitals, reviews, prescriptions, medical reports, credentials, and private communications are strictly excluded from all ODbL-derived exports.',
    classificationNotice: 'Hospital specialties, ratings, and emergency verification statuses are separate from OSM-derived location records; OSM emergency tags are never treated as verified 24x7 emergency departments.',
  });
});

// GET /api/hospitals/data-sources/download (Public - ODbL 1.0 derived dataset stream, strict allowlist)
router.get('/data-sources/download', generalLimiter, async (_req: Request, res: Response) => {
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="pulse-osm-derived-facilities-v1.jsonl"');
  res.setHeader('X-Data-License', 'ODbL-1.0');
  res.setHeader('X-Data-Attribution', 'OpenStreetMap contributors');

  try {
    let lastId = '';
    while (true) {
      const rows: any[] = await prisma.$queryRawUnsafe(
        `SELECT sl.id AS link_id, sl."externalSourceId", sl."osmType", sl.source, sl."sourceLicense", sl."observedAt",
                h.name, h.address, h.latitude, h.longitude, h."facilityType"
         FROM "HospitalSourceLink" sl
         JOIN "Hospital" h ON h.id = sl."hospitalId"
         WHERE h."isExcludedFromSearch" = false
           AND sl.source = 'OSM_GEOFABRIK_INDIA'
           AND sl.id > $1
         ORDER BY sl.id ASC
         LIMIT 2000`,
        lastId
      );
      if (!rows.length) break;
      lastId = rows[rows.length - 1].link_id;
      let chunk = '';
      for (const r of rows) {
        chunk += JSON.stringify({
          externalSourceId: r.externalSourceId,
          osmType: r.osmType,
          name: r.name,
          address: r.address,
          latitude: r.latitude,
          longitude: r.longitude,
          facilityType: r.facilityType || null,
          source: r.source,
          sourceLicense: r.sourceLicense,
          observedAt: r.observedAt,
        }) + '\n';
      }
      if (!res.write(chunk)) {
        await new Promise<void>((resolve) => res.once('drain', resolve));
      }
    }
    return res.end();
  } catch (err) {
    console.error('ODbL public export stream error:', err);
    if (!res.headersSent) {
      return res.status(500).json({ message: 'Error exporting public OSM-derived dataset.' });
    }
    return res.end();
  }
});

// GET /api/hospitals/:id (Public - single hospital metrics)
router.get('/:id', optionalAuthenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const { lat, lng, specialty } = req.query;
  const parsedLat = lat !== undefined ? parseFloat(lat as string) : NaN;
  const parsedLng = lng !== undefined ? parseFloat(lng as string) : NaN;
  const hasCoords = isValidLatitudeLongitude(parsedLat, parsedLng);
  const userLat = hasCoords ? parsedLat : null;
  const userLng = hasCoords ? parsedLng : null;
  try {
    const hospital = await prisma.hospital.findUnique({
      where: { id },
      include: {
        specialties: {
          include: {
            specialty: true,
          },
        },
        ...(isV2ClassificationEnabledForRequest(req)
          ? {
              fieldEvidence: {
                where: {
                  status: { in: getAllowedClaimStatuses() },
                  trustLevel: { in: ['SOURCE_REPORTED', 'VERIFIED'] },
                  fieldName: { startsWith: 'claim:' },
                },
                select: {
                  fieldName: true,
                  fieldValue: true,
                  source: true,
                  trustLevel: true,
                  status: true,
                  observedAt: true,
                },
              },
            }
          : {}),
      },
    });

    if (!hospital) {
      return res.status(404).json({ message: 'Hospital clinic not found.' });
    }

    const detailReviewAggMap = Number(hospital.reviewCount || 0) > 0
      ? await fetchReviewAggregates([hospital.id])
      : new Map<string, { count: number; avg: number | null }>();
    const enriched = enrichHospitalRecord(hospital, detailReviewAggMap);

    let targetSpecialty = specialty as string;
    if (!targetSpecialty) {
      if (hospital.specialties && hospital.specialties.length > 0) {
        targetSpecialty = hospital.specialties[0].specialty.name;
      } else {
        targetSpecialty = 'General Medicine';
      }
    }

    const { score, distance, explanation } = scoreHospital(
      enriched,
      targetSpecialty,
      userLat,
      userLng,
      {
        mode: 'nearby',
        reviewCount: enriched.reviewCount,
        verifiedRating: enriched.rating,
        emergencyVerified: enriched.emergencyVerified,
      }
    );

    return res.json({
      ...enriched,
      recommendationScore: score,
      explanation,
      distance,
      ...(isV2ClassificationEnabledForRequest(req) ? { classificationV23: buildV23Classification(enriched) } : {}),
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'Error loading facility data.' });
  }
});

// POST /api/hospitals/:id/save (Guarded - bookmark hospital)
router.post('/:id/save', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user!.id;
  const hospitalId = req.params.id;

  try {
    const exist = await prisma.savedHospital.findUnique({
      where: { userId_hospitalId: { userId, hospitalId } }
    });

    if (exist) {
      return res.status(400).json({ message: 'Clinic already saved to bookmarks.' });
    }

    await prisma.savedHospital.create({
      data: { userId, hospitalId }
    });

    return res.status(201).json({ message: 'Hospital saved to bookmarks.' });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'Error saving hospital.' });
  }
});

// DELETE /api/hospitals/:id/save (Guarded - remove bookmark)
router.delete('/:id/save', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user!.id;
  const hospitalId = req.params.id;

  try {
    await prisma.savedHospital.delete({
      where: { userId_hospitalId: { userId, hospitalId } }
    });
    return res.json({ message: 'Clinic removed from saved bookmarks.' });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'Error removing saved bookmark.' });
  }
});

// POST /api/hospitals (Admin Only - Add new hospital)
router.post('/', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  if (user.role !== 'ADMIN') {
    return res.status(403).json({ message: 'Only admins can add hospitals.' });
  }

  // Validate request body with Zod
  const parsed = hospitalCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      message: 'Validation failed. Please check your input.',
      errors: parsed.error.issues.map(e => ({ field: e.path.join('.'), message: e.message }))
    });
  }

  try {
    const { name, address, latitude, longitude, phone, email, website, workingHours, emergencyAvailable, rating } = parsed.data;

    const newHospital = await prisma.hospital.create({
      data: {
        name,
        address,
        latitude,
        longitude,
        phone,
        email,
        website,
        workingHours: workingHours || '9:00 AM - 5:00 PM',
        emergencyAvailable: Boolean(emergencyAvailable),
        rating: rating ?? 0,
      }
    });

    return res.status(201).json(newHospital);
  } catch (err) {
    console.error('Failed to add hospital:', err);
    return res.status(500).json({ message: 'Error adding new hospital.' });
  }
});

export default router;
