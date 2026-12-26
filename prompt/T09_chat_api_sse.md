# T09 - API Chat (SSE), lưu hội thoại, hồ sơ khách và chấm điểm lead, tóm tắt phiên

**Vai trò:** Kỹ sư backend.
**Phụ thuộc:** T00, T06 (`JwtGuard`, `@RateLimit`, SiteGuard), T08 (`Orchestrator` — dùng Fake/Stub đến khi xong), T10 (`HandoffService.createTicket` — dùng stub đến khi xong), T02.
**Sở hữu:** `apps/api/src/modules/chat/`, `apps/api/src/modules/profile/`, `apps/worker/src/jobs/summarize/`.
**Đọc thêm:** tài liệu `design_doc\03_design_system.md`  mục 4.3, 4.4, 5.7, 5.8, 8.3, 8.4; tài liệu `design_doc\01_plan.md`  mục 7.3 (tiêu chí thời gian).

## 1. Mục tiêu
Endpoint `POST /v1/chat/messages` nhận tin nhắn, gọi Orchestrator, **lưu mọi thứ đúng và nguyên tử**, tạo ticket khi cần, và trả kết quả qua **SSE** — luôn có phản hồi cho khách **trước 20 giây** dù hạ tầng lỗi.

## 2. Việc cần làm
### 2.1 Endpoint và quy trình xử lý
`POST /v1/chat/messages` (JwtGuard + SiteGuard + `@RateLimit` 10/phút & 200/giờ theo phiên, 60/phút theo IP). Body zod `ChatMessageRequestSchema`: `{session_id, client_msg_id (uuid), message}`; `message` trim, 1..1.000 ký tự (dài hơn -> 413 `MESSAGE_TOO_LONG`, rỗng -> 400). `session_id` phải khớp JWT.
Thứ tự:
1. `const startedAt = clock.now(); deadlineAt = startedAt + CHAT_DEADLINE_MS (18.000)`; tạo `AbortController` hủy tại `deadlineAt`; mở SSE ngay (gửi `event: meta`).
2. **Idempotency theo `client_msg_id`** (schema chưa có cột riêng nên dùng Redis; **không tự sửa schema**): khóa `chatmsg:{sessionId}:{clientMsgId}` -> trạng thái `processing` (TTL 60s) hoặc `done` + `final` payload (TTL 10 phút). Gửi lại khi `done` -> phát lại `final` đã lưu, **không** gọi AI; khi `processing` -> 409 `DUPLICATE_MESSAGE`. Redis lỗi -> dùng bộ nhớ tiến trình (ghi cảnh báo); đề xuất trong báo cáo thêm cột `client_msg_id` + unique index.
3. Nạp ngữ cảnh (1-2 truy vấn): phiên (phải `active`), khách (tên, `profile`), site (`project_ids`, `llm_config`, `prompt_id`, `handoff_config`), `HISTORY_TURNS` tin gần nhất (user/assistant), `summary`. Khách đã `anonymized_at` -> 403.
4. **Lưu tin khách ngay** (giao dịch riêng, trước khi gọi AI) để không mất câu hỏi nếu tiến trình chết; `role='user'`. Cập nhật `message_count`, `last_active_at`.
5. Phát `event: status {"stage":"searching"}` rồi gọi `orchestrator.handle(...)` với `signal` hạn chót. **Lưới an toàn:** bọc `Promise.race` với bộ hẹn `deadlineAt + 500ms`; nếu Orchestrator không trả kịp, coi là `handoff(timeout)` với `TIMEOUT_REPLY`.
6. **Ánh xạ kết quả -> lưu + ticket trong MỘT transaction** (`db.withTransaction`):
   - `answer`: ghi `assistant` message (`content`, `intent`, `answerable=true`, `source_chunk_ids` = các id **hợp lệ dạng uuid**, `retrieval`, `guardrail_flags`, `llm_provider`, `llm_model`, `prompt_id`, `tokens_in/out`, `latency_ms`, `trace_id`). Cập nhật hồ sơ + điểm lead (2.3). Nếu `needsHuman`: `createTicket` — `intent='book_visit'` -> reason `sales_ready` priority 1; ngược lại `customer_request` priority 2 (priority 1 nếu lead đã `hot`).
   - `handoff`: ghi `assistant` message = `fixedReply`, `answerable=false`, `handoff_reason`; `createTicket(tx, {reason, question: tin khách đã che PII, summary, snapshot...})`; đặt `chat_sessions.status` **giữ `active`** (phiên vẫn chat tiếp được). `snapshot` gồm: tên, `profile` đã làm sạch, `lead_score`, `project_name`, 3 câu hỏi gần nhất đã che PII, `source_url` — **KHÔNG** SĐT/email. `summary` lấy `chat_sessions.summary` hoặc 5 lượt gần nhất rút gọn <= 600 ký tự.
   - `out_of_scope`: ghi `assistant` message, **không** ticket, `answerable=true` (đã xử lý đúng).
   - Kết quả `createTicket.outcome`: `created|merged|duplicate` bình thường; `rate_limited` -> vẫn trả `fixedReply` bình thường, ghi `guardrail_flags += ['ticket_rate_limited']`; **không** báo lỗi cho khách.
