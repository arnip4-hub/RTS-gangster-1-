import {
  BUY_REACH_BLOCKS,
  hireRecruit,
  issueOrder,
  moveToTeam,
  nearTerritory,
} from '../api';
import { campaignMinute, FULL_DAY_MINUTES } from '../calendar';
import { BUILDING_BY_ID, coverQuality } from '../data/buildings';
import { premisesAskingPrice } from '../execution';
import { isStorageSite } from '../goodsStorage';
import { buildingMapIntel } from '../mapIntel';
import { centreLotNeedsFront, purchasablePremisesType } from '../premises';
import type { Rng } from '../rng';
import { managerSkillScoreForType, slumRacketMultiplier } from '../systems/economy';
import type { Block, Building, Gang, GangVenture, ID, Person, Team, WorldState } from '../types';
import { buildingsOfBlock, CENTRE_LOT, ownedBuildings, teamsOf, territoryBlocks, allBuildings } from '../world';
import { evaluateGangFinances, ratchetVentureEscrow } from './cfo';
import { gangDoctrine } from './doctrines';
import { analyzeGangSupplyChain, scorePremisesAcquisitionForGang } from './supplyChain';

const OPEN_ORDER_STATES = new Set(['queued', 'travelling', 'executing', 'waiting']);

function reachableBuyBlocks(w: WorldState, gangId: ID): Block[] {
  const anchors = territoryBlocks(w, gangId);
  if (!anchors.length) return [];
  const out: Block[] = [];
  for (const source of w.blocks) {
    const blk = w.blocks[source.layout?.mergedInto ?? source.id];
    if (!blk) continue;
    const bx2 = blk.gx + (blk.layout?.spanX ?? 1) - 1;
    const by2 = blk.gy + (blk.layout?.spanY ?? 1) - 1;
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      const dx = Math.max(0, a.gx - bx2, blk.gx - (a.gx + (a.layout?.spanX ?? 1) - 1));
      const dy = Math.max(0, a.gy - by2, blk.gy - (a.gy + (a.layout?.spanY ?? 1) - 1));
      if (dx + dy <= BUY_REACH_BLOCKS) {
        out.push(source);
        break;
      }
    }
  }
  return out;
}

function freePoolHoods(w: WorldState, gang: Gang): Person[] {
  const out: Person[] = [];
  for (const id of gang.poolIds) {
    const p = w.people[id];
    if (
      p &&
      p.gangId === gang.id &&
      p.role === 'hood' &&
      p.status === 'active' &&
      p.buildingId == null &&
      p.orderId == null &&
      !p.streetOrder &&
      p.resumeOrderId == null &&
      !p.vehicleKey
    ) {
      out.push(p);
    }
  }
  return out;
}

/**
 * Ensure `team` has at least 1 accompanying hood (`manpower: 2`) or a free reserve
 * hood in `gang.poolIds` so `assignManager` in `orderTick.ts` staffs the new
 * premise on arrival instead of leaving `managerId = null`.
 */
function bestCrewManagerScore(w: WorldState, team: Team, targetTypeId: string): number {
  let best = -1;
  for (const id of team.memberIds) {
    if (id === team.lieutenantId) continue;
    const p = w.people[id];
    if (!p || p.status !== 'active' || p.buildingId != null) continue;
    best = Math.max(best, managerSkillScoreForType(p.skills, targetTypeId));
  }
  return best;
}

function prepareCrewForManagedOpening(
  w: WorldState,
  gang: Gang,
  team: Team,
  spareCash: number,
  targetTypeId = 'speakeasy',
): boolean {
  const rankPool = (list: Person[]) =>
    [...list].sort(
      (a, b) =>
        managerSkillScoreForType(b.skills, targetTypeId) -
          managerSkillScoreForType(a.skills, targetTypeId) || a.id - b.id,
    );
  const pool = rankPool(freePoolHoods(w, gang));
  const activeMembers = team.memberIds.filter(
    (id) => id !== team.lieutenantId && w.people[id]?.status === 'active' && w.people[id]?.buildingId == null,
  );
  if (activeMembers.length >= 1) {
    // If a much better specialist manager for `loanShark` (Intimidation) or `numbersRacket` (Organization)
    // is sitting idle in `pool`, attach him to the crew (if under cap) so `assignManager` installs him!
    if (
      (targetTypeId === 'loanShark' || targetTypeId === 'numbersRacket') &&
      pool.length >= 1 &&
      team.memberIds.length < 8 &&
      managerSkillScoreForType(pool[0].skills, targetTypeId) >
        bestCrewManagerScore(w, team, targetTypeId) + 0.12
    ) {
      moveToTeam(w, gang.id, pool[0].id, team.id);
    }
    return true;
  }

  if (pool.length >= 1) {
    moveToTeam(w, gang.id, pool[0].id, team.id);
    return team.memberIds.some((id) => w.people[id]?.status === 'active') || freePoolHoods(w, gang).length > 0;
  }

  // Pull the best-suited spare hood from another idle crew with >= 2 members if available.
  const spareFromCrews: { teamId: ID; person: Person }[] = [];
  for (const other of teamsOf(w, gang)) {
    if (other.id === team.id || other.memberIds.length < 2) continue;
    const busy = other.orderIds.some((oid) => w.orders[oid] && OPEN_ORDER_STATES.has(w.orders[oid].state));
    if (busy) continue;
    for (const id of other.memberIds) {
      if (id === other.lieutenantId) continue;
      const p = w.people[id];
      if (p && p.status === 'active' && p.orderId == null && !p.streetOrder && p.buildingId == null) {
        spareFromCrews.push({ teamId: other.id, person: p });
      }
    }
  }
  spareFromCrews.sort(
    (a, b) =>
      managerSkillScoreForType(b.person.skills, targetTypeId) -
        managerSkillScoreForType(a.person.skills, targetTypeId) || a.person.id - b.person.id,
  );
  if (spareFromCrews[0] && moveToTeam(w, gang.id, spareFromCrews[0].person.id, team.id).ok) {
    return true;
  }

  // Hire the best-suited recruit directly onto the crew if affordable so the business opens staffed.
  const recruits = gang.recruitIds
    .map((rid) => w.people[rid])
    .filter((rec): rec is Person => !!rec && rec.gangId == null && rec.status === 'active' && rec.role === 'hood')
    .sort(
      (a, b) =>
        managerSkillScoreForType(b.skills, targetTypeId) -
          managerSkillScoreForType(a.skills, targetTypeId) || a.id - b.id,
    );
  for (const rec of recruits) {
    if (spareCash >= rec.payDemand * 1.5 && hireRecruit(w, gang.id, rec.id, 'team', team.id).ok) {
      return true;
    }
  }

  return false;
}

/**
 * Priority 0: If ANY owned trading non-HQ building has `managerId === null`,
 * immediately dispatch `runBusiness` (`manpower: 2`) before starting new ventures.
 */
