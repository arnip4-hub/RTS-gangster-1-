import type { ApiResult } from './api';
import { blockPavement, cityBlockAt } from './cityLayout';
import { newId } from './citygen';
import { CELL } from './constants';
import { addMessage } from './events';
import { clearDestination, setDestination, stepPerson } from './movement';
import { onRoad, pavementBeside } from './vehicleNavigation';
import { bribePrice, completeOfficialBribe, completePoliceEmployment, isBribableOfficial } from './officials';
import { availableSpecialist } from './specialists';
import { trafficContext } from './traffic';
import { dismount, sendHome, startStaffJourney, vehicleOf } from './transport';
import type { Gang, ID, Person, SpecialistJob, Vec2, WorldState } from './types';
import { allBuildings, buildingDoor, dist } from './world';
import { quitGangPayroll } from './payrollMark';
import { currentFinances, payCash, skimRate } from './finances';
import { originalSkimFraction } from './originalWages';
import { CLERK_JURY_BRIBE_COST, CLERK_PAYROLL_WEEKLY_COST } from './rtsCourts';

export { CLERK_JURY_BRIBE_COST, CLERK_PAYROLL_WEEKLY_COST };

export const SPECIALIST_JOB_NAMES: Record<SpecialistJob['type'], string> = {
  audit: 'Audit',
  bribeOfficials: 'Bribe Officials',
  employPolice: 'Employ Police',
  investigateCrime: 'Investigate case',
  bribeClerkJury: 'Bribe Court Clerk',
  employCourtClerk: 'Employ Court Clerk',
};
export const specialistJobActive = (j: SpecialistJob) => ['queued', 'travelling', 'working'].includes(j.state);
const isCourthouseDeskJob = (type: SpecialistJob['type']) =>
  type === 'investigateCrime' || type === 'bribeClerkJury' || type === 'employCourtClerk';
const roleFor = (j: Pick<SpecialistJob, 'type'>) => j.type === 'audit' ? 'accountant' : 'lawyer';
export const auditWorkMinutes = (actor: Person) => actor.skills.business >= 4 ? 20 : 30;
const workMinutes = (j: SpecialistJob, actor: Person) => j.type === 'audit' ? auditWorkMinutes(actor) : 5;
export const CRIME_INQUIRY_REQUIRED_MINUTES = 30;
export const CLERK_WORK_MINUTES = 20;
const CRIME_INQUIRY_PROGRESS_PER_GAME_MINUTE = 1;

/** Only pending inspections reserve the accountant. */
export function reservedAudit(w: WorldState, gangId: ID): SpecialistJob | undefined {
  return Object.values(w.specialistJobs ?? {}).find(j => j.gangId === gangId && j.week === w.week &&
    j.type === 'audit' && specialistJobActive(j));
}

export function specialistTargetEligible(w: WorldState, gangId: ID, type: SpecialistJob['type'], p: Person): boolean {
  if (isCourthouseDeskJob(type)) return false;
  if (p.status !== 'active' && !(type === 'audit' && p.status === 'onTrial')) return false;
  if (type === 'bribeOfficials') return isBribableOfficial(p);
  if (type === 'employPolice') return p.role === 'police' && p.employedBy == null && !quitGangPayroll(p, gangId);
  if (p.gangId !== gangId || !['hood', 'lieutenant'].includes(p.role)) return false;
  return (w.gangs[gangId]?.teamIds.some(id => w.teams[id]?.lieutenantId === p.id) ?? false) ||
    allBuildings(w).some(b => b.ownerGangId === gangId && b.managerId === p.id);
}

function availableLawyerForJob(w: WorldState, gang: Gang, ignoreJobId?: ID): Person | undefined {
  const lawyer = availableSpecialist(w, gang, 'lawyer');
  if (!lawyer) return undefined;
  const alreadyWorking = Object.values(w.specialistJobs ?? {}).some(
    (j) =>
      j.id !== ignoreJobId &&
      j.gangId === gang.id &&
      j.actorId === lawyer.id &&
      specialistJobActive(j) &&
      !j.paused &&
      (ignoreJobId == null
        ? isCourthouseDeskJob(j.type) || j.state === 'travelling' || j.state === 'working'
        : j.state === 'travelling' || j.state === 'working' || (j.state === 'queued' && j.id < ignoreJobId)),
  );
  return alreadyWorking ? undefined : lawyer;
}

