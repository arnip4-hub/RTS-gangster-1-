import { CELL, LANE_OFFSET } from '../sim/constants';
import type { Vec2, WorldState } from '../sim/types';

/**
 * Bijective 1D piecewise-linear avenue axis compression for 40 × 32 original cities.
 *
 * In simulation coordinates, each avenue occupies a full 54m cell `[c * CELL, (c + 1) * CELL]`
 * flanked by two streets (`[c * CELL - 4.5, (c + 1) * CELL + 4.5]`, 63.0m total roadway width).
 * Outside those roadway intervals, the mapping has exact slope `1.0` (`vx = x + shift`),
 * translating every urban/civic/park block, building footprint, sidewalk, hydrant, and lamp
 * rigidly inward with zero scaling distortion while tightening every avenue into an authentic
 * ~23.6m–25.0m 1930s Chicago / New York flush streetcar thoroughfare.
 *
 * Compact cities (`!w.cityLayout?.original`) map through exact identity (`vx = x, vy = y`).
 */

export const AVENUE_SIM_PAD = 4.5;
export const AVENUE_VISUAL_SPAN = 25.0;
export const AVENUE_OUTER_CAR_LANE = 9.4;
export const AVENUE_INNER_CAR_LANE = 6.0;

interface AxisInterval {
  /** Avenue block column or row index. */
  index: number;
  /** Simulation roadway interval [s0, s1] (width 63.0m). */
  s0: number;
  s1: number;
  /** Projected visual interval [v0, v1] (width 25.0m). */
  v0: number;
  v1: number;
  /** Visual centre of the compressed avenue. */
  vCenter: number;
  slope: number;
  invSlope: number;
  shiftBefore: number;
  shiftAfter: number;
}

interface AxisMap {
  intervals: AxisInterval[];
  byIndex: Map<number, AxisInterval>;
}

interface WorldProjection {
  active: boolean;
  x: AxisMap;
  y: AxisMap;
}

const IDENTITY_AXIS: AxisMap = { intervals: [], byIndex: new Map() };
const IDENTITY_PROJ: WorldProjection = { active: false, x: IDENTITY_AXIS, y: IDENTITY_AXIS };

const projectionCache = new WeakMap<WorldState, WorldProjection>();

function buildAxisMap(indices: readonly number[]): AxisMap {
  if (!indices.length) return IDENTITY_AXIS;
  const sorted = [...new Set(indices)].filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!sorted.length) return IDENTITY_AXIS;

  const intervals: AxisInterval[] = [];
  const byIndex = new Map<number, AxisInterval>();
  let shift = 0;
  let lastS1 = -Infinity;

  for (const c of sorted) {
    const s0 = c * CELL - AVENUE_SIM_PAD;
    const s1 = (c + 1) * CELL + AVENUE_SIM_PAD;
    if (s0 <= lastS1) continue;
    const simWidth = s1 - s0;
    const slope = AVENUE_VISUAL_SPAN / simWidth;
    const v0 = s0 + shift;
    const v1 = v0 + AVENUE_VISUAL_SPAN;
    const shiftBefore = shift;
    shift -= simWidth - AVENUE_VISUAL_SPAN;
    const entry: AxisInterval = {
      index: c,
      s0,
      s1,
      v0,
      v1,
      vCenter: (v0 + v1) * 0.5,
      slope,
      invSlope: simWidth / AVENUE_VISUAL_SPAN,
      shiftBefore,
      shiftAfter: shift,
    };
    intervals.push(entry);
    byIndex.set(c, entry);
    lastS1 = s1;
  }

  return intervals.length ? { intervals, byIndex } : IDENTITY_AXIS;
}

