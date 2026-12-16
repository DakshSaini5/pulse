import { isNativeApp } from './platform';

const GENERIC_AREA_RE = /^(north|south|east|west|central)\s+india\s+area$/i;
const OSM_PLACEHOLDER_RE = /^location\s+via\s+osm$/i;

export function isGenericAddress(address?: string | null): boolean {
  const trimmed = (address || '').trim();
  if (!trimmed) return true;
  return GENERIC_AREA_RE.test(trimmed) || OSM_PLACEHOLDER_RE.test(trimmed);
}

/**
 * Builds a targeted Google search URL containing the hospital name, locality/branch,
 * and the specific unavailable attribute (rating, consultation fee, phone, OPD timings, etc.).
 */
export function buildHospitalGoogleSearchUrl(
  hospitalName: string,
  address: string | null | undefined,
  infoTopic: string
): string {
  const cleanName = (hospitalName || '').trim();
  const cleanAddr = !isGenericAddress(address) ? (address || '').trim() : '';
  const queryParts = [infoTopic, 'for', cleanName, cleanAddr].filter(Boolean).join(' ');
  return `https://www.google.com/search?q=${encodeURIComponent(queryParts)}`;
}

/**
 * Ensures external links open outside the Android WebView (preserving app state)
 * while behaving as standard new-tab links on web.
 */
export function handleExternalLinkClick(
  e: React.MouseEvent<HTMLAnchorElement>,
  url: string
) {
  if (isNativeApp) {
    e.preventDefault();
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export function hasGenuinePulseRating(hospital: {
  rating?: number | null;
  reviewCount?: number | null;
  ratingVerified?: boolean | null;
}): boolean {
  if (typeof hospital.reviewCount === 'number') {
    return hospital.reviewCount > 0 && typeof hospital.rating === 'number' && hospital.rating > 0;
  }
  return Boolean(hospital.ratingVerified && typeof hospital.rating === 'number' && hospital.rating > 0);
}
