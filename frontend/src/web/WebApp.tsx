import React, { useEffect, Suspense, lazy } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { StatusBar, Style } from '@capacitor/status-bar';
import { SplashScreen } from '@capacitor/splash-screen';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, useAuth } from '../core/context/AuthContext';
import { ThemeProvider } from '../core/context/ThemeContext';
import { LocationProvider } from '../core/context/LocationContext';
import { Layout } from './components/Layout';
import { Landing } from './pages/Landing';
import { Comparison } from './pages/Comparison';
import { SavedHospitals } from './pages/SavedHospitals';
import { PrescriptionCenter } from './pages/PrescriptionCenter';
import { HealthTrends } from './pages/HealthTrends';
import { Terms } from './pages/Terms';

import { Search } from './pages/Search';
import { HospitalDetail } from './pages/HospitalDetail';
import { ReportCenter } from './pages/ReportCenter';
import { AdminDashboard } from './pages/AdminDashboard';
import { Login } from './pages/Login';
import { Register } from './pages/Register';
import { Forgot } from './pages/Forgot';
import { Profile } from './pages/Profile';
import { Settings } from './pages/Settings';
import { About } from './pages/About';
import { Contact } from './pages/Contact';
import { Privacy } from './pages/Privacy';
import { DeleteAccount } from './pages/DeleteAccount';
import { NotFound } from './pages/NotFound';
import { FAQ } from './pages/FAQ';
import { Sitemap } from './pages/Sitemap';
import { Disclaimer } from './pages/Disclaimer';
import { HowItWorks } from './pages/HowItWorks';
import { PulsePlus } from './pages/PulsePlus';
import { MedicalTerms } from './pages/MedicalTerms';
import { DataSources } from './pages/DataSources';
import { attachGlobalDiagListeners, diagCount, diagLog } from '../core/utils/diag';
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

// Scroll to top on new route navigation while preserving /search scroll on Back (POP)
const ScrollToTop: React.FC = () => {
  const { pathname } = useLocation();
  const navType = useNavigationType();

  useEffect(() => {
    diagLog('nav.route_change', { pathname, navType, count: diagCount('nav.route') });
    if (navType === 'POP' && pathname === '/search') {
      return;
    }
    window.scrollTo(0, 0);
  }, [pathname, navType]);

  return null;
};

// Purges account-scoped private caches whenever auth is cleared or account switches
const AuthCacheBridge: React.FC = () => {
  useEffect(() => {
    const purgeAccountCaches = () => {
      queryClient.cancelQueries({ queryKey: ['account'] });
      queryClient.removeQueries({ queryKey: ['account'] });
    };
    window.addEventListener('pulse:auth-cleared', purgeAccountCaches);
    window.addEventListener('pulse:session-expired', purgeAccountCaches);
    return () => {
      window.removeEventListener('pulse:auth-cleared', purgeAccountCaches);
      window.removeEventListener('pulse:session-expired', purgeAccountCaches);
    };
  }, []);
  return null;
};

import { LocalNotifications } from '@capacitor/local-notifications';

// Handles Android hardware back button and splash screen
const NativeHandler: React.FC = () => {
  const navigate = useNavigate();
  const navigateRef = React.useRef(navigate);
  useEffect(() => {
    navigateRef.current = navigate;
  }, [navigate]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    const initNative = async () => {
      try {
        // Request Notification permissions for Play Store requirements
        const permStatus = await LocalNotifications.checkPermissions();
        if (permStatus.display !== 'granted') {
          await LocalNotifications.requestPermissions();
        }

        await SplashScreen.hide({ fadeOutDuration: 300 });
      } catch (e) {
        // Silently ignore if plugins fail
      }
    };
    initNative();

    const listener = CapacitorApp.addListener('backButton', ({ canGoBack }) => {
      if (canGoBack) {
        navigateRef.current(-1);
      } else {
        CapacitorApp.minimizeApp();
      }
    });

    return () => { listener.then(l => l.remove()); };
  }, []);

  return null;
};

// Guard Route for Registered Users
const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, authStatus, loading, retrySessionRestore } = useAuth();
  
  if (loading) {
    diagLog('guard.protected_loading_spinner', { count: diagCount('guard.spinner') });
    return (
      <div className="min-h-[60vh] flex items-center justify-center bg-transparent">
        <div className="w-12 h-12 rounded-full border-4 border-slate-200 dark:border-slate-800 border-t-primary animate-spin" />
      </div>
    );
  }

  if (!user && authStatus === 'transient_unavailable') {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center gap-4 px-6 text-center">
        <p className="text-sm font-medium text-slate-600 dark:text-slate-300">
          Reconnecting your session…
        </p>
        <button
          type="button"
          onClick={() => { retrySessionRestore(); }}
          className="px-4 py-2 rounded-lg bg-[#1A3BAA] hover:bg-[#142E86] text-white text-sm font-semibold transition-colors"
        >
          Retry
        </button>
      </div>
    );
  }
  
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  
  return <>{children}</>;
};

