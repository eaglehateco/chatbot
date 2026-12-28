import { describe, expect, it } from 'vitest';
import { type Clock, LLMError, type LLMRequest } from '@app/shared-types';
import {
  CircuitBreaker,
  type CircuitTransitionEvent,
  FakeLlmProvider,
  LlmConfigError,
  type LlmMetricsEvent,
  LlmRegistry,
  LlmRouter,
  type MetricsSink,
  parseSiteLlmConfig,
} from '../index';

class FakeClock implements Clock {
  constructor(private currentMs: number) {}
  now(): Date {
    return new Date(this.currentMs);
  }
  advance(ms: number): void {
    this.currentMs += ms;
  }
}

function makeReq(overrides: Partial<LLMRequest> = {}): LLMRequest {
  return {
    system: 'System prompt',
    messages: [{ role: 'user', content: 'Xin chào' }],
    temperature: 0.2,
    maxOutputTokens: 700,
    signal: new AbortController().signal,
    ...overrides,
  };
}

function createSpyMetrics(): {
  sink: MetricsSink;
  calls: LlmMetricsEvent[];
  transitions: CircuitTransitionEvent[];
} {
  const calls: LlmMetricsEvent[] = [];
  const transitions: CircuitTransitionEvent[] = [];
  return {
    calls,
    transitions,
    sink: {
      recordLlmCall: (e) => calls.push(e),
      recordCircuitTransition: (e) => transitions.push(e),
    },
  };
}

