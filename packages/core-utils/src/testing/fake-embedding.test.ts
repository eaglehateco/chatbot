import { describe, expect, it } from 'vitest';
import { LLMError } from '@app/shared-types';
import { cosineSimilarity, FakeEmbeddingProvider } from './fake-embedding';

describe('FakeEmbeddingProvider', () => {
  it('sinh vector 768 chiều xác định, chuẩn hóa L2 và câu chia sẻ từ có cosine cao hơn', async () => {
    const provider = new FakeEmbeddingProvider();
    expect(provider.dimensions).toBe(768);
    expect(provider.model).toBe('fake-embedding-v1');

    const [vQuery, vPool, vParking] = await provider.embed([
      'dự án có hồ bơi không',
      'Tiện ích nội khu: Hồ bơi vô cực tầng 5 dài 50m mở cửa 6h-21h',
      'Hệ thống 3 tầng hầm bãi đỗ xe tự động và trạm sạc ô tô điện',
    ]);

    expect(provider.calls).toBe(1);
    expect(vQuery).toHaveLength(768);
    expect(vPool).toHaveLength(768);
    expect(vParking).toHaveLength(768);

    // Determinism check
    const [vQueryAgain] = await provider.embed(['dự án có hồ bơi không']);
    expect(vQueryAgain).toEqual(vQuery);
    expect(provider.calls).toBe(2);

    // Semantic overlap check: "hồ bơi" closer than "bãi đỗ xe"
    const simPool = cosineSimilarity(vQuery as number[], vPool as number[]);
    const simParking = cosineSimilarity(vQuery as number[], vParking as number[]);
    expect(simPool).toBeGreaterThan(simParking);
    expect(simPool).toBeGreaterThan(0.2);

    // L2 norm is ~1
    const norm = Math.sqrt((vQuery as number[]).reduce((acc, x) => acc + x * x, 0));
    expect(norm).toBeCloseTo(1, 5);
  });

  it('chuỗi rỗng hoặc chỉ ký tự đặc biệt vẫn trả vector đơn vị khác 0 (không NaN)', async () => {
    const provider = new FakeEmbeddingProvider();
    const [vEmpty] = await provider.embed(['   !!!   ']);
    expect(vEmpty).toHaveLength(768);
    const sim = cosineSimilarity(vEmpty as number[], vEmpty as number[]);
    expect(Number.isNaN(sim)).toBe(false);
    expect(sim).toBeCloseTo(1, 5);
  });

  it('mô phỏng lỗi rate_limit (429) và upstream (5xx) theo failOn', async () => {
    const rateLimited = new FakeEmbeddingProvider({
      failOn: (t) => t.includes('trigger-429'),
      failWith: 'rate_limit',
    });
    await expect(rateLimited.embed(['trigger-429'])).rejects.toMatchObject({
      code: 'RATE_LIMIT',
      retryable: true,
    });

    const upstreamErr = new FakeEmbeddingProvider({
      failOn: (t) => t.includes('trigger-500'),
      failWith: 'upstream',
    });
    await expect(upstreamErr.embed(['trigger-500'])).rejects.toBeInstanceOf(LLMError);
    await expect(upstreamErr.embed(['trigger-500'])).rejects.toMatchObject({
      code: 'UPSTREAM',
      retryable: true,
    });
  });

  it('tôn trọng AbortSignal khi đã hủy trước hoặc hủy giữa lúc đang chờ latencyMs', async () => {
    const provider = new FakeEmbeddingProvider({ latencyMs: 500 });

    // Pre-aborted
    const preAc = new AbortController();
    preAc.abort();
    await expect(provider.embed(['hello'], preAc.signal)).rejects.toMatchObject({
      code: 'ABORTED',
      retryable: false,
    });

    // Aborted mid-flight
    const midAc = new AbortController();
    setTimeout(() => midAc.abort(), 15);
    await expect(provider.embed(['hello'], midAc.signal)).rejects.toMatchObject({
      code: 'ABORTED',
      retryable: false,
    });
  });
});
