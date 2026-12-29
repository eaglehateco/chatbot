import {
  MESSENGER_WINDOW_HOURS,
  type Clock,
  type Db,
  type StaffChannel,
  type StaffSender,
} from '@app/shared-types';
import { maskPii, sha256Hex, type CryptoService } from '@app/core-utils';
import { parseStaffCommand, type StaffCommand } from './command-parser';
import {
  buildAckSuccessMessage,
  buildListMessage,
  COMMAND_HELP,
  type CustomerContact,
} from './message-builder';
import { TicketRepository, type StaffRecord, type TicketDetails } from './ticket.repository';
import { truncate } from './text';

const MAX_NOTE_CHARS = 500;
const START_LIST_LIMIT = 5;
const LIST_LIMIT = 10;
const LINK_ATTEMPTS_PER_HOUR = 5;

export interface HandoffLogger {
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
  error(obj: Record<string, unknown>, msg: string): void;
}

export interface StaffCommandServiceOptions {
  /** Role app_worker */
  db: Db;
  clock: Clock;
  crypto: Pick<CryptoService, 'decryptField'>;
  senders: Partial<Record<StaffChannel, StaffSender>>;
  /** Resolves to false once `limit` calls were made for `key` within `windowSec` */
  allow: (bucket: string, key: string, limit: number, windowSec: number) => Promise<boolean>;
  logger: HandoffLogger;
  messengerWindowHours?: number | undefined;
}

export interface InboundStaffMessage {
  channel: StaffChannel;
  /** Messenger PSID or Zalo chat id */
  address: string;
  text: string | null;
}

export function decryptContact(
  ticket: Pick<TicketDetails, 'phoneEnc' | 'emailEnc'>,
  crypto: Pick<CryptoService, 'decryptField'>,
): CustomerContact {
  return {
    phone: ticket.phoneEnc ? crypto.decryptField(ticket.phoneEnc) : null,
    email: ticket.emailEnc ? crypto.decryptField(ticket.emailEnc) : null,
  };
}

/**
 * Executes staff commands the same way on every channel: a ticket announced on Messenger can be
 * taken on Zalo and the other way round. Strangers are ignored, except for `DANGKY <mã>`.
 */
export class StaffCommandService {
  private readonly tickets: TicketRepository;

  constructor(private readonly options: StaffCommandServiceOptions) {
    this.tickets = new TicketRepository(options.db);
  }

  async handle(message: InboundStaffMessage): Promise<{ staffId: string | null }> {
    const { channel, address } = message;
    const command: StaffCommand =
      message.text === null ? { kind: 'unknown' } : parseStaffCommand(message.text);
    const staff = await this.tickets.findStaffByAddress(channel, address);

    if (!staff) {
      if (command.kind !== 'link') return { staffId: null };
      return this.link(channel, address, command.code);
    }

    let windowEndsAt: Date | null = null;
    if (channel === 'messenger') {
      // Any message or button press reopens Meta's 24-hour window, even an unknown command
      windowEndsAt = await this.tickets.refreshMessengerWindow(
        staff.id,
        this.options.clock.now(),
        this.options.messengerWindowHours ?? MESSENGER_WINDOW_HOURS,
      );
    }
    const reply = await this.execute(command, staff, channel, address, windowEndsAt);
    if (reply) await this.reply(channel, address, reply);
    return { staffId: staff.id };
  }

  private async link(
    channel: StaffChannel,
    address: string,
    code: string,
  ): Promise<{ staffId: string | null }> {
    const { clock, allow } = this.options;
    if (!(await allow('staff_link', `${channel}:${address}`, LINK_ATTEMPTS_PER_HOUR, 3_600))) {
      return { staffId: null };
    }
    const codeHash = Buffer.from(sha256Hex(code), 'hex');
    const staff = await this.tickets.linkStaff(channel, address, codeHash, clock.now());
    if (!staff) {
      await this.reply(channel, address, 'Mã liên kết không đúng hoặc đã hết hạn.');
      return { staffId: null };
    }
    if (channel === 'messenger') {
      await this.tickets.refreshMessengerWindow(
        staff.id,
        clock.now(),
        this.options.messengerWindowHours ?? MESSENGER_WINDOW_HOURS,
      );
    }
    await this.tickets.audit({
      actorType: 'staff',
      actorId: staff.id,
      action: 'link_channel',
      entity: 'staff_members',
      entityId: staff.id,
      meta: { channel },
    });
    await this.reply(
      channel,
      address,
      `Đã liên kết tài khoản của ${staff.fullName}.\n${COMMAND_HELP}`,
    );
    return { staffId: staff.id };
  }

