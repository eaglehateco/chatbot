# ĐIỀU PHỐI SUB-AGENT - Chatbox AI tư vấn bất động sản

Tài liệu này dành cho **teamlead** (bạn). Bộ này gồm 17 nhiệm vụ độc lập cho sub-agent mức trung cấp, mỗi nhiệm vụ có thư mục sở hữu riêng, hợp đồng (interface) chung và tiêu chí hoàn thành đo được.

## 1. Cách giao việc (lặp lại cho mỗi sub-agent)
1. Mở một phiên mới cho sub-agent, cung cấp quyền đọc repo và thư mục `design_doc/` (3 tài liệu thiết kế: `design_doc/02_design_db.md`, `design_doc/03_design_system.md`, `design_doc/schema.sql`).
2. Dán **nguyên văn** theo thứ tự: nội dung `01_SHARED_CONTEXT.md`, sau đó nội dung file nhiệm vụ `Txx_*.md`.
3. Kết thúc prompt bằng câu: *"Hãy viết kế hoạch <= 10 dòng và liệt kê câu hỏi còn mơ hồ trước khi viết mã. Nếu không có câu hỏi, bắt đầu làm."*
4. Mỗi agent làm trên nhánh `feat/Txx-...`. Khi nộp, yêu cầu `docs/reports/Txx.md` (mẫu trong ngữ cảnh chung mục 10). Bạn nghiệm thu bằng `99_Review_checklist_teamlead.md`.
5. **Không** cho agent này sửa thư mục của agent khác. Mọi đề xuất đổi hợp đồng/schema đi qua bạn.

## 2. Danh sách nhiệm vụ

| Mã | Tên | Thư mục sở hữu chính | Phụ thuộc | Ước tính (ngày công) |
|---|---|---|---|---|
| T00 | Khung repo và hợp đồng chung | gốc repo, `packages/shared-types` | - | 3 |
| T01 | Database: migration, role, seed | `db/migrations`, `db/seed` | T00 | 4 |
| T02 | Crypto, PII, định dạng tiền/diện tích, Fake embedding | `packages/core-utils` | T00 | 4 |
| T03 | Công cụ nhập Excel | `db/import` | T00, T01, T02 | 4 |
| T04 | Outbox runner, dựng chunk, embedding | `apps/worker/src/{runner,jobs/...}` | T00-T02 | 6 |
| T05 | Retrieval và công cụ AI | `apps/api/.../retrieval` | T00-T02 (+T04 để có chunk) | 5 |
| T06 | Đăng ký khách, JWT, cấu hình widget, rate limit | `apps/api/.../{widget,leads}` | T00-T02 | 6 |
| T07 | LLM adapter (Gemini, dự phòng, ngắt mạch) | `packages/llm` | T00, T02 | 5 |
| T08 | Orchestrator và grounding validator | `apps/api/.../orchestrator` | T00, T02, T05, T07 | 8 |
| T09 | API chat SSE, hồ sơ, lead score, tóm tắt | `apps/api/.../{chat,profile}` | T06, T08, T10 | 7 |
| T10 | Handoff và tích hợp Facebook Page API (Messenger): gửi và nhận tin | `packages/{handoff,meta}`, `apps/api/.../{handoff,meta}` | T00-T02 | 8 |
| T11 | Worker: gửi Messenger, leo thang, nhắc cửa sổ 24 giờ, kiểm tra Page token, dự phòng | `apps/worker/src/jobs/{notify,...}` | T04, T10 | 6 |
| T12 | Widget Preact | `apps/widget` | T00 (mock) -> ghép T06/T09 | 8 |
| T13 | Quan sát, bảo mật, lưu trữ và ẩn danh | `common/{observability,security}`, `jobs/retention` | T06, T09-T11 | 6 |
| T14 | Bộ đánh giá AI 200 câu, ngưỡng, kiểm thử tải | `eval/` | T05, T07-T09 | 6 |
| T15 | CI/CD, triển khai, sao lưu, runbook | `.github`, `ops/` | T00 (song song) | 6 |
| T16 | QA tích hợp, E2E, bảo mật | `tests/` | T06, T09-T12 | 7 |

Tổng khoảng 99 ngày công cho agent (con số tham khảo; agent AI chạy song song nên thời gian thực tế phụ thuộc số phiên đồng thời và thời gian bạn duyệt). **Thời gian duyệt/gỡ rối của bạn thường lớn hơn thời gian agent viết mã** — hãy dự trù.

