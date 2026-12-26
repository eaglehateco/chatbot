# Module Truy xuất (`apps/api/src/modules/retrieval`)

Module cài đặt hợp đồng `RetrievalService` (`@app/shared-types`), bộ 5 công cụ tra cứu cho LLM (`ToolRunner`), và hàm đánh giá ngưỡng truy xuất `evaluateRetrieval`. Toàn bộ truy vấn DB chạy bằng role `app_chat` (`DATABASE_URL`).

## 1. Danh sách phương thức `PgRetrievalService`

| Phương thức                                               | Nguồn SQL                                            | Ghi chú chính                                                                                                                                    |
| --------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `searchText({ projectIds, queryText, embedding, limit })` | `hybrid_search($1::uuid[], $2::vector(768), $3, $4)` | Kiểm tra đúng 768 chiều, làm tròn 6 chữ số, cắt `queryText <= 300` ký tự và bỏ ký tự điều khiển; `limit` mặc định 8, tối đa 12.                  |
| `searchUnits(filter)`                                     | `search_units(...)`                                  | Chỉ trả căn `available`, tối đa 10 căn (mặc định 5). Kẹp khoảng giá/diện tích/PN, thoát `%`/`_` cho `direction`.                                 |
| `getUnitByCode(projectIds, code)`                         | `SELECT ... FROM units`                              | Chuẩn hóa không phân biệt hoa/thường, bỏ khoảng trắng/dấu gạch (`a1 1205` -> `A1-1205`); trả mọi trạng thái; nếu mơ hồ (>1 căn khớp) trả `null`. |
| `getUnitsByIds(ids)`                                      | `SELECT ... FROM units WHERE id = ANY($1::uuid[])`   | Trả mọi trạng thái để validator (T08) kiểm tra lại giá/trạng thái tại thời điểm trả lời.                                                         |
| `getProjectInfo(projectId)`                               | `SELECT ... FROM projects WHERE is_active = true`    | `highlights` luôn là mảng `string[]`.                                                                                                            |
| `listAmenities(projectId, { category?, internal? })`      | `SELECT ... FROM amenities`                          | Lọc `category` không dấu (thoát `%`/`_`), lọc nội khu/xung quanh.                                                                                |
| `getActivePolicies(projectId, type?, at = now)`           | `SELECT ... FROM sales_policies`                     | Chỉ trả chính sách `is_active = true` và `valid_from <= at <= valid_to` (`NULL` = không giới hạn).                                               |
| `countUnits(filter)`                                      | `SELECT count(*) FROM units`                         | Tổng số căn khớp bộ lọc; điều kiện phải luôn giống hàm SQL `search_units` (có test so khớp).                                                     |
| `findUnitsByCode(projectIds, code)`                       | `SELECT ... FROM units`                              | Mọi căn mà mã khách gõ có thể chỉ tới; hơn 1 dòng là mơ hồ. Bỏ được tiền tố "căn", "căn hộ", "mã căn".                                           |
| `findBuildings(projectIds, name)`                         | `SELECT ... FROM buildings`                          | Tìm tòa theo tên, bỏ qua "tòa", "tòa nhà", "block", "tháp", "khối"; "A1" không khớp "Tòa A10". Hơn 1 dòng là mơ hồ.                              |

## 2. Quy ước lọc & chuẩn hóa

- **Quy ước giá `NULL` trong `searchUnits`:**
  - Khi **có đặt** `minPrice` hoặc `maxPrice`: các căn có `price IS NULL` (chưa công bố giá) **bị loại**.
  - Khi **không lọc theo giá**: các căn có `price IS NULL` **vẫn có thể xuất hiện** và được xếp cuối (`ORDER BY u.price ASC NULLS LAST`).
- **Kẹp khoảng đầu vào `searchUnits`:**
  - `projectIds`: bắt buộc không rỗng, tối đa 20 UUID.
  - `minPrice`, `maxPrice`: kẹp về `0 .. 100.000.000.000` (100 tỷ VND); nếu `minPrice > maxPrice` ném `AppError('VALIDATION_ERROR', 400)`.
  - `bedrooms`: kẹp về `0 .. 10`.
  - `minArea`, `maxArea`: kẹp về `0 .. 1.000` m²; nếu `minArea > maxArea` ném `AppError('VALIDATION_ERROR', 400)`.
  - `limit`: kẹp về `1 .. 10` (mặc định `5`).
- **Ngày hiệu lực chính sách:** tính theo ngày Việt Nam (UTC+7), không theo ngày UTC.
- **Dự án đã tắt** (`projects.is_active = false`): không trả căn, tòa, tiện ích hay chính sách. Riêng `getUnitsByIds` vẫn trả để validator kiểm tra lại.
- **Kết quả công cụ:** `search_units` trả `total` (tổng số khớp) và `returned` (số căn liệt kê). Khi mã căn hoặc tên tòa mơ hồ, công cụ trả `ambiguous: true` kèm `candidates` để AI hỏi lại khách. Site nhiều dự án có thêm `project_id` trong từng căn.
- **Giá trong công cụ:** phải là số nguyên VND đầy đủ, từ 100 triệu trở lên (`min_price` được phép là `0`); `3.5` hay `3500` bị từ chối kèm hướng dẫn.
- **Ép kiểu số:** toàn bộ cột `numeric` của PostgreSQL (`price`, `price_per_m2`, `area_gross_m2`, `area_net_m2`, `distance_km`) được chuyển sang kiểu `number` của JS ở tầng repository.
- **Bảo mật & nhật ký:** log mức `debug` đo `durationMs`, lọc `queryText` qua `maskPii()`; mọi công cụ bắt buộc xác thực `project_id` nằm trong `ctx.projectIds` của site.

## 3. Ngưỡng truy xuất (`threshold.ts`)

`evaluateRetrieval(chunks, cfg)` trả `{ enough, topSimilarity, threshold, reason }` với thứ tự ưu tiên ngưỡng:

1. `cfg.siteHandoffConfig.min_similarity` (ghi đè theo site từ bảng `sites.handoff_config`),
2. `cfg.minSimilarity` (truyền trực tiếp),
3. Biến môi trường `RETRIEVAL_MIN_SIMILARITY`,
4. Hằng số mặc định `0.55` (`@app/shared-types`).

## 4. Cách thêm công cụ LLM mới

1. Tạo một đối tượng triển khai `ExecutableTool<TArgs>` trong `tools/` gồm:
   - `def: ToolDef` (tên, mô tả tiếng Việt rõ ràng, JSON Schema tham số),
   - `schema: z.ZodType<TArgs>` (dùng `strict()` và kiểm tra chặt kiểu số/UUID),
   - `execute(args, ctx)`: luôn gọi `resolveAuthorizedSingleProjectId` hoặc `resolveAuthorizedProjectIds` trước khi truy vấn DB, và trả về `{ ok: true, result, sourceIds }` (không bao giờ trả dữ liệu khách hàng).
2. Đăng ký công cụ vào `BUILTIN_RETRIEVAL_TOOLS` (hoặc gọi `toolRunner.register(myTool)`).
3. Viết unit test kiểm tra cả đầu vào hợp lệ, sai kiểu, và từ chối `project_id` ngoài phạm vi site.
