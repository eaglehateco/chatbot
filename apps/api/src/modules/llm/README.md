# `apps/api/src/modules/llm` & `@app/llm`

Lớp kết nối nhà cung cấp AI (LLM Adapter) độc lập với bộ não Orchestrator (T08). Toàn bộ logic lõi nằm ở `packages/llm` (`@app/llm`) để cả `apps/api` và `apps/worker` dùng chung; `apps/api/src/modules/llm` chỉ là lớp bọc NestJS mỏng cung cấp token `LLM_ROUTER` và `EMBEDDING_PROVIDER`.

## Cách gọi (T08, T09)

```ts
const llm = router.forSite(site.llm_config, site.site_key);
const result = await llm.generate(
  {
    system,
    messages,
    tools,
    responseSchema,
    temperature: llm.config.temperature,
    maxOutputTokens: llm.config.max_output_tokens,
    signal,
  },
  { deadlineAt },
);
```

- **Luôn truyền `deadlineAt`** (epoch ms, từ `OrchestratorInput.deadlineAt`), cùng một giá trị cho mọi lượt gọi của một tin nhắn. `AbortSignal` không cho biết còn bao nhiêu thời gian: thiếu `deadlineAt` thì mỗi lần gọi được coi là còn đủ 18 giây, quy tắc "không gọi khi còn dưới 1,5 giây" mất tác dụng và log có cảnh báo `LLM call without deadlineAt`.
- **`temperature` và `maxOutputTokens`** phải lấy từ `llm.config`; giá trị trong `sites.llm_config` không tự áp dụng.
- **Lượt thứ hai sau tool call:** thêm `{ role: 'assistant', content: result.text ?? '', toolCalls: result.toolCalls }`, rồi mỗi kết quả là `{ role: 'tool', toolCallId, toolName, content }`. Giữ nguyên `toolCalls`: thiếu `providerSignature` thì Gemini 3+ trả HTTP 400.

## Thêm nhà cung cấp AI mới trong 4 bước (không sửa mã lõi Orchestrator)

### Bước 1: Viết lớp cài đặt `LLMProvider`

Tạo tệp mới trong `packages/llm/src/<provider>-provider.ts` cài đặt đúng interface `LLMProvider` từ `@app/shared-types`:

- Đọc API key từ tham số cấu hình (lấy từ biến môi trường, **không** lưu trong DB, **không** log).
- Ánh xạ `LLMRequest` (`system`, `messages`, `tools`, `responseSchema`, `temperature`, `maxOutputTokens`, `signal`).
- Tắt toàn bộ công cụ tìm kiếm web/nội trang của nhà cung cấp.
- Kết hợp `req.signal` với `AbortSignal.timeout(perCallTimeoutMs)` bằng `AbortSignal.any`.
- Ánh xạ lỗi về `LLMError` (`RATE_LIMIT`, `UPSTREAM`, `TIMEOUT`, `BLOCKED`, `BAD_RESPONSE`, `ABORTED`) hoặc `LlmConfigError` khi xác thực thất bại. Kiểm tra mã lỗi thật của nhà cung cấp: ngoài 401/403, Gemini trả HTTP 400 `API_KEY_INVALID` khi key sai (xem `gemini-errors.ts`).
- Ánh xạ `LLMMessage.toolCalls` và `toolCallId` trong lịch sử. Nếu nhà cung cấp trả mã phải gửi lại kèm tool call (như `thoughtSignature` của Gemini), lưu vào `LLMToolCall.providerSignature` và gửi lại nguyên vẹn.
- Tính cả token suy luận vào `usage.tokensOut`; phản hồi bị cắt giữa JSON phải là `BAD_RESPONSE`.

### Bước 2: Đăng ký vào `LlmRegistry`

Trong `packages/llm/src/factory.ts` (`createLlmRouter`), đăng ký factory mới khi khóa môi trường tương ứng tồn tại:

```ts
registry.register(
  'openai',
  ({ model, perCallTimeoutMs }) =>
    new OpenAiProvider({ apiKey: config.openaiApiKey!, model, perCallTimeoutMs, logger }),
);
```

### Bước 3: Khai báo cấu hình theo site (`sites.llm_config`)

Không cần sửa mã Orchestrator hay deploy lại logic; chỉ cập nhật JSON `sites.llm_config` trong PostgreSQL:

```json
{
  "primary": { "provider": "gemini", "model": "<ten-model-gemini>" },
  "fallback": { "provider": "openai", "model": "<ten-model-openai>" },
  "temperature": 0.2,
  "max_output_tokens": 700,
  "per_call_timeout_ms": 10000
}
```

### Bước 4: Thêm bộ test hợp đồng với HTTP server giả

Thêm tệp `packages/llm/src/__tests__/<provider>-provider.test.ts` dùng `node:http` (`createServer`) kiểm chứng:

- Ánh xạ đúng `system`, `messages`, `tools`, `responseSchema`, và **không** gửi công cụ web search.
- Parse đúng phản hồi text, `toolCalls`, và `usage` (có ước lượng khi thiếu).
- Vòng tool call: gửi lại đúng `toolCalls`, `providerSignature` và kết quả công cụ.
- Ánh xạ lỗi 429, 5xx, 401/403, key sai, 400, phản hồi bị chặn (`BLOCKED`), JSON hỏng (`BAD_RESPONSE`).
- Tôn trọng `AbortSignal` (đóng socket khi hủy sớm).
