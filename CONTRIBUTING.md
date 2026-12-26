# Hướng dẫn đóng góp (CONTRIBUTING)

## 1. Quy ước nhánh Git

- Mỗi nhiệm vụ làm trên một nhánh riêng tách từ `main`: `feat/T<mã>-<tên-ngắn>` (ví dụ: `feat/T00-scaffold-contracts`, `feat/T02-core-utils`).
- Chỉ sửa file trong phạm vi thư mục được giao của nhiệm vụ. Nếu cần thay đổi `@app/shared-types` hoặc schema DB, **không tự sửa** — ghi đề xuất vào báo cáo nhiệm vụ.

## 2. Quy ước Commit (Conventional Commits)

Sử dụng commit nhỏ, rõ ràng theo định dạng `<type>: <mô tả>`:

- `feat:` tính năng mới hoặc hiện thực hợp đồng/module
- `fix:` sửa lỗi
- `test:` bổ sung/cập nhật kiểm thử
- `chore:` cấu hình, CI, tài liệu, công cụ build

Pre-commit hook (Husky + `lint-staged`) tự động chạy `eslint --max-warnings=0`, `prettier --check` trên file thay đổi và `pnpm typecheck`.

## 3. Quy chuẩn mã nguồn

- Đặt tên: file `kebab-case.ts`, lớp `PascalCase`, biến/hàm `camelCase`, cột DB `snake_case`.
- TypeScript `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`.
- Cấm `any` (trừ ranh giới thư viện kèm chú thích), cấm `console.log` (dùng `pino` logger).
- Mọi dữ liệu đầu vào từ bên ngoài (HTTP, webhook, đầu ra LLM, Excel) bắt buộc kiểm tra qua `zod`.
- Không ghi SĐT, email, token, mật khẩu vào log, thông báo lỗi, hoặc commit vào repo.

## 4. Tiêu chí hoàn thành (Definition of Done) & Pull Request

Trước khi mở PR hoặc nộp báo cáo nhiệm vụ (`docs/reports/T<mã>.md`):

1. `pnpm lint && pnpm typecheck && pnpm test && pnpm build` chạy sạch, không cảnh báo.
2. Mọi tiêu chí DoD và test bắt buộc của nhiệm vụ đã qua (độ phủ mục tiêu >= 80% dòng ở module sở hữu).
3. Không có bí mật trong diff; `.env.local` không được đưa vào commit.
4. Nộp đầy đủ báo cáo theo mẫu tại `docs/reports/T<mã>.md`.
