# Kênh chuyển ticket cho nhân viên: Facebook Messenger và Zalo Bot

AI (Gemini) vẫn trả lời khách theo dữ liệu dự án. Khi không trả lời được, hệ thống tạo ticket và báo nhân viên đang trong ca qua các kênh **đang bật** của site đó.

| Kênh      | Chế độ    | Cách gửi                                                                               |
| --------- | --------- | -------------------------------------------------------------------------------------- |
| Messenger | `api`     | Gọi Send API của Facebook Page, có nút "Nhận xử lý"                                    |
| Messenger | `webhook` | POST có chữ ký tới hệ thống trung gian của bạn (n8n, Make...), hệ thống đó tự gửi tiếp |
| Zalo Bot  |           | Gọi `sendMessage`; webhook của Zalo dùng để **nhận** lệnh nhân viên nhắn lại           |

> Chưa có phần nào gọi `createTicket()`: T08 (orchestrator) và T09 (API chat) sẽ nối vào. Leo thang, nhắc gia hạn 24 giờ và email/Telegram dự phòng cũng chưa có (T11).

## 1. Bật/tắt kênh

```powershell
pnpm handoff:channels
```

```powershell
pnpm handoff:channels --site <site_key> --zalo on --messenger off
```

```powershell
pnpm handoff:channels --site <site_key> --messenger on --messenger-mode webhook
```

- Không có tham số: chỉ xem. Đổi cấu hình cần `DATABASE_URL_ADMIN`.
- Có hiệu lực ngay ở lần gửi kế tiếp, không cần khởi động lại worker. Mỗi lần đổi đều ghi `audit_logs`.
- Site chưa cấu hình: Messenger bật (`api`), Zalo tắt.
- Công tắc chỉ quyết định nơi **gửi** ticket. Nhân viên đã liên kết vẫn dùng được lệnh trên kênh đang tắt.

Dữ liệu nằm ở `sites.handoff_config`:

```json
{
  "channels": {
    "messenger": { "enabled": true, "mode": "api" },
    "zalo_bot": { "enabled": true }
  }
}
```

## 2. Cài đặt lần đầu

Áp dụng migration `0006_zalo_bot_channel.sql` (`pnpm db:migrate`) trước khi chạy bản mã này.

### Zalo Bot

1. Trong ứng dụng Zalo, mở OA **Zalo Bot Manager** để tạo bot (tên phải bắt đầu bằng "Bot") và lấy token.
2. Điền `ZALO_BOT_TOKEN` và `ZALO_WEBHOOK_SECRET` (16-256 ký tự ngẫu nhiên) vào `.env.local`, rồi khởi động lại API và worker.
3. Khi API đã chạy trên tên miền https công khai:

```powershell
pnpm zalo:set-webhook https://<tên miền API>/webhooks/zalo
```

### Messenger, chế độ `api`

1. Điền các biến `META_*` trong `.env.local`.
2. Chép Page token vào bộ nhớ tạm rồi lưu. Token được thử với Meta trước và lưu dạng mã hóa:

```powershell
Get-Clipboard | pnpm meta:set-token
```

3. Trong Meta App Dashboard, đặt webhook là `https://<tên miền API>/webhooks/meta`, đăng ký `messages` và `messaging_postbacks`.

### Messenger, chế độ `webhook`

Điền `MESSENGER_FORWARD_WEBHOOK_URL` và `MESSENGER_FORWARD_WEBHOOK_SECRET` (từ 16 ký tự) cho worker. Mỗi ticket là một POST JSON:

```json
{
  "event": "handoff.ticket",
  "ticket": {
    "ticket_no": 12,
    "priority": 2,
    "reason": "no_data",
    "project": "...",
    "question": "...",
    "summary": null,
    "customer": { "name": "...", "phone": "...", "email": null },
    "text": "Nội dung soạn sẵn để gửi thẳng cho nhân viên"
  }
}
```

Nội dung có thông tin liên hệ của khách, nên bên nhận **phải** kiểm tra chữ ký:

- `X-Chatbox-Signature` = `sha256=` + HMAC-SHA256(secret, `<X-Chatbox-Timestamp>.<body gốc>`). Từ chối nếu thời gian lệch quá 5 phút.
- `X-Chatbox-Delivery` không đổi khi gửi lại: dùng để bỏ bản trùng.
- Trả mã 2xx khi đã nhận. 408, 429, 5xx sẽ được gửi lại.

### Liên kết nhân viên

Nhân viên cần có ca đang diễn ra trong `staff_shifts` và tài khoản đã liên kết. Chạy lệnh không tham số để xem danh sách, kèm mã nhân viên để tạo mã dùng một lần (hạn 15 phút, mỗi kênh một mã):

```powershell
pnpm ops:staff-link <staff_id>
```

Nhân viên nhắn `DANGKY <mã>` cho Page hoặc Zalo Bot.

## 3. Lệnh của nhân viên (giống nhau trên hai kênh)

| Lệnh                  | Tác dụng                                                                  |
| --------------------- | ------------------------------------------------------------------------- |
| `BATDAU`              | Sẵn sàng nhận ticket; mở lại cửa sổ 24 giờ của Messenger                  |
| `NHAN <số>`           | Nhận ticket. Chỉ người đầu tiên nhận được, kể cả khi hai người ở hai kênh |
| `XONG <số> <ghi chú>` | Đóng ticket                                                               |
| `DS`                  | Xem ticket của mình và ticket chưa ai nhận                                |
| `NGHI`                | Kết thúc ca                                                               |

## 4. Khi có sự cố

| Tình huống                           | Hệ thống làm gì                                                      |
| ------------------------------------ | -------------------------------------------------------------------- |
| Tắt hết kênh, hoặc không ai trong ca | Ticket giữ `pending`, thử lại mỗi 60 giây                            |
| Một kênh lỗi tạm thời                | Kênh kia vẫn gửi; chỉ gửi lại cho người chưa nhận                    |
| Mọi kênh lỗi, hết lượt thử           | Ticket thành `failed`, sự kiện thành `dead` (xem `worker-runner.md`) |
| Quá 24 giờ nhân viên chưa nhắn Page  | Bỏ qua người đó trên Messenger đến khi họ nhắn lại                   |
| Zalo báo nội dung bị chặn (423)      | Gửi bản rút gọn có số ticket và SĐT khách                            |
| Zalo hết hạn mức tháng (429)         | Không gửi lại trên Zalo. Mỗi tin gửi đều tính vào hạn mức            |
| Page token hỏng (190)                | Ngừng gửi Messenger đến khi chạy lại `pnpm meta:set-token`           |

## 5. Nguồn tài liệu Zalo

[Webhook](https://bot.zaloplatforms.com/docs/webhook/) · [sendMessage](https://bot.zaloplatforms.com/docs/apis/sendMessage/) · [setWebhook](https://bot.zaloplatforms.com/docs/apis/setWebhook/) · [Mã lỗi](https://bot.zaloplatforms.com/docs/error-code/)

⚠ Chưa xác nhận được mức hạn mức tin mỗi tháng và giá gói (trang giá lỗi khi tra cứu). Chưa thử với bot thật.
