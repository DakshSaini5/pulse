import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { StatusBar, Style } from '@capacitor/status-bar';
import { diagCount, diagLog } from '@core/utils/diag';

interface ThemeContextType {
  isDarkMode: boolean;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isDarkMode, setIsDarkMode] = useState(false);

  const syncNativeStatusBar = useCallback((dark: boolean) => {
    if (!Capacitor.isNativePlatform()) return;
    // In dark mode, StatusBar Style.Dark renders light icons; in light mode, Style.Light renders dark icons.
    StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light }).catch(() => {});
  }, []);

  useEffect(() => {
    diagLog('theme.provider_mount', { count: diagCount('theme.provider') });
    const savedTheme = localStorage.getItem('pulse_theme');
    const initialDark = savedTheme === 'dark';
    setIsDarkMode(initialDark);
    if (initialDark) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    syncNativeStatusBar(initialDark);

    if (!Capacitor.isNativePlatform()) return;
    const listener = CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) {
        const currentDark = document.documentElement.classList.contains('dark');
        syncNativeStatusBar(currentDark);
      }
    });
    return () => {
      listener.then((l) => l.remove()).catch(() => {});
    };
  }, [syncNativeStatusBar]);

  const toggleTheme = () => {
    setIsDarkMode((prev) => {
      const newTheme = !prev;
      diagLog('theme.toggle', { dark: newTheme, count: diagCount('theme.toggle') });
      if (newTheme) {
        document.documentElement.classList.add('dark');
        localStorage.setItem('pulse_theme', 'dark');
      } else {
        document.documentElement.classList.remove('dark');
        localStorage.setItem('pulse_theme', 'light');
      }
      syncNativeStatusBar(newTheme);
      return newTheme;
    });
  };

  return (
    <ThemeContext.Provider value={{ isDarkMode, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
};

export const useTheme = () => {
  const context = useContext(ThemeContext);
  if (context === undefined) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
};
