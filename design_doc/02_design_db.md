**TÀI LI?U D? ÁN**

**Thi?t k? c? s? d? li?u**

Chatbox AI t? v?n b?t ??ng s?n - PostgreSQL t? host

| **Thông tin** | **N?i dung** |
| --- | --- |
| **Tài li?u** | Thi?t k? c? s? d? li?u (Database Design Document) |
| **Phiên b?n** | 1.0 |
| **Ngày l?p** | 21/12/2026 |
| **H? qu?n tr?** | PostgreSQL 16 tr? lên, pgvector, unaccent, pg\_trgm, pgcrypto |
| **Tài li?u ?i kèm** | schema.sql (script t?o CSDL, ?ã ch?y th?), Thi?t k? h? th?ng, K? ho?ch tri?n khai |
| **??i t??ng ??c** | L?p trình viên backend, DBA, ng??i qu?n lý d? li?u d? án, ??i b?o m?t |

**M?c l?c**

1. Gi?i thi?u

2. T?ng quan thi?t k?

3. Nguyên t?c thi?t k? ?? AI l?y d? li?u chính xác

4. T? ?i?n d? li?u (21 b?ng)

5. Kho tri th?c AI (knowledge\_chunks)

6. Hàm, trigger và view

7. B?o m?t d? li?u

8. Hi?u n?ng và v?n hành

9. Quy trình n?p và c?p nh?t d? li?u

10. Truy v?n m?u

Ph? l?c A. M?u file Excel nh?p d? li?u d? án

# 1. Gi?i thi?u

## 1.1 M?c ?ích

Tài li?u mô t? c? s? d? li?u PostgreSQL ph?c v? chatbox AI t? v?n b?t ??ng s?n. C? s? d? li?u này làm ba vi?c cùng lúc: l?u d? li?u d? án, l?u khách hàng cùng l?ch s? trò chuy?n, và là **ngu?n d? li?u duy nh?t** mà AI ???c phép dùng ?? tr? l?i.

## 1.2 Ph?m vi

* Thông tin d? án, tòa, c?n h?, ti?n ích, chính sách bán hàng, câu h?i th??ng g?p, tài li?u d? án.
* Kho tri th?c d?ng vector và full-text ?? AI tra c?u (RAG).
* Khách hàng, phiên chat, t?ng tin nh?n.
* Ticket chuy?n CSKH, nhân viên tr?c, l?ch tr?c, thông báo Messenger, token c?a Facebook Page.
* Hàng ??i s? ki?n (outbox) và nh?t ký ki?m toán.

## 1.3 Công ngh?

| **Thành ph?n** | **Vai trò** | **Ghi chú** |
| --- | --- | --- |
| PostgreSQL 16+ | L?u tr? quan h?, JSONB, full-text | T? host, m?t c? s? d? li?u cho m?i th? ?? ??n gi?n v?n hành |
| pgvector | L?u và tìm ki?m vector ng? ngh?a | Ch? m?c HNSW, kho?ng cách cosine. Khuy?n ngh? b?n 0.8 tr? lên |
| unaccent | B? d?u ti?ng Vi?t | Khách gõ "dong nam" v?n kh?p "?ông Nam" |
| pg\_trgm | Tìm g?n ?úng | Dùng cho mã c?n, tên tòa gõ sai chính t? |
| pgcrypto | Sinh UUID | Hàm gen\_random\_uuid() |

|  |
| --- |
| **Vì sao không dùng Prisma/TypeORM cho toàn b??** Các ORM này h? tr? kém c?t vector, c?t tsvector sinh t? ??ng và hàm SQL tùy bi?n. ?? xu?t dùng migration b?ng SQL thu?n (node-pg-migrate ho?c Flyway) và truy v?n b?ng th? vi?n nh? nh? Kysely ho?c node-postgres. |

## 1.4 Quy ??c ??t tên

* Tên b?ng, c?t: ch? th??ng, snake\_case, s? nhi?u cho b?ng (units, customers).
* Khóa chính: id ki?u UUID (gen\_random\_uuid()). Riêng b?ng log l?n (outbox\_events, audit\_logs) dùng bigserial.
* Khóa ngo?i: <tên\_b?ng\_s?\_ít>\_id. Th?i gian luôn dùng timestamptz (l?u UTC, hi?n th? gi? Vi?t Nam ? t?ng ?ng d?ng).
* Ti?n t?: VND, ki?u numeric(16,0), không dùng s? th?c d?u ph?y ??ng.
* C?t mã hóa có h?u t? \_enc, c?t b?m có h?u t? \_hash.

# 2. T?ng quan thi?t k?

## 2.1 Các nhóm b?ng

| **Nhóm** | **B?ng** | **Vai trò** |
| --- | --- | --- |
| Nhóm A. C?u hình h? th?ng | ai\_prompts, sites | C?u hình website nhúng, b? prompt AI |
| Nhóm B. D? li?u d? án b?t ??ng s?n | projects, buildings, units, amenities, sales\_policies, faqs, project\_documents | D? li?u g?c do ??i kinh doanh qu?n lý, là "s? th?t" c?a h? th?ng |
| Nhóm C. Kho tri th?c cho AI | knowledge\_chunks | B?n sao ?ã x? lý c?a nhóm B ?? AI tra c?u nhanh b?ng vector và t? khóa |
| Nhóm D. Khách hàng và h?i tho?i | customers, chat\_sessions, chat\_messages | Ng??i dùng chatbox và toàn b? l?ch s? trò chuy?n |
| Nhóm E. Chuy?n CSKH và tích h?p Facebook Messenger | staff\_members, staff\_shifts, handoff\_tickets, notification\_deliveries, meta\_page\_credentials, meta\_webhook\_events | Chuy?n câu h?i AI không tr? l?i ???c cho nhân viên tr?c qua Facebook Messenger |
| Nhóm F. V?n hành và ki?m toán | outbox\_events, audit\_logs | Hàng ??i b?t ??ng b? và nh?t ký ki?m toán |

## 2.2 S? ?? quan h?

sites ?????< customers ??< chat\_sessions ??< chat\_messages

? ? ? ?

? ? ????????? ?

? ???< handoff\_tickets >?????????????

? ? ???< notification\_deliveries >?? staff\_members ??< staff\_shifts

? ??? (assigned\_staff\_id) ????????????????????

??? project\_ids[] ??> projects ?????< buildings ??< units

???< amenities

???< sales\_policies

???< faqs

???< project\_documents

???< knowledge\_chunks (sinh t? ??ng t? các b?ng bên trên)

ai\_prompts ??< sites, chat\_messages outbox\_events: hàng ??i s? ki?n dùng chung

meta\_page\_credentials, meta\_webhook\_events: tích h?p Meta audit\_logs: nh?t ký truy c?p d? li?u nh?y c?m

## 2.3 Danh sách quan h?

| **B?ng cha** | **B?ng con** | **Quan h?** | **Khi xóa cha** |
| --- | --- | --- | --- |
| projects | buildings, units, amenities, sales\_policies, faqs, project\_documents, knowledge\_chunks | 1 - nhi?u | Xóa theo (CASCADE) |
| buildings | units | 1 - nhi?u | building\_id v? NULL |
| sites | customers, chat\_sessions | 1 - nhi?u | Không cho xóa (RESTRICT) |
| sites | projects | nhi?u - nhi?u | Qua m?ng sites.project\_ids (không có khóa ngo?i c?ng) |
| customers | chat\_sessions, handoff\_tickets | 1 - nhi?u | Không cho xóa; dùng ?n danh hóa (anonymized\_at) |
| chat\_sessions | chat\_messages | 1 - nhi?u | Xóa theo (CASCADE) |
| chat\_messages | handoff\_tickets | 1 - nhi?u | Không cho xóa |
| handoff\_tickets | notification\_deliveries | 1 - nhi?u | Xóa theo (CASCADE) |
| staff\_members | staff\_shifts, notification\_deliveries, handoff\_tickets | 1 - nhi?u | staff\_shifts xóa theo, b?ng khác gi? |
| ai\_prompts | sites, chat\_messages | 1 - nhi?u | Không cho xóa prompt ?ã dùng |

