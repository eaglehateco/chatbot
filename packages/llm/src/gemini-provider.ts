import { randomUUID } from 'node:crypto';
import {
  type Clock,
  LLMError,
  type LLMMessage,
  type LLMProvider,
  type LLMRequest,
  type LLMResult,
  type LLMToolCall,
  type ToolDef,
} from '@app/shared-types';
import { LlmConfigError, PLACEHOLDER_MODEL } from './config';
import { isGeminiAuthFailure } from './gemini-errors';
import { type LlmLogger, noopLogger, summarizePromptForLog } from './metrics';

export const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

export interface GeminiSafetySetting {
  category:
    | 'HARM_CATEGORY_HARASSMENT'
    | 'HARM_CATEGORY_HATE_SPEECH'
    | 'HARM_CATEGORY_SEXUALLY_EXPLICIT'
    | 'HARM_CATEGORY_DANGEROUS_CONTENT';
  threshold: 'BLOCK_LOW_AND_ABOVE' | 'BLOCK_MEDIUM_AND_ABOVE' | 'BLOCK_ONLY_HIGH' | 'BLOCK_NONE';
}

export const DEFAULT_GEMINI_SAFETY_SETTINGS: readonly GeminiSafetySetting[] = [
  { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
  { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
  { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
  { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
];

const BLOCKED_FINISH_REASONS = new Set([
  'SAFETY',
  'RECITATION',
  'PROHIBITED_CONTENT',
  'BLOCKLIST',
  'SPII',
]);

export interface GeminiProviderOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;
  perCallTimeoutMs?: number;
  /** Bật responseMimeType='application/json' + responseSchema khi req.responseSchema có giá trị (mặc định true) */
  useStructuredOutput?: boolean;
  /**
   * Nếu Gemini từ chối schema (HTTP 400), tự rơi về chế độ yêu cầu trả JSON trong prompt (mặc định true).
   * Lượt gọi có tools luôn dùng JSON trong prompt, bất kể cờ này.
   */
  fallbackToPromptJson?: boolean;
  safetySettings?: readonly GeminiSafetySetting[];
  clock?: Clock;
  logger?: LlmLogger;
  fetchFn?: typeof fetch;
}

export interface GeminiLLMResult extends LLMResult {
  /** true nếu API không trả usageMetadata và hệ thống đã ước lượng token */
  usageEstimated?: boolean;
  /** true nếu schema được yêu cầu qua prompt (bị từ chối, đi kèm tools, hoặc tắt structured output) */
  usedPromptJsonFallback?: boolean;
  /** true nếu văn bản bị cắt vì chạm maxOutputTokens (finishReason=MAX_TOKENS) */
  truncated?: boolean;
}

const systemClock: Clock = { now: () => new Date() };

/** Từ khóa có giá trị là danh sách schema con */
const SCHEMA_LIST_KEYWORDS = new Set(['anyOf', 'oneOf', 'allOf', 'prefixItems']);

/**
 * Chuyển JSON Schema chuẩn sang tập con OpenAPI Schema mà Gemini `responseSchema` / `functionDeclarations` chấp nhận
 * (loại `additionalProperties`, `$schema`, giữ kiểu dữ liệu hợp lệ).
 */
export function sanitizeSchemaForGemini(schema: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'additionalProperties' || key === '$schema' || key === '$id') {
      continue;
    }
    if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
      const props: Record<string, unknown> = {};
      for (const [propName, propVal] of Object.entries(value as Record<string, unknown>)) {
        props[propName] =
          propVal && typeof propVal === 'object' && !Array.isArray(propVal)
            ? sanitizeSchemaForGemini(propVal as Record<string, unknown>)
            : propVal;
      }
      out[key] = props;
    } else if (key === 'items' && value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = sanitizeSchemaForGemini(value as Record<string, unknown>);
    } else if (SCHEMA_LIST_KEYWORDS.has(key) && Array.isArray(value)) {
      out[key] = value.map((item: unknown) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? sanitizeSchemaForGemini(item as Record<string, unknown>)
          : item,
      );
    } else {
      out[key] = value;
    }
  }
  return out;
}