// Guard Route for Admins
const AdminRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, loading } = useAuth();
  
  if (loading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center bg-transparent">
        <div className="w-12 h-12 rounded-full border-4 border-slate-200 dark:border-slate-800 border-t-primary animate-spin" />
      </div>
    );
  }
  
  if (!user || user.role !== 'ADMIN') {
    return <Navigate to="/search" replace />;
  }
  
  return <>{children}</>;
};

const DiagSuspenseFallback: React.FC = () => {
  useEffect(() => {
    const t0 = performance.now();
    diagLog('suspense.fallback_mount', { count: diagCount('suspense.fallback') });
    return () => {
      diagLog('suspense.fallback_unmount', { ms: Math.round(performance.now() - t0) });
    };
  }, []);
  return (
    <div className="min-h-[60vh] flex items-center justify-center bg-transparent">
      <div className="w-12 h-12 rounded-full border-4 border-slate-200 dark:border-slate-800 border-t-primary animate-spin" />
    </div>
  );
};

export const App: React.FC = () => {
  useEffect(() => {
    attachGlobalDiagListeners();
    diagLog('app.root_mount', { count: diagCount('app.root') });
    return () => diagLog('app.root_unmount');
  }, []);
  return (
    <QueryClientProvider client={queryClient}>
      <Router>
        <AuthCacheBridge />
        <ScrollToTop />
        <NativeHandler />
        <AuthProvider>
          <ThemeProvider>
            <LocationProvider>
              <Layout>
                <Suspense fallback={<DiagSuspenseFallback />}>
                <Routes>
                {/* Public Pages */}
                <Route path="/" element={<Landing />} />
                <Route path="/search" element={<Search />} />
                <Route path="/hospitals/:id" element={<HospitalDetail />} />
                <Route path="/hospital/:id" element={<HospitalDetail />} />
                <Route path="/compare" element={<Comparison />} />
                <Route path="/reports" element={<ReportCenter />} />
                <Route path="/analyze" element={<Navigate to="/reports" replace />} />
                <Route path="/prescriptions" element={<PrescriptionCenter />} />
                <Route path="/medical-terms" element={<MedicalTerms />} />
                <Route path="/data-sources" element={<DataSources />} />
                <Route path="/how-it-works" element={<HowItWorks />} />
                <Route path="/faq" element={<FAQ />} />
                <Route path="/pulse-plus" element={<PulsePlus />} />
                <Route path="/sitemap" element={<Sitemap />} />
                <Route path="/disclaimer" element={<Disclaimer />} />
                <Route path="/about" element={<About />} />
                <Route path="/contact" element={<Contact />} />
                <Route path="/privacy" element={<Privacy />} />
                <Route path="/terms" element={<Terms />} />
                <Route path="/delete-account" element={<DeleteAccount />} />
                <Route path="/dashboard" element={<Navigate to="/saved" replace />} />
                <Route path="/login" element={<Login />} />
                <Route path="/register" element={<Register />} />
                <Route path="/forgot" element={<Forgot />} />

                {/* Guarded Dashboard Pages */}
                <Route 
                  path="/saved" 
                  element={
                    <ProtectedRoute>
                      <SavedHospitals />
                    </ProtectedRoute>
                  } 
                />

                <Route 
                  path="/trends" 
                  element={
                    <ProtectedRoute>
                      <HealthTrends />
                    </ProtectedRoute>
                  } 
                />
                <Route 
                  path="/profile" 
                  element={
                    <ProtectedRoute>
                      <Profile />
                    </ProtectedRoute>
                  } 
                />
                <Route 
                  path="/settings" 
                  element={
                    <ProtectedRoute>
                      <Settings />
                    </ProtectedRoute>
                  } 
                />

                {/* Guarded Admin Dashboard */}
                <Route 
                  path="/admin" 
                  element={
                    <AdminRoute>
                      <AdminDashboard />
                    </AdminRoute>
                  } 
                />

                {/* Fallback Redirect */}
                <Route path="*" element={<NotFound />} />
                </Routes>
              </Suspense>
              </Layout>
            </LocationProvider>
          </ThemeProvider>
        </AuthProvider>
      </Router>
    </QueryClientProvider>
  );
};

export default App;
