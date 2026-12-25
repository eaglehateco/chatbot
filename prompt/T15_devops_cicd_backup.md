# T15 - DevOps: CI/CD, triển khai, sao lưu/khôi phục, runbook

**Vai trò:** Kỹ sư DevOps.
**Phụ thuộc:** T00 (khung repo, Dockerfile cơ bản). Làm song song, hoàn thiện khi các module khác có mặt.
**Sở hữu:** `.github/workflows/`, `ops/` (trừ `ops/monitoring` của T13 và `ops/postgres` của T01), `docs/runbook.md`, `docs/deploy.md`.
**Đọc thêm:** tài liệu 03 mục 13; tài liệu 02 mục 8.4; tài liệu 01 mục 8, 9.

## 1. Mục tiêu
Từ mã nguồn đến chạy thật **lặp lại được, an toàn, quay lui được**: pipeline CI/CD đầy đủ, môi trường staging/production dựng bằng Docker Compose, bí mật quản lý đúng, sao lưu và **đã diễn tập khôi phục**, và runbook đủ cho người trực xử lý sự cố.

## 2. Việc cần làm
### 2.1 CI (mỗi pull request)
`ci.yml`: cache pnpm; `lint`, `typecheck`, test đơn vị; test tích hợp (Testcontainers; chạy song song có giới hạn, nêu thời gian); build mọi package/app; `pnpm size` widget; kiểm tra migration (chạy `db:migrate` trên DB trống + chạy lại); kiểm tra `schema.sql` không lệch migration (script so sánh dump sau migrate với tệp tham chiếu hoặc kiểm tra cấu trúc quan trọng).
`security.yml`: `gitleaks` (toàn lịch sử PR), `pnpm audit --prod` (fail ở mức high+), Trivy quét filesystem và image (fail ở high+/có bản vá), kiểm tra giấy phép (tùy chọn), `hadolint` Dockerfile. Báo cáo nằm trong artifact.
Yêu cầu bảo vệ nhánh `main`: PR + review + CI xanh (viết trong `docs/deploy.md` hướng dẫn cấu hình, không tự cấu hình GitHub).

### 2.2 Build và phát hành (`release.yml`, khi hợp nhất vào `main` / gắn tag)
- Build image `api`, `worker` (Dockerfile nhiều tầng, user không phải root, `NODE_ENV=production`, chỉ phụ thuộc production, HEALTHCHECK, `read_only` rootfs nếu chạy được kèm `tmpfs`), gắn tag `sha-<7>` + `vX.Y.Z`; quét Trivy trước khi đẩy; đẩy lên registry cấu hình qua secret.
- Widget: build `chat.<hash>.js` + `chat.js` (loader), đẩy lên kho tĩnh/CDN (cấu hình qua secret; mặc định xuất ra artifact + script `ops/scripts/publish-widget.sh` mẫu), header cache: file hash cache 1 năm `immutable`; `chat.js` cache 5 phút. Ghi `widget-manifest.json`.
- Sinh SBOM (syft) và đính kèm bản phát hành (tùy chọn).

