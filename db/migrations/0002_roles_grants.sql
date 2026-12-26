-- Up Migration
-- =====================================================================
-- 0002_roles_grants.sql - Phân quyền tối thiểu theo mục 7.3 (02_design_db.md)
-- Lưu ý:
--   - `pnpm infra:bootstrap` tạo 4 role (app_chat, app_worker, app_admin, app_report)
--     với mật khẩu từ biến môi trường và COMMENT ON ROLE ... IS 'chatbox'.
--   - Khối DO $$ chỉ đảm bảo không lỗi nếu migration chạy trên DB chưa có role (KHÔNG hard-code mật khẩu).
-- =====================================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_chat') THEN
    CREATE ROLE app_chat NOLOGIN;
    COMMENT ON ROLE app_chat IS 'chatbox';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_worker') THEN
    CREATE ROLE app_worker NOLOGIN;
    COMMENT ON ROLE app_worker IS 'chatbox';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_admin') THEN
    CREATE ROLE app_admin NOLOGIN;
    COMMENT ON ROLE app_admin IS 'chatbox';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_report') THEN
    CREATE ROLE app_report NOLOGIN;
    COMMENT ON ROLE app_report IS 'chatbox';
  END IF;
END $$;

-- Thu hồi toàn bộ quyền mặc định của PUBLIC trên schema public và các đối tượng
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;

-- Quyền sử dụng schema public
GRANT USAGE ON SCHEMA public TO app_chat, app_worker, app_report;
GRANT USAGE, CREATE ON SCHEMA public TO app_admin;

-- =====================================================================
-- 1. app_chat (Dịch vụ API chat)
-- =====================================================================
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM app_chat;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM app_chat;

GRANT SELECT ON
  projects,
  buildings,
  units,
  amenities,
  sales_policies,
  faqs,
  project_documents,
  knowledge_chunks,
  sites,
  ai_prompts,
  staff_members,
  staff_shifts,
  v_units_available
TO app_chat;

GRANT SELECT, INSERT, UPDATE ON
  customers,
  chat_sessions,
  handoff_tickets
TO app_chat;

GRANT SELECT, INSERT ON
  chat_messages,
  outbox_events
TO app_chat;

GRANT INSERT ON audit_logs TO app_chat;

GRANT USAGE, SELECT ON SEQUENCE
  outbox_events_id_seq,
  audit_logs_id_seq,
  handoff_tickets_ticket_no_seq
TO app_chat;

GRANT EXECUTE ON FUNCTION
  immutable_unaccent(text),
  set_updated_at(),
  search_units(uuid[], numeric, numeric, smallint, numeric, numeric, text, uuid, int),
  hybrid_search(uuid[], vector(768), text, int)
TO app_chat;

-- Đảm bảo tuyệt đối không có quyền trên meta_page_credentials và không SELECT audit_logs
REVOKE ALL ON TABLE meta_page_credentials, meta_webhook_events, notification_deliveries FROM app_chat;
REVOKE SELECT, UPDATE, DELETE ON TABLE audit_logs FROM app_chat;

-- =====================================================================
-- 2. app_worker (Worker nền + module meta xử lý webhook Facebook của API)
-- =====================================================================
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM app_worker;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM app_worker;

GRANT SELECT, INSERT, UPDATE ON
  outbox_events,
  knowledge_chunks,
  notification_deliveries,
  meta_webhook_events,
  meta_page_credentials,
  handoff_tickets,
  staff_members
TO app_worker;

GRANT SELECT ON
  sites,
  ai_prompts,
  staff_shifts,
  customers,
  chat_sessions,
  chat_messages,
  projects,
  buildings,
  units,
  amenities,
  sales_policies,
  faqs,
  project_documents,
  v_units_available,
  v_unanswered_questions,
  v_lead_overview
TO app_worker;

-- Cập nhật giới hạn theo cột cho các lệnh nhân viên (NGHI / XONG) và tóm tắt phiên
GRANT UPDATE (ends_at) ON staff_shifts TO app_worker;
GRANT UPDATE (lead_status) ON customers TO app_worker;
GRANT UPDATE (summary, summary_updated_at) ON chat_sessions TO app_worker;

-- Nhật ký kiểm toán & dọn dẹp theo chính sách lưu trữ
GRANT INSERT ON audit_logs TO app_worker;
GRANT DELETE ON outbox_events, meta_webhook_events TO app_worker;

GRANT USAGE, SELECT ON SEQUENCE
  outbox_events_id_seq,
  audit_logs_id_seq,
  handoff_tickets_ticket_no_seq
TO app_worker;

GRANT EXECUTE ON FUNCTION
  immutable_unaccent(text),
  set_updated_at(),
  search_units(uuid[], numeric, numeric, smallint, numeric, numeric, text, uuid, int),
  hybrid_search(uuid[], vector(768), text, int)
TO app_worker;

-- =====================================================================
-- 3. app_admin (Import dữ liệu dự án, quản trị cấu hình, chạy migrate/seed)
--    Không đọc nội dung chat_messages và không đọc meta_page_credentials.
-- =====================================================================
GRANT SELECT, INSERT, UPDATE, DELETE ON
  projects,
  buildings,
  units,
  amenities,
  sales_policies,
  faqs,
  project_documents,
  sites,
  ai_prompts,
  staff_members,
  staff_shifts
TO app_admin;

-- Trigger trg_enqueue_chunk_rebuild chèn vào outbox_events khi app_admin cập nhật nhóm B
GRANT INSERT ON outbox_events, audit_logs TO app_admin;
GRANT USAGE, SELECT ON SEQUENCE outbox_events_id_seq, audit_logs_id_seq TO app_admin;

GRANT EXECUTE ON FUNCTION
  immutable_unaccent(text),
  set_updated_at(),
  trg_enqueue_chunk_rebuild()
TO app_admin;

-- Thu hồi quyền đọc/ghi nội dung chat và thông tin bí mật Meta khỏi app_admin
REVOKE ALL ON TABLE chat_messages FROM app_admin;
REVOKE ALL ON TABLE meta_page_credentials FROM app_admin;

-- =====================================================================
-- 4. app_report (BI / báo cáo - chỉ SELECT 3 view đã che PII)
-- =====================================================================
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM app_report;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM app_report;

GRANT SELECT ON
  v_lead_overview,
  v_unanswered_questions,
  v_units_available
TO app_report;

-- Down Migration
REVOKE ALL ON v_lead_overview, v_unanswered_questions, v_units_available FROM app_report;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM app_chat, app_worker, app_report;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM app_chat, app_worker, app_report;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM app_chat, app_worker, app_report;
GRANT ALL ON TABLE chat_messages, meta_page_credentials TO app_admin;
GRANT USAGE ON SCHEMA public TO PUBLIC;
