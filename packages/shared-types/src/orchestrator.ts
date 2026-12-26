import type { HandoffReason, Intent, ProfileUpdates, Usage } from './domain';

export interface OrchestratorInput {
  traceId: string;
  siteId: string;
  sessionId: string;
  customerId: string;
  customerName: string;
  projectIds: string[];
  userMessage: string;
  history: { role: 'user' | 'assistant'; content: string }[];
  summary: string | null;
  profile: Record<string, unknown>;
  /** Epoch milliseconds for hard deadline */
  deadlineAt: number;
  signal: AbortSignal;
}

export interface RetrievalTrace {
  topSimilarity: number | null;
  chunkIds: string[];
  toolsCalled: { name: string; args: unknown }[];
}

export type OrchestratorResult =
  | {
      kind: 'answer';
      intent: Intent;
      answer: string;
      sourceIds: string[];
      profileUpdates: ProfileUpdates;
      suggestedNextQuestion?: string | undefined;
      needsHuman: boolean;
      usage: Usage;
      llm: { provider: string; model: string };
      promptId: string | null;
      retrieval: RetrievalTrace;
      guardrailFlags: string[];
    }
  | {
      kind: 'handoff';
      reason: HandoffReason;
      intent?: Intent | undefined;
      fixedReply: string;
      usage?: Usage | undefined;
      retrieval?: RetrievalTrace | undefined;
      guardrailFlags: string[];
    }
  | {
      kind: 'out_of_scope';
      reply: string;
      usage?: Usage | undefined;
      guardrailFlags: string[];
    };

export interface Orchestrator {
  handle(input: OrchestratorInput): Promise<OrchestratorResult>;
}
