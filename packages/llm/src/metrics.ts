import { sha256Hex } from '@app/core-utils';
import type { LLMRequest, Usage } from '@app/shared-types';

export type CircuitState = 'closed' | 'open' | 'half-open';

export interface LlmMetricsEvent {
  provider: string;
  model: string;
  outcome: 'ok' | 'error' | 'circuit_open' | 'timeout_budget';
  errorCode?: string | undefined;
  latencyMs: number;
  usage?: Usage | undefined;
  usageEstimated?: boolean | undefined;
  attempt: number;
  isFallback: boolean;
}

export interface CircuitTransitionEvent {
  key: string;
  from: CircuitState;
  to: CircuitState;
  failureCount: number;
  timestamp: Date;
}

export interface MetricsSink {
  recordLlmCall(event: LlmMetricsEvent): void;
  recordCircuitTransition(event: CircuitTransitionEvent): void;
}

export class NoopMetricsSink implements MetricsSink {
  recordLlmCall(_event: LlmMetricsEvent): void {
    // no-op
  }

  recordCircuitTransition(_event: CircuitTransitionEvent): void {
    // no-op
  }
}

export interface LlmLogger {
  debug(obj: Record<string, unknown>, msg: string): void;
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
  error(obj: Record<string, unknown>, msg: string): void;
}

export const noopLogger: LlmLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export interface PromptLogSummary {
  systemChars: number;
  systemHash: string;
  messageCount: number;
  messagesChars: number;
  messagesHash: string;
  toolCount: number;
}

/**
 * Tóm tắt prompt an toàn để ghi log: CHỈ ghi độ dài + SHA-256 ngắn, KHÔNG bao giờ ghi nội dung prompt.
 */
export function summarizePromptForLog(req: LLMRequest): PromptLogSummary {
  const joinedMessages = req.messages.map((m) => `${m.role}:${m.content}`).join('\n');
  return {
    systemChars: req.system.length,
    systemHash: sha256Hex(req.system).slice(0, 16),
    messageCount: req.messages.length,
    messagesChars: joinedMessages.length,
    messagesHash: sha256Hex(joinedMessages).slice(0, 16),
    toolCount: req.tools?.length ?? 0,
  };
}
