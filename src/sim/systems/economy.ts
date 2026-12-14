import { effectiveHostility, fearOf, hostilityOf, LEFT_GANG, opinionSet, setAttitude, shiftAttitude } from '../attitudes';
import { ECONOMY_MULT } from '../constants';
import { goodsRetailer } from '../goodsStorage';
import {
  controlledUnionsOf,
  controllingUnionGangId,
  ensureUnionBossSeated,
  isBuildingOnStrike,
  tradeUnions,
  weeklyUnionDuesSkim,
} from '../laborUnions';
import { releaseAssignedBuildingGuard } from '../buildingGuards';
import { BUILDING_BY_ID } from '../data/buildings';
import { addMessage } from '../events';
import { currentFinances, payCash, receiveCash, recordRiskyIncome, recordTakings, settleCourtClerkPayroll, skimRate } from '../finances';
import { ORIGINAL_DESERTION_LOYALTY, originalRetainerFloor, originalSkimFraction, originalWeeklyWage } from '../originalWages';
import { businessCarryingCost } from '../businessState';
import { rememberAccountantTax } from './taxes';
export { skimRate } from '../finances';
import { reclaimStaffVehicle } from '../specialists';
import { settleElectionCampaign, withdrawUnavailableCandidates } from './politics';
import type { Rng } from '../rng';
import type { Building, Gang, ID, Person, WorldState } from '../types';
import { disbandTeam, finishOrder, orderActors, releaseGuardPost } from '../execution';
import { recoverExportGoods } from '../exportGoods';
import { clearDestination } from '../movement';
import { prisonCommissaryWeeklyCost } from '../prison';
import { cancelSpecialistVisits } from '../specialistJobs';
import { leaveStreetBuilding } from '../streetBuilding';
import { cancelTramTrip } from '../tramCommute';
import { alight } from '../transport';
import { allBuildings, buildingDoor, gangMembers, ownedBuildings, teamsOf } from '../world';
import { campaignMinute, FULL_DAY_MINUTES, weekDuration } from '../calendar';

export interface NeighborhoodDensity {
  tenementCount: number;
  industrialCount: number;
}

/** Count standing tenement/residential and industrial parcels within Chebyshev radius <= 2 blocks. */
export function tenementAndIndustrialDensity(w: WorldState, blockId: ID): NeighborhoodDensity {
  const rootId = w.blocks[blockId]?.layout?.mergedInto ?? blockId;
  const blk = w.blocks[rootId];
  if (!blk) return { tenementCount: 0, industrialCount: 0 };
  const spanX = blk.layout?.spanX ?? 1;
  const spanY = blk.layout?.spanY ?? 1;
  const minGx = Math.max(0, blk.gx - 2);
  const maxGx = Math.min(w.gridW - 1, blk.gx + spanX - 1 + 2);
  const minGy = Math.max(0, blk.gy - 2);
  const maxGy = Math.min(w.gridH - 1, blk.gy + spanY - 1 + 2);
  const visitedBlocks = new Set<ID>();
  let tenementCount = 0;
  let industrialCount = 0;
  for (let gy = minGy; gy <= maxGy; gy++) {
    for (let gx = minGx; gx <= maxGx; gx++) {
      const cell = w.blocks[gy * w.gridW + gx];
      if (!cell) continue;
      const nbId = cell.layout?.mergedInto ?? cell.id;
      if (visitedBlocks.has(nbId)) continue;
      visitedBlocks.add(nbId);
      const nb = w.blocks[nbId];
      if (!nb) continue;
      for (const lotId of nb.lotIds) {
        const site = w.buildings[w.lots[lotId]?.buildingId];
        if (!site || site.state === 'destroyed') continue;
        if (site.cls === 'tenement' || site.typeId === 'residence') tenementCount++;
        else if (site.cls === 'industrial') industrialCount++;
      }
    }
  }
  return { tenementCount, industrialCount };
}

/**
 * Pure location & working-class density multiplier for `numbersRacket` (Policy Bank)
 * and `loanShark` (Six-for-Five Shylocking), inverting `blk.squalor` so tenement and
 * dockside neighborhoods thrive instead of suffering downtown commercial penalties.
 */
