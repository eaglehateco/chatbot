import 'reflect-metadata';
import http from 'node:http';
import { NestFactory } from '@nestjs/core';
import pino from 'pino';
import { WorkerModule } from './worker.module';
import {
  loadConfig,
  loadDotEnvLocal,
  WorkerConfigValidationError,
  type WorkerConfig,
} from './config/env';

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
      paths: ['*.password', '*.phone', '*.email', '*.token', '*.apiKey', '*.secret'],
      censor: '[REDACTED]',
    },
  });

  const appContext = await NestFactory.createApplicationContext(WorkerModule, {
    logger: false,
  });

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
    },
    'Worker started',
  );

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'Worker shutting down');
    clearInterval(heartbeat);
    await new Promise<void>((resolve) => {
      healthServer.close(() => resolve());
    });
    await appContext.close();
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
