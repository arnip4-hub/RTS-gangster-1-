import { VEHICLES } from '../constants';
import { peopleList } from '../entityLists';
import { addMessage } from '../events';
import { finishOrder, nearestOffice, releaseGuardPost } from '../execution';
import { recoverExportGoods } from '../exportGoods';
import { applyLiveMovement, clearDestination, isApplyingLiveMovement, setDestination } from '../movement';
import { cancelSpecialistVisits } from '../specialistJobs';
import { leaveStreetBuilding } from '../streetBuilding';
import { prepareStreetPursuit, streetOrderRange } from '../streetPursuit';
import { cancelTramTrip } from '../tramCommute';
import { alight, allocateStreetOrderTransport, boardPersonIntoVehicle, boardingReachM, canPersonBoardVehicle, sendHome, syncVehicle, withinBoardingReach } from '../transport';
import type { ID, Person, Vec2, WorldState } from '../types';
import { onRoad, pavementBeside } from '../vehicleNavigation';
import { allocateWeapons } from '../weapons';
import { buildingDoor, buildingName, dist } from '../world';
import { fail, ok, validPoint, type ApiResult } from './types';

export type StreetOrderType =
  | 'kill'
  | 'assault'
  | 'tail'
  | 'goTo'
  | 'guard'
  | 'patrol'
  | 'enterBuilding'
  | 'hideOut'
  | 'boardVehicle'
  | 'pickUp';

export interface StreetOrderOptions {
  running?: boolean;
  /** Internal flag preventing recursive escort expansion. */
  skipEscortSync?: boolean;
  /** kill / assault: storm the building, or stake out and tail until clear of police. */
  hitApproach?: 'breach' | 'stakeoutTail';
}

export function bossEscortIds(w: WorldState, gangId: ID): ID[] {
  const gang = w.gangs[gangId];
  if (!gang) return [];
  const boss = w.people[gang.bossId];
  if (!boss || boss.status === 'dead') return [];
  return peopleList(w)
    .filter((p) => p.gangId === gangId && p.escortOfId === boss.id && p.status === 'active')
    .map((p) => p.id);
}

function detachActorFromPlannedOrder(w: WorldState, a: Person, allowResume: boolean): void {
  if (a.orderId == null) {
    if (!allowResume) delete a.resumeOrderId;
    return;
  }
  const order = w.orders[a.orderId];
  if (order?.type === 'guardBusiness') releaseGuardPost(w, a.id);
  if (allowResume && order && !order.exportDelivery && !order.raidDelivery) {
    a.resumeOrderId = order.id;
  } else if (order) {
    order.assignedIds = order.assignedIds.filter((id) => id !== a.id);
    delete a.resumeOrderId;
    if (!order.assignedIds.length) {
      recoverExportGoods(w, order, false);
      if (!allowResume && order.state !== 'done' && order.state !== 'failed' && order.state !== 'cancelled') {
        finishOrder(w, order, 'Reassigned to Boss escort duty.');
      }
    }
  }
  a.orderId = null;
}

