import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply } from 'fastify';
import { AppError } from '@app/shared-types';
import type { CryptoService } from '@app/core-utils';
import { SECURITY_TOKENS, type AuthenticatedFastifyRequest } from '../auth/tokens';
import { extractClientIp, type TrustedProxyRule } from './ip';
import { RATE_LIMIT_META_KEY, type RateLimitRule } from './rate-limit.decorator';
import { RateLimiterService } from './rate-limiter.service';

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    @Inject(Reflector)
    private readonly reflector: Reflector,
    @Inject(SECURITY_TOKENS.RATE_LIMITER)
    private readonly limiter: RateLimiterService,
    @Inject(SECURITY_TOKENS.TRUSTED_PROXIES)
    private readonly trustedProxies: readonly TrustedProxyRule[],
    @Inject(SECURITY_TOKENS.CRYPTO)
    private readonly cryptoService: CryptoService,
  ) {}

  private resolveScopeKey(rule: RateLimitRule, req: AuthenticatedFastifyRequest): string | null {
    if (rule.keyBy === 'ip') {
      const ip = extractClientIp(req, this.trustedProxies);
      // Hash IP before using as Redis key so raw IP never appears in Redis keyspace
      return this.cryptoService.hmacHash(ip).toString('hex').slice(0, 32);
    }
    if (rule.keyBy === 'session') {
      return req.auth?.sessionId ?? null;
    }
    if (rule.keyBy === 'customer') {
      return req.auth?.customerId ?? null;
    }
    return null;
  }

  private resolveLimit(rule: RateLimitRule, req: AuthenticatedFastifyRequest): number {
    if (rule.siteConfigOverrideKey && req.site?.rateLimitConfig) {
      const override = req.site.rateLimitConfig[rule.siteConfigOverrideKey];
      if (typeof override === 'number' && Number.isInteger(override) && override > 0) {
        return override;
      }
    }
    return rule.limit;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rules =
      this.reflector.getAllAndOverride<RateLimitRule[] | undefined>(RATE_LIMIT_META_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];

    if (rules.length === 0) {
      return true;
    }

    const req = context.switchToHttp().getRequest<AuthenticatedFastifyRequest>();
    const reply = context.switchToHttp().getResponse<FastifyReply>();

    for (const rule of rules) {
      const scopeKey = this.resolveScopeKey(rule, req);
      if (!scopeKey) continue;

      const limit = this.resolveLimit(rule, req);
      const decision = await this.limiter.consume({
        bucket: rule.name,
        key: scopeKey,
        limit,
        windowSec: rule.windowSec,
      });

      if (!decision.allowed) {
        reply.header('Retry-After', String(decision.retryAfterSec));
        throw new AppError(
          'RATE_LIMITED',
          429,
          'Bạn thao tác quá nhanh. Vui lòng thử lại sau ít phút.',
        );
      }
    }

    return true;
  }
}
