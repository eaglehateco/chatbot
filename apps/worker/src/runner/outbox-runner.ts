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
/** Stale-lock recovery, lock refresh and the backlog metric run at most this often in the loop */
const MAX_MAINTENANCE_INTERVAL_MS = 30_000;
/** Last part of the shutdown budget, given to handlers after the abort signal fires */
const MAX_ABORT_GRACE_MS = 2_000;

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
  /** Ends the current pause of the background loop early */
  private wake: (() => void) | null = null;
  private readonly inFlight = new Map<number, Promise<void>>();
  private readonly dispatching = new Set<Promise<unknown>>();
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
           WHERE id = $1 AND status = 'processing'`,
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
           WHERE id = $1 AND status = 'processing'`,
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

  /** Keeps long-running handlers of this instance from being treated as orphans by anyone. */
  private async refreshInFlightLocks(): Promise<void> {
    if (this.inFlight.size === 0) return;
    await this.db.query(
      `UPDATE outbox_events SET locked_at = $2
       WHERE id = ANY($1::bigint[]) AND status = 'processing'`,
      [Array.from(this.inFlight.keys()), this.clock.now()],
    );
  }

  private async runMaintenance(): Promise<void> {
    await this.refreshInFlightLocks();
    await this.recoverStaleLocks();
    await this.updateOldestPendingMetric();
  }

  /** Gives back events that were claimed while `stop()` was being called, without running them. */
  private async releaseClaimed(events: readonly OutboxEventRow[]): Promise<void> {
    if (events.length === 0) return;
    await this.db.query(
      `UPDATE outbox_events SET status = 'pending', locked_at = NULL
       WHERE id = ANY($1::bigint[]) AND status = 'processing'`,
      [events.map((ev) => ev.id)],
    );
  }

  /** Claims events for the free slots and starts their handlers without waiting for them. */
  private async dispatch(): Promise<{ limit: number; tasks: Promise<void>[] }> {
    const limit = Math.min(this.batchSize, this.concurrency - this.inFlight.size);
    if (this.stopping || limit <= 0) return { limit, tasks: [] };

    const claimed = await this.claimBatch(limit);
    if (this.stopping) {
      await this.releaseClaimed(claimed);
      return { limit, tasks: [] };
    }

    const tasks = claimed.map((ev) => {
      const task = this.processEvent(ev)
        .catch((err: unknown) => {
          // Only the status write can fail here; the event is recovered after lockTimeout
          this.logger.error(
            { eventId: ev.id, error: sanitizeLastError(err) },
            'Failed to record outbox event result',
          );
        })
        .finally(() => {
          this.inFlight.delete(ev.id);
        });
      this.inFlight.set(ev.id, task);
      return task;
    });
    return { limit, tasks };
  }

  private trackDispatch(): Promise<{ limit: number; tasks: Promise<void>[] }> {
    const current = this.dispatch().finally(() => {
      this.dispatching.delete(current);
    });
    this.dispatching.add(current);
    return current;
  }

  /**
   * Executes one poll cycle: recovers stale locks, claims up to available concurrency slots,
   * and awaits completion of the claimed batch. Returns number of events claimed.
   * Used by `drain()`; the background loop does not wait for the batch.
   */
  async pollOnce(): Promise<number> {
    if (this.stopping) return 0;
    await this.runMaintenance();
    const { tasks } = await this.trackDispatch();
    await Promise.all(tasks);
    return tasks.length;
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

  /** Resolves after `ms`, or as soon as `stop()` is called. */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.wake?.(), ms);
      timer.unref();
      this.wake = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve();
      };
    });
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopping = false;
    this.abortController = new AbortController();
    void this.runLoop();
  }

  /**
   * Background loop. A slow handler only occupies its own slot: other slots keep polling, and a
   * backlog is claimed as soon as a slot frees up instead of once per `pollIntervalMs`.
   */
  private async runLoop(): Promise<void> {
    const maintenanceIntervalMs = Math.min(MAX_MAINTENANCE_INTERVAL_MS, this.lockTimeoutMs / 4);
    let lastMaintenanceMs = Number.NEGATIVE_INFINITY;

    while (!this.stopping) {
      let hasMore = false;
      try {
        if (Date.now() - lastMaintenanceMs >= maintenanceIntervalMs) {
          await this.runMaintenance();
          lastMaintenanceMs = Date.now();
        }
        const { limit, tasks } = await this.trackDispatch();
        hasMore = limit > 0 && tasks.length === limit;
      } catch (err) {
        this.logger.error({ error: sanitizeLastError(err) }, 'Outbox poll cycle failed');
      }
      if (this.stopping) return;

      if (this.inFlight.size >= this.concurrency) {
        const pause = this.sleep(this.pollIntervalMs);
        await Promise.race([pause, ...this.inFlight.values()]);
        this.wake?.();
      } else if (!hasMore) {
        await this.sleep(this.pollIntervalMs);
      }
    }
  }

  /**
   * Graceful shutdown: stops claiming, waits for in-flight handlers, aborts them shortly before
   * `shutdownTimeoutMs` (default 25s) and always returns within that budget. Handlers that ignore
   * the abort signal stay `processing` and are recovered after `lockTimeoutMs`.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    this.running = false;
    this.wake?.();

    const graceMs = Math.min(MAX_ABORT_GRACE_MS, this.shutdownTimeoutMs * 0.2);
    if (await this.waitForIdle(this.shutdownTimeoutMs - graceMs)) return;

    this.logger.warn(
      { remaining: this.inFlight.size, timeoutMs: this.shutdownTimeoutMs },
      'Graceful shutdown timeout reached; aborting in-flight handlers',
    );
    this.abortController.abort();
    if (!(await this.waitForIdle(graceMs))) {
      this.logger.error(
        { eventIds: Array.from(this.inFlight.keys()) },
        'Handlers ignored the abort signal; leaving their events to stale-lock recovery',
      );
    }
  }

  /** Returns true once no claim or handler is running, false if `timeoutMs` passes first. */
  private async waitForIdle(timeoutMs: number): Promise<boolean> {
    const idle = async (): Promise<true> => {
      await Promise.allSettled(Array.from(this.dispatching));
      await Promise.allSettled(Array.from(this.inFlight.values()));
      return true;
    };
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    });
    try {
      return await Promise.race([idle(), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
