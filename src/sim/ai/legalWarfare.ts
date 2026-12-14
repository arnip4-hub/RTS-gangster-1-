import {
  bribeOfficial,
  bribePrice,
  CLERK_JURY_BRIBE_COST,
  CLERK_PAYROLL_WEEKLY_COST,
  COURT_APPEAL_COST,
  employPoliceInArea,
  employPoliceOfficer,
  fileCourtAppeal,
  orderCrimeInquiry,
  queueClerkJuryBribe,
  queueEmployCourtClerk,
} from '../api';
import { campaignMinute, FULL_DAY_MINUTES } from '../calendar';
import { caseHasWarrant } from '../caseEvidence';
import { cityBlockAt } from '../cityLayout';
import { CELL, ORDERS } from '../constants';
import { peopleList } from '../entityLists';
import { blockAtPos } from '../events';
import { buildingMapIntel, personMapPosition } from '../mapIntel';
import { isBribableOfficial, officialLeverage } from '../officials';
import { quitGangPayroll } from '../payrollMark';
import {
  isInmateWavering,
  orderLawyerPrisonVisit,
  orderPrisonHit,
  prisonCommissaryWeeklyCost,
  prisonHitCost,
  togglePrisonCommissary,
} from '../prison';
import type { Rng } from '../rng';
import { availableSpecialist } from '../specialists';
import { specialistJobActive, specialistTargetEligible } from '../specialistJobs';
import { reportedSquealers } from '../squealers';
import type { CourtCase, CrimeRecord, Gang, ID, OrderType, Person, WorldState } from '../types';
import { allBuildings, ownedBuildings } from '../world';
import {
  canAffordPayrollExpansion,
  evaluateGangFinances,
  releaseVentureEscrowForEmergency,
} from './cfo';
import {
  gangOperatingReserve,
  memberLegalValue,
  resolveGangDoctrine,
  type LiveJob,
} from './doctrines';

const INQUIRY_COOLDOWN_MINUTES = 480;
const URGENT_INQUIRY_COOLDOWN_MINUTES = 240;
const FELONY_KINDS = new Set([
  'kill',
  'Shootout and homicide',
  'shootout',
  'bomb',
  'kidnap',
  'torch',
  'raid',
  'hijack',
  'assault',
  'streetKill',
]);
const VICE_SITE_TYPES = new Set(['speakeasy', 'jazzClub', 'casino', 'whorehouse', 'gamblingDen', 'brothel']);
const LOGISTICS_SITE_TYPES = new Set(['brewery', 'distillery', 'warehouse', 'haulage', 'iceHouse']);

const openOrderState = (state: string) =>
  state === 'queued' || state === 'travelling' || state === 'waiting' || state === 'executing';

/**
 * Exact fair-play mirror of `policeFileDisclosed` (`src/ui/policeCaseView.ts`):
 * an AI gang ONLY knows a file's lead officer, statements, and internal details
 * after completing a Lawyer courthouse `investigateCrime` job or when the
 * assigned officer is already on its payroll / bribed by it.
 */
export function isCrimeDisclosedToGang(w: WorldState, crime: CrimeRecord, gangId: ID): boolean {
  const officer = crime.investigatorId == null ? undefined : w.people[crime.investigatorId];
  return !!(
    crime.police?.disclosureKnown ||
    crime.investigatorKnown ||
    officer?.employedBy === gangId ||
    officer?.bribedBy === gangId
  );
}

export function lawyerIdleForVisit(w: WorldState, gang: Gang): Person | undefined {
  const lawyer = availableSpecialist(w, gang, 'lawyer');
  if (!lawyer) return undefined;
  const hasActiveJob = Object.values(w.specialistJobs ?? {}).some(
    (j) => j.gangId === gang.id && j.actorId === lawyer.id && specialistJobActive(j),
  );
  return hasActiveJob ? undefined : lawyer;
}

/**
 * Score a reported crime's danger to `gang` using ONLY facts honestly visible
 * to `gang` (never reading undisclosed `perpetratorId`, `investigatorId`, or
 * hidden witness lists).
 */
