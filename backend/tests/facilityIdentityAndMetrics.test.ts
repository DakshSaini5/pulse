import { computeAggregateMetrics, wilsonCI95 } from '../src/services/evaluationMetrics';
import { resolveFacilityIdentity } from '../src/services/facilityIdentityResolver';
import { evaluatePublicationEligibility, EnrichedClaimSchema } from '../src/scripts/enrich-multispeciality-batch';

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
    expect(report.macroAllCategoriesF1).toBeCloseTo(0.2333, 3);
    expect(report.macroPositiveSupportOnlyF1).toBeCloseTo(0.2593, 3);
  });

  it('handles zero-denominator Wilson CIs safely without NaN', () => {
    const ci = wilsonCI95(0, 0);
    expect(ci.value).toBeNull();
    expect(ci.ci95Low).toBeNull();
    expect(ci.ci95High).toBeNull();
  });
});

describe('facilityIdentityResolver v2 — adversarial branch vs parent org protection', () => {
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

  it('prevents unrestricted substring false matches (e.g. "ram" inside "paramount")', () => {
    const res = resolveFacilityIdentity(
      { id: 'sub1', name: 'Ram Hospital', city: 'Delhi' },
      { url: 'https://paramount.example/', pageTitle: 'Paramount Wellness' }
    );
    expect(res.status).toBe('REJECTED_MISMATCH');
  });

  it('rejects shared toll-free chain phone numbers (1800/1860) as branch proof', () => {
    const res = resolveFacilityIdentity(
      { id: 'tf1', name: 'Apollo Cradle', city: 'Bengaluru', phone: '1860-500-4424' },
      { url: 'https://www.apollocradle.com/', pageTitle: 'Apollo Cradle India', plainTextSample: 'Call 1860-500-4424 pan India.' }
    );
    expect(res.status).not.toBe('MATCHED_BRANCH');
  });

  it('does NOT accept a single name token + incidental city body mention as MATCHED_BRANCH', () => {
    const res = resolveFacilityIdentity(
      { id: 'inc1', name: 'Yashoda Hospital', city: 'Delhi' },
      { url: 'https://yashodachain.example/', pageTitle: 'Yashoda Group', plainTextSample: 'Serving patients from Delhi, Mumbai, and Chennai.' }
    );
    expect(res.status).toBe('MATCHED_PARENT_ORG_ONLY');
  });

  it('flags conflicting postal codes as AMBIGUOUS', () => {
    const res = resolveFacilityIdentity(
      { id: 'pin1', name: 'Accord Hospital', city: 'Bhuj', postalCode: '370001' },
      { url: 'https://www.accordhospital.com/', pageTitle: 'Accord Hospital Bhuj', postalCode: '110001', plainTextSample: 'Bhuj branch' }
    );
    expect(res.status).toBe('AMBIGUOUS');
    expect(res.conflicts.length).toBeGreaterThan(0);
  });

  it('does NOT double-count correlated locality and city tokens (e.g., Iritty + Iritty) or Indian states', () => {
    const corr = resolveFacilityIdentity(
      { id: 'c1', name: 'Amala Hospital', city: 'Iritty', locality: 'Iritty' },
      { url: 'https://amalahospital.com/', pageTitle: 'Amala Hospital Iritty' }
    );
    expect(corr.branchSpecificSignalCount).toBe(1);
    expect(corr.status).toBe('AMBIGUOUS');

    const stateOnly = resolveFacilityIdentity(
      { id: 's1', name: 'Apex Hospital', city: 'Gujarat', locality: 'Gujarat' },
      { url: 'https://apexhospital.example/', pageTitle: 'Apex Hospital Gujarat' }
    );
    expect(stateOnly.branchSpecificSignalCount).toBe(0);
    expect(stateOnly.status).toBe('MATCHED_PARENT_ORG_ONLY');
  });

  it('rejects former doctor affiliations (Accord #1), planned/discontinued services, hidden HTML, and dialysis-only Nephrology', () => {
    const accord = evaluatePublicationEligibility({
      excerpt: "Formerly a Professor in the Department of Pediatrics at Gujarat Adani Institute of Medical Sciences, Dr. Alka's expertise extends beyond clinical practice",
      claimValue: 'Pediatrics',
      identityStatus: 'MATCHED_BRANCH',
      heuristicStrength: 0.85,
      truncated: false,
      relation: 'OFFERS_DEPARTMENT',
    });
    expect(accord.eligibleForPublication).toBe(false);
    expect(accord.rejectionReasons).toContain('FORMER_DOCTOR_AFFILIATION');

    const dialysisOnly = evaluatePublicationEligibility({
      excerpt: 'Our facility offers 24 hour Dialysis Department and emergency care',
      claimValue: 'Nephrology',
      identityStatus: 'MATCHED_BRANCH',
      heuristicStrength: 0.8,
      truncated: false,
      relation: 'OFFERS_DEPARTMENT',
    });
    expect(dialysisOnly.eligibleForPublication).toBe(false);
    expect(dialysisOnly.rejectionReasons).toContain('DIALYSIS_ONLY_NOT_NEPHROLOGY');

    expect(
      evaluatePublicationEligibility({
        excerpt: 'Cardiology department coming soon in 2027',
        claimValue: 'Cardiology',
        identityStatus: 'MATCHED_BRANCH',
        heuristicStrength: 0.9,
        truncated: false,
        relation: 'OFFERS_DEPARTMENT',
      }).rejectionReasons
    ).toContain('PLANNED_OR_UPCOMING');

    expect(
      evaluatePublicationEligibility({
        excerpt: '<!-- Cardiology department -->',
        claimValue: 'Cardiology',
        identityStatus: 'MATCHED_BRANCH',
        heuristicStrength: 0.9,
        truncated: false,
        relation: 'OFFERS_DEPARTMENT',
      }).rejectionReasons
    ).toContain('HIDDEN_OR_COMMENT_HTML');
  });

  it('confirms MATCHED_BRANCH when >= 2 independent branch signals agree without conflict', () => {
    const res = resolveFacilityIdentity(
      { id: 'ok1', name: 'Accord Multi Speciality Hospital', city: 'Bhuj', locality: 'Bhuj', postalCode: '370001', phone: '02832-255000' },
      { url: 'https://www.accordhospital.com/', pageTitle: 'Accord Multispeciality Hospital Bhuj', plainTextSample: 'Bhuj 370001 Phone 02832255000' }
    );
    expect(res.status).toBe('MATCHED_BRANCH');
    expect(res.branchSpecificSignalCount).toBeGreaterThanOrEqual(2);
    expect(res.heuristicStrength).toBeGreaterThanOrEqual(0.65);
  });
});

