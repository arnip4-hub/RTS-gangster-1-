import { effectiveHostility, fearOf, hostilityOf, ownerSquealLevel } from './attitudes';
import {
  businessHoursFor,
  isBusinessOpen,
  isBusinessOpenSoon,
  minutesUntilBusinessOpens,
  nextOpeningLabel,
} from './businessHours';
import { coverQuality } from './data/buildings';
import { knownShopkeeper } from './mapIntel';
import { hasNearbyOwnedSoupKitchen, slumRacketMultiplier } from './systems/economy';
import { claimedTerritoryBlocks, distanceToTerritory } from './territory';
import type { Building, ID, WorldState } from './types';
import { buildingDoor, CENTRE_LOT } from './world';

export type ProprietorFearTier = 'Unfazed' | 'Uneasy' | 'Intimidated' | 'Terrified';
export type ComplianceOutlook = 'High compliance' | 'Guarded' | 'Stubborn / Hostile';
export type SquealRiskTier = 'Low' | 'Moderate' | 'High';

export interface BuildingHoursIntel {
  isOpenNow: boolean;
  badgeLabel: 'OPEN NOW' | 'CLOSED';
  scheduleLabel: string;
  opensAtLabel: string | null;
  proprietorArrivingSoon: boolean;
}

export interface ProprietorAttitudeIntel {
  ownerId: ID;
  ownerName: string;
  atPremises: boolean;
  fearRaw: number;
  fearPct: number;
  fearTier: ProprietorFearTier;
  hostilityRaw: number;
  effectiveHostility: number;
  complianceOutlook: ComplianceOutlook;
  squealLevel: number;
  squealGaugePct: number;
  refusalSquealPct: number;
  squealRiskTier: SquealRiskTier;
  squealGuidance: string;
}

export interface NeighborhoodRacketFitIntel {
  headline: string;
  secondaryLine: string | null;
  numbersMult: number;
  numbersLabel: string;
  loanSharkMult: number;
  loanSharkLabel: string;
  managerTip: string | null;
  favorable: boolean;
}

export interface BuildingIntelSummary {
  hours: BuildingHoursIntel | null;
  racketFit: NeighborhoodRacketFitIntel | null;
  ownerKnown: boolean;
  hasIndependentProprietor: boolean;
  unknownProprietorNote: string | null;
  proprietor: ProprietorAttitudeIntel | null;
}

function hasOperatingHoursDisplay(building: Building): boolean {
  if (building.state === 'destroyed' || building.state === 'empty' || building.cls === 'empty') return false;
  if (building.cls === 'residential' || building.cls === 'tenement' || building.cls === 'charity') return false;
  if (building.cls === 'municipal' && building.typeId !== 'docks' && building.typeId !== 'railroad') return false;
  return true;
}

function formatScheduleLabel(building: Pick<Building, 'typeId' | 'cls'>): string {
  const hours = businessHoursFor(building);
  if (hours.kind === 'twentyFourHour') return 'Open 24h';
  if (hours.kind === 'nightlife') return '16:00–03:00';
  if (building.typeId === 'breakfastBar') return '06:00–15:00';
  if (hours.kind === 'eatery') return '10:00–23:30';
  if (hours.kind === 'essential') return 'Mon–Sat 08:00–18:30 · Sun 09:00–15:00';
  return 'Mon–Sat 08:00–18:30';
}

function classifyFearTier(fearRaw: number): ProprietorFearTier {
  if (fearRaw >= 150) return 'Terrified';
  if (fearRaw >= 80) return 'Intimidated';
  if (fearRaw >= 35) return 'Uneasy';
  return 'Unfazed';
}

