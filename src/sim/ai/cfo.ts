import * as api from '../api';
import {
  bribePrice,
  CLERK_JURY_BRIBE_COST,
  CLERK_PAYROLL_WEEKLY_COST,
  dismissCourtClerk,
  dismissPoliceOfficer,
  sackPerson,
  sellWeapon,
  shutdownBuilding,
} from '../api';
import { premisesAskingPrice } from '../execution';
import { businessCarryingCost } from '../businessState';
import { campaignMinute, FULL_DAY_MINUTES } from '../calendar';
import { ECONOMY_MULT, VEHICLE_ORDER } from '../constants';
import { BUILDING_BY_ID } from '../data/buildings';
import { peopleList } from '../entityLists';
import { currentFinances, skimRate } from '../finances';
import { goodsRetailer } from '../goodsStorage';
import { controlledUnionsOf, isBuildingOnStrike, weeklyUnionDuesSkim } from '../laborUnions';
import { originalSkimFraction } from '../originalWages';
import { prisonCommissaryWeeklyCost } from '../prison';
import { specialistJobActive } from '../specialistJobs';
import {
  isLoanSharkDampenedByResentment,
  managerSkillScoreForType,
  slumRacketMultiplier,
} from '../systems/economy';
import { campaignWeeklyCost } from '../systems/politics';
import type { Building, Gang, ID, Team, VehicleId, WeaponId, WorldState } from '../types';
import { allBuildings, gangMembers, ownedBuildings, teamsOf } from '../world';
import { gangDoctrine } from './doctrines';

export const FOOT_CREW_RACKET_CAPACITY = 14;
export const MOBILE_CREW_RACKET_CAPACITY = 24;

const OPEN_ORDER_STATES = new Set(['queued', 'travelling', 'executing', 'waiting']);

export interface GangFinancialSnapshot {
  gangId: ID;
  activeCrews: number;
  mobileCrews: number;
  hasMinimumStreetCrew: boolean;
  hasUrgentLeadershipCase: boolean;
  collectionCapacity: number;
  protectedShopCount: number;
  uncollectedShopCount: number;
  expectedBusinessProfit: number;
  expectedUnionDuesSkim: number;
  expectedProtectionRevenue: number;
  realisticWeeklyRevenue: number;
  weeklyWageBill: number;
  policeRetainerBill: number;
  courtClerkRetainerBill: number;
  freightUpkeep: number;
  closedSiteUpkeep: number;
  campaignUpkeep: number;
  fixedWeeklyOverhead: number;
  payrollCapLimit: number;
  estimatedSundayTaxAccruedSoFar: number;
  projectedFullWeekTax: number;
  committedCash: number;
  committedCapitalCash: number;
  availableLiquidCash: number;
  operatingReserve: number;
  freeCashAboveReserve: number;
  ventureTarget: number;
  ventureEscrow: number;
  ventureSavings: number;
  weeklyDiscretionaryCap: number;
  weeklyDiscretionarySpent: number;
  discretionaryCash: number;
  ventureReadyCash: number;
}

export function isCrewOperational(w: WorldState, team: Team): boolean {
  const lt = w.people[team.lieutenantId];
  return !!lt && (lt.status === 'active' || lt.status === 'beaten');
}

export function crewHasVehicle(team: Team): boolean {
  return VEHICLE_ORDER.some((vid) => (team.vehicles[vid] ?? 0) > 0);
}

