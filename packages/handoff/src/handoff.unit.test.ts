import { describe, expect, it } from 'vitest';
import { parseStaffCommand } from './command-parser';
import { buildAckSuccessMessage, buildListMessage, buildTicketMessage } from './message-builder';
import { hideLinks, truncate } from './text';
import type { TicketDetails } from './ticket.repository';

describe('parseStaffCommand', () => {
  it.each([
    ['DANGKY AB12CD34', { kind: 'link', code: 'AB12CD34' }],
    ['đăng ký ab12cd34', { kind: 'link', code: 'AB12CD34' }],
    ['Dang ky  ab12cd34 ', { kind: 'link', code: 'AB12CD34' }],
    ['DANGKY AB12CD3', { kind: 'unknown' }],
    ['DANGKY AB12CD345', { kind: 'unknown' }],
    ['DANGKY', { kind: 'unknown' }],
    ['BATDAU', { kind: 'start' }],
    ['Bắt đầu', { kind: 'start' }],
    ['RENEW', { kind: 'start' }],
    ['NHAN 1042', { kind: 'ack', ticketNo: 1042 }],
    ['nhận 1042', { kind: 'ack', ticketNo: 1042 }],
    ['nhan1042', { kind: 'ack', ticketNo: 1042 }],
    ['nhan#1042', { kind: 'ack', ticketNo: 1042 }],
    ['Nhận # 1042', { kind: 'ack', ticketNo: 1042 }],
    ['  NHAN\n1042 ', { kind: 'ack', ticketNo: 1042 }],
    ['ACK:1042', { kind: 'ack', ticketNo: 1042 }],
    ['NHAN', { kind: 'unknown' }],
    ['NHAN 0', { kind: 'unknown' }],
    ['NHAN -5', { kind: 'unknown' }],
    ['NHAN 12345678901', { kind: 'unknown' }],
    ['NHAN 10 20', { kind: 'unknown' }],
    ['ACK:abc', { kind: 'unknown' }],
    ['XONG 1042', { kind: 'resolve', ticketNo: 1042, note: null }],
    ['xong #1042 Đã gọi khách', { kind: 'resolve', ticketNo: 1042, note: 'Đã gọi khách' }],
    ['XONG1042 ok', { kind: 'resolve', ticketNo: 1042, note: 'ok' }],
    ['Xong 7 hẹn 9h ngày 12', { kind: 'resolve', ticketNo: 7, note: 'hẹn 9h ngày 12' }],
    ['XONG', { kind: 'unknown' }],
    ['DS', { kind: 'list' }],
    ['ds', { kind: 'list' }],
    ['NGHI', { kind: 'end_shift' }],
    ['Nghỉ', { kind: 'end_shift' }],
    ['xin chào', { kind: 'unknown' }],
    ['', { kind: 'unknown' }],
  ])('%j -> %j', (raw, expected) => {
    expect(parseStaffCommand(raw)).toEqual(expected);
  });

  it('hiểu chữ có dấu ở dạng tổ hợp (NFD) như bàn phím iPhone gửi', () => {
    expect(parseStaffCommand('Nhận 5'.normalize('NFD'))).toEqual({ kind: 'ack', ticketNo: 5 });
    expect(parseStaffCommand('Xong 5 Đã gọi'.normalize('NFD'))).toEqual({
      kind: 'resolve',
      ticketNo: 5,
      note: 'Đã gọi',
    });
  });
});

const ticket: TicketDetails = {
  id: 't',
  ticketNo: 1042,
  status: 'pending',
  reason: 'no_data',
  priority: 1,
  question: 'Dự án có hỗ trợ vay ngân hàng không?',
  summary: null,
  projectId: null,
  projectName: 'Sunrise Riverside',
  customerName: 'Nguyễn Văn Nam',
  phoneEnc: null,
  emailEnc: null,
  handoffConfig: {},
};
const contact = { phone: '+84912345678', email: 'nam@example.com' };

describe('dựng tin nhắn', () => {
  it('đủ thông tin và luôn ghi lệnh NHAN (Zalo không có nút)', () => {
    const text = buildTicketMessage(ticket, contact);
    expect(text).toContain('TICKET #1042');
    expect(text).toContain('ưu tiên: cao');
    expect(text).toContain('Nguyễn Văn Nam - 0912345678 - nam@example.com');
    expect(text).toContain('Nhắn NHAN 1042');
  });

  it('không vượt 2.000 ký tự và không mất lệnh NHAN khi nội dung rất dài', () => {
    const long = { ...ticket, question: '🏠'.repeat(3000), summary: 'á'.repeat(5000) };
    for (const text of [buildTicketMessage(long, contact), buildAckSuccessMessage(long, contact)]) {
      expect(text.length).toBeLessThanOrEqual(2000);
      expect(text.isWellFormed()).toBe(true);
    }
    expect(buildTicketMessage(long, contact)).toContain('Nhắn NHAN 1042');
  });

  it('ẩn liên kết khách nhập ở câu hỏi, tóm tắt và tên', () => {
    const text = buildTicketMessage(
      {
        ...ticket,
        question: 'Xem https://evil.example/a?b=1 giúp',
        summary: 'www.xau.com',
        customerName: 'Nam bit.ly/abc',
      },
      contact,
    );
    expect(text).not.toMatch(/evil|xau\.com|bit\.ly/);
    expect(text).toContain('[liên kết đã ẩn]');
  });

  it('không nhầm giá, mã căn, email thành liên kết', () => {
    const text = 'Căn A1.05 giá 3.200.000.000 đ, 68.5 m2, mail nam@example.com.';
    expect(hideLinks(text)).toBe(text);
  });

  it('truncate không cắt đôi emoji', () => {
    expect(truncate('ab🏠cd', 4).isWellFormed()).toBe(true);
    expect(truncate('abc', 3)).toBe('abc');
  });

  it('danh sách trống có thông báo rõ ràng', () => {
    expect(buildListMessage([])).toContain('không có ticket');
    expect(buildListMessage([{ ticketNo: 3, question: 'Hỏi giá', mine: true }])).toContain('#3');
  });
});
