**TÀI LIỆU DỰ ÁN**

**Thiết kế cơ sở dữ liệu**

Chatbox AI tư vấn bất động sản - PostgreSQL tự host

| **Thông tin** | **Nội dung** |
| --- | --- |
| **Tài liệu** | Thiết kế cơ sở dữ liệu (Database Design Document) |
| **Phiên bản** | 1.0 |
| **Ngày lập** | 21/12/2026 |
| **Hệ quản trị** | PostgreSQL 16 trở lên, pgvector, unaccent, pg\_trgm, pgcrypto |
| **Tài liệu đi kèm** | schema.sql (script tạo CSDL, đã chạy thử), Thiết kế hệ thống, Kế hoạch triển khai |
| **Đối tượng đọc** | Lập trình viên backend, DBA, người quản lý dữ liệu dự án, đội bảo mật |

**Mục lục**

1. Giới thiệu

2. Tổng quan thiết kế

3. Nguyên tắc thiết kế để AI lấy dữ liệu chính xác

4. Từ điển dữ liệu (21 bảng)

5. Kho tri thức AI (knowledge\_chunks)

6. Hàm, trigger và view

7. Bảo mật dữ liệu

8. Hiệu năng và vận hành

9. Quy trình nạp và cập nhật dữ liệu

10. Truy vấn mẫu

Phụ lục A. Mẫu file Excel nhập dữ liệu dự án

# 1. Giới thiệu

## 1.1 Mục đích

Tài liệu mô tả cơ sở dữ liệu PostgreSQL phục vụ chatbox AI tư vấn bất động sản. Cơ sở dữ liệu này làm ba việc cùng lúc: lưu dữ liệu dự án, lưu khách hàng cùng lịch sử trò chuyện, và là **nguồn dữ liệu duy nhất** mà AI được phép dùng để trả lời.

## 1.2 Phạm vi

* Thông tin dự án, tòa, căn hộ, tiện ích, chính sách bán hàng, câu hỏi thường gặp, tài liệu dự án.
* Kho tri thức dạng vector và full-text để AI tra cứu (RAG).
* Khách hàng, phiên chat, từng tin nhắn.
* Ticket chuyển CSKH, nhân viên trực, lịch trực, thông báo Messenger, token của Facebook Page.
* Hàng đợi sự kiện (outbox) và nhật ký kiểm toán.

## 1.3 Công nghệ

| **Thành phần** | **Vai trò** | **Ghi chú** |
| --- | --- | --- |
| PostgreSQL 16+ | Lưu trữ quan hệ, JSONB, full-text | Tự host, một cơ sở dữ liệu cho mọi thứ để đơn giản vận hành |
| pgvector | Lưu và tìm kiếm vector ngữ nghĩa | Chỉ mục HNSW, khoảng cách cosine. Khuyến nghị bản 0.8 trở lên |
| unaccent | Bỏ dấu tiếng Việt | Khách gõ "dong nam" vẫn khớp "Đông Nam" |
| pg\_trgm | Tìm gần đúng | Dùng cho mã căn, tên tòa gõ sai chính tả |
| pgcrypto | Sinh UUID | Hàm gen\_random\_uuid() |

|  |
| --- |
| **Vì sao không dùng Prisma/TypeORM cho toàn bộ?** Các ORM này hỗ trợ kém cột vector, cột tsvector sinh tự động và hàm SQL tùy biến. Đề xuất dùng migration bằng SQL thuần (node-pg-migrate hoặc Flyway) và truy vấn bằng thư viện nhẹ như Kysely hoặc node-postgres. |

## 1.4 Quy ước đặt tên

* Tên bảng, cột: chữ thường, snake\_case, số nhiều cho bảng (units, customers).
* Khóa chính: id kiểu UUID (gen\_random\_uuid()). Riêng bảng log lớn (outbox\_events, audit\_logs) dùng bigserial.
* Khóa ngoại: <tên\_bảng\_số\_ít>\_id. Thời gian luôn dùng timestamptz (lưu UTC, hiển thị giờ Việt Nam ở tầng ứng dụng).
* Tiền tệ: VND, kiểu numeric(16,0), không dùng số thực dấu phẩy động.
* Cột mã hóa có hậu tố \_enc, cột băm có hậu tố \_hash.

# 2. Tổng quan thiết kế

## 2.1 Các nhóm bảng

| **Nhóm** | **Bảng** | **Vai trò** |
| --- | --- | --- |
| Nhóm A. Cấu hình hệ thống | ai\_prompts, sites | Cấu hình website nhúng, bộ prompt AI |
| Nhóm B. Dữ liệu dự án bất động sản | projects, buildings, units, amenities, sales\_policies, faqs, project\_documents | Dữ liệu gốc do đội kinh doanh quản lý, là "sự thật" của hệ thống |
| Nhóm C. Kho tri thức cho AI | knowledge\_chunks | Bản sao đã xử lý của nhóm B để AI tra cứu nhanh bằng vector và từ khóa |
| Nhóm D. Khách hàng và hội thoại | customers, chat\_sessions, chat\_messages | Người dùng chatbox và toàn bộ lịch sử trò chuyện |
| Nhóm E. Chuyển CSKH và tích hợp Facebook Messenger | staff\_members, staff\_shifts, handoff\_tickets, notification\_deliveries, meta\_page\_credentials, meta\_webhook\_events | Chuyển câu hỏi AI không trả lời được cho nhân viên trực qua Facebook Messenger |
| Nhóm F. Vận hành và kiểm toán | outbox\_events, audit\_logs | Hàng đợi bất đồng bộ và nhật ký kiểm toán |

## 2.2 Sơ đồ quan hệ

sites ──┬──< customers ──< chat\_sessions ──< chat\_messages

│ │ │ │

│ │ └───────┐ │

│ └──< handoff\_tickets >────┴───────┘

│ │ └──< notification\_deliveries >── staff\_members ──< staff\_shifts

│ └── (assigned\_staff\_id) ───────────────────┘

└── project\_ids[] ──> projects ──┬──< buildings ──< units

├──< amenities

├──< sales\_policies

├──< faqs

├──< project\_documents

└──< knowledge\_chunks (sinh tự động từ các bảng bên trên)

ai\_prompts ──< sites, chat\_messages outbox\_events: hàng đợi sự kiện dùng chung

meta\_page\_credentials, meta\_webhook\_events: tích hợp Meta audit\_logs: nhật ký truy cập dữ liệu nhạy cảm

## 2.3 Danh sách quan hệ

| **Bảng cha** | **Bảng con** | **Quan hệ** | **Khi xóa cha** |
| --- | --- | --- | --- |
| projects | buildings, units, amenities, sales\_policies, faqs, project\_documents, knowledge\_chunks | 1 - nhiều | Xóa theo (CASCADE) |
| buildings | units | 1 - nhiều | building\_id về NULL |
| sites | customers, chat\_sessions | 1 - nhiều | Không cho xóa (RESTRICT) |
| sites | projects | nhiều - nhiều | Qua mảng sites.project\_ids (không có khóa ngoại cứng) |
| customers | chat\_sessions, handoff\_tickets | 1 - nhiều | Không cho xóa; dùng ẩn danh hóa (anonymized\_at) |
| chat\_sessions | chat\_messages | 1 - nhiều | Xóa theo (CASCADE) |
| chat\_messages | handoff\_tickets | 1 - nhiều | Không cho xóa |
| handoff\_tickets | notification\_deliveries | 1 - nhiều | Xóa theo (CASCADE) |
| staff\_members | staff\_shifts, notification\_deliveries, handoff\_tickets | 1 - nhiều | staff\_shifts xóa theo, bảng khác giữ |
| ai\_prompts | sites, chat\_messages | 1 - nhiều | Không cho xóa prompt đã dùng |

# 3. Nguyên tắc thiết kế để AI lấy dữ liệu chính xác

Đây là phần quan trọng nhất của thiết kế, vì quyết định AI có trả lời đúng hay không.