export function slumRacketMultiplier(
  w: WorldState,
  b: Pick<Building, 'blockId' | 'typeId'>,
  forTypeId: string = b.typeId,
): { mult: number; label: string; tenementCount: number; industrialCount: number } {
  const blk = w.blocks[w.blocks[b.blockId]?.layout?.mergedInto ?? b.blockId] ?? w.blocks[b.blockId];
  const squalor = blk?.squalor ?? 0;
  const { tenementCount, industrialCount } = tenementAndIndustrialDensity(w, b.blockId);

  if (forTypeId === 'numbersRacket') {
    const raw =
      (0.78 + Math.min(0.55, squalor / 155)) *
      (0.85 + Math.min(0.45, tenementCount / 22));
    const mult = Math.max(0.65, Math.min(1.75, raw));
    const deltaPct = Math.round((mult - 1) * 100);
    const sign = deltaPct >= 0 ? `+${deltaPct}%` : `${deltaPct}%`;
    const label =
      mult >= 1.25
        ? `Tenement Density: High — Ideal for Numbers Racket (${sign})`
        : mult >= 1.0
          ? `Tenement Neighborhood — Solid Numbers Racket turf (${sign})`
          : `Low Tenement Density — Weak Numbers Racket volume (${sign})`;
    return { mult, label, tenementCount, industrialCount };
  }

  if (forTypeId === 'loanShark') {
    const raw =
      (0.80 + Math.min(0.45, squalor / 180)) *
      (0.85 + Math.min(0.45, (tenementCount * 0.6 + industrialCount * 1.4) / 18));
    const mult = Math.max(0.70, Math.min(1.70, raw));
    const deltaPct = Math.round((mult - 1) * 100);
    const sign = deltaPct >= 0 ? `+${deltaPct}%` : `${deltaPct}%`;
    const label =
      mult >= 1.22
        ? `Working-Class District — Strong Loan Shark demand (${sign})`
        : mult >= 1.0
          ? `Mixed Working District — Steady Loan Shark demand (${sign})`
          : `Affluent / Quiet Sector — Lower Loan Shark demand (${sign})`;
    return { mult, label, tenementCount, industrialCount };
  }

  const location = 0.55 + (blk?.landValue ?? 40) / 110;
  const slum = 1 - Math.min(0.35, squalor / 220);
  const mult = location * slum;
  const deltaPct = Math.round((mult - 1) * 100);
  const sign = deltaPct >= 0 ? `+${deltaPct}%` : `${deltaPct}%`;
  return { mult, label: `Commercial location factor (${sign})`, tenementCount, industrialCount };
}

export function hasNearbyOwnedSoupKitchen(
  w: WorldState,
  gangId: ID,
  blockId: ID,
  radiusBlocks = 4,
): boolean {
  const origin = w.blocks[w.blocks[blockId]?.layout?.mergedInto ?? blockId] ?? w.blocks[blockId];
  if (!origin) return false;
  for (const site of ownedBuildings(w, gangId)) {
    if (site.typeId !== 'soupKitchen' || site.state !== 'trading' || site.fbiClosedWeek != null) continue;
    const sb = w.blocks[w.blocks[site.blockId]?.layout?.mergedInto ?? site.blockId] ?? w.blocks[site.blockId];
    if (!sb) continue;
    if (Math.max(Math.abs(sb.gx - origin.gx), Math.abs(sb.gy - origin.gy)) <= radiusBlocks) {
      return true;
    }
  }
  return false;
}

function hasRecentSectorCharityRelief(w: WorldState, gangId: ID, blockId: ID, radiusBlocks = 4): boolean {
  if (hasNearbyOwnedSoupKitchen(w, gangId, blockId, radiusBlocks)) return true;
  const origin = w.blocks[w.blocks[blockId]?.layout?.mergedInto ?? blockId] ?? w.blocks[blockId];
  if (!origin) return false;
  for (let i = w.news.length - 1; i >= 0; i--) {
    const item = w.news[i];
    if (item.week < w.week - 1) break;
    if (item.kind !== 'donation' || item.gangId !== gangId || item.buildingId == null) continue;
    const site = w.buildings[item.buildingId];
    const sb = site ? w.blocks[w.blocks[site.blockId]?.layout?.mergedInto ?? site.blockId] ?? w.blocks[site.blockId] : undefined;
    if (sb && Math.max(Math.abs(sb.gx - origin.gx), Math.abs(sb.gy - origin.gy)) <= radiusBlocks) {
      return true;
    }
  }
  return false;
}

