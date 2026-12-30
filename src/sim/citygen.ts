import { rollOriginalProfile, startingHostility, stanceOfHostility } from './aiStance';
import { ensureGangDoctrines } from './ai/doctrines';
import { assignNeighborhoodHomes, homeFor } from './systems/ambient';
import { BLOCK_SIZE, CITIZENS_PER_BLOCK, emptyVehicles, MAYOR_INITIAL_TERM_WEEKS, SNITCH_COUNT } from './constants';
import { BUILDING_BY_ID, BUILDING_TYPES } from './data/buildings';
import {
  FEMALE_FIRST,
  GANG_SURNAMES,
  MALE_FIRST,
  NEWSPAPER_NAMES,
  NICKNAMES,
  SURNAMES,
} from './data/names';
import { Rng } from './rng';
import { BLOCK_MODULE_BY_ID, MODULE_BUILDING_TYPES, moduleFacing, moduleRect, moduleSetback } from './blockModules';
import { pavementSpawn } from './streetPlacement';
import { activeBlocks, blockPavement, blockRect, churchCountForSize, hasFootway, layOutCity, lotRect } from './cityLayout';
import { ORIGINAL_ECONOMICS } from './data/originalEconomics';
import { ourTypeForOriginalKind } from './data/originalKinds';
import { createOriginalBusinessSeeding, type CellUse, type OriginalBlockFill, type OriginalBusiness } from './originalBusinesses';
import { originalStartingSites, placeOriginalHeadquarters } from './originalBootstrap';
import { compactSpecialistWage, originalStartingWage } from './originalWages';
import { DOUBLE_LOT_COMMERCIAL_TYPES, isPureApartmentBlock, protectionFee } from './premises';
import { recruitQuota, replenishRecruitPool } from './recruitPool';
import { C as OC, generateOriginalCitySafe, isParkContent, isRiverContent, type OriginalCityPlan } from './originalCityGen';
import { hash32 } from './hash';
import { originalTramLines } from './trams';
import { bossFace, heritageOfSurname, sitterFromSeed } from './heritage';
import { bossName, generatedCityDimensions, isOriginalCity, potentialTerritoryCapacity, validateTerritoryTarget } from './newGameValidation';

/** Constants.xtx line 13 (400 police) for the original 40 × 32 city. Line 1
 * gives 2,000 civilians, but our blocks are larger relative to a person than
 * the original's, so 2,000 left the pavements about a third as busy as the
 * original's at its figure size; we chose 6,000 (29 September) to match
 * the original's street density rather than its head count. */
const ORIGINAL_CIVILIANS = 6000, ORIGINAL_POLICE = 400;
import {
  LAKEHAVEN,
  PORT_CALUMET,
  SKILLS,
  type Block,
  type Building,
  type BuildingType,
  type DistrictKind,
  type GameOptions,
  type Gang,
  type GangColorName,
  type ID,
  type Lot,
  type Person,
  type PersonRole,
  type Skills,
  type Team,
  type Vec2,
  type WorldState,
} from './types';
import { CENTRE_LOT, blockCenter, gangMembers, lotFacing } from './world';
import { forgetEntityLists } from './entityLists';
import { ensurePoliceFleet } from './policeFleet';
import { ensureVipFleet } from './vipFleet';

export function newId(w: WorldState): ID {
  return w.nextId++;
}

function makeSkills(rng: Rng, quality = 1): Skills {
  const s = {} as Skills;
  for (const k of SKILLS) {
    const raw = rng.bell(0.5, 5.2) * quality;
    s[k] = Math.max(0.5, Math.min(5, Math.round(raw * 2) / 2));
  }
  return s;
}

// Rebuilt lazily for a loaded world, rather than adding derived state to saves.
// Household renames maintain this index too, so saving does not change which
// names are available to the next recruit.
const namesInUse = new WeakMap<WorldState, Set<string>>();
function cityNames(w: WorldState): Set<string> {
  let names = namesInUse.get(w);
  if (!names) {
    names = new Set(Object.values(w.people).map(p => p.name));
    namesInUse.set(w, names);
  }
  return names;
}

/** Resolve collisions without further RNG draws, preserving simulation rolls. */
function unusedName(w: WorldState, firsts: readonly string[], first: string,
  surnames: readonly string[], surname: string): string {
  const taken = cityNames(w), f = Math.max(0, firsts.indexOf(first)), s = surnames.indexOf(surname);
  if (!taken.has(`${first} ${surname}`)) return `${first} ${surname}`;
  for (let step = 0; step < firsts.length * surnames.length; step++) {
    const name = `${firsts[(f + Math.floor(step / surnames.length)) % firsts.length]} ${surnames[(s + step) % surnames.length]}`;
    if (!taken.has(name)) return name;
  }
  // A long-running campaign can exhaust a particular household's first names.
  // Middle names keep relatives distinguishable without changing their surname.
  for (let middle = 1; ; middle++) {
    let n = middle, initials = '';
    while (n > 0) { n--; initials = String.fromCharCode(65 + n % 26) + initials; n = Math.floor(n / 26); }
    const name = `${first} ${initials}. ${surname}`;
    if (!taken.has(name)) return name;
  }
}

function makeName(w: WorldState, rng: Rng, female: boolean): string {
  const firsts = female ? FEMALE_FIRST : MALE_FIRST;
  return unusedName(w, firsts, rng.pick(firsts), SURNAMES, rng.pick(SURNAMES));
}

/** Household ties share a surname, while each relative remains identifiable. */
export function giveFamilySurname(w: WorldState, relative: Person, head: Person): void {
  const surname = head.name.split(' ').at(-1)!;
  const first = relative.name.split(' ')[0];
  if (relative.name === `${first} ${surname}`) return;
  const oldName = relative.name;
  relative.name = unusedName(w, relative.female ? FEMALE_FIRST : MALE_FIRST, first, [surname], surname);
  const names = cityNames(w);
  names.add(relative.name);
  if (!Object.values(w.people).some(p => p.id !== relative.id && p.name === oldName)) names.delete(oldName);
}

export function createPerson(
  w: WorldState,
  rng: Rng,
  role: PersonRole,
  pos: Vec2,
  opts: Partial<Person> & { quality?: number } = {},
): Person {
  const female = opts.female ?? rng.chance(role === 'hood' ? 0.22 : 0.4);
  const p: Person = {
    id: newId(w),
    name: opts.name ?? makeName(w, rng, female),
    female,
    portrait: opts.portrait ?? rng.int(0, 23),
    role,
    skills: opts.skills ?? makeSkills(rng, opts.quality ?? 1),
    gangId: opts.gangId ?? null,
    teamId: null,
    buildingId: opts.buildingId ?? null,
    pay: opts.pay ?? 0,
    payDemand: opts.payDemand ?? 0,
    loyalty: 70,
    opinion: {},
    status: 'active',
    wanted: 0,
    pos: { x: pos.x, y: pos.y },
    dest: null,
    path: [],
    inVehicle: false,
    orderId: null,
    jailWeeks: 0,
    bribedBy: null,
    employedBy: null,
    weeklyRetainer: 0,
    snitchKnows: [],
    hp: 100,
    diedWeek: 0,
    interrogationValue: 0,
    capturedBy: null,
    streetOrder: null,
  };
  w.people[p.id] = p;
  cityNames(w).add(p.name);
  return p;
}

/** Crew pay follows overall quality; specialists are hired for Intelligence. */
export function hoodPayDemand(p: Person, role: PersonRole): number {
  if (role === 'accountant' || role === 'lawyer') return compactSpecialistWage(p);
  let total = 0;
  for (const k of SKILLS) total += p.skills[k];
  const avg = total / SKILLS.length;
  let base = 30 + avg * 26;
  if (role === 'lieutenant') base += 50;
  return Math.round(base / 5) * 5;
}

function districtFor(gx: number, gy: number, w: number, h: number, industrialEdge: number): DistrictKind {
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const dx = (gx - cx) / (w / 2);
  const dy = (gy - cy) / (h / 2);
  const r = Math.hypot(dx, dy);

  // Industrial occupies one full edge strip.
  const onIndustrialEdge =
    (industrialEdge === 0 && gy <= 1) ||
    (industrialEdge === 1 && gx >= w - 2) ||
    (industrialEdge === 2 && gy >= h - 2) ||
    (industrialEdge === 3 && gx <= 1);
  if (onIndustrialEdge) return 'industrial';

  if (r < 0.28) return 'downtown';
  if (r < 0.42) return 'civic';
  if (r < 0.72) return 'commercial';
  return 'residential';
}

function pickBuildingType(rng: Rng, district: DistrictKind, varied = false): BuildingType {
  const entries = BUILDING_TYPES.filter((t) => t.id !== 'church' && t.id !== 'departmentStore' && (t.weight[district] ?? 0) > 0 &&
    (!varied || !['church', 'hospital', 'cityHall', 'courthouse', 'policeHQ', 'docks', 'railroad'].includes(t.id))).map((t) => ({
    item: t,
    weight: t.weight[district] ?? 0,
  }));
  if (!entries.length) return BUILDING_BY_ID.tenementPoor;
  return rng.weighted(entries);
}