function summarizeRacketFit(
  w: WorldState,
  building: Building,
  viewerGangId: ID,
): NeighborhoodRacketFitIntel | null {
  if (building.state === 'destroyed' || building.cls === 'municipal' || building.cls === 'charity') {
    return null;
  }
  const numbers = slumRacketMultiplier(w, building, 'numbersRacket');
  const shylock = slumRacketMultiplier(w, building, 'loanShark');
  const lot = w.lots[building.lotId];
  const isCentre = lot?.index === CENTRE_LOT;
  const mine = building.ownerGangId === viewerGangId;
  const goodNumbersFront = building.cls === 'commercial' && coverQuality('numbersRacket', building.typeId) >= 0.95;
  const goodShylockFront = building.cls === 'commercial' && coverQuality('loanShark', building.typeId) >= 0.95;

  if (building.typeId === 'numbersRacket') {
    return {
      headline: numbers.label,
      secondaryLine: null,
      numbersMult: numbers.mult,
      numbersLabel: numbers.label,
      loanSharkMult: shylock.mult,
      loanSharkLabel: shylock.label,
      managerTip: 'Policy runner tip: High Organization + Business skills maximize weekly numbers volume.',
      favorable: numbers.mult >= 1.05,
    };
  }

  if (building.typeId === 'loanShark') {
    const soupKitchen =
      building.ownerGangId != null && hasNearbyOwnedSoupKitchen(w, building.ownerGangId, building.blockId, 4);
    return {
      headline: shylock.label,
      secondaryLine: null,
      numbersMult: numbers.mult,
      numbersLabel: numbers.label,
      loanSharkMult: shylock.mult,
      loanSharkLabel: shylock.label,
      managerTip: soupKitchen
        ? 'Shylock tip: High Intimidation + Business boosts weekly vig · Nearby Soup Kitchen offsets local resentment.'
        : 'Shylock tip: Assign a high-Intimidation manager to boost weekly vig; a Soup Kitchen or Charity Donation offsets local resentment.',
      favorable: shylock.mult >= 1.05,
    };
  }

  const strongWorkingTurf = numbers.mult >= 1.15 || shylock.mult >= 1.15;
  if (!strongWorkingTurf && !isCentre && !(mine && (goodNumbersFront || goodShylockFront))) {
    return null;
  }

  const preferNumbers =
    goodNumbersFront && !goodShylockFront
      ? true
      : goodShylockFront && !goodNumbersFront
        ? false
        : numbers.mult >= shylock.mult;
  const primary = preferNumbers ? numbers : shylock;
  const secondary = preferNumbers ? shylock : numbers;
  const secondaryLine = secondary.mult >= 1.15 ? secondary.label : null;
  const managerTip =
    goodShylockFront || (!preferNumbers && shylock.mult >= 1.15)
      ? 'Loan Shark offices scale with manager Intimidation + Business.'
      : goodNumbersFront || (preferNumbers && numbers.mult >= 1.15)
        ? 'Numbers Rackets scale with manager Organization + Business.'
        : null;

  return {
    headline: primary.label,
    secondaryLine,
    numbersMult: numbers.mult,
    numbersLabel: numbers.label,
    loanSharkMult: shylock.mult,
    loanSharkLabel: shylock.label,
    managerTip,
    favorable: primary.mult >= 1.05,
  };
}
function classifyCompliance(effHostility: number, fearRaw: number): ComplianceOutlook {
  if (fearRaw >= 100 || effHostility <= 95) return 'High compliance';
  if (effHostility >= 164 && fearRaw < 65) return 'Stubborn / Hostile';
  return 'Guarded';
}

/**
 * Pure read-only dossier summary for a selected building on the 3D Street or 2D CityPlan,
 * strictly enforcing fog-of-war on unscouted independent proprietors.
 */
