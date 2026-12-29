import type { HandoffReason, StaffChannel, TicketStatus, Tx } from '@app/shared-types';

const MS_PER_MIN = 60_000;

export interface TicketDetails {
  id: string;
  ticketNo: number;
  status: TicketStatus;
  reason: HandoffReason;
  priority: number;
  question: string;
  summary: string | null;
  projectId: string | null;
  projectName: string | null;
  customerName: string;
  phoneEnc: Buffer | null;
  emailEnc: Buffer | null;
  /** `sites.handoff_config`, unparsed */
  handoffConfig: unknown;
}

export interface StaffRecord {
  id: string;
  fullName: string;
  role: 'agent' | 'lead' | 'admin';
}

export interface Recipient {
  staffId: string;
  address: string;
}

export interface NotifiedStaff extends Recipient {
  channel: StaffChannel;
}

export type AcknowledgeResult =
  | { ok: true; ticketId: string }
  | {
      ok: false;
      reason: 'not_found' | 'already_taken' | 'already_resolved';
      takenBy: { staffId: string; fullName: string } | null;
    };

export type ResolveResult =
  | { ok: true; ticketId: string }
  | { ok: false; reason: 'not_found' | 'not_owner' | 'already_resolved' };

export interface TicketListItem {
  ticketNo: number;
  question: string;
  mine: boolean;
}

interface TicketRow {
  id: string;
  ticket_no: string;
  status: TicketStatus;
  reason: HandoffReason;
  priority: number;
  question: string;
  summary: string | null;
  project_id: string | null;
  project_name: string | null;
  customer_name: string;
  phone_enc: Buffer | null;
  email_enc: Buffer | null;
  handoff_config: unknown;
}

const PG_UNIQUE_VIOLATION = '23505';

/** Column names cannot be SQL parameters, so each channel has its own fixed statements. */
const STAFF_SQL: Record<
  StaffChannel,
  { findByAddress: string; link: string; recipients: string; extraRecipientParams: boolean }
> = {
  messenger: {
    findByAddress: `SELECT id, full_name, role FROM staff_members WHERE messenger_psid = $1 AND is_active`,
    link: `UPDATE staff_members
       SET messenger_psid = $1, link_code_hash = NULL, link_code_expires_at = NULL
       WHERE link_code_hash = $2 AND link_code_expires_at > $3 AND is_active
       RETURNING id, full_name, role`,
    recipients: recipientsSql('s.messenger_psid', 'AND s.messenger_window_expires_at > $4'),
    extraRecipientParams: true,
  },
  zalo_bot: {
    findByAddress: `SELECT id, full_name, role FROM staff_members WHERE zalo_chat_id = $1 AND is_active`,
    link: `UPDATE staff_members
       SET zalo_chat_id = $1, link_code_hash = NULL, link_code_expires_at = NULL
       WHERE link_code_hash = $2 AND link_code_expires_at > $3 AND is_active
       RETURNING id, full_name, role`,
    recipients: recipientsSql('s.zalo_chat_id', ''),
    extraRecipientParams: false,
  },
};

function recipientsSql(addressColumn: string, extraCondition: string): string {
  return `SELECT s.id AS staff_id, ${addressColumn} AS address
     FROM staff_members s
     WHERE s.is_active
       AND ${addressColumn} IS NOT NULL
       ${extraCondition}
       AND EXISTS (
         SELECT 1 FROM staff_shifts sh
         WHERE sh.staff_id = s.id AND sh.starts_at <= $1 AND sh.ends_at > $1
           AND (sh.project_id IS NULL OR $2::uuid IS NULL OR sh.project_id = $2::uuid)
       )
     ORDER BY (
       SELECT count(*) FROM handoff_tickets t
       WHERE t.assigned_staff_id = s.id AND t.status = 'acknowledged'
     ), s.created_at, s.id
     LIMIT $3`;
}

