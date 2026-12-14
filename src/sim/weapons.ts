import { WEAPONS } from './constants';
import type { ID, Person, WeaponId, WorldState } from './types';
import { peopleList } from './entityLists';

export type Firearm = Exclude<WeaponId, 'explosives'>;
export type Loadout = ReadonlyMap<ID, Firearm>;
const BEST_FIRST: Firearm[] = ['twinPistols', 'tommy', 'rifle', 'shotgun', 'pistol'];
const FIREARM_SET: ReadonlySet<string> = new Set<string>(BEST_FIRST);
export const UNARMED = { name: 'Close combat', range: 2, damage: 10, accuracy: 0.65 };

function isFirearm(w: string | null | undefined): w is Firearm {
  return w != null && FIREARM_SET.has(w);
}

function cloneFirearmCounts(stock: Record<WeaponId, number>): Record<Firearm, number> {
  const safe = (n: number | undefined) => (Number.isFinite(n) ? Math.max(0, Math.floor(n!)) : 0);
  return {
    twinPistols: safe(stock.twinPistols),
    tommy: safe(stock.tommy),
    rifle: safe(stock.rifle),
    shotgun: safe(stock.shotgun),
    pistol: safe(stock.pistol),
  };
}

/** Issued equipment is separate from whether it is currently drawn. */
export function serviceWeapon(p: Pick<Person, 'role' | 'skills'>): Firearm | undefined {
  if (p.role === 'fbi') return 'tommy';
  if (p.role === 'police') return p.skills.firearms > 3.5 ? 'tommy' : 'pistol';
  return undefined;
}

/** One reservation per person per tick; stock stays in its existing crew/cache.
 * Rebuilt from saved state, without RNG or a new save-format requirement.
 *
 * Pass 1 (Explicit Choices):
 *  - `p.preferredWeapon === 'unarmed'` (or a building guard whose building policy is `'unarmed'`) stays unarmed.
 *  - `p.preferredWeapon` set to a specific `Firearm` pulls that weapon first from `team.weapons` (if in a team)
 *    and falls back to HQ Armory (`gang.weapons`).
 *  - Assigned building guards (`p.preferredWeapon == null`) whose building specifies a `Firearm` in
 *    `building.guardWeaponPolicy` pull that firearm from `gang.weapons`.
 *
 * Pass 2 (Auto Fallback):
 *  - Remaining unequipped members auto-equip from remaining `team.weapons` (for crew members) and
 *    `gang.weapons` (for HQ pool, building guards, Boss, and managers) in priority & firearms-skill order. */
