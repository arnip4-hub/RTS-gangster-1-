import type { Block, ID, WorldState } from './types';

export type HarborEdge = 'N' | 'S' | 'W' | 'E';

export interface CityZones {
  /** Land blocks forming the deep-water docks harbor reach (6..10 blocks). */
  harborBlocks: ReadonlySet<ID>;
  /** Water-block id to the bank sides that touch the docks harbor reach. */
  harborWaterEdges: ReadonlyMap<ID, readonly HarborEdge[]>;
  /** Full river-wide working industrial & warehouse waterfront blocks (both banks). */
  riverfrontBlocks: ReadonlySet<ID>;
  /** Water-block id to all bank sides touching the industrial riverfront corridor. */
  riverfrontWaterEdges: ReadonlyMap<ID, readonly HarborEdge[]>;
  /** Heavy works, docks, riverfront warehouses and railway-corridor land. */
  industrialBeltBlocks: ReadonlySet<ID>;
  /** Industrial-belt blocks on or immediately beside the elevated rail column. */
  railAdjacent: ReadonlySet<ID>;
}

const cache = new WeakMap<WorldState, CityZones>();
const directions = [
  [0, -1, 'N'], [0, 1, 'S'], [-1, 0, 'W'], [1, 0, 'E'],
] as const;

function at(w: WorldState, gx: number, gy: number): Block | undefined {
  if (gx < 0 || gy < 0 || gx >= w.gridW || gy >= w.gridH) return undefined;
  const block = w.blocks[gy * w.gridW + gx];
  return block?.layout?.mergedInto == null ? block : w.blocks[block.layout.mergedInto];
}

function isBridge(block: Block | undefined): boolean {
  return block?.original?.content === 37 || block?.original?.content === 40;
}

function isOpenWater(block: Block | undefined): boolean {
  return block?.layout?.use === 'water' && !isBridge(block);
}

function containsType(w: WorldState, block: Block, ...types: string[]): boolean {
  return block.lotIds.some(id => {
    const lot = w.lots[id];
    return lot != null && types.includes(w.buildings[lot.buildingId]?.typeId);
  });
}

function buildZones(w: WorldState): CityZones {
  const roots = w.blocks.filter(block => block.layout?.mergedInto == null);
  const docksPoint = w.cityLayout?.original?.docks;
  const docks = (docksPoint && at(w, docksPoint.x, docksPoint.y)) || roots.find(block =>
    block.layout?.landmark === 'docks' || containsType(w, block, 'docks'));
  const railColumn = w.cityLayout?.original?.railColumn;
  const industrialBeltBlocks = new Set<ID>();
  const railAdjacent = new Set<ID>();

  for (const block of roots) {
    const content = block.original?.content;
    const heavyContent = content != null && ((content >= 11 && content <= 14) || [6, 8, 9, 38].includes(content));
    const heavyBuilding = containsType(w, block, 'powerPlant', 'waterPlant', 'docks', 'railroad');
    const industrialUrban = block.district === 'industrial' && !['water', 'park', 'avenue'].includes(block.layout?.use ?? 'urban');
    if (!heavyContent && !heavyBuilding && !industrialUrban) continue;
    industrialBeltBlocks.add(block.id);
    if (railColumn != null && Math.abs(block.gx - railColumn) <= 1) railAdjacent.add(block.id);
  }

  const harborBlocks = new Set<ID>();
  const eligible = (block: Block | undefined): block is Block => !!block && block.layout?.mergedInto == null &&
    !['water', 'park', 'avenue'].includes(block.layout?.use ?? 'urban') && block.layout?.landmark !== 'church' &&
    !containsType(w, block, 'church');
  const bordersWater = (block: Block) => directions.some(([dx, dy]) => isOpenWater(at(w, block.gx + dx, block.gy + dy)));

  if (docks && w.options.metropolisLayout === 'harbor') {
    harborBlocks.add(docks.id);
    for (const block of roots.filter(block => eligible(block) && bordersWater(block) &&
      block.gx <= 25 && Math.abs(block.gx - docks.gx) <= 12)
      .sort((a, b) => Math.abs(a.gx - docks.gx) - Math.abs(b.gx - docks.gx) || a.id - b.id)) {
      if (harborBlocks.size >= 22) break;
      harborBlocks.add(block.id);
    }
  } else if (docks && eligible(docks)) {
    const shore = roots.filter(block => eligible(block) && bordersWater(block) &&
      (Math.abs(block.gx - docks.gx) <= 5 || block.district === 'industrial' ||
        containsType(w, block, 'powerPlant', 'waterPlant', 'docks')));
    const candidates = new Map(shore.map(block => [block.id, block]));
    // If the docks parcel is one street back from the bank, begin at its
    // closest eligible shoreline block and retain the docks as the landward gate.
    harborBlocks.add(docks.id);
    let seed = bordersWater(docks) ? docks : shore.slice().sort((a, b) =>
      Math.abs(a.gx - docks.gx) + Math.abs(a.gy - docks.gy) - Math.abs(b.gx - docks.gx) - Math.abs(b.gy - docks.gy) || a.id - b.id)[0];
    if (seed) {
      harborBlocks.add(seed.id);
      const queue = [seed];
      for (let cursor = 0; cursor < queue.length && harborBlocks.size < 10; cursor++) {
        const block = queue[cursor];
        for (const [dx, dy] of directions) {
          const next = at(w, block.gx + dx, block.gy + dy);
          if (!next || !candidates.has(next.id) || harborBlocks.has(next.id)) continue;
          harborBlocks.add(next.id); queue.push(next);
          if (harborBlocks.size >= 10) break;
        }
      }
    }
    // Compact/varied cities have a freight-yard landmark but no river cells.
    // Complete a deterministic six-block port precinct from nearby industrial
    // blocks; this also lets old riverless saves receive coherent materials.
    if (harborBlocks.size < 6) {
      const nearby = roots.filter(block => eligible(block) && block.district === 'industrial' &&
        Math.abs(block.gx - docks.gx) <= 5).sort((a, b) => {
          const da = Math.abs(a.gx - docks.gx) + Math.abs(a.gy - docks.gy);
          const db = Math.abs(b.gx - docks.gx) + Math.abs(b.gy - docks.gy);
          return da - db || a.id - b.id;
        });
      for (const block of nearby) {
        harborBlocks.add(block.id);
        if (harborBlocks.size >= Math.min(8, nearby.length + 1)) break;
      }
    }
  }

  const bordersWaterNear = (block: Block) => {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if ((dx !== 0 || dy !== 0) && isOpenWater(at(w, block.gx + dx, block.gy + dy))) return true;
      }
    }
    return false;
  };

  const riverfrontBlocks = new Set<ID>();
  for (const block of roots) {
    if (!eligible(block) || w.options?.metropolisLayout === 'harbor' && block.gx >= 26) continue;
    if (
      bordersWaterNear(block) &&
      (block.district === 'industrial' || industrialBeltBlocks.has(block.id) || harborBlocks.has(block.id))
    ) {
      riverfrontBlocks.add(block.id);
      industrialBeltBlocks.add(block.id);
    }
  }
  for (const id of harborBlocks) riverfrontBlocks.add(id);

  const harborWaterEdges = new Map<ID, readonly HarborEdge[]>();
  const riverfrontWaterEdges = new Map<ID, readonly HarborEdge[]>();
  for (const water of roots) {
    if (!isOpenWater(water)) continue;
    const hEdges: HarborEdge[] = [];
    const rEdges: HarborEdge[] = [];
    for (const [dx, dy, edge] of directions) {
      const land = at(w, water.gx + dx, water.gy + dy);
      if (!land) continue;
      if (harborBlocks.has(land.id)) hEdges.push(edge);
      if (riverfrontBlocks.has(land.id)) rEdges.push(edge);
    }
    if (hEdges.length) harborWaterEdges.set(water.id, hEdges);
    if (rEdges.length) riverfrontWaterEdges.set(water.id, rEdges);
  }
  return { harborBlocks, harborWaterEdges, riverfrontBlocks, riverfrontWaterEdges, industrialBeltBlocks, railAdjacent };
}

