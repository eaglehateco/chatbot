# T15 - DevOps: CI/CD, triển khai, sao lưu/khôi phục, runbook

**Vai trò:** Kỹ sư DevOps.
**Phụ thuộc:** T00 (khung repo, script `pnpm dev`, `infra:check`). Làm song song, hoàn thiện khi các module khác có mặt.
**Sở hữu:** `.github/workflows/`, `ops/` (trừ `ops/monitoring` của T13 và `ops/postgres` của T01), `docs/runbook.md`, `docs/deploy.md`.
**Đọc thêm:** tài liệu `design_doc\03_design_system.md`  mục 13; tài liệu `design_doc\02_design_db.md`  mục 8.4; tài liệu `design_doc\01_plan.md`  mục 8, 9.

## 1. Mục tiêu
Từ mã nguồn đến chạy thật **lặp lại được, an toàn, quay lui được**: pipeline CI/CD đầy đủ, môi trường staging/production chạy **trực tiếp trên máy chủ Linux bằng systemd + Nginx**, bí mật quản lý đúng, sao lưu và **đã diễn tập khôi phục**, và runbook đủ cho người trực xử lý sự cố.

## 2. Việc cần làm
### 2.1 CI (mỗi pull request)
`ci.yml`: cache pnpm; `lint`, `typecheck`, test đơn vị; test tích hợp (`@app/test-infra`; trên CI cài Postgres 16 + pgvector (gói `postgresql-16-pgvector` từ kho PGDG) và Redis 7 trực tiếp bằng `apt` trên runner Ubuntu, hoặc dùng runner tự lưu trữ có sẵn dịch vụ; cùng biến `LOCAL_PG_SUPERUSER_URL`/`TEST_REDIS_URL`; chạy song song có giới hạn, nêu thời gian); build mọi package/app; `pnpm size` widget; kiểm tra migration (chạy `db:migrate` trên DB trống + chạy lại); kiểm tra `schema.sql` không lệch migration (script so sánh dump sau migrate với tệp tham chiếu hoặc kiểm tra cấu trúc quan trọng).
`security.yml`: `gitleaks` (toàn lịch sử PR), `pnpm audit --prod` (fail ở mức high+), Trivy quét filesystem/lockfile (fail ở high+/có bản vá), kiểm tra giấy phép (tùy chọn), `shellcheck` cho script `ops/scripts/*.sh`. Báo cáo nằm trong artifact.
Yêu cầu bảo vệ nhánh `main`: PR + review + CI xanh (viết trong `docs/deploy.md` hướng dẫn cấu hình, không tự cấu hình GitHub).

### 2.2 Build và phát hành (`release.yml`, khi hợp nhất vào `main` / gắn tag)
- Đóng gói **bản phát hành dạng tarball** `chatbox-<vX.Y.Z>-<sha7>.tar.gz`: với `api` và `worker` dùng `pnpm --filter <app> deploy --prod` (chỉ phụ thuộc production) + mã đã build + `db/migrations`; kèm file `SHA256SUMS` (tùy chọn chữ ký `minisign`/`gpg`). Đính vào GitHub Release hoặc artifact; quét Trivy filesystem trước khi phát hành.
- Widget: build `chat.<hash>.js` + `chat.js` (loader), đưa lên kho tĩnh/CDN hoặc thư mục tĩnh do Nginx phục vụ (`ops/scripts/publish-widget.sh` mẫu), header cache: file hash cache 1 năm `immutable`; `chat.js` cache 5 phút. Ghi `widget-manifest.json`.
- Sinh SBOM (syft, quét thư mục) và đính kèm bản phát hành (tùy chọn).

