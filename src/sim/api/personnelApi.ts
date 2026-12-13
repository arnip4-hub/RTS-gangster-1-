import { LEFT_GANG, NO_ORIGINAL_CHANNEL, opinionSet } from '../attitudes';
import {
  assignedGuardsOfBuilding,
  assignGuardToBuilding,
  hireRecruitToGuardRoster,
  MAX_BUILDING_GUARDS,
  setBuildingGuardPolicy,
  transferGuardToPool,
  transferToGuardRoster,
  unassignedGuardRoster,
  unassignGuardFromBuilding,
} from '../buildingGuards';
import { hoodPayDemand } from '../citygen';
import { MAX_TEAM_SIZE, MAX_TEAMS, WEAPONS } from '../constants';
import { disbandTeam, killPerson, nearestOffice, promoteToLieutenant } from '../execution';
import { payCash } from '../finances';
import { clearDestination, setDestination } from '../movement';
import { originalStartingWage, specialistAskingWage } from '../originalWages';
import { reclaimStaffVehicle } from '../specialists';
import { cancelSpecialistVisits } from '../specialistJobs';
import { leaveStreetBuilding } from '../streetBuilding';
import { defect } from '../systems/economy';
import { rememberAccountantTax } from '../systems/taxes';
import { alight } from '../transport';
import type { ID, Person, WeaponId, WorldState } from '../types';
import { buildingDoor, teamsOf } from '../world';
import { reestimateTeamOrders } from './ordersApi';
import { fail, ok, type ApiResult } from './types';

export function payCrewBonus(w: WorldState, gangId: ID, personId: ID): ApiResult {
  const gang = w.gangs[gangId], p = w.people[personId], amount = 100;
  if (!gang || !p || p.gangId !== gangId || p.status !== 'active' || !gang.teamIds.some(id => w.teams[id]?.lieutenantId === personId)) return fail('Choose an active lieutenant.');
  if (gang.cash < amount) return fail('You need $100 for this bonus.');
  payCash(w, gang, 'wages', amount);
  p.loyalty = Math.min(100, p.loyalty + 5);
  return ok(`Paid ${p.name} a $100 bonus.`);
}

export function setPay(w: WorldState, personId: ID, pay: number): ApiResult {
  const p = w.people[personId];
  if (!p) return fail('No such person.');
  const before = p.pay;
  p.pay = Math.max(0, Math.round(pay));
  if (p.pay < before) p.loyalty = Math.max(0, p.loyalty - 6);
  else if (p.pay >= p.payDemand) p.loyalty = Math.min(100, p.loyalty + 4);
  return ok();
}

export function sackPerson(w: WorldState, gangId: ID, personId: ID): ApiResult {
  const gang = w.gangs[gangId];
  const p = w.people[personId];
  if (!gang || !p) return fail('No such person.');
  const crewId = p.teamId;
  defect(w, gang, personId);
  if (crewId != null) reestimateTeamOrders(w, w.teams[crewId]);
  opinionSet(p, gangId, Math.min(-40, (p.opinion[gangId] ?? 0) - 40), NO_ORIGINAL_CHANNEL);
  return ok(`${p.name} is back on the street.`);
}

/** Where one of your own is held out of the gang's reach, if he is. */
export function outOfReach(p: Person): string | null {
  switch (p.status) {
    case 'arrested': case 'onTrial': return 'behind bars awaiting trial';
    case 'jailed': return 'in prison';
    case 'kidnapped': return 'held by another gang';
    default: return null;
  }
}

export function killMember(w: WorldState, gangId: ID, personId: ID): ApiResult {
  const gang = w.gangs[gangId];
  const p = w.people[personId];
  if (!gang || !p) return fail('No such person.');
  const held = outOfReach(p);
  if (held) return fail(`${p.name} is ${held}: your people cannot get at him there.`);
  const crewId = p.teamId;
  killPerson(w, p, `executed on the orders of ${gang.name}`, gang.id);
  if (crewId != null) reestimateTeamOrders(w, w.teams[crewId]);
  for (const t of teamsOf(w, gang)) {
    const lt = w.people[t.lieutenantId];
    if (lt) {
      lt.loyalty = Math.max(0, lt.loyalty - 6);
      lt.payDemand = Math.round(lt.payDemand * 1.06);
    }
  }
  return ok(`${p.name} has been dealt with.`);
}

