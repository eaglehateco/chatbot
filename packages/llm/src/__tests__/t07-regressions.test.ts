import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { LLMRequest } from '@app/shared-types';
import {
  CircuitBreaker,
  createEmbeddingProvider,
  createLlmRouter,
  type EmbeddingCacheStore,
  FakeLlmProvider,
  GeminiEmbeddingProvider,
  type GeminiLLMResult,
  GeminiProvider,
  LlmConfigError,
  LlmRegistry,
  sanitizeSchemaForGemini,
} from '../index';

type Body = Record<string, unknown>;
const closers: Array<() => Promise<void>> = [];

/** Server giả; `reply` trả null nghĩa là treo, không bao giờ phản hồi. */
async function serve(
  reply: (n: number) => { status?: number; body: unknown } | null,
): Promise<{ baseUrl: string; bodies: Body[] }> {
  const bodies: Body[] = [];
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c: Buffer) => {
      data += c.toString('utf8');
    });
    req.on('end', () => {
      bodies.push(JSON.parse(data) as Body);
      const r = reply(bodies.length);
      if (!r) return;
      res.writeHead(r.status ?? 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}/v1beta`, bodies };
}

function makeReq(overrides: Partial<LLMRequest> = {}): LLMRequest {
  return {
    system: 'sys',
    messages: [{ role: 'user', content: 'hi' }],
    temperature: 0.2,
    maxOutputTokens: 700,
    signal: new AbortController().signal,
    ...overrides,
  };
}

const answer = (text: string, finishReason = 'STOP', usage: Body = {}): { body: unknown } => ({
  body: {
    candidates: [{ content: { parts: [{ text }] }, finishReason }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, ...usage },
  },
});

const INVALID_KEY = {
  status: 400,
  body: {
    error: {
      code: 400,
      message: 'API key not valid. Please pass a valid API key.',
      status: 'INVALID_ARGUMENT',
      details: [{ reason: 'API_KEY_INVALID' }],
    },
  },
};

const gemini = (baseUrl: string): GeminiProvider =>
  new GeminiProvider({ apiKey: 'k', model: 'm', baseUrl });

describe('Hồi quy sau review T07', () => {
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
  });

  describe('1. timeout từng lời gọi qua GeminiProvider thật', () => {
    it('báo TIMEOUT, retry 1 lần và mở mạch sau 5 lỗi', async () => {
      const server = await serve(() => null);
      const { router, circuitBreaker } = createLlmRouter({
        geminiApiKey: 'k',
        geminiBaseUrl: server.baseUrl,
      });
      const site = router.forSite({
        primary: { provider: 'gemini', model: 'm' },
        per_call_timeout_ms: 500,
      });

      await expect(site.generate(makeReq())).rejects.toMatchObject({
        code: 'TIMEOUT',
        retryable: true,
      });
      expect(server.bodies).toHaveLength(2);

      await Promise.allSettled([site.generate(makeReq()), site.generate(makeReq())]);
      expect(circuitBreaker.getState('gemini:m')).toBe('open');
    }, 10_000);

    it('có fallback thì chuyển thẳng, không gọi lại provider đang treo', async () => {
      const server = await serve(() => null);
      const registry = new LlmRegistry().register(
        'fb',
        () => new FakeLlmProvider({ script: [{ text: 'from fallback' }] }),
      );
      const { router } = createLlmRouter(
        { geminiApiKey: 'k', geminiBaseUrl: server.baseUrl },
        { registry },
      );
      const res = await router
        .forSite({
          primary: { provider: 'gemini', model: 'm' },
          fallback: { provider: 'fb', model: 'f' },
          per_call_timeout_ms: 500,
        })
        .generate(makeReq());
      expect(res.text).toBe('from fallback');
      expect(server.bodies).toHaveLength(1);
    });

    it('caller hủy thì vẫn là ABORTED và không tính vào mạch', async () => {
      const server = await serve(() => null);
      const { router, circuitBreaker } = createLlmRouter(
        { geminiApiKey: 'k', geminiBaseUrl: server.baseUrl },
        { circuitBreaker: new CircuitBreaker({ failureThreshold: 1 }) },
      );
      await expect(
        router
          .forSite({ primary: { provider: 'gemini', model: 'm' } })
          .generate(makeReq({ signal: AbortSignal.timeout(100) })),
      ).rejects.toMatchObject({ code: 'ABORTED', retryable: false });
      expect(circuitBreaker.getState('gemini:m')).toBe('closed');
    });
  });

  describe('ngân sách thời gian và ngắt mạch', () => {
    const hangingRouter = (warnings: string[] = []): ReturnType<typeof createLlmRouter> =>
      createLlmRouter(
        {},
        {
          registry: new LlmRegistry().register(
            'slow',
            () => new FakeLlmProvider({ handler: () => ({ text: 'late', delayMs: 30_000 }) }),
          ),
          circuitBreaker: new CircuitBreaker({ failureThreshold: 1 }),
          logger: {
            debug: () => undefined,
            info: () => undefined,
            warn: (_obj, msg) => warnings.push(msg),
            error: () => undefined,
          },
        },
      );

    it('timeout bị rút ngắn do sắp hết ngân sách không tính là lỗi provider', async () => {
      const { router, circuitBreaker } = hangingRouter();
      // còn ~1.600 ms -> timeout ~1.100 ms, nhỏ hơn nửa per_call_timeout_ms mặc định (10.000)
      await expect(
        router
          .forSite({ primary: { provider: 'slow', model: 'm' } })
          .generate(makeReq(), { deadlineAt: Date.now() + 1_600 }),
      ).rejects.toMatchObject({ code: 'TIMEOUT' });
      expect(circuitBreaker.getState('slow:m')).toBe('closed');
    });

    it('timeout đủ dài vẫn tính là lỗi provider', async () => {
      const { router, circuitBreaker } = hangingRouter();
      await expect(
        router
          .forSite({ primary: { provider: 'slow', model: 'm' }, per_call_timeout_ms: 500 })
          .generate(makeReq(), { deadlineAt: Date.now() + 1_600 }),
      ).rejects.toMatchObject({ code: 'TIMEOUT' });
      expect(circuitBreaker.getState('slow:m')).toBe('open');
    });

    it('cảnh báo khi thiếu deadlineAt, không cảnh báo khi có', async () => {
      const text = 'LLM call without deadlineAt; assuming the full default time budget';
      const signal = AbortSignal.timeout(50);
      const site = (
        w: string[],
      ): ReturnType<ReturnType<typeof hangingRouter>['router']['forSite']> =>
        hangingRouter(w).router.forSite({ primary: { provider: 'slow', model: 'm' } });

      const missing: string[] = [];
      await expect(site(missing).generate(makeReq({ signal }))).rejects.toMatchObject({
        code: 'ABORTED',
      });
      expect(missing).toContain(text);

      const given: string[] = [];
      await expect(
        site(given).generate(makeReq(), { deadlineAt: Date.now() + 1_000 }),
      ).rejects.toMatchObject({ code: 'TIMEOUT' });
      expect(given).not.toContain(text);
    });
  });

  it('baseUrl rỗng dùng địa chỉ mặc định của Google', async () => {
    const urls: string[] = [];
    const fetchFn: typeof fetch = async (input) => {
      urls.push(String(input));
      return new Response('{}', { status: 500 });
    };
    const opts = { apiKey: 'k', model: 'm', baseUrl: ' ', fetchFn };
    await expect(new GeminiProvider(opts).generate(makeReq())).rejects.toMatchObject({
      code: 'UPSTREAM',
    });
    await expect(
      new GeminiEmbeddingProvider({ ...opts, maxRetries: 0 }).embed(['a']),
    ).rejects.toMatchObject({ code: 'UPSTREAM' });
    expect(urls).toHaveLength(2);
    for (const url of urls) {
      expect(url.startsWith('https://generativelanguage.googleapis.com/v1beta/models/m:')).toBe(
        true,
      );
    }
  });

  it('làm sạch cả schema con trong anyOf/oneOf/allOf/prefixItems', () => {
    const child = { type: 'object', additionalProperties: false };
    for (const key of ['anyOf', 'oneOf', 'allOf', 'prefixItems']) {
      expect(sanitizeSchemaForGemini({ [key]: [child, { type: 'null' }] })).toEqual({
        [key]: [{ type: 'object' }, { type: 'null' }],
      });
    }
  });

  describe('2. ngắt mạch theo cửa sổ trượt', () => {
    const makeBreaker = (): { breaker: CircuitBreaker; advance: (ms: number) => void } => {
      let now = 1_000_000;
      return {
        breaker: new CircuitBreaker({ clock: { now: () => new Date(now) } }),
        advance: (ms) => {
          now += ms;
        },
      };
    };

    it('lỗi xen kẽ thành công vẫn mở mạch khi đủ 5 lỗi trong 60 giây', () => {
      const { breaker, advance } = makeBreaker();
      for (let i = 0; i < 5; i++) {
        expect(breaker.getState('k')).toBe('closed');
        breaker.recordRetryableFailure('k');
        breaker.recordSuccess('k');
        advance(1_000);
      }
      expect(breaker.getState('k')).toBe('open');
    });

    it('lỗi cũ hơn 60 giây không được tính', () => {
      const { breaker, advance } = makeBreaker();
      for (let i = 0; i < 4; i++) breaker.recordRetryableFailure('k');
      advance(60_001);
      breaker.recordRetryableFailure('k');
      expect(breaker.getState('k')).toBe('closed');
    });

    it('kết quả trễ khi mạch đang mở không đóng mạch và không kéo dài thời gian mở', () => {
      const { breaker, advance } = makeBreaker();
      for (let i = 0; i < 5; i++) breaker.recordRetryableFailure('k');
      advance(30_000);
      breaker.recordSuccess('k');
      breaker.recordRetryableFailure('k');
      expect(breaker.allowRequest('k')).toBe(false);
      advance(30_000);
      expect(breaker.allowRequest('k')).toBe(true);
    });
  });

  it('3. API key sai (HTTP 400 API_KEY_INVALID) là lỗi cấu hình ở cả generate và embed', async () => {
    const server = await serve(() => INVALID_KEY);
    await expect(gemini(server.baseUrl).generate(makeReq())).rejects.toBeInstanceOf(LlmConfigError);
    await expect(
      new GeminiEmbeddingProvider({ apiKey: 'k', model: 'm', baseUrl: server.baseUrl }).embed([
        'a',
      ]),
    ).rejects.toBeInstanceOf(LlmConfigError);
    expect(server.bodies).toHaveLength(2);
  });

  it('4. provider chính chưa đăng ký thì dùng fallback; không có fallback thì ném LlmConfigError', async () => {
    const registry = new LlmRegistry().register(
      'fb',
      () => new FakeLlmProvider({ script: [{ text: 'from fallback' }] }),
    );
    const { router } = createLlmRouter({}, { registry });
    const primary = { provider: 'gemini', model: 'm' };

    const res = await router
      .forSite({ primary, fallback: { provider: 'fb', model: 'f' } })
      .generate(makeReq());
    expect(res.text).toBe('from fallback');
    await expect(router.forSite({ primary }).generate(makeReq())).rejects.toBeInstanceOf(
      LlmConfigError,
    );
  });

  it('5. cache tách truy vấn và tài liệu; taskType mặc định và theo lời gọi đều được gửi đi', async () => {
    const server = await serve((n) => ({
      body: { embeddings: [{ values: Array.from({ length: 768 }, (_, i) => (i === n ? 1 : 0)) }] },
    }));
    const store = new Map<string, string>();
    const cache: EmbeddingCacheStore = {
      get: async (k) => store.get(k) ?? null,
      set: async (k, v) => {
        store.set(k, v);
      },
    };
    const config = { geminiApiKey: 'k', model: 'm', baseUrl: server.baseUrl };
    const docs = createEmbeddingProvider(config, { cache });
    const queries = createEmbeddingProvider(
      { ...config, defaultTaskType: 'RETRIEVAL_QUERY' },
      { cache },
    );

    const docVec = await docs.embed(['same']);
    const queryVec = await queries.embed(['same']);
    expect(queryVec).not.toEqual(docVec);
    expect(await queries.embed(['same'])).toEqual(queryVec);
    expect(
      server.bodies.map((b) => (b['requests'] as Array<{ taskType: string }>)[0]!.taskType),
    ).toEqual(['RETRIEVAL_DOCUMENT', 'RETRIEVAL_QUERY']);
  });

  it('6. giữ id + thoughtSignature của tool call và gửi lại đúng trong lịch sử', async () => {
    const server = await serve((n) =>
      n === 1
        ? {
            body: {
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        functionCall: { id: 'c1', name: 'a', args: { x: 1 } },
                        thoughtSignature: 'sig-1',
                      },
                      { functionCall: { id: 'c2', name: 'b', args: {} } },
                    ],
                  },
                  finishReason: 'STOP',
                },
              ],
            },
          }
        : answer('done'),
    );
    const provider = gemini(server.baseUrl);
    const first = await provider.generate(makeReq());
    expect(first.toolCalls).toEqual([
      { id: 'c1', name: 'a', args: { x: 1 }, providerSignature: 'sig-1' },
      { id: 'c2', name: 'b', args: {} },
    ]);

    await provider.generate(
      makeReq({
        messages: [
          { role: 'user', content: 'q' },
          { role: 'assistant', content: '', toolCalls: first.toolCalls },
          { role: 'tool', toolCallId: 'c1', toolName: 'a', content: '{"r":1}' },
          { role: 'tool', toolCallId: 'c2', toolName: 'b', content: '{"r":2}' },
        ],
      }),
    );
    expect(server.bodies[1]!['contents']).toEqual([
      { role: 'user', parts: [{ text: 'q' }] },
      {
        role: 'model',
        parts: [
          { functionCall: { id: 'c1', name: 'a', args: { x: 1 } }, thoughtSignature: 'sig-1' },
          { functionCall: { id: 'c2', name: 'b', args: {} } },
        ],
      },
      {
        role: 'user',
        parts: [
          { functionResponse: { id: 'c1', name: 'a', response: { r: 1 } } },
          { functionResponse: { id: 'c2', name: 'b', response: { r: 2 } } },
        ],
      },
    ]);
  });

  describe('7. token suy luận và phản hồi bị cắt', () => {
    const schema = { responseSchema: { type: 'object' } };

    it('cộng thoughtsTokenCount vào tokensOut', async () => {
      const server = await serve(() => answer('ok', 'STOP', { thoughtsTokenCount: 600 }));
      const res = await gemini(server.baseUrl).generate(makeReq());
      expect(res.usage).toEqual({ tokensIn: 10, tokensOut: 605 });
    });

    it('MAX_TOKENS: JSON cụt hoặc rỗng là BAD_RESPONSE; văn bản thường gắn cờ truncated', async () => {
      const cut = await serve(() => answer('{"answer":"cụt', 'MAX_TOKENS'));
      await expect(gemini(cut.baseUrl).generate(makeReq(schema))).rejects.toMatchObject({
        code: 'BAD_RESPONSE',
      });
      const text: GeminiLLMResult = await gemini(cut.baseUrl).generate(makeReq());
      expect(text.truncated).toBe(true);

      const empty = await serve(() => answer('', 'MAX_TOKENS'));
      await expect(gemini(empty.baseUrl).generate(makeReq())).rejects.toMatchObject({
        code: 'BAD_RESPONSE',
      });

      const complete = await serve(() => answer('{"ok":true}', 'MAX_TOKENS'));
      expect((await gemini(complete.baseUrl).generate(makeReq(schema))).text).toBe('{"ok":true}');
    });
  });

  it('tools + responseSchema: gắn usedPromptJsonFallback và không gửi lại yêu cầu y hệt khi bị 400', async () => {
    const server = await serve((n) =>
      n === 1 ? answer('{}') : { status: 400, body: { error: { message: 'bad function schema' } } },
    );
    const req = makeReq({
      responseSchema: { type: 'object' },
      tools: [{ name: 't', description: 'd', parameters: { type: 'object' } }],
    });
    const provider = gemini(server.baseUrl);
    const res: GeminiLLMResult = await provider.generate(req);
    expect(res.usedPromptJsonFallback).toBe(true);
    await expect(provider.generate(req)).rejects.toMatchObject({ code: 'UPSTREAM' });
    expect(server.bodies).toHaveLength(2);
  });
});