1. **Dữ liệu thay đổi nhanh đọc trực tiếp từ bảng, không đọc từ vector.** Giá và trạng thái căn (units.price, units.status) thay đổi hằng ngày. Nếu chỉ dựa vào vector thì AI có thể nói giá cũ hoặc gợi ý căn đã bán. Vì vậy AI gọi hàm search\_units() để lấy số liệu mới nhất.
2. **Dữ liệu mô tả được chuyển thành văn bản tiếng Việt tự nhiên rồi mới tạo vector.** Một chunk phải tự đủ ngữ cảnh, ví dụ "Căn A1-1205, tòa A1, tầng 12, 2 phòng ngủ, 68 m2...". Không dùng JSON thô vì vector hiểu kém.
3. **Tìm kiếm lai (hybrid).** Vector giỏi hiểu ý ("chỗ cho con chơi" khớp "khu vui chơi trẻ em"), full-text giỏi khớp từ chính xác (mã căn, tên tòa). Hai kết quả được hợp nhất bằng thuật toán RRF.
4. **Mọi câu trả lời phải truy được nguồn.** AI trả về danh sách source\_ids, hệ thống lưu vào chat\_messages.source\_chunk\_ids. Không có nguồn thì không cho phép trả lời.
5. **Chỉ embed lại khi nội dung đổi.** Cột content\_hash so sánh với bản cũ, tiết kiệm chi phí và thời gian.
6. **Có công tắc tắt dữ liệu.** is\_active = false ở dự án, chính sách, tài liệu hay chunk sẽ khiến AI ngừng dùng ngay lập tức, dùng khi phát hiện dữ liệu sai.
7. **Văn bản nhạy cảm do con người duyệt.** Pháp lý, chiết khấu, tiến độ chỉ lấy nguyên văn từ projects.legal\_status và sales\_policies. AI không được diễn giải thêm.

# 4. Từ điển dữ liệu

Với mỗi bảng, phần dưới liệt kê cột, kiểu dữ liệu, ràng buộc và ý nghĩa. Script đầy đủ nằm trong file schema.sql.

## Nhóm A. Cấu hình hệ thống

### 4.1. Bảng ai\_prompts

Lưu các phiên bản system prompt và persona của trợ lý AI. Cho phép đổi prompt không cần deploy và quay lui khi prompt mới kém hơn.

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| name | text | NOT NULL | Tên bộ prompt, ví dụ "sale\_default" |
| version | int | NOT NULL DEFAULT 1 | Số phiên bản tăng dần |
| system\_prompt | text | NOT NULL | Nội dung system prompt (có biến {{...}}) |
| persona | jsonb | NOT NULL DEFAULT '{}' | Tên trợ lý, giọng điệu, cách xưng hô, câu chào mẫu |
| output\_schema | jsonb |  | JSON Schema đầu ra bắt buộc của LLM |
| is\_active | boolean | NOT NULL DEFAULT false | Bản đang dùng |
| created\_by | text |  | Người tạo |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm tạo |

* Ràng buộc: UNIQUE (name, version)

### 4.2. Bảng sites

Mỗi website nhúng chatbox là một bản ghi. Quyết định origin nào được gọi API, tư vấn dự án nào, dùng LLM nào.

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| name | text | NOT NULL | Tên website |
| site\_key | text | NOT NULL UNIQUE | Khóa công khai gắn trong thẻ script (không phải bí mật) |
| allowed\_origins | text[] | NOT NULL | Danh sách origin được phép, ví dụ https://abc.vn |
| project\_ids | uuid[] | NOT NULL DEFAULT '{}' | Các dự án mà website này được tư vấn |
| llm\_config | jsonb | NOT NULL DEFAULT '{}' | Cấu hình LLM: provider chính, model, provider dự phòng, temperature, max\_output\_tokens |
| prompt\_id | uuid | REFERENCES ai\_prompts(id) | Bộ prompt dùng cho site |
| handoff\_config | jsonb | NOT NULL DEFAULT '{}' | Phút chờ nhận ticket trước khi leo thang, email dự phòng, giờ làm việc; `channels` = kênh nhận ticket bật/tắt (messenger, zalo\_bot) |
| rate\_limit\_config | jsonb | NOT NULL DEFAULT '{}' | Giới hạn tin/phút, tin/phiên, token/ngày |
| widget\_config | jsonb | NOT NULL DEFAULT '{}' | Màu sắc, logo, lời chào, vị trí nút chat |
| is\_active | boolean | NOT NULL DEFAULT true | Tắt = widget ngừng hoạt động (công tắc khẩn cấp) |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm tạo |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm cập nhật (trigger tự set) |

## Nhóm B. Dữ liệu dự án bất động sản

### 4.3. Bảng projects

Thông tin tổng quan dự án bất động sản.

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| code | text | NOT NULL UNIQUE | Mã dự án nội bộ |
| name | text | NOT NULL | Tên dự án |
| developer | text |  | Chủ đầu tư |
| project\_type | text |  | Loại hình: chung cư, nhà phố, biệt thự, đất nền... |
| address | text |  | Địa chỉ |
| district | text |  | Quận/huyện |
| city | text |  | Tỉnh/thành phố |
| lat | numeric(9,6) |  | Vĩ độ |
| lng | numeric(9,6) |  | Kinh độ |
| total\_area\_m2 | numeric(14,2) |  | Tổng diện tích dự án |
| total\_units | int |  | Tổng số căn/sản phẩm |
| handover\_date | date |  | Dự kiến bàn giao |
| legal\_status | text |  | Tình trạng pháp lý (nguyên văn do bộ phận pháp chế duyệt) |
| description | text |  | Mô tả tổng quan |
| highlights | jsonb | NOT NULL DEFAULT '[]' | Điểm nổi bật dạng danh sách chuỗi |
| status | text | NOT NULL DEFAULT 'selling' CHECK (status IN ('upcoming','selling','sold\_out','handed\_over')) | Trạng thái bán hàng |
| is\_active | boolean | NOT NULL DEFAULT true | Cho phép AI sử dụng dự án này |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm tạo |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm cập nhật (trigger tự set) |

* Chỉ mục: idx\_projects\_active ON projects (is\_active, status)

### 4.4. Bảng buildings

Tòa/khối/phân khu trong dự án.

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| project\_id | uuid | NOT NULL REFERENCES projects(id) ON DELETE CASCADE | Dự án |
| name | text | NOT NULL | Tên tòa/phân khu |
| total\_floors | int |  | Số tầng |
| description | text |  | Mô tả |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm tạo |

* Ràng buộc: UNIQUE (project\_id, name)

### 4.5. Bảng units

Căn hộ/sản phẩm bán. Giá và trạng thái luôn được AI đọc trực tiếp từ bảng này (không dựa vào vector) vì thay đổi thường xuyên.

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| project\_id | uuid | NOT NULL REFERENCES projects(id) ON DELETE CASCADE | Dự án |
| building\_id | uuid | REFERENCES buildings(id) ON DELETE SET NULL | Tòa/phân khu |
| code | text | NOT NULL | Mã căn, ví dụ A1-1205 |
| floor | int |  | Tầng |
| unit\_type | text |  | Loại: studio, 1PN, 2PN, shophouse... |
| bedrooms | smallint |  | Số phòng ngủ |
| bathrooms | smallint |  | Số phòng tắm/WC |
| area\_gross\_m2 | numeric(8,2) |  | Diện tích tim tường |
| area\_net\_m2 | numeric(8,2) |  | Diện tích thông thủy |
| direction | text |  | Hướng căn |
| balcony\_direction | text |  | Hướng ban công |
| view | text |  | View (sông, công viên, nội khu...) |
| price | numeric(16,0) |  | Giá bán (VND). NULL = chưa công bố, AI không được nêu giá |
| price\_per\_m2 | numeric(14,0) |  | Đơn giá/m2 (VND) |
| price\_note | text |  | Ghi chú giá: đã/chưa VAT, kinh phí bảo trì... |
| status | text | NOT NULL DEFAULT 'available' CHECK (status IN ('available','reserved','sold')) | Trạng thái căn |
| floorplan\_url | text |  | Link mặt bằng |
| features | jsonb | NOT NULL DEFAULT '{}' | Thuộc tính mở rộng: nội thất bàn giao, số chỗ đỗ xe... |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm tạo |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm cập nhật (trigger tự set) |

