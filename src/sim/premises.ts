import type { Block, Building, ID, WorldState } from './types';
import { BUILDING_BY_ID } from './data/buildings';

/**
 * Commercial business types that occupy a merged 2-lot double-frontage parcel
 * on 8-slot commercial blocks (leaving 6 single-lot shops, or 2 double + 4 single).
 */
export const DOUBLE_LOT_COMMERCIAL_TYPES: ReadonlySet<string> = new Set([
  'restaurant',
  'movieTheater',
  'theater',
  'hotelSmall',
  'bankSmall',
  'autoShop',
  'jazzClub',
  'casino',
  'poolHall',
]);

/**
 * What a business pays a week for protection at the standard rate: two fifths
 * of what it takes (never less than $60, which is all a warehouse or other
 * place with no takings pays), so a racket no longer asks more than a shop
 * earns. The one rule for rackets a gang starts with and those it signs up later.
 */
export function protectionFee(b: Building): number {
  return Math.round(Math.max(60, (BUILDING_BY_ID[b.typeId]?.profit ?? 0) * 0.4));
}

/** Manual p.39 permits legal commercial, industrial and tenement premises.
 * A special service does not make an industrial business municipal; in
 * particular a union must be ownable to front Teamsters (p.58). */
export function purchasablePremisesType(b: Building): boolean {
  return ['empty', 'commercial', 'industrial', 'tenement'].includes(b.cls);
}

/** The lot in the middle of a block (world.ts CENTRE_LOT; kept here so this
 * module stays free of world.ts). */
const CENTRE = 4;

/** A legal business of this gang's standing on the same block as `b`. */
export function ownsBusinessOnBlock(w: WorldState, gangId: ID, b: Building): boolean {
  const block = w.blocks[b.blockId];
  return !!block && block.lotIds.some((lotId) => {
    const other = w.buildings[w.lots[lotId]?.buildingId];
    return !!other && other.id !== b.id && other.ownerGangId === gangId && other.state !== 'destroyed' &&
      other.cls !== 'empty' && other.cls !== 'illegal';
  });
}

/**
 * True when every standing perimeter building on `block` is `tenement` or
 * `residential` (no commercial, industrial, municipal or charity premises).
 */
export function isPureApartmentBlock(w: WorldState, block: Block | undefined): boolean {
  if (!block || block.layout?.use === 'civic' || block.layout?.use === 'park' || block.layout?.use === 'water' || block.layout?.use === 'avenue') {
    return false;
  }
  let hasResidentialOrTenement = false;
  for (const lotId of block.lotIds) {
    const lot = w.lots[lotId];
    if (!lot || lot.index === CENTRE) continue;
    const other = w.buildings[lot.buildingId];
    if (!other || other.state === 'destroyed' || other.cls === 'empty' || other.cls === 'illegal') continue;
    if (other.cls === 'tenement' || other.cls === 'residential') {
      hasResidentialOrTenement = true;
    } else {
      return false;
    }
  }
  return hasResidentialOrTenement;
}

/**
 * True when `b` is a valid street-facing commercial `restaurant` suitable for
 * a Gang HQ (never `CENTRE_LOT = 4` and never inside a pure apartment block).
 */
export function isValidHqBuilding(w: WorldState, b: Building | undefined): boolean {
  if (!b || b.state === 'destroyed') return false;
  if (b.typeId !== 'restaurant' || b.cls !== 'commercial') return false;
  const lot = w.lots[b.lotId];
  if (!lot || lot.index === CENTRE) return false;
  const block = w.blocks[b.blockId];
  if (!block || isPureApartmentBlock(w, block)) return false;
  return true;
}

/**
 * Assign or relocate a gang's HQ when it currently has no standing HQ, strictly
 * restricting valid HQ premises to street-facing commercial `restaurant` sites.
 */
export function assignValidGangHqIfMissing(w: WorldState, gangId: ID, preferred?: Building): Building | null {
  const gang = w.gangs[gangId];
  if (!gang || gang.eliminated) return null;
  const existing =
    (gang.hqBuildingId != null ? w.buildings[gang.hqBuildingId] : undefined) ??
    Object.values(w.buildings).find((b) => b.ownerGangId === gangId && b.isHQ && b.state !== 'destroyed');
  if (existing && existing.ownerGangId === gangId && existing.isHQ && existing.state !== 'destroyed') {
    gang.hqBuildingId = existing.id;
    return existing;
  }
  const candidate =
    (preferred && preferred.ownerGangId === gangId && isValidHqBuilding(w, preferred) ? preferred : undefined) ??
    Object.values(w.buildings).find((b) => b.ownerGangId === gangId && isValidHqBuilding(w, b));
  if (!candidate) {
    gang.hqBuildingId = null;
    return null;
  }
  for (const other of Object.values(w.buildings)) {
    if (other.ownerGangId === gangId && other.id !== candidate.id && other.isHQ) other.isHQ = false;
  }
  candidate.isHQ = true;
  gang.hqBuildingId = candidate.id;
  return candidate;
}

/**
 * The unified building entity a lot belongs to. Pure residential/apartment
 * blocks act and highlight as ONE unified building entity (resolving all
 * perimeter wings to the block's lead tenement, or lead residential wing when
 * no tenement is present). Commercial blocks—including blocks hosting a Gang
 * HQ restaurant—never merge separate businesses into one another.
 */
export function siteBuilding(w: WorldState, b: Building): Building {
  if (b.cls !== 'residential' && b.cls !== 'tenement') return b;
  const block = w.blocks[b.blockId];
  if (!isPureApartmentBlock(w, block)) return b;
  let firstResidential: Building | null = null;
  for (const lotId of block!.lotIds) {
    const lot = w.lots[lotId];
    if (!lot || lot.index === CENTRE) continue;
    const other = w.buildings[lot.buildingId];
    if (!other || other.state === 'destroyed') continue;
    if (other.cls === 'tenement') return other;
    if (other.cls === 'residential' && !firstResidential) firstResidential = other;
  }
  return firstResidential ?? b;
}

/** As in the original, the land in the middle of a block is sold only to a
 * gang that already owns a business in front of it; every other lot is sold
 * to anybody. */
export function centreLotNeedsFront(w: WorldState, gangId: ID, b: Building): boolean {
  return w.lots[b.lotId]?.index === CENTRE && !ownsBusinessOnBlock(w, gangId, b);
}
