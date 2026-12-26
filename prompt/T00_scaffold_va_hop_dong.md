# T00 - Dựng khung repo và hợp đồng chung

**Vai trò:** Kỹ sư nền tảng. Bạn tạo bộ khung để mọi agent khác làm song song mà không giẫm chân nhau.
**Phụ thuộc:** không (làm ĐẦU TIÊN, các nhiệm vụ khác chờ T00 xong).
**Sở hữu (được sửa):** toàn bộ gốc repo (cấu hình), `packages/shared-types`, `packages/{llm,meta,handoff}` (chỉ tạo khung rỗng có `index.ts`, `package.json`, `tsconfig`), `apps/*/` chỉ ở mức khung (main.ts, module rỗng, config), `ops/scripts/infra-check.ts`.
**Đọc thêm:** `01_SHARED_CONTEXT.md` (mục 6 là nội dung bạn phải hiện thực thành mã).

## 1. Mục tiêu
Một monorepo pnpm chạy được `pnpm install && pnpm build && pnpm test && pnpm lint` với khung rỗng, kèm `packages/shared-types` chứa **đúng** các hợp đồng ở mục 6 của ngữ cảnh chung (TypeScript + zod), và `pnpm infra:check` xác nhận Postgres/Redis có sẵn trên máy dùng được.