function makeBuilding(
  w: WorldState,
  lot: Lot,
  block: Block,
  typeId: string,
  gangIds: ID[],
): Building {
  const t = BUILDING_BY_ID[typeId];
  const b: Building = {
    id: newId(w),
    lotId: lot.id,
    blockId: block.id,
    typeId,
    cls: t.cls,
    ownerGangId: null,
    managerId: null,
    ownerPersonId: null,
    state: t.cls === 'empty' ? 'empty' : 'trading',
    protection: null,
    frontId: null,
    hidesId: null,
    stock: { liquor: 0, stolen: 0, counterfeit: 0 },
    lastProfit: 0,
    repairCost: 0,
    cover: 0,
    fbiSuspicion: 0,
    discovered: false,
    knowledge: Object.fromEntries(gangIds.map((g) => [g, 0])) as Record<ID, number>,
    guardIds: [],
    isHQ: false,
  };
  w.buildings[b.id] = b;
  lot.buildingId = b.id;
  return b;
}

/** An empty-land placeholder occupying a lot. */
const EMPTY_TYPE: BuildingType = {
  id: 'emptyLand',
  name: 'Empty Land',
  cls: 'empty',
  cost: 1400,
  profit: 0,
  weight: {},
  storeys: 0,
};

const ORIGINAL_CIVIC_TYPES: Record<number, string> = {
  [OC.CITY_HALL]: 'cityHall', [OC.HOSPITAL]: 'hospital', [OC.POLICE_HQ]: 'policeHQ', [OC.EMPLOYMENT]: 'labourExchange',
  [OC.FIRE_DEPT]: 'firehouse', [OC.US_POST]: 'usPost', [OC.MUSEUM]: 'museum', [OC.COURTHOUSE]: 'courthouse',
  [OC.BATHS]: 'publicBaths', [OC.FBI_HQ]: 'fbiHQ', [OC.ORPHANAGE]: 'orphanage', [OC.SCHOOL]: 'school',
  [OC.CHURCH_H]: 'church', [OC.CHURCH_V_LOWER]: 'church', [OC.CHURCH_V_UPPER]: 'church', [OC.POWER_PLANT]: 'powerPlant',
  [OC.WATER_PLANT]: 'waterPlant', [OC.STATION]: 'railroad', [OC.RADIO]: 'radioStation', [OC.NEWSPAPER]: 'newspaper',
  [OC.DOCKS]: 'docks',
};
const ORIGINAL_PARK_NAMES = ['Temperance Park', 'Oak Square', 'Lincoln Park', 'Riverside Gardens'];

function originalKindByName(name: string): number {
  const rec = ORIGINAL_ECONOMICS.find(r => r.name === name);
  if (!rec) throw new Error(`Missing original economics record: ${name}`);
  return rec.index;
}

const WAREHOUSE_ORIGINAL_KIND = originalKindByName('Warehouse'); // 152
const RIVER_HEAVY_WORKS_KINDS = [
  'Freight Forwarding', 'Chandler', 'Wheelwrights',
  'Ice House', 'Cannery', 'Food Processors', 'Abattoir',
  'Steel Mill', 'Fabricators', 'Engineers', 'Sheet Workers',
  'Paper Mill', 'Lumber Yard', 'Packaging Plant', 'Factory',
].map(originalKindByName);
const RIVER_FREIGHT_SHED_3_KINDS = [
  'Cab Company', 'Removals Company', 'Auto Dealers',
].map(originalKindByName);
const RIVER_WATERFRONT_SHOP_1_KINDS = [
  'Gas Station/Mechanic', 'Lumber Merchant', 'Hardware Store', 'Blacksmiths',
  'Trade Union', 'Printers', 'Ice Store', 'Plumbers', 'Fishmongers',
].map(originalKindByName);
const PROTECTED_RECRUIT_KINDS = new Set([
  'Accountants', 'Gym', 'Bank (Large)', 'Lawyers', 'Pool hall', 'Docks',
].map(originalKindByName));
const PROTECTED_LANDMARK_CONTENTS = new Set<number>([
  OC.RAIL, OC.DEPARTMENT_STORE, OC.BANK_LARGE, OC.HOTEL_LARGE,
]);

function rezoneOriginalRiverfront(
  w: WorldState,
  plan: OriginalCityPlan,
  fills: Map<number, OriginalBlockFill>,
): void {
  if (!plan.river) return;
  const W = plan.w, H = plan.h;
  const at = (x: number, y: number) => y * W + x;
  const det = (gx: number, gy: number, salt: number) =>
    hash32((Math.imul(w.options.seed ^ 0x52495652, 2654435761) ^ Math.imul(gy * 64 + gx + 1, 2246822519) ^ Math.imul(salt + 1, 3266489917)) >>> 0);

  const isWater = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < W && y < H && w.blocks[at(x, y)]?.layout?.use === 'water';
  const isBridgeOrUtility = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return false;
    const c = w.blocks[at(x, y)]?.original?.content;
    return c === OC.BRIDGE || c === OC.RAIL_BRIDGE || c === OC.DOCKS || c === OC.POWER_PLANT || c === OC.WATER_PLANT;
  };

  // Preserve plenty of commercial HQ candidates (content 15..18) in each quadrant.
  const quadrantOf = (gx: number, gy: number) => (gx >= 20 ? 1 : 0) + (gy >= 16 ? 2 : 0);
  const isHqCandidate = (b: Block) => {
    const c = b.original?.content ?? 99;
    return b.layout?.use === 'urban' && b.layout.mergedInto == null && c >= 15 && c <= 18;
  };
  const hqReserve = [0, 0, 0, 0];
  for (const b of w.blocks) if (isHqCandidate(b)) hqReserve[quadrantOf(b.gx, b.gy)]++;

  for (const block of w.blocks) {
    const l = block.layout!;
    const gx = block.gx, gy = block.gy;
    if (w.options.metropolisLayout === 'harbor' && gx >= 26) continue;
    const orig = block.original!;
    if (l.mergedInto != null || l.use !== 'urban' || l.rail) continue;
    if (PROTECTED_LANDMARK_CONTENTS.has(orig.content)) continue;
    const existing = fills.get(at(gx, gy));
    if (existing?.businesses.some(biz => PROTECTED_RECRUIT_KINDS.has(biz.kind))) continue;

    const waterN = isWater(gx, gy - 1);
    const waterS = isWater(gx, gy + 1);
    const waterW = isWater(gx - 1, gy);
    const waterE = isWater(gx + 1, gy);
    const ortho = waterN || waterS || waterW || waterE;
    const diag = !ortho && (isWater(gx - 1, gy - 1) || isWater(gx + 1, gy - 1) || isWater(gx - 1, gy + 1) || isWater(gx + 1, gy + 1));

    let secondRow = false;
    if (!ortho && !diag) {
      let nearWater2 = false;
      for (let dy = -2; dy <= 2 && !nearWater2; dy++) {
        for (let dx = -2; dx <= 2 && !nearWater2; dx++) {
          if (Math.abs(dx) + Math.abs(dy) <= 2 && isWater(gx + dx, gy + dy)) nearWater2 = true;
        }
      }
      if (nearWater2) {
        const bendNear = Boolean(plan.river[gx]?.turned || plan.river[gx - 1]?.turned || plan.river[gx + 1]?.turned);
        let hubNear = bendNear;
        for (let dy = -2; dy <= 2 && !hubNear; dy++) {
          for (let dx = -2; dx <= 2 && !hubNear; dx++) {
            if (isBridgeOrUtility(gx + dx, gy + dy)) hubNear = true;
          }
        }
        secondRow = hubNear && det(gx, gy, 1) % 100 < 40;
      }
    }

    if (!ortho && !diag && !secondRow) continue;
    if (diag && det(gx, gy, 2) % 100 >= 76) continue;
    if (ortho && orig.content < 11 && det(gx, gy, 2) % 100 >= 95) continue;

    // Pre-existing industrial single-business block on the river: keep industrial and mix in bonded warehouses.
    if (orig.content >= 11 && orig.content <= 14) {
      block.district = 'industrial';
      if (existing && existing.businesses.length === 1 && det(gx, gy, 3) % 100 < 42) {
        const cells: CellUse[] = Array.from({ length: 9 }, () => ({ use: 'business', business: 0 }));
        fills.set(at(gx, gy), {
          cells,
          businesses: [{ kind: WAREHOUSE_ORIGINAL_KIND, cells: [0, 1, 2, 3, 4, 5, 6, 7, 8], master: 1 }],
        });
      }
      continue;
    }

    const q = quadrantOf(gx, gy);
    const wasHqCand = isHqCandidate(block);
    if (wasHqCand && hqReserve[q] <= 12) continue;
    if (wasHqCand) hqReserve[q]--;

    const wholeBlock = det(gx, gy, 4) % 100 < 46;
    block.district = 'industrial';
    block.squalor = 35 + (det(gx, gy, 9) % 31);
    const rawLv = 64 + (det(gx, gy, 10) % 25);
    orig.landValue = rawLv;
    block.landValue = Math.round((rawLv * 100) / 255);

    if (wholeBlock) {
      orig.content = 11 + (det(gx, gy, 5) % 4);
      const isWarehouse = det(gx, gy, 6) % 100 < 56;
      const kind = isWarehouse
        ? WAREHOUSE_ORIGINAL_KIND
        : RIVER_HEAVY_WORKS_KINDS[det(gx, gy, 7) % RIVER_HEAVY_WORKS_KINDS.length];
      const cells: CellUse[] = Array.from({ length: 9 }, () => ({ use: 'business', business: 0 }));
      fills.set(at(gx, gy), {
        cells,
        businesses: [{ kind, cells: [0, 1, 2, 3, 4, 5, 6, 7, 8], master: 1 }],
      });
    } else {
      // Multi-shed working-waterfront freight yard (content 15, CENTRE_LOT index 4 preserved as 'emptyLand'!).
      orig.content = 15;
      const cells: (CellUse | null)[] = Array.from({ length: 9 }, () => null);
      const businesses: OriginalBusiness[] = [];
      const addBiz = (kind: number, span: number[], master: number) => {
        const idx = businesses.length;
        businesses.push({ kind, cells: span, master });
        for (const ci of span) cells[ci] = { use: 'business', business: idx };
      };

      // Orient primary 3-cell freight shed toward the river edge (or deterministic street front).
      const facingDir = waterN ? 0 : waterS ? 1 : waterW ? 2 : waterE ? 3 : det(gx, gy, 11) % 4;
      const primaryShedKind = RIVER_FREIGHT_SHED_3_KINDS[det(gx, gy, 12) % RIVER_FREIGHT_SHED_3_KINDS.length];
      const dualShed = det(gx, gy, 13) % 100 < 42;
      const pickShop = (salt: number) =>
        RIVER_WATERFRONT_SHOP_1_KINDS[det(gx, gy, salt) % RIVER_WATERFRONT_SHOP_1_KINDS.length];

      if (facingDir === 0 || facingDir === 1) {
        const frontRow = facingDir === 0 ? [0, 1, 2] : [6, 7, 8];
        const frontMaster = facingDir === 0 ? 1 : 7;
        const backRow = facingDir === 0 ? [6, 7, 8] : [0, 1, 2];
        const backMaster = facingDir === 0 ? 7 : 1;
        addBiz(primaryShedKind, frontRow, frontMaster);
        if (dualShed) {
          addBiz(RIVER_FREIGHT_SHED_3_KINDS[det(gx, gy, 14) % RIVER_FREIGHT_SHED_3_KINDS.length], backRow, backMaster);
          const officeCell = det(gx, gy, 15) % 2 === 0 ? 3 : 5;
          const yardCell = officeCell === 3 ? 5 : 3;
          addBiz(pickShop(16), [officeCell], officeCell);
          cells[yardCell] = { use: 'lot' };
        } else {
          addBiz(pickShop(17), [backRow[0]], backRow[0]);
          addBiz(pickShop(18), [backRow[2]], backRow[2]);
          const thirdCell = det(gx, gy, 19) % 2 === 0 ? 3 : 5;
          const openA = thirdCell === 3 ? 5 : 3;
          addBiz(pickShop(20), [thirdCell], thirdCell);
          cells[backRow[1]] = { use: 'lot' };
          cells[openA] = { use: 'lot' };
        }
      } else {
        const frontCol = facingDir === 2 ? [0, 3, 6] : [2, 5, 8];
        const frontMaster = facingDir === 2 ? 3 : 5;
        const backCol = facingDir === 2 ? [2, 5, 8] : [0, 3, 6];
        const backMaster = facingDir === 2 ? 5 : 3;
        addBiz(primaryShedKind, frontCol, frontMaster);
        if (dualShed) {
          addBiz(RIVER_FREIGHT_SHED_3_KINDS[det(gx, gy, 14) % RIVER_FREIGHT_SHED_3_KINDS.length], backCol, backMaster);
          const officeCell = det(gx, gy, 15) % 2 === 0 ? 1 : 7;
          const yardCell = officeCell === 1 ? 7 : 1;
          addBiz(pickShop(16), [officeCell], officeCell);
          cells[yardCell] = { use: 'lot' };
        } else {
          addBiz(pickShop(17), [backCol[0]], backCol[0]);
          addBiz(pickShop(18), [backCol[2]], backCol[2]);
          const thirdCell = det(gx, gy, 19) % 2 === 0 ? 1 : 7;
          const openA = thirdCell === 1 ? 7 : 1;
          addBiz(pickShop(20), [thirdCell], thirdCell);
          cells[backCol[1]] = { use: 'lot' };
          cells[openA] = { use: 'lot' };
        }
      }

      // Centre lot (index 4) is always buildable emptyLand for riverfront bootlegging operations!
      cells[CENTRE_LOT] = { use: 'lot' };
      fills.set(at(gx, gy), { cells, businesses });
    }
  }
}

