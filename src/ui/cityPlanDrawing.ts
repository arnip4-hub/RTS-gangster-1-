import { elevatedRailEnd } from '../sim/cityLayout';
import { CELL, GANG_COLORS, STREET_WIDTH } from '../sim/constants';
import { BUILDING_BY_ID } from '../sim/data/buildings';
import { buildingMapIntel } from '../sim/mapIntel';
import type { Block, Building, BuildingClass, ID, WorldState } from '../sim/types';
import { activeBlocks, blockRect, cityStreetInset } from '../sim/cityLayout';
import { cityTramLines } from '../sim/trams';
import { riverBank, riverCrossing } from '../render/riverBanks';
import { paveWidth } from '../render/util';
import { cityZones } from '../sim/zones';
import { FACING_YAW, lotFacing, profileForLot, type Mass, type Profile } from '../render/profile';

/**
 * The City Plan, drawn after the original's organizer map: dark asphalt
 * streets, rooftops seen from above, a continuous river and elevated railway,
 * and icon tiles for the city's key buildings — in clean vector detail.
 */
export const PLAN = {
  paper: '#f4efdf', ground: '#2b2c2d', road: '#46484a', pavement: '#5c5a55', lane: '#8d8b82',
  ink: '#1f2422', label: '#e8e2d2', muted: '#62685e', edge: '#b7ac95',
  // Chosen and choosable sites in colours no gang wears (red, green, blue,
  // orange), so a selection never reads as somebody's territory.
  selected: '#e2338c', target: '#1fb5aa',
  park: '#56643b', parkPath: '#8b8565', tree: '#3c4829', plaza: '#8a8378',
  water: '#2f5f5c', waterLight: '#4c7d78', bank: '#5f5a50', rail: '#2a2724', sleeper: '#7a6248',
  cinder: '#3f4241', harbor: '#494943', quay: '#817b6e', timber: '#594536', steel: '#303837',
};

/**
 * Plan geometry. The street view keeps wide streets for traffic, but the
 * original organizer map shows blocks nearly touching across narrow streets.
 * The plan draws each block across its whole cell less this margin, and maps
 * parcels into it proportionally.
 */
export const PLAN_STREET_HALF = 4.2;
type Rect = { x: number; y: number; w: number; h: number };
export function planBlockRect(b: Block): Rect {
  const sx = b.layout?.spanX ?? 1, sy = b.layout?.spanY ?? 1;
  return { x: b.gx * CELL + PLAN_STREET_HALF, y: b.gy * CELL + PLAN_STREET_HALF,
    w: sx * CELL - PLAN_STREET_HALF * 2, h: sy * CELL - PLAN_STREET_HALF * 2 };
}
/** A street-view rectangle inside `b`, placed in the block's plan rectangle. */
export function toPlanRect(b: Block, r: Rect): Rect {
  const from = blockRect(b), to = planBlockRect(b), kx = to.w / from.w, ky = to.h / from.h;
  return { x: to.x + (r.x - from.x) * kx, y: to.y + (r.y - from.y) * ky, w: r.w * kx, h: r.h * ky };
}
/** The street-view point under a plan point inside `b` (for hit-testing). */
export function fromPlanPoint(b: Block, p: { x: number; y: number }): { x: number; y: number } {
  const from = blockRect(b), to = planBlockRect(b);
  return { x: from.x + (p.x - to.x) * from.w / to.w, y: from.y + (p.y - to.y) * from.h / to.h };
}

/** Legend swatches: the dominant roof tone of each class. */
export const SITE_COLORS: Record<BuildingClass, string> = {
  commercial: '#7a6b5e', tenement: '#5a524b', industrial: '#5a6f78', municipal: '#a39b8c',
  charity: '#8a7f73', illegal: '#3b3632', empty: '#6a5f4c', residential: '#6b5647',
};

const ROOFS: Record<BuildingClass, string[]> = {
  commercial: ['#8f877d', '#a39a8e', '#6e6259', '#7f7263', '#b0a697', '#5f5852', '#958574', '#c2b8a8'],
  tenement: ['#5e5853', '#6d655d', '#534d48', '#7a7066'],
  residential: ['#7d5f4a', '#6b5647', '#8a6a52', '#5f4b3e', '#94735a'],
  industrial: ['#546b75', '#5f7680', '#6a8089', '#4c6069'],
  municipal: ['#a39b8c', '#9c9486', '#aaa293'],
  charity: ['#8a7f73', '#82776b'],
  illegal: ['#3b3632'],
  empty: ['#6a5f4c', '#645a48'],
};

/** Deterministic 0..1 noise from a building id and a salt. */
function r01(id: number, salt: number): number {
  let h = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(salt + 0x165667b1, 0xc2b2ae35);
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12;
  return (h >>> 0) / 4294967296;
}

