# T12 - Widget nhúng (Preact + Shadow DOM)

**Vai trò:** Kỹ sư frontend.
**Phụ thuộc:** T00 (khung widget, shared-types: zod schema và kiểu SSE). Phát triển song song bằng **máy chủ giả (mock)** theo hợp đồng API; ghép với API thật sau khi T06/T09 xong.
**Sở hữu:** `apps/widget/` (toàn bộ), `apps/widget/mock-server/`, `apps/widget/demo/`.
**Đọc thêm:** tài liệu `design_doc\03_design_system.md`  mục 7, 8; tài liệu `design_doc\01_plan.md`  mục 1.2.

## 1. Mục tiêu
Widget chạy trên website thật chỉ với 1 thẻ `<script>`, **không xung đột CSS/JS** với website chủ, an toàn (không XSS), nhẹ (< 60 KB gzip), dùng tốt trên điện thoại, và thể hiện đúng luồng: đăng ký -> chat -> nhận câu trả lời / thông báo chuyển tư vấn viên.

## 2. Hợp đồng API cần dùng (đã chốt)
- `GET /v1/widget/config` (header `X-Site-Key`) -> `{ site_name, widget_config: {primary_color, logo_url, greeting, position, assistant_name, ...}, consent: {version, text}, turnstile_site_key }`.
- `POST /v1/leads` body `{full_name, phone?, email?, consent:true, consent_version, turnstile_token, source_url, utm, project_hint?}` -> `{session_id, access_token, expires_in, greeting, history: []}` + cookie làm mới HttpOnly.
- `POST /v1/sessions/:id/token` (cookie) -> `{access_token, expires_in}`.
- `GET /v1/sessions/:id/messages?limit=&before=` -> `{items:[{id, role, content, created_at, ticket_no?}], next_before?}`.
- `POST /v1/chat/messages` body `{session_id, client_msg_id, message}` -> **SSE**: `meta {message_id, trace_id}`, `status {stage}`, `delta {text}`*, `final {answerable, handoff, ticket_no?, suggested_next_question?, message_id, source_count}`, `error {code, message}`; dòng bình luận `: ping`.
- `POST /v1/sessions/:id/handoff` body `{note?}` -> `{ticket_no?, message}`.
- Lỗi: `{error:{code, message, trace_id}}` với mã `TOKEN_EXPIRED, TOKEN_INVALID, RATE_LIMITED (Retry-After), MESSAGE_TOO_LONG, SITE_DISABLED, ORIGIN_NOT_ALLOWED, VALIDATION_ERROR, DUPLICATE_MESSAGE, AI_UNAVAILABLE`.
Dùng `zod` schema từ `shared-types` để validate phản hồi (phản hồi lạ -> trạng thái lỗi thân thiện, không crash).

## 3. Việc cần làm
### 3.1 Loader và cách nhúng
- `<script src=".../chat.js" data-site-key="..." [data-project] [data-position] [data-lang] async>`. Loader nhỏ (< 3 KB) đọc `document.currentScript` (có dự phòng quét `script[data-site-key]`), tạo **một** host element (`div#rechat-host`, chống nhúng 2 lần), `attachShadow({mode:'open'})`, nạp bundle chính (cùng file hoặc `chat.<hash>.js`). **Toàn bộ CSS nằm trong shadow root** (inline `<style>`), reset CSS riêng, không rò ra ngoài; không dùng biến toàn cục ngoài `window.REChat`.
- `window.REChat`: `open()`, `close()`, `identify({full_name?, phone?, email?})` (chỉ **điền sẵn** form; không bỏ qua đăng ký), `on(event, cb)`; phát `CustomEvent` `rechat:lead`, `rechat:open`, `rechat:handoff` trên `window` (payload **không** chứa SĐT/email).
- Build Vite: một file IIFE, minify, `target` ES2019, kiểm tra kích thước trong CI (script `pnpm size` thất bại nếu > 60 KB gzip).

