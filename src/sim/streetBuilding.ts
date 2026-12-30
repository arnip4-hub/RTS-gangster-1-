import { buildingList, peopleList } from './entityLists';
import { addMessage } from './events';
import { clearDestination } from './movement';
import type { Building, Person, WorldState } from './types';
import { buildingDoor, buildingName, dist } from './world';

/**
 * Any held visitor, hiding member, bodyguard, resident Boss, or HQ office hood
 * leaves through the pavement doorway (`buildingDoor`) rather than walking through
 * solid brick walls from `lot.center`.
 */
export function leaveStreetBuilding(w: WorldState, p: Person): void {
  if (p.inVehicle) return;
  if (p.buildingId == null) {
    if (p.gangId == null) return;
    for (const b of buildingList(w)) {
      if (b.ownerGangId !== p.gangId || (!b.isHQ && b.typeId !== 'office') || b.state === 'destroyed') continue;
      const lot = w.lots[b.lotId];
      if (lot && dist(p.pos, lot.center) <= 4.5) {
        p.pos = { ...buildingDoor(w, b) };
        return;
      }
    }
    return;
  }
  const isIndoorVisitor =
    p.role === 'boss' ||
    p.role === 'accountant' ||
    p.role === 'lawyer' ||
    p.layingLow === true ||
    p.escortOfId != null ||
    p.streetOrder?.type === 'enterBuilding' ||
    p.streetOrder?.type === 'hideOut';
  if (!isIndoorVisitor) return;
  const building = w.buildings[p.buildingId];
  if (building) p.pos = { ...buildingDoor(w, building) };
  p.buildingId = null;
  delete p.layingLow;
}

/**
 * Ejects any Boss, laying-low gang member, or indoor visitor onto the street door
 * when a hideout / premise is burned, destroyed, closed by the FBI, sold, or shut down.
 */
export function ejectCompromisedHideoutOccupants(
  w: WorldState,
  building: Building,
  reason: string,
): Person[] {
  const door = buildingDoor(w, building);
  const ejected: Person[] = [];
  for (const p of peopleList(w)) {
    if (p.buildingId !== building.id) continue;
    if (p.status === 'dead' || p.status === 'jailed' || p.status === 'arrested' || p.status === 'kidnapped') continue;
    const shouldEject =
      p.role === 'boss' ||
      p.layingLow === true ||
      p.escortOfId != null ||
      p.streetOrder?.type === 'enterBuilding' ||
      p.streetOrder?.type === 'hideOut';
    if (!shouldEject) continue;
    const wasLayingLow = !!p.layingLow || p.streetOrder?.type === 'hideOut';
    p.buildingId = null;
    delete p.layingLow;
    p.pos = { ...door };
    if (p.streetOrder?.type === 'enterBuilding' || p.streetOrder?.type === 'hideOut') {
      p.streetOrder = null;
    }
    clearDestination(p);
    ejected.push(p);
    if ((p.role === 'boss' || wasLayingLow) && p.gangId != null && w.gangs[p.gangId]?.isPlayer) {
      addMessage(
        w,
        'combat',
        p.role === 'boss'
          ? `Hideout compromised (${reason}) — ${p.name} is on the street outside ${buildingName(w, building.id)}!`
          : `Hideout compromised (${reason}) — ${p.name} was forced out of ${buildingName(w, building.id)}!`,
        door,
        p.id,
        undefined,
        building.id,
        'buildingAttack',
      );
    }
  }
  return ejected;
}
