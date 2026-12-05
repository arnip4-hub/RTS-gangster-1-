import { cleanupEliminatedGangDiplomacy } from '../ai/diplomacyWarfare';
import { freeCaptive } from '../captivity';
import { buildingList, peopleList } from '../entityLists';
import type { Building, ID, WorldState } from '../types';
import { typeOf } from '../world';

/** A gang that is wiped out holds nothing: its premises are for sale again,
 *  its rackets are free for the taking, and its hidden businesses are shut. */
export function releaseGangHoldings(w: WorldState, gangId: ID): void {
  cleanupEliminatedGangDiplomacy(w, gangId);
  for (const captive of peopleList(w)) {
    if (captive.status === 'kidnapped' && captive.capturedBy === gangId) {
      freeCaptive(w, captive, `${captive.name} escaped after ${w.gangs[gangId]?.name ?? 'the gang'} collapsed.`);
    }
  }
  for (const b of buildingList(w)) {
    if (b.protection?.gangId === gangId) b.protection = null;
    if (b.ownerGangId !== gangId) continue;
    b.ownerGangId = null;
    b.managerId = null;
    b.isHQ = false;
    if (b.cls === 'illegal' && b.state === 'trading') { b.state = 'ceased'; b.ceasedWeek = w.week; }
  }
}

/** A new business on a lot is news to everybody else: what a rival learnt of
 *  the old one (an explored front, a shut speakeasy) does not reveal it. */
export function forgetWhatWasThere(b: Building, ownerGangId: ID | null): void {
  for (const key of Object.keys(b.knowledge ?? {})) {
    const g = Number(key);
    if (g !== ownerGangId && (b.knowledge[g] ?? 0) > 1) b.knowledge[g] = 1;
  }
}

export function buildingValue(w: WorldState, b: Building): number {
  const t = typeOf(b);
  const blk = w.blocks[b.blockId];
  const base = t ? t.cost : 2000;
  // Violence depresses land values, which makes buying cheaper.
  const heatDiscount = 1 - Math.min(0.35, blk.crimeHeat / 260);
  return Math.round(base * (0.55 + blk.landValue / 100) * heatDiscount);
}

/** A damaged but standing property can be acquired at a distress discount.
 * The buyer still inherits the repair bill; destroyed sites are not purchasable. */
export function premisesAskingPrice(w: WorldState, b: Building): number {
  const value = buildingValue(w, b);
  return b.state === 'damaged' ? Math.round(value * 0.6) : value;
}
