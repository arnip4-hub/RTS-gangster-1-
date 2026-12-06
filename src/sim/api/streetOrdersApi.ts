import { addMessage } from '../events';
import { finishOrder, nearestOffice, releaseGuardPost } from '../execution';
import { recoverExportGoods } from '../exportGoods';
import { clearDestination, applyLiveMovement, isApplyingLiveMovement, setDestination } from '../movement';
import { cancelSpecialistVisits } from '../specialistJobs';
import { leaveStreetBuilding } from '../streetBuilding';
import { prepareStreetPursuit, streetOrderRange } from '../streetPursuit';
import { cancelTramTrip } from '../tramCommute';
import { alight, allocateStreetOrderTransport, sendHome } from '../transport';
import type { ID, Vec2, WorldState } from '../types';
import { allocateWeapons } from '../weapons';
import { buildingDoor, buildingName } from '../world';
import { fail, ok, validPoint, type ApiResult } from './types';

export type StreetOrderType = 'kill' | 'assault' | 'tail' | 'goTo' | 'guard' | 'patrol' | 'enterBuilding';

export interface StreetOrderOptions {
  running?: boolean;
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
  if (!w.gangs[gangId] || personIds.some((id) => !w.people[id] || w.people[id].gangId !== gangId || w.people[id].status !== 'active')) {
    return fail('Choose available people from your gang.');
  }
  if (!['goTo', 'guard', 'patrol', 'tail', 'assault', 'kill', 'enterBuilding'].includes(type)) return fail('No such street order.');
  const building = type === 'enterBuilding' && buildingId != null ? w.buildings[buildingId] : null;
  if (type === 'enterBuilding') {
    if (!building || building.state === 'destroyed' || building.ownerGangId !== gangId) return fail('Choose one of your gang\'s buildings.');
    pos = buildingDoor(w, building);
  } else if (type === 'goTo' || type === 'guard' || type === 'patrol') {
    if (!validPoint(w, pos)) return fail('Choose a place inside the city.');
  } else {
    const target = targetPersonId != null ? w.people[targetPersonId] : null;
    if (!target || ['dead', 'jailed', 'kidnapped'].includes(target.status) || personIds.includes(target.id)) return fail('Choose an available target.');
  }
  const actors = [...new Set(personIds)].map((id) => w.people[id]);
  if (!actors.length) return fail('Nobody selected.');
  if (['tail', 'assault', 'kill'].includes(type) && actors.some((a) => a.role === 'accountant' || a.role === 'lawyer')) {
    return fail('The accountant and the lawyer will only go where you send them.');
  }

  for (const a of actors) {
    leaveStreetBuilding(w, a);
    a.buildingId = null;
    delete a.sprintLeg;
    const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
    if (car && (!a.inVehicle || car.occupantIds.some(id => !personIds.includes(id)) || resolvedOpts?.running)) alight(w, a);
    else if (car) car.returning = false;
    cancelSpecialistVisits(w, a.id);
    if (a.orderId != null) {
      const order = w.orders[a.orderId];
      if (order?.type === 'guardBusiness') releaseGuardPost(w, a.id);
      if (order && !order.exportDelivery && !order.raidDelivery) a.resumeOrderId = order.id;
      else if (order) {
        order.assignedIds = order.assignedIds.filter((id) => id !== a.id);
        if (!order.assignedIds.length) recoverExportGoods(w, order, false);
      }
      a.orderId = null;
    }
    const orderRunning = resolvedOpts?.running !== undefined ? resolvedOpts.running : !!a.runMode;
    a.streetOrder = {
      type, targetPersonId, pos: pos ? { ...pos } : null,
      buildingId: building?.id ?? null,
      ...(type === 'patrol' ? { patrolOrigin: { ...a.pos }, patrolReturning: false } : {}),
      ...(orderRunning && !a.inVehicle ? { running: true } : {}),
    };
    clearDestination(a);
  }
  const targetPerson = targetPersonId != null ? w.people[targetPersonId] : null;
  const targetDest = ['goTo', 'guard', 'patrol', 'enterBuilding'].includes(type) ? pos : targetPerson?.pos ?? null;
  if (targetDest) {
    allocateStreetOrderTransport(w, gangId, actors, targetDest, !!resolvedOpts?.running);
    for (const a of actors) {
      if ((a.inVehicle || a.vehicleKey) && a.streetOrder?.running && !a.runMode) {
        delete a.streetOrder.running;
      }
    }
  }
  if (type === 'tail' || type === 'assault' || type === 'kill') {
    const loadout = allocateWeapons(w), target = w.people[targetPersonId!];
    for (const a of actors) prepareStreetPursuit(w, a, target, streetOrderRange(a, loadout));
  }
  const subject = actors.length === 1 ? actors[0].name : `${actors.length} of your people`;
  const paceVerb = resolvedOpts?.running || actors.every((a) => !!a.runMode) ? 'running' : 'moving';
  const message = type === 'goTo' ? `${subject}: ${paceVerb} to the selected location.` :
    type === 'guard' ? `${subject}: guarding the selected position.` :
    type === 'patrol' ? `${subject}: patrolling between the starting point and the selected position.` :
    type === 'enterBuilding' ? `${subject}: heading inside ${buildingName(w, building!.id)}.` :
    `${subject}: ${type === 'kill' ? 'Kill' : type === 'assault' ? 'Assault' : 'Tail'} ${w.people[targetPersonId!].name}.`;
  addMessage(w, 'waiting', message, actors[0].pos, actors[0].id);
  return ok(message);
}

