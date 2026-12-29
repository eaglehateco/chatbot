import type { Logger } from 'pino';
import {
  MESSENGER_MIN_REMAINING_MIN,
  MessengerError,
  resolveHandoffChannels,
  ZaloBotError,
  type Clock,
  type StaffChannel,
  type StaffSender,
} from '@app/shared-types';
import type { CryptoService } from '@app/core-utils';
import {
  buildRedactedTicketMessage,
  buildTicketMessage,
  decryptContact,
  deliveryKey,
  TicketRepository,
  type CustomerContact,
  type TicketDetails,
} from '@app/handoff';
import type { MessengerWebhookForwarder } from '@app/meta';
import type { OutboxHandler } from '../../runner';

const MAX_RECIPIENTS_PER_CHANNEL = 3;
/** How often a ticket nobody can receive yet is looked at again. It does not use up an attempt */
const RECHECK_MS = 60_000;

export interface HandoffNotifyOptions {
  crypto: Pick<CryptoService, 'decryptField'>;
  /** A channel without a sender is "not configured" (missing token) */
  senders: Partial<Record<StaffChannel, StaffSender>>;
  messengerForwarder?: Pick<MessengerWebhookForwarder, 'forward'> | undefined;
  minWindowRemainingMin?: number | undefined;
}

interface Target {
  channel: StaffChannel;
  /** null = Messenger `webhook` mode: one delivery for the whole ticket */
  staffId: string | null;
  send(contact: CustomerContact, signal: AbortSignal): Promise<{ messageId: string }>;
}

interface Failure {
  channel: StaffChannel;
  code: string;
  retryable: boolean;
}

/**
 * `handoff.notify`: tells staff about a ticket on every channel switched on in
 * `sites.handoff_config.channels`. The switches are read on each run, so a change applies to the
 * next ticket without a restart. Safe to run again: whoever already got the ticket is skipped.
 */
export function createHandoffNotifyHandler(options: HandoffNotifyOptions): OutboxHandler {
  return async (event, ctx) => {
    if (!event.aggregateId) throw new Error('handoff.notify event has no ticket id');
    const tickets = new TicketRepository(ctx.db);
    const ticket = await tickets.loadTicket(event.aggregateId);
    if (!ticket || ticket.status === 'acknowledged' || ticket.status === 'resolved') return;

    const sentKeys = await tickets.listSentKeys(ticket.id);
    const targets = (await collectTargets(ticket, tickets, options, ctx.clock, ctx.logger)).filter(
      (t) => !sentKeys.has(deliveryKey(t.channel, t.staffId)),
    );
    if (targets.length === 0) {
      if (sentKeys.size > 0) {
        await tickets.markSent(ticket.id, ctx.clock.now());
        return;
      }
      ctx.logger.warn(
        { alert: 'handoff_no_recipient', ticketNo: ticket.ticketNo },
        'No enabled channel can reach staff on shift; the ticket stays queued',
      );
      return { deferUntil: new Date(ctx.clock.now().getTime() + RECHECK_MS) };
    }

    await tickets.markNotifying(ticket.id);
    const contact = decryptContact(ticket, options.crypto);
    await tickets.audit({
      actorType: 'system',
      actorId: 'worker',
      action: 'decrypt_phone_for_notify',
      entity: 'handoff_tickets',
      entityId: ticket.id,
    });

    const results = await Promise.all(
      targets.map((target) =>
        deliver(target, ticket, contact, tickets, ctx.clock, ctx.logger, ctx.signal),
      ),
    );
    const failures = results.filter((r): r is Failure => r !== null);
    const reachedSomeone = sentKeys.size > 0 || failures.length < targets.length;
    if (reachedSomeone) {
      await tickets.markSent(ticket.id, ctx.clock.now());
      if (!failures.some((f) => f.retryable)) return;
    } else {
      await tickets.markSendFailed(ticket.id, event.attempts + 1 >= event.maxAttempts);
    }
    const summary = failures.map((f) => `${f.channel}:${f.code}`).join(', ');
    throw new Error(`Ticket #${ticket.ticketNo} not delivered to everyone (${summary})`);
  };
}

