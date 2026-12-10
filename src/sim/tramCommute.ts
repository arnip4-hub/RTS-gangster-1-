import { CELL, WALK_SPEED, movementScale } from './constants';
import { campaignMinute } from './calendar';
import { peopleList } from './entityLists';
import { walkRoute, clearDestination } from './movement';
import { cityTramLines, tramRoute, tramsAt, TRAM_SPEED, TRAM_TRACK, type TramLine } from './trams';
import { transportSpeed } from './transport';
import type { Person, TramTrip, Vec2, WorldState } from './types';
import { dist } from './world';

const MIN_WALK = 350;
const MAX_WAIT = 120;
const BOARD_REACH = 5;
const MAX_RIDERS = 40;
const OVERRUN = CELL / 10;

interface Stop { pos: Vec2; along: number; tangent: Vec2 }
const stopsCache = new WeakMap<TramLine, Stop[]>();

function stops(line: TramLine, original: boolean): Stop[] {
  const cached = stopsCache.get(line);
  if (cached) return cached;
  const points = line.points, out: Stop[] = [];
  let along = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const length = dist(a, b);
    if (length < 1) continue;
    const tangent = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
    if (original) {
      // Informal kerbside stops, a short walk apart on the original's avenues.
      const first = Math.ceil((along + CELL) / (2 * CELL)) * 2 * CELL;
      for (let at = first; at < along + length - CELL; at += 2 * CELL) {
        const fraction = (at - along) / length;
        out.push({ pos: { x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction },
          along: at, tangent });
      }
    } else {
      for (const stop of line.stops) if (dist(stop.pos, b) < .1)
        out.push({ pos: { ...b }, along: along + length, tangent });
    }
    along += length;
  }
  stopsCache.set(line, out);
  return out;
}

function platform(stop: Stop, outbound: boolean): Vec2 {
  const side = outbound ? 1 : -1;
  return { x: stop.pos.x - stop.tangent.y * (TRAM_TRACK + 1.6) * side,
    y: stop.pos.y + stop.tangent.x * (TRAM_TRACK + 1.6) * side };
}

function loopPosition(length: number, along: number, outbound: boolean): number {
  return outbound ? OVERRUN + along : length + 2 * OVERRUN + OVERRUN + length - along;
}

function forward(from: number, to: number, loop: number): number {
  return ((to - from) % loop + loop) % loop;
}

function nearest(stopsOnLine: Stop[], point: Vec2): Stop[] {
  let s0: Stop | undefined, s1: Stop | undefined, s2: Stop | undefined;
  let d0 = Infinity, d1 = Infinity, d2 = Infinity;
  for (let i = 0; i < stopsOnLine.length; i++) {
    const s = stopsOnLine[i];
    const d = dist(s.pos, point);
    if (d < d0) { s2 = s1; d2 = d1; s1 = s0; d1 = d0; s0 = s; d0 = d; }
    else if (d < d1) { s2 = s1; d2 = d1; s1 = s; d1 = d; }
    else if (d < d2) { s2 = s; d2 = d; }
  }
  const out: Stop[] = [];
  if (s0) out.push(s0);
  if (s1) out.push(s1);
  if (s2) out.push(s2);
  return out;
}

let tramSnapWorld: WorldState | null = null;
let tramSnapMinute = -1;
let tramSnapWeek = -1;
let tramSnapDelaySum = 0;
let tramSnapList: ReturnType<typeof tramsAt> = [];

function cachedTramsAtMinute(w: WorldState): ReturnType<typeof tramsAt> {
  let delaySum = 0;
  const delays = w.trams?.delay;
  if (delays) for (let i = 0; i < delays.length; i++) delaySum += delays[i];
  if (
    tramSnapWorld === w &&
    tramSnapWeek === w.week &&
    tramSnapMinute === w.minute &&
    tramSnapDelaySum === delaySum
  ) {
    return tramSnapList;
  }
  tramSnapWorld = w;
  tramSnapWeek = w.week;
  tramSnapMinute = w.minute;
  tramSnapDelaySum = delaySum;
  tramSnapList = tramsAt(w, w.minute);
  return tramSnapList;
}

