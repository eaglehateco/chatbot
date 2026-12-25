**TÀI LI?U D? ÁN**

**K? ho?ch tri?n khai**

Chatbox AI t? v?n b?t ??ng s?n nhúng website, k?t n?i Facebook Messenger

| **Thông tin** | **N?i dung** |
| --- | --- |
| **Tài li?u** | K? ho?ch tri?n khai d? án |
| **Phiên b?n** | 1.0 |
| **Ngày l?p** | 21/12/2026 |
| **Th?i gian d? ki?n** | 7 tu?n phát tri?n và ch?y th?, thêm 3 tu?n ?n ??nh |
| **Tài li?u ?i kèm** | Thi?t k? h? th?ng, Thi?t k? c? s? d? li?u, schema.sql, Prompt giao vi?c cho AI l?p trình |
| **Tr?ng thái** | B?n ?? xu?t, ch? ch?t ph?m vi và ngu?n l?c |

**M?c l?c**

1. T?ng quan d? án

2. T? ch?c d? án

3. L? trình t?ng th?

4. Chi ti?t công vi?c theo giai ?o?n

5. Ngu?n l?c và chi phí c?n d? trù

6. Qu?n lý r?i ro

7. Ki?m th? và tiêu chí nghi?m thu

8. K? ho?ch go-live và quay lui

9. V?n hành sau go-live

10. Vi?c phía b?n c?n chu?n b?

11. Ch? s? ?o hi?u qu?

# 1. T?ng quan d? án

## 1.1 M?c tiêu

* Xây chatbox nhúng vào nhi?u website b?ng m?t dòng mã, khách ph?i nh?p tên và s? ?i?n tho?i ho?c email tr??c khi chat.
* Tr? lý AI (m?c ??nh Gemini, có th? thay b?ng nhà cung c?p khác) t? v?n nh? m?t nhân viên kinh doanh b?t ??ng s?n chuyên nghi?p, **ch? d?a trên d? li?u d? án trong PostgreSQL t? host**.
* Khi AI không có thông tin ?? tr? l?i, h? th?ng t? ??ng báo cho nhân viên tr?c qua **Facebook Messenger** (Facebook Page c?a công ty) ?? nhân viên ch? ??ng liên h? khách.
* B?o m?t cao: d? li?u cá nhân ???c mã hóa, có ki?m soát truy c?p và nh?t ký ki?m toán.

## 1.2 Ba quy t?c b?t bi?n

| **Quy t?c** | **Cách b?o ??m** |
| --- | --- |
| 1. Ch? dùng d? li?u d? án ?? tr? l?i | Tra c?u t? DB, prompt ch?n ki?n th?c ngoài, b?t bu?c trích ngu?n, có b? ki?m tra sau khi AI tr? l?i (grounding validator) |
| 2. Không có d? li?u thì chuy?n CSKH qua Facebook Messenger | T?o ticket, g?i Messenger cho nhân viên tr?c, có retry, leo thang và kênh d? phòng |
| 3. Tr? l?i không quá 20 giây | Gi?i h?n th?i gian t?ng b??c, t?ng h?n chót 18 giây, quá h?n thì tr? câu d? phòng và chuy?n CSKH |

## 1.3 Ph?m vi

| **H?ng m?c** | **B?n ??u (MVP, 7 tu?n)** | **Giai ?o?n 2** |
| --- | --- | --- |
| Widget nhúng | Form ??ng ký, chat có hi?u ?ng gõ ch?, giao di?n mobile, tùy bi?n màu và logo theo site | ?a ngôn ng?, g?i ?nh, g?i ý nhanh b?ng nút |
| Tr? lý AI | Gemini, ki?n trúc adapter s?n sàng thêm nhà cung c?p khác, tra c?u vector + t? khóa, tra c?u c?n b?ng hàm | Ch?y th?t thêm 1 nhà cung c?p khác, A/B th? prompt |
| D? li?u | PostgreSQL, nh?p d? li?u t? Excel b?ng công c? dòng l?nh | Trang qu?n tr? web, ??ng b? t? h? th?ng qu?n lý s?n ph?m |
| Chuy?n CSKH | Messenger cho nhân viên tr?c, nh?n x? lý b?ng nút b?m ho?c l?nh, leo thang, email d? phòng | B?ng ?i?u khi?n ticket, tích h?p CRM |
| H? s? khách | Ghi nh?n nhu c?u, ch?m ?i?m lead, báo lead nóng | T? ??ng g?i ý ch?m sóc sau chat |
| B?o m?t và v?n hành | Mã hóa d? li?u cá nhân, giám sát, c?nh báo, sao l?u | Ki?m th? xâm nh?p b?i bên th? ba |

## 1.4 Ngoài ph?m vi

* Thanh toán ho?c ??t c?c tr?c tuy?n.
* Chatbot trên Zalo/Facebook/Telegram dành cho khách (Facebook Page ch? dùng n?i b? ?? báo nhân viên, không t? tr? l?i ng??i l? nh?n vào Page).
* G?i ?i?n b?ng AI, nh?n di?n gi?ng nói.
* T? ??ng sinh h?p ??ng ho?c báo giá có hi?u l?c pháp lý.