7. Sau transaction (ngoài đường găng): nếu `message_count > 12` và chưa tóm tắt trong 6 tin gần nhất -> INSERT `outbox_events` `session.summarize` (có thể nằm trong transaction ở bước 6 cho nguyên tử — **hãy đặt trong transaction**).
8. **Stream về client** — chỉ sau khi bước 6 commit thành công:
   - `event: delta` chia câu trả lời thành các đoạn ~40-80 ký tự theo ranh giới từ/câu, mỗi đoạn cách nhau tối đa 20-30 ms (cấu hình; **tổng thời gian stream <= 1,5 giây**; nếu còn < 3 giây tới hạn chót thì gửi một đoạn duy nhất).
   - `event: final` với `{ answerable, handoff: boolean, ticket_no?, suggested_next_question?, message_id, source_count }`. `ticket_no` chỉ khi `created|merged|duplicate` và có số.
   - Đóng luồng. Lưu `final` vào Redis (idempotency).
   - Nếu client ngắt kết nối giữa chừng: **vẫn hoàn tất xử lý và lưu**, chỉ dừng ghi ra socket.
9. **Heartbeat:** gửi dòng bình luận `: ping` mỗi 10 giây trong lúc chờ (kể cả lúc Orchestrator đang chạy).

### 2.2 Lỗi và độ bền
- DB lỗi khi lưu (bước 6): thử lại **1 lần** ngắn; vẫn lỗi -> gửi `event: error {code:'INTERNAL'}` + vẫn phát một câu `TECH_ERROR_REPLY` dạng `final` (`handoff:false`) và log mức error; khách không bao giờ thấy màn hình trống. (Ticket có thể mất trong tình huống DB sập — ghi rõ rủi ro trong báo cáo; mọi trường hợp khác phải có ticket.)
- `AppError` từ guard/validate trả **trước khi** mở SSE bằng JSON lỗi chuẩn (HTTP đúng mã). Lỗi sau khi mở SSE -> `event: error`.
- Mọi đường dẫn đều kết thúc luồng SSE và giải phóng khóa idempotency `processing` (dùng `finally`).
- Log mỗi request một dòng tổng kết JSON: `trace_id, site_id, session_id, intent, kind, latency_ms, tokens, handoff_reason, outcome_ticket` (không nội dung chat).
- Chỉ số (`MetricsSink`): thời gian từng bước, thời gian hiện chữ đầu tiên, số lần chạm hạn chót, handoff theo lý do.

### 2.3 Hồ sơ nhu cầu và chấm điểm lead (`modules/profile`)
- `mergeProfile(oldProfile, updates)`: gộp **không ghi đè bằng giá trị rỗng**; giá trị mới hợp lệ thay giá trị cũ; lưu lịch sử thay đổi ngân sách tối đa 5 mục trong `_history` (để nhân viên thấy khách đổi ý). Kẹp/kiểm tra theo `ProfileUpdatesSchema`.
- `computeLeadScore(profile, signals)` là **hàm thuần** (không dùng LLM), tính **lại từ trạng thái** mỗi lần (không cộng dồn -> không đếm đôi): `budget` +15, `bedrooms hoặc loại căn` +10, `purpose` +10, `preferred_area/dự án` +10, `timeline <= 3 tháng` +20 (phân tích chuỗi: "tháng này", "quý này", "3 tháng", "trong năm"... bảng quy tắc có test), `asked_price_or_payment` +10, `asked_visit_or_human` +25, `has_both_phone_and_email` +5, `message_count >= 5` +5; trần 100. `signals` ghi trong `customers.profile._signals` và cập nhật từ `intent` (`price_policy` -> asked_price..., `book_visit|human_request` -> asked_visit...).
- Trạng thái: `< 20` `new`, `20-59` `engaged`, `>= 60` `hot`; **không hạ** từ `hot`, và không đụng `handed_over/closed`. Khi lần đầu lên `hot` -> log + chỉ số `lead_hot_total` (và T10/T11 có thể ưu tiên ticket).
- Kiểm tra trong test: bảng điểm đúng, không đếm đôi khi gọi 2 lần, không hạ hạng.

