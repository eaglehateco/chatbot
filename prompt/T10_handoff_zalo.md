# T10 - Dịch vụ Handoff (ticket) và tích hợp Zalo OA (client, token, webhook, lệnh)

**Vai trò:** Kỹ sư backend (tích hợp bên thứ ba + nghiệp vụ).
**Phụ thuộc:** T00, T01, T02.
**Sở hữu:** `packages/handoff/`, `packages/zalo/`, `apps/api/src/modules/{handoff,zalo}/`.
**Đọc thêm:** tài liệu 03 mục 4.4, 4.5, 9 (toàn bộ), 10; tài liệu 02 bảng `staff_*`, `handoff_tickets`, `zalo_*`.

## 1. Mục tiêu
Phần lõi của luồng "báo nhân viên qua Zalo OA": (a) tạo/gộp ticket đúng quy tắc, (b) Zalo client + quản lý token an toàn, (c) webhook nhận lệnh nhân viên (BATDAU, NHAN, XONG, DS, NGHI) với xác minh chữ ký, (d) logic nhận ticket **nguyên tử**. Worker gửi tin và leo thang là việc của **T11** (dùng thư viện bạn xuất ra).

## 2. QUY TẮC ĐỐI VỚI THÔNG TIN ZALO (rất quan trọng)
Bạn **không được đoán** tên endpoint, tên sự kiện webhook, cách ký, thời hạn token, cấu trúc payload của Zalo. Trước khi code: đọc tài liệu chính thức Zalo OA (gửi tin tư vấn, làm mới access token, webhook, xác thực chữ ký sự kiện). Tạo `docs/zalo-assumptions.md` ghi: từng chi tiết đã xác nhận (kèm link tài liệu), từng chi tiết **chưa chắc** (đánh dấu ⚠), cách code đang xử lý. Mọi chi tiết đặc thù Zalo phải nằm trong **một tệp cấu hình/hằng** (`zalo-protocol.ts`) để sửa một chỗ. Gợi ý ban đầu từ tài liệu thiết kế (cần xác minh): gửi tin tư vấn qua `https://openapi.zalo.me/v3.0/oa/message/cs`, văn bản tối đa 2.000 ký tự, chỉ gửi miễn phí trong 48 giờ kể từ tương tác cuối của người nhận, header chữ ký sự kiện có thể là `X-ZEvent-Signature`. **Nếu tài liệu chính thức khác, theo tài liệu chính thức và báo lại.** Nếu không xác minh được điểm nào ảnh hưởng thiết kế, DỪNG và hỏi teamlead.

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
- `findOnShiftStaff(projectId, at)`: nhân viên `is_active`, có `zalo_user_id`, đang trong `staff_shifts` (`project_id IS NULL OR = projectId`) — **không** lọc cửa sổ 48 giờ ở đây; trả kèm `zalo_window_expires_at`. `selectRecipients(...)`: chọn tối đa 3 người có `zalo_window_expires_at > at + ZALO_MIN_REMAINING_MIN`, sắp theo ít ticket đang mở nhất.

### 3.2 `packages/zalo`
- **`ZaloClient`** (hợp đồng) bản thật + `FakeZaloClient`:
  - `sendText(accessToken, userId, text, signal)`: cắt `text` còn <= giới hạn Zalo, timeout 8 giây (kết hợp `signal`). Ánh xạ lỗi -> `ZaloError { code: 'TOKEN_EXPIRED'|'WINDOW_CLOSED'|'RATE_LIMIT'|'UPSTREAM'|'INVALID', retryable }` dựa **đúng** mã lỗi trong tài liệu Zalo (ghi bảng ánh xạ trong assumptions). Không log token.
  - `refresh(appId, appSecret, refreshToken, signal)`.
  - `FakeZaloClient`: lập trình kịch bản (thành công/lỗi theo lần gọi), ghi lại mọi tin gửi, mô phỏng token hết hạn, cửa sổ 48 giờ đóng.
