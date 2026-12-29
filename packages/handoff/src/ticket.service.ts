import {
  HANDOFF_MAX_PER_CUSTOMER_PER_HOUR,
  HANDOFF_MERGE_WINDOW_MIN,
  type Clock,
  type CreateTicketInput,
  type CreateTicketResult,
  type HandoffService,
  type Tx,
} from '@app/shared-types';
import { maskPii, sha256Hex } from '@app/core-utils';
import { foldText, truncate } from './text';

const MS_PER_MIN = 60_000;
const MAX_MERGED_QUESTIONS = 5;
const MAX_QUESTION_CHARS = 1_000;
const MERGED_PREFIX = 'Câu hỏi thêm: ';
const FORBIDDEN_SNAPSHOT_KEY = /^(?:phone|email)|_(?:enc|hash|last4)$/i;

export interface TicketServiceOptions {
  clock: Clock;
  mergeWindowMin?: number | undefined;
  maxPerCustomerPerHour?: number | undefined;
}

function cleanSnapshot(value: unknown): unknown {
  if (typeof value === 'string') return maskPii(value);
  if (Array.isArray(value)) return value.map(cleanSnapshot);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !FORBIDDEN_SNAPSHOT_KEY.test(key))
        .map(([key, val]) => [key, cleanSnapshot(val)]),
    );
  }
  return value;
}

/**
 * Creates tickets when the AI cannot answer. Everything runs in the caller's transaction, so the
 * ticket, its outbox event and the chat messages are saved together or not at all.
 * Which channel is notified is decided later by the worker, from `sites.handoff_config.channels`.
 */
export class TicketService implements HandoffService {
  private readonly clock: Clock;
  private readonly mergeWindowMs: number;
  private readonly maxPerHour: number;

  constructor(options: TicketServiceOptions) {
    this.clock = options.clock;
    this.mergeWindowMs = (options.mergeWindowMin ?? HANDOFF_MERGE_WINDOW_MIN) * MS_PER_MIN;
    this.maxPerHour = options.maxPerCustomerPerHour ?? HANDOFF_MAX_PER_CUSTOMER_PER_HOUR;
  }

  async createTicket(tx: Tx, input: CreateTicketInput): Promise<CreateTicketResult> {
    const nowMs = this.clock.now().getTime();
    const now = new Date(nowMs);
    const question = truncate(maskPii(input.question).trim(), MAX_QUESTION_CHARS);
    const bucket = Math.floor(nowMs / (10 * MS_PER_MIN));
    const idempotencyKey = sha256Hex(`${input.sessionId}|${foldText(input.question)}|${bucket}`);
    const priority = input.priority ?? 2;

    // One customer at a time: otherwise parallel messages could pass the merge and hourly checks
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `handoff:${input.customerId}`,
    ]);

    const same = await tx.query<{ id: string; ticket_no: string }>(
      `SELECT id, ticket_no FROM handoff_tickets WHERE idempotency_key = $1`,
      [idempotencyKey],
    );
    if (same.rows[0]) return toResult(same.rows[0], 'duplicate');

    const open = await tx.query<{ id: string; ticket_no: string; summary: string | null }>(
      `SELECT id, ticket_no, summary FROM handoff_tickets
       WHERE customer_id = $1
         AND status IN ('pending','notifying','sent','escalated')
         AND created_at > $2
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [input.customerId, new Date(nowMs - this.mergeWindowMs)],
    );
    const openTicket = open.rows[0];
    if (openTicket) {
      const summary = openTicket.summary ?? '';
      // The ticket's own question counts as the first one
      const merged = summary.split(MERGED_PREFIX).length;
      const nextSummary =
        merged < MAX_MERGED_QUESTIONS
          ? [summary, `${MERGED_PREFIX}${question}`].filter(Boolean).join('\n')
          : summary;
      await tx.query(
        `UPDATE handoff_tickets
         SET summary = NULLIF($2, ''), priority = LEAST(priority, $3::smallint)
         WHERE id = $1`,
        [openTicket.id, nextSummary, priority],
      );
      return toResult(openTicket, 'merged');
    }

    const recent = await tx.query<{ count: string }>(
      `SELECT count(*) AS count FROM handoff_tickets WHERE customer_id = $1 AND created_at > $2`,
      [input.customerId, new Date(nowMs - 60 * MS_PER_MIN)],
    );
    if (Number(recent.rows[0]?.count ?? 0) >= this.maxPerHour) {
      return { ticketId: null, ticketNo: null, outcome: 'rate_limited' };
    }

    const inserted = await tx.query<{ id: string; ticket_no: string }>(
      `INSERT INTO handoff_tickets
         (customer_id, session_id, message_id, site_id, project_id, question, summary,
          customer_snapshot, reason, priority, idempotency_key, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12)
       RETURNING id, ticket_no`,
      [
        input.customerId,
        input.sessionId,
        input.messageId ?? null,
        input.siteId,
        input.projectId ?? null,
        question,
        input.summary ? maskPii(input.summary) : null,
        JSON.stringify(cleanSnapshot(input.snapshot)),
        input.reason,
        priority,
        idempotencyKey,
        now,
      ],
    );
    const ticket = inserted.rows[0];
    if (!ticket) throw new Error('Ticket insert returned no row');

    await tx.query(
      `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, next_attempt_at)
       VALUES ('handoff.notify', 'handoff_tickets', $1, $2)`,
      [ticket.id, now],
    );
    return toResult(ticket, 'created');
  }
}

function toResult(
  row: { id: string; ticket_no: string },
  outcome: CreateTicketResult['outcome'],
): CreateTicketResult {
  return { ticketId: row.id, ticketNo: Number(row.ticket_no), outcome };
}
