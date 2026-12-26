import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AppError } from '@app/shared-types';
import {
  buildClearRefreshCookieHeader,
  buildRefreshCookieHeader,
  JwtGuard,
  parseCookieHeader,
  SECURITY_TOKENS,
  type AuthenticatedFastifyRequest,
} from '../../common/auth';
import { applyStrictCorsHeaders } from '../../common/guards';
import { SessionFeedbackSchema } from './leads.schemas';
import { LeadsService, UUID_REGEX } from './leads.service';

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

@Controller('v1/sessions')
export class SessionsController {
  constructor(
    @Inject(LeadsService)
    private readonly leadsService: LeadsService,
    @Inject(SECURITY_TOKENS.COOKIE_SECURE)
    private readonly cookieSecure: boolean,
  ) {}

  @Post(':id/token')
  @HttpCode(200)
  async refreshToken(
    @Param('id') sessionId: string,
    @Req() req: AuthenticatedFastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Vary', 'Origin');
    const cookieToken = parseCookieHeader(req.headers['cookie']);
    const rawOrigin = firstHeader(req.headers['origin']);
    const headerSiteKey = firstHeader(req.headers['x-site-key']);

    try {
      const result = await this.leadsService.refreshSessionToken({
        sessionId,
        providedRefreshToken: cookieToken,
        rawOrigin,
        headerSiteKey,
      });

      if (result.approvedOrigin) {
        applyStrictCorsHeaders(reply, result.approvedOrigin);
      }

      reply.header(
        'Set-Cookie',
        buildRefreshCookieHeader(result.refreshToken, result.sessionId, {
          secure: this.cookieSecure,
        }),
      );

      return {
        session_id: result.sessionId,
        access_token: result.accessToken,
        expires_in: result.expiresIn,
      };
    } catch (err) {
      // Only a well-formed id may reach the cookie Path attribute
      if (err instanceof AppError && err.httpStatus === 401 && UUID_REGEX.test(sessionId)) {
        reply.header(
          'Set-Cookie',
          buildClearRefreshCookieHeader(sessionId, { secure: this.cookieSecure }),
        );
      }
      throw err;
    }
  }

  @Get(':id/messages')
  @UseGuards(JwtGuard)
  async getMessages(@Param('id') sessionId: string, @Query() query: Record<string, unknown>) {
    return this.leadsService.listSessionMessages(sessionId, query);
  }

  @Post(':id/feedback')
  @UseGuards(JwtGuard)
  async submitFeedback(@Body() body: unknown): Promise<never> {
    const parsed = SessionFeedbackSchema.safeParse(body);
    if (!parsed.success) {
      const msg = parsed.error.issues[0]?.message ?? 'Dữ liệu đánh giá không hợp lệ.';
      throw new AppError('VALIDATION_ERROR', 400, msg);
    }

    throw new AppError(
      'NOT_IMPLEMENTED',
      501,
      'Tính năng gửi phản hồi tin nhắn tạm thời chưa mở do bảng lưu phản hồi chưa được tạo trong schema.',
    );
  }
}