export function staffUnmanagedPremises(w: WorldState, gang: Gang, teamIds: ID[]): boolean {
  if (!teamIds.length) return false;
  const owned = ownedBuildings(w, gang.id);
  const unmanaged = owned.filter(
    (b) =>
      !b.isHQ &&
      b.cls !== 'empty' &&
      b.state === 'trading' &&
      b.fbiClosedWeek == null &&
      b.managerId == null &&
      (b.cls !== 'illegal' || owned.some((f) => f.hidesId === b.id)) &&
      !Object.values(w.orders).some(
        (o) =>
          o.gangId === gang.id &&
          !o.isStreetOrder &&
          OPEN_ORDER_STATES.has(o.state) &&
          o.type === 'runBusiness' &&
          o.targetBuildingIds.includes(b.id),
      ),
  );
  if (!unmanaged.length) return false;

  // Staff highest-profit unstaffed business first (illicit venues ahead of small fronts).
  unmanaged.sort(
    (a, b) =>
      Number(b.cls === 'illegal') - Number(a.cls === 'illegal') ||
      (BUILDING_BY_ID[b.typeId]?.profit ?? 0) - (BUILDING_BY_ID[a.typeId]?.profit ?? 0) ||
      a.id - b.id,
  );

  const targetSite = unmanaged[0];
  const fin = evaluateGangFinances(w, gang);
  const rankedTeamIds = [...teamIds].sort((ta, tb) => {
    const teamA = w.teams[ta];
    const teamB = w.teams[tb];
    return (
      (teamB ? bestCrewManagerScore(w, teamB, targetSite.typeId) : -1) -
      (teamA ? bestCrewManagerScore(w, teamA, targetSite.typeId) : -1)
    );
  });
  for (const tid of rankedTeamIds) {
    const team = w.teams[tid];
    if (!team) continue;
    if (!prepareCrewForManagedOpening(w, gang, team, fin.availableLiquidCash, targetSite.typeId)) continue;
    if (
      issueOrder(w, gang.id, {
        teamId: team.id,
        type: 'runBusiness',
        buildingIds: [targetSite.id],
        opts: { manpower: 2 },
      }).ok
    ) {
      return true;
    }
  }
  return false;
}

interface PortfolioCounts {
  speakeasies: number;
  jazzClubs: number;
  stills: number;
  breweries: number;
  depots: number;
  brothels: number;
  casinos: number;
  insiderTradings: number;
  viceMid: number;
  teamsters: number;
}

function countPortfolio(w: WorldState, gang: Gang): PortfolioCounts {
  const counts: PortfolioCounts = {
    speakeasies: 0,
    jazzClubs: 0,
    stills: 0,
    breweries: 0,
    depots: 0,
    brothels: 0,
    casinos: 0,
    insiderTradings: 0,
    viceMid: 0,
    teamsters: 0,
  };

  const bump = (typeId: string | undefined) => {
    if (!typeId) return;
    if (typeId === 'speakeasy') counts.speakeasies++;
    else if (typeId === 'jazzClub') counts.jazzClubs++;
    else if (typeId === 'moonshineStill') counts.stills++;
    else if (typeId === 'brewery') counts.breweries++;
    else if (['warehouse', 'iceHouse', 'haulageCompany'].includes(typeId)) counts.depots++;
    else if (typeId === 'whorehouse') counts.brothels++;
    else if (typeId === 'casino') counts.casinos++;
    else if (typeId === 'insiderTrading') counts.insiderTradings++;
    else if (typeId === 'teamsters') {
      counts.teamsters++;
      counts.viceMid++;
    } else if (
      ['bookmaker', 'gamblingDen', 'loanShark', 'prizeFight', 'numbersRacket', 'cardGames', 'diceGame', 'grifters'].includes(
        typeId,
      )
    ) {
      counts.viceMid++;
    }
  };

  for (const b of ownedBuildings(w, gang.id)) {
    if (b.isHQ || b.state === 'destroyed' || b.fbiClosedWeek != null) continue;
    bump(b.typeId);
  }
  for (const o of Object.values(w.orders)) {
    if (o.gangId !== gang.id || o.isStreetOrder || !OPEN_ORDER_STATES.has(o.state)) continue;
    if (o.type === 'setUpBusiness') bump(o.opts.businessTypeId);
  }
  return counts;
}

function blockCentreBuilding(w: WorldState, blockId: ID): Building | undefined {
  const blk = w.blocks[blockId];
  if (!blk) return undefined;
  const lotId = blk.lotIds.find((lid) => w.lots[lid]?.index === CENTRE_LOT);
  return lotId != null ? w.buildings[w.lots[lotId].buildingId] : undefined;
}