export function summarizeBuildingIntel(
  w: WorldState,
  building: Building,
  viewerGangId: ID,
  minute = w.minute,
): BuildingIntelSummary {
  let hours: BuildingHoursIntel | null = null;
  if (hasOperatingHoursDisplay(building)) {
    const scheduleLabel = formatScheduleLabel(building);
    const tradingActive = building.state !== 'ceased' && building.fbiClosedWeek == null;
    const isOpenNow = tradingActive && isBusinessOpen(w, building, minute);
    const wait = tradingActive ? minutesUntilBusinessOpens(w, building, minute) : Infinity;
    const opensAtLabel = !isOpenNow
      ? tradingActive
        ? `Opens ${nextOpeningLabel(w, building, minute)}`
        : 'Closed (not trading)'
      : null;
    const proprietorArrivingSoon =
      !isOpenNow && tradingActive && wait > 0 && isBusinessOpenSoon(w, building, minute);
    hours = {
      isOpenNow,
      badgeLabel: isOpenNow ? 'OPEN NOW' : 'CLOSED',
      scheduleLabel,
      opensAtLabel,
      proprietorArrivingSoon,
    };
  }

  const racketFit = summarizeRacketFit(w, building, viewerGangId);

  const rawOwner = building.ownerPersonId != null ? w.people[building.ownerPersonId] ?? null : null;
  const hasIndependentProprietor =
    building.ownerGangId == null && rawOwner != null && rawOwner.status !== 'dead';

  const disclosedOwner =
    knownShopkeeper(w, building, viewerGangId) ??
    (building.protection?.gangId === viewerGangId &&
    building.ownerGangId == null &&
    rawOwner != null &&
    rawOwner.status !== 'dead'
      ? rawOwner
      : null);

  if (!disclosedOwner || disclosedOwner.status === 'dead') {
    return {
      hours,
      racketFit,
      ownerKnown: false,
      hasIndependentProprietor,
      unknownProprietorNote: hasIndependentProprietor
        ? 'Proprietor attitude unknown — scout or visit premises to gauge fear & squeal risk.'
        : null,
      proprietor: null,
    };
  }

  const fearRaw = Math.round(fearOf(disclosedOwner, viewerGangId));
  const fearPct = Math.max(0, Math.min(100, Math.round((fearRaw / 255) * 100)));
  const hostilityRaw = Math.round(hostilityOf(disclosedOwner, viewerGangId));
  const effHostility = Math.round(effectiveHostility(disclosedOwner, viewerGangId));
  const fearTier = classifyFearTier(fearRaw);
  const complianceOutlook = classifyCompliance(effHostility, fearRaw);

  const influenceBlock = w.blocks[building.blockId]?.layout?.mergedInto ?? building.blockId;
  const hasInfluence = claimedTerritoryBlocks(w, viewerGangId).has(influenceBlock);
  const squealLevel = ownerSquealLevel(disclosedOwner, viewerGangId, hasInfluence);
  const squealGaugePct = Math.max(0, Math.min(100, Math.round((squealLevel / 255) * 100)));
  const door = buildingDoor(w, building);
  const distance = distanceToTerritory(w, viewerGangId, door);

  const baseSquealChance =
    squealLevel > 200
      ? 0.42
      : hasInfluence || distance <= 90
        ? 0.08
        : Math.max(0.08, Math.min(0.28, (squealLevel - 80) / 500));
  const refusalSquealPct = Math.round(baseSquealChance * 100);

  const squealRiskTier: SquealRiskTier =
    squealLevel > 200 || baseSquealChance >= 0.3
      ? 'High'
      : ((hasInfluence || distance <= 90) && squealLevel <= 175) || squealLevel <= 135
        ? 'Low'
        : 'Moderate';

  const squealGuidance =
    squealRiskTier === 'High'
      ? `High (~${refusalSquealPct}% — likely to call police if refused)`
      : squealRiskTier === 'Low'
        ? `Low (~${refusalSquealPct}% if refused${hasInfluence || distance <= 90 ? ' · near your turf' : ''})`
        : `Moderate (~${refusalSquealPct}% if refused)`;

  return {
    hours,
    racketFit,
    ownerKnown: true,
    hasIndependentProprietor,
    unknownProprietorNote: null,
    proprietor: {
      ownerId: disclosedOwner.id,
      ownerName: disclosedOwner.name,
      atPremises: disclosedOwner.buildingId === building.id,
      fearRaw,
      fearPct,
      fearTier,
      hostilityRaw,
      effectiveHostility: effHostility,
      complianceOutlook,
      squealLevel,
      squealGaugePct,
      refusalSquealPct,
      squealRiskTier,
      squealGuidance,
    },
  };
}
