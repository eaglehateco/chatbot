import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { SHEET_NAMES, type RawRow, type SheetName, type WorkbookData } from './types';

const SHEET_NAME_MAP = new Map<string, SheetName>(SHEET_NAMES.map((name) => [name, name]));

export function normalizeCellString(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/[\u00A0\u202F]/g, ' ')
    .trim();
}

export function normalizeHeader(raw: string): string {
  return normalizeCellString(raw).replace(/\*+$/g, '').trim().toLowerCase().replace(/\s+/g, '_');
}

function formatDateUtc(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Stands for a formula cell with no saved result: either never calculated or evaluating to "".
 * Reported as an error instead of being read as blank, which could wipe a price.
 */
export const EMPTY_FORMULA_RESULT = '#EMPTY_FORMULA!';

/**
 * A numeric cell is always a decimal, while text such as "25.000" may mean 25 thousand. Padding to
 * 4 decimals ("68.125" -> "68.1250") keeps the two distinguishable for the validator.
 */
function numberToString(value: number): string {
  const str = String(value);
  return /^-?\d+\.\d{3}$/.test(str) ? `${str}0` : str;
}

function extractValueToString(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return normalizeCellString(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    return numberToString(value);
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value instanceof Date) return formatDateUtc(value);

  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return normalizeCellString(value.richText.map((part) => part.text).join(''));
    }
    // Excel error such as #REF! or #N/A: keep the text so the validator reports the exact cell
    if ('error' in value) return String(value.error);
    if ('formula' in value || 'sharedFormula' in value) {
      const result = (value as ExcelJS.CellFormulaValue).result;
      return result === undefined || result === null || result === ''
        ? EMPTY_FORMULA_RESULT
        : extractValueToString(result);
    }
    if ('text' in value && typeof value.text === 'string') {
      return normalizeCellString(value.text);
    }
    if ('hyperlink' in value && typeof value.hyperlink === 'string') {
      return normalizeCellString(value.hyperlink);
    }
  }
  return '';
}

export function extractRawCellString(cell: ExcelJS.Cell): string {
  return extractValueToString(cell.value);
}

/**
 * Reads an Excel `.xlsx` workbook, extracting all known sheets (`projects`, `buildings`,
 * `units`, `amenities`, `sales_policies`, `faqs`). Unknown sheets (such as `HUONG_DAN`) are ignored.
 */
export async function readXlsxFile(filePath: string): Promise<WorkbookData> {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Không tìm thấy file Excel: ${filePath}`);
  }
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);

  const result: WorkbookData = {};

  for (const worksheet of workbook.worksheets) {
    const normalizedSheetName = normalizeCellString(worksheet.name).toLowerCase();
    const matchedName = SHEET_NAME_MAP.get(normalizedSheetName);
    if (!matchedName) continue;

    const headerRow = worksheet.getRow(1);
    const headers = new Map<number, string>();
    headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      const h = normalizeHeader(extractRawCellString(cell));
      if (h.length > 0) {
        headers.set(colNumber, h);
      }
    });

    const rows: RawRow[] = [];
    for (let r = 2; r <= worksheet.rowCount; r += 1) {
      const row = worksheet.getRow(r);
      const values: Record<string, string> = {};
      let hasAnyValue = false;

      for (const [colIdx, colName] of headers.entries()) {
        const str = extractRawCellString(row.getCell(colIdx));
        values[colName] = str;
        // Formulas pre-filled below the last data row evaluate to "" and must not create rows
        if (str.length > 0 && str !== EMPTY_FORMULA_RESULT) hasAnyValue = true;
      }

      if (hasAnyValue) {
        rows.push({ rowNumber: r, values });
      }
    }

    result[matchedName] = rows;
  }

  return result;
}

/**
 * RFC-4180 compliant CSV parser supporting UTF-8 BOM, quoted commas, escaped quotes `""`,
 * and embedded newlines inside quotes.
 */
export function parseCsvContent(content: string): string[][] {
  const text = content.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(normalizeCellString(currentField));
      currentField = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') {
        i += 1;
      }
      currentRow.push(normalizeCellString(currentField));
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else if (ch === '\n') {
      currentRow.push(normalizeCellString(currentField));
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(normalizeCellString(currentField));
    rows.push(currentRow);
  }

  return rows;
}

/**
 * Reads CSV files from a directory (`projects.csv`, `buildings.csv`, `units.csv`, etc.).
 * Missing sheet files are skipped without deleting existing DB records for those sheets.
 */
export async function readCsvDir(dirPath: string): Promise<WorkbookData> {
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
    throw new Error(`Không tìm thấy thư mục CSV: ${dirPath}`);
  }

  const entries = fs.readdirSync(dirPath);
  const filesByLower = new Map(entries.map((e) => [e.toLowerCase(), e]));
  const result: WorkbookData = {};

  for (const sheetName of SHEET_NAMES) {
    const actualFile = filesByLower.get(`${sheetName}.csv`);
    if (!actualFile) continue;

    const fullPath = path.join(dirPath, actualFile);
    const rawText = fs.readFileSync(fullPath, 'utf8');
    const matrix = parseCsvContent(rawText);
    if (matrix.length === 0) {
      result[sheetName] = [];
      continue;
    }

    const headerCells = matrix[0] ?? [];
    const headers = headerCells.map((h) => normalizeHeader(h));
    const rows: RawRow[] = [];

    for (let r = 1; r < matrix.length; r += 1) {
      const cells = matrix[r] ?? [];
      const values: Record<string, string> = {};
      let hasAnyValue = false;

      for (let c = 0; c < headers.length; c += 1) {
        const colName = headers[c];
        if (!colName) continue;
        const val = cells[c] ?? '';
        values[colName] = val;
        if (val.length > 0) hasAnyValue = true;
      }

      if (hasAnyValue) {
        rows.push({ rowNumber: r + 1, values });
      }
    }

    result[sheetName] = rows;
  }

  return result;
}