export function promote(w: WorldState, gangId: ID, personId: ID): ApiResult {
  const gang = w.gangs[gangId];
  const p = w.people[personId];
  if (!gang || !p || p.gangId !== gangId || p.role !== 'hood') return fail('Choose one of your hoods.');
  const crew = p.teamId == null ? null : w.teams[p.teamId];
  if (!gang.poolIds.includes(personId) && !(crew?.gangId === gangId && crew.memberIds.includes(personId)))
    return fail('That hood is not in the pool or a crew.');
  if (gang.teamIds.length >= MAX_TEAMS) return fail('You already have eight lieutenants.');
  const team = promoteToLieutenant(w, gang, p);
  if (team && crew) reestimateTeamOrders(w, w.teams[crew.id]);
  return team ? ok(`${p.name} now runs his own crew.`) : fail('Could not promote.');
}

export function demote(w: WorldState, gangId: ID, teamId: ID): ApiResult {
  const gang = w.gangs[gangId];
  const team = w.teams[teamId];
  if (!gang || !team || team.gangId !== gangId) return fail('No such crew.');
  const lt = w.people[team.lieutenantId];
  disbandTeam(w, gang, teamId, true);
  if (lt) lt.loyalty = Math.max(0, lt.loyalty - 10);
  return ok('The crew has been broken up.');
}

export function moveToTeam(w: WorldState, gangId: ID, personId: ID, teamId: ID): ApiResult {
  const gang = w.gangs[gangId];
  const team = w.teams[teamId];
  const p = w.people[personId];
  if (!gang || !team || team.gangId !== gangId || !p || p.gangId !== gangId || p.role !== 'hood')
    return fail('Choose one of your hoods and one of your crews.');
  const old = p.teamId == null ? null : w.teams[p.teamId];
  if (!gang.poolIds.includes(personId) && !(old?.gangId === gangId && old.memberIds.includes(personId)))
    return fail('That hood is not in the pool or a crew.');
  if (p.teamId === teamId) return ok();
  if (team.memberIds.length >= MAX_TEAM_SIZE - 1) return fail('That crew is full.');
  if (old) old.memberIds = old.memberIds.filter((id) => id !== personId);
  gang.poolIds = gang.poolIds.filter((id) => id !== personId);
  team.memberIds.push(personId);
  p.teamId = teamId;
  reestimateTeamOrders(w, old ?? undefined);
  reestimateTeamOrders(w, team);
  return ok();
}

export function moveToPool(w: WorldState, gangId: ID, personId: ID): ApiResult {
  const gang = w.gangs[gangId];
  const p = w.people[personId];
  if (!gang || !p || p.gangId !== gangId || p.role !== 'hood') return fail('Choose one of your crew hoods.');
  const old = p.teamId == null ? null : w.teams[p.teamId];
  if (!gang.poolIds.includes(personId) && !(old?.gangId === gangId && old.memberIds.includes(personId)))
    return fail('That hood is not in the pool or a crew.');
  if (old) old.memberIds = old.memberIds.filter((id) => id !== personId);
  p.teamId = null;
  if (!gang.poolIds.includes(personId)) gang.poolIds.push(personId);
  reestimateTeamOrders(w, old ?? undefined);
  return ok();
}

function unlistRecruit(w: WorldState, personId: ID): void {
  for (const g of Object.values(w.gangs)) g.recruitIds = g.recruitIds.filter((id) => id !== personId);
}