  private async execute(
    command: StaffCommand,
    staff: StaffRecord,
    channel: StaffChannel,
    address: string,
    windowEndsAt: Date | null,
  ): Promise<string | null> {
    const now = this.options.clock.now();
    switch (command.kind) {
      case 'link':
        return 'Tài khoản này đã được liên kết.';
      case 'start': {
        const list = buildListMessage(
          await this.tickets.listForStaff(staff.id, now, START_LIST_LIMIT),
        );
        return windowEndsAt
          ? `Đã sẵn sàng nhận ticket đến ${formatVnTime(windowEndsAt)}.\n${list}`
          : `Đã sẵn sàng nhận ticket.\n${list}`;
      }
      case 'list':
        return buildListMessage(await this.tickets.listForStaff(staff.id, now, LIST_LIMIT));
      case 'end_shift':
        return (await this.tickets.endShift(staff.id, now))
          ? 'Đã kết thúc ca. Bạn sẽ không nhận ticket mới.'
          : 'Bạn không có ca nào đang diễn ra.';
      case 'ack':
        return this.acknowledge(command.ticketNo, staff, now);
      case 'resolve':
        return this.resolve(command.ticketNo, command.note, staff, now);
      case 'unknown':
        return (await this.options.allow('staff_hint', `${channel}:${address}`, 1, 60))
          ? COMMAND_HELP
          : null;
    }
  }

  private async acknowledge(ticketNo: number, staff: StaffRecord, now: Date): Promise<string> {
    const result = await this.options.db.withTransaction(async (tx) => {
      const tickets = new TicketRepository(tx);
      const outcome = await tickets.acknowledge(ticketNo, staff.id, now);
      if (outcome.ok) {
        for (const action of ['acknowledge_ticket', 'view_phone']) {
          await tickets.audit({
            actorType: 'staff',
            actorId: staff.id,
            action,
            entity: 'handoff_tickets',
            entityId: outcome.ticketId,
          });
        }
      }
      return outcome;
    });
    if (!result.ok) {
      if (result.reason === 'not_found') return `Không tìm thấy ticket #${ticketNo}.`;
      if (result.reason === 'already_resolved') return `Ticket #${ticketNo} đã được đóng.`;
      if (result.takenBy?.staffId === staff.id) return `Bạn đã nhận ticket #${ticketNo} rồi.`;
      return `Ticket #${ticketNo} đã được ${result.takenBy?.fullName ?? 'người khác'} nhận.`;
    }

    const ticket = await this.tickets.loadTicket(result.ticketId);
    if (!ticket) return `Không tìm thấy ticket #${ticketNo}.`;
    await this.tellOthers(ticket.id, ticketNo, staff);
    return buildAckSuccessMessage(ticket, decryptContact(ticket, this.options.crypto));
  }

  private async tellOthers(ticketId: string, ticketNo: number, staff: StaffRecord): Promise<void> {
    const others = await this.tickets.listOtherNotifiedStaff(ticketId, staff.id);
    await Promise.all(
      others.map((other) =>
        this.reply(
          other.channel,
          other.address,
          `Ticket #${ticketNo} đã được ${staff.fullName} nhận.`,
        ),
      ),
    );
  }

  private async resolve(
    ticketNo: number,
    note: string | null,
    staff: StaffRecord,
    now: Date,
  ): Promise<string> {
    const cleanNote = note ? truncate(maskPii(note), MAX_NOTE_CHARS) : null;
    const result = await this.options.db.withTransaction(async (tx) => {
      const tickets = new TicketRepository(tx);
      const outcome = await tickets.resolve(ticketNo, staff, cleanNote, now);
      if (outcome.ok) {
        await tickets.audit({
          actorType: 'staff',
          actorId: staff.id,
          action: 'resolve_ticket',
          entity: 'handoff_tickets',
          entityId: outcome.ticketId,
        });
      }
      return outcome;
    });
    if (result.ok) return `Đã đóng ticket #${ticketNo}. Cảm ơn bạn!`;
    if (result.reason === 'not_found') return `Không tìm thấy ticket #${ticketNo}.`;
    if (result.reason === 'already_resolved') return `Ticket #${ticketNo} đã được đóng trước đó.`;
    return `Bạn chưa nhận ticket #${ticketNo} nên không đóng được. Nhắn NHAN ${ticketNo} trước.`;
  }

  /** A failed reply never undoes the command: the database change is already saved. */
  private async reply(channel: StaffChannel, address: string, text: string): Promise<void> {
    const sender = this.options.senders[channel];
    if (!sender) {
      this.options.logger.warn({ channel }, 'No sender configured; staff reply dropped');
      return;
    }
    try {
      await sender.sendText(address, text);
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      this.options.logger.warn(
        { channel, code: typeof code === 'string' ? code : 'UNKNOWN' },
        'Could not send staff reply',
      );
    }
  }
}

function formatVnTime(date: Date): string {
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
  }).format(date);
}
