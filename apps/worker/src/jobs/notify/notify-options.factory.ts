import type { Logger } from 'pino';
import type { Clock, Db } from '@app/shared-types';
import { createCrypto } from '@app/core-utils';
import {
  HttpMessengerClient,
  MessengerStaffSender,
  MessengerWebhookForwarder,
  PageTokenService,
} from '@app/meta';
import { HttpZaloBotClient, ZaloStaffSender } from '@app/zalo';
import type { WorkerConfig } from '../../config/env';
import type { HandoffNotifyOptions } from './handoff-notify.handler';

/** Builds a sender for every channel that has credentials; on/off is decided per site later. */
export function createHandoffNotifyOptions(
  config: WorkerConfig,
  db: Db,
  clock: Clock,
  logger: Logger,
): HandoffNotifyOptions {
  const crypto = createCrypto({
    keys: config.DATA_ENCRYPTION_KEYS,
    activeVersion: config.DATA_ENCRYPTION_ACTIVE_VERSION,
    pepper: config.PHONE_HASH_PEPPER,
  });
  const senders: HandoffNotifyOptions['senders'] = {};
  if (config.META_PAGE_ID) {
    senders.messenger = new MessengerStaffSender(
      new HttpMessengerClient({
        graphVersion: config.META_GRAPH_VERSION,
        baseUrl: config.META_GRAPH_BASE_URL,
      }),
      new PageTokenService({ db, crypto, pageId: config.META_PAGE_ID, clock, logger }),
    );
  }
  if (config.ZALO_BOT_TOKEN) {
    senders.zalo_bot = new ZaloStaffSender(
      new HttpZaloBotClient({
        botToken: config.ZALO_BOT_TOKEN,
        baseUrl: config.ZALO_BOT_BASE_URL,
      }),
    );
  }
  const { MESSENGER_FORWARD_WEBHOOK_URL: url, MESSENGER_FORWARD_WEBHOOK_SECRET: secret } = config;
  return {
    crypto,
    senders,
    messengerForwarder: url && secret ? new MessengerWebhookForwarder({ url, secret }) : undefined,
    minWindowRemainingMin: config.MESSENGER_MIN_REMAINING_MIN,
  };
}
