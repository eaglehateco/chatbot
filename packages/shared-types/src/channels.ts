/** Channels on which staff receive tickets and answer with commands (NHAN, XONG...) */
export type StaffChannel = 'messenger' | 'zalo_bot';

/** Values allowed in `notification_deliveries.channel` */
export type NotificationChannel = StaffChannel | 'email' | 'telegram';

/**
 * How a ticket reaches Facebook Messenger:
 * - `api`: the worker calls the Messenger Send API itself, one message per staff member on shift;
 * - `webhook`: the worker POSTs the signed ticket once to MESSENGER_FORWARD_WEBHOOK_URL and that
 *   system (n8n, Make, a CRM...) forwards it to Messenger.
 */
export type MessengerDeliveryMode = 'api' | 'webhook';

/** Stored in `sites.handoff_config.channels` */
export interface HandoffChannelsConfig {
  messenger: { enabled: boolean; mode: MessengerDeliveryMode };
  zalo_bot: { enabled: boolean };
}

/** Sites configured before Zalo Bot existed keep their behaviour: Messenger only */
export const DEFAULT_HANDOFF_CHANNELS: HandoffChannelsConfig = {
  messenger: { enabled: true, mode: 'api' },
  zalo_bot: { enabled: false },
};

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Reads the channel switches from `sites.handoff_config`. A missing or malformed field falls back to
 * its default, so a typo in the JSON can never stop ticket processing.
 */
export function resolveHandoffChannels(handoffConfig: unknown): HandoffChannelsConfig {
  const channels = asRecord(asRecord(handoffConfig)['channels']);
  const messenger = asRecord(channels['messenger']);
  const zaloBot = asRecord(channels['zalo_bot']);
  const defaults = DEFAULT_HANDOFF_CHANNELS;
  const mode = messenger['mode'];

  return {
    messenger: {
      enabled:
        typeof messenger['enabled'] === 'boolean'
          ? messenger['enabled']
          : defaults.messenger.enabled,
      mode: mode === 'api' || mode === 'webhook' ? mode : defaults.messenger.mode,
    },
    zalo_bot: {
      enabled:
        typeof zaloBot['enabled'] === 'boolean' ? zaloBot['enabled'] : defaults.zalo_bot.enabled,
    },
  };
}

/** Sends to one staff member on one channel. Implemented by @app/meta and @app/zalo. */
export interface StaffSender {
  readonly channel: StaffChannel;
  sendText(address: string, text: string, signal?: AbortSignal): Promise<{ messageId: string }>;
  /** Only on channels with buttons: a short follow-up message with a "Nhận xử lý" button */
  sendAckPrompt?(address: string, ticketNo: number, signal?: AbortSignal): Promise<void>;
}
