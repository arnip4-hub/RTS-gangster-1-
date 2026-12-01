/**
 * Pure RTS calendar: every playable campaign runs on a continuous seven-day ×
 * 24-hour live clock. Classic 5-day constants survive only in constants.ts for
 * migrating historical save snapshots on load.
 */
export const FULL_DAY_MINUTES = 24 * 60;
export const FULL_WEEK_MINUTES = 7 * FULL_DAY_MINUTES;

export const CALENDAR_MODES = {
  rts: { dayMinutes: FULL_DAY_MINUTES, weekMinutes: FULL_WEEK_MINUTES, startHour: 0 },
} as const;

export function calendarMode(_continuous = true) {
  return CALENDAR_MODES.rts;
}
