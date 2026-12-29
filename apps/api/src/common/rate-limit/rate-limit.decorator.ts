import { SetMetadata } from '@nestjs/common';

export const RATE_LIMIT_META_KEY = 'chatbox:rate_limit_rules';

export type RateLimitKeyScope = 'ip' | 'session' | 'customer';

export interface RateLimitRule {
  /** Bucket name (used in Redis key `chatbox:rl:<name>:<scope>`) */
  name: string;
  keyBy: RateLimitKeyScope;
  limit: number;
  windowSec: number;
  /** Optional key inside `sites.rate_limit_config` that can override `limit` per site */
  siteConfigOverrideKey?: string | undefined;
}

/** Official default presets (Section 3.4 of T06 & Section 8.5 of 03_design_system.md) */
export const RATE_LIMIT_LEADS_IP: RateLimitRule = {
  name: 'leads_ip_10m',
  keyBy: 'ip',
  limit: 5,
  windowSec: 600,
  siteConfigOverrideKey: 'leads_per_10min_ip',
};

export const RATE_LIMIT_CHAT_SESSION_MIN: RateLimitRule = {
  name: 'chat_session_1m',
  keyBy: 'session',
  limit: 10,
  windowSec: 60,
  siteConfigOverrideKey: 'messages_per_min_session',
};

export const RATE_LIMIT_CHAT_SESSION_HOUR: RateLimitRule = {
  name: 'chat_session_1h',
  keyBy: 'session',
  limit: 200,
  windowSec: 3600,
  siteConfigOverrideKey: 'messages_per_hour_session',
};

export const RATE_LIMIT_CHAT_IP_MIN: RateLimitRule = {
  name: 'chat_ip_1m',
  keyBy: 'ip',
  limit: 60,
  windowSec: 60,
};

/** Webhooks come from a few platform servers, so this only stops floods from elsewhere */
export const RATE_LIMIT_WEBHOOK_IP_MIN: RateLimitRule = {
  name: 'webhook_ip_1m',
  keyBy: 'ip',
  limit: 600,
  windowSec: 60,
};

export function RateLimit(...rules: RateLimitRule[]): MethodDecorator & ClassDecorator {
  return SetMetadata(RATE_LIMIT_META_KEY, rules);
}
