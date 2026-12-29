-- Up Migration
-- =====================================================================
-- 0006_zalo_bot_channel.sql - Thêm kênh Zalo Bot để báo ticket cho nhân viên
-- Đây là Zalo BOT (bot.zaloplatforms.com), không phải Zalo OA đã bị xóa ở 0005.
-- Chỉ thêm mới, không sửa hay xóa dữ liệu có sẵn.
-- Bật/tắt từng kênh nằm trong sites.handoff_config.channels, không cần thêm cột.
-- =====================================================================

-- 1. Nhân viên: mã cuộc trò chuyện riêng với bot, có được khi nhân viên nhắn DANGKY <mã>
ALTER TABLE staff_members ADD COLUMN zalo_chat_id text;
ALTER TABLE staff_members ADD CONSTRAINT staff_members_zalo_chat_id_key UNIQUE (zalo_chat_id);
COMMENT ON COLUMN staff_members.zalo_chat_id IS 'chat.id của cuộc trò chuyện riêng giữa nhân viên và Zalo Bot. NULL khi chưa liên kết.';

-- 2. Nhật ký gửi: thêm kênh zalo_bot
ALTER TABLE notification_deliveries DROP CONSTRAINT notification_deliveries_channel_check;
ALTER TABLE notification_deliveries ADD CONSTRAINT notification_deliveries_channel_check
  CHECK (channel IN ('messenger','zalo_bot','email','telegram'));
COMMENT ON TABLE notification_deliveries IS 'Nhật ký từng lần gửi thông báo cho nhân viên, theo từng kênh (Messenger, Zalo Bot, email, Telegram). staff_id NULL khi Messenger chạy ở chế độ webhook (gửi một lần cho hệ thống trung gian).';

-- 3. Sự kiện webhook từ Zalo Bot (chống xử lý lặp). Không lưu nội dung tin nhắn.
CREATE TABLE zalo_webhook_events (
  event_id text PRIMARY KEY,
  event_name text,
  staff_id uuid REFERENCES staff_members(id),
  payload jsonb NOT NULL,
  processed boolean NOT NULL DEFAULT false,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_zevents_time ON zalo_webhook_events (received_at);
COMMENT ON TABLE zalo_webhook_events IS 'Sự kiện webhook nhận từ Zalo Bot, dùng để chống xử lý lặp theo message_id. payload chỉ ghi loại lệnh, không ghi nội dung tin.';

-- 4. Quyền tối thiểu (giống meta_webhook_events)
REVOKE ALL ON TABLE zalo_webhook_events FROM PUBLIC, app_chat, app_report;
GRANT SELECT, INSERT, UPDATE, DELETE ON zalo_webhook_events TO app_worker;

-- Down Migration
-- Báo lỗi và hoàn tác nếu đã có thông báo gửi qua zalo_bot: xóa nhật ký phải được duyệt riêng.
DROP TABLE zalo_webhook_events;
ALTER TABLE notification_deliveries DROP CONSTRAINT notification_deliveries_channel_check;
ALTER TABLE notification_deliveries ADD CONSTRAINT notification_deliveries_channel_check
  CHECK (channel IN ('messenger','email','telegram'));
ALTER TABLE staff_members DROP COLUMN zalo_chat_id;
