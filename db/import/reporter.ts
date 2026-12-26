import { formatVndWords } from '@app/core-utils';
import { SHEET_NAMES, type ImportReport } from './types';

function escapeMd(val: string): string {
  return val.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function formatPriceCell(price: number | null): string {
  if (price === null) return 'Chưa công bố (NULL)';
  return formatVndWords(price);
}

/**
 * Formats an ImportReport as clean Vietnamese Markdown for `--report <out.md>` and CLI stdout.
 */
export function formatMarkdownReport(report: ImportReport): string {
  const lines: string[] = [];

  lines.push('# Báo cáo nhập dữ liệu dự án (Import Excel/CSV)');
  lines.push('');
  lines.push(`- **Nguồn dữ liệu:** \`${report.source}\``);
  lines.push(`- **Chế độ:** ${report.dryRun ? 'CHẠY THỬ (--dry-run, không ghi DB)' : 'GHI THẬT'}`);
  lines.push(`- **Tùy chọn --prune:** ${report.prune ? 'BẬT' : 'TẮT'}`);
  if (report.projectFilter) {
    lines.push(`- **Lọc theo dự án (--project):** \`${report.projectFilter}\``);
  }
  lines.push(
    `- **Kết quả:** ${report.success ? 'THÀNH CÔNG' : 'THẤT BẠI (không có dữ liệu nào được ghi)'} (mã thoát ${report.exitCode})`,
  );
  lines.push(`- **Thời gian xử lý:** ${report.durationMs} ms`);
  lines.push('');

  // 1. Errors
  if (report.errors.length > 0) {
    lines.push(`## Lỗi dữ liệu (${report.errors.length})`);
    lines.push('');
    lines.push('| Sheet | Dòng | Cột | Giá trị | Lỗi |');
    lines.push('|---|---:|---|---|---|');
    for (const err of report.errors) {
      lines.push(
        `| ${err.sheet} | ${err.row} | \`${escapeMd(err.column)}\` | \`${escapeMd(err.value)}\` | ${escapeMd(err.message)} |`,
      );
    }
    lines.push('');
  }

  // 2. Stats per sheet
  lines.push('## Thống kê theo sheet');
  lines.push('');
  lines.push('| Sheet | Tạo mới | Cập nhật | Không đổi | Ẩn (--prune) | Bỏ qua (không có sheet) |');
  lines.push('|---|---:|---:|---:|---:|---:|');
  for (const sheet of SHEET_NAMES) {
    const s = report.stats[sheet];
    lines.push(
      `| \`${sheet}\` | ${s.created} | ${s.updated} | ${s.unchanged} | ${s.pruned} | ${s.skipped} |`,
    );
  }
  lines.push('');

  // 3. Price changes
  if (report.priceChanges.length > 0) {
    lines.push(`## Danh sách căn đổi giá (${report.priceChanges.length})`);
    lines.push('');
    lines.push('| Dự án | Mã căn | Giá cũ | Giá mới |');
    lines.push('|---|---|---|---|');
    for (const pc of report.priceChanges) {
      lines.push(
        `| \`${pc.projectCode}\` | \`${pc.unitCode}\` | ${formatPriceCell(pc.oldPrice)} | ${formatPriceCell(pc.newPrice)} |`,
      );
    }
    lines.push('');
  }

  // 4. Status changes
  if (report.statusChanges.length > 0) {
    lines.push(`## Danh sách căn đổi trạng thái (${report.statusChanges.length})`);
    lines.push('');
    lines.push('| Dự án | Mã căn | Trạng thái cũ | Trạng thái mới |');
    lines.push('|---|---|---|---|');
    for (const sc of report.statusChanges) {
      lines.push(
        `| \`${sc.projectCode}\` | \`${sc.unitCode}\` | \`${sc.oldStatus}\` | \`${sc.newStatus}\` |`,
      );
    }
    lines.push('');
  }

  // 5. Missing DB units (never auto-deleted or modified)
  if (report.missingDbUnits.length > 0) {
    lines.push(
      `## Căn hộ có trong DB nhưng không có trong file (${report.missingDbUnits.length} — cần kinh doanh rà soát)`,
    );
    lines.push('');
    lines.push('| Dự án | Mã căn | Ghi chú |');
    lines.push('|---|---|---|');
    for (const u of report.missingDbUnits) {
      lines.push(`| \`${u.projectCode}\` | \`${u.identifier}\` | ${escapeMd(u.note)} |`);
    }
    lines.push('');
  }

  // 6. Missing DB amenities (per decision 1A)
  if (report.missingDbAmenities.length > 0) {
    lines.push(
      `## Tiện ích có trong DB nhưng không có trong file (${report.missingDbAmenities.length})`,
    );
    lines.push('');
    lines.push('| Dự án | Tên tiện ích | Ghi chú |');
    lines.push('|---|---|---|');
    for (const a of report.missingDbAmenities) {
      lines.push(`| \`${a.projectCode}\` | ${escapeMd(a.identifier)} | ${escapeMd(a.note)} |`);
    }
    lines.push('');
  }

  // 7. Warnings
  if (report.warnings.length > 0) {
    lines.push(`## Cảnh báo (${report.warnings.length} — không chặn nhập dữ liệu)`);
    lines.push('');
    lines.push('| Sheet | Dòng | Cột | Giá trị | Cảnh báo |');
    lines.push('|---|---:|---|---|---|');
    for (const w of report.warnings) {
      lines.push(
        `| ${w.sheet} | ${w.row} | \`${escapeMd(w.column)}\` | \`${escapeMd(w.value)}\` | ${escapeMd(w.message)} |`,
      );
    }
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}
