import { attitudeScore, blastFear, fearOf, ownerSquealLevel } from '../attitudes';
import { campaignMinute } from '../calendar';
import { personHasActiveWarrant } from '../caseEvidence';
import { blockPavement } from '../cityLayout';
import { DRIVE_MIN_DISTANCE, ORDERS, VEHICLES } from '../constants';
import { buildingList, peopleList } from '../entityLists';
import { blockAtPos } from '../events';
import { isExportTerminal } from '../exportGoods';
import { payCash } from '../finances';
import { hasUnionIndustrialLeverage, UNION_INDUSTRIAL_EXTORT_BONUS } from '../laborUnions';
import { managerSkillScoreForType } from '../systems/economy';
import { clearDestination, setDestination, stepPerson } from '../movement';
import { buildingMapIntel, isConcealedFromGang, personMapPosition } from '../mapIntel';
import { OPENING_DEPARTURE_LEAD, PROPRIETOR_ORDERS, isBusinessOpen, isBusinessOpenSoon, minutesUntilBusinessOpens, nextOpeningLabel } from '../businessHours';
import { crewOrderSkill } from '../orderSkills';
import { crewDriveBySeatCapacity, crewHasFirearm, orderStaffing } from '../orderStaffing';
import type { Rng } from '../rng';
import { recordSqueal } from '../squealers';
import { leaveStreetBuilding } from '../streetBuilding';
import { startOriginalHunt } from '../systems/originalHunt';
import { claimedTerritoryBlocks, distanceToTerritory } from '../territory';
import { trafficContext } from '../traffic';
import { arriveAtTramPlatformIfClose, cancelTramTrip } from '../tramCommute';
import { afterTransportStep, allocateTransport, alight, availableVehicle, dismount, reboardOrRouteActors, resetWeekTransport, sendHome } from '../transport';
import type { Building, Gang, ID, Order, OrderType, Person, Skills, Team, Vec2, WorldState } from '../types';
import { isCoastClearForHit, isFortifiedLawBuilding, policeWithin, resolveHitApproach, tailPoint, vantagePoint } from '../hitTactics';
import { type Loadout } from '../weapons';
import { buildingDoor, buildingName, dist, placeName, skillAvg, starFactor } from '../world';
import { huntStops, orderAreaStops, standingBlocks, whereaboutsUnknown } from './orderPlanning';
import { finishOrder, nearestOffice, orderActors, reportToGang } from './teamLifecycle';


export interface OrderResolutionContext {
  w: WorldState;
  rng: Rng;
  team: Team;
  gang: Gang;
  order: Order;
  actors: Person[];
  lead: Person;
  building: Building | null;
  victim: Person | null;
  here: Vec2;
  loadout: Loadout;
  preRolledSuccess?: boolean;
  skipThrowCue: boolean;
  say: (s: string) => void;
  miss: (s: string) => void;
  refused: (s: string, site: Building) => void;
  signUp: (site: Building) => void;
  getMissed: () => string | null;
}

export function squealIfAbove200(w: WorldState, gang: Gang, owner: Person, building: Building, pos: Vec2): void {
  if (owner.status === 'dead') return;
  const influence = claimedTerritoryBlocks(w, gang.id).has(w.blocks[building.blockId]?.layout?.mergedInto ?? building.blockId);
  if (ownerSquealLevel(owner, gang.id, influence) <= 200) return;
  gang.evidence = Math.min(100, gang.evidence + 5);
  recordSqueal(w, gang.id, owner);
  reportToGang(
    w,
    gang.id,
    'police',
    `${owner.name} (${buildingName(w, building.id)}) squealed to the police about your hoods.`,
    pos,
    owner.id,
    undefined,
    building.id,
  );
}

export function actorSkill(actors: Person[], skills: (keyof Skills)[]): number {
  if (!actors.length) return 1;
  let best = 0;
  let sum = 0;
  for (const a of actors) {
    const s = skillAvg(a, skills);
    sum += s;
    if (s > best) best = s;
  }
  return best * 0.7 + (sum / actors.length) * 0.3;
}

export function successChance(actors: Person[], skills: (keyof Skills)[], difficulty: number): number {
  const s = starFactor(actorSkill(actors, skills));
  return Math.max(0.03, Math.min(0.97, 0.18 + s * 0.85 - difficulty * 0.75));
}

export function orderCrewSkill(actors: Person[], type: OrderType, loadout: Loadout): number {
  return crewOrderSkill(actors, ORDERS[type], p => loadout.has(p.id));
}

export function orderChance(actors: Person[], type: OrderType, loadout: Loadout, difficulty: number): number {
  const s = starFactor(orderCrewSkill(actors, type, loadout));
  return Math.max(0.03, Math.min(0.97, 0.18 + s * 0.85 - difficulty * 0.75));
}

