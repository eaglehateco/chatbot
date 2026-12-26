import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { AppError, type ErrorCode, type ErrorResponse } from '@app/shared-types';
import { resolveTraceId, type RequestWithTraceId } from './trace-id';

const GENERIC_INTERNAL_MESSAGE = 'Đã xảy ra lỗi hệ thống. Vui lòng thử lại sau.';

function mapHttpStatusToErrorCode(status: number): ErrorCode {
  switch (status) {
    case HttpStatus.BAD_REQUEST:
      return 'VALIDATION_ERROR';
    case HttpStatus.UNAUTHORIZED:
      return 'TOKEN_INVALID';
    case HttpStatus.FORBIDDEN:
      return 'FORBIDDEN';
    case HttpStatus.NOT_FOUND:
      return 'NOT_FOUND';
    case HttpStatus.CONFLICT:
      return 'DUPLICATE_MESSAGE';
    case HttpStatus.PAYLOAD_TOO_LARGE:
      return 'MESSAGE_TOO_LONG';
    case HttpStatus.TOO_MANY_REQUESTS:
      return 'RATE_LIMITED';
    case HttpStatus.NOT_IMPLEMENTED:
      return 'NOT_IMPLEMENTED';
    case HttpStatus.SERVICE_UNAVAILABLE:
      return 'AI_UNAVAILABLE';
    default:
      return status >= 400 && status < 500 ? 'VALIDATION_ERROR' : 'INTERNAL';
  }
}

/** Client errors raised by Fastify itself (body too large, bad content type) are not HttpException. */
function getFastifyClientStatus(exception: unknown): number | null {
  if (!(exception instanceof Error)) return null;
  const { code, statusCode } = exception as Error & { code?: unknown; statusCode?: unknown };
  if (typeof code !== 'string' || !code.startsWith('FST_ERR_')) return null;
  return typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500
    ? statusCode
    : null;
}

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  constructor(private readonly logger: Logger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<FastifyRequest & RequestWithTraceId>();
    const reply = ctx.getResponse<FastifyReply>();

    const traceId = request.traceId ?? resolveTraceId(request.headers?.['x-trace-id']);
    reply.header('x-trace-id', traceId);

    if (exception instanceof AppError) {
      const body: ErrorResponse = {
        error: {
          code: exception.code,
          message: exception.message,
          trace_id: traceId,
        },
      };
      this.logger.warn(
        { trace_id: traceId, code: exception.code, httpStatus: exception.httpStatus },
        'Handled AppError',
      );
      void reply.status(exception.httpStatus).send(body);
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const code = mapHttpStatusToErrorCode(status);
      const isServerError = status >= 500;
      const message = isServerError ? GENERIC_INTERNAL_MESSAGE : exception.message;
      const body: ErrorResponse = {
        error: {
          code,
          message,
          trace_id: traceId,
        },
      };
      if (isServerError) {
        this.logger.error({ trace_id: traceId, status }, 'Server HttpException');
      } else {
        this.logger.warn({ trace_id: traceId, status, code }, 'Client HttpException');
      }
      void reply.status(status).send(body);
      return;
    }

    const fastifyStatus = getFastifyClientStatus(exception);
    if (fastifyStatus !== null) {
      const code = mapHttpStatusToErrorCode(fastifyStatus);
      const body: ErrorResponse = {
        error: {
          code,
          message:
            fastifyStatus === 413
              ? 'Nội dung gửi lên vượt quá dung lượng cho phép.'
              : 'Yêu cầu không hợp lệ.',
          trace_id: traceId,
        },
      };
      this.logger.warn({ trace_id: traceId, status: fastifyStatus, code }, 'Fastify client error');
      void reply.status(fastifyStatus).send(body);
      return;
    }

    this.logger.error(
      {
        trace_id: traceId,
        errName: exception instanceof Error ? exception.name : 'UnknownError',
      },
      'Unhandled exception',
    );
    const body: ErrorResponse = {
      error: {
        code: 'INTERNAL',
        message: GENERIC_INTERNAL_MESSAGE,
        trace_id: traceId,
      },
    };
    void reply.status(HttpStatus.INTERNAL_SERVER_ERROR).send(body);
  }
}
