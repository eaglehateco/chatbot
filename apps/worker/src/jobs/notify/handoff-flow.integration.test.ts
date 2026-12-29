import crypto from 'node:crypto';
import { Pool } from 'pg';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  MessengerError,
  ZaloBotError,
  type CreateTicketInput,
  type StaffChannel,
  type StaffSender,
} from '@app/shared-types';
import { createCrypto, sha256Hex } from '@app/core-utils';
import { StaffCommandService, TicketRepository, TicketService } from '@app/handoff';
import { PageTokenService, type ForwardedTicket } from '@app/meta';
import { createTestDb, globalSetup, loadEnvLocal, type TestDbHandle } from '@app/test-infra';
import { OutboxRunner, PgDb } from '../../runner';
import { createHandoffNotifyHandler } from './handoff-notify.handler';

loadEnvLocal();
const skipInUnitOnlyCi = process.env['CI'] === 'true' && !process.env['LOCAL_PG_SUPERUSER_URL'];

const PHONE = '+84912345678';
const T0 = new Date('2026-12-29T03:00:00.000Z');
const MIN = 60_000;

const clock = {
  ms: T0.getTime(),
  now: () => new Date(clock.ms),
};

class FakeSender implements StaffSender {
  sent: { address: string; text: string }[] = [];
  prompts: string[] = [];
  /** Errors thrown by the next sendText calls, in order */
  failures: Error[] = [];
  sendAckPrompt?: (address: string, ticketNo: number) => Promise<void>;

  constructor(
    readonly channel: StaffChannel,
    withButtons: boolean,
  ) {
    if (withButtons) {
      this.sendAckPrompt = async (address, ticketNo) => {
        this.prompts.push(`${address}:ACK:${ticketNo}`);
      };
    }
  }

  async sendText(address: string, text: string): Promise<{ messageId: string }> {
    const failure = this.failures.shift();
    if (failure) throw failure;
    this.sent.push({ address, text });
    return { messageId: `${this.channel}-${this.sent.length}` };
  }

  to(address: string): string[] {
    return this.sent.filter((m) => m.address === address).map((m) => m.text);
  }
}

