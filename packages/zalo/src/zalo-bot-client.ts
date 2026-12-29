import { z } from 'zod';
import { DEFAULT_ZALO_BOT_BASE_URL, ZaloBotError, type ZaloBotClient } from '@app/shared-types';
import { mapZaloError, ZALO_MAX_TEXT_CHARS } from './zalo-protocol';

const DEFAULT_TIMEOUT_MS = 8_000;

const ResponseSchema = z.object({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error_code: z.coerce.number().optional(),
});
const SendResultSchema = z.object({ message_id: z.string().min(1) });
const MeResultSchema = z.object({ id: z.string(), account_name: z.string() });
const WebhookResultSchema = z.object({
  verification: z
    .object({
      ok: z.boolean(),
      outcome: z.string().default(''),
      hint: z.string().default(''),
    })
    .optional(),
});

export interface HttpZaloBotClientOptions {
  botToken: string;
  baseUrl?: string | undefined;
  timeoutMs?: number | undefined;
  fetchFn?: typeof fetch | undefined;
}

/**
 * Zalo Bot API client. The token is part of the URL path, so no error raised here ever contains the
 * URL or the underlying network error.
 */
export class HttpZaloBotClient implements ZaloBotClient {
  private readonly botToken: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(options: HttpZaloBotClientOptions) {
    this.botToken = options.botToken;
    this.baseUrl = (options.baseUrl ?? DEFAULT_ZALO_BOT_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async sendText(
    chatId: string,
    text: string,
    signal?: AbortSignal,
  ): Promise<{ messageId: string }> {
    if (text.length === 0 || text.length > ZALO_MAX_TEXT_CHARS) {
      throw new ZaloBotError(
        'INVALID',
        false,
        `Zalo message must be 1-${ZALO_MAX_TEXT_CHARS} chars`,
      );
    }
    const result = await this.call('sendMessage', { chat_id: chatId, text }, signal);
    // The message is already sent here: an unexpected body must not trigger a second send
    const parsed = SendResultSchema.safeParse(result);
    return { messageId: parsed.success ? parsed.data.message_id : '' };
  }

  async getMe(signal?: AbortSignal): Promise<{ id: string; accountName: string }> {
    const parsed = MeResultSchema.safeParse(await this.call('getMe', {}, signal));
    if (!parsed.success) {
      throw new ZaloBotError('UPSTREAM', true, 'Zalo getMe returned an unexpected body');
    }
    return { id: parsed.data.id, accountName: parsed.data.account_name };
  }

  async setWebhook(
    url: string,
    secretToken: string,
    signal?: AbortSignal,
  ): Promise<{ verified: boolean; outcome: string; hint: string }> {
    const result = await this.call('setWebhook', { url, secret_token: secretToken }, signal);
    const parsed = WebhookResultSchema.safeParse(result);
    const verification = parsed.success ? parsed.data.verification : undefined;
    return {
      verified: verification?.ok ?? false,
      outcome: verification?.outcome ?? '',
      hint: verification?.hint ?? '',
    };
  }

  private async call(
    method: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    let status: number;
    let raw: unknown;
    try {
      const res = await this.fetchFn(`${this.baseUrl}/bot${this.botToken}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      status = res.status;
      raw = await res.json().catch(() => null);
    } catch {
      throw new ZaloBotError('UPSTREAM', true, `Zalo ${method} failed: network error or timeout`);
    }

    const parsed = ResponseSchema.safeParse(raw);
    if (parsed.success && parsed.data.ok) return parsed.data.result;

    const errorCode =
      (parsed.success ? parsed.data.error_code : undefined) ?? (status === 200 ? 500 : status);
    const mapped = mapZaloError(errorCode);
    throw new ZaloBotError(
      mapped.code,
      mapped.retryable,
      `Zalo ${method} failed with code ${errorCode}`,
    );
  }
}
