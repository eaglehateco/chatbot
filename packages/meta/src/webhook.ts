import crypto from 'node:crypto';
import { z } from 'zod';
import { constantTimeEqual, sha256Hex } from '@app/core-utils';
import { META_SIGNATURE_PREFIX } from './meta-protocol';

/** Must receive the exact bytes sent by Meta; re-serialised JSON breaks on Vietnamese and emoji. */
export function verifyMetaSignature(
  rawBody: Buffer,
  headerValue: string | string[] | undefined,
  appSecret: string,
): boolean {
  if (typeof headerValue !== 'string' || appSecret === '') return false;
  if (!headerValue.startsWith(META_SIGNATURE_PREFIX)) return false;
  const expected = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  return constantTimeEqual(headerValue.slice(META_SIGNATURE_PREFIX.length), expected);
}

/** Returns the challenge to echo back, or null when the handshake must be refused. */
export function handleVerifyChallenge(
  query: Record<string, unknown>,
  verifyToken: string,
): string | null {
  const token = query['hub.verify_token'];
  const challenge = query['hub.challenge'];
  if (query['hub.mode'] !== 'subscribe' || verifyToken === '') return null;
  if (typeof token !== 'string' || typeof challenge !== 'string') return null;
  // Meta sends an integer; refusing anything else keeps this from echoing arbitrary markup
  if (!/^[\w-]{1,200}$/.test(challenge)) return null;
  return constantTimeEqual(sha256Hex(token), sha256Hex(verifyToken)) ? challenge : null;
}

export interface MetaInboundEvent {
  eventId: string;
  eventName: 'message' | 'postback';
  psid: string;
  /** Message text, or the postback payload when a button was pressed. null for attachments */
  text: string | null;
}

const MessagingSchema = z.object({
  sender: z.object({ id: z.string().min(1).max(200) }),
  timestamp: z.number().optional(),
  message: z
    .object({
      mid: z.string().min(1).max(500),
      text: z.string().optional(),
      is_echo: z.boolean().optional(),
    })
    .optional(),
  postback: z
    .object({ mid: z.string().optional(), payload: z.string().max(1_000).optional() })
    .optional(),
});
const WebhookSchema = z.object({
  object: z.literal('page'),
  entry: z.array(z.object({ messaging: z.array(z.unknown()).default([]) })),
});

/** Keeps messages and button presses from people; drops echoes, delivery and read receipts. */
export function parseMetaEvents(body: unknown): MetaInboundEvent[] {
  const parsed = WebhookSchema.safeParse(body);
  if (!parsed.success) return [];
  const events: MetaInboundEvent[] = [];
  for (const raw of parsed.data.entry.flatMap((entry) => entry.messaging)) {
    const item = MessagingSchema.safeParse(raw);
    if (!item.success) continue;
    const { sender, timestamp, message, postback } = item.data;
    if (message && !message.is_echo) {
      events.push({
        eventId: message.mid,
        eventName: 'message',
        psid: sender.id,
        text: message.text ?? null,
      });
    } else if (postback) {
      events.push({
        eventId:
          postback.mid ??
          `pb:${sha256Hex(`${sender.id}|${timestamp ?? ''}|${postback.payload ?? ''}`)}`,
        eventName: 'postback',
        psid: sender.id,
        text: postback.payload ?? null,
      });
    }
  }
  return events;
}
