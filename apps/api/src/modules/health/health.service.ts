import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { DI_TOKENS } from '@app/shared-types';
import type { HealthProbes } from './health.probes';

export interface ReadinessResult {
  ready: boolean;
  checks: {
    postgres: 'ok' | 'error';
    redis: 'ok' | 'error';
  };
}

@Injectable()
export class HealthService implements OnModuleDestroy {
  constructor(@Inject(DI_TOKENS.HEALTH_PROBES) private readonly probes: HealthProbes) {}

  async checkReadiness(): Promise<ReadinessResult> {
    const [pgOk, redisOk] = await Promise.all([
      this.safeCheck(() => this.probes.checkPostgres()),
      this.safeCheck(() => this.probes.checkRedis()),
    ]);
    return {
      ready: pgOk && redisOk,
      checks: {
        postgres: pgOk ? 'ok' : 'error',
        redis: redisOk ? 'ok' : 'error',
      },
    };
  }

  async onModuleDestroy(): Promise<void> {
    if (this.probes.close) {
      await this.probes.close();
    }
  }

  private async safeCheck(fn: () => Promise<boolean>): Promise<boolean> {
    try {
      return await fn();
    } catch {
      return false;
    }
  }
}