- **`ZaloTokenService`**: 
  - `getAccessToken()`: đọc `zalo_oa_credentials` (giải mã `access_token_enc`); nếu còn hạn > 10 phút -> trả; ngược lại refresh.
  - `refreshLocked()`: **khóa phân tán** (Redis `SET NX PX` có token sở hữu, nhả bằng Lua; dự phòng `pg_advisory_lock` khi Redis lỗi); sau khi giữ khóa **đọc lại** credentials (người khác có thể vừa refresh) rồi mới gọi Zalo nếu vẫn cần; ghi cặp token mới **trong một transaction** (mã hóa, `key_version`, `refreshed_at`, hạn); nhả khóa (finally). Refresh token **xoay vòng**: lỗi giữa chừng không được làm mất token mới (ghi DB trước khi trả).
  - `withToken(fn)`: gọi `fn(accessToken)`; gặp `TOKEN_EXPIRED` -> refresh **đúng 1 lần** rồi thử lại.
  - Phát cảnh báo (`MetricsSink`/log error) khi refresh thất bại hoặc refresh token sắp hết hạn (<= 14 ngày).
  - Seed token ban đầu: lệnh `pnpm zalo:set-tokens` (đọc từ biến/stdin, mã hóa, ghi DB) — không lưu token vào file/log.
- **Xác minh webhook** (`webhook-signature.ts`): hàm thuần `verifySignature(rawBody, headers, secret, clock)` theo **đúng cơ chế tài liệu Zalo**, so sánh bằng `crypto.timingSafeEqual`, kiểm tra dấu thời gian nếu payload có (±5 phút). Test với vector mẫu **do bạn tự dựng theo tài liệu** (nêu cách dựng trong assumptions).
- **Phân tích sự kiện** (`event-parser.ts`): chuyển payload Zalo -> `InboundText {eventId, zaloUserId, text, ts}` hoặc `Ignored`. Chỉ xử lý sự kiện tin nhắn văn bản từ người dùng tới OA (tên sự kiện đúng tài liệu); các sự kiện khác (theo dõi, bỏ theo dõi, ảnh...) -> `Ignored` nhưng **vẫn** cập nhật tương tác nếu là tin từ nhân viên (nếu loại sự kiện đó làm mới cửa sổ 48 giờ theo tài liệu).
- **Bộ phân tích lệnh** (`command-parser.ts`): hàm thuần. Chuẩn hóa: chữ thường, bỏ dấu, trim, gộp khoảng trắng. Lệnh: `batdau`; `nhan <số>` (chấp nhận `nhan#1042`, `nhận 1042`); `xong <số> [ghi chú]`; `ds`; `nghi`; còn lại `unknown` (kèm gợi ý cú pháp). Số ticket phải là số nguyên dương <= 10 chữ số. Có test với 30+ biến thể.
- **Dựng tin nhắn** (`message-builder.ts`): `buildTicketMessage(ticket, customer {fullName, phoneE164?, ...}, opts)` theo mẫu tài liệu 03 mục 9.3; giới hạn độ dài; **loại bỏ URL do khách nhập** (thay bằng `[liên kết đã ẩn]`) trong câu hỏi/tóm tắt; liên kết nhanh `https://zalo.me/<số không dấu +>` chỉ sinh từ SĐT đã chuẩn hóa (ghi ⚠ trong assumptions: kiểm tra định dạng thực tế). Thêm `buildEscalationMessage`, `buildAlreadyTakenMessage`, `buildListMessage`, `buildWindowReminder`, `buildHelpMessage`. Tiếng Việt có dấu, ngắn gọn, dễ đọc trên điện thoại.