export function roll(rng: Rng, actors: Person[], skills: (keyof Skills)[], difficulty: number): boolean {
  return rng.chance(successChance(actors, skills, difficulty));
}

export function extortSuccessChance(
  w: WorldState,
  gangId: ID,
  actors: Person[],
  loadout: Loadout,
  building: Building,
  owner: Person | null,
  here: Vec2,
): number {
  const proprietor = owner ?? (building.ownerPersonId == null ? null : w.people[building.ownerPersonId]) ?? null;
  const bestIntimidation = actors.length ? Math.max(...actors.map(actor => actor.skills.intimidation)) : 0;
  const extraManpower = Math.min(3, Math.max(0, actors.length - 1)) * 0.055;
  const armed = actors.some(actor => loadout.has(actor.id));
  const attitude = proprietor ? attitudeScore(w, proprietor, gangId) : 0;
  const compliance = proprietor
    ? Math.min(0.18, Math.max(0, attitude) / 260) -
      Math.min(0.24, Math.max(0, -attitude) / 220) +
      Math.min(0.18, Math.max(0, fearOf(proprietor, gangId) - 90) / 550)
    : 0;
  const distance = distanceToTerritory(w, gangId, here);
  const distancePenalty = distance <= 60
    ? Math.max(0, distance / 60) * 0.04
    : 0.04 + Math.min(0.30, (distance - 60) / 1400);
  const unionLeverage = hasUnionIndustrialLeverage(w, gangId, building) ? UNION_INDUSTRIAL_EXTORT_BONUS : 0;
  return Math.max(0.08, Math.min(0.96,
    0.40 + starFactor(bestIntimidation) * 0.45 + extraManpower + (armed ? 0.06 : 0) +
    compliance + unionLeverage - distancePenalty));
}

export function spend(w: WorldState, gang: Gang, amount: number, treatment: 'operating' | 'capital' = 'operating'): boolean {
  if (gang.cash < amount) return false;
  payCash(w, gang, 'purchases', amount, treatment, treatment === 'capital');
  return true;
}

export function onTheStreet(p: Person): boolean {
  return p.status === 'active' || p.status === 'beaten';
}

export const HIT_ORDERS: ReadonlySet<OrderType> = new Set<OrderType>(['kill', 'assault']);

/**
 * A stakeout hit holds while its target is inside a building, or out on the street within reach of the
 * police. A target who walks into an ordinary building clear of the law is followed in (breach).
 */
export function stakeoutHolds(w: WorldState, order: Order): boolean {
  const victim = order.targetPersonId != null ? w.people[order.targetPersonId] : undefined;
  if (!victim || resolveHitApproach(w, order.opts.hitApproach, victim) !== 'stakeoutTail') return false;
  order.opts.hitApproach = 'stakeoutTail';
  const inside = victim.buildingId != null ? w.buildings[victim.buildingId] : undefined;
  if (inside && inside.state !== 'destroyed') {
    const door = buildingDoor(w, inside);
    if (!isFortifiedLawBuilding(inside) && isCoastClearForHit(w, door, order.assignedIds).clear && !policeWithin(w, door, 25, order.assignedIds)) {
      order.opts.hitApproach = 'breach';
      delete order.hitStatus;
      return false;
    }
    order.hitStatus = `Staking out ${inside.typeId} for ${victim.name}`;
    return true;
  }
  if (!isCoastClearForHit(w, victim.pos, order.assignedIds).clear) {
    order.hitStatus = `Tailing ${victim.name} — waiting until clear of police`;
    return true;
  }
  delete order.hitStatus;
  return false;
}

export function driveByPoliceHolds(w: WorldState, order: Order): boolean {
  if (order.type !== 'driveBy' || order.targetPersonId == null) return false;
  const victim = w.people[order.targetPersonId];
  if (!victim || victim.status === 'dead') return false;
  if (victim.buildingId != null || !onTheStreet(victim)) {
    order.driveByLurkUntil ??= campaignMinute(w) + 60;
    return true;
  }
  const lurkElapsed = order.holdFireSince != null ? campaignMinute(w) - order.holdFireSince : 0;
  if (lurkElapsed < 45) {
    const lawNear = buildingList(w).some(
      (b) => isFortifiedLawBuilding(b) && b.state !== 'destroyed' && dist(victim.pos, buildingDoor(w, b)) < 35,
    );
    if (lawNear || policeWithin(w, victim.pos, 28, order.assignedIds)) {
      order.holdFireSince ??= campaignMinute(w);
      order.hitStatus = `Cruising \u2014 holding fire on ${victim.name} until the street is clear of police`;
      return true;
    }
  }
  delete order.hitStatus;
  delete order.holdFireSince;
  return false;
}

