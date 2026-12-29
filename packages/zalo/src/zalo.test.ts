import { describe, expect, it, vi } from 'vitest';
import { ZaloBotError } from '@app/shared-types';
import { HttpZaloBotClient } from './zalo-bot-client';
import { parseZaloEvent, verifyZaloSecretToken } from './webhook';

const TOKEN = '123456:secret-bot-token';

function clientAnswering(status: number, body: unknown) {
  const fetchFn = vi.fn<typeof fetch>(
    async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }),
  );
  return { client: new HttpZaloBotClient({ botToken: TOKEN, fetchFn }), fetchFn };
}

describe('HttpZaloBotClient', () => {
  it('gọi đúng endpoint sendMessage và trả message_id', async () => {
    const { client, fetchFn } = clientAnswering(200, {
      ok: true,
      result: { message_id: 'm1', date: 1 },
    });
    await expect(client.sendText('chat-1', 'Xin chào')).resolves.toEqual({ messageId: 'm1' });
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe(`https://bot-api.zaloplatforms.com/bot${TOKEN}/sendMessage`);
    expect(JSON.parse(String(init?.body))).toEqual({ chat_id: 'chat-1', text: 'Xin chào' });
  });

  it.each([
    [401, 'TOKEN_INVALID', false],
    [403, 'UPSTREAM', true],
    [410, 'RECIPIENT_UNAVAILABLE', false],
    [422, 'RECIPIENT_UNAVAILABLE', false],
    [423, 'CONTENT_BLOCKED', false],
    [429, 'QUOTA_EXCEEDED', false],
    [503, 'UPSTREAM', true],
    [400, 'INVALID', false],
  ])('mã lỗi %i -> %s (thử lại: %s)', async (code, expected, retryable) => {
    // The code is read from the body even when the HTTP status is 200
    const { client } = clientAnswering(200, { ok: false, error_code: code, description: 'x' });
    await expect(client.sendText('c', 'x')).rejects.toMatchObject({ code: expected, retryable });
  });

  it('dùng HTTP status khi phản hồi không phải JSON', async () => {
    const { client } = clientAnswering(502, '<html>Bad gateway</html>');
    await expect(client.sendText('c', 'x')).rejects.toMatchObject({
      code: 'UPSTREAM',
      retryable: true,
    });
  });

  it('lỗi mạng không làm lộ token (token nằm trong URL)', async () => {
    const client = new HttpZaloBotClient({
      botToken: TOKEN,
      fetchFn: async (url) => {
        throw new Error(`connect failed ${String(url)}`);
      },
    });
    const err = await client.sendText('c', 'x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ZaloBotError);
    expect(JSON.stringify(err) + String(err) + String((err as Error).stack)).not.toContain(TOKEN);
  });

  it('từ chối tin rỗng hoặc quá 2.000 ký tự mà không gọi Zalo', async () => {
    const { client, fetchFn } = clientAnswering(200, { ok: true });
    await expect(client.sendText('c', '')).rejects.toMatchObject({ code: 'INVALID' });
    await expect(client.sendText('c', 'x'.repeat(2001))).rejects.toMatchObject({ code: 'INVALID' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('setWebhook đọc kết quả gọi thử của Zalo', async () => {
    const { client } = clientAnswering(200, {
      ok: true,
      result: { url: 'u', verification: { ok: false, outcome: 'webhook.http.403', hint: 'WAF' } },
    });
    await expect(client.setWebhook('https://a.vn/webhooks/zalo', 's'.repeat(16))).resolves.toEqual({
      verified: false,
      outcome: 'webhook.http.403',
      hint: 'WAF',
    });
  });
});

describe('webhook Zalo', () => {
  it('chỉ chấp nhận đúng secret, và từ chối tất cả khi chưa cấu hình secret', () => {
    expect(verifyZaloSecretToken('my-secret-token-1', 'my-secret-token-1')).toBe(true);
    expect(verifyZaloSecretToken('my-secret-token-2', 'my-secret-token-1')).toBe(false);
    expect(verifyZaloSecretToken(undefined, 'my-secret-token-1')).toBe(false);
    expect(verifyZaloSecretToken('', '')).toBe(false);
  });

  const event = (over: Record<string, unknown> = {}, name = 'message.text.received') => ({
    event_name: name,
    message: {
      message_id: 'mid-1',
      date: 1750316131602,
      message_type: 'CHAT_TEXT',
      from: { id: 'u1', display_name: 'Ted', is_bot: false },
      chat: { id: 'c1', chat_type: 'PRIVATE' },
      text: 'NHAN 12',
      ...over,
    },
  });

  it('đọc tin văn bản theo mẫu trong tài liệu Zalo', () => {
    expect(parseZaloEvent(event())).toEqual({
      eventId: 'mid-1',
      eventName: 'message.text.received',
      chatId: 'c1',
      text: 'NHAN 12',
    });
  });

  it('sticker/ảnh có text null; nhóm, tin của bot và dữ liệu lạ bị bỏ qua', () => {
    expect(parseZaloEvent(event({}, 'message.sticker.received'))?.text).toBeNull();
    expect(parseZaloEvent(event({ chat: { id: 'g1', chat_type: 'GROUP' } }))).toBeNull();
    expect(parseZaloEvent(event({ from: { id: 'b', is_bot: true } }))).toBeNull();
    expect(parseZaloEvent({ event_name: 'webhook.test' })).toBeNull();
    expect(parseZaloEvent(undefined)).toBeNull();
  });
});
