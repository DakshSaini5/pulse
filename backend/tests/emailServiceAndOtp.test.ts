import { sendTransactionalEmail, getConfiguredEmailMetadata } from '../src/services/emailService';
import { generateSecureOTP, getOTPHmacSecret } from '../src/utils/accountSecurity';

describe('emailService & OTP security', () => {
  const origEnv = { ...process.env };
  const origFetch = global.fetch;

  beforeEach(() => {
    process.env = { ...origEnv };
    process.env.RESEND_API_KEY = 're_test_key_placeholder';
    process.env.SENDER_EMAIL = 'Pulse Healthcare <security@pulsehealthcare.in>';
    process.env.NODE_ENV = 'test';
  });

  afterEach(() => {
    process.env = { ...origEnv };
    global.fetch = origFetch;
    jest.restoreAllMocks();
  });

  it('generateSecureOTP always returns a 6-digit string preserving leading zeros', () => {
    for (let i = 0; i < 50; i += 1) {
      const otp = generateSecureOTP();
      expect(otp).toMatch(/^\d{6}$/);
    }
  });

  it('getOTPHmacSecret fails closed in production with status 503 when unset', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.OTP_HMAC_SECRET;
    try {
      getOTPHmacSecret();
      throw new Error('Expected getOTPHmacSecret to throw');
    } catch (err: any) {
      expect(err.code).toBe('MISSING_OTP_HMAC_SECRET');
      expect(err.status).toBe(503);
    }
  });

  it('getConfiguredEmailMetadata reports safe metadata without leaking secrets', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.OTP_HMAC_SECRET;
    const meta = getConfiguredEmailMetadata();
    expect(meta.provider).toBe('resend');
    expect(meta.apiKeyConfigured).toBe(true);
    expect(meta.senderConfigured).toBe(true);
    expect(meta.senderDomain).toBe('pulsehealthcare.in');
    expect(meta.usesSandboxSender).toBe(false);
    expect(meta.otpHmacConfigured).toBe(false);
    expect(JSON.stringify(meta)).not.toContain('re_test_key_placeholder');
  });

  it('returns MISSING_CONFIG without calling fetch when RESEND_API_KEY is missing', async () => {
    delete process.env.RESEND_API_KEY;
    const fetchMock = jest.fn();
    global.fetch = fetchMock as any;

    const res = await sendTransactionalEmail({
      to: 'delivered@resend.dev',
      subject: 'Test',
      html: '<p>Hi</p>',
    });
    expect(res).toMatchObject({ ok: false, status: 503, reason: 'MISSING_CONFIG', retryable: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails closed in production when SENDER_EMAIL is missing (never falls back to resend.dev)', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.SENDER_EMAIL;
    const fetchMock = jest.fn();
    global.fetch = fetchMock as any;

    const res = await sendTransactionalEmail({
      to: 'delivered@resend.dev',
      subject: 'Test',
      html: '<p>Hi</p>',
    });
    expect(res).toMatchObject({ ok: false, status: 503, reason: 'MISSING_CONFIG', errorName: 'MISSING_SENDER_EMAIL' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns ok:true with messageId and forwards Idempotency-Key header on 200', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ id: 'msg_abc123' }),
    });
    global.fetch = fetchMock as any;

    const res = await sendTransactionalEmail({
      to: 'delivered@resend.dev',
      subject: 'Code',
      html: '<p>123456</p>',
      idempotencyKey: 'reg-otp-1',
    });
    expect(res).toEqual({ ok: true, messageId: 'msg_abc123' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, opts] = fetchMock.mock.calls[0];
    expect(opts.headers['Idempotency-Key']).toBe('reg-otp-1');
  });

  it('treats HTTP 200 containing body.error as a failure', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ error: { name: 'validation_error' } }),
    }) as any;

    const res = await sendTransactionalEmail({
      to: 'delivered@resend.dev',
      subject: 'Code',
      html: '<p>123456</p>',
    });
    expect(res).toMatchObject({ ok: false, reason: 'PROVIDER_ERROR', errorName: 'validation_error' });
  });

  it('does NOT retry permanent 401, 403, or 422 errors', async () => {
    for (const status of [401, 403, 422]) {
      const fetchMock = jest.fn().mockResolvedValue({
        ok: false,
        status,
        json: async () => ({ name: `err_${status}` }),
      });
      global.fetch = fetchMock as any;

      const res = await sendTransactionalEmail({
        to: 'delivered@resend.dev',
        subject: 'Code',
        html: '<p>123456</p>',
      });
      expect(res.ok).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it('retries once on transient 429 and succeeds on second attempt', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        json: async () => ({ name: 'rate_limit_exceeded' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ id: 'msg_retry_ok' }),
      });
    global.fetch = fetchMock as any;

    const res = await sendTransactionalEmail({
      to: 'delivered@resend.dev',
      subject: 'Code',
      html: '<p>123456</p>',
    });
    expect(res).toEqual({ ok: true, messageId: 'msg_retry_ok' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries once on 500 and returns PROVIDER_ERROR', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ name: 'internal_error' }),
    });
    global.fetch = fetchMock as any;

    const res = await sendTransactionalEmail({
      to: 'delivered@resend.dev',
      subject: 'Code',
      html: '<p>123456</p>',
    });
    expect(res).toMatchObject({ ok: false, status: 500, reason: 'PROVIDER_ERROR', retryable: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries once on timeout and returns TIMEOUT', async () => {
    const timeoutErr = new Error('Timed out');
    timeoutErr.name = 'TimeoutError';
    const fetchMock = jest.fn().mockRejectedValue(timeoutErr);
    global.fetch = fetchMock as any;

    const res = await sendTransactionalEmail({
      to: 'delivered@resend.dev',
      subject: 'Code',
      html: '<p>123456</p>',
    });
    expect(res).toMatchObject({ ok: false, status: 504, reason: 'TIMEOUT', retryable: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
