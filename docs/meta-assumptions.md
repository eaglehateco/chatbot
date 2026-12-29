# Chi tiết Meta / Messenger đã dùng trong mã

Tra cứu ngày 29/12/2026. Hằng số nằm ở `packages/meta/src/meta-protocol.ts`. **Chưa thử với Page thật.**

## Đã đối chiếu tài liệu chính thức

| Chi tiết                                                                                                                                                                                        | Nguồn                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Graph API v21.0 hết hạn 21/01/2027; trang phiên bản liệt kê mới nhất là v26.0 (mặc định hiện tại)                                                                                               | [Versions](https://developers.facebook.com/docs/graph-api/changelog/versions)                                                                                                                                                                                        |
| Chữ ký `X-Hub-Signature-256` = `sha256=` + HMAC-SHA256(App Secret, body gốc); phải trả 200 trong 5 giây; xác minh bằng `hub.mode`, `hub.verify_token`, `hub.challenge`                          | [Webhooks](https://developers.facebook.com/docs/messenger-platform/webhooks)                                                                                                                                                                                         |
| Mã lỗi: 190 token; 10 kèm 2018278 hoặc 2534022 = ngoài cửa sổ nhắn tin; 551, 1545041, 2018108 = người nhận không nhận được tin; 200 = thiếu quyền; 4 và 613 = giới hạn tốc độ; 1 và 2 = lỗi tạm | [Error codes](https://developers.facebook.com/documentation/business-messaging/messenger-platform/error-codes)                                                                                                                                                       |
| Button template tối đa 640 ký tự; tiêu đề nút tối đa 20 ký tự                                                                                                                                   | [Button template](https://developers.facebook.com/documentation/business-messaging/messenger-platform/send-messages/template/button), [Postback](https://developers.facebook.com/documentation/business-messaging/messenger-platform/send-messages/buttons/postback) |

## ⚠ Chưa chắc

| Điểm                                                                                   | Cách mã xử lý                             |
| -------------------------------------------------------------------------------------- | ----------------------------------------- |
| Changelog của Messenger nhắc v27.0, trang phiên bản Graph API thì chưa liệt kê         | Dùng v26.0; đổi bằng `META_GRAPH_VERSION` |
| Giới hạn 2000 ký tự là "tối đa" hay "nhỏ hơn", tính theo ký tự hay byte                | Tin gửi nhân viên cắt ở 1900 ký tự        |
| Mã 613 có mã con không phải lỗi tốc độ (1893016, 2018338)                              | Vẫn coi là lỗi tạm và thử lại có giới hạn |
| App cần duyệt `pages_messaging` mới nhắn được cho người ngoài vai trò admin/dev/tester | Lỗi trả về là `PERMISSION`, không thử lại |
