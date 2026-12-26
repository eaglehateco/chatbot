export type Intent =
  | 'project_question'
  | 'unit_search'
  | 'price_policy'
  | 'comparison'
  | 'book_visit'
  | 'human_request'
  | 'chitchat'
  | 'out_of_scope';

export type HandoffReason =
  'no_data' | 'low_score' | 'timeout' | 'llm_error' | 'customer_request' | 'sales_ready';

export type TicketStatus =
  'pending' | 'notifying' | 'sent' | 'acknowledged' | 'escalated' | 'resolved' | 'failed';

export type OutboxEventType =
  'chunk.rebuild' | 'embed.chunk' | 'handoff.notify' | 'handoff.escalate' | 'session.summarize';

export interface Usage {
  tokensIn: number;
  tokensOut: number;
}

export interface ProfileUpdates {
  budget_min?: number | undefined;
  budget_max?: number | undefined;
  bedrooms?: number | undefined;
  purpose?: 'o' | 'dau_tu' | 'khac' | undefined;
  timeline?: string | undefined;
  preferred_area?: string | undefined;
  preferred_direction?: string | undefined;
}
