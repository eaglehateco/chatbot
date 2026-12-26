# T06 - API đăng ký khách (lead gate), xác thực, cấu hình widget, giới hạn tốc độ

**Vai trò:** Kỹ sư backend (API + bảo mật).
**Phụ thuộc:** T00, T01, T02 (mã hóa, chuẩn hóa, che log).
**Sở hữu:** `apps/api/src/modules/{widget,leads}/`, `apps/api/src/common/{guards,rate-limit,auth}/`.
**Đọc thêm:** tài liệu `design_doc\03_design_system.md`  mục 4.1, 4.2, 8.1, 8.2, 8.4, 8.5, 10.

## 1. Mục tiêu
Khách chỉ vào được chat sau khi đăng ký hợp lệ; mỗi phiên có JWT ngắn hạn; site bị tắt hoặc Origin sai bị chặn; spam bị giới hạn; **không rò dữ liệu cá nhân** qua log hay lỗi.

## 2. Endpoint cần làm
| Phương thức | Đường dẫn | Xác thực |
|---|---|---|
| GET | `/v1/widget/config` | `X-Site-Key` + Origin |
| POST | `/v1/leads` | `X-Site-Key` + Origin + Turnstile |
| POST | `/v1/sessions/:id/token` | token làm mới (cookie HttpOnly) |
| GET | `/v1/sessions/:id/messages?limit=&before=` | JWT |
| POST | `/v1/sessions/:id/feedback` | JWT |

(`POST /v1/chat/messages` và `/v1/sessions/:id/handoff` do T09/T10 làm; bạn chỉ cung cấp guard.)

## 3. Việc cần làm
### 3.1 Site + Origin
- `SiteGuard`: tìm `sites` theo `X-Site-Key`; không thấy -> 403 `ORIGIN_NOT_ALLOWED` (không tiết lộ "key không tồn tại"); `is_active=false` -> 403 `SITE_DISABLED`; `Origin` không nằm trong `allowed_origins` -> 403 `ORIGIN_NOT_ALLOWED` (so khớp chính xác scheme+host+port, không dùng `includes`). Cache site 30 giây trong bộ nhớ (công tắc tắt khẩn cấp có hiệu lực trong < 1 phút). Request không có `Origin` (cuộc gọi máy chủ) bị từ chối với endpoint công khai.
- CORS: chỉ phản hồi `Access-Control-Allow-Origin` bằng đúng origin đã duyệt, `Vary: Origin`, cho phép header `Authorization, Content-Type, X-Site-Key, X-Trace-Id`, `credentials` true cho cookie làm mới.
- `GET /v1/widget/config`: trả `{ site_name, widget_config, consent: {version, text_html_safe?}, turnstile_site_key, project_hint_allowed }`. **Không** trả `llm_config`, `handoff_config`, `project_ids`.

