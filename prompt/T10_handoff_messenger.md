# T10 - Dịch vụ Handoff (ticket) và tích hợp Facebook Messenger (client, token Page, webhook, lệnh)

> **Trạng thái 29/12/2026:** phần lõi đã làm (tạo/gộp ticket, gửi và nhận Messenger, lệnh nhân viên, thêm kênh Zalo Bot). **Còn lại:** `POST /v1/sessions/:id/handoff`, thử với Page thật. Đọc `docs/handoff-channels.md` trước khi làm tiếp.

**Vai trò:** Kỹ sư backend (tích hợp bên thứ ba + nghiệp vụ).
**Phụ thuộc:** T00, T01, T02.
**Sở hữu:** `packages/handoff/`, `packages/meta/`, `apps/api/src/modules/{handoff,meta}/`.
**Kết nối DB:** module `meta` của API dùng pool riêng qua `DATABASE_URL_WORKER` (role `app_worker`), vì `app_chat` không có quyền trên `meta_page_credentials`, `meta_webhook_events` và không được cập nhật `staff_members`. Các module khác của API vẫn dùng `app_chat`; không cấp thêm quyền cho `app_chat`.
**Đọc thêm:** tài liệu `design_doc\03_design_system.md`  mục 4.4, 4.5, 9 (toàn bộ), 10; tài liệu `design_doc\02_design_db.md`  bảng `staff_*`, `handoff_tickets`, `meta_*`.

## 1. Mục tiêu
Phần lõi của luồng "báo nhân viên qua Facebook Page (Messenger)": (a) tạo/gộp ticket đúng quy tắc, (b) client **gửi** tin qua Facebook Page API + quản lý Page token an toàn, (c) webhook **nhận** tin nhắn của nhân viên gửi vào Page (DANGKY, BATDAU, NHAN, XONG, DS, NGHI và nút bấm postback) với xác minh chữ ký, (d) logic nhận ticket **nguyên tử**. Worker gửi tin và leo thang là việc của **T11** (dùng thư viện bạn xuất ra).

## 2. QUY TẮC ĐỐI VỚI THÔNG TIN META (rất quan trọng)
Bạn **không được đoán** tên endpoint, tên trường webhook, cách ký, mã lỗi, giới hạn của Meta. Trước khi code: đọc tài liệu chính thức Meta (Messenger Platform: Send API, Webhooks, Messaging Policy/cửa sổ 24 giờ, Button template, Graph API error codes). Tạo `docs/meta-assumptions.md` ghi: từng chi tiết đã xác nhận (kèm link), từng chi tiết **chưa chắc** (đánh dấu ⚠), cách code xử lý. Mọi chi tiết đặc thù Meta nằm trong **một tệp hằng** (`meta-protocol.ts`) để sửa một chỗ (phiên bản Graph API lấy từ `META_GRAPH_VERSION`, địa chỉ gốc từ `META_GRAPH_BASE_URL`).

