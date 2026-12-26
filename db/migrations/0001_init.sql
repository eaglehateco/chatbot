-- Up Migration
-- =====================================================================
-- 0001_init.sql - Chatbox AI tư vấn bất động sản (từ design_doc/schema.sql)
-- PostgreSQL 16+ ; pgvector >= 0.7 (khuyến nghị >= 0.8)
-- Lưu ý: node-pg-migrate tự bọc transaction nên bỏ cặp BEGIN/COMMIT.
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS vector;     -- pgvector
CREATE EXTENSION IF NOT EXISTS unaccent;   -- bỏ dấu tiếng Việt
CREATE EXTENSION IF NOT EXISTS pg_trgm;    -- tìm gần đúng (tên căn, mã căn)
CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()

-- Bọc unaccent thành IMMUTABLE để dùng được trong cột GENERATED và index
CREATE OR REPLACE FUNCTION immutable_unaccent(text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT AS
$$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;

-- Tự cập nhật updated_at
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE TABLE ai_prompts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  version int NOT NULL DEFAULT 1,
  system_prompt text NOT NULL,
  persona jsonb NOT NULL DEFAULT '{}',
  output_schema jsonb,
  is_active boolean NOT NULL DEFAULT false,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name, version)
);
COMMENT ON TABLE ai_prompts IS 'Lưu các phiên bản system prompt và persona của trợ lý AI. Cho phép đổi prompt không cần deploy và quay lui khi prompt mới kém hơn.';

CREATE TABLE sites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  site_key text NOT NULL UNIQUE,
  allowed_origins text[] NOT NULL,
  project_ids uuid[] NOT NULL DEFAULT '{}',
  llm_config jsonb NOT NULL DEFAULT '{}',
  prompt_id uuid REFERENCES ai_prompts(id),
  handoff_config jsonb NOT NULL DEFAULT '{}',
  rate_limit_config jsonb NOT NULL DEFAULT '{}',
  widget_config jsonb NOT NULL DEFAULT '{}',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE sites IS 'Mỗi website nhúng chatbox là một bản ghi. Quyết định origin nào được gọi API, tư vấn dự án nào, dùng LLM nào.';

CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  developer text,
  project_type text,
  address text,
  district text,
  city text,
  lat numeric(9,6),
  lng numeric(9,6),
  total_area_m2 numeric(14,2),
  total_units int,
  handover_date date,
  legal_status text,
  description text,
  highlights jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL DEFAULT 'selling' CHECK (status IN ('upcoming','selling','sold_out','handed_over')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_projects_active ON projects (is_active, status);
COMMENT ON TABLE projects IS 'Thông tin tổng quan dự án bất động sản.';

CREATE TABLE buildings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name text NOT NULL,
  total_floors int,
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name)
);
COMMENT ON TABLE buildings IS 'Tòa/khối/phân khu trong dự án.';

CREATE TABLE units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  building_id uuid REFERENCES buildings(id) ON DELETE SET NULL,
  code text NOT NULL,
  floor int,
  unit_type text,
  bedrooms smallint,
  bathrooms smallint,
  area_gross_m2 numeric(8,2),
  area_net_m2 numeric(8,2),
  direction text,
  balcony_direction text,
  view text,
  price numeric(16,0),
  price_per_m2 numeric(14,0),
  price_note text,
  status text NOT NULL DEFAULT 'available' CHECK (status IN ('available','reserved','sold')),
  floorplan_url text,
  features jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, code),
  CHECK (price IS NULL OR price >= 0)
);
CREATE INDEX idx_units_search ON units (project_id, status, bedrooms, price);
CREATE INDEX idx_units_building ON units (building_id);
COMMENT ON TABLE units IS 'Căn hộ/sản phẩm bán. Giá và trạng thái luôn được AI đọc trực tiếp từ bảng này (không dựa vào vector) vì thay đổi thường xuyên.';

CREATE TABLE amenities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  category text,
  name text NOT NULL,
  description text,
  is_internal boolean NOT NULL DEFAULT true,
  distance_km numeric(6,2),
  travel_min int,
  sort_order int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_amenities_project ON amenities (project_id, is_internal);
COMMENT ON TABLE amenities IS 'Tiện ích nội khu và tiện ích xung quanh dự án.';