function localProprietorsNearBlock(w: WorldState, blockId: ID, radiusBlocks = 1): { site: Building; owner: Person }[] {
  const origin = w.blocks[w.blocks[blockId]?.layout?.mergedInto ?? blockId] ?? w.blocks[blockId];
  if (!origin) return [];
  const spanX = origin.layout?.spanX ?? 1;
  const spanY = origin.layout?.spanY ?? 1;
  const minGx = Math.max(0, origin.gx - radiusBlocks);
  const maxGx = Math.min(w.gridW - 1, origin.gx + spanX - 1 + radiusBlocks);
  const minGy = Math.max(0, origin.gy - radiusBlocks);
  const maxGy = Math.min(w.gridH - 1, origin.gy + spanY - 1 + radiusBlocks);
  const visitedBlocks = new Set<ID>();
  const seenOwners = new Set<ID>();
  const out: { site: Building; owner: Person }[] = [];
  for (let gy = minGy; gy <= maxGy; gy++) {
    for (let gx = minGx; gx <= maxGx; gx++) {
      const cell = w.blocks[gy * w.gridW + gx];
      if (!cell) continue;
      const nbId = cell.layout?.mergedInto ?? cell.id;
      if (visitedBlocks.has(nbId)) continue;
      visitedBlocks.add(nbId);
      const nb = w.blocks[nbId];
      if (!nb) continue;
      for (const lotId of nb.lotIds) {
        const site = w.buildings[w.lots[lotId]?.buildingId];
        if (!site || site.state === 'destroyed' || site.ownerGangId != null || site.ownerPersonId == null) continue;
        const owner = w.people[site.ownerPersonId];
        if (!owner || owner.status === 'dead' || seenOwners.has(owner.id)) continue;
        seenOwners.add(owner.id);
        out.push({ site, owner });
      }
    }
  }
  return out;
}

export function managerSkillScoreForType(
  skills: Pick<Person['skills'], 'business' | 'organization' | 'intimidation'>,
  typeId: string,
): number {
  if (typeId === 'loanShark') return skills.intimidation * 0.13 + skills.business * 0.10;
  if (typeId === 'numbersRacket') return skills.organization * 0.13 + skills.business * 0.10;
  return skills.business * 0.16 + skills.organization * 0.05;
}

/** Bank a conservative share of each day's takings; Sunday's remainder is
 * closed in the ordinary weekly ledger. This keeps the longer RTS week funded. */
export function dailyBusinessIncome(w: WorldState, rng: Rng): void {
  if (w.minute <= 0 || w.minute >= weekDuration(w) || w.minute % FULL_DAY_MINUTES !== 0) return;
  for (const b of allBuildings(w)) {
    if (b.ownerGangId == null || b.state !== 'trading') continue;
    const gang = w.gangs[b.ownerGangId];
    if (!gang || gang.eliminated) continue;
    const blk = w.blocks[b.blockId];
    if (b.typeId === 'loanShark') {
      if (blk) blk.crimeHeat = Math.min(100, blk.crimeHeat + 2.5);
      const hasSoupKitchen = hasNearbyOwnedSoupKitchen(w, gang.id, b.blockId, 4);
      for (const { site, owner } of localProprietorsNearBlock(w, b.blockId, 1)) {
        if (site.protection != null) continue;
        shiftAttitude(owner, gang.id, hasSoupKitchen ? 0 : 3, 2);
      }
    } else if (b.typeId === 'numbersRacket') {
      if (blk) blk.crimeHeat = Math.min(100, blk.crimeHeat + 0.6);
    }
    const receipt = Math.max(0, Math.floor(businessProfit(w,b,rng) * .6 / 7));
    if (!receipt) continue;
    const mgr = b.managerId == null ? undefined : w.people[b.managerId];
    const rate = mgr ? w.cityLayout?.original ? originalSkimFraction(mgr, gang.id) : skimRate(mgr.loyalty, mgr.skills.organization) : 0;
    const declared = Math.round(receipt * (1 - rate));
    b.interimGross = (b.interimGross ?? b.interimIncome ?? 0) + receipt;
    b.interimIncome = (b.interimIncome ?? 0) + declared;
    if (mgr) recordTakings(w, mgr.id, receipt, declared, `building:${b.id}`);
    receiveCash(w,gang,b.cls === 'illegal' ? 'illegal' : 'legal',declared);
  }
}

