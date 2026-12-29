/**
 * Turns a Building into a description of what to draw: the stack of masses
 * that makes its silhouette, which wall material it is built from, and which
 * pieces of period dressing hang off it. Everything is derived from the
 * building's id and type, so a given site looks the same every frame.
 */

import type { Building, BuildingType, DistrictKind, Lot } from '../sim/types';
import { apartmentBlockStyleIndex, LOT_SIZE, type Facing } from '../sim/world';
import { STOREY_H, r01, rint } from './util';

export type MassRole =
  | 'main'
  | 'wing'
  | 'tower'
  | 'cloister'
  | 'annex'
  | 'lobby'
  | 'setback'
  | 'pylon'
  | 'narthex'
  | 'transept'
  | 'apse';

export type BuildingArchetype =
  | 'aptArtDecoForecourt'
  | 'aptBeauxArtsStepDown'
  | 'aptMultiWingBrick'
  | 'aptTenementBoiler'
  | 'aptEnclosedCourtyard'
  | 'rowhousePerimeterTerrace'
  | 'tenementPartyWall'
  | 'schoolCollegiateGothic'
  | 'schoolClassicalRevival'
  | 'churchGothicGrey'
  | 'churchRedBrickCloister'
  | 'churchGeorgianSteeple'
  | 'churchTwinSpireCathedral'
  | 'policeClassical'
  | 'policeCornerGarage'
  | 'policeArtDeco'
  | 'policeHQBeauxArts'
  | 'fbiHQFortress'
  | 'newspaperArtDecoTower'
  | 'newspaperBeauxArtsCorner'
  | 'newspaperPrintingPlant'
  | 'deptArtDecoStepped'
  | 'deptBeauxArtsGrand'
  | 'deptClassicBrick'
  | 'deptStreamlineModerne'
  | 'courthouseBeauxArts'
  | 'cityHallBeauxArts';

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
  /** Optional per-wing facade palette override (0..19) for multi-material unified complexes. */
  facade?: number;
  /** Optional semantic architectural role used by the renderer for modular relief placement. */
  role?: MassRole;
}

export type BaseKind = 'shop' | 'plinth' | 'entry' | 'none';

export interface Profile {
  masses: Mass[];
  /** Index into FACADE_PALETTES (0..19). */
  facade: number;
  /** Optional named architectural archetype matching reference variations. */
  archetype?: BuildingArchetype;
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
  school: [0, 12, 2, 18],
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
  fbiHQ: 6,
  hospital: 4,
  orphanage: 4,
};
const BRICK_FACADES = new Set([0, 1, 2, 8, 12, 13, 15, 17, 19]);

/** Deterministic archetype selector helpers keyed on blockId (fallback building id). */
function seedKey(b: Pick<Building, 'id' | 'blockId'>): number {
  return b.blockId != null && b.blockId > 0 ? b.blockId * 17 + 13 : b.id;
}

export function churchArchetypeFor(b: Pick<Building, 'id' | 'blockId'>): BuildingArchetype {
  const list: readonly BuildingArchetype[] = [
    'churchGothicGrey',
    'churchRedBrickCloister',
    'churchGeorgianSteeple',
    'churchTwinSpireCathedral',
  ];
  return list[rint(seedKey(b), 211, list.length)];
}

export function policeArchetypeFor(b: Pick<Building, 'id' | 'blockId'>): BuildingArchetype {
  const list: readonly BuildingArchetype[] = [
    'policeClassical',
    'policeCornerGarage',
    'policeArtDeco',
  ];
  return list[rint(seedKey(b), 217, list.length)];
}

export function newspaperArchetypeFor(b: Pick<Building, 'id' | 'blockId'>): BuildingArchetype {
  const list: readonly BuildingArchetype[] = [
    'newspaperArtDecoTower',
    'newspaperBeauxArtsCorner',
    'newspaperPrintingPlant',
  ];
  return list[rint(seedKey(b), 223, list.length)];
}

export function departmentStoreArchetypeFor(b: Pick<Building, 'id' | 'blockId'>): BuildingArchetype {
  const list: readonly BuildingArchetype[] = [
    'deptArtDecoStepped',
    'deptBeauxArtsGrand',
    'deptClassicBrick',
    'deptStreamlineModerne',
  ];
  return list[rint(seedKey(b), 229, list.length)];
}

export function schoolArchetypeFor(b: Pick<Building, 'id' | 'blockId'>): BuildingArchetype {
  const list: readonly BuildingArchetype[] = [
    'schoolCollegiateGothic',
    'schoolClassicalRevival',
  ];
  return list[rint(seedKey(b), 233, list.length)];
}

/**
 * Build one of the 5 unified full-block pure apartment courtyard archetypes (~32×32m).
 * Every wing overlaps its neighbors by >= 0.8m so each block reads as ONE cohesive
 * 1930s perimeter courtyard complex (never 3 disconnected buildings on one block).
 */