CREATE TABLE sales_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  policy_type text NOT NULL,
  title text NOT NULL,
  content text NOT NULL,
  valid_from date,
  valid_to date,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_policies_project ON sales_policies (project_id, policy_type) WHERE is_active;
COMMENT ON TABLE sales_policies IS 'Chính sách bán hàng: thanh toán, vay, ưu đãi, đặt chỗ. Đây là nguồn duy nhất để AI nói về chiết khấu hay ưu đãi.';

CREATE TABLE faqs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  question text NOT NULL,
  answer text NOT NULL,
  sort_order int NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_faqs_project ON faqs (project_id) WHERE is_active;
COMMENT ON TABLE faqs IS 'Câu hỏi thường gặp do đội kinh doanh soạn sẵn. Câu trả lời ở đây có độ tin cậy cao nhất.';

CREATE TABLE project_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title text NOT NULL,
  doc_type text,
  file_url text,
  extracted_text text,
  version text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_docs_project ON project_documents (project_id) WHERE is_active;
COMMENT ON TABLE project_documents IS 'Tài liệu dự án (brochure, bảng giá, hồ sơ pháp lý...). Văn bản trích xuất được cắt thành nhiều chunk để AI tra cứu.';

CREATE TABLE knowledge_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_type text NOT NULL CHECK (source_type IN ('project','building','unit','amenity','policy','faq','document')),
  source_id uuid NOT NULL,
  chunk_index int NOT NULL DEFAULT 0,
  title text,
  content text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}',
  embedding vector(768),
  embedding_model text,
  embedding_status text NOT NULL DEFAULT 'pending' CHECK (embedding_status IN ('pending','done','failed')),
  content_hash text NOT NULL,
  token_count int,
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', immutable_unaccent(content))) STORED,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_type, source_id, chunk_index)
);
CREATE INDEX idx_kc_vec ON knowledge_chunks USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);
CREATE INDEX idx_kc_tsv ON knowledge_chunks USING gin (tsv);
CREATE INDEX idx_kc_project ON knowledge_chunks (project_id, source_type) WHERE is_active;
CREATE INDEX idx_kc_pending ON knowledge_chunks (embedding_status) WHERE embedding_status <> 'done';
CREATE INDEX idx_kc_meta ON knowledge_chunks USING gin (metadata jsonb_path_ops);
COMMENT ON TABLE knowledge_chunks IS 'Kho tri thức AI. Mỗi dòng là một đoạn văn bản tiếng Việt tự đủ ngữ cảnh, sinh tự động từ các bảng nhóm B. AI chỉ được phép trả lời dựa trên nội dung lấy từ bảng này và từ các hàm tra cứu có cấu trúc.';

CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES sites(id),
  full_name text NOT NULL,
  phone_enc bytea,
  phone_hash bytea,
  phone_last4 char(4),
  email_enc bytea,
  email_hash bytea,
  consent_at timestamptz NOT NULL,
  consent_version text NOT NULL,
  source_url text,
  utm jsonb NOT NULL DEFAULT '{}',
  profile jsonb NOT NULL DEFAULT '{}',
  lead_score smallint NOT NULL DEFAULT 0 CHECK (lead_score BETWEEN 0 AND 100),
  lead_status text NOT NULL DEFAULT 'new' CHECK (lead_status IN ('new','engaged','hot','handed_over','closed')),
  last_seen_at timestamptz,
  anonymized_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (phone_hash IS NOT NULL OR email_hash IS NOT NULL OR anonymized_at IS NOT NULL)
);
CREATE UNIQUE INDEX uq_cust_phone ON customers (site_id, phone_hash) WHERE phone_hash IS NOT NULL;
CREATE UNIQUE INDEX uq_cust_email ON customers (site_id, email_hash) WHERE email_hash IS NOT NULL;
CREATE INDEX idx_cust_lead ON customers (site_id, lead_status, lead_score DESC);
COMMENT ON TABLE customers IS 'Khách hàng đăng ký trước khi chat. SĐT và email được mã hóa ở tầng ứng dụng; cột _hash dùng để tìm kiếm và chống trùng mà không cần giải mã.';

