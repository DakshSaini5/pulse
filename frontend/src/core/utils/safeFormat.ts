/**
 * Type-safe numerical formatting utilities for Pulse Healthcare.
 *
 * Ensures missing, null, undefined, NaN, Infinite, or non-numeric values from
 * backend API responses or client location state never crash rendering via
 * `.toFixed()`, while preserving the distinction between valid `0` values and
 * unavailable information.
 */

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function formatFixed(
  value: unknown,
  digits = 1,
  fallback = '—',
  options?: { allowNegative?: boolean; min?: number; max?: number }
): string {
  const num = toFiniteNumber(value);
  if (num === null) return fallback;
  const allowNegative = options?.allowNegative ?? true;
  if (!allowNegative && num < 0) return fallback;
  if (options?.min !== undefined && num < options.min) return fallback;
  if (options?.max !== undefined && num > options.max) return fallback;
  return num.toFixed(digits);
}

export function formatRating(value: unknown, fallback = 'Not rated yet'): string {
  return formatFixed(value, 1, fallback, { allowNegative: false, min: 0, max: 5 });
}

export function formatDistance(value: unknown, fallback = 'Distance unavailable'): string {
  const formatted = formatFixed(value, 1, '', { allowNegative: false });
  return formatted ? `${formatted} km` : fallback;
}

export function formatConsultationFee(value: unknown, fallback = 'Fee not available'): string {
  const num = toFiniteNumber(value);
  if (num === null || num < 0) return fallback;
  return `₹${Math.round(num)}`;
}

export function formatCoordinate(
  value: unknown,
  digits = 3,
  bounds?: { min: number; max: number }
): string | null {
  const num = toFiniteNumber(value);
  if (num === null) return null;
  if (bounds && (num < bounds.min || num > bounds.max)) return null;
  return num.toFixed(digits);
}

export function isValidCoordPair(lat: unknown, lng: unknown): boolean {
  const la = toFiniteNumber(lat);
  const ln = toFiniteNumber(lng);
  return (
    la !== null &&
    ln !== null &&
    la >= -90 &&
    la <= 90 &&
    ln >= -180 &&
    ln <= 180
  );
}
