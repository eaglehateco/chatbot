import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';
import {
  DEFAULT_META_GRAPH_BASE_URL,
  DEFAULT_ZALO_BOT_BASE_URL,
  MESSENGER_MIN_REMAINING_MIN,
  MESSENGER_WINDOW_HOURS,
} from '@app/shared-types';

export class WorkerConfigValidationError extends Error {
  constructor(public readonly issues: { field: string; message: string }[]) {
    const summary = issues.map((i) => `- ${i.field}: ${i.message}`).join('\n');
    super(`Invalid worker environment configuration:\n${summary}`);
    this.name = 'WorkerConfigValidationError';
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

/** `NAME=` in .env.local means "not set" */
function optionalEnv<T extends z.ZodTypeAny>(schema: T) {
  return z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    schema.optional(),
  );
}

const WorkerEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
    WORKER_HEALTH_HOST: z.string().trim().min(1).default('127.0.0.1'),
    WORKER_HEALTH_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    WORKER_HEARTBEAT_MS: z.coerce.number().int().min(1000).default(30_000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    DATABASE_URL_WORKER: z.string().url('Must be a valid PostgreSQL connection URL'),
    REDIS_URL: z.string().url('Must be a valid Redis connection URL'),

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
    META_GRAPH_VERSION: z.string().min(1).optional(),
    META_GRAPH_BASE_URL: z.string().url().default(DEFAULT_META_GRAPH_BASE_URL),
    ZALO_BOT_TOKEN: optionalEnv(z.string().trim().min(1)),
    ZALO_WEBHOOK_SECRET: optionalEnv(z.string().trim().min(16).max(256)),
    ZALO_BOT_BASE_URL: z.string().url().default(DEFAULT_ZALO_BOT_BASE_URL),
    /** Messenger channel in `webhook` mode: the outside system that relays tickets */
    MESSENGER_FORWARD_WEBHOOK_URL: optionalEnv(z.string().trim().url()),
    MESSENGER_FORWARD_WEBHOOK_SECRET: optionalEnv(z.string().trim().min(16)),
    SMTP_URL: z.string().url().optional(),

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
    const forwardUrl = data.MESSENGER_FORWARD_WEBHOOK_URL;
    if (forwardUrl && !data.MESSENGER_FORWARD_WEBHOOK_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['MESSENGER_FORWARD_WEBHOOK_SECRET'],
        message: 'Required when MESSENGER_FORWARD_WEBHOOK_URL is set (it signs customer data)',
      });
    }
    if (data.NODE_ENV === 'production' && forwardUrl && !forwardUrl.startsWith('https://')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['MESSENGER_FORWARD_WEBHOOK_URL'],
        message: 'Must use https in production',
      });
    }
  });

export type WorkerConfig = z.infer<typeof WorkerEnvSchema>;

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
 * Pure configuration parser for Worker service (never includes secret values in error messages).
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const parsed = WorkerEnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'ENV',
      message: issue.message,
    }));
    throw new WorkerConfigValidationError(issues);
  }
  return parsed.data;
}
