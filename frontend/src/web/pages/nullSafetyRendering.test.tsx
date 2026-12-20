import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Map } from '../components/Map';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { Comparison } from './Comparison';
import { HospitalDetail } from './HospitalDetail';
import { SavedHospitals } from './SavedHospitals';
import type { Hospital } from '@core/services/api';

vi.mock('leaflet', () => {
  const layerGroup = {
    clearLayers: vi.fn(),
    addTo: vi.fn().mockReturnThis(),
  };
  const mapInstance = {
    setView: vi.fn().mockReturnThis(),
    remove: vi.fn(),
  };
  const markerInstance = {
    bindPopup: vi.fn().mockReturnThis(),
    on: vi.fn().mockReturnThis(),
    addTo: vi.fn().mockReturnThis(),
    openPopup: vi.fn(),
  };
  return {
    default: {
      map: vi.fn(() => mapInstance),
      tileLayer: vi.fn(() => ({ addTo: vi.fn() })),
      layerGroup: vi.fn(() => layerGroup),
      divIcon: vi.fn((opts) => opts),
      marker: vi.fn(() => markerInstance),
    },
  };
});

const mockUseUserLocation = vi.fn();
vi.mock('@core/context/LocationContext', () => ({
  useUserLocation: () => mockUseUserLocation(),
}));

const mockUseAuth = vi.fn();
vi.mock('@core/context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

const mockCompare = vi.fn();
const mockSearch = vi.fn();
const mockGetById = vi.fn();
const mockGetSaved = vi.fn();
const mockGetReviews = vi.fn();

vi.mock('@core/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@core/services/api')>();
  return {
    ...actual,
    hospitalAPI: {
      ...actual.hospitalAPI,
      compare: (...args: any[]) => mockCompare(...args),
      search: (...args: any[]) => mockSearch(...args),
      getById: (...args: any[]) => mockGetById(...args),
      getSaved: (...args: any[]) => mockGetSaved(...args),
      getReviews: (...args: any[]) => mockGetReviews(...args),
    },
  };
});

const incompleteHospital: Hospital = {
  id: 'hosp-null-1',
  name: 'Incomplete Care Clinic',
  address: 'Delhi',
  latitude: null,
  longitude: null,
  rating: null,
  reviewCount: null,
  ratingVerified: false,
  emergencyAvailable: false,
  recommendationScore: null,
  distance: null,
  specialties: [
    {
      departments: 'General',
      averageCost: null,
      costVerified: false,
      opdTimings: '',
      specialty: { name: 'General Medicine', description: '' },
    },
  ],
};

const completeV2Hospital: Hospital = {
  id: 'hosp-v2-2',
  name: 'Metro Heart Centre',
  address: 'Connaught Place, New Delhi',
  latitude: 28.6315,
  longitude: 77.2167,
  rating: 4.5,
  reviewCount: 12,
  ratingVerified: true,
  emergencyAvailable: true,
  emergencyStatus: 'VERIFIED_24X7',
  recommendationScore: 0.92,
  distance: 0,
  specialties: [
    {
      departments: 'Cardiology',
      averageCost: 800,
      costVerified: true,
      opdTimings: '09:00 AM - 08:00 PM',
      specialty: { name: 'Cardiology', description: 'Heart care' },
    },
  ],
};

function makeClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}

describe('Null-safe hospital rendering regression tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseAuth.mockReturnValue({ user: { id: 'u1', name: 'Test User', email: 'test@example.com' } });
    mockUseUserLocation.mockReturnValue({
      latitude: null,
      longitude: null,
      searchCoords: null,
      hasUsableLocation: false,
      locationStatus: 'idle',
      locationSource: 'default',
      cityName: '',
      isRefreshing: false,
      requestGPSLocation: vi.fn(),
    });
    mockCompare.mockResolvedValue([incompleteHospital, completeV2Hospital]);
    mockSearch.mockResolvedValue({ hospitals: [incompleteHospital, completeV2Hospital], data: [incompleteHospital, completeV2Hospital] });
    mockGetById.mockResolvedValue(incompleteHospital);
    mockGetSaved.mockResolvedValue([incompleteHospital, completeV2Hospital]);
    mockGetReviews.mockResolvedValue({ reviews: [], pagination: { total: 0, page: 1, limit: 10, totalPages: 0 } });
  });

  it('Map renders safely when userLat and userLng are null (exact Find Hospitals crash repro)', () => {
    render(
      <Map
        hospitals={[incompleteHospital, completeV2Hospital]}
        onSelectHospital={vi.fn()}
        userLat={null}
        userLng={null}
      />
    );
    expect(screen.getByText('Location unavailable')).toBeTruthy();
  });

  it('Comparison renders mixed null and complete v2 hospitals without crashing', async () => {
    render(
      <QueryClientProvider client={makeClient()}>
        <MemoryRouter initialEntries={['/compare?ids=hosp-null-1,hosp-v2-2']}>
          <Comparison />
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(await screen.findByText('Incomplete Care Clinic')).toBeTruthy();
    expect(screen.getByText('Distance unavailable')).toBeTruthy();
    expect(screen.getByText('0.0 km')).toBeTruthy();
    expect(screen.getByText(/4\.5 \/ 5\.0/)).toBeTruthy();
  });

  it('HospitalDetail renders safely when rating, distance, fee, and coordinates are null', async () => {
    render(
      <QueryClientProvider client={makeClient()}>
        <MemoryRouter initialEntries={['/hospitals/hosp-null-1']}>
          <Routes>
            <Route path="/hospitals/:id" element={<HospitalDetail />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(await screen.findByText('Incomplete Care Clinic')).toBeTruthy();
  });

  it('SavedHospitals renders mixed incomplete and complete records without crashing', async () => {
    render(
      <QueryClientProvider client={makeClient()}>
        <MemoryRouter initialEntries={['/saved']}>
          <SavedHospitals />
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(await screen.findByText('Incomplete Care Clinic')).toBeTruthy();
    expect(screen.getByText('Metro Heart Centre')).toBeTruthy();
  });

  it('ErrorBoundary does not blame session corruption or wipe tokens', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem('pulse_token', 'keep-me');
    localStorage.setItem('pulse_user', '{"id":"u1"}');

    const Boom: React.FC = () => {
      throw new TypeError("Cannot read properties of null (reading 'toFixed')");
    };

    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>
    );

    expect(screen.getByText(/unexpected display error/i)).toBeTruthy();
    expect(screen.queryByText(/corrupted session data/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'Reload App' })).toBeTruthy();
    expect(localStorage.getItem('pulse_token')).toBe('keep-me');
    expect(localStorage.getItem('pulse_user')).toBe('{"id":"u1"}');

    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(localStorage.getItem('pulse_token')).toBe('keep-me');

    spy.mockRestore();
  });
});