CREATE TABLE chat_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  site_id uuid NOT NULL REFERENCES sites(id),
  project_id uuid REFERENCES projects(id),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed','handed_over')),
  summary text,
  summary_updated_at timestamptz,
  message_count int NOT NULL DEFAULT 0,
  ip_hash bytea,
  user_agent text,
  started_at timestamptz NOT NULL DEFAULT now(),
  last_active_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);
CREATE INDEX idx_sessions_customer ON chat_sessions (customer_id, started_at DESC);
CREATE INDEX idx_sessions_active ON chat_sessions (last_active_at) WHERE status = 'active';
COMMENT ON TABLE chat_sessions IS 'Một phiên trò chuyện của khách. Lưu bản tóm tắt để giảm số token đưa vào prompt.';

CREATE TABLE chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user','assistant','system','tool')),
  content text NOT NULL,
  intent text,
  answerable boolean,
  handoff_reason text,
  source_chunk_ids uuid[] NOT NULL DEFAULT '{}',
  retrieval jsonb,
  guardrail_flags text[] NOT NULL DEFAULT '{}',
  llm_provider text,
  llm_model text,
  prompt_id uuid REFERENCES ai_prompts(id),
  tokens_in int,
  tokens_out int,
  latency_ms int,
  error_code text,
  trace_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_msg_session ON chat_messages (session_id, created_at);
CREATE INDEX idx_msg_unanswered ON chat_messages (created_at) WHERE answerable = false;
COMMENT ON TABLE chat_messages IS 'Lịch sử trò chuyện từng khách. Ngoài nội dung còn lưu nguồn AI đã dùng, số token và thời gian xử lý để kiểm toán và đo hiệu năng.';

CREATE TABLE staff_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name text NOT NULL,
  role text NOT NULL DEFAULT 'agent' CHECK (role IN ('agent','lead','admin')),
  messenger_psid text UNIQUE,
  link_code_hash bytea,
  link_code_expires_at timestamptz,
  last_messenger_interaction_at timestamptz,
  messenger_window_expires_at timestamptz,
  backup_email text,
  backup_telegram_id text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE staff_members IS 'Nhân viên trực. Nhận thông báo qua Facebook Messenger của Page. Lưu cả hạn của "cửa sổ 24 giờ" để hệ thống biết còn gửi được tin cho nhân viên hay không. Nhân viên liên kết tài khoản Messenger bằng mã dùng một lần (lệnh DANGKY).';

CREATE TABLE staff_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id uuid NOT NULL REFERENCES staff_members(id) ON DELETE CASCADE,
  project_id uuid REFERENCES projects(id),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX idx_shifts_time ON staff_shifts (starts_at, ends_at);
COMMENT ON TABLE staff_shifts IS 'Lịch trực. Hệ thống tra bảng này để biết gửi thông báo cho ai.';

CREATE TABLE handoff_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_no bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  customer_id uuid NOT NULL REFERENCES customers(id),
  session_id uuid REFERENCES chat_sessions(id),
  message_id uuid REFERENCES chat_messages(id),
  site_id uuid REFERENCES sites(id),
  project_id uuid REFERENCES projects(id),
  question text NOT NULL,
  summary text,
  customer_snapshot jsonb NOT NULL DEFAULT '{}',
  reason text NOT NULL CHECK (reason IN ('no_data','low_score','timeout','llm_error','customer_request','sales_ready')),
  priority smallint NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 3),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','notifying','sent','acknowledged','escalated','resolved','failed')),
  idempotency_key text NOT NULL UNIQUE,
  assigned_staff_id uuid REFERENCES staff_members(id),
  attempts int NOT NULL DEFAULT 0,
  next_retry_at timestamptz,
  first_notified_at timestamptz,
  acknowledged_at timestamptz,
  escalated_at timestamptz,
  resolved_at timestamptz,
  resolution_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_tickets_open ON handoff_tickets (status, created_at) WHERE status IN ('pending','notifying','sent','escalated');
CREATE INDEX idx_tickets_customer ON handoff_tickets (customer_id, created_at DESC);
COMMENT ON TABLE handoff_tickets IS 'Ticket chuyển CSKH khi AI không trả lời được hoặc khách muốn gặp người. Là trung tâm của luồng thông báo qua Messenger.';