const TRAM_STREET_ORDERS = new Set(['goTo', 'enterBuilding', 'guard']);
const TRAM_PLANNED_ORDERS = new Set(['goTo', 'guardBusiness']);

/**
 * Motor vehicles (`inVehicle` or a reserved `vehicleKey` seat) always take
 * priority over streetcars. Only genuinely on-foot travellers (citizens,
 * off-duty staff, on-foot `goTo`/`enterBuilding`/`guard` street orders, and
 * on-foot `goTo`/`guardBusiness` crew walkers without a car seat) may ride.
 */
export function canUseTramCommute(w: WorldState, p: Person): boolean {
  if (!w.cityLayout || p.status !== 'active' || p.inVehicle || p.vehicleKey != null || p.buildingId != null) {
    return false;
  }
  if (p.emergencyResponse || p.fbiAssignment || p.policeTask || p.tram) return false;
  if (p.orderId != null) {
    const order = w.orders[p.orderId];
    if (!order || order.state !== 'travelling' || !TRAM_PLANNED_ORDERS.has(order.type)) return false;
  }
  if (p.streetOrder && !TRAM_STREET_ORDERS.has(p.streetOrder.type)) return false;
  if ((p.role === 'lawyer' || p.role === 'accountant') && (!p.streetOrder || !TRAM_STREET_ORDERS.has(p.streetOrder.type))) {
    return false;
  }
  return true;
}

/** Transition an approaching walker to `waiting` as soon as their step reaches the platform. */
export function arriveAtTramPlatformIfClose(w: WorldState, p: Person): boolean {
  const trip = p.tramTrip;
  if (!trip) return false;
  if (trip.phase === 'approaching' && !p.dest && dist(p.pos, trip.boardPos) <= BOARD_REACH) {
    trip.phase = 'waiting';
    trip.waitSince = campaignMinute(w);
  }
  return true;
}

/** Plan only trips that save meaningful time after access, waiting and the final walk. */
export function planTramTrip(w: WorldState, p: Person, to: Vec2): TramTrip | undefined {
  if (!canUseTramCommute(w, p) || dist(p.pos, to) < MIN_WALK) return;
  const speed = TRAM_SPEED * movementScale(true);
  const footSpeed = Math.max(WALK_SPEED * movementScale(true), transportSpeed(p, w));
  const walkTime = dist(p.pos, to) / footSpeed;
  const active = cachedTramsAtMinute(w);
  let best: {trip: TramTrip; time: number} | undefined;
  const lines = cityTramLines(w);
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const lineStops = stops(line, !!w.cityLayout?.original);
    if (lineStops.length < 2) continue;
    const route = tramRoute(line);
    const boardStops = nearest(lineStops, p.pos);
    const dropStops = nearest(lineStops, to);
    for (let bi = 0; bi < boardStops.length; bi++) {
      const board = boardStops[bi];
      for (let di = 0; di < dropStops.length; di++) {
        const drop = dropStops[di];
        if (Math.abs(drop.along - board.along) < 200) continue;
        const outbound = drop.along > board.along;
        const boardPos = platform(board, outbound), alightPos = platform(drop, outbound);
        const boardLoop = loopPosition(route.length, board.along, outbound);
        const dropLoop = loopPosition(route.length, drop.along, outbound);
        const access = dist(p.pos, boardPos) / footSpeed;
        let wait = Infinity;
        for (let ti = 0; ti < active.length; ti++) {
          const tram = active[ti];
          if (tram.line === li && tram.outbound === outbound) {
            const until = forward(tram.loop, boardLoop, route.loop) / speed;
            const remaining = until >= access ? until - access : until + route.loop / speed - access;
            if (remaining < wait) wait = remaining;
          }
        }
        if (wait > MAX_WAIT) continue;
        // Stops between the two points also cost time in compact cities.
        const dwell = line.stops.length ? Math.abs(drop.along - board.along) / route.length * line.stops.length * 6 : 0;
        const time = access + wait + Math.abs(drop.along - board.along) / speed + dwell + dist(alightPos, to) / footSpeed;
        if (time >= walkTime * .82 || time >= (best?.time ?? Infinity)) continue;
        best = { time, trip: { line: li, boardLoop, dropLoop, outbound, boardPos, alightPos,
          finalDest: { ...to }, phase: 'approaching', since: campaignMinute(w) } };
      }
    }
  }
  return best?.trip;
}

