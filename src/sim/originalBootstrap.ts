/**
 * Gang headquarters and starting businesses in the original 40 × 32 city.
 * Every gang's HQ is placed in a street-facing 2-lot commercial `restaurant`
 * on an 8-slot commercial block in that gang's quadrant (never on `CENTRE_LOT`
 * and never inside a pure residential/apartment block), leaving the other
 * businesses on the block independent.
 */
import { seedOriginalOwnerAttitudes } from './attitudes';
import { blockRect, lotRect } from './cityLayout';
import { CELL } from './constants';
import { BUILDING_BY_ID } from './data/buildings';
import { ORIGINAL_ECONOMICS } from './data/originalEconomics';
import { OriginalRng } from './originalCityGen';
import { isPureApartmentBlock } from './premises';
import { recruitQuota } from './recruitPool';
import type { Block, Building, ID, Lot, Person, WorldState } from './types';

export interface FineCell { cls: number; building: Building; master: boolean; civicSub?: number }
export interface OriginalHeadquarters {
  blockId: ID;
  hqBuildingId: ID;
  /** Kept as an alias of `hqBuildingId` for attitude/spiral callers. */
  frontBuildingId: ID;
  fx: number;
  fy: number;
  fallback: boolean;
}

const HANGOUT_KINDS = new Set([57, 91, 124]); // Gym, Pool hall, Docks
const EMPLOYMENT_EXCHANGE = 45;               // civic content; its cells are civic sub-code 2
const RESTAURANT_KIND = ORIGINAL_ECONOMICS.find(r => r.name === 'Restaurant')?.index ?? 96;
const CENTRE_CELL = 4;

const COLLINEAR_PAIRS: readonly (readonly [number, number, NonNullable<Lot['facing']>])[] = [
  [0, 1, 'north'],
  [1, 2, 'north'],
  [6, 7, 'south'],
  [7, 8, 'south'],
  [0, 3, 'west'],
  [3, 6, 'west'],
  [2, 5, 'east'],
  [5, 8, 'east'],
];

function cellClass(b: Building, block: Block): number {
  if (block.layout?.use === 'civic') return 8;
  if (b.isHQ) return 2;
  if (b.typeId === 'emptyLand') return 1;
  if (b.cls === 'tenement') return 9;
  if (b.cls === 'residential') return 10;
  if (b.typeId === 'soupKitchen') return 7;
  if (b.cls === 'commercial' || b.cls === 'industrial') return 3;
  return 12;
}

function coveredCellsOfLot(block: Block, lot: Lot): number[] {
  const r = lotRect(lot), br = blockRect(block), cw = br.w / 3, ch = br.h / 3;
  const covered: number[] = [];
  for (let i = 0; i < 9; i++) {
    const cx = br.x + (i % 3 + .5) * cw, cy = br.y + (Math.floor(i / 3) + .5) * ch;
    if (cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h) covered.push(i);
  }
  if (!covered.includes(lot.index)) covered.push(lot.index);
  return covered;
}

/** The fine-cell view of our parcels: index fy * (5W) + fx. */
export function fineGrid(w: WorldState): { cells: (FineCell | undefined)[]; FW: number; FH: number } {
  const FW = w.gridW * 5, FH = w.gridH * 5, cells: (FineCell | undefined)[] = new Array(FW * FH);
  for (const block of w.blocks) {
    if (block.layout?.mergedInto != null) continue;
    const civic = block.layout?.use === 'civic';
    for (const id of block.lotIds) {
      const lot = w.lots[id], b = w.buildings[lot.buildingId];
      if (!b) continue;
      const cls = cellClass(b, block);
      if ((block.layout?.spanX ?? 1) > 1 || (block.layout?.spanY ?? 1) > 1 || lot.index > 8) {
        const fx = Math.max(0, Math.min(FW - 1, Math.floor((lot.center.x / CELL) * 5)));
        const fy = Math.max(0, Math.min(FH - 1, Math.floor((lot.center.y / CELL) * 5)));
        cells[fy * FW + fx] = { cls, building: b, master: true,
          ...(civic && block.original?.content === EMPLOYMENT_EXCHANGE ? { civicSub: 2 } : {}) };
        continue;
      }
      const covered = civic ? [0, 1, 2, 3, 4, 5, 6, 7, 8] : coveredCellsOfLot(block, lot);
      for (const i of covered) {
        const fx = block.gx * 5 + 1 + i % 3, fy = block.gy * 5 + 1 + Math.floor(i / 3);
        cells[fy * FW + fx] = { cls, building: b, master: i === lot.index,
          ...(civic && block.original?.content === EMPLOYMENT_EXCHANGE ? { civicSub: 2 } : {}) };
      }
    }
  }
  return { cells, FW, FH };
}

