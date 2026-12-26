export type OutboxMetricOutcome = 'claimed' | 'done' | 'failed' | 'dead' | 'deferred' | 'recovered';

/**
 * Lightweight metrics sink abstraction for OutboxRunner.
 * T04 ships `NoopMetricsSink`; T13 plugs in the Prometheus registry implementation.
 */
export interface MetricsSink {
  incrementEvent(eventType: string, outcome: OutboxMetricOutcome, count?: number): void;
  observeHandlerDurationMs(eventType: string, durationMs: number): void;
  setOldestPendingAgeSec(ageSec: number): void;
}

export class NoopMetricsSink implements MetricsSink {
  incrementEvent(_eventType: string, _outcome: OutboxMetricOutcome, _count?: number): void {
    // intentionally no-op
  }

  observeHandlerDurationMs(_eventType: string, _durationMs: number): void {
    // intentionally no-op
  }

  setOldestPendingAgeSec(_ageSec: number): void {
    // intentionally no-op
  }
}