CREATE TABLE notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES handoff_tickets(id) ON DELETE CASCADE,
  staff_id uuid REFERENCES staff_members(id),
  channel text NOT NULL CHECK (channel IN ('messenger','email','telegram')),
  status text NOT NULL CHECK (status IN ('queued','sent','failed')),
  external_msg_id text,
  error_code text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_deliv_ticket ON notification_deliveries (ticket_id);
COMMENT ON TABLE notification_deliveries IS 'Nhật ký từng lần gửi thông báo cho nhân viên, theo từng kênh (Messenger, email, Telegram).';

CREATE TABLE meta_page_credentials (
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

CREATE TABLE meta_webhook_events (
  event_id text PRIMARY KEY,
  event_name text,
  staff_id uuid REFERENCES staff_members(id),
  payload jsonb NOT NULL,
  processed boolean NOT NULL DEFAULT false,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_mevents_time ON meta_webhook_events (received_at);
COMMENT ON TABLE meta_webhook_events IS 'Sự kiện webhook nhận từ Meta. Dùng để chống xử lý lặp (replay) và truy vết. Chữ ký của Meta không có dấu thời gian nên chống phát lại dựa vào cột event_id.';

CREATE TABLE outbox_events (
  id bigserial PRIMARY KEY,
  event_type text NOT NULL,
  aggregate_type text NOT NULL,
  aggregate_id uuid,
  payload jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','done','failed','dead')),
  attempts int NOT NULL DEFAULT 0,
  max_attempts int NOT NULL DEFAULT 8,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);
CREATE INDEX idx_outbox_pending ON outbox_events (next_attempt_at) WHERE status IN ('pending','failed');
CREATE INDEX idx_outbox_agg ON outbox_events (aggregate_type, aggregate_id);
COMMENT ON TABLE outbox_events IS 'Hàng đợi sự kiện theo mẫu Outbox: ghi cùng transaction với dữ liệu nghiệp vụ, worker lấy ra xử lý bằng FOR UPDATE SKIP LOCKED. Dùng cho dựng lại chunk, embedding, gửi Messenger, leo thang.';

CREATE TABLE audit_logs (
  id bigserial PRIMARY KEY,
  actor_type text NOT NULL,
  actor_id text,
  action text NOT NULL,
  entity text,
  entity_id text,
  ip inet,
  meta jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_time ON audit_logs (created_at);
CREATE INDEX idx_audit_entity ON audit_logs (entity, entity_id);
COMMENT ON TABLE audit_logs IS 'Nhật ký truy cập và thay đổi dữ liệu nhạy cảm (xem SĐT khách, xuất dữ liệu, đổi cấu hình, xóa dữ liệu).';


-- Khi dữ liệu dự án đổi, ghi sự kiện để worker dựng lại knowledge_chunks
CREATE OR REPLACE FUNCTION trg_enqueue_chunk_rebuild() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE r jsonb; rid uuid; pid uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN r := to_jsonb(OLD); ELSE r := to_jsonb(NEW); END IF;
  rid := (r->>'id')::uuid;
  pid := CASE WHEN TG_TABLE_NAME = 'projects' THEN rid ELSE (r->>'project_id')::uuid END;
  INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload)
  VALUES ('chunk.rebuild', TG_TABLE_NAME, rid,
          jsonb_build_object('project_id', pid, 'op', TG_OP));
  RETURN NULL;
END $$;

CREATE TRIGGER trg_sites_updated BEFORE UPDATE ON sites
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_projects_updated BEFORE UPDATE ON projects
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_units_updated BEFORE UPDATE ON units
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_amenities_updated BEFORE UPDATE ON amenities
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_sales_policies_updated BEFORE UPDATE ON sales_policies
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_faqs_updated BEFORE UPDATE ON faqs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_project_documents_updated BEFORE UPDATE ON project_documents
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_knowledge_chunks_updated BEFORE UPDATE ON knowledge_chunks
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_handoff_tickets_updated BEFORE UPDATE ON handoff_tickets
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_meta_page_credentials_updated BEFORE UPDATE ON meta_page_credentials
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_projects_chunks AFTER INSERT OR UPDATE OR DELETE ON projects
  FOR EACH ROW EXECUTE FUNCTION trg_enqueue_chunk_rebuild();
CREATE TRIGGER trg_buildings_chunks AFTER INSERT OR UPDATE OR DELETE ON buildings
  FOR EACH ROW EXECUTE FUNCTION trg_enqueue_chunk_rebuild();
CREATE TRIGGER trg_units_chunks AFTER INSERT OR UPDATE OR DELETE ON units
  FOR EACH ROW EXECUTE FUNCTION trg_enqueue_chunk_rebuild();
CREATE TRIGGER trg_amenities_chunks AFTER INSERT OR UPDATE OR DELETE ON amenities
  FOR EACH ROW EXECUTE FUNCTION trg_enqueue_chunk_rebuild();
CREATE TRIGGER trg_sales_policies_chunks AFTER INSERT OR UPDATE OR DELETE ON sales_policies
  FOR EACH ROW EXECUTE FUNCTION trg_enqueue_chunk_rebuild();
CREATE TRIGGER trg_faqs_chunks AFTER INSERT OR UPDATE OR DELETE ON faqs
  FOR EACH ROW EXECUTE FUNCTION trg_enqueue_chunk_rebuild();
CREATE TRIGGER trg_project_documents_chunks AFTER INSERT OR UPDATE OR DELETE ON project_documents
  FOR EACH ROW EXECUTE FUNCTION trg_enqueue_chunk_rebuild();


-- Tool tra cứu căn: AI gọi hàm này, KHÔNG tự viết SQL
CREATE OR REPLACE FUNCTION search_units(
  p_project_ids uuid[],
  p_min_price   numeric  DEFAULT NULL,
  p_max_price   numeric  DEFAULT NULL,
  p_bedrooms    smallint DEFAULT NULL,
  p_min_area    numeric  DEFAULT NULL,
  p_max_area    numeric  DEFAULT NULL,
  p_direction   text     DEFAULT NULL,
  p_building_id uuid     DEFAULT NULL,
  p_limit       int      DEFAULT 5
) RETURNS TABLE (
  id uuid, project_id uuid, code text, building_name text, floor int,
  unit_type text, bedrooms smallint, bathrooms smallint,
  area_gross_m2 numeric, area_net_m2 numeric, direction text, view text,
  price numeric, price_per_m2 numeric, price_note text, status text
) LANGUAGE sql STABLE AS $$
  SELECT u.id, u.project_id, u.code, b.name, u.floor,
         u.unit_type, u.bedrooms, u.bathrooms,
         u.area_gross_m2, u.area_net_m2, u.direction, u.view,
         u.price, u.price_per_m2, u.price_note, u.status
  FROM units u
  LEFT JOIN buildings b ON b.id = u.building_id
  WHERE u.project_id = ANY (p_project_ids)
    AND u.status = 'available'
    AND (p_min_price   IS NULL OR u.price >= p_min_price)
    AND (p_max_price   IS NULL OR u.price <= p_max_price)
    AND (p_bedrooms    IS NULL OR u.bedrooms = p_bedrooms)
    AND (p_min_area    IS NULL OR u.area_net_m2 >= p_min_area)
    AND (p_max_area    IS NULL OR u.area_net_m2 <= p_max_area)
    AND (p_direction   IS NULL OR immutable_unaccent(u.direction) ILIKE '%' || immutable_unaccent(p_direction) || '%')
    AND (p_building_id IS NULL OR u.building_id = p_building_id)
  ORDER BY u.price ASC NULLS LAST
  LIMIT LEAST(COALESCE(p_limit, 5), 10)
$$;

-- Tra cứu lai: vector + full-text, hợp nhất bằng Reciprocal Rank Fusion
CREATE OR REPLACE FUNCTION hybrid_search(
  p_project_ids uuid[],
  p_embedding   vector(768),
  p_query       text,
  p_limit       int DEFAULT 8
) RETURNS TABLE (
  id uuid, source_type text, source_id uuid, title text, content text,
  metadata jsonb, similarity double precision, score double precision
) LANGUAGE sql STABLE AS $$
  WITH q AS (
    SELECT to_tsquery('simple', string_agg(w, ' | ')) AS tsq
    FROM regexp_split_to_table(lower(immutable_unaccent(p_query)), '[^[:alnum:]]+') AS w
    WHERE length(w) > 1
  ),
  v AS (
    SELECT c.id, row_number() OVER (ORDER BY c.embedding <=> p_embedding) AS rk
    FROM knowledge_chunks c
    WHERE c.project_id = ANY (p_project_ids) AND c.is_active AND c.embedding IS NOT NULL
    ORDER BY c.embedding <=> p_embedding
    LIMIT 20
  ),
  t AS (
    SELECT c.id, row_number() OVER (ORDER BY ts_rank(c.tsv, q.tsq) DESC) AS rk
    FROM knowledge_chunks c, q
    WHERE c.project_id = ANY (p_project_ids) AND c.is_active AND c.tsv @@ q.tsq
    ORDER BY ts_rank(c.tsv, q.tsq) DESC
    LIMIT 20
  )
  SELECT c.id, c.source_type, c.source_id, c.title, c.content, c.metadata,
         CASE WHEN c.embedding IS NULL THEN 0 ELSE 1 - (c.embedding <=> p_embedding) END AS similarity,
         (COALESCE(1.0 / (60 + v.rk), 0) + COALESCE(1.0 / (60 + t.rk), 0))::double precision AS score
  FROM knowledge_chunks c
  LEFT JOIN v ON v.id = c.id
  LEFT JOIN t ON t.id = c.id
  WHERE v.id IS NOT NULL OR t.id IS NOT NULL
  ORDER BY score DESC
  LIMIT p_limit
$$;

-- Căn còn bán (AI chỉ nên đọc view này khi gợi ý)
CREATE OR REPLACE VIEW v_units_available AS
SELECT u.*, b.name AS building_name
FROM units u LEFT JOIN buildings b ON b.id = u.building_id
WHERE u.status = 'available';

-- Câu hỏi AI chưa trả lời được: nguồn để bổ sung FAQ
CREATE OR REPLACE VIEW v_unanswered_questions AS
SELECT t.created_at, t.ticket_no, t.project_id, t.reason, t.question, t.status
FROM handoff_tickets t
WHERE t.reason IN ('no_data', 'low_score');

-- Tổng quan lead cho BI/báo cáo: KHÔNG chứa SĐT/email
CREATE OR REPLACE VIEW v_lead_overview AS
SELECT c.id, c.site_id, c.full_name, c.phone_last4, c.lead_score, c.lead_status,
       c.profile, c.created_at, c.last_seen_at,
       (SELECT count(*) FROM handoff_tickets t WHERE t.customer_id = c.id) AS ticket_count
FROM customers c
WHERE c.anonymized_at IS NULL;

-- Down Migration
-- Chỉ dùng cho môi trường dev/test; KHÔNG chạy trên production có dữ liệu thật.
DROP VIEW IF EXISTS v_lead_overview;
DROP VIEW IF EXISTS v_unanswered_questions;
DROP VIEW IF EXISTS v_units_available;

DROP FUNCTION IF EXISTS hybrid_search(uuid[], vector(768), text, int);
DROP FUNCTION IF EXISTS search_units(uuid[], numeric, numeric, smallint, numeric, numeric, text, uuid, int);

DROP TABLE IF EXISTS audit_logs;
DROP TABLE IF EXISTS outbox_events;
DROP TABLE IF EXISTS meta_webhook_events;
DROP TABLE IF EXISTS meta_page_credentials;
DROP TABLE IF EXISTS notification_deliveries;
DROP TABLE IF EXISTS handoff_tickets;
DROP TABLE IF EXISTS staff_shifts;
DROP TABLE IF EXISTS staff_members;
DROP TABLE IF EXISTS chat_messages;
DROP TABLE IF EXISTS chat_sessions;
DROP TABLE IF EXISTS customers;
DROP TABLE IF EXISTS knowledge_chunks;
DROP TABLE IF EXISTS project_documents;
DROP TABLE IF EXISTS faqs;
DROP TABLE IF EXISTS sales_policies;
DROP TABLE IF EXISTS amenities;
DROP TABLE IF EXISTS units;
DROP TABLE IF EXISTS buildings;
DROP TABLE IF EXISTS projects;
DROP TABLE IF EXISTS sites;
DROP TABLE IF EXISTS ai_prompts;

DROP FUNCTION IF EXISTS trg_enqueue_chunk_rebuild();
DROP FUNCTION IF EXISTS set_updated_at();
DROP FUNCTION IF EXISTS immutable_unaccent(text);
