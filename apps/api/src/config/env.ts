import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';
import {
  CHAT_DEADLINE_MS,
  DEFAULT_META_GRAPH_BASE_URL,
  DEFAULT_ZALO_BOT_BASE_URL,
  HANDOFF_MAX_PER_CUSTOMER_PER_HOUR,
  HANDOFF_MERGE_WINDOW_MIN,
  HISTORY_TURNS,
  JWT_TTL_SEC,
  MAX_MESSAGE_CHARS,
  MESSENGER_MIN_REMAINING_MIN,
  MESSENGER_WINDOW_HOURS,
  RETRIEVAL_MIN_SIMILARITY,
  RETRIEVAL_TOP_K,
} from '@app/shared-types';
import { parseJwtVerifyKeys } from '../common/auth/jwt.service';
import { findInvalidTrustedProxies } from '../common/rate-limit/ip';

export class ConfigValidationError extends Error {
  constructor(public readonly issues: { field: string; message: string }[]) {
    const summary = issues.map((i) => `- ${i.field}: ${i.message}`).join('\n');
    super(`Invalid environment configuration:\n${summary}`);
    this.name = 'ConfigValidationError';
  }
}

const EncryptionKeysSchema = z
  .string()
  .min(1, 'Required')
  .transform((raw, ctx): Record<string, Buffer> => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Must be valid JSON object' });
      return z.NEVER;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Must be a JSON object mapping version to base64 32-byte key',
      });
      return z.NEVER;
    }
    const entries = Object.entries(parsed as Record<string, unknown>);
    if (entries.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Must contain at least one key version',
      });
      return z.NEVER;
    }
    const result: Record<string, Buffer> = {};
    for (const [ver, val] of entries) {
      if (typeof val !== 'string' || val.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Key version "${ver}" must be a non-empty base64 string`,
        });
        return z.NEVER;
      }
      const buf = Buffer.from(val, 'base64');
      if (buf.length !== 32) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Key version "${ver}" must decode to exactly 32 bytes`,
        });
        return z.NEVER;
      }
      result[ver] = buf;
    }
    return result;
  });

const JwtVerifyKeysSchema = z.string().superRefine((raw, ctx) => {
  if (raw.trim() === '') return;
  try {
    parseJwtVerifyKeys(raw);
  } catch (err) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: err instanceof Error ? err.message : 'Invalid value',
    });
  }
});