export function scoreHonestCrimeStakes(w: WorldState, gang: Gang, crime: CrimeRecord): number {
  const now = campaignMinute(w);
  if (
    crime.gangId !== gang.id ||
    !crime.reported ||
    (crime.reportedAt != null && crime.reportedAt > now) ||
    crime.charge
  ) {
    return 0;
  }
  const file = crime.police;
  if (file?.stage === 'closed') return 0;

  const disclosed = isCrimeDisclosedToGang(w, crime, gang.id);
  let score = 0;

  // 1. Detained gang member held on this exact file (public to the gang).
  const detained = peopleList(w).find(
    (p) =>
      p.gangId === gang.id &&
      p.custody?.crimeId === crime.id &&
      (p.status === 'arrested' || p.status === 'onTrial'),
  );
  if (detained) {
    score = Math.max(score, memberLegalValue(w, gang, detained) + 35);
  }

  // 2. Publicly issued arrest warrant naming a gang member.
  if (file?.suspectId != null && w.people[file.suspectId]?.gangId === gang.id) {
    const suspect = w.people[file.suspectId];
    if (caseHasWarrant(w, crime, suspect.id)) {
      score = Math.max(score, memberLegalValue(w, gang, suspect) + 30);
    } else if (disclosed) {
      score = Math.max(
        score,
        memberLegalValue(w, gang, suspect) + (file.identityConfidence >= 55 ? 20 : 8),
      );
    }
  }

  // 3. Open court case linked to this file.
  const openCourt = Object.values(w.cases).find(
    (c) =>
      c.gangId === gang.id &&
      (c.status === 'awaiting' || c.status === 'onTrial') &&
      (c.sourceCrimeId === crime.id || c.companionCrimeIds?.includes(crime.id)),
  );
  if (openCourt && w.people[openCourt.defendantId]) {
    score = Math.max(score, memberLegalValue(w, gang, w.people[openCourt.defendantId]) + 28);
  }

  // 4. Owned building / FBI exposure.
  if (crime.buildingId != null && w.buildings[crime.buildingId]?.ownerGangId === gang.id) {
    score = Math.max(score, 74 + (file?.agency === 'fbi' ? 22 : 0));
  }

  // 5. Incident severity visible from the reported notice itself.
  const defSev = ORDERS[crime.kind as OrderType]?.severity ?? (FELONY_KINDS.has(crime.kind) ? 7 : 2);
  if (file?.agency === 'fbi') score = Math.max(score, 72);
  else if (defSev >= 6 || ['Shootout and homicide', 'shootout', 'streetKill'].includes(crime.kind)) {
    score = Math.max(score, 64);
  } else if (defSev >= 4) {
    score = Math.max(score, 50);
  } else {
    score = Math.max(score, 22);
  }

  if (disclosed && file?.stage === 'cold') score -= 35;
  if (file && now - file.openedAt > 6 * FULL_DAY_MINUTES && !detained && !openCourt) score -= 20;
  return score;
}

/**
 * File 1-day court appeals (`fileCourtAppeal`) for convicted Lieutenants,
 * Bosses, specialists, managers, and high-value veterans when Lawyer + cash
 * reserves permit.
 */
export function manageAiPrisonOmerta(w: WorldState, rng: Rng | undefined, gang: Gang): void {
  const fin = evaluateGangFinances(w, gang);
  const solventFloor = fin.committedCash + fin.operatingReserve;
  const doctrine = resolveGangDoctrine(w, gang);
  const jailed = peopleList(w).filter(
    (p) => p.status === 'jailed' && p.gangId === gang.id && p.role !== 'boss' && p.jailWeeks > 0,
  );
  if (!jailed.length) return;

  for (const inmate of jailed) {
    const val = memberLegalValue(w, gang, inmate);
    const weeklyFee = prisonCommissaryWeeklyCost(inmate);
    const wavering = isInmateWavering(inmate);
    const highValueInsider =
      inmate.role === 'lieutenant' ||
      inmate.role === 'lawyer' ||
      inmate.role === 'accountant' ||
      val >= 58 ||
      (inmate.jailWeeks >= 4 && inmate.loyalty >= 45 && doctrine === 'syndicate');

    // Never bleed payroll reserves if insolvent.
    if (gang.cash < solventFloor) {
      if (inmate.commissaryEnabled && !wavering && val < 80) {
        togglePrisonCommissary(w, gang.id, inmate.id, false);
      }
      continue;
    }

    if (wavering && inmate.lawyerVisitedWeek !== w.week) {
      orderLawyerPrisonVisit(w, gang.id, inmate.id);
    }

    if ((highValueInsider || (wavering && inmate.loyalty > 24)) && !inmate.commissaryEnabled) {
      if (
        canAffordPayrollExpansion(fin, weeklyFee, wavering ? 'lawyerCrisis' : 'hood') ||
        gang.cash - weeklyFee * 2 >= solventFloor
      ) {
        togglePrisonCommissary(w, gang.id, inmate.id, true);
      }
    }

    // Ruthless Prison Hit if a wavering insider is on the verge of flipping and indicting the Boss/LT!
    if (
      rng &&
      isInmateWavering(inmate) &&
      !inmate.commissaryEnabled &&
      inmate.loyalty <= 26 &&
      (inmate.daPressure ?? 0) >= 60 &&
      (gang.personality === 'aggressive' || doctrine === 'enforcer' || gang.lawyerId == null)
    ) {
      const hitFee = prisonHitCost(inmate);
      if (gang.cash - hitFee >= solventFloor) {
        orderPrisonHit(w, rng, gang.id, inmate.id);
      }
    }
  }
}