Gợi ý ban đầu từ tài liệu thiết kế (cần xác minh, theo tài liệu chính thức nếu khác và báo lại):
- Gửi: `POST https://graph.facebook.com/{version}/me/messages` với Page access token; `recipient.id` = PSID; `messaging_type: "RESPONSE"`; văn bản tối đa 2.000 ký tự.
- **Cửa sổ 24 giờ** kể từ tin cuối của nhân viên gửi tới Page; ngoài cửa sổ Meta trả lỗi (code 10, subcode 2018278/2534022). **Không** dùng message tag để lách (CONFIRMED_EVENT_UPDATE/ACCOUNT_UPDATE/POST_PURCHASE_UPDATE trả lỗi 100 từ 27/04/2026; HUMAN_AGENT cần App Review, không dùng cho thông báo nhân viên).
- Webhook: GET xác thực (`hub.mode=subscribe`, `hub.verify_token`, `hub.challenge` -> trả nguyên `hub.challenge`); POST có `X-Hub-Signature-256: sha256=<hex>` = HMAC-SHA256 trên **raw body** bằng App Secret; payload `object=page`, `entry[].messaging[]`; bỏ qua `message.is_echo`; trả 200 trong 5 giây.
- Meta ký trên payload dạng ký tự unicode đã escape: **dùng đúng byte nhận được**, test với tiếng Việt có dấu và emoji. Chữ ký **không có dấu thời gian** và Meta không công bố dải IP -> chống phát lại bằng `event_id` (`message.mid` hoặc khóa postback ghép từ sender+timestamp+payload).
- Ánh xạ lỗi: 10 -> `WINDOW_CLOSED`; 190 -> `TOKEN_INVALID`; 200 -> `PERMISSION`; 551/2018108 -> `USER_UNAVAILABLE`; 4/613 -> `RATE_LIMIT` (retryable); 5xx/timeout -> `UPSTREAM` (retryable); còn lại -> `INVALID`.
- Page token **không có refresh token xoay vòng** (token dài hạn hoặc System User token): chỉ kiểm tra sức khỏe định kỳ.
Nếu không xác minh được điểm nào ảnh hưởng thiết kế, DỪNG và hỏi teamlead.

## 3. Việc cần làm
### 3.1 `packages/handoff` — dịch vụ ticket (thuần logic + repository qua `Tx`)
`createTicket(tx, input): CreateTicketResult` (hợp đồng mục 6), quy tắc **theo thứ tự**:
1. `idempotency_key = sha256Hex(sessionId + '|' + normalize(question) + '|' + floor(now / 10 phút))` (`normalize` = chữ thường, bỏ dấu, gộp khoảng trắng). Đã tồn tại -> `outcome:'duplicate'` (trả ticket cũ), không ghi gì thêm.
2. Khách có ticket **mở** (`pending|notifying|sent|escalated`) tạo trong `HANDOFF_MERGE_WINDOW_MIN` (10) phút gần nhất -> `outcome:'merged'`: nối câu hỏi vào `summary` ("Câu hỏi thêm: ..."), tối đa 5 câu, cập nhật `updated_at`; nếu `priority` mới cao hơn (số nhỏ hơn) thì nâng; nếu ticket đã `acknowledged` thì **không** gộp (tạo ticket mới — nhân viên đang xử lý; gộp chỉ khi chưa ai nhận) **hoặc** thêm câu hỏi vào ghi chú — chọn một hướng, nêu trong báo cáo (khuyến nghị: tạo ticket mới ở trạng thái `pending` kèm tham chiếu ticket cũ trong `summary`).
3. Số ticket **tạo mới** của khách trong 60 phút >= `HANDOFF_MAX_PER_CUSTOMER_PER_HOUR` (3) -> `outcome:'rate_limited'` (không tạo; trả `ticketId:null`). Ghi log.
4. Ngược lại tạo `handoff_tickets` (`status='pending'`, `customer_snapshot` đã **làm sạch**: loại khóa `phone|email|*_enc|*_hash`, che PII trong giá trị chuỗi bằng `maskPii`), và `outbox_events` `handoff.notify` (`aggregate_type='handoff_tickets'`, `aggregate_id=ticketId`) **trong cùng `tx`**. `outcome:'created'`.
- Ghi chú: hàm **không** tự mở transaction; caller (chat) truyền `tx`. Có thêm `createTicketStandalone(db, input)` bọc `withTransaction` cho endpoint khách chủ động.

