/** Official operational constants (Section 7 of 01_SHARED_CONTEXT.md) */
export const CHAT_DEADLINE_MS = 18_000;
export const RETRIEVAL_MIN_SIMILARITY = 0.55;
export const RETRIEVAL_TOP_K = 8;
export const MAX_MESSAGE_CHARS = 1_000;
export const HISTORY_TURNS = 8;
export const JWT_TTL_SEC = 900;
export const HANDOFF_MERGE_WINDOW_MIN = 10;
export const HANDOFF_MAX_PER_CUSTOMER_PER_HOUR = 3;
export const MESSENGER_WINDOW_HOURS = 24;
export const MESSENGER_MIN_REMAINING_MIN = 5;

/** Isolation prefixes (Section 3b of 01_SHARED_CONTEXT.md) */
export const DB_NAME_PREFIX = 'chatbox_';
export const REDIS_KEY_PREFIX = 'chatbox:';
export const DEFAULT_META_GRAPH_BASE_URL = 'https://graph.facebook.com';
export const DEFAULT_ZALO_BOT_BASE_URL = 'https://bot-api.zaloplatforms.com';

/**
 * Fixed customer replies (canonical source of truth — T08 and T09 MUST import from here,
 * never redefine inline).
 */
export const HANDOFF_REPLY =
  'Thông tin này mình cần xác nhận với bộ phận chăm sóc khách hàng để đảm bảo chính xác. Mình đã chuyển câu hỏi của anh/chị, bên mình sẽ liên hệ lại qua thông tin anh/chị đã cung cấp trong thời gian sớm nhất.';

export const TIMEOUT_REPLY =
  'Mình cần thêm thời gian để kiểm tra thông tin này. Mình đã chuyển câu hỏi cho tư vấn viên, bên mình sẽ liên hệ lại với anh/chị sớm nhất.';

export const TECH_ERROR_REPLY =
  'Hiện hệ thống đang bận. Mình đã ghi nhận câu hỏi và chuyển cho tư vấn viên, bên mình sẽ liên hệ lại với anh/chị sớm nhất.';

export const HUMAN_REQUEST_REPLY =
  'Mình đã báo tư vấn viên, bên mình sẽ liên hệ với anh/chị qua thông tin đã đăng ký trong thời gian sớm nhất.';

export const OUT_OF_SCOPE_REPLY =
  'Mình chỉ hỗ trợ tư vấn về các dự án bất động sản của chúng tôi. Anh/chị đang quan tâm căn hộ nào, hoặc cần mình giúp tìm căn phù hợp ngân sách không ạ?';

/** Shared NestJS DI tokens so modules communicate strictly via @app/shared-types interfaces */
export const DI_TOKENS = {
  DB: Symbol('DB'),
  DB_WORKER: Symbol('DB_WORKER'),
  CLOCK: Symbol('CLOCK'),
  RETRIEVAL_SERVICE: Symbol('RETRIEVAL_SERVICE'),
  ORCHESTRATOR: Symbol('ORCHESTRATOR'),
  HANDOFF_SERVICE: Symbol('HANDOFF_SERVICE'),
  LLM_PROVIDER: Symbol('LLM_PROVIDER'),
  EMBEDDING_PROVIDER: Symbol('EMBEDDING_PROVIDER'),
  MESSENGER_CLIENT: Symbol('MESSENGER_CLIENT'),
  HEALTH_PROBES: Symbol('HEALTH_PROBES'),
} as const;
