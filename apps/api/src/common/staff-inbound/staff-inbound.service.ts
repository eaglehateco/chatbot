import type { Logger } from 'pino';
import type { Db, StaffChannel } from '@app/shared-types';
import { parseStaffCommand, type StaffCommandService } from '@app/handoff';

export interface StaffInboundEvent {
  /** Platform message id; the same id is processed only once */
  eventId: string;
  eventName: string;
  channel: StaffChannel;
  address: string;
  text: string | null;
}

const EVENT_SQL: Record<StaffChannel, { insert: string; done: string }> = {
  messenger: {
    insert: `INSERT INTO meta_webhook_events (event_id, event_name, payload)
             VALUES ($1, $2, $3::jsonb) ON CONFLICT (event_id) DO NOTHING`,
    done: `UPDATE meta_webhook_events SET processed = true, staff_id = $2 WHERE event_id = $1`,
  },
  zalo_bot: {
    insert: `INSERT INTO zalo_webhook_events (event_id, event_name, payload)
             VALUES ($1, $2, $3::jsonb) ON CONFLICT (event_id) DO NOTHING`,
    done: `UPDATE zalo_webhook_events SET processed = true, staff_id = $2 WHERE event_id = $1`,
  },
};

/** Common path of both webhooks, after the platform's signature or secret has been verified. */
export class StaffInboundService {
  private readonly running = new Set<Promise<void>>();

  constructor(
    private readonly db: Db,
    private readonly commands: Pick<StaffCommandService, 'handle'>,
    private readonly logger: Logger,
  ) {}

  /**
   * Stores new events, then runs their commands in the background so the webhook can answer within
   * the platform's time limit. Rejects only if storing failed: the platform may then send it again.
   */
  async accept(events: StaffInboundEvent[]): Promise<void> {
    const fresh: StaffInboundEvent[] = [];
    for (const event of events) {
      // Only the command name is kept: the text may hold a link code or a customer's details
      const command = event.text === null ? 'none' : parseStaffCommand(event.text).kind;
      const stored = await this.db.query(EVENT_SQL[event.channel].insert, [
        event.eventId,
        event.eventName,
        JSON.stringify({ command }),
      ]);
      if (stored.rowCount > 0) fresh.push(event);
    }
    if (fresh.length === 0) return;
    const task = this.run(fresh).finally(() => this.running.delete(task));
    this.running.add(task);
  }

  /** Resolves when every accepted command has finished (shutdown and tests). */
  async idle(): Promise<void> {
    await Promise.all(this.running);
  }

  private async run(events: StaffInboundEvent[]): Promise<void> {
    for (const event of events) {
      try {
        const { staffId } = await this.commands.handle(event);
        await this.db.query(EVENT_SQL[event.channel].done, [event.eventId, staffId]);
      } catch (err) {
        this.logger.error(
          { channel: event.channel, errName: err instanceof Error ? err.name : 'UnknownError' },
          'Staff command failed',
        );
      }
    }
  }
}
