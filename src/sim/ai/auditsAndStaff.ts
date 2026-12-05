import {
  assignStaffVehicle,
  demote,
  moveToTeam,
  orderAuditTour,
  payCrewBonus,
  promote,
  sackManager,
  sackPerson,
  transferVehicle,
} from '../api';
import { campaignMinute, FULL_DAY_MINUTES, FULL_WEEK_MINUTES, stampedMinute } from '../calendar';
import { BUILDING_BY_ID } from '../data/buildings';
import { availableSpecialist } from '../specialists';
import { reservedAudit, specialistJobActive, specialistTargetEligible } from '../specialistJobs';
import type { AuditRecord, Gang, ID, Person, Team, VehicleId, WorldState } from '../types';
import { allBuildings, teamsOf } from '../world';
import { gangOperatingReserve, resolveGangDoctrine } from './doctrines';

const openOrderState = (state: string) =>
  state === 'queued' || state === 'travelling' || state === 'waiting' || state === 'executing';

function auditStampMinute(rec: AuditRecord): number {
  return (rec.week - 1) * FULL_WEEK_MINUTES + rec.minute;
}

function idleCrewSafe(w: WorldState, team: Team): boolean {
  const stampedNow = stampedMinute(w);
  const lt = w.people[team.lieutenantId];
  if (!lt || lt.status !== 'active' || (lt.underFireUntil ?? 0) > stampedNow) return false;
  if (team.orderIds.some((id) => w.orders[id] && openOrderState(w.orders[id].state))) return false;
  return ![team.lieutenantId, ...team.memberIds].some((id) => {
    const p = w.people[id];
    return !!p && (!!p.streetOrder || p.resumeOrderId != null || (p.underFireUntil ?? 0) > stampedNow);
  });
}

function freeTrustworthyHood(p: Person | undefined): p is Person {
  return (
    !!p &&
    p.status === 'active' &&
    p.role === 'hood' &&
    p.loyalty >= 70 &&
    p.orderId == null &&
    !p.streetOrder &&
    p.resumeOrderId == null &&
    !p.vehicleKey &&
    p.buildingId == null
  );
}

/**
 * Dispatch a multi-stop real-time Accountant Audit Tour (`orderAuditTour`)
 * across managed trading premises and active Lieutenants that haven't been
 * audited within the gang's doctrine cadence (`5–9` days, sooner when cash dips).
 */
export function manageAccountantAudits(w: WorldState, gang: Gang): boolean {
  if (gang.eliminated) return false;
  const accountant = availableSpecialist(w, gang, 'accountant');
  if (!accountant) return false;
  if (reservedAudit(w, gang.id)) return false;
  const busy = Object.values(w.specialistJobs ?? {}).some(
    (j) => j.gangId === gang.id && j.actorId === accountant.id && specialistJobActive(j),
  );
  if (busy) return false;

  const now = campaignMinute(w);
  const doctrine = resolveGangDoctrine(w, gang);
  const reserve = gangOperatingReserve(w, gang);
  const tightMargins =
    gang.cash < reserve + 1500 ||
    !!(gang.lastFinanceReport && gang.lastFinanceReport.closingCash < gang.lastFinanceReport.openingCash);

  const cadenceDays =
    doctrine === 'syndicate'
      ? tightMargins ? 3 : 5
      : doctrine === 'bootlegger'
        ? tightMargins ? 4 : 6
        : tightMargins ? 5 : 9;
  const cadenceMinutes = cadenceDays * FULL_DAY_MINUTES;

  const overduePremises = allBuildings(w)
    .filter((b) => {
      if (b.ownerGangId !== gang.id || b.state !== 'trading' || b.managerId == null) return false;
      const mgr = w.people[b.managerId];
      if (!mgr || !specialistTargetEligible(w, gang.id, 'audit', mgr)) return false;
      const rec = w.auditRecords?.[`building:${b.id}`];
      return !rec || rec.gangId !== gang.id || rec.targetPersonId !== mgr.id || now - auditStampMinute(rec) >= cadenceMinutes;
    })
    .sort(
      (a, b) =>
        (BUILDING_BY_ID[b.typeId]?.profit ?? 0) - (BUILDING_BY_ID[a.typeId]?.profit ?? 0) || a.id - b.id,
    );

  const overdueLieutenants: ID[] = [];
  for (const team of teamsOf(w, gang)) {
    const lt = w.people[team.lieutenantId];
    if (!lt || !specialistTargetEligible(w, gang.id, 'audit', lt)) continue;
    const rec = w.auditRecords?.[`person:${lt.id}`];
    if (!rec || rec.gangId !== gang.id || rec.targetPersonId !== lt.id || now - auditStampMinute(rec) >= cadenceMinutes) {
      overdueLieutenants.push(lt.id);
    }
  }

  const buildingIds = overduePremises.slice(0, 4).map((b) => b.id);
  const personIds = overdueLieutenants.slice(0, Math.max(0, 6 - buildingIds.length));
  if (!buildingIds.length && !personIds.length) return false;

  return orderAuditTour(w, gang.id, { buildingIds, personIds }).ok;
}

