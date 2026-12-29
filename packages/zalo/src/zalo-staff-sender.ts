import type { StaffSender, ZaloBotClient } from '@app/shared-types';

/** Zalo Bot has no buttons, so there is no sendAckPrompt: staff answer with `NHAN <số>`. */
export class ZaloStaffSender implements StaffSender {
  readonly channel = 'zalo_bot' as const;

  constructor(private readonly client: ZaloBotClient) {}

  sendText(address: string, text: string, signal?: AbortSignal): Promise<{ messageId: string }> {
    return this.client.sendText(address, text, signal);
  }
}