> **Repo đã chạy T00/T01 bằng bản prompt cũ (còn Docker hoặc Zalo)?** Giao `T00_FIX_02_bo_docker_chuyen_facebook.md` trước mọi nhiệm vụ khác. Repo mới thì bỏ qua file này.

## 3. Thứ tự và các "làn" song song

```
Làn 0 (bắt buộc đầu tiên)   T00
Làn 1 (song song)            T01   T02   T07   T15(khung CI/systemd)   [trước hết: bạn chạy `pnpm infra:check` sau T00]
Làn 2 (song song)            T03   T04   T05   T06   T10   T12(mock)
Làn 3 (song song)            T08   T11
Làn 4                        T09                      (cần T06, T08, T10)
Làn 5 (song song)            T12(ghép API thật)  T13  T14  T16
Làn 6 (tích hợp)             bạn + T15 hoàn thiện triển khai, chạy E2E và eval, sửa lỗi, go/no-go
```
Nguyên tắc: một làn chỉ bắt đầu khi **mọi nhiệm vụ nó phụ thuộc đã được bạn nghiệm thu** (xem checklist). Khi chờ, agent có thể dùng Fake/Stub theo hợp đồng ở ngữ cảnh chung nhưng phải gỡ bản tạm khi phụ thuộc xong.

### Cổng (gate) giữa các làn
- **Sau Làn 0:** `pnpm install/build/lint/test` xanh; hợp đồng trong `shared-types` được bạn đọc lại **từng dòng** (sai ở đây là sai toàn hệ thống). Đóng băng hợp đồng (tag `contracts-v1`); thay đổi sau đó chỉ qua quy trình đề xuất.
- **Sau Làn 1:** DB dựng và seed được; `core-utils` xuất đủ hàm; `packages/llm` có Fake + Gemini (test với server giả).
- **Sau Làn 2:** dữ liệu seed vào được chunk có vector (Fake); đăng ký khách và JWT chạy; webhook Meta chạy với Fake; widget chạy với mock.
- **Sau Làn 3-4:** chạy tay một vòng đầy đủ: đăng ký -> hỏi -> trả lời có nguồn; hỏi câu thiếu dữ liệu -> ticket -> tin tới Fake Messenger.
- **Sau Làn 5:** chạy E2E + eval + tải trên staging; đạt tiêu chí tài liệu `design_doc\01_plan.md`  mục 7.3 mới được go-live.

## 4. Hợp đồng chung và rủi ro ghép nối (bạn cần canh)
| Điểm ghép | Rủi ro | Cách kiểm |
|---|---|---|
| `Orchestrator` <-> `chat` | T09 hiểu sai kiểu `OrchestratorResult` | cả hai import đúng từ `shared-types`; test hợp đồng T16 |
| `HandoffService.createTicket(tx, ...)` | gọi ngoài transaction, mất tính nguyên tử | đọc code T09: `createTicket` phải nhận `tx` của transaction lưu tin |
| `source_ids` | LLM bịa id, validator không đối chiếu | T08 test "nguồn lạ"; T14 nhóm D |
| Số liệu tiền/diện tích | T04 (định dạng) và T08 (trích xuất) lệch quy tắc | cả hai dùng **cùng** `formatVndWords/extractMoneyVnd` của T02; test khứ hồi |
| Hằng số câu mẫu | định nghĩa lặp ở nhiều nơi | chỉ ở `shared-types/constants` (grep kiểm tra) |
| Chi tiết Meta | T10 đoán sai tên sự kiện/chữ ký | đọc `docs/meta-assumptions.md`; thử với Page thử nghiệm thật trước go-live |
| `client_msg_id` | schema chưa có cột, dùng Redis | theo dõi đề xuất migration (T09, T06 feedback) |
| Cookie làm mới bên thứ ba | Safari chặn, phiên mất | T12 báo cáo; cân nhắc API cùng miền con |
| Tên model Gemini | để `__SET_ME__` | điền cấu hình `sites.llm_config` theo tài liệu Google hiện hành |
| Embedding 768 chiều | model/chiều không khớp cột `vector(768)` | T07 xác nhận cấu hình; đổi chiều = migration mới + embed lại |