export interface AuditTourTargets { buildingIds?: ID[]; personIds?: ID[] }
export function auditJobKey(j: SpecialistJob): string {
  return j.auditBuildingId == null ? `person:${j.targetPersonId}` : `building:${j.auditBuildingId}`;
}
export function queueAuditTour(w: WorldState, gangId: ID, targets: AuditTourTargets): ApiResult {
  const gang = w.gangs[gangId], actor = gang && availableSpecialist(w, gang, 'accountant');
  if (!actor) return { ok: false, error: 'You need an available accountant.' };
  const pending = Object.values(w.specialistJobs ?? {}).filter(j => j.gangId === gangId && j.type === 'audit' && specialistJobActive(j));
  const keys = new Set(pending.map(auditJobKey));
  const candidates: { person: Person; buildingId?: ID }[] = [];
  let skipped = 0;
  const add = (p: Person, buildingId?: ID) => {
    const key = buildingId == null ? `person:${p.id}` : `building:${buildingId}`;
    if (!keys.has(key)) { keys.add(key); candidates.push({ person: p, buildingId }); }
  };
  for (const id of new Set(targets.buildingIds ?? [])) {
    const b = w.buildings[id], p = b?.managerId == null ? undefined : w.people[b.managerId];
    if (!b || b.ownerGangId !== gangId || !p || !specialistTargetEligible(w, gangId, 'audit', p)) { skipped++; continue; }
    add(p, b.id);
  }
  for (const id of new Set(targets.personIds ?? [])) {
    const p = w.people[id];
    if (!p || !specialistTargetEligible(w, gangId, 'audit', p)) { skipped++; continue; }
    if (gang.teamIds.some(id => w.teams[id]?.lieutenantId === p.id)) add(p);
    else for (const b of allBuildings(w)) if (b.ownerGangId === gangId && b.managerId === p.id) add(p, b.id);
  }
  if (!candidates.length) return pending.length && !skipped ? { ok: true, message: 'Those audit stops are already queued.' } : { ok: false, error: 'No eligible targets; choose managed premises or current lieutenants.' };
  const tourId = pending[0]?.auditTourId ?? pending[0]?.id ?? w.nextId;
  for (const j of pending) j.auditTourId ??= tourId;
  for (const { person, buildingId } of candidates) {
    const job: SpecialistJob = { id: newId(w), gangId, actorId: actor.id, week: w.week, type: 'audit', auditTourId: tourId, targetPersonId: person.id,
      ...(buildingId == null ? {} : { auditBuildingId: buildingId }), blockIds: [], state: 'queued', quotedPrice: 0, workLeft: 0, visitedPersonIds: [], completed: 0, patrolIndex: 0, targetPos: null, result: '' };
    (w.specialistJobs ??= {})[job.id] = job;
  }
  delete w.auditTargets[gangId];
  return { ok: true, message: `${actor.name}: ${candidates.length} audit stop(s) queued.${skipped ? ` ${skipped} unavailable or unmanaged targets skipped.` : ''}` };
}
export function cancelAuditTour(w: WorldState, gangId: ID): ApiResult {
  const jobs = Object.values(w.specialistJobs ?? {}).filter(j => j.gangId === gangId && j.type === 'audit' && specialistJobActive(j));
  if (!jobs.length) return { ok: false, error: 'No pending audit tour.' };
  for (const j of jobs.filter(j => j.state === 'queued')) cancelSpecialistJob(w, gangId, j.id);
  for (const j of jobs.filter(j => specialistJobActive(j))) cancelSpecialistJob(w, gangId, j.id);
  return { ok: true, message: 'Audit tour cancelled.' };
}
export function queueSpecialistJob(w: WorldState, gangId: ID, type: SpecialistJob['type'], targetPersonId: ID | null, blockIds: ID[] = []): ApiResult {
  if (type === 'audit') return queueAuditTour(w, gangId, { personIds: targetPersonId == null ? [] : [targetPersonId] });
  if (type === 'investigateCrime') return { ok: false, error: 'Choose a reported crime from the lawyer’s investigations.' };
  if (type === 'bribeClerkJury') return { ok: false, error: 'Choose an active court case to bribe the courthouse clerk.' };
  if (type === 'employCourtClerk') return queueEmployCourtClerk(w, gangId);
  const gang = w.gangs[gangId];
  if (!gang) return { ok: false, error: 'No such gang.' };
  const actor = availableSpecialist(w, gang, roleFor({ type }));
  if (!actor) return { ok: false, error: `You need an available ${roleFor({ type })}.` };
  const blocks = [...new Set(blockIds.map(id => w.blocks[id]?.layout?.mergedInto ?? id))];
  if (blocks.some(id => !w.blocks[id])) return { ok: false, error: 'Choose valid blocks for the tour.' };
  const target = targetPersonId == null ? null : w.people[targetPersonId];
  if (targetPersonId != null && (!target || !specialistTargetEligible(w, gangId, type, target)))
    return { ok: false, error: 'That person is not an available target for this order.' };
  if (!target && (type !== 'employPolice' || !blocks.length)) return { ok: false, error: 'Choose a target or tour area.' };
  const price = type === 'bribeOfficials' ? bribePrice(w, target!, gangId) : 0;
  if (price > gang.cash) return { ok: false, error: `That will cost ${price.toLocaleString('en-US')}.` };
  const pending = Object.values(w.specialistJobs ?? {}).filter(j => j.gangId === gangId && j.week === w.week && specialistJobActive(j));
  if (pending.filter(j => j.actorId === actor.id).length >= 16) return { ok: false, error: 'That specialist already has a full job list.' };
  if (type === 'employPolice' && pending.some(j => j.type === type && j.targetPersonId === targetPersonId && j.blockIds.join() === blocks.join()))
    return { ok: true, message: 'That police visit is already scheduled.' };
  const job: SpecialistJob = { id: newId(w), gangId, actorId: actor.id, week: w.week, type,
    targetPersonId, blockIds: blocks, state: 'queued', quotedPrice: price, workLeft: 0, visitedPersonIds: [],
    completed: 0, patrolIndex: 0, targetPos: null, result: '' };
  (w.specialistJobs ??= {})[job.id] = job;
  return { ok: true, message: `${SPECIALIST_JOB_NAMES[type]} scheduled for ${actor.name}${price ? '; payment is due at the visit' : ''}.` };
}

