import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import { Capacitor } from '@capacitor/core';

const {
  mockPrefGet,
  mockPrefSet,
  mockPrefRemove,
  mockSecGetItem,
  mockSecSetItem,
  mockSecRemoveItem,
  mockSecSetKeyPrefix,
  mockSecSetSynchronize,
  mockSecSetDefaultKeychainAccess,
} = vi.hoisted(() => ({
  mockPrefGet: vi.fn(),
  mockPrefSet: vi.fn(),
  mockPrefRemove: vi.fn(),
  mockSecGetItem: vi.fn(),
  mockSecSetItem: vi.fn(),
  mockSecRemoveItem: vi.fn(),
  mockSecSetKeyPrefix: vi.fn(),
  mockSecSetSynchronize: vi.fn(),
  mockSecSetDefaultKeychainAccess: vi.fn(),
}));

vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    get: mockPrefGet,
    set: mockPrefSet,
    remove: mockPrefRemove,
  },
}));

vi.mock('@aparajita/capacitor-secure-storage', () => ({
  KeychainAccess: {
    afterFirstUnlockThisDeviceOnly: 3,
  },
  SecureStorage: {
    getItem: mockSecGetItem,
    setItem: mockSecSetItem,
    removeItem: mockSecRemoveItem,
    setKeyPrefix: mockSecSetKeyPrefix,
    setSynchronize: mockSecSetSynchronize,
    setDefaultKeychainAccess: mockSecSetDefaultKeychainAccess,
  },
}));

import { api, authAPI, getAccessToken, setAccessToken } from './api';

