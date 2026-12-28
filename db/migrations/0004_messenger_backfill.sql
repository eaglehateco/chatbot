-- Up Migration
-- =====================================================================
-- 0004_messenger_backfill.sql - Bổ sung phần Messenger cho database tạo từ bản 0001 cũ (Zalo OA)
-- Một số database đã chạy 0001/0002 trước khi dự án chuyển từ Zalo OA sang Messenger nên thiếu các
-- đối tượng dưới đây. Trên database tạo từ 0001 hiện tại, migration này không thay đổi gì.
-- KHÔNG xóa bảng/cột Zalo cũ: việc xóa dữ liệu cần được duyệt riêng.
-- Định nghĩa phải giữ giống 0001_init.sql và quyền giống 0002_roles_grants.sql.
-- =====================================================================

-- 1. Nhân viên: liên kết Messenger và cửa sổ 24 giờ
ALTER TABLE staff_members
  ADD COLUMN IF NOT EXISTS messenger_psid text,
  ADD COLUMN IF NOT EXISTS link_code_hash bytea,
  ADD COLUMN IF NOT EXISTS link_code_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_messenger_interaction_at timestamptz,
  ADD COLUMN IF NOT EXISTS messenger_window_expires_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'staff_members'::regclass AND conname = 'staff_members_messenger_psid_key'
  ) THEN
    ALTER TABLE staff_members
      ADD CONSTRAINT staff_members_messenger_psid_key UNIQUE (messenger_psid);
  END IF;
END $$;

COMMENT ON TABLE staff_members IS 'Nhân viên trực. Nhận thông báo qua Facebook Messenger của Page. Lưu cả hạn của "cửa sổ 24 giờ" để hệ thống biết còn gửi được tin cho nhân viên hay không. Nhân viên liên kết tài khoản Messenger bằng mã dùng một lần (lệnh DANGKY).';

-- 2. Kênh thông báo: thay 'zalo_oa' bằng 'messenger'.
--    Cố ý báo lỗi (và hoàn tác cả migration) nếu còn dòng dùng kênh 'zalo_oa'.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'notification_deliveries'::regclass
      AND conname = 'notification_deliveries_channel_check'
      AND pg_get_constraintdef(oid) LIKE '%messenger%'
  ) THEN
    ALTER TABLE notification_deliveries
      DROP CONSTRAINT IF EXISTS notification_deliveries_channel_check;
    ALTER TABLE notification_deliveries
      ADD CONSTRAINT notification_deliveries_channel_check
      CHECK (channel IN ('messenger','email','telegram'));
  END IF;
END $$;

COMMENT ON TABLE notification_deliveries IS 'Nhật ký từng lần gửi thông báo cho nhân viên, theo từng kênh (Messenger, email, Telegram).';

-- 3. Thông tin Page và sự kiện webhook
CREATE TABLE IF NOT EXISTS meta_page_credentials (
  page_id text PRIMARY KEY,
  app_id text NOT NULL,
  page_access_token_enc bytea NOT NULL,
  token_kind text NOT NULL DEFAULT 'page' CHECK (token_kind IN ('page','system_user')),
  token_expires_at timestamptz,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','invalid')),
  last_validated_at timestamptz,
  key_version smallint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE meta_page_credentials IS 'Page access token của Facebook Page dùng để gửi tin. Token mã hóa. Không dùng refresh token xoay vòng; thay vào đó có job kiểm tra token còn hợp lệ định kỳ và cảnh báo khi Meta trả lỗi token (mã 190).';

-- Chỉ tạo khi chưa có: trên database mới, 0002 đã thu hồi quyền TRIGGER của app_admin trên bảng này
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'meta_page_credentials'::regclass
      AND tgname = 'trg_meta_page_credentials_updated'
  ) THEN
    CREATE TRIGGER trg_meta_page_credentials_updated BEFORE UPDATE ON meta_page_credentials
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS meta_webhook_events (
  event_id text PRIMARY KEY,
  event_name text,
  staff_id uuid REFERENCES staff_members(id),
  payload jsonb NOT NULL,
  processed boolean NOT NULL DEFAULT false,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mevents_time ON meta_webhook_events (received_at);
COMMENT ON TABLE meta_webhook_events IS 'Sự kiện webhook nhận từ Meta. Dùng để chống xử lý lặp (replay) và truy vết. Chữ ký của Meta không có dấu thời gian nên chống phát lại dựa vào cột event_id.';

COMMENT ON TABLE handoff_tickets IS 'Ticket chuyển CSKH khi AI không trả lời được hoặc khách muốn gặp người. Là trung tâm của luồng thông báo qua Messenger.';
COMMENT ON TABLE outbox_events IS 'Hàng đợi sự kiện theo mẫu Outbox: ghi cùng transaction với dữ liệu nghiệp vụ, worker lấy ra xử lý bằng FOR UPDATE SKIP LOCKED. Dùng cho dựng lại chunk, embedding, gửi Messenger, leo thang.';

-- 4. Quyền tối thiểu (giống 0002)
REVOKE ALL ON TABLE meta_page_credentials, meta_webhook_events FROM PUBLIC, app_chat, app_report;
REVOKE ALL ON TABLE meta_page_credentials FROM app_admin;
GRANT SELECT, INSERT, UPDATE ON meta_page_credentials, meta_webhook_events TO app_worker;
GRANT DELETE ON meta_webhook_events TO app_worker;

-- Down Migration
-- Cố ý không làm gì: các đối tượng này thuộc 0001/0002, xóa ở đây sẽ làm hỏng database tạo từ 0001
-- hiện tại (và mất token/sự kiện đã lưu).
SELECT 1;
