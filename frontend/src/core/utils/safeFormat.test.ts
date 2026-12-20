import { describe, it, expect } from 'vitest';
import {
  formatConsultationFee,
  formatCoordinate,
  formatDistance,
  formatFixed,
  formatRating,
  isFiniteNumber,
  isValidCoordPair,
  toFiniteNumber,
} from './safeFormat';

describe('safeFormat utilities', () => {
  it('validates finite numbers strictly', () => {
    expect(isFiniteNumber(0)).toBe(true);
    expect(isFiniteNumber(4.5)).toBe(true);
    expect(isFiniteNumber(-1.2)).toBe(true);
    expect(isFiniteNumber(null)).toBe(false);
    expect(isFiniteNumber(undefined)).toBe(false);
    expect(isFiniteNumber(NaN)).toBe(false);
    expect(isFiniteNumber(Infinity)).toBe(false);
    expect(isFiniteNumber(-Infinity)).toBe(false);
    expect(isFiniteNumber('4.5')).toBe(false);
  });

  it('converts valid numeric strings and rejects invalid inputs', () => {
    expect(toFiniteNumber(0)).toBe(0);
    expect(toFiniteNumber(' 28.6139 ')).toBe(28.6139);
    expect(toFiniteNumber('')).toBeNull();
    expect(toFiniteNumber('   ')).toBeNull();
    expect(toFiniteNumber('abc')).toBeNull();
    expect(toFiniteNumber(null)).toBeNull();
    expect(toFiniteNumber(undefined)).toBeNull();
    expect(toFiniteNumber(NaN)).toBeNull();
    expect(toFiniteNumber(Infinity)).toBeNull();
  });

  it('formatFixed preserves valid zero and negative values when allowed', () => {
    expect(formatFixed(0, 1)).toBe('0.0');
    expect(formatFixed(-2.345, 2)).toBe('-2.35');
    expect(formatFixed(-2.345, 2, 'N/A', { allowNegative: false })).toBe('N/A');
    expect(formatFixed(null, 1, 'Unavailable')).toBe('Unavailable');
    expect(formatFixed(undefined, 1, 'Unavailable')).toBe('Unavailable');
    expect(formatFixed(NaN, 1, 'Unavailable')).toBe('Unavailable');
    expect(formatFixed(Infinity, 1, 'Unavailable')).toBe('Unavailable');
  });

  it('formatRating handles missing/invalid values and valid zero vs range bounds', () => {
    expect(formatRating(null)).toBe('Not rated yet');
    expect(formatRating(undefined)).toBe('Not rated yet');
    expect(formatRating(NaN)).toBe('Not rated yet');
    expect(formatRating('bad')).toBe('Not rated yet');
    expect(formatRating(6)).toBe('Not rated yet');
    expect(formatRating(-1)).toBe('Not rated yet');
    expect(formatRating(0)).toBe('0.0');
    expect(formatRating(4.36)).toBe('4.4');
  });

  it('formatDistance preserves valid 0.0 km and reports unavailable for null/invalid', () => {
    expect(formatDistance(0)).toBe('0.0 km');
    expect(formatDistance(1.25)).toBe('1.3 km');
    expect(formatDistance(null)).toBe('Distance unavailable');
    expect(formatDistance(undefined)).toBe('Distance unavailable');
    expect(formatDistance(NaN)).toBe('Distance unavailable');
    expect(formatDistance(-3)).toBe('Distance unavailable');
  });

  it('formatConsultationFee preserves valid ₹0 and reports unavailable for missing', () => {
    expect(formatConsultationFee(0)).toBe('₹0');
    expect(formatConsultationFee(499.6)).toBe('₹500');
    expect(formatConsultationFee(null)).toBe('Fee not available');
    expect(formatConsultationFee(undefined)).toBe('Fee not available');
    expect(formatConsultationFee(NaN)).toBe('Fee not available');
    expect(formatConsultationFee(-100)).toBe('Fee not available');
  });

  it('formatCoordinate and isValidCoordPair guard against null and out-of-range coords', () => {
    expect(formatCoordinate(null, 3)).toBeNull();
    expect(formatCoordinate(undefined, 3)).toBeNull();
    expect(formatCoordinate(NaN, 3)).toBeNull();
    expect(formatCoordinate(28.6139, 3, { min: -90, max: 90 })).toBe('28.614');
    expect(formatCoordinate(120, 3, { min: -90, max: 90 })).toBeNull();
    expect(isValidCoordPair(28.6139, 77.209)).toBe(true);
    expect(isValidCoordPair(0, 0)).toBe(true);
    expect(isValidCoordPair(null, 77.209)).toBe(false);
    expect(isValidCoordPair(28.6139, null)).toBe(false);
    expect(isValidCoordPair(NaN, 77.209)).toBe(false);
  });
});
