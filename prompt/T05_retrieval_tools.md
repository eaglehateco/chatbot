# T05 - Dịch vụ truy xuất (Retrieval) và công cụ tra cứu cho AI

**Vai trò:** Kỹ sư backend (dữ liệu + tìm kiếm).
**Phụ thuộc:** T00, T01 (hàm SQL + seed), T02 (`FakeEmbeddingProvider`), T04 (chunk trong DB; hoặc chèn chunk tay trong test).
**Sở hữu:** `apps/api/src/modules/retrieval/`, `eval/retrieval/`.
**Đọc thêm:** tài liệu `design_doc\02_design_db.md`  mục 5.3, 6.3, 6.4; tài liệu `design_doc\03_design_system.md`  mục 4.3 (bước 4-6) và 5.2.

## 1. Mục tiêu
Cài đặt `RetrievalService` (mục 6 ngữ cảnh chung) và bộ **công cụ (tools)** cho LLM, đo được độ chính xác tra cứu, và có cơ chế **ngưỡng** để quyết định "đủ dữ liệu hay chuyển CSKH".

## 2. Việc cần làm
### 2.1 `RetrievalService` (repository)
- Cài đặt đúng interface. Mỗi phương thức gọi **hàm SQL có sẵn** (`hybrid_search`, `search_units`) hoặc truy vấn có tham số. Kết nối bằng role `app_chat`.
- Chuyển kiểu: `numeric` (chuỗi) -> `number`; snake_case -> camelCase; `vector` truyền vào dưới dạng chuỗi `'[0.1,0.2,...]'` ép `::vector`. Kiểm tra `embedding.length === 768`, sai thì ném lỗi rõ.
- `searchText`: `limit` mặc định `RETRIEVAL_TOP_K` (8), tối đa 12. Với `p_query` đưa vào full-text: **chuẩn hóa** (cắt 300 ký tự, bỏ ký tự điều khiển) trước khi gọi SQL.
- `searchUnits`: kiểm tra và **kẹp khoảng** trước khi gọi: `minPrice/maxPrice` 0..100 tỷ, `bedrooms` 0..10, diện tích 0..1000, `limit` 1..10 (mặc định 5), `projectIds` không rỗng và tối đa 20 phần tử. `minPrice > maxPrice` -> `AppError VALIDATION_ERROR`.
- `getUnitByCode`: so khớp **không phân biệt hoa/thường, bỏ khoảng trắng và dấu gạch lạ** (`a1 1205`, `A1-1205`, `a1-1205` cùng ra `A1-1205`); nếu mơ hồ (nhiều căn khớp) trả `null` (đừng đoán).
- `getUnitsByIds`: trả mọi trạng thái; validator (T08) dùng để kiểm tra lại giá/trạng thái **ngay thời điểm trả lời**.
- `getActivePolicies(projectId, type?, at = now)`: chỉ chính sách `is_active` và `valid_from <= at <= valid_to` (NULL = không giới hạn).
- `listAmenities`, `getProjectInfo` trả kiểu đã định nghĩa; `highlights` luôn là mảng chuỗi.
- Đo thời gian từng truy vấn, ghi log mức debug (không log nội dung câu hỏi nếu có SĐT: dùng `maskPii`).

### 2.2 Bộ công cụ cho LLM (`retrieval/tools/`)
Mỗi công cụ gồm: `ToolDef` (tên, mô tả tiếng Việt rõ ràng cho LLM, JSON Schema tham số), **zod schema** tham số, và hàm thực thi trả về đối tượng JSON gọn (đã bỏ trường thừa), kèm danh sách `sourceIds` mà kết quả đại diện (id căn/chính sách/tiện ích) để orchestrator đưa vào tập "nguồn hợp lệ".
- `search_units`: `min_price, max_price, bedrooms, min_area, max_area, direction, building` (tên tòa -> tra `building_id` trong project), `limit`. Mô tả nêu rõ: chỉ trả căn còn bán; đơn vị tiền là VND (số nguyên); không dùng khi khách hỏi một căn cụ thể (dùng `get_unit`).
- `get_unit`: `code`. Trả cả căn đã bán/đặt chỗ (kèm `status`) để AI nói đúng.
- `get_project_info`: `project_id` (nếu site chỉ có 1 dự án thì cho phép bỏ qua).
- `list_amenities`: `category?`, `internal?`.
- `get_sales_policy`: `policy_type?`.
- **Bảo mật công cụ:** mọi tham số đi qua zod; `project_id` do AI đưa vào **phải thuộc `projectIds` của site** (truyền vào ngữ cảnh thực thi), nếu không thì từ chối và trả lỗi công cụ (không để AI truy cập dự án ngoài phạm vi site). Kết quả công cụ không bao giờ chứa dữ liệu khách hàng.
- `ToolRunner.run(name, rawArgs, ctx) -> {ok, result, sourceIds} | {ok:false, error}`: lỗi tham số trả về `error` dạng thân thiện để LLM sửa (tối đa 1 lần thử lại do orchestrator quyết).

