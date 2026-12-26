import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  extractAreasM2,
  extractMoneyVnd,
  formatAreaM2,
  formatVndWords,
  matchesAny,
} from './vn-format';

describe('formatVndWords', () => {
  it.each([
    [0, '0 đồng'],
    [16_000, '16.000 đồng'],
    [500_000, '500.000 đồng'],
    [1_000_000, '1 triệu đồng'],
    [1_500_000, '1,5 triệu đồng'],
    [1_250_000, '1,25 triệu đồng'],
    [1_255_000, '1.255.000 đồng'], // không làm tròn mất thông tin
    [850_000_000, '850 triệu đồng'],
    [3_000_000_000, '3 tỷ đồng'],
    [3_200_000_000, '3,2 tỷ đồng'],
    [3_250_000_000, '3,25 tỷ đồng'],
    [3_205_000_000, '3.205.000.000 đồng'], // không làm tròn mất thông tin
  ])('định dạng đúng: %d -> "%s"', (input, expected) => {
    expect(formatVndWords(input)).toBe(expected);
  });

  it('ném RangeError với số âm, NaN, Infinity, hoặc số thập phân', () => {
    expect(() => formatVndWords(-1)).toThrow(RangeError);
    expect(() => formatVndWords(Number.NaN)).toThrow(RangeError);
    expect(() => formatVndWords(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => formatVndWords(12.5)).toThrow(RangeError);
  });
});

describe('extractMoneyVnd', () => {
  it.each([
    ['Căn A1-1205 giá 3,2 tỷ', [3_200_000_000]],
    ['Ngân sách khoảng 3.2 tỷ', [3_200_000_000]],
    ['Giá bán 3 tỷ 200 triệu', [3_200_000_000]],
    ['Giá tầm 3 tỷ 2', [3_200_000_000]],
    ['Giá 3 tỷ 25 cho căn góc', [3_250_000_000]],
    ['Giá niêm yết 3.200.000.000', [3_200_000_000]],
    ['Tổng giá 3200000000', [3_200_000_000]],
    ['Giá 3.200.000.000đ', [3_200_000_000]],
    ['Giá 3.200.000.000 ₫', [3_200_000_000]],
    ['Giá 3,2\u00A0tỷ\u00A0đồng', [3_200_000_000]], // NBSP
    ['Căn studio 850 triệu', [850_000_000]],
    ['Ưu đãi 850tr', [850_000_000]],
    ['Giá từ 1,5 tỷ/căn', [1_500_000_000]],
    ['Đơn giá khoảng 60 triệu/m2', [60_000_000]],
    ['Đặt cọc 50.000.000 đồng, còn lại 3,2 tỷ đồng', [50_000_000, 3_200_000_000]],
    ['Phí quản lý 16.000 đ/m2', [16_000]],
    ['Giá 3,200,000,000 VND', [3_200_000_000]],
    ['Tổng 3,350,000,000 nhé', [3_350_000_000]],
    ['Giá 3,205 tỷ', [3_205_000_000]],
    ['Giá 3,2055 tỷ', [3_205_500_000]],
    ['Giá 1.500 triệu', [1_500_000_000]],
    ['Tổng đầu tư 1.200 tỷ', [1_200_000_000_000]],
    ['Giá 3 tỷ 12/2026 bàn giao', [3_000_000_000]],
    ['Tôi muốn tìm căn 3 tỷ 2 phòng ngủ hướng Đông Nam', [3_000_000_000]],
  ])('trích đúng tiền: "%s" -> %j', (text, expected) => {
    expect(extractMoneyVnd(text)).toEqual(expected);
  });

  it.each([
    ['Căn A1-1205 tầng 12, 2 phòng ngủ, diện tích 68 m2, bàn giao năm 2027'],
    ['Chiết khấu 4%, hỗ trợ vay 70% trong 25 năm'],
    ['Các căn 101,102,103 tầng 1'],
    ['Liên hệ SĐT 0912345678 hoặc 84912345678'],
    ['Diện tích tim tường 74,5 m² và thông thủy 68,5 mét vuông'],
  ])('KHÔNG nhầm số không phải tiền: "%s"', (text) => {
    expect(extractMoneyVnd(text)).toEqual([]);
  });

  it('khứ hồi trên 50 giá trị đẹp: extractMoneyVnd(formatVndWords(n)) luôn chứa n', () => {
    const niceValues = [
      0, 16_000, 50_000, 100_000, 250_000, 500_000, 990_000, 1_000_000, 1_200_000, 1_250_000,
      1_500_000, 2_750_000, 5_000_000, 10_000_000, 25_000_000, 50_000_000, 60_000_000, 75_500_000,
      100_000_000, 150_000_000, 200_000_000, 350_000_000, 480_000_000, 500_000_000, 650_000_000,
      720_000_000, 850_000_000, 950_000_000, 1_000_000_000, 1_200_000_000, 1_500_000_000,
      1_650_000_000, 1_750_000_000, 2_000_000_000, 2_350_000_000, 2_480_000_000, 2_950_000_000,
      3_000_000_000, 3_150_000_000, 3_200_000_000, 3_205_000_000, 3_250_000_000, 3_480_000_000,
      3_750_000_000, 4_500_000_000, 5_250_000_000, 5_850_000_000, 6_150_000_000, 6_950_000_000,
      7_000_000_000,
    ];
    expect(niceValues).toHaveLength(50);

    for (const n of niceValues) {
      const formatted = formatVndWords(n);
      const extracted = extractMoneyVnd(formatted);
      expect(extracted).toContain(n);
    }
  });

  it('property-based (fast-check): formatVndWords không bao giờ làm mất thông tin số nguyên', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 10_000_000_000_000 }), (n) => {
        const words = formatVndWords(n);
        const extracted = extractMoneyVnd(words);
        expect(extracted).toEqual([n]);
      }),
      { numRuns: 200 },
    );
  });
});

