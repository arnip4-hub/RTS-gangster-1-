import { notifyAiIncident } from '../ai';
import { breakTruceIfActive, evaluateHonestAttribution, hasActiveTruce, recordAttributedKidnapping } from '../ai/diplomacyWarfare';
import { issueAiRansomDemand } from '../ai/hostageWarfare';
import {
  checkPostRansomBetrayal,
  recordBossTrauma,
  recordObservedRivalDelivery,
  recordPremisesAttacked,
  recordTruckHijacked,
} from '../ai/memory';
import { INCIDENT_HOSTILITY, provoke } from '../aiStance';
import { INDOOR_ORDERS, validAmbushTarget } from '../ambush';
import {
  BLAST_DAMAGE,
  attitudeScore,
  blastFear,
  effectiveHostility,
  fearOf,
  hostilityOf,
  NO_ORIGINAL_CHANNEL,
  opinionShift,
  ownerSquealLevel,
  setAttitude,
  shiftAttitude,
} from '../attitudes';
import { respondToBureauViolence } from '../bureauViolence';
import { resetBusinessInvestigation } from '../businessState';
import { campaignMinute, weekDuration } from '../calendar';
import {
  activeCaseStatements,
  addCaseEvidence,
  caseEvidenceStrength,
  ensurePoliceFile,
  personHasActiveWarrant,
  refreshCaseIdentity,
  refreshPoliceWanted,
} from '../caseEvidence';
import { freeCaptive, ransomQuote } from '../captivity';
import {
  canCarryBulkCargo,
  cargoVehicles,
  cargoWarehouse,
  emptyGoods,
  goodsTotal,
  loadCargo,
  refreshExportCargo,
  routeCargoReturn,
  unloadCargo,
} from '../cargo';
import { donationAmount, donationTarget } from '../charity';
import { createPerson, hoodPayDemand } from '../citygen';
import { blockPavement } from '../cityLayout';
import { DRIVE_MIN_DISTANCE, ORDERS, VEHICLES } from '../constants';
import { BUILDING_BY_ID, coverQuality } from '../data/buildings';
import { buildingList, peopleList } from '../entityLists';
import { addNews, blockAtPos, recordCrime, reportBusinessMove, shiftLocalOpinion } from '../events';
import { isExportTerminal, nearestExportTerminal, recoverExportGoods } from '../exportGoods';
import { payCash, receiveCash, receiveOrderCash } from '../finances';
import {
  activeEmbargoControllerAgainst,
  breakWildcatStrikeByForce,
  breakWildcatStrikeNearPerson,
  controlledUnionsOf,
  hasUnionIndustrialLeverage,
  isBuildingOnStrike,
  UNION_EMBARGO_TARIFF,
  UNION_INDUSTRIAL_EXTORT_BONUS,
  UNION_RECRUIT_SKILL_BONUS,
} from '../laborUnions';
import { managerSkillScoreForType } from '../systems/economy';
import { handleJurorViolenceBlowback } from '../rtsCourts';
import { divertHijackedDelivery } from '../goodsDelivery';
import { goodsRoom, isStorageSite } from '../goodsStorage';
import { clearDestination, setDestination, stepPerson } from '../movement';
import { buildingMapIntel, isConcealedFromGang, personMapPosition } from '../mapIntel';
import {
  OPENING_DEPARTURE_LEAD,
  PROPRIETOR_ORDERS,
  isBusinessOpen,
  isBusinessOpenSoon,
  minutesUntilBusinessOpens,
  nextOpeningLabel,
} from '../businessHours';
import { ensureOwnerRelative, kidnappableBy } from '../officialFamilies';
import { crewOrderSkill } from '../orderSkills';
import { crewDriveBySeatCapacity, crewHasFirearm, orderStaffing } from '../orderStaffing';
import { rememberPersonalEvent } from '../personalHistory';
import { centreLotNeedsFront, protectionFee, purchasablePremisesType } from '../premises';
import { presentAttack, presentBuildingEffect, presentThrow, THROW_TIMING } from '../presentationEvents';
import type { Rng } from '../rng';
import { recordSqueal } from '../squealers';
import { leaveStreetBuilding } from '../streetBuilding';
import { replanPursuit, shoutToHaltTarget } from '../streetPursuit';
import { startBuildingEmergency } from '../systems/buildingEmergency';
import { originalHuntArrived, originalHuntFinds, startOriginalHunt } from '../systems/originalHunt';
import { observeTargetRace } from '../targetRace';
import { claimedTerritoryBlocks, distanceToTerritory } from '../territory';
import { isWeekend, policeOnDuty } from '../duty';
import { trafficContext } from '../traffic';
import { arriveAtTramPlatformIfClose, cancelTramTrip } from '../tramCommute';
import {
  afterTransportStep,
  allocateTransport,
  alight,
  availableVehicle,
  dismount,
  isProtectedByArmoredLimo,
  orderVehicles,
  reboardOrRouteActors,
  reconcileTransport,
  resetWeekTransport,
  resolveArmoredLimoHit,
  sendHome,
  stepOut,
  stepOutToDoor,
  transportPlan,
  walkToParkedVehicle,
} from '../transport';
import type { Building, Gang, ID, Order, OrderType, Person, Skills, Team, Vec2, WorldState } from '../types';
import { isCoastClearForHit, isFortifiedLawBuilding, policeWithin, resolveHitApproach, tailPoint, vantagePoint } from '../hitTactics';
import { allocateWeapons, attackProfile, type Loadout } from '../weapons';
import { onGangPayroll } from '../payrollMark';
import {
  allBuildings,
  buildingDoor,
  buildingName,
  buildingsOfBlock,
  CENTRE_LOT,
  dist,
  placeName,
  skillAvg,
  starFactor,
  typeOf,
} from '../world';
import { huntStops, isValidAreaTarget, orderAreaStops, standingBlocks, whereaboutsUnknown } from './orderPlanning';
import { buildingValue, forgetWhatWasThere, premisesAskingPrice } from './sitePricing';
import {
  burnBuilding,
  damageBuilding,
  destroyBuilding,
  finishOrder,
  isIndestructibleCivicLandmark,
  killPerson,
  knockDown,
  nearestOffice,
  orderActors,
  reportToGang,
} from './teamLifecycle';

