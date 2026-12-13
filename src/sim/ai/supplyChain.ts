import { buyFreightTruck, setFreightPolicy } from '../api';
import { BUILDING_BY_ID, coverQuality, ILLEGAL_TYPES } from '../data/buildings';
import { slumRacketMultiplier } from '../systems/economy';
import { goodsRetailer, isStorageSite } from '../goodsStorage';
import { buildingMapIntel } from '../mapIntel';
import type { Rng } from '../rng';
import type { AiDoctrine, Building, BuildingType, FreightPolicy, Gang, ID, OrderType, Vec2, WorldState } from '../types';
import { roadPosition, vehicleRoute } from '../vehicleNavigation';
import { allBuildings, buildingDoor, buildingsOfBlock, dist, ownedBuildings } from '../world';
import { gangDoctrine, gangOperatingReserve } from './doctrines';

export interface GangSupplyChainSummary {
  liquorSupplyWeekly: number;
  liquorDemandWeekly: number;
  meatSupplyWeekly: number;
  meatDemandWeekly: number;
  iceSupplyWeekly: number;
  iceDemandWeekly: number;
  counterfeitSupplyWeekly: number;
  hungryLiquorVenues: number;
  hungryMeatVenues: number;
  hungryIceVenues: number;
  downstreamConsumerCount: number;
  depots: Building[];
  hasBreweryFront: boolean;
  needsLiquorProducer: boolean;
  hasSurplusLiquor: boolean;
  needsMeatProducer: boolean;
  hasSurplusMeat: boolean;
  needsIceProducer: boolean;
  hasSurplusIce: boolean;
  needsDepot: boolean;
}

const BREWERY_FRONTS = new Set(['cannery', 'iceHouse', 'haulageCompany', 'warehouse']);
const STILL_FRONTS = new Set(['drugStore', 'plumbers', 'laundry', 'cannery']);
const SPEAKEASY_FRONTS = new Set([
  'restaurant',
  'milkBar',
  'cafe',
  'breakfastBar',
  'poolHall',
  'hotelSmall',
  'hotelLarge',
]);
const SYNDICATE_FAVORED_LEGAL = new Set([
  'jazzClub',
  'hotelLarge',
  'hotelSmall',
  'restaurant',
  'bankLarge',
  'bankSmall',
  'departmentStore',
  'massageParlor',
  'danceStudio',
  'financeCompany',
  'jewellers',
  'furrier',
  'movieTheater',
]);
const ENFORCER_FAVORED_LEGAL = new Set([
  'poolHall',
  'gym',
  'pawnbroker',
  'cafe',
  'autoShop',
  'garageDepot',
  'milkBar',
  'breakfastBar',
]);
const BOOTLEGGER_FAVORED_LEGAL = new Set([
  'haulageCompany',
  'iceHouse',
  'slaughterhouse',
  'warehouse',
  'cannery',
  'jazzClub',
  'restaurant',
  'butchers',
  'cafe',
  'poolHall',
]);

const UPSTREAM_HUB_TYPES = new Set([
  'brewery',
  'moonshineStill',
  'counterfeitPress',
  'warehouse',
  'haulageCompany',
  'iceHouse',
  'slaughterhouse',
]);

const HIGH_MARGIN_VICE_TYPES = new Set([
  'casino',
  'whorehouse',
  'speakeasy',
  'insiderTrading',
  'bankLarge',
  'departmentStore',
  'hotelLarge',
  'loanShark',
  'bookmaker',
  'jazzClub',
]);