### 3.2 Đăng ký khách `POST /v1/leads`
Thực hiện đúng thứ tự: (1) SiteGuard, (2) rate limit theo IP, (3) zod `LeadRequestSchema`, (4) xác minh Turnstile qua interface `CaptchaVerifier` (có `FakeCaptchaVerifier`; bản thật gọi API xác minh của Cloudflare với timeout 3 giây; **không** nhét tên endpoint nếu không chắc — tra tài liệu Turnstile chính thức), (5) chuẩn hóa SĐT/email (T02), (6) mã hóa + hash, (7) upsert khách + tạo phiên **trong một transaction**, (8) ký JWT.
- Dữ liệu vào: `full_name` (2-80 ký tự, trim, gộp khoảng trắng, loại ký tự điều khiển, chặn chuỗi toàn ký hiệu), `phone?`, `email?` (ít nhất một), `consent` phải `true`, `consent_version` khớp phiên bản hiện hành trong `widget_config` (hoặc cho phép phiên bản cũ <= 1 trong danh sách chấp nhận), `turnstile_token`, `source_url?` (chỉ giữ http/https, cắt 500 ký tự), `utm?` (khóa trắng: source, medium, campaign, term, content; giá trị cắt 100 ký tự), `project_hint?` (UUID dự án).
- Các luật làm sạch trên (trừ kiểm tra `consent_version`) **đã nằm trong `LeadRequestSchema`** của `@app/shared-types`: dùng kết quả `parse`, không viết lại ở tầng `leads`. `source_url`, `utm`, `project_hint` không dùng được thì bị bỏ hoặc cắt, không làm hỏng đăng ký. Tầng `leads` vẫn phải kiểm tra `project_hint` thuộc `sites.project_ids`.
- **Upsert khách** theo `(site_id, phone_hash)` hoặc `(site_id, email_hash)`: nếu tìm thấy -> cập nhật `last_seen_at`, `full_name` (nếu khác, lấy bản mới), bổ sung SĐT/email còn thiếu; **không** ghi đè dữ liệu đã có bằng giá trị rỗng. Nếu SĐT khớp khách A và email khớp khách B (hai bản ghi khác nhau): **không gộp**, dùng bản ghi khớp SĐT và ghi cờ vào `customers.profile._conflict_email = true` (xử lý gộp là việc thủ công sau này). Ghi `consent_at = now()`, `consent_version` mỗi lần đăng ký lại.
- **Phiên:** luôn tạo `chat_sessions` mới (`status='active'`). `project_id`: nếu `project_hint` thuộc `sites.project_ids` thì dùng; nếu site có đúng 1 dự án thì dùng dự án đó; ngược lại để NULL.
- **Lịch sử:** khách cũ đăng ký lại **không** được thấy lịch sử cũ (chống mạo danh bằng SĐT người khác). Phản hồi `history: []`. (Việc khôi phục lịch sử chỉ xảy ra khi trình duyệt còn phiên hợp lệ qua `POST /sessions/:id/token`.)
- Phản hồi 201: `{ session_id, access_token, expires_in, greeting, history: [] }`. `greeting` là câu chào theo tên (lấy mẫu từ `ai_prompts.persona.greeting` nếu có, thay `{{name}}`; mặc định "Chào anh/chị {tên}, mình là trợ lý tư vấn dự án. Anh/chị đang tìm căn như thế nào ạ?"). Đặt cookie làm mới (xem 3.3).
- Chống liệt kê: lỗi trùng/không trùng **không** được phân biệt được qua phản hồi hay thời gian một cách đáng kể (không trả "SĐT đã tồn tại").

### 3.3 JWT, làm mới, guard
- JWT ký bằng khóa `JWT_SIGNING_KEY` (EdDSA hoặc HS256 >= 256 bit; chọn một và ghi lý do), header `kid=JWT_KID`, claims `sub` (customer_id), `sid`, `site`, `iat`, `exp` (= `JWT_TTL_SEC`, 900), `jti`. Hỗ trợ **nhiều khóa xác minh** (xoay khóa): cấu hình danh sách `kid -> key`, ký bằng khóa active.
- `JwtGuard`: xác minh chữ ký, hạn (`TOKEN_EXPIRED` riêng với `TOKEN_INVALID`), site khớp `X-Site-Key`/Origin, phiên còn `active`, khách chưa `anonymized_at`; gán `req.auth = {customerId, sessionId, siteId}`. Guard **bắt buộc kiểm tra `:id` trong đường dẫn khớp `sid`** (chống IDOR) -> 403 `FORBIDDEN`.
- Token làm mới: chuỗi ngẫu nhiên 256 bit, lưu **hash** (sha256) trong Redis với TTL 24 giờ (khóa theo session), gửi qua cookie `HttpOnly; Secure; SameSite=None` (vì widget cross-site) với `Path=/v1/sessions`. `POST /v1/sessions/:id/token`: kiểm tra cookie, **xoay vòng** (cấp token làm mới mới, vô hiệu cái cũ; dùng lại cái cũ -> thu hồi cả phiên + 401), cấp JWT mới, `last_active_at=now()`. Phiên không hoạt động > 24 giờ -> 401.
- `GET /v1/sessions/:id/messages`: phân trang theo `before` (id/time), `limit` <= 50, chỉ `role in ('user','assistant')`, trả `{id, role, content, created_at, ticket_no?}`.
- `POST /v1/sessions/:id/feedback`: **chưa có bảng lưu phản hồi trong schema**. Không tự tạo bảng, không nhét vào cột khác. Hãy cài đặt endpoint trả `501 NOT_IMPLEMENTED` (JSON lỗi chuẩn, bằng `throw new AppError('NOT_IMPLEMENTED', 501, ...)`; mã này đã có trong `ErrorCode`), và trong báo cáo đề xuất migration `message_feedback(id, message_id, session_id, value, comment, created_at)` để teamlead duyệt. Body vẫn validate bằng zod `{message_id, value:'up'|'down', comment?<=300}` để khi có bảng chỉ cần thêm phần ghi.

