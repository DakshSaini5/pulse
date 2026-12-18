import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { authAPI } from '@core/services/api';
import { diagCount, diagLog } from '@core/utils/diag';

interface User {
  id: string;
  email: string;
  mobileNumber?: string;
  name: string;
  role: string;
  authProvider?: string;
}

export type AuthStatus = 'hydrating' | 'authenticated' | 'transient_unavailable' | 'unauthenticated';

interface AuthContextType {
  user: User | null;
  authStatus: AuthStatus;
  loading: boolean;
  authError: string | null;
  login: (identifier: string, password: string) => Promise<void>;
  googleLogin: (credential: string) => Promise<void>;
  register: (name: string, email: string, mobileNumber: string, password: string, code: string) => Promise<void>;
  logout: () => void;
  refreshUser: () => Promise<void>;
  retrySessionRestore: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);
const MAX_TRANSIENT_RETRIES = 3;

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatus>('hydrating');
  const [authError, setAuthError] = useState<string | null>(null);
  const userRef = useRef<User | null>(null);
  const authStatusRef = useRef<AuthStatus>('hydrating');
  const retryCountRef = useRef(0);
  const loading = authStatus === 'hydrating';

  const setMachineState = useCallback((nextStatus: AuthStatus, reason: string) => {
    const prev = authStatusRef.current;
    if (prev !== nextStatus) {
      diagLog('auth.state_transition', { from: prev, to: nextStatus, reason });
    }
    authStatusRef.current = nextStatus;
    setAuthStatus(nextStatus);
  }, []);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const runBootstrap = useCallback(async () => {
    const t0 = performance.now();
    diagLog('auth.bootstrap_start', { count: diagCount('auth.bootstrap') });
    if (!userRef.current) {
      setMachineState('hydrating', 'bootstrap_start');
    }
    setAuthError(null);
    try {
      const freshUser = await authAPI.bootstrapSession();
      retryCountRef.current = 0;
      if (freshUser) {
        setUser(freshUser);
        setMachineState('authenticated', 'bootstrap_ok');
      } else {
        setUser(null);
        setMachineState('unauthenticated', 'bootstrap_empty');
      }
      diagLog('auth.bootstrap_done', { ms: Math.round(performance.now() - t0), authenticated: Boolean(freshUser) });
    } catch (error: any) {
      const status = error?.response?.status || 0;
      diagLog('auth.bootstrap_error', { ms: Math.round(performance.now() - t0), status, code: error?.code || error?.name || 'unknown' });
      if (status === 401 || status === 403) {
        retryCountRef.current = 0;
        await authAPI.logout();
        setUser(null);
        setMachineState('unauthenticated', `bootstrap_http_${status}`);
      } else {
        setAuthError('Unable to reach authentication service. Your session will retry automatically.');
        setMachineState('transient_unavailable', status ? `bootstrap_http_${status}` : (error?.code || 'network'));
        console.warn('[Pulse] Silent session bootstrap failed due to transient storage/network/server error.');
      }
    }
  }, [setMachineState]);

  useEffect(() => {
    diagLog('auth.provider_mount', { count: diagCount('auth.provider') });
    runBootstrap();
    return () => diagLog('auth.provider_unmount');
  }, [runBootstrap]);

  useEffect(() => {
    const handleSessionExpired = () => {
      retryCountRef.current = 0;
      setUser(null);
      setAuthError(null);
      setMachineState('unauthenticated', 'session_expired_event');
    };
    const handleTransientError = (e: Event) => {
      const reason = (e as CustomEvent)?.detail?.reason || 'interceptor_transient';
      setAuthError('Connection interrupted. Retrying your session safely.');
      // Preserve in-memory user identity during transient errors while flagging unavailable state
      setMachineState('transient_unavailable', String(reason));
    };
    window.addEventListener('pulse:session-expired', handleSessionExpired);
    window.addEventListener('pulse:auth-transient-error', handleTransientError);

    let appStateListener: Promise<{ remove: () => Promise<void> }> | null = null;
    if (Capacitor.isNativePlatform()) {
      appStateListener = CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        diagLog('app.state_change', { isActive, authStatus: authStatusRef.current });
        if (isActive && authStatusRef.current === 'transient_unavailable' && retryCountRef.current < MAX_TRANSIENT_RETRIES) {
          retryCountRef.current += 1;
          runBootstrap();
        }
      });
    }

    return () => {
      window.removeEventListener('pulse:session-expired', handleSessionExpired);
      window.removeEventListener('pulse:auth-transient-error', handleTransientError);
      if (appStateListener) {
        appStateListener.then((l) => l.remove()).catch(() => {});
      }
    };
  }, [runBootstrap, setMachineState]);

  const refreshUser = async () => {
    try {
      const userData = await authAPI.verifyToken();
      setUser(userData);
      setMachineState(userData ? 'authenticated' : 'unauthenticated', 'refresh_user');
    } catch (err: any) {
      if (err.response?.status === 401 || err.response?.status === 403) {
        await authAPI.logout();
        setUser(null);
        setMachineState('unauthenticated', 'refresh_user_rejected');
      } else {
        setMachineState('transient_unavailable', 'refresh_user_transient');
      }
    }
  };

  const login = async (identifier: string, password: string) => {
    setAuthError(null);
    const data = await authAPI.login(identifier, password);
    retryCountRef.current = 0;
    setUser(data.user);
    setMachineState('authenticated', 'login_ok');
  };

  const googleLogin = async (credential: string) => {
    setAuthError(null);
    const data = await authAPI.googleAuth(credential);
    retryCountRef.current = 0;
    setUser(data.user);
    setMachineState('authenticated', 'google_login_ok');
  };

  const register = async (name: string, email: string, mobileNumber: string, password: string, code: string) => {
    setAuthError(null);
    const data = await authAPI.register(name, email, mobileNumber, password, code);
    retryCountRef.current = 0;
    setUser(data.user);
    setMachineState('authenticated', 'register_ok');
  };

  const logout = () => {
    retryCountRef.current = 0;
    setAuthError(null);
    authAPI.logout();
    setUser(null);
    setMachineState('unauthenticated', 'explicit_logout');
  };

  return (
    <AuthContext.Provider value={{ user, authStatus, loading, authError, login, googleLogin, register, logout, refreshUser, retrySessionRestore: runBootstrap }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