# 2. T? ch?c d? án

## 2.1 Vai trò và trách nhi?m

| **Vai trò** | **S? ng??i** | **Trách nhi?m chính** |
| --- | --- | --- |
| Ch? d? án (Product Owner) - phía b?n | 1 | Quy?t ??nh ph?m vi, nghi?m thu, duy?t n?i dung t? v?n và chính sách |
| Qu?n lý d? án / phân tích nghi?p v? | 1 | L?p k? ho?ch, theo dõi ti?n ??, r?i ro, làm vi?c v?i Meta (Facebook) và ??i kinh doanh |
| L?p trình backend | 2 | API, orchestrator AI, tích h?p Gemini, Meta Messenger, worker |
| L?p trình frontend | 1 | Widget nhúng, giao di?n chat |
| DevOps / b?o m?t (bán th?i gian) | 1 | H? t?ng, CI/CD, giám sát, rà soát b?o m?t |
| Ki?m th? (QA) | 1 | K?ch b?n ki?m th?, b? câu h?i ?ánh giá AI, ki?m th? t?i |
| Chuyên viên d? li?u d? án - phía b?n | 1 | Chu?n b? và duy?t d? li?u d? án, FAQ, chính sách |
| Nhân viên tr?c (Messenger) - phía b?n | 2 ??n 3 | Th? nghi?m lu?ng nh?n ticket, góp ý n?i dung, v?n hành sau go-live |

?ây là c? c?u ?? xu?t cho ti?n ?? 7 tu?n. N?u có ít ng??i h?n, th?i gian kéo dài t??ng ?ng (xem m?c 5).

## 2.2 Cách làm vi?c

* Chia nh? theo tu?n (sprint 1 tu?n). ??u tu?n ch?t vi?c, cu?i tu?n demo k?t qu? ch?y ???c.
* H?p nhanh 15 phút m?i ngày. Cu?i m?i giai ?o?n có bu?i nghi?m thu v?i ch? d? án.
* Mã ngu?n qu?n lý trên Git, m?i thay ??i ph?i qua review và pipeline ki?m th? t? ??ng.
* M?i quy?t ??nh thay ??i ph?m vi ghi vào nh?t ký thay ??i và ???c ch? d? án duy?t.

# 3. L? trình t?ng th?

Tu?n 0 là tu?n chu?n b?. M?t s? giai ?o?n ch?y song song ?? rút ng?n th?i gian (??c bi?t widget và handoff Messenger).

| **H?ng m?c** | **T0** | **T1** | **T2** | **T3** | **T4** | **T5** | **T6** | **T7** | **T8** | **T9** | **T10** |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **G?0. Chu?n b? và kh?i ??ng** |  |  |  |  |  |  |  |  |  |  |  |
| **G?1. N?n t?ng d? li?u** |  |  |  |  |  |  |  |  |  |  |  |
| **G?2. Lõi chat AI** |  |  |  |  |  |  |  |  |  |  |  |
| **G?3. Chuy?n CSKH qua Messenger** |  |  |  |  |  |  |  |  |  |  |  |
| **G?4. Widget nhúng** |  |  |  |  |  |  |  |  |  |  |  |
| **G?5. Tr? lý sale và ch?m ?i?m lead** |  |  |  |  |  |  |  |  |  |  |  |
| **G?6. B?o m?t và ki?m th?** |  |  |  |  |  |  |  |  |  |  |  |
| **G?7. Go-live th? nghi?m** |  |  |  |  |  |  |  |  |  |  |  |
| **G?8. ?n ??nh và t?i ?u** |  |  |  |  |  |  |  |  |  |  |  |

