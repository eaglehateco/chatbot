import { generateSampleSeedWorkbook, generateTemplateWorkbook } from './template';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const isSeedSample = args.includes('--seed-sample');
  const outPath = args.find((a) => !a.startsWith('--'));

  if (!outPath) {
    process.stderr.write('Cách dùng: pnpm import:template <đường_dẫn_file.xlsx> [--seed-sample]\n');
    process.exit(2);
  }

  if (isSeedSample) {
    await generateSampleSeedWorkbook(outPath);
    process.stdout.write(`Đã tạo file Excel dữ liệu mẫu (khớp seed T01): ${outPath}\n`);
  } else {
    await generateTemplateWorkbook(outPath);
    process.stdout.write(`Đã tạo file Excel mẫu kèm hướng dẫn & dropdown: ${outPath}\n`);
  }
}

void main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : 'Lỗi tạo file mẫu';
  process.stderr.write(`[ERROR] ${msg}\n`);
  process.exit(2);
});
