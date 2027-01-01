import { BLOCK_SIZE, CELL, DRIVE_MIN_DISTANCE, DRIVE_SPEED, WALK_SPEED, movementScale } from '../constants';
import { businessHoursFor, isBusinessOpen, minutesUntilBusinessOpens } from '../businessHours';
import { FULL_DAY_MINUTES, campaignMinute, hourOfDay } from '../calendar';
import { isWeekend, policeOnDuty } from '../duty';
import { addMessage } from '../events';
import { presentPhoto } from '../presentationEvents';
import { specialistParticipants, specialistVisitTargets } from '../specialistJobs';
import { clearDestination, earlySteps, setDestination, stepPerson } from '../movement';
import { onRoad, parkingSpot, pavementBeside, roadHeading } from '../vehicleNavigation';
import { trafficContext } from '../traffic';
import { peopleList } from '../entityLists';
import { peopleSlice } from '../peopleSlices';
import { hash32 } from '../hash';
import { alight, parkedSpots, withinBoardingReach } from '../transport';
import { arriveAtTramPlatformIfClose } from '../tramCommute';
import { findNearestFireStation } from './buildingEmergency';
import { Rng } from '../rng';
import type { Block, Building, ID, Person, PersonRole, Vec2, WorldState } from '../types';
import { allBuildings, buildingDoor, buildingDoorRef, dist } from '../world';
import { policeFleetOfficer } from '../policeFleet';
import { picketAssignmentForCitizen } from '../laborUnions';
import { isEliteVipOwner, syncVipFleet, vipCurbParkingSpot } from '../vipFleet';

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
  // Reconcile VIP motorcar ownership once per full minute (never consumes `w.rng`).
  if (w.vipFleet && (!slice || (!slice.early && slice.index === 0))) {
    syncVipFleet(w, (world, person) => homeFor(world, person));
  }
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
    if (p.orderId != null || p.streetOrder != null || p.assignedGuardBuildingId != null) return; // already handled by an order or building guard system
    if (p.shockReaction && p.shockReaction.week === w.week && w.minute < p.shockReaction.untilMinute) return;
    if (p.fbiAssignment || p.policeTask) return;
    if (p.role === 'police' && policeFleetOfficer(w, p.id)) return;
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
      if (p.role === 'citizen') {
        citizenRoutine(w, p, minutes, traffic, t);
        return;
      }
      if (p.tramTrip.phase === 'approaching' && p.dest) stepPerson(p, minutes, traffic);
      return;
    }
    if (p.role === 'citizen') {
      citizenRoutine(w, p, minutes, traffic, t);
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
          const previous = { ...p.pos };
          if (stepPerson(p, minutes, traffic) && !night) {
            wanderTo(w, rng, p, 5, false, { x: p.pos.x - previous.x, y: p.pos.y - previous.y });
          }
        }
        break;
      }
      case 'reporter': {
        // Editors remain at the newspaper; its other reporters work on the street.
        const premises = p.buildingId != null ? w.buildings[p.buildingId] : null;
        if (premises?.ownerPersonId === p.id) break;
        // A field reporter works the street; he is not inside the newspaper.
        if (premises) p.buildingId = null;
        if (p.dest) {
          const previous = { ...p.pos };
          if (stepPerson(p, minutes, traffic) && !night && p.buildingId == null) {
            wanderTo(w, rng, p, 2, false, { x: p.pos.x - previous.x, y: p.pos.y - previous.y });
          }
        }
        else if (!night && rng.chance(.08 * minutes)) wanderTo(w, rng, p, 2);
        // A stationary field reporter occasionally takes a photograph. This
        // visual cue uses no random draw and does not alter travel or reporting.
        if(!p.dest && (w.minute+p.id)%17===0)presentPhoto(w,p);
        break;
      }
      case 'police': {
        // Police do not run a random ambient walk. They stay at their home or
        // station until a witnessed crime gives them an emergencyResponse;
        // that response is the only route that puts an officer back in a car.
        if (p.dest) {
          if (stepPerson(p, minutes, traffic) && !night && policeOnDuty(w, p) && onFootBeat(w, p)) {
            const beat = officerBeatBlock(w, p);
            if (beat) patrolBeatTo(w, rng, p, beat, 3);
          }
        }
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
  'citizen', 'owner', 'snitch', 'police', 'fbi', 'reporter',
]);
const OFFICIAL_CAR_MIN_DISTANCE = 420;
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
interface CitizenPlaceIndex {
  workplaces: Map<number, Building[]>;
  shops: Map<number, Building[]>;
  churches: Building[];
}
interface CitizenStop {
  buildingId: number;
  start: number;
  end: number;
}
interface CitizenDailyPlan {
  day: number;
  wakeAt: number;
  homeAt: number;
  shiftWorker: boolean;
  workplaceId: number | null;
  workStart: number;
  lunchStart: number;
  lunchEnd: number;
  workEnd: number;
  shopStops: CitizenStop[];
  churchStop: CitizenStop | null;
  nightStart: number;
  nightEnd: number;
  nightVenueId: number | null;
  plannedDoors: Readonly<Vec2>[];
}
const residentialCache = new WeakMap<WorldState, ResidentialIndex>();
const nightlifeCache = new WeakMap<WorldState, { day: number; venues: Building[]; grid: Map<number, Building[]> }>();
const citizenPlaceCache = new WeakMap<WorldState, CitizenPlaceIndex>();
const citizenPlanCache = new WeakMap<WorldState, Map<number, CitizenDailyPlan>>();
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
const ownerWorkplaceCache = new WeakMap<WorldState, { stamp: number; map: Map<number, Building | null> }>();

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
  if (Number.isFinite(p.pos?.x) && Number.isFinite(p.pos?.y)) return p.pos;
  const current = p.buildingId == null ? undefined : w.buildings[p.buildingId];
  if (current) return w.lots[current.lotId].center;
  return { x: Math.floor(w.gridW / 2) * CELL, y: Math.floor(w.gridH / 2) * CELL };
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
  const saved = p.homeBuildingId == null ? undefined : w.buildings[p.homeBuildingId];
  if (!forceLocalCheck && saved && residential(saved) && p.role !== 'owner' && !isOfficialRole(p.role)) {
    return saved;
  }
  let index = getResidentialIndex(w);
  if (!index.homes.length) return undefined;
  const anchor = personNeighborhoodAnchor(w, p);
  if (p.homeBuildingId != null && (!saved || !residential(saved))) {
    index = buildResidentialIndex(w);
  }

  const usesUpscaleCommuteHome = isOfficialRole(p.role) || isEliteVipOwner(w, p);
  if (saved && residential(saved)) {
    const savedDist = dist(w.lots[saved.lotId].center, anchor);
    if (usesUpscaleCommuteHome) {
      const validUpscaleHome =
        index.upscaleIds.has(saved.id) &&
        savedDist <= 13 * CELL &&
        (savedDist >= 2 * CELL || !hasGridHomeWithin(index.upscaleGrid, w, anchor, 12 * CELL, 2.5 * CELL));
      if (validUpscaleHome) return saved;
    } else if (p.role === 'owner') {
      const hasMuchCloser = savedDist > 6 * CELL && hasGridHomeWithin(index.homesGrid, w, anchor, 4 * CELL);
      if (!hasMuchCloser) return saved;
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
  if (usesUpscaleCommuteHome) {
    seedSalt = 0x55505343;
    pool = pickLocalPool(index.upscaleHomes, index.upscaleGrid, w, anchor, [8 * CELL, 12 * CELL, 15 * CELL], 10, 2.5 * CELL);
  } else if (p.role === 'owner') {
    pool = pickLocalPool(index.homes, index.homesGrid, w, anchor, [3 * CELL, 5 * CELL, 6 * CELL, 9 * CELL], 8);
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
    if (!NIGHT_HOME_ROLES.has(p.role) && !isOfficialRole(p.role)) continue;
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

function getNightlifeCache(w: WorldState, day: number): { day: number; venues: Building[]; grid: Map<number, Building[]> } {
  let cached = nightlifeCache.get(w);
  if (!cached || cached.day !== day) {
    const venues = allBuildings(w).filter(b => NIGHTLIFE_TYPES.has(b.typeId)).sort((a, b) => a.id - b.id);
    cached = { day, venues, grid: buildSpatialGrid(w, venues) };
    nightlifeCache.set(w, cached);
  }
  return cached;
}

function nightVenue(w: WorldState, p: Person, day: number, maxRadiusBlocks?: number): Building | undefined {
  const cached = getNightlifeCache(w, day);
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

function citizenPlaces(w: WorldState): CitizenPlaceIndex {
  let index = citizenPlaceCache.get(w);
  if (index) return index;
  const buildings = allBuildings(w).filter((b) => b.state === 'trading');
  const workplaces = buildings.filter((b) =>
    ['industrial', 'commercial', 'municipal'].includes(b.cls) &&
    !['policeHQ', 'policeStation', 'fbiHQ', 'hospital', 'firehouse', 'powerPlant', 'waterPlant'].includes(b.typeId));
  const shops = buildings.filter((b) => b.cls === 'commercial');
  index = {
    workplaces: buildSpatialGrid(w, workplaces),
    shops: buildSpatialGrid(w, shops),
    churches: allBuildings(w).filter((b) => b.typeId === 'church' && b.state !== 'destroyed').sort((a, b) => a.id - b.id),
  };
  citizenPlaceCache.set(w, index);
  return index;
}

function localCitizenPlacesByDist(
  w: WorldState,
  grid: Map<number, Building[]>,
  center: { x: number; y: number },
  minBlocks: number,
  maxBlocks: number,
  predicate?: (b: Building) => boolean,
): Building[] {
  const stride = Math.max(64, w.gridW + 8);
  const gx = Math.floor(center.x / CELL), gy = Math.floor(center.y / CELL);
  const span = Math.ceil(maxBlocks);
  const minR2 = (minBlocks * CELL) ** 2;
  const maxR2 = (maxBlocks * CELL) ** 2;
  const cx = center.x, cy = center.y;
  const hits: { b: Building; d2: number }[] = [];
  const y0 = Math.max(0, gy - span), y1 = Math.min(w.gridH - 1, gy + span);
  const x0 = Math.max(0, gx - span), x1 = Math.min(w.gridW - 1, gx + span);
  for (let y = y0; y <= y1; y++) {
    const rowBase = y * stride;
    for (let x = x0; x <= x1; x++) {
      const bucket = grid.get(rowBase + x);
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const building = bucket[i];
        const c = w.lots[building.lotId].center;
        const dx = c.x - cx;
        const dy = c.y - cy;
        const d2 = dx * dx + dy * dy;
        if (d2 >= minR2 && d2 <= maxR2 && (!predicate || predicate(building))) {
          hits.push({ b: building, d2 });
        }
      }
    }
  }
  hits.sort((a, b) => a.d2 - b.d2 || a.b.id - b.b.id);
  return hits.map((h) => h.b);
}

function stableCitizenChoice<T>(items: T[], seed: number): T | undefined {
  return items.length ? items[hash32(seed) % items.length] : undefined;
}

function queryNightlifeRadius(
  w: WorldState,
  grid: Map<number, Building[]>,
  center: { x: number; y: number },
  maxBlocks: number,
  openAt: number,
): Building[] {
  const stride = Math.max(64, w.gridW + 8);
  const gx = Math.floor(center.x / CELL), gy = Math.floor(center.y / CELL);
  const maxR2 = (maxBlocks * CELL) ** 2;
  const cx = center.x, cy = center.y;
  const out: Building[] = [];
  const y0 = Math.max(0, gy - maxBlocks), y1 = Math.min(w.gridH - 1, gy + maxBlocks);
  const x0 = Math.max(0, gx - maxBlocks), x1 = Math.min(w.gridW - 1, gx + maxBlocks);
  for (let y = y0; y <= y1; y++) {
    const rowBase = y * stride;
    for (let x = x0; x <= x1; x++) {
      const bucket = grid.get(rowBase + x);
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const venue = bucket[i];
        if (venue.state !== 'trading') continue;
        const c = w.lots[venue.lotId].center;
        const dx = c.x - cx;
        const dy = c.y - cy;
        if (dx * dx + dy * dy <= maxR2 && isBusinessOpen(w, venue, openAt)) out.push(venue);
      }
    }
  }
  if (out.length > 1) out.sort((a, b) => a.id - b.id);
  return out;
}

function citizenNightVenue(w: WorldState, p: Person, home: Building, day: number, start: number, end: number): Building | undefined {
  const cached = getNightlifeCache(w, day);
  const openAt = day * FULL_DAY_MINUTES + start;
  const homePos = w.lots[home.lotId].center;
  let candidates = queryNightlifeRadius(w, cached.grid, homePos, 3, openAt);
  if (!candidates.length) candidates = queryNightlifeRadius(w, cached.grid, homePos, 5, openAt);
  if (!candidates.length) {
    candidates = cached.venues.filter((venue) => venue.state === 'trading' && isBusinessOpen(w, venue, openAt));
  }
  if (end > 23 * 60 + 30) {
    const lateVenues = candidates.filter((venue) => ['speakeasy', 'jazzClub', 'gamblingDen', 'casino',
      'brothel', 'whorehouse', 'cardGames', 'diceGame', 'bookmaker', 'prizeFight'].includes(venue.typeId));
    if (lateVenues.length) candidates = lateVenues;
  }
  const preference = candidates.filter((venue) => LEISURE_TYPES[leisureProfile(p)].includes(venue.typeId));
  return stableCitizenChoice(preference.length ? preference : candidates,
    p.id * 668265263 + day * 374761393);
}

function citizenDailyPlan(w: WorldState, p: Person, home: Building, t: AmbientTime): CitizenDailyPlan {
  let plans = citizenPlanCache.get(w);
  if (!plans) {
    plans = new Map();
    citizenPlanCache.set(w, plans);
  }
  const cached = plans.get(p.id);
  if (cached && cached.day === t.day &&
    (!cached.workplaceId || w.buildings[cached.workplaceId]?.state !== 'destroyed') &&
    cached.shopStops.every((stop) => w.buildings[stop.buildingId]?.state !== 'destroyed')) return cached;

  const day = t.day;
  const pattern = hash32(p.id * 2654435761) % 100;
  const wakeRoll = hash32(p.id * 733 + day * 40503);
  const wakeAt = t.weekend
    ? 7 * 60 + 30 + wakeRoll % 166
    : pattern < 20 ? 6 * 60 + wakeRoll % 61
      : pattern < 70 ? 7 * 60 + wakeRoll % 61
        : 8 * 60 + wakeRoll % 46;
  const homeAt = 17 * 60 + 15 + hash32(p.id * 1597334677 + day * 3266489917) % 181;
  const wantsShiftWork = !t.weekend && pattern < 50;
  const places = citizenPlaces(w);
  const homePos = w.lots[home.lotId].center;
  let workplace: Building | undefined;
  if (wantsShiftWork) {
    const morningTime = day * FULL_DAY_MINUTES + 8 * 60 + 30;
    const isMorningOpen = (b: Building) => isBusinessOpen(w, b, morningTime);
    let candidates = localCitizenPlacesByDist(w, places.workplaces, homePos, 2, 2.5, isMorningOpen);
    if (!candidates.length) candidates = localCitizenPlacesByDist(w, places.workplaces, homePos, 2, 3, isMorningOpen);
    if (!candidates.length) candidates = localCitizenPlacesByDist(w, places.workplaces, homePos, 2, 5, isMorningOpen);
    if (!candidates.length) candidates = localCitizenPlacesByDist(w, places.workplaces, homePos, 2, 12, isMorningOpen);
    if (!candidates.length) candidates = localCitizenPlacesByDist(w, places.workplaces, homePos, 2, 12);
    workplace = stableCitizenChoice(
      candidates.slice(0, Math.min(8, candidates.length)),
      p.id * 1597334677 + day * 40503 + 19,
    );
  }
  const shiftWorker = wantsShiftWork && workplace != null;

  const shopStops: CitizenStop[] = [];
  if (!shiftWorker) {
    let shops = localCitizenPlacesByDist(w, places.shops, homePos, 0, 5);
    if (!shops.length) shops = localCitizenPlacesByDist(w, places.shops, homePos, 0, 12);
    shops = shops.slice(0, 12);
    const stopCount = hash32(p.id * 668265263 + day * 2246822519) % 100 < 70 ? 2 : 1;
    for (let i = 0; i < stopCount; i++) {
      const start = t.weekend
        ? (i === 0 ? 10 * 60 : 15 * 60) + hash32(p.id * (191 + i) + day * 668265263) % (i === 0 ? 241 : 91)
        : (i === 0 ? 9 * 60 : 11 * 60 + 30) + hash32(p.id * (191 + i) + day * 668265263) % (i === 0 ? 241 : 136);
      const end = start + 20 + hash32(p.id * (733 + i) + day * 40503) % 26;
      const open = shops.filter((shop) => isBusinessOpen(w, shop, day * FULL_DAY_MINUTES + start) &&
        !shopStops.some((stop) => stop.buildingId === shop.id));
      const shop = stableCitizenChoice(open, p.id * (1597334677 + i) + day * 3266489917);
      if (shop) shopStops.push({ buildingId: shop.id, start, end });
    }
  }

  let churchStop: CitizenStop | null = null;
  if (day % 7 === 6 && hash32(p.id * 1013904223 + day * 1664525) % 100 < 24) {
    const maxChurchR2 = (12 * CELL) ** 2;
    const churches = places.churches.filter((church) => {
      const c = w.lots[church.lotId].center;
      const dx = c.x - homePos.x, dy = c.y - homePos.y;
      return dx * dx + dy * dy <= maxChurchR2;
    });
    const church = stableCitizenChoice(churches, p.id * 747796405 + day * 2891336453);
    if (church) {
      const start = 9 * 60 + hash32(p.id * 69069 + day * 362437) % 151;
      churchStop = { buildingId: church.id, start, end: start + 45 + hash32(p.id * 48271 + day) % 31 };
    }
  }

  const nightGroup = hash32(p.id * 2246822519 + day * 3266489917) % 100 < (t.weekend ? 38 : 22);
  const nightStart = 18 * 60 + 30 + hash32(p.id * 668265263 + day * 374761393) % 181;
  const nightEnd = nightStart + 180 + hash32(p.id + day * 2246822519) % 46;
  const nightVenue = nightGroup ? citizenNightVenue(w, p, home, day, nightStart, nightEnd) : undefined;
  const lunchStart = 12 * 60 + 15 + hash32(p.id * 191 + day * 733) % 91;
  const lunchEnd = lunchStart + 45 + hash32(p.id * 40503 + day * 1597334677) % 31;
  const workStart = Math.max(7 * 60, wakeAt + 30);
  const workEnd = Math.min(homeAt - 10, 15 * 60 + 30 + hash32(p.id * 374761393 + day * 668265263) % 121);
  const plannedDoors: Readonly<Vec2>[] = [buildingDoorRef(w, home)];
  if (workplace) plannedDoors.push(buildingDoorRef(w, workplace));
  if (nightVenue) plannedDoors.push(buildingDoorRef(w, nightVenue));
  if (churchStop && w.buildings[churchStop.buildingId]) {
    plannedDoors.push(buildingDoorRef(w, w.buildings[churchStop.buildingId]));
  }
  for (let i = 0; i < shopStops.length; i++) {
    const sb = w.buildings[shopStops[i].buildingId];
    if (sb) plannedDoors.push(buildingDoorRef(w, sb));
  }
  const plan: CitizenDailyPlan = {
    day, wakeAt, homeAt, shiftWorker, workplaceId: workplace?.id ?? null,
    workStart, lunchStart, lunchEnd, workEnd, shopStops, churchStop,
    nightStart, nightEnd, nightVenueId: nightVenue?.id ?? null, plannedDoors,
  };
  plans.set(p.id, plan);
  return plan;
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
  if (w.vipFleet?.[`vip:${p.id}`]) {
    commuteWithVipCar(w, p, home, minutes, traffic, 'home');
    return true;
  }
  if (isOfficialRole(p.role)) {
    commuteToOfficialBuilding(w, p, home, minutes, traffic, false);
    return true;
  }
  if (p.buildingId != null) leaveBuilding(w, p);
  const target = buildingDoorRef(w, home);
  if (p.inVehicle) {
    alight(w, p);
    p.inVehicle = false;
  }
  const homeGoal = p.tramTrip ? p.tramTrip.finalDest : p.dest;
  if (!homeGoal || dist(homeGoal, target) > 1) {
    clearDestination(p);
    setDestination(w, p, { x: target.x, y: target.y });
  }
  const stepped = stepPerson(p, minutes, traffic);
  if (p.tramTrip) {
    arriveAtTramPlatformIfClose(w, p);
    return true;
  }
  if (stepped) { p.inVehicle = false; enterHome(w, p, home); }
  return true;
}

function leaveBuilding(w: WorldState, p: Person): void {
  if (p.buildingId != null) {
    const building = w.buildings[p.buildingId];
    if (building) p.pos = buildingDoor(w, building);
    p.buildingId = null;
  }
  clearDestination(p);
}

function commuteToCitizenPlace(w: WorldState, p: Person, building: Building, minutes: number,
  traffic: ReturnType<typeof trafficContext>): void {
  if (p.buildingId === building.id) return;
  if (p.buildingId != null) leaveBuilding(w, p);
  if (p.inVehicle) { alight(w, p); p.inVehicle = false; }
  const target = buildingDoorRef(w, building);
  const currentGoal = p.tramTrip ? p.tramTrip.finalDest : p.dest;
  if (!currentGoal || dist(currentGoal, target) > 1) {
    clearDestination(p);
    setDestination(w, p, { x: target.x, y: target.y });
  }
  if (p.tramTrip) {
    arriveAtTramPlatformIfClose(w, p);
    return;
  }
  if (stepPerson(p, minutes, traffic)) enterBuilding(w, p, building);
}

function citizenWalkRng(w: WorldState, id: ID, minute: number): Rng {
  return new Rng(hash32(w.options.seed ^ Math.imul(id, 0x9e3779b9) ^ Math.imul(minute, 0x85ebca6b)));
}

function continueCitizenWalk(w: WorldState, p: Person, minutes: number,
  traffic: ReturnType<typeof trafficContext>, radiusBlocks: number, now: number): void {
  if (p.buildingId != null) leaveBuilding(w, p);
  if (p.inVehicle) { alight(w, p); p.inVehicle = false; }
  if (p.tramTrip) return;
  if (!p.dest) {
    wanderTo(w, citizenWalkRng(w, p.id, now), p, radiusBlocks);
    return;
  }
  const previousX = p.pos.x, previousY = p.pos.y;
  if (stepPerson(p, minutes, traffic)) {
    if (p.tramTrip) {
      arriveAtTramPlatformIfClose(w, p);
      return;
    }
    if (p.buildingId == null) {
      wanderTo(w, citizenWalkRng(w, p.id, now), p, radiusBlocks, false, { x: p.pos.x - previousX, y: p.pos.y - previousY });
    }
  }
}

function citizenRoutine(w: WorldState, p: Person, minutes: number,
  traffic: ReturnType<typeof trafficContext>, t: AmbientTime): void {
  let home = p.homeBuildingId == null ? undefined : w.buildings[p.homeBuildingId];
  if (!home || !residential(home)) home = homeFor(w, p);
  if (!home) return;
  const picket = picketAssignmentForCitizen(w, p.id, t.clock);
  if (picket) {
    if (p.buildingId != null) leaveBuilding(w, p);
    if (p.inVehicle) { alight(w, p); p.inVehicle = false; }
    if (p.tramTrip) delete p.tramTrip;
    const d = dist(p.pos, picket.spot);
    if (d > 0.35) {
      if (d <= 14) {
        clearDestination(p);
        const step = Math.min(d, Math.max(1.5, WALK_SPEED * movementScale() * minutes));
        p.pos =
          step >= d
            ? { ...picket.spot }
            : {
                x: p.pos.x + ((picket.spot.x - p.pos.x) / d) * step,
                y: p.pos.y + ((picket.spot.y - p.pos.y) / d) * step,
              };
      } else {
        if (!p.dest || dist(p.dest, picket.spot) > 0.8) {
          clearDestination(p);
          setDestination(w, p, picket.spot);
        }
        if (stepPerson(p, minutes, traffic) || dist(p.pos, picket.spot) <= 1.2) {
          p.pos = { ...picket.spot };
          clearDestination(p);
        }
      }
    } else {
      p.pos = { ...picket.spot };
      clearDestination(p);
    }
    return;
  }
  const plan = citizenDailyPlan(w, p, home, t);
  if (!Number.isFinite(p.pos?.x) || !Number.isFinite(p.pos?.y)) enterHome(w, p, home);
  let nightVenue: Building | undefined;

  const visit = p.leisureVisit;
  if (visit) {
    const start = visit.day * FULL_DAY_MINUTES + visit.startMinute;
    const end = visit.day * FULL_DAY_MINUTES + visit.endMinute;
    const venue = w.buildings[visit.venueId];
    if (t.now >= start && t.now < end && venue?.state === 'trading' && isBusinessOpen(w, venue, t.now)) {
      nightVenue = venue;
    } else if (t.now >= end || (t.now >= start && (!venue || !isBusinessOpen(w, venue, t.now)))) {
      delete p.leisureVisit;
    }
  }

  if (!nightVenue && plan.nightVenueId != null) {
    const start = plan.day * FULL_DAY_MINUTES + plan.nightStart;
    const end = plan.day * FULL_DAY_MINUTES + plan.nightEnd;
    if (t.now >= start && t.now < end) {
      const venue = w.buildings[plan.nightVenueId];
      if (venue?.state === 'trading' && isBusinessOpen(w, venue, t.now)) {
        p.leisureVisit = { day: plan.day, venueId: venue.id, startMinute: plan.nightStart, endMinute: plan.nightEnd };
        nightVenue = venue;
      }
    }
  }

  const homeward = t.clock < plan.wakeAt || ((t.clock >= plan.homeAt || t.clock >= 20 * 60) && !nightVenue);
  let scheduledPlace: Building | undefined;
  if (!nightVenue && !homeward) {
    if (plan.churchStop && t.clock >= plan.churchStop.start && t.clock < plan.churchStop.end) {
      const church = w.buildings[plan.churchStop.buildingId];
      if (church?.state !== 'destroyed') scheduledPlace = church;
    }
    if (!scheduledPlace && plan.shiftWorker && plan.workplaceId != null &&
      ((t.clock >= plan.workStart && t.clock < plan.lunchStart) ||
        (t.clock >= plan.lunchEnd && t.clock < plan.workEnd))) {
      const workplace = w.buildings[plan.workplaceId];
      if (workplace?.state === 'trading' && isBusinessOpen(w, workplace, t.now)) scheduledPlace = workplace;
    }
    if (!scheduledPlace) {
      const stop = plan.shopStops.find((entry) => t.clock >= entry.start && t.clock < entry.end);
      const shop = stop ? w.buildings[stop.buildingId] : undefined;
      if (shop?.state === 'trading' && isBusinessOpen(w, shop, t.now)) scheduledPlace = shop;
    }
  }

  const target = nightVenue ?? (homeward ? home : scheduledPlace);
  if (p.tramTrip) {
    if (target) {
      const targetDoor = buildingDoor(w, target);
      if (dist(p.tramTrip.finalDest, targetDoor) > 1) {
        if (p.tramTrip.phase === 'riding') {
          p.tramTrip.finalDest = targetDoor;
          return;
        }
        delete p.tramTrip;
        clearDestination(p);
      } else {
        if (p.tramTrip.phase === 'approaching' && p.dest) {
          stepPerson(p, minutes, traffic);
          arriveAtTramPlatformIfClose(w, p);
        }
        return;
      }
    } else {
      if (p.tramTrip.phase === 'approaching' && p.dest) {
        stepPerson(p, minutes, traffic);
        arriveAtTramPlatformIfClose(w, p);
      }
      return;
    }
  }

  if (target) {
    if (target.id === home.id) {
      const center = w.lots[home.lotId].center;
      if (p.buildingId === home.id && !p.dest && p.path.length === 0 && !p.inVehicle && !p.halted &&
        p.pos.x === center.x && p.pos.y === center.y) return;
      if (p.buildingId != null && p.buildingId !== home.id) leaveBuilding(w, p);
      if (dist(p.pos, buildingDoorRef(w, home)) <= 3.5) enterHome(w, p, home);
      else goHome(w, p, home, minutes, traffic);
    } else {
      commuteToCitizenPlace(w, p, target, minutes, traffic);
    }
    return;
  }

  if (p.buildingId != null) leaveBuilding(w, p);
  if (p.dest) {
    const dxDest = p.dest.x;
    const dyDest = p.dest.y;
    const doors = plan.plannedDoors;
    for (let i = 0; i < doors.length; i++) {
      const d = doors[i];
      const dx = dxDest - d.x;
      const dy = dyDest - d.y;
      if (dx * dx + dy * dy <= 4) {
        clearDestination(p);
        break;
      }
    }
  }
  continueCitizenWalk(w, p, minutes, traffic, 4, t.now);
}

function goToNightVenue(w: WorldState, p: Person, venue: Building): void {
  if (p.buildingId != null) {
    const previous = w.buildings[p.buildingId];
    if (previous) p.pos = buildingDoor(w, previous);
    p.buildingId = null;
  }
  if (p.inVehicle) alight(w, p);
  clearDestination(p);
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
  if (entry && now - entry.stamp < 60) {
    if (!entry.map.has(p.id)) {
      entry.map.set(p.id, null);
      return undefined;
    }
    const cached = entry.map.get(p.id);
    if (cached === null) return undefined;
    if (cached?.ownerPersonId === p.id && cached.state !== 'destroyed') return cached;
  }
  const map = entry ? entry.map : new Map<number, Building | null>();
  map.clear();
  for (const b of allBuildings(w)) {
    if (b.ownerPersonId == null || b.state === 'destroyed') continue;
    const prev = map.get(b.ownerPersonId);
    if (!prev || b.id < prev.id) {
      map.set(b.ownerPersonId, b);
    }
  }
  if (!map.has(p.id)) map.set(p.id, null);
  if (entry) entry.stamp = now;
  else ownerWorkplaceCache.set(w, { stamp: now, map });
  return map.get(p.id) ?? undefined;
}

const VIP_SHORT_WALK_METRES = 160;

/**
 * Physical walk -> board -> drive -> park -> walk-in commute loop for persistent
 * `w.vipFleet` personal motorcars (`mayor`, `policeChief`, `fbiHead`, `judge`, `da`,
 * and capped elite bank / grand-hotel proprietors).
 */
function commuteWithVipCar(
  w: WorldState,
  p: Person,
  targetBuilding: Building,
  minutes: number,
  traffic: ReturnType<typeof trafficContext>,
  destinationKind: 'work' | 'home' | 'venue',
): void {
  const car = w.vipFleet?.[`vip:${p.id}`];
  if (!car) return;

  const parkedStateFor = (): 'parkedWork' | 'parkedHome' | 'parkedVenue' =>
    destinationKind === 'work' ? 'parkedWork' : destinationKind === 'home' ? 'parkedHome' : 'parkedVenue';

  const resolveDestSlot = (): { pos: Vec2; facing: number } => {
    if (destinationKind === 'work' && targetBuilding.id === car.workBuildingId) {
      return { pos: { ...car.workSlotPos }, facing: car.workSlotFacing };
    }
    if (destinationKind === 'home' && targetBuilding.id === car.homeBuildingId) {
      return { pos: { ...car.homeSlotPos }, facing: car.homeSlotFacing };
    }
    const spot = vipCurbParkingSpot(w, targetBuilding, parkedSpots(w, car.key), 6.0);
    return { pos: spot, facing: roadHeading(w, spot) };
  };

  const enterTarget = () => {
    p.inVehicle = false;
    if (destinationKind === 'venue') {
      const door = buildingDoor(w, targetBuilding);
      if (dist(p.pos, door) >= 4.8) p.pos = { ...door };
      enterNightVenue(w, p, targetBuilding);
    } else if (destinationKind === 'home') {
      enterHome(w, p, targetBuilding);
    } else {
      enterBuilding(w, p, targetBuilding);
    }
  };

  if (p.buildingId === targetBuilding.id) {
    p.inVehicle = false;
    if (car.state === 'driving' || car.state === 'boarding') {
      const settled = car.targetSlotPos
        ? { pos: car.targetSlotPos, facing: car.targetSlotFacing ?? roadHeading(w, car.targetSlotPos) }
        : resolveDestSlot();
      car.pos = { ...settled.pos };
      car.facing = settled.facing;
      car.state = parkedStateFor();
      car.targetBuildingId = null;
      car.targetSlotPos = null;
      delete car.targetSlotFacing;
    }
    return;
  }

  // Phase B — Driving on the road network (`p.inVehicle === true`).
  if (p.inVehicle) {
    if (!onRoad(w, p.pos)) {
      p.inVehicle = false;
      p.pos = pavementBeside(w, car.pos);
      clearDestination(p);
    } else {
      if (car.targetBuildingId !== targetBuilding.id || !car.targetSlotPos) {
        const slot = resolveDestSlot();
        car.targetBuildingId = targetBuilding.id;
        car.targetSlotPos = { ...slot.pos };
        car.targetSlotFacing = slot.facing;
        clearDestination(p);
        setDestination(w, p, slot.pos);
      } else if (!p.dest && dist(p.pos, car.targetSlotPos) > 6.0) {
        setDestination(w, p, car.targetSlotPos);
      }
      const destSlot = car.targetSlotPos!;
      const steppedRoad = p.dest ? stepPerson(p, minutes, traffic) : true;
      const arrivedRoad = steppedRoad || dist(p.pos, destSlot) <= 4.5;
      car.pos = { ...p.pos };
      car.facing = roadHeading(w, car.pos);
      car.state = 'driving';
      if (arrivedRoad) {
        car.pos = { ...destSlot };
        car.facing = car.targetSlotFacing ?? roadHeading(w, destSlot);
        car.state = parkedStateFor();
        car.targetBuildingId = null;
        car.targetSlotPos = null;
        delete car.targetSlotFacing;
        p.inVehicle = false;
        p.pos = pavementBeside(w, car.pos);
        clearDestination(p);
        setDestination(w, p, buildingDoor(w, targetBuilding));
      }
      return;
    }
  }

  let exitedOriginThisTick = false;
  if (p.buildingId != null) {
    leaveBuilding(w, p);
    exitedOriginThisTick = true;
  }
  if (p.tramTrip) {
    delete p.tramTrip;
    clearDestination(p);
  }

  const targetDoor = buildingDoor(w, targetBuilding);
  if (!exitedOriginThisTick && !p.inVehicle && dist(p.pos, targetDoor) <= 3.5) {
    if (car.state === 'boarding') {
      car.state =
        dist(car.pos, car.workSlotPos) <= 3.0
          ? 'parkedWork'
          : dist(car.pos, car.homeSlotPos) <= 3.0
            ? 'parkedHome'
            : 'parkedVenue';
    }
    enterTarget();
    return;
  }
  const carAlreadyAtDestination =
    (destinationKind === 'work' && targetBuilding.id === car.workBuildingId && dist(car.pos, car.workSlotPos) <= 3.0) ||
    (destinationKind === 'home' && targetBuilding.id === car.homeBuildingId && dist(car.pos, car.homeSlotPos) <= 3.0) ||
    (destinationKind === 'venue' && car.state === 'parkedVenue' && dist(car.pos, targetDoor) <= 85);
  const shortNeighborhoodWalk =
    dist(p.pos, targetDoor) <= VIP_SHORT_WALK_METRES &&
    dist(car.pos, p.pos) <= 55 &&
    car.state !== 'boarding';

  // Phase C (or close-by <= 160m lunch/errand walk while car remains parked): walk on foot into `targetDoor`.
  if (carAlreadyAtDestination || shortNeighborhoodWalk) {
    if (car.state === 'boarding') {
      car.state =
        dist(car.pos, car.workSlotPos) <= 3.0
          ? 'parkedWork'
          : dist(car.pos, car.homeSlotPos) <= 3.0
            ? 'parkedHome'
            : 'parkedVenue';
    }
    if (!exitedOriginThisTick && dist(p.pos, targetDoor) <= 3.2) {
      enterTarget();
      return;
    }
    if (!p.dest || dist(p.dest, targetDoor) > 1.5) {
      clearDestination(p);
      setDestination(w, p, targetDoor);
    }
    const reached = stepPerson(p, minutes, traffic) || (!exitedOriginThisTick && dist(p.pos, targetDoor) <= 3.2);
    if (reached) {
      enterTarget();
    }
    return;
  }

  // Phase A — Walk across the sidewalk from the origin doorway to `car.pos`, then board & drive.
  car.state = 'boarding';
  const carKerb = pavementBeside(w, car.pos);
  const withinReach = dist(p.pos, carKerb) <= 3.5 || withinBoardingReach(w, p.pos, car.pos);

  if (exitedOriginThisTick || !withinReach) {
    if (!p.dest || dist(p.dest, carKerb) > 1.5) {
      clearDestination(p);
      setDestination(w, p, carKerb);
    }
    stepPerson(p, minutes, traffic);
    if (exitedOriginThisTick || (dist(p.pos, carKerb) > 3.5 && !withinBoardingReach(w, p.pos, car.pos))) {
      return;
    }
  }

  const slot = resolveDestSlot();
  p.inVehicle = true;
  p.pos = { ...car.pos };
  car.state = 'driving';
  car.targetBuildingId = targetBuilding.id;
  car.targetSlotPos = { ...slot.pos };
  car.targetSlotFacing = slot.facing;
  clearDestination(p);
  setDestination(w, p, slot.pos);
}

function commuteToOfficialBuilding(
  w: WorldState,
  p: Person,
  building: Building,
  minutes: number,
  traffic: ReturnType<typeof trafficContext>,
  asNightVenue = false,
): void {
  if (w.vipFleet?.[`vip:${p.id}`]) {
    const kind: 'work' | 'home' | 'venue' = asNightVenue
      ? 'venue'
      : building.id === p.homeBuildingId
        ? 'home'
        : 'work';
    commuteWithVipCar(w, p, building, minutes, traffic, kind);
    return;
  }
  if (p.buildingId === building.id) return;
  if (p.buildingId != null) {
    const previous = w.buildings[p.buildingId];
    if (previous) p.pos = buildingDoor(w, previous);
    p.buildingId = null;
  }
  const target = buildingDoor(w, building);
  const finishEnter = () => {
    p.inVehicle = false;
    if (asNightVenue) enterNightVenue(w, p, building);
    else if (building.id === p.homeBuildingId) enterHome(w, p, building);
    else enterBuilding(w, p, building);
  };

  if (!p.inVehicle && dist(p.pos, target) <= 3.5) {
    finishEnter();
    return;
  }

  if (p.inVehicle) {
    if (!onRoad(w, p.pos)) {
      p.inVehicle = false;
      p.pos = pavementBeside(w, p.pos);
      clearDestination(p);
    } else {
      const dropRoad = parkingSpot(w, target, parkedSpots(w, `p${p.id}`));
      if (!p.dest || dist(p.dest, dropRoad) > 4) {
        clearDestination(p);
        setDestination(w, p, dropRoad);
      }
      const arrivedRoad = dist(p.pos, dropRoad) <= 2.5 || stepPerson(p, minutes, traffic);
      if (arrivedRoad) {
        p.inVehicle = false;
        clearDestination(p);
        p.pos = pavementBeside(w, p.pos);
        if (dist(p.pos, target) < 4.8) finishEnter();
        else setDestination(w, p, target);
      }
      return;
    }
  }

  const boardRoad = parkingSpot(w, p.pos, parkedSpots(w, `p${p.id}`));
  const boardKerb = pavementBeside(w, boardRoad);
  const boardingReach = 5.5 + cityStreetInset(w);
  const headingToCar = p.dest != null && dist(p.dest, boardKerb) <= 3.0 && dist(p.pos, target) > DRIVE_MIN_DISTANCE;
  const wantsCar = !p.tramTrip && (dist(p.pos, target) > OFFICIAL_CAR_MIN_DISTANCE || headingToCar);

  if (wantsCar) {
    if (dist(p.pos, boardKerb) > 2.5) {
      if (!p.dest || dist(p.dest, boardKerb) > 1.0) {
        clearDestination(p);
        setDestination(w, p, boardKerb);
      }
      if (!stepPerson(p, minutes, traffic) && dist(p.pos, boardKerb) > 2.5) return;
    }
    if (dist(p.pos, boardKerb) <= 2.5 || dist(p.pos, boardRoad) <= boardingReach) {
      p.pos = { ...boardRoad };
      p.inVehicle = true;
      clearDestination(p);
      setDestination(w, p, parkingSpot(w, target, parkedSpots(w, `p${p.id}`)));
      return;
    }
  }

  const curGoal = p.tramTrip ? p.tramTrip.finalDest : p.dest;
  if (!curGoal || dist(curGoal, target) > 1.5) {
    clearDestination(p);
    setDestination(w, p, target);
  }
  const stepped = stepPerson(p, minutes, traffic);
  if (p.tramTrip) {
    arriveAtTramPlatformIfClose(w, p);
    return;
  }
  if (stepped || dist(p.pos, target) <= 3.5) {
    finishEnter();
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
    goHome(w, p, home, minutes, traffic);
  }
}

function vipOwnerOffHoursRoutine(
  w: WorldState,
  p: Person,
  minutes: number,
  traffic: ReturnType<typeof trafficContext>,
  t: AmbientTime,
): void {
  const home = homeFor(w, p);
  if (!home) return;
  const clock = t.clock;
  const day = t.day;

  if (clock >= 22 * 60 + 30 || clock < 7 * 60 + 30) {
    delete p.leisureVisit;
    commuteWithVipCar(w, p, home, minutes, traffic, 'home');
    return;
  }

  if (p.leisureVisit?.day !== day) delete p.leisureVisit;
  if (!p.leisureVisit && clock >= 18 * 60) {
    const chance = t.weekend ? 58 : 42;
    const chosen = hash32(p.id * 2246822519 + day * 3266489917) % 100;
    if (chosen < chance) {
      const start = 18 * 60 + 30 + (hash32(p.id * 668265263 + day) % 60);
      const end = Math.min(22 * 60 + 20, start + 120 + (hash32(p.id + day * 374761393) % 75));
      if (clock >= start && clock < end) {
        const venue = nightVenue(w, p, day);
        if (venue) p.leisureVisit = { day, venueId: venue.id, startMinute: start, endMinute: end };
      }
    }
  }
  const visit = p.leisureVisit;
  const venue = visit ? w.buildings[visit.venueId] : undefined;
  if (visit && venue?.state === 'trading' && clock >= visit.startMinute && clock < visit.endMinute && isBusinessOpen(w, venue, t.now)) {
    commuteWithVipCar(w, p, venue, minutes, traffic, 'venue');
    return;
  }
  commuteWithVipCar(w, p, home, minutes, traffic, 'home');
}

/** Shopkeepers work weekdays from 8 to 6, then use the city's existing home
 * and leisure schedule. The workplace search is cached and rechecked on sale. */
function ownerRoutine(w: WorldState, p: Person, minutes: number, traffic: ReturnType<typeof trafficContext>, t: AmbientTime): void {
  const vipCar = w.vipFleet?.[`vip:${p.id}`];
  // Fast-path: stationary shopkeeper already inside their open trading shop needs no cache lookup or travel math.
  if (!vipCar && !p.dest && !p.tramTrip && p.buildingId != null) {
    const cur = w.buildings[p.buildingId];
    if (cur && cur.ownerPersonId === p.id && cur.state === 'trading' && isBusinessOpen(w, cur, w.minute)) {
      return;
    }
  }
  const work = ownerWorkplace(w, p, t.now);
  if (work?.state === 'trading') {
    if (!vipCar && p.buildingId === work.id && !p.dest && !p.tramTrip && isBusinessOpen(w, work, w.minute)) {
      return;
    }
    const home = homeFor(w, p);
    const travelSpeed = vipCar
      ? Math.max(1, DRIVE_SPEED * movementScale() * 0.75)
      : Math.max(0.5, WALK_SPEED * movementScale());
    const travelMinutes = home && home.id !== work.id
      ? dist(w.lots[home.lotId].center, w.lots[work.lotId].center) / travelSpeed + (vipCar ? 4 : 0)
      : 0;
    // 24-hour hotels keep a night desk clerk overnight while the magnate proprietor works 08:00 – 19:00.
    if (vipCar && businessHoursFor(work).kind === 'twentyFourHour') {
      const openClock = Math.max(0, 8 * 60 - 15 - Math.ceil(travelMinutes));
      if (!t.weekend && t.clock >= openClock && t.clock < 19 * 60) {
        commuteWithVipCar(w, p, work, minutes, traffic, 'work');
        return;
      }
    } else {
      const untilOpen = minutesUntilBusinessOpens(w, work, w.minute);
      if (untilOpen <= 15 + Math.ceil(travelMinutes)) {
        if (vipCar) commuteWithVipCar(w, p, work, minutes, traffic, 'work');
        else commuteToWork(w, p, work, minutes, traffic);
        return;
      }
    }
  }
  if (vipCar) {
    vipOwnerOffHoursRoutine(w, p, minutes, traffic, t);
    return;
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
  const target = buildingDoorRef(w, workplace);
  if (!p.dest || dist(p.dest, target) > 1) {
    clearDestination(p);
    setDestination(w, p, { x: target.x, y: target.y });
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
  if (!home) return false;
  const station = p.role === 'police' ? assignedPoliceStation(w, p) : undefined;
  const weekend = t.weekend;
  const offDuty = weekend || night || t.hour >= 18;
  if (station && policeOnDuty(w, p) && offDuty) return goToPoliceStation(w, p, station, minutes, traffic);
  // Daytime duty: the reserve waits inside the station (nobody piled up on the pavement);
  // the foot-beat share leaves below and patrols the precinct.
  if (station && !p.emergencyResponse && policeOnDuty(w, p) && !onFootBeat(w, p)) return goToPoliceStation(w, p, station, minutes, traffic);
  if (!offDuty) {
    if (p.buildingId === home.id) leaveHome(w, p, home);
    else if (station && p.buildingId === station.id) leaveHome(w, p, station);
    else if (p.buildingId != null && w.buildings[p.buildingId]?.ownerPersonId !== p.id) {
      const venue = w.buildings[p.buildingId];
      p.buildingId = null;
      p.pos = venue ? buildingDoor(w, venue) : buildingDoor(w, home);
    }
    return false;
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

function wanderTo(w: WorldState, rng: Rng, p: Person, radiusBlocks: number, night = false,
  incoming?: { x: number; y: number }): void {
  if (!Number.isFinite(p.pos?.x) || !Number.isFinite(p.pos?.y)) {
    const current = p.buildingId == null ? undefined : w.buildings[p.buildingId];
    const home = p.homeBuildingId == null ? undefined : w.buildings[p.homeBuildingId];
    const fallback = current ?? home ?? allBuildings(w)[0];
    p.pos = fallback ? buildingDoor(w, fallback) :
      { x: Math.floor(w.gridW / 2) * CELL, y: Math.floor(w.gridH / 2) * CELL };
  }
  let centerGx = Math.floor(p.pos.x / CELL);
  let centerGy = Math.floor(p.pos.y / CELL);
  if (p.role === 'citizen') {
    const home = p.homeBuildingId == null ? undefined : w.buildings[p.homeBuildingId];
    const homeBlock = home ? w.blocks[home.blockId] : undefined;
    if (homeBlock && Math.hypot(centerGx - homeBlock.gx, centerGy - homeBlock.gy) > 7) {
      centerGx += Math.sign(homeBlock.gx - centerGx) * 2;
      centerGy += Math.sign(homeBlock.gy - centerGy) * 2;
    }
  }
  centerGx = Math.max(0, Math.min(w.gridW - 1, centerGx));
  centerGy = Math.max(0, Math.min(w.gridH - 1, centerGy));
  const loX = Math.max(0, centerGx - radiusBlocks), hiX = Math.min(w.gridW - 1, centerGx + radiusBlocks);
  const loY = Math.max(0, centerGy - radiusBlocks), hiY = Math.min(w.gridH - 1, centerGy + radiusBlocks);
  const forwardLength = incoming ? Math.hypot(incoming.x, incoming.y) : 0;
  const candidates: { block: Block; pos: { x: number; y: number }; appeal: number }[] = [];
  const seen = new Set<number>();

  const destination = (block: Block) => {
    if (w.cityLayout) return blockPavement(block, rng.int(0, 100000));
    const along = rng.range(-BLOCK_SIZE / 2, BLOCK_SIZE / 2);
    const side = rng.range(-1, 1) < 0 ? 1 : -1;
    const out = (BLOCK_SIZE / 2 + 1.6) * side;
    return (p.id & 2) === 0
      ? { x: block.center.x + along, y: block.center.y + out }
      : { x: block.center.x + out, y: block.center.y + along };
  };
  const appeal = (block: Block) => {
    if (night) {
      let value = block.original ? block.original.landValue / 4 : 0;
      for (const lotId of block.lotIds) {
        const site = w.buildings[w.lots[lotId].buildingId];
        if (!site || site.state !== 'trading') continue;
        if (['poolHall', 'cafe', 'hotelSmall', 'hotelLarge', 'restaurant', 'speakeasy', 'casino'].includes(site.typeId)) value += 40;
        else if (site.cls === 'tenement') value += 4;
      }
      return value;
    }
    let openBusinesses = 0;
    for (const lotId of block.lotIds) {
      const site = w.buildings[w.lots[lotId].buildingId];
      if (site?.state === 'trading' && isBusinessOpen(w, site, w.minute)) openBusinesses++;
    }
    const landValue = block.original?.landValue ?? block.landValue;
    let value = openBusinesses * 18 + landValue * 0.4;
    if (w.cityLayout && (block.gx === 0 || block.gx === w.gridW - 1 || block.gy === 0 || block.gy === w.gridH - 1)) {
      value *= 0.55;
    }
    return value;
  };

  const sample = (preferForward: boolean) => {
    for (let attempt = 0; attempt < 12 && candidates.length < 2; attempt++) {
      const nx = rng.int(loX, hiX), ny = rng.int(loY, hiY);
      const block = cityBlockAt(w, nx, ny);
      if (!block || !hasFootway(block) || seen.has(block.id)) continue;
      seen.add(block.id);
      const pos = destination(block);
      const dx = pos.x - p.pos.x, dy = pos.y - p.pos.y;
      if (Math.hypot(dx, dy) < 25) continue;
      if (preferForward && forwardLength > 0 && dx * incoming!.x + dy * incoming!.y < 0) continue;
      candidates.push({ block, pos, appeal: appeal(block) });
    }
  };
  sample(true);
  if (!candidates.length) sample(false);
  if (!candidates.length) return;
  candidates.sort((a, b) => b.appeal - a.appeal || a.block.id - b.block.id);
  setDestination(w, p, candidates[0].pos);
}

import { activeBlocks, blockPavement, cityBlockAt, cityStreetInset, hasFootway } from '../cityLayout';
