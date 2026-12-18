import { describe, it, expect } from 'vitest';
import {
  getAddressPresentation,
  getConsultationFeePresentation,
  getDistancePresentation,
  getEmergencyPresentation,
  getRatingPresentation,
} from './hospitalPresentation';

describe('Unified Hospital Presentation Contract', () => {
  it('keeps emergency badges clean on ordinary cards and consistent across detail/comparison/emergency', () => {
    const divyaPrastha = { emergencyAvailable: true, emergencyVerified: false, emergencyStatus: 'LEGACY_UNVERIFIED' };
    expect(getEmergencyPresentation(divyaPrastha, 'card').showBadge).toBe(false);
    expect(getEmergencyPresentation(divyaPrastha, 'comparison').label).toBe('Emergency reported (unverified)');
    expect(getEmergencyPresentation(divyaPrastha, 'detail').label).toBe('Emergency reported (unverified)');
    expect(getEmergencyPresentation(divyaPrastha, 'emergency').label).toBe('Emergency reported (unverified)');
    expect(getEmergencyPresentation(divyaPrastha, 'emergency').isVerified24x7).toBe(false);

    const verified = { emergencyAvailable: true, emergencyVerified: true, emergencyStatus: 'VERIFIED_24X7' };
    expect(getEmergencyPresentation(verified, 'card').showBadge).toBe(true);
    expect(getEmergencyPresentation(verified, 'comparison').label).toBe('Verified 24×7 emergency');
    expect(getEmergencyPresentation(verified, 'comparison').isVerified24x7).toBe(true);
  });

  it('never displays 0.0 ratings for unrated hospitals', () => {
    const unrated = getRatingPresentation({ name: 'City Hospital', rating: 0, reviewCount: 0 });
    expect(unrated.hasRating).toBe(false);
    expect(unrated.displayText).not.toContain('0.0');

    const rated = getRatingPresentation({ name: 'City Hospital', rating: 4.5, reviewCount: 12 });
    expect(rated.hasRating).toBe(true);
    expect(rated.displayText).toBe('Pulse rating 4.5 (12)');
  });

  it('suppresses generic North India Area addresses and placeholder ₹10 fees', () => {
    expect(getAddressPresentation({ address: 'North India Area' }).displayText).toBeNull();
    expect(getAddressPresentation({ address: 'Dwarka Sector 10, New Delhi' }).displayText).toContain('Dwarka');
    expect(getConsultationFeePresentation({ averageCost: 10, costVerified: false })).toBeNull();
    expect(getConsultationFeePresentation({ averageCost: 600, costVerified: true })).toBe('₹600');
  });

  it('suppresses distance while location is unavailable', () => {
    expect(getDistancePresentation(1736.9, false)).toBeNull();
    expect(getDistancePresentation(0.8, true)).toBe('0.8 km');
  });
});