export function isLoanSharkDampenedByResentment(w: WorldState, b: Building): boolean {
  if (b.typeId !== 'loanShark' || b.ownerGangId == null) return false;
  const locals = localProprietorsNearBlock(w, b.blockId, 1);
  if (locals.length === 0) return false;
  const avgBlockHostility =
    locals.reduce((sum, entry) => sum + hostilityOf(entry.owner, b.ownerGangId!), 0) / locals.length;
  return avgBlockHostility > 185 && !hasRecentSectorCharityRelief(w, b.ownerGangId, b.blockId, 4);
}

export function businessProfit(w: WorldState, b: Building, rng: Rng): number {
  const t = BUILDING_BY_ID[b.typeId];
  if (!t) return 0;
  if (b.state !== 'trading') return 0;
  if (b.cls === 'municipal') return 0;
  if (isBuildingOnStrike(w, b)) return 0;

  const blk = w.blocks[b.blockId];
  const econ = ECONOMY_MULT[w.options.economy];
  const market = rng.range(0.82, 1.2);
  const isSlumRacket = t.id === 'numbersRacket' || t.id === 'loanShark';
  const locFactor = isSlumRacket
    ? slumRacketMultiplier(w, b, t.id).mult
    : (0.55 + blk.landValue / 110) * (1 - Math.min(0.35, blk.squalor / 220));

  let profit = t.profit * econ * market * locFactor;

  if (t.id === 'loanShark' && profit > 0 && isLoanSharkDampenedByResentment(w, b)) {
    profit *= 0.85;
  }

  // A speakeasy is only worth having if there is liquor behind the bar.
  if (t.id === 'speakeasy') {
    const supply = Math.min(1, b.stock.liquor / 40);
    profit *= 0.25 + supply * 0.75;
  }
  if (t.id === 'jazzClub') {
    const supply = Math.min(1, b.stock.liquor / 20);
    profit *= 0.65 + supply * 0.35;
  }
  if (t.id === 'butchers') profit *= 0.7 + Math.min(1, (b.legalStock?.meat ?? 0) / 20) * 0.3;
  if (t.id === 'restaurant') profit *= 0.8 + Math.min(1, (b.legalStock?.meat ?? 0) / 15) * 0.2;
  if (['jazzClub', 'movieTheater', 'theater', 'bookmaker', 'whorehouse', 'casino'].includes(t.id)) {
    profit *= Math.min(1.4, 0.7 + (b.leisureVisits ?? 0) / 20);
  }

  if (t.id === 'teamsters' && b.ownerGangId != null && controlledUnionsOf(w, b.ownerGangId).length > 0) {
    profit *= 1.3;
  }

  if (b.ownerGangId != null && b.managerId != null && profit > 0) {
    const mgr = w.people[b.managerId];
    if (mgr) {
      profit *= 0.45 + managerSkillScoreForType(mgr.skills, t.id);
    }
  }
  const nowMin = campaignMinute(w);
  const suppressed =
    (b.driveBySuppressedUntil ?? 0) > nowMin ||
    (b.frontId != null && (w.buildings[b.frontId]?.driveBySuppressedUntil ?? 0) > nowMin);
  if (suppressed && profit > 0) {
    profit *= 0.58;
  }
  // A manager recalled to base takes the week's takings with him.
  if (b.ownerGangId != null && b.managerRecalledWeek === w.week) return 0;
  return Math.round(profit);
}

