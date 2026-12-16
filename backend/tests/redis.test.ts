import { EventEmitter } from 'events';
import * as redisModule from 'redis';
import {
  initRedis,
  closeRedis,
  getRedisClient,
  getRedisStatus,
  isRedisReady,
  sanitizeRedisUrl,
  _resetRedisClientForTesting,
} from '../src/config/redis';

// Mock EventEmitter-based Redis Client
class MockRedisClient extends EventEmitter {
  isOpen = false;
  isReady = false;
  options: any;

  constructor(options?: any) {
    super();
    this.options = options;
  }

  async connect() {
    this.isOpen = true;
    this.emit('connect');
    this.isReady = true;
    this.emit('ready');
    return this;
  }

  async quit() {
    this.isOpen = false;
    this.isReady = false;
    this.emit('end');
    return 'OK';
  }

  disconnect() {
    this.isOpen = false;
    this.isReady = false;
    this.emit('end');
  }
}

describe('Redis Foundation & Connection Infrastructure', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...originalEnv };
    _resetRedisClientForTesting();
  });

  afterEach(async () => {
    await closeRedis();
    process.env = originalEnv;
    _resetRedisClientForTesting();
  });

  describe('1. Secret Sanitization & URL Handling', () => {
    it('should sanitize credentials from standard redis:// URLs', () => {
      const sanitized = sanitizeRedisUrl('redis://default:mySecretPassword123@redis.pulse-internal.net:6379');
      expect(sanitized).toBe('redis://***:***@redis.pulse-internal.net:6379');
      expect(sanitized).not.toContain('mySecretPassword123');
      expect(sanitized).not.toContain('default');
    });

    it('should sanitize credentials from secure rediss:// TLS URLs', () => {
      const sanitized = sanitizeRedisUrl('rediss://app-user:topSecretAuthToken@upstash.io:6380');
      expect(sanitized).toBe('rediss://***:***@upstash.io:6380');
      expect(sanitized).not.toContain('topSecretAuthToken');
      expect(sanitized).not.toContain('app-user');
    });

    it('should strip secret tokens passed in query string parameters', () => {
      const sanitized = sanitizeRedisUrl('redis://localhost:6379?password=supersecret&token=abc');
      expect(sanitized).toBe('redis://localhost:6379');
      expect(sanitized).not.toContain('supersecret');
      expect(sanitized).not.toContain('password');
    });

    it('should preserve benign URLs without credentials', () => {
      const sanitized = sanitizeRedisUrl('redis://127.0.0.1:6379');
      expect(sanitized).toBe('redis://127.0.0.1:6379');
    });

    it('should handle undefined or malformed URLs gracefully', () => {
      expect(sanitizeRedisUrl(undefined)).toBe('(not configured)');
      expect(sanitizeRedisUrl('')).toBe('(not configured)');
      expect(sanitizeRedisUrl('not-a-valid-url')).toBe('[invalid-url-format]');
    });
  });

  describe('2. Missing Redis Configuration in Optional Development Mode', () => {
    it('should report DISABLED status and return null when REDIS_URL is not set', async () => {
      delete process.env.REDIS_URL;
      process.env.NODE_ENV = 'development';

      const consoleSpy = jest.spyOn(console, 'log').mockImplementation();

      const client = await initRedis();

      expect(client).toBeNull();
      expect(getRedisClient()).toBeNull();
      expect(isRedisReady()).toBe(false);

      const status = getRedisStatus();
      expect(status.status).toBe('DISABLED');
      expect(status.isReady).toBe(false);
      expect(status.isEnabled).toBe(false);
      expect(status.url).toBe('(not configured)');

      consoleSpy.mockRestore();
    });

    it('should log a prominent warning when REDIS_URL is missing in production mode', async () => {
      delete process.env.REDIS_URL;
      process.env.NODE_ENV = 'production';

      const warnSpy = jest.spyOn(console, 'warn').mockImplementation();

      const client = await initRedis();

      expect(client).toBeNull();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('PRODUCTION NOTICE: REDIS_URL is not configured')
      );

      warnSpy.mockRestore();
    });
  });

  describe('3. Successful Redis Connection & Singleton Behavior', () => {
    it('should establish connection and update status to CONNECTED', async () => {
      process.env.REDIS_URL = 'redis://127.0.0.1:6379';

      const mockClient = new MockRedisClient();
      jest.spyOn(redisModule, 'createClient').mockReturnValue(mockClient as any);

      const client = await initRedis();

      expect(client).toBe(mockClient);
      expect(mockClient.isOpen).toBe(true);
      expect(mockClient.isReady).toBe(true);
      expect(isRedisReady()).toBe(true);

      const status = getRedisStatus();
      expect(status.status).toBe('CONNECTED');
      expect(status.isReady).toBe(true);
      expect(status.isEnabled).toBe(true);
      expect(status.url).toBe('redis://127.0.0.1:6379');
    });

    it('should reuse existing client and prevent duplicate instantiations', async () => {
      process.env.REDIS_URL = 'redis://127.0.0.1:6379';

      const mockClient = new MockRedisClient();
      const createClientSpy = jest.spyOn(redisModule, 'createClient').mockReturnValue(mockClient as any);

      // Call sequentially
      const client1 = await initRedis();
      const client2 = await initRedis();

      // Call getRedisClient
      const client3 = getRedisClient();

      expect(client1).toBe(mockClient);
      expect(client2).toBe(mockClient);
      expect(client3).toBe(mockClient);
      expect(createClientSpy).toHaveBeenCalledTimes(1);
    });

    it('should handle concurrent connection attempts without creating multiple clients', async () => {
      process.env.REDIS_URL = 'redis://127.0.0.1:6379';

      const mockClient = new MockRedisClient();
      const createClientSpy = jest.spyOn(redisModule, 'createClient').mockReturnValue(mockClient as any);

      // Concurrent connection requests
      const [c1, c2, c3] = await Promise.all([initRedis(), initRedis(), initRedis()]);

      expect(c1).toBe(mockClient);
      expect(c2).toBe(mockClient);
      expect(c3).toBe(mockClient);
      expect(createClientSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('4. Redis Connection Failure & Reconnection Behavior', () => {
    it('should handle connection rejection gracefully without unhandled errors', async () => {
      process.env.REDIS_URL = 'redis://127.0.0.1:6379';

      const mockClient = new MockRedisClient();
      mockClient.connect = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
      jest.spyOn(redisModule, 'createClient').mockReturnValue(mockClient as any);

      const errorSpy = jest.spyOn(console, 'error').mockImplementation();

      const client = await initRedis();

      expect(client).toBe(mockClient);
      expect(isRedisReady()).toBe(false);
      expect(getRedisStatus().status).toBe('ERROR');
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('[Redis Connection Failed] Unable to establish initial connection'),
        expect.any(String)
      );

      errorSpy.mockRestore();
    });

    it('should update status to RECONNECTING when connection drops', async () => {
      process.env.REDIS_URL = 'redis://127.0.0.1:6379';

      const mockClient = new MockRedisClient();
      jest.spyOn(redisModule, 'createClient').mockReturnValue(mockClient as any);

      await initRedis();
      expect(getRedisStatus().status).toBe('CONNECTED');

      // Simulate connection drop and reconnect event
      mockClient.emit('reconnecting');
      expect(getRedisStatus().status).toBe('RECONNECTING');
      expect(isRedisReady()).toBe(false);

      // Simulate reconnection recovery
      mockClient.isReady = true;
      mockClient.emit('ready');
      expect(getRedisStatus().status).toBe('CONNECTED');
      expect(isRedisReady()).toBe(true);
    });

    it('should configure bounded exponential backoff and cap retry attempts', async () => {
      process.env.REDIS_URL = 'redis://127.0.0.1:6379';
      process.env.REDIS_MAX_RECONNECT_ATTEMPTS = '5';

      let capturedOptions: any = null;
      jest.spyOn(redisModule, 'createClient').mockImplementation((opts: any) => {
        capturedOptions = opts;
        return new MockRedisClient() as any;
      });

      await initRedis();

      expect(capturedOptions).toBeDefined();
      const strategy = capturedOptions.socket.reconnectStrategy;
      expect(typeof strategy).toBe('function');

      // Attempts within boundary return numeric delays
      const delay0 = strategy(0);
      const delay1 = strategy(1);
      expect(typeof delay0).toBe('number');
      expect(typeof delay1).toBe('number');
      expect(delay0).toBeGreaterThanOrEqual(50);
      expect(delay1).toBeGreaterThan(delay0 - 50);

      // Delay capped at 3000ms
      const delayHigh = strategy(4);
      expect(delayHigh).toBeLessThanOrEqual(3000);

      // Attempts at or exceeding maxAttempts return false to halt reconnection
      const haltDecision = strategy(5);
      expect(haltDecision).toBe(false);
    });
  });

  describe('5. Graceful Shutdown Lifecycle', () => {
    it('should cleanly quit active Redis connection and reset status to DISCONNECTED', async () => {
      process.env.REDIS_URL = 'redis://127.0.0.1:6379';

      const mockClient = new MockRedisClient();
      const quitSpy = jest.spyOn(mockClient, 'quit');
      jest.spyOn(redisModule, 'createClient').mockReturnValue(mockClient as any);

      await initRedis();
      expect(mockClient.isOpen).toBe(true);

      await closeRedis();

      expect(quitSpy).toHaveBeenCalledTimes(1);
      expect(mockClient.isOpen).toBe(false);
      expect(getRedisClient()).toBeNull();
      expect(getRedisStatus().status).toBe('DISCONNECTED');
      expect(isRedisReady()).toBe(false);
    });

    it('should force disconnect if quit throws an exception', async () => {
      process.env.REDIS_URL = 'redis://127.0.0.1:6379';

      const mockClient = new MockRedisClient();
      mockClient.isOpen = true;
      jest.spyOn(mockClient, 'quit').mockRejectedValue(new Error('Connection timed out'));
      const disconnectSpy = jest.spyOn(mockClient, 'disconnect');
      jest.spyOn(redisModule, 'createClient').mockReturnValue(mockClient as any);

      await initRedis();
      await closeRedis();

      expect(disconnectSpy).toHaveBeenCalledTimes(1);
      expect(getRedisClient()).toBeNull();
      expect(getRedisStatus().status).toBe('DISCONNECTED');
    });

    it('should handle closeRedis safely when no client was initialized', async () => {
      delete process.env.REDIS_URL;
      await expect(closeRedis()).resolves.not.toThrow();
      expect(getRedisStatus().status).toBe('DISABLED');
    });
  });
});
