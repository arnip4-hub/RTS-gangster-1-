import { BLOCK_SIZE, CELL, DRIVE_MIN_DISTANCE, WALK_SPEED, movementScale } from '../constants';
import { minutesUntilBusinessOpens } from '../businessHours';
import { FULL_DAY_MINUTES, campaignMinute, hourOfDay } from '../calendar';
import { isWeekend, policeOnDuty } from '../duty';
import { addMessage } from '../events';
import { presentPhoto } from '../presentationEvents';
import { specialistParticipants, specialistVisitTargets } from '../specialistJobs';
import { clearDestination, earlySteps, setDestination, stepPerson } from '../movement';
import { trafficContext } from '../traffic';
import { peopleList } from '../entityLists';
import { peopleSlice } from '../peopleSlices';
import { hash32 } from '../hash';
import { alight } from '../transport';
import { arriveAtTramPlatformIfClose } from '../tramCommute';
import { findNearestFireStation } from './buildingEmergency';
import type { Rng } from '../rng';
import type { Block, Building, Person, PersonRole, WorldState } from '../types';
import { allBuildings, buildingDoor, dist } from '../world';

/**
 * Everyone who is not carrying out an order still has to be somewhere: citizens
 * wander, snitches drift between gang turf, and FBI agents make their way
 * toward whatever they are investigating. Police wait at home or on station
 * duty until a response system gives them a route.
 */
interface AmbientTime {
  now: number;
  hour: number;
  night: boolean;
  weekend: boolean;
  day: number;
  clock: number;
}

export function tickAmbient(w: WorldState, rng: Rng, minutes: number,
  slice?: { index: number; count: number; early: boolean; traffic?: ReturnType<typeof trafficContext>; vehicles?: 'skip' | 'only' }): void {
  // Slices take the closing minute's traffic, already built: the coming
  // minute's is not settled until its tick runs tickTraffic.
  const traffic = slice?.traffic ?? trafficContext(w);
  const meeting = specialistParticipants(w), awaited = specialistVisitTargets(w);
  const now = campaignMinute(w);
  const hour = hourOfDay(w.minute, true);
  const t: AmbientTime = {
    now,
    hour,
    night: hour < 6 || hour >= 20,
    weekend: isWeekend(w),
    day: Math.floor(now / FULL_DAY_MINUTES),
    clock: w.minute % FULL_DAY_MINUTES,
  };
  // One slice of the city at a time (sim.ts), or everyone; both in id order.
  const people = slice ? peopleSlice(w, slice.index, slice.count) : peopleList(w);
  for (const p of people) {
    if (p.status !== 'active' || p.burningEscape?.week===w.week || p.emergencyResponse || p.shockReaction) continue;
    // Cars are drawn along the minute they drove since the tick, so they drive
    // in the tick: an early slice leaves them for it (sim.ts) — stepping them
    // part way through the minute made them stand, then jump, every minute.
    if (slice?.vehicles === 'skip' && p.inVehicle) continue;
    if (slice?.vehicles === 'only' && !p.inVehicle) continue;
    if (slice?.early) {
      // Pinned if he moved or only chose where to go next: one given a new
      // route was otherwise drawn heading off along it, then put back at the
      // tick (his slice had run) — a hop back on every new errand. People the
      // slice leaves alone (crews on orders) are drawn as before.
      const x = p.pos.x, y = p.pos.y, path = p.path;
      ambientPerson(w, rng, p, minutes, traffic, meeting, awaited, t);
      if (p.pos.x !== x || p.pos.y !== y || p.path !== path) earlySteps.set(p, { x, y });
      continue;
    }
    ambientPerson(w, rng, p, minutes, traffic, meeting, awaited, t);
  }
}

