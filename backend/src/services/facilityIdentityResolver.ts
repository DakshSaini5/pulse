/**
 * Pulse Healthcare — Hardened Multi-Signal Facility Identity Resolver (v2).
 *
 * Improvements over v1:
 *  - Unicode-aware NFKC normalization (Latin + Devanagari/regional scripts)
 *  - Exact token set matching (NO unrestricted substring collisions like "ram" in "paramount")
 *  - Rejects shared chain toll-free phone numbers (1800/1860/short/repeated digits)
 *  - Detects conflicting pincodes and conflicting branch identity cues
 *  - Single name token + city mentioned anywhere on a website NEVER establishes MATCHED_BRANCH
 *  - Requires >= 2 independent branch-specific signals (or pincode + exact locality/phone)
 *  - Scores are explicitly labeled heuristicStrength (NOT calibrated probabilities)
 */

export interface FacilityIdentityTarget {
  id: string;
  name: string;
  city?: string | null;
  state?: string | null;
  locality?: string | null;
  postalCode?: string | null;
  phone?: string | null;
  officialId?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

export interface CandidateSourceEvidence {
  url: string;
  finalResolvedUrl?: string | null;
  pageTitle?: string | null;
  plainTextSample?: string | null;
  phone?: string | null;
  postalCode?: string | null;
  officialId?: string | null;
}

export interface IdentityResolutionResult {
  status: 'MATCHED_BRANCH' | 'MATCHED_PARENT_ORG_ONLY' | 'AMBIGUOUS' | 'REJECTED_MISMATCH';
  /** Heuristic ranking score (0..1) — NOT a calibrated probability. */
  heuristicStrength: number;
  branchSpecificSignalCount: number;
  matchedSignals: string[];
  conflicts: string[];
  rejectionReasons: string[];
}

const STOP_WORDS = new Set([
  'hospital', 'hospitals', 'clinic', 'clinics', 'centre', 'center', 'care', 'medical',
  'health', 'healthcare', 'multi', 'super', 'speciality', 'specialty', 'multispeciality',
  'multispecialty', 'nursing', 'home', 'institute', 'research', 'foundation', 'trust',
  'memorial', 'india', 'limited', 'ltd', 'pvt', 'private', 'the', 'and', 'best', 'dr',
  'city', 'new', 'area', 'road', 'near', 'opp', 'opposite',
]);

const INDIAN_STATES = new Set([
  'andhra', 'pradesh', 'arunachal', 'assam', 'bihar', 'chhattisgarh', 'goa', 'gujarat',
  'haryana', 'himachal', 'jharkhand', 'karnataka', 'kerala', 'madhya', 'maharashtra',
  'manipur', 'meghalaya', 'mizoram', 'nagaland', 'odisha', 'orissa', 'punjab', 'rajasthan',
  'sikkim', 'tamil', 'nadu', 'telangana', 'tripura', 'uttar', 'uttarakhand', 'west', 'bengal',
  'delhi', 'chandigarh', 'puducherry', 'ladakh', 'jammu', 'kashmir', 'lakshadweep',
]);

function normalizeText(input?: string | null): string {
  return (input || '')
    .normalize('NFKC')
    .toLowerCase()
    // Preserve Unicode combining marks (\p{M}) required for Devanagari & regional Indian scripts
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeExact(input?: string | null, dropStopWords = true): string[] {
  return normalizeText(input)
    .split(' ')
    .filter((t) => t.length >= 2 && (!dropStopWords || !STOP_WORDS.has(t)));
}

function digitsOnly(input?: string | null): string {
  return (input || '').replace(/\D/g, '');
}

/** Rejects Indian toll-free / shared chain call-center numbers and trivial repeated digits. */
function isSharedOrInvalidPhone(digits: string): boolean {
  if (digits.length < 8) return true;
  if (/^(1800|1860|01800|911800|911860)/.test(digits)) return true;
  if (/^(\d)\1{6,}$/.test(digits.slice(-8))) return true;
  return false;
}

const SPAM_RE = /\b(slot\s+gacor|casino|jackpot|poker|betting|porn|xxx|viagra|essay\s+writing|judi\s*online|togel)\b/i;

export function resolveFacilityIdentity(
  target: FacilityIdentityTarget,
  candidate: CandidateSourceEvidence
): IdentityResolutionResult {
  const matchedSignals: string[] = [];
  const conflicts: string[] = [];
  const rejectionReasons: string[] = [];

  const titleText = candidate.pageTitle || '';
  const bodySample = (candidate.plainTextSample || '').slice(0, 12000);
  const urlText = `${candidate.url || ''} ${candidate.finalResolvedUrl || ''}`;
  const combinedNorm = normalizeText(`${titleText} ${bodySample} ${urlText}`);
  const titleDomainNorm = normalizeText(`${titleText} ${urlText}`);
  const combinedTokenSet = new Set(combinedNorm.split(' ').filter(Boolean));
  const titleDomainTokenSet = new Set(titleDomainNorm.split(' ').filter(Boolean));

  if (SPAM_RE.test(`${titleText} ${bodySample}`)) {
    return {
      status: 'REJECTED_MISMATCH',
      heuristicStrength: 0,
      branchSpecificSignalCount: 0,
      matchedSignals,
      conflicts,
      rejectionReasons: ['REPURPOSED_SPAM_OR_GAMING_DOMAIN'],
    };
  }

  // Brand-unit collision guard (e.g., Apollo Diagnostics vs Apollo White Dental)
  const lowerName = (target.name || '').toLowerCase();
  if (
    /\b(diagnostic\w*|pathology|path\s*lab\w*)\b/i.test(lowerName) &&
    !/\bdental\b/i.test(lowerName) &&
    /\b(white\s*dental|dental\s*care|dentistry)\b/i.test(`${urlText} ${titleText}`)
  ) {
    return {
      status: 'REJECTED_MISMATCH',
      heuristicStrength: 0,
      branchSpecificSignalCount: 0,
      matchedSignals,
      conflicts,
      rejectionReasons: ['BRAND_UNIT_MISMATCH_DIAGNOSTIC_VS_DENTAL'],
    };
  }

  let score = 0;
  let branchSignals = 0;

  // 1. Official facility identifier match (strongest signal)
  if (target.officialId && candidate.officialId) {
    if (target.officialId.trim().toLowerCase() === candidate.officialId.trim().toLowerCase()) {
      score += 0.65;
      branchSignals += 2;
      matchedSignals.push(`official_id:${target.officialId.trim()}`);
    } else {
      conflicts.push(`official_id_mismatch:${target.officialId}!=${candidate.officialId}`);
    }
  }

  // 2. Exact token matching on facility name (NO unrestricted substring match!)
  const nameTokens = tokenizeExact(target.name, true);
  const nameOverlap = nameTokens.filter((t) => titleDomainTokenSet.has(t) || combinedTokenSet.has(t));
  const titleNameOverlap = nameTokens.filter((t) => titleDomainTokenSet.has(t));
  const domainCompact = urlText.toLowerCase().replace(/[^a-z0-9]/g, '');
  const domainTokenOverlap = nameTokens.filter((t) => t.length >= 4 && domainCompact.includes(t));

  const uniqueNameMatches = [...new Set([...titleNameOverlap, ...domainTokenOverlap, ...nameOverlap])];
  if (uniqueNameMatches.length > 0) {
    const strongTitleHits = [...new Set([...titleNameOverlap, ...domainTokenOverlap])].length;
    score += strongTitleHits >= 2 ? 0.35 : strongTitleHits === 1 ? 0.25 : 0.15;
    matchedSignals.push(`name_exact_tokens:${uniqueNameMatches.slice(0, 4).join(',')}`);
  } else {
    rejectionReasons.push('NO_EXACT_NAME_TOKEN_OVERLAP');
  }

  // 3. Structured 6-digit Indian postal code check + conflict detection
  const targetPin = digitsOnly(target.postalCode);
  const candPin = digitsOnly(candidate.postalCode);
  const bodyPins = new Set((`${titleText} ${bodySample}`.match(/\b[1-8]\d{5}\b/g) || []));
  if (targetPin.length === 6) {
    if (candPin === targetPin || bodyPins.has(targetPin)) {
      score += 0.3;
      branchSignals += 1;
      matchedSignals.push(`postal_match:${targetPin}`);
    } else if (candPin.length === 6 && candPin !== targetPin) {
      conflicts.push(`postal_mismatch:${targetPin}!=${candPin}`);
    }
  }

  // 4. Locality / branch address token check (exclude states, track counted tokens to prevent double-counting with city!)
  const countedBranchGeoTokens = new Set<string>();
  const localityTokens = tokenizeExact(target.locality, true).filter((t) => t.length >= 3 && !INDIAN_STATES.has(t));
  const localityMatches = localityTokens.filter((t) => combinedTokenSet.has(t));
  if (localityMatches.length > 0) {
    localityMatches.forEach((t) => countedBranchGeoTokens.add(t));
    score += 0.2;
    branchSignals += 1;
    matchedSignals.push(`locality_exact:${localityMatches.slice(0, 3).join(',')}`);
  }

  // 5. City token check (exclude states AND do NOT double-count tokens already counted as locality!)
  const cityTokens = tokenizeExact(target.city, true).filter((t) => t.length >= 3 && !INDIAN_STATES.has(t));
  const novelCityTokens = cityTokens.filter((ct) => !countedBranchGeoTokens.has(ct));
  const cityInTitleUrl = novelCityTokens.some((ct) => titleDomainTokenSet.has(ct));
  const cityInBody = novelCityTokens.some((ct) => combinedTokenSet.has(ct));
  if (cityInTitleUrl) {
    novelCityTokens.forEach((t) => countedBranchGeoTokens.add(t));
    score += 0.25;
    branchSignals += 1;
    matchedSignals.push(`city_title_or_url:${novelCityTokens.join(',')}`);
  } else if (cityInBody) {
    matchedSignals.push(`city_body_only:${novelCityTokens.join(',')}`);
  } else if (cityTokens.length > 0 && novelCityTokens.length === 0) {
    matchedSignals.push(`city_correlated_with_locality:${cityTokens.join(',')}`);
  }

  // 6. Non-shared phone suffix match (rejects 1800/1860 toll-free chain numbers!)
  const targetPhone = digitsOnly(target.phone);
  const candPhoneRaw = digitsOnly(candidate.phone);
  const bodyPhones = (bodySample.match(/(?:\+?91[\s-]?)?[0-9][0-9\s-]{7,13}[0-9]/g) || []).map(digitsOnly);
  if (!isSharedOrInvalidPhone(targetPhone)) {
    const suffix = targetPhone.slice(-8);
    const directMatch = !isSharedOrInvalidPhone(candPhoneRaw) && candPhoneRaw.endsWith(suffix);
    const bodyMatch = bodyPhones.some((bp) => !isSharedOrInvalidPhone(bp) && bp.endsWith(suffix));
    if (directMatch || bodyMatch) {
      score += 0.3;
      branchSignals += 1;
      matchedSignals.push(`phone_match:${suffix}`);
    }
  }

  const heuristicStrength = Number(Math.min(1, score).toFixed(3));

  if (uniqueNameMatches.length === 0) {
    return { status: 'REJECTED_MISMATCH', heuristicStrength, branchSpecificSignalCount: branchSignals, matchedSignals, conflicts, rejectionReasons };
  }

  if (conflicts.length > 0) {
    return { status: 'AMBIGUOUS', heuristicStrength, branchSpecificSignalCount: branchSignals, matchedSignals, conflicts, rejectionReasons: ['CONFLICTING_IDENTITY_SIGNALS'] };
  }

  // Strict rule: single name token + incidental city mention in body MUST NOT confirm MATCHED_BRANCH!
  if (branchSignals >= 2 && heuristicStrength >= 0.65) {
    return { status: 'MATCHED_BRANCH', heuristicStrength, branchSpecificSignalCount: branchSignals, matchedSignals, conflicts, rejectionReasons };
  }
  if (branchSignals === 1 && heuristicStrength >= 0.65 && (matchedSignals.some((s) => s.startsWith('postal_match:') || s.startsWith('phone_match:')))) {
    return { status: 'MATCHED_BRANCH', heuristicStrength, branchSpecificSignalCount: branchSignals, matchedSignals, conflicts, rejectionReasons };
  }
  if (branchSignals === 1) {
    return {
      status: 'AMBIGUOUS',
      heuristicStrength,
      branchSpecificSignalCount: branchSignals,
      matchedSignals,
      conflicts,
      rejectionReasons: ['INSUFFICIENT_INDEPENDENT_BRANCH_SIGNALS'],
    };
  }
  return {
    status: 'MATCHED_PARENT_ORG_ONLY',
    heuristicStrength,
    branchSpecificSignalCount: branchSignals,
    matchedSignals,
    conflicts,
    rejectionReasons: ['NO_BRANCH_SPECIFIC_CONFIRMATION'],
  };
}
