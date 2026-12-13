import { fail, ok, type ApiResult } from './api/types';
import { hoodPayDemand } from './citygen';
import { buildingList, peopleList } from './entityLists';
import { addMessage } from './events';
import { clearDestination, setDestination, stepPerson } from './movement';
import { originalStartingWage } from './originalWages';
import { leaveStreetBuilding } from './streetBuilding';
import { trafficContext } from './traffic';
import { arriveAtTramPlatformIfClose, cancelTramTrip } from './tramCommute';
import { dismount, sendHome } from './transport';
import type { Building, Gang, ID, Person, Vec2, WeaponId, WorldState } from './types';
import { allBuildings, buildingDoor, buildingName, dist } from './world';

export const MAX_BUILDING_GUARDS = 4;

export function ensureGuardPool(gang: Gang): ID[] {
  return (gang.guardPoolIds ??= []);
}

function unlistRecruitEverywhere(w: WorldState, personId: ID): void {
  for (const g of Object.values(w.gangs)) {
    g.recruitIds = g.recruitIds.filter((id) => id !== personId);
  }
}

function nearestGangHq(w: WorldState, gangId: ID, near: Vec2): Building | null {
  let best: Building | null = null;
  let bestD = Infinity;
  for (const b of allBuildings(w)) {
    if (b.ownerGangId !== gangId || b.state === 'destroyed') continue;
    if (b.typeId !== 'office' && !b.isHQ) continue;
    const d = dist(w.lots[b.lotId].center, near);
    if (d < bestD) {
      bestD = d;
      best = b;
    }
  }
  return best;
}

/**
 * Flanking sidewalk sentry post outside `building` (`slot 0..3` -> `±1.8m`, `±3.3m`
 * beside `buildingDoor(w, building)`, automatically resolving `building.frontId` for
 * back-lot illegal rackets so guards visibly flank the street approach).
 */
export function guardDoorwayPost(w: WorldState, building: Building, slotIndex: number): Vec2 {
  const entrance = building.frontId != null ? w.buildings[building.frontId] ?? building : building;
  const door = buildingDoor(w, building);
  const center = w.lots[entrance.lotId]?.center ?? door;
  const dx = door.x - center.x;
  const dy = door.y - center.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = dx / len;
  const ny = dy / len;
  const tx = -ny;
  const ty = nx;
  const offsets = [-1.8, 1.8, -3.3, 3.3];
  const lateral = offsets[slotIndex % offsets.length] ?? 0;
  return {
    x: door.x + tx * lateral + nx * 0.25,
    y: door.y + ty * lateral + ny * 0.25,
  };
}

export function assignedGuardsOfBuilding(w: WorldState, buildingId: ID): Person[] {
  const b = w.buildings[buildingId];
  if (!b || b.ownerGangId == null) return [];
  const gang = w.gangs[b.ownerGangId];
  const roster = gang?.guardPoolIds ?? [];
  const out: Person[] = [];
  for (const id of roster) {
    const p = w.people[id];
    if (p && p.gangId === b.ownerGangId && p.status !== 'dead' && p.assignedGuardBuildingId === buildingId) {
      out.push(p);
    }
  }
  return out;
}

export function unassignedGuardRoster(w: WorldState, gangId: ID): Person[] {
  const gang = w.gangs[gangId];
  if (!gang) return [];
  const out: Person[] = [];
  for (const id of gang.guardPoolIds ?? []) {
    const p = w.people[id];
    if (
      p &&
      p.gangId === gangId &&
      p.status === 'active' &&
      p.assignedGuardBuildingId == null
    ) {
      out.push(p);
    }
  }
  return out;
}

function removeGuardIdFromBuildingAndLinks(w: WorldState, b: Building, personId: ID): void {
  if (b.guardIds.includes(personId)) {
    b.guardIds = b.guardIds.filter((id) => id !== personId);
  }
  if (b.frontId != null && w.buildings[b.frontId]?.guardIds.includes(personId)) {
    w.buildings[b.frontId].guardIds = w.buildings[b.frontId].guardIds.filter((id) => id !== personId);
  }
  if (b.hidesId != null && w.buildings[b.hidesId]?.guardIds.includes(personId)) {
    w.buildings[b.hidesId].guardIds = w.buildings[b.hidesId].guardIds.filter((id) => id !== personId);
  }
}

