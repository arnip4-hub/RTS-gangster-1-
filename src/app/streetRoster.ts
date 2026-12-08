import type { Building, Gang, ID, Person, Team, WorldState } from '../sim/types';
import { specialistJobActive } from '../sim/specialistJobs';
import { peopleList } from '../sim/entityLists';
import { buildingName } from '../sim/world';
import { stampedMinute } from '../sim/calendar';

export type BossDeploymentState =
  | 'atHq'
  | 'hiding'
  | 'onStreet'
  | 'driving'
  | 'inCombat'
  | 'insideBuilding'
  | 'incapacitated';

export interface BossDeploymentInfo {
  boss: Person | null;
  state: BossDeploymentState;
  statusLabel: string;
  building: Building | null;
  escortIds: ID[];
}

/**
 * Read-only deployment summary for the pinned Boss HUD card without altering
 * `streetRoster(w, gang)` counts.
 */
export function bossDeploymentStatus(w: WorldState, gang: Gang): BossDeploymentInfo {
  const boss = w.people[gang.bossId] ?? null;
  if (!boss) {
    return { boss: null, state: 'incapacitated', statusLabel: 'Missing', building: null, escortIds: [] };
  }
  const escortIds = peopleList(w)
    .filter((p) => p.gangId === gang.id && p.escortOfId === boss.id && p.status === 'active')
    .map((p) => p.id);
  const building = boss.buildingId != null ? w.buildings[boss.buildingId] ?? null : null;
  if (boss.status !== 'active') {
    const label =
      boss.status === 'beaten'
        ? 'Recovering'
        : boss.status === 'arrested'
          ? 'Arrested'
          : boss.status === 'onTrial'
            ? 'On Trial'
            : boss.status === 'jailed'
              ? 'In Prison'
              : boss.status === 'kidnapped'
                ? 'Kidnapped'
                : 'Dead';
    return { boss, state: 'incapacitated', statusLabel: label, building, escortIds };
  }
  const now = stampedMinute(w);
  const underFire = (boss.underFireUntil ?? 0) > now || !!boss.closeCombat;
  const fightingOrder =
    boss.streetOrder != null && (boss.streetOrder.type === 'kill' || boss.streetOrder.type === 'assault');
  if (building == null && (underFire || fightingOrder)) {
    return { boss, state: 'inCombat', statusLabel: 'In Combat', building: null, escortIds };
  }
  if (boss.inVehicle) {
    return { boss, state: 'driving', statusLabel: 'Driving', building: null, escortIds };
  }
  if (building) {
    if (boss.layingLow || boss.streetOrder?.type === 'hideOut') {
      return {
        boss,
        state: 'hiding',
        statusLabel: `Hiding @ ${buildingName(w, building.id)}`,
        building,
        escortIds,
      };
    }
    if (building.isHQ) {
      return { boss, state: 'atHq', statusLabel: 'At HQ', building, escortIds };
    }
    return {
      boss,
      state: 'insideBuilding',
      statusLabel: `Inside ${buildingName(w, building.id)}`,
      building,
      escortIds,
    };
  }
  if (boss.streetOrder?.type === 'hideOut' && boss.streetOrder.buildingId != null && w.buildings[boss.streetOrder.buildingId]) {
    return {
      boss,
      state: 'onStreet',
      statusLabel: `Heading to ${buildingName(w, boss.streetOrder.buildingId)}`,
      building: null,
      escortIds,
    };
  }
  return { boss, state: 'onStreet', statusLabel: 'On Street', building: null, escortIds };
}

export interface StreetRosterGroup {
  key: string;
  name: string;
  team: Team | null;
  people: Person[];
  crewSize: number;
}

/** Manual pp.69,78–79: people deployed on the streets, grouped by their
 * lieutenant. A crew portrait, the gang roster and an open tag are different
 * things; neither selecting someone nor owning a business deploys a hood. */
export function streetRoster(w: WorldState, gang: Gang): { count: number; groups: StreetRosterGroup[] } {
  const deployed = new Map<number,Person>();
  const staffWorking = new Set(Object.values(w.specialistJobs ?? {}).filter(j => j.week === w.week && specialistJobActive(j) && j.state !== 'queued').map(j => j.actorId));
  for (const p of peopleList(w)) {
    if (p.gangId !== gang.id || p.id === gang.bossId || p.role === 'boss' || p.status !== 'active') continue;
    const order = p.orderId == null ? null : w.orders[p.orderId];
    const onJob = order && order.gangId === gang.id && order.assignedIds.includes(p.id) &&
      ['travelling','executing','waiting'].includes(order.state);
    const working = p.streetOrder != null || p.dest != null || onJob || staffWorking.has(p.id);
    // A resident with an old vehicle flag is still inside their premises.
    if (p.buildingId != null && !working) continue;
    if (working || p.inVehicle) deployed.set(p.id,p);
  }
  const count = deployed.size, groups: StreetRosterGroup[] = [];
  for (const teamId of new Set(gang.teamIds)) {
    const team = w.teams[teamId];
    if (!team || team.gangId !== gang.id) continue;
    const crew = [...new Set([team.lieutenantId,...team.memberIds])].map(id=>w.people[id])
      .filter(p=>p && p.gangId===gang.id && p.teamId===team.id && p.status!=='dead');
    const people = crew.filter(p=>deployed.has(p.id));
    if (!people.length) continue;
    groups.push({key:`team-${team.id}`,name:team.name,team,people,crewSize:crew.length});
    for (const p of people) deployed.delete(p.id);
  }
  for (const specialists of [true,false]) {
    const people = [...deployed.values()].filter(p=>['accountant','lawyer'].includes(p.role)===specialists)
      .sort((a,b)=>a.id-b.id);
    if (people.length) groups.push({key:specialists?'staff':'independent',name:specialists?'Specialists':'Independent hoods',
      team:null,people,crewSize:people.length});
  }
  return {count,groups};
}
