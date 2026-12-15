import { blockRect, cityBlockAt, cityStreetInset } from '../sim/cityLayout';
import { BLOCK_SIZE, CELL, LANE_OFFSET, STREET_WIDTH } from '../sim/constants';
import type { Block, ID, WorldState } from '../sim/types';
import {
  hasAvenueCompression,
  projectedAvenueCenter,
  projectPoint,
  projectRect,
  unprojectX,
  unprojectY,
} from './avenueProjection';
import { riverBank, riverCrossing, type Rect } from './riverBanks';
import { KERB_H, PAVE_W, paveWidth, smoothstep } from './util';

const SLAB_HALF = BLOCK_SIZE / 2 + PAVE_W;

const bankCache = new WeakMap<WorldState, Map<ID, { x: number; y: number; w: number; h: number }[]>>();

/** True for non-bridge avenue blocks (contents 34, 35, 36, 41) that run 100% flush at street grade y = 0. */
export function isFlushAvenueBlock(b: Block | null | undefined): boolean {
  return !!b && b.layout?.use === 'avenue' && !riverCrossing(b);
}

/** Extra outer-sidewalk width on building/park/civic sides directly facing a flush avenue, stopping >= 1.2m clear of LANE_OFFSET. */
export function avenueSidewalkExtra(w: WorldState): number {
  if (!w.cityLayout || hasAvenueCompression(w)) return 0;
  const pave = paveWidth(w);
  const kerbFromLine = STREET_WIDTH / 2 + cityStreetInset(w) - pave;
  return Math.min(1.1, Math.max(0, kerbFromLine - (LANE_OFFSET + 1.2)));
}

export interface BlockSidewalkBounds {
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cz: number;
  westPad: number;
  eastPad: number;
  northPad: number;
  southPad: number;
}

/** Full raised sidewalk slab rectangle around a non-avenue, non-water block, broadening ONLY avenue-facing edges. */
export function blockSidewalkBounds(w: WorldState, b: Block): BlockSidewalkBounds {
  const r = blockRect(b);
  const pave = paveWidth(w);
  const extra = avenueSidewalkExtra(w);
  let westPad = 0, eastPad = 0, northPad = 0, southPad = 0;
  if (extra > 0 && w.cityLayout && b.layout?.use !== 'avenue' && b.layout?.use !== 'water') {
    const spanX = b.layout?.spanX ?? 1;
    const spanY = b.layout?.spanY ?? 1;
    if (b.gx > 0) {
      let ok = true;
      for (let y = b.gy; y < b.gy + spanY; y++) if (!isFlushAvenueBlock(cityBlockAt(w, b.gx - 1, y))) { ok = false; break; }
      if (ok) westPad = extra;
    }
    if (b.gx + spanX < w.gridW) {
      let ok = true;
      for (let y = b.gy; y < b.gy + spanY; y++) if (!isFlushAvenueBlock(cityBlockAt(w, b.gx + spanX, y))) { ok = false; break; }
      if (ok) eastPad = extra;
    }
    if (b.gy > 0) {
      let ok = true;
      for (let x = b.gx; x < b.gx + spanX; x++) if (!isFlushAvenueBlock(cityBlockAt(w, x, b.gy - 1))) { ok = false; break; }
      if (ok) northPad = extra;
    }
    if (b.gy + spanY < w.gridH) {
      let ok = true;
      for (let x = b.gx; x < b.gx + spanX; x++) if (!isFlushAvenueBlock(cityBlockAt(w, x, b.gy + spanY))) { ok = false; break; }
      if (ok) southPad = extra;
    }
  }
  const x = r.x - pave - westPad;
  const y = r.y - pave - northPad;
  const bw = r.w + 2 * pave + westPad + eastPad;
  const bh = r.h + 2 * pave + northPad + southPad;
  return { x, y, w: bw, h: bh, cx: x + bw / 2, cz: y + bh / 2, westPad, eastPad, northPad, southPad };
}

/**
 * Projected 1:1 rigid sidewalk slab rectangle in 3D visual space.
 * Translates the block centre via `projectPoint` while keeping exact `1:1` width and depth.
 */
export function visualBlockSidewalkBounds(w: WorldState, b: Block): BlockSidewalkBounds {
  const sb = blockSidewalkBounds(w, b);
  if (!hasAvenueCompression(w)) return sb;
  const vc = projectPoint(w, { x: sb.cx, y: sb.cz });
  return {
    ...sb,
    x: vc.x - sb.w / 2,
    y: vc.y - sb.h / 2,
    cx: vc.x,
    cz: vc.y,
  };
}

