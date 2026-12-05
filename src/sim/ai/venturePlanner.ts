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
import type { Block, Building, Gang, GangVenture, ID, Person, Team, WorldState } from '../types';
import { buildingsOfBlock, CENTRE_LOT, ownedBuildings, teamsOf, territoryBlocks } from '../world';
import { evaluateGangFinances } from './cfo';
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
function prepareCrewForManagedOpening(w: WorldState, gang: Gang, team: Team, spareCash: number): boolean {
  const activeMembers = team.memberIds.filter((id) => w.people[id]?.status === 'active');
  if (activeMembers.length >= 1) return true;

  const pool = freePoolHoods(w, gang);
  if (pool.length >= 1) {
    moveToTeam(w, gang.id, pool[0].id, team.id);
    return team.memberIds.some((id) => w.people[id]?.status === 'active') || freePoolHoods(w, gang).length > 0;
  }

  // Pull a spare hood from another idle crew with >= 2 members if available.
  for (const other of teamsOf(w, gang)) {
    if (other.id === team.id || other.memberIds.length < 2) continue;
    const busy = other.orderIds.some((oid) => w.orders[oid] && OPEN_ORDER_STATES.has(w.orders[oid].state));
    if (busy) continue;
    const candidateId = other.memberIds.find((id) => {
      const p = w.people[id];
      return p && p.status === 'active' && p.orderId == null && !p.streetOrder && p.buildingId == null;
    });
    if (candidateId != null && moveToTeam(w, gang.id, candidateId, team.id).ok) {
      return true;
    }
  }

  // Hire 1 recruit directly onto the crew if affordable so the business opens staffed.
  for (const rid of [...gang.recruitIds]) {
    const rec = w.people[rid];
    if (!rec || rec.gangId != null || rec.status !== 'active' || rec.role !== 'hood') continue;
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

  const fin = evaluateGangFinances(w, gang);
  for (const tid of teamIds) {
    const team = w.teams[tid];
    if (!team) continue;
    if (!prepareCrewForManagedOpening(w, gang, team, fin.availableLiquidCash)) continue;
    if (
      issueOrder(w, gang.id, {
        teamId: team.id,
        type: 'runBusiness',
        buildingIds: [unmanaged[0].id],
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
    const landWeight = illegalTypeId === 'casino' || illegalTypeId === 'whorehouse' ? 7 : 3;
    const score =
      cover * 2200 +
      (blk?.landValue ?? 40) * landWeight +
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

      const landWeight = illegalTypeId === 'casino' || illegalTypeId === 'whorehouse' ? 8 : 3;
      const askPenalty = gang.cash < 14000 ? 0.32 : 0.06;
      const score =
        cover * 2000 +
        (front.protection?.gangId === gang.id ? 140 : 0) +
        (isStorageSite(front) && illegalTypeId === 'brewery' ? 450 : 0) +
        (blk.landValue ?? 40) * landWeight -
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
): Omit<GangVenture, 'startedAt'> | null {
  let best: { plan: Omit<GangVenture, 'startedAt'>; rank: number } | null = null;
  for (let idx = 0; idx < candidates.length; idx++) {
    const typeId = candidates[idx];
    const plan = findBestCandidateForIllicitType(w, gang, typeId, buyBlocks, budgetCap);
    if (!plan) continue;
    const front = plan.frontBuildingId != null ? w.buildings[plan.frontBuildingId] : undefined;
    const cover = front ? coverQuality(typeId, front.typeId) : 0.5;
    const stageBonus = plan.stage === 'setupIllicit' ? 2200 : plan.stage === 'acquireCentreLot' ? 1600 : 0;
    const rank = cover * 1500 + stageBonus - idx * 80 - plan.targetCash * 0.08;
    if (!best || rank > best.rank) {
      best = { plan, rank };
    }
  }
  return best ? best.plan : null;
}

/**
 * Select the next multi-step empire venture according to the gang's `doctrine`.
 */
export function selectDoctrineVenture(w: WorldState, gang: Gang): GangVenture | null {
  const doctrine = gangDoctrine(w, gang);
  const p = countPortfolio(w, gang);
  const chain = analyzeGangSupplyChain(w, gang.id);
  const now = campaignMinute(w);
  const buyBlocks = reachableBuyBlocks(w, gang.id);
  const noUnscoutedVentureBlocks = unscoutedVentureBlocksFromList(w, gang, buyBlocks).length === 0;

  const fin = evaluateGangFinances(w, gang);
  const totalIllicitCount =
    p.speakeasies + p.jazzClubs + p.stills + p.breweries + p.brothels + p.casinos + p.insiderTradings + p.viceMid;
  // For a gang's very first illicit venue on normal starting cash, cap total 3-step cost
  // (`front + centreLot + setup`) to reachable capital (`ventureReadyCash + $2,600` = ~1 week's racket income)
  // so it never commits $18k to a luxury front before opening a fast-payback starter operation!
  const firstVentureBudgetCap =
    totalIllicitCount === 0 && fin.ventureReadyCash < 14000
      ? Math.max(8200, fin.ventureReadyCash + 2600)
      : undefined;
  let chosen: Omit<GangVenture, 'startedAt'> | null = null;

  if (doctrine === 'bootlegger') {
    if (p.speakeasies + p.jazzClubs === 0) {
      // Venture 1: First Retail Outlet (Speakeasy; or affordable Moonshine Still / starter back-room if full 3-step Speakeasy exceeds early capital).
      chosen =
        findBestCandidateForIllicitType(w, gang, 'speakeasy', buyBlocks, firstVentureBudgetCap) ??
        (firstVentureBudgetCap != null && p.viceMid + p.stills === 0
          ? pickBestAmongIllicit(
              w,
              gang,
              ['moonshineStill', 'numbersRacket', 'grifters', 'cardGames', 'diceGame'],
              buyBlocks,
              firstVentureBudgetCap,
            )
          : null) ??
        (noUnscoutedVentureBlocks ? findBestCandidateForIllicitType(w, gang, 'speakeasy', buyBlocks) : null);
    } else if (p.stills + p.breweries === 0) {
      // Venture 2: Vertical Integration (Moonshine Still, or Depot / Illegal Brewery when >= 2 outlets are hungry).
      if (p.speakeasies + p.jazzClubs >= 2 && gang.cash >= 18000) {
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
      // Venture 3: Second Retail Outlet to absorb remaining Moonshine Still output.
      chosen = findBestCandidateForIllicitType(w, gang, 'speakeasy', buyBlocks);
    } else if (p.depots === 0) {
      // Venture 4: Logistics Depot (Warehouse / Ice House / Haulage Company).
      chosen = findBestDepotVenture(w, gang, buyBlocks) ?? findBestCandidateForIllicitType(w, gang, 'brewery', buyBlocks);
    } else if (p.breweries === 0) {
      // Venture 5: Industrial Bootlegging Scale (Illegal Brewery — 260 crates/wk).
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
      // Venture 1: Fast Cash Vice (Bookmaker / Gambling Den / Loan Shark, or affordable Card/Dice/Grifters/Numbers within early 3-step budget).
      chosen =
        pickBestAmongIllicit(w, gang, ['bookmaker', 'gamblingDen', 'loanShark'], buyBlocks, firstVentureBudgetCap) ??
        (firstVentureBudgetCap != null
          ? pickBestAmongIllicit(w, gang, ['numbersRacket', 'grifters', 'cardGames', 'diceGame'], buyBlocks, firstVentureBudgetCap)
          : null) ??
        (noUnscoutedVentureBlocks
          ? pickBestAmongIllicit(w, gang, ['diceGame', 'cardGames', 'grifters', 'numbersRacket', 'gamblingDen', 'bookmaker'], buyBlocks)
          : null);
    } else if (p.brothels === 0) {
      // Venture 2: Brothel (`whorehouse`) — high cash margin + 60% official-bribe leverage!
      chosen =
        findBestCandidateForIllicitType(w, gang, 'whorehouse', buyBlocks) ??
        pickBestAmongIllicit(w, gang, ['bookmaker', 'loanShark', 'gamblingDen'], buyBlocks);
    } else if (p.casinos === 0) {
      // Venture 3: Downtown Crown Jewel (`casino`).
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
    // `'enforcer'` Roadmap: Core Turf Venue -> Speakeasy / Teamsters / Gambling Den -> Expansion
    if (p.viceMid + p.speakeasies + p.casinos + p.brothels === 0) {
      chosen =
        pickBestAmongIllicit(w, gang, ['loanShark', 'prizeFight', 'bookmaker', 'numbersRacket'], buyBlocks, firstVentureBudgetCap) ??
        (firstVentureBudgetCap != null
          ? pickBestAmongIllicit(w, gang, ['cardGames', 'diceGame', 'grifters'], buyBlocks, firstVentureBudgetCap)
          : null) ??
        (noUnscoutedVentureBlocks
          ? pickBestAmongIllicit(w, gang, ['diceGame', 'cardGames', 'numbersRacket', 'prizeFight', 'loanShark'], buyBlocks)
          : null);
    } else if (p.speakeasies === 0) {
      chosen =
        findBestCandidateForIllicitType(w, gang, 'speakeasy', buyBlocks) ??
        pickBestAmongIllicit(w, gang, ['teamsters', 'gamblingDen', 'loanShark'], buyBlocks);
    } else {
      chosen = pickBestAmongIllicit(w, gang, ['teamsters', 'gamblingDen', 'prizeFight', 'loanShark', 'speakeasy'], buyBlocks);
    }
  }

  // Fallback ONLY once the gang already has >= 1 illicit venue (or zero unscouted venture blocks remain and cash >= $15k):
  // NEVER blow Week-1 seed capital on a random `tenementPoor` before scouting adjacent commercial blocks!
  if (!chosen && (totalIllicitCount >= 1 || (noUnscoutedVentureBlocks && gang.cash >= 15000))) {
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

/**
 * Reconcile, update `targetCash` on, or re-select `gang.activeVenture` (safe to call
 * even when no idle crew is free so `SyndicateCFO` always knows `targetCash`!).
 */
export function syncActiveVenture(w: WorldState, gang: Gang): GangVenture | null {
  let v = gang.activeVenture;

  if (v) {
    if (hasInFlightVentureOrder(w, gang, v)) {
      // Cash is already reserved via `committedOrderCash`; avoid double-reserving in `ventureSavings`.
      v.targetCash = 0;
      return v;
    }

    if (v.stage === 'acquireDepot') {
      const site = v.frontBuildingId != null ? w.buildings[v.frontBuildingId] : undefined;
      const siteIntel = site ? buildingMapIntel(site, gang.id) : null;
      const invalidDepot =
        !site ||
        site.state === 'destroyed' ||
        site.ownerGangId != null ||
        (site.knowledge[gang.id] ?? 0) < 2 ||
        siteIntel?.ownerGangId != null ||
        (siteIntel?.protectionGangId != null && siteIntel.protectionGangId !== gang.id) ||
        !nearTerritory(w, gang.id, site.blockId, BUY_REACH_BLOCKS);
      if (invalidDepot) {
        delete gang.activeVenture;
        v = undefined;
      } else {
        const preferred = selectDoctrineVenture(w, gang);
        if (
          preferred &&
          (preferred.targetTypeId !== v.targetTypeId || preferred.frontBuildingId !== v.frontBuildingId)
        ) {
          gang.activeVenture = preferred;
          v = preferred;
        } else {
          v.targetCash = premisesAskingPrice(w, site);
        }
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

        // 2. Only pivot `v` before buying `front`, OR for an urgent supply-chain depot before buying `centre`,
        //    OR onto a better/affordable illicit venue behind the SAME `front` (or after a doctrine override).
        const preferred = selectDoctrineVenture(w, gang);
        if (preferred && preferred.targetTypeId !== v.targetTypeId) {
          const sameFront = preferred.frontBuildingId === front.id;
          const finNow = evaluateGangFinances(w, gang);
          const bootleggerOverride =
            v.stage === 'acquireCentreLot' &&
            gangDoctrine(w, gang) === 'bootlegger' &&
            preferred.targetTypeId === 'speakeasy' &&
            v.targetTypeId !== 'speakeasy';
          const canPivot =
            v.stage === 'acquireFront' ||
            (v.stage === 'acquireCentreLot' && preferred.stage === 'acquireDepot') ||
            bootleggerOverride ||
            (sameFront &&
              (v.stage === 'acquireCentreLot' ||
                (v.stage === 'setupIllicit' &&
                  finNow.ventureReadyCash < def.cost &&
                  finNow.ventureReadyCash >= preferred.targetCash)));
          if (canPivot) {
            gang.activeVenture = preferred;
            v = preferred;
          }
        }
      }
    }
  }

  if (!v) {
    const next = selectDoctrineVenture(w, gang);
    if (next) {
      gang.activeVenture = next;
      v = next;
    }
  }

  return v ?? null;
}

/**
 * Advance `gang`'s multi-step empire venture (and staff any unmanaged premises).
 * Replaces the stateless `manageProperty` pass while preserving its signature.
 */
export function advanceGangVenture(w: WorldState, rng: Rng | undefined, gang: Gang, teamIds: ID[]): boolean {
  void rng;
  // 1. Top priority: staff any owned trading premise missing a manager so it earns full income.
  if (staffUnmanagedPremises(w, gang, teamIds)) return true;

  // 2. Sync or pick the gang's active multi-step venture so CFO locks 70% savings even if no crew is free yet.
  const venture = syncActiveVenture(w, gang);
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
    const spareAfterSetup = fin.ventureReadyCash - venture.targetCash;
    prepareCrewForManagedOpening(w, gang, team, spareAfterSetup);
    const manpower = Math.min(2, Math.max(1, team.memberIds.length + 1));
    if (
      issueOrder(w, gang.id, {
        teamId: team.id,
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