/** One person's ambient minute (everyone not on an order). */
function ambientPerson(w: WorldState, rng: Rng, p: Person, minutes: number, traffic: ReturnType<typeof trafficContext>,
  meeting: ReturnType<typeof specialistParticipants>, awaited: ReturnType<typeof specialistVisitTargets>, t: AmbientTime): void {
  {
    if (p.orderId != null || p.streetOrder != null) return; // already handled by an order system
    if (p.fbiAssignment || p.policeTask) return;
    const night = t.night;
    // Walking to a street tram that stands for him, or aboard (tramRiding.ts).
    if (p.tram) { if (p.tram.phase === 'boarding' && p.dest) stepPerson(p, minutes, traffic); return; }
    if (meeting.has(p.id)) return;
    if (awaited.has(p.id)) {
      if (p.tramTrip) delete p.tramTrip;
      // Someone is coming to see them (the original's meeting orders bring both
      // together): finish crossing any road, then wait on the pavement. A
      // moving beat officer could not be caught, and a walker stopped on a
      // crossing would hold up the visitor's car for good.
      const next = p.path[0];
      const midCrossing = !!p.dest && !!next?.cross && Math.hypot(next.x - p.pos.x, next.y - p.pos.y) < next.cross - 0.75;
      if (midCrossing) stepPerson(p, minutes, traffic);
      else if (p.dest) clearDestination(p);
      return;
    }
    if (p.tramTrip) {
      if (p.tramTrip.phase === 'approaching' && p.dest) stepPerson(p, minutes, traffic);
      return;
    }
    if (p.role === 'owner') {
      ownerRoutine(w, p, minutes, traffic, t);
      return;
    }
    if (isOfficialRole(p.role)) {
      officialRoutine(w, p, minutes, traffic, t);
      return;
    }
    if (homeAtNight(w, p, night, minutes, traffic, t)) return;
    if (p.buildingId != null && p.role !== 'police' && p.role !== 'fbi' && p.role !== 'snitch' && p.role !== 'reporter') {
      // Managers stay at their premises; shopkeepers have their own schedule above.
      return;
    }

    switch (p.role) {
      case 'citizen':
      case 'snitch': {
        if (!p.dest) {
          // The original's civilians are nearly always walking during the day.
          // In an RTS night most go home; only the small night-life group gets
          // a destination in the evening.
          const restart = night ? p.role === 'snitch' ? .18 : .1 : CIVILIAN_RESTART;
          if (rng.chance(Math.min(1, restart * minutes))) {
            if (!night) wanderTo(w, rng, p, 5);
          }
        } else {
          stepPerson(p, minutes, traffic);
        }
        break;
      }
      case 'reporter': {
        // Editors remain at the newspaper; its other reporters work on the street.
        const premises = p.buildingId != null ? w.buildings[p.buildingId] : null;
        if (premises?.ownerPersonId === p.id) break;
        // A field reporter works the street; he is not inside the newspaper.
        if (premises) p.buildingId = null;
        if (p.dest) stepPerson(p, minutes, traffic);
        else if (!night && rng.chance(.08 * minutes)) wanderTo(w, rng, p, 2);
        // A stationary field reporter occasionally takes a photograph. This
        // visual cue uses no random draw and does not alter travel or reporting.
        if(!p.dest && (w.minute+p.id)%17===0)presentPhoto(w,p);
        break;
      }
      case 'judge':
      case 'da':
      case 'mayor':
      case 'policeChief':
      case 'fbiHead': {
        // Civic officials leave the street and go home overnight. Their
        // legal/political work still uses the existing simulation systems.
        if (p.dest) stepPerson(p, minutes, traffic);
        else if (!night && rng.chance(.03 * minutes)) wanderTo(w, rng, p, 1);
        break;
      }
      case 'police': {
        // Police do not run a random ambient walk. They stay at their home or
        // station until a witnessed crime gives them an emergencyResponse;
        // that response is the only route that puts an officer back in a car.
        if (p.dest) stepPerson(p, minutes, traffic);
        else if (!night && policeOnDuty(w, p) && !p.emergencyResponse && onFootBeat(w, p) &&
          rng.chance(Math.min(1, .35 * minutes))) {
          const beat = officerBeatBlock(w, p);
          if (beat) patrolBeatTo(w, rng, p, beat, 3);
        }
        break;
      }
      case 'fbi': {
        if (p.dest) {
          stepPerson(p, minutes, traffic);
        } else if (!night && rng.chance(0.04 * minutes)) {
          wanderTo(w, rng, p, 4);
        }
        break;
      }
      case 'hood':
      case 'lieutenant':
      case 'boss':
      case 'accountant':
      case 'lawyer': {
        // Gang members between jobs simply walk home; specialists and the Boss step back inside the office upon arrival.
        if (p.dest && stepPerson(p, minutes, traffic) && (p.role === 'lawyer' || p.role === 'accountant' || p.role === 'boss')) {
          const home = allBuildings(w).find(b => b.ownerGangId === p.gangId && (b.isHQ || (p.role === 'boss' && b.typeId === 'office')) && b.state !== 'destroyed' && dist(buildingDoor(w, b), p.pos) < 24);
          if (home) { p.inVehicle = false; p.buildingId = home.id; delete p.layingLow; p.pos = { ...w.lots[home.lotId].center }; }
        }
        break;
      }
      case 'firefighter': {
        if (!p.emergencyResponse && p.buildingId == null) {
          if (p.inVehicle) alight(w, p);
          const station = findNearestFireStation(w, p.pos);
          if (station) {
            const door = buildingDoor(w, station);
            if (!p.dest || dist(p.dest, door) > 1.5) setDestination(w, p, door);
            if (dist(p.pos, door) <= 2 || stepPerson(p, minutes, traffic)) enterBuilding(w, p, station);
            break;
          }
        }
        if (p.dest) stepPerson(p, minutes, traffic);
        break;
      }
      default:
        if (p.dest) stepPerson(p, minutes, traffic);
        break;
    }
  }
}

/** Restart chances per simulated minute: civilians ~0.33 min (≈2 s real),
 * officers ~1 min. */
const CIVILIAN_RESTART = 3;

const NIGHT_HOME_ROLES = new Set<PersonRole>([
  'citizen', 'owner', 'snitch', 'police', 'policeChief', 'mayor', 'judge', 'da', 'fbiHead', 'fbi', 'reporter',
]);
const OFFICIAL_ROLE_SET = new Set<PersonRole>(['mayor', 'policeChief', 'judge', 'da', 'fbiHead']);
const OFFICIAL_EVENING_TYPES = [
  'restaurant', 'hotelLarge', 'hotelSmall', 'jazzClub', 'speakeasy', 'casino', 'whorehouse', 'theater',
];

export function isOfficialRole(role: PersonRole): boolean {
  return OFFICIAL_ROLE_SET.has(role);
}

const NIGHTLIFE_TYPES = new Set([
  'cafe', 'restaurant', 'poolHall', 'hotelSmall', 'hotelLarge', 'danceStudio', 'speakeasy',
  'jazzClub', 'movieTheater', 'theater', 'casino', 'cardGames', 'diceGame', 'gamblingDen',
  'prizeFight', 'whorehouse', 'bookmaker',
]);
const LEISURE_TYPES: Record<NonNullable<Person['leisureProfile']>, string[]> = {
  social: ['jazzClub', 'danceStudio', 'cafe', 'restaurant', 'speakeasy'],
  culture: ['movieTheater', 'theater', 'jazzClub', 'restaurant'],
  games: ['poolHall', 'prizeFight', 'bookmaker', 'cardGames', 'diceGame'],
  vice: ['casino', 'whorehouse', 'gamblingDen', 'speakeasy', 'jazzClub'],
  quiet: ['movieTheater', 'restaurant', 'cafe', 'hotelSmall', 'hotelLarge'],
};
interface ResidentialIndex {
  homes: Building[];
  upscaleHomes: Building[];
  upscaleIds: Set<number>;
  homesGrid: Map<number, Building[]>;
  upscaleGrid: Map<number, Building[]>;
}
const residentialCache = new WeakMap<WorldState, ResidentialIndex>();
const nightlifeCache = new WeakMap<WorldState, {day: number; venues: Building[]}>();
const policeStationCache = new WeakMap<WorldState, Building | null>();
interface PoliceBeatIndex {
  blocks: Block[];
  cumulativeWeights: number[];
  totalWeight: number;
  officers: Map<number, Block>;
}
interface PoliceDeployment {
  policeCount: number;
  facilities: Building[];
  assignments: Map<number, Building>;
}
const policeBeatCache = new WeakMap<WorldState, PoliceBeatIndex>();
const policeDeploymentCache = new WeakMap<WorldState, PoliceDeployment>();
const officialOfficeCache = new WeakMap<WorldState, Map<PersonRole, Building | null>>();
const ownerWorkplaceCache = new WeakMap<WorldState, { stamp: number; map: Map<number, Building> }>();

function residential(b: Building): boolean {
  return (b.cls === 'residential' || b.cls === 'tenement') && b.state !== 'destroyed';
}

function buildSpatialGrid(w: WorldState, list: Building[]): Map<number, Building[]> {
  const grid = new Map<number, Building[]>();
  const stride = Math.max(64, w.gridW + 8);
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    const c = w.lots[b.lotId].center;
    const gx = Math.floor(c.x / CELL);
    const gy = Math.floor(c.y / CELL);
    const key = gy * stride + gx;
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push(b);
  }
  return grid;
}

