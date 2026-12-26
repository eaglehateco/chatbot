import type { EmbeddingProvider } from '@app/shared-types';
import { FakeEmbeddingProvider } from '@app/core-utils';
import type { WorkerConfig } from '../../config/env';

/**
 * Factory for creating the configured `EmbeddingProvider`.
 * Uses `FakeEmbeddingProvider` from `@app/core-utils` in T04; T07 adds the real
 * `GeminiEmbeddingProvider` inside `@app/llm` and wires it here via configuration.
 */
export function createEmbeddingProvider(
  _config: Pick<WorkerConfig, 'NODE_ENV' | 'GEMINI_API_KEY'>,
): EmbeddingProvider {
  return new FakeEmbeddingProvider();
}
