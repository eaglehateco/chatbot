# T04 - Worker: Outbox runner, dựng kho tri thức (chunk), embedding

**Vai trò:** Kỹ sư backend (xử lý nền).
**Phụ thuộc:** T00, T01, T02 (`sha256Hex`, `formatVndWords`, `formatAreaM2`). Cần `EmbeddingProvider` (hợp đồng) — dùng `FakeEmbeddingProvider` từ `packages/core-utils` (T02); bản Gemini nằm trong `packages/llm` (T07), worker lấy qua factory `createEmbeddingProvider(config)`.
**Sở hữu:** `apps/worker/src/runner/`, `apps/worker/src/jobs/chunk-rebuild/`, `apps/worker/src/jobs/embed/`, `apps/worker/src/jobs/cleanup/`.
**Đọc thêm:** tài liệu `design_doc\02_design_db.md`  mục 3, 5; tài liệu `design_doc\03_design_system.md`  mục 4.6.

## 1. Mục tiêu
Khi dữ liệu dự án đổi, bảng `knowledge_chunks` tự được dựng lại đúng và có vector, trong vòng 1 phút, không làm lại những chunk không đổi, và **không bao giờ mất sự kiện**.

## 2. Việc cần làm
### 2.1 Outbox runner (`runner/`)
Lớp tổng quát dùng cho mọi job nền của worker (T11 sẽ đăng ký thêm handler):
- `registerHandler(eventType, handler, opts)`; vòng lặp poll (mặc định 1 giây, cấu hình được) lấy tối đa N sự kiện bằng
  `SELECT ... FROM outbox_events WHERE status IN ('pending','failed') AND next_attempt_at <= now() ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`, đặt `status='processing', locked_at=now()` rồi xử lý. Chạy handler song song có giới hạn (`concurrency`).
- Thành công -> `done, processed_at`. Lỗi -> `attempts+1`, `last_error` (cắt 2.000 ký tự, **đã che PII**), `status='failed'`, `next_attempt_at = now() + backoff` với backoff theo từng loại sự kiện (mặc định 10s, 30s, 2m, 10m, 30m, 1h, 2h, 6h) kèm jitter ±10%. `attempts >= max_attempts` -> `dead` và phát log mức error + chỉ số.
- **Khôi phục sự kiện mồ côi:** sự kiện `processing` có `locked_at` quá `lockTimeout` (mặc định 5 phút) được trả về `pending`.
- Tắt êm (SIGTERM): ngừng nhận việc mới, chờ việc đang chạy xong tối đa 25 giây.
- Chỉ số Prometheus đơn giản (đếm theo loại/trạng thái, tuổi sự kiện cũ nhất) qua một interface `MetricsSink` (cài đặt thật do T13; bạn dùng bản no-op).
- Handler nhận `(event, ctx)` với `ctx = { db, clock, logger, signal }`; handler phải **idempotent** (chạy lại không gây hại).

### 2.2 Dựng chunk (`jobs/chunk-rebuild/`)
Handler `chunk.rebuild`. Đầu vào `payload: {project_id, op}`. Quy trình:
1. **Gom (debounce):** khi nhận 1 sự kiện, đánh dấu hoàn thành mọi sự kiện `chunk.rebuild` `pending` cùng `project_id` đã tạo trong 10 giây gần nhất (cùng transaction), chỉ xử lý 1 lần. Nếu sự kiện còn quá mới (`created_at` > now-10s) và có sự kiện mới hơn có thể đến: hoãn `next_attempt_at` thêm 10 giây (tối đa chờ 60 giây tính từ sự kiện đầu) rồi xử lý.
2. **Dựng danh sách chunk mong muốn** cho project từ dữ liệu gốc (chỉ bản ghi `is_active` và còn hiệu lực; policy hết hạn `valid_to < hôm nay` thì **không** tạo chunk, và chunk cũ bị vô hiệu). Với mỗi `(source_type, source_id, chunk_index)` tính `content` và `content_hash = sha256Hex(content)`.
3. **Đối chiếu với DB** (một truy vấn lấy toàn bộ chunk hiện có của project): 
   - Chưa có -> INSERT (`embedding_status='pending'`, ghi sự kiện `embed.chunk` theo lô).
   - Có, hash đổi -> UPDATE `content`, `title`, `metadata`, `content_hash`, `token_count`, `embedding=NULL`, `embedding_status='pending'`, `is_active=true`, + sự kiện embed.
   - Có, hash giữ nguyên nhưng `metadata`/`title` đổi -> chỉ UPDATE metadata/title (không embed lại).
   - Có trong DB nhưng không còn trong danh sách mong muốn -> `is_active=false` (không xóa vật lý).
   - Có, giống hệt -> bỏ qua.
