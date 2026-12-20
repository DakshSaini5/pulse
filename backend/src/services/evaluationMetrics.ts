/**
 * Pulse Healthcare — Corrected Classification Evaluation Metrics Module.
 *
 * Separates claim truth from evidence relevance, handles zero-support categories
 * transparently, computes micro/macro/weighted averaging, and reports Wilson 95%
 * confidence intervals so small-sample uncertainty is always explicit.
 */

export type ClaimTruthStatus = 'CONFIRMED' | 'CONTRADICTED' | 'UNKNOWN' | 'CONFLICTING';

export type EvidenceRelevance =
  | 'DEPARTMENT_LISTING'
  | 'SERVICE_LISTING'
  | 'PROCEDURE_LISTING'
  | 'EDUCATIONAL_ARTICLE'
  | 'DISEASE_MENTION'
  | 'DOCTOR_QUALIFICATION'
  | 'TESTIMONIAL'
  | 'GROUP_MARKETING'
  | 'OTHER_BRANCH'
  | 'INVALID_DOMAIN'
  | 'TRUNCATED_CONTEXT'
  | 'UNCERTAIN';

export interface CategoryCounts {
  tp: number;
  fp: number;
  fn: number;
  support: number;
}

export interface RateWithCI {
  value: number | null;
  n: number;
  ci95Low: number | null;
  ci95High: number | null;
}

export interface CategoryMetrics extends CategoryCounts {
  precision: RateWithCI;
  recall: RateWithCI;
  f1: number | null;
}

export interface AggregateMetricsReport {
  evaluationUnit: 'facility_specialty_claim';
  totalCategories: number;
  positiveSupportCategories: number;
  micro: {
    tp: number;
    fp: number;
    fn: number;
    precision: RateWithCI;
    recall: RateWithCI;
    f1: number | null;
  };
  macroAllCategoriesF1: number | null;
  macroPositiveSupportOnlyF1: number | null;
  weightedF1: number | null;
  perCategory: Record<string, CategoryMetrics>;
}

/**
 * Wilson score 95% confidence interval for a binomial proportion k / n.
 */
export function wilsonCI95(k: number, n: number): RateWithCI {
  if (n <= 0) {
    return { value: null, n: 0, ci95Low: null, ci95High: null };
  }
  const z = 1.959963984540054;
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / denom;
  return {
    value: Number(p.toFixed(4)),
    n,
    ci95Low: Number(Math.max(0, center - margin).toFixed(4)),
    ci95High: Number(Math.min(1, center + margin).toFixed(4)),
  };
}

export function computeF1(tp: number, fp: number, fn: number): number | null {
  const denom = 2 * tp + fp + fn;
  if (denom <= 0) return null;
  return Number(((2 * tp) / denom).toFixed(4));
}

/**
 * Computes transparent micro, macro (all categories vs positive-support only),
 * and weighted F1 metrics without silently dropping zero-support categories.
 */
export function computeAggregateMetrics(
  perCategoryCounts: Record<string, CategoryCounts>
): AggregateMetricsReport {
  let totalTp = 0;
  let totalFp = 0;
  let totalFn = 0;
  let totalSupport = 0;

  const perCategory: Record<string, CategoryMetrics> = {};
  const allF1s: number[] = [];
  const posF1s: number[] = [];
  let weightedSum = 0;

  for (const [cat, c] of Object.entries(perCategoryCounts)) {
    totalTp += c.tp;
    totalFp += c.fp;
    totalFn += c.fn;
    totalSupport += c.support;

    const precision = wilsonCI95(c.tp, c.tp + c.fp);
    const recall = wilsonCI95(c.tp, c.tp + c.fn);
    const f1 = computeF1(c.tp, c.fp, c.fn);

    perCategory[cat] = {
      ...c,
      precision,
      recall,
      f1,
    };

    allF1s.push(f1 ?? 0);
    if (c.support > 0) {
      posF1s.push(f1 ?? 0);
      weightedSum += (f1 ?? 0) * c.support;
    }
  }

  return {
    evaluationUnit: 'facility_specialty_claim',
    totalCategories: allF1s.length,
    positiveSupportCategories: posF1s.length,
    micro: {
      tp: totalTp,
      fp: totalFp,
      fn: totalFn,
      precision: wilsonCI95(totalTp, totalTp + totalFp),
      recall: wilsonCI95(totalTp, totalTp + totalFn),
      f1: computeF1(totalTp, totalFp, totalFn),
    },
    macroAllCategoriesF1: allF1s.length
      ? Number((allF1s.reduce((a, b) => a + b, 0) / allF1s.length).toFixed(4))
      : null,
    macroPositiveSupportOnlyF1: posF1s.length
      ? Number((posF1s.reduce((a, b) => a + b, 0) / posF1s.length).toFixed(4))
      : null,
    weightedF1: totalSupport > 0 ? Number((weightedSum / totalSupport).toFixed(4)) : null,
    perCategory,
  };
}
