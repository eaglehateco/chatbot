import { describe, expect, it } from 'vitest';
import {
  createEmbeddingProvider,
  createLlmRouter,
  FakeLlmProvider,
  LlmConfigError,
} from '../index';

describe('FakeLlmProvider & factories dùng chung (API + Worker)', () => {
  it('FakeLlmProvider ghi lại LLMRequest, hỗ trợ script, handler, toolCalls và AbortSignal', async () => {
    const fake = new FakeLlmProvider({
      script: [
        { toolCalls: [{ name: 'search_units', args: { bedrooms: 2 } }] },
        { text: '{"answerable":true,"answer":"ok"}' },
      ],
    });

    const signal = new AbortController().signal;
    const r1 = await fake.generate({
      system: 'sys',
      messages: [{ role: 'user', content: 'tìm căn 2PN' }],
      temperature: 0.2,
      maxOutputTokens: 700,
      signal,
    });
    expect(r1.toolCalls?.[0]?.name).toBe('search_units');

    const r2 = await fake.generate({
      system: 'sys',
      messages: [{ role: 'user', content: 'tiếp' }],
      temperature: 0.2,
      maxOutputTokens: 700,
      signal,
    });
    expect(r2.text).toBe('{"answerable":true,"answer":"ok"}');
    expect(fake.requests).toHaveLength(2);

    const slowFake = new FakeLlmProvider({ script: [{ delayMs: 500, text: 'late' }] });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    await expect(
      slowFake.generate({
        system: 'sys',
        messages: [{ role: 'user', content: 'abort me' }],
        temperature: 0.2,
        maxOutputTokens: 100,
        signal: ac.signal,
      }),
    ).rejects.toMatchObject({ code: 'ABORTED', retryable: false });
  });

  it('createLlmRouter và createEmbeddingProvider kiểm tra cấu hình rõ ràng', async () => {
    const { registry } = createLlmRouter({ geminiApiKey: 'test-key' });
    expect(registry.has('gemini')).toBe(true);

    const { registry: emptyReg } = createLlmRouter({});
    expect(emptyReg.has('gemini')).toBe(false);

    const emb = createEmbeddingProvider({
      geminiApiKey: 'test-key',
      model: 'gemini-embedding-001',
    });
    expect(emb.dimensions).toBe(768);
    expect(emb.model).toBe('gemini-embedding-001');

    expect(() =>
      createEmbeddingProvider({ geminiApiKey: '', model: 'gemini-embedding-001' }),
    ).toThrow(LlmConfigError);

    expect(() =>
      createEmbeddingProvider({ provider: 'unknown', geminiApiKey: 'k', model: 'm' }),
    ).toThrow(LlmConfigError);

    // createEmbeddingProvider có cache + kiểm tra suy giảm êm khi cache lỗi
    const failingCache = {
      get: async () => {
        throw new Error('Redis down');
      },
      set: async () => {
        throw new Error('Redis down');
      },
    };
    const cachedEmb = createEmbeddingProvider(
      {
        geminiApiKey: 'test-key',
        model: 'gemini-embedding-001',
        dimensions: 768,
        batchSize: 10,
        perCallTimeoutMs: 5000,
        normalizeL2: true,
        sendTaskType: true,
        defaultTaskType: 'RETRIEVAL_QUERY',
        cacheTtlSeconds: 60,
      },
      {
        cache: failingCache,
        fetchFn: async () =>
          new Response(
            JSON.stringify({ embeddings: [{ values: Array.from({ length: 768 }, () => 1) }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      },
    );
    const vecs = await cachedEmb.embed(['câu hỏi']);
    expect(vecs).toHaveLength(1);
    expect(vecs[0]).toHaveLength(768);
    expect(await cachedEmb.embed([])).toEqual([]);
  });
});
