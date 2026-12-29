import crypto from 'node:crypto';
import { MessengerError } from '@app/shared-types';

const DEFAULT_TIMEOUT_MS = 8_000;

export interface ForwardedTicket {
  ticket_no: number;
  priority: number;
  reason: string;
  project: string | null;
  question: string;
  summary: string | null;
  customer: { name: string; phone: string | null; email: string | null };
  /** Ready-to-send Vietnamese message, the same one staff get in `api` mode */
  text: string;
}

export interface MessengerWebhookForwarderOptions {
  url: string;
  secret: string;
  timeoutMs?: number | undefined;
  fetchFn?: typeof fetch | undefined;
  now?: (() => number) | undefined;
}

/**
 * `webhook` mode of the Messenger channel: hands the ticket to an outside system that relays it to
 * Messenger. The receiver must check `X-Chatbox-Signature` = `sha256=` + HMAC-SHA256(secret,
 * `<X-Chatbox-Timestamp>.<raw body>`), because the body carries the customer's contact details.
 */
export class MessengerWebhookForwarder {
  constructor(private readonly options: MessengerWebhookForwarderOptions) {}

  async forward(ticket: ForwardedTicket, signal?: AbortSignal): Promise<void> {
    const body = JSON.stringify({ event: 'handoff.ticket', ticket });
    const timestamp = String(Math.floor((this.options.now?.() ?? Date.now()) / 1_000));
    const signature = crypto
      .createHmac('sha256', this.options.secret)
      .update(`${timestamp}.${body}`)
      .digest('hex');
    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

    let status: number;
    try {
      const res = await (this.options.fetchFn ?? fetch)(this.options.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-chatbox-timestamp': timestamp,
          'x-chatbox-signature': `sha256=${signature}`,
          // Same value on every retry of a ticket, so the receiver can drop duplicates
          'x-chatbox-delivery': `ticket-${ticket.ticket_no}`,
        },
        body,
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      status = res.status;
      await res.body?.cancel().catch(() => undefined);
    } catch {
      throw new MessengerError('UPSTREAM', true, 'Messenger forward webhook: network error');
    }
    if (status >= 200 && status < 300) return;
    const retryable = status >= 500 || status === 429 || status === 408;
    throw new MessengerError(
      retryable ? 'UPSTREAM' : 'INVALID',
      retryable,
      `Messenger forward webhook answered status ${status}`,
    );
  }
}
