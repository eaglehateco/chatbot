# NGỮ CẢNH CHUNG (dán kèm MỌI nhiệm vụ)

> Bạn là một sub-agent lập trình (mức trung cấp) trong nhóm xây **Chatbox AI tư vấn bất động sản**. Bạn chỉ làm đúng nhiệm vụ được giao, trong đúng thư mục được phép sửa, và tuân thủ các hợp đồng (interface) ở tài liệu này để mã của bạn ghép được với mã của các agent khác.

## 1. Sản phẩm trong 10 dòng
- Widget nhúng website bằng 1 thẻ `<script>`. Khách nhập họ tên + (SĐT hoặc email) + đồng ý xử lý dữ liệu rồi mới chat.
- Trợ lý AI (mặc định Gemini, qua lớp adapter, thêm nhà cung cấp khác bằng cấu hình) đóng vai nhân viên kinh doanh bất động sản.
- Dữ liệu dự án nằm trong PostgreSQL 16 + pgvector tự host. AI tra cứu bằng tìm kiếm lai (vector + full-text) và các hàm SQL có tham số (`search_units`, `hybrid_search`).
- Không có dữ liệu để trả lời thì: tạo `handoff_tickets` + sự kiện `outbox_events`, trả khách câu mẫu cố định, worker báo nhân viên trực qua **Facebook Messenger** và/hoặc **Zalo Bot** (bật/tắt theo site trong `sites.handoff_config.channels`, xem `docs/handoff-channels.md`). Nhân viên (đã liên kết bằng `DANGKY <mã>`) nhắn Page: `BATDAU`, `NHAN <số>` (hoặc bấm nút "Nhận xử lý"), `XONG <số> <ghi chú>`, `DS`, `NGHI`. Cửa sổ nhắn tin Messenger chỉ **24 giờ** kể từ tin cuối của nhân viên.
- Khách trên website KHÔNG có Messenger PSID; hệ thống không nhắn Messenger cho khách. Nhân viên chủ động gọi/nhắn khách bằng SĐT.

## 2. BA QUY TẮC BẤT BIẾN (không bao giờ nới lỏng)
1. AI chỉ trả lời bằng dữ liệu dự án trong DB (ngữ cảnh truy xuất + kết quả công cụ). Không kiến thức ngoài, không suy đoán số liệu, không bật tìm kiếm web của model. Mọi câu trả lời phải có `source_ids` hợp lệ.
2. Thiếu dữ liệu thì không trả lời bừa: tạo ticket, trả câu mẫu cố định, báo Facebook Messenger.
3. Phản hồi cho khách không quá 20 giây. Hạn chót tổng **18 giây** bằng `AbortController`, truyền `AbortSignal` xuống mọi lời gọi ngoài. Quá hạn: câu dự phòng + ticket `timeout`.

## 3. Công nghệ (bắt buộc, không tự đổi)
Node.js 20 LTS trở lên, pnpm workspace, TypeScript `strict`. NestJS + Fastify (api, worker). Preact + Vite (widget). PostgreSQL 16 + pgvector (>= 0.7), Redis 7. Truy vấn DB bằng `pg` (node-postgres) hoặc Kysely; migration SQL thuần (`node-pg-migrate`). Validate bằng `zod`. Log bằng `pino`. Test: Vitest (DB/Redis local qua `@app/test-infra`), Playwright, k6. **Không dùng Docker.** Không dùng ORM che SQL/pgvector. Không thêm thư viện lớn khi không cần; nếu cần thêm, nêu lý do trong báo cáo.

## 3b. HẠ TẦNG CỤC BỘ: PostgreSQL và Redis ĐÃ CÀI SẴN trên máy dev (bắt buộc đọc)
Chủ dự án đã có PostgreSQL và Redis chạy sẵn trên máy local (cài trực tiếp trên hệ điều hành). **Mọi agent dùng hai dịch vụ này cho cả phát triển và test; không dựng DB/Redis khác.**

**Dự án KHÔNG dùng Docker ở bất kỳ khâu nào** (phát triển, test, CI, staging, production): không Dockerfile, không docker compose, không devcontainer, không Testcontainers. Mọi thứ cài và chạy trực tiếp trên hệ điều hành. Nếu một thư viện/công cụ đòi Docker thì chọn cách khác hoặc dừng và hỏi.