export function issueStreetOrder(
  w: WorldState,
  gangId: ID,
  personIds: ID[],
  type: StreetOrderType,
  targetPersonId: ID | null,
  pos: Vec2 | null,
  buildingIdOrOpts?: ID | null | StreetOrderOptions,
  opts?: StreetOrderOptions,
): ApiResult {
  const resolvedOpts =
    typeof buildingIdOrOpts === 'object' && buildingIdOrOpts !== null ? buildingIdOrOpts : opts;
  const buildingId = typeof buildingIdOrOpts === 'number' ? buildingIdOrOpts : null;
  const gang = w.gangs[gangId];
  if (!gang || personIds.some((id) => !w.people[id] || w.people[id].gangId !== gangId || w.people[id].status !== 'active')) {
    return fail('Choose available people from your gang.');
  }
  if (!['goTo', 'guard', 'patrol', 'tail', 'assault', 'kill', 'enterBuilding', 'hideOut'].includes(type)) {
    return fail('No such street order.');
  }

  // Automatically synchronize active bodyguards whenever the gang Boss receives a street order.
  let effectiveIds = [...new Set(personIds)];
  if (!resolvedOpts?.skipEscortSync && effectiveIds.includes(gang.bossId)) {
    for (const guardId of bossEscortIds(w, gangId)) {
      if (guardId !== targetPersonId && !effectiveIds.includes(guardId)) {
        effectiveIds.push(guardId);
      }
    }
  }

  const building = (type === 'enterBuilding' || type === 'hideOut') && buildingId != null ? w.buildings[buildingId] : null;
  if (type === 'enterBuilding') {
    if (!building || building.state === 'destroyed' || building.ownerGangId !== gangId) {
      return fail("Choose one of your gang's buildings.");
    }
    pos = buildingDoor(w, building);
  } else if (type === 'hideOut') {
    if (
      !building ||
      building.state === 'destroyed' ||
      building.cls === 'empty' ||
      building.state === 'empty' ||
      building.fbiClosedWeek != null ||
      building.ownerGangId !== gangId
    ) {
      return fail("Choose an intact gang-owned building or back-room safehouse to hide out in.");
    }
    pos = buildingDoor(w, building);
  } else if (type === 'goTo' || type === 'guard' || type === 'patrol') {
    if (!validPoint(w, pos)) return fail('Choose a place inside the city.');
  } else {
    const target = targetPersonId != null ? w.people[targetPersonId] : null;
    if (!target || ['dead', 'jailed', 'kidnapped'].includes(target.status) || effectiveIds.includes(target.id)) {
      return fail('Choose an available target.');
    }
  }
  const actors = effectiveIds.map((id) => w.people[id]);
  if (!actors.length) return fail('Nobody selected.');
  if (['tail', 'assault', 'kill'].includes(type) && actors.some((a) => a.role === 'accountant' || a.role === 'lawyer')) {
    return fail('The accountant and the lawyer will only go where you send them.');
  }

  const travellingActors: Person[] = [];
  for (const a of actors) {
    cancelSpecialistVisits(w, a.id);
    detachActorFromPlannedOrder(w, a, true);
    delete a.sprintLeg;

    // Instant cover when ordered to hide out inside the building the actor already occupies.
    if (type === 'hideOut' && building && a.buildingId === building.id && !a.inVehicle) {
      if (a.tramTrip) cancelTramTrip(w, a);
      if (a.vehicleKey) alight(w, a);
      a.layingLow = true;
      a.pos = { ...w.lots[building.lotId].center };
      a.streetOrder = {
        type: 'hideOut',
        targetPersonId: null,
        pos: pos ? { ...pos } : null,
        buildingId: building.id,
      };
      clearDestination(a);
      continue;
    }

    leaveStreetBuilding(w, a);
    a.buildingId = null;
    delete a.layingLow;
    const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
    if (car && (!a.inVehicle || car.occupantIds.some((id) => !effectiveIds.includes(id)) || resolvedOpts?.running)) {
      alight(w, a);
    } else if (car) {
      car.returning = false;
    }
    const orderRunning = resolvedOpts?.running !== undefined ? resolvedOpts.running : !!a.runMode;
    a.streetOrder = {
      type,
      targetPersonId,
      pos: pos ? { ...pos } : null,
      buildingId: building?.id ?? null,
      ...(type === 'patrol' ? { patrolOrigin: { ...a.pos }, patrolReturning: false } : {}),
      ...(orderRunning && !a.inVehicle ? { running: true } : {}),
      ...(resolvedOpts?.hitApproach && (type === 'kill' || type === 'assault') ? { hitApproach: resolvedOpts.hitApproach } : {}),
    };
    clearDestination(a);
    travellingActors.push(a);
  }

  const targetPerson = targetPersonId != null ? w.people[targetPersonId] : null;
  const targetDest = ['goTo', 'guard', 'patrol', 'enterBuilding', 'hideOut'].includes(type)
    ? pos
    : targetPerson?.pos ?? null;
  if (targetDest && travellingActors.length) {
    allocateStreetOrderTransport(w, gangId, travellingActors, targetDest, !!resolvedOpts?.running);
    for (const a of travellingActors) {
      if ((a.inVehicle || a.vehicleKey) && a.streetOrder?.running && !a.runMode) {
        delete a.streetOrder.running;
      }
    }
  }
  if ((type === 'tail' || type === 'assault' || type === 'kill') && travellingActors.length) {
    const loadout = allocateWeapons(w), target = w.people[targetPersonId!];
    for (const a of travellingActors) prepareStreetPursuit(w, a, target, streetOrderRange(a, loadout));
  }
  const subject = actors.length === 1 ? actors[0].name : `${actors.length} of your people`;
  const paceVerb = resolvedOpts?.running || actors.every((a) => !!a.runMode) ? 'running' : 'moving';
  const message =
    type === 'goTo'
      ? `${subject}: ${paceVerb} to the selected location.`
      : type === 'guard'
        ? `${subject}: guarding the selected position.`
        : type === 'patrol'
          ? `${subject}: patrolling between the starting point and the selected position.`
          : type === 'enterBuilding'
            ? `${subject}: heading inside ${buildingName(w, building!.id)}.`
            : type === 'hideOut'
              ? travellingActors.length === 0
                ? `${subject}: laying low inside ${buildingName(w, building!.id)}.`
                : `${subject}: going to ground at ${buildingName(w, building!.id)}.`
              : `${subject}: ${type === 'kill' ? 'Kill' : type === 'assault' ? 'Assault' : 'Tail'} ${w.people[targetPersonId!].name}.`;
  addMessage(w, 'waiting', message, actors[0].pos, actors[0].id);
  return ok(message);
}