function buildResidentialIndex(w: WorldState): ResidentialIndex {
  const homes = allBuildings(w).filter(residential).sort((a, b) => a.id - b.id);
  const landValues = homes.map((b) => w.blocks[b.blockId]?.landValue ?? 0).sort((a, b) => a - b);
  const q75 = landValues.length ? landValues[Math.floor(landValues.length * 0.72)] : 0;
  const upscaleHomes = homes.filter(
    (b) => b.typeId === 'tenementRich' || (w.blocks[b.blockId]?.landValue ?? 0) >= q75,
  );
  const effectiveUpscale = upscaleHomes.length ? upscaleHomes : homes;
  const built: ResidentialIndex = {
    homes,
    upscaleHomes: effectiveUpscale,
    upscaleIds: new Set(effectiveUpscale.map((b) => b.id)),
    homesGrid: buildSpatialGrid(w, homes),
    upscaleGrid: buildSpatialGrid(w, effectiveUpscale),
  };
  residentialCache.set(w, built);
  return built;
}

function getResidentialIndex(w: WorldState): ResidentialIndex {
  return residentialCache.get(w) ?? buildResidentialIndex(w);
}

function queryGridRadius(
  grid: Map<number, Building[]>,
  w: WorldState,
  anchor: { x: number; y: number },
  maxR: number,
  minDist = 0,
): Building[] {
  const stride = Math.max(64, w.gridW + 8);
  const ax = Math.floor(anchor.x / CELL);
  const ay = Math.floor(anchor.y / CELL);
  const span = Math.ceil(maxR / CELL);
  const maxR2 = maxR * maxR;
  const minR2 = minDist * minDist;
  const out: Building[] = [];
  for (let gy = Math.max(0, ay - span); gy <= Math.min(w.gridH, ay + span); gy++) {
    for (let gx = Math.max(0, ax - span); gx <= Math.min(w.gridW, ax + span); gx++) {
      const bucket = grid.get(gy * stride + gx);
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const b = bucket[i];
        if (!residential(b)) continue;
        const c = w.lots[b.lotId].center;
        const dx = c.x - anchor.x;
        const dy = c.y - anchor.y;
        const d2 = dx * dx + dy * dy;
        if (d2 >= minR2 && d2 <= maxR2) out.push(b);
      }
    }
  }
  return out;
}

function hasGridHomeWithin(
  grid: Map<number, Building[]>,
  w: WorldState,
  anchor: { x: number; y: number },
  maxR: number,
  minDist = 0,
): boolean {
  const stride = Math.max(64, w.gridW + 8);
  const ax = Math.floor(anchor.x / CELL);
  const ay = Math.floor(anchor.y / CELL);
  const span = Math.ceil(maxR / CELL);
  const maxR2 = maxR * maxR;
  const minR2 = minDist * minDist;
  for (let gy = Math.max(0, ay - span); gy <= Math.min(w.gridH, ay + span); gy++) {
    for (let gx = Math.max(0, ax - span); gx <= Math.min(w.gridW, ax + span); gx++) {
      const bucket = grid.get(gy * stride + gx);
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const b = bucket[i];
        if (!residential(b)) continue;
        const c = w.lots[b.lotId].center;
        const dx = c.x - anchor.x;
        const dy = c.y - anchor.y;
        const d2 = dx * dx + dy * dy;
        if (d2 >= minR2 && d2 <= maxR2) return true;
      }
    }
  }
  return false;
}

export function officialCivicOffice(w: WorldState, p: Person): Building | undefined {
  let byRole = officialOfficeCache.get(w);
  if (!byRole) {
    byRole = new Map();
    officialOfficeCache.set(w, byRole);
  }
  if (byRole.has(p.role)) {
    const prev = byRole.get(p.role);
    if (prev && w.buildings[prev.id] === prev && prev.state !== 'destroyed') return prev;
  }
  const preferredTypes: string[] =
    p.role === 'mayor'
      ? ['cityHall', 'courthouse']
      : p.role === 'policeChief'
        ? ['policeHQ', 'cityHall']
        : p.role === 'fbiHead'
          ? ['fbiHQ', 'courthouse', 'cityHall']
          : ['courthouse', 'cityHall'];
  let found: Building | null = null;
  for (const tid of preferredTypes) {
    found = allBuildings(w).find((b) => b.typeId === tid && b.state !== 'destroyed') ?? null;
    if (found) break;
  }
  byRole.set(p.role, found);
  return found ?? undefined;
}

function personNeighborhoodAnchor(w: WorldState, p: Person): { x: number; y: number } {
  if (p.role === 'owner') {
    const work = ownerWorkplace(w, p, campaignMinute(w));
    if (work) return w.lots[work.lotId].center;
  }
  if (isOfficialRole(p.role)) {
    const office = officialCivicOffice(w, p);
    if (office) return w.lots[office.lotId].center;
  }
  if (p.role === 'reporter' && p.buildingId != null && w.buildings[p.buildingId]?.typeId === 'newspaper') {
    return w.lots[w.buildings[p.buildingId].lotId].center;
  }
  if (p.role === 'fbi') {
    const bureau = allBuildings(w).find((b) => b.typeId === 'fbiHQ' && b.state !== 'destroyed');
    if (bureau) return w.lots[bureau.lotId].center;
  }
  return p.pos;
}

function pickLocalPool(
  candidates: Building[],
  grid: Map<number, Building[]>,
  w: WorldState,
  anchor: { x: number; y: number },
  radii: number[],
  fallbackCount = 10,
  minDist = 0,
): Building[] {
  for (const maxR of radii) {
    const within = queryGridRadius(grid, w, anchor, maxR, minDist);
    if (within.length > 0) {
      within.sort((a, b) => a.id - b.id);
      return within;
    }
  }
  if (minDist > 0) {
    for (const maxR of radii) {
      const within = queryGridRadius(grid, w, anchor, maxR, 0);
      if (within.length > 0) {
        within.sort((a, b) => a.id - b.id);
        return within;
      }
    }
  }
  return candidates
    .filter(residential)
    .sort((a, b) => dist(w.lots[a.lotId].center, anchor) - dist(w.lots[b.lotId].center, anchor) || a.id - b.id)
    .slice(0, Math.max(1, fallbackCount));
}

