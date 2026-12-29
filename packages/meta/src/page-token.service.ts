import { MessengerError, type Clock, type Db } from '@app/shared-types';
import type { CryptoService } from '@app/core-utils';

export interface PageTokenLogger {
  error(obj: Record<string, unknown>, msg: string): void;
}

export interface PageTokenServiceOptions {
  db: Db;
  /** Role app_worker is required: app_chat cannot read meta_page_credentials */
  crypto: Pick<CryptoService, 'encryptField' | 'decryptField' | 'activeVersion'>;
  pageId: string;
  clock: Clock;
  logger: PageTokenLogger;
}

/** Reads and stores the encrypted Page access token. Page tokens have no refresh token. */
export class PageTokenService {
  constructor(private readonly options: PageTokenServiceOptions) {}

  async getPageToken(): Promise<string> {
    const res = await this.options.db.query<{ page_access_token_enc: Buffer; status: string }>(
      `SELECT page_access_token_enc, status FROM meta_page_credentials WHERE page_id = $1`,
      [this.options.pageId],
    );
    const row = res.rows[0];
    if (!row || row.status !== 'active') {
      throw new MessengerError(
        'TOKEN_INVALID',
        false,
        row ? 'Page token is marked invalid' : 'No Page token stored; run pnpm meta:set-token',
      );
    }
    return this.options.crypto.decryptField(row.page_access_token_enc);
  }

  /** Runs `fn` with the token. If Meta rejects it (190), later calls stop before reaching Meta. */
  async withToken<T>(fn: (pageToken: string) => Promise<T>): Promise<T> {
    const token = await this.getPageToken();
    try {
      return await fn(token);
    } catch (err) {
      if (err instanceof MessengerError && err.code === 'TOKEN_INVALID') {
        await this.options.db.query(
          `UPDATE meta_page_credentials SET status = 'invalid' WHERE page_id = $1`,
          [this.options.pageId],
        );
        this.options.logger.error(
          { alert: 'meta_token_invalid' },
          'Meta rejected the Page token; load a new one with pnpm meta:set-token',
        );
      }
      throw err;
    }
  }

  async saveToken(input: {
    appId: string;
    token: string;
    tokenKind: 'page' | 'system_user';
  }): Promise<void> {
    const { crypto, db, pageId, clock } = this.options;
    await db.query(
      `INSERT INTO meta_page_credentials
         (page_id, app_id, page_access_token_enc, token_kind, status, last_validated_at, key_version)
       VALUES ($1, $2, $3, $4, 'active', $5, $6)
       ON CONFLICT (page_id) DO UPDATE SET
         app_id = EXCLUDED.app_id,
         page_access_token_enc = EXCLUDED.page_access_token_enc,
         token_kind = EXCLUDED.token_kind,
         token_expires_at = NULL,
         status = 'active',
         last_validated_at = EXCLUDED.last_validated_at,
         key_version = EXCLUDED.key_version`,
      [
        pageId,
        input.appId,
        crypto.encryptField(input.token),
        input.tokenKind,
        clock.now(),
        crypto.activeVersion,
      ],
    );
  }
}
