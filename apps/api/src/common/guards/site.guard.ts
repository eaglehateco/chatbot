import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AppError } from '@app/shared-types';
import { SECURITY_TOKENS, type AuthenticatedFastifyRequest } from '../auth/tokens';
import { applyStrictCorsHeaders } from './cors';
import { isOriginAllowed, normalizeOrigin } from './origin';
import type { SiteRepository } from './site.repository';

const GENERIC_ORIGIN_DENIED_MSG = 'Nguồn truy cập không được phép.';
const SITE_DISABLED_MSG = 'Dịch vụ tư vấn tạm thời ngừng hoạt động trên trang này.';

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Verifies `X-Site-Key` and exact `Origin` match against `sites.allowed_origins`.
 * Uses identical `403 ORIGIN_NOT_ALLOWED` message for unknown key, missing origin, or wrong origin
 * to prevent site-key enumeration.
 */
@Injectable()
export class SiteGuard implements CanActivate {
  constructor(
    @Inject(SECURITY_TOKENS.SITE_REPO)
    private readonly siteRepo: SiteRepository,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedFastifyRequest>();
    const reply = context.switchToHttp().getResponse<FastifyReply>();
    reply.header('Vary', 'Origin');

    const rawOrigin = firstHeader(req.headers['origin']);
    const normalizedOrigin = normalizeOrigin(rawOrigin);
    if (!normalizedOrigin) {
      throw new AppError('ORIGIN_NOT_ALLOWED', 403, GENERIC_ORIGIN_DENIED_MSG);
    }

    const siteKey = firstHeader(req.headers['x-site-key'])?.trim();
    if (!siteKey) {
      throw new AppError('ORIGIN_NOT_ALLOWED', 403, GENERIC_ORIGIN_DENIED_MSG);
    }

    const site = await this.siteRepo.findBySiteKey(siteKey);
    if (!site) {
      throw new AppError('ORIGIN_NOT_ALLOWED', 403, GENERIC_ORIGIN_DENIED_MSG);
    }

    if (!site.isActive) {
      throw new AppError('SITE_DISABLED', 403, SITE_DISABLED_MSG);
    }

    if (!isOriginAllowed(normalizedOrigin, site.allowedOrigins)) {
      throw new AppError('ORIGIN_NOT_ALLOWED', 403, GENERIC_ORIGIN_DENIED_MSG);
    }

    applyStrictCorsHeaders(reply, normalizedOrigin);
    req.site = site;
    req.verifiedOrigin = normalizedOrigin;
    return true;
  }
}
