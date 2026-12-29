import { describe, expect, it } from 'vitest';
import { DEFAULT_HANDOFF_CHANNELS } from '@app/shared-types';
import { applyChannelChanges } from './handoff-channels';

describe('applyChannelChanges', () => {
  it('chỉ đổi kênh được nêu, giữ nguyên phần còn lại', () => {
    expect(applyChannelChanges(DEFAULT_HANDOFF_CHANNELS, { zalo: 'on' })).toEqual({
      messenger: { enabled: true, mode: 'api' },
      zalo_bot: { enabled: true },
    });
    expect(
      applyChannelChanges(DEFAULT_HANDOFF_CHANNELS, { messenger: 'off', messengerMode: 'webhook' }),
    ).toEqual({ messenger: { enabled: false, mode: 'webhook' }, zalo_bot: { enabled: false } });
  });

  it.each([{ zalo: 'yes' }, { messenger: '1' }, { messengerMode: 'sms' }])(
    'từ chối giá trị lạ %j',
    (changes) => {
      expect(() => applyChannelChanges(DEFAULT_HANDOFF_CHANNELS, changes)).toThrow(/chỉ nhận/);
    },
  );
});