/**
 * Assigns or upgrades a deterministic neighborhood-local home using `hash32`
 * (zero primary RNG stream draws):
 * - Shopkeepers (`owner`) live within <= 3 blocks (widening to <= 6) of their shop.
 * - Citizens, beat cops, reporters & snitches live within <= 4 blocks (widening to <= 8) of their neighborhood.
 * - City Officials (`mayor`, `policeChief`, `da`, `judge`, `fbiHead`) live in upscale
 *   `tenementRich` / upper-quartile-land-value residences within 3..12 blocks of their civic office.
 */
export function homeFor(w: WorldState, p: Person, forceLocalCheck = false): Building | undefined {
  let index = getResidentialIndex(w);
  if (!index.homes.length) return undefined;
  const anchor = personNeighborhoodAnchor(w, p);
  const saved = p.homeBuildingId == null ? undefined : w.buildings[p.homeBuildingId];
  if (p.homeBuildingId != null && (!saved || !residential(saved))) {
    index = buildResidentialIndex(w);
  }

  if (saved && residential(saved)) {
    const savedDist = dist(w.lots[saved.lotId].center, anchor);
    if (p.role === 'owner') {
      const hasMuchCloser = savedDist > 6 * CELL && hasGridHomeWithin(index.homesGrid, w, anchor, 4 * CELL);
      if (!hasMuchCloser) return saved;
    } else if (isOfficialRole(p.role)) {
      const validOfficialHome =
        index.upscaleIds.has(saved.id) &&
        savedDist <= 13 * CELL &&
        (savedDist >= 2 * CELL || !hasGridHomeWithin(index.upscaleGrid, w, anchor, 12 * CELL, 2.5 * CELL));
      if (validOfficialHome) return saved;
    } else {
      // Their anchor is where they stand, so only re-bind at world creation / explicit checks
      // (never while wandering, or the home would follow them around the city).
      const shouldRebind =
        forceLocalCheck &&
        savedDist > 7 * CELL &&
        hasGridHomeWithin(index.homesGrid, w, anchor, 4 * CELL);
      if (!shouldRebind) return saved;
    }
  }

  let pool: Building[];
  let seedSalt = 0;
  if (p.role === 'owner') {
    pool = pickLocalPool(index.homes, index.homesGrid, w, anchor, [3 * CELL, 5 * CELL, 6 * CELL, 9 * CELL], 8);
  } else if (isOfficialRole(p.role)) {
    seedSalt = 0x55505343;
    pool = pickLocalPool(index.upscaleHomes, index.upscaleGrid, w, anchor, [8 * CELL, 12 * CELL, 15 * CELL], 10, 2.5 * CELL);
  } else {
    pool = pickLocalPool(index.homes, index.homesGrid, w, anchor, [4 * CELL, 6 * CELL, 8 * CELL], 12);
  }
  let home = pool[hash32((p.id * 2654435761) ^ seedSalt) % pool.length];
  if (!home || !residential(home)) {
    index = buildResidentialIndex(w);
    home = index.homes[0];
  }
  if (!home) return undefined;
  p.homeBuildingId = home.id;
  return home;
}

/** Deterministic world-creation pass binding everyone's local neighborhood home without touching `w.rng`. */
export function assignNeighborhoodHomes(w: WorldState): void {
  for (const p of peopleList(w)) {
    if (!NIGHT_HOME_ROLES.has(p.role)) continue;
    homeFor(w, p, true);
  }
}

function leisureProfile(p: Person): NonNullable<Person['leisureProfile']> {
  if (p.leisureProfile) return p.leisureProfile;
  const choices: NonNullable<Person['leisureProfile']>[] = ['social', 'culture', 'games', 'vice', 'quiet'];
  // Individual skills tilt the preference, while the stable id breaks ties.
  const score = hash32(p.id * 2246822519 + Math.round(p.skills.intelligence * 17 + p.skills.business * 11));
  p.leisureProfile = choices[p.role === 'mayor' || p.role === 'judge' || p.role === 'da'
    ? [3, 1, 4, 0, 2][score % 5] : score % 5];
  return p.leisureProfile;
}

function nightVenue(w: WorldState, p: Person, day: number, maxRadiusBlocks?: number): Building | undefined {
  let cached = nightlifeCache.get(w);
  if (!cached || cached.day !== day) {
    cached = { day, venues: allBuildings(w).filter(b => NIGHTLIFE_TYPES.has(b.typeId)).sort((a, b) => a.id - b.id) };
    nightlifeCache.set(w, cached);
  }
  const tradingVenues = cached.venues.filter((v) => v.state === 'trading');
  if (!tradingVenues.length) return undefined;
  const home = homeFor(w, p);
  const anchor =
    maxRadiusBlocks != null
      ? p.pos
      : isOfficialRole(p.role)
        ? (officialCivicOffice(w, p) ? w.lots[officialCivicOffice(w, p)!.lotId].center : home ? w.lots[home.lotId].center : p.pos)
        : home
          ? w.lots[home.lotId].center
          : p.pos;

  const pickFrom = (list: Building[]): Building | undefined => {
    if (!list.length) return undefined;
    const idx = hash32(p.id * 668265263 + day * 374761393) % list.length;
    return list[idx];
  };

  if (maxRadiusBlocks != null) {
    const maxD = maxRadiusBlocks * CELL;
    const lunchTypes = new Set(['restaurant', 'hotelLarge', 'hotelSmall', 'cafe']);
    const nearbyLunch = tradingVenues.filter(
      (v) => lunchTypes.has(v.typeId) && dist(w.lots[v.lotId].center, anchor) <= maxD,
    );
    return pickFrom(nearbyLunch);
  }

  if (isOfficialRole(p.role)) {
    const upscaleSet = new Set(OFFICIAL_EVENING_TYPES);
    const upscale = tradingVenues.filter((v) => upscaleSet.has(v.typeId));
    for (const radius of [10 * CELL, 15 * CELL]) {
      const local = upscale.filter((v) => dist(w.lots[v.lotId].center, anchor) <= radius);
      if (local.length) return pickFrom(local);
    }
    if (upscale.length) return pickFrom(upscale);
  }

  const preference = LEISURE_TYPES[leisureProfile(p)];
  for (const radius of [6 * CELL, 10 * CELL]) {
    const localPref = tradingVenues.filter(
      (v) => preference.includes(v.typeId) && dist(w.lots[v.lotId].center, anchor) <= radius,
    );
    if (localPref.length) return pickFrom(localPref);
    const localAny = tradingVenues.filter((v) => dist(w.lots[v.lotId].center, anchor) <= radius);
    if (localAny.length) return pickFrom(localAny);
  }
  const cityPref = tradingVenues.filter((v) => preference.includes(v.typeId));
  return pickFrom(cityPref.length ? cityPref : tradingVenues);
}