export function stepBossOutside(w: WorldState, gangId: ID): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang) return fail('No such gang.');
  const boss = w.people[gang.bossId];
  if (!boss || boss.gangId !== gangId || boss.status !== 'active') {
    return fail('Your Boss is unavailable to take the street.');
  }
  const escorts = bossEscortIds(w, gangId).map((id) => w.people[id]).filter(Boolean);
  const currentBuilding = boss.buildingId != null ? w.buildings[boss.buildingId] : null;
  if (!currentBuilding) {
    delete boss.layingLow;
    if (boss.streetOrder?.type === 'hideOut' || boss.streetOrder?.type === 'enterBuilding') {
      boss.streetOrder = null;
    }
    return ok(`${boss.name} is already out on the street.`);
  }
  const door = buildingDoor(w, currentBuilding);
  const lotCenter = w.lots[currentBuilding.lotId]?.center ?? door;
  leaveStreetBuilding(w, boss);
  boss.streetOrder = null;
  clearDestination(boss);
  boss.pos = { ...door };
  for (const guard of escorts) {
    const atSamePremises =
      guard.buildingId === currentBuilding.id ||
      (!guard.inVehicle && (dist(guard.pos, lotCenter) <= 35 || dist(guard.pos, door) <= 25));
    if (guard.buildingId != null) leaveStreetBuilding(w, guard);
    guard.streetOrder = null;
    if (atSamePremises) {
      guard.pos = { ...door };
      clearDestination(guard);
    } else {
      setDestination(w, guard, door);
    }
  }
  const msg = escorts.length
    ? `${boss.name} stepped out onto the street outside ${buildingName(w, currentBuilding.id)} with ${escorts.length} bodyguard${escorts.length === 1 ? '' : 's'}.`
    : `${boss.name} stepped out onto the street outside ${buildingName(w, currentBuilding.id)}.`;
  addMessage(w, 'waiting', msg, door, boss.id);
  return ok(msg);
}

export function setBossLayLow(
  w: WorldState,
  gangId: ID,
  layingLow: boolean,
  buildingId?: ID | null,
): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang) return fail('No such gang.');
  const boss = w.people[gang.bossId];
  if (!boss || boss.gangId !== gangId || boss.status !== 'active') {
    return fail('Your Boss is unavailable.');
  }
  if (!layingLow) {
    delete boss.layingLow;
    for (const guardId of bossEscortIds(w, gangId)) {
      const guard = w.people[guardId];
      if (guard) {
        delete guard.layingLow;
        if (guard.streetOrder?.type === 'hideOut') {
          if (guard.buildingId != null && w.buildings[guard.buildingId]?.isHQ) guard.streetOrder = null;
          else guard.streetOrder.type = 'enterBuilding';
        }
      }
    }
    if (boss.streetOrder?.type === 'hideOut') {
      const site = boss.buildingId != null ? w.buildings[boss.buildingId] : null;
      if (site?.isHQ || site?.typeId === 'office') {
        boss.streetOrder = null;
      } else if (boss.buildingId != null) {
        boss.streetOrder.type = 'enterBuilding';
      } else {
        boss.streetOrder = null;
        clearDestination(boss);
      }
    }
    return ok(`${boss.name} is no longer laying low.`);
  }
  const targetId =
    buildingId ??
    boss.buildingId ??
    nearestOffice(w, gangId, boss.pos)?.id ??
    null;
  if (targetId == null) return fail("Choose one of your gang's buildings to hide out in.");
  return issueStreetOrder(w, gangId, [boss.id], 'hideOut', null, null, targetId);
}

