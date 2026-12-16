import { describe, it, expect } from 'vitest';
import { evaluateDosageSafety, evaluatePrescriptionDosages } from './dosageSafety';

describe('dosageSafety frontend helper', () => {
  it('flags Paracetamol 500g as HIGH severity while allowing 500mg', () => {
    expect(evaluateDosageSafety('Paracetamol', '500g')?.severity).toBe('HIGH');
    expect(evaluateDosageSafety('Paracetamol', '500mg')).toBeNull();
  });

  it('flags missing unit and evaluates multiple medicines', () => {
    const flags = evaluatePrescriptionDosages([
      { name: 'Paracetamol', dosage: '500g' },
      { name: 'Ibuprofen', dosage: '400' },
      { name: 'Azithromycin', dosage: '500mg' },
    ]);
    expect(flags).toHaveLength(2);
  });
});