`HandoffRepository` + các thao tác trạng thái (**tất cả nguyên tử bằng một câu `UPDATE ... WHERE ... RETURNING`**, không `SELECT` rồi `UPDATE`):
- `acknowledge(ticketNo, staffId)`: `UPDATE handoff_tickets SET status='acknowledged', assigned_staff_id=$staff, acknowledged_at=now() WHERE ticket_no=$no AND assigned_staff_id IS NULL AND status IN ('sent','escalated','notifying','pending') RETURNING *`. Kết quả: `{ok:true, ticket}` | `{ok:false, reason:'not_found'|'already_taken'(kèm tên người nhận)|'already_resolved'}`.
- `resolve(ticketNo, staffId, note)`: chỉ người đã nhận (hoặc role `lead`/`admin`) đóng được; ghi `resolved_at`, `resolution_note` (cắt 500 ký tự, che PII); cập nhật `customers.lead_status='handed_over'` nếu `reason in (sales_ready, customer_request)`; `chat_sessions.status='handed_over'`? **Không** — phiên vẫn `active` (khách có thể tiếp tục chat).
- `listOpenForStaff(staffId)`: ticket `acknowledged` của nhân viên + ticket `sent|escalated` chưa ai nhận (thuộc dự án của ca trực).
- `markNotified`, `markFailed`, `scheduleRetry` (dùng ở T11).
- `findOnShiftStaff(projectId, at)`: nhân viên `is_active`, có `messenger_psid`, đang trong `staff_shifts` (`project_id IS NULL OR = projectId`) — **không** lọc cửa sổ 24 giờ ở đây; trả kèm `messenger_window_expires_at`. `selectRecipients(...)`: chọn tối đa 3 người có `messenger_window_expires_at > at + MESSENGER_MIN_REMAINING_MIN`, sắp theo ít ticket đang mở nhất.

### 3.2 `packages/meta`
- **`MessengerClient`** (hợp đồng) bản thật + `FakeMessengerClient`:
  - `sendText(pageToken, psid, text, signal)` và `sendButtons(pageToken, psid, text, buttons[], signal)` (button template: tối đa 3 nút, tiêu đề <= 20 ký tự, payload <= 1.000 ký tự — ⚠ xác minh). Cắt `text` theo giới hạn; timeout 8 giây (kết hợp `signal`). Ánh xạ lỗi -> `MessengerError { code: 'TOKEN_INVALID'|'WINDOW_CLOSED'|'USER_UNAVAILABLE'|'PERMISSION'|'RATE_LIMIT'|'UPSTREAM'|'INVALID', retryable }` theo bảng ở mục 2 (ghi vào assumptions). Không log token.
  - `getMe(pageToken)` / `debugToken` (dùng cho health-check).
  - `FakeMessengerClient`: lập trình kịch bản (thành công/lỗi theo lần gọi), ghi lại mọi tin gửi, mô phỏng cửa sổ 24 giờ đóng (theo đồng hồ giả) và token bị thu hồi.
- **`PageTokenService`**:
  - `getPageToken()`: đọc `meta_page_credentials` (giải mã `page_access_token_enc`); `status='invalid'` -> ném `MessengerError TOKEN_INVALID` ngay, không gọi Meta.
  - `withToken(fn)`: gọi `fn(pageToken)`; gặp `TOKEN_INVALID` -> đặt `status='invalid'`, phát cảnh báo (`MetricsSink`/log error), ném lỗi (**không** thử lại vô hạn; T11 sẽ chuyển kênh dự phòng).
  - `checkHealth()`: gọi `getMe`/`debugToken`, cập nhật `last_validated_at`, `token_expires_at` (nếu có); cảnh báo khi còn hạn <= 14 ngày hoặc không hợp lệ. Job 15 phút do T11 đăng ký; bạn chỉ xuất hàm.
  - Seed token: lệnh `pnpm meta:set-token` (đọc từ biến/stdin, mã hóa, ghi DB bằng role `app_worker`, `token_kind` = `page|system_user`) — không lưu token vào file/log.
