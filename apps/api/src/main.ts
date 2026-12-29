import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module';
import { ConfigValidationError, loadConfig, loadDotEnvLocal, type ApiConfig } from './config/env';
import { createLogger } from './common/logger';
import { registerTraceIdHook } from './common/trace-id';
import { GlobalExceptionFilter } from './common/http-exception.filter';
import { createRealHealthProbes, type HealthProbes } from './modules/health/health.probes';

export async function createApiApp(
  config: ApiConfig,
  probesOverride?: HealthProbes,
): Promise<NestFastifyApplication> {
  const logger = createLogger(config.LOG_LEVEL);
  const probes = probesOverride ?? createRealHealthProbes(config.DATABASE_URL, config.REDIS_URL);

  const adapter = new FastifyAdapter({ logger: false });
  registerTraceIdHook(adapter.getInstance());

  const app = await NestFactory.create<NestFastifyApplication>(AppModule.forRoot(probes), adapter, {
    logger: false,
    // Meta signs the exact bytes of the request, see modules/meta
    rawBody: true,
  });

  app.useGlobalFilters(new GlobalExceptionFilter(logger));
  app.enableShutdownHooks();
  return app;
}

async function bootstrap(): Promise<void> {
  loadDotEnvLocal();
  let config: ApiConfig;
  try {
    config = loadConfig();
  } catch (err) {
    const message =
      err instanceof ConfigValidationError
        ? err.message
        : 'Failed to load environment configuration';
    process.stderr.write(`${message}\n`);
    process.exit(1);
  }

  const logger = createLogger(config.LOG_LEVEL);
  if (config.NODE_ENV === 'production' && !config.TRUSTED_PROXIES?.trim()) {
    logger.warn(
      'TRUSTED_PROXIES is empty: behind a reverse proxy all customers would share one IP rate limit',
    );
  }
  const app = await createApiApp(config);
  await app.listen(config.PORT, config.HOST);
  logger.info({ host: config.HOST, port: config.PORT, env: config.NODE_ENV }, 'API server started');
}

if (require.main === module) {
  void bootstrap();
}