# 3. Nguyên t?c thi?t k? ?? AI l?y d? li?u chính xác

?ây là ph?n quan tr?ng nh?t c?a thi?t k?, vì quy?t ??nh AI có tr? l?i ?úng hay không.

1. **D? li?u thay ??i nhanh ??c tr?c ti?p t? b?ng, không ??c t? vector.** Giá và tr?ng thái c?n (units.price, units.status) thay ??i h?ng ngày. N?u ch? d?a vào vector thì AI có th? nói giá c? ho?c g?i ý c?n ?ã bán. Vì v?y AI g?i hàm search\_units() ?? l?y s? li?u m?i nh?t.
2. **D? li?u mô t? ???c chuy?n thành v?n b?n ti?ng Vi?t t? nhiên r?i m?i t?o vector.** M?t chunk ph?i t? ?? ng? c?nh, ví d? "C?n A1-1205, tòa A1, t?ng 12, 2 phòng ng?, 68 m2...". Không dùng JSON thô vì vector hi?u kém.
3. **Tìm ki?m lai (hybrid).** Vector gi?i hi?u ý ("ch? cho con ch?i" kh?p "khu vui ch?i tr? em"), full-text gi?i kh?p t? chính xác (mã c?n, tên tòa). Hai k?t qu? ???c h?p nh?t b?ng thu?t toán RRF.
4. **M?i câu tr? l?i ph?i truy ???c ngu?n.** AI tr? v? danh sách source\_ids, h? th?ng l?u vào chat\_messages.source\_chunk\_ids. Không có ngu?n thì không cho phép tr? l?i.
5. **Ch? embed l?i khi n?i dung ??i.** C?t content\_hash so sánh v?i b?n c?, ti?t ki?m chi phí và th?i gian.
6. **Có công t?c t?t d? li?u.** is\_active = false ? d? án, chính sách, tài li?u hay chunk s? khi?n AI ng?ng dùng ngay l?p t?c, dùng khi phát hi?n d? li?u sai.
7. **V?n b?n nh?y c?m do con ng??i duy?t.** Pháp lý, chi?t kh?u, ti?n ?? ch? l?y nguyên v?n t? projects.legal\_status và sales\_policies. AI không ???c di?n gi?i thêm.

# 4. T? ?i?n d? li?u

V?i m?i b?ng, ph?n d??i li?t kê c?t, ki?u d? li?u, ràng bu?c và ý ngh?a. Script ??y ?? n?m trong file schema.sql.

## Nhóm A. C?u hình h? th?ng

### 4.1. B?ng ai\_prompts

L?u các phiên b?n system prompt và persona c?a tr? lý AI. Cho phép ??i prompt không c?n deploy và quay lui khi prompt m?i kém h?n.

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| name | text | NOT NULL | Tên b? prompt, ví d? "sale\_default" |
| version | int | NOT NULL DEFAULT 1 | S? phiên b?n t?ng d?n |
| system\_prompt | text | NOT NULL | N?i dung system prompt (có bi?n {{...}}) |
| persona | jsonb | NOT NULL DEFAULT '{}' | Tên tr? lý, gi?ng ?i?u, cách x?ng hô, câu chào m?u |
| output\_schema | jsonb |  | JSON Schema ??u ra b?t bu?c c?a LLM |
| is\_active | boolean | NOT NULL DEFAULT false | B?n ?ang dùng |
| created\_by | text |  | Ng??i t?o |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m t?o |

* Ràng bu?c: UNIQUE (name, version)

### 4.2. B?ng sites

M?i website nhúng chatbox là m?t b?n ghi. Quy?t ??nh origin nào ???c g?i API, t? v?n d? án nào, dùng LLM nào.

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| name | text | NOT NULL | Tên website |
| site\_key | text | NOT NULL UNIQUE | Khóa công khai g?n trong th? script (không ph?i bí m?t) |
| allowed\_origins | text[] | NOT NULL | Danh sách origin ???c phép, ví d? https://abc.vn |
| project\_ids | uuid[] | NOT NULL DEFAULT '{}' | Các d? án mà website này ???c t? v?n |
| llm\_config | jsonb | NOT NULL DEFAULT '{}' | C?u hình LLM: provider chính, model, provider d? phòng, temperature, max\_output\_tokens |
| prompt\_id | uuid | REFERENCES ai\_prompts(id) | B? prompt dùng cho site |
| handoff\_config | jsonb | NOT NULL DEFAULT '{}' | Phút ch? nh?n ticket tr??c khi leo thang, email d? phòng, gi? làm vi?c |
| rate\_limit\_config | jsonb | NOT NULL DEFAULT '{}' | Gi?i h?n tin/phút, tin/phiên, token/ngày |
| widget\_config | jsonb | NOT NULL DEFAULT '{}' | Màu s?c, logo, l?i chào, v? trí nút chat |
| is\_active | boolean | NOT NULL DEFAULT true | T?t = widget ng?ng ho?t ??ng (công t?c kh?n c?p) |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m t?o |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m c?p nh?t (trigger t? set) |

## Nhóm B. D? li?u d? án b?t ??ng s?n

### 4.3. B?ng projects

Thông tin t?ng quan d? án b?t ??ng s?n.

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| code | text | NOT NULL UNIQUE | Mã d? án n?i b? |
| name | text | NOT NULL | Tên d? án |
| developer | text |  | Ch? ??u t? |
| project\_type | text |  | Lo?i hình: chung c?, nhà ph?, bi?t th?, ??t n?n... |
| address | text |  | ??a ch? |
| district | text |  | Qu?n/huy?n |
| city | text |  | T?nh/thành ph? |
| lat | numeric(9,6) |  | V? ?? |
| lng | numeric(9,6) |  | Kinh ?? |
| total\_area\_m2 | numeric(14,2) |  | T?ng di?n tích d? án |
| total\_units | int |  | T?ng s? c?n/s?n ph?m |
| handover\_date | date |  | D? ki?n bàn giao |
| legal\_status | text |  | Tình tr?ng pháp lý (nguyên v?n do b? ph?n pháp ch? duy?t) |
| description | text |  | Mô t? t?ng quan |
| highlights | jsonb | NOT NULL DEFAULT '[]' | ?i?m n?i b?t d?ng danh sách chu?i |
| status | text | NOT NULL DEFAULT 'selling' CHECK (status IN ('upcoming','selling','sold\_out','handed\_over')) | Tr?ng thái bán hàng |
| is\_active | boolean | NOT NULL DEFAULT true | Cho phép AI s? d?ng d? án này |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m t?o |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m c?p nh?t (trigger t? set) |

* Ch? m?c: idx\_projects\_active ON projects (is\_active, status)

### 4.4. B?ng buildings

Tòa/kh?i/phân khu trong d? án.

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| project\_id | uuid | NOT NULL REFERENCES projects(id) ON DELETE CASCADE | D? án |
| name | text | NOT NULL | Tên tòa/phân khu |
| total\_floors | int |  | S? t?ng |
| description | text |  | Mô t? |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m t?o |

* Ràng bu?c: UNIQUE (project\_id, name)

### 4.5. B?ng units