export function tryFileGangAppeals(w: WorldState, gang: Gang): boolean {
  if (!availableSpecialist(w, gang, 'lawyer')) return false;
  const reserve = gangOperatingReserve(w, gang);

  const candidates = Object.values(w.cases)
    .filter(
      (c) =>
        c.gangId === gang.id &&
        c.status === 'convicted' &&
        (c.appealCount ?? 0) < 1 &&
        w.people[c.defendantId]?.status === 'jailed',
    )
    .map((c) => ({ court: c, val: memberLegalValue(w, gang, w.people[c.defendantId]) }))
    .filter((entry) => entry.val >= 60)
    .sort((a, b) => b.val - a.val || a.court.id - b.court.id);

  for (const { court, val } of candidates) {
    const canSpendDiscretionary = gang.cash - COURT_APPEAL_COST >= reserve;
    if (!canSpendDiscretionary) {
      if (val < 95 || !releaseVentureEscrowForEmergency(w, gang, COURT_APPEAL_COST)) continue;
    }
    if (fileCourtAppeal(w, gang.id, court.id).ok) return true;
  }
  return false;
}

/**
 * Dispatch Lawyer actions for active court cases, detained members, high-stakes
 * undisclosed police/FBI files (`investigateCrime`), disclosed lead officers,
 * and political delay leverage (`mayor` / `policeChief`).
 */
