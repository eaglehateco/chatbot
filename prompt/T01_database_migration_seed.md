# T01 - Database: migration, role, dữ liệu mẫu

**Vai trò:** Kỹ sư dữ liệu/backend.
**Phụ thuộc:** T00.
**Sở hữu:** `db/migrations/`, `db/seed/`, `db/tests/`, `packages/test-infra/`, script `db:migrate`, `seed`, `infra:bootstrap`, `infra:clean-test`, thư mục `ops/postgres/` (hướng dẫn cài extension, cấu hình mẫu).
**Đọc thêm:** `schema.sql` và tài liệu `design_doc\02_design_db.md`  Thiết kế Database (mục 4, 5, 6, 7).

## 1. Mục tiêu
Cơ sở dữ liệu tạo mới bằng một lệnh, đúng thiết kế, có role phân quyền tối thiểu, và có bộ dữ liệu mẫu đủ để các agent khác (retrieval, orchestrator, e2e) chạy thử mà không cần dữ liệu thật.

## 2a. Hạ tầng trên Postgres/Redis có sẵn trên máy (làm TRƯỚC mục 2; đọc mục 3b ngữ cảnh chung)
1. **`pnpm infra:bootstrap`** (`db/scripts/bootstrap.ts`, dùng `LOCAL_PG_SUPERUSER_URL`): idempotent; (a) tạo DB `chatbox_dev` và `chatbox_test_template` nếu chưa có; (b) `CREATE EXTENSION IF NOT EXISTS` cho từng extension `vector`, `unaccent`, `pg_trgm`, `pgcrypto` (mỗi extension một câu lệnh) trong từng DB (thiếu extension ở mức hệ điều hành -> dừng, in hướng dẫn cài, không tự cài); (c) tạo 4 role với mật khẩu lấy từ biến môi trường (`APP_CHAT_PASSWORD`, `APP_WORKER_PASSWORD`, `APP_ADMIN_PASSWORD`, `APP_REPORT_PASSWORD`; thiếu -> dừng; **không in/log mật khẩu**), kèm `COMMENT ON ROLE ... IS 'chatbox'`; nếu role trùng tên đã tồn tại mà không có comment đó -> **dừng, không sửa**, báo teamlead; (d) gán `OWNER`/quyền kết nối cho DB. Role/extension phải khớp với `0002_roles_grants.sql` (migration không tạo lại role đã có: dùng `DO $$ ... IF NOT EXISTS`).
2. **`packages/test-infra`** (`@app/test-infra`): `globalSetup` (migrate một lần vào `chatbox_test_template`), `createTestDb()` (tạo `chatbox_test_<pid>_<rand>` từ template, trả `{ url, adminUrl, pool, drop() }`; đóng mọi kết nối tới template trước khi nhân bản và thử lại có giới hạn, vì Postgres từ chối nhân bản khi template còn kết nối), `createE2eDb()` (tạo lại `chatbox_e2e` cho T16), `createTestRedis()` (kết nối `TEST_REDIS_URL`, tiền tố `chatbox:test:<rand>:`; `cleanup()` chỉ xóa khóa theo tiền tố), `createTcpProxy({host, port})` (proxy TCP nhỏ viết bằng `node:net`, có `url`, `down()`, `up()`, `close()`; dùng để mô phỏng Redis/Postgres mất kết nối mà không tắt dịch vụ của máy), `seedFixture(db)`. **Bảo vệ:** từ chối tên DB không bắt đầu `chatbox_`; từ chối nếu `TEST_REDIS_URL`/`E2E_REDIS_URL` trùng chỉ số `REDIS_URL`; thiếu biến -> lỗi rõ ràng.
3. **`pnpm infra:clean-test`**: xóa mọi DB `chatbox_test_*` mồ côi (trừ `chatbox_test_template`) và khóa Redis `chatbox:test:*` ở chỉ số test.
4. Test cho hạ tầng: bootstrap chạy hai lần không lỗi; role trùng tên không có comment -> bị từ chối; `createTestDb` với tên sai tiền tố (mô phỏng) -> ném lỗi; hai `createTestDb` song song độc lập nhau; `cleanup` không động tới khóa Redis ngoài tiền tố.
5. `ops/postgres/README.md`: cách cài pgvector trên Ubuntu/Debian, macOS (Homebrew), Windows/WSL; cách cấp quyền superuser tối thiểu cho tài khoản dùng bootstrap; kiểm tra `listen_addresses`/`pg_hba.conf` chỉ localhost.