C?n h?/s?n ph?m bán. Giá và tr?ng thái luôn ???c AI ??c tr?c ti?p t? b?ng này (không d?a vào vector) vì thay ??i th??ng xuyên.

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| project\_id | uuid | NOT NULL REFERENCES projects(id) ON DELETE CASCADE | D? án |
| building\_id | uuid | REFERENCES buildings(id) ON DELETE SET NULL | Tòa/phân khu |
| code | text | NOT NULL | Mã c?n, ví d? A1-1205 |
| floor | int |  | T?ng |
| unit\_type | text |  | Lo?i: studio, 1PN, 2PN, shophouse... |
| bedrooms | smallint |  | S? phòng ng? |
| bathrooms | smallint |  | S? phòng t?m/WC |
| area\_gross\_m2 | numeric(8,2) |  | Di?n tích tim t??ng |
| area\_net\_m2 | numeric(8,2) |  | Di?n tích thông th?y |
| direction | text |  | H??ng c?n |
| balcony\_direction | text |  | H??ng ban công |
| view | text |  | View (sông, công viên, n?i khu...) |
| price | numeric(16,0) |  | Giá bán (VND). NULL = ch?a công b?, AI không ???c nêu giá |
| price\_per\_m2 | numeric(14,0) |  | ??n giá/m2 (VND) |
| price\_note | text |  | Ghi chú giá: ?ã/ch?a VAT, kinh phí b?o trì... |
| status | text | NOT NULL DEFAULT 'available' CHECK (status IN ('available','reserved','sold')) | Tr?ng thái c?n |
| floorplan\_url | text |  | Link m?t b?ng |
| features | jsonb | NOT NULL DEFAULT '{}' | Thu?c tính m? r?ng: n?i th?t bàn giao, s? ch? ?? xe... |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m t?o |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m c?p nh?t (trigger t? set) |

* Ràng bu?c: UNIQUE (project\_id, code)
* Ràng bu?c: CHECK (price IS NULL OR price >= 0)
* Ch? m?c: idx\_units\_search ON units (project\_id, status, bedrooms, price)
* Ch? m?c: idx\_units\_building ON units (building\_id)

### 4.6. B?ng amenities

Ti?n ích n?i khu và ti?n ích xung quanh d? án.

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| project\_id | uuid | NOT NULL REFERENCES projects(id) ON DELETE CASCADE | D? án |
| category | text |  | Nhóm: giáo d?c, y t?, th? thao, th??ng m?i, giao thông... |
| name | text | NOT NULL | Tên ti?n ích |
| description | text |  | Mô t? |
| is\_internal | boolean | NOT NULL DEFAULT true | true = n?i khu, false = xung quanh |
| distance\_km | numeric(6,2) |  | Kho?ng cách t?i d? án (km) |
| travel\_min | int |  | Th?i gian di chuy?n (phút) |
| sort\_order | int | NOT NULL DEFAULT 0 | Th? t? hi?n th? |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m t?o |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m c?p nh?t (trigger t? set) |

* Ch? m?c: idx\_amenities\_project ON amenities (project\_id, is\_internal)

### 4.7. B?ng sales\_policies

Chính sách bán hàng: thanh toán, vay, ?u ?ãi, ??t ch?. ?ây là ngu?n duy nh?t ?? AI nói v? chi?t kh?u hay ?u ?ãi.

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| project\_id | uuid | NOT NULL REFERENCES projects(id) ON DELETE CASCADE | D? án |
| policy\_type | text | NOT NULL | payment | discount | loan | booking | other |
| title | text | NOT NULL | Tiêu ?? chính sách |
| content | text | NOT NULL | N?i dung chi ti?t |
| valid\_from | date |  | Hi?u l?c t? |
| valid\_to | date |  | Hi?u l?c ??n (NULL = ch?a xác ??nh h?t h?n) |
| is\_active | boolean | NOT NULL DEFAULT true | ?ang áp d?ng |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m t?o |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m c?p nh?t (trigger t? set) |

* Ch? m?c: idx\_policies\_project ON sales\_policies (project\_id, policy\_type) WHERE is\_active

### 4.8. B?ng faqs

Câu h?i th??ng g?p do ??i kinh doanh so?n s?n. Câu tr? l?i ? ?ây có ?? tin c?y cao nh?t.

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| project\_id | uuid | NOT NULL REFERENCES projects(id) ON DELETE CASCADE | D? án |
| question | text | NOT NULL | Câu h?i |
| answer | text | NOT NULL | Câu tr? l?i ?ã duy?t |
| sort\_order | int | NOT NULL DEFAULT 0 | Th? t? |
| is\_active | boolean | NOT NULL DEFAULT true | ?ang dùng |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m t?o |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m c?p nh?t (trigger t? set) |

* Ch? m?c: idx\_faqs\_project ON faqs (project\_id) WHERE is\_active

### 4.9. B?ng project\_documents

Tài li?u d? án (brochure, b?ng giá, h? s? pháp lý...). V?n b?n trích xu?t ???c c?t thành nhi?u chunk ?? AI tra c?u.

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| project\_id | uuid | NOT NULL REFERENCES projects(id) ON DELETE CASCADE | D? án |
| title | text | NOT NULL | Tên tài li?u |
| doc\_type | text |  | brochure | legal | price\_list | contract | other |
| file\_url | text |  | ???ng d?n file g?c |
| extracted\_text | text |  | V?n b?n ?ã trích xu?t t? file |
| version | text |  | Phiên b?n tài li?u |
| is\_active | boolean | NOT NULL DEFAULT true | Cho phép AI dùng |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m t?o |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m c?p nh?t (trigger t? set) |

* Ch? m?c: idx\_docs\_project ON project\_documents (project\_id) WHERE is\_active

## Nhóm C. Kho tri th?c cho AI

### 4.10. B?ng knowledge\_chunks

Kho tri th?c AI. M?i dòng là m?t ?o?n v?n b?n ti?ng Vi?t t? ?? ng? c?nh, sinh t? ??ng t? các b?ng nhóm B. AI ch? ???c phép tr? l?i d?a trên n?i dung l?y t? b?ng này và t? các hàm tra c?u có c?u trúc.

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| project\_id | uuid | NOT NULL REFERENCES projects(id) ON DELETE CASCADE | D? án (dùng ?? l?c nhanh) |
| source\_type | text | NOT NULL CHECK (source\_type IN ('project','building','unit','amenity','policy','faq','document')) | Ngu?n sinh ra chunk |
| source\_id | uuid | NOT NULL | Id b?n ghi ngu?n |
| chunk\_index | int | NOT NULL DEFAULT 0 | Th? t? chunk khi m?t ngu?n ???c c?t nhi?u ?o?n |
| title | text |  | Tiêu ?? ng?n ?? hi?n th? ngu?n |
| content | text | NOT NULL | N?i dung chunk |
| metadata | jsonb | NOT NULL DEFAULT '{}' | Thu?c tính l?c: bedrooms, price, status, category... |
| embedding | vector(768) |  | Vector ng? ngh?a (NULL khi ch?a embed) |
| embedding\_model | text |  | Tên model ?ã t?o vector (?? bi?t khi ??i model) |
| embedding\_status | text | NOT NULL DEFAULT 'pending' CHECK (embedding\_status IN ('pending','done','failed')) | Tr?ng thái embedding |
| content\_hash | text | NOT NULL | SHA-256 c?a content, ch? embed l?i khi hash ??i |
| token\_count | int |  | S? token ??c tính |
| tsv | tsvector | GENERATED (sinh t? ??ng) | Ch? m?c full-text không d?u (t? sinh) |
| is\_active | boolean | NOT NULL DEFAULT true | false = AI không ???c dùng chunk này |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m t?o |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m c?p nh?t (trigger t? set) |

* Ràng bu?c: UNIQUE (source\_type, source\_id, chunk\_index)
* Ch? m?c: idx\_kc\_vec ON knowledge\_chunks USING hnsw (embedding vector\_cosine\_ops) WITH (m = 16, ef\_construction = 64)
* Ch? m?c: idx\_kc\_tsv ON knowledge\_chunks USING gin (tsv)
* Ch? m?c: idx\_kc\_project ON knowledge\_chunks (project\_id, source\_type) WHERE is\_active
* Ch? m?c: idx\_kc\_pending ON knowledge\_chunks (embedding\_status) WHERE embedding\_status <> 'done'
* Ch? m?c: idx\_kc\_meta ON knowledge\_chunks USING gin (metadata jsonb\_path\_ops)

## Nhóm D. Khách hàng và h?i tho?i

### 4.11. B?ng customers

