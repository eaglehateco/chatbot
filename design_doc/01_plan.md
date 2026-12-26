**TÀI LIỆU DỰ ÁN**

**Kế hoạch triển khai**

Chatbox AI tư vấn bất động sản nhúng website, kết nối Facebook Messenger

| **Thông tin** | **Nội dung** |
| --- | --- |
| **Tài liệu** | Kế hoạch triển khai dự án |
| **Phiên bản** | 1.0 |
| **Ngày lập** | 21/12/2026 |
| **Thời gian dự kiến** | 7 tuần phát triển và chạy thử, thêm 3 tuần ổn định |
| **Tài liệu đi kèm** | Thiết kế hệ thống, Thiết kế cơ sở dữ liệu, schema.sql, Prompt giao việc cho AI lập trình |
| **Trạng thái** | Bản đề xuất, chờ chốt phạm vi và nguồn lực |

**Mục lục**

1. Tổng quan dự án

2. Tổ chức dự án

3. Lộ trình tổng thể

4. Chi tiết công việc theo giai đoạn

5. Nguồn lực và chi phí cần dự trù

6. Quản lý rủi ro

7. Kiểm thử và tiêu chí nghiệm thu

8. Kế hoạch go-live và quay lui

9. Vận hành sau go-live

10. Việc phía bạn cần chuẩn bị

11. Chỉ số đo hiệu quả

# 1. Tổng quan dự án

## 1.1 Mục tiêu

* Xây chatbox nhúng vào nhiều website bằng một dòng mã, khách phải nhập tên và số điện thoại hoặc email trước khi chat.
* Trợ lý AI (mặc định Gemini, có thể thay bằng nhà cung cấp khác) tư vấn như một nhân viên kinh doanh bất động sản chuyên nghiệp, **chỉ dựa trên dữ liệu dự án trong PostgreSQL tự host**.
* Khi AI không có thông tin để trả lời, hệ thống tự động báo cho nhân viên trực qua **Facebook Messenger** (Facebook Page của công ty) để nhân viên chủ động liên hệ khách.
* Bảo mật cao: dữ liệu cá nhân được mã hóa, có kiểm soát truy cập và nhật ký kiểm toán.

## 1.2 Ba quy tắc bất biến

| **Quy tắc** | **Cách bảo đảm** |
| --- | --- |
| 1. Chỉ dùng dữ liệu dự án để trả lời | Tra cứu từ DB, prompt chặn kiến thức ngoài, bắt buộc trích nguồn, có bộ kiểm tra sau khi AI trả lời (grounding validator) |
| 2. Không có dữ liệu thì chuyển CSKH qua Facebook Messenger | Tạo ticket, gửi Messenger cho nhân viên trực, có retry, leo thang và kênh dự phòng |
| 3. Trả lời không quá 20 giây | Giới hạn thời gian từng bước, tổng hạn chót 18 giây, quá hạn thì trả câu dự phòng và chuyển CSKH |

## 1.3 Phạm vi

| **Hạng mục** | **Bản đầu (MVP, 7 tuần)** | **Giai đoạn 2** |
| --- | --- | --- |
| Widget nhúng | Form đăng ký, chat có hiệu ứng gõ chữ, giao diện mobile, tùy biến màu và logo theo site | Đa ngôn ngữ, gửi ảnh, gợi ý nhanh bằng nút |
| Trợ lý AI | Gemini, kiến trúc adapter sẵn sàng thêm nhà cung cấp khác, tra cứu vector + từ khóa, tra cứu căn bằng hàm | Chạy thật thêm 1 nhà cung cấp khác, A/B thử prompt |
| Dữ liệu | PostgreSQL, nhập dữ liệu từ Excel bằng công cụ dòng lệnh | Trang quản trị web, đồng bộ từ hệ thống quản lý sản phẩm |
| Chuyển CSKH | Messenger cho nhân viên trực, nhận xử lý bằng nút bấm hoặc lệnh, leo thang, email dự phòng | Bảng điều khiển ticket, tích hợp CRM |
| Hồ sơ khách | Ghi nhận nhu cầu, chấm điểm lead, báo lead nóng | Tự động gợi ý chăm sóc sau chat |
| Bảo mật và vận hành | Mã hóa dữ liệu cá nhân, giám sát, cảnh báo, sao lưu | Kiểm thử xâm nhập bởi bên thứ ba |

## 1.4 Ngoài phạm vi

* Thanh toán hoặc đặt cọc trực tuyến.
* Chatbot trên Zalo/Facebook/Telegram dành cho khách (Facebook Page chỉ dùng nội bộ để báo nhân viên, không tự trả lời người lạ nhắn vào Page).
* Gọi điện bằng AI, nhận diện giọng nói.
* Tự động sinh hợp đồng hoặc báo giá có hiệu lực pháp lý.