### 3.3 `apps/api/src/modules/zalo` — Webhook
`POST /webhooks/zalo` (không guard JWT; **raw body** bắt buộc — cấu hình Fastify để giữ buffer gốc):
1. Giới hạn kích thước (64 KB) và rate limit theo IP (ngưỡng cao).
2. `verifySignature` thất bại -> 401, log (không lộ body), tăng chỉ số `zalo_webhook_invalid_signature`.
3. Ghi `zalo_events` (`INSERT ... ON CONFLICT (event_id) DO NOTHING`); trùng -> trả 200, dừng.
4. Trả **200 ngay**, xử lý phần còn lại bất đồng bộ (không chặn phản hồi; lỗi xử lý ghi log + `processed=false`).
5. Xác định nhân viên theo `zalo_user_id` trong `staff_members` (`is_active`). Không phải nhân viên -> bỏ qua, ghi log mức info (không trả lời để tránh spam người lạ).
6. **Mỗi tin của nhân viên** -> `last_zalo_interaction_at=now()`, `zalo_window_expires_at=now()+48h` (cửa sổ tính theo `ZALO_WINDOW_HOURS`).
7. Thực thi lệnh qua `CommandService`, trả lời nhân viên bằng `ZaloClient.sendText` (qua `withToken`): 
   - `BATDAU`: xác nhận, liệt kê ticket đang chờ (tối đa 5), gợi ý cú pháp.
   - `NHAN n`: `acknowledge`; thành công -> gửi chi tiết đầy đủ + SĐT khách (giải mã lúc này, ghi `audit_logs` `action='view_phone'`, `actor_id=staffId`, `entity_id=ticketId`); và **nhắn các nhân viên khác** cùng nhận thông báo: "Ticket #n đã được {tên} nhận" (cần danh sách người đã được thông báo từ `notification_deliveries`); `already_taken` -> nói rõ ai đã nhận; `not_found` -> báo.
   - `XONG n ghi chú`: `resolve`, xác nhận.
   - `DS`: danh sách ticket của mình (<= 10 dòng).
   - `NGHI`: đánh dấu kết thúc ca sớm (đặt `staff_shifts.ends_at = now()` cho ca đang chạy của nhân viên đó) và xác nhận.
   - `unknown`: gợi ý cú pháp (**giới hạn 1 tin gợi ý/phút/nhân viên** để không bị vòng lặp nếu hai bên tự động trả lời).
8. Sau khi xử lý: `zalo_events.processed=true`.
- Mọi hành động nhạy cảm (xem SĐT, nhận, đóng) ghi `audit_logs`.

### 3.4 `apps/api/src/modules/handoff` — endpoint khách chủ động
`POST /v1/sessions/:id/handoff` (JwtGuard + rate limit 3/giờ/phiên): body `{note?: <=300}`; tạo ticket `customer_request` qua `createTicketStandalone` (question = note đã che PII hoặc "Khách yêu cầu gặp tư vấn viên"), ghi 1 tin `assistant` (`HUMAN_REQUEST_REPLY`) vào phiên, trả `{ticket_no?, message}`. `rate_limited` -> vẫn trả thông điệp thân thiện.

