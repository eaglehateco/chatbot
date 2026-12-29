import { describe, expect, it } from 'vitest';
import { DEFAULT_HANDOFF_CHANNELS, resolveHandoffChannels } from './channels';

describe('resolveHandoffChannels', () => {
  it.each([[undefined], [null], ['x'], [[]], [{}], [{ escalate_after_min: 5 }], [{ channels: 1 }]])(
    'dùng mặc định (chỉ Messenger) khi chưa cấu hình: %j',
    (config) => {
      expect(resolveHandoffChannels(config)).toEqual(DEFAULT_HANDOFF_CHANNELS);
    },
  );

  it('bật/tắt từng kênh độc lập', () => {
    expect(
      resolveHandoffChannels({
        channels: { messenger: { enabled: false }, zalo_bot: { enabled: true } },
      }),
    ).toEqual({ messenger: { enabled: false, mode: 'api' }, zalo_bot: { enabled: true } });
  });

  it('giá trị sai kiểu trở về mặc định của riêng trường đó', () => {
    expect(
      resolveHandoffChannels({
        channels: { messenger: { enabled: 'no', mode: 'webhook' }, zalo_bot: { enabled: 'true' } },
      }),
    ).toEqual({ messenger: { enabled: true, mode: 'webhook' }, zalo_bot: { enabled: false } });
  });
});