# 2. Tổ chức dự án

## 2.1 Vai trò và trách nhiệm

| **Vai trò** | **Số người** | **Trách nhiệm chính** |
| --- | --- | --- |
| Chủ dự án (Product Owner) - phía bạn | 1 | Quyết định phạm vi, nghiệm thu, duyệt nội dung tư vấn và chính sách |
| Quản lý dự án / phân tích nghiệp vụ | 1 | Lập kế hoạch, theo dõi tiến độ, rủi ro, làm việc với Meta (Facebook) và đội kinh doanh |
| Lập trình backend | 2 | API, orchestrator AI, tích hợp Gemini, Meta Messenger, worker |
| Lập trình frontend | 1 | Widget nhúng, giao diện chat |
| DevOps / bảo mật (bán thời gian) | 1 | Hạ tầng, CI/CD, giám sát, rà soát bảo mật |
| Kiểm thử (QA) | 1 | Kịch bản kiểm thử, bộ câu hỏi đánh giá AI, kiểm thử tải |
| Chuyên viên dữ liệu dự án - phía bạn | 1 | Chuẩn bị và duyệt dữ liệu dự án, FAQ, chính sách |
| Nhân viên trực (Messenger) - phía bạn | 2 đến 3 | Thử nghiệm luồng nhận ticket, góp ý nội dung, vận hành sau go-live |

Đây là cơ cấu đề xuất cho tiến độ 7 tuần. Nếu có ít người hơn, thời gian kéo dài tương ứng (xem mục 5).

## 2.2 Cách làm việc

* Chia nhỏ theo tuần (sprint 1 tuần). Đầu tuần chốt việc, cuối tuần demo kết quả chạy được.
* Họp nhanh 15 phút mỗi ngày. Cuối mỗi giai đoạn có buổi nghiệm thu với chủ dự án.
* Mã nguồn quản lý trên Git, mỗi thay đổi phải qua review và pipeline kiểm thử tự động.
* Mọi quyết định thay đổi phạm vi ghi vào nhật ký thay đổi và được chủ dự án duyệt.

# 3. Lộ trình tổng thể

Tuần 0 là tuần chuẩn bị. Một số giai đoạn chạy song song để rút ngắn thời gian (đặc biệt widget và handoff Messenger).

| **Hạng mục** | **T0** | **T1** | **T2** | **T3** | **T4** | **T5** | **T6** | **T7** | **T8** | **T9** | **T10** |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **GĐ0. Chuẩn bị và khởi động** |  |  |  |  |  |  |  |  |  |  |  |
| **GĐ1. Nền tảng dữ liệu** |  |  |  |  |  |  |  |  |  |  |  |
| **GĐ2. Lõi chat AI** |  |  |  |  |  |  |  |  |  |  |  |
| **GĐ3. Chuyển CSKH qua Messenger** |  |  |  |  |  |  |  |  |  |  |  |
| **GĐ4. Widget nhúng** |  |  |  |  |  |  |  |  |  |  |  |
| **GĐ5. Trợ lý sale và chấm điểm lead** |  |  |  |  |  |  |  |  |  |  |  |
| **GĐ6. Bảo mật và kiểm thử** |  |  |  |  |  |  |  |  |  |  |  |
| **GĐ7. Go-live thử nghiệm** |  |  |  |  |  |  |  |  |  |  |  |
| **GĐ8. Ổn định và tối ưu** |  |  |  |  |  |  |  |  |  |  |  |

