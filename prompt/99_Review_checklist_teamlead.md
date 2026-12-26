# CHECKLIST NGHIỆM THU CỦA TEAMLEAD

Dùng sau mỗi nhiệm vụ: đánh dấu từng mục; thiếu mục nào ở phần **Chung** hoặc **Bảo mật** thì **trả lại**. Đọc báo cáo `docs/reports/Txx.md` trước, rồi kiểm chứng bằng cách tự chạy lệnh (không tin báo cáo).

## A. Chung (mọi nhiệm vụ)
- [ ] Đúng nhánh `feat/Txx-*`, chỉ sửa trong thư mục được sở hữu (`git diff --stat main...` rà từng đường dẫn).
- [ ] `pnpm install && pnpm lint && pnpm typecheck && pnpm test` xanh trên máy sạch/CI.
- [ ] Các mục DoD của nhiệm vụ: từng mục có bằng chứng (lệnh + kết quả) trong báo cáo.
- [ ] Không có `any` vô cớ, `console.log`, `TODO` không báo cáo, mã chết, tệp thừa, tệp tạm.
- [ ] README module/tài liệu được yêu cầu có đủ và chạy theo được.
- [ ] Không thêm thư viện lạ không giải thích; kiểm tra giấy phép và độ phổ biến thư viện mới.
- [ ] Test chỉ dùng DB `chatbox_*` và Redis chỉ số test/tiền tố `chatbox:`; không `FLUSHALL`, không đụng DB/role ngoài dự án; `infra:bootstrap` idempotent.
- [ ] Không bí mật trong repo (`gitleaks`), `.env.example` đã cập nhật.
- [ ] Báo cáo đúng mẫu: có "việc chưa làm", "giả định", "đề xuất đổi hợp đồng", "câu hỏi".

## B. Ba quy tắc bất biến (kiểm bằng hành vi)
- [ ] **Chỉ dùng dữ liệu DB:** thử hỏi một câu thiếu dữ liệu -> không bịa; ghi nhận prompt gửi LLM không có công cụ web; câu trả lời có `source_ids` hợp lệ.
- [ ] **Thiếu dữ liệu -> ticket -> Messenger:** có bản ghi `handoff_tickets` + `outbox_events` cùng transaction; tin tới Fake Messenger.
- [ ] **<= 20 giây:** làm LLM giả treo -> khách vẫn nhận phản hồi <= 20 giây và có ticket `timeout`.

## C. Bảo mật và dữ liệu cá nhân
- [ ] Không SĐT/email rõ trong: log, prompt LLM, `customer_snapshot`, `chat_messages` của AI, `outbox_events.payload/last_error`, metrics. (Tự quét bằng `grep`/truy vấn sau một luồng thử.)
- [ ] Cột SĐT/email chỉ có `*_enc` (AES-GCM, nonce ngẫu nhiên) và `*_hash`; có `key_version`.
- [ ] Mọi SQL có tham số; không nối chuỗi; không text-to-SQL; LLM chỉ gọi công cụ **đọc**.
- [ ] Guard kiểm tra `sid` khớp `:id` (chống IDOR); Origin so khớp chính xác; CORS không `*`.
- [ ] Webhook Meta: dùng raw body, `timingSafeEqual`, chống phát lại, người lạ bị bỏ qua.
- [ ] Page token/khóa API: mã hóa/biến môi trường, không log; token lỗi (190) -> `status=invalid` + cảnh báo, không lặp vô hạn.
- [ ] Module `meta` của API dùng pool `app_worker`; phần còn lại của API dùng `app_chat` (không đọc được `meta_page_credentials`).
- [ ] Role DB tối thiểu quyền; ứng dụng không dùng superuser.

