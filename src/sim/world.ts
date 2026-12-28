import {
  BLOCK_SIZE,
  CELL,
  DAY_NAMES,
  DAY_START_HOUR,
  emptyVehicles,
  MINUTES_PER_DAY,
  STREET_WIDTH,
  VEHICLES,
  WEAPONS,
} from './constants';
export { emptyVehicles };
import { BUILDING_BY_ID } from './data/buildings';
import { blockRect, cityBlockAt, streetName, streetRouteNodes } from './cityLayout';
import { claimedTerritoryBlocks } from './territory';
import type {
  Block,
  Building,
  Gang,
  ID,
  Lot,
  Person,
  Skills,
  Team,
  Vec2,
  VehicleId,
  WeaponId,
  WorldState,
} from './types';
import { buildingList } from './entityLists';
import { rint } from './hash';
import { dayDuration, hourOfDay } from './calendar';

// ---------------------------------------------------------------- geometry

export function blockOrigin(gx: number, gy: number): Vec2 {
  return { x: gx * CELL + STREET_WIDTH / 2, y: gy * CELL + STREET_WIDTH / 2 };
}

export function blockCenter(gx: number, gy: number): Vec2 {
  const o = blockOrigin(gx, gy);
  return { x: o.x + BLOCK_SIZE / 2, y: o.y + BLOCK_SIZE / 2 };
}

/** Lots are a 3x3 grid inside the block; index 4 is the centre lot. */
export function lotCenter(gx: number, gy: number, index: number): Vec2 {
  const o = blockOrigin(gx, gy);
  const col = index % 3;
  const row = Math.floor(index / 3);
  const s = BLOCK_SIZE / 3;
  return { x: o.x + (col + 0.5) * s, y: o.y + (row + 0.5) * s };
}

export const LOT_SIZE = BLOCK_SIZE / 3;
export const CENTRE_LOT = 4;

/** Nearest street intersection node to a block corner. */
export function nodePos(i: number, j: number): Vec2 {
  return { x: i * CELL, y: j * CELL };
}

export function dist(a: Vec2, b: Vec2): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

export function dist2(a: Vec2, b: Vec2): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

/**
 * Route between two points along the street lattice. The grid has no
 * obstacles, so a Manhattan route through intersections is optimal; the
 * `zig` flag varies which axis is walked first so crowds don't overlap.
 */
/**
 * A street route from one point to another that keeps to the right of the
 * carriageway by `lateral` — a walker's pavement, a driver's lane. The lattice
 * runs down the centre lines; each leg is shifted sideways as a whole, so a
 * corner is a short jog from one side street onto the next.
 */
export function routeBetween(from: Vec2, to: Vec2, zig: boolean, lateral = 0, w?: WorldState): Vec2[] {
  const i0 = Math.round(from.x / CELL);
  const j0 = Math.round(from.y / CELL);
  const i1 = Math.round(to.x / CELL);
  const j1 = Math.round(to.y / CELL);

  const nodes: Vec2[] = w?.cityLayout ? streetRouteNodes(w, from, to, zig) : [nodePos(i0, j0)];
  if (!w?.cityLayout && zig) {
    const stepI = Math.sign(i1 - i0);
    for (let i = i0; i !== i1; i += stepI) nodes.push(nodePos(i + stepI, j0));
    const stepJ = Math.sign(j1 - j0);
    for (let j = j0; j !== j1; j += stepJ) nodes.push(nodePos(i1, j + stepJ));
  } else if (!w?.cityLayout) {
    const stepJ = Math.sign(j1 - j0);
    for (let j = j0; j !== j1; j += stepJ) nodes.push(nodePos(i0, j + stepJ));
    const stepI = Math.sign(i1 - i0);
    for (let i = i0; i !== i1; i += stepI) nodes.push(nodePos(i + stepI, j1));
  }

  const path: Vec2[] = [];
  for (let n = 0; n + 1 < nodes.length; n++) {
    const a = nodes[n];
    const b = nodes[n + 1];
    const dx = Math.sign(b.x - a.x);
    const dy = Math.sign(b.y - a.y);
    // To the right of the direction of travel.
    const ox = -dy * lateral;
    const oy = dx * lateral;
    path.push({ x: a.x + ox, y: a.y + oy }, { x: b.x + ox, y: b.y + oy });
  }
  if (!path.length) path.push(nodes[0]);
  path.push({ x: to.x, y: to.y });
  return path;
}