/**
 * Act on completed Accountant audit findings (`w.auditRecords`):
 * - Sacks premises managers caught skimming (`sackManager`) so weekly revenue stops bleeding.
 * - Demotes/replaces heavily skimming Lieutenants when an idle trustworthy replacement exists,
 *   or disciplines/stabilizes minor skimming safely.
 */
export function actOnAuditFindings(w: WorldState, gang: Gang): void {
  if (gang.eliminated || !w.auditRecords) return;
  const reserve = gangOperatingReserve(w, gang);

  for (const [key, rec] of Object.entries(w.auditRecords)) {
    if (!rec || rec.gangId !== gang.id) continue;

    if (rec.scope === 'premise' && rec.buildingId != null) {
      const site = w.buildings[rec.buildingId];
      if (!site || site.ownerGangId !== gang.id || site.managerId !== rec.targetPersonId) continue;
      const skimming = rec.withheld > 0 || (!rec.estimated && rec.skimRate >= 0.08) || rec.skimRate >= 0.18;
      if (!skimming) continue;
      if (sackManager(w, gang.id, site.id).ok) {
        delete w.auditRecords[key];
      }
      continue;
    }

    if (rec.scope === 'lieutenant') {
      const team = teamsOf(w, gang).find((t) => t.lieutenantId === rec.targetPersonId);
      const lt = team ? w.people[team.lieutenantId] : undefined;
      if (!team || !lt || !idleCrewSafe(w, team)) continue;

      const heavySkim = rec.withheld >= 250 || rec.skimRate >= 0.2;
      if (heavySkim) {
        const candidates: Person[] = [];
        for (const pid of gang.poolIds) {
          const p = w.people[pid];
          if (freeTrustworthyHood(p)) candidates.push(p);
        }
        for (const mid of team.memberIds) {
          const p = w.people[mid];
          if (freeTrustworthyHood(p)) candidates.push(p);
        }
        candidates.sort(
          (a, b) =>
            b.loyalty * 0.5 +
            (b.skills.organization + b.skills.intelligence) * 10 -
            (a.loyalty * 0.5 + (a.skills.organization + a.skills.intelligence) * 10),
        );
        const replacement = candidates[0];
        if (replacement) {
          const formerMembers = team.memberIds.filter((id) => id !== replacement.id);
          if (demote(w, gang.id, team.id).ok) {
            if (promote(w, gang.id, replacement.id).ok) {
              const newTeam = teamsOf(w, gang).find((t) => t.lieutenantId === replacement.id);
              if (newTeam) {
                for (const mid of formerMembers) moveToTeam(w, gang.id, mid, newTeam.id);
              }
              sackPerson(w, gang.id, rec.targetPersonId);
            }
            delete w.auditRecords[key];
          }
          continue;
        }
      }

      if ((rec.withheld > 0 || rec.skimRate >= 0.1) && lt.loyalty < 85 && gang.cash >= reserve + 500) {
        payCrewBonus(w, gang.id, lt.id);
        delete w.auditRecords[key];
      }
    }
  }
}

