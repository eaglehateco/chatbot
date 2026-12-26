import { Inject, Injectable } from '@nestjs/common';
import type { Logger } from 'pino';
import { AppError, type Clock, type Db, type Tx } from '@app/shared-types';
import { normalizeEmail, normalizePhoneVN, phoneLast4, type CryptoService } from '@app/core-utils';
import { JwtService, RefreshTokenStore, SECURITY_TOKENS } from '../../common/auth';
import {
  isOriginAllowed,
  normalizeOrigin,
  type SiteRecord,
  type SiteRepository,
} from '../../common/guards';
import type { CaptchaVerifier } from './captcha.verifier';
import { parseLeadRequest, SessionMessagesQuerySchema } from './leads.schemas';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_MAX_IDLE_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_GREETING_TEMPLATE =
  'Chào anh/chị {{name}}, mình là trợ lý tư vấn dự án. Anh/chị đang tìm căn như thế nào ạ?';

interface CustomerLookupRow {
  id: string;
  full_name: string;
  phone_hash: Buffer | null;
  email_hash: Buffer | null;
}

interface SessionRefreshRow {
  id: string;
  customer_id: string;
  site_id: string;
  status: string;
  last_active_at: Date | string;
  anonymized_at: Date | string | null;
}

interface MessageRow {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  created_at: Date | string;
  ticket_no: string | number | null;
}

export interface RegisterLeadResult {
  sessionId: string;
  accessToken: string;
  expiresIn: number;
  greeting: string;
  history: [];
  refreshToken: string;
}

export interface RefreshTokenResult {
  sessionId: string;
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  approvedOrigin: string | null;
}

export interface PublicChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  created_at: string;
  ticket_no?: number | undefined;
}

export interface ListMessagesResult {
  messages: PublicChatMessage[];
  has_more: boolean;
  next_before: string | null;
}

function isPgUniqueViolation(err: unknown, constraintName?: string): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const pgErr = err as { code?: unknown; constraint?: unknown };
  if (pgErr.code !== '23505') return false;
  if (constraintName && pgErr.constraint !== constraintName) return false;
  return true;
}

function renderGreeting(template: string, fullName: string): string {
  if (template.includes('{{name}}')) {
    return template.replace(/\{\{name\}\}/g, fullName);
  }
  return template;
}

function resolveSessionProjectId(site: SiteRecord, projectHint: string | null): string | null {
  if (projectHint) {
    const match = site.projectIds.find((id) => id.toLowerCase() === projectHint.toLowerCase());
    if (match) return match;
  }
  if (site.projectIds.length === 1 && site.projectIds[0]) {
    return site.projectIds[0];
  }
  return null;
}

@Injectable()
export class LeadsService {
  constructor(
    @Inject(SECURITY_TOKENS.DB)
    private readonly db: Db,
    @Inject(SECURITY_TOKENS.CLOCK)
    private readonly clock: Clock,
    @Inject(SECURITY_TOKENS.LOGGER)
    private readonly logger: Logger,
    @Inject(SECURITY_TOKENS.CRYPTO)
    private readonly cryptoService: CryptoService,
    @Inject(SECURITY_TOKENS.JWT_SERVICE)
    private readonly jwtService: JwtService,
    @Inject(SECURITY_TOKENS.REFRESH_STORE)
    private readonly refreshStore: RefreshTokenStore,
    @Inject(SECURITY_TOKENS.SITE_REPO)
    private readonly siteRepo: SiteRepository,
    @Inject(SECURITY_TOKENS.CAPTCHA_VERIFIER)
    private readonly captchaVerifier: CaptchaVerifier,
  ) {}

