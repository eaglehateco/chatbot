import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AppError, type Clock, type Db } from '@app/shared-types';
import { applyStrictCorsHeaders } from '../guards/cors';
import { isOriginAllowed, normalizeOrigin } from '../guards/origin';
import type { SiteRecord, SiteRepository } from '../guards/site.repository';
import { JwtService } from './jwt.service';
import { SECURITY_TOKENS, type AuthenticatedFastifyRequest } from './tokens';

const SESSION_MAX_IDLE_MS = 24 * 60 * 60 * 1_000; // 24 hours

interface SessionStatusRow {
  id: string;
  customer_id: string;
  site_id: string;
  status: string;
  last_active_at: Date | string;
  anonymized_at: Date | string | null;
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return match?.[1] ?? null;
}

/**
 * Verifies short-lived session JWT, checks site/Origin consistency, verifies session is still
 * active (not closed / idle <= 24h) and customer is not anonymized, and enforces `:id === sid`
 * to prevent IDOR across sessions.
 */
@Injectable()
export class JwtGuard implements CanActivate {
  constructor(
    @Inject(SECURITY_TOKENS.JWT_SERVICE)
    private readonly jwtService: JwtService,
    @Inject(SECURITY_TOKENS.DB)
    private readonly db: Db,
    @Inject(SECURITY_TOKENS.SITE_REPO)
    private readonly siteRepo: SiteRepository,
    @Inject(SECURITY_TOKENS.CLOCK)
    private readonly clock: Clock,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedFastifyRequest>();
    const reply = context.switchToHttp().getResponse<FastifyReply>();
    reply.header('Vary', 'Origin');

    const rawToken = extractBearerToken(firstHeader(req.headers['authorization']));
    if (!rawToken) {
      throw new AppError('TOKEN_INVALID', 401, 'Thiếu mã xác thực phiên làm việc.');
    }

    const claims = this.jwtService.verify(rawToken);

    // Resolve and validate site against X-Site-Key / Origin
    let site: SiteRecord | null = req.site ?? null;
    const headerSiteKey = firstHeader(req.headers['x-site-key'])?.trim();
    const rawOrigin = firstHeader(req.headers['origin']);

    if (!site) {
      site = headerSiteKey
        ? await this.siteRepo.findBySiteKey(headerSiteKey)
        : await this.siteRepo.findById(claims.site);
    }

    if (!site) {
      throw new AppError('ORIGIN_NOT_ALLOWED', 403, 'Nguồn truy cập không được phép.');
    }
    if (!site.isActive) {
      throw new AppError(
        'SITE_DISABLED',
        403,
        'Dịch vụ tư vấn tạm thời ngừng hoạt động trên trang này.',
      );
    }
    if (site.id !== claims.site) {
      throw new AppError('FORBIDDEN', 403, 'Phiên làm việc không thuộc trang web này.');
    }

    if (rawOrigin !== undefined) {
      const normalizedOrigin = normalizeOrigin(rawOrigin);
      if (!normalizedOrigin || !isOriginAllowed(normalizedOrigin, site.allowedOrigins)) {
        throw new AppError('ORIGIN_NOT_ALLOWED', 403, 'Nguồn truy cập không được phép.');
      }
      applyStrictCorsHeaders(reply, normalizedOrigin);
      req.verifiedOrigin = normalizedOrigin;
    }

    // Anti-IDOR check: `:id` route param must match JWT `sid` claim
    const params = req.params as Record<string, unknown> | undefined;
    const routeSessionId = typeof params?.['id'] === 'string' ? params['id'].trim() : undefined;
    if (routeSessionId !== undefined && routeSessionId !== claims.sid) {
      throw new AppError('FORBIDDEN', 403, 'Bạn không có quyền truy cập phiên trò chuyện này.');
    }

    // Verify session is active and customer is not anonymized
    const sessionRes = await this.db.query<SessionStatusRow>(
      `SELECT s.id, s.customer_id, s.site_id, s.status, s.last_active_at, c.anonymized_at
       FROM chat_sessions s
       JOIN customers c ON c.id = s.customer_id
       WHERE s.id = $1::uuid AND s.customer_id = $2::uuid AND s.site_id = $3::uuid
       LIMIT 1`,
      [claims.sid, claims.sub, claims.site],
    );

    const session = sessionRes.rows[0];
    if (!session || session.status !== 'active' || session.anonymized_at !== null) {
      throw new AppError('TOKEN_INVALID', 401, 'Phiên trò chuyện đã đóng hoặc không còn hiệu lực.');
    }

    const lastActiveMs = new Date(session.last_active_at).getTime();
    const nowMs = this.clock.now().getTime();
    if (nowMs - lastActiveMs > SESSION_MAX_IDLE_MS) {
      throw new AppError('TOKEN_EXPIRED', 401, 'Phiên trò chuyện đã hết hạn do không hoạt động.');
    }

    req.site = site;
    req.auth = {
      customerId: claims.sub,
      sessionId: claims.sid,
      siteId: claims.site,
      jti: claims.jti,
    };
    return true;
  }
}
