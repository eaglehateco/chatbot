import type { Usage } from './domain';

export interface ToolDef {
  name: string;
  description: string;
  /** JSON Schema for tool arguments */
  parameters: Record<string, unknown>;
}

export interface LLMToolCall {
  id: string;
  name: string;
  args: unknown;
  /** Opaque provider token (e.g. Gemini thoughtSignature); send it back unchanged in the history */
  providerSignature?: string | undefined;
}

export interface LLMMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  /** Assistant turns only: the tool calls the model made, copied from `LLMResult.toolCalls` */
  toolCalls?: LLMToolCall[] | undefined;
  toolCallId?: string | undefined;
  toolName?: string | undefined;
}

export interface LLMRequest {
  system: string;
  messages: LLMMessage[];
  tools?: ToolDef[] | undefined;
  responseSchema?: Record<string, unknown> | undefined;
  temperature: number;
  maxOutputTokens: number;
  model?: string | undefined;
  signal: AbortSignal;
}

export interface LLMResult {
  text?: string | undefined;
  toolCalls?: LLMToolCall[] | undefined;
  usage: Usage;
  model: string;
  provider: string;
  latencyMs: number;
}

export type LLMErrorCode =
  'TIMEOUT' | 'RATE_LIMIT' | 'UPSTREAM' | 'BLOCKED' | 'BAD_RESPONSE' | 'ABORTED';

export class LLMError extends Error {
  constructor(
    public code: LLMErrorCode,
    public retryable: boolean,
    message: string,
  ) {
    super(message);
    this.name = 'LLMError';
  }
}

export interface LLMProvider {
  readonly name: string;
  generate(req: LLMRequest): Promise<LLMResult>;
}

export interface EmbeddingProvider {
  readonly name: string;
  readonly model: string;
  readonly dimensions: number;
  embed(texts: string[], signal?: AbortSignal): Promise<number[][]>;
}
