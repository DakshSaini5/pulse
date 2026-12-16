import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockSecureStorage, mockPreferences, mockAxiosPost, mockApiPost, mockApiGet } = vi.hoisted(() => ({
  mockSecureStorage: {
    setKeyPrefix: vi.fn().mockResolvedValue(undefined),
    setSynchronize: vi.fn().mockResolvedValue(undefined),
    setDefaultKeychainAccess: vi.fn().mockResolvedValue(undefined),
    getItem: vi.fn(),
    setItem: vi.fn().mockResolvedValue(undefined),
    removeItem: vi.fn().mockResolvedValue(undefined),
  },
  mockPreferences: {
    get: vi.fn().mockResolvedValue({ value: null }),
    set: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  },
  mockAxiosPost: vi.fn(),
  mockApiPost: vi.fn(),
  mockApiGet: vi.fn(),
}));

let mockIsNative = true;
let mockPlatform = 'android';

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => mockIsNative,
    getPlatform: () => mockPlatform,
  },
}));

vi.mock('@aparajita/capacitor-secure-storage', () => ({
  SecureStorage: mockSecureStorage,
  KeychainAccess: { afterFirstUnlockThisDeviceOnly: 'afterFirstUnlockThisDeviceOnly' },
}));

vi.mock('@capacitor/preferences', () => ({
  Preferences: mockPreferences,
}));

vi.mock('axios', async () => {
  return {
    default: {
      create: () => ({
        defaults: { baseURL: 'https://api.pulse.test', headers: { common: {} } },
        interceptors: {
          request: { use: vi.fn() },
          response: { use: vi.fn() },
        },
        post: mockApiPost,
        get: mockApiGet,
      }),
      post: (...args: any[]) => mockAxiosPost(...args),
    },
  };
});

import { authAPI, getAccessToken, setAccessToken, clearAllSensitiveStorage } from './api';

describe('Batch 3 Native Session Persistence & Single-Flight Refresh', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    mockIsNative = true;
    mockPlatform = 'android';
    setAccessToken(null);
    await clearAllSensitiveStorage();
  });

  it('persists refresh token in SecureStorage on Google login and email login', async () => {
    mockApiPost.mockResolvedValueOnce({
      data: {
        token: 'access-google-1',
        refreshToken: 'rf-google-1',
        user: { id: 'u1', name: 'Chetan', email: 'c@pulse.in', role: 'USER' },
      },
    });

    await authAPI.googleAuth('google-id-token');
    expect(mockSecureStorage.setItem).toHaveBeenCalledWith('pulse_refresh_token', 'rf-google-1');
    expect(getAccessToken()).toBe('access-google-1');

    mockApiPost.mockResolvedValueOnce({
      data: {
        token: 'access-email-1',
        refreshToken: 'rf-email-1',
        user: { id: 'u1', name: 'Chetan', email: 'c@pulse.in', role: 'USER' },
      },
    });

    await authAPI.login('c@pulse.in', 'Password123!');
    expect(mockSecureStorage.setItem).toHaveBeenCalledWith('pulse_refresh_token', 'rf-email-1');
    expect(getAccessToken()).toBe('access-email-1');
  });

  it('deduplicates concurrent bootstrapSession calls through single-flight refresh and rotates token', async () => {
    mockSecureStorage.getItem.mockResolvedValue('rf-stored-1');
    mockAxiosPost.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                data: {
                  token: 'access-rotated-2',
                  refreshToken: 'rf-rotated-2',
                  user: { id: 'u1', name: 'Chetan', email: 'c@pulse.in', role: 'USER' },
                },
              }),
            20
          )
        )
    );

    const [u1, u2] = await Promise.all([authAPI.bootstrapSession(), authAPI.bootstrapSession()]);
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
    expect(mockSecureStorage.setItem).toHaveBeenCalledWith('pulse_refresh_token', 'rf-rotated-2');
    expect(u1?.id).toBe('u1');
    expect(u2?.id).toBe('u1');
  });

  it('preserves stored native refresh token on transient 5xx/network errors during bootstrap', async () => {
    mockSecureStorage.getItem.mockResolvedValue('rf-stored-1');
    mockSecureStorage.removeItem.mockClear();
    mockAxiosPost.mockRejectedValueOnce({ response: { status: 503 } });

    await expect(authAPI.bootstrapSession()).rejects.toBeTruthy();
    expect(mockSecureStorage.removeItem).not.toHaveBeenCalled();
  });

  it('clears stored native refresh token on definitive 401 rejection during bootstrap', async () => {
    mockSecureStorage.getItem.mockResolvedValue('rf-revoked');
    mockSecureStorage.removeItem.mockClear();
    mockAxiosPost.mockRejectedValueOnce({ response: { status: 401 } });

    const user = await authAPI.bootstrapSession();
    expect(user).toBeNull();
    expect(mockSecureStorage.removeItem).toHaveBeenCalledWith('pulse_refresh_token');
  });

  it('prevents stale bootstrap response from restoring session after explicit logout', async () => {
    mockSecureStorage.getItem.mockResolvedValue('rf-stored-1');
    mockAxiosPost.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                data: {
                  token: 'stale-access-token',
                  refreshToken: 'stale-rf-token',
                  user: { id: 'u1', name: 'Chetan', email: 'c@pulse.in', role: 'USER' },
                },
              }),
            30
          )
        )
    );

    const bootstrapPromise = authAPI.bootstrapSession();
    await authAPI.logout();
    const result = await bootstrapPromise;

    expect(result).toBeNull();
    expect(getAccessToken()).toBeNull();
  });
});
