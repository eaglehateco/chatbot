import { Body, Controller, Headers, HttpCode, Inject, Post, UseGuards } from '@nestjs/common';
import { AppError } from '@app/shared-types';
import { parseZaloEvent, verifyZaloSecretToken, ZALO_SECRET_HEADER } from '@app/zalo';
import { RateLimit, RateLimitGuard, RATE_LIMIT_WEBHOOK_IP_MIN } from '../../common/rate-limit';
import { StaffInboundService } from '../../common/staff-inbound';

@Controller('webhooks/zalo')
@UseGuards(RateLimitGuard)
export class ZaloController {
  constructor(@Inject(StaffInboundService) private readonly inbound: StaffInboundService) {}

  @Post()
  @HttpCode(200)
  @RateLimit(RATE_LIMIT_WEBHOOK_IP_MIN)
  async receive(
    @Headers(ZALO_SECRET_HEADER) secret: string | undefined,
    @Body() body: unknown,
  ): Promise<{ message: string }> {
    // An unset secret refuses everything
    if (!verifyZaloSecretToken(secret, process.env['ZALO_WEBHOOK_SECRET']?.trim() ?? '')) {
      throw new AppError('FORBIDDEN', 403, 'Yêu cầu không hợp lệ.');
    }
    const event = parseZaloEvent(body);
    if (event) {
      await this.inbound.accept([
        {
          channel: 'zalo_bot',
          eventId: event.eventId,
          eventName: event.eventName,
          address: event.chatId,
          text: event.text,
        },
      ]);
    }
    return { message: 'Success' };
  }
}
