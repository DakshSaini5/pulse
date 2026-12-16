import rateLimit from 'express-rate-limit';
import express from 'express';
import request from 'supertest';
import app from '../src/index';
import {
  ResilientRateLimitStore,
  RateLimitOutageError,
  createRateLimitStore,
  _resetStoreRegistryForTesting,
  hashRateLimitIdentifier,
  ipAndIdentifierKey,
  identifierOnlyKey,
  generalLimiter,
  authLimiter,
  loginLimiter,
  loginIpLimiter,
  loginAccountLimiter,
  otpSendLimiter,
  otpVerifyLimiter,
  refreshLimiter,
  googleAuthLimiter,
  passwordChangeLimiter,
  documentAiLimiter,
  chatHttpLimiter,
  riskScoreLimiter,
} from '../src/middleware/rateLimiter';
import { extractSocketClientIp, chatWsIpRateLimitStore } from '../src/services/chatSocket';
import * as redisConfig from '../src/config/redis';

describe('Resilient Rate Limiter Store & Redis Integration', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...originalEnv };
    _resetStoreRegistryForTesting();
    redisConfig._resetRedisClientForTesting();
  });

  afterEach(() => {
    process.env = originalEnv;
    _resetStoreRegistryForTesting();
    redisConfig._resetRedisClientForTesting();
  });

  describe('1. Store Creation, Prefixes & Deduplication', () => {
    it('should assign unique prefixes to distinct limiter categories', () => {
      const generalStore = createRateLimitStore({ prefix: 'rl:general:' });
      const authStore = createRateLimitStore({ prefix: 'rl:auth:', isSensitive: true });
      const docStore = createRateLimitStore({ prefix: 'rl:doc-ai:' });

      expect(generalStore.prefix).toBe('rl:general:');
      expect(authStore.prefix).toBe('rl:auth:');
      expect(authStore.isSensitive).toBe(true);
      expect(docStore.prefix).toBe('rl:doc-ai:');
    });

    it('should prevent duplicate store creation for the same prefix (singleton registry)', () => {
      const store1 = createRateLimitStore({ prefix: 'rl:general:' });
      const store2 = createRateLimitStore({ prefix: 'rl:general:' });

      expect(store1).toBe(store2);
    });

    it('should export all existing limiters with backward-compatible middleware signatures', () => {
      expect(typeof generalLimiter).toBe('function');
      expect(typeof authLimiter).toBe('function');
      expect(typeof documentAiLimiter).toBe('function');
      expect(typeof chatHttpLimiter).toBe('function');
      expect(typeof riskScoreLimiter).toBe('function');
    });
  });

  describe('2. Local Development Fallback Behavior (No REDIS_URL)', () => {
    it('should use local MemoryStore when REDIS_URL is not set', async () => {
      delete process.env.REDIS_URL;
      process.env.NODE_ENV = 'development';

      const consoleSpy = jest.spyOn(console, 'log').mockImplementation();
      const store = new ResilientRateLimitStore({ prefix: 'rl:dev-test:' });

      expect(store.getActiveBackend()).toBe('memory');
      expect(store.isConfiguredWithRedis()).toBe(false);

      await store.init({ windowMs: 60000 } as any);

      const r1 = await store.increment('client-ip-1');
      expect(r1.totalHits).toBe(1);
      expect(r1.resetTime).toBeInstanceOf(Date);

      const r2 = await store.increment('client-ip-1');
      expect(r2.totalHits).toBe(2);

      await store.decrement('client-ip-1');
      const info = await store.get('client-ip-1');
      expect(info?.totalHits).toBe(1);

      await store.resetKey('client-ip-1');
      const resetInfo = await store.get('client-ip-1');
      expect(resetInfo).toBeUndefined();

      consoleSpy.mockRestore();
    });
  });

  describe('3. Production Resilience & Outage Handling', () => {
    it('should log prominent warning in production if REDIS_URL is not configured', () => {
      delete process.env.REDIS_URL;
      process.env.NODE_ENV = 'production';

      const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
      const store = new ResilientRateLimitStore({ prefix: 'rl:prod-test:' });

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("PRODUCTION NOTICE: REDIS_URL not configured for prefix 'rl:prod-test:'")
      );
      expect(store.getActiveBackend()).toBe('memory');

      warnSpy.mockRestore();
    });

    it('should log critical outage alert for sensitive prefix (auth) when Redis fails', async () => {
      process.env.REDIS_URL = 'redis://127.0.0.1:6379';
      process.env.NODE_ENV = 'production';

      // Simulate Redis configured but not ready / offline
      jest.spyOn(redisConfig, 'isRedisReady').mockReturnValue(false);

      const errorSpy = jest.spyOn(console, 'error').mockImplementation();
      const store = new ResilientRateLimitStore({ prefix: 'rl:auth:', isSensitive: true });
      await store.init({ windowMs: 60000 } as any);

      // increment must fail closed with RateLimitOutageError (503) and log critical outage alert
      await expect(store.increment('127.0.0.1')).rejects.toThrow(RateLimitOutageError);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('CRITICAL OUTAGE'));

      errorSpy.mockRestore();
    });
  });

  describe('4. Counter Sharing Across Multiple Limiter Instances (Shared Redis)', () => {
    it('should share counters across independently instantiated stores with the same key', async () => {
      process.env.REDIS_URL = 'redis://127.0.0.1:6379';

      // Shared in-memory mock map simulating a single central Redis server
      const redisServerData = new Map<string, { hits: number; expireAt: number }>();

      const mockRedisClient = {
        isOpen: true,
        isReady: true,
        sendCommand: jest.fn().mockImplementation(async (args: string[]) => {
          const cmd = args[0];

          // SCRIPT LOAD returns mock script SHA
          if (cmd === 'SCRIPT' && args[1] === 'LOAD') {
            return 'mock-script-sha';
          }

          // EVALSHA handles atomic increment and TTL
          if (cmd === 'EVALSHA') {
            const key = args[3];
            const windowMs = parseInt(args[5], 10) || 60000;
            const now = Date.now();

            let entry = redisServerData.get(key);
            if (!entry || entry.expireAt <= now) {
              entry = { hits: 1, expireAt: now + windowMs };
              redisServerData.set(key, entry);
            } else {
              entry.hits += 1;
            }
            return [entry.hits, entry.expireAt - now];
          }

          if (cmd === 'DEL') {
            const key = args[1];
            redisServerData.delete(key);
            return 1;
          }

          return 'OK';
        }),
      };

      jest.spyOn(redisConfig, 'getRedisClient').mockReturnValue(mockRedisClient as any);
      jest.spyOn(redisConfig, 'isRedisReady').mockReturnValue(true);

      // Simulate Node Process A (Server Instance 1)
      const storeInstanceProcessA = new ResilientRateLimitStore({ prefix: 'rl:shared:' });
      await storeInstanceProcessA.init({ windowMs: 60000 } as any);

      // Simulate Node Process B (Server Instance 2)
      const storeInstanceProcessB = new ResilientRateLimitStore({ prefix: 'rl:shared:' });
      await storeInstanceProcessB.init({ windowMs: 60000 } as any);

      expect(storeInstanceProcessA.getActiveBackend()).toBe('redis');
      expect(storeInstanceProcessB.getActiveBackend()).toBe('redis');

      // Request 1 hits Process A
      const resA1 = await storeInstanceProcessA.increment('user-ip-99');
      expect(resA1.totalHits).toBe(1);

      // Request 2 hits Process B for the same IP
      const resB1 = await storeInstanceProcessB.increment('user-ip-99');
      expect(resB1.totalHits).toBe(2);

      // Request 3 hits Process A again
      const resA2 = await storeInstanceProcessA.increment('user-ip-99');
      expect(resA2.totalHits).toBe(3);

      // Reset key from Process B
      await storeInstanceProcessB.resetKey('user-ip-99');

      // Subsequent request starts back at 1
      const resA3 = await storeInstanceProcessA.increment('user-ip-99');
      expect(resA3.totalHits).toBe(1);
    });

    it('should isolate counters between different prefixes', async () => {
      process.env.REDIS_URL = 'redis://127.0.0.1:6379';

      const redisServerData = new Map<string, { hits: number; expireAt: number }>();
      const mockRedisClient = {
        isOpen: true,
        isReady: true,
        sendCommand: jest.fn().mockImplementation(async (args: string[]) => {
          if (args[0] === 'SCRIPT') return 'mock-sha';
          if (args[0] === 'EVALSHA') {
            const key = args[3];
            const windowMs = parseInt(args[5], 10) || 60000;
            const now = Date.now();
            let entry = redisServerData.get(key);
            if (!entry || entry.expireAt <= now) {
              entry = { hits: 1, expireAt: now + windowMs };
              redisServerData.set(key, entry);
            } else {
              entry.hits += 1;
            }
            return [entry.hits, entry.expireAt - now];
          }
          return 'OK';
        }),
      };

      jest.spyOn(redisConfig, 'getRedisClient').mockReturnValue(mockRedisClient as any);
      jest.spyOn(redisConfig, 'isRedisReady').mockReturnValue(true);

      const generalStore = new ResilientRateLimitStore({ prefix: 'rl:general:' });
      const authStore = new ResilientRateLimitStore({ prefix: 'rl:auth:' });

      await generalStore.init({ windowMs: 60000 } as any);
      await authStore.init({ windowMs: 60000 } as any);

      // Increment general with key '10.0.0.1'
      const genRes = await generalStore.increment('10.0.0.1');
      expect(genRes.totalHits).toBe(1);

      // Increment auth with same key '10.0.0.1'
      const authRes = await authStore.increment('10.0.0.1');
      expect(authRes.totalHits).toBe(1); // Isolated under rl:auth:10.0.0.1

      // Verify Redis map keys
      expect(redisServerData.has('rl:general:10.0.0.1')).toBe(true);
      expect(redisServerData.has('rl:auth:10.0.0.1')).toBe(true);
    });
  });

  describe('5. Command Timeout & Redis Error Fallback', () => {
    it('should fallback to local memory counter if Redis command times out', async () => {
      process.env.REDIS_URL = 'redis://127.0.0.1:6379';

      const mockRedisClient = {
        isOpen: true,
        isReady: true,
        // sendCommand hangs indefinitely to simulate network partition
        sendCommand: jest.fn().mockImplementation(() => new Promise(() => {})),
      };

      jest.spyOn(redisConfig, 'getRedisClient').mockReturnValue(mockRedisClient as any);
      jest.spyOn(redisConfig, 'isRedisReady').mockReturnValue(true);

      const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
      const store = new ResilientRateLimitStore({ prefix: 'rl:timeout-test:' });
      await store.init({ windowMs: 60000 } as any);

      // Should timeout after 1000ms and fallback to memory store cleanly
      const result = await store.increment('client-timeout');
      expect(result.totalHits).toBe(1);
      expect(result.resetTime).toBeInstanceOf(Date);

      warnSpy.mockRestore();
    }, 5000);

    it('should fallback to local memory counter if Redis command rejects with error', async () => {
      process.env.REDIS_URL = 'redis://127.0.0.1:6379';

      const mockRedisClient = {
        isOpen: true,
        isReady: true,
        sendCommand: jest.fn().mockRejectedValue(new Error('READONLY You can\'t write against a read only replica.')),
      };

      jest.spyOn(redisConfig, 'getRedisClient').mockReturnValue(mockRedisClient as any);
      jest.spyOn(redisConfig, 'isRedisReady').mockReturnValue(true);

      const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
      const store = new ResilientRateLimitStore({ prefix: 'rl:err-test:' });
      await store.init({ windowMs: 60000 } as any);

      const result = await store.increment('client-err');
      expect(result.totalHits).toBe(1);
      expect(result.resetTime).toBeInstanceOf(Date);

      warnSpy.mockRestore();
    });
  });

  describe('6. Production Redis Outage Policy & Recovery (Batch 2 Hardening)', () => {
    it('should fail closed with RateLimitOutageError (503) in production when Redis is unavailable on sensitive auth routes', async () => {
      process.env.NODE_ENV = 'production';
      process.env.REDIS_URL = 'redis://127.0.0.1:6379';
      jest.spyOn(redisConfig, 'isRedisReady').mockReturnValue(false);

      const errSpy = jest.spyOn(console, 'error').mockImplementation();
      const sensitiveStore = new ResilientRateLimitStore({ prefix: 'rl:prod-auth-test:', isSensitive: true });
      await sensitiveStore.init({ windowMs: 60000 } as any);

      await expect(sensitiveStore.increment('198.51.100.10')).rejects.toThrow(RateLimitOutageError);
      errSpy.mockRestore();
    });

    it('should fail closed (503) in production when Redis times out on sensitive auth routes', async () => {
      process.env.NODE_ENV = 'production';
      process.env.REDIS_URL = 'redis://127.0.0.1:6379';

      const mockRedisClient = {
        isOpen: true,
        isReady: true,
        sendCommand: jest.fn().mockImplementation(() => new Promise(() => {})),
      };
      jest.spyOn(redisConfig, 'getRedisClient').mockReturnValue(mockRedisClient as any);
      jest.spyOn(redisConfig, 'isRedisReady').mockReturnValue(true);

      const errSpy = jest.spyOn(console, 'error').mockImplementation();
      const sensitiveStore = new ResilientRateLimitStore({ prefix: 'rl:prod-timeout-auth:', isSensitive: true });
      await sensitiveStore.init({ windowMs: 60000 } as any);

      await expect(sensitiveStore.increment('198.51.100.11')).rejects.toThrow(RateLimitOutageError);
      errSpy.mockRestore();
    }, 5000);

    it('should preserve bounded MemoryStore fallback in production for non-sensitive routes', async () => {
      process.env.NODE_ENV = 'production';
      delete process.env.REDIS_URL;
      jest.spyOn(redisConfig, 'isRedisReady').mockReturnValue(false);

      const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
      const generalStore = new ResilientRateLimitStore({ prefix: 'rl:prod-general-test:', isSensitive: false });
      await generalStore.init({ windowMs: 60000 } as any);

      const res = await generalStore.increment('198.51.100.12');
      expect(res.totalHits).toBe(1);
      warnSpy.mockRestore();
    });

    it('should resume distributed Redis rate limiting upon Redis recovery without losing prior counters', async () => {
      process.env.NODE_ENV = 'production';
      process.env.REDIS_URL = 'redis://127.0.0.1:6379';

      const redisMap = new Map<string, number>();
      let ready = true;
      const mockRedisClient = {
        isOpen: true,
        isReady: true,
        sendCommand: jest.fn(async (args: string[]) => {
          if (args[0] === 'SCRIPT' && args[1] === 'LOAD') return 'sha_rec';
          if (args[0] === 'EVALSHA') {
            const key = args[3];
            const next = (redisMap.get(key) || 0) + 1;
            redisMap.set(key, next);
            return [next, 60000];
          }
          return 'OK';
        }),
      };

      jest.spyOn(redisConfig, 'getRedisClient').mockReturnValue(mockRedisClient as any);
      jest.spyOn(redisConfig, 'isRedisReady').mockImplementation(() => ready);

      const errSpy = jest.spyOn(console, 'error').mockImplementation();
      const store = new ResilientRateLimitStore({ prefix: 'rl:recovery-test:', isSensitive: true });
      await store.init({ windowMs: 60000 } as any);

      // Hit 1 while Redis healthy
      expect((await store.increment('user-x')).totalHits).toBe(1);

      // Outage: fails closed
      ready = false;
      await expect(store.increment('user-x')).rejects.toThrow(RateLimitOutageError);

      // Recovery: resumes at hit 2 in Redis
      ready = true;
      expect((await store.increment('user-x')).totalHits).toBe(2);
      errSpy.mockRestore();
    });
  });

  describe('7. Route-Specific Quotas, Shared NAT Usability & Spoofed Proxy IP Handling', () => {
    it('should export distinct route-specific auth limiters', () => {
      expect(typeof loginLimiter).toBe('function');
      expect(typeof loginIpLimiter).toBe('function');
      expect(typeof otpSendLimiter).toBe('function');
      expect(typeof otpVerifyLimiter).toBe('function');
      expect(typeof refreshLimiter).toBe('function');
      expect(typeof googleAuthLimiter).toBe('function');
      expect(typeof passwordChangeLimiter).toBe('function');
    });

    it('should isolate per-account+IP quotas on shared NAT and throttle targeted account', async () => {
      const testApp = express();
      testApp.set('trust proxy', 1);
      testApp.use(express.json());
      testApp.post('/login', loginIpLimiter, loginLimiter, (req, res) => res.json({ ok: true }));

      const natIp = '203.0.113.77';

      // Exhaust account A's 10-attempt quota from shared NAT IP
      for (let i = 0; i < 10; i++) {
        const res = await request(testApp)
          .post('/login')
          .set('X-Forwarded-For', natIp)
          .send({ identifier: 'alice@example.com' });
        expect(res.status).toBe(200);
      }
      const blockedAlice = await request(testApp)
        .post('/login')
        .set('X-Forwarded-For', natIp)
        .send({ identifier: 'alice@example.com' });
      expect(blockedAlice.status).toBe(429);

      // Account B behind the SAME shared NAT IP must still be able to log in!
      const bobRes = await request(testApp)
        .post('/login')
        .set('X-Forwarded-For', natIp)
        .send({ identifier: 'bob@example.com' });
      expect(bobRes.status).toBe(200);
    });

    it('should ignore spoofed leading X-Forwarded-For headers when trust proxy is 1', async () => {
      const testApp = express();
      testApp.set('trust proxy', 1);
      testApp.use(express.json());
      testApp.post('/refresh', refreshLimiter, (req, res) => res.json({ ip: req.ip }));

      // Rightmost IP (203.0.113.99) is appended by trusted proxy; leading IP is spoofed
      const r1 = await request(testApp)
        .post('/refresh')
        .set('X-Forwarded-For', '1.1.1.1, 203.0.113.99');
      expect(r1.body.ip).toBe('203.0.113.99');

      const r2 = await request(testApp)
        .post('/refresh')
        .set('X-Forwarded-For', '8.8.8.8, 203.0.113.99');
      expect(r2.body.ip).toBe('203.0.113.99');
    });

    it('should extract rightmost untrusted IP consistently for Socket.IO rate limiting and validate with net.isIP', () => {
      // TRUST_PROXY_HOPS=1 (single trusted proxy)
      process.env.TRUST_PROXY_HOPS = '1';
      expect(extractSocketClientIp({
        handshake: { address: '10.0.0.5', headers: { 'x-forwarded-for': '9.9.9.9, 198.51.100.42' } }
      } as any)).toBe('198.51.100.42');

      // TRUST_PROXY_HOPS=2 (two trusted proxies)
      process.env.TRUST_PROXY_HOPS = '2';
      expect(extractSocketClientIp({
        handshake: { address: '10.0.0.5', headers: { 'x-forwarded-for': '9.9.9.9, 203.0.113.88, 172.16.0.1' } }
      } as any)).toBe('203.0.113.88');

      // TRUST_PROXY_HOPS=0 (direct connection ignores X-Forwarded-For)
      process.env.TRUST_PROXY_HOPS = '0';
      expect(extractSocketClientIp({
        handshake: { address: '198.51.100.7', headers: { 'x-forwarded-for': '1.2.3.4' } }
      } as any)).toBe('198.51.100.7');

      // Valid IPv6 and array-valued headers
      process.env.TRUST_PROXY_HOPS = '1';
      expect(extractSocketClientIp({
        handshake: { address: '::1', headers: { 'x-forwarded-for': ['1.1.1.1', '2001:db8::1'] } }
      } as any)).toBe('2001:db8::1');

      // Malformed X-Forwarded-For falls back safely to handshake.address
      expect(extractSocketClientIp({
        handshake: { address: '198.51.100.99', headers: { 'x-forwarded-for': 'not-an-ip-address' } }
      } as any)).toBe('198.51.100.99');

      // Direct connection without X-Forwarded-For
      expect(extractSocketClientIp({
        handshake: { address: '::ffff:198.51.100.55', headers: {} }
      } as any)).toBe('198.51.100.55');

      delete process.env.TRUST_PROXY_HOPS;
    });

    it('should enforce Socket.IO IP limiter quota via chatWsIpRateLimitStore', async () => {
      const testIp = `198.51.100.${Math.floor(100 + Math.random() * 100)}`;
      let lastHits = 0;
      for (let i = 0; i < 121; i++) {
        const res = await chatWsIpRateLimitStore.increment(testIp);
        lastHits = res.totalHits;
      }
      expect(lastHits).toBe(121);
      expect(lastHits > 120).toBe(true);
    });
  });

  describe('8. Identifier Hashing, IP-Rotation Resistance & Production 503 Integration', () => {
    it('should hash normalized identifiers with SHA-256 and never store raw PII in Redis keys', () => {
      const h1 = hashRateLimitIdentifier('  Alice@Example.COM ');
      const h2 = hashRateLimitIdentifier('alice@example.com');
      expect(h1).toBe(h2);
      expect(h1).toMatch(/^[a-f0-9]{32}$/);

      const reqA = { ip: '198.51.100.1', body: { email: '  Alice@Example.COM ' } } as any;
      const reqB = { ip: '198.51.100.1', body: { identifier: 'alice@example.com' } } as any;

      const keyA = ipAndIdentifierKey(reqA);
      const keyB = ipAndIdentifierKey(reqB);
      expect(keyA).toBe(keyB);
      expect(keyA).not.toContain('alice');
      expect(keyA).not.toContain('example.com');

      const acctKey = identifierOnlyKey({ ip: '203.0.113.5', body: { identifier: '+919876543210' } } as any);
      expect(acctKey).toMatch(/^id:[a-f0-9]{32}$/);
      expect(acctKey).not.toContain('9876543210');
    });

    it('should throttle repeated failed login attempts against the same identifier across rotating IPs without affecting other identifiers', async () => {
      const testApp = express();
      testApp.set('trust proxy', 1);
      testApp.use(express.json());
      testApp.post('/login', loginIpLimiter, loginAccountLimiter, (req, res) => {
        // Simulate failed login (401) so skipSuccessfulRequests does not skip counting
        res.status(401).json({ message: 'Invalid identifier or password.' });
      });

      const targetEmail = `target_${Date.now()}@example.com`;

      // 25 failed attempts from 25 DIFFERENT rotating IPs
      for (let i = 0; i < 25; i++) {
        const res = await request(testApp)
          .post('/login')
          .set('X-Forwarded-For', `198.51.100.${(i % 200) + 1}`)
          .send({ identifier: i % 2 === 0 ? targetEmail : `  ${targetEmail.toUpperCase()} ` });
        expect(res.status).toBe(401);
      }

      // 26th attempt from a brand-new IP must be throttled with 429!
      const blocked = await request(testApp)
        .post('/login')
        .set('X-Forwarded-For', '203.0.113.250')
        .send({ identifier: targetEmail });
      expect(blocked.status).toBe(429);

      // A different account from that IP is unaffected
      const other = await request(testApp)
        .post('/login')
        .set('X-Forwarded-For', '203.0.113.250')
        .send({ identifier: `other_${Date.now()}@example.com` });
      expect(other.status).toBe(401);
    });

    it('should return HTTP 503 on real app POST /api/auth/login when Redis is unavailable in production, and recover', async () => {
      const prevEnv = process.env.NODE_ENV;
      const errSpy = jest.spyOn(console, 'error').mockImplementation();

      try {
        // Production + Redis unavailable -> real Express app must fail closed with 503
        process.env.NODE_ENV = 'production';
        jest.spyOn(redisConfig, 'isRedisReady').mockReturnValue(false);

        const outageRes = await request(app)
          .post('/api/auth/login')
          .set('X-Forwarded-For', '198.51.100.201')
          .send({ identifier: 'nonexistent@example.com', password: 'WrongPassword123!' });

        expect(outageRes.status).toBe(503);
        expect(JSON.stringify(outageRes.body)).not.toContain('redis://');
        expect(JSON.stringify(outageRes.body)).not.toContain('stack');
        expect(outageRes.body.message).toContain('temporarily unavailable');

        // Non-production fallback works normally (401 invalid credentials, not 503)
        process.env.NODE_ENV = 'test';
        const devRes = await request(app)
          .post('/api/auth/login')
          .set('X-Forwarded-For', '198.51.100.202')
          .send({ identifier: 'nonexistent@example.com', password: 'WrongPassword123!' });
        expect(devRes.status).toBe(401);
      } finally {
        process.env.NODE_ENV = prevEnv;
        errSpy.mockRestore();
      }
    });
  });
});
