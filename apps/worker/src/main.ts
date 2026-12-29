import 'reflect-metadata';
import http from 'node:http';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import Redis from 'ioredis';
import pino from 'pino';
import { pinoRedactConfig } from '@app/core-utils';
import { WorkerModule } from './worker.module';
import {
  loadConfig,
  loadDotEnvLocal,
  WorkerConfigValidationError,
  type WorkerConfig,
} from './config/env';
import { OutboxRunner, PgDb, sanitizeLastError } from './runner';
import {
  createChunkRebuildHandler,
  createEmbedChunkHandler,
  createEmbeddingProvider,
  createHandoffNotifyHandler,
  createHandoffNotifyOptions,
  RedisEmbeddingCache,
  runCleanupJob,
  sweepPendingAndFailedChunks,
  sweepPolicyValidity,
} from './jobs';

const SWEEP_INTERVAL_MS = 5 * 60 * 1_000;
const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1_000;
/** Closing Postgres/Redis/HTTP may wait on a stuck handler; never let that block process exit */
const CLOSE_RESOURCES_TIMEOUT_MS = 3_000;

async function bootstrap(): Promise<void> {
  loadDotEnvLocal();
  let config: WorkerConfig;
  try {
    config = loadConfig();
  } catch (err) {
    const message =
      err instanceof WorkerConfigValidationError
        ? err.message
        : 'Failed to load worker environment configuration';
    process.stderr.write(`${message}\n`);
    process.exit(1);
  }

  const logger = pino({
    level: config.LOG_LEVEL,
    base: { service: 'worker' },
    redact: {
      paths: [...pinoRedactConfig.paths],
      censor: pinoRedactConfig.censor,
    },
  });

  const appContext = await NestFactory.createApplicationContext(WorkerModule, {
    logger: false,
  });

  const pool = new Pool({ connectionString: config.DATABASE_URL_WORKER, max: 10 });
  // An idle connection dropped by Postgres emits 'error' on the pool; unhandled, it kills the worker
  pool.on('error', (err) => {
    logger.warn({ error: sanitizeLastError(err) }, 'Idle Postgres connection lost');
  });
  const db = new PgDb(pool);

  const redis = new Redis(config.REDIS_URL, {
    connectTimeout: 3_000,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    lazyConnect: true,
  });
  redis.on('error', () => undefined);
  await redis.connect().catch(() => {
    logger.warn('Redis unavailable for embedding cache; degrading gracefully without cache');
  });

  const clock = { now: () => new Date() };
  const embeddingProvider = createEmbeddingProvider(config);
  const embeddingCache = new RedisEmbeddingCache(redis);

  const runner = new OutboxRunner({
    db,
    clock,
    logger,
  });
  runner.registerHandler('chunk.rebuild', createChunkRebuildHandler());
  runner.registerHandler(
    'embed.chunk',
    createEmbedChunkHandler({ provider: embeddingProvider, cache: embeddingCache }),
  );
  runner.registerHandler(
    'handoff.notify',
    createHandoffNotifyHandler(createHandoffNotifyOptions(config, db, clock, logger)),
  );
  runner.start();

  const runPeriodicSweeps = (): void => {
    void sweepPendingAndFailedChunks(db, clock, logger).catch((err: unknown) => {
      logger.error({ error: sanitizeLastError(err) }, 'Periodic embed sweep failed');
    });
    void sweepPolicyValidity(db, clock, logger).catch((err: unknown) => {
      logger.error({ error: sanitizeLastError(err) }, 'Periodic policy validity sweep failed');
    });
  };
  runPeriodicSweeps();
  const sweepTimer = setInterval(runPeriodicSweeps, SWEEP_INTERVAL_MS);
  sweepTimer.unref();

  const cleanupTimer = setInterval(() => {
    void runCleanupJob(db, clock, logger).catch((err: unknown) => {
      logger.error(
        { error: err instanceof Error ? err.message : String(err) },
        'Daily cleanup job failed',
      );
    });
  }, CLEANUP_INTERVAL_MS);
  cleanupTimer.unref();

  const healthServer = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', service: 'worker' }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'not_found' }));
  });

  await new Promise<void>((resolve, reject) => {
    healthServer.once('error', reject);
    healthServer.listen(config.WORKER_HEALTH_PORT, config.WORKER_HEALTH_HOST, () => {
      resolve();
    });
  });

  const heartbeat = setInterval(() => {
    logger.info({ status: 'alive' }, 'Worker heartbeat');
  }, config.WORKER_HEARTBEAT_MS);
  heartbeat.unref();

  logger.info(
    {
      host: config.WORKER_HEALTH_HOST,
      port: config.WORKER_HEALTH_PORT,
      env: config.NODE_ENV,
      embeddingModel: embeddingProvider.model,
    },
    'Worker started',
  );

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'Worker shutting down gracefully');
    clearInterval(heartbeat);
    clearInterval(sweepTimer);
    clearInterval(cleanupTimer);
    await runner.stop();
    const closeHealthServer = new Promise<void>((resolve) => {
      healthServer.close(() => resolve());
    });
    await Promise.race([
      Promise.allSettled([closeHealthServer, pool.end(), redis.quit(), appContext.close()]),
      new Promise((resolve) => setTimeout(resolve, CLOSE_RESOURCES_TIMEOUT_MS)),
    ]);
    process.exit(0);
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

if (require.main === module) {
  void bootstrap();
}
