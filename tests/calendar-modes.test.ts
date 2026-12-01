import { describe, expect, it } from 'vitest';
import { CALENDAR_MODES, calendarMode } from '../src/sim/calendarModes';
import { FULL_DAY_MINUTES, FULL_WEEK_MINUTES, dayDuration, hourOfDay, weekDuration } from '../src/sim/calendar';
import type { WorldState } from '../src/sim/types';

const world = (continuousTime = true) =>
  ({ options: { continuousTime } } as Pick<WorldState, 'options'>);

describe('unified RTS calendar', () => {
  it('runs 24-hour days from midnight and 10,080-minute seven-day weeks unconditionally', () => {
    expect(calendarMode()).toBe(CALENDAR_MODES.rts);
    expect(calendarMode(true)).toBe(CALENDAR_MODES.rts);
    expect(dayDuration()).toBe(FULL_DAY_MINUTES);
    expect(weekDuration(world(true))).toBe(FULL_WEEK_MINUTES);
    expect(hourOfDay(0)).toBe(0);
    expect(hourOfDay(23 * 60 + 59)).toBeCloseTo(23 + 59 / 60);
    expect(hourOfDay(FULL_DAY_MINUTES)).toBe(0);
  });
});