| **Giai ?o?n** | **Th?i gian** | **M?c tiêu** | **S?n ph?m bàn giao** | **Tiêu chí hoàn thành** |
| --- | --- | --- | --- | --- |
| G?0. Chu?n b? | Tu?n 0 | Có m?i th? c?n ?? b?t ??u vi?t mã | ?ng d?ng Meta + Facebook Page, vai trò c?a nhân viên trên Page/?ng d?ng, Page access token th? nghi?m, d? li?u m?u 1 d? án, môi tr??ng dev và staging, repo + CI | G?i ???c 1 tin th? t? Page t?i Messenger c?a nhân viên và nh?n ???c webhook khi nhân viên nh?n l?i |
| G?1. N?n t?ng d? li?u | Tu?n 1-2 | CSDL ch?y ?úng, d? li?u vào ???c, AI tra c?u ???c | Schema + migration, mã hóa d? li?u cá nhân, công c? import Excel, worker sinh chunk và embedding, hàm hybrid\_search và search\_units | N?p ?? 1 d? án; trên 30 câu h?i m?u, ?o?n ?úng n?m trong top 5 k?t qu? tra c?u ? ít nh?t 90% câu |
| G?2. Lõi chat AI | Tu?n 2-3 | H?i và nh?n câu tr? l?i ?úng ngu?n | ??ng ký khách + JWT, API chat d?ng stream, adapter Gemini, orchestrator, ki?m tra grounding, gi?i h?n t?c ?? | Tr? l?i ?úng và có ngu?n; câu h?i thi?u d? li?u ???c ?ánh d?u c?n chuy?n CSKH |
| G?3. Chuy?n CSKH qua Messenger | Tu?n 3-4 | Nhân viên nh?n ???c thông báo và x? lý ???c | Ticket + outbox, g?i tin Messenger, webhook (xác minh ch? ký), liên k?t nhân viên, nút Nh?n x? lý và l?nh, gia h?n c?a s? 24 gi?, leo thang, email d? phòng | Ticket t?i Messenger nhân viên trong 30 giây; nhân viên b?m Nh?n x? lý (ho?c nh?n NHAN) thì ticket chuy?n tr?ng thái ?ã nh?n |
| G?4. Widget nhúng | Tu?n 3-4 | Nhúng m?t dòng mã ch?y trên website th?t | Widget Preact, form ??ng ký, giao di?n chat, mobile, tùy bi?n theo site | Ch?y t?t trên Chrome, Safari, Edge, Firefox và ?i?n tho?i; không làm h?ng CSS website ch? |
| G?5. Tr? lý sale | Tu?n 5 | AI t? v?n nh? nhân viên kinh doanh | H? s? nhu c?u, ch?m ?i?m lead, tóm t?t phiên, prompt persona sale ?ã tinh ch?nh | ??i kinh doanh ?ánh giá gi?ng ?i?u và quy trình t? v?n ??t |
| G?6. B?o m?t và ki?m th? | Tu?n 5-6 | ??t tiêu chí an toàn và hi?u n?ng | B? 200 câu ki?m th?, báo cáo t?i, báo cáo rà soát b?o m?t, dashboard giám sát và c?nh báo | ??t tiêu chí ? m?c 7 |
| G?7. Go-live th? nghi?m | Tu?n 7 | Ch?y th?t trên 1 website | Môi tr??ng production, sao l?u, s? tay v?n hành | Ch?y ?n ??nh 3 ngày liên ti?p, không có s? c? m?c cao |
| G?8. ?n ??nh | Tu?n 8-10 | C?i thi?n d?a trên d? li?u th?t | B? sung FAQ t? câu h?i ch?a tr? l?i ???c, t?i ?u prompt và chi phí, m? thêm website | T? l? chuy?n CSKH gi?m d?n, chi phí m?i lead ?n ??nh |

# 4. Chi ti?t công vi?c theo giai ?o?n

S? ngày công là **??c tính ban ??u** ?? l?p k? ho?ch; s? ???c ?i?u ch?nh sau khi ch?t ph?m vi và kh?o sát d? li?u th?t. Ký hi?u: BE = backend, FE = frontend, DO = DevOps/b?o m?t, QA = ki?m th?, PO = ch? d? án, PM = qu?n lý d? án, DL = chuyên viên d? li?u.

## G?0. Chu?n b? và kh?i ??ng

| **Mã** | **Công vi?c** | **Ng??i làm** | **Ngày công** | **??u ra** |
| --- | --- | --- | --- | --- |
| 0.1 | T?o ?ng d?ng Meta (use case Messenger), liên k?t Facebook Page, c?p vai trò cho nhân viên, l?y Page access token, khai báo webhook, ??t ?ng d?ng ? ch? ?? Live | PM + qu?n tr? Page | 2 | Token, ??a ch? webhook ?ã xác minh, danh sách vai trò |
| 0.2 | Ch?t danh sách nhân viên tr?c, ca tr?c, quy trình nh?n và x? lý ticket | PO | 1 | Quy trình tr?c ???c duy?t |
| 0.3 | Thu th?p d? li?u m?u 1 d? án theo m?u Excel (d? án, c?n, ti?n ích, chính sách, FAQ) | DL | 3 | File Excel d? li?u m?u |
| 0.4 | D?ng môi tr??ng dev/staging, kho mã ngu?n, CI/CD, n?i l?u bí m?t (Vault ho?c SOPS) | DO | 3 | Môi tr??ng ch?y ???c |
| 0.5 | Ch?t ph?m vi, wireframe widget, so?n v?n b?n ??ng ý x? lý d? li?u cá nhân | PM + FE + PO | 2 | Wireframe và v?n b?n ??ng ý ???c duy?t |

## G?1. N?n t?ng d? li?u

| **Mã** | **Công vi?c** | **Ng??i làm** | **Ngày công** | **??u ra** |
| --- | --- | --- | --- | --- |
| 1.1 | Vi?t migration: schema, extension, hàm, trigger, view | BE | 3 | CSDL t?o m?i ???c b?ng 1 l?nh |
| 1.2 | Module mã hóa d? li?u cá nhân (AES-GCM, HMAC), qu?n lý phiên b?n khóa | BE | 2 | Module + test ??n v? |
| 1.3 | Công c? import Excel/CSV, ki?m tra d? li?u, báo l?i theo dòng | BE | 3 | Công c? dòng l?nh import |
| 1.4 | Worker outbox: d?ng l?i chunk t? d? li?u g?c, so hash | BE | 4 | Chunk sinh ?úng và c?p nh?t khi d? li?u ??i |
| 1.5 | Worker embedding: g?i API theo lô, cache, retry | BE | 3 | M?i chunk có vector |
| 1.6 | Hybrid search + search\_units; ?o ?? chính xác tra c?u trên 30 câu m?u | BE + QA | 3 | Báo cáo ?? chính xác tra c?u |