// ---------------------------------------------------------------- lookups

export function getBlock(w: WorldState, id: ID): Block | undefined {
  const b = w.blocks[id];
  return b?.layout?.mergedInto != null ? w.blocks[b.layout.mergedInto] : b;
}

export function blockAt(w: WorldState, gx: number, gy: number): Block | undefined {
  return cityBlockAt(w, gx, gy);
}

export function buildingPos(w: WorldState, b: Building): Vec2 {
  const lot = w.lots[b.lotId];
  return { x: lot.center.x, y: lot.center.y };
}

export type Facing = NonNullable<Lot['facing']>;

/**
 * Which street a building fronts, and so the side its door is drawn on. An
 * explicit lot facing wins. Otherwise a long parcel (a terrace down one column
 * of the original city's 3×3 cells) faces across its short side, so its length
 * runs along the street — sizing and orientation must agree, or a 34 m terrace
 * is laid across the block and out over the road. Square parcels face away
 * from the block centre.
 */
export function lotFacing(lot: Lot, blockCenter: Vec2 | undefined, id: number): Facing {
  if (lot.facing) return lot.facing;
  const ox = blockCenter ? lot.center.x - blockCenter.x : 0, oz = blockCenter ? lot.center.y - blockCenter.y : 0;
  const b = lot.bounds;
  if (b && b.h > b.w * 1.2) return ox < -0.01 ? 'west' : 'east';
  if (b && b.w > b.h * 1.2) return oz < -0.01 ? 'north' : 'south';
  if (Math.abs(ox) > Math.abs(oz)) return ox > 0 ? 'east' : 'west';
  if (Math.abs(oz) > 0.01) return oz > 0 ? 'south' : 'north';
  return (['south', 'east', 'north', 'west'] as const)[rint(id, 41, 4)];
}

const doorCache = new WeakMap<
  Building,
  { lotId: ID; blockId: ID; facing: Lot['facing']; lx: number; ly: number; pt: Vec2 }
>();

const multiDoorCache = new WeakMap<
  Building,
  { lotId: ID; blockId: ID; facing: Lot['facing']; lx: number; ly: number; pts: Vec2[] }
>();

/**
 * Street-facing stoop offsets (in block-width fractions, -0.5..+0.5) for the 5 unified
 * full-block procedural courtyard apartment styles. `front` is the +Z face, `side` is ±X,
 * `back` is -Z.
 */
const APARTMENT_DOOR_LAYOUTS: readonly {
  front: readonly number[];
  side: readonly number[];
  back: readonly number[];
}[] = [
  { front: [-0.30, 0.30], side: [-0.28, 0.28], back: [0] },           // style 0: stepped L + lower row wing courtyard
  { front: [-0.30, 0.30], side: [0], back: [0] },                     // style 1: deep U-courtyard tenement
  { front: [-0.28, 0.28], side: [-0.28, 0.28], back: [-0.28, 0.28] }, // style 2: full 4-wing donut courtyard
  { front: [-0.32, 0, 0.32], side: [0], back: [-0.32, 0.32] },        // style 3: H-plan grand courtyard apartment
  { front: [-0.26, 0.26], side: [-0.24, 0.24], back: [] },            // style 4: asymmetric terraced courtyard
];

/**
 * Returns the single leader building (the tenement, or first residential lot on a pure
 * residential block) when `block` is a unified full-block apartment complex.
 * Mixed blocks with shops/HQ fronts/civic buildings return null.
 */
