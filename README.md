# Chatbox AI Tư Vấn Bất Động Sản

Monorepo TypeScript (pnpm workspace) cho hệ thống Chatbox AI tư vấn bất động sản nhúng website và chuyển CSKH qua Facebook Messenger.

> **Hạ tầng cục bộ:** Dự án **không dùng Docker**. PostgreSQL (>= 16 + `pgvector >= 0.7`, `unaccent`, `pg_trgm`, `pgcrypto`) và Redis (>= 7) chạy trực tiếp trên máy cục bộ.

## Chạy nhanh trong 5 lệnh

```bash
# 1. Cài đặt dependencies (yêu cầu Node >= 20, pnpm >= 9)
pnpm install

# 2. Tạo file môi trường cục bộ từ mẫu (KHÔNG commit .env.local)
cp .env.example .env.local

# 3. Kiểm tra PostgreSQL & Redis cục bộ
pnpm infra:check

# 4. Kiểm tra chất lượng toàn repo (lint, typecheck, test, build)
pnpm lint && pnpm typecheck && pnpm test && pnpm build

# 5. Chạy đồng thời API (127.0.0.1:3000), Worker (127.0.0.1:3001) và Widget dev (127.0.0.1:5173)
pnpm dev
```

## Danh sách package và đường dẫn import

| Package             | Thư mục                 | Mục đích                                                            | Nhiệm vụ sở hữu              |
| ------------------- | ----------------------- | ------------------------------------------------------------------- | ---------------------------- |
| `@app/shared-types` | `packages/shared-types` | Hợp đồng TS, hằng số, câu mẫu cố định, Zod schemas                  | T00 (các agent khác chỉ đọc) |
| `@app/core-utils`   | `packages/core-utils`   | Crypto AES-GCM, HMAC, PII mask, định dạng VN, FakeEmbedding         | T02                          |
| `@app/llm`          | `packages/llm`          | `LLMProvider`, Gemini, Resilient, Fake                              | T07                          |
| `@app/meta`         | `packages/meta`         | `MessengerClient`, PageTokenService, webhook signature, parser      | T10                          |
| `@app/handoff`      | `packages/handoff`      | `HandoffService`, ticket repository, nhận/đóng nguyên tử            | T10                          |
| `@app/test-infra`   | `packages/test-infra`   | Helper DB/Redis cục bộ & TCP proxy cho test (chỉ `devDependencies`) | T01                          |
| `@app/api`          | `apps/api`              | NestJS + Fastify API server                                         | T00 / T05-T10 / T13          |
| `@app/worker`       | `apps/worker`           | NestJS standalone worker                                            | T00 / T04 / T11 / T13        |
| `@app/widget`       | `apps/widget`           | Preact + Vite nhúng Shadow DOM (`dist/chat.js`)                     | T00 / T12                    |

Ví dụ import hợp đồng dùng chung (luôn import từ root package, không import đường dẫn sâu):

```ts
import {
  AppError,
  HANDOFF_REPLY,
  LeadRequestSchema,
  LlmOutputSchema,
  type Orchestrator,
  type RetrievalService,
  type HandoffService,
} from '@app/shared-types';
```

## Kiểm chứng quy tắc phụ thuộc bằng ESLint

Quy tắc phụ thuộc giữa các package được ép cứng trong `eslint.config.mjs` (và kiểm thử tự động trong `packages/shared-types/src/dependency-rules.test.ts`). Ví dụ nếu thêm dòng sau vào `packages/llm/src/index.ts`:

```ts
import '@app/meta'; // LỖI ESLint: Domain packages không được phụ thuộc lẫn nhau
```

hoặc thêm `import '@app/worker'` trong `apps/api/src/main.ts`, lệnh `pnpm lint` sẽ **thất bại** ngay lập tức.

## Tài liệu liên quan

- [Kiến trúc & Quy tắc phụ thuộc](docs/ARCHITECTURE.md)
- [Quy trình đóng góp & DoD](CONTRIBUTING.md)