function originalBlockUse(c: number): NonNullable<Block['layout']>['use'] {
  if (isParkContent(c)) return 'park';
  // Content 10 is labelled "Warehouse" (0x4EC3D0): a whole-block warehouse parcel, not an empty plaza.
  if (c === OC.AVENUE_H || c === OC.AVENUE_V || c === OC.AVENUE_CROSSING || c === OC.RAIL_OVER_AVENUE || c === OC.BRIDGE) return 'avenue';
  if (isRiverContent(c) || c === OC.RAIL_BRIDGE) return 'water';
  return ORIGINAL_CIVIC_TYPES[c] ? 'civic' : 'urban';
}

/** One ordinary content 15..18 block in each quadrant, spaced from the Police HQ. */
function pickPoliceStationBlocks(w: WorldState, gw: number, gh: number, ok: (b: Block) => boolean): Set<ID> {
  const hq = w.blocks.find((b) => b.original?.content === OC.POLICE_HQ && b.layout?.mergedInto == null);
  const quad = (gx: number, gy: number) => (gx >= gw / 2 ? 1 : 0) + (gy >= gh / 2 ? 2 : 0);
  const picked: Block[] = [];
  const chosen = new Set<ID>();
  if (!hq) return chosen;
  for (let q = 0; q < 4; q++) {
    const cx = (q & 1 ? 0.77 : 0.23) * gw, cy = (q & 2 ? 0.77 : 0.23) * gh;
    const cands = w.blocks.filter((b) => {
      const c = b.original?.content ?? 0, l = b.layout;
      return quad(b.gx, b.gy) === q && l?.use === 'urban' && l.mergedInto == null && c >= 15 && c <= 18 && b.district !== 'industrial' && ok(b);
    });
    const far = (min: number) => cands.filter((b) => [hq, ...picked].every((o) => Math.hypot(b.gx - o.gx, b.gy - o.gy) >= min));
    const pool = far(9).length ? far(9)
      : far(8).length ? far(8)
        : far(6).length ? far(6)
          : far(4).length ? far(4) : cands;
    pool.sort((a, b) => Math.hypot(a.gx - cx, a.gy - cy) - Math.hypot(b.gx - cx, b.gy - cy) || a.id - b.id);
    if (pool[0]) { picked.push(pool[0]); chosen.add(pool[0].id); }
  }
  return chosen;
}

function originalDistrict(c: number, lv: number): DistrictKind {
  if (ORIGINAL_CIVIC_TYPES[c] && ![OC.DOCKS, OC.STATION, OC.POWER_PLANT, OC.WATER_PLANT].includes(c as 9)) return 'civic';
  if ((c >= 10 && c <= 14) || [OC.DOCKS, OC.STATION, OC.POWER_PLANT, OC.WATER_PLANT].includes(c as 9)) return 'industrial';
  if ((c >= 15 && c <= 18) || c === OC.DEPARTMENT_STORE || c === OC.BANK_LARGE || c === OC.HOTEL_LARGE) return lv >= 150 ? 'downtown' : 'commercial';
  return 'residential';
}

/**
 * The original 40 × 32 city: the ported generator (originalCityGen) with the
 * original business placers (originalBusinesses), replayed into blocks, lots and
 * buildings. Each block's 3 × 3 interior cells become parcels; parks and church
 * grounds join into single sites. Gameplay types come from ORIGINAL_KIND_TYPES.
 */