## 2. Việc cần làm
1. **Migration gốc.** Đưa `schema.sql` vào `db/migrations/0001_init.sql` bằng `node-pg-migrate` (định dạng SQL). Giữ nội dung; chỉ bỏ cặp `BEGIN/COMMIT` nếu công cụ tự bọc transaction. Thêm `down` hợp lý (drop theo thứ tự ngược) chỉ dùng cho môi trường dev/test. Script: `pnpm db:migrate`, `pnpm db:migrate:down`.
2. **Migration role & phân quyền** `0002_roles_grants.sql`: tạo `app_chat`, `app_worker`, `app_admin`, `app_report` (mật khẩu lấy từ biến môi trường qua tham số khi chạy, **không** hard-code; nếu role đã tồn tại thì bỏ qua), và GRANT theo bảng phân quyền tài liệu `design_doc\02_design_db.md`  mục 7.3:
   - `app_chat`: SELECT nhóm B + `knowledge_chunks` + `sites` + `ai_prompts` + `staff_members` + `staff_shifts`; SELECT/INSERT/UPDATE `customers`, `chat_sessions`, `handoff_tickets`; SELECT/INSERT `chat_messages`, `outbox_events`; INSERT `audit_logs`. **Không** quyền gì trên `meta_page_credentials`; không SELECT `audit_logs`.
   - `app_worker`: SELECT/INSERT/UPDATE `outbox_events`, `knowledge_chunks`, `notification_deliveries`, `meta_webhook_events`, `meta_page_credentials`, `handoff_tickets`, `staff_members`; SELECT `sites`, `staff_shifts`, `customers`, `chat_*`, nhóm B; UPDATE cột `ends_at` của `staff_shifts` (lệnh `NGHI`); UPDATE cột `lead_status` của `customers` (lệnh `XONG`); INSERT `audit_logs`; DELETE theo bảng dọn dẹp (outbox done, meta_webhook_events cũ).
     Role này cũng được module `meta` của API dùng để xử lý webhook Facebook (xem T10), nên phải đủ quyền cho mọi lệnh nhân viên.
   - `app_admin`: ghi nhóm B, `sites`, `ai_prompts`, `staff_*`; không đọc `chat_messages`.
   - `app_report`: chỉ SELECT 3 view `v_lead_overview`, `v_unanswered_questions`, `v_units_available`.
   - `REVOKE ALL` trên schema public khỏi PUBLIC.
3. **Seed dữ liệu mẫu** `db/seed/` (script TypeScript `pnpm seed`, idempotent: chạy lại không nhân đôi):
   - 1 `ai_prompts` (name `sale_default`, version 1, `is_active`) với nội dung lấy từ tài liệu `design_doc\04_Prompt_giao_viec_cho_AI_lap_trinh.md`  Phụ lục A (đặt vào file `db/seed/prompts/sale_default.v1.txt`) và `output_schema` từ Phụ lục B.
   - 1 `sites` (`site_key` = `sk_test_local`, `allowed_origins` gồm `http://localhost:5173`, `http://localhost:3000`, `llm_config` mẫu **không có tên model thật**: `{"primary":{"provider":"gemini","model":"__SET_ME__"},"fallback":null,"temperature":0.2,"max_output_tokens":700}`, `handoff_config` `{"escalate_after_min":5,"escalate_after_min_off_hours":15}`).
   - 1 dự án giả "Sunrise Riverside" (thông tin đầy đủ, `legal_status` ghi nguyên văn mẫu), 3 tòa, **40 căn** (đa dạng: studio/1PN/2PN/3PN, giá từ 1,6 đến 7 tỷ, hướng, view, 6 căn `sold`, 4 căn `reserved`, 2 căn `price = NULL`), **15 tiện ích** (nội khu và xung quanh), **5 chính sách** (payment, discount, loan, booking; 1 chính sách đã hết hạn `valid_to` quá khứ), **20 FAQ**.
   - 3 `staff_members` (1 role `lead`), 3 `staff_shifts` phủ thời điểm hiện tại (dùng thời gian tương đối `now()` khi seed), `messenger_psid` giả (và 1 nhân viên chưa liên kết kèm `link_code_hash` còn hạn để test `DANGKY`).
   - Dữ liệu seed là văn bản tiếng Việt có dấu, tự nhiên, **không** dùng tên thật hay số liệu thật. Ghi rõ trong comment đây là dữ liệu giả.