export function apartmentBlockLeader(w: WorldState, block: Block | undefined): Building | null {
  if (!block || !block.lotIds.length) return null;
  if (block.layout?.rail || block.original?.content === 4) return null;
  const r = blockRect(block);
  if (r.w < 24 || r.h < 24) return null;
  let tenement: Building | null = null;
  let firstRes: Building | null = null;
  for (const lotId of block.lotIds) {
    const lot = w.lots[lotId];
    const b = lot && w.buildings[lot.buildingId];
    if (!b || b.cls === 'empty' || b.cls === 'illegal') continue;
    if (b.cls === 'tenement') {
      if (b.state === 'destroyed') return null;
      if (!tenement) tenement = b;
    } else if (b.cls === 'residential') {
      if (b.state !== 'destroyed' && !firstRes) firstRes = b;
    } else {
      // Any commercial, HQ front, municipal, industrial, or charity building keeps per-lot rendering.
      return null;
    }
  }
  return tenement ?? firstRes;
}

/**
 * Deterministic 0..4 courtyard style index for unified full-block apartment buildings,
 * keyed on `blockId` with a 2D Latin-square stride so no two adjacent blocks (including
 * diagonals) on the 40-wide city grid repeat the same courtyard massing side by side.
 */
export function apartmentBlockStyleIndex(
  b: Pick<Building, 'id' | 'cls' | 'blockId'>,
): 0 | 1 | 2 | 3 | 4 | null {
  if (b.cls !== 'tenement' && b.cls !== 'residential') return null;
  const key = b.blockId ?? b.id;
  const gx = key % 40;
  const gy = Math.floor(key / 40);
  return ((((gx * 2 + gy) % 5) + 5) % 5) as 0 | 1 | 2 | 3 | 4;
}

function blockSidewalkDoor(
  facing: Facing,
  r: { x: number; y: number; w: number; h: number },
  alongFrac: number,
): Vec2 {
  const cx = r.x + r.w * 0.5;
  const cy = r.y + r.h * 0.5;
  const span = facing === 'north' || facing === 'south' ? r.w : r.h;
  const offset = alongFrac * span;
  switch (facing) {
    case 'north': return { x: Math.max(r.x + 1.5, Math.min(r.x + r.w - 1.5, cx - offset)), y: r.y - 1.6 };
    case 'south': return { x: Math.max(r.x + 1.5, Math.min(r.x + r.w - 1.5, cx + offset)), y: r.y + r.h + 1.6 };
    case 'west':  return { x: r.x - 1.6, y: Math.max(r.y + 1.5, Math.min(r.y + r.h - 1.5, cy + offset)) };
    case 'east':  return { x: r.x + r.w + 1.6, y: Math.max(r.y + 1.5, Math.min(r.y + r.h - 1.5, cy - offset)) };
  }
}

const CARDINAL_ORDER: readonly Facing[] = ['south', 'east', 'north', 'west'];

function rotateFacing(facing: Facing, stepsCCW: number): Facing {
  const idx = CARDINAL_ORDER.indexOf(facing);
  return CARDINAL_ORDER[(idx + stepsCCW + 4) % 4];
}

/**
 * Facing of a full-block apartment model's +Z entrance front. Because every full block
 * fronts streets on all 4 sides, orienting the front stoops toward South or East keeps
 * grand entrances, windows, and open courtyards facing the isometric camera rather than
 * exposing blank rear brick walls.
 */
export function apartmentBlockFacing(_w: WorldState, block: Block, _leader: Building): Facing {
  return ((block.gx + block.gy) & 1) === 0 ? 'south' : 'east';
}

