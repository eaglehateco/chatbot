# T03 - Công cụ nhập dữ liệu dự án từ Excel/CSV

**Vai trò:** Kỹ sư backend (công cụ dòng lệnh).
**Phụ thuộc:** T00, T01 (schema + seed để thử), T02 (chuẩn hóa).
**Sở hữu:** `db/import/` (toàn bộ), `db/import/templates/` (file Excel mẫu).
**Đọc thêm:** tài liệu `design_doc\02_design_db.md`  mục 9 và Phụ lục A (cấu trúc sheet).

## 1. Mục tiêu
Cho đội kinh doanh điền Excel theo mẫu rồi chạy một lệnh để nạp/cập nhật dữ liệu dự án vào PostgreSQL, **an toàn** (kiểm tra kỹ, một transaction, báo lỗi theo dòng), **không làm hỏng dữ liệu đang chạy**.

## 2. Giao diện lệnh
```
pnpm import:xlsx <file.xlsx> [--dry-run] [--project <code>] [--prune] [--report <out.md>]
pnpm import:template <out.xlsx>      # sinh file mẫu có sẵn tiêu đề, dòng ví dụ, ghi chú
```
Kết nối DB bằng role `app_admin` (`DATABASE_URL_ADMIN`). Mã thoát: 0 thành công; 1 lỗi dữ liệu (không ghi gì); 2 lỗi hệ thống.

## 3. Đặc tả file (xem tài liệu `design_doc\02_design_db.md`  Phụ lục A)
Các sheet: `projects`, `buildings`, `units`, `amenities`, `sales_policies`, `faqs` (+ tùy chọn `documents` ở giai đoạn sau, **chưa làm**). Dòng 1 là tên cột (chấp nhận khác hoa/thường, khoảng trắng thừa). Cột có `*` bắt buộc. Sheet không có trong file thì bỏ qua (không xóa dữ liệu của sheet đó). Liên kết giữa sheet bằng `project_code` và `building_name`, không dùng UUID.

## 4. Việc cần làm
1. **Đọc file** bằng thư viện (`exceljs` hoặc `xlsx`), đọc cả CSV cho từng sheet (`--csv-dir`). Đọc giá trị ô dạng chuỗi gốc, **tự chuẩn hóa** (không tin kiểu ô Excel): bỏ khoảng trắng thừa, NBSP; số có dấu chấm/phẩy phân cách (`3.200.000.000`, `3,2 tỷ`, `3 200 000 000`) -> số VND nguyên (dùng `extractMoneyVnd`/phân tích riêng của T02 cho cột giá; cột diện tích dùng cách tương tự); ngày chấp nhận `dd/mm/yyyy`, `yyyy-mm-dd`, số serial Excel.
2. **Kiểm tra (validate) toàn bộ file trước khi ghi**, mỗi lỗi ghi `{sheet, dòng, cột, giá trị, thông báo}`:
   - `projects`: `code` (a-z, 0-9, `-`, duy nhất trong file), `name` bắt buộc; `status` thuộc `upcoming|selling|sold_out|handed_over`; `highlights` tách bằng `|`.
   - `buildings`: `project_code` tồn tại (trong file hoặc DB), `name` không trùng trong project.
   - `units`: `code` bắt buộc, không trùng trong cùng project; `status` thuộc `available|reserved|sold` (bắt buộc); `price` >= 0 hoặc trống (trống = chưa công bố giá, **không** đặt 0); `bedrooms/bathrooms/floor` số nguyên hợp lý (0-10 / 0-10 / -5-120); diện tích > 0 và `area_net <= area_gross` nếu có cả hai (nếu vi phạm: **cảnh báo**, không lỗi); `price_per_m2` nếu trống mà có giá + diện tích thì **không tự tính** (để NULL; ghi nhận cảnh báo). `building_name` phải khớp tòa của project.
   - `amenities`: `name` bắt buộc; `is_internal` hiểu `1/0/true/false/có/không`; khoảng cách >= 0.
   - `sales_policies`: `policy_type` thuộc `payment|discount|loan|booking|other`; `valid_to >= valid_from`; **cảnh báo** nếu `valid_to` đã qua.
   - `faqs`: câu hỏi và trả lời không rỗng; cảnh báo trùng câu hỏi (so không dấu, không hoa/thường).
   - Cảnh báo chung (không chặn): dữ liệu thiếu mô tả, căn không có giá nhưng `available`.