function findBestCandidateForIllicitType(
  w: WorldState,
  gang: Gang,
  illegalTypeId: string,
  buyBlocks: readonly Block[],
  budgetCap?: number,
  lockToOwnedFront = false,
): Omit<GangVenture, 'startedAt'> | null {
  const def = BUILDING_BY_ID[illegalTypeId];
  if (!def || def.cls !== 'illegal') return null;

  // 1. Check blocks where `gang` ALREADY owns an unencumbered trading front (`hidesId == null`)
  //    whose centre lot is either owned `emptyLand` (`setupIllicit`) or unowned `emptyLand` (`acquireCentreLot`).
  let bestOwnedFrontPlan: { plan: Omit<GangVenture, 'startedAt'>; score: number } | null = null;
  for (const front of ownedBuildings(w, gang.id)) {
    if (
      front.cls === 'illegal' ||
      front.cls === 'empty' ||
      front.hidesId != null ||
      front.state !== 'trading' ||
      front.fbiClosedWeek != null
    ) {
      continue;
    }
    const centre = blockCentreBuilding(w, front.blockId);
    if (!centre || centre.state === 'destroyed' || centre.fbiClosedWeek != null || centre.cls !== 'empty') continue;
    if (centre.ownerGangId != null && centre.ownerGangId !== gang.id) continue;

    const cover = coverQuality(illegalTypeId, front.typeId);
    const centreCost = centre.ownerGangId === gang.id ? 0 : premisesAskingPrice(w, centre);
    const totalRemainingCost = centreCost + def.cost;
    if (budgetCap != null && totalRemainingCost > budgetCap) continue;

    const blk = w.blocks[front.blockId];
    const isSlumRacket = illegalTypeId === 'numbersRacket' || illegalTypeId === 'loanShark';
    const landWeight = illegalTypeId === 'casino' || illegalTypeId === 'whorehouse' ? 7 : 3;
    const turfBonus = isSlumRacket
      ? Math.round(slumRacketMultiplier(w, front, illegalTypeId).mult * 420)
      : (blk?.landValue ?? 40) * landWeight;
    const score =
      cover * 2200 +
      turfBonus +
      (centre.ownerGangId === gang.id ? 600 : 250) -
      totalRemainingCost * 0.05;

    const plan: Omit<GangVenture, 'startedAt'> =
      centre.ownerGangId === gang.id
        ? {
            targetTypeId: illegalTypeId,
            stage: 'setupIllicit',
            blockId: front.blockId,
            frontBuildingId: front.id,
            centreBuildingId: centre.id,
            targetCash: def.cost,
          }
        : {
            targetTypeId: illegalTypeId,
            stage: 'acquireCentreLot',
            blockId: front.blockId,
            frontBuildingId: front.id,
            centreBuildingId: centre.id,
            targetCash: centreCost,
          };

    if (!bestOwnedFrontPlan || score > bestOwnedFrontPlan.score) {
      bestOwnedFrontPlan = { plan, score };
    }
  }

  // Hard Front Cap before First Illicit Opening: never shop for a 3rd front (`acquireFront`)
  // while an already-owned unencumbered street front has a developable `emptyLand` centre lot!
  if (lockToOwnedFront && bestOwnedFrontPlan) {
    return bestOwnedFrontPlan.plan;
  }
  if (lockToOwnedFront) {
    return null;
  }

  // 2. Check scouted purchasable fronts within `BUY_REACH_BLOCKS` on blocks with an unowned `emptyLand` centre lot.
  let bestBuyFrontPlan: { plan: Omit<GangVenture, 'startedAt'>; score: number; cover: number } | null = null;
  for (const blk of buyBlocks) {
    const centre = blockCentreBuilding(w, blk.id);
    if (!centre || centre.cls !== 'empty' || centre.ownerGangId != null || centre.state === 'destroyed') continue;
    const centreAsk = premisesAskingPrice(w, centre);

    for (const front of buildingsOfBlock(w, blk)) {
      if (front.id === centre.id || front.state === 'destroyed' || front.cls === 'empty' || front.cls === 'illegal') {
        continue;
      }
      if (!purchasablePremisesType(front)) continue;
      const intel = buildingMapIntel(front, gang.id);
      if ((front.knowledge[gang.id] ?? 0) < 2 || intel.ownerGangId != null) continue;
      if (intel.protectionGangId != null && intel.protectionGangId !== gang.id) continue;

      const cover = coverQuality(illegalTypeId, front.typeId);
      if (cover < 0.45) continue;

      const ask = premisesAskingPrice(w, front);
      const totalRemainingCost = ask + centreAsk + def.cost;
      if (budgetCap != null && totalRemainingCost > budgetCap) continue;

      const isSlumRacket = illegalTypeId === 'numbersRacket' || illegalTypeId === 'loanShark';
      const landWeight = illegalTypeId === 'casino' || illegalTypeId === 'whorehouse' ? 8 : 3;
      const turfBonus = isSlumRacket
        ? Math.round(slumRacketMultiplier(w, front, illegalTypeId).mult * 420)
        : (blk.landValue ?? 40) * landWeight;
      const askPenalty = gang.cash < 14000 ? 0.32 : 0.06;
      const score =
        cover * 2000 +
        (front.protection?.gangId === gang.id ? 140 : 0) +
        (isStorageSite(front) && illegalTypeId === 'brewery' ? 450 : 0) +
        turfBonus -
        ask * askPenalty;

      const plan: Omit<GangVenture, 'startedAt'> = {
        targetTypeId: illegalTypeId,
        stage: 'acquireFront',
        blockId: blk.id,
        frontBuildingId: front.id,
        centreBuildingId: centre.id,
        targetCash: ask,
      };
      if (!bestBuyFrontPlan || score > bestBuyFrontPlan.score) {
        bestBuyFrontPlan = { plan, score, cover };
      }
    }
  }

  // Prefer an already-owned front unless its cover is weak (< 0.45) AND a strong >= 0.6 front is scouted nearby.
  if (bestOwnedFrontPlan) {
    const ownedFront = w.buildings[bestOwnedFrontPlan.plan.frontBuildingId!];
    const ownedCover = ownedFront ? coverQuality(illegalTypeId, ownedFront.typeId) : 0.35;
    if (ownedCover >= 0.45 || !bestBuyFrontPlan || bestBuyFrontPlan.cover < 0.6) {
      return bestOwnedFrontPlan.plan;
    }
  }

  return bestBuyFrontPlan?.plan ?? bestOwnedFrontPlan?.plan ?? null;
}

function findBestDepotVenture(
  w: WorldState,
  gang: Gang,
  buyBlocks: readonly Block[],
): Omit<GangVenture, 'startedAt'> | null {
  const chain = analyzeGangSupplyChain(w, gang.id);
  let best: { b: Building; score: number } | null = null;

  for (const blk of buyBlocks) {
    for (const b of buildingsOfBlock(w, blk)) {
      if (b.state === 'destroyed' || !['warehouse', 'iceHouse', 'haulageCompany'].includes(b.typeId)) continue;
      if (!purchasablePremisesType(b)) continue;
      const intel = buildingMapIntel(b, gang.id);
      if ((b.knowledge[gang.id] ?? 0) < 2 || intel.ownerGangId != null) continue;
      if (intel.protectionGangId != null && intel.protectionGangId !== gang.id) continue;
      const score = scorePremisesAcquisitionForGang(w, gang, b, chain);
      if (!best || score > best.score) {
        best = { b, score };
      }
    }
  }

  if (!best) return null;
  return {
    targetTypeId: best.b.typeId,
    stage: 'acquireDepot',
    blockId: best.b.blockId,
    frontBuildingId: best.b.id,
    targetCash: premisesAskingPrice(w, best.b),
  };
}

function pickBestAmongIllicit(
  w: WorldState,
  gang: Gang,
  candidates: readonly string[],
  buyBlocks: readonly Block[],
  budgetCap?: number,
  lockToOwnedFront = false,
): Omit<GangVenture, 'startedAt'> | null {
  let best: { plan: Omit<GangVenture, 'startedAt'>; rank: number } | null = null;
  for (let idx = 0; idx < candidates.length; idx++) {
    const typeId = candidates[idx];
    const plan = findBestCandidateForIllicitType(w, gang, typeId, buyBlocks, budgetCap, lockToOwnedFront);
    if (!plan) continue;
    const front = plan.frontBuildingId != null ? w.buildings[plan.frontBuildingId] : undefined;
    const cover = front ? coverQuality(typeId, front.typeId) : 0.5;
    const slumBonus =
      (typeId === 'numbersRacket' || typeId === 'loanShark') && front
        ? Math.round((slumRacketMultiplier(w, front, typeId).mult - 1) * 900)
        : 0;
    const stageBonus = plan.stage === 'setupIllicit' ? 2200 : plan.stage === 'acquireCentreLot' ? 1600 : 0;
    const rank = cover * 1500 + slumBonus + stageBonus - idx * 80 - plan.targetCash * 0.08;
    if (!best || rank > best.rank) {
      best = { plan, rank };
    }
  }
  return best ? best.plan : null;
}

export interface HonestCityMarketSignals {
  knownLiquorProducers: number;
  knownRivalLiquorProducers: number;
  observedRivalTruckGangs: number;
  knownLiquorRetailers: number;
  highValueDryBlocks: number;
  nearWaterfrontOrIndustrial: boolean;
  avgReachableLandValue: number;
  saturatedRivalLiquorSupply: boolean;
  undersuppliedRetailDemand: boolean;
}

/**
 * Evaluate city market & supply opportunities using ONLY fog-of-war-honest map intel
 * (`buildingMapIntel` + visually observed freight encounters).
 */