/** 0x60AD60: the start cell, then square rings (axis points, edge pairs, corners). */
function spiral(x: number, y: number, FW: number, FH: number, visit: (x: number, y: number) => boolean): boolean {
  if (!visit(x, y)) return true;
  for (let v = 1; ; v++) {
    if (x - v < 0 && x + v >= FW && y + v >= FH && y - v < 0) return false;
    const order: [number, number][] = [[x, y + v], [x, y - v], [x + v, y], [x - v, y]];
    for (let k = 1; k < v; k++) order.push([x + k, y + v], [x + k, y - v], [x - k, y + v], [x - k, y - v],
      [x + v, y + k], [x + v, y - k], [x - v, y + k], [x - v, y - k]);
    order.push([x + v, y + v], [x + v, y - v], [x - v, y + v], [x - v, y - v]);
    for (const [cx, cy] of order) if (!visit(cx, cy)) return true;
  }
}

/**
 * Pick or merge a 2-lot collinear commercial perimeter parcel on `block` for
 * a Gang HQ `restaurant` without disturbing scarce recruitment venues or other
 * independent shops on the block.
 */
function prepareCommercialBlockRestaurantHq(w: WorldState, block: Block): Building | null {
  const perimeterLots = block.lotIds
    .map(id => w.lots[id])
    .filter((l): l is Lot => !!l && l.index !== CENTRE_CELL && !!w.buildings[l.buildingId]);
  // Never pick a whole-block single-business building; an HQ block must leave independent neighbour businesses.
  if (perimeterLots.length < 3) return null;

  const eligible = (b: Building) =>
    b.ownerGangId == null &&
    !b.isHQ &&
    b.cls === 'commercial' &&
    !recruitQuota(b);

  // 1. Prefer an existing 2-cell merged perimeter commercial building (especially an existing restaurant).
  const doubleLots = perimeterLots
    .map(lot => ({ lot, building: w.buildings[lot.buildingId], cells: coveredCellsOfLot(block, lot), rect: lotRect(lot) }))
    .filter(x => (x.cells.length === 2 || Math.max(x.rect.w, x.rect.h) >= 20) && !x.cells.includes(CENTRE_CELL) && eligible(x.building));
  doubleLots.sort((a, b) => Number(b.building.typeId === 'restaurant') - Number(a.building.typeId === 'restaurant') || a.lot.index - b.lot.index);
  if (doubleLots[0]) {
    const hq = doubleLots[0].building;
    convertToRestaurant(hq);
    return hq;
  }

  // 2. Otherwise merge 2 adjacent collinear 1-cell commercial perimeter lots along the same street face.
  const singleByCell = new Map<number, { lot: Lot; building: Building }>();
  for (const lot of perimeterLots) {
    const b = w.buildings[lot.buildingId];
    const cells = coveredCellsOfLot(block, lot);
    if (cells.length === 1 && cells[0] !== CENTRE_CELL && eligible(b)) {
      singleByCell.set(cells[0], { lot, building: b });
    }
  }
  for (const [cA, cB, facing] of COLLINEAR_PAIRS) {
    const a = singleByCell.get(cA), b = singleByCell.get(cB);
    if (!a || !b || a.building.id === b.building.id) continue;
    const ra = lotRect(a.lot), rb = lotRect(b.lot);
    const x0 = Math.min(ra.x, rb.x), y0 = Math.min(ra.y, rb.y);
    const x1 = Math.max(ra.x + ra.w, rb.x + rb.w), y1 = Math.max(ra.y + ra.h, rb.y + rb.h);
    a.lot.bounds = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    if (a.lot.footprint) a.lot.footprint = { w: a.lot.bounds.w, h: a.lot.bounds.h };
    a.lot.center = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
    a.lot.facing = facing;
    if (a.building.ownerPersonId != null && w.people[a.building.ownerPersonId]) {
      w.people[a.building.ownerPersonId].pos = { ...a.lot.center };
    }
    // Remove absorbed second building & lot cleanly.
    if (b.building.ownerPersonId != null) delete w.people[b.building.ownerPersonId];
    delete w.buildings[b.building.id];
    delete w.lots[b.lot.id];
    block.lotIds = block.lotIds.filter(id => id !== b.lot.id);
    convertToRestaurant(a.building);
    return a.building;
  }
  return null;
}