Khách hàng ??ng ký tr??c khi chat. S?T và email ???c mã hóa ? t?ng ?ng d?ng; c?t \_hash dùng ?? tìm ki?m và ch?ng trùng mà không c?n gi?i mã.

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| site\_id | uuid | NOT NULL REFERENCES sites(id) | Website khách ??ng ký |
| full\_name | text | NOT NULL | Tên khách (???c phép ??a vào prompt AI ?? x?ng hô) |
| phone\_enc | bytea |  | S?T mã hóa AES-256-GCM |
| phone\_hash | bytea |  | HMAC-SHA256 c?a S?T ?ã chu?n hóa (E.164) |
| phone\_last4 | char(4) |  | 4 s? cu?i ?? hi?n th? che |
| email\_enc | bytea |  | Email mã hóa AES-256-GCM |
| email\_hash | bytea |  | HMAC-SHA256 c?a email ?ã chu?n hóa (ch? th??ng) |
| consent\_at | timestamptz | NOT NULL | Th?i ?i?m ??ng ý x? lý d? li?u cá nhân |
| consent\_version | text | NOT NULL | Phiên b?n v?n b?n ??ng ý ?ã hi?n th? |
| source\_url | text |  | Trang khách ?ang xem khi ??ng ký |
| utm | jsonb | NOT NULL DEFAULT '{}' | Thông tin chi?n d?ch qu?ng cáo |
| profile | jsonb | NOT NULL DEFAULT '{}' | H? s? nhu c?u: budget\_max, bedrooms, purpose, timeline, area... |
| lead\_score | smallint | NOT NULL DEFAULT 0 CHECK (lead\_score BETWEEN 0 AND 100) | ?i?m ti?m n?ng 0-100 |
| lead\_status | text | NOT NULL DEFAULT 'new' CHECK (lead\_status IN ('new','engaged','hot','handed\_over','closed')) | Tr?ng thái lead |
| last\_seen\_at | timestamptz |  | L?n ho?t ??ng cu?i |
| anonymized\_at | timestamptz |  | Th?i ?i?m ?n danh hóa (xóa theo yêu c?u ho?c h?t h?n l?u tr?) |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m t?o |

* Ràng bu?c: CHECK (phone\_hash IS NOT NULL OR email\_hash IS NOT NULL OR anonymized\_at IS NOT NULL)
* Ch? m?c: UNIQUE uq\_cust\_phone ON customers (site\_id, phone\_hash) WHERE phone\_hash IS NOT NULL
* Ch? m?c: UNIQUE uq\_cust\_email ON customers (site\_id, email\_hash) WHERE email\_hash IS NOT NULL
* Ch? m?c: idx\_cust\_lead ON customers (site\_id, lead\_status, lead\_score DESC)

### 4.12. B?ng chat\_sessions

M?t phiên trò chuy?n c?a khách. L?u b?n tóm t?t ?? gi?m s? token ??a vào prompt.

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| customer\_id | uuid | NOT NULL REFERENCES customers(id) | Khách hàng |
| site\_id | uuid | NOT NULL REFERENCES sites(id) | Website |
| project\_id | uuid | REFERENCES projects(id) | D? án ?ang t? v?n chính (n?u xác ??nh ???c) |
| status | text | NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed','handed\_over')) | Tr?ng thái phiên |
| summary | text |  | Tóm t?t h?i tho?i do AI t?o |
| summary\_updated\_at | timestamptz |  | L?n c?p nh?t tóm t?t g?n nh?t |
| message\_count | int | NOT NULL DEFAULT 0 | S? tin nh?n |
| ip\_hash | bytea |  | HMAC c?a IP (không l?u IP g?c) |
| user\_agent | text |  | Trình duy?t (c?t ng?n) |
| started\_at | timestamptz | NOT NULL DEFAULT now() | B?t ??u |
| last\_active\_at | timestamptz | NOT NULL DEFAULT now() | Ho?t ??ng cu?i |
| ended\_at | timestamptz |  | K?t thúc |

* Ch? m?c: idx\_sessions\_customer ON chat\_sessions (customer\_id, started\_at DESC)
* Ch? m?c: idx\_sessions\_active ON chat\_sessions (last\_active\_at) WHERE status = 'active'

### 4.13. B?ng chat\_messages

L?ch s? trò chuy?n t?ng khách. Ngoài n?i dung còn l?u ngu?n AI ?ã dùng, s? token và th?i gian x? lý ?? ki?m toán và ?o hi?u n?ng.

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| session\_id | uuid | NOT NULL REFERENCES chat\_sessions(id) ON DELETE CASCADE | Phiên chat |
| role | text | NOT NULL CHECK (role IN ('user','assistant','system','tool')) | Vai trò ng??i g?i |
| content | text | NOT NULL | N?i dung tin nh?n ?ã hi?n th? cho khách |
| intent | text |  | Ý ??nh: project\_question, price\_inquiry, booking, chitchat, out\_of\_scope... |
| answerable | boolean |  | false = AI không ?? d? li?u, ?ã chuy?n CSKH |
| handoff\_reason | text |  | Lý do chuy?n CSKH n?u có |
| source\_chunk\_ids | uuid[] | NOT NULL DEFAULT '{}' | Các chunk/c?n AI ?ã dùng làm c?n c? |
| retrieval | jsonb |  | ?i?m truy xu?t, các tool ?ã g?i và tham s? (?? debug) |
| guardrail\_flags | text[] | NOT NULL DEFAULT '{}' | C? an toàn: injection\_suspected, pii\_detected, offtopic... |
| llm\_provider | text |  | Nhà cung c?p LLM ?ã dùng |
| llm\_model | text |  | Model ?ã dùng |
| prompt\_id | uuid | REFERENCES ai\_prompts(id) | Phiên b?n prompt ?ã dùng |
| tokens\_in | int |  | Token ??u vào |
| tokens\_out | int |  | Token ??u ra |
| latency\_ms | int |  | T?ng th?i gian x? lý (ms) |
| error\_code | text |  | Mã l?i n?u có |
| trace\_id | text |  | Mã truy v?t xuyên su?t log |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m t?o |

* Ch? m?c: idx\_msg\_session ON chat\_messages (session\_id, created\_at)
* Ch? m?c: idx\_msg\_unanswered ON chat\_messages (created\_at) WHERE answerable = false

## Nhóm E. Chuy?n CSKH và tích h?p Facebook Messenger

### 4.14. B?ng staff\_members

Nhân viên tr?c. Nh?n thông báo qua Facebook Messenger c?a Page. L?u c? h?n c?a "c?a s? 24 gi?" ?? h? th?ng bi?t còn g?i ???c tin cho nhân viên hay không. Nhân viên liên k?t tài kho?n Messenger b?ng mã dùng m?t l?n (l?nh DANGKY).

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| full\_name | text | NOT NULL | H? tên nhân viên |
| role | text | NOT NULL DEFAULT 'agent' CHECK (role IN ('agent','lead','admin')) | Vai trò: nhân viên, tr??ng ca, qu?n tr? |
| messenger\_psid | text | UNIQUE | Page-scoped ID (PSID) c?a nhân viên v?i Page. Ch? có hi?u l?c v?i ?úng Page này |
| link\_code\_hash | bytea |  | SHA-256 c?a mã liên k?t dùng m?t l?n (không l?u mã rõ) |
| link\_code\_expires\_at | timestamptz |  | H?n mã liên k?t (15 phút) |
| last\_messenger\_interaction\_at | timestamptz |  | L?n cu?i nhân viên nh?n tin ho?c b?m nút trong cu?c trò chuy?n v?i Page |
| messenger\_window\_expires\_at | timestamptz |  | last\_messenger\_interaction\_at + 24 gi? |
| backup\_email | text |  | Email d? phòng |
| backup\_telegram\_id | text |  | Telegram d? phòng (tùy ch?n) |
| is\_active | boolean | NOT NULL DEFAULT true | Còn làm vi?c |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m t?o |

