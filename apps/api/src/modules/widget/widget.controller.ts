import { Controller, Get, Inject, Optional, Req, UseGuards } from '@nestjs/common';
import { SECURITY_TOKENS, type AuthenticatedFastifyRequest } from '../../common/auth';
import { SiteGuard } from '../../common/guards';

const DEFAULT_CONSENT_VERSION = '2026-12-v1';
const DEFAULT_CONSENT_TEXT =
  'Tôi đồng ý cung cấp thông tin liên hệ để được tư vấn về dự án bất động sản theo chính sách bảo vệ dữ liệu cá nhân.';

const ALLOWED_PUBLIC_WIDGET_KEYS = [
  'primary_color',
  'greeting',
  'position',
  'logo_url',
  'title',
  'subtitle',
  'placeholder',
] as const;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function pickPublicWidgetConfig(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of ALLOWED_PUBLIC_WIDGET_KEYS) {
    const val = raw[key];
    if (typeof val === 'string' || typeof val === 'boolean' || typeof val === 'number') {
      out[key] = val;
    }
  }
  return out;
}

@Controller('v1/widget')
export class WidgetController {
  constructor(
    @Optional()
    @Inject(SECURITY_TOKENS.TURNSTILE_SITE_KEY)
    private readonly defaultTurnstileSiteKey?: string | null,
  ) {}

  @Get('config')
  @UseGuards(SiteGuard)
  getConfig(@Req() req: AuthenticatedFastifyRequest) {
    const site = req.site!;
    const rawWidget = site.widgetConfig;

    const consentVersion =
      typeof rawWidget['consent_version'] === 'string' && rawWidget['consent_version'].trim()
        ? rawWidget['consent_version'].trim()
        : DEFAULT_CONSENT_VERSION;

    const rawConsentText =
      typeof rawWidget['consent_text'] === 'string' && rawWidget['consent_text'].trim()
        ? rawWidget['consent_text'].trim()
        : DEFAULT_CONSENT_TEXT;

    const siteTurnstileKey =
      typeof rawWidget['turnstile_site_key'] === 'string' && rawWidget['turnstile_site_key'].trim()
        ? rawWidget['turnstile_site_key'].trim()
        : (this.defaultTurnstileSiteKey ?? null);

    // Strictly return ONLY public widget configuration — never llm_config, handoff_config, or project_ids
    return {
      site_name: site.name,
      widget_config: pickPublicWidgetConfig(rawWidget),
      consent: {
        version: consentVersion,
        text_html_safe: escapeHtml(rawConsentText),
      },
      turnstile_site_key: siteTurnstileKey,
      project_hint_allowed: site.projectIds.length > 0,
    };
  }
}
