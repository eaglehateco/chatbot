import { HttpZaloBotClient } from '@app/zalo';
import { loadConfig, loadDotEnvLocal } from '../config/env';

/** Usage: pnpm zalo:set-webhook https://<api domain>/webhooks/zalo */
async function main(): Promise<void> {
  loadDotEnvLocal();
  const url = process.argv[2];
  if (!url || !/^https:\/\/.+\/webhooks\/zalo$/.test(url)) {
    throw new Error('Cách dùng: pnpm zalo:set-webhook https://<tên miền API>/webhooks/zalo');
  }
  const config = loadConfig();
  if (!config.ZALO_BOT_TOKEN || !config.ZALO_WEBHOOK_SECRET) {
    throw new Error('Thiếu ZALO_BOT_TOKEN hoặc ZALO_WEBHOOK_SECRET trong .env.local');
  }
  const client = new HttpZaloBotClient({
    botToken: config.ZALO_BOT_TOKEN,
    baseUrl: config.ZALO_BOT_BASE_URL,
  });
  const me = await client.getMe();
  const result = await client.setWebhook(url, config.ZALO_WEBHOOK_SECRET);
  process.stdout.write(`Bot: ${me.accountName}\nĐã lưu webhook: ${url}\n`);
  process.stdout.write(
    result.verified
      ? 'Zalo gọi thử thành công.\n'
      : `Zalo gọi thử CHƯA thành công (${result.outcome || 'không rõ'}): ${result.hint}\n`,
  );
  if (!result.verified) process.exitCode = 1;
}

void main().catch((err: unknown) => {
  process.stderr.write(`[ERROR] ${err instanceof Error ? err.message : 'Lỗi không rõ'}\n`);
  process.exit(1);
});
