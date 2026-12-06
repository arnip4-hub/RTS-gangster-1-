import {
  activeSitDownsForGang,
  ambushSitDown,
  breakTruceIfActive,
  canHoldSitDown,
  issueTurfUltimatumOffer,
  proposePaidTruceOffer,
  proposeSitDown,
  quoteTruceTerms,
  respondToDiplomacyOffer,
  SIT_DOWN_TRUCE_MINUTES,
  type TruceQuote,
} from '../ai/diplomacyWarfare';
import { payCaptiveRansomByPerson } from '../ai/hostageWarfare';
import {
  checkPostRansomBetrayal,
  recordRansomBetrayal,
  unlockSnitchGangIntel,
} from '../ai/memory';
import { INCIDENT_HOSTILITY, provoke } from '../aiStance';
import { freeCaptive, invalidateRansomOffersForCaptive } from '../captivity';
import { BUILDING_BY_ID } from '../data/buildings';
import { peopleList } from '../entityLists';
import { killPerson, nearestOffice } from '../execution';
import { payCash } from '../finances';
import { clearDestination } from '../movement';
import {
  clearInmatePrisonState,
  isInmateWavering,
  orderLawyerPrisonVisit,
  orderPrisonHit,
  prisonCommissaryWeeklyCost,
  prisonHitCost,
  togglePrisonCommissary,
} from '../prison';
import type { Rng } from '../rng';
import type { DiplomacyLevel, Gang, ID, Person, WorldState } from '../types';
import { allBuildings, buildingDoor } from '../world';
import { fail, ok, type ApiResult } from './types';

function revealRivalIntel(w: WorldState, rng: Rng, gang: Gang, prisoner: Person): string | null {
  const rivalId = prisoner.gangId;
  if (rivalId == null) return null;
  const rival = w.gangs[rivalId];
  if (!rival) return null;

  const unknownPeople = peopleList(w).filter(
    (p) => p.gangId === rivalId && p.status !== 'dead' && !gang.knownPeople.includes(p.id),
  );
  if (unknownPeople.length && rng.chance(0.6)) {
    const n = Math.min(unknownPeople.length, rng.int(1, 3));
    const staffIds = new Set<ID>([rival.accountantId, rival.lawyerId].filter((id): id is ID => id != null));
    const revealed = [
      ...unknownPeople.filter((p) => staffIds.has(p.id)),
      ...unknownPeople.filter((p) => !staffIds.has(p.id)),
    ].slice(0, n);
    for (const p of revealed) gang.knownPeople.push(p.id);
    return `He named ${revealed.map((p) => `${p.name} (${p.role})`).join(', ')}.`;
  }

  const hiddenSites = allBuildings(w).filter(
    (b) => b.ownerGangId === rivalId && (b.knowledge[gang.id] ?? 0) < 3 && b.state !== 'destroyed',
  );
  if (hiddenSites.length) {
    const site = rng.pick(hiddenSites);
    site.knowledge[gang.id] = 3;
    return `He gave up the location of a ${BUILDING_BY_ID[site.typeId]?.name ?? 'site'}.`;
  }
  return null;
}

export function interrogatePrisoner(w: WorldState, rng: Rng, gangId: ID, personId: ID): ApiResult {
  const gang = w.gangs[gangId];
  const p = w.people[personId];
  if (!gang || !p || p.capturedBy !== gangId) return fail('You hold no such prisoner.');
  if (p.gangId == null) return fail('This civilian has no rival gang secrets to disclose.');
  if (p.interrogationValue <= 0) return fail('He has nothing left to tell you.');

  const talked = rng.chance(0.35 + (p.interrogationValue / 100) * 0.3);
  p.interrogationValue = Math.max(0, p.interrogationValue - 30);
  if (!talked) return ok(`${p.name} said nothing.`);

  const learned = revealRivalIntel(w, rng, gang, p);
  return ok(learned || `${p.name} gave you nothing useful.`);
}

