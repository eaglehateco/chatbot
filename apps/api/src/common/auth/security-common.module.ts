import crypto from 'node:crypto';
import { Global, Inject, Module, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { FastifyInstance } from 'fastify';
import Redis from 'ioredis';
import { Pool } from 'pg';
import type { Logger } from 'pino';
import { JWT_TTL_SEC, type Clock, type Db } from '@app/shared-types';
import { createCrypto, createCryptoFromEnv, type CryptoService } from '@app/core-utils';
import { createLogger } from '../logger';
import { registerStrictCorsHook, SiteGuard, SiteRepository } from '../guards';
import {
  parseTrustedProxies,
  RateLimiterService,
  RateLimitGuard,
  type TrustedProxyRule,
} from '../rate-limit';
import { JwtGuard } from './jwt.guard';
import { JwtService } from './jwt.service';
import { SecurityPgDb } from './pg-db';
import { RefreshTokenStore } from './refresh-token.store';
import { SECURITY_TOKENS } from './tokens';

const OWNED_POOL_TOKEN = Symbol('SECURITY_OWNED_POOL');
const OWNED_REDIS_TOKEN = Symbol('SECURITY_OWNED_REDIS');

/**
 * Shared security infrastructure module for API (`common/auth`, `common/guards`, `common/rate-limit`).
 * Provides lazy DB/Redis connections when env is configured and allows clean DI overrides in tests.
 */
@Global()
@Module({
  providers: [
    {
      provide: SECURITY_TOKENS.CLOCK,
      useValue: { now: () => new Date() } satisfies Clock,
    },
    {
      provide: SECURITY_TOKENS.LOGGER,
      useFactory: (): Logger => createLogger(process.env['LOG_LEVEL'] ?? 'info'),
    },
    {
      provide: OWNED_POOL_TOKEN,
      inject: [SECURITY_TOKENS.LOGGER],
      useFactory: (logger: Logger): Pool | null => {
        const url = process.env['DATABASE_URL'];
        if (!url) return null;
        const pool = new Pool({ connectionString: url, max: 10 });
        pool.on('error', (err: Error & { code?: string }) => {
          logger.warn({ code: err.code }, 'Idle Postgres connection lost in security pool');
        });
        return pool;
      },
    },
    {
      provide: SECURITY_TOKENS.DB,
      inject: [{ token: OWNED_POOL_TOKEN, optional: true }],
      useFactory: (pool?: Pool | null): Db => {
        if (pool) return new SecurityPgDb(pool);
        return {
          async query() {
            throw new Error('DATABASE_URL is not configured');
          },
          async withTransaction() {
            throw new Error('DATABASE_URL is not configured');
          },
        };
      },
    },
    {
      provide: OWNED_REDIS_TOKEN,
      useFactory: (): Redis | null => {
        const url = process.env['REDIS_URL'];
        if (!url) return null;
        const redis = new Redis(url, {
          lazyConnect: true,
          connectTimeout: 1_000,
          commandTimeout: 1_000,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
          retryStrategy: (times) => Math.min(times * 200, 2_000),
        });
        redis.on('error', () => undefined);
        return redis;
      },
    },
    {
      provide: SECURITY_TOKENS.REDIS,
      inject: [{ token: OWNED_REDIS_TOKEN, optional: true }],
      useFactory: (redis?: Redis | null): Redis | null => redis ?? null,
    },
    {
      provide: SECURITY_TOKENS.CRYPTO,
      useFactory: (): CryptoService => {
        if (
          process.env['DATA_ENCRYPTION_KEYS'] &&
          process.env['DATA_ENCRYPTION_ACTIVE_VERSION'] &&
          process.env['PHONE_HASH_PEPPER']
        ) {
          return createCryptoFromEnv(process.env);
        }
        // Ephemeral fallback ONLY when env is absent (e.g. unit health tests booting AppModule)
        return createCrypto({
          keys: { '1': crypto.randomBytes(32) },
          activeVersion: '1',
          pepper: crypto.randomBytes(32).toString('hex'),
        });
      },
    },
    {
      provide: SECURITY_TOKENS.JWT_SERVICE,
      inject: [SECURITY_TOKENS.CLOCK],
      useFactory: (clock: Clock): JwtService => {
        if (process.env['JWT_SIGNING_KEY']) {
          return JwtService.fromEnv(process.env, clock);
        }
        return new JwtService({
          activeKid: 'ephemeral',
          keys: { ephemeral: crypto.randomBytes(32) },
          defaultTtlSec: JWT_TTL_SEC,
          clock,
        });
      },
    },
    {
      provide: SECURITY_TOKENS.SITE_REPO,
      inject: [SECURITY_TOKENS.DB, SECURITY_TOKENS.CLOCK],
      useFactory: (db: Db, clock: Clock): SiteRepository => new SiteRepository({ db, clock }),
    },
    {
      provide: SECURITY_TOKENS.REFRESH_STORE,
      inject: [
        { token: SECURITY_TOKENS.REDIS, optional: true },
        SECURITY_TOKENS.CLOCK,
        SECURITY_TOKENS.LOGGER,
      ],
      useFactory: (
        redis: Redis | null | undefined,
        clock: Clock,
        logger: Logger,
      ): RefreshTokenStore => new RefreshTokenStore({ redis, clock, logger }),
    },
    {
      provide: SECURITY_TOKENS.RATE_LIMITER,
      inject: [
        { token: SECURITY_TOKENS.REDIS, optional: true },
        SECURITY_TOKENS.CLOCK,
        SECURITY_TOKENS.LOGGER,
      ],
      useFactory: (
        redis: Redis | null | undefined,
        clock: Clock,
        logger: Logger,
      ): RateLimiterService => new RateLimiterService({ redis, clock, logger }),
    },
    {
      provide: SECURITY_TOKENS.TRUSTED_PROXIES,
      useFactory: (): TrustedProxyRule[] => parseTrustedProxies(process.env['TRUSTED_PROXIES']),
    },
    {
      provide: SECURITY_TOKENS.COOKIE_SECURE,
      useFactory: (): boolean => process.env['COOKIE_SECURE'] !== 'false',
    },
    {
      provide: SECURITY_TOKENS.TURNSTILE_SITE_KEY,
      useFactory: (): string | null => process.env['TURNSTILE_SITE_KEY']?.trim() || null,
    },
    SiteGuard,
    JwtGuard,
    RateLimitGuard,
  ],
  exports: [
    SECURITY_TOKENS.CLOCK,
    SECURITY_TOKENS.LOGGER,
    SECURITY_TOKENS.DB,
    SECURITY_TOKENS.REDIS,
    SECURITY_TOKENS.CRYPTO,
    SECURITY_TOKENS.JWT_SERVICE,
    SECURITY_TOKENS.SITE_REPO,
    SECURITY_TOKENS.REFRESH_STORE,
    SECURITY_TOKENS.RATE_LIMITER,
    SECURITY_TOKENS.TRUSTED_PROXIES,
    SECURITY_TOKENS.COOKIE_SECURE,
    SECURITY_TOKENS.TURNSTILE_SITE_KEY,
    SiteGuard,
    JwtGuard,
    RateLimitGuard,
  ],
})
export class SecurityCommonModule implements OnModuleInit, OnModuleDestroy {
  constructor(
    @Optional()
    @Inject(HttpAdapterHost)
    private readonly adapterHost?: HttpAdapterHost,
    @Optional()
    @Inject(SECURITY_TOKENS.SITE_REPO)
    private readonly siteRepo?: SiteRepository,
    @Optional()
    @Inject(OWNED_POOL_TOKEN)
    private readonly ownedPool?: Pool | null,
    @Optional()
    @Inject(OWNED_REDIS_TOKEN)
    private readonly ownedRedis?: Redis | null,
  ) {}

  async onModuleInit(): Promise<void> {
    // With enableOfflineQueue off, commands sent before the connection is ready fail. Connect first so
    // the first requests do not fall back to memory. If Redis is down the API still starts.
    if (this.ownedRedis?.status === 'wait') {
      await this.ownedRedis.connect().catch(() => undefined);
    }

    const adapter = this.adapterHost?.httpAdapter;
    if (!adapter) return;
    const instance = adapter.getInstance<FastifyInstance>();
    if (instance && typeof instance.addHook === 'function') {
      registerStrictCorsHook(instance, this.siteRepo ?? null);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.ownedPool) {
      await this.ownedPool.end().catch(() => undefined);
    }
    if (this.ownedRedis) {
      this.ownedRedis.disconnect();
    }
  }
}
