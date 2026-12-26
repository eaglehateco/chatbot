const CHARS_PER_VI_TOKEN = 3.5;

export const DEFAULT_MAX_CHUNK_TOKENS = 800;
export const DEFAULT_OVERLAP_TOKENS = 80;

export function estimateVietnameseTokens(text: string): number {
  const cleaned = text.trim();
  if (cleaned.length === 0) return 0;
  return Math.ceil(cleaned.length / CHARS_PER_VI_TOKEN);
}

function normalizeWhitespace(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[\u00A0\u202F]/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** Token budget of a piece including the space that joins it to the next one. */
function tokensWhenJoined(text: string): number {
  return Math.ceil((text.length + 1) / CHARS_PER_VI_TOKEN);
}

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();

function splitByWords(text: string, maxTokens: number): string[] {
  const maxChars = Math.floor(maxTokens * CHARS_PER_VI_TOKEN) - 1;
  const pieces: string[] = [];
  let current = '';
  for (const word of text.split(' ')) {
    if (current && current.length + 1 + word.length > maxChars) {
      pieces.push(current);
      current = '';
    }
    current = current ? `${current} ${word}` : word;
    while (current.length > maxChars) {
      pieces.push(current.slice(0, maxChars));
      current = current.slice(maxChars);
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

/**
 * Splits a paragraph into sentences. Only a "sentence" over the budget (tables, bullet lists
 * without full stops) is split further: by line first, then between words as a last resort.
 */
function splitParagraph(paragraph: string, maxTokens: number): string[] {
  const fits = (s: string): boolean => tokensWhenJoined(s) <= maxTokens;
  return paragraph
    .split(/(?<=[.!?…])\s+/u)
    .flatMap((sentence) => {
      const flat = collapse(sentence);
      if (fits(flat)) return [flat];
      return sentence
        .split('\n')
        .map(collapse)
        .flatMap((line) => (fits(line) ? [line] : splitByWords(line, maxTokens)));
    })
    .filter((s) => s.length > 0);
}

export interface DocumentChunkOptions {
  maxTokens?: number | undefined;
  overlapTokens?: number | undefined;
}

/**
 * Splits a long extracted document into deterministic 500-800 token chunks with 80-token overlap
 * along paragraph/sentence boundaries (a sentence is only cut when it alone exceeds the budget). `maxTokens` is a hard limit.
 */
export function splitDocumentChunks(
  title: string,
  version: string | null,
  extractedText: string,
  options: DocumentChunkOptions = {},
): string[] {
  const normalized = normalizeWhitespace(extractedText);
  if (normalized.length === 0) return [];

  const maxTokens = options.maxTokens ?? DEFAULT_MAX_CHUNK_TOKENS;
  const overlapTokens = options.overlapTokens ?? DEFAULT_OVERLAP_TOKENS;

  const cleanTitle = normalizeWhitespace(title);
  const cleanVersion = version ? normalizeWhitespace(version) : '';
  const prefix = cleanVersion
    ? `Tài liệu "${cleanTitle}" (phiên bản ${cleanVersion}): `
    : `Tài liệu "${cleanTitle}": `;
  const prefixTokens = estimateVietnameseTokens(prefix);
  const bodyMaxTokens = Math.max(100, maxTokens - prefixTokens);

  const units = normalized
    .split(/\n\s*\n/)
    .flatMap((paragraph) => splitParagraph(paragraph, bodyMaxTokens));

  if (units.length === 0) return [];

  const chunks: string[] = [];
  let current: string[] = [];
  let currentTokens = 0;

  const flushChunk = (): void => {
    if (current.length === 0) return;
    const body = current.join(' ').replace(/\s+/g, ' ').trim();
    if (body.length > 0) {
      chunks.push(`${prefix}${body}`);
    }
  };

  const buildOverlap = (prevUnits: string[]): { overlapUnits: string[]; tokens: number } => {
    const overlapUnits: string[] = [];
    let tokens = 0;
    for (let i = prevUnits.length - 1; i >= 0; i -= 1) {
      const u = prevUnits[i];
      if (!u) continue;
      const uTokens = tokensWhenJoined(u);
      if (overlapUnits.length > 0 && tokens + uTokens > overlapTokens) {
        break;
      }
      overlapUnits.unshift(u);
      tokens += uTokens;
      if (tokens >= overlapTokens) break;
    }
    return { overlapUnits, tokens };
  };

  for (const unit of units) {
    const uTokens = tokensWhenJoined(unit);

    if (current.length > 0 && currentTokens + uTokens > bodyMaxTokens) {
      flushChunk();
      const { overlapUnits, tokens } = buildOverlap(current);
      // Avoid infinite overlap if overlap + new unit already exceeds budget
      if (tokens + uTokens <= bodyMaxTokens) {
        current = [...overlapUnits, unit];
        currentTokens = tokens + uTokens;
      } else {
        current = [unit];
        currentTokens = uTokens;
      }
    } else {
      current.push(unit);
      currentTokens += uTokens;
    }
  }

  flushChunk();
  return chunks;
}
