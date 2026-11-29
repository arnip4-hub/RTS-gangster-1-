/**
 * Turns a Building into a description of what to draw: the stack of masses
 * that makes its silhouette, which wall material it is built from, and which
 * pieces of period dressing hang off it. Everything is derived from the
 * building's id and type, so a given site looks the same every frame.
 */

import type { Building, BuildingType, DistrictKind, Lot } from '../sim/types';
import { LOT_SIZE, type Facing } from '../sim/world';
import { STOREY_H, r01, rint } from './util';

export interface Mass {
  /** Offset from the lot centre, in metres. */
  dx: number;
  dz: number;
  /** Height of the underside above the pavement. */
  y: number;
  w: number;
  d: number;
  h: number;
  /** Draw a cornice on top of this mass. */
  cap: boolean;
}

export type BaseKind = 'shop' | 'plinth' | 'entry' | 'none';

export interface Profile {
  masses: Mass[];
  /** Index into FACADE_PALETTES. */
  facade: number;
  base: BaseKind;
  baseHeight: number;
  sign: boolean;
  awning: boolean;
  fireEscapes: number;
  sawtooth: number;
  smokestacks: number;
  silos: number;
  loadingCanopy: boolean;
  columns: number;
  pediment: boolean;
  dome: boolean;
  spire: boolean;
  waterTank: boolean;
  roof: 'flat' | 'gable' | 'hip' | 'mansard';
  roofHeight: number;
  /** Overall footprint and height, used for the pick box. */
  width: number;
  depth: number;
  height: number;
  ruin: boolean;
}

const FULL = LOT_SIZE * 0.95;

/** Which wall materials suit each class; the id picks one. */
const FACADE_BY_CLASS: Record<string, number[]> = {
  commercial: [0, 1, 2, 3, 6, 7, 8, 10],
  industrial: [1, 1, 0, 4, 6, 8, 11],
  tenement: [0, 1, 2, 4, 3, 8, 9],
  municipal: [3, 3, 2],
  charity: [3, 2],
  illegal: [1, 4],
  empty: [4],
};

export interface LotRenderContext {
  district?: DistrictKind;
  waterfront?: boolean;
  isCornerLot?: boolean;
  cornerSide?: -1 | 1;
}

const DISTRICT_FACADES: Record<DistrictKind, number[]> = {
  downtown: [3, 6, 7, 10, 2, 11],
  commercial: [0, 1, 2, 3, 7, 10, 11],
  industrial: [1, 0, 6, 7, 8, 4],
  residential: [0, 1, 2, 9],
  civic: [3, 2, 6, 8],
};
const WATERFRONT_FACADES = [9, 1, 0, 7, 4];

const LOW_INDUSTRIAL = new Set(['warehouse', 'garageDepot', 'docks', 'railroad']);
const SAWTOOTH = new Set(['warehouse', 'foundry', 'mill', 'cannery', 'garageDepot']);
const HEAVY_INDUSTRIAL = new Set(['foundry', 'mill', 'slaughterhouse', 'cannery', 'powerPlant', 'waterPlant']);
const FREIGHT_BUILDINGS = new Set(['warehouse', 'docks', 'haulageCompany', 'garageDepot']);
const LOADING_CANOPY = new Set(['warehouse', 'docks', 'haulageCompany', 'cannery', 'slaughterhouse', 'mill', 'garageDepot']);
const LARGE_SMOKESTACKS = new Set(['foundry', 'mill', 'powerPlant', 'slaughterhouse', 'cannery']);
// A tall tenement, hospital or civic institution is not automatically a tower.
const SETBACK_TYPES = new Set(['hotelLarge', 'bankLarge', 'departmentStore', 'newspaper', 'hospital', 'policeHQ', 'fbiHQ', 'hotelSmall', 'financeCompany', 'accountancy', 'lawFirm', 'radioStation']);
const CIVIC_PORTICO: Record<string, number> = { museum: 6, library: 4, usPost: 4, fbiHQ: 4 };
const PITCHED_SHOPS = new Set(['bakers', 'butchers', 'grocers', 'convenienceStore', 'shoeStore', 'tailors',
  'bookStore', 'pawnbroker', 'drugStore', 'plumbers', 'cafe', 'milkBar', 'breakfastBar', 'barbers', 'laundry', 'hardwareStore']);

