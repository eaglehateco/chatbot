import type { Logger } from 'pino';
import type { Clock, Db } from '@app/shared-types';
import { maskPii } from '@app/core-utils';
import { NoopMetricsSink, type MetricsSink } from './metrics';

/** Default backoff schedule: 10s, 30s, 2m, 10m, 30m, 1h, 2h, 6h */
export const DEFAULT_BACKOFF_MS: readonly number[] = [
  10_000, 30_000, 120_000, 600_000, 1_800_000, 3_600_000, 7_200_000, 21_600_000,
];

const DEFAULT_POLL_INTERVAL_MS = 1_000;
const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_LOCK_TIMEOUT_MS = 5 * 60 * 1_000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 25_000;
const DEFAULT_JITTER_RATIO = 0.1;
const MAX_LAST_ERROR_CHARS = 2_000;

export interface OutboxEventRow {
  id: number;
  eventType: string;
  aggregateType: string;
  aggregateId: string | null;
  payload: Record<string, unknown>;
  status: 'pending' | 'processing' | 'done' | 'failed' | 'dead';
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: Date;
  lockedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  processedAt: Date | null;
}

export interface HandlerContext {
  db: Db;
  clock: Clock;
  logger: Logger;
  signal: AbortSignal;
}

export type HandlerResult = void | { deferUntil: Date };

export type OutboxHandler = (event: OutboxEventRow, ctx: HandlerContext) => Promise<HandlerResult>;

export interface HandlerRegistrationOptions {
  backoffMs?: readonly number[] | undefined;
}

export interface OutboxRunnerOptions {
  db: Db;
  clock?: Clock | undefined;
  logger: Logger;
  metrics?: MetricsSink | undefined;
  pollIntervalMs?: number | undefined;
  batchSize?: number | undefined;
  concurrency?: number | undefined;
  lockTimeoutMs?: number | undefined;
  shutdownTimeoutMs?: number | undefined;
  jitterRatio?: number | undefined;
  randomFn?: (() => number) | undefined;
}

interface RawOutboxRow {
  id: string | number;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string | null;
  payload: Record<string, unknown> | null;
  status: OutboxEventRow['status'];
  attempts: number;
  max_attempts: number;
  next_attempt_at: Date | string;
  locked_at: Date | string | null;
  last_error: string | null;
  created_at: Date | string;
  processed_at: Date | string | null;
}

function toDate(val: Date | string): Date {
  return val instanceof Date ? val : new Date(val);
}

function mapRow(raw: RawOutboxRow): OutboxEventRow {
  return {
    id: Number(raw.id),
    eventType: raw.event_type,
    aggregateType: raw.aggregate_type,
    aggregateId: raw.aggregate_id,
    payload: raw.payload ?? {},
    status: raw.status,
    attempts: Number(raw.attempts),
    maxAttempts: Number(raw.max_attempts),
    nextAttemptAt: toDate(raw.next_attempt_at),
    lockedAt: raw.locked_at ? toDate(raw.locked_at) : null,
    lastError: raw.last_error,
    createdAt: toDate(raw.created_at),
    processedAt: raw.processed_at ? toDate(raw.processed_at) : null,
  };
}

export function sanitizeLastError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const masked = maskPii(raw).replace(/\/\/[^/\s@]+@/g, '//***@');
  if (masked.length <= MAX_LAST_ERROR_CHARS) {
    return masked;
  }
  return masked.slice(0, MAX_LAST_ERROR_CHARS);
}

export function computeBackoffDelayMs(
  attemptNumber: number,
  schedule: readonly number[] = DEFAULT_BACKOFF_MS,
  jitterRatio: number = DEFAULT_JITTER_RATIO,
  randomFn: () => number = Math.random,
): number {
  const idx = Math.max(0, Math.min(attemptNumber - 1, schedule.length - 1));
  const base = schedule[idx] ?? DEFAULT_BACKOFF_MS[DEFAULT_BACKOFF_MS.length - 1] ?? 10_000;
  if (jitterRatio <= 0) return base;
  // randomFn() in [0, 1) -> multiplier in [1 - jitterRatio, 1 + jitterRatio]
  const factor = 1 + (randomFn() * 2 - 1) * jitterRatio;
  return Math.max(1, Math.round(base * factor));
}

const SYSTEM_CLOCK: Clock = { now: () => new Date() };

export class OutboxRunner {
  private readonly db: Db;
  private readonly clock: Clock;
  private readonly logger: Logger;
  private readonly metrics: MetricsSink;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly concurrency: number;
  private readonly lockTimeoutMs: number;
  private readonly shutdownTimeoutMs: number;
  private readonly jitterRatio: number;
  private readonly randomFn: () => number;