**Yêu cầu phía Postgres local (agent chỉ kiểm tra bằng `pnpm infra:check`, không tự cài đè):** phiên bản >= 16; có sẵn (cài ở mức hệ điều hành) các extension `vector` (pgvector >= 0.7), `unaccent`, `pg_trgm`, `pgcrypto`; lắng nghe `127.0.0.1` (không mở ra mạng ngoài). **Redis:** >= 7, chỉ lắng nghe `127.0.0.1`, nên bật mật khẩu (`requirepass`/ACL).

**Biến môi trường (đặt trong `.env.local`, đã `.gitignore`; `.env.example` chỉ chứa placeholder):**
| Biến | Dùng cho | Ghi chú |
|---|---|---|
| `LOCAL_PG_SUPERUSER_URL` | CHỈ script `infra:bootstrap` và test-infra (tạo DB/role/extension, tạo-xóa DB test) | Ví dụ `postgres://<user>:<pass>@127.0.0.1:5432/postgres`. **Không bao giờ** dùng trong mã ứng dụng. |
| `DATABASE_URL` | api (role `app_chat`) | DB `chatbox_dev` |
| `DATABASE_URL_WORKER` | worker (role `app_worker`) | DB `chatbox_dev` |
| `DATABASE_URL_ADMIN` | import, migrate, seed (role `app_admin`) | DB `chatbox_dev` |
| `DATABASE_URL_REPORT` | báo cáo (role `app_report`) | tùy chọn |
| `REDIS_URL` | dev | `redis://:<pass>@127.0.0.1:6379/0` |
| `TEST_REDIS_URL` | test tích hợp | **chỉ số DB khác dev**: `redis://:<pass>@127.0.0.1:6379/15` |
| `E2E_REDIS_URL` | e2e (T16) | `redis://:<pass>@127.0.0.1:6379/14` |
| `APP_CHAT_PASSWORD`, `APP_WORKER_PASSWORD`, `APP_ADMIN_PASSWORD`, `APP_REPORT_PASSWORD` | CHỈ `infra:bootstrap` | mật khẩu 4 role, phải khớp với các `DATABASE_URL*` ở trên |
Không đoán host/cổng/mật khẩu: lấy từ `.env.local`; thiếu thì dừng và báo (mục 11). **Không in giá trị bí mật ra log/báo cáo.**

**Quy tắc cô lập (máy local có thể chứa dữ liệu của dự án khác):**
1. Chỉ được tạo/sửa/xóa database có tên bắt đầu bằng `chatbox_` (`chatbox_dev`, `chatbox_test_*`, `chatbox_e2e`). Mọi helper phải **từ chối** (ném lỗi) nếu tên DB không khớp. Không bao giờ `DROP DATABASE`/`DROP ROLE` ngoài tiền tố này.
2. Role dự án (`app_chat`, `app_worker`, `app_admin`, `app_report`) là đối tượng **toàn cụm** Postgres. Trước khi tạo, kiểm tra tồn tại: nếu đã có role cùng tên mà **không** có `COMMENT ON ROLE ... IS 'chatbox'` -> **DỪNG, không sửa**, báo teamlead (có thể trùng dự án khác).
3. Redis không có "database riêng" thật sự: dev dùng DB 0, test DB 15, e2e DB 14; **mọi khóa có tiền tố `chatbox:`** (cấu hình ở một chỗ). Test chỉ được dọn bằng `DEL` theo tiền tố hoặc `FLUSHDB` trên **đúng chỉ số test** (tự kiểm tra `TEST_REDIS_URL` khác `REDIS_URL` trước khi dọn). **Cấm `FLUSHALL`, `KEYS *` trên production-like, `CONFIG SET` thay đổi cấu hình máy chủ.**
4. Test tích hợp: mỗi worker Vitest dùng một DB riêng `chatbox_test_<id>` tạo từ **template** `chatbox_test_template` (migrate một lần ở `globalSetup`, sau đó `CREATE DATABASE ... TEMPLATE`), xóa khi xong (kể cả khi test lỗi). DB mồ côi từ lần chạy hỏng được `pnpm infra:clean-test` dọn (chỉ tiền tố `chatbox_test_`).
5. **Mô phỏng Redis/Postgres hỏng:** không bao giờ tắt dịch vụ thật của máy. Cho mã kết nối qua `createTcpProxy()` của `@app/test-infra` rồi ngắt/mở proxy đó.
6. Chuỗi kết nối chỉ chứa mật khẩu qua biến môi trường; không ghi vào file cấu hình đã commit hay log.