## 2. Việc cần làm
1. **Khởi tạo monorepo** (`pnpm-workspace.yaml`): `apps/api`, `apps/worker`, `apps/widget`, `packages/shared-types`, `packages/core-utils`, `packages/llm`, `packages/meta`, `packages/handoff`, `packages/test-infra` (khung rỗng, T01 viết nội dung), `db`, `eval`, `tests`, `ops`. Node >= 20 (`.nvmrc`, `engines`). `tsconfig.base.json` (strict, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` bật; target ES2022; module NodeNext hoặc theo yêu cầu NestJS, nêu rõ lý do nếu khác), mỗi package có `tsconfig.json` kế thừa.
2. **Lint/format:** ESLint (typescript-eslint, cấm `any` ngầm, cấm `console`), Prettier, `lint-staged` + husky (pre-commit chạy lint+typecheck file đổi). Script gốc: `build`, `test`, `lint`, `typecheck`, `db:migrate`, `seed`.
3. **packages/shared-types:** chuyển toàn bộ mã ở mục 6 của ngữ cảnh chung thành file `.ts` (db, errors, domain, llm, retrieval, orchestrator, handoff, meta). Với mỗi kiểu dữ liệu đi qua ranh giới ngoài, thêm **zod schema** tương ứng và xuất kiểu suy ra: tối thiểu `LeadRequestSchema`, `ChatMessageRequestSchema`, `LlmOutputSchema` (theo JSON Schema trong tài liệu `design_doc\04_Prompt_giao_viec_cho_AI_lap_trinh.md`  Phụ lục B), `ProfileUpdatesSchema`, `ErrorResponseSchema`, `SseEventSchemas` (meta, status, delta, final). Xuất `index.ts`. Thêm test đơn vị cho zod schema (hợp lệ/không hợp lệ).
4. **Hằng số + cấu hình:** `packages/shared-types/src/constants.ts` (các hằng số mục 7 và 5 câu mẫu cố định mục 7 — đặt câu mẫu ở đây thay vì `apps/api`, và ghi chú trong báo cáo để cập nhật tham chiếu). `apps/api/src/config/env.ts` và `apps/worker/src/config/env.ts`: đọc env bằng zod, lỗi rõ ràng khi thiếu biến, có hàm `loadConfig()` thuần để test.
5. **Khung ứng dụng:**
   - `apps/api`: NestJS + Fastify, `main.ts`, `AppModule`, module rỗng cho widget/leads/chat/orchestrator/retrieval/llm/handoff/meta/profile/health; `HealthModule` với `GET /healthz` (luôn 200) và `GET /readyz` (kiểm DB + Redis, 503 nếu lỗi). Bộ lọc lỗi toàn cục: `AppError` -> `{error:{code,message,trace_id}}`; lỗi lạ -> 500 `INTERNAL` không lộ chi tiết. Middleware gán `trace_id` (UUID, nhận từ header `x-trace-id` nếu hợp lệ). Logger pino, định dạng JSON.
   - `apps/worker`: NestJS standalone, `main.ts`, thư mục `runner/` và `jobs/` rỗng, health endpoint nhỏ (cổng riêng) hoặc log nhịp tim.
   - `apps/widget`: Vite + Preact khung rỗng, build ra `dist/chat.js`.
6. **Hạ tầng dev (dùng Postgres/Redis có sẵn trên máy, đọc mục 3b ngữ cảnh chung):**
   - Chạy hằng ngày bằng `pnpm dev` (chạy song song api, worker, widget dev server bằng `concurrently` hoặc `turbo`), cổng api mặc định `127.0.0.1:3000`; mỗi app đọc `PORT`/`HOST` từ biến môi trường.
   - **`pnpm infra:check`** (script `ops/scripts/infra-check.ts`): đọc `.env.local`; kiểm tra kết nối Postgres (`LOCAL_PG_SUPERUSER_URL`) và Redis (`REDIS_URL`, `TEST_REDIS_URL`, `E2E_REDIS_URL`), phiên bản (PG >= 16, Redis >= 7), `pg_available_extensions` có `vector`, `unaccent`, `pg_trgm`, `pgcrypto`, ba URL Redis dùng ba chỉ số khác nhau; mã thoát 0/1; từng mục in OK/THIẾU kèm cách khắc phục (ví dụ gói cài pgvector theo hệ điều hành); không in mật khẩu.
   - `.env.example` đầy đủ biến mục 7 và mục 3b (chỉ placeholder; ví dụ `postgres://USER:PASSWORD@127.0.0.1:5432/chatbox_dev`); `.env.local` nằm trong `.gitignore`; cấu hình tải `.env.local` bằng `dotenv` (không ghi đè biến đã có trong môi trường).
7. **Cổng chất lượng:** GitHub Actions (hoặc tương đương) `ci.yml`: install (cache), lint, typecheck, test, build. Đừng thêm quét bảo mật (T15 làm).
8. **Tài liệu:** `README.md` (cách chạy 5 lệnh), `docs/ARCHITECTURE.md` (1 trang: sơ đồ + quy tắc phụ thuộc giữa package), `CONTRIBUTING.md` (nhánh, commit, PR, DoD).

## 3. Quy tắc phụ thuộc giữa package (hãy ép bằng ESLint `no-restricted-imports` hoặc dependency-cruiser)
- `shared-types` không phụ thuộc package nào khác.
- `core-utils` chỉ phụ thuộc `shared-types`.
- `test-infra` chỉ được dùng trong mã test (`devDependencies`), không import vào mã chạy thật.
- `llm`, `meta`, `handoff` chỉ phụ thuộc `shared-types` và `core-utils`, **không phụ thuộc lẫn nhau**. Chỗ cần ghép nhiều package (ví dụ webhook dùng cả `meta` và `handoff`) nằm ở lớp bọc trong `apps/*`.
- `apps/*` được phụ thuộc `shared-types`, `core-utils`, `llm`, `meta`, `handoff`; **không** import lẫn nhau (api không import worker và ngược lại).
- Module trong `apps/api/src/modules/*` chỉ giao tiếp qua **interface trong shared-types** (ví dụ chat dùng `Orchestrator`, không import lớp cụ thể).

## 4. Tiêu chí hoàn thành (DoD)
- [ ] `pnpm install && pnpm build && pnpm lint && pnpm typecheck && pnpm test` chạy sạch trên máy mới.
- [ ] `pnpm infra:check` chạy được và báo đúng (thử với thiếu extension/sai mật khẩu giả -> mã thoát 1, không lộ mật khẩu); API khởi động với `.env.local` và `/readyz` trả 200 khi kết nối được Postgres/Redis local, 503 khi Redis không kết nối được (dùng URL Redis sai, **không tắt Redis của máy chủ**).
- [ ] Mọi kiểu ở mục 6 ngữ cảnh chung tồn tại, import được từ `@app/shared-types` (tên package ghi rõ trong README).
- [ ] Vi phạm quy tắc phụ thuộc làm lint **thất bại** (có test minh họa hoặc ví dụ trong README).
- [ ] Cấu hình thiếu biến bắt buộc -> tiến trình thoát với thông báo rõ, không in giá trị bí mật.
- [ ] Không có bí mật trong repo; `.env.example` không chứa giá trị thật.

## 5. Test bắt buộc
Zod schema (lead hợp lệ/thiếu consent/thiếu cả SĐT lẫn email; LlmOutput hợp lệ/thừa trường/`answer` quá 1.200 ký tự; SSE event); `loadConfig` (đủ/thiếu biến); bộ lọc lỗi (AppError, lỗi lạ, trace_id); `/readyz` (mock DB/Redis).

## 6. Không làm
Không viết logic nghiệp vụ (leads, chat, AI, Meta). Không viết migration (T01). Không cài đặt hàm tiện ích core-utils (T02) - chỉ tạo package rỗng có `index.ts`.

## 7. Cạm bẫy thường gặp
- Quên xuất kiểu từ `index.ts` khiến agent khác phải import đường dẫn sâu.
- `pg` trả `numeric` dạng chuỗi: ghi chú trong `shared-types` (comment) để agent repository nhớ chuyển.
- ESM/CJS lẫn lộn với NestJS: chốt một cách và ghi trong `ARCHITECTURE.md`.
- Tạo file Docker hoặc thêm Testcontainers "cho tiện": **cấm** (mục 3b). Dừng/khởi động lại/cấu hình Postgres hay Redis của máy chủ: **cấm** (chỉ đọc và kết nối).

## 8. Báo cáo & dừng hỏi
Theo mẫu mục 10 và 11 của ngữ cảnh chung. Thêm trong báo cáo: danh sách chính xác tên package và đường dẫn import mà các agent khác sẽ dùng.
