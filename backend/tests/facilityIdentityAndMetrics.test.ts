import { computeAggregateMetrics, wilsonCI95 } from '../src/services/evaluationMetrics';
import { resolveFacilityIdentity } from '../src/services/facilityIdentityResolver';

describe('evaluationMetrics — reconciled micro/macro/weighted F1 & Wilson CIs', () => {
  it('reconciles the exact historical v2.3.1 counts (TP=4, FP=2, FN=12) cleanly', () => {
    const counts = {
      Pediatrics: { tp: 0, fp: 0, fn: 2, support: 2 },
      Cardiology: { tp: 0, fp: 0, fn: 1, support: 1 },
      Orthopedics: { tp: 0, fp: 0, fn: 2, support: 2 },
      Neurology: { tp: 0, fp: 0, fn: 1, support: 1 },
      Urology: { tp: 0, fp: 0, fn: 3, support: 3 },
      'Fertility & Reproductive Medicine': { tp: 2, fp: 1, fn: 1, support: 3 },
      Gynecology: { tp: 1, fp: 0, fn: 1, support: 2 },
      Gastroenterology: { tp: 0, fp: 0, fn: 1, support: 1 },
      AYUSH: { tp: 1, fp: 0, fn: 0, support: 1 },
      'Eye Care': { tp: 0, fp: 1, fn: 0, support: 0 },
    };
    const report = computeAggregateMetrics(counts);
    expect(report.micro.tp).toBe(4);
    expect(report.micro.fp).toBe(2);
    expect(report.micro.fn).toBe(12);
    expect(report.micro.precision.value).toBeCloseTo(0.6667, 3);
    expect(report.micro.recall.value).toBeCloseTo(0.25, 3);
    expect(report.micro.f1).toBeCloseTo(0.3636, 3);
    expect(report.totalCategories).toBe(10);
    expect(report.positiveSupportCategories).toBe(9);
    // All 10 categories (Eye Care F1 = 0 included): (0.6667 + 0.6667 + 1.0) / 10 = 0.2333
    expect(report.macroAllCategoriesF1).toBeCloseTo(0.2333, 3);
    // 9 positive-support categories only: (0.6667 + 0.6667 + 1.0) / 9 = 0.2593 (explains prior 0.259!)
    expect(report.macroPositiveSupportOnlyF1).toBeCloseTo(0.2593, 3);
  });

  it('handles zero-denominator Wilson CIs safely without NaN', () => {
    const ci = wilsonCI95(0, 0);
    expect(ci.value).toBeNull();
    expect(ci.ci95Low).toBeNull();
    expect(ci.ci95High).toBeNull();
  });
});

describe('facilityIdentityResolver — branch vs parent org vs mismatch protection', () => {
  it('rejects repurposed spam domains and brand-unit mismatches', () => {
    const spam = resolveFacilityIdentity(
      { id: '1', name: 'New Life Hospital Bangalore', city: 'Bengaluru' },
      { url: 'https://newlifehospital.in/', pageTitle: 'Best Slot Gacor Online Casino' }
    );
    expect(spam.status).toBe('REJECTED_MISMATCH');

    const unitMismatch = resolveFacilityIdentity(
      { id: '2', name: 'Apollo Diagnostics', city: 'Bengaluru' },
      { url: 'https://apollowhitedental.com/', pageTitle: 'Apollo White Dental Care' }
    );
    expect(unitMismatch.status).toBe('REJECTED_MISMATCH');
  });

  it('distinguishes parent organization match from branch-confirmed match', () => {
    const parentOnly = resolveFacilityIdentity(
      { id: '3', name: 'Apollo Cradle Jayanagar', city: 'Jayanagar' },
      { url: 'https://www.apollocradle.com/', pageTitle: 'Apollo Cradle India', plainTextSample: 'Best maternity hospital across India.' }
    );
    expect(parentOnly.status).toBe('MATCHED_PARENT_ORG_ONLY');

    const branchMatch = resolveFacilityIdentity(
      { id: '4', name: 'Accord Multi Speciality Hospital', city: 'Bhuj', postalCode: '370001' },
      { url: 'https://www.accordhospital.com/', pageTitle: 'Accord Multispeciality Hospital Bhuj', plainTextSample: 'Located in Bhuj 370001.' }
    );
    expect(branchMatch.status).toBe('MATCHED_BRANCH');
    expect(branchMatch.confidence).toBeGreaterThanOrEqual(0.45);
  });
});
