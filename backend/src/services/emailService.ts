/**
 * Centralized transactional email service (Resend HTTP API).
 *
 * Security & reliability guarantees:
 * - Never logs API keys, OTP values, or full recipient emails in production.
 * - Never falls back to sandbox `@resend.dev` senders in production.
 * - Uses bounded request timeout (10s) and Idempotency-Key header.
 * - Retries at most once (400ms backoff) ONLY on transient 429/5xx/network failures.
 * - Never retries permanent configuration errors (400/401/403/422).
 */

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  idempotencyKey?: string;
  tags?: Array<{ name: string; value: string }>;
}

export type SendEmailResult =
  | { ok: true; messageId: string | null }
  | {
      ok: false;
      status: number;
      errorName: string;
      retryable: boolean;
      reason: 'MISSING_CONFIG' | 'PROVIDER_AUTH' | 'PROVIDER_REJECTED' | 'RATE_LIMITED' | 'PROVIDER_ERROR' | 'TIMEOUT' | 'NETWORK_ERROR';
    };

const RESEND_API_URL = 'https://api.resend.com/emails';
const EMAIL_TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 400;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getConfiguredEmailMetadata() {
  const apiKeyConfigured = Boolean(process.env.RESEND_API_KEY && process.env.RESEND_API_KEY.trim().length > 0);
  const sender = (process.env.SENDER_EMAIL || '').trim();
  const isProd = process.env.NODE_ENV === 'production';
  const usesSandboxSender = sender.toLowerCase().includes('@resend.dev');

  return {
    provider: 'resend',
    apiKeyConfigured,
    senderConfigured: Boolean(sender),
    senderDomain: sender.includes('@') ? sender.split('@').pop()?.replace(/>/g, '').trim() || null : null,
    usesSandboxSender,
    otpHmacConfigured: Boolean(process.env.OTP_HMAC_SECRET && process.env.OTP_HMAC_SECRET.trim().length > 0),
    readyForProduction: apiKeyConfigured && Boolean(sender) && (!isProd || !usesSandboxSender),
  };
}

export async function sendTransactionalEmail(input: SendEmailInput): Promise<SendEmailResult> {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const configuredSender = (process.env.SENDER_EMAIL || '').trim();
  const isProd = process.env.NODE_ENV === 'production';

  if (!apiKey) {
    return {
      ok: false,
      status: 503,
      errorName: 'MISSING_RESEND_API_KEY',
      retryable: false,
      reason: 'MISSING_CONFIG',
    };
  }

  if (!configuredSender && isProd) {
    return {
      ok: false,
      status: 503,
      errorName: 'MISSING_SENDER_EMAIL',
      retryable: false,
      reason: 'MISSING_CONFIG',
    };
  }

  const from = configuredSender || 'Pulse Healthcare <onboarding@resend.dev>';
  const payload = {
    from,
    to: input.to,
    subject: input.subject,
    html: input.html,
    ...(input.tags && input.tags.length > 0 ? { tags: input.tags } : {}),
  };

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    ...(input.idempotencyKey ? { 'Idempotency-Key': input.idempotencyKey } : {}),
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetch(RESEND_API_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
      });

      let body: any = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }

      if (response.ok) {
        if (body && body.error) {
          return {
            ok: false,
            status: 502,
            errorName: String(body.error?.name || body.error?.code || 'RESEND_BODY_ERROR'),
            retryable: false,
            reason: 'PROVIDER_ERROR',
          };
        }
        return {
          ok: true,
          messageId: typeof body?.id === 'string' ? body.id : null,
        };
      }

      const status = response.status;
      const errorName = String(body?.name || body?.code || `HTTP_${status}`);

      // Permanent auth / config / validation errors — never retry
      if (status === 401 || status === 403) {
        return { ok: false, status, errorName, retryable: false, reason: 'PROVIDER_AUTH' };
      }
      if (status >= 400 && status < 500 && status !== 429) {
        return { ok: false, status, errorName, retryable: false, reason: 'PROVIDER_REJECTED' };
      }

      const isRateLimit = status === 429;
      if (attempt === 0) {
        await sleep(RETRY_DELAY_MS);
        continue;
      }

      return {
        ok: false,
        status,
        errorName,
        retryable: true,
        reason: isRateLimit ? 'RATE_LIMITED' : 'PROVIDER_ERROR',
      };
    } catch (err: any) {
      const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      if (attempt === 0) {
        await sleep(RETRY_DELAY_MS);
        continue;
      }
      return {
        ok: false,
        status: isTimeout ? 504 : 502,
        errorName: String(err?.name || 'FETCH_ERROR'),
        retryable: true,
        reason: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
      };
    }
  }

  return {
    ok: false,
    status: 502,
    errorName: 'UNKNOWN_EMAIL_FAILURE',
    retryable: false,
    reason: 'PROVIDER_ERROR',
  };
}