## 4. Test bắt buộc
- **createTicket:** tạo mới (kiểm tra `outbox_events` cùng transaction: rollback tx -> không còn ticket lẫn outbox); trùng idempotency; gộp trong 10 phút (nâng priority); không gộp khi đã `acknowledged` theo hướng bạn chọn; rate limit khi đủ 3; `snapshot` sạch PII (nhồi SĐT/email vào input -> bị loại/che).
- **acknowledge nguyên tử:** 20 lời gọi đồng thời cho cùng ticket -> đúng **1** `ok:true` (Testcontainers thật); `already_taken` trả đúng tên; ticket đã `resolved` -> `already_resolved`.
- **resolve:** người không phải chủ ticket bị từ chối (trừ lead/admin); ghi chú bị che PII.
- **selectRecipients:** ngoài ca không chọn; cửa sổ còn < 5 phút không chọn; tối đa 3; ưu tiên người ít việc.
- **Token:** hai tiến trình (hai instance service) refresh đồng thời -> `FakeZaloClient.refresh` được gọi **1** lần, cả hai nhận token hợp lệ; refresh lỗi giữa chừng không mất token cũ; `TOKEN_EXPIRED` khi gửi -> refresh 1 lần -> gửi lại -> thành công; vẫn lỗi -> ném lỗi (không lặp vô hạn); token trong DB là bản mã (không có chuỗi token rõ).
- **Chữ ký:** hợp lệ; sai; thiếu header; thân thư bị sửa 1 byte; dấu thời gian quá cũ; so sánh hằng thời gian (kiểm tra bằng việc dùng `timingSafeEqual`, không so `===`).
- **Webhook:** sai chữ ký -> 401 và không ghi gì; sự kiện trùng -> 200 và xử lý 1 lần; người lạ nhắn -> không lệnh nào chạy, không phản hồi; nhân viên nhắn mọi lệnh -> hành vi đúng và cập nhật cửa sổ 48 giờ; `NHAN` đồng thời từ hai nhân viên -> một người được, người kia nhận "đã có người nhận"; `NHAN` thành công ghi `audit_logs`; lệnh sai chỉ gợi ý 1 lần/phút.
- **Parser lệnh:** bảng >= 30 ca (có dấu/không dấu/hoa thường/dư khoảng trắng/`#`/số quá lớn/âm).
- **Message builder:** tin < 2.000 ký tự khi câu hỏi 5.000 ký tự; URL của khách bị ẩn; không chứa SĐT ở tin gửi cho **người ngoài** (chỉ tin "NHAN thành công" và tin thông báo ban đầu cho nhân viên có SĐT — kiểm tra đúng kênh); không có email.
- **Endpoint handoff khách:** tạo ticket, giới hạn tốc độ, không lộ `ticket` của phiên khác.

## 5. Tiêu chí hoàn thành (DoD)
- [ ] Toàn bộ test qua; độ phủ >= 85% cho `packages/handoff` và `packages/zalo`.
- [ ] `docs/zalo-assumptions.md` đầy đủ, mọi điểm ⚠ liệt kê rõ; **không** hằng số Zalo nằm rải rác ngoài `zalo-protocol.ts`.
- [ ] Không có token/SĐT/email rõ trong log, DB (ngoài cột mã hóa), `customer_snapshot` hay `zalo_events.payload` (nếu payload chứa nội dung tin của nhân viên thì chấp nhận; **nhưng** che SĐT khách nếu có).
- [ ] `packages/handoff/README.md` và `packages/zalo/README.md`: API công khai, sơ đồ trạng thái ticket, cách thêm lệnh mới.
- [ ] T11 có thể import: `HandoffRepository`, `selectRecipients`, `buildTicketMessage`, `ZaloTokenService.withToken`, `ZaloClient`, `FakeZaloClient`.

## 6. Không làm
Không viết job gửi/leo thang/nhắc (T11). Không gọi Zalo trong đường găng của chat. Không gửi tin Zalo cho khách. Không lưu token rõ.

## 7. Cạm bẫy
- `SELECT` rồi `UPDATE` khi nhận ticket -> hai người cùng "thắng".
- Parse JSON rồi mới tính chữ ký (sai); phải dùng **raw body**.
- Quên rằng nhân viên nhắn bất kỳ tin nào cũng làm mới cửa sổ 48 giờ -> cập nhật cả với lệnh sai/`unknown`.
- Hai bên (OA tự động trả lời <-> hệ thống) tạo vòng lặp tin nhắn: giới hạn gợi ý.
- Tên người nhận ticket lộ cho người ngoài ca: chỉ gửi trong kênh nhân viên.
- Refresh token xoay vòng: ghi DB **trước** khi bỏ khóa.

## 8. Báo cáo & dừng hỏi
Theo mẫu chung. Thêm: bảng "chi tiết Zalo đã xác nhận / chưa xác nhận ⚠", hướng bạn chọn cho gộp ticket đã `acknowledged`.