/** SQL for tickets and staff. Needs role app_worker. State changes are single atomic UPDATEs. */
export class TicketRepository {
  constructor(private readonly db: Tx) {}

  async loadTicket(ticketId: string): Promise<TicketDetails | null> {
    const res = await this.db.query<TicketRow>(
      `SELECT t.id, t.ticket_no, t.status, t.reason, t.priority, t.question, t.summary,
              t.project_id, p.name AS project_name, c.full_name AS customer_name,
              c.phone_enc, c.email_enc, s.handoff_config
       FROM handoff_tickets t
       JOIN customers c ON c.id = t.customer_id
       LEFT JOIN projects p ON p.id = t.project_id
       LEFT JOIN sites s ON s.id = t.site_id
       WHERE t.id = $1`,
      [ticketId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      ticketNo: Number(row.ticket_no),
      status: row.status,
      reason: row.reason,
      priority: row.priority,
      question: row.question,
      summary: row.summary,
      projectId: row.project_id,
      projectName: row.project_name,
      customerName: row.customer_name,
      phoneEnc: row.phone_enc,
      emailEnc: row.email_enc,
      handoffConfig: row.handoff_config,
    };
  }

  /** Active staff on shift, reachable on `channel`, the least busy first. */
  async findRecipients(input: {
    channel: StaffChannel;
    projectId: string | null;
    now: Date;
    limit: number;
    /** Messenger only: minutes that must remain in the 24-hour window */
    minWindowRemainingMin: number;
  }): Promise<Recipient[]> {
    const sql = STAFF_SQL[input.channel];
    const params: unknown[] = [input.now, input.projectId, input.limit];
    if (sql.extraRecipientParams) {
      params.push(new Date(input.now.getTime() + input.minWindowRemainingMin * MS_PER_MIN));
    }
    const res = await this.db.query<{ staff_id: string; address: string }>(sql.recipients, params);
    return res.rows.map((r) => ({ staffId: r.staff_id, address: r.address }));
  }

  async markNotifying(ticketId: string): Promise<void> {
    await this.db.query(
      `UPDATE handoff_tickets SET status = 'notifying'
       WHERE id = $1 AND status IN ('pending','failed')`,
      [ticketId],
    );
  }

  /** Never overrides a ticket that someone acknowledged while it was being sent. */
  async markSent(ticketId: string, now: Date): Promise<void> {
    await this.db.query(
      `UPDATE handoff_tickets
       SET status = CASE WHEN status IN ('pending','notifying','failed') THEN 'sent' ELSE status END,
           first_notified_at = COALESCE(first_notified_at, $2),
           attempts = attempts + 1
       WHERE id = $1`,
      [ticketId, now],
    );
  }

  async markSendFailed(ticketId: string, final: boolean): Promise<void> {
    await this.db.query(
      `UPDATE handoff_tickets
       SET status = CASE
             WHEN status = 'notifying' THEN CASE WHEN $2::boolean THEN 'failed' ELSE 'pending' END
             ELSE status
           END,
           attempts = attempts + 1
       WHERE id = $1`,
      [ticketId, final],
    );
  }

  /** Staff already reached, as `<channel>:<staffId>` (empty id = Messenger webhook mode). */
  async listSentKeys(ticketId: string): Promise<Set<string>> {
    const res = await this.db.query<{ channel: string; staff_id: string | null }>(
      `SELECT channel, staff_id FROM notification_deliveries
       WHERE ticket_id = $1 AND status = 'sent'`,
      [ticketId],
    );
    return new Set(res.rows.map((r) => deliveryKey(r.channel, r.staff_id)));
  }

  async recordDelivery(input: {
    ticketId: string;
    staffId: string | null;
    channel: StaffChannel;
    externalMsgId?: string | null | undefined;
    error?: { code: string; message: string } | undefined;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO notification_deliveries
         (ticket_id, staff_id, channel, status, external_msg_id, error_code, error_message)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        input.ticketId,
        input.staffId,
        input.channel,
        input.error ? 'failed' : 'sent',
        input.externalMsgId || null,
        input.error?.code ?? null,
        input.error?.message ?? null,
      ],
    );
  }