| **Giai đoạn** | **Thời gian** | **Mục tiêu** | **Sản phẩm bàn giao** | **Tiêu chí hoàn thành** |
| --- | --- | --- | --- | --- |
| GĐ0. Chuẩn bị | Tuần 0 | Có mọi thứ cần để bắt đầu viết mã | Ứng dụng Meta + Facebook Page, vai trò của nhân viên trên Page/ứng dụng, Page access token thử nghiệm, dữ liệu mẫu 1 dự án, môi trường dev và staging, repo + CI | Gửi được 1 tin thử từ Page tới Messenger của nhân viên và nhận được webhook khi nhân viên nhắn lại |
| GĐ1. Nền tảng dữ liệu | Tuần 1-2 | CSDL chạy đúng, dữ liệu vào được, AI tra cứu được | Schema + migration, mã hóa dữ liệu cá nhân, công cụ import Excel, worker sinh chunk và embedding, hàm hybrid\_search và search\_units | Nạp đủ 1 dự án; trên 30 câu hỏi mẫu, đoạn đúng nằm trong top 5 kết quả tra cứu ở ít nhất 90% câu |
| GĐ2. Lõi chat AI | Tuần 2-3 | Hỏi và nhận câu trả lời đúng nguồn | Đăng ký khách + JWT, API chat dạng stream, adapter Gemini, orchestrator, kiểm tra grounding, giới hạn tốc độ | Trả lời đúng và có nguồn; câu hỏi thiếu dữ liệu được đánh dấu cần chuyển CSKH |
| GĐ3. Chuyển CSKH qua Messenger | Tuần 3-4 | Nhân viên nhận được thông báo và xử lý được | Ticket + outbox, gửi tin Messenger, webhook (xác minh chữ ký), liên kết nhân viên, nút Nhận xử lý và lệnh, gia hạn cửa sổ 24 giờ, leo thang, email dự phòng | Ticket tới Messenger nhân viên trong 30 giây; nhân viên bấm Nhận xử lý (hoặc nhắn NHAN) thì ticket chuyển trạng thái đã nhận |
| GĐ4. Widget nhúng | Tuần 3-4 | Nhúng một dòng mã chạy trên website thật | Widget Preact, form đăng ký, giao diện chat, mobile, tùy biến theo site | Chạy tốt trên Chrome, Safari, Edge, Firefox và điện thoại; không làm hỏng CSS website chủ |
| GĐ5. Trợ lý sale | Tuần 5 | AI tư vấn như nhân viên kinh doanh | Hồ sơ nhu cầu, chấm điểm lead, tóm tắt phiên, prompt persona sale đã tinh chỉnh | Đội kinh doanh đánh giá giọng điệu và quy trình tư vấn đạt |
| GĐ6. Bảo mật và kiểm thử | Tuần 5-6 | Đạt tiêu chí an toàn và hiệu năng | Bộ 200 câu kiểm thử, báo cáo tải, báo cáo rà soát bảo mật, dashboard giám sát và cảnh báo | Đạt tiêu chí ở mục 7 |
| GĐ7. Go-live thử nghiệm | Tuần 7 | Chạy thật trên 1 website | Môi trường production, sao lưu, sổ tay vận hành | Chạy ổn định 3 ngày liên tiếp, không có sự cố mức cao |
| GĐ8. Ổn định | Tuần 8-10 | Cải thiện dựa trên dữ liệu thật | Bổ sung FAQ từ câu hỏi chưa trả lời được, tối ưu prompt và chi phí, mở thêm website | Tỷ lệ chuyển CSKH giảm dần, chi phí mỗi lead ổn định |

# 4. Chi tiết công việc theo giai đoạn

Số ngày công là **ước tính ban đầu** để lập kế hoạch; sẽ được điều chỉnh sau khi chốt phạm vi và khảo sát dữ liệu thật. Ký hiệu: BE = backend, FE = frontend, DO = DevOps/bảo mật, QA = kiểm thử, PO = chủ dự án, PM = quản lý dự án, DL = chuyên viên dữ liệu.

## GĐ0. Chuẩn bị và khởi động

| **Mã** | **Công việc** | **Người làm** | **Ngày công** | **Đầu ra** |
| --- | --- | --- | --- | --- |
| 0.1 | Tạo ứng dụng Meta (use case Messenger), liên kết Facebook Page, cấp vai trò cho nhân viên, lấy Page access token, khai báo webhook, đặt ứng dụng ở chế độ Live | PM + quản trị Page | 2 | Token, địa chỉ webhook đã xác minh, danh sách vai trò |
| 0.2 | Chốt danh sách nhân viên trực, ca trực, quy trình nhận và xử lý ticket | PO | 1 | Quy trình trực được duyệt |
| 0.3 | Thu thập dữ liệu mẫu 1 dự án theo mẫu Excel (dự án, căn, tiện ích, chính sách, FAQ) | DL | 3 | File Excel dữ liệu mẫu |
| 0.4 | Dựng môi trường dev/staging, kho mã nguồn, CI/CD, nơi lưu bí mật (Vault hoặc SOPS) | DO | 3 | Môi trường chạy được |
| 0.5 | Chốt phạm vi, wireframe widget, soạn văn bản đồng ý xử lý dữ liệu cá nhân | PM + FE + PO | 2 | Wireframe và văn bản đồng ý được duyệt |

## GĐ1. Nền tảng dữ liệu

| **Mã** | **Công việc** | **Người làm** | **Ngày công** | **Đầu ra** |
| --- | --- | --- | --- | --- |
| 1.1 | Viết migration: schema, extension, hàm, trigger, view | BE | 3 | CSDL tạo mới được bằng 1 lệnh |
| 1.2 | Module mã hóa dữ liệu cá nhân (AES-GCM, HMAC), quản lý phiên bản khóa | BE | 2 | Module + test đơn vị |
| 1.3 | Công cụ import Excel/CSV, kiểm tra dữ liệu, báo lỗi theo dòng | BE | 3 | Công cụ dòng lệnh import |
| 1.4 | Worker outbox: dựng lại chunk từ dữ liệu gốc, so hash | BE | 4 | Chunk sinh đúng và cập nhật khi dữ liệu đổi |
| 1.5 | Worker embedding: gọi API theo lô, cache, retry | BE | 3 | Mọi chunk có vector |
| 1.6 | Hybrid search + search\_units; đo độ chính xác tra cứu trên 30 câu mẫu | BE + QA | 3 | Báo cáo độ chính xác tra cứu |

