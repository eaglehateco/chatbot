# Kiến trúc Worker & Outbox Runner (`apps/worker`)

Tài liệu hướng dẫn vòng đời sự kiện trong bảng `outbox_events`, cách đăng ký handler mới (cho T09, T11, T13) và quy trình xử lý sự kiện `dead`.

## 1. Vòng đời sự kiện Outbox

```text
  [pending] ──(SKIP LOCKED claim)──► [processing]
      ▲                                   │
      │ (locked_at > 5 phút: mồ côi)      ├── Thành công ──────────────► [done]
      ├───────────────────────────────────┤
      │ (debounce: { deferUntil })        ├── Lỗi tạm (attempts < max) ─► [failed] (backoff + jitter ±10%)
      └───────────────────────────────────┤                                  │
                                          │◄──(next_attempt_at <= now)───────┘
                                          └── attempts >= max_attempts ─► [dead] (log error + cảnh báo)
```

- **Chống xử lý trùng:** `OutboxRunner` lấy việc bằng một câu lệnh nguyên tử `WITH claimed AS (SELECT ... FOR UPDATE SKIP LOCKED) UPDATE ... RETURNING *`. Nhiều bản worker chạy song song không bao giờ nhận cùng một sự kiện.
- **Lịch backoff mặc định:** `10s -> 30s -> 2m -> 10m -> 30m -> 1h -> 2h -> 6h`, kèm jitter `±10%` tránh dồn tải.
- **Bảo vệ PII:** mọi `last_error` đều qua `maskPii()` từ `@app/core-utils` và cắt tối đa `2.000` ký tự trước khi lưu.
- **Tắt êm (`SIGTERM` / `SIGINT`):** ngừng poll việc mới và chờ việc đang chạy. Khoảng 2 giây trước hạn `25 giây`, runner hủy `AbortSignal`; `stop()` luôn trả về trong hạn. Sự kiện vừa lấy mà chưa chạy được trả về `pending`; handler bỏ qua tín hiệu hủy để lại sự kiện `processing`, được khôi phục sau 5 phút.
- **Không chặn nhau:** việc chậm chỉ chiếm một chỗ trong `concurrency` (mặc định 4), các chỗ khác vẫn lấy việc mới. Khi còn hàng tồn, runner lấy tiếp ngay chứ không chờ `pollIntervalMs`. Sự kiện được lấy theo `id` tăng dần, không có mức ưu tiên giữa các loại.
- **Việc chạy lâu:** runner gia hạn `locked_at` cho việc đang chạy, nên việc dài hơn 5 phút không bị worker khác lấy lại.

## 2. Cách đăng ký handler mới (T09 / T11)

Handler phải **idempotent** (chạy lại nhiều lần không gây hỏng dữ liệu) và tôn trọng `ctx.signal` + `ctx.clock`.

```ts
import type { OutboxHandler } from '../runner';

export function createMyHandler(): OutboxHandler {
  return async (event, ctx) => {
    // 1. Kiểm tra payload bằng zod
    // 2. Xử lý công việc, truyền ctx.signal cho lời gọi mạng ngoài
    // 3. Nếu cần hoãn (debounce) mà không tăng attempts:
    //    return { deferUntil: new Date(ctx.clock.now().getTime() + 10_000) };
  };
}

// Đăng ký trong apps/worker/src/main.ts:
runner.registerHandler('handoff.notify', createMyHandler(), {
  backoffMs: [10_000, 30_000, 120_000, 600_000, 1_800_000],
});
```

## 3. Các job đang chạy (T04)

- `chunk.rebuild`: gom (debounce) các thay đổi cùng `project_id` trong 10 giây (tối đa chờ 60 giây), đối chiếu `content_hash`, chỉ tạo sự kiện `embed.chunk` cho chunk mới hoặc đổi nội dung, đặt `is_active=false` cho nguồn bị xóa/ẩn/chính sách hết hạn.
- `embed.chunk`: gọi `EmbeddingProvider.embed` theo lô tối đa 50 chunk, kiểm tra vector đúng 768 chiều, ghi điều kiện `WHERE id=$1 AND content_hash=$2`, cách ly chunk lỗi vĩnh viễn (`embedding_status='failed'`) để không chặn 49 chunk còn lại.
- Lỗi embedding: chỉ lỗi do nội dung mới đánh dấu `failed`. Lỗi mạng, 429/5xx và lỗi không rõ được ném ra để runner thử lại. Nếu mọi chunk trong lô đều bị từ chối mà không rõ do nội dung (thường là sai API key), chunk vẫn giữ `pending`.
- Quét khi khởi động và mỗi 5 phút (`sweepPendingAndFailedChunks`): đẩy lại `pending` quá 5 phút và `failed` (tối đa 3 lần/ngày), bỏ qua chunk đang có sự kiện chờ.
- Quét khi khởi động và mỗi 5 phút (`sweepPolicyValidity`): tạo `chunk.rebuild` cho dự án có chính sách vừa bắt đầu hoặc vừa hết hạn, tính theo ngày Việt Nam.
- Dọn dẹp (`pnpm worker:cleanup`): xóa `outbox_events` `done` > 30 ngày và `meta_webhook_events`, `zalo_webhook_events` > 90 ngày.
- `handoff.notify`: gửi ticket tới nhân viên đang trong ca qua các kênh đang bật của site. Người đã nhận tin không bị gửi lại khi sự kiện chạy lại; chưa có ai để gửi thì hoãn 60 giây. Chi tiết: [handoff-channels.md](handoff-channels.md).

## 4. Xử lý sự kiện `dead` (vận hành)

1. Kiểm tra nguyên nhân:
   ```sql
   SELECT id, event_type, aggregate_type, aggregate_id, attempts, last_error, created_at
   FROM outbox_events
   WHERE status = 'dead'
   ORDER BY id DESC
   LIMIT 50;
   ```
2. Khắc phục nguyên nhân gốc (ví dụ dữ liệu sai, hết hạn mức API, lỗi cấu hình).
3. Đưa sự kiện về hàng đợi để chạy lại:
   ```sql
   UPDATE outbox_events
   SET status = 'pending', attempts = 0, next_attempt_at = now(), last_error = NULL
   WHERE id = <event_id> AND status = 'dead';
   ```
