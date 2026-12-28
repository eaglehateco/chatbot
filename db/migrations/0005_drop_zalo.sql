-- Up Migration
-- =====================================================================
-- 0005_drop_zalo.sql - Xóa phần Zalo OA còn sót trong database tạo từ bản 0001 cũ
-- KHÔNG HOÀN TÁC ĐƯỢC: mã Zalo của nhân viên (staff_members.zalo_user_id) sẽ mất hẳn.
-- Trên database tạo từ 0001 hiện tại, migration này không thay đổi gì.
-- Cố ý không dùng CASCADE: nếu còn đối tượng khác phụ thuộc thì báo lỗi và hoàn tác toàn bộ.
-- =====================================================================

-- 1. Dừng lại nếu hai bảng Zalo có dữ liệu (lúc viết migration cả hai đều trống)
DO $$
DECLARE
  tbl text;
  has_rows boolean;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['zalo_events', 'zalo_oa_credentials'] LOOP
    IF to_regclass(tbl) IS NOT NULL THEN
      EXECUTE format('LOCK TABLE %I IN ACCESS EXCLUSIVE MODE', tbl);
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I)', tbl) INTO has_rows;
      IF has_rows THEN
        RAISE EXCEPTION 'Bảng % còn dữ liệu, dừng xóa. Hãy sao lưu và kiểm tra trước.', tbl;
      END IF;
    END IF;
  END LOOP;
END $$;

-- 2. Xóa bảng và cột
DROP TABLE IF EXISTS zalo_events;
DROP TABLE IF EXISTS zalo_oa_credentials;

ALTER TABLE staff_members
  DROP COLUMN IF EXISTS zalo_user_id,
  DROP COLUMN IF EXISTS last_zalo_interaction_at,
  DROP COLUMN IF EXISTS zalo_window_expires_at;

-- Down Migration
-- Cố ý không làm gì: dữ liệu đã xóa không khôi phục được và mã hiện tại không dùng phần Zalo.
SELECT 1;
