import type { HandoffReason } from '@app/shared-types';
import type { TicketDetails, TicketListItem } from './ticket.repository';
import { hideLinks, truncate } from './text';

/** Both Messenger and Zalo Bot accept at most 2,000 characters per message */
/** Messenger and Zalo both stop at 2000 characters */
const MAX_MESSAGE_CHARS = 1_900;
const MAX_QUESTION_CHARS = 800;
const MAX_SUMMARY_CHARS = 700;
const MAX_NAME_CHARS = 80;
const MAX_LIST_QUESTION_CHARS = 80;

const REASON_LABELS: Record<HandoffReason, string> = {
  no_data: 'không có dữ liệu',
  low_score: 'câu trả lời chưa đủ tin cậy',
  timeout: 'xử lý quá thời gian',
  llm_error: 'AI tạm lỗi',
  customer_request: 'khách yêu cầu gặp tư vấn viên',
  sales_ready: 'khách sẵn sàng mua/hẹn xem',
};
const PRIORITY_LABELS: Record<number, string> = { 1: 'cao', 2: 'thường', 3: 'thấp' };

export const COMMAND_HELP = [
  'Các lệnh:',
  'BATDAU: bắt đầu ca, xem ticket đang chờ',
  'NHAN <số>: nhận xử lý ticket',
  'XONG <số> <ghi chú>: đóng ticket',
  'DS: danh sách ticket',
  'NGHI: kết thúc ca',
].join('\n');

export interface CustomerContact {
  phone: string | null;
  email: string | null;
}

function oneLine(text: string, max: number): string {
  return truncate(hideLinks(text).replace(/\s+/g, ' ').trim(), max);
}

/** `+84912345678` -> `0912345678`, which phones recognise as tappable */
function displayPhone(phone: string): string {
  return phone.replace(/^\+84/, '0');
}

function contactLine(contact: CustomerContact): string {
  const parts = [contact.phone && displayPhone(contact.phone), contact.email].filter(Boolean);
  return parts.length > 0 ? parts.join(' - ') : 'không có thông tin liên hệ';
}

function ticketBody(ticket: TicketDetails, contact: CustomerContact): string[] {
  return [
    `Dự án: ${ticket.projectName ?? 'chưa xác định'}`,
    `Khách: ${oneLine(ticket.customerName, MAX_NAME_CHARS)} - ${contactLine(contact)}`,
    `Câu hỏi: "${truncate(hideLinks(ticket.question), MAX_QUESTION_CHARS)}"`,
    ...(ticket.summary ? [truncate(hideLinks(ticket.summary), MAX_SUMMARY_CHARS)] : []),
    `Lý do chuyển: ${REASON_LABELS[ticket.reason]}`,
  ];
}

/** Always spells out the NHAN command, so it works without buttons (Zalo Bot has none). */
export function buildTicketMessage(ticket: TicketDetails, contact: CustomerContact): string {
  const lines = [
    `🔔 TICKET #${ticket.ticketNo} - Cần tư vấn (ưu tiên: ${PRIORITY_LABELS[ticket.priority] ?? 'thường'})`,
    ...ticketBody(ticket, contact),
    `Nhắn NHAN ${ticket.ticketNo} để nhận xử lý.`,
  ];
  return truncate(lines.join('\n'), MAX_MESSAGE_CHARS);
}

/**
 * Sent when a platform rejects the ticket because of words the customer typed: staff still get the
 * contact details and can take the ticket.
 */
export function buildRedactedTicketMessage(
  ticket: TicketDetails,
  contact: CustomerContact,
): string {
  return [
    `🔔 TICKET #${ticket.ticketNo} - Cần tư vấn`,
    `Khách: ${contactLine(contact)}`,
    'Nội dung câu hỏi bị nền tảng từ chối gửi, vui lòng hỏi lại khách.',
    `Nhắn NHAN ${ticket.ticketNo} để nhận xử lý.`,
  ].join('\n');
}

export function buildAckSuccessMessage(ticket: TicketDetails, contact: CustomerContact): string {
  const lines = [
    `✅ Bạn đã nhận ticket #${ticket.ticketNo}.`,
    ...ticketBody(ticket, contact),
    `Xong việc, nhắn XONG ${ticket.ticketNo} <ghi chú>.`,
  ];
  return truncate(lines.join('\n'), MAX_MESSAGE_CHARS);
}

export function buildListMessage(items: TicketListItem[]): string {
  if (items.length === 0) return 'Hiện không có ticket nào đang chờ.';
  const lines = items.map(
    (t) =>
      `#${t.ticketNo} ${t.mine ? '(của bạn)' : '(chưa ai nhận)'}: ${oneLine(t.question, MAX_LIST_QUESTION_CHARS)}`,
  );
  return truncate(['Ticket đang mở:', ...lines].join('\n'), MAX_MESSAGE_CHARS);
}
