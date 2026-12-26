import { describe, expect, it } from 'vitest';
import {
  MASK_EMAIL,
  MASK_ID_NUMBER,
  MASK_PHONE,
  maskPii,
  pinoRedactConfig,
  redactObject,
} from './pii';

describe('maskPii: dương tính & âm tính', () => {
  it.each([
    ['Gọi cho mình số 0912345678 nhé', `Gọi cho mình số ${MASK_PHONE} nhé`],
    [
      'Số của anh là 0912 345 678 hoặc 098.765.4321',
      `Số của anh là ${MASK_PHONE} hoặc ${MASK_PHONE}`,
    ],
    ['Liên hệ +84 912-345-678 giúp em', `Liên hệ ${MASK_PHONE} giúp em`],
    ['SĐT (+84)912345678', `SĐT ${MASK_PHONE}`],
    ['Liên hệ 84398765432 ngoài giờ', `Liên hệ ${MASK_PHONE} ngoài giờ`],
    ['Gửi bảng giá qua nam.nguyen@gmail.com giúp mình', `Gửi bảng giá qua ${MASK_EMAIL} giúp mình`],
    ['zalo0912345678', `zalo${MASK_PHONE}`],
    ['sđt0912345678, gọi sau 5h', `sđt${MASK_PHONE}, gọi sau 5h`],
    ['0912345678zalo nhé', `${MASK_PHONE}zalo nhé`],
    ['Gọi (091) 234 5678', `Gọi ${MASK_PHONE}`],
    ['Gọi (0912) 345-678', `Gọi ${MASK_PHONE}`],
    ['Gọi +84 (0) 912 345 678', `Gọi ${MASK_PHONE}`],
    ['CCCD của mình là 079095001234', `CCCD của mình là ${MASK_ID_NUMBER}`],
    ['CMND cũ 025123456', `CMND cũ ${MASK_ID_NUMBER}`],
    [
      'Anh Nam 0909\u00A0111\u00A0222, email nam@abc.vn, CCCD 079095001234',
      `Anh Nam ${MASK_PHONE}, email ${MASK_EMAIL}, CCCD ${MASK_ID_NUMBER}`,
    ],
  ])('che đúng PII: "%s"', (input, expected) => {
    expect(maskPii(input)).toBe(expected);
  });

  it.each([
    ['Căn A1-1205 giá 3.200.000.000 đồng, diện tích 68,5 m2, tầng 12, bàn giao năm 2027'],
    ['Giá căn hộ từ 3.200.000.000 đến 5.850.000.000'],
    ['Đơn giá 48.837.209 đồng/m2, tổng giá 3200000000 VND'],
    ['Phí giữ chỗ 50.000.000 đồng, chiết khấu 4%, vay 70% trong 25 năm'],
    ['Số tiền 850000000 đồng cho căn studio'],
    ['Giá 850000000 đ hoặc 950000000đ'],
    ['Giá 850000000₫, đặt cọc 100000000 vnđ'],
    ['Hotline cố định (024) 3825 1234'],
    ['Mã căn B1-2701 tầng 27 hướng Đông Nam diện tích 113 m²'],
  ])('KHÔNG che nhầm dữ liệu bất động sản: "%s"', (safeText) => {
    expect(maskPii(safeText)).toBe(safeText);
  });
});

describe('pinoRedactConfig & redactObject', () => {
  it('pinoRedactConfig chứa đủ các đường dẫn nhạy cảm bắt buộc', () => {
    expect(pinoRedactConfig.censor).toBe('[REDACTED]');
    expect(pinoRedactConfig.paths).toContain('*.phone');
    expect(pinoRedactConfig.paths).toContain('*.email');
    expect(pinoRedactConfig.paths).toContain('*.phone_enc');
    expect(pinoRedactConfig.paths).toContain('*.email_enc');
    expect(pinoRedactConfig.paths).toContain('req.headers.authorization');
    expect(pinoRedactConfig.paths).toContain('req.headers.cookie');
    expect(pinoRedactConfig.paths).toContain('*.access_token');
    expect(pinoRedactConfig.paths).toContain('*.refresh_token');
    expect(pinoRedactConfig.paths).toContain('*.password');
    expect(pinoRedactConfig.paths).toContain('*.token');
  });

  it('redactObject sao chép sâu, che khóa nhạy cảm và xử lý tham chiếu vòng', () => {
    const createdAt = new Date('2026-12-26T00:00:00.000Z');
    const raw: Record<string, unknown> = {
      customer: {
        name: 'Nguyễn Văn Nam',
        phone: '+84912345678',
        email: 'nam@example.com',
        phone_enc: Buffer.from('cipher'),
      },
      req: {
        headers: {
          authorization: 'Bearer secret',
          cookie: 'sid=abc',
          'x-trace-id': 'trace-1',
        },
      },
      tokens: [{ access_token: 'a1', refresh_token: 'r1', public: 'ok' }],
      createdAt,
    };
    raw['self'] = raw;

    const redacted = redactObject(raw) as Record<string, unknown>;
    expect(redacted).not.toBe(raw);
    expect((redacted['customer'] as Record<string, unknown>)['name']).toBe('Nguyễn Văn Nam');
    expect((redacted['customer'] as Record<string, unknown>)['phone']).toBe('[REDACTED]');
    expect((redacted['customer'] as Record<string, unknown>)['email']).toBe('[REDACTED]');
    expect((redacted['customer'] as Record<string, unknown>)['phone_enc']).toBe('[REDACTED]');
    expect(
      ((redacted['req'] as Record<string, unknown>)['headers'] as Record<string, unknown>)[
        'authorization'
      ],
    ).toBe('[REDACTED]');
    expect(
      ((redacted['req'] as Record<string, unknown>)['headers'] as Record<string, unknown>)[
        'x-trace-id'
      ],
    ).toBe('trace-1');
    expect(((redacted['tokens'] as Record<string, unknown>[])[0] ?? {})['access_token']).toBe(
      '[REDACTED]',
    );
    expect(((redacted['tokens'] as Record<string, unknown>[])[0] ?? {})['public']).toBe('ok');
    expect(redacted['createdAt']).toBeInstanceOf(Date);
    expect(redacted['self']).toBe(redacted);

    // Original object must remain unmodified
    expect((raw['customer'] as Record<string, unknown>)['phone']).toBe('+84912345678');
  });
});
