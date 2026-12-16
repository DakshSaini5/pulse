import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { getCityNameFromCoords } from '@core/utils/geolocation';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { Geolocation } from '@capacitor/geolocation';
import { diagCount, diagLog } from '@core/utils/diag';
import { MapPin } from 'lucide-react';

export interface Coordinates {
  latitude: number;
  longitude: number;
}

export interface LocationState {
  // Backward-compatible fields consumed across screens
  latitude: number;
  longitude: number;
  source: 'gps' | 'manual' | 'default';
  label: string;
  locationStatus: 'checking' | 'granted' | 'denied';

  // Separated device location state
  permissionStatus: 'prompt' | 'granted' | 'denied' | 'unknown';
  acquisitionStatus: 'idle' | 'acquiring' | 'ready' | 'error';
  deviceCoords: Coordinates | null;
  accuracy: number | null;
  timestamp: number | null;
  reverseGeocodeStatus: 'idle' | 'loading' | 'ready' | 'error';
  isFresh: boolean;
  locationError: string | null;

  // Separated active search location state
  mode: 'gps' | 'manual' | 'none';
  searchCoords: Coordinates | null;
  hasUsableLocation: boolean;
  selectionRevision: number;

  // Separated refresh state (never erases usable location during background refresh)
  isRefreshing: boolean;
  lastSuccessfulUpdate: number | null;
}

interface LocationContextType extends LocationState {
  setManualLocation: (lat: number, lng: number, label: string) => void;
  requestGPSLocation: (forceRefresh?: boolean) => Promise<boolean>;
  clearManualLocation: () => void;
}

const LocationContext = createContext<LocationContextType | undefined>(undefined);

const DEFAULT_LAT = 12.9716;
const DEFAULT_LNG = 77.5946;
const DEFAULT_LABEL = 'Bengaluru';

