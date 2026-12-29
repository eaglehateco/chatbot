import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { MessengerError, type Db } from '@app/shared-types';
import { HttpMessengerClient } from './messenger-client';
import { PageTokenService } from './page-token.service';
import { handleVerifyChallenge, parseMetaEvents, verifyMetaSignature } from './webhook';
import { MessengerWebhookForwarder, type ForwardedTicket } from './webhook-forwarder';

const PAGE_TOKEN = 'EAAG-page-token';

function clientAnswering(status: number, body: unknown) {
  const fetchFn = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));
  return { client: new HttpMessengerClient({ graphVersion: 'v99.0', fetchFn }), fetchFn };
}

describe('HttpMessengerClient', () => {
  it('gửi văn bản qua Send API, token nằm ở header chứ không ở URL', async () => {
    const { client, fetchFn } = clientAnswering(200, { recipient_id: 'p', message_id: 'm1' });
    await expect(client.sendText(PAGE_TOKEN, 'p', 'Chào')).resolves.toEqual({ messageId: 'm1' });
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('https://graph.facebook.com/v99.0/me/messages');
    expect(init?.headers).toMatchObject({ authorization: `Bearer ${PAGE_TOKEN}` });
    expect(JSON.parse(String(init?.body))).toEqual({
      recipient: { id: 'p' },
      messaging_type: 'RESPONSE',
      message: { text: 'Chào' },
    });
  });

  it('gửi nút postback và từ chối tiêu đề quá 20 ký tự', async () => {
    const { client, fetchFn } = clientAnswering(200, { message_id: 'm2' });
    await client.sendButtons(PAGE_TOKEN, 'p', 'Nhận?', [{ title: 'Nhận xử lý', payload: 'ACK:1' }]);
    const body = JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body)) as {
      message: { attachment: { payload: { buttons: unknown[] } } };
    };
    expect(body.message.attachment.payload.buttons).toEqual([
      { type: 'postback', title: 'Nhận xử lý', payload: 'ACK:1' },
    ]);
    await expect(
      client.sendButtons(PAGE_TOKEN, 'p', 'x', [{ title: 'x'.repeat(21), payload: 'y' }]),
    ).rejects.toMatchObject({ code: 'INVALID' });
  });

  it.each([
    [400, { code: 10, error_subcode: 2018278 }, 'WINDOW_CLOSED', false],
    [400, { code: 200, error_subcode: 1545041 }, 'USER_UNAVAILABLE', false],
    [400, { code: 10 }, 'PERMISSION', false],
    [401, { code: 190 }, 'TOKEN_INVALID', false],
    [403, { code: 200 }, 'PERMISSION', false],
    [400, { code: 551 }, 'USER_UNAVAILABLE', false],
    [400, { code: 613 }, 'RATE_LIMIT', true],
    [500, { code: 2 }, 'UPSTREAM', true],
    [400, { code: 100 }, 'INVALID', false],
  ])('HTTP %i %j -> %s', async (status, error, code, retryable) => {
    const { client } = clientAnswering(status, { error: { message: 'bí mật', ...error } });
    await expect(client.sendText(PAGE_TOKEN, 'p', 'x')).rejects.toMatchObject({ code, retryable });
  });
});

