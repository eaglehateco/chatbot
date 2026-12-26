import { describe, expect, it } from 'vitest';
import {
  buildAmenityChunk,
  buildBuildingChunk,
  buildDocumentChunks,
  buildFaqChunk,
  buildPolicyChunk,
  buildProjectChunk,
  buildUnitChunk,
  estimateVietnameseTokens,
  splitDocumentChunks,
} from './index';

const FORBIDDEN_PATTERNS = [/\bnull\b/i, /\bundefined\b/i, /\bNaN\b/, /\[object Object\]/];

function assertNoForbiddenStrings(text: string): void {
  for (const pat of FORBIDDEN_PATTERNS) {
    expect(text).not.toMatch(pat);
  }
}

describe('chunk-templates & document-chunker (thuần, xác định, không null/undefined)', () => {
  it('tính xác định: chạy 100 lần cho cùng dữ liệu ra chuỗi và hash giống hệt', () => {
    const unitInput = {
      id: '11111111-1111-4111-8111-111111111111',
      code: 'A1-1205',
      building_name: 'Tòa A1',
      floor: 12,
      unit_type: '2PN',
      bedrooms: 2,
      bathrooms: 2,
      area_gross_m2: '74.00',
      area_net_m2: '68.00',
      direction: 'Đông Nam',
      balcony_direction: 'Đông Nam',
      view: 'Sông',
      price: '3200000000',
      price_note: 'Đã gồm VAT',
      status: 'available' as const,
    };

    const first = buildUnitChunk(unitInput);
    for (let i = 0; i < 100; i += 1) {
      const next = buildUnitChunk(unitInput);
      expect(next.content).toBe(first.content);
      expect(next.contentHash).toBe(first.contentHash);
      expect(next.title).toBe('Căn A1-1205');
    }
    expect(first.content).toContain('3,2 tỷ đồng');
    expect(first.content).toContain('68 m2');
    expect(first.content).toContain('Trạng thái: còn trống');
    assertNoForbiddenStrings(first.content);
  });

  it('không bao giờ in null/undefined/NaN/[object Object] ngay cả khi mọi trường tùy chọn đều null', () => {
    const chunks = [
      buildProjectChunk({
        id: 'p1',
        name: 'Dự án X',
        developer: null,
        project_type: null,
        address: null,
        district: null,
        city: null,
        handover_date: null,
        legal_status: null,
        description: null,
        highlights: [],
      }),
      buildBuildingChunk(
        { id: 'b1', name: 'Tòa A1', total_floors: null, description: null },
        'Dự án X',
      ),
      buildUnitChunk({
        id: 'u1',
        code: 'A1-01',
        building_name: null,
        floor: null,
        unit_type: null,
        bedrooms: null,
        bathrooms: null,
        area_gross_m2: null,
        area_net_m2: null,
        direction: null,
        balcony_direction: null,
        view: null,
        price: null,
        price_note: null,
        status: 'sold',
      }),
      buildAmenityChunk({
        id: 'a1',
        category: null,
        name: 'Hồ bơi',
        description: null,
        is_internal: false,
        distance_km: null,
        travel_min: null,
      }),
      buildPolicyChunk({
        id: 'pol1',
        policy_type: 'loan',
        title: 'Hỗ trợ vay',
        content: 'Vay 70%',
        valid_from: null,
        valid_to: null,
      }),
      buildFaqChunk({ id: 'f1', question: 'Có sổ chưa?', answer: 'Đang hoàn thiện.' }),
    ];

    for (const c of chunks) {
      assertNoForbiddenStrings(c.content);
      assertNoForbiddenStrings(c.title);
    }
    expect(chunks[2]?.content).toContain('chưa công bố giá');
    expect(chunks[2]?.content).toContain('Trạng thái: đã bán');
  });

  it('cắt tài liệu dài thành nhiều chunk 500-800 token có chồng lấn 80 token, không cắt giữa câu', () => {
    const sentence =
      'Dự án Sunrise Riverside tọa lạc tại Quận 7 với hệ thống công viên ven sông rộng lớn và hồ bơi vô cực hiện đại.';
    // ~114 chars per sentence -> ~33 tokens each -> 60 sentences ≈ 2000 tokens -> 3-4 chunks
    const longText = Array.from({ length: 60 }, (_, i) => `Mục ${i + 1}: ${sentence}`).join(' ');
    const chunks = splitDocumentChunks('Brochure dự án', 'v2.0', longText);

    expect(chunks.length).toBeGreaterThanOrEqual(3);
    for (const text of chunks) {
      expect(text.startsWith('Tài liệu "Brochure dự án" (phiên bản v2.0): ')).toBe(true);
      expect(estimateVietnameseTokens(text)).toBeLessThanOrEqual(820);
      expect(text.endsWith('.')).toBe(true);
      assertNoForbiddenStrings(text);
    }

    // Verify overlap: tail sentence of chunk 0 appears in chunk 1
    const c0 = chunks[0] ?? '';
    const c1 = chunks[1] ?? '';
    const lastSentenceMatch = /Mục \d+:[^.]+\.$/.exec(c0);
    expect(lastSentenceMatch?.[0]).toBeTruthy();
    expect(c1).toContain(lastSentenceMatch?.[0] ?? '');

    const docChunks = buildDocumentChunks({
      id: 'doc-1',
      title: 'Brochure',
      doc_type: 'brochure',
      version: 'v1',
      extracted_text: longText,
    });
    expect(docChunks.map((d) => d.chunkIndex)).toEqual(docChunks.map((_, i) => i));
  });
});
