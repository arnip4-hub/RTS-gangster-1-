import { FULL_DAY_MINUTES } from './calendar';
import { blockRect, cityBlockAt } from './cityLayout';
import { buildingList, peopleList } from './entityLists';
import { hash32 } from './hash';
import { clearDestination } from './movement';
import { onRoad, parkingSpot, pavementBeside, roadHeading } from './vehicleNavigation';
import type { Building, ID, Person, PersonRole, Vec2, VipMotorcar, WorldState } from './types';
import { allBuildings, buildingDoor, dist } from './world';

/** Strict citywide cap on persistent motorcars owned by elite civilian proprietors. */
export const MAX_ELITE_OWNER_CARS = 8;

const OFFICIAL_ROLES = new Set<PersonRole>(['mayor', 'policeChief', 'fbiHead', 'judge', 'da']);

/** Dignified 1930s dark luxury coachwork enamels for civic officials & bank presidents. */
const OFFICIAL_LUXURY_ENAMELS = [
  0x182232, // midnight navy
  0x2b161c, // claret maroon
  0x182820, // Brewster green
  0x1e1e22, // obsidian charcoal
  0x362a20, // walnut bronze
] as const;

/** Upscale 1930s touring & roadster coachwork colors for grand-hotel & department-store magnates. */
const MAGNATE_TOURING_ENAMELS = [
  0x4a1c24, // burgundy
  0xd8cfb8, // cream ivory
  0x1f3128, // racing green
  0x232d3f, // deep sapphire
] as const;

export function isVipOfficialRole(role: PersonRole): boolean {
  return OFFICIAL_ROLES.has(role);
}

export function eliteOwnerCap(w: WorldState): number {
  if (w.cityLayout?.original || w.blocks.length >= 160) return MAX_ELITE_OWNER_CARS;
  return Math.min(MAX_ELITE_OWNER_CARS, Math.max(2, Math.floor(w.blocks.length / 20)));
}

function eliteTypePriority(typeId: string): number {
  if (typeId === 'bankLarge' || typeId === 'bankSmall' || typeId === 'bank') return 0;
  if (typeId === 'hotelLarge') return 1;
  if (typeId === 'departmentStore') return 2;
  if (typeId === 'hotelSmall') return 3;
  return -1;
}

export function officialWorkBuilding(w: WorldState, p: Person): Building | undefined {
  const preferredTypes =
    p.role === 'mayor'
      ? ['cityHall']
      : p.role === 'policeChief'
        ? ['policeHQ', 'cityHall']
        : p.role === 'fbiHead'
          ? ['fbiHQ', 'courthouse', 'cityHall']
          : ['courthouse', 'cityHall'];
  const list = buildingList(w);
  for (const tid of preferredTypes) {
    const found = list.find((b) => b.typeId === tid && b.state !== 'destroyed');
    if (found) return found;
  }
  return undefined;
}

export interface EliteVipSelection {
  owner: Person;
  workplace: Building;
}

/** Deterministically selects up to `eliteOwnerCap(w)` wealthy bank/hotel/department-store proprietors. */
export function selectEliteVipOwners(w: WorldState): EliteVipSelection[] {
  const cap = eliteOwnerCap(w);
  if (cap <= 0) return [];
  const candidates: { owner: Person; workplace: Building; tier: number; landValue: number }[] = [];
  for (const b of buildingList(w)) {
    if (b.state !== 'trading' || b.ownerGangId != null || b.ownerPersonId == null) continue;
    const tier = eliteTypePriority(b.typeId);
    if (tier < 0) continue;
    const owner = w.people[b.ownerPersonId];
    if (!owner || owner.status !== 'active' || owner.role !== 'owner' || owner.gangId != null) continue;
    const block = w.blocks[b.blockId];
    const landValue = block?.original?.landValue ?? block?.landValue ?? 0;
    candidates.push({ owner, workplace: b, tier, landValue });
  }
  candidates.sort(
    (a, b) =>
      a.tier - b.tier ||
      b.landValue - a.landValue ||
      a.workplace.id - b.workplace.id,
  );
  const seenOwners = new Set<ID>();
  const out: EliteVipSelection[] = [];
  for (const entry of candidates) {
    if (seenOwners.has(entry.owner.id)) continue;
    seenOwners.add(entry.owner.id);
    out.push({ owner: entry.owner, workplace: entry.workplace });
    if (out.length >= cap) break;
  }
  return out;
}

const eliteOwnerSetCache = new WeakMap<WorldState, { count: number; ids: Set<ID> }>();
const populatedVipFleets = new WeakSet<Record<string, VipMotorcar>>();

