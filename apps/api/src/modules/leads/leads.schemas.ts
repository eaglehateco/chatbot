import { z } from 'zod';
import { AppError, LeadRequestSchema } from '@app/shared-types';
import type { SiteRecord } from '../../common/guards';

const DEFAULT_CONSENT_VERSION = '2026-12-v1';

export interface ParsedLeadInput {
  fullName: string;
  phone: string | null;
  email: string | null;
  consentVersion: string;
  turnstileToken: string | undefined;
  sourceUrl: string | null;
  utm: Record<string, string>;
  projectHint: string | null;
}

export function getAcceptedConsentVersions(site: SiteRecord): string[] {
  const rawWidget = site.widgetConfig;
  const current =
    typeof rawWidget['consent_version'] === 'string' && rawWidget['consent_version'].trim()
      ? rawWidget['consent_version'].trim()
      : DEFAULT_CONSENT_VERSION;

  const versions = new Set<string>([current]);
  const extra = rawWidget['accepted_consent_versions'];
  if (Array.isArray(extra)) {
    // Allow at most 1 previous version in addition to current
    let added = 0;
    for (const item of extra) {
      if (typeof item === 'string' && item.trim() && item.trim() !== current) {
        versions.add(item.trim());
        added += 1;
        if (added >= 1) break;
      }
    }
  }
  return [...versions];
}

/**
 * Parses and validates `POST /v1/leads` body using canonical `LeadRequestSchema` from `@app/shared-types`
 * (which already sanitizes `full_name`, `source_url`, `utm`, and `project_hint`) and verifies
 * `consent_version` against the site's accepted versions.
 */
export function parseLeadRequest(rawBody: unknown, site: SiteRecord): ParsedLeadInput {
  const parsed = LeadRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstMsg = parsed.error.issues[0]?.message ?? 'Thông tin đăng ký chưa hợp lệ.';
    throw new AppError('VALIDATION_ERROR', 400, firstMsg, {
      fields: parsed.error.issues.map((i) => i.path.join('.')),
    });
  }

  const data = parsed.data;
  const acceptedVersions = getAcceptedConsentVersions(site);
  if (!acceptedVersions.includes(data.consent_version)) {
    throw new AppError(
      'VALIDATION_ERROR',
      400,
      'Phiên bản điều khoản đồng ý không hợp lệ, vui lòng tải lại khung chat.',
    );
  }

  const utm: Record<string, string> = {};
  if (data.utm) {
    for (const [k, v] of Object.entries(data.utm)) {
      if (typeof v === 'string' && v.length > 0) {
        utm[k] = v;
      }
    }
  }

  return {
    fullName: data.full_name,
    phone: data.phone ?? null,
    email: data.email ?? null,
    consentVersion: data.consent_version,
    turnstileToken: data.turnstile_token,
    sourceUrl: data.source_url ?? null,
    utm,
    projectHint: data.project_hint ?? null,
  };
}

export const SessionMessagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  before: z.string().trim().min(1).max(64).optional(),
});

export const SessionFeedbackSchema = z
  .object({
    message_id: z.string().uuid('message_id phải là UUID hợp lệ'),
    value: z.enum(['up', 'down']),
    comment: z.string().trim().max(300, 'Ghi chú tối đa 300 ký tự').optional(),
  })
  .strict();

export type SessionFeedbackInput = z.infer<typeof SessionFeedbackSchema>;