export function evaluateHonestCityMarket(
  w: WorldState,
  gang: Gang,
  buyBlocks: readonly Block[] = reachableBuyBlocks(w, gang.id),
): HonestCityMarketSignals {
  let knownLiquorProducers = 0;
  let knownRivalLiquorProducers = 0;
  let knownLiquorRetailers = 0;

  for (const b of allBuildings(w)) {
    if (b.state === 'destroyed') continue;
    const intel = buildingMapIntel(b, gang.id);
    if (!intel.siteKnown) continue;
    if (b.typeId === 'moonshineStill' || b.typeId === 'brewery') {
      knownLiquorProducers++;
      if (intel.ownerGangId != null && intel.ownerGangId !== gang.id) {
        knownRivalLiquorProducers++;
      }
    } else if (b.typeId === 'speakeasy' || (b.typeId === 'jazzClub' && intel.ownerGangId != null)) {
      knownLiquorRetailers++;
    }
  }

  let observedRivalTruckGangs = 0;
  for (const other of Object.values(w.gangs)) {
    if (other.id === gang.id || other.eliminated) continue;
    if ((gang.rivalMemory?.[other.id]?.observedDeliveries ?? 0) >= 1) {
      observedRivalTruckGangs++;
    }
  }

  let highValueDryBlocks = 0;
  let nearWaterfrontOrIndustrial = false;
  let landSum = 0;
  for (const blk of buyBlocks) {
    landSum += blk.landValue ?? 40;
    const blockSites = buildingsOfBlock(w, blk);
    if (
      blk.district === 'industrial' ||
      blockSites.some((b) => b.typeId === 'docks' || b.typeId === 'railroad' || isStorageSite(b))
    ) {
      nearWaterfrontOrIndustrial = true;
    }
    if ((blk.landValue ?? 40) >= 48) {
      const hasScouted = blockSites.some((b) => (b.knowledge[gang.id] ?? 0) >= 2);
      const hasKnownRetail = blockSites.some((b) => {
        if (b.state === 'destroyed') return false;
        const intel = buildingMapIntel(b, gang.id);
        return intel.siteKnown && (b.typeId === 'speakeasy' || b.typeId === 'jazzClub');
      });
      if (hasScouted && !hasKnownRetail) highValueDryBlocks++;
    }
  }

  const avgReachableLandValue = buyBlocks.length > 0 ? landSum / buyBlocks.length : 45;
  const rivalSupplySignals = knownRivalLiquorProducers + observedRivalTruckGangs;

  return {
    knownLiquorProducers,
    knownRivalLiquorProducers,
    observedRivalTruckGangs,
    knownLiquorRetailers,
    highValueDryBlocks,
    nearWaterfrontOrIndustrial,
    avgReachableLandValue,
    saturatedRivalLiquorSupply: rivalSupplySignals >= 1 && highValueDryBlocks >= 1 && knownLiquorRetailers <= knownLiquorProducers + 1,
    undersuppliedRetailDemand: knownLiquorRetailers >= knownLiquorProducers + 2,
  };
}

function hasDevelopableOwnedFront(w: WorldState, gang: Gang): boolean {
  for (const front of ownedBuildings(w, gang.id)) {
    if (
      front.isHQ ||
      front.cls === 'illegal' ||
      front.cls === 'empty' ||
      front.hidesId != null ||
      front.state !== 'trading' ||
      front.fbiClosedWeek != null
    ) {
      continue;
    }
    const centre = blockCentreBuilding(w, front.blockId);
    if (
      centre &&
      centre.state !== 'destroyed' &&
      centre.fbiClosedWeek == null &&
      centre.cls === 'empty' &&
      (centre.ownerGangId == null || centre.ownerGangId === gang.id)
    ) {
      return true;
    }
  }
  return false;
}

function findBestJazzClubVenture(
  w: WorldState,
  gang: Gang,
  buyBlocks: readonly Block[],
  budgetCap?: number,
): Omit<GangVenture, 'startedAt'> | null {
  let best: { b: Building; ask: number; score: number } | null = null;
  for (const blk of buyBlocks) {
    for (const b of buildingsOfBlock(w, blk)) {
      if (b.state === 'destroyed' || b.typeId !== 'jazzClub' || !purchasablePremisesType(b)) continue;
      const intel = buildingMapIntel(b, gang.id);
      if ((b.knowledge[gang.id] ?? 0) < 2 || intel.ownerGangId != null) continue;
      if (intel.protectionGangId != null && intel.protectionGangId !== gang.id) continue;
      const ask = premisesAskingPrice(w, b);
      if (budgetCap != null && ask > budgetCap) continue;
      const score = (blk.landValue ?? 45) * 8 - ask * 0.1;
      if (!best || score > best.score) best = { b, ask, score };
    }
  }
  if (!best) return null;
  return {
    targetTypeId: 'jazzClub',
    stage: 'acquireDepot',
    blockId: best.b.blockId,
    frontBuildingId: best.b.id,
    targetCash: best.ask,
  };
}

const DEDICATED_RETAIL_BAR_FRONTS = new Set([
  'cafe',
  'milkBar',
  'breakfastBar',
  'restaurant',
  'poolHall',
  'jazzClub',
  'hotelSmall',
  'hotelLarge',
]);

/**
 * Select the next multi-step empire venture according to the gang's `doctrine`,
 * honest city market conditions, and deterministic `rng` opening weights.
 */