**Công cụ (chủ sở hữu):** `pnpm infra:check` (T00 viết: kiểm tra kết nối Postgres/Redis, phiên bản, extension có sẵn trong `pg_available_extensions`, quyền, chỉ số Redis; in "OK/THIẾU" từng mục và hướng dẫn sửa, không in bí mật) · `pnpm infra:bootstrap` (T01: tạo DB `chatbox_dev` + `chatbox_test_template`, role, extension; **idempotent**) · `pnpm infra:clean-test` (T01) · gói `@app/test-infra` (T01: `createTestDb()`, `createTestRedis()`, `createTcpProxy()`, `globalSetup`, bảo vệ tiền tố). Agent khác chỉ **dùng** `@app/test-infra`, không tự viết helper kết nối riêng.

## 4. Cấu trúc repo và QUYỀN SỞ HỮU THƯ MỤC
```
apps/api/src/{config,common,modules/{widget,leads,chat,orchestrator,retrieval,llm,handoff,meta,zalo,profile,health}}
apps/worker/src/{runner,jobs}
apps/widget/            (Preact)
packages/shared-types/  (hợp đồng, zod schema)        <- chỉ T00 sửa; agent khác chỉ ĐỌC
packages/core-utils/    (crypto, pii, vn-format, FakeEmbeddingProvider)  <- T02
packages/llm/           (LLMProvider, Gemini, Resilient, Fake)           <- T07
packages/meta/          (MessengerClient, PageTokenService, chữ ký webhook, parser lệnh, dựng tin)  <- T10
packages/zalo/          (ZaloBotClient, webhook, gửi tin Zalo Bot)                      <- T10
packages/test-infra/    (@app/test-infra: DB/Redis test cục bộ)       <- khung T00, nội dung T01
packages/handoff/       (HandoffService, repository ticket, nhận/đóng nguyên tử)           <- T10
db/{migrations,seed,import}/   eval/   ops/   docs/
```
- **`apps/api` và `apps/worker` KHÔNG import nhau.** Mã dùng chung cho cả hai nằm trong `packages/*`; `apps/*/modules` chỉ là lớp bọc NestJS mỏng.
- Chỉ sửa trong thư mục được ghi ở mục "Sở hữu" của nhiệm vụ. Cần đổi thứ ngoài phạm vi (đặc biệt `packages/shared-types`): **dừng, ghi đề xuất vào báo cáo, không tự sửa**.
- Mỗi agent làm trên nhánh `feat/T<mã>-<tên-ngắn>`; commit nhỏ theo Conventional Commits (`feat:`, `fix:`, `test:`, `chore:`).

## 5. Quy ước code
- Tên file `kebab-case.ts`; lớp `PascalCase`; biến/hàm `camelCase`; cột DB `snake_case`. Chuyển đổi snake_case ↔ camelCase ở tầng repository, không để lẫn vào logic.
- Không `any` (trừ ranh giới thư viện, kèm chú thích). Không `console.log` (dùng logger). Không `TODO` mà không ghi vào báo cáo.
- Mọi input ngoài (HTTP, webhook, đầu ra LLM, file Excel) qua `zod`.
- Thời gian lấy qua `Clock` (inject) để test được. Giờ lưu UTC (`timestamptz`).
- Tiền VND là số nguyên (`numeric(16,0)` trong DB; JS dùng `number`, an toàn vì < 2^53). `pg` trả `numeric` dạng chuỗi: **phải chuyển sang number** ở repository.
- Mọi SQL có tham số `$1..`, tuyệt đối không nối chuỗi. Không text-to-SQL.
- Mọi lời gọi ngoài (LLM, Meta, embedding, Turnstile) có timeout, nhận `AbortSignal`, retry có giới hạn, và có bản `Fake` để test.
- Không đưa SĐT/email/token vào log, prompt LLM, thông báo lỗi. Dùng bộ lọc log của T02.
- Bí mật chỉ lấy từ biến môi trường; có `.env.example`; không commit bí mật.

