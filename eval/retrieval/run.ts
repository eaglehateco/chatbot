import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import pino from 'pino';
import * as prettier from 'prettier';
import { z } from 'zod';
import type { EmbeddingProvider, RetrievedChunk } from '@app/shared-types';
import { FakeEmbeddingProvider } from '@app/core-utils';
import { PgRetrievalService } from '../../apps/api/src/modules/retrieval/retrieval.service';
import { RetrievalPgDb } from '../../apps/api/src/modules/retrieval/pg-db';

const QuestionItemSchema = z.object({
  id: z.string().min(1),
  group: z.enum(['A', 'B']),
  question: z.string().min(1),
  expected_source_types: z.array(z.string()),
  expected_contains: z.array(z.string()),
});

type QuestionItem = z.infer<typeof QuestionItemSchema>;

interface EvalRowResult {
  item: QuestionItem;
  topSimilarity: number;
  hitAt5: boolean;
  hitAt1: boolean;
  firstHitRank: number | null;
  topChunks: RetrievedChunk[];
}

function loadDotEnvLocal(rootDir: string): void {
  const envPath = path.join(rootDir, '.env.local');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (!key || process.env[key] !== undefined) continue;
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

function foldVietnamese(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();
}

function chunkMatchesExpectation(chunk: RetrievedChunk, item: QuestionItem): boolean {
  const typeMatch =
    item.expected_source_types.length === 0 ||
    item.expected_source_types.includes(chunk.sourceType);
  if (!typeMatch) return false;

  if (item.expected_contains.length === 0) return true;
  const haystack = foldVietnamese(`${chunk.title ?? ''} ${chunk.content}`);
  return item.expected_contains.some((kw) => haystack.includes(foldVietnamese(kw)));
}

function computeStats(values: number[]): {
  count: number;
  min: number;
  p25: number;
  median: number;
  p75: number;
  max: number;
  mean: number;
} {
  if (values.length === 0) {
    return { count: 0, min: 0, p25: 0, median: 0, p75: 0, max: 0, mean: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))] ?? 0;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    min: sorted[0] ?? 0,
    p25: at(0.25),
    median: at(0.5),
    p75: at(0.75),
    max: sorted[sorted.length - 1] ?? 0,
    mean: sum / sorted.length,
  };
}

function findBestThreshold(
  groupASims: number[],
  groupBSims: number[],
): {
  threshold: number;
  recallA: number;
  recallB: number;
  accuracy: number;
} {
  let best = { threshold: 0.55, recallA: 0, recallB: 0, accuracy: 0, score: -1 };
  const total = groupASims.length + groupBSims.length;

  for (let step = 5; step <= 95; step += 1) {
    const t = step / 100;
    const tpA = groupASims.filter((s) => s >= t).length;
    const tnB = groupBSims.filter((s) => s < t).length;
    const recallA = groupASims.length > 0 ? tpA / groupASims.length : 0;
    const recallB = groupBSims.length > 0 ? tnB / groupBSims.length : 0;
    const accuracy = total > 0 ? (tpA + tnB) / total : 0;

    // Prioritize Group B recall (do not miss unanswerable questions -> handoff safely),
    // while keeping strong Group A recall.
    const score = recallB * 0.65 + recallA * 0.35;
    if (score > best.score || (score === best.score && recallB > best.recallB)) {
      best = { threshold: t, recallA, recallB, accuracy, score };
    }
  }

  return {
    threshold: best.threshold,
    recallA: best.recallA,
    recallB: best.recallB,
    accuracy: best.accuracy,
  };
}