- **Xác minh webhook** (`webhook-signature.ts`): hàm thuần `verifySignature(rawBody, headerValue, appSecret)` theo `X-Hub-Signature-256`; tách `sha256=`, so sánh bằng `crypto.timingSafeEqual` (kiểm tra độ dài trước). Test với vector do bạn tự dựng theo tài liệu, **gồm tiếng Việt có dấu và emoji**. Thêm `handleVerifyChallenge(query, verifyToken)` cho GET.
- **Phân tích sự kiện** (`event-parser.ts`): payload Meta -> mảng `InboundEvent`: `Text {eventId, psid, text, ts}` | `Postback {eventId, psid, payload, ts}` | `Ignored`. Bỏ `is_echo`, đọc nhận (delivery/read), reaction, đính kèm không phải văn bản -> `Ignored`, **nhưng** tin/nút của nhân viên vẫn làm mới cửa sổ 24 giờ (theo tài liệu, tin nhắn và nút bấm đều tính).
- **Bộ phân tích lệnh** (`command-parser.ts`): hàm thuần. Chuẩn hóa: chữ thường, bỏ dấu, trim, gộp khoảng trắng. Lệnh: `dangky <mã>` (mã 8 ký tự chữ-số, không phân biệt hoa thường); `batdau`; `nhan <số>` (chấp nhận `nhan#1042`, `nhận 1042`); `xong <số> [ghi chú]`; `ds`; `nghi`; postback `ACK:<số>` và `RENEW`; còn lại `unknown` (kèm gợi ý cú pháp). Số ticket là số nguyên dương <= 10 chữ số. Test với 30+ biến thể.
- **Dựng tin nhắn** (`message-builder.ts`): `buildTicketMessage(ticket, customer, opts)` trả **2 tin**: (1) tin chi tiết (tên khách, SĐT chỉ vì đây là kênh nội bộ, dự án, câu hỏi, tóm tắt) và (2) tin ngắn kèm nút "Nhận xử lý" (`ACK:<n>`) theo mẫu tài liệu `design_doc\03_design_system.md`  mục 9.4; giới hạn độ dài; **loại bỏ URL do khách nhập** (thay bằng `[liên kết đã ẩn]`). Thêm `buildEscalationMessage`, `buildAlreadyTakenMessage`, `buildListMessage`, `buildWindowReminder` (kèm nút "Gia hạn" = `RENEW`), `buildHelpMessage`, `buildLinkSuccessMessage`. Tiếng Việt có dấu, ngắn gọn, dễ đọc trên điện thoại. Hiển thị SĐT khách dạng dễ bấm gọi để nhân viên tự liên hệ; không chèn liên kết ngoài.

### 3.3 `apps/api/src/modules/meta` — Webhook
**`GET /webhooks/meta`**: xác thực đăng ký (`hub.verify_token` so sánh hằng thời gian với `META_VERIFY_TOKEN`; sai -> 403; đúng -> trả chuỗi `hub.challenge`).

**`POST /webhooks/meta`** (không guard JWT; **raw body** bắt buộc — cấu hình Fastify giữ buffer gốc):
1. Giới hạn kích thước (256 KB) và rate limit theo IP (ngưỡng cao).
2. `verifySignature` thất bại -> 401, log (không lộ body), tăng chỉ số `meta_webhook_invalid_signature`.
3. Với mỗi sự kiện: ghi `meta_webhook_events` (`INSERT ... ON CONFLICT (event_id) DO NOTHING`); trùng -> bỏ qua sự kiện đó (chống phát lại).
4. Trả **200 ngay** (< 5 giây), xử lý phần còn lại bất đồng bộ (lỗi xử lý ghi log + `processed=false`).
5. Xác định nhân viên theo `messenger_psid` trong `staff_members` (`is_active`). Không phải nhân viên: chỉ chấp nhận lệnh `DANGKY <mã>`; mọi thứ khác bỏ qua, log mức info, **không trả lời** (Page công khai, người lạ nhắn được).
6. **Liên kết nhân viên** `DANGKY <mã>`: tìm `staff_members` có `link_code_hash` khớp (so sánh hằng thời gian), `link_code_expires_at > now()`; thành công -> lưu `messenger_psid`, xóa mã (một lần dùng), xác nhận. Sai mã: tối đa 5 lần/giờ/PSID (Redis), vượt -> bỏ qua im lặng. Một PSID chỉ gắn với một nhân viên. Bạn viết luôn lệnh `pnpm ops:staff-link <staff_id>` (role `app_admin`): sinh mã 8 ký tự ngẫu nhiên, in ra màn hình một lần, chỉ lưu băm SHA-256, hết hạn 15 phút.
7. **Mỗi tin hoặc nút bấm của nhân viên** -> `last_messenger_interaction_at=now()`, `messenger_window_expires_at=now()+24h` (theo `MESSENGER_WINDOW_HOURS`), kể cả lệnh sai.
8. Thực thi lệnh qua `CommandService`, trả lời bằng `MessengerClient` (qua `withToken`):
   - `BATDAU`/`RENEW`: xác nhận, liệt kê ticket đang chờ (tối đa 5), nêu giờ hết cửa sổ.
   - `NHAN n` hoặc nút `ACK:n`: `acknowledge`; thành công -> gửi chi tiết đầy đủ + SĐT khách (giải mã lúc này, ghi `audit_logs` `action='view_phone'`); **nhắn các nhân viên khác** đã được thông báo (từ `notification_deliveries`): "Ticket #n đã được {tên} nhận"; `already_taken` -> nói rõ ai nhận; `not_found` -> báo.
   - `XONG n ghi chú`: `resolve`, xác nhận. `DS`: ticket của mình (<= 10 dòng).
   - `NGHI`: đặt `staff_shifts.ends_at = now()` cho ca đang chạy của nhân viên và xác nhận.
   - `unknown`: gợi ý cú pháp (**giới hạn 1 tin gợi ý/phút/nhân viên**).
