import React from 'react';
import '@testing-library/jest-dom';
import { render, screen, waitFor, cleanup, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let mockIsNative = true;
const mockCheckPermissions = vi.fn();
const mockRequestPermissions = vi.fn();
const mockGetCurrentPosition = vi.fn();
const mockGetCityNameFromCoords = vi.fn();
const mockHospitalSearch = vi.fn();
const mockHospitalCompare = vi.fn();
const mockHospitalGetSaved = vi.fn();

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => mockIsNative,
    getPlatform: () => (mockIsNative ? 'android' : 'web'),
  },
}));

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn().mockResolvedValue({ remove: vi.fn() }),
  },
}));

vi.mock('@capacitor/geolocation', () => ({
  Geolocation: {
    checkPermissions: (...args: any[]) => mockCheckPermissions(...args),
    requestPermissions: (...args: any[]) => mockRequestPermissions(...args),
    getCurrentPosition: (...args: any[]) => mockGetCurrentPosition(...args),
  },
}));

vi.mock('@core/utils/geolocation', () => ({
  getCityNameFromCoords: (...args: any[]) => mockGetCityNameFromCoords(...args),
}));

vi.mock('@core/utils/platform', () => ({
  get isNativeApp() {
    return mockIsNative;
  },
  useKeyboardActive: () => false,
}));

vi.mock('@core/context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'u1', name: 'Chetan', email: 'c@pulse.in', role: 'USER' },
    loading: false,
    authError: null,
    logout: vi.fn(),
  }),
}));

vi.mock('@core/services/api', () => ({
  hospitalAPI: {
    search: (...args: any[]) => mockHospitalSearch(...args),
    compare: (...args: any[]) => mockHospitalCompare(...args),
    getSaved: (...args: any[]) => mockHospitalGetSaved(...args),
    autocomplete: vi.fn().mockResolvedValue({ hospitals: [], specialties: [] }),
    save: vi.fn(),
    unsave: vi.fn(),
  },
}));

vi.mock('../components/Map', () => ({
  Map: () => <div data-testid="mock-map" />,
}));

import { LocationProvider, useUserLocation } from '@core/context/LocationContext';
import { Search } from './Search';
import { Comparison } from './Comparison';

const LocationProbe: React.FC = () => {
  const loc = useUserLocation();
  return (
    <div>
      <span data-testid="loc-label">{loc.label}</span>
      <span data-testid="loc-status">{loc.locationStatus}</span>
      <span data-testid="loc-source">{loc.source}</span>
      <span data-testid="loc-lat">{loc.latitude}</span>
      <button onClick={() => loc.setManualLocation(19.076, 72.8777, 'Mumbai')}>Set Mumbai</button>
    </div>
  );
};