  private readonly handlers = new Map<
    string,
    { handler: OutboxHandler; backoffMs: readonly number[] }
  >();

  private running = false;
  private stopping = false;
  private pollTimer: NodeJS.Timeout | null = null;
  private readonly inFlight = new Set<Promise<void>>();
  private abortController = new AbortController();

  constructor(options: OutboxRunnerOptions) {
    this.db = options.db;
    this.clock = options.clock ?? SYSTEM_CLOCK;
    this.logger = options.logger;
    this.metrics = options.metrics ?? new NoopMetricsSink();
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    this.concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
    this.lockTimeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
    this.jitterRatio = options.jitterRatio ?? DEFAULT_JITTER_RATIO;
    this.randomFn = options.randomFn ?? Math.random;
  }

  registerHandler(
    eventType: string,
    handler: OutboxHandler,
    opts?: HandlerRegistrationOptions,
  ): void {
    this.handlers.set(eventType, {
      handler,
      backoffMs: opts?.backoffMs ?? DEFAULT_BACKOFF_MS,
    });
  }

  /**
   * Recovers orphaned events stuck in `processing` longer than `lockTimeoutMs`.
   */
  async recoverStaleLocks(): Promise<number> {
    const cutoff = new Date(this.clock.now().getTime() - this.lockTimeoutMs);
    const res = await this.db.query<{ id: string; event_type: string }>(
      `UPDATE outbox_events
       SET status = 'pending', locked_at = NULL
       WHERE status = 'processing' AND locked_at IS NOT NULL AND locked_at <= $1
       RETURNING id, event_type`,
      [cutoff],
    );
    for (const row of res.rows) {
      this.metrics.incrementEvent(row.event_type, 'recovered');
    }
    if (res.rows.length > 0) {
      this.logger.warn(
        { count: res.rows.length, cutoff: cutoff.toISOString() },
        'Recovered stale processing outbox events',
      );
    }
    return res.rows.length;
  }

  /**
   * Atomically claims up to `limit` ready events using `FOR UPDATE SKIP LOCKED`
   * so multiple concurrent workers never pick the same event.
   */
  async claimBatch(limit: number): Promise<OutboxEventRow[]> {
    const eventTypes = Array.from(this.handlers.keys());
    if (eventTypes.length === 0 || limit <= 0) return [];

    const now = this.clock.now();
    const res = await this.db.query<RawOutboxRow>(
      `WITH claimed AS (
         SELECT id
         FROM outbox_events
         WHERE event_type = ANY($1::text[])
           AND status IN ('pending', 'failed')
           AND next_attempt_at <= $2
         ORDER BY id ASC
         LIMIT $3
         FOR UPDATE SKIP LOCKED
       )
       UPDATE outbox_events o
       SET status = 'processing', locked_at = $2
       FROM claimed
       WHERE o.id = claimed.id
       RETURNING o.*`,
      [eventTypes, now, limit],
    );

    const events = res.rows.map(mapRow);
    for (const ev of events) {
      this.metrics.incrementEvent(ev.eventType, 'claimed');
    }
    return events;
  }

  private async updateOldestPendingMetric(): Promise<void> {
    try {
      const res = await this.db.query<{ oldest: Date | string | null }>(
        `SELECT min(created_at) AS oldest
         FROM outbox_events
         WHERE status IN ('pending', 'failed')`,
      );
      const oldest = res.rows[0]?.oldest;
      if (!oldest) {
        this.metrics.setOldestPendingAgeSec(0);
      } else {
        const ageSec = Math.max(0, (this.clock.now().getTime() - toDate(oldest).getTime()) / 1000);
        this.metrics.setOldestPendingAgeSec(ageSec);
      }
    } catch {
      // Metrics refresh must never disrupt event processing
    }
  }