/** Cached read-only door point (zero allocation on hot simulation paths). */
export function buildingDoorRef(w: WorldState, b: Building): Readonly<Vec2> {
  // Hidden offices/businesses are reached through their legal street front.
  const entrance = b.frontId != null ? w.buildings[b.frontId] ?? b : b;
  const lot = w.lots[entrance.lotId];
  const cached = doorCache.get(entrance);
  if (
    cached &&
    cached.lotId === entrance.lotId &&
    cached.blockId === entrance.blockId &&
    cached.facing === lot.facing &&
    cached.lx === lot.center.x &&
    cached.ly === lot.center.y
  ) {
    return cached.pt;
  }
  const blk = w.blocks[entrance.blockId];
  const r = blockRect(blk);
  // The side the renderer draws the door on, so a man comes out of the door
  // rather than through the back wall.
  let x: number;
  let y: number;
  switch (lotFacing(lot, blk?.center, entrance.id)) {
    case 'north': x = lot.center.x; y = r.y - 1.6; break;
    case 'south': x = lot.center.x; y = r.y + r.h + 1.6; break;
    case 'west': x = r.x - 1.6; y = lot.center.y; break;
    case 'east': x = r.x + r.w + 1.6; y = lot.center.y; break;
  }
  const pt: Vec2 = { x, y };
  doorCache.set(entrance, {
    lotId: entrance.lotId,
    blockId: entrance.blockId,
    facing: lot.facing,
    lx: lot.center.x,
    ly: lot.center.y,
    pt,
  });
  return pt;
}

/** A point on the pavement just outside a building's primary door, where hoods actually stand. */
export function buildingDoor(w: WorldState, b: Building): Vec2 {
  const pt = buildingDoorRef(w, b);
  return { x: pt.x, y: pt.y };
}

/**
 * All street-facing entrance points for a building. Unified full-block courtyard
 * apartment complexes expose each perimeter stoop on the surrounding sidewalks;
 * all other buildings return their single primary door.
 */
export function buildingDoors(w: WorldState, b: Building): readonly Readonly<Vec2>[] {
  const entrance = b.frontId != null ? w.buildings[b.frontId] ?? b : b;
  const aptVariant = apartmentBlockStyleIndex(entrance);
  if (aptVariant == null) return [buildingDoorRef(w, b)];
  const lot = w.lots[entrance.lotId];
  if (!lot) return [buildingDoorRef(w, b)];
  const blk = w.blocks[entrance.blockId];
  if (!blk || blk.lotIds.length !== 1) return [buildingDoorRef(w, b)];
  const cached = multiDoorCache.get(entrance);
  if (
    cached &&
    cached.lotId === entrance.lotId &&
    cached.blockId === entrance.blockId &&
    cached.facing === lot.facing &&
    cached.lx === lot.center.x &&
    cached.ly === lot.center.y
  ) {
    return cached.pts;
  }
  const leader = apartmentBlockLeader(w, blk);
  if (!leader) return [buildingDoorRef(w, b)];
  const r = blockRect(blk);
  const primary = apartmentBlockFacing(w, blk, leader);
  const layout = APARTMENT_DOOR_LAYOUTS[aptVariant];
  const pts: Vec2[] = layout.front.map((u) => blockSidewalkDoor(primary, r, u));
  if (layout.side.length > 0) {
    const leftSide = rotateFacing(primary, 1);
    const rightSide = rotateFacing(primary, 3);
    for (const u of layout.side) {
      pts.push(blockSidewalkDoor(leftSide, r, u));
      pts.push(blockSidewalkDoor(rightSide, r, u));
    }
  }
  if (layout.back.length > 0) {
    const backSide = rotateFacing(primary, 2);
    for (const u of layout.back) pts.push(blockSidewalkDoor(backSide, r, u));
  }
  if (!pts.length) pts.push({ ...buildingDoorRef(w, b) });
  multiDoorCache.set(entrance, {
    lotId: entrance.lotId,
    blockId: entrance.blockId,
    facing: lot.facing,
    lx: lot.center.x,
    ly: lot.center.y,
    pts,
  });
  return pts;
}

