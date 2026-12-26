# Hướng dẫn nhập dữ liệu dự án từ Excel (dành cho đội Kinh doanh & Vận hành)

Tài liệu này hướng dẫn từng bước để cập nhật bảng hàng, giá bán, tiện ích, chính sách và FAQ lên hệ thống Chatbox AI mà **không cần biết lập trình**.

---

## Bước 1: Lấy file Excel mẫu

Bạn có hai lựa chọn:

- Dùng ngay file mẫu đã điền sẵn dữ liệu minh họa _Sunrise Riverside_: `db/import/templates/du-an-mau.xlsx`.
- Hoặc nhờ kỹ thuật / tự chạy lệnh tạo một file mẫu trống mới có sẵn hướng dẫn và danh sách thả xuống:

```bash
pnpm import:template db/import/templates/mau-nhap-du-lieu.xlsx
```

---

## Bước 2: Điền dữ liệu vào Excel

Mở file Excel, đọc nhanh sheet **`HUONG_DAN`** trước khi nhập. Các sheet dữ liệu gồm:

1. **`projects`** — Thông tin tổng quan dự án (`code*`, `name*` bắt buộc).
2. **`buildings`** — Danh sách tòa/phân khu (`project_code*`, `name*` bắt buộc).
3. **`units`** — Bảng hàng từng căn (`project_code*`, `code*`, `status*` bắt buộc).
4. **`amenities`** — Tiện ích nội khu và xung quanh (`project_code*`, `name*` bắt buộc).
5. **`sales_policies`** — Chính sách thanh toán, chiết khấu, vay (`project_code*`, `policy_type*`, `title*`, `content*` bắt buộc).
6. **`faqs`** — Câu hỏi thường gặp đã duyệt (`project_code*`, `question*`, `answer*` bắt buộc).

### Lưu ý quan trọng khi điền Excel

- **Xóa các dòng ví dụ chữ xám in nghiêng** trước khi nạp dữ liệu thật.
- **Định dạng cột `code` (mã căn) thành Text** trong Excel để tránh Excel tự đổi mã như `A1-12` thành ngày tháng.
- **Căn chưa công bố giá:** hãy **để trống** ô `price`, **tuyệt đối không điền `0`** (điền `0` nghĩa là bán giá 0 đồng).
- **Cách nhập giá tiền:** mỗi ô đúng một số tiền, chấp nhận `3200000000`, `3.200.000.000`, `3,2 tỷ`, `3 tỷ 200 triệu`, `850 triệu`. Khoảng giá (`3-3,5 tỷ`), chữ kèm theo (`từ 3 tỷ`) và đơn giá `/m2` trong cột `price` bị báo lỗi; ghi chú đặt ở `price_note`, đơn giá đặt ở `price_per_m2`.
- **Cách nhập diện tích:** tối đa 2 số lẻ (`68,5`), nhiều hơn sẽ được làm tròn. Với căn hộ, không gõ dạng `1.200` vì không rõ là 1200 hay 1,2: hãy gõ `1200`.
- **Công thức Excel:** ô lỗi (`#REF!`, `#N/A`) hoặc công thức trả về rỗng bị báo lỗi. Nên dán giá trị (Paste Values) trước khi nạp.
- **Cột không có trong file** thì giá trị cũ trên hệ thống được giữ nguyên (có cảnh báo). **Cột có nhưng ô để trống** thì giá trị cũ bị xóa trống.
- **Cách nhập ngày:** chấp nhận `31/12/2027`, `2027-12-31`, hoặc chọn ô kiểu Date của Excel.
- **Chỉ cần cập nhật bảng giá (`units`)?** Bạn có thể chỉ giữ sheet `units` trong file — các sheet khác không có trong file sẽ được giữ nguyên, không bị xóa.

---

## Bước 3: Chạy thử (`--dry-run`) trước khi ghi thật

Luôn chạy thử để kiểm tra lỗi chính tả, sai định dạng, xem trước danh sách căn đổi giá/đổi trạng thái mà **không làm thay đổi dữ liệu đang chạy**:

```bash
pnpm import:xlsx duong-dan/file-cua-ban.xlsx --dry-run --report bao-cao-thu.md
```

Mở file `bao-cao-thu.md` để rà soát:

- Nếu có bảng **Lỗi dữ liệu**: sửa đúng dòng/cột báo trong bảng rồi chạy thử lại.
- Kiểm tra kỹ bảng **Danh sách căn đổi giá** và **Danh sách căn đổi trạng thái**.

---

## Bước 4: Nạp dữ liệu thật vào hệ thống

Khi chạy thử đã báo **THÀNH CÔNG** và số liệu chính xác, bỏ `--dry-run` để ghi thật:

```bash
pnpm import:xlsx duong-dan/file-cua-ban.xlsx --report bao-cao-nhap.md
```

### Các tùy chọn bổ sung