/** A lawyer makes one short visit to the police station to open a report. */
export function queueCrimeInquiry(w: WorldState, gangId: ID, crimeId: ID): ApiResult {
  const gang = w.gangs[gangId], crime = w.crimes.find(c => c.id === crimeId);
  if (!gang || !crime || crime.gangId !== gangId || !crime.reported || crime.charge)
    return { ok: false, error: 'Choose a reported crime against your gang.' };
  const actor = availableSpecialist(w, gang, 'lawyer');
  if (!actor) return { ok: false, error: 'You need an available lawyer.' };
  if (crime.investigatorKnown && crime.police?.disclosureKnown)
    return { ok: true, message: 'Your lawyer already obtained this case file.' };
  if (Object.values(w.specialistJobs ?? {}).some(j => j.gangId === gangId && j.crimeId === crimeId && specialistJobActive(j)))
    return { ok: true, message: 'Your lawyer is already reviewing that file.' };
  const pending = Object.values(w.specialistJobs ?? {}).filter(j => j.gangId === gangId && specialistJobActive(j) && j.actorId === actor.id);
  if (pending.length >= 16) return { ok: false, error: 'That specialist already has a full job list.' };
  const busyNow = !availableLawyerForJob(w, gang);
  const job: SpecialistJob = { id: newId(w), gangId, actorId: actor.id, week: w.week,
    type: 'investigateCrime', crimeId, targetPersonId: null, blockIds: [], state: 'queued',
    quotedPrice: 0, workLeft: 0, progressMinutes: 0, visitedPersonIds: [], completed: 0, patrolIndex: 0,
    targetPos: null, result: '' };
  (w.specialistJobs ??= {})[job.id] = job;
  return { ok: true, message: busyNow ? `${actor.name} queued the police file inspection until his current visit finishes.` : `${actor.name} will inspect the police file at the station.` };
}

/** One-off $350 bribe to the Courthouse Clerk to slip the sealed 6-juror roll for one active CourtCase. */
export function queueClerkJuryBribe(w: WorldState, gangId: ID, caseId: ID): ApiResult {
  const gang = w.gangs[gangId], court = w.cases[caseId];
  if (!gang || !court || court.gangId !== gangId || !['awaiting', 'onTrial'].includes(court.status))
    return { ok: false, error: 'Choose an active court case against your gang.' };
  if (!court.jurorIds.length) return { ok: false, error: 'No jury panel is seated on this case.' };
  if (court.knowsJurors) return { ok: true, message: 'You already have the jury roll for this trial.' };
  const actor = availableSpecialist(w, gang, 'lawyer');
  if (!actor) return { ok: false, error: 'You need an available lawyer.' };
  if (gang.cash < CLERK_JURY_BRIBE_COST)
    return { ok: false, error: `Bribing the courthouse clerk costs $${CLERK_JURY_BRIBE_COST.toLocaleString('en-US')}.` };
  const courthouse = allBuildings(w).find(b => b.typeId === 'courthouse' && b.state !== 'destroyed')
    ?? allBuildings(w).find(b => b.typeId === 'courthouse');
  if (!courthouse) return { ok: false, error: 'The courthouse is unavailable.' };
  if (Object.values(w.specialistJobs ?? {}).some(j => j.gangId === gangId && specialistJobActive(j) &&
      ((j.type === 'bribeClerkJury' && j.caseId === caseId) || j.type === 'employCourtClerk'))) {
    return { ok: true, message: 'Your lawyer is already heading to the courthouse clerk.' };
  }
  const pending = Object.values(w.specialistJobs ?? {}).filter(j => j.gangId === gangId && specialistJobActive(j) && j.actorId === actor.id);
  if (pending.length >= 16) return { ok: false, error: 'That specialist already has a full job list.' };
  const busyNow = !availableLawyerForJob(w, gang);
  const job: SpecialistJob = {
    id: newId(w), gangId, actorId: actor.id, week: w.week,
    type: 'bribeClerkJury', caseId, targetPersonId: null, blockIds: [], state: 'queued',
    quotedPrice: CLERK_JURY_BRIBE_COST, workLeft: 0, progressMinutes: 0, visitedPersonIds: [],
    completed: 0, patrolIndex: 0, targetPos: null, result: '',
  };
  (w.specialistJobs ??= {})[job.id] = job;
  const accused = w.people[court.defendantId];
  return {
    ok: true,
    message: busyNow
      ? `${actor.name} queued the courthouse clerk bribe for ${accused?.name ?? 'the'}'s jury list ($${CLERK_JURY_BRIBE_COST}).`
      : `${actor.name} is heading to the courthouse to buy ${accused?.name ?? 'the'}'s 6-juror list ($${CLERK_JURY_BRIBE_COST}).`,
  };
}

