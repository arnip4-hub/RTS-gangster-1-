/**
 * Kingsborough — 60 × 48 (or 40 × 32) 1930s Manhattan / Brooklyn / Chicago metropolis generator.
 *
 * Features:
 * - 5 wide North-South & 5 wide East-West Grand Avenues on 60 × 48 carrying streetcars.
 * - Stepped East-West river canal in the lower-middle city with wide avenue bridges.
 * - Compact dockyard & rail-depot industrial pocket by the canal (NO wall-to-wall industrial strip).
 * - Compact Downtown Civic & Commercial Loop rather than an oversized all-commercial core.
 * - Rich neighborhood mixing across all quadrants: pure apartment/brownstone rowblocks (2×1..4×1),
 *   mixed-use avenue blocks (ground-floor neighborhood shops & restaurants alongside flush residential
 *   wings), and corner commercial blocks.
 * - 4 multi-block green city parks positioned across the quadrants.
 */
import { blockRect } from './cityLayout';
import { BUILDING_BY_ID } from './data/buildings';
import { NEWSPAPER_NAMES } from './data/names';
import { ORIGINAL_ECONOMICS } from './data/originalEconomics';
import { C } from './originalCityGen';
import { DOUBLE_LOT_COMMERCIAL_TYPES } from './premises';
import type { Rng } from './rng';
import { originalTramLines } from './trams';
import type { Block, Building, DistrictKind, ID, Lot, WorldState } from './types';
import { CENTRE_LOT } from './world';

const NEW_ID = (w: WorldState): ID => w.nextId++;

const ORIGINAL_KIND_BY_TYPE: Record<string, number> = {
  restaurant: ORIGINAL_ECONOMICS.find((r) => r.name === 'Restaurant')?.index ?? 96,
  movieTheater: ORIGINAL_ECONOMICS.find((r) => r.name === 'Cinema')?.index ?? 27,
  theater: ORIGINAL_ECONOMICS.find((r) => r.name === 'Theatre')?.index ?? 107,
  hotelSmall: ORIGINAL_ECONOMICS.find((r) => r.name === 'Hotel')?.index ?? 62,
  bankSmall: ORIGINAL_ECONOMICS.find((r) => r.name === 'Bank')?.index ?? 8,
  autoShop: ORIGINAL_ECONOMICS.find((r) => r.name === 'Garage')?.index ?? 50,
  jazzClub: ORIGINAL_ECONOMICS.find((r) => r.name === 'Night Club')?.index ?? 82,
  poolHall: ORIGINAL_ECONOMICS.find((r) => r.name === 'Pool Hall')?.index ?? 91,
  gym: ORIGINAL_ECONOMICS.find((r) => r.name === 'Gym')?.index ?? 57,
  warehouse: 152,
  docks: 124,
  railroad: 123,
  newspaper: 118,
  departmentStore: 129,
  bankLarge: 128,
  hotelLarge: 130,
  cityHall: 120,
  courthouse: 121,
  policeHQ: 122,
  fbiHQ: 126,
  hospital: 125,
  school: 127,
  firehouse: 131,
  church: 132,
  orphanage: 133,
  labourExchange: 134,
  tenementPoor: 170,
  tenementMid: 170,
  tenementRich: 170,
  residence: 151,
};

const COMMERCIAL_SINGLE_TYPES = [
  'grocers',
  'butchers',
  'bakers',
  'drugStore',
  'barbers',
  'laundry',
  'tailors',
  'shoeStore',
  'hardwareStore',
  'bookStore',
  'convenienceStore',
  'cafe',
  'milkBar',
  'breakfastBar',
  'jewellers',
  'furrier',
  'pawnbroker',
  'printers',
  'plumbers',
  'gym',
  'lawFirm',
  'accountancy',
  'financeCompany',
] as const;

const NEIGHBORHOOD_SHOP_TYPES = [
  'grocers',
  'butchers',
  'bakers',
  'drugStore',
  'barbers',
  'laundry',
  'tailors',
  'shoeStore',
  'hardwareStore',
  'bookStore',
  'convenienceStore',
  'cafe',
  'milkBar',
  'breakfastBar',
  'pawnbroker',
  'gym',
] as const;

const COMMERCIAL_DOUBLE_TYPES = [
  'restaurant',
  'movieTheater',
  'theater',
  'hotelSmall',
  'bankSmall',
  'autoShop',
  'jazzClub',
  'poolHall',
] as const;

const INDUSTRIAL_TYPES = [
  'warehouse',
  'haulageCompany',
  'iceHouse',
  'garageDepot',
  'foundry',
  'mill',
  'cannery',
  'slaughterhouse',
] as const;

function makeBuildingRecord(
  w: WorldState,
  lot: Lot,
  block: Block,
  typeId: string,
  gangIds: ID[],
): Building {
  const t = BUILDING_BY_ID[typeId] ?? BUILDING_BY_ID.emptyLand;
  const knowledge: Record<ID, number> = {};
  for (const g of gangIds) knowledge[g] = 0;
  const b: Building = {
    id: NEW_ID(w),
    lotId: lot.id,
    blockId: block.id,
    typeId: t.id,
    cls: t.cls,
    state: t.cls === 'empty' ? 'empty' : 'trading',
    ownerGangId: null,
    ownerPersonId: null,
    managerId: null,
    guardIds: [],
    protection: null,
    frontId: null,
    hidesId: null,
    cover: 0,
    isHQ: false,
    fbiSuspicion: 0,
    discovered: false,
    stock: { liquor: 0, stolen: 0, counterfeit: 0 },
    knowledge,
    repairCost: 0,
    lastProfit: 0,
    ...(ORIGINAL_KIND_BY_TYPE[t.id] != null ? { originalKind: ORIGINAL_KIND_BY_TYPE[t.id] } : {}),
  };
  lot.buildingId = b.id;
  w.buildings[b.id] = b;
  return b;
}

function addLot(
  w: WorldState,
  block: Block,
  index: number,
  bounds: { x: number; y: number; w: number; h: number },
  facing: NonNullable<Lot['facing']>,
  typeId: string,
  gangIds: ID[],
): Building {
  const id = NEW_ID(w);
  const lot: Lot = {
    id,
    blockId: block.id,
    index,
    buildingId: -1,
    bounds,
    center: { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 },
    facing,
  };
  w.lots[id] = lot;
  block.lotIds.push(id);
  return makeBuildingRecord(w, lot, block, typeId, gangIds);
}