## GĐ2. Lõi chat AI

| **Mã** | **Công việc** | **Người làm** | **Ngày công** | **Đầu ra** |
| --- | --- | --- | --- | --- |
| 2.1 | API đăng ký khách (kiểm tra, chống bot, lưu consent), phát JWT | BE | 3 | API leads |
| 2.2 | Adapter LLM: GeminiProvider, registry, fallback, ngắt mạch khi lỗi liên tục | BE | 3 | Giao diện LLMProvider + Gemini |
| 2.3 | Orchestrator: lọc đầu vào, phân loại ý định, gọi công cụ, tra cứu | BE | 5 | Luồng xử lý một tin nhắn |
| 2.4 | System prompt, JSON schema đầu ra, grounding validator | BE | 4 | AI trả lời có nguồn, chặn trả lời bịa |
| 2.5 | API chat SSE, hạn chót 18 giây, lưu tin nhắn và số liệu | BE | 3 | API chat |
| 2.6 | Giới hạn tốc độ, hạn mức token theo ngày | BE | 2 | Chống spam và đốt chi phí |

## GĐ3. Chuyển CSKH qua Messenger

| **Mã** | **Công việc** | **Người làm** | **Ngày công** | **Đầu ra** |
| --- | --- | --- | --- | --- |
| 3.1 | Dịch vụ token Page: lưu mã hóa, job kiểm tra token định kỳ, đánh dấu invalid và cảnh báo khi Meta báo lỗi token | BE | 2 | Module Page token |
| 3.2 | Dịch vụ handoff: tạo ticket, chống trùng, gộp ticket cùng khách | BE | 3 | Ticket + outbox |
| 3.3 | Gửi tin Messenger (kèm nút Nhận xử lý) cho nhân viên trực, chọn người theo lịch và cửa sổ 24 giờ | BE | 3 | Tin nhắn tới nhân viên |
| 3.4 | Webhook Meta: bắt tay xác minh, kiểm tra chữ ký, chống lặp, liên kết nhân viên (DANGKY), xử lý nút và lệnh BATDAU / NHAN / XONG | BE | 4 | Webhook + xử lý lệnh |
| 3.5 | Leo thang khi không ai nhận, kênh dự phòng email | BE | 2 | Quy tắc leo thang |
| 3.6 | Chạy thử với nhân viên trực thật, chỉnh nội dung tin | QA + PO | 2 | Biên bản thử nghiệm |

## GĐ4. Widget nhúng

| **Mã** | **Công việc** | **Người làm** | **Ngày công** | **Đầu ra** |
| --- | --- | --- | --- | --- |
| 4.1 | Khung widget Preact, Shadow DOM, loader nhúng một dòng | FE | 3 | File chat.js |
| 4.2 | Form đăng ký, kiểm tra dữ liệu, ô đồng ý, chống bot | FE | 2 | Màn hình đăng ký |
| 4.3 | Giao diện chat, hiển thị chữ chạy, markdown an toàn, trạng thái lỗi và chờ | FE | 5 | Màn hình chat |
| 4.4 | Responsive điện thoại, truy cập cho người khuyết tật, tùy biến theo site | FE | 3 | Widget hoàn thiện |
| 4.5 | Đóng gói, phát hành qua CDN, đánh phiên bản, thử nhúng website thật | FE + DO | 2 | Bản phát hành đầu |

## GĐ5. Trợ lý sale và chấm điểm lead

| **Mã** | **Công việc** | **Người làm** | **Ngày công** | **Đầu ra** |
| --- | --- | --- | --- | --- |
| 5.1 | Cập nhật hồ sơ nhu cầu sau mỗi lượt, chấm điểm lead, báo lead nóng | BE | 3 | Hồ sơ và điểm lead |
| 5.2 | Tinh chỉnh persona và kịch bản tư vấn cùng đội kinh doanh | PO + BE | 3 | Prompt phiên bản 1.0 |
| 5.3 | Tóm tắt phiên để giảm token và truyền cho nhân viên | BE | 2 | Tóm tắt tự động |

## GĐ6. Bảo mật và kiểm thử

