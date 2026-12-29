import {
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Post,
  Query,
  Req,
  UseGuards,
  type RawBodyRequest,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { AppError } from '@app/shared-types';
import {
  handleVerifyChallenge,
  META_SIGNATURE_HEADER,
  parseMetaEvents,
  verifyMetaSignature,
} from '@app/meta';
import { RateLimit, RateLimitGuard, RATE_LIMIT_WEBHOOK_IP_MIN } from '../../common/rate-limit';
import { StaffInboundService } from '../../common/staff-inbound';

@Controller('webhooks/meta')
@UseGuards(RateLimitGuard)
export class MetaController {
  constructor(@Inject(StaffInboundService) private readonly inbound: StaffInboundService) {}

  @Get()
  @RateLimit(RATE_LIMIT_WEBHOOK_IP_MIN)
  verify(@Query() query: Record<string, unknown>): string {
    const challenge = handleVerifyChallenge(query, process.env['META_VERIFY_TOKEN']?.trim() ?? '');
    if (challenge === null) throw new AppError('FORBIDDEN', 403, 'Yêu cầu không hợp lệ.');
    return challenge;
  }

  @Post()
  @HttpCode(200)
  @RateLimit(RATE_LIMIT_WEBHOOK_IP_MIN)
  async receive(
    @Headers(META_SIGNATURE_HEADER) signature: string | undefined,
    @Req() req: RawBodyRequest<FastifyRequest>,
  ): Promise<string> {
    const secret = process.env['META_APP_SECRET']?.trim() ?? '';
    if (!req.rawBody || !verifyMetaSignature(req.rawBody, signature, secret)) {
      throw new AppError('TOKEN_INVALID', 401, 'Chữ ký không hợp lệ.');
    }
    await this.inbound.accept(
      parseMetaEvents(req.body).map((event) => ({
        channel: 'messenger',
        eventId: event.eventId,
        eventName: event.eventName,
        address: event.psid,
        text: event.text,
      })),
    );
    return 'EVENT_RECEIVED';
  }
}