describe('Batch 3 Unified Location, Search & Compare Consistency', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    localStorage.clear();
    mockIsNative = true;
    mockHospitalGetSaved.mockResolvedValue([]);
    mockHospitalCompare.mockResolvedValue([]);
    mockCheckPermissions.mockResolvedValue({ location: 'granted' });
    mockGetCurrentPosition.mockResolvedValue({
      coords: { latitude: 28.6139, longitude: 77.209, accuracy: 20 },
      timestamp: Date.now(),
    });
    mockGetCityNameFromCoords.mockResolvedValue('Delhi');
  });

  afterEach(() => {
    cleanup();
  });

  it('auto-acquires Delhi GPS on native mount when OS permission is already granted', async () => {
    render(
      <LocationProvider>
        <LocationProbe />
      </LocationProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('loc-label')).toHaveTextContent('Delhi');
      expect(screen.getByTestId('loc-status')).toHaveTextContent('granted');
      expect(screen.getByTestId('loc-source')).toHaveTextContent('gps');
    });
    expect(mockRequestPermissions).not.toHaveBeenCalled();
  });

  it('preserves manual city selection across LocationProvider remount', async () => {
    mockCheckPermissions.mockResolvedValue({ location: 'denied' });
    const { unmount } = render(
      <LocationProvider>
        <LocationProbe />
      </LocationProvider>
    );

    await act(async () => {
      screen.getByText('Set Mumbai').click();
    });
    expect(screen.getByTestId('loc-label')).toHaveTextContent('Mumbai');
    unmount();

    render(
      <LocationProvider>
        <LocationProbe />
      </LocationProvider>
    );
    await waitFor(() => {
      expect(screen.getByTestId('loc-label')).toHaveTextContent('Mumbai');
      expect(screen.getByTestId('loc-source')).toHaveTextContent('manual');
    });
  });

  it('Search and Comparison both use Delhi GPS coordinates and never fall back to Bengaluru', async () => {
    mockHospitalSearch.mockResolvedValue([
      {
        id: 'h-del-1',
        name: 'AIIMS Delhi',
        address: 'Ansari Nagar, New Delhi',
        rating: 4.8,
        reviewCount: 100,
        emergencyAvailable: true,
        distance: 1.2,
        recommendationScore: 95,
        specialties: [],
      },
    ]);

    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <LocationProvider>
            <Search />
            <Comparison />
          </LocationProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getAllByText(/AIIMS Delhi/i).length).toBeGreaterThanOrEqual(2);
    });

    // Verify no Bengaluru coordinates (12.9716) were ever queried
    for (const call of mockHospitalSearch.mock.calls) {
      expect(call[3]).toBeCloseTo(28.6139, 3);
      expect(call[4]).toBeCloseTo(77.209, 3);
    }

    // Search banner must not prompt "Use my location for closer results" when GPS is already granted
    expect(screen.queryByText(/Use my location for closer results/i)).not.toBeInTheDocument();
  });

  it('discards stale Bengaluru response if newer Delhi response finishes first', async () => {
    mockCheckPermissions.mockResolvedValue({ location: 'denied' });

    let resolveManualBengaluru!: (val: any[]) => void;
    let resolveManualDelhi!: (val: any[]) => void;

    mockHospitalSearch
      .mockImplementationOnce(
        () =>
          new Promise((res) => {
            resolveManualBengaluru = res;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((res) => {
            resolveManualDelhi = res;
          })
      );

    const Harness: React.FC = () => {
      const loc = useUserLocation();
      return (
        <>
          <button onClick={() => loc.setManualLocation(12.9716, 77.5946, 'Bengaluru')}>Go BLR</button>
          <button onClick={() => loc.setManualLocation(28.6139, 77.209, 'Delhi')}>Go DEL</button>
          <Search />
        </>
      );
    };

    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <LocationProvider>
            <Harness />
          </LocationProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => expect(screen.getByText(/Location needed to find nearby hospitals/i)).toBeInTheDocument());
    expect(mockHospitalSearch).not.toHaveBeenCalled();

    await act(async () => {
      screen.getByText('Go BLR').click();
    });
    await act(async () => {
      screen.getByText('Go DEL').click();
    });

    await act(async () => {
      resolveManualDelhi([
        {
          id: 'del-fast',
          name: 'Safdarjung Hospital',
          address: 'New Delhi',
          rating: 4.5,
          reviewCount: 20,
          emergencyAvailable: true,
          distance: 2.0,
          recommendationScore: 90,
          specialties: [],
        },
      ]);
    });

    await waitFor(() => {
      expect(screen.getByText(/Safdarjung Hospital/i)).toBeInTheDocument();
    });

    // Now resolve the delayed Bengaluru request — must be ignored!
    await act(async () => {
      resolveManualBengaluru([
        {
          id: 'blr-slow',
          name: 'Vydehi Superspeciality Hospital',
          address: 'Whitefield, Bengaluru',
          rating: 4.4,
          reviewCount: 30,
          emergencyAvailable: true,
          distance: 0.4,
          recommendationScore: 88,
          specialties: [],
        },
      ]);
    });

    expect(screen.getByText(/Safdarjung Hospital/i)).toBeInTheDocument();
    expect(screen.queryByText(/Vydehi Superspeciality Hospital/i)).not.toBeInTheDocument();
  });

  it('persists manual city preference in localStorage beyond 30 minutes and never overwrites with GPS', async () => {
    const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
    localStorage.setItem(
      'pulse_manual_search_location',
      JSON.stringify({ latitude: 19.076, longitude: 72.8777, label: 'Mumbai', timestamp: twoHoursAgo })
    );

    render(
      <LocationProvider>
        <LocationProbe />
      </LocationProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('loc-label')).toHaveTextContent('Mumbai');
      expect(screen.getByTestId('loc-source')).toHaveTextContent('manual');
    });
    expect(mockGetCurrentPosition).not.toHaveBeenCalled();
  });

  it('preserves previously acquired Delhi GPS when a subsequent refresh fails and never queries Bengaluru when location is denied', async () => {
    mockHospitalSearch.mockResolvedValue([]);
    // 1st high-accuracy fails -> coarse fallback succeeds with Delhi
    mockGetCurrentPosition
      .mockRejectedValueOnce(new Error('High accuracy timeout'))
      .mockResolvedValueOnce({
        coords: { latitude: 28.6139, longitude: 77.209, accuracy: 80 },
        timestamp: Date.now(),
      })
      // Later forced refresh fails completely
      .mockRejectedValue(new Error('GPS unavailable'));

    const RefreshHarness: React.FC = () => {
      const loc = useUserLocation();
      return (
        <>
          <span data-testid="usable">{String(loc.hasUsableLocation)}</span>
          <span data-testid="label">{loc.label}</span>
          <button onClick={() => loc.requestGPSLocation(true)}>Refresh GPS</button>
        </>
      );
    };

    localStorage.setItem('pulse_location_disclosure_accepted', 'true');
    render(
      <LocationProvider>
        <RefreshHarness />
      </LocationProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('usable')).toHaveTextContent('true');
      expect(screen.getByTestId('label')).toHaveTextContent('Delhi');
    });

    await act(async () => {
      screen.getByText('Refresh GPS').click();
    });

    // Valid Delhi location must still be preserved after failed refresh
    expect(screen.getByTestId('usable')).toHaveTextContent('true');
    expect(screen.getByTestId('label')).toHaveTextContent('Delhi');
  });

  it('does not query Bengaluru coordinates when location permission is denied', async () => {
    mockCheckPermissions.mockResolvedValue({ location: 'denied' });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <LocationProvider>
            <Search />
            <Comparison />
          </LocationProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByText(/Location needed to find nearby hospitals/i)).toBeInTheDocument();
    });
    expect(mockHospitalSearch).not.toHaveBeenCalled();
  });
});
