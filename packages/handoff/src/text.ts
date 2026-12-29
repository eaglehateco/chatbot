/** Lowercase, no Vietnamese accents, single spaces. Used to compare questions and read commands. */
export function foldText(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const HIDDEN_LINK = '[liên kết đã ẩn]';
const URL_REGEX = /(?:\b[a-z][a-z0-9+.-]*:\/\/|\bwww\.)\S+/giu;
const BARE_DOMAIN_REGEX =
  /(?<![\p{L}\p{N}@.-])(?:[a-z0-9-]+\.)+(?:com|net|org|vn|info|xyz|top|io|me|link|site|online|shop|club|app|dev|cc|ly|gl|co|ru|cn)(?![\p{L}\p{N}])(?:[/:?#]\S*)?/giu;

/** Chat apps turn domains into tappable links, so links typed by a customer never reach staff. */
export function hideLinks(text: string): string {
  return text.replace(URL_REGEX, HIDDEN_LINK).replace(BARE_DOMAIN_REGEX, HIDDEN_LINK);
}

/** Cuts to at most `max` UTF-16 units (how both platforms count) without splitting an emoji. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end).trimEnd()}…`;
}
