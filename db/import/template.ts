import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import {
  SEED_AMENITIES,
  SEED_BUILDINGS,
  SEED_FAQS,
  SEED_POLICIES,
  SEED_PROJECT,
  SEED_UNITS_FINAL,
} from '../seed/data';

interface SheetSpec {
  name: string;
  columns: { header: string; key: string; width: number }[];
  dropdowns?: { colLetter: string; formula: string }[];
}

const SHEET_SPECS: readonly SheetSpec[] = [
  {
    name: 'projects',
    columns: [
      { header: 'code*', key: 'code', width: 22 },
      { header: 'name*', key: 'name', width: 28 },
      { header: 'developer', key: 'developer', width: 32 },
      { header: 'project_type', key: 'project_type', width: 26 },
      { header: 'address', key: 'address', width: 32 },
      { header: 'district', key: 'district', width: 16 },
      { header: 'city', key: 'city', width: 18 },
      { header: 'total_area_m2', key: 'total_area_m2', width: 16 },
      { header: 'total_units', key: 'total_units', width: 14 },
      { header: 'handover_date', key: 'handover_date', width: 16 },
      { header: 'legal_status', key: 'legal_status', width: 42 },
      { header: 'description', key: 'description', width: 42 },
      { header: 'highlights', key: 'highlights', width: 42 },
      { header: 'status', key: 'status', width: 16 },
    ],
    dropdowns: [{ colLetter: 'N', formula: '"upcoming,selling,sold_out,handed_over"' }],
  },
  {
    name: 'buildings',
    columns: [
      { header: 'project_code*', key: 'project_code', width: 22 },
      { header: 'name*', key: 'name', width: 18 },
      { header: 'total_floors', key: 'total_floors', width: 14 },
      { header: 'description', key: 'description', width: 44 },
    ],
  },
  {
    name: 'units',
    columns: [
      { header: 'project_code*', key: 'project_code', width: 22 },
      { header: 'building_name', key: 'building_name', width: 16 },
      { header: 'code*', key: 'code', width: 16 },
      { header: 'floor', key: 'floor', width: 10 },
      { header: 'unit_type', key: 'unit_type', width: 14 },
      { header: 'bedrooms', key: 'bedrooms', width: 12 },
      { header: 'bathrooms', key: 'bathrooms', width: 12 },
      { header: 'area_gross_m2', key: 'area_gross_m2', width: 16 },
      { header: 'area_net_m2', key: 'area_net_m2', width: 16 },
      { header: 'direction', key: 'direction', width: 16 },
      { header: 'balcony_direction', key: 'balcony_direction', width: 18 },
      { header: 'view', key: 'view', width: 18 },
      { header: 'price', key: 'price', width: 18 },
      { header: 'price_per_m2', key: 'price_per_m2', width: 16 },
      { header: 'price_note', key: 'price_note', width: 32 },
      { header: 'status*', key: 'status', width: 14 },
      { header: 'floorplan_url', key: 'floorplan_url', width: 28 },
    ],
    dropdowns: [{ colLetter: 'P', formula: '"available,reserved,sold"' }],
  },
  {
    name: 'amenities',
    columns: [
      { header: 'project_code*', key: 'project_code', width: 22 },
      { header: 'category', key: 'category', width: 16 },
      { header: 'name*', key: 'name', width: 32 },
      { header: 'description', key: 'description', width: 44 },
      { header: 'is_internal', key: 'is_internal', width: 14 },
      { header: 'distance_km', key: 'distance_km', width: 14 },
      { header: 'travel_min', key: 'travel_min', width: 14 },
    ],
    dropdowns: [{ colLetter: 'E', formula: '"1,0,có,không"' }],
  },
  {
    name: 'sales_policies',
    columns: [
      { header: 'project_code*', key: 'project_code', width: 22 },
      { header: 'policy_type*', key: 'policy_type', width: 16 },
      { header: 'title*', key: 'title', width: 34 },
      { header: 'content*', key: 'content', width: 52 },
      { header: 'valid_from', key: 'valid_from', width: 16 },
      { header: 'valid_to', key: 'valid_to', width: 16 },
    ],
    dropdowns: [{ colLetter: 'B', formula: '"payment,discount,loan,booking,other"' }],
  },
  {
    name: 'faqs',
    columns: [
      { header: 'project_code*', key: 'project_code', width: 22 },
      { header: 'question*', key: 'question', width: 40 },
      { header: 'answer*', key: 'answer', width: 56 },
    ],
  },
];

