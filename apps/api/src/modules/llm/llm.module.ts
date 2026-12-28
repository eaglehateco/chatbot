import { Module } from '@nestjs/common';
import type { Logger } from 'pino';
import { createEmbeddingProvider, createLlmRouter, LlmConfigError } from '@app/llm';
import { DI_TOKENS, type Clock, type EmbeddingProvider } from '@app/shared-types';
import { createLogger } from '../../common/logger';
import { EMBEDDING_PROVIDER, LLM_ROUTER } from './llm.tokens';

const LLM_LOGGER_TOKEN = Symbol('LLM_LOGGER');

/**
 * Proxy lười khi chưa cấu hình EMBEDDING_MODEL hoặc GEMINI_API_KEY trong env cục bộ,
 * để API vẫn khởi động được `/healthz`/`/readyz` nhưng báo lỗi cấu hình rõ ngay khi gọi `embed()`.
 */
class UnconfiguredEmbeddingProvider implements EmbeddingProvider {
  readonly name = 'unconfigured';
  readonly model = '__SET_ME__';
  readonly dimensions = 768;

  constructor(private readonly reason: string) {}

  async embed(_texts: string[], _signal?: AbortSignal): Promise<number[][]> {
    throw new LlmConfigError(this.reason);
  }
}

/**
 * Lớp bọc NestJS mỏng quanh `@app/llm`.
 * Xuất token `LLM_ROUTER` và `EMBEDDING_PROVIDER` (`DI_TOKENS.EMBEDDING_PROVIDER`) để T05, T08 inject.
 */
@Module({
  providers: [
    {
      provide: LLM_LOGGER_TOKEN,
      useFactory: (): Logger => createLogger(process.env['LOG_LEVEL'] ?? 'info'),
    },
    {
      provide: LLM_ROUTER,
      inject: [LLM_LOGGER_TOKEN, { token: DI_TOKENS.CLOCK, optional: true }],
      useFactory: (logger: Logger, clock: Clock | undefined) => {
        const { router } = createLlmRouter(
          {
            geminiApiKey: process.env['GEMINI_API_KEY'],
            geminiBaseUrl: process.env['GEMINI_BASE_URL'],
          },
          { logger, clock },
        );
        return router;
      },
    },
    {
      provide: EMBEDDING_PROVIDER,
      inject: [LLM_LOGGER_TOKEN],
      useFactory: (logger: Logger): EmbeddingProvider => {
        const apiKey = process.env['GEMINI_API_KEY'];
        const embeddingModel = process.env['EMBEDDING_MODEL'];
        if (!apiKey || apiKey.trim().length === 0) {
          logger.warn({}, 'GEMINI_API_KEY is not set; embedding calls will fail until configured');
          return new UnconfiguredEmbeddingProvider(
            'Thiếu biến môi trường GEMINI_API_KEY cho EmbeddingProvider',
          );
        }
        if (
          !embeddingModel ||
          embeddingModel.trim().length === 0 ||
          embeddingModel.trim() === '__SET_ME__'
        ) {
          logger.warn({}, 'EMBEDDING_MODEL is not set; embedding calls will fail until configured');
          return new UnconfiguredEmbeddingProvider(
            'Chưa cấu hình biến môi trường EMBEDDING_MODEL cho EmbeddingProvider',
          );
        }
        return createEmbeddingProvider(
          {
            geminiApiKey: apiKey,
            model: embeddingModel,
            dimensions: 768,
            baseUrl: process.env['GEMINI_BASE_URL'],
            // API chỉ embed câu hỏi của khách; tài liệu do worker lập chỉ mục
            defaultTaskType: 'RETRIEVAL_QUERY',
            // gemini-embedding-2 bỏ qua taskType: đặt EMBEDDING_SEND_TASK_TYPE=false
            sendTaskType: process.env['EMBEDDING_SEND_TASK_TYPE'] !== 'false',
          },
          { logger },
        );
      },
    },
  ],
  exports: [LLM_ROUTER, EMBEDDING_PROVIDER],
})
export class LlmModule {}
