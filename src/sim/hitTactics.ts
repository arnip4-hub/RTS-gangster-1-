import { CELL } from './constants';
import { buildingList, peopleList } from './entityLists';
import type { Building, ID, Person, Vec2, WorldState } from './types';
import { buildingDoor, dist } from './world';

/** How a hit reaches its target: storm the building (`breach`) or wait, tail and strike once clear of police. */
export type HitApproach = 'breach' | 'stakeoutTail';

/** Strike zone around a law building where no hit is ever attempted. */
export const FORTIFIED_ZONE_M = 45;
/** An outdoor officer this close to the target spoils a strike. */
export const POLICE_NEARBY_M = 38;

/** Police stations, the FBI and the courthouse cannot be stormed. */
export function isFortifiedLawBuilding(b: Building | undefined | null): boolean {
  return b?.typeId === 'policeHQ' || b?.typeId === 'policeStation' || b?.typeId === 'fbiHQ' || b?.typeId === 'courthouse';
}

/** The approach for a target: fortified law buildings force a stakeout; everything else defaults to breaching. */
export function resolveHitApproach(w: WorldState, requested: HitApproach | undefined, target: Person | null | undefined): HitApproach {
  const inside = target?.buildingId != null ? w.buildings[target.buildingId] : undefined;
  if (isFortifiedLawBuilding(inside)) return 'stakeoutTail';
  return requested ?? 'breach';
}

/** Whether a hit at `pos` would be near a law building or a patrolling officer. */
export function isCoastClearForHit(w: WorldState, pos: Vec2, attackerIds: readonly ID[] = []): { clear: boolean; reason?: 'fortifiedZone' | 'policeNearby' } {
  for (const b of buildingList(w)) {
    if (!isFortifiedLawBuilding(b) || b.state === 'destroyed') continue;
    const lotCenter = w.lots?.[b.lotId]?.center;
    const doorPos = lotCenter ? buildingDoor(w, b) : null;
    if ((doorPos && dist(pos, doorPos) <= FORTIFIED_ZONE_M) || (lotCenter && dist(pos, lotCenter) <= FORTIFIED_ZONE_M)) {
      return { clear: false, reason: 'fortifiedZone' };
    }
  }
  for (const p of peopleList(w)) {
    if ((p.role !== 'police' && p.role !== 'fbi' && p.role !== 'policeChief') || p.status !== 'active' || p.buildingId != null) continue;
    if (attackerIds.includes(p.id) || !p.pos) continue;
    if (dist(pos, p.pos) <= POLICE_NEARBY_M) return { clear: false, reason: 'policeNearby' };
  }
  return { clear: true };
}

/** An outdoor officer within `range` of `pos` (used by the drive-by hold-fire rule). */
export function policeWithin(w: WorldState, pos: Vec2, range: number, attackerIds: readonly ID[] = []): boolean {
  return peopleList(w).some((p) => (p.role === 'police' || p.role === 'fbi') && p.status === 'active' && p.buildingId == null &&
    !attackerIds.includes(p.id) && !!p.pos && dist(pos, p.pos) <= range);
}

/** Where the target is right now, for the hit planner and live status. */
export function hitLocation(w: WorldState, target: Person): { kind: 'street' | 'indoors' | 'fortified'; building?: Building; policeNearby: boolean } {
  const building = target.buildingId != null ? w.buildings?.[target.buildingId] : undefined;
  const policeNearby = target.pos ? !isCoastClearForHit(w, target.pos).clear : false;
  if (building) return { kind: isFortifiedLawBuilding(building) ? 'fortified' : 'indoors', building, policeNearby };
  return { kind: 'street', policeNearby };
}

/** A pavement point `distance` metres along the street from `door`, on the side the watcher comes from. */
export function vantagePoint(door: Vec2, from: Vec2, distance: number): Vec2 {
  const col = Math.round(door.x / CELL) * CELL, row = Math.round(door.y / CELL) * CELL;
  const alongY = Math.abs(door.x - col) < Math.abs(door.y - row);
  const sign = (alongY ? from.y - door.y : from.x - door.x) >= 0 ? 1 : -1;
  return alongY ? { x: door.x, y: door.y + sign * distance } : { x: door.x + sign * distance, y: door.y };
}

/** A point `distance` metres from the target on the line back towards the follower. */
export function tailPoint(follower: Vec2, target: Vec2, distance: number): Vec2 {
  const dx = follower.x - target.x, dy = follower.y - target.y, d = Math.hypot(dx, dy) || 1;
  return { x: target.x + (dx / d) * distance, y: target.y + (dy / d) * distance };
}
