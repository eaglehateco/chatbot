import type { Clock } from '@app/shared-types';
import {
  type CircuitState,
  type LlmLogger,
  type MetricsSink,
  NoopMetricsSink,
  noopLogger,
} from './metrics';

export interface CircuitRecord {
  state: CircuitState;
  /** Dấu thời gian (epoch ms) của các lỗi retryable trong cửa sổ trượt */
  failureTimestamps: number[];
  openedAt: number | null;
  halfOpenInFlight: boolean;
}

/** Giao diện lưu trạng thái mạch (mặc định bộ nhớ cho MVP, có thể thay bằng Redis). */
export interface CircuitBreakerStore {
  get(key: string): CircuitRecord | undefined;
  set(key: string, record: CircuitRecord): void;
}

export class InMemoryCircuitBreakerStore implements CircuitBreakerStore {
  private readonly records = new Map<string, CircuitRecord>();

  get(key: string): CircuitRecord | undefined {
    return this.records.get(key);
  }

  set(key: string, record: CircuitRecord): void {
    this.records.set(key, record);
  }
}

export interface CircuitBreakerOptions {
  /** Số lỗi retryable trong cửa sổ để mở mạch (mặc định 5) */
  failureThreshold?: number;
  /** Độ dài cửa sổ trượt tính lỗi (mặc định 60.000 ms) */
  windowMs?: number;
  /** Thời gian mạch mở trước khi thử half-open (mặc định 60.000 ms) */
  openDurationMs?: number;
  clock?: Clock;
  store?: CircuitBreakerStore;
  metrics?: MetricsSink;
  logger?: LlmLogger;
}

const systemClock: Clock = { now: () => new Date() };

/**
 * Ngắt mạch (Circuit Breaker) theo khóa `provider:model`.
 * Chỉ đếm lỗi retryable; bỏ qua ngay khi mạch mở; chuyển half-open sau openDurationMs.
 */
export class CircuitBreaker {
  private readonly failureThreshold: number;
  private readonly windowMs: number;
  private readonly openDurationMs: number;
  private readonly clock: Clock;
  private readonly store: CircuitBreakerStore;
  private readonly metrics: MetricsSink;
  private readonly logger: LlmLogger;

  constructor(opts: CircuitBreakerOptions = {}) {
    this.failureThreshold = opts.failureThreshold ?? 5;
    this.windowMs = opts.windowMs ?? 60_000;
    this.openDurationMs = opts.openDurationMs ?? 60_000;
    this.clock = opts.clock ?? systemClock;
    this.store = opts.store ?? new InMemoryCircuitBreakerStore();
    this.metrics = opts.metrics ?? new NoopMetricsSink();
    this.logger = opts.logger ?? noopLogger;
  }

  private getOrCreate(key: string): CircuitRecord {
    const existing = this.store.get(key);
    if (existing) return existing;
    const initial: CircuitRecord = {
      state: 'closed',
      failureTimestamps: [],
      openedAt: null,
      halfOpenInFlight: false,
    };
    this.store.set(key, initial);
    return initial;
  }

  private transition(key: string, record: CircuitRecord, next: CircuitState, nowMs: number): void {
    const prev = record.state;
    if (prev === next) return;
    record.state = next;
    const event = {
      key,
      from: prev,
      to: next,
      failureCount: record.failureTimestamps.length,
      timestamp: new Date(nowMs),
    };
    this.metrics.recordCircuitTransition(event);
    this.logger.warn(
      { circuitKey: key, from: prev, to: next, failureCount: event.failureCount },
      'LLM circuit breaker state changed',
    );
  }

  /** Kiểm tra có được phép gọi `key` ở thời điểm hiện tại hay không. */
  allowRequest(key: string): boolean {
    const nowMs = this.clock.now().getTime();
    const record = this.getOrCreate(key);

    if (record.state === 'closed') {
      return true;
    }

    if (record.state === 'open') {
      if (record.openedAt !== null && nowMs - record.openedAt >= this.openDurationMs) {
        this.transition(key, record, 'half-open', nowMs);
        record.halfOpenInFlight = true;
        this.store.set(key, record);
        return true;
      }
      return false;
    }

    // half-open: chỉ cho phép đúng 1 yêu cầu thăm dò đồng thời
    if (!record.halfOpenInFlight) {
      record.halfOpenInFlight = true;
      this.store.set(key, record);
      return true;
    }
    return false;
  }

  recordSuccess(key: string): void {
    const nowMs = this.clock.now().getTime();
    const record = this.getOrCreate(key);
    // closed: giữ nguyên lỗi trong cửa sổ trượt (lỗi xen kẽ thành công vẫn phải mở được mạch).
    // open: kết quả trễ của lời gọi bắt đầu trước khi mở mạch, không được tự đóng mạch.
    if (record.state !== 'half-open') return;

    record.failureTimestamps = [];
    record.openedAt = null;
    record.halfOpenInFlight = false;
    this.transition(key, record, 'closed', nowMs);
    this.store.set(key, record);
  }

  /** Chỉ gọi khi gặp lỗi retryable (429 / 5xx / timeout mạng). */
  recordRetryableFailure(key: string): void {
    const nowMs = this.clock.now().getTime();
    const record = this.getOrCreate(key);

    if (record.state === 'half-open') {
      record.halfOpenInFlight = false;
      record.openedAt = nowMs;
      record.failureTimestamps = [nowMs];
      this.transition(key, record, 'open', nowMs);
      this.store.set(key, record);
      return;
    }

    // Lỗi trễ khi mạch đã mở: không kéo dài thêm thời gian mở
    if (record.state === 'open') return;

    const cutoff = nowMs - this.windowMs;
    record.failureTimestamps = record.failureTimestamps.filter((ts) => ts >= cutoff);
    record.failureTimestamps.push(nowMs);

    if (record.failureTimestamps.length >= this.failureThreshold) {
      record.openedAt = nowMs;
      record.halfOpenInFlight = false;
      this.transition(key, record, 'open', nowMs);
    }

    this.store.set(key, record);
  }

  /** Nhả lượt thăm dò half-open nếu lời gọi thất bại vì lỗi không retryable (ví dụ 400/ABORTED). */
  releaseHalfOpenProbe(key: string): void {
    const record = this.store.get(key);
    if (record && record.state === 'half-open' && record.halfOpenInFlight) {
      record.halfOpenInFlight = false;
      this.store.set(key, record);
    }
  }

  getState(key: string): CircuitState {
    const nowMs = this.clock.now().getTime();
    const record = this.store.get(key);
    if (!record) return 'closed';
    if (
      record.state === 'open' &&
      record.openedAt !== null &&
      nowMs - record.openedAt >= this.openDurationMs
    ) {
      return 'half-open';
    }
    return record.state;
  }
}
