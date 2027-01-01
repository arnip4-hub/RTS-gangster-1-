/**
 * Kingsborough — 40 × 32 1930s Manhattan / Brooklyn / Chicago metropolis generator.
 *
 * Features:
 * - 4 wide North-South Grand Avenues & 4 wide East-West Grand Avenues carrying streetcars.
 * - Stepped East-West river canal in the lower-middle city with wide avenue bridges.
 * - Vertical elevated railway + waterfront harbor dock corridor on the industrial side.
 * - 4 multi-block green city parks positioned across the four quadrants.
 * - Systematic 2×1, 3×1, and 4×1 horizontal rowblocks in residential, tenement, outer mixed,
 *   and industrial/waterfront wards with flush party-wall 10m–16m bays enclosing narrow
 *   longitudinal central courtyards.
 * - Downtown Civic & Commercial Loop with full-block landmarks and avenue-fronting shops.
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

const AVE_COLS = [8, 17, 25, 33] as const;
const AVE_ROWS = [6, 13, 21, 27] as const;
const AVE_COL_SET = new Set<number>(AVE_COLS);
const AVE_ROW_SET = new Set<number>(AVE_ROWS);
const RAIL_COL = 4;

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
 * Populate a 40 × 32 Kingsborough metropolis into `w`.
 */