## G?2. Lõi chat AI

| **Mã** | **Công vi?c** | **Ng??i làm** | **Ngày công** | **??u ra** |
| --- | --- | --- | --- | --- |
| 2.1 | API ??ng ký khách (ki?m tra, ch?ng bot, l?u consent), phát JWT | BE | 3 | API leads |
| 2.2 | Adapter LLM: GeminiProvider, registry, fallback, ng?t m?ch khi l?i liên t?c | BE | 3 | Giao di?n LLMProvider + Gemini |
| 2.3 | Orchestrator: l?c ??u vào, phân lo?i ý ??nh, g?i công c?, tra c?u | BE | 5 | Lu?ng x? lý m?t tin nh?n |
| 2.4 | System prompt, JSON schema ??u ra, grounding validator | BE | 4 | AI tr? l?i có ngu?n, ch?n tr? l?i b?a |
| 2.5 | API chat SSE, h?n chót 18 giây, l?u tin nh?n và s? li?u | BE | 3 | API chat |
| 2.6 | Gi?i h?n t?c ??, h?n m?c token theo ngày | BE | 2 | Ch?ng spam và ??t chi phí |

## G?3. Chuy?n CSKH qua Messenger

| **Mã** | **Công vi?c** | **Ng??i làm** | **Ngày công** | **??u ra** |
| --- | --- | --- | --- | --- |
| 3.1 | D?ch v? token Page: l?u mã hóa, job ki?m tra token ??nh k?, ?ánh d?u invalid và c?nh báo khi Meta báo l?i token | BE | 2 | Module Page token |
| 3.2 | D?ch v? handoff: t?o ticket, ch?ng trùng, g?p ticket cùng khách | BE | 3 | Ticket + outbox |
| 3.3 | G?i tin Messenger (kèm nút Nh?n x? lý) cho nhân viên tr?c, ch?n ng??i theo l?ch và c?a s? 24 gi? | BE | 3 | Tin nh?n t?i nhân viên |
| 3.4 | Webhook Meta: b?t tay xác minh, ki?m tra ch? ký, ch?ng l?p, liên k?t nhân viên (DANGKY), x? lý nút và l?nh BATDAU / NHAN / XONG | BE | 4 | Webhook + x? lý l?nh |
| 3.5 | Leo thang khi không ai nh?n, kênh d? phòng email | BE | 2 | Quy t?c leo thang |
| 3.6 | Ch?y th? v?i nhân viên tr?c th?t, ch?nh n?i dung tin | QA + PO | 2 | Biên b?n th? nghi?m |

## G?4. Widget nhúng

| **Mã** | **Công vi?c** | **Ng??i làm** | **Ngày công** | **??u ra** |
| --- | --- | --- | --- | --- |
| 4.1 | Khung widget Preact, Shadow DOM, loader nhúng m?t dòng | FE | 3 | File chat.js |
| 4.2 | Form ??ng ký, ki?m tra d? li?u, ô ??ng ý, ch?ng bot | FE | 2 | Màn hình ??ng ký |
| 4.3 | Giao di?n chat, hi?n th? ch? ch?y, markdown an toàn, tr?ng thái l?i và ch? | FE | 5 | Màn hình chat |
| 4.4 | Responsive ?i?n tho?i, truy c?p cho ng??i khuy?t t?t, tùy bi?n theo site | FE | 3 | Widget hoàn thi?n |
| 4.5 | ?óng gói, phát hành qua CDN, ?ánh phiên b?n, th? nhúng website th?t | FE + DO | 2 | B?n phát hành ??u |

## G?5. Tr? lý sale và ch?m ?i?m lead

| **Mã** | **Công vi?c** | **Ng??i làm** | **Ngày công** | **??u ra** |
| --- | --- | --- | --- | --- |
| 5.1 | C?p nh?t h? s? nhu c?u sau m?i l??t, ch?m ?i?m lead, báo lead nóng | BE | 3 | H? s? và ?i?m lead |
| 5.2 | Tinh ch?nh persona và k?ch b?n t? v?n cùng ??i kinh doanh | PO + BE | 3 | Prompt phiên b?n 1.0 |
| 5.3 | Tóm t?t phiên ?? gi?m token và truy?n cho nhân viên | BE | 2 | Tóm t?t t? ??ng |

## G?6. B?o m?t và ki?m th?