export function manageLegalWarfare(w: WorldState, rng: Rng | undefined, gang: Gang, includePayroll = false): boolean {
  if (gang.eliminated) return false;

  // 0. Omertà & Prison Commissary management (runs even without a hired lawyer!).
  manageAiPrisonOmerta(w, rng, gang);

  // 1. Appeals are instant paperwork ($1,250) and highest priority for jailed key members.
  tryFileGangAppeals(w, gang);

  const lawyer = lawyerIdleForVisit(w, gang);
  if (!lawyer) return false;

  const now = campaignMinute(w);
  const reserve = gangOperatingReserve(w, gang);
  const fin = evaluateGangFinances(w, gang);
  const leadershipReserve = fin.committedCash + fin.operatingReserve;
  const doctrine = resolveGangDoctrine(w, gang);

  // 2. Defend currently detained gang members before charges are filed.
  const detained = peopleList(w)
    .filter(
      (p) =>
        p.gangId === gang.id &&
        p.status === 'arrested' &&
        !!p.custody &&
        !Object.values(w.cases).some(
          (c) => c.defendantId === p.id && (c.status === 'awaiting' || c.status === 'onTrial'),
        ),
    )
    .map((p) => ({ person: p, val: memberLegalValue(w, gang, p) }))
    .sort((a, b) => b.val - a.val || a.person.id - b.person.id);

  for (const { person, val } of detained) {
    if (val < 45 && gang.cash < reserve + 5500) continue;
    const crime = w.crimes.find((c) => c.id === person.custody!.crimeId && c.gangId === gang.id);
    if (!crime || crime.charge) continue;
    if (!isCrimeDisclosedToGang(w, crime, gang.id)) {
      if (orderCrimeInquiry(w, gang.id, crime.id).ok) {
        gang.aiLastInquiryAt = now;
        return true;
      }
      continue;
    }
    const effReserve = val >= 95 ? Math.min(reserve, leadershipReserve) : reserve;
    const prosecutorId = crime.police?.prosecutorId;
    const prosecutor = prosecutorId != null ? w.people[prosecutorId] : undefined;
    if (prosecutor && isBribableOfficial(prosecutor) && prosecutor.bribedBy !== gang.id) {
      const price = bribePrice(w, prosecutor, gang.id);
      if (gang.cash - price >= effReserve) {
        if (val >= 95 && gang.cash - price < reserve) releaseVentureEscrowForEmergency(w, gang, price);
        if (bribeOfficial(w, gang.id, prosecutor.id).ok) return true;
      }
    }
    const inv = crime.investigatorId != null ? w.people[crime.investigatorId] : undefined;
    if (
      inv &&
      inv.role === 'police' &&
      isBribableOfficial(inv) &&
      inv.bribedBy !== gang.id &&
      inv.employedBy !== gang.id
    ) {
      const price = bribePrice(w, inv, gang.id);
      if (gang.cash - price >= effReserve) {
        if (val >= 95 && gang.cash - price < reserve) releaseVentureEscrowForEmergency(w, gang, price);
        if (bribeOfficial(w, gang.id, inv.id).ok) return true;
      }
    }
  }

  // 3. Defend open CourtCases (`awaiting` / `onTrial`): prosecutor disclosure bribes,
  //    venue-leverage discounts, judge bribery, or courthouse file discovery.
  const openCases = Object.values(w.cases)
    .filter((c) => c.gangId === gang.id && (c.status === 'awaiting' || c.status === 'onTrial'))
    .map((c) => {
      const def = w.people[c.defendantId];
      const val = def ? memberLegalValue(w, gang, def) : 20;
      return { court: c, val, stakes: val + c.strength * 0.4 };
    })
    .sort((a, b) => b.stakes - a.stakes || a.court.id - b.court.id);

  for (const { court, val } of openCases) {
    if (val < 45 && gang.cash < reserve + 6500) continue;
    const sourceCrime =
      court.sourceCrimeId != null ? w.crimes.find((c) => c.id === court.sourceCrimeId) : undefined;
    const invDisclosed =
      !!court.investigatorKnown ||
      (!!sourceCrime && isCrimeDisclosedToGang(w, sourceCrime, gang.id));

    // Enforcers (or cash-strapped gangs) can send the Lawyer to the courthouse ($0, 30 min)
    // to legally disclose the source file & witness list without paying a $4,000 DA bribe first.
    if (
      !court.knowsWitnesses &&
      court.witnessIds.length > 0 &&
      sourceCrime &&
      !isCrimeDisclosedToGang(w, sourceCrime, gang.id) &&
      (doctrine === 'enforcer' || gang.cash < reserve + 4200)
    ) {
      if (orderCrimeInquiry(w, gang.id, sourceCrime.id).ok) {
        gang.aiLastInquiryAt = now;
        return true;
      }
    }

    const caseReserve = val >= 95 ? Math.min(reserve, leadershipReserve) : reserve;

    // Sealed jury rolls: leverage the Courthouse Clerk ($175/wk mole or $350 one-off leak)
    // BEFORE paying an expensive $2,500+ DA bribe solely to uncover jurors!
    if (court.jurorIds.length > 0 && !court.knowsJurors) {
      const pendingClerkJob = Object.values(w.specialistJobs ?? {}).some(
        (j) =>
          j.gangId === gang.id &&
          specialistJobActive(j) &&
          (j.type === 'employCourtClerk' || (j.type === 'bribeClerkJury' && j.caseId === court.id)),
      );
      if (!pendingClerkJob) {
        if (
          (doctrine === 'syndicate' || openCases.length >= 2) &&
          !gang.courtClerkPayroll &&
          canAffordPayrollExpansion(fin, CLERK_PAYROLL_WEEKLY_COST, 'specialist') &&
          gang.cash - CLERK_PAYROLL_WEEKLY_COST >= caseReserve &&
          queueEmployCourtClerk(w, gang.id).ok
        ) {
          return true;
        }
        if (
          (val >= 45 || gang.cash >= caseReserve + 1500) &&
          gang.cash - CLERK_JURY_BRIBE_COST >= caseReserve &&
          queueClerkJuryBribe(w, gang.id, court.id).ok
        ) {
          return true;
        }
      }
    }

    const officialCandidates: { official: Person; score: number; price: number }[] = [];
    const da = w.people[court.daId];
    const wantsDaWitnesses = !court.knowsWitnesses && court.witnessIds.length > 0;
    const wantsDaJurors =
      court.knowsWitnesses &&
      !court.knowsJurors &&
      court.jurorIds.length > 0 &&
      (doctrine === 'syndicate' || (doctrine === 'bootlegger' && val >= 85));
    if (da && isBribableOfficial(da) && (wantsDaWitnesses || wantsDaJurors)) {
      const price = bribePrice(w, da, gang.id);
      if (gang.cash - price >= caseReserve) {
        const levBoost = officialLeverage(w, da, gang.id) ? 48 : 0;
        const docBoost = doctrine === 'syndicate' ? 18 : doctrine === 'bootlegger' ? 8 : -6;
        officialCandidates.push({
          official: da,
          price,
          score: (wantsDaWitnesses ? 84 : 68) + levBoost + docBoost - price / 350,
        });
      }
    }

    const judge = w.people[court.judgeId];
    if (!court.judgeBribed && judge && isBribableOfficial(judge) && (court.strength >= 48 || val >= 85)) {
      const price = bribePrice(w, judge, gang.id);
      if (gang.cash - price >= caseReserve) {
        const levBoost = officialLeverage(w, judge, gang.id) ? 48 : 0;
        const docBoost = doctrine === 'syndicate' ? 16 : doctrine === 'bootlegger' ? 6 : 0;
        officialCandidates.push({
          official: judge,
          price,
          score: 76 + levBoost + docBoost - price / 350,
        });
      }
    }

    if (invDisclosed && court.investigatorId != null) {
      const inv = w.people[court.investigatorId];
      if (
        inv &&
        inv.role === 'police' &&
        isBribableOfficial(inv) &&
        inv.bribedBy !== gang.id &&
        inv.employedBy !== gang.id
      ) {
        const price = bribePrice(w, inv, gang.id);
        if (gang.cash - price >= caseReserve) {
          const levBoost = officialLeverage(w, inv, gang.id) ? 35 : 0;
          officialCandidates.push({
            official: inv,
            price,
            score: 80 + levBoost - price / 350,
          });
        }
      }
    }

    officialCandidates.sort((a, b) => b.score - a.score || a.official.id - b.official.id);
    if (officialCandidates.length && officialCandidates[0].score >= 52) {
      if (val >= 95 && gang.cash - officialCandidates[0].price < reserve) {
        releaseVentureEscrowForEmergency(w, gang, officialCandidates[0].price);
      }
      if (bribeOfficial(w, gang.id, officialCandidates[0].official.id).ok) return true;
    }

    // Fallback: if DA bribe was unaffordable and witness list is still unknown, inspect source file.
    if (
      !court.knowsWitnesses &&
      sourceCrime &&
      !isCrimeDisclosedToGang(w, sourceCrime, gang.id) &&
      orderCrimeInquiry(w, gang.id, sourceCrime.id).ok
    ) {
      gang.aiLastInquiryAt = now;
      return true;
    }
  }

  // 4. Proactive triage of active Police / FBI files (undisclosed -> `investigateCrime`;
  //    disclosed -> compromise lead officer or apply political delay leverage).
  const activeFiles = w.crimes
    .filter(
      (c) =>
        c.gangId === gang.id &&
        c.reported &&
        (c.reportedAt == null || c.reportedAt <= now) &&
        !c.charge &&
        c.police?.stage !== 'closed' &&
        c.police?.stage !== 'charged' &&
        (c.police?.stage !== 'cold' || caseHasWarrant(w, c)),
    )
    .map((crime) => ({
      crime,
      disclosed: isCrimeDisclosedToGang(w, crime, gang.id),
      stakes: scoreHonestCrimeStakes(w, gang, crime),
    }))
    .sort((a, b) => b.stakes - a.stakes || b.crime.id - a.crime.id);

  const minInquiryStakes = gang.cash < reserve + 1200 ? 64 : 52;
  const topUndisclosed = activeFiles.find((entry) => !entry.disclosed && entry.stakes >= minInquiryStakes);
  if (topUndisclosed) {
    const requiredCooldown =
      topUndisclosed.stakes >= 95 ? URGENT_INQUIRY_COOLDOWN_MINUTES : INQUIRY_COOLDOWN_MINUTES;
    const inquiryReady =
      gang.aiLastInquiryAt == null || now - gang.aiLastInquiryAt >= requiredCooldown;
    if (inquiryReady && orderCrimeInquiry(w, gang.id, topUndisclosed.crime.id).ok) {
      gang.aiLastInquiryAt = now;
      return true;
    }
  }

  const illicitCount = ownedBuildings(w, gang.id).filter(
    (b) => !b.isHQ && b.cls === 'illegal' && b.state === 'trading' && b.fbiClosedWeek == null,
  ).length;
  const maxBeatCops = Math.min(5, 1 + illicitCount);

  for (const { crime, disclosed, stakes } of activeFiles) {
    if (!disclosed || stakes < 55) continue;
    const officer = crime.investigatorId != null ? w.people[crime.investigatorId] : undefined;
    if (
      officer &&
      officer.role === 'police' &&
      officer.status === 'active' &&
      officer.employedBy !== gang.id &&
      officer.bribedBy !== gang.id
    ) {
      if (
        officer.employedBy == null &&
        !quitGangPayroll(officer, gang.id) &&
        gang.employedPoliceIds.length < maxBeatCops &&
        canAffordPayrollExpansion(fin, officer.weeklyRetainer, 'policeRetainer') &&
        gang.cash >= reserve + 1500 &&
        employPoliceOfficer(w, gang.id, officer.id).ok
      ) {
        return true;
      }
      if (isBribableOfficial(officer)) {
        const price = bribePrice(w, officer, gang.id);
        if (gang.cash - price >= reserve && bribeOfficial(w, gang.id, officer.id).ok) return true;
      }
    }

    // Political delay leverage (Police Chief or Mayor) when serious warrant/felony heat builds.
    const file = crime.police;
    if (file && !file.politicalPressure && (stakes >= 78 || file.warrantAt != null || file.identityConfidence >= 60)) {
      const leaders = [w.people[w.policeChiefId], w.people[w.mayorId]].filter(
        (p): p is Person => !!p && isBribableOfficial(p),
      );
      const alreadyFriendly = leaders.some(
        (p) => p.bribedBy === gang.id || (p.opinion[gang.id] ?? 0) >= 60,
      );
      if (!alreadyFriendly && leaders.length) {
        const ranked = leaders
          .map((p) => ({
            p,
            price: bribePrice(w, p, gang.id),
            hasLev: !!officialLeverage(w, p, gang.id),
          }))
          .sort((a, b) => Number(b.hasLev) - Number(a.hasLev) || a.price - b.price);
        const pick = ranked[0];
        const extraBuffer = pick.hasLev ? 600 : 2500;
        if (
          gang.cash - pick.price >= reserve + extraBuffer &&
          (!rng || rng.chance(pick.hasLev ? 0.85 : 0.45)) &&
          bribeOfficial(w, gang.id, pick.p.id).ok
        ) {
          return true;
        }
      }
    }
  }

  // 5. Precinct police payroll around HQ & doctrine-core revenue blocks on admin passes.
  if (includePayroll) {
    return managePrecinctPayroll(w, rng, gang);
  }
  return false;
}