/**
 * Populate a 60 × 48 (or 40 × 32) Kingsborough metropolis into `w`.
 */
export function buildKingsboroughCity(w: WorldState, rng: Rng, gangIds: ID[]): void {
  const W = w.gridW;
  const H = w.gridH;
  const isLarge = W >= 55 && H >= 44;
  const at = (x: number, y: number) => y * W + x;

  // 1. Grand Avenues & Rail Column scaled cleanly to grid size.
  const aveCols = isLarge ? [10, 22, 31, 41, 51] : [8, 17, 25, 33];
  const aveRows = isLarge ? [8, 17, 25, 34, 41] : [6, 13, 21, 27];
  const aveColSet = new Set<number>(aveCols);
  const aveRowSet = new Set<number>(aveRows);
  const railCol = isLarge ? 5 : 4;

  // 2. Stepped East-West river canal in the lower-middle of the city.
  //    Never turns on an avenue column or rail column so every crossing is a clean straight bridge.
  const baseRiverRow = isLarge ? 29 : 18;
  const riverRow: number[] = new Array(W).fill(baseRiverRow);
  const step1 = isLarge ? 15 + rng.int(0, 3) : 12 + rng.int(0, 2);
  const step2 = isLarge ? 44 + rng.int(0, 3) : 28 + rng.int(0, 2);
  const dir1 = rng.chance(0.5) ? 1 : -1;
  let curRow = baseRiverRow;
  for (let x = 0; x < W; x++) {
    if (x === step1) curRow = baseRiverRow + dir1;
    else if (x === step2) curRow = baseRiverRow;
    riverRow[x] = curRow;
  }

  // 3. Compact Civic/Downtown Loop + Compact Dockyard Pocket (NO full-side industrial strip!).
  const coreX0 = isLarge ? 24 : 15;
  const coreX1 = isLarge ? 37 : 26;
  const coreY0 = isLarge ? 18 : 11;
  const coreY1 = isLarge ? 24 : 16;
  const coreCx = (coreX0 + coreX1) / 2;
  const coreCy = (coreY0 + coreY1) / 2;

  const isDowntown = (gx: number, gy: number) => gx >= coreX0 && gx <= coreX1 && gy >= coreY0 && gy <= coreY1;
  // Industrial is strictly a compact canal-dock pocket around `railCol` and sparse waterfront warehouse pockets.
  const isCompactDockPocket = (gx: number, gy: number) =>
    (gx >= Math.max(1, railCol - 2) && gx <= railCol + 4 && Math.abs(gy - riverRow[gx]) <= 2) ||
    (gx >= W - 8 && gx <= W - 3 && Math.abs(gy - riverRow[gx]) === 1);
  const isAvenueAdjacent = (gx: number, gy: number) =>
    aveColSet.has(gx - 1) || aveColSet.has(gx + 1) || aveRowSet.has(gy - 1) || aveRowSet.has(gy + 1);

  for (let gy = 0; gy < H; gy++) {
    for (let gx = 0; gx < W; gx++) {
      const distFromCore = Math.hypot((gx - coreCx) / (W * 0.25), (gy - coreCy) / (H * 0.25));
      const dt = isDowntown(gx, gy);
      const ind = isCompactDockPocket(gx, gy);
      // Outside the compact downtown loop, mix neighborhood commercial blocks along avenues
      // and inside wards rather than creating one massive all-shop center.
      const aveCommercial = isAvenueAdjacent(gx, gy) && rng.chance(0.42);
      const district: DistrictKind = dt
        ? 'downtown'
        : ind
          ? 'industrial'
          : aveCommercial
            ? 'commercial'
            : 'residential';

      const inBrownstoneBand =
        (gx >= Math.floor(W * 0.52) && gy < Math.floor(H * 0.5)) ||
        (gx >= Math.floor(W * 0.22) && gx <= Math.floor(W * 0.48) && gy < Math.floor(H * 0.34));
      const baseLV = dt
        ? 185 - Math.round(distFromCore * 35) + rng.int(-14, 18)
        : ind
          ? 38 + rng.int(-10, 20)
          : district === 'commercial'
            ? 112 + rng.int(-24, 28)
            : inBrownstoneBand
              ? 118 + rng.int(-16, 26)
              : 52 + rng.int(-14, 34);
      const rawLV = Math.max(16, Math.min(245, baseLV));
      const lv100 = Math.max(10, Math.min(98, Math.round((rawLV / 255) * 100)));
      const squalor =
        district === 'downtown'
          ? rng.int(6, 22)
          : district === 'industrial'
            ? rng.int(44, 76)
            : lv100 >= 44
              ? rng.int(12, 32)
              : rng.int(44, 80);

      const block: Block = {
        id: w.blocks.length,
        gx,
        gy,
        district,
        center: { x: 0, y: 0 },
        lotIds: [],
        landValue: lv100,
        squalor,
        crimeHeat: 0,
        policePresence: 0,
        layout: { spanX: 1, spanY: 1, use: 'urban', streetInset: 3 },
        original: { content: C.MIXED, landValue: rawLV },
      };
      const r = blockRect(block);
      block.center = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
      w.blocks.push(block);
    }
  }

  const claimed = new Set<number>();
  const markClaimed = (gx: number, gy: number) => claimed.add(at(gx, gy));

  // 4. Carve River Canal cells (including stepped bends).
  for (let x = 0; x < W; x++) {
    const ry = riverRow[x];
    const prevY = x > 0 ? riverRow[x - 1] : ry;
    const cellsToFlood: Array<{ y: number; content: number }> = [];
    if (ry === prevY) {
      cellsToFlood.push({ y: ry, content: C.RIVER_H });
    } else if (ry > prevY) {
      cellsToFlood.push({ y: prevY, content: C.RIVER_DOWN });
      cellsToFlood.push({ y: ry, content: C.RIVER_DOWN_CAP });
    } else {
      cellsToFlood.push({ y: prevY, content: C.RIVER_UP });
      cellsToFlood.push({ y: ry, content: C.RIVER_UP_CAP });
    }
    for (const cell of cellsToFlood) {
      const b = w.blocks[at(x, cell.y)];
      b.layout = { spanX: 1, spanY: 1, use: 'water', streetInset: 3 };
      b.original!.content = cell.content;
      b.district = 'industrial';
      markClaimed(x, cell.y);
    }
  }

  // 5. Carve Grand Avenues (and bridges over the river).
  for (const ax of aveCols) {
    for (let gy = 0; gy < H; gy++) {
      const b = w.blocks[at(ax, gy)];
      const isWater = b.layout?.use === 'water';
      const isCross = aveRowSet.has(gy);
      b.layout = { spanX: 1, spanY: 1, use: 'avenue', streetInset: 3 };
      b.original!.content = isWater ? C.BRIDGE : isCross ? C.AVENUE_CROSSING : C.AVENUE_V;
      markClaimed(ax, gy);
    }
  }
  for (const ay of aveRows) {
    for (let gx = 0; gx < W; gx++) {
      const b = w.blocks[at(gx, ay)];
      if (aveColSet.has(gx)) continue;
      b.layout = { spanX: 1, spanY: 1, use: 'avenue', streetInset: 3 };
      b.original!.content = gx === railCol ? C.RAIL_OVER_AVENUE : C.AVENUE_H;
      if (gx === railCol) b.layout.rail = true;
      markClaimed(gx, ay);
    }
  }

  // 6. Mark the vertical elevated railway column.
  for (let gy = 0; gy < H; gy++) {
    const b = w.blocks[at(railCol, gy)];
    if (b.layout?.use === 'avenue') {
      b.layout.rail = true;
      b.original!.content = C.RAIL_OVER_AVENUE;
      continue;
    }
    if (b.layout?.use === 'water') {
      b.layout = { spanX: 1, spanY: 1, use: 'avenue', streetInset: 3, rail: true };
      b.original!.content = C.RAIL_BRIDGE;
      markClaimed(railCol, gy);
      continue;
    }
    b.layout!.rail = true;
    b.original!.content = C.RAIL;
  }

  const mergeRect = (
    gx: number,
    gy: number,
    sx: number,
    sy: number,
    use: 'urban' | 'park' | 'civic',
    opts?: { name?: string; landmark?: string; district?: DistrictKind; content?: number },
  ): Block | null => {
    if (gx < 0 || gy < 0 || gx + sx > W || gy + sy > H) return null;
    for (let y = gy; y < gy + sy; y++) {
      for (let x = gx; x < gx + sx; x++) {
        if (claimed.has(at(x, y))) return null;
      }
    }
    const root = w.blocks[at(gx, gy)];
    for (let y = gy; y < gy + sy; y++) {
      for (let x = gx; x < gx + sx; x++) {
        const cell = w.blocks[at(x, y)];
        markClaimed(x, y);
        const rail = cell.layout?.rail;
        cell.layout = {
          spanX: cell === root ? sx : 1,
          spanY: cell === root ? sy : 1,
          use,
          streetInset: 3,
          ...(rail ? { rail: true } : {}),
          ...(cell === root && opts?.name ? { name: opts.name } : {}),
          ...(cell === root && opts?.landmark ? { landmark: opts.landmark } : {}),
          ...(cell !== root ? { mergedInto: root.id } : {}),
        };
        if (opts?.district) cell.district = opts.district;
        if (opts?.content != null) cell.original!.content = opts.content;
      }
    }
    const r = blockRect(root);
    root.center = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    return root;
  };

  // 7. Place 4 multi-block green city parks across the four quadrants.
  const parkDefs = isLarge
    ? [
        { gx: 14, gy: 11, sx: 3, sy: 3, name: 'Kingsborough Park' },
        { gx: 44, gy: 11, sx: 3, sy: 2, name: 'Gramercy Green' },
        { gx: 14, gy: 36, sx: 3, sy: 2, name: 'Prospect Commons' },
        { gx: 44, gy: 36, sx: 3, sy: 3, name: 'Lincoln Gardens' },
      ]
    : [
        { gx: 11, gy: 8, sx: 3, sy: 2, name: 'Kingsborough Park' },
        { gx: 28, gy: 8, sx: 2, sy: 2, name: 'Gramercy Green' },
        { gx: 11, gy: 23, sx: 2, sy: 2, name: 'Prospect Commons' },
        { gx: 28, gy: 23, sx: 3, sy: 2, name: 'Lincoln Gardens' },
      ];
  for (const pd of parkDefs) {
    mergeRect(pd.gx, pd.gy, pd.sx, pd.sy, 'park', {
      name: pd.name,
      district: 'residential',
      content: 26,
    });
  }

  // 8. Place Civic & Monumental Landmarks + Rail Terminal, Docks, Newspapers, Churches, Police Stations.
  const stationY = isLarge ? 22 : 14;
  const docksX = isLarge ? railCol + 1 : 5;
  const docksY = riverRow[docksX] - 1;

  const civicPlacements: Array<{
    gx: number;
    gy: number;
    sx: number;
    sy: number;
    typeId: string;
    content: number;
    district: DistrictKind;
    name?: string;
  }> = isLarge
    ? [
        // Civic & major landmarks distributed across distinct avenues & neighborhoods (not clustered on one street)
        { gx: 28, gy: 20, sx: 1, sy: 1, typeId: 'cityHall', content: C.CITY_HALL, district: 'civic', name: 'City Hall' },
        { gx: 35, gy: 23, sx: 1, sy: 1, typeId: 'courthouse', content: C.COURTHOUSE, district: 'civic', name: 'Courthouse' },
        { gx: 24, gy: 24, sx: 1, sy: 1, typeId: 'policeHQ', content: C.POLICE_HQ, district: 'civic', name: 'Police Headquarters' },
        { gx: 33, gy: 18, sx: 1, sy: 1, typeId: 'fbiHQ', content: C.FBI_HQ, district: 'civic', name: 'Federal Building' },
        { gx: 43, gy: 21, sx: 2, sy: 1, typeId: 'hospital', content: C.HOSPITAL, district: 'civic', name: 'Kingsborough General' },
        { gx: 30, gy: 19, sx: 1, sy: 1, typeId: 'departmentStore', content: C.DEPARTMENT_STORE, district: 'downtown', name: 'Grand Department Store' },
        { gx: 42, gy: 15, sx: 1, sy: 1, typeId: 'departmentStore', content: C.DEPARTMENT_STORE, district: 'commercial', name: 'Kingsborough Emporium' },
        { gx: 27, gy: 22, sx: 1, sy: 1, typeId: 'bankLarge', content: C.BANK_LARGE, district: 'downtown', name: 'First National Bank' },
        { gx: 37, gy: 19, sx: 1, sy: 1, typeId: 'hotelLarge', content: C.HOTEL_LARGE, district: 'downtown', name: 'The Grand Astoria' },
        { gx: 16, gy: 26, sx: 1, sy: 1, typeId: 'labourExchange', content: C.EMPLOYMENT, district: 'civic', name: 'Labour Exchange' },
        // Compact canal dockyard & rail depot
        { gx: railCol, gy: stationY, sx: 1, sy: 1, typeId: 'railroad', content: C.STATION, district: 'industrial', name: 'Kingsborough Terminal' },
        { gx: docksX, gy: docksY, sx: 2, sy: 1, typeId: 'docks', content: C.DOCKS, district: 'industrial', name: 'Canal Docks' },
        { gx: railCol - 2, gy: riverRow[railCol - 2] + 1, sx: 1, sy: 1, typeId: 'powerPlant', content: C.POWER_PLANT, district: 'industrial', name: 'Power Plant' },
        { gx: railCol + 2, gy: riverRow[railCol + 2] + 1, sx: 1, sy: 1, typeId: 'waterPlant', content: C.WATER_PLANT, district: 'industrial', name: 'Water Works' },
        // 4 Newspapers — one per quadrant
        { gx: 21, gy: 14, sx: 1, sy: 1, typeId: 'newspaper', content: C.NEWSPAPER, district: 'commercial' },
        { gx: 40, gy: 14, sx: 1, sy: 1, typeId: 'newspaper', content: C.NEWSPAPER, district: 'commercial' },
        { gx: 21, gy: 32, sx: 1, sy: 1, typeId: 'newspaper', content: C.NEWSPAPER, district: 'commercial' },
        { gx: 40, gy: 32, sx: 1, sy: 1, typeId: 'newspaper', content: C.NEWSPAPER, district: 'commercial' },
        // Churches, Schools, Firehouses, Orphanage, 4 Quadrant Police Stations
        { gx: 19, gy: 11, sx: 1, sy: 1, typeId: 'church', content: C.CHURCH_H, district: 'civic', name: 'St. Michael’s' },
        { gx: 42, gy: 37, sx: 1, sy: 1, typeId: 'church', content: C.CHURCH_H, district: 'civic', name: 'St. Jude’s' },
        { gx: 18, gy: 10, sx: 1, sy: 1, typeId: 'school', content: C.SCHOOL, district: 'civic' },
        { gx: 43, gy: 31, sx: 1, sy: 1, typeId: 'school', content: C.SCHOOL, district: 'civic' },
        { gx: 23, gy: 23, sx: 1, sy: 1, typeId: 'firehouse', content: C.FIRE_DEPT, district: 'civic' },
        { gx: 38, gy: 23, sx: 1, sy: 1, typeId: 'firehouse', content: C.FIRE_DEPT, district: 'civic' },
        { gx: 12, gy: 38, sx: 1, sy: 1, typeId: 'orphanage', content: C.ORPHANAGE, district: 'civic' },
        { gx: 11, gy: 6, sx: 1, sy: 1, typeId: 'policeStation', content: C.POLICE_HQ, district: 'civic' },
        { gx: 49, gy: 6, sx: 1, sy: 1, typeId: 'policeStation', content: C.POLICE_HQ, district: 'civic' },
        { gx: 11, gy: 43, sx: 1, sy: 1, typeId: 'policeStation', content: C.POLICE_HQ, district: 'civic' },
        { gx: 49, gy: 43, sx: 1, sy: 1, typeId: 'policeStation', content: C.POLICE_HQ, district: 'civic' },
      ]
    : [
        { gx: 18, gy: 14, sx: 1, sy: 1, typeId: 'cityHall', content: C.CITY_HALL, district: 'civic', name: 'City Hall' },
        { gx: 23, gy: 16, sx: 1, sy: 1, typeId: 'courthouse', content: C.COURTHOUSE, district: 'civic', name: 'Courthouse' },
        { gx: 16, gy: 12, sx: 1, sy: 1, typeId: 'policeHQ', content: C.POLICE_HQ, district: 'civic', name: 'Police Headquarters' },
        { gx: 22, gy: 11, sx: 1, sy: 1, typeId: 'fbiHQ', content: C.FBI_HQ, district: 'civic', name: 'Federal Building' },
        { gx: 28, gy: 14, sx: 2, sy: 1, typeId: 'hospital', content: C.HOSPITAL, district: 'civic', name: 'Kingsborough General' },
        { gx: 19, gy: 12, sx: 1, sy: 1, typeId: 'departmentStore', content: C.DEPARTMENT_STORE, district: 'downtown', name: 'Grand Department Store' },
        { gx: 27, gy: 11, sx: 1, sy: 1, typeId: 'departmentStore', content: C.DEPARTMENT_STORE, district: 'commercial', name: 'Kingsborough Emporium' },
        { gx: 20, gy: 15, sx: 1, sy: 1, typeId: 'bankLarge', content: C.BANK_LARGE, district: 'downtown', name: 'First National Bank' },
        { gx: 24, gy: 12, sx: 1, sy: 1, typeId: 'hotelLarge', content: C.HOTEL_LARGE, district: 'downtown', name: 'The Grand Astoria' },
        { gx: 11, gy: 16, sx: 1, sy: 1, typeId: 'labourExchange', content: C.EMPLOYMENT, district: 'civic', name: 'Labour Exchange' },
        { gx: railCol, gy: stationY, sx: 1, sy: 1, typeId: 'railroad', content: C.STATION, district: 'industrial', name: 'Kingsborough Terminal' },
        { gx: docksX, gy: docksY, sx: 2, sy: 1, typeId: 'docks', content: C.DOCKS, district: 'industrial', name: 'Canal Docks' },
        { gx: 2, gy: riverRow[2] + 1, sx: 1, sy: 1, typeId: 'powerPlant', content: C.POWER_PLANT, district: 'industrial', name: 'Power Plant' },
        { gx: 6, gy: riverRow[6] + 1, sx: 1, sy: 1, typeId: 'waterPlant', content: C.WATER_PLANT, district: 'industrial', name: 'Water Works' },
        { gx: 15, gy: 10, sx: 1, sy: 1, typeId: 'newspaper', content: C.NEWSPAPER, district: 'downtown' },
        { gx: 26, gy: 10, sx: 1, sy: 1, typeId: 'newspaper', content: C.NEWSPAPER, district: 'downtown' },
        { gx: 15, gy: 22, sx: 1, sy: 1, typeId: 'newspaper', content: C.NEWSPAPER, district: 'commercial' },
        { gx: 26, gy: 22, sx: 1, sy: 1, typeId: 'newspaper', content: C.NEWSPAPER, district: 'commercial' },
        { gx: 15, gy: 8, sx: 1, sy: 1, typeId: 'church', content: C.CHURCH_H, district: 'civic', name: 'St. Michael’s' },
        { gx: 26, gy: 24, sx: 1, sy: 1, typeId: 'church', content: C.CHURCH_H, district: 'civic', name: 'St. Jude’s' },
        { gx: 14, gy: 7, sx: 1, sy: 1, typeId: 'school', content: C.SCHOOL, district: 'civic' },
        { gx: 27, gy: 20, sx: 1, sy: 1, typeId: 'school', content: C.SCHOOL, district: 'civic' },
        { gx: 16, gy: 16, sx: 1, sy: 1, typeId: 'firehouse', content: C.FIRE_DEPT, district: 'civic' },
        { gx: 26, gy: 16, sx: 1, sy: 1, typeId: 'firehouse', content: C.FIRE_DEPT, district: 'civic' },
        { gx: 10, gy: 25, sx: 1, sy: 1, typeId: 'orphanage', content: C.ORPHANAGE, district: 'civic' },
        { gx: 9, gy: 4, sx: 1, sy: 1, typeId: 'policeStation', content: C.POLICE_HQ, district: 'civic' },
        { gx: 31, gy: 4, sx: 1, sy: 1, typeId: 'policeStation', content: C.POLICE_HQ, district: 'civic' },
        { gx: 9, gy: 28, sx: 1, sy: 1, typeId: 'policeStation', content: C.POLICE_HQ, district: 'civic' },
        { gx: 31, gy: 28, sx: 1, sy: 1, typeId: 'policeStation', content: C.POLICE_HQ, district: 'civic' },
      ];

  let paperIdx = 0;
  for (const cp of civicPlacements) {
    const blk = mergeRect(cp.gx, cp.gy, cp.sx, cp.sy, 'civic', {
      name: cp.name,
      landmark: cp.typeId,
      district: cp.district,
      content: cp.content,
    });
    if (!blk) continue;
    const r = blockRect(blk);
    const isDept = cp.typeId === 'departmentStore';
    const isChurch = cp.typeId === 'church';
    const bw = isDept ? r.w : isChurch ? Math.min(r.w * 0.72, 22) : r.w - 2;
    const bh = isDept ? r.h : isChurch ? Math.min(r.h * 0.68, 30) : r.h - 2;
    const bounds = {
      x: blk.center.x - bw / 2,
      y: blk.center.y - bh / 2,
      w: bw,
      h: bh,
    };
    const b = addLot(w, blk, cp.typeId === 'policeStation' ? CENTRE_LOT : 1, bounds, 'south', cp.typeId, gangIds);
    if (cp.typeId === 'newspaper') b.paperName = NEWSPAPER_NAMES[paperIdx++ % NEWSPAPER_NAMES.length];
  }

  // Track which merged urban blocks are mixed shop+apartment blocks (true Manhattan/Brooklyn avenues).
  const mixedBlockIds = new Set<ID>();

  // 9. Systematically merge horizontal rowblocks (2×1, 3×1, 4×1) across the city!
  for (let gy = 0; gy < H; gy++) {
    let gx = 0;
    while (gx < W) {
      if (claimed.has(at(gx, gy))) {
        gx++;
        continue;
      }
      let runEnd = gx;
      while (runEnd < W && !claimed.has(at(runEnd, gy))) runEnd++;

      let cursor = gx;
      while (cursor < runEnd) {
        const rem = runEnd - cursor;
        const cell = w.blocks[at(cursor, gy)];
        const inCoreLoop = isDowntown(cursor, gy);
        const touchesAve =
          aveColSet.has(cursor - 1) ||
          aveRowSet.has(gy - 1) ||
          aveRowSet.has(gy + 1);

        let span = 1;
        let role: 'apartment' | 'mixed' | 'commercial' | 'industrial' = 'apartment';

        if (cell.district === 'industrial') {
          role = 'industrial';
          if (cursor === railCol) {
            span = 1;
          } else {
            let maxSpan = Math.min(3, rem);
            for (let k = 1; k < maxSpan; k++) {
              if (cursor + k === railCol) {
                maxSpan = k;
                break;
              }
            }
            span = maxSpan >= 2 ? 2 : 1;
          }
        } else if (inCoreLoop) {
          // Compact downtown core: mix of 1×1/2×1 commercial blocks and occasional mixed residential/shop blocks.
          span = rem >= 2 && rng.chance(0.45) ? 2 : 1;
          role = span >= 2 && rng.chance(0.32) ? 'mixed' : 'commercial';
        } else if (touchesAve || cell.district === 'commercial') {
          // Avenue-fronting and neighborhood commercial zones: blend mixed shop+apartment rowblocks
          // with standalone corner commercial blocks so shops & homes interweave naturally!
          if (rem >= 3 && rng.chance(0.50)) {
            span = 3;
            role = 'mixed';
          } else if (rem >= 2 && rng.chance(0.72)) {
            span = 2;
            role = rng.chance(0.68) ? 'mixed' : 'commercial';
          } else {
            span = 1;
            role = rng.chance(0.55) ? 'commercial' : 'mixed';
          }
        } else {
          // Interior residential & tenement wards: elongated 2×1, 3×1, and 4×1 rowblocks,
          // with ~28% mixed neighborhood shop+apartment rowblocks sprinkled right among the homes!
          if (rem >= 4) span = rem === 5 ? 3 : rng.chance(0.45) ? 4 : rng.chance(0.68) ? 3 : 2;
          else if (rem === 3) span = 3;
          else if (rem === 2) span = 2;
          else span = 1;
          role = rng.chance(0.28) ? 'mixed' : 'apartment';
        }

        // Never merge across the rail column.
        if (cursor < railCol && cursor + span > railCol) {
          span = railCol - cursor;
        }
        // Keep `role` coherent if span shrunk to 1.
        const districtOut: DistrictKind =
          role === 'industrial'
            ? 'industrial'
            : role === 'apartment'
              ? 'residential'
              : inCoreLoop
                ? 'downtown'
                : 'commercial';

        const merged = mergeRect(cursor, gy, span, 1, 'urban', {
          district: districtOut,
          content: role === 'apartment' ? (cell.landValue >= 44 ? C.ROWHOUSE_B : C.ROWHOUSE_A) : C.MIXED,
        });
        if (!merged) {
          markClaimed(cursor, gy);
          cursor++;
        } else {
          if (role === 'mixed') mixedBlockIds.add(merged.id);
          cursor += span;
        }
      }
      gx = runEnd;
    }
  }

  // 10. Populate flush perimeter lots on every active urban block!
  const pickCommercialSingle = (district: DistrictKind, neighborhood = false) => {
    if (neighborhood) return rng.pick(NEIGHBORHOOD_SHOP_TYPES);
    if (district === 'downtown') {
      const dtPool = [
        'jewellers',
        'furrier',
        'tailors',
        'lawFirm',
        'accountancy',
        'financeCompany',
        'cafe',
        'drugStore',
        'bookStore',
        'barbers',
        'shoeStore',
      ];
      return rng.pick(dtPool);
    }
    return rng.pick(COMMERCIAL_SINGLE_TYPES);
  };

  const apartmentLeadType = (blk: Block) =>
    blk.landValue >= 44 && blk.squalor < 40 ? 'tenementRich' : blk.squalor >= 58 ? 'tenementPoor' : 'tenementMid';

  const populateApartmentBlock = (blk: Block) => {
    const r = blockRect(blk);
    const spanX = blk.layout?.spanX ?? 1;
    const leadType = apartmentLeadType(blk);

    if (spanX === 1) {
      const cw = r.w / 3;
      const ch = r.h / 3;
      const slots: Array<{ idx: number; c: number; row: number; facing: NonNullable<Lot['facing']> }> = [
        { idx: 0, c: 0, row: 0, facing: 'north' },
        { idx: 1, c: 1, row: 0, facing: 'north' },
        { idx: 2, c: 2, row: 0, facing: 'north' },
        { idx: 3, c: 0, row: 1, facing: 'west' },
        { idx: 5, c: 2, row: 1, facing: 'east' },
        { idx: 6, c: 0, row: 2, facing: 'south' },
        { idx: 7, c: 1, row: 2, facing: 'south' },
        { idx: 8, c: 2, row: 2, facing: 'south' },
      ];
      slots.forEach((s, i) => {
        addLot(
          w,
          blk,
          s.idx,
          { x: r.x + s.c * cw, y: r.y + s.row * ch, w: cw, h: ch },
          s.facing,
          i === 0 ? leadType : 'residence',
          gangIds,
        );
      });
      return;
    }

    // Elongated 2×1..4×1 pure apartment/brownstone block: flush perimeter streetwall + longitudinal courtyard slit.
    // Use ~25m masonry wings (glazing tiles by real metres via patchInstancedUv) to keep entity counts & saves lean.
    const wingD = Math.min(12, r.h * 0.35);
    const slitH = r.h - wingD * 2;
    const cornerW = Math.min(16, r.w * 0.24);
    const innerW = r.w - cornerW * 2;
    const nMid = Math.max(1, Math.round(innerW / 26));
    const bayW = innerW / nMid;

    addLot(w, blk, 0, { x: r.x, y: r.y, w: cornerW, h: wingD }, 'north', leadType, gangIds);
    addLot(w, blk, 2, { x: r.x + r.w - cornerW, y: r.y, w: cornerW, h: wingD }, 'north', 'residence', gangIds);
    addLot(w, blk, 6, { x: r.x, y: r.y + r.h - wingD, w: cornerW, h: wingD }, 'south', 'residence', gangIds);
    addLot(
      w,
      blk,
      8,
      { x: r.x + r.w - cornerW, y: r.y + r.h - wingD, w: cornerW, h: wingD },
      'south',
      'residence',
      gangIds,
    );
    if (slitH > 2) {
      addLot(w, blk, 3, { x: r.x, y: r.y + wingD, w: wingD, h: slitH }, 'west', 'residence', gangIds);
      addLot(w, blk, 5, { x: r.x + r.w - wingD, y: r.y + wingD, w: wingD, h: slitH }, 'east', 'residence', gangIds);
    }

    let nextIdx = 10;
    for (let i = 0; i < nMid; i++) {
      const bx = r.x + cornerW + i * bayW;
      addLot(w, blk, i === 0 ? 1 : nextIdx++, { x: bx, y: r.y, w: bayW, h: wingD }, 'north', 'residence', gangIds);
      addLot(
        w,
        blk,
        i === 0 ? 7 : nextIdx++,
        { x: bx, y: r.y + r.h - wingD, w: bayW, h: wingD },
        'south',
        'residence',
        gangIds,
      );
    }
  };

  /**
   * Mixed neighborhood block: blends corner/avenue-fronting shops & restaurants
   * seamlessly with flush brownstone/tenement apartment bays on the same block!
   */
  const populateMixedBlock = (blk: Block) => {
    const r = blockRect(blk);
    const spanX = blk.layout?.spanX ?? 1;
    const aptType = apartmentLeadType(blk);

    if (spanX === 1) {
      // 1×1 mixed corner block: 3–4 commercial storefronts on the main avenue/corner + 4–5 flush residential/tenement wings.
      const cw = r.w / 3;
      const ch = r.h / 3;
      const shopNorth = rng.chance(0.5);
      if (shopNorth) {
        addLot(w, blk, 0, { x: r.x, y: r.y, w: cw * 2, h: ch }, 'north', rng.pick(COMMERCIAL_DOUBLE_TYPES), gangIds);
        addLot(w, blk, 2, { x: r.x + cw * 2, y: r.y, w: cw, h: ch }, 'north', pickCommercialSingle(blk.district, true), gangIds);
        addLot(w, blk, 3, { x: r.x, y: r.y + ch, w: cw, h: ch }, 'west', pickCommercialSingle(blk.district, true), gangIds);
        addLot(w, blk, 5, { x: r.x + cw * 2, y: r.y + ch, w: cw, h: ch }, 'east', aptType, gangIds);
        for (let c = 0; c < 3; c++) {
          addLot(w, blk, 6 + c, { x: r.x + c * cw, y: r.y + ch * 2, w: cw, h: ch }, 'south', 'residence', gangIds);
        }
      } else {
        for (let c = 0; c < 3; c++) {
          addLot(w, blk, c, { x: r.x + c * cw, y: r.y, w: cw, h: ch }, 'north', c === 0 ? aptType : 'residence', gangIds);
        }
        addLot(w, blk, 3, { x: r.x, y: r.y + ch, w: cw, h: ch }, 'west', 'residence', gangIds);
        addLot(w, blk, 5, { x: r.x + cw * 2, y: r.y + ch, w: cw, h: ch }, 'east', pickCommercialSingle(blk.district, true), gangIds);
        addLot(w, blk, 6, { x: r.x, y: r.y + ch * 2, w: cw, h: ch }, 'south', pickCommercialSingle(blk.district, true), gangIds);
        addLot(w, blk, 7, { x: r.x + cw, y: r.y + ch * 2, w: cw * 2, h: ch }, 'south', rng.pick(COMMERCIAL_DOUBLE_TYPES), gangIds);
      }
      addLot(w, blk, CENTRE_LOT, { x: r.x + cw, y: r.y + ch, w: cw, h: ch }, 'south', 'emptyLand', gangIds);
      return;
    }

    // Elongated 2×1..4×1 mixed block:
    // Avenue-facing ends + corner bays host neighborhood shops/restaurants (including 1 double-bay venue),
    // while interior bays along the crosstown streets are flush apartment/brownstone wings!
    const stripD = Math.min(12.2, r.h * 0.36);
    const midH = r.h - stripD * 2;
    const totalBays = Math.max(4, Math.round(r.w / 13.5));
    const unitW = r.w / totalBays;
    let nextIdx = 10;
    let placedTenement = false;

    const fillMixedFace = (y: number, facing: 'north' | 'south', firstCorner: number, lastCorner: number, doubleAtStart: boolean) => {
      // Decide bay roles first, then coalesce adjacent residential bays into one flush wing (cutting entity bloat).
      const slots: Array<{ start: number; span: number; kind: 'doubleShop' | 'shop' | 'apt' }> = [];
      let i = 0;
      while (i < totalBays) {
        const atEnd = i === 0 || i === totalBays - 1;
        if (doubleAtStart && i === 0 && totalBays >= 4) {
          slots.push({ start: 0, span: 2, kind: 'doubleShop' });
          i += 2;
          continue;
        }
        const isShop = atEnd || rng.chance(0.28);
        if (!isShop && slots.length > 0 && slots[slots.length - 1].kind === 'apt' && slots[slots.length - 1].span < 3) {
          slots[slots.length - 1].span += 1;
        } else {
          slots.push({ start: i, span: 1, kind: isShop ? 'shop' : 'apt' });
        }
        i++;
      }
      for (const slot of slots) {
        const idx = slot.start === 0 ? firstCorner : slot.start + slot.span === totalBays ? lastCorner : nextIdx++;
        let typeId: string;
        if (slot.kind === 'doubleShop') typeId = rng.pick(COMMERCIAL_DOUBLE_TYPES);
        else if (slot.kind === 'shop') typeId = pickCommercialSingle(blk.district, true);
        else if (!placedTenement) {
          placedTenement = true;
          typeId = aptType;
        } else {
          typeId = 'residence';
        }
        addLot(w, blk, idx, { x: r.x + slot.start * unitW, y, w: unitW * slot.span, h: stripD }, facing, typeId, gangIds);
      }
    };

    const northDouble = rng.chance(0.6);
    fillMixedFace(r.y, 'north', 0, 2, northDouble);
    fillMixedFace(r.y + r.h - stripD, 'south', 6, 8, !northDouble && rng.chance(0.5));
    if (midH > 2) {
      addLot(w, blk, 3, { x: r.x, y: r.y + stripD, w: stripD, h: midH }, 'west', pickCommercialSingle(blk.district, true), gangIds);
      addLot(w, blk, 5, { x: r.x + r.w - stripD, y: r.y + stripD, w: stripD, h: midH }, 'east', rng.chance(0.55) ? pickCommercialSingle(blk.district, true) : 'residence', gangIds);
    }
  };

  const populateCommercialBlock = (blk: Block) => {
    const r = blockRect(blk);
    const spanX = blk.layout?.spanX ?? 1;

    if (spanX === 1) {
      const cw = r.w / 3;
      const ch = r.h / 3;
      const mergeNorth = rng.chance(0.65);
      const mergeSouth = rng.chance(0.35);

      if (mergeNorth) {
        const leftDouble = rng.chance(0.5);
        if (leftDouble) {
          addLot(w, blk, 0, { x: r.x, y: r.y, w: cw * 2, h: ch }, 'north', rng.pick(COMMERCIAL_DOUBLE_TYPES), gangIds);
          addLot(w, blk, 2, { x: r.x + cw * 2, y: r.y, w: cw, h: ch }, 'north', pickCommercialSingle(blk.district), gangIds);
        } else {
          addLot(w, blk, 0, { x: r.x, y: r.y, w: cw, h: ch }, 'north', pickCommercialSingle(blk.district), gangIds);
          addLot(w, blk, 1, { x: r.x + cw, y: r.y, w: cw * 2, h: ch }, 'north', rng.pick(COMMERCIAL_DOUBLE_TYPES), gangIds);
        }
      } else {
        for (let c = 0; c < 3; c++) {
          addLot(w, blk, c, { x: r.x + c * cw, y: r.y, w: cw, h: ch }, 'north', pickCommercialSingle(blk.district), gangIds);
        }
      }

      addLot(w, blk, 3, { x: r.x, y: r.y + ch, w: cw, h: ch }, 'west', pickCommercialSingle(blk.district), gangIds);
      addLot(w, blk, 5, { x: r.x + cw * 2, y: r.y + ch, w: cw, h: ch }, 'east', pickCommercialSingle(blk.district), gangIds);

      if (mergeSouth) {
        const leftDouble = rng.chance(0.5);
        if (leftDouble) {
          addLot(w, blk, 6, { x: r.x, y: r.y + ch * 2, w: cw * 2, h: ch }, 'south', rng.pick(COMMERCIAL_DOUBLE_TYPES), gangIds);
          addLot(w, blk, 8, { x: r.x + cw * 2, y: r.y + ch * 2, w: cw, h: ch }, 'south', pickCommercialSingle(blk.district), gangIds);
        } else {
          addLot(w, blk, 6, { x: r.x, y: r.y + ch * 2, w: cw, h: ch }, 'south', pickCommercialSingle(blk.district), gangIds);
          addLot(w, blk, 7, { x: r.x + cw, y: r.y + ch * 2, w: cw * 2, h: ch }, 'south', rng.pick(COMMERCIAL_DOUBLE_TYPES), gangIds);
        }
      } else {
        for (let c = 0; c < 3; c++) {
          addLot(w, blk, 6 + c, { x: r.x + c * cw, y: r.y + ch * 2, w: cw, h: ch }, 'south', pickCommercialSingle(blk.district), gangIds);
        }
      }

      addLot(w, blk, CENTRE_LOT, { x: r.x + cw, y: r.y + ch, w: cw, h: ch }, 'south', 'emptyLand', gangIds);
      return;
    }

    const stripD = Math.min(12.5, r.h * 0.37);
    const midH = r.h - stripD * 2;
    const totalBays = Math.max(4, Math.round(r.w / 13.5));
    const unitW = r.w / totalBays;
    let nextIdx = 10;

    const fillFace = (y: number, facing: 'north' | 'south', firstCorner: number, lastCorner: number) => {
      let i = 0;
      let usedDouble = false;
      while (i < totalBays) {
        const makeDouble = !usedDouble && i + 2 <= totalBays && (i === 0 ? rng.chance(0.45) : rng.chance(0.35));
        const span = makeDouble ? 2 : 1;
        if (makeDouble) usedDouble = true;
        const idx = i === 0 ? firstCorner : i + span === totalBays ? lastCorner : nextIdx++;
        const typeId = makeDouble ? rng.pick(COMMERCIAL_DOUBLE_TYPES) : pickCommercialSingle(blk.district);
        addLot(w, blk, idx, { x: r.x + i * unitW, y, w: unitW * span, h: stripD }, facing, typeId, gangIds);
        i += span;
      }
    };

    fillFace(r.y, 'north', 0, 2);
    fillFace(r.y + r.h - stripD, 'south', 6, 8);
    if (midH > 2) {
      addLot(w, blk, 3, { x: r.x, y: r.y + stripD, w: stripD, h: midH }, 'west', pickCommercialSingle(blk.district), gangIds);
      addLot(w, blk, 5, { x: r.x + r.w - stripD, y: r.y + stripD, w: stripD, h: midH }, 'east', pickCommercialSingle(blk.district), gangIds);
    }
  };

  const populateIndustrialBlock = (blk: Block) => {
    const r = blockRect(blk);
    const spanX = blk.layout?.spanX ?? 1;
    const nParcels = Math.max(1, spanX);
    const pw = r.w / nParcels;
    for (let i = 0; i < nParcels; i++) {
      const typeId = i === 0 && rng.chance(0.55) ? 'warehouse' : rng.pick(INDUSTRIAL_TYPES);
      addLot(
        w,
        blk,
        i === 0 ? 0 : i === nParcels - 1 ? 2 : 10 + i,
        { x: r.x + i * pw, y: r.y, w: pw, h: r.h },
        'south',
        typeId,
        gangIds,
      );
    }
  };

  for (const blk of w.blocks) {
    const l = blk.layout;
    if (!l || l.mergedInto != null || l.use !== 'urban') continue;
    if (mixedBlockIds.has(blk.id)) populateMixedBlock(blk);
    else if (blk.district === 'residential') populateApartmentBlock(blk);
    else if (blk.district === 'industrial') populateIndustrialBlock(blk);
    else populateCommercialBlock(blk);
  }

  // Guarantee at least 3 tradeUnions in industrial blocks.
  const indBuildings = Object.values(w.buildings).filter(
    (b) => b.cls === 'industrial' && b.typeId !== 'docks' && b.typeId !== 'railroad' && b.typeId !== 'warehouse',
  );
  for (let i = 0; i < Math.min(3, indBuildings.length); i++) {
    const b = indBuildings[i];
    b.typeId = 'tradeUnion';
    b.cls = BUILDING_BY_ID.tradeUnion.cls;
  }

  // 11. Attach `cityLayout` with Kingsborough metadata and streetcar lines down all Grand Avenues.
  w.cityLayout = {
    version: 1,
    tramLines: [],
    original: {
      layout: 3,
      metropolisLayout: 'kingsborough',
      railColumn: railCol,
      station: { x: railCol, y: stationY },
      avenues: { cols: [...aveCols], rows: [...aveRows] },
      docks: { x: docksX, y: docksY },
      notes: [`Kingsborough — Grand Avenues & Mixed Wards (${W}×${H})`],
    },
  };
  w.cityLayout.tramLines = originalTramLines(w);
}

/** True when a commercial building's type qualifies for double frontage. */
export function isKingsboroughDoubleType(typeId: string): boolean {
  return DOUBLE_LOT_COMMERCIAL_TYPES.has(typeId);
}
