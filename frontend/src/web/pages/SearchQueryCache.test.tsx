import React from 'react';
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mockSearch = vi.fn();
const mockGetSaved = vi.fn();

vi.mock('@core/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'user-a', name: 'Test User' } }),
}));

vi.mock('@core/context/LocationContext', () => ({
  useUserLocation: () => ({
    latitude: 28.6139,
    longitude: 77.209,
    label: 'Delhi',
    source: 'gps',
    locationStatus: 'ready',
    acquisitionStatus: 'granted',
    hasUsableLocation: true,
    searchCoords: { latitude: 28.6139, longitude: 77.209 },
    isRefreshing: false,
    requestGPSLocation: vi.fn(),
  }),
}));

vi.mock('@core/services/api', () => ({
  hospitalAPI: {
    search: (...args: any[]) => mockSearch(...args),
    getSaved: (...args: any[]) => mockGetSaved(...args),
    autocomplete: vi.fn().mockResolvedValue({ hospitals: [], specialties: [] }),
    save: vi.fn(),
    unsave: vi.fn(),
  },
}));

vi.mock('../components/Map', () => ({
  Map: () => <div data-testid="mock-map" />,
}));

import { Search } from './Search';

describe('Search.tsx TanStack Query Migration Benchmarks', () => {
  beforeEach(() => {
    mockSearch.mockReset();
    mockGetSaved.mockReset();
    sessionStorage.clear();
  });

  it('measures cold vs warm cache hit latency and deduplicates requests on remount', async () => {
    mockSearch.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve([
                {
                  id: 'h-1',
                  name: 'AIIMS New Delhi',
                  address: 'Ansari Nagar',
                  latitude: 28.5659,
                  longitude: 77.2095,
                  rating: 0,
                  reviewCount: 0,
                  emergencyAvailable: false,
                  emergencyStatus: 'UNKNOWN',
                  distance: 5.2,
                  recommendationScore: 10,
                  specialties: [],
                },
              ]),
            40
          )
        )
    );
    mockGetSaved.mockResolvedValue([]);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    // Cold render
    const tColdStart = performance.now();
    const { unmount } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/search']}>
          <Search />
        </MemoryRouter>
      </QueryClientProvider>
    );
    await waitFor(() => expect(screen.getByText('AIIMS New Delhi')).toBeInTheDocument());
    const coldMs = performance.now() - tColdStart;
    expect(mockSearch).toHaveBeenCalledTimes(1);
    expect(mockGetSaved).toHaveBeenCalledTimes(1);

    // Confirm AbortSignal is passed to hospitalAPI.search
    expect(mockSearch.mock.calls[0][6]).toBeInstanceOf(AbortSignal);

    unmount();

    // Warm remount within staleTime (60s) -> 0 additional API requests!
    const tWarmStart = performance.now();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/search']}>
          <Search />
        </MemoryRouter>
      </QueryClientProvider>
    );
    await waitFor(() => expect(screen.getByText('AIIMS New Delhi')).toBeInTheDocument());
    const warmMs = performance.now() - tWarmStart;

    expect(mockSearch).toHaveBeenCalledTimes(1);
    expect(mockGetSaved).toHaveBeenCalledTimes(1);
    expect(warmMs).toBeLessThan(coldMs);
    console.log(`[SearchQueryBench] coldMs=${coldMs.toFixed(1)} warmMs=${warmMs.toFixed(1)} apiCalls=${mockSearch.mock.calls.length} savedCalls=${mockGetSaved.mock.calls.length}`);
  });
});
