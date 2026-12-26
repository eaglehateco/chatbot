import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import { loadEnvLocal } from '../scripts/bootstrap';
import { readCsvDir, readXlsxFile } from './reader';
import { importWorkbook } from './importer';
import { formatMarkdownReport } from './reporter';

export interface ParsedCliArgs {
  xlsxPath?: string | undefined;
  csvDir?: string | undefined;
  dryRun: boolean;
  prune: boolean;
  projectCode?: string | undefined;
  reportPath?: string | undefined;
}

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  const args: ParsedCliArgs = { dryRun: false, prune: false };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token) continue;
    if (token === '--dry-run') {
      args.dryRun = true;
    } else if (token === '--prune') {
      args.prune = true;
    } else if (token === '--project') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('Thiếu giá trị cho tùy chọn --project <code>');
      }
      args.projectCode = next;
      i += 1;
    } else if (token === '--report') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('Thiếu đường dẫn cho tùy chọn --report <out.md>');
      }
      args.reportPath = next;
      i += 1;
    } else if (token === '--csv-dir') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('Thiếu đường dẫn cho tùy chọn --csv-dir <dir>');
      }
      args.csvDir = next;
      i += 1;
    } else if (token.startsWith('--')) {
      throw new Error(`Tùy chọn không hợp lệ: ${token}`);
    } else if (!args.xlsxPath) {
      args.xlsxPath = token;
    } else {
      throw new Error(`Tham số thừa không hợp lệ: ${token}`);
    }
  }

  if (!args.xlsxPath && !args.csvDir) {
    throw new Error(
      'Cách dùng: pnpm import:xlsx <file.xlsx> [--dry-run] [--project <code>] [--prune] [--report <out.md>]\n' +
        'Hoặc:      pnpm import:xlsx --csv-dir <thư_mục_csv> [--dry-run] [--project <code>] [--prune] [--report <out.md>]',
    );
  }
  if (args.xlsxPath && args.csvDir) {
    throw new Error('Chỉ chọn một nguồn dữ liệu: file .xlsx HOẶC --csv-dir');
  }

  return args;
}

export async function runImportCli(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<0 | 1 | 2> {
  let parsed: ParsedCliArgs;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Invalid arguments';
    process.stderr.write(`[ERROR] ${msg}\n`);
    return 2;
  }

  const databaseUrl = env['DATABASE_URL_ADMIN'];
  if (!databaseUrl || databaseUrl.trim().length === 0) {
    process.stderr.write(
      '[ERROR] Thiếu biến môi trường DATABASE_URL_ADMIN (role app_admin) trong .env.local.\n',
    );
    return 2;
  }

  let pool: Pool | undefined;
  try {
    const workbook = parsed.csvDir
      ? await readCsvDir(parsed.csvDir)
      : await readXlsxFile(parsed.xlsxPath as string);

    pool = new Pool({ connectionString: databaseUrl });
    const report = await importWorkbook(pool, workbook, {
      sourceLabel: parsed.csvDir ?? (parsed.xlsxPath as string),
      dryRun: parsed.dryRun,
      prune: parsed.prune,
      projectCode: parsed.projectCode,
    });

    const markdown = formatMarkdownReport(report);
    process.stdout.write(markdown);

    if (parsed.reportPath) {
      const resolvedReport = path.resolve(parsed.reportPath);
      fs.mkdirSync(path.dirname(resolvedReport), { recursive: true });
      fs.writeFileSync(resolvedReport, markdown, 'utf8');
    }

    return report.exitCode;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Lỗi hệ thống không xác định';
    process.stderr.write(`[SYSTEM ERROR] ${msg}\n`);
    return 2;
  } finally {
    if (pool) {
      await pool.end().catch(() => undefined);
    }
  }
}

async function main(): Promise<void> {
  loadEnvLocal();
  const code = await runImportCli(process.argv.slice(2), process.env);
  process.exit(code);
}

if (require.main === module) {
  void main();
}