/**
 * Honest fog-of-war position for a Street Drive-By (`targetPersonId`):
 * returns `target.pos` ONLY when `target` is a public non-gang figure, at a mapped
 * rival premise (`personMapPosition`), or visually spotted outdoors near `gangId`'s
 * own men or businesses — never leaking hidden coordinates across town.
 */
export function honestStreetDriveByTargetPos(w: WorldState, gangId: ID, target: Person): Vec2 | null {
  if (target.gangId == null) {
    if (target.buildingId != null && w.buildings[target.buildingId]) {
      return buildingDoor(w, w.buildings[target.buildingId]);
    }
    return target.pos;
  }
  const mapPos = personMapPosition(w, gangId, target);
  const gang = w.gangs[gangId];
  if (target.buildingId == null && gang?.knownPeople.includes(target.id)) {
    const spottedByMember = peopleList(w).some(
      (m) =>
        m.gangId === gangId &&
        m.status === 'active' &&
        m.buildingId == null &&
        dist(m.pos, target.pos) <= 90,
    );
    if (spottedByMember) return target.pos;
    const spottedByPremises = buildingList(w).some(
      (b) =>
        b.state === 'trading' &&
        (b.ownerGangId === gangId || (b.protection?.gangId === gangId && !b.protection.refusing)) &&
        dist(buildingDoor(w, b), target.pos) <= 50,
    );
    if (spottedByPremises) return target.pos;
  }
  return mapPos;
}

export function knownTargetGangHq(w: WorldState, viewerGangId: ID, targetGangId: ID): Building | null {
  return (
    buildingList(w).find(
      (b) =>
        b.ownerGangId === targetGangId &&
        b.isHQ &&
        b.state !== 'destroyed' &&
        buildingMapIntel(b, viewerGangId).isHQ,
    ) ?? null
  );
}

export function huntPos(w: WorldState, order: Order): Vec2 | null {
  if (order.huntTip) return order.huntTip;
  if (order.huntHallId != null) { const hall = w.buildings[order.huntHallId]; return hall ? buildingDoor(w, hall) : null; }
  const stops = order.huntStopIds ?? [];
  const id = stops.length ? stops[order.cursor % stops.length] : undefined;
  const b = id != null ? w.buildings[id] : null;
  return b ? buildingDoor(w, b) : null;
}

export function targetPos(w: WorldState, order: Order): Vec2 | null {
  const def = ORDERS[order.type];
  if (order.exportDelivery) {
    const terminal = w.buildings[order.exportDelivery.terminalId];
    return isExportTerminal(terminal) ? buildingDoor(w, terminal) : null;
  }
  if (order.raidDelivery) { const warehouse = w.buildings[order.raidDelivery.warehouseId]; return warehouse ? buildingDoor(w, warehouse) : null; }
  if (order.kidnapDelivery) {
    let office = w.buildings[order.kidnapDelivery.officeId];
    if (!office || office.ownerGangId !== order.gangId || office.state === 'destroyed' || (!office.isHQ && office.typeId !== 'office')) {
      const captive = w.people[order.kidnapDelivery.victimId];
      const alt = nearestOffice(w, order.gangId, captive?.pos ?? w.blocks[0]?.center ?? { x: 0, y: 0 });
      if (alt) {
        order.kidnapDelivery.officeId = alt.id;
        if (captive?.captivity) captive.captivity.officeId = alt.id;
        office = alt;
      } else {
        return null;
      }
    }
    return buildingDoor(w, office);
  }
  if (order.hunting) return huntPos(w, order);
  if (order.type === 'driveBy' && order.targetPersonId != null) {
    const p = w.people[order.targetPersonId];
    if (!p || ['dead', 'jailed', 'kidnapped'].includes(p.status)) return null;
    const honest = honestStreetDriveByTargetPos(w, order.gangId, p);
    if (honest) {
      order.targetPos = { x: honest.x, y: honest.y };
      return honest;
    }
    if (p.gangId != null && p.gangId !== order.gangId && isConcealedFromGang(w, order.gangId, p) && !order.checkedHqForTarget) {
      const knownHq = knownTargetGangHq(w, order.gangId, p.gangId);
      if (knownHq) {
        const door = buildingDoor(w, knownHq);
        order.targetPos = { x: door.x, y: door.y };
        return door;
      }
    }
    return order.targetPos;
  }
  if (def.target === 'person') {
    const p = order.targetPersonId != null ? w.people[order.targetPersonId] : null;
    if (!p || !onTheStreet(p)) return null;
    const hitLead = HIT_ORDERS.has(order.type) ? w.people[order.assignedIds[0]] : undefined;
    if (hitLead && resolveHitApproach(w, order.opts.hitApproach, p) === 'stakeoutTail') {
      order.opts.hitApproach = 'stakeoutTail'; // stays a stakeout once the target steps outside
      // Stake out the door from across the street; tail at a distance while police are about.
      const inside = p.buildingId != null ? w.buildings[p.buildingId] : undefined;
      if (inside && inside.state !== 'destroyed') return vantagePoint(buildingDoor(w, inside), hitLead.pos, 20);
      if (!inside && !isCoastClearForHit(w, p.pos, order.assignedIds).clear) return tailPoint(hitLead.pos, p.pos, 18);
    }
    if (p.gangId != null && p.gangId !== order.gangId && isConcealedFromGang(w, order.gangId, p)) {
      const knownHq = !order.checkedHqForTarget ? knownTargetGangHq(w, order.gangId, p.gangId) : null;
      if (knownHq) return buildingDoor(w, knownHq);
      return huntPos(w, order);
    }
    if (p.buildingId != null && w.buildings[p.buildingId]) {
      return buildingDoor(w, w.buildings[p.buildingId]);
    }
    return p.pos;
  }
  if (def.target === 'point') return order.targetPos;
  if (def.wholeWeek && def.target === 'area') {
    const blocks = standingBlocks(w, order);
    const idx = order.cursor % Math.max(1, blocks.length);
    const blk = w.blocks[blocks[idx]];
    return blk ? w.cityLayout ? blockPavement(blk, order.id + order.cursor) : blk.center : order.targetPos;
  }
  const bId = order.targetBuildingIds[order.cursor];
  if (bId == null) return null;
  const b = w.buildings[bId];
  if (!b) return null;
  return buildingDoor(w, visitSite(w, order, b));
}