  private async processEvent(event: OutboxEventRow): Promise<void> {
    const registration = this.handlers.get(event.eventType);
    if (!registration) {
      this.logger.error({ eventId: event.id, eventType: event.eventType }, 'No handler registered');
      return;
    }

    const startMs = Date.now();
    try {
      const result = await registration.handler(event, {
        db: this.db,
        clock: this.clock,
        logger: this.logger,
        signal: this.abortController.signal,
      });

      this.metrics.observeHandlerDurationMs(event.eventType, Date.now() - startMs);

      if (result && typeof result === 'object' && 'deferUntil' in result) {
        await this.db.query(
          `UPDATE outbox_events
           SET status = 'pending', locked_at = NULL, next_attempt_at = $2
           WHERE id = $1 AND status = 'processing'`,
          [event.id, result.deferUntil],
        );
        this.metrics.incrementEvent(event.eventType, 'deferred');
        return;
      }

      const now = this.clock.now();
      await this.db.query(
        `UPDATE outbox_events
         SET status = 'done', processed_at = $2, locked_at = NULL
         WHERE id = $1 AND status = 'processing'`,
        [event.id, now],
      );
      this.metrics.incrementEvent(event.eventType, 'done');
    } catch (err) {
      this.metrics.observeHandlerDurationMs(event.eventType, Date.now() - startMs);
      const safeError = sanitizeLastError(err);
      const nextAttempts = event.attempts + 1;
      const now = this.clock.now();

      if (nextAttempts >= event.maxAttempts) {
        await this.db.query(
          `UPDATE outbox_events
           SET status = 'dead', attempts = $2, last_error = $3, locked_at = NULL
           WHERE id = $1`,
          [event.id, nextAttempts, safeError],
        );
        this.metrics.incrementEvent(event.eventType, 'dead');
        this.logger.error(
          {
            eventId: event.id,
            eventType: event.eventType,
            attempts: nextAttempts,
            maxAttempts: event.maxAttempts,
            error: safeError,
          },
          'Outbox event moved to dead letter status',
        );
      } else {
        const delayMs = computeBackoffDelayMs(
          nextAttempts,
          registration.backoffMs,
          this.jitterRatio,
          this.randomFn,
        );
        const nextAttemptAt = new Date(now.getTime() + delayMs);
        await this.db.query(
          `UPDATE outbox_events
           SET status = 'failed', attempts = $2, next_attempt_at = $3, last_error = $4, locked_at = NULL
           WHERE id = $1`,
          [event.id, nextAttempts, nextAttemptAt, safeError],
        );
        this.metrics.incrementEvent(event.eventType, 'failed');
        this.logger.warn(
          {
            eventId: event.id,
            eventType: event.eventType,
            attempts: nextAttempts,
            nextAttemptAt: nextAttemptAt.toISOString(),
            error: safeError,
          },
          'Outbox event failed; scheduled retry with backoff',
        );
      }
    }
  }

  /**
   * Executes one poll cycle: recovers stale locks, claims up to available concurrency slots,
   * and awaits completion of the claimed batch. Returns number of events claimed.
   */
  async pollOnce(): Promise<number> {
    if (this.stopping) return 0;

    await this.recoverStaleLocks();
    const availableSlots = Math.max(0, this.concurrency - this.inFlight.size);
    const limit = Math.min(this.batchSize, availableSlots);
    if (limit <= 0) return 0;

    const claimed = await this.claimBatch(limit);
    await this.updateOldestPendingMetric();

    if (claimed.length === 0) return 0;

    const tasks: Promise<void>[] = [];
    for (const ev of claimed) {
      const task = this.processEvent(ev).finally(() => {
        this.inFlight.delete(task);
      });
      this.inFlight.add(task);
      tasks.push(task);
    }

    await Promise.all(tasks);
    return claimed.length;
  }

  /**
   * Processes ready events repeatedly until none are immediately claimable (useful for tests/CLI).
   */
  async drain(maxCycles: number = 100): Promise<number> {
    let total = 0;
    for (let i = 0; i < maxCycles; i += 1) {
      const count = await this.pollOnce();
      total += count;
      if (count === 0) break;
    }
    return total;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopping = false;
    this.abortController = new AbortController();

    const loop = async (): Promise<void> => {
      if (!this.running || this.stopping) return;
      try {
        await this.pollOnce();
      } catch (err) {
        this.logger.error({ error: sanitizeLastError(err) }, 'Outbox poll cycle failed');
      }
      if (this.running && !this.stopping) {
        this.pollTimer = setTimeout(() => {
          void loop();
        }, this.pollIntervalMs);
        this.pollTimer.unref();
      }
    };

    void loop();
  }

  /**
   * Graceful shutdown: stops polling new events and waits up to `shutdownTimeoutMs` (default 25s)
   * for all in-flight handlers to finish before aborting remaining work.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    this.running = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }

    if (this.inFlight.size === 0) return;

    const waitAll = Promise.allSettled(Array.from(this.inFlight));
    let timeoutHandle: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timeoutHandle = setTimeout(() => resolve('timeout'), this.shutdownTimeoutMs);
    });

    const outcome = await Promise.race([waitAll.then(() => 'drained' as const), timeout]);
    if (timeoutHandle) clearTimeout(timeoutHandle);

    if (outcome === 'timeout') {
      this.logger.warn(
        { remaining: this.inFlight.size, timeoutMs: this.shutdownTimeoutMs },
        'Graceful shutdown timeout reached; aborting in-flight handlers',
      );
      this.abortController.abort();
      await Promise.allSettled(Array.from(this.inFlight));
    }
  }
}