function buildOriginalCity(w: WorldState, rng: Rng, gangIds: ID[]): void {
  const seeding = createOriginalBusinessSeeding();
  const plan = generateOriginalCitySafe({ seed: w.options.seed, metropolisLayout: w.options.metropolisLayout,
    churches: churchCountForSize(Math.min(w.gridW, w.gridH)), builder: seeding.builder });
  const W = plan.w, at = (x: number, y: number) => y * W + x;
  for (let gy = 0; gy < plan.h; gy++) for (let gx = 0; gx < W; gx++) {
    const content = plan.content[at(gx, gy)], lv = plan.landValue[at(gx, gy)];
    const district = originalDistrict(content, lv);
    const rail = content === OC.RAIL || content === OC.RAIL_BRIDGE || content === OC.RAIL_OVER_AVENUE || content === OC.STATION;
    w.blocks.push({
      id: w.blocks.length, gx, gy, district, center: blockCenter(gx, gy), lotIds: [],
      landValue: Math.round(lv * 100 / 255),
      squalor: district === 'residential' ? rng.int(30, 70) : district === 'industrial' ? rng.int(28, 60) : rng.int(5, 34),
      crimeHeat: 0, policePresence: 0,
      original: { content, landValue: lv },
      layout: { spanX: 1, spanY: 1, use: originalBlockUse(content), streetInset: 3, ...(rail ? { rail: true } : {}) },
    });
  }
  // Parks and church grounds are single sites; streets inside them disappear.
  let parkName = 0;
  for (const park of plan.parks) {
    const cells: Block[] = [];
    for (let y = park.y; y < park.y + park.h; y++) for (let x = park.x; x < park.x + park.w; x++) cells.push(w.blocks[at(x, y)]);
    const church = cells.find(b => ORIGINAL_CIVIC_TYPES[b.original!.content] === 'church');
    if (!cells.every(b => b === church || isParkContent(b.original!.content))) continue;
    const root = cells[0];
    for (const b of cells) b.layout = b === root
      ? { ...b.layout!, spanX: park.w, spanY: park.h, use: church ? 'civic' : 'park',
        ...(church ? { landmark: 'church', name: `St. ${['Michael’s', 'Mary’s', 'Joseph’s', 'Patrick’s'][plan.churches.indexOf(plan.churches.find(p => at(p.x, p.y) === church.id)!)]}` }
          : { name: ORIGINAL_PARK_NAMES[parkName++ % ORIGINAL_PARK_NAMES.length] }) }
      : { ...b.layout!, use: church ? 'civic' : 'park', mergedInto: root.id };
    if (church) root.original = church.original, root.district = 'civic';
    const r = blockRect(root); root.center = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  }

  rezoneOriginalRiverfront(w, plan, seeding.fills);
  const stationBlocks = pickPoliceStationBlocks(w, plan.w, plan.h, (b) => {
    const fill = seeding.fills.get(at(b.gx, b.gy));
    return !fill?.businesses.some((biz) => biz.kind === 57 || biz.kind === 91);
  });

  const addLot = (block: Block, index: number, rect: { x: number; y: number; w: number; h: number }, typeId: string, originalKind?: number) => {
    const id = newId(w);
    const lot: Lot = { id, blockId: block.id, index, buildingId: -1, bounds: rect,
      center: { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 } };
    w.lots[id] = lot; block.lotIds.push(id);
    const b = makeBuilding(w, lot, block, typeId, gangIds);
    if (originalKind != null) b.originalKind = originalKind;
    return b;
  };
  const cellRect = (block: Block, cells: number[]) => {
    const r = blockRect(block), cw = r.w / 3, ch = r.h / 3;
    const cols = cells.map(c => c % 3), rows = cells.map(c => Math.floor(c / 3));
    const c0 = Math.min(...cols), c1 = Math.max(...cols), r0 = Math.min(...rows), r1 = Math.max(...rows);
    return { x: r.x + c0 * cw, y: r.y + r0 * ch, w: (c1 - c0 + 1) * cw, h: (r1 - r0 + 1) * ch };
  };
  let paper = 0;
  for (const block of w.blocks) {
    const l = block.layout!;
    if (l.mergedInto != null || l.use === 'park' || l.use === 'plaza' || l.use === 'avenue' || l.use === 'water') continue;
    const content = block.original!.content, fill = seeding.fills.get(at(block.gx, block.gy));
    if (l.use === 'civic') {
      const typeId = ORIGINAL_CIVIC_TYPES[content];
      l.landmark = typeId;
      const r = blockRect(block), church = typeId === 'church';
      const width = church ? Math.min(r.w * .7, 21) : r.w - 2, height = church ? Math.min(r.h * .65, 38) : r.h - 2;
      const b = addLot(block, 1, { x: block.center.x - width / 2, y: block.center.y - height / 2, w: width, h: height },
        typeId, fill?.businesses[0]?.kind);
      if (typeId === 'newspaper') b.paperName = NEWSPAPER_NAMES[paper++ % NEWSPAPER_NAMES.length];
      continue;
    }
    if (stationBlocks.has(block.id)) {
      // District police station: one civic parcel in the centre-lot slot (content 15..18 blocks keep an index-4 lot).
      l.use = 'civic'; l.landmark = 'policeStation'; block.district = 'civic';
      const r = blockRect(block);
      addLot(block, CENTRE_LOT, { x: block.center.x - (r.w - 2) / 2, y: block.center.y - (r.h - 2) / 2, w: r.w - 2, h: r.h - 2 }, 'policeStation');
      continue;
    }
    if (content === OC.PLAZA) {
      const r = blockRect(block);
      addLot(block, 1, { x: block.center.x - (r.w - 2) / 2, y: block.center.y - (r.h - 2) / 2, w: r.w - 2, h: r.h - 2 }, 'warehouse', 152);
      continue;
    }
    if (!fill) { addLot(block, CENTRE_LOT, cellRect(block, [CENTRE_LOT]), EMPTY_TYPE.id); continue; }
    const houses: number[] = [], tenement: number[] = [];
    fill.cells.forEach((c, i) => {
      if (c?.use === 'house' && (l.rail || i !== CENTRE_LOT)) houses.push(i);
      else if (c?.use === 'tenement') tenement.push(i);
    });
    if (tenement.length) {
      const lv = block.original!.landValue;
      addLot(block, tenement[0], cellRect(block, tenement), lv < 56 ? 'tenementPoor' : 'tenementMid', 170);
    }
    if (houses.length) {
      // Flush perimeter apartment wings around the inner courtyard (or flanking rail).
      for (const col of [0, 1, 2]) {
        const cells = houses.filter(i => i % 3 === col);
        if (!cells.length) continue;
        const runs: number[][] = [];
        for (const i of cells) (runs.at(-1)?.at(-1) === i - 3 ? runs.at(-1)! : (runs.push([]), runs.at(-1)!)).push(i);
        for (const run of runs) addLot(block, run.includes(CENTRE_LOT) ? run.find(i => i !== CENTRE_LOT) ?? run[0] : run[0],
          cellRect(block, run), 'residence', 151);
      }
    }
    fill.businesses.forEach(biz => addLot(block, biz.master, cellRect(block, biz.cells),
      ourTypeForOriginalKind(ORIGINAL_ECONOMICS[biz.kind]), biz.kind));
    fill.cells.forEach((c, i) => {
      if (c?.use === 'lot') addLot(block, i, cellRect(block, [i]), EMPTY_TYPE.id);
      else if (c?.use === 'soupKitchen') addLot(block, i, cellRect(block, [i]), 'soupKitchen', 153);
    });
  }
  w.cityLayout = { version: 1, tramLines: [], original: { layout: plan.layout, railColumn: plan.railColumn,
    ...(w.options.metropolisLayout === 'harbor' ? { metropolisLayout: 'harbor' as const } : {}),
    station: plan.station, avenues: plan.avenues, docks: plan.docks, notes: plan.notes } };
  // The avenues are tramways (0x4EC3D0, 0x53A520): one line down the middle of each.
  w.cityLayout.tramLines = originalTramLines(w);
}