export function selectDoctrineVenture(w: WorldState, gang: Gang, rng?: Rng): GangVenture | null {
  const doctrine = gangDoctrine(w, gang);
  const p = countPortfolio(w, gang);
  const chain = analyzeGangSupplyChain(w, gang.id);
  const now = campaignMinute(w);
  const buyBlocks = reachableBuyBlocks(w, gang.id);
  const noUnscoutedVentureBlocks = unscoutedVentureBlocksFromList(w, gang, buyBlocks).length === 0;
  const market = evaluateHonestCityMarket(w, gang, buyBlocks);

  const fin = evaluateGangFinances(w, gang);
  const totalIllicitCount =
    p.speakeasies + p.stills + p.breweries + p.brothels + p.casinos + p.insiderTradings + p.viceMid;
  // Step 2B.1: While `totalIllicitCount === 0` and the gang already owns a non-HQ street front
  // with a developable `emptyLand` centre lot, lock exclusively onto finishing `acquireCentreLot -> setupIllicit`!
  const lockFirstIllicitToOwnedFront = totalIllicitCount === 0 && hasDevelopableOwnedFront(w, gang);

  const firstVentureBudgetCap =
    totalIllicitCount === 0 && fin.ventureReadyCash < 14000
      ? Math.max(
          lockFirstIllicitToOwnedFront ? 9400 : gang.cash >= 11500 ? 14500 : 8800,
          fin.ventureReadyCash + 2600,
        )
      : undefined;
  let chosen: Omit<GangVenture, 'startedAt'> | null = null;

  if (doctrine === 'bootlegger') {
    if (p.speakeasies + p.jazzClubs === 0 && p.stills + p.breweries === 0) {
      const ownsDedicatedRetailFront = ownedBuildings(w, gang.id).some(
        (b) =>
          !b.isHQ &&
          b.hidesId == null &&
          b.state === 'trading' &&
          DEDICATED_RETAIL_BAR_FRONTS.has(b.typeId) &&
          blockCentreBuilding(w, b.blockId)?.cls === 'empty',
      );
      const canBranchEarly =
        !!rng && gang.cash < 20000 && !ownsDedicatedRetailFront;
      let bootBranch: 'retail' | 'producer' | 'depot' = 'retail';
      if (canBranchEarly && rng) {
        const retailWeight =
          (gang.personality === 'aggressive' ? 30 : 38) *
          (market.saturatedRivalLiquorSupply ? 2.4 : 1) *
          (market.undersuppliedRetailDemand ? 0.55 : 1);
        const producerWeight =
          (gang.personality === 'passive' ? 46 : 36) *
          (market.undersuppliedRetailDemand ? 2.4 : 1) *
          (market.saturatedRivalLiquorSupply ? 0.45 : 1);
        const depotWeight =
          !lockFirstIllicitToOwnedFront &&
          p.depots === 0 &&
          market.nearWaterfrontOrIndustrial &&
          gang.personality !== 'passive'
            ? 24
            : 0;
        bootBranch = rng.weighted([
          { item: 'retail' as const, weight: Math.max(5, Math.round(retailWeight)) },
          { item: 'producer' as const, weight: Math.max(5, Math.round(producerWeight)) },
          ...(depotWeight > 0 ? [{ item: 'depot' as const, weight: depotWeight }] : []),
        ]);
      } else if (market.undersuppliedRetailDemand && !ownsDedicatedRetailFront && gang.cash < 20000) {
        bootBranch = 'producer';
      }

      if (bootBranch === 'depot' && !lockFirstIllicitToOwnedFront) {
        chosen = findBestDepotVenture(w, gang, buyBlocks);
      }
      if (!chosen && bootBranch === 'producer') {
        chosen =
          findBestCandidateForIllicitType(w, gang, 'moonshineStill', buyBlocks, firstVentureBudgetCap, lockFirstIllicitToOwnedFront) ??
          findBestCandidateForIllicitType(w, gang, 'speakeasy', buyBlocks, firstVentureBudgetCap, lockFirstIllicitToOwnedFront);
      }
      if (!chosen) {
        chosen =
          findBestCandidateForIllicitType(w, gang, 'speakeasy', buyBlocks, firstVentureBudgetCap, lockFirstIllicitToOwnedFront) ??
          (!lockFirstIllicitToOwnedFront ? findBestJazzClubVenture(w, gang, buyBlocks, firstVentureBudgetCap) : null) ??
          (firstVentureBudgetCap != null
            ? pickBestAmongIllicit(
                w,
                gang,
                ['moonshineStill', 'numbersRacket', 'grifters', 'cardGames', 'diceGame'],
                buyBlocks,
                firstVentureBudgetCap,
                lockFirstIllicitToOwnedFront,
              )
            : null) ??
          (noUnscoutedVentureBlocks
            ? findBestCandidateForIllicitType(w, gang, 'speakeasy', buyBlocks, undefined, lockFirstIllicitToOwnedFront)
            : null);
      }
    } else if (p.speakeasies + p.jazzClubs === 0) {
      // Producer-first Bootlegger Venture 2: open Retail Outlet (`speakeasy` or `jazzClub`) to sell own liquor!
      chosen =
        findBestCandidateForIllicitType(w, gang, 'speakeasy', buyBlocks) ??
        findBestJazzClubVenture(w, gang, buyBlocks) ??
        findBestDepotVenture(w, gang, buyBlocks);
    } else if (p.stills + p.breweries === 0) {
      // Retail-first Bootlegger Venture 2: Vertical Integration (unless rival liquor saturates blocks & high-value dry retail exists).
      if (market.saturatedRivalLiquorSupply && p.speakeasies + p.jazzClubs < 2) {
        chosen =
          findBestCandidateForIllicitType(w, gang, 'speakeasy', buyBlocks) ??
          findBestJazzClubVenture(w, gang, buyBlocks) ??
          findBestCandidateForIllicitType(w, gang, 'moonshineStill', buyBlocks);
      } else if (p.speakeasies + p.jazzClubs >= 2 && gang.cash >= 18000) {
        chosen =
          ((p.depots === 0 || chain.needsIceProducer) && chain.hungryLiquorVenues >= 1
            ? findBestDepotVenture(w, gang, buyBlocks)
            : null) ??
          findBestCandidateForIllicitType(w, gang, 'brewery', buyBlocks) ??
          findBestDepotVenture(w, gang, buyBlocks) ??
          findBestCandidateForIllicitType(w, gang, 'moonshineStill', buyBlocks);
      } else {
        chosen =
          findBestCandidateForIllicitType(w, gang, 'moonshineStill', buyBlocks) ??
          findBestCandidateForIllicitType(w, gang, 'brewery', buyBlocks) ??
          findBestDepotVenture(w, gang, buyBlocks);
      }
    } else if (p.speakeasies + p.jazzClubs < 2) {
      chosen =
        findBestCandidateForIllicitType(w, gang, 'speakeasy', buyBlocks) ??
        findBestJazzClubVenture(w, gang, buyBlocks);
    } else if (p.depots === 0) {
      chosen = findBestDepotVenture(w, gang, buyBlocks) ?? findBestCandidateForIllicitType(w, gang, 'brewery', buyBlocks);
    } else if (p.breweries === 0) {
      chosen =
        findBestCandidateForIllicitType(w, gang, 'brewery', buyBlocks) ??
        findBestCandidateForIllicitType(w, gang, 'speakeasy', buyBlocks);
    } else {
      chosen = chain.needsLiquorProducer
        ? findBestCandidateForIllicitType(w, gang, 'brewery', buyBlocks) ??
          findBestCandidateForIllicitType(w, gang, 'moonshineStill', buyBlocks)
        : findBestCandidateForIllicitType(w, gang, 'speakeasy', buyBlocks) ?? findBestDepotVenture(w, gang, buyBlocks);
    }
  } else if (doctrine === 'syndicate') {
    if (p.viceMid + p.brothels + p.casinos + p.insiderTradings === 0) {
      let viceOrder: string[] = ['bookmaker', 'gamblingDen', 'loanShark'];
      if (rng && gang.cash < 30000) {
        const highLand = market.avgReachableLandValue >= 50;
        const primary = rng.weighted([
          {
            item: 'bookmaker',
            weight: (highLand ? 44 : 30) + (gang.personality === 'passive' ? 18 : 0),
          },
          {
            item: 'gamblingDen',
            weight: (highLand ? 36 : 38) + (gang.personality === 'normal' ? 14 : 0),
          },
          {
            item: 'loanShark',
            weight: (highLand ? 24 : 36) + (gang.personality === 'aggressive' ? 24 : 0),
          },
        ]);
        viceOrder = [primary, ...viceOrder.filter((x) => x !== primary)];
      }
      chosen =
        findBestCandidateForIllicitType(w, gang, viceOrder[0], buyBlocks, firstVentureBudgetCap, lockFirstIllicitToOwnedFront) ??
        pickBestAmongIllicit(w, gang, viceOrder, buyBlocks, firstVentureBudgetCap, lockFirstIllicitToOwnedFront) ??
        (firstVentureBudgetCap != null
          ? pickBestAmongIllicit(
              w,
              gang,
              ['numbersRacket', 'grifters', 'cardGames', 'diceGame'],
              buyBlocks,
              firstVentureBudgetCap,
              lockFirstIllicitToOwnedFront,
            )
          : null) ??
        (noUnscoutedVentureBlocks
          ? pickBestAmongIllicit(
              w,
              gang,
              ['diceGame', 'cardGames', 'grifters', 'numbersRacket', 'gamblingDen', 'bookmaker'],
              buyBlocks,
              undefined,
              lockFirstIllicitToOwnedFront,
            )
          : null);
    } else if (p.brothels === 0 && p.casinos === 0) {
      // Venture 2: weighted branch between Brothel (`whorehouse` leverage/graft) and early `casino` / `jazzClub`.
      const v2Choice =
        rng && gang.cash < 35000
          ? rng.weighted([
              { item: 'whorehouse' as const, weight: gang.personality === 'passive' ? 48 : 62 },
              { item: 'casino' as const, weight: market.avgReachableLandValue >= 50 ? 30 : 18 },
              { item: 'jazzClub' as const, weight: gang.cash < 30000 && p.jazzClubs === 0 ? 16 : 0 },
            ])
          : 'whorehouse';
      if (v2Choice === 'casino') {
        chosen =
          findBestCandidateForIllicitType(w, gang, 'casino', buyBlocks) ??
          findBestCandidateForIllicitType(w, gang, 'whorehouse', buyBlocks);
      } else if (v2Choice === 'jazzClub') {
        chosen =
          findBestJazzClubVenture(w, gang, buyBlocks) ??
          findBestCandidateForIllicitType(w, gang, 'whorehouse', buyBlocks);
      } else {
        chosen =
          findBestCandidateForIllicitType(w, gang, 'whorehouse', buyBlocks) ??
          pickBestAmongIllicit(w, gang, ['bookmaker', 'loanShark', 'gamblingDen'], buyBlocks);
      }
    } else if (p.brothels === 0) {
      chosen =
        findBestCandidateForIllicitType(w, gang, 'whorehouse', buyBlocks) ??
        pickBestAmongIllicit(w, gang, ['bookmaker', 'loanShark', 'gamblingDen'], buyBlocks);
    } else if (p.casinos === 0) {
      chosen =
        findBestCandidateForIllicitType(w, gang, 'casino', buyBlocks) ??
        findBestCandidateForIllicitType(w, gang, 'insiderTrading', buyBlocks) ??
        findBestCandidateForIllicitType(w, gang, 'whorehouse', buyBlocks);
    } else if (p.insiderTradings === 0) {
      chosen =
        findBestCandidateForIllicitType(w, gang, 'insiderTrading', buyBlocks) ??
        findBestCandidateForIllicitType(w, gang, 'casino', buyBlocks) ??
        findBestCandidateForIllicitType(w, gang, 'whorehouse', buyBlocks);
    } else {
      chosen = pickBestAmongIllicit(w, gang, ['casino', 'whorehouse', 'insiderTrading', 'bookmaker'], buyBlocks);
    }
  } else {
    // `'enforcer'` Roadmap: Core Turf Venue (`loanShark`, `prizeFight`, `numbersRacket`/`bookmaker`) -> `speakeasy` / `teamsters` / `gamblingDen`
    if (p.viceMid + p.speakeasies + p.casinos + p.brothels === 0) {
      let enfOrder: string[] = ['loanShark', 'prizeFight', 'bookmaker', 'numbersRacket'];
      if (rng) {
        const primary = rng.weighted([
          { item: 'loanShark', weight: gang.personality === 'normal' ? 42 : 34 },
          { item: 'prizeFight', weight: gang.personality === 'aggressive' ? 48 : 30 },
          { item: 'numbersRacket', weight: gang.personality === 'passive' ? 40 : 22 },
          { item: 'bookmaker', weight: market.avgReachableLandValue >= 50 ? 28 : 16 },
        ]);
        enfOrder = [primary, ...enfOrder.filter((x) => x !== primary)];
      }
      chosen =
        findBestCandidateForIllicitType(w, gang, enfOrder[0], buyBlocks, firstVentureBudgetCap, lockFirstIllicitToOwnedFront) ??
        pickBestAmongIllicit(w, gang, enfOrder, buyBlocks, firstVentureBudgetCap, lockFirstIllicitToOwnedFront) ??
        (firstVentureBudgetCap != null
          ? pickBestAmongIllicit(
              w,
              gang,
              ['cardGames', 'diceGame', 'grifters'],
              buyBlocks,
              firstVentureBudgetCap,
              lockFirstIllicitToOwnedFront,
            )
          : null) ??
        (noUnscoutedVentureBlocks
          ? pickBestAmongIllicit(
              w,
              gang,
              ['diceGame', 'cardGames', 'numbersRacket', 'prizeFight', 'loanShark'],
              buyBlocks,
              undefined,
              lockFirstIllicitToOwnedFront,
            )
          : null);
    } else if (p.speakeasies === 0 && p.teamsters === 0) {
      const v2Order = rng
        ? (() => {
            const pick = rng.weighted([
              { item: 'speakeasy', weight: 42 },
              { item: 'teamsters', weight: gang.personality === 'aggressive' ? 38 : 28 },
              { item: 'gamblingDen', weight: 26 },
            ]);
            return [pick, ...['speakeasy', 'teamsters', 'gamblingDen'].filter((x) => x !== pick)];
          })()
        : ['speakeasy', 'teamsters', 'gamblingDen'];
      chosen =
        findBestCandidateForIllicitType(w, gang, v2Order[0], buyBlocks) ??
        pickBestAmongIllicit(w, gang, v2Order, buyBlocks);
    } else if (p.speakeasies === 0) {
      chosen =
        findBestCandidateForIllicitType(w, gang, 'speakeasy', buyBlocks) ??
        pickBestAmongIllicit(w, gang, ['teamsters', 'gamblingDen', 'loanShark'], buyBlocks);
    } else {
      chosen = pickBestAmongIllicit(w, gang, ['teamsters', 'gamblingDen', 'prizeFight', 'loanShark', 'speakeasy'], buyBlocks);
    }
  }

  // Fallback ONLY when zero unscouted venture blocks remain within BUY_REACH_BLOCKS, no owned developable
  // front is waiting for Venture 1 (`!lockFirstIllicitToOwnedFront`), and cash >= $7.5k:
  if (!chosen && !lockFirstIllicitToOwnedFront && noUnscoutedVentureBlocks && gang.cash >= 7500) {
    let bestFallback: { b: Building; score: number } | null = null;
    for (const blk of buyBlocks) {
      for (const b of buildingsOfBlock(w, blk)) {
        if (b.state === 'destroyed' || b.cls === 'empty' || b.cls === 'illegal') continue;
        if (!purchasablePremisesType(b)) continue;
        const intel = buildingMapIntel(b, gang.id);
        if ((b.knowledge[gang.id] ?? 0) < 2 || intel.ownerGangId != null) continue;
        if (intel.protectionGangId != null && intel.protectionGangId !== gang.id) continue;
        const s = scorePremisesAcquisitionForGang(w, gang, b, chain);
        if (!bestFallback || s > bestFallback.score) bestFallback = { b, score: s };
      }
    }
    if (bestFallback) {
      chosen = {
        targetTypeId: bestFallback.b.typeId,
        stage: 'acquireDepot',
        blockId: bestFallback.b.blockId,
        frontBuildingId: bestFallback.b.id,
        targetCash: premisesAskingPrice(w, bestFallback.b),
      };
    }
  }

  return chosen ? { ...chosen, startedAt: now } : null;
}

