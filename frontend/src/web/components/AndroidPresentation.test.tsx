import React from 'react';
import '@testing-library/jest-dom';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let mockIsNativeApp = false;
let mockAuthState: {
  user: { id: string; name: string; email: string; role: string } | null;
  loading: boolean;
  logout: () => void;
} = {
  user: null,
  loading: false,
  logout: vi.fn(),
};

vi.mock('@core/utils/platform', () => ({
  get isNativeApp() {
    return mockIsNativeApp;
  },
  useKeyboardActive: () => false,
}));

vi.mock('@core/context/AuthContext', () => ({
  useAuth: () => mockAuthState,
}));

vi.mock('@core/context/LocationContext', () => ({
  useUserLocation: () => ({
    latitude: 12.9716,
    longitude: 77.5946,
    label: 'Bengaluru',
    locationStatus: 'granted',
    requestGPSLocation: vi.fn(),
    setManualLocation: vi.fn(),
  }),
}));

vi.mock('@core/services/api', () => ({
  emergencyAPI: { getContacts: vi.fn().mockResolvedValue([]), triggerPanic: vi.fn() },
  hospitalAPI: {
    getSaved: vi.fn().mockResolvedValue([]),
    autocomplete: vi.fn().mockResolvedValue({ hospitals: [], specialties: [] }),
  },
  prescriptionAPI: { getAll: vi.fn().mockResolvedValue([]) },
  trendAPI: { getTrends: vi.fn().mockResolvedValue([]) },
}));

vi.mock('./NotificationCenter', () => ({
  NotificationCenter: () => <div data-testid="notifications" />,
}));

vi.mock('./ChatAssistant', () => ({
  default: () => <div data-testid="chat-assistant" />,
}));

import { Layout } from './Layout';
import { Landing } from '../pages/Landing';
import { PublicLanding } from '../pages/PublicLanding';

describe('Android vs Website presentation boundaries (Batches 1 & 2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.setItem('pulse_privacy_accepted', 'true');
    mockIsNativeApp = false;
    mockAuthState = { user: null, loading: false, logout: vi.fn() };
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: true,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('keeps website footer and promotional badges visible on web (isNativeApp = false)', () => {
    mockIsNativeApp = false;
    render(
      <MemoryRouter>
        <Layout>
          <div>Page content</div>
        </Layout>
      </MemoryRouter>
    );

    expect(screen.getByText('App coming soon')).toBeInTheDocument();
    expect(screen.getByText('Google Play')).toBeInTheDocument();
    expect(screen.getByText('App Store')).toBeInTheDocument();
    expect(screen.getByText('Get started')).toBeInTheDocument();
  });

  it('hides website footer and Get started during auth hydration in Android (isNativeApp = true)', () => {
    mockIsNativeApp = true;
    mockAuthState = { user: null, loading: true, logout: vi.fn() };
    render(
      <MemoryRouter>
        <Layout>
          <div>Page content</div>
        </Layout>
      </MemoryRouter>
    );

    expect(screen.queryByText('App coming soon')).not.toBeInTheDocument();
    expect(screen.queryByText('Google Play')).not.toBeInTheDocument();
    expect(screen.queryByText('Get started')).not.toBeInTheDocument();
    expect(screen.queryByText('Sign in')).not.toBeInTheDocument();
  });

  it('retains Support & Legal links in Android mobile menu when footer is hidden', () => {
    mockIsNativeApp = true;
    mockAuthState = { user: { id: '1', name: 'Test User', email: 'test@pulse.in', role: 'USER' }, loading: false, logout: vi.fn() };
    render(
      <MemoryRouter>
        <Layout>
          <div>Page content</div>
        </Layout>
      </MemoryRouter>
    );

    fireEvent.click(screen.getByLabelText('Toggle navigation menu'));
    expect(screen.getByText('Support & Legal')).toBeInTheDocument();
    expect(screen.getAllByText('Privacy Policy').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Terms of Use').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Medical Disclaimer').length).toBeGreaterThan(0);
    expect(screen.getAllByText('FAQs').length).toBeGreaterThan(0);
    expect(screen.getAllByText('About Pulse').length).toBeGreaterThan(0);
  });

  it('prevents PublicLanding from flashing during session hydration on Android', () => {
    mockIsNativeApp = true;
    mockAuthState = { user: null, loading: true, logout: vi.fn() };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <Landing />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(screen.queryByText('How Pulse works')).not.toBeInTheDocument();
    expect(screen.queryByText('Frequently asked questions')).not.toBeInTheDocument();
  });

  it('hides website-only marketing and FAQ bands on Android PublicLanding while keeping them on web', () => {
    mockIsNativeApp = true;
    const { unmount } = render(
      <MemoryRouter>
        <PublicLanding />
      </MemoryRouter>
    );
    expect(screen.queryByText('How Pulse works')).not.toBeInTheDocument();
    expect(screen.queryByText('Why you can trust Pulse')).not.toBeInTheDocument();
    expect(screen.queryByText('Frequently asked questions')).not.toBeInTheDocument();
    unmount();

    mockIsNativeApp = false;
    render(
      <MemoryRouter>
        <PublicLanding />
      </MemoryRouter>
    );
    expect(screen.getByText('How Pulse works')).toBeInTheDocument();
    expect(screen.getByText('Why you can trust Pulse')).toBeInTheDocument();
    expect(screen.getByText('Frequently asked questions')).toBeInTheDocument();
  });
});