* Ràng buộc: UNIQUE (project\_id, code)
* Ràng buộc: CHECK (price IS NULL OR price >= 0)
* Chỉ mục: idx\_units\_search ON units (project\_id, status, bedrooms, price)
* Chỉ mục: idx\_units\_building ON units (building\_id)

### 4.6. Bảng amenities

Tiện ích nội khu và tiện ích xung quanh dự án.

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| project\_id | uuid | NOT NULL REFERENCES projects(id) ON DELETE CASCADE | Dự án |
| category | text |  | Nhóm: giáo dục, y tế, thể thao, thương mại, giao thông... |
| name | text | NOT NULL | Tên tiện ích |
| description | text |  | Mô tả |
| is\_internal | boolean | NOT NULL DEFAULT true | true = nội khu, false = xung quanh |
| distance\_km | numeric(6,2) |  | Khoảng cách tới dự án (km) |
| travel\_min | int |  | Thời gian di chuyển (phút) |
| sort\_order | int | NOT NULL DEFAULT 0 | Thứ tự hiển thị |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm tạo |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm cập nhật (trigger tự set) |

* Chỉ mục: idx\_amenities\_project ON amenities (project\_id, is\_internal)

### 4.7. Bảng sales\_policies

Chính sách bán hàng: thanh toán, vay, ưu đãi, đặt chỗ. Đây là nguồn duy nhất để AI nói về chiết khấu hay ưu đãi.

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| project\_id | uuid | NOT NULL REFERENCES projects(id) ON DELETE CASCADE | Dự án |
| policy\_type | text | NOT NULL | payment | discount | loan | booking | other |
| title | text | NOT NULL | Tiêu đề chính sách |
| content | text | NOT NULL | Nội dung chi tiết |
| valid\_from | date |  | Hiệu lực từ |
| valid\_to | date |  | Hiệu lực đến (NULL = chưa xác định hết hạn) |
| is\_active | boolean | NOT NULL DEFAULT true | Đang áp dụng |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm tạo |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm cập nhật (trigger tự set) |

* Chỉ mục: idx\_policies\_project ON sales\_policies (project\_id, policy\_type) WHERE is\_active

### 4.8. Bảng faqs

Câu hỏi thường gặp do đội kinh doanh soạn sẵn. Câu trả lời ở đây có độ tin cậy cao nhất.

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| project\_id | uuid | NOT NULL REFERENCES projects(id) ON DELETE CASCADE | Dự án |
| question | text | NOT NULL | Câu hỏi |
| answer | text | NOT NULL | Câu trả lời đã duyệt |
| sort\_order | int | NOT NULL DEFAULT 0 | Thứ tự |
| is\_active | boolean | NOT NULL DEFAULT true | Đang dùng |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm tạo |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm cập nhật (trigger tự set) |

* Chỉ mục: idx\_faqs\_project ON faqs (project\_id) WHERE is\_active

### 4.9. Bảng project\_documents

Tài liệu dự án (brochure, bảng giá, hồ sơ pháp lý...). Văn bản trích xuất được cắt thành nhiều chunk để AI tra cứu.

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| project\_id | uuid | NOT NULL REFERENCES projects(id) ON DELETE CASCADE | Dự án |
| title | text | NOT NULL | Tên tài liệu |
| doc\_type | text |  | brochure | legal | price\_list | contract | other |
| file\_url | text |  | Đường dẫn file gốc |
| extracted\_text | text |  | Văn bản đã trích xuất từ file |
| version | text |  | Phiên bản tài liệu |
| is\_active | boolean | NOT NULL DEFAULT true | Cho phép AI dùng |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm tạo |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm cập nhật (trigger tự set) |

* Chỉ mục: idx\_docs\_project ON project\_documents (project\_id) WHERE is\_active

## Nhóm C. Kho tri thức cho AI

### 4.10. Bảng knowledge\_chunks

Kho tri thức AI. Mỗi dòng là một đoạn văn bản tiếng Việt tự đủ ngữ cảnh, sinh tự động từ các bảng nhóm B. AI chỉ được phép trả lời dựa trên nội dung lấy từ bảng này và từ các hàm tra cứu có cấu trúc.

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| project\_id | uuid | NOT NULL REFERENCES projects(id) ON DELETE CASCADE | Dự án (dùng để lọc nhanh) |
| source\_type | text | NOT NULL CHECK (source\_type IN ('project','building','unit','amenity','policy','faq','document')) | Nguồn sinh ra chunk |
| source\_id | uuid | NOT NULL | Id bản ghi nguồn |
| chunk\_index | int | NOT NULL DEFAULT 0 | Thứ tự chunk khi một nguồn được cắt nhiều đoạn |
| title | text |  | Tiêu đề ngắn để hiển thị nguồn |
| content | text | NOT NULL | Nội dung chunk |
| metadata | jsonb | NOT NULL DEFAULT '{}' | Thuộc tính lọc: bedrooms, price, status, category... |
| embedding | vector(768) |  | Vector ngữ nghĩa (NULL khi chưa embed) |
| embedding\_model | text |  | Tên model đã tạo vector (để biết khi đổi model) |
| embedding\_status | text | NOT NULL DEFAULT 'pending' CHECK (embedding\_status IN ('pending','done','failed')) | Trạng thái embedding |
| content\_hash | text | NOT NULL | SHA-256 của content, chỉ embed lại khi hash đổi |
| token\_count | int |  | Số token ước tính |
| tsv | tsvector | GENERATED (sinh tự động) | Chỉ mục full-text không dấu (tự sinh) |
| is\_active | boolean | NOT NULL DEFAULT true | false = AI không được dùng chunk này |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm tạo |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm cập nhật (trigger tự set) |

* Ràng buộc: UNIQUE (source\_type, source\_id, chunk\_index)
* Chỉ mục: idx\_kc\_vec ON knowledge\_chunks USING hnsw (embedding vector\_cosine\_ops) WITH (m = 16, ef\_construction = 64)
* Chỉ mục: idx\_kc\_tsv ON knowledge\_chunks USING gin (tsv)
* Chỉ mục: idx\_kc\_project ON knowledge\_chunks (project\_id, source\_type) WHERE is\_active
* Chỉ mục: idx\_kc\_pending ON knowledge\_chunks (embedding\_status) WHERE embedding\_status <> 'done'
* Chỉ mục: idx\_kc\_meta ON knowledge\_chunks USING gin (metadata jsonb\_path\_ops)

## Nhóm D. Khách hàng và hội thoại

### 4.11. Bảng customers

Khách hàng đăng ký trước khi chat. SĐT và email được mã hóa ở tầng ứng dụng; cột \_hash dùng để tìm kiếm và chống trùng mà không cần giải mã.

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| site\_id | uuid | NOT NULL REFERENCES sites(id) | Website khách đăng ký |
| full\_name | text | NOT NULL | Tên khách (được phép đưa vào prompt AI để xưng hô) |
| phone\_enc | bytea |  | SĐT mã hóa AES-256-GCM |
| phone\_hash | bytea |  | HMAC-SHA256 của SĐT đã chuẩn hóa (E.164) |
| phone\_last4 | char(4) |  | 4 số cuối để hiển thị che |
| email\_enc | bytea |  | Email mã hóa AES-256-GCM |
| email\_hash | bytea |  | HMAC-SHA256 của email đã chuẩn hóa (chữ thường) |
| consent\_at | timestamptz | NOT NULL | Thời điểm đồng ý xử lý dữ liệu cá nhân |
| consent\_version | text | NOT NULL | Phiên bản văn bản đồng ý đã hiển thị |
| source\_url | text |  | Trang khách đang xem khi đăng ký |
| utm | jsonb | NOT NULL DEFAULT '{}' | Thông tin chiến dịch quảng cáo |
| profile | jsonb | NOT NULL DEFAULT '{}' | Hồ sơ nhu cầu: budget\_max, bedrooms, purpose, timeline, area... |
| lead\_score | smallint | NOT NULL DEFAULT 0 CHECK (lead\_score BETWEEN 0 AND 100) | Điểm tiềm năng 0-100 |
| lead\_status | text | NOT NULL DEFAULT 'new' CHECK (lead\_status IN ('new','engaged','hot','handed\_over','closed')) | Trạng thái lead |
| last\_seen\_at | timestamptz |  | Lần hoạt động cuối |
| anonymized\_at | timestamptz |  | Thời điểm ẩn danh hóa (xóa theo yêu cầu hoặc hết hạn lưu trữ) |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm tạo |

