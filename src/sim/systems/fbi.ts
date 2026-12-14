import { addMessage } from '../events';
import { clearDestination } from '../movement';
import { reconcilePoliceFleetCrews } from '../policeFleet';
import { onRoad, pavementBeside } from '../vehicleNavigation';
import { availableSpecialist } from '../specialists';
import { currentFinances } from '../finances';
import { peopleList } from '../entityLists';
import { accountantSkillByte } from './taxes';
import { skillByte } from '../fireRoll';
import { dispatchRtsFbi, tickRtsFbi, weeklyRtsFbi } from '../fbiRts';
import { exposeCourtClerkOnCrackdown } from '../rtsCourts';
import type { Rng } from '../rng';
import type { Building, Gang, Person, WorldState } from '../types';
import { allBuildings } from '../world';

/** 0x4F5860: above this total the FBI opens a case against the boss. */
export const FBI_CASE_THRESHOLD = 200;
/** Crime.xtx row 0x25 (`evade tax`): its suspicion byte, city+0x1BA4. */
export const EVADE_TAX_SUSPICION = 10;
/** 0x4F6750: more people than this on the gangs' payrolls brings a crackdown. */
export const CRACKDOWN_PAYROLL = 100;
/** Crime.xtx: the suspicion byte of every racket row (0x2C–0x39). */
export const RACKET_SUSPICION = 20;
export const UNINVESTIGATED_RACKETS: ReadonlySet<string> = new Set(['cardGames', 'diceGame', 'grifters', 'office']);
export const RACKET_INVESTIGATION_BAR = 180;
export const RAID_MANAGER_BAR = 63;
/** Crime.xtx suspicion byte (+0xC) of the rows the remake's crime kinds file. */
export const CRIME_ROW_SUSPICION: Readonly<Record<string, number>> = {
  bribe: 20, extort: 20, intimidate: 20, pressureWitness: 40, kidnap: 60, raid: 40, hijack: 80, ambush: 100, assault: 40, streetAssault: 40,
  bomb: 80, kill: 100, streetKill: 100, smashUp: 60, torch: 80,
};
export const HEAVY_CRIME_SUSPICION = 59;
export const MEMBER_WARRANT_BAR = 200;

function operation(w: WorldState, b: Building): boolean {
  return b.ownerGangId != null && !!w.gangs[b.ownerGangId] && !w.gangs[b.ownerGangId].eliminated &&
    b.typeId !== 'office' && !b.isHQ && b.cls !== 'empty' && b.cls !== 'municipal' &&
    b.state !== 'destroyed' && b.state !== 'empty' && b.fbiClosedWeek == null;
}

/** Legacy save migration helper: populate discovery week before RTS lead import. */
export function normalizeFbiInvestigations(w: WorldState): void {
  for (const b of allBuildings(w)) {
    if (!operation(w, b) || !b.discovered) continue;
    b.fbiDiscoveredWeek ??= w.week;
  }
}

export function dispatchFbi(w: WorldState, _rng?: Rng): void {
  dispatchRtsFbi(w);
}

export function tickFbi(w: WorldState, rng: Rng, minutes: number): void {
  tickRtsFbi(w, rng, minutes);
}

export function weeklyFbi(w: WorldState, rng: Rng): void {
  if (w.cityLayout?.original) {
    fbiZeal(w, rng);
    for (const gang of Object.values(w.gangs)) {
      if (!gang.eliminated) recordAccountantWeek(w, gang);
    }
    payrollCrackdown(w, rng, CRACKDOWN_PAYROLL);
  } else {
    const scaledThreshold = Math.max(
      12,
      Math.round(CRACKDOWN_PAYROLL * (w.blocks.length / 1280)),
    );
    payrollCrackdown(w, rng, scaledThreshold);
  }
  for (const gang of Object.values(w.gangs).sort((a, b) => a.id - b.id)) {
    if (!gang.eliminated && gang.courtClerkPayroll && gang.suspicion >= 85) {
      if (rng.chance(0.25)) {
        exposeCourtClerkOnCrackdown(w, rng, gang.id);
      }
    }
  }
  weeklyRtsFbi(w);
}

export function racketEventSuspicion(w: WorldState, b: Building): number {
  if (b.frontId == null || !w.buildings[b.frontId]) return RACKET_SUSPICION * 4;
  return RACKET_SUSPICION * (b.cover >= 0.95 ? 1 : b.cover >= 0.6 ? 2 : 4);
}

export function fbiInvestigatesRacket(w: WorldState, b: Building): boolean {
  return racketRule(w, b, w.fbiZeal ?? 128);
}

export function fbiSolvesRacket(w: WorldState, b: Building, agentZeal: number): boolean {
  return racketRule(w, b, agentZeal);
}

function racketRule(w: WorldState, b: Building, zeal: number): boolean {
  if (UNINVESTIGATED_RACKETS.has(b.typeId)) return false;
  const manager = b.managerId == null ? undefined : w.people[b.managerId];
  const gang = manager?.gangId == null ? undefined : w.gangs[manager.gangId];
  if (!manager || manager.role !== 'hood' || manager.status === 'dead' || !gang) return false;
  const bar = RACKET_INVESTIGATION_BAR + skillByte(manager.skills.business) + skillByte(manager.skills.organization);
  return zeal + racketEventSuspicion(w, b) + (gang.fbiWeekRise ?? 0) > bar;
}

