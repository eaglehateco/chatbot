export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_INVALID'
  | 'ORIGIN_NOT_ALLOWED'
  | 'SITE_DISABLED'
  | 'DUPLICATE_MESSAGE'
  | 'MESSAGE_TOO_LONG'
  | 'RATE_LIMITED'
  | 'AI_UNAVAILABLE'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'NOT_IMPLEMENTED'
  | 'INTERNAL';

export class AppError extends Error {
  constructor(
    public code: ErrorCode,
    public httpStatus: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

/** Standard HTTP error payload: `{ error: { code, message, trace_id } }` */
export interface ErrorResponse {
  error: {
    code: ErrorCode;
    message: string;
    trace_id: string;
  };
}
