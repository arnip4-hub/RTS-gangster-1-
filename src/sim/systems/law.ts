import { campaignMinute, FULL_DAY_MINUTES, FULL_WEEK_MINUTES } from '../calendar';
import { ORDERS } from '../constants';
import { ensureCourtOfficials } from '../courtOfficials';
import { exposeTaxRecords } from './taxes';
import { addMessage } from '../events';
import type { Rng } from '../rng';
import { specialistJobActive } from '../specialistJobs';
import type { OrderType, WorldState } from '../types';
import { allBuildings } from '../world';
import { peopleList } from '../entityLists';
import { recordSqueal } from '../squealers';
import { leavePoliceCustody, tickPoliceCases } from '../policeCases';
import { caseHasWarrant, refreshPoliceWanted } from '../caseEvidence';
import { clearInmatePrisonState, weeklyOmertaAndInformants } from '../prison';
import { recordTaxDisclosures, tickRtsCourts } from '../rtsCourts';

/**
 * Weekly RTS law maintenance. Investigations, custody, warrants and hearings
 * advance live on the RTS game clock via tickLaw; weekly settlement handles
 * prison sentence countdowns, exposed tax records, squealers and heat decay.
 */
export function weeklyLaw(w: WorldState, rng: Rng): void {
  ensureCourtOfficials(w, rng);
  weeklyOmertaAndInformants(w, rng);
  releasePrisoners(w);
  recordTaxDisclosures(w, exposeTaxRecords(w));
  handleSquealers(w, rng);
  refreshPoliceWanted(w);
  for (const blk of w.blocks) blk.crimeHeat = Math.max(0, blk.crimeHeat * 0.82);

  const now = campaignMinute(w);
  const protectedCrimeIds = new Set<number>();
  for (const court of Object.values(w.cases)) {
    if (court.status === 'awaiting' || court.status === 'onTrial' || court.status === 'appealing') {
      if (court.sourceCrimeId != null) protectedCrimeIds.add(court.sourceCrimeId);
      for (const cid of court.companionCrimeIds ?? []) protectedCrimeIds.add(cid);
    }
  }
  for (const job of Object.values(w.specialistJobs ?? {})) {
    if (specialistJobActive(job) && job.crimeId != null) protectedCrimeIds.add(job.crimeId);
  }
  for (const p of peopleList(w)) {
    if (p.policeTask?.crimeId != null) protectedCrimeIds.add(p.policeTask.crimeId);
    if (p.custody?.crimeId != null) protectedCrimeIds.add(p.custody.crimeId);
    if (p.emergencyResponse?.crimeId != null) protectedCrimeIds.add(p.emergencyResponse.crimeId);
  }
  for (const c of w.crimes) {
    if (protectedCrimeIds.has(c.id) || !c.police || c.police.stage === 'closed') continue;
    const severity = ORDERS[c.kind as OrderType]?.severity ?? 8;
    const staleMinutes = (severity <= 5 || c.leadOnly) ? 14 * FULL_DAY_MINUTES : 28 * FULL_DAY_MINUTES;
    if (
      !caseHasWarrant(w, c) &&
      c.police.stage !== 'charged' &&
      c.police.stage !== 'arrested' &&
      now - c.police.lastLeadAt >= staleMinutes
    ) {
      c.police.stage = 'closed';
    }
  }

  w.crimes = w.crimes.filter(c =>
    w.week - c.week <= 8 ||
    (c.police && c.police.stage !== 'closed') ||
    protectedCrimeIds.has(c.id),
  );
}

/** Live RTS police investigations, custody reviews and court hearings. */
export function tickLaw(w: WorldState, rng: Rng): void {
  if (w.phase !== 'week') return;
  tickPoliceCases(w, rng, 1);
  tickRtsCourts(w, rng);
}