export function attachBossEscort(
  w: WorldState,
  gangId: ID,
  maxBodyguards = 2,
): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang) return fail('No such gang.');
  const boss = w.people[gang.bossId];
  if (!boss || boss.gangId !== gangId || boss.status !== 'active') {
    return fail('Your Boss is unavailable.');
  }
  const targetCount = Math.max(1, Math.min(3, Math.floor(maxBodyguards)));
  const existingIds = bossEscortIds(w, gangId);
  const needed = Math.max(0, targetCount - existingIds.length);
  const bossAnchor =
    boss.buildingId != null && w.buildings[boss.buildingId]
      ? buildingDoor(w, w.buildings[boss.buildingId])
      : boss.pos;

  if (needed > 0) {
    const poolHoods = gang.poolIds
      .map((id) => w.people[id])
      .filter(
        (p): p is Person =>
          !!p &&
          p.gangId === gangId &&
          p.id !== boss.id &&
          !existingIds.includes(p.id) &&
          p.role === 'hood' &&
          p.status === 'active' &&
          p.buildingId == null,
      );
    const idleCrewHoods = gang.teamIds
      .flatMap((tid) => w.teams[tid]?.memberIds ?? [])
      .map((id) => w.people[id])
      .filter(
        (p): p is Person =>
          !!p &&
          p.gangId === gangId &&
          p.id !== boss.id &&
          !existingIds.includes(p.id) &&
          p.role === 'hood' &&
          p.status === 'active' &&
          p.buildingId == null &&
          (p.orderId == null || w.orders[p.orderId]?.state === 'queued' || w.orders[p.orderId]?.type === 'patrol' || w.orders[p.orderId]?.type === 'guardBusiness'),
      );
    const score = (p: Person) => p.skills.firearms * 2 + p.skills.fists - dist(p.pos, bossAnchor) * 0.005;
    poolHoods.sort((a, b) => score(b) - score(a) || a.id - b.id);
    idleCrewHoods.sort((a, b) => score(b) - score(a) || a.id - b.id);
    const recruits = [...poolHoods, ...idleCrewHoods].slice(0, needed);
    for (const guard of recruits) {
      cancelSpecialistVisits(w, guard.id);
      detachActorFromPlannedOrder(w, guard, false);
      guard.escortOfId = boss.id;
      existingIds.push(guard.id);
    }
  }

  if (!existingIds.length) {
    return fail('No available active hoods in the pool or idle crews to escort the Boss.');
  }

  // If the Boss is laying low in a hideout, summon the bodyguards into the hideout;
  // if the Boss is indoors at HQ (not laying low), step outside onto the pavement with the escort ready for orders;
  // if the Boss is already on the street, rally the escort to him (or synchronize his active streetOrder).
  if (boss.buildingId != null && boss.layingLow) {
    issueStreetOrder(w, gangId, existingIds, 'hideOut', null, null, boss.buildingId, { skipEscortSync: true });
    return ok(`${existingIds.length} bodyguard${existingIds.length === 1 ? '' : 's'} assigned to guard ${boss.name} at ${buildingName(w, boss.buildingId)}.`);
  }
  if (boss.buildingId != null) {
    return stepBossOutside(w, gangId);
  }
  if (boss.streetOrder) {
    const so = boss.streetOrder;
    issueStreetOrder(
      w,
      gangId,
      [boss.id, ...existingIds],
      so.type,
      so.targetPersonId,
      so.pos,
      so.buildingId ?? undefined,
      { running: so.running, skipEscortSync: true },
    );
  } else {
    for (const id of existingIds) {
      const guard = w.people[id];
      if (!guard) continue;
      if (guard.buildingId != null) leaveStreetBuilding(w, guard);
      guard.streetOrder = null;
      if (dist(guard.pos, boss.pos) > 4) setDestination(w, guard, boss.pos);
    }
  }
  const msg = `${existingIds.length} armed bodyguard${existingIds.length === 1 ? '' : 's'} now escorting ${boss.name}.`;
  addMessage(w, 'waiting', msg, boss.pos, boss.id);
  return ok(msg);
}

export function dismissBossEscort(w: WorldState, gangId: ID): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang) return fail('No such gang.');
  const guards = peopleList(w).filter((p) => p.gangId === gangId && p.escortOfId != null);
  if (!guards.length) return fail('No bodyguards are currently assigned to the Boss.');
  for (const g of guards) {
    delete g.escortOfId;
    if (g.status === 'active') {
      leaveStreetBuilding(w, g);
      g.streetOrder = null;
      sendHome(w, g);
    }
  }
  return ok(`Dismissed ${guards.length} bodyguard${guards.length === 1 ? '' : 's'} back to duty.`);
}

export function setRunMode(
  w: WorldState,
  gangId: ID,
  personIds: ID[],
  running?: boolean,
  subMinute = 0,
): ApiResult {
  if (!w.gangs[gangId]) return fail('No such gang.');
  const gang = w.gangs[gangId];
  const expanded = personIds.includes(gang.bossId)
    ? [...new Set([...personIds, ...bossEscortIds(w, gangId)])]
    : [...new Set(personIds)];
  const actors = expanded
    .map((id) => w.people[id])
    .filter((p): p is NonNullable<typeof p> => !!p && p.gangId === gangId && p.status === 'active');
  if (!actors.length) return fail('Choose available people from your gang.');

  const apply = (): ApiResult => {
    const nextRunning = running ?? !actors.every((a) => !!(a.runMode || a.streetOrder?.running || a.sprintLeg));
    for (const a of actors) {
      if (nextRunning) {
        a.runMode = true;
        if (a.streetOrder && !a.inVehicle) a.streetOrder.running = true;
      } else {
        delete a.runMode;
        delete a.sprintLeg;
        if (a.streetOrder?.running) delete a.streetOrder.running;
      }
      if (subMinute <= 0 && !isApplyingLiveMovement() && !a.inVehicle && (a.dest || (a.tramTrip && a.tramTrip.phase !== 'riding'))) {
        const target = a.tramTrip ? { ...a.tramTrip.finalDest } : { ...a.dest! };
        setDestination(w, a, target);
      }
    }
    const subject = actors.length === 1 ? actors[0].name : `${actors.length} selected`;
    return ok(`${subject}: ${nextRunning ? 'Run' : 'Walk'} mode.`);
  };

  return subMinute > 0 ? applyLiveMovement(w, subMinute, apply) : apply();
}