4. **Test schema** (`db/tests/`, Vitest + `@app/test-infra` trên Postgres local):
   - Migration chạy sạch từ DB trống; chạy lại không lỗi (idempotent theo cơ chế công cụ).
   - Hàm `immutable_unaccent('Đông Nam')` = `Dong Nam`.
   - Trigger: UPDATE giá một căn sinh đúng 1 `outbox_events` `chunk.rebuild` có `payload.project_id`; DELETE cũng sinh; UPDATE `projects` thì `project_id` = `id`.
   - Ràng buộc: `units.status` sai bị từ chối; `customers` thiếu cả `phone_hash` và `email_hash` (và chưa ẩn danh) bị từ chối; `staff_shifts.ends_at <= starts_at` bị từ chối; trùng `(site_id, phone_hash)` bị từ chối.
   - `search_units`: lọc đúng theo giá/phòng ngủ/hướng không dấu; **không** trả căn `sold/reserved`; trả tối đa 10 dù `p_limit` = 100.
   - `hybrid_search`: chèn chunk có vector giả 768 chiều; câu hỏi "có hồ bơi không" (không dấu cũng được) tìm thấy chunk có từ "hồ bơi"; chỉ trả chunk `is_active` của đúng `project_ids`.
   - Phân quyền: kết nối bằng `app_chat` đọc `meta_page_credentials` -> bị từ chối; `app_worker` ghi được `meta_webhook_events`, cập nhật được `messenger_window_expires_at` và `staff_shifts.ends_at`; `app_report` đọc bảng `customers` -> bị từ chối nhưng đọc `v_lead_overview` được và view không có cột SĐT/email.
5. **Hiệu năng cơ bản:** script `db/tests/explain.ts` sinh 50.000 chunk giả + 5.000 căn vào DB thử, chạy `EXPLAIN (ANALYZE, BUFFERS)` cho `hybrid_search` và `search_units`, ghi kết quả vào `docs/reports/T01-explain.md`. Mục tiêu mỗi truy vấn < 100 ms (nếu không đạt, nêu nguyên nhân và đề xuất, đừng tự đổi schema).
6. **Cấu hình mẫu Postgres** `ops/postgres/postgresql.conf.sample` theo tài liệu `design_doc\02_design_db.md`  mục 8.3 (kèm chú thích) (chỉ là gợi ý để chủ dự án tự áp dụng; script không được sửa cấu hình Postgres của máy).

## 3. Tiêu chí hoàn thành (DoD)
- [ ] `pnpm infra:check && pnpm infra:bootstrap && pnpm db:migrate && pnpm seed` chạy sạch trên Postgres local; chạy lại `infra:bootstrap` và `seed` lần 2 không lỗi/không tạo trùng; `pnpm infra:clean-test` chỉ xóa DB `chatbox_test_*`.
- [ ] Toàn bộ test schema ở mục 2.4 qua.
- [ ] Không có mật khẩu/bí mật trong migration hoặc seed.
- [ ] Báo cáo EXPLAIN đính kèm.
- [ ] Mô tả cách dựng lại DB từ đầu trong `db/README.md`.

## 4. Không làm
Không sửa cấu trúc bảng/hàm của `schema.sql` (nếu thấy lỗi, báo cáo đề xuất). Không viết repository/mã ứng dụng. Không import Excel (T03).

## 5. Cạm bẫy thường gặp
- Quên `CREATE EXTENSION` trước khi tạo bảng dùng `vector`.
- `GRANT` quên `USAGE` trên sequence (`outbox_events`, `audit_logs` dùng bigserial) -> INSERT lỗi với role ứng dụng. Hãy test INSERT bằng chính role đó.
- Seed dùng `now()` cố định thay vì tương đối -> ca trực hết hạn khi chạy lại.
- Vector giả toàn số 0 làm cosine NaN: dùng vector có giá trị khác 0.
- `pg` trả `numeric`/`bigint` dạng chuỗi.

## 6. Báo cáo & dừng hỏi
Theo mẫu chung. Thêm: bảng "role x bảng x quyền" thực tế đã cấp (dán kết quả truy vấn `information_schema.role_table_grants`).