const MANUAL_LOCATION_STORAGE_KEY = 'pulse_manual_search_location';
const GPS_SESSION_CACHE_KEY = 'pulse_gps_session_cache';
const LOCATION_FRESHNESS_MS = 10 * 60 * 1000; // 10 minutes
const GPS_REUSE_MS = 2 * 60 * 1000; // 2 minutes for explicit non-forced reuse
const GPS_SESSION_TTL_MS = 15 * 60 * 1000; // 15 minutes session cache across WebView reloads
const REVERSE_GEOCODE_REUSE_KM = 1.0;
const JITTER_THRESHOLD_KM = 0.15;

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function isValidCoordPair(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

function loadManualLocationPreference(): { latitude: number; longitude: number; label: string; timestamp: number } | null {
  try {
    const raw = localStorage.getItem(MANUAL_LOCATION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      isValidCoordPair(parsed?.latitude, parsed?.longitude) &&
      typeof parsed?.label === 'string' &&
      parsed.label.trim().length > 0
    ) {
      return {
        latitude: parsed.latitude,
        longitude: parsed.longitude,
        label: parsed.label,
        timestamp: typeof parsed.timestamp === 'number' ? parsed.timestamp : Date.now(),
      };
    }
    localStorage.removeItem(MANUAL_LOCATION_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
  return null;
}

function loadSessionGPSCache(): { latitude: number; longitude: number; label: string; accuracy: number | null; timestamp: number } | null {
  try {
    const raw = sessionStorage.getItem(GPS_SESSION_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      isValidCoordPair(parsed?.latitude, parsed?.longitude) &&
      typeof parsed?.timestamp === 'number' &&
      Date.now() - parsed.timestamp < GPS_SESSION_TTL_MS
    ) {
      return {
        latitude: parsed.latitude,
        longitude: parsed.longitude,
        label: typeof parsed.label === 'string' && parsed.label ? parsed.label : 'Current Location',
        accuracy: typeof parsed.accuracy === 'number' ? parsed.accuracy : null,
        timestamp: parsed.timestamp,
      };
    }
    sessionStorage.removeItem(GPS_SESSION_CACHE_KEY);
  } catch {
    // Ignore storage errors
  }
  return null;
}

function saveSessionGPSCache(data: { latitude: number; longitude: number; label: string; accuracy: number | null; timestamp: number }): void {
  try {
    sessionStorage.setItem(GPS_SESSION_CACHE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage errors
  }
}

export const LocationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [state, setState] = useState<LocationState>({
    latitude: DEFAULT_LAT,
    longitude: DEFAULT_LNG,
    source: 'default',
    label: '',
    locationStatus: 'checking',
    permissionStatus: 'unknown',
    acquisitionStatus: 'idle',
    deviceCoords: null,
    accuracy: null,
    timestamp: null,
    reverseGeocodeStatus: 'idle',
    isFresh: false,
    locationError: null,
    mode: 'none',
    searchCoords: null,
    hasUsableLocation: false,
    selectionRevision: 0,
    isRefreshing: false,
    lastSuccessfulUpdate: null,
  });

  const stateRef = useRef(state);
  const updateState = useCallback((updater: LocationState | ((prev: LocationState) => LocationState)) => {
    setState(prev => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      stateRef.current = next;
      return next;
    });
  }, []);

  const lastGeocodedRef = useRef<{ lat: number; lng: number; label: string } | null>(null);
  const gpsInFlightRef = useRef<Promise<boolean> | null>(null);
  const gpsRequestIdRef = useRef(0);
  const reverseGeocodeIdRef = useRef(0);

  // Controls the in-app disclosure popup
  const [showDisclosure, setShowDisclosure] = useState(false);
  const [pendingResolve, setPendingResolve] = useState<((val: boolean) => void) | null>(null);

  const readPositionWithFallback = async (): Promise<{ lat: number; lng: number; accuracy: number | null; timestamp: number }> => {
    if (Capacitor.isNativePlatform()) {
      try {
        // Coarse-first / cached fix (~1-2.5s) for fast initial hospital discovery
        const coarse = await Geolocation.getCurrentPosition({
          enableHighAccuracy: false,
          timeout: 2500,
          maximumAge: 300000,
        });
        return {
          lat: coarse.coords.latitude,
          lng: coarse.coords.longitude,
          accuracy: typeof coarse.coords.accuracy === 'number' ? coarse.coords.accuracy : null,
          timestamp: coarse.timestamp || Date.now(),
        };
      } catch {
        const pos = await Geolocation.getCurrentPosition({
          enableHighAccuracy: true,
          timeout: 6000,
          maximumAge: 60000,
        });
        return {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: typeof pos.coords.accuracy === 'number' ? pos.coords.accuracy : null,
          timestamp: pos.timestamp || Date.now(),
        };
      }
    }

    if (!navigator.geolocation) {
      throw new Error('Geolocation is not supported.');
    }

    try {
      const coarse = await new Promise<GeolocationPosition>((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: false,
          timeout: 2500,
          maximumAge: 300000,
        })
      );
      return {
        lat: coarse.coords.latitude,
        lng: coarse.coords.longitude,
        accuracy: typeof coarse.coords.accuracy === 'number' ? coarse.coords.accuracy : null,
        timestamp: coarse.timestamp || Date.now(),
      };
    } catch {
      const pos = await new Promise<GeolocationPosition>((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          timeout: 6000,
          maximumAge: 60000,
        })
      );
      return {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: typeof pos.coords.accuracy === 'number' ? pos.coords.accuracy : null,
        timestamp: pos.timestamp || Date.now(),
      };
    }
  };

  // ─────────────────────────────────────────────────────────
  // Core GPS fetch — decoupled from reverse geocoding & preserves usable location on error
  // ─────────────────────────────────────────────────────────
  const fetchGPS = useCallback(async (promptPermission = true, forceRefresh = false): Promise<boolean> => {
    const curr = stateRef.current;

    // Reuse very recent GPS reading unless explicitly forced
    if (
      !forceRefresh &&
      curr.mode === 'gps' &&
      curr.hasUsableLocation &&
      curr.searchCoords &&
      curr.timestamp &&
      Date.now() - curr.timestamp < GPS_REUSE_MS
    ) {
      return true;
    }

    if (gpsInFlightRef.current) {
      return gpsInFlightRef.current;
    }

    const reqId = ++gpsRequestIdRef.current;
    const revAtStart = curr.selectionRevision;
    const gpsT0 = performance.now();
    diagLog('loc.gps_start', { reqId, forceRefresh, count: diagCount('loc.gps') });

    const run = (async () => {
      updateState(prev => ({
        ...prev,
        acquisitionStatus: 'acquiring',
        isRefreshing: prev.hasUsableLocation,
        locationStatus: prev.hasUsableLocation ? 'granted' : 'checking',
        locationError: null,
      }));

      try {
        if (Capacitor.isNativePlatform()) {
          const currentPerm = await Geolocation.checkPermissions();
          let granted =
            currentPerm.location === 'granted' ||
            (currentPerm as any).coarseLocation === 'granted';

          if (!granted && promptPermission) {
            const perm = await Geolocation.requestPermissions({ permissions: ['location'] });
            granted =
              perm.location === 'granted' ||
              (perm as any).coarseLocation === 'granted';
          }

          if (!granted) {
            updateState(prev => {
              if (prev.mode === 'manual' && prev.hasUsableLocation) {
                return { ...prev, permissionStatus: 'denied', acquisitionStatus: 'idle', isRefreshing: false };
              }
              return {
                ...prev,
                locationStatus: 'denied',
                permissionStatus: 'denied',
                acquisitionStatus: 'idle',
                isRefreshing: false,
                mode: 'none',
                searchCoords: null,
                hasUsableLocation: false,
                label: '',
                locationError: 'Location permission not granted.',
              };
            });
            return false;
          }
        }

        const { lat, lng, accuracy, timestamp } = await readPositionWithFallback();

        if (!isValidCoordPair(lat, lng)) {
          throw new Error('Invalid coordinates received.');
        }

        // Reject stale GPS if user switched to manual mode while GPS was in flight (unless promptPermission === true explicit switch)
        const latest = stateRef.current;
        if (reqId !== gpsRequestIdRef.current || (!promptPermission && latest.mode === 'manual' && latest.selectionRevision !== revAtStart)) {
          return false;
        }

        // Jitter guard: if already in GPS mode with <150m movement and not forced, just update timestamp
        if (
          !forceRefresh &&
          latest.mode === 'gps' &&
          latest.searchCoords &&
          haversineKm(latest.searchCoords.latitude, latest.searchCoords.longitude, lat, lng) < JITTER_THRESHOLD_KM
        ) {
          updateState(prev => ({
            ...prev,
            permissionStatus: 'granted',
            acquisitionStatus: 'ready',
            isRefreshing: false,
            accuracy,
            timestamp,
            isFresh: true,
            lastSuccessfulUpdate: Date.now(),
          }));
          return true;
        }

        // Clear manual preference when user explicitly switches to live GPS
        if (promptPermission) {
          try {
            localStorage.removeItem(MANUAL_LOCATION_STORAGE_KEY);
          } catch {}
        }
        try {
          localStorage.setItem('pulse_location_disclosure_accepted', 'true');
        } catch {}

        // Determine immediate label (from 1 km cache if available) so search starts immediately
        const cached = lastGeocodedRef.current;
        const hasCachedCity =
          cached &&
          cached.label &&
          cached.label !== 'Current Location' &&
          cached.label !== 'GPS Location' &&
          haversineKm(cached.lat, cached.lng, lat, lng) < REVERSE_GEOCODE_REUSE_KM;

        const immediateLabel = hasCachedCity
          ? cached!.label
          : (latest.mode === 'gps' && latest.label ? latest.label : 'Current Location');

        // Commit coordinates immediately (decoupled from reverse geocoding latency!)
        updateState(prev => ({
          ...prev,
          latitude: lat,
          longitude: lng,
          source: 'gps',
          label: immediateLabel,
          locationStatus: 'granted',
          permissionStatus: 'granted',
          acquisitionStatus: 'ready',
          deviceCoords: { latitude: lat, longitude: lng },
          accuracy,
          timestamp,
          reverseGeocodeStatus: hasCachedCity ? 'ready' : 'loading',
          isFresh: true,
          locationError: null,
          mode: 'gps',
          searchCoords: { latitude: lat, longitude: lng },
          hasUsableLocation: true,
          selectionRevision: prev.selectionRevision + 1,
          isRefreshing: false,
          lastSuccessfulUpdate: Date.now(),
        }));

        saveSessionGPSCache({ latitude: lat, longitude: lng, label: immediateLabel, accuracy, timestamp });

        // Run reverse geocoding asynchronously without blocking hospital search
        if (!hasCachedCity) {
          const geoReqId = ++reverseGeocodeIdRef.current;
          getCityNameFromCoords(lat, lng)
            .then((city) => {
              if (geoReqId !== reverseGeocodeIdRef.current) return;
              const cleanCity = city && city !== 'Unknown Location' && !city.startsWith('Err:') ? city : 'Current Location';
              if (cleanCity !== 'Current Location') {
                lastGeocodedRef.current = { lat, lng, label: cleanCity };
              }
              updateState(prev => {
                if (prev.mode !== 'gps') return prev;
                saveSessionGPSCache({ latitude: lat, longitude: lng, label: cleanCity, accuracy, timestamp });
                return {
                  ...prev,
                  label: cleanCity,
                  reverseGeocodeStatus: 'ready',
                };
              });
            })
            .catch(() => {
              if (geoReqId !== reverseGeocodeIdRef.current) return;
              updateState(prev => ({ ...prev, reverseGeocodeStatus: 'error' }));
            });
        }

        return true;
      } catch (err: any) {
        console.warn('GPS fetch failed:', err?.message);
        const msg = err?.message || 'Unable to acquire GPS location.';
        updateState(prev => {
          // CRITICAL: Never erase an already valid search location on failed background refresh!
          if (prev.hasUsableLocation && prev.searchCoords) {
            return {
              ...prev,
              acquisitionStatus: 'error',
              isRefreshing: false,
              isFresh: false,
              locationError: msg,
            };
          }
          return {
            ...prev,
            locationStatus: 'denied',
            acquisitionStatus: 'error',
            isRefreshing: false,
            isFresh: false,
            mode: 'none',
            searchCoords: null,
            hasUsableLocation: false,
            locationError: msg,
          };
        });
        return false;
      } finally {
        gpsInFlightRef.current = null;
      }
    })();

    gpsInFlightRef.current = run;
    return run;
  }, [updateState]);

  // ─────────────────────────────────────────────────────────
  // Public method called when user taps "Use Live GPS"
  // ─────────────────────────────────────────────────────────
  const requestGPSLocation = useCallback((forceRefresh = false): Promise<boolean> => {
    return new Promise<boolean>(resolve => {
      const alreadyAccepted = (() => {
        try {
          return localStorage.getItem('pulse_location_disclosure_accepted') === 'true';
        } catch {
          return false;
        }
      })();

      if (alreadyAccepted) {
        fetchGPS(true, forceRefresh).then(resolve);
      } else {
        setPendingResolve(() => resolve);
        setShowDisclosure(true);
      }
    });
  }, [fetchGPS]);

  const handleAccept = async () => {
    setShowDisclosure(false);
    try {
      localStorage.setItem('pulse_location_disclosure_accepted', 'true');
    } catch {}
    const success = await fetchGPS(true, true);
    pendingResolve?.(success);
    setPendingResolve(null);
  };

  const handleDecline = () => {
    setShowDisclosure(false);
    pendingResolve?.(false);
    setPendingResolve(null);
    updateState(prev => ({
      ...prev,
      locationStatus: prev.hasUsableLocation ? 'granted' : 'denied',
      permissionStatus: 'denied',
      acquisitionStatus: 'idle',
      isRefreshing: false,
    }));
  };

  // ─────────────────────────────────────────────────────────
  // On mount: purge legacy keys, restore manual preference or session GPS, check native OS permission
  // ─────────────────────────────────────────────────────────
  useEffect(() => {
    diagLog('loc.provider_mount', { count: diagCount('loc.provider') });
    try {
      localStorage.removeItem('pulse_latitude');
      localStorage.removeItem('pulse_longitude');
      localStorage.removeItem('pulse_location_source');
      localStorage.removeItem('pulse_location_label');
      localStorage.removeItem('pulse_city_name');
    } catch {}

    // 1. Explicit manual location persists across navigation, browser reloads & app restarts
    const manual = loadManualLocationPreference();
    if (manual) {
      updateState({
        latitude: manual.latitude,
        longitude: manual.longitude,
        source: 'manual',
        label: manual.label,
        locationStatus: 'granted',
        permissionStatus: 'unknown',
        acquisitionStatus: 'ready',
        deviceCoords: null,
        accuracy: null,
        timestamp: manual.timestamp,
        reverseGeocodeStatus: 'ready',
        isFresh: true,
        locationError: null,
        mode: 'manual',
        searchCoords: { latitude: manual.latitude, longitude: manual.longitude },
        hasUsableLocation: true,
        selectionRevision: 1,
        isRefreshing: false,
        lastSuccessfulUpdate: manual.timestamp,
      });
      return;
    }

    // 2. Restore recent session GPS cache if available (prevents blocking on WebView reload)
    const cachedGps = loadSessionGPSCache();
    if (cachedGps) {
      const fresh = Date.now() - cachedGps.timestamp < LOCATION_FRESHNESS_MS;
      updateState({
        latitude: cachedGps.latitude,
        longitude: cachedGps.longitude,
        source: 'gps',
        label: cachedGps.label,
        locationStatus: 'granted',
        permissionStatus: 'granted',
        acquisitionStatus: 'ready',
        deviceCoords: { latitude: cachedGps.latitude, longitude: cachedGps.longitude },
        accuracy: cachedGps.accuracy,
        timestamp: cachedGps.timestamp,
        reverseGeocodeStatus: cachedGps.label !== 'Current Location' ? 'ready' : 'idle',
        isFresh: fresh,
        locationError: null,
        mode: 'gps',
        searchCoords: { latitude: cachedGps.latitude, longitude: cachedGps.longitude },
        hasUsableLocation: true,
        selectionRevision: 1,
        isRefreshing: false,
        lastSuccessfulUpdate: cachedGps.timestamp,
      });
      if (fresh) return;
    }

    if (Capacitor.isNativePlatform()) {
      let cancelled = false;
      Geolocation.checkPermissions()
        .then((perm) => {
          if (cancelled || stateRef.current.mode === 'manual') return;
          const granted =
            perm.location === 'granted' ||
            (perm as any).coarseLocation === 'granted';
          if (granted) {
            updateState(prev => ({
              ...prev,
              permissionStatus: 'granted',
              locationStatus: prev.hasUsableLocation ? 'granted' : 'checking',
              acquisitionStatus: 'acquiring',
              isRefreshing: prev.hasUsableLocation,
            }));
            fetchGPS(false, false);
          } else {
            updateState(prev => {
              if (prev.mode === 'manual') return prev;
              return {
                ...prev,
                latitude: DEFAULT_LAT,
                longitude: DEFAULT_LNG,
                source: 'default',
                label: '',
                locationStatus: 'denied',
                permissionStatus: perm.location === 'denied' ? 'denied' : 'prompt',
                acquisitionStatus: 'idle',
                isRefreshing: false,
                mode: 'none',
                searchCoords: null,
                hasUsableLocation: false,
              };
            });
          }
        })
        .catch(() => {
          if (cancelled || stateRef.current.mode === 'manual') return;
          updateState(prev => ({
            ...prev,
            locationStatus: prev.hasUsableLocation ? 'granted' : 'denied',
            permissionStatus: 'unknown',
            acquisitionStatus: 'idle',
            isRefreshing: false,
          }));
        });
      return () => {
        cancelled = true;
      };
    }

    // Web browser: preserve default non-intrusive prompt state until user enables GPS or picks a city
    updateState(prev => ({
      ...prev,
      latitude: DEFAULT_LAT,
      longitude: DEFAULT_LNG,
      source: 'default',
      label: DEFAULT_LABEL,
      locationStatus: 'denied',
      permissionStatus: 'prompt',
      acquisitionStatus: 'idle',
      mode: 'none',
      searchCoords: null,
      hasUsableLocation: false,
      isRefreshing: false,
    }));
  }, [fetchGPS, updateState]);

  // ─────────────────────────────────────────────────────────
  // Native App Resume: re-check OS permission & refresh stale GPS without overwriting manual choice
  // ─────────────────────────────────────────────────────────
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    const listener = CapacitorApp.addListener('appStateChange', async ({ isActive }) => {
      if (!isActive) return;
      const curr = stateRef.current;

      if (curr.mode === 'manual') return;

      try {
        const perm = await Geolocation.checkPermissions();
        const granted =
          perm.location === 'granted' ||
          (perm as any).coarseLocation === 'granted';

        if (!granted) {
          if (curr.mode === 'gps' || curr.locationStatus === 'granted') {
            try { sessionStorage.removeItem(GPS_SESSION_CACHE_KEY); } catch {}
            updateState(prev => ({
              ...prev,
              latitude: DEFAULT_LAT,
              longitude: DEFAULT_LNG,
              source: 'default',
              label: '',
              locationStatus: 'denied',
              permissionStatus: 'denied',
              acquisitionStatus: 'idle',
              deviceCoords: null,
              accuracy: null,
              timestamp: null,
              isFresh: false,
              locationError: 'Location permission revoked.',
              mode: 'none',
              searchCoords: null,
              hasUsableLocation: false,
              isRefreshing: false,
            }));
          }
          return;
        }

        const isStale = !curr.timestamp || Date.now() - curr.timestamp > LOCATION_FRESHNESS_MS;
        if (curr.mode !== 'gps' || isStale) {
          fetchGPS(false, false);
        }
      } catch {
        // Ignore transient permission check errors on resume
      }
    });

    return () => {
      listener.then((l) => l.remove()).catch(() => {});
    };
  }, [fetchGPS, updateState]);

  // Clear location caches on logout/session expiration
  useEffect(() => {
    const handleClear = () => {
      try {
        sessionStorage.removeItem(GPS_SESSION_CACHE_KEY);
      } catch {}
    };
    window.addEventListener('pulse:session-expired', handleClear);
    return () => window.removeEventListener('pulse:session-expired', handleClear);
  }, []);

  // ─────────────────────────────────────────────────────────
  // Manual location (persisted in localStorage without expiry)
  // ─────────────────────────────────────────────────────────
  const setManualLocation = useCallback((lat: number, lng: number, label: string) => {
    if (!isValidCoordPair(lat, lng)) return;
    const now = Date.now();
    gpsRequestIdRef.current += 1;
    reverseGeocodeIdRef.current += 1;
    try {
      localStorage.setItem(
        MANUAL_LOCATION_STORAGE_KEY,
        JSON.stringify({ latitude: lat, longitude: lng, label, timestamp: now })
      );
      sessionStorage.removeItem(GPS_SESSION_CACHE_KEY);
    } catch {}

    updateState(prev => ({
      ...prev,
      latitude: lat,
      longitude: lng,
      source: 'manual',
      label,
      locationStatus: 'granted',
      acquisitionStatus: 'ready',
      reverseGeocodeStatus: 'ready',
      timestamp: now,
      isFresh: true,
      locationError: null,
      mode: 'manual',
      searchCoords: { latitude: lat, longitude: lng },
      hasUsableLocation: true,
      selectionRevision: prev.selectionRevision + 1,
      isRefreshing: false,
      lastSuccessfulUpdate: now,
    }));
  }, [updateState]);

  const clearManualLocation = useCallback(() => {
    gpsRequestIdRef.current += 1;
    reverseGeocodeIdRef.current += 1;
    try {
      localStorage.removeItem(MANUAL_LOCATION_STORAGE_KEY);
      sessionStorage.removeItem(GPS_SESSION_CACHE_KEY);
    } catch {}
    updateState({
      latitude: DEFAULT_LAT,
      longitude: DEFAULT_LNG,
      source: 'default',
      label: '',
      locationStatus: 'denied',
      permissionStatus: stateRef.current.permissionStatus,
      acquisitionStatus: 'idle',
      deviceCoords: null,
      accuracy: null,
      timestamp: null,
      reverseGeocodeStatus: 'idle',
      isFresh: false,
      locationError: null,
      mode: 'none',
      searchCoords: null,
      hasUsableLocation: false,
      selectionRevision: stateRef.current.selectionRevision + 1,
      isRefreshing: false,
      lastSuccessfulUpdate: null,
    });
  }, [updateState]);

  return (
    <LocationContext.Provider value={{ ...state, setManualLocation, requestGPSLocation, clearManualLocation }}>
      {children}

      {/* In-app location disclosure popup — shown before first GPS access */}
      {showDisclosure && (
        <div className="fixed inset-0 z-[999999] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-3xl p-6 max-w-sm w-full shadow-2xl space-y-5">
            
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-full bg-red-50 dark:bg-red-900/20 flex items-center justify-center shrink-0">
                <MapPin className="w-6 h-6 text-red-500 animate-bounce" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Allow Location Access</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Required to find nearby hospitals</p>
              </div>
            </div>

            <div className="space-y-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              <p>Pulse uses your location to find the nearest hospitals, clinics, and emergency services around you.</p>
              <p>Your location is <strong>never stored</strong> on our servers and is <strong>never shared</strong> with third parties.</p>
            </div>

            <div className="flex gap-3">
              <button
                onClick={handleDecline}
                className="flex-1 py-3 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-sm font-semibold rounded-2xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-all active:scale-95"
              >
                Not Now
              </button>
              <button
                onClick={handleAccept}
                className="flex-1 py-3 bg-red-500 hover:bg-red-600 text-white text-sm font-bold rounded-2xl shadow-lg shadow-red-500/25 transition-all active:scale-95"
              >
                Allow Location
              </button>
            </div>
          </div>
        </div>
      )}
    </LocationContext.Provider>
  );
};

export const useUserLocation = () => {
  const context = useContext(LocationContext);
  if (context === undefined) {
    throw new Error('useUserLocation must be used within a LocationProvider');
  }
  return context;
};