function shade(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  const f = (c: number) => Math.max(0, Math.min(255, Math.round(c + (amount > 0 ? (255 - c) * amount : c * amount))));
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

/** Key buildings shown as icon tiles, like the original organizer map. */
export type PlanIcon =
  | 'hq'
  | 'cityHall'
  | 'courthouse'
  | 'police'
  | 'hospital'
  | 'church'
  | 'bank'
  | 'docks'
  | 'railroad'
  | 'newspaper'
  | 'fire'
  | 'school'
  | 'fbi'
  | 'policeStation'
  | 'orphanage'
  | 'departmentStore'
  | 'powerPlant'
  | 'waterPlant'
  | 'labourExchange'
  | 'hotel';
export function planIcon(b: Building): PlanIcon | null {
  const t = BUILDING_BY_ID[b.typeId];
  switch (t?.special) {
    case 'cityHall': return 'cityHall';
    case 'courthouse': return 'courthouse';
    case 'policeHQ': return 'police';
    case 'policeStation': return 'policeStation';
    case 'hospital': return 'hospital';
    case 'church': return 'church';
    case 'bank': return 'bank';
    case 'docks': return 'docks';
    case 'railroad': return 'railroad';
    case 'newspaper': return 'newspaper';
    case 'orphanage': return 'orphanage';
  }
  if (b.typeId === 'firehouse') return 'fire';
  if (b.typeId === 'school') return 'school';
  if (b.typeId === 'fbiHQ') return 'fbi';
  if (b.typeId === 'orphanage') return 'orphanage';
  if (b.typeId === 'departmentStore') return 'departmentStore';
  if (b.typeId === 'powerPlant') return 'powerPlant';
  if (b.typeId === 'waterPlant') return 'waterPlant';
  if (b.typeId === 'labourExchange') return 'labourExchange';
  if (b.typeId === 'hotelLarge') return 'hotel';
  return null;
}
/** Kept for callers that only need to know whether a site is a public landmark. */
export function planLandmark(b: Building): string | null { return planIcon(b); }

// ---------------------------------------------------------------- the network

/** Streets, pavements, avenues, parks, plazas and the river: everything under the rooftops. */
export function drawCityLandscape(ctx: CanvasRenderingContext2D, w: WorldState,
  X: (x: number) => number, Y: (y: number) => number, S: (n: number) => number): void {
  const blocks = activeBlocks(w), px = S(1), zones = cityZones(w);
  // Asphalt across the whole city; each block then sits on its pavement.
  ctx.fillStyle = PLAN.road;
  ctx.fillRect(X(0), Y(0), X(w.gridW * CELL) - X(0), Y(w.gridH * CELL) - Y(0));
  // The original city's wide stone pavements and narrow carriageways.
  const pave = Math.max(1, S(w.cityLayout?.original ? 2.4 : 1.4));
  for (const b of blocks) {
    const use = b.layout?.use;
    if (use === 'avenue' || use === 'water') continue;
    const r = planBlockRect(b);
    const rx = X(r.x), ry = Y(r.y), rw = X(r.x + r.w) - rx, rh = Y(r.y + r.h) - ry;
    ctx.fillStyle = PLAN.pavement;
    ctx.fillRect(rx - pave, ry - pave, rw + pave * 2, rh + pave * 2);
  }
  // Broad tonal zoning under the parcel roofs: cinder in the heavy belt and
  // salt-weathered stone/gravel on the working waterfront.
  for (const b of blocks) {
    if (!zones.industrialBeltBlocks.has(b.id) && !zones.harborBlocks.has(b.id) && !zones.riverfrontBlocks.has(b.id)) continue;
    if (b.layout?.use === 'water' || b.layout?.use === 'avenue') continue;
    const r = planBlockRect(b);
    const rx = X(r.x), ry = Y(r.y);
    ctx.fillStyle = zones.harborBlocks.has(b.id) || zones.riverfrontBlocks.has(b.id) ? PLAN.harbor : PLAN.cinder;
    ctx.fillRect(rx, ry, X(r.x + r.w) - rx, Y(r.y + r.h) - ry);
  }
  // Grand Avenue kerbs (rust-red boulevard shoulders) and lane markings.
  if (w.cityLayout?.original) {
    const kerbW = Math.max(1, S(1.6));
    ctx.fillStyle = '#8b473a';
    for (const b of blocks) {
      if (b.layout?.use !== 'avenue' || !b.original) continue;
      const c = b.original.content;
      const x0 = X(b.gx * CELL), y0 = Y(b.gy * CELL);
      const x1 = X((b.gx + 1) * CELL), y1 = Y((b.gy + 1) * CELL);
      if (c === 34 || c === 41) {
        ctx.fillRect(x0, y0, x1 - x0, kerbW);
        ctx.fillRect(x0, y1 - kerbW, x1 - x0, kerbW);
      } else if (c === 35) {
        ctx.fillRect(x0, y0, kerbW, y1 - y0);
        ctx.fillRect(x1 - kerbW, y0, kerbW, y1 - y0);
      }
    }
  }
  if (px * CELL >= 22) {
    ctx.strokeStyle = PLAN.lane; ctx.lineWidth = Math.max(1, S(.35)); ctx.setLineDash([S(3), S(3)]);
    ctx.beginPath();
    for (const b of blocks) {
      if (b.layout?.use !== 'avenue' || !b.original) continue;
      const c = b.original.content, x0 = b.gx * CELL, y0 = b.gy * CELL;
      if (c === 34 || c === 41) { ctx.moveTo(X(x0), Y(y0 + CELL / 2)); ctx.lineTo(X(x0 + CELL), Y(y0 + CELL / 2)); }
      if (c === 35) { ctx.moveTo(X(x0 + CELL / 2), Y(y0)); ctx.lineTo(X(x0 + CELL / 2), Y(y0 + CELL)); }
    }
    ctx.stroke(); ctx.setLineDash([]);
  }
  drawRiver(ctx, w, X, Y, S);

  for (const b of blocks) {
    const use = b.layout?.use;
    if (!use || use === 'urban' || use === 'civic' || use === 'avenue' || use === 'water') continue;
    const r = planBlockRect(b), x = X(r.x), y = Y(r.y), width = X(r.x + r.w) - x, height = Y(r.y + r.h) - y;
    if (use === 'plaza') {
      ctx.fillStyle = PLAN.plaza; ctx.fillRect(x, y, width, height);
      if (width >= 20) {
        ctx.strokeStyle = shade(PLAN.plaza, -.12); ctx.lineWidth = 1; ctx.beginPath();
        for (let i = 1; i < 6; i++) {
          ctx.moveTo(x + width * i / 6, y); ctx.lineTo(x + width * i / 6, y + height);
          ctx.moveTo(x, y + height * i / 6); ctx.lineTo(x + width, y + height * i / 6);
        }
        ctx.stroke();
      }
      continue;
    }
    // Parkland: lawn, crossing paths, a boundary walk and tree crowns.
    ctx.fillStyle = PLAN.park; ctx.fillRect(x, y, width, height);
    ctx.strokeStyle = PLAN.parkPath; ctx.lineWidth = Math.max(1, S(2.4));
    ctx.beginPath();
    ctx.moveTo(x + width / 2, y); ctx.lineTo(x + width / 2, y + height);
    ctx.moveTo(x, y + height / 2); ctx.lineTo(x + width, y + height / 2);
    ctx.stroke();
    if (width >= 24) {
      ctx.lineWidth = Math.max(1, S(1.6)); ctx.strokeRect(x + width * .12, y + height * .12, width * .76, height * .76);
      const n = Math.round((r.w + r.h) / 7);
      for (let i = 0; i < n; i++) {
        const tx = x + width * (.05 + r01(b.id, i) * .9), ty = y + height * (.05 + r01(b.id, i + 99) * .9);
        const rad = Math.max(1.2, S(2.2 + r01(b.id, i + 7) * 1.4));
        ctx.fillStyle = PLAN.tree; ctx.beginPath(); ctx.arc(tx, ty, rad, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = shade(PLAN.park, .18); ctx.beginPath(); ctx.arc(tx - rad * .3, ty - rad * .3, rad * .45, 0, Math.PI * 2); ctx.fill();
      }
    }
    if (b.layout?.name && width >= 60) label(ctx, b.layout.name, x + width / 2, y + height * .5, width - 6, true);
  }
  // Tram routes: the original city's avenues, compact cities' two lines.
  for (const line of cityTramLines(w)) {
    ctx.strokeStyle = line.color; ctx.lineWidth = Math.max(1.3, S(.7));
    ctx.beginPath(); line.points.forEach((p, i) => i ? ctx.lineTo(X(p.x), Y(p.y)) : ctx.moveTo(X(p.x), Y(p.y))); ctx.stroke();
    for (const stop of line.stops) {
      ctx.beginPath(); ctx.arc(X(stop.pos.x), Y(stop.pos.y), S(54) > 45 ? 3 : 2, 0, Math.PI * 2);
      ctx.fillStyle = PLAN.label; ctx.fill(); ctx.lineWidth = 1.1; ctx.stroke();
    }
  }
  ctx.textAlign = 'left'; ctx.textBaseline = 'top';
}

/** The river channel, raised bank pavements, convex corner railings/bulkheads, and bridges across it. */
function drawRiver(ctx: CanvasRenderingContext2D, w: WorldState,
  X: (x: number) => number, Y: (y: number) => number, S: (n: number) => number): void {
  const wet = (b: Block | undefined) => !!b && (b.layout?.use === 'water' || riverCrossing(b));
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w.gridW && y < w.gridH ? w.blocks[y * w.gridW + x] : undefined;
  const river = w.blocks.filter(wet);
  if (!river.length) return;
  if (w.cityLayout?.original?.metropolisLayout === 'harbor') {
    const south = Y(w.gridH * CELL);
    ctx.fillStyle = PLAN.water;
    const width = ctx.canvas.width, bottom = ctx.canvas.height;
    ctx.fillRect(0, south, width, Math.max(0, bottom - south));
    const west = Y(river.find(b => b.gx === 0)!.gy * CELL);
    const east = Y(river.find(b => b.gx === w.gridW - 1)!.gy * CELL);
    const left = X(0), right = X(w.gridW * CELL);
    if (left > 0) ctx.fillRect(0, west, left, south - west);
    if (right < width) ctx.fillRect(right, east, width - right, south - east);
  }

  const plot = STREET_WIDTH / 2 + cityStreetInset(w);
  const kerb = plot - paveWidth(w);
  const eps = 0.45;

  // 1. Raised riverbank pavements (including L-shaped convex corner wraps; zero street-intersection overlap).
  ctx.fillStyle = PLAN.bank;
  for (const b of river) {
    const rb = riverBank(w, b);
    const crossing = riverCrossing(b);
    const westBridge = !crossing && riverCrossing(at(b.gx - 1, b.gy));
    const eastBridge = !crossing && riverCrossing(at(b.gx + 1, b.gy));
    const x0 = b.gx * CELL, y0 = b.gy * CELL, x1 = x0 + CELL, y1 = y0 + CELL;
    const bridgeBankY0 = y0 + kerb - 0.1, bridgeBankY1 = y1 - kerb + 0.1;

    for (const rawBank of rb.banks) {
      let bx0 = rawBank.x, bx1 = rawBank.x + rawBank.w;
      const by0 = rawBank.y, by1 = rawBank.y + rawBank.h;
      const inBridgeBanks = by0 >= bridgeBankY0 && by1 <= bridgeBankY1;
      if ((crossing || westBridge) && inBridgeBanks && Math.abs(bx0 - (x0 + kerb)) < 0.5) bx0 = x0;
      if ((crossing || eastBridge) && inBridgeBanks && Math.abs(bx1 - (x1 - kerb)) < 0.5) bx1 = x1;

      const px0 = X(bx0) - (bx0 === x0 && b.gx > 0 ? eps : 0);
      const px1 = X(bx1) + (bx1 === x1 && b.gx + 1 < w.gridW ? eps : 0);
      const py0 = Y(by0) - (by0 === y0 && b.gy > 0 ? eps : 0);
      const py1 = Y(by1) + ((by1 === y1 && b.gy + 1 < w.gridH) || Math.abs(by1 - (y0 + kerb)) < 0.05 || Math.abs(by1 - (y1 - kerb)) < 0.05 ? eps : 0);
      ctx.fillRect(px0, py0, Math.max(0.5, px1 - px0), Math.max(0.5, py1 - py0));
    }
  }

  // 2. Notched open river water (never poking into convex 90-degree street intersections).
  ctx.fillStyle = PLAN.water;
  for (const b of river) {
    const rb = riverBank(w, b);
    const crossing = riverCrossing(b);
    const westBridge = !crossing && riverCrossing(at(b.gx - 1, b.gy));
    const eastBridge = !crossing && riverCrossing(at(b.gx + 1, b.gy));
    const x0 = b.gx * CELL, y0 = b.gy * CELL, x1 = x0 + CELL, y1 = y0 + CELL;
    const bridgeWaterY0 = y0 + plot - 0.1, bridgeWaterY1 = y1 - plot + 0.1;

    for (const rawSub of rb.waterRects) {
      let wx0 = rawSub.x, wx1 = rawSub.x + rawSub.w;
      const wy0 = rawSub.y, wy1 = rawSub.y + rawSub.h;
      const inBridgeChannel = wy0 >= bridgeWaterY0 && wy1 <= bridgeWaterY1;
      if ((crossing || westBridge) && inBridgeChannel && Math.abs(wx0 - rb.water.x) < 0.5) wx0 = x0;
      if ((crossing || eastBridge) && inBridgeChannel && Math.abs(wx1 - (rb.water.x + rb.water.w)) < 0.5) wx1 = x1;

      const px0 = X(wx0) - (wx0 === x0 && b.gx > 0 ? eps : 0);
      const px1 = X(wx1) + (wx1 === x1 && b.gx + 1 < w.gridW ? eps : 0);
      const py0 = Y(wy0) - ((wy0 === y0 && b.gy > 0) || wy0 > rb.water.y + 0.05 ? eps : 0);
      const py1 = Y(wy1) + ((wy1 === y1 && b.gy + 1 < w.gridH) || wy1 < rb.water.y + rb.water.h - 0.05 ? eps : 0);
      ctx.fillRect(px0, py0, Math.max(0.5, px1 - px0), Math.max(0.5, py1 - py0));
    }
  }

  // Mid-channel current dashes when zoomed in.
  if (S(CELL) >= 28) {
    const centre = (b: Block) => [X((b.gx + .5) * CELL), Y((b.gy + .5) * CELL)] as const;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const b of river) {
      const [cx, cy] = centre(b);
      for (const [dx, dy] of [[1, 0], [0, 1]]) {
        const n = at(b.gx + dx, b.gy + dy);
        if (!wet(n)) continue;
        const [nx, ny] = centre(n!);
        ctx.moveTo(cx, cy);
        ctx.lineTo(nx, ny);
      }
      if (b.gx === 0) { ctx.moveTo(cx, cy); ctx.lineTo(X(0), cy); }
      if (b.gx === w.gridW - 1) { ctx.moveTo(cx, cy); ctx.lineTo(X(w.gridW * CELL), cy); }
    }
    ctx.strokeStyle = PLAN.waterLight;
    ctx.lineWidth = Math.max(1, S(.8));
    ctx.setLineDash([S(5), S(9)]);
    ctx.stroke();
    ctx.restore();
  }

  // 3. Working quays, finger piers, industrial canal bulkheads, corner bulkheads, and iron embankment railings.
  for (const b of w.blocks.filter(block => block.layout?.use === 'water')) {
    const rb = riverBank(w, b);
    const x0 = b.gx * CELL, y0 = b.gy * CELL, x1 = x0 + CELL, y1 = y0 + CELL;
    const westBridge = riverCrossing(at(b.gx - 1, b.gy));
    const eastBridge = riverCrossing(at(b.gx + 1, b.gy));
    const bridgeY0 = y0 + plot - 0.1, bridgeY1 = y1 - plot + 0.1;

    for (const wharf of rb.quays) {
      const q = { ...wharf.quay };
      if (wharf.edge === 'N' || wharf.edge === 'S') {
        if (westBridge && Math.abs(q.x - rb.water.x) < 0.5) { const rEdge = q.x + q.w; q.x = x0; q.w = rEdge - x0; }
        if (eastBridge && Math.abs(q.x + q.w - (rb.water.x + rb.water.w)) < 0.5) q.w = x1 - q.x;
      }
      const qx = X(q.x), qy = Y(q.y);
      ctx.fillStyle = PLAN.quay; ctx.fillRect(qx, qy, X(q.x + q.w) - qx, Y(q.y + q.h) - qy);
      ctx.fillStyle = PLAN.timber;
      for (const pier of wharf.piers) {
        const px0 = X(pier.x), py0 = Y(pier.y);
        ctx.fillRect(px0, py0, X(pier.x + pier.w) - px0, Y(pier.y + pier.h) - py0);
      }
      const horizontal = wharf.edge === 'N' || wharf.edge === 'S';
      const cx = X(horizontal ? q.x + q.w * .52 : q.x + q.w / 2);
      const cy = Y(horizontal ? q.y + q.h / 2 : q.y + q.h * .52);
      const dx = wharf.edge === 'W' ? 1 : wharf.edge === 'E' ? -1 : 0;
      const dy = wharf.edge === 'N' ? 1 : wharf.edge === 'S' ? -1 : 0;
      ctx.strokeStyle = PLAN.steel; ctx.lineWidth = Math.max(1, S(.55)); ctx.beginPath();
      ctx.moveTo(cx - S(dx * 2), cy - S(dy * 2)); ctx.lineTo(cx + S(dx * 8), cy + S(dy * 8)); ctx.stroke();
      ctx.fillStyle = PLAN.steel; ctx.fillRect(cx - S(.8), cy - S(.8), S(1.6), S(1.6));
    }
    for (const cw of rb.canalWharves) {
      const bh = { ...cw.bulkhead }, ap = cw.apron;
      if (cw.edge === 'N' || cw.edge === 'S') {
        if (westBridge && Math.abs(bh.x - rb.water.x) < 0.5) { const rEdge = bh.x + bh.w; bh.x = x0; bh.w = rEdge - x0; }
        if (eastBridge && Math.abs(bh.x + bh.w - (rb.water.x + rb.water.w)) < 0.5) bh.w = x1 - bh.x;
      }
      const bx0 = X(bh.x), by0 = Y(bh.y), bw0 = X(bh.x + bh.w) - bx0, bh0 = Y(bh.y + bh.h) - by0;
      ctx.fillStyle = PLAN.quay; ctx.fillRect(bx0, by0, bw0, bh0);
      if (ap.w > 0.5 && ap.h > 0.5) {
        const ax0 = X(ap.x), ay0 = Y(ap.y);
        ctx.fillStyle = PLAN.timber;
        ctx.fillRect(ax0, ay0, X(ap.x + ap.w) - ax0, Y(ap.y + ap.h) - ay0);
      }
      if (S(CELL) >= 18) {
        const horizontal = cw.edge === 'N' || cw.edge === 'S';
        const span = horizontal ? bh.w : bh.h;
        ctx.fillStyle = PLAN.steel;
        const rDot = Math.max(0.8, S(0.45));
        for (let along = 4; along < span - 3; along += 8) {
          const px = X(horizontal ? bh.x + along : bh.x + bh.w / 2);
          const py = Y(horizontal ? bh.y + bh.h / 2 : bh.y + along);
          ctx.fillRect(px - rDot / 2, py - rDot / 2, rDot, rDot);
        }
      }
    }
    for (const cb of rb.cornerBulkheads) {
      const cbx = X(cb.x), cby = Y(cb.y);
      ctx.fillStyle = PLAN.quay;
      ctx.fillRect(cbx, cby, X(cb.x + cb.w) - cbx, Y(cb.y + cb.h) - cby);
    }
    if (S(CELL) >= 18) {
      const rDot = Math.max(0.8, S(0.45));
      ctx.fillStyle = PLAN.steel;
      for (const cInfo of rb.corners) {
        if (cInfo.kind === 'railing') continue;
        const intoX = cInfo.apexX > cInfo.cellX ? 1 : -1;
        const intoY = cInfo.apexY > cInfo.cellY ? 1 : -1;
        const bx = X(cInfo.apexX - intoX * 0.72);
        const by = Y(cInfo.apexY - intoY * 0.72);
        ctx.fillRect(bx - rDot / 2, by - rDot / 2, rDot, rDot);
      }
    }

    // Iron embankment railings wrapping continuously along non-working banks and around every convex land corner.
    if (rb.railings.length) {
      ctx.save();
      ctx.lineCap = 'square';
      ctx.strokeStyle = PLAN.ink;
      ctx.lineWidth = Math.max(0.9, S(0.48));
      ctx.beginPath();
      for (const rl of rb.railings) {
        const isVertical = Math.abs(rl.x1 - rl.x0) < 0.05;
        const inBridgeSpanY = Math.min(rl.y0, rl.y1) >= bridgeY0 && Math.max(rl.y0, rl.y1) <= bridgeY1;
        if (isVertical && inBridgeSpanY && westBridge && Math.abs(rl.x0 - rb.water.x) < 0.5) continue;
        if (isVertical && inBridgeSpanY && eastBridge && Math.abs(rl.x0 - (rb.water.x + rb.water.w)) < 0.5) continue;
        let rx0 = rl.x0, rx1 = rl.x1;
        if (!isVertical) {
          if (westBridge && Math.abs(Math.min(rx0, rx1) - rb.water.x) < 0.5) {
            if (rx0 <= rx1) rx0 = x0; else rx1 = x0;
          }
          if (eastBridge && Math.abs(Math.max(rx0, rx1) - (rb.water.x + rb.water.w)) < 0.5) {
            if (rx1 >= rx0) rx1 = x1; else rx0 = x1;
          }
        }
        ctx.moveTo(X(rx0), Y(rl.y0));
        ctx.lineTo(X(rx1), Y(rl.y1));
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  // 4. Bridges: avenue carriageway and elevated rail decks spanning cleanly over the channel.
  for (const b of river) {
    const c = b.original?.content;
    if (c !== 37 && c !== 40) continue;
    const x = X(b.gx * CELL), y = Y(b.gy * CELL);
    const cellW = X((b.gx + 1) * CELL) - x, cellH = Y((b.gy + 1) * CELL) - y;
    const deckW = c === 40 ? S(CELL) * .22 : Math.max(S(20), cellW * .92);
    ctx.fillStyle = c === 40 ? PLAN.rail : PLAN.road;
    ctx.fillRect(x + (cellW - deckW) / 2, y, deckW, cellH);
    ctx.strokeStyle = shade(PLAN.pavement, .25); ctx.lineWidth = Math.max(1, S(.8));
    ctx.beginPath();
    ctx.moveTo(x + (cellW - deckW) / 2, y + cellH * .18); ctx.lineTo(x + (cellW - deckW) / 2, y + cellH * .82);
    ctx.moveTo(x + (cellW + deckW) / 2, y + cellH * .18); ctx.lineTo(x + (cellW + deckW) / 2, y + cellH * .82);
    ctx.stroke();
  }
}

/** The elevated railway and its station, drawn above the rooftops. */
export function drawElevatedRail(ctx: CanvasRenderingContext2D, w: WorldState,
  X: (x: number) => number, Y: (y: number) => number, S: (n: number) => number): void {
  const col = w.cityLayout?.original?.railColumn;
  if (col == null) return;
  const x = X((col + .5) * CELL), band = Math.max(2, S(5.5));
  const y0 = Y(0), railH = Y(elevatedRailEnd(w)) - y0;
  ctx.fillStyle = 'rgba(0,0,0,.28)'; ctx.fillRect(x - band / 2 + S(1.2), y0, band, railH);
  ctx.fillStyle = PLAN.rail; ctx.fillRect(x - band / 2, y0, band, railH);
  if (S(CELL) >= 20) {
    ctx.strokeStyle = PLAN.sleeper; ctx.lineWidth = Math.max(1, S(.6)); ctx.beginPath();
    for (let m = y0; m < y0 + railH; m += Math.max(1.5, S(2.4))) { ctx.moveTo(x - band / 2, m); ctx.lineTo(x + band / 2, m); }
    ctx.stroke();
    ctx.strokeStyle = '#9a9a92'; ctx.lineWidth = Math.max(.6, S(.25)); ctx.beginPath();
    for (const o of [-.25, .25]) { ctx.moveTo(x + band * o, y0); ctx.lineTo(x + band * o, y0 + railH); }
    ctx.stroke();
  }
  const station = w.cityLayout?.original?.station;
  if (station) {
    const sx = X((station.x + .5) * CELL), sy = Y((station.y + .5) * CELL), pw = S(CELL * .5), ph = S(CELL * .8);
    ctx.fillStyle = '#6d6356'; ctx.fillRect(sx - pw / 2, sy - ph / 2, pw, ph);
    ctx.fillStyle = PLAN.rail; ctx.fillRect(sx - band / 2, sy - ph / 2, band, ph);
  }
}

// ---------------------------------------------------------------- rooftops

const INDUSTRIAL_ROOF_TYPES = new Set([
  'warehouse', 'foundry', 'mill', 'cannery', 'iceHouse', 'haulageCompany', 'garageDepot',
  'docks', 'powerPlant', 'waterPlant', 'autoShop', 'hardwareStore', 'printers', 'plumbers', 'tradeUnion',
]);

/** One parcel's rooftop, seen from above, with ownership and targeting on top. */
export function drawPlanLot(ctx: CanvasRenderingContext2D, w: WorldState, b: Building,
  x: number, y: number, s: number, viewer: ID, valid: boolean, picked: boolean, heatMap = false, height = s,
  /** The building this lot is part of (premises.ts siteBuilding): whose it is and how it is roofed. */
  site: Building = b): void {
  const intel = buildingMapIntel(site, viewer);
  const owner = intel.ownerGangId != null ? w.gangs[intel.ownerGangId] : null;
  const protector = intel.protectionGangId != null ? w.gangs[intel.protectionGangId] : null;
  // A hidden illegal business looks like the yard it sits in.
  const rawCls: BuildingClass = intel.siteKnown ? site.cls : 'empty';
  const zones = cityZones(w);
  const block = w.blocks[b.blockId];
  const inIndustrialZone = block?.district === 'industrial' || zones.industrialBeltBlocks.has(b.blockId) || zones.riverfrontBlocks.has(b.blockId);
  const cls: BuildingClass =
    rawCls !== 'empty' && rawCls !== 'illegal' && (INDUSTRIAL_ROOF_TYPES.has(site.typeId) && (rawCls === 'industrial' || inIndustrialZone))
      ? 'industrial'
      : rawCls;
  const lot = w.lots[b.lotId];
  const flushPartyWall =
    lot != null &&
    lot.index !== 4 &&
    (b.cls === 'commercial' || b.cls === 'tenement' || b.cls === 'residential' || b.typeId === 'departmentStore');
  const gap = flushPartyWall ? 0 : Math.max(.5, Math.min(1.6, Math.min(s, height) * .05));
  const rx = x + gap, ry = y + gap, rw = s - gap * 2, rh = height - gap * 2;
  if (rw <= 0 || rh <= 0) return;
  let roofRects: Rect[] = [{ x: rx, y: ry, w: rw, h: rh }];
  if (b.state === 'destroyed') drawRubble(ctx, b.id, rx, ry, rw, rh);
  else {
    if (lot) {
      const facing = lotFacing(lot, block?.center, b.id), yaw = FACING_YAW[facing];
      const relX = block ? (lot.center.x - block.center.x) * Math.cos(yaw) - (lot.center.y - block.center.y) * Math.sin(yaw) : 0;
      const profile = profileForLot(b, BUILDING_BY_ID[b.typeId], lot, facing, {
        district: block?.district, waterfront: zones.harborBlocks.has(b.blockId) || zones.riverfrontBlocks.has(b.blockId),
        isCornerLot: [0, 2, 6, 8].includes(lot.index), cornerSide: relX < 0 ? -1 : 1,
        landValue: block?.landValue, squalor: block?.squalor,
        elongatedBlock: (block?.layout?.spanX ?? 1) >= 2 || (block?.layout?.spanY ?? 1) >= 2,
      });
      roofRects = profile.masses.map(mass => planMassRect(mass, profile, facing, rx, ry, rw, rh));
      drawProfileRoof(ctx, b, cls, rx, ry, rw, rh, profile, facing, roofRects, inIndustrialZone);
    } else drawRoofMass(ctx, b, cls, rx, ry, rw, rh, inIndustrialZone);
  }
  if (b.state === 'damaged') {
    ctx.fillStyle = 'rgba(20,14,10,.45)'; ctx.beginPath();
    ctx.ellipse(rx + rw * .6, ry + rh * .45, rw * .32, rh * .28, .4, 0, Math.PI * 2); ctx.fill();
  }
  if (heatMap) { ctx.fillStyle = 'rgba(20,22,24,.25)'; ctx.fillRect(rx, ry, rw, rh); }
  if (owner) {
    const hex = GANG_COLORS[owner.color].hex;
    ctx.save(); ctx.beginPath(); for (const r of roofRects) ctx.rect(r.x, r.y, r.w, r.h); ctx.clip();
    ctx.fillStyle = hex; ctx.globalAlpha = .55; ctx.fillRect(rx, ry, rw, rh); ctx.restore(); ctx.globalAlpha = 1;
    ctx.strokeStyle = shade(hex, .35); ctx.lineWidth = Math.max(1, Math.min(2, rw * .08));
    for (const r of roofRects) ctx.strokeRect(r.x + .5, r.y + .5, Math.max(0, r.w - 1), Math.max(0, r.h - 1));
  }
  if (protector) {
    ctx.strokeStyle = GANG_COLORS[protector.color].hex;
    ctx.lineWidth = Math.max(1.5, Math.min(2.5, s * .12));
    ctx.strokeRect(x + .5, y + .5, s - 1, height - 1);
    if (site.protection?.refusing) {
      ctx.strokeStyle = PLAN.label; ctx.setLineDash([2, 2]);
      ctx.strokeRect(x + .5, y + .5, s - 1, height - 1); ctx.setLineDash([]);
    }
  }
  if (valid && !picked) {
    // Choosable: a teal outline only, so the building's own colour stays
    // readable underneath; chosen sites alone are filled (magenta).
    ctx.strokeStyle = PLAN.target; ctx.lineWidth = Math.max(1.5, Math.min(2.5, s * .1));
    ctx.strokeRect(x + 1, y + 1, s - 2, height - 2);
  }
  if (picked) drawPlanSelection(ctx, x, y, s, height);
}

function planMassRect(m: Mass, p: Profile, facing: NonNullable<ReturnType<typeof lotFacing>>,
  x: number, y: number, w: number, h: number): Rect {
  let cx: number, cy: number, rw: number, rh: number;
  if (facing === 'south') {
    cx = x + (.5 + m.dx / p.width) * w; cy = y + (.5 + m.dz / p.depth) * h;
    rw = m.w / p.width * w; rh = m.d / p.depth * h;
  } else if (facing === 'north') {
    cx = x + (.5 - m.dx / p.width) * w; cy = y + (.5 - m.dz / p.depth) * h;
    rw = m.w / p.width * w; rh = m.d / p.depth * h;
  } else if (facing === 'east') {
    cx = x + (.5 + m.dz / p.depth) * w; cy = y + (.5 - m.dx / p.width) * h;
    rw = m.d / p.depth * w; rh = m.w / p.width * h;
  } else {
    cx = x + (.5 - m.dz / p.depth) * w; cy = y + (.5 + m.dx / p.width) * h;
    rw = m.d / p.depth * w; rh = m.w / p.width * h;
  }
  return { x: cx - rw / 2, y: cy - rh / 2, w: rw, h: rh };
}

function drawProfileRoof(ctx: CanvasRenderingContext2D, b: Building, cls: BuildingClass,
  x: number, y: number, w: number, h: number, profile: Profile, facing: ReturnType<typeof lotFacing>,
  rects = profile.masses.map(mass => planMassRect(mass, profile, facing, x, y, w, h)), industrialYard = false): void {
  const masses = profile.masses.slice().sort((a, e) => a.y + a.h - e.y - e.h);
  for (const mass of masses) {
    const r = rects[profile.masses.indexOf(mass)];
    if (r.w > .4 && r.h > .4) drawRoofMass(ctx, b, cls, r.x, r.y, r.w, r.h, industrialYard);
  }
  if (profile.smokestacks > 0) {
    ctx.fillStyle = '#322b28';
    for (let i = 0; i < profile.smokestacks; i++) {
      const radius = Math.max(1, Math.min(w, h) * .055);
      ctx.beginPath(); ctx.arc(x + w * (.78 - i * .13), y + h * .28, radius, 0, Math.PI * 2); ctx.fill();
    }
  }
  if (profile.silos > 0) {
    for (let i = 0; i < profile.silos; i++) {
      const radius = Math.max(1.2, Math.min(w, h) * .075);
      ctx.fillStyle = i & 1 ? '#77807d' : '#8b918d'; ctx.beginPath();
      ctx.arc(x + w * .78, y + h * (.48 + i * .16), radius, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#454c49'; ctx.lineWidth = 1; ctx.stroke();
    }
  }
}

function drawRoofMass(ctx: CanvasRenderingContext2D, b: Building, cls: BuildingClass, x: number, y: number, w: number, h: number, industrialYard = false): void {
  const tones = ROOFS[cls] ?? ROOFS.commercial, id = b.id;
  const base = b.typeId === 'church'
    ? '#7f766b'
    : cls === 'empty' && industrialYard
      ? (id & 1 ? '#474947' : '#504e48')
      : tones[Math.floor(r01(id, 1) * tones.length)];
  ctx.fillStyle = base; ctx.fillRect(x, y, w, h);
  const small = Math.min(w, h);
  if (small < 4.5) return;
  // Parapet bevel: lit top-left, shadowed bottom-right.
  const lip = Math.max(.8, small * .08);
  ctx.fillStyle = shade(base, .28); ctx.fillRect(x, y, w, lip); ctx.fillRect(x, y, lip, h);
  ctx.fillStyle = shade(base, -.38); ctx.fillRect(x, y + h - lip, w, lip); ctx.fillRect(x + w - lip, y, lip, h);
  if (small < 6.5) {
    if (cls === 'industrial') {
      // Even at wide overview zoom, keep crisp longitudinal freight-shed / monitor ribs readable!
      const ix0 = x + lip, iy0 = y + lip, iw0 = Math.max(0, w - lip * 2), ih0 = Math.max(0, h - lip * 2);
      const long0 = iw0 >= ih0;
      ctx.fillStyle = shade(base, .26);
      if (long0) ctx.fillRect(ix0, iy0 + ih0 * .28, iw0, Math.max(.8, ih0 * .22));
      else ctx.fillRect(ix0 + iw0 * .28, iy0, Math.max(.8, iw0 * .22), ih0);
    }
    return;
  }
  const ix = x + lip, iy = y + lip, iw = w - lip * 2, ih = h - lip * 2;
  const long = iw >= ih;
  switch (cls) {
    case 'industrial': {
      // Sawtooth north lights & longitudinal freight-shed monitor ribs.
      const isFreightShed = b.typeId === 'warehouse' || b.typeId === 'haulageCompany' || b.typeId === 'garageDepot' || b.typeId === 'iceHouse';
      const bays = Math.max(3, Math.round((long ? iw : ih) / Math.max(2.6, small * .15)));
      for (let i = 0; i < bays; i++) {
        ctx.fillStyle = i % 2 ? shade(base, -.24) : shade(base, .30);
        if (long) ctx.fillRect(ix + iw * i / bays, iy, iw / bays * .56, ih);
        else ctx.fillRect(ix, iy + ih * i / bays, iw, ih / bays * .56);
      }
      if (isFreightShed) {
        // Longitudinal raised clerestory ridge monitor along the freight shed spine
        ctx.fillStyle = shade(base, .38);
        if (long) ctx.fillRect(ix + iw * .08, iy + ih * .36, iw * .84, Math.max(1, ih * .26));
        else ctx.fillRect(ix + iw * .36, iy + ih * .08, Math.max(1, iw * .26), ih * .84);
        ctx.strokeStyle = shade(base, -.35);
        ctx.lineWidth = Math.max(.6, small * .04);
        if (long) ctx.strokeRect(ix + iw * .08, iy + ih * .36, iw * .84, Math.max(1, ih * .26));
        else ctx.strokeRect(ix + iw * .36, iy + ih * .08, Math.max(1, iw * .26), ih * .84);
      }
      break;
    }
    case 'residential': case 'tenement': {
      // Terraces: one roof per house along the frontage, ridge line down the middle.
      const houses = cls === 'residential' ? Math.max(2, Math.round((long ? iw : ih) / Math.max(4, small * .45))) : 1;
      for (let i = 0; i < houses; i++) {
        const t = shade(base, (r01(id, i + 20) - .5) * .22);
        ctx.fillStyle = t;
        if (long) ctx.fillRect(ix + iw * i / houses, iy, iw / houses - .6, ih);
        else ctx.fillRect(ix, iy + ih * i / houses, iw, ih / houses - .6);
      }
      ctx.fillStyle = shade(base, -.3);
      if (long) ctx.fillRect(ix, iy + ih / 2 - .5, iw, 1); else ctx.fillRect(ix + iw / 2 - .5, iy, 1, ih);
      ctx.fillStyle = shade(base, .12);
      if (long) ctx.fillRect(ix, iy, iw, ih / 2 - .5); // lit slope
      else ctx.fillRect(ix, iy, iw / 2 - .5, ih);
      // Chimney stacks.
      ctx.fillStyle = '#3a3230';
      const stacks = cls === 'tenement' ? 4 : houses;
      for (let i = 0; i < stacks; i++) {
        const cs = Math.max(1.2, small * .08);
        const cx = long ? ix + iw * (i + .5) / stacks : ix + iw * .25;
        const cy = long ? iy + ih * .25 : iy + ih * (i + .5) / stacks;
        ctx.fillRect(cx - cs / 2, cy - cs / 2, cs, cs);
      }
      break;
    }
    case 'municipal': case 'charity': {
      ctx.fillStyle = shade(base, .14); ctx.fillRect(ix + iw * .12, iy + ih * .12, iw * .76, ih * .76);
      const special = BUILDING_BY_ID[b.typeId]?.special;
      if (b.typeId === 'church') {
        ctx.fillStyle = shade(base, -.18);
        ctx.fillRect(ix + iw * .4, iy + ih * .08, iw * .2, ih * .84); ctx.fillRect(ix + iw * .15, iy + ih * .3, iw * .7, ih * .18);
      } else if (special === 'cityHall' || special === 'courthouse') {
        ctx.fillStyle = shade(base, .3); ctx.beginPath(); ctx.arc(ix + iw / 2, iy + ih / 2, Math.min(iw, ih) * .22, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = shade(base, -.25); ctx.lineWidth = 1; ctx.stroke();
      } else {
        ctx.fillStyle = shade(base, -.12); ctx.fillRect(ix + iw * .3, iy + ih * .3, iw * .4, ih * .4);
      }
      break;
    }
    case 'empty': {
      // Gravel and packed earth (or cinder & stacked wooden crates in industrial freight yards).
      for (let i = 0; i < 10; i++) {
        ctx.fillStyle = i % 2 ? shade(base, .12) : shade(base, -.14);
        ctx.fillRect(ix + iw * r01(id, i + 40), iy + ih * r01(id, i + 60), Math.max(1, small * .06), Math.max(1, small * .06));
      }
      if (industrialYard && small >= 8) {
        ctx.fillStyle = PLAN.timber;
        ctx.fillRect(ix + iw * .24, iy + ih * .30, Math.max(1.4, iw * .22), Math.max(1.2, ih * .18));
        ctx.fillStyle = shade(PLAN.timber, .22);
        ctx.fillRect(ix + iw * .52, iy + ih * .52, Math.max(1.2, iw * .16), Math.max(1.2, ih * .16));
      }
      break;
    }
    default: {
      // Flat tar roofs: skylights and plant boxes.
      const lights = Math.max(1, Math.round((long ? iw : ih) / Math.max(6, small * .5)));
      ctx.fillStyle = shade(base, .34);
      for (let i = 0; i < lights; i++) {
        const lw = long ? iw / lights * .5 : iw * .28, lh = long ? ih * .28 : ih / lights * .5;
        const lx = long ? ix + iw * (i + .25) / lights : ix + iw * .56, ly = long ? iy + ih * .56 : iy + ih * (i + .25) / lights;
        ctx.fillRect(lx, ly, lw, lh);
      }
      ctx.fillStyle = shade(base, -.35);
      const vs = Math.max(1.2, small * .1);
      ctx.fillRect(ix + iw * (.15 + r01(id, 5) * .3), iy + ih * (.12 + r01(id, 6) * .25), vs, vs);
      if (b.cls === 'illegal') { ctx.fillStyle = '#9b2a22'; ctx.fillRect(ix + iw * .7, iy + ih * .15, vs, vs); }
    }
  }
}

function drawRubble(ctx: CanvasRenderingContext2D, id: number, x: number, y: number, w: number, h: number): void {
  ctx.fillStyle = '#4b433b'; ctx.fillRect(x, y, w, h);
  for (let i = 0; i < 14; i++) {
    ctx.fillStyle = i % 3 ? '#6b5f53' : '#2e2925';
    const s = Math.max(1, Math.min(w, h) * (.06 + r01(id, i + 80) * .1));
    ctx.fillRect(x + w * r01(id, i + 81), y + h * r01(id, i + 82), s, s);
  }
}

// ---------------------------------------------------------------- overlays and icons

/** A chosen site, as the original marks it: a solid red wash with a light
 * keyline and a bold red rule, readable at any zoom over any building colour. */
export function drawPlanSelection(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number): void {
  ctx.fillStyle = 'rgba(226,51,140,.62)'; ctx.fillRect(x, y, width, height);
  const rule = Math.max(2, Math.min(3.5, Math.min(width, height) * .12));
  ctx.strokeStyle = '#fff4dc'; ctx.lineWidth = rule + 2.5; ctx.strokeRect(x, y, width, height);
  ctx.strokeStyle = PLAN.selected; ctx.lineWidth = rule; ctx.strokeRect(x, y, width, height);
}

/** Landmark tiles: each public building keeps its own card colours so they read apart at a glance. */
const TILE_STYLE: Partial<Record<PlanIcon, { fill: string; rim: string; inner?: string; min?: number }>> = {
  fbi: { fill: '#18263a', rim: '#d7b35a', min: 18 },
  police: { fill: '#1e3f73', rim: '#e6c66e', inner: '#e6c66e', min: 20 },
  policeStation: { fill: '#dfe6ef', rim: '#1f3558', min: 15 },
  cityHall: { fill: '#ece3ce', rim: '#6b4a24' },
  courthouse: { fill: '#e9e1cd', rim: '#33312d' },
  newspaper: { fill: '#f0eadb', rim: '#3b3732' },
  school: { fill: '#ede3cf', rim: '#6a4626' },
  orphanage: { fill: '#f2e6dc', rim: '#7f3e32' },
  departmentStore: { fill: '#e9dec8', rim: '#7c5522', inner: '#b38945' },
  powerPlant: { fill: '#352f29', rim: '#d79e3b' },
  waterPlant: { fill: '#d9e7ea', rim: '#275c6b' },
  labourExchange: { fill: '#e4ddd0', rim: '#4d463c' },
  hotel: { fill: '#2c2520', rim: '#d9b563' },
};

export interface PlanMarker { x: number; y: number; icon: PlanIcon; color: string; hq: boolean; buildingId: ID; size: number }
export interface PlanMarkerHit { x: number; y: number; w: number; h: number; buildingId: ID }

/** Icon tiles for key buildings; HQs first, then civic landmarks, never overlapping. */
export function drawPlanMarkers(ctx: CanvasRenderingContext2D, markers: PlanMarker[]): PlanMarkerHit[] {
  const placed: PlanMarkerHit[] = [];
  const priority = (m: PlanMarker) => m.hq ? 3 : ['cityHall', 'courthouse', 'police', 'policeStation', 'fbi', 'hospital'].includes(m.icon) ? 2 : 1;
  for (const m of markers.sort((a, b) => priority(b) - priority(a))) {
    const tile = TILE_STYLE[m.icon];
    const size = Math.max(m.hq ? 20 : tile?.min ?? 16, Math.min(36, m.size));
    const box = { x: m.x - size / 2, y: m.y - size / 2, w: size, h: size, buildingId: m.buildingId };
    if (placed.some(p => box.x < p.x + p.w + 1 && box.x + box.w + 1 > p.x && box.y < p.y + p.h + 1 && box.y + box.h + 1 > p.y)) continue;
    placed.push(box);
    // Tile: pale card with a dark rim and a soft drop shadow.
    ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fillRect(box.x + 1.5, box.y + 1.5, size, size);
    ctx.fillStyle = m.hq ? m.color : tile?.fill ?? '#e9e1cd'; ctx.fillRect(box.x, box.y, size, size);
    ctx.strokeStyle = m.hq ? '#fff4dc' : tile?.rim ?? '#2b2a27'; ctx.lineWidth = 1.2; ctx.strokeRect(box.x + .6, box.y + .6, size - 1.2, size - 1.2);
    if (!m.hq && tile?.inner) { ctx.strokeStyle = tile.inner; ctx.lineWidth = .8; ctx.strokeRect(box.x + 2.4, box.y + 2.4, size - 4.8, size - 4.8); }
    drawIcon(ctx, m.icon, m.x, m.y, size * .62, m.hq ? '#fff4dc' : '#2b2a27');
  }
  ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  return placed;
}

function drawIcon(ctx: CanvasRenderingContext2D, icon: PlanIcon, cx: number, cy: number, s: number, ink: string): void {
  const u = s / 10;
  ctx.save(); ctx.translate(cx, cy); ctx.fillStyle = ink; ctx.strokeStyle = ink; ctx.lineWidth = Math.max(1, u * .9);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const rect = (x: number, y: number, w: number, h: number) => ctx.fillRect(x * u, y * u, w * u, h * u);
  switch (icon) {
    case 'hq': // pistol
      rect(-5, -2.5, 8, 2.4); rect(-5, -2.6, 1.2, 1); rect(0, -.6, 2.6, 5); rect(-1.6, .2, 1.2, 1.6);
      break;
    case 'hospital':
      ctx.fillStyle = '#b3261e'; rect(-1.4, -4.5, 2.8, 9); rect(-4.5, -1.4, 9, 2.8);
      break;
    case 'church':
      rect(-.9, -5, 1.8, 10); rect(-3.5, -2.8, 7, 1.8);
      break;
    case 'bank':
      ctx.fillStyle = '#2f6b3a'; ctx.font = `700 ${s * 1.05}px Georgia, serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('$', 0, u * .5);
      break;
    case 'fbi': { // federal shield with block lettering
      ctx.strokeStyle = '#d7b35a'; ctx.fillStyle = '#d7b35a'; ctx.lineWidth = Math.max(1, u * .8);
      ctx.beginPath(); ctx.moveTo(-4 * u, -4.4 * u); ctx.lineTo(4 * u, -4.4 * u); ctx.lineTo(4 * u, 1 * u);
      ctx.quadraticCurveTo(3.6 * u, 3.8 * u, 0, 5.2 * u); ctx.quadraticCurveTo(-3.6 * u, 3.8 * u, -4 * u, 1 * u); ctx.closePath(); ctx.stroke();
      rect(-2.4, -3.6, 4.8, .7);
      ctx.font = `800 ${u * 4.2}px Georgia, serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('FBI', 0, u * .9, u * 6.6);
      break;
    }
    case 'police': { // gold six-pointed star under a chief's chevron
      ctx.fillStyle = '#e6c66e'; ctx.strokeStyle = '#e6c66e';
      ctx.beginPath();
      for (let i = 0; i < 12; i++) {
        const a = -Math.PI / 2 + i * Math.PI / 6, r = (i % 2 ? 2.3 : 4.4) * u;
        ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r + 1 * u);
      }
      ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.moveTo(-3.6 * u, -3.2 * u); ctx.lineTo(0, -5 * u); ctx.lineTo(3.6 * u, -3.2 * u); ctx.stroke();
      break;
    }
    case 'policeStation': { // patrolman's shield badge
      ctx.fillStyle = '#234375';
      ctx.beginPath(); ctx.moveTo(-4 * u, -4.4 * u); ctx.quadraticCurveTo(0, -3.2 * u, 4 * u, -4.4 * u); ctx.lineTo(4 * u, .6 * u);
      ctx.quadraticCurveTo(3.4 * u, 3.8 * u, 0, 5.2 * u); ctx.quadraticCurveTo(-3.4 * u, 3.8 * u, -4 * u, .6 * u); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#dfe6ef'; rect(-.5, -2.4, 1, 5); rect(-2.4, -.5, 4.8, 1);
      break;
    }
    case 'cityHall': // capitol dome, lantern and flag over a colonnade
      ctx.beginPath(); ctx.arc(0, -.4 * u, 3.6 * u, Math.PI, 0); ctx.closePath(); ctx.fill();
      rect(-.8, -5.4, 1.6, 1.4); rect(-.2, -7, .4, 1.8); rect(.2, -7, 2, 1.1);
      for (const x of [-4.4, -2.3, -.2, 1.9, 3.5]) rect(x, -.2, .9, 3.8);
      rect(-5, 3.8, 10, 1.2);
      break;
    case 'courthouse': // balanced scales
      rect(-.5, -4.2, 1, 8.2); rect(-2.4, 3.8, 4.8, 1); rect(-4.6, -3.5, 9.2, .8);
      for (const sx of [-4.2, 4.2]) {
        ctx.beginPath(); ctx.moveTo(sx * u, -2.7 * u); ctx.lineTo((sx - 1.6) * u, .6 * u); ctx.moveTo(sx * u, -2.7 * u); ctx.lineTo((sx + 1.6) * u, .6 * u); ctx.stroke();
        ctx.beginPath(); ctx.arc(sx * u, .6 * u, 1.6 * u, 0, Math.PI); ctx.closePath(); ctx.fill();
      }
      break;
    case 'newspaper':
      ctx.strokeRect(-4.5 * u, -4 * u, 9 * u, 8 * u);
      rect(-3.4, -2.8, 6.8, 1.6); for (const y of [0, 1.6, 3]) rect(-3.4, y - .3, 6.8, .6);
      break;
    case 'docks': // anchor
      ctx.beginPath(); ctx.arc(0, -3.6 * u, 1.1 * u, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, -2.5 * u); ctx.lineTo(0, 4.5 * u); ctx.moveTo(-2.4 * u, -1 * u); ctx.lineTo(2.4 * u, -1 * u);
      ctx.moveTo(-4 * u, 1.5 * u); ctx.quadraticCurveTo(-3 * u, 4.6 * u, 0, 4.5 * u); ctx.quadraticCurveTo(3 * u, 4.6 * u, 4 * u, 1.5 * u); ctx.stroke();
      break;
    case 'railroad': // locomotive
      rect(-4.5, -1, 7, 3.4); rect(1, -4, 2.5, 3); rect(-4, -3, 1.5, 2);
      for (const x of [-3, -.5, 2]) { ctx.beginPath(); ctx.arc(x * u, 3.4 * u, 1.1 * u, 0, Math.PI * 2); ctx.fill(); }
      break;
    case 'fire':
      ctx.fillStyle = '#b8431b'; ctx.beginPath(); ctx.moveTo(0, -5 * u);
      ctx.quadraticCurveTo(4.5 * u, 0, 2.6 * u, 4 * u); ctx.lineTo(-2.6 * u, 4 * u); ctx.quadraticCurveTo(-4.5 * u, 0, 0, -5 * u); ctx.fill();
      break;
    case 'school': // book
      ctx.beginPath(); ctx.moveTo(0, -2.5 * u); ctx.lineTo(-4.5 * u, -3.5 * u); ctx.lineTo(-4.5 * u, 3.5 * u); ctx.lineTo(0, 4.3 * u);
      ctx.lineTo(4.5 * u, 3.5 * u); ctx.lineTo(4.5 * u, -3.5 * u); ctx.closePath(); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, -2.5 * u); ctx.lineTo(0, 4.3 * u); ctx.stroke();
      break;
    case 'orphanage': // sheltered cottage with warm heart
      ctx.strokeStyle = '#7f3e32'; ctx.fillStyle = '#7f3e32';
      ctx.beginPath(); ctx.moveTo(-4.5 * u, -.4 * u); ctx.lineTo(0, -4.6 * u); ctx.lineTo(4.5 * u, -.4 * u); ctx.stroke();
      ctx.strokeRect(-3.2 * u, -.4 * u, 6.4 * u, 4.6 * u);
      ctx.beginPath(); ctx.arc(-1.1 * u, 1.4 * u, 1.2 * u, Math.PI, 0); ctx.arc(1.1 * u, 1.4 * u, 1.2 * u, Math.PI, 0);
      ctx.lineTo(0, 3.6 * u); ctx.closePath(); ctx.fill();
      break;
    case 'departmentStore': // shopping emporium bag / awning badge
      ctx.strokeStyle = '#7c5522'; ctx.fillStyle = '#7c5522';
      ctx.beginPath(); ctx.arc(0, -2.3 * u, 1.8 * u, Math.PI, 0); ctx.stroke();
      ctx.fillRect(-3.8 * u, -2.1 * u, 7.6 * u, 6.2 * u);
      ctx.fillStyle = '#f4ecd8';
      ctx.font = `700 ${u * 4.8}px Georgia, serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('D', 0, u * 1.2);
      break;
    case 'powerPlant': // high-voltage lightning bolt
      ctx.fillStyle = '#f0be4a';
      ctx.beginPath();
      ctx.moveTo(.8 * u, -4.8 * u); ctx.lineTo(-3.4 * u, .6 * u); ctx.lineTo(-.2 * u, .6 * u);
      ctx.lineTo(-1.2 * u, 4.8 * u); ctx.lineTo(3.4 * u, -.8 * u); ctx.lineTo(.2 * u, -.8 * u);
      ctx.closePath(); ctx.fill();
      break;
    case 'waterPlant': // water droplet
      ctx.fillStyle = '#275c6b';
      ctx.beginPath(); ctx.moveTo(0, -4.8 * u);
      ctx.quadraticCurveTo(4.2 * u, .4 * u, 0, 4.6 * u);
      ctx.quadraticCurveTo(-4.2 * u, .4 * u, 0, -4.8 * u);
      ctx.closePath(); ctx.fill();
      break;
    case 'labourExchange': // gear / union wheel
      ctx.strokeStyle = '#4d463c'; ctx.fillStyle = '#4d463c';
      ctx.beginPath(); ctx.arc(0, 0, 2.7 * u, 0, Math.PI * 2); ctx.stroke();
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        ctx.fillRect(Math.cos(a) * 3.4 * u - .65 * u, Math.sin(a) * 3.4 * u - .65 * u, 1.3 * u, 1.3 * u);
      }
      break;
    case 'hotel': // grand hotel gold H
      ctx.fillStyle = '#e6c66e';
      ctx.font = `700 ${u * 7.6}px Georgia, serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('H', 0, u * .5);
      break;
  }
  ctx.restore();
}

/** Readable lettering over the dark map: pale text with a dark halo. */
export function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth: number, italic = false): void {
  ctx.font = `${italic ? 'italic ' : ''}600 12px "Barlow Condensed", sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.strokeStyle = 'rgba(20,20,20,.85)'; ctx.lineWidth = 3; ctx.strokeText(text, x, y, maxWidth);
  ctx.fillStyle = PLAN.label; ctx.fillText(text, x, y, maxWidth);
}