function hasInFlightVentureOrder(w: WorldState, gang: Gang, venture: GangVenture): boolean {
  for (const o of Object.values(w.orders)) {
    if (o.gangId !== gang.id || o.isStreetOrder || !OPEN_ORDER_STATES.has(o.state)) continue;
    if (o.type === 'buyPremises') {
      if (
        (venture.frontBuildingId != null && o.targetBuildingIds.includes(venture.frontBuildingId)) ||
        (venture.centreBuildingId != null && o.targetBuildingIds.includes(venture.centreBuildingId))
      ) {
        return true;
      }
    } else if (o.type === 'setUpBusiness') {
      if (venture.centreBuildingId != null && o.targetBuildingIds.includes(venture.centreBuildingId)) {
        return true;
      }
    }
  }
  return false;
}

function isDoctrineCompatibleTarget(doctrine: string, typeId: string): boolean {
  if (doctrine === 'bootlegger') {
    return [
      'speakeasy',
      'jazzClub',
      'moonshineStill',
      'brewery',
      'warehouse',
      'iceHouse',
      'haulageCompany',
      'numbersRacket',
      'grifters',
      'cardGames',
      'diceGame',
    ].includes(typeId);
  }
  if (doctrine === 'syndicate') {
    return [
      'bookmaker',
      'gamblingDen',
      'loanShark',
      'whorehouse',
      'casino',
      'insiderTrading',
      'jazzClub',
      'numbersRacket',
      'grifters',
      'cardGames',
      'diceGame',
    ].includes(typeId);
  }
  return [
    'loanShark',
    'prizeFight',
    'bookmaker',
    'numbersRacket',
    'speakeasy',
    'teamsters',
    'gamblingDen',
    'cardGames',
    'diceGame',
    'grifters',
  ].includes(typeId);
}

