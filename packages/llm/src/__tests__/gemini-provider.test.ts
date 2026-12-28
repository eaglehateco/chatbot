import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { LLMError, type LLMRequest } from '@app/shared-types';
import { GeminiProvider, LlmConfigError, type LlmLogger } from '../index';

interface CapturedRequest {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

async function startMockServer(
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    rawBody: string,
    index: number,
  ) => void,
): Promise<{
  baseUrl: string;
  captured: CapturedRequest[];
  close: () => Promise<void>;
}> {
  const captured: CapturedRequest[] = [];
  let count = 0;

  const server = http.createServer((req, res) => {
    const idx = count++;
    let data = '';
    req.on('data', (chunk: Buffer) => {
      data += chunk.toString('utf8');
    });
    req.on('end', () => {
      try {
        captured.push({
          url: req.url ?? '',
          headers: req.headers,
          body: data ? (JSON.parse(data) as Record<string, unknown>) : {},
        });
      } catch {
        captured.push({ url: req.url ?? '', headers: req.headers, body: {} });
      }
      handler(req, res, data, idx);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1beta`,
    captured,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function createCapturingLogger(): { logger: LlmLogger; entries: Record<string, unknown>[] } {
  const entries: Record<string, unknown>[] = [];
  const push = (level: string) => (obj: Record<string, unknown>, msg: string) => {
    entries.push({ level, msg, ...obj });
  };
  return {
    entries,
    logger: {
      debug: push('debug'),
      info: push('info'),
      warn: push('warn'),
      error: push('error'),
    },
  };
}

function makeBaseReq(overrides: Partial<LLMRequest> = {}): LLMRequest {
  return {
    system: 'SYSTEM_SECRET_PROMPT_DO_NOT_LOG',
    messages: [
      { role: 'user', content: 'Khách hỏi căn 2PN dưới 3,5 tỷ' },
      { role: 'assistant', content: 'Để mình kiểm tra giúp anh nhé.' },
      { role: 'tool', toolName: 'search_units', content: '{"units":[{"code":"A1-1205"}]}' },
    ],
    temperature: 0.2,
    maxOutputTokens: 700,
    signal: new AbortController().signal,
    ...overrides,
  };
}

describe('GeminiProvider (HTTP server giả)', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) {
      const fn = closers.pop();
      if (fn) await fn();
    }
  });

  it('ánh xạ đúng system, history, tools, responseSchema và KHÔNG gửi công cụ nội trang (web search/code exec)', async () => {
    const server = await startMockServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          candidates: [
            {
              content: { parts: [{ text: '{"answer":"Căn A1-1205 giá 3,2 tỷ"}' }] },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 45 },
        }),
      );
    });
    closers.push(server.close);

    const provider = new GeminiProvider({
      apiKey: 'secret-gemini-api-key-xyz',
      model: 'gemini-test-model',
      baseUrl: server.baseUrl,
    });

    // 1. Gọi kèm responseSchema (không tools) -> dùng responseMimeType + responseSchema
    const resSchema = await provider.generate(
      makeBaseReq({
        responseSchema: {
          type: 'object',
          additionalProperties: false,
          properties: { answer: { type: 'string' } },
          required: ['answer'],
        },
      }),
    );

    expect(resSchema.text).toBe('{"answer":"Căn A1-1205 giá 3,2 tỷ"}');
    expect(resSchema.usage).toEqual({ tokensIn: 120, tokensOut: 45 });
    expect(resSchema.provider).toBe('gemini');
    expect(resSchema.model).toBe('gemini-test-model');

    const first = server.captured[0]!;
    expect(first.url).toBe('/v1beta/models/gemini-test-model:generateContent');
    expect(first.url).not.toContain('secret-gemini-api-key-xyz');
    expect(first.headers['x-goog-api-key']).toBe('secret-gemini-api-key-xyz');
    expect(first.body['systemInstruction']).toEqual({
      parts: [{ text: 'SYSTEM_SECRET_PROMPT_DO_NOT_LOG' }],
    });
    expect((first.body['generationConfig'] as Record<string, unknown>)['responseMimeType']).toBe(
      'application/json',
    );
    expect((first.body['generationConfig'] as Record<string, unknown>)['responseSchema']).toEqual({
      type: 'object',
      properties: { answer: { type: 'string' } },
      required: ['answer'],
    });
    // Không chứa công cụ nội trang của Google
    const bodyJson1 = JSON.stringify(first.body);
    expect(bodyJson1).not.toContain('googleSearch');
    expect(bodyJson1).not.toContain('googleSearchRetrieval');
    expect(bodyJson1).not.toContain('codeExecution');
    expect(bodyJson1).not.toContain('urlContext');

    // 2. Gọi kèm tools -> ánh xạ functionDeclarations, KHÔNG có web search
    await provider.generate(
      makeBaseReq({
        tools: [
          {
            name: 'search_units',
            description: 'Tìm căn còn bán',
            parameters: {
              type: 'object',
              additionalProperties: false,
              properties: { bedrooms: { type: 'integer' } },
            },
          },
        ],
      }),
    );

    const second = server.captured[1]!;
    const tools = second.body['tools'] as Array<Record<string, unknown>>;
    expect(tools).toHaveLength(1);
    expect(Object.keys(tools[0]!)).toEqual(['functionDeclarations']);
    expect(JSON.stringify(second.body)).not.toContain('googleSearch');
    expect(JSON.stringify(second.body)).not.toContain('codeExecution');
  });

  it('parse được functionCall (toolCalls) và ước lượng usage khi API không trả usageMetadata', async () => {
    const server = await startMockServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    functionCall: {
                      name: 'search_units',
                      args: { bedrooms: 2, max_price: 3_500_000_000 },
                    },
                  },
                ],
              },
              finishReason: 'STOP',
            },
          ],
        }),
      );
    });
    closers.push(server.close);

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-test-model',
      baseUrl: server.baseUrl,
    });

    const result = await provider.generate(makeBaseReq());
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls?.[0]?.name).toBe('search_units');
    expect(result.toolCalls?.[0]?.args).toEqual({ bedrooms: 2, max_price: 3_500_000_000 });
    expect(result.toolCalls?.[0]?.id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(result.usageEstimated).toBe(true);
    expect(result.usage.tokensIn).toBeGreaterThan(0);
    expect(result.usage.tokensOut).toBeGreaterThan(0);
  });

  it('rơi về chế độ yêu cầu trả JSON trong prompt khi Gemini từ chối responseSchema (HTTP 400)', async () => {
    const server = await startMockServer((_req, res, _raw, idx) => {
      if (idx === 0) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Invalid responseSchema syntax' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"ok":true}' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 10 },
        }),
      );
    });
    closers.push(server.close);

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-test-model',
      baseUrl: server.baseUrl,
      fallbackToPromptJson: true,
    });

    const res = await provider.generate(
      makeBaseReq({ responseSchema: { type: 'object', properties: { ok: { type: 'boolean' } } } }),
    );
    expect(res.text).toBe('{"ok":true}');
    expect(res.usedPromptJsonFallback).toBe(true);
    expect(server.captured).toHaveLength(2);
    expect(
      (server.captured[1]!.body['generationConfig'] as Record<string, unknown>)['responseSchema'],
    ).toBeUndefined();
  });

  it('ánh xạ đúng lỗi 429, 500, 400, 401, BLOCKED, JSON hỏng và KHÔNG lộ prompt/API key trong log', async () => {
    const apiKey = 'SUPER_SECRET_GEMINI_KEY_99999';
    const { logger, entries } = createCapturingLogger();

    const cases: Array<{
      name: string;
      status: number;
      body: string;
      expectedClass: 'LLMError' | 'LlmConfigError';
      expectedCode?: string;
      expectedRetryable?: boolean;
    }> = [
      {
        name: '429 RATE_LIMIT',
        status: 429,
        body: '{"error":"quota"}',
        expectedClass: 'LLMError',
        expectedCode: 'RATE_LIMIT',
        expectedRetryable: true,
      },
      {
        name: '500 UPSTREAM retryable',
        status: 500,
        body: 'internal error',
        expectedClass: 'LLMError',
        expectedCode: 'UPSTREAM',
        expectedRetryable: true,
      },
      {
        name: '400 UPSTREAM non-retryable',
        status: 400,
        body: '{"error":"invalid argument"}',
        expectedClass: 'LLMError',
        expectedCode: 'UPSTREAM',
        expectedRetryable: false,
      },
      {
        name: '401 LlmConfigError',
        status: 401,
        body: '{"error":"invalid api key"}',
        expectedClass: 'LlmConfigError',
      },
      {
        name: 'BLOCKED by safety',
        status: 200,
        body: JSON.stringify({ candidates: [{ finishReason: 'SAFETY' }] }),
        expectedClass: 'LLMError',
        expectedCode: 'BLOCKED',
        expectedRetryable: false,
      },
      {
        name: 'BAD_RESPONSE malformed JSON',
        status: 200,
        body: '{broken-json',
        expectedClass: 'LLMError',
        expectedCode: 'BAD_RESPONSE',
        expectedRetryable: false,
      },
    ];

    for (const c of cases) {
      const server = await startMockServer((_req, res) => {
        res.writeHead(c.status, { 'Content-Type': 'application/json' });
        res.end(c.body);
      });
      closers.push(server.close);

      const provider = new GeminiProvider({
        apiKey,
        model: 'gemini-test-model',
        baseUrl: server.baseUrl,
        logger,
      });

      let err: unknown;
      try {
        await provider.generate(makeBaseReq());
      } catch (e) {
        err = e;
      }

      if (c.expectedClass === 'LlmConfigError') {
        expect(err, c.name).toBeInstanceOf(LlmConfigError);
      } else {
        expect(err, c.name).toBeInstanceOf(LLMError);
        expect((err as LLMError).code, c.name).toBe(c.expectedCode);
        expect((err as LLMError).retryable, c.name).toBe(c.expectedRetryable);
      }
      expect((err as Error).message).not.toContain(apiKey);
    }

    // Kiểm tra log không chứa nội dung prompt đầy đủ và không chứa API key
    const allLogs = JSON.stringify(entries);
    expect(allLogs).not.toContain('SYSTEM_SECRET_PROMPT_DO_NOT_LOG');
    expect(allLogs).not.toContain('Khách hỏi căn 2PN dưới 3,5 tỷ');
    expect(allLogs).not.toContain(apiKey);
    expect(allLogs).toContain('systemHash');
    expect(allLogs).toContain('systemChars');
  });

  it('server giả chậm 5 giây + signal abort sau 250 ms -> kết thúc < 400 ms và đóng socket', async () => {
    let serverRequestClosed = false;
    const server = http.createServer((req, res) => {
      req.on('close', () => {
        serverRequestClosed = true;
      });
      const timer = setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'late' }] } }] }));
        }
      }, 5_000);
      req.on('close', () => clearTimeout(timer));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as AddressInfo;
    closers.push(
      () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    );

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-test-model',
      baseUrl: `http://127.0.0.1:${addr.port}/v1beta`,
      perCallTimeoutMs: 10_000,
    });

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 250);

    const started = Date.now();
    await expect(
      provider.generate(makeBaseReq({ signal: controller.signal })),
    ).rejects.toMatchObject({
      code: 'ABORTED',
      retryable: false,
    });
    const elapsed = Date.now() - started;

    // Chờ một nhịp ngắn cho sự kiện close lan tới server socket
    await new Promise((r) => setTimeout(r, 30));

    expect(elapsed).toBeLessThan(400);
    expect(serverRequestClosed).toBe(true);
  });
});
