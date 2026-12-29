import { z } from 'zod';
import {
  DEFAULT_META_GRAPH_BASE_URL,
  MessengerError,
  type MessengerButton,
  type MessengerClient,
} from '@app/shared-types';
import {
  DEFAULT_META_GRAPH_VERSION,
  mapMetaError,
  META_MAX_BUTTON_TEMPLATE_TEXT_CHARS,
  META_MAX_BUTTON_TITLE_CHARS,
  META_MAX_BUTTONS,
  META_MAX_TEXT_CHARS,
} from './meta-protocol';

const DEFAULT_TIMEOUT_MS = 8_000;

const ErrorSchema = z.object({
  error: z.object({ code: z.number().optional(), error_subcode: z.number().optional() }),
});
const SendResultSchema = z.object({ message_id: z.string().min(1) });
const MeSchema = z.object({ id: z.string(), name: z.string().default('') });

export interface HttpMessengerClientOptions {
  graphVersion?: string | undefined;
  baseUrl?: string | undefined;
  timeoutMs?: number | undefined;
  fetchFn?: typeof fetch | undefined;
}

export class HttpMessengerClient implements MessengerClient {
  private readonly root: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(options: HttpMessengerClientOptions = {}) {
    const base = (options.baseUrl ?? DEFAULT_META_GRAPH_BASE_URL).replace(/\/+$/, '');
    this.root = `${base}/${options.graphVersion ?? DEFAULT_META_GRAPH_VERSION}`;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async sendText(
    pageToken: string,
    psid: string,
    text: string,
    signal?: AbortSignal,
  ): Promise<{ messageId: string }> {
    if (text.length === 0 || text.length > META_MAX_TEXT_CHARS) {
      throw new MessengerError('INVALID', false, `Text must be 1-${META_MAX_TEXT_CHARS} chars`);
    }
    return this.send(pageToken, psid, { text }, signal);
  }

  async sendButtons(
    pageToken: string,
    psid: string,
    text: string,
    buttons: MessengerButton[],
    signal?: AbortSignal,
  ): Promise<{ messageId: string }> {
    if (
      text.length === 0 ||
      text.length > META_MAX_BUTTON_TEMPLATE_TEXT_CHARS ||
      buttons.length === 0 ||
      buttons.length > META_MAX_BUTTONS ||
      buttons.some((b) => b.title.length > META_MAX_BUTTON_TITLE_CHARS)
    ) {
      throw new MessengerError('INVALID', false, 'Button template exceeds Messenger limits');
    }
    const payload = {
      template_type: 'button',
      text,
      buttons: buttons.map((b) => ({ type: 'postback', title: b.title, payload: b.payload })),
    };
    return this.send(pageToken, psid, { attachment: { type: 'template', payload } }, signal);
  }

  async getMe(pageToken: string, signal?: AbortSignal): Promise<{ id: string; name: string }> {
    const parsed = MeSchema.safeParse(
      await this.call('GET', '/me?fields=id,name', pageToken, undefined, signal),
    );
    if (!parsed.success) {
      throw new MessengerError('UPSTREAM', true, 'Meta /me returned an unexpected body');
    }
    return parsed.data;
  }

  private async send(
    pageToken: string,
    psid: string,
    message: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ messageId: string }> {
    const body = { recipient: { id: psid }, messaging_type: 'RESPONSE', message };
    const result = await this.call('POST', '/me/messages', pageToken, body, signal);
    // The message is already sent here: an unexpected body must not trigger a second send
    const parsed = SendResultSchema.safeParse(result);
    return { messageId: parsed.success ? parsed.data.message_id : '' };
  }

  /** The token goes in a header, never in the URL, and errors never carry Meta's raw message. */
  private async call(
    method: 'GET' | 'POST',
    path: string,
    pageToken: string,
    body: Record<string, unknown> | undefined,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    let res: Response;
    let raw: unknown;
    try {
      res = await this.fetchFn(`${this.root}${path}`, {
        method,
        headers: { authorization: `Bearer ${pageToken}`, 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      raw = await res.json().catch(() => null);
    } catch {
      throw new MessengerError('UPSTREAM', true, 'Meta request failed: network error or timeout');
    }

    const parsedError = ErrorSchema.safeParse(raw);
    if (res.ok && !parsedError.success) return raw;

    const error = parsedError.success ? parsedError.data.error : {};
    const mapped = mapMetaError(res.status, error.code, error.error_subcode);
    throw new MessengerError(
      mapped.code,
      mapped.retryable,
      `Meta request failed: status ${res.status}, code ${error.code ?? 'n/a'}, subcode ${error.error_subcode ?? 'n/a'}`,
    );
  }
}
