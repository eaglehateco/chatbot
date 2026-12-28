import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '@app/core-utils';
import { LLMError } from '@app/shared-types';
import {
  CachedEmbeddingProvider,
  type EmbeddingCacheStore,
  GeminiEmbeddingProvider,
  LlmConfigError,
} from '../index';

function makeVector(seed: number, dim = 768): number[] {
  return Array.from({ length: dim }, (_, i) => Math.sin((seed + 1) * 0.37 + (i + 1) * 0.11) + 1.5);
}

describe('GeminiEmbeddingProvider & CachedEmbeddingProvider', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) {
      const fn = closers.pop();
      if (fn) await fn();
    }
  });

  it('chia lô đúng 120 văn bản (50 + 50 + 20), giữ nguyên thứ tự, kiểm 768 chiều & chuẩn hóa L2', async () => {
    const batchSizes: number[] = [];
    const seenTaskTypes: string[] = [];

    const server = http.createServer((req, res) => {
      let data = '';
      req.on('data', (chunk: Buffer) => {
        data += chunk.toString('utf8');
      });
      req.on('end', () => {
        const body = JSON.parse(data) as {
          requests: Array<{
            content: { parts: Array<{ text: string }> };
            outputDimensionality: number;
            taskType?: string;
          }>;
        };
        batchSizes.push(body.requests.length);
        const embeddings = body.requests.map((r) => {
          expect(r.outputDimensionality).toBe(768);
          if (r.taskType) seenTaskTypes.push(r.taskType);
          const idx = Number.parseInt(r.content.parts[0]!.text.replace('doc-', ''), 10);
          return { values: makeVector(idx, 768) };
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ embeddings }));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as AddressInfo;
    closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));

    const provider = new GeminiEmbeddingProvider({
      apiKey: 'embed-secret-key',
      model: 'gemini-embedding-001',
      baseUrl: `http://127.0.0.1:${addr.port}/v1beta`,
      batchSize: 50,
    });

    const texts = Array.from({ length: 120 }, (_, i) => `doc-${i}`);
    const vectors = await provider.embed(texts, undefined, { taskType: 'RETRIEVAL_QUERY' });

    expect(batchSizes).toEqual([50, 50, 20]);
    expect(vectors).toHaveLength(120);
    expect(seenTaskTypes.every((t) => t === 'RETRIEVAL_QUERY')).toBe(true);

    // Kiểm tra thứ tự và chuẩn hóa L2 (norm ~ 1.0)
    for (const v of vectors) {
      expect(v).toHaveLength(768);
      const norm = Math.sqrt(v.reduce((acc, x) => acc + x * x, 0));
      expect(norm).toBeCloseTo(1, 6);
    }
    // Thứ tự khác nhau giữa doc-0 và doc-119
    expect(vectors[0]).not.toEqual(vectors[119]);
  });

  it('ném BAD_RESPONSE khi số chiều vector sai (512 != 768) và retry 429/5xx tối đa 3 lần', async () => {
    let calls = 0;
    const server = http.createServer((_req, res) => {
      calls += 1;
      if (calls <= 2) {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end('{"error":"rate limit"}');
        return;
      }
      // Trả sai số chiều 512
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ embeddings: [{ values: makeVector(1, 512) }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as AddressInfo;
    closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));

    const provider = new GeminiEmbeddingProvider({
      apiKey: 'embed-key',
      model: 'gemini-embedding-001',
      baseUrl: `http://127.0.0.1:${addr.port}/v1beta`,
      sleepFn: async () => undefined,
    });

    await expect(provider.embed(['hello'])).rejects.toMatchObject({
      code: 'BAD_RESPONSE',
      retryable: false,
    });
    expect(calls).toBe(3); // 2 lần 429 + 1 lần trả 200 sai chiều
  });

  it('CachedEmbeddingProvider: cache hit không gọi mạng, chỉ embed phần miss và đúng khóa emb:{model}:{sha256}', async () => {
    let networkCalls = 0;
    const server = http.createServer((req, res) => {
      networkCalls += 1;
      let data = '';
      req.on('data', (c: Buffer) => {
        data += c.toString('utf8');
      });
      req.on('end', () => {
        const body = JSON.parse(data) as {
          requests: Array<{ content: { parts: Array<{ text: string }> } }>;
        };
        const embeddings = body.requests.map((r, i) => ({
          values: makeVector(r.content.parts[0]!.text.length + i, 768),
        }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ embeddings }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as AddressInfo;
    closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));

    const map = new Map<string, { val: string; ttl: number }>();
    const cache: EmbeddingCacheStore = {
      get: async (k) => map.get(k)?.val ?? null,
      set: async (k, val, ttl) => {
        map.set(k, { val, ttl });
      },
    };

    const inner = new GeminiEmbeddingProvider({
      apiKey: 'k',
      model: 'gemini-embedding-001',
      baseUrl: `http://127.0.0.1:${addr.port}/v1beta`,
    });
    const cached = new CachedEmbeddingProvider(inner, cache);

    const first = await cached.embed(['câu 1', 'câu 2']);
    expect(networkCalls).toBe(1);
    expect(first).toHaveLength(2);

    const expectedKey1 = `emb:gemini-embedding-001:${sha256Hex('câu 1')}`;
    expect(map.get(expectedKey1)?.ttl).toBe(86_400);

    // Lần 2 hoàn toàn hit cache -> 0 lời gọi mạng
    const second = await cached.embed(['câu 1', 'câu 2']);
    expect(networkCalls).toBe(1);
    expect(second).toEqual(first);

    // Lần 3 gồm 1 hit + 1 miss -> chỉ gọi mạng 1 lần cho câu 3 và giữ nguyên thứ tự
    const third = await cached.embed(['câu 2', 'câu 3']);
    expect(networkCalls).toBe(2);
    expect(third[0]).toEqual(first[1]);
    expect(third[1]).toHaveLength(768);
  });

  it('báo lỗi khởi tạo rõ khi thiếu API key hoặc model=__SET_ME__', () => {
    expect(
      () => new GeminiEmbeddingProvider({ apiKey: '', model: 'gemini-embedding-001' }),
    ).toThrow(LlmConfigError);
    expect(() => new GeminiEmbeddingProvider({ apiKey: 'k', model: '__SET_ME__' })).toThrow(
      LlmConfigError,
    );
    expect(new LLMError('ABORTED', false, 'x').retryable).toBe(false);
  });
});
