# T07 - Lớp kết nối nhà cung cấp AI (LLM Adapter) + Gemini + Embedding

**Vai trò:** Kỹ sư backend (tích hợp bên thứ ba).
**Phụ thuộc:** T00 (hợp đồng `LLMProvider`, `EmbeddingProvider`, `LLMError`).
**Sở hữu:** `packages/llm/` (toàn bộ mã nhà cung cấp, registry, resilient, fake; dùng chung cho api và worker) và `apps/api/src/modules/llm/` (lớp bọc NestJS mỏng: `LlmModule`, provider inject).
**Đọc thêm:** tài liệu `design_doc\03_design_system.md`  mục 6; tài liệu `design_doc\04_Prompt_giao_viec_cho_AI_lap_trinh.md`  (không cần đọc P3 chi tiết).

## 1. Mục tiêu
Một lớp gọi AI **bền vững, có thể thay nhà cung cấp bằng cấu hình**, tôn trọng hạn chót 18 giây, tự chuyển nhà cung cấp dự phòng, có Fake để các agent khác test không cần mạng.

## 2. Việc cần làm
### 2.1 Registry và chọn nhà cung cấp
- `LlmRegistry.register(name, factory)`; `LlmRouter.forSite(siteConfig)` đọc `sites.llm_config` (zod schema `LlmConfigSchema`):
  `{ primary: {provider, model}, fallback?: {provider, model}|null, temperature?: number, max_output_tokens?: number, per_call_timeout_ms?: number }`.
  Giá trị mặc định: temperature 0.2, max_output_tokens 700. Model `__SET_ME__` hoặc rỗng -> lỗi cấu hình rõ ràng ("chưa cấu hình model cho site X"), không cố đoán.
- Khóa API của từng nhà cung cấp từ env (`GEMINI_API_KEY`, ...), **không** lưu trong DB, không log.

### 2.2 `GeminiProvider` (generate)
- Dùng **SDK chính thức hoặc REST theo tài liệu hiện hành của Google** (tra tài liệu trước khi code; ghi tên SDK + phiên bản + đường dẫn tài liệu vào `docs/assumptions-T07.md`). **Không đóng cứng tên model**. Không bịa tên endpoint/trường.
- Ánh xạ `LLMRequest` -> yêu cầu Gemini: system instruction, lịch sử, công cụ (function declarations từ `ToolDef`), đầu ra có cấu trúc (JSON schema) **nếu SDK hỗ trợ**; nếu schema bị từ chối bởi nhà cung cấp, rơi về chế độ "yêu cầu trả JSON trong prompt" + parse (bật bằng cờ cấu hình, ghi vào báo cáo).
- **Tắt** mọi công cụ nội trang của nhà cung cấp (tìm kiếm web/grounding bằng Google Search, code execution). Có test khẳng định yêu cầu gửi đi không chứa các công cụ này.
- Cài đặt safety settings ở mức hợp lý theo tài liệu; phản hồi bị chặn bởi bộ lọc -> `LLMError('BLOCKED', false, ...)`.
- Trả `LLMResult` đủ: `text` hoặc `toolCalls` (id duy nhất, `args` đã parse thành object), `usage` (token vào/ra; nếu API không trả thì ước lượng và đánh dấu), `model`, `provider:'gemini'`, `latencyMs`.
- Truyền `signal` vào lời gọi mạng; `signal` abort -> `LLMError('ABORTED', false)`. Timeout theo từng lời gọi `per_call_timeout_ms` (mặc định 10.000) kết hợp (`AbortSignal.any`) với `signal` của yêu cầu.
- Ánh xạ lỗi: 429 -> `RATE_LIMIT` (retryable), 5xx/mạng -> `UPSTREAM` (retryable), 4xx khác -> `UPSTREAM` (không retry) trừ lỗi xác thực -> ném lỗi cấu hình (không retry, báo động), nội dung rỗng/không parse được -> `BAD_RESPONSE`.

### 2.3 `GeminiEmbeddingProvider`
- Implements `EmbeddingProvider` với `dimensions = 768` (cấu hình đầu ra theo tài liệu hiện hành), `model` đọc từ cấu hình (`EMBEDDING_MODEL` env/`llm_config.embedding`), **không đóng cứng**.
- `embed(texts)`: tự chia lô theo giới hạn của API, giữ thứ tự, kiểm tra số vector = số văn bản và mỗi vector đúng 768 chiều; **chuẩn hóa L2** nếu tài liệu yêu cầu cho cosine (ghi rõ trong báo cáo bạn đã làm/không và vì sao). Retry 429/5xx tối đa 3 lần với backoff + jitter (tôn trọng `signal`). Phân biệt loại tác vụ truy vấn/tài liệu nếu API hỗ trợ (query vs document).
- `EmbeddingCache` (Redis, khóa `emb:{model}:{sha256(text)}`, TTL 24 giờ) tùy chọn bọc ngoài: `CachedEmbeddingProvider`.

### 2.4 Độ bền: retry, ngắt mạch, dự phòng (`ResilientLlm`)
`ResilientLlm.generate(req)` bọc router:
1. Gọi nhà cung cấp chính. Lỗi `retryable` -> thử lại **tối đa 1 lần** sau 200-500 ms jitter **nếu còn đủ thời gian** (xem 2.5).
2. Vẫn lỗi (hoặc mạch đang mở) và có `fallback` -> gọi dự phòng (cũng tối đa 1 lần thử lại như trên).
3. Hết cách -> ném `LLMError` cuối cùng (kèm danh sách lỗi đã gặp trong `cause`).
- **Ngắt mạch (circuit breaker) theo `provider+model`:** mở khi >= 5 lỗi (retryable) trong 60 giây (cửa sổ trượt); mở 60 giây rồi thử 1 yêu cầu (half-open). Trạng thái lưu trong bộ nhớ (đủ cho MVP) với giao diện cho phép đổi sang Redis. Khi mạch mở: bỏ qua nhà cung cấp đó ngay (không chờ timeout).
- Phát log có cấu trúc + `MetricsSink` (provider, model, outcome, latency, tokens) và sự kiện đổi trạng thái mạch.