/**
 * Where the crew physically goes for this stop. After hours an `intimidate` visit is a late-night knock
 * on the proprietor's own door when he is home indoors; everything else deals with the premises itself.
 */
export function visitSite(w: WorldState, order: Order, b: Building): Building {
  if (order.type !== 'intimidate' || isBusinessOpen(w, b)) return b;
  const owner = b.ownerPersonId != null ? w.people[b.ownerPersonId] : null;
  if (!owner || owner.status !== 'active' || owner.homeBuildingId == null) return b;
  const home = w.buildings[owner.homeBuildingId];
  if (!home || home.state === 'destroyed' || home.id === b.id) return b;
  const homeDoor = buildingDoor(w, home);
  const crewAtHome = order.assignedIds.some((id) => {
    const actor = w.people[id];
    return !!actor && (dist(actor.pos, homeDoor) <= 20 || (!!actor.dest && dist(actor.dest, homeDoor) <= 1));
  });
  return owner.buildingId === home.id || crewAtHome ? home : b;
}

export function isProprietorOrder(order: Order): boolean {
  return PROPRIETOR_ORDERS.has(order.type) && !order.hunting && !order.exportDelivery && !order.raidDelivery &&
    !order.kidnapDelivery && !order.waitReleased;
}

/**
 * Proprietor-facing orders deal with the owner at the counter: pick the next stop that is open (or opens
 * within the departure lead), pulling it to the cursor. `ok` is false when every remaining stop is closed.
 */
export function selectOpenStop(w: WorldState, order: Order, fromPos?: Vec2): { ok: boolean; swapped: boolean } {
  const ids = order.targetBuildingIds;
  const fromBlockId = fromPos ? blockAtPos(w, fromPos) : null;
  let best = -1;
  let bestDistance = Infinity;
  for (let j = order.cursor; j < ids.length; j++) {
    const b = w.buildings[ids[j]];
    if (b && b.state === 'trading' && !isBusinessOpenSoon(w, b)) continue;
    const explicitExtortion = order.type === 'extort' && order.targetBlockIds.length === 0;
    if (!fromPos || explicitExtortion) {
      best = j;
      break;
    }
    const door = b ? buildingDoor(w, b) : null;
    const distance = door
      ? Math.abs(fromPos.x - door.x) + Math.abs(fromPos.y - door.y)
      : -Infinity;
    const score = distance - (b && fromBlockId === b.blockId ? 6 : 0);
    if (score < bestDistance || score === bestDistance && best >= 0 && ids[j] < ids[best]) {
      best = j;
      bestDistance = score;
    }
  }
  if (best < 0) return { ok: ids.length <= order.cursor, swapped: false };
  if (best === order.cursor) return { ok: true, swapped: false };
  const [picked] = ids.splice(best, 1);
  ids.splice(order.cursor, 0, picked);
  return { ok: true, swapped: true };
}