/**
 * Reconcile, update `targetCash` on, or re-select `gang.activeVenture` (safe to call
 * even when no idle crew is free so `SyndicateCFO` always knows `targetCash`!).
 */
export function syncActiveVenture(w: WorldState, gang: Gang, rng?: Rng): GangVenture | null {
  let v = gang.activeVenture;
  const doctrine = gangDoctrine(w, gang);

  if (v) {
    if (hasInFlightVentureOrder(w, gang, v)) {
      // Cash is already reserved via `committedOrderCash`; avoid double-reserving in `ventureSavings`.
      v.targetCash = 0;
      return v;
    }

    if (v.stage === 'acquireDepot') {
      const site = v.frontBuildingId != null ? w.buildings[v.frontBuildingId] : undefined;
      const siteIntel = site ? buildingMapIntel(site, gang.id) : null;
      const p = countPortfolio(w, gang);
      const totalIllicit =
        p.speakeasies + p.stills + p.breweries + p.brothels + p.casinos + p.insiderTradings + p.viceMid;
      const invalidDepot =
        !site ||
        site.state === 'destroyed' ||
        site.ownerGangId != null ||
        (site.knowledge[gang.id] ?? 0) < 2 ||
        siteIntel?.ownerGangId != null ||
        (siteIntel?.protectionGangId != null && siteIntel.protectionGangId !== gang.id) ||
        !nearTerritory(w, gang.id, site.blockId, BUY_REACH_BLOCKS) ||
        (totalIllicit === 0 && hasDevelopableOwnedFront(w, gang));
      if (invalidDepot) {
        delete gang.activeVenture;
        v = undefined;
      } else if (!isDoctrineCompatibleTarget(doctrine, v.targetTypeId)) {
        const preferred = selectDoctrineVenture(w, gang, rng);
        if (preferred) {
          gang.activeVenture = preferred;
          v = preferred;
        }
      } else {
        v.targetCash = premisesAskingPrice(w, site);
      }
    } else {
      const def = BUILDING_BY_ID[v.targetTypeId];
      const front = v.frontBuildingId != null ? w.buildings[v.frontBuildingId] : undefined;
      const centre =
        v.centreBuildingId != null
          ? w.buildings[v.centreBuildingId]
          : v.blockId != null
            ? blockCentreBuilding(w, v.blockId)
            : undefined;

      const completed =
        !!centre &&
        centre.ownerGangId === gang.id &&
        centre.typeId === v.targetTypeId &&
        centre.state !== 'destroyed';

      const frontInvalid =
        !front ||
        front.state === 'destroyed' ||
        front.fbiClosedWeek != null ||
        (front.ownerGangId != null && front.ownerGangId !== gang.id) ||
        (front.ownerGangId === gang.id && front.hidesId != null && front.hidesId !== centre?.id) ||
        (front.ownerGangId == null && !nearTerritory(w, gang.id, front.blockId, BUY_REACH_BLOCKS));

      const centreInvalid =
        !centre ||
        centre.state === 'destroyed' ||
        centre.fbiClosedWeek != null ||
        (centre.ownerGangId != null && centre.ownerGangId !== gang.id) ||
        (centre.cls !== 'empty' && centre.typeId !== v.targetTypeId);

      if (!def || completed || frontInvalid || centreInvalid) {
        delete gang.activeVenture;
        v = undefined;
      } else {
        // 1. Advance stage FIRST based on actual ownership of `front` and `centre` so we never
        //    treat an already-purchased front as an unstarted `acquireFront` venture!
        if (front.ownerGangId === gang.id) {
          v.centreBuildingId = centre.id;
          if (centre.ownerGangId === gang.id && centre.cls === 'empty') {
            v.stage = 'setupIllicit';
            v.targetCash = def.cost;
          } else if (centre.ownerGangId == null && centre.cls === 'empty' && !centreLotNeedsFront(w, gang.id, centre)) {
            v.stage = 'acquireCentreLot';
            v.targetCash = premisesAskingPrice(w, centre);
          }
        } else {
          v.stage = 'acquireFront';
          v.targetCash = premisesAskingPrice(w, front);
        }

        // 2. Preserve seeded `v.targetTypeId` variety unless doctrine changed, or an owned front
        //    should preempt `acquireFront` on Venture 1, or a cheaper same-front setup is ready now.
        const p = countPortfolio(w, gang);
        const totalIllicit =
          p.speakeasies + p.stills + p.breweries + p.brothels + p.casinos + p.insiderTradings + p.viceMid;
        const shouldLockOwnedFront =
          v.stage === 'acquireFront' && totalIllicit === 0 && hasDevelopableOwnedFront(w, gang);
        const doctrineMismatch = !isDoctrineCompatibleTarget(doctrine, v.targetTypeId);
        const finNow = evaluateGangFinances(w, gang);
        const needAffordableCheck = v.stage === 'setupIllicit' && finNow.ventureReadyCash < def.cost;

        if (shouldLockOwnedFront || doctrineMismatch || needAffordableCheck) {
          const preferred = selectDoctrineVenture(w, gang, doctrineMismatch ? rng : undefined);
          if (preferred && preferred.targetTypeId !== v.targetTypeId) {
            const sameFront = preferred.frontBuildingId === front.id;
            const canPivot =
              shouldLockOwnedFront ||
              doctrineMismatch ||
              (sameFront &&
                v.stage === 'setupIllicit' &&
                finNow.ventureReadyCash < def.cost &&
                finNow.ventureReadyCash >= preferred.targetCash);
            if (canPivot) {
              gang.activeVenture = preferred;
              v = preferred;
            }
          } else if (shouldLockOwnedFront && preferred && preferred.frontBuildingId !== front.id) {
            gang.activeVenture = preferred;
            v = preferred;
          }
        }
      }
    }
  }

  if (!v) {
    const next = selectDoctrineVenture(w, gang, rng);
    if (next) {
      gang.activeVenture = next;
      v = next;
    }
  }

  ratchetVentureEscrow(w, gang);
  return v ?? null;
}

