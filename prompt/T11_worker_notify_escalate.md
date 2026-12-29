# T11 - Worker: gửi thông báo Messenger, leo thang, nhắc gia hạn cửa sổ 24 giờ, kênh dự phòng

> **Trạng thái 29/12/2026:** mục 2.1 `handoff.notify` đã làm cho Messenger và Zalo Bot. **Còn lại:** leo thang, nhắc gia hạn 24 giờ, kiểm tra Page token, kênh dự phòng email/Telegram. Đọc `docs/handoff-channels.md` trước khi làm tiếp.

**Vai trò:** Kỹ sư backend (xử lý nền, độ tin cậy).
**Phụ thuộc:** T04 (outbox runner), T10 (`packages/handoff`, `packages/meta`), T02. Lưu ý: worker import các package này, **không** import `apps/api`.
**Sở hữu:** `apps/worker/src/jobs/{notify,escalate,reminder,token-health}/`, `apps/worker/src/notifiers/`.
**Đọc thêm:** tài liệu `design_doc\03_design_system.md`  mục 4.5, 9.3-9.7, 11.3, 12; tài liệu `design_doc\01_plan.md`  mục 9.

## 1. Mục tiêu
Mỗi ticket được báo tới nhân viên đang trực **trong 30 giây** khi còn cửa sổ 24 giờ; không ai nhận thì **leo thang**; Messenger hỏng thì **chuyển kênh dự phòng**; **không bao giờ mất ticket**.

## 2. Việc cần làm
### 2.1 Handler `handoff.notify` (đăng ký vào runner T04)
Đầu vào: sự kiện outbox `aggregate_id = ticketId`. Quy trình (handler **idempotent**, có thể chạy lại):
1. Đọc ticket + khách + dự án + site. Ticket đã `acknowledged|resolved` -> hoàn thành, không gửi. `status` `pending|failed(retry)` -> đặt `notifying`.
2. `findOnShiftStaff` + `selectRecipients` (T10): tối đa 3 người có cửa sổ còn > 5 phút.
3. **Không có ai đủ điều kiện** (không có người trực, hoặc mọi cửa sổ đã đóng) -> **không** thử Messenger; gửi kênh dự phòng (2.4) tới nhân viên trong ca (hoặc trưởng ca nếu không ai trực), nội dung nhắc nhắn `BATDAU` cho Page trên Messenger; ghi `notification_deliveries` (`channel` đúng); ticket -> `sent` (đánh dấu `summary`/log "qua kênh dự phòng") và **lên lịch leo thang** như bình thường. Phát cảnh báo (chỉ số `messenger_no_eligible_staff_total`).
4. Có người nhận: giải mã SĐT khách **đúng lúc gửi** (T02), ghi `audit_logs` (`action='decrypt_phone_for_notify'`), dựng tin bằng `buildTicketMessage`, gửi từng người qua `PageTokenService.withToken` + `MessengerClient`: tin 1 (chi tiết) bằng `sendText`, sau đó tin 2 (nút "Nhận xử lý") bằng `sendButtons`; tin 1 thành công mà tin 2 lỗi vẫn tính là **đã báo** (tin 1 phải ghi sẵn cú pháp `NHAN <số>`), không gửi lại tin 1 (song song tối đa 3, timeout 8 giây mỗi lần, tôn trọng backoff). Ghi `notification_deliveries` cho **mỗi** người (`sent` + `external_msg_id` của tin 1, hoặc `failed` + `error_code`). SĐT rõ chỉ tồn tại trong biến cục bộ, **không** log, không lưu.
5. Kết quả: có >= 1 gửi thành công -> ticket `sent`, `first_notified_at` (nếu chưa có), `attempts+1`; tạo sự kiện `handoff.escalate` với `next_attempt_at = now() + escalate_after` (đọc `sites.handoff_config`: `escalate_after_min` giờ làm việc mặc định 5, `escalate_after_min_off_hours` mặc định 15; giờ làm việc theo `handoff_config.business_hours` (mặc định T2-T6 8:00-18:00, múi giờ Asia/Ho_Chi_Minh); dùng thư viện thời gian có múi giờ, **có test**).
   - **Mọi** lần gửi Messenger đều lỗi: phân loại lỗi (`MessengerError.retryable`): `WINDOW_CLOSED` -> đánh dấu nhân viên đó `messenger_window_expires_at = now()` (đã đóng) và thử kênh dự phòng ngay; `TOKEN_INVALID` (mã 190) -> `withToken` đã đặt `status=invalid`: **không retry**, chuyển dự phòng ngay + cảnh báo nghiêm trọng `meta_token_invalid`; `USER_UNAVAILABLE`/`PERMISSION` -> không retry, dự phòng; `RATE_LIMIT/UPSTREAM` -> ném lỗi để runner retry với backoff **10s, 30s, 2m, 10m, 30m** (cấu hình theo loại sự kiện); sau `attempts >= 5` lỗi Messenger -> **kênh dự phòng** + ticket `sent` (qua dự phòng) + cảnh báo `messenger_send_failed_total`. Nếu cả dự phòng cũng lỗi -> ném lỗi để retry; quá `max_attempts` -> ticket `failed` + cảnh báo nghiêm trọng (cần quản trị can thiệp).