function getProjection(w: WorldState | null | undefined): WorldProjection {
  if (!w || typeof w !== 'object') return IDENTITY_PROJ;
  const cached = projectionCache.get(w);
  if (cached) return cached;
  const avenues = w.cityLayout?.original?.avenues;
  if (!avenues) return IDENTITY_PROJ;
  const x = buildAxisMap(avenues.cols ?? []);
  const y = buildAxisMap(avenues.rows ?? []);
  const proj: WorldProjection = {
    active: x.intervals.length > 0 || y.intervals.length > 0,
    x,
    y,
  };
  projectionCache.set(w, proj);
  return proj;
}

function projectAxis(axis: AxisMap, u: number): number {
  const segs = axis.intervals;
  const n = segs.length;
  if (n === 0 || u <= segs[0].s0) return u;
  for (let i = 0; i < n; i++) {
    const seg = segs[i];
    if (u < seg.s1) {
      if (u <= seg.s0) return u + seg.shiftBefore;
      return seg.v0 + (u - seg.s0) * seg.slope;
    }
    if (i + 1 < n && u <= segs[i + 1].s0) {
      return u + seg.shiftAfter;
    }
  }
  return u + segs[n - 1].shiftAfter;
}

function unprojectAxis(axis: AxisMap, vu: number): number {
  const segs = axis.intervals;
  const n = segs.length;
  if (n === 0 || vu <= segs[0].v0) return vu;
  for (let i = 0; i < n; i++) {
    const seg = segs[i];
    if (vu < seg.v1) {
      if (vu <= seg.v0) return vu - seg.shiftBefore;
      return seg.s0 + (vu - seg.v0) * seg.invSlope;
    }
    if (i + 1 < n && vu <= segs[i + 1].v0) {
      return vu - seg.shiftAfter;
    }
  }
  return vu - segs[n - 1].shiftAfter;
}

export function hasAvenueCompression(w: WorldState | null | undefined): boolean {
  return getProjection(w).active;
}

export function projectX(w: WorldState | null | undefined, x: number): number {
  const p = getProjection(w);
  return p.active ? projectAxis(p.x, x) : x;
}

export function projectY(w: WorldState | null | undefined, y: number): number {
  const p = getProjection(w);
  return p.active ? projectAxis(p.y, y) : y;
}

export function projectPoint(w: WorldState | null | undefined, pt: Vec2): Vec2 {
  const p = getProjection(w);
  if (!p.active) return { x: pt.x, y: pt.y };
  return { x: projectAxis(p.x, pt.x), y: projectAxis(p.y, pt.y) };
}

export function unprojectX(w: WorldState | null | undefined, vx: number): number {
  const p = getProjection(w);
  return p.active ? unprojectAxis(p.x, vx) : vx;
}

export function unprojectY(w: WorldState | null | undefined, vy: number): number {
  const p = getProjection(w);
  return p.active ? unprojectAxis(p.y, vy) : vy;
}

export function unprojectPoint(w: WorldState | null | undefined, vpt: Vec2): Vec2 {
  const p = getProjection(w);
  if (!p.active) return { x: vpt.x, y: vpt.y };
  return { x: unprojectAxis(p.x, vpt.x), y: unprojectAxis(p.y, vpt.y) };
}