* Ràng buộc: CHECK (phone\_hash IS NOT NULL OR email\_hash IS NOT NULL OR anonymized\_at IS NOT NULL)
* Chỉ mục: UNIQUE uq\_cust\_phone ON customers (site\_id, phone\_hash) WHERE phone\_hash IS NOT NULL
* Chỉ mục: UNIQUE uq\_cust\_email ON customers (site\_id, email\_hash) WHERE email\_hash IS NOT NULL
* Chỉ mục: idx\_cust\_lead ON customers (site\_id, lead\_status, lead\_score DESC)

### 4.12. Bảng chat\_sessions

Một phiên trò chuyện của khách. Lưu bản tóm tắt để giảm số token đưa vào prompt.

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| customer\_id | uuid | NOT NULL REFERENCES customers(id) | Khách hàng |
| site\_id | uuid | NOT NULL REFERENCES sites(id) | Website |
| project\_id | uuid | REFERENCES projects(id) | Dự án đang tư vấn chính (nếu xác định được) |
| status | text | NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed','handed\_over')) | Trạng thái phiên |
| summary | text |  | Tóm tắt hội thoại do AI tạo |
| summary\_updated\_at | timestamptz |  | Lần cập nhật tóm tắt gần nhất |
| message\_count | int | NOT NULL DEFAULT 0 | Số tin nhắn |
| ip\_hash | bytea |  | HMAC của IP (không lưu IP gốc) |
| user\_agent | text |  | Trình duyệt (cắt ngắn) |
| started\_at | timestamptz | NOT NULL DEFAULT now() | Bắt đầu |
| last\_active\_at | timestamptz | NOT NULL DEFAULT now() | Hoạt động cuối |
| ended\_at | timestamptz |  | Kết thúc |

* Chỉ mục: idx\_sessions\_customer ON chat\_sessions (customer\_id, started\_at DESC)
* Chỉ mục: idx\_sessions\_active ON chat\_sessions (last\_active\_at) WHERE status = 'active'

### 4.13. Bảng chat\_messages

Lịch sử trò chuyện từng khách. Ngoài nội dung còn lưu nguồn AI đã dùng, số token và thời gian xử lý để kiểm toán và đo hiệu năng.

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| session\_id | uuid | NOT NULL REFERENCES chat\_sessions(id) ON DELETE CASCADE | Phiên chat |
| role | text | NOT NULL CHECK (role IN ('user','assistant','system','tool')) | Vai trò người gửi |
| content | text | NOT NULL | Nội dung tin nhắn đã hiển thị cho khách |
| intent | text |  | Ý định: project\_question, price\_inquiry, booking, chitchat, out\_of\_scope... |
| answerable | boolean |  | false = AI không đủ dữ liệu, đã chuyển CSKH |
| handoff\_reason | text |  | Lý do chuyển CSKH nếu có |
| source\_chunk\_ids | uuid[] | NOT NULL DEFAULT '{}' | Các chunk/căn AI đã dùng làm căn cứ |
| retrieval | jsonb |  | Điểm truy xuất, các tool đã gọi và tham số (để debug) |
| guardrail\_flags | text[] | NOT NULL DEFAULT '{}' | Cờ an toàn: injection\_suspected, pii\_detected, offtopic... |
| llm\_provider | text |  | Nhà cung cấp LLM đã dùng |
| llm\_model | text |  | Model đã dùng |
| prompt\_id | uuid | REFERENCES ai\_prompts(id) | Phiên bản prompt đã dùng |
| tokens\_in | int |  | Token đầu vào |
| tokens\_out | int |  | Token đầu ra |
| latency\_ms | int |  | Tổng thời gian xử lý (ms) |
| error\_code | text |  | Mã lỗi nếu có |
| trace\_id | text |  | Mã truy vết xuyên suốt log |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm tạo |

* Chỉ mục: idx\_msg\_session ON chat\_messages (session\_id, created\_at)
* Chỉ mục: idx\_msg\_unanswered ON chat\_messages (created\_at) WHERE answerable = false

## Nhóm E. Chuyển CSKH và tích hợp Facebook Messenger

### 4.14. Bảng staff\_members

Nhân viên trực. Nhận thông báo qua Facebook Messenger của Page. Lưu cả hạn của "cửa sổ 24 giờ" để hệ thống biết còn gửi được tin cho nhân viên hay không. Nhân viên liên kết tài khoản Messenger bằng mã dùng một lần (lệnh DANGKY).

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| full\_name | text | NOT NULL | Họ tên nhân viên |
| role | text | NOT NULL DEFAULT 'agent' CHECK (role IN ('agent','lead','admin')) | Vai trò: nhân viên, trưởng ca, quản trị |
| messenger\_psid | text | UNIQUE | Page-scoped ID (PSID) của nhân viên với Page. Chỉ có hiệu lực với đúng Page này |
| zalo\_chat\_id | text | UNIQUE | Id cuộc trò chuyện riêng của nhân viên với Zalo Bot (migration 0006) |
| link\_code\_hash | bytea |  | SHA-256 của mã liên kết dùng một lần (không lưu mã rõ) |
| link\_code\_expires\_at | timestamptz |  | Hạn mã liên kết (15 phút) |
| last\_messenger\_interaction\_at | timestamptz |  | Lần cuối nhân viên nhắn tin hoặc bấm nút trong cuộc trò chuyện với Page |
| messenger\_window\_expires\_at | timestamptz |  | last\_messenger\_interaction\_at + 24 giờ |
| backup\_email | text |  | Email dự phòng |
| backup\_telegram\_id | text |  | Telegram dự phòng (tùy chọn) |
| is\_active | boolean | NOT NULL DEFAULT true | Còn làm việc |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm tạo |

### 4.15. Bảng staff\_shifts

Lịch trực. Hệ thống tra bảng này để biết gửi thông báo cho ai.

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| staff\_id | uuid | NOT NULL REFERENCES staff\_members(id) ON DELETE CASCADE | Nhân viên |
| project\_id | uuid | REFERENCES projects(id) | Dự án phụ trách (NULL = tất cả dự án) |
| starts\_at | timestamptz | NOT NULL | Bắt đầu ca |
| ends\_at | timestamptz | NOT NULL | Kết thúc ca |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm tạo |

* Ràng buộc: CHECK (ends\_at > starts\_at)
* Chỉ mục: idx\_shifts\_time ON staff\_shifts (starts\_at, ends\_at)

### 4.16. Bảng handoff\_tickets

Ticket chuyển CSKH khi AI không trả lời được hoặc khách muốn gặp người. Là trung tâm của luồng thông báo qua Messenger.

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| ticket\_no | bigint | GENERATED ALWAYS AS IDENTITY UNIQUE | Số hiệu ngắn để nhân viên nhắn lệnh, ví dụ NHAN 1042 |
| customer\_id | uuid | NOT NULL REFERENCES customers(id) | Khách hàng |
| session\_id | uuid | REFERENCES chat\_sessions(id) | Phiên chat |
| message\_id | uuid | REFERENCES chat\_messages(id) | Tin nhắn gây ra ticket |
| site\_id | uuid | REFERENCES sites(id) | Website |
| project\_id | uuid | REFERENCES projects(id) | Dự án liên quan |
| question | text | NOT NULL | Câu hỏi gốc của khách |
| summary | text |  | Tóm tắt hội thoại cho nhân viên |
| customer\_snapshot | jsonb | NOT NULL DEFAULT '{}' | Tên, hồ sơ nhu cầu tại thời điểm tạo. KHÔNG chứa SĐT/email dạng rõ |
| reason | text | NOT NULL CHECK (reason IN ('no\_data','low\_score','timeout','llm\_error','customer\_request','sales\_ready')) | Lý do tạo ticket |
| priority | smallint | NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 3) | 1 = cao (lead nóng), 2 = thường, 3 = thấp |
| status | text | NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','notifying','sent','acknowledged','escalated','resolved','failed')) | Trạng thái xử lý |
| idempotency\_key | text | NOT NULL UNIQUE | Khóa chống tạo trùng (session + hash câu hỏi + khung thời gian) |
| assigned\_staff\_id | uuid | REFERENCES staff\_members(id) | Nhân viên đã nhận |
| attempts | int | NOT NULL DEFAULT 0 | Số lần thử gửi |
| next\_retry\_at | timestamptz |  | Lần thử gửi tiếp theo |
| first\_notified\_at | timestamptz |  | Lần đầu gửi thành công |
| acknowledged\_at | timestamptz |  | Thời điểm nhân viên nhận |
| escalated\_at | timestamptz |  | Thời điểm leo thang |
| resolved\_at | timestamptz |  | Thời điểm xử lý xong |
| resolution\_note | text |  | Ghi chú kết quả |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm tạo |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm cập nhật (trigger tự set) |