export function isEliteVipOwner(w: WorldState, p: Person): boolean {
  if (p.role !== 'owner' || p.status !== 'active' || p.gangId != null) return false;
  if (w.vipFleet && populatedVipFleets.has(w.vipFleet)) return !!w.vipFleet[`vip:${p.id}`];
  const buildingCount = buildingList(w).length;
  let cached = eliteOwnerSetCache.get(w);
  if (!cached || cached.count !== buildingCount) {
    const ids = new Set<ID>(selectEliteVipOwners(w).map((e) => e.owner.id));
    cached = { count: buildingCount, ids };
    eliteOwnerSetCache.set(w, cached);
  }
  return cached.ids.has(p.id);
}

function coachworkFor(
  p: Person,
  workplace: Building,
): { kind: VipMotorcar['kind']; paintHex: number } {
  const isBankOrOfficial = isVipOfficialRole(p.role) || eliteTypePriority(workplace.typeId) === 0;
  if (isBankOrOfficial) {
    const paintHex = OFFICIAL_LUXURY_ENAMELS[hash32(p.id * 2654435761) % OFFICIAL_LUXURY_ENAMELS.length];
    const kind: VipMotorcar['kind'] =
      p.role === 'fbiHead'
        ? 'touringSedan'
        : p.role === 'mayor' || hash32(p.id * 1597334677) % 100 < 52
          ? 'armoredLimo'
          : 'touringSedan';
    return { kind, paintHex };
  }
  const roll = hash32(p.id * 1597334677) % 100;
  const kind: VipMotorcar['kind'] =
    roll < 30 ? 'speedster' : roll < 52 ? 'armoredLimo' : roll < 88 ? 'touringSedan' : 'coupe';
  const paintHex = MAGNATE_TOURING_ENAMELS[hash32(p.id * 2246822519) % MAGNATE_TOURING_ENAMELS.length];
  return { kind, paintHex };
}

/**
 * Finds a road-lane curb parking spot outside `building` that stays strictly clear
 * (`>= minSpacing`, falling back to `>= 5.2m` only on saturated tiny grids) of all
 * `taken` curb spots, spilling cleanly around all 4 street frontages of the block
 * when multiple officials share City Hall, Courthouse, or Police HQ.
 */
export function vipCurbParkingSpot(
  w: WorldState,
  building: Building,
  taken: Vec2[],
  minSpacing = 6.5,
): Vec2 {
  const door = buildingDoor(w, building);
  const block = w.blocks[building.blockId];
  const probes: Vec2[] = [door];

  const pushBlockPerimeterProbes = (blk: typeof block) => {
    if (!blk) return;
    const r = blockRect(blk);
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    const sides: { mid: Vec2; horizontal: boolean; span: number }[] = [
      { mid: { x: cx, y: r.y - 2 }, horizontal: true, span: r.w },
      { mid: { x: cx, y: r.y + r.h + 2 }, horizontal: true, span: r.w },
      { mid: { x: r.x - 2, y: cy }, horizontal: false, span: r.h },
      { mid: { x: r.x + r.w + 2, y: cy }, horizontal: false, span: r.h },
    ].sort((a, b) => dist(a.mid, door) - dist(b.mid, door));

    for (const side of sides) {
      const maxShift = Math.max(14, side.span * 0.5);
      for (const off of [0, 7, -7, 14, -14, 21, -21, 28, -28, 35, -35]) {
        if (Math.abs(off) > maxShift + 7) continue;
        probes.push(
          side.horizontal
            ? { x: side.mid.x + off, y: side.mid.y }
            : { x: side.mid.x, y: side.mid.y + off },
        );
      }
    }
  };

  pushBlockPerimeterProbes(block);
  if (block) {
    const neighborBlocks = [];
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nb = cityBlockAt(w, block.gx + dx, block.gy + dy);
        if (nb && nb.id !== block.id) neighborBlocks.push(nb);
      }
    }
    neighborBlocks.sort((a, b) => dist(a.center, door) - dist(b.center, door) || a.id - b.id);
    for (const nb of neighborBlocks.slice(0, 6)) pushBlockPerimeterProbes(nb);
  }

  for (const spacing of [minSpacing, 5.6, 5.1]) {
    for (const probe of probes) {
      const spot = parkingSpot(w, probe, []);
      if (!onRoad(w, spot)) continue;
      if (taken.every((t) => dist(t, spot) >= spacing)) {
        return { x: spot.x, y: spot.y };
      }
    }
  }
  return parkingSpot(w, door, taken);
}