/** Projects river bank pavement slabs into 3D visual space, meeting compressed avenue bridge abutments seamlessly. */
export function visualRiverBanks(w: WorldState, b: Block): Rect[] {
  const raw = riverBank(w, b).banks;
  if (!hasAvenueCompression(w)) return raw;
  const westBridge = b.layout?.use === 'water' && riverCrossing(cityBlockAt(w, b.gx - 1, b.gy));
  const eastBridge = b.layout?.use === 'water' && riverCrossing(cityBlockAt(w, b.gx + 1, b.gy));
  const bridgeHalf = 11.9;
  const kerbOffset = STREET_WIDTH / 2 + cityStreetInset(w) - paveWidth(w);
  const bridgeBankY0 = b.gy * CELL + kerbOffset - 0.1;
  const bridgeBankY1 = (b.gy + 1) * CELL - kerbOffset + 0.1;
  return raw.map((bank) => {
    const pr = projectRect(w, bank);
    let x0 = pr.x;
    let x1 = pr.x + pr.w;
    const inBridgeChannelBanks = bank.y >= bridgeBankY0 && bank.y + bank.h <= bridgeBankY1;
    if (westBridge && inBridgeChannelBanks && Math.abs(bank.x - (b.gx * CELL + kerbOffset)) < 1.0) {
      x0 = Math.min(x0, projectedAvenueCenter(w, 'x', b.gx - 1) + bridgeHalf);
    }
    if (eastBridge && inBridgeChannelBanks && Math.abs((bank.x + bank.w) - ((b.gx + 1) * CELL - kerbOffset)) < 1.0) {
      x1 = Math.max(x1, projectedAvenueCenter(w, 'x', b.gx + 1) - bridgeHalf);
    }
    return { x: x0, y: pr.y, w: Math.max(0.1, x1 - x0), h: pr.h };
  });
}

/** Pavement height with a short visual step at the kerb; movement/collision remain in simulation metres. */
export function streetSurfaceHeight(w: WorldState, x: number, z: number): number {
  if (w.cityLayout) {
    const b = cityBlockAt(w, Math.floor(x / CELL), Math.floor(z / CELL));
    if (b && (b.layout?.use === 'water' || riverCrossing(b))) {
      // On a river block (or under a crossing) only the banks are raised.
      let banks = bankCache.get(w);
      if (!banks) bankCache.set(w, banks = new Map());
      let rects = banks.get(b.id);
      if (!rects) banks.set(b.id, rects = riverBank(w, b).banks);
      for (const r of rects) {
        const inside = Math.min(x - r.x, r.x + r.w - x, z - r.y, r.y + r.h - z);
        if (inside > -.16) return KERB_H * smoothstep(-.16, .16, inside);
      }
      return 0;
    }
    if (!b || b.layout?.use === 'avenue') return 0;
    const sb = blockSidewalkBounds(w, b);
    const inside = Math.min(x - sb.x, sb.x + sb.w - x, z - sb.y, sb.y + sb.h - z);
    return KERB_H * smoothstep(-.16, .16, inside);
  }
  const lx = ((x % CELL) + CELL) % CELL - CELL / 2;
  const lz = ((z % CELL) + CELL) % CELL - CELL / 2;
  const inside = SLAB_HALF - Math.max(Math.abs(lx), Math.abs(lz));
  return KERB_H * smoothstep(-.16, .16, inside);
}

const visualBankCache = new WeakMap<WorldState, Map<ID, Rect[]>>();

/** Pavement height queried directly at 3D visual coordinates `(vx, vz)`. */
export function visualStreetSurfaceHeight(w: WorldState, vx: number, vz: number): number {
  if (!hasAvenueCompression(w)) return streetSurfaceHeight(w, vx, vz);
  const ux = unprojectX(w, vx);
  const uz = unprojectY(w, vz);
  const b = cityBlockAt(w, Math.floor(ux / CELL), Math.floor(uz / CELL));
  if (b && (b.layout?.use === 'water' || riverCrossing(b))) {
    let banks = visualBankCache.get(w);
    if (!banks) visualBankCache.set(w, banks = new Map());
    let rects = banks.get(b.id);
    if (!rects) banks.set(b.id, rects = visualRiverBanks(w, b));
    for (const r of rects) {
      const inside = Math.min(vx - r.x, r.x + r.w - vx, vz - r.y, r.y + r.h - vz);
      if (inside > -.16) return KERB_H * smoothstep(-.16, .16, inside);
    }
    return 0;
  }
  if (!b || b.layout?.use === 'avenue') return 0;
  const sb = visualBlockSidewalkBounds(w, b);
  const inside = Math.min(vx - sb.x, sb.x + sb.w - vx, vz - sb.y, sb.y + sb.h - vz);
  return KERB_H * smoothstep(-.16, .16, inside);
}

