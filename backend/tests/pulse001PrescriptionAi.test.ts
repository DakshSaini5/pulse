import 'dotenv/config';
import express from 'express';
import request from 'supertest';
import * as jwt from 'jsonwebtoken';
import { CANDIDATE_MODELS, generateContentWithFallback } from '../src/services/gemini';
import * as aiService from '../src/services/ai';
import * as accountSecurity from '../src/utils/accountSecurity';
import { prisma } from '../src/db';
import prescriptionRoutes from '../src/routes/prescriptions';

describe('PULSE-001 Prescription Explanation Pipeline (Mocked Gemini)', () => {
  const app = express();
  app.use(express.json());
  app.use('/api/prescriptions', prescriptionRoutes);

  const secret = process.env.JWT_SECRET || 'pulse-test-jwt-secret-key-32-chars!!';
  const token = jwt.sign({ id: 'u-p001', email: 'p001@pulse.local', role: 'USER', purpose: 'access', v: 1 }, secret, { expiresIn: '15m' });

  beforeEach(() => {
    jest.spyOn(accountSecurity, 'getUserTokenVersion').mockResolvedValue(1);
    jest.spyOn(prisma.prescription, 'findFirst').mockResolvedValue({
      id: 'pres-p001',
      userId: 'u-p001',
      status: 'OCR_COMPLETED',
      ocrResult: { rawText: 'Tr Belladonna 15 ml\nAmphojel qsad 120 ml' },
    } as any);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('attempts gemini-flash-latest first and falls back cleanly within bounded budget', async () => {
    expect(CANDIDATE_MODELS[0]).toBe('gemini-flash-latest');

    const attempted: string[] = [];
    const mockGenAI: any = {
      getGenerativeModel: ({ model }: { model: string }) => {
        attempted.push(model);
        return {
          generateContent: async () => {
            if (model === 'gemini-flash-latest') {
              throw new Error('Transient 503 on first candidate');
            }
            return {
              response: {
                text: () => JSON.stringify({ medicines: [{ name: 'Amphojel', dosage: '120 ml', instructions: '', simplifiedExplanation: 'Antacid suspension.', sideEffects: 'Constipation', drugInteractions: 'Space from other drugs' }] }),
              },
            };
          },
        };
      },
    };

    const res = await generateContentWithFallback(mockGenAI, 'test prompt', {}, undefined, 5000);
    expect(attempted[0]).toBe('gemini-flash-latest');
    expect(attempted[1]).toBe('gemini-2.0-flash');
    expect(res.modelName).toBe('gemini-2.0-flash');
  });

  it('transitions to ANALYZED only after successful validated AI explanation', async () => {
    jest.spyOn(aiService, 'enrichMedicinesWithGemini').mockResolvedValueOnce({
      medicines: [
        {
          name: 'Amphojel',
          dosage: '120 ml',
          instructions: 'After meals',
          simplifiedExplanation: 'Helps soothe stomach acidity.',
          sideEffects: 'Mild constipation',
          drugInteractions: 'Take 2 hours apart from antibiotics',
        },
      ],
      tokensUsed: 320,
      aiError: false,
    });

    const txMock = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'pres-p001' }]),
      prescriptionAnalysis: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      prescription: {
        update: jest.fn().mockResolvedValue({
          id: 'pres-p001',
          userId: 'u-p001',
          status: 'ANALYZED',
          ocrResult: { rawText: 'Amphojel 120 ml' },
          prescriptionAnalysis: [{ medicineName: 'Amphojel', dosage: '120 ml', simplifiedExplanation: 'Helps soothe stomach acidity.' }],
        }),
      },
      aIUsage: { create: jest.fn().mockResolvedValue({}) },
    };
    jest.spyOn(prisma, '$transaction').mockImplementationOnce(async (cb: any) => cb(txMock));

    const res = await request(app)
      .post('/api/prescriptions/pres-p001/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({
        verifiedData: {
          rawText: 'Amphojel 120 ml',
          medicines: [{ name: 'Amphojel', dosage: '120 ml', instructions: 'After meals' }],
        },
      });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ANALYZED');
    expect(res.body.prescriptionAnalysis[0].simplifiedExplanation).toContain('stomach acidity');
  });

  it('returns 503 AI_UNAVAILABLE and preserves OCR_COMPLETED on Gemini auth/malformed failure', async () => {
    const txSpy = jest.spyOn(prisma, '$transaction');
    jest.spyOn(aiService, 'enrichMedicinesWithGemini').mockResolvedValueOnce({
      medicines: [],
      tokensUsed: 0,
      aiError: true,
    });

    const res = await request(app)
      .post('/api/prescriptions/pres-p001/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({
        verifiedData: {
          rawText: 'Tr Belladonna 15 ml',
          medicines: [{ name: 'Tr Belladonna', dosage: '15 ml', instructions: '' }],
        },
      });

    expect(res.status).toBe(503);
    expect(res.body.code).toBe('AI_UNAVAILABLE');
    expect(txSpy).not.toHaveBeenCalled();
  });

  it('marks malformed Gemini JSON output as aiError: true rather than silently succeeding', async () => {
    process.env.GEMINI_API_KEY = 'mock-key-for-unit-test';
    const geminiMod = require('../src/services/gemini');
    jest.spyOn(geminiMod, 'generateContentWithFallback').mockResolvedValueOnce({
      modelName: 'gemini-flash-latest',
      result: { response: { text: () => '{bad-json', usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } } },
    });

    const res: any = await aiService.enrichMedicinesWithGemini([{ name: 'Amphojel', dosage: '120 ml', instructions: '' }]);
    expect(res.aiError).toBe(true);
  });
});