## 5. Quy tắc giao tiếp với agent
- **Agent hỏi lại**: trả lời ngắn và ghi vào `docs/decisions.md` (nhật ký quyết định: ngày, câu hỏi, quyết định, lý do). Các agent sau đọc file này.
- **Đổi hợp đồng/schema**: bạn quyết định, cập nhật `shared-types`/migration bằng một nhiệm vụ nhỏ riêng (hoặc tự làm), thông báo mọi agent đang chạy. Tránh đổi giữa chừng một làn.
- **Agent báo "xong" nhưng test không chạy được**: trả lại, không nhận. Yêu cầu dán đầu ra lệnh thật.
- **Agent tự ý mở rộng phạm vi** hoặc sửa thư mục khác: yêu cầu hoàn tác (`git revert`), đây là nguồn xung đột lớn nhất.
- **Mỗi nhiệm vụ nên có tối đa 2 vòng sửa**; vòng thứ ba nghĩa là prompt mơ hồ -> sửa prompt rồi giao lại.

## 6. Việc chỉ bạn (hoặc chủ dự án) làm được
0. **Postgres/Redis local:** đảm bảo PostgreSQL >= 16 có extension `vector`, `unaccent`, `pg_trgm`, `pgcrypto` (cài gói pgvector theo hệ điều hành), Redis >= 7; tạo file `.env.local` (không commit) với `LOCAL_PG_SUPERUSER_URL`, `REDIS_URL`, `TEST_REDIS_URL` và `E2E_REDIS_URL` (chỉ số khác dev), các `DATABASE_URL*`, mật khẩu 4 role `APP_*_PASSWORD`; chạy `pnpm infra:check` rồi `pnpm infra:bootstrap` (sau T00/T01). Các agent chỉ chạm DB `chatbox_*` và khóa Redis `chatbox:*`.
1. **Facebook Page API** (điền giá trị vào `.env.local`, không gửi cho agent qua chat):
   - Tạo ứng dụng trên Meta for Developers, thêm sản phẩm Messenger -> `META_APP_ID`, `META_APP_SECRET`.
   - Tạo Page **nội bộ riêng** để báo nhân viên (và một Page thử cho staging) -> `META_PAGE_ID`; cấp quyền `pages_messaging` và các quyền đi kèm; lấy Page access token, nạp bằng `pnpm meta:set-token` sau T10.
   - Cấp vai trò trên ứng dụng/Page cho mọi nhân viên trực (khi ứng dụng còn ở Standard Access, người không có vai trò sẽ không nhận được tin).
   - Tự đặt `META_VERIFY_TOKEN` (chuỗi ngẫu nhiên), chọn `META_GRAPH_VERSION` theo tài liệu Meta hiện hành.
   - Khai báo webhook `https://<tên miền>/webhooks/meta`, đăng ký trường `messages` và `messaging_postbacks`. Meta chỉ gọi được địa chỉ HTTPS công khai; khi thử trên máy local dùng một đường hầm HTTPS (ví dụ `cloudflared` hoặc `ngrok`, cài trực tiếp).
2. Khóa API Gemini, bật thanh toán, xác nhận hạn mức/điều khoản dữ liệu; chọn tên model; điền `sites.llm_config`.
3. Chuẩn bị dữ liệu dự án thật (Excel theo mẫu T03), đội kinh doanh duyệt nội dung pháp lý/chính sách.
4. Quyết định máy chủ Linux cho staging/production, nơi lưu bản phát hành và sao lưu, quản lý bí mật (Vault hay SOPS).
5. Văn bản đồng ý xử lý dữ liệu cá nhân, chính sách quyền riêng tư (luật sư).
6. Người đánh giá câu trả lời AI (nhóm `needs_review` của T14) — cần người hiểu nghiệp vụ bán hàng.
7. Danh sách nhân viên trực; sinh mã bằng `pnpm ops:staff-link <staff_id>`, mỗi người nhắn `DANGKY <mã>` rồi `BATDAU` cho Page staging.

## 7. Mẹo để nhiệm vụ thành công
- Giao **một nhiệm vụ một phiên**; không gộp. Prompt dài là chủ ý: agent mức trung cấp cần "đường ray".
- Yêu cầu agent chạy lệnh test thật và **dán kết quả**; không tin lời "đã kiểm tra".
- Đọc kỹ diff của `T02`, `T08`, `T10` (bảo mật, số liệu, nguyên tử) — ba nơi lỗi gây hậu quả lớn nhất.
- Sau mỗi làn, chạy `pnpm test` toàn repo trên nhánh tích hợp; một lỗi tích hợp sớm rẻ hơn rất nhiều so với lỗi ở Làn 6.
- Giữ `docs/decisions.md` và `docs/reports/` luôn cập nhật; đó là bộ nhớ của cả nhóm.