### 3.4 Giới hạn tốc độ (`common/rate-limit`)
- Bộ giới hạn cửa sổ trượt bằng Redis (Lua hoặc `INCR`+`EXPIRE` đúng cách), khóa theo `ip`/`session`/`customer`, trả `429 RATE_LIMITED` + header `Retry-After`. Cấu hình mặc định: đăng ký 5 lần/10 phút/IP; tin nhắn 10/phút và 200/giờ/phiên, 60/phút/IP (T09 dùng lại decorator `@RateLimit({...})` của bạn).
- Khi Redis lỗi: **degrade** sang bộ giới hạn trong bộ nhớ (theo tiến trình), phát log cảnh báo, không làm API sập.
- IP lấy từ `X-Forwarded-For` **chỉ** khi request đến từ proxy tin cậy (cấu hình `TRUSTED_PROXIES`); mặc định dùng IP kết nối. Lưu `ip_hash = hmacHash(ip)` vào phiên, không lưu IP gốc.

## 4. Test bắt buộc
- Origin sai / site tắt / key sai -> 403 đúng mã; cache site: tắt site trong DB thì <= 30 giây sau bị chặn (dùng Clock giả).
- Đăng ký: hợp lệ; thiếu consent; chỉ SĐT; chỉ email; SĐT sai; tên quá ngắn/quá dài/toàn ký hiệu; Turnstile thất bại; consent_version lạ.
- Đăng ký lại cùng SĐT -> cùng `customer_id`, **phiên mới**, `history: []`; SĐT/email xung đột -> không gộp, có cờ.
- **DB không chứa SĐT/email rõ**: truy vấn thẳng bảng sau đăng ký, xác nhận chỉ có `*_enc`/`*_hash`/`phone_last4`; giải mã khớp.
- **Log không chứa PII**: bắt log trong test, tìm SĐT/email -> không thấy.
- JWT: hết hạn -> `TOKEN_EXPIRED`; sai chữ ký/`kid` lạ/thuật toán `none` -> `TOKEN_INVALID`; JWT phiên A gọi phiên B -> 403; phiên đã đóng -> 401; xoay khóa (token ký khóa cũ vẫn hợp lệ đến hết hạn).
- Token làm mới: xoay vòng; dùng lại token cũ -> thu hồi phiên.
- Rate limit: vượt ngưỡng -> 429 có `Retry-After`; Redis mất kết nối (ngắt `createTcpProxy()`, không tắt Redis của máy) -> vẫn giới hạn bằng bộ nhớ.
- Phản hồi lỗi không lộ stack/SQL; luôn có `trace_id`.

## 5. Tiêu chí hoàn thành (DoD)
- [ ] 5 endpoint (feedback tạm trả 501) chạy đúng hợp đồng; schema zod dùng từ `shared-types`.
- [ ] Toàn bộ test qua; độ phủ >= 85% (module bảo mật).
- [ ] `docs/api/leads-auth.md` (ví dụ request/response, mã lỗi) và đoạn OpenAPI cho 5 endpoint.
- [ ] Danh sách `curl` thử nhanh trong README module.

## 6. Không làm
Không viết chat/AI. Không tạo bảng mới. Không lưu JWT trong DB. Không nới lỏng CORS bằng `*`.

## 7. Cạm bẫy
- `SameSite=Lax` làm cookie làm mới không gửi từ website khác: phải `None; Secure` (cần HTTPS, ghi chú cách thử trên localhost).
- So sánh Origin bằng `startsWith`: `https://abc.vn.evil.com` lọt qua.
- Rò thông tin bằng thông báo lỗi khác nhau giữa "key sai" và "origin sai".
- Quên che `Authorization` trong log request.
- Upsert không nguyên tử -> hai request đồng thời tạo trùng: dựa vào unique index và xử lý `ON CONFLICT`.

## 8. Báo cáo & dừng hỏi
Theo mẫu chung. Thêm: đề xuất migration cho feedback (cột/bảng), lý do chọn thuật toán JWT.
