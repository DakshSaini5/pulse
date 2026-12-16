import 'dotenv/config';
import express from 'express';
import request from 'supertest';
import * as jwt from 'jsonwebtoken';
import { evaluateDosageSafety, evaluatePrescriptionDosages } from '../src/utils/dosageSafety';
import { prisma } from '../src/db';
import * as accountSecurity from '../src/utils/accountSecurity';
import prescriptionRoutes from '../src/routes/prescriptions';

describe('PULSE-002 Prescription Dosage Safety', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('flags implausible Paracetamol 500g dosage as HIGH severity without altering text', () => {
    const flag = evaluateDosageSafety('Paracetamol', '500g');
    expect(flag).not.toBeNull();
    expect(flag!.severity).toBe('HIGH');
    expect(flag!.dosage).toBe('500g');
    expect(flag!.reason).toContain('500g');
  });

  it('allows normal therapeutic dosages like 500mg or 650mg or 5ml', () => {
    expect(evaluateDosageSafety('Paracetamol', '500mg')).toBeNull();
    expect(evaluateDosageSafety('Paracetamol', '650 mg')).toBeNull();
    expect(evaluateDosageSafety('Amoxicillin Syrup', '5ml')).toBeNull();
  });

  it('flags missing or unitless dosages as AMBIGUOUS', () => {
    expect(evaluateDosageSafety('Metformin', '')?.severity).toBe('AMBIGUOUS');
    expect(evaluateDosageSafety('Metformin', '500')?.severity).toBe('AMBIGUOUS');
  });

  it('evaluates batch prescription items accurately', () => {
    const flags = evaluatePrescriptionDosages([
      { name: 'Paracetamol', dosage: '500g' },
      { name: 'Cetirizine', dosage: '10mg' },
    ]);
    expect(flags).toHaveLength(1);
    expect(flags[0].medicineName).toBe('Paracetamol');
  });

  it('enforces server-side 422 on POST /api/prescriptions/:id/verify for unconfirmed Paracetamol 500g', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/prescriptions', prescriptionRoutes);

    const secret = process.env.JWT_SECRET || 'pulse-test-jwt-secret-key-32-chars!!';
    const token = jwt.sign({ id: 'u-1', email: 'test@pulse.local', role: 'USER', purpose: 'access', v: 1 }, secret, { expiresIn: '15m' });
    jest.spyOn(accountSecurity, 'getUserTokenVersion').mockResolvedValue(1);
    jest.spyOn(prisma.prescription, 'findFirst').mockResolvedValue({
      id: 'p-1',
      userId: 'u-1',
      ocrResult: { rawText: 'Paracetamol 500g' },
    } as any);

    const res = await request(app)
      .post('/api/prescriptions/p-1/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({
        verifiedData: {
          rawText: 'Paracetamol 500g',
          medicines: [{ name: 'Paracetamol', dosage: '500g', instructions: '' }],
        },
      });

    expect(res.status).toBe(422);
    expect(res.body.requiresDosageConfirmation).toBe(true);
    expect(res.body.dosageWarnings[0].dosage).toBe('500g');
  });
});