describe('formatAreaM2, extractAreasM2 & matchesAny', () => {
  it('formatAreaM2 định dạng đúng chuẩn VN', () => {
    expect(formatAreaM2(68)).toBe('68 m2');
    expect(formatAreaM2(68.5)).toBe('68,5 m2');
    expect(formatAreaM2(68.25)).toBe('68,25 m2');
    expect(() => formatAreaM2(0)).toThrow(RangeError);
    expect(() => formatAreaM2(-10)).toThrow(RangeError);
  });

  it.each([
    ['Diện tích thông thủy 68 m2', [68]],
    ['Căn hộ 68m2 và ban công 4,5m²', [68, 4.5]],
    ['Diện tích 68,5 m² (tim tường 74.25m2)', [68.5, 74.25]],
    ['Phòng rộng 68 mét vuông', [68]],
    ['Khu đất 35.000 m2, sảnh 1.200,5 m²', [35_000, 1_200.5]],
    ['Rộng 68,125 m2', [68.125]],
    ['Rộng 68,5\u00A0mét\u00A0vuông', [68.5]],
  ])('extractAreasM2 dương tính: "%s" -> %j', (text, expected) => {
    expect(extractAreasM2(text)).toEqual(expected);
  });

  it.each([
    ['Đơn giá 60 triệu/m2'],
    ['Giá bán 48.837.209 đồng/m2'],
    ['Phí quản lý 16.000đ/m²'],
    ['Giá 3,2 tỷ đồng, tầng 12, 2 phòng ngủ'],
  ])('extractAreasM2 âm tính (không nhầm đơn giá /m2): "%s"', (text) => {
    expect(extractAreasM2(text)).toEqual([]);
  });

  it('matchesAny kiểm tra khớp chính xác và khớp có dung sai', () => {
    expect(matchesAny(3_200_000_000, [3_150_000_000, 3_200_000_000])).toBe(true);
    expect(matchesAny(3_200_000_001, [3_200_000_000])).toBe(false);
    expect(matchesAny(68.5, [68.48], 0.05)).toBe(true);
    expect(matchesAny(68.5, [68.4], 0.05)).toBe(false);
    expect(matchesAny(Number.NaN, [100], 1)).toBe(false);
    expect(matchesAny(100, [100], -1)).toBe(false);
  });
});