### 2.3 Triển khai trên máy chủ Linux (systemd + Nginx; staging và production là hai thư mục/cổng riêng)
- **Điều kiện máy chủ:** Linux có systemd (khuyến nghị Ubuntu LTS), Node 20 LTS, Nginx, **PostgreSQL và Redis đã cài sẵn** (mục 3b ngữ cảnh chung; `infra:check` phải qua). Không dựng Postgres/Redis mới. Staging và production dùng **DB và chỉ số Redis khác nhau** (`chatbox_staging`/`chatbox_prod`, tiền tố khóa khác nhau).
- **Bố cục:** `/opt/chatbox/releases/<tag>/` (mỗi bản một thư mục), `/opt/chatbox/current` (symlink tới bản đang chạy), người dùng hệ thống `chatbox` (không shell, không sudo), tệp môi trường `/etc/chatbox/<env>.env` (quyền `0640 root:chatbox`) hoặc giải mã SOPS vào `/run/chatbox/` (tmpfs) khi khởi động (mục 2.4).
- **systemd** (`ops/systemd/`): `chatbox-api@.service` (mẫu; mỗi instance là một cổng `127.0.0.1:%i`, chạy ít nhất 3001 và 3002), `chatbox-worker@.service` (>= 2 instance), `chatbox-widget-publish` (tùy chọn). Mỗi unit: `User=chatbox`, `Restart=always`, `RestartSec=2`, `WorkingDirectory=/opt/chatbox/current/<app>`, `EnvironmentFile`, `TimeoutStopSec=60` (worker tắt êm >= 30 giây), `MemoryMax`/`CPUQuota`, và gia cố: `NoNewPrivileges=yes`, `ProtectSystem=strict`, `ProtectHome=yes`, `PrivateTmp=yes`, `ReadWritePaths=` tối thiểu, `RestrictAddressFamilies`, `CapabilityBoundingSet=`. Mục tiêu `systemd-analyze security` không ở mức UNSAFE.
- **Nginx** (`ops/nginx/`): TLS (certbot/Let's Encrypt hoặc chứng chỉ có sẵn, tự gia hạn, cảnh báo < 14 ngày), `upstream api` gồm các instance `127.0.0.1:3001/3002` (`max_fails`, `proxy_next_upstream error timeout http_502 http_503` cho phép rolling), `proxy_buffering off` cho `/v1/chat/messages` (SSE), `proxy_read_timeout` >= 60s, giới hạn body, `X-Forwarded-*`, `limit_req` thô, **chỉ** chuyển `/v1/*` và `/webhooks/meta`; `/metrics`, `/healthz`, `/readyz` chỉ `allow 127.0.0.1`/mạng nội bộ.
- **Mạng:** firewall (`ufw`/`nftables`) chỉ mở 22 (giới hạn nguồn nếu được), 80, 443; Postgres/Redis/api/worker/Prometheus chỉ lắng nghe `127.0.0.1` (kiểm bằng `ss -ltnp`). PgBouncer (tùy chọn, cài bằng gói hệ điều hành, transaction pooling): lưu ý `SET LOCAL`/advisory lock; worker dùng kết nối trực tiếp.
- **Giám sát:** Prometheus, Alertmanager (T13 -> email/Telegram), Grafana (tùy chọn) cài bằng gói hệ điều hành hoặc bản nhị phân chính thức chạy bằng systemd; cấu hình lấy từ `ops/monitoring` (T13). `node_exporter` và `postgres_exporter`/`redis_exporter` (tùy chọn). Nhật ký: `journalctl -u 'chatbox-*'`, `logrotate`/giới hạn `journald`; Loki tùy chọn.
- **Triển khai không gián đoạn:** `ops/scripts/deploy.sh <tag>` (chạy bằng user có `sudo systemctl` giới hạn cho `chatbox-*`): (1) kiểm tra sao lưu gần nhất < 24 giờ, (2) tải bản phát hành, **kiểm `SHA256SUMS`**, giải nén vào `releases/<tag>`, (3) chạy migration bằng role migrate từ chính bản mới (migration **tương thích ngược một phiên bản**), (4) đổi symlink `current`, (5) khởi động lại api **từng instance một** (`systemctl restart chatbox-api@3001`, chờ `readyz` 200 rồi mới sang instance kế), (6) khởi động lại worker (tắt êm), (7) smoke test (`eval:smoke` rút gọn hoặc script curl), (8) nếu thất bại tự **quay lui** (`rollback.sh`). Có `--dry-run`. Giữ 5 bản phát hành gần nhất.
- `ops/scripts/rollback.sh <tag-trước>` (đổi symlink + khởi động lại như trên); **không** quay lại schema (đã thiết kế tương thích) — mô tả khi nào cần khôi phục từ sao lưu.
- `ops/scripts/bootstrap-prod-db.sh` gọi `pnpm infra:bootstrap` (cần tài khoản quản trị tạm thời, không lưu mật khẩu). Sao lưu (`pg_dump`/pgBackRest) dùng công cụ có sẵn trên máy chủ; kiểm tra phiên bản client >= server.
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
Mỗi mục: **Triệu chứng -> Kiểm tra -> Xử lý -> Xác nhận -> Báo cáo**, ngôn ngữ ngắn gọn cho người trực không phải tác giả. Tối thiểu: (1) khách phản ánh chat chậm/không trả lời; (2) Gemini lỗi/hết hạn mức/ngắt mạch mở; (3) Messenger gửi lỗi/Page token không hợp lệ (cách cấp lại token, `pnpm meta:set-token`; kiểm tra quyền `pages_messaging` và vai trò nhân viên trên Page); (4) không có nhân viên nào còn cửa sổ 24 giờ; (5) ticket tồn đọng/leo thang; (6) outbox tồn đọng/`dead` (xem, sửa, đặt lại); (7) embedding `failed`; (8) DB đầy đĩa/chậm/kết nối cạn; (9) Redis ngừng; (10) triển khai thất bại -> quay lui; (11) tấn công/spam (chặn IP, tạm tắt site); (12) nghi lộ bí mật (xoay khóa JWT/mã hóa/Meta (App Secret, Page token)/Gemini); (13) khôi phục DB từ sao lưu; (14) yêu cầu xóa dữ liệu khách; (15) hết hạn chứng chỉ TLS; (16) bật/tắt khẩn cấp. Kèm bảng liên hệ/phân công (để trống tên) và mức nghiêm trọng -> thời gian phản hồi (SLA đề xuất tài liệu `design_doc\01_plan.md`  mục 9.2).

## 3. Test / kiểm chứng bắt buộc
- CI chạy thật trên nhánh thử: các job xanh; cố tình commit bí mật giả -> `gitleaks` **fail**; thêm thư viện có lỗ hổng giả lập -> Trivy/audit fail (chứng minh cổng hoạt động; ghi ảnh/log vào báo cáo).
- Cài staging trên máy Linux sạch theo `docs/deploy.md`: mọi unit `active (running)`; chỉ cổng 22/80/443 mở ra ngoài (kiểm bằng `nmap`/`ss -ltnp`); Postgres/Redis chỉ `127.0.0.1`; `curl` công khai tới `/metrics` -> 404/403.
- `deploy.sh` thành công; `deploy.sh` với bản phát hành cố tình hỏng (ví dụ cố ý làm `readyz` trả 503) -> smoke thất bại -> **tự quay lui** (ghi log chứng minh).
- Rolling restart khi đang chạy k6 nhẹ (5 VU): không có lỗi 5xx kéo dài > 5 giây (cho phép lỗi chuyển kết nối nhỏ; đo và ghi nhận).
- SSE qua proxy: nhận `delta` theo thời gian thực (không bị đệm) — kiểm tra bằng client có đánh dấu thời gian.
- Diễn tập khôi phục thành công, có số RTO/RPO.
- `check-env` bắt được biến thiếu trong `.example`.
- Kill-switch hoạt động (chat ngừng trong < 1 phút), bật lại được.
- Kiểm tra cấu hình cảnh báo gửi tới kênh (gửi cảnh báo thử).

## 4. Tiêu chí hoàn thành (DoD)
- [ ] Mọi mục 3 có bằng chứng (log/ảnh/số đo) trong báo cáo.
- [ ] Một người **chưa từng làm dự án** làm theo `docs/deploy.md` dựng được staging trong < 60 phút (nhờ người thứ hai thử nếu có thể; ghi lại).
- [ ] Không bí mật rõ trong repo/bản phát hành/log CI; không cổng DB/Redis public; CI có bước **fail** nếu repo xuất hiện `Dockerfile`, `docker-compose*`, `.devcontainer` hoặc phụ thuộc `testcontainers`.
- [ ] Runbook đủ 16 mục; `docs/deploy.md` có sơ đồ mạng và bảng cổng.
- [ ] Báo cáo diễn tập khôi phục.

## 5. Không làm
Không đổi mã ứng dụng (chỉ cấu hình/script/unit systemd/Nginx). Không đặt khóa thật vào repo. Không mở cổng DB. Không triển khai từ nhánh/`latest`: luôn một tag phát hành cụ thể.

## 6. Cạm bẫy
- Migration phá vỡ tương thích ngược khiến rollback hỏng.
- Proxy đệm SSE.
- PgBouncer ở chế độ transaction làm hỏng `pg_advisory_lock` kiểu session: ghi chú, dùng kết nối trực tiếp cho worker khi cần khóa.
- Sao lưu "chạy" nhưng chưa từng khôi phục thử.
- Dịch vụ lắng nghe `0.0.0.0` thay vì `127.0.0.1` (api/Redis/Postgres/Prometheus) hoặc firewall chưa bật.
- Quên `TimeoutStopSec` đủ dài cho worker tắt êm (>= 30 giây), hoặc restart tất cả api cùng lúc.
- Đổi symlink `current` nhưng quên khởi động lại -> tiến trình cũ vẫn chạy mã cũ.
- Tệp môi trường để quyền đọc cho mọi người.

## 7. Báo cáo & dừng hỏi
Theo mẫu chung; dừng hỏi nếu cần chọn nhà cung cấp hạ tầng/CDN/kho lưu trữ sao lưu (cần quyết định của chủ dự án). Thêm: sơ đồ triển khai, bảng bí mật, số đo RTO/RPO.
