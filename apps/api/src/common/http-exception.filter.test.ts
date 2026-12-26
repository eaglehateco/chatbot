import type { ArgumentsHost } from '@nestjs/common';
import { HttpException, HttpStatus } from '@nestjs/common';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { AppError, ErrorResponseSchema } from '@app/shared-types';
import { GlobalExceptionFilter } from './http-exception.filter';
import { resolveTraceId } from './trace-id';

function createMockHost(request: Record<string, unknown>) {
  const headers: Record<string, string> = {};
  let statusCode = 0;
  let sentBody: unknown;

  const reply = {
    header: vi.fn((name: string, value: string) => {
      headers[name.toLowerCase()] = value;
      return reply;
    }),
    status: vi.fn((code: number) => {
      statusCode = code;
      return reply;
    }),
    send: vi.fn((body: unknown) => {
      sentBody = body;
      return reply;
    }),
  };

  const host = {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => reply,
    }),
  } as unknown as ArgumentsHost;

  return {
    host,
    getResult: () => ({ statusCode, sentBody, headers }),
  };
}

describe('resolveTraceId', () => {
  it('giữ nguyên UUID hợp lệ từ header x-trace-id', () => {
    const incoming = '11111111-2222-4333-8444-555555555555';
    expect(resolveTraceId(incoming)).toBe(incoming);
    expect(resolveTraceId(incoming.toUpperCase())).toBe(incoming);
  });

  it('sinh UUID mới khi header thiếu hoặc không hợp lệ', () => {
    const generated1 = resolveTraceId(undefined);
    const generated2 = resolveTraceId('not-a-valid-uuid');
    expect(generated1).toMatch(/^[0-9a-f-]{36}$/);
    expect(generated2).toMatch(/^[0-9a-f-]{36}$/);
    expect(generated2).not.toBe('not-a-valid-uuid');
  });
});

describe('GlobalExceptionFilter', () => {
  const silentLogger = pino({ level: 'silent' });
  const filter = new GlobalExceptionFilter(silentLogger);

  it('trả đúng mã HTTP và định dạng lỗi cho AppError', () => {
    const traceId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const { host, getResult } = createMockHost({ traceId, headers: {} });

    filter.catch(new AppError('ORIGIN_NOT_ALLOWED', 403, 'Origin không được phép'), host);

    const { statusCode, sentBody, headers } = getResult();
    expect(statusCode).toBe(403);
    expect(headers['x-trace-id']).toBe(traceId);
    expect(ErrorResponseSchema.safeParse(sentBody).success).toBe(true);
    expect(sentBody).toEqual({
      error: {
        code: 'ORIGIN_NOT_ALLOWED',
        message: 'Origin không được phép',
        trace_id: traceId,
      },
    });
  });

  it('trả 500 INTERNAL và KHÔNG lộ chi tiết với lỗi lạ', () => {
    const traceId = '12345678-1234-4123-8123-123456789abc';
    const { host, getResult } = createMockHost({ traceId, headers: {} });

    filter.catch(new Error('FATAL: password authentication failed for user "secret_admin"'), host);

    const { statusCode, sentBody } = getResult();
    expect(statusCode).toBe(500);
    expect(ErrorResponseSchema.safeParse(sentBody).success).toBe(true);
    const serialized = JSON.stringify(sentBody);
    expect(serialized).not.toContain('secret_admin');
    expect(serialized).not.toContain('password');
    expect(sentBody).toEqual({
      error: {
        code: 'INTERNAL',
        message: 'Đã xảy ra lỗi hệ thống. Vui lòng thử lại sau.',
        trace_id: traceId,
      },
    });
  });

  it.each([
    [413, 'FST_ERR_CTP_BODY_TOO_LARGE', 'MESSAGE_TOO_LONG'],
    [415, 'FST_ERR_CTP_INVALID_MEDIA_TYPE', 'VALIDATION_ERROR'],
  ])('giữ mã %d cho lỗi phía client của Fastify (%s)', (statusCode, code, expectedCode) => {
    const { host, getResult } = createMockHost({ headers: {} });
    filter.catch(Object.assign(new Error('raw detail'), { statusCode, code }), host);

    const result = getResult();
    expect(result.statusCode).toBe(statusCode);
    expect(ErrorResponseSchema.parse(result.sentBody).error.code).toBe(expectedCode);
    expect(JSON.stringify(result.sentBody)).not.toContain('raw detail');
  });

  it('lỗi lạ có statusCode nhưng không phải của Fastify vẫn trả 500', () => {
    const { host, getResult } = createMockHost({ headers: {} });
    filter.catch(Object.assign(new Error('upstream'), { statusCode: 404 }), host);
    expect(getResult().statusCode).toBe(500);
  });

  it('endpoint chưa làm trả 501 NOT_IMPLEMENTED đúng định dạng lỗi chuẩn', () => {
    for (const err of [
      new AppError('NOT_IMPLEMENTED', 501, 'Tính năng chưa được hỗ trợ'),
      new HttpException('x', HttpStatus.NOT_IMPLEMENTED),
    ]) {
      const { host, getResult } = createMockHost({ headers: {} });
      filter.catch(err, host);
      const { statusCode, sentBody } = getResult();
      expect(statusCode).toBe(501);
      expect(ErrorResponseSchema.parse(sentBody).error.code).toBe('NOT_IMPLEMENTED');
    }
  });

  it('ánh xạ NestJS HttpException chuẩn định dạng lỗi', () => {
    const { host, getResult } = createMockHost({ headers: {} });
    filter.catch(new HttpException('Không tìm thấy tài nguyên', HttpStatus.NOT_FOUND), host);

    const { statusCode, sentBody } = getResult();
    expect(statusCode).toBe(404);
    expect(ErrorResponseSchema.safeParse(sentBody).success).toBe(true);
  });
});
