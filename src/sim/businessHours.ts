import { FULL_DAY_MINUTES, FULL_WEEK_MINUTES } from './calendar';
import type { Building, WorldState } from './types';

/**
 * Authentic 1930s operating hours. The week starts Monday 00:00 (day index 0).
 * Windows are `[startMinuteOfDay, endMinuteOfDay)`; an end beyond 1440 wraps into the following morning.
 */
export type HoursWindow = readonly [number, number];

export interface BusinessHours {
  kind: 'retail' | 'essential' | 'eatery' | 'twentyFourHour' | 'nightlife';
  /** Windows that START on the given day (0 = Monday .. 6 = Sunday). */
  windows(day: number): readonly HoursWindow[];
}

const H = (h: number, m = 0) => h * 60 + m;

const EMPTY_WINDOWS: readonly HoursWindow[] = [];
const RETAIL_WINDOWS: readonly HoursWindow[] = [[H(8), H(18, 30)]];
const SUNDAY_ESSENTIAL_WINDOWS: readonly HoursWindow[] = [[H(9), H(15)]];
const EATERY_WINDOWS: readonly HoursWindow[] = [[H(10), H(23, 30)]];
const BREAKFAST_WINDOWS: readonly HoursWindow[] = [[H(6), H(15)]];
const ALL_DAY_WINDOWS: readonly HoursWindow[] = [[0, FULL_DAY_MINUTES]];
const NIGHTLIFE_WINDOWS: readonly HoursWindow[] = [[H(16), FULL_DAY_MINUTES + H(3)]];

const RETAIL: BusinessHours = {
  kind: 'retail',
  windows: (day) => (day <= 5 ? RETAIL_WINDOWS : EMPTY_WINDOWS),
};
const ESSENTIAL: BusinessHours = {
  kind: 'essential',
  windows: (day) => (day <= 5 ? RETAIL_WINDOWS : SUNDAY_ESSENTIAL_WINDOWS),
};
const EATERY: BusinessHours = { kind: 'eatery', windows: () => EATERY_WINDOWS };
const BREAKFAST: BusinessHours = { kind: 'eatery', windows: () => BREAKFAST_WINDOWS };
const ALL_DAY: BusinessHours = { kind: 'twentyFourHour', windows: () => ALL_DAY_WINDOWS };
const NIGHTLIFE: BusinessHours = { kind: 'nightlife', windows: () => NIGHTLIFE_WINDOWS };

const ESSENTIAL_TYPES = new Set(['bakers', 'butchers', 'grocers', 'convenienceStore', 'drugStore']);
const EATERY_TYPES = new Set(['cafe', 'restaurant', 'poolHall', 'movieTheater', 'theater', 'milkBar']);
const ALL_DAY_TYPES = new Set([
  'hotelSmall', 'hotelLarge', 'docks', 'railroad', 'hospital', 'policeHQ', 'fbiHQ', 'firehouse',
  'powerPlant', 'waterPlant', 'newspaper', 'radioStation',
]);
const NIGHTLIFE_TYPES = new Set([
  'speakeasy', 'jazzClub', 'gamblingDen', 'casino', 'brothel', 'whorehouse', 'cardGames', 'diceGame',
  'bookmaker', 'prizeFight',
]);

/** The operating schedule of a premises. Homes and charities are never "closed". */
export function businessHoursFor(b: Pick<Building, 'typeId' | 'cls'>): BusinessHours {
  if (NIGHTLIFE_TYPES.has(b.typeId) || b.cls === 'illegal') return NIGHTLIFE;
  if (ALL_DAY_TYPES.has(b.typeId)) return ALL_DAY;
  if (b.cls === 'tenement' || b.cls === 'residential' || b.cls === 'charity' || b.cls === 'empty') return ALL_DAY;
  if (b.typeId === 'breakfastBar') return BREAKFAST;
  if (EATERY_TYPES.has(b.typeId)) return EATERY;
  if (ESSENTIAL_TYPES.has(b.typeId)) return ESSENTIAL;
  return RETAIL;
}

function weekMinute(minute: number): number {
  return ((minute % FULL_WEEK_MINUTES) + FULL_WEEK_MINUTES) % FULL_WEEK_MINUTES;
}

/** Whether the premises is serving at this minute of the week. */
export function isBusinessOpen(_w: WorldState, b: Pick<Building, 'typeId' | 'cls'>, minute = _w.minute): boolean {
  const hours = businessHoursFor(b);
  if (hours.kind === 'twentyFourHour') return true;
  const now = weekMinute(minute);
  const today = Math.floor(now / FULL_DAY_MINUTES);
  const inDay = now - today * FULL_DAY_MINUTES;
  for (const [from, to] of hours.windows(today)) {
    if (inDay >= from && inDay < to) return true;
  }
  const yesterday = (today + 6) % 7;
  for (const [, to] of hours.windows(yesterday)) {
    if (to > FULL_DAY_MINUTES && inDay < to - FULL_DAY_MINUTES) return true;
  }
  return false;
}

/** Minutes until the doors open (0 when open now). Always finite: every schedule opens each week. */
export function minutesUntilBusinessOpens(
  _w: WorldState,
  b: Pick<Building, 'typeId' | 'cls'>,
  minute = _w.minute,
): number {
  const hours = businessHoursFor(b);
  const now = weekMinute(minute);
  const today = Math.floor(now / FULL_DAY_MINUTES);
  let best = Infinity;
  // Start from yesterday so a window that began last night and wraps past midnight still counts.
  for (let offset = -1; offset <= 7; offset++) {
    const day = ((today + offset) % 7 + 7) % 7;
    const base = (today + offset) * FULL_DAY_MINUTES;
    for (const [from, to] of hours.windows(day)) {
      const start = base + from, end = base + to;
      if (now >= start && now < end) return 0;
      if (start > now) best = Math.min(best, start - now);
    }
  }
  return best;
}

/** `08:00`-style clock text for when a premises next opens. */
export function nextOpeningLabel(w: WorldState, b: Pick<Building, 'typeId' | 'cls'>, minute = w.minute): string {
  const wait = minutesUntilBusinessOpens(w, b, minute);
  const at = weekMinute(minute + wait) % FULL_DAY_MINUTES;
  const hh = String(Math.floor(at / 60)).padStart(2, '0');
  const mm = String(Math.round(at % 60)).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** Crews may leave this early so they reach the door as the proprietor unlocks it. */
export const OPENING_DEPARTURE_LEAD = 30;

/** Open now, or opening within the departure lead. */
export function isBusinessOpenSoon(w: WorldState, b: Pick<Building, 'typeId' | 'cls'>, minute = w.minute): boolean {
  return minutesUntilBusinessOpens(w, b, minute) <= OPENING_DEPARTURE_LEAD;
}

/** Orders that deal with the proprietor across his counter, and so wait for opening hours. */
export const PROPRIETOR_ORDERS: ReadonlySet<string> = new Set([
  'extort', 'collectProtection', 'adjustProtection', 'buyPremises',
]);
