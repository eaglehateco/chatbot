# T00-FIX-02 - Dọn Docker và Zalo khỏi repo đã dựng bằng prompt cũ

**Khi nào dùng:** repo đã có mã sinh từ bản prompt cũ (T00, T01, T02...). Repo mới thì bỏ qua.
**Vai trò:** Kỹ sư nền tảng. **Chạy một mình**, trước mọi nhiệm vụ khác, trên nhánh `feat/T00-fix-02`.
**Được sửa:** gốc repo, `ops/`, `db/`, `packages/{shared-types,meta,zalo,test-infra}`, phần khung và cấu hình trong `apps/*`, `.github/workflows/`, tài liệu trong repo.
**Đọc thêm:** `01_SHARED_CONTEXT.md` (mục 3b, 4, 6, 7), `T00`, `T01`, `schema.sql` bản mới.

## 1. Mục tiêu
Repo không còn Docker và không còn Zalo; chạy bằng Postgres/Redis có sẵn trên máy; hợp đồng và schema là bản Facebook Messenger.

## 2. Việc cần làm
1. **Kiểm kê trước, chưa sửa:** chạy lệnh dưới đây, dán danh sách vào báo cáo.
   ```
   git ls-files | grep -iE 'docker|devcontainer|zalo'
   git grep -niE 'docker|testcontainers|zalo' -- ':!pnpm-lock.yaml' ':!docs/reports'
   ```
2. **Bỏ Docker:** xóa `Dockerfile*`, `docker-compose*.yml`, `.dockerignore`, `.devcontainer/`; gỡ gói `testcontainers` và `@testcontainers/*`; sửa script `package.json`, CI và README cho khớp (`pnpm dev`, `pnpm infra:check`).
3. **Hạ tầng local:** thêm `infra:check` (T00 mục 2.6) và khung rỗng `packages/test-infra`. Test tích hợp đang dùng Testcontainers: đánh dấu và chuyển sang `@app/test-infra` khi T01 có gói này; liệt kê trong báo cáo, không xóa test.
4. **Zalo -> Facebook:** đổi `packages/zalo` thành `packages/meta` (`git mv`), module `zalo` thành `meta`; thay hợp đồng `zalo.ts` bằng `meta.ts` đúng mục 6 ngữ cảnh chung, kênh `Notifier` là `'messenger'`; cập nhật quy tắc ESLint, `tsconfig`, `pnpm-workspace`, bảng tên import trong tài liệu.
5. **Biến môi trường:** trong `.env.example` và schema zod, bỏ mọi `ZALO_*`, thêm biến Meta và biến hạ tầng ở mục 3b và 7. **Không đọc, in hay sửa `.env`/`.env.local` của chủ dự án**; chỉ liệt kê tên biến họ cần thêm/bỏ.
6. **Schema:** nếu `0001_init.sql` chưa chạy ở nơi nào có dữ liệu cần giữ, thay nội dung bằng `schema.sql` mới. Nếu đã có, **dừng và hỏi teamlead** (sẽ cần migration chuyển đổi). Không tự xóa database nào.

## 3. Tiêu chí hoàn thành (DoD)
- [ ] Hai lệnh ở mục 2.1 không còn kết quả, trừ câu quy định "không dùng Docker" trong tài liệu và danh sách test chờ chuyển ở mục 2.3.
- [ ] `pnpm-lock.yaml` không còn `testcontainers`.
- [ ] `pnpm install && pnpm build && pnpm lint && pnpm typecheck && pnpm test` xanh (test chờ chuyển được `skip` có ghi lý do).
- [ ] `pnpm infra:check` chạy được trên máy của chủ dự án.

## 4. Không làm
Không viết logic Messenger (T10). Không đổi mã nghiệp vụ T02 và các module đã nghiệm thu, ngoài phần nối tên. Không chạm Postgres/Redis của máy ngoài việc kết nối kiểm tra.

## 5. Báo cáo
Theo mẫu chung, thêm: danh sách file đã xóa/đổi tên, tên biến môi trường chủ dự án cần cập nhật, các test chờ chuyển.
