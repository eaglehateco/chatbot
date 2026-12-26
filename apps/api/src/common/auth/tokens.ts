import type { FastifyRequest } from 'fastify';
import type { SiteRecord } from '../guards/site.repository';

export const SECURITY_TOKENS = {
  DB: Symbol('SECURITY_DB'),
  REDIS: Symbol('SECURITY_REDIS'),
  CLOCK: Symbol('SECURITY_CLOCK'),
  LOGGER: Symbol('SECURITY_LOGGER'),
  CRYPTO: Symbol('SECURITY_CRYPTO'),
  JWT_SERVICE: Symbol('SECURITY_JWT_SERVICE'),
  REFRESH_STORE: Symbol('SECURITY_REFRESH_STORE'),
  SITE_REPO: Symbol('SECURITY_SITE_REPO'),
  RATE_LIMITER: Symbol('SECURITY_RATE_LIMITER'),
  CAPTCHA_VERIFIER: Symbol('SECURITY_CAPTCHA_VERIFIER'),
  TRUSTED_PROXIES: Symbol('SECURITY_TRUSTED_PROXIES'),
  COOKIE_SECURE: Symbol('SECURITY_COOKIE_SECURE'),
  TURNSTILE_SITE_KEY: Symbol('SECURITY_TURNSTILE_SITE_KEY'),
} as const;

export interface AuthContext {
  customerId: string;
  sessionId: string;
  siteId: string;
  jti: string;
}

export interface AuthenticatedFastifyRequest extends FastifyRequest {
  site?: SiteRecord | undefined;
  verifiedOrigin?: string | undefined;
  auth?: AuthContext | undefined;
  traceId?: string | undefined;
}
