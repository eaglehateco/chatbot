# Tài liệu API: Cấu hình Widget, Lead Gate & Xác thực Phiên (T06)

Tất cả phản hồi lỗi tuân theo định dạng chuẩn:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Thông báo tiếng Việt thân thiện, không lộ SQL/stack.",
    "trace_id": "550e8400-e29b-41d4-a716-446655440000"
  }
}
```

## 1. Quy ước Bảo mật & CORS

- **Kiểm tra Origin chặt:** so khớp chính xác `scheme + host + port` với `sites.allowed_origins` (không dùng `includes`/`startsWith`, không dùng `*`). Luôn trả `Vary: Origin`, `Access-Control-Allow-Origin: <origin đã duyệt>`, `Access-Control-Allow-Credentials: true`, `Access-Control-Expose-Headers: Retry-After, X-Trace-Id`.
- **Phản hồi lỗi cũng có CORS:** hook `onRequest` đặt header cho mọi yêu cầu `/v1/*` có `Origin` thuộc một site đã khai báo (kể cả site đang tắt), nên widget đọc được `TOKEN_EXPIRED`, `SITE_DISABLED`, `429`. Header này chỉ cho phép _đọc_ phản hồi; quyền truy cập vẫn do `SiteGuard`/`JwtGuard` quyết định. Endpoint ghi thẳng vào `reply.raw` (SSE ở T09) phải tự chép `reply.getHeaders()` sang.
- **Chống liệt kê site key:** `X-Site-Key` sai, thiếu `Origin`, hoặc `Origin` không hợp lệ đều trả cùng mã `403 ORIGIN_NOT_ALLOWED` và cùng thông báo. Site bị tắt (`is_active = false`) trả `403 SITE_DISABLED` (cache 30 giây).
- **Cookie làm mới (`chatbox_rt`):** `HttpOnly; Secure; SameSite=None; Path=/v1/sessions/<session_id>; Max-Age=86400`. `Path` theo từng phiên để hai cuộc chat trong cùng trình duyệt không đè cookie của nhau. Vì widget chạy cross-site, bắt buộc `SameSite=None; Secure` (yêu cầu HTTPS trên staging/production; trên localhost có thể thử với HTTPS hoặc đặt `COOKIE_SECURE=false` khi phát triển cục bộ).

## 2. Chi tiết từng Endpoint

### 2.1 `GET /v1/widget/config`

- **Header bắt buộc:** `X-Site-Key`, `Origin`.
- **Phản hồi `200 OK`:** chỉ trả thông tin hiển thị công khai (tuyệt đối không trả `llm_config`, `handoff_config`, `project_ids`).

```json
{
  "site_name": "Sunrise Riverside Dev Site",
  "widget_config": {
    "primary_color": "#0F766E",
    "greeting": "Chào anh/chị! Mình là trợ lý AI tư vấn dự án Sunrise Riverside.",
    "position": "bottom-right"
  },
  "consent": {
    "version": "2026-12-v1",
    "text_html_safe": "Tôi đồng ý cung cấp thông tin liên hệ để được tư vấn về dự án bất động sản theo chính sách bảo vệ dữ liệu cá nhân."
  },
  "turnstile_site_key": "0x4AAAAAA...",
  "project_hint_allowed": true
}
```

### 2.2 `POST /v1/leads`

- **Header bắt buộc:** `X-Site-Key`, `Origin`, `Content-Type: application/json`.
- **Giới hạn tốc độ mặc định:** 5 lần / 10 phút / IP (`429 RATE_LIMITED` + header `Retry-After`).
- **Request:**

```json
{
  "full_name": "Nguyễn Văn Nam",
  "phone": "0912345678",
  "email": null,
  "consent": true,
  "consent_version": "2026-12-v1",
  "turnstile_token": "<cf-turnstile-response>",
  "source_url": "https://abc.vn/du-an-sunrise",
  "utm": { "source": "facebook", "campaign": "t12" },
  "project_hint": "635f204b-74c3-458e-900d-5d6178e9c71a"
}
```

- **Phản hồi `201 Created`** (kèm `Set-Cookie: chatbox_rt=...; HttpOnly; Secure; SameSite=None; Path=/v1/sessions/<session_id>; Max-Age=86400`):

```json
{
  "session_id": "a7f2b4b0-7b1e-4b3a-8c2e-112233445566",
  "access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCIsImtpZCI6ImsxIn0...",
  "expires_in": 900,
  "greeting": "Chào anh/chị Nguyễn Văn Nam, mình là trợ lý tư vấn dự án. Anh/chị đang tìm căn như thế nào ạ?",
  "history": []
}
```

- **Nhận diện khách:** SĐT quyết định khách là ai. SĐT khớp khách A còn email khớp khách B, hoặc email khớp khách B nhưng B đã có SĐT khác: không gộp, dùng/tạo khách theo SĐT và gắn cờ `profile._conflict_email = true`; bản ghi của B không đổi.

### 2.3 `POST /v1/sessions/:id/token`

- **Xác thực:** Cookie `chatbox_rt` (xoay vòng mỗi lần gọi; dùng lại token cũ sẽ thu hồi toàn bộ phiên trong DB và trả `401 TOKEN_INVALID`).
- **Ân hạn 10 giây:** token vừa bị thay ở lần xoay gần nhất, nếu gửi lại trong 10 giây (hai tab, hoặc gửi lại do mất phản hồi), nhận đúng cookie kế tiếp đã cấp thay vì bị coi là đánh cắp. Token cũ hơn, hoặc quá 10 giây, vẫn thu hồi phiên.
- **Mất Redis:** trả `503 INTERNAL` và giữ nguyên cookie; widget nên thử lại, không quay về form.
- **Phản hồi `200 OK`** (kèm `Set-Cookie` token làm mới mới):

```json
{
  "session_id": "a7f2b4b0-7b1e-4b3a-8c2e-112233445566",
  "access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCIsImtpZCI6ImsxIn0...",
  "expires_in": 900
}
```

### 2.4 `GET /v1/sessions/:id/messages?limit=20&before=<uuid|iso>`

- **Xác thực:** `Authorization: Bearer <jwt>` (bắt buộc `sid === :id`, chống IDOR).
- **Phản hồi `200 OK`:** chỉ trả tin `role` thuộc `user | assistant`, sắp xếp theo thứ tự thời gian tăng dần trong trang.

```json
{
  "messages": [
    {
      "id": "11111111-1111-4111-8111-111111111111",
      "role": "user",
      "content": "Có căn 2PN hướng Đông Nam không?",
      "created_at": "2026-12-26T10:01:00.000Z"
    },
    {
      "id": "22222222-2222-4222-8222-222222222222",
      "role": "assistant",
      "content": "Thông tin này mình cần xác nhận với bộ phận chăm sóc khách hàng...",
      "created_at": "2026-12-26T10:01:05.000Z",
      "ticket_no": 1042
    }
  ],
  "has_more": false,
  "next_before": null
}
```

### 2.5 `POST /v1/sessions/:id/feedback`

- **Xác thực:** `Authorization: Bearer <jwt>` (`sid === :id`).
- **Request:** `{ "message_id": "<uuid>", "value": "up" | "down", "comment": "<= 300 ký tự (tùy chọn)" }`.
- **Phản hồi hiện tại:** validate zod (`400 VALIDATION_ERROR` nếu sai), hợp lệ trả **`501 NOT_IMPLEMENTED`** vì bảng `message_feedback` chưa có trong schema (xem đề xuất migration ở `docs/reports/T06.md`).

## 3. Bảng mã lỗi

| HTTP  | Mã lỗi (`error.code`) | Khi nào xảy ra                                                                        |
| ----- | --------------------- | ------------------------------------------------------------------------------------- |
| `400` | `VALIDATION_ERROR`    | Dữ liệu form, Turnstile, `consent_version`, phân trang hoặc feedback không hợp lệ     |
| `401` | `TOKEN_EXPIRED`       | JWT hết hạn (> 15 phút) hoặc phiên không hoạt động > 24 giờ                           |
| `401` | `TOKEN_INVALID`       | Thiếu/sai chữ ký JWT, `kid` lạ, `alg: none`, phiên đã đóng, dùng lại refresh token cũ |
| `403` | `ORIGIN_NOT_ALLOWED`  | Thiếu/sai `Origin` hoặc `X-Site-Key` không hợp lệ                                     |
| `403` | `SITE_DISABLED`       | Site đang tắt (`is_active = false`)                                                   |
| `403` | `FORBIDDEN`           | JWT phiên A gọi sang phiên B (IDOR) hoặc sai site                                     |
| `429` | `RATE_LIMITED`        | Vượt ngưỡng tốc độ (kèm header `Retry-After`)                                         |
| `503` | `INTERNAL`            | Làm mới token khi Redis tạm mất kết nối (giữ cookie, thử lại sau)                     |
| `501` | `NOT_IMPLEMENTED`     | `POST /v1/sessions/:id/feedback` chờ duyệt migration bảng `message_feedback`          |

## 4. Đặc tả OpenAPI 3.1 (rút gọn cho 5 endpoint T06)

```yaml
openapi: 3.1.0
info:
  title: Chatbox AI Real Estate — Widget & Auth API
  version: 0.1.0
paths:
  /v1/widget/config:
    get:
      summary: Lấy cấu hình hiển thị công khai của widget
      parameters:
        - name: X-Site-Key
          in: header
          required: true
          schema: { type: string }
        - name: Origin
          in: header
          required: true
          schema: { type: string, format: uri }
      responses:
        '200':
          description: Cấu hình công khai của site
        '403':
          description: ORIGIN_NOT_ALLOWED hoặc SITE_DISABLED
  /v1/leads:
    post:
      summary: Đăng ký khách hàng (lead gate) và mở phiên chat mới
      parameters:
        - name: X-Site-Key
          in: header
          required: true
          schema: { type: string }
        - name: Origin
          in: header
          required: true
          schema: { type: string, format: uri }
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [full_name, consent, consent_version]
              properties:
                full_name: { type: string, minLength: 2, maxLength: 80 }
                phone: { type: string, nullable: true }
                email: { type: string, format: email, nullable: true }
                consent: { type: boolean, const: true }
                consent_version: { type: string }
                turnstile_token: { type: string }
                source_url: { type: string, maxLength: 500 }
                utm:
                  type: object
                  properties:
                    source: { type: string, maxLength: 100 }
                    medium: { type: string, maxLength: 100 }
                    campaign: { type: string, maxLength: 100 }
                    term: { type: string, maxLength: 100 }
                    content: { type: string, maxLength: 100 }
                project_hint: { type: string, format: uuid }
      responses:
        '201':
          description: Tạo phiên thành công kèm Set-Cookie chatbox_rt
        '400':
          description: VALIDATION_ERROR
        '403':
          description: ORIGIN_NOT_ALLOWED hoặc SITE_DISABLED
        '429':
          description: RATE_LIMITED (kèm Retry-After)
  /v1/sessions/{id}/token:
    post:
      summary: Làm mới JWT và xoay vòng cookie refresh token
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, format: uuid }
      responses:
        '200':
          description: Cấp access_token mới và xoay vòng cookie chatbox_rt
        '401':
          description: TOKEN_INVALID hoặc TOKEN_EXPIRED (dùng lại token cũ sẽ thu hồi phiên)
        '503':
          description: INTERNAL (Redis tạm mất kết nối, thử lại sau)
  /v1/sessions/{id}/messages:
    get:
      summary: Lấy lịch sử tin nhắn của phiên hiện tại (phân trang)
      security: [{ bearerAuth: [] }]
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, format: uuid }
        - name: limit
          in: query
          schema: { type: integer, minimum: 1, maximum: 50, default: 20 }
        - name: before
          in: query
          schema: { type: string, description: UUID tin nhắn hoặc ISO-8601 timestamp }
      responses:
        '200':
          description: Danh sách tin nhắn user/assistant
        '401':
          description: TOKEN_EXPIRED hoặc TOKEN_INVALID
        '403':
          description: FORBIDDEN (IDOR)
  /v1/sessions/{id}/feedback:
    post:
      summary: Gửi đánh giá hữu ích cho tin nhắn (tạm trả 501)
      security: [{ bearerAuth: [] }]
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, format: uuid }
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [message_id, value]
              properties:
                message_id: { type: string, format: uuid }
                value: { type: string, enum: [up, down] }
                comment: { type: string, maxLength: 300 }
      responses:
        '400':
          description: VALIDATION_ERROR
        '501':
          description: NOT_IMPLEMENTED (chờ migration bảng message_feedback)
components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
      bearerFormat: JWT
```
