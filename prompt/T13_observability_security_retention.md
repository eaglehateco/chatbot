# T13 - Quan sát (metrics/log/trace), củng cố bảo mật, lưu trữ & ẩn danh dữ liệu

**Vai trò:** Kỹ sư backend/DevSecOps.
**Phụ thuộc:** T06, T09, T10, T11 (module đã tồn tại để gắn chỉ số và rà soát).
**Sở hữu:** `apps/api/src/common/{observability,security}/`, `apps/worker/src/jobs/retention/`, `ops/monitoring/`, `docs/security/`.
**Đọc thêm:** tài liệu `design_doc\03_design_system.md`  mục 10, 11, 12; tài liệu `design_doc\02_design_db.md`  mục 7 (bảo mật dữ liệu, thời hạn lưu trữ).

## 1. Mục tiêu
Hệ thống **quan sát được** (biết chậm ở đâu, tốn bao nhiêu, ticket có tồn đọng không), **cứng** về bảo mật cơ bản (header, CORS, giới hạn, quyền DB, log sạch PII), và có cơ chế **xóa/ẩn danh dữ liệu** theo thời hạn và theo yêu cầu của khách.

## 2. Việc cần làm
### 2.1 Chỉ số Prometheus (`observability/metrics`)
- Cài `MetricsSink` thật (prom-client) cho api và worker; endpoint `GET /metrics` **chỉ** nghe trên cổng/giao diện nội bộ (không qua proxy công khai), có test.
- Chỉ số tối thiểu (tên + nhãn ít giá trị, **không** đưa `session_id`, `customer_id`, nội dung vào nhãn):
  - `chat_request_duration_seconds{stage}` (histogram: guardrail, embed, retrieval, llm, validate, persist, stream, total), `chat_first_delta_seconds`, `chat_deadline_hit_total`, `chat_requests_total{kind,intent}`.
  - `llm_requests_total{provider,model,outcome}`, `llm_tokens_total{provider,direction}`, `llm_circuit_state{provider}`, `llm_estimated_cost` (nếu cấu hình đơn giá qua env, không đóng cứng đơn giá).
  - `handoff_created_total{reason,outcome}`, `ticket_notify_latency_seconds`, `messenger_send_total{result}`, `meta_webhook_invalid_signature_total`, `messenger_no_eligible_staff_total`, `ticket_open{status}` (gauge), `ticket_unacknowledged_total`, `meta_page_token_valid` (gauge 0/1), `meta_page_token_seconds_to_expiry`.
  - `outbox_pending`, `outbox_oldest_age_seconds`, `outbox_dead_total`, `embedding_pending`.
  - `lead_total`, `lead_hot_total`, `rate_limited_total{scope}`.
  - Chỉ số hạ tầng chuẩn (event loop lag, heap, pool DB: đang dùng/chờ).
- Hoàn thiện các điểm gắn chỉ số còn thiếu ở các module (chỉ **thêm** lời gọi vào `MetricsSink`; sửa file của agent khác phải qua phối hợp: làm dưới dạng PR nhỏ, ghi rõ trong báo cáo).

### 2.2 Dashboard và cảnh báo (`ops/monitoring/`)
- `grafana/dashboards/*.json`: (1) Tổng quan chat (p50/p95 thời gian, tỷ lệ handoff theo lý do, chạm hạn chót), (2) AI (token, lỗi theo provider, trạng thái ngắt mạch, chi phí ước tính), (3) CSKH/Messenger (độ trễ báo, ticket tồn đọng, cửa sổ 24 giờ, lỗi gửi), (4) Hàng đợi & hạ tầng.
- `prometheus/alerts.yml` theo bảng tài liệu `design_doc\03_design_system.md`  mục 12.2: p95 > 15s trong 10 phút; > 5% chạm 18s; lỗi nhà cung cấp AI > 10%/5 phút hoặc mạch mở; gửi Messenger thất bại > 5%/15 phút hoặc Page token không hợp lệ; có ticket quá hạn leo thang chưa ai nhận; outbox > 100 chờ hoặc có `dead`; token LLM trong ngày > 80% hạn mức (đọc từ env); đột biến chữ ký webhook sai; **không có nhân viên đang trực nào còn cửa sổ hợp lệ** (nghiêm trọng). Kèm `severity`, `summary`, `runbook` link tới `docs/runbook.md` (mục tương ứng).
- Kiểm tra cú pháp bằng `promtool check rules` (trong CI nếu có, hoặc script).