### 2.4 Tóm tắt phiên (worker `jobs/summarize/`)
- Handler `session.summarize` (đăng ký vào runner của T04): lấy các tin chưa tóm tắt + `summary` cũ, gọi LLM (dùng `ResilientLlm` từ `packages/llm`) với prompt tóm tắt tiếng Việt <= 600 ký tự, **chỉ** nêu nhu cầu khách, căn đã quan tâm, câu hỏi còn treo, cam kết đã nói; **không** SĐT/email (che trước khi gửi và sau khi nhận). Ghi `summary`, `summary_updated_at`. Hạn chót 20 giây, lỗi -> retry theo runner, không ảnh hưởng chat.
- Đầu ra của tóm tắt không được thêm dữ kiện dự án mới (prompt nhấn mạnh; có test với Fake rằng prompt chứa lệnh đó).

### 2.5 Lịch sử (đã có ở T06) — chỉ bổ sung
- `GET /v1/sessions/:id/messages` trả thêm `ticket_no` cho tin có ticket (join `handoff_tickets.message_id`). Việc này nằm trong T06; bạn chỉ cần cung cấp hàm truy vấn nếu T06 yêu cầu (phối hợp qua báo cáo, không sửa file của T06).

## 3. Test bắt buộc (`@app/test-infra` + Fake Orchestrator + Fake Handoff)
- **Luồng thường:** câu hỏi -> SSE có thứ tự `meta`, `status`, `delta`*, `final`; DB có 2 tin nhắn, `source_chunk_ids` đúng; `tokens`, `latency_ms` được ghi.
- **Handoff:** Orchestrator trả `handoff` -> 2 tin, `answerable=false`, đúng **một** lệnh `createTicket` với `question` đã che PII và `snapshot` **không có** SĐT/email (kiểm tra bằng quét chuỗi).
- **Nguyên tử:** `createTicket` ném lỗi -> **không** có tin assistant trong DB (rollback), khách nhận `TECH_ERROR_REPLY`; tin của khách vẫn được lưu.
- **Idempotency:** gửi 2 lần cùng `client_msg_id`: lần 2 không gọi Orchestrator, nhận lại `final` giống; gửi đồng thời -> 1 cái 409.
- **Hạn chót:** Orchestrator giả treo -> khách nhận `final` với `TIMEOUT_REPLY` trong <= 18,8 giây thời gian giả (dùng fake timers), có ticket `timeout`.
- **Ngắt kết nối:** client đóng socket giữa chừng -> dữ liệu vẫn được lưu, không lỗi chưa bắt.
- **Rate limit** 11 tin/phút -> 429.
- **Phiên đóng/anonymized/khác phiên** -> lỗi đúng.
- **Tin 1.001 ký tự** -> 413; tin rỗng -> 400.
- **Hồ sơ/lead:** `profile_updates` gộp đúng; điểm không đếm đôi; không hạ hạng; `needsHuman` + `book_visit` -> ticket `sales_ready`.
- **Tóm tắt:** tin thứ 13 sinh `session.summarize`; handler ghi `summary`; prompt gửi LLM đã che PII.
- **SSE định dạng:** parse bằng client thật (fetch stream) trong test; mỗi sự kiện đúng `event:`/`data:` JSON hợp lệ; header `X-Accel-Buffering: no`, `Cache-Control: no-cache`.
- **Hiệu năng:** đo thời gian xử lý ngoài Orchestrator (nạp ngữ cảnh + lưu) < 150 ms p95 trên DB thử.

## 4. Tiêu chí hoàn thành (DoD)
- [ ] Mọi test ở mục 3 qua; độ phủ >= 85%.
- [ ] Không đường nào kết thúc mà khách không nhận `final` hoặc `error` (có test "fuzz" nhỏ: ngẫu nhiên lỗi ở các bước).
- [ ] Không có SĐT/email trong log, `snapshot`, prompt tóm tắt (có test quét).
- [ ] `modules/chat/README.md`: sơ đồ tuần tự, danh sách sự kiện SSE, bảng ánh xạ kết quả -> DB -> ticket.
- [ ] Đề xuất (chưa tự làm) migration cho `client_msg_id`.

## 5. Không làm
Không viết prompt/AI (T08). Không gửi Messenger (T11). Không sửa schema. Không đợi gửi Messenger trong đường găng của chat.

## 6. Cạm bẫy
- Gọi AI trước khi lưu tin khách: mất câu hỏi khi lỗi.
- Stream từng chữ **trước** validator (đã bị cấm: `delta` chỉ sau commit).
- Khóa idempotency kẹt `processing` khi lỗi (thiếu `finally`).
- Reverse proxy đệm SSE -> client chỉ nhận cuối cùng (header `X-Accel-Buffering`).
- `Promise.race` không hủy phần thua: luôn `abort()` controller.
- Tính điểm lead cộng dồn mỗi lượt.

## 7. Báo cáo & dừng hỏi
Theo mẫu chung. Thêm: đo p50/p95 thời gian xử lý ngoài AI; đề xuất migration `client_msg_id`.