export function returnToBase(
  w: WorldState,
  gangId: ID,
  personId: ID,
  opts?: StreetOrderOptions,
): ApiResult {
  const p = w.people[personId];
  if (!p || p.gangId !== gangId) return fail('Not one of yours.');
  if (p.status !== 'active') return fail(`${p.name} is in no position to move.`);
  cancelSpecialistVisits(w, p.id);
  const orderId = p.orderId ?? p.resumeOrderId;
  if (orderId != null) {
    const order = w.orders[orderId];
    if (order?.type === 'guardBusiness') releaseGuardPost(w, p.id);
    if (order) order.assignedIds = order.assignedIds.filter((id) => id !== p.id);
    p.orderId = null;
    delete p.resumeOrderId;
    if (order && !order.assignedIds.length) {
      recoverExportGoods(w, order, false);
      if (order.state !== 'done' && order.state !== 'failed' && order.state !== 'cancelled') {
        finishOrder(w, order, 'Crew recalled to headquarters.');
      }
    }
  } else {
    delete p.resumeOrderId;
  }
  leaveStreetBuilding(w, p);
  delete p.layingLow;
  p.streetOrder = null;
  if (opts?.running) p.sprintLeg = true;
  else if (opts?.running === false) delete p.sprintLeg;
  const office = nearestOffice(w, gangId, p.pos);
  if (!office) return fail('You have no office to return to.');
  const car = p.vehicleKey ? w.vehicleFleet?.[p.vehicleKey] : undefined;
  const escortIds = p.role === 'boss' ? bossEscortIds(w, gangId) : [];
  if (
    car &&
    car.occupantIds.some(
      (id) =>
        id !== p.id &&
        !escortIds.includes(id) &&
        (w.people[id]?.orderId != null || w.people[id]?.streetOrder != null),
    )
  ) {
    alight(w, p);
  }
  sendHome(w, p);
  if (
    p.role === 'boss' &&
    !p.dest &&
    !p.inVehicle &&
    !p.vehicleKey &&
    dist(p.pos, buildingDoor(w, office)) <= 3
  ) {
    p.buildingId = office.id;
    p.pos = { ...w.lots[office.lotId].center };
    clearDestination(p);
  }
  if (!opts?.skipEscortSync && p.role === 'boss') {
    for (const guardId of escortIds) {
      returnToBase(w, gangId, guardId, { ...opts, skipEscortSync: true });
    }
  }
  return ok(`${p.name} is ${opts?.running || p.runMode ? 'running' : 'heading'} back to base.`);
}

export function leaveVehicle(w: WorldState, gangId: ID, personId: ID): ApiResult {
  const p = w.people[personId];
  if (!p || p.gangId !== gangId) return fail('Not one of yours.');
  if (!p.inVehicle) return fail(`${p.name} is already on foot.`);
  alight(w, p);
  if (p.orderId != null) clearDestination(p);
  else if (p.dest) setDestination(w, p, p.dest);
  if (p.role === 'boss') {
    for (const guardId of bossEscortIds(w, gangId)) {
      const guard = w.people[guardId];
      if (guard?.inVehicle) {
        alight(w, guard);
        if (guard.dest) setDestination(w, guard, guard.dest);
      }
    }
  }
  return ok(`${p.name} is out of the car.`);
}