### 4.15. B?ng staff\_shifts

L?ch tr?c. H? th?ng tra b?ng này ?? bi?t g?i thông báo cho ai.

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| staff\_id | uuid | NOT NULL REFERENCES staff\_members(id) ON DELETE CASCADE | Nhân viên |
| project\_id | uuid | REFERENCES projects(id) | D? án ph? trách (NULL = t?t c? d? án) |
| starts\_at | timestamptz | NOT NULL | B?t ??u ca |
| ends\_at | timestamptz | NOT NULL | K?t thúc ca |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m t?o |

* Ràng bu?c: CHECK (ends\_at > starts\_at)
* Ch? m?c: idx\_shifts\_time ON staff\_shifts (starts\_at, ends\_at)

### 4.16. B?ng handoff\_tickets

Ticket chuy?n CSKH khi AI không tr? l?i ???c ho?c khách mu?n g?p ng??i. Là trung tâm c?a lu?ng thông báo qua Messenger.

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| ticket\_no | bigint | GENERATED ALWAYS AS IDENTITY UNIQUE | S? hi?u ng?n ?? nhân viên nh?n l?nh, ví d? NHAN 1042 |
| customer\_id | uuid | NOT NULL REFERENCES customers(id) | Khách hàng |
| session\_id | uuid | REFERENCES chat\_sessions(id) | Phiên chat |
| message\_id | uuid | REFERENCES chat\_messages(id) | Tin nh?n gây ra ticket |
| site\_id | uuid | REFERENCES sites(id) | Website |
| project\_id | uuid | REFERENCES projects(id) | D? án liên quan |
| question | text | NOT NULL | Câu h?i g?c c?a khách |
| summary | text |  | Tóm t?t h?i tho?i cho nhân viên |
| customer\_snapshot | jsonb | NOT NULL DEFAULT '{}' | Tên, h? s? nhu c?u t?i th?i ?i?m t?o. KHÔNG ch?a S?T/email d?ng rõ |
| reason | text | NOT NULL CHECK (reason IN ('no\_data','low\_score','timeout','llm\_error','customer\_request','sales\_ready')) | Lý do t?o ticket |
| priority | smallint | NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 3) | 1 = cao (lead nóng), 2 = th??ng, 3 = th?p |
| status | text | NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','notifying','sent','acknowledged','escalated','resolved','failed')) | Tr?ng thái x? lý |
| idempotency\_key | text | NOT NULL UNIQUE | Khóa ch?ng t?o trùng (session + hash câu h?i + khung th?i gian) |
| assigned\_staff\_id | uuid | REFERENCES staff\_members(id) | Nhân viên ?ã nh?n |
| attempts | int | NOT NULL DEFAULT 0 | S? l?n th? g?i |
| next\_retry\_at | timestamptz |  | L?n th? g?i ti?p theo |
| first\_notified\_at | timestamptz |  | L?n ??u g?i thành công |
| acknowledged\_at | timestamptz |  | Th?i ?i?m nhân viên nh?n |
| escalated\_at | timestamptz |  | Th?i ?i?m leo thang |
| resolved\_at | timestamptz |  | Th?i ?i?m x? lý xong |
| resolution\_note | text |  | Ghi chú k?t qu? |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m t?o |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m c?p nh?t (trigger t? set) |

* Ch? m?c: idx\_tickets\_open ON handoff\_tickets (status, created\_at) WHERE status IN ('pending','notifying','sent','escalated')
* Ch? m?c: idx\_tickets\_customer ON handoff\_tickets (customer\_id, created\_at DESC)

### 4.17. B?ng notification\_deliveries

Nh?t ký t?ng l?n g?i thông báo cho nhân viên, theo t?ng kênh (Messenger, email, Telegram).

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| id | uuid | PRIMARY KEY DEFAULT gen\_random\_uuid() | Khóa chính |
| ticket\_id | uuid | NOT NULL REFERENCES handoff\_tickets(id) ON DELETE CASCADE | Ticket |
| staff\_id | uuid | REFERENCES staff\_members(id) | Nhân viên nh?n |
| channel | text | NOT NULL CHECK (channel IN ('messenger','email','telegram')) | Kênh g?i |
| status | text | NOT NULL CHECK (status IN ('queued','sent','failed')) | K?t qu? |
| external\_msg\_id | text |  | Mã tin nh?n (message\_id) do Meta tr? v? |
| error\_code | text |  | Mã l?i |
| error\_message | text |  | Mô t? l?i |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m t?o |

* Ch? m?c: idx\_deliv\_ticket ON notification\_deliveries (ticket\_id)

### 4.18. B?ng meta\_page\_credentials

Page access token c?a Facebook Page dùng ?? g?i tin. Token mã hóa. Không dùng refresh token xoay vòng; thay vào ?ó có job ki?m tra token còn h?p l? ??nh k? và c?nh báo khi Meta tr? l?i token (mã 190).

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| page\_id | text | PRIMARY KEY | Id c?a Facebook Page |
| app\_id | text | NOT NULL | Id ?ng d?ng Meta |
| page\_access\_token\_enc | bytea | NOT NULL | Page access token mã hóa AES-GCM |
| token\_kind | text | NOT NULL DEFAULT 'page' CHECK (token\_kind IN ('page','system\_user')) | Lo?i token: page ho?c system user (không h?t h?n) |
| token\_expires\_at | timestamptz |  | H?n token n?u Meta tr? v? (NULL = không rõ/không h?t h?n) |
| status | text | NOT NULL DEFAULT 'active' CHECK (status IN ('active','invalid')) | invalid khi g?p l?i token (190); ch?n g?i và phát c?nh báo |
| last\_validated\_at | timestamptz |  | L?n ki?m tra token thành công g?n nh?t |
| key\_version | smallint | NOT NULL DEFAULT 1 | Phiên b?n khóa mã hóa ?ã dùng |
| updated\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m c?p nh?t (trigger t? set) |

### 4.19. B?ng meta\_webhook\_events

S? ki?n webhook nh?n t? Meta. Dùng ?? ch?ng x? lý l?p (replay) và truy v?t. Ch? ký c?a Meta không có d?u th?i gian nên ch?ng phát l?i d?a vào c?t event\_id.

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| event\_id | text | PRIMARY KEY | Mã duy nh?t: message.mid v?i tin nh?n; hash c?a (sender, timestamp, payload) v?i postback |
| event\_name | text |  | message | postback | other |
| staff\_id | uuid | REFERENCES staff\_members(id) | Nhân viên liên quan (n?u xác ??nh ???c) |
| payload | jsonb | NOT NULL | N?i dung s? ki?n (?ã che n?i dung ngoài l?nh n?u ng??i g?i không ph?i nhân viên) |
| processed | boolean | NOT NULL DEFAULT false | ?ã x? lý |
| received\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m nh?n |

* Ch? m?c: idx\_mevents\_time ON meta\_webhook\_events (received\_at)

## Nhóm F. V?n hành và ki?m toán

### 4.20. B?ng outbox\_events

Hàng ??i s? ki?n theo m?u Outbox: ghi cùng transaction v?i d? li?u nghi?p v?, worker l?y ra x? lý b?ng FOR UPDATE SKIP LOCKED. Dùng cho d?ng l?i chunk, embedding, g?i Messenger, leo thang.

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| id | bigserial | PRIMARY KEY | Khóa chính t?ng d?n |
| event\_type | text | NOT NULL | chunk.rebuild | embed.chunk | handoff.notify | handoff.escalate | session.summarize |
| aggregate\_type | text | NOT NULL | Lo?i ??i t??ng (tên b?ng) |
| aggregate\_id | uuid |  | Id ??i t??ng |
| payload | jsonb | NOT NULL DEFAULT '{}' | D? li?u kèm theo |
| status | text | NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','done','failed','dead')) | Tr?ng thái x? lý |
| attempts | int | NOT NULL DEFAULT 0 | S? l?n ?ã th? |
| max\_attempts | int | NOT NULL DEFAULT 8 | S? l?n th? t?i ?a tr??c khi chuy?n dead |
| next\_attempt\_at | timestamptz | NOT NULL DEFAULT now() | L?n th? ti?p theo (backoff) |
| locked\_at | timestamptz |  | Worker khóa lúc nào |
| last\_error | text |  | L?i g?n nh?t |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m t?o |
| processed\_at | timestamptz |  | Hoàn thành lúc |