export function analyzeGangSupplyChain(w: WorldState, gangId: ID): GangSupplyChainSummary {
  const owned = ownedBuildings(w, gangId).filter(
    (b) => b.state !== 'destroyed' && b.fbiClosedWeek == null,
  );
  let liquorSupplyWeekly = 0;
  let liquorDemandWeekly = 0;
  let meatSupplyWeekly = 0;
  let meatDemandWeekly = 0;
  let iceSupplyWeekly = 0;
  let iceDemandWeekly = 0;
  let counterfeitSupplyWeekly = 0;
  let hungryLiquorVenues = 0;
  let hungryMeatVenues = 0;
  let hungryIceVenues = 0;
  let downstreamConsumerCount = 0;
  let hasBreweryFront = false;
  const depots: Building[] = [];

  for (const b of owned) {
    if (isStorageSite(b)) depots.push(b);
    if (BREWERY_FRONTS.has(b.typeId) && b.hidesId == null) hasBreweryFront = true;

    const def = BUILDING_BY_ID[b.typeId];
    if (def?.produces?.kind === 'liquor') liquorSupplyWeekly += def.produces.amount;
    if (def?.produces?.kind === 'counterfeit') counterfeitSupplyWeekly += def.produces.amount;
    if (b.typeId === 'slaughterhouse') meatSupplyWeekly += 400;
    if (b.typeId === 'iceHouse') iceSupplyWeekly += 400;

    let isConsumer = false;
    if (b.typeId === 'speakeasy') {
      liquorDemandWeekly += 40;
      iceDemandWeekly += 10;
      isConsumer = true;
      if (b.stock.liquor < 25) hungryLiquorVenues++;
      if ((b.legalStock?.ice ?? 0) < 8) hungryIceVenues++;
    } else if (b.typeId === 'jazzClub') {
      liquorDemandWeekly += 20;
      iceDemandWeekly += 10;
      isConsumer = true;
      if (b.stock.liquor < 14) hungryLiquorVenues++;
      if ((b.legalStock?.ice ?? 0) < 8) hungryIceVenues++;
    } else if (b.typeId === 'butchers') {
      meatDemandWeekly += 25;
      iceDemandWeekly += 10;
      isConsumer = true;
      if ((b.legalStock?.meat ?? 0) < 12) hungryMeatVenues++;
      if ((b.legalStock?.ice ?? 0) < 8) hungryIceVenues++;
    } else if (b.typeId === 'restaurant') {
      meatDemandWeekly += 15;
      iceDemandWeekly += 10;
      liquorDemandWeekly += 8;
      isConsumer = true;
      if ((b.legalStock?.meat ?? 0) < 10) hungryMeatVenues++;
      if ((b.legalStock?.ice ?? 0) < 8) hungryIceVenues++;
    } else if (b.typeId === 'cafe') {
      iceDemandWeekly += 10;
      liquorDemandWeekly += 6;
      isConsumer = true;
      if ((b.legalStock?.ice ?? 0) < 8) hungryIceVenues++;
    } else if (def?.stores?.length && !isStorageSite(b)) {
      isConsumer = true;
    }

    if (isConsumer) downstreamConsumerCount++;
  }

  return {
    liquorSupplyWeekly,
    liquorDemandWeekly,
    meatSupplyWeekly,
    meatDemandWeekly,
    iceSupplyWeekly,
    iceDemandWeekly,
    counterfeitSupplyWeekly,
    hungryLiquorVenues,
    hungryMeatVenues,
    hungryIceVenues,
    downstreamConsumerCount,
    depots,
    hasBreweryFront,
    needsLiquorProducer: liquorDemandWeekly > liquorSupplyWeekly,
    hasSurplusLiquor: liquorSupplyWeekly > liquorDemandWeekly + 25,
    needsMeatProducer: meatDemandWeekly > 0 && meatSupplyWeekly === 0,
    hasSurplusMeat: meatSupplyWeekly > meatDemandWeekly + 35,
    needsIceProducer: iceDemandWeekly >= 20 && iceSupplyWeekly === 0,
    hasSurplusIce: iceSupplyWeekly > iceDemandWeekly + 35,
    needsDepot: depots.length === 0 && (liquorSupplyWeekly > 0 || meatSupplyWeekly > 0 || counterfeitSupplyWeekly > 0),
  };
}

