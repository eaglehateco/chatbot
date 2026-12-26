# T02 - Tiện ích lõi: mã hóa, PII, chuẩn hóa, định dạng số/tiền

**Vai trò:** Kỹ sư backend (bảo mật dữ liệu).
**Phụ thuộc:** T00.
**Sở hữu:** `packages/core-utils/` (toàn bộ).
**Đọc thêm:** tài liệu `design_doc\02_design_db.md`  mục 7.2 (mã hóa cột), tài liệu `design_doc\03_design_system.md`  mục 5.5 (validator dùng `extractMoneyVnd`), mục 10.

## 1. Mục tiêu
Một thư viện thuần (không phụ thuộc framework, không I/O mạng) cung cấp đúng các hàm khai báo ở mục 6 ngữ cảnh chung. Các agent khác (leads, handoff, chunk builder, validator, log) sẽ dùng nguyên chữ ký này.

## 2. Việc cần làm
### 2.1 Mã hóa trường (`crypto.ts`)
- `encryptField(plain)` / `decryptField(buf)`: **AES-256-GCM**. Định dạng lưu: `[1 byte version khóa][12 byte nonce ngẫu nhiên][bản mã][16 byte auth tag]`. Nonce sinh mới mỗi lần bằng `crypto.randomBytes`.
- Khóa lấy từ `DATA_ENCRYPTION_KEYS` (JSON `{"1":"<base64 32 byte>", "2":...}`) và `DATA_ENCRYPTION_ACTIVE_VERSION`. Mã hóa dùng khóa active; giải mã đọc version trong byte đầu để chọn khóa đúng (hỗ trợ xoay khóa). Khóa sai độ dài hoặc thiếu version -> lỗi rõ ràng khi khởi tạo, không lỗi mơ hồ khi chạy.
- Cung cấp factory `createCrypto(config)` (inject cấu hình, dễ test) và export hàm tiện dụng dùng instance mặc định từ env.
- Bản mã bị sửa 1 byte, sai khóa, hoặc quá ngắn -> ném `CryptoError` (không lộ nội dung).
- `reencryptField(buf)`: giải mã bằng version cũ rồi mã hóa bằng version active (cho job xoay khóa sau này).
- `hmacHash(normalized)`: `HMAC-SHA256(PHONE_HASH_PEPPER, normalized)` trả `Buffer` 32 byte, hằng định (cùng input -> cùng output). Pepper thiếu/ngắn hơn 32 byte -> lỗi khi khởi tạo.
- `sha256Hex(text)` tiện ích cho `content_hash`, idempotency key.

### 2.2 Chuẩn hóa liên hệ (`normalize.ts`)
- `normalizePhoneVN(raw)`: nhận `0912345678`, `0912 345 678`, `091.234.5678`, `84912345678`, `+84 912 345 678`, `(+84)912345678` -> `+84912345678`. Trả `null` nếu sai: độ dài sau chuẩn hóa không đúng (9 số sau mã quốc gia), đầu số không thuộc nhóm di động VN hiện hành (03, 05, 07, 08, 09 sau số 0), chứa chữ cái. Có hàm `isVietnamMobile`. Cấu hình đầu số đặt trong một mảng hằng dễ cập nhật.
- `normalizeEmail(raw)`: trim, chữ thường, kiểm tra định dạng hợp lý (một `@`, miền có dấu chấm, độ dài <= 254, không khoảng trắng); trả `null` nếu sai. Không cố "sửa" email.
- `phoneLast4(e164)`.

### 2.3 Che PII (`pii.ts`)
- `maskPii(text)`: thay SĐT VN (mọi kiểu viết ở trên, kể cả có khoảng trắng/dấu chấm) bằng `[SĐT đã ẩn]`, email bằng `[email đã ẩn]`, chuỗi 9 hoặc 12 chữ số liên tiếp trông như CCCD/CMND bằng `[số giấy tờ đã ẩn]`. **Không** che nhầm: giá tiền (`3.200.000.000`), diện tích, mã căn (`A1-1205`), năm. Có bộ test dương tính và âm tính lớn.
- `pinoRedactConfig`: cấu hình `redact` cho pino (đường dẫn `*.phone`, `*.email`, `*.phone_enc`, `*.email_enc`, `req.headers.authorization`, `req.headers.cookie`, `*.access_token`, `*.refresh_token`, `*.password`, `*.token`) censor `[REDACTED]`.
- `redactObject(obj)`: sao chép sâu và che các khóa nhạy cảm theo danh sách trên (dùng cho log thủ công).