* Chỉ mục: idx\_tickets\_open ON handoff\_tickets (status, created\_at) WHERE status IN ('pending','notifying','sent','escalated')
* Chỉ mục: idx\_tickets\_customer ON handoff\_tickets (customer\_id, created\_at DESC)

### 4.17. Bảng notification\_deliveries

Nhật ký từng lần gửi thông báo cho nhân viên, theo từng kênh (Messenger, email, Telegram).

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| ticket\_id | uuid | NOT NULL REFERENCES handoff\_tickets(id) ON DELETE CASCADE | Ticket |
| staff\_id | uuid | REFERENCES staff\_members(id) | Nhân viên nhận |
| channel | text | NOT NULL CHECK (channel IN ('messenger','zalo\_bot','email','telegram')) | Kênh gửi |
| status | text | NOT NULL CHECK (status IN ('queued','sent','failed')) | Kết quả |
| external\_msg\_id | text |  | Mã tin nhắn (message\_id) do Meta trả về |
| error\_code | text |  | Mã lỗi |
| error\_message | text |  | Mô tả lỗi |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm tạo |

* Chỉ mục: idx\_deliv\_ticket ON notification\_deliveries (ticket\_id)

### 4.18. Bảng meta\_page\_credentials

Page access token của Facebook Page dùng để gửi tin. Token mã hóa. Không dùng refresh token xoay vòng; thay vào đó có job kiểm tra token còn hợp lệ định kỳ và cảnh báo khi Meta trả lỗi token (mã 190).

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| page\_id | text | PRIMARY KEY | Id của Facebook Page |
| app\_id | text | NOT NULL | Id ứng dụng Meta |
| page\_access\_token\_enc | bytea | NOT NULL | Page access token mã hóa AES-GCM |
| token\_kind | text | NOT NULL DEFAULT 'page' CHECK (token\_kind IN ('page','system\_user')) | Loại token: page hoặc system user (không hết hạn) |
| token\_expires\_at | timestamptz |  | Hạn token nếu Meta trả về (NULL = không rõ/không hết hạn) |
| status | text | NOT NULL DEFAULT 'active' CHECK (status IN ('active','invalid')) | invalid khi gặp lỗi token (190); chặn gửi và phát cảnh báo |
| last\_validated\_at | timestamptz |  | Lần kiểm tra token thành công gần nhất |
| key\_version | smallint | NOT NULL DEFAULT 1 | Phiên bản khóa mã hóa đã dùng |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm cập nhật (trigger tự set) |

### 4.19. Bảng meta\_webhook\_events

Sự kiện webhook nhận từ Meta. Dùng để chống xử lý lặp (replay) và truy vết. Chữ ký của Meta không có dấu thời gian nên chống phát lại dựa vào cột event\_id.

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| event\_id | text | PRIMARY KEY | Mã duy nhất: message.mid với tin nhắn; hash của (sender, timestamp, payload) với postback |
| event\_name | text |  | message | postback | other |
| staff\_id | uuid | REFERENCES staff\_members(id) | Nhân viên liên quan (nếu xác định được) |
| payload | jsonb | NOT NULL | Nội dung sự kiện (đã che nội dung ngoài lệnh nếu người gửi không phải nhân viên) |
| processed | boolean | NOT NULL DEFAULT false | Đã xử lý |
| received\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm nhận |

* Chỉ mục: idx\_mevents\_time ON meta\_webhook\_events (received\_at)

**Bảng zalo\_webhook\_events** (migration 0006): cùng cấu trúc và mục đích, dành cho sự kiện từ Zalo Bot.

## Nhóm F. Vận hành và kiểm toán

### 4.20. Bảng outbox\_events

Hàng đợi sự kiện theo mẫu Outbox: ghi cùng transaction với dữ liệu nghiệp vụ, worker lấy ra xử lý bằng FOR UPDATE SKIP LOCKED. Dùng cho dựng lại chunk, embedding, gửi Messenger, leo thang.

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| id | bigserial | PRIMARY KEY | Khóa chính tăng dần |
| event\_type | text | NOT NULL | chunk.rebuild | embed.chunk | handoff.notify | handoff.escalate | session.summarize |
| aggregate\_type | text | NOT NULL | Loại đối tượng (tên bảng) |
| aggregate\_id | uuid |  | Id đối tượng |
| payload | jsonb | NOT NULL DEFAULT '{}' | Dữ liệu kèm theo |
| status | text | NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','done','failed','dead')) | Trạng thái xử lý |
| attempts | int | NOT NULL DEFAULT 0 | Số lần đã thử |
| max\_attempts | int | NOT NULL DEFAULT 8 | Số lần thử tối đa trước khi chuyển dead |
| next\_attempt\_at | timestamptz | NOT NULL DEFAULT now() | Lần thử tiếp theo (backoff) |
| locked\_at | timestamptz |  | Worker khóa lúc nào |
| last\_error | text |  | Lỗi gần nhất |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm tạo |
| processed\_at | timestamptz |  | Hoàn thành lúc |

* Chỉ mục: idx\_outbox\_pending ON outbox\_events (next\_attempt\_at) WHERE status IN ('pending','failed')
* Chỉ mục: idx\_outbox\_agg ON outbox\_events (aggregate\_type, aggregate\_id)

### 4.21. Bảng audit\_logs

Nhật ký truy cập và thay đổi dữ liệu nhạy cảm (xem SĐT khách, xuất dữ liệu, đổi cấu hình, xóa dữ liệu).

| **Cột** | **Kiểu** | **Ràng buộc / mặc định** | **Ý nghĩa** |
| --- | --- | --- | --- |
| id | bigserial | PRIMARY KEY | Khóa chính |
| actor\_type | text | NOT NULL | staff | admin | system |
| actor\_id | text |  | Id người/thành phần thực hiện |
| action | text | NOT NULL | Hành động: view\_phone, export, delete\_customer, update\_site... |
| entity | text |  | Loại đối tượng |
| entity\_id | text |  | Id đối tượng |
| ip | inet |  | Địa chỉ IP |
| meta | jsonb | NOT NULL DEFAULT '{}' | Chi tiết |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Thời điểm tạo |

* Chỉ mục: idx\_audit\_time ON audit\_logs (created\_at)
* Chỉ mục: idx\_audit\_entity ON audit\_logs (entity, entity\_id)

# 5. Kho tri thức AI (knowledge\_chunks)

## 5.1 Cách sinh chunk từ từng nguồn

| **Nguồn** | **Nội dung chunk (ví dụ)** | **Metadata dùng để lọc** | **Khi nào dựng lại** |
| --- | --- | --- | --- |
| projects | Dự án Sunrise Riverside do Công ty ABC phát triển, loại hình chung cư, tại quận X, thành phố Y. Bàn giao dự kiến quý 4/2027. Điểm nổi bật: ... | {"type":"project"} | Khi projects đổi |
| buildings | Tòa A1 của dự án Sunrise Riverside có 35 tầng. ... | {"building":"A1"} | Khi buildings đổi |
| units | Căn A1-1205, tòa A1, tầng 12, 2 phòng ngủ, 2 phòng tắm, diện tích thông thủy 68 m2, hướng Đông Nam, view sông. Giá 3,2 tỷ đồng. Trạng thái: còn trống. | {"bedrooms":2,"price":3200000000,"status":"available"} | Khi căn đổi giá, trạng thái hoặc thuộc tính |
| amenities | Tiện ích nội khu: Hồ bơi vô cực tầng 5, mở cửa 6h-21h. ... | {"category":"thể thao","internal":true} | Khi amenities đổi |
| sales\_policies | Chính sách thanh toán: đặt chỗ 50 triệu, đợt 1 thanh toán 20%... Hiệu lực đến 31/03/2027. | {"policy\_type":"payment","valid\_to":"2027-03-31"} | Khi chính sách đổi hoặc hết hạn |
| faqs | Hỏi: Dự án có cho vay ngân hàng không? Đáp: ... | {"type":"faq"} | Khi faq đổi |
| project\_documents | Đoạn văn bản cắt từ tài liệu, 500-800 token, chồng lấn 80 token, kèm tên tài liệu và số trang | {"doc\_type":"legal","page":3} | Khi tải tài liệu mới hoặc đổi phiên bản |