function minBlockDistToOwned(w: WorldState, gangId: ID, blockId: ID): number {
  const blk = w.blocks[blockId];
  if (!blk) return 99;
  let best = 99;
  for (const b of ownedBuildings(w, gangId)) {
    if (b.state === 'destroyed') continue;
    const ob = w.blocks[b.blockId];
    if (!ob) continue;
    const d = Math.abs(ob.gx - blk.gx) + Math.abs(ob.gy - blk.gy);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Score an illegal back-lot business (`setUpBusiness`) behind `front`, factoring
 * cover quality, supply/demand balance, and gang doctrine.
 */
export function scoreIllegalSetupForGang(
  w: WorldState,
  gang: Gang,
  illegalType: BuildingType,
  front: Building,
  chain: GangSupplyChainSummary = analyzeGangSupplyChain(w, gang.id),
): number {
  const doctrine = gangDoctrine(w, gang);
  const cover = coverQuality(illegalType.id, front.typeId);
  // Producers (`brewery`, `moonshineStill`, `counterfeitPress`) have `profit: 0`
  // on paper because their margin is realized through downstream bars & exports.
  const intrinsicProfit =
    illegalType.id === 'brewery'
      ? 3100
      : illegalType.id === 'moonshineStill'
        ? 1550
        : illegalType.id === 'counterfeitPress'
          ? 1850
          : illegalType.id === 'numbersRacket' || illegalType.id === 'loanShark'
            ? Math.round(illegalType.profit * slumRacketMultiplier(w, front, illegalType.id).mult)
            : illegalType.profit;

  let score = cover * 1200 + intrinsicProfit;
  let mult = 1;

  if (illegalType.id === 'brewery' || illegalType.id === 'moonshineStill') {
    if (chain.needsLiquorProducer) mult *= illegalType.id === 'brewery' ? 2.8 : 2.3;
    else if (chain.depots.length > 0 && doctrine === 'bootlegger') mult *= 1.65;
    else if (chain.hasSurplusLiquor) mult *= 0.45;
  } else if (illegalType.id === 'speakeasy') {
    if (chain.hasSurplusLiquor) mult *= 2.55;
    else if (doctrine === 'bootlegger') mult *= 1.45;
  } else if (illegalType.id === 'counterfeitPress') {
    if (chain.counterfeitSupplyWeekly === 0 && chain.downstreamConsumerCount >= 2) mult *= 1.75;
  }

  if (doctrine === 'bootlegger') {
    if (['brewery', 'moonshineStill', 'speakeasy', 'teamsters'].includes(illegalType.id)) mult *= 1.5;
    else if (['casino', 'insiderTrading'].includes(illegalType.id)) mult *= 0.8;
  } else if (doctrine === 'syndicate') {
    if (['casino', 'whorehouse', 'bookmaker', 'insiderTrading', 'gamblingDen'].includes(illegalType.id)) mult *= 1.65;
    else if (['moonshineStill', 'prizeFight'].includes(illegalType.id)) mult *= 0.75;
  } else {
    // 'enforcer'
    if (['loanShark', 'prizeFight', 'speakeasy', 'numbersRacket', 'gamblingDen', 'diceGame'].includes(illegalType.id)) {
      mult *= 1.55;
    }
  }

  return score * mult;
}

/**
 * Score a candidate legal building or empty centre lot (`buyPremises`) using
 * 2.0x–3.0x vertical supply-chain multipliers plus doctrine profile weights.
 */
export function scorePremisesAcquisitionForGang(
  w: WorldState,
  gang: Gang,
  candidate: Building,
  chain: GangSupplyChainSummary = analyzeGangSupplyChain(w, gang.id),
): number {
  const doctrine = gangDoctrine(w, gang);
  const blk = w.blocks[candidate.blockId];
  const lot = w.lots[candidate.lotId];
  const haulDist = minBlockDistToOwned(w, gang.id, candidate.blockId);
  const withinHaul = haulDist <= 10;

  // Empty centre lot (`index === 4`): value comes from the best illegal operation
  // that can be established behind the gang's existing front on this block.
  if (candidate.cls === 'empty' && lot?.index === 4) {
    const fronts = buildingsOfBlock(w, blk).filter(
      (b) =>
        b.ownerGangId === gang.id &&
        b.cls !== 'illegal' &&
        b.cls !== 'empty' &&
        b.hidesId == null &&
        b.state === 'trading',
    );
    if (!fronts.length) return 50;
    let bestIllegal = 350;
    for (const front of fronts) {
      for (const ill of ILLEGAL_TYPES) {
        if (ill.id === 'office') continue;
        const val = scoreIllegalSetupForGang(w, gang, ill, front, chain);
        if (val > bestIllegal) bestIllegal = val;
      }
    }
    return bestIllegal * 0.85;
  }

  const def = BUILDING_BY_ID[candidate.typeId];
  let base = Math.max(240, def?.profit ?? 0) + (isStorageSite(candidate) ? 340 : 0) + (blk?.landValue ?? 40) * 2.5;
  if (candidate.protection?.gangId === gang.id) {
    base = Math.max(180, base - 35);
  }
  // Prefer fronts on blocks whose centre lot is still vacant and lacks an unencumbered front from this gang.
  const blockSites = blk ? buildingsOfBlock(w, blk) : [];
  const hasVacantCentreLot = blockSites.some(
    (b) => b.cls === 'empty' && b.ownerGangId == null && w.lots[b.lotId]?.index === 4,
  );
  const alreadyHasFreeFrontOnBlock = blockSites.some(
    (b) =>
      b.ownerGangId === gang.id &&
      b.cls !== 'illegal' &&
      b.cls !== 'empty' &&
      b.hidesId == null &&
      b.state === 'trading',
  );
  if (hasVacantCentreLot && !alreadyHasFreeFrontOnBlock) {
    base *= 1.22;
    const numFit = slumRacketMultiplier(w, candidate, 'numbersRacket').mult;
    const shyFit = slumRacketMultiplier(w, candidate, 'loanShark').mult;
    if (numFit >= 1.18 && coverQuality('numbersRacket', candidate.typeId) >= 0.95) {
      base += Math.round((numFit - 1) * 520);
    }
    if (shyFit >= 1.18 && coverQuality('loanShark', candidate.typeId) >= 0.95) {
      base += Math.round((shyFit - 1) * 560);
    }
  }
  let chainMult = 1.0;

  // 1. Upstream supply-chain acquisition when downstream consumers are hungry (2.0x–3.0x).
  if (withinHaul) {
    if (candidate.typeId === 'slaughterhouse' && chain.needsMeatProducer) {
      chainMult = Math.max(chainMult, 2.75);
    }
    if (candidate.typeId === 'iceHouse' && (chain.needsIceProducer || chain.needsLiquorProducer)) {
      chainMult = Math.max(chainMult, chain.needsLiquorProducer && chain.needsIceProducer ? 2.9 : 2.55);
    }
    if (
      (candidate.typeId === 'haulageCompany' || candidate.typeId === 'warehouse') &&
      (chain.needsDepot || (chain.needsLiquorProducer && !chain.hasBreweryFront))
    ) {
      chainMult = Math.max(chainMult, 2.45);
    }
    if (candidate.typeId === 'cannery' && chain.needsLiquorProducer && !chain.hasBreweryFront) {
      chainMult = Math.max(chainMult, 2.3);
    }
    if (STILL_FRONTS.has(candidate.typeId) && chain.needsLiquorProducer && !chain.hasBreweryFront) {
      chainMult = Math.max(chainMult, 2.05);
    }

    // 2. Downstream retail acquisition when upstream producers hold surplus output (2.1x–2.6x).
    if ((candidate.typeId === 'butchers' || candidate.typeId === 'restaurant') && chain.hasSurplusMeat) {
      chainMult = Math.max(chainMult, 2.5);
    }
    if (
      (candidate.typeId === 'jazzClub' || SPEAKEASY_FRONTS.has(candidate.typeId)) &&
      chain.hasSurplusLiquor
    ) {
      chainMult = Math.max(chainMult, candidate.typeId === 'jazzClub' ? 2.6 : 2.35);
    }
    if (goodsRetailer(candidate, 'ice') && chain.hasSurplusIce) {
      chainMult = Math.max(chainMult, 2.15);
    }
  }

  // 3. Doctrine operational profile multipliers.
  let docMult = 1.0;
  if (doctrine === 'bootlegger') {
    if (BOOTLEGGER_FAVORED_LEGAL.has(candidate.typeId)) docMult *= 1.75;
    else docMult *= 0.82;
  } else if (doctrine === 'syndicate') {
    if (SYNDICATE_FAVORED_LEGAL.has(candidate.typeId)) docMult *= 1.85;
    if (blk && (blk.district === 'downtown' || blk.district === 'commercial')) docMult *= 1.22;
  } else {
    // 'enforcer'
    if (ENFORCER_FAVORED_LEGAL.has(candidate.typeId)) docMult *= 1.75;
    const nearRackets = allBuildings(w).filter(
      (b) =>
        b.protection?.gangId === gang.id &&
        w.blocks[b.blockId] &&
        blk &&
        Math.abs(w.blocks[b.blockId].gx - blk.gx) + Math.abs(w.blocks[b.blockId].gy - blk.gy) <= 1,
    ).length;
    if (nearRackets > 0) docMult *= 1 + Math.min(0.4, nearRackets * 0.08);
  }

  return base * chainMult * docMult;
}

/**
 * Dynamic daily freight policy (`setFreightPolicy`) & service-truck fleet
 * scaling (`buyFreightTruck`) across owned depots and producers.
 */
export function manageFreight(w: WorldState, gang: Gang, rng?: Rng): void {
  void rng;
  if (gang.eliminated) return;
  const doctrine = gangDoctrine(w, gang);
  const reserve = gangOperatingReserve(w, gang);
  const chain = analyzeGangSupplyChain(w, gang.id);

  const freightSites = ownedBuildings(w, gang.id).filter(
    (b) =>
      b.state === 'trading' &&
      ['haulageCompany', 'iceHouse', 'warehouse', 'slaughterhouse'].includes(b.typeId),
  );

  for (const site of freightSites) {
    const localHeat = w.blocks[site.blockId]?.crimeHeat ?? 0;
    const movesContraband =
      site.stock.liquor + site.stock.stolen + site.stock.counterfeit > 0 ||
      chain.liquorSupplyWeekly > 0 ||
      chain.counterfeitSupplyWeekly > 0;
    const elevatedHeat =
      gang.suspicion >= 35 || localHeat >= 40 || (gang.tacticalMo?.trucksHijacked ?? 0) >= 1;

    const starvingDownstream =
      chain.hungryLiquorVenues > 0 ||
      (site.typeId === 'slaughterhouse' && chain.hungryMeatVenues > 0) ||
      (site.typeId === 'iceHouse' && chain.hungryIceVenues > 0);

    let desiredPolicy: FreightPolicy;
    if (movesContraband && elevatedHeat) {
      desiredPolicy = 'quiet';
    } else if (starvingDownstream) {
      desiredPolicy = 'fast';
    } else {
      desiredPolicy = 'cheap';
    }

    if (site.freightPolicy !== desiredPolicy) {
      setFreightPolicy(w, gang.id, site.id, desiredPolicy);
    }

    // Scale extra depot service trucks when stock backs up and downstream outlets need supply.
    if (['haulageCompany', 'iceHouse', 'warehouse'].includes(site.typeId)) {
      const backedUp =
        site.stock.liquor +
        site.stock.stolen +
        site.stock.counterfeit * 20 +
        (site.legalStock?.meat ?? 0) +
        (site.legalStock?.ice ?? 0);
      const maxTrucks = Math.min(4, Math.max(1, Math.ceil(chain.downstreamConsumerCount / 2)));
      const minCash = Math.max(reserve + 3200, doctrine === 'bootlegger' ? 9500 : 12500);
      if (
        (site.freightTrucks ?? 0) < maxTrucks &&
        backedUp >= 75 &&
        chain.downstreamConsumerCount >= 1 &&
        gang.cash >= minCash
      ) {
        buyFreightTruck(w, gang.id, site.id);
      }
    }
  }
}

/**
 * Score a KNOWN hostile rival building's economic bottleneck leverage (`0..55`)
 * using ONLY fog-of-war-honest intel (`buildingMapIntel`), never reading
 * hidden rival stock or undiscovered back-lot premises.
 */
export function scoreRivalSabotageTarget(
  w: WorldState,
  attackerGang: Gang,
  target: Building,
  rivalOwnerId: ID,
): number {
  const intel = buildingMapIntel(target, attackerGang.id);
  if (!intel.siteKnown || intel.isHQ) return -Infinity;
  if (intel.ownerGangId !== rivalOwnerId && intel.protectionGangId !== rivalOwnerId) return -Infinity;

  const def = BUILDING_BY_ID[target.typeId];
  const baseProfit = def?.profit ?? 0;
  let leverage = Math.min(16, Math.round(baseProfit / 220));

  if (intel.ownerGangId === rivalOwnerId) {
    if (UPSTREAM_HUB_TYPES.has(target.typeId)) {
      // Count how many known downstream businesses of `rivalOwnerId` this hub feeds.
      let knownDownstream = 0;
      for (const other of allBuildings(w)) {
        if (other.id === target.id || other.state === 'destroyed') continue;
        const oi = buildingMapIntel(other, attackerGang.id);
        if (oi.ownerGangId !== rivalOwnerId) continue;
        if (
          other.typeId === 'speakeasy' ||
          other.typeId === 'jazzClub' ||
          other.typeId === 'butchers' ||
          other.typeId === 'restaurant' ||
          !!BUILDING_BY_ID[other.typeId]?.stores?.length
        ) {
          knownDownstream++;
        }
      }
      leverage += (target.typeId === 'brewery' ? 40 : 34) + Math.min(15, knownDownstream * 5);
    } else if (HIGH_MARGIN_VICE_TYPES.has(target.typeId)) {
      leverage +=
        target.typeId === 'casino'
          ? 42
          : target.typeId === 'whorehouse'
            ? 36
            : target.typeId === 'speakeasy'
              ? 32
              : 26;
    }
  } else {
    // Rival-protected independent shop: modest turf harassment value.
    leverage = Math.min(12, leverage);
  }

  return leverage;
}

export function sabotageDoctrineOrderBias(
  doctrine: AiDoctrine,
  orderType: OrderType,
  targetTypeId: string,
): number {
  const isSupplyHub = UPSTREAM_HUB_TYPES.has(targetTypeId);
  const isVice = HIGH_MARGIN_VICE_TYPES.has(targetTypeId);
  if (doctrine === 'enforcer') {
    switch (orderType) {
      case 'driveBy':
        return isVice ? 24 : 18;
      case 'torch':
      case 'bomb':
        return 16;
      case 'smashUp':
        return 12;
      case 'raid':
        return 6;
      default:
        return 0;
    }
  }
  if (doctrine === 'bootlegger') {
    switch (orderType) {
      case 'hijack':
        return 26;
      case 'driveBy':
        return isVice ? 20 : 12;
      case 'raid':
        return isSupplyHub ? 22 : 14;
      case 'torch':
        return isSupplyHub ? 10 : -4;
      case 'smashUp':
      case 'bomb':
        return -8;
      default:
        return 0;
    }
  }
  // 'syndicate': targeted precision against rival cash engines, dislikes noisy bombings.
  switch (orderType) {
    case 'raid':
      return isVice ? 18 : 10;
    case 'driveBy':
      return -8;
    case 'torch':
      return isVice ? 10 : 0;
    case 'smashUp':
      return -10;
    case 'bomb':
      return -18;
    default:
      return 0;
  }
}

/**
 * Pick a roadside ambush point (`hijack`) along the freight corridor between a
 * KNOWN rival depot/producer and KNOWN rival retail cluster (never reading
 * undiscovered rival sites or active delivery truth).
 */
export function pickFreightCorridorAmbush(
  w: WorldState,
  gang: Gang,
  hostileRivals: ReadonlySet<ID>,
): { pos: Vec2; anchorBuilding: Building; leverage: number } | null {
  let best: { pos: Vec2; anchorBuilding: Building; leverage: number } | null = null;

  for (const rivalId of hostileRivals) {
    const knownOwned = allBuildings(w).filter((b) => {
      if (b.state !== 'trading' || b.isHQ) return false;
      const intel = buildingMapIntel(b, gang.id);
      return intel.siteKnown && !intel.isHQ && intel.ownerGangId === rivalId;
    });
    if (!knownOwned.length) continue;

    const origins = knownOwned.filter((b) => UPSTREAM_HUB_TYPES.has(b.typeId));
    if (!origins.length) continue;

    const outlets = knownOwned.filter(
      (b) => !UPSTREAM_HUB_TYPES.has(b.typeId) && (HIGH_MARGIN_VICE_TYPES.has(b.typeId) || !!BUILDING_BY_ID[b.typeId]?.stores?.length),
    );

    for (const origin of origins) {
      const originLeverage = scoreRivalSabotageTarget(w, gang, origin, rivalId);
      const startRoad = roadPosition(w, buildingDoor(w, origin));

      // Pair with the nearest distinct-block known retail outlet to ambush mid-corridor.
      const sortedOutlets = [...outlets]
        .filter((o) => o.blockId !== origin.blockId)
        .sort((a, b) => dist(startRoad, buildingDoor(w, a)) - dist(startRoad, buildingDoor(w, b)));

      if (sortedOutlets.length > 0) {
        const dest = sortedOutlets[0];
        const r = vehicleRoute(w, startRoad, buildingDoor(w, dest), (origin.id & 1) === 0);
        const midPoint =
          r.path.length >= 2 ? r.path[Math.floor(r.path.length / 2)] : startRoad;
        const roadPos = roadPosition(w, midPoint);
        const score = originLeverage + 18;
        if (!best || score > best.leverage) {
          best = { pos: roadPos, anchorBuilding: origin, leverage: score };
        }
      } else {
        const score = originLeverage;
        if (!best || score > best.leverage) {
          best = { pos: startRoad, anchorBuilding: origin, leverage: score };
        }
      }
    }
  }

  return best;
}