### 2.3 Log và truy vết
- Chuẩn hóa log JSON (pino): `ts, level, trace_id, site_id, session_id, ticket_no, route, duration_ms`; **không** nội dung chat, SĐT, email, token, khóa. Kiểm tra bằng test "log canary": bơm SĐT/email/Bearer/cookie giả vào request và xác nhận không xuất hiện trong đầu ra log.
- `trace_id` lan truyền: header `x-trace-id` -> log mọi module -> `chat_messages.trace_id` -> lời gọi LLM (gửi như metadata nếu API cho phép) -> sự kiện outbox `payload.trace_id` -> log worker. Có test truy ngược 1 `trace_id` qua api và worker.
- Sentry (tùy chọn qua `SENTRY_DSN`): bộ lọc `beforeSend` loại PII; không bật nếu thiếu DSN.

### 2.4 Củng cố bảo mật HTTP
- Header: `Content-Security-Policy` chặt cho các phản hồi của API (JSON: `default-src 'none'; frame-ancestors 'none'`), `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy` phù hợp; tắt `X-Powered-By`.
- CORS toàn cục chỉ cho origin của site đã đăng ký (tái dùng SiteGuard; không có `*`). Có test từng endpoint công khai.
- Giới hạn: kích thước body (64 KB; riêng `/webhooks/meta` 256 KB, khớp T10), số header, timeout kết nối/headers (chống slowloris), `maxParamLength`, số kết nối SSE đồng thời mỗi IP (ví dụ 10) và tổng.
- Chống lạm dụng: danh sách chặn IP/site tạm thời qua Redis (`blocklist`), có lệnh vận hành `pnpm ops:block <ip> <phút>`.
- `pnpm audit` + `gitleaks` + Trivy **chạy trong CI**: nếu T15 chưa làm, bạn viết các bước vào `.github/workflows/security.yml` và đảm bảo chạy được cục bộ (T15 hợp nhất).
- Rà soát quyền DB: test tự động kết nối bằng từng role và xác nhận **ma trận quyền** đúng như tài liệu `design_doc\02_design_db.md`  mục 7.3 (đọc `information_schema` và thử thao tác bị cấm).
- Rà soát cấu hình cookie, JWT (cấm `alg=none`, bắt buộc `kid`), thời gian sống, xoay khóa; hướng dẫn xoay khóa JWT/khóa mã hóa từng bước trong `docs/security/key-rotation.md` (kèm lệnh `pnpm ops:reencrypt` mã hóa lại cột `*_enc` theo lô, an toàn khi chạy lại, có `--dry-run`, có tiến độ).
- Tài liệu `docs/security/threat-checklist.md`: từng dòng bảng đe dọa tài liệu `design_doc\03_design_system.md`  mục 10.1 -> biện pháp đã cài đặt -> **test chứng minh** (đường dẫn file test).

### 2.5 Lưu trữ và ẩn danh dữ liệu (`jobs/retention/`)
- Job hằng ngày (đăng ký vào runner T04, chạy ngoài giờ cao điểm), cấu hình bằng env (`RETENTION_MESSAGES_MONTHS=24`, `RETENTION_CUSTOMER_MONTHS=24`, `RETENTION_AUDIT_MONTHS=24`, `RETENTION_META_EVENTS_DAYS=90`, `RETENTION_OUTBOX_DONE_DAYS=30`):
  - Khách không hoạt động quá hạn -> **ẩn danh hóa**: `phone_enc,phone_hash,phone_last4,email_enc,email_hash = NULL`, `full_name='Đã ẩn danh'`, `profile='{}'` (giữ chỉ số thống kê không định danh trong `profile._stats` nếu muốn), `anonymized_at=now()`; nội dung `chat_messages` của họ thay bằng bản đã `maskPii` hoặc xóa theo cấu hình (`RETENTION_MESSAGES_MODE=delete|mask`); `handoff_tickets.customer_snapshot`, `question`, `summary` che PII.
  - Xóa `meta_webhook_events`, `outbox_events` `done` quá hạn theo lô nhỏ (LIMIT + vòng lặp) để không khóa bảng.
  - `audit_logs` quá hạn: xuất ra tệp nén (tùy cấu hình) rồi xóa; **không** xóa log của hành động xóa dữ liệu.