/** Put the Courthouse Clerk on a $175/wk weekly retainer to auto-unseal all active and future jury rolls. */
export function queueEmployCourtClerk(w: WorldState, gangId: ID): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang) return { ok: false, error: 'No such gang.' };
  if (gang.courtClerkPayroll) return { ok: true, message: 'The courthouse clerk is already on your weekly payroll.' };
  const actor = availableSpecialist(w, gang, 'lawyer');
  if (!actor) return { ok: false, error: 'You need an available lawyer.' };
  if (gang.cash < CLERK_PAYROLL_WEEKLY_COST)
    return { ok: false, error: `Putting the courthouse clerk on payroll costs $${CLERK_PAYROLL_WEEKLY_COST.toLocaleString('en-US')}/wk.` };
  const courthouse = allBuildings(w).find(b => b.typeId === 'courthouse' && b.state !== 'destroyed')
    ?? allBuildings(w).find(b => b.typeId === 'courthouse');
  if (!courthouse) return { ok: false, error: 'The courthouse is unavailable.' };
  if (Object.values(w.specialistJobs ?? {}).some(j => j.gangId === gangId && j.type === 'employCourtClerk' && specialistJobActive(j))) {
    return { ok: true, message: 'Your lawyer is already heading to the courthouse to hire the clerk.' };
  }
  const pending = Object.values(w.specialistJobs ?? {}).filter(j => j.gangId === gangId && specialistJobActive(j) && j.actorId === actor.id);
  if (pending.length >= 16) return { ok: false, error: 'That specialist already has a full job list.' };
  const busyNow = !availableLawyerForJob(w, gang);
  const job: SpecialistJob = {
    id: newId(w), gangId, actorId: actor.id, week: w.week,
    type: 'employCourtClerk', targetPersonId: null, blockIds: [], state: 'queued',
    quotedPrice: CLERK_PAYROLL_WEEKLY_COST, workLeft: 0, progressMinutes: 0, visitedPersonIds: [],
    completed: 0, patrolIndex: 0, targetPos: null, result: '',
  };
  (w.specialistJobs ??= {})[job.id] = job;
  return {
    ok: true,
    message: busyNow
      ? `${actor.name} queued hiring the courthouse clerk onto payroll ($${CLERK_PAYROLL_WEEKLY_COST}/wk).`
      : `${actor.name} is heading to the courthouse to put the clerk on payroll ($${CLERK_PAYROLL_WEEKLY_COST}/wk).`,
  };
}

/** Take the Courthouse Clerk off weekly payroll at any time (and cancel any pending hire trip). */
export function dismissCourtClerk(w: WorldState, gangId: ID): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang) return { ok: false, error: 'No such gang.' };
  let cancelledJob = false;
  for (const j of Object.values(w.specialistJobs ?? {})) {
    if (j.gangId === gangId && j.type === 'employCourtClerk' && specialistJobActive(j)) {
      cancelSpecialistJob(w, gangId, j.id);
      cancelledJob = true;
    }
  }
  if (!gang.courtClerkPayroll && !cancelledJob)
    return { ok: false, error: 'The courthouse clerk is not on your payroll.' };
  gang.courtClerkPayroll = false;
  return { ok: true, message: 'Courthouse clerk taken off weekly payroll.' };
}

function home(w: WorldState, gang: Gang, actor: Person): void {
  const office = allBuildings(w).find(b => b.ownerGangId === gang.id && b.isHQ);
  if (office && actor.status === 'active') {
    sendHome(w,actor);
  } else clearDestination(actor);
}

function finish(w: WorldState, j: SpecialistJob, state: 'done' | 'failed' | 'cancelled', message: string): void {
  j.state = state; j.result = message;
  const gang = w.gangs[j.gangId], actor = w.people[j.actorId];
  const moreStops = Object.values(w.specialistJobs ?? {}).some(
    other => other.id !== j.id && other.actorId === j.actorId && specialistJobActive(other),
  );
  const auditSubject = j.targetPersonId != null ? w.people[j.targetPersonId] : undefined;
  const skimDetected = j.type === 'audit' && state === 'done' && message.includes('SKIMMING');
  const alertPos = skimDetected && auditSubject ? visitDestination(w, j, auditSubject) : actor?.pos ?? null;
  if (actor && gang && actor.gangId === gang.id && !actor.streetOrder && !moreStops) home(w, gang, actor);
  if (j.type === 'audit' && state !== 'done') delete w.auditTargets[j.gangId];
  // The player's report: a rival's lawyer and accountant work in private.
  if (gang?.isPlayer) w.weekLog.push(`${SPECIALIST_JOB_NAMES[j.type]}: ${message}`);
  if (gang?.isPlayer) {
    addMessage(
      w,
      state === 'failed' || skimDetected ? 'failed' : 'waiting',
      message,
      alertPos,
      skimDetected ? (j.targetPersonId ?? actor?.id ?? null) : (actor?.id ?? null),
      undefined,
      j.auditBuildingId ?? null,
      skimDetected ? 'skimming' : undefined,
    );
  }
}

export function cancelSpecialistJob(w: WorldState, gangId: ID, jobId: ID): ApiResult {
  const j = w.specialistJobs?.[jobId];
  if (!j || j.gangId !== gangId || !specialistJobActive(j)) return { ok: false, error: 'That job is not pending.' };
  const wasQueued = j.state === 'queued';
  if (wasQueued) {
    j.state = 'cancelled'; j.result = 'Order cancelled.';
    if (j.type === 'audit') delete w.auditTargets[gangId];
  } else finish(w, j, 'cancelled', 'Order cancelled.');
  return { ok: true, message: 'Order cancelled.' };
}

export function cancelSpecialistVisits(w: WorldState, actorId: ID): void {
  for (const j of Object.values(w.specialistJobs ?? {})) if (j.actorId === actorId && specialistJobActive(j)) {
    if (isCourthouseDeskJob(j.type)) {
      // This casework is not a personal visit to the person being moved or
      // recalled. Preserve the courthouse visit and its progress.
      continue;
    } else cancelSpecialistJob(w, j.gangId, j.id);
  }
}

export function setSpecialistWaiting(w: WorldState, gangId: ID, jobId: ID, waiting: boolean): ApiResult {
  const j = w.specialistJobs?.[jobId], actor = j && w.people[j.actorId];
  if (!j || j.gangId !== gangId || !actor || !specialistJobActive(j) || j.state === 'queued') return { ok: false, error: 'That visit is not in progress.' };
  j.paused = waiting;
  clearDestination(actor);
  if (!waiting && j.state === 'working') j.state = 'travelling';
  return { ok: true, message: waiting ? 'Waiting for further instructions.' : 'The visit will continue.' };
}