|  |
| --- |
| Chunk của units vẫn được tạo để AI hiểu ý khách ("căn view sông tầng cao"), nhưng **giá và trạng thái trong câu trả lời luôn được lấy lại từ bảng `units` qua `search\_units()`** để bảo đảm mới nhất. Nếu hai nguồn khác nhau thì bảng units thắng. |

## 5.2 Quy trình đồng bộ

1. Nhân viên cập nhật dữ liệu (import Excel hoặc công cụ quản trị). Trigger trg\_enqueue\_chunk\_rebuild ghi sự kiện chunk.rebuild vào outbox\_events trong cùng transaction.
2. Worker lấy sự kiện (FOR UPDATE SKIP LOCKED), gom các sự kiện cùng project trong 10 giây để tránh làm lại nhiều lần khi import hàng loạt.
3. Worker dựng lại văn bản chunk từ dữ liệu gốc theo mẫu ở mục 5.1, tính SHA-256.
4. Nếu hash trùng chunk cũ thì bỏ qua. Nếu khác thì cập nhật content, đặt embedding\_status = pending, ghi sự kiện embed.chunk.
5. Worker gọi API embedding theo lô (tối đa 50 chunk/lần), ghi embedding, embedding\_model, đặt done. Lỗi thì retry theo backoff, quá số lần thì failed và cảnh báo.
6. Bản ghi nguồn bị xóa hoặc is\_active = false thì chunk tương ứng được đặt is\_active = false (không xóa vật lý ngay để truy vết).

## 5.3 Thông số tra cứu đề xuất

| **Thông số** | **Giá trị khởi điểm** | **Giải thích** |
| --- | --- | --- |
| Số chiều vector | 768 | Cấu hình đầu ra của model embedding. Nếu đổi model/chiều thì phải tạo cột mới và embed lại toàn bộ |
| Số chunk đưa vào prompt | 5 đến 8 | Đủ ngữ cảnh mà không làm chậm LLM |
| Ngưỡng similarity tối thiểu | 0,55 (cần hiệu chỉnh) | Dưới ngưỡng và không có kết quả từ tool thì bỏ qua LLM, chuyển thẳng CSKH. Hiệu chỉnh bằng bộ 200 câu kiểm thử |
| Hằng số RRF | 60 | Giá trị thông dụng, ít cần chỉnh |
| Số ứng viên mỗi nhánh | 20 | Vector 20 và full-text 20 rồi hợp nhất lấy top N |
| HNSW | m = 16, ef\_construction = 64 | Điểm cân bằng tốc độ và độ chính xác. Tăng hnsw.ef\_search khi cần độ chính xác cao hơn |

|  |
| --- |
| **Lọc theo dự án và chỉ mục HNSW:** khi lọc project\_id rồi mới tìm vector, pgvector có thể trả ít kết quả hơn mong muốn. Khuyến nghị dùng pgvector 0.8 trở lên và bật SET hnsw.iterative\_scan = relaxed\_order. Nếu số dự án lớn, tách partition theo project\_id. |

# 6. Hàm, trigger và view

Tất cả đoạn SQL dưới đây nằm trong schema.sql và đã được chạy thử trên PostgreSQL 16 với pgvector.

## 6.1 Hàm nền tảng

immutable\_unaccent là lớp bọc để bỏ dấu dùng được trong cột sinh tự động. Lưu ý đây là điều chỉnh so với bản phác thảo trước: hàm unaccent() gốc không được phép dùng trực tiếp trong cột GENERATED.

-- Bọc unaccent thành IMMUTABLE để dùng được trong cột GENERATED và index

CREATE OR REPLACE FUNCTION immutable\_unaccent(text) RETURNS text

LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT AS

$$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;

-- Tự cập nhật updated\_at

CREATE OR REPLACE FUNCTION set\_updated\_at() RETURNS trigger

LANGUAGE plpgsql AS $$

BEGIN

NEW.updated\_at := now();

RETURN NEW;

END $$;

## 6.2 Trigger đồng bộ kho tri thức

-- Khi dữ liệu dự án đổi, ghi sự kiện để worker dựng lại knowledge\_chunks

CREATE OR REPLACE FUNCTION trg\_enqueue\_chunk\_rebuild() RETURNS trigger

LANGUAGE plpgsql AS $$

DECLARE r jsonb; rid uuid; pid uuid;

BEGIN

IF TG\_OP = 'DELETE' THEN r := to\_jsonb(OLD); ELSE r := to\_jsonb(NEW); END IF;

rid := (r->>'id')::uuid;

pid := CASE WHEN TG\_TABLE\_NAME = 'projects' THEN rid ELSE (r->>'project\_id')::uuid END;

INSERT INTO outbox\_events (event\_type, aggregate\_type, aggregate\_id, payload)

VALUES ('chunk.rebuild', TG\_TABLE\_NAME, rid,

jsonb\_build\_object('project\_id', pid, 'op', TG\_OP));

RETURN NULL;

END $$;

Trigger được gắn vào các bảng: projects, buildings, units, amenities, sales\_policies, faqs, project\_documents. Các bảng có cột updated\_at được gắn thêm trigger set\_updated\_at.

## 6.3 Hàm search\_units (tool cho AI)

AI không tự sinh SQL. Khi khách hỏi "căn 2 phòng ngủ dưới 3,5 tỷ hướng Đông Nam", backend gọi hàm này với tham số đã kiểm tra kiểu. Hàm chỉ trả căn available, tối đa 10 dòng.

-- Tool tra cứu căn: AI gọi hàm này, KHÔNG tự viết SQL

CREATE OR REPLACE FUNCTION search\_units(

p\_project\_ids uuid[],

p\_min\_price numeric DEFAULT NULL,

p\_max\_price numeric DEFAULT NULL,

p\_bedrooms smallint DEFAULT NULL,

p\_min\_area numeric DEFAULT NULL,

p\_max\_area numeric DEFAULT NULL,

p\_direction text DEFAULT NULL,

p\_building\_id uuid DEFAULT NULL,

p\_limit int DEFAULT 5

) RETURNS TABLE (

id uuid, project\_id uuid, code text, building\_name text, floor int,

unit\_type text, bedrooms smallint, bathrooms smallint,

area\_gross\_m2 numeric, area\_net\_m2 numeric, direction text, view text,

price numeric, price\_per\_m2 numeric, price\_note text, status text

) LANGUAGE sql STABLE AS $$

SELECT u.id, u.project\_id, u.code, b.name, u.floor,

u.unit\_type, u.bedrooms, u.bathrooms,

u.area\_gross\_m2, u.area\_net\_m2, u.direction, u.view,

u.price, u.price\_per\_m2, u.price\_note, u.status

FROM units u

LEFT JOIN buildings b ON b.id = u.building\_id

WHERE u.project\_id = ANY (p\_project\_ids)

AND u.status = 'available'

AND (p\_min\_price IS NULL OR u.price >= p\_min\_price)

AND (p\_max\_price IS NULL OR u.price <= p\_max\_price)

AND (p\_bedrooms IS NULL OR u.bedrooms = p\_bedrooms)

AND (p\_min\_area IS NULL OR u.area\_net\_m2 >= p\_min\_area)

AND (p\_max\_area IS NULL OR u.area\_net\_m2 <= p\_max\_area)

AND (p\_direction IS NULL OR immutable\_unaccent(u.direction) ILIKE '%' || immutable\_unaccent(p\_direction) || '%')

AND (p\_building\_id IS NULL OR u.building\_id = p\_building\_id)