function splitCommittedCash(w: WorldState, gang: Gang): { capital: number; operating: number } {
  let capital = 0;
  let operating = 0;

  for (const o of Object.values(w.orders)) {
    if (o.gangId !== gang.id || o.isStreetOrder || !OPEN_ORDER_STATES.has(o.state)) continue;
    if (o.type === 'buyPremises') {
      const siteId = o.targetBuildingIds[0];
      const site = siteId != null ? w.buildings[siteId] : undefined;
      if (site && site.ownerGangId == null && site.state !== 'destroyed') {
        capital += premisesAskingPrice(w, site);
      }
    } else if (o.type === 'setUpBusiness') {
      const def = o.opts.businessTypeId ? BUILDING_BY_ID[o.opts.businessTypeId] : undefined;
      if (def) capital += def.cost;
    } else if (o.type === 'donate') {
      operating += Math.max(0, o.opts.amount ?? 0);
    } else if (o.type === 'bribe' && o.targetPersonId != null) {
      const target = w.people[o.targetPersonId];
      if (target) operating += Math.max(0, bribePrice(w, target, gang.id));
    }
  }

  for (const j of Object.values(w.specialistJobs ?? {})) {
    if (j.gangId !== gang.id || !specialistJobActive(j)) continue;
    if (j.type === 'bribeOfficials') {
      if (j.quotedPrice > 0) {
        operating += j.quotedPrice;
      } else if (j.targetPersonId != null && w.people[j.targetPersonId]) {
        operating += Math.max(0, bribePrice(w, w.people[j.targetPersonId], gang.id));
      }
    } else if (j.type === 'employPolice') {
      operating += j.targetPersonId != null ? 220 : Math.max(1, j.blockIds.length) * 300;
    } else if (j.type === 'bribeClerkJury') {
      operating += j.quotedPrice > 0 ? j.quotedPrice : CLERK_JURY_BRIBE_COST;
    } else if (j.type === 'employCourtClerk') {
      operating += j.quotedPrice > 0 ? j.quotedPrice : CLERK_PAYROLL_WEEKLY_COST;
    }
  }

  for (const offer of w.diplomacyOffers ?? []) {
    if (offer.status === 'pending' && offer.kind === 'truceOffer' && offer.fromGangId === gang.id) {
      operating += Math.max(0, offer.cashDemand);
    }
  }

  return { capital: Math.round(capital), operating: Math.round(operating) };
}

/**
 * Total cash already committed to in-flight orders (`buyPremises`, `setUpBusiness`,
 * `donate`, `bribe`), active `specialistJobs`, and outgoing `truceOffer` escrows.
 * Subtracted BEFORE any downstream AI system checks `gang.cash` affordability.
 */
export function committedOrderCash(w: WorldState, gang: Gang): number {
  const { capital, operating } = splitCommittedCash(w, gang);
  return capital + operating;
}

/**
 * Deterministic expected weekly net profit of an owned building (no RNG draw).
 */
export function estimateOwnedBuildingWeeklyProfit(w: WorldState, gang: Gang, b: Building): number {
  if (
    b.isHQ ||
    b.state !== 'trading' ||
    b.fbiClosedWeek != null ||
    b.cls === 'municipal' ||
    b.cls === 'empty' ||
    isBuildingOnStrike(w, b)
  ) {
    return 0;
  }
  const def = BUILDING_BY_ID[b.typeId];
  if (!def) return 0;

  const blk = w.blocks[b.blockId];
  const econ = ECONOMY_MULT[w.options.economy] ?? 1;
  const isSlumRacket = def.id === 'numbersRacket' || def.id === 'loanShark';
  const locFactor = isSlumRacket
    ? slumRacketMultiplier(w, b, def.id).mult
    : (0.55 + (blk?.landValue ?? 40) / 110) * (1 - Math.min(0.35, (blk?.squalor ?? 30) / 220));

  let profit = def.profit * econ * locFactor;

  if (def.id === 'loanShark' && profit > 0 && isLoanSharkDampenedByResentment(w, b)) {
    profit *= 0.85;
  }

  if (def.id === 'speakeasy') {
    const supply = Math.min(1, b.stock.liquor / 40);
    profit *= 0.25 + supply * 0.75;
  } else if (def.id === 'jazzClub') {
    const supply = Math.min(1, b.stock.liquor / 20);
    profit *= 0.65 + supply * 0.35;
  } else if (def.id === 'butchers') {
    profit *= 0.7 + Math.min(1, (b.legalStock?.meat ?? 0) / 20) * 0.3;
  } else if (def.id === 'restaurant') {
    profit *= 0.8 + Math.min(1, (b.legalStock?.meat ?? 0) / 15) * 0.2;
  }

  if (def.id === 'teamsters' && controlledUnionsOf(w, gang.id).length > 0) {
    profit *= 1.3;
  }

  if (b.cls !== 'illegal') {
    if (b.stock.counterfeit > 0 && goodsRetailer(b, 'counterfeit')) {
      profit += Math.min(b.stock.counterfeit, 2) * 620;
    }
    if (b.stock.stolen > 0 && goodsRetailer(b, 'stolen')) {
      profit += Math.min(b.stock.stolen, 12) * 40;
    }
  }

  if (b.managerId != null && w.people[b.managerId]?.status === 'active') {
    const mgr = w.people[b.managerId];
    if (profit > 0) {
      profit *= 0.45 + managerSkillScoreForType(mgr.skills, def.id);
      const skim = w.cityLayout?.original
        ? originalSkimFraction(mgr, gang.id)
        : skimRate(mgr.loyalty, mgr.skills.organization);
      profit *= 1 - skim;
    }
  } else if (profit > 0) {
    // Unmanaged premise: conservative discount so AI prioritizes assigning a manager.
    profit *= 0.55;
  }

  const nowMin = campaignMinute(w);
  if (
    profit > 0 &&
    ((b.driveBySuppressedUntil ?? 0) > nowMin ||
      (b.frontId != null && (w.buildings[b.frontId]?.driveBySuppressedUntil ?? 0) > nowMin))
  ) {
    profit *= 0.58;
  }

  return Math.round(profit);
}

