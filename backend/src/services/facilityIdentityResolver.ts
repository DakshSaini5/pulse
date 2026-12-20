/**
 * Pulse Healthcare — Multi-Signal Facility Identity Resolver.
 *
 * Ensures discovered websites/registry sources describe the exact physical facility
 * and branch before attaching any medical capability claims.
 * Keeps ambiguous matches UNRESOLVED; never merges nearby facilities automatically.
 */

export interface FacilityIdentityTarget {
  id: string;
  name: string;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  phone?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

export interface CandidateSourceEvidence {
  url: string;
  pageTitle?: string | null;
  plainTextSample?: string | null;
  phone?: string | null;
  postalCode?: string | null;
}

export interface IdentityResolutionResult {
  status: 'MATCHED_BRANCH' | 'MATCHED_PARENT_ORG_ONLY' | 'AMBIGUOUS' | 'REJECTED_MISMATCH';
  confidence: number;
  matchedSignals: string[];
  rejectionReasons: string[];
}

const STOP_WORDS = new Set([
  'hospital', 'hospitals', 'clinic', 'clinics', 'centre', 'center', 'care', 'medical',
  'health', 'healthcare', 'multi', 'super', 'speciality', 'specialty', 'multispeciality',
  'multispecialty', 'nursing', 'home', 'institute', 'research', 'foundation', 'trust',
  'memorial', 'india', 'limited', 'ltd', 'pvt', 'private', 'the', 'and', 'best',
]);

function normalizeTokens(input?: string | null): string[] {
  return (input || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
}

function digitsOnly(input?: string | null): string {
  return (input || '').replace(/\D/g, '');
}

const SPAM_RE = /\b(slot\s+gacor|casino|jackpot|poker|betting|porn|xxx|viagra|essay\s+writing)\b/i;

export function resolveFacilityIdentity(
  target: FacilityIdentityTarget,
  candidate: CandidateSourceEvidence
): IdentityResolutionResult {
  const matchedSignals: string[] = [];
  const rejectionReasons: string[] = [];
  const combined = `${candidate.pageTitle || ''} ${(candidate.plainTextSample || '').slice(0, 6000)}`.toLowerCase();
  const lowerUrl = (candidate.url || '').toLowerCase();

  if (SPAM_RE.test(combined)) {
    return {
      status: 'REJECTED_MISMATCH',
      confidence: 0,
      matchedSignals,
      rejectionReasons: ['REPURPOSED_SPAM_OR_GAMING_DOMAIN'],
    };
  }

  // Brand-unit collision guard (e.g., Apollo Diagnostics vs Apollo White Dental)
  const lowerName = (target.name || '').toLowerCase();
  if (
    /\b(diagnostic\w*|pathology|path\s*lab\w*)\b/i.test(lowerName) &&
    !/\bdental\b/i.test(lowerName) &&
    /\b(white\s*dental|dental\s*care|dentistry)\b/i.test(`${lowerUrl} ${candidate.pageTitle || ''}`)
  ) {
    return {
      status: 'REJECTED_MISMATCH',
      confidence: 0,
      matchedSignals,
      rejectionReasons: ['BRAND_UNIT_MISMATCH_DIAGNOSTIC_VS_DENTAL'],
    };
  }

  const nameTokens = normalizeTokens(target.name);
  const titleAndDomain = `${candidate.pageTitle || ''} ${lowerUrl}`.toLowerCase();
  const overlappingTokens = nameTokens.filter((t) => titleAndDomain.includes(t) || combined.includes(t));

  let score = 0;
  if (overlappingTokens.length > 0) {
    score += Math.min(0.45, overlappingTokens.length * 0.2);
    matchedSignals.push(`name_tokens:${overlappingTokens.slice(0, 4).join(',')}`);
  } else {
    rejectionReasons.push('NO_NAME_TOKEN_OVERLAP');
  }

  // City / locality branch specificity check
  const cityTokens = normalizeTokens(target.city);
  const cityMatch = cityTokens.some((ct) => combined.includes(ct) || lowerUrl.includes(ct));
  if (cityTokens.length > 0 && cityMatch) {
    score += 0.25;
    matchedSignals.push(`city_match:${cityTokens.join(',')}`);
  }

  // Postal code check
  const pin = digitsOnly(target.postalCode);
  if (pin.length === 6 && combined.includes(pin)) {
    score += 0.2;
    matchedSignals.push(`postal_match:${pin}`);
  }

  // Phone suffix check (last 8 digits handles +91 / STD prefixes cleanly)
  const targetPhone = digitsOnly(target.phone);
  const candPhone = digitsOnly(candidate.phone || candidate.plainTextSample);
  if (targetPhone.length >= 8 && candPhone.includes(targetPhone.slice(-8))) {
    score += 0.3;
    matchedSignals.push('phone_suffix_match');
  }

  const confidence = Number(Math.min(1, score).toFixed(3));
  if (overlappingTokens.length === 0) {
    return { status: 'REJECTED_MISMATCH', confidence, matchedSignals, rejectionReasons };
  }
  if (cityMatch || matchedSignals.some((s) => s.startsWith('postal_match:') || s === 'phone_suffix_match')) {
    return {
      status: confidence >= 0.45 ? 'MATCHED_BRANCH' : 'AMBIGUOUS',
      confidence,
      matchedSignals,
      rejectionReasons,
    };
  }
  // Matches organization name only — do NOT attach group-wide specialties to a branch!
  return {
    status: 'MATCHED_PARENT_ORG_ONLY',
    confidence,
    matchedSignals,
    rejectionReasons: ['NO_BRANCH_LOCALITY_OR_PHONE_CONFIRMATION'],
  };
}