function policeStation(w: WorldState): Building | undefined {
  let station = policeStationCache.get(w);
  if (station === undefined) {
    station = allBuildings(w).find(b => b.typeId === 'policeHQ' && b.state !== 'destroyed') ?? null;
    policeStationCache.set(w, station);
  }
  return station ?? undefined;
}

/** Every working police facility: the central HQ and the district stations. */
function policeFacilities(w: WorldState): Building[] {
  return allBuildings(w).filter(b => (b.typeId === 'policeHQ' || b.typeId === 'policeStation') && b.state !== 'destroyed')
    .sort((a, b) => a.id - b.id);
}

function policeBeatIndex(w: WorldState): PoliceBeatIndex {
  let index = policeBeatCache.get(w);
  if (!index) {
    const blocks = activeBlocks(w).filter(hasFootway).sort((a, b) => a.id - b.id);
    const cumulativeWeights: number[] = [];
    let totalWeight = 0;
    for (const block of blocks) {
      const crimeBoost = Math.min(3, Math.floor(Math.max(0, block.crimeHeat) / 20));
      const districtBoost = block.district === 'downtown' || block.district === 'commercial' ? 1 : 0;
      totalWeight += 10 + Math.max(crimeBoost, districtBoost);
      cumulativeWeights.push(totalWeight);
    }
    index = { blocks, cumulativeWeights, totalWeight, officers: new Map() };
    policeBeatCache.set(w, index);
  }
  return index;
}

/** Stable, weighted city-wide neighborhood beat sector for an officer. */
function officerBeatBlock(w: WorldState, p: Person): Block | undefined {
  const index = policeBeatIndex(w);
  const cached = index.officers.get(p.id);
  if (cached) return cached;
  if (!index.blocks.length || !index.totalWeight) return undefined;
  const slot = hash32(p.id * 2654435761) % index.totalWeight;
  let low = 0, high = index.cumulativeWeights.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (slot < index.cumulativeWeights[mid]) high = mid;
    else low = mid + 1;
  }
  const block = index.blocks[low];
  if (block) index.officers.set(p.id, block);
  return block;
}

/** Assigns officers to their nearest beat-sector facility while capping each precinct near one fifth of the force. */
function policeDeployment(w: WorldState): PoliceDeployment {
  let deployment = policeDeploymentCache.get(w);
  if (deployment && deployment.policeCount === w.policeIds.length &&
    deployment.facilities.every((facility) => w.buildings[facility.id] === facility && facility.state !== 'destroyed')) {
    return deployment;
  }

  const facilities = policeFacilities(w);
  const officers = w.policeIds.map((id) => w.people[id])
    .filter((p): p is Person => !!p && p.role === 'police' && p.status === 'active')
    .sort((a, b) => a.id - b.id);
  const assignments = new Map<number, Building>();
  const counts = new Map<number, number>();
  const capacity = facilities.length ? Math.ceil(officers.length / facilities.length) : 0;
  for (const officer of officers) {
    const beat = officerBeatBlock(w, officer);
    const from = beat?.center ?? officer.pos;
    const nearest = [...facilities].sort((a, b) =>
      dist(w.lots[a.lotId].center, from) - dist(w.lots[b.lotId].center, from) || a.id - b.id);
    const assigned = nearest.find((facility) => (counts.get(facility.id) ?? 0) < capacity) ?? nearest[0];
    if (!assigned) continue;
    assignments.set(officer.id, assigned);
    counts.set(assigned.id, (counts.get(assigned.id) ?? 0) + 1);
  }
  deployment = { policeCount: w.policeIds.length, facilities, assignments };
  policeDeploymentCache.set(w, deployment);
  return deployment;
}

function assignedPoliceStation(w: WorldState, p: Person): Building | undefined {
  const deployment = policeDeployment(w);
  return deployment.assignments.get(p.id) ?? policeStation(w);
}

/** A quarter of on-duty officers patrol, with each officer's four-hour shift offset independently. */
function onFootBeat(w: WorldState, p: Person): boolean {
  const shiftBucket = Math.floor((w.minute + (hash32(p.id * 733) % 240)) / 240);
  return hash32(p.id * 2246822519 + shiftBucket * 40503) % 100 < 25;
}

function nearbyBeatBlocks(w: WorldState, anchor: Block, radius: number): Block[] {
  const found = new Map<number, Block>();
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const block = cityBlockAt(w, anchor.gx + dx, anchor.gy + dy);
      if (block && hasFootway(block)) found.set(block.id, block);
    }
  }
  return [...found.values()];
}

function patrolBeatTo(w: WorldState, rng: Rng, p: Person, anchor: Block, radiusBlocks: number): void {
  const nearby = nearbyBeatBlocks(w, anchor, radiusBlocks);
  const hot = nearbyBeatBlocks(w, anchor, 6).filter((block) => block.crimeHeat > 20);
  const targets = hot.length ? hot : nearby;
  if (!targets.length) return;
  const block = targets[rng.int(0, targets.length - 1)];
  if (w.cityLayout) { setDestination(w, p, blockPavement(block, rng.int(0, 100000))); return; }
  const out = (BLOCK_SIZE / 2 + 1.6) * (rng.range(-1, 1) < 0 ? -1 : 1);
  const along = rng.range(-BLOCK_SIZE / 2, BLOCK_SIZE / 2);
  setDestination(w, p, (p.id & 2) === 0
    ? { x: block.center.x + along, y: block.center.y + out }
    : { x: block.center.x + out, y: block.center.y + along });
}

function enterHome(w: WorldState, p: Person, home: Building): void {
  clearDestination(p);
  p.buildingId = home.id;
  p.inVehicle = false;
  p.pos = { ...w.lots[home.lotId].center };
}

function leaveHome(w: WorldState, p: Person, home: Building): void {
  if (p.buildingId !== home.id) return;
  p.buildingId = null;
  p.pos = buildingDoor(w, home);
}

function enterBuilding(w: WorldState, p: Person, building: Building): void {
  clearDestination(p);
  p.buildingId = building.id;
  p.inVehicle = false;
  p.pos = { ...w.lots[building.lotId].center };
}

function goToPoliceStation(w: WorldState, p: Person, station: Building, minutes: number,
  traffic: ReturnType<typeof trafficContext>): boolean {
  if (p.buildingId === station.id) return true;
  if (p.inVehicle) alight(w, p);
  if (p.buildingId != null) {
    const previous = w.buildings[p.buildingId];
    if (previous) p.pos = buildingDoor(w, previous);
    p.buildingId = null;
  }
  const target = buildingDoor(w, station);
  if (!p.dest || dist(p.dest, target) > 1) {
    clearDestination(p);
    setDestination(w, p, target);
  }
  if (stepPerson(p, minutes, traffic)) enterBuilding(w, p, station);
  return true;
}