function addGuideSheet(workbook: ExcelJS.Workbook): void {
  const ws = workbook.addWorksheet('HUONG_DAN');
  ws.columns = [
    { header: 'Sheet', key: 'sheet', width: 18 },
    { header: 'Cột', key: 'col', width: 22 },
    { header: 'Bắt buộc', key: 'req', width: 12 },
    { header: 'Giải thích & giá trị hợp lệ', key: 'desc', width: 72 },
  ];
  ws.getRow(1).font = { bold: true };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2F0D9' } };

  const guideRows: [string, string, string, string][] = [
    [
      'CHUNG',
      'Quy tắc chung',
      '-',
      'Cột có dấu * là BẮT BUỘC. Dòng chữ xám in nghiêng trong file mẫu là ví dụ, hãy xóa/thay bằng dữ liệu thật. Sheet không cần cập nhật có thể xóa khỏi file (hệ thống không xóa dữ liệu cũ của sheet đó).',
    ],
    [
      'projects',
      'code*',
      'Có',
      'Mã dự án duy nhất (chữ không dấu, số, gạch ngang - hoặc gạch dưới _, ví dụ: sunrise-riverside).',
    ],
    ['projects', 'name*', 'Có', 'Tên hiển thị của dự án.'],
    [
      'projects',
      'handover_date',
      'Không',
      'Ngày bàn giao dự kiến, hỗ trợ dd/mm/yyyy hoặc yyyy-mm-dd (ví dụ 31/12/2027).',
    ],
    [
      'projects',
      'highlights',
      'Không',
      'Các điểm nổi bật ngăn cách bằng dấu | (ví dụ: View sông | Hồ bơi tầng 5).',
    ],
    [
      'projects',
      'status',
      'Không',
      'Một trong: upcoming, selling (mặc định), sold_out, handed_over.',
    ],
    [
      'buildings',
      'project_code*',
      'Có',
      'Khớp mã dự án ở sheet projects hoặc dự án đã có trong hệ thống.',
    ],
    ['buildings', 'name*', 'Có', 'Tên tòa/phân khu duy nhất trong cùng dự án (ví dụ: Tòa A1).'],
    [
      'units',
      'code*',
      'Có',
      'Mã căn duy nhất trong cùng dự án (ví dụ: A1-1205). Định dạng ô kiểu Text để Excel không đổi thành ngày.',
    ],
    [
      'units',
      'building_name',
      'Không',
      'Tên tòa phải khớp đúng cột name trong sheet buildings của cùng dự án.',
    ],
    [
      'units',
      'bedrooms / bathrooms / floor',
      'Không',
      'Số nguyên: bedrooms (0-10), bathrooms (0-10), floor (-5 đến 120).',
    ],
    [
      'units',
      'area_gross_m2 / area_net_m2',
      'Không',
      'Diện tích > 0 (ví dụ: 68,5 hoặc 68.5). Diện tích thông thủy nên <= tim tường.',
    ],
    [
      'units',
      'price',
      'Không',
      'Giá bán cả căn, VND (>= 0), chấp nhận 3200000000, 3.200.000.000 hoặc 3,2 tỷ; không nhập khoảng giá hay đơn giá/m2. Để TRỐNG nếu chưa công bố giá (KHÔNG điền 0).',
    ],
    [
      'units',
      'price_per_m2',
      'Không',
      'Đơn giá/m2 VND. Nếu để trống hệ thống giữ trống (không tự chia).',
    ],
    [
      'units',
      'status*',
      'Có',
      'Một trong: available (còn trống), reserved (giữ chỗ), sold (đã bán).',
    ],
    [
      'amenities',
      'is_internal',
      'Không',
      'Tiện ích nội khu hay xung quanh: nhập 1/0, true/false hoặc có/không (mặc định: 1).',
    ],
    [
      'amenities',
      'distance_km / travel_min',
      'Không',
      'Khoảng cách (km >= 0) và thời gian di chuyển (phút >= 0).',
    ],
    ['sales_policies', 'policy_type*', 'Có', 'Một trong: payment, discount, loan, booking, other.'],
    [
      'sales_policies',
      'valid_from / valid_to',
      'Không',
      'Ngày hiệu lực (dd/mm/yyyy hoặc yyyy-mm-dd). valid_to phải >= valid_from.',
    ],
    [
      'faqs',
      'question* / answer*',
      'Có',
      'Câu hỏi và câu trả lời đã được đội kinh doanh duyệt. Tránh trùng câu hỏi.',
    ],
  ];

  for (const [sheet, col, req, desc] of guideRows) {
    ws.addRow({ sheet, col, req, desc });
  }
}