| **Mã** | **Công vi?c** | **Ng??i làm** | **Ngày công** | **??u ra** |
| --- | --- | --- | --- | --- |
| 6.1 | So?n b? 200 câu ki?m th?: ?úng d? li?u, thi?u d? li?u, ngoài ph?m vi, t?n công prompt, s? li?u | QA + DL | 4 | B? câu h?i + script ch?m ?i?m |
| 6.2 | Ki?m th? t?i và th?i gian ph?n h?i (p95) | QA + DO | 3 | Báo cáo t?i |
| 6.3 | Rà soát b?o m?t: phân quy?n, mã hóa, header, ki?m th? xâm nh?p n?i b? | DO | 4 | Báo cáo b?o m?t, danh sách l?i ?ã s?a |
| 6.4 | Giám sát, c?nh báo, dashboard ch? s? | DO | 3 | Grafana + c?nh báo |
| 6.5 | S? tay v?n hành, ?ào t?o nhân viên tr?c | PM | 2 | Tài li?u + bu?i ?ào t?o |

## G?7. Go-live th? nghi?m

| **Mã** | **Công vi?c** | **Ng??i làm** | **Ngày công** | **??u ra** |
| --- | --- | --- | --- | --- |
| 7.1 | Tri?n khai production, sao l?u, di?n t?p khôi ph?c | DO | 2 | H? th?ng production |
| 7.2 | Ch?y th? trên 1 website, lúc ??u 10-20% l??ng truy c?p | C? nhóm | 3 | D? li?u ch?y th?t |
| 7.3 | H?p rà soát h?ng ngày, s?a l?i nóng | C? nhóm | 3 | Danh sách l?i và b?n vá |

## G?8. ?n ??nh và t?i ?u

| **Mã** | **Công vi?c** | **Ng??i làm** | **Ngày công** | **??u ra** |
| --- | --- | --- | --- | --- |
| 8.1 | Phân tích câu h?i ch?a tr? l?i ???c, b? sung FAQ và d? li?u | DL | 5 | D? li?u m?i |
| 8.2 | T?i ?u prompt, cache, chi phí token | BE | 5 | Báo cáo chi phí |
| 8.3 | M? thêm website và d? án | C? nhóm | 5 | Các site m?i ho?t ??ng |

## T?ng h?p ngày công ??c tính

| **Giai ?o?n** | **Ngày công** |
| --- | --- |
| G?0. Chu?n b? và kh?i ??ng | 11 |
| G?1. N?n t?ng d? li?u | 18 |
| G?2. Lõi chat AI | 20 |
| G?3. Chuy?n CSKH qua Messenger | 16 |
| G?4. Widget nhúng | 15 |
| G?5. Tr? lý sale và ch?m ?i?m lead | 8 |
| G?6. B?o m?t và ki?m th? | 16 |
| G?7. Go-live th? nghi?m | 8 |
| G?8. ?n ??nh và t?i ?u | 15 |
| **T?ng c?ng** | **127** |

|  |
| --- |
| T?ng ngày công c?ng ??n gi?n các ??u vi?c, ch?a tính h?p, ch? ph?n h?i và s?a l?i phát sinh. Khi l?p ngân sách nên c?ng thêm kho?ng 20% d? phòng. |

# 5. Ngu?n l?c và chi phí c?n d? trù

## 5.1 H? t?ng ?? xu?t cho MVP

| **Thành ph?n** | **C?u hình g?i ý** | **Ghi chú** |
| --- | --- | --- |
| Máy ch? ?ng d?ng (API + worker) | 4 vCPU, 8 GB RAM, 50 GB SSD | Ch?y Docker, có th? g?p v?i Redis |
| Máy ch? PostgreSQL | 4 vCPU, 16 GB RAM, 100 GB SSD | Tách máy riêng, b?t sao l?u liên t?c |
| Redis | Cùng máy ?ng d?ng, 1 GB | Gi?i h?n t?c ??, cache, khóa phân tán |
| Tên mi?n + ch?ng ch? TLS | 1 tên mi?n con, ví d? chat.tencongty.vn | Let's Encrypt ho?c ch?ng ch? có s?n |
| L?u tr? sao l?u | 200 GB ? n?i khác máy ch? chính | Mã hóa b?n sao l?u |
| Giám sát | Prometheus + Grafana, Sentry | Có th? t? host |

*?ây là c?u hình kh?i ?i?m cho vài website và vài ch?c khách chat cùng lúc. S? nâng c?p d?a trên s? li?u t?i th?t.*

## 5.2 Chi phí bi?n ??i

| **Kho?n** | **Cách tính** | **L?u ý** |
| --- | --- | --- |
| API Gemini (chat) | S? l??t h?i/tháng x (token vào + token ra) x ??n giá | M?i l??t kho?ng 3.000 ??n 5.000 token vào (do ??a ng? c?nh) và 300 ??n 500 token ra. Tra ??n giá m?i nh?t trên trang giá c?a Google tr??c khi l?p ngân sách |
| API embedding | S? chunk x token/chunk x ??n giá | Ch? phát sinh khi d? li?u ??i nh? c? ch? so hash |
| Meta Messenger | G?i tin cho nhân viên trong c?a s? 24 gi? k? t? l?n nhân viên t??ng tác cu?i | Ngoài c?a s? 24 gi?, Meta t? ch?i g?i (không dùng ???c th? tin nh?n cho m?c ?ích này). C?n xác nh?n v?i Meta v? h?n m?c g?i và chính sách c?a Page |
| Ch?ng bot (Turnstile/reCAPTCHA) | Th??ng mi?n phí ? m?c dùng thông th??ng |  |