* Ch? m?c: idx\_outbox\_pending ON outbox\_events (next\_attempt\_at) WHERE status IN ('pending','failed')
* Ch? m?c: idx\_outbox\_agg ON outbox\_events (aggregate\_type, aggregate\_id)

### 4.21. B?ng audit\_logs

Nh?t ký truy c?p và thay ??i d? li?u nh?y c?m (xem S?T khách, xu?t d? li?u, ??i c?u hình, xóa d? li?u).

| **C?t** | **Ki?u** | **Ràng bu?c / m?c ??nh** | **Ý ngh?a** |
| --- | --- | --- | --- |
| id | bigserial | PRIMARY KEY | Khóa chính |
| actor\_type | text | NOT NULL | staff | admin | system |
| actor\_id | text |  | Id ng??i/thành ph?n th?c hi?n |
| action | text | NOT NULL | Hành ??ng: view\_phone, export, delete\_customer, update\_site... |
| entity | text |  | Lo?i ??i t??ng |
| entity\_id | text |  | Id ??i t??ng |
| ip | inet |  | ??a ch? IP |
| meta | jsonb | NOT NULL DEFAULT '{}' | Chi ti?t |
| created\_at | timestamptz | NOT NULL DEFAULT now() | Th?i ?i?m t?o |

* Ch? m?c: idx\_audit\_time ON audit\_logs (created\_at)
* Ch? m?c: idx\_audit\_entity ON audit\_logs (entity, entity\_id)

# 5. Kho tri th?c AI (knowledge\_chunks)

## 5.1 Cách sinh chunk t? t?ng ngu?n

| **Ngu?n** | **N?i dung chunk (ví d?)** | **Metadata dùng ?? l?c** | **Khi nào d?ng l?i** |
| --- | --- | --- | --- |
| projects | D? án Sunrise Riverside do Công ty ABC phát tri?n, lo?i hình chung c?, t?i qu?n X, thành ph? Y. Bàn giao d? ki?n quý 4/2027. ?i?m n?i b?t: ... | {"type":"project"} | Khi projects ??i |
| buildings | Tòa A1 c?a d? án Sunrise Riverside có 35 t?ng. ... | {"building":"A1"} | Khi buildings ??i |
| units | C?n A1-1205, tòa A1, t?ng 12, 2 phòng ng?, 2 phòng t?m, di?n tích thông th?y 68 m2, h??ng ?ông Nam, view sông. Giá 3,2 t? ??ng. Tr?ng thái: còn tr?ng. | {"bedrooms":2,"price":3200000000,"status":"available"} | Khi c?n ??i giá, tr?ng thái ho?c thu?c tính |
| amenities | Ti?n ích n?i khu: H? b?i vô c?c t?ng 5, m? c?a 6h-21h. ... | {"category":"th? thao","internal":true} | Khi amenities ??i |
| sales\_policies | Chính sách thanh toán: ??t ch? 50 tri?u, ??t 1 thanh toán 20%... Hi?u l?c ??n 31/03/2027. | {"policy\_type":"payment","valid\_to":"2027-03-31"} | Khi chính sách ??i ho?c h?t h?n |
| faqs | H?i: D? án có cho vay ngân hàng không? ?áp: ... | {"type":"faq"} | Khi faq ??i |
| project\_documents | ?o?n v?n b?n c?t t? tài li?u, 500-800 token, ch?ng l?n 80 token, kèm tên tài li?u và s? trang | {"doc\_type":"legal","page":3} | Khi t?i tài li?u m?i ho?c ??i phiên b?n |

|  |
| --- |
| Chunk c?a units v?n ???c t?o ?? AI hi?u ý khách ("c?n view sông t?ng cao"), nh?ng **giá và tr?ng thái trong câu tr? l?i luôn ???c l?y l?i t? b?ng `units` qua `search\_units()`** ?? b?o ??m m?i nh?t. N?u hai ngu?n khác nhau thì b?ng units th?ng. |

## 5.2 Quy trình ??ng b?

1. Nhân viên c?p nh?t d? li?u (import Excel ho?c công c? qu?n tr?). Trigger trg\_enqueue\_chunk\_rebuild ghi s? ki?n chunk.rebuild vào outbox\_events trong cùng transaction.
2. Worker l?y s? ki?n (FOR UPDATE SKIP LOCKED), gom các s? ki?n cùng project trong 10 giây ?? tránh làm l?i nhi?u l?n khi import hàng lo?t.
3. Worker d?ng l?i v?n b?n chunk t? d? li?u g?c theo m?u ? m?c 5.1, tính SHA-256.
4. N?u hash trùng chunk c? thì b? qua. N?u khác thì c?p nh?t content, ??t embedding\_status = pending, ghi s? ki?n embed.chunk.
5. Worker g?i API embedding theo lô (t?i ?a 50 chunk/l?n), ghi embedding, embedding\_model, ??t done. L?i thì retry theo backoff, quá s? l?n thì failed và c?nh báo.
6. B?n ghi ngu?n b? xóa ho?c is\_active = false thì chunk t??ng ?ng ???c ??t is\_active = false (không xóa v?t lý ngay ?? truy v?t).

## 5.3 Thông s? tra c?u ?? xu?t

| **Thông s?** | **Giá tr? kh?i ?i?m** | **Gi?i thích** |
| --- | --- | --- |
| S? chi?u vector | 768 | C?u hình ??u ra c?a model embedding. N?u ??i model/chi?u thì ph?i t?o c?t m?i và embed l?i toàn b? |
| S? chunk ??a vào prompt | 5 ??n 8 | ?? ng? c?nh mà không làm ch?m LLM |
| Ng??ng similarity t?i thi?u | 0,55 (c?n hi?u ch?nh) | D??i ng??ng và không có k?t qu? t? tool thì b? qua LLM, chuy?n th?ng CSKH. Hi?u ch?nh b?ng b? 200 câu ki?m th? |
| H?ng s? RRF | 60 | Giá tr? thông d?ng, ít c?n ch?nh |
| S? ?ng viên m?i nhánh | 20 | Vector 20 và full-text 20 r?i h?p nh?t l?y top N |
| HNSW | m = 16, ef\_construction = 64 | ?i?m cân b?ng t?c ?? và ?? chính xác. T?ng hnsw.ef\_search khi c?n ?? chính xác cao h?n |

|  |
| --- |
| **L?c theo d? án và ch? m?c HNSW:** khi l?c project\_id r?i m?i tìm vector, pgvector có th? tr? ít k?t qu? h?n mong mu?n. Khuy?n ngh? dùng pgvector 0.8 tr? lên và b?t SET hnsw.iterative\_scan = relaxed\_order. N?u s? d? án l?n, tách partition theo project\_id. |

# 6. Hàm, trigger và view

T?t c? ?o?n SQL d??i ?ây n?m trong schema.sql và ?ã ???c ch?y th? trên PostgreSQL 16 v?i pgvector.

## 6.1 Hàm n?n t?ng

immutable\_unaccent là l?p b?c ?? b? d?u dùng ???c trong c?t sinh t? ??ng. L?u ý ?ây là ?i?u ch?nh so v?i b?n phác th?o tr??c: hàm unaccent() g?c không ???c phép dùng tr?c ti?p trong c?t GENERATED.

-- B?c unaccent thành IMMUTABLE ?? dùng ???c trong c?t GENERATED và index

CREATE OR REPLACE FUNCTION immutable\_unaccent(text) RETURNS text

LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT AS

$$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;

-- T? c?p nh?t updated\_at