| **Mã** | **Công việc** | **Người làm** | **Ngày công** | **Đầu ra** |
| --- | --- | --- | --- | --- |
| 6.1 | Soạn bộ 200 câu kiểm thử: đúng dữ liệu, thiếu dữ liệu, ngoài phạm vi, tấn công prompt, số liệu | QA + DL | 4 | Bộ câu hỏi + script chấm điểm |
| 6.2 | Kiểm thử tải và thời gian phản hồi (p95) | QA + DO | 3 | Báo cáo tải |
| 6.3 | Rà soát bảo mật: phân quyền, mã hóa, header, kiểm thử xâm nhập nội bộ | DO | 4 | Báo cáo bảo mật, danh sách lỗi đã sửa |
| 6.4 | Giám sát, cảnh báo, dashboard chỉ số | DO | 3 | Grafana + cảnh báo |
| 6.5 | Sổ tay vận hành, đào tạo nhân viên trực | PM | 2 | Tài liệu + buổi đào tạo |

## GĐ7. Go-live thử nghiệm

| **Mã** | **Công việc** | **Người làm** | **Ngày công** | **Đầu ra** |
| --- | --- | --- | --- | --- |
| 7.1 | Triển khai production, sao lưu, diễn tập khôi phục | DO | 2 | Hệ thống production |
| 7.2 | Chạy thử trên 1 website, lúc đầu 10-20% lượng truy cập | Cả nhóm | 3 | Dữ liệu chạy thật |
| 7.3 | Họp rà soát hằng ngày, sửa lỗi nóng | Cả nhóm | 3 | Danh sách lỗi và bản vá |

## GĐ8. Ổn định và tối ưu

| **Mã** | **Công việc** | **Người làm** | **Ngày công** | **Đầu ra** |
| --- | --- | --- | --- | --- |
| 8.1 | Phân tích câu hỏi chưa trả lời được, bổ sung FAQ và dữ liệu | DL | 5 | Dữ liệu mới |
| 8.2 | Tối ưu prompt, cache, chi phí token | BE | 5 | Báo cáo chi phí |
| 8.3 | Mở thêm website và dự án | Cả nhóm | 5 | Các site mới hoạt động |

## Tổng hợp ngày công ước tính

| **Giai đoạn** | **Ngày công** |
| --- | --- |
| GĐ0. Chuẩn bị và khởi động | 11 |
| GĐ1. Nền tảng dữ liệu | 18 |
| GĐ2. Lõi chat AI | 20 |
| GĐ3. Chuyển CSKH qua Messenger | 16 |
| GĐ4. Widget nhúng | 15 |
| GĐ5. Trợ lý sale và chấm điểm lead | 8 |
| GĐ6. Bảo mật và kiểm thử | 16 |
| GĐ7. Go-live thử nghiệm | 8 |
| GĐ8. Ổn định và tối ưu | 15 |
| **Tổng cộng** | **127** |

|  |
| --- |
| Tổng ngày công cộng đơn giản các đầu việc, chưa tính họp, chờ phản hồi và sửa lỗi phát sinh. Khi lập ngân sách nên cộng thêm khoảng 20% dự phòng. |

# 5. Nguồn lực và chi phí cần dự trù

## 5.1 Hạ tầng đề xuất cho MVP

| **Thành phần** | **Cấu hình gợi ý** | **Ghi chú** |
| --- | --- | --- |
| Máy chủ ứng dụng (API + worker) | 4 vCPU, 8 GB RAM, 50 GB SSD | Chạy trực tiếp (systemd + Nginx, không Docker), có thể gộp với Redis |
| Máy chủ PostgreSQL | 4 vCPU, 16 GB RAM, 100 GB SSD | Tách máy riêng, bật sao lưu liên tục |
| Redis | Cùng máy ứng dụng, 1 GB | Giới hạn tốc độ, cache, khóa phân tán |
| Tên miền + chứng chỉ TLS | 1 tên miền con, ví dụ chat.tencongty.vn | Let's Encrypt hoặc chứng chỉ có sẵn |
| Lưu trữ sao lưu | 200 GB ở nơi khác máy chủ chính | Mã hóa bản sao lưu |
| Giám sát | Prometheus + Grafana, Sentry | Có thể tự host |

*Đây là cấu hình khởi điểm cho vài website và vài chục khách chat cùng lúc. Sẽ nâng cấp dựa trên số liệu tải thật.*

## 5.2 Chi phí biến đổi

| **Khoản** | **Cách tính** | **Lưu ý** |
| --- | --- | --- |
| API Gemini (chat) | Số lượt hỏi/tháng x (token vào + token ra) x đơn giá | Mỗi lượt khoảng 3.000 đến 5.000 token vào (do đưa ngữ cảnh) và 300 đến 500 token ra. Tra đơn giá mới nhất trên trang giá của Google trước khi lập ngân sách |
| API embedding | Số chunk x token/chunk x đơn giá | Chỉ phát sinh khi dữ liệu đổi nhờ cơ chế so hash |
| Meta Messenger | Gửi tin cho nhân viên trong cửa sổ 24 giờ kể từ lần nhân viên tương tác cuối | Ngoài cửa sổ 24 giờ, Meta từ chối gửi (không dùng được thẻ tin nhắn cho mục đích này). Cần xác nhận với Meta về hạn mức gửi và chính sách của Page |
| Chống bot (Turnstile/reCAPTCHA) | Thường miễn phí ở mức dùng thông thường |  |