/** Pick the street entrance of `b` closest to `from`. */
export function nearestBuildingDoor(w: WorldState, b: Building, from: Vec2): Vec2 {
  const doors = buildingDoors(w, b);
  let best = doors[0];
  let bestD2 = dist2(from, best);
  for (let i = 1; i < doors.length; i++) {
    const d2 = dist2(from, doors[i]);
    if (d2 < bestD2) {
      bestD2 = d2;
      best = doors[i];
    }
  }
  return { x: best.x, y: best.y };
}

/** Deterministically spread people leaving a multi-door building across all of its stoops. */
export function exitBuildingDoor(w: WorldState, b: Building, personId: number): Vec2 {
  const doors = buildingDoors(w, b);
  const picked = doors[Math.abs(personId) % doors.length];
  return { x: picked.x, y: picked.y };
}

/** True when `pos` stands within `radius` metres of any entrance of `b`. */
export function isAtBuildingDoor(w: WorldState, b: Building, pos: Vec2, radius: number): boolean {
  const r2 = radius * radius;
  const doors = buildingDoors(w, b);
  for (let i = 0; i < doors.length; i++) {
    if (dist2(pos, doors[i]) <= r2) return true;
  }
  return false;
}

/** A building's name with the street its door is on: 'Pool Hall on Clark Ave'. */
export function placeName(w: WorldState, b: Building): string {
  const lot = w.lots[b.lotId];
  const blk = w.blocks[b.blockId];
  const name = buildingName(w, b.id);
  if (!lot || !blk) return name;
  const col = lot.index % 3;
  const row = Math.floor(lot.index / 3);
  const ave = (i: number) => streetName(w, 'ns', i);
  const st = (j: number) => streetName(w, 'ew', j);
  if (lot.facing) {
    const x = blk.gx + (lot.facing === 'east' ? blk.layout?.spanX ?? 1 : 0);
    const y = blk.gy + (lot.facing === 'south' ? blk.layout?.spanY ?? 1 : 0);
    return `${name} on ${lot.facing === 'east' || lot.facing === 'west' ? ave(x) : st(y)}`;
  }
  // The street the door is on, and the nearest cross street, so two shops of a
  // kind on one street can still be told apart.
  const nearAve = col === 2 ? blk.gx + 1 : blk.gx;
  const nearSt = row === 2 ? blk.gy + 1 : blk.gy;
  if (row === 1 && col !== 1) return `${name} on ${ave(nearAve)} at ${st(nearSt)}`;
  return `${name} on ${st(nearSt)} at ${ave(nearAve)}`;
}

/** True when `b` is a back-room illegal operation hosted directly inside its front building's lot. */
export function isBackRoomBuilding(w: WorldState, b: Building): boolean {
  return b.cls === 'illegal' && b.frontId != null && w.lots[b.lotId]?.buildingId !== b.id;
}

export function buildingsOfBlock(w: WorldState, block: Block): Building[] {
  const out: Building[] = [];
  const seen = new Set<ID>();
  for (const lotId of block.lotIds) {
    const lot = w.lots[lotId];
    const b = w.buildings[lot.buildingId];
    if (b && !seen.has(b.id)) {
      seen.add(b.id);
      out.push(b);
      if (b.hidesId != null) {
        const hidden = w.buildings[b.hidesId];
        if (hidden && hidden.blockId === block.id && !seen.has(hidden.id)) {
          seen.add(hidden.id);
          out.push(hidden);
        }
      }
    }
  }
  return out;
}

export function allBuildings(w: WorldState): readonly Building[] {
  return buildingList(w);
}

export function gangOf(w: WorldState, id: ID | null): Gang | undefined {
  return id == null ? undefined : w.gangs[id];
}

export function personName(w: WorldState, id: ID | null): string {
  if (id == null) return 'nobody';
  return w.people[id]?.name ?? 'unknown';
}

export function buildingName(w: WorldState, id: ID | null): string {
  if (id == null) return 'nowhere';
  const b = w.buildings[id];
  if (!b) return 'unknown';
  if (b.cls === 'empty') return 'Empty land';
  return BUILDING_BY_ID[b.typeId]?.name ?? b.typeId;
}