export function hireRecruit(
  w: WorldState,
  gangId: ID,
  personId: ID,
  destination: 'pool' | 'team' | 'lieutenant',
  teamId?: ID,
): ApiResult {
  const gang = w.gangs[gangId];
  const p = w.people[personId];
  if (!gang || !p) return fail('No such person.');
  if (p.gangId != null) return fail('They already work for somebody.');
  if (p.status !== 'active') return fail('That recruit is not available.');

  if (p.role === 'accountant' || p.role === 'lawyer') {
    const wage = specialistAskingWage(w, p, gangId);
    const slot = p.role === 'accountant' ? 'accountantId' : 'lawyerId';
    const existing = gang[slot];
    if (existing != null) {
      if (p.role === 'accountant') rememberAccountantTax(w, gang);
      reclaimStaffVehicle(w, gang, p.role);
      const old = w.people[existing];
      if (old) {
        cancelSpecialistVisits(w, old.id);
        leaveStreetBuilding(w, old);
        if (old.buildingId != null) {
          const b = w.buildings[old.buildingId];
          if (b && old.status === 'active') old.pos = buildingDoor(w, b);
          old.buildingId = null;
        }
        old.streetOrder = null;
        old.orderId = null;
        delete old.resumeOrderId;
        alight(w, old);
        clearDestination(old);
        if (gang.prisonIntel) {
          for (const [k, intel] of Object.entries(gang.prisonIntel)) {
            if (intel.sourceId === old.id) delete gang.prisonIntel[Number(k)];
          }
          if (!Object.keys(gang.prisonIntel).length) delete gang.prisonIntel;
        }
        old.gangId = null;
        opinionSet(old, gangId, (old.opinion[gangId] ?? 0) - 25, LEFT_GANG);
      }
      gang[slot] = null;
    }
    gang[slot] = p.id;
    p.gangId = gangId;
    p.buildingId = null;
    p.pay = p.payDemand = wage;
    p.loyalty = 70;
    p.inVehicle = false;
    const office = nearestOffice(w, gangId, p.pos);
    if (office) p.pos = { ...w.lots[office.lotId].center };
    unlistRecruit(w, personId);
    return ok(`${p.name} has joined you.`);
  }

  const wantsLieutenant = destination === 'lieutenant';
  const noSlot = wantsLieutenant && gang.teamIds.length >= MAX_TEAMS;

  p.gangId = gangId;
  p.buildingId = null;
  p.loyalty = 70;
  p.payDemand = hoodPayDemand(p, wantsLieutenant && !noSlot ? 'lieutenant' : 'hood');
  p.pay = p.payDemand;
  if (w.cityLayout?.original) originalStartingWage(p, gangId);
  unlistRecruit(w, personId);

  p.inVehicle = false;
  const office = nearestOffice(w, gangId, p.pos);
  if (office) p.pos = { ...w.lots[office.lotId].center };

  if (wantsLieutenant) {
    if (noSlot) {
      gang.poolIds.push(p.id);
      return ok(`${p.name} joined the pool — you have no free lieutenant slot.`);
    }
    promoteToLieutenant(w, gang, p);
    return ok(`${p.name} now runs a crew.`);
  }
  if (destination === 'team' && teamId != null) {
    const team = w.teams[teamId];
    if (team && team.memberIds.length < MAX_TEAM_SIZE - 1) {
      team.memberIds.push(p.id);
      p.teamId = teamId;
      reestimateTeamOrders(w, team);
      return ok(`${p.name} joined ${team.name}.`);
    }
  }
  gang.poolIds.push(p.id);
  return ok(`${p.name} has joined the pool.`);
}

export function sackManager(w: WorldState, gangId: ID, buildingId: ID): ApiResult {
  const b = w.buildings[buildingId];
  if (!b || b.ownerGangId !== gangId || b.managerId == null) return fail('Nobody of yours runs that place.');
  const mgr = w.people[b.managerId];
  b.managerId = null;
  if (mgr) {
    mgr.buildingId = null;
    return sackPerson(w, gangId, mgr.id);
  }
  return ok();
}

export function recallManager(w: WorldState, gangId: ID, buildingId: ID): ApiResult {
  const gang = w.gangs[gangId];
  const b = w.buildings[buildingId];
  if (!gang || !b || b.ownerGangId !== gangId || b.managerId == null) return fail('Nobody of yours runs that place.');
  const mgr = w.people[b.managerId];
  b.managerId = null;
  b.managerRecalledWeek = w.week;
  if (mgr) {
    mgr.buildingId = null;
    mgr.teamId = null;
    if (!gang.poolIds.includes(mgr.id)) gang.poolIds.push(mgr.id);
    const office = nearestOffice(w, gangId, mgr.pos);
    if (office) setDestination(w, mgr, w.lots[office.lotId].center);
  }
  return ok(`${mgr?.name ?? 'The manager'} is on his way back to base. This week's takings go with him.`);
}

export function setPreferredWeapon(
  w: WorldState,
  gangId: ID,
  personId: ID,
  weapon: WeaponId | 'unarmed' | null,
): ApiResult {
  const gang = w.gangs[gangId];
  const p = w.people[personId];
  if (!gang || !p || p.gangId !== gangId) return fail('Choose one of your gang members.');
  if (p.role === 'accountant' || p.role === 'lawyer') return fail('Specialists do not carry firearms.');
  if (weapon != null && weapon !== 'unarmed' && (!WEAPONS[weapon] || weapon === 'explosives')) {
    return fail('Choose a valid personal firearm, Unarmed, or Auto.');
  }
  if (weapon == null) {
    delete p.preferredWeapon;
    return ok(`${p.name} set to Auto weapon selection.`);
  }
  p.preferredWeapon = weapon;
  const label = weapon === 'unarmed' ? 'Unarmed' : WEAPONS[weapon].name;
  return ok(`${p.name} weapon preference set to ${label}.`);
}

export {
  assignedGuardsOfBuilding,
  assignGuardToBuilding,
  hireRecruitToGuardRoster,
  MAX_BUILDING_GUARDS,
  setBuildingGuardPolicy,
  transferGuardToPool,
  transferToGuardRoster,
  unassignedGuardRoster,
  unassignGuardFromBuilding,
};