export function fbiAgentZeal(rng: Rng, agent: Person): number {
  return agent.fbiAgentZeal ??= 128 + rng.int(0, 127);
}

/** FBI+4, rolled once a game in 0x4F3CE0: 128 + rand % 80 (128..207). */
export function fbiZeal(w: WorldState, rng: Rng): number {
  return w.fbiZeal ??= 128 + rng.int(0, 79);
}

function gangAccountant(w: WorldState, gang: Gang): Person | undefined {
  const p = gang.accountantId == null ? undefined : w.people[gang.accountantId];
  return p && p.role === 'accountant' && p.gangId === gang.id && p.status !== 'dead' ? p : undefined;
}

/** The accountant's sixteen-week evasion history ring (+0xB0). */
export function recordAccountantWeek(w: WorldState, gang: Gang): void {
  const p = gangAccountant(w, gang);
  if (!p) return;
  const kept = Math.max(0, Math.trunc(gang.taxEvaded[gang.taxEvaded.length - 1] ?? 0));
  p.taxEvasionWeeks = [...(p.taxEvasionWeeks ?? []), kept].slice(-16);
}

/** 0x4BF160: the weeks of the last sixteen in which he kept tax back. */
export function evasionWeeks(p: Person): number {
  return (p.taxEvasionWeeks ?? []).filter(n => n > 0).length;
}

/** 0x4F6750: payroll crackdown when total city payroll exceeds threshold (default CRACKDOWN_PAYROLL). */
export function payrollCrackdown(w: WorldState, rng: Rng, threshold = CRACKDOWN_PAYROLL): void {
  if (!w.fbiCrackdownDue) {
    const clerkMoles = Object.values(w.gangs).filter(g => !g.eliminated && g.courtClerkPayroll).length;
    const n = peopleList(w).filter(p => (p.employedBy != null || !!p.quitPayrollOf?.length) && p.status !== 'dead').length + clerkMoles;
    if (n > threshold) w.fbiCrackdownDue = true;
    return;
  }
  delete w.fbiCrackdownDue;
  const zeal = w.fbiZeal ?? 128;
  for (const gang of Object.values(w.gangs).sort((a, b) => a.id - b.id)) {
    if (!gang.eliminated) exposeCourtClerkOnCrackdown(w, rng, gang.id);
    const lawyer = gang.lawyerId == null ? undefined : w.people[gang.lawyerId];
    if (!lawyer || lawyer.status === 'dead') continue;
    const payroll = gang.employedPoliceIds.filter(id => w.people[id]?.employedBy === gang.id);
    let k = Math.trunc(zeal * payroll.length / 512);
    const names: string[] = [];
    while (k-- > 0 && payroll.length) {
      const [id] = payroll.splice(rng.int(0, payroll.length - 1), 1);
      const o = w.people[id];
      names.push(o.name);
      dismissOfficer(w, gang, o);
    }
    if (!names.length) continue;
    w.weekLog.push(`FBI crackdown: officers dismissed. ${gang.name} lost ${names.join(', ')} from its payroll.`);
    if (gang.isPlayer) addMessage(w, 'police', `FBI crackdown: officers dismissed. You lost ${names.length} officer${names.length === 1 ? '' : 's'} from your payroll.`);
  }
}

function dismissOfficer(w: WorldState, gang: Gang, o: Person): void {
  o.employedBy = null; o.weeklyRetainer = 0; delete o.retainerShort;
  gang.employedPoliceIds = gang.employedPoliceIds.filter(id => id !== o.id);
  w.policeIds = w.policeIds.filter(id => id !== o.id);
  delete o.policeTask;
  delete o.emergencyResponse;
  if (o.inVehicle) {
    o.inVehicle = false;
    if (onRoad(w, o.pos)) o.pos = pavementBeside(w, o.pos);
  }
  if (!o.streetOrder && o.orderId == null) clearDestination(o);
  if (o.role === 'police') o.role = 'citizen';
  reconcilePoliceFleetCrews(w);
}

function opponentsFactor(w: WorldState, gang: Gang): number {
  const o = w.options.opponents;
  if (gang.isPlayer) return o === 'passive' ? 16 : o === 'aggressive' ? 8 : 10;
  return o === 'aggressive' ? 14 : 10;
}

export function originalSuspicionRise(w: WorldState, gang: Gang): number {
  const income = currentFinances(w, gang).income;
  const premises = Math.trunc(income.legal + income.illegal), office = Math.trunc(income.protection + income.other);
  if (office < 0) return 0;
  const base = Math.max(100, Math.trunc(premises * opponentsFactor(w, gang) / 10));
  const accountant = availableSpecialist(w, gang, 'accountant');
  let int = accountant ? accountantSkillByte(accountant.skills.intelligence) : 0;
  if (gang.isPlayer) int = Math.trunc(int * 2 / 3);
  const rise = Math.trunc((Math.trunc(office / base) - (0.12 * (int || 1) + 9.88)) * 2);
  return Math.max(0, Math.min(255, rise));
}
