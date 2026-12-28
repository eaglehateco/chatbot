import { z } from 'zod';

export class LlmConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmConfigError';
  }
}

export const PLACEHOLDER_MODEL = '__SET_ME__';

const ModelNameSchema = z
  .string()
  .trim()
  .min(1, 'Tên model không được để trống')
  .refine((v) => v !== PLACEHOLDER_MODEL, {
    message: 'Chưa cấu hình model (giá trị vẫn là __SET_ME__)',
  });

export const LlmProviderTargetSchema = z
  .object({
    provider: z.string().trim().min(1, 'Tên provider không được để trống'),
    model: ModelNameSchema,
  })
  .strict();

export type LlmProviderTarget = z.infer<typeof LlmProviderTargetSchema>;

export const EmbeddingConfigSchema = z
  .object({
    provider: z.string().trim().min(1).default('gemini'),
    model: ModelNameSchema,
    dimensions: z.number().int().positive().default(768),
  })
  .strict();

export type EmbeddingConfig = z.infer<typeof EmbeddingConfigSchema>;

export const LlmConfigSchema = z
  .object({
    primary: LlmProviderTargetSchema,
    fallback: LlmProviderTargetSchema.nullable().optional(),
    temperature: z.number().min(0).max(2).default(0.2),
    max_output_tokens: z.number().int().min(1).max(8_192).default(700),
    per_call_timeout_ms: z.number().int().min(500).max(18_000).default(10_000),
    embedding: EmbeddingConfigSchema.optional(),
  })
  .strict();

export type SiteLlmConfig = z.infer<typeof LlmConfigSchema>;

/**
 * Kiểm tra `sites.llm_config` bằng zod; ném LlmConfigError rõ ràng nếu chưa cấu hình model.
 */
export function parseSiteLlmConfig(raw: unknown, siteLabel = 'unknown'): SiteLlmConfig {
  const parsed = LlmConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'llm_config'}: ${i.message}`)
      .join('; ');
    throw new LlmConfigError(`Chưa cấu hình model/LLM hợp lệ cho site ${siteLabel}: ${details}`);
  }
  return parsed.data;
}
