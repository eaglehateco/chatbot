import { RETRIEVAL_MIN_SIMILARITY, type RetrievedChunk } from '@app/shared-types';

export interface RetrievalThresholdConfig {
  /** Override from `sites.handoff_config` (reads `min_similarity` if valid number in [0, 1]) */
  siteHandoffConfig?: Record<string, unknown> | null | undefined;
  /** Explicit default threshold; falls back to env `RETRIEVAL_MIN_SIMILARITY` then constant 0.55 */
  minSimilarity?: number | undefined;
  /** Optional env map for deterministic unit testing */
  env?: Record<string, string | undefined> | undefined;
}

export type RetrievalEvaluationReason = 'ok' | 'empty' | 'below_threshold';

export interface RetrievalEvaluationResult {
  enough: boolean;
  topSimilarity: number | null;
  threshold: number;
  reason: RetrievalEvaluationReason;
}

function isValidSimilarity(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

export function resolveMinSimilarity(cfg: RetrievalThresholdConfig = {}): number {
  const siteOverride = cfg.siteHandoffConfig?.['min_similarity'];
  if (isValidSimilarity(siteOverride)) {
    return siteOverride;
  }

  if (isValidSimilarity(cfg.minSimilarity)) {
    return cfg.minSimilarity;
  }

  const envMap = cfg.env ?? process.env;
  const rawEnv = envMap['RETRIEVAL_MIN_SIMILARITY'];
  if (rawEnv !== undefined && rawEnv.trim() !== '') {
    const parsed = Number(rawEnv);
    if (isValidSimilarity(parsed)) {
      return parsed;
    }
  }

  return RETRIEVAL_MIN_SIMILARITY;
}

/**
 * Evaluates whether retrieved chunks meet the similarity threshold required to answer
 * instead of handing off to human staff.
 */
export function evaluateRetrieval(
  chunks: readonly Pick<RetrievedChunk, 'similarity'>[],
  cfg: RetrievalThresholdConfig = {},
): RetrievalEvaluationResult {
  const threshold = resolveMinSimilarity(cfg);

  if (chunks.length === 0) {
    return {
      enough: false,
      topSimilarity: null,
      threshold,
      reason: 'empty',
    };
  }

  let topSimilarity = -Infinity;
  for (const chunk of chunks) {
    if (Number.isFinite(chunk.similarity) && chunk.similarity > topSimilarity) {
      topSimilarity = chunk.similarity;
    }
  }

  if (!Number.isFinite(topSimilarity)) {
    return {
      enough: false,
      topSimilarity: null,
      threshold,
      reason: 'empty',
    };
  }

  const enough = topSimilarity >= threshold;
  return {
    enough,
    topSimilarity,
    threshold,
    reason: enough ? 'ok' : 'below_threshold',
  };
}