function crewVehicleTotal(team: Team): number {
  return (team.vehicles.speedster ?? 0) + (team.vehicles.coupe ?? 0) + (team.vehicles.truck ?? 0);
}

/**
 * Assign spare fleet cars (`coupe` / `speedster`) to an active Lawyer or
 * Accountant once crew vehicle needs are satisfied, and reclaim an idle staff
 * car when a combat crew urgently needs wheels.
 */
export function manageStaffVehicles(w: WorldState, gang: Gang): void {
  if (gang.eliminated) return;
  const activeTeams = teamsOf(w, gang).filter((t) => w.people[t.lieutenantId]?.status === 'active');
  const cacheTotal =
    (gang.vehicles.speedster ?? 0) + (gang.vehicles.coupe ?? 0) + (gang.vehicles.truck ?? 0);

  const atWar = Object.values(w.gangs).some(
    (other) =>
      other.id !== gang.id &&
      !other.eliminated &&
      (gang.offered[other.id] === 'war' ||
        gang.offered[other.id] === 'aggression' ||
        gang.known[other.id] === 'war' ||
        gang.known[other.id] === 'aggression'),
  );
  const urgentCrewNeed =
    atWar || gang.aiGoal?.kind === 'defend' || gang.aiGoal?.kind === 'retaliate';

  // 1. Reclaim an idle specialist car if an active crew has 0 cars during war/defense.
  const carlessTeam = activeTeams.find((t) => crewVehicleTotal(t) === 0);
  if (carlessTeam && cacheTotal === 0 && urgentCrewNeed) {
    for (const who of ['accountant', 'lawyer'] as const) {
      const heldKind = gang.staffVehicles?.[who] ?? null;
      const specId = who === 'accountant' ? gang.accountantId : gang.lawyerId;
      if (!heldKind || specId == null) continue;
      if (!availableSpecialist(w, gang, who)) continue;
      const onTrip = Object.values(w.specialistJobs ?? {}).some(
        (j) =>
          j.gangId === gang.id &&
          j.actorId === specId &&
          specialistJobActive(j) &&
          (j.state === 'travelling' || j.state === 'working'),
      );
      if (onTrip) continue;
      if (assignStaffVehicle(w, gang.id, who, null).ok) {
        transferVehicle(w, gang.id, heldKind, carlessTeam.id, true);
        return;
      }
    }
  }

  // 2. Assign a spare car to an active Lawyer or Accountant once every active crew has >= 1 vehicle.
  if (activeTeams.some((t) => crewVehicleTotal(t) === 0)) return;

  const needsLawyerCar =
    gang.lawyerId != null && !gang.staffVehicles?.lawyer && !!availableSpecialist(w, gang, 'lawyer');
  const needsAccountantCar =
    gang.accountantId != null &&
    !gang.staffVehicles?.accountant &&
    !!availableSpecialist(w, gang, 'accountant');
  if (!needsLawyerCar && !needsAccountantCar) return;

  // Pull back 1 surplus coupe/speedster from an idle crew holding >= 2 vehicles if HQ cache is empty.
  if ((gang.vehicles.coupe ?? 0) + (gang.vehicles.speedster ?? 0) === 0) {
    for (const team of activeTeams) {
      if (!idleCrewSafe(w, team) || crewVehicleTotal(team) < 2) continue;
      const donorKind: VehicleId | null =
        (team.vehicles.coupe ?? 0) > 0
          ? 'coupe'
          : (team.vehicles.speedster ?? 0) > 0
            ? 'speedster'
            : null;
      if (donorKind && transferVehicle(w, gang.id, donorKind, team.id, false).ok) break;
    }
  }

  for (const who of ['lawyer', 'accountant'] as const) {
    const wants = who === 'lawyer' ? needsLawyerCar : needsAccountantCar;
    if (!wants) continue;
    const carKind: VehicleId | null =
      (gang.vehicles.coupe ?? 0) > 0
        ? 'coupe'
        : (gang.vehicles.speedster ?? 0) > 0
          ? 'speedster'
          : null;
    if (!carKind) break;
    assignStaffVehicle(w, gang.id, who, carKind);
  }
}