export function allocateWeapons(w: WorldState, participants: readonly Person[] = peopleList(w)): Loadout {
  const result = new Map<ID, Firearm>();
  const remTeams = new Map<ID, Record<Firearm, number>>();
  const remGangs = new Map<ID, Record<Firearm, number>>();
  const teamMembers = new Map<ID, Person[]>();
  const gangCacheMembers = new Map<ID, Person[]>();
  const allEligible: Person[] = [];
  const unarmedIds = new Set<ID>();

  const getTeamStock = (teamId: ID): Record<Firearm, number> => {
    let counts = remTeams.get(teamId);
    if (!counts) {
      counts = cloneFirearmCounts(w.teams[teamId].weapons);
      remTeams.set(teamId, counts);
    }
    return counts;
  };
  const getGangStock = (gangId: ID): Record<Firearm, number> => {
    let counts = remGangs.get(gangId);
    if (!counts) {
      counts = cloneFirearmCounts(w.gangs[gangId].weapons);
      remGangs.set(gangId, counts);
    }
    return counts;
  };

  for (const p of participants) {
    if (p.status !== 'active') continue;
    if (p.role === 'police' || p.role === 'fbi') {
      result.set(p.id, serviceWeapon(p)!);
      continue;
    }
    const gang = p.gangId != null ? w.gangs[p.gangId] : null;
    if (!gang) continue;
    // "Not fighting men" (api.ts): the accountant and lawyer draw no gun.
    if (p.role === 'accountant' || p.role === 'lawyer') continue;
    const team = p.teamId != null ? w.teams[p.teamId] : null;
    // A stale or foreign crew reference never grants access to its equipment.
    if (
      p.teamId != null &&
      (!team || team.gangId !== gang.id || (team.lieutenantId !== p.id && !team.memberIds.includes(p.id)))
    ) {
      continue;
    }
    if (team) {
      getTeamStock(team.id);
      const list = teamMembers.get(team.id);
      if (list) list.push(p);
      else teamMembers.set(team.id, [p]);
    } else {
      getGangStock(gang.id);
      const list = gangCacheMembers.get(gang.id);
      if (list) list.push(p);
      else gangCacheMembers.set(gang.id, [p]);
    }
    getGangStock(gang.id);
    allEligible.push(p);
  }

  const priority = (p: Person) => (p.orderId != null && w.orders[p.orderId]?.opts.priority ? 1 : 0);
  const deployedBossOrEscort = (p: Person) =>
    p.role === 'boss' && (p.buildingId == null || p.streetOrder != null || p.dest != null || p.inVehicle || p.layingLow)
      ? 2
      : p.escortOfId != null
        ? 1
        : 0;
  const assignedGuard = (p: Person) => (p.assignedGuardBuildingId != null ? 1 : 0);
  const working = (p: Person) => (p.orderId != null || p.streetOrder != null ? 1 : 0);
  // Active street/crew/pool/guard fighters draw from HQ Armory ahead of an idle indoor Boss or shop manager;
  // deployed Boss/escorts and dedicated stationed guards retain top priority above.
  const cacheFighterRank = (p: Person) => {
    if (p.assignedGuardBuildingId != null) return 4;
    if (p.buildingId == null && (p.teamId != null || p.role === 'hood')) return 3;
    if (p.teamId != null) return 2;
    if (p.role === 'boss') return 1;
    return 0;
  };

  const comparePriority = (a: Person, b: Person) =>
    priority(b) - priority(a) ||
    deployedBossOrEscort(b) - deployedBossOrEscort(a) ||
    assignedGuard(b) - assignedGuard(a) ||
    working(b) - working(a) ||
    b.skills.firearms - a.skills.firearms ||
    a.id - b.id;

  const compareCachePriority = (a: Person, b: Person) =>
    priority(b) - priority(a) ||
    deployedBossOrEscort(b) - deployedBossOrEscort(a) ||
    assignedGuard(b) - assignedGuard(a) ||
    working(b) - working(a) ||
    cacheFighterRank(b) - cacheFighterRank(a) ||
    b.skills.firearms - a.skills.firearms ||
    a.id - b.id;

  // Pass 1A: Explicit per-person `preferredWeapon`.
  const explicitRequesters: Person[] = [];
  for (const p of allEligible) {
    if (p.preferredWeapon === 'unarmed') {
      unarmedIds.add(p.id);
    } else if (isFirearm(p.preferredWeapon)) {
      explicitRequesters.push(p);
    }
  }
  explicitRequesters.sort(comparePriority);
  for (const p of explicitRequesters) {
    const wanted = p.preferredWeapon as Firearm;
    if (p.teamId != null) {
      const tStock = getTeamStock(p.teamId);
      if (tStock[wanted] > 0) {
        tStock[wanted]--;
        result.set(p.id, wanted);
        continue;
      }
    }
    const gStock = getGangStock(p.gangId!);
    if (gStock[wanted] > 0) {
      gStock[wanted]--;
      result.set(p.id, wanted);
    }
  }

  // Pass 1B: Dedicated building guards following `building.guardWeaponPolicy` when `p.preferredWeapon == null`.
  const guardPolicyRequesters: { person: Person; policy: Firearm }[] = [];
  for (const p of allEligible) {
    if (result.has(p.id) || unarmedIds.has(p.id) || p.preferredWeapon != null) continue;
    if (p.assignedGuardBuildingId == null) continue;
    const b = w.buildings[p.assignedGuardBuildingId];
    const policy = b?.guardWeaponPolicy;
    if (policy === 'unarmed') {
      unarmedIds.add(p.id);
    } else if (isFirearm(policy)) {
      guardPolicyRequesters.push({ person: p, policy });
    }
  }
  guardPolicyRequesters.sort((a, b) => comparePriority(a.person, b.person));
  for (const { person, policy } of guardPolicyRequesters) {
    const gStock = getGangStock(person.gangId!);
    if (gStock[policy] > 0) {
      gStock[policy]--;
      result.set(person.id, policy);
    }
  }

  // Pass 2A: Auto-equip remaining Team members from remaining `team.weapons`.
  for (const [teamId, members] of teamMembers) {
    const remaining = members.filter((p) => !result.has(p.id) && !unarmedIds.has(p.id));
    if (!remaining.length) continue;
    remaining.sort(comparePriority);
    const stock = getTeamStock(teamId);
    let next = 0;
    for (const weapon of BEST_FIRST) {
      const available = stock[weapon];
      for (let i = 0; i < available && next < remaining.length; i++) {
        stock[weapon]--;
        result.set(remaining[next++].id, weapon);
      }
    }
  }

  // Pass 2B: Auto-equip remaining Crew fighters (in live play), HQ Pool, Building Guards,
  // Boss, and Managers from remaining `gang.weapons` (`HQ Armory`).
  if (w.phase !== 'planning') {
    for (const members of teamMembers.values()) {
      for (const p of members) {
        if (result.has(p.id) || unarmedIds.has(p.id) || p.gangId == null) continue;
        const list = gangCacheMembers.get(p.gangId);
        if (list) list.push(p);
        else gangCacheMembers.set(p.gangId, [p]);
      }
    }
  }
  for (const [gangId, members] of gangCacheMembers) {
    const remaining = members.filter((p) => !result.has(p.id) && !unarmedIds.has(p.id));
    if (!remaining.length) continue;
    remaining.sort(compareCachePriority);
    const stock = getGangStock(gangId);
    let next = 0;
    for (const weapon of BEST_FIRST) {
      const available = stock[weapon];
      for (let i = 0; i < available && next < remaining.length; i++) {
        stock[weapon]--;
        result.set(remaining[next++].id, weapon);
      }
    }
  }

  return result;
}

export function allocateGangWeapons(w: WorldState, gangId: ID): Loadout {
  if (!w.gangs[gangId]) return new Map();
  const members: Person[] = [];
  for (const p of peopleList(w)) {
    if (p.gangId === gangId && p.status === 'active') members.push(p);
  }
  return allocateWeapons(w, members);
}

export function attackProfile(loadout: Loadout, person: Person) {
  const weapon = loadout.get(person.id);
  return {
    weapon,
    spec: weapon ? WEAPONS[weapon] : UNARMED,
    skill: weapon ? person.skills.firearms : person.skills.fists,
  };
}