  async closeMessengerWindow(staffId: string, now: Date): Promise<void> {
    await this.db.query(`UPDATE staff_members SET messenger_window_expires_at = $2 WHERE id = $1`, [
      staffId,
      now,
    ]);
  }

  async refreshMessengerWindow(staffId: string, now: Date, windowHours: number): Promise<Date> {
    const expiresAt = new Date(now.getTime() + windowHours * 60 * MS_PER_MIN);
    await this.db.query(
      `UPDATE staff_members
       SET last_messenger_interaction_at = $2, messenger_window_expires_at = $3
       WHERE id = $1`,
      [staffId, now, expiresAt],
    );
    return expiresAt;
  }

  async findStaffByAddress(channel: StaffChannel, address: string): Promise<StaffRecord | null> {
    const res = await this.db.query<StaffRow>(STAFF_SQL[channel].findByAddress, [address]);
    return toStaff(res.rows[0]);
  }

  /** Uses up a one-time DANGKY code. Returns null when the code is wrong, expired or used. */
  async linkStaff(
    channel: StaffChannel,
    address: string,
    codeHash: Buffer,
    now: Date,
  ): Promise<StaffRecord | null> {
    try {
      const res = await this.db.query<StaffRow>(STAFF_SQL[channel].link, [address, codeHash, now]);
      return toStaff(res.rows[0]);
    } catch (err) {
      // The account already belongs to another (inactive) staff member
      if ((err as { code?: string }).code === PG_UNIQUE_VIOLATION) return null;
      throw err;
    }
  }

  /** One UPDATE decides the winner: with many callers at once, exactly one gets `ok: true`. */
  async acknowledge(ticketNo: number, staffId: string, now: Date): Promise<AcknowledgeResult> {
    const won = await this.db.query<{ id: string }>(
      `UPDATE handoff_tickets
       SET status = 'acknowledged', assigned_staff_id = $2, acknowledged_at = $3
       WHERE ticket_no = $1 AND assigned_staff_id IS NULL
         AND status IN ('pending','notifying','sent','escalated','failed')
       RETURNING id`,
      [ticketNo, staffId, now],
    );
    if (won.rows[0]) return { ok: true, ticketId: won.rows[0].id };

    const current = await this.db.query<{
      status: TicketStatus;
      staff_id: string | null;
      full_name: string | null;
    }>(
      `SELECT t.status, s.id AS staff_id, s.full_name
       FROM handoff_tickets t LEFT JOIN staff_members s ON s.id = t.assigned_staff_id
       WHERE t.ticket_no = $1`,
      [ticketNo],
    );
    const row = current.rows[0];
    if (!row) return { ok: false, reason: 'not_found', takenBy: null };
    return {
      ok: false,
      reason: row.status === 'resolved' ? 'already_resolved' : 'already_taken',
      takenBy:
        row.staff_id && row.full_name ? { staffId: row.staff_id, fullName: row.full_name } : null,
    };
  }

  /** Only the owner may close a ticket; `lead` and `admin` may close any. */
  async resolve(
    ticketNo: number,
    staff: StaffRecord,
    note: string | null,
    now: Date,
  ): Promise<ResolveResult> {
    const res = await this.db.query<{ id: string; customer_id: string; reason: HandoffReason }>(
      `UPDATE handoff_tickets
       SET status = 'resolved', resolved_at = $4, resolution_note = $5
       WHERE ticket_no = $1 AND status <> 'resolved'
         AND (assigned_staff_id = $2 OR $3::boolean)
       RETURNING id, customer_id, reason`,
      [ticketNo, staff.id, staff.role !== 'agent', now, note],
    );
    const row = res.rows[0];
    if (row) {
      if (row.reason === 'sales_ready' || row.reason === 'customer_request') {
        await this.db.query(`UPDATE customers SET lead_status = 'handed_over' WHERE id = $1`, [
          row.customer_id,
        ]);
      }
      return { ok: true, ticketId: row.id };
    }
    const current = await this.db.query<{ status: TicketStatus }>(
      `SELECT status FROM handoff_tickets WHERE ticket_no = $1`,
      [ticketNo],
    );
    if (!current.rows[0]) return { ok: false, reason: 'not_found' };
    return {
      ok: false,
      reason: current.rows[0].status === 'resolved' ? 'already_resolved' : 'not_owner',
    };
  }