/**
 * Advance `gang`'s multi-step empire venture (and staff any unmanaged premises).
 * Replaces the stateless `manageProperty` pass while preserving its signature.
 */
export function advanceGangVenture(w: WorldState, rng: Rng | undefined, gang: Gang, teamIds: ID[]): boolean {
  // 1. Top priority: staff any owned trading premise missing a manager so it earns full income.
  if (staffUnmanagedPremises(w, gang, teamIds)) return true;

  // 2. Sync or pick the gang's active multi-step venture so CFO locks 70% savings even if no crew is free yet.
  const venture = syncActiveVenture(w, gang, rng);
  if (!venture || !teamIds.length) return false;
  if (hasInFlightVentureOrder(w, gang, venture)) return false;

  const fin = evaluateGangFinances(w, gang);
  const hasAnyIllicit = ownedBuildings(w, gang.id).some(
    (b) => !b.isHQ && b.cls === 'illegal' && b.state !== 'destroyed' && b.fbiClosedWeek == null,
  );
  const day = Math.floor(w.minute / FULL_DAY_MINUTES);
  const usableVentureCash =
    venture.stage === 'setupIllicit' && !hasAnyIllicit && day <= 4
      ? Math.max(0, gang.cash - fin.committedCash - Math.round(fin.weeklyWageBill * 0.45))
      : fin.ventureReadyCash;
  if (usableVentureCash < venture.targetCash) return false;

  const team = w.teams[teamIds[0]];
  if (!team) return false;

  if (venture.stage === 'acquireDepot' || venture.stage === 'acquireFront') {
    const siteId = venture.frontBuildingId;
    const site = siteId != null ? w.buildings[siteId] : undefined;
    if (!site) return false;
    const spareAfterPurchase = fin.ventureReadyCash - venture.targetCash;
    prepareCrewForManagedOpening(w, gang, team, spareAfterPurchase);
    const manpower = Math.min(2, Math.max(1, team.memberIds.length + 1));
    if (
      issueOrder(w, gang.id, {
        teamId: team.id,
        type: 'buyPremises',
        buildingIds: [site.id],
        opts: { manpower },
      }).ok
    ) {
      venture.targetCash = 0;
      return true;
    }
    return false;
  }

  if (venture.stage === 'acquireCentreLot') {
    const centreId = venture.centreBuildingId;
    const centre = centreId != null ? w.buildings[centreId] : undefined;
    if (!centre) return false;
    if (
      issueOrder(w, gang.id, {
        teamId: team.id,
        type: 'buyPremises',
        buildingIds: [centre.id],
        opts: { manpower: 1 },
      }).ok
    ) {
      venture.targetCash = 0;
      return true;
    }
    return false;
  }

  if (venture.stage === 'setupIllicit') {
    const front = venture.frontBuildingId != null ? w.buildings[venture.frontBuildingId] : undefined;
    const centre = venture.centreBuildingId != null ? w.buildings[venture.centreBuildingId] : undefined;
    if (!front || !centre || front.state !== 'trading') return false;
    const bestTeamId =
      [...teamIds].sort((ta, tb) => {
        const teamA = w.teams[ta];
        const teamB = w.teams[tb];
        return (
          (teamB ? bestCrewManagerScore(w, teamB, venture.targetTypeId) : -1) -
          (teamA ? bestCrewManagerScore(w, teamA, venture.targetTypeId) : -1)
        );
      })[0] ?? team.id;
    const setupTeam = w.teams[bestTeamId] ?? team;
    const spareAfterSetup = fin.ventureReadyCash - venture.targetCash;
    prepareCrewForManagedOpening(w, gang, setupTeam, spareAfterSetup, venture.targetTypeId);
    const manpower = Math.min(2, Math.max(1, setupTeam.memberIds.length + 1));
    if (
      issueOrder(w, gang.id, {
        teamId: setupTeam.id,
        type: 'setUpBusiness',
        buildingIds: [centre.id],
        opts: {
          businessTypeId: venture.targetTypeId,
          frontBuildingId: front.id,
          manpower,
        },
      }).ok
    ) {
      venture.targetCash = 0;
      return true;
    }
    return false;
  }

  return false;
}

function unscoutedVentureBlocksFromList(
  w: WorldState,
  gang: Gang,
  buyBlocks: readonly Block[],
): ID[] {
  const out: ID[] = [];
  for (const blk of buyBlocks) {
    const centre = blockCentreBuilding(w, blk.id);
    if (!centre || centre.cls !== 'empty' || centre.ownerGangId != null || centre.state === 'destroyed') continue;
    const hasUnscoutedFront = buildingsOfBlock(w, blk).some(
      (b) =>
        b.id !== centre.id &&
        b.cls !== 'empty' &&
        b.cls !== 'illegal' &&
        purchasablePremisesType(b) &&
        (b.knowledge[gang.id] ?? 0) < 2,
    );
    if (hasUnscoutedFront) out.push(blk.id);
  }
  return out;
}

/**
 * Candidate blocks within `BUY_REACH_BLOCKS` that still have unscouted street fronts
 * AND a vacant `emptyLand` centre lot — prioritized for `explore` when `activeVenture`
 * needs mapped fronts.
 */
export function unscoutedVentureBlocks(w: WorldState, gang: Gang): ID[] {
  return unscoutedVentureBlocksFromList(w, gang, reachableBuyBlocks(w, gang.id));
}

export const VenturePlanner = {
  staffUnmanagedPremises,
  selectDoctrineVenture,
  syncActiveVenture,
  advanceGangVenture,
  unscoutedVentureBlocks,
};
