import { z } from 'zod';
import { constantTimeEqual, sha256Hex } from '@app/core-utils';
import { ZALO_CHAT_PRIVATE, ZALO_EVENT_TEXT } from './zalo-protocol';

/** Checks the `X-Bot-Api-Secret-Token` header against the secret registered with setWebhook. */
export function verifyZaloSecretToken(
  headerValue: string | string[] | undefined,
  secret: string,
): boolean {
  if (typeof headerValue !== 'string' || headerValue === '' || secret === '') return false;
  // Hashing first gives equal lengths, so the comparison does not reveal the secret's length
  return constantTimeEqual(sha256Hex(headerValue), sha256Hex(secret));
}

export interface ZaloInboundEvent {
  eventId: string;
  eventName: string;
  chatId: string;
  /** null for stickers, photos, voice messages... */
  text: string | null;
}

const EventSchema = z.object({
  event_name: z.string().min(1).max(100),
  message: z.object({
    message_id: z.string().min(1).max(200),
    from: z.object({ id: z.string().min(1), is_bot: z.boolean().default(false) }),
    chat: z.object({ id: z.string().min(1).max(200), chat_type: z.string() }),
    text: z.string().optional(),
  }),
});

/**
 * Returns null for anything that is not a message from a person in a private chat: bot messages,
 * group chats (customer phone numbers must not land in a group), and the test request that Zalo
 * sends on setWebhook.
 */
export function parseZaloEvent(body: unknown): ZaloInboundEvent | null {
  const parsed = EventSchema.safeParse(body);
  if (!parsed.success) return null;
  const { event_name: eventName, message } = parsed.data;
  if (message.from.is_bot || message.chat.chat_type !== ZALO_CHAT_PRIVATE) return null;
  return {
    eventId: message.message_id,
    eventName,
    chatId: message.chat.id,
    text: eventName === ZALO_EVENT_TEXT ? (message.text ?? null) : null,
  };
}