export function clearStreetOrder(w: WorldState, personIds: ID[]): ApiResult {
  const expanded = [...personIds];
  for (const id of personIds) {
    const p = w.people[id];
    if (p?.role === 'boss' && p.gangId != null) {
      for (const guardId of bossEscortIds(w, p.gangId)) {
        if (!expanded.includes(guardId)) expanded.push(guardId);
      }
    }
  }
  const clearedSet = new Set(expanded);
  for (const id of expanded) {
    const p = w.people[id];
    if (!p?.streetOrder && !p?.layingLow) continue;
    const wasPickup = p.streetOrder?.type === 'pickUp';
    leaveStreetBuilding(w, p);
    delete p.layingLow;
    if (p.tramTrip) cancelTramTrip(w, p);
    delete p.sprintLeg;
    p.streetOrder = null;
    clearDestination(p);
    if (wasPickup) {
      const pickupCar = p.vehicleKey ? w.vehicleFleet?.[p.vehicleKey] : undefined;
      if (pickupCar) {
        for (const occId of pickupCar.occupantIds) {
          const occ = w.people[occId];
          if (occ?.streetOrder?.type === 'pickUp') {
            occ.streetOrder = null;
            clearDestination(occ);
          }
        }
        syncVehicle(w, pickupCar);
      }
      continue;
    }
    const car = p.vehicleKey ? w.vehicleFleet?.[p.vehicleKey] : undefined;
    const wasSeatedDriver = car?.driverId === p.id && p.inVehicle;
    if (p.vehicleKey || p.inVehicle) alight(w, p);
    if (wasSeatedDriver && car) {
      for (const other of [...car.occupantIds].map((o) => w.people[o]).filter(Boolean)) {
        if (!clearedSet.has(other.id) && other.streetOrder) {
          alight(w, other);
          if (other.streetOrder.pos && ['goTo', 'guard', 'patrol'].includes(other.streetOrder.type)) {
            setDestination(w, other, other.streetOrder.pos);
          } else if (
            (other.streetOrder.type === 'enterBuilding' || other.streetOrder.type === 'hideOut') &&
            other.streetOrder.buildingId != null &&
            w.buildings[other.streetOrder.buildingId]
          ) {
            setDestination(w, other, buildingDoor(w, w.buildings[other.streetOrder.buildingId]));
          }
        }
      }
    }
  }
  return ok();
}

/**
 * Locate a friendly non-staff `w.vehicleFleet` car clicked on the map — either via
 * an occupant `personId` seated in the car or by ground distance (`<= maxDist`) to
 * an occupied or empty parked gang vehicle.
 */
export function findGangVehicleAtPoint(
  w: WorldState,
  gangId: ID,
  point: Vec2 | null,
  personId: ID | null = null,
  maxDist = 6,
): string | null {
  if (personId != null) {
    const clicked = w.people[personId];
    if (clicked && clicked.gangId === gangId && clicked.vehicleKey) {
      const car = w.vehicleFleet?.[clicked.vehicleKey];
      if (car && car.gangId === gangId && car.staffId == null) {
        return clicked.vehicleKey;
      }
    }
  }
  if (!point) return null;
  let bestKey: string | null = null;
  let bestDist = maxDist;
  for (const [key, car] of Object.entries(w.vehicleFleet ?? {})) {
    if (car.gangId !== gangId || car.staffId != null) continue;
    const d = dist(car.pos, point);
    if (d <= bestDist) {
      bestDist = d;
      bestKey = key;
    }
  }
  return bestKey;
}

/**
 * Order one or more on-foot gang members to walk/sprint to a friendly gang car
 * (occupied with open seats, or empty parked on the street) and climb inside.
 */