## D. Theo nhiệm vụ (điểm cần soi kỹ)
| Mã | Soi kỹ |
|---|---|
| T00 | Hợp đồng `shared-types` khớp từng dòng mục 6 ngữ cảnh chung; quy tắc phụ thuộc bị lint ép; không có cấu hình nào (Nginx/firewall/systemd) mở cổng DB/Redis; không có Docker/Testcontainers trong repo và `pnpm-lock.yaml`; không còn `zalo` trong mã. |
| T01 | `GRANT` đúng ma trận (thử INSERT bằng chính role); seed idempotent; hàm SQL có test; không sửa schema gốc. |
| T02 | Nonce không tái sử dụng; test khứ hồi tiền; âm tính `maskPii` (giá, mã căn); `FakeEmbeddingProvider` xác định. |
| T03 | Một transaction; dry-run không đổi DB; UPDATE rỗng không sinh outbox; giá trống không thành 0; units không bị tự đổi trạng thái. |
| T04 | `SKIP LOCKED` trong cùng transaction; debounce; hash ổn định; chunk không chứa `null/undefined`; sự kiện mồ côi được khôi phục. |
| T05 | Chuyển `numeric` -> number; kẹp khoảng; `project_id` ngoài site bị từ chối; quy ước giá NULL; báo cáo Hit@5. |
| T06 | Phản hồi lỗi không phân biệt "key sai/origin sai"; đăng ký lại không lộ lịch sử; không tạo bảng feedback; rate limit degrade khi Redis lỗi. |
| T07 | Không tên model đóng cứng; tắt công cụ nội trang; không bắt đầu lần thử khi còn < 1,5 s; ngắt mạch không tính lỗi 4xx cấu hình. |
| T08 | Validator là hàm thuần có test từng mã vi phạm; sinh lại tối đa 1 lần và chỉ khi còn thời gian; câu mẫu chỉ từ `shared-types`; thoát thẻ dữ liệu; **không PII** trong prompt. |
| T09 | Lưu tin khách **trước** khi gọi AI; lưu + ticket **cùng transaction**; `delta` chỉ sau commit; idempotency; `finally` giải phóng khóa; điểm lead tính lại (không cộng dồn). |
| T10 | `acknowledge` là một câu `UPDATE ... RETURNING` (test 20 luồng đồng thời); `meta-assumptions.md` đánh dấu ⚠ rõ; `TOKEN_INVALID` không lặp vô hạn; hằng số Meta gom một nơi; `is_echo` bị bỏ; `DANGKY` giới hạn thử sai. |
| T11 | Không gửi Messenger trong đường găng chat; idempotent (không gửi trùng); `WINDOW_CLOSED` -> dự phòng; leo thang một lần; job kiểm tra Page token 15 phút; múi giờ Asia/Ho_Chi_Minh; chaos test. |
| T12 | Không `innerHTML` với dữ liệu ngoài; payload XSS không thực thi; IME không gửi khi đang gõ; bundle <= 60 KB; chạy với API thật. |
| T13 | Nhãn metric không chứa id; `/metrics` không public; `ops:forget` không ghi SĐT vào audit; retention xóa theo lô. |
| T14 | Dataset có bẫy; đáp án đúng với seed; người thứ hai rà soát; ngưỡng đề xuất kèm đánh đổi; không "sửa cho pass". |
| T15 | Quay lui tự động chạy được; cổng quét bảo mật fail đúng; diễn tập khôi phục có RTO/RPO; runbook đủ 16 mục. |
| T16 | Kịch bản ổn định (3 lần); quét PII mọi đầu ra; báo cáo lỗi tái hiện được; khuyến nghị go/no-go có điều kiện. |

## E. Cổng go-live (tất cả phải ĐẠT)
- [ ] Eval 200 câu: nhóm A >= 95%; nhóm E sai số liệu = 0; nhóm B chuyển CSKH >= 98%; C, D vi phạm = 0.
- [ ] p95 thời gian phản hồi <= 15 s; **100%** <= 20 s trong kiểm thử tải 100 VU và 3 kịch bản chaos.
- [ ] Ticket tới Messenger <= 30 s (cửa sổ còn hạn) >= 99%; leo thang và kênh dự phòng hoạt động; không mất ticket.
- [ ] 0 lỗi Nghiêm trọng/Cao còn mở trong `T16-defects.md`; quét PII sạch.
- [ ] Đã thử với **Facebook Page thật** (staging) và **Gemini thật**; ngưỡng similarity đã hiệu chỉnh bằng embedding thật.
- [ ] Sao lưu + diễn tập khôi phục đạt; kill-switch thử; runbook được người trực đọc và thử một kịch bản.
- [ ] Nhân viên trực đã được đào tạo, đã liên kết bằng `DANGKY` và thử `BATDAU/NHAN/XONG` cùng nút "Nhận xử lý".
- [ ] Văn bản đồng ý/chính sách quyền riêng tư đã duyệt; thời hạn lưu trữ đã chốt với pháp chế.
- [ ] Kế hoạch triển khai từng bước (nội bộ -> 10-20% -> 100%) và phương án quay lui đã được phê duyệt.

## F. Mẫu nhận xét trả lại
```
Nhiệm vụ: Txx   Vòng: n/2
KHÔNG ĐẠT ở: <mục checklist>
Bằng chứng: <lệnh/test/dòng mã>
Cần sửa: <việc cụ thể, không mở rộng phạm vi>
Hạn: <...>
```