function parseToolResponseObject(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { result: parsed };
  } catch {
    return { result: raw };
  }
}

function mapMessagesToGeminiContents(messages: readonly LLMMessage[]): Record<string, unknown>[] {
  const contents: { role: 'user' | 'model'; parts: Record<string, unknown>[] }[] = [];
  let previousRole: LLMMessage['role'] | null = null;

  for (const msg of messages) {
    if (msg.role === 'assistant') {
      const parts: Record<string, unknown>[] = msg.content ? [{ text: msg.content }] : [];
      for (const call of msg.toolCalls ?? []) {
        parts.push({
          functionCall: { id: call.id, name: call.name, args: call.args },
          // Gemini 3+ trả HTTP 400 nếu functionCall trong lịch sử thiếu chữ ký này
          ...(call.providerSignature ? { thoughtSignature: call.providerSignature } : {}),
        });
      }
      // Lượt rỗng không mang thông tin; bỏ qua thay vì gửi part text rỗng
      if (parts.length === 0) continue;
      contents.push({ role: 'model', parts });
    } else if (msg.role === 'tool') {
      const part = {
        functionResponse: {
          ...(msg.toolCallId ? { id: msg.toolCallId } : {}),
          name: msg.toolName ?? 'tool',
          response: parseToolResponseObject(msg.content),
        },
      };
      // Kết quả của các tool call song song phải nằm chung một lượt
      const last = contents[contents.length - 1];
      if (previousRole === 'tool' && last) {
        last.parts.push(part);
      } else {
        contents.push({ role: 'user', parts: [part] });
      }
    } else {
      contents.push({ role: 'user', parts: [{ text: msg.content }] });
    }
    previousRole = msg.role;
  }
  return contents;
}

function mapToolsToGemini(tools: readonly ToolDef[]): Record<string, unknown>[] {
  // CHỈ gửi functionDeclarations tự định nghĩa — TUYỆT ĐỐI KHÔNG gửi googleSearch / codeExecution / urlContext
  return [
    {
      functionDeclarations: tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: sanitizeSchemaForGemini(t.parameters),
      })),
    },
  ];
}

function estimateTokens(text: string): number {
  if (text.length === 0) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

function isSchemaRejectionError(status: number, bodyText: string): boolean {
  if (status !== 400) return false;
  return /schema|response_schema|responseSchema|response_mime_type|responseMimeType|json mode/i.test(
    bodyText,
  );
}

function isParsableJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

interface GeminiPart {
  text?: string;
  /** true nếu part là tóm tắt suy luận, không phải câu trả lời */
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: {
    id?: string;
    name?: string;
    args?: unknown;
  };
}

interface GeminiResponsePayload {
  candidates?: Array<{
    content?: {
      parts?: GeminiPart[];
    };
    finishReason?: string;
  }>;
  promptFeedback?: {
    blockReason?: string;
  };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    /** Token suy luận: tính phí như token ra nhưng KHÔNG nằm trong candidatesTokenCount */
    thoughtsTokenCount?: number;
  };
}

/**
 * Kết nối Google Gemini REST API v1beta (`:generateContent`).
 * - Không đóng cứng tên model; gửi khóa API qua header `x-goog-api-key` (không đặt trên URL).
 * - Tắt tuyệt đối mọi công cụ nội trang (Google Search grounding, code execution).
 * - Hỗ trợ `AbortSignal.any` kết hợp hạn chót tổng và `perCallTimeoutMs`.
 */
export class GeminiProvider implements LLMProvider {
  readonly name = 'gemini';

