import { cityBlockAt } from './cityLayout';
import { CELL } from './constants';
import { buildingList } from './entityLists';
import { atOffice } from './transport';
import type { Order, OrderType, Person, Vec2, WorldState } from './types';
import { buildingDoor } from './world';
import { isFortifiedLawBuilding } from './hitTactics';

export const INDOOR_ORDERS: ReadonlySet<OrderType> = new Set([
  'raid',
  'smashUp',
  'explore',
  'extort',
  'collectProtection',
  'adjustProtection',
  'intimidate',
  'buyPremises',
  'setUpBusiness',
  'runBusiness',
  'donate',
  'recruit',
]);

function workingInsideOrder(w: WorldState, p: Person): boolean {
  if (p.orderId == null || p.inVehicle) return false;
  const order = w.orders[p.orderId];
  // A hit crew works inside an ordinary building (never a police station or courthouse) while it settles the job.
  if (order && order.state === 'executing' && (order.type === 'kill' || order.type === 'assault' || order.type === 'pressureWitness') && order.targetPersonId != null) {
    const victim = w.people[order.targetPersonId];
    const inside = victim?.buildingId != null ? w.buildings[victim.buildingId] : undefined;
    if (inside && inside.state !== 'destroyed' && !isFortifiedLawBuilding(inside)) {
      const door = buildingDoor(w, inside);
      return Math.hypot(p.pos.x - door.x, p.pos.y - door.y) <= 6.5;
    }
  }
  if (!order || order.state !== 'executing' || order.raidDelivery || !INDOOR_ORDERS.has(order.type)) return false;
  const b = w.buildings[order.targetBuildingIds[order.cursor]];
  if (!b || b.state === 'destroyed') return false;
  const door = buildingDoor(w, b);
  return Math.hypot(p.pos.x - door.x, p.pos.y - door.y) <= 6.5;
}

const rememberedOffice = new WeakMap<WorldState, Map<number, WorldState['buildings'][number]>>();

function restingInsideOffice(w: WorldState, p: Person): boolean {
  const holdingAtBase =
    p.orderId != null &&
    w.orders[p.orderId]?.state === 'waiting' &&
    w.orders[p.orderId]?.businessHold != null;
  if (
    p.gangId == null ||
    p.status !== 'active' ||
    (!holdingAtBase && p.orderId != null) ||
    p.resumeOrderId != null ||
    p.streetOrder ||
    p.dest ||
    p.inVehicle ||
    p.vehicleKey
  ) {
    return false;
  }
  if (atOffice(w, p)) return true;
  let byGang = rememberedOffice.get(w);
  const last = byGang?.get(p.gangId);
  if (last && w.buildings[last.id] === last && last.ownerGangId === p.gangId && (last.isHQ || last.typeId === 'office') && last.state !== 'destroyed') {
    const center = w.lots[last.lotId]?.center;
    if (center && Math.hypot(p.pos.x - center.x, p.pos.y - center.y) <= 4) return true;
  }
  for (const b of buildingList(w)) {
    if (b.ownerGangId === p.gangId && (b.isHQ || b.typeId === 'office') && b.state !== 'destroyed') {
      if (!byGang) { byGang = new Map(); rememberedOffice.set(w, byGang); }
      byGang.set(p.gangId, b);
      const center = w.lots[b.lotId]?.center;
      if (center && Math.hypot(p.pos.x - center.x, p.pos.y - center.y) <= 4) return true;
    }
  }
  return false;
}

/** Businesses, homes, stations, and HQ occupants indoors are not targets of street gunfire. */
export function isOnStreet(p: Person, w?: WorldState): boolean {
  if (p.tram?.phase === 'riding' || p.tramTrip?.phase === 'riding') return false;
  if (p.buildingId != null) {
    if (!w || w.buildings[p.buildingId]?.state !== 'destroyed') return false;
  }
  if (w && (restingInsideOffice(w, p) || workingInsideOrder(w, p))) return false;
  return true;
}

/** A car in the far lane of a street bordering the area is just over the
 *  centre line, in the next block's cell: this much slack keeps it in. */
const LANE_SLACK = 3;

export function inAmbushArea(w: WorldState, order: Order, pos: Vec2): boolean {
  const root = (id: number) => w.blocks[id]?.layout?.mergedInto ?? id;
  const inside = (x: number, y: number) => {
    const block = cityBlockAt(w, Math.floor(x / CELL), Math.floor(y / CELL));
    return !!block && (order.targetBlockIds.some(id => root(id) === block.id) ||
      order.targetBuildingIds.some(id => w.buildings[id] && root(w.buildings[id].blockId) === block.id));
  };
  return inside(pos.x, pos.y) || inside(pos.x + LANE_SLACK, pos.y) || inside(pos.x - LANE_SLACK, pos.y) ||
    inside(pos.x, pos.y + LANE_SLACK) || inside(pos.x, pos.y - LANE_SLACK);
}

export function validAmbushTarget(w: WorldState, order: Order, p: Person | undefined): p is Person {
  return !!p && p.status === 'active' && p.burningEscape?.week !== w.week && isOnStreet(p, w) &&
    p.gangId != null && p.gangId !== order.gangId && inAmbushArea(w, order, p.pos);
}