### 2.3 Triển khai (Docker Compose, 2 môi trường)
- `ops/compose/docker-compose.prod.yml` + `docker-compose.staging.yml`: dịch vụ `proxy` (Nginx hoặc Traefik, TLS Let's Encrypt/chứng chỉ có sẵn, `proxy_buffering off` cho đường SSE `/v1/chat/messages`, `proxy_read_timeout` >= 60s, giới hạn body, `X-Forwarded-*`, **chỉ** proxy chuyển `/v1/*` và `/webhooks/meta`; `/metrics`, `/healthz`, `/readyz` chỉ mạng nội bộ), `api` (>= 2 bản), `worker` (>= 2 bản), `postgres` (hoặc dùng DB ngoài: cấu hình qua biến), `pgbouncer` (transaction pooling; nhớ tương thích với `SET LOCAL`/advisory lock: ghi chú), `redis` (mật khẩu, `maxmemory-policy`, AOF), `prometheus`, `grafana`, `alertmanager` (nhận cảnh báo T13 -> email/Telegram), `loki`/`promtail` (tùy chọn).
- Mạng: mạng `internal` (không cổng ra ngoài) cho DB/Redis/metrics; chỉ `proxy` publish 80/443. Tài nguyên giới hạn (`cpus`, `mem_limit`), `restart: unless-stopped`, `healthcheck` mọi dịch vụ, `depends_on` có `condition: service_healthy`.
- **Triển khai không gián đoạn:** script `ops/scripts/deploy.sh <tag>`: (1) kiểm tra sao lưu gần nhất < 24 giờ, (2) kéo image, (3) chạy migration bằng một container một lần với role migrate (migration **tương thích ngược một phiên bản**), (4) cập nhật api theo kiểu rolling (hạ từng bản, chờ `readyz`), (5) cập nhật worker (tắt êm), (6) smoke test (`eval:smoke` rút gọn hoặc script curl), (7) tự **quay lui** (`rollback.sh`) nếu smoke thất bại. Có `--dry-run`.
- `ops/scripts/rollback.sh <tag-trước>`; hướng dẫn quay lui dữ liệu: **không** quay lại schema (đã thiết kế tương thích) — mô tả khi nào cần khôi phục từ sao lưu.
- **Công tắc khẩn cấp:** tài liệu và script `ops/scripts/kill-switch.sh <site_key|all> on|off` (đặt `sites.is_active` bằng role admin, xóa cache) kèm xác nhận hai bước.

### 2.4 Quản lý bí mật và cấu hình
- Môi trường: staging/production dùng **Vault** (khuyến nghị) hoặc **SOPS + age** cho MVP: mô tả cả hai trong `docs/deploy.md`; cài đặt **một** phương án làm mẫu hoàn chỉnh (SOPS: tệp `.sops.yaml`, `secrets.enc.yaml`, script giải mã vào `tmpfs` khi khởi động; **không** commit bí mật rõ). Danh sách bí mật và tần suất xoay: `docs/security/secrets-inventory.md`.
- `ops/env/*.example` cho từng môi trường (không giá trị thật). Kiểm tra tự động: mọi biến trong code (T00 `env.ts`) đều có trong `.example` (script `ops/scripts/check-env.ts`).
- Chứng chỉ TLS: tự động gia hạn, cảnh báo khi còn < 14 ngày.

### 2.5 Sao lưu và khôi phục PostgreSQL
- **WAL archiving + sao lưu cơ sở** bằng `pgBackRest` (hoặc WAL-G): sao lưu đầy đủ hằng đêm, vi sai mỗi 6 giờ (tùy), lưu trữ WAL liên tục -> khôi phục tại thời điểm (PITR). Lưu **ở máy/đối tượng lưu trữ khác** (S3 tương thích hoặc máy chủ khác), **mã hóa** phía máy khách, giữ 14 ngày + 3 bản hàng tháng (cấu hình được). Cấu hình trong `ops/backup/` kèm script khởi tạo (không chứa khóa thật).
- **Diễn tập khôi phục** (`ops/backup/restore-drill.sh`): dựng DB mới từ sao lưu, PITR về mốc chọn, chạy bộ kiểm tra (đếm bản ghi các bảng chính, `SELECT` các hàm, kiểm tra giải mã một cột `phone_enc` bằng khóa test, `search_units`/`hybrid_search` chạy), đo **RTO** và **RPO** thực tế. Mục tiêu: RPO < 15 phút, RTO < 2 giờ. Lưu kết quả vào `docs/reports/T15-restore-drill.md`.
- Giám sát sao lưu: cảnh báo khi sao lưu cuối cũ hơn 26 giờ hoặc WAL chậm; xuất chỉ số cho Prometheus (job kiểm tra đọc `pgbackrest info`).
- Sao lưu Redis **không bắt buộc** (cache/khóa/giới hạn); ghi rõ ảnh hưởng nếu mất. Sao lưu cấu hình/bí mật mã hóa riêng.
- Quy trình **xử lý dữ liệu đã xóa trong bản sao lưu** (liên quan quyền xóa dữ liệu): sau khi khôi phục từ sao lưu phải chạy lại danh sách `forgotten_customers` (hash) để ẩn danh lại — mô tả trong runbook (phối hợp T13: bảng/tệp danh sách lưu **hash**, không lưu SĐT).

### 2.6 Runbook (`docs/runbook.md`)
Mỗi mục: **Triệu chứng -> Kiểm tra -> Xử lý -> Xác nhận -> Báo cáo**, ngôn ngữ ngắn gọn cho người trực không phải tác giả. Tối thiểu: (1) khách phản ánh chat chậm/không trả lời; (2) Gemini lỗi/hết hạn mức/ngắt mạch mở; (3) Messenger gửi lỗi/Page token không hợp lệ (cách cấp lại token, `pnpm meta:set-token`; kiểm tra quyền `pages_messaging` và vai trò nhân viên trên Page); (4) không có nhân viên nào còn cửa sổ 24 giờ; (5) ticket tồn đọng/leo thang; (6) outbox tồn đọng/`dead` (xem, sửa, đặt lại); (7) embedding `failed`; (8) DB đầy đĩa/chậm/kết nối cạn; (9) Redis ngừng; (10) triển khai thất bại -> quay lui; (11) tấn công/spam (chặn IP, tạm tắt site); (12) nghi lộ bí mật (xoay khóa JWT/mã hóa/Meta (App Secret, Page token)/Gemini); (13) khôi phục DB từ sao lưu; (14) yêu cầu xóa dữ liệu khách; (15) hết hạn chứng chỉ TLS; (16) bật/tắt khẩn cấp. Kèm bảng liên hệ/phân công (để trống tên) và mức nghiêm trọng -> thời gian phản hồi (SLA đề xuất tài liệu 01 mục 9.2).

## 3. Test / kiểm chứng bắt buộc
- CI chạy thật trên nhánh thử: các job xanh; cố tình commit bí mật giả -> `gitleaks` **fail**; thêm thư viện có lỗ hổng giả lập/hoặc image cũ -> Trivy/audit fail (chứng minh cổng hoạt động; ghi ảnh/log vào báo cáo).
- `docker compose ... up` staging trên máy sạch: mọi dịch vụ `healthy`; chỉ cổng 80/443 mở ra ngoài (kiểm bằng `nmap`/`ss`); `curl` công khai tới `/metrics` -> 404/403.
- `deploy.sh` thành công; `deploy.sh` với image cố tình hỏng -> smoke thất bại -> **tự quay lui** (ghi log chứng minh).
- Rolling update khi đang chạy k6 nhẹ (5 VU): không có lỗi 5xx kéo dài > 5 giây (cho phép lỗi chuyển kết nối nhỏ; đo và ghi nhận).
- SSE qua proxy: nhận `delta` theo thời gian thực (không bị đệm) — kiểm tra bằng client có đánh dấu thời gian.
- Diễn tập khôi phục thành công, có số RTO/RPO.
- `check-env` bắt được biến thiếu trong `.example`.
- Kill-switch hoạt động (chat ngừng trong < 1 phút), bật lại được.
- Kiểm tra cấu hình cảnh báo gửi tới kênh (gửi cảnh báo thử).

## 4. Tiêu chí hoàn thành (DoD)
- [ ] Mọi mục 3 có bằng chứng (log/ảnh/số đo) trong báo cáo.
- [ ] Một người **chưa từng làm dự án** làm theo `docs/deploy.md` dựng được staging trong < 60 phút (nhờ người thứ hai thử nếu có thể; ghi lại).
- [ ] Không bí mật rõ trong repo/image/log CI; không cổng DB/Redis public.
- [ ] Runbook đủ 16 mục; `docs/deploy.md` có sơ đồ mạng và bảng cổng.
- [ ] Báo cáo diễn tập khôi phục.

## 5. Không làm
Không đổi mã ứng dụng (chỉ cấu hình/script/Dockerfile). Không đặt khóa thật vào repo. Không mở cổng DB. Không dùng `latest` làm tag triển khai.

## 6. Cạm bẫy
- Migration phá vỡ tương thích ngược khiến rollback hỏng.
- Proxy đệm SSE.
- PgBouncer ở chế độ transaction làm hỏng `pg_advisory_lock` kiểu session (T10 dùng làm dự phòng): ghi chú, dùng kết nối trực tiếp cho worker khi cần khóa.
- Sao lưu "chạy" nhưng chưa từng khôi phục thử.
- Docker publish cổng mặc định mở ra Internet (`0.0.0.0`) qua `ports:`.
- Quên `stop_grace_period` đủ dài cho worker tắt êm (>= 30 giây).

## 7. Báo cáo & dừng hỏi
Theo mẫu chung; dừng hỏi nếu cần chọn nhà cung cấp hạ tầng/registry/CDN/kho lưu trữ sao lưu (cần quyết định của chủ dự án). Thêm: sơ đồ triển khai, bảng bí mật, số đo RTO/RPO.