// Which street a building fronts lives with the simulation, so the door men
// use (buildingDoor) and the door drawn here are on the same side.
export { lotFacing, type Facing } from '../sim/world';
export const FACING_YAW: Record<Facing, number> = { south: 0, north: Math.PI, east: Math.PI / 2, west: -Math.PI / 2 };

export function profileForLot(b: Building, t: BuildingType | undefined, lot: Lot, facing: Facing | undefined = lot.facing,
  ctx?: LotRenderContext): Profile {
  let p = profileFor(b, t);
  // Neighbouring plots in a block step through their class's wall materials,
  // so a row of shops or tenements is not one repeated facade.
  let candidates = ctx?.waterfront ? WATERFRONT_FACADES : ctx?.district ? DISTRICT_FACADES[ctx.district]
    : FACADE_BY_CLASS[b.cls === 'residential' ? 'tenement' : b.cls] ?? [];
  // Clapboard is a low residential/harbour material, not a tall apartment skin.
  if (ctx?.district === 'residential' && !ctx.waterfront && p.height > STOREY_H * 2.6)
    candidates = candidates.filter(facade => facade !== 9);
  const pal = [...new Set(candidates)];
  if (!p.ruin && pal.length > 1 && t?.special == null) p.facade = pal[(rint(lot.blockId, 77, pal.length) + lot.index) % pal.length];
  if (lot.bounds) {
    const rotated = facing === 'east' || facing === 'west';
    // Ordinary parcels scale the authored footprint, not its bounding box:
    // fitting every body to 95% erased narrow tenements and small back-lot sheds.
    // Large reserved civic grounds still have their deliberately bespoke sizing.
    const civic = b.cls !== 'illegal' && Math.max(lot.bounds.w, lot.bounds.h) > LOT_SIZE * 1.6;
    const sx = lot.footprint ? (rotated ? lot.footprint.h : lot.footprint.w) / p.width
      : (rotated ? lot.bounds.h : lot.bounds.w) / (civic ? p.width / .95 : LOT_SIZE);
    const sz = lot.footprint ? (rotated ? lot.footprint.w : lot.footprint.h) / p.depth
      : (rotated ? lot.bounds.w : lot.bounds.h) / (civic ? p.depth / .95 : LOT_SIZE);
    const sy = lot.footprint && b.cls === 'tenement' ? Math.min(1, STOREY_H * 3 / p.height) : 1;
    p = { ...p, width: p.width * sx, depth: p.depth * sz, height: p.height * sy,
      masses: p.masses.map(m => ({ ...m, dx: m.dx * sx, dz: m.dz * sz, w: m.w * sx, d: m.d * sz, y: m.y * sy, h: m.h * sy })) };
    if (p.spire && !p.ruin) {
      // A larger church needs a longer nave, not a stretched, squat bell tower.
      const nave = p.masses[0], height = p.depth > 30 ? 9 : 8;
      nave.h = height;
      const tower = p.masses[1], width = Math.min(6.5, p.width * .33);
      Object.assign(tower, { w: width, d: width, h: height * 1.65, dz: -p.depth / 2 + width / 2 });
      p.height = height; p.roofHeight = Math.min(3.2, p.width * .23);
    }
  }

  const cornerClass = b.cls === 'commercial' || b.cls === 'tenement' || ctx?.district === 'downtown';
  if (ctx?.isCornerLot && cornerClass && !p.ruin && t?.special == null && p.height >= STOREY_H * 1.55) {
    const side = ctx.cornerSide ?? (r01(b.id, 107) < .5 ? -1 : 1);
    const frontD = p.depth * .60, returnW = p.width * .42, returnD = p.depth * .46;
    const bodyH = p.height;
    p.masses = [
      { dx: 0, dz: (p.depth - frontD) / 2, y: 0, w: p.width, d: frontD, h: bodyH, cap: true },
      { dx: side * (p.width - returnW) / 2, dz: -(p.depth - returnD) / 2, y: 0,
        w: returnW, d: returnD, h: bodyH * .96, cap: true },
    ];
    if (p.height >= STOREY_H * 2.55 && (b.cls === 'commercial' || ctx.district === 'downtown')) {
      const pavilionW = p.width * .32, pavilionD = p.depth * .32;
      const pavilionH = bodyH + STOREY_H * (.8 + r01(b.id, 108) * .4);
      p.masses.push({ dx: side * (p.width - pavilionW) / 2, dz: (p.depth - pavilionD) / 2, y: 0,
        w: pavilionW, d: pavilionD, h: pavilionH, cap: p.roof === 'flat' });
      p.height = pavilionH;
    }
  }
  return p;
}