export function projectRect(
  w: WorldState | null | undefined,
  rect: { x: number; y: number; w: number; h: number },
): { x: number; y: number; w: number; h: number } {
  const p = getProjection(w);
  if (!p.active) return { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
  const x0 = projectAxis(p.x, rect.x);
  const x1 = projectAxis(p.x, rect.x + rect.w);
  const y0 = projectAxis(p.y, rect.y);
  const y1 = projectAxis(p.y, rect.y + rect.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function projectedCitySize(w: WorldState): { width: number; height: number } {
  const rawW = w.gridW * CELL;
  const rawH = w.gridH * CELL;
  const p = getProjection(w);
  if (!p.active) return { width: rawW, height: rawH };
  return { width: projectAxis(p.x, rawW), height: projectAxis(p.y, rawH) };
}

export function projectedAvenueCenter(
  w: WorldState | null | undefined,
  axis: 'x' | 'y',
  avenueIndex: number,
): number {
  const p = getProjection(w);
  const table = axis === 'x' ? p.x : p.y;
  const entry = table.byIndex.get(avenueIndex);
  return entry ? entry.vCenter : (avenueIndex + 0.5) * CELL;
}

function projectTransverseVehicleCoord(axis: AxisMap, coord: number): number {
  const base = projectAxis(axis, coord);
  if (!axis.intervals.length) return base;

  const line = Math.round(coord / CELL);
  const offset = coord - line * CELL;
  const absOff = Math.abs(offset);
  if (absOff > 4.4) return base;

  // Check whether `line` is the left/top flank (`c`) or right/bottom flank (`c + 1`) of an avenue
  const leftFlank = axis.byIndex.get(line);
  const rightFlank = axis.byIndex.get(line - 1);
  if (!leftFlank && !rightFlank) return base;

  // Map [-LANE_OFFSET, +LANE_OFFSET] linearly onto two full-width visual lanes:
  // - left/top flank `line = c`:      -1.95 -> -9.4m, +1.95 -> -6.0m (mid -7.7m, half-sep 1.7m -> 3.4m gap)
  // - right/bottom flank `line = c+1`: -1.95 -> +6.0m, +1.95 -> +9.4m (mid +7.7m, half-sep 1.7m -> 3.4m gap)
  const mid = (AVENUE_OUTER_CAR_LANE + AVENUE_INNER_CAR_LANE) * 0.5; // 7.7m
  const halfSep = (AVENUE_OUTER_CAR_LANE - AVENUE_INNER_CAR_LANE) * 0.5; // 1.7m
  const norm = Math.max(-1.35, Math.min(1.35, offset / LANE_OFFSET));
  const laneVisual = leftFlank
    ? leftFlank.vCenter - mid + norm * halfSep
    : rightFlank!.vCenter + mid + norm * halfSep;

  if (absOff <= 2.6) return laneVisual;
  const t = Math.min(1, (absOff - 2.6) / (4.4 - 2.6));
  const blend = t * t * (3 - 2 * t);
  return laneVisual + (base - laneVisual) * blend;
}

/**
 * Projects a motor vehicle (`carsAt` or `DriverEntry`) into compressed visual space while keeping
 * 1:1 rigid vehicle dimensions and 3.4m full-width opposing lane separation along avenue flanks.
 *
 * `axisX`: true when driving primarily East/West, false when North/South, or a continuous heading
 * angle (in radians, `0` = +Z/South, `±π/2` = ±X/East-West) when passed via `projectVehiclePose`.
 */
export function projectVehiclePoint(
  w: WorldState | null | undefined,
  x: number,
  y: number,
  axisX: boolean,
): Vec2 {
  const p = getProjection(w);
  if (!p.active) return { x, y };
  if (axisX) {
    return {
      x: projectAxis(p.x, x),
      y: projectTransverseVehicleCoord(p.y, y),
    };
  }
  return {
    x: projectTransverseVehicleCoord(p.x, x),
    y: projectAxis(p.y, y),
  };
}

/**
 * Smoothly blends `projectVehiclePoint` across arbitrary vehicle headings (e.g. cars turning
 * around a street corner or parked/pulling in) so turning cars never snap between X and Y axes.
 */
export function projectVehiclePose(
  w: WorldState | null | undefined,
  x: number,
  y: number,
  facingRad: number,
): Vec2 {
  const p = getProjection(w);
  if (!p.active) return { x, y };
  const s = Math.sin(facingRad);
  const axWeight = s * s; // 1 when heading ±X (East/West), 0 when heading ±Z (North/South)
  if (axWeight >= 0.999) return projectVehiclePoint(w, x, y, true);
  if (axWeight <= 0.001) return projectVehiclePoint(w, x, y, false);
  const asX = projectVehiclePoint(w, x, y, true);
  const asZ = projectVehiclePoint(w, x, y, false);
  return {
    x: asZ.x + (asX.x - asZ.x) * axWeight,
    y: asZ.y + (asX.y - asZ.y) * axWeight,
  };
}