export function assaultPrisoner(w: WorldState, rng: Rng, gangId: ID, personId: ID): ApiResult {
  const gang = w.gangs[gangId];
  const p = w.people[personId];
  if (!gang || !p || p.capturedBy !== gangId) return fail('You hold no such prisoner.');
  const rivalId = p.gangId;
  if (rivalId != null && rivalId !== gangId) {
    checkPostRansomBetrayal(w, gangId, rivalId);
  }
  gang.evidence = Math.min(100, gang.evidence + (p.familyOfId != null ? 8 : 3));
  if (p.captivity) p.captivity.searchProgress += 15;
  p.hp -= rng.int(20, 45);
  if (p.hp <= 0) {
    killPerson(w, p, 'died under interrogation', gang.id, gang.bossId);
    gang.prisonerIds = gang.prisonerIds.filter((id) => id !== personId);
    return ok(`${p.name} died under questioning.`);
  }
  const learned = revealRivalIntel(w, rng, gang, p);
  p.interrogationValue = Math.max(0, p.interrogationValue - 20);
  return ok(learned || `${p.name} is still not talking.`);
}

export function killPrisoner(w: WorldState, gangId: ID, personId: ID): ApiResult {
  const gang = w.gangs[gangId];
  const p = w.people[personId];
  if (!gang || !p || p.capturedBy !== gangId) return fail('You hold no such prisoner.');
  if (p.captivity?.stage === 'transport') return fail('The captive has not reached the safe house.');
  gang.evidence = Math.min(100, gang.evidence + (p.familyOfId != null ? 30 : 12));
  const rivalId = p.gangId;
  if (rivalId != null && rivalId !== gangId) {
    const hadAcceptedRansom = (w.diplomacyOffers ?? []).some(
      (o) =>
        o.kind === 'ransomDemand' &&
        o.captivePersonId === p.id &&
        o.fromGangId === gangId &&
        o.status === 'accepted',
    );
    if (hadAcceptedRansom || !checkPostRansomBetrayal(w, gangId, rivalId)) {
      if (hadAcceptedRansom) recordRansomBetrayal(w, gangId, rivalId);
    }
  }
  killPerson(w, p, `killed in custody by ${gang.name}`, gang.id, gang.bossId);
  gang.prisonerIds = gang.prisonerIds.filter((id) => id !== personId);
  provoke(w, rivalId, gangId, INCIDENT_HOSTILITY.kill);
  return ok(`${p.name} was executed. The risk of discovery has risen.`);
}

export function releasePrisoner(w: WorldState, gangId: ID, personId: ID): ApiResult {
  const gang = w.gangs[gangId];
  const p = w.people[personId];
  if (!gang || !p || p.capturedBy !== gangId) return fail('You hold no such prisoner.');
  if (p.captivity?.stage === 'transport') return fail('The captive has not reached the safe house.');
  if (p.captivity) { freeCaptive(w, p); return ok(`${p.name} has been thrown out onto the street.`); }
  invalidateRansomOffersForCaptive(w, p.id);
  p.status = 'active';
  p.capturedBy = null;
  p.interrogationValue = 0;
  const office = nearestOffice(w, gangId, p.pos);
  if (office) p.pos = buildingDoor(w, office);
  p.buildingId = null;
  p.inVehicle = false;
  p.orderId = null;
  p.streetOrder = null;
  clearDestination(p);
  gang.prisonerIds = gang.prisonerIds.filter((id) => id !== personId);
  return ok(`${p.name} has been thrown out onto the street.`);
}

export function setDiplomacy(
  w: WorldState,
  gangId: ID,
  otherId: ID,
  level: DiplomacyLevel,
): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang || !w.gangs[otherId]) return fail('No such gang.');
  if (level === 'aggression' || level === 'war') {
    breakTruceIfActive(w, gangId, otherId);
  }
  gang.offered[otherId] = level;
  return ok();
}

export {
  activeSitDownsForGang,
  ambushSitDown,
  canHoldSitDown,
  clearInmatePrisonState,
  isInmateWavering,
  orderLawyerPrisonVisit,
  orderPrisonHit,
  prisonCommissaryWeeklyCost,
  prisonHitCost,
  proposeSitDown,
  quoteTruceTerms,
  SIT_DOWN_TRUCE_MINUTES,
  togglePrisonCommissary,
  type TruceQuote,
};

export function respondDiplomacyOffer(
  w: WorldState,
  gangId: ID,
  offerId: ID,
  accept: boolean,
  rng?: Rng,
): ApiResult {
  return respondToDiplomacyOffer(w, gangId, offerId, accept, rng);
}

export function payCaptiveRansom(w: WorldState, gangId: ID, captivePersonId: ID): ApiResult {
  return payCaptiveRansomByPerson(w, gangId, captivePersonId);
}

export function proposePaidTruce(w: WorldState, fromGangId: ID, toGangId: ID): ApiResult {
  return proposePaidTruceOffer(w, fromGangId, toGangId);
}

