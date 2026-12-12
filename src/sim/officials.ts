import { hostilityOf, NO_ORIGINAL_CHANNEL, opinionSet, shiftAttitude } from './attitudes';
import { originalRetainerQuote } from './originalWages';
import { quitGangPayroll } from './payrollMark';
import type { ApiResult } from './api';
import { activeBlocks, blockPavement } from './cityLayout';
import { createPerson } from './citygen';
import { addMessage, addNews } from './events';
import { payCash } from './finances';
import type { Rng } from './rng';
import type { ID, Person, WorldState } from './types';
import { campaignMinute } from './calendar';
import { refreshPoliceWanted } from './caseEvidence';
import { recordServiceBribe } from './publicService';
import { homeFor } from './systems/ambient';

export function isBribableOfficial(p: Person): boolean {
  return p.status === 'active' && ['mayor', 'policeChief', 'judge', 'da', 'police'].includes(p.role);
}

export function bribePrice(w: WorldState, p: Person, gangId: ID): number {
  const base = p.role === 'mayor' ? 9000 : p.role === 'policeChief' ? 6000 : p.role === 'judge' ? 5000 : p.role === 'da' ? 4000 : 900;
  const leverage = officialLeverage(w, p, gangId);
  const familyPressure = p.familyPressure?.[gangId];
  const discount = leverage ? w.buildings[leverage.venueId]?.typeId === 'whorehouse' ? .4 : .65
    : familyPressure && familyPressure.untilMinute > campaignMinute(w) ? .75 : 1;
  return Math.round(base * (1 + p.skills.intelligence * .12 + Math.max(0, -(p.opinion[gangId] ?? 0)) / 120) * discount);
}

export function officialLeverage(w: WorldState, p: Person, gangId: ID): { venueId: ID; untilMinute: number } | undefined {
  const evidence = p.leverage?.[gangId];
  return evidence && evidence.untilMinute > campaignMinute(w) ? evidence : undefined;
}

/** Called only after the lawyer reaches the official and completes the visit. */
export function completeOfficialBribe(w: WorldState, gangId: ID, p: Person, price: number): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang || !isBribableOfficial(p)) return { ok: false, error: 'That official is no longer available.' };
  if (gang.cash < price) return { ok: false, error: 'There is no longer enough cash for the agreed bribe.' };
  payCash(w, gang, 'purchases', price);
  if (p.leverage) delete p.leverage[gangId];
  if (p.familyPressure) delete p.familyPressure[gangId];
  p.bribedBy = gangId;
  recordServiceBribe(p);
  opinionSet(p, gangId, Math.min(100, (p.opinion[gangId] ?? 0) + 34), NO_ORIGINAL_CHANNEL);
  for (const c of Object.values(w.cases)) {
    if (c.gangId !== gangId || !['awaiting', 'onTrial'].includes(c.status)) continue;
    if (c.judgeId === p.id) {
      c.judgeBribed = true;
      if (gang.isPlayer) addMessage(w, 'police', `Judge ${p.name} took the bribe; the case is compromised but the hearing continues.`);
    }
    if (c.daId === p.id) {
      if (!c.knowsWitnesses) c.knowsWitnesses = true;
      else c.knowsJurors = true;
    }
  }
  for (const crime of w.crimes) {
    const file = crime.police;
    if (!file || file.prosecutorId !== p.id || p.role !== 'da' || file.prosecutorDecision === 'charge') continue;
    file.statusNote = 'The prosecutor is sitting on this case.';
  }
  refreshPoliceWanted(w);
  return { ok: true, message: `${p.name} took the money.` };
}