## 6. HỢP ĐỒNG CHUNG (nằm trong `packages/shared-types`, do T00 tạo; bạn import, không sửa)
```ts
// ---- db.ts
export interface QueryResult<T> { rows: T[]; rowCount: number }
export interface Tx { query<T = any>(sql: string, params?: readonly unknown[]): Promise<QueryResult<T>> }
export interface Db extends Tx { withTransaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> }
export interface Clock { now(): Date }

// ---- errors.ts
export type ErrorCode = 'VALIDATION_ERROR'|'TOKEN_EXPIRED'|'TOKEN_INVALID'|'ORIGIN_NOT_ALLOWED'|'SITE_DISABLED'
  |'DUPLICATE_MESSAGE'|'MESSAGE_TOO_LONG'|'RATE_LIMITED'|'AI_UNAVAILABLE'|'FORBIDDEN'|'NOT_FOUND'|'NOT_IMPLEMENTED'|'INTERNAL';
export class AppError extends Error {
  constructor(public code: ErrorCode, public httpStatus: number, message: string, public details?: unknown) { super(message); }
}
// Định dạng lỗi HTTP: { error: { code, message, trace_id } }

// ---- domain.ts
export type Intent = 'project_question'|'unit_search'|'price_policy'|'comparison'|'book_visit'|'human_request'|'chitchat'|'out_of_scope';
export type HandoffReason = 'no_data'|'low_score'|'timeout'|'llm_error'|'customer_request'|'sales_ready';
export type TicketStatus = 'pending'|'notifying'|'sent'|'acknowledged'|'escalated'|'resolved'|'failed';
export type OutboxEventType = 'chunk.rebuild'|'embed.chunk'|'handoff.notify'|'handoff.escalate'|'session.summarize';
export interface Usage { tokensIn: number; tokensOut: number }
export interface ProfileUpdates { budget_min?: number; budget_max?: number; bedrooms?: number;
  purpose?: 'o'|'dau_tu'|'khac'; timeline?: string; preferred_area?: string; preferred_direction?: string }

// ---- llm.ts
export interface ToolDef { name: string; description: string; parameters: Record<string, unknown> /* JSON Schema */ }
export interface LLMMessage { role: 'user'|'assistant'|'tool'; content: string; toolCallId?: string; toolName?: string }
export interface LLMRequest { system: string; messages: LLMMessage[]; tools?: ToolDef[];
  responseSchema?: Record<string, unknown>; temperature: number; maxOutputTokens: number;
  model?: string; signal: AbortSignal }
export interface LLMResult { text?: string; toolCalls?: { id: string; name: string; args: unknown }[];
  usage: Usage; model: string; provider: string; latencyMs: number }
export type LLMErrorCode = 'TIMEOUT'|'RATE_LIMIT'|'UPSTREAM'|'BLOCKED'|'BAD_RESPONSE'|'ABORTED';
export class LLMError extends Error { constructor(public code: LLMErrorCode, public retryable: boolean, message: string) { super(message); } }
export interface LLMProvider { readonly name: string; generate(req: LLMRequest): Promise<LLMResult> }
export interface EmbeddingProvider { readonly name: string; readonly model: string; readonly dimensions: number;
  embed(texts: string[], signal?: AbortSignal): Promise<number[][]> }

// ---- retrieval.ts   (T05 cài đặt)
export type SourceType = 'project'|'building'|'unit'|'amenity'|'policy'|'faq'|'document';
export interface RetrievedChunk { id: string; sourceType: SourceType; sourceId: string; title: string|null;
  content: string; metadata: Record<string, unknown>; similarity: number /*0..1*/; score: number /*RRF*/ }
export interface UnitRow { id: string; projectId: string; code: string; buildingName: string|null; floor: number|null;
  unitType: string|null; bedrooms: number|null; bathrooms: number|null; areaGrossM2: number|null; areaNetM2: number|null;
  direction: string|null; view: string|null; price: number|null; pricePerM2: number|null; priceNote: string|null;
  status: 'available'|'reserved'|'sold' }
export interface UnitSearchFilter { projectIds: string[]; minPrice?: number; maxPrice?: number; bedrooms?: number;
  minArea?: number; maxArea?: number; direction?: string; buildingId?: string; limit?: number }
export interface ProjectInfo { id: string; code: string; name: string; developer: string|null; projectType: string|null;
  address: string|null; district: string|null; city: string|null; handoverDate: string|null; legalStatus: string|null;
  description: string|null; highlights: string[]; status: string }
export interface AmenityRow { id: string; category: string|null; name: string; description: string|null;
  isInternal: boolean; distanceKm: number|null; travelMin: number|null }
export interface PolicyRow { id: string; policyType: string; title: string; content: string; validFrom: string|null; validTo: string|null }
export interface RetrievalService {
  searchText(p: { projectIds: string[]; queryText: string; embedding: number[]; limit?: number }): Promise<RetrievedChunk[]>;
  searchUnits(f: UnitSearchFilter): Promise<UnitRow[]>;            // chỉ căn available, tối đa 10
  getUnitByCode(projectIds: string[], code: string): Promise<UnitRow|null>;   // mọi trạng thái
  getUnitsByIds(ids: string[]): Promise<UnitRow[]>;                // mọi trạng thái (validator dùng)
  getProjectInfo(projectId: string): Promise<ProjectInfo|null>;
  listAmenities(projectId: string, o?: { category?: string; internal?: boolean }): Promise<AmenityRow[]>;
  getActivePolicies(projectId: string, type?: string, at?: Date): Promise<PolicyRow[]>; // loại chính sách hết hạn
}

// ---- orchestrator.ts   (T08 cài đặt)
export interface OrchestratorInput { traceId: string; siteId: string; sessionId: string; customerId: string;
  customerName: string; projectIds: string[]; userMessage: string;
  history: { role: 'user'|'assistant'; content: string }[]; summary: string|null;
  profile: Record<string, unknown>; deadlineAt: number /*epoch ms*/; signal: AbortSignal }
export interface RetrievalTrace { topSimilarity: number|null; chunkIds: string[]; toolsCalled: { name: string; args: unknown }[] }
export type OrchestratorResult =
 | { kind: 'answer'; intent: Intent; answer: string; sourceIds: string[]; profileUpdates: ProfileUpdates;
     suggestedNextQuestion?: string; needsHuman: boolean; usage: Usage; llm: { provider: string; model: string };
     promptId: string|null; retrieval: RetrievalTrace; guardrailFlags: string[] }
 | { kind: 'handoff'; reason: HandoffReason; intent?: Intent; fixedReply: string; usage?: Usage;
     retrieval?: RetrievalTrace; guardrailFlags: string[] }
 | { kind: 'out_of_scope'; reply: string; usage?: Usage; guardrailFlags: string[] };
export interface Orchestrator { handle(input: OrchestratorInput): Promise<OrchestratorResult> }

// ---- handoff.ts   (T10 cài đặt)
export interface CreateTicketInput { customerId: string; sessionId: string; messageId?: string; siteId: string;
  projectId?: string; question: string; reason: HandoffReason; priority?: 1|2|3; summary?: string;
  snapshot: Record<string, unknown> /* KHÔNG chứa SĐT/email */ }
export interface CreateTicketResult { ticketId: string|null; ticketNo: number|null;
  outcome: 'created'|'duplicate'|'merged'|'rate_limited' }
export interface HandoffService { createTicket(tx: Tx, input: CreateTicketInput): Promise<CreateTicketResult> }

// ---- meta.ts   (T10 cài đặt client thật + fake; Page token KHÔNG có refresh token)
export type MessengerErrorCode = 'TOKEN_INVALID'|'WINDOW_CLOSED'|'USER_UNAVAILABLE'|'PERMISSION'|'RATE_LIMIT'|'UPSTREAM'|'INVALID';
export class MessengerError extends Error { constructor(public code: MessengerErrorCode, public retryable: boolean, message: string) { super(message); } }
export interface MessengerButton { title: string /* <=20 */; payload: string }
export interface MessengerClient {
  sendText(pageToken: string, psid: string, text: string, signal?: AbortSignal): Promise<{ messageId: string }>;
  sendButtons(pageToken: string, psid: string, text: string, buttons: MessengerButton[], signal?: AbortSignal): Promise<{ messageId: string }>;
  getMe(pageToken: string, signal?: AbortSignal): Promise<{ id: string; name: string }>;
}
export interface Notifier { readonly channel: 'messenger'|'email'|'telegram';
  send(to: { staffId: string; address: string }, subject: string, body: string, signal?: AbortSignal): Promise<{ externalId?: string }> }
```
**Tiện ích dùng chung (T02 cài đặt trong `packages/core-utils`)** — các agent khác import theo chữ ký này, có thể dùng bản giả tạm cho đến khi T02 xong:
```ts
encryptField(plain: string): Buffer;  decryptField(buf: Buffer): string;      // AES-256-GCM, có version khóa
hmacHash(normalized: string): Buffer;                                          // HMAC-SHA256 với pepper
normalizePhoneVN(raw: string): string | null;  normalizeEmail(raw: string): string | null;
maskPii(text: string): string;                                                 // che SĐT/email trong chuỗi tự do
formatVndWords(n: number): string;      // 3200000000 -> "3,2 tỷ đồng"; 850000000 -> "850 triệu đồng"
extractMoneyVnd(text: string): number[];// hiểu "3,2 tỷ", "3.200.000.000", "850 triệu", "3 tỷ 200 triệu"
formatAreaM2(n: number): string;        // 68 -> "68 m2"; 68.5 -> "68,5 m2"
extractAreasM2(text: string): number[]; // "68 m2", "68,5m²", "68 mét vuông"
class FakeEmbeddingProvider implements EmbeddingProvider  // vector 768 chiều xác định từ văn bản; tùy chọn mô phỏng lỗi/chậm
sha256Hex(text: string): string;
```