### 2.4 Định dạng và trích xuất tiền/diện tích (`vn-format.ts`) — **quan trọng cho validator và chunk builder**
- `formatVndWords(n)`: quy tắc: >= 1 tỷ: tỷ với tối đa 2 chữ số thập phân bỏ số 0 thừa, dấu phẩy thập phân kiểu VN (`3200000000` -> `3,2 tỷ đồng`; `3250000000` -> `3,25 tỷ đồng`; `3000000000` -> `3 tỷ đồng`; `3205000000` -> `3,205 tỷ đồng` (nếu không biểu diễn đủ trong 2 chữ số thập phân thì dùng định dạng đầy đủ `3.205.000.000 đồng` để KHÔNG làm tròn mất thông tin); 1 triệu đến dưới 1 tỷ: `850 triệu đồng`, `1,5 triệu`... (cùng nguyên tắc không mất thông tin); dưới 1 triệu: `500.000 đồng`. `0` -> `0 đồng`. Số âm/NaN -> ném lỗi.
- `extractMoneyVnd(text)`: trả mọi số tiền xuất hiện dưới dạng số VND. Phải hiểu: `3,2 tỷ`, `3.2 tỷ`, `3 tỷ 200 triệu`, `3 tỷ 2`, `3.200.000.000`, `3200000000`, `3.200.000.000đ`, `3,2 tỷ đồng`, `850 triệu`, `850tr`, `1,5 tỷ/căn`, `60 triệu/m2` (đơn giá/m2 vẫn là một số tiền). Bỏ qua số không phải tiền: diện tích (`68 m2`), số tầng, số phòng, năm, phần trăm. Với số có dấu chấm ngăn nhóm nghìn (`3.200.000.000`) khác với thập phân (`3.2 tỷ`): phân biệt dựa trên đơn vị đi kèm và số chữ số sau dấu.
- `formatAreaM2(n)`: `68` -> `68 m2`; `68.5` -> `68,5 m2`; `68.25` -> `68,25 m2`.
- `extractAreasM2(text)`: `68 m2`, `68m2`, `68,5 m²`, `68 mét vuông`, `68.5m2` -> số. Không nhầm với giá tiền `/m2`.
- `matchesAny(extracted, allowedSet, tolerance = 0)`: tiện ích so khớp số trích được với tập số hợp lệ (dung sai mặc định 0; chỉ chấp nhận khác biệt do làm tròn biểu diễn khi caller truyền dung sai).

### 2.5 `FakeEmbeddingProvider` (dùng chung cho test của T04, T05, T07, T08, T14)
`packages/core-utils/src/testing/fake-embedding.ts` (xuất qua `@app/core-utils/testing`): hiện thực `EmbeddingProvider` (`dimensions=768`, `model='fake-embedding-v1'`). Vector **xác định** từ văn bản: chuẩn hóa (chữ thường, bỏ dấu), tách từ, băm từng từ vào các chiều (hashing trick, có dấu +/-), cộng dồn, chuẩn hóa L2, sao cho văn bản chia sẻ nhiều từ có cosine cao hơn văn bản không liên quan (có test: câu "dự án có hồ bơi không" gần chunk chứa "hồ bơi" hơn chunk nói về "bãi đỗ xe"). Tùy chọn khi tạo: `latencyMs`, `failOn: (text)=>boolean`, `failWith: 'rate_limit'|'upstream'`, đếm số lần gọi (`calls`). Tôn trọng `signal`.

### 2.6 Khác
- `index.ts` xuất mọi thứ. Không phụ thuộc thư viện ngoài trừ `node:crypto` (và zod nếu cần). Mọi hàm thuần, không đọc env ngầm ngoài factory mặc định.

## 3. Test bắt buộc (>= 60 ca, bảng dữ liệu)
- Mã hóa: khứ hồi (tiếng Việt có dấu, chuỗi rỗng, chuỗi dài); hai lần mã hóa cùng input cho bản mã khác nhau; sửa 1 byte bị phát hiện; xoay khóa (mã hóa version 1, đổi active sang 2, vẫn giải mã được, `reencryptField` ra version 2).
- HMAC: hằng định; pepper khác -> kết quả khác.
- `normalizePhoneVN`: >= 20 ca đúng và >= 15 ca sai (thiếu số, thừa số, đầu số `01`, chữ cái, số cố định `024...`).
- `maskPii`: dương tính (nhiều kiểu viết SĐT, email trong câu), âm tính (giá `3.200.000.000`, `A1-1205`, `68,5 m2`, `năm 2027`, `tầng 12`).
- `formatVndWords` và `extractMoneyVnd`: **khứ hồi**: với 50 giá trị ngẫu nhiên "đẹp", `extractMoneyVnd(formatVndWords(n))` chứa `n`. Thêm ca người viết tay nhiều kiểu ở 2.4.
- `extractAreasM2` dương tính/âm tính.
- Property-based nhẹ (fast-check) cho `formatVndWords` không làm mất thông tin.

## 4. Tiêu chí hoàn thành (DoD)
- [ ] Đúng chữ ký mục 6 ngữ cảnh chung (import thử từ app khác).
- [ ] Toàn bộ test qua, độ phủ >= 90% (module bảo mật nhỏ nên yêu cầu cao).
- [ ] Không log hay in giá trị bí mật/khóa ở bất kỳ nhánh lỗi nào.
- [ ] README ngắn `packages/core-utils/README.md`: ví dụ dùng từng hàm, bảng quyết định định dạng tiền.

## 5. Không làm
Không đụng DB. Không viết middleware/Nest module. Không tự nghĩ ra thuật toán mã hóa riêng — chỉ dùng `node:crypto`.

## 6. Cạm bẫy thường gặp
- Tái sử dụng nonce (nghiêm trọng): luôn ngẫu nhiên mới.
- Quên kiểm tra auth tag độ dài; dùng `timingSafeEqual` khi so sánh hash.
- Regex tiền bị "ăn" nhầm số tầng/năm; kiểm tra bằng ca âm tính.
- Xử lý Unicode: người dùng gõ `m²`, `đ`, `₫`, dấu cách không ngắt (U+00A0) — chuẩn hóa NFC và thay NBSP trước khi so khớp.
- Dấu thập phân VN là phẩy nhưng nhiều người gõ chấm.

## 7. Báo cáo & dừng hỏi
Theo mẫu chung. Thêm: bảng các ca tiền/diện tích bạn quyết định KHÔNG hỗ trợ (và lý do) để T08 biết giới hạn.
