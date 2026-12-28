# Giả định & Tài liệu tham chiếu kỹ thuật — T07 (LLM Adapter & Gemini)

Cập nhật: 28/12/2026

## 1. Giao thức kết nối & Tài liệu chính thức tham chiếu

- **Lựa chọn giao thức:** Gọi trực tiếp **Google Gemini REST API `v1beta`** (`https://generativelanguage.googleapis.com/v1beta`) bằng `fetch` tích hợp sẵn của Node.js 20 LTS (không kéo thêm SDK nặng, đồng nhất nguyên tắc tối giản thư viện của `01_SHARED_CONTEXT.md` mục 3).
  - _Ghi chú về SDK chính thức hiện hành:_ Google đã chuyển sang SDK thống nhất `@google/genai` (thay thế gói cũ `@google/generative-ai`). Tuy nhiên gọi trực tiếp REST `v1beta` cho phép kiểm soát tuyệt đối `AbortSignal.any` (đóng socket TCP tức thì khi quá hạn), gửi khóa API qua header `x-goog-api-key` (không nằm trên URL), và kiểm thử hợp đồng thuần bằng `node:http` (`createServer`).
- **Tài liệu tham chiếu chính thức:**
  - Gemini API Overview & REST Reference: `https://ai.google.dev/api/generate-content`
  - Gemini Structured Output (`responseMimeType`, `responseSchema`): `https://ai.google.dev/gemini-api/docs/structured-output`
  - Gemini Function Calling (`functionDeclarations`, `functionResponse`): `https://ai.google.dev/gemini-api/docs/function-calling`
  - Gemini Embeddings (`batchEmbedContents`, `outputDimensionality`, `taskType`): `https://ai.google.dev/api/embeddings` & `https://ai.google.dev/gemini-api/docs/embeddings`
- **Xác thực:** Khóa `GEMINI_API_KEY` gửi duy nhất trong HTTP header `x-goog-api-key`, tuyệt đối không đặt trong query string `?key=...` để tránh lộ vào log proxy/ứng dụng.
- **Tên model không đóng cứng:** Model generate lấy từ `sites.llm_config`, model embedding lấy từ biến môi trường `EMBEDDING_MODEL` (`sites.llm_config.embedding` có trong schema nhưng chưa được dùng). Giá trị rỗng hoặc `__SET_ME__` bị từ chối bằng `LlmConfigError`.
- **Key sai trả HTTP 400, không phải 401** (kiểm chứng thực tế 28/12/2026: `INVALID_ARGUMENT` / `API_KEY_INVALID`), được ánh xạ thành `LlmConfigError`.
- **Chữ ký suy luận:** Gemini 3+ trả HTTP 400 nếu `functionCall` trong lịch sử thiếu `thoughtSignature` (kiểm chứng với `gemini-3.5-flash-lite`). Tài liệu: `https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures`.

## 2. Tắt công cụ nội trang (Zero Web Grounding / Zero Code Execution)

- Trong Gemini REST API `v1beta`, các công cụ nội trang (`googleSearch`, `googleSearchRetrieval`, `codeExecution`, `urlContext`) là chế độ chọn bật (opt-in) trong mảng `tools`.
- `GeminiProvider` chỉ điền `{ functionDeclarations: [...] }` khi `LLMRequest.tools` có phần tử, và bỏ hoàn toàn trường `tools` khi không có công cụ đọc do Orchestrator khai báo. Đã có unit test xác minh payload gửi đi không bao giờ chứa các khóa công cụ nội trang này.

## 3. Đầu ra có cấu trúc (Structured Output) & Cờ dự phòng