function collectNonVipTakenSpots(w: WorldState): Vec2[] {
  const taken: Vec2[] = [];
  for (const v of Object.values(w.vehicleFleet ?? {})) {
    const drv = v.driverId == null ? undefined : w.people[v.driverId];
    taken.push(drv?.inVehicle && drv.dest ? drv.dest : v.pos);
  }
  for (const c of Object.values(w.policeFleet ?? {})) {
    taken.push(c.pos);
    if (dist(c.pos, c.stationSlotPos) > 0.5) taken.push(c.stationSlotPos);
  }
  for (const d of Object.values(w.goodsDeliveries ?? {})) {
    taken.push(d.path.at(-1) ?? d.pos);
  }
  return taken;
}

function activeOfficialCandidates(w: WorldState): { person: Person; workplace: Building }[] {
  const roleOrder: Record<string, number> = {
    mayor: 0,
    policeChief: 1,
    fbiHead: 2,
    judge: 3,
    da: 4,
  };
  const ids = new Set<ID>();
  for (const id of [w.mayorId, w.policeChiefId, w.fbiHeadId, ...w.judgeIds, ...w.daIds]) {
    if (id != null && w.people[id]) ids.add(id);
  }
  for (const p of peopleList(w)) {
    if (isVipOfficialRole(p.role) && p.status === 'active') ids.add(p.id);
  }
  const officials = [...ids]
    .map((id) => w.people[id])
    .filter((p): p is Person => !!p && p.status === 'active' && isVipOfficialRole(p.role))
    .sort((a, b) => (roleOrder[a.role] ?? 9) - (roleOrder[b.role] ?? 9) || a.id - b.id);

  const out: { person: Person; workplace: Building }[] = [];
  for (const person of officials) {
    const workplace = officialWorkBuilding(w, person);
    if (workplace) out.push({ person, workplace });
  }
  return out;
}

function resolveHomeBuilding(
  w: WorldState,
  p: Person,
  homeResolver?: (w: WorldState, p: Person) => Building | undefined,
): Building | undefined {
  if (homeResolver) {
    const resolved = homeResolver(w, p);
    if (resolved && resolved.state !== 'destroyed') return resolved;
  }
  if (p.homeBuildingId != null) {
    const saved = w.buildings[p.homeBuildingId];
    if (saved && saved.state !== 'destroyed') return saved;
  }
  const fallback = allBuildings(w)
    .filter((b) => (b.cls === 'tenement' || b.cls === 'residential') && b.state !== 'destroyed')
    .sort((a, b) => a.id - b.id)[0];
  if (fallback) p.homeBuildingId = fallback.id;
  return fallback;
}

function startsAtHome(w: WorldState, p: Person, work: Building, home: Building): boolean {
  if (p.buildingId === home.id) return true;
  if (p.buildingId === work.id) return false;
  const clock = ((w.minute % FULL_DAY_MINUTES) + FULL_DAY_MINUTES) % FULL_DAY_MINUTES;
  const lateNight = clock < 7 * 60 + 15 || clock >= 22 * 60 + 30;
  const dHome = dist(p.pos, w.lots[home.lotId].center);
  const dWork = dist(p.pos, w.lots[work.lotId].center);
  if (lateNight && dHome <= dWork) return true;
  return false;
}

function buildVipCar(
  w: WorldState,
  p: Person,
  work: Building,
  home: Building,
  taken: Vec2[],
): VipMotorcar {
  const workSlotPos = vipCurbParkingSpot(w, work, taken, 6.5);
  taken.push(workSlotPos);
  const homeSlotPos =
    home.id === work.id
      ? { ...workSlotPos }
      : vipCurbParkingSpot(w, home, taken, 6.5);
  if (home.id !== work.id) taken.push(homeSlotPos);

  const workSlotFacing = roadHeading(w, workSlotPos);
  const homeSlotFacing = roadHeading(w, homeSlotPos);
  const { kind, paintHex } = coachworkFor(p, work);
  const atHome = startsAtHome(w, p, work, home);

  return {
    key: `vip:${p.id}`,
    ownerId: p.id,
    kind,
    paintHex,
    workBuildingId: work.id,
    homeBuildingId: home.id,
    workSlotPos: { ...workSlotPos },
    workSlotFacing,
    homeSlotPos: { ...homeSlotPos },
    homeSlotFacing,
    pos: atHome ? { ...homeSlotPos } : { ...workSlotPos },
    facing: atHome ? homeSlotFacing : workSlotFacing,
    state: atHome ? 'parkedHome' : 'parkedWork',
    targetBuildingId: null,
    targetSlotPos: null,
  };
}