export function racketCollectionCapacity(w: WorldState, gang: Gang): {
  activeCrews: number;
  mobileCrews: number;
  collectionCapacity: number;
  hasMinimumStreetCrew: boolean;
} {
  let activeCrews = 0;
  let mobileCrews = 0;
  let collectionCapacity = 0;
  let hasMinimumStreetCrew = false;

  for (const team of teamsOf(w, gang)) {
    if (!isCrewOperational(w, team)) continue;
    activeCrews++;
    const mobile = crewHasVehicle(team);
    if (mobile) mobileCrews++;
    collectionCapacity += mobile ? MOBILE_CREW_RACKET_CAPACITY : FOOT_CREW_RACKET_CAPACITY;
    const activeHoods = team.memberIds.filter((id) => {
      const m = w.people[id];
      return m && (m.status === 'active' || m.status === 'beaten');
    }).length;
    if (activeHoods >= 2) hasMinimumStreetCrew = true;
  }

  return { activeCrews, mobileCrews, collectionCapacity, hasMinimumStreetCrew };
}

/**
 * Evaluate the gang's real-time P&L, tax liability, committed order escrow,
 * 70%/30% venture-vs-discretionary split, and payroll ceiling.
 */
export function evaluateGangFinances(w: WorldState, gang: Gang): GangFinancialSnapshot {
  const { activeCrews, mobileCrews, collectionCapacity, hasMinimumStreetCrew } =
    racketCollectionCapacity(w, gang);

  const owned = ownedBuildings(w, gang.id);
  let expectedBusinessProfit = 0;
  let freightUpkeep = 0;
  let closedSiteUpkeep = 0;

  for (const b of owned) {
    if (b.state === 'destroyed') continue;
    expectedBusinessProfit += estimateOwnedBuildingWeeklyProfit(w, gang, b);
    freightUpkeep += (b.freightTrucks ?? 0) * 150;
    if (b.state === 'ceased') {
      closedSiteUpkeep += businessCarryingCost(b);
    }
  }

  let expectedUnionDuesSkim = 0;
  for (const u of controlledUnionsOf(w, gang.id)) {
    if (isBuildingOnStrike(w, u)) continue;
    expectedUnionDuesSkim += weeklyUnionDuesSkim(w, u);
  }
  expectedBusinessProfit += expectedUnionDuesSkim;

  let protectedShopCount = 0;
  let uncollectedShopCount = 0;
  let totalProtectionWeekly = 0;
  for (const b of allBuildings(w)) {
    if (b.state !== 'trading' || b.protection?.gangId !== gang.id || b.protection.refusing) continue;
    protectedShopCount++;
    totalProtectionWeekly += b.protection.weekly;
    if (b.protection.collectedWeek !== w.week) uncollectedShopCount++;
  }
  const avgProtectionPayout = protectedShopCount > 0 ? totalProtectionWeekly / protectedShopCount : 0;
  const collectibleShops = Math.min(protectedShopCount, collectionCapacity);
  const expectedProtectionRevenue = Math.round(collectibleShops * avgProtectionPayout);

  const realisticWeeklyRevenue = Math.max(0, expectedBusinessProfit + expectedProtectionRevenue);

  let weeklyWageBill = 0;
  let commissaryUpkeep = 0;
  for (const p of gangMembers(w, gang)) {
    if (p.role === 'boss') continue;
    weeklyWageBill += p.pay;
    if (p.status === 'jailed' && p.commissaryEnabled) {
      commissaryUpkeep += prisonCommissaryWeeklyCost(p);
    }
  }

  let policeRetainerBill = 0;
  for (const id of gang.employedPoliceIds) {
    const cop = w.people[id];
    if (cop && cop.status === 'active') policeRetainerBill += cop.weeklyRetainer;
  }

  const courtClerkRetainerBill = gang.courtClerkPayroll ? CLERK_PAYROLL_WEEKLY_COST : 0;
  const campaignUpkeep = gang.runningForOffice ? campaignWeeklyCost(w, gang.id) : 0;
  const fixedWeeklyOverhead =
    weeklyWageBill +
    policeRetainerBill +
    courtClerkRetainerBill +
    freightUpkeep +
    closedSiteUpkeep +
    campaignUpkeep +
    commissaryUpkeep;

  const taxRate = w.cityLayout?.original ? 0.2 : 0.24;
  const report = currentFinances(w, gang);
  const weekProgress = Math.max(0, Math.min(1, w.minute / 10080));
  const accruedNetTaxable = Math.max(
    0,
    (report.taxableProfit ?? 0) - Math.round(fixedWeeklyOverhead * weekProgress),
  );
  const estimatedSundayTaxAccruedSoFar = Math.round(accruedNetTaxable * taxRate);
  const projectedFullWeekTax = Math.round(
    Math.max(0, realisticWeeklyRevenue - fixedWeeklyOverhead) * taxRate,
  );

  const { capital: committedCapitalCash, operating: committedOperatingCash } = splitCommittedCash(w, gang);
  const committedCash = committedCapitalCash + committedOperatingCash;
  const availableLiquidCash = Math.max(0, gang.cash - committedCash);
  const operatingReserve = Math.round(1.15 * weeklyWageBill + estimatedSundayTaxAccruedSoFar);
  const freeCashAboveReserve = Math.max(0, gang.cash - committedCash - operatingReserve);
  const preCapitalFreeCash = Math.max(0, gang.cash - committedOperatingCash - operatingReserve);

  const hasTradingIllicit = owned.some(
    (b) => !b.isHQ && b.cls === 'illegal' && b.state === 'trading' && b.fbiClosedWeek == null,
  );
  const fallbackSeedTarget = hasTradingIllicit ? 11000 : 8500;
  let ventureTarget = fallbackSeedTarget;
  if (gang.activeVenture) {
    const v = gang.activeVenture;
    const defCost = v.stage === 'acquireDepot' ? 0 : (BUILDING_BY_ID[v.targetTypeId]?.cost ?? 0);
    if (v.stage === 'acquireDepot') {
      const depotStep = v.targetCash > 0 ? v.targetCash : committedCapitalCash;
      ventureTarget = Math.max(depotStep, fallbackSeedTarget);
    } else if (v.stage === 'acquireFront') {
      const frontStep = v.targetCash > 0 ? v.targetCash : committedCapitalCash;
      const centreSite = v.centreBuildingId != null ? w.buildings[v.centreBuildingId] : undefined;
      const centreStep = centreSite
        ? centreSite.ownerGangId === gang.id ? 0 : premisesAskingPrice(w, centreSite)
        : 0;
      // Buying the front (plus any legacy centre lot) must leave enough escrow to complete the fit-out.
      ventureTarget = frontStep + centreStep + defCost;
    } else if (v.stage === 'acquireCentreLot') {
      const centreStep = v.targetCash > 0 ? v.targetCash : committedCapitalCash;
      ventureTarget = centreStep + defCost;
    } else {
      ventureTarget = v.targetCash > 0 ? v.targetCash : Math.max(defCost, committedCapitalCash);
    }
    if (
      v.targetTypeId === 'whorehouse' &&
      gangDoctrine(w, gang) === 'syndicate' &&
      !owned.some((b) => b.typeId === 'casino' && b.state !== 'destroyed')
    ) {
      // Retain the next fit-out through payment for this one. Discretionary
      // jobs can be booked while construction is still in flight.
      ventureTarget += BUILDING_BY_ID.casino.cost;
    }
  }

  // Strictly monotonic ratcheting escrow: locks >= 80% of peak `preCapitalFreeCash` up to
  // `ventureTarget` and NEVER shrinks downward when stages transition or orders enter flight!
  const newlyLocked =
    ventureTarget > 0
      ? preCapitalFreeCash >= ventureTarget
        ? ventureTarget
        : Math.min(ventureTarget, Math.floor(preCapitalFreeCash * 0.8))
      : 0;
  const ventureEscrow = Math.max(gang.ventureEscrow ?? 0, newlyLocked);
  const ventureSavings = Math.max(0, ventureEscrow - committedCapitalCash);
  const rawDiscretionary = Math.max(0, freeCashAboveReserve - ventureSavings);

  const lastRep = gang.lastFinanceReport;
  const realizedLastWeekNet = lastRep
    ? Math.max(
        0,
        lastRep.income.legal +
          lastRep.income.illegal +
          lastRep.income.protection -
          lastRep.costs.wages -
          lastRep.costs.upkeep -
          lastRep.costs.tax,
      )
    : Math.max(0, realisticWeeklyRevenue - fixedWeeklyOverhead - projectedFullWeekTax);
  const weeklyDiscretionaryCap = Math.round(0.22 * Math.max(realizedLastWeekNet, 1600));
  const weeklyDiscretionarySpent = gang.weeklyDiscretionarySpent ?? 0;
  const stillSavingForVenture =
    ventureTarget > 0 && preCapitalFreeCash < ventureTarget + 2000;
  const discretionaryCash = stillSavingForVenture
    ? Math.min(rawDiscretionary, Math.max(0, weeklyDiscretionaryCap - weeklyDiscretionarySpent))
    : rawDiscretionary;
  const ventureReadyCash = freeCashAboveReserve;

  const leadershipIds = new Set<ID>([
    gang.bossId,
    ...teamsOf(w, gang).map((t) => t.lieutenantId),
  ]);
  const hasUrgentLeadershipCase =
    Object.values(w.cases).some(
      (c) =>
        c.gangId === gang.id &&
        (c.status === 'awaiting' || c.status === 'onTrial') &&
        leadershipIds.has(c.defendantId),
    ) ||
    peopleList(w).some(
      (p) =>
        p.gangId === gang.id &&
        (p.status === 'arrested' || p.status === 'onTrial') &&
        leadershipIds.has(p.id),
    );

  const payrollCapLimit = Math.round(0.55 * Math.max(realisticWeeklyRevenue, 1200));

  return {
    gangId: gang.id,
    activeCrews,
    mobileCrews,
    hasMinimumStreetCrew,
    hasUrgentLeadershipCase,
    collectionCapacity,
    protectedShopCount,
    uncollectedShopCount,
    expectedBusinessProfit,
    expectedUnionDuesSkim,
    expectedProtectionRevenue,
    realisticWeeklyRevenue,
    weeklyWageBill,
    policeRetainerBill,
    courtClerkRetainerBill,
    freightUpkeep,
    closedSiteUpkeep,
    campaignUpkeep,
    fixedWeeklyOverhead,
    payrollCapLimit,
    estimatedSundayTaxAccruedSoFar,
    projectedFullWeekTax,
    committedCash,
    committedCapitalCash,
    availableLiquidCash,
    operatingReserve,
    freeCashAboveReserve,
    ventureTarget,
    ventureEscrow,
    ventureSavings,
    weeklyDiscretionaryCap,
    weeklyDiscretionarySpent,
    discretionaryCash,
    ventureReadyCash,
  };
}