  /** Tickets this person holds, then unclaimed ones they may take on their current shift. */
  async listForStaff(staffId: string, now: Date, limit: number): Promise<TicketListItem[]> {
    const res = await this.db.query<{ ticket_no: string; question: string; mine: boolean }>(
      `SELECT t.ticket_no, t.question, COALESCE(t.assigned_staff_id = $1, false) AS mine
       FROM handoff_tickets t
       WHERE (t.status = 'acknowledged' AND t.assigned_staff_id = $1)
          OR (t.status IN ('pending','notifying','sent','escalated','failed')
              AND t.assigned_staff_id IS NULL
              AND EXISTS (
                SELECT 1 FROM staff_shifts sh
                WHERE sh.staff_id = $1 AND sh.starts_at <= $2 AND sh.ends_at > $2
                  AND (sh.project_id IS NULL OR t.project_id IS NULL OR sh.project_id = t.project_id)
              ))
       ORDER BY mine DESC, t.priority, t.created_at
       LIMIT $3`,
      [staffId, now, limit],
    );
    return res.rows.map((r) => ({
      ticketNo: Number(r.ticket_no),
      question: r.question,
      mine: r.mine,
    }));
  }

  /** Everyone else who was told about the ticket, so they can be told it is taken. */
  async listOtherNotifiedStaff(ticketId: string, exceptStaffId: string): Promise<NotifiedStaff[]> {
    const res = await this.db.query<{
      channel: StaffChannel;
      staff_id: string;
      address: string | null;
    }>(
      `SELECT DISTINCT d.channel, s.id AS staff_id,
              CASE d.channel WHEN 'messenger' THEN s.messenger_psid ELSE s.zalo_chat_id END AS address
       FROM notification_deliveries d JOIN staff_members s ON s.id = d.staff_id
       WHERE d.ticket_id = $1 AND d.status = 'sent' AND d.channel IN ('messenger','zalo_bot')
         AND s.id <> $2 AND s.is_active`,
      [ticketId, exceptStaffId],
    );
    return res.rows.flatMap((r) =>
      r.address ? [{ channel: r.channel, staffId: r.staff_id, address: r.address }] : [],
    );
  }

  async endShift(staffId: string, now: Date): Promise<boolean> {
    const res = await this.db.query(
      `UPDATE staff_shifts SET ends_at = $2
       WHERE staff_id = $1 AND starts_at < $2 AND ends_at > $2`,
      [staffId, now],
    );
    return res.rowCount > 0;
  }

  async audit(input: {
    actorType: 'staff' | 'system';
    actorId: string;
    action: string;
    entity: 'handoff_tickets' | 'staff_members';
    entityId: string;
    meta?: Record<string, unknown> | undefined;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO audit_logs (actor_type, actor_id, action, entity, entity_id, meta)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [
        input.actorType,
        input.actorId,
        input.action,
        input.entity,
        input.entityId,
        JSON.stringify(input.meta ?? {}),
      ],
    );
  }
}

export function deliveryKey(channel: string, staffId: string | null): string {
  return `${channel}:${staffId ?? ''}`;
}

interface StaffRow {
  id: string;
  full_name: string;
  role: StaffRecord['role'];
}

function toStaff(row: StaffRow | undefined): StaffRecord | null {
  return row ? { id: row.id, fullName: row.full_name, role: row.role } : null;
}