describe('enrich-multispeciality-batch publication eligibility & Zod guard', () => {
  it('blocks claims with empty excerpt, truncated context, low strength, or parent-org-only identity', () => {
    expect(
      evaluatePublicationEligibility({
        excerpt: '',
        identityStatus: 'MATCHED_BRANCH',
        heuristicStrength: 0.9,
        truncated: false,
        relation: 'OFFERS_DEPARTMENT',
      }).eligibleForPublication
    ).toBe(false);

    expect(
      evaluatePublicationEligibility({
        excerpt: 'Departments: Cardiology, Orthopedics, Pediatrics',
        identityStatus: 'MATCHED_BRANCH',
        heuristicStrength: 0.9,
        truncated: true,
        relation: 'OFFERS_DEPARTMENT',
      }).eligibleForPublication
    ).toBe(false);

    expect(
      evaluatePublicationEligibility({
        excerpt: 'Departments: Cardiology, Orthopedics, Pediatrics',
        identityStatus: 'MATCHED_BRANCH',
        heuristicStrength: 0.45,
        truncated: false,
        relation: 'OFFERS_DEPARTMENT',
      }).eligibleForPublication
    ).toBe(false);

    expect(
      evaluatePublicationEligibility({
        excerpt: 'Departments: Cardiology, Orthopedics, Pediatrics',
        identityStatus: 'MATCHED_PARENT_ORG_ONLY',
        heuristicStrength: 0.9,
        truncated: false,
        relation: 'OFFERS_DEPARTMENT',
      }).eligibleForPublication
    ).toBe(false);
  });

  it('allows valid branch-matched non-truncated claims with real excerpts and validates schema', () => {
    const elig = evaluatePublicationEligibility({
      excerpt: 'Departments: Cardiology, Orthopedics, Pediatrics',
      identityStatus: 'MATCHED_BRANCH',
      heuristicStrength: 0.75,
      truncated: false,
      relation: 'OFFERS_DEPARTMENT',
    });
    expect(elig.eligibleForPublication).toBe(true);
    expect(elig.evidenceStatus).toBe('SOURCE_REPORTED');

    const ok = EnrichedClaimSchema.safeParse({
      facilityId: 'abc',
      facilityName: 'Accord Hospital',
      dimension: 'specialty',
      value: 'Cardiology',
      evidenceStatus: elig.evidenceStatus,
      eligibleForPublication: elig.eligibleForPublication,
      identityStatus: 'MATCHED_BRANCH',
      heuristicStrength: 0.75,
      branchSpecificSignalCount: 2,
      identitySignals: ['postal_match:370001', 'city_title_or_url:bhuj'],
      identityConflicts: [],
      evidenceRelevance: 'DEPARTMENT_LISTING',
      sourceId: 'OFFICIAL_WEBSITE',
      sourceUrl: 'https://www.accordhospital.com/',
      finalResolvedUrl: 'https://www.accordhospital.com/',
      excerpt: 'Departments: Cardiology, Orthopedics, Pediatrics',
      observedAt: new Date().toISOString(),
      truncated: false,
      extractionMethod: 'context_aware_html_v2',
      classifierVersion: 'pulse-intel-v2.3.1',
      reviewStatus: 'AI_ASSISTED_NOT_HUMAN_VERIFIED',
    });
    expect(ok.success).toBe(true);
  });
});