describe('LlmConfigSchema, LlmRegistry, LlmRouter & ResilientLlm', () => {
  it('từ chối model="__SET_ME__", thiếu model hoặc provider chưa đăng ký', () => {
    expect(() =>
      parseSiteLlmConfig(
        { primary: { provider: 'gemini', model: '__SET_ME__' }, fallback: null },
        'sk_test_local',
      ),
    ).toThrow(LlmConfigError);

    expect(() =>
      parseSiteLlmConfig({ primary: { provider: 'gemini', model: '' } }, 'sk_test_local'),
    ).toThrow(LlmConfigError);

    const registry = new LlmRegistry();
    expect(() =>
      registry.create('unknown_provider', { model: 'm1', perCallTimeoutMs: 5000 }),
    ).toThrow(LlmConfigError);
  });

  it('đổi nhà cung cấp/model chỉ bằng thay đổi sites.llm_config', async () => {
    const providerA = new FakeLlmProvider({ name: 'provider_a', script: [{ text: 'from A' }] });
    const providerB = new FakeLlmProvider({ name: 'provider_b', script: [{ text: 'from B' }] });

    const registry = new LlmRegistry()
      .register('provider_a', () => providerA)
      .register('provider_b', () => providerB);

    const router = new LlmRouter({
      registry,
      circuitBreaker: new CircuitBreaker(),
      sleepFn: async () => undefined,
    });

    const resA = await router
      .forSite({ primary: { provider: 'provider_a', model: 'model-a-1' } })
      .generate(makeReq());
    expect(resA.text).toBe('from A');
    expect(resA.model).toBe('model-a-1');

    const resB = await router
      .forSite({ primary: { provider: 'provider_b', model: 'model-b-2' } })
      .generate(makeReq());
    expect(resB.text).toBe('from B');
    expect(resB.model).toBe('model-b-2');
  });

  it('retry 1 lần khi lỗi retryable rồi thành công', async () => {
    const clock = new FakeClock(1_000_000);
    const primary = new FakeLlmProvider({
      name: 'primary',
      script: [{ error: { code: 'RATE_LIMIT', retryable: true } }, { text: 'recovered on retry' }],
    });
    const registry = new LlmRegistry().register('primary', () => primary);
    const metrics = createSpyMetrics();
    const slept: number[] = [];

    const router = new LlmRouter({
      registry,
      circuitBreaker: new CircuitBreaker({ clock, metrics: metrics.sink }),
      clock,
      metrics: metrics.sink,
      randomFn: () => 0.5, // jitter = 200 + 150 = 350ms
      sleepFn: async (ms) => {
        slept.push(ms);
        clock.advance(ms);
      },
    });

    const res = await router
      .forSite({ primary: { provider: 'primary', model: 'm1' } })
      .generate(makeReq(), { deadlineAt: clock.now().getTime() + 18_000 });

    expect(res.text).toBe('recovered on retry');
    expect(primary.requests).toHaveLength(2);
    expect(slept).toHaveLength(1);
    expect(slept[0]).toBeGreaterThanOrEqual(200);
    expect(slept[0]).toBeLessThanOrEqual(500);
  });

  it('hết retry ở primary -> chuyển fallback; cả hai đều lỗi -> ném LLMError kèm cause', async () => {
    const clock = new FakeClock(2_000_000);
    const primary = new FakeLlmProvider({
      name: 'primary',
      script: [
        { error: { code: 'UPSTREAM', retryable: true } },
        { error: { code: 'UPSTREAM', retryable: true } },
      ],
    });
    const fallback = new FakeLlmProvider({
      name: 'fallback',
      script: [{ text: 'from fallback' }],
    });
    const registry = new LlmRegistry()
      .register('primary', () => primary)
      .register('fallback', () => fallback);

    const router = new LlmRouter({
      registry,
      circuitBreaker: new CircuitBreaker({ clock }),
      clock,
      sleepFn: async () => undefined,
    });

    const site = router.forSite({
      primary: { provider: 'primary', model: 'p-1' },
      fallback: { provider: 'fallback', model: 'f-1' },
    });

    const ok = await site.generate(makeReq(), { deadlineAt: clock.now().getTime() + 18_000 });
    expect(ok.text).toBe('from fallback');
    expect(primary.requests).toHaveLength(2);
    expect(fallback.requests).toHaveLength(1);

    // Trường hợp cả primary và fallback đều lỗi
    primary.enqueue(
      { error: { code: 'UPSTREAM', retryable: true } },
      { error: { code: 'UPSTREAM', retryable: true } },
    );
    fallback.enqueue(
      { error: { code: 'RATE_LIMIT', retryable: true } },
      { error: { code: 'RATE_LIMIT', retryable: true } },
    );

    let thrown: unknown;
    try {
      await site.generate(makeReq(), { deadlineAt: clock.now().getTime() + 18_000 });
    } catch (e) {
      thrown = e;
    }

    expect(thrown).toBeInstanceOf(LLMError);
    expect((thrown as LLMError).code).toBe('RATE_LIMIT');
    const cause = (thrown as Error & { cause?: unknown[] }).cause;
    expect(Array.isArray(cause)).toBe(true);
    expect(cause?.length).toBeGreaterThanOrEqual(4);
  });

  it('ngắt mạch mở sau 5 lỗi retryable trong 60s, bỏ qua primary (0 lời gọi mạng), half-open sau 60s và đóng lại khi thành công', async () => {
    const clock = new FakeClock(3_000_000);
    const metrics = createSpyMetrics();
    const breaker = new CircuitBreaker({
      failureThreshold: 5,
      windowMs: 60_000,
      openDurationMs: 60_000,
      clock,
      metrics: metrics.sink,
    });

    let primaryCalls = 0;
    const primary = new FakeLlmProvider({
      name: 'primary',
      handler: () => {
        primaryCalls += 1;
        return { error: { code: 'UPSTREAM', retryable: true } };
      },
    });
    const fallback = new FakeLlmProvider({
      name: 'fallback',
      handler: () => ({ text: 'fallback ok' }),
    });

    const registry = new LlmRegistry()
      .register('primary', () => primary)
      .register('fallback', () => fallback);

    const router = new LlmRouter({
      registry,
      circuitBreaker: breaker,
      clock,
      metrics: metrics.sink,
      sleepFn: async () => undefined,
    });

    const site = router.forSite({
      primary: { provider: 'primary', model: 'm-cb' },
      fallback: { provider: 'fallback', model: 'f-cb' },
    });

    // 3 lần gọi (mỗi lần 2 attempt ở primary = 6 lỗi -> mở mạch ở lỗi thứ 5)
    await site.generate(makeReq(), { deadlineAt: clock.now().getTime() + 18_000 });
    await site.generate(makeReq(), { deadlineAt: clock.now().getTime() + 18_000 });
    await site.generate(makeReq(), { deadlineAt: clock.now().getTime() + 18_000 });

    expect(breaker.getState('primary:m-cb')).toBe('open');
    const callsBeforeOpenSkip = primaryCalls;

    // Gọi thêm khi mạch đang mở -> primaryCalls KHÔNG tăng (0 lời gọi mạng tới primary)
    const skippedRes = await site.generate(makeReq(), {
      deadlineAt: clock.now().getTime() + 18_000,
    });
    expect(skippedRes.text).toBe('fallback ok');
    expect(primaryCalls).toBe(callsBeforeOpenSkip);
    expect(metrics.calls.some((c) => c.outcome === 'circuit_open')).toBe(true);

    // Tua thời gian 60s -> half-open; cho primary thành công -> đóng mạch lại
    clock.advance(60_000);
    expect(breaker.getState('primary:m-cb')).toBe('half-open');

    primary.enqueue({ text: 'primary recovered' });
    const recovered = await site.generate(makeReq(), {
      deadlineAt: clock.now().getTime() + 18_000,
    });
    expect(recovered.text).toBe('primary recovered');
    expect(breaker.getState('primary:m-cb')).toBe('closed');
    expect(metrics.transitions.map((t) => `${t.from}->${t.to}`)).toEqual([
      'closed->open',
      'open->half-open',
      'half-open->closed',
    ]);
  });

  it('lỗi không retryable (BLOCKED/4xx) KHÔNG làm mở mạch ngắt', async () => {
    const clock = new FakeClock(4_000_000);
    const breaker = new CircuitBreaker({ failureThreshold: 5, clock });
    const primary = new FakeLlmProvider({
      name: 'primary',
      handler: () => ({ error: { code: 'BLOCKED', retryable: false } }),
    });
    const registry = new LlmRegistry().register('primary', () => primary);
    const router = new LlmRouter({ registry, circuitBreaker: breaker, clock });
    const site = router.forSite({ primary: { provider: 'primary', model: 'm-non-retry' } });

    for (let i = 0; i < 6; i++) {
      await expect(
        site.generate(makeReq(), { deadlineAt: clock.now().getTime() + 18_000 }),
      ).rejects.toMatchObject({ code: 'BLOCKED' });
    }
    expect(breaker.getState('primary:m-non-retry')).toBe('closed');
  });

  it('ngân sách thời gian: còn 1.000 ms (< 1.500 ms) -> KHÔNG gọi provider, ném TIMEOUT ngay', async () => {
    const clock = new FakeClock(5_000_000);
    const primary = new FakeLlmProvider({ name: 'primary', script: [{ text: 'should not run' }] });
    const registry = new LlmRegistry().register('primary', () => primary);
    const router = new LlmRouter({
      registry,
      circuitBreaker: new CircuitBreaker({ clock }),
      clock,
    });

    await expect(
      router
        .forSite({ primary: { provider: 'primary', model: 'm-budget' } })
        .generate(makeReq(), { deadlineAt: clock.now().getTime() + 1_000 }),
    ).rejects.toMatchObject({
      code: 'TIMEOUT',
      retryable: false,
    });

    expect(primary.requests).toHaveLength(0);
  });

  it('half-open gặp lỗi retryable sẽ mở lại mạch ngay và chặn request đồng thời thứ hai', () => {
    const clock = new FakeClock(6_000_000);
    const breaker = new CircuitBreaker({
      failureThreshold: 2,
      windowMs: 60_000,
      openDurationMs: 60_000,
      clock,
    });

    breaker.recordRetryableFailure('g:m1');
    breaker.recordRetryableFailure('g:m1');
    expect(breaker.getState('g:m1')).toBe('open');
    expect(breaker.allowRequest('g:m1')).toBe(false);

    clock.advance(60_000);
    expect(breaker.allowRequest('g:m1')).toBe(true); // 1 probe
    expect(breaker.allowRequest('g:m1')).toBe(false); // chặn probe thứ 2 đồng thời

    breaker.recordRetryableFailure('g:m1');
    expect(breaker.getState('g:m1')).toBe('open');
  });

  it('chuyển sang fallback khi primary gặp LlmConfigError và hủy ngay khi AbortSignal abort', async () => {
    const clock = new FakeClock(7_000_000);
    const fallback = new FakeLlmProvider({ name: 'fallback', script: [{ text: 'fallback ok' }] });
    const registry = new LlmRegistry()
      .register('bad_auth', () => ({
        name: 'bad_auth',
        generate: async () => {
          throw new LlmConfigError('401 bad key');
        },
      }))
      .register('fallback', () => fallback);

    const router = new LlmRouter({
      registry,
      circuitBreaker: new CircuitBreaker({ clock }),
      clock,
    });

    const site = router.forSite({
      primary: { provider: 'bad_auth', model: 'm1' },
      fallback: { provider: 'fallback', model: 'f1' },
    });
    const res = await site.generate(makeReq(), { deadlineAt: clock.now().getTime() + 18_000 });
    expect(res.text).toBe('fallback ok');

    const aborted = new AbortController();
    aborted.abort();
    await expect(
      site.generate(makeReq({ signal: aborted.signal }), {
        deadlineAt: clock.now().getTime() + 18_000,
      }),
    ).rejects.toMatchObject({ code: 'ABORTED', retryable: false });
  });
});
