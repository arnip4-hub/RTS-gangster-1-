import { cleanupEliminatedGangDiplomacy } from '../ai/diplomacyWarfare';
import { cleanupEliminatedGangMemory } from '../ai/memory';
import { freeCaptive } from '../captivity';
import { buildingList, peopleList } from '../entityLists';
import { clearDestination } from '../movement';
import { reclaimStaffVehicle } from '../specialists';
import { cancelSpecialistJob, specialistJobActive } from '../specialistJobs';
import { dismount } from '../transport';
import type { Building, ID, WorldState } from '../types';
import { typeOf } from '../world';
import { disbandTeam, stopBusinessGuards } from './teamLifecycle';

/** A gang that is wiped out holds nothing: its premises are for sale again,
 *  its rackets are free for the taking, and its hidden businesses are shut. */
export function releaseGangHoldings(w: WorldState, gangId: ID): void {
  cleanupEliminatedGangDiplomacy(w, gangId);
  cleanupEliminatedGangMemory(w, gangId);
  for (const captive of peopleList(w)) {
    if (captive.status === 'kidnapped' && captive.capturedBy === gangId) {
      freeCaptive(w, captive, `${captive.name} escaped after ${w.gangs[gangId]?.name ?? 'the gang'} collapsed.`);
    }
  }
  if (w.goodsDeliveries) {
    for (const [key, d] of Object.entries(w.goodsDeliveries)) {
      if (d.gangId === gangId) delete w.goodsDeliveries[Number(key)];
    }
  }
  for (const b of buildingList(w)) {
    if (b.protection?.gangId === gangId) {
      b.protection = null;
      delete b.uncollectedWeeks;
    }
    if (b.ownerGangId !== gangId) continue;
    stopBusinessGuards(w, b, 'The gang has collapsed.');
    if (b.managerId != null) {
      const mgr = w.people[b.managerId];
      if (mgr && mgr.buildingId === b.id) {
        mgr.buildingId = null;
        delete mgr.layingLow;
      }
      b.managerId = null;
    }
    if (b.hidesId != null) {
      const hidden = w.buildings[b.hidesId];
      if (hidden && hidden.frontId === b.id) hidden.frontId = null;
      b.hidesId = null;
    }
    if (b.frontId != null) {
      const front = w.buildings[b.frontId];
      if (front && front.hidesId === b.id) front.hidesId = null;
      b.frontId = null;
    }
    b.ownerGangId = null;
    b.isHQ = false;
    delete b.freightTrucks;
    delete b.freightPolicy;
    delete b.driveBySuppressedUntil;
    if (b.cls === 'illegal') {
      b.typeId = 'emptyLand';
      b.cls = 'empty';
      b.state = 'empty';
      b.cover = 0;
      b.discovered = false;
      b.stock = { liquor: 0, stolen: 0, counterfeit: 0 };
      delete b.ceasedWeek;
      delete b.resumeTradingWeek;
      delete b.fbiClosedWeek;
      delete b.fbiDiscoveredWeek;
      delete b.fbiRaidWeek;
      delete b.fbiSearchedWeek;
      delete b.launderingWeek;
      delete b.goodsProduction;
    }
  }

  const gang = w.gangs[gangId];
  if (gang) {
    delete gang.truceUntil;
    delete gang.ultimatumCooldownUntil;
    delete gang.attributedKillWindow;
    delete gang.vendettas;
    delete gang.prisonIntel;
    delete gang.activeVenture;
    delete gang.ventureEscrow;
    delete gang.weeklyDiscretionarySpent;
    delete gang.insolventWeeks;
    if (w.turfSnapshot) delete w.turfSnapshot[gangId];
    for (const tid of [...gang.teamIds]) {
      disbandTeam(w, gang, tid, false);
    }
    for (const j of Object.values(w.specialistJobs ?? {})) {
      if (j.gangId === gangId && specialistJobActive(j)) {
        cancelSpecialistJob(w, gangId, j.id);
      }
    }
    if (gang.accountantId != null) {
      reclaimStaffVehicle(w, gang, 'accountant');
      gang.accountantId = null;
    }
    if (gang.lawyerId != null) {
      reclaimStaffVehicle(w, gang, 'lawyer');
      gang.lawyerId = null;
    }
    for (const oid of gang.employedPoliceIds) {
      const cop = w.people[oid];
      if (cop && cop.employedBy === gangId) {
        cop.employedBy = null;
        cop.weeklyRetainer = 0;
        delete cop.retainerShort;
      }
    }
    gang.employedPoliceIds = [];
    gang.poolIds = [];
    gang.recruitIds = [];
    gang.prisonerIds = [];
    if (w.vehicleFleet) {
      for (const [vKey, v] of Object.entries(w.vehicleFleet)) {
        if (v.gangId === gangId) {
          for (const occId of [...v.occupantIds]) {
            const occ = w.people[occId];
            if (occ) dismount(w, occ);
          }
          delete w.vehicleFleet[vKey];
        }
      }
    }
    for (const p of peopleList(w)) {
      if (p.gangId !== gangId) continue;
      if (p.vehicleKey) dismount(w, p);
      if (p.buildingId != null && w.buildings[p.buildingId]?.ownerGangId == null) {
        p.buildingId = null;
      }
      delete p.layingLow;
      p.orderId = null;
      p.streetOrder = null;
      delete p.resumeOrderId;
      clearDestination(p);
      p.teamId = null;
      p.gangId = null;
    }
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
