import type { Building, Vec2, WorldState } from './types';
import { buildingList } from './entityLists';
import { dist } from './world';

/** The central Police Headquarters or one of the district police stations. */
export function isPoliceStationBuilding(b: Building | null | undefined): boolean {
  return !!b && (b.typeId === 'policeHQ' || b.typeId === 'policeStation');
}

/** Every working police facility, lowest id first. */
export function policeFacilities(w: WorldState): Building[] {
  return buildingList(w).filter((b) => isPoliceStationBuilding(b) && b.state !== 'destroyed').sort((a, b) => a.id - b.id);
}

/** The closest working police facility to `pos`, falling back to the central HQ. */
export function nearestPoliceStation(w: WorldState, pos: Vec2): Building | undefined {
  const all = policeFacilities(w);
  let best: Building | undefined, bestD = Infinity;
  for (const b of all) {
    const d = dist(w.lots[b.lotId].center, pos);
    if (d < bestD) { best = b; bestD = d; }
  }
  return best ?? all.find((b) => b.typeId === 'policeHQ');
}
