import crypto from 'node:crypto';
import type { Logger } from 'pino';

export interface CaptchaVerifyResult {
  ok: boolean;
  errorCodes?: string[] | undefined;
}

export interface CaptchaVerifier {
  verify(
    token: string | undefined,
    remoteIp?: string,
    signal?: AbortSignal,
  ): Promise<CaptchaVerifyResult>;
}

/**
 * Official Cloudflare Turnstile server-side verification endpoint:
 * https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
 */
export const CLOUDFLARE_TURNSTILE_VERIFY_URL =
  'https://challenges.cloudflare.com/turnstile/v0/siteverify';

const TURNSTILE_TIMEOUT_MS = 3_000;

export interface TurnstileVerifierOptions {
  secretKey: string;
  endpointUrl?: string | undefined;
  timeoutMs?: number | undefined;
  logger?: Logger | undefined;
}

export class TurnstileCaptchaVerifier implements CaptchaVerifier {
  private readonly secretKey: string;
  private readonly endpointUrl: string;
  private readonly timeoutMs: number;
  private readonly logger: Logger | undefined;

  constructor(options: TurnstileVerifierOptions) {
    this.secretKey = options.secretKey;
    this.endpointUrl = options.endpointUrl ?? CLOUDFLARE_TURNSTILE_VERIFY_URL;
    this.timeoutMs = options.timeoutMs ?? TURNSTILE_TIMEOUT_MS;
    this.logger = options.logger;
  }

  async verify(
    token: string | undefined,
    remoteIp?: string,
    signal?: AbortSignal,
  ): Promise<CaptchaVerifyResult> {
    if (!token || token.trim().length === 0) {
      return { ok: false, errorCodes: ['missing-input-response'] };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref();

    const onExternalAbort = (): void => controller.abort();
    signal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      const payload: Record<string, string> = {
        secret: this.secretKey,
        response: token.trim(),
        idempotency_key: crypto.randomUUID(),
      };
      if (remoteIp && remoteIp.trim().length > 0) {
        payload['remoteip'] = remoteIp.trim();
      }

      const res = await fetch(this.endpointUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!res.ok) {
        this.logger?.warn({ status: res.status }, 'Turnstile siteverify returned non-200 status');
        return { ok: false, errorCodes: ['upstream-http-error'] };
      }

      const data = (await res.json()) as {
        success?: unknown;
        'error-codes'?: unknown;
      };
      const errorCodes = Array.isArray(data['error-codes'])
        ? data['error-codes'].filter((c): c is string => typeof c === 'string')
        : undefined;

      return {
        ok: data.success === true,
        errorCodes,
      };
    } catch (err) {
      this.logger?.warn(
        { errName: err instanceof Error ? err.name : 'TurnstileError' },
        'Turnstile siteverify request failed or timed out',
      );
      return { ok: false, errorCodes: ['verification-timeout-or-network'] };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onExternalAbort);
    }
  }
}

export interface FakeCaptchaOptions {
  /** Reject tokens matching these exact strings */
  rejectTokens?: readonly string[] | undefined;
  /** Require non-empty token when true (default true) */
  requireToken?: boolean | undefined;
  /** Force fail all verifications */
  alwaysFail?: boolean | undefined;
}

export class FakeCaptchaVerifier implements CaptchaVerifier {
  private readonly rejectSet: Set<string>;
  private readonly requireToken: boolean;
  private readonly alwaysFail: boolean;

  constructor(options: FakeCaptchaOptions = {}) {
    this.rejectSet = new Set(options.rejectTokens ?? ['invalid', 'fail', 'expired']);
    this.requireToken = options.requireToken ?? true;
    this.alwaysFail = options.alwaysFail ?? false;
  }

  async verify(token: string | undefined): Promise<CaptchaVerifyResult> {
    if (this.alwaysFail) {
      return { ok: false, errorCodes: ['forced-failure'] };
    }
    if (this.requireToken && (!token || token.trim().length === 0)) {
      return { ok: false, errorCodes: ['missing-input-response'] };
    }
    if (token && this.rejectSet.has(token.trim())) {
      return { ok: false, errorCodes: ['invalid-input-response'] };
    }
    return { ok: true, errorCodes: [] };
  }
}