4. Toàn bộ trong một transaction; kết quả ghi log thống kê (thêm/sửa/vô hiệu/bỏ qua).

**Mẫu nội dung chunk** (hàm thuần trong `chunk-templates.ts`, **xác định** để hash ổn định — cùng dữ liệu luôn ra cùng chuỗi, không phụ thuộc thứ tự khóa JSON/thời gian chạy):
- `project`: `Dự án {name} do {developer} phát triển, loại hình {project_type}, tại {address}, {district}, {city}. Bàn giao dự kiến {dd/mm/yyyy hoặc "chưa công bố"}. Tình trạng pháp lý: {legal_status hoặc "chưa công bố"}. {description} Điểm nổi bật: {highlights nối bằng "; "}.` (bỏ cụm có giá trị rỗng, không in "null"/"undefined").
- `building`: `Tòa {name} của dự án {project.name} có {total_floors} tầng. {description}`
- `unit`: `Căn {code}, tòa {building}, tầng {floor}, {unit_type}, {bedrooms} phòng ngủ, {bathrooms} phòng tắm, diện tích thông thủy {formatAreaM2}, diện tích tim tường {formatAreaM2}, hướng {direction}, ban công hướng {balcony_direction}, view {view}. Giá {formatVndWords(price) hoặc "chưa công bố giá"}{; price_note}. Trạng thái: {còn trống | đã đặt chỗ | đã bán}.` Metadata: `{bedrooms, price, status, area_net_m2, building, floor, direction}`.
- `amenity`: `Tiện ích {nội khu|xung quanh}{ - category}: {name}. {description} {Cách dự án {distance_km} km, khoảng {travel_min} phút di chuyển.}` Metadata `{category, internal}`.
- `policy`: `Chính sách {policy_type VN}: {title}. {content} {Hiệu lực từ dd/mm/yyyy đến dd/mm/yyyy.}` Metadata `{policy_type, valid_to}`.
- `faq`: `Câu hỏi: {question} Trả lời: {answer}`
- `document` (có `extracted_text`): cắt theo đoạn văn/câu, mỗi chunk 500-800 token (ước lượng token = số ký tự / 3.5 cho tiếng Việt), chồng lấn 80 token, không cắt giữa câu; tiền tố `Tài liệu "{title}" (phiên bản {version}): `; `chunk_index` tăng dần; tài liệu đổi -> các chunk thừa bị vô hiệu.
- Văn bản tiếng Việt tự nhiên, bỏ khoảng trắng thừa; `title` ngắn để hiển thị nguồn (`"Căn A1-1205"`, `"Hồ bơi vô cực"`).
- Với `units`: chunk **vẫn** tạo cho căn `sold/reserved` (để trả lời "căn X còn không") nhưng metadata `status` phản ánh đúng và nội dung ghi rõ trạng thái; việc **chỉ gợi ý căn available** do công cụ `search_units` và validator đảm bảo, không phải chunk.

### 2.3 Embedding (`jobs/embed/`)
Handler `embed.chunk` (payload `{chunk_ids: string[]}` hoặc quét `embedding_status='pending'`):
- Lấy theo lô tối đa 50 chunk `pending`, gọi `EmbeddingProvider.embed` (chỉ khi `content` không đổi giữa lúc lấy và lúc ghi: ghi bằng `UPDATE ... WHERE id=$ AND content_hash=$hash`), ghi `embedding`, `embedding_model`, `embedding_status='done'`. Kiểm tra số chiều trả về = `provider.dimensions` = 768, khác thì lỗi (đừng ghi).
- Lỗi tạm (429/5xx/timeout) -> retry theo backoff của runner. Lỗi vĩnh viễn (nội dung bị chặn/quá dài) -> `embedding_status='failed'`, log, **không** làm kẹt lô: lỗi 1 chunk không được chặn 49 chunk còn lại (thử lại từng chunk khi lô lỗi vì dữ liệu).
- Cache embedding theo `content_hash` + model trong Redis tùy chọn (interface `EmbeddingCache`, bản no-op và bản Redis).
- Job quét định kỳ (mỗi 5 phút) tạo sự kiện embed cho chunk `pending` quá 5 phút/`failed` đủ điều kiện thử lại (tối đa 3 lần/ngày).

