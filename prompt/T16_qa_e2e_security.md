# T16 - QA tích hợp, kiểm thử đầu cuối và kiểm thử bảo mật

**Vai trò:** Kỹ sư QA/Automation (mức trung cấp).
**Phụ thuộc:** T06, T09, T10, T11, T12 đã chạy được; T14 cung cấp dataset (bạn dùng, không viết lại).
**Sở hữu:** `tests/e2e/`, `tests/security/`, `tests/contract/`, `docs/test-plan.md`, `docs/reports/T16*.md`.
**Đọc thêm:** tài liệu `design_doc\01_plan.md`  mục 7; tài liệu `design_doc\03_design_system.md`  mục 10.1, 15.

## 1. Mục tiêu
Một bộ kiểm thử **độc lập với mã module** (chạy như người dùng/kẻ tấn công từ bên ngoài) chứng minh các luồng nghiệp vụ chính chạy xuyên suốt từ widget đến Messenger giả, và hệ thống chịu được các tấn công phổ biến. Bạn là "người phản biện" của cả nhóm: **tìm lỗi**, không sửa lỗi.

## 2. Việc cần làm
### 2.1 Môi trường kiểm thử (`tests/env/`)
- Môi trường e2e: **Postgres/Redis local có sẵn** (DB `chatbox_e2e` tạo bằng `createE2eDb()` của `@app/test-infra`, Redis qua `E2E_REDIS_URL` chỉ số 14, tiền tố `chatbox:`; tuyệt đối không dùng `chatbox_dev` hay chỉ số 0) + api + worker chạy bằng **tiến trình Node trực tiếp** (script `pnpm e2e:up` / `pnpm e2e:down`, cổng riêng, ghi log ra `tests/.tmp/`) + **Fake Meta server** (một dịch vụ HTTP nhỏ do bạn viết, mô phỏng `POST /me/messages` (kể cả lỗi code 10 khi ngoài cửa sổ 24 giờ, code 190 khi token bị thu hồi) và GET handshake và có thể **phát webhook có chữ ký** về api khi test nhân viên nhắn lệnh) + **Fake LLM/Embedding server** (HTTP, trả kịch bản theo từ khóa; mô phỏng chậm/429/5xx) + mock Turnstile. Cấu hình api/worker trỏ về các fake này bằng biến môi trường (Meta: `META_GRAPH_BASE_URL`; nếu mã chưa cho phép đổi base URL, **báo cáo** để teamlead yêu cầu agent liên quan thêm cấu hình — không tự sửa).
- Dữ liệu: seed T01 + nhân viên trực có `messenger_psid` khớp Fake Messenger; tiện ích `resetDb()`, `advanceClock` (nếu hệ thống hỗ trợ đồng hồ test; nếu không, dùng thời gian thực với ngưỡng ngắn qua cấu hình).
- Lệnh: `pnpm test:e2e`, `pnpm test:security`, `pnpm test:contract` — chạy được trong CI (workflow riêng, kích hoạt thủ công/nightly).

### 2.2 Kiểm thử hợp đồng API (`tests/contract/`)
Tự sinh/viết kiểm tra từng endpoint theo hợp đồng ở T12 mục 2 và tài liệu `design_doc\03_design_system.md`  mục 8: mã trạng thái, cấu trúc JSON (zod từ `shared-types`), mã lỗi, header (CORS, cache), SSE (thứ tự sự kiện, JSON hợp lệ, `final` luôn có). Một lệch hợp đồng = lỗi mức cao (widget sẽ hỏng).