CREATE OR REPLACE FUNCTION set\_updated\_at() RETURNS trigger

LANGUAGE plpgsql AS $$

BEGIN

NEW.updated\_at := now();

RETURN NEW;

END $$;

## 6.2 Trigger ??ng b? kho tri th?c

-- Khi d? li?u d? án ??i, ghi s? ki?n ?? worker d?ng l?i knowledge\_chunks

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

Trigger ???c g?n vào các b?ng: projects, buildings, units, amenities, sales\_policies, faqs, project\_documents. Các b?ng có c?t updated\_at ???c g?n thêm trigger set\_updated\_at.

## 6.3 Hàm search\_units (tool cho AI)

AI không t? sinh SQL. Khi khách h?i "c?n 2 phòng ng? d??i 3,5 t? h??ng ?ông Nam", backend g?i hàm này v?i tham s? ?ã ki?m tra ki?u. Hàm ch? tr? c?n available, t?i ?a 10 dòng.

-- Tool tra c?u c?n: AI g?i hàm này, KHÔNG t? vi?t SQL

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

## 6.4 Hàm hybrid\_search (tra c?u v?n b?n)

Tr? v? c? similarity (?? gi?ng vector, thang 0-1, dùng ?? so ng??ng) và score (?i?m RRF, dùng ?? x?p h?ng).

-- Tra c?u lai: vector + full-text, h?p nh?t b?ng Reciprocal Rank Fusion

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

-- C?n còn bán (AI ch? nên ??c view này khi g?i ý)

CREATE OR REPLACE VIEW v\_units\_available AS

SELECT u.\*, b.name AS building\_name

FROM units u LEFT JOIN buildings b ON b.id = u.building\_id

WHERE u.status = 'available';

-- Câu h?i AI ch?a tr? l?i ???c: ngu?n ?? b? sung FAQ

CREATE OR REPLACE VIEW v\_unanswered\_questions AS

SELECT t.created\_at, t.ticket\_no, t.project\_id, t.reason, t.question, t.status

FROM handoff\_tickets t

WHERE t.reason IN ('no\_data', 'low\_score');

-- T?ng quan lead cho BI/báo cáo: KHÔNG ch?a S?T/email

CREATE OR REPLACE VIEW v\_lead\_overview AS

SELECT c.id, c.site\_id, c.full\_name, c.phone\_last4, c.lead\_score, c.lead\_status,

c.profile, c.created\_at, c.last\_seen\_at,

(SELECT count(\*) FROM handoff\_tickets t WHERE t.customer\_id = c.id) AS ticket\_count

FROM customers c

WHERE c.anonymized\_at IS NULL;

# 7. B?o m?t d? li?u

## 7.1 Phân lo?i d? li?u

| **M?c** | **D? li?u** | **Bi?n pháp** |
| --- | --- | --- |
| Công khai | Thông tin d? án, ti?n ích, giá niêm y?t | Quy?n ??c r?ng cho d?ch v? chat |
| N?i b? | C?u hình site, prompt, l?ch tr?c, log k? thu?t | Ch? d?ch v? n?i b? và qu?n tr? |
| B?o m?t | H? tên, S?T, email, h? s? nhu c?u, n?i dung chat | Mã hóa c?t S?T/email, phân quy?n theo vai trò, audit khi xem |
| Tuy?t m?t | Page access token Facebook, khóa mã hóa, khóa ký JWT, App Secret | Mã hóa, l?u trong Vault/KMS, role chat không có quy?n ??c |

## 7.2 Mã hóa c?t S?T và email

* **Thu?t toán:** AES-256-GCM t?i t?ng ?ng d?ng. ??nh d?ng l?u: [1 byte phiên b?n khóa][12 byte nonce][b?n mã][16 byte tag].
* **Khóa:** khóa d? li?u (DEK) ???c b?c b?i khóa chính (KEK) l?u trong Vault ho?c KMS. Xoay khóa b?ng cách t?ng phiên b?n và mã hóa l?i d?n b?ng job n?n.
* **Tìm ki?m không c?n gi?i mã:** phone\_hash = HMAC-SHA256(pepper, s? ?i?n tho?i E.164). Pepper là bí m?t riêng, l?u ngoài c? s? d? li?u. Nh? v?y ch?ng trùng khách và tìm khách theo S?T mà DBA c?ng không ??c ???c s? th?t.
* **Chu?n hóa tr??c khi b?m:** S?T v? d?ng +84..., email v? ch? th??ng và b? kho?ng tr?ng.
* **Hi?n th?:** giao di?n và báo cáo ch? dùng phone\_last4. Gi?i mã S?T ch? x?y ra khi t?o thông báo cho nhân viên và ???c ghi vào audit\_logs.
* **Không ??a S?T/email vào prompt g?i LLM.** H? tên và h? s? nhu c?u thì ???c.

## 7.3 Phân quy?n theo role

| **Role** | **Dùng b?i** | **Quy?n** |
| --- | --- | --- |
| app\_chat | D?ch v? API chat | ??c d? li?u d? án và knowledge\_chunks. Ghi customers, chat\_\*, handoff\_tickets, outbox\_events. KHÔNG ??c meta\_page\_credentials, audit\_logs |
| app\_worker | Worker n?n | ??c/ghi outbox\_events, knowledge\_chunks, notification\_deliveries, meta\_\*. ??c customers ?? gi?i mã S?T khi g?i thông báo |
| app\_admin | Công c? import/qu?n tr? | Ghi nhóm B, sites, ai\_prompts, staff\_\*. Không ??c n?i dung chat |
| app\_report | BI, báo cáo | Ch? SELECT trên view ?ã che PII (v\_lead\_overview, v\_unanswered\_questions) |
| dba | Qu?n tr? CSDL | Toàn quy?n, truy c?p qua bastion/VPN, m?i phiên ???c ghi log |

## 7.4 Row-Level Security (tùy ch?n nhi?u website)

Khi có nhi?u website ??c l?p, b?t RLS ?? m?t site không ??c ???c khách c?a site khác, k? c? khi code có l?i:

ALTER TABLE customers ENABLE ROW LEVEL SECURITY;

CREATE POLICY site\_isolation ON customers

USING (site\_id = current\_setting('app.site\_id')::uuid);

-- M?i request: SET LOCAL app.site\_id = '<uuid c?a site>';

## 7.5 Th?i h?n l?u tr? (?? xu?t, c?n pháp ch? xác nh?n)

| **D? li?u** | **Th?i h?n** | **Cách x? lý khi h?t h?n** |
| --- | --- | --- |
| chat\_messages, chat\_sessions | 24 tháng k? t? ho?t ??ng cu?i | Xóa ho?c ?n danh |
| customers | 24 tháng không phát sinh ho?t ??ng | ?n danh hóa: xóa phone\_enc, email\_enc, hash; gi? th?ng kê |
| handoff\_tickets, notification\_deliveries | 24 tháng | ?n danh hóa |
| meta\_webhook\_events | 90 ngày | Xóa |
| outbox\_events (done) | 30 ngày | Xóa |
| audit\_logs | 24 tháng | L?u tr? l?nh r?i xóa |

**Quy?n c?a ch? th? d? li?u:** khi khách yêu c?u xóa, h? th?ng ??t anonymized\_at, xóa các c?t \*\_enc, \*\_hash, full\_name và thay n?i dung chat b?ng b?n ?ã ?n danh. Quy trình này ghi vào audit\_logs. Ngh? ??nh 13/2023/N?-CP yêu c?u có c? ch? này, b?n nên trao ??i thêm v?i lu?t s? v? th?i h?n c? th?.

# 8. Hi?u n?ng và v?n hành

## 8.1 ??c tính dung l??ng