export function orderBoardVehicle(
  w: WorldState,
  gangId: ID,
  personIds: ID[],
  vehicleKey: string,
  opts?: StreetOrderOptions,
): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang) return fail('No such gang.');
  const car = w.vehicleFleet?.[vehicleKey];
  if (!car || car.gangId !== gangId) {
    return fail("Choose one of your gang's vehicles.");
  }

  let effectiveIds = [...new Set(personIds)];
  if (!opts?.skipEscortSync && effectiveIds.includes(gang.bossId)) {
    for (const guardId of bossEscortIds(w, gangId)) {
      if (!effectiveIds.includes(guardId)) effectiveIds.push(guardId);
    }
  }

  if (car.staffId != null && !effectiveIds.some((id) => id === car.staffId && w.people[id]?.gangId === gangId)) {
    return fail("Choose one of your gang's vehicles.");
  }

  const seatedCount = car.occupantIds.filter((id) => !!w.people[id]?.inVehicle).length;
  const freeSeats = VEHICLES[car.kind].capacity - seatedCount;
  if (freeSeats <= 0 && !effectiveIds.some((id) => w.people[id]?.inVehicle && w.people[id]?.vehicleKey === vehicleKey)) {
    return fail(`That ${VEHICLES[car.kind].name} has no empty seats (${VEHICLES[car.kind].capacity}/${VEHICLES[car.kind].capacity}).`);
  }

  const candidates = effectiveIds
    .map((id) => w.people[id])
    .filter(
      (p): p is Person =>
        !!p &&
        p.gangId === gangId &&
        p.status === 'active' &&
        canPersonBoardVehicle(w, p, vehicleKey) &&
        !(p.inVehicle && p.vehicleKey === vehicleKey),
    );
  if (!candidates.length) {
    return fail('Already aboard that vehicle.');
  }

  const chosen = candidates.slice(0, freeSeats);
  let boardedNow = 0;
  for (const a of chosen) {
    cancelSpecialistVisits(w, a.id);
    detachActorFromPlannedOrder(w, a, true);
    if (a.tramTrip) cancelTramTrip(w, a);
    leaveStreetBuilding(w, a);
    a.buildingId = null;
    delete a.layingLow;
    delete a.sprintLeg;
    if (a.vehicleKey && a.vehicleKey !== vehicleKey) {
      alight(w, a);
    }

    if ((withinBoardingReach(w, a.pos, car.pos) || dist(a.pos, car.pos) <= Math.max(7.2, boardingReachM(w))) && boardPersonIntoVehicle(w, a, vehicleKey)) {
      boardedNow++;
      continue;
    }

    // If the car already has a driver aboard and is > 28m away (or actively driving off),
    // coordinate a kerbside pickup so the car doesn't outrun the footman across town!
    const activeDriver = car.driverId != null ? w.people[car.driverId] : null;
    if (
      chosen.length === 1 &&
      activeDriver &&
      activeDriver.inVehicle &&
      !car.cargo &&
      dist(a.pos, car.pos) > 30
    ) {
      return orderVehiclePickup(w, gangId, vehicleKey, a.id);
    }
    if (
      activeDriver &&
      activeDriver.inVehicle &&
      activeDriver.streetOrder?.type !== 'pickUp' &&
      dist(a.pos, car.pos) <= 30 &&
      (activeDriver.orderId == null || w.orders[activeDriver.orderId]?.type !== 'driveBy')
    ) {
      clearDestination(activeDriver);
      syncVehicle(w, car);
    }

    const orderRunning = opts?.running !== undefined ? opts.running : !!a.runMode;
    const approach = onRoad(w, car.pos) ? pavementBeside(w, car.pos) : { ...car.pos };
    a.streetOrder = {
      type: 'boardVehicle',
      targetPersonId: null,
      pos: approach,
      targetVehicleKey: vehicleKey,
      ...(orderRunning ? { running: true } : {}),
    };
    setDestination(w, a, approach);
  }

  const subject = chosen.length === 1 ? chosen[0].name : `${chosen.length} of your people`;
  const carName = VEHICLES[car.kind].name;
  const msg =
    boardedNow === chosen.length
      ? `${subject} climbed into the ${carName}.`
      : `${subject}: heading to board the ${carName}.`;
  addMessage(w, 'waiting', msg, car.pos, chosen[0].id);
  return ok(msg);
}

/**
 * Order an occupied friendly gang vehicle to drive over to an on-foot gang member,
 * stop at the kerb without current riders stepping out, pull the ally aboard,
 * and resume any paused crew mission.
 */