/** The full weekly financial settlement for every gang. */
export function weeklyEconomy(w: WorldState, rng: Rng): void {
  withdrawUnavailableCandidates(w);
  // Income booked during the working week — protection, raids, exports, sales —
  // is already in these totals; launchWeek is what clears them. Only the
  // wage and upkeep lines are recomputed here.
  for (const gang of Object.values(w.gangs)) {
    gang.lastWeekCosts = { wages: 0, purchases: gang.lastWeekCosts.purchases, upkeep: 0 };
  }

  // ---------------------------------------------------------- 3-week racket neglect decay
  for (const b of allBuildings(w)) {
    if (!b.protection) {
      if (b.uncollectedWeeks) delete b.uncollectedWeeks;
      continue;
    }
    if (b.ownerGangId === b.protection.gangId) {
      b.protection = null;
      delete b.uncollectedWeeks;
      continue;
    }
    if (b.state !== 'trading') continue;
    if (b.protection.collectedWeek === w.week) {
      b.uncollectedWeeks = 0;
    } else {
      const missed = (b.uncollectedWeeks ?? 0) + 1;
      if (missed >= 3) {
        b.protection = null;
        b.uncollectedWeeks = 0;
      } else {
        b.uncollectedWeeks = missed;
      }
    }
  }

  // ---------------------------------------------------------- trading
  for (const b of allBuildings(w)) {
    if (b.ownerGangId == null) {
      b.lastProfit = 0;
      b.leisureVisits = 0;
      b.interimIncome = 0; b.interimGross = 0;
      continue;
    }
    const gang = w.gangs[b.ownerGangId];
    if (!gang) continue;

    const interim = b.interimIncome ?? 0;
    const grossAdvance = b.interimGross ?? interim;
    let profit = b.state === 'trading' ? businessProfit(w, b, rng) - grossAdvance : 0;
    let laundered = 0;

    // Speakeasies drink their way through the stock.
    if (b.typeId === 'speakeasy' && b.state === 'trading') {
      b.stock.liquor = Math.max(0, b.stock.liquor - 40);
    }
    if (b.typeId === 'jazzClub' && b.state === 'trading') {
      b.stock.liquor = Math.max(0, b.stock.liquor - 20);
    }
    if (b.state === 'trading' && b.legalStock) {
      const meat = b.typeId === 'butchers' ? 25 : b.typeId === 'restaurant' ? 15 : 0;
      const ice = ['butchers', 'restaurant', 'cafe', 'jazzClub', 'speakeasy'].includes(b.typeId) ? 10 : 0;
      b.legalStock.meat = Math.max(0, b.legalStock.meat - meat);
      b.legalStock.ice = Math.max(0, b.legalStock.ice - ice);
    }
    // Counterfeit money is passed off as change; stolen goods are fenced.
    const t = BUILDING_BY_ID[b.typeId];
    if (t && b.cls !== 'illegal' && b.state === 'trading') {
      if (b.stock.counterfeit > 0 && goodsRetailer(b,'counterfeit')) {
        const passed = Math.min(b.stock.counterfeit, 2);
        b.stock.counterfeit -= passed;
        profit += passed * 620;
        laundered += passed * 620;
      }
      if (b.stock.stolen > 0 && goodsRetailer(b,'stolen')) {
        const sold = Math.min(b.stock.stolen, 12);
        b.stock.stolen -= sold;
        profit += sold * 40;
        laundered += sold * 40;
      }
    }

    // Skimming: what the manager turns in is not always what he took.
    let declared = profit;
    if (b.managerId != null) {
      const mgr = w.people[b.managerId];
      if (mgr && profit > 0) {
        // The original's runner banking rule (0x4C3AA0) in the original city.
        const rate = w.cityLayout?.original ? originalSkimFraction(mgr, gang.id) : skimRate(mgr.loyalty, mgr.skills.organization);
        declared = Math.round(profit * (1 - rate));
      }
    }

    b.lastProfit = declared + interim;
    b.interimIncome = 0; b.interimGross = 0;
    b.leisureVisits = 0;
    if (b.managerId != null && w.people[b.managerId]) recordTakings(w, b.managerId, profit, declared, `building:${b.id}`);
    if (b.cls === 'illegal') {
      receiveCash(w, gang, 'illegal', declared);
    } else {
      receiveCash(w, gang, 'legal', declared);
      if (laundered > 0) {
        b.launderingWeek = w.week;
        recordRiskyIncome(w, gang, laundered * (profit > 0 ? declared / profit : 1));
      }
    }
    // Finish this receipt's bookkeeping, then stop before another business or
    // wages can replace the first gang to reach the target.
    if (w.targetRace) return;
  }

  // ---------------------------------------------------------- union welfare fund skims
  for (const union of tradeUnions(w)) {
    ensureUnionBossSeated(w, union);
    if (union.state === 'ceased' || isBuildingOnStrike(w, union)) continue;
    const controllerId = controllingUnionGangId(w, union);
    if (controllerId == null) continue;
    const controller = w.gangs[controllerId];
    if (!controller || controller.eliminated) continue;
    const skim = weeklyUnionDuesSkim(w, union);
    if (skim > 0) {
      receiveCash(w, controller, 'illegal', skim);
      if (w.targetRace) return;
    }
  }

  // ---------------------------------------------------------- costs
  for (const gang of Object.values(w.gangs)) {
    if (gang.eliminated) continue;

    let wages = 0;
    let commissaryUpkeep = 0;
    for (const p of gangMembers(w, gang)) {
      if (p.role === 'boss') continue;
      wages += p.pay;
      if (p.status === 'jailed' && p.commissaryEnabled) {
        commissaryUpkeep += prisonCommissaryWeeklyCost(p);
      }
    }
    // Loss-making businesses already deducted their operating result above.
    // Charging the catalogue's negative profit here would bill it twice.
    const closedSites = ownedBuildings(w,gang.id).filter(b=>b.state==='ceased')
      .reduce((total,b)=>total+businessCarryingCost(b),0);
    gang.lastWeekCosts.upkeep += closedSites + commissaryUpkeep;
    gang.lastWeekCosts.upkeep += ownedBuildings(w, gang.id).reduce((n,b) => n + (b.freightTrucks ?? 0) * 150, 0);
    // Original city: officials are paid by their own ladder after wages
    // (0x75DA90), not with the rest of the upkeep.
    const original = !!w.cityLayout?.original;
    if (!original) for (const id of gang.employedPoliceIds) {
      const o = w.people[id];
      if (o && o.status === 'active') gang.lastWeekCosts.upkeep += o.weeklyRetainer;
    }

    const owed = wages + gang.lastWeekCosts.upkeep;
    let paidFraction = 1;
    if (gang.cash < owed) {
      paidFraction = gang.cash >= owed / 2 ? 0.5 : 0;
    }
    const actuallyPaid = Math.round(owed * paidFraction);
    const paidWages = Math.round(wages * paidFraction);
    // Report what left the safe, including partial retainers and rounding.
    gang.lastWeekCosts.upkeep = 0;
    payCash(w, gang, 'wages', paidWages);
    payCash(w, gang, 'upkeep', actuallyPaid - paidWages);
    const report = currentFinances(w,gang);
    report.closedSiteUpkeep = (report.closedSiteUpkeep ?? 0) +
      Math.min(actuallyPaid-paidWages,Math.round(closedSites*paidFraction));

    if (original) payOfficialRetainers(w, gang);
    settleCourtClerkPayroll(w, gang);
    settleElectionCampaign(w, gang);

    applyLoyalty(w, gang, paidFraction);
    if (paidFraction < 1 && gang.isPlayer) {
      const text = paidFraction === 0
        ? 'Your people were not paid at all this week.'
        : 'Your people received only half pay this week.';
      // Settled after the week's last tick: the week log is what planning shows.
      w.weekLog.push(text);
      addMessage(w, 'failed', text);
    }
  }

}