export function managePrecinctPayroll(w: WorldState, rng: Rng | undefined, gang: Gang): boolean {
  const lawyer = lawyerIdleForVisit(w, gang);
  if (!lawyer) return false;
  const doctrine = resolveGangDoctrine(w, gang);
  const reserve = gangOperatingReserve(w, gang);
  const fin = evaluateGangFinances(w, gang);
  const illicitCount = ownedBuildings(w, gang.id).filter(
    (b) => !b.isHQ && b.cls === 'illegal' && b.state === 'trading' && b.fbiClosedWeek == null,
  ).length;
  const maxDoctrinePayroll = doctrine === 'syndicate' ? 5 : doctrine === 'bootlegger' ? 4 : 3;
  const targetPayroll = Math.min(maxDoctrinePayroll, 1 + illicitCount);
  if (
    gang.employedPoliceIds.length >= targetPayroll ||
    !canAffordPayrollExpansion(fin, 200, 'policeRetainer') ||
    gang.cash < reserve + 3000
  ) {
    return false;
  }
  if (rng && !rng.chance(0.55)) return false;

  const blockScores = new Map<ID, number>();
  for (const b of allBuildings(w)) {
    if (b.state === 'destroyed') continue;
    if (b.ownerGangId === gang.id) {
      let weight = b.isHQ ? 40 : 14;
      if (doctrine === 'syndicate' && VICE_SITE_TYPES.has(b.typeId)) weight += 32;
      else if (doctrine === 'bootlegger' && LOGISTICS_SITE_TYPES.has(b.typeId)) weight += 32;
      blockScores.set(b.blockId, (blockScores.get(b.blockId) ?? 0) + weight);
    } else if (b.protection?.gangId === gang.id) {
      blockScores.set(b.blockId, (blockScores.get(b.blockId) ?? 0) + (doctrine === 'enforcer' ? 12 : 6));
    }
  }
  if (!blockScores.size) return false;

  // Include blocks that actually have at least one eligible un-employed beat cop.
  const eligibleCopBlocks = new Set<ID>();
  for (const id of w.policeIds) {
    const cop = w.people[id];
    if (!cop || !specialistTargetEligible(w, gang.id, 'employPolice', cop)) continue;
    const blk = cityBlockAt(w, Math.floor(cop.pos.x / CELL), Math.floor(cop.pos.y / CELL));
    if (blk) eligibleCopBlocks.add(blk.id);
  }
  if (!eligibleCopBlocks.size) return false;

  // Expand candidate blocks by immediate neighbors if core block has no cop standing in it right now.
  const rankedCore = [...blockScores.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const chosenBlocks: ID[] = [];
  for (const [blkId] of rankedCore) {
    if (chosenBlocks.length >= 4) break;
    if (eligibleCopBlocks.has(blkId) && !chosenBlocks.includes(blkId)) {
      chosenBlocks.push(blkId);
      continue;
    }
    const blk = w.blocks[blkId];
    if (!blk) continue;
    for (const candId of eligibleCopBlocks) {
      if (chosenBlocks.length >= 4) break;
      const cand = w.blocks[candId];
      if (cand && Math.abs(cand.gx - blk.gx) + Math.abs(cand.gy - blk.gy) <= 2 && !chosenBlocks.includes(candId)) {
        chosenBlocks.push(candId);
      }
    }
  }

  if (!chosenBlocks.length) return false;
  return employPoliceInArea(w, gang.id, chosenBlocks).ok;
}

function personAlreadyTargetedByCrew(w: WorldState, gangId: ID, personId: ID): boolean {
  for (const o of Object.values(w.orders)) {
    if (o.gangId !== gangId || o.isStreetOrder || !openOrderState(o.state)) continue;
    if (o.targetPersonId === personId) return true;
  }
  return false;
}

/**
 * Generate doctrine-driven crew jobs for disclosed trial witnesses, disclosed
 * trial jurors, and honestly known squealers (`reportedSquealers`).
 *
 * STRICT FAIR PLAY:
 * - Trial witnesses are ONLY read when `court.knowsWitnesses === true`.
 * - Trial jurors are ONLY read when `court.knowsJurors === true`.
 * - Informants are ONLY read from `reportedSquealers(w, gang.id)`.
 */
export function buildLegalCrewJobs(
  w: WorldState,
  gang: Gang,
  maxCrewSize: number,
  timePhase: 'day' | 'night' | 'transition',
  nightStrikeReady: boolean,
): LiveJob[] {
  if (maxCrewSize < 1) return [];
  const jobs: LiveJob[] = [];
  const doctrine = resolveGangDoctrine(w, gang);
  const reserve = gangOperatingReserve(w, gang);
  const now = campaignMinute(w);
  const targetedPeople = new Set<ID>();
  const pressureManpower = Math.min(2, maxCrewSize);

  const openCases: { court: CourtCase; val: number }[] = Object.values(w.cases)
    .filter((c) => c.gangId === gang.id && (c.status === 'awaiting' || c.status === 'onTrial'))
    .map((court) => ({
      court,
      val: w.people[court.defendantId] ? memberLegalValue(w, gang, w.people[court.defendantId]) : 25,
    }))
    .sort((a, b) => b.val - a.val || a.court.id - b.court.id);

  for (const { court, val } of openCases) {
    if (val < 38 && gang.cash < reserve + 4000 && doctrine !== 'enforcer') continue;
    const stakesBoost = Math.min(35, Math.round((val - 50) * 0.4));

    // 1. Disclosed Witnesses (`court.knowsWitnesses === true` ONLY).
    if (court.knowsWitnesses) {
      for (const wid of court.witnessIds) {
        if (targetedPeople.has(wid)) continue;
        if (court.bribedWitnessIds?.includes(wid) || court.silencedWitnessIds?.includes(wid)) continue;
        const witness = w.people[wid];
        if (!witness || witness.status !== 'active' || ['police', 'fbi'].includes(witness.role)) continue;
        const knownPos = personMapPosition(w, gang.id, witness);
        if (!knownPos || personAlreadyTargetedByCrew(w, gang.id, witness.id)) continue;

        const blkId = blockAtPos(w, knownPos) ?? 0;
        const bribeQuote = Math.round(300 + witness.skills.intelligence * 260);
        const effWitnessReserve =
          val >= 95
            ? Math.min(reserve, evaluateGangFinances(w, gang).committedCash + evaluateGangFinances(w, gang).operatingReserve)
            : reserve;
        const canAffordBribe = gang.cash - bribeQuote >= effWitnessReserve;
        const hostileWitness = (witness.opinion[gang.id] ?? 0) <= -45;

        if (doctrine === 'syndicate') {
          if (canAffordBribe && !hostileWitness) {
            jobs.push({
              input: { teamId: -1, type: 'bribe', personId: witness.id, opts: { manpower: 1, amount: bribeQuote } },
              blockId: blkId,
              base: 204 + stakesBoost,
            });
            targetedPeople.add(wid);
          } else if (val >= 85 && court.strength >= 60) {
            // Stubborn high-damage witness when bribery isn't viable.
            jobs.push({
              input: { teamId: -1, type: 'pressureWitness', personId: witness.id, opts: { manpower: pressureManpower } },
              blockId: blkId,
              base: 192 + stakesBoost,
            });
            if (timePhase === 'night' && nightStrikeReady && maxCrewSize >= 2 && hostileWitness) {
              jobs.push({
                input: { teamId: -1, type: 'kill', personId: witness.id, opts: { manpower: 2 } },
                blockId: blkId,
                base: 168 + stakesBoost,
              });
            }
            targetedPeople.add(wid);
          }
        } else if (doctrine === 'enforcer') {
          jobs.push({
            input: { teamId: -1, type: 'pressureWitness', personId: witness.id, opts: { manpower: pressureManpower } },
            blockId: blkId,
            base: 208 + stakesBoost,
          });
          if (val >= 85 && court.strength >= 65 && timePhase === 'night' && nightStrikeReady && maxCrewSize >= 2) {
            jobs.push({
              input: {
                teamId: -1,
                type: gang.personality === 'aggressive' && hostileWitness ? 'kill' : 'assault',
                personId: witness.id,
                opts: { manpower: 2 },
              },
              blockId: blkId,
              base: 172 + stakesBoost,
            });
          }
          targetedPeople.add(wid);
        } else {
          // 'bootlegger': bribe witnesses for Lieutenants/key managers when affordable; otherwise pressureWitness.
          const preferBribe = val >= 68 && canAffordBribe && bribeQuote <= 1150 && gang.cash >= reserve + bribeQuote * 2;
          if (preferBribe && !hostileWitness) {
            jobs.push({
              input: { teamId: -1, type: 'bribe', personId: witness.id, opts: { manpower: 1, amount: bribeQuote } },
              blockId: blkId,
              base: 200 + stakesBoost,
            });
          } else {
            jobs.push({
              input: { teamId: -1, type: 'pressureWitness', personId: witness.id, opts: { manpower: pressureManpower } },
              blockId: blkId,
              base: 198 + stakesBoost,
            });
          }
          targetedPeople.add(wid);
        }
      }
    }

    // 2. Disclosed Jurors (`court.knowsJurors === true` ONLY).
    if (court.knowsJurors) {
      const bribedCount = court.bribedJurorIds?.length ?? 0;
      const desiredJurors = doctrine === 'syndicate' ? 3 : doctrine === 'bootlegger' ? 2 : 1;
      let queuedForCase = 0;
      for (const jid of court.jurorIds) {
        if (bribedCount + queuedForCase >= desiredJurors) break;
        if (targetedPeople.has(jid) || court.bribedJurorIds?.includes(jid)) continue;
        const juror = w.people[jid];
        if (!juror || juror.status !== 'active') continue;
        const knownPos = personMapPosition(w, gang.id, juror);
        if (!knownPos || personAlreadyTargetedByCrew(w, gang.id, juror.id)) continue;

        const bribeQuote = Math.round(300 + juror.skills.intelligence * 260);
        if (gang.cash - bribeQuote < reserve + (doctrine === 'enforcer' ? 3500 : 800)) continue;
        const blkId = blockAtPos(w, knownPos) ?? 0;
        jobs.push({
          input: { teamId: -1, type: 'bribe', personId: juror.id, opts: { manpower: 1, amount: bribeQuote } },
          blockId: blkId,
          base: (doctrine === 'syndicate' ? 156 : 142) + stakesBoost,
        });
        targetedPeople.add(jid);
        queuedForCase++;
      }
    }
  }

  // 3. Retaliation / containment against known squealers (`reportedSquealers` ONLY).
  const squealers = reportedSquealers(w, gang.id).filter(
    (s) =>
      !['police', 'fbi'].includes(s.role) &&
      now - (s.squealedOn?.[gang.id] ?? 0) <= 7 * FULL_DAY_MINUTES &&
      !targetedPeople.has(s.id) &&
      !personAlreadyTargetedByCrew(w, gang.id, s.id),
  );
  for (const squealer of squealers.slice(0, 2)) {
    const knownPos = personMapPosition(w, gang.id, squealer);
    if (!knownPos) continue;
    const blkId = blockAtPos(w, knownPos) ?? 0;
    const shop =
      squealer.buildingId != null && w.buildings[squealer.buildingId]?.ownerPersonId === squealer.id
        ? w.buildings[squealer.buildingId]
        : undefined;
    const shopKnown = shop && buildingMapIntel(shop, gang.id).siteKnown;

    if (doctrine === 'syndicate') {
      const bribeQuote = Math.round(300 + squealer.skills.intelligence * 260);
      if ((squealer.opinion[gang.id] ?? 0) > -45 && gang.cash - bribeQuote >= reserve + 1500) {
        jobs.push({
          input: { teamId: -1, type: 'bribe', personId: squealer.id, opts: { manpower: 1, amount: bribeQuote } },
          blockId: blkId,
          base: 112,
        });
      } else if (timePhase === 'night' && nightStrikeReady && maxCrewSize >= 2 && (squealer.opinion[gang.id] ?? 0) <= -50) {
        jobs.push({
          input: { teamId: -1, type: 'kill', personId: squealer.id, opts: { manpower: 2 } },
          blockId: blkId,
          base: 118,
        });
      }
    } else if (doctrine === 'enforcer') {
      if (
        shopKnown &&
        shop &&
        ((shop.protection?.gangId === gang.id && shop.protection.refusing) || shop.extortRefusedBy?.includes(gang.id))
      ) {
        jobs.push({
          input: { teamId: -1, type: 'intimidate', buildingIds: [shop.id], opts: { manpower: pressureManpower } },
          siteId: shop.id,
          blockId: shop.blockId,
          base: 124,
        });
      } else if (maxCrewSize >= 2 && nightStrikeReady) {
        jobs.push({
          input: {
            teamId: -1,
            type: timePhase === 'night' && gang.personality === 'aggressive' ? 'kill' : 'assault',
            personId: squealer.id,
            opts: { manpower: 2 },
          },
          blockId: blkId,
          base: 122,
        });
      }
    } else if (
      shopKnown &&
      shop &&
      ((shop.protection?.gangId === gang.id && shop.protection.refusing) || shop.extortRefusedBy?.includes(gang.id))
    ) {
      jobs.push({
        input: { teamId: -1, type: 'intimidate', buildingIds: [shop.id], opts: { manpower: pressureManpower } },
        siteId: shop.id,
        blockId: shop.blockId,
        base: 114,
      });
    } else if (maxCrewSize >= 2 && nightStrikeReady) {
      jobs.push({
        input: { teamId: -1, type: 'assault', personId: squealer.id, opts: { manpower: 2 } },
        blockId: blkId,
        base: 110,
      });
    }
  }

  return jobs;
}