9. Sau khi xử lý: `meta_webhook_events.processed=true`.
- Mọi hành động nhạy cảm (liên kết, xem SĐT, nhận, đóng) ghi `audit_logs`.

### 3.4 `apps/api/src/modules/handoff` — endpoint khách chủ động
`POST /v1/sessions/:id/handoff` (JwtGuard + rate limit 3/giờ/phiên): body `{note?: <=300}`; tạo ticket `customer_request` qua `createTicketStandalone` (question = note đã che PII hoặc "Khách yêu cầu gặp tư vấn viên"), ghi 1 tin `assistant` (`HUMAN_REQUEST_REPLY`) vào phiên, trả `{ticket_no?, message}`. `rate_limited` -> vẫn trả thông điệp thân thiện.

## 4. Test bắt buộc
- **createTicket:** tạo mới (rollback tx -> không còn ticket lẫn outbox); trùng idempotency; gộp trong 10 phút (nâng priority); không gộp khi đã `acknowledged` theo hướng bạn chọn; rate limit khi đủ 3; `snapshot` sạch PII.
- **acknowledge nguyên tử:** 20 lời gọi đồng thời -> đúng **1** `ok:true` (Postgres local thật qua `@app/test-infra`); `already_taken` trả đúng tên; ticket `resolved` -> `already_resolved`.
- **resolve:** người không phải chủ ticket bị từ chối (trừ lead/admin); ghi chú bị che PII.
- **selectRecipients:** ngoài ca không chọn; cửa sổ còn < `MESSENGER_MIN_REMAINING_MIN` (5 phút) không chọn; tối đa 3; ưu tiên người ít việc.
- **Page token:** `TOKEN_INVALID` khi gửi -> `status='invalid'`, cảnh báo, ném lỗi, **không** vòng lặp; sau khi invalid, lần gọi sau không gọi Meta; `checkHealth` cập nhật `last_validated_at`; token trong DB là bản mã (không có chuỗi token rõ).
- **Chữ ký:** hợp lệ; sai; thiếu header/thiếu tiền tố `sha256=`; thân bị sửa 1 byte; thân có tiếng Việt + emoji; độ dài khác; dùng `timingSafeEqual`, không so `===`.
- **Quyền DB:** chạy toàn bộ luồng webhook bằng đúng role `app_worker` (không dùng superuser trong test) -> mọi lệnh thành công.
- **GET handshake:** token đúng -> trả challenge; sai -> 403.
- **Webhook:** sai chữ ký -> 401 và không ghi gì; sự kiện trùng (cùng `mid`) -> xử lý 1 lần; `is_echo` bị bỏ qua; người lạ nhắn lệnh (trừ `DANGKY` hợp lệ) -> không chạy, không phản hồi; `DANGKY` đúng/sai/hết hạn/dùng lại/vượt 5 lần; nhân viên nhắn mọi lệnh -> hành vi đúng và cập nhật cửa sổ 24 giờ; nút `ACK:n` hoạt động như `NHAN n`; `NHAN` đồng thời từ hai nhân viên -> một người được; `NHAN` thành công ghi `audit_logs`; lệnh sai chỉ gợi ý 1 lần/phút.
- **Parser lệnh:** bảng >= 30 ca (có dấu/không dấu/hoa thường/dư khoảng trắng/`#`/số quá lớn/âm/mã DANGKY sai độ dài/postback).
- **Message builder:** mỗi tin < 2.000 ký tự khi câu hỏi 5.000 ký tự; URL của khách bị ẩn; tin có nút đúng cấu trúc (<= 3 nút, tiêu đề <= 20 ký tự); không có email khách ngoài kênh nội bộ.
- **Endpoint handoff khách:** tạo ticket, giới hạn tốc độ, không lộ ticket phiên khác.