describe.skipIf(skipInUnitOnlyCi)('Chuyển CSKH qua Messenger và Zalo Bot (Postgres)', () => {
  let handle: TestDbHandle;
  let chatPool: Pool;
  let workerPool: Pool;
  let chatDb: PgDb;
  let workerDb: PgDb;
  let messenger: FakeSender;
  let zalo: FakeSender;
  let forwarded: ForwardedTicket[];
  let runner: OutboxRunner;
  let commands: StaffCommandService;
  let ids: { site: string; customer: string; session: string; an: string; binh: string };

  const cryptoService = createCrypto({
    keys: { '1': crypto.randomBytes(32) },
    activeVersion: 1,
    pepper: 'p'.repeat(32),
  });
  const ticketService = new TicketService({ clock });

  beforeAll(async () => {
    await globalSetup();
    handle = await createTestDb({
      dbName: `chatbox_handoff_${process.pid}_${crypto.randomBytes(4).toString('hex')}`,
    });
    chatPool = new Pool({ connectionString: handle.url, max: 5 });
    workerPool = new Pool({ connectionString: handle.workerUrl, max: 10 });
    chatDb = new PgDb(chatPool);
    workerDb = new PgDb(workerPool);
  }, 60_000);

  afterAll(async () => {
    await chatPool?.end().catch(() => undefined);
    await workerPool?.end().catch(() => undefined);
    await handle?.drop();
  });

  beforeEach(async () => {
    clock.ms = T0.getTime();
    messenger = new FakeSender('messenger', true);
    zalo = new FakeSender('zalo_bot', false);
    forwarded = [];
    const senders = { messenger, zalo_bot: zalo };
    const logger = pino({ level: 'silent' });
    runner = new OutboxRunner({ db: workerDb, clock, logger, jitterRatio: 0 });
    runner.registerHandler(
      'handoff.notify',
      createHandoffNotifyHandler({
        crypto: cryptoService,
        senders,
        messengerForwarder: {
          forward: async (ticket) => {
            forwarded.push(ticket);
          },
        },
      }),
    );
    const calls = new Map<string, number>();
    commands = new StaffCommandService({
      db: workerDb,
      clock,
      crypto: cryptoService,
      senders,
      logger,
      allow: async (bucket, key, limit) => {
        const count = (calls.get(`${bucket}:${key}`) ?? 0) + 1;
        calls.set(`${bucket}:${key}`, count);
        return count <= limit;
      },
    });

    // Fresh rows per test instead of deleting: tickets and events of earlier tests are closed below
    const admin = handle.pool;
    await workerDb.query(`UPDATE outbox_events SET status = 'done' WHERE status <> 'done'`);
    await workerDb.query(
      `UPDATE handoff_tickets SET status = 'resolved' WHERE status <> 'resolved'`,
    );
    await workerDb.query(
      `UPDATE staff_members SET is_active = false, messenger_psid = NULL, zalo_chat_id = NULL`,
    );
    const one = async (sql: string, params: unknown[]): Promise<string> =>
      ((await admin.query<{ id: string }>(sql, params)).rows[0] as { id: string }).id;
    const site = await one(
      `INSERT INTO sites (name, site_key, allowed_origins) VALUES ('Site', $1, '{}') RETURNING id`,
      [`sk_${crypto.randomUUID()}`],
    );
    const staff = async (name: string, role: string, psid: string | null, chat: string | null) => {
      const id = await one(
        `INSERT INTO staff_members (full_name, role, messenger_psid, zalo_chat_id, messenger_window_expires_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [name, role, psid, chat, new Date(T0.getTime() + 60 * MIN)],
      );
      await admin.query(
        `INSERT INTO staff_shifts (staff_id, starts_at, ends_at) VALUES ($1, $2, $3)`,
        [id, new Date(T0.getTime() - 60 * MIN), new Date(T0.getTime() + 600 * MIN)],
      );
      return id;
    };
    const an = await staff('An', 'agent', 'psid-an', 'zalo-an');
    const binh = await staff('Bình', 'agent', 'psid-binh', 'zalo-binh');
    const customer = (
      await chatDb.query<{ id: string }>(
        `INSERT INTO customers (site_id, full_name, phone_enc, phone_hash, consent_at, consent_version)
         VALUES ($1, 'Nguyễn Văn Nam', $2, $3, $4, 'v1') RETURNING id`,
        [site, cryptoService.encryptField(PHONE), crypto.randomBytes(32), T0],
      )
    ).rows[0]?.id as string;
    const session = (
      await chatDb.query<{ id: string }>(
        `INSERT INTO chat_sessions (customer_id, site_id) VALUES ($1, $2) RETURNING id`,
        [customer, site],
      )
    ).rows[0]?.id as string;
    ids = { site, customer, session, an, binh };
  });

  const setChannels = (channels: unknown) =>
    handle.pool.query(`UPDATE sites SET handoff_config = $2::jsonb WHERE id = $1`, [
      ids.site,
      JSON.stringify({ escalate_after_min: 5, channels }),
    ]);

  const createTicket = (over: Partial<CreateTicketInput> = {}) =>
    chatDb.withTransaction((tx) =>
      ticketService.createTicket(tx, {
        customerId: ids.customer,
        sessionId: ids.session,
        siteId: ids.site,
        question: 'Có hỗ trợ vay không?',
        reason: 'no_data',
        snapshot: {},
        ...over,
      }),
    );

  const ticketRow = async (ticketNo: number | null) =>
    (
      await workerDb.query<{
        status: string;
        summary: string | null;
        priority: number;
        customer_snapshot: unknown;
        question: string;
        assigned_staff_id: string | null;
      }>(`SELECT * FROM handoff_tickets WHERE ticket_no = $1`, [ticketNo])
    ).rows[0];

  const deliveries = async (ticketId: string | null) =>
    (
      await workerDb.query<{
        channel: string;
        status: string;
        error_code: string | null;
        staff_id: string | null;
      }>(
        `SELECT channel, status, error_code, staff_id FROM notification_deliveries
         WHERE ticket_id = $1 ORDER BY created_at, channel`,
        [ticketId],
      )
    ).rows;

  const ON = { enabled: true };
  const OFF = { enabled: false };

  describe('bật/tắt kênh', () => {
    it.each([
      ['chưa cấu hình -> chỉ Messenger như trước', undefined, 2, 0],
      ['chỉ Messenger', { messenger: ON, zalo_bot: OFF }, 2, 0],
      ['chỉ Zalo Bot', { messenger: OFF, zalo_bot: ON }, 0, 2],
      ['cả hai', { messenger: ON, zalo_bot: ON }, 2, 2],
    ])('%s', async (_name, channels, messengerCount, zaloCount) => {
      await setChannels(channels);
      const { ticketNo } = await createTicket();
      await runner.drain();
      expect(messenger.sent).toHaveLength(messengerCount);
      expect(messenger.prompts).toHaveLength(messengerCount);
      expect(zalo.sent).toHaveLength(zaloCount);
      expect((await ticketRow(ticketNo))?.status).toBe('sent');
      const text = [...messenger.sent, ...zalo.sent][0]?.text;
      expect(text).toContain('0912345678');
      expect(text).toContain(`NHAN ${ticketNo}`);
    });

    it('Messenger chế độ webhook: gửi đúng 1 lần cho hệ thống trung gian', async () => {
      await setChannels({ messenger: { enabled: true, mode: 'webhook' }, zalo_bot: OFF });
      const { ticketId, ticketNo } = await createTicket();
      await runner.drain();
      expect(messenger.sent).toHaveLength(0);
      expect(forwarded).toMatchObject([{ ticket_no: ticketNo, customer: { phone: PHONE } }]);
      expect(await deliveries(ticketId)).toMatchObject([
        { channel: 'messenger', status: 'sent', staff_id: null },
      ]);
    });

    it('tắt hết: ticket không mất, bật lại một kênh thì được gửi', async () => {
      await setChannels({ messenger: OFF, zalo_bot: OFF });
      const { ticketNo } = await createTicket();
      await runner.drain();
      expect((await ticketRow(ticketNo))?.status).toBe('pending');

      await setChannels({ messenger: OFF, zalo_bot: ON });
      clock.ms += 2 * MIN;
      await runner.drain();
      expect(zalo.sent).toHaveLength(2);
      expect((await ticketRow(ticketNo))?.status).toBe('sent');
    });
  });

  describe('gửi lỗi', () => {
    it('một kênh lỗi tạm: thử lại đúng người còn thiếu, không gửi trùng', async () => {
      await setChannels({ messenger: ON, zalo_bot: ON });
      zalo.failures = [new ZaloBotError('UPSTREAM', true, 'x')];
      const { ticketId, ticketNo } = await createTicket();
      await runner.drain();
      expect((await ticketRow(ticketNo))?.status).toBe('sent');
      expect(zalo.sent).toHaveLength(1);

      clock.ms += MIN;
      await runner.drain();
      expect(messenger.sent).toHaveLength(2);
      expect(new Set(zalo.sent.map((m) => m.address))).toEqual(new Set(['zalo-an', 'zalo-binh']));
      expect((await deliveries(ticketId)).filter((d) => d.status === 'failed')).toHaveLength(1);
    });

    it('mọi kênh lỗi: về pending để thử lại, hết lượt thì failed', async () => {
      await setChannels({ messenger: OFF, zalo_bot: ON });
      const { ticketId, ticketNo } = await createTicket();
      await workerDb.query(`UPDATE outbox_events SET max_attempts = 2 WHERE aggregate_id = $1`, [
        ticketId,
      ]);
      const quota = () => new ZaloBotError('QUOTA_EXCEEDED', false, 'x');
      zalo.failures = [quota(), quota(), quota(), quota()];
      await runner.drain();
      expect((await ticketRow(ticketNo))?.status).toBe('pending');
      clock.ms += MIN;
      await runner.drain();
      expect((await ticketRow(ticketNo))?.status).toBe('failed');
    });

    it('Zalo chặn nội dung (423): vẫn gửi bản rút gọn có SĐT', async () => {
      await setChannels({ messenger: OFF, zalo_bot: ON });
      const blocked = () => new ZaloBotError('CONTENT_BLOCKED', false, 'x');
      zalo.failures = [blocked(), blocked()];
      const { ticketNo } = await createTicket({ question: 'từ nhạy cảm' });
      await runner.drain();
      expect(zalo.sent).toHaveLength(2);
      expect(zalo.sent[0]?.text).not.toContain('từ nhạy cảm');
      expect(zalo.sent[0]?.text).toContain('0912345678');
      expect((await ticketRow(ticketNo))?.status).toBe('sent');
    });

    it('Messenger đóng cửa sổ 24 giờ: không gửi lại cho người đó, Zalo vẫn nhận', async () => {
      await setChannels({ messenger: ON, zalo_bot: ON });
      const closed = () => new MessengerError('WINDOW_CLOSED', false, 'x');
      messenger.failures = [closed(), closed()];
      await createTicket();
      await runner.drain();
      expect(zalo.sent).toHaveLength(2);
      const repo = new TicketRepository(workerDb);
      const find = (channel: StaffChannel) =>
        repo.findRecipients({
          channel,
          projectId: null,
          now: clock.now(),
          limit: 3,
          minWindowRemainingMin: 5,
        });
      expect(await find('messenger')).toEqual([]);
      expect(await find('zalo_bot')).toHaveLength(2);
    });

    it('nhân viên ngoài ca không nhận ticket', async () => {
      await setChannels({ messenger: OFF, zalo_bot: ON });
      await commands.handle({ channel: 'zalo_bot', address: 'zalo-an', text: 'NGHI' });
      zalo.sent = [];
      await createTicket();
      await runner.drain();
      expect(zalo.sent.map((m) => m.address)).toEqual(['zalo-binh']);
    });
  });

  describe('tạo ticket', () => {
    it('trùng câu hỏi -> duplicate; câu khác trong 10 phút -> merged và nâng ưu tiên', async () => {
      const first = await createTicket();
      expect(first.outcome).toBe('created');
      expect(await createTicket({ question: 'co ho tro VAY  khong?' })).toMatchObject({
        outcome: 'duplicate',
        ticketNo: first.ticketNo,
      });
      const merged = await createTicket({ question: 'Có chỗ đậu xe không?', priority: 1 });
      expect(merged).toMatchObject({ outcome: 'merged', ticketNo: first.ticketNo });
      expect(await ticketRow(first.ticketNo)).toMatchObject({
        summary: 'Câu hỏi thêm: Có chỗ đậu xe không?',
        priority: 1,
      });
    });

    it('tối đa 3 ticket mới mỗi giờ cho một khách', async () => {
      const outcomes: string[] = [];
      for (let i = 0; i < 4; i += 1) {
        outcomes.push((await createTicket({ question: `Câu ${i}` })).outcome);
        clock.ms += 11 * MIN;
      }
      expect(outcomes).toEqual(['created', 'created', 'created', 'rate_limited']);
    });

    it('rollback thì không còn ticket lẫn sự kiện; snapshot và câu hỏi không có SĐT', async () => {
      await expect(
        chatDb.withTransaction(async (tx) => {
          await ticketService.createTicket(tx, {
            customerId: ids.customer,
            sessionId: ids.session,
            siteId: ids.site,
            question: 'x',
            reason: 'timeout',
            snapshot: {},
          });
          throw new Error('rollback');
        }),
      ).rejects.toThrow('rollback');
      const { ticketNo, outcome } = await createTicket({
        question: 'Gọi tôi 0912 345 678',
        snapshot: { phone: PHONE, profile: { note: 'sđt 0912345678', email_hash: 'x', budget: 3 } },
      });
      expect(outcome).toBe('created');
      const row = await ticketRow(ticketNo);
      expect(row?.question).toBe('Gọi tôi [SĐT đã ẩn]');
      expect(row?.customer_snapshot).toEqual({
        profile: { note: 'sđt [SĐT đã ẩn]', budget: 3 },
      });
    });
  });

  describe('lệnh nhân viên', () => {
    it('nhận trên Zalo một ticket báo qua Messenger; người khác được báo và không nhận được nữa', async () => {
      await setChannels({ messenger: ON, zalo_bot: ON });
      const { ticketNo } = await createTicket();
      await runner.drain();
      zalo.sent = [];
      messenger.sent = [];

      await commands.handle({ channel: 'zalo_bot', address: 'zalo-an', text: `nhận ${ticketNo}` });
      expect(zalo.to('zalo-an')[0]).toContain('0912345678');
      expect(zalo.to('zalo-binh')).toEqual([`Ticket #${ticketNo} đã được An nhận.`]);
      expect(messenger.to('psid-binh')).toEqual([`Ticket #${ticketNo} đã được An nhận.`]);

      await commands.handle({
        channel: 'messenger',
        address: 'psid-binh',
        text: `ACK:${ticketNo}`,
      });
      expect(messenger.to('psid-binh')[1]).toContain('đã được An nhận');
      expect((await ticketRow(ticketNo))?.assigned_staff_id).toBe(ids.an);

      await commands.handle({
        channel: 'zalo_bot',
        address: 'zalo-binh',
        text: `XONG ${ticketNo}`,
      });
      expect(zalo.to('zalo-binh')[1]).toContain('Bạn chưa nhận ticket');
      await commands.handle({
        channel: 'zalo_bot',
        address: 'zalo-an',
        text: `XONG ${ticketNo} Đã gọi 0912345678`,
      });
      const closed = await workerDb.query<{ status: string; resolution_note: string }>(
        `SELECT status, resolution_note FROM handoff_tickets WHERE ticket_no = $1`,
        [ticketNo],
      );
      expect(closed.rows[0]).toEqual({
        status: 'resolved',
        resolution_note: 'Đã gọi [SĐT đã ẩn]',
      });
    });

    it('20 lượt nhận cùng lúc -> đúng một người thắng', async () => {
      const { ticketNo } = await createTicket();
      const repo = new TicketRepository(workerDb);
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          repo.acknowledge(ticketNo as number, i % 2 ? ids.an : ids.binh, clock.now()),
        ),
      );
      expect(results.filter((r) => r.ok)).toHaveLength(1);
    });

    it('ticket đã có người nhận thì không gửi thông báo nữa', async () => {
      const { ticketNo } = await createTicket();
      await new TicketRepository(workerDb).acknowledge(ticketNo as number, ids.an, clock.now());
      await runner.drain();
      expect(messenger.sent).toHaveLength(0);
    });

    it('DANGKY liên kết Zalo bằng mã một lần; người lạ nhắn lệnh khác thì im lặng', async () => {
      await handle.pool.query(
        `UPDATE staff_members SET zalo_chat_id = NULL, link_code_hash = $2, link_code_expires_at = $3 WHERE id = $1`,
        [ids.binh, Buffer.from(sha256Hex('AB12CD34'), 'hex'), new Date(T0.getTime() + 15 * MIN)],
      );
      const say = (address: string, text: string) =>
        commands.handle({ channel: 'zalo_bot', address, text });

      await say('zalo-new', 'NHAN 1');
      await say('zalo-new', 'alo');
      expect(zalo.sent).toHaveLength(0);

      await say('zalo-new', 'DANGKY WRONG123');
      expect(zalo.to('zalo-new')[0]).toContain('không đúng');
      expect(await say('zalo-new', 'đăng ký ab12cd34')).toEqual({ staffId: ids.binh });
      expect(zalo.to('zalo-new')[1]).toContain('Đã liên kết tài khoản của Bình');
      expect(await say('zalo-other', 'DANGKY AB12CD34')).toEqual({ staffId: null });
    });

    it('quá 5 lần nhập mã mỗi giờ thì im lặng', async () => {
      for (let i = 0; i < 7; i += 1) {
        await commands.handle({ channel: 'zalo_bot', address: 'spam', text: 'DANGKY WRONG123' });
      }
      expect(zalo.to('spam')).toHaveLength(5);
    });

    it('lệnh lạ chỉ được gợi ý một lần, và tin Messenger bất kỳ gia hạn cửa sổ 24 giờ', async () => {
      clock.ms += 50 * MIN;
      for (const text of ['hả', 'gì vậy']) {
        await commands.handle({ channel: 'messenger', address: 'psid-an', text });
      }
      expect(messenger.to('psid-an')).toHaveLength(1);
      const res = await workerDb.query<{ messenger_window_expires_at: Date }>(
        `SELECT messenger_window_expires_at FROM staff_members WHERE id = $1`,
        [ids.an],
      );
      expect(res.rows[0]?.messenger_window_expires_at.getTime()).toBe(clock.ms + 1440 * MIN);
    });

    it('BATDAU và DS liệt kê ticket của mình trước, rồi ticket chưa ai nhận', async () => {
      const mine = await createTicket({ question: 'Câu của An' });
      clock.ms += 11 * MIN;
      const open = await createTicket({ question: 'Câu chưa ai nhận' });
      const repo = new TicketRepository(workerDb);
      await repo.acknowledge(mine.ticketNo as number, ids.an, clock.now());

      await commands.handle({ channel: 'zalo_bot', address: 'zalo-an', text: 'DS' });
      const list = zalo.to('zalo-an')[0] ?? '';
      expect(list).toContain(`#${mine.ticketNo} (của bạn): Câu của An`);
      expect(list.indexOf(`#${mine.ticketNo} `)).toBeLessThan(list.indexOf(`#${open.ticketNo} `));

      await commands.handle({ channel: 'messenger', address: 'psid-binh', text: 'BATDAU' });
      const start = messenger.to('psid-binh')[0] ?? '';
      expect(start).toContain(`#${open.ticketNo} (chưa ai nhận)`);
      expect(start).not.toContain(`#${mine.ticketNo} `);
    });
  });

  it('Page token lưu dạng mã hóa và nạp token mới thì hết trạng thái invalid', async () => {
    const service = new PageTokenService({
      db: workerDb,
      crypto: cryptoService,
      pageId: `page-${crypto.randomUUID()}`,
      clock,
      logger: { error: () => undefined },
    });
    await expect(service.getPageToken()).rejects.toMatchObject({ code: 'TOKEN_INVALID' });
    await service.saveToken({ appId: 'app', token: 'EAAG-one', tokenKind: 'page' });
    expect(await service.getPageToken()).toBe('EAAG-one');
    const raw = await workerDb.query(`SELECT page_access_token_enc FROM meta_page_credentials`);
    expect(JSON.stringify(raw.rows)).not.toContain(Buffer.from('EAAG').toString('hex'));

    await expect(
      service.withToken(async () => {
        throw new MessengerError('TOKEN_INVALID', false, 'x');
      }),
    ).rejects.toThrow();
    await expect(service.getPageToken()).rejects.toMatchObject({ code: 'TOKEN_INVALID' });
    await service.saveToken({ appId: 'app', token: 'EAAG-two', tokenKind: 'page' });
    expect(await service.getPageToken()).toBe('EAAG-two');
  });
});
