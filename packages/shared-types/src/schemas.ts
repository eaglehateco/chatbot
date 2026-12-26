import { z } from 'zod';
import { MAX_MESSAGE_CHARS } from './constants';

const VN_PHONE_REGEX = /^(?:0|\+?84)(?:3|5|7|8|9)\d{8}$/;

export const ErrorCodeSchema = z.enum([
  'VALIDATION_ERROR',
  'TOKEN_EXPIRED',
  'TOKEN_INVALID',
  'ORIGIN_NOT_ALLOWED',
  'SITE_DISABLED',
  'DUPLICATE_MESSAGE',
  'MESSAGE_TOO_LONG',
  'RATE_LIMITED',
  'AI_UNAVAILABLE',
  'FORBIDDEN',
  'NOT_FOUND',
  'NOT_IMPLEMENTED',
  'INTERNAL',
]);

export const ErrorResponseSchema = z
  .object({
    error: z
      .object({
        code: ErrorCodeSchema,
        message: z.string().min(1),
        trace_id: z.string().min(1),
      })
      .strict(),
  })
  .strict();

export const IntentSchema = z.enum([
  'project_question',
  'unit_search',
  'price_policy',
  'comparison',
  'book_visit',
  'human_request',
  'chitchat',
  'out_of_scope',
]);

export const HandoffReasonSchema = z.enum([
  'no_data',
  'low_score',
  'timeout',
  'llm_error',
  'customer_request',
  'sales_ready',
]);

export const TicketStatusSchema = z.enum([
  'pending',
  'notifying',
  'sent',
  'acknowledged',
  'escalated',
  'resolved',
  'failed',
]);

export const OutboxEventTypeSchema = z.enum([
  'chunk.rebuild',
  'embed.chunk',
  'handoff.notify',
  'handoff.escalate',
  'session.summarize',
]);

/** Matches Appendix B of 04_Prompt_giao_viec_cho_AI_lap_trinh.md */
export const ProfileUpdatesSchema = z
  .object({
    budget_min: z.number().finite().nonnegative().optional(),
    budget_max: z.number().finite().nonnegative().optional(),
    bedrooms: z.number().int().min(0).max(10).optional(),
    purpose: z.enum(['o', 'dau_tu', 'khac']).optional(),
    timeline: z.string().min(1).max(200).optional(),
    preferred_area: z.string().min(1).max(200).optional(),
    preferred_direction: z.string().min(1).max(100).optional(),
  })
  .strict();

/** Matches Appendix B JSON Schema (additionalProperties: false, answer <= 1200, suggested_next_question <= 200) */
export const LlmOutputSchema = z
  .object({
    intent: IntentSchema,
    answerable: z.boolean(),
    answer: z.string().max(1200),
    source_ids: z.array(z.string()),
    profile_updates: ProfileUpdatesSchema.optional(),
    suggested_next_question: z.string().max(200).optional(),
    needs_human: z.boolean(),
  })
  .strict();

const OptionalPhoneSchema = z
  .string()
  .trim()
  .transform((v) => (v === '' ? null : v))
  .nullable()
  .optional()
  .refine(
    (val) => {
      if (val === null || val === undefined) return true;
      // Same accepted forms as normalizePhoneVN in @app/core-utils, including "(+84)912345678"
      const compact = val.replace(/^\((\+?84)\)/, '$1').replace(/[\s.-]/g, '');
      return VN_PHONE_REGEX.test(compact);
    },
    { message: 'Số điện thoại Việt Nam không hợp lệ' },
  );

const OptionalEmailSchema = z
  .string()
  .trim()
  .transform((v) => (v === '' ? null : v))
  .nullable()
  .optional()
  .refine(
    (val) => {
      if (val === null || val === undefined) return true;
      return z.string().email().safeParse(val).success;
    },
    { message: 'Email không hợp lệ' },
  );

// eslint-disable-next-line no-control-regex -- intentionally stripping control characters
const CONTROL_CHARS_REGEX = /[\u0000-\u001F\u007F-\u009F]+/g;

function truncateChars(value: string, max: number): string {
  return Array.from(value).slice(0, max).join('');
}

const FullNameSchema = z
  .string()
  .transform((v) => v.replace(CONTROL_CHARS_REGEX, ' ').replace(/\s+/g, ' ').trim())
  .pipe(z.string().min(2).max(80).regex(/\p{L}/u, 'Họ tên phải có chữ cái'));

const MAX_SOURCE_URL_CHARS = 500;
const UTM_KEYS = ['source', 'medium', 'campaign', 'term', 'content'] as const;
const MAX_UTM_VALUE_CHARS = 100;