ORDER BY u.price ASC NULLS LAST

LIMIT LEAST(COALESCE(p\_limit, 5), 10)

$$;

## 6.4 Hàm hybrid\_search (tra cứu văn bản)

Trả về cả similarity (độ giống vector, thang 0-1, dùng để so ngưỡng) và score (điểm RRF, dùng để xếp hạng).

-- Tra cứu lai: vector + full-text, hợp nhất bằng Reciprocal Rank Fusion

CREATE OR REPLACE FUNCTION hybrid\_search(

p\_project\_ids uuid[],

p\_embedding vector(768),

p\_query text,

p\_limit int DEFAULT 8

) RETURNS TABLE (

id uuid, source\_type text, source\_id uuid, title text, content text,

metadata jsonb, similarity double precision, score double precision

) LANGUAGE sql STABLE AS $$

WITH q AS (

SELECT to\_tsquery('simple', string\_agg(w, ' | ')) AS tsq

FROM regexp\_split\_to\_table(lower(immutable\_unaccent(p\_query)), '[^[:alnum:]]+') AS w

WHERE length(w) > 1

),

v AS (

SELECT c.id, row\_number() OVER (ORDER BY c.embedding <=> p\_embedding) AS rk

FROM knowledge\_chunks c

WHERE c.project\_id = ANY (p\_project\_ids) AND c.is\_active AND c.embedding IS NOT NULL

ORDER BY c.embedding <=> p\_embedding

LIMIT 20

),

t AS (

SELECT c.id, row\_number() OVER (ORDER BY ts\_rank(c.tsv, q.tsq) DESC) AS rk

FROM knowledge\_chunks c, q

WHERE c.project\_id = ANY (p\_project\_ids) AND c.is\_active AND c.tsv @@ q.tsq

ORDER BY ts\_rank(c.tsv, q.tsq) DESC

LIMIT 20

)

SELECT c.id, c.source\_type, c.source\_id, c.title, c.content, c.metadata,

CASE WHEN c.embedding IS NULL THEN 0 ELSE 1 - (c.embedding <=> p\_embedding) END AS similarity,

(COALESCE(1.0 / (60 + v.rk), 0) + COALESCE(1.0 / (60 + t.rk), 0))::double precision AS score

FROM knowledge\_chunks c

LEFT JOIN v ON v.id = c.id

LEFT JOIN t ON t.id = c.id

WHERE v.id IS NOT NULL OR t.id IS NOT NULL

ORDER BY score DESC

LIMIT p\_limit

$$;

## 6.5 View

-- Căn còn bán (AI chỉ nên đọc view này khi gợi ý)

CREATE OR REPLACE VIEW v\_units\_available AS

SELECT u.\*, b.name AS building\_name

FROM units u LEFT JOIN buildings b ON b.id = u.building\_id

WHERE u.status = 'available';

-- Câu hỏi AI chưa trả lời được: nguồn để bổ sung FAQ

CREATE OR REPLACE VIEW v\_unanswered\_questions AS

SELECT t.created\_at, t.ticket\_no, t.project\_id, t.reason, t.question, t.status

FROM handoff\_tickets t

WHERE t.reason IN ('no\_data', 'low\_score');

-- Tổng quan lead cho BI/báo cáo: KHÔNG chứa SĐT/email

CREATE OR REPLACE VIEW v\_lead\_overview AS

SELECT c.id, c.site\_id, c.full\_name, c.phone\_last4, c.lead\_score, c.lead\_status,

c.profile, c.created\_at, c.last\_seen\_at,

(SELECT count(\*) FROM handoff\_tickets t WHERE t.customer\_id = c.id) AS ticket\_count

FROM customers c

WHERE c.anonymized\_at IS NULL;

# 7. Bảo mật dữ liệu

## 7.1 Phân loại dữ liệu

| **Mức** | **Dữ liệu** | **Biện pháp** |
| --- | --- | --- |
| Công khai | Thông tin dự án, tiện ích, giá niêm yết | Quyền đọc rộng cho dịch vụ chat |
| Nội bộ | Cấu hình site, prompt, lịch trực, log kỹ thuật | Chỉ dịch vụ nội bộ và quản trị |
| Bảo mật | Họ tên, SĐT, email, hồ sơ nhu cầu, nội dung chat | Mã hóa cột SĐT/email, phân quyền theo vai trò, audit khi xem |
| Tuyệt mật | Page access token Facebook, khóa mã hóa, khóa ký JWT, App Secret | Mã hóa, lưu trong Vault/KMS, role chat không có quyền đọc |

## 7.2 Mã hóa cột SĐT và email

* **Thuật toán:** AES-256-GCM tại tầng ứng dụng. Định dạng lưu: [1 byte phiên bản khóa][12 byte nonce][bản mã][16 byte tag].
* **Khóa:** khóa dữ liệu (DEK) được bọc bởi khóa chính (KEK) lưu trong Vault hoặc KMS. Xoay khóa bằng cách tăng phiên bản và mã hóa lại dần bằng job nền.
* **Tìm kiếm không cần giải mã:** phone\_hash = HMAC-SHA256(pepper, số điện thoại E.164). Pepper là bí mật riêng, lưu ngoài cơ sở dữ liệu. Nhờ vậy chống trùng khách và tìm khách theo SĐT mà DBA cũng không đọc được số thật.
* **Chuẩn hóa trước khi băm:** SĐT về dạng +84..., email về chữ thường và bỏ khoảng trắng.
* **Hiển thị:** giao diện và báo cáo chỉ dùng phone\_last4. Giải mã SĐT chỉ xảy ra khi tạo thông báo cho nhân viên và được ghi vào audit\_logs.
* **Không đưa SĐT/email vào prompt gửi LLM.** Họ tên và hồ sơ nhu cầu thì được.

## 7.3 Phân quyền theo role

| **Role** | **Dùng bởi** | **Quyền** |
| --- | --- | --- |
| app\_chat | Dịch vụ API chat | Đọc dữ liệu dự án và knowledge\_chunks. Ghi customers, chat\_\*, handoff\_tickets, outbox\_events. KHÔNG đọc meta\_page\_credentials, audit\_logs |
| app\_worker | Worker nền; module nhận webhook Facebook của API | Đọc/ghi outbox\_events, knowledge\_chunks, notification\_deliveries, handoff\_tickets, staff\_members, meta\_\*. Cập nhật giờ kết thúc ca (staff\_shifts) và lead\_status của khách. Đọc customers để giải mã SĐT khi gửi thông báo |
| app\_admin | Công cụ import/quản trị | Ghi nhóm B, sites, ai\_prompts, staff\_\*. Không đọc nội dung chat |
| app\_report | BI, báo cáo | Chỉ SELECT trên view đã che PII (v\_lead\_overview, v\_unanswered\_questions) |
| dba | Quản trị CSDL | Toàn quyền, truy cập qua bastion/VPN, mọi phiên được ghi log |

## 7.4 Row-Level Security (tùy chọn nhiều website)

Khi có nhiều website độc lập, bật RLS để một site không đọc được khách của site khác, kể cả khi code có lỗi:

ALTER TABLE customers ENABLE ROW LEVEL SECURITY;

CREATE POLICY site\_isolation ON customers

USING (site\_id = current\_setting('app.site\_id')::uuid);

-- Mỗi request: SET LOCAL app.site\_id = '<uuid của site>';

## 7.5 Thời hạn lưu trữ (đề xuất, cần pháp chế xác nhận)

| **Dữ liệu** | **Thời hạn** | **Cách xử lý khi hết hạn** |
| --- | --- | --- |
| chat\_messages, chat\_sessions | 24 tháng kể từ hoạt động cuối | Xóa hoặc ẩn danh |
| customers | 24 tháng không phát sinh hoạt động | Ẩn danh hóa: xóa phone\_enc, email\_enc, hash; giữ thống kê |
| handoff\_tickets, notification\_deliveries | 24 tháng | Ẩn danh hóa |
| meta\_webhook\_events | 90 ngày | Xóa |
| outbox\_events (done) | 30 ngày | Xóa |
| audit\_logs | 24 tháng | Lưu trữ lạnh rồi xóa |

