import { NO_ORIGINAL_CHANNEL, opinionSet } from '../attitudes';
import { campaignMinute, FULL_DAY_MINUTES } from '../calendar';
import { cityBlockAt } from '../cityLayout';
import { CELL, GO_STRAIGHT_ASSETS, VEHICLES } from '../constants';
import { payCash } from '../finances';
import { quitGangPayroll } from '../payrollMark';
import {
  CLERK_JURY_BRIBE_COST,
  CLERK_PAYROLL_WEEKLY_COST,
  dismissCourtClerk,
  queueAuditTour,
  queueClerkJuryBribe,
  queueCrimeInquiry,
  queueEmployCourtClerk,
  queueSpecialistJob,
  type AuditTourTargets,
} from '../specialistJobs';

export { CLERK_JURY_BRIBE_COST, CLERK_PAYROLL_WEEKLY_COST, dismissCourtClerk, queueClerkJuryBribe, queueEmployCourtClerk };
import { availableSpecialist, reclaimStaffVehicle } from '../specialists';
import { campaignWeeklyCost, enterElection, officeEntryCheck, withdrawFromElection } from '../systems/politics';
import { removeFleetVehicle } from '../transport';
import type { CourtCase, Gang, ID, Vec2, VehicleId, WorldState } from '../types';
import { gangAssets, ownedBuildings } from '../world';
import { fail, ok, type ApiResult } from './types';

export function toggleEvadeTax(w: WorldState, gangId: ID): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang) return fail('No such gang.');
  if (!gang.evadingTax && !availableSpecialist(w, gang, 'accountant')) return fail('You need an available accountant.');
  gang.evadingTax = !gang.evadingTax;
  return ok(gang.evadingTax ? 'The accountant will hold back what he can.' : 'Taxes will be paid in full.');
}

export function orderAuditTour(w: WorldState, gangId: ID, targets: AuditTourTargets): ApiResult {
  return queueAuditTour(w, gangId, targets);
}

export function orderAudit(w: WorldState, gangId: ID, targetPersonId: ID): ApiResult {
  return queueSpecialistJob(w, gangId, 'audit', targetPersonId);
}

export function orderCrimeInquiry(w: WorldState, gangId: ID, crimeId: ID): ApiResult {
  return queueCrimeInquiry(w, gangId, crimeId);
}

export function orderClerkJuryBribe(w: WorldState, gangId: ID, caseId: ID): ApiResult {
  return queueClerkJuryBribe(w, gangId, caseId);
}

export function orderEmployCourtClerk(w: WorldState, gangId: ID): ApiResult {
  return queueEmployCourtClerk(w, gangId);
}

export function bribeOfficial(w: WorldState, gangId: ID, personId: ID): ApiResult {
  return queueSpecialistJob(w, gangId, 'bribeOfficials', personId);
}

export const COURT_APPEAL_COST = 1250;

export function fileCourtAppeal(w: WorldState, gangId: ID, caseId: ID): ApiResult {
  const gang = w.gangs[gangId], court: CourtCase | undefined = w.cases[caseId];
  if (!gang || !court || court.gangId !== gangId) return fail('That court file is not yours.');
  if (court.status !== 'convicted') return fail('Only a conviction can be appealed.');
  if ((court.appealCount ?? 0) >= 1) return fail('This conviction has already had its one appeal.');
  if (!availableSpecialist(w, gang, 'lawyer')) return fail('You need an available lawyer to file an appeal.');
  if (gang.cash < COURT_APPEAL_COST) return fail(`An appeal costs $${COURT_APPEAL_COST.toLocaleString('en-US')}.`);
  const defendant = w.people[court.defendantId];
  if (defendant?.status !== 'jailed') return fail('The convicted person is no longer in custody.');
  payCash(w, gang, 'purchases', COURT_APPEAL_COST);
  const now = campaignMinute(w);
  court.status = 'appealing';
  court.appealCount = 1;
  court.appealFiledAt = now;
  court.appealDueAt = now + FULL_DAY_MINUTES;
  court.appealDecision = 'pending';
  court.reviewAt = court.appealDueAt;
  return ok(`The lawyer filed an appeal for ${defendant.name}. The court will review it in one game day.`);
}

export function employPoliceOfficer(w: WorldState, gangId: ID, personId: ID): ApiResult {
  const gang = w.gangs[gangId];
  const p = w.people[personId];
  if (!gang || !p || p.role !== 'police') return fail('That is not an officer.');
  if (p.employedBy === gangId) return ok(`${p.name} is already on your payroll.`);
  if (quitGangPayroll(p, gangId)) return fail(`${p.name} quit your payroll and will not go back on it.`);
  return queueSpecialistJob(w, gangId, 'employPolice', personId);
}

