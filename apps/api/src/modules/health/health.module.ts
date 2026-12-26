import { DynamicModule, Module } from '@nestjs/common';
import { DI_TOKENS } from '@app/shared-types';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';
import type { HealthProbes } from './health.probes';

@Module({})
export class HealthModule {
  static forRoot(probes: HealthProbes): DynamicModule {
    return {
      module: HealthModule,
      controllers: [HealthController],
      providers: [{ provide: DI_TOKENS.HEALTH_PROBES, useValue: probes }, HealthService],
      exports: [HealthService],
    };
  }
}