### 2.3 Ngưỡng truy xuất (`retrieval/threshold.ts`)
- `evaluateRetrieval(chunks, cfg)` trả `{ enough: boolean; topSimilarity: number|null; reason }`. `enough = topSimilarity >= RETRIEVAL_MIN_SIMILARITY`. Nếu không có chunk nào -> `enough=false`.
- Cấu hình ngưỡng đọc từ env, **có thể ghi đè theo site** (`sites.handoff_config.min_similarity` nếu có).

### 2.4 Đánh giá chất lượng tra cứu (`eval/retrieval/`)
- Tệp `eval/retrieval/questions.jsonl` >= 60 dòng dựa trên seed T01: `{id, group:'A'|'B', question, expected_source_types, expected_contains:[...]}`. Nhóm A: câu **có** đáp án (hồ bơi, bàn giao, chính sách thanh toán, căn 2PN dưới 3,5 tỷ, vị trí, trường học gần...; viết cả có dấu, không dấu, và có lỗi chính tả nhẹ). Nhóm B: câu **không có** đáp án trong seed (lãi suất ngân hàng cụ thể, phí gửi xe năm sau, thời tiết...).
- Script `pnpm eval:retrieval`: nhúng câu hỏi bằng embedding provider cấu hình (mặc định `FakeEmbeddingProvider` T02; có cờ dùng Gemini thật khi có khóa), gọi `searchText`, tính: **Hit@5** nhóm A (chunk đúng có nằm top 5), phân bố `topSimilarity` nhóm A vs nhóm B, và **ngưỡng tách tốt nhất** (ưu tiên recall nhóm B: không bỏ lọt câu thiếu dữ liệu). Xuất `docs/reports/T05-eval.md` kèm biểu đồ văn bản (histogram ASCII).
- Lưu ý trong báo cáo: kết quả với Fake embedding chỉ để kiểm tra đường ống, **ngưỡng thật phải hiệu chỉnh với Gemini embedding** (việc của T14).

## 3. Test bắt buộc
- Đơn vị: kẹp khoảng, chuẩn hóa mã căn, chuyển kiểu, ánh xạ cột, lỗi 768 chiều, từ chối `project_id` ngoài site, parse tham số công cụ (hợp lệ/sai kiểu/thiếu).
- Tích hợp (`@app/test-infra` + seed + chunk từ T04 hoặc chèn tay): `searchUnits` không trả căn `sold/reserved`; lọc hướng không dấu (`dong nam`). Quy ước giá NULL: **khi có đặt `minPrice` hoặc `maxPrice`, căn có `price` NULL bị loại; khi không lọc giá thì vẫn có thể xuất hiện** (xếp cuối). Viết test đúng quy ước này và ghi vào README module.
- `getUnitByCode('a1 1205')` ra đúng căn; mã không tồn tại -> `null`.
- `getActivePolicies` loại chính sách hết hạn trong seed.
- `searchText` chỉ trả chunk của `projectIds` truyền vào và `is_active`.
- `evaluateRetrieval` cho các biên (rỗng, bằng ngưỡng, dưới ngưỡng).
- Hiệu năng: 50.000 chunk -> `searchText` < 200 ms (p95 trên máy CI; nếu không đạt, báo cáo nguyên nhân).

## 4. Tiêu chí hoàn thành (DoD)
- [ ] Mọi phương thức `RetrievalService` hoạt động với seed; kiểu trả về khớp hợp đồng (không còn chuỗi cho số).
- [ ] 5 công cụ có ToolDef + zod + test; không công cụ nào truy cập được dự án ngoài phạm vi site.
- [ ] `pnpm eval:retrieval` chạy và ra báo cáo; Hit@5 nhóm A >= 90% với Fake embedding trên bộ 60 câu (nếu thấp, phân tích và sửa câu hỏi/chunk hoặc báo cáo nguyên nhân).
- [ ] README `modules/retrieval/README.md`: danh sách phương thức, quy ước lọc, cách thêm công cụ.

## 5. Không làm
Không gọi LLM. Không viết orchestrator, prompt, validator (T08). Không sửa SQL hàm của schema (nếu phát hiện lỗi, báo cáo).

## 6. Cạm bẫy
- Truyền mảng `uuid[]` cho `pg`: dùng `$1::uuid[]`.
- Nhúng chuỗi vector có nhiều chữ số thập phân làm truy vấn rất dài; làm tròn 6 chữ số.
- AI có thể gọi `search_units` với `bedrooms: "2"` (chuỗi): zod `coerce` cẩn thận nhưng từ chối giá trị vô nghĩa.
- `ILIKE` với `%` do AI đưa vào: tham số `direction` phải được thoát ký tự `%` `_`.

## 7. Báo cáo & dừng hỏi
Theo mẫu chung. Thêm: bảng kết quả eval (Hit@5, histogram), quy ước lọc giá NULL đã chọn.
