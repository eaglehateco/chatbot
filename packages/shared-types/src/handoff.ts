import type { Tx } from './db';
import type { HandoffReason } from './domain';

export interface CreateTicketInput {
  customerId: string;
  sessionId: string;
  messageId?: string | undefined;
  siteId: string;
  projectId?: string | undefined;
  question: string;
  reason: HandoffReason;
  priority?: 1 | 2 | 3 | undefined;
  summary?: string | undefined;
  /** MUST NOT contain phone or email (no PII) */
  snapshot: Record<string, unknown>;
}

export interface CreateTicketResult {
  ticketId: string | null;
  ticketNo: number | null;
  outcome: 'created' | 'duplicate' | 'merged' | 'rate_limited';
}

export interface HandoffService {
  createTicket(tx: Tx, input: CreateTicketInput): Promise<CreateTicketResult>;
}
