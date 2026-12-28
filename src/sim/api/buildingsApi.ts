import { businessFrontReady, resetBusinessInvestigation } from '../businessState';
import { freeCaptive } from '../captivity';
import { peopleList } from '../entityLists';
import { reportBusinessMove } from '../events';
import { buildingValue, finishOrder, forgetWhatWasThere, nearestOffice, orderActors, stopBusinessGuards } from '../execution';
import { payCash, receiveAssetCash } from '../finances';
import {
  callWildcatStrike,
  ensureUnionBossSeated,
  settleWildcatStrike,
  setUnionEmbargo,
  STRIKE_SETTLEMENT_COST,
  WILDCAT_STRIKE_COST,
} from '../laborUnions';
import { setDestination } from '../movement';
import { observeTargetRace } from '../targetRace';
import { ejectCompromisedHideoutOccupants } from '../streetBuilding';
import { sendHome } from '../transport';
import type { ID, WorldState } from '../types';
import { buildingDoor, isBackRoomBuilding } from '../world';
import { fail, ok, type ApiResult } from './types';

export function setTrading(w: WorldState, gangId: ID, buildingId: ID, trading: boolean): ApiResult {
  const b = w.buildings[buildingId];
  if (!b || b.ownerGangId !== gangId) return fail('That is not yours.');
  if (b.fbiClosedWeek != null) return fail('The FBI closed this operation. Shut it down before opening a new business.');
  if (b.state === 'damaged' || b.state === 'destroyed' || b.state === 'empty' || b.cls === 'empty') return fail('The place is in no state to trade.');
  if (!trading) {
    if (b.state === 'trading') b.ceasedWeek = w.week;
    b.state = 'ceased'; delete b.resumeTradingWeek;
    const hidden = b.hidesId != null ? w.buildings[b.hidesId] : undefined;
    if (hidden && hidden.ownerGangId === gangId && hidden.state === 'trading') {
      hidden.ceasedWeek = w.week; hidden.state = 'ceased'; delete hidden.resumeTradingWeek;
    }
    return ok('The site has stopped trading for this week.');
  }
  if (!businessFrontReady(w, b)) return fail('The illegal business needs a trading legal front before it can reopen.');
  if (b.ceasedWeek === w.week) {
    b.resumeTradingWeek = w.week + 1;
    return ok('Trading will resume next week.');
  }
  b.state = 'trading'; delete b.resumeTradingWeek; delete b.ceasedWeek;
  return ok('Trading has resumed.');
}

export function repairBuilding(w: WorldState, gangId: ID, buildingId: ID): ApiResult {
  const gang = w.gangs[gangId];
  const b = w.buildings[buildingId];
  if (!gang || !b || b.ownerGangId !== gangId) return fail('That is not yours.');
  if (b.state !== 'damaged') return fail('It is not damaged.');
  if (b.repairCompleteWeek != null) return fail('Repairs are already underway.');
  if (gang.cash < b.repairCost) return fail('You cannot afford the repairs.');
  payCash(w, gang, 'purchases', b.repairCost);
  b.repairCost = 0;
  if (b.fireWeek != null) {
    b.repairCompleteWeek = Math.max(w.week + 1, b.fireWeek + 2);
    return ok(`Repairs will be complete in week ${b.repairCompleteWeek}.${b.fbiClosedWeek != null ? ' The FBI closure still applies.' : ''}`);
  }
  b.state = b.fbiClosedWeek != null || b.ceasedWeek != null || !businessFrontReady(w, b) ? 'ceased' : 'trading';
  if (b.hidesId != null) {
    const hidden = w.buildings[b.hidesId];
    if (hidden && hidden.state === 'ceased' && hidden.fbiClosedWeek == null && hidden.ceasedWeek == null && businessFrontReady(w, hidden)) hidden.state = 'trading';
  }
  observeTargetRace(w, [gangId]);
  return ok('Repairs are underway.');
}

