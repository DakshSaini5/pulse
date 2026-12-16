export interface DosageSafetyFlag {
  medicineName: string;
  dosage: string;
  severity: 'HIGH' | 'AMBIGUOUS';
  reason: string;
}

/**
 * Evaluates a medication dosage string for implausible quantities or ambiguous units.
 * Never silently alters or corrects the original dosage text.
 */
export function evaluateDosageSafety(medicineName: string, dosage: string): DosageSafetyFlag | null {
  const name = (medicineName || '').trim();
  const raw = (dosage || '').trim();
  if (!name) return null;

  if (!raw) {
    return {
      medicineName: name,
      dosage: raw,
      severity: 'AMBIGUOUS',
      reason: `No dosage unit or amount specified for ${name}. Confirm exact dose with your doctor or pharmacist.`,
    };
  }

  const match = raw.match(/(\d+(?:\.\d+)?)\s*(kg|g|gm|grams?|mg|mcg|ug|ml|l|iu|units?|tabs?|tablets?|caps?|capsules?)?\b/i);
  if (!match) {
    return {
      medicineName: name,
      dosage: raw,
      severity: 'AMBIGUOUS',
      reason: `Unrecognized dosage format "${raw}" for ${name}. Verify exact strength on the physical prescription.`,
    };
  }

  const value = parseFloat(match[1]);
  const unit = (match[2] || '').toLowerCase();

  if (!Number.isFinite(value) || value <= 0) {
    return {
      medicineName: name,
      dosage: raw,
      severity: 'HIGH',
      reason: `Non-positive dosage "${raw}" for ${name}. Confirm with a licensed clinician.`,
    };
  }

  if (!unit) {
    return {
      medicineName: name,
      dosage: raw,
      severity: 'AMBIGUOUS',
      reason: `Dosage "${raw}" for ${name} is missing a unit (e.g., mg, ml). Confirm exact unit before taking.`,
    };
  }

  if (/^kg$/i.test(unit)) {
    return {
      medicineName: name,
      dosage: raw,
      severity: 'HIGH',
      reason: `Implausible unit "${raw}" for ${name}. Confirm exact prescription strength with a doctor or pharmacist.`,
    };
  }

  if (/^(g|gm|grams?)$/i.test(unit) && value >= 10) {
    return {
      medicineName: name,
      dosage: raw,
      severity: 'HIGH',
      reason: `Implausible quantity "${raw}" for ${name} (may be an OCR misread of mg). Do not take without pharmacist/doctor confirmation.`,
    };
  }

  if (/^mg$/i.test(unit) && value > 5000) {
    return {
      medicineName: name,
      dosage: raw,
      severity: 'HIGH',
      reason: `Unusually high milligram quantity "${raw}" for ${name}. Confirm exact dose with a doctor or pharmacist.`,
    };
  }

  if (/^ml$/i.test(unit) && value > 500) {
    return {
      medicineName: name,
      dosage: raw,
      severity: 'HIGH',
      reason: `Unusually large liquid volume "${raw}" for ${name}. Confirm exact dose with a doctor or pharmacist.`,
    };
  }

  if (/^(tabs?|tablets?|caps?|capsules?)$/i.test(unit) && value > 10) {
    return {
      medicineName: name,
      dosage: raw,
      severity: 'HIGH',
      reason: `Unusually high unit count "${raw}" per dose for ${name}. Confirm exact frequency and dose with a doctor.`,
    };
  }

  return null;
}

export function evaluatePrescriptionDosages(
  medicines: Array<{ name?: string; medicineName?: string; dosage?: string }>
): DosageSafetyFlag[] {
  const flags: DosageSafetyFlag[] = [];
  for (const m of medicines) {
    const flag = evaluateDosageSafety(m.name || m.medicineName || '', m.dosage || '');
    if (flag) flags.push(flag);
  }
  return flags;
}