export function typeOf(b: Building) {
  return BUILDING_BY_ID[b.typeId];
}

// ---------------------------------------------------------------- gang queries

export function teamsOf(w: WorldState, gang: Gang): Team[] {
  return gang.teamIds.map((id) => w.teams[id]).filter(Boolean);
}

/** Every living member of a gang: boss, lieutenants, team hoods, pool, building guards, specialists. */
export function gangMembers(w: WorldState, gang: Gang): Person[] {
  const out: Person[] = [];
  const seen = new Set<ID>();
  const push = (id: ID | null) => {
    if (id == null || seen.has(id)) return;
    const p = w.people[id];
    if (p && p.status !== 'dead') {
      seen.add(id);
      out.push(p);
    }
  };
  push(gang.bossId);
  for (const t of teamsOf(w, gang)) {
    push(t.lieutenantId);
    for (const m of t.memberIds) push(m);
  }
  for (const id of gang.poolIds) push(id);
  for (const id of gang.guardPoolIds ?? []) push(id);
  push(gang.accountantId);
  push(gang.lawyerId);
  // Hoods running businesses are still on the payroll.
  for (const b of allBuildings(w)) {
    if (b.ownerGangId === gang.id && b.managerId != null) push(b.managerId);
  }
  return out;
}

/** Hoods only (excludes boss/specialists) — the manpower figure. */
export function gangManpower(w: WorldState, gang: Gang): number {
  const seen = new Set<ID>();
  const count = (id: ID | null) => {
    if (id == null || seen.has(id)) return;
    const p = w.people[id];
    if (p && p.status !== 'dead') seen.add(id);
  };
  for (const t of teamsOf(w, gang)) {
    count(t.lieutenantId);
    for (const m of t.memberIds) count(m);
  }
  for (const id of gang.poolIds) count(id);
  for (const id of gang.guardPoolIds ?? []) count(id);
  // Managers running businesses are still on the payroll.
  for (const b of allBuildings(w)) {
    if (b.ownerGangId === gang.id && b.managerId != null) count(b.managerId);
  }
  return seen.size;
}

export function ownedBuildings(w: WorldState, gangId: ID): Building[] {
  return allBuildings(w).filter((b) => b.ownerGangId === gangId && b.state !== 'destroyed');
}

export function protectedBuildings(w: WorldState, gangId: ID): Building[] {
  return allBuildings(w).filter(
    (b) => b.protection?.gangId === gangId && b.state !== 'destroyed',
  );
}

/** Manual p.12: blocks containing at least one owned or protected business. */
export function territoryBlocks(w: WorldState, gangId: ID): Block[] {
  const claims = claimedTerritoryBlocks(w, gangId);
  return w.blocks.filter(block => claims.has(block.id));
}

export function territoryCount(w: WorldState, gangId: ID): number {
  return territoryBlocks(w, gangId).length;
}

/** Assets exclude cash; wealth is their sum (manual p.45). Property appraisals
 * retain the remake's location/damage formula. Equipment uses its half-price
 * resale value. Goods are potential receipts, recognized when sold. Inventory
 * is authoritative: fleet/actor records describe the same vehicles, not extras. */