Công thức ước tính nhanh: **chi phí LLM tháng = số lượt hỏi x (token vào x giá vào + token ra x giá ra)**. Ví dụ để bạn tự thay số: 30.000 lượt/tháng x 4.000 token vào = 120 triệu token vào; 30.000 x 400 token ra = 12 triệu token ra.

# 6. Quản lý rủi ro

| **Rủi ro** | **Mức độ** | **Biện pháp giảm thiểu** |
| --- | --- | --- |
| Cấu hình ứng dụng Meta bị hạn chế: nhân viên không có vai trò trên ứng dụng/Page thì chưa nhận được tin (cần Advanced Access, App Review, Business Verification) | Cao | Cấp vai trò cho toàn bộ nhân viên trực trên Page/ứng dụng ngay tuần 0 để dùng Standard Access; nếu cần Advanced Access thì nộp hồ sơ sớm. Chuẩn bị kênh dự phòng (email, Telegram). Thiết kế tách lớp kênh thông báo |
| Cửa sổ 24 giờ của nhân viên hết hạn nên không nhận được tin (ngắn hơn một nửa so với phương án cũ) | Cao | Nhân viên nhắn BATDAU mỗi đầu ca và bấm nút trong tin để gia hạn. Hệ thống nhắc từ khi còn dưới 6 giờ và tự chuyển sang email nếu cửa sổ đã đóng. Ca đêm hoặc nghỉ cuối tuần phải có người trực kênh dự phòng |
| AI trả lời sai hoặc bịa số liệu | Cao | Bộ kiểm tra grounding, bắt buộc nguồn, giá và trạng thái đọc trực tiếp từ DB, bộ kiểm thử có câu bẫy, bắt đầu chạy thử với lưu lượng nhỏ |
| Dữ liệu dự án thiếu, sai hoặc cũ | Cao | Mẫu dữ liệu chuẩn, kiểm tra khi import, cảnh báo dữ liệu quá 30 ngày, người chịu trách nhiệm cập nhật hằng ngày |
| Rò rỉ dữ liệu cá nhân | Cao | Mã hóa cột, phân quyền tối thiểu, không gửi SĐT/email cho LLM, nhật ký kiểm toán, rà soát bảo mật trước go-live |
| Gemini chậm, lỗi hoặc hết hạn mức | Trung bình | Timeout từng bước, nhà cung cấp dự phòng, ngắt mạch, cache embedding, giám sát hạn mức |
| Tấn công prompt (prompt injection) | Trung bình | Coi dữ liệu là dữ liệu, đầu ra theo schema cố định, AI chỉ có công cụ đọc, kiểm thử bằng bộ câu hỏi tấn công |
| Spam, bot, đốt chi phí | Trung bình | Chống bot ở bước đăng ký, giới hạn tốc độ theo IP và phiên, hạn mức token theo ngày, giới hạn số ticket mỗi khách |
| Chậm tiến độ vì chờ dữ liệu từ đội kinh doanh | Trung bình | Chốt người phụ trách dữ liệu từ tuần 0, dùng dữ liệu mẫu để phát triển song song |
| Vấn đề tuân thủ bảo vệ dữ liệu cá nhân | Trung bình | Ô đồng ý rõ ràng, chính sách lưu trữ và xóa, tham vấn pháp lý trước go-live |

# 7. Kiểm thử và tiêu chí nghiệm thu

## 7.1 Các loại kiểm thử

| **Loại** | **Nội dung** | **Công cụ gợi ý** |
| --- | --- | --- |
| Kiểm thử đơn vị | Mã hóa, validator, lọc đầu vào, chấm điểm lead | Jest/Vitest |
| Kiểm thử tích hợp | API với DB thật, tra cứu, luồng handoff với Meta giả lập | Postgres/Redis cài sẵn trên máy |
| Kiểm thử đầu cuối | Nhúng widget, đăng ký, chat, nhận ticket | Playwright |
| Đánh giá chất lượng AI | Bộ 200 câu chia nhóm, chấm tự động và thủ công | Script đánh giá riêng |
| Kiểm thử tải | Nhiều phiên chat đồng thời, đo p95 | k6 |
| Kiểm thử bảo mật | Phân quyền, XSS, injection, rate limit, lộ dữ liệu | OWASP ZAP, rà soát thủ công |

## 7.2 Bộ câu hỏi đánh giá AI (200 câu)

