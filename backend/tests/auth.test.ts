import request from 'supertest';
import app from '../src/index';

describe('Auth API', () => {
  it('should enforce per-account+IP OTP rate limiter (5 req / 15m) for repeated requests to the same email', async () => {
    const testIp = '198.51.100.41';
    const targetEmail = `otp-acct-limit-${Date.now()}@example.com`;
    const promises = [];

    for (let i = 0; i < 6; i++) {
      promises.push(
        request(app)
          .post('/api/auth/register/send-otp')
          .set('X-Forwarded-For', testIp)
          .send({ email: targetEmail })
      );
    }

    const responses = await Promise.all(promises);
    const cooldown429 = responses.find(r => r.status === 429 && typeof r.body?.message === 'string');
    const limiter429 = responses.find(r => r.status === 429 && typeof r.body?.error === 'string');

    expect(cooldown429).toBeDefined();
    expect(cooldown429!.body.message).toContain('before requesting a new verification code');
    expect(limiter429).toBeDefined();
    expect(limiter429!.body.error).toContain('Too many verification code requests. Please try again in 15 minutes.');
  }, 30000);

  it('should enforce IP-wide OTP rate limiter (15 req / 15m) across distinct emails from the same IP', async () => {
    const testIp = '198.51.100.42';
    const ts = Date.now();
    const promises = [];

    for (let i = 0; i < 16; i++) {
      promises.push(
        request(app)
          .post('/api/auth/register/send-otp')
          .set('X-Forwarded-For', testIp)
          .send({ email: `otp-ip-limit-${ts}-${i}@example.com` })
      );
    }

    const responses = await Promise.all(promises);
    const tooManyRequests = responses.find(r => r.status === 429);

    expect(tooManyRequests).toBeDefined();
    expect(tooManyRequests!.body.error).toContain('Too many verification code requests from this network. Please try again in 15 minutes.');
  }, 30000);
});