## 7. Hằng số và biến môi trường (tên chính thức)
`CHAT_DEADLINE_MS=18000`, `RETRIEVAL_MIN_SIMILARITY=0.55`, `RETRIEVAL_TOP_K=8`, `MAX_MESSAGE_CHARS=1000`, `HISTORY_TURNS=8`, `JWT_TTL_SEC=900`, `HANDOFF_MERGE_WINDOW_MIN=10`, `HANDOFF_MAX_PER_CUSTOMER_PER_HOUR=3`, `MESSENGER_WINDOW_HOURS=24`, `MESSENGER_MIN_REMAINING_MIN=5`, `DATABASE_URL`, `DATABASE_URL_WORKER`, `DATABASE_URL_ADMIN`, `LOCAL_PG_SUPERUSER_URL` (chỉ công cụ hạ tầng), `REDIS_URL`, `TEST_REDIS_URL`, `E2E_REDIS_URL`, `JWT_SIGNING_KEY`, `JWT_KID`, `DATA_ENCRYPTION_KEYS` (JSON: `{"1":"<base64 32 byte>"}`), `DATA_ENCRYPTION_ACTIVE_VERSION`, `PHONE_HASH_PEPPER`, `GEMINI_API_KEY`, `META_APP_ID`, `META_APP_SECRET`, `META_PAGE_ID`, `META_VERIFY_TOKEN`, `META_GRAPH_VERSION`, `META_GRAPH_BASE_URL` (mặc định `https://graph.facebook.com`; chỉ được đổi khi `NODE_ENV` khác `production`, để test trỏ về Fake Meta server), `TURNSTILE_SECRET`, `SMTP_URL`, `LOG_LEVEL`. Đọc và kiểm tra bằng zod ở `apps/*/src/config`. Tên model AI **không đóng cứng**: đọc từ `sites.llm_config`.