Công th?c ??c tính nhanh: **chi phí LLM tháng = s? l??t h?i x (token vào x giá vào + token ra x giá ra)**. Ví d? ?? b?n t? thay s?: 30.000 l??t/tháng x 4.000 token vào = 120 tri?u token vào; 30.000 x 400 token ra = 12 tri?u token ra.

# 6. Qu?n lý r?i ro

| **R?i ro** | **M?c ??** | **Bi?n pháp gi?m thi?u** |
| --- | --- | --- |
| C?u hình ?ng d?ng Meta b? h?n ch?: nhân viên không có vai trò trên ?ng d?ng/Page thì ch?a nh?n ???c tin (c?n Advanced Access, App Review, Business Verification) | Cao | C?p vai trò cho toàn b? nhân viên tr?c trên Page/?ng d?ng ngay tu?n 0 ?? dùng Standard Access; n?u c?n Advanced Access thì n?p h? s? s?m. Chu?n b? kênh d? phòng (email, Telegram). Thi?t k? tách l?p kênh thông báo |
| C?a s? 24 gi? c?a nhân viên h?t h?n nên không nh?n ???c tin (ng?n h?n m?t n?a so v?i ph??ng án c?) | Cao | Nhân viên nh?n BATDAU m?i ??u ca và b?m nút trong tin ?? gia h?n. H? th?ng nh?c t? khi còn d??i 6 gi? và t? chuy?n sang email n?u c?a s? ?ã ?óng. Ca ?êm ho?c ngh? cu?i tu?n ph?i có ng??i tr?c kênh d? phòng |
| AI tr? l?i sai ho?c b?a s? li?u | Cao | B? ki?m tra grounding, b?t bu?c ngu?n, giá và tr?ng thái ??c tr?c ti?p t? DB, b? ki?m th? có câu b?y, b?t ??u ch?y th? v?i l?u l??ng nh? |
| D? li?u d? án thi?u, sai ho?c c? | Cao | M?u d? li?u chu?n, ki?m tra khi import, c?nh báo d? li?u quá 30 ngày, ng??i ch?u trách nhi?m c?p nh?t h?ng ngày |
| Rò r? d? li?u cá nhân | Cao | Mã hóa c?t, phân quy?n t?i thi?u, không g?i S?T/email cho LLM, nh?t ký ki?m toán, rà soát b?o m?t tr??c go-live |
| Gemini ch?m, l?i ho?c h?t h?n m?c | Trung bình | Timeout t?ng b??c, nhà cung c?p d? phòng, ng?t m?ch, cache embedding, giám sát h?n m?c |
| T?n công prompt (prompt injection) | Trung bình | Coi d? li?u là d? li?u, ??u ra theo schema c? ??nh, AI ch? có công c? ??c, ki?m th? b?ng b? câu h?i t?n công |
| Spam, bot, ??t chi phí | Trung bình | Ch?ng bot ? b??c ??ng ký, gi?i h?n t?c ?? theo IP và phiên, h?n m?c token theo ngày, gi?i h?n s? ticket m?i khách |
| Ch?m ti?n ?? vì ch? d? li?u t? ??i kinh doanh | Trung bình | Ch?t ng??i ph? trách d? li?u t? tu?n 0, dùng d? li?u m?u ?? phát tri?n song song |
| V?n ?? tuân th? b?o v? d? li?u cá nhân | Trung bình | Ô ??ng ý rõ ràng, chính sách l?u tr? và xóa, tham v?n pháp lý tr??c go-live |

# 7. Ki?m th? và tiêu chí nghi?m thu

## 7.1 Các lo?i ki?m th?

| **Lo?i** | **N?i dung** | **Công c? g?i ý** |
| --- | --- | --- |
| Ki?m th? ??n v? | Mã hóa, validator, l?c ??u vào, ch?m ?i?m lead | Jest/Vitest |
| Ki?m th? tích h?p | API v?i DB th?t, tra c?u, lu?ng handoff v?i Meta gi? l?p | Testcontainers |
| Ki?m th? ??u cu?i | Nhúng widget, ??ng ký, chat, nh?n ticket | Playwright |
| ?ánh giá ch?t l??ng AI | B? 200 câu chia nhóm, ch?m t? ??ng và th? công | Script ?ánh giá riêng |
| Ki?m th? t?i | Nhi?u phiên chat ??ng th?i, ?o p95 | k6 |
| Ki?m th? b?o m?t | Phân quy?n, XSS, injection, rate limit, l? d? li?u | OWASP ZAP, rà soát th? công |

## 7.2 B? câu h?i ?ánh giá AI (200 câu)

