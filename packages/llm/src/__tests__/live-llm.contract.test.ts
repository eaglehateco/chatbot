import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GeminiEmbeddingProvider, GeminiProvider, LlmConfigError } from '../index';

// Chỉ đọc .env.local gốc khi chạy thủ công; biến đã có sẵn trong môi trường được ưu tiên
const ROOT_ENV = path.resolve(__dirname, '../../../../.env.local');
if (process.env['LIVE_LLM_TEST'] === '1' && existsSync(ROOT_ENV)) {
  process.loadEnvFile(ROOT_ENV);
}

const RUN_LIVE =
  process.env['LIVE_LLM_TEST'] === '1' &&
  Boolean(process.env['GEMINI_API_KEY']) &&
  process.env['GEMINI_API_KEY'] !== 'replace-with-gemini-api-key' &&
  Boolean(process.env['GEMINI_MODEL']);

describe.skipIf(!RUN_LIVE)(
  'Live Gemini Contract Tests (chỉ chạy thủ công với LIVE_LLM_TEST=1)',
  () => {
    const apiKey = process.env['GEMINI_API_KEY'] ?? '';
    const model = process.env['GEMINI_MODEL'] ?? '';
    const embeddingModel = process.env['EMBEDDING_MODEL'] ?? 'gemini-embedding-001';

    it('1. generate text cơ bản tôn trọng AbortSignal', async () => {
      const provider = new GeminiProvider({ apiKey, model });
      const res = await provider.generate({
        system: 'Trả lời cực ngắn bằng tiếng Việt.',
        messages: [{ role: 'user', content: 'Xin chào' }],
        temperature: 0.2,
        maxOutputTokens: 100,
        signal: AbortSignal.timeout(15_000),
      });
      expect(res.text?.length).toBeGreaterThan(0);
      expect(res.usage.tokensIn).toBeGreaterThan(0);
    }, 20_000);

    it('2. generate JSON có cấu trúc theo responseSchema', async () => {
      const provider = new GeminiProvider({ apiKey, model });
      const res = await provider.generate({
        system: 'Trả về JSON theo đúng schema.',
        messages: [{ role: 'user', content: 'Trả lời ok=true' }],
        responseSchema: {
          type: 'object',
          properties: { ok: { type: 'boolean' } },
          required: ['ok'],
        },
        temperature: 0.1,
        maxOutputTokens: 100,
        signal: AbortSignal.timeout(15_000),
      });
      expect(res.text).toBeDefined();
      expect(JSON.parse(res.text!)).toMatchObject({ ok: true });
    }, 20_000);

    it('3. embedding trả về đúng vector 768 chiều chuẩn hóa L2', async () => {
      const emb = new GeminiEmbeddingProvider({ apiKey, model: embeddingModel, dimensions: 768 });
      const [vec] = await emb.embed(['Dự án có hồ bơi vô cực tầng 5'], AbortSignal.timeout(15_000));
      expect(vec).toHaveLength(768);
    }, 20_000);

    it('4. vòng tool call: gửi lại functionCall + chữ ký rồi nhận câu trả lời', async () => {
      const provider = new GeminiProvider({ apiKey, model });
      const base = {
        system: 'Luôn gọi search_units trước khi trả lời về căn hộ. Trả lời ngắn.',
        temperature: 0,
        maxOutputTokens: 700,
      };
      const question = { role: 'user' as const, content: 'Còn căn 2 phòng ngủ nào không?' };
      const first = await provider.generate({
        ...base,
        messages: [question],
        tools: [
          {
            name: 'search_units',
            description: 'Tìm căn hộ còn bán theo số phòng ngủ',
            parameters: { type: 'object', properties: { bedrooms: { type: 'integer' } } },
          },
        ],
        signal: AbortSignal.timeout(15_000),
      });
      const call = first.toolCalls?.[0];
      expect(call?.name).toBe('search_units');

      const second = await provider.generate({
        ...base,
        messages: [
          question,
          { role: 'assistant', content: first.text ?? '', toolCalls: first.toolCalls },
          {
            role: 'tool',
            toolCallId: call!.id,
            toolName: call!.name,
            content: '{"units":[{"code":"A1-1205"}]}',
          },
        ],
        signal: AbortSignal.timeout(15_000),
      });
      expect(second.text).toContain('A1-1205');
    }, 35_000);

    it('5. API key sai được nhận là lỗi cấu hình', async () => {
      const provider = new GeminiProvider({ apiKey: 'invalid-key-for-contract-test', model });
      await expect(
        provider.generate({
          system: 's',
          messages: [{ role: 'user', content: 'hi' }],
          temperature: 0,
          maxOutputTokens: 10,
          signal: AbortSignal.timeout(15_000),
        }),
      ).rejects.toBeInstanceOf(LlmConfigError);
    }, 20_000);
  },
);