function addGuardIdToBuildingAndLinks(w: WorldState, b: Building, personId: ID): void {
  if (!b.guardIds.includes(personId)) b.guardIds.push(personId);
  if (b.frontId != null && w.buildings[b.frontId] && !w.buildings[b.frontId].guardIds.includes(personId)) {
    w.buildings[b.frontId].guardIds.push(personId);
  }
  if (b.hidesId != null && w.buildings[b.hidesId] && !w.buildings[b.hidesId].guardIds.includes(personId)) {
    w.buildings[b.hidesId].guardIds.push(personId);
  }
}

/** Hire a discovered hood candidate from `gang.recruitIds` straight into `gang.guardPoolIds` at HQ. */
export function hireRecruitToGuardRoster(w: WorldState, gangId: ID, recruitId: ID): ApiResult {
  const gang = w.gangs[gangId];
  const p = w.people[recruitId];
  if (!gang || !p) return fail('No such person.');
  if (p.gangId != null) return fail('They already work for somebody.');
  if (p.status !== 'active') return fail('That recruit is not available.');
  if (p.role !== 'hood') return fail('Only hood recruits can be hired into the building guard roster.');
  if (!gang.recruitIds.includes(recruitId)) {
    return fail('Discover recruits with a Recruit order before hiring them.');
  }

  p.gangId = gangId;
  p.teamId = null;
  p.buildingId = null;
  p.orderId = null;
  p.streetOrder = null;
  delete p.assignedGuardBuildingId;
  p.loyalty = 70;
  p.payDemand = hoodPayDemand(p, 'hood');
  p.pay = p.payDemand;
  if (w.cityLayout?.original) originalStartingWage(p, gangId);
  unlistRecruitEverywhere(w, recruitId);

  p.inVehicle = false;
  const hq = nearestGangHq(w, gangId, p.pos);
  if (hq) p.pos = buildingDoor(w, hq);
  clearDestination(p);

  const guardPool = ensureGuardPool(gang);
  gang.poolIds = gang.poolIds.filter((id) => id !== p.id);
  if (!guardPool.includes(p.id)) guardPool.push(p.id);
  return ok(`${p.name} joined the Building Guard Roster.`);
}

/** Move an active hood from `gang.poolIds` or a `Team` into `gang.guardPoolIds`. */
export function transferToGuardRoster(w: WorldState, gangId: ID, personId: ID): ApiResult {
  const gang = w.gangs[gangId];
  const p = w.people[personId];
  if (!gang || !p || p.gangId !== gangId || p.role !== 'hood') {
    return fail('Choose one of your hoods.');
  }
  if (p.status !== 'active') {
    return fail(`${p.name} is not currently available for guard duty.`);
  }
  const guardPool = ensureGuardPool(gang);
  if (guardPool.includes(personId)) return ok(`${p.name} is already in the Building Guard Roster.`);

  const oldTeam = p.teamId != null ? w.teams[p.teamId] : null;
  const inPool = gang.poolIds.includes(personId);
  const inTeam = !!oldTeam && oldTeam.gangId === gangId && oldTeam.memberIds.includes(personId);
  if (!inPool && !inTeam) {
    return fail('Only hoods in a crew or the HQ pool can transfer to the guard roster.');
  }

  // Safely detach from any active team order, street order, or vehicle.
  if (p.orderId != null) {
    const ord = w.orders[p.orderId];
    if (ord) {
      ord.assignedIds = ord.assignedIds.filter((id) => id !== personId);
    }
    p.orderId = null;
  }
  delete p.resumeOrderId;
  p.streetOrder = null;
  delete p.escortOfId;
  if (p.tramTrip) cancelTramTrip(w, p);
  if (p.vehicleKey || p.inVehicle) dismount(w, p);
  for (const b of buildingList(w)) removeGuardIdFromBuildingAndLinks(w, b, personId);

  if (oldTeam) {
    oldTeam.memberIds = oldTeam.memberIds.filter((id) => id !== personId);
  }
  p.teamId = null;
  gang.poolIds = gang.poolIds.filter((id) => id !== personId);
  if (!guardPool.includes(personId)) guardPool.push(personId);
  delete p.assignedGuardBuildingId;

  if (p.buildingId != null) leaveStreetBuilding(w, p);
  sendHome(w, p);
  return ok(`${p.name} transferred to the Building Guard Roster.`);
}