function goHome(w: WorldState, p: Person, home: Building, minutes: number, traffic: ReturnType<typeof trafficContext>): boolean {
  if (p.buildingId === home.id) return true;
  const target = buildingDoor(w, home);
  const official = p.role === 'mayor' || p.role === 'policeChief' || p.role === 'judge' || p.role === 'da' || p.role === 'fbiHead';
  // Officials make the longer evening commute by car. This is deliberately a
  // lightweight service trip (no permanent fleet entry); the existing vehicle
  // route, traffic and renderer still show a real period car on the street.
  if (p.inVehicle && p.dest) {
    if (stepPerson(p, minutes, traffic)) { p.inVehicle = false; enterHome(w, p, home); }
    return true;
  }
  if (p.inVehicle) p.inVehicle = false;
  const homeGoal = p.tramTrip ? p.tramTrip.finalDest : p.dest;
  if (!homeGoal || dist(homeGoal, target) > 1) {
    clearDestination(p);
    if (official && dist(p.pos, target) > DRIVE_MIN_DISTANCE) p.inVehicle = true;
    setDestination(w, p, target);
  }
  const stepped = stepPerson(p, minutes, traffic);
  if (p.tramTrip) {
    arriveAtTramPlatformIfClose(w, p);
    return true;
  }
  if (stepped) { p.inVehicle = false; enterHome(w, p, home); }
  return true;
}

function goToNightVenue(w: WorldState, p: Person, venue: Building): void {
  if (p.buildingId != null) {
    const previous = w.buildings[p.buildingId];
    if (previous) p.pos = buildingDoor(w, previous);
    p.buildingId = null;
  }
  if (p.inVehicle) alight(w, p);
  clearDestination(p);
  if (['mayor', 'policeChief', 'judge', 'da', 'fbiHead'].includes(p.role) &&
      dist(p.pos, buildingDoor(w, venue)) > DRIVE_MIN_DISTANCE) p.inVehicle = true;
  setDestination(w, p, buildingDoor(w, venue));
}

function enterNightVenue(w: WorldState, p: Person, venue: Building): void {
  if (dist(p.pos, buildingDoor(w, venue)) < 5) {
    clearDestination(p);
    p.inVehicle = false;
    p.buildingId = venue.id;
    p.pos = { ...w.lots[venue.lotId].center };
    venue.leisureVisits = (venue.leisureVisits ?? 0) + 1;
    if (['mayor', 'policeChief', 'judge', 'da', 'police'].includes(p.role) &&
        (venue.typeId === 'whorehouse' || venue.typeId === 'casino') && venue.ownerGangId != null) {
      const gangId = venue.ownerGangId;
      p.leverage ??= {};
      p.leverage[gangId] = { venueId: venue.id, untilMinute: campaignMinute(w) + 7 * FULL_DAY_MINUTES };
      if (w.gangs[gangId]?.isPlayer) addMessage(w, 'waiting', `${p.name} visited your ${venue.typeId === 'whorehouse' ? 'brothel' : 'casino'}. Your lawyer can use this leverage for a cheaper bribe.`, buildingDoor(w, venue), p.id);
    }
  }
}

function ownerWorkplace(w: WorldState, p: Person, now: number): Building | undefined {
  let entry = ownerWorkplaceCache.get(w);
  if (entry) {
    const cached = entry.map.get(p.id);
    if (cached?.ownerPersonId === p.id && cached.state !== 'destroyed') return cached;
    if (entry.stamp === now) return undefined;
  }
  const map = entry ? entry.map : new Map<number, Building>();
  map.clear();
  for (const b of allBuildings(w)) {
    if (
      b.ownerPersonId != null &&
      b.state !== 'destroyed' &&
      (!map.has(b.ownerPersonId) || b.id < map.get(b.ownerPersonId)!.id)
    ) {
      map.set(b.ownerPersonId, b);
    }
  }
  if (entry) entry.stamp = now;
  else ownerWorkplaceCache.set(w, { stamp: now, map });
  return map.get(p.id);
}

function commuteToOfficialBuilding(
  w: WorldState,
  p: Person,
  building: Building,
  minutes: number,
  traffic: ReturnType<typeof trafficContext>,
  asNightVenue = false,
): void {
  if (p.buildingId === building.id) return;
  if (p.buildingId != null) {
    const previous = w.buildings[p.buildingId];
    if (previous) p.pos = buildingDoor(w, previous);
    p.buildingId = null;
  }
  const target = buildingDoor(w, building);
  if (dist(p.pos, target) <= 3.5) {
    p.inVehicle = false;
    if (asNightVenue) enterNightVenue(w, p, building);
    else enterBuilding(w, p, building);
    return;
  }
  if (p.inVehicle && p.dest && dist(building.id === p.homeBuildingId ? target : target, p.dest) <= 18) {
    if (stepPerson(p, minutes, traffic)) {
      p.inVehicle = false;
      if (asNightVenue) enterNightVenue(w, p, building);
      else enterBuilding(w, p, building);
    }
    return;
  }
  if (p.inVehicle) p.inVehicle = false;
  const curGoal = p.tramTrip ? p.tramTrip.finalDest : p.dest;
  if (!curGoal || dist(curGoal, target) > 1.5) {
    clearDestination(p);
    if (dist(p.pos, target) > DRIVE_MIN_DISTANCE) p.inVehicle = true;
    setDestination(w, p, target);
  }
  const stepped = stepPerson(p, minutes, traffic);
  if (p.tramTrip) {
    arriveAtTramPlatformIfClose(w, p);
    return;
  }
  if (stepped) {
    p.inVehicle = false;
    if (asNightVenue) enterNightVenue(w, p, building);
    else enterBuilding(w, p, building);
  }
}

/**
 * 24-hour routine for City Officials (`mayor`, `policeChief`, `da`, `judge`, `fbiHead`):
 * - 07:30 – 18:30: On duty indoors at their civic office (`cityHall`, `policeHQ`, `courthouse`, `fbiHQ`),
 *   with an optional short 12:50 – 13:35 downtown lunch walk (`<= 2` blocks) on ~35% of days.
 * - 18:30 – 22:30: ~50% of evenings dine/socialise at upscale hotels, restaurants, jazz clubs,
 *   casinos, speakeasies, or brothels (triggering lawyer bribe leverage when gang-owned), else head home.
 * - 22:30 – 07:30: Retire indoors at their assigned upscale residence (`p.homeBuildingId`).
 */
