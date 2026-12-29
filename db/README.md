# Cơ sở dữ liệu (`db/`)

Thư mục này chứa migration SQL thuần (`node-pg-migrate`), script khởi tạo hạ tầng cục bộ, dữ liệu mẫu (`seed`) và bộ kiểm thử schema/hiệu năng.

## 1. Dựng CSDL từ đầu (PostgreSQL cục bộ, không dùng Docker)

Đảm bảo `.env.local` (gitignored, sao chép từ `.env.example`) đã khai báo:

- `LOCAL_PG_SUPERUSER_URL`
- `APP_CHAT_PASSWORD`, `APP_WORKER_PASSWORD`, `APP_ADMIN_PASSWORD`, `APP_REPORT_PASSWORD`
- `DATABASE_URL`, `DATABASE_URL_WORKER`, `DATABASE_URL_ADMIN`, `DATABASE_URL_REPORT` (trỏ vào DB `chatbox_dev` với mật khẩu khớp 4 biến `APP_*_PASSWORD`)
- `REDIS_URL` (`/0`), `TEST_REDIS_URL` (`/15`), `E2E_REDIS_URL` (`/14`)

Chạy tuần tự 4 lệnh:

```bash
# 1. Kiểm tra PostgreSQL (>=16), 4 extension (vector >=0.7, unaccent, pg_trgm, pgcrypto) và Redis
pnpm infra:check

# 2. Tạo 4 role app_* (kèm COMMENT 'chatbox'), DB chatbox_dev + chatbox_test_template và cài extension (idempotent)
pnpm infra:bootstrap

# 3. Chạy toàn bộ SQL migration bằng role app_admin (DATABASE_URL_ADMIN)
pnpm db:migrate

# 4. Nạp dữ liệu mẫu giả "Sunrise Riverside" (idempotent, chạy lại không nhân đôi)
pnpm seed
```

## 2. Các lệnh hữu ích khác

```bash
# Quay lui 1 migration (CHỈ dùng cho môi trường dev/test)
pnpm db:migrate:down

# Dọn sạch DB test mồ côi (chatbox_test_*) và khóa Redis test (chatbox:test:*)
pnpm infra:clean-test

# Chạy toàn bộ test schema, phân quyền và hạ tầng test-infra
pnpm test

# Chạy benchmark EXPLAIN (ANALYZE, BUFFERS) trên 50.000 chunk + 5.000 căn
pnpm --filter @app/db explain
```

## 3. Phân quyền 4 role (`0002_roles_grants.sql`, `0003_fk_check_grants.sql`)

- `app_chat` (API chat): đọc dữ liệu dự án + `knowledge_chunks`, ghi `customers`/`chat_*`/`handoff_tickets`/`outbox_events`, `INSERT` `audit_logs`. **Không** có quyền trên `meta_page_credentials` và không `SELECT` `audit_logs`.
- `app_worker` (Worker + API `meta` webhook): đọc/ghi `outbox_events`, `knowledge_chunks`, `notification_deliveries`, `meta_*`, `handoff_tickets`, `staff_members`; `UPDATE (ends_at)` trên `staff_shifts`; `UPDATE (lead_status)` trên `customers`; `UPDATE (summary, summary_updated_at)` trên `chat_sessions`; `DELETE` bảng dọn dẹp (`outbox_events`, `meta_webhook_events`, `zalo_webhook_events`).
- `app_admin` (Import / Migrate / Seed): quản lý nhóm B, `sites`, `ai_prompts`, `staff_*`. **Không** đọc nội dung `chat_messages` (chỉ có quyền trên cột `id` để Postgres kiểm tra khóa ngoại) và không đọc `meta_page_credentials`.
- `app_report` (BI / Báo cáo): chỉ `SELECT` 3 view `v_lead_overview`, `v_unanswered_questions`, `v_units_available` (không đọc trực tiếp bảng chứa PII).
