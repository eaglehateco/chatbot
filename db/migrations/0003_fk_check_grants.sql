-- Up Migration
-- =====================================================================
-- 0003_fk_check_grants.sql - Cho phép kiểm tra khóa ngoại trỏ tới chat_messages
-- PostgreSQL kiểm tra khóa ngoại bằng câu
--   SELECT 1 FROM chat_messages x WHERE id = $1 FOR KEY SHARE OF x
-- chạy dưới quyền CHỦ SỞ HỮU của bảng được tham chiếu (app_admin). Vì 0002 đã thu hồi mọi quyền
-- của app_admin trên chat_messages nên mọi handoff_tickets có message_id đều bị từ chối.
-- Chỉ cấp quyền trên cột id (UPDATE là điều kiện của FOR KEY SHARE): app_admin vẫn KHÔNG đọc
-- và KHÔNG sửa được nội dung chat.
-- =====================================================================
GRANT SELECT (id), UPDATE (id) ON chat_messages TO app_admin;

-- Down Migration
REVOKE SELECT (id), UPDATE (id) ON chat_messages FROM app_admin;