export function profileFor(b: Building, t: BuildingType | undefined): Profile {
  const id = b.id;
  const cls = b.cls;
  const special = t?.special;
  const destroyed = b.state === 'destroyed';
  const illegal = cls === 'illegal';

  // Plain row houses in the original city share the tenement brick.
  const pal = FACADE_BY_CLASS[cls === 'residential' ? 'tenement' : cls] ?? FACADE_BY_CLASS.commercial;
  const facade = special === 'church' ? 5 : pal[rint(id, 3, pal.length)];

  if (destroyed) {
    // A low perimeter shell. The renderer fills it with broken masonry;
    // a second nested rectangular wall made destroyed buildings look intact.
    const w = FULL * 0.9;
    return {
      masses: [
        { dx: 0, dz: 0, y: 0, w, d: w, h: 1.4 + r01(id, 11) * 0.8, cap: false },
      ],
      facade,
      base: 'none',
      baseHeight: 0,
      sign: false,
      awning: false,
      fireEscapes: 0,
      sawtooth: 0,
      smokestacks: 0,
      silos: 0,
      loadingCanopy: false,
      columns: 0,
      pediment: false,
      dome: false,
      spire: false,
      waterTank: false,
      roof: 'flat',
      roofHeight: 0,
      width: w,
      depth: w,
      height: 2.2,
      ruin: true,
    };
  }

  // Ordinary shops and tenements vary by a storey either way, so a street's
  // roofline steps rather than running level.
  const rowBuilding = (cls === 'commercial' || cls === 'tenement' || cls === 'residential') && !special;
  const storeys = Math.max(1, (t?.storeys ?? 2) - (cls === 'tenement' ? 1 : 0) + (rowBuilding ? rint(id, 78, 3) - 1 : 0));
  const jitter = 0.94 + r01(id, 1) * 0.16;

  let w = FULL;
  let d = FULL;
  // Keep a modest street skyline; the earlier seven/eight-storey business
  // hints overwhelmed whole neighbouring blocks at the isometric camera.
  let height = Math.min(storeys, cls === 'commercial' ? 5 : storeys) * STOREY_H * jitter;

  if (illegal) {
    // Back-lot sheds and yard buildings, tucked inside the block.
    w = FULL * 0.6;
    d = FULL * 0.52;
    height = STOREY_H * (0.9 + r01(id, 2) * 0.5);
  } else if (cls === 'tenement') {
    // Narrow frontage, deep plan, and tall.
    w = FULL * (0.6 + r01(id, 4) * 0.12);
    d = FULL * 0.94;
    height *= 1.06;
  } else if (special === 'church') {
    w = FULL * 0.62;
    d = FULL * 0.96;
    height = STOREY_H * 2.1;
  } else if (LOW_INDUSTRIAL.has(b.typeId)) {
    w = FULL * 1.0;
    d = FULL * 0.98;
    height = STOREY_H * (1.5 + r01(id, 5) * 0.5);
  } else if (cls === 'industrial') {
    w = FULL * 0.96;
    d = FULL * 0.94;
  } else if (cls === 'municipal' || cls === 'charity') {
    w = FULL * 0.94;
    d = FULL * 0.9;
  }

  // Setbacks: downtown towers step back as they rise.
  const masses: Mass[] = [];
  if (storeys >= 5 && SETBACK_TYPES.has(b.typeId)) {
    const shoulder = storeys >= 7 ? 0.54 : 0.64;
    masses.push({ dx: 0, dz: 0, y: 0, w, d, h: height * shoulder, cap: true });
    const w2 = w * 0.78;
    const d2 = d * 0.78;
    if (storeys >= 7) {
      masses.push({ dx: 0, dz: 0, y: height * shoulder, w: w2, d: d2, h: height * 0.28, cap: true });
      masses.push({
        dx: 0,
        dz: 0,
        y: height * (shoulder + 0.28),
        w: w * 0.52,
        d: d * 0.52,
        h: height * (1 - shoulder - 0.28),
        cap: true,
      });
    } else {
      masses.push({
        dx: 0,
        dz: 0,
        y: height * shoulder,
        w: w2,
        d: d2,
        h: height * (1 - shoulder),
        cap: true,
      });
    }
  } else {
    masses.push({ dx: 0, dz: 0, y: 0, w, d, h: height, cap: !illegal });
  }

  // Works complexes leave a service-yard corner between a tall production
  // hall and a lower boiler/machine return wing.
  if (HEAVY_INDUSTRIAL.has(b.typeId)) {
    const side = r01(id, 101) < .5 ? -1 : 1;
    // Keep the main hall deep enough for three longitudinal cutaway machines.
    const hallW = w * .64, hallD = d * .88, wingW = w * .36, wingD = d * .44;
    masses.length = 0;
    masses.push({ dx: -side * (w - hallW) / 2, dz: (d - hallD) / 2, y: 0,
      w: hallW, d: hallD, h: height, cap: true });
    masses.push({ dx: side * (w - wingW) / 2, dz: -(d - wingD) / 2, y: 0,
      w: wingW, d: wingD, h: height * (.55 + r01(id, 102) * .15), cap: true });
    if (r01(id, 103) < .58) {
      const bayW = w * .22, bayD = d * .18;
      masses.push({ dx: side * (w / 2 - bayW / 2), dz: d / 2 - bayD / 2, y: 0,
        w: bayW, d: bayD, h: Math.max(3.2, height * .34), cap: false });
    }
  } else if (FREIGHT_BUILDINGS.has(b.typeId)) {
    const side = r01(id, 104) < .5 ? -1 : 1;
    masses.length = 0;
    if (r01(id, 105) < .55) {
      // Twin freight halls share the public frontage but step at the rear.
      const aW = w * .52, bW = w * .46, aD = d * .92, bD = d * .78;
      masses.push({ dx: -side * (w - aW) / 2, dz: (d - aD) / 2, y: 0,
        w: aW, d: aD, h: height, cap: true });
      masses.push({ dx: side * (w - bW) / 2, dz: (d - bD) / 2, y: 0,
        w: bW, d: bD, h: height * (.86 + r01(id, 106) * .10), cap: true });
    } else {
      // An L-shaped shed frames a recessed cargo yard.
      // The longitudinal primary shed accommodates three separate storage bays.
      const shedW = w * .58, shedD = d * .86, returnW = w * .42, returnD = d * .48;
      masses.push({ dx: -side * (w - shedW) / 2, dz: (d - shedD) / 2, y: 0,
        w: shedW, d: shedD, h: height, cap: true });
      masses.push({ dx: side * (w - returnW) / 2, dz: -(d - returnD) / 2, y: 0,
        w: returnW, d: returnD, h: height * .88, cap: true });
    }
  // Courtyards: street-front bar + rear wings that extend outside masses[0].
  } else if (!illegal && !destroyed && storeys >= 3 && (cls === 'tenement' || b.typeId === 'hotelSmall' || b.typeId === 'hotelLarge')) {
    const wing = r01(id, 41);
    if (cls === 'tenement') {
      // Reshape masses[0] into a street-front bar flush with +Z
      masses[0] = { dx: 0, dz: d * .31, y: 0, w, d: d * .38, h: height, cap: true };
      if (wing < .28) {
        // L-wing extending into -Z
        const side = r01(id, 42) < .5 ? -1 : 1;
        masses.push({ dx: side * w * .22, dz: -d * .19, y: 0, w: w * .56, d: d * .62,
          h: height - .18, cap: true });
      } else if (wing < .57) {
        // U-wings
        masses.push({ dx: -w * .35, dz: -d * .19, y: 0, w: w * .30, d: d * .62, h: height - .18, cap: true });
        masses.push({ dx: w * .35, dz: -d * .19, y: 0, w: w * .30, d: d * .62, h: height - .18, cap: true });
      } else {
        // H-plan: front and rear ranges joined by a narrow spine, leaving
        // deep lightwells open on both sides.
        masses.push({ dx: 0, dz: -d * .36, y: 0, w, d: d * .28, h: height * .94, cap: true });
        masses.push({ dx: 0, dz: -d * .05, y: 0, w: w * .30, d: d * .36, h: height * .90, cap: true });
      }
      if (r01(id, 45) < .58 && height > STOREY_H * 1.3) for (const side of [-1, 1])
        masses.push({ dx: side * w * .31, dz: d * .41, y: STOREY_H, w: w * .14, d: d * .18,
          h: height - STOREY_H, cap: true });
    } else if (wing < .7) {
      masses[0] = { dx: 0, dz: d * .22, y: 0, w, d: d * .56, h: height, cap: true };
      if (wing < .45) masses.push({ dx: w * .18, dz: -d * .28, y: 0, w: w * .55, d: d * .44, h: height - .18, cap: true });
      else {
        masses.push({ dx: -w * .28, dz: -d * .28, y: 0, w: w * .28, d: d * .44, h: height - .18, cap: true });
        masses.push({ dx: w * .28, dz: -d * .28, y: 0, w: w * .28, d: d * .44, h: height - .18, cap: true });
      }
    }
  }

  // L/T shop ranges keep a continuous public storefront and a narrower rear wing.
  if (!illegal && !destroyed && cls === 'commercial' && special == null && storeys >= 2 &&
      !SETBACK_TYPES.has(b.typeId) && r01(id, 43) < .45) {
    const frontD = d * .64, rearD = d * .40, rearW = w * (.38 + r01(id, 46) * .12);
    const side = r01(id, 44) < .5 ? -1 : 1;
    masses[0] = { dx: 0, dz: (d - frontD) / 2, y: 0, w, d: frontD, h: height, cap: true };
    masses.push({ dx: r01(id, 47) < .35 ? 0 : side * (w - rearW) / 2, dz: -(d - rearD) / 2,
      y: 0, w: rearW, d: rearD, h: height * (.72 + r01(id, 48) * .12), cap: true });
  }

  // The square bell tower rises behind the entrance gable of a low nave.
  if (special === 'church') {
    const towerW = w * .56, towerD = w * .60;
    masses.push({ dx: 0, dz: -d / 2 + towerD / 2, y: 0,
      w: towerW, d: towerD, h: height * 1.23, cap: false });
  }

  const sawtooth = SAWTOOTH.has(b.typeId) ? 4 : 0;
  const roof: Profile['roof'] = sawtooth ? 'flat' : special === 'church' ? 'gable'
    : FREIGHT_BUILDINGS.has(b.typeId) && r01(id, 94) < .65 ? 'gable'
    // Houses and tenements are mostly hipped grey slate in the original's streets.
    : cls === 'tenement' || cls === 'residential' ? (r01(id, 91) < .35 ? 'hip' : r01(id, 91) < .5 ? 'gable' : r01(id, 91) < .65 ? 'mansard' : 'flat')
    : b.typeId === 'school' || b.typeId === 'orphanage' ? 'hip'
    : PITCHED_SHOPS.has(b.typeId) && storeys <= 3 && r01(id, 91) < .45 ? 'hip'
    : cls === 'commercial' && storeys <= 3 && r01(id, 92) < .25 ? 'mansard'
    : cls === 'commercial' && storeys <= 2 && r01(id, 92) < .3 ? (r01(id, 93) < .5 ? 'hip' : 'gable') : 'flat';
  const roofHeight = roof === 'flat' ? 0 : Math.min(special === 'church' ? 3.2 : 3,
    FREIGHT_BUILDINGS.has(b.typeId) ? 1.8 + r01(id, 95) * .6 : w * (special === 'church' ? .42 : .22));

  const isShop =
    cls === 'commercial' ||
    (cls === 'tenement' && r01(id, 6) < 0.4);

  // Works, civic and residential fronts retain their masonry to the pavement.
  const base: BaseKind = illegal ? 'none' : isShop ? 'shop' : 'entry';
  const baseHeight = base === 'shop' ? (storeys === 1 ? masses[0].h - .25 : Math.min(masses[0].h - .25, STOREY_H * .98))
    : base === 'entry' ? Math.min(height, 3.45) : 0;

  // Classical civic fronts carry a column portico, as in the original's streets.
  const columns =
    special === 'bank' ? 4 : special === 'cityHall' || special === 'courthouse' ? 6 : special === 'policeHQ' ? 4
    : CIVIC_PORTICO[b.typeId] ?? 0;

  return {
    masses,
    facade,
    base,
    baseHeight,
    sign: !illegal && cls !== 'tenement' && cls !== 'residential' && cls !== 'empty' && special !== 'church',
    awning: cls === 'commercial' && base === 'shop' && r01(id, 7) < 0.62,
    fireEscapes: cls === 'tenement' ? Math.min(4, Math.max(2, storeys - 1)) : 0,
    sawtooth,
    smokestacks: LARGE_SMOKESTACKS.has(b.typeId) ? (r01(id, 109) < .38 ? 2 : 1)
      : ['bakers', 'laundry'].includes(b.typeId) ? 1 : 0,
    silos: b.typeId === 'mill' || b.typeId === 'cannery' ? 3
      : ['foundry', 'waterPlant', 'garageDepot'].includes(b.typeId) ? 2 : 0,
    loadingCanopy: LOADING_CANOPY.has(b.typeId),
    columns,
    pediment: columns > 0,
    dome: special === 'cityHall' || special === 'courthouse',
    spire: special === 'church',
    waterTank: roof === 'flat' && !illegal && storeys >= 3 && storeys <= 6 && r01(id, 8) < 0.34,
    roof,
    roofHeight,
    width: w,
    depth: d,
    height,
    ruin: false,
  };
}


