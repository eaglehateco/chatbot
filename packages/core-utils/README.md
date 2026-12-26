# `@app/core-utils`

Thư viện tiện ích lõi thuần TypeScript (không phụ thuộc framework, không I/O mạng) dùng chung cho toàn bộ các package và ứng dụng.

## Cài đặt & Import

```ts
import {
  createCrypto,
  encryptField,
  decryptField,
  reencryptField,
  hmacHash,
  sha256Hex,
  normalizePhoneVN,
  normalizeEmail,
  phoneLast4,
  maskPii,
  pinoRedactConfig,
  redactObject,
  formatVndWords,
  extractMoneyVnd,
  formatAreaM2,
  extractAreasM2,
  matchesAny,
} from '@app/core-utils';

// Dùng trong test (T04, T05, T07, T08, T14):
import { FakeEmbeddingProvider, cosineSimilarity } from '@app/core-utils/testing';
```

## Ví dụ sử dụng nhanh

### 1. Mã hóa trường (AES-256-GCM) & HMAC

```ts
const cryptoSvc = createCrypto({
  keys: { '1': '<base64-32-byte-key-v1>', '2': '<base64-32-byte-key-v2>' },
  activeVersion: 2,
  pepper: '<min-32-byte-pepper>',
});

// Định dạng nhị phân: [1B version][12B nonce ngẫu nhiên][ciphertext][16B auth tag]
const enc = cryptoSvc.encryptField('+84912345678');
const plain = cryptoSvc.decryptField(enc); // '+84912345678'
const rotated = cryptoSvc.reencryptField(enc);
const hash = cryptoSvc.hmacHash('+84912345678'); // Buffer 32 byte
```

### 2. Chuẩn hóa & Che PII

```ts
normalizePhoneVN('(+84) 912.345.678'); // '+84912345678'
normalizePhoneVN('02438251234'); // null (cố định)
normalizeEmail(' Nam@Example.COM '); // 'nam@example.com'
phoneLast4('+84912345678'); // '5678'

maskPii('Gọi 0912 345 678 hoặc nam@abc.vn, căn giá 3.200.000.000 đồng');
// 'Gọi [SĐT đã ẩn] hoặc [email đã ẩn], căn giá 3.200.000.000 đồng'
```

### 3. Bảng quyết định định dạng tiền VND (`formatVndWords`)

Nguyên tắc bất biến: **không bao giờ làm tròn mất thông tin số liệu**.

| Khoảng giá trị (`n` nguyên không âm) | Điều kiện biểu diễn chính xác                         | Đầu ra mẫu                                            |
| ------------------------------------ | ----------------------------------------------------- | ----------------------------------------------------- |
| `n === 0`                            | Luôn khớp                                             | `0 đồng`                                              |
| `0 < n < 1.000.000`                  | Định dạng nguyên dấu chấm nhóm nghìn                  | `500.000 đồng`, `16.000 đồng`                         |
| `1.000.000 <= n < 1.000.000.000`     | `n % 10.000 === 0` (tối đa 2 số thập phân triệu)      | `850 triệu đồng`, `1,5 triệu đồng`, `1,25 triệu đồng` |
| `1.000.000 <= n < 1.000.000.000`     | `n % 10.000 !== 0` (tránh làm tròn mất thông tin)     | `1.255.000 đồng`                                      |
| `n >= 1.000.000.000`                 | `n % 10.000.000 === 0` (tối đa 2 số thập phân tỷ)     | `3 tỷ đồng`, `3,2 tỷ đồng`, `3,25 tỷ đồng`            |
| `n >= 1.000.000.000`                 | `n % 10.000.000 !== 0` (tránh làm tròn mất thông tin) | `3.205.000.000 đồng`                                  |

### 4. Trích xuất tiền & diện tích (dùng cho Grounding Validator T08)

```ts
extractMoneyVnd('Căn A1-1205 giá 3 tỷ 200 triệu (khoảng 47 triệu/m2)');
// [3200000000, 47000000]

extractAreasM2('Diện tích thông thủy 68,5 m² (tim tường 74m2), đơn giá 60 triệu/m2');
// [68.5, 74]

matchesAny(3_200_000_000, [3_150_000_000, 3_200_000_000]); // true
```
