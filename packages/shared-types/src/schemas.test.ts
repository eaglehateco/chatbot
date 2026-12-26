import { describe, expect, it } from 'vitest';
import {
  AppError,
  ChatMessageRequestSchema,
  ErrorResponseSchema,
  HANDOFF_REPLY,
  HUMAN_REQUEST_REPLY,
  LeadRequestSchema,
  LLMError,
  LlmOutputSchema,
  MessengerError,
  OUT_OF_SCOPE_REPLY,
  ProfileUpdatesSchema,
  SseEventSchema,
  SseEventSchemas,
  TECH_ERROR_REPLY,
  TIMEOUT_REPLY,
  type ProfileUpdates,
} from './index';

describe('LeadRequestSchema', () => {
  const baseLead = {
    full_name: 'Nguyễn Văn Nam',
    phone: '0912345678',
    email: null,
    consent: true as const,
    consent_version: '2026-12-v1',
    turnstile_token: 'tok_test_123',
    source_url: 'https://abc.vn/du-an-sunrise',
    utm: { source: 'facebook', campaign: 't12' },
  };

  it('chấp nhận lead hợp lệ chỉ có SĐT', () => {
    const parsed = LeadRequestSchema.safeParse(baseLead);
    expect(parsed.success).toBe(true);
  });

  it('chấp nhận lead hợp lệ chỉ có email', () => {
    const parsed = LeadRequestSchema.safeParse({
      full_name: 'Trần Thị Mai',
      phone: null,
      email: 'mai@example.com',
      consent: true,
      consent_version: '2026-12-v1',
    });
    expect(parsed.success).toBe(true);
  });

  it('chấp nhận SĐT định dạng +84 và có dấu chấm/khoảng trắng', () => {
    const parsed = LeadRequestSchema.safeParse({
      ...baseLead,
      phone: '+84 912.345.678',
    });
    expect(parsed.success).toBe(true);
  });

  it('từ chối khi thiếu consent hoặc consent=false', () => {
    expect(LeadRequestSchema.safeParse({ ...baseLead, consent: false }).success).toBe(false);
    const { consent: _c, ...withoutConsent } = baseLead;
    expect(LeadRequestSchema.safeParse(withoutConsent).success).toBe(false);
  });

  it('từ chối khi thiếu cả SĐT lẫn email', () => {
    const parsed = LeadRequestSchema.safeParse({
      full_name: 'Nguyễn Văn Nam',
      phone: null,
      email: null,
      consent: true,
      consent_version: '2026-12-v1',
    });
    expect(parsed.success).toBe(false);
  });

  it.each(['(+84)912345678', '(84) 912 345 678', '+84 912 345 678', '091.234.5678'])(
    'chấp nhận mọi kiểu viết SĐT mà normalizePhoneVN hiểu: %s',
    (phone) => {
      expect(LeadRequestSchema.safeParse({ ...baseLead, phone }).success).toBe(true);
    },
  );

  it('từ chối SĐT không hợp lệ hoặc tên quá ngắn', () => {
    expect(LeadRequestSchema.safeParse({ ...baseLead, phone: '12345' }).success).toBe(false);
    expect(LeadRequestSchema.safeParse({ ...baseLead, full_name: 'A' }).success).toBe(false);
  });

  it('làm sạch họ tên và từ chối chuỗi toàn ký hiệu, số', () => {
    const parse = (full_name: string) => LeadRequestSchema.safeParse({ ...baseLead, full_name });
    expect(parse('  Nguyễn \u0000\n  Văn   Nam ').data?.full_name).toBe('Nguyễn Văn Nam');
    for (const bad of ['!!!---', '12345', ' \u0007A ', 'a'.repeat(81)]) {
      expect(parse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('source_url chỉ giữ http/https, cắt 500 ký tự, giá trị hỏng không làm mất đăng ký', () => {
    const parse = (source_url: string) =>
      LeadRequestSchema.parse({ ...baseLead, source_url }).source_url;
    expect(parse('https://abc.vn/du-an')).toBe('https://abc.vn/du-an');
    expect(parse(`https://abc.vn/?q=${'a'.repeat(3000)}`)).toHaveLength(500);
    for (const bad of ['javascript:alert(1)', 'file:///C:/a.html', 'khong-phai-url', '']) {
      expect(parse(bad), bad).toBeUndefined();
    }
  });

  it('utm chỉ giữ 5 khóa cho phép và cắt 100 ký tự', () => {
    const parsed = LeadRequestSchema.parse({
      ...baseLead,
      utm: { source: ' facebook ', term: 'x'.repeat(300), content: 5, medium: '', fbclid: 'abc' },
    });
    expect(parsed.utm).toEqual({ source: 'facebook', term: 'x'.repeat(100) });
  });

  it('project_hint nhận UUID; sai định dạng thì bỏ qua thay vì từ chối', () => {
    const id = 'AAAAAAAA-1111-4111-8111-111111111111';
    const parse = (project_hint: unknown) =>
      LeadRequestSchema.safeParse({ ...baseLead, project_hint });
    expect(parse(id).data?.project_hint).toBe(id.toLowerCase());
    expect(parse('SUNRISE_RIVERSIDE')).toMatchObject({ success: true });
    expect(parse('SUNRISE_RIVERSIDE').data?.project_hint).toBeUndefined();
    expect(parse(undefined).success).toBe(true);
    expect(parse(123).success).toBe(false);
  });

  it('từ chối trường thừa', () => {
    expect(LeadRequestSchema.safeParse({ ...baseLead, extra: 'bad' }).success).toBe(false);
  });
});

describe('ChatMessageRequestSchema', () => {
  const validMsg = {
    session_id: '11111111-1111-4111-8111-111111111111',
    client_msg_id: '22222222-2222-4222-8222-222222222222',
    message: 'Có căn 2 phòng ngủ dưới 3,5 tỷ không?',
  };

  it('chấp nhận tin nhắn hợp lệ', () => {
    expect(ChatMessageRequestSchema.safeParse(validMsg).success).toBe(true);
  });

  it('từ chối tin nhắn rỗng hoặc vượt quá 1.000 ký tự', () => {
    expect(ChatMessageRequestSchema.safeParse({ ...validMsg, message: '   ' }).success).toBe(false);
    expect(
      ChatMessageRequestSchema.safeParse({ ...validMsg, message: 'a'.repeat(1001) }).success,
    ).toBe(false);
  });

  it('từ chối session_id không phải UUID', () => {
    expect(
      ChatMessageRequestSchema.safeParse({ ...validMsg, session_id: 'not-uuid' }).success,
    ).toBe(false);
  });
});

describe('LlmOutputSchema & ProfileUpdatesSchema', () => {
  const validOutput = {
    intent: 'unit_search' as const,
    answerable: true,
    answer: 'Chào anh Nam, với ngân sách 3,5 tỷ mình gợi ý căn A1-1205.',
    source_ids: ['chunk-1', 'unit-1'],
    profile_updates: {
      budget_max: 3_500_000_000,
      bedrooms: 2,
      purpose: 'o' as const,
    },
    suggested_next_question: 'Anh ưu tiên view sông hay gần thang máy ạ?',
    needs_human: false,
  };

  it('chấp nhận LlmOutput hợp lệ và khớp kiểu ProfileUpdates', () => {
    const parsed = LlmOutputSchema.safeParse(validOutput);
    expect(parsed.success).toBe(true);
    if (parsed.success && parsed.data.profile_updates) {
      const updates: ProfileUpdates = parsed.data.profile_updates;
      expect(updates.bedrooms).toBe(2);
    }
  });

  it('từ chối LlmOutput có trường thừa (additionalProperties: false)', () => {
    const parsed = LlmOutputSchema.safeParse({ ...validOutput, unexpected: true });
    expect(parsed.success).toBe(false);
  });

  it('từ chối LlmOutput có answer vượt quá 1.200 ký tự', () => {
    const parsed = LlmOutputSchema.safeParse({ ...validOutput, answer: 'x'.repeat(1201) });
    expect(parsed.success).toBe(false);
  });

  it('từ chối suggested_next_question vượt quá 200 ký tự', () => {
    const parsed = LlmOutputSchema.safeParse({
      ...validOutput,
      suggested_next_question: 'q'.repeat(201),
    });
    expect(parsed.success).toBe(false);
  });

  it('từ chối profile_updates sai khoảng bedrooms hoặc thừa trường', () => {
    expect(ProfileUpdatesSchema.safeParse({ bedrooms: 11 }).success).toBe(false);
    expect(ProfileUpdatesSchema.safeParse({ bedrooms: -1 }).success).toBe(false);
    expect(ProfileUpdatesSchema.safeParse({ unknown_key: 1 }).success).toBe(false);
  });
});

describe('ErrorResponseSchema & SseEventSchemas', () => {
  it('xác thực ErrorResponse hợp lệ và từ chối mã lỗi lạ', () => {
    expect(
      ErrorResponseSchema.safeParse({
        error: { code: 'VALIDATION_ERROR', message: 'Dữ liệu sai', trace_id: 'abc-123' },
      }).success,
    ).toBe(true);
    expect(
      ErrorResponseSchema.safeParse({
        error: { code: 'UNKNOWN_CODE', message: 'Dữ liệu sai', trace_id: 'abc-123' },
      }).success,
    ).toBe(false);
  });

  it('xác thực các sự kiện SSE meta, status, delta, final', () => {
    expect(
      SseEventSchemas.meta.safeParse({
        message_id: '11111111-1111-4111-8111-111111111111',
        trace_id: '22222222-2222-4222-8222-222222222222',
      }).success,
    ).toBe(true);

    expect(SseEventSchemas.status.safeParse({ stage: 'searching' }).success).toBe(true);
    expect(SseEventSchemas.delta.safeParse({ text: 'Xin chào' }).success).toBe(true);
    expect(
      SseEventSchemas.final.safeParse({
        answerable: true,
        handoff: false,
        suggested_next_question: 'Anh cần xem thêm căn nào ạ?',
        source_count: 3,
      }).success,
    ).toBe(true);
    expect(
      SseEventSchemas.final.safeParse({
        answerable: false,
        handoff: true,
        ticket_no: 1042,
      }).success,
    ).toBe(true);

    expect(
      SseEventSchema.safeParse({
        event: 'final',
        data: { answerable: false, handoff: true, ticket_no: 1042 },
      }).success,
    ).toBe(true);

    expect(
      SseEventSchema.safeParse({
        event: 'delta',
        data: { text: 'ok', extra: 1 },
      }).success,
    ).toBe(false);
  });

  it('khởi tạo đúng các lớp lỗi và xuất đủ 5 câu mẫu cố định', () => {
    const appErr = new AppError('NOT_FOUND', 404, 'Không tìm thấy');
    expect(appErr.code).toBe('NOT_FOUND');
    expect(appErr.httpStatus).toBe(404);

    const llmErr = new LLMError('TIMEOUT', true, 'Hết giờ');
    expect(llmErr.retryable).toBe(true);

    const metaErr = new MessengerError('WINDOW_CLOSED', false, 'Ngoài cửa sổ 24h');
    expect(metaErr.code).toBe('WINDOW_CLOSED');

    expect(HANDOFF_REPLY).toContain('chăm sóc khách hàng');
    expect(TIMEOUT_REPLY).toContain('thêm thời gian');
    expect(TECH_ERROR_REPLY).toContain('hệ thống đang bận');
    expect(HUMAN_REQUEST_REPLY).toContain('báo tư vấn viên');
    expect(OUT_OF_SCOPE_REPLY).toContain('bất động sản');
  });
});