/** Return a guard from `gang.guardPoolIds` back to `gang.poolIds` at HQ. */
export function transferGuardToPool(w: WorldState, gangId: ID, personId: ID): ApiResult {
  const gang = w.gangs[gangId];
  const p = w.people[personId];
  if (!gang || !p || p.gangId !== gangId || p.role !== 'hood') {
    return fail('Choose one of your building guards.');
  }
  const guardPool = ensureGuardPool(gang);
  if (!guardPool.includes(personId)) {
    return fail('That hood is not in the Building Guard Roster.');
  }
  if (p.assignedGuardBuildingId != null) {
    const b = w.buildings[p.assignedGuardBuildingId];
    if (b) {
      removeGuardIdFromBuildingAndLinks(w, b, personId);
      const remaining = assignedGuardsOfBuilding(w, b.id).filter((g) => g.id !== personId).length;
      b.desiredGuardCount = remaining;
    }
    delete p.assignedGuardBuildingId;
  }
  p.streetOrder = null;
  gang.guardPoolIds = guardPool.filter((id) => id !== personId);
  if (!gang.poolIds.includes(personId)) gang.poolIds.push(personId);
  if (p.status === 'active') sendHome(w, p);
  return ok(`${p.name} returned to the HQ Reserve Pool.`);
}

function dispatchGuardToPost(w: WorldState, guard: Person, building: Building, slotIndex: number): void {
  guard.assignedGuardBuildingId = building.id;
  guard.orderId = null;
  delete guard.resumeOrderId;
  guard.streetOrder = null;
  delete guard.escortOfId;
  if (guard.tramTrip) cancelTramTrip(w, guard);
  if (guard.vehicleKey || guard.inVehicle) dismount(w, guard);
  if (guard.buildingId != null) leaveStreetBuilding(w, guard);

  const post = guardDoorwayPost(w, building, slotIndex);
  if (dist(guard.pos, post) <= 1.2) {
    guard.pos = { ...post };
    clearDestination(guard);
    addGuardIdToBuildingAndLinks(w, building, guard.id);
  } else {
    setDestination(w, guard, post);
    if (dist(guard.pos, buildingDoor(w, building)) <= 7.5) {
      addGuardIdToBuildingAndLinks(w, building, guard.id);
    }
  }
}

export function assignGuardToBuilding(
  w: WorldState,
  gangId: ID,
  buildingId: ID,
  personId?: ID,
): ApiResult {
  const gang = w.gangs[gangId];
  const b = w.buildings[buildingId];
  if (!gang || !b || b.ownerGangId !== gangId || b.state === 'destroyed' || b.cls === 'empty') {
    return fail('Choose one of your own standing buildings to guard.');
  }
  const current = assignedGuardsOfBuilding(w, buildingId);
  if (current.length >= MAX_BUILDING_GUARDS) {
    return fail(`A building can station at most ${MAX_BUILDING_GUARDS} dedicated guards.`);
  }
  const free = unassignedGuardRoster(w, gangId);
  const chosen =
    personId != null
      ? free.find((p) => p.id === personId)
      : [...free].sort(
          (a, c) =>
            c.skills.firearms + c.skills.fists - (a.skills.firearms + a.skills.fists) || a.id - c.id,
        )[0];
  if (!chosen) {
    return fail('No unassigned active guards in your Building Guard Roster.');
  }

  dispatchGuardToPost(w, chosen, b, current.length);
  b.desiredGuardCount = Math.min(MAX_BUILDING_GUARDS, current.length + 1);
  return ok(`${chosen.name} assigned to guard ${buildingName(w, b.id)}.`);
}