const EMPTY_ID_SET = new Set<ID>();

/** People a specialist is on the way to see (or seeing): they wait for them. */
export function specialistVisitTargets(w: WorldState): Set<ID> {
  if (!w.specialistJobs) return EMPTY_ID_SET;
  const people = new Set<ID>();
  for (const j of Object.values(w.specialistJobs)) if ((j.week === w.week || isCourthouseDeskJob(j.type)) && specialistJobActive(j) &&
    !j.paused && (j.state === 'working' || j.state === 'travelling') && j.targetPersonId != null && j.auditBuildingId == null) people.add(j.targetPersonId);
  return people;
}

export function specialistParticipants(w: WorldState): Set<ID> {
  if (!w.specialistJobs) return EMPTY_ID_SET;
  const people = new Set<ID>();
  for (const j of Object.values(w.specialistJobs)) if ((j.week === w.week || isCourthouseDeskJob(j.type)) && specialistJobActive(j)) {
    people.add(j.actorId);
    if (!j.paused && j.state === 'working' && j.targetPersonId != null && j.auditBuildingId == null) people.add(j.targetPersonId);
  }
  return people;
}

/** Original saves can already contain an accountant's scheduled audit. */
export function beginSpecialistJobs(w: WorldState): void {
  for (const [id, j] of Object.entries(w.specialistJobs ?? {}))
    if ((!isCourthouseDeskJob(j.type) || !specialistJobActive(j)) && j.week < w.week - 1) delete w.specialistJobs![Number(id)];
  for (const [gangId, target] of Object.entries(w.auditTargets)) {
    if (!Object.values(w.specialistJobs ?? {}).some(j => j.week === w.week && j.gangId === Number(gangId) && j.type === 'audit'))
      queueSpecialistJob(w, Number(gangId), 'audit', target);
  }
}

function visitPosition(w: WorldState, p: Person): Vec2 {
  const b = p.buildingId == null ? null : w.buildings[p.buildingId];
  if (!p.dest && p.orderId == null && p.streetOrder == null) {
    if (b) return buildingDoor(w, b);
    if (p.inVehicle && onRoad(w, p.pos)) return pavementBeside(w, p.pos);
    // Undeployed crew can retain their HQ position without a buildingId.
    const office = p.gangId == null ? null : allBuildings(w).find(site => site.isHQ && site.ownerGangId === p.gangId && dist(w.lots[site.lotId].center, p.pos) < 2);
    if (office) return buildingDoor(w, office);
  }
  return p.pos;
}

/** Preserve the next crossing when the person we are visiting moves. */
function approach(w: WorldState, actor: Person, j: SpecialistJob, to: Vec2, minutes: number): boolean {
  if (dist(actor.pos, to) <= 3) {
    const wasSeated = actor.inVehicle;
    dismount(w, actor);
    if (wasSeated && onRoad(w, actor.pos)) actor.pos = pavementBeside(w, actor.pos);
    clearDestination(actor);
    return true;
  }
  if(!j.targetPos){startStaffJourney(w,actor,to);j.targetPos={...to};}
  if (!actor.dest) { setDestination(w, actor, to); j.targetPos = { ...to }; }
  else if (j.targetPos && dist(j.targetPos, to) > 10) {
    // Still walking to the staff car: aim the car, not the walk, at the new
    // spot — re-routing the walker here left the car behind for the journey.
    const car = vehicleOf(w, actor);
    if (car?.boarding && !actor.inVehicle) { car.destination = { ...to }; j.targetPos = { ...to }; }
    else {
    const next = actor.path[0];
    if (next) {
      const route = { ...actor, pos: { x: next.x, y: next.y } };
      setDestination(w, route, to); actor.dest = route.dest; actor.path = [{ ...next }, ...route.path];
    } else setDestination(w, actor, to);
    j.targetPos = { ...to };
    }
  }
  if (stepPerson(actor, minutes, trafficContext(w))) {
    if (actor.inVehicle) {
      dismount(w, actor);
      if (onRoad(w, actor.pos)) actor.pos = pavementBeside(w, actor.pos);
      clearDestination(actor);
    }
    if (dist(actor.pos, to) <= 3.5) return true;
  }
  return false;
}