6. Chạy lại handler không được gửi **trùng** cho cùng (ticket, nhân viên) khi đã có `notification_deliveries.status='sent'` trong 10 phút gần nhất (kiểm tra trước khi gửi).

### 2.2 Handler `handoff.escalate`
- Đến hạn: nếu ticket vẫn `sent|escalated` và `assigned_staff_id IS NULL` -> `UPDATE ... SET status='escalated', escalated_at=now() WHERE status IN ('sent') AND assigned_staff_id IS NULL` (nguyên tử). Gửi `buildEscalationMessage` tới: mọi nhân viên role `lead` đang trực (hoặc `lead` còn cửa sổ), + tất cả nhân viên trong ca một lần nữa (nhắc), + email dự phòng tới `backup_email` của trưởng ca. Chỉ leo thang **một lần**; mỗi 15 phút sau đó nhắc lại tối đa 3 lần (chỉ tới trưởng ca) rồi dừng và phát cảnh báo `ticket_unacknowledged_total`.
- Ticket đã `acknowledged|resolved` khi đến hạn -> hoàn thành, không làm gì.

### 2.3 Job nhắc gia hạn cửa sổ (`reminder/`)
Định kỳ mỗi 10 phút (job lặp có khóa: dùng `INSERT ... ON CONFLICT` vào bảng/khóa Redis để chỉ một worker chạy): nhân viên đang trong ca có `messenger_window_expires_at` trong khoảng (now, now+6h] và chưa được nhắc trong 4 giờ qua -> gửi `buildWindowReminder` ("Hãy nhắn BATDAU hoặc bấm nút "Gia hạn" để gia hạn cửa sổ 24 giờ..."). Lưu mốc đã nhắc ở Redis (khóa `chatbox:winremind:{staffId}`, TTL 4h). Cửa sổ đã đóng -> nhắc qua email/Telegram dự phòng (một lần/ca). Nhân viên không có ca -> không nhắc.

### 2.3b Job kiểm tra Page token (`token-health/`)
Mỗi 15 phút (cùng cơ chế khóa như 2.3) gọi `PageTokenService.checkHealth()` của T10. Token không hợp lệ hoặc còn hạn <= 14 ngày -> phát chỉ số/cảnh báo và gửi email dự phòng cho trưởng ca/quản trị (tối đa 1 lần/ngày). Khi token đã `invalid`, mọi ticket mới đi thẳng kênh dự phòng cho tới khi `pnpm meta:set-token` nạp token mới.

### 2.4 Kênh dự phòng (`notifiers/`)
- `EmailNotifier` (SMTP qua `nodemailer`, cấu hình `SMTP_URL`), `TelegramNotifier` (tùy chọn, bật khi có cấu hình; tra tài liệu Telegram Bot API chính thức, **không** đoán endpoint), `MessengerNotifier` (bọc `MessengerClient`), tất cả cài `Notifier` (hợp đồng). Có `FakeNotifier`.
- Email: tiêu đề `[Ticket #n] Cần tư vấn - {dự án}`, nội dung tương tự tin Messenger (có SĐT vì kênh nội bộ) + hướng dẫn nhắn `NHAN n` trên Messenger hoặc "trả lời bằng cách liên hệ khách". **Chống lộ**: email chỉ gửi tới `backup_email` của nhân viên/trưởng ca đã đăng ký; không bao giờ tới địa chỉ do khách cung cấp.
- Timeout 10 giây; retry theo runner; không log nội dung email.

### 2.5 Giám sát và an toàn
- Chỉ số qua `MetricsSink`: số tin gửi thành công/thất bại theo kênh, thời gian từ `ticket.created_at` đến `first_notified_at` (histogram), ticket tồn đọng theo trạng thái, số lần leo thang, nhân viên đang trực không còn cửa sổ.
- Bảng quan sát `docs/worker-handoff-ops.md`: các trạng thái ticket, cách xử lý ticket `failed`, cách gửi lại thủ công (`pnpm worker:renotify <ticketNo>`), cách đổi người trực.
- Lệnh vận hành `pnpm worker:renotify <ticketNo>` (tạo lại sự kiện `handoff.notify`, ghi `audit_logs`).