function squealIfAbove200(w: WorldState, gang: Gang, owner: Person, building: Building, pos: Vec2): void {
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

function actorSkill(actors: Person[], skills: (keyof Skills)[]): number {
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

function successChance(actors: Person[], skills: (keyof Skills)[], difficulty: number): number {
  const s = starFactor(actorSkill(actors, skills));
  return Math.max(0.03, Math.min(0.97, 0.18 + s * 0.85 - difficulty * 0.75));
}

function orderCrewSkill(actors: Person[], type: OrderType, loadout: Loadout): number {
  return crewOrderSkill(actors, ORDERS[type], p => loadout.has(p.id));
}

function orderChance(actors: Person[], type: OrderType, loadout: Loadout, difficulty: number): number {
  const s = starFactor(orderCrewSkill(actors, type, loadout));
  return Math.max(0.03, Math.min(0.97, 0.18 + s * 0.85 - difficulty * 0.75));
}

function roll(rng: Rng, actors: Person[], skills: (keyof Skills)[], difficulty: number): boolean {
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

function spend(w: WorldState, gang: Gang, amount: number, treatment: 'operating' | 'capital' = 'operating'): boolean {
  if (gang.cash < amount) return false;
  payCash(w, gang, 'purchases', amount, treatment, treatment === 'capital');
  return true;
}

function onTheStreet(p: Person): boolean {
  return p.status === 'active' || p.status === 'beaten';
}

const HIT_ORDERS: ReadonlySet<OrderType> = new Set<OrderType>(['kill', 'assault']);

/**
 * A stakeout hit holds while its target is inside a building, or out on the street within reach of the
 * police. A target who walks into an ordinary building clear of the law is followed in (breach).
 */
function stakeoutHolds(w: WorldState, order: Order): boolean {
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

/**
 * Honest fog-of-war position for a Street Drive-By (`targetPersonId`):
 * returns `target.pos` ONLY when `target` is a public non-gang figure, at a mapped
 * rival premise (`personMapPosition`), or visually spotted outdoors near `gangId`'s
 * own men or businesses — never leaking hidden coordinates across town.
 */
function honestStreetDriveByTargetPos(w: WorldState, gangId: ID, target: Person): Vec2 | null {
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

function knownTargetGangHq(w: WorldState, viewerGangId: ID, targetGangId: ID): Building | null {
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

function huntPos(w: WorldState, order: Order): Vec2 | null {
  if (order.huntTip) return order.huntTip;
  if (order.huntHallId != null) { const hall = w.buildings[order.huntHallId]; return hall ? buildingDoor(w, hall) : null; }
  const stops = order.huntStopIds ?? [];
  const id = stops.length ? stops[order.cursor % stops.length] : undefined;
  const b = id != null ? w.buildings[id] : null;
  return b ? buildingDoor(w, b) : null;
}

function targetPos(w: WorldState, order: Order): Vec2 | null {
  const def = ORDERS[order.type];
  if (order.exportDelivery) {
    const terminal = w.buildings[order.exportDelivery.terminalId];
    return isExportTerminal(terminal) ? buildingDoor(w, terminal) : null;
  }
  if (order.raidDelivery) { const warehouse = w.buildings[order.raidDelivery.warehouseId]; return warehouse ? buildingDoor(w, warehouse) : null; }
  if (order.kidnapDelivery) {
    let office = w.buildings[order.kidnapDelivery.officeId];
    if (!office || office.ownerGangId !== order.gangId || office.state === 'destroyed' || office.typeId !== 'office') {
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
function visitSite(w: WorldState, order: Order, b: Building): Building {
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

function isProprietorOrder(order: Order): boolean {
  return PROPRIETOR_ORDERS.has(order.type) && !order.hunting && !order.exportDelivery && !order.raidDelivery &&
    !order.kidnapDelivery && !order.waitReleased;
}

/**
 * Proprietor-facing orders deal with the owner at the counter: pick the next stop that is open (or opens
 * within the departure lead), pulling it to the cursor. `ok` is false when every remaining stop is closed.
 */
function selectOpenStop(w: WorldState, order: Order, fromPos?: Vec2): { ok: boolean; swapped: boolean } {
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
function startBusinessHold(w: WorldState, order: Order): void {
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

function pullBackWarrantedActorsBeforeNextStop(w: WorldState, order: Order): boolean {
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
function releaseBusinessHold(w: WorldState, order: Order, _actors: Person[]): void {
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
    clearDestination(a);
  }
  order.state = 'travelling';
  selectOpenStop(w, order, remainingActors[0]?.pos);
  const tp = targetPos(w, order);
  if (tp && team) allocateTransport(w, team, remainingActors, tp, order.id, order.type);
}

/**
 * Overnight hold: the crew returns to base and waits inside; released in time to reach the door as it
 * opens. Returns true once released (the order is travelling again), false while still holding.
 */
function tickBusinessHold(w: WorldState, order: Order, actors: Person[], minutes: number): boolean {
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
    const reach = a.inVehicle ? 14 : 4;
    if (dist(a.pos, door) > reach) {
      if (!a.dest && !a.tramTrip) setDestination(w, a, door);
      stepPerson(a, minutes, trafficContext(w));
      if (a.tramTrip) { arriveAtTramPlatformIfClose(w, a); continue; }
    }
    if (dist(a.pos, door) <= reach) {
      if (a.vehicleKey) dismount(w, a);
      clearDestination(a);
      a.inVehicle = false;
      a.pos = { ...door };
    }
  }
  return false;
}

const HUNT_SIGHT = 30;
const HUNT_TIP_ERROR = 100;
const huntSharpness = (actors: Person[]) => starFactor(actorSkill(actors, ['intelligence', 'intimidation']));
const huntAskMinutes = (actors: Person[]) => Math.round(90 - 60 * huntSharpness(actors));

function waitForDispatch(w: WorldState, order: Order, reason: string): false {
  if (order.dispatchWaitReason == null)
    reportToGang(w, order.gangId, 'waiting', `${ORDERS[order.type].name} is queued: ${reason}`);
  order.dispatchWaitReason = reason;
  return false;
}

function assignOrder(w: WorldState, team: Team, order: Order, atWeekStart = false): boolean {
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

function rejoinPlannedOrders(w: WorldState): void {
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

const awaitingStreetCrew = (w: WorldState, order: Order) =>
  order.assignedIds.some((id) => w.people[id]?.resumeOrderId === order.id && w.people[id].status === 'active');

function throwStandSpot(w: WorldState, site: Building, index = 0, count = 1): Vec2 {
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

function workForTarget(w: WorldState, order: Order, actors: Person[], loadout: Loadout): number {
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

/** An ambush has fulfilled its order once its crew kills a rival at the post. */
export function completeAmbush(w: WorldState, actor: Person, victim: Person): void {
  const order = actor.orderId == null ? null : w.orders[actor.orderId];
  if (order?.type !== 'ambush' || order.state !== 'executing') return;
  order.completedTargets++;
  order.results.push(`Ambushed ${victim.name}. The crew is returning to headquarters.`);
  finishOrder(w, order, null);
}

function standingGuards(w: WorldState, b: Building): number {
  let n = b.guardIds.includes(-1) ? 1 : 0;
  for (const id of b.guardIds) if (id !== -1 && w.people[id]?.status === 'active') n++;
  return n;
}

function tickStandingOrder(
  w: WorldState,
  rng: Rng,
  order: Order,
  actors: Person[],
  minutes: number,
  loadout: Loadout,
): void {
  switch (order.type) {
    case 'patrol':
    case 'ambush': {
      if (order.type === 'ambush' && order.ambushTargetId != null) {
        const target = w.people[order.ambushTargetId];
        if (target?.status === 'dead') {
          order.completedTargets++;
          order.results.push(`${target.name} is dead. The ambush crew is returning to headquarters.`);
          finishOrder(w, order, null);
          return;
        }
        if (validAmbushTarget(w, order, target)) {
          for (const a of actors) {
            if (dist(a.pos, target.pos) <= attackProfile(loadout, a).spec.range) clearDestination(a);
            else {
              if (!a.dest) setDestination(w, a, target.pos);
              stepPerson(a, minutes, trafficContext(w));
            }
          }
          return;
        }
        delete order.ambushTargetId;
        for (const a of actors) clearDestination(a);
      }
      for (const a of actors) {
        if (!a.dest) {
          order.cursor++;
          const tp = targetPos(w, order);
          if (tp) {
            const blocks = standingBlocks(w, order);
            const block = w.blocks[blocks[order.cursor % Math.max(1, blocks.length)]];
            setDestination(w, a, w.cityLayout && block ? blockPavement(block, rng.int(0, 100000)) :
              { x: tp.x + rng.range(-14, 14), y: tp.y + rng.range(-14, 14) });
          }
        } else {
          stepPerson(a, minutes, trafficContext(w));
        }
      }
      if (order.type === 'patrol' && rng.chance(0.004 * minutes)) {
        for (const blockId of standingBlocks(w, order)) {
          const blk = w.blocks[blockId];
          if (!blk) continue;
          blk.crimeHeat = Math.max(0, blk.crimeHeat - 0.6);
          shiftLocalOpinion(w, blk.center, 40, order.gangId, 0.5);
        }
      }
      break;
    }
    case 'guardBusiness': {
      const bId = order.targetBuildingIds[0];
      const b = bId != null ? w.buildings[bId] : null;
      if (!b || b.state === 'destroyed' || b.ownerGangId !== order.gangId) {
        finishOrder(w, order, 'The site is gone.');
        return;
      }
      const door = buildingDoor(w, b);
      for (const a of actors) {
        if (a.inVehicle) { dismount(w, a); clearDestination(a); }
        if (dist(a.pos, door) > 5) {
          if (!a.dest && !a.tramTrip) setDestination(w, a, door);
          stepPerson(a, minutes, trafficContext(w));
          if (a.tramTrip) arriveAtTramPlatformIfClose(w, a);
        } else if (!b.guardIds.includes(a.id)) {
          b.guardIds.push(a.id);
        }
        if (b.guardIds.includes(a.id) && b.hidesId != null) {
          const hidden = w.buildings[b.hidesId];
          if (hidden && !hidden.guardIds.includes(a.id)) hidden.guardIds.push(a.id);
        }
      }
      break;
    }
    case 'goTo': {
      for (const a of actors) {
        if (a.dest) stepPerson(a, minutes, trafficContext(w));
        if (a.tramTrip) arriveAtTramPlatformIfClose(w, a);
      }
      break;
    }
    case 'hijack': {
      const point = order.targetPos;
      if (!point) { finishOrder(w, order, 'Choose a roadside position.'); return; }
      for (const a of actors) {
        if (a.inVehicle) { dismount(w, a); clearDestination(a); }
        if (dist(a.pos, point) > 8) {
          if (!a.dest) setDestination(w, a, point);
          stepPerson(a, minutes, trafficContext(w));
        }
      }
      if (actors.every(a => dist(a.pos, point) > 12)) break;
      const delivery = Object.values(w.goodsDeliveries ?? {}).filter(d => d.gangId !== order.gangId &&
        !hasActiveTruce(w, order.gangId, d.gangId) &&
        !d.returning && d.amount > 0 && dist(d.pos, point) <= 20 && w.gangs[d.gangId] &&
        !w.gangs[d.gangId].eliminated).sort((a, b) => dist(a.pos, point) - dist(b.pos, point))[0];
      if (!delivery) {
        const rivalFleetCargo = Object.values(w.vehicleFleet ?? {})
          .filter(
            (v) =>
              v.gangId !== order.gangId &&
              canCarryBulkCargo(v.kind) &&
              !!v.cargo &&
              goodsTotal(v.cargo.goods) > 0 &&
              !hasActiveTruce(w, order.gangId, v.gangId) &&
              dist(v.pos, point) <= 20 &&
              !!w.gangs[v.gangId] &&
              !w.gangs[v.gangId].eliminated,
          )
          .sort((a, b) => dist(a.pos, point) - dist(b.pos, point))[0];
        if (!rivalFleetCargo?.cargo) break;
        const primaryKind = (['counterfeit', 'stolen', 'liquor'] as const).find(
          (k) => rivalFleetCargo.cargo!.goods[k] > 0,
        );
        if (!primaryKind) break;
        const fleetStores = buildingList(w)
          .filter(
            (b) =>
              b.ownerGangId === order.gangId &&
              b.state === 'trading' &&
              isStorageSite(b) &&
              goodsRoom(b, primaryKind) > 0,
          )
          .sort((a, b) => dist(buildingDoor(w, a), point) - dist(buildingDoor(w, b), point));
        if (!fleetStores.length) break;
        const lead = actors[0];
        const victimGang = w.gangs[rivalFleetCargo.gangId];
        const carrierLabel = rivalFleetCargo.kind === 'panelVan' ? 'panel van' : 'truck';
        recordObservedRivalDelivery(w, order.gangId, victimGang.id);
        const hijackAttributed = evaluateHonestAttribution(w, victimGang, order.gangId, rivalFleetCargo.pos, lead.id).attributed;
        const crime = recordCrime(w, rng, {
          gangId: order.gangId,
          perpetratorId: lead.id,
          type: 'hijack',
          pos: rivalFleetCargo.pos,
          buildingId: rivalFleetCargo.cargo.sourceId,
          isPublic: true,
        });
        notifyAiIncident(
          w,
          {
            victimGangId: victimGang.id,
            kind: 'hijack',
            pos: rivalFleetCargo.pos,
            buildingId: rivalFleetCargo.cargo.sourceId,
            attackerGangId: order.gangId,
            attackerPersonId: lead.id,
          },
          rng,
        );
        const success = roll(rng, actors, ['firearms', 'driving', 'stealth'], 0.4);
        if (!success) {
          if (hijackAttributed) recordObservedRivalDelivery(w, victimGang.id, order.gangId);
          order.results.push(`The driver of ${victimGang.name}'s ${carrierLabel} escaped the hijack.`);
          if (!crime.reported) {
            crime.reported = true;
            w.gangs[order.gangId].evidence = Math.min(100, w.gangs[order.gangId].evidence + 3);
          }
          reportToGang(w, order.gangId, 'failed', `The driver of ${victimGang.name}'s ${carrierLabel} escaped your hijack attempt.`, rivalFleetCargo.pos, lead.id, undefined, rivalFleetCargo.cargo.sourceId, 'hijack');
          reportToGang(w, victimGang.id, 'combat', `One of your freight ${carrierLabel}s escaped a hijack attempt.`, rivalFleetCargo.pos, null, undefined, rivalFleetCargo.cargo.sourceId, 'hijack');
          finishOrder(w, order, 'The hijack failed and the driver reported it.');
          return;
        }
        const ownCarrier = orderVehicles(w, actors).find((cv) => canCarryBulkCargo(cv.kind) && !cv.cargo);
        let maxHaul = ownCarrier ? VEHICLES[ownCarrier.kind].cargo : VEHICLES[rivalFleetCargo.kind].cargo;
        const seized = emptyGoods();
        for (const k of ['counterfeit', 'stolen', 'liquor'] as const) {
          const take = Math.min(rivalFleetCargo.cargo.goods[k], goodsRoom(fleetStores[0], k), maxHaul);
          if (take <= 0) continue;
          seized[k] = take;
          rivalFleetCargo.cargo.goods[k] -= take;
          maxHaul -= take;
        }
        const seizedCount = goodsTotal(seized);
        if (seizedCount <= 0) break;
        const sourceId = rivalFleetCargo.cargo.sourceId;
        if (goodsTotal(rivalFleetCargo.cargo.goods) <= 0) delete rivalFleetCargo.cargo;
        if (ownCarrier) {
          ownCarrier.cargo = {
            goods: seized,
            sourceId,
            orderId: null,
            purpose: 'return',
            destinationId: fleetStores[0].id,
          };
          routeCargoReturn(w, ownCarrier);
        } else {
          for (const k of ['counterfeit', 'stolen', 'liquor'] as const) {
            fleetStores[0].stock[k] += seized[k];
          }
        }
        recordTruckHijacked(w, victimGang.id, hijackAttributed ? order.gangId : null);
        order.completedTargets++;
        order.results.push(`Seized ${seizedCount} cases of ${primaryKind} from ${victimGang.name}'s ${carrierLabel} for ${placeName(w, fleetStores[0])}.`);
        reportToGang(w, order.gangId, 'combat', `Your crew hijacked ${victimGang.name}'s ${carrierLabel} carrying ${seizedCount} cases of ${primaryKind}.`, rivalFleetCargo.pos, lead.id, undefined, fleetStores[0].id, 'hijack');
        reportToGang(w, victimGang.id, 'failed', `A freight ${carrierLabel} carrying ${seizedCount} cases of ${primaryKind} was hijacked.`, rivalFleetCargo.pos, null, undefined, sourceId, 'hijack');
        finishOrder(w, order, null);
        break;
      }
      const stores = buildingList(w).filter(b => b.ownerGangId === order.gangId && b.state === 'trading' &&
        isStorageSite(b) && goodsRoom(b, delivery.kind) >= delivery.amount &&
        (!delivery.manifestKind || goodsRoom(b, delivery.manifestKind) >= (delivery.manifestCases ?? 0)));
      stores.sort((a, b) => dist(buildingDoor(w, a), point) - dist(buildingDoor(w, b), point));
      if (!stores.length) break;
      const lead = actors[0], victimGang = w.gangs[delivery.gangId];
      recordObservedRivalDelivery(w, order.gangId, victimGang.id);
      const hijackAttributed = evaluateHonestAttribution(w, victimGang, order.gangId, delivery.pos, lead.id).attributed;
      const crime = recordCrime(w, rng, { gangId: order.gangId, perpetratorId: lead.id,
        type: 'hijack', pos: delivery.pos, buildingId: delivery.sourceId, isPublic: true });
      notifyAiIncident(w, {
        victimGangId: victimGang.id,
        kind: 'hijack',
        pos: delivery.pos,
        buildingId: delivery.sourceId,
        attackerGangId: order.gangId,
        attackerPersonId: lead.id,
      }, rng);
      const success = roll(rng, actors, ['firearms', 'driving', 'stealth'], .4);
      if (!success) {
        if (hijackAttributed) recordObservedRivalDelivery(w, victimGang.id, order.gangId);
        order.results.push(`The driver of ${victimGang.name}'s truck escaped the hijack.`);
        if (!crime.reported) { crime.reported = true; w.gangs[order.gangId].evidence = Math.min(100, w.gangs[order.gangId].evidence + 3); }
        reportToGang(w, order.gangId, 'failed', `The driver of ${victimGang.name}'s truck escaped your hijack attempt.`, delivery.pos, lead.id, undefined, delivery.sourceId, 'hijack');
        reportToGang(w, victimGang.id, 'combat', `One of your freight trucks escaped a hijack attempt.`, delivery.pos, null, undefined, delivery.sourceId, 'hijack');
        finishOrder(w, order, 'The hijack failed and the driver reported it.');
        return;
      }
      recordTruckHijacked(w, victimGang.id, hijackAttributed ? order.gangId : null);
      divertHijackedDelivery(w, delivery, order.gangId, stores[0]);
      order.completedTargets++;
      order.results.push(`Seized ${delivery.amount} cases of ${delivery.kind} from ${victimGang.name}; the truck is bound for ${placeName(w, stores[0])}.`);
      reportToGang(w, order.gangId, 'combat', `Your crew hijacked ${victimGang.name}'s truck carrying ${delivery.amount} cases of ${delivery.kind}.`, delivery.pos, lead.id, undefined, stores[0].id, 'hijack');
      reportToGang(w, victimGang.id, 'failed', `A freight truck carrying ${delivery.amount} cases of ${delivery.kind} was hijacked.`, delivery.pos, null, undefined, delivery.sourceId, 'hijack');
      finishOrder(w, order, null);
      break;
    }
    default:
      break;
  }
}

function managerCandidates(team: Team, actors: Person[]): Person[] {
  return actors.filter(
    (p): p is Person =>
      !!p && p.status === 'active' && p.buildingId == null && p.id !== team.lieutenantId,
  );
}

function assignManager(w: WorldState, team: Team, building: Building, actors: Person[], fromReserve = false): boolean {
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

function blastAtVictim(w: WorldState, gangId: ID, victim: Person, damage: number): void {
  const blockId = blockAtPos(w, victim.pos);
  if (blockId != null) blastFear(w, gangId, { blockId, ownerPersonId: victim.id }, damage);
}

/**
 * Why an order that achieved nothing is reported as failed. An extortion where every visited proprietor
 * said no is spelled out as a refusal (the crew DID reach the owner), never as a vague "nothing came of it".
 */
function orderFailureReason(w: WorldState, order: Order): string {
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

function resolveTarget(
  w: WorldState,
  rng: Rng,
  team: Team,
  order: Order,
  actors: Person[],
  loadout: Loadout,
  preRolledSuccess?: boolean,
  skipThrowCue = false,
): string | null | void {
  const gang = w.gangs[order.gangId];
  if (!gang) return;
  const def = ORDERS[order.type];
  const lead = actors[0];
  const bId = order.targetBuildingIds[order.cursor];
  const building = bId != null ? w.buildings[bId] : null;
  const victim =
    order.targetPersonId != null
      ? w.people[order.targetPersonId]
      : order.type === 'bribe' && building?.ownerPersonId != null
        ? w.people[building.ownerPersonId]
        : null;
  if ((order.type === 'kill' || (order.type === 'driveBy' && order.targetPersonId != null)) && victim?.status === 'dead') {
    order.results.push(`${victim.name} is already dead.`);
    return;
  }
  if (order.type === 'driveBy' && order.targetPersonId != null) {
    if (!victim || ['jailed', 'kidnapped'].includes(victim.status)) {
      return finishOrder(w, order, 'The target could not be found.');
    }
    if (victim.buildingId != null || !onTheStreet(victim)) {
      order.state = 'travelling';
      order.driveByLurkUntil ??= campaignMinute(w) + 60;
      return;
    }
  }
  if (def.target === 'person' && !order.kidnapDelivery && (!victim || !onTheStreet(victim))) return finishOrder(w, order, 'The target could not be found.');
  const here = building ? w.lots[building.lotId].center : victim ? victim.pos : lead.pos;
  if (victim && !order.kidnapDelivery && order.type !== 'driveBy') keepContactDistance(actors, victim);

  const say = (s: string) => order.results.push(s);
  let missed: string | null = null;
  const miss = (s: string) => { order.results.push(s); missed = s; };
  const refused = (s: string, site: Building) => {
    (order.refusals ??= []).push({ line: order.results.length, buildingId: site.id });
    site.knowledge[gang.id] = Math.max(site.knowledge[gang.id] ?? 0, 2);
    miss(s);
  };
  const signUp = (site: Building) => {
    const base = protectionFee(site);
    site.protection = { gangId: gang.id, weekly: base, base, refusing: false, grievance: 0 };
    delete site.uncollectedWeeks;
    site.knowledge[gang.id] = Math.max(site.knowledge[gang.id] ?? 0, 2);
    delete site.extortRefusedBy;
    say(`${placeName(w, site)} now pays $${base.toLocaleString('en-US')} a week.`);
  };

  switch (order.type) {
    case 'buyPremises': {
      if (!building) return finishOrder(w, order, 'No such site.');
      if (building.ownerGangId != null) return finishOrder(w, order, 'Somebody else already owns it.');
      if (building.state === 'destroyed' || !purchasablePremisesType(building))
        return finishOrder(w, order, 'Those premises are no longer available to buy.');
      if (centreLotNeedsFront(w, gang.id, building))
        return finishOrder(w, order, 'You no longer own a business on that block, so the land behind it was not for sale.');
      const cost = premisesAskingPrice(w, building);
      if (!spend(w, gang, cost, 'capital')) return finishOrder(w, order, 'You could not cover the asking price.');
      let staffed: boolean | null = null;
      building.acquisitionCost = cost;
      const seller = building.ownerPersonId != null ? w.people[building.ownerPersonId] : null;
      if (seller) setAttitude(seller, gang.id, { hostility: hostilityOf(seller, gang.id) >> 1, fear: fearOf(seller, gang.id) - 64 });
      building.ownerGangId = gang.id;
      building.protection = null;
      building.knowledge[gang.id] = 4;
      if (building.cls !== 'empty' && building.state !== 'damaged' && building.fbiClosedWeek == null) {
        building.state = 'trading';
        staffed = assignManager(w, team, building, actors, true);
      }
      say(`Bought ${placeName(w, building)} for $${cost.toLocaleString('en-US')}.`);
      if (staffed) say(`${w.people[building.managerId ?? -1]?.name ?? 'A hood'} stays on to run it.`);
      else if (staffed === false) {
        say('Nobody was free to stay and run it: send a hood with Run Business.');
        reportToGang(w, gang.id, 'waiting', `${placeName(w, building)} has nobody running it.`, here, lead.id);
      }
      reportBusinessMove(w, gang.id, building, 'bought');
      reportToGang(w, gang.id, 'waiting', `Acquired ${placeName(w, building)}.`, here, lead.id);
      break;
    }

    case 'setUpBusiness': {
      if (!building) return finishOrder(w, order, 'No such site.');
      if (building.discovered || building.fbiClosedWeek != null) return finishOrder(w, order, 'Shut down the operation found by the FBI before rebuilding.');
      if (building.ownerGangId !== gang.id) return finishOrder(w, order, 'You do not own that land.');
      const typeId = order.opts.businessTypeId;
      const t = typeId ? BUILDING_BY_ID[typeId] : null;
      if (!t) return finishOrder(w, order, 'No business type was chosen.');
      const lot = w.lots[building.lotId];
      if (t.cls !== 'illegal' && lot.index === CENTRE_LOT)
        return finishOrder(w, order, 'Only illegal businesses belong in the centre of a block.');
      if (t.cls === 'municipal') return finishOrder(w, order, 'Only the city builds those.');

      // Direct back-room illegal operation inside an owned trading legal building (no separate centre lot needed).
      if (t.cls === 'illegal' && lot.index !== CENTRE_LOT) {
        if (
          building.state !== 'trading' ||
          !['commercial', 'industrial', 'tenement', 'charity'].includes(building.cls)
        ) {
          return finishOrder(w, order, 'You need an active legal building to host an illegal operation.');
        }
        if (building.hidesId != null) {
          return finishOrder(w, order, 'This building already hides an illegal operation.');
        }
        if (!spend(w, gang, t.cost, 'capital')) return finishOrder(w, order, 'You could not afford the fit-out.');
        const hiddenId = w.nextId++;
        const hidden: Building = {
          id: hiddenId,
          lotId: building.lotId,
          blockId: building.blockId,
          typeId: t.id,
          cls: 'illegal',
          state: 'trading',
          ownerGangId: gang.id,
          ownerPersonId: null,
          managerId: null,
          guardIds: [],
          protection: null,
          frontId: building.id,
          hidesId: null,
          cover: coverQuality(t.id, building.typeId),
          isHQ: false,
          fbiSuspicion: 0,
          discovered: false,
          stock: { liquor: 0, stolen: 0, counterfeit: 0 },
          knowledge: { [gang.id]: 4 },
          repairCost: 0,
          lastProfit: 0,
          acquisitionCost: t.cost,
        };
        w.buildings[hiddenId] = hidden;
        building.hidesId = hiddenId;
        if (!assignManager(w, team, hidden, actors, true)) {
          say('Nobody was free to stay and run it: send a hood with Run Business.');
          reportToGang(w, gang.id, 'waiting', `The new ${t.name} has nobody running it.`, here, lead.id);
        }
        say(`Opened a ${t.name} inside ${placeName(w, building)}.`);
        reportBusinessMove(w, gang.id, hidden, 'established');
        reportToGang(w, gang.id, 'waiting', `Opened a ${t.name} inside ${placeName(w, building)}.`, here, lead.id);
        break;
      }

      let front: Building | null = null;
      if (t.cls === 'illegal') {
        const fId = order.opts.frontBuildingId;
        front = fId != null ? w.buildings[fId] : null;
        if (!front || front.ownerGangId !== gang.id || front.blockId !== building.blockId)
          return finishOrder(w, order, 'That illegal business has no front on the block.');
        if (front.hidesId != null && front.hidesId !== building.id)
          return finishOrder(w, order, 'That front already hides another operation.');
      }
      if (!spend(w, gang, t.cost, 'capital')) return finishOrder(w, order, 'You could not afford the fit-out.');
      building.acquisitionCost = (building.acquisitionCost ?? buildingValue(w, building)) + t.cost;

      building.typeId = t.id;
      building.cls = t.cls;
      resetBusinessInvestigation(w, building);
      forgetWhatWasThere(building, gang.id);
      delete building.ceasedWeek; delete building.resumeTradingWeek;
      building.state = 'trading';
      delete building.fireWeek;
      delete building.repairCompleteWeek;
      building.stock = { liquor: 0, stolen: 0, counterfeit: 0 };
      if (front) {
        building.frontId = front.id;
        front.hidesId = building.id;
        building.cover = coverQuality(t.id, front.typeId);
      } else if (building.hidesId != null) {
        const hidden = w.buildings[building.hidesId];
        if (hidden) hidden.cover = coverQuality(hidden.typeId, t.id);
      }
      if (!assignManager(w, team, building, actors, true)) {
        say('Nobody was free to stay and run it: send a hood with Run Business.');
        reportToGang(w, gang.id, 'waiting', `The new ${t.name} has nobody running it.`, here, lead.id);
      }
      say(`Opened a ${t.name}.`);
      reportBusinessMove(w, gang.id, building, 'established');
      reportToGang(w, gang.id, 'waiting', `Opened a ${t.name}.`, here, lead.id);
      break;
    }

    case 'runBusiness': {
      if (!building || building.ownerGangId !== gang.id)
        return finishOrder(w, order, 'That is not one of your sites.');
      if (building.fbiClosedWeek != null) return finishOrder(w, order, 'The business was closed by the FBI.');
      if (!managerCandidates(team, actors).length)
        return finishOrder(w, order, `No hood was free to run ${placeName(w, building)}.`);
      if (building.managerId != null) {
        const old = w.people[building.managerId];
        if (old) {
          old.buildingId = null;
          old.pos = buildingDoor(w, building);
          sendHome(w, old);
          if (team.memberIds.length < 9) {
            team.memberIds.push(old.id);
            old.teamId = team.id;
          } else {
            gang.poolIds.push(old.id);
          }
        }
        building.managerId = null;
      }
      assignManager(w, team, building, actors);
      say(`New management installed at ${placeName(w, building)}.`);
      break;
    }

    case 'collectProtection': {
      if (!building || building.protection?.gangId !== gang.id) return;
      if (building.state !== 'trading') {
        miss(`${placeName(w, building)} is closed — nothing to collect.`);
        return;
      }
      const payer = building.ownerPersonId != null ? w.people[building.ownerPersonId] : null;
      const hostile = !!w.cityLayout?.original && !!payer && payer.status !== 'dead' && effectiveHostility(payer, gang.id) >= 180;
      if (hostile) shiftAttitude(payer!, gang.id, 16, 0);
      if (building.protection.refusing || hostile) {
        building.protection.refusedWeek = w.week;
        if (payer) ensureOwnerRelative(w, rng, payer);
        refused(`${w.people[building.ownerPersonId ?? -1]?.name ?? 'The owner'} refused to pay.`, building);
        if (!hostile && payer && w.cityLayout?.original) squealIfAbove200(w, gang, payer, building, here);
        reportToGang(
          w,
          gang.id,
          'failed',
          `${payer ? `${payer.name} at ` : ''}${placeName(w, building)} refused to pay protection.`,
          here,
          payer?.id ?? lead.id,
          undefined,
          building.id,
        );
        return;
      }
      if (building.protection.collectedWeek === w.week) {
        miss(`${placeName(w, building)} has already paid this week.`);
        return;
      }
      const take = building.protection.weekly;
      building.protection.collectedWeek = w.week;
      delete building.uncollectedWeeks;
      receiveOrderCash(w, gang, order, 'protection', take);
      building.protection.grievance = Math.max(0, building.protection.grievance - 0.4);
      say(`Collected $${take.toLocaleString('en-US')} from ${placeName(w, building)}.`);
      break;
    }

    case 'adjustProtection': {
      if (!building || building.protection?.gangId !== gang.id) return;
      const level = order.opts.protectionLevel ?? 1;
      const newWeekly = Math.round(building.protection.base * Math.max(0, Math.min(2, level)));
      const owner = building.ownerPersonId != null ? w.people[building.ownerPersonId] : null;
      const increase = newWeekly - building.protection.weekly;
      building.protection.weekly = newWeekly;
      if (owner) {
        opinionShift(owner, gang.id, -increase / 40, w.cityLayout?.original ? NO_ORIGINAL_CHANNEL : undefined);
        if (increase > 0) building.protection.grievance += increase / building.protection.base;
        else building.protection.grievance = Math.max(0, building.protection.grievance - 1);
      }
      say(`Protection at ${placeName(w, building)} set to $${newWeekly.toLocaleString('en-US')}.`);
      break;
    }

    case 'export': {
      const cargo = order.exportDelivery;
      if (cargo) {
        const terminal = w.buildings[cargo.terminalId];
        if (!isExportTerminal(terminal)) return finishOrder(w, order, 'The export terminal has closed.');
        const gross = Math.round((cargo.goods.liquor * 26 + cargo.goods.stolen * 34 + cargo.goods.counterfeit * 900) * cargo.rate);
        for (const v of cargoVehicles(w, order.id)) delete v.cargo;
        delete order.exportDelivery;
        const embargo =
          cargo.goods.liquor > 0 || cargo.goods.stolen > 0
            ? activeEmbargoControllerAgainst(w, gang.id)
            : null;
        if (embargo) {
          const controller = w.gangs[embargo.controllerGangId];
          const cut = Math.round(gross * UNION_EMBARGO_TARIFF);
          const net = Math.max(0, gross - cut);
          if (controller && !controller.eliminated && cut > 0) {
            receiveCash(w, controller, 'illegal', cut);
            if (controller.isPlayer) {
              reportToGang(
                w,
                controller.id,
                'waiting',
                `Your waterfront union embargo skimmed $${cut.toLocaleString('en-US')} off ${gang.name}'s ${placeName(w, terminal)} shipment!`,
                buildingDoor(w, terminal),
                null,
                undefined,
                terminal.id,
              );
            }
          }
          receiveOrderCash(w, gang, order, 'illegal', net);
          const embargoMsg = `Dockers' union embargoed your shipment — ${controller?.name ?? 'a rival union'} skimmed $${cut.toLocaleString('en-US')} off the pier!`;
          say(`Exported goods through ${placeName(w, terminal)} for $${net.toLocaleString('en-US')} after $${cut.toLocaleString('en-US')} union pier tariff.`);
          say(embargoMsg);
          reportToGang(w, gang.id, 'failed', embargoMsg, buildingDoor(w, terminal), lead.id, undefined, terminal.id);
        } else {
          receiveOrderCash(w, gang, order, 'illegal', gross);
          say(`Exported goods through ${placeName(w, terminal)} for $${gross.toLocaleString('en-US')}.`);
        }
        if (!order.targetPaid) { order.completedTargets++; order.targetPaid = true; }
        const warehouse = w.buildings[cargo.warehouseId];
        if (warehouse?.ownerGangId === gang.id && warehouse.typeId === 'warehouse' && warehouse.state !== 'destroyed' &&
          Object.entries(order.exportPending?.goods ?? {}).some(([k, n]) => n > 0 && warehouse.stock[k as keyof typeof warehouse.stock] > 0)) {
          order.state = 'travelling'; for (const a of actors) setDestination(w, a, buildingDoor(w, warehouse));
          say('Returning for the remaining export goods.');
        } else delete order.exportPending;
        break;
      }
      if (!building || building.ownerGangId !== gang.id || building.typeId !== 'warehouse' || building.state === 'destroyed')
        return finishOrder(w, order, 'You need a warehouse of your own to export from.');
      const terminal = nearestExportTerminal(w, buildingDoor(w, building));
      if (!terminal) return finishOrder(w, order, 'Neither the docks nor the railroad terminal is open.');
      const freight = orderVehicles(w, actors).filter(v => canCarryBulkCargo(v.kind));
      if (!freight.length) return finishOrder(w, order, 'No truck or panel van reached the warehouse. Export was cancelled.');
      const rate = 1;
      const liquor = building.stock.liquor;
      const stolen = building.stock.stolen;
      const counterfeit = building.stock.counterfeit;
      const gross = Math.round((liquor * 26 + stolen * 34 + counterfeit * 900) * rate);
      if (gross <= 0) {
        if (order.targetPaid) { say('Nothing was left to export.'); delete order.exportPending; break; }
        return finishOrder(w, order, 'The warehouse was empty.');
      }
      let room = freight.reduce((sum, v) => sum + VEHICLES[v.kind].cargo, 0);
      order.exportPending ??= { warehouseId: building.id, goods: { ...building.stock } };
      const goods = { liquor: 0, stolen: 0, counterfeit: 0 };
      for (const kind of ['counterfeit', 'stolen', 'liquor'] as const) {
        goods[kind] = Math.min(building.stock[kind], order.exportPending.goods[kind], room);
        building.stock[kind] -= goods[kind];
        order.exportPending.goods[kind] -= goods[kind];
        room -= goods[kind];
      }
      if (!Object.values(goods).some(n => n > 0)) return finishOrder(w, order, 'Nobody can carry the export goods.');
      const vehicleKeys = loadCargo(w, order, actors, building, goods, 'export');
      order.exportDelivery = { warehouseId: building.id, terminalId: terminal.id, goods, rate, vehicleKeys };
      order.state = 'travelling';
      for (const a of actors) setDestination(w, a, buildingDoor(w, terminal));
      say(`Loaded export goods; delivering to ${placeName(w, terminal)}.`);
      break;
    }

    case 'donate': {
      if (!building || !donationTarget(building)) return finishOrder(w, order, 'No charity there.');
      const blk = w.blocks[building.blockId];
      const amount = order.opts.amount ?? donationAmount(w, building);
      if (!Number.isFinite(amount) || amount <= 0) return finishOrder(w, order, 'No donation was offered.');
      if (!spend(w, gang, amount)) return finishOrder(w, order, 'You could not spare the money.');
      const impact = (amount / 1000) * (1 + blk.squalor / 60);
      shiftLocalOpinion(w, here, 90, gang.id, Math.min(18, impact * 4));
      gang.goodwill = Math.min(40, gang.goodwill + Math.min(4, impact));
      say(`Donated $${amount.toLocaleString('en-US')} to ${placeName(w, building)}.`);
      addNews(w, { section: 'charity', kind: 'donation', buildingId: building.id, amount,
        headline: 'CHARITY THANKS ITS BENEFACTORS',
        body: `${placeName(w, building)} thanked ${gang.name} for a donation of $${amount.toLocaleString('en-US')} to help local families.`,
        gangId: gang.id });
      break;
    }

    case 'explore': {
      if (!building) return;
      building.knowledge[gang.id] = Math.max(building.knowledge[gang.id] ?? 0, 3);
      let uncoveredOfficeId: ID | null = building.typeId === 'office' ? building.id : null;
      if (building.hidesId != null) {
        const hidden = w.buildings[building.hidesId];
        if (hidden && hidden.ownerGangId !== gang.id) {
          const found = roll(rng, actors, ['stealth', 'intelligence'], 0.35 + hidden.cover * 0.4);
          if (found) {
            hidden.knowledge[gang.id] = 3;
            if (hidden.typeId === 'office') uncoveredOfficeId = hidden.id;
            say(`Found a ${buildingName(w, hidden.id)} behind ${placeName(w, building)}.`);
            reportToGang(w, gang.id, 'waiting', `Your hoods uncovered a hidden ${buildingName(w, hidden.id)}.`, here, lead.id);
          }
        }
      }
      if (uncoveredOfficeId != null) {
        const safeHouse = w.buildings[uncoveredOfficeId];
        for (const p of peopleList(w)) {
          if (
            p.gangId === gang.id &&
            p.status === 'kidnapped' &&
            p.captivity?.stage === 'held' &&
            p.captivity.officeId === uncoveredOfficeId
          ) {
            p.captivity.rivalDiscovered = true;
            if (safeHouse?.ownerGangId != null) {
              p.captivity.knownCaptorGangId = safeHouse.ownerGangId;
            }
            reportToGang(
              w,
              gang.id,
              'waiting',
              `Your scouts traced ${p.name} to ${placeName(w, safeHouse)}! A rescue raid can bring them home.`,
              buildingDoor(w, safeHouse),
              p.id,
              undefined,
              safeHouse.id,
              'kidnap',
            );
          }
        }
      }
      if (building.ownerGangId != null && building.ownerGangId !== gang.id) {
        const mgr = building.managerId != null ? w.people[building.managerId] : null;
        if (mgr && !gang.knownPeople.includes(mgr.id)) gang.knownPeople.push(mgr.id);
      }
      const holder = building.ownerGangId != null ? w.gangs[building.ownerGangId] : null;
      const payee = building.protection ? w.gangs[building.protection.gangId] : null;
      const standing = holder
        ? `owned by ${holder.id === gang.id ? 'you' : holder.name}`
        : payee
          ? `paying $${building.protection!.weekly.toLocaleString('en-US')} a week to ${payee.id === gang.id ? 'you' : payee.name}`
          : 'paying nobody';
      say(`Looked over ${placeName(w, building)}: ${standing}.`);
      break;
    }

    case 'recruit': {
      if (!building) return;
      const kind = typeOf(building)?.recruit;
      if (!kind) return;
      const seeking = (p: Person, at: number) => p.gangId == null && p.status === 'active' && p.buildingId === at && p.role === kind;
      let candidates = peopleList(w).filter((p) => seeking(p, building.id));
      if (!candidates.length && building.typeId === 'tradeUnion' && kind === 'hood') {
        for (let i = 0; i < 2; i++) {
          const spawned = createPerson(w, rng, 'hood', { ...w.lots[building.lotId].center }, {
            quality: 1.15,
            buildingId: building.id,
          });
          spawned.payDemand = hoodPayDemand(spawned, 'hood');
          candidates.push(spawned);
        }
      }
      if (!candidates.length) {
        const atCenter = w.lots[building.lotId].center;
        const elsewhere = allBuildings(w)
          .filter(
            (b) =>
              b.id !== building.id &&
              b.state === 'trading' &&
              typeOf(b)?.recruit === kind &&
              peopleList(w).some((p) => seeking(p, b.id)),
          )
          .sort((a, b) => dist(w.lots[a.lotId].center, atCenter) - dist(w.lots[b.lotId].center, atCenter))[0];
        say(
          elsewhere
            ? `Nobody worth hiring at ${placeName(w, building)} — word is there are people looking for work at ${placeName(w, elsewhere)}.`
            : `Nobody worth hiring at ${placeName(w, building)}.`,
        );
        return;
      }
      const persuaded = roll(rng, actors, ['intelligence'], 0.25);
      if (!persuaded) {
        miss(`Nobody at ${placeName(w, building)} was interested.`);
        return;
      }
      const take = rng.int(1, Math.min(3, candidates.length));
      const veteranUnionPerks =
        kind === 'hood' &&
        (building.typeId === 'labourExchange' || building.typeId === 'docks' || building.typeId === 'tradeUnion') &&
        controlledUnionsOf(w, gang.id).length > 0;
      let added = 0;
      for (let i = 0; i < take; i++) {
        const c = candidates[i];
        if (!gang.recruitIds.includes(c.id)) {
          if (veteranUnionPerks) {
            c.skills.driving = Math.min(5, Math.round((c.skills.driving + UNION_RECRUIT_SKILL_BONUS) * 10) / 10);
            c.skills.intimidation = Math.min(5, Math.round((c.skills.intimidation + UNION_RECRUIT_SKILL_BONUS) * 10) / 10);
            c.skills.firearms = Math.min(5, Math.round((c.skills.firearms + UNION_RECRUIT_SKILL_BONUS) * 10) / 10);
          }
          gang.recruitIds.push(c.id);
          added++;
        }
      }
      say(added ? `${added} ${kind === 'hood' ? 'hood(s)' : kind + '(s)'} willing to work for you.` : 'Nobody new was willing to work for you.');
      break;
    }

    case 'bribe': {
      if (!victim) return finishOrder(w, order, 'The target could not be found.');
      const cost = order.opts.amount ?? Math.round(300 + victim.skills.intelligence * 260);
      if (!spend(w, gang, cost)) return finishOrder(w, order, 'You could not cover the bribe.');
      const courtTargets = Object.values(w.cases).filter(c => c.gangId === gang.id &&
        (c.status === 'awaiting' || c.status === 'onTrial') &&
        (c.witnessIds.includes(victim.id) || c.jurorIds.includes(victim.id)));
      const nowMin = campaignMinute(w);
      const policeWitnessFiles = w.crimes.filter(cr =>
        (cr.gangId === gang.id || (cr.police?.suspectId != null && w.people[cr.police.suspectId]?.gangId === gang.id)) &&
        cr.reported &&
        (cr.reportedAt == null || cr.reportedAt <= nowMin) &&
        cr.police != null &&
        cr.police.stage !== 'closed' &&
        cr.police.stage !== 'charged' &&
        activeCaseStatements(w, cr).some(s => s.witnessId === victim.id));
      const targetSite = building ?? (victim.buildingId != null ? w.buildings[victim.buildingId] : undefined);
      const door = targetSite ? buildingDoor(w, targetSite) : here;
      const officerAtDoor = peopleList(w).find(p => {
        if (p.status !== 'active' || (p.role !== 'police' && p.role !== 'fbi') ||
            p.bribedBy != null || onGangPayroll(p, gang.id)) return false;
        if (p.role === 'police' ? !policeOnDuty(w, p) : isWeekend(w)) return false;
        return (targetSite != null && p.buildingId === targetSite.id) || (p.buildingId == null && dist(p.pos, door) <= 7);
      });
      const accepted = roll(rng, actors, ['intelligence'], 0.2 + Math.max(0, -(victim.opinion[gang.id] ?? 0)) / 200);
      if (accepted) {
        victim.bribedBy = gang.id;
        opinionShift(victim, gang.id, Math.min(100, (victim.opinion[gang.id] ?? 0) + 35) - (victim.opinion[gang.id] ?? 0), NO_ORIGINAL_CHANNEL);
        for (const c of courtTargets) {
          if (c.witnessIds.includes(victim.id) && !c.bribedWitnessIds?.includes(victim.id))
            (c.bribedWitnessIds ??= []).push(victim.id);
          if (c.jurorIds.includes(victim.id) && !c.bribedJurorIds?.includes(victim.id))
            (c.bribedJurorIds ??= []).push(victim.id);
        }
        if (policeWitnessFiles.length > 0) {
          for (const cr of policeWitnessFiles) {
            for (const s of cr.police?.statements ?? []) {
              if (s.witnessId === victim.id) s.withdrawn = true;
            }
            refreshCaseIdentity(w, cr);
          }
          refreshPoliceWanted(w);
        }
        if (courtTargets.length > 0 || officerAtDoor != null) {
          recordCrime(w, rng, {
            gangId: gang.id,
            perpetratorId: lead.id,
            type: 'bribe',
            pos: here,
            buildingId: targetSite?.id ?? null,
            victimId: victim.id,
            suppressVictimReport: true,
          });
        }
        say(`${victim.name} took the money.`);
      } else {
        opinionShift(victim, gang.id, -10, NO_ORIGINAL_CHANNEL);
        miss(`${victim.name} refused the money.`);
        if (courtTargets.length > 0 || policeWitnessFiles.length > 0 || officerAtDoor != null) {
          recordCrime(w, rng, {
            gangId: gang.id,
            perpetratorId: lead.id,
            type: 'bribe',
            pos: here,
            buildingId: targetSite?.id ?? null,
            victimId: victim.id,
          });
        }
      }
      break;
    }

    case 'intimidate': {
      const target = victim ?? (building?.ownerPersonId != null ? w.people[building.ownerPersonId] : null);
      if (building && isBuildingOnStrike(w, building) && (building.ownerGangId === gang.id || !target)) {
        const broke = rng.chance(orderChance(actors, 'intimidate', loadout, 0.2));
        if (broke) {
          breakWildcatStrikeByForce(w, building);
          say(`Broke the wildcat picket line outside ${placeName(w, building)}.`);
          reportToGang(w, gang.id, 'waiting', `Your crew broke up the wildcat picket line outside ${placeName(w, building)}.`, here, lead.id, undefined, building.id);
        } else {
          miss(`The picket line outside ${placeName(w, building)} held its ground.`);
        }
        break;
      }
      if (!target) return;
      const success = rng.chance(orderChance(actors, 'intimidate', loadout, 0.25 + Math.max(0, -(target.opinion[gang.id] ?? 0)) / 220));
      const door = building ? buildingDoor(w, building) : here;
      const officerAtDoor = peopleList(w).find(p => {
        if (p.status !== 'active' || (p.role !== 'police' && p.role !== 'fbi') ||
            p.bribedBy != null || onGangPayroll(p, gang.id)) return false;
        if (p.role === 'police' ? !policeOnDuty(w, p) : isWeekend(w)) return false;
        return (building != null && p.buildingId === building.id) || (p.buildingId == null && dist(p.pos, door) <= 7);
      });
      let shouldRecordCrime = officerAtDoor != null;
      if (!success && !shouldRecordCrime && target.status === 'active') {
        const influenceBlock = building ? (w.blocks[building.blockId]?.layout?.mergedInto ?? building.blockId) : null;
        const influence = influenceBlock != null && claimedTerritoryBlocks(w, gang.id).has(influenceBlock);
        const squeal = ownerSquealLevel(target, gang.id, influence);
        const squealChance = Math.max(0.12, Math.min(0.30, 0.12 + Math.max(0, squeal - 80) / 700));
        shouldRecordCrime = rng.chance(squealChance);
      }
      if (shouldRecordCrime) {
        recordCrime(w, rng, {
          gangId: gang.id,
          perpetratorId: lead.id,
          type: 'intimidate',
          pos: here,
          buildingId: building?.id ?? null,
          victimId: target.id,
        });
      }
      if (success) {
        if (building?.protection?.gangId === gang.id) {
          building.protection.refusing = false;
          building.protection.grievance = 0;
        }
        const premises = target.buildingId != null ? w.buildings[target.buildingId] : building;
        const premisesGang = premises ? premises.ownerGangId ?? premises.protection?.gangId ?? null : null;
        const cowed = premisesGang == null || premisesGang === gang.id;
        opinionShift(target, gang.id, -6, target.role === 'owner' ? (cowed ? { hostility: -32, fear: 32 } : { hostility: 0, fear: 0 })
          : ['citizen', 'clergy', 'reporter'].includes(target.role) ? { hostility: 0, fear: 10 } : { hostility: 0, fear: 0 });
        for (const c of w.cases ? Object.values(w.cases) : []) {
          const i = c.witnessIds.indexOf(target.id);
          if (i >= 0 && c.gangId === gang.id) c.witnessIds.splice(i, 1);
        }
        say(`${target.name} has seen sense.`);
        if (building && breakWildcatStrikeByForce(w, building)) {
          say(`Broke the wildcat picket line outside ${placeName(w, building)}.`);
        }
        if (building && !building.protection && isValidAreaTarget(w, gang.id, 'intimidate', building)) signUp(building);
      } else {
        opinionShift(target, gang.id, -16, { hostility: 0, fear: 0 });
        if (building) refused(`${target.name} would not be moved.`, building);
        else miss(`${target.name} would not be moved.`);
      }
      break;
    }

    case 'pressureWitness': {
      if (!victim) return finishOrder(w, order, 'The witness could not be found.');
      const nowMin = campaignMinute(w);
      const cases = Object.values(w.cases).filter(c => c.gangId === gang.id &&
        ['awaiting', 'onTrial'].includes(c.status) && c.witnessIds.includes(victim.id) &&
        !c.bribedWitnessIds?.includes(victim.id) && !c.silencedWitnessIds?.includes(victim.id));
      const openCrimeFiles = w.crimes.filter(cr =>
        (cr.gangId === gang.id || (cr.police?.suspectId != null && w.people[cr.police.suspectId]?.gangId === gang.id)) &&
        cr.reported &&
        (cr.reportedAt == null || cr.reportedAt <= nowMin) &&
        cr.police != null &&
        cr.police.stage !== 'closed' &&
        cr.police.stage !== 'charged' &&
        activeCaseStatements(w, cr).some(s => s.witnessId === victim.id));
      if (!cases.length && !openCrimeFiles.length) {
        return finishOrder(w, order, `${victim.name} is no longer due to testify.`);
      }
      const targetSite = building ?? (victim.buildingId != null ? w.buildings[victim.buildingId] : undefined);
      const crime = recordCrime(w, rng, {
        gangId: gang.id,
        perpetratorId: lead.id,
        type: 'pressureWitness',
        pos: victim.pos,
        buildingId: targetSite?.id ?? null,
        victimId: victim.id,
        suppressVictimReport: true,
      });
      const fileWitnessTamperingComplaint = () => {
        crime.reported = true;
        crime.reportedAt ??= nowMin;
        if (!crime.witnesses.includes(victim.id)) crime.witnesses.push(victim.id);
        const file = ensurePoliceFile(w, crime, victim.pos);
        if (!file.statements.some(s => s.witnessId === victim.id)) {
          file.statements.push({
            witnessId: victim.id,
            observation: 'face',
            suspectId: lead.id,
            confidence: 84,
            reliability: Math.round(65 + victim.skills.intelligence * 5),
            observedAt: nowMin,
            reportedAt: nowMin,
            description: 'Witness reported being threatened not to testify.',
          });
        }
        refreshCaseIdentity(w, crime);
        refreshPoliceWanted(w);
      };
      if (roll(rng, actors, ['intimidation', 'stealth'], .3 + Math.max(0, -(victim.opinion[gang.id] ?? 0)) / 240)) {
        const linkedCrimeIds = new Set<number>(openCrimeFiles.map(cr => cr.id));
        for (const c of cases) {
          if (!c.silencedWitnessIds?.includes(victim.id)) (c.silencedWitnessIds ??= []).push(victim.id);
          if (c.sourceCrimeId != null) linkedCrimeIds.add(c.sourceCrimeId);
          for (const cid of c.companionCrimeIds ?? []) linkedCrimeIds.add(cid);
        }
        for (const cid of linkedCrimeIds) {
          const cr = w.crimes.find(item => item.id === cid);
          if (!cr?.police) continue;
          for (const s of cr.police.statements) {
            if (s.witnessId === victim.id) s.withdrawn = true;
          }
          const linkedCourt = cases.find(c => c.sourceCrimeId === cr.id);
          refreshCaseIdentity(w, cr, linkedCourt);
          if (linkedCourt) {
            linkedCourt.strength = caseEvidenceStrength(w, cr, linkedCourt);
          }
        }
        refreshPoliceWanted(w);
        opinionShift(victim, gang.id, -12, { hostility: 4, fear: 22 });
        say(`${victim.name} agreed not to testify.`);
        if (rng.chance(.12)) {
          fileWitnessTamperingComplaint();
          gang.evidence = Math.min(100, gang.evidence + 2);
          say(`${victim.name} still reported the threat to police.`);
        }
      } else {
        fileWitnessTamperingComplaint();
        gang.evidence = Math.min(100, gang.evidence + 5);
        for (const c of cases) c.strength = Math.min(100, c.strength + 6);
        miss(`${victim.name} refused and reported the threat to police.`);
      }
      break;
    }

    case 'extort': {
      if (!building) return;
      if (building.protection) {
        miss(`${placeName(w, building)} already pays somebody.`);
        return;
      }
      if (!isValidAreaTarget(w, gang.id, 'extort', building)) {
        miss(`${placeName(w, building)} is no longer available to extort.`);
        return;
      }
      const owner = building.ownerPersonId != null ? w.people[building.ownerPersonId] : null;
      const success = rng.chance(extortSuccessChance(w, gang.id, actors, loadout, building, owner, here));
      if (!success && owner && !w.cityLayout?.original) opinionShift(owner, gang.id, -18, { hostility: 0, fear: 0 });
      const influenceBlock = w.blocks[building.blockId]?.layout?.mergedInto ?? building.blockId;
      const influence = claimedTerritoryBlocks(w, gang.id).has(influenceBlock);
      const squeal = owner ? ownerSquealLevel(owner, gang.id, influence) : 140;
      const distance = distanceToTerritory(w, gang.id, here);
      const door = buildingDoor(w, building);
      const officerAtDoor = !success ? peopleList(w).find(p => {
        if (p.status !== 'active' || (p.role !== 'police' && p.role !== 'fbi') ||
            p.bribedBy != null || onGangPayroll(p, gang.id)) return false;
        if (p.role === 'police' ? !policeOnDuty(w, p) : isWeekend(w)) return false;
        return p.buildingId === building.id || p.buildingId == null && dist(p.pos, door) <= 7;
      }) : undefined;
      const baseSquealChance = squeal > 200 ? 0.42
        : influence || distance <= 90 ? 0.08
          : Math.max(0.08, Math.min(0.28, (squeal - 80) / 500));
      const crewDeterrent = squeal > 200 || influence || distance <= 90 ? 0
        : actors.length >= 2 || actors.some(actor => loadout.has(actor.id)) ? 0.05 : 0;
      const ownerSquealed = !success && owner?.status === 'active' &&
        rng.chance(Math.max(0.03, baseSquealChance - crewDeterrent));
      const extortCrime = !success && (ownerSquealed || officerAtDoor) ? recordCrime(w, rng, {
        gangId: gang.id,
        perpetratorId: lead.id,
        type: 'extort',
        pos: here,
        buildingId: building.id,
        victimId: owner?.id ?? null,
      }) : null;
      if (success) {
        if (owner) opinionShift(owner, gang.id, -8, { hostility: -16, fear: 16 });
        signUp(building);
      } else {
        if (ownerSquealed && owner && extortCrime) {
          recordSqueal(w, gang.id, owner);
          gang.evidence = Math.min(100, gang.evidence + 3);
          reportToGang(w, gang.id, 'police', `${owner.name} squealed to the police about your hoods.`, here, owner.id, undefined, building.id);
          const nowMin = campaignMinute(w);
          extortCrime.reported = true;
          extortCrime.reportedAt ??= nowMin;
          if (!extortCrime.witnesses.includes(owner.id)) extortCrime.witnesses.push(owner.id);
          const file = ensurePoliceFile(w, extortCrime, here);
          const existing = file.statements.find(s => s.witnessId === owner.id);
          if (existing) {
            existing.observation = 'face';
            existing.suspectId = lead.id;
            existing.confidence = Math.max(existing.confidence, 82);
            existing.reliability = Math.max(existing.reliability, 78);
            existing.reportedAt ??= nowMin;
          } else {
            file.statements.push({
              witnessId: owner.id,
              observation: 'face',
              suspectId: lead.id,
              confidence: 82,
              reliability: 78,
              observedAt: nowMin,
              reportedAt: nowMin,
              description: 'Premises owner identified the extortionist who demanded protection money.',
            });
          }
          addCaseEvidence(w, extortCrime, {
            kind: 'informant',
            strength: 18,
            personId: lead.id,
            witnessId: owner.id,
            buildingId: building.id,
            collectedAt: nowMin,
            note: `Sworn extortion complaint by owner ${owner.id} at ${building.id}`,
          });
        } else if (officerAtDoor && extortCrime) {
          reportToGang(
            w,
            gang.id,
            'police',
            `An officer witnessed the refused extortion at ${placeName(w, building)}.`,
            here,
            officerAtDoor.id,
            undefined,
            building.id,
          );
        }
        if (!building.extortRefusedBy?.includes(gang.id)) (building.extortRefusedBy ??= []).push(gang.id);
        if (owner) ensureOwnerRelative(w, rng, owner);
        refused(`${placeName(w, building)} refused your protection.`, building);
        reportToGang(
          w,
          gang.id,
          'failed',
          `${owner ? `${owner.name} at ` : ''}${placeName(w, building)} refused your protection demand.`,
          here,
          owner?.id ?? lead.id,
          undefined,
          building.id,
        );
      }
      break;
    }

    case 'raid': {
      if (order.raidDelivery) {
        const warehouse = w.buildings[order.raidDelivery.warehouseId];
        for (const v of cargoVehicles(w, order.id)) if (warehouse) unloadCargo(w, v, warehouse);
        if (cargoVehicles(w, order.id).length) { order.state = 'travelling'; return; }
        delete order.raidDelivery; say('The raided goods reached the warehouse.'); break;
      }
      if (!building) return;
      if (building.state === 'destroyed') return finishOrder(w, order, 'The site is gone.');
      const knownCaptive = peopleList(w).find(p => p.gangId === gang.id && p.status === 'kidnapped' &&
        p.captivity?.stage === 'held' && p.captivity.officeId === building.id && (building.knowledge[gang.id] ?? 0) >= 3);
      if (building.state !== 'trading' && !knownCaptive) return finishOrder(w, order, `${placeName(w, building)} is shut; there was nothing worth taking.`);
      const defGangId = building.ownerGangId ?? building.protection?.gangId ?? null;
      const t = typeOf(building);
      const blk = w.blocks[building.blockId];
      const guards = standingGuards(w, building);
      const odds = orderChance(actors, 'raid', loadout, 0.28 + guards * 0.12);
      const success = rng.chance(odds);
      recordCrime(w, rng, {
        gangId: gang.id,
        perpetratorId: lead.id,
        type: 'raid',
        pos: here,
        buildingId: building.id,
      });
      if (defGangId != null && defGangId !== gang.id) {
        const defGang = w.gangs[defGangId];
        const attributed = !!defGang && evaluateHonestAttribution(w, defGang, gang.id, here, lead.id).attributed;
        if (attributed) {
          breakTruceIfActive(w, gang.id, defGangId);
        }
        if (success) {
          recordPremisesAttacked(w, defGangId, attributed ? gang.id : null, 18);
        }
        notifyAiIncident(w, {
          victimGangId: defGangId,
          kind: 'buildingAttack',
          pos: here,
          buildingId: building.id,
          attackerGangId: gang.id,
          attackerPersonId: lead.id,
        }, rng);
      }
      if (success) {
        if (defGangId != null && defGangId !== gang.id) {
          reportToGang(w, defGangId, 'combat', `${placeName(w, building)} was raided by ${gang.name}!`, here, lead.id, undefined, building.id, 'buildingAttack', building.blockId);
        }
        const captive = knownCaptive;
        if (captive) {
          const rescueMsg = `Rescued ${captive.name} from ${placeName(w, building)}.`;
          freeCaptive(w, captive, `${captive.name} was rescued from ${placeName(w, building)}.`);
          say(rescueMsg);
          reportToGang(w, gang.id, 'waiting', rescueMsg, here, captive.id, undefined, building.id);
          order.completedTargets++; order.targetPaid = true;
          break;
        }
        const haul = Math.round(((t?.profit ?? 200) * 1.6 + blk.landValue * 12) * rng.range(0.6, 1.5));
        receiveOrderCash(w, gang, order, 'other', haul);
        const haulMsg = `Raided ${placeName(w, building)} for $${haul.toLocaleString('en-US')}.`;
        say(haulMsg);
        order.completedTargets++;
        order.targetPaid = true;

        let loadedGoodsMsg: string | null = null;
        const freeCarriers = orderVehicles(w, actors).filter(v => canCarryBulkCargo(v.kind) && !v.cargo);
        if (freeCarriers.length > 0 && t?.stores?.length) {
          const kind = rng.pick(t.stores);
          const desired = rng.int(10, 40);
          const tracked = building.typeId === 'warehouse' || building.cls === 'illegal' || building.stock[kind] > 0;
          const carrierCapacity = freeCarriers.reduce((sum, v) => sum + VEHICLES[v.kind].cargo, 0);
          const amount = Math.min(desired, tracked ? building.stock[kind] : desired, carrierCapacity);
          const goods = { ...emptyGoods(), [kind]: amount };
          const store = cargoWarehouse(w, gang.id, lead.pos, goods);
          if (store && amount > 0) {
            loadCargo(w, order, actors, building, goods, 'raid');
            if (tracked) building.stock[kind] -= amount;
            order.raidDelivery = { warehouseId: store.id }; order.state = 'travelling';
            reboardOrRouteActors(w, actors, buildingDoor(w, store));
            loadedGoodsMsg = `Loaded ${amount} cases of ${kind}; delivering to ${placeName(w, store)}.`;
            say(loadedGoodsMsg);
          }
        }
        reportToGang(
          w,
          gang.id,
          'waiting',
          loadedGoodsMsg ? `${haulMsg} ${loadedGoodsMsg}` : haulMsg,
          here,
          lead.id,
          undefined,
          building.id,
        );
        if (rng.chance(0.4) && !building.guardIds.includes(-1)) {
          building.guardIds.push(-1);
        }
      } else {
        const stars = orderCrewSkill(actors, 'raid', loadout), armed = actors.some(p => loadout.has(p.id));
        const why = guards > 0
          ? `The place was guarded (${guards} on the door${building.guardIds.includes(-1) ? ', the police among them' : ''})`
          : stars < 3 ? armed ? `The crew is short on firearms skill (${stars.toFixed(1)} stars between them)`
            : `The crew went in without guns and is short on fists (${stars.toFixed(1)} stars between them)`
          : 'The luck ran against them';
        return finishOrder(w, order, `The raid on ${placeName(w, building)} was botched. ${why}; their chances were about ${Math.round(odds * 100)}%.`);
      }
      break;
    }

    case 'kidnap': {
      if (order.kidnapDelivery) {
        const captive = w.people[order.kidnapDelivery.victimId];
        let office = w.buildings[order.kidnapDelivery.officeId];
        if (!office || office.ownerGangId !== gang.id || office.state === 'destroyed' || office.typeId !== 'office') {
          const alt = nearestOffice(w, gang.id, lead.pos);
          if (alt && captive?.capturedBy === gang.id && captive.captivity?.stage === 'transport') {
            order.kidnapDelivery.officeId = alt.id;
            captive.captivity.officeId = alt.id;
            order.state = 'travelling';
            for (const a of actors) setDestination(w, a, buildingDoor(w, alt));
            return;
          }
          return finishOrder(w, order, 'The captive was lost on the journey.');
        }
        if (!captive || captive.capturedBy !== gang.id || captive.captivity?.stage !== 'transport')
          return finishOrder(w, order, 'The captive was lost on the journey.');
        captive.captivity.stage = 'held'; captive.pos = { ...w.lots[office.lotId].center };
        captive.buildingId = office.id; captive.inVehicle = false;
        if (!gang.prisonerIds.includes(captive.id)) gang.prisonerIds.push(captive.id);
        delete order.kidnapDelivery;
        // Honest witnessed delivery check: did an active street member of the victim's gang see them brought into `office`?
        if (captive.gangId != null && captive.gangId !== gang.id && w.gangs[captive.gangId]) {
          const victimGang = w.gangs[captive.gangId];
          const deliverySeen = evaluateHonestAttribution(
            w,
            victimGang,
            gang.id,
            buildingDoor(w, office),
            lead.id,
            captive.id,
          );
          if (deliverySeen.attributed && (office.knowledge[victimGang.id] ?? 0) >= 2) {
            captive.captivity.rivalDiscovered = true;
            captive.captivity.knownCaptorGangId = gang.id;
            office.knowledge[victimGang.id] = Math.max(office.knowledge[victimGang.id] ?? 0, 3);
          }
          if (!gang.isPlayer) {
            issueAiRansomDemand(w, rng, gang.id, captive.id);
          }
        }
        say(`${captive.name} reached the safe house.`);
        reportToGang(w, gang.id, 'waiting', `${captive.name} is being held at your office.`, captive.pos, captive.id, undefined, office.id, 'kidnap');
        break;
      }
      if (!victim) return finishOrder(w, order, 'The target could not be found.');
      if (!kidnappableBy(victim, gang.id))
        return finishOrder(w, order, 'The target is no longer available.');
      const success = rng.chance(orderChance(actors, 'kidnap', loadout, 0.35));
      const office = nearestOffice(w, gang.id, victim.pos);
      if (!office) return finishOrder(w, order, 'A safe house is needed before this kidnapping.');
      stepOut(w, lead, victim.pos);
      const crime = recordCrime(w, rng, {
        gangId: gang.id,
        perpetratorId: lead.id,
        type: 'kidnap',
        pos: victim.pos,
        victimId: victim.id,
        severity: victim.familyOfId != null ? 9 : undefined,
      });
      if (success) {
        const abductionPos = { ...victim.pos };
        const witnessedByVictimGang = recordAttributedKidnapping(w, victim, gang.id, lead.id);
        if (witnessedByVictimGang && victim.gangId != null && victim.gangId !== gang.id) {
          notifyAiIncident(w, {
            victimGangId: victim.gangId,
            kind: 'gunfire',
            pos: abductionPos,
            attackerGangId: gang.id,
            attackerPersonId: lead.id,
            excludeVictimId: victim.id,
          }, rng);
        }
        if (victim.role === 'owner') shiftAttitude(victim, gang.id, -32, 32);
        victim.status = 'kidnapped';
        victim.capturedBy = gang.id;
        victim.interrogationValue = victim.gangId == null ? 0 : 100;
        victim.orderId = null;
        victim.streetOrder = null;
        if (victim.vehicleKey) dismount(w, victim);
        victim.inVehicle = false;
        clearDestination(victim);
        victim.captivity = {
          stage: 'transport',
          officeId: office.id,
          crimeId: crime.id,
          startedAt: campaignMinute(w),
          reported: crime.reported,
          discovered: false,
          searchProgress: 0,
          nextEscapeAt: campaignMinute(w) + 360,
          ...(witnessedByVictimGang ? { knownCaptorGangId: gang.id } : {}),
        };
        if (victim.familyOfId != null && w.people[victim.familyOfId])
          shiftAttitude(w.people[victim.familyOfId], gang.id, 80, 30);
        rememberPersonalEvent(w, victim, { kind: 'kidnapped', gangId: gang.id, intensity: 85 });
        if (victim.gangId == null) victim.householdCash ??= ransomQuote(w, victim);
        order.kidnapDelivery = { officeId: office.id, victimId: victim.id }; order.state = 'travelling';
        for (const a of actors) setDestination(w, a, buildingDoor(w, office));
        const pocket = victim.gangId == null ? rng.int(20, 100) : rng.int(120, 900);
        receiveOrderCash(w, gang, order, 'other', pocket);
        say(`Took ${victim.name} — and $${pocket} from his pockets.`);
        reportToGang(w, gang.id, 'waiting', `${victim.name} is being transported to your office.`, abductionPos, victim.id, undefined, office.id, 'kidnap');
        if (victim.gangId != null && victim.gangId !== gang.id) {
          const culpritLabel = witnessedByVictimGang ? gang.name : 'unknown abductors';
          reportToGang(w, victim.gangId, 'combat', `${victim.name} was kidnapped on the street by ${culpritLabel}!`, abductionPos, victim.id, undefined, null, 'kidnap');
        }
        handleJurorViolenceBlowback(w, gang.id, victim.id, 'kidnap', rng);
      } else {
        miss(`${victim.name} got away.`);
        if (rng.chance(0.35) && actors.length) {
          const unlucky = rng.pick(actors);
          unlucky.hp -= 55;
          if (unlucky.hp <= 0) killPerson(w, unlucky, 'killed during a botched kidnapping', gang.id);
        }
      }
      break;
    }

    case 'smashUp': {
      if (!building) return;
      if (building.state === 'destroyed') return finishOrder(w, order, 'The site is gone.');
      const defGangId = building.ownerGangId ?? building.protection?.gangId ?? null;
      const success = rng.chance(orderChance(actors, 'smashUp', loadout, 0.2 + standingGuards(w, building) * 0.15));
      recordCrime(w, rng, {
        gangId: gang.id,
        perpetratorId: lead.id,
        type: 'smashUp',
        pos: here,
        buildingId: building.id,
        isPublic: order.opts.isPublic,
      });
      if (defGangId != null && defGangId !== gang.id) {
        const defGang = w.gangs[defGangId];
        const attributed = !!defGang && evaluateHonestAttribution(w, defGang, gang.id, here, lead.id).attributed;
        if (attributed) {
          breakTruceIfActive(w, gang.id, defGangId);
        }
        if (success) {
          recordPremisesAttacked(w, defGangId, attributed ? gang.id : null, 18);
        }
        notifyAiIncident(w, {
          victimGangId: defGangId,
          kind: 'buildingAttack',
          pos: here,
          buildingId: building.id,
          attackerGangId: gang.id,
          attackerPersonId: lead.id,
        }, rng);
      }
      if (success) {
        damageBuilding(w, building, 0.4);
        if (w.cityLayout?.original) blastFear(w, gang.id, building, BLAST_DAMAGE.smashUp);
        say(`Wrecked ${placeName(w, building)}.`);
        if (breakWildcatStrikeByForce(w, building)) {
          say(`Scattered the wildcat picket line outside ${placeName(w, building)}.`);
        }
        shiftLocalOpinion(w, here, order.opts.isPublic ? 60 : 30, gang.id, -3);
        if (defGangId != null && defGangId !== gang.id) {
          reportToGang(w, defGangId, 'combat', `${placeName(w, building)} was smashed up by ${gang.name}!`, here, lead.id, undefined, building.id, 'buildingAttack', building.blockId);
        }
      } else {
        miss(`Could not get into ${placeName(w, building)}.`);
      }
      break;
    }

    case 'driveBy': {
      const hasTommy =
        (team.weapons.tommy ?? 0) > 0 || actors.some((a) => loadout.get(a.id) === 'tommy');

      // Mode B — Street Drive-By Assassination (`targetPersonId != null`):
      if (order.targetPersonId != null) {
        if (!victim) return finishOrder(w, order, 'The target could not be found.');
        if (victim.status === 'dead') {
          say(`${victim.name} is already dead.`);
          return;
        }
        if (victim.buildingId != null || !onTheStreet(victim)) {
          order.state = 'travelling';
          order.driveByLurkUntil ??= campaignMinute(w) + 60;
          return;
        }
        // Hold fire in front of a police station or beside a patrolling officer; cruise on until the street clears
        // (never for more than 45 minutes of the lurk window).
        const lurkElapsed = order.holdFireSince != null ? campaignMinute(w) - order.holdFireSince : 0;
        if (lurkElapsed < 45) {
          const lawNear = Object.values(w.buildings).some((b) => isFortifiedLawBuilding(b) && b.state !== 'destroyed' && dist(victim.pos, buildingDoor(w, b)) < 35);
          if (lawNear || policeWithin(w, victim.pos, 28, order.assignedIds)) {
            order.holdFireSince ??= campaignMinute(w);
            order.state = 'travelling';
            order.hitStatus = `Cruising \u2014 holding fire on ${victim.name} until the street is clear of police`;
            return;
          }
        }
        delete order.hitStatus; delete order.holdFireSince;
        const victimGangId = victim.gangId;
        const difficulty = Math.max(
          0.04,
          (hasTommy ? 0.08 : 0.22) + (victim.inVehicle ? 0.12 : 0),
        );
        const hitPrimary = rng.chance(orderChance(actors, 'driveBy', loadout, difficulty));
        const nowMin = campaignMinute(w);

        presentAttack(w, lead, victim, hasTommy ? 'tommy' : 'pistol', hitPrimary);
        recordCrime(w, rng, {
          gangId: gang.id,
          perpetratorId: lead.id,
          type: 'driveBy',
          pos: victim.pos,
          victimId: victim.id,
          severity: 9,
          isPublic: true,
        });

        if (victimGangId != null && victimGangId !== gang.id) {
          const defGang = w.gangs[victimGangId];
          const attributed =
            !!defGang && evaluateHonestAttribution(w, defGang, gang.id, victim.pos, lead.id).attributed;
          if (attributed) {
            breakTruceIfActive(w, gang.id, victimGangId);
          }
          checkPostRansomBetrayal(w, gang.id, victimGangId);
          provoke(w, victimGangId, gang.id, INCIDENT_HOSTILITY.attacked);
          notifyAiIncident(
            w,
            {
              victimGangId,
              kind: 'gunfire',
              pos: victim.pos,
              attackerGangId: gang.id,
              attackerPersonId: lead.id,
            },
            rng,
          );
        }

        // Collateral suppression & wounds on adjacent street crewmates in target's group:
        const companions =
          victimGangId != null
            ? peopleList(w)
                .filter(
                  (p) =>
                    p.id !== victim.id &&
                    p.gangId === victimGangId &&
                    p.status === 'active' &&
                    p.buildingId == null &&
                    dist(p.pos, victim.pos) <= (hasTommy ? 14 : 8),
                )
                .slice(0, hasTommy ? 3 : 1)
            : [];
        let collateralHits = 0;
        for (const mate of companions) {
          mate.underFireUntil = nowMin + 30;
          if (rng.chance(hasTommy ? 0.68 : 0.3)) {
            const rawMateDmg = hasTommy ? rng.int(28, 62) : rng.int(15, 32);
            const mateHit = resolveArmoredLimoHit(w, rng, mate, rawMateDmg, false);
            if (mateHit.ricochet) continue;
            collateralHits++;
            if (mateHit.lethal) {
              mate.hp = 0;
              killPerson(w, mate, 'cut down in a street drive-by volley', gang.id, lead.id);
            } else {
              mate.hp -= mateHit.damage;
              if (!mate.inVehicle && rng.chance(hasTommy ? 0.6 : 0.3)) {
                knockDown(w, mate);
              }
            }
          }
        }

        victim.underFireUntil = nowMin + 30;
        shiftLocalOpinion(w, victim.pos, 65, gang.id, -5);
        if (hitPrimary) {
          const volleyDmg =
            (hasTommy ? rng.int(75, 115) : rng.int(45, 78)) +
            Math.max(0, actors.length - 1) * (hasTommy ? 18 : 10);
          const primaryHit = resolveArmoredLimoHit(w, rng, victim, volleyDmg, false);
          if (primaryHit.ricochet) {
            miss(`Bullets ricocheted harmlessly off ${victim.name}'s armored limousine!`);
            if (victimGangId != null && victimGangId !== gang.id) {
              reportToGang(
                w,
                victimGangId,
                'combat',
                `A drive-by volley ricocheted off ${victim.name}'s armored limousine!`,
                victim.pos,
                victim.id,
                'gunshot',
                null,
                'gunfight',
              );
            }
          } else {
            victim.hp = primaryHit.lethal ? 0 : Math.max(1, victim.hp - primaryHit.damage);
            if (victim.hp <= 0) {
              if (w.cityLayout?.original) blastAtVictim(w, gang.id, victim, BLAST_DAMAGE.kill);
              killPerson(
                w,
                victim,
                `cut down in a ${hasTommy ? 'Tommy-gun ' : ''}street drive-by`,
                gang.id,
                lead.id,
              );
              if (victimGangId != null && victimGangId !== gang.id) {
                provoke(w, victimGangId, gang.id, INCIDENT_HOSTILITY.kill - INCIDENT_HOSTILITY.attacked);
              }
              say(
                `Gunned down ${victim.name} from the moving car${
                  collateralHits > 0 ? ` and hit ${collateralHits} nearby crewmate${collateralHits === 1 ? '' : 's'}` : ''
                }.`,
              );
              reportToGang(
                w,
                gang.id,
                'combat',
                `${victim.name} was cut down in your ${hasTommy ? 'Tommy-gun ' : ''}drive-by!`,
                victim.pos,
                victim.id,
                'gunshot',
                null,
                'gunfight',
              );
              if (victimGangId != null && victimGangId !== gang.id) {
                reportToGang(
                  w,
                  victimGangId,
                  'combat',
                  `${victim.name} was gunned down in a ${hasTommy ? 'Tommy-gun ' : ''}street drive-by!`,
                  victim.pos,
                  victim.id,
                  'gunshot',
                  null,
                  'gunfight',
                );
              }
              if (victim.role === 'boss' || victim.role === 'lieutenant' || hasTommy) {
                addNews(w, {
                  section: 'crime',
                  headline: 'SPEEDING SEDAN MOWS DOWN STREET TARGET',
                  body: `Gunmen roaring past in a motor car cut down ${victim.name} in a hail of ${hasTommy ? 'submachine-gun ' : ''}fire before vanishing down the avenue.`,
                  gangId: null,
                });
              }
            } else {
              if (!victim.inVehicle) knockDown(w, victim);
              if (victimGangId != null && w.gangs[victimGangId]?.bossId === victim.id) {
                recordBossTrauma(w, victimGangId, 10 * 1440);
              }
              say(
                `Wounded ${victim.name} from the moving car${
                  collateralHits > 0 ? ` and hit ${collateralHits} nearby crewmate${collateralHits === 1 ? '' : 's'}` : ''
                }${primaryHit.protectedByLimo ? ', though the armored limousine stopped a fatal hit.' : ', leaving him bleeding on the pavement.'}`,
              );
              if (victimGangId != null && victimGangId !== gang.id) {
                reportToGang(
                  w,
                  victimGangId,
                  'combat',
                  `${victim.name} was wounded in a ${hasTommy ? 'Tommy-gun ' : ''}street drive-by!`,
                  victim.pos,
                  victim.id,
                  'gunshot',
                  null,
                  'gunfight',
                );
              }
            }
          }
        } else {
          if (!isProtectedByArmoredLimo(w, victim)) {
            victim.hp = Math.max(12, victim.hp - (hasTommy ? 28 : 16));
          }
          if (victimGangId != null && w.gangs[victimGangId]?.bossId === victim.id) {
            recordBossTrauma(w, victimGangId, 10 * 1440);
          }
          miss(
            `${victim.name} dove behind cover as ${hasTommy ? 'Tommy-gun ' : ''}fire tore up the kerb.`,
          );
          if (victimGangId != null && victimGangId !== gang.id) {
            reportToGang(
              w,
              victimGangId,
              'combat',
              `${victim.name} survived a street drive-by ambush!`,
              victim.pos,
              victim.id,
              'gunshot',
              null,
              'gunfight',
            );
          }
        }
        handleJurorViolenceBlowback(w, gang.id, victim.id, 'driveBy', rng);
        respondToBureauViolence(w, gang.id, victim);
        break;
      }

      // Mode A — Storefront / Venue Drive-By (`targetBuildingIds`):
      if (!building) return;
      if (building.state === 'destroyed') return finishOrder(w, order, 'The site is gone.');
      const defGangId = building.ownerGangId ?? building.protection?.gangId ?? null;
      const difficulty = Math.max(
        0.04,
        0.16 + Math.min(0.16, standingGuards(w, building) * 0.04) - (hasTommy ? 0.12 : 0),
      );
      const success = hasTommy
        ? rng.chance(Math.max(0.9, orderChance(actors, 'driveBy', loadout, difficulty)))
        : rng.chance(orderChance(actors, 'driveBy', loadout, difficulty));

      const exposedGuards = building.guardIds
        .filter((id) => id >= 0)
        .map((id) => w.people[id])
        .filter((g): g is Person => !!g && g.status === 'active');
      if (exposedGuards[0]) {
        presentAttack(w, lead, exposedGuards[0], hasTommy ? 'tommy' : 'pistol', success);
      }

      recordCrime(w, rng, {
        gangId: gang.id,
        perpetratorId: lead.id,
        type: 'driveBy',
        pos: lead.pos,
        buildingId: building.id,
        severity: 7,
        isPublic: true,
      });

      if (defGangId != null && defGangId !== gang.id) {
        const defGang = w.gangs[defGangId];
        const attributed =
          !!defGang && evaluateHonestAttribution(w, defGang, gang.id, here, lead.id).attributed;
        if (attributed) {
          breakTruceIfActive(w, gang.id, defGangId);
        }
        if (success) {
          recordPremisesAttacked(w, defGangId, attributed ? gang.id : null, 18);
        }
        provoke(w, defGangId, gang.id, INCIDENT_HOSTILITY.attacked);
        notifyAiIncident(
          w,
          {
            victimGangId: defGangId,
            kind: 'gunfire',
            pos: here,
            buildingId: building.id,
            attackerGangId: gang.id,
            attackerPersonId: lead.id,
          },
          rng,
        );
      }

      if (success) {
        const nowMin = campaignMinute(w);
        const suppressUntil = nowMin + 7200; // 5 days of customer terror
        building.driveBySuppressedUntil = Math.max(building.driveBySuppressedUntil ?? 0, suppressUntil);
        building.repairCost = Math.min(
          3500,
          building.repairCost + (hasTommy ? rng.int(260, 520) : rng.int(130, 280)),
        );
        if (building.hidesId != null && w.buildings[building.hidesId]) {
          w.buildings[building.hidesId].driveBySuppressedUntil = Math.max(
            w.buildings[building.hidesId].driveBySuppressedUntil ?? 0,
            suppressUntil,
          );
        }
        if (building.frontId != null && w.buildings[building.frontId]) {
          w.buildings[building.frontId].driveBySuppressedUntil = Math.max(
            w.buildings[building.frontId].driveBySuppressedUntil ?? 0,
            suppressUntil,
          );
        }

        let guardsHit = 0;
        for (const g of exposedGuards) {
          g.underFireUntil = nowMin + 30;
          if (rng.chance(hasTommy ? 0.78 : 0.52)) {
            guardsHit++;
            g.hp -= hasTommy ? rng.int(40, 82) : rng.int(22, 48);
            if (g.hp <= 0) {
              killPerson(w, g, `cut down in a drive-by outside ${placeName(w, building)}`, gang.id, lead.id);
            } else if (rng.chance(hasTommy ? 0.65 : 0.35)) {
              knockDown(w, g);
            }
          }
        }

        if (w.cityLayout?.original) blastFear(w, gang.id, building, BLAST_DAMAGE.smashUp);
        shiftLocalOpinion(w, here, 65, gang.id, -4);
        say(
          `Raked ${placeName(w, building)} with ${hasTommy ? 'Tommy-gun ' : ''}drive-by fire${
            guardsHit > 0 ? `, hitting ${guardsHit} guard${guardsHit === 1 ? '' : 's'}` : ''
          } — customers terrified for 5 days.`,
        );
        if (defGangId != null && defGangId !== gang.id) {
          reportToGang(
            w,
            defGangId,
            'combat',
            `${placeName(w, building)} was raked in a ${hasTommy ? 'Tommy-gun ' : ''}drive-by shooting! Customers are staying away.`,
            here,
            lead.id,
            'gunshot',
            building.id,
            'buildingAttack',
            building.blockId,
          );
        }
        if (hasTommy) {
          addNews(w, {
            section: 'crime',
            headline: 'TOMMY-GUN CAR RAKES STOREFRONT',
            body: `Gunmen in a speeding sedan sprayed ${placeName(w, building)} with submachine-gun fire before roaring off into traffic.`,
            gangId: gang.id,
          });
        }
      } else {
        miss(`Traffic spoiled the firing angle outside ${placeName(w, building)}.`);
      }
      break;
    }

    case 'assault': {
      if (!victim) return finishOrder(w, order, 'The target could not be found.');
      const victimGangId = victim.gangId;
      const success = rng.chance(orderChance(actors, 'assault', loadout, 0.18));
      stepOut(w, lead, victim.pos);
      presentAttack(w, lead, victim, undefined, success);
      if (victimGangId != null && victimGangId !== gang.id && w.gangs[victimGangId]) {
        const attr = evaluateHonestAttribution(w, w.gangs[victimGangId], gang.id, victim.pos, lead.id, victim.id);
        if (attr.attributed) {
          breakTruceIfActive(w, gang.id, victimGangId);
          notifyAiIncident(w, {
            victimGangId,
            kind: 'gunfire',
            pos: victim.pos,
            attackerGangId: gang.id,
            attackerPersonId: attr.knownKillerId ?? null,
            excludeVictimId: victim.id,
          }, rng);
        }
      }
      if (success) {
        const knives = actorSkill(actors, ['knives']);
        const fatal = rng.chance(Math.max(0, (knives - 2.5) * 0.09));
        recordCrime(w, rng, {
          gangId: gang.id,
          perpetratorId: lead.id,
          type: fatal ? 'kill' : 'assault',
          pos: victim.pos,
          victimId: victim.id,
        });
        if (fatal) {
          killPerson(w, victim, `beaten to death by ${gang.name}`, gang.id, lead.id);
          provoke(w, victimGangId, gang.id, INCIDENT_HOSTILITY.kill - INCIDENT_HOSTILITY.attacked);
          say(`${victim.name} died from the beating. That is a murder charge.`);
          reportToGang(w, gang.id, 'combat', `${victim.name} was killed during an assault.`, victim.pos, victim.id, undefined, null, 'gunfight');
          if (victimGangId != null && victimGangId !== gang.id) {
            reportToGang(w, victimGangId, 'combat', `${victim.name} was beaten to death by ${gang.name}!`, victim.pos, victim.id, undefined, null, 'gunfight');
          }
        } else {
          victim.hp = Math.max(5, victim.hp - 45);
          knockDown(w, victim);
          if (victimGangId != null && victimGangId !== gang.id) {
            checkPostRansomBetrayal(w, gang.id, victimGangId);
            if (w.gangs[victimGangId]?.bossId === victim.id) {
              recordBossTrauma(w, victimGangId, 10 * 1440);
            }
          }
          opinionShift(victim, gang.id, -25, { hostility: -16, fear: 32 });
          if (victim.role === 'owner' && victim.buildingId != null) {
            const b = w.buildings[victim.buildingId];
            if (b?.protection?.gangId === gang.id) {
              b.protection.refusing = false;
              b.protection.grievance = 0;
            }
          }
          say(`${victim.name} took a beating.`);
          const brokenStrikeSite = breakWildcatStrikeNearPerson(w, victim);
          if (brokenStrikeSite) {
            say(`Scattered the wildcat picket line outside ${placeName(w, brokenStrikeSite)}.`);
          }
          if (victimGangId != null && victimGangId !== gang.id) {
            reportToGang(w, victimGangId, 'combat', `${victim.name} was assaulted by ${gang.name}!`, victim.pos, victim.id, undefined, null, 'gunfight');
          }
        }
        if (w.cityLayout?.original) blastAtVictim(w, gang.id, victim, BLAST_DAMAGE.assault);
        if (!fatal) handleJurorViolenceBlowback(w, gang.id, victim.id, 'assault', rng);
        respondToBureauViolence(w, gang.id, victim);
      } else {
        miss(`${victim.name} was not where he should have been.`);
      }
      break;
    }

    case 'torch': {
      if (!building) return;
      if (building.state === 'destroyed') return finishOrder(w, order, 'The site is gone.');
      const defGangId = building.ownerGangId ?? building.protection?.gangId ?? null;
      if (!skipThrowCue) {
        if (lead.inVehicle) stepOut(w, lead, here);
        presentThrow(w, lead, here, 'molotov');
      }
      const effectDelay = skipThrowCue ? 0 : THROW_TIMING.release + THROW_TIMING.flight;
      const success = preRolledSuccess ?? rng.chance(orderChance(actors, 'torch', loadout, 0.24 + standingGuards(w, building) * 0.12));
      recordCrime(w, rng, {
        gangId: gang.id,
        perpetratorId: lead.id,
        type: 'torch',
        pos: here,
        buildingId: building.id,
        isPublic: order.opts.isPublic,
      });
      if (defGangId != null && defGangId !== gang.id) {
        const defGang = w.gangs[defGangId];
        const attributed = !!defGang && evaluateHonestAttribution(w, defGang, gang.id, here, lead.id).attributed;
        if (attributed) {
          breakTruceIfActive(w, gang.id, defGangId);
        }
        if (success) {
          recordPremisesAttacked(w, defGangId, attributed ? gang.id : null, 18);
        }
        notifyAiIncident(w, {
          victimGangId: defGangId,
          kind: 'buildingAttack',
          pos: here,
          buildingId: building.id,
          attackerGangId: gang.id,
          attackerPersonId: lead.id,
        }, rng);
      }
      if (success) {
        const before = structuredClone(building);
        startBuildingEmergency(w, rng, building, 'fire', effectDelay, lead);
        if (w.cityLayout?.original) blastFear(w, gang.id, building, BLAST_DAMAGE.torch);
        burnBuilding(w, building);
        presentBuildingEffect(w, 'fire', here, building.id, effectDelay, before);
        say(`Put ${placeName(w, building)} to the torch.`);
        shiftLocalOpinion(w, here, order.opts.isPublic ? 70 : 36, gang.id, -6);
        if (defGangId != null && defGangId !== gang.id) {
          reportToGang(w, defGangId, 'combat', `${placeName(w, building)} was torched by ${gang.name}!`, here, lead.id, undefined, building.id, 'buildingAttack', building.blockId);
        }
      } else {
        miss(`The fire at ${placeName(w, building)} would not take.`);
        if (w.cityLayout?.original) blastFear(w, gang.id, building, BLAST_DAMAGE.torchFailed);
      }
      break;
    }

    case 'bomb': {
      if (!building) return;
      if (building.state === 'destroyed') return finishOrder(w, order, 'The site is gone.');
      if ((team.weapons.explosives ?? 0) <= 0 && (gang.weapons.explosives ?? 0) <= 0)
        return finishOrder(w, order, 'No explosives were available.');
      if ((team.weapons.explosives ?? 0) > 0) team.weapons.explosives--;
      else gang.weapons.explosives--;
      const defGangId = building.ownerGangId ?? building.protection?.gangId ?? null;
      const bombAttributed =
        defGangId != null &&
        defGangId !== gang.id &&
        !!w.gangs[defGangId] &&
        evaluateHonestAttribution(w, w.gangs[defGangId], gang.id, here, lead.id).attributed;
      if (bombAttributed && defGangId != null) {
        breakTruceIfActive(w, gang.id, defGangId);
      }
      const siteLabel = placeName(w, building);
      if (!skipThrowCue) {
        if (lead.inVehicle) stepOut(w, lead, here);
        presentThrow(w, lead, here, 'bomb');
      }
      const effectDelay = skipThrowCue ? 0 : THROW_TIMING.release + THROW_TIMING.flight;

      const success = preRolledSuccess ?? rng.chance(orderChance(actors, 'bomb', loadout, 0.14 + standingGuards(w, building) * 0.08));
      recordCrime(w, rng, {
        gangId: gang.id,
        perpetratorId: lead.id,
        type: 'bomb',
        pos: here,
        buildingId: building.id,
        isPublic: order.opts.isPublic,
      });
      if (success) {
        if (defGangId != null && defGangId !== gang.id) {
          recordPremisesAttacked(w, defGangId, bombAttributed ? gang.id : null, 24);
        }
        const before = structuredClone(building);
        startBuildingEmergency(w, rng, building, 'explosion', effectDelay, lead);
        if (w.cityLayout?.original) blastFear(w, gang.id, building, BLAST_DAMAGE.bomb);
        destroyBuilding(w, building);
        presentBuildingEffect(w, 'explosion', here, building.id, effectDelay, before);
        const clampedLandmark = isIndestructibleCivicLandmark(building);
        say(clampedLandmark ? `Blasted ${siteLabel}, heavily damaging the landmark.` : `${siteLabel} is a pile of rubble.`);
        reportToGang(
          w,
          gang.id,
          'combat',
          clampedLandmark ? `Your crew bombed ${siteLabel}, heavily damaging the civic landmark!` : `Your crew bombed ${siteLabel} to rubble!`,
          here,
          lead.id,
          undefined,
          building.id,
          'buildingAttack',
          building.blockId,
        );
        shiftLocalOpinion(w, here, order.opts.isPublic ? 90 : 50, gang.id, -12);
        if (defGangId != null && defGangId !== gang.id) {
          reportToGang(w, defGangId, 'combat', `${siteLabel} was bombed to rubble by ${gang.name}!`, here, lead.id, undefined, building.id, 'buildingAttack', building.blockId);
          notifyAiIncident(w, {
            victimGangId: defGangId,
            kind: 'buildingAttack',
            pos: here,
            buildingId: building.id,
            attackerGangId: gang.id,
            attackerPersonId: lead.id,
          }, rng);
        }
        if (order.opts.isPublic) {
          const blk = w.blocks[building.blockId];
          for (const nb of buildingsOfBlock(w, blk)) {
            if (nb.id !== building.id && rng.chance(0.3)) damageBuilding(w, nb, 0.6);
          }
        }
      } else {
        if (defGangId != null && defGangId !== gang.id) {
          notifyAiIncident(w, {
            victimGangId: defGangId,
            kind: 'buildingAttack',
            pos: here,
            buildingId: building.id,
            attackerGangId: gang.id,
            attackerPersonId: lead.id,
          }, rng);
        }
        miss('The bomb went off early.');
        if (w.cityLayout?.original) blastFear(w, gang.id, building, BLAST_DAMAGE.bombFailed);
        const bomber = lead;
        const blastPos = { ...bomber.pos };
        presentBuildingEffect(w, 'explosion', blastPos);
        for (const mate of actors) {
          if (mate.id !== bomber.id && mate.status === 'active' && dist(mate.pos, blastPos) <= 4.5) {
            mate.hp = Math.max(18, mate.hp - rng.int(24, 42));
          }
        }
        killPerson(w, bomber, 'blown up by his own bomb', gang.id);
        reportToGang(w, gang.id, 'combat', `${bomber.name} was killed when his own bomb went off early outside ${siteLabel}!`, blastPos, bomber.id, undefined, building.id, 'buildingAttack', building.blockId);
      }
      break;
    }

    case 'kill': {
      if (!victim) return finishOrder(w, order, 'The target could not be found.');
      const victimGangId = victim.gangId;
      const guard = victimGangId != null ? 0.18 : 0;
      const armed = actors.some(p => loadout.has(p.id));
      const success = rng.chance(orderChance(actors, 'kill', loadout, 0.24 + guard));
      const shooter = actors.find(p => loadout.has(p.id)) ?? lead;
      if (!loadout.has(shooter.id)) stepOut(w, shooter, victim.pos);
      presentAttack(w, shooter, victim, loadout.get(shooter.id), true);
      const beating = false;
      recordCrime(w, rng, {
        gangId: gang.id,
        perpetratorId: lead.id,
        type: beating ? 'assault' : 'kill',
        pos: victim.pos,
        victimId: victim.id,
      });
      if (victimGangId != null && victimGangId !== gang.id && w.gangs[victimGangId]) {
        const attr = evaluateHonestAttribution(w, w.gangs[victimGangId], gang.id, victim.pos, shooter.id, victim.id);
        if (attr.attributed) {
          breakTruceIfActive(w, gang.id, victimGangId);
          notifyAiIncident(w, {
            victimGangId,
            kind: 'gunfire',
            pos: victim.pos,
            attackerGangId: gang.id,
            attackerPersonId: attr.knownKillerId ?? null,
            excludeVictimId: victim.id,
          }, rng);
        }
      }
      if (success && beating) {
        victim.hp = Math.max(5, victim.hp - 45);
        knockDown(w, victim);
        opinionShift(victim, gang.id, -25, { hostility: -16, fear: 32 });
        say(`Without a gun it came down to fists: ${victim.name} took a beating.`);
        blastAtVictim(w, gang.id, victim, BLAST_DAMAGE.assault);
      } else if (success) {
        const killHit = armed
          ? resolveArmoredLimoHit(w, rng, victim, 72, true)
          : { protectedByLimo: false, ricochet: false, damage: victim.hp, lethal: true, savedFromLethal: false };
        if (killHit.ricochet) {
          miss(`Bullets ricocheted off ${victim.name}'s armored limousine.`);
          if (victimGangId != null && victimGangId !== gang.id) {
            checkPostRansomBetrayal(w, gang.id, victimGangId);
            reportToGang(w, victimGangId, 'combat', `Gunfire ricocheted off ${victim.name}'s armored limousine!`, victim.pos, victim.id, 'gunshot', undefined, 'gunfight');
          }
        } else if (!killHit.lethal) {
          victim.hp = Math.max(1, victim.hp - killHit.damage);
          miss(`${victim.name}'s armored limousine absorbed the worst of the gunfire.`);
          if (victimGangId != null && victimGangId !== gang.id) {
            checkPostRansomBetrayal(w, gang.id, victimGangId);
            if (w.gangs[victimGangId]?.bossId === victim.id) {
              recordBossTrauma(w, victimGangId, 10 * 1440);
            }
            reportToGang(w, victimGangId, 'combat', `${victim.name} was wounded inside his armored limousine by ${gang.name}!`, victim.pos, victim.id, 'gunshot', undefined, 'gunfight');
          }
        } else {
          if (w.cityLayout?.original) blastAtVictim(w, gang.id, victim, BLAST_DAMAGE.kill);
          killPerson(w, victim, `${armed ? 'shot' : 'killed in close combat'} on the orders of ${gang.name}`, gang.id, shooter.id);
          provoke(w, victimGangId, gang.id, INCIDENT_HOSTILITY.kill - INCIDENT_HOSTILITY.attacked);
          say(`${victim.name} is dead.`);
          reportToGang(w, gang.id, 'combat', `${victim.name} has been killed.`, victim.pos, victim.id, armed ? 'gunshot' : undefined, null, 'gunfight');
          if (victimGangId != null && victimGangId !== gang.id) {
            reportToGang(w, victimGangId, 'combat', `${victim.name} was gunned down by ${gang.name}!`, victim.pos, victim.id, armed ? 'gunshot' : undefined, null, 'gunfight');
          }
        }
      } else {
        miss(`${victim.name} survived the attempt.`);
        if (armed && isProtectedByArmoredLimo(w, victim)) {
          const graze = resolveArmoredLimoHit(w, rng, victim, 30, false);
          if (!graze.ricochet) victim.hp = Math.max(10, victim.hp - graze.damage);
        } else {
          victim.hp = Math.max(10, victim.hp - 30);
        }
        if (victimGangId != null && victimGangId !== gang.id) {
          checkPostRansomBetrayal(w, gang.id, victimGangId);
          if (w.gangs[victimGangId]?.bossId === victim.id) {
            recordBossTrauma(w, victimGangId, 10 * 1440);
          }
          reportToGang(w, victimGangId, 'combat', `${victim.name} came under fire from ${gang.name}!`, victim.pos, victim.id, armed ? 'gunshot' : undefined, null, 'gunfight');
        }
      }
      respondToBureauViolence(w, gang.id, victim);
      break;
    }

    default:
      break;
  }

  observeTargetRace(w, [gang.id]);
  void def;
  return missed;
}

export function tickOrders(w: WorldState, rng: Rng, minutes: number, loadout: Loadout = allocateWeapons(w)): void {
  reconcileTransport(w);
  rejoinPlannedOrders(w);
  for (const team of Object.values(w.teams)) {
    let freedSomething = false;

    for (const oid of team.orderIds) {
      const order = w.orders[oid];
      if (!order) continue;
      if (w.targetRace) return;
      if (order.state === 'done' || order.state === 'failed' || order.state === 'cancelled') continue;
      if (order.aiGuardUntil != null && campaignMinute(w) >= order.aiGuardUntil) {
        finishOrder(w, order, null);
        freedSomething = true;
        continue;
      }
      if (order.state === 'queued') continue;

      const actors = orderActors(w, order);
      if (!actors.length && awaitingStreetCrew(w, order)) continue;
      if (!actors.length) {
        recoverExportGoods(w, order, true);
        finishOrder(w, order, order.failReason ?? 'Nobody was left to carry out the order.');
        freedSomething = true;
        continue;
      }

      if (actors.length < (order.reportedCrewSize ?? order.opts.manpower)) {
        const message = `${ORDERS[order.type].name}: continuing with ${actors.length} of ${order.reportedCrewSize ?? order.opts.manpower} people; the others are unavailable.`;
        order.results.push(message);
        reportToGang(w, order.gangId, 'waiting', message, actors[0].pos, actors[0].id);
      }
      order.reportedCrewSize = actors.length;

      const def = ORDERS[order.type];
      if (order.exportDelivery) refreshExportCargo(w, order);
      if (order.exportDelivery && !goodsTotal(order.exportDelivery.goods)) {
        finishOrder(w, order, 'The export truck is no longer with the couriers.'); freedSomething = true; continue;
      }
      if (order.raidDelivery && order.state !== 'waiting') {
        for (const v of cargoVehicles(w, order.id)) if (!v.occupantIds.some(id => order.assignedIds.includes(id) && w.people[id]?.status === 'active' && (w.people[id].inVehicle || v.boarding))) {
          v.cargo!.purpose = 'return'; v.cargo!.orderId = null; v.orderId = null;
        }
        const loads = cargoVehicles(w, order.id), goods = emptyGoods();
        if (!loads.length) { finishOrder(w, order, 'The raid truck is no longer with the couriers.'); freedSomething = true; continue; }
        for (const v of loads) for (const k of Object.keys(goods) as (keyof typeof goods)[]) goods[k] += v.cargo!.goods[k];
        const warehouse = cargoWarehouse(w, order.gangId, actors[0].pos, goods);
        if (!warehouse) { finishOrder(w, order, 'No warehouse has room for the raided goods. The truck will wait for storage.'); freedSomething = true; continue; }
        if (warehouse.id !== order.raidDelivery.warehouseId) {
          order.raidDelivery.warehouseId = warehouse.id;
          order.state = 'travelling';
          reboardOrRouteActors(w, actors, buildingDoor(w, warehouse));
        }
      }

      if (order.businessHold && order.state !== 'waiting') {
        // The player forced Continue (crew leaves base now); any other state change just ends the hold.
        if (order.waitReleased && order.state === 'travelling') releaseBusinessHold(w, order, actors);
        else delete order.businessHold;
      }
      if (order.businessHold && !tickBusinessHold(w, order, actors, minutes)) continue;

      if (order.state === 'waiting') {
        for (const a of actors) a.dest = null;
        continue;
      }

      if (order.exportDelivery && !isExportTerminal(w.buildings[order.exportDelivery.terminalId])) {
        const terminal = nearestExportTerminal(w, actors[0].pos);
        if (!terminal) {
          finishOrder(w, order, 'Neither the docks nor the railroad terminal is open.');
          freedSomething = true;
          continue;
        }
        order.exportDelivery.terminalId = terminal.id;
        order.state = 'travelling';
        for (const a of actors) setDestination(w, a, buildingDoor(w, terminal));
        order.results.push(`Export delivery redirected to ${placeName(w, terminal)}.`);
      }

      if (order.state === 'travelling') {
        if (isProprietorOrder(order)) {
          const stop = selectOpenStop(w, order, actors[0]?.pos);
          if (!stop.ok) { startBusinessHold(w, order); continue; }
          if (stop.swapped) {
            const nextTp = targetPos(w, order);
            if (nextTp) reboardOrRouteActors(w, actors, nextTp);
          }
        }
        const isPersonDriveBy = order.type === 'driveBy' && order.targetPersonId != null;
        const quarry =
          (order.type === 'kill' || isPersonDriveBy) && order.targetPersonId != null
            ? w.people[order.targetPersonId]
            : null;
        if (quarry?.status === 'dead') {
          order.results.push(`${quarry.name} is dead.`);
          order.completedTargets++;
          finishOrder(w, order, null);
          freedSomething = true;
          continue;
        }
        if (isPersonDriveBy) {
          if (!quarry || ['jailed', 'kidnapped'].includes(quarry.status)) {
            finishOrder(w, order, 'The target is off the streets.');
            freedSomething = true;
            continue;
          }
          const honestNow = honestStreetDriveByTargetPos(w, order.gangId, quarry);
          const concealedDriveBy = isConcealedFromGang(w, order.gangId, quarry);
          const knownHq =
            concealedDriveBy && !order.checkedHqForTarget && quarry.gangId != null
              ? knownTargetGangHq(w, order.gangId, quarry.gangId)
              : null;
          if (honestNow) {
            order.targetPos = { x: honestNow.x, y: honestNow.y };
          } else if (knownHq) {
            const hqDoor = buildingDoor(w, knownHq);
            order.targetPos = { x: hqDoor.x, y: hqDoor.y };
            if (actors.some((a) => dist(a.pos, hqDoor) <= 22)) {
              order.checkedHqForTarget = true;
              delete order.driveByLurkUntil;
              order.hunting = true;
              order.huntStopIds = huntStops(w, order.gangId);
              order.cursor = 0;
              if (w.cityLayout?.original) startOriginalHunt(w, order, actors[0], quarry);
              reportToGang(
                w,
                order.gangId,
                'waiting',
                `Checked headquarters, but ${quarry.name} was nowhere in sight — searching the city.`,
                actors[0].pos,
                actors[0].id,
              );
              if (quarry.gangId != null && w.gangs[quarry.gangId]?.isPlayer) {
                reportToGang(
                  w,
                  quarry.gangId,
                  'combat',
                  `${w.gangs[order.gangId]?.name ?? 'A rival hit car'} prowled past headquarters looking for ${quarry.name} and came up empty!`,
                  hqDoor,
                  quarry.id,
                );
              }
            }
          } else if (!order.hunting && !order.driveByLurkUntil) {
            order.hunting = true;
            order.huntStopIds = huntStops(w, order.gangId);
            order.cursor = 0;
            if (w.cityLayout?.original) startOriginalHunt(w, order, actors[0], quarry);
          }
          if (!order.hunting && quarry.buildingId != null && !knownHq) {
            const nowMin = campaignMinute(w);
            order.driveByLurkUntil ??= nowMin + 60;
            if (nowMin >= order.driveByLurkUntil) {
              const msg = `${quarry.name} stayed indoors out of reach; the hit car broke off.`;
              order.results.push(msg);
              finishOrder(w, order, msg);
              freedSomething = true;
              continue;
            }
            const lurkAt = honestNow ?? order.targetPos ?? actors[0].pos;
            const lurkSorted = [...actors].sort(
              (a, b) =>
                Number(w.vehicleFleet?.[b.vehicleKey ?? '']?.driverId === b.id) -
                Number(w.vehicleFleet?.[a.vehicleKey ?? '']?.driverId === a.id),
            );
            for (const a of lurkSorted) {
              const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
              const boarding = !!car?.boarding;
              const asked = (a.inVehicle ? car?.destination : null) ?? a.dest;
              if (!boarding && (!a.dest || !asked || dist(asked, lurkAt) > 18)) {
                setDestination(w, a, lurkAt);
              } else if (boarding && !a.inVehicle && !a.dest && car) {
                if (dist(a.pos, car.pos) > 3) setDestination(w, a, car.pos);
                else afterTransportStep(w, a, true);
              }
              stepPerson(a, minutes, trafficContext(w));
            }
            continue;
          }
          if (quarry.buildingId == null) {
            delete order.driveByLurkUntil;
          }
        }
        if (!order.hunting && def.target === 'person' && !order.kidnapDelivery && order.targetPersonId != null) {
          const personTarget = w.people[order.targetPersonId];
          if (
            personTarget &&
            personTarget.gangId != null &&
            personTarget.gangId !== order.gangId &&
            isConcealedFromGang(w, order.gangId, personTarget) &&
            (order.checkedHqForTarget || !knownTargetGangHq(w, order.gangId, personTarget.gangId))
          ) {
            order.hunting = true;
            order.huntStopIds = huntStops(w, order.gangId);
            order.cursor = 0;
            if (w.cityLayout?.original) startOriginalHunt(w, order, actors[0], personTarget);
          }
        }
        const tp = targetPos(w, order);
        if (!tp) {
          finishOrder(w, order, 'The target could not be found.');
          freedSomething = true;
          continue;
        }
        const orderTeam = w.teams[order.teamId];
        if ((def.target === 'person' || isPersonDriveBy) && orderTeam && actors.every(a => !a.vehicleKey && !a.inVehicle) &&
            (isPersonDriveBy || actors.some(a => dist(a.pos, tp) > DRIVE_MIN_DISTANCE)) && transportPlan(w, orderTeam, actors, order.type).cars.length)
          allocateTransport(w, orderTeam, actors, tp, order.id, order.type);
        let arrived = 0;
        const targetBuilding = order.type === 'intimidate' ? w.buildings[order.targetBuildingIds[order.cursor]] : undefined;
        const homeVisit = !!targetBuilding && visitSite(w, order, targetBuilding) !== targetBuilding;
        const cargoDrop = Boolean(order.raidDelivery || order.exportDelivery);
        const reachDist = cargoDrop ? 6 : isPersonDriveBy ? 18 : def.target === 'person' ? 16 : 36;
        const steppingActors = [...actors].sort(
          (a, b) =>
            Number(w.vehicleFleet?.[b.vehicleKey ?? '']?.driverId === b.id) -
            Number(w.vehicleFleet?.[a.vehicleKey ?? '']?.driverId === a.id),
        );
        for (const a of steppingActors) {
          const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
          let boarding = !!car?.boarding;
          const asked = (a.inVehicle ? car?.destination : null) ?? (a.tramTrip ? a.tramTrip.finalDest : a.dest);
          if (!boarding && isPersonDriveBy && (!a.dest || !asked || dist(asked, tp) > 10)) setDestination(w, a, tp);
          else if (!boarding && def.target === 'person' && (!a.dest || !asked || dist(asked, tp) > 12)) replanPursuit(w, a, tp);
          else if (!boarding && !a.dest && !a.tramTrip && dist(a.pos, tp) > (a.inVehicle ? reachDist : 6)) setDestination(w, a, tp);
          else if (boarding && !a.inVehicle && !a.dest && car) {
            if (dist(a.pos, car.pos) > 3) walkToParkedVehicle(w, a, car);
            if (!a.dest) afterTransportStep(w, a, true);
            boarding = !!car.boarding;
          }
          let stepped = stepPerson(a, minutes, trafficContext(w));
          if (boarding && stepped && car && !a.inVehicle) {
            afterTransportStep(w, a, true);
            boarding = !!car.boarding;
            if (!boarding && a.inVehicle) stepped = false;
          }
          if (homeVisit && a.inVehicle && stepped && dist(a.pos, tp) > 6) {
            dismount(w, a);
            setDestination(w, a, tp);
            stepped = stepPerson(a, minutes, trafficContext(w));
          }
          if (a.tramTrip) {
            arriveAtTramPlatformIfClose(w, a);
            continue;
          }
          if (order.type === 'kill' && !order.hunting && order.targetPersonId != null) {
            const quarryOnFoot = w.people[order.targetPersonId];
            if (quarryOnFoot && onTheStreet(quarryOnFoot) && !a.inVehicle && loadout.has(a.id)) {
              shoutToHaltTarget(w, a, quarryOnFoot, attackProfile(loadout, a).spec.range);
              if (quarryOnFoot.dest != null && dist(a.pos, quarryOnFoot.pos) > 6) a.sprintLeg = true;
            }
          }
          if (!boarding && (stepped || (dist(a.pos, tp) <= (a.inVehicle ? reachDist : 6) && !a.dest))) arrived++;
        }
        if (order.kidnapDelivery) {
          const captive = w.people[order.kidnapDelivery.victimId];
          if (captive?.capturedBy === order.gangId && captive.captivity?.stage === 'transport') captive.pos = { ...actors[0].pos };
          else { finishOrder(w, order, 'The captive got away during transport.'); freedSomething = true; continue; }
        }
        if (order.hunting) {
          const target = order.targetPersonId != null ? w.people[order.targetPersonId] : null;
          if (target?.status === 'dead') {
            order.results.push(`${target.name} is dead.`);
            if (order.type === 'kill' || isPersonDriveBy) order.completedTargets++;
            finishOrder(w, order, order.type === 'kill' || isPersonDriveBy ? null : `${target.name} is dead.`);
            freedSomething = true;
            continue;
          }
          if (!target) {
            finishOrder(w, order, 'The target could not be found.');
            freedSomething = true;
            continue;
          }
          const sightRange = isPersonDriveBy ? 45 : HUNT_SIGHT;
          const spottedOutdoors =
            onTheStreet(target) &&
            !isConcealedFromGang(w, order.gangId, target) &&
            (!(isPersonDriveBy || target.layingLow) || target.buildingId == null) &&
            actors.some((a) => dist(a.pos, target.pos) <= sightRange);
          if (w.cityLayout?.original ? !!originalHuntFinds(w, rng, order, actors, target) : spottedOutdoors) {
            const gang = w.gangs[order.gangId];
            if (gang && !gang.knownPeople.includes(target.id)) gang.knownPeople.push(target.id);
            order.hunting = false;
            order.cursor = 0;
            if (isPersonDriveBy) order.targetPos = { x: target.pos.x, y: target.pos.y };
            delete order.huntTip; delete order.huntAsking; delete order.huntHallId; delete order.huntLeg;
            reportToGang(w, order.gangId, 'waiting', `${actors[0].name} has found ${target.name}.`, actors[0].pos, actors[0].id);
            for (const a of actors) setDestination(w, a, target.pos);
            continue;
          }
        }
        if (arrived === actors.length && order.hunting) {
          const target = w.people[order.targetPersonId!];
          const next = () => { order.cursor++; const at = huntPos(w, order); for (const a of actors) if (at) setDestination(w, a, at); };
          if (w.cityLayout?.original) {
            const news = originalHuntArrived(w, order, actors, target);
            if (news) reportToGang(w, order.gangId, 'waiting', news, actors[0].pos, actors[0].id);
            const at = huntPos(w, order);
            for (const a of actors) if (at) setDestination(w, a, at);
            continue;
          }
          if (order.huntTip) {
            if (isPersonDriveBy && target.buildingId != null && dist(actors[0].pos, target.pos) <= 45) {
              order.hunting = false;
              order.targetPos = { x: actors[0].pos.x, y: actors[0].pos.y };
              order.driveByLurkUntil = campaignMinute(w) + 60;
              delete order.huntTip;
              continue;
            }
            delete order.huntTip; next(); continue;
          }
          if (order.huntAsking === undefined && !isPersonDriveBy) {
            const stops = order.huntStopIds ?? [];
            const stop = w.buildings[stops[order.cursor % stops.length]];
            if (!stop || !peopleList(w).some(p => p.status === 'active' && p.role === 'hood' && p.gangId == null && p.buildingId === stop.id)) { next(); continue; }
          }
          order.huntAsking = (order.huntAsking ?? (isPersonDriveBy ? 5 : huntAskMinutes(actors))) - minutes;
          if (order.huntAsking > 0) continue;
          delete order.huntAsking;
          if (!isConcealedFromGang(w, order.gangId, target) && roll(rng, actors, ['intelligence', 'intimidation'], 0.35)) {
            const out = rng.range(0, (1 - huntSharpness(actors)) * HUNT_TIP_ERROR), angle = rng.range(0, Math.PI * 2);
            order.huntTip = { x: target.pos.x + Math.cos(angle) * out, y: target.pos.y + Math.sin(angle) * out };
            reportToGang(w, order.gangId, 'waiting', `${actors[0].name} heard where ${target.name} was seen.`, actors[0].pos, actors[0].id);
            for (const a of actors) setDestination(w, a, order.huntTip);
          } else next();
          continue;
        }
        if (arrived === actors.length) {
          if (def.target === 'person' && !order.kidnapDelivery && order.targetPersonId != null) {
            const personTarget = w.people[order.targetPersonId];
            if (personTarget && isConcealedFromGang(w, order.gangId, personTarget)) {
              order.checkedHqForTarget = true;
              order.hunting = true;
              order.huntStopIds = huntStops(w, order.gangId);
              order.cursor = 0;
              if (w.cityLayout?.original) startOriginalHunt(w, order, actors[0], personTarget);
              const nextStop = huntPos(w, order);
              for (const a of actors) if (nextStop) setDestination(w, a, nextStop);
              reportToGang(
                w,
                order.gangId,
                'waiting',
                `Checked headquarters, but ${personTarget.name} was not there — searching the city.`,
                actors[0].pos,
                actors[0].id,
              );
              if (personTarget.gangId != null && w.gangs[personTarget.gangId]?.isPlayer) {
                reportToGang(
                  w,
                  personTarget.gangId,
                  'combat',
                  `${w.gangs[order.gangId]?.name ?? 'A rival hit squad'} searched headquarters for ${personTarget.name} and came up empty!`,
                  actors[0].pos,
                  personTarget.id,
                );
              }
              continue;
            }
          }
        if (isProprietorOrder(order)) {
          // At the door but the proprietor is not in: wait for him to unlock if that is imminent,
          // otherwise (closing time passed mid-journey) go back to base and hold until morning.
          const doorSite = order.targetBuildingIds[order.cursor] != null ? w.buildings[order.targetBuildingIds[order.cursor]] : null;
          if (doorSite && doorSite.state === 'trading' && !isBusinessOpen(w, doorSite)) {
            if (minutesUntilBusinessOpens(w, doorSite) > OPENING_DEPARTURE_LEAD) startBusinessHold(w, order);
            continue;
          }
        }
          if (HIT_ORDERS.has(order.type) && stakeoutHolds(w, order)) continue;
          if (!def.wholeWeek) for (const a of actors) if (!a.inVehicle && a.dest) clearDestination(a);
          if (!(def.target === 'person' && order.workLeft > 0)) order.workLeft = workForTarget(w, order, actors, loadout);
          if (order.opts.wait && !order.waitReleased) {
            order.waitResumeState = 'executing';
            order.state = 'waiting';
            reportToGang(w, order.gangId, 'waiting', `${actors[0].name} is in position and waiting for the word.`, actors[0].pos, actors[0].id);
          } else {
            order.state = 'executing';
            delete order.getawayToVehicle;
            delete order.fusePlanted;
            if (order.type === 'torch' || order.type === 'bomb') {
              const site = order.targetBuildingIds[order.cursor] != null ? w.buildings[order.targetBuildingIds[order.cursor]] : null;
              for (let i = 0; i < actors.length; i++) {
                const a = actors[i];
                const spot = site ? throwStandSpot(w, site, i, actors.length) : tp;
                if (a.inVehicle) stepOutToDoor(w, a, spot);
                else if (site && dist(a.pos, spot) > 1.8) setDestination(w, a, spot);
                if (dist(a.pos, spot) > 1.8) a.sprintLeg = true;
              }
            } else if (INDOOR_ORDERS.has(order.type) && !order.raidDelivery) {
              const site = order.targetBuildingIds[order.cursor] != null ? w.buildings[order.targetBuildingIds[order.cursor]] : null;
              const door = site ? buildingDoor(w, site) : tp;
              for (const a of actors) if (a.inVehicle) stepOutToDoor(w, a, door);
            }
            if (order.type === 'raid') {
              const raidSite = w.buildings[order.targetBuildingIds[order.cursor]];
              if (raidSite && raidSite.ownerGangId != null && raidSite.ownerGangId !== order.gangId && w.gangs[raidSite.ownerGangId]?.isPlayer) {
                const heldTarget = peopleList(w).find(
                  (p) =>
                    p.status === 'kidnapped' &&
                    p.capturedBy === raidSite.ownerGangId &&
                    p.captivity?.stage === 'held' &&
                    p.captivity.officeId === raidSite.id &&
                    p.captivity.rescueAlertOrderId !== order.id,
                );
                if (heldTarget?.captivity) {
                  heldTarget.captivity.rescueAlertOrderId = order.id;
                  reportToGang(
                    w,
                    raidSite.ownerGangId,
                    'combat',
                    `${w.gangs[order.gangId]?.name ?? 'A rival crew'} is raiding ${placeName(w, raidSite)} to rescue ${heldTarget.name}!`,
                    w.lots[raidSite.lotId].center,
                    actors[0].id,
                    'gunshot',
                    raidSite.id,
                    'buildingAttack',
                    raidSite.blockId,
                  );
                }
              }
            }
          }
        }
        continue;
      }

      if (order.state === 'executing') {
        if (def.wholeWeek) {
          if (order.workedMinutes != null) order.workedMinutes = Math.min(weekDuration(w), order.workedMinutes + minutes);
          tickStandingOrder(w, rng, order, actors, minutes, loadout);
          continue;
        }
        if (order.getawayToVehicle) {
          let allNearVehicle = true;
          for (const a of actors) {
            const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
            if (!car || !car.boarding || a.inVehicle) continue;
            if (dist(a.pos, car.pos) > 7.5) {
              allNearVehicle = false;
              a.sprintLeg = true;
              if (!a.dest) walkToParkedVehicle(w, a, car);
              stepPerson(a, minutes, trafficContext(w));
              if (dist(a.pos, car.pos) <= 7.5) {
                clearDestination(a);
              }
            }
          }
          const stillRunning = actors.some((a) => {
            const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
            return !!car && car.boarding && !a.inVehicle && dist(a.pos, car.pos) > 7.5;
          });
          if (!allNearVehicle && stillRunning) continue;
          delete order.getawayToVehicle;
          if (order.fusePlanted) {
            delete order.fusePlanted;
            const missed = resolveTarget(
              w,
              rng,
              team,
              order,
              actors,
              loadout,
              order.type === 'bomb' ? true : undefined,
              true,
            );
            const resolvedState = order.state as Order['state'];
            if (resolvedState === 'travelling') continue;
            if (resolvedState !== 'failed' && !order.targetPaid && !missed) order.completedTargets++;
            delete order.targetPaid;
            if (missed) order.lastMiss = missed;
            order.cursor++;
            const more = def.target === 'area' && order.cursor < order.targetBuildingIds.length;
            if (more && order.state === 'executing') {
              if (pullBackWarrantedActorsBeforeNextStop(w, order)) {
                freedSomething = true;
                continue;
              }
              const nextActors = orderActors(w, order);
              if (isProprietorOrder(order)) selectOpenStop(w, order, nextActors[0]?.pos);
              order.state = 'travelling';
              const tp = targetPos(w, order);
              if (tp) reboardOrRouteActors(w, nextActors, tp);
              continue;
            }
          }
          if (order.state === 'executing') {
            finishOrder(w, order, order.completedTargets > 0 ? null : orderFailureReason(w, order));
          }
          freedSomething = true;
          continue;
        }
        let workingActors = actors.length;
        if (order.type === 'torch' || order.type === 'bomb') {
          const site = order.targetBuildingIds[order.cursor] != null ? w.buildings[order.targetBuildingIds[order.cursor]] : null;
          if (site && site.state !== 'destroyed' && order.workLeft > 0) {
            const door = buildingDoor(w, site);
            workingActors = 0;
            for (let i = 0; i < actors.length; i++) {
              const a = actors[i];
              const spot = throwStandSpot(w, site, i, actors.length);
              if (a.inVehicle) {
                stepOutToDoor(w, a, spot);
                if (dist(a.pos, spot) > 1.8) a.sprintLeg = true;
              }
              if (dist(a.pos, spot) > 1.8) {
                if (!a.dest && !a.tramTrip) {
                  setDestination(w, a, spot);
                  a.sprintLeg = true;
                }
                stepPerson(a, minutes, trafficContext(w));
                if (a.tramTrip) arriveAtTramPlatformIfClose(w, a);
              }
              if (dist(a.pos, spot) <= 1.8) {
                a.pos = { ...spot };
                delete a.sprintLeg;
                if (a.dest) clearDestination(a);
              }
              if (!a.inVehicle && dist(a.pos, door) <= 5.5) {
                workingActors++;
              }
            }
          } else {
            const toward = site ? w.lots[site.lotId].center : actors[0].pos;
            for (const a of actors) if (a.inVehicle) stepOut(w, a, toward);
          }
        } else if (INDOOR_ORDERS.has(order.type) && !order.raidDelivery) {
          const site = order.targetBuildingIds[order.cursor] != null ? w.buildings[order.targetBuildingIds[order.cursor]] : null;
          if (site && site.state !== 'destroyed' && order.workLeft > 0) {
            const door = buildingDoor(w, site);
            workingActors = 0;
            for (const a of actors) {
              if (a.inVehicle) stepOutToDoor(w, a, door);
              if (dist(a.pos, door) > 2.5) {
                if (!a.dest && !a.tramTrip) setDestination(w, a, door);
                stepPerson(a, minutes, trafficContext(w));
                if (a.tramTrip) arriveAtTramPlatformIfClose(w, a);
              }
              if (dist(a.pos, door) <= 2.5) {
                a.pos = { ...door };
                if (a.dest) clearDestination(a);
              }
              if (!a.inVehicle && dist(a.pos, door) <= 6.5) {
                workingActors++;
              }
            }
          }
        }
        if (order.type === 'driveBy' && order.targetPersonId != null) {
          const victim = w.people[order.targetPersonId];
          if (victim && victim.buildingId != null) {
            order.state = 'travelling';
            order.driveByLurkUntil ??= campaignMinute(w) + 60;
            continue;
          }
          if (victim && onTheStreet(victim) && dist(actors[0].pos, victim.pos) > 20) {
            order.state = 'travelling';
            order.targetPos = { x: victim.pos.x, y: victim.pos.y };
            for (const a of actors) setDestination(w, a, victim.pos);
            continue;
          }
        } else if (def.target === 'person') {
          const siteBuilding =
            order.targetBuildingIds[order.cursor] != null
              ? w.buildings[order.targetBuildingIds[order.cursor]]
              : null;
          const victim =
            order.targetPersonId != null
              ? w.people[order.targetPersonId]
              : order.type === 'bribe' && siteBuilding?.ownerPersonId != null
                ? w.people[siteBuilding.ownerPersonId]
                : null;
          if (victim && onTheStreet(victim)) {
            if (order.type === 'kill') {
              for (const a of actors) {
                if (!a.inVehicle && loadout.has(a.id)) {
                  shoutToHaltTarget(w, a, victim, attackProfile(loadout, a).spec.range);
                }
              }
            }
            if (victim.dest && dist(actors[0].pos, victim.pos) > 20) {
              order.state = 'travelling';
              for (const a of actors) {
                if (!a.inVehicle && (order.type === 'kill' || order.type === 'assault')) a.sprintLeg = true;
                replanPursuit(w, a, victim.pos);
              }
              continue;
            }
            if (victim.dest && dist(actors[0].pos, victim.pos) > 4.5) {
              for (const a of actors) {
                if (a.inVehicle) continue;
                if (order.type === 'kill' || order.type === 'assault') a.sprintLeg = true;
                replanPursuit(w, a, victim.pos);
                stepPerson(a, minutes, trafficContext(w));
              }
            } else {
              for (const a of actors) delete a.sprintLeg;
            }
          }
        }
        order.workLeft -= workingActors * minutes;
        if (workingActors > 0 && order.workLeft <= 0) {
          const siteAtDoor =
            order.targetBuildingIds[order.cursor] != null ? w.buildings[order.targetBuildingIds[order.cursor]] : null;
          const getawayNeededAtDoor =
            (order.type === 'bomb' || order.type === 'torch') &&
            !!siteAtDoor &&
            siteAtDoor.state !== 'destroyed' &&
            actors.some((a) => {
              const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
              return !!car && car.boarding && !a.inVehicle && dist(a.pos, car.pos) > 7.5;
            });
          let forcedEarlyBombFailure = false;
          if (getawayNeededAtDoor && siteAtDoor) {
            const gang = w.gangs[order.gangId];
            if (order.type === 'bomb') {
              const hasExplosives = (team.weapons.explosives ?? 0) > 0 || ((gang?.weapons.explosives ?? 0) > 0);
              if (hasExplosives) {
                const plantOk = rng.chance(
                  orderChance(actors, 'bomb', loadout, 0.14 + standingGuards(w, siteAtDoor) * 0.08),
                );
                if (plantOk) {
                  presentThrow(w, actors[0], w.lots[siteAtDoor.lotId].center, 'bomb');
                  order.fusePlanted = true;
                  order.getawayToVehicle = true;
                  for (const a of actors) {
                    const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
                    if (car && car.boarding && !a.inVehicle) {
                      delete car.boardAfter;
                      a.sprintLeg = true;
                      walkToParkedVehicle(w, a, car);
                    }
                  }
                  continue;
                }
                forcedEarlyBombFailure = true;
              }
            } else if (order.type === 'torch') {
              presentThrow(w, actors[0], w.lots[siteAtDoor.lotId].center, 'molotov');
              order.fusePlanted = true;
              order.getawayToVehicle = true;
              for (const a of actors) {
                const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
                if (car && car.boarding && !a.inVehicle) {
                  delete car.boardAfter;
                  a.sprintLeg = true;
                  walkToParkedVehicle(w, a, car);
                }
              }
              continue;
            }
          }

          const missed = resolveTarget(
            w,
            rng,
            team,
            order,
            actors,
            loadout,
            forcedEarlyBombFailure ? false : undefined,
          );
          const resolvedState = order.state as Order['state'];
          if (resolvedState === 'travelling') continue;
          if (resolvedState !== 'failed' && !order.targetPaid && !missed) order.completedTargets++;
          delete order.targetPaid;
          if (missed) order.lastMiss = missed;
          order.cursor++;
          const more = def.target === 'area' && order.cursor < order.targetBuildingIds.length;
          if (more && order.state === 'executing') {
            if (pullBackWarrantedActorsBeforeNextStop(w, order)) {
              freedSomething = true;
              continue;
            }
            const nextActors = orderActors(w, order);
            if (isProprietorOrder(order)) selectOpenStop(w, order, nextActors[0]?.pos);
            order.state = 'travelling';
            const tp = targetPos(w, order);
            if (tp) {
              if (order.type === 'bomb' || order.type === 'torch') {
                for (const a of nextActors) a.sprintLeg = true;
              }
              reboardOrRouteActors(w, nextActors, tp);
            }
          } else if (order.state === 'executing') {
            const remainingActors = orderActors(w, order);
            const needsVehicleGetaway =
              (order.type === 'bomb' || order.type === 'torch') &&
              remainingActors.some((a) => {
                const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
                return !!car && car.boarding && !a.inVehicle && dist(a.pos, car.pos) > 7.5;
              });
            if (needsVehicleGetaway) {
              order.getawayToVehicle = true;
              for (const a of remainingActors) {
                const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
                if (car && car.boarding && !a.inVehicle) {
                  delete car.boardAfter;
                  a.sprintLeg = true;
                  walkToParkedVehicle(w, a, car);
                }
              }
            } else {
              finishOrder(w, order, order.completedTargets > 0 ? null : orderFailureReason(w, order));
              freedSomething = true;
            }
          } else {
            freedSomething = true;
          }
        }
      }
    }

    if (w.targetRace) return;
    if (freedSomething || team.orderIds.some(id => w.orders[id]?.state === 'queued')) {
      for (const oid of team.orderIds) {
        const order = w.orders[oid];
        if (order && order.state === 'queued') assignOrder(w, team, order);
      }
    }
  }
}
