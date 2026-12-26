import { describe, expect, it } from 'vitest';
import { isVietnamMobile, normalizeEmail, normalizePhoneVN, phoneLast4 } from './normalize';

describe('normalizePhoneVN & isVietnamMobile (>= 20 ca đúng, >= 15 ca sai)', () => {
  it.each([
    ['0912345678', '+84912345678'],
    ['0912 345 678', '+84912345678'],
    ['091.234.5678', '+84912345678'],
    ['0912-345-678', '+84912345678'],
    ['84912345678', '+84912345678'],
    ['+84912345678', '+84912345678'],
    ['+84 912 345 678', '+84912345678'],
    ['(+84)912345678', '+84912345678'],
    ['(+84) 912.345.678', '+84912345678'],
    ['(84) 912-345-678', '+84912345678'],
    ['0321234567', '+84321234567'],
    ['0398 765 432', '+84398765432'],
    ['0561.234.567', '+84561234567'],
    ['0589-000-111', '+84589000111'],
    ['0701234567', '+84701234567'],
    ['+84 798 111 222', '+84798111222'],
    ['0812345678', '+84812345678'],
    ['84888123456', '+84888123456'],
    ['0909\u00A0123\u00A0456', '+84909123456'], // NBSP
    ['  +84 965 432 100  ', '+84965432100'],
    ['0355.666.777', '+84355666777'],
  ])('chuẩn hóa hợp lệ: "%s" -> "%s"', (raw, expected) => {
    expect(normalizePhoneVN(raw)).toBe(expected);
    expect(isVietnamMobile(raw)).toBe(true);
  });

  it.each([
    [''],
    ['   '],
    ['091234567'], // thiếu 1 số
    ['09123456789'], // thừa 1 số
    ['0123456789'], // đầu số cũ 01
    ['01691234567'], // 11 số cũ
    ['02438251234'], // cố định Hà Nội 024
    ['02838221234'], // cố định TP.HCM 028
    ['0412345678'], // đầu 04 không hợp lệ
    ['0612345678'], // đầu 06 không hợp lệ
    ['091234567a'], // chứa chữ cái
    ['+840912345678'], // thừa số 0 sau +84
    ['+14155552671'], // mã quốc gia Mỹ
    ['912345678'], // thiếu 0 hoặc 84
    ['091(234)5678'], // ngoặc sai vị trí
    ['0912+345678'], // dấu + sai vị trí
    ['3.200.000.000'], // giá tiền
  ])('từ chối SĐT sai: "%s"', (raw) => {
    expect(normalizePhoneVN(raw)).toBeNull();
    expect(isVietnamMobile(raw)).toBe(false);
  });
});

describe('normalizeEmail & phoneLast4', () => {
  it.each([
    ['  Nam.Nguyen@Example.COM ', 'nam.nguyen@example.com'],
    ['user+tag@sub.domain.vn', 'user+tag@sub.domain.vn'],
    ['a_b-c@company.co.uk', 'a_b-c@company.co.uk'],
  ])('email hợp lệ: "%s" -> "%s"', (raw, expected) => {
    expect(normalizeEmail(raw)).toBe(expected);
  });

  it.each([
    [''],
    ['plainaddress'],
    ['a@@b.com'],
    ['user @example.com'],
    ['.user@example.com'],
    ['user.@example.com'],
    ['us..er@example.com'],
    ['user@localhost'],
    ['user@example..com'],
    ['user@-example.com'],
    ['user@example.c'],
    [`${'a'.repeat(245)}@example.com`], // > 254 chars
  ])('từ chối email sai: "%s"', (raw) => {
    expect(normalizeEmail(raw)).toBeNull();
  });

  it('phoneLast4 lấy đúng 4 số cuối và báo lỗi nếu quá ngắn', () => {
    expect(phoneLast4('+84912345678')).toBe('5678');
    expect(() => phoneLast4('123')).toThrow(RangeError);
  });
});