export function gangHoldings(w: WorldState, gang: Gang) {
  let property = 0, weapons = 0, vehicles = 0;
  for (const b of ownedBuildings(w, gang.id)) {
    const t = BUILDING_BY_ID[b.typeId];
    if (!t) continue;
    const blk = w.blocks[b.blockId];
    // Violence depresses the price paid for a site (buildingValue), and the
    // appraisal with it: a site bought cheap on a violent block was booked at
    // full value, an instant gain toward a Wealth target.
    let v = t.cost * (0.6 + blk.landValue / 100) * (1 - Math.min(0.35, blk.crimeHeat / 260));
    if (b.state === 'damaged') v *= 0.45;
    property += v;
  }
  for (const wid of Object.keys(gang.weapons) as WeaponId[]) {
    weapons += (gang.weapons[wid] ?? 0) * WEAPONS[wid].cost * 0.5;
  }
  for (const id of Object.keys(VEHICLES) as VehicleId[]) vehicles += (gang.vehicles[id] ?? 0) * VEHICLES[id].cost * .5;
  for (const id of Object.values(gang.staffVehicles ?? {})) if (id) vehicles += VEHICLES[id].cost * .5;
  for (const t of teamsOf(w, gang)) {
    for (const wid of Object.keys(t.weapons) as WeaponId[]) {
      weapons += (t.weapons[wid] ?? 0) * WEAPONS[wid].cost * 0.5;
    }
    for (const id of Object.keys(VEHICLES) as VehicleId[]) vehicles += (t.vehicles[id] ?? 0) * VEHICLES[id].cost * .5;
  }
  property = Math.round(property); weapons = Math.round(weapons); vehicles = Math.round(vehicles);
  const assets = property + weapons + vehicles;
  return { cash: gang.cash, property, weapons, vehicles, assets, wealth: gang.cash + assets };
}

export function gangAssets(w: WorldState, gang: Gang): number {
  return gangHoldings(w, gang).assets;
}

export function gangWealth(w: WorldState, gang: Gang): number {
  return gangHoldings(w, gang).wealth;
}

export function gangLoyalty(w: WorldState, gang: Gang): number {
  const members = gangMembers(w, gang).filter((p) => p.role !== 'boss');
  if (!members.length) return 100;
  return Math.round(members.reduce((s, p) => s + p.loyalty, 0) / members.length);
}

export function powerRating(w: WorldState, gang: Gang): number {
  if (gang.eliminated) return 0;
  const wealth = gangWealth(w, gang);
  const terr = territoryCount(w, gang.id);
  const men = gangManpower(w, gang);
  return Math.round(wealth / 1000 + terr * 3 + men * 4);
}

// ---------------------------------------------------------------- skills

export function skillOf(p: Person | undefined, s: keyof Skills): number {
  return p ? p.skills[s] : 1;
}

/** Average of the listed skills, 0.5..5. */
export function skillAvg(p: Person, list: (keyof Skills)[]): number {
  if (!list.length) return 2.5;
  let t = 0;
  for (const s of list) t += p.skills[s];
  return t / list.length;
}

/** Convert a 0.5..5 star rating into a 0..1 success weight. */
export function starFactor(stars: number): number {
  return Math.max(0.05, Math.min(1, (stars - 0.25) / 4.75));
}

export function bestWeapon(team: Team): WeaponId | null {
  const order: WeaponId[] = ['twinPistols', 'tommy', 'rifle', 'shotgun', 'pistol'];
  for (const wid of order) if ((team.weapons[wid] ?? 0) > 0) return wid;
  return null;
}

// ---------------------------------------------------------------- time

export function dayIndex(minute: number, continuous = false): number {
  return Math.min(continuous ? 6 : 4, Math.floor(minute / dayDuration(continuous)));
}

export function clockLabel(minute: number, continuous = false): string {
  const d = dayIndex(minute, continuous);
  const within = minute - d * dayDuration(continuous);
  const hour = ((continuous ? 0 : DAY_START_HOUR) + Math.floor(within / 60)) % 24;
  const min = Math.floor(within % 60);
  const ampm = hour >= 12 ? 'pm' : 'am';
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${DAY_NAMES[d]} ${h12}:${min.toString().padStart(2, '0')}${ampm}`;
}

/** 0..1 through the working day, for the day/night lighting cycle. */
export function dayPhase(minute: number, continuous = false): number {
  if (continuous) return hourOfDay(minute, true) / 24;
  const within = minute % MINUTES_PER_DAY;
  return within / MINUTES_PER_DAY;
}

export function money(n: number): string {
  const neg = n < 0;
  const s = Math.abs(Math.round(n)).toLocaleString('en-US');
  return `${neg ? '-' : ''}$${s}`;
}