**Câu mẫu cố định** (hằng số trong `packages/shared-types/src/constants.ts`, do T00 tạo; T08 và T09 import, không tự định nghĩa lại):
- `HANDOFF_REPLY`: "Thông tin này mình cần xác nhận với bộ phận chăm sóc khách hàng để đảm bảo chính xác. Mình đã chuyển câu hỏi của anh/chị, bên mình sẽ liên hệ lại qua thông tin anh/chị đã cung cấp trong thời gian sớm nhất."
- `TIMEOUT_REPLY`: "Mình cần thêm thời gian để kiểm tra thông tin này. Mình đã chuyển câu hỏi cho tư vấn viên, bên mình sẽ liên hệ lại với anh/chị sớm nhất."
- `TECH_ERROR_REPLY`: "Hiện hệ thống đang bận. Mình đã ghi nhận câu hỏi và chuyển cho tư vấn viên, bên mình sẽ liên hệ lại với anh/chị sớm nhất."
- `HUMAN_REQUEST_REPLY`: "Mình đã báo tư vấn viên, bên mình sẽ liên hệ với anh/chị qua thông tin đã đăng ký trong thời gian sớm nhất."
- `OUT_OF_SCOPE_REPLY`: "Mình chỉ hỗ trợ tư vấn về các dự án bất động sản của chúng tôi. Anh/chị đang quan tâm căn hộ nào, hoặc cần mình giúp tìm căn phù hợp ngân sách không ạ?"

