import { STREET_WIDTH, CELL } from '../sim/constants';
import { cityStreetInset } from '../sim/cityLayout';
import type { Block, WorldState } from '../sim/types';
import { harborBanks, riverfrontBanks, type HarborEdge } from '../sim/zones';
import { paveWidth } from './util';

export interface Rect { x: number; y: number; w: number; h: number }
export interface CanalWharf { edge: HarborEdge; bulkhead: Rect; apron: Rect }
export interface RiverBank {
  /** Open water: to the cell edge where the river continues, to the plot line on land sides. */
  water: Rect;
  /** Raised bank pavements between the kerb and the water, on each land side. */
  banks: Rect[];
  /** Railings along the water's edge on non-industrial land sides; at a bridge, its parapets. */
  railings: { x0: number; y0: number; x1: number; y1: number }[];
  /** Deep-water harbor stone edge and timber fingers projecting into water. */
  quays: HarborQuay[];
  /** Working industrial canal bulkheads and flush barge tie-up aprons outside the docks reach. */
  canalWharves: CanalWharf[];
}
export interface HarborQuay { edge: HarborEdge; quay: Rect; piers: Rect[] }

/**
 * The original city's river block: rows 1..3 are water and the outer ring is
 * bank pavement where it meets land (Block_BuildContent 19..24). Neighbouring
 * river blocks join into one channel; the map edge leaves the river open.
 * Bridges are avenue blocks, so their side of a river block is a land side: the
 * streets beside a bridge cross on dry deck behind the parapet railings.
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
  const deck = (x: number, y: number) => crossing || riverCrossing(at(x, y));
  const N = land(b.gx, b.gy - 1) || deck(b.gx, b.gy - 1), S = land(b.gx, b.gy + 1) || deck(b.gx, b.gy + 1);
  const W = land(b.gx - 1, b.gy) || deck(b.gx - 1, b.gy), E = land(b.gx + 1, b.gy) || deck(b.gx + 1, b.gy);
  const bankN = land(b.gx, b.gy - 1), bankS = land(b.gx, b.gy + 1), bankW = land(b.gx - 1, b.gy), bankE = land(b.gx + 1, b.gy);
  const plot = STREET_WIDTH / 2 + cityStreetInset(w), kerb = plot - paveWidth(w);
  const x0 = b.gx * CELL, y0 = b.gy * CELL, x1 = x0 + CELL, y1 = y0 + CELL;
  const water = { x: x0 + (W ? plot : 0), y: y0 + (N ? plot : 0), w: 0, h: 0 };
  water.w = x1 - (E ? plot : 0) - water.x; water.h = y1 - (S ? plot : 0) - water.y;
  const banks: Rect[] = [], railings: RiverBank['railings'] = [], quays: HarborQuay[] = [];
  // North and south banks run between the kerbs of any land to the west or east;
  // west and east banks fill between them.
  const bx0 = x0 + (W ? kerb : 0), bx1 = x1 - (E ? kerb : 0);
  if (bankN) banks.push({ x: bx0, y: y0 + kerb, w: bx1 - bx0, h: plot - kerb });
  if (bankS) banks.push({ x: bx0, y: y1 - plot, w: bx1 - bx0, h: plot - kerb });
  const by0 = y0 + (N ? plot : 0), by1 = y1 - (S ? plot : 0);
  if (bankW) banks.push({ x: x0 + kerb, y: by0, w: plot - kerb, h: by1 - by0 });
  if (bankE) banks.push({ x: x1 - plot, y: by0, w: plot - kerb, h: by1 - by0 });
  const r = water;
  const harbor = new Set(harborBanks(w, b));
  const riverfront = new Set(riverfrontBanks(w, b));
  const workingEdge = (e: HarborEdge) => harbor.has(e) || riverfront.has(e);
  if (N && !workingEdge('N')) railings.push({ x0: r.x, y0: r.y, x1: r.x + r.w, y1: r.y });
  if (S && !workingEdge('S')) railings.push({ x0: r.x, y0: r.y + r.h, x1: r.x + r.w, y1: r.y + r.h });
  if (W && !workingEdge('W')) railings.push({ x0: r.x, y0: r.y, x1: r.x, y1: r.y + r.h });
  if (E && !workingEdge('E')) railings.push({ x0: r.x + r.w, y0: r.y, x1: r.x + r.w, y1: r.y + r.h });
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
  return { water, banks, railings, quays, canalWharves };
}