- **Yêu cầu xóa của chủ thể dữ liệu:** lệnh nội bộ `pnpm ops:forget --phone <số>` / `--email <email>` / `--customer-id <id>` (chạy bằng role `app_admin`/DBA): tìm khách bằng `hmacHash`, ẩn danh hóa **ngay**, vô hiệu mọi phiên (xóa refresh token Redis), ghi `audit_logs` (`action='forget_customer'`, không ghi SĐT rõ), in biên bản (id khách, số tin ẩn danh, số ticket liên quan). Có `--dry-run`.
- Tất cả thao tác trong transaction, idempotent, có chỉ số số bản ghi xử lý.

## 3. Test bắt buộc
- Chỉ số: sau một luồng chat giả, `/metrics` chứa các chuỗi đã định nghĩa (kiểm tra bằng parse văn bản Prometheus), không có nhãn chứa id phiên/khách.
- `/metrics` không truy cập được từ cổng công khai.
- Log canary (mục 2.3), truy vết `trace_id` xuyên api-worker.
- Header bảo mật có mặt trên mọi phản hồi mẫu; CORS: origin lạ không nhận `Access-Control-Allow-Origin`.
- Giới hạn: body > 64 KB -> 413; header quá nhiều -> từ chối; > 10 SSE/IP -> 429.
- Ma trận quyền DB (mục 2.4) đạt.
- `alerts.yml` hợp lệ (`promtool`), mỗi cảnh báo có `severity`/`summary`/`runbook`.
- Retention: dữ liệu giả đủ cũ -> ẩn danh đúng cột, `anonymized_at` đặt, tin nhắn che, ticket che; dữ liệu mới không đụng; chạy lại không đổi; khách ẩn danh không đăng nhập/chat được (T06/T09 trả 401/403).
- `ops:forget` bằng SĐT: tìm đúng người, ẩn danh, thu hồi phiên, ghi audit **không chứa SĐT rõ**; SĐT không tồn tại -> biên bản "0 bản ghi".
- `ops:reencrypt`: bản mã version cũ -> version mới, giải mã ra cùng giá trị, chạy lại an toàn.

## 4. Tiêu chí hoàn thành (DoD)
- [ ] 4 dashboard + file cảnh báo; ảnh/JSON đính kèm; `promtool` qua.
- [ ] `docs/security/threat-checklist.md` ánh xạ đủ 12 mối đe dọa -> biện pháp -> test.
- [ ] Mọi test qua; không đổi hành vi nghiệp vụ của module khác (chạy lại toàn bộ test repo, **xanh**).
- [ ] `docs/runbook.md` (hoặc bổ sung nếu T15 đã tạo): mỗi cảnh báo có hướng xử lý từng bước.

## 5. Không làm
Không tự đổi logic nghiệp vụ chat/handoff. Không tắt/giảm bảo mật để test dễ hơn. Không đặt id khách/phiên làm nhãn chỉ số.

## 6. Cạm bẫy
- Nhãn có cardinality cao làm Prometheus nổ bộ nhớ.
- Xóa `chat_messages` bằng `DELETE` cả triệu dòng một lúc khóa bảng.
- `ops:forget` ghi SĐT rõ vào audit (tự phá mục tiêu).
- `/metrics` lộ qua proxy công khai.
- Quên rằng bản sao lưu vẫn chứa dữ liệu cũ: ghi vào `docs/security/` quy trình xử lý (xóa khỏi bản khôi phục) và thời hạn lưu sao lưu.

## 7. Báo cáo & dừng hỏi
Theo mẫu chung. Thêm: danh sách file của agent khác đã chạm (và vì sao); các mục threat-checklist còn "một phần".