- Khi `LLMRequest.responseSchema` được truyền và **không** đi kèm `tools`, `GeminiProvider` gửi `generationConfig.responseMimeType = "application/json"` và `generationConfig.responseSchema` đã được làm sạch (`sanitizeSchemaForGemini`: loại bỏ `additionalProperties`, `$schema`, `$id` vì tập con OpenAPI Schema của Gemini thường từ chối các từ khóa này).
- Chế độ JSON trong prompt (chèn JSON Schema vào `systemInstruction`, gắn `usedPromptJsonFallback: true`) được dùng khi:
  - Lượt gọi có cả `tools` lẫn `responseSchema`: **luôn** dùng chế độ này, bất kể cờ `fallbackToPromptJson`.
  - Gemini trả HTTP 400 từ chối `responseSchema`: gọi lại một lần, chỉ khi `fallbackToPromptJson = true` (mặc định).
- Đã kiểm chứng với `gemini-3.5-flash-lite` (28/12/2026): schema Phụ lục B được chấp nhận trực tiếp; 5 công cụ của T05 kèm schema này trả JSON hợp lệ. Trong cả hai chế độ, Orchestrator (T08) vẫn phải parse và xác thực bằng `LlmOutputSchema` (zod).

## 4. Cài đặt an toàn (Safety Settings)

- Mặc định áp dụng 4 nhóm chuẩn (`HARM_CATEGORY_HARASSMENT`, `HARM_CATEGORY_HATE_SPEECH`, `HARM_CATEGORY_SEXUALLY_EXPLICIT`, `HARM_CATEGORY_DANGEROUS_CONTENT`) ở mức `BLOCK_MEDIUM_AND_ABOVE`.
- Phản hồi có `promptFeedback.blockReason` hoặc `candidate.finishReason` thuộc `['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII']` được ánh xạ sang `LLMError('BLOCKED', false)` (không retry, không làm mở circuit breaker).

## 5. Embedding 768 chiều, `taskType` và chuẩn hóa L2

- **Số chiều:** Gửi `outputDimensionality: 768` trong từng phần tử `requests[]` của `:batchEmbedContents` (khớp cột `knowledge_chunks.embedding vector(768)` trong `schema.sql`), kiểm tra nghiêm ngặt độ dài đúng 768 và mọi giá trị hữu hạn.
- **Chuẩn hóa L2 (`normalizeL2 = true` mặc định):** Theo tài liệu Google, model `gemini-embedding-001` khi cắt từ 3072 xuống 768 chiều **không** tự chuẩn hóa sẵn nên cần chuẩn hóa L2 để khoảng cách cosine (`<=>` trong pgvector) chính xác; còn model mới hơn như `gemini-embedding-2` đã tự chuẩn hóa sẵn thì chuẩn hóa L2 thêm một lần là phép biến đổi bất biến (idempotent, không làm sai lệch vector). Vì vậy chuẩn hóa L2 mặc định an toàn cho mọi dòng model embedding của Gemini.
- **`taskType` (`sendTaskType = true` mặc định):** `RETRIEVAL_DOCUMENT` cho worker lập chỉ mục, `RETRIEVAL_QUERY` cho API (đặt sẵn trong `LlmModule`). `gemini-embedding-2` nhận trường này nhưng **bỏ qua** (kiểm chứng: hai loại cho cùng một vector); khi dùng model đó, đặt `EMBEDDING_SEND_TASK_TYPE=false`. Muốn phân biệt truy vấn/tài liệu với model đó phải ghi chỉ dẫn vào văn bản, hiện chưa cài đặt.

## 6. Ước lượng `usage` khi thiếu `usageMetadata`

- Nếu phản hồi Gemini không trả `usageMetadata.promptTokenCount` hoặc `candidatesTokenCount`, `GeminiProvider` ước lượng `Math.ceil(chars / 4)` và đánh dấu `usageEstimated: true` trên kết quả & sự kiện `MetricsSink`.
- `thoughtsTokenCount` (token suy luận) nằm ngoài `candidatesTokenCount` nên được cộng vào `tokensOut`. Model suy luận nhiều có thể dùng hết trần 700 token trước khi trả lời xong; theo dõi log `Gemini output truncated at maxOutputTokens` khi chọn model.