function officialRoutine(
  w: WorldState,
  p: Person,
  minutes: number,
  traffic: ReturnType<typeof trafficContext>,
  t: AmbientTime,
): void {
  const home = homeFor(w, p);
  const office = officialCivicOffice(w, p);
  const clock = t.clock;
  const day = t.day;

  // Late night & early dawn (22:30 – 07:30): retire indoors at upscale home residence.
  if (clock >= 22 * 60 + 30 || clock < 7 * 60 + 30) {
    delete p.leisureVisit;
    if (home) {
      if (p.buildingId != null && p.buildingId !== home.id) {
        const prev = w.buildings[p.buildingId];
        if (prev) p.pos = buildingDoor(w, prev);
        p.buildingId = null;
      }
      goHome(w, p, home, minutes, traffic);
    }
    return;
  }

  // Daytime office hours (07:30 – 18:30): civic chambers duty, with a brief optional 12:50–13:35 nearby lunch.
  if (clock < 18 * 60 + 30) {
    if (p.leisureVisit && (p.leisureVisit.day !== day || p.leisureVisit.startMinute >= 18 * 60)) {
      delete p.leisureVisit;
    }
    const lunchRoll = hash32(p.id * 1597334677 + day * 3266489917) % 100;
    const lunchStart = 12 * 60 + 50 + (hash32(p.id * 191 + day) % 10);
    const lunchEnd = lunchStart + 40;
    if (!t.weekend && lunchRoll < 35 && clock >= lunchStart && clock < lunchEnd) {
      if (!p.leisureVisit) {
        const lunchSpot = nightVenue(w, p, day, 2.2);
        if (lunchSpot) {
          p.leisureVisit = { day, venueId: lunchSpot.id, startMinute: lunchStart, endMinute: lunchEnd };
        }
      }
      const lunchVenue = p.leisureVisit ? w.buildings[p.leisureVisit.venueId] : undefined;
      if (lunchVenue && lunchVenue.state === 'trading') {
        commuteToOfficialBuilding(w, p, lunchVenue, minutes, traffic, true);
        return;
      }
    }
    if (office) {
      commuteToOfficialBuilding(w, p, office, minutes, traffic, false);
    }
    return;
  }

  // Evening window (18:30 – 22:30): ~50% dine or socialise at upscale/vice venues, then drive home.
  if (p.leisureVisit && (p.leisureVisit.day !== day || p.leisureVisit.startMinute < 18 * 60)) {
    delete p.leisureVisit;
  }
  if (!p.leisureVisit) {
    const outChance = t.weekend ? 62 : 50;
    const roll = hash32(p.id * 2246822519 + day * 3266489917) % 100;
    if (roll < outChance) {
      const start = 18 * 60 + 30 + (hash32(p.id * 668265263 + day) % 45);
      const end = Math.min(22 * 60 + 20, start + 130 + (hash32(p.id + day * 374761393) % 65));
      if (clock >= start && clock < end) {
        const venue = nightVenue(w, p, day);
        if (venue) {
          p.leisureVisit = { day, venueId: venue.id, startMinute: start, endMinute: end };
        }
      }
    }
  }
  const visit = p.leisureVisit;
  const venue = visit ? w.buildings[visit.venueId] : undefined;
  if (visit && venue?.state === 'trading' && clock >= visit.startMinute && clock < visit.endMinute) {
    commuteToOfficialBuilding(w, p, venue, minutes, traffic, true);
    return;
  }
  if (home) {
    if (p.buildingId != null && p.buildingId !== home.id) {
      const prev = w.buildings[p.buildingId];
      if (prev) p.pos = buildingDoor(w, prev);
      p.buildingId = null;
    }
    goHome(w, p, home, minutes, traffic);
  }
}

/** Shopkeepers work weekdays from 8 to 6, then use the city's existing home
 * and leisure schedule. The workplace search is cached and rechecked on sale. */
function ownerRoutine(w: WorldState, p: Person, minutes: number, traffic: ReturnType<typeof trafficContext>, t: AmbientTime): void {
  const work = ownerWorkplace(w, p, t.now);
  if (work?.state === 'trading') {
    // On site while the doors are open; leave home early enough to unlock ~15 minutes before opening.
    const untilOpen = minutesUntilBusinessOpens(w, work, w.minute);
    const home = homeFor(w, p);
    const walkMinutes = home && home.id !== work.id
      ? dist(w.lots[home.lotId].center, w.lots[work.lotId].center) / Math.max(0.5, WALK_SPEED * movementScale())
      : 0;
    if (untilOpen <= 15 + Math.ceil(walkMinutes)) {
      commuteToWork(w, p, work, minutes, traffic);
      return;
    }
  }
  homeAtNight(w, p, true, minutes, traffic, t);
}

function commuteToWork(w: WorldState, p: Person, workplace: Building, minutes: number,
  traffic: ReturnType<typeof trafficContext>): void {
  if (p.buildingId === workplace.id || p.tramTrip) return;
  if (p.buildingId != null) {
    const previous = w.buildings[p.buildingId];
    if (previous) p.pos = buildingDoor(w, previous);
    p.buildingId = null;
  }
  if (p.inVehicle) { alight(w, p); p.inVehicle = false; }
  const target = buildingDoor(w, workplace);
  if (!p.dest || dist(p.dest, target) > 1) {
    clearDestination(p);
    setDestination(w, p, target);
  }
  const stepped = stepPerson(p, minutes, traffic);
  if (p.tramTrip) {
    arriveAtTramPlatformIfClose(w, p);
    return;
  }
  if (stepped) enterBuilding(w, p, workplace);
}

