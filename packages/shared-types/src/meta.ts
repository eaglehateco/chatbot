import type { NotificationChannel } from './channels';

export type MessengerErrorCode =
  | 'TOKEN_INVALID'
  | 'WINDOW_CLOSED'
  | 'USER_UNAVAILABLE'
  | 'PERMISSION'
  | 'RATE_LIMIT'
  | 'UPSTREAM'
  | 'INVALID';

export class MessengerError extends Error {
  constructor(
    public code: MessengerErrorCode,
    public retryable: boolean,
    message: string,
  ) {
    super(message);
    this.name = 'MessengerError';
  }
}

export interface MessengerButton {
  /** Maximum 20 characters per Messenger Platform button title limit */
  title: string;
  payload: string;
}

export interface MessengerClient {
  sendText(
    pageToken: string,
    psid: string,
    text: string,
    signal?: AbortSignal,
  ): Promise<{ messageId: string }>;
  sendButtons(
    pageToken: string,
    psid: string,
    text: string,
    buttons: MessengerButton[],
    signal?: AbortSignal,
  ): Promise<{ messageId: string }>;
  getMe(pageToken: string, signal?: AbortSignal): Promise<{ id: string; name: string }>;
}

export interface Notifier {
  readonly channel: NotificationChannel;
  send(
    to: { staffId: string; address: string },
    subject: string,
    body: string,
    signal?: AbortSignal,
  ): Promise<{ externalId?: string | undefined }>;
}