export function issueTurfUltimatum(
  w: WorldState,
  fromGangId: ID,
  toGangId: ID,
  contestedBlockId?: ID,
): ApiResult {
  return issueTurfUltimatumOffer(w, fromGangId, toGangId, contestedBlockId);
}

const SNITCH_MOST_NAMES = 6;

function snitchFee(groups: number, unknown: number): number {
  return 400 * groups + Math.min(unknown, SNITCH_MOST_NAMES) * 30;
}

function normalizeSnitchTargetGroups(w: WorldState, gangId: ID, targetGangIds: ID[]): ID[] {
  return [...new Set(targetGangIds)].filter(
    (id) => id === 0 || (id !== gangId && !!w.gangs[id] && !w.gangs[id].eliminated),
  );
}

export function buySnitchInfo(
  w: WorldState,
  rng: Rng,
  gangId: ID,
  snitchId: ID,
  targetGangIds: ID[],
): ApiResult {
  const gang = w.gangs[gangId];
  const snitch = w.people[snitchId];
  if (!gang || !snitch) return fail('No such snitch.');
  if (gang.snitchUsedWeek === w.week) return fail('You have already bought from a snitch this week.');

  const activeGroups = normalizeSnitchTargetGroups(w, gangId, targetGangIds);
  if (!activeGroups.length) return fail('Choose at least one active gang, or Unaffiliated.');

  const candidates: Person[] = [];
  for (const p of peopleList(w)) {
    if (p.status === 'dead') continue;
    if (gang.knownPeople.includes(p.id)) continue;
    if (p.gangId === gangId) continue;
    const wantsUnaffiliated = activeGroups.includes(0);
    if (p.gangId == null && wantsUnaffiliated && (p.role === 'hood' || p.role === 'lieutenant')) {
      candidates.push(p);
    } else if (p.gangId != null && activeGroups.includes(p.gangId)) {
      candidates.push(p);
    }
  }
  const unrevealedIntelGroups = activeGroups.filter(
    (id) => id > 0 && !gang.rivalMemory?.[id]?.snitchIntelUnlocked,
  );
  if (!candidates.length && !unrevealedIntelGroups.length) {
    return fail('He has nothing you do not already know.');
  }

  const price = snitchFee(activeGroups.length, candidates.length);
  if (gang.cash < price) return fail(`He wants ${price.toLocaleString('en-US')} for that.`);
  payCash(w, gang, 'purchases', price);
  gang.snitchUsedWeek = w.week;

  for (const rivalId of activeGroups) {
    if (rivalId > 0) unlockSnitchGangIntel(w, gangId, rivalId);
  }

  if (!candidates.length) {
    return ok(`${snitch.name} sold you their street operations and boss dossier for ${price.toLocaleString('en-US')}.`);
  }

  rng.shuffle(candidates);
  const n = Math.min(candidates.length, rng.int(2, SNITCH_MOST_NAMES));
  const staffIds = new Set<ID>();
  for (const rivalId of activeGroups) {
    const rival = w.gangs[rivalId];
    if (rival?.accountantId != null) staffIds.add(rival.accountantId);
    if (rival?.lawyerId != null) staffIds.add(rival.lawyerId);
  }
  const selected = [
    ...candidates.filter((p) => staffIds.has(p.id)),
    ...candidates.filter((p) => !staffIds.has(p.id)),
  ].slice(0, n);
  for (const p of selected) gang.knownPeople.push(p.id);
  const names = selected.map((p) => `${p.name} (${p.role})`).join(', ');
  return ok(`${snitch.name} named ${names} for ${price.toLocaleString('en-US')}.`);
}

export function snitchPrice(w: WorldState, gangId: ID, targetGangIds: ID[]): number {
  const gang = w.gangs[gangId];
  if (!gang) return 0;
  const activeGroups = normalizeSnitchTargetGroups(w, gangId, targetGangIds);
  if (!activeGroups.length) return 0;
  let count = 0;
  for (const p of peopleList(w)) {
    if (p.status === 'dead' || gang.knownPeople.includes(p.id) || p.gangId === gangId) continue;
    if (p.gangId == null && activeGroups.includes(0) && (p.role === 'hood' || p.role === 'lieutenant')) count++;
    else if (p.gangId != null && activeGroups.includes(p.gangId)) count++;
  }
  return snitchFee(activeGroups.length, count);
}