export type StorefrontStyle = 'classicDisplay' | 'provisionMarket' | 'artDecoGlazed' | 'cafeBistro' | 'nightlifeLobby' | 'financialStone' | 'serviceBay' | 'pawnSecured' | 'apothecarySoda' | 'luxuryBoutique' | 'poolParlor' | 'fireEngineBay' | 'hotelCanopy';

const STOREFRONT_BY_TYPE: Record<string, StorefrontStyle> = {
  bookStore: 'classicDisplay',
  grocers: 'provisionMarket', butchers: 'provisionMarket', bakers: 'provisionMarket', convenienceStore: 'provisionMarket',
  departmentStore: 'artDecoGlazed', radioStation: 'artDecoGlazed',
  cafe: 'cafeBistro', milkBar: 'cafeBistro', breakfastBar: 'cafeBistro',
  movieTheater: 'nightlifeLobby', theater: 'nightlifeLobby', jazzClub: 'nightlifeLobby', casino: 'nightlifeLobby',
  bankLarge: 'financialStone', bankSmall: 'financialStone', financeCompany: 'financialStone',
  accountancy: 'financialStone', lawFirm: 'financialStone', newspaper: 'financialStone',
  autoShop: 'serviceBay', garageDepot: 'serviceBay', haulageCompany: 'serviceBay', warehouse: 'serviceBay',
  plumbers: 'serviceBay', iceHouse: 'serviceBay', slaughterhouse: 'serviceBay', cannery: 'serviceBay',
  pawnbroker: 'pawnSecured', hardwareStore: 'pawnSecured', printers: 'pawnSecured',
  drugStore: 'apothecarySoda', barbers: 'apothecarySoda', laundry: 'apothecarySoda', healthCenter: 'apothecarySoda',
  tailors: 'luxuryBoutique', furrier: 'luxuryBoutique', jewellers: 'luxuryBoutique', shoeStore: 'luxuryBoutique', danceStudio: 'luxuryBoutique',
  poolHall: 'poolParlor', gym: 'poolParlor', massageParlor: 'poolParlor', soupKitchen: 'poolParlor', tradeUnion: 'poolParlor',
  firehouse: 'fireEngineBay',
  hotelSmall: 'hotelCanopy', hotelLarge: 'hotelCanopy', restaurant: 'hotelCanopy',
};
const ALL_STYLES: StorefrontStyle[] = ['classicDisplay', 'provisionMarket', 'artDecoGlazed', 'cafeBistro', 'nightlifeLobby', 'financialStone', 'serviceBay', 'pawnSecured', 'apothecarySoda', 'luxuryBoutique', 'poolParlor', 'fireEngineBay', 'hotelCanopy'];

/** Deterministic storefront style for a commercial building. */
export function storefrontStyle(typeId: string, id: number): StorefrontStyle {
  return STOREFRONT_BY_TYPE[typeId] ?? ALL_STYLES[id % ALL_STYLES.length];
}
