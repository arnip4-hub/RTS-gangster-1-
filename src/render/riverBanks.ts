import { STREET_WIDTH, CELL } from '../sim/constants';
import { cityStreetInset } from '../sim/cityLayout';
import type { Block, WorldState } from '../sim/types';
import { cityZones, harborBanks, riverfrontBanks, type HarborEdge } from '../sim/zones';
import { paveWidth } from './util';

export interface Rect { x: number; y: number; w: number; h: number }
export interface CanalWharf { edge: HarborEdge; bulkhead: Rect; apron: Rect }
export interface RiverCorner {
  corner: 'NW' | 'NE' | 'SW' | 'SE';
  kind: 'railing' | 'canal' | 'harbor';
  /** Outer cell-boundary point (cellX, cellY) of the plot × plot corner notch. */
  cellX: number;
  cellY: number;
  /** Inner water-edge apex (apexX, apexY) where the two perpendicular arms meet. */
  apexX: number;
  apexY: number;
  /** Two non-overlapping dressed-stone bulkhead L-arms (empty when kind === 'railing'). */
  bulkheads: Rect[];
}
export interface RiverBank {
  /** Outer bounding box of open water in this cell (kept for backwards compatibility). */
  water: Rect;
  /** Exact non-overlapping water sub-rectangles with 90-degree convex land corners notched out. */
  waterRects: Rect[];
  /** Raised bank pavements between the kerb and the water, on each land side and around convex corners. */
  banks: Rect[];
  /** Railings along the water's edge on non-industrial land sides, bridge parapets, and non-working convex corners. */
  railings: { x0: number; y0: number; x1: number; y1: number }[];
  /** Deep-water harbor stone edge and timber fingers projecting into water. */
  quays: HarborQuay[];
  /** Working industrial canal bulkheads and flush barge tie-up aprons outside the docks reach. */
  canalWharves: CanalWharf[];
  /** Dressed-stone bulkhead coping L-pieces wrapping around industrial/harbor convex corners. */
  cornerBulkheads: Rect[];
  /** Structured metadata for each 90-degree convex land corner in this water cell. */
  corners: RiverCorner[];
}
export interface HarborQuay { edge: HarborEdge; quay: Rect; piers: Rect[] }

/**
 * The original city's river block: rows 1..3 are water and the outer ring is
 * bank pavement where it meets land (Block_BuildContent 19..24). Neighbouring
 * river blocks join into one channel; the map edge leaves the river open.
 * Bridges are avenue blocks, so their side of a river block is a land side: the
 * streets beside a bridge cross on dry deck behind the parapet railings.
 * At 90-degree river bends, any convex diagonal land corner carves a plot × plot
 * notch out of the water so the street intersection stays dry and the raised
 * bank pavement + matching embankment (iron railing, canal bulkhead, or harbor quay)
 * wrap continuously around the corner.
 */
/** An avenue crossing the river (content 37): water under the avenue's two
 * carriageways, which cross on decks at the cell's street edges. */
export function riverCrossing(b: Block | null | undefined): boolean {
  return b?.layout?.use === 'avenue' && b.original?.content === 37;
}