/** Park the order in `waiting` until the first remaining proprietor is about to open. Never a failure. */
export function startBusinessHold(w: WorldState, order: Order): void {
  let wait = Infinity;
  let first: Building | null = null;
  for (let j = order.cursor; j < order.targetBuildingIds.length; j++) {
    const b = w.buildings[order.targetBuildingIds[j]];
    if (!b) continue;
    const m = minutesUntilBusinessOpens(w, b);
    if (m < wait) { wait = m; first = b; }
  }
  const label = first ? `Waiting for business hours (opens ${nextOpeningLabel(w, first)})` : 'Waiting for business hours';
  const wasHolding = !!order.businessHold;
  order.businessHold = {
    untilMinute: campaignMinute(w) + Math.max(0, (Number.isFinite(wait) ? wait : 0) - OPENING_DEPARTURE_LEAD),
    label,
  };
  order.state = 'waiting';
  if (!wasHolding) reportToGang(w, order.gangId, 'waiting', `${ORDERS[order.type].name}: ${label.toLowerCase()}.`);
}

export function pullBackWarrantedActorsBeforeNextStop(w: WorldState, order: Order): boolean {
  const currentActors = orderActors(w, order);
  if (!currentActors.length) return false;
  const pullBack = currentActors.filter(
    (a) => order.opts.preferredHoodId !== a.id && personHasActiveWarrant(w, a.id),
  );
  if (!pullBack.length) return false;
  if (pullBack.length === currentActors.length) {
    finishOrder(
      w,
      order,
      'Crew pulled back to headquarters to lay low after an arrest warrant was issued.',
      true,
    );
    return true;
  }
  const dropIds = new Set(pullBack.map((a) => a.id));
  order.assignedIds = order.assignedIds.filter((id) => !dropIds.has(id));
  order.reportedCrewSize = orderActors(w, order).length;
  for (const a of pullBack) {
    a.orderId = null;
    if (a.vehicleKey && (w.vehicleFleet?.[a.vehicleKey]?.occupantIds.length ?? 0) > 1) {
      dismount(w, a);
    }
    clearDestination(a);
    sendHome(w, a, true);
    const msg = `${ORDERS[order.type].name}: ${a.name} pulled back to headquarters to lay low after an arrest warrant was issued.`;
    order.results.push(msg);
    reportToGang(w, order.gangId, 'police', msg, a.pos, a.id);
  }
  return false;
}

/** Crew comes out of base and the order goes back on the road (also used when the player forces Continue). */
export function releaseBusinessHold(w: WorldState, order: Order, _actors: Person[]): void {
  delete order.businessHold;
  if (!order.waitReleased && pullBackWarrantedActorsBeforeNextStop(w, order)) return;
  const remainingActors = orderActors(w, order);
  if (!remainingActors.length) return;
  const team = w.teams[order.teamId];
  for (const a of remainingActors) {
    if (a.buildingId != null) {
      const inside = w.buildings[a.buildingId];
      if (inside) a.pos = buildingDoor(w, inside);
      a.buildingId = null;
    }
    if (!a.inVehicle) clearDestination(a);
  }
  order.state = 'travelling';
  selectOpenStop(w, order, remainingActors[0]?.pos);
  const tp = targetPos(w, order);
  if (tp && team) {
    const withVehicle = remainingActors.filter((a) => a.vehicleKey != null && w.vehicleFleet?.[a.vehicleKey] != null);
    const withoutVehicle = remainingActors.filter((a) => a.vehicleKey == null || w.vehicleFleet?.[a.vehicleKey] == null);
    if (withVehicle.length) reboardOrRouteActors(w, withVehicle, tp);
    if (withoutVehicle.length) allocateTransport(w, team, withoutVehicle, tp, order.id, order.type);
  }
}

/**
 * Overnight hold: the crew returns to base and waits inside; released in time to reach the door as it
 * opens. Returns true once released (the order is travelling again), false while still holding.
 */
export function tickBusinessHold(w: WorldState, order: Order, actors: Person[], minutes: number): boolean {
  const hold = order.businessHold;
  if (!hold) return true;
  const remaining = order.targetBuildingIds.length > order.cursor;
  if (campaignMinute(w) >= hold.untilMinute || !remaining) {
    releaseBusinessHold(w, order, actors);
    return true;
  }
  const office = nearestOffice(w, order.gangId, actors[0].pos);
  for (const a of actors) {
    if (a.buildingId != null || !office) { if (!office) clearDestination(a); continue; }
    const door = buildingDoor(w, office);
    const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
    const reach = a.inVehicle ? 14 : 4;
    if (dist(a.pos, door) > reach) {
      if (car && !a.inVehicle && car.boarding) {
        reboardOrRouteActors(w, [a], door);
      } else if (!a.dest && !a.tramTrip) {
        setDestination(w, a, door);
      }
      stepPerson(a, minutes, trafficContext(w));
      if (car && !a.inVehicle && car.boarding) afterTransportStep(w, a, true);
      if (a.tramTrip) { arriveAtTramPlatformIfClose(w, a); continue; }
    }
    if (dist(a.pos, door) <= (a.inVehicle ? 14 : 4)) {
      clearDestination(a);
      if (!a.inVehicle) a.pos = { ...door };
    }
  }
  return false;
}