/** The ambient pass walks to the platform; this pass boards and follows the real tram. */
export function tickTramCommutes(w: WorldState): void {
  const travellers: Person[] = [];
  for (const p of peopleList(w)) if (p.tramTrip) travellers.push(p);
  if (!travellers.length) return;
  const trams = tramsAt(w, w.minute), lines = cityTramLines(w);
  const aboard = trams.map(() => 0);
  for (const p of travellers) if (p.tramTrip?.phase === 'riding' && p.tramTrip.tram != null) aboard[p.tramTrip.tram]++;
  for (const p of travellers) {
    const trip = p.tramTrip;
    if (!trip) continue;
    const line = lines[trip.line], route = line && tramRoute(line);
    if (!route || !canUseTramCommute(w, p)) {
      delete p.tramTrip;
      if (trip.phase === 'riding' && trip.tram != null && trams[trip.tram])
        p.pos = { x: trams[trip.tram].x, y: trams[trip.tram].y };
      if (p.dest && dist(p.dest, trip.boardPos) < 1) clearDestination(p);
      continue;
    }
    if (trip.phase === 'approaching') {
      if (dist(p.pos, trip.boardPos) <= BOARD_REACH && !p.dest) {
        trip.phase = 'waiting'; trip.waitSince = campaignMinute(w);
      }
      else if (!p.dest) { cancelTramTrip(w, p); continue; }
    }
    if (trip.phase === 'waiting') {
      if (campaignMinute(w) - (trip.waitSince ?? trip.since) > MAX_WAIT) {
        cancelTramTrip(w, p); continue;
      }
      const speed = TRAM_SPEED * movementScale(true);
      const k = trams.findIndex((t, i) => t.line === trip.line && t.outbound === trip.outbound &&
        aboard[i] < MAX_RIDERS && Math.min(forward(t.loop, trip.boardLoop, route.loop),
          forward(trip.boardLoop, t.loop, route.loop)) < speed * .65);
      if (k < 0) continue;
      trip.phase = 'riding'; trip.tram = k; trip.lastLoop = trams[k].loop;
      trip.remaining = forward(trams[k].loop, trip.dropLoop, route.loop);
      clearDestination(p); p.pos = { x: trams[k].x, y: trams[k].y }; aboard[k]++;
      continue;
    }
    if (trip.phase === 'riding' && trip.tram != null) {
      const tram = trams[trip.tram];
      if (!tram || tram.line !== trip.line) { cancelTramTrip(w, p); continue; }
      const moved = forward(trip.lastLoop ?? tram.loop, tram.loop, route.loop);
      trip.remaining = Math.max(0, (trip.remaining ?? 0) - moved);
      trip.lastLoop = tram.loop;
      p.pos = { x: tram.x, y: tram.y };
      if (trip.remaining > 0) continue;
      p.pos = { ...trip.alightPos };
      delete p.tramTrip;
      p.dest = { ...trip.finalDest };
      p.path = walkRoute(p.pos, p.dest, p.id, w);
    }
  }
}

export function cancelTramTrip(w: WorldState, p: Person): void {
  const trip = p.tramTrip;
  if (!trip) return;
  delete p.tramTrip;
  if (trip.phase === 'riding') {
    const tram = trip.tram == null ? undefined : tramsAt(w, w.minute)[trip.tram];
    if (tram) p.pos = { x: tram.x, y: tram.y };
  }
  p.dest = { ...trip.finalDest };
  p.path = walkRoute(p.pos, p.dest, p.id, w);
}
