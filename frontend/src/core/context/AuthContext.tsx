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

interface AuthContextType {
  user: User | null;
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

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const userRef = useRef<User | null>(null);
  const transientBootstrapErrorRef = useRef(false);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const runBootstrap = useCallback(async () => {
    const t0 = performance.now();
    diagLog('auth.bootstrap_start', { count: diagCount('auth.bootstrap') });
    setLoading(true);
    setAuthError(null);
    try {
      const freshUser = await authAPI.bootstrapSession();
      transientBootstrapErrorRef.current = false;
      setUser(freshUser || null);
      diagLog('auth.bootstrap_done', { ms: Math.round(performance.now() - t0), authenticated: Boolean(freshUser) });
    } catch (error: any) {
      diagLog('auth.bootstrap_error', { ms: Math.round(performance.now() - t0), status: error.response?.status || 0 });
      if (error.response?.status === 401 || error.response?.status === 403) {
        transientBootstrapErrorRef.current = false;
        await authAPI.logout();
        setUser(null);
      } else {
        transientBootstrapErrorRef.current = true;
        setAuthError('Unable to reach authentication service. Your session will retry automatically.');
        console.warn('[Pulse] Silent session bootstrap failed due to network/server error.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    diagLog('auth.provider_mount', { count: diagCount('auth.provider') });
    runBootstrap();
    return () => diagLog('auth.provider_unmount');
  }, [runBootstrap]);

  useEffect(() => {
    const handleSessionExpired = () => {
      transientBootstrapErrorRef.current = false;
      setUser(null);
      setLoading(false);
    };
    window.addEventListener('pulse:session-expired', handleSessionExpired);

    let appStateListener: Promise<{ remove: () => Promise<void> }> | null = null;
    if (Capacitor.isNativePlatform()) {
      appStateListener = CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive && !userRef.current && transientBootstrapErrorRef.current) {
          runBootstrap();
        }
      });
    }

    return () => {
      window.removeEventListener('pulse:session-expired', handleSessionExpired);
      if (appStateListener) {
        appStateListener.then((l) => l.remove()).catch(() => {});
      }
    };
  }, [runBootstrap]);

  const refreshUser = async () => {
    try {
      const userData = await authAPI.verifyToken();
      setUser(userData);
    } catch (err: any) {
      if (err.response?.status === 401 || err.response?.status === 403) {
        authAPI.logout();
        setUser(null);
      }
    }
  };

  const login = async (identifier: string, password: string) => {
    setAuthError(null);
    const data = await authAPI.login(identifier, password);
    transientBootstrapErrorRef.current = false;
    setUser(data.user);
    setLoading(false);
  };

  const googleLogin = async (credential: string) => {
    setAuthError(null);
    const data = await authAPI.googleAuth(credential);
    transientBootstrapErrorRef.current = false;
    setUser(data.user);
    setLoading(false);
  };

  const register = async (name: string, email: string, mobileNumber: string, password: string, code: string) => {
    setAuthError(null);
    const data = await authAPI.register(name, email, mobileNumber, password, code);
    transientBootstrapErrorRef.current = false;
    setUser(data.user);
    setLoading(false);
  };

  const logout = () => {
    transientBootstrapErrorRef.current = false;
    setAuthError(null);
    authAPI.logout();
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, loading, authError, login, googleLogin, register, logout, refreshUser, retrySessionRestore: runBootstrap }}>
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