async function collectTargets(
  ticket: TicketDetails,
  tickets: TicketRepository,
  options: HandoffNotifyOptions,
  clock: Clock,
  logger: Logger,
): Promise<Target[]> {
  const channels = resolveHandoffChannels(ticket.handoffConfig);
  const targets: Target[] = [];
  const notConfigured = (channel: StaffChannel): void => {
    logger.error(
      { alert: 'handoff_channel_not_configured', channel },
      'Channel is switched on but its credentials are missing in the worker environment',
    );
  };

  if (channels.messenger.enabled && channels.messenger.mode === 'webhook') {
    const forwarder = options.messengerForwarder;
    if (forwarder) targets.push(forwardTarget(ticket, forwarder));
    else notConfigured('messenger');
  }

  const direct: StaffChannel[] = [];
  if (channels.messenger.enabled && channels.messenger.mode === 'api') direct.push('messenger');
  if (channels.zalo_bot.enabled) direct.push('zalo_bot');
  for (const channel of direct) {
    const sender = options.senders[channel];
    if (!sender) {
      notConfigured(channel);
      continue;
    }
    const recipients = await tickets.findRecipients({
      channel,
      projectId: ticket.projectId,
      now: clock.now(),
      limit: MAX_RECIPIENTS_PER_CHANNEL,
      minWindowRemainingMin: options.minWindowRemainingMin ?? MESSENGER_MIN_REMAINING_MIN,
    });
    for (const { staffId, address } of recipients) {
      targets.push({
        channel,
        staffId,
        send: (contact, signal) => sendDirect(sender, address, ticket, contact, signal, logger),
      });
    }
  }
  return targets;
}

function forwardTarget(
  ticket: TicketDetails,
  forwarder: Pick<MessengerWebhookForwarder, 'forward'>,
): Target {
  return {
    channel: 'messenger',
    staffId: null,
    send: async (contact, signal) => {
      await forwarder.forward(
        {
          ticket_no: ticket.ticketNo,
          priority: ticket.priority,
          reason: ticket.reason,
          project: ticket.projectName,
          question: ticket.question,
          summary: ticket.summary,
          customer: { name: ticket.customerName, ...contact },
          text: buildTicketMessage(ticket, contact),
        },
        signal,
      );
      return { messageId: '' };
    },
  };
}

async function sendDirect(
  sender: StaffSender,
  address: string,
  ticket: TicketDetails,
  contact: CustomerContact,
  signal: AbortSignal,
  logger: Logger,
): Promise<{ messageId: string }> {
  let result: { messageId: string };
  try {
    result = await sender.sendText(address, buildTicketMessage(ticket, contact), signal);
  } catch (err) {
    if (!(err instanceof ZaloBotError) || err.code !== 'CONTENT_BLOCKED') throw err;
    result = await sender.sendText(address, buildRedactedTicketMessage(ticket, contact), signal);
  }
  try {
    await sender.sendAckPrompt?.(address, ticket.ticketNo, signal);
  } catch {
    // The first message already explains the NHAN command, so the ticket counts as delivered
    logger.warn({ channel: sender.channel, ticketNo: ticket.ticketNo }, 'Ack button not sent');
  }
  return result;
}

/** Sends and records one delivery. Returns null on success. */
async function deliver(
  target: Target,
  ticket: TicketDetails,
  contact: CustomerContact,
  tickets: TicketRepository,
  clock: Clock,
  logger: Logger,
  signal: AbortSignal,
): Promise<Failure | null> {
  const { channel, staffId } = target;
  let messageId: string;
  try {
    ({ messageId } = await target.send(contact, signal));
  } catch (err) {
    const known = err instanceof MessengerError || err instanceof ZaloBotError;
    // Messages of unknown errors may hold anything, so they are neither stored nor logged
    const failure = {
      channel,
      code: known ? err.code : 'UNKNOWN',
      retryable: known ? err.retryable : true,
    };
    await tickets.recordDelivery({
      ticketId: ticket.id,
      staffId,
      channel,
      error: { code: failure.code, message: known ? err.message : 'Unexpected error' },
    });
    if (failure.code === 'WINDOW_CLOSED' && staffId) {
      await tickets.closeMessengerWindow(staffId, clock.now());
    }
    logger.warn({ ...failure, ticketNo: ticket.ticketNo }, 'Ticket notification failed');
    return failure;
  }
  await tickets.recordDelivery({ ticketId: ticket.id, staffId, channel, externalMsgId: messageId });
  return null;
}