function setupSheetStructure(workbook: ExcelJS.Workbook, spec: SheetSpec): ExcelJS.Worksheet {
  const ws = workbook.addWorksheet(spec.name);
  ws.columns = spec.columns;
  const headerRow = ws.getRow(1);
  headerRow.font = { bold: true };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9E1F2' } };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  return ws;
}

function applyDropdownValidations(sheets: Map<string, ExcelJS.Worksheet>): void {
  for (const spec of SHEET_SPECS) {
    if (!spec.dropdowns) continue;
    const ws = sheets.get(spec.name);
    if (!ws) continue;
    for (const dd of spec.dropdowns) {
      for (let r = 2; r <= 500; r += 1) {
        ws.getCell(`${dd.colLetter}${r}`).dataValidation = {
          type: 'list',
          allowBlank: true,
          formulae: [dd.formula],
          showErrorMessage: true,
          errorTitle: 'Giá trị không hợp lệ',
          error: 'Vui lòng chọn giá trị từ danh sách thả xuống.',
        };
      }
    }
  }
}

function styleExampleRow(row: ExcelJS.Row): void {
  row.font = { italic: true, color: { argb: 'FF666666' } };
}

/**
 * Generates an empty business Excel template (`pnpm import:template <out.xlsx>`)
 * with `HUONG_DAN`, bold `*` headers, 2 italic/gray example rows per sheet, and dropdown validations.
 */