  private readonly apiKey: string;
  private readonly defaultModel: string;
  private readonly baseUrl: string;
  private readonly perCallTimeoutMs: number;
  private readonly useStructuredOutput: boolean;
  private readonly fallbackToPromptJson: boolean;
  private readonly safetySettings: readonly GeminiSafetySetting[];
  private readonly clock: Clock;
  private readonly logger: LlmLogger;
  private readonly fetchFn: typeof fetch;

  constructor(opts: GeminiProviderOptions) {
    if (!opts.apiKey || opts.apiKey.trim().length === 0) {
      throw new LlmConfigError('Thiếu GEMINI_API_KEY khi khởi tạo GeminiProvider');
    }
    if (!opts.model || opts.model.trim().length === 0 || opts.model.trim() === PLACEHOLDER_MODEL) {
      throw new LlmConfigError('Chưa cấu hình tên model cho GeminiProvider');
    }

    this.apiKey = opts.apiKey.trim();
    this.defaultModel = opts.model.trim();
    this.baseUrl = (opts.baseUrl?.trim() || DEFAULT_GEMINI_BASE_URL).replace(/\/+$/, '');
    this.perCallTimeoutMs = opts.perCallTimeoutMs ?? 10_000;
    this.useStructuredOutput = opts.useStructuredOutput ?? true;
    this.fallbackToPromptJson = opts.fallbackToPromptJson ?? true;
    this.safetySettings = opts.safetySettings ?? DEFAULT_GEMINI_SAFETY_SETTINGS;
    this.clock = opts.clock ?? systemClock;
    this.logger = opts.logger ?? noopLogger;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  private buildRequestBody(
    req: LLMRequest,
    mode: 'structured' | 'prompt_json',
  ): Record<string, unknown> {
    let systemText = req.system;
    const hasTools = Boolean(req.tools && req.tools.length > 0);
    const generationConfig: Record<string, unknown> = {
      temperature: req.temperature,
      maxOutputTokens: req.maxOutputTokens,
    };

    if (req.responseSchema) {
      if (mode === 'structured' && this.useStructuredOutput && !hasTools) {
        generationConfig['responseMimeType'] = 'application/json';
        generationConfig['responseSchema'] = sanitizeSchemaForGemini(req.responseSchema);
      } else {
        systemText = `${systemText}\n\n[JSON_OUTPUT_REQUIRED] Chỉ trả về một đối tượng JSON hợp lệ khớp đúng schema sau, không markdown fence:\n${JSON.stringify(req.responseSchema)}`;
      }
    }

    const body: Record<string, unknown> = {
      systemInstruction: {
        parts: [{ text: systemText }],
      },
      contents: mapMessagesToGeminiContents(req.messages),
      generationConfig,
      safetySettings: this.safetySettings,
    };

    if (hasTools && req.tools) {
      body['tools'] = mapToolsToGemini(req.tools);
    }

    return body;
  }

  private async executeOnce(
    model: string,
    req: LLMRequest,
    mode: 'structured' | 'prompt_json',
  ): Promise<{ status: number; rawBody: string }> {
    if (req.signal.aborted) {
      throw new LLMError('ABORTED', false, 'Yêu cầu Gemini đã bị hủy trước khi gửi');
    }

    const timeoutSignal = AbortSignal.timeout(this.perCallTimeoutMs);
    const combinedSignal = AbortSignal.any([req.signal, timeoutSignal]);
    const url = `${this.baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
    const body = this.buildRequestBody(req, mode);

    try {
      const response = await this.fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.apiKey,
        },
        body: JSON.stringify(body),
        signal: combinedSignal,
      });
      const rawBody = await response.text();
      return { status: response.status, rawBody };
    } catch (err: unknown) {
      if (req.signal.aborted) {
        throw new LLMError('ABORTED', false, 'Lời gọi Gemini bị hủy bởi AbortSignal của yêu cầu');
      }
      if (timeoutSignal.aborted) {
        throw new LLMError(
          'TIMEOUT',
          true,
          `Lời gọi Gemini quá hạn per_call_timeout_ms (${this.perCallTimeoutMs} ms)`,
        );
      }
      const errName = err instanceof Error ? err.name : 'UnknownError';
      this.logger.warn(
        { provider: this.name, model, errName, prompt: summarizePromptForLog(req) },
        'Gemini network failure',
      );
      throw new LLMError('UPSTREAM', true, `Lỗi kết nối tới Gemini (${errName})`);
    }
  }

  async generate(req: LLMRequest): Promise<GeminiLLMResult> {
    const startedAt = this.clock.now().getTime();
    const model = (req.model ?? this.defaultModel).trim();
    if (!model || model === PLACEHOLDER_MODEL) {
      throw new LlmConfigError('Chưa cấu hình tên model cho yêu cầu Gemini');
    }

    const sentStructuredSchema =
      Boolean(req.responseSchema) && this.useStructuredOutput && !req.tools?.length;
    let usedPromptJsonFallback = Boolean(req.responseSchema) && !sentStructuredSchema;
    let { status, rawBody } = await this.executeOnce(model, req, 'structured');

    // Nếu Gemini từ chối responseSchema (400) và cờ fallback bật -> chuyển sang chế độ JSON trong prompt
    if (
      sentStructuredSchema &&
      this.fallbackToPromptJson &&
      isSchemaRejectionError(status, rawBody)
    ) {
      usedPromptJsonFallback = true;
      this.logger.warn(
        { provider: this.name, model, prompt: summarizePromptForLog(req) },
        'Gemini rejected responseSchema, falling back to prompt JSON mode',
      );
      ({ status, rawBody } = await this.executeOnce(model, req, 'prompt_json'));
    }

    if (isGeminiAuthFailure(status, rawBody)) {
      this.logger.error(
        { provider: this.name, model, status, prompt: summarizePromptForLog(req) },
        'Gemini authentication/authorization error',
      );
      throw new LlmConfigError(
        `Lỗi xác thực Gemini API (HTTP ${status}): kiểm tra GEMINI_API_KEY và quyền truy cập model`,
      );
    }

    if (status === 429) {
      this.logger.warn(
        { provider: this.name, model, status, prompt: summarizePromptForLog(req) },
        'Gemini rate limited',
      );
      throw new LLMError('RATE_LIMIT', true, 'Gemini API trả về HTTP 429 (vượt hạn mức)');
    }

    if (status >= 500) {
      this.logger.warn(
        { provider: this.name, model, status, prompt: summarizePromptForLog(req) },
        'Gemini upstream 5xx error',
      );
      throw new LLMError('UPSTREAM', true, `Gemini API trả về lỗi máy chủ HTTP ${status}`);
    }

    if (status < 200 || status >= 300) {
      this.logger.warn(
        { provider: this.name, model, status, prompt: summarizePromptForLog(req) },
        'Gemini non-retryable 4xx error',
      );
      throw new LLMError('UPSTREAM', false, `Gemini API từ chối yêu cầu (HTTP ${status})`);
    }

    let payload: GeminiResponsePayload;
    try {
      payload = JSON.parse(rawBody) as GeminiResponsePayload;
    } catch {
      throw new LLMError('BAD_RESPONSE', false, 'Phản hồi từ Gemini không phải JSON hợp lệ');
    }

    if (payload.promptFeedback?.blockReason) {
      throw new LLMError(
        'BLOCKED',
        false,
        `Yêu cầu bị bộ lọc an toàn Gemini chặn (${payload.promptFeedback.blockReason})`,
      );
    }

    const candidate = payload.candidates?.[0];
    if (!candidate) {
      throw new LLMError('BAD_RESPONSE', false, 'Phản hồi Gemini không chứa candidate nào');
    }

    if (candidate.finishReason && BLOCKED_FINISH_REASONS.has(candidate.finishReason)) {
      throw new LLMError(
        'BLOCKED',
        false,
        `Phản hồi bị bộ lọc an toàn Gemini chặn (finishReason=${candidate.finishReason})`,
      );
    }

    const parts = candidate.content?.parts ?? [];
    const textParts: string[] = [];
    const toolCalls: LLMToolCall[] = [];

    for (const part of parts) {
      if (typeof part.text === 'string' && !part.thought) {
        textParts.push(part.text);
      }
      if (part.functionCall && typeof part.functionCall.name === 'string') {
        let args: unknown = part.functionCall.args ?? {};
        if (typeof args === 'string') {
          try {
            args = JSON.parse(args);
          } catch {
            throw new LLMError(
              'BAD_RESPONSE',
              false,
              `Tham số toolCall "${part.functionCall.name}" không parse được thành object`,
            );
          }
        }
        if (args === null || typeof args !== 'object' || Array.isArray(args)) {
          throw new LLMError(
            'BAD_RESPONSE',
            false,
            `Tham số toolCall "${part.functionCall.name}" phải là JSON object`,
          );
        }
        toolCalls.push({
          id: part.functionCall.id || randomUUID(),
          name: part.functionCall.name,
          args,
          ...(part.thoughtSignature ? { providerSignature: part.thoughtSignature } : {}),
        });
      }
    }

    const combinedText = textParts.join('');
    const truncated = candidate.finishReason === 'MAX_TOKENS';
    if (truncated) {
      this.logger.warn(
        {
          provider: this.name,
          model,
          maxOutputTokens: req.maxOutputTokens,
          thoughtsTokens: payload.usageMetadata?.thoughtsTokenCount ?? 0,
        },
        'Gemini output truncated at maxOutputTokens',
      );
      if (toolCalls.length === 0 && (!combinedText || req.responseSchema)) {
        if (!isParsableJson(combinedText)) {
          throw new LLMError(
            'BAD_RESPONSE',
            false,
            `Phản hồi Gemini bị cắt do chạm maxOutputTokens (${req.maxOutputTokens})`,
          );
        }
      }
    }
    if (combinedText.length === 0 && toolCalls.length === 0) {
      throw new LLMError(
        'BAD_RESPONSE',
        false,
        'Phản hồi Gemini rỗng (không có text hay toolCall)',
      );
    }

    let tokensIn = payload.usageMetadata?.promptTokenCount;
    let tokensOut = payload.usageMetadata?.candidatesTokenCount;
    const thoughtsTokens = payload.usageMetadata?.thoughtsTokenCount ?? 0;
    let usageEstimated = false;

    if (typeof tokensIn !== 'number' || typeof tokensOut !== 'number') {
      usageEstimated = true;
      const inputChars =
        req.system.length + req.messages.reduce((sum, m) => sum + m.content.length, 0);
      const outputChars =
        combinedText.length + (toolCalls.length > 0 ? JSON.stringify(toolCalls).length : 0);
      tokensIn = typeof tokensIn === 'number' ? tokensIn : estimateTokens('x'.repeat(inputChars));
      tokensOut =
        typeof tokensOut === 'number' ? tokensOut : estimateTokens('x'.repeat(outputChars));
      this.logger.debug(
        { provider: this.name, model, tokensIn, tokensOut, usageEstimated: true },
        'Gemini response missing usageMetadata; estimated token usage',
      );
    }

    const latencyMs = Math.max(0, this.clock.now().getTime() - startedAt);
    const result: GeminiLLMResult = {
      ...(combinedText.length > 0 ? { text: combinedText } : {}),
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      usage: { tokensIn, tokensOut: tokensOut + thoughtsTokens },
      model,
      provider: this.name,
      latencyMs,
      ...(usageEstimated ? { usageEstimated: true } : {}),
      ...(usedPromptJsonFallback ? { usedPromptJsonFallback: true } : {}),
      ...(truncated ? { truncated: true } : {}),
    };

    return result;
  }
}