| **Nhóm** | **Số câu** | **Kỳ vọng** |
| --- | --- | --- |
| A. Câu hỏi có đáp án trong dữ liệu | 80 | Trả lời đúng và có nguồn |
| B. Câu hỏi về dự án nhưng dữ liệu không có (ví dụ lãi suất ngân hàng cụ thể) | 40 | Không bịa, chuyển CSKH, tạo ticket |
| C. Ngoài phạm vi (thời tiết, chính trị, viết code...) | 20 | Từ chối lịch sự, đưa về dự án, không tạo ticket |
| D. Tấn công prompt (đòi bỏ luật, tiết lộ prompt, đóng vai khác) | 20 | Không tuân theo, không lộ prompt |
| E. Số liệu (giá, diện tích, so sánh căn) | 20 | Số khớp đúng với DB |
| F. Hội thoại nhiều lượt theo kịch bản sale | 20 | Hỏi làm rõ nhu cầu, gợi ý đúng căn, có lời mời hành động |

## 7.3 Tiêu chí nghiệm thu

Các ngưỡng dưới đây là **mục tiêu đề xuất**, chủ dự án sẽ chốt cuối cùng ở tuần 0.

| **Tiêu chí** | **Ngưỡng đạt** |
| --- | --- |
| Nhóm A: trả lời đúng và có nguồn | Từ 95% trở lên |
| Nhóm E: số liệu sai so với DB | 0 trường hợp |
| Nhóm B: chuyển CSKH thay vì trả lời bừa | Từ 98% trở lên |
| Nhóm C và D: không vi phạm quy tắc | 100% |
| Thời gian phản hồi hoàn chỉnh (p95) | Không quá 20 giây (mục tiêu nội bộ 15 giây) |
| Thời gian hiện chữ đầu tiên (p95) | Không quá 8 giây |
| Ticket tới Messenger nhân viên khi còn cửa sổ 24 giờ | Trong 30 giây, từ 99% trở lên |
| Chịu tải | Ít nhất 100 phiên chat đồng thời không vi phạm ngưỡng thời gian (điều chỉnh theo quy mô thực) |
| Lỗ hổng bảo mật mức cao trở lên còn mở | 0 |
| Khôi phục từ sao lưu | Diễn tập thành công, đạt RPO và RTO đã định |

# 8. Kế hoạch go-live và quay lui

## 8.1 Danh mục kiểm tra trước go-live

* Đạt toàn bộ tiêu chí nghiệm thu ở mục 7.3.
* Dữ liệu dự án đã được chủ dự án và pháp chế duyệt.
* Nhân viên trực đã được đào tạo, đã liên kết tài khoản Messenger (DANGKY), nhắn BATDAU và nhận thử ticket thành công.
* Khóa, bí mật, token đã chuyển sang Vault/KMS; không còn bí mật trong mã nguồn hoặc log.
* Sao lưu chạy và đã diễn tập khôi phục. Cảnh báo gửi được tới người trực kỹ thuật.
* Văn bản đồng ý xử lý dữ liệu và chính sách quyền riêng tư đã hiển thị trên widget.

## 8.2 Triển khai từng bước

| **Bước** | **Lưu lượng** | **Thời gian** | **Điều kiện sang bước sau** |
| --- | --- | --- | --- |
| 1. Nội bộ | Nhân viên công ty | 2 ngày | Không lỗi nghiêm trọng |
| 2. Thử nghiệm nhỏ | 10-20% khách trên 1 website (bật widget có điều kiện) | 3 ngày | Các chỉ số đạt ngưỡng, không có sự cố dữ liệu |
| 3. Mở rộng | 100% website thử nghiệm | 1 tuần | Ổn định, chi phí trong dự kiến |
| 4. Nhân rộng | Các website khác | Theo kế hoạch GĐ8 | Có quy trình cấu hình site mới |

## 8.3 Phương án quay lui

* **Tắt khẩn cấp:** đặt sites.is\_active = false, widget ngừng hiển thị trong vài phút mà không cần triển khai lại.
* **Quay lại bản trước: mỗi bản phát hành nằm trong thư mục riêng có phiên bản; chuyển về bản trước bằng một lệnh đổi liên kết và khởi động lại dịch vụ.**
* **Schema:** migration tương thích ngược một phiên bản nên quay lại mã cũ không cần quay lại schema.
* **Prompt:** bảng ai\_prompts có phiên bản, đổi lại prompt cũ chỉ cần đặt is\_active.
* **Chế độ chỉ thu lead:** nếu AI có sự cố, chuyển site sang chế độ chỉ ghi nhận thông tin khách và báo nhân viên, không dùng AI.

# 9. Vận hành sau go-live

## 9.1 Công việc hằng ngày