/**
 * 0x75DA90, the lawyer's weekly pass over officials on the payroll.
 *
 * The list is first sorted (0x764120, comparator 0x4087A1 → 0x7610B0) by each
 * official's eff 0x5A4400 toward the gang, most hostile first; the original's
 * quicksort is not stable, ties keep our hire order. Then, for each official:
 *  1. his fear toward the gang falls by 32 for every official who has quit so
 *     far in this pass (0x5A42E0 setter, clamped at 0);
 *  2. a fee below the floor `((eff >> 1) + 50) / 5` adds the shortfall to his
 *     hostility (vt+0x6C). Fees are in the original's dollars, the same units
 *     as the hire's quote `(eff >> 1) + 50` (0x75D3B0), so the floor is only
 *     reached by fees set some other way (compact-city hires, old saves);
 *  3. if hostility − fear is over 128 he quits, gaining 32 hostility;
 *  4. otherwise he is paid in full while the safe covers the running total;
 *     one who was short-paid before gets back the hostility the cut added. The
 *     first one it cannot cover is paid half and grows hostility by half its
 *     value. Each one after that is offered half too; if the safe cannot cover
 *     even that, he is let go with his (already raised) hostility added again,
 *     and so is everyone after him.
 * A quitter is only unlinked from the paid list: the original leaves his
 * payroll bit (+0x90) set. We let him go outright.
 */
