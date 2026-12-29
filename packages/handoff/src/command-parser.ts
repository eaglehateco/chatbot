import { foldText } from './text';

export type StaffCommand =
  | { kind: 'link'; code: string }
  | { kind: 'start' }
  | { kind: 'ack'; ticketNo: number }
  | { kind: 'resolve'; ticketNo: number; note: string | null }
  | { kind: 'list' }
  | { kind: 'end_shift' }
  | { kind: 'unknown' };

const TICKET_NO = '#?\\s*(\\d{1,10})';

/** Reads a staff message or a Messenger button payload. Accents, case and spacing do not matter. */
export function parseStaffCommand(raw: string): StaffCommand {
  const text = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  const folded = foldText(text);

  const link = /^dang ?ky ([a-z0-9]{8})$/.exec(folded);
  if (link?.[1]) return { kind: 'link', code: link[1].toUpperCase() };
  if (/^(?:bat ?dau|renew)$/.test(folded)) return { kind: 'start' };
  if (folded === 'ds') return { kind: 'list' };
  if (folded === 'nghi') return { kind: 'end_shift' };

  const ack = new RegExp(`^(?:nhan ?|ack:)${TICKET_NO}$`).exec(folded);
  if (ack?.[1] && Number(ack[1]) > 0) return { kind: 'ack', ticketNo: Number(ack[1]) };

  const resolve = new RegExp(`^xong ?${TICKET_NO}(?: (.+))?$`).exec(folded);
  if (resolve?.[1] && Number(resolve[1]) > 0) {
    // The note is taken from the original text so its accents survive
    const note = /^\S+?\s*#?\s*\d+\s+(.+)$/u.exec(text)?.[1]?.trim();
    return { kind: 'resolve', ticketNo: Number(resolve[1]), note: note || null };
  }
  return { kind: 'unknown' };
}