export function orderVehiclePickup(
  w: WorldState,
  gangId: ID,
  vehicleKey: string,
  passengerId: ID,
): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang) return fail('No such gang.');
  const car = w.vehicleFleet?.[vehicleKey];
  if (!car || car.gangId !== gangId || car.staffId != null) {
    return fail("Choose one of your gang's vehicles.");
  }
  if (car.cargo) {
    return fail('That truck is hauling cargo right now.');
  }
  const passenger = w.people[passengerId];
  if (
    !passenger ||
    passenger.gangId !== gangId ||
    passenger.status !== 'active' ||
    passenger.role === 'accountant' ||
    passenger.role === 'lawyer'
  ) {
    return fail('Choose an active gang member on foot to pick up.');
  }
  if (passenger.inVehicle && passenger.vehicleKey === vehicleKey) {
    return ok(`${passenger.name} is already in that ${VEHICLES[car.kind].name}.`);
  }

  const seatedIds = car.occupantIds.filter((id) => !!w.people[id]?.inVehicle);
  if (seatedIds.length >= VEHICLES[car.kind].capacity) {
    return fail(`That ${VEHICLES[car.kind].name} is already full (${VEHICLES[car.kind].capacity}/${VEHICLES[car.kind].capacity}).`);
  }

  // Empty parked car has nobody at the wheel to drive over — send the footman to board it directly.
  if (!seatedIds.length) {
    return orderBoardVehicle(w, gangId, [passenger.id], vehicleKey);
  }

  // Already right beside the car: pull them straight in!
  if (passenger.buildingId == null && (withinBoardingReach(w, passenger.pos, car.pos) || dist(passenger.pos, car.pos) <= Math.max(7.2, boardingReachM(w)))) {
    cancelSpecialistVisits(w, passenger.id);
    detachActorFromPlannedOrder(w, passenger, true);
    if (passenger.tramTrip) cancelTramTrip(w, passenger);
    if (boardPersonIntoVehicle(w, passenger, vehicleKey)) {
      const msg = `${passenger.name} climbed into the ${VEHICLES[car.kind].name}.`;
      addMessage(w, 'waiting', msg, car.pos, passenger.id);
      return ok(msg);
    }
  }

  // Prepare the passenger to meet the pickup car at its kerbside pull-up spot (not chase its old position!).
  cancelSpecialistVisits(w, passenger.id);
  detachActorFromPlannedOrder(w, passenger, true);
  if (passenger.tramTrip) cancelTramTrip(w, passenger);
  if (passenger.vehicleKey && passenger.vehicleKey !== vehicleKey) alight(w, passenger);
  if (passenger.buildingId != null) leaveStreetBuilding(w, passenger);
  passenger.buildingId = null;
  delete passenger.layingLow;
  delete passenger.sprintLeg;

  // Keep ALL seated riders inside the car and route the driver to the passenger's position first
  // so `driver.dest` gives the exact road kerb point where the car will pull up.
  car.returning = false;
  car.boarding = false;
  delete car.boardAfter;
  const driver = car.driverId != null ? w.people[car.driverId] : w.people[seatedIds[0]];
  if (!driver) return fail('Nobody is at the wheel of that car.');
  car.driverId = driver.id;

  for (const id of seatedIds) {
    const rider = w.people[id];
    if (!rider) continue;
    detachActorFromPlannedOrder(w, rider, true);
  }
  setDestination(w, driver, passenger.pos);
  const pullUpRoadSpot = driver.dest ? { ...driver.dest } : { ...car.pos };
  const pullUpKerb = onRoad(w, pullUpRoadSpot) ? pavementBeside(w, pullUpRoadSpot) : { ...pullUpRoadSpot };

  for (const id of seatedIds) {
    const rider = w.people[id];
    if (!rider) continue;
    rider.streetOrder = {
      type: 'pickUp',
      targetPersonId: passenger.id,
      pos: { ...pullUpKerb },
      targetVehicleKey: vehicleKey,
    };
  }
  syncVehicle(w, car);

  passenger.streetOrder = {
    type: 'boardVehicle',
    targetPersonId: null,
    pos: { ...pullUpKerb },
    targetVehicleKey: vehicleKey,
  };
  if (dist(passenger.pos, pullUpKerb) > 2.5) {
    setDestination(w, passenger, pullUpKerb);
  } else {
    clearDestination(passenger);
  }

  const msg = `${VEHICLES[car.kind].name} is heading to pick up ${passenger.name}.`;
  addMessage(w, 'waiting', msg, car.pos, driver.id);
  return ok(msg);
}

/**
 * One-click helper for a stranded on-foot gang member: summons the nearest occupied
 * gang vehicle with an open seat to drive over and pick them up (or directs them to
 * a nearby parked empty gang car if one is standing close by).
 */
export function callNearestVehiclePickup(
  w: WorldState,
  gangId: ID,
  personIds: ID[],
): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang) return fail('No such gang.');
  const footmen = [...new Set(personIds)]
    .map((id) => w.people[id])
    .filter(
      (p): p is Person =>
        !!p &&
        p.gangId === gangId &&
        p.status === 'active' &&
        !p.inVehicle &&
        p.role !== 'accountant' &&
        p.role !== 'lawyer',
    );
  if (!footmen.length) return fail('Select a gang member on foot first.');
  const target = footmen[0];
  const anchor =
    target.buildingId != null && w.buildings[target.buildingId]
      ? buildingDoor(w, w.buildings[target.buildingId])
      : target.pos;

  const occupiedCandidates = Object.entries(w.vehicleFleet ?? [])
    .filter(([, car]) => {
      if (car.gangId !== gangId || car.staffId != null || car.cargo) return false;
      const seated = car.occupantIds.filter((id) => !!w.people[id]?.inVehicle);
      return seated.length > 0 && seated.length < VEHICLES[car.kind].capacity;
    })
    .sort(
      ([, a], [, b]) =>
        Number(b.teamId != null && b.teamId === target.teamId) -
          Number(a.teamId != null && a.teamId === target.teamId) ||
        dist(a.pos, anchor) - dist(b.pos, anchor),
    );

  if (occupiedCandidates.length) {
    return orderVehiclePickup(w, gangId, occupiedCandidates[0][0], target.id);
  }

  const parkedCandidates = Object.entries(w.vehicleFleet ?? [])
    .filter(([, car]) => {
      if (car.gangId !== gangId || car.staffId != null || car.cargo || car.orderId != null) return false;
      return car.occupantIds.length === 0;
    })
    .sort(([, a], [, b]) => dist(a.pos, anchor) - dist(b.pos, anchor));

  if (parkedCandidates.length) {
    return orderBoardVehicle(w, gangId, footmen.map((p) => p.id), parkedCandidates[0][0]);
  }

  return fail('No gang car with an open seat is out on the streets right now.');
}