- `--project <mã_dự_án>`: chỉ nhập dữ liệu của đúng 1 dự án trong file nhiều dự án. Dòng để trống mã dự án vẫn bị báo lỗi.
- `--prune`: ẩn (`is_active = false`) các `faqs` và `sales_policies` cũ không còn xuất hiện trong file. **Lưu ý an toàn:** hệ thống **không bao giờ tự xóa hoặc tự đổi trạng thái căn hộ (`units`)** — những căn có trên hệ thống nhưng thiếu trong file sẽ được liệt kê riêng trong báo cáo để kinh doanh tự kiểm tra. Nếu sheet không có dòng nào của dự án (chỉ có tiêu đề), `--prune` bỏ qua và cảnh báo, không ẩn dữ liệu cũ.
- `--csv-dir <thư_mục>`: dùng nếu xuất từng sheet ra file `.csv` (`projects.csv`, `units.csv`, ...) thay vì `.xlsx`.

---

## Bảng lỗi thường gặp và cách sửa

| Thông báo lỗi                                                  | Nguyên nhân                                                                           | Cách sửa                                                                          |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `Thiếu mã dự án (code)` / `project_code "..." không tồn tại`   | Mã dự án trong sheet con gõ sai hoặc chưa có trong sheet `projects` / hệ thống        | So khớp chính xác chữ trong cột `project_code` với cột `code` ở sheet `projects`. |
| `Tòa "..." không thuộc dự án "..."`                            | Tên tòa ở sheet `units` khác tên trong sheet `buildings` (ví dụ `Toa A1` vs `Tòa A1`) | Copy đúng nguyên văn cột `name` từ sheet `buildings` sang `building_name`.        |
| `Trùng mã căn "..." trong dự án`                               | Có 2 dòng cùng mã căn trong sheet `units`                                             | Kiểm tra số dòng báo lỗi, xóa hoặc sửa dòng trùng.                                |
| `Trạng thái căn phải thuộc: available, reserved, sold`         | Gõ tiếng Việt ("Còn trống") hoặc gõ sai chính tả                                      | Chọn đúng giá trị từ danh sách thả xuống (`available`, `reserved`, `sold`).       |
| `Giá tiền không được âm` / `Giá tiền không hợp lệ`             | Ô giá chứa chữ lạ hoặc dấu `-`                                                        | Nhập số VND (`3.200.000.000`, `3,2 tỷ`) hoặc để trống nếu chưa có giá.            |
| `Ngày hết hạn nhỏ hơn ngày hiệu lực`                           | `valid_to < valid_from` ở sheet `sales_policies`                                      | Sửa lại ngày `valid_from` hoặc `valid_to` cho đúng trình tự thời gian.            |
| `Định dạng ngày không hợp lệ`                                  | Nhập ngày sai lịch (ví dụ `30/02/2026`) hoặc sai kiểu                                 | Nhập theo định dạng `dd/mm/yyyy` (ví dụ `31/12/2027`).                            |
| `Chỉ có năm "..."`                                             | Ô ngày chỉ ghi năm                                                                    | Nhập đủ ngày, ví dụ `31/12/2027`.                                                 |
| `Đây là đơn giá theo m2`                                       | Nhập đơn giá vào cột `price`                                                          | Chuyển sang cột `price_per_m2`.                                                   |
| `không rõ là phần nghìn hay phần thập phân`                    | Diện tích dạng `1.200`                                                                | Gõ `1200` hoặc `1,2`.                                                             |
| `Ô bị lỗi công thức Excel` / `Công thức chưa có kết quả`       | Ô chứa `#REF!`, `#N/A` hoặc công thức rỗng                                            | Sửa công thức, dán giá trị hoặc xóa hẳn ô.                                        |
| `Trùng tiện ích` / `Trùng chính sách` / `Trùng câu hỏi`        | Hai dòng cùng khóa trong một dự án                                                    | Giữ lại một dòng.                                                                 |
| `File không có các cột này` _(Cảnh báo)_                       | Thiếu cột trong sheet                                                                 | Không chặn nạp; giá trị cũ được giữ nguyên.                                       |
| `Tên cột không nhận ra` _(Cảnh báo)_                           | Gõ sai tên cột ở dòng tiêu đề                                                         | Sửa lại đúng tên cột như file mẫu.                                                |
| `giá thấp bất thường` _(Cảnh báo)_                             | Giá dưới 100 triệu, thường do thiếu đơn vị                                            | Kiểm tra lại, ví dụ `3.200` phải là `3.200.000.000`.                              |
| `Chính sách đã hết hạn` _(Cảnh báo)_                           | `valid_to` đã qua ngày hiện tại                                                       | Không chặn nạp, nhưng AI sẽ tự bỏ qua chính sách hết hạn; nên cập nhật hoặc ẩn.   |
| `Căn trạng thái available nhưng chưa công bố giá` _(Cảnh báo)_ | Ô `price` đang để trống                                                               | Không chặn nạp; AI sẽ không nêu giá của căn này cho tới khi bạn điền giá.         |