function renderAsciiHistogram(groupASims: number[], groupBSims: number[]): string {
  const buckets = Array.from({ length: 10 }, (_, i) => ({
    label: `[${(i / 10).toFixed(1)}, ${((i + 1) / 10).toFixed(1)}${i === 9 ? ']' : ')'}`,
    a: 0,
    b: 0,
  }));

  for (const s of groupASims) {
    const idx = Math.min(9, Math.max(0, Math.floor(s * 10)));
    buckets[idx]!.a += 1;
  }
  for (const s of groupBSims) {
    const idx = Math.min(9, Math.max(0, Math.floor(s * 10)));
    buckets[idx]!.b += 1;
  }

  const lines: string[] = [
    'Khoảng similarity | Nhóm A (có đáp án)             | Nhóm B (thiếu dữ liệu)',
    '------------------+--------------------------------+-----------------------',
  ];
  for (const b of buckets) {
    const barA = `${'█'.repeat(Math.min(25, b.a))} (${b.a})`.padEnd(30, ' ');
    const barB = `${'░'.repeat(Math.min(20, b.b))} (${b.b})`;
    lines.push(`${b.label.padEnd(17, ' ')} | ${barA} | ${barB}`);
  }
  return lines.join('\n');
}

function parseCliArgs(argv: string[]): {
  provider: string;
  projectCode: string;
  questionsPath: string;
  outputPath: string;
} {
  let provider = 'fake';
  let projectCode = 'SUNRISE_RIVERSIDE';
  let questionsPath = path.resolve(__dirname, 'questions.jsonl');
  let outputPath = path.resolve(__dirname, '../../docs/reports/T05-eval.md');

  for (const arg of argv) {
    if (arg.startsWith('--provider='))
      provider = arg.slice('--provider='.length).trim().toLowerCase();
    else if (arg.startsWith('--project-code='))
      projectCode = arg.slice('--project-code='.length).trim();
    else if (arg.startsWith('--questions='))
      questionsPath = path.resolve(arg.slice('--questions='.length).trim());
    else if (arg.startsWith('--out=')) outputPath = path.resolve(arg.slice('--out='.length).trim());
  }

  return { provider, projectCode, questionsPath, outputPath };
}

function createEvalEmbeddingProvider(providerName: string): EmbeddingProvider {
  if (providerName === 'fake') {
    return new FakeEmbeddingProvider();
  }
  if (providerName === 'gemini') {
    if (!process.env['GEMINI_API_KEY']) {
      throw new Error(
        'Thiếu GEMINI_API_KEY để chạy --provider=gemini. Hãy dùng mặc định --provider=fake hoặc cấu hình Gemini provider ở T07/T14.',
      );
    }
    throw new Error(
      'GeminiEmbeddingProvider thuộc phạm vi T07 (@app/llm) chưa được tích hợp ở T05. Hãy chạy với --provider=fake ở T05 và hiệu chỉnh Gemini tại T14.',
    );
  }
  throw new Error(`Provider không hợp lệ: "${providerName}" (hỗ trợ: fake, gemini).`);
}