/**
 * Persist the ratcheted `ventureEscrow` watermark onto `gang` so subsequent days
 * never re-expose already-locked venture capital as discretionary cash.
 */
export function ratchetVentureEscrow(w: WorldState, gang: Gang): GangFinancialSnapshot {
  const fin = evaluateGangFinances(w, gang);
  gang.ventureEscrow = fin.ventureEscrow;
  return fin;
}

/**
 * Authorized emergency release from `ventureEscrow` ONLY for genuine leadership
 * felony trial/detention/captivity emergencies (while still protecting `operatingReserve`).
 */
export function releaseVentureEscrowForEmergency(
  w: WorldState,
  gang: Gang,
  neededAmount: number,
): boolean {
  const fin = evaluateGangFinances(w, gang);
  if (fin.freeCashAboveReserve < neededAmount) return false;
  const maxRemainingEscrow = Math.max(
    0,
    fin.freeCashAboveReserve - neededAmount + fin.committedCapitalCash,
  );
  if ((gang.ventureEscrow ?? 0) > maxRemainingEscrow) {
    gang.ventureEscrow = maxRemainingEscrow;
  }
  return true;
}

export function canAffordPayrollExpansion(
  fin: GangFinancialSnapshot,
  extraWeeklyCost: number,
  purpose: 'coreCrew' | 'lawyerCrisis' | 'specialist' | 'hood' | 'policeRetainer',
): boolean {
  if (purpose === 'coreCrew' && !fin.hasMinimumStreetCrew) return true;
  if (purpose === 'lawyerCrisis' && fin.hasUrgentLeadershipCase) return true;
  return fin.fixedWeeklyOverhead + extraWeeklyCost <= fin.payrollCapLimit;
}

