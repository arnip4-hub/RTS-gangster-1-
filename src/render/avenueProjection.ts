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

/**
 * Continuous, strictly monotonic (`slope > 0` everywhere) 1D vehicle coordinate projection.
 *
 * Within each compressed avenue roadway `[c * CELL - 4.5, (c + 1) * CELL + 4.5]` -> `[v0, v1]`:
 *   - `c * CELL - 4.5`       -> `v0` (`vCenter - 12.5m`, exact continuity with `projectAxis` outside)
 *   - `c * CELL - 1.95`      -> `vCenter - 9.4m` (west/north outer driving lane)
 *   - `c * CELL + 1.95`      -> `vCenter - 6.0m` (west/north inner tram-side lane)
 *   - `(c + 1) * CELL - 1.95`-> `vCenter + 6.0m` (east/south inner tram-side lane)
 *   - `(c + 1) * CELL + 1.95`-> `vCenter + 9.4m` (east/south outer driving lane)
 *   - `(c + 1) * CELL + 4.5` -> `v1` (`vCenter + 12.5m`, exact continuity with `projectAxis` outside)
 *
 * Because every piecewise segment has positive slope (`+0.24` to `+1.22`) and the same 1D map applies
 * independently of `axisX` / heading, vehicles NEVER move visually backwards when pulling into kerbs,
 * edging around parked cars, or crossing/turning onto an avenue, and NEVER teleport when `axisX` flips!
 */
function projectVehicleAxis(axis: AxisMap, u: number): number {
  const segs = axis.intervals;
  const n = segs.length;
  if (n === 0 || u <= segs[0].s0) return u;
  for (let i = 0; i < n; i++) {
    const seg = segs[i];
    if (u < seg.s1) {
      if (u <= seg.s0) return u + seg.shiftBefore;
      const c = seg.index;
      const u0 = seg.s0;
      const u1 = c * CELL - LANE_OFFSET;
      const u2 = c * CELL + LANE_OFFSET;
      const u3 = (c + 1) * CELL - LANE_OFFSET;
      const u4 = (c + 1) * CELL + LANE_OFFSET;
      const u5 = seg.s1;

      const w0 = seg.v0;
      const w1 = seg.vCenter - AVENUE_OUTER_CAR_LANE;
      const w2 = seg.vCenter - AVENUE_INNER_CAR_LANE;
      const w3 = seg.vCenter + AVENUE_INNER_CAR_LANE;
      const w4 = seg.vCenter + AVENUE_OUTER_CAR_LANE;
      const w5 = seg.v1;

      if (u <= u1) return w0 + ((u - u0) / (u1 - u0)) * (w1 - w0);
      if (u <= u2) return w1 + ((u - u1) / (u2 - u1)) * (w2 - w1);
      if (u <= u3) return w2 + ((u - u2) / (u3 - u2)) * (w3 - w2);
      if (u <= u4) return w3 + ((u - u3) / (u4 - u3)) * (w4 - w3);
      return w4 + ((u - u4) / (u5 - u4)) * (w5 - w4);
    }
    if (i + 1 < n && u <= segs[i + 1].s0) {
      return u + seg.shiftAfter;
    }
  }
  return u + segs[n - 1].shiftAfter;
}

/**
 * Projects a motor vehicle (`carsAt` or `DriverEntry`) into compressed visual space while keeping
 * 1:1 rigid vehicle dimensions, 3.4m full-width opposing lane separation along avenue flanks, and
 * strict monotonicity (`d(visual)/d(sim) > 0`) across turns, lane changes, and kerb parking.
 */
export function projectVehiclePoint(
  w: WorldState | null | undefined,
  x: number,
  y: number,
  _axisX?: boolean,
): Vec2 {
  const p = getProjection(w);
  if (!p.active) return { x, y };
  return {
    x: projectVehicleAxis(p.x, x),
    y: projectVehicleAxis(p.y, y),
  };
}

/**
 * Projects a motor vehicle at arbitrary heading into compressed visual space with zero corner snapping.
 */
export function projectVehiclePose(
  w: WorldState | null | undefined,
  x: number,
  y: number,
  _facingRad?: number,
): Vec2 {
  return projectVehiclePoint(w, x, y);
}