export const HUNT_SIGHT = 30;
export const HUNT_TIP_ERROR = 100;
export const huntSharpness = (actors: Person[]) => starFactor(actorSkill(actors, ['intelligence', 'intimidation']));
export const huntAskMinutes = (actors: Person[]) => Math.round(90 - 60 * huntSharpness(actors));

function waitForDispatch(w: WorldState, order: Order, reason: string): false {
  if (order.dispatchWaitReason == null)
    reportToGang(w, order.gangId, 'waiting', `${ORDERS[order.type].name} is queued: ${reason}`);
  order.dispatchWaitReason = reason;
  return false;
}

export function assignOrder(w: WorldState, team: Team, order: Order, atWeekStart = false): boolean {
  if (order.type === 'export') {
    const hasBulkCarrier = (team.vehicles.truck ?? 0) + (team.vehicles.panelVan ?? 0) > 0;
    if (!hasBulkCarrier) { finishOrder(w, order, 'Export needs a Truck or Panel Van allocated to this crew.'); return false; }
    if (!availableVehicle(w, team, 'truck') && !availableVehicle(w, team, 'panelVan')) {
      return waitForDispatch(w, order, 'Waiting for an available Truck or Panel Van.');
    }
  }
  if (order.type === 'driveBy') {
    if (crewDriveBySeatCapacity(team) <= 0) { finishOrder(w, order, 'Drive-By needs a Coupe, Speedster, Touring Sedan, or Armored Limousine allocated to this crew.'); return false; }
    if (!crewHasFirearm(team)) { finishOrder(w, order, 'Drive-By requires firearms on the crew.'); return false; }
  }
  const { chosen, reason, impossible } = orderStaffing(w, team, order);
  if (reason) {
    if (impossible) { finishOrder(w, order, reason); return false; }
    return waitForDispatch(w, order, reason);
  }
  if (order.type === 'driveBy') {
    const chosenSet = new Set(chosen.map((p) => p.id));
    let seats = 0;
    for (const kind of ['speedster', 'touringSedan', 'armoredLimo', 'coupe', 'panelVan'] as const) {
      for (let slot = 0; slot < (team.vehicles[kind] ?? 0); slot++) {
        const car = w.vehicleFleet?.[`team:${team.id}:${kind}:${slot}`];
        const carFreeForChosen =
          !car ||
          (!car.cargo &&
            !car.unloading &&
            car.orderId == null &&
            car.occupantIds.every((id) => chosenSet.has(id)) &&
            (!chosen[0] || dist(car.pos, chosen[0].pos) <= DRIVE_MIN_DISTANCE));
        if (carFreeForChosen) seats += VEHICLES[kind].capacity;
      }
    }
    if (seats < chosen.length) return waitForDispatch(w, order, 'Waiting for an available car.');
  }

  order.assignedIds = chosen.map((p) => p.id);
  delete order.dispatchWaitReason;
  delete order.driveByLurkUntil;
  delete order.checkedHqForTarget;
  delete order.getawayToVehicle;
  delete order.fusePlanted;
  if ((ORDERS[order.type].target === 'person' || order.type === 'driveBy') && order.targetPersonId != null) {
    const target = w.people[order.targetPersonId], gang = w.gangs[order.gangId];
    const concealed = !!target && isConcealedFromGang(w, order.gangId, target);
    const knownHq =
      concealed && target?.gangId != null ? knownTargetGangHq(w, order.gangId, target.gangId) : null;
    const honestDriveBy =
      order.type === 'driveBy' && target ? honestStreetDriveByTargetPos(w, order.gangId, target) : null;
    if (order.type === 'driveBy' && honestDriveBy) {
      order.targetPos = { x: honestDriveBy.x, y: honestDriveBy.y };
    } else if (order.type === 'driveBy' && knownHq) {
      const door = buildingDoor(w, knownHq);
      order.targetPos = { x: door.x, y: door.y };
    }
    const unknown =
      !!target &&
      !!gang &&
      (whereaboutsUnknown(gang, target) ||
        (concealed && !knownHq) ||
        (order.type === 'driveBy' && !honestDriveBy && !knownHq));
    if (unknown !== !!order.hunting) {
      order.hunting = unknown;
      if (unknown) order.huntStopIds = huntStops(w, order.gangId); else delete order.huntStopIds;
      order.cursor = 0;
    }
    delete order.huntAsking;
    if (order.hunting && w.cityLayout?.original && target && chosen.length) startOriginalHunt(w, order, chosen[0], target);
    else { delete order.huntHallId; delete order.huntLeg; delete order.huntVisitedIds; }
  }
  order.reportedCrewSize = chosen.length;
  order.workedMinutes = 0;
  for (const p of chosen) {
    delete p.layingLow;
    p.orderId = order.id;
  }
  order.state = 'travelling';
  order.cursor = 0;
  order.completedTargets = 0;
  order.results = [];
  delete order.refusals;
  order.failReason = null;
  delete order.waitReleased;
  delete order.waitResumeState;

  if (!atWeekStart) {
    for (const p of chosen) {
      p.streetOrder = null;
      if (p.tramTrip) cancelTramTrip(w, p);
      if (p.vehicleKey) alight(w, p);
      leaveStreetBuilding(w, p);
      clearDestination(p);
    }
  }

  orderAreaStops(w, order, atWeekStart ? undefined : chosen[0]?.pos);

  delete order.businessHold;
  const holding = isProprietorOrder(order) && !selectOpenStop(w, order, chosen[0]?.pos).ok;
  const tp = targetPos(w, order);
  for (const p of chosen) {
    if (atWeekStart && tp) {
      const office = nearestOffice(w, order.gangId, tp);
      if (office) {
        p.pos = buildingDoor(w, office);
      }
    }
  }
  if (holding) {
    // Every proprietor is shut: the crew waits at base (state `waiting`), never fails because it is night.
    startBusinessHold(w, order);
    return true;
  }
  if (tp) allocateTransport(w, team, chosen, tp, order.id, order.type);
  return true;
}

