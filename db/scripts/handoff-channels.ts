import { parseArgs } from 'node:util';
import { Client } from 'pg';
import { resolveHandoffChannels, type HandoffChannelsConfig } from '@app/shared-types';
import { loadEnvLocal } from './bootstrap';

const USAGE = `Bật/tắt kênh nhận ticket khi AI không trả lời được.

  pnpm handoff:channels                                  xem cấu hình mọi site
  pnpm handoff:channels --site <site_key> --zalo on      bật Zalo Bot
  pnpm handoff:channels --site <site_key> --messenger off
  pnpm handoff:channels --site <site_key> --messenger-mode api|webhook
`;

export interface ChannelChanges {
  messenger?: string | undefined;
  zalo?: string | undefined;
  messengerMode?: string | undefined;
}

function parseSwitch(name: string, value: string | undefined, current: boolean): boolean {
  if (value === undefined) return current;
  if (value !== 'on' && value !== 'off') throw new Error(`--${name} chỉ nhận on hoặc off`);
  return value === 'on';
}

export function applyChannelChanges(
  current: HandoffChannelsConfig,
  changes: ChannelChanges,
): HandoffChannelsConfig {
  const mode = changes.messengerMode ?? current.messenger.mode;
  if (mode !== 'api' && mode !== 'webhook') {
    throw new Error('--messenger-mode chỉ nhận api hoặc webhook');
  }
  return {
    messenger: {
      enabled: parseSwitch('messenger', changes.messenger, current.messenger.enabled),
      mode,
    },
    zalo_bot: { enabled: parseSwitch('zalo', changes.zalo, current.zalo_bot.enabled) },
  };
}

function describe(channels: HandoffChannelsConfig): string {
  const onOff = (enabled: boolean): string => (enabled ? 'BẬT' : 'TẮT');
  return `Messenger: ${onOff(channels.messenger.enabled)} (${channels.messenger.mode}), Zalo Bot: ${onOff(channels.zalo_bot.enabled)}`;
}

export interface SiteChannels {
  name: string;
  siteKey: string;
  channels: HandoffChannelsConfig;
}

/** Shows the switches of one site (or all), after saving `changes` when given. */
export async function readOrUpdateChannels(
  client: Pick<Client, 'query'>,
  siteKey: string | null,
  changes: ChannelChanges | null,
): Promise<SiteChannels[]> {
  const sites = await client.query<{
    id: string;
    name: string;
    site_key: string;
    handoff_config: unknown;
  }>(
    `SELECT id, name, site_key, handoff_config FROM sites
     WHERE $1::text IS NULL OR site_key = $1 ORDER BY name ${changes ? 'FOR UPDATE' : ''}`,
    [siteKey],
  );
  const result: SiteChannels[] = [];
  for (const site of sites.rows) {
    const before = resolveHandoffChannels(site.handoff_config);
    const channels = changes ? applyChannelChanges(before, changes) : before;
    if (changes) {
      await client.query(
        `UPDATE sites
         SET handoff_config = jsonb_set(handoff_config, '{channels}', $2::jsonb, true)
         WHERE id = $1`,
        [site.id, JSON.stringify(channels)],
      );
      await client.query(
        `INSERT INTO audit_logs (actor_type, action, entity, entity_id, meta)
         VALUES ('admin', 'change_handoff_channels', 'sites', $1, $2::jsonb)`,
        [site.id, JSON.stringify({ before, after: channels })],
      );
    }
    result.push({ name: site.name, siteKey: site.site_key, channels });
  }
  return result;
}

async function main(): Promise<void> {
  loadEnvLocal();
  const { values } = parseArgs({
    options: {
      site: { type: 'string' },
      messenger: { type: 'string' },
      'messenger-mode': { type: 'string' },
      zalo: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    process.stdout.write(USAGE);
    return;
  }
  const changes: ChannelChanges = {
    messenger: values.messenger,
    zalo: values.zalo,
    messengerMode: values['messenger-mode'],
  };
  const hasChanges = Object.values(changes).some((v) => v !== undefined);
  if (hasChanges && !values.site) throw new Error(`Thiếu --site <site_key>.\n\n${USAGE}`);

  // Reading works with the worker role; only app_admin may change `sites`
  const databaseUrl = hasChanges
    ? process.env['DATABASE_URL_ADMIN']
    : (process.env['DATABASE_URL_ADMIN'] ?? process.env['DATABASE_URL_WORKER']);
  if (!databaseUrl) {
    throw new Error(
      hasChanges
        ? 'Cần DATABASE_URL_ADMIN trong .env.local để đổi cấu hình (role app_admin).'
        : 'Cần DATABASE_URL_WORKER hoặc DATABASE_URL_ADMIN trong .env.local.',
    );
  }

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    const sites = await readOrUpdateChannels(
      client,
      values.site ?? null,
      hasChanges ? changes : null,
    );
    if (sites.length === 0) throw new Error('Không tìm thấy site.');
    await client.query('COMMIT');
    for (const { name, siteKey, channels } of sites) {
      process.stdout.write(`${name} [${siteKey}]\n  ${describe(channels)}\n`);
      if (!channels.messenger.enabled && !channels.zalo_bot.enabled) {
        process.stdout.write(
          '  CẢNH BÁO: mọi kênh đều tắt. Ticket vẫn được lưu và sẽ gửi khi bật lại một kênh.\n',
        );
      }
    }
  } finally {
    // Closing the connection rolls back an unfinished transaction
    await client.end();
  }
}

if (require.main === module) {
  void main().catch((err: unknown) => {
    process.stderr.write(`[ERROR] ${err instanceof Error ? err.message : 'Lỗi không rõ'}\n`);
    process.exit(1);
  });
}
