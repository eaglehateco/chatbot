# Hướng dẫn chuẩn bị PostgreSQL 16+ & pgvector cục bộ

Dự án **không dùng Docker**. PostgreSQL 16+ và các extension (`vector >= 0.7`, khuyến nghị `>= 0.8`, `unaccent`, `pg_trgm`, `pgcrypto`) được cài trực tiếp trên hệ điều hành.

## 1. Cài đặt `pgvector` theo hệ điều hành

### Ubuntu / Debian

```bash
sudo apt update
sudo apt install -y postgresql-16 postgresql-contrib-16 postgresql-16-pgvector
sudo systemctl restart postgresql
```

### macOS (Homebrew)

```bash
brew install postgresql@16 pgvector
brew services start postgresql@16
```

### Windows (PostgreSQL 16 cài trực tiếp)

1. Tải gói biên dịch sẵn `pgvector` tương ứng **PostgreSQL 16 (x64)** (từ bản phát hành tương thích Windows hoặc tự build bằng MSVC Developer Command Prompt với `nmake /F Makefile.win`).
2. Sao chép các tệp vào thư mục cài đặt PostgreSQL 16 (ví dụ `C:\Program Files\PostgreSQL\16\`):
   - `vector.dll` -> `<PG16>\lib\`
   - `vector.control` và `vector--*.sql` -> `<PG16>\share\extension\`
3. Khởi động lại dịch vụ Windows `postgresql-x64-16` và xác minh bằng `pnpm infra:check`.

### Windows qua WSL2 (Ubuntu)

Thực hiện đúng các lệnh Ubuntu ở trên trong WSL2; đảm bảo PostgreSQL lắng nghe `127.0.0.1:5432`.

## 2. Tài khoản dùng cho `pnpm infra:bootstrap`

Biến `LOCAL_PG_SUPERUSER_URL` chỉ dùng bởi công cụ hạ tầng (`infra:bootstrap`, `infra:clean-test`, `@app/test-infra`) — **không bao giờ** đưa vào mã chạy thật của `apps/api` hay `apps/worker`.

Nếu muốn tách tài khoản bootstrap riêng thay vì dùng `postgres` mặc định:

- Cần quyền `CREATEDB` và `CREATEROLE` để tạo DB `chatbox_*` và 4 role `app_*`.
- Riêng `CREATE EXTENSION vector` yêu cầu `SUPERUSER` (hoặc superuser cài sẵn extension vào `chatbox_dev` và `chatbox_test_template`).

## 3. Kiểm tra cô lập mạng (chỉ lắng nghe localhost)

1. Trong `postgresql.conf`:
   ```ini
   listen_addresses = '127.0.0.1'
   ```
   _(Kiểm tra nhanh bằng SQL: `SHOW listen_addresses;`)_
2. Trong `pg_hba.conf`: chỉ cho phép kết nối cục bộ `127.0.0.1/32` và `::1/128` với `scram-sha-256` (không mở `0.0.0.0/0` hay `trust`).
   ```text
   host    chatbox_dev             all     127.0.0.1/32    scram-sha-256
   host    chatbox_test_template   all     127.0.0.1/32    scram-sha-256
   host    all                     all     127.0.0.1/32    scram-sha-256
   ```
3. Tham khảo cấu hình hiệu năng khuyến nghị cho MVP trong `ops/postgres/postgresql.conf.sample` (áp dụng thủ công; các script của repo không tự sửa cấu hình máy chủ).
