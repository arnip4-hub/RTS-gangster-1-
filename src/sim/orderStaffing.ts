import { personHasActiveWarrant } from './caseEvidence';
import { ORDERS, VEHICLES } from './constants';
import type { ID, Order, Person, Team, Vec2, WorldState } from './types';
import { allBuildings, buildingDoor, dist, skillAvg } from './world';
import { orderSkill } from './orderSkills';
import { allocateWeapons, type Loadout } from './weapons';

/** Explosives do not unlock firearm alternatives. */
export function crewHasFirearm(team: Team | null | undefined): boolean {
  return !!team && Object.entries(team.weapons).some(([weapon, count]) => weapon !== 'explosives' && count > 0);
}

/** Passenger car seats (`coupe`, `speedster`, `touringSedan`, `armoredLimo`, `panelVan`) available on a crew's roster for a Drive-By. */
export function crewDriveBySeatCapacity(team: Team | null | undefined): number {
  if (!team) return 0;
  return (
    (team.vehicles.coupe ?? 0) * VEHICLES.coupe.capacity +
    (team.vehicles.speedster ?? 0) * VEHICLES.speedster.capacity +
    (team.vehicles.touringSedan ?? 0) * VEHICLES.touringSedan.capacity +
    (team.vehicles.armoredLimo ?? 0) * VEHICLES.armoredLimo.capacity +
    (team.vehicles.panelVan ?? 0) * VEHICLES.panelVan.capacity
  );
}

export function crewCanDriveBy(team: Team | null | undefined): boolean {
  return crewDriveBySeatCapacity(team) > 0 && crewHasFirearm(team);
}

/** Finite reservations, including guns already held by busy or priority hoods. */
export function crewWeaponLoadout(w: WorldState, team: Team | null | undefined): Loadout {
  return team ? allocateWeapons(w, crewPeople(w, team)) : new Map();
}

export function crewPeople(w: WorldState, team: Team): Person[] {
  return [...new Set([team.lieutenantId, ...team.memberIds])].map(id => w.people[id])
    .filter((p): p is Person => !!p && p.gangId === team.gangId && p.teamId === team.id &&
      (p.id === team.lieutenantId ? p.role === 'lieutenant' : p.role === 'hood'));
}

/**
 * Active crew members eligible for group selection (`selectTeam`, `1–8` hotkeys, `All` button):
 * excludes members with active arrest warrants whenever at least one clean crewmate is active,
 * falling back to all active crew members only when the entire crew is wanted.
 */
export function selectableCrewMemberIds(w: WorldState, gangId: ID, team: Team): ID[] {
  const activeIds = [team.lieutenantId, ...team.memberIds].filter((id) => {
    const p = w.people[id];
    return !!p && p.gangId === gangId && p.status === 'active';
  });
  const cleanIds = activeIds.filter((id) => !personHasActiveWarrant(w, id));
  return cleanIds.length > 0 ? cleanIds : activeIds;
}

/** Current jobs and return journeys can finish before a queued job begins.
 *  Crew members resting inside HQ or an owned non-managed premise (not locked as `managerId`)
 *  are ready to step out the front door and take orders. */
export function readyForPlanning(w: WorldState, p: Person): boolean {
  if (p.status !== 'active' || p.burningEscape?.week === w.week) return false;
  if (p.buildingId == null) return true;
  const site = w.buildings[p.buildingId];
  if (!site || site.managerId === p.id) return false;
  return site.ownerGangId === p.gangId;
}

/** True when a live street order is solely walking/driving back to (or resting inside) one of the gang's own buildings. */
export function isHomeboundStreetOrder(w: WorldState, p: Person): boolean {
  const so = p.streetOrder;
  if (!so || p.gangId == null) return false;
  if (so.type === 'enterBuilding') {
    const b = so.buildingId != null ? w.buildings[so.buildingId] : null;
    return (
      !!b &&
      b.ownerGangId === p.gangId &&
      b.state !== 'destroyed' &&
      b.managerId !== p.id &&
      (b.typeId === 'office' || b.isHQ || p.buildingId === b.id)
    );
  }
  if (so.type === 'goTo' && so.pos) {
    return allBuildings(w).some(
      b => b.ownerGangId === p.gangId && (b.isHQ || b.typeId === 'office') && b.state !== 'destroyed' && dist(buildingDoor(w, b), so.pos!) <= 18,
    );
  }
  return false;
}

/** Free to be sent on a job during the week. As in the original, a man who
 * has finished one job goes straight on to the next: one only walking (or
 * driving an empty car) back to the office is turned round where he is,
 * rather than made to get home first while the rest of the week's orders wait. */