export function createWorld(options: GameOptions): { world: WorldState; rng: Rng } {
  const { w: width, h: height } = generatedCityDimensions(options);
  const blockCount = width * height, original = isOriginalCity(options);
  validateTerritoryTarget(options, blockCount);
  const rng = new Rng(options.seed);

  const rtsOptions: GameOptions = { ...options, continuousTime: true };
  const w: WorldState = {
    schemaVersion: 2,
    sequences: { message: 1, crime: 1, court: 1 },
    options: rtsOptions,
    rngState: rng.state,
    week: 1,
    minute: 0,
    phase: 'planning',
    outcome: null,
    blocks: [],
    lots: {},
    buildings: {},
    people: {},
    gangs: {},
    teams: {},
    orders: {},
    lastWeekOrders: [],
    crimes: [],
    cases: {},
    election: { active: false, weeksLeft: 0, candidates: [], lastResultWeek: 0 },
    electionWinnerGangId: null,
    news: [],
    messages: [],
    mayorId: -1,
    policeChiefId: -1,
    fbiHeadId: -1,
    judgeIds: [],
    daIds: [],
    snitchIds: [],
    policeIds: [],
    fbiIds: [],
    gridW: width,
    gridH: height,
    nextId: 1,
    auditTargets: {},
    auditResults: {},
    weekLog: [],
  };

  // Citizens are created before the player's boss. Reserve the chosen name.
  cityNames(w).add(bossName(options.playerName, options.playerNickname));

  // Register the empty-land pseudo type so lookups never miss.
  BUILDING_BY_ID[EMPTY_TYPE.id] = EMPTY_TYPE;

  const gangIds: ID[] = [1, 2, 3, 4]; // ids assigned below, kept stable
  const industrialEdge = rng.int(0, 3);

  const halfW = Math.floor(width / 2), halfH = Math.floor(height / 2);
  const corners: ((b: Block) => boolean)[] = [
    (b) => b.gx < halfW && b.gy < halfH,
    (b) => b.gx >= halfW && b.gy < halfH,
    (b) => b.gx < halfW && b.gy >= halfH,
    (b) => b.gx >= halfW && b.gy >= halfH,
  ];
  if (original) buildOriginalCity(w, rng, gangIds);
  else {
    // ------------------------------------------------------------ blocks & lots
    for (let gy = 0; gy < height; gy++) {
      for (let gx = 0; gx < width; gx++) {
        const district = districtFor(gx, gy, width, height, industrialEdge);
        const block: Block = {
          id: w.blocks.length,
          gx,
          gy,
          district,
          center: blockCenter(gx, gy),
          lotIds: [],
          landValue:
            district === 'downtown'
              ? rng.int(72, 96)
              : district === 'civic'
                ? rng.int(52, 74)
                : district === 'commercial'
                  ? rng.int(38, 66)
                  : district === 'industrial'
                    ? rng.int(22, 48)
                    : rng.int(16, 44),
          squalor:
            district === 'residential' ? rng.int(30, 70) : district === 'industrial' ? rng.int(28, 60) : rng.int(5, 34),
          crimeHeat: 0,
          policePresence: 0,
        };
        w.blocks.push(block);

        // Varied cities place complete authored kits in layOutCity. Do not first
        // generate a disposable 3x3 block and then rebuild every urban parcel.
        if (options.cityLayout === 'varied') continue;
        const o = blockRect(block), s = o.w / 3;
        for (let i = 0; i < 9; i++) {
          const bounds = { x: o.x + (i % 3) * s, y: o.y + Math.floor(i / 3) * s, w: s, h: s };
          const lot: Lot = {
            id: newId(w),
            blockId: block.id,
            index: i,
            bounds,
            center: { x: bounds.x + s / 2, y: bounds.y + s / 2 },
            buildingId: -1,
          };
          w.lots[lot.id] = lot;
          block.lotIds.push(lot.id);
        }
      }
    }

    if (options.cityLayout === 'varied') layOutCity(w, rng);

    // ------------------------------------------------------------ buildings
    for (const block of w.blocks) {
      const module = block.layout?.module ? BLOCK_MODULE_BY_ID[block.layout.module.id] : undefined;
      for (const lotId of block.lotIds) {
        const lot = w.lots[lotId];
        if (lot.index === CENTRE_LOT) {
          // Centre lots start as empty land — the only place illegal sites may go.
          makeBuilding(w, lot, block, EMPTY_TYPE.id, gangIds);
          continue;
        }
        const slot = module?.plots.find(p => p.index === lot.index);
        const family = slot ? (slot.buildingTypes ?? MODULE_BUILDING_TYPES[slot.use]).map(id => BUILDING_BY_ID[id]) : [];
        const suited = family.filter(t => (t.weight[block.district] ?? 0) > 0);
        const t = block.layout?.landmark ? BUILDING_BY_ID[block.layout.landmark]
          : slot ? rng.weighted((suited.length ? suited : family).map(item => ({ item, weight: item.weight[block.district] ?? 1 })))
            : pickBuildingType(rng, block.district, !!w.cityLayout);
        makeBuilding(w, lot, block, slot?.vacant ? EMPTY_TYPE.id : t.id, gangIds);
      }
    }

    // ------------------------------------------------------------ landmark placement
    if (options.cityLayout !== 'varied' && width >= 8) {
      // Reserve one full-block department store in downtown on compact grid maps.
      const dtCand = w.blocks.find(b => b.district === 'downtown' && b.lotIds.length === 9);
      if (dtCand) {
        const r = blockRect(dtCand);
        for (const lid of dtCand.lotIds) {
          const oldB = w.buildings[w.lots[lid]?.buildingId];
          if (oldB) delete w.buildings[oldB.id];
          delete w.lots[lid];
        }
        dtCand.lotIds = [];
        const fullLotId = newId(w);
        const fullLot: Lot = {
          id: fullLotId,
          blockId: dtCand.id,
          index: 1,
          bounds: { x: r.x, y: r.y, w: r.w, h: r.h },
          footprint: { w: r.w, h: r.h },
          center: { x: r.x + r.w / 2, y: r.y + r.h / 2 },
          facing: 'south',
          buildingId: -1,
        };
        w.lots[fullLotId] = fullLot;
        dtCand.lotIds.push(fullLotId);
        makeBuilding(w, fullLot, dtCand, 'departmentStore', gangIds);
      }
      // Merge 2 adjacent collinear perimeter slots on unmoduled 3x3 commercial blocks for double-lot businesses.
      const gridPairs: readonly [number, number, NonNullable<Lot['facing']>][] = [
        [0, 1, 'north'], [1, 2, 'north'], [6, 7, 'south'], [7, 8, 'south'],
      ];
      for (const blk of w.blocks) {
        if (blk.lotIds.length !== 9) continue;
        let merges = 0;
        for (const [iA, iB, facing] of gridPairs) {
          if (merges >= 2) break;
          const lotA = blk.lotIds.map(id => w.lots[id]).find(l => l?.index === iA);
          const lotB = blk.lotIds.map(id => w.lots[id]).find(l => l?.index === iB);
          if (!lotA || !lotB) continue;
          const bA = w.buildings[lotA.buildingId], bB = w.buildings[lotB.buildingId];
          if (!bA || !bB) continue;
          const wantMerge = DOUBLE_LOT_COMMERCIAL_TYPES.has(bA.typeId) || DOUBLE_LOT_COMMERCIAL_TYPES.has(bB.typeId);
          if (!wantMerge) continue;
          const keepType = DOUBLE_LOT_COMMERCIAL_TYPES.has(bA.typeId) ? bA.typeId : bB.typeId;
          const ra = lotRect(lotA), rb = lotRect(lotB);
          const x0 = Math.min(ra.x, rb.x), y0 = Math.min(ra.y, rb.y);
          const x1 = Math.max(ra.x + ra.w, rb.x + rb.w), y1 = Math.max(ra.y + ra.h, rb.y + rb.h);
          lotA.bounds = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
          lotA.center = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
          lotA.facing = facing;
          bA.typeId = keepType;
          bA.cls = BUILDING_BY_ID[keepType].cls;
          delete w.buildings[bB.id];
          delete w.lots[lotB.id];
          blk.lotIds = blk.lotIds.filter(id => id !== lotB.id);
          merges++;
        }
      }
    }

    const placedSpecials = new Set<ID>();
    const lotFrontageW = (l: Lot, blk: Block) => {
      const f = lotFacing(l, blk.center, l.id);
      return f === 'east' || f === 'west' ? (l.bounds?.h ?? 0) : (l.bounds?.w ?? 0);
    };
    const isDoubleWidthLot = (l: Lot, blk: Block) => lotFrontageW(l, blk) >= 20;
    const placeSpecial = (typeId: string, pred: (b: Block) => boolean): Building | null => {
      const reserved = Object.values(w.buildings).find(b => b.typeId === typeId &&
        w.blocks[b.blockId].layout?.landmark === typeId && !placedSpecials.has(b.id));
      if (reserved) { placedSpecials.add(reserved.id); return reserved; }
      const wantDouble = DOUBLE_LOT_COMMERCIAL_TYPES.has(typeId);
      const availableLots = (b: Block, doubleOnly = false) => b.lotIds.map(id => w.lots[id]).filter(l =>
        l.index !== CENTRE_LOT && !placedSpecials.has(l.buildingId) && (!doubleOnly || isDoubleWidthLot(l, b)));
      let candidates = w.blocks.filter(b => pred(b) && b.lotIds.length > 1 && b.layout?.use !== 'civic' && availableLots(b, wantDouble).length > 0);
      let useDoubleOnly = wantDouble;
      if (!candidates.length && wantDouble) {
        useDoubleOnly = false;
        candidates = w.blocks.filter(b => pred(b) && b.lotIds.length > 1 && b.layout?.use !== 'civic' && availableLots(b, false).length > 0);
      }
      if (!candidates.length) return null;
      const blk = rng.pick(candidates);
      const edgeLots = availableLots(blk, useDoubleOnly);
      if (!edgeLots.length) return null;
      const lot = rng.pick(edgeLots);
      const old = w.buildings[lot.buildingId];
      if (old) delete w.buildings[old.id];
      const building = makeBuilding(w, lot, blk, typeId, gangIds);
      placedSpecials.add(building.id);
      return building;
    };

    placeSpecial('cityHall', (b) => b.district === 'civic');
    placeSpecial('courthouse', (b) => b.district === 'civic');
    placeSpecial('policeHQ', (b) => b.district === 'civic');
    placeSpecial('hospital', (b) => b.district === 'civic' || b.district === 'commercial');
    placeSpecial('school', (b) => b.district === 'civic' || b.district === 'residential');

    // Four newspapers, one to a corner region.
    corners.forEach((pred, i) => {
      const nb = placeSpecial('newspaper', (b) => pred(b) && b.district !== 'industrial');
      if (nb) {
        nb.paperName = NEWSPAPER_NAMES[i];
      }
    });

    placeSpecial('docks', (b) => b.district === 'industrial');
    placeSpecial('railroad', (b) => b.district === 'industrial');
    for (let i = 0; i < churchCountForSize(Math.min(width, height)); i++) placeSpecial('church', (b) => b.district === 'residential' || b.district === 'civic');
    placeSpecial('orphanage', (b) => b.district === 'residential');
    placeSpecial('labourExchange', (b) => b.district === 'industrial' || b.district === 'civic');
    for (let i = 0; i < 3; i++) placeSpecial('tradeUnion', (b) => b.district === 'industrial');

    // Guarantee enough recruit sites and a main bank.
    placeSpecial('bankLarge', (b) => b.district === 'downtown');
    for (let i = 0; i < 5; i++) placeSpecial('gym', (b) => b.district !== 'downtown');
    for (let i = 0; i < 5; i++) placeSpecial('poolHall', (b) => b.district !== 'downtown');
    for (let i = 0; i < 3; i++) placeSpecial('accountancy', (b) => b.district === 'downtown' || b.district === 'civic');
    for (let i = 0; i < 3; i++) placeSpecial('lawFirm', (b) => b.district === 'downtown' || b.district === 'civic');
    for (let i = 0; i < 3; i++) placeSpecial('warehouse', (b) => b.district === 'industrial');

    // District police stations: one in each corner region, spaced from Police HQ (no rng draws).
    const hqBlock = Object.values(w.buildings).find((b) => b.typeId === 'policeHQ');
    const hqBlk = hqBlock ? w.blocks[hqBlock.blockId] : null;
    if (hqBlk) {
      const stationBlocks: Block[] = [];
      corners.forEach((pred, qi) => {
        const cx = (qi & 1 ? 0.77 : 0.23) * width, cy = (qi & 2 ? 0.77 : 0.23) * height;
        const lotsOf = (b: Block) => b.lotIds.map((id) => w.lots[id]).filter((l) =>
          l.index !== CENTRE_LOT && !placedSpecials.has(l.buildingId) && w.buildings[l.buildingId]?.cls !== 'municipal');
        const cands = w.blocks.filter((b) => pred(b) && b.layout?.use !== 'civic' && b.district !== 'industrial' &&
          b.lotIds.length > 1 && lotsOf(b).length > 0 && !stationBlocks.includes(b))
          .sort((a, b) => Math.hypot(a.gx - cx, a.gy - cy) - Math.hypot(b.gx - cx, b.gy - cy) || a.id - b.id);
        const residentialCands = cands.filter((b) =>
          lotsOf(b).some((lot) => w.buildings[lot.buildingId]?.cls === 'residential'));
        const stationCands = residentialCands.length ? residentialCands : cands;
        const minDist = Math.max(2, Math.floor(Math.min(width, height) * 0.22));
        const far = (min: number) => stationCands.filter((b) => [hqBlk, ...stationBlocks]
          .every((other) => Math.hypot(b.gx - other.gx, b.gy - other.gy) >= min));
        const blk = (far(minDist).length ? far(minDist) : stationCands)[0];
        if (!blk) return;
        const lots = lotsOf(blk);
        const lot = lots.find((candidate) => w.buildings[candidate.buildingId]?.cls === 'residential') ?? lots[0];
        const old = w.buildings[lot.buildingId];
        if (old) delete w.buildings[old.id];
        placedSpecials.add(makeBuilding(w, lot, blk, 'policeStation', gangIds).id);
        stationBlocks.push(blk);
      });
    }

    // Unify every pure apartment block into ONE tenement entity + flush residential perimeter wings.
    for (const blk of w.blocks) {
      if (!isPureApartmentBlock(w, blk)) continue;
      let keptTenement = false;
      for (const lotId of blk.lotIds) {
        const lot = w.lots[lotId];
        if (!lot || lot.index === CENTRE_LOT) continue;
        const b = w.buildings[lot.buildingId];
        if (!b || b.cls !== 'tenement') continue;
        if (!keptTenement) {
          keptTenement = true;
        } else {
          b.typeId = 'residence';
          b.cls = 'residential';
        }
      }
    }

  }
  // People never start on the river or in the middle of an avenue.
  const streetBlocks = activeBlocks(w).filter(hasFootway);
  const streetSpawn = (b: Block) => w.cityLayout ? blockPavement(b, w.nextId) : pavementSpawn(b.center, w.nextId);

  // ------------------------------------------------------------ civilian population
  for (const b of Object.values(w.buildings)) {
    const t = BUILDING_BY_ID[b.typeId];
    if (!t) continue;
    if (b.cls === 'commercial' || b.cls === 'industrial' || b.cls === 'tenement') {
      const owner = createPerson(w, rng, 'owner', w.lots[b.lotId].center, { buildingId: b.id });
      b.ownerPersonId = owner.id;
    }
    if (t.special === 'church' || t.special === 'orphanage') {
      const priest = createPerson(w, rng, 'clergy', w.lots[b.lotId].center, { buildingId: b.id });
      b.ownerPersonId = priest.id;
    }
    if (t.special === 'newspaper') {
      const editor = createPerson(w, rng, 'reporter', w.lots[b.lotId].center, { buildingId: b.id });
      b.ownerPersonId = editor.id;
      for (let i = 0; i < 2; i++) createPerson(w, rng, 'reporter', w.lots[b.lotId].center, { buildingId: b.id });
    }
  }

  // Officials.
  const civicBlocks = streetBlocks.filter((b) => b.district === 'civic');
  const civicPos = () => {
    const block = rng.pick(civicBlocks.length ? civicBlocks : w.blocks);
    if (w.cityLayout) return blockPavement(block, w.nextId);
    // Civic staff start on a pavement, where they can be seen and selected.
    const side = (w.nextId & 1) ? 1 : -1;
    return { x: block.center.x + side * (BLOCK_SIZE / 2 + 1.6),
      y: block.center.y + ((w.nextId % 13) - 6) * 2 };
  };

  const mayor = createPerson(w, rng, 'mayor', civicPos(), { quality: 1.2 });
  w.mayorId = mayor.id;
  w.election.mayorTerm = { personId: mayor.id, weeks: MAYOR_INITIAL_TERM_WEEKS };
  const chief = createPerson(w, rng, 'policeChief', civicPos(), { quality: 1.15 });
  w.policeChiefId = chief.id;
  const fbiHead = createPerson(w, rng, 'fbiHead', civicPos(), { quality: 1.35 });
  w.fbiHeadId = fbiHead.id;

  for (let i = 0; i < 4; i++) w.judgeIds.push(createPerson(w, rng, 'judge', civicPos(), { quality: 1.1 }).id);
  for (let i = 0; i < 4; i++) w.daIds.push(createPerson(w, rng, 'da', civicPos(), { quality: 1.1 }).id);

  // The original city fixes its totals (Constants.xtx: 2,000 civilians,
  // 400 police); compact cities keep their per-block densities.
  const officerCount = original ? ORIGINAL_POLICE : Math.round(blockCount * 0.22);
  for (let i = 0; i < officerCount; i++) {
    const blk = rng.pick(streetBlocks);
    const p = createPerson(w, rng, 'police', streetSpawn(blk), { quality: 1.05 });
    w.policeIds.push(p.id);
  }
  for (let i = 0; i < 5; i++) {
    const p = createPerson(w, rng, 'fbi', civicPos(), { quality: 1.3 });
    w.fbiIds.push(p.id);
  }
  for (let i = 0; i < SNITCH_COUNT; i++) {
    const p = createPerson(w, rng, 'snitch', streetSpawn(rng.pick(streetBlocks)), {});
    w.snitchIds.push(p.id);
  }

  // The citizens who walk the streets. Every figure on a pavement is one of
  // these: a person with a name who can be clicked on, followed, bribed or
  // shot, so there are enough of them to make a city look lived in.
  const walkerCount = original ? ORIGINAL_CIVILIANS : Math.round(blockCount * (w.cityLayout ? 14 : CITIZENS_PER_BLOCK));
  const ring = BLOCK_SIZE / 2 + 1.6;
  // The original seeds its walkers by the same busy-block weighting as their
  // errands (0x606AF0); here the busier of two random blocks (trading lots).
  const trading = (b: Block) => b.lotIds.filter(id => w.buildings[w.lots[id].buildingId]?.state === 'trading').length;
  for (let i = 0; i < walkerCount; i++) {
    let blk = rng.pick(streetBlocks);
    if (original) { const other = rng.pick(streetBlocks); if (trading(other) > trading(blk)) blk = other; }
    if (w.cityLayout) { createPerson(w, rng, 'citizen', blockPavement(blk, i), {}); continue; }
    // Spread them round the pavement, not stacked on the block's centre point,
    // which is under a building.
    const along = (((i * 13) % 41) / 40) * BLOCK_SIZE - BLOCK_SIZE / 2;
    const side = i % 4;
    const at =
      side === 0
        ? { x: blk.center.x + along, y: blk.center.y - ring }
        : side === 1
          ? { x: blk.center.x + ring, y: blk.center.y + along }
          : side === 2
            ? { x: blk.center.x + along, y: blk.center.y + ring }
            : { x: blk.center.x - ring, y: blk.center.y + along };
    createPerson(w, rng, 'citizen', at, {});
  }

  // Unaffiliated hoods available for recruitment, loitering at recruit sites.
  // The original city stocks hoods to its venue quotas instead.
  if (!original) {
    const recruitSites = Object.values(w.buildings).filter(
      (b) => BUILDING_BY_ID[b.typeId]?.recruit === 'hood',
    );
    const freeHoodCount = Math.round(blockCount * 0.5);
    for (let i = 0; i < freeHoodCount; i++) {
      const site = recruitSites.length ? rng.pick(recruitSites) : rng.pick(Object.values(w.buildings));
      const p = createPerson(w, rng, 'hood', w.lots[site.lotId].center, {
        quality: rng.chance(0.16) ? 1.35 : 1,
        buildingId: site.id,
      });
      p.payDemand = hoodPayDemand(p, 'hood');
    }
  }
  // Specialists are stocked at each eligible venue, rather than in a small
  // city-wide random pool. The same per-site quota is replenished weekly.
  replenishRecruitPool(w, rng);

  // ------------------------------------------------------------ gangs
  const colorPool: GangColorName[] = ['red', 'green', 'blue', 'orange'];
  const playerColor = options.playerColor;
  const otherColors = colorPool.filter((c) => c !== playerColor);
  rng.shuffle(otherColors);
  const order: GangColorName[] = [playerColor, ...otherColors];

  // HQ blocks: one per quadrant, biased away from the very centre.
  const quadrantPreds = rng.shuffle([...corners]);
  const surnames = rng.shuffle([...GANG_SURNAMES]);
  // The player's gang carries the boss's surname, and no rival shares it.
  const playerSurname = options.playerName.trim().split(/\s+/).pop();
  if (playerSurname) {
    const plain = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
    const twin = surnames.findIndex((s, i) => i > 0 && plain(s) === plain(playerSurname));
    if (twin >= 0) surnames[twin] = surnames[0];
    surnames[0] = playerSurname;
  }
  const startingRacketChoices = new Map<ID, Building[]>();
  const previousRacketKnowledge = new Map<ID, number>();
  const seedProtection = (b: Building, gangId: ID) => {
    const base = protectionFee(b);
    previousRacketKnowledge.set(b.id, b.knowledge[gangId] ?? 0);
    b.protection = { gangId, weekly: base, base, refusing: false, grievance: 0 };
    b.knowledge[gangId] = Math.max(b.knowledge[gangId] ?? 0, 2);
  };

  // The original city places every HQ in quadrant g as a street-facing 2-lot commercial restaurant.
  const originalHQs = original ? placeOriginalHeadquarters(w, options.seed, gangIds) : null;

  const lotFrontageWidth = (l: Lot, blk: Block) => {
    const f = lotFacing(l, blk.center, l.id);
    return f === 'east' || f === 'west' ? (l.bounds?.h ?? 0) : (l.bounds?.w ?? 0);
  };

  const ensureCompactCommercialRestaurantHq = (hqBlock: Block): Building => {
    const isDoublePlot = (l: Lot) => lotFrontageWidth(l, hqBlock) >= 20;
    const eligiblePerimeterLots = () =>
      hqBlock.lotIds
        .map(id => w.lots[id])
        .filter((l): l is Lot => {
          if (!l || l.index === CENTRE_LOT) return false;
          const b = w.buildings[l.buildingId];
          return !!b && b.ownerGangId == null && !b.isHQ && b.cls === 'commercial' && !recruitQuota(b);
        });

    // 1. Prefer an existing 2-lot merged commercial perimeter parcel on this block.
    const existingDouble = eligiblePerimeterLots().filter(isDoublePlot);
    existingDouble.sort((a, b) =>
      Number(w.buildings[b.buildingId]?.typeId === 'restaurant') - Number(w.buildings[a.buildingId]?.typeId === 'restaurant') ||
      a.index - b.index,
    );
    if (existingDouble[0]) {
      const hq = w.buildings[existingDouble[0].buildingId];
      hq.typeId = 'restaurant';
      hq.cls = 'commercial';
      hq.state = 'trading';
      return hq;
    }

    // 2. If this block uses an 8-single-slot module (corner-shops-v2 / mercantile-court-v2), upgrade it to its 6-single+1-double module.
    const modPlacement = hqBlock.layout?.module;
    if (modPlacement && (modPlacement.id === 'corner-shops-v2' || modPlacement.id === 'mercantile-court-v2')) {
      const upgradedId = modPlacement.id === 'corner-shops-v2' ? 'corner-shops-double-v1' : 'mercantile-double-v1';
      const upgraded = BLOCK_MODULE_BY_ID[upgradedId];
      const lot0 = hqBlock.lotIds.map(id => w.lots[id]).find(l => l?.index === 0);
      const lot1 = hqBlock.lotIds.map(id => w.lots[id]).find(l => l?.index === 1);
      if (upgraded && lot0 && lot1) {
        const b0 = w.buildings[lot0.buildingId], b1 = w.buildings[lot1.buildingId];
        if (b0 && b1 && !recruitQuota(b0) && !recruitQuota(b1)) {
          modPlacement.id = upgradedId;
          const origin = blockRect(hqBlock);
          const slot0 = upgraded.plots.find(p => p.index === 0)!;
          const r0 = moduleRect(upgraded, modPlacement.turn, slot0);
          const margin0 = moduleSetback(slot0);
          lot0.bounds = { ...r0, x: origin.x + r0.x, y: origin.y + r0.y };
          lot0.footprint = { w: r0.w - margin0 * 2, h: r0.h - margin0 * 2 };
          lot0.center = { x: lot0.bounds.x + r0.w / 2, y: lot0.bounds.y + r0.h / 2 };
          lot0.facing = moduleFacing(slot0.facing, modPlacement.turn);
          if (b0.ownerPersonId != null && w.people[b0.ownerPersonId]) {
            w.people[b0.ownerPersonId].pos = { ...lot0.center };
          }
          if (b1.ownerPersonId != null) delete w.people[b1.ownerPersonId];
          delete w.buildings[b1.id];
          delete w.lots[lot1.id];
          hqBlock.lotIds = hqBlock.lotIds.filter(id => id !== lot1.id);
          b0.typeId = 'restaurant';
          b0.cls = 'commercial';
          b0.state = 'trading';
          return b0;
        }
      }
    }

    // 3. Unmoduled 3x3 grid block: merge 2 adjacent collinear perimeter lots along the same street face.
    if (!hqBlock.layout?.module) {
      const pairs: readonly [number, number, NonNullable<Lot['facing']>][] = [
        [0, 1, 'north'], [1, 2, 'north'], [6, 7, 'south'], [7, 8, 'south'],
        [0, 3, 'west'], [3, 6, 'west'], [2, 5, 'east'], [5, 8, 'east'],
      ];
      for (const [iA, iB, facing] of pairs) {
        const lotA = eligiblePerimeterLots().find(l => l.index === iA);
        const lotB = eligiblePerimeterLots().find(l => l.index === iB);
        if (!lotA || !lotB) continue;
        const bA = w.buildings[lotA.buildingId], bB = w.buildings[lotB.buildingId];
        const ra = lotRect(lotA), rb = lotRect(lotB);
        const x0 = Math.min(ra.x, rb.x), y0 = Math.min(ra.y, rb.y);
        const x1 = Math.max(ra.x + ra.w, rb.x + rb.w), y1 = Math.max(ra.y + ra.h, rb.y + rb.h);
        lotA.bounds = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
        lotA.center = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
        lotA.facing = facing;
        if (bA.ownerPersonId != null && w.people[bA.ownerPersonId]) w.people[bA.ownerPersonId].pos = { ...lotA.center };
        if (bB.ownerPersonId != null) delete w.people[bB.ownerPersonId];
        delete w.buildings[bB.id];
        delete w.lots[lotB.id];
        hqBlock.lotIds = hqBlock.lotIds.filter(id => id !== lotB.id);
        bA.typeId = 'restaurant';
        bA.cls = 'commercial';
        bA.state = 'trading';
        return bA;
      }
    }

    // 4. Fallback: pick an eligible commercial perimeter lot on the block and make it a restaurant.
    const fallbackLot =
      eligiblePerimeterLots()[0] ??
      hqBlock.lotIds.map(id => w.lots[id]).find(l => l && l.index !== CENTRE_LOT && w.buildings[l.buildingId]?.cls !== 'municipal')!;
    const fallbackB = w.buildings[fallbackLot.buildingId];
    fallbackB.typeId = 'restaurant';
    fallbackB.cls = 'commercial';
    fallbackB.state = 'trading';
    if (fallbackB.ownerPersonId == null) {
      const owner = createPerson(w, rng, 'owner', fallbackLot.center, { buildingId: fallbackB.id });
      fallbackB.ownerPersonId = owner.id;
    }
    return fallbackB;
  };

  order.forEach((color, idx) => {
    const isPlayer = idx === 0;
    const gangId = gangIds[idx];
    const pred = quadrantPreds[idx];
    const commercialFront = (lot: Lot) => lot.index !== CENTRE_LOT &&
      w.buildings[lot.buildingId]?.cls === 'commercial' &&
      w.buildings[lot.buildingId]?.state === 'trading' &&
      !recruitQuota(w.buildings[lot.buildingId]);
    const hasDoubleFront = (b: Block) => b.lotIds.some(id => {
      const l = w.lots[id];
      return !!l && commercialFront(l) && lotFrontageWidth(l, b) >= 20;
    });
    const hqBlockIds = new Set(Object.values(w.buildings).filter(bb => bb.isHQ).map(bb => bb.blockId));
    const commercialBlocks = w.blocks.filter(b =>
      b.layout?.use !== 'civic' &&
      b.layout?.use !== 'park' &&
      b.layout?.use !== 'water' &&
      b.layout?.use !== 'avenue' &&
      b.layout?.mergedInto == null &&
      !isPureApartmentBlock(w, b) &&
      b.lotIds.filter(id => w.lots[id]?.index !== CENTRE_LOT).length >= 3 &&
      b.lotIds.some(id => commercialFront(w.lots[id])) &&
      !hqBlockIds.has(b.id),
    );
    const quadCommercial = commercialBlocks.filter(
      b => pred(b) && (b.district === 'commercial' || b.district === 'downtown'),
    );
    const quadDouble = quadCommercial.filter(hasDoubleFront);
    const anyDouble = commercialBlocks.filter(hasDoubleFront);
    const hqBlock = originalHQs
      ? w.blocks[originalHQs[idx].blockId]
      : rng.pick(
          quadDouble.length ? quadDouble
            : quadCommercial.length ? quadCommercial
              : anyDouble.length ? anyDouble
                : commercialBlocks,
        );

    const bossFemale = isPlayer ? options.playerFemale : rng.chance(0.2);
    const boss = createPerson(w, rng, 'boss', hqBlock.center, {
      name: isPlayer ? bossName(options.playerName, options.playerNickname) : `${rng.pick(bossFemale ? FEMALE_FIRST : MALE_FIRST)} "${rng.pick(NICKNAMES)}" ${surnames[idx]}`,
      female: bossFemale,
      portrait: isPlayer ? options.playerPortrait : rng.int(0, 23),
      quality: 1.3,
      gangId,
    });
    // A painted boss portrait: the player's chosen heritage and sitter; a rival
    // by its surname, with a sitter from the gang id (not the world's random stream).
    const heritage = isPlayer ? options.playerHeritage : heritageOfSurname(surnames[idx]);
    if (heritage) boss.face = bossFace(heritage, bossFemale,
      isPlayer ? options.playerSitter ?? 0 : sitterFromSeed(options.seed + gangId * 7919));

    let personality: 'passive' | 'normal' | 'aggressive' = 'normal';
    if (!isPlayer) {
      personality =
        options.opponents === 'random'
          ? rng.pick(['passive', 'normal', 'aggressive'] as const)
          : options.opponents;
    }

    const gang: Gang = {
      id: gangId,
      name: `The ${surnames[idx]} Gang`,
      color,
      bossId: boss.id,
      isPlayer,
      personality,
      ...(original && !isPlayer ? { aiProfile: rollOriginalProfile(options.opponents, rng) } : {}),
      cash: options.startMoney,
      teamIds: [],
      poolIds: [],
      guardPoolIds: [],
      accountantId: null,
      lawyerId: null,
      // The player's three pistols all start in the cache, to be handed out as he
      // sees fit; a computer gang's first crew starts with one of them.
      weapons: { pistol: isPlayer ? 3 : 2, shotgun: 0, rifle: 0, tommy: 0, twinPistols: 0, explosives: 0 },
      vehicles: { ...emptyVehicles(), coupe: 1 },
      offered: {},
      known: {},
      evadingTax: false,
      taxEvaded: [],
      uncoveredTax: 0,
      riskyMoney: 0,
      suspicion: 0,
      evidence: 0,
      goingStraight: false,
      runningForOffice: false,
      campaignSpend: 0,
      popularity: 0,
      goodwill: 0,
      eliminated: false,
      snitchUsedWeek: -1,
      employedPoliceIds: [],
      recruitIds: [],
      prisonerIds: [],
      knownPeople: [],
      history: [],
      lastWeekIncome: { legal: 0, illegal: 0, protection: 0, other: 0 },
      lastWeekCosts: { wages: 0, purchases: 0, upkeep: 0 },
    };
    w.gangs[gangId] = gang;

    // HQ: a street-facing commercial restaurant on a perimeter lot (never CENTRE_LOT and never an apartment block).
    const hq = originalHQs
      ? w.buildings[originalHQs[idx].hqBuildingId]
      : ensureCompactCommercialRestaurantHq(hqBlock);
    hq.ownerGangId = gangId;
    hq.isHQ = true;
    hq.frontId = null;
    hq.hidesId = null;
    hq.cover = 0;
    hq.protection = null;
    hq.knowledge[gangId] = 4;
    gang.hqBuildingId = hq.id;

    const hqCenter = w.lots[hq.lotId].center;
    boss.buildingId = hq.id;
    boss.pos = { ...hqCenter };

    // One restaurant manager, a two-person street crew, then reserves in the pool waiting at HQ.
    const hoodCount = Math.max(3, Math.min(10, options.startHoods));
    const hoods: Person[] = [];
    for (let i = 0; i < hoodCount; i++) {
      const p = createPerson(w, rng, 'hood', hqCenter, {
        quality: i === 0 ? 1.15 : 1,
        gangId,
      });
      p.payDemand = hoodPayDemand(p, 'hood');
      p.pay = p.payDemand;
      hoods.push(p);
    }

    // First hood manages the HQ restaurant.
    const manager = hoods.shift()!;
    manager.buildingId = hq.id;
    manager.pos = { ...hqCenter };
    hq.managerId = manager.id;

    // Promote the best organiser to lieutenant and build the team.
    hoods.sort(
      (a, b) =>
        b.skills.organization + b.skills.intelligence - (a.skills.organization + a.skills.intelligence),
    );
    const lt = hoods.shift()!;
    lt.role = 'lieutenant';
    lt.payDemand = hoodPayDemand(lt, 'lieutenant');
    lt.pay = lt.payDemand;

    const team: Team = {
      id: newId(w),
      gangId,
      lieutenantId: lt.id,
      name: lt.name.split(' ')[0] + "'s Crew",
      memberIds: [],
      weapons: { pistol: isPlayer ? 0 : 1, shotgun: 0, rifle: 0, tommy: 0, twinPistols: 0, explosives: 0 },
      vehicles: { ...emptyVehicles(), coupe: 1 },
      allocatedBlockIds: [],
      orderIds: [],
      timeUsed: 0,
    };
    w.teams[team.id] = team;
    gang.teamIds.push(team.id);
    lt.teamId = team.id;

    for (const h of hoods) {
      if (team.memberIds.length === 0) {
        team.memberIds.push(h.id);
        h.teamId = team.id;
      } else {
        gang.poolIds.push(h.id);
      }
    }

    // Pre-extorted businesses near the HQ.
    const extra = Math.max(0, Math.min(10, options.startBusinesses) - 1);
    const nearby = w.blocks
      .filter((b) => Math.abs(b.gx - hqBlock.gx) <= 2 && Math.abs(b.gy - hqBlock.gy) <= 2)
      .flatMap((b) => b.lotIds.map((id) => w.buildings[w.lots[id].buildingId]))
      .filter(
        (b): b is Building =>
          !!b && b.cls !== 'empty' && b.cls !== 'illegal' && b.cls !== 'municipal' && b.cls !== 'charity' &&
          b.cls !== 'residential' && !b.protection,
      );
    if (originalHQs) {
      // Business and tenement masters in the original's spiral order from the front.
      nearby.splice(0, nearby.length, ...originalStartingSites(w, originalHQs[idx]));
    } else rng.shuffle(nearby);
    startingRacketChoices.set(gangId, nearby);
    for (let i = 0; i < Math.min(extra, nearby.length); i++) {
      seedProtection(nearby[i], gangId);
    }
  });

  // All four fronts must be reserved before finalizing the starting rackets.
  // A previously selected site can become a later gang's front; a gang's own
  // front can also have been picked. Neither is an additional extorted business
  // (manual p.31). Keep valid seeded choices and the existing RNG sequence.
  for (const b of Object.values(w.buildings)) {
    if (b.ownerGangId == null || !b.protection) continue;
    const protector = b.protection.gangId;
    if (protector !== b.ownerGangId) b.knowledge[protector] = previousRacketKnowledge.get(b.id) ?? 0;
    b.protection = null;
  }
  const startingExtras = Math.max(0, Math.min(10, options.startBusinesses) - 1);
  for (const gang of Object.values(w.gangs)) {
    let remaining = startingExtras - Object.values(w.buildings).filter(b => b.protection?.gangId === gang.id).length;
    for (const b of startingRacketChoices.get(gang.id) ?? []) {
      if (remaining <= 0) break;
      if (b.ownerGangId != null || b.protection) continue;
      seedProtection(b, gang.id);
      remaining--;
    }
  }

  // Everyone starts at peace and knows it.
  for (const g of Object.values(w.gangs)) {
    for (const other of Object.values(w.gangs)) {
      if (other.id === g.id) continue;
      g.offered[other.id] = 'peace';
      g.known[other.id] = 'peace';
    }
  }
  // Except that in the original city a computer gang opens toward the player
  // at the stance of its starting hostility (0x6CBE10), and the player sees it.
  if (original) for (const g of Object.values(w.gangs)) for (const other of Object.values(w.gangs)) {
    if (!g.aiProfile || !other.isPlayer) continue;
    g.offered[other.id] = other.known[g.id] = stanceOfHostility(startingHostility(g, other));
  }

  // Opinions start close to neutral; sermons, newspapers and violence move them.
  for (const p of Object.values(w.people)) {
    for (const g of Object.values(w.gangs)) p.opinion[g.id] = rng.int(-6, 6);
  }

  // The original city offers every starting member his own wage quote.
  if (original) for (const g of Object.values(w.gangs))
    for (const p of gangMembers(w, g)) if (p.role !== 'boss') originalStartingWage(p, g.id);

  if (w.cityLayout?.original) {
    const standardMetropolis = (options.cityName === LAKEHAVEN || options.cityName === PORT_CALUMET) &&
      options.tutorialId == null && options.scenarioId == null;
    const publicStorefront = (site: Building) => site.ownerGangId == null &&
      !site.protection && site.hidesId == null && ['commercial', 'industrial', 'tenement', 'charity'].includes(site.cls);

    for (const hq of Object.values(w.buildings)) {
      if (!hq.isHQ || hq.ownerGangId == null) continue;
      const sites = w.blocks[hq.blockId].lotIds.map((id) => w.buildings[w.lots[id].buildingId]);
      const familiar = sites.filter(publicStorefront);
      if (standardMetropolis && w.gangs[hq.ownerGangId].isPlayer && !familiar.length) {
        // An original row-house HQ can occupy the only shop on its block.
        // Keep a daytime corner shop public for the opening orders.
        const corner = sites.find((site) => site.typeId === 'residence' && site.ownerGangId == null && !site.protection);
        if (corner) {
          corner.typeId = 'drugStore';
          corner.cls = 'commercial';
          corner.originalKind = originalKindByName('Drug Store');
          const shopRng = new Rng(hash32(options.seed ^ corner.id));
          const owner = createPerson(w, shopRng, 'owner', w.lots[corner.lotId].center, { buildingId: corner.id });
          for (const gang of Object.values(w.gangs)) owner.opinion[gang.id] = shopRng.int(-6, 6);
          corner.ownerPersonId = owner.id;
          familiar.push(corner);
        }
      }
      for (const site of familiar) {
        site.knowledge[hq.ownerGangId] = Math.max(site.knowledge[hq.ownerGangId] ?? 0, 2);
      }
    }
  }

  ensureGangDoctrines(w);
  forgetEntityLists(w);
  assignNeighborhoodHomes(w);
  ensurePoliceFleet(w, true);
  ensureVipFleet(w, (world, person) => homeFor(world, person));
  w.rngState = rng.state;
  if (options.mode === 'territory') validateTerritoryTarget(options, potentialTerritoryCapacity(w));
  forgetEntityLists(w);
  return { world: w, rng };
}
