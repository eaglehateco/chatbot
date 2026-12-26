const CHARS_PER_VI_TOKEN = 3.5;

export const DEFAULT_MIN_CHUNK_TOKENS = 500;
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

function splitParagraphIntoSentences(paragraph: string): string[] {
  const cleaned = paragraph.replace(/\s+/g, ' ').trim();
  if (cleaned.length === 0) return [];
  // Split after sentence-ending punctuation followed by whitespace
  const parts = cleaned.split(/(?<=[.!?…])\s+/u).map((s) => s.trim());
  return parts.filter((s) => s.length > 0);
}

export interface DocumentChunkOptions {
  minTokens?: number | undefined;
  maxTokens?: number | undefined;
  overlapTokens?: number | undefined;
}

/**
 * Splits a long extracted document into deterministic 500-800 token chunks with 80-token overlap
 * along paragraph/sentence boundaries (never splitting mid-sentence when sentences fit the budget).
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

  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  const units: string[] = [];
  for (const para of paragraphs) {
    if (estimateVietnameseTokens(para) <= bodyMaxTokens) {
      units.push(para.replace(/\s+/g, ' ').trim());
    } else {
      const sentences = splitParagraphIntoSentences(para);
      for (const s of sentences) {
        units.push(s);
      }
    }
  }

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
      const uTokens = estimateVietnameseTokens(u);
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
    const uTokens = estimateVietnameseTokens(unit);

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