**Quyền của chủ thể dữ liệu:** khi khách yêu cầu xóa, hệ thống đặt anonymized\_at, xóa các cột \*\_enc, \*\_hash, full\_name và thay nội dung chat bằng bản đã ẩn danh. Quy trình này ghi vào audit\_logs. Nghị định 13/2023/NĐ-CP yêu cầu có cơ chế này, bạn nên trao đổi thêm với luật sư về thời hạn cụ thể.

# 8. Hiệu năng và vận hành

## 8.1 Ước tính dung lượng

| **Bảng** | **Giả định** | **Ước tính** |
| --- | --- | --- |
| knowledge\_chunks | 50.000 chunk, mỗi vector 768 chiều ≈ 3 KB, chỉ mục HNSW cỡ 1-2 lần dữ liệu vector | Khoảng 0,3 đến 0,6 GB cho vector và chỉ mục |
| chat\_messages | 1 triệu tin, trung bình 2 KB (kèm metadata) | Khoảng 2 GB |
| audit\_logs, outbox\_events | Tăng đều, có dọn dẹp định kỳ | Dưới 1 GB |

*Đây là ước tính thô để chọn ổ đĩa ban đầu (đề xuất 100 GB SSD cho MVP). Hãy đo lại sau 2 tuần chạy thật.*

## 8.2 Chỉ mục và truy vấn

* Hai truy vấn nóng nhất là hybrid\_search và search\_units. Mục tiêu mỗi truy vấn dưới 100 ms khi bảng có 50.000 chunk và 5.000 căn.
* Dùng EXPLAIN (ANALYZE, BUFFERS) kiểm tra khi triển khai, và bật pg\_stat\_statements để theo dõi truy vấn chậm.
* Dùng PgBouncer (transaction pooling) khi số kết nối vượt 50.
* Index riêng cho từng truy vấn lọc theo trạng thái (partial index) để index nhỏ và nhanh.

## 8.3 Cấu hình khuyến nghị cho MVP

| **Tham số** | **Gợi ý** | **Lý do** |
| --- | --- | --- |
| shared\_buffers | 25% RAM | Mặc định tốt cho máy riêng |
| effective\_cache\_size | 60-70% RAM | Giúp planner chọn index |
| work\_mem | 16-32 MB | Cho sắp xếp trong hybrid\_search |
| maintenance\_work\_mem | 1-2 GB | Tăng tốc dựng chỉ mục HNSW |
| hnsw.ef\_search | 40 (tăng lên 100 nếu thiếu kết quả) | Cân bằng tốc độ và độ phủ |
| autovacuum | Bật, ngưỡng thấp cho outbox\_events | Bảng cập nhật liên tục cần vacuum thường xuyên |

## 8.4 Sao lưu và khôi phục

* Sao lưu liên tục WAL archiving (pgBackRest hoặc WAL-G) để khôi phục tại một thời điểm (PITR), cộng bản đầy đủ mỗi đêm.
* Bản sao lưu được mã hóa và lưu ở nơi khác máy chủ chính.
* Diễn tập khôi phục ít nhất mỗi quý, ghi lại thời gian thực tế (RTO) và lượng dữ liệu mất tối đa (RPO). Mục tiêu đề xuất: RPO dưới 15 phút, RTO dưới 2 giờ.
* Giai đoạn 2: bản sao đọc (replica) cho báo cáo; partition chat\_messages theo tháng khi vượt 10 triệu dòng.

# 9. Quy trình nạp và cập nhật dữ liệu

## 9.1 Nguồn dữ liệu

Giai đoạn MVP: đội kinh doanh điền file Excel theo mẫu (Phụ lục A), công cụ dòng lệnh import kiểm tra rồi nạp vào cơ sở dữ liệu. Giai đoạn 2: trang quản trị web. Nếu bạn đã có hệ thống quản lý sản phẩm, có thể đồng bộ qua API hoặc đọc trực tiếp bảng trung gian.

## 9.2 Quy tắc kiểm tra khi import

* Mã căn không trùng trong cùng dự án; giá không âm; trạng thái nằm trong danh sách cho phép.
* Căn có giá trống sẽ được đánh dấu "chưa công bố giá", AI không được nêu giá cho căn này.
* Chính sách hết hạn (valid\_to đã qua) tự bị loại khỏi kết quả tra cứu.
* Báo cáo lỗi theo từng dòng; import chạy trong một transaction, có lỗi thì không nạp phần nào.
* Cảnh báo nếu dữ liệu giá không được cập nhật quá 30 ngày.

## 9.3 Quản lý phiên bản schema

* Mọi thay đổi cấu trúc qua file migration đánh số (0001\_init.sql, 0002\_...). Không sửa tay trên production.
* Migration phải tương thích ngược một phiên bản: thêm cột trước, đổi code, rồi mới xóa cột cũ.
* Đổi model embedding: thêm cột embedding\_v2, embed song song, kiểm tra chất lượng, chuyển hàm tra cứu sang cột mới rồi mới xóa cột cũ.

# 10. Truy vấn mẫu

### Tìm căn phù hợp nhu cầu khách

SELECT code, building\_name, floor, bedrooms, area\_net\_m2, direction, price

FROM search\_units(

ARRAY['<project\_id>']::uuid[],

p\_max\_price := 3500000000, p\_bedrooms := 2::smallint, p\_direction := 'dong nam');

### Tra cứu văn bản cho một câu hỏi

SELECT title, content, similarity, score

FROM hybrid\_search(ARRAY['<project\_id>']::uuid[], $1::vector, 'dự án có hồ bơi không', 8);

### Lấy ngữ cảnh hội thoại đưa cho AI (8 lượt gần nhất)

SELECT role, content FROM (

SELECT role, content, created\_at FROM chat\_messages

WHERE session\_id = $1 AND role IN ('user','assistant')

ORDER BY created\_at DESC LIMIT 8) m

ORDER BY created\_at;

### Ticket chưa được nhận quá 5 phút (để leo thang)

SELECT id, ticket\_no, created\_at FROM handoff\_tickets

WHERE status IN ('sent','escalated') AND acknowledged\_at IS NULL

AND first\_notified\_at < now() - interval '5 minutes';

### Nhân viên đang trực và còn gửi được tin Messenger (cửa sổ 24 giờ)

SELECT sm.id, sm.full\_name, sm.messenger\_psid

FROM staff\_shifts ss JOIN staff\_members sm ON sm.id = ss.staff\_id

WHERE now() BETWEEN ss.starts\_at AND ss.ends\_at

AND sm.is\_active AND sm.messenger\_psid IS NOT NULL

AND sm.messenger\_window\_expires\_at > now() + interval '5 minutes'

AND (ss.project\_id IS NULL OR ss.project\_id = $1);

### Câu hỏi khách hay hỏi mà AI chưa trả lời được (7 ngày)

SELECT question, count(\*) AS so\_lan

FROM v\_unanswered\_questions

WHERE created\_at > now() - interval '7 days'

GROUP BY question ORDER BY so\_lan DESC LIMIT 20;

# Phụ lục A. Mẫu file Excel nhập dữ liệu dự án

Mỗi sheet tương ứng một bảng. Dòng đầu là tên cột. Các cột có dấu (\*) là bắt buộc.

| **Sheet** | **Các cột** | **Ghi chú** |
| --- | --- | --- |
| projects | code\*, name\*, developer, project\_type, address, district, city, total\_area\_m2, total\_units, handover\_date, legal\_status, description, highlights (ngăn cách bằng dấu |), status | Một dòng một dự án |
| buildings | project\_code\*, name\*, total\_floors, description |  |
| units | project\_code\*, building\_name, code\*, floor, unit\_type, bedrooms, bathrooms, area\_gross\_m2, area\_net\_m2, direction, balcony\_direction, view, price, price\_note, status\*, floorplan\_url | Giá tính bằng VND, không dùng dấu chấm phân cách. Trạng thái: available, reserved, sold |
| amenities | project\_code\*, category, name\*, description, is\_internal (1/0), distance\_km, travel\_min |  |
| sales\_policies | project\_code\*, policy\_type\*, title\*, content\*, valid\_from, valid\_to | Chỉ nhập chính sách đã được duyệt |
| faqs | project\_code\*, question\*, answer\* | Câu trả lời do kinh doanh duyệt |
