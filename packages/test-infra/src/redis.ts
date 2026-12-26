import crypto from 'node:crypto';
import Redis from 'ioredis';
import { REDIS_KEY_PREFIX } from '@app/shared-types';
import { assertSafeTestRedisUrl, loadTestInfraEnv } from './guards';

export interface TestRedisHandle {
  url: string;
  prefix: string;
  client: Redis;
  key(suffix: string): string;
  cleanup(): Promise<number>;
}

/**
 * Connects to TEST_REDIS_URL with an isolated random prefix `chatbox:test:<rand>:`.
 * `cleanup()` removes ONLY keys matching this handle's prefix via SCAN + DEL.
 */
export async function createTestRedis(options?: {
  testRedisUrl?: string;
  devRedisUrl?: string;
}): Promise<TestRedisHandle> {
  const env = loadTestInfraEnv();
  const testUrl = options?.testRedisUrl ?? env.testRedisUrl;
  const devUrl = options?.devRedisUrl ?? env.devRedisUrl;
  assertSafeTestRedisUrl(testUrl, devUrl);

  // The pid lets infra:clean-test recognise keys that belong to a test run still in progress
  const rand = `${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
  const prefix = `${REDIS_KEY_PREFIX}test:${rand}:`;

  const client = new Redis(testUrl, {
    connectTimeout: 3_000,
    maxRetriesPerRequest: 2,
    lazyConnect: true,
  });
  client.on('error', () => undefined);
  await client.connect();

  let cleaned = false;
  return {
    url: testUrl,
    prefix,
    client,
    key(suffix: string): string {
      return `${prefix}${suffix}`;
    },
    async cleanup(): Promise<number> {
      if (cleaned) return 0;
      cleaned = true;
      let deleted = 0;
      try {
        let cursor = '0';
        do {
          const [nextCursor, keys] = await client.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 200);
          cursor = nextCursor;
          if (keys.length > 0) {
            deleted += await client.del(...keys);
          }
        } while (cursor !== '0');
      } finally {
        await client.quit().catch(() => {
          client.disconnect();
        });
      }
      return deleted;
    },
  };
}