export function shutdownBuilding(w: WorldState, gangId: ID, buildingId: ID): ApiResult {
  const b = w.buildings[buildingId];
  if (!b || b.ownerGangId !== gangId) return fail('That is not yours.');
  if (b.isHQ) return fail('You cannot shut down your headquarters.');
  if (b.hidesId != null) return fail('Shut the illegal business down first.');
  const backRoom = isBackRoomBuilding(w, b);
  if (b.frontId != null) {
    const front = w.buildings[b.frontId];
    if (front) front.hidesId = null;
    b.frontId = null;
  }
  if (b.managerId != null) {
    const mgr = w.people[b.managerId];
    if (mgr) {
      mgr.buildingId = null;
      if (mgr.status === 'active') { mgr.pos = buildingDoor(w, b); sendHome(w, mgr); }
      const gang = w.gangs[gangId];
      if (gang && mgr.status !== 'dead' && !gang.poolIds.includes(mgr.id)) gang.poolIds.push(mgr.id);
    }
    b.managerId = null;
  }
  b.typeId = 'emptyLand';
  b.cls = 'empty';
  b.state = 'empty';
  ejectCompromisedHideoutOccupants(w, b, 'premises shut down');
  for (const captive of peopleList(w)) {
    if (captive.status === 'kidnapped' && captive.captivity?.stage === 'held' && captive.captivity.officeId === b.id) {
      freeCaptive(w, captive, `${captive.name} escaped when the safe house was closed.`);
    }
  }
  for (const order of Object.values(w.orders)) {
    if (order.kidnapDelivery?.officeId !== b.id) continue;
    const captive = w.people[order.kidnapDelivery.victimId];
    const altOffice = nearestOffice(w, gangId, captive?.pos ?? w.lots[b.lotId].center);
    if (altOffice && altOffice.id !== b.id) {
      order.kidnapDelivery.officeId = altOffice.id;
      if (captive?.captivity) captive.captivity.officeId = altOffice.id;
      for (const actor of orderActors(w, order)) {
        setDestination(w, actor, buildingDoor(w, altOffice));
      }
    } else {
      finishOrder(w, order, 'The safe house was shut down before delivery.');
    }
  }
  forgetWhatWasThere(b, gangId);
  stopBusinessGuards(w, b, 'The business was shut down.');
  resetBusinessInvestigation(w, b);
  delete b.ceasedWeek; delete b.resumeTradingWeek;
  delete b.fireWeek;
  delete b.repairCompleteWeek;
  delete b.driveBySuppressedUntil;
  delete b.embargoGangId;
  delete b.unionCooldownUntil;
  delete b.strikeUntil;
  delete b.strikeByGangId;
  b.stock = { liquor: 0, stolen: 0, counterfeit: 0 };
  delete b.legalStock; delete b.legalProduction; delete b.freightTrucks; delete b.freightPolicy;
  const ownerGang = w.gangs[gangId];
  if (
    ownerGang?.activeVenture &&
    (ownerGang.activeVenture.frontBuildingId === b.id || ownerGang.activeVenture.centreBuildingId === b.id)
  ) {
    delete ownerGang.activeVenture;
  }
  if (backRoom) {
    b.ownerGangId = null;
    b.cover = 0;
    if (w.specialistJobs) {
      for (const [jid, job] of Object.entries(w.specialistJobs)) {
        if (job.auditBuildingId === b.id && job.state !== 'done' && job.state !== 'failed') {
          delete w.specialistJobs[Number(jid)];
        }
      }
    }
    return ok('The illegal operation has been closed down.');
  }
  return ok('The site has been closed down.');
}

export function quoteBuildingSale(w: WorldState, gangId: ID, buildingId: ID):
  { ok: true; value: number } | { ok: false; error: string } {
  const gang = w.gangs[gangId];
  const b = w.buildings[buildingId];
  if (!gang || !b || b.ownerGangId !== gangId) return { ok: false, error: 'That is not yours.' };
  if (b.cls === 'illegal') return { ok: false, error: 'Shut the illegal business down before selling the land.' };
  if (b.hidesId != null) return { ok: false, error: 'Shut the illegal business down first.' };
  if (b.isHQ) return { ok: false, error: 'You cannot sell your headquarters.' };
  let value = buildingValue(w, b);
  if (b.state === 'damaged') value = Math.round(value * 0.4);
  return { ok: true, value };
}

export function sellBuilding(w: WorldState, gangId: ID, buildingId: ID, acceptedPrice?: number): ApiResult {
  const offer = quoteBuildingSale(w, gangId, buildingId);
  if (!offer.ok) return offer;
  if (acceptedPrice != null && (!Number.isFinite(acceptedPrice) || acceptedPrice !== offer.value))
    return fail('The offer has changed. Ask for a new price before selling.');
  const b = w.buildings[buildingId], gang = w.gangs[gangId], value = offer.value;
  if (b.managerId != null) {
    const mgr = w.people[b.managerId];
    if (mgr) {
      mgr.buildingId = null;
      if (mgr.status === 'active') { mgr.pos = buildingDoor(w, b); sendHome(w, mgr); }
      if (mgr.status !== 'dead' && !gang.poolIds.includes(mgr.id)) gang.poolIds.push(mgr.id);
    }
    b.managerId = null;
  }
  if (b.frontId != null) {
    const front = w.buildings[b.frontId];
    if (front) front.hidesId = null;
    b.frontId = null;
  }
  b.ownerGangId = null;
  ejectCompromisedHideoutOccupants(w, b, 'premises sold');
  delete b.freightTrucks; delete b.freightPolicy;
  delete b.resumeTradingWeek;
  delete b.driveBySuppressedUntil;
  delete b.embargoGangId;
  ensureUnionBossSeated(w, b);
  stopBusinessGuards(w, b, 'The business was sold.');
  receiveAssetCash(w, gang, value, b.acquisitionCost ?? value);
  delete b.acquisitionCost;
  if (
    gang.activeVenture &&
    (gang.activeVenture.frontBuildingId === b.id || gang.activeVenture.centreBuildingId === b.id)
  ) {
    delete gang.activeVenture;
  }
  reportBusinessMove(w, gangId, b, 'sold');
  return ok(`Sold for ${value.toLocaleString('en-US')}.`);
}

export {
  callWildcatStrike,
  settleWildcatStrike,
  setUnionEmbargo,
  STRIKE_SETTLEMENT_COST,
  WILDCAT_STRIKE_COST,
};
