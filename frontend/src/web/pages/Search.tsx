import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { hospitalAPI, Hospital } from '@core/services/api';
import { Map } from '../components/Map';
import { 
  Search as SearchIcon, MapPin, Star, AlertCircle, Heart, Phone,
  Activity, ArrowRight, ShieldCheck, HelpCircle, Layers, CheckSquare, Square, Globe,
  ChevronUp, ChevronDown, Navigation, List
} from 'lucide-react';
import { useAuth } from '@core/context/AuthContext';
import { formatIndianPhoneNumber, getDialerHref } from '@core/utils/phoneFormatter';
import { buildHospitalGoogleSearchUrl, handleExternalLinkClick, hasGenuinePulseRating, isGenericAddress } from '@core/utils/hospitalLinks';
import toast from 'react-hot-toast';
import { useUserLocation } from '@core/context/LocationContext';
import LocationModal from '../components/LocationModal';
import { isNativeApp } from '@core/utils/platform';
import { getHospitalDisplayName, getHospitalLocality } from '@core/utils/utils';


export const Search: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  useEffect(() => {
    document.title = 'Find hospitals | Pulse';
    const metaDesc = document.querySelector('meta[name="description"]');
    if (metaDesc) metaDesc.setAttribute('content', 'Filter and discover hospitals near you by specialty, distance and 24×7 emergency care.');
  }, []);

  // Search parameters state initialized from URL if present
  const [query, setQuery] = useState(searchParams.get('q') || '');
  const [debouncedQuery, setDebouncedQuery] = useState(query);
  const [specialty, setSpecialty] = useState(searchParams.get('specialty') || '');
  const [radius, setRadius] = useState(() => {
    const saved = localStorage.getItem('pulse_pref_radius');
    return saved ? parseInt(saved) : 15;
  });
  const [emergencyOnly, setEmergencyOnly] = useState(searchParams.get('emergency') === 'true');
  const [sortBy, setSortBy] = useState(searchParams.get('sort') || 'distance');

  // Use global user location hook
  const {
    latitude: lat,
    longitude: lng,
    label: cityName,
    source: locationSource,
    locationStatus,
    acquisitionStatus,
    hasUsableLocation,
    searchCoords,
    isRefreshing,
    requestGPSLocation,
  } = useUserLocation();
  const [isLocationModalOpen, setIsLocationModalOpen] = useState(false);
  const [debouncedRadius, setDebouncedRadius] = useState(radius);
  const searchRequestIdRef = useRef(0);
  const searchAbortRef = useRef<AbortController | null>(null);
  const [resultOrigin, setResultOrigin] = useState<{ label: string; source: 'gps' | 'manual' | 'default' } | null>(null);

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedRadius(radius);
    }, 300);
    return () => clearTimeout(handler);
  }, [radius]);

  // Bottom sheet height states: 'collapsed' (80px), 'half' (320px), 'expanded' (85vh)
  const [sheetHeight, setSheetHeight] = useState<number>(320);
  const [isDraggingSheet, setIsDraggingSheet] = useState(false);
  const dragStartY = useRef(0);
  const dragStartHeight = useRef(320);

  const handleTouchStart = (e: React.TouchEvent) => {
    dragStartY.current = e.touches[0].clientY;
    dragStartHeight.current = sheetHeight;
    setIsDraggingSheet(true);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!dragStartY.current) return;
    const deltaY = e.touches[0].clientY - dragStartY.current;
    const newHeight = Math.max(80, Math.min(window.innerHeight * 0.85, dragStartHeight.current - deltaY));
    setSheetHeight(newHeight);
  };

  const handleTouchEnd = () => {
    setIsDraggingSheet(false);
    const expandedVal = window.innerHeight * 0.85;
    const diffs = [
      { height: 80, diff: Math.abs(sheetHeight - 80) },
      { height: 320, diff: Math.abs(sheetHeight - 320) },
      { height: expandedVal, diff: Math.abs(sheetHeight - expandedVal) }
    ];
    diffs.sort((a, b) => a.diff - b.diff);
    setSheetHeight(diffs[0].height);
  };



  // Autocomplete Dropdown State
  const [mobileTab, setMobileTab] = useState<'list' | 'map'>('list');
  const [autocompleteResults, setAutocompleteResults] = useState<{
    hospitals: Array<{ id: string; name: string }>;
    specialties: Array<{ name: string; category?: string; specialty?: string; isTest?: boolean }>;
  }>({ hospitals: [], specialties: [] });
  const [showDropdown, setShowDropdown] = useState(false);
  const [searchingAutocomplete, setSearchingAutocomplete] = useState(false);

  const [hospitals, setHospitals] = useState<Hospital[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedHospitalId, setSelectedHospitalId] = useState<string | undefined>(undefined);
  const [savedIds, setSavedIds] = useState<string[]>([]);
  
  // Hospital comparison tracking state
  const [compareIds, setCompareIds] = useState<string[]>([]);

  // Expanded comprehensive specialties list
  const specialties = [
    { name: 'Cardiology', label: '🫀 Cardiology' },
    { name: 'Orthopedics', label: '🦴 Orthopedics' },
    { name: 'Neurology', label: '🧠 Neurology' },
    { name: 'Pediatrics', label: '👶 Pediatrics' },
    { name: 'Gynecology', label: '🤰 Gynecology' },
    { name: 'Dermatology', label: ' छाला Dermatology' },
    { name: 'Endocrinology', label: '🦋 Endocrinology' },
    { name: 'Gastroenterology', label: '⚕️ Gastroenterology' },
    { name: 'Oncology', label: '🎗️ Oncology' },
    { name: 'Ophthalmology', label: '👁️ Ophthalmology' },
    { name: 'Urology', label: '💧 Urology' },
    { name: 'Psychiatry', label: '🧘 Psychiatry' },
    { name: 'ENT', label: '👂 ENT' },
    { name: 'Pulmonology', label: '🫁 Pulmonology' },
    { name: 'General Surgery', label: '✂️ General Surgery' },
    { name: 'Dental', label: '🦷 Dental' },
    { name: 'Emergency Medicine', label: '🚑 Emergency Medicine' },
    { name: 'Hematology', label: '🩸 Hematology' },
    { name: 'Rheumatology', label: '🦴 Rheumatology' },
    { name: 'General Medicine', label: '🏥 General Medicine' }
  ];

  // Debounce query (clears immediately if empty)
  useEffect(() => {
    if (query === '') {
      setDebouncedQuery('');
      return;
    }
    const handler = setTimeout(() => {
      setDebouncedQuery(query);
    }, 300);

    return () => clearTimeout(handler);
  }, [query]);

  // Click outside to close autocomplete dropdown
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.search-container-main')) {
        setShowDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  // Autocomplete query effect (debounced 300ms)
  useEffect(() => {
    if (query.trim().length < 2) {
      setAutocompleteResults({ hospitals: [], specialties: [] });
      setShowDropdown(false);
      return;
    }

    const delayDebounceFn = setTimeout(async () => {
      setSearchingAutocomplete(true);
      setAutocompleteResults({ hospitals: [], specialties: [] }); // clear stale results
      setShowDropdown(true); // show spinner immediately, no flash of "no match"
      try {
        const data = await hospitalAPI.autocomplete(query, lat, lng, cityName);
        setAutocompleteResults(data);
      } catch (err) {
        console.error('Error fetching autocomplete:', err);
      } finally {
        setSearchingAutocomplete(false);
      }
    }, 300);

    return () => clearTimeout(delayDebounceFn);
  }, [query, lat, lng, cityName]);

  const fetchHospitals = async (searchVal = debouncedQuery, radiusVal = debouncedRadius) => {
    if (!hasUsableLocation || !searchCoords) {
      if (locationStatus !== 'checking') {
        setHospitals([]);
        setResultOrigin(null);
        setLoading(false);
      }
      return;
    }

    const reqId = ++searchRequestIdRef.current;
    if (searchAbortRef.current) {
      searchAbortRef.current.abort();
    }
    const controller = new AbortController();
    searchAbortRef.current = controller;

    const capturedOrigin = {
      label: cityName || 'Current Location',
      source: locationSource,
    };

    setLoading(true);
    try {
      const data = await hospitalAPI.search(
        searchVal,
        specialty,
        radiusVal,
        searchCoords.latitude,
        searchCoords.longitude,
        cityName,
        controller.signal,
        60
      );
      if (reqId !== searchRequestIdRef.current) return;

      // Client-side emergency filter if checked
      let filtered = emergencyOnly ? data.filter(h => h.emergencyAvailable) : data;
      
      // Sort
      if (sortBy === 'rating') {
        filtered = filtered.sort((a, b) => b.rating - a.rating);
      } else if (sortBy === 'distance') {
        filtered = filtered.sort((a, b) => (a.distance || 0) - (b.distance || 0));
      } else {
        // match
        filtered = filtered.sort((a, b) => b.recommendationScore - a.recommendationScore);
      }
      
      setHospitals(filtered);
      setResultOrigin(capturedOrigin);
      
      // Auto highlight first search match if available
      if (filtered.length > 0) {
        setSelectedHospitalId(filtered[0].id);
      } else {
        setSelectedHospitalId(undefined);
      }
    } catch (err: any) {
      if (err?.name === 'CanceledError' || err?.name === 'AbortError' || err?.code === 'ERR_CANCELED') {
        return;
      }
      console.error('Failed fetching hospitals:', err);
    } finally {
      if (reqId === searchRequestIdRef.current) {
        setLoading(false);
      }
    }
  };

  const fetchSaved = async () => {
    if (!user || !hasUsableLocation || !searchCoords) return;
    try {
      const saved = await hospitalAPI.getSaved(searchCoords.latitude, searchCoords.longitude);
      setSavedIds(saved.map(h => h.id));
    } catch (err) {
      console.error(err);
    }
  };

  // Run initial and updated searches
  useEffect(() => {
    if (!hasUsableLocation && locationStatus === 'checking') return;
    fetchHospitals(debouncedQuery, debouncedRadius);
    fetchSaved();
    return () => {
      if (searchAbortRef.current) {
        searchAbortRef.current.abort();
      }
    };
  }, [specialty, debouncedRadius, emergencyOnly, sortBy, searchCoords?.latitude, searchCoords?.longitude, debouncedQuery, locationStatus, hasUsableLocation]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    fetchHospitals(debouncedQuery);
  };

  const handleToggleSave = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!user) {
      navigate('/login');
      return;
    }
    
    // Optimistic UI Update
    const isCurrentlySaved = savedIds.includes(id);
    
    // Update local state
    if (isCurrentlySaved) {
      setSavedIds(prev => prev.filter(savedId => savedId !== id));
    } else {
      setSavedIds(prev => [...prev, id]);
    }

    // Update global dashboard cache for instant home screen update
    try {
      const cached = localStorage.getItem('pulse_cached_counts');
      if (cached) {
        const counts = JSON.parse(cached);
        counts.saved = isCurrentlySaved ? Math.max(0, counts.saved - 1) : counts.saved + 1;
        localStorage.setItem('pulse_cached_counts', JSON.stringify(counts));
      }
    } catch(e) {}

    try {
      if (isCurrentlySaved) {
        await hospitalAPI.unsave(id);
      } else {
        await hospitalAPI.save(id);
      }
    } catch (err) {
      console.error(err);
      toast.error(isCurrentlySaved ? 'Failed to unsave' : 'Failed to save');
      // Revert optimistic update on failure
      if (isCurrentlySaved) {
        setSavedIds(prev => [...prev, id]);
      } else {
        setSavedIds(prev => prev.filter(savedId => savedId !== id));
      }
      
      try {
        const cached = localStorage.getItem('pulse_cached_counts');
        if (cached) {
          const counts = JSON.parse(cached);
          counts.saved = isCurrentlySaved ? counts.saved + 1 : Math.max(0, counts.saved - 1);
          localStorage.setItem('pulse_cached_counts', JSON.stringify(counts));
        }
      } catch(e) {}
    }
  };

  const handleSelectHospital = (id: string) => {
    setSelectedHospitalId(id);
  };

  const handleToggleCompare = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setCompareIds(prev => {
      if (prev.includes(id)) {
        return prev.filter(cid => cid !== id);
      }
      if (prev.length >= 3) {
        toast.error('You can select a maximum of 3 hospitals to compare at once.');
        return prev;
      }
      return [...prev, id];
    });
  };

  return (
    <div className="space-y-6 pb-20 relative text-left">
      <div className="text-left space-y-1.5">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#121414] dark:text-white flex items-center gap-2">
          <Activity className="text-[#1A3BAA] w-7 h-7" />
          Hospitals near you
        </h1>
        <p className="text-sm text-[#4B5563] dark:text-slate-400">
          Filter by specialty, distance and 24×7 emergency care.
        </p>
      </div>

      {/* Red emergency banner per brief */}
      <div className="border border-[#E7373A] bg-red-50 dark:bg-red-950/20 text-[#C62828] dark:text-red-300 rounded-lg p-3 text-sm font-medium flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5">
        <div className="flex items-center gap-2">
          <AlertCircle className="w-5 h-5 shrink-0 text-[#E7373A]" />
          <span>Medical emergency? Call 112.</span>
        </div>
        <button
          type="button"
          onClick={() => setEmergencyOnly(!emergencyOnly)}
          className={`text-sm font-semibold px-3 py-1 rounded transition-colors whitespace-nowrap cursor-pointer ${
            emergencyOnly ? 'bg-[#E7373A] text-white' : 'underline text-[#C62828]'
          }`}
        >
          {emergencyOnly ? 'Showing 24×7 emergency only' : 'Filter 24×7 emergency'}
        </button>
      </div>

      {/* Location Bar with City Notice & "Use my location" button per brief */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-[#4B5563] dark:text-slate-400 bg-white dark:bg-slate-900 border border-[#E5E7EB] dark:border-slate-800 p-3 rounded-xl">
        <div className="flex items-center gap-2">
          <MapPin className="w-4 h-4 text-[#1A3BAA] shrink-0" />
          <span>
            {!hasUsableLocation && (locationStatus === 'checking' || acquisitionStatus === 'acquiring') ? (
              'Detecting your location...'
            ) : hasUsableLocation && locationSource === 'gps' ? (
              <>Showing hospitals near your current location (<strong className="text-[#121414] dark:text-white">{cityName || 'Current Location'}</strong>){isRefreshing ? ' — refreshing...' : '.'}</>
            ) : hasUsableLocation && locationSource === 'manual' ? (
              <>Showing hospitals in <strong className="text-[#121414] dark:text-white">{cityName || 'Selected City'}</strong>.</>
            ) : (
              'Location needed to find nearby hospitals. Use your location or choose a city.'
            )}
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={async () => {
              const success = await requestGPSLocation();
              if (success) toast.success("Location updated via GPS!");
              else toast.error("Could not access GPS. Please choose city manually.");
            }}
            className="px-3 py-1.5 rounded-lg bg-[#EEF2FC] hover:bg-[#1A3BAA] hover:text-white text-[#1A3BAA] text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Navigation className="w-3.5 h-3.5" />
            Use my location
          </button>
          <button
            type="button"
            onClick={() => setIsLocationModalOpen(true)}
            className="px-3 py-1.5 rounded-lg border border-[#E5E7EB] hover:bg-slate-50 text-xs font-medium text-[#121414] dark:text-slate-200 transition-colors cursor-pointer whitespace-nowrap"
          >
            Change city
          </button>
        </div>
      </div>

      {/* Filters Segment */}
      <form onSubmit={handleSearchSubmit} className="bg-white dark:bg-slate-900 rounded-xl p-4 sm:p-5 border border-[#E5E7EB] dark:border-slate-800 space-y-4 text-left shadow-[0_1px_3px_rgba(0,0,0,0.06)] relative z-30">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          {/* Search Query */}
          <div className="md:col-span-5 space-y-1.5 search-container-main relative">
            <label className="text-sm font-medium text-slate-700 dark:text-slate-300">
              Hospital name, specialty, or test
            </label>
            <div className="relative">
              <span className="absolute inset-y-0 left-0 pl-3.5 flex items-center text-slate-400">
                <SearchIcon className="w-4 h-4 text-[#1A3BAA]" />
              </span>
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onFocus={() => { if (query.trim().length >= 2) setShowDropdown(true); }}
                placeholder="Search hospitals, specialties, or tests (e.g. Blood test, Sugar test)..."
                className="w-full h-12 pl-10 pr-4 rounded-lg border border-[#E5E7EB] dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-[#121414] dark:text-white focus:outline-none focus:border-[#1A3BAA]"
              />
            </div>

            {/* Autocomplete Dropdown List */}
            {showDropdown && query.trim().length >= 2 && (
              <div className="absolute left-0 right-0 top-full mt-2 bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-2xl shadow-2xl z-50 p-4 text-left max-h-72 overflow-y-auto">
                {searchingAutocomplete ? (
                  <div className="py-2 text-center text-sm text-slate-500 dark:text-slate-400 flex items-center justify-center gap-2">
                    <Activity className="animate-spin text-[#1A3BAA] w-4 h-4" />
                    Searching...
                  </div>
                ) : autocompleteResults.hospitals.length === 0 && autocompleteResults.specialties.length === 0 ? (
                  <div className="py-4 text-center text-sm text-slate-500 dark:text-slate-400">
                    No matching results found.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {/* Specialties & Tests Autocomplete results */}
                    {autocompleteResults.specialties.length > 0 && (
                      <div>
                        <span className="text-xs font-bold text-[#1A3BAA] uppercase tracking-wider block mb-1.5 px-1">
                          Tests & Services
                        </span>
                        <div className="space-y-1">
                          {autocompleteResults.specialties.map((spec) => (
                            <div
                              key={spec.name}
                              onClick={() => {
                                if (spec.isTest) {
                                  const cleanTestName = spec.name.split(' (')[0];
                                  setQuery(cleanTestName);
                                  if (spec.specialty) setSpecialty(spec.specialty);
                                  setShowDropdown(false);
                                  fetchHospitals(cleanTestName);
                                } else {
                                  setSpecialty(spec.name);
                                  setQuery('');
                                  setShowDropdown(false);
                                  fetchHospitals('');
                                }
                              }}
                              className="px-2.5 py-2 rounded-lg text-sm hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 cursor-pointer flex items-center justify-between group transition-colors"
                            >
                              <div className="flex flex-col text-left pr-2">
                                <span className="font-semibold">{spec.name}</span>
                                {spec.category && (
                                  <span className="text-[11px] text-slate-500 dark:text-slate-400">{spec.category}</span>
                                )}
                              </div>
                              <span className="text-xs bg-[#EEF2FC] text-[#1A3BAA] px-2 py-0.5 rounded-full font-semibold group-hover:bg-[#1A3BAA] group-hover:text-white transition-colors shrink-0">
                                {spec.isTest ? 'Search Test' : 'Filter'}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Hospitals Autocomplete results */}
                    {autocompleteResults.hospitals.length > 0 && (
                      <div>
                        <span className="text-xs font-bold text-red-500 uppercase tracking-wider block mb-1.5 px-1">
                          Hospitals
                        </span>
                        <div className="space-y-1">
                          {autocompleteResults.hospitals.map((hosp) => (
                            <div
                              key={hosp.id}
                              onClick={() => {
                                setQuery(hosp.name);
                                setSelectedHospitalId(hosp.id);
                                setShowDropdown(false);
                              }}
                              className="px-2.5 py-2 rounded-lg text-sm hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 cursor-pointer flex items-center justify-between group transition-colors"
                            >
                              <span className="font-medium">{hosp.name}</span>
                              <span className="text-xs bg-slate-100 dark:bg-slate-800 text-slate-600 px-2 py-0.5 rounded-full group-hover:bg-[#1A3BAA] group-hover:text-white transition-colors shrink-0">
                                Select
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Specialty Dropdown */}
          <div className="md:col-span-3 space-y-1.5">
            <label className="text-sm font-medium text-slate-700 dark:text-slate-300">
              Specialty
            </label>
            <select
              value={specialty}
              onChange={(e) => setSpecialty(e.target.value)}
              className="w-full h-12 px-3 rounded-lg border border-[#E5E7EB] dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-[#121414] dark:text-white focus:outline-none focus:border-[#1A3BAA]"
            >
              <option value="">All specialties</option>
              {specialties.map(spec => (
                <option key={spec.name} value={spec.name}>{spec.label}</option>
              ))}
            </select>
          </div>

          {/* Sort By Dropdown */}
          <div className="md:col-span-2 space-y-1.5">
            <label className="text-sm font-medium text-slate-700 dark:text-slate-300">
              Sort by
            </label>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="w-full h-12 px-3 rounded-lg border border-[#E5E7EB] dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-[#121414] dark:text-white focus:outline-none focus:border-[#1A3BAA]"
            >
              <option value="distance">Nearest first</option>
              <option value="match">Best match</option>
              <option value="rating">Highest rated</option>
            </select>
          </div>

          {/* Search Button (same row as filters!) */}
          <div className="md:col-span-2">
            <button
              type="submit"
              className="w-full h-12 rounded-lg bg-[#1A3BAA] hover:bg-[#142E86] text-white text-sm font-semibold shadow-sm transition-colors flex items-center justify-center gap-2"
            >
              <SearchIcon className="w-4 h-4" />
              <span>Search</span>
            </button>
          </div>
        </div>

        {/* Second Row: 36px 24×7 emergency chip & Radius Slider */}
        <div className="pt-2 border-t border-[#E5E7EB] dark:border-slate-800 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setEmergencyOnly(!emergencyOnly)}
              className={`h-9 px-4 rounded-full text-sm font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap ${
                emergencyOnly
                  ? 'bg-[#EEF2FC] text-[#1A3BAA] border border-[#1A3BAA]'
                  : 'border border-[#E5E7EB] dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-[#1A3BAA]'
              }`}
            >
              <AlertCircle className="w-4 h-4 text-[#1A3BAA]" />
              <span>24×7 emergency</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setQuery('Blood Test');
                setSpecialty('General Medicine');
                fetchHospitals('Blood Test');
              }}
              className={`h-9 px-3.5 rounded-full text-sm font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap ${
                query.toLowerCase().includes('blood')
                  ? 'bg-[#EEF2FC] text-[#1A3BAA] border border-[#1A3BAA]'
                  : 'border border-[#E5E7EB] dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-[#1A3BAA]'
              }`}
            >
              <span>🧪 Blood test</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setQuery('Sugar Test');
                setSpecialty('General Medicine');
                fetchHospitals('Sugar Test');
              }}
              className={`h-9 px-3.5 rounded-full text-sm font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap ${
                query.toLowerCase().includes('sugar')
                  ? 'bg-[#EEF2FC] text-[#1A3BAA] border border-[#1A3BAA]'
                  : 'border border-[#E5E7EB] dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-[#1A3BAA]'
              }`}
            >
              <span>🩸 Sugar test</span>
            </button>
          </div>

          <div className="flex items-center gap-3 max-w-xs w-full">
            <label className="text-sm font-medium text-slate-700 dark:text-slate-300 whitespace-nowrap">
              Radius: <span className="text-[#1A3BAA] font-semibold">{radius} km</span>
            </label>
            <input
              type="range"
              min="2"
              max="40"
              value={radius}
              onChange={(e) => setRadius(parseInt(e.target.value))}
              className="w-full accent-[#1A3BAA] h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer"
            />
          </div>
        </div>
      </form>

          {/* Mobile view switcher between List and Map */}
          <div className="lg:hidden flex items-center justify-center p-1 bg-slate-100 dark:bg-slate-800 rounded-xl max-w-xs mx-auto mb-4">
            <button
              type="button"
              onClick={() => setMobileTab('list')}
              className={`flex-1 py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-all ${
                mobileTab === 'list'
                  ? 'bg-white dark:bg-slate-900 text-primary shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
              }`}
            >
              <List className="w-4 h-4" />
              <span>{loading ? 'List (...)' : `List (${hospitals.length})`}</span>
            </button>
            <button
              type="button"
              onClick={() => setMobileTab('map')}
              className={`flex-1 py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-all ${
                mobileTab === 'map'
                  ? 'bg-white dark:bg-slate-900 text-primary shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
              }`}
            >
              <MapPin className="w-4 h-4" />
              <span>Map view</span>
            </button>
          </div>

          {/* Main Map + List workspace */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-8 items-start">
            {/* Left Side: Hospital List */}
            <div className={`lg:col-span-5 space-y-4 lg:max-h-[600px] lg:overflow-y-auto pr-1 sm:pr-2 text-left ${mobileTab === 'list' ? 'block' : 'hidden lg:block'}`}>
              {/* Active Specialty Filter Header */}
              {specialty && (
                <div className="glass-panel border border-primary/20 bg-primary/5 p-4 rounded-2xl flex items-center justify-between animate-in slide-in-from-top duration-300">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                      🔍 Active Filter: <span className="text-primary font-extrabold">{specialty}</span>
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSpecialty('');
                      navigate('/search');
                    }}
                    className="text-[10px] font-bold bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 px-2.5 py-1 rounded-xl transition-all border border-pulseBorder dark:border-slate-700"
                    title="Clear filter"
                  >
                    Clear (X)
                  </button>
                </div>
              )}
              
              {loading ? (
                <div className="space-y-4">
                  {[1, 2, 3].map((n) => (
                    <div key={n} className="glass-panel rounded-2xl p-5 border border-pulseBorder dark:border-slate-700 h-32 animate-pulse flex flex-col justify-between">
                      <div className="w-[50%] h-4 bg-slate-200 dark:bg-slate-700 rounded" />
                      <div className="w-[80%] h-3 bg-slate-200 dark:bg-slate-700 rounded" />
                      <div className="w-[30%] h-3 bg-slate-200 dark:bg-slate-700 rounded" />
                    </div>
                  ))}
                </div>
              ) : hospitals.length === 0 ? (
                <div className="glass-panel rounded-2xl p-8 border border-amber-200/50 dark:border-amber-900/30 bg-amber-500/5 dark:bg-amber-950/10 text-center space-y-4">
                  <div className="w-12 h-12 rounded-full bg-amber-100 dark:bg-amber-900/30 flex items-center justify-center mx-auto text-amber-600 dark:text-amber-400">
                    <AlertCircle className="w-6 h-6 animate-bounce" />
                  </div>
                  <div className="space-y-1.5 max-w-sm mx-auto">
                    <p className="text-sm font-bold text-slate-900 dark:text-white leading-normal">
                      Pulse is currently optimizing coverage for this region.
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-normal">
                      Full specialty features are active in Delhi, Mumbai, and Bangalore.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsLocationModalOpen(true)}
                    className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold transition-all mx-auto"
                  >
                    Change Search Location
                  </button>
                </div>
              ) : (
                hospitals.map((hosp) => {
                  const isSelected = hosp.id === selectedHospitalId;
                  const isSaved = savedIds.includes(hosp.id);
                  const isComparing = compareIds.includes(hosp.id);

                  return (
                    <div
                      key={hosp.id}
                      onClick={() => handleSelectHospital(hosp.id)}
                      className={`glass-panel rounded-2xl p-5 border transition-all duration-300 cursor-pointer flex flex-col justify-between relative ${
                        isSelected 
                          ? 'border-primary bg-primary/[0.05] shadow-lg shadow-primary/10' 
                          : 'border-pulseBorder dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-500'
                      }`}
                    >
                      <div className="space-y-3">
                        {hosp.photoUrl && (
                          <div className="w-full h-32 rounded-xl overflow-hidden mb-3">
                            <img src={hosp.photoUrl} alt={hosp.name} className="w-full h-full object-cover" />
                          </div>
                        )}
                        <div className="flex flex-col sm:flex-row justify-between items-start gap-3 sm:gap-4">
                          <div className="flex-1 min-w-0">
                            <h3 className="font-bold text-slate-900 dark:text-white text-base leading-snug">{getHospitalDisplayName(hosp.name, hosp.address)}</h3>
                            <p className="text-sm text-slate-500 dark:text-slate-400 flex items-center gap-1.5 mt-1 leading-normal">
                              <MapPin className="w-4 h-4 text-slate-400 shrink-0" />
                              {!isGenericAddress(hosp.address) ? (
                                <span>{getHospitalLocality(hosp.address) || hosp.address}</span>
                              ) : (
                                <a
                                  href={buildHospitalGoogleSearchUrl(hosp.name, hosp.address, 'address and location')}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleExternalLinkClick(e, buildHospitalGoogleSearchUrl(hosp.name, hosp.address, 'address and location'));
                                  }}
                                  className="text-[#1A3BAA] dark:text-blue-400 hover:underline font-medium"
                                >
                                  Search address on Google
                                </a>
                              )}
                            </p>
                            {hosp.phone ? (
                              <div className="mt-2 space-y-0.5">
                                <p className="text-sm text-slate-600 dark:text-slate-400 flex items-center gap-1.5 leading-normal">
                                  <Phone className="w-4 h-4 text-[#1A3BAA]" />
                                  <a href={getDialerHref(hosp.phone, hosp.address)} className="hover:text-[#1A3BAA] transition-colors font-semibold">
                                    {formatIndianPhoneNumber(hosp.phone, hosp.address)}
                                  </a>
                                </p>
                                <p className="text-sm text-[#4B5563] dark:text-slate-400">
                                  Call the hospital to confirm before visiting.
                                </p>
                              </div>
                            ) : (
                              <div className="mt-2 space-y-0.5">
                                <p className="text-sm text-slate-600 dark:text-slate-400 flex items-center gap-1.5 leading-normal">
                                  <Phone className="w-4 h-4 text-slate-400" />
                                  <a 
                                    href={buildHospitalGoogleSearchUrl(hosp.name, hosp.address, 'phone number')}
                                    target="_blank" 
                                    rel="noopener noreferrer"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleExternalLinkClick(e, buildHospitalGoogleSearchUrl(hosp.name, hosp.address, 'phone number'));
                                    }}
                                    className="text-[#1A3BAA] dark:text-blue-400 hover:underline transition-colors font-semibold flex items-center gap-1"
                                  >
                                    <span>Search phone number on Google</span>
                                    <Globe className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                  </a>
                                </p>
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
                            {/* Bookmark Button */}
                            <button
                              type="button"
                              onClick={(e) => handleToggleSave(hosp.id, e)}
                              className={`h-9 w-9 rounded-lg border transition-all flex items-center justify-center ${
                                isSaved 
                                  ? 'border-[#E7373A]/30 bg-red-50 text-[#E7373A]' 
                                  : 'border-[#E5E7EB] dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-500 hover:text-slate-900'
                              }`}
                              title={isSaved ? "Remove from saved" : "Save hospital"}
                            >
                              <Heart className={`w-4 h-4 ${isSaved ? 'fill-[#E7373A]' : ''}`} />
                            </button>
                            
                            {/* Explicit Add to compare Button */}
                            <button
                              type="button"
                              onClick={(e) => handleToggleCompare(hosp.id, e)}
                              className={`h-9 px-3 rounded-lg border text-sm font-semibold transition-all flex items-center gap-1.5 ${
                                isComparing 
                                  ? 'border-[#1A3BAA] bg-[#EEF2FC] text-[#1A3BAA]' 
                                  : 'border-[#E5E7EB] dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-[#1A3BAA]'
                              }`}
                              title={isComparing ? "Remove from comparison" : "Add to comparison"}
                            >
                              {isComparing ? (
                                <>
                                  <CheckSquare className="w-4 h-4 text-[#1A3BAA]" />
                                  <span>Comparing</span>
                                </>
                              ) : (
                                <>
                                  <Square className="w-4 h-4 text-slate-400" />
                                  <span>Add to compare</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center gap-3 text-sm font-medium flex-wrap pt-1">
                          {hasGenuinePulseRating(hosp) ? (
                            <span className="flex items-center gap-1 text-[#B45309] font-semibold">
                              <Star className="w-4 h-4 fill-[#B45309] text-[#B45309]" />
                              <span>Pulse rating {hosp.rating.toFixed(1)} ({hosp.reviewCount} reviews)</span>
                            </span>
                          ) : (
                            <a
                              href={buildHospitalGoogleSearchUrl(hosp.name, hosp.address, 'reviews and rating')}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleExternalLinkClick(e, buildHospitalGoogleSearchUrl(hosp.name, hosp.address, 'reviews and rating'));
                              }}
                              className="flex items-center gap-1 text-[#1A3BAA] dark:text-blue-400 hover:underline font-medium"
                            >
                              <Star className="w-3.5 h-3.5 text-slate-400" />
                              <span>Search rating on Google</span>
                            </a>
                          )}

                          {hosp.emergencyAvailable && (
                            <span className={`h-7 px-2.5 rounded text-sm font-medium flex items-center border ${
                              hosp.emergencyVerified
                                ? 'bg-emerald-50 text-[#12805C] border-[#12805C]/30'
                                : 'bg-amber-50 text-amber-800 border-amber-300/60 dark:bg-amber-950/30 dark:text-amber-300 dark:border-amber-700/50'
                            }`}>
                              {hosp.emergencyVerified ? '24×7 emergency' : 'Emergency reported (unverified)'}
                            </span>
                          )}

                          {typeof hosp.distance === 'number' ? (
                            <span className="h-7 px-2.5 rounded bg-[#EEF2FC] dark:bg-blue-950/50 text-[#1A3BAA] dark:text-blue-300 border border-[#1A3BAA]/20 dark:border-blue-800/60 font-medium flex items-center whitespace-nowrap">
                              {resultOrigin?.source === 'gps'
                                ? `${hosp.distance.toFixed(1)} km from you`
                                : `${hosp.distance.toFixed(1)} km from ${resultOrigin?.label || cityName || 'city'} centre`}
                            </span>
                          ) : null}
                        </div>

                        {/* Active Specialty OPD Hours & INR Fees */}
                        {specialty && (() => {
                          const matchedSpec = hosp.specialties?.find(
                            (s) => s.specialty.name.toLowerCase() === specialty.toLowerCase()
                          );
                          if (!matchedSpec) return null;
                          const hasHours = matchedSpec.opdTimings && matchedSpec.opdTimings.trim() && !matchedSpec.opdTimings.toLowerCase().includes('contact facility') && !matchedSpec.opdTimings.includes('09:00 AM - 05:00 PM');
                          const hasCost = matchedSpec.averageCost > 0;
                          if (!hasHours && !hasCost) return null;

                          return (
                            <div className="p-3 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-medium space-y-1.5">
                              {hasHours && (
                                <div className="flex justify-between items-center text-sm">
                                  <span className="text-slate-500 dark:text-slate-400">Consulting hours</span>
                                  <span className="font-semibold text-slate-900 dark:text-white">
                                    {matchedSpec.opdTimings}
                                  </span>
                                </div>
                              )}
                              {hasCost && (
                                <div className="flex justify-between items-center text-sm">
                                  <span className="text-slate-500 dark:text-slate-400">Consultation fee</span>
                                  <span className="font-semibold text-slate-900 dark:text-white">
                                    ₹{matchedSpec.averageCost}
                                  </span>
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      </div>

                      <div className="flex justify-between items-center pt-3 border-t border-slate-200 dark:border-slate-700 mt-4 gap-4 flex-wrap">
                        {hosp.workingHours && !hosp.workingHours.toLowerCase().includes('contact facility') ? (
                          <span className="text-sm text-slate-600 dark:text-slate-400 font-medium">
                            Open: {hosp.workingHours}
                          </span>
                        ) : (
                          <a
                            href={buildHospitalGoogleSearchUrl(hosp.name, hosp.address, 'opening hours')}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleExternalLinkClick(e, buildHospitalGoogleSearchUrl(hosp.name, hosp.address, 'opening hours'));
                            }}
                            className="text-sm text-[#1A3BAA] dark:text-blue-400 hover:underline font-medium"
                          >
                            Check opening hours on Google
                          </a>
                        )}
                        
                        <div className="flex items-center gap-4">
                          <a
                            href={`https://www.google.com/maps/search/?api=1&query=${hosp.latitude},${hosp.longitude}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleExternalLinkClick(e, `https://www.google.com/maps/search/?api=1&query=${hosp.latitude},${hosp.longitude}`);
                            }}
                            className="text-sm text-[#1A3BAA] dark:text-blue-400 hover:underline font-semibold flex items-center gap-1.5"
                          >
                            <Navigation className="w-4 h-4 text-[#1A3BAA] shrink-0" />
                            <span>Start navigation</span>
                          </a>

                          <button
                            onClick={() => navigate(`/hospitals/${hosp.id}${specialty ? `?specialty=${specialty}` : ''}`)}
                            className="text-sm text-[#1A3BAA] hover:underline font-semibold flex items-center gap-1"
                          >
                            <span>View departments</span>
                            <ArrowRight className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}

              {/* Disclaimers */}
              {!loading && hospitals.length > 0 && (
                <div className="mt-4 p-4 bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 rounded-2xl flex flex-col gap-3">
                  <div>
                    <strong className="text-sm font-semibold text-slate-900 dark:text-white block mb-1">Ratings & data disclaimer</strong>
                    <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                      Ratings shown reflect verified Pulse user reviews where available. Facility data is sourced from OpenStreetMap (© OpenStreetMap contributors) and public records.
                    </p>
                  </div>
                  <div className="border-t border-slate-200 dark:border-slate-700 pt-3">
                    <strong className="text-sm font-semibold text-slate-900 dark:text-white block mb-1">Hospital comparison disclaimer</strong>
                    <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                      Information is based on publicly available data. Users should contact the hospital directly for the latest and most accurate details.
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Right Side: Leaflet Map */}
            <div className={`lg:col-span-7 h-[420px] sm:h-[600px] rounded-2xl overflow-hidden shadow-sm relative border border-pulseBorder dark:border-slate-700 ${mobileTab === 'map' ? 'block' : 'hidden lg:block'}`}>
              <Map
                hospitals={hospitals.map(h => ({
                  id: h.id,
                  name: h.name,
                  address: h.address,
                  latitude: h.latitude,
                  longitude: h.longitude,
                  rating: h.rating,
                  reviewCount: h.reviewCount,
                  recommendationScore: h.recommendationScore
                }))}
                selectedHospitalId={selectedHospitalId}
                onSelectHospital={handleSelectHospital}
                onViewDetails={(id) => navigate(`/hospitals/${id}${specialty ? `?specialty=${specialty}` : ''}`)}
                userLat={lat!}
                userLng={lng!}
              />
            </div>
          </div>

          {/* Floating comparison dock at the bottom */}
          {compareIds.length > 0 && (
            <div className="fixed bottom-[72px] sm:bottom-6 left-1/2 -translate-x-1/2 z-[2000] w-full max-w-lg px-4 animate-slide-up">
              <div className="glass-panel border border-primary/30 bg-slate-50/90 dark:bg-slate-900/90 backdrop-blur-xl p-3.5 sm:p-4 rounded-2xl flex items-center justify-between shadow-2xl">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-primary/15 flex items-center justify-center text-primary">
                    <Layers className="w-5 h-5 animate-pulse" />
                  </div>
                  <div className="text-left">
                    <span className="text-xs font-bold text-slate-900 dark:text-white block">Compare Panel Active</span>
                    <span className="text-[10px] text-slate-500 dark:text-slate-400">{compareIds.length} hospital{compareIds.length > 1 ? 's' : ''} selected (Max 3)</span>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setCompareIds([])}
                    className="px-3 py-2 rounded-xl text-[10px] text-slate-500 hover:text-slate-900 font-bold"
                  >
                    Clear
                  </button>
                  <button
                    onClick={() => navigate(`/compare?ids=${compareIds.join(',')}`)}
                    className="px-4 py-2 bg-primary hover:bg-primary-hover text-white text-[10px] font-bold rounded-xl flex items-center gap-1 shadow-md shadow-primary/25 transition-all"
                  >
                    Compare Side-by-Side
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          )}

      <LocationModal 
        isOpen={isLocationModalOpen} 
        onClose={() => setIsLocationModalOpen(false)} 
      />
    </div>
  );
};