function vipFleetNeedsRebuild(w: WorldState, fleet: Record<string, VipMotorcar>): boolean {
  const entries = Object.values(fleet);
  if (!entries.length) return true;
  for (const id of [w.mayorId, w.policeChiefId, w.fbiHeadId, ...w.judgeIds, ...w.daIds]) {
    if (id != null && w.people[id]?.status === 'active' && !fleet[`vip:${id}`]) return true;
  }
  for (const car of entries) {
    const owner = w.people[car.ownerId];
    if (!owner || owner.status !== 'active') return true;
    const work = w.buildings[car.workBuildingId];
    const home = w.buildings[car.homeBuildingId];
    if (!work || work.state === 'destroyed' || !home || home.state === 'destroyed') return true;
    if (
      owner.role === 'owner' &&
      (work.state !== 'trading' || work.ownerGangId != null || work.ownerPersonId !== owner.id)
    ) {
      return true;
    }
    if (!isVipOfficialRole(owner.role) && owner.role !== 'owner') return true;
    if (owner.homeBuildingId != null && owner.homeBuildingId !== car.homeBuildingId) return true;
  }
  return false;
}

/**
 * Lazily initializes `w.vipFleet` without consuming a single draw from `w.rng`.
 */
export function ensureVipFleet(
  w: WorldState,
  homeResolver?: (w: WorldState, p: Person) => Building | undefined,
): Record<string, VipMotorcar> {
  if (w.vipFleet) return syncVipFleet(w, homeResolver);
  w.vipFleet = {};
  return syncVipFleet(w, homeResolver, true);
}

/**
 * Reconciles `w.vipFleet` against official succession, owner deaths/imprisonment,
 * gang takeovers, or destroyed residences/workplaces without touching `w.rng`.
 */
export function syncVipFleet(
  w: WorldState,
  homeResolver?: (w: WorldState, p: Person) => Building | undefined,
  force = false,
): Record<string, VipMotorcar> {
  const fleet = (w.vipFleet ??= {});
  if (!force && !vipFleetNeedsRebuild(w, fleet)) return fleet;
  const desired = new Map<ID, { person: Person; workplace: Building }>();
  for (const entry of activeOfficialCandidates(w)) {
    desired.set(entry.person.id, entry);
  }
  for (const entry of selectEliteVipOwners(w)) {
    if (!desired.has(entry.owner.id)) {
      desired.set(entry.owner.id, { person: entry.owner, workplace: entry.workplace });
    }
  }

  // 1. Retire cars belonging to dead, jailed, replaced, or bought-out owners.
  for (const [key, car] of Object.entries(fleet)) {
    const owner = w.people[car.ownerId];
    const targetEntry = desired.get(car.ownerId);
    const valid =
      !!owner &&
      owner.status === 'active' &&
      !!targetEntry &&
      w.buildings[car.workBuildingId]?.state !== 'destroyed';
    if (!valid) {
      if (owner && owner.inVehicle && !owner.vehicleKey && !owner.emergencyResponse?.squadCarKey && !owner.policeTask?.squadCarKey) {
        owner.inVehicle = false;
        if (onRoad(w, owner.pos)) owner.pos = pavementBeside(w, owner.pos);
        if (!owner.streetOrder && owner.orderId == null) clearDestination(owner);
      }
      delete fleet[key];
    }
  }

  // 2. Collect all currently occupied curb spots (including retained VIP slots).
  const taken = collectNonVipTakenSpots(w);
  for (const car of Object.values(fleet)) {
    taken.push(car.workSlotPos);
    taken.push(car.homeSlotPos);
    taken.push(car.pos);
    if (car.targetSlotPos) taken.push(car.targetSlotPos);
  }

  // 3. Refresh home/work slots if a retained VIP's building changed, and provision any missing VIPs.
  for (const [personId, { person, workplace }] of desired) {
    const key = `vip:${personId}`;
    const home = resolveHomeBuilding(w, person, homeResolver);
    if (!home) continue;
    const existing = fleet[key];
    if (existing) {
      if (existing.workBuildingId !== workplace.id) {
        existing.workBuildingId = workplace.id;
        existing.workSlotPos = vipCurbParkingSpot(w, workplace, taken, 6.5);
        existing.workSlotFacing = roadHeading(w, existing.workSlotPos);
        taken.push(existing.workSlotPos);
        if (existing.state === 'parkedWork') {
          existing.pos = { ...existing.workSlotPos };
          existing.facing = existing.workSlotFacing;
        }
      }
      if (existing.homeBuildingId !== home.id) {
        existing.homeBuildingId = home.id;
        existing.homeSlotPos = vipCurbParkingSpot(w, home, taken, 6.5);
        existing.homeSlotFacing = roadHeading(w, existing.homeSlotPos);
        taken.push(existing.homeSlotPos);
        if (existing.state === 'parkedHome') {
          existing.pos = { ...existing.homeSlotPos };
          existing.facing = existing.homeSlotFacing;
        }
      }
      continue;
    }
    fleet[key] = buildVipCar(w, person, workplace, home, taken);
  }

  populatedVipFleets.add(fleet);
  return fleet;
}
