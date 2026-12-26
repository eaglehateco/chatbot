import { Module, OnModuleDestroy, Optional, Inject } from '@nestjs/common';
import { Pool } from 'pg';
import type { Logger } from 'pino';
import { DI_TOKENS, type Clock, type Db } from '@app/shared-types';
import { createLogger } from '../../common/logger';
import { RetrievalPgDb } from './pg-db';
import { PgRetrievalService } from './retrieval.service';
import { ToolRunner } from './tools';

const RETRIEVAL_POOL_TOKEN = Symbol('RETRIEVAL_POOL');
const RETRIEVAL_LOGGER_TOKEN = Symbol('RETRIEVAL_LOGGER');

@Module({
  providers: [
    {
      provide: RETRIEVAL_LOGGER_TOKEN,
      useFactory: (): Logger => createLogger(process.env['LOG_LEVEL'] ?? 'info'),
    },
    {
      provide: RETRIEVAL_POOL_TOKEN,
      inject: [RETRIEVAL_LOGGER_TOKEN],
      useFactory: (logger: Logger): Pool | null => {
        const url = process.env['DATABASE_URL'];
        if (!url) return null;
        const pool = new Pool({ connectionString: url, max: 10 });
        // An idle connection dropped by Postgres emits 'error' on the pool; unhandled, it kills the API
        pool.on('error', (err: Error & { code?: string }) => {
          logger.warn({ code: err.code }, 'Idle Postgres connection lost');
        });
        return pool;
      },
    },
    {
      provide: DI_TOKENS.RETRIEVAL_SERVICE,
      inject: [
        { token: DI_TOKENS.DB, optional: true },
        { token: DI_TOKENS.CLOCK, optional: true },
        { token: RETRIEVAL_POOL_TOKEN, optional: true },
        RETRIEVAL_LOGGER_TOKEN,
      ],
      useFactory: (
        injectedDb: Db | undefined,
        clock: Clock | undefined,
        fallbackPool: Pool | null | undefined,
        logger: Logger,
      ): PgRetrievalService | null => {
        const db = injectedDb ?? (fallbackPool ? new RetrievalPgDb(fallbackPool) : null);
        if (!db) return null;
        return new PgRetrievalService({ db, clock, logger });
      },
    },
    {
      provide: ToolRunner,
      inject: [RETRIEVAL_LOGGER_TOKEN],
      useFactory: (logger: Logger): ToolRunner => new ToolRunner(undefined, logger),
    },
  ],
  exports: [DI_TOKENS.RETRIEVAL_SERVICE, ToolRunner],
})
export class RetrievalModule implements OnModuleDestroy {
  constructor(
    @Optional()
    @Inject(RETRIEVAL_POOL_TOKEN)
    private readonly pool?: Pool | null,
  ) {}

  async onModuleDestroy(): Promise<void> {
    if (this.pool) {
      await this.pool.end().catch(() => undefined);
    }
  }
}