export function payOfficialRetainers(w: WorldState, gang: Gang): void {
  const eff = new Map<ID, number>();
  for (const id of gang.employedPoliceIds) {
    const o = w.people[id];
    eff.set(id, o && o.status === 'active' ? effectiveHostility(o, gang.id) : -1);
  }
  gang.employedPoliceIds = [...gang.employedPoliceIds].sort((a, b) => eff.get(b)! - eff.get(a)!);
  let total = 0, stage = 0, fearLost = 0;
  for (const id of [...gang.employedPoliceIds]) {
    const o = w.people[id];
    if (!o || o.status !== 'active') continue;
    if (fearLost) setAttitude(o, gang.id, { fear: fearOf(o, gang.id) - fearLost });
    const shortfall = originalRetainerFloor(o, gang.id) - o.weeklyRetainer;
    if (shortfall > 0) shiftAttitude(o, gang.id, shortfall, 0);
    if (hostilityOf(o, gang.id) - fearOf(o, gang.id) > 128) {
      shiftAttitude(o, gang.id, 32, 0); fearLost += 32;
      // Unlinked from the list, but his payroll bit stays set (payrollMark.ts).
      if (!(o.quitPayrollOf ??= []).includes(gang.id)) o.quitPayrollOf.push(gang.id);
      letGo(w, gang, o, 'has quit your payroll');
      continue;
    }
    const half = Math.floor(o.weeklyRetainer / 2);
    if (stage === 0) {
      total += o.weeklyRetainer;
      if (gang.cash - total >= 0) {
        if (o.retainerShort) { shiftAttitude(o, gang.id, -(hostilityOf(o, gang.id) >> 1), 0); delete o.retainerShort; }
        continue;
      }
      total -= o.weeklyRetainer - half;
      shiftAttitude(o, gang.id, hostilityOf(o, gang.id) >> 1, 0); o.retainerShort = true;
      stage = 1;
    } else if (stage === 1) {
      total += half;
      shiftAttitude(o, gang.id, hostilityOf(o, gang.id) >> 1, 0); o.retainerShort = true;
      if (gang.cash - total >= 0) continue;
      total -= half;
      shiftAttitude(o, gang.id, hostilityOf(o, gang.id), 0);
      letGo(w, gang, o, 'was let go when the retainer could not be paid');
      stage = 2;
    } else {
      shiftAttitude(o, gang.id, hostilityOf(o, gang.id), 0);
      letGo(w, gang, o, 'was let go when the retainer could not be paid');
    }
  }
  // The first short-paid official is not re-checked: half his fee is paid even
  // if that overdraws the safe, as in the original.
  if (total > 0) payCash(w, gang, 'upkeep', total);
}

function letGo(w: WorldState, gang: Gang, o: Person, why: string): void {
  o.employedBy = null; o.weeklyRetainer = 0; delete o.retainerShort;
  gang.employedPoliceIds = gang.employedPoliceIds.filter(id => id !== o.id);
  if (gang.isPlayer) w.weekLog.push(`${o.name} ${why} (${gang.name}).`);
  if (gang.isPlayer) addMessage(w, 'police', `${o.name} ${why}.`, o.pos, o.id);
}

