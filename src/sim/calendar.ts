import type { WorldState } from './types';
import { FULL_DAY_MINUTES, FULL_WEEK_MINUTES } from './calendarModes';

export { FULL_DAY_MINUTES, FULL_WEEK_MINUTES } from './calendarModes';

/** Pure RTS uses complete 24-hour days and seven-day weeks (10,080 minutes). */
export function dayDuration(_continuous = true): number {
  return FULL_DAY_MINUTES;
}

export function weekDuration(_w?: Pick<WorldState, 'options'>): number {
  return FULL_WEEK_MINUTES;
}

export function hourOfDay(minute: number, _continuous = true): number {
  return ((minute % FULL_DAY_MINUTES) / 60) % 24;
}

/** Absolute clock used by movement, combat and traffic across a settlement. */
export function campaignMinute(w: WorldState, minute = w.minute): number {
  return (w.week - 1) * FULL_WEEK_MINUTES + minute;
}

/** Keep the absolute offset for fields stamped by week index. */
export function stampedMinute(w: WorldState): number {
  return w.week * FULL_WEEK_MINUTES + w.minute;
}
