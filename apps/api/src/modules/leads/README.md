# Module Leads & Sessions (`apps/api/src/modules/leads`)

Module xử lý đăng ký khách (lead gate), cấp/xoay vòng JWT + refresh cookie, đọc lịch sử tin nhắn phiên và tiếp nhận feedback (tạm trả `501 NOT_IMPLEMENTED`).

> **Lưu ý khi thử trên `localhost`:** Cookie làm mới mặc định có cờ `HttpOnly; Secure; SameSite=None; Path=/v1/sessions/<session_id>` để hoạt động cross-site qua HTTPS. Khi thử trên HTTP `http://127.0.0.1:3000` bằng `curl`, dùng cờ `-c cookies.txt -b cookies.txt` (hoặc đặt `COOKIE_SECURE=false` trong `.env.local` khi chạy trình duyệt HTTP cục bộ — không bao giờ tắt `Secure` ở staging/production).

## Danh sách lệnh `curl` thử nhanh (sau khi chạy `pnpm seed` và API ở cổng 3000)

### 1. Lấy cấu hình widget (`GET /v1/widget/config`)

```bash
curl -i "http://127.0.0.1:3000/v1/widget/config" \
  -H "Origin: http://localhost:5173" \
  -H "X-Site-Key: sk_test_local"
```

### 2. Đăng ký khách hàng (`POST /v1/leads`) và lưu cookie làm mới

```bash
curl -i -c cookies.txt -X POST "http://127.0.0.1:3000/v1/leads" \
  -H "Origin: http://localhost:5173" \
  -H "X-Site-Key: sk_test_local" \
  -H "Content-Type: application/json" \
  -d '{
    "full_name": "Nguyễn Văn Nam",
    "phone": "0912345678",
    "consent": true,
    "consent_version": "2026-12-v1",
    "turnstile_token": "dev-ok"
  }'
```

### 3. Làm mới JWT bằng cookie (`POST /v1/sessions/:id/token`)

```bash
curl -i -b cookies.txt -c cookies.txt -X POST \
  "http://127.0.0.1:3000/v1/sessions/<SESSION_ID>/token" \
  -H "Origin: http://localhost:5173"
```

### 4. Lấy lịch sử tin nhắn phiên (`GET /v1/sessions/:id/messages`)

```bash
curl -i "http://127.0.0.1:3000/v1/sessions/<SESSION_ID>/messages?limit=20" \
  -H "Origin: http://localhost:5173" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### 5. Gửi feedback tin nhắn (`POST /v1/sessions/:id/feedback` — trả `501 NOT_IMPLEMENTED`)

```bash
curl -i -X POST "http://127.0.0.1:3000/v1/sessions/<SESSION_ID>/feedback" \
  -H "Origin: http://localhost:5173" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "message_id": "11111111-1111-4111-8111-111111111111",
    "value": "up",
    "comment": "Tư vấn rất rõ ràng"
  }'
```

### 6. Kiểm tra CORS preflight (`OPTIONS`)

```bash
curl -i -X OPTIONS "http://127.0.0.1:3000/v1/leads" \
  -H "Origin: http://localhost:5173" \
  -H "Access-Control-Request-Method: POST" \
  -H "Access-Control-Request-Headers: Content-Type, X-Site-Key"
```