export function setRunMode(
  w: WorldState,
  gangId: ID,
  personIds: ID[],
  running?: boolean,
  subMinute = 0,
): ApiResult {
  if (!w.gangs[gangId]) return fail('No such gang.');
  const actors = [...new Set(personIds)]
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
      // Refresh on-foot tram/route choice when called outside `applyLiveMovement`;
      // when `applyLiveMovement` wraps this command, it re-routes from `old.visible`.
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
  p.streetOrder = null;
  if (opts?.running) p.sprintLeg = true;
  else if (opts?.running === false) delete p.sprintLeg;
  const office = nearestOffice(w, gangId, p.pos);
  if (!office) return fail('You have no office to return to.');
  const car = p.vehicleKey ? w.vehicleFleet?.[p.vehicleKey] : undefined;
  if (car && car.occupantIds.some(id => id !== p.id && (w.people[id]?.orderId != null || w.people[id]?.streetOrder != null))) alight(w, p);
  sendHome(w, p);
  return ok(`${p.name} is ${opts?.running || p.runMode ? 'running' : 'heading'} back to base.`);
}

export function leaveVehicle(w: WorldState, gangId: ID, personId: ID): ApiResult {
  const p = w.people[personId];
  if (!p || p.gangId !== gangId) return fail('Not one of yours.');
  if (!p.inVehicle) return fail(`${p.name} is already on foot.`);
  alight(w, p);
  if (p.orderId != null) clearDestination(p);
  else if (p.dest) setDestination(w, p, p.dest);
  return ok(`${p.name} is out of the car.`);
}

export function clearStreetOrder(w: WorldState, personIds: ID[]): ApiResult {
  const clearedSet = new Set(personIds);
  for (const id of personIds) {
    const p = w.people[id];
    if (!p?.streetOrder) continue;
    leaveStreetBuilding(w, p);
    if (p.tramTrip) cancelTramTrip(w, p);
    delete p.sprintLeg;
    p.streetOrder = null;
    clearDestination(p);
    const car = p.vehicleKey ? w.vehicleFleet?.[p.vehicleKey] : undefined;
    const wasSeatedDriver = car?.driverId === p.id && p.inVehicle;
    if (p.vehicleKey || p.inVehicle) alight(w, p);
    if (wasSeatedDriver && car) {
      for (const other of [...car.occupantIds].map(o => w.people[o]).filter(Boolean)) {
        if (!clearedSet.has(other.id) && other.streetOrder) {
          alight(w, other);
          if (other.streetOrder.pos && ['goTo', 'guard', 'patrol'].includes(other.streetOrder.type)) {
            setDestination(w, other, other.streetOrder.pos);
          } else if (other.streetOrder.type === 'enterBuilding' && other.streetOrder.buildingId != null && w.buildings[other.streetOrder.buildingId]) {
            setDestination(w, other, buildingDoor(w, w.buildings[other.streetOrder.buildingId]));
          }
        }
      }
    }
  }
  return ok();
}
