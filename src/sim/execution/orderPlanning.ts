import { FULL_WEEK_MINUTES, weekDuration } from '../calendar';
import { canCarryBulkCargo } from '../cargo';
import { personHasActiveWarrant } from '../caseEvidence';
import { ORDERS, VEHICLES } from '../constants';
import { nearestExportTerminal } from '../exportGoods';
import { crewOrderSkill } from '../orderSkills';
import { personMapPosition } from '../mapIntel';
import { crewPeople, crewWeaponLoadout, orderStaffing, readyForPlanning } from '../orderStaffing';
import { expandTargets, isValidAreaTarget, orderAreaStops, orderExtortionStops, standingBlocks } from '../orderTargets';
import { plannedTravelSpeed, transportPlan } from '../transport';
import type { Gang, ID, Order, Person, Team, Vec2, WorldState } from '../types';
import { allBuildings, buildingDoor, dist, starFactor } from '../world';
import { nearestOffice } from './teamLifecycle';

export { expandTargets, isValidAreaTarget, orderAreaStops, orderExtortionStops, standingBlocks };

export function whereaboutsUnknown(gang: Gang, target: Person): boolean {
  if (target.gangId === gang.id) return false;
  if (target.gangId == null && target.familyOfId == null) return false;
  if (gang.knownPeople.includes(target.id)) return false;
  return true;
}

/** The pool halls and gyms nearest the office, where a crew asks after a stranger. */
export function huntStops(w: WorldState, gangId: ID): ID[] {
  const office = nearestOffice(w, gangId, w.blocks[0].center);
  let at = office ? w.lots[office.lotId].center : w.blocks[0].center;
  const left = allBuildings(w).filter((b) => b.state === 'trading' && (b.typeId === 'poolHall' || b.typeId === 'gym'));
  const round: ID[] = [];
  while (left.length) {
    let best = 0;
    for (let i = 1; i < left.length; i++)
      if (dist(w.lots[left[i].lotId].center, at) < dist(w.lots[left[best].lotId].center, at)) best = i;
    const [b] = left.splice(best, 1);
    round.push(b.id);
    at = w.lots[b.lotId].center;
  }
  return round;
}

/** Minutes spent asking around at one pool hall or gym. */
const HUNT_MINUTES_PER_STOP = 60;

export function estimateMinutes(w: WorldState, team: Team, order: Order): number {
  const def = ORDERS[order.type];
  if (def.wholeWeek) {
    const bodies = crewPeople(w, team).filter(p => readyForPlanning(w, p) && !personHasActiveWarrant(w, p.id)).length;
    return Math.round((weekDuration(w) * Math.max(1, order.opts.manpower)) / Math.max(1, bodies));
  }

  const manpower = Math.max(1, order.opts.manpower);
  const candidates = orderStaffing(w, team, order, w.phase === 'planning').chosen;
  const speed = plannedTravelSpeed(w, team, candidates, order.type);
  const loadout = crewWeaponLoadout(w, team);
  const efficiency = 1.35 - starFactor(crewOrderSkill(candidates, def, p => loadout.has(p.id))) * 0.5;

  let targets = 1;
  if (def.target === 'area') targets = Math.max(1, order.targetBuildingIds.length);

  const minPerStop = order.type === 'collectProtection' ? 3 : order.type === 'adjustProtection' ? 5 : 20;
  let work = Math.max(minPerStop, def.minutesPerTarget * efficiency) * targets;

  const office = nearestOffice(w, order.gangId, w.blocks[0].center);
  let travel = 0;
  let cur: Vec2 | null = office ? w.lots[office.lotId].center : null;
  const list = def.target === 'area' ? order.targetBuildingIds : order.targetBuildingIds.slice(0, 1);
  for (const id of list) {
    const b = w.buildings[id];
    if (!b) continue;
    const p = w.lots[b.lotId].center;
    if (cur) travel += dist(cur, p);
    cur = p;
  }
  if (order.type === 'export' && cur) {
    const terminal = nearestExportTerminal(w, cur);
    const stock = w.buildings[order.targetBuildingIds[0]]?.stock;
    const cargoCars = transportPlan(w, team, candidates, order.type).cars.filter(c => canCarryBulkCargo(c.kind));
    const plannedCapacity = cargoCars.reduce((sum, c) => sum + VEHICLES[c.kind].cargo, 0);
    const teamCapacity =
      (team.vehicles.truck ?? 0) * VEHICLES.truck.cargo +
      (team.vehicles.panelVan ?? 0) * VEHICLES.panelVan.cargo;
    const capacity = Math.max(1, plannedCapacity || teamCapacity || VEHICLES.truck.cargo);
    const trips = Math.max(1, Math.ceil(Object.values(stock ?? {}).reduce((n, v) => n + v, 0) / capacity));
    if (terminal) travel += dist(cur, buildingDoor(w, terminal)) * (trips * 2 - 1);
    work *= trips;
  }
  if ((def.target === 'person' || order.type === 'driveBy') && order.targetPersonId != null) {
    const p = w.people[order.targetPersonId];
    if (p && cur) {
      const targetAt = order.type === 'driveBy' ? personMapPosition(w, order.gangId, p) : p.pos;
      if (targetAt) travel += dist(cur, targetAt) * 1.6;
    }
  }
  if (def.target === 'point' && order.targetPos && cur) travel += dist(cur, order.targetPos);
  let hunt = 0;
  if (order.hunting && order.huntStopIds?.length) {
    let from = cur;
    for (const id of order.huntStopIds.slice(0, 3)) {
      const b = w.buildings[id];
      if (!b) continue;
      const p = w.lots[b.lotId].center;
      if (from) hunt += dist(from, p) / speed;
      from = p;
      hunt += HUNT_MINUTES_PER_STOP;
    }
  }

  return Math.round(work / manpower + travel / speed + hunt);
}

export function weekCharge(w: WorldState, team: Team, order: Pick<Order, 'type' | 'opts' | 'estimatedMinutes'>): number {
  if (ORDERS[order.type].wholeWeek || !w.gangs[team.gangId]?.isPlayer) return order.estimatedMinutes;
  const bodies = Math.max(1, crewPeople(w, team).filter(p => readyForPlanning(w, p) && !personHasActiveWarrant(w, p.id)).length);
  return Math.round(order.estimatedMinutes * Math.min(bodies, Math.max(1, order.opts.manpower)) / bodies);
}

/** The week, with the little latitude a lieutenant allows himself. */
export const WEEK_BUDGET = FULL_WEEK_MINUTES * 1.02;

export function fitsWeek(w: WorldState, team: Team, order: Pick<Order, 'type' | 'opts' | 'estimatedMinutes'>, committed: number): boolean {
  const budget = weekDuration(w) * 1.02;
  if (!ORDERS[order.type].wholeWeek && order.estimatedMinutes > budget) return false;
  return committed + weekCharge(w, team, order) <= budget;
}
