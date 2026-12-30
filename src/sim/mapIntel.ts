import type { Block, Building, ID, Person, Vec2, WorldState } from './types';
import { standingTerritorySite, territorySites } from './territory';
import { CELL } from './constants';
import { buildingList } from './entityLists';
import { dist } from './world';

/** The information a gang can put on its map, not the simulation's full truth. */
export function buildingMapIntel(b: Building, viewer: ID | null) {
  const mine = viewer != null && b.ownerGangId === viewer;
  const knowledge = viewer == null ? 0 : b.knowledge[viewer] ?? 0;
  // A public front and the illicit business behind it have separate knowledge.
  // `discovered` belongs to the FBI investigation, not to this gang's scouts.
  const siteKnown = b.cls !== 'illegal' || mine || knowledge >= 3;
  const reportedOwner = viewer != null && b.ownerGangId != null && b.reportedOwners?.[viewer] === b.ownerGangId;
  const ownerGangId = siteKnown && (mine || knowledge >= 2 || reportedOwner) ? b.ownerGangId : null;
  const protectionGangId = siteKnown && (knowledge >= 2 || viewer != null && b.protection?.gangId === viewer)
    ? b.protection?.gangId ?? null : null;
  return {
    siteKnown,
    ownerGangId,
    protectionGangId,
    isHQ: siteKnown && b.isHQ && b.state !== 'destroyed' && ownerGangId != null && (mine || knowledge >= 3),
  };
}

/** An independent shopkeeper is known after a visit or scouting. A gang-owned
 * business belongs to the gang, even if its former seller still stays inside. */
export function knownShopkeeper(w: WorldState, b: Building, viewer: ID | null): Person | null {
  if (b.ownerPersonId == null || b.ownerGangId != null || viewer == null || (b.knowledge[viewer] ?? 0) < 2) return null;
  return w.people[b.ownerPersonId] ?? null;
}

/**
 * True when a rival gang member is indoors at an unscouted hideout (`layingLow`)
 * or a Boss has relocated away from HQ into an unscouted premise (`knowledge < 3`).
 */
export function isConcealedFromGang(w: WorldState, viewer: ID, p: Person): boolean {
  if (p.gangId == null || p.gangId === viewer || p.buildingId == null || p.inVehicle) return false;
  const inside = w.buildings[p.buildingId];
  if (!inside || inside.state === 'destroyed') return false;
  if (p.layingLow) return (inside.knowledge[viewer] ?? 0) < 3;
  if (p.role === 'boss' && !inside.isHQ) return (inside.knowledge[viewer] ?? 0) < 3;
  return false;
}

/**
 * Where a gang's map can place a person. Your own people and ordinary civilians
 * are where they are; an unlocated relative must first be found. A rival is
 * placed only at premises you have identified as his gang's
 * (inside, or at the door of its office), never at his true position.
 */
export function personMapPosition(w: WorldState, viewer: ID, p: Person): Vec2 | null {
  // A household connection identifies a target, not their whereabouts. Keep
  // map navigation subject to the same discovery rule as the RTS hunt.
  if (p.familyOfId != null && p.gangId !== viewer && !w.gangs[viewer]?.knownPeople.includes(p.id)) return null;
  if (p.gangId == null || p.gangId === viewer) return p.pos;
  if (isConcealedFromGang(w, viewer, p)) return null;
  const inside = p.buildingId != null ? w.buildings[p.buildingId] : null;
  const site = inside ?? buildingList(w).find(b => b.ownerGangId === p.gangId && (b.isHQ || b.typeId === 'office') &&
    b.state !== 'destroyed' && dist(w.lots[b.lotId].center, p.pos) < CELL);
  if (!site || site.ownerGangId !== p.gangId || buildingMapIntel(site, viewer).ownerGangId !== p.gangId) return null;
  return w.lots[site.lotId].center;
}

/** Only identified holdings establish visible territory (manual p.12).
 * One discovered shop reveals its block, never that gang's other claims. */
export function knownBlockOwners(w: WorldState, block: Block, viewer: ID | null): ID[] {
  const held = new Set<ID>();
  for (const b of territorySites(w, block)) {
    if (!standingTerritorySite(b)) continue;
    const intel = buildingMapIntel(b, viewer);
    for (const id of [intel.ownerGangId, intel.protectionGangId]) {
      if (id != null && w.gangs[id] && !w.gangs[id].eliminated) held.add(id);
    }
  }
  return [...held].sort((a, b) => a - b);
}
