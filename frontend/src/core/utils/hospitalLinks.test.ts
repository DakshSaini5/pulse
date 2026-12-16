import { describe, it, expect } from 'vitest';
import {
  buildHospitalGoogleSearchUrl,
  hasGenuinePulseRating,
  isGenericAddress,
} from './hospitalLinks';

describe('hospitalLinks helpers', () => {
  it('detects generic placeholder addresses', () => {
    expect(isGenericAddress('North India Area')).toBe(true);
    expect(isGenericAddress('Location via OSM')).toBe(true);
    expect(isGenericAddress('')).toBe(true);
    expect(isGenericAddress('Sector 62, Noida')).toBe(false);
  });

  it('builds targeted Google search URLs stripping generic area placeholders', () => {
    const urlWithAddr = buildHospitalGoogleSearchUrl('Max Hospital', 'Saket, New Delhi', 'consultation fee');
    expect(urlWithAddr).toContain('https://www.google.com/search?q=');
    expect(decodeURIComponent(urlWithAddr)).toBe('https://www.google.com/search?q=consultation fee for Max Hospital Saket, New Delhi');

    const urlGeneric = buildHospitalGoogleSearchUrl('Sunil Memorial Nursing Home', 'North India Area', 'phone number');
    expect(decodeURIComponent(urlGeneric)).toBe('https://www.google.com/search?q=phone number for Sunil Memorial Nursing Home');
  });

  it('only treats ratings as genuine when Pulse reviewCount > 0 or verified', () => {
    expect(hasGenuinePulseRating({ rating: 4.5, reviewCount: 0 })).toBe(false);
    expect(hasGenuinePulseRating({ rating: 4.0, reviewCount: 2 })).toBe(true);
    expect(hasGenuinePulseRating({ rating: 4.3, ratingVerified: false })).toBe(false);
    expect(hasGenuinePulseRating({ rating: 4.3, ratingVerified: true })).toBe(true);
  });
});
