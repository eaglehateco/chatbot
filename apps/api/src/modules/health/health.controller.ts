import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { HealthService } from './health.service';

@Controller()
export class HealthController {
  constructor(@Inject(HealthService) private readonly healthService: HealthService) {}

  @Get('healthz')
  getHealthz(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Get('readyz')
  async getReadyz(@Res() reply: FastifyReply): Promise<void> {
    const result = await this.healthService.checkReadiness();
    if (result.ready) {
      await reply.status(HttpStatus.OK).send({
        status: 'ready',
        checks: result.checks,
      });
      return;
    }
    await reply.status(HttpStatus.SERVICE_UNAVAILABLE).send({
      status: 'not_ready',
      checks: result.checks,
    });
  }
}
