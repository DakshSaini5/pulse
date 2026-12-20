import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { MobileBottomNav } from '@web/components/MobileBottomNav';

const mockUseAuth = vi.fn();
vi.mock('@core/context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

describe('Session stability & navigation guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('routes Account tab to /profile when user is authenticated', () => {
    mockUseAuth.mockReturnValue({
      user: { id: 'u1', name: 'Test User', email: 'test@pulse.in', role: 'USER' },
      authStatus: 'authenticated',
      loading: false,
    });
    render(
      <MemoryRouter>
        <MobileBottomNav />
      </MemoryRouter>
    );
    const link = screen.getByText('Account').closest('a');
    expect(link?.getAttribute('href')).toBe('/profile');
  });

  it('routes Account tab to /profile (NOT /login) during session hydration', () => {
    mockUseAuth.mockReturnValue({
      user: null,
      authStatus: 'hydrating',
      loading: true,
    });
    render(
      <MemoryRouter>
        <MobileBottomNav />
      </MemoryRouter>
    );
    const link = screen.getByText('Account').closest('a');
    expect(link?.getAttribute('href')).toBe('/profile');
  });

  it('routes Account tab to /profile (NOT /login) during transient_unavailable recovery', () => {
    mockUseAuth.mockReturnValue({
      user: null,
      authStatus: 'transient_unavailable',
      loading: false,
    });
    render(
      <MemoryRouter>
        <MobileBottomNav />
      </MemoryRouter>
    );
    const link = screen.getByText('Account').closest('a');
    expect(link?.getAttribute('href')).toBe('/profile');
  });

  it('routes Account tab to /login only when explicitly unauthenticated', () => {
    mockUseAuth.mockReturnValue({
      user: null,
      authStatus: 'unauthenticated',
      loading: false,
    });
    render(
      <MemoryRouter>
        <MobileBottomNav />
      </MemoryRouter>
    );
    const link = screen.getByText('Account').closest('a');
    expect(link?.getAttribute('href')).toBe('/login');
  });
});