const TrustedProxiesSchema = z.string().superRefine((raw, ctx) => {
  const invalid = findInvalidTrustedProxies(raw);
  if (invalid.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Must be a comma-separated list of IPs or IPv4 CIDRs; invalid: ${invalid.join(', ')}`,
    });
  }
});

/** `NAME=` in .env.local means "not set" */
function optionalEnv<T extends z.ZodTypeAny>(schema: T) {
  return z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    schema.optional(),
  );
}

const ApiEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
    HOST: z.string().trim().min(1).default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    DATABASE_URL: z.string().url('Must be a valid PostgreSQL connection URL'),
    DATABASE_URL_WORKER: z.string().url().optional(),
    REDIS_URL: z.string().url('Must be a valid Redis connection URL'),

    JWT_SIGNING_KEY: z.string().min(32, 'Must be at least 32 characters'),
    JWT_KID: z.string().trim().min(1, 'Required'),
    JWT_VERIFY_KEYS: JwtVerifyKeysSchema.optional(),
    TRUSTED_PROXIES: TrustedProxiesSchema.optional(),
    COOKIE_SECURE: z.enum(['true', 'false']).default('true'),
    DATA_ENCRYPTION_KEYS: EncryptionKeysSchema,
    DATA_ENCRYPTION_ACTIVE_VERSION: z.string().trim().min(1, 'Required'),
    // Same rule as createCrypto() in @app/core-utils, so a bad pepper fails at startup
    PHONE_HASH_PEPPER: z
      .string()
      .refine((v) => Buffer.byteLength(v, 'utf8') >= 32, 'Must be at least 32 bytes'),

    GEMINI_API_KEY: z.string().min(1).optional(),
    META_APP_ID: z.string().min(1).optional(),
    META_APP_SECRET: z.string().min(1).optional(),
    META_PAGE_ID: z.string().min(1).optional(),
    META_VERIFY_TOKEN: z.string().min(1).optional(),
    META_GRAPH_VERSION: z.string().min(1).optional(),
    META_GRAPH_BASE_URL: z.string().url().default(DEFAULT_META_GRAPH_BASE_URL),
    ZALO_BOT_TOKEN: optionalEnv(z.string().trim().min(1)),
    ZALO_WEBHOOK_SECRET: optionalEnv(z.string().trim().min(16).max(256)),
    ZALO_BOT_BASE_URL: z.string().url().default(DEFAULT_ZALO_BOT_BASE_URL),
    TURNSTILE_SITE_KEY: z.string().optional(),
    TURNSTILE_SECRET: z.string().min(1).optional(),
    SMTP_URL: z.string().url().optional(),

    CHAT_DEADLINE_MS: z.coerce.number().int().positive().default(CHAT_DEADLINE_MS),
    RETRIEVAL_MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(RETRIEVAL_MIN_SIMILARITY),
    RETRIEVAL_TOP_K: z.coerce.number().int().positive().default(RETRIEVAL_TOP_K),
    MAX_MESSAGE_CHARS: z.coerce.number().int().positive().default(MAX_MESSAGE_CHARS),
    HISTORY_TURNS: z.coerce.number().int().positive().default(HISTORY_TURNS),
    JWT_TTL_SEC: z.coerce.number().int().positive().default(JWT_TTL_SEC),
    HANDOFF_MERGE_WINDOW_MIN: z.coerce.number().int().positive().default(HANDOFF_MERGE_WINDOW_MIN),
    HANDOFF_MAX_PER_CUSTOMER_PER_HOUR: z.coerce
      .number()
      .int()
      .positive()
      .default(HANDOFF_MAX_PER_CUSTOMER_PER_HOUR),
    MESSENGER_WINDOW_HOURS: z.coerce.number().int().positive().default(MESSENGER_WINDOW_HOURS),
    MESSENGER_MIN_REMAINING_MIN: z.coerce
      .number()
      .int()
      .positive()
      .default(MESSENGER_MIN_REMAINING_MIN),
  })
  .superRefine((data, ctx) => {
    if (
      !Object.prototype.hasOwnProperty.call(
        data.DATA_ENCRYPTION_KEYS,
        data.DATA_ENCRYPTION_ACTIVE_VERSION,
      )
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DATA_ENCRYPTION_ACTIVE_VERSION'],
        message: 'Active encryption key version is not present in DATA_ENCRYPTION_KEYS',
      });
    }
    if (
      data.NODE_ENV === 'production' &&
      data.META_GRAPH_BASE_URL !== DEFAULT_META_GRAPH_BASE_URL
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['META_GRAPH_BASE_URL'],
        message: `Must equal ${DEFAULT_META_GRAPH_BASE_URL} in production`,
      });
    }
    if (data.NODE_ENV === 'production' && data.ZALO_BOT_BASE_URL !== DEFAULT_ZALO_BOT_BASE_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ZALO_BOT_BASE_URL'],
        message: `Must equal ${DEFAULT_ZALO_BOT_BASE_URL} in production`,
      });
    }
    if (data.NODE_ENV === 'production' && data.COOKIE_SECURE === 'false') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['COOKIE_SECURE'],
        message: 'Must not be false in production',
      });
    }
    if (data.NODE_ENV === 'production' && !data.TURNSTILE_SECRET?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['TURNSTILE_SECRET'],
        message: 'Required in production (every registration is rejected without it)',
      });
    }
  });

export type ApiConfig = z.infer<typeof ApiEnvSchema>;

/**
 * Loads `.env.local` from workspace root if present without overriding existing process.env vars.
 */
export function loadDotEnvLocal(startDir: string = process.cwd()): void {
  let dir = path.resolve(startDir);
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = path.join(dir, '.env.local');
    if (fs.existsSync(candidate)) {
      dotenv.config({ path: candidate, override: false });
      return;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
}

/**
 * Pure configuration parser for API service (safe to test without touching process.env or files).
 * Never includes secret values in error messages.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = ApiEnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'ENV',
      message: issue.message,
    }));
    throw new ConfigValidationError(issues);
  }
  return parsed.data;
}