/*
 * The three fields below are tracking data set by the host page, not typed by the customer.
 * Unusable values are dropped or cut instead of rejected, so they never cost a registration.
 */
const SourceUrlSchema = z
  .string()
  .optional()
  .transform((v) => {
    const url = v?.replace(CONTROL_CHARS_REGEX, '').trim();
    if (!url || !/^https?:\/\//i.test(url) || !z.string().url().safeParse(url).success) {
      return undefined;
    }
    return truncateChars(url, MAX_SOURCE_URL_CHARS);
  });

const UtmSchema = z
  .record(z.unknown())
  .optional()
  .transform((raw) => {
    if (raw === undefined) return undefined;
    const utm: Partial<Record<(typeof UTM_KEYS)[number], string>> = {};
    for (const key of UTM_KEYS) {
      const value = raw[key];
      if (typeof value !== 'string') continue;
      const clean = value.replace(CONTROL_CHARS_REGEX, ' ').trim();
      if (clean !== '') utm[key] = truncateChars(clean, MAX_UTM_VALUE_CHARS);
    }
    return utm;
  });

/** Project UUID from `data-project`. The API still has to check it belongs to the site. */
const ProjectHintSchema = z
  .string()
  .optional()
  .transform((v) => {
    const parsed = z.string().trim().uuid().safeParse(v);
    return parsed.success ? parsed.data.toLowerCase() : undefined;
  });

/** POST /v1/leads request body (Section 4.2 & 8.2 of 03_design_system.md) */
export const LeadRequestSchema = z
  .object({
    full_name: FullNameSchema,
    phone: OptionalPhoneSchema,
    email: OptionalEmailSchema,
    consent: z.literal(true, {
      errorMap: () => ({ message: 'Cần đồng ý xử lý dữ liệu cá nhân' }),
    }),
    consent_version: z.string().trim().min(1).max(64),
    turnstile_token: z.string().min(1).optional(),
    source_url: SourceUrlSchema,
    utm: UtmSchema,
    project_hint: ProjectHintSchema,
  })
  .strict()
  .superRefine((data, ctx) => {
    const hasPhone = typeof data.phone === 'string' && data.phone.length > 0;
    const hasEmail = typeof data.email === 'string' && data.email.length > 0;
    if (!hasPhone && !hasEmail) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['phone'],
        message: 'Phải cung cấp ít nhất số điện thoại hoặc email',
      });
    }
  });

/** POST /v1/chat/messages request body (Section 8.3 of 03_design_system.md) */
export const ChatMessageRequestSchema = z
  .object({
    session_id: z.string().uuid(),
    client_msg_id: z.string().uuid(),
    message: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
  })
  .strict();

/** SSE event payload schemas (Section 8.3 of 03_design_system.md) */
export const SseMetaEventSchema = z
  .object({
    message_id: z.string().uuid(),
    trace_id: z.string().min(1),
  })
  .strict();

export const SseStatusEventSchema = z
  .object({
    stage: z.string().min(1).max(64),
  })
  .strict();

export const SseDeltaEventSchema = z
  .object({
    text: z.string(),
  })
  .strict();

export const SseFinalEventSchema = z
  .object({
    answerable: z.boolean(),
    handoff: z.boolean(),
    suggested_next_question: z.string().max(200).optional(),
    source_count: z.number().int().nonnegative().optional(),
    ticket_no: z.number().int().positive().optional(),
  })
  .strict();

export const SseEventSchemas = {
  meta: SseMetaEventSchema,
  status: SseStatusEventSchema,
  delta: SseDeltaEventSchema,
  final: SseFinalEventSchema,
} as const;

export const SseEventSchema = z.discriminatedUnion('event', [
  z.object({ event: z.literal('meta'), data: SseMetaEventSchema }).strict(),
  z.object({ event: z.literal('status'), data: SseStatusEventSchema }).strict(),
  z.object({ event: z.literal('delta'), data: SseDeltaEventSchema }).strict(),
  z.object({ event: z.literal('final'), data: SseFinalEventSchema }).strict(),
]);

export type LeadRequest = z.infer<typeof LeadRequestSchema>;
export type ChatMessageRequest = z.infer<typeof ChatMessageRequestSchema>;
export type LlmOutput = z.infer<typeof LlmOutputSchema>;
export type SseMetaEvent = z.infer<typeof SseMetaEventSchema>;
export type SseStatusEvent = z.infer<typeof SseStatusEventSchema>;
export type SseDeltaEvent = z.infer<typeof SseDeltaEventSchema>;
export type SseFinalEvent = z.infer<typeof SseFinalEventSchema>;
export type SseEvent = z.infer<typeof SseEventSchema>;