export async function generateTemplateWorkbook(outPath: string): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  addGuideSheet(workbook);

  const sheets = new Map<string, ExcelJS.Worksheet>();
  for (const spec of SHEET_SPECS) {
    sheets.set(spec.name, setupSheetStructure(workbook, spec));
  }

  const projectsWs = sheets.get('projects')!;
  styleExampleRow(
    projectsWs.addRow({
      code: 'du-an-mau-01',
      name: 'Chung cư Mẫu Ánh Dương',
      developer: 'Công ty Mẫu ABC',
      project_type: 'Chung cư cao tầng',
      address: 'Số 10 Đường Mẫu',
      district: 'Quận 7',
      city: 'TP. Hồ Chí Minh',
      total_area_m2: 20000,
      total_units: 800,
      handover_date: '31/12/2027',
      legal_status: 'Đã có quy hoạch 1/500 và giấy phép xây dựng (ví dụ)',
      description: 'Mô tả tổng quan dự án mẫu 1',
      highlights: 'View sông | Hồ bơi tầng 5 | 3 hầm đỗ xe',
      status: 'selling',
    }),
  );
  styleExampleRow(
    projectsWs.addRow({
      code: 'du-an-mau-02',
      name: 'Khu nhà phố Mẫu Ven Công Viên',
      developer: 'Công ty Mẫu XYZ',
      project_type: 'Nhà phố liền kề',
      address: 'Số 25 Đường Công Viên',
      district: 'TP. Thủ Đức',
      city: 'TP. Hồ Chí Minh',
      total_area_m2: 35000,
      total_units: 250,
      handover_date: '2028-06-30',
      legal_status: 'Sổ hồng riêng từng căn (ví dụ)',
      description: 'Mô tả tổng quan dự án mẫu 2',
      highlights: 'Công viên 2 ha | An ninh 24/7',
      status: 'upcoming',
    }),
  );

  const buildingsWs = sheets.get('buildings')!;
  styleExampleRow(
    buildingsWs.addRow({
      project_code: 'du-an-mau-01',
      name: 'Tòa A1',
      total_floors: 35,
      description: 'Tòa mặt sông hướng Đông Nam (ví dụ)',
    }),
  );
  styleExampleRow(
    buildingsWs.addRow({
      project_code: 'du-an-mau-01',
      name: 'Tòa A2',
      total_floors: 30,
      description: 'Tòa trung tâm gần hồ bơi (ví dụ)',
    }),
  );

  const unitsWs = sheets.get('units')!;
  styleExampleRow(
    unitsWs.addRow({
      project_code: 'du-an-mau-01',
      building_name: 'Tòa A1',
      code: 'A1-1205',
      floor: 12,
      unit_type: '2PN',
      bedrooms: 2,
      bathrooms: 2,
      area_gross_m2: 74,
      area_net_m2: 68,
      direction: 'Đông Nam',
      balcony_direction: 'Đông Nam',
      view: 'Sông',
      price: '3.200.000.000',
      price_per_m2: '47.058.824',
      price_note: 'Đã gồm VAT, chưa kinh phí bảo trì',
      status: 'available',
      floorplan_url: '',
    }),
  );
  styleExampleRow(
    unitsWs.addRow({
      project_code: 'du-an-mau-01',
      building_name: 'Tòa A2',
      code: 'A2-0501',
      floor: 5,
      unit_type: 'Studio',
      bedrooms: 0,
      bathrooms: 1,
      area_gross_m2: 35,
      area_net_m2: 32,
      direction: 'Nam',
      balcony_direction: 'Nam',
      view: 'Hồ bơi',
      price: '',
      price_per_m2: '',
      price_note: 'Chưa công bố giá (để trống, không nhập 0)',
      status: 'available',
      floorplan_url: '',
    }),
  );

  const amenitiesWs = sheets.get('amenities')!;
  styleExampleRow(
    amenitiesWs.addRow({
      project_code: 'du-an-mau-01',
      category: 'thể thao',
      name: 'Hồ bơi vô cực tầng 5',
      description: 'Dài 50m, mở cửa 6h-21h (ví dụ)',
      is_internal: '1',
      distance_km: 0,
      travel_min: 1,
    }),
  );
  styleExampleRow(
    amenitiesWs.addRow({
      project_code: 'du-an-mau-01',
      category: 'giáo dục',
      name: 'Trường quốc tế Mẫu',
      description: 'Cách cổng dự án 1,5 km (ví dụ)',
      is_internal: '0',
      distance_km: 1.5,
      travel_min: 5,
    }),
  );

  const policiesWs = sheets.get('sales_policies')!;
  styleExampleRow(
    policiesWs.addRow({
      project_code: 'du-an-mau-01',
      policy_type: 'payment',
      title: 'Tiến độ thanh toán chuẩn (ví dụ)',
      content: 'Đặt cọc 100 triệu, đợt 1 thanh toán 20% khi ký HĐMB...',
      valid_from: '01/01/2026',
      valid_to: '31/12/2027',
    }),
  );
  styleExampleRow(
    policiesWs.addRow({
      project_code: 'du-an-mau-01',
      policy_type: 'discount',
      title: 'Chiết khấu thanh toán nhanh (ví dụ)',
      content: 'Chiết khấu 4% khi thanh toán 70% trong 30 ngày.',
      valid_from: '2026-01-01',
      valid_to: '2027-06-30',
    }),
  );

  const faqsWs = sheets.get('faqs')!;
  styleExampleRow(
    faqsWs.addRow({
      project_code: 'du-an-mau-01',
      question: 'Dự án dự kiến bàn giao khi nào? (ví dụ)',
      answer: 'Dự kiến bàn giao vào Quý 4/2027.',
    }),
  );
  styleExampleRow(
    faqsWs.addRow({
      project_code: 'du-an-mau-01',
      question: 'Dự án có hồ bơi không? (ví dụ)',
      answer: 'Có hồ bơi vô cực tầng 5 mở cửa 6h00 - 21h00.',
    }),
  );

  applyDropdownValidations(sheets);
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  await workbook.xlsx.writeFile(outPath);
}