/** Called when the working week begins: hand every queued order its hoods. */
export function beginWeekOrders(w: WorldState): void {
  resetWeekTransport(w);
  for (const p of Object.values(w.people)) if (p.gangId != null && ['hood', 'lieutenant'].includes(p.role) && p.buildingId == null && !p.vehicleKey) {
    clearDestination(p); p.streetOrder = null; p.inVehicle = false;
  }
  for (const team of Object.values(w.teams)) {
    for (const oid of team.orderIds) {
      const order = w.orders[oid];
      if (!order || ['done', 'failed', 'cancelled'].includes(order.state)) continue;
      order.state = 'queued';
      order.assignedIds = [];
    }
  }
  for (const p of peopleList(w)) p.orderId = null;

  for (const team of Object.values(w.teams)) {
    for (const oid of team.orderIds) {
      const order = w.orders[oid];
      if (!order || order.state !== 'queued') continue;
      assignOrder(w, team, order, true);
    }
  }
}

export function rejoinPlannedOrders(w: WorldState): void {
  for (const p of peopleList(w)) {
    if (p.resumeOrderId == null || p.streetOrder) continue;
    const order = w.orders[p.resumeOrderId];
    delete p.resumeOrderId;
    if (p.status !== 'active' || p.orderId != null || !order || !order.assignedIds.includes(p.id) ||
      !['travelling', 'executing', 'waiting'].includes(order.state)) continue;
    p.orderId = order.id;
    const tp = targetPos(w, order);
    if (!tp || order.state === 'waiting') continue;
    if (order.state === 'executing' && !ORDERS[order.type].wholeWeek && orderActors(w, order).length === 1) order.state = 'travelling';
    setDestination(w, p, tp);
  }
}

export const awaitingStreetCrew = (w: WorldState, order: Order) =>
  order.assignedIds.some((id) => w.people[id]?.resumeOrderId === order.id && w.people[id].status === 'active');

export function throwStandSpot(w: WorldState, site: Building, index = 0, count = 1): Vec2 {
  const door = buildingDoor(w, site);
  const entrance = site.frontId != null ? w.buildings[site.frontId] ?? site : site;
  const center = w.lots[entrance.lotId]?.center ?? door;
  const dx = door.x - center.x;
  const dy = door.y - center.y;
  const dl = Math.hypot(dx, dy);
  const nx = dl > 1e-4 ? dx / dl : 0;
  const ny = dl > 1e-4 ? dy / dl : 1;
  const tx = -ny;
  const ty = nx;
  const spread = count > 1 ? (index - (count - 1) * 0.5) * 0.68 : 0;
  return {
    x: door.x + nx * 0.25 + tx * spread,
    y: door.y + ny * 0.25 + ty * spread,
  };
}

