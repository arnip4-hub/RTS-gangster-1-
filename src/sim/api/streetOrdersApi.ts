import { addMessage } from '../events';
import { nearestOffice, releaseGuardPost } from '../execution';
import { recoverExportGoods } from '../exportGoods';
import { clearDestination, setDestination } from '../movement';
import { cancelSpecialistVisits } from '../specialistJobs';
import { leaveStreetBuilding } from '../streetBuilding';
import { prepareStreetPursuit, streetOrderRange } from '../streetPursuit';
import { cancelTramTrip } from '../tramCommute';
import { alight, sendHome } from '../transport';
import type { ID, Vec2, WorldState } from '../types';
import { allocateWeapons } from '../weapons';
import { buildingDoor, buildingName } from '../world';
import { fail, ok, validPoint, type ApiResult } from './types';

export type StreetOrderType = 'kill' | 'assault' | 'tail' | 'goTo' | 'guard' | 'patrol' | 'enterBuilding';

export function issueStreetOrder(
  w: WorldState,
  gangId: ID,
  personIds: ID[],
  type: StreetOrderType,
  targetPersonId: ID | null,
  pos: Vec2 | null,
  buildingId?: ID | null,
): ApiResult {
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
    const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
    if (car && (!a.inVehicle || car.occupantIds.some(id => !personIds.includes(id)))) alight(w, a);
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
    a.streetOrder = {
      type, targetPersonId, pos: pos ? { ...pos } : null,
      buildingId: building?.id ?? null,
      ...(type === 'patrol' ? { patrolOrigin: { ...a.pos }, patrolReturning: false } : {}),
    };
    clearDestination(a);
    if (['goTo', 'guard', 'patrol', 'enterBuilding'].includes(type) && pos) setDestination(w, a, pos);
  }
  if (type === 'tail' || type === 'assault' || type === 'kill') {
    const loadout = allocateWeapons(w), target = w.people[targetPersonId!];
    for (const a of actors) prepareStreetPursuit(w, a, target, streetOrderRange(a, loadout));
  }
  const subject = actors.length === 1 ? actors[0].name : `${actors.length} of your people`;
  const message = type === 'goTo' ? `${subject}: moving to the selected location.` :
    type === 'guard' ? `${subject}: guarding the selected position.` :
    type === 'patrol' ? `${subject}: patrolling between the starting point and the selected position.` :
    type === 'enterBuilding' ? `${subject}: heading inside ${buildingName(w, building!.id)}.` :
    `${subject}: ${type === 'kill' ? 'Kill' : type === 'assault' ? 'Assault' : 'Tail'} ${w.people[targetPersonId!].name}.`;
  addMessage(w, 'waiting', message, actors[0].pos, actors[0].id);
  return ok(message);
}

export function returnToBase(w: WorldState, gangId: ID, personId: ID): ApiResult {
  const p = w.people[personId];
  if (!p || p.gangId !== gangId) return fail('Not one of yours.');
  if (p.status !== 'active') return fail(`${p.name} is in no position to move.`);
  cancelSpecialistVisits(w, p.id);
  const orderId = p.orderId ?? p.resumeOrderId;
  if (orderId != null) {
    const order = w.orders[orderId];
    if (order?.type === 'guardBusiness') releaseGuardPost(w, p.id);
    if (order) order.assignedIds = order.assignedIds.filter((id) => id !== p.id);
    if (order && !order.assignedIds.length) recoverExportGoods(w, order, false);
    p.orderId = null;
  }
  delete p.resumeOrderId;
  leaveStreetBuilding(w, p);
  p.streetOrder = null;
  const office = nearestOffice(w, gangId, p.pos);
  if (!office) return fail('You have no office to return to.');
  const car = p.vehicleKey ? w.vehicleFleet?.[p.vehicleKey] : undefined;
  if (car && car.occupantIds.some(id => id !== p.id && (w.people[id]?.orderId != null || w.people[id]?.streetOrder != null))) alight(w, p);
  sendHome(w, p);
  return ok(`${p.name} is heading back to base.`);
}

export function leaveVehicle(w: WorldState, gangId: ID, personId: ID): ApiResult {
  const p = w.people[personId];
  if (!p || p.gangId !== gangId) return fail('Not one of yours.');
  if (!p.inVehicle) return fail(`${p.name} is already on foot.`);
  alight(w, p);
  if (p.dest) setDestination(w, p, p.dest);
  return ok(`${p.name} is out of the car.`);
}

export function clearStreetOrder(w: WorldState, personIds: ID[]): ApiResult {
  for (const id of personIds) {
    const p = w.people[id];
    if (!p?.streetOrder) continue;
    leaveStreetBuilding(w, p);
    if (p.tramTrip) cancelTramTrip(w, p);
    p.streetOrder = null;
    clearDestination(p);
    const car = p.inVehicle && p.vehicleKey ? w.vehicleFleet?.[p.vehicleKey] : undefined;
    if (car?.driverId === p.id) for (const other of car.occupantIds.map(o => w.people[o]).filter(Boolean))
      if (other.id !== p.id && other.streetOrder) {
        alight(w, other);
        if (other.streetOrder.pos && ['goTo', 'guard', 'patrol'].includes(other.streetOrder.type)) {
          setDestination(w, other, other.streetOrder.pos);
        } else if (other.streetOrder.type === 'enterBuilding' && other.streetOrder.buildingId != null && w.buildings[other.streetOrder.buildingId]) {
          setDestination(w, other, buildingDoor(w, w.buildings[other.streetOrder.buildingId]));
        }
      }
  }
  return ok();
}