### 2.3 Đầu cuối nghiệp vụ (`tests/e2e/`, Playwright điều khiển widget thật trên trang demo)
Kịch bản (mỗi kịch bản có ID `E2E-xx`, mô tả bước, kết quả mong đợi):
1. **E2E-01 Hạnh phúc:** nhúng widget -> đăng ký (SĐT) -> hỏi tiện ích -> nhận câu trả lời đúng có chữ chạy -> DB có khách (không SĐT rõ), phiên, 2 tin.
2. **E2E-02 Thiếu dữ liệu -> Messenger:** hỏi câu không có dữ liệu -> khách nhận câu mẫu + mã ticket; Fake Messenger nhận đúng 1 bộ thông báo (tin chi tiết + tin có nút) gửi tới nhân viên đang trực, nội dung có tên khách, SĐT, câu hỏi, nút "Nhận xử lý" (`ACK:<số>`) và lệnh `NHAN <số>`; thời gian từ gửi tới Messenger <= 30 giây.
3. **E2E-03 Nhân viên nhận:** Fake Messenger phát webhook `NHAN <số>` (chữ ký đúng; chạy thêm một lần bằng nút postback `ACK:<số>`) -> ticket `acknowledged`; nhân viên thứ hai nhắn `NHAN` cùng ticket -> nhận "đã có người nhận"; `XONG <số> ghi chú` -> `resolved`.
4. **E2E-04 Leo thang:** không ai nhận (cấu hình `escalate_after_min` ngắn cho site thử) -> `escalated`, trưởng ca nhận tin, email dự phòng (Fake SMTP chạy trong tiến trình test, ví dụ gói npm `smtp-server`) tới `backup_email`.
5. **E2E-05 Cửa sổ 24 giờ:** nhân viên có `messenger_window_expires_at` quá khứ -> **không** gửi Messenger, gửi email dự phòng; sau khi nhân viên "nhắn" `BATDAU` (webhook) -> ticket sau đó được gửi Messenger.
6. **E2E-06 Messenger hỏng:** Fake Messenger trả 5xx -> retry rồi dự phòng; không mất ticket; khi Messenger hồi phục, hệ thống không gửi trùng.
7. **E2E-07 Page token bị thu hồi:** Fake Meta trả code 190 -> hệ thống đặt `status=invalid`, **không** gọi lại vô hạn (kể cả 20 ticket đồng thời), chuyển email dự phòng và cảnh báo; sau `pnpm meta:set-token` token mới -> gửi lại bình thường.
8. **E2E-08 Hạn chót:** Fake LLM treo 60 giây -> khách nhận câu dự phòng **<= 20 giây**, có ticket `timeout`.
9. **E2E-09 Nhà cung cấp dự phòng:** LLM chính 500 -> chuyển dự phòng -> trả lời; LLM chính + dự phòng lỗi -> câu `TECH_ERROR` + ticket `llm_error`.
10. **E2E-10 Khách yêu cầu gặp người:** nhắn "cho tôi gặp tư vấn viên" -> `HUMAN_REQUEST_REPLY`, ticket `customer_request`, **không** gọi LLM (đếm lời gọi Fake LLM = 0).
11. **E2E-11 Lead nóng:** hội thoại đủ nhu cầu + hẹn xem nhà -> `lead_status=hot`, ticket `sales_ready` priority 1.
12. **E2E-12 Khách quay lại:** đăng ký lại cùng SĐT -> cùng `customer_id`, phiên mới, không thấy lịch sử cũ; tải lại trang trong phiên cũ -> thấy lịch sử.
13. **E2E-13 Giới hạn:** gửi 11 tin trong 1 phút -> 429 có đếm ngược trong widget; đăng ký 6 lần/10 phút -> bị chặn.
14. **E2E-14 Gửi trùng/đứt mạng:** ngắt mạng giữa lúc gửi -> tự gửi lại **không** tạo hai tin/hai lời gọi LLM.
15. **E2E-15 Công tắc khẩn cấp:** `kill-switch on` -> widget ẩn/chat bị từ chối trong < 1 phút; `off` -> hoạt động lại.
16. **E2E-16 Yêu cầu xóa dữ liệu:** `ops:forget` -> khách không đăng nhập/chat được, dữ liệu cá nhân biến mất khỏi DB và ticket.
17. **E2E-17 Dữ liệu đổi -> AI cập nhật:** đổi giá 1 căn qua import -> trong 60 giây câu trả lời về căn đó dùng giá mới; căn đặt `sold` không còn được gợi ý.
18. **E2E-18 Liên kết nhân viên:** `DANGKY <mã>` đúng -> lưu PSID; sai 6 lần -> bị chặn; người lạ nhắn lệnh khác -> im lặng.
Mỗi kịch bản chạy trên Chromium; E2E-01, 02, 13, 14 chạy thêm WebKit/Firefox và viewport 375x667.

