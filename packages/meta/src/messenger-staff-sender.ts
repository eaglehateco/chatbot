import type { MessengerClient, StaffSender } from '@app/shared-types';
import type { PageTokenService } from './page-token.service';

export class MessengerStaffSender implements StaffSender {
  readonly channel = 'messenger' as const;

  constructor(
    private readonly client: MessengerClient,
    private readonly tokens: Pick<PageTokenService, 'withToken'>,
  ) {}

  sendText(address: string, text: string, signal?: AbortSignal): Promise<{ messageId: string }> {
    return this.tokens.withToken((token) => this.client.sendText(token, address, text, signal));
  }

  async sendAckPrompt(address: string, ticketNo: number, signal?: AbortSignal): Promise<void> {
    await this.tokens.withToken((token) =>
      this.client.sendButtons(
        token,
        address,
        `Nhận xử lý ticket #${ticketNo}?`,
        [{ title: 'Nhận xử lý', payload: `ACK:${ticketNo}` }],
        signal,
      ),
    );
  }
}
