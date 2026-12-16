import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { PrescriptionCenter } from './PrescriptionCenter';

const mockVerify = vi.fn();
const mockGetAll = vi.fn();
const mockAuthState = {
  user: { id: 'u1', name: 'Test User', email: 'test@pulse.local', role: 'USER' },
  loading: false,
};

vi.mock('@core/context/AuthContext', () => ({
  useAuth: () => mockAuthState,
}));

vi.mock('@core/services/api', () => ({
  prescriptionAPI: {
    getAll: (...args: any[]) => mockGetAll(...args),
    verify: (...args: any[]) => mockVerify(...args),
    upload: vi.fn(),
    delete: vi.fn(),
    checkInteractions: vi.fn(),
  },
}));

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

describe('PrescriptionCenter 503 AI_UNAVAILABLE handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAll.mockResolvedValue([
      {
        id: 'pres-1',
        fileUrl: '/api/files/prescriptions/pres-1',
        status: 'OCR_COMPLETED',
        createdAt: new Date().toISOString(),
        ocrResult: { rawText: 'Amphojel 120 ml', confidence: 0.9 },
        prescriptionAnalysis: [],
      },
    ]);
  });

  it('preserves extracted medicines on 503 AI_UNAVAILABLE and allows manual retry', async () => {
    mockVerify.mockRejectedValueOnce({
      response: {
        status: 503,
        data: {
          message: 'AI prescription explanation service is temporarily unavailable. Your extracted medicines are preserved; please try again.',
          code: 'AI_UNAVAILABLE',
        },
      },
    });

    render(
      <MemoryRouter>
        <PrescriptionCenter />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByDisplayValue('Amphojel')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Confirm and explain in plain English/i }));
    // Acknowledge AI modal
    const proceedBtn = await screen.findByRole('button', { name: /I Understand/i });
    fireEvent.click(proceedBtn);

    await waitFor(() => {
      expect(screen.getByText(/temporarily unavailable/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Retry analysis/i })).toBeInTheDocument();
    });

    // Extracted medicine remains preserved without re-upload
    expect(screen.getByDisplayValue('Amphojel')).toBeInTheDocument();

    // Retry succeeds
    mockVerify.mockResolvedValueOnce({
      id: 'pres-1',
      fileUrl: '/api/files/prescriptions/pres-1',
      status: 'ANALYZED',
      createdAt: new Date().toISOString(),
      ocrResult: { rawText: 'Amphojel 120 ml', confidence: 0.9 },
      prescriptionAnalysis: [
        {
          id: 'pa-1',
          medicineName: 'Amphojel',
          dosage: '120 ml',
          instructions: '',
          simplifiedExplanation: 'Helps soothe stomach acidity.',
          sideEffects: 'Mild constipation',
          drugInteractions: 'Check with pharmacist',
        },
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: /Retry analysis/i }));

    await waitFor(() => {
      expect(screen.getByText(/Helps soothe stomach acidity/i)).toBeInTheDocument();
    });
  });
});