3. **Ghi dữ liệu** trong **một transaction**: upsert theo khóa tự nhiên (`projects.code`; `(project_id,name)` buildings; `(project_id,code)` units; amenities theo `(project_id,name)`; policies theo `(project_id,policy_type,title)`; faqs theo `(project_id,question)`). `UPDATE` chỉ khi có trường khác thật (so sánh giá trị) để tránh sinh sự kiện `outbox` thừa từ trigger. Sau khi ghi, in thống kê: tạo mới/cập nhật/không đổi/bỏ qua theo từng sheet.
4. **`--prune`** (tùy chọn, mặc định TẮT): với project có trong file, các bản ghi `faqs`, `sales_policies`, `amenities` có trong DB mà không có trong file sẽ được đặt `is_active=false` (không xóa). Với `units`, **không bao giờ** tự đổi trạng thái hay xóa: chỉ **liệt kê** trong báo cáo các căn có trong DB nhưng không có trong file, để kinh doanh tự quyết (an toàn dữ liệu bán hàng).
5. **`--dry-run`**: chạy toàn bộ validate + mô phỏng ghi (trong transaction rồi `ROLLBACK`), in báo cáo y hệt thật.
6. **Báo cáo** Markdown (`--report`): tóm tắt, bảng lỗi (nếu có), bảng cảnh báo, thống kê, danh sách căn đổi giá (cũ -> mới) và căn đổi trạng thái (để kinh doanh đối chiếu).
7. **Gom sự kiện:** vì trigger sinh nhiều `chunk.rebuild`, sau import ghi thêm 1 sự kiện `chunk.rebuild` mức project (`payload.op = "IMPORT"`) — nếu T04 chưa có handler cho `IMPORT`, vẫn ghi để T04 xử lý (thỏa thuận: worker gộp theo project trong 10 giây).
8. **Mẫu Excel** `import:template`: mỗi sheet có tiêu đề (có dấu `*`), 2 dòng ví dụ in nghiêng/xám, sheet `HUONG_DAN` giải thích từng cột và giá trị cho phép bằng tiếng Việt dễ hiểu. Dùng data validation (danh sách thả xuống) cho cột `status`, `policy_type`, `is_internal`.

## 5. Test bắt buộc
- Với file mẫu hợp lệ (tạo bằng code trong test): nạp vào DB test (`@app/test-infra`) đúng số lượng; chạy lần 2 -> 0 thay đổi và **0 sự kiện outbox mới do UPDATE rỗng**.
- Mỗi quy tắc validate ở mục 4.2 có ≥ 1 ca lỗi và báo đúng sheet/dòng/cột.
- Lỗi ở dòng 50 của sheet `units` -> không có bản ghi nào được ghi (kiểm tra DB sau khi chạy).
- `--dry-run` không đổi DB.
- Đổi giá 1 căn trong file -> đúng 1 căn cập nhật, báo cáo ghi giá cũ/mới.
- Giá viết `3,2 tỷ`, `3.200.000.000`, `3200000000` cho cùng kết quả.
- Ô có khoảng trắng thừa, chữ hoa/thường khác nhau trong tiêu đề vẫn đọc được.
- File thiếu sheet bắt buộc `projects` và cũng không có project trong DB -> lỗi rõ.
- Test hiệu năng: 5.000 căn nạp < 30 giây.

## 6. Tiêu chí hoàn thành (DoD)
- [ ] Các lệnh ở mục 2 chạy đúng; mã thoát đúng.
- [ ] Toàn bộ test qua; độ phủ >= 80%.
- [ ] `db/import/README.md` hướng dẫn **cho người không biết lập trình** (ảnh chụp không cần, nhưng từng bước rõ), kèm bảng lỗi thường gặp và cách sửa.
- [ ] File mẫu `db/import/templates/du-an-mau.xlsx` điền sẵn dữ liệu mẫu khớp seed T01 (để so sánh).

## 7. Không làm
Không xóa dữ liệu. Không động tới `knowledge_chunks` trực tiếp. Không import tài liệu PDF. Không dùng superuser.

## 8. Cạm bẫy
- Excel biến mã căn `A1-1205` hoặc số điện thoại thành ngày/số khoa học; đọc theo chuỗi gốc.
- Ô trống vs `0`: giá trống không được thành 0.
- `UPDATE` vô điều kiện làm trigger bắn hàng nghìn sự kiện.
- Sheet lớn đọc vào RAM: dùng stream nếu thư viện hỗ trợ, nhưng giữ đơn giản nếu < 20.000 dòng.

## 9. Báo cáo & dừng hỏi
Theo mẫu chung; đính kèm 1 báo cáo import mẫu thật (từ file mẫu) và 1 báo cáo có lỗi.
