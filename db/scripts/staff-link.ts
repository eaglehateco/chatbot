import crypto from 'node:crypto';
import { Client } from 'pg';
import { loadEnvLocal } from './bootstrap';

/** No 0/O/1/I/L: staff type the code by hand on a phone */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const CODE_TTL_MIN = 15;

export function generateLinkCode(): string {
  return Array.from(
    { length: CODE_LENGTH },
    () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)],
  ).join('');
}

/** Stores the hash of a new one-time code and returns the code, or null for an unknown person. */
export async function issueLinkCode(
  client: Pick<Client, 'query'>,
  staffId: string,
): Promise<{ code: string; fullName: string } | null> {
  const code = generateLinkCode();
  const res = await client.query<{ full_name: string }>(
    `UPDATE staff_members
     SET link_code_hash = $2, link_code_expires_at = now() + make_interval(mins => $3)
     WHERE id = $1::uuid AND is_active RETURNING full_name`,
    [staffId, crypto.createHash('sha256').update(code).digest(), CODE_TTL_MIN],
  );
  return res.rows[0] ? { code, fullName: res.rows[0].full_name } : null;
}

/**
 * Usage: `pnpm ops:staff-link` lists staff; `pnpm ops:staff-link <staff_id>` prints a one-time code
 * that the person sends as `DANGKY <code>` to the Facebook Page or to the Zalo Bot.
 */
async function main(): Promise<void> {
  loadEnvLocal();
  const databaseUrl = process.env['DATABASE_URL_ADMIN'];
  if (!databaseUrl) throw new Error('Cần DATABASE_URL_ADMIN trong .env.local (role app_admin).');
  const staffId = process.argv[2];
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    if (!staffId) {
      const staff = await client.query<{
        id: string;
        full_name: string;
        messenger: boolean;
        zalo: boolean;
      }>(
        `SELECT id, full_name, messenger_psid IS NOT NULL AS messenger, zalo_chat_id IS NOT NULL AS zalo
         FROM staff_members WHERE is_active ORDER BY full_name`,
      );
      for (const s of staff.rows) {
        const linked = [s.messenger && 'Messenger', s.zalo && 'Zalo Bot'].filter(Boolean);
        process.stdout.write(
          `${s.id}  ${s.full_name}  (đã liên kết: ${linked.join(', ') || 'chưa'})\n`,
        );
      }
      return;
    }
    const issued = await issueLinkCode(client, staffId);
    if (!issued) throw new Error('Không tìm thấy nhân viên đang hoạt động với mã này.');
    process.stdout.write(
      `Mã cho ${issued.fullName} (dùng một lần, hết hạn sau ${CODE_TTL_MIN} phút):\n\n` +
        `  DANGKY ${issued.code}\n\n` +
        'Nhân viên nhắn đúng dòng trên cho Facebook Page hoặc Zalo Bot. Mỗi kênh cần một mã riêng.\n',
    );
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  void main().catch((err: unknown) => {
    process.stderr.write(`[ERROR] ${err instanceof Error ? err.message : 'Lỗi không rõ'}\n`);
    process.exit(1);
  });
}