### 2.4 Dọn dẹp (`jobs/cleanup/`)
Job hằng ngày: xóa `outbox_events` `done` > 30 ngày, `meta_webhook_events` > 90 ngày (chỉ khi bảng tồn tại và role có quyền). Chạy được thủ công bằng `pnpm worker:cleanup`.

### 2.5 Fake provider
Dùng `FakeEmbeddingProvider` của T02 (không tự viết lại). Nếu T02 chưa sẵn sàng khi bạn bắt đầu, dừng và báo teamlead (T02 phải xong trước T04).

## 3. Test bắt buộc (`@app/test-infra` + Fake)
- Tạo dữ liệu qua seed -> chạy runner đến khi hết việc -> mỗi bản ghi nguồn có chunk đúng `source_type`, nội dung đúng mẫu, hash đúng, `embedding_status='done'`, vector 768 chiều.
- Đổi giá 1 căn -> chỉ **1** chunk đổi hash và được embed lại; các chunk khác không gọi embed (đếm số lần gọi Fake).
- Đổi `description` project -> chunk project đổi; chunk căn không đổi.
- Xóa 1 FAQ/`is_active=false` -> chunk tương ứng `is_active=false`.
- Chính sách hết hạn -> không có chunk hoạt động của chính sách đó.
- Import hàng loạt (500 UPDATE trong 5 giây) -> tổng số lần dựng chunk cho project <= 2 (debounce hoạt động).
- Hai instance runner chạy song song -> mỗi sự kiện xử lý đúng 1 lần (kiểm tra bộ đếm trong handler).
- Handler lỗi -> `failed`, `attempts` tăng, `next_attempt_at` đúng backoff (dùng Clock giả); quá `max_attempts` -> `dead`.
- Sự kiện `processing` bị bỏ rơi quá timeout -> được xử lý lại.
- Lô embed có 1 chunk lỗi vĩnh viễn -> 49 chunk còn lại vẫn `done`.
- Vector sai số chiều -> không ghi, lỗi rõ.
- Chạy `rebuild` hai lần liên tiếp không đổi dữ liệu -> lần 2 tạo **0** thay đổi và 0 lời gọi embed (idempotent).
- Tính xác định: chạy dựng nội dung 100 lần cho cùng dữ liệu -> chuỗi giống hệt.

## 4. Tiêu chí hoàn thành (DoD)
- [ ] `pnpm dev` (api + worker) + seed -> trong < 60 giây mọi chunk có vector (với Fake).
- [ ] Toàn bộ test qua; độ phủ >= 80%.
- [ ] Không có chunk nào chứa chuỗi `null`, `undefined`, `NaN`, `[object Object]` (có test quét).
- [ ] `docs/worker-runner.md`: cách thêm handler mới, vòng đời sự kiện, cách xử lý sự kiện `dead`.

## 5. Không làm
Không viết `GeminiEmbeddingProvider` (T07) và không viết lại Fake (T02). Không viết handler Meta/handoff (T11). Không sửa schema.

## 6. Cạm bẫy
- Dùng `SELECT` rồi `UPDATE` tách rời -> hai worker lấy trùng sự kiện. Phải `SKIP LOCKED` trong cùng transaction.
- Hash tính trên nội dung chưa chuẩn hóa khoảng trắng -> embed lại vô ích.
- Quên rằng trigger cũng bắn khi **chính worker** UPDATE bảng nguồn (không nên; worker chỉ ghi `knowledge_chunks` nên không vòng lặp, nhưng hãy kiểm tra).
- Đặt `embedding=NULL` mà quên `embedding_status='pending'`.
- Chạy debounce kiểu `sleep` làm kẹt worker: dùng `next_attempt_at`.

## 7. Báo cáo & dừng hỏi
Theo mẫu chung. Thêm: số liệu thời gian dựng 50.000 chunk giả (mục tiêu < 10 phút với Fake).