describe('API Service & Frontend Storage Security (Batch 4)', () => {
  beforeEach(() => {
    localStorage.clear();
    setAccessToken(null);
    vi.restoreAllMocks();
  });

  it('authAPI.getCurrentUser should return null when not logged in', () => {
    expect(authAPI.getCurrentUser()).toBeNull();
  });

  it('authAPI.login on web should store access token & user in memory ONLY (never refresh token in localStorage)', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.spyOn(api, 'post').mockResolvedValueOnce({
      data: {
        token: 'mem-access-jwt',
        refreshToken: 'secret-refresh-jwt',
        user: { id: 'u1', name: 'Alice' },
      },
    });

    await authAPI.login('alice@example.com', 'Password123!');

    expect(getAccessToken()).toBe('mem-access-jwt');
    expect(authAPI.getCurrentUser()).toEqual({ id: 'u1', name: 'Alice' });
    expect(localStorage.getItem('pulse_refresh_token')).toBeNull();
    expect(localStorage.getItem('pulse_token')).toBeNull();
    expect(localStorage.getItem('pulse_user')).toBeNull();
  });

  it('authAPI.logout should call raw axios.post with credentials & CSRF header and purge sensitive keys while preserving UI preferences', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    setAccessToken('expired-access-token');
    localStorage.setItem('pulse_refresh_token', 'legacy-rf');
    localStorage.setItem('pulse_chat_cache', '[{"text":"medical"}]');
    localStorage.setItem('pulse_latitude', '12.97');
    localStorage.setItem('pulse_theme', 'dark');

    const postSpy = vi.spyOn(axios, 'post').mockResolvedValueOnce({ data: { success: true } });
    await authAPI.logout();

    expect(postSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/auth/logout'),
      {},
      expect.objectContaining({
        withCredentials: true,
        headers: expect.objectContaining({
          'X-Requested-With': 'PulseClient',
          Authorization: 'Bearer expired-access-token',
        }),
      })
    );
    expect(getAccessToken()).toBeNull();
    expect(localStorage.getItem('pulse_refresh_token')).toBeNull();
    expect(localStorage.getItem('pulse_chat_cache')).toBeNull();
    expect(localStorage.getItem('pulse_latitude')).toBeNull();
    // Unrelated UI preference preserved
    expect(localStorage.getItem('pulse_theme')).toBe('dark');
  });

  it('authAPI.bootstrapSession should purge legacy sensitive localStorage keys and restore session via HttpOnly cookie', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    localStorage.setItem('pulse_refresh_token', 'old-plain-rf');
    localStorage.setItem('pulse_chat_cache', 'secret-medical-chat');
    localStorage.setItem('pulse_latitude', '12.97');
    localStorage.setItem('pulse_longitude', '77.59');
    localStorage.setItem('pulse_theme', 'dark');

    const postSpy = vi.spyOn(axios, 'post').mockResolvedValueOnce({
      data: {
        token: 'restored-access',
        user: { id: 'u2', name: 'Bob' },
      },
    });

    const user = await authAPI.bootstrapSession();
    expect(user).toEqual({ id: 'u2', name: 'Bob' });
    expect(getAccessToken()).toBe('restored-access');
    expect(postSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/auth/refresh'),
      {},
      expect.objectContaining({
        withCredentials: true,
        headers: expect.objectContaining({
          'X-Requested-With': 'PulseClient',
          'X-Client-Platform': 'web',
        }),
      })
    );
    expect(localStorage.getItem('pulse_refresh_token')).toBeNull();
    expect(localStorage.getItem('pulse_chat_cache')).toBeNull();
    expect(localStorage.getItem('pulse_latitude')).toBeNull();
    expect(localStorage.getItem('pulse_longitude')).toBeNull();
    expect(localStorage.getItem('pulse_theme')).toBe('dark');
  });

  it('should coordinate concurrent 401 responses on web via HttpOnly cookie and clear memory on 401 refresh rejection', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    setAccessToken('old-access');

    const origAdapter = api.defaults.adapter;
    let callCount = 0;
    api.defaults.adapter = vi.fn().mockImplementation(async (config) => {
      callCount += 1;
      if (callCount <= 2) {
        throw { response: { status: 401 }, config };
      }
      return { data: { ok: true }, status: 200, headers: {}, config };
    });

    const refreshPostSpy = vi.spyOn(axios, 'post').mockResolvedValueOnce({
      data: { token: 'fresh-access', refreshToken: 'rotated-rf-cookie' },
    });

    try {
      const [r1, r2] = await Promise.all([api.get('/api/a'), api.get('/api/b')]);
      expect(r1.data).toEqual({ ok: true });
      expect(r2.data).toEqual({ ok: true });
      expect(refreshPostSpy).toHaveBeenCalledTimes(1);
      expect(getAccessToken()).toBe('fresh-access');
      expect(localStorage.getItem('pulse_refresh_token')).toBeNull();

      // Failed refresh clears memory
      api.defaults.adapter = vi.fn().mockImplementation(async (config) => {
        throw { response: { status: 401 }, config };
      });
      refreshPostSpy.mockRejectedValueOnce({ response: { status: 401 } });

      await expect(api.get('/api/c')).rejects.toBeDefined();
      expect(getAccessToken()).toBeNull();
      expect(authAPI.getCurrentUser()).toBeNull();
    } finally {
      api.defaults.adapter = origAdapter;
    }
  });

  it('should use SecureStorage for refresh tokens on native platforms, migrate legacy Preferences/localStorage, and never copy back to Preferences', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    mockSecSetKeyPrefix.mockResolvedValue(undefined);
    mockSecSetSynchronize.mockResolvedValue(undefined);
    mockSecSetDefaultKeychainAccess.mockResolvedValue(undefined);
    mockSecGetItem.mockResolvedValueOnce(null);
    mockSecSetItem.mockResolvedValue(undefined);
    mockSecRemoveItem.mockResolvedValue(undefined);
    mockPrefGet.mockResolvedValueOnce({ value: 'legacy-pref-rf' });
    mockPrefRemove.mockResolvedValue(undefined);
    localStorage.setItem('pulse_refresh_token', 'legacy-local-rf');

    const postSpy = vi.spyOn(axios, 'post').mockResolvedValueOnce({
      data: { token: 'native-access', refreshToken: 'native-rotated-rf', user: { id: 'u3' } },
    });

    await authAPI.bootstrapSession();

    expect(mockSecSetKeyPrefix).toHaveBeenCalledWith('pulse_sec_');
    expect(mockSecSetSynchronize).toHaveBeenCalledWith(false);
    expect(mockSecSetItem).toHaveBeenCalledWith('pulse_refresh_token', 'legacy-pref-rf');
    expect(mockPrefRemove).toHaveBeenCalledWith({ key: 'pulse_refresh_token' });
    expect(mockPrefSet).not.toHaveBeenCalled();
    expect(postSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/auth/refresh'),
      { refreshToken: 'legacy-pref-rf' },
      expect.objectContaining({
        headers: expect.objectContaining({
          'X-Requested-With': 'PulseClient',
          'X-Client-Platform': 'native',
        }),
      })
    );
    expect(mockSecSetItem).toHaveBeenCalledWith('pulse_refresh_token', 'native-rotated-rf');
    expect(localStorage.getItem('pulse_refresh_token')).toBeNull();
  });

  it('should fail closed on native SecureStorage errors (never fall back to plaintext Preferences or localStorage) and clear SecureStorage on logout', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    mockSecGetItem.mockRejectedValueOnce(new Error('Keychain locked'));
    mockSecRemoveItem.mockResolvedValue(undefined);
    mockPrefRemove.mockResolvedValue(undefined);
    mockPrefSet.mockClear();

    await expect(authAPI.bootstrapSession()).rejects.toThrow('Secure storage is temporarily unavailable.');
    expect(mockPrefSet).not.toHaveBeenCalled();
    expect(localStorage.getItem('pulse_refresh_token')).toBeNull();

    // Logout on native removes from SecureStorage and legacy Preferences
    mockSecGetItem.mockResolvedValueOnce('active-sec-rf');
    vi.spyOn(axios, 'post').mockResolvedValueOnce({ data: { success: true } });
    await authAPI.logout();

    expect(mockSecRemoveItem).toHaveBeenCalledWith('pulse_refresh_token');
    expect(mockPrefRemove).toHaveBeenCalledWith({ key: 'pulse_refresh_token' });
    expect(mockPrefRemove).toHaveBeenCalledWith({ key: 'pulse_chat_cache' });
  });
});
