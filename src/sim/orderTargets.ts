import { ORDERS } from './constants';
import { isBuildingOnStrike } from './laborUnions';
import { purchasablePremisesType } from './premises';
import type { Building, ID, Order, OrderOptions, OrderType, Vec2, WorldState } from './types';
import { buildingDoor, buildingsOfBlock, typeOf } from './world';
import { nearestOffice } from './execution/teamLifecycle';

/** Area targeting and route preparation are independent of order execution. */
/** Expand a player/AI selection into the concrete list of buildings to work. */
export function expandTargets(
  w: WorldState,
  gangId: ID,
  type: OrderType,
  blockIds: ID[],
  buildingIds: ID[],
  opts?: Pick<OrderOptions, 'recruitKind'>,
): ID[] {
  const def = ORDERS[type];
  if (def.target === 'building') return buildingIds.slice(0, 1);
  if (def.target !== 'area') return [];

  const out: ID[] = [];
  const seen = new Set<ID>(buildingIds);
  for (const id of buildingIds) out.push(id);

  for (const blockId of blockIds) {
    const blk = w.blocks[blockId];
    if (!blk) continue;
    for (const b of buildingsOfBlock(w, blk)) {
      if (seen.has(b.id)) continue;
      if (!isValidAreaTarget(w, gangId, type, b, opts)) continue;
      seen.add(b.id);
      out.push(b.id);
    }
  }
  return out;
}

export function isValidAreaTarget(
  _w: WorldState,
  gangId: ID,
  type: OrderType,
  b: Building,
  opts?: Pick<OrderOptions, 'recruitKind'>,
): boolean {
  if (b.state === 'destroyed') return false;
  switch (type) {
    case 'extort':
      return (
        b.cls !== 'empty' && purchasablePremisesType(b) &&
        !b.protection &&
        b.ownerGangId == null
      );
    case 'collectProtection':
      return b.protection?.gangId === gangId;
    case 'adjustProtection':
      return b.protection?.gangId === gangId;
    case 'intimidate':
      if (isBuildingOnStrike(_w, b)) return true;
      if (b.protection?.gangId === gangId) return b.protection.refusing;
      return !!b.extortRefusedBy?.includes(gangId) && isValidAreaTarget(_w, gangId, 'extort', b);
    case 'explore':
      return b.cls !== 'empty';
    case 'recruit': {
      // Hoods, accountants and lawyers each keep their own haunts.
      const kind = typeOf(b)?.recruit;
      return !!kind && (!opts?.recruitKind || kind === opts.recruitKind);
    }
    case 'patrol':
    case 'ambush':
      return b.lotId >= 0;
    default:
      return true;
  }
}

/** Standing area jobs accept both whole blocks and individual map/Clipboard sites.
 * Derive the route without rewriting the saved selection (which would expand a
 * deliberately excluded property when the card is edited or repeated).
 */
export function standingBlocks(w: WorldState, order: Order): ID[] {
  return [...new Set([...order.targetBlockIds, ...order.targetBuildingIds
    .map(id => w.buildings[id]?.blockId).filter((id): id is ID => id != null)]
    .map(id => w.blocks[id]?.layout?.mergedInto ?? id))].filter(id => !!w.blocks[id]);
}

function manhattan(a: Vec2, b: Vec2): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function stopDistance(w: WorldState, from: Building | null, fromPos: Vec2, to: Building): number {
  return manhattan(fromPos, buildingDoor(w, to)) - (from?.blockId === to.blockId ? 6 : 0);
}

function areaOrderOrigin(w: WorldState, order: Order, firstDoor: Vec2): Vec2 {
  const team = w.teams[order.teamId];
  const lieutenant = team ? w.people[team.lieutenantId] : undefined;
  if (lieutenant?.status === 'active' && lieutenant.buildingId == null) return lieutenant.pos;

  const doors = order.targetBuildingIds
    .map(id => w.buildings[id])
    .filter((b): b is Building => b != null)
    .map(b => buildingDoor(w, b));
  const fallback = doors.length
    ? {
        x: doors.reduce((sum, p) => sum + p.x, 0) / doors.length,
        y: doors.reduce((sum, p) => sum + p.y, 0) / doors.length,
      }
    : firstDoor;
  const office = nearestOffice(w, order.gangId, fallback);
  return office ? buildingDoor(w, office) : fallback;
}

/** Reorder an area order's existing stops into a short, block-coherent open route. */
export function orderAreaStops(w: WorldState, order: Order, startFrom?: Vec2): void {
  const def = ORDERS[order.type];
  const ids = order.targetBuildingIds;
  if (def.target !== 'area' || def.wholeWeek || ids.length < 2) return;

  const valid = ids.filter(id => w.buildings[id] != null);
  const unresolved = ids.filter(id => w.buildings[id] == null);
  if (valid.length < 2) return;
  const explicitExtortion = order.type === 'extort' && order.targetBlockIds.length === 0;
  const first = w.buildings[valid[0]];
  const origin = startFrom ?? areaOrderOrigin(w, order, buildingDoor(w, first));
  const remaining = valid.slice();
  const route: ID[] = [];

  let firstIndex = 0;
  let firstDistance = Infinity;
  for (let i = 0; i < remaining.length && !explicitExtortion; i++) {
    const b = w.buildings[remaining[i]];
    const distance = manhattan(origin, buildingDoor(w, b));
    if (distance < firstDistance || distance === firstDistance && remaining[i] < remaining[firstIndex]) {
      firstIndex = i;
      firstDistance = distance;
    }
  }
  const [firstId] = remaining.splice(firstIndex, 1);
  route.push(firstId);

  while (remaining.length) {
    const currentId = route[route.length - 1];
    const current = w.buildings[currentId];
    const currentDoor = buildingDoor(w, current);
    let bestIndex = 0;
    let bestDistance = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const b = w.buildings[remaining[i]];
      const distance = explicitExtortion ? manhattan(currentDoor, buildingDoor(w, b)) : stopDistance(w, current, currentDoor, b);
      if (distance < bestDistance || distance === bestDistance && remaining[i] < remaining[bestIndex]) {
        bestIndex = i;
        bestDistance = distance;
      }
    }
    route.push(remaining.splice(bestIndex, 1)[0]);
  }

  if (!explicitExtortion && route.length <= 64) {
    let improved = true;
    while (improved) {
      improved = false;
      for (let i = 0; i < route.length - 1 && !improved; i++) {
        const previous = i === 0 ? null : w.buildings[route[i - 1]];
        const previousPos = previous ? buildingDoor(w, previous) : origin;
        for (let k = i + 1; k < route.length; k++) {
          const firstInSegment = w.buildings[route[i]];
          const lastInSegment = w.buildings[route[k]];
          const next = k + 1 < route.length ? w.buildings[route[k + 1]] : null;
          const oldCost =
            stopDistance(w, previous, previousPos, firstInSegment) +
            (next ? stopDistance(w, lastInSegment, buildingDoor(w, lastInSegment), next) : 0);
          const newCost =
            stopDistance(w, previous, previousPos, lastInSegment) +
            (next ? stopDistance(w, firstInSegment, buildingDoor(w, firstInSegment), next) : 0);
          if (newCost < oldCost) {
            const reversed = route.slice(i, k + 1).reverse();
            route.splice(i, reversed.length, ...reversed);
            improved = true;
            break;
          }
        }
      }
    }
  }

  order.targetBuildingIds = [...route, ...unresolved];
}

/** Backward-compatible name retained for callers of the old extortion sorter. */
export function orderExtortionStops(w: WorldState, order: Order): void {
  orderAreaStops(w, order);
}