/** Returns true while home, on weekend leave, or taking a leisure trip. */
function homeAtNight(w: WorldState, p: Person, night: boolean, minutes: number,
  traffic: ReturnType<typeof trafficContext>, t: AmbientTime): boolean {
  if (!NIGHT_HOME_ROLES.has(p.role)) return false;
  // A newspaper's editor runs the presses through the night; he does not go home.
  if (p.role === 'reporter' && p.buildingId != null && w.buildings[p.buildingId]?.ownerPersonId === p.id) return false;
  const home = homeFor(w, p);
  const official = p.role === 'mayor' || p.role === 'policeChief' || p.role === 'judge' || p.role === 'da' || p.role === 'fbiHead';
  if (!home) return false;
  const station = p.role === 'police' ? assignedPoliceStation(w, p) : undefined;
  const weekend = t.weekend;
  const offDuty = weekend || night || t.hour >= 18;
  if (station && policeOnDuty(w, p) && offDuty) return goToPoliceStation(w, p, station, minutes, traffic);
  // Daytime duty: the reserve waits inside the station (nobody piled up on the pavement);
  // the foot-beat share leaves below and patrols the precinct.
  if (station && !p.emergencyResponse && policeOnDuty(w, p) && !onFootBeat(w, p)) return goToPoliceStation(w, p, station, minutes, traffic);
  if (!offDuty) {
    // Finish a long official car ride even if dawn arrives before the car
    // reaches its kerb; otherwise the morning role pass would leave the car
    // flag stranded on the road.
    if (official && p.inVehicle && p.dest) return goHome(w, p, home, minutes, traffic);
    if (p.buildingId === home.id) leaveHome(w, p, home);
    else if (station && p.buildingId === station.id) leaveHome(w, p, station);
    else if (p.buildingId != null && w.buildings[p.buildingId]?.ownerPersonId !== p.id) {
      const venue = w.buildings[p.buildingId];
      p.buildingId = null;
      p.pos = venue ? buildingDoor(w, venue) : buildingDoor(w, home);
    }
    return false;
  }

  // An official who has already reached their own front door is done for the
  // night. Enter before considering an optional leisure trip: regenerated
  // cities can assign different stable person IDs, but arriving home must not
  // turn into an immediate drive back across town.
  if (official && p.buildingId == null && !p.dest && dist(p.pos, buildingDoor(w, home)) < 5) {
    delete p.leisureVisit;
    enterHome(w, p, home);
    return true;
  }

  const day = t.day;
  const clock = t.clock;
  if (p.leisureVisit?.day !== day) delete p.leisureVisit;
  if (!p.leisureVisit) {
    const chance = weekend ? p.role === 'citizen' || p.role === 'snitch' ? 72 : 55
      : p.role === 'citizen' || p.role === 'snitch' ? 22 : 15;
    const chosen = hash32(p.id * 2246822519 + day * 3266489917) % 100;
    if (chosen < chance) {
      const start = (weekend ? 10 : 18) * 60 + hash32(p.id * 668265263 + day) % (weekend ? 9 * 60 : 4 * 60);
      if (clock >= start) {
        const end = Math.min(23 * 60, start + 120 + hash32(p.id + day * 374761393) % 150);
        if (clock < end) {
          const venue = nightVenue(w, p, day);
          if (venue) p.leisureVisit = { day, venueId: venue.id, startMinute: start, endMinute: end };
        }
      }
    }
  }
  const visit = p.leisureVisit;
  const venue = visit ? w.buildings[visit.venueId] : undefined;
  if (visit && venue?.state === 'trading' && clock >= visit.startMinute && clock < visit.endMinute) {
    if (p.buildingId === venue.id) return true;
    const venueDoor = buildingDoor(w, venue);
    const venueGoal = p.tramTrip ? p.tramTrip.finalDest : p.dest;
    if (!venueGoal || dist(venueGoal, venueDoor) > 1) goToNightVenue(w, p, venue);
    const stepped = stepPerson(p, minutes, traffic);
    if (p.tramTrip) {
      arriveAtTramPlatformIfClose(w, p);
      return true;
    }
    if (stepped) enterNightVenue(w, p, venue);
    return true;
  }
  if (p.buildingId != null && p.buildingId !== home.id) {
    const previous = w.buildings[p.buildingId];
    if (previous) p.pos = buildingDoor(w, previous);
    p.buildingId = null;
  }
  return goHome(w, p, home, minutes, traffic);
}

/** How strongly a block draws errands (0x606840 reads block+104). That byte is
 * the land value (0x537D70 copies it from the generator grid), so the original
 * city uses its own; elsewhere trading businesses stand in for it. */
function tradingOn(w: WorldState, blk: Block): number {
  if (blk.original) return blk.original.landValue;
  let n = 0;
  for (const id of blk.lotIds) if (w.buildings[w.lots[id].buildingId]?.state === 'trading') n++;
  return n;
}

function wanderTo(w: WorldState, rng: Rng, p: Person, radiusBlocks: number, night = false): void {
  const gx = Math.floor(p.pos.x / CELL);
  const gy = Math.floor(p.pos.y / CELL);
  // Up to four tries for a block with a pavement (a failed pick used to cost a
  // whole extra wait); of the first two found, the busier one wins.
  let blk: Block | undefined, found = 0;
  for (let attempt = 0; attempt < 4 && found < 2; attempt++) {
    const nx = Math.max(0, Math.min(w.gridW - 1, gx + rng.int(-radiusBlocks, radiusBlocks)));
    const ny = Math.max(0, Math.min(w.gridH - 1, gy + rng.int(-radiusBlocks, radiusBlocks)));
    const candidate = cityBlockAt(w, nx, ny);
    if (!candidate || !hasFootway(candidate)) continue;
    found++;
    const appeal = (block: Block) => {
      if (!night) return tradingOn(w, block);
      // Evening traffic gathers around bars, hotels and protected businesses.
      let value = block.original ? block.original.landValue / 4 : 0;
      for (const lotId of block.lotIds) {
        const site = w.buildings[w.lots[lotId].buildingId];
        if (!site || site.state !== 'trading') continue;
        if (['poolHall', 'cafe', 'hotelSmall', 'hotelLarge', 'restaurant', 'speakeasy', 'casino'].includes(site.typeId)) value += 40;
        else if (site.cls === 'tenement') value += 4;
      }
      return value;
    };
    if (!blk || appeal(candidate) > appeal(blk)) blk = candidate;
  }
  if (!blk) return;
  if (w.cityLayout) { setDestination(w, p, blockPavement(blk, rng.int(0, 100000))); return; }
  // Aim for the pavement around the block rather than the middle of it: the
  // middle is where the buildings are, and a figure standing in one is a
  // figure nobody can see or click on.
  const along = rng.range(-BLOCK_SIZE / 2, BLOCK_SIZE / 2);
  const side = rng.range(-1, 1) < 0 ? -1 : 1;
  const out = (BLOCK_SIZE / 2 + 1.6) * side;
  const lengthways = (p.id & 2) === 0;
  setDestination(
    w,
    p,
    lengthways
      ? { x: blk.center.x + along, y: blk.center.y + out }
      : { x: blk.center.x + out, y: blk.center.y + along },
  );
}

import { activeBlocks, blockPavement, cityBlockAt, hasFootway } from '../cityLayout';