export function assignStaffVehicle(w: WorldState, gangId: ID, who: 'accountant' | 'lawyer', vehicle: VehicleId | null): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang) return fail('No such gang.');
  const holder = who === 'accountant' ? gang.accountantId : gang.lawyerId;
  const person = holder == null ? undefined : w.people[holder];
  if (!person || person.gangId !== gangId || person.role !== who) return fail(`You have no ${who}.`);
  const had = gang.staffVehicles?.[who] ?? null;
  if (vehicle && (!Object.hasOwn(VEHICLES, vehicle) ||
    (vehicle !== had && (gang.vehicles[vehicle] ?? 0) <= 0))) return fail('None of those in the cache.');
  if (vehicle && !availableSpecialist(w, gang, who)) return fail(`Your ${who} is not available.`);
  if (vehicle === had) return ok();
  if (person.vehicleKey && w.vehicleFleet?.[person.vehicleKey]?.occupantIds.length) return fail(`Bring your ${who} back before changing the car.`);
  if (vehicle && !removeFleetVehicle(w, gang, vehicle)) return fail('That vehicle is still out with goods.');
  reclaimStaffVehicle(w, gang, who);
  gang.staffVehicles ??= { accountant: null, lawyer: null };
  if (vehicle != null) {
    gang.vehicles[vehicle]--;
    gang.staffVehicles[who] = vehicle;
  }
  person.inVehicle = false;
  return ok(vehicle ? `The ${who} has the keys to a ${VEHICLES[vehicle].name.toLowerCase()}.` : `The ${who} is back on foot.`);
}

export function policeTourCapacity(gang: Gang): number {
  return gang.staffVehicles?.lawyer ? 8 : 4;
}

export function employPoliceInArea(w: WorldState, gangId: ID, blockIds: ID[]): ApiResult {
  return queueSpecialistJob(w, gangId, 'employPolice', null, blockIds);
}

export function blockIdAt(w: WorldState, pos: Vec2): ID {
  const gx = Math.max(0, Math.min(w.gridW - 1, Math.floor(pos.x / CELL)));
  const gy = Math.max(0, Math.min(w.gridH - 1, Math.floor(pos.y / CELL)));
  return cityBlockAt(w, gx, gy)!.id;
}

export function dismissPoliceOfficer(w: WorldState, gangId: ID, personId: ID): ApiResult {
  const gang = w.gangs[gangId];
  const p = w.people[personId];
  if (!gang || !p || p.role !== 'police' || p.employedBy !== gangId) return fail('That officer is not on your payroll.');
  p.employedBy = null; delete p.retainerShort;
  p.weeklyRetainer = 0;
  opinionSet(p, gangId, (p.opinion[gangId] ?? 0) - 25, NO_ORIGINAL_CHANNEL);
  gang.employedPoliceIds = gang.employedPoliceIds.filter((id) => id !== personId);
  return ok(`${p.name} is off the payroll — and furious about it.`);
}

export function canGoStraight(w: WorldState, gangId: ID): { can: boolean; reason: string } {
  const gang = w.gangs[gangId];
  if (!gang) return { can: false, reason: 'No such gang.' };
  if (!availableSpecialist(w, gang, 'lawyer')) return { can: false, reason: 'You need an available lawyer.' };
  const assets = gangAssets(w, gang);
  if (assets < GO_STRAIGHT_ASSETS)
    return { can: false, reason: `You need ${GO_STRAIGHT_ASSETS.toLocaleString('en-US')} in assets, excluding cash (you have ${assets.toLocaleString('en-US')}).` };
  const cases = Object.values(w.cases).filter(
    (c) => c.gangId === gangId && (c.status === 'awaiting' || c.status === 'onTrial'),
  );
  if (cases.length) return { can: false, reason: 'You have people awaiting trial.' };
  const illegal = ownedBuildings(w, gangId).filter((b) => b.cls === 'illegal' && b.typeId !== 'office');
  if (illegal.length) return { can: false, reason: `You still run ${illegal.length} illegal business(es).` };
  return { can: true, reason: 'Ready to go straight.' };
}

export function setGoStraight(w: WorldState, gangId: ID, on: boolean): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang) return fail('No such gang.');
  if (w.options.mode !== 'normal' && on) return fail('Going straight is only possible in a full game.');
  if (on) {
    const check = canGoStraight(w, gangId);
    if (!check.can) return fail(check.reason);
  }
  gang.goingStraight = on;
  return ok(on ? 'Your lawyer has begun the paperwork.' : 'You are back in the life.');
}

export function setRunForOffice(w: WorldState, gangId: ID, on: boolean): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang) return fail('No such gang.');
  if (!on) {
    withdrawFromElection(w, gangId);
    return ok('You have withdrawn from the race.');
  }
  const check = officeEntryCheck(w, gangId);
  if (!check.can) return fail(check.reason);
  if (!enterElection(w, gangId)) return fail('The ballot is full.');
  return ok(`Your campaign has begun. Current weekly cost: $${campaignWeeklyCost(w, gangId).toLocaleString('en-US')}.`);
}
