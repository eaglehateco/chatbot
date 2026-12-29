export type ZaloBotErrorCode =
  | 'TOKEN_INVALID'
  | 'RECIPIENT_UNAVAILABLE'
  | 'CONTENT_BLOCKED'
  | 'QUOTA_EXCEEDED'
  | 'UPSTREAM'
  | 'INVALID';

export class ZaloBotError extends Error {
  constructor(
    public code: ZaloBotErrorCode,
    public retryable: boolean,
    message: string,
  ) {
    super(message);
    this.name = 'ZaloBotError';
  }
}

export interface ZaloBotClient {
  sendText(chatId: string, text: string, signal?: AbortSignal): Promise<{ messageId: string }>;
  getMe(signal?: AbortSignal): Promise<{ id: string; accountName: string }>;
  setWebhook(
    url: string,
    secretToken: string,
    signal?: AbortSignal,
  ): Promise<{ verified: boolean; outcome: string; hint: string }>;
}
