# Kiến trúc hệ thống & Quy tắc phụ thuộc

## 1. Sơ đồ kiến trúc tổng quan

```text
  Website khách (<script chat.js>)                  Nhân viên trực (Facebook Messenger)
               │                                                     ▲
        HTTPS (REST + SSE)                                    Send API / Webhook
               ▼                                                     ▼
   ┌───────────────────────────┐                      ┌────────────────────────────┐
   │  apps/api (NestJS+Fastify)│                      │    Meta Graph API (Page)   │
   │  - health (/healthz,/ready)│                     └──────────────▲─────────────┘
   │  - widget / leads / chat  │                                     │
   │  - orchestrator / profile │                      ┌──────────────┴─────────────┐
   │  - retrieval / llm / meta │                      │  apps/worker (Standalone)  │
   └──────┬─────────────┬──────┘                      │  - outbox runner           │
          │             │                             │  - chunk / embed / notify  │
          ▼             ▼                             └──────┬──────────────┬──────┘
   ┌──────────────┐ ┌───────────┐                            │              │
   │  LLM Adapter │ │PostgreSQL │◄───────────────────────────┘              │
   │  (@app/llm)  │ │16+pgvector│                                           │
   └──────────────┘ └───────────┘           ┌───────────┐                   │
                          ▲                 │  Redis 7  │◄──────────────────┘
                          └─────────────────┤ (dev/test)│
                                            └───────────┘
```

Kênh báo nhân viên bật/tắt theo từng site: Facebook Messenger (Send API hoặc webhook trung gian) và Zalo Bot. Worker gửi tin đi; API nhận lệnh nhân viên qua `/webhooks/meta` và `/webhooks/zalo`. Xem [handoff-channels.md](handoff-channels.md).

## 2. Cấu trúc phân tầng và quy tắc phụ thuộc

```text
                    ┌──────────────────────┐
                    │  @app/shared-types   │  (không phụ thuộc package nội bộ nào)
                    └──────────▲───────────┘
                               │
                    ┌──────────┴───────────┐
                    │   @app/core-utils    │  (chỉ phụ thuộc @app/shared-types)
                    └──────────▲───────────┘
                               │
         ┌─────────────────────┼─────────────────────┐
         ▼                     ▼                     ▼
    ┌─────────┐          ┌──────────┐          ┌──────────────┐
    │@app/llm │          │@app/meta │          │@app/handoff  │  (KHÔNG phụ thuộc lẫn nhau)
    └────▲────┘          └────▲─────┘          └──────▲───────┘
         └────────────────────┼───────────────────────┘
                              │
              ┌───────────────┴───────────────┐
              ▼                               ▼
         ┌─────────┐                    ┌────────────┐
         │@app/api │   (KHÔNG import    │@app/worker │
         └─────────┘    lẫn nhau)       └────────────┘

  @app/zalo        -> cùng tầng và cùng quy tắc với @app/meta
  @app/widget      -> chỉ được phụ thuộc @app/shared-types
  @app/test-infra  -> CHỈ được dùng trong file test (*.test.ts / *.spec.ts)
```

### Quy tắc bắt buộc (ép bằng ESLint `no-restricted-imports` trong `eslint.config.mjs`)

1. `@app/shared-types`: không phụ thuộc bất kỳ `@app/*` nào khác.
2. `@app/core-utils`: chỉ phụ thuộc `@app/shared-types`.
3. `@app/llm`, `@app/meta`, `@app/zalo`, `@app/handoff`: chỉ phụ thuộc `@app/shared-types` và `@app/core-utils`; **cấm** import lẫn nhau. Điểm ghép nhiều package (ví dụ webhook dùng cả `meta` và `handoff`) đặt ở lớp bọc mỏng trong `apps/*`.
4. `apps/api`, `apps/worker`, `apps/widget`: **cấm** import lẫn nhau (cả qua tên package lẫn đường dẫn tương đối).
5. `apps/api/src/modules/*`: **cấm** import trực tiếp module anh em (`../<other-module>/*`); giao tiếp qua interface + `DI_TOKENS` trong `@app/shared-types`.
6. `@app/test-infra`: **cấm** import trong mã chạy thật (`devDependencies` / file test only).

## 3. Quyết định kỹ thuật về Module Format (CommonJS vs ESM)

- **`packages/*`, `apps/api`, `apps/worker`, `ops`:** biên dịch sang **`CommonJS`** (`module: "CommonJS"`, `moduleResolution: "Node"`, `target: "ES2022"`).
  - **Lý do:** NestJS v10 + `reflect-metadata` + decorator DI + Fastify hoạt động ổn định nhất trên CommonJS trong Node 20+, tránh lỗi bắt buộc hậu tố `.js` khi import tương đối ở chế độ `NodeNext` dễ gây xung đột giữa 17 sub-agent làm song song.
- **`apps/widget`:** override trong `apps/widget/tsconfig.json` sang `module: "ESNext"`, `moduleResolution: "Bundler"`, `jsxImportSource: "preact"` để Vite đóng gói ra duy nhất `dist/chat.js` (IIFE).

## 4. Cô lập hạ tầng cục bộ (Không dùng Docker)

- PostgreSQL local: chỉ thao tác DB có tiền tố `chatbox_` (`chatbox_dev`, `chatbox_test_*`, `chatbox_e2e`) và 4 role riêng biệt (`app_chat`, `app_worker`, `app_admin`, `app_report`).
- Redis local: mọi khóa dùng tiền tố `chatbox:`; tách biệt chỉ số DB `0` (dev), `15` (test), `14` (e2e).
- Kiểm tra môi trường trước khi làm việc bằng `pnpm infra:check`.