export function visitDestination(w: WorldState, j: SpecialistJob, p: Person): Vec2 {
  const b = j.auditBuildingId == null ? undefined : w.buildings[j.auditBuildingId];
  return b ? buildingDoor(w, b) : visitPosition(w, p);
}
function completeAudit(w: WorldState, j: SpecialistJob, p: Person): string {
  const key = auditJobKey(j), scoped = w.auditTakings?.[key], prevScoped = w.prevAuditTakings?.[key];
  const managed = allBuildings(w).filter(b => b.ownerGangId === j.gangId && b.managerId === p.id);
  const isLt = w.gangs[j.gangId].teamIds.some(id => w.teams[id]?.lieutenantId === p.id);
  const legacy = (j.auditBuildingId == null ? managed.length === 0 : managed.length === 1 && !isLt) && !w.auditTakings ? w.personTakings?.[p.id] : undefined;
  const currentLedger = scoped?.targetPersonId === p.id ? scoped : legacy;
  const fallbackPrev = prevScoped?.targetPersonId === p.id && prevScoped.week === w.week - 1 ? prevScoped : undefined;
  const ledger =
    currentLedger?.week === w.week && (currentLedger.gross !== 0 || !fallbackPrev)
      ? currentLedger
      : currentLedger?.week === w.week - 1
        ? currentLedger
        : fallbackPrev;
  const gross = ledger ? ledger.gross : 0;
  const declared = ledger ? ledger.declared : 0;
  const withheld = Math.max(0, gross - declared);
  const liveRate = w.cityLayout?.original ? originalSkimFraction(p, j.gangId) : skimRate(p.loyalty, p.skills.organization);
  const estimated = withheld === 0 && liveRate > 0;
  const rate = withheld > 0 && gross > 0 ? Math.min(1, withheld / gross) : liveRate;
  (w.auditRecords ??= {})[key] = { gangId: j.gangId, week: w.week, minute: w.minute, targetPersonId: p.id,
    ...(j.auditBuildingId == null ? {} : { buildingId: j.auditBuildingId }), scope: j.auditBuildingId == null ? 'lieutenant' : 'premise', gross, declared, withheld, skimRate: rate, estimated };
  delete w.auditTargets[j.gangId];
  w.auditResults[j.gangId] = { personId: p.id, brought: gross, declared };
  const label = j.auditBuildingId == null ? p.name + ' (crew)' : p.name + ' (premise #' + j.auditBuildingId + ')';
  return `${label}: ${withheld > 0 ? `SKIMMING ${Math.round(rate * 100)}% — ${withheld} withheld!` : estimated ? `Estimated skimming risk ${Math.round(rate * 100)}%; no withheld receipts confirmed.` : 'Clean — 0% skim.'}`;
}
export function tickSpecialistJobs(w: WorldState, minutes: number): void {
  const activeActors = new Set<ID>();
  const jobs = Object.values(w.specialistJobs ?? {}).filter(specialistJobActive);
  const audits = jobs.filter(j => j.type === 'audit');
  const others = jobs.filter(j => j.type !== 'audit');
  const route = (j: SpecialistJob) => {
    const p = j.targetPersonId == null ? undefined : w.people[j.targetPersonId];
    return p ? visitDestination(w, j, p) : w.people[j.actorId]?.pos;
  };
  audits.sort((a, b) => {
    if (a.actorId !== b.actorId) return a.actorId - b.actorId;
    if ((a.state === 'queued') !== (b.state === 'queued')) return a.state === 'queued' ? 1 : -1;
    const origin = w.people[a.actorId]?.pos, pa = route(a), pb = route(b);
    return origin && pa && pb ? dist(origin, pa) - dist(origin, pb) || a.id - b.id : a.id - b.id;
  });
  others.sort((a, b) => {
    const aQueued = a.state === 'queued' || !!a.paused;
    const bQueued = b.state === 'queued' || !!b.paused;
    if (aQueued !== bQueued) return aQueued ? 1 : -1;
    return a.id - b.id;
  });
  for (const j of [...others, ...audits]) {
    if (isCourthouseDeskJob(j.type) && j.week < w.week && specialistJobActive(j)) {
      j.week = w.week;
    }
    // A courthouse visit can cross a weekly settlement while travelling;
    // preserve the actual travel/work state until it is complete.
    if ((j.week !== w.week && !isCourthouseDeskJob(j.type)) || !specialistJobActive(j)) continue;
    const gang = w.gangs[j.gangId];
    if (!gang || gang.eliminated) {
      finish(w, j, 'cancelled', 'The gang no longer exists.');
      continue;
    }
    if (j.type === 'investigateCrime') {
      const crime = gang ? w.crimes.find(c => c.id === j.crimeId && c.gangId === gang.id) : undefined;
      const station = allBuildings(w).find(b => b.typeId === 'policeHQ' && b.state !== 'destroyed')
        ?? allBuildings(w).find(b => b.typeId === 'courthouse');
      if (!gang || !crime || crime.police?.stage === 'closed' || !station) {
        finish(w, j, 'failed', 'The case file is no longer available.');
        continue;
      }
      const rosterLawyer = availableSpecialist(w, gang, 'lawyer');
      if (rosterLawyer && rosterLawyer.status === 'active' && j.actorId !== rosterLawyer.id && !activeActors.has(rosterLawyer.id)) {
        j.actorId = rosterLawyer.id;
        j.state = 'queued';
        j.targetPos = null;
        j.paused = false;
      }
    } else if (j.type === 'bribeClerkJury' || j.type === 'employCourtClerk') {
      const courthouse = allBuildings(w).find(b => b.typeId === 'courthouse' && b.state !== 'destroyed')
        ?? allBuildings(w).find(b => b.typeId === 'courthouse');
      const court = j.type === 'bribeClerkJury' && j.caseId != null ? w.cases[j.caseId] : undefined;
      if (!courthouse || (j.type === 'bribeClerkJury' && (!court || court.gangId !== gang.id || !['awaiting', 'onTrial'].includes(court.status)))) {
        finish(w, j, 'failed', 'The court case is no longer pending.');
        continue;
      }
      const rosterLawyer = availableSpecialist(w, gang, 'lawyer');
      if (rosterLawyer && rosterLawyer.status === 'active' && j.actorId !== rosterLawyer.id && !activeActors.has(rosterLawyer.id)) {
        j.actorId = rosterLawyer.id;
        j.state = 'queued';
        j.targetPos = null;
        j.paused = false;
      }
    }
    const actor = gang && availableSpecialist(w, gang, roleFor(j));
    if (actor && activeActors.has(actor.id)) continue;
    if (isCourthouseDeskJob(j.type) && (!gang || !actor || actor.id !== j.actorId || actor.status !== 'active')) {
      // Courthouse desk work is independent office work: preserve progress if its
      // lawyer temporarily becomes unavailable.
      if (j.state === 'travelling') j.state = 'queued';
      j.paused = !actor || actor.status !== 'active';
      continue;
    }
    if (!actor || actor.id !== j.actorId || actor.streetOrder ||
      !isCourthouseDeskJob(j.type) && (actor.burningEscape?.week === w.week || actor.emergencyResponse)) {
      finish(w, j, 'failed', 'The specialist is no longer available for this job.'); continue;
    }
    if (j.paused) continue;
    if (j.state === 'queued' && j.type !== 'audit' && !availableLawyerForJob(w, gang, j.id)) continue;
    activeActors.add(actor.id);
    if (j.state === 'queued') {
      j.state = 'travelling'; actor.buildingId = null; clearDestination(actor);
      if (actor.vehicleKey) {
        const wasSeated = actor.inVehicle;
        dismount(w, actor);
        if (wasSeated && onRoad(w, actor.pos)) actor.pos = pavementBeside(w, actor.pos);
      }
      const office = allBuildings(w).find(b => b.ownerGangId === gang.id && b.isHQ && dist(w.lots[b.lotId].center, actor.pos) < 2);
      if (office) actor.pos = buildingDoor(w, office);
      actor.inVehicle=false;
    }
    if (j.type === 'investigateCrime') {
      const crime = w.crimes.find(c => c.id === j.crimeId && c.gangId === gang.id);
      const station = allBuildings(w).find(b => b.typeId === 'policeHQ' && b.state !== 'destroyed')
        ?? allBuildings(w).find(b => b.typeId === 'courthouse');
      if (!crime || !station) { finish(w, j, 'failed', 'The case file is no longer available.'); continue; }
      const desk = buildingDoor(w, station);
      if (j.state === 'travelling') {
        if (approach(w, actor, j, desk, minutes)) { j.state = 'working'; j.workLeft = 0; }
        continue;
      }
      j.progressMinutes = Math.min(CRIME_INQUIRY_REQUIRED_MINUTES,
        (j.progressMinutes ?? 0) + minutes * CRIME_INQUIRY_PROGRESS_PER_GAME_MINUTE);
      if (j.progressMinutes < CRIME_INQUIRY_REQUIRED_MINUTES) {
        j.result = `At the police station: ${Math.floor(j.progressMinutes)}/${CRIME_INQUIRY_REQUIRED_MINUTES} minutes.`;
        continue;
      }
      if (crime.investigatorId != null && w.people[crime.investigatorId]?.status !== 'active')
        crime.investigatorId = w.policeIds.find(id => w.people[id]?.status === 'active');
      crime.investigatorKnown = true;
      if (crime.police) crime.police.disclosureKnown = true;
      for (const c of Object.values(w.cases)) if ((c.sourceCrimeId === crime.id || c.companionCrimeIds?.includes(crime.id)) && c.gangId === gang.id) {
        c.investigatorId = crime.investigatorId;
        c.investigatorKnown = true;
        c.knowsWitnesses = true;
      }
      const officer = crime.investigatorId == null ? undefined : w.people[crime.investigatorId];
      finish(w, j, 'done', officer ? `Police file reviewed: ${officer.name} is handling the investigation.`
        : 'Police file reviewed: no lead officer is currently assigned.');
      continue;
    }
    if (j.type === 'bribeClerkJury' || j.type === 'employCourtClerk') {
      const courthouse = allBuildings(w).find(b => b.typeId === 'courthouse' && b.state !== 'destroyed')
        ?? allBuildings(w).find(b => b.typeId === 'courthouse');
      if (!courthouse) { finish(w, j, 'failed', 'The courthouse is unavailable.'); continue; }
      const court = j.type === 'bribeClerkJury' && j.caseId != null ? w.cases[j.caseId] : undefined;
      if (j.type === 'bribeClerkJury' && (!court || court.gangId !== gang.id || !['awaiting', 'onTrial'].includes(court.status))) {
        finish(w, j, 'failed', 'The court case is no longer pending.');
        continue;
      }
      if (j.type === 'bribeClerkJury' && court?.knowsJurors) {
        finish(w, j, 'done', 'You already obtained the jury roll for this trial.');
        continue;
      }
      if (j.type === 'employCourtClerk' && gang.courtClerkPayroll) {
        finish(w, j, 'done', 'The courthouse clerk is already on your weekly payroll.');
        continue;
      }
      const desk = buildingDoor(w, courthouse);
      if (j.state === 'travelling') {
        if (approach(w, actor, j, desk, minutes)) { j.state = 'working'; j.workLeft = 0; }
        continue;
      }
      j.progressMinutes = Math.min(CLERK_WORK_MINUTES, (j.progressMinutes ?? 0) + minutes);
      if (j.progressMinutes < CLERK_WORK_MINUTES) {
        j.result = `At the courthouse clerk's desk: ${Math.floor(j.progressMinutes)}/${CLERK_WORK_MINUTES} minutes.`;
        continue;
      }
      if (j.type === 'bribeClerkJury' && court) {
        if (gang.cash < CLERK_JURY_BRIBE_COST) {
          finish(w, j, 'failed', `Could not pay the courthouse clerk ($${CLERK_JURY_BRIBE_COST} required).`);
          continue;
        }
        payCash(w, gang, 'purchases', CLERK_JURY_BRIBE_COST);
        court.knowsJurors = true;
        court.leakedByClerk = true;
        j.completed = 1;
        const accused = w.people[court.defendantId];
        finish(
          w,
          j,
          'done',
          `Courthouse clerk slipped ${actor.name} the 6-juror roll for ${accused?.name ?? 'the'}'s trial ($${CLERK_JURY_BRIBE_COST}).`,
        );
        continue;
      }
      if (gang.cash < CLERK_PAYROLL_WEEKLY_COST) {
        finish(w, j, 'failed', `Could not pay the courthouse clerk's retainer ($${CLERK_PAYROLL_WEEKLY_COST} required).`);
        continue;
      }
      payCash(w, gang, 'upkeep', CLERK_PAYROLL_WEEKLY_COST);
      const report = currentFinances(w, gang);
      report.courtClerkCost = (report.courtClerkCost ?? 0) + CLERK_PAYROLL_WEEKLY_COST;
      gang.courtClerkPayroll = true;
      let unsealed = 0;
      for (const c of Object.values(w.cases)) {
        if (c.gangId === gang.id && ['awaiting', 'onTrial'].includes(c.status) && c.jurorIds.length > 0) {
          if (!c.knowsJurors) unsealed++;
          c.knowsJurors = true;
          c.leakedByClerk = true;
        }
      }
      j.completed = 1;
      finish(
        w,
        j,
        'done',
        `Courthouse clerk placed on weekly payroll ($${CLERK_PAYROLL_WEEKLY_COST}/wk)${
          unsealed > 0
            ? ` — unsealed ${unsealed} active jury roll${unsealed === 1 ? '' : 's'}`
            : ' — all future jury rolls will be leaked upon indictment'
        }.`,
      );
      continue;
    }
    const areaTour = j.type === 'employPolice' && j.blockIds.length > 0;
    if (j.type === 'employPolice') {
      const total = j.completed;
      if (total >= (gang.staffVehicles?.lawyer ? 8 : 4)) { finish(w, j, 'done', 'The lawyer has reached this tour\'s police employment capacity.'); continue; }
    }
    let target = j.targetPersonId == null ? undefined : w.people[j.targetPersonId];
    if (areaTour) {
      const inArea = (p: Person) => j.blockIds.includes(cityBlockAt(w, Math.floor(p.pos.x / CELL), Math.floor(p.pos.y / CELL))?.id ?? -1);
      if (!target || !specialistTargetEligible(w, gang.id, j.type, target) || !inArea(target)) {
        const previous = target;
        target = w.policeIds.map(id => w.people[id]).filter(p => p && specialistTargetEligible(w, gang.id, j.type, p) && inArea(p) && !j.visitedPersonIds.includes(p.id))
          .sort((a, b) => dist(actor.pos, a.pos) - dist(actor.pos, b.pos) || a.id - b.id)[0];
        j.targetPersonId = target?.id ?? null; j.state = 'travelling'; j.workLeft = 0;
        if (previous || target) { j.targetPos = null; clearDestination(actor); }
      }
      if (!target) {
        if (actor.inVehicle || actor.vehicleKey) {
          dismount(w, actor);
          clearDestination(actor);
        }
        if (j.completed > 0 || j.patrolIndex >= j.blockIds.length) {
          finish(
            w,
            j,
            j.completed > 0 ? 'done' : 'failed',
            j.completed > 0
              ? `${j.completed} officer${j.completed === 1 ? '' : 's'} employed across the selected area.`
              : 'No available police officers were found in the selected area.',
          );
          continue;
        }
        if (!actor.dest) setDestination(w, actor, blockPavement(w.blocks[j.blockIds[j.patrolIndex % j.blockIds.length]], actor.id + j.patrolIndex));
        if (stepPerson(actor, minutes, trafficContext(w))) j.patrolIndex++;
        continue;
      }
    }
    const premise = j.auditBuildingId == null ? undefined : w.buildings[j.auditBuildingId];
    if (!target || !specialistTargetEligible(w, gang.id, j.type, target) || (j.auditBuildingId != null && (!premise || premise.ownerGangId !== gang.id || premise.managerId !== target.id))) { finish(w, j, 'failed', 'The person or assigned premise manager is no longer available.'); continue; }
    // A live order or emergency can move the subject during a meeting.
    // Resume pursuit without discarding the inspection already performed.
    if (j.state === 'working' && dist(actor.pos, visitDestination(w, j, target)) > 3) j.state = 'travelling';
    if (j.state === 'travelling') {
      if (approach(w, actor, j, visitDestination(w, j, target), minutes)) { j.state = 'working'; if (j.workLeft <= 0) j.workLeft = workMinutes(j, actor); }
      continue;
    }
    j.workLeft = Math.max(0, j.workLeft - minutes);
    if (j.workLeft > 0) continue;
    const result = j.type === 'bribeOfficials' ? completeOfficialBribe(w, gang.id, target, j.quotedPrice)
      : j.type === 'employPolice' ? completePoliceEmployment(w, gang.id, target)
      : { ok: true as const, message: completeAudit(w, j, target) };
    if (!result.ok) { finish(w, j, 'failed', result.error); continue; }
    j.completed++; j.visitedPersonIds.push(target.id);
    if (areaTour) {
      j.result = `${j.completed} officer${j.completed === 1 ? '' : 's'} employed on the tour.`;
      if (gang.isPlayer) addMessage(w, 'waiting', result.message ?? j.result, actor.pos, actor.id);
      j.targetPersonId = null; j.targetPos = null; j.state = 'travelling'; clearDestination(actor);
    } else finish(w, j, 'done', result.message ?? 'Visit completed.');
  }
}

export function settleSpecialistJobs(_w: WorldState): void {
  // Unfinished RTS inspections and visits continue seamlessly across week boundaries.
}