## 5. Tiêu chí hoàn thành (DoD)
- [ ] Toàn bộ test qua; độ phủ >= 85% cho `packages/handoff` và `packages/meta`.
- [ ] `docs/meta-assumptions.md` đầy đủ, mọi điểm ⚠ liệt kê rõ; **không** hằng số Meta nằm rải rác ngoài `meta-protocol.ts`.
- [ ] Không có token/SĐT/email rõ trong log, DB (ngoài cột mã hóa), `customer_snapshot` hay `meta_webhook_events.payload` (nội dung tin nhân viên chấp nhận được; che SĐT khách nếu có).
- [ ] `docs/meta-setup.md`: các bước tạo ứng dụng/Page, nạp token, khai báo webhook, đăng ký trường `messages` và `messaging_postbacks`, và cách thử webhook trên máy local qua đường hầm HTTPS (`cloudflared`/`ngrok` cài trực tiếp).
- [ ] `packages/handoff/README.md` và `packages/meta/README.md`: API công khai, sơ đồ trạng thái ticket, cách thêm lệnh mới.
- [ ] T11 có thể import: `HandoffRepository`, `selectRecipients`, `buildTicketMessage`, `PageTokenService.withToken/checkHealth`, `MessengerClient`, `FakeMessengerClient`.

## 6. Không làm
Không viết job gửi/leo thang/nhắc/health-check định kỳ (T11). Không gọi Meta trong đường găng của chat. Không gửi tin Messenger cho khách. Không dùng message tag để gửi ngoài cửa sổ 24 giờ. Không lưu token rõ.

## 7. Cạm bẫy
- `SELECT` rồi `UPDATE` khi nhận ticket -> hai người cùng "thắng".
- Parse JSON rồi mới tính chữ ký (sai); dùng **raw body**; re-serialize làm hỏng chữ ký với ký tự tiếng Việt/emoji.
- Quên rằng nhân viên nhắn bất kỳ tin/nút nào cũng làm mới cửa sổ 24 giờ -> cập nhật cả với lệnh sai/`unknown`.
- Không bỏ `is_echo` -> hệ thống xử lý chính tin do Page gửi, gây vòng lặp.
- Trả lời người lạ -> bị spam/lộ hệ thống; chỉ `DANGKY` được xử lý.
- Tên người nhận ticket lộ cho người ngoài ca: chỉ gửi trong kênh nhân viên.
- Chữ ký không có dấu thời gian: bắt buộc dựa `event_id` để chống phát lại.

## 8. Báo cáo & dừng hỏi
Theo mẫu chung. Thêm: bảng "chi tiết Meta đã xác nhận / chưa xác nhận ⚠", hướng bạn chọn cho gộp ticket đã `acknowledged`.
