import { describe, expect, it } from 'vitest';
import { weekTime24, weekTime } from '../src/ui/WeekClock';
import { DAY_START_HOUR } from '../src/sim/constants';

describe('digital live clock', () => {
  it('uses the full 24-hour clock in continuous mode', () => {
    expect(weekTime24(0,true)).toBe('00:00');
    expect(weekTime24(13*60+5,true)).toBe('13:05');
    expect(weekTime24(24*60+7,true)).toBe('00:07');
  });
  it('retains the classic day-start offset and legacy display', () => {
    expect(weekTime24(5)).toBe(String(DAY_START_HOUR).padStart(2,'0')+':05');
    expect(weekTime(13*60+5,true)).toBe('1:05 pm');
  });
});
