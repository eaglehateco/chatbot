import { Body, Controller, HttpCode, Inject, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import {
  buildRefreshCookieHeader,
  SECURITY_TOKENS,
  type AuthenticatedFastifyRequest,
} from '../../common/auth';
import { SiteGuard } from '../../common/guards';
import {
  extractClientIp,
  RATE_LIMIT_LEADS_IP,
  RateLimit,
  RateLimitGuard,
  type TrustedProxyRule,
} from '../../common/rate-limit';
import { LeadsService } from './leads.service';

@Controller('v1/leads')
export class LeadsController {
  constructor(
    @Inject(LeadsService)
    private readonly leadsService: LeadsService,
    @Inject(SECURITY_TOKENS.TRUSTED_PROXIES)
    private readonly trustedProxies: readonly TrustedProxyRule[],
    @Inject(SECURITY_TOKENS.COOKIE_SECURE)
    private readonly cookieSecure: boolean,
  ) {}

  @Post()
  @HttpCode(201)
  @UseGuards(SiteGuard, RateLimitGuard)
  @RateLimit(RATE_LIMIT_LEADS_IP)
  async register(
    @Req() req: AuthenticatedFastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() body: unknown,
  ) {
    const clientIp = extractClientIp(req, this.trustedProxies);
    const uaHeader = req.headers['user-agent'];
    const userAgent = Array.isArray(uaHeader) ? uaHeader[0] : uaHeader;

    const result = await this.leadsService.registerLead({
      site: req.site!,
      rawBody: body,
      clientIp,
      userAgent,
    });

    reply.header(
      'Set-Cookie',
      buildRefreshCookieHeader(result.refreshToken, result.sessionId, {
        secure: this.cookieSecure,
      }),
    );

    return {
      session_id: result.sessionId,
      access_token: result.accessToken,
      expires_in: result.expiresIn,
      greeting: result.greeting,
      history: result.history,
    };
  }
}