export function riverBank(w: WorldState, b: Block): RiverBank {
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w.gridW && y < w.gridH ? w.blocks[y * w.gridW + x] : null;
  // A side is land when there is a non-river block there; off the map the river flows on.
  const wet = (n: Block | null) => n?.layout?.use === 'water' || riverCrossing(n);
  const land = (x: number, y: number) => { const n = at(x, y); return !!n && !wet(n); };
  // Either side of a crossing is a street deck, so the water stops at the plot
  // line there too, behind a parapet; the bank pavement runs only on land sides.
  const crossing = riverCrossing(b);
  const deckW = !crossing && riverCrossing(at(b.gx - 1, b.gy));
  const deckE = !crossing && riverCrossing(at(b.gx + 1, b.gy));
  const deck = (x: number, y: number) => crossing || riverCrossing(at(x, y));
  const N = land(b.gx, b.gy - 1) || deck(b.gx, b.gy - 1), S = land(b.gx, b.gy + 1) || deck(b.gx, b.gy + 1);
  const W = land(b.gx - 1, b.gy) || deck(b.gx - 1, b.gy), E = land(b.gx + 1, b.gy) || deck(b.gx + 1, b.gy);
  const bankN = land(b.gx, b.gy - 1), bankS = land(b.gx, b.gy + 1), bankW = land(b.gx - 1, b.gy), bankE = land(b.gx + 1, b.gy);

  // Convex diagonal land corners at 90-degree river bends (including bends immediately beside a bridge).
  const cornerNW = !crossing && !N && !bankW && land(b.gx - 1, b.gy - 1);
  const cornerNE = !crossing && !N && !bankE && land(b.gx + 1, b.gy - 1);
  const cornerSW = !crossing && !S && !bankW && land(b.gx - 1, b.gy + 1);
  const cornerSE = !crossing && !S && !bankE && land(b.gx + 1, b.gy + 1);

  const plot = STREET_WIDTH / 2 + cityStreetInset(w), kerb = plot - paveWidth(w), pave = plot - kerb;
  const x0 = b.gx * CELL, y0 = b.gy * CELL, x1 = x0 + CELL, y1 = y0 + CELL;
  const water: Rect = { x: x0 + (W ? plot : 0), y: y0 + (N ? plot : 0), w: 0, h: 0 };
  water.w = x1 - (E ? plot : 0) - water.x;
  water.h = y1 - (S ? plot : 0) - water.y;

  // Decompose open water into 1..3 non-overlapping horizontal bands with convex corner plot × plot notches removed.
  const waterRects: Rect[] = [];
  const wx0 = water.x, wy0 = water.y, wx1 = water.x + water.w, wy1 = water.y + water.h;
  const topSplit = (cornerNW || cornerNE) ? Math.min(plot, water.h) : 0;
  const botSplit = (cornerSW || cornerSE) ? Math.min(plot, Math.max(0, water.h - topSplit)) : 0;
  if (topSplit > 0) {
    const tx0 = Math.max(wx0, x0 + (cornerNW ? plot : 0));
    const tx1 = Math.min(wx1, x1 - (cornerNE ? plot : 0));
    if (tx1 > tx0) waterRects.push({ x: tx0, y: wy0, w: tx1 - tx0, h: topSplit });
  }
  const midY0 = wy0 + topSplit, midY1 = wy1 - botSplit;
  if (midY1 > midY0 && wx1 > wx0) {
    waterRects.push({ x: wx0, y: midY0, w: wx1 - wx0, h: midY1 - midY0 });
  }
  if (botSplit > 0) {
    const bx0w = Math.max(wx0, x0 + (cornerSW ? plot : 0));
    const bx1w = Math.min(wx1, x1 - (cornerSE ? plot : 0));
    if (bx1w > bx0w) waterRects.push({ x: bx0w, y: wy1 - botSplit, w: bx1w - bx0w, h: botSplit });
  }

  const banks: Rect[] = [], railings: RiverBank['railings'] = [], quays: HarborQuay[] = [];
  const cornerBulkheads: Rect[] = [], corners: RiverCorner[] = [];
  // North and south banks run between the kerbs of any land to the west or east;
  // west and east banks fill between them.
  const bx0 = x0 + (W ? kerb : 0), bx1 = x1 - (E ? kerb : 0);
  if (bankN) banks.push({ x: bx0, y: y0 + kerb, w: bx1 - bx0, h: pave });
  if (bankS) banks.push({ x: bx0, y: y1 - plot, w: bx1 - bx0, h: pave });
  const by0 = y0 + (N ? plot : 0), by1 = y1 - (S ? plot : 0);
  if (bankW) banks.push({ x: x0 + kerb, y: by0, w: pave, h: by1 - by0 });
  if (bankE) banks.push({ x: x1 - plot, y: by0, w: pave, h: by1 - by0 });

  // Wrap L-shaped raised bank pavements around each convex land corner, leaving [0..kerb] × [0..kerb] as dry street intersection.
  if (cornerNW) {
    const hx0 = deckW ? x0 + kerb : x0;
    banks.push({ x: hx0, y: y0 + kerb, w: x0 + plot - hx0, h: pave });
    banks.push({ x: x0 + kerb, y: y0, w: pave, h: kerb });
  }
  if (cornerNE) {
    const hx1 = deckE ? x1 - kerb : x1;
    banks.push({ x: x1 - plot, y: y0 + kerb, w: hx1 - (x1 - plot), h: pave });
    banks.push({ x: x1 - plot, y: y0, w: pave, h: kerb });
  }
  if (cornerSW) {
    const hx0 = deckW ? x0 + kerb : x0;
    banks.push({ x: hx0, y: y1 - plot, w: x0 + plot - hx0, h: pave });
    banks.push({ x: x0 + kerb, y: y1 - kerb, w: pave, h: kerb });
  }
  if (cornerSE) {
    const hx1 = deckE ? x1 - kerb : x1;
    banks.push({ x: x1 - plot, y: y1 - plot, w: hx1 - (x1 - plot), h: pave });
    banks.push({ x: x1 - plot, y: y1 - kerb, w: pave, h: kerb });
  }

  const r = water;
  const zones = cityZones(w);
  const harbor = new Set(harborBanks(w, b));
  const riverfront = new Set(riverfrontBanks(w, b));
  const workingEdge = (e: HarborEdge) => harbor.has(e) || riverfront.has(e);
  if (N && !workingEdge('N')) railings.push({ x0: r.x, y0: r.y, x1: r.x + r.w, y1: r.y });
  if (S && !workingEdge('S')) railings.push({ x0: r.x, y0: r.y + r.h, x1: r.x + r.w, y1: r.y + r.h });
  if (W && !workingEdge('W')) {
    const ry0 = cornerNW ? y0 + plot : r.y;
    const ry1 = cornerSW ? y1 - plot : r.y + r.h;
    if (ry1 > ry0) railings.push({ x0: r.x, y0: ry0, x1: r.x, y1: ry1 });
  }
  if (E && !workingEdge('E')) {
    const ry0 = cornerNE ? y0 + plot : r.y;
    const ry1 = cornerSE ? y1 - plot : r.y + r.h;
    if (ry1 > ry0) railings.push({ x0: r.x + r.w, y0: ry0, x1: r.x + r.w, y1: ry1 });
  }

  // Classify each convex corner from the diagonal land block so its embankment matches both adjacent straight banks seamlessly.
  const classifyCorner = (gx: number, gy: number): 'railing' | 'canal' | 'harbor' => {
    const diag = at(gx, gy);
    if (!diag) return 'railing';
    const root = diag.layout?.mergedInto != null ? w.blocks[diag.layout.mergedInto] ?? diag : diag;
    if (zones.harborBlocks.has(root.id)) return 'harbor';
    if (zones.riverfrontBlocks.has(root.id)) return 'canal';
    return 'railing';
  };
  const addConvexCorner = (
    corner: 'NW' | 'NE' | 'SW' | 'SE',
    diagX: number,
    diagY: number,
    cellX: number,
    cellY: number,
    apexX: number,
    apexY: number,
    buildL: (t: number) => [Rect, Rect],
  ) => {
    const kind = classifyCorner(diagX, diagY);
    const bulkheads: Rect[] = [];
    if (kind === 'railing') {
      railings.push({ x0: Math.min(cellX, apexX), y0: apexY, x1: Math.max(cellX, apexX), y1: apexY });
      railings.push({ x0: apexX, y0: Math.min(cellY, apexY), x1: apexX, y1: Math.max(cellY, apexY) });
    } else {
      const t = kind === 'harbor' ? 2.4 : 1.9;
      const [hArm, vArm] = buildL(t);
      bulkheads.push(hArm, vArm);
      cornerBulkheads.push(hArm, vArm);
    }
    corners.push({ corner, kind, cellX, cellY, apexX, apexY, bulkheads });
  };

  if (cornerNW) {
    addConvexCorner('NW', b.gx - 1, b.gy - 1, x0, y0, x0 + plot, y0 + plot, t => [
      { x: x0, y: y0 + plot - t, w: plot, h: t },
      { x: x0 + plot - t, y: y0, w: t, h: plot - t },
    ]);
  }
  if (cornerNE) {
    addConvexCorner('NE', b.gx + 1, b.gy - 1, x1, y0, x1 - plot, y0 + plot, t => [
      { x: x1 - plot, y: y0 + plot - t, w: plot, h: t },
      { x: x1 - plot, y: y0, w: t, h: plot - t },
    ]);
  }
  if (cornerSW) {
    addConvexCorner('SW', b.gx - 1, b.gy + 1, x0, y1, x0 + plot, y1 - plot, t => [
      { x: x0, y: y1 - plot, w: plot, h: t },
      { x: x0 + plot - t, y: y1 - plot + t, w: t, h: plot - t },
    ]);
  }
  if (cornerSE) {
    addConvexCorner('SE', b.gx + 1, b.gy + 1, x1, y1, x1 - plot, y1 - plot, t => [
      { x: x1 - plot, y: y1 - plot, w: plot, h: t },
      { x: x1 - plot, y: y1 - plot + t, w: t, h: plot - t },
    ]);
  }

  for (const edge of harbor) {
    const horizontal = edge === 'N' || edge === 'S', along = horizontal ? r.w : r.h;
    const pierLength = Math.min(16, (horizontal ? r.h : r.w) * .36), pierWidth = 3.2;
    const quay = edge === 'N' ? { x: r.x, y: r.y - 2.4, w: r.w, h: 2.4 }
      : edge === 'S' ? { x: r.x, y: r.y + r.h, w: r.w, h: 2.4 }
        : edge === 'W' ? { x: r.x - 2.4, y: r.y, w: 2.4, h: r.h }
          : { x: r.x + r.w, y: r.y, w: 2.4, h: r.h };
    const piers: Rect[] = [];
    for (const t of [.27, .72]) {
      const centre = along * t;
      if (horizontal) piers.push({ x: r.x + centre - pierWidth / 2,
        y: edge === 'N' ? r.y : r.y + r.h - pierLength, w: pierWidth, h: pierLength });
      else piers.push({ x: edge === 'W' ? r.x : r.x + r.w - pierLength,
        y: r.y + centre - pierWidth / 2, w: pierLength, h: pierWidth });
    }
    quays.push({ edge, quay, piers });
  }
  const canalWharves: CanalWharf[] = [];
  for (const edge of riverfront) {
    if (harbor.has(edge)) continue;
    const bulkhead = edge === 'N' ? { x: r.x, y: r.y - 1.9, w: r.w, h: 1.9 }
      : edge === 'S' ? { x: r.x, y: r.y + r.h, w: r.w, h: 1.9 }
        : edge === 'W' ? { x: r.x - 1.9, y: r.y, w: 1.9, h: r.h }
          : { x: r.x + r.w, y: r.y, w: 1.9, h: r.h };
    const apron = edge === 'N' ? { x: r.x + 1.2, y: r.y, w: Math.max(0, r.w - 2.4), h: 1.35 }
      : edge === 'S' ? { x: r.x + 1.2, y: r.y + r.h - 1.35, w: Math.max(0, r.w - 2.4), h: 1.35 }
        : edge === 'W' ? { x: r.x, y: r.y + 1.2, w: 1.35, h: Math.max(0, r.h - 2.4) }
          : { x: r.x + r.w - 1.35, y: r.y + 1.2, w: 1.35, h: Math.max(0, r.h - 2.4) };
    canalWharves.push({ edge, bulkhead, apron });
  }
  return { water, waterRects, banks, railings, quays, canalWharves, cornerBulkheads, corners };
}