### 3.2 Màn hình và trạng thái
`closed -> form -> chat -> waiting -> chat | handoff | error` (tài liệu `design_doc\03_design_system.md`  mục 7.2).
- **Nút mở chat**: tròn, góc `bottom-right` mặc định, `aria-label`, có badge khi có tin mới lúc đang đóng.
- **Form đăng ký**: Họ tên (bắt buộc), SĐT, Email; "ít nhất một trong SĐT/email" kiểm tra tại chỗ, thông báo lỗi tiếng Việt cạnh ô; ô đồng ý **không tích sẵn** với nội dung từ `consent.text` (hiển thị dưới dạng văn bản, liên kết cho phép http/https); dòng nói rõ "Trợ lý là AI, câu hỏi có thể được chuyển cho tư vấn viên". Turnstile: nhúng widget chống bot theo **tài liệu chính thức của Cloudflare** khi có `turnstile_site_key` (nạp script từ miền chính thức một lần; kiểm tra CSP của trang chủ có thể chặn -> hiển thị thông báo thân thiện + gửi lỗi `captcha_unavailable` vào `rechat:error`). Nút gửi bị khóa khi đang gửi (chống nhấp đúp).
- **Khung chat**: danh sách tin (khách bên phải, trợ lý bên trái), thời gian tương đối, tự cuộn xuống khi có tin mới **trừ khi** khách đang cuộn lên đọc (hiện nút "Tin mới"), ô nhập đa dòng (Enter gửi, Shift+Enter xuống dòng), bộ đếm ký tự khi > 800/1.000, **giới hạn 1.000 ký tự** (chặn ở ô nhập), nút "Gặp tư vấn viên", nút gợi ý nhanh (từ `suggested_next_question`, bấm là gửi), nút "Thu nhỏ".
- **Đang chờ (`waiting`)**: hiệu ứng "đang soạn câu trả lời" ngay sau khi gửi; **không** hiện chữ giả. Khi nhận `delta` -> nối chữ vào bong bóng trợ lý (hiệu ứng chữ chạy). Khóa ô nhập đến khi có `final` hoặc `error`. Nếu quá **25 giây** không có `final` (hệ thống nên đã trả trước 20 giây) -> thông báo "Hệ thống đang bận" + nút thử lại (dùng cùng `client_msg_id`).
- **`final.handoff = true`**: hiển thị thẻ nhỏ "Đã chuyển câu hỏi cho tư vấn viên (mã #{ticket_no})" dưới tin; ô nhập **vẫn dùng được**.
- **Lỗi:** từng mã lỗi có thông điệp thân thiện tiếng Việt (bảng ánh xạ trong `i18n/vi.ts`); `RATE_LIMITED` hiển thị đếm ngược theo `Retry-After`; `SITE_DISABLED` ẩn widget; `TOKEN_EXPIRED` tự gọi làm mới **một lần** rồi gửi lại; làm mới thất bại -> quay về form (phiên mới).
- Mất mạng (`navigator.onLine`/lỗi fetch): banner "Mất kết nối", tin chưa gửi được giữ lại, tự thử lại khi có mạng (cùng `client_msg_id`, không gửi trùng).

### 3.3 SSE qua `fetch`
- Đọc `ReadableStream` thủ công (cần header `Authorization`, nên không dùng `EventSource`), parser SSE chuẩn: nhiều dòng `data:`, dòng trống kết thúc sự kiện, bỏ qua bình luận `: ping`, xử lý chunk cắt giữa dòng/ký tự UTF-8 (dùng `TextDecoder` với `stream:true`). Validate từng sự kiện bằng zod.
- `AbortController` cho mỗi yêu cầu; đóng widget/chuyển phiên thì hủy.
- Kết nối đứt giữa chừng: hỏi lại bằng `GET messages` để xem tin trợ lý đã được lưu chưa (theo `client_msg_id`/thời gian), tránh gửi lại không cần thiết.

### 3.4 An toàn nội dung (bắt buộc)
- Hiển thị tin trợ lý bằng **trình dựng markdown tối giản tự viết hoặc thư viện nhỏ đã sanitize**: hỗ trợ đoạn, xuống dòng, **đậm**, *nghiêng*, danh sách gạch đầu dòng/số, liên kết `http/https`, bảng đơn giản (tùy chọn). **KHÔNG** render HTML thô; mọi liên kết `rel="noopener noreferrer nofollow" target="_blank"`; chặn `javascript:`, `data:`, `vbscript:`.
- Tin của khách luôn hiển thị là **văn bản thuần** (`textContent`).
- Không dùng `innerHTML` với dữ liệu ngoài, không `eval`, không `Function`.
- `localStorage`/`sessionStorage` (bọc `try/catch`; có thể bị chặn): chỉ lưu `{session_id, expires_at}` (không JWT, không họ tên/SĐT/email). JWT chỉ nằm trong bộ nhớ. Khi tải lại trang: dùng cookie làm mới để lấy JWT mới và `GET messages` để khôi phục lịch sử.
- Không gửi dữ liệu nào ngoài `API_BASE` đã cấu hình (và Turnstile). Không tracking.

### 3.5 Giao diện và truy cập
- Responsive: desktop ~ 380x560 cố định góc; < 480px **toàn màn hình** (bàn phím ảo không che ô nhập: dùng `visualViewport`), tôn trọng `safe-area-inset`. Khóa cuộn trang phía sau khi toàn màn hình.
- Tùy biến từ `widget_config`: màu chủ đạo (tính màu chữ tương phản tự động, kiểm tra tỷ lệ >= 4.5:1), logo, lời chào, vị trí, tên trợ lý. Giá trị không hợp lệ -> dùng mặc định.
- Truy cập: vai trò `dialog` + `aria-live="polite"` cho vùng tin nhắn, thứ tự Tab hợp lý, bẫy tiêu điểm khi mở, `Esc` để đóng, nhãn `aria-*`, tôn trọng `prefers-reduced-motion` và chế độ tối (`prefers-color-scheme`) tùy chọn. Văn bản mặc định tiếng Việt có dấu, tập trung ở `i18n/vi.ts` (sẵn sàng đa ngôn ngữ nhưng chỉ làm `vi`).
- Hiệu năng: không làm chậm trang chủ (khởi tạo lười: chỉ tải phần giao diện nặng khi mở lần đầu; script `async`), không layout shift (nút cố định).