function convertToRestaurant(b: Building): void {
  b.typeId = 'restaurant';
  b.cls = BUILDING_BY_ID.restaurant.cls;
  b.originalKind = RESTAURANT_KIND;
  b.state = 'trading';
}

/**
 * All four headquarters, gang g in quadrant g (the player, gang 0, top left),
 * each placed in a street-facing 2-lot commercial `restaurant` on a commercial block.
 */
export function placeOriginalHeadquarters(w: WorldState, seed: number, gangIds: readonly ID[] = [], opponents = 3): OriginalHeadquarters[] {
  let grid = fineGrid(w);
  const FW = grid.FW, FH = grid.FH;
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < FW && y < FH ? grid.cells[y * FW + x] : undefined;
  const rng = new OriginalRng((seed ^ 0x5eed0400) >>> 0), r = () => rng.next();
  const W = w.gridW, H = w.gridH, hw = W >> 1, hh = H >> 1;
  const quadrant = (g: number, bx: number, by: number) =>
    (g === 0 || g === 2 ? bx < hw : bx >= hw) && (g === 0 || g === 1 ? by < hh : by >= hh);
  const blockAtFine = (fx: number, fy: number) => w.blocks[Math.floor(fy / 5) * W + Math.floor(fx / 5)];
  const usedHqBlocks = new Set<ID>();
  const isCommercialHqCandidate = (b: Block | undefined, strictLv: boolean) => {
    if (!b || usedHqBlocks.has(b.id)) return false;
    if (b.layout?.use !== 'urban' || b.layout.mergedInto != null || b.district === 'industrial') return false;
    if (isPureApartmentBlock(w, b)) return false;
    const c = b.original?.content, lv = b.original?.landValue ?? 0;
    if (c == null || c < 15 || c > 18) return false;
    return !strictLv || (lv >= 0x44 && lv <= 0x88);
  };
  const result: OriginalHeadquarters[] = [];

  for (let g = 0; g < 4; g++) {
    let sx = 0, sy = 0, n = 0;
    for (let fy = 0; fy < FH; fy++) for (let fx = 0; fx < FW; fx++) {
      if (!quadrant(g, Math.floor(fx / 5), Math.floor(fy / 5))) continue;
      const c = at(fx, fy);
      const kind = c?.cls === 3 ? c.building.originalKind : undefined;
      if ((kind != null && HANGOUT_KINDS.has(kind)) || (c?.cls === 8 && c.civicSub === 2)) { sx += fx; sy += fy; n++; }
    }
    const startX = n ? Math.floor(sx / n) : (g === 0 || g === 2 ? Math.floor(FW * 0.25) : Math.floor(FW * 0.75));
    const startY = n ? Math.floor(sy / n) : (g === 0 || g === 1 ? Math.floor(FH * 0.25) : Math.floor(FH * 0.75));
    let x = startX, y = startY;
    let radius = opponents === 2 ? 50 : 20, placed = false;
    while (!placed) {
      for (let tries = 0; tries < 50 && !placed; tries++) {
        const jx = Math.max(0, Math.min(FW - 1, x + r() % (2 * radius) - radius));
        const jy = Math.max(0, Math.min(FH - 1, r() % (2 * radius) + y - radius));
        const c = at(jx, jy);
        if (c && c.cls >= 1 && c.cls <= 11) { x = jx; y = jy; placed = true; }
      }
      radius += 5;
      if (radius > FW + FH) break;
    }

    let found = null as OriginalHeadquarters | null;
    for (const strictLv of [true, false]) {
      if (found) break;
      const visitedBlocks = new Set<ID>();
      spiral(x, y, FW, FH, (cx, cy) => {
        const c = at(cx, cy);
        if (!c || c.cls !== 3) return true;
        const block = blockAtFine(cx, cy);
        if (!block || visitedBlocks.has(block.id)) return true;
        visitedBlocks.add(block.id);
        if (!quadrant(g, block.gx, block.gy) || !isCommercialHqCandidate(block, strictLv)) return true;
        const hq = prepareCommercialBlockRestaurantHq(w, block);
        if (!hq) return true;
        usedHqBlocks.add(block.id);
        const lot = w.lots[hq.lotId];
        const fx = (block.layout?.spanX ?? 1) > 1 || lot.index > 8
          ? Math.max(0, Math.min(FW - 1, Math.floor((lot.center.x / CELL) * 5)))
          : block.gx * 5 + 1 + (lot.index % 3);
        const fy = (block.layout?.spanY ?? 1) > 1 || lot.index > 8
          ? Math.max(0, Math.min(FH - 1, Math.floor((lot.center.y / CELL) * 5)))
          : block.gy * 5 + 1 + Math.floor(lot.index / 3);
        found = { blockId: block.id, hqBuildingId: hq.id, frontBuildingId: hq.id, fx, fy, fallback: !strictLv };
        return false;
      });
    }
    if (!found) throw Error(`No commercial restaurant headquarters site in quadrant ${g}.`);
    // Refresh fineGrid after parcel merge so subsequent gangs and starting rackets read exact cells.
    grid = fineGrid(w);
    result.push(found);

    if (gangIds[g] != null) {
      const owners: { owner: Person; fx: number; fy: number }[] = [];
      for (let fy = 0; fy < FH; fy++) for (let fx = 0; fx < FW; fx++) {
        const c = grid.cells[fy * FW + fx];
        if (!c?.master || c.cls < 1 || c.cls > 10 || c.building.id === found.hqBuildingId || c.building.ownerGangId != null || c.building.ownerPersonId == null) continue;
        const owner = w.people[c.building.ownerPersonId];
        if (owner) owners.push({ owner, fx, fy });
      }
      seedOriginalOwnerAttitudes([{ gangId: gangIds[g], fx: found.fx, fy: found.fy }], owners, r);
    }
  }
  return result;
}

