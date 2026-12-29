import { Inject, Module, type OnModuleDestroy } from '@nestjs/common';
import { Pool } from 'pg';
import type { Logger } from 'pino';
import type { Clock, Db, StaffChannel, StaffSender } from '@app/shared-types';
import type { CryptoService } from '@app/core-utils';
import { StaffCommandService } from '@app/handoff';
import { HttpMessengerClient, MessengerStaffSender, PageTokenService } from '@app/meta';
import { HttpZaloBotClient, ZaloStaffSender } from '@app/zalo';
import { SECURITY_TOKENS, SecurityCommonModule, SecurityPgDb } from '../auth';
import type { RateLimiterService } from '../rate-limit';
import { StaffInboundService } from './staff-inbound.service';

const WORKER_POOL = Symbol('STAFF_INBOUND_WORKER_POOL');

function env(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

/**
 * Shared by the Meta and Zalo webhook modules. Uses its own pool with role app_worker, because
 * app_chat may not read the Page token, store webhook events or update staff.
 */
@Module({
  imports: [SecurityCommonModule],
  providers: [
    {
      provide: WORKER_POOL,
      inject: [SECURITY_TOKENS.LOGGER],
      useFactory: (logger: Logger): Pool | null => {
        const url = env('DATABASE_URL_WORKER');
        if (!url) return null;
        const pool = new Pool({ connectionString: url, max: 4 });
        pool.on('error', (err: Error & { code?: string }) => {
          logger.warn({ code: err.code }, 'Idle Postgres connection lost in staff webhook pool');
        });
        return pool;
      },
    },
    {
      provide: StaffInboundService,
      inject: [
        { token: WORKER_POOL, optional: true },
        SECURITY_TOKENS.CLOCK,
        SECURITY_TOKENS.CRYPTO,
        SECURITY_TOKENS.RATE_LIMITER,
        SECURITY_TOKENS.LOGGER,
      ],
      useFactory: (
        pool: Pool | null | undefined,
        clock: Clock,
        crypto: CryptoService,
        limiter: RateLimiterService,
        logger: Logger,
      ): StaffInboundService => {
        const db: Db = pool ? new SecurityPgDb(pool) : missingDb();
        const senders: Partial<Record<StaffChannel, StaffSender>> = {};
        const pageId = env('META_PAGE_ID');
        if (pageId) {
          senders.messenger = new MessengerStaffSender(
            new HttpMessengerClient({
              graphVersion: env('META_GRAPH_VERSION'),
              baseUrl: env('META_GRAPH_BASE_URL'),
            }),
            new PageTokenService({ db, crypto, pageId, clock, logger }),
          );
        }
        const botToken = env('ZALO_BOT_TOKEN');
        if (botToken) {
          senders.zalo_bot = new ZaloStaffSender(
            new HttpZaloBotClient({ botToken, baseUrl: env('ZALO_BOT_BASE_URL') }),
          );
        }
        const windowHours = Number(env('MESSENGER_WINDOW_HOURS'));
        const commands = new StaffCommandService({
          db,
          clock,
          crypto,
          senders,
          logger,
          messengerWindowHours: windowHours > 0 ? windowHours : undefined,
          allow: async (bucket, key, limit, windowSec) =>
            (
              await limiter.consume({
                bucket,
                key: crypto.hmacHash(key).toString('hex').slice(0, 32),
                limit,
                windowSec,
              })
            ).allowed,
        });
        return new StaffInboundService(db, commands, logger);
      },
    },
  ],
  exports: [StaffInboundService],
})
export class StaffInboundModule implements OnModuleDestroy {
  constructor(
    @Inject(WORKER_POOL) private readonly pool: Pool | null,
    @Inject(StaffInboundService) private readonly inbound: StaffInboundService,
  ) {}

  async onModuleDestroy(): Promise<void> {
    await this.inbound.idle();
    await this.pool?.end().catch(() => undefined);
  }
}

function missingDb(): Db {
  const fail = async (): Promise<never> => {
    throw new Error('DATABASE_URL_WORKER is not configured');
  };
  return { query: fail, withTransaction: fail };
}
