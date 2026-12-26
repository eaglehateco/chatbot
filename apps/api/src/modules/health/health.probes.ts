import { Pool } from 'pg';
import Redis from 'ioredis';

export interface HealthProbes {
  checkPostgres(): Promise<boolean>;
  checkRedis(): Promise<boolean>;
  close?(): Promise<void>;
}

const PROBE_TIMEOUT_MS = 2_000;

export function createRealHealthProbes(databaseUrl: string, redisUrl: string): HealthProbes {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 2,
    connectionTimeoutMillis: PROBE_TIMEOUT_MS,
    query_timeout: PROBE_TIMEOUT_MS,
  });
  // An idle connection dropped by Postgres emits 'error' on the pool; unhandled, it kills the API
  pool.on('error', () => undefined);

  const redis = new Redis(redisUrl, {
    connectTimeout: PROBE_TIMEOUT_MS,
    commandTimeout: PROBE_TIMEOUT_MS,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    lazyConnect: true,
    retryStrategy: () => null,
  });
  // Prevent unhandled error event crashes when Redis is unavailable during readiness probe
  redis.on('error', () => undefined);

  return {
    async checkPostgres(): Promise<boolean> {
      try {
        await pool.query('SELECT 1');
        return true;
      } catch {
        return false;
      }
    },

    async checkRedis(): Promise<boolean> {
      try {
        if (redis.status === 'wait' || redis.status === 'end') {
          await redis.connect();
        }
        const res = await redis.ping();
        return res === 'PONG';
      } catch {
        return false;
      }
    },

    async close(): Promise<void> {
      await Promise.allSettled([pool.end(), redis.quit()]);
    },
  };
}