/**
 * Generates `db/import/templates/du-an-mau.xlsx` populated with the exact T01 seed dataset
 * ("Sunrise Riverside") so business and QA teams can compare directly against seed data.
 */
export async function generateSampleSeedWorkbook(outPath: string): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  addGuideSheet(workbook);

  const sheets = new Map<string, ExcelJS.Worksheet>();
  for (const spec of SHEET_SPECS) {
    sheets.set(spec.name, setupSheetStructure(workbook, spec));
  }

  sheets.get('projects')!.addRow({
    code: SEED_PROJECT.code,
    name: SEED_PROJECT.name,
    developer: SEED_PROJECT.developer,
    project_type: SEED_PROJECT.project_type,
    address: SEED_PROJECT.address,
    district: SEED_PROJECT.district,
    city: SEED_PROJECT.city,
    total_area_m2: SEED_PROJECT.total_area_m2,
    total_units: SEED_PROJECT.total_units,
    handover_date: SEED_PROJECT.handover_date,
    legal_status: SEED_PROJECT.legal_status,
    description: SEED_PROJECT.description,
    highlights: SEED_PROJECT.highlights.join(' | '),
    status: SEED_PROJECT.status,
  });

  const buildingsWs = sheets.get('buildings')!;
  for (const b of SEED_BUILDINGS) {
    buildingsWs.addRow({
      project_code: SEED_PROJECT.code,
      name: b.name,
      total_floors: b.total_floors,
      description: b.description,
    });
  }

  const unitsWs = sheets.get('units')!;
  for (const u of SEED_UNITS_FINAL) {
    unitsWs.addRow({
      project_code: SEED_PROJECT.code,
      building_name: u.building,
      code: u.code,
      floor: u.floor,
      unit_type: u.unit_type,
      bedrooms: u.bedrooms,
      bathrooms: u.bathrooms,
      area_gross_m2: u.area_gross_m2,
      area_net_m2: u.area_net_m2,
      direction: u.direction,
      balcony_direction: u.balcony_direction,
      view: u.view,
      price: u.price ?? '',
      price_per_m2: u.price_per_m2 ?? '',
      price_note: u.price_note,
      status: u.status,
      floorplan_url: '',
    });
  }

  const amenitiesWs = sheets.get('amenities')!;
  for (const a of SEED_AMENITIES) {
    amenitiesWs.addRow({
      project_code: SEED_PROJECT.code,
      category: a.category,
      name: a.name,
      description: a.description,
      is_internal: a.is_internal ? '1' : '0',
      distance_km: a.distance_km,
      travel_min: a.travel_min,
    });
  }

  const policiesWs = sheets.get('sales_policies')!;
  for (const p of SEED_POLICIES) {
    policiesWs.addRow({
      project_code: SEED_PROJECT.code,
      policy_type: p.policy_type,
      title: p.title,
      content: p.content,
      valid_from: p.valid_from,
      valid_to: p.valid_to,
    });
  }

  const faqsWs = sheets.get('faqs')!;
  for (const f of SEED_FAQS) {
    faqsWs.addRow({
      project_code: SEED_PROJECT.code,
      question: f.question,
      answer: f.answer,
    });
  }

  applyDropdownValidations(sheets);
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  await workbook.xlsx.writeFile(outPath);
}