describe('PageTokenService', () => {
  it('Meta báo token hỏng -> đánh dấu invalid, lần sau không gọi Meta nữa', async () => {
    let status = 'active';
    const query = vi.fn(async (sql: string) => {
      if (sql.startsWith('UPDATE')) status = 'invalid';
      return { rows: [{ page_access_token_enc: Buffer.from('x'), status }], rowCount: 1 };
    });
    const logger = { error: vi.fn() };
    const service = new PageTokenService({
      db: { query } as unknown as Db,
      crypto: { decryptField: () => PAGE_TOKEN, encryptField: Buffer.from, activeVersion: 1 },
      pageId: 'page',
      clock: { now: () => new Date() },
      logger,
    });
    const call = vi.fn(async () => {
      throw new MessengerError('TOKEN_INVALID', false, 'x');
    });
    await expect(service.withToken(call)).rejects.toMatchObject({ code: 'TOKEN_INVALID' });
    await expect(service.withToken(call)).rejects.toMatchObject({ code: 'TOKEN_INVALID' });
    expect(call).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});

describe('webhook Meta', () => {
  const SECRET = 'app-secret';
  const body = Buffer.from(JSON.stringify({ text: 'Nhận xử lý 🔔' }));
  const sign = (b: Buffer) =>
    `sha256=${crypto.createHmac('sha256', SECRET).update(b).digest('hex')}`;

  it('kiểm tra chữ ký trên đúng byte nhận được, gồm tiếng Việt và emoji', () => {
    expect(verifyMetaSignature(body, sign(body), SECRET)).toBe(true);
    expect(verifyMetaSignature(Buffer.concat([body, Buffer.from(' ')]), sign(body), SECRET)).toBe(
      false,
    );
    expect(verifyMetaSignature(body, sign(body).slice(7), SECRET)).toBe(false);
    expect(verifyMetaSignature(body, 'sha256=abc', SECRET)).toBe(false);
    expect(verifyMetaSignature(body, undefined, SECRET)).toBe(false);
    expect(verifyMetaSignature(body, sign(body), '')).toBe(false);
  });

  it('bắt tay GET chỉ trả challenge khi verify token đúng', () => {
    const query = {
      'hub.mode': 'subscribe',
      'hub.verify_token': 'vt',
      'hub.challenge': '1158201444',
    };
    expect(handleVerifyChallenge(query, 'vt')).toBe('1158201444');
    expect(handleVerifyChallenge(query, 'khac')).toBeNull();
    expect(handleVerifyChallenge(query, '')).toBeNull();
    expect(handleVerifyChallenge({ ...query, 'hub.challenge': '<script>' }, 'vt')).toBeNull();
  });

  it('giữ tin nhắn và nút bấm; bỏ echo, đã đọc, và object khác page', () => {
    const messaging = [
      { sender: { id: 'a' }, timestamp: 1, message: { mid: 'm1', text: 'NHAN 5' } },
      { sender: { id: 'a' }, timestamp: 2, postback: { payload: 'ACK:5' } },
      { sender: { id: 'page' }, timestamp: 3, message: { mid: 'm2', text: 'x', is_echo: true } },
      { sender: { id: 'a' }, timestamp: 4, read: { watermark: 1 } },
      { rac: true },
    ];
    const events = parseMetaEvents({ object: 'page', entry: [{ messaging }] });
    expect(events.map((e) => [e.eventName, e.text])).toEqual([
      ['message', 'NHAN 5'],
      ['postback', 'ACK:5'],
    ]);
    expect(parseMetaEvents({ object: 'user', entry: [{ messaging }] })).toEqual([]);
  });
});

describe('MessengerWebhookForwarder', () => {
  const ticket: ForwardedTicket = {
    ticket_no: 7,
    priority: 2,
    reason: 'no_data',
    project: null,
    question: 'Hỏi?',
    summary: null,
    customer: { name: 'Nam', phone: '+84912345678', email: null },
    text: 'x',
  };

  it('ký timestamp + body để bên nhận kiểm tra được', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => new Response('ok'));
    await new MessengerWebhookForwarder({
      url: 'https://n8n.test/hook',
      secret: 's3cret',
      fetchFn,
      now: () => 1_700_000_000_000,
    }).forward(ticket);
    const init = fetchFn.mock.calls[0]?.[1];
    const expected = crypto
      .createHmac('sha256', 's3cret')
      .update(`1700000000.${String(init?.body)}`)
      .digest('hex');
    expect(init?.headers).toMatchObject({
      'x-chatbox-timestamp': '1700000000',
      'x-chatbox-signature': `sha256=${expected}`,
      'x-chatbox-delivery': 'ticket-7',
    });
  });

  it.each([
    [500, true],
    [429, true],
    [404, false],
  ])('HTTP %i -> thử lại: %s', async (status, retryable) => {
    const forwarder = new MessengerWebhookForwarder({
      url: 'https://n8n.test/hook',
      secret: 's',
      fetchFn: async () => new Response('x', { status }),
    });
    await expect(forwarder.forward(ticket)).rejects.toMatchObject({ retryable });
  });
});