export function unassignGuardFromBuilding(
  w: WorldState,
  gangId: ID,
  buildingId: ID,
  personId: ID,
): ApiResult {
  const gang = w.gangs[gangId];
  const b = w.buildings[buildingId];
  const p = w.people[personId];
  if (!gang || !b || !p || p.gangId !== gangId || p.assignedGuardBuildingId !== buildingId) {
    return fail('That guard is not stationed at this building.');
  }
  delete p.assignedGuardBuildingId;
  removeGuardIdFromBuildingAndLinks(w, b, personId);
  b.desiredGuardCount = assignedGuardsOfBuilding(w, buildingId).length;
  if (p.status === 'active') sendHome(w, p);
  return ok(`${p.name} stood down from ${buildingName(w, b.id)} and is returning to HQ.`);
}

export function setBuildingGuardPolicy(
  w: WorldState,
  gangId: ID,
  buildingId: ID,
  opts: { weaponPolicy?: WeaponId | 'auto' | 'unarmed'; autoReplace?: boolean },
): ApiResult {
  const b = w.buildings[buildingId];
  if (!b || b.ownerGangId !== gangId || b.state === 'destroyed') {
    return fail('Choose one of your own buildings.');
  }
  if (opts.weaponPolicy !== undefined) {
    b.guardWeaponPolicy = opts.weaponPolicy;
  }
  if (opts.autoReplace !== undefined) {
    b.autoReplaceGuards = opts.autoReplace;
    if (opts.autoReplace) {
      b.desiredGuardCount = Math.max(b.desiredGuardCount ?? 0, assignedGuardsOfBuilding(w, buildingId).length);
    }
  }
  return ok('Updated premise security orders.');
}

/** Fill open guard slots up to `b.desiredGuardCount` when `b.autoReplaceGuards` is enabled. */
export function tryAutoReplaceBuildingGuards(w: WorldState, building: Building): number {
  if (!building.autoReplaceGuards || building.ownerGangId == null || building.state === 'destroyed' || building.cls === 'empty') {
    return 0;
  }
  const gang = w.gangs[building.ownerGangId];
  if (!gang || gang.eliminated) return 0;
  const activeAssigned = assignedGuardsOfBuilding(w, building.id).filter((p) => p.status === 'active');
  const desired = Math.min(MAX_BUILDING_GUARDS, Math.max(0, building.desiredGuardCount ?? 0));
  if (activeAssigned.length >= desired) return 0;

  let added = 0;
  const free = [...unassignedGuardRoster(w, gang.id)].sort(
    (a, c) => c.skills.firearms + c.skills.fists - (a.skills.firearms + a.skills.fists) || a.id - c.id,
  );
  while (activeAssigned.length + added < desired && free.length > 0) {
    const next = free.shift()!;
    dispatchGuardToPost(w, next, building, activeAssigned.length + added);
    added++;
    if (gang.isPlayer) {
      addMessage(
        w,
        'waiting',
        `${next.name} dispatched from the Guard Roster to replace a fallen sentry at ${buildingName(w, building.id)}.`,
        buildingDoor(w, building),
        next.id,
        undefined,
        building.id,
      );
    }
  }
  return added;
}

/** Release a single guard when killed, arrested, jailed, kidnapped, or fired. */
export function releaseAssignedBuildingGuard(
  w: WorldState,
  person: Person,
  triggerAutoReplace = true,
): void {
  const bId = person.assignedGuardBuildingId;
  if (bId == null) return;
  delete person.assignedGuardBuildingId;
  const b = w.buildings[bId];
  if (!b) return;
  removeGuardIdFromBuildingAndLinks(w, b, person.id);
  if (triggerAutoReplace && b.autoReplaceGuards) {
    tryAutoReplaceBuildingGuards(w, b);
  } else {
    b.desiredGuardCount = assignedGuardsOfBuilding(w, b.id).length;
  }
}