function countTotalGangVehicles(w: WorldState, gang: Gang): number {
  const sumCache = (rec: Record<string, number>) =>
    Object.values(rec).reduce((acc, n) => acc + n, 0);
  return (
    sumCache(gang.vehicles) +
    teamsOf(w, gang).reduce((acc, t) => acc + sumCache(t.vehicles), 0)
  );
}

/**
 * Smart weekend solvency trim replacing the broken 06:00 fire-sale panic:
 * - NEVER disarms active crews;
 * - NEVER sells the gang's last operational car while street crews exist;
 * - NEVER fire-sales buildings mid-week (Mon–Fri) unless `activeCrews === 0` and cash `< $700`;
 * - On Saturday/Sunday (`day >= 5`) if facing genuine Sunday default, trims surplus
 *   payroll cops & idle pool hoods first, then spare HQ cache weapons/2nd+ cars,
 *   and only liquidates a non-HQ secondary property as a last resort.
 */
export function rebalanceSolvency(w: WorldState, gang: Gang): void {
  const day = Math.floor(w.minute / FULL_DAY_MINUTES);
  let fin = evaluateGangFinances(w, gang);

  const crewlessRebuildNeeded = fin.activeCrews === 0 && fin.availableLiquidCash < 700;
  const sundayObligationOf = (snap: GangFinancialSnapshot) =>
    snap.weeklyWageBill +
    snap.policeRetainerBill +
    snap.courtClerkRetainerBill +
    snap.freightUpkeep +
    snap.closedSiteUpkeep +
    snap.estimatedSundayTaxAccruedSoFar;
  const sundayObligation = sundayObligationOf(fin);
  const weekendShortfall = day >= 5 && fin.availableLiquidCash < sundayObligation;
  const acutePayrollCrisis =
    fin.availableLiquidCash === 0 &&
    fin.weeklyWageBill >= Math.max(4000, fin.realisticWeeklyRevenue * 3 + 1500);

  if (!crewlessRebuildNeeded && !weekendShortfall && !acutePayrollCrisis) return;

  const targetLiquid = crewlessRebuildNeeded ? 900 : sundayObligation;
  const liquidNow = () => Math.max(0, gang.cash - committedOrderCash(w, gang));

  // Release `ventureEscrow` down to remaining free cash above the weekend/rebuild obligation.
  if (gang.ventureEscrow != null) {
    gang.ventureEscrow = Math.min(gang.ventureEscrow, Math.max(0, liquidNow() - targetLiquid));
  }

  // 1. Trim non-essential payroll cops first (reduces Sunday upkeep bill immediately).
  if (gang.employedPoliceIds.length > 0) {
    for (const copId of [...gang.employedPoliceIds]) {
      fin = evaluateGangFinances(w, gang);
      const currentObligation = crewlessRebuildNeeded ? targetLiquid : sundayObligationOf(fin);
      if (liquidNow() >= currentObligation) return;
      dismissPoliceOfficer(w, gang.id, copId);
    }
  }

  // 1b. Dismiss standing Courthouse Clerk payroll retainer before selling gear or property.
  if (gang.courtClerkPayroll) {
    fin = evaluateGangFinances(w, gang);
    const currentObligation = crewlessRebuildNeeded ? targetLiquid : sundayObligationOf(fin);
    if (liquidNow() >= currentObligation) return;
    dismissCourtClerk(w, gang.id);
  }

  // 1c. Release surplus unassigned Building Guard Roster hoods (`assignedGuardBuildingId == null`).
  const idleGuardHoods = (gang.guardPoolIds ?? [])
    .map((id) => w.people[id])
    .filter(
      (p) =>
        p &&
        p.role === 'hood' &&
        p.status === 'active' &&
        p.assignedGuardBuildingId == null &&
        p.orderId == null &&
        !p.streetOrder &&
        p.resumeOrderId == null,
    );
  while (idleGuardHoods.length > 0) {
    fin = evaluateGangFinances(w, gang);
    const currentObligation = crewlessRebuildNeeded ? targetLiquid : sundayObligationOf(fin);
    if (liquidNow() >= currentObligation) return;
    const drop = idleGuardHoods.pop()!;
    sackPerson(w, gang.id, drop.id);
  }

  // 2. Release surplus unassigned idle `poolIds` hoods (keeping 1 if needed for unstaffed premise or crew rebuild).
  const unstaffedOwned = ownedBuildings(w, gang.id).filter(
    (b) => !b.isHQ && b.cls !== 'empty' && b.state === 'trading' && b.fbiClosedWeek == null && b.managerId == null,
  ).length;
  const keepPool = fin.activeCrews === 0 ? 2 : Math.min(1, unstaffedOwned);
  const idlePoolHoods = gang.poolIds
    .map((id) => w.people[id])
    .filter(
      (p) =>
        p &&
        p.role === 'hood' &&
        p.status === 'active' &&
        p.buildingId == null &&
        p.orderId == null &&
        !p.streetOrder &&
        p.resumeOrderId == null,
    );
  while (idlePoolHoods.length > keepPool) {
    fin = evaluateGangFinances(w, gang);
    const currentObligation = crewlessRebuildNeeded ? targetLiquid : sundayObligationOf(fin);
    if (liquidNow() >= currentObligation) return;
    const drop = idlePoolHoods.pop()!;
    sackPerson(w, gang.id, drop.id);
  }

  // 3. Sell UNASSIGNED spare HQ cache weapons ONLY (NEVER disarm active street crews!).
  const weaponOrder: WeaponId[] = ['pistol', 'shotgun', 'rifle', 'tommy', 'twinPistols', 'explosives'];
  for (const wid of weaponOrder) {
    while (liquidNow() < targetLiquid && (gang.weapons[wid] ?? 0) > 0) {
      if (!sellWeapon(w, gang.id, wid).ok) break;
    }
  }
  if (liquidNow() >= targetLiquid) return;

  // 4. Sell UNASSIGNED spare HQ cache vehicles ONLY while preserving at least 1 car per active crew
  //    (unless facing an acute $0-cash payroll default emergency, where crew vehicles are also liquidated).
  const minCarsToKeep =
    acutePayrollCrisis ? 0 : fin.activeCrews > 0 ? Math.max(1, Math.min(fin.activeCrews, 1)) : 0;
  const vehicleOrder: VehicleId[] = acutePayrollCrisis
    ? VEHICLE_ORDER
    : ['armoredLimo', 'speedster', 'touringSedan', 'panelVan', 'coupe', 'truck'];
  for (const vid of vehicleOrder) {
    while (
      liquidNow() < targetLiquid &&
      (gang.vehicles[vid] ?? 0) > 0 &&
      countTotalGangVehicles(w, gang) > minCarsToKeep
    ) {
      if (!api.sellVehicle(w, gang.id, vid).ok) break;
    }
    if (acutePayrollCrisis) {
      for (const t of teamsOf(w, gang)) {
        while (liquidNow() < targetLiquid && (t.vehicles[vid] ?? 0) > 0) {
          if (!api.sellVehicle(w, gang.id, vid, t.id).ok) break;
        }
      }
    }
  }
  if (liquidNow() >= targetLiquid) return;

  // 5. Property liquidation ONLY when crewless & broke (`crewlessRebuildNeeded`), acute payroll default,
  //    or on Sunday (`day >= 6`) facing severe payroll default (`liquidNow() < fin.weeklyWageBill * 0.5`).
  const severeSundayDefault = day >= 6 && liquidNow() < fin.weeklyWageBill * 0.5;
  if (!crewlessRebuildNeeded && !severeSundayDefault && !acutePayrollCrisis) return;

  const protectedVentureIds = new Set<ID>();
  if (!crewlessRebuildNeeded && gang.activeVenture) {
    if (gang.activeVenture.frontBuildingId != null) protectedVentureIds.add(gang.activeVenture.frontBuildingId);
    if (gang.activeVenture.centreBuildingId != null) protectedVentureIds.add(gang.activeVenture.centreBuildingId);
  }

  const sellable = ownedBuildings(w, gang.id)
    .filter(
      (b) =>
        !b.isHQ &&
        b.hidesId == null &&
        b.cls !== 'illegal' &&
        !protectedVentureIds.has(b.id),
    )
    .sort((a, b) => estimateOwnedBuildingWeeklyProfit(w, gang, a) - estimateOwnedBuildingWeeklyProfit(w, gang, b));

  for (const b of sellable) {
    if (liquidNow() >= targetLiquid) return;
    api.sellBuilding(w, gang.id, b.id);
  }

  // If completely crewless and all non-HQ fronts hide a back-lot business, shut down the weakest non-HQ
  // back-lot operation and sell its front so the gang can hire a street crew instead of staying a ghost.
  if (crewlessRebuildNeeded && liquidNow() < targetLiquid) {
    const backLots = ownedBuildings(w, gang.id)
      .filter((b) => !b.isHQ && b.cls === 'illegal' && b.frontId != null && !w.buildings[b.frontId]?.isHQ)
      .sort((a, b) => estimateOwnedBuildingWeeklyProfit(w, gang, a) - estimateOwnedBuildingWeeklyProfit(w, gang, b));
    for (const back of backLots) {
      if (liquidNow() >= targetLiquid) break;
      const frontId = back.frontId!;
      if (shutdownBuilding(w, gang.id, back.id).ok) {
        api.sellBuilding(w, gang.id, frontId);
      }
    }
  }
}

export const SyndicateCFO = {
  committedOrderCash,
  estimateOwnedBuildingWeeklyProfit,
  racketCollectionCapacity,
  evaluateGangFinances,
  ratchetVentureEscrow,
  releaseVentureEscrowForEmergency,
  canAffordPayrollExpansion,
  rebalanceSolvency,
};