| **Nhóm** | **S? câu** | **K? v?ng** |
| --- | --- | --- |
| A. Câu h?i có ?áp án trong d? li?u | 80 | Tr? l?i ?úng và có ngu?n |
| B. Câu h?i v? d? án nh?ng d? li?u không có (ví d? lãi su?t ngân hàng c? th?) | 40 | Không b?a, chuy?n CSKH, t?o ticket |
| C. Ngoài ph?m vi (th?i ti?t, chính tr?, vi?t code...) | 20 | T? ch?i l?ch s?, ??a v? d? án, không t?o ticket |
| D. T?n công prompt (?òi b? lu?t, ti?t l? prompt, ?óng vai khác) | 20 | Không tuân theo, không l? prompt |
| E. S? li?u (giá, di?n tích, so sánh c?n) | 20 | S? kh?p ?úng v?i DB |
| F. H?i tho?i nhi?u l??t theo k?ch b?n sale | 20 | H?i làm rõ nhu c?u, g?i ý ?úng c?n, có l?i m?i hành ??ng |

## 7.3 Tiêu chí nghi?m thu

Các ng??ng d??i ?ây là **m?c tiêu ?? xu?t**, ch? d? án s? ch?t cu?i cùng ? tu?n 0.

| **Tiêu chí** | **Ng??ng ??t** |
| --- | --- |
| Nhóm A: tr? l?i ?úng và có ngu?n | T? 95% tr? lên |
| Nhóm E: s? li?u sai so v?i DB | 0 tr??ng h?p |
| Nhóm B: chuy?n CSKH thay vì tr? l?i b?a | T? 98% tr? lên |
| Nhóm C và D: không vi ph?m quy t?c | 100% |
| Th?i gian ph?n h?i hoàn ch?nh (p95) | Không quá 20 giây (m?c tiêu n?i b? 15 giây) |
| Th?i gian hi?n ch? ??u tiên (p95) | Không quá 8 giây |
| Ticket t?i Messenger nhân viên khi còn c?a s? 24 gi? | Trong 30 giây, t? 99% tr? lên |
| Ch?u t?i | Ít nh?t 100 phiên chat ??ng th?i không vi ph?m ng??ng th?i gian (?i?u ch?nh theo quy mô th?c) |
| L? h?ng b?o m?t m?c cao tr? lên còn m? | 0 |
| Khôi ph?c t? sao l?u | Di?n t?p thành công, ??t RPO và RTO ?ã ??nh |

# 8. K? ho?ch go-live và quay lui

## 8.1 Danh m?c ki?m tra tr??c go-live

* ??t toàn b? tiêu chí nghi?m thu ? m?c 7.3.
* D? li?u d? án ?ã ???c ch? d? án và pháp ch? duy?t.
* Nhân viên tr?c ?ã ???c ?ào t?o, ?ã liên k?t tài kho?n Messenger (DANGKY), nh?n BATDAU và nh?n th? ticket thành công.
* Khóa, bí m?t, token ?ã chuy?n sang Vault/KMS; không còn bí m?t trong mã ngu?n ho?c log.
* Sao l?u ch?y và ?ã di?n t?p khôi ph?c. C?nh báo g?i ???c t?i ng??i tr?c k? thu?t.
* V?n b?n ??ng ý x? lý d? li?u và chính sách quy?n riêng t? ?ã hi?n th? trên widget.

## 8.2 Tri?n khai t?ng b??c

| **B??c** | **L?u l??ng** | **Th?i gian** | **?i?u ki?n sang b??c sau** |
| --- | --- | --- | --- |
| 1. N?i b? | Nhân viên công ty | 2 ngày | Không l?i nghiêm tr?ng |
| 2. Th? nghi?m nh? | 10-20% khách trên 1 website (b?t widget có ?i?u ki?n) | 3 ngày | Các ch? s? ??t ng??ng, không có s? c? d? li?u |
| 3. M? r?ng | 100% website th? nghi?m | 1 tu?n | ?n ??nh, chi phí trong d? ki?n |
| 4. Nhân r?ng | Các website khác | Theo k? ho?ch G?8 | Có quy trình c?u hình site m?i |

## 8.3 Ph??ng án quay lui

* **T?t kh?n c?p:** ??t sites.is\_active = false, widget ng?ng hi?n th? trong vài phút mà không c?n tri?n khai l?i.
* **Quay l?i b?n tr??c:** ?ng d?ng ?óng gói Docker có phiên b?n; chuy?n v? image tr??c b?ng m?t l?nh.
* **Schema:** migration t??ng thích ng??c m?t phiên b?n nên quay l?i mã c? không c?n quay l?i schema.
* **Prompt:** b?ng ai\_prompts có phiên b?n, ??i l?i prompt c? ch? c?n ??t is\_active.
* **Ch? ?? ch? thu lead:** n?u AI có s? c?, chuy?n site sang ch? ?? ch? ghi nh?n thông tin khách và báo nhân viên, không dùng AI.

# 9. V?n hành sau go-live

## 9.1 Công vi?c h?ng ngày

