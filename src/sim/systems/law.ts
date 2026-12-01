import { campaignMinute, FULL_WEEK_MINUTES } from '../calendar';
import { ensureCourtOfficials } from '../courtOfficials';
import { exposeTaxRecords } from './taxes';
import { addMessage } from '../events';
import type { Rng } from '../rng';
import type { WorldState } from '../types';
import { allBuildings } from '../world';
import { peopleList } from '../entityLists';
import { recordSqueal } from '../squealers';
import { leavePoliceCustody, tickPoliceCases } from '../policeCases';
import { refreshPoliceWanted } from '../caseEvidence';
import { recordTaxDisclosures, tickRtsCourts } from '../rtsCourts';

/**
 * Weekly RTS law maintenance. Investigations, custody, warrants and hearings
 * advance live on the RTS game clock via tickLaw; weekly settlement handles
 * prison sentence countdowns, exposed tax records, squealers and heat decay.
 */
export function weeklyLaw(w: WorldState, rng: Rng): void {
  ensureCourtOfficials(w, rng);
  releasePrisoners(w);
  recordTaxDisclosures(w, exposeTaxRecords(w));
  handleSquealers(w, rng);
  refreshPoliceWanted(w);
  for (const blk of w.blocks) blk.crimeHeat = Math.max(0, blk.crimeHeat * 0.82);
  w.crimes = w.crimes.filter(c => w.week - c.week <= 8 ||
    (c.police && c.police.stage !== 'closed') ||
    Object.values(w.cases).some(court => court.sourceCrimeId === c.id && ['awaiting', 'onTrial'].includes(court.status)));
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
      delete p.prisonId;
      delete p.prisonSince;
      delete p.prisonOperation;
      delete p.prisonProtectedUntil;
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