export function handleSquealers(w: WorldState, rng: Rng): void {
  for (const b of allBuildings(w)) {
    if (!b.protection || b.state === 'destroyed') continue;
    const gang = w.gangs[b.protection.gangId];
    if (!gang) continue;
    const owner = b.ownerPersonId != null ? w.people[b.ownerPersonId] : null;
    if (!owner || owner.status !== 'active') continue;

    const opinion = owner.opinion[gang.id] ?? 0;
    // An overcharged, unhappy owner stops paying...
    if (b.protection.grievance > 1.4 || opinion < -45) {
      if (!b.protection.refusing && rng.chance(0.35)) {
        b.protection.refusing = true;
        if (gang.isPlayer) {
          addMessage(w, 'failed', `${owner.name} has refused to pay protection.`, owner.pos, owner.id);
        }
      }
      // ...and eventually goes to the police.
      if (b.protection.refusing && rng.chance(0.12)) {
        gang.evidence = Math.min(100, gang.evidence + 5);
        gang.suspicion = Math.min(100, gang.suspicion + 3);
        recordSqueal(w, gang.id, owner);
        w.weekLog.push(`${owner.name} squealed to the police about ${gang.name}.`);
        if (gang.isPlayer) {
          addMessage(w, 'police', `${owner.name} squealed to the police. Deal with him.`, owner.pos, owner.id);
        }
      }
      // Or drops out of the racket entirely.
      if (b.protection.refusing && b.protection.grievance > 3 && rng.chance(0.2)) {
        b.protection = null;
      }
    } else {
      b.protection.grievance = Math.max(0, b.protection.grievance - 0.15);
    }
  }
}

export function releasePrisoners(w: WorldState): void {
  for (const p of peopleList(w)) {
    if (p.status !== 'jailed') continue;
    if (p.jailWeeks >= 999) continue;
    // RTS hearings may convict just before Sunday settlement. That partial
    // week must not count as a full week served. Legacy saves keep their old
    // remaining sentence when no prison arrival timestamp was recorded.
    if (p.prisonSince != null && campaignMinute(w) - p.prisonSince < FULL_WEEK_MINUTES) continue;
    p.jailWeeks--;
    if (p.jailWeeks <= 0) {
      p.status = 'active';
      leavePoliceCustody(w, p);
      clearInmatePrisonState(p);
      p.wanted = Math.max(0, p.wanted - 40);
      w.weekLog.push(`${p.name} was released from prison.`);
    }
  }
}

/** Weeks served. A boss does not come out. Murder is years, not a fortnight. */
export function sentenceWeeks(crime: string, isBoss: boolean, rng: { int: (a: number, b: number) => number }): number {
  if (isBoss) return 999;
  const c = crime.toLowerCase();
  if (c.includes('murder') || c.includes('homicide') || c === 'kill') return rng.int(104, 208);
  if (c.includes('bomb') || c.includes('kidnap')) return rng.int(52, 104);
  if (c.includes('assault') || c.includes('firearm') || c.includes('robbery')) return rng.int(16, 40);
  return rng.int(12, 26);
}

export function describeCrime(kind: string): string {
  switch (kind) {
    case 'kill':
    case 'streetKill':
      return 'murder';
    case 'assault':
    case 'streetAssault':
      return 'assault';
    case 'bomb':
      return 'bombing';
    case 'torch':
      return 'arson';
    case 'raid':
    case 'hijack':
      return 'armed robbery';
    case 'kidnap':
      return 'kidnapping';
    case 'smashUp':
      return 'criminal damage';
    case 'driveBy':
      return 'drive-by shooting';
    case 'conspiracy':
      return 'conspiracy and racketeering';
    case 'extort':
    case 'intimidate':
    case 'pressureWitness':
      return 'extortion';
    case 'shootout':
      return 'discharging a firearm';
    case 'Shootout and homicide':
      return 'murder during a shootout';
    case 'taxEvasion':
      return 'tax evasion';
    case 'illegalBusiness':
      return 'operating an illegal business';
    default:
      return 'racketeering';
  }
}
