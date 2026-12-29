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
  /** Draw a cornice / parapet on top of this mass. */
  cap: boolean;
}

export type BaseKind = 'shop' | 'plinth' | 'entry' | 'none';

export interface Profile {
  masses: Mass[];
  /** Index into FACADE_PALETTES (0..19). */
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

/** Which wall materials suit each class across all 20 1930s palettes; the id picks one. */
const FACADE_BY_CLASS: Record<string, number[]> = {
  commercial: [0, 1, 2, 3, 6, 7, 8, 10, 11, 12, 14, 15, 16, 19],
  industrial: [1, 0, 4, 6, 8, 11, 12, 17, 19],
  tenement: [0, 1, 2, 3, 8, 12, 13, 15],
  municipal: [3, 2, 6, 14, 16, 18],
  charity: [3, 2, 12, 15, 18],
  illegal: [1, 4, 8, 12],
  empty: [4],
};

/** Bespoke landmark material routing across the 20-palette 1930s library. */
const BESPOKE_FACADES: Record<string, readonly number[]> = {
  school: [15, 12, 2],
  newspaper: [14, 16, 7],
  radioStation: [14, 16, 7],
  library: [18, 3],
  museum: [18, 3],
  usPost: [18, 3, 14],
  cityHall: [18, 3],
  courthouse: [18, 3],
  policeHQ: [6, 18, 14],
  policeStation: [15, 6, 12, 3],
  fbiHQ: [14, 18, 6],
  hospital: [16, 15, 2],
  orphanage: [15, 12],
  departmentStore: [16, 14, 7, 10],
  bankLarge: [18, 14, 6, 3],
  bankSmall: [18, 3, 6],
  hotelLarge: [14, 16, 15, 7],
  tenementRich: [13, 15, 3],
  foundry: [17, 8, 1],
  mill: [17, 12, 8],
  cannery: [17, 12, 19],
  warehouse: [17, 8, 12, 19, 1],
  haulageCompany: [17, 8, 1, 19],
  iceHouse: [17, 6, 8, 12],
  garageDepot: [17, 1, 8, 12],
};

export interface LotRenderContext {
  district?: DistrictKind;
  waterfront?: boolean;
  isCornerLot?: boolean;
  cornerSide?: -1 | 1;
}

const DISTRICT_FACADES: Record<DistrictKind, number[]> = {
  downtown: [3, 6, 7, 10, 2, 11],
  commercial: [0, 1, 2, 3, 7, 10, 11, 12, 14, 15, 16, 19],
  industrial: [1, 0, 6, 8, 12, 17, 19],
  residential: [0, 1, 2, 9, 12, 13, 15],
  civic: [3, 2, 6, 14, 16, 18],
};
const WATERFRONT_FACADES = [9, 1, 0, 7, 4];

const LOW_INDUSTRIAL = new Set(['garageDepot', 'docks', 'railroad']);
const TALL_TOWER_TYPES = new Set(['hotelLarge', 'bankLarge', 'departmentStore', 'office']);
const SAWTOOTH = new Set(['warehouse', 'foundry', 'mill', 'cannery', 'garageDepot', 'iceHouse']);
const HEAVY_INDUSTRIAL = new Set(['foundry', 'mill', 'slaughterhouse', 'cannery', 'powerPlant', 'waterPlant']);
export const FREIGHT_BUILDINGS = new Set(['warehouse', 'docks', 'haulageCompany', 'garageDepot', 'iceHouse']);
const LOADING_CANOPY = new Set(['warehouse', 'docks', 'haulageCompany', 'cannery', 'slaughterhouse', 'mill', 'garageDepot', 'iceHouse']);
const LARGE_SMOKESTACKS = new Set(['foundry', 'mill', 'powerPlant', 'slaughterhouse', 'cannery']);
const SETBACK_TYPES = new Set([
  'hotelLarge', 'bankLarge', 'departmentStore', 'newspaper', 'hospital',
  'policeHQ', 'fbiHQ', 'hotelSmall', 'financeCompany', 'accountancy', 'lawFirm', 'radioStation',
]);
const CIVIC_WING_LANDMARKS = new Set([
  'library', 'museum', 'usPost', 'policeHQ', 'fbiHQ', 'hospital', 'orphanage', 'publicBaths', 'labourExchange',
]);
const CIVIC_PORTICO: Record<string, number> = {
  school: 4,
  museum: 6,
  library: 4,
  usPost: 4,
  fbiHQ: 4,
  hospital: 4,
  orphanage: 4,
};
const BRICK_FACADES = new Set([0, 1, 2, 8, 12, 13, 15, 17, 19]);

// Which street a building fronts lives with the simulation, so the door men
// use (buildingDoor) and the door drawn here are on the same side.
export { lotFacing, type Facing } from '../sim/world';
export const FACING_YAW: Record<Facing, number> = { south: 0, north: Math.PI, east: Math.PI / 2, west: -Math.PI / 2 };

export function profileForLot(
  b: Building,
  t: BuildingType | undefined,
  lot: Lot,
  facing: Facing | undefined = lot.facing,
  ctx?: LotRenderContext,
): Profile {
  let p = profileFor(b, t);

  const bespoke = BESPOKE_FACADES[b.typeId];
  // Neighbouring plots in a block step through their district/class wall materials,
  // while keeping downtown/waterfront contracts exact for non-special types.
  let candidates = ctx?.waterfront
    ? WATERFRONT_FACADES
    : ctx?.district === 'downtown'
      ? DISTRICT_FACADES.downtown
      : bespoke && !ctx?.waterfront
        ? [...bespoke]
        : ctx?.district
          ? DISTRICT_FACADES[ctx.district]
          : FACADE_BY_CLASS[b.cls === 'residential' ? 'tenement' : b.cls] ?? [];
  // Clapboard is a low residential/harbour material, not a tall apartment skin.
  if (ctx?.district === 'residential' && !ctx.waterfront && p.height > STOREY_H * 2.6) {
    candidates = candidates.filter(facade => facade !== 9);
  }
  const pal = [...new Set(candidates)];
  if (!p.ruin && pal.length > 1 && t?.special == null && !BESPOKE_FACADES[b.typeId]) {
    p.facade = pal[(rint(lot.blockId, 77, pal.length) + lot.index) % pal.length];
  } else if (!p.ruin && bespoke && t?.special == null && ctx?.district !== 'downtown') {
    p.facade = bespoke[(rint(lot.blockId, 77, bespoke.length) + lot.index) % bespoke.length];
  }

  if (lot.bounds || lot.footprint) {
    const rotated = facing === 'east' || facing === 'west';
    const civic = b.cls !== 'illegal' && lot.bounds != null && Math.max(lot.bounds.w, lot.bounds.h) > LOT_SIZE * 1.6;
    const sx = lot.footprint
      ? (rotated ? lot.footprint.h : lot.footprint.w) / p.width
      : (rotated ? lot.bounds!.h : lot.bounds!.w) / (civic ? p.width / 0.95 : LOT_SIZE);
    const sz = lot.footprint
      ? (rotated ? lot.footprint.w : lot.footprint.h) / p.depth
      : (rotated ? lot.bounds!.w : lot.bounds!.h) / (civic ? p.depth / 0.95 : LOT_SIZE);

    const fittedW = p.width * sx;
    const fittedD = p.depth * sz;
    const minDim = Math.min(fittedW, fittedD);

    let sy = 1;
    if (!p.ruin && !p.spire) {
      // Downtown commercial/office blocks rise 4 to 7 storeys for a dense Loop / Midtown streetwall.
      if (ctx?.district === 'downtown' && b.cls === 'commercial') {
        const minDtH = STOREY_H * (4 + rint(b.id, 131, 4));
        if (p.height < minDtH) sy = Math.max(sy, minDtH / p.height);
      }
      if (lot.footprint) {
        if (b.cls === 'tenement') {
          const capStoreys = minDim >= 9.5 ? 6 : 5;
          sy = Math.min(sy, (STOREY_H * capStoreys) / p.height);
        }
        // Cap slenderness on narrow parcels (< 9.5m): 8m-10m row lots carry 4-5 storey walk-ups without turning into 25m needles.
        if (minDim < 9.5) {
          const maxNarrowH = Math.max(STOREY_H * 3, minDim * 2.15);
          sy = Math.min(sy, maxNarrowH / p.height);
        }
        if (b.cls === 'tenement') {
          const snappedStoreys = Math.max(3, Math.floor((p.height * sy + 1e-4) / STOREY_H));
          sy = (snappedStoreys * STOREY_H) / p.height;
        }
      }
    }

    p = {
      ...p,
      width: fittedW,
      depth: fittedD,
      height: p.height * sy,
      masses: p.masses.map(m => ({
        ...m,
        dx: m.dx * sx,
        dz: m.dz * sz,
        w: m.w * sx,
        d: m.d * sz,
        y: m.y * sy,
        h: m.h * sy,
      })),
    };

    if (p.base === 'shop' && p.masses.length > 0) {
      p.baseHeight = Math.min(p.baseHeight, p.masses[0].h - 0.25);
    } else if (p.base === 'entry') {
      p.baseHeight = Math.min(p.baseHeight, p.height);
    }

    if (p.spire && !p.ruin) {
      const nave = p.masses[0];
      const naveH = p.depth > 30 ? 11.2 : 10.2;
      nave.h = naveH;
      if (p.masses[2]) p.masses[2].h = naveH * 0.90; // cruciform transept arms
      if (p.masses[3]) p.masses[3].h = naveH * 0.78; // projecting front narthex portal
      if (p.masses[4]) p.masses[4].h = naveH * 0.80; // rear chancel / apse
      p.roofHeight = Math.min(4.1, Math.max(3.6, nave.w * 0.30));
      const tower = p.masses[1];
      const tw = Math.min(7.2, Math.min(nave.w * 0.66, p.depth * 0.32));
      const rearZ = nave.dz - nave.d / 2;
      const towerH = (naveH + p.roofHeight) * 2.0 - 12.2882;
      Object.assign(tower, { w: tw, d: tw, h: towerH, dz: rearZ + tw / 2 });
      p.height = naveH;
    }

    // Anti-Borg-Cube & wide-lot articulation: never leave a 1-mass box across large (> 21.3m) or wide (>= 20m) parcels.
    if (
      !p.ruin &&
      !p.spire &&
      !p.dome &&
      b.cls !== 'illegal' &&
      b.cls !== 'empty' &&
      p.masses.length === 1 &&
      (Math.max(p.width, p.depth) > LOT_SIZE * 1.6 || p.width >= 20)
    ) {
      const W = p.width;
      const D = p.depth;
      const H = p.height;
      if (b.cls === 'industrial' || b.typeId === 'autoShop') {
        // Industrial / automotive hall + 2-3 storey corner front office head-house.
        const side = r01(b.id, 112) < 0.5 ? -1 : 1;
        const headW = Math.min(12.5, W * 0.36);
        const headD = Math.min(12.0, D * 0.46);
        const headH = Math.max(H * 1.24, STOREY_H * 2.25);
        const hallD = D * 0.88;
        p.masses = [
          { dx: 0, dz: (D - hallD) / 2, y: 0, w: W, d: hallD, h: H, cap: true },
          { dx: side * (W / 2 - headW / 2), dz: D / 2 - headD / 2, y: 0, w: headW, d: headD, h: headH, cap: true },
          { dx: -side * (W * 0.24), dz: -D / 2 + (D * 0.36) / 2, y: 0, w: W * 0.48, d: D * 0.36, h: H * 0.88, cap: true },
        ];
        p.height = Math.max(H, headH);
      } else {
        // 12m-14m deep street-front bar + twin courtyard wings framing a lightwell.
        const frontD = Math.min(14.5, Math.max(8.5, D * 0.44));
        const wingW = Math.min(13.5, Math.max(6.0, W * 0.30));
        const wingD = Math.max(6.0, D - frontD + 1.2);
        p.masses = [
          { dx: 0, dz: D / 2 - frontD / 2, y: 0, w: W, d: frontD, h: H, cap: true },
          { dx: -W / 2 + wingW / 2, dz: -D / 2 + wingD / 2, y: 0, w: wingW, d: wingD, h: H * 0.94, cap: true },
          { dx: W / 2 - wingW / 2, dz: -D / 2 + wingD / 2, y: 0, w: wingW, d: wingD, h: H * 0.94, cap: true },
        ];
        if (H >= STOREY_H * 3) {
          const crownH = Math.max(STOREY_H, H * 0.30);
          p.masses.push({
            dx: 0,
            dz: D / 2 - frontD * 0.5,
            y: H - crownH + STOREY_H * 0.45,
            w: W * 0.48,
            d: frontD * 0.72,
            h: crownH,
            cap: true,
          });
          p.height = H + STOREY_H * 0.45;
        }
      }
    } else if (
      !p.ruin &&
      (b.cls === 'industrial' || b.typeId === 'autoShop') &&
      Math.min(p.width, p.depth) >= 24 &&
      (FREIGHT_BUILDINGS.has(b.typeId) || HEAVY_INDUSTRIAL.has(b.typeId)) &&
      t?.special == null
    ) {
      // Full-block (~32m x 32m) 1930s waterfront warehouse / factory compound (3 to 4 articulated masses):
      // twin/stepped freight-shed or factory halls + loading-dock wing + raised clerestory monitor + 3-storey corner freight office.
      const W = p.width;
      const D = p.depth;
      const H = p.height;
      const side = r01(b.id, 114) < 0.5 ? -1 : 1;
      const variant = rint(b.id, 115, 3);
      if (variant === 0) {
        // Twin parallel gable-less flat-roofed bonded warehouse halls + corner 3-storey brick freight office + clerestory monitor
        const hallAW = W * 0.54;
        const hallAD = D * 0.92;
        const hallBW = W * 0.42;
        const hallBD = D * 0.80;
        const headW = Math.min(11.2, W * 0.34);
        const headD = Math.min(10.6, D * 0.34);
        const headH = Math.max(STOREY_H * 3.1, H * 1.16);
        const monH = Math.max(1.6, H * 0.18);
        p.masses = [
          { dx: -side * (W / 2 - hallAW / 2), dz: D / 2 - hallAD / 2, y: 0, w: hallAW, d: hallAD, h: H, cap: true },
          { dx: side * (W / 2 - hallBW / 2), dz: -D / 2 + hallBD / 2, y: 0, w: hallBW, d: hallBD, h: H * 0.86, cap: true },
          { dx: side * (W / 2 - headW / 2), dz: D / 2 - headD / 2, y: 0, w: headW, d: headD, h: headH, cap: true },
          { dx: -side * (W / 2 - hallAW / 2), dz: D / 2 - hallAD * 0.52, y: H, w: hallAW * 0.46, d: hallAD * 0.64, h: monH, cap: true },
        ];
        p.height = Math.max(headH, H + monH);
      } else if (variant === 1) {
        // L-shaped mill/warehouse hall + stepped loading-dock bay + 3-storey corner head-house
        const mainW = W * 0.62;
        const mainD = D * 0.94;
        const dockW = W * 0.36;
        const dockD = D * 0.52;
        const headW = Math.min(11.0, dockW * 0.96);
        const headD = Math.min(10.8, D * 0.36);
        const headH = Math.max(STOREY_H * 3.05, H * 1.14);
        p.masses = [
          { dx: -side * (W / 2 - mainW / 2), dz: 0, y: 0, w: mainW, d: mainD, h: H, cap: true },
          { dx: side * (W / 2 - dockW / 2), dz: -D / 2 + dockD / 2, y: 0, w: dockW, d: dockD, h: H * 0.68, cap: true },
          { dx: side * (W / 2 - headW / 2), dz: D / 2 - headD / 2, y: 0, w: headW, d: headD, h: headH, cap: true },
        ];
        if (b.typeId === 'warehouse' || b.typeId === 'iceHouse' || b.typeId === 'cannery') {
          const monH = Math.max(1.7, H * 0.20);
          p.masses.push({
            dx: -side * (W / 2 - mainW / 2),
            dz: 0,
            y: H,
            w: mainW * 0.44,
            d: mainD * 0.68,
            h: monH,
            cap: true,
          });
          p.height = Math.max(headH, H + monH);
        } else {
          p.height = Math.max(H, headH);
        }
      } else {
        // U-plan freight terminal framing a truck loading apron + 3-storey corner dispatch tower
        const frontD = D * 0.46;
        const wingW = W * 0.32;
        const wingD = D * 0.50;
        const headW = Math.min(10.8, W * 0.32);
        const headD = Math.min(10.4, frontD * 0.94);
        const headH = Math.max(STOREY_H * 3.15, H * 1.18);
        p.masses = [
          { dx: 0, dz: D / 2 - frontD / 2, y: 0, w: W * 0.96, d: frontD, h: H, cap: true },
          { dx: -(W * 0.96 / 2 - wingW / 2), dz: -D / 2 + wingD / 2, y: 0, w: wingW, d: wingD, h: H * 0.88, cap: true },
          { dx: W * 0.96 / 2 - wingW / 2, dz: -D / 2 + wingD / 2, y: 0, w: wingW, d: wingD, h: H * 0.82, cap: true },
          { dx: side * (W * 0.96 / 2 - headW / 2), dz: D / 2 - headD / 2, y: 0, w: headW, d: headD, h: headH, cap: true },
        ];
        p.height = Math.max(H, headH);
      }
    } else if (
      !p.ruin &&
      (b.cls === 'industrial' || b.typeId === 'autoShop') &&
      p.width >= 20 &&
      !HEAVY_INDUSTRIAL.has(b.typeId)
    ) {
      // Wide freight / auto parcel: add a 2-3 storey corner office head-house inside the parcel envelope.
      const side = r01(b.id, 113) < 0.5 ? -1 : 1;
      const headW = Math.min(11.5, p.width * 0.32);
      const headD = Math.min(11.0, p.depth * 0.44);
      const headH = Math.max(p.height * 1.22, STOREY_H * 2.25);
      p.masses.push({
        dx: side * (p.width / 2 - headW / 2),
        dz: p.depth / 2 - headD / 2,
        y: 0,
        w: headW,
        d: headD,
        h: headH,
        cap: true,
      });
      p.height = Math.max(p.height, headH);
    }

    // Step up wide (>= 20m) low 2-storey commercial bars so one half / corner block rises to 3-4 storeys.
    if (!p.ruin && !p.spire && !p.dome && b.cls === 'commercial' && p.width >= 20 && p.height < STOREY_H * 3.5) {
      const side = r01(b.id, 132) < 0.5 ? -1 : 1;
      const upperW = p.width * 0.48;
      const m0 = p.masses[0];
      const upperD = Math.min(p.depth * 0.62, m0.d * 0.96);
      const upperH = STOREY_H * (3 + rint(b.id, 133, 2));
      p.masses.push({
        dx: side * (p.width / 2 - upperW / 2),
        dz: m0.dz + (m0.d - upperD) / 2,
        y: 0,
        w: upperW,
        d: upperD,
        h: upperH,
        cap: true,
      });
      p.height = Math.max(p.height, upperH);
    }
  }

  const cornerClass = b.cls === 'commercial' || b.cls === 'tenement' || ctx?.district === 'downtown';
  if (
    ctx?.isCornerLot &&
    cornerClass &&
    !p.ruin &&
    t?.special == null &&
    !BESPOKE_FACADES[b.typeId] &&
    p.height >= STOREY_H * 1.55
  ) {
    const side = ctx.cornerSide ?? (r01(b.id, 107) < 0.5 ? -1 : 1);
    const frontD = p.depth * 0.60, returnW = p.width * 0.42, returnD = p.depth * 0.46;
    const bodyH = b.cls === 'tenement' ? Math.round(p.height / STOREY_H) * STOREY_H : p.height;
    p.masses = [
      { dx: 0, dz: (p.depth - frontD) / 2, y: 0, w: p.width, d: frontD, h: bodyH, cap: true },
      { dx: side * (p.width - returnW) / 2, dz: -(p.depth - returnD) / 2, y: 0, w: returnW, d: returnD, h: bodyH * 0.96, cap: true },
    ];
    if (p.height >= STOREY_H * 2.55 && (b.cls === 'commercial' || (ctx.district === 'downtown' && b.cls !== 'tenement'))) {
      const pavilionW = p.width * 0.32, pavilionD = p.depth * 0.32;
      const pavilionH = bodyH + STOREY_H * (0.8 + r01(b.id, 108) * 0.4);
      p.masses.push({
        dx: side * (p.width - pavilionW) / 2,
        dz: (p.depth - pavilionD) / 2,
        y: 0,
        w: pavilionW,
        d: pavilionD,
        h: pavilionH,
        cap: p.roof === 'flat',
      });
      p.height = pavilionH;
    } else {
      p.height = bodyH;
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

  const bespoke = BESPOKE_FACADES[b.typeId];
  const pal = bespoke ?? FACADE_BY_CLASS[cls === 'residential' ? 'tenement' : cls] ?? FACADE_BY_CLASS.commercial;
  const facade = special === 'church' ? 5 : pal[rint(id, 3, pal.length)];

  if (destroyed) {
    const w = FULL * 0.9;
    return {
      masses: [{ dx: 0, dz: 0, y: 0, w, d: w, h: 1.4 + r01(id, 11) * 0.8, cap: false }],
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

  let storeys: number;
  if (b.typeId === 'newspaper' || b.typeId === 'radioStation') {
    storeys = 5 + rint(id, 78, 3); // 5..7 storeys stepped Art Deco press tower
  } else if (b.typeId === 'school') {
    storeys = 3 + rint(id, 78, 2); // 3..4 storeys courtyard school
  } else if (cls === 'commercial') {
    const baseStoreys = t?.storeys ?? 2;
    if (TALL_TOWER_TYPES.has(b.typeId) || baseStoreys >= 6) {
      storeys = Math.min(8, Math.max(6, Math.max(baseStoreys, 6 + rint(id, 78, 3)))); // 6..8 storeys
    } else if (baseStoreys >= 3 || special != null) {
      storeys = 4 + rint(id, 78, 3); // 4..6 storeys
    } else {
      const roll = r01(id, 78 + (b.typeId.charCodeAt(0) || 0) + b.typeId.length * 7);
      storeys = roll < 0.12 ? 2 : roll < 0.52 ? 3 : roll < 0.84 ? 4 : 5; // ~88% are 3..5 storeys
    }
  } else if (cls === 'tenement') {
    storeys = b.typeId === 'tenementRich'
      ? 5 + rint(id, 78, 2) // 5..6 storeys
      : 4 + rint(id, 78, 2); // 4..5 storeys
  } else if (cls === 'residential') {
    storeys = 3 + rint(id, 78, 3); // 3..5 storeys
  } else if (cls === 'municipal' || cls === 'charity') {
    storeys = Math.max(3, Math.min(5, Math.max(t?.storeys ?? 3, 3 + rint(id, 78, 3)))); // 3..5 storeys
  } else if (cls === 'industrial') {
    storeys = LOW_INDUSTRIAL.has(b.typeId) ? 2 : 3 + rint(id, 78, 2); // 3..4 lofty industrial storeys, 2 on freight depots
  } else {
    storeys = Math.max(2, t?.storeys ?? 2);
  }

  const jitter = 0.99 + r01(id, 1) * 0.08;

  let w = FULL;
  let d = FULL;
  let height = cls === 'tenement' ? storeys * STOREY_H : storeys * STOREY_H * jitter;
  if (cls === 'commercial') height = Math.max(STOREY_H * 2, height);
  else if (cls === 'tenement') height = storeys * STOREY_H;

  if (illegal) {
    // Back-lot sheds and yard buildings, tucked inside the block (< LOT_SIZE * 0.75).
    w = FULL * 0.6;
    d = FULL * 0.52;
    height = STOREY_H * (0.95 + r01(id, 2) * 0.45);
  } else if (cls === 'tenement') {
    // Narrow frontage (< LOT_SIZE * 0.75 in profileFor), deep plan, 4..6 exact integer storeys.
    w = FULL * (0.6 + r01(id, 4) * 0.12);
    d = FULL * 0.94;
  } else if (special === 'church') {
    w = FULL * 0.86;
    d = FULL * 0.96;
    height = 10.6;
  } else if (LOW_INDUSTRIAL.has(b.typeId)) {
    w = FULL * 1.0;
    d = FULL * 0.98;
    height = 7.2 + r01(id, 5) * 1.6; // 7.2m-8.8m tall 2-storey freight/depot bay
  } else if (cls === 'industrial') {
    w = FULL * 0.96;
    d = FULL * 0.94;
    height = Math.max(10.5, Math.min(14.5, storeys * 3.55 * jitter)); // 10.5m-14.5m lofty 3-4 storey works/warehouse
  } else if (cls === 'municipal' || cls === 'charity') {
    w = FULL * 0.94;
    d = FULL * 0.9;
    height = Math.max(10.5, height);
  }

  const masses: Mass[] = [];

  if (b.typeId === 'school') {
    // Symmetrical 3-to-4 storey U / H courtyard school with projecting classroom wings & forecourt.
    const wingW = w * 0.30;
    const hallW = w * 0.52;
    const hallD = d * 0.44;
    masses.push({ dx: 0, dz: d * 0.08, y: 0, w: hallW, d: hallD, h: height, cap: true });
    masses.push({ dx: -(w / 2 - wingW / 2), dz: 0, y: 0, w: wingW, d: d * 0.94, h: height * 0.94, cap: true });
    masses.push({ dx: w / 2 - wingW / 2, dz: 0, y: 0, w: wingW, d: d * 0.94, h: height * 0.94, cap: true });
    masses.push({ dx: 0, dz: -(d / 2 - (d * 0.30) / 2), y: 0, w: hallW, d: d * 0.30, h: height * 0.88, cap: true });
  } else if (b.typeId === 'newspaper' || b.typeId === 'radioStation') {
    // Stepped 5-to-7 storey Art Deco press / broadcast tower (podium + setback + editorial crown).
    const podiumH = Math.max(STOREY_H * 2, height * 0.42);
    const midH = Math.max(STOREY_H * 1.3, height * 0.30);
    const crownH = Math.max(STOREY_H * 1.15, height - podiumH - midH);
    const totalH = podiumH + midH + crownH;
    height = totalH;
    masses.push({ dx: 0, dz: 0, y: 0, w, d, h: podiumH, cap: true });
    masses.push({ dx: 0, dz: d * 0.04, y: podiumH, w: w * 0.74, d: d * 0.72, h: midH, cap: true });
    masses.push({ dx: 0, dz: d * 0.06, y: podiumH + midH, w: w * 0.46, d: d * 0.46, h: crownH, cap: true });
    masses.push({ dx: 0, dz: d * 0.08, y: podiumH, w: w * 0.24, d: d * 0.52, h: midH + crownH * 0.82, cap: true });
  } else if (special === 'cityHall' || special === 'courthouse') {
    // Preserve exact m0 dome drum envelope while articulating neoclassical side wings & rear apse.
    masses.push({ dx: 0, dz: 0, y: 0, w, d, h: height, cap: true });
    masses.push({ dx: -w * 0.34, dz: -d * 0.04, y: 0, w: w * 0.30, d: d * 0.76, h: height * 0.82, cap: true });
    masses.push({ dx: w * 0.34, dz: -d * 0.04, y: 0, w: w * 0.30, d: d * 0.76, h: height * 0.82, cap: true });
  } else if (CIVIC_WING_LANDMARKS.has(b.typeId)) {
    // Neoclassical U/H/setback civic & charity landmarks.
    const frontD = d * 0.56;
    const wingW = w * 0.30;
    const wingD = d * 0.44;
    masses.push({ dx: 0, dz: d / 2 - frontD / 2, y: 0, w, d: frontD, h: height, cap: true });
    masses.push({ dx: -(w / 2 - wingW / 2), dz: -d / 2 + wingD / 2, y: 0, w: wingW, d: wingD, h: height * 0.92, cap: true });
    masses.push({ dx: w / 2 - wingW / 2, dz: -d / 2 + wingD / 2, y: 0, w: wingW, d: wingD, h: height * 0.92, cap: true });
  } else if (storeys >= 5 && (SETBACK_TYPES.has(b.typeId) || TALL_TOWER_TYPES.has(b.typeId))) {
    const shoulder = storeys >= 6 ? 0.50 : 0.58;
    const podiumH = height * shoulder;
    masses.push({ dx: 0, dz: 0, y: 0, w, d, h: podiumH, cap: true });
    const w2 = w * 0.78;
    const d2 = d * 0.78;
    if (storeys >= 6) {
      const midH = height * 0.26;
      const crownH = Math.max(STOREY_H * 1.1, height - podiumH - midH);
      height = podiumH + midH + crownH;
      masses.push({ dx: 0, dz: 0, y: podiumH, w: w2, d: d2, h: midH, cap: true });
      masses.push({ dx: 0, dz: 0, y: podiumH + midH, w: w * 0.52, d: d * 0.52, h: crownH, cap: true });
    } else {
      const crownH = Math.max(STOREY_H * 1.1, height - podiumH);
      height = podiumH + crownH;
      masses.push({ dx: 0, dz: 0, y: podiumH, w: w2, d: d2, h: crownH, cap: true });
    }
  } else {
    masses.push({ dx: 0, dz: 0, y: 0, w, d, h: height, cap: !illegal });
  }

  // Works complexes leave a service-yard corner between a tall production hall and boiler wing.
  if (HEAVY_INDUSTRIAL.has(b.typeId)) {
    const side = r01(id, 101) < 0.5 ? -1 : 1;
    const hallW = w * 0.64, hallD = d * 0.88, wingW = w * 0.36, wingD = d * 0.44;
    masses.length = 0;
    masses.push({ dx: -side * (w - hallW) / 2, dz: (d - hallD) / 2, y: 0, w: hallW, d: hallD, h: height, cap: true });
    masses.push({
      dx: side * (w - wingW) / 2,
      dz: -(d - wingD) / 2,
      y: 0,
      w: wingW,
      d: wingD,
      h: Math.max(3.6, height * (0.58 + r01(id, 102) * 0.14)),
      cap: true,
    });
    if (r01(id, 103) < 0.58) {
      const bayW = w * 0.22, bayD = d * 0.18;
      masses.push({
        dx: side * (w / 2 - bayW / 2),
        dz: d / 2 - bayD / 2,
        y: 0,
        w: bayW,
        d: bayD,
        h: Math.max(3.4, height * 0.38),
        cap: false,
      });
    }
  } else if (FREIGHT_BUILDINGS.has(b.typeId)) {
    const side = r01(id, 104) < 0.5 ? -1 : 1;
    masses.length = 0;
    if (r01(id, 105) < 0.55) {
      const aW = w * 0.52, bW = w * 0.46, aD = d * 0.92, bD = d * 0.78;
      masses.push({ dx: -side * (w - aW) / 2, dz: (d - aD) / 2, y: 0, w: aW, d: aD, h: height, cap: true });
      masses.push({
        dx: side * (w - bW) / 2,
        dz: -(d - bD) / 2,
        y: 0,
        w: bW,
        d: bD,
        h: height * (0.86 + r01(id, 106) * 0.10),
        cap: true,
      });
    } else {
      const shedW = w * 0.58, shedD = d * 0.86, returnW = w * 0.42, returnD = d * 0.48;
      masses.push({ dx: -side * (w - shedW) / 2, dz: (d - shedD) / 2, y: 0, w: shedW, d: shedD, h: height, cap: true });
      masses.push({ dx: side * (w - returnW) / 2, dz: -(d - returnD) / 2, y: 0, w: returnW, d: returnD, h: height * 0.88, cap: true });
    }
  } else if (!illegal && !destroyed && storeys >= 3 && (cls === 'tenement' || b.typeId === 'hotelSmall' || b.typeId === 'hotelLarge')) {
    const wing = r01(id, 41);
    if (cls === 'tenement') {
      masses[0] = { dx: 0, dz: d * 0.31, y: 0, w, d: d * 0.38, h: height, cap: true };
      if (wing < 0.28) {
        const side = r01(id, 42) < 0.5 ? -1 : 1;
        masses.push({ dx: side * w * 0.22, dz: -d * 0.19, y: 0, w: w * 0.56, d: d * 0.62, h: height - 0.18, cap: true });
      } else if (wing < 0.57) {
        masses.push({ dx: -w * 0.35, dz: -d * 0.19, y: 0, w: w * 0.30, d: d * 0.62, h: height - 0.18, cap: true });
        masses.push({ dx: w * 0.35, dz: -d * 0.19, y: 0, w: w * 0.30, d: d * 0.62, h: height - 0.18, cap: true });
      } else {
        masses.push({ dx: 0, dz: -d * 0.36, y: 0, w, d: d * 0.28, h: height * 0.94, cap: true });
        masses.push({ dx: 0, dz: -d * 0.05, y: 0, w: w * 0.30, d: d * 0.36, h: height * 0.90, cap: true });
      }
      if (r01(id, 45) < 0.58 && height > STOREY_H * 1.3) {
        for (const side of [-1, 1]) {
          masses.push({
            dx: side * w * 0.31,
            dz: d * 0.41,
            y: STOREY_H,
            w: w * 0.14,
            d: d * 0.18,
            h: height - STOREY_H,
            cap: true,
          });
        }
      }
    } else if (wing < 0.7 && b.typeId !== 'hotelLarge') {
      masses[0] = { dx: 0, dz: d * 0.22, y: 0, w, d: d * 0.56, h: height, cap: true };
      if (wing < 0.45) {
        masses.push({ dx: w * 0.18, dz: -d * 0.28, y: 0, w: w * 0.55, d: d * 0.44, h: height - 0.18, cap: true });
      } else {
        masses.push({ dx: -w * 0.28, dz: -d * 0.28, y: 0, w: w * 0.28, d: d * 0.44, h: height - 0.18, cap: true });
        masses.push({ dx: w * 0.28, dz: -d * 0.28, y: 0, w: w * 0.28, d: d * 0.44, h: height - 0.18, cap: true });
      }
    }
  }

  // L/T shop ranges keep a continuous public storefront and a narrower rear wing.
  if (
    !illegal &&
    !destroyed &&
    cls === 'commercial' &&
    special == null &&
    storeys >= 2 &&
    !SETBACK_TYPES.has(b.typeId) &&
    r01(id, 43) < 0.48
  ) {
    const frontD = d * 0.64, rearD = d * 0.40, rearW = w * (0.38 + r01(id, 46) * 0.12);
    const side = r01(id, 44) < 0.5 ? -1 : 1;
    masses[0] = { dx: 0, dz: (d - frontD) / 2, y: 0, w, d: frontD, h: height, cap: true };
    masses.push({
      dx: r01(id, 47) < 0.35 ? 0 : side * (w - rearW) / 2,
      dz: -(d - rearD) / 2,
      y: 0,
      w: rearW,
      d: rearD,
      h: height * (0.72 + r01(id, 48) * 0.12),
      cap: true,
    });
  }

  // Neo-Gothic cruciform urban stone church:
  // masses[0] = nave, masses[1] = square bell tower (aligned at rear face for ornament layout contract),
  // masses[2] = perpendicular transept arms, masses[3] = projecting front narthex gable portal,
  // masses[4] = rear chancel / sanctuary shoulder.
  if (special === 'church') {
    masses.length = 0;
    const naveW = w * 0.68;
    const naveD = d * 0.90;
    const naveDz = -d / 2 + naveD / 2;
    const towerW = naveW * 0.68;
    const towerD = towerW;
    const churchRoofH = 3.2;
    const towerH = (height + churchRoofH) * 2.0 - 12.2882;
    const transW = w * 0.98;
    const transD = d * 0.30;
    const narthexW = naveW * 0.72;
    const narthexD = d * 0.18;
    const apseW = naveW * 0.84;
    const apseD = d * 0.24;
    masses.push({ dx: 0, dz: naveDz, y: 0, w: naveW, d: naveD, h: height, cap: true });
    masses.push({ dx: 0, dz: -d / 2 + towerD / 2, y: 0, w: towerW, d: towerD, h: towerH, cap: false });
    masses.push({ dx: 0, dz: -d * 0.12, y: 0, w: transW, d: transD, h: height * 0.90, cap: true });
    masses.push({ dx: 0, dz: d / 2 - narthexD / 2, y: 0, w: narthexW, d: narthexD, h: height * 0.78, cap: true });
    masses.push({ dx: 0, dz: -d / 2 + apseD / 2, y: 0, w: apseW, d: apseD, h: height * 0.80, cap: true });
  }

  const sawtooth = SAWTOOTH.has(b.typeId) ? 4 : 0;
  // 100% flat tar-and-gravel roofs across all urban residential, tenement, commercial, civic & industrial blocks;
  // ONLY churches carry pitched gable roofs.
  const roof: Profile['roof'] = sawtooth
    ? 'flat'
    : special === 'church'
      ? 'gable'
      : 'flat';
  const roofHeight = roof === 'flat' ? 0 : Math.min(3.2, w * 0.42);

  const isShop = cls === 'commercial' || (cls === 'tenement' && r01(id, 6) < 0.4);
  const base: BaseKind = illegal ? 'none' : isShop ? 'shop' : 'entry';
  const baseHeight = base === 'shop'
    ? Math.min(masses[0].h - 0.25, STOREY_H * 0.98)
    : base === 'entry'
      ? Math.min(height, 3.45)
      : 0;

  const columns =
    special === 'church' ? 2
    : special === 'bank' ? 4
    : special === 'cityHall' || special === 'courthouse' ? 6
    : special === 'policeHQ' ? 4
    : CIVIC_PORTICO[b.typeId] ?? 0;

  const commercialFireEscapes =
    cls === 'commercial' &&
    special == null &&
    storeys >= 3 &&
    BRICK_FACADES.has(facade) &&
    r01(id, 49) < 0.38
      ? Math.min(3, storeys - 1)
      : 0;

  return {
    masses,
    facade,
    base,
    baseHeight,
    sign: !illegal && cls !== 'tenement' && cls !== 'residential' && cls !== 'empty' && special !== 'church',
    awning: cls === 'commercial' && base === 'shop' && r01(id, 7) < 0.62,
    fireEscapes: cls === 'tenement' ? Math.min(4, Math.max(2, storeys - 1)) : commercialFireEscapes,
    sawtooth,
    smokestacks: LARGE_SMOKESTACKS.has(b.typeId) ? (r01(id, 109) < 0.38 ? 2 : 1)
      : ['bakers', 'laundry'].includes(b.typeId) ? 1 : 0,
    silos: b.typeId === 'mill' || b.typeId === 'cannery' ? 3
      : ['foundry', 'waterPlant', 'garageDepot'].includes(b.typeId) ? 2 : 0,
    loadingCanopy: LOADING_CANOPY.has(b.typeId),
    columns,
    pediment: columns > 0,
    dome: special === 'cityHall' || special === 'courthouse',
    spire: special === 'church',
    waterTank: roof === 'flat' && !illegal && storeys >= 3 && r01(id, 8) < 0.58,
    roof,
    roofHeight,
    width: w,
    depth: d,
    height,
    ruin: false,
  };
}

export type StorefrontStyle =
  | 'classicDisplay'
  | 'provisionMarket'
  | 'artDecoGlazed'
  | 'cafeBistro'
  | 'nightlifeLobby'
  | 'financialStone'
  | 'serviceBay'
  | 'pawnSecured'
  | 'apothecarySoda'
  | 'luxuryBoutique'
  | 'poolParlor'
  | 'fireEngineBay'
  | 'hotelCanopy';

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
const ALL_STYLES: StorefrontStyle[] = [
  'classicDisplay', 'provisionMarket', 'artDecoGlazed', 'cafeBistro', 'nightlifeLobby',
  'financialStone', 'serviceBay', 'pawnSecured', 'apothecarySoda', 'luxuryBoutique',
  'poolParlor', 'fireEngineBay', 'hotelCanopy',
];

/** Deterministic storefront style for a commercial building. */
export function storefrontStyle(typeId: string, id: number): StorefrontStyle {
  return STOREFRONT_BY_TYPE[typeId] ?? ALL_STYLES[id % ALL_STYLES.length];
}