export function freeForDispatch(w: WorldState, p: Person): boolean {
  const homebound = isHomeboundStreetOrder(w, p);
  if (p.orderId != null || p.resumeOrderId != null || (p.streetOrder && !homebound)) return false;
  if (p.emergencyResponse || p.shockReaction) return false;
  const car = p.vehicleKey ? w.vehicleFleet?.[p.vehicleKey] : undefined;
  if (p.vehicleKey && !car) return true;
  // Still bringing goods home, or unloading them: that journey is finished first.
  return !car || ((car.returning || homebound) && !car.cargo && !car.unloading && car.orderId == null);
}

export function orderStaffing(
  w: WorldState,
  team: Team,
  order: Pick<Order, 'type' | 'opts'> & Partial<Pick<Order, 'targetBuildingIds' | 'targetPos'>>,
  planning = false,
) {
  const members = crewPeople(w, team).filter(p => p.status !== 'dead');
  const preferredId = order.opts.preferredHoodId ?? null;
  const preferred = preferredId == null ? null : members.find(p => p.id === preferredId);
  const eligibleMembers = members.filter(
    p => p.id === preferredId || !personHasActiveWarrant(w, p.id),
  );
  const warrantedCount = members.length - eligibleMembers.length;
  const available = eligibleMembers.filter(
    p => readyForPlanning(w, p) && (planning || freeForDispatch(w, p)),
  );
  const want = Math.max(1, order.opts.manpower);
  let reason: string | null = null, impossible = false;
  if (preferredId != null && !preferred) {
    reason = 'The preferred person is no longer available in this crew.'; impossible = true;
  } else if (members.length < want) {
    reason = `This order needs ${want} people, but only ${members.length} remain in the crew.`; impossible = true;
  } else if (eligibleMembers.length < want) {
    impossible = true;
    reason =
      eligibleMembers.length === 0
        ? 'Everyone in this crew has an active arrest warrant and is laying low.'
        : `This order needs ${want} people, but ${warrantedCount} in the crew ${warrantedCount === 1 ? 'has an arrest warrant and is' : 'have arrest warrants and are'} laying low (${eligibleMembers.length} clean available).`;
  } else if (preferred && !available.includes(preferred)) {
    reason = `${preferred.name} is ${planning ? 'unavailable' : 'not free yet'}; this order needs that person.`;
  } else if (available.length < want) {
    reason = `This order needs ${want} people; ${available.length} ${available.length === 1 ? 'is' : 'are'} ${planning ? 'available' : 'free'}.`;
    // Say what is keeping the others, so a queued order is not a mystery.
    if (!planning) {
      const busy = eligibleMembers.filter(p => !available.includes(p));
      const working = busy.filter(p => p.status === 'active' && (p.orderId != null || p.resumeOrderId != null || p.streetOrder)).length;
      const away = busy.filter(p => p.status !== 'active' || p.buildingId != null).length;
      const parts = [working ? `${working} still on an earlier order` : '', away ? `${away} out of action or running a business` : ''].filter(Boolean);
      if (parts.length) reason += ` (${parts.join(', ')}.) It starts as soon as enough of the crew are free.`;
    }
  }
  const chosen = preferred && available.includes(preferred) ? [preferred] : [];
  const lt = available.find(p => p.id === team.lieutenantId);
  const def = ORDERS[order.type];
  const dangerous = def.group === 'minor' || def.group === 'violent' || order.type === 'guardBusiness' || order.type === 'patrol';
  // Manual p.88: poor leaders avoid danger even when best suited to the job.
  // Three stars is remake tuning. A capable leader competes on task skill;
  // otherwise they remain the fallback, so accepted manpower is still filled.
  const willing = dangerous && lt && skillAvg(lt, ['organization', 'intelligence']) >= 3;
  const loadout = crewWeaponLoadout(w, team);
  const firstSite = !planning && order.targetBuildingIds?.length ? w.buildings[order.targetBuildingIds[0]] : null;
  const anchorPos: Vec2 | null = !planning
    ? (firstSite ? buildingDoor(w, firstSite) : order.targetPos ?? null)
    : null;
  const candidates = available.filter(p => p !== preferred && (p.id !== team.lieutenantId || willing))
    .sort((a, b) =>
      orderSkill(b, def, loadout.has(b.id)) - orderSkill(a, def, loadout.has(a.id)) ||
      (anchorPos ? dist(a.pos, anchorPos) - dist(b.pos, anchorPos) : 0) ||
      Number(a.id === team.lieutenantId) - Number(b.id === team.lieutenantId));
  while (chosen.length < want && candidates.length) chosen.push(candidates.shift()!);
  if (chosen.length < want && lt && !chosen.includes(lt)) chosen.push(lt);
  return { chosen, available: available.length, reason, impossible };
}
