import { buildHospitalGoogleSearchUrl, hasGenuinePulseRating, isGenericAddress } from './hospitalLinks';
import { getHospitalLocality } from './utils';
import { formatDistance, formatRating } from './safeFormat';

export type CanonicalEmergencyStatus =
  | 'VERIFIED_24X7'
  | 'VERIFIED_HOURS_UNKNOWN'
  | 'SOURCE_REPORTED'
  | 'LEGACY_UNVERIFIED'
  | 'UNKNOWN'
  | 'NONE';

export type PresentationSurface = 'card' | 'detail' | 'comparison' | 'emergency';

export interface EmergencyPresentation {
  status: CanonicalEmergencyStatus;
  showBadge: boolean;
  label: string;
  tone: 'verified' | 'info' | 'unverified' | 'neutral';
  isVerified24x7: boolean;
}

export function resolveEmergencyStatus(hospital: {
  emergencyStatus?: string | null;
  emergencyAvailable?: boolean | null;
  emergencyVerified?: boolean | null;
}): CanonicalEmergencyStatus {
  const raw = String(hospital.emergencyStatus || '').toUpperCase();
  if (
    raw === 'VERIFIED_24X7' ||
    raw === 'VERIFIED_HOURS_UNKNOWN' ||
    raw === 'SOURCE_REPORTED' ||
    raw === 'LEGACY_UNVERIFIED' ||
    raw === 'UNKNOWN' ||
    raw === 'NONE'
  ) {
    return raw;
  }
  if (raw === 'CONFIRMED_24X7') return 'VERIFIED_24X7';
  if (raw === 'EMERGENCY_UNKNOWN_HOURS') return 'VERIFIED_HOURS_UNKNOWN';
  if (raw === 'REPORTED_UNVERIFIED') return 'LEGACY_UNVERIFIED';
  if (raw === 'UNAVAILABLE') return 'NONE';
  if (hospital.emergencyVerified) return 'VERIFIED_24X7';
  if (hospital.emergencyAvailable) return 'LEGACY_UNVERIFIED';
  return 'UNKNOWN';
}

export function getEmergencyPresentation(
  hospital: {
    emergencyStatus?: string | null;
    emergencyAvailable?: boolean | null;
    emergencyVerified?: boolean | null;
  },
  surface: PresentationSurface = 'card'
): EmergencyPresentation {
  const status = resolveEmergencyStatus(hospital);

  switch (status) {
    case 'VERIFIED_24X7':
      return {
        status,
        showBadge: true,
        label: 'Verified 24×7 emergency',
        tone: 'verified',
        isVerified24x7: true,
      };
    case 'VERIFIED_HOURS_UNKNOWN':
      return {
        status,
        showBadge: true,
        label: 'Emergency available (confirm hours)',
        tone: 'info',
        isVerified24x7: false,
      };
    case 'SOURCE_REPORTED':
    case 'LEGACY_UNVERIFIED':
      return {
        status,
        // Keep ordinary non-emergency cards clean; show transparent uncertainty in detail/comparison/emergency views
        showBadge: surface !== 'card',
        label: status === 'SOURCE_REPORTED' ? 'Emergency reported in source (unverified)' : 'Emergency reported (unverified)',
        tone: 'unverified',
        isVerified24x7: false,
      };
    case 'NONE':
      return {
        status,
        showBadge: surface === 'comparison' || surface === 'detail',
        label: 'No emergency department',
        tone: 'neutral',
        isVerified24x7: false,
      };
    default:
      return {
        status: 'UNKNOWN',
        showBadge: surface === 'comparison' || surface === 'detail',
        label: 'Emergency availability unknown',
        tone: 'neutral',
        isVerified24x7: false,
      };
  }
}

export function getRatingPresentation(hospital: {
  name: string;
  address?: string | null;
  rating?: number | null;
  reviewCount?: number | null;
  ratingVerified?: boolean | null;
}): {
  hasRating: boolean;
  displayText: string;
  fallbackLabel: string;
  fallbackUrl: string;
} {
  const hasRating = hasGenuinePulseRating(hospital);
  const count = typeof hospital.reviewCount === 'number' ? hospital.reviewCount : 0;
  const ratingText = formatRating(hospital.rating, '');
  return {
    hasRating,
    displayText: hasRating && ratingText
      ? `Pulse rating ${ratingText}${count > 0 ? ` (${count})` : ''}`
      : 'Not yet rated on Pulse',
    fallbackLabel: 'Search rating on Google',
    fallbackUrl: buildHospitalGoogleSearchUrl(hospital.name, hospital.address, 'reviews and rating'),
  };
}

export function getAddressPresentation(hospital: { address?: string | null }): {
  isGeneric: boolean;
  displayText: string | null;
} {
  if (isGenericAddress(hospital.address)) {
    return { isGeneric: true, displayText: null };
  }
  return {
    isGeneric: false,
    displayText: getHospitalLocality(hospital.address || '') || (hospital.address || '').trim(),
  };
}

export function getDistancePresentation(distance?: number | null, hasUsableLocation = true): string | null {
  if (!hasUsableLocation) {
    return null;
  }
  const formatted = formatDistance(distance, '');
  return formatted || null;
}

export function getConsultationFeePresentation(spec: {
  averageCost?: number | null;
  costVerified?: boolean | null;
}): string | null {
  if (!spec.costVerified || typeof spec.averageCost !== 'number' || spec.averageCost <= 0 || spec.averageCost === 10) {
    return null;
  }
  return `₹${Math.round(spec.averageCost)}`;
}

export function getHoursPresentation(hospital: {
  workingHours?: string | null;
  hoursVerified?: boolean | null;
}): string | null {
  const raw = (hospital.workingHours || '').trim();
  if (!raw || /contact\s+facility/i.test(raw)) return null;
  if (!hospital.hoursVerified && /^open\s*24\s*hours$/i.test(raw)) return null;
  return raw;
}