## 3. Test bắt buộc (`@app/test-infra` + FakeMessengerClient + FakeNotifier + Clock giả)
- **Đường thẳng:** tạo ticket (qua `createTicket`) -> chạy runner -> nhân viên đang trực nhận đúng 1 bộ thông báo (tin chi tiết có SĐT + tin có nút `ACK:<số>`), `notification_deliveries` đúng, ticket `sent`, sự kiện `handoff.escalate` được lên lịch đúng giờ (giờ làm việc và ngoài giờ).
- **Chọn người:** nhân viên ngoài ca/cửa sổ < 5 phút/không `is_active` không nhận; tối đa 3 người.
- **Không có ai đủ điều kiện:** gửi email dự phòng, ticket `sent`, vẫn leo thang được.
- **Messenger lỗi:** 429 -> retry theo backoff đúng; 5 lần lỗi -> chuyển dự phòng; `WINDOW_CLOSED` -> đóng cửa sổ nhân viên + dự phòng ngay; `TOKEN_INVALID` -> không retry, `status=invalid`, dự phòng ngay; cả hai kênh lỗi -> `failed` sau `max_attempts` + cảnh báo.
- **Idempotent:** chạy `handoff.notify` hai lần -> mỗi nhân viên nhận đúng 1 bộ thông báo; tin 1 thành công, tin 2 lỗi -> không gửi lại tin 1.
- **Nhận trước khi leo thang:** nhân viên `NHAN` (dùng `acknowledge`) trước hạn -> `handoff.escalate` không làm gì.
- **Leo thang:** quá hạn không ai nhận -> `escalated`, tin tới trưởng ca + email, **chỉ một lần**, sau đó nhắc tối đa 3 lần.
- **Nhắc cửa sổ:** đúng người, đúng thời điểm (Clock giả), không nhắc lặp trong 4 giờ, nhân viên ngoài ca không bị nhắc.
- **Kiểm tra token:** Fake trả mã 190 -> `status=invalid`, cảnh báo 1 lần/ngày, ticket mới đi kênh dự phòng; nạp token mới -> gửi Messenger trở lại.
- **Không rò PII:** quét log/`last_error`/`notification_deliveries.error_message` sau mọi ca lỗi: không có SĐT/email/token. SĐT chỉ có trong nội dung tin gửi cho nhân viên (FakeMessengerClient ghi lại để so).
- **Múi giờ:** tính giờ làm việc đúng ở ranh giới 18:00 và chuyển ngày, thứ Bảy/Chủ nhật.
- **Tải nhỏ:** 200 ticket cùng lúc -> hết hàng đợi < 60 giây với Fake, không gửi trùng, không vượt giới hạn song song.
- **Độ trễ mục tiêu:** từ tạo ticket đến gửi (Fake) < 5 giây trong điều kiện bình thường (đo bằng runner poll 1 giây).

## 4. Tiêu chí hoàn thành (DoD)
- [ ] Mọi test ở mục 3 qua; độ phủ >= 85%.
- [ ] Không kịch bản nào làm ticket **biến mất** hoặc kẹt ở `pending/notifying` vô thời hạn (có test "chaos": ngẫu nhiên ném lỗi ở mỗi bước, kết thúc ticket phải ở trạng thái cuối hợp lệ hoặc còn sự kiện chờ).
- [ ] Tài liệu vận hành `docs/worker-handoff-ops.md`.
- [ ] Không đụng `packages/*` ngoài việc **đọc**; cần đổi -> đề xuất cho T10.

## 5. Không làm
Không viết webhook/lệnh (T10). Không sửa quy tắc tạo/gộp ticket. Không gửi tin Messenger cho khách. Không dùng email do khách nhập.

## 6. Cạm bẫy
- Gửi Messenger ngay trong transaction chat (cấm; đây chính là lý do có outbox).
- `INSERT` sự kiện leo thang trước khi gửi thành công -> leo thang cho ticket chưa báo ai.
- Quên múi giờ (server UTC) khiến "giờ làm việc" lệch 7 tiếng.
- Retry vô hạn khi `WINDOW_CLOSED` (không phải lỗi tạm): phải đóng cửa sổ + dự phòng.
- Nhắc cửa sổ gửi cho người vừa hết ca.

## 7. Báo cáo & dừng hỏi
Theo mẫu chung. Thêm: bảng thời gian đo thực tế (tạo ticket -> gửi); danh sách cảnh báo/chỉ số đã phát.