export function buildKingsboroughCity(w: WorldState, rng: Rng, gangIds: ID[]): void {
  const W = w.gridW; // 40
  const H = w.gridH; // 32
  const at = (x: number, y: number) => y * W + x;

  // 1. Stepped East-West river canal in the lower-middle of the city (rows 17..19).
  //    Never turns on an avenue column or rail column so every crossing is a clean straight bridge.
  const riverRow: number[] = new Array(W).fill(18);
  const step1 = 12 + (rng.int(0, 2)); // 12..14 (between aveCols 8 and 17)
  const step2 = 28 + (rng.int(0, 2)); // 28..30 (between aveCols 25 and 33)
  const dir1 = rng.chance(0.5) ? 1 : -1;
  let curRow = 18;
  for (let x = 0; x < W; x++) {
    if (x === step1) curRow = 18 + dir1;
    else if (x === step2) curRow = 18;
    riverRow[x] = curRow;
  }

  // 2. Initialize all 40 × 32 raw block cells.
  const isDowntown = (gx: number, gy: number) => gx >= 14 && gx <= 27 && gy >= 10 && gy <= 20;
  const isIndustrial = (gx: number, gy: number) =>
    gx <= 7 || (Math.abs(gy - riverRow[gx]) === 1 && (gx < 14 || gx > 27));
  const isAvenueAdjacent = (gx: number, gy: number) =>
    AVE_COL_SET.has(gx - 1) || AVE_COL_SET.has(gx + 1) || AVE_ROW_SET.has(gy - 1) || AVE_ROW_SET.has(gy + 1);

  for (let gy = 0; gy < H; gy++) {
    for (let gx = 0; gx < W; gx++) {
      const distFromCore = Math.hypot((gx - 21) / 10, (gy - 14) / 8);
      const dt = isDowntown(gx, gy);
      const ind = isIndustrial(gx, gy);
      const district: DistrictKind = dt
        ? 'downtown'
        : ind
          ? 'industrial'
          : isAvenueAdjacent(gx, gy) && distFromCore < 1.35
            ? 'commercial'
            : 'residential';

      const baseLV = dt
        ? 180 - Math.round(distFromCore * 40) + rng.int(-15, 18)
        : ind
          ? 38 + rng.int(-10, 22)
          : district === 'commercial'
            ? 115 + rng.int(-20, 25)
            : gx >= 26 && gy < 16
              ? 120 + rng.int(-15, 25) // Upper East / Brownstone ward
              : gx >= 18 && gy < 13
                ? 110 + rng.int(-15, 25) // Park-side brownstone ward
                : 48 + rng.int(-14, 34); // Working-class tenement boroughs
      const rawLV = Math.max(16, Math.min(245, baseLV));
      const lv100 = Math.max(10, Math.min(98, Math.round((rawLV / 255) * 100)));
      const squalor =
        district === 'downtown'
          ? rng.int(6, 22)
          : district === 'industrial'
            ? rng.int(44, 78)
            : lv100 >= 44
              ? rng.int(12, 32)
              : rng.int(45, 82);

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

  // 3. Carve River Canal cells (including stepped bends).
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

  // 4. Carve the 4 N-S and 4 E-W Grand Avenues (and bridges over the river).
  for (const ax of AVE_COLS) {
    for (let gy = 0; gy < H; gy++) {
      const b = w.blocks[at(ax, gy)];
      const isWater = b.layout?.use === 'water';
      const isCross = AVE_ROW_SET.has(gy);
      b.layout = { spanX: 1, spanY: 1, use: 'avenue', streetInset: 3 };
      b.original!.content = isWater ? C.BRIDGE : isCross ? C.AVENUE_CROSSING : C.AVENUE_V;
      markClaimed(ax, gy);
    }
  }
  for (const ay of AVE_ROWS) {
    for (let gx = 0; gx < W; gx++) {
      const b = w.blocks[at(gx, ay)];
      if (AVE_COL_SET.has(gx)) continue;
      b.layout = { spanX: 1, spanY: 1, use: 'avenue', streetInset: 3 };
      b.original!.content = gx === RAIL_COL ? C.RAIL_OVER_AVENUE : C.AVENUE_H;
      if (gx === RAIL_COL) b.layout.rail = true;
      markClaimed(gx, ay);
    }
  }

  // 5. Mark the vertical elevated railway column on the industrial west side.
  for (let gy = 0; gy < H; gy++) {
    const b = w.blocks[at(RAIL_COL, gy)];
    if (b.layout?.use === 'avenue') {
      b.layout.rail = true;
      b.original!.content = C.RAIL_OVER_AVENUE;
      continue;
    }
    if (b.layout?.use === 'water') {
      b.layout = { spanX: 1, spanY: 1, use: 'avenue', streetInset: 3, rail: true };
      b.original!.content = C.RAIL_BRIDGE;
      markClaimed(RAIL_COL, gy);
      continue;
    }
    b.layout!.rail = true;
    b.original!.content = C.RAIL;
  }

  // Helper to merge a rectangular block `(gx, gy, sx, sy)` cleanly.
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

  // 6. Place 4 multi-block green city parks across the four quadrants.
  const parkDefs: Array<{ gx: number; gy: number; sx: number; sy: number; name: string }> = [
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

  // 7. Place Downtown Civic & Commercial Loop landmarks + rail terminal, docks, newspapers, churches, police stations.
  const civicPlacements: Array<{
    gx: number;
    gy: number;
    sx: number;
    sy: number;
    typeId: string;
    content: number;
    district: DistrictKind;
    name?: string;
  }> = [
    // Central Civic & Commercial Loop flanking Grand Avenues 17 & 25 and Row 13
    { gx: 18, gy: 14, sx: 1, sy: 1, typeId: 'cityHall', content: C.CITY_HALL, district: 'civic', name: 'City Hall' },
    { gx: 19, gy: 14, sx: 1, sy: 1, typeId: 'courthouse', content: C.COURTHOUSE, district: 'civic', name: 'Courthouse' },
    { gx: 20, gy: 14, sx: 1, sy: 1, typeId: 'policeHQ', content: C.POLICE_HQ, district: 'civic', name: 'Police Headquarters' },
    { gx: 21, gy: 14, sx: 1, sy: 1, typeId: 'fbiHQ', content: C.FBI_HQ, district: 'civic', name: 'Federal Building' },
    { gx: 22, gy: 14, sx: 2, sy: 1, typeId: 'hospital', content: C.HOSPITAL, district: 'civic', name: 'Kingsborough General' },
    { gx: 18, gy: 12, sx: 1, sy: 1, typeId: 'departmentStore', content: C.DEPARTMENT_STORE, district: 'downtown', name: 'Grand Department Store' },
    { gx: 24, gy: 12, sx: 1, sy: 1, typeId: 'departmentStore', content: C.DEPARTMENT_STORE, district: 'downtown', name: 'Kingsborough Emporium' },
    { gx: 19, gy: 12, sx: 1, sy: 1, typeId: 'bankLarge', content: C.BANK_LARGE, district: 'downtown', name: 'First National Bank' },
    { gx: 23, gy: 12, sx: 1, sy: 1, typeId: 'hotelLarge', content: C.HOTEL_LARGE, district: 'downtown', name: 'The Grand Astoria' },
    { gx: 16, gy: 14, sx: 1, sy: 1, typeId: 'labourExchange', content: C.EMPLOYMENT, district: 'civic', name: 'Labour Exchange' },
    // Rail terminal & harbor docks along the industrial west corridor
    { gx: RAIL_COL, gy: 14, sx: 1, sy: 1, typeId: 'railroad', content: C.STATION, district: 'industrial', name: 'Kingsborough Terminal' },
    { gx: 5, gy: riverRow[5] - 1, sx: 2, sy: 1, typeId: 'docks', content: C.DOCKS, district: 'industrial', name: 'Canal Docks' },
    { gx: 2, gy: riverRow[2] + 1, sx: 1, sy: 1, typeId: 'powerPlant', content: C.POWER_PLANT, district: 'industrial', name: 'Power Plant' },
    { gx: 6, gy: riverRow[6] + 1, sx: 1, sy: 1, typeId: 'waterPlant', content: C.WATER_PLANT, district: 'industrial', name: 'Water Works' },
    // 4 Newspapers — one per quadrant
    { gx: 15, gy: 10, sx: 1, sy: 1, typeId: 'newspaper', content: C.NEWSPAPER, district: 'downtown' },
    { gx: 26, gy: 10, sx: 1, sy: 1, typeId: 'newspaper', content: C.NEWSPAPER, district: 'downtown' },
    { gx: 15, gy: 22, sx: 1, sy: 1, typeId: 'newspaper', content: C.NEWSPAPER, district: 'commercial' },
    { gx: 26, gy: 22, sx: 1, sy: 1, typeId: 'newspaper', content: C.NEWSPAPER, district: 'commercial' },
    // 2 Churches, 2 Schools, 2 Firehouses, 1 Orphanage, 4 Quadrant Police Stations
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

  // 8. Systematically merge horizontal rowblocks (2×1, 3×1, 4×1) across residential,
  //    tenement, outer mixed, and industrial/waterfront bands between Grand Avenues!
  //    Keep central downtown avenue-facing commercial corners as crisp 1×1 or 2×1 commercial blocks.
  for (let gy = 0; gy < H; gy++) {
    let gx = 0;
    while (gx < W) {
      if (claimed.has(at(gx, gy))) {
        gx++;
        continue;
      }
      // Measure contiguous unclaimed horizontal run inside the current superblock band.
      let runEnd = gx;
      while (runEnd < W && !claimed.has(at(runEnd, gy))) runEnd++;
      const runLen = runEnd - gx;

      // Determine block district role for this horizontal strip.
      let cursor = gx;
      while (cursor < runEnd) {
        const rem = runEnd - cursor;
        const cell = w.blocks[at(cursor, gy)];
        const inCoreLoop = isDowntown(cursor, gy) && gy >= 11 && gy <= 16 && cursor >= 18 && cursor <= 24;

        let span = 1;
        if (inCoreLoop) {
          // Downtown avenue-fronting commercial blocks: 1×1 or occasional 2×1.
          span = rem >= 2 && rng.chance(0.35) ? 2 : 1;
        } else if (cell.district === 'industrial' || Math.abs(gy - riverRow[cursor]) === 1) {
          // Industrial & waterfront strips: 2×1 and 3×1 blocks (never crossing railColumn).
          if (cursor === RAIL_COL) {
            span = 1;
          } else {
            let maxSpan = Math.min(3, rem);
            for (let k = 1; k < maxSpan; k++) {
              if (cursor + k === RAIL_COL) {
                maxSpan = k;
                break;
              }
            }
            span = maxSpan >= 3 && rng.chance(0.55) ? 3 : maxSpan >= 2 ? 2 : 1;
          }
        } else if (cell.district === 'commercial' && isAvenueAdjacent(cursor, gy)) {
          // Avenue-fronting commercial blocks: 1×1 or 2×1 with realistic shop bay subdivisions.
          span = rem >= 2 && rng.chance(0.45) ? 2 : 1;
        } else {
          // Manhattan / Brooklyn / Chicago residential & tenement rowblocks: 2×1, 3×1, and 4×1!
          if (rem >= 4) span = rem === 5 ? 3 : rng.chance(0.48) ? 4 : rng.chance(0.7) ? 3 : 2;
          else if (rem === 3) span = 3;
          else if (rem === 2) span = 2;
          else span = 1;
        }

        // Never merge across the rail column.
        if (cursor < RAIL_COL && cursor + span > RAIL_COL) {
          span = RAIL_COL - cursor;
        }
        // Keep at least one 1×1 commercial block per quadrant near avenues for guaranteed Gang HQ placement.
        const isPureRes = cell.district === 'residential';
        const merged = mergeRect(cursor, gy, span, 1, 'urban', {
          district: cell.district,
          content: isPureRes ? (cell.landValue >= 44 ? C.ROWHOUSE_B : C.ROWHOUSE_A) : C.MIXED,
        });
        if (!merged) {
          markClaimed(cursor, gy);
          cursor++;
        } else {
          cursor += span;
        }
      }
      void runLen;
      gx = runEnd;
    }
  }

  // 9. Populate flush perimeter lots on every active urban block!
  const pickCommercialSingle = (district: DistrictKind) => {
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

  const populateApartmentBlock = (blk: Block) => {
    const r = blockRect(blk);
    const spanX = blk.layout?.spanX ?? 1;
    const isRich = blk.landValue >= 44 && blk.squalor < 40;
    const leadType = isRich ? 'tenementRich' : blk.squalor >= 58 ? 'tenementPoor' : 'tenementMid';

    if (spanX === 1) {
      // Standard 1×1 flush perimeter courtyard apartment block (8 perimeter wings, zero gaps).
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

    // Elongated 2×1..4×1 Manhattan/Chicago rowhouse or tenement block:
    // 100% flush perimeter streetwall enclosing a narrow longitudinal East-West courtyard slit.
    const wingD = Math.min(12, r.h * 0.35);
    const slitH = r.h - wingD * 2;
    const cornerW = Math.min(14, r.w * 0.22);
    const innerW = r.w - cornerW * 2;
    const nMid = Math.max(2, Math.round(innerW / 13.5));
    const bayW = innerW / nMid;

    // Corners (0, 2, 6, 8) + West/East end-caps (3, 5)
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

    // Subdivided North & South rowhouse / tenement bays (10m–16m each, flush party-wall to party-wall)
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

  const populateCommercialBlock = (blk: Block) => {
    const r = blockRect(blk);
    const spanX = blk.layout?.spanX ?? 1;

    if (spanX === 1) {
      // Standard 1×1 commercial block: 8 flush perimeter slots with 1 (or 2) 2-lot double-frontage merges.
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

      // Centre lot empty for legacy/back-lot compatibility.
      addLot(w, blk, CENTRE_LOT, { x: r.x + cw, y: r.y + ch, w: cw, h: ch }, 'south', 'emptyLand', gangIds);
      return;
    }

    // Elongated 2×1..3×1 mixed/commercial block: proportional ~12m–15m single bays and ~24m–28m double bays.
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
      const typeId = i === 0 && rng.chance(0.45) ? 'warehouse' : rng.pick(INDUSTRIAL_TYPES);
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
    if (blk.district === 'residential') populateApartmentBlock(blk);
    else if (blk.district === 'industrial') populateIndustrialBlock(blk);
    else populateCommercialBlock(blk);
  }

  // Guarantee at least 3 tradeUnions in industrial blocks and enough recruit haunts (gym, poolHall, accountancy, lawFirm).
  const indBuildings = Object.values(w.buildings).filter(
    (b) => b.cls === 'industrial' && b.typeId !== 'docks' && b.typeId !== 'railroad' && b.typeId !== 'warehouse',
  );
  for (let i = 0; i < Math.min(3, indBuildings.length); i++) {
    const b = indBuildings[i];
    b.typeId = 'tradeUnion';
    b.cls = BUILDING_BY_ID.tradeUnion.cls;
  }

  // 10. Attach `cityLayout` with Kingsborough metadata and streetcar lines down all 8 Grand Avenues.
  w.cityLayout = {
    version: 1,
    tramLines: [],
    original: {
      layout: 3,
      metropolisLayout: 'kingsborough',
      railColumn: RAIL_COL,
      station: { x: RAIL_COL, y: 14 },
      avenues: { cols: [...AVE_COLS], rows: [...AVE_ROWS] },
      docks: { x: 5, y: riverRow[5] - 1 },
      notes: ['Kingsborough — Grand Avenues & Rowblocks (40×32)'],
    },
  };
  w.cityLayout.tramLines = originalTramLines(w);
}

/** True when a commercial building's type qualifies for double frontage. */
export function isKingsboroughDoubleType(typeId: string): boolean {
  return DOUBLE_LOT_COMMERCIAL_TYPES.has(typeId);
}
