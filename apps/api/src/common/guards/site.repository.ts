import type { Clock, Db } from '@app/shared-types';
import { normalizeOrigin } from './origin';

export interface SiteRecord {
  id: string;
  name: string;
  siteKey: string;
  allowedOrigins: string[];
  projectIds: string[];
  promptId: string | null;
  rateLimitConfig: Record<string, unknown>;
  widgetConfig: Record<string, unknown>;
  isActive: boolean;
}

interface RawSiteRow {
  id: string;
  name: string;
  site_key: string;
  allowed_origins: string[] | null;
  project_ids: string[] | null;
  prompt_id: string | null;
  rate_limit_config: Record<string, unknown> | null;
  widget_config: Record<string, unknown> | null;
  is_active: boolean;
}

interface CacheEntry<T> {
  value: T;
  expiresAtMs: number;
}

const DEFAULT_CACHE_TTL_MS = 30_000;
const DEFAULT_CLOCK: Clock = { now: () => new Date() };

function mapSiteRow(row: RawSiteRow): SiteRecord {
  return {
    id: row.id,
    name: row.name,
    siteKey: row.site_key,
    allowedOrigins: Array.isArray(row.allowed_origins) ? row.allowed_origins : [],
    projectIds: Array.isArray(row.project_ids) ? row.project_ids : [],
    promptId: row.prompt_id ?? null,
    rateLimitConfig:
      row.rate_limit_config && typeof row.rate_limit_config === 'object'
        ? row.rate_limit_config
        : {},
    widgetConfig:
      row.widget_config && typeof row.widget_config === 'object' ? row.widget_config : {},
    isActive: Boolean(row.is_active),
  };
}

export interface SiteRepositoryOptions {
  db: Db;
  clock?: Clock | undefined;
  cacheTtlMs?: number | undefined;
}

/**
 * Loads `sites` configuration using `app_chat` role with a 30-second in-memory cache
 * (so emergency `is_active = false` switch takes effect within <= 30s).
 */
export class SiteRepository {
  private readonly db: Db;
  private readonly clock: Clock;
  private readonly cacheTtlMs: number;
  private readonly byKeyCache = new Map<string, CacheEntry<SiteRecord | null>>();
  private readonly byIdCache = new Map<string, CacheEntry<SiteRecord | null>>();
  private activeOriginsCache: CacheEntry<Set<string>> | null = null;

  constructor(options: SiteRepositoryOptions) {
    this.db = options.db;
    this.clock = options.clock ?? DEFAULT_CLOCK;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  }

  clearCache(): void {
    this.byKeyCache.clear();
    this.byIdCache.clear();
    this.activeOriginsCache = null;
  }

  async findBySiteKey(siteKey: string): Promise<SiteRecord | null> {
    const trimmed = siteKey.trim();
    if (trimmed.length === 0) return null;

    const nowMs = this.clock.now().getTime();
    const cached = this.byKeyCache.get(trimmed);
    if (cached && cached.expiresAtMs > nowMs) {
      return cached.value;
    }

    const res = await this.db.query<RawSiteRow>(
      `SELECT id, name, site_key, allowed_origins, project_ids, prompt_id,
              rate_limit_config, widget_config, is_active
       FROM sites
       WHERE site_key = $1
       LIMIT 1`,
      [trimmed],
    );

    const record = res.rows[0] ? mapSiteRow(res.rows[0]) : null;
    const expiresAtMs = nowMs + this.cacheTtlMs;
    this.byKeyCache.set(trimmed, { value: record, expiresAtMs });
    if (record) {
      this.byIdCache.set(record.id, { value: record, expiresAtMs });
    }
    return record;
  }

  async findById(siteId: string): Promise<SiteRecord | null> {
    const nowMs = this.clock.now().getTime();
    const cached = this.byIdCache.get(siteId);
    if (cached && cached.expiresAtMs > nowMs) {
      return cached.value;
    }

    const res = await this.db.query<RawSiteRow>(
      `SELECT id, name, site_key, allowed_origins, project_ids, prompt_id,
              rate_limit_config, widget_config, is_active
       FROM sites
       WHERE id = $1::uuid
       LIMIT 1`,
      [siteId],
    );

    const record = res.rows[0] ? mapSiteRow(res.rows[0]) : null;
    const expiresAtMs = nowMs + this.cacheTtlMs;
    this.byIdCache.set(siteId, { value: record, expiresAtMs });
    if (record) {
      this.byKeyCache.set(record.siteKey, { value: record, expiresAtMs });
    }
    return record;
  }

  /**
   * Used exclusively for browser CORS `OPTIONS` preflight requests (where browsers omit
   * custom header values like `X-Site-Key` until the actual request).
   */
  async isOriginAllowedForAnyActiveSite(rawOrigin: string): Promise<boolean> {
    const normalized = normalizeOrigin(rawOrigin);
    if (!normalized) return false;

    const nowMs = this.clock.now().getTime();
    if (this.activeOriginsCache && this.activeOriginsCache.expiresAtMs > nowMs) {
      return this.activeOriginsCache.value.has(normalized);
    }

    const res = await this.db.query<{ allowed_origins: string[] | null }>(
      `SELECT allowed_origins FROM sites WHERE is_active = true`,
    );

    const allowedSet = new Set<string>();
    for (const row of res.rows) {
      if (!Array.isArray(row.allowed_origins)) continue;
      for (const o of row.allowed_origins) {
        const norm = normalizeOrigin(o);
        if (norm) allowedSet.add(norm);
      }
    }

    this.activeOriginsCache = {
      value: allowedSet,
      expiresAtMs: nowMs + this.cacheTtlMs,
    };
    return allowedSet.has(normalized);
  }
}