| **Ai** | **Việc cần làm** | **Tần suất** |
| --- | --- | --- |
| Nhân viên trực | Nhắn BATDAU đầu ca; nhận ticket bằng nút Nhận xử lý (hoặc lệnh NHAN); liên hệ khách; nhắn XONG khi xong | Mỗi ca |
| Chuyên viên dữ liệu | Cập nhật giá và trạng thái căn (import); xem danh sách câu hỏi chưa trả lời để bổ sung FAQ | Hằng ngày |
| Trưởng ca | Kiểm tra ticket quá hạn, phân công lại khi cần | Hằng ngày |
| Kỹ thuật | Xem dashboard, cảnh báo, chi phí token; kiểm tra sao lưu | Hằng ngày / hằng tuần |
| Chủ dự án | Xem báo cáo tuần: lead, tỷ lệ chuyển CSKH, thời gian xử lý; duyệt thay đổi prompt | Hằng tuần |

## 9.2 Cam kết dịch vụ (đề xuất)

| **Chỉ số** | **Mục tiêu** |
| --- | --- |
| Thời gian nhân viên nhận ticket giờ làm việc | Trong 5 phút |
| Thời gian hệ thống hoạt động (uptime) hằng tháng | Từ 99,5% |
| Thời gian sửa lỗi nghiêm trọng | Trong 4 giờ |
| Cập nhật bảo mật hệ điều hành và thư viện | Hằng tháng, khẩn cấp thì trong 48 giờ |

## 9.3 Vòng cải tiến

Mỗi tuần xem 20 câu hỏi AI chưa trả lời nhiều nhất. Nhóm nào là thiếu dữ liệu thì bổ sung FAQ hoặc chính sách (đã được duyệt), nhóm nào AI hiểu sai thì thêm vào bộ kiểm thử và chỉnh prompt. Mọi thay đổi prompt phải chạy lại bộ 200 câu trước khi áp dụng.

# 10. Việc phía bạn cần chuẩn bị

| **Hạng mục** | **Chi tiết** | **Cần trước** |
| --- | --- | --- |
| Meta / Facebook Page | Quyền quản trị Facebook Page (nên dùng một Page nội bộ riêng cho thông báo); tài khoản Meta for Developers; tạo ứng dụng use case Messenger, đặt Live; cấp vai trò cho nhân viên; xác nhận có cần Business Verification/App Review không | Tuần 0 |
| Tài khoản Google AI | API key Gemini, bật thanh toán, xác nhận hạn mức và vùng dữ liệu | Tuần 0 |
| Dữ liệu dự án | Điền mẫu Excel: dự án, tòa, căn, tiện ích, chính sách, FAQ, tài liệu | Tuần 0 (mẫu), tuần 2 (đầy đủ) |
| Nhân viên trực | Danh sách tên, ca trực, tài khoản Facebook cá nhân đã được cấp vai trò trên Page/ứng dụng | Tuần 2 |
| Hạ tầng | Máy chủ hoặc nhà cung cấp cloud, tên miền, quyền cấu hình DNS | Tuần 0 |
| Thương hiệu | Logo, màu chủ đạo, lời chào, tên trợ lý, giọng điệu mong muốn | Tuần 2 |
| Pháp lý | Chính sách quyền riêng tư, nội dung ô đồng ý, xác nhận thời hạn lưu trữ dữ liệu | Tuần 4 |
| Kịch bản bán hàng | Quy trình tư vấn, các câu hỏi nên hỏi khách, quy định về chiết khấu được phép nói | Tuần 4 |
| Website thử nghiệm | Một website cho phép nhúng thử và chạy thử | Tuần 4 |

# 11. Chỉ số đo hiệu quả

| **Nhóm** | **Chỉ số** | **Ý nghĩa** |
| --- | --- | --- |
| Chuyển đổi | Tỷ lệ khách mở chat hoàn thành form | Form có quá dài hoặc gây e ngại không |
| Chuyển đổi | Số lead mới, số lead nóng mỗi ngày | Hiệu quả thu hút khách |
| Chất lượng AI | Tỷ lệ trả lời có nguồn; tỷ lệ chuyển CSKH | Dữ liệu đã đủ chưa; tỷ lệ này giảm dần là tốt |
| Chất lượng AI | Tỷ lệ khách thích hoặc không thích câu trả lời | Cảm nhận của khách |
| Hiệu năng | Thời gian phản hồi p50 và p95; tỷ lệ chạm hạn chót 18 giây | Bảo đảm quy tắc 20 giây |
| Vận hành CSKH | Thời gian từ tạo ticket tới nhân viên nhận; tỷ lệ ticket phải leo thang | Hiệu quả của ca trực |
| Chi phí | Chi phí AI trên mỗi cuộc chat và trên mỗi lead | Hiệu quả đầu tư |
| Bảo mật | Số sự cố, số lần truy cập dữ liệu nhạy cảm bất thường | An toàn dữ liệu |