### 3.6 Mock server và demo
- `mock-server/` (Node + Fastify nhỏ hoặc MSW): cài đặt đúng hợp đồng mục 2 với các **kịch bản** chọn bằng từ khóa trong tin nhắn: trả lời bình thường (stream), `handoff` (final có `ticket_no`), chậm 30 giây, lỗi 429 có `Retry-After`, lỗi `TOKEN_EXPIRED` ở lần gọi đầu, đứt kết nối giữa chừng, nội dung chứa `<script>`/`<img onerror>`/markdown độc hại/liên kết `javascript:`.
- `demo/index.html`: trang "xấu" với CSS thù địch (`* {all: unset}`, font lạ, `z-index` cao, `button {display:none}`) để chứng minh widget không bị ảnh hưởng; trang demo thứ hai nhúng 2 lần thẻ script.

## 4. Test bắt buộc
- **Đơn vị (Vitest + @testing-library/preact):** parser SSE (chunk cắt giữa dòng/UTF-8, nhiều `data:`, ping, sự kiện lỗi); markdown sanitizer (bảng >= 30 payload XSS: `<script>`, `<img onerror>`, `javascript:`, `data:`, thuộc tính sự kiện, SVG, iframe, markdown lồng); validate form; ánh xạ lỗi -> thông điệp; tính tương phản màu; đếm ngược Retry-After.
- **Đầu cuối (Playwright, chạy với mock server) trên Chromium, WebKit, Firefox + viewport 375x667:** đăng ký thành công; thiếu consent/thiếu cả SĐT lẫn email -> lỗi tại chỗ; chat bình thường thấy chữ chạy; `handoff` hiện thẻ mã ticket và vẫn gõ tiếp được; 429 hiển thị đếm ngược; `TOKEN_EXPIRED` tự phục hồi; mất mạng và tự gửi lại **không trùng**; tải lại trang khôi phục lịch sử; XSS payload từ trợ lý **không** thực thi (kiểm tra `window.__xss` không đặt, không có phần tử nguy hiểm trong shadow DOM).
- **Cách ly:** trên trang demo "xấu", ảnh chụp/khẳng định kiểu của widget không đổi; CSS widget không làm đổi kiểu phần tử trang chủ (so sánh `getComputedStyle` trước/sau).
- **Kích thước:** `pnpm size` <= 60 KB gzip.
- **Truy cập:** axe-core không lỗi mức serious/critical trên form và khung chat.
- Nhúng 2 lần thẻ script -> chỉ 1 widget.
- `localStorage` bị chặn (ném lỗi) -> widget vẫn hoạt động (mất khôi phục phiên, không crash).

## 5. Tiêu chí hoàn thành (DoD)
- [ ] Tất cả test qua; bundle <= 60 KB gzip.
- [ ] Chạy được với API thật khi T06/T09 sẵn sàng (chạy bộ e2e với `API_BASE` thật, ghi kết quả).
- [ ] `apps/widget/README.md`: cách nhúng, thuộc tính, API `window.REChat`, sự kiện, cách tùy biến, xử lý sự cố (CSP, cookie bên thứ ba bị chặn).
- [ ] Không có `innerHTML` với dữ liệu ngoài (kiểm tra bằng ESLint rule `no-unsanitized` hoặc tương đương).

## 6. Không làm
Không gọi trực tiếp Gemini/Meta. Không lưu họ tên/SĐT/email phía trình duyệt. Không thêm thư viện UI lớn. Không làm trang quản trị.

## 7. Cạm bẫy
- Cookie làm mới `SameSite=None; Secure` bị trình duyệt chặn bên thứ ba (Safari): có kế hoạch dự phòng — nếu làm mới thất bại thì quay lại form (không crash) và **ghi vào báo cáo** tỷ lệ/ảnh hưởng để teamlead cân nhắc đặt API cùng miền con với website.
- `visualViewport` trên iOS khi bàn phím mở.
- Gõ tiếng Việt bằng IME (Telex/VNI): **không** gửi khi Enter đang trong trạng thái `isComposing`.
- Markdown do AI sinh có thể chứa HTML: phải coi là không tin cậy.
- Tách chunk UTF-8 ở giữa ký tự khi đọc stream.

## 8. Báo cáo & dừng hỏi
Theo mẫu chung. Thêm: kích thước bundle, kết quả e2e theo trình duyệt, ảnh chụp màn hình (đính kèm đường dẫn) các trạng thái chính, ghi chú cookie bên thứ ba.