  private async upsertCustomerInTx(
    tx: Tx,
    params: {
      siteId: string;
      fullName: string;
      phoneEnc: Buffer | null;
      phoneHash: Buffer | null;
      last4: string | null;
      emailEnc: Buffer | null;
      emailHash: Buffer | null;
      consentAt: Date;
      consentVersion: string;
      sourceUrl: string | null;
      utm: Record<string, string>;
    },
  ): Promise<string> {
    const findExisting = async (): Promise<{
      byPhone: CustomerLookupRow | null;
      byEmail: CustomerLookupRow | null;
    }> => {
      let byPhone: CustomerLookupRow | null = null;
      let byEmail: CustomerLookupRow | null = null;

      if (params.phoneHash) {
        const res = await tx.query<CustomerLookupRow>(
          `SELECT id, full_name, phone_hash, email_hash
           FROM customers
           WHERE site_id = $1::uuid AND phone_hash = $2 AND anonymized_at IS NULL
           LIMIT 1`,
          [params.siteId, params.phoneHash],
        );
        byPhone = res.rows[0] ?? null;
      }

      if (params.emailHash) {
        const res = await tx.query<CustomerLookupRow>(
          `SELECT id, full_name, phone_hash, email_hash
           FROM customers
           WHERE site_id = $1::uuid AND email_hash = $2 AND anonymized_at IS NULL
           LIMIT 1`,
          [params.siteId, params.emailHash],
        );
        byEmail = res.rows[0] ?? null;
      }

      return { byPhone, byEmail };
    };

    const updateExisting = async (
      target: CustomerLookupRow,
      hasEmailConflict: boolean,
    ): Promise<string> => {
      // Never overwrite existing non-null phone/email with NULL or conflicting values
      const shouldFillPhone = target.phone_hash === null && params.phoneHash !== null;
      const shouldFillEmail =
        !hasEmailConflict && target.email_hash === null && params.emailHash !== null;

      await tx.query('SAVEPOINT sp_cust_update');
      try {
        await tx.query(
          `UPDATE customers
           SET full_name = $2,
               phone_enc = CASE WHEN $3::boolean THEN $4::bytea ELSE phone_enc END,
               phone_hash = CASE WHEN $3::boolean THEN $5::bytea ELSE phone_hash END,
               phone_last4 = CASE WHEN $3::boolean THEN $6::char(4) ELSE phone_last4 END,
               email_enc = CASE WHEN $7::boolean THEN $8::bytea ELSE email_enc END,
               email_hash = CASE WHEN $7::boolean THEN $9::bytea ELSE email_hash END,
               consent_at = $10,
               consent_version = $11,
               last_seen_at = $10,
               profile = CASE
                 WHEN $12::boolean THEN profile || '{"_conflict_email": true}'::jsonb
                 ELSE profile
               END
           WHERE id = $1::uuid`,
          [
            target.id,
            params.fullName,
            shouldFillPhone,
            shouldFillPhone ? params.phoneEnc : null,
            shouldFillPhone ? params.phoneHash : null,
            shouldFillPhone ? params.last4 : null,
            shouldFillEmail,
            shouldFillEmail ? params.emailEnc : null,
            shouldFillEmail ? params.emailHash : null,
            params.consentAt,
            params.consentVersion,
            hasEmailConflict,
          ],
        );
        await tx.query('RELEASE SAVEPOINT sp_cust_update');
        return target.id;
      } catch (err) {
        if (isPgUniqueViolation(err, 'uq_cust_email')) {
          await tx.query('ROLLBACK TO SAVEPOINT sp_cust_update');
          await tx.query(
            `UPDATE customers
             SET full_name = $2,
                 consent_at = $3,
                 consent_version = $4,
                 last_seen_at = $3,
                 profile = profile || '{"_conflict_email": true}'::jsonb
             WHERE id = $1::uuid`,
            [target.id, params.fullName, params.consentAt, params.consentVersion],
          );
          await tx.query('RELEASE SAVEPOINT sp_cust_update');
          return target.id;
        }
        throw err;
      }
    };

    const { byPhone, byEmail } = await findExisting();
    if (byPhone && byEmail && byPhone.id !== byEmail.id) {
      // Conflict: phone matches customer A, email matches customer B -> do NOT merge, keep A and flag
      return updateExisting(byPhone, true);
    }
    if (byPhone) {
      return updateExisting(byPhone, false);
    }
    if (byEmail) {
      return updateExisting(byEmail, false);
    }

    // Attempt atomic INSERT with SAVEPOINT retry on concurrent unique index conflict
    await tx.query('SAVEPOINT sp_cust_insert');
    try {
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO customers (
           site_id, full_name, phone_enc, phone_hash, phone_last4,
           email_enc, email_hash, consent_at, consent_version,
           source_url, utm, last_seen_at
         )
         VALUES ($1::uuid, $2, $3::bytea, $4::bytea, $5::char(4),
                 $6::bytea, $7::bytea, $8, $9, $10, $11::jsonb, $8)
         RETURNING id`,
        [
          params.siteId,
          params.fullName,
          params.phoneEnc,
          params.phoneHash,
          params.last4,
          params.emailEnc,
          params.emailHash,
          params.consentAt,
          params.consentVersion,
          params.sourceUrl,
          JSON.stringify(params.utm),
        ],
      );
      await tx.query('RELEASE SAVEPOINT sp_cust_insert');
      return ins.rows[0]!.id;
    } catch (err) {
      if (!isPgUniqueViolation(err)) {
        throw err;
      }
      await tx.query('ROLLBACK TO SAVEPOINT sp_cust_insert');
      await tx.query('RELEASE SAVEPOINT sp_cust_insert');

      const afterRace = await findExisting();
      if (afterRace.byPhone && afterRace.byEmail && afterRace.byPhone.id !== afterRace.byEmail.id) {
        return updateExisting(afterRace.byPhone, true);
      }
      if (afterRace.byPhone) {
        return updateExisting(afterRace.byPhone, false);
      }
      if (afterRace.byEmail) {
        return updateExisting(afterRace.byEmail, false);
      }
      throw err;
    }
  }

  private async resolveGreeting(tx: Tx, site: SiteRecord, fullName: string): Promise<string> {
    if (site.promptId) {
      const promptRes = await tx.query<{ greeting: string | null }>(
        `SELECT persona->>'greeting' AS greeting
         FROM ai_prompts
         WHERE id = $1::uuid
         LIMIT 1`,
        [site.promptId],
      );
      const promptGreeting = promptRes.rows[0]?.greeting?.trim();
      if (promptGreeting) {
        return renderGreeting(promptGreeting, fullName);
      }
    }

    const widgetGreeting = site.widgetConfig['greeting'];
    if (typeof widgetGreeting === 'string' && widgetGreeting.includes('{{name}}')) {
      return renderGreeting(widgetGreeting, fullName);
    }

    return renderGreeting(DEFAULT_GREETING_TEMPLATE, fullName);
  }

  async registerLead(params: {
    site: SiteRecord;
    rawBody: unknown;
    clientIp: string;
    userAgent: string | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<RegisterLeadResult> {
    // (3) Validate body via LeadRequestSchema + strict sanitization
    const input = parseLeadRequest(params.rawBody, params.site);

    // (4) Verify Turnstile captcha
    const captchaRes = await this.captchaVerifier.verify(
      input.turnstileToken,
      params.clientIp,
      params.signal,
    );
    if (!captchaRes.ok) {
      throw new AppError(
        'VALIDATION_ERROR',
        400,
        'Xác minh bảo mật chưa thành công. Vui lòng thử lại.',
      );
    }

    // (5) Normalize phone & email using T02 utilities
    let normalizedPhone: string | null = null;
    if (input.phone !== null) {
      normalizedPhone = normalizePhoneVN(input.phone);
      if (!normalizedPhone) {
        throw new AppError('VALIDATION_ERROR', 400, 'Số điện thoại Việt Nam không hợp lệ.');
      }
    }

    let normalizedEmail: string | null = null;
    if (input.email !== null) {
      normalizedEmail = normalizeEmail(input.email);
      if (!normalizedEmail) {
        throw new AppError('VALIDATION_ERROR', 400, 'Email không hợp lệ.');
      }
    }

    if (!normalizedPhone && !normalizedEmail) {
      throw new AppError(
        'VALIDATION_ERROR',
        400,
        'Vui lòng cung cấp ít nhất số điện thoại hoặc email hợp lệ.',
      );
    }

    // (6) Encrypt + hash PII (never persist raw phone/email/IP)
    const phoneEnc = normalizedPhone ? this.cryptoService.encryptField(normalizedPhone) : null;
    const phoneHash = normalizedPhone ? this.cryptoService.hmacHash(normalizedPhone) : null;
    const last4 = normalizedPhone ? phoneLast4(normalizedPhone) : null;

    const emailEnc = normalizedEmail ? this.cryptoService.encryptField(normalizedEmail) : null;
    const emailHash = normalizedEmail ? this.cryptoService.hmacHash(normalizedEmail) : null;
    const ipHash = this.cryptoService.hmacHash(params.clientIp);
    const safeUserAgent = params.userAgent ? params.userAgent.slice(0, 300) : null;
    const now = this.clock.now();
    const projectId = resolveSessionProjectId(params.site, input.projectHint);

    // (7) Upsert customer + create NEW chat_session in a single transaction
    const { customerId, sessionId, greeting } = await this.db.withTransaction(async (tx) => {
      const custId = await this.upsertCustomerInTx(tx, {
        siteId: params.site.id,
        fullName: input.fullName,
        phoneEnc,
        phoneHash,
        last4,
        emailEnc,
        emailHash,
        consentAt: now,
        consentVersion: input.consentVersion,
        sourceUrl: input.sourceUrl,
        utm: input.utm,
      });

      const sessRes = await tx.query<{ id: string }>(
        `INSERT INTO chat_sessions (
           customer_id, site_id, project_id, status, ip_hash, user_agent, started_at, last_active_at
         )
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'active', $4::bytea, $5, $6, $6)
         RETURNING id`,
        [custId, params.site.id, projectId, ipHash, safeUserAgent, now],
      );
      const sessId = sessRes.rows[0]!.id;
      const greet = await this.resolveGreeting(tx, params.site, input.fullName);
      return { customerId: custId, sessionId: sessId, greeting: greet };
    });

    // (8) Sign short-lived JWT + issue 256-bit refresh token in Redis
    const signed = this.jwtService.sign({
      sub: customerId,
      sid: sessionId,
      site: params.site.id,
    });
    const refreshToken = await this.refreshStore.issue(sessionId);

    // Log ONLY non-PII identifiers (never phone, email, name, or token)
    this.logger.info(
      {
        siteId: params.site.id,
        sessionId,
        hasPhone: Boolean(phoneHash),
        hasEmail: Boolean(emailHash),
      },
      'Lead registered and session created',
    );

    return {
      sessionId,
      accessToken: signed.token,
      expiresIn: signed.expiresIn,
      greeting,
      history: [],
      refreshToken,
    };
  }

  async refreshSessionToken(params: {
    sessionId: string;
    providedRefreshToken: string | null;
    rawOrigin: string | undefined;
    headerSiteKey: string | undefined;
  }): Promise<RefreshTokenResult> {
    if (!UUID_REGEX.test(params.sessionId)) {
      throw new AppError('TOKEN_INVALID', 401, 'Phiên làm việc không hợp lệ.');
    }
    if (!params.providedRefreshToken) {
      throw new AppError('TOKEN_INVALID', 401, 'Thiếu token làm mới phiên.');
    }

    const res = await this.db.query<SessionRefreshRow>(
      `SELECT s.id, s.customer_id, s.site_id, s.status, s.last_active_at, c.anonymized_at
       FROM chat_sessions s
       JOIN customers c ON c.id = s.customer_id
       WHERE s.id = $1::uuid
       LIMIT 1`,
      [params.sessionId],
    );

    const session = res.rows[0];
    if (!session || session.status !== 'active' || session.anonymized_at !== null) {
      await this.refreshStore.revoke(params.sessionId);
      throw new AppError('TOKEN_INVALID', 401, 'Phiên làm việc đã đóng hoặc không hợp lệ.');
    }

    const site = await this.siteRepo.findById(session.site_id);
    if (!site) {
      throw new AppError('ORIGIN_NOT_ALLOWED', 403, 'Nguồn truy cập không được phép.');
    }
    if (!site.isActive) {
      throw new AppError(
        'SITE_DISABLED',
        403,
        'Dịch vụ tư vấn tạm thời ngừng hoạt động trên trang này.',
      );
    }
    if (params.headerSiteKey && params.headerSiteKey.trim() !== site.siteKey) {
      throw new AppError('FORBIDDEN', 403, 'Phiên làm việc không thuộc trang web này.');
    }

    let approvedOrigin: string | null = null;
    if (params.rawOrigin !== undefined) {
      const normalized = normalizeOrigin(params.rawOrigin);
      if (!normalized || !isOriginAllowed(normalized, site.allowedOrigins)) {
        throw new AppError('ORIGIN_NOT_ALLOWED', 403, 'Nguồn truy cập không được phép.');
      }
      approvedOrigin = normalized;
    }

    const now = this.clock.now();
    const lastActiveMs = new Date(session.last_active_at).getTime();
    if (now.getTime() - lastActiveMs > SESSION_MAX_IDLE_MS) {
      await this.refreshStore.revoke(session.id);
      await this.db.query(
        `UPDATE chat_sessions SET status = 'closed', ended_at = $2 WHERE id = $1::uuid AND status = 'active'`,
        [session.id, now],
      );
      throw new AppError(
        'TOKEN_EXPIRED',
        401,
        'Phiên làm việc đã hết hạn sau 24 giờ không hoạt động.',
      );
    }

    const rotation = await this.refreshStore.rotate(session.id, params.providedRefreshToken);
    if (rotation.status === 'reused') {
      // Token reuse detected -> revoke entire session in DB immediately
      await this.db.query(
        `UPDATE chat_sessions SET status = 'closed', ended_at = $2 WHERE id = $1::uuid`,
        [session.id, now],
      );
      this.logger.warn(
        { sessionId: session.id, siteId: session.site_id },
        'Refresh token reuse detected; session revoked',
      );
      throw new AppError('TOKEN_INVALID', 401, 'Phát hiện dùng lại token cũ, phiên đã bị thu hồi.');
    }

    if (rotation.status !== 'rotated') {
      throw new AppError('TOKEN_INVALID', 401, 'Token làm mới không hợp lệ hoặc đã hết hạn.');
    }

    await this.db.query(`UPDATE chat_sessions SET last_active_at = $2 WHERE id = $1::uuid`, [
      session.id,
      now,
    ]);

    const signed = this.jwtService.sign({
      sub: session.customer_id,
      sid: session.id,
      site: session.site_id,
    });

    return {
      sessionId: session.id,
      accessToken: signed.token,
      expiresIn: signed.expiresIn,
      refreshToken: rotation.newToken,
      approvedOrigin,
    };
  }

  async listSessionMessages(sessionId: string, rawQuery: unknown): Promise<ListMessagesResult> {
    const parsed = SessionMessagesQuerySchema.safeParse(rawQuery ?? {});
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', 400, 'Tham số phân trang không hợp lệ.');
    }

    const { limit, before } = parsed.data;
    let beforeTimestamp: Date | null = null;
    let beforeId: string | null = null;

    if (before) {
      if (UUID_REGEX.test(before)) {
        const cursorRes = await this.db.query<{ created_at: Date | string }>(
          `SELECT created_at FROM chat_messages WHERE id = $1::uuid AND session_id = $2::uuid LIMIT 1`,
          [before, sessionId],
        );
        if (!cursorRes.rows[0]) {
          return { messages: [], has_more: false, next_before: null };
        }
        beforeTimestamp = new Date(cursorRes.rows[0].created_at);
        beforeId = before;
      } else {
        const parsedDate = new Date(before);
        if (Number.isNaN(parsedDate.getTime())) {
          throw new AppError(
            'VALIDATION_ERROR',
            400,
            'Tham số before phải là UUID tin nhắn hoặc thời gian ISO hợp lệ.',
          );
        }
        beforeTimestamp = parsedDate;
      }
    }

    const fetchLimit = limit + 1;
    let res;
    if (beforeTimestamp && beforeId) {
      res = await this.db.query<MessageRow>(
        `SELECT m.id, m.role, m.content, m.created_at, ht.ticket_no
         FROM chat_messages m
         LEFT JOIN LATERAL (
           SELECT t.ticket_no FROM handoff_tickets t
           WHERE t.message_id = m.id
           ORDER BY t.created_at DESC
           LIMIT 1
         ) ht ON true
         WHERE m.session_id = $1::uuid
           AND m.role IN ('user', 'assistant')
           AND (m.created_at < $2 OR (m.created_at = $2 AND m.id < $3::uuid))
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT $4`,
        [sessionId, beforeTimestamp, beforeId, fetchLimit],
      );
    } else if (beforeTimestamp) {
      res = await this.db.query<MessageRow>(
        `SELECT m.id, m.role, m.content, m.created_at, ht.ticket_no
         FROM chat_messages m
         LEFT JOIN LATERAL (
           SELECT t.ticket_no FROM handoff_tickets t
           WHERE t.message_id = m.id
           ORDER BY t.created_at DESC
           LIMIT 1
         ) ht ON true
         WHERE m.session_id = $1::uuid
           AND m.role IN ('user', 'assistant')
           AND m.created_at < $2
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT $3`,
        [sessionId, beforeTimestamp, fetchLimit],
      );
    } else {
      res = await this.db.query<MessageRow>(
        `SELECT m.id, m.role, m.content, m.created_at, ht.ticket_no
         FROM chat_messages m
         LEFT JOIN LATERAL (
           SELECT t.ticket_no FROM handoff_tickets t
           WHERE t.message_id = m.id
           ORDER BY t.created_at DESC
           LIMIT 1
         ) ht ON true
         WHERE m.session_id = $1::uuid
           AND m.role IN ('user', 'assistant')
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT $2`,
        [sessionId, fetchLimit],
      );
    }

    const hasMore = res.rows.length > limit;
    const pageDesc = hasMore ? res.rows.slice(0, limit) : res.rows;
    const chronological = [...pageDesc].reverse();

    const messages: PublicChatMessage[] = chronological.map((row) => {
      const item: PublicChatMessage = {
        id: row.id,
        role: row.role,
        content: row.content,
        created_at: new Date(row.created_at).toISOString(),
      };
      if (row.ticket_no !== null && row.ticket_no !== undefined) {
        const parsedTicket = Number(row.ticket_no);
        if (Number.isFinite(parsedTicket)) {
          item.ticket_no = parsedTicket;
        }
      }
      return item;
    });

    return {
      messages,
      has_more: hasMore,
      next_before: hasMore && messages[0] ? messages[0].id : null,
    };
  }
}