| **B?ng** | **Gi? ??nh** | **??c tính** |
| --- | --- | --- |
| knowledge\_chunks | 50.000 chunk, m?i vector 768 chi?u ? 3 KB, ch? m?c HNSW c? 1-2 l?n d? li?u vector | Kho?ng 0,3 ??n 0,6 GB cho vector và ch? m?c |
| chat\_messages | 1 tri?u tin, trung bình 2 KB (kèm metadata) | Kho?ng 2 GB |
| audit\_logs, outbox\_events | T?ng ??u, có d?n d?p ??nh k? | D??i 1 GB |

*?ây là ??c tính thô ?? ch?n ? ??a ban ??u (?? xu?t 100 GB SSD cho MVP). Hãy ?o l?i sau 2 tu?n ch?y th?t.*

## 8.2 Ch? m?c và truy v?n

* Hai truy v?n nóng nh?t là hybrid\_search và search\_units. M?c tiêu m?i truy v?n d??i 100 ms khi b?ng có 50.000 chunk và 5.000 c?n.
* Dùng EXPLAIN (ANALYZE, BUFFERS) ki?m tra khi tri?n khai, và b?t pg\_stat\_statements ?? theo dõi truy v?n ch?m.
* Dùng PgBouncer (transaction pooling) khi s? k?t n?i v??t 50.
* Index riêng cho t?ng truy v?n l?c theo tr?ng thái (partial index) ?? index nh? và nhanh.

## 8.3 C?u hình khuy?n ngh? cho MVP

| **Tham s?** | **G?i ý** | **Lý do** |
| --- | --- | --- |
| shared\_buffers | 25% RAM | M?c ??nh t?t cho máy riêng |
| effective\_cache\_size | 60-70% RAM | Giúp planner ch?n index |
| work\_mem | 16-32 MB | Cho s?p x?p trong hybrid\_search |
| maintenance\_work\_mem | 1-2 GB | T?ng t?c d?ng ch? m?c HNSW |
| hnsw.ef\_search | 40 (t?ng lên 100 n?u thi?u k?t qu?) | Cân b?ng t?c ?? và ?? ph? |
| autovacuum | B?t, ng??ng th?p cho outbox\_events | B?ng c?p nh?t liên t?c c?n vacuum th??ng xuyên |

## 8.4 Sao l?u và khôi ph?c

* Sao l?u liên t?c WAL archiving (pgBackRest ho?c WAL-G) ?? khôi ph?c t?i m?t th?i ?i?m (PITR), c?ng b?n ??y ?? m?i ?êm.
* B?n sao l?u ???c mã hóa và l?u ? n?i khác máy ch? chính.
* Di?n t?p khôi ph?c ít nh?t m?i quý, ghi l?i th?i gian th?c t? (RTO) và l??ng d? li?u m?t t?i ?a (RPO). M?c tiêu ?? xu?t: RPO d??i 15 phút, RTO d??i 2 gi?.
* Giai ?o?n 2: b?n sao ??c (replica) cho báo cáo; partition chat\_messages theo tháng khi v??t 10 tri?u dòng.

# 9. Quy trình n?p và c?p nh?t d? li?u

## 9.1 Ngu?n d? li?u

Giai ?o?n MVP: ??i kinh doanh ?i?n file Excel theo m?u (Ph? l?c A), công c? dòng l?nh import ki?m tra r?i n?p vào c? s? d? li?u. Giai ?o?n 2: trang qu?n tr? web. N?u b?n ?ã có h? th?ng qu?n lý s?n ph?m, có th? ??ng b? qua API ho?c ??c tr?c ti?p b?ng trung gian.

## 9.2 Quy t?c ki?m tra khi import

* Mã c?n không trùng trong cùng d? án; giá không âm; tr?ng thái n?m trong danh sách cho phép.
* C?n có giá tr?ng s? ???c ?ánh d?u "ch?a công b? giá", AI không ???c nêu giá cho c?n này.
* Chính sách h?t h?n (valid\_to ?ã qua) t? b? lo?i kh?i k?t qu? tra c?u.
* Báo cáo l?i theo t?ng dòng; import ch?y trong m?t transaction, có l?i thì không n?p ph?n nào.
* C?nh báo n?u d? li?u giá không ???c c?p nh?t quá 30 ngày.

## 9.3 Qu?n lý phiên b?n schema

* M?i thay ??i c?u trúc qua file migration ?ánh s? (0001\_init.sql, 0002\_...). Không s?a tay trên production.
* Migration ph?i t??ng thích ng??c m?t phiên b?n: thêm c?t tr??c, ??i code, r?i m?i xóa c?t c?.
* ??i model embedding: thêm c?t embedding\_v2, embed song song, ki?m tra ch?t l??ng, chuy?n hàm tra c?u sang c?t m?i r?i m?i xóa c?t c?.

# 10. Truy v?n m?u

### Tìm c?n phù h?p nhu c?u khách

SELECT code, building\_name, floor, bedrooms, area\_net\_m2, direction, price

FROM search\_units(

ARRAY['<project\_id>']::uuid[],

p\_max\_price := 3500000000, p\_bedrooms := 2::smallint, p\_direction := 'dong nam');

### Tra c?u v?n b?n cho m?t câu h?i

SELECT title, content, similarity, score

FROM hybrid\_search(ARRAY['<project\_id>']::uuid[], $1::vector, 'd? án có h? b?i không', 8);

### L?y ng? c?nh h?i tho?i ??a cho AI (8 l??t g?n nh?t)

SELECT role, content FROM (

SELECT role, content, created\_at FROM chat\_messages

WHERE session\_id = $1 AND role IN ('user','assistant')

ORDER BY created\_at DESC LIMIT 8) m

ORDER BY created\_at;

### Ticket ch?a ???c nh?n quá 5 phút (?? leo thang)

SELECT id, ticket\_no, created\_at FROM handoff\_tickets

WHERE status IN ('sent','escalated') AND acknowledged\_at IS NULL

AND first\_notified\_at < now() - interval '5 minutes';

### Nhân viên ?ang tr?c và còn g?i ???c tin Messenger (c?a s? 24 gi?)

SELECT sm.id, sm.full\_name, sm.messenger\_psid

FROM staff\_shifts ss JOIN staff\_members sm ON sm.id = ss.staff\_id

WHERE now() BETWEEN ss.starts\_at AND ss.ends\_at

AND sm.is\_active AND sm.messenger\_psid IS NOT NULL

AND sm.messenger\_window\_expires\_at > now() + interval '5 minutes'

AND (ss.project\_id IS NULL OR ss.project\_id = $1);

### Câu h?i khách hay h?i mà AI ch?a tr? l?i ???c (7 ngày)

SELECT question, count(\*) AS so\_lan

FROM v\_unanswered\_questions

WHERE created\_at > now() - interval '7 days'

GROUP BY question ORDER BY so\_lan DESC LIMIT 20;

# Ph? l?c A. M?u file Excel nh?p d? li?u d? án

M?i sheet t??ng ?ng m?t b?ng. Dòng ??u là tên c?t. Các c?t có d?u (\*) là b?t bu?c.

| **Sheet** | **Các c?t** | **Ghi chú** |
| --- | --- | --- |
| projects | code\*, name\*, developer, project\_type, address, district, city, total\_area\_m2, total\_units, handover\_date, legal\_status, description, highlights (ng?n cách b?ng d?u |), status | M?t dòng m?t d? án |
| buildings | project\_code\*, name\*, total\_floors, description |  |
| units | project\_code\*, building\_name, code\*, floor, unit\_type, bedrooms, bathrooms, area\_gross\_m2, area\_net\_m2, direction, balcony\_direction, view, price, price\_note, status\*, floorplan\_url | Giá tính b?ng VND, không dùng d?u ch?m phân cách. Tr?ng thái: available, reserved, sold |
| amenities | project\_code\*, category, name\*, description, is\_internal (1/0), distance\_km, travel\_min |  |
| sales\_policies | project\_code\*, policy\_type\*, title\*, content\*, valid\_from, valid\_to | Ch? nh?p chính sách ?ã ???c duy?t |
| faqs | project\_code\*, question\*, answer\* | Câu tr? l?i do kinh doanh duy?t |