export function workForTarget(w: WorldState, order: Order, actors: Person[], loadout: Loadout): number {
  if (order.raidDelivery) return 10;
  if (order.kidnapDelivery) return 10;
  if (order.type === 'driveBy') return Math.max(1, actors.length);
  // A hit is over in minutes once the crew is at the door, not hours (planning budgets keep `minutesPerTarget`).
  if (order.type === 'kill') {
    const outdoorTarget = order.targetPersonId != null ? w.people[order.targetPersonId] : null;
    if (outdoorTarget && outdoorTarget.buildingId == null && actors.some((a) => loadout.has(a.id))) {
      return 3 + (order.id % 3);
    }
    return 10 + (order.id % 7);
  }
  if (order.type === 'assault') return 10 + (order.id % 7);
  if (order.type === 'pressureWitness' || order.type === 'kidnap') return 12 + (order.id % 9);
  const def = ORDERS[order.type];
  const skill = starFactor(orderCrewSkill(actors, order.type, loadout));
  void w;
  if (order.type === 'collectProtection') {
    return Math.max(3, Math.round(def.minutesPerTarget * (1.3 - skill * 0.45)));
  }
  if (order.type === 'adjustProtection') {
    return Math.max(5, Math.round(def.minutesPerTarget * (1.3 - skill * 0.45)));
  }
  if (order.type === 'bomb') {
    return Math.max(12, 24 * (1.35 - skill * 0.5));
  }
  const stage = order.type === 'export' ? (order.exportDelivery ? 0.25 : 0.75) : 1;
  return Math.max(20, def.minutesPerTarget * (1.35 - skill * 0.5) * stage);
}

export function managerCandidates(team: Team, actors: Person[]): Person[] {
  return actors.filter(
    (p): p is Person =>
      !!p && p.status === 'active' && p.buildingId == null && p.id !== team.lieutenantId,
  );
}

export function assignManager(w: WorldState, team: Team, building: Building, actors: Person[], fromReserve = false): boolean {
  const pool = managerCandidates(team, actors);
  if (!pool.length && fromReserve) {
    const gang = w.gangs[team.gangId];
    for (const id of gang?.poolIds ?? []) {
      const p = w.people[id];
      if (p && p.gangId === gang.id && p.role === 'hood' && p.status === 'active' && p.buildingId == null &&
        p.orderId == null && p.resumeOrderId == null && !p.streetOrder) pool.push(p);
    }
  }
  if (!pool.length) return false;
  pool.sort(
    (a, b) =>
      managerSkillScoreForType(b.skills, building.typeId) -
        managerSkillScoreForType(a.skills, building.typeId) || a.id - b.id,
  );
  const mgr = pool[0];
  const idx = team.memberIds.indexOf(mgr.id);
  if (idx >= 0) team.memberIds.splice(idx, 1);
  mgr.teamId = null;
  mgr.orderId = null;
  mgr.buildingId = building.id;
  dismount(w, mgr);
  mgr.pos = { ...w.lots[building.lotId].center };
  mgr.dest = null;
  mgr.path = [];
  building.managerId = mgr.id;
  const gang = w.gangs[team.gangId];
  if (gang) gang.poolIds = gang.poolIds.filter((id) => id !== mgr.id);
  return true;
}

/** Arm's length for people drawn at 1.3× (render CHARACTER_SCALE). */
export const CONTACT_DISTANCE = .9 * 1.3;

export function keepContactDistance(actors: readonly Person[], target: Person): void {
  if (target.inVehicle) return;
  for (const a of actors) {
    if (a === target || a.inVehicle || dist(a.pos, target.pos) >= CONTACT_DISTANCE - .1) continue;
    const dx = a.pos.x - target.pos.x, dy = a.pos.y - target.pos.y, d = Math.hypot(dx, dy);
    const angle = d > 1e-3 ? Math.atan2(dy, dx) : (a.id % 8) * Math.PI / 4;
    a.pos = { x: target.pos.x + Math.cos(angle) * CONTACT_DISTANCE, y: target.pos.y + Math.sin(angle) * CONTACT_DISTANCE };
  }
}

export function blastAtVictim(w: WorldState, gangId: ID, victim: Person, damage: number): void {
  const blockId = blockAtPos(w, victim.pos);
  if (blockId != null) blastFear(w, gangId, { blockId, ownerPersonId: victim.id }, damage);
}

/**
 * Why an order that achieved nothing is reported as failed. An extortion where every visited proprietor
 * said no is spelled out as a refusal (the crew DID reach the owner), never as a vague "nothing came of it".
 */
export function orderFailureReason(w: WorldState, order: Order): string {
  const refusals = order.refusals ?? [];
  if (order.type === 'extort' && refusals.length > 0 && order.completedTargets === 0) {
    if (refusals.length === 1) {
      const site = w.buildings[refusals[0].buildingId];
      const shop = site ? placeName(w, site) : 'The proprietor';
      return `${shop} refused protection — send Intimidate, Smash Up, or Torch after closing`;
    }
    return `All ${refusals.length} proprietors refused protection (use Intimidate, Smash Up, or Torch after closing)`;
  }
  return order.lastMiss ?? 'Nothing came of it.';
}