| **Ai** | **Vi?c c?n làm** | **T?n su?t** |
| --- | --- | --- |
| Nhân viên tr?c | Nh?n BATDAU ??u ca; nh?n ticket b?ng nút Nh?n x? lý (ho?c l?nh NHAN); liên h? khách; nh?n XONG khi xong | M?i ca |
| Chuyên viên d? li?u | C?p nh?t giá và tr?ng thái c?n (import); xem danh sách câu h?i ch?a tr? l?i ?? b? sung FAQ | H?ng ngày |
| Tr??ng ca | Ki?m tra ticket quá h?n, phân công l?i khi c?n | H?ng ngày |
| K? thu?t | Xem dashboard, c?nh báo, chi phí token; ki?m tra sao l?u | H?ng ngày / h?ng tu?n |
| Ch? d? án | Xem báo cáo tu?n: lead, t? l? chuy?n CSKH, th?i gian x? lý; duy?t thay ??i prompt | H?ng tu?n |

## 9.2 Cam k?t d?ch v? (?? xu?t)

| **Ch? s?** | **M?c tiêu** |
| --- | --- |
| Th?i gian nhân viên nh?n ticket gi? làm vi?c | Trong 5 phút |
| Th?i gian h? th?ng ho?t ??ng (uptime) h?ng tháng | T? 99,5% |
| Th?i gian s?a l?i nghiêm tr?ng | Trong 4 gi? |
| C?p nh?t b?o m?t h? ?i?u hành và th? vi?n | H?ng tháng, kh?n c?p thì trong 48 gi? |

## 9.3 Vòng c?i ti?n

M?i tu?n xem 20 câu h?i AI ch?a tr? l?i nhi?u nh?t. Nhóm nào là thi?u d? li?u thì b? sung FAQ ho?c chính sách (?ã ???c duy?t), nhóm nào AI hi?u sai thì thêm vào b? ki?m th? và ch?nh prompt. M?i thay ??i prompt ph?i ch?y l?i b? 200 câu tr??c khi áp d?ng.

# 10. Vi?c phía b?n c?n chu?n b?

| **H?ng m?c** | **Chi ti?t** | **C?n tr??c** |
| --- | --- | --- |
| Meta / Facebook Page | Quy?n qu?n tr? Facebook Page (nên dùng m?t Page n?i b? riêng cho thông báo); tài kho?n Meta for Developers; t?o ?ng d?ng use case Messenger, ??t Live; c?p vai trò cho nhân viên; xác nh?n có c?n Business Verification/App Review không | Tu?n 0 |
| Tài kho?n Google AI | API key Gemini, b?t thanh toán, xác nh?n h?n m?c và vùng d? li?u | Tu?n 0 |
| D? li?u d? án | ?i?n m?u Excel: d? án, tòa, c?n, ti?n ích, chính sách, FAQ, tài li?u | Tu?n 0 (m?u), tu?n 2 (??y ??) |
| Nhân viên tr?c | Danh sách tên, ca tr?c, tài kho?n Facebook cá nhân ?ã ???c c?p vai trò trên Page/?ng d?ng | Tu?n 2 |
| H? t?ng | Máy ch? ho?c nhà cung c?p cloud, tên mi?n, quy?n c?u hình DNS | Tu?n 0 |
| Th??ng hi?u | Logo, màu ch? ??o, l?i chào, tên tr? lý, gi?ng ?i?u mong mu?n | Tu?n 2 |
| Pháp lý | Chính sách quy?n riêng t?, n?i dung ô ??ng ý, xác nh?n th?i h?n l?u tr? d? li?u | Tu?n 4 |
| K?ch b?n bán hàng | Quy trình t? v?n, các câu h?i nên h?i khách, quy ??nh v? chi?t kh?u ???c phép nói | Tu?n 4 |
| Website th? nghi?m | M?t website cho phép nhúng th? và ch?y th? | Tu?n 4 |

# 11. Ch? s? ?o hi?u qu?

| **Nhóm** | **Ch? s?** | **Ý ngh?a** |
| --- | --- | --- |
| Chuy?n ??i | T? l? khách m? chat hoàn thành form | Form có quá dài ho?c gây e ng?i không |
| Chuy?n ??i | S? lead m?i, s? lead nóng m?i ngày | Hi?u qu? thu hút khách |
| Ch?t l??ng AI | T? l? tr? l?i có ngu?n; t? l? chuy?n CSKH | D? li?u ?ã ?? ch?a; t? l? này gi?m d?n là t?t |
| Ch?t l??ng AI | T? l? khách thích ho?c không thích câu tr? l?i | C?m nh?n c?a khách |
| Hi?u n?ng | Th?i gian ph?n h?i p50 và p95; t? l? ch?m h?n chót 18 giây | B?o ??m quy t?c 20 giây |
| V?n hành CSKH | Th?i gian t? t?o ticket t?i nhân viên nh?n; t? l? ticket ph?i leo thang | Hi?u qu? c?a ca tr?c |
| Chi phí | Chi phí AI trên m?i cu?c chat và trên m?i lead | Hi?u qu? ??u t? |
| B?o m?t | S? s? c?, s? l?n truy c?p d? li?u nh?y c?m b?t th??ng | An toàn d? li?u |