### 2.5 Ngân sách thời gian
- `generate(req)` nhận `req.signal` (đã gắn hạn chót tổng của yêu cầu chat). Trước mỗi lần thử, tính `remaining = deadline - now`; nếu `remaining < 1.500 ms` thì **không** bắt đầu lần thử mới (ném `LLMError('TIMEOUT', false)`). Timeout từng lời gọi = `min(per_call_timeout_ms, remaining - 500ms)`.
- Không bao giờ giữ lời gọi mạng sau khi `signal` đã abort (kiểm thử bằng server giả chậm).

### 2.6 Fake và tiện ích dùng chung
- `FakeLlmProvider`: nhận **kịch bản** (hàng đợi phản hồi hoặc hàm theo nội dung): trả văn bản/JSON/toolCalls, độ trễ, hoặc lỗi (`RATE_LIMIT`, `UPSTREAM`, `TIMEOUT`, `BLOCKED`, `BAD_RESPONSE`); ghi lại mọi `LLMRequest` đã nhận để test kiểm tra prompt; tôn trọng `signal`.
- `FakeEmbeddingProvider` do T02 cung cấp (`@app/core-utils/testing`); **không** viết lại.
- Xuất factory `createEmbeddingProvider(config)` và `createLlmRouter(config, deps)` từ `packages/llm` để **worker** (T04, T09 tóm tắt) dùng được mà không import mã của `apps/api`.
- `apps/api/src/modules/llm`: `LlmModule` (Nest) chỉ bọc factory ở trên và cung cấp token inject: `LLM_ROUTER`, `EMBEDDING_PROVIDER`.

## 3. Test bắt buộc
- Đơn vị với server HTTP giả (nock/msw hoặc `http.createServer`): ánh xạ yêu cầu (system, history, tools, schema); không có công cụ nội trang; parse text và tool call; ánh xạ lỗi 429/500/400/401; phản hồi bị chặn; JSON hỏng.
- `ResilientLlm`: retry 1 lần rồi thành công; hết retry -> fallback; fallback cũng lỗi -> ném lỗi; ngắt mạch mở sau 5 lỗi, bỏ qua nhà cung cấp lỗi (đếm số lời gọi mạng = 0), half-open rồi đóng lại khi thành công (Clock giả).
- Ngân sách thời gian: với `deadline` còn 1.000 ms -> không bắt đầu lần thử, ném `TIMEOUT` ngay; server giả chậm 5 giây + `signal` abort sau 300 ms -> kết thúc < 400 ms và socket đóng.
- Embedding: chia lô đúng (ví dụ 120 văn bản, lô 50); thứ tự giữ nguyên; sai số chiều -> lỗi; cache hit không gọi mạng.
- Cấu hình: `model='__SET_ME__'` -> lỗi cấu hình rõ; thiếu API key -> lỗi khởi tạo; provider lạ -> lỗi.
- Che dữ liệu: log lỗi không chứa nội dung prompt đầy đủ (chỉ độ dài + hash) và không chứa API key.
- **Kiểm thử hợp đồng thật (tùy chọn, bỏ qua mặc định):** `pnpm test:live-llm` chạy 3 lời gọi thật khi có `GEMINI_API_KEY`; không chạy trong CI.

## 4. Tiêu chí hoàn thành (DoD)
- [ ] Đổi nhà cung cấp/model chỉ bằng sửa `sites.llm_config` (có test).
- [ ] Hạn chót được tôn trọng: không lời gọi nào kéo dài quá `signal` + 200 ms.
- [ ] Tất cả test qua; độ phủ >= 85%.
- [ ] `docs/assumptions-T07.md` ghi SDK/phiên bản/tài liệu tham chiếu, các giả định về đầu ra có cấu trúc, safety, chuẩn hóa vector.
- [ ] `modules/llm/README.md`: cách thêm nhà cung cấp mới trong 4 bước (viết lớp, đăng ký, khai báo cấu hình, thêm test hợp đồng).

## 5. Không làm
Không viết prompt/validator/orchestrator (T08). Không lưu API key vào DB. Không bật tìm kiếm web. Không tự thêm nhà cung cấp thứ hai thật (chỉ cần khung + Fake).

## 6. Cạm bẫy
- Quên `AbortSignal.any`: timeout nhỏ không hủy được kết nối thật.
- Retry khi hạn chót sắp hết -> vượt 20 giây của khách.
- Ngắt mạch tính cả lỗi 4xx của người dùng (sai cấu hình) -> mở oan.
- `usage` thiếu khiến chỉ số chi phí sai; luôn có ước lượng và cờ.
- Tên model/SDK thay đổi theo thời gian: **tra tài liệu hiện hành**, không dựa trí nhớ.

## 7. Báo cáo & dừng hỏi
Theo mẫu chung. Dừng hỏi nếu: tài liệu Gemini hiện hành không cho phép tắt công cụ nội trang hoặc đầu ra có cấu trúc khác mô tả; dải chiều embedding không hỗ trợ 768.