/** Cached render/simulation-neutral city zoning. No fields are added to saves. */
export function cityZones(w: WorldState): CityZones {
  const existing = cache.get(w);
  if (existing) return existing;
  const zones = buildZones(w); cache.set(w, zones); return zones;
}

export const harborBlocks = (w: WorldState): ReadonlySet<ID> => cityZones(w).harborBlocks;
export const harborWaterEdges = (w: WorldState): ReadonlyMap<ID, readonly HarborEdge[]> => cityZones(w).harborWaterEdges;
export const riverfrontBlocks = (w: WorldState): ReadonlySet<ID> => cityZones(w).riverfrontBlocks;
export const riverfrontWaterEdges = (w: WorldState): ReadonlyMap<ID, readonly HarborEdge[]> => cityZones(w).riverfrontWaterEdges;
export const industrialBeltBlocks = (w: WorldState): ReadonlySet<ID> => cityZones(w).industrialBeltBlocks;

export function isHarborBlock(w: WorldState, block: Block | ID | undefined): boolean {
  const id = typeof block === 'number' ? block : block?.id;
  return id != null && cityZones(w).harborBlocks.has(id);
}

export function isRiverfrontIndustrial(w: WorldState, block: Block | ID | undefined): boolean {
  const id = typeof block === 'number' ? block : block?.id;
  return id != null && cityZones(w).riverfrontBlocks.has(id);
}

export function isIndustrialBeltBlock(w: WorldState, block: Block | ID | undefined): boolean {
  const id = typeof block === 'number' ? block : block?.id;
  return id != null && cityZones(w).industrialBeltBlocks.has(id);
}

export function isRailAdjacent(w: WorldState, block: Block | ID | undefined): boolean {
  const id = typeof block === 'number' ? block : block?.id;
  return id != null && cityZones(w).railAdjacent.has(id);
}
export const railAdjacent = isRailAdjacent;

export function harborBanks(w: WorldState, waterBlock: Block | ID): readonly HarborEdge[] {
  const id = typeof waterBlock === 'number' ? waterBlock : waterBlock.id;
  return cityZones(w).harborWaterEdges.get(id) ?? [];
}

export function riverfrontBanks(w: WorldState, waterBlock: Block | ID): readonly HarborEdge[] {
  const id = typeof waterBlock === 'number' ? waterBlock : waterBlock.id;
  return cityZones(w).riverfrontWaterEdges.get(id) ?? [];
}

/** Alias used by facade/profile callers: full industrial riverfront & harbor corridor. */
export const waterfront = isRiverfrontIndustrial;