function applyUnifiedApartmentArchetype(p: Profile, b: Building): void {
  const W = p.width;
  const D = p.depth;
  const style = apartmentBlockStyleIndex(b) ?? rint(b.id, 205, 5);
  const s = STOREY_H;

  p.roof = 'flat';
  p.roofHeight = 0;
  p.base = 'entry';
  p.baseHeight = Math.min(s * 0.96, 3.45);
  p.sign = false;
  p.awning = false;
  p.waterTank = true;

  if (style === 0) {
    // (a) U-Shaped Art-Deco Forecourt Block (aparmentbuilding3.jpeg):
    // Twin 5-storey Art-Deco limestone & brick wings extending straight back into a continuous
    // 5-storey brick U-core + rooftop L-penthouse, with a fused 1-storey carved limestone lobby vestibule.
    const towerW = W * 0.35;
    const towerD = D * 0.66;
    const coreD = D * 0.38;
    const lobbyW = W * 0.34;
    const lobbyD = D * 0.26;
    const h5 = s * 5;
    const pentH = s * 1.0;
    p.archetype = 'aptArtDecoForecourt';
    p.facade = 14;
    p.fireEscapes = 4;
    p.masses = [
      { dx: -(W / 2 - towerW / 2), dz: D / 2 - towerD / 2, y: 0, w: towerW, d: towerD, h: h5, cap: true, facade: 14, role: 'tower' },
      { dx: W / 2 - towerW / 2, dz: D / 2 - towerD / 2, y: 0, w: towerW, d: towerD, h: h5, cap: true, facade: 14, role: 'tower' },
      { dx: 0, dz: -D / 2 + coreD / 2, y: 0, w: W, d: coreD, h: h5, cap: true, facade: 12, role: 'wing' },
      { dx: 0, dz: -D * 0.14 + lobbyD / 2, y: 0, w: lobbyW, d: lobbyD, h: s * 1.08, cap: true, facade: 14, role: 'lobby' },
      { dx: -W * 0.20, dz: -D * 0.28, y: h5, w: W * 0.52, d: D * 0.32, h: pentH, cap: true, facade: 12, role: 'setback' },
    ];
    p.height = h5 + pentH;
  } else if (style === 1) {
    // (b) Beaux-Arts Corner Tower + Fused Rowhouse Terrace & Rear L-Wing (aparmentbuilding1.jpeg):
    // 5-storey red-brick & limestone-quoined corner building fused party-wall-to-party-wall with a
    // 3-storey limestone bay-window rowhouse terrace on the left and a connected 5-storey rear wing + side gate.
    const towerW = W * 0.52;
    const towerD = D * 0.56;
    const rowW = W * 0.52;
    const rowD = D * 0.52;
    const spineW = W * 0.38;
    const spineD = D * 0.52;
    const rearD = D * 0.34;
    const h5 = s * 5;
    const h3 = s * 3;
    p.archetype = 'aptBeauxArtsStepDown';
    p.facade = 12;
    p.fireEscapes = 3;
    p.masses = [
      { dx: W / 2 - towerW / 2, dz: D / 2 - towerD / 2, y: 0, w: towerW, d: towerD, h: h5, cap: true, facade: 12, role: 'tower' },
      { dx: -(W / 2 - rowW / 2), dz: D / 2 - rowD / 2, y: 0, w: rowW, d: rowD, h: h3, cap: true, facade: 3, role: 'wing' },
      { dx: W * 0.05, dz: -D / 2 + spineD / 2, y: 0, w: spineW, d: spineD, h: h5, cap: true, facade: 12, role: 'wing' },
      { dx: 0, dz: -D / 2 + rearD / 2, y: 0, w: W, d: rearD, h: h5, cap: true, facade: 12, role: 'wing' },
    ];
    p.height = h5;
  } else if (style === 2) {
    // (c) Multi-Height Fused Brick & Brownstone Perimeter Block (aparmentbuilding4.jpeg):
    // 4-storey buff-brick chamfered corner wing + 4-storey front step-wing + 5-storey red-brick L-back
    // with clerestory penthouse + connected 3-storey chocolate brownstone bay-window flank wing.
    const cornerW = W * 0.48;
    const cornerD = D * 0.48;
    const midW = W * 0.30;
    const midD = D * 0.46;
    const leftW = W * 0.30;
    const rearW = W * 0.72;
    const rearD = D * 0.38;
    const brownW = W * 0.34;
    const brownD = D * 0.56;
    const h5 = s * 5;
    const h4 = s * 4;
    const h3 = s * 3;
    const pentH = s * 0.88;
    p.archetype = 'aptMultiWingBrick';
    p.facade = 2;
    p.fireEscapes = 4;
    p.masses = [
      { dx: W / 2 - cornerW / 2, dz: D / 2 - cornerD / 2, y: 0, w: cornerW, d: cornerD, h: h4, cap: true, facade: 2, role: 'main' },
      { dx: -W * 0.09, dz: D / 2 - midD / 2, y: 0, w: midW, d: midD, h: h4, cap: true, facade: 2, role: 'wing' },
      { dx: -(W / 2 - leftW / 2), dz: 0, y: 0, w: leftW, d: D, h: h5, cap: true, facade: 0, role: 'tower' },
      { dx: -(W / 2 - rearW / 2), dz: -D / 2 + rearD / 2, y: 0, w: rearW, d: rearD, h: h5, cap: true, facade: 0, role: 'wing' },
      { dx: W / 2 - brownW / 2, dz: -D / 2 + brownD / 2, y: 0, w: brownW, d: brownD, h: h3, cap: true, facade: 13, role: 'wing' },
      { dx: -W * 0.14, dz: -D / 2 + rearD * 0.50, y: h5, w: W * 0.42, d: rearD * 0.62, h: pentH, cap: true, facade: 0, role: 'setback' },
    ];
    p.height = h5 + pentH;
  } else if (style === 3) {
    // (d) Working-Class U-Courtyard Tenement with Attached Boiler House (aparmentbuilding2.jpeg):
    // Connected 4-storey red-brick & soot-brown brick U-wings over heavy grey stone base,
    // with a 1-storey brick boiler/coal annex fused against the left wing beside an iron service gate.
    const leftW = W * 0.36;
    const rightW = W * 0.42;
    const spineW = W * 0.40;
    const rearD = D * 0.38;
    const annexW = W * 0.20;
    const annexD = D * 0.28;
    const h4 = s * 4;
    p.archetype = 'aptTenementBoiler';
    p.facade = 0;
    p.fireEscapes = 4;
    p.masses = [
      { dx: W / 2 - rightW / 2, dz: 0, y: 0, w: rightW, d: D, h: h4, cap: true, facade: 0, role: 'main' },
      { dx: -(W / 2 - leftW / 2), dz: 0, y: 0, w: leftW, d: D, h: h4, cap: true, facade: 8, role: 'wing' },
      { dx: W * 0.02, dz: -D / 2 + rearD / 2, y: 0, w: spineW, d: rearD, h: h4, cap: true, facade: 0, role: 'wing' },
      { dx: -W * 0.06, dz: D * 0.32, y: 0, w: annexW, d: annexD, h: s * 1.05, cap: true, facade: 0, role: 'annex' },
    ];
    p.height = h4;
  } else {
    // (e) Classic 4-Wing Enclosed Courtyard Donut Block:
    // All 4 perimeter wings overlap cleanly at every corner around a central lightwell.
    const barD = D * 0.32;
    const sideW = W * 0.32;
    const sideD = D - barD * 2 + 2.4;
    const h5 = s * 5;
    const h4 = s * 4;
    p.archetype = 'aptEnclosedCourtyard';
    p.facade = 0;
    p.fireEscapes = 4;
    p.masses = [
      { dx: 0, dz: D / 2 - barD / 2, y: 0, w: W, d: barD, h: h5, cap: true, facade: 0, role: 'main' },
      { dx: 0, dz: -D / 2 + barD / 2, y: 0, w: W, d: barD, h: h4, cap: true, facade: 2, role: 'wing' },
      { dx: -(W / 2 - sideW / 2), dz: 0, y: 0, w: sideW, d: sideD, h: h4, cap: true, facade: 12, role: 'wing' },
      { dx: W / 2 - sideW / 2, dz: 0, y: 0, w: sideW, d: sideD, h: h5, cap: true, facade: 0, role: 'wing' },
    ];
    p.height = h5;
  }
}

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
  if (!p.ruin && !p.archetype && pal.length > 1 && t?.special == null && !BESPOKE_FACADES[b.typeId]) {
    p.facade = pal[(rint(lot.blockId, 77, pal.length) + lot.index) % pal.length];
  } else if (!p.ruin && !p.archetype && bespoke && t?.special == null && ctx?.district !== 'downtown') {
    p.facade = bespoke[(rint(lot.blockId, 77, bespoke.length) + lot.index) % bespoke.length];
  }

  if (lot.bounds || lot.footprint) {
    const rotated = facing === 'east' || facing === 'west';
    const boundsW = lot.bounds ? (rotated ? lot.bounds.h : lot.bounds.w) : LOT_SIZE;
    const boundsD = lot.bounds ? (rotated ? lot.bounds.w : lot.bounds.h) : LOT_SIZE;
    const civic = b.cls !== 'illegal' && lot.bounds != null && Math.max(lot.bounds.w, lot.bounds.h) > LOT_SIZE * 1.6;
    // Urban party-wall buildings (commercial, tenement, residential) fill 99% of their parcel width/depth
    // so multi-lot blocks (HQ blocks, elevated rail rows, shop strips) form a continuous perimeter streetwall!
    const partyWallFit =
      !lot.footprint &&
      lot.bounds != null &&
      !p.spire &&
      (b.cls === 'tenement' || b.cls === 'residential' || (b.cls === 'commercial' && t?.special == null)) &&
      Math.min(boundsW, boundsD) < 22;
    const sx = lot.footprint
      ? (rotated ? lot.footprint.h : lot.footprint.w) / p.width
      : partyWallFit
        ? (boundsW * 0.992) / p.width
        : boundsW / (civic ? p.width / 0.95 : LOT_SIZE);
    const sz = lot.footprint
      ? (rotated ? lot.footprint.w : lot.footprint.h) / p.depth
      : partyWallFit
        ? (boundsD * 0.985) / p.depth
        : boundsD / (civic ? p.depth / 0.95 : LOT_SIZE);

    const fittedW = p.width * sx;
    const fittedD = p.depth * sz;
    const minDim = Math.min(fittedW, fittedD);
    const isUnifiedCandidate = (b.cls === 'tenement' || b.cls === 'residential') && minDim >= 24;

    let sy = 1;
    if (!p.ruin && !p.spire && !isUnifiedCandidate) {
      // Downtown commercial/office blocks rise 4 to 7 storeys for a dense Loop / Midtown streetwall.
      if (ctx?.district === 'downtown' && b.cls === 'commercial') {
        const minDtH = STOREY_H * (4 + rint(b.id, 131, 4));
        if (p.height < minDtH) sy = Math.max(sy, minDtH / p.height);
      }
      // Apply slenderness & walk-up storey caps on BOTH lot.footprint and lot.bounds parcels so single-lot
      // tenements on 8m-12m cells stand 3-5 storeys (matching single_apt1..2.jpeg) rather than skinny needles.
      if (b.cls === 'tenement') {
        const capStoreys = minDim >= 12.5 ? 5 : 4;
        sy = Math.min(sy, (STOREY_H * capStoreys) / p.height);
      }
      if (minDim < 11.6 && b.cls !== 'municipal' && b.cls !== 'charity') {
        const maxNarrowH = Math.max(STOREY_H * 3, minDim * 1.62);
        sy = Math.min(sy, maxNarrowH / p.height);
      }
      if (b.cls === 'tenement' || b.cls === 'residential') {
        const snappedStoreys = Math.max(3, Math.round((p.height * sy) / STOREY_H));
        sy = (snappedStoreys * STOREY_H) / p.height;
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
      const arch = p.archetype;
      nave.h = naveH;
      p.roofHeight = Math.min(4.1, Math.max(3.6, nave.w * 0.30));
      const tower = p.masses[1];
      const tw = Math.min(7.0, Math.min(nave.w * 0.62, p.depth * 0.28));
      const towerH = (naveH + p.roofHeight) * 1.95 - 12.2882;

      if (arch === 'churchTwinSpireCathedral') {
        // Monumental Twin-Spire Limestone Cathedral: twin front towers flanking wide narthex + cloisters
        const frontZ = p.depth / 2 - tw / 2 - 0.5;
        const offsetX = Math.min(p.width * 0.27, nave.w * 0.52);
        Object.assign(tower, { dx: -offsetX, dz: frontZ, w: tw * 0.88, d: tw * 0.88, h: towerH * 1.06 });
        for (const m of p.masses) {
          if (m.role === 'tower' && m !== tower) {
            Object.assign(m, { dx: offsetX, dz: frontZ, w: tw * 0.88, d: tw * 0.88, h: towerH * 1.06 });
          } else if (m.role === 'transept') {
            m.h = naveH * 0.92;
          } else if (m.role === 'narthex') {
            m.h = naveH * 0.78;
          } else if (m.role === 'cloister') {
            m.h = STOREY_H * 1.65;
          }
        }
      } else if (arch === 'churchRedBrickCloister') {
        // Red-brick parish church with corner slate spire tower + 2-storey rectory + 1-storey cloister
        Object.assign(tower, { dx: nave.dx + nave.w * 0.42, dz: nave.dz + nave.d * 0.30, w: tw * 0.82, d: tw * 0.82, h: towerH * 0.96 });
        for (const m of p.masses) {
          if (m.role === 'transept') m.h = naveH * 0.88;
          else if (m.role === 'narthex') m.h = naveH * 0.76;
          else if (m.role === 'wing') m.h = STOREY_H * 2.05;
          else if (m.role === 'cloister') m.h = STOREY_H * 1.15;
        }
      } else if (arch === 'churchGeorgianSteeple') {
        // Georgian Revival steeple at front-center + 2-storey parish hall wings
        Object.assign(tower, { dx: 0, dz: nave.dz + nave.d * 0.34, w: tw * 0.74, d: tw * 0.74, h: towerH * 0.94 });
        for (const m of p.masses) {
          if (m.role === 'narthex') m.h = naveH * 0.72;
          else if (m.role === 'wing') m.h = STOREY_H * 2.0;
        }
      } else {
        // Classic Gothic Grey-Stone Parish Church (preserves exact rear-tower layout contract)
        if (p.masses[2]) p.masses[2].h = naveH * 0.90;
        if (p.masses[3]) p.masses[3].h = naveH * 0.78;
        if (p.masses[4]) p.masses[4].h = naveH * 0.80;
        const rearZ = nave.dz - nave.d / 2;
        Object.assign(tower, { w: tw, d: tw, h: towerH, dz: rearZ + tw / 2 });
      }
      p.height = naveH;
    }

    // Unified pure apartment blocks (~32×32m single-lot blocks): render as ONE cohesive courtyard complex.
    if (
      !p.ruin &&
      (b.cls === 'tenement' || b.cls === 'residential') &&
      Math.min(p.width, p.depth) >= 24
    ) {
      applyUnifiedApartmentArchetype(p, b);
    } else if (
      !p.ruin &&
      (b.cls === 'residential' || b.cls === 'tenement') &&
      p.width >= 18 &&
      p.depth < 18
    ) {
      // Connected 1930s perimeter rowhouse terrace on HQ blocks, mixed residential blocks & elevated-rail flanks:
      // Subdivide the 22m-34m streetwall into 3 or 4 fused brownstone & brick rowhouses (full depth, 3-4 storeys).
      const W = p.width;
      const D = p.depth;
      const nHouses = Math.max(2, Math.min(4, Math.round(W / 9.2)));
      const bayW = W / nHouses;
      const rowPalettes = [12, 13, 2, 0] as const;
      const baseSeed = rint(b.id, 261, rowPalettes.length);
      p.archetype = 'rowhousePerimeterTerrace';
      p.base = 'entry';
      p.baseHeight = Math.min(STOREY_H * 0.96, 3.45);
      p.sign = false;
      p.awning = false;
      p.masses = [];
      let maxRowH = 0;
      for (let i = 0; i < nHouses; i++) {
        const st = (i + baseSeed) % 3 === 0 ? 4 : 3;
        const h = st * STOREY_H;
        const dFrac = i % 2 === 0 ? 0.98 : 0.93;
        const hd = D * dFrac;
        const overlap = i > 0 && i < nHouses - 1 ? 0.16 : 0.08;
        const hw = Math.min(W, bayW + overlap);
        const rawDx = -W / 2 + (i + 0.5) * bayW;
        const clampedDx = Math.max(-W / 2 + hw / 2, Math.min(W / 2 - hw / 2, rawDx));
        const fac = rowPalettes[(baseSeed + i) % rowPalettes.length];
        p.masses.push({
          dx: clampedDx,
          dz: D / 2 - hd / 2,
          y: 0,
          w: hw,
          d: hd,
          h,
          cap: true,
          facade: fac,
          role: i === 0 ? 'main' : 'wing',
        });
        maxRowH = Math.max(maxRowH, h);
      }
      p.facade = p.masses[0].facade ?? p.facade;
      p.height = maxRowH;
      p.fireEscapes = 2;
      p.waterTank = maxRowH >= STOREY_H * 4 && r01(b.id, 262) < 0.45;
    } else if (!p.ruin && (b.cls === 'tenement' || b.cls === 'residential')) {
      // Single-lot party-wall 1930s apartment / walk-up (matching single_apt1.jpeg & single_apt2.jpeg)
      p.archetype = 'tenementPartyWall';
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
    !p.archetype &&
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
  let facade = special === 'church' ? 5 : pal[rint(id, 3, pal.length)];
  let archetype: BuildingArchetype | undefined;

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
  let height =
    cls === 'tenement' || cls === 'residential' || cls === 'municipal' || cls === 'charity' || cls === 'commercial'
      ? storeys * STOREY_H
      : storeys * STOREY_H * jitter;
  if (cls === 'commercial') height = Math.max(STOREY_H * 2, height);
  else if (cls === 'tenement') height = storeys * STOREY_H;

  if (illegal) {
    // Back-lot sheds and yard buildings, tucked inside the block (< LOT_SIZE * 0.75).
    w = FULL * 0.6;
    d = FULL * 0.52;
    height = STOREY_H * (0.95 + r01(id, 2) * 0.45);
  } else if (cls === 'tenement' || cls === 'residential') {
    // Full party-wall frontage (wall-to-wall 1930s urban walk-up proportions, never a 60%-wide needle).
    w = FULL;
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
    height = Math.max(STOREY_H * 3, Math.round(height / STOREY_H) * STOREY_H);
  }

  const masses: Mass[] = [];

  if (b.typeId === 'school') {
    // 2 Authentic 1930s American Public School Archetypes:
    // Symmetrical H / U forecourt school with recessed main assembly hall (masses[0].dz + d/2 < depth/2),
    // twin projecting classroom wings flush with street, connected rear auditorium/gymnasium, and rooftop clock-belfry drum.
    archetype = schoolArchetypeFor(b);
    facade = archetype === 'schoolCollegiateGothic'
      ? (rint(seedKey(b), 235, 2) === 0 ? 0 : 12)
      : (rint(seedKey(b), 235, 2) === 0 ? 2 : 18);
    const bodyH = STOREY_H * 3;
    const belfryBaseH = STOREY_H * 0.62;
    height = bodyH;
    const wingW = w * 0.28;
    const wingD = d * 0.92;
    const hallW = w * 0.56;
    const hallD = d * 0.50;
    const rearW = w * 0.66;
    const rearD = d * 0.28;
    masses.push({ dx: 0, dz: -d * 0.02, y: 0, w: hallW, d: hallD, h: bodyH, cap: true, facade, role: 'main' });
    masses.push({ dx: -(w / 2 - wingW / 2), dz: d / 2 - wingD / 2, y: 0, w: wingW, d: wingD, h: bodyH, cap: true, facade, role: 'wing' });
    masses.push({ dx: w / 2 - wingW / 2, dz: d / 2 - wingD / 2, y: 0, w: wingW, d: wingD, h: bodyH, cap: true, facade, role: 'wing' });
    masses.push({ dx: 0, dz: -d / 2 + rearD / 2, y: 0, w: rearW, d: rearD, h: bodyH, cap: true, facade, role: 'apse' });
    // Limestone rooftop clock-cupola drum centered over the main assembly hall entrance
    masses.push({ dx: 0, dz: d * 0.10, y: bodyH, w: w * 0.20, d: d * 0.18, h: belfryBaseH, cap: true, facade: 18, role: 'tower' });
  } else if (b.typeId === 'newspaper' || b.typeId === 'radioStation') {
    // 3 Newspaper archetypes (matching myndir af husum):
    // All keep roof='flat', >= 3 masses, height >= 5 storeys, and last mass y > 0.
    archetype = b.typeId === 'radioStation' ? 'newspaperArtDecoTower' : newspaperArchetypeFor(b);
    if (archetype === 'newspaperBeauxArtsCorner') {
      // (b) Beaux-Arts Corner Publishing House (news1.jpg):
      // 5-storey red-brick perimeter donut block + corner limestone cupola drum at y > 0.
      facade = 12;
      const bodyH = STOREY_H * 4.55;
      const drumH = STOREY_H * 0.72;
      height = bodyH + drumH;
      const barD = d * 0.34;
      const sideW = w * 0.32;
      masses.push({ dx: 0, dz: d / 2 - barD / 2, y: 0, w, d: barD, h: bodyH, cap: true, facade: 12, role: 'main' });
      masses.push({ dx: 0, dz: -d / 2 + barD / 2, y: 0, w, d: barD, h: bodyH * 0.96, cap: true, facade: 12, role: 'wing' });
      masses.push({ dx: -(w / 2 - sideW / 2), dz: 0, y: 0, w: sideW, d: d * 0.56, h: bodyH * 0.96, cap: true, facade: 12, role: 'wing' });
      masses.push({ dx: w / 2 - sideW / 2, dz: 0, y: 0, w: sideW, d: d * 0.56, h: bodyH, cap: true, facade: 12, role: 'wing' });
      // Corner stone drum supporting oxidized-copper cupola
      masses.push({ dx: w * 0.36, dz: d * 0.36, y: bodyH, w: w * 0.24, d: d * 0.24, h: drumH, cap: true, facade: 3, role: 'tower' });
    } else if (archetype === 'newspaperPrintingPlant') {
      // (c) Industrial Printing Plant:
      // 4-storey steel-sash red-brick press hall + office head + raised rooftop press monitor penthouse.
      facade = 17;
      const hallH = STOREY_H * 4.2;
      const monH = STOREY_H * 0.95;
      height = hallH + monH;
      masses.push({ dx: 0, dz: d * 0.14, y: 0, w, d: d * 0.72, h: hallH, cap: true, facade: 17, role: 'main' });
      masses.push({ dx: -w * 0.16, dz: -d * 0.30, y: 0, w: w * 0.68, d: d * 0.40, h: hallH * 0.88, cap: true, facade: 17, role: 'wing' });
      masses.push({ dx: 0, dz: d * 0.12, y: hallH, w: w * 0.54, d: d * 0.46, h: monH, cap: true, facade: 17, role: 'setback' });
    } else {
      // (a) Stepped Art-Deco Press Tower: 7-storey limestone & brick setback tower
      facade = 14;
      const totalH = Math.max(STOREY_H * 6.5, height);
      const podiumH = totalH * 0.40;
      const midH = totalH * 0.32;
      const crownH = totalH - podiumH - midH;
      height = totalH;
      masses.push({ dx: 0, dz: 0, y: 0, w, d, h: podiumH, cap: true, facade: 14, role: 'main' });
      masses.push({ dx: 0, dz: d * 0.04, y: podiumH, w: w * 0.74, d: d * 0.72, h: midH, cap: true, facade: 15, role: 'setback' });
      masses.push({ dx: 0, dz: d * 0.06, y: podiumH + midH, w: w * 0.46, d: d * 0.46, h: crownH, cap: true, facade: 14, role: 'tower' });
      masses.push({ dx: 0, dz: d * 0.08, y: podiumH, w: w * 0.24, d: d * 0.52, h: midH + crownH * 0.82, cap: true, facade: 14, role: 'pylon' });
    }
  } else if (b.typeId === 'departmentStore') {
    // 4 Department Store archetypes (matching Deparmentstore 1..4)
    archetype = departmentStoreArchetypeFor(b);
    if (archetype === 'deptBeauxArtsGrand') {
      // (b) Beaux-Arts Grand Emporium (dept2.jpg): 5-storey ashlar limestone + 4 corner dome pavilions + central rotunda
      facade = 18;
      const bodyH = STOREY_H * 4.6;
      const pavH = STOREY_H * 5.2;
      height = pavH;
      const barD = d * 0.34;
      const sideW = w * 0.30;
      const pavW = w * 0.22;
      const pavD = d * 0.22;
      masses.push({ dx: 0, dz: d / 2 - barD / 2, y: 0, w, d: barD, h: bodyH, cap: true, facade: 18, role: 'main' });
      masses.push({ dx: 0, dz: -d / 2 + barD / 2, y: 0, w, d: barD, h: bodyH, cap: true, facade: 18, role: 'wing' });
      masses.push({ dx: -(w / 2 - sideW / 2), dz: 0, y: 0, w: sideW, d: d * 0.58, h: bodyH, cap: true, facade: 18, role: 'wing' });
      masses.push({ dx: w / 2 - sideW / 2, dz: 0, y: 0, w: sideW, d: d * 0.58, h: bodyH, cap: true, facade: 18, role: 'wing' });
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          masses.push({
            dx: sx * (w / 2 - pavW / 2),
            dz: sz * (d / 2 - pavD / 2),
            y: 0,
            w: pavW,
            d: pavD,
            h: pavH,
            cap: true,
            facade: 18,
            role: 'tower',
          });
        }
      }
    } else if (archetype === 'deptClassicBrick') {
      // (c) Classic Brick & Limestone Emporium: 5-storey russet brick perimeter + central atrium + stone crest
      facade = 12;
      const bodyH = STOREY_H * 5.0;
      height = bodyH;
      const barD = d * 0.36;
      const sideW = w * 0.32;
      masses.push({ dx: 0, dz: d / 2 - barD / 2, y: 0, w, d: barD, h: bodyH, cap: true, facade: 12, role: 'main' });
      masses.push({ dx: 0, dz: -d / 2 + barD / 2, y: 0, w, d: barD, h: bodyH * 0.96, cap: true, facade: 12, role: 'wing' });
      masses.push({ dx: -(w / 2 - sideW / 2), dz: 0, y: 0, w: sideW, d: d * 0.56, h: bodyH * 0.98, cap: true, facade: 12, role: 'wing' });
      masses.push({ dx: w / 2 - sideW / 2, dz: 0, y: 0, w: sideW, d: d * 0.56, h: bodyH * 0.98, cap: true, facade: 12, role: 'wing' });
    } else if (archetype === 'deptStreamlineModerne') {
      // (d) Streamline Moderne Rounded-Corner Store (dept4.jpg):
      // 4-storey cream terra-cotta + recessed setback penthouse + Art-Deco vertical entry pylons
      facade = 16;
      const baseH = STOREY_H * 3.8;
      const setH = STOREY_H * 1.15;
      height = baseH + setH;
      masses.push({ dx: 0, dz: 0, y: 0, w, d, h: baseH, cap: true, facade: 16, role: 'main' });
      masses.push({ dx: 0, dz: 0, y: baseH, w: w * 0.80, d: d * 0.80, h: setH, cap: true, facade: 14, role: 'setback' });
      // Prominent mid-facade Art-Deco vertical entry piers
      masses.push({ dx: 0, dz: d * 0.44, y: 0, w: w * 0.24, d: d * 0.12, h: baseH + setH * 0.72, cap: true, facade: 14, role: 'pylon' });
      masses.push({ dx: w * 0.44, dz: 0, y: 0, w: w * 0.12, d: d * 0.24, h: baseH + setH * 0.72, cap: true, facade: 14, role: 'pylon' });
    } else {
      // (a) Art-Deco Stepped Emporium (dept1.jpg):
      // 4-storey limestone base + recessed setback penthouse + 4 corner vertical pylons
      facade = 14;
      const baseH = STOREY_H * 4.0;
      const setH = STOREY_H * 1.15;
      const pylonH = baseH + setH * 1.25;
      height = pylonH;
      masses.push({ dx: 0, dz: 0, y: 0, w, d, h: baseH, cap: true, facade: 14, role: 'main' });
      masses.push({ dx: 0, dz: 0, y: baseH, w: w * 0.78, d: d * 0.78, h: setH, cap: true, facade: 16, role: 'setback' });
      const pw = w * 0.18;
      const pd = d * 0.18;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          masses.push({
            dx: sx * (w / 2 - pw / 2),
            dz: sz * (d / 2 - pd / 2),
            y: 0,
            w: pw,
            d: pd,
            h: pylonH,
            cap: true,
            facade: 14,
            role: 'pylon',
          });
        }
      }
    }
  } else if (b.typeId === 'policeStation') {
    // 3 Police Station archetypes (matching policestation1..3)
    archetype = policeArchetypeFor(b);
    if (archetype === 'policeCornerGarage') {
      // (b) Corner Precinct with Paddy-Wagon Garage (police1.jpg):
      // 4-storey red-brick donut courtyard block over heavy limestone plinth
      facade = 12;
      const bodyH = STOREY_H * 4.0;
      height = bodyH;
      const barD = d * 0.34;
      const sideW = w * 0.32;
      masses.push({ dx: 0, dz: d / 2 - barD / 2, y: 0, w, d: barD, h: bodyH, cap: true, facade: 12, role: 'main' });
      masses.push({ dx: 0, dz: -d / 2 + barD / 2, y: 0, w, d: barD, h: bodyH * 0.96, cap: true, facade: 12, role: 'wing' });
      masses.push({ dx: -(w / 2 - sideW / 2), dz: 0, y: 0, w: sideW, d: d * 0.54, h: bodyH * 0.96, cap: true, facade: 12, role: 'wing' });
      masses.push({ dx: w / 2 - sideW / 2, dz: 0, y: 0, w: sideW, d: d * 0.54, h: bodyH, cap: true, facade: 12, role: 'wing' });
    } else if (archetype === 'policeArtDeco') {
      // (c) Art-Deco Precinct: 4-5 storey fluted limestone pier & dark-brick stepped station
      facade = 14;
      const podiumH = STOREY_H * 3.2;
      const upperH = STOREY_H * 1.4;
      height = podiumH + upperH;
      masses.push({ dx: 0, dz: d * 0.14, y: 0, w, d: d * 0.72, h: podiumH, cap: true, facade: 14, role: 'main' });
      masses.push({ dx: 0, dz: -d * 0.28, y: 0, w: w * 0.88, d: d * 0.44, h: podiumH * 0.88, cap: true, facade: 8, role: 'wing' });
      masses.push({ dx: 0, dz: d * 0.16, y: podiumH, w: w * 0.62, d: d * 0.46, h: upperH, cap: true, facade: 14, role: 'setback' });
    } else {
      // (a) Classical Precinct: 3-storey buff brick & rusticated limestone station
      facade = 2;
      const bodyH = STOREY_H * 3.1;
      height = bodyH;
      masses.push({ dx: 0, dz: d * 0.12, y: 0, w: w * 0.76, d: d * 0.76, h: bodyH, cap: true, facade: 2, role: 'main' });
      masses.push({ dx: -w * 0.34, dz: 0, y: 0, w: w * 0.32, d: d * 0.88, h: bodyH * 0.92, cap: true, facade: 2, role: 'wing' });
      masses.push({ dx: w * 0.34, dz: 0, y: 0, w: w * 0.32, d: d * 0.88, h: bodyH * 0.92, cap: true, facade: 2, role: 'wing' });
    }
  } else if (b.typeId === 'policeHQ') {
    // Monumental Beaux-Arts Police HQ (policeHQ.jpg):
    // 4-storey ashlar limestone courtyard palace + central dome drum + 4 taller corner pavilions + radio mast
    archetype = 'policeHQBeauxArts';
    facade = 18;
    const bodyH = STOREY_H * 4.0;
    const pavH = STOREY_H * 4.65;
    height = pavH;
    const barD = d * 0.34;
    const sideW = w * 0.30;
    const pavW = w * 0.24;
    const pavD = d * 0.24;
    // masses[0] is the wide central front civic hall supporting the grand 6-column portico & prominent central clock-cupola dome
    masses.push({ dx: 0, dz: d / 2 - (d * 0.46) / 2, y: 0, w: w * 0.62, d: d * 0.46, h: bodyH + STOREY_H * 0.38, cap: true, facade: 18, role: 'main' });
    masses.push({ dx: 0, dz: d / 2 - barD / 2, y: 0, w, d: barD, h: bodyH, cap: true, facade: 18, role: 'wing' });
    masses.push({ dx: 0, dz: -d / 2 + barD / 2, y: 0, w, d: barD, h: bodyH, cap: true, facade: 18, role: 'wing' });
    masses.push({ dx: -(w / 2 - sideW / 2), dz: 0, y: 0, w: sideW, d: d * 0.56, h: bodyH, cap: true, facade: 18, role: 'wing' });
    masses.push({ dx: w / 2 - sideW / 2, dz: 0, y: 0, w: sideW, d: d * 0.56, h: bodyH, cap: true, facade: 18, role: 'wing' });
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        masses.push({
          dx: sx * (w / 2 - pavW / 2),
          dz: sz * (d / 2 - pavD / 2),
          y: 0,
          w: pavW,
          d: pavD,
          h: pavH,
          cap: true,
          facade: 18,
          role: 'tower',
        });
      }
    }
  } else if (b.typeId === 'fbiHQ') {
    // Monumental Stripped-Classical FBI HQ (fbiHQ.jpg):
    // 4-storey fortress limestone perimeter courtyard block + colossal colonnade + parapet eagle + twin radio masts
    archetype = 'fbiHQFortress';
    facade = 18;
    const bodyH = STOREY_H * 4.25;
    height = bodyH;
    const barD = d * 0.34;
    const sideW = w * 0.32;
    masses.push({ dx: 0, dz: d / 2 - barD / 2, y: 0, w, d: barD, h: bodyH, cap: true, facade: 18, role: 'main' });
    masses.push({ dx: 0, dz: -d / 2 + barD / 2, y: 0, w, d: barD, h: bodyH, cap: true, facade: 18, role: 'wing' });
    masses.push({ dx: -(w / 2 - sideW / 2), dz: 0, y: 0, w: sideW, d: d * 0.56, h: bodyH, cap: true, facade: 18, role: 'wing' });
    masses.push({ dx: w / 2 - sideW / 2, dz: 0, y: 0, w: sideW, d: d * 0.56, h: bodyH, cap: true, facade: 18, role: 'wing' });
  } else if (special === 'cityHall' || special === 'courthouse') {
    // Monumental Beaux-Arts Neoclassical Cross-Plan Courthouse / City Hall (courthouse.jpeg):
    // Projecting central temple portico & dome pavilion (m0) + symmetrical protruding side courtroom wings + rear apse.
    archetype = special === 'courthouse' ? 'courthouseBeauxArts' : 'cityHallBeauxArts';
    facade = 18;
    const pavW = w * 0.56;
    const pavD = d * 0.88;
    const wingW = w * 0.26;
    const wingD = d * 0.72;
    const wingH = Math.max(STOREY_H * 3, height - STOREY_H);
    const rearD = d * 0.26;
    masses.push({ dx: 0, dz: d / 2 - pavD / 2, y: 0, w: pavW, d: pavD, h: height, cap: true, facade: 18, role: 'main' });
    masses.push({ dx: -(w / 2 - wingW / 2), dz: -d * 0.02, y: 0, w: wingW, d: wingD, h: wingH, cap: true, facade: 18, role: 'wing' });
    masses.push({ dx: w / 2 - wingW / 2, dz: -d * 0.02, y: 0, w: wingW, d: wingD, h: wingH, cap: true, facade: 18, role: 'wing' });
    masses.push({ dx: 0, dz: -d / 2 + rearD / 2, y: 0, w: w * 0.76, d: rearD, h: wingH, cap: true, facade: 18, role: 'apse' });
  } else if (CIVIC_WING_LANDMARKS.has(b.typeId)) {
    // Neoclassical U/H civic & charity landmarks: central projecting portico pavilion (m0) + street front bar + twin courtyard wings.
    const pavW = w * 0.48;
    const pavD = d * 0.58;
    const frontD = d * 0.52;
    const wingW = w * 0.30;
    const wingD = d * 0.52;
    const wingH = Math.max(STOREY_H * 2, height);
    masses.push({ dx: 0, dz: d / 2 - pavD / 2, y: 0, w: pavW, d: pavD, h: height, cap: true, role: 'main' });
    masses.push({ dx: 0, dz: d / 2 - frontD / 2 - d * 0.04, y: 0, w, d: frontD, h: wingH, cap: true, role: 'wing' });
    masses.push({ dx: -(w / 2 - wingW / 2), dz: -d / 2 + wingD / 2, y: 0, w: wingW, d: wingD, h: wingH, cap: true, role: 'wing' });
    masses.push({ dx: w / 2 - wingW / 2, dz: -d / 2 + wingD / 2, y: 0, w: wingW, d: wingD, h: wingH, cap: true, role: 'wing' });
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
      // Clean 1930s party-wall walk-up plan (single_apt1..2.jpeg): full streetfront mass + deep rear wing or lightwell U-plan,
      // without tiny 1.5m protruding facade pimples.
      if (wing < 0.38) {
        masses[0] = { dx: 0, dz: 0, y: 0, w, d: d * 0.92, h: height, cap: true };
      } else if (wing < 0.70) {
        const side = r01(id, 42) < 0.5 ? -1 : 1;
        masses[0] = { dx: 0, dz: d * 0.24, y: 0, w, d: d * 0.52, h: height, cap: true };
        masses.push({ dx: side * w * 0.18, dz: -d * 0.20, y: 0, w: w * 0.64, d: d * 0.60, h: height, cap: true });
      } else {
        masses[0] = { dx: 0, dz: d * 0.26, y: 0, w, d: d * 0.48, h: height, cap: true };
        masses.push({ dx: -w * 0.32, dz: -d * 0.20, y: 0, w: w * 0.36, d: d * 0.60, h: height, cap: true });
        masses.push({ dx: w * 0.32, dz: -d * 0.20, y: 0, w: w * 0.36, d: d * 0.60, h: height, cap: true });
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

  // 4 Distinct Church Archetypes (matching Church, church2, church3, church4):
  // All preserve masses[0] = nave, masses[1] = primary spire bell tower, roof = 'gable', spire = true.
  if (special === 'church') {
    masses.length = 0;
    archetype = churchArchetypeFor(b);
    const churchRoofH = 3.2;
    const towerH = (height + churchRoofH) * 2.0 - 12.2882;

    if (archetype === 'churchRedBrickCloister') {
      // (b) Red-Brick Parish & Cloister Complex (church2.jpg)
      facade = 12;
      const naveW = w * 0.56;
      const naveD = d * 0.86;
      const tw = naveW * 0.56;
      masses.push({ dx: -w * 0.06, dz: d / 2 - naveD / 2, y: 0, w: naveW, d: naveD, h: height, cap: true, facade: 12, role: 'main' });
      masses.push({ dx: -w * 0.06 + naveW * 0.42, dz: d / 2 - tw * 0.9, y: 0, w: tw, d: tw, h: towerH * 0.96, cap: false, facade: 12, role: 'tower' });
      masses.push({ dx: -w * 0.06, dz: -d * 0.04, y: 0, w: w * 0.74, d: d * 0.26, h: height * 0.88, cap: true, facade: 12, role: 'transept' });
      masses.push({ dx: -w * 0.06, dz: d / 2 - d * 0.09, y: 0, w: naveW * 0.68, d: d * 0.18, h: height * 0.76, cap: true, facade: 12, role: 'narthex' });
      // Attached 2-storey brick rectory wing on left flank
      masses.push({ dx: -w / 2 + w * 0.15, dz: -d * 0.12, y: 0, w: w * 0.30, d: d * 0.62, h: STOREY_H * 2.05, cap: true, facade: 12, role: 'wing' });
      // Low 1-storey arched brick cloister walk squaring off the right & rear of the block
      masses.push({ dx: w / 2 - w * 0.09, dz: -d * 0.04, y: 0, w: w * 0.18, d: d * 0.78, h: STOREY_H * 1.15, cap: true, facade: 12, role: 'cloister' });
      masses.push({ dx: w * 0.12, dz: -d / 2 + d * 0.09, y: 0, w: w * 0.68, d: d * 0.18, h: STOREY_H * 1.15, cap: true, facade: 12, role: 'cloister' });
    } else if (archetype === 'churchGeorgianSteeple') {
      // (c) Georgian Revival Steeple Church (church3.jpeg)
      facade = 0;
      const naveW = w * 0.56;
      const naveD = d * 0.82;
      const tw = naveW * 0.52;
      masses.push({ dx: 0, dz: d / 2 - naveD / 2, y: 0, w: naveW, d: naveD, h: height * 0.96, cap: true, facade: 0, role: 'main' });
      // Cream limestone octagonal clock steeple at front-center
      masses.push({ dx: 0, dz: d / 2 - tw * 0.95, y: 0, w: tw, d: tw, h: towerH * 0.94, cap: false, facade: 3, role: 'tower' });
      masses.push({ dx: 0, dz: d / 2 - d * 0.08, y: 0, w: naveW * 0.74, d: d * 0.16, h: height * 0.72, cap: true, facade: 3, role: 'narthex' });
      // Symmetrical 2-storey red-brick parish hall wings flanking an inner courtyard
      masses.push({ dx: -(w / 2 - w * 0.14), dz: -d * 0.10, y: 0, w: w * 0.28, d: d * 0.76, h: STOREY_H * 2.0, cap: true, facade: 0, role: 'wing' });
      masses.push({ dx: w / 2 - w * 0.14, dz: -d * 0.10, y: 0, w: w * 0.28, d: d * 0.76, h: STOREY_H * 2.0, cap: true, facade: 0, role: 'wing' });
      masses.push({ dx: 0, dz: -d / 2 + d * 0.10, y: 0, w: w * 0.82, d: d * 0.20, h: STOREY_H * 1.9, cap: true, facade: 0, role: 'wing' });
    } else if (archetype === 'churchTwinSpireCathedral') {
      // (d) Monumental Twin-Spire Limestone Cathedral (church4.jpg)
      facade = 18;
      const naveW = w * 0.52;
      const naveD = d * 0.90;
      const tw = naveW * 0.52;
      masses.push({ dx: 0, dz: d / 2 - naveD / 2, y: 0, w: naveW, d: naveD, h: height * 1.06, cap: true, facade: 18, role: 'main' });
      // Twin front bell towers (masses[1] = left front tower, second tower = right front tower)
      masses.push({ dx: -naveW * 0.52, dz: d / 2 - tw / 2, y: 0, w: tw, d: tw, h: towerH * 1.06, cap: false, facade: 18, role: 'tower' });
      masses.push({ dx: naveW * 0.52, dz: d / 2 - tw / 2, y: 0, w: tw, d: tw, h: towerH * 1.06, cap: false, facade: 18, role: 'tower' });
      masses.push({ dx: 0, dz: -d * 0.08, y: 0, w: w * 0.82, d: d * 0.28, h: height * 0.96, cap: true, facade: 18, role: 'transept' });
      masses.push({ dx: 0, dz: d / 2 - d * 0.09, y: 0, w: naveW * 0.84, d: d * 0.18, h: height * 0.80, cap: true, facade: 18, role: 'narthex' });
      // Low perimeter limestone cloister wings squaring off the cathedral block
      masses.push({ dx: -(w / 2 - w * 0.10), dz: -d * 0.04, y: 0, w: w * 0.20, d: d * 0.84, h: STOREY_H * 1.65, cap: true, facade: 18, role: 'cloister' });
      masses.push({ dx: w / 2 - w * 0.10, dz: -d * 0.04, y: 0, w: w * 0.20, d: d * 0.84, h: STOREY_H * 1.65, cap: true, facade: 18, role: 'cloister' });
      masses.push({ dx: 0, dz: -d / 2 + d * 0.10, y: 0, w: w * 0.96, d: d * 0.20, h: STOREY_H * 1.65, cap: true, facade: 18, role: 'cloister' });
    } else {
      // (a) Gothic Grey-Stone Parish Church (Church.jpeg)
      facade = 5;
      const naveW = w * 0.68;
      const naveD = d * 0.90;
      const naveDz = -d / 2 + naveD / 2;
      const towerW = naveW * 0.68;
      const towerD = towerW;
      const transW = w * 0.98;
      const transD = d * 0.30;
      const narthexW = naveW * 0.72;
      const narthexD = d * 0.18;
      const apseW = naveW * 0.84;
      const apseD = d * 0.24;
      masses.push({ dx: 0, dz: naveDz, y: 0, w: naveW, d: naveD, h: height, cap: true, role: 'main' });
      masses.push({ dx: 0, dz: -d / 2 + towerD / 2, y: 0, w: towerW, d: towerD, h: towerH, cap: false, role: 'tower' });
      masses.push({ dx: 0, dz: -d * 0.12, y: 0, w: transW, d: transD, h: height * 0.90, cap: true, role: 'transept' });
      masses.push({ dx: 0, dz: d / 2 - narthexD / 2, y: 0, w: narthexW, d: narthexD, h: height * 0.78, cap: true, role: 'narthex' });
      masses.push({ dx: 0, dz: -d / 2 + apseD / 2, y: 0, w: apseW, d: apseD, h: height * 0.80, cap: true, role: 'apse' });
    }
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
    archetype === 'schoolCollegiateGothic' || archetype === 'schoolClassicalRevival' ? 4
    : archetype === 'churchGeorgianSteeple' ? 4
    : archetype === 'policeClassical' ? 2
    : archetype === 'deptBeauxArtsGrand' ? 6
    : archetype === 'policeHQBeauxArts' ? 6
    : archetype === 'fbiHQFortress' ? 6
    : special === 'church' ? 2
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

  const monumentalNoShopSign =
    b.typeId === 'school' ||
    b.typeId === 'cityHall' ||
    b.typeId === 'courthouse' ||
    b.typeId === 'policeHQ' ||
    b.typeId === 'fbiHQ' ||
    b.typeId === 'museum' ||
    b.typeId === 'library';

  return {
    masses,
    facade,
    ...(archetype ? { archetype } : {}),
    base,
    baseHeight,
    sign: !illegal && cls !== 'tenement' && cls !== 'residential' && cls !== 'empty' && special !== 'church' && !monumentalNoShopSign,
    awning: (cls === 'commercial' && base === 'shop' && r01(id, 7) < 0.62) || b.typeId === 'departmentStore',
    fireEscapes: cls === 'tenement' ? Math.min(4, Math.max(2, storeys - 1)) : commercialFireEscapes,
    sawtooth,
    smokestacks: LARGE_SMOKESTACKS.has(b.typeId) ? (r01(id, 109) < 0.38 ? 2 : 1)
      : ['bakers', 'laundry'].includes(b.typeId) ? 1 : 0,
    silos: b.typeId === 'mill' || b.typeId === 'cannery' ? 3
      : ['foundry', 'waterPlant', 'garageDepot'].includes(b.typeId) ? 2 : 0,
    loadingCanopy: LOADING_CANOPY.has(b.typeId) || archetype === 'newspaperPrintingPlant',
    columns,
    pediment: columns > 0 && archetype !== 'fbiHQFortress' && archetype !== 'deptBeauxArtsGrand',
    dome: special === 'cityHall' || special === 'courthouse' || archetype === 'policeHQBeauxArts',
    spire: special === 'church',
    waterTank:
      roof === 'flat' &&
      !illegal &&
      cls !== 'municipal' &&
      cls !== 'charity' &&
      storeys >= 3 &&
      (r01(id, 8) < 0.58 ||
        archetype === 'newspaperBeauxArtsCorner' ||
        archetype === 'deptBeauxArtsGrand' ||
        archetype === 'deptClassicBrick'),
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