function applyLoyalty(w: WorldState, gang: Gang, paidFraction: number): void {
  for (const p of gangMembers(w, gang)) {
    if (p.role === 'boss') continue;
    if (paidFraction < 1 && w.cityLayout?.original) {
      // 0x6D3D20: half pay costs the crew +8 hostility toward the gang and 16
      // loyalty; no pay +32 and 48 (loyalty bytes, scaled onto our 0..100).
      const none = paidFraction === 0;
      shiftAttitude(p, gang.id, none ? 32 : 8, 0);
      p.loyalty -= (none ? 48 : 16) * 100 / 255;
    } else if (paidFraction < 1) {
      p.loyalty -= paidFraction === 0 ? 16 : 8;
    }
    if (w.cityLayout?.original) {
      // 0x460300 steps 6–7: the original quote, ratchet and satisfaction.
      originalWeeklyWage(p, gang.id);
      p.loyalty = Math.max(0, Math.min(100, p.loyalty));
      continue;
    }
    if (paidFraction < 1) {
      // (applied above)
    } else if (p.status === 'jailed') {
      // Jailed loyalty is governed by Omertà / commissary stipends / DA pressure in `weeklyOmertaAndInformants`.
    } else if (p.pay >= p.payDemand) {
      p.loyalty = Math.min(100, p.loyalty + 3);
    } else {
      // Underpaid but not unpaid: resentment builds, and demands rise.
      const shortfall = (p.payDemand - p.pay) / Math.max(1, p.payDemand);
      p.loyalty -= shortfall * 12;
    }
    // Ambition: good hoods ask for more over time.
    if (w.week % 4 === 0) p.payDemand = Math.round(p.payDemand * 1.04);
    p.loyalty = Math.max(0, Math.min(100, p.loyalty));
  }

  // Desertions (imprisoned members cannot walk out on foot; they risk flipping State's Witness instead).
  for (const p of gangMembers(w, gang)) {
    if (p.role === 'boss' || p.status === 'jailed' || p.loyalty > (w.cityLayout?.original ? ORIGINAL_DESERTION_LOYALTY : 14)) continue;
    defect(w, gang, p.id);
    if (gang.isPlayer) w.weekLog.push(`${p.name} walked out on ${gang.name}.`);
    if (gang.isPlayer) addMessage(w, 'failed', `${p.name} has deserted you.`);
  }
}

export function defect(w: WorldState, gang: Gang, personId: ID): void {
  const p = w.people[personId];
  if (!p) return;
  if (gang.accountantId === personId) rememberAccountantTax(w, gang);
  cancelSpecialistVisits(w, personId);
  leaveStreetBuilding(w, p);
  if (p.tramTrip) cancelTramTrip(w, p);
  const activeOrderId = p.orderId ?? p.resumeOrderId;
  p.orderId = null;
  delete p.resumeOrderId;
  p.streetOrder = null;
  delete p.sprintLeg;
  delete p.preferredWeapon;
  gang.poolIds = gang.poolIds.filter((id) => id !== personId);
  if (gang.guardPoolIds) gang.guardPoolIds = gang.guardPoolIds.filter((id) => id !== personId);
  releaseGuardPost(w, personId);
  releaseAssignedBuildingGuard(w, p, true);
  if (activeOrderId != null) {
    const order = w.orders[activeOrderId];
    if (order) {
      order.assignedIds = order.assignedIds.filter((id) => id !== personId);
      if (!order.assignedIds.length) {
        recoverExportGoods(w, order, false);
        if (order.kidnapDelivery && !orderActors(w, order).length) {
          finishOrder(w, order, `${p.name} deserted during the kidnapping.`);
        }
      }
    }
  }
  alight(w, p);
  clearDestination(p);
  if (gang.prisonIntel) {
    for (const [k, intel] of Object.entries(gang.prisonIntel)) {
      if (intel.sourceId === personId) delete gang.prisonIntel[Number(k)];
    }
    if (!Object.keys(gang.prisonIntel).length) delete gang.prisonIntel;
  }
  p.gangId = null;
  p.loyalty = 50;
  if (p.role === 'lieutenant') p.role = 'hood';
  opinionSet(p, gang.id, Math.min(-30, (p.opinion[gang.id] ?? 0) - 30), LEFT_GANG);
  if (p.teamId != null) {
    const t = w.teams[p.teamId];
    if (t) t.memberIds = t.memberIds.filter((id) => id !== personId);
  }
  p.teamId = null;
  gang.poolIds = gang.poolIds.filter((id) => id !== personId);
  if (gang.guardPoolIds) gang.guardPoolIds = gang.guardPoolIds.filter((id) => id !== personId);
  if (gang.accountantId === personId) { reclaimStaffVehicle(w, gang, 'accountant'); gang.accountantId = null; }
  if (gang.lawyerId === personId) { reclaimStaffVehicle(w, gang, 'lawyer'); gang.lawyerId = null; }
  if (p.buildingId != null) {
    const b = w.buildings[p.buildingId];
    if (b) {
      if (b.managerId === personId) b.managerId = null;
      if (p.status === 'active') p.pos = buildingDoor(w, b);
    }
    p.buildingId = null;
  }
  // A lieutenant walking out sends his whole crew back to the pool — and takes
  // his orders off the books with him.
  for (const t of teamsOf(w, gang)) {
    if (t.lieutenantId !== personId) continue;
    disbandTeam(w, gang, t.id, false);
  }
}