export function completePoliceEmployment(w: WorldState, gangId: ID, p: Person): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang || p.role !== 'police' || p.status !== 'active') return { ok: false, error: 'That officer is not available.' };
  if (p.employedBy === gangId) return { ok: true, message: `${p.name} is already on your payroll.` };
  if (p.employedBy != null) return { ok: false, error: 'That officer is already on another gang\'s payroll.' };
  // 0x75D3B0 does nothing for an official who still carries the gang's bit.
  if (quitGangPayroll(p, gangId)) return { ok: false, error: `${p.name} quit your payroll and will not go back on it.` };
  const original = !!w.cityLayout?.original;
  // Original city, the lawyer's hire 0x75D3B0: the fee is the official's quote
  // (eff >> 1) + 50 taken before the hire, which then halves his hostility
  // toward the gang (vt+0x6C add-hostility −(h >> 1)). It has no cash check.
  const retainer = original ? originalRetainerQuote(p, gangId) : Math.round(120 + p.skills.intelligence * 40);
  if (!original && gang.cash < retainer * 2) return { ok: false, error: 'You cannot cover the retainer.' };
  p.employedBy = gangId; p.weeklyRetainer = retainer;
  if (original) shiftAttitude(p, gangId, -(hostilityOf(p, gangId) >> 1), 0);
  opinionSet(p, gangId, Math.min(100, (p.opinion[gangId] ?? 0) + 30), NO_ORIGINAL_CHANNEL);
  if (!gang.employedPoliceIds.includes(p.id)) gang.employedPoliceIds.push(p.id);
  return { ok: true, message: `${p.name} is on the payroll at ${retainer.toLocaleString('en-US')} a week.` };
}

/**
 * A police chief killed or sent down is replaced when the week ends: a new
 * one comes in from outside, with no friends in the gangs yet, and the papers
 * say so. (A kidnapped or arrested chief keeps the post.)
 */
export function replacePoliceChief(w: WorldState, rng: Rng): Person | null {
  const old = w.people[w.policeChiefId];
  if (old && old.status !== 'dead' && old.status !== 'jailed') return null;
  const civic = activeBlocks(w).filter(b => b.district === 'civic');
  const block = rng.pick(civic.length ? civic : activeBlocks(w));
  const chief = createPerson(w, rng, 'policeChief', blockPavement(block, w.nextId), { quality: 1.15 });
  homeFor(w, chief, true);
  w.policeChiefId = chief.id;
  const why = !old ? '' : old.status === 'dead' ? `, after the death of ${old.name}` : `, after ${old.name} was sent to prison`;
  addNews(w, {
    section: 'law',
    headline: 'NEW POLICE CHIEF SWORN IN',
    frontPagePriority: 2,
    body: `${chief.name} was sworn in as Chief of Police this week${why}, promising to clean up the city's streets.`,
    gangId: null,
  });
  w.weekLog.push(`${chief.name} became Chief of Police.`);
  return chief;
}

/**
 * Replace a murdered or imprisoned Bureau Director (`w.fbiHeadId`) so federal
 * oversight and Bureau attitudes never point at a dead official record.
 */
export function replaceFbiHead(w: WorldState, rng: Rng): Person | null {
  const old = w.people[w.fbiHeadId];
  if (old && old.status !== 'dead' && old.status !== 'jailed') return null;
  const civic = activeBlocks(w).filter((b) => b.district === 'civic');
  const block = rng.pick(civic.length ? civic : activeBlocks(w));
  const head = createPerson(w, rng, 'fbiHead', blockPavement(block, w.nextId), { quality: 1.35 });
  homeFor(w, head, true);
  w.fbiHeadId = head.id;
  const why = !old ? '' : old.status === 'dead' ? ` following the killing of ${old.name}` : ` after ${old.name}'s removal`;
  addNews(w, {
    section: 'law',
    headline: 'NEW BUREAU DIRECTOR APPOINTED',
    frontPagePriority: 2,
    body: `Washington appointed Special Agent in Charge ${head.name} to head the city's federal Bureau office${why}.`,
    gangId: null,
  });
  w.weekLog.push(`${head.name} took command of the federal Bureau office.`);
  return head;
}