## 8. Quy ước DB
- Schema gốc: `db/migrations/0001_init.sql` (= `schema.sql`). Không sửa schema. Cần đổi: đề xuất migration mới trong báo cáo, chờ teamlead duyệt.
- Mỗi dịch vụ dùng role riêng: `app_chat` (API), `app_worker` (worker **và riêng module `meta` của API**, vì webhook Facebook phải đọc Page token, ghi `meta_webhook_events`, cập nhật cửa sổ 24 giờ — những việc `app_chat` không được phép), `app_admin` (import), `app_report`. Không dùng superuser trong mã ứng dụng.
- Hàm/view có sẵn: `search_units(...)`, `hybrid_search(...)`, `immutable_unaccent`, `v_units_available`, `v_unanswered_questions`, `v_lead_overview`. Trigger `trg_enqueue_chunk_rebuild` tự ghi `outbox_events`.
- `outbox_events`: lấy việc bằng `FOR UPDATE SKIP LOCKED`; backoff; quá `max_attempts` chuyển `dead`.

## 9. Quy ước kiểm thử
- Vitest. Test đơn vị không chạm mạng/DB. Test tích hợp dùng **Postgres/Redis local có sẵn** qua `@app/test-infra` (DB test riêng từ template, Redis chỉ số 15; xem mục 3b), chạy migration thật.
- Không gọi API thật (Gemini/Meta/Turnstile) trong test; dùng Fake. Fake phải mô phỏng được: thành công, chậm, 429, 5xx, timeout.
- Tên test mô tả hành vi tiếng Việt hoặc Anh nhất quán. Mỗi quy tắc nghiệp vụ trong nhiệm vụ → ít nhất 1 test.
- Test phải ổn định (không `sleep` ngẫu nhiên; dùng Clock giả/fake timers).
- Độ phủ mục tiêu: >= 80% dòng cho module bạn sở hữu (không chạy theo số; ưu tiên nhánh lỗi).

## 10. MẪU BÁO CÁO CUỐI (bắt buộc, nộp dưới dạng `docs/reports/T<mã>.md`)
```
# Báo cáo T<mã> - <tên>
1. Tóm tắt (<= 8 dòng): đã làm gì.
2. File đã tạo/sửa (danh sách đường dẫn).
3. Cách chạy & kiểm thử (lệnh chính xác) + kết quả (dán đầu ra tóm tắt: số test pass/fail, độ phủ).
4. Đối chiếu tiêu chí hoàn thành: từng mục DoD -> ĐẠT / CHƯA ĐẠT + bằng chứng.
5. Quyết định kỹ thuật & giả định (kèm lý do).
6. Việc chưa làm / rủi ro / nợ kỹ thuật.
7. Đề xuất thay đổi hợp đồng (nếu có) - KHÔNG tự sửa.
8. Câu hỏi cho teamlead.
```

## 11. Khi nào PHẢI dừng và hỏi (không đoán)
- Tài liệu/hợp đồng mâu thuẫn nhau hoặc thiếu thông tin ảnh hưởng thiết kế.
- Cần sửa thư mục ngoài quyền sở hữu hoặc đổi hợp đồng/schema.
- Không chắc API bên thứ ba (Gemini, Meta, Turnstile): tra tài liệu chính thức; nếu vẫn không chắc, ghi vào `docs/assumptions-T<mã>.md` và hỏi. **Không bịa tên endpoint, tên sự kiện, tên model.**
- Yêu cầu nghe có vẻ vi phạm 3 quy tắc bất biến hoặc quy tắc bảo mật.
Khi hỏi: nêu bối cảnh, 2-3 phương án, phương án bạn nghiêng về, và tác động nếu chọn sai. Trong lúc chờ, làm tiếp phần không bị chặn.

## 12. Cách làm việc (mọi nhiệm vụ)
1. Đọc kỹ nhiệm vụ + ngữ cảnh chung. Viết kế hoạch <= 10 dòng (file sẽ tạo, thứ tự, giả định) rồi mới code.
2. Làm theo bước nhỏ; mỗi bước chạy được và có test. Chạy `pnpm lint && pnpm test` trước mỗi commit.
3. Không làm thêm ngoài phạm vi, không "tiện tay" tối ưu thứ không được giao.
4. Xong thì tự rà soát bằng DoD, rồi nộp báo cáo theo mẫu.