async function main(): Promise<void> {
  const rootDir = path.resolve(__dirname, '../..');
  loadDotEnvLocal(rootDir);

  const opts = parseCliArgs(process.argv.slice(2));
  const dbUrl = process.env['DATABASE_URL'];
  if (!dbUrl) {
    throw new Error('Thiếu DATABASE_URL trong môi trường hoặc .env.local.');
  }

  const rawLines = fs
    .readFileSync(opts.questionsPath, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const questions: QuestionItem[] = rawLines.map((line, idx) => {
    const parsed = QuestionItemSchema.safeParse(JSON.parse(line));
    if (!parsed.success) {
      throw new Error(
        `Dòng ${idx + 1} trong ${opts.questionsPath} không hợp lệ: ${parsed.error.message}`,
      );
    }
    return parsed.data;
  });

  const provider = createEvalEmbeddingProvider(opts.provider);
  const pool = new Pool({ connectionString: dbUrl, max: 5 });

  try {
    const db = new RetrievalPgDb(pool);
    const prjRes = await db.query<{ id: string; name: string }>(
      `SELECT id, name FROM projects WHERE code = $1 AND is_active = true LIMIT 1`,
      [opts.projectCode],
    );
    const project = prjRes.rows[0];
    if (!project) {
      throw new Error(
        `Không tìm thấy dự án "${opts.projectCode}" trong DB. Hãy chạy "pnpm seed" trước.`,
      );
    }

    const chunkCountRes = await db.query<{ cnt: string }>(
      `SELECT count(*) AS cnt FROM knowledge_chunks
       WHERE project_id = $1::uuid AND is_active = true AND embedding_status = 'done'`,
      [project.id],
    );
    const activeChunkCount = Number(chunkCountRes.rows[0]?.cnt ?? 0);
    if (activeChunkCount === 0) {
      throw new Error(
        `Dự án "${opts.projectCode}" chưa có chunk đã embed trong knowledge_chunks. Hãy chạy worker (T04) sau "pnpm seed".`,
      );
    }

    const retrieval = new PgRetrievalService({
      db,
      logger: pino({ level: 'silent' }),
    });

    const embeddings = await provider.embed(questions.map((q) => q.question));
    const results: EvalRowResult[] = [];

    for (let i = 0; i < questions.length; i += 1) {
      const item = questions[i]!;
      const emb = embeddings[i]!;
      const chunks = await retrieval.searchText({
        projectIds: [project.id],
        queryText: item.question,
        embedding: emb,
        limit: 8,
      });

      const top5 = chunks.slice(0, 5);
      let firstHitRank: number | null = null;
      for (let r = 0; r < top5.length; r += 1) {
        if (chunkMatchesExpectation(top5[r]!, item)) {
          firstHitRank = r + 1;
          break;
        }
      }

      const topSimilarity = chunks.length > 0 ? Math.max(...chunks.map((c) => c.similarity)) : 0;
      results.push({
        item,
        topSimilarity,
        hitAt5: firstHitRank !== null,
        hitAt1: firstHitRank === 1,
        firstHitRank,
        topChunks: top5,
      });
    }

    const groupA = results.filter((r) => r.item.group === 'A');
    const groupB = results.filter((r) => r.item.group === 'B');
    const hit5Count = groupA.filter((r) => r.hitAt5).length;
    const hit1Count = groupA.filter((r) => r.hitAt1).length;
    const hit5Rate = groupA.length > 0 ? (hit5Count / groupA.length) * 100 : 0;
    const hit1Rate = groupA.length > 0 ? (hit1Count / groupA.length) * 100 : 0;
    const mrr5 =
      groupA.length > 0
        ? groupA.reduce((acc, r) => acc + (r.firstHitRank ? 1 / r.firstHitRank : 0), 0) /
          groupA.length
        : 0;

    const simsA = groupA.map((r) => r.topSimilarity);
    const simsB = groupB.map((r) => r.topSimilarity);
    const statsA = computeStats(simsA);
    const statsB = computeStats(simsB);
    const best = findBestThreshold(simsA, simsB);
    const histogram = renderAsciiHistogram(simsA, simsB);
    const missedA = groupA.filter((r) => !r.hitAt5);

    const reportLines: string[] = [
      '# Báo cáo Đánh giá Truy xuất T05 (`pnpm eval:retrieval`)',
      '',
      '> [!IMPORTANT]',
      '> Kết quả bên dưới sử dụng **`FakeEmbeddingProvider`** (`' +
        provider.model +
        '`) chỉ nhằm kiểm chứng đường ống truy xuất lai (vector + full-text RRF) và bộ công cụ đánh giá. **Ngưỡng `RETRIEVAL_MIN_SIMILARITY` thật cho môi trường staging/production bắt buộc phải được hiệu chỉnh lại bằng Gemini embedding ở T14.**',
      '',
      '## 1. Cấu hình lần chạy',
      `- **Thời điểm:** ${new Date().toISOString()}`,
      `- **Dự án:** ${project.name} (\`${opts.projectCode}\`)`,
      `- **Số chunk hoạt động có vector:** ${activeChunkCount}`,
      `- **Embedding provider:** \`${provider.name}\` (\`${provider.model}\`, ${provider.dimensions} chiều)`,
      `- **Bộ câu hỏi:** ${questions.length} câu (Nhóm A có đáp án: ${groupA.length}, Nhóm B thiếu dữ liệu: ${groupB.length})`,
      '',
      '## 2. Kết quả tổng hợp',
      '| Chỉ số | Giá trị |',
      '|---|---|',
      `| **Hit@5 (Nhóm A)** | **${hit5Count}/${groupA.length} (${hit5Rate.toFixed(1)}%)** |`,
      `| Hit@1 (Nhóm A) | ${hit1Count}/${groupA.length} (${hit1Rate.toFixed(1)}%) |`,
      `| MRR@5 (Nhóm A) | ${mrr5.toFixed(3)} |`,
      `| Ngưỡng tách gợi ý (ưu tiên recall Nhóm B) | \`${best.threshold.toFixed(2)}\` (Recall B: ${(best.recallB * 100).toFixed(1)}%, Recall A: ${(best.recallA * 100).toFixed(1)}%, Accuracy: ${(best.accuracy * 100).toFixed(1)}%) |`,
      '',
      '## 3. Phân bố `topSimilarity` (Nhóm A vs Nhóm B)',
      '| Nhóm | Số câu | Min | P25 | Median | P75 | Max | Mean |',
      '|---|---:|---:|---:|---:|---:|---:|---:|',
      `| Nhóm A (có đáp án) | ${statsA.count} | ${statsA.min.toFixed(3)} | ${statsA.p25.toFixed(3)} | ${statsA.median.toFixed(3)} | ${statsA.p75.toFixed(3)} | ${statsA.max.toFixed(3)} | ${statsA.mean.toFixed(3)} |`,
      `| Nhóm B (thiếu dữ liệu) | ${statsB.count} | ${statsB.min.toFixed(3)} | ${statsB.p25.toFixed(3)} | ${statsB.median.toFixed(3)} | ${statsB.p75.toFixed(3)} | ${statsB.max.toFixed(3)} | ${statsB.mean.toFixed(3)} |`,
      '',
      '### Biểu đồ phân bố `topSimilarity` (ASCII)',
      '```text',
      histogram,
      '```',
      '',
      '## 4. Phân tích câu trượt Hit@5 ở Nhóm A',
      missedA.length === 0
        ? 'Không có câu nào bị trượt Hit@5 trong Nhóm A.'
        : missedA
            .map(
              (m) =>
                `- **${m.item.id}**: "${m.item.question}" (topSim=${m.topSimilarity.toFixed(3)}, top1=${m.topChunks[0]?.title ?? 'none'})`,
            )
            .join('\n'),
      '',
    ];

    fs.mkdirSync(path.dirname(opts.outputPath), { recursive: true });
    // Formatted here so a fresh report never fails `pnpm format:check`
    const prettierOptions = (await prettier.resolveConfig(opts.outputPath)) ?? {};
    const report = await prettier.format(reportLines.join('\n'), {
      ...prettierOptions,
      parser: 'markdown',
    });
    fs.writeFileSync(opts.outputPath, report, 'utf8');

    process.stdout.write(
      `Eval retrieval complete: Hit@5(A)=${hit5Count}/${groupA.length} (${hit5Rate.toFixed(1)}%), ` +
        `Hit@1(A)=${hit1Count}/${groupA.length} (${hit1Rate.toFixed(1)}%), ` +
        `BestThreshold=${best.threshold.toFixed(2)} (RecallB=${(best.recallB * 100).toFixed(1)}%, RecallA=${(best.recallA * 100).toFixed(1)}%). ` +
        `Report written to ${opts.outputPath}\n`,
    );
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