/**
 * Starting businesses (0x657BE0): business and tenement masters in spiral order
 * from the HQ restaurant, skipping anything already held.
 */
export function originalStartingSites(w: WorldState, hq: OriginalHeadquarters, limit = 60): Building[] {
  const { cells, FW, FH } = fineGrid(w);
  const hqBlockId = w.buildings[hq.hqBuildingId]?.blockId;
  const out: Building[] = [], sameBlock: Building[] = [], seen = new Set<ID>();
  spiral(hq.fx, hq.fy, FW, FH, (x, y) => {
    if (out.length >= limit) return false;
    const c = x >= 0 && y >= 0 && x < FW && y < FH ? cells[y * FW + x] : undefined;
    if (c && c.master && (c.cls === 3 || c.cls === 9) && !seen.has(c.building.id) &&
        c.building.ownerGangId == null && !c.building.protection && !c.building.isHQ && c.building.id !== hq.hqBuildingId) {
      seen.add(c.building.id);
      if (c.building.blockId === hqBlockId) sameBlock.push(c.building);
      else out.push(c.building);
    }
    return true;
  });
  for (const b of sameBlock) {
    if (out.length >= limit) break;
    out.push(b);
  }
  return out;
}

/** Shopkeepers' starting hostility and fear toward a gang by distance from its
 * HQ in whole blocks (the tail of 0x6566A0): [hostility range, fear base]. */
export function originalAttitudeBand(blocks: number): { hostilityRange: number; fearBase: number } | null {
  const table: [number, number][] = [[50, 100], [60, 90], [70, 90], [80, 80], [90, 80], [100, 70], [100, 70],
    [110, 60], [110, 60], [120, 50], [120, 50]];
  const row = table[blocks];
  return row ? { hostilityRange: row[0], fearBase: row[1] } : null;
}