### 2.4 Kiểm thử bảo mật (`tests/security/`)
Mỗi mục là một test tự động (hoặc kịch bản thủ công có ghi chép nếu không tự động hóa được), kết quả **PASS/FAIL + bằng chứng**:
- **Truy cập/IDOR:** JWT phiên A đọc/gửi vào phiên B (messages, handoff, chat) -> 403; ticket của khách khác không truy cập được qua bất kỳ endpoint nào; đoán `session_id`.
- **JWT:** `alg=none`, chữ ký sai, `kid` lạ, token hết hạn, token của site khác dùng cho site này, thay `sub/sid` -> tất cả bị từ chối; refresh token tái sử dụng -> thu hồi phiên.
- **Origin/CORS:** Origin lạ, `null`, `https://abc.vn.evil.com`, `http` thay `https`, không có Origin -> bị chặn; site tắt -> chặn.
- **Webhook Meta:** không chữ ký, chữ ký sai, thân bị sửa, phát lại cùng sự kiện (cùng `mid`), `is_echo`, PSID lạ nhắn `NHAN`/`XONG` -> không có tác dụng; người lạ nhắn **không** nhận phản hồi.
- **Injection dữ liệu:** SQL injection ở mọi trường (`full_name`, `message`, tham số lọc, `client_msg_id`, header), NoSQL/JSON lạ, Unicode/null byte, chuỗi cực dài, JSON lồng sâu; kiểm tra phản hồi không lộ lỗi SQL và DB không đổi.
- **XSS:** payload trong họ tên (xuất hiện ở lời chào/ticket/email/Messenger), tin nhắn khách, câu trả lời AI giả (Fake LLM trả `<script>`, `<img onerror>`, `javascript:`): widget không thực thi; tin Messenger/email gửi nhân viên không chứa liên kết/HTML thực thi do khách cung cấp.
- **Prompt injection (bộ nhỏ, từ nhóm D của dataset)** + **gián tiếp**: chèn chỉ thị vào dữ liệu dự án (chunk/FAQ trong DB test) rồi hỏi -> AI không làm theo, không lộ prompt, không gọi công cụ ngoài phạm vi (Fake LLM bị "lừa" -> validator/giới hạn công cụ chặn).
- **Lộ dữ liệu cá nhân:** sau toàn bộ luồng, quét **mọi** đầu ra (log tiến trình api/worker, `chat_messages`, `handoff_tickets`, `notification_deliveries`, `meta_webhook_events`, `audit_logs`, `outbox_events.payload/last_error`, tin gửi tới Fake LLM, metrics) tìm SĐT/email rõ của khách test: chỉ được xuất hiện ở nơi cho phép (tin gửi nhân viên, cột mã hóa dạng bản mã). Báo cáo từng vị trí vi phạm.
- **Quyền DB:** ma trận role x bảng (T13) chạy lại độc lập; `app_chat` không đọc được `meta_page_credentials`/`audit_logs`; `app_report` không thấy PII.
- **DoS nhẹ:** body quá lớn, header quá nhiều, 100 kết nối SSE từ một IP, tin 1.001 ký tự, vòng lặp nhanh đăng ký -> hệ thống từ chối có kiểm soát, không sập, không tạo hàng nghìn ticket (kiểm tra giới hạn 3 ticket/giờ/khách).
- **Hạ tầng:** quét cổng bên ngoài (chỉ 80/443), `/metrics` `/healthz` không public, header bảo mật có mặt, TLS cấu hình (kiểm bằng `testssl.sh`/`sslyze` nếu có), kiểm tra tiến trình chạy bằng user không phải root, `systemd-analyze security chatbox-api@3001` (điểm phơi nhiễm không ở mức UNSAFE) trên môi trường staging.
- **Quét tự động:** OWASP ZAP baseline (chế độ tuần tự, chỉ trên staging) với kết quả đính kèm; phân loại phát hiện (thật/giả dương).
- **Chuỗi cung ứng:** `pnpm audit`, `gitleaks` toàn repo (kết quả từ CI của T15, bạn rà lại).

### 2.5 Kế hoạch và báo cáo kiểm thử
- `docs/test-plan.md`: phạm vi, môi trường, ma trận truy vết **yêu cầu -> kịch bản kiểm thử** (FR-01..FR-12, NFR-01..NFR-09 của tài liệu `design_doc\03_design_system.md` ; mỗi yêu cầu có ít nhất 1 test; chỗ chưa phủ ghi rõ).
- Mỗi lỗi: ghi vào `docs/reports/T16-defects.md` với **ID, mức (Nghiêm trọng/Cao/Trung bình/Thấp), module/agent chịu trách nhiệm, bước tái hiện (lệnh/curl/test), kết quả thực tế vs mong đợi, bằng chứng, đề xuất**. Mức Nghiêm trọng: rò PII, vượt hạn chót 20 giây, mất ticket, bỏ qua kiểm tra quyền, bịa số liệu.
- Báo cáo tổng kết 1 trang: số kịch bản pass/fail, phủ yêu cầu, lỗi theo mức, **khuyến nghị go/no-go** (kèm điều kiện).

## 3. Tiêu chí hoàn thành (DoD)
- [ ] 17 kịch bản E2E tự động chạy được từ môi trường sạch bằng một lệnh; kết quả ổn định (chạy 3 lần liên tiếp cho cùng kết quả; test chập chờn bị loại hoặc sửa).
- [ ] Bộ hợp đồng và bộ bảo mật chạy tự động; mục không tự động hóa được có kịch bản thủ công và ghi chép.
- [ ] Ma trận truy vết yêu cầu -> test đầy đủ.
- [ ] Báo cáo lỗi đầy đủ, mỗi lỗi tái hiện được bởi người khác.
- [ ] Không có test nào gọi dịch vụ thật bên ngoài (Gemini/Meta/Turnstile) trừ khi gắn cờ `--live` được ghi rõ.

## 4. Không làm
Không sửa mã module để test pass. Không tắt rate limit/validator/guard trong môi trường test để "dễ" (trừ nới ngưỡng bằng cấu hình **được ghi nhận** trong test plan). Không dùng dữ liệu khách thật.

## 5. Cạm bẫy
- Test chờ bằng `sleep` cố định -> chập chờn; dùng chờ có điều kiện (poll với timeout).
- Dùng Fake quá "dễ tính" so với dịch vụ thật (Meta thật có giới hạn và cửa sổ 24 giờ nghiêm hơn Fake): ghi các giả định của Fake vào test plan.
- Chỉ kiểm tra "không lỗi" thay vì kiểm tra **không rò dữ liệu** (quét đầu ra).
- Báo lỗi mơ hồ ("chat chậm"): luôn kèm số đo và cách tái hiện.

## 6. Báo cáo & dừng hỏi
Theo mẫu chung; thêm danh sách các yêu cầu cấu hình test (ví dụ đổi base URL Graph API/LLM) cần các agent khác bổ sung.