/** Release all dedicated roster guards stationed on a sold, shut-down, seized, or destroyed building. */
export function releaseAllAssignedGuardsOnBuilding(w: WorldState, building: Building): void {
  delete building.guardWeaponPolicy;
  delete building.autoReplaceGuards;
  delete building.desiredGuardCount;
  for (const p of peopleList(w)) {
    if (p.assignedGuardBuildingId !== building.id) continue;
    delete p.assignedGuardBuildingId;
    removeGuardIdFromBuildingAndLinks(w, building, p.id);
    if (p.status === 'active') sendHome(w, p);
  }
}

/**
 * Per-minute movement, doorway stationing, `building.guardIds` synchronization,
 * and `autoReplaceGuards` enforcement for all dedicated Building Guard Roster sentries.
 */
export function tickBuildingGuards(w: WorldState, minutes: number): void {
  let anyGuardRoster = false;
  for (const gang of Object.values(w.gangs)) {
    if (!gang.eliminated && gang.guardPoolIds && gang.guardPoolIds.length > 0) {
      anyGuardRoster = true;
      break;
    }
  }
  if (!anyGuardRoster) {
    let anyConfiguredBuilding = false;
    for (const b of buildingList(w)) {
      if (b.desiredGuardCount || b.autoReplaceGuards) {
        anyConfiguredBuilding = true;
        break;
      }
    }
    if (!anyConfiguredBuilding) return;
  }

  const traffic = trafficContext(w);
  for (const gang of Object.values(w.gangs)) {
    if (gang.eliminated) continue;
    const guardPool = gang.guardPoolIds;
    if (!guardPool?.length) continue;

    // Clean any incapacitated/arrested/jailed guards still holding an active post.
    for (const id of [...guardPool]) {
      const p = w.people[id];
      if (!p || p.status === 'dead' || p.gangId !== gang.id) {
        gang.guardPoolIds = (gang.guardPoolIds ?? []).filter((gid) => gid !== id);
        if (p) releaseAssignedBuildingGuard(w, p, true);
        continue;
      }
      if (p.assignedGuardBuildingId != null && p.status !== 'active' && p.status !== 'beaten') {
        releaseAssignedBuildingGuard(w, p, true);
      }
    }
  }

  for (const b of buildingList(w)) {
    if (b.ownerGangId == null || b.state === 'destroyed' || b.cls === 'empty' || b.fbiClosedWeek != null) {
      if (b.desiredGuardCount || b.autoReplaceGuards) {
        releaseAllAssignedGuardsOnBuilding(w, b);
      }
      continue;
    }
    if (b.autoReplaceGuards && (b.desiredGuardCount ?? 0) > 0) {
      tryAutoReplaceBuildingGuards(w, b);
    }
    const guards = assignedGuardsOfBuilding(w, b.id);
    if (!guards.length) continue;
    const door = buildingDoor(w, b);
    for (let slot = 0; slot < guards.length; slot++) {
      const g = guards[slot];
      if (g.status !== 'active') continue;
      // Allow a temporary manual street order (e.g. chasing a gunman), then resume post when done.
      if (g.streetOrder) continue;
      if (g.inVehicle || g.vehicleKey) dismount(w, g);
      if (g.buildingId != null) leaveStreetBuilding(w, g);

      const post = guardDoorwayPost(w, b, slot);
      const dPost = dist(g.pos, post);
      if (dPost > 1.0) {
        if (dPost <= 10 && dist(g.pos, door) <= 12) {
          clearDestination(g);
          const step = Math.min(dPost, 4.2 * minutes);
          g.pos =
            step >= dPost
              ? { ...post }
              : {
                  x: g.pos.x + ((post.x - g.pos.x) / dPost) * step,
                  y: g.pos.y + ((post.y - g.pos.y) / dPost) * step,
                };
        } else {
          if (!g.dest && !g.tramTrip) setDestination(w, g, post);
          stepPerson(g, minutes, traffic);
          if (g.tramTrip) arriveAtTramPlatformIfClose(w, g);
        }
      } else {
        g.pos = { ...post };
        if (g.dest) clearDestination(g);
      }

      if (dist(g.pos, door) <= 7.5) {
        addGuardIdToBuildingAndLinks(w, b, g.id);
      } else {
        removeGuardIdFromBuildingAndLinks(w, b, g.id);
      }
    }
  }
}
