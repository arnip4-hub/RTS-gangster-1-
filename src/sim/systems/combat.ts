import { notifyAiIncident } from '../ai';
import { recordBossTrauma } from '../ai/memory';
import { INCIDENT_HOSTILITY, provoke } from '../aiStance';
import { cityBlockAt } from '../cityLayout';
import { CELL } from '../constants';
import { inAmbushArea, isOnStreet, validAmbushTarget } from '../ambush';
import { clearDestination } from '../movement';
import { allocateWeapons, attackProfile, type Loadout } from '../weapons';
import { addMessage, appendGunfightWitnesses, recordCrime } from '../events';
import { completeAmbush, killPerson } from '../execution';
import { isProtectedByArmoredLimo, resolveArmoredLimoHit, stepOut } from '../transport';
export { isProtectedByArmoredLimo, resolveArmoredLimoHit };
import { pavementBeside } from '../vehicleNavigation';
import { campaignMinute, stampedMinute } from '../calendar';
import { fireRate, originalFireRoll } from '../fireRoll';
import { presentAttack } from '../presentationEvents';
import { Rng } from '../rng';
import type { CrimeRecord, ID, Person, WorldState } from '../types';
import { dist2 } from '../world';
import { blockClaimants } from '../territory';
import { peopleList } from '../entityLists';
import { onGangPayroll } from '../payrollMark';
import { tryCaseArrest } from '../policeCases';
import { hasWitnessLineOfSight } from '../witnessStatements';

/** Optional snapshot for isolated combat fixtures. The game reads live claims
 * on demand so extortion, sales and destruction take effect during the week. */
export type TerritoryIndex = readonly (readonly ID[])[];

interface Bucket {
  [key: number]: Person[];
}

function buildGrid(people: Person[], w: WorldState): Bucket {
  const grid: Bucket = {};
  for (const p of people) {
    const gx = Math.floor(p.pos.x / CELL);
    const gy = Math.floor(p.pos.y / CELL);
    const key = gy * (w.gridW + 4) + gx;
    (grid[key] ??= []).push(p);
  }
  return grid;
}

function neighbours(grid: Bucket, w: WorldState, p: Person): Person[] {
  const gx = Math.floor(p.pos.x / CELL);
  const gy = Math.floor(p.pos.y / CELL);
  const out: Person[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const key = (gy + dy) * (w.gridW + 4) + (gx + dx);
      const cell = grid[key];
      if (cell) for (const q of cell) if (q !== p) out.push(q);
    }
  }
  return out;
}

/** Everyone who can shoot or be shot at right now. */
export function combatants(w: WorldState): Person[] {
  const out: Person[] = [];
  for (const p of peopleList(w)) {
    if (p.gangId == null && p.role !== 'police' && p.role !== 'fbi') continue;
    if (p.status !== 'active' || p.burningEscape?.week===w.week || !isOnStreet(p, w)) continue;
    out.push(p);
  }
  return out;
}

/** How long a man shot at counts as under fire, in minutes. */
export const UNDER_FIRE_MINUTES = 30;
export const absoluteMinute = stampedMinute;

const ACTIVE_GUNMAN_WINDOW_MINUTES = 3;
const PROTECTED_LAW_ROLES = new Set<Person['role']>([
  'police', 'fbi', 'mayor', 'policeChief', 'judge', 'da', 'fbiHead',
]);

function isTargetingLawOrOfficial(w: WorldState, suspect: Person): boolean {
  const so = suspect.streetOrder;
  if (so && (so.type === 'kill' || so.type === 'assault') && so.targetPersonId != null) {
    const target = w.people[so.targetPersonId];
    if (target && target.status === 'active' && PROTECTED_LAW_ROLES.has(target.role)) return true;
  }
  if (suspect.orderId != null) {
    const ord = w.orders[suspect.orderId];
    if (
      ord &&
      (ord.state === 'executing' || ord.state === 'travelling') &&
      (ord.type === 'kill' || ord.type === 'driveBy' || ord.type === 'assault') &&
      ord.targetPersonId != null
    ) {
      const target = w.people[ord.targetPersonId];
      if (target && target.status === 'active' && PROTECTED_LAW_ROLES.has(target.role)) return true;
    }
  }
  return false;
}

function hasRecentGunfireCrime(w: WorldState, suspect: Person, loadout: Loadout): boolean {
  const now = campaignMinute(w);
  for (let i = w.crimes.length - 1; i >= 0; i--) {
    const c = w.crimes[i];
    if (c.perpetratorId !== suspect.id) continue;
    const stamp = c.lastShotAt ?? c.police?.openedAt ?? c.reportedAt;
    if (stamp == null || now - stamp > ACTIVE_GUNMAN_WINDOW_MINUTES) continue;
    if (
      c.kind === 'shootout' ||
      c.kind === SHOOTOUT_HOMICIDE ||
      c.kind === 'driveBy' ||
      c.kind === 'streetKill' ||
      (c.kind === 'kill' && loadout.has(suspect.id))
    ) {
      return true;
    }
  }
  return false;
}

/** True only when an armed gangster is actively shooting or attacking law enforcement / civic officials. */
export function isActiveArmedThreatToLaw(
  w: WorldState,
  officer: Person,
  suspect: Person,
  loadout: Loadout,
): boolean {
  if ((officer.role !== 'police' && officer.role !== 'fbi') || officer.status !== 'active') return false;
  if (suspect.gangId == null || suspect.status !== 'active' || !isOnStreet(suspect, w)) return false;
  if (!loadout.has(suspect.id)) return false;
  const officerUnderFire = (officer.underFireUntil ?? 0) > absoluteMinute(w);
  if (!officerUnderFire && (officer.bribedBy === suspect.gangId || onGangPayroll(officer, suspect.gangId))) {
    return false;
  }
  const { weapon, spec } = attackProfile(loadout, officer);
  if (!weapon) return false;
  if (dist2(officer.pos, suspect.pos) > spec.range * spec.range) return false;
  if (!hasWitnessLineOfSight(w, officer.pos, suspect.pos)) return false;
  return (
    hasRecentGunfireCrime(w, suspect, loadout) ||
    isTargetingLawOrOfficial(w, suspect)
  );
}

function dismountLawVehicleForGunfight(w: WorldState, officer: Person): void {
  if (!officer.inVehicle) return;
  const fleetKey = officer.emergencyResponse?.squadCarKey ?? officer.policeTask?.squadCarKey;
  const cruiser = (fleetKey ? w.policeFleet?.[fleetKey] : undefined)
    ?? Object.values(w.policeFleet ?? {}).find(
      c =>
        (c.driverId === officer.id || c.partnerId === officer.id) &&
        (c.state === 'responding' || c.state === 'patrolling' || c.state === 'returning'),
    );
  if (cruiser) {
    const curb = { ...officer.pos };
    cruiser.pos = curb;
    cruiser.state = 'parkedScene';
    const sidewalk = pavementBeside(w, curb);
    for (const riderId of [cruiser.driverId, cruiser.partnerId]) {
      if (riderId == null) continue;
      const rider = w.people[riderId];
      if (!rider || rider.status !== 'active') continue;
      rider.inVehicle = false;
      rider.buildingId = null;
      rider.pos = { ...sidewalk };
      clearDestination(rider);
      if (rider.emergencyResponse && rider.emergencyResponse.squadCarKey === cruiser.key) {
        rider.emergencyResponse.curbSpot = { ...curb };
        if (rider.emergencyResponse.stage === 'approaching') {
          rider.emergencyResponse.stage = 'working';
        }
      }
      if (rider.policeTask && rider.policeTask.squadCarKey === cruiser.key) {
        rider.policeTask.parkedCarPos = { ...curb };
      }
    }
    return;
  }
  officer.inVehicle = false;
  officer.buildingId = null;
  officer.pos = pavementBeside(w, officer.pos);
  clearDestination(officer);
}

function gangHostile(w: WorldState, a: Person, b: Person, territory: TerritoryIndex | undefined): boolean {
  if (a.gangId == null || b.gangId == null || a.gangId === b.gangId) return false;
  const ga = w.gangs[a.gangId];
  const gb = w.gangs[b.gangId];
  if (!ga || ga.eliminated || !gb || gb.eliminated) return false;
  if (a.orderId != null && w.orders[a.orderId]?.type === 'ambush' && w.orders[a.orderId].state === 'waiting') return false;
  // A hood on a priority job has somewhere to be. He will not start a fight,
  // though he will finish one if somebody shoots at him first (hit or not:
  // a miss leaves him unhurt, which is how he never answered).
  if (a.orderId != null && w.orders[a.orderId]?.opts.priority && a.hp >= 100 && !((a.underFireUntil ?? 0) > absoluteMinute(w))) return false;
  const level = ga.offered[b.gangId] ?? 'peace';
  if (level === 'war' || level === 'aggression') return true;
  if (a.assignedGuardBuildingId != null) {
    if ((a.underFireUntil ?? 0) > absoluteMinute(w)) return true;
    const guarded = w.buildings[a.assignedGuardBuildingId];
    if (guarded && b.orderId != null) {
      const ord = w.orders[b.orderId];
      if (
        ord &&
        ['raid', 'smashUp', 'torch', 'bomb', 'driveBy', 'assault', 'kill'].includes(ord.type) &&
        ord.targetBuildingIds.some(
          (bid) => bid === guarded.id || bid === guarded.frontId || bid === guarded.hidesId,
        )
      ) {
        return true;
      }
    }
  }
  if (level === 'ceasefire') {
    // Only intruders on our own streets are fair game.
    const blk = blockIndex(w, b.pos.x, b.pos.y);
    return blk != null && (territory ? territory[blk] ?? [] : blockClaimants(w, w.blocks[blk])).includes(a.gangId);
  }
  return false;
}

function blockIndex(w: WorldState, x: number, y: number): number | null {
  const gx = Math.floor(x / CELL);
  const gy = Math.floor(y / CELL);
  const blk = cityBlockAt(w, gx, gy);
  return blk ? blk.id : null;
}

function hasExplicitTask(w: WorldState, p: Person): boolean {
  if (p.streetOrder || p.assignedGuardBuildingId != null) return true;
  const order = p.orderId != null ? w.orders[p.orderId] : undefined;
  return !!order && (order.opts.priority || order.type === 'kill' || order.type === 'assault' || order.type === 'ambush');
}

/** Preserve an explicit job even if it completes before combat in this minute. */
export function capturePeaceFireExclusions(w: WorldState, loadout: Loadout): ReadonlySet<ID> {
  const excluded = new Set<ID>();
  for (const id of loadout.keys()) {
    const p = w.people[id];
    if (p?.role === 'hood' && p.skills.intelligence < 2.5 && hasExplicitTask(w, p)) excluded.add(id);
  }
  return excluded;
}

function peacefulTarget(w: WorldState, a: Person, nearby: Person[], range: number): Person | null {
  const gang = a.gangId != null ? w.gangs[a.gangId] : undefined;
  if (!gang) return null;
  let nearest: Person | null = null;
  let bestDistance = range * range;
  for (const b of nearby) {
    if (b.status !== 'active' || b.gangId == null || b.gangId === a.gangId) continue;
    if ((gang.offered[b.gangId] ?? 'peace') !== 'peace') continue;
    const d = dist2(a.pos, b.pos);
    if (d < bestDistance || (d === bestDistance && (!nearest || b.id < nearest.id))) {
      nearest = b;
      bestDistance = d;
    }
  }
  return nearest;
}

/** A stable optional-event draw derived from the saved random state. A failed
 * opportunity must not advance the main stream and change unrelated campaign
 * outcomes when no accidental shot actually happened. */
export function peaceFireOpportunity(
  rngState: number, week: number, minute: number, actorId: ID, probability: number,
): boolean {
  if (probability <= 0) return false;
  let key = rngState ^ Math.imul(week, 0x9e3779b1) ^ Math.imul(minute, 0x85ebca6b) ^ Math.imul(actorId, 0xc2b2ae35);
  key = Math.imul(key ^ (key >>> 16), 0x7feb352d);
  key = Math.imul(key ^ (key >>> 15), 0x846ca68b);
  return ((key ^ (key >>> 16)) >>> 0) / 0x100000000 < probability;
}


/** One gunfight file per shooter. Later shots from the same person within
 * this window join his file. A different killer, or a second victim of the
 * same killer, gets a separate Shootout and homicide. */
const GUNFIGHT_MERGE_M = 40;
const GUNFIGHT_MERGE_MINUTES = 15;
export const SHOOTOUT_HOMICIDE = 'Shootout and homicide';

function recentGunfight(w: WorldState, shooterId: ID, pos: { x: number; y: number },
  victimId?: ID): CrimeRecord | undefined {
  const now = campaignMinute(w);
  for (let i = w.crimes.length - 1; i >= 0; i--) {
    const c = w.crimes[i];
    if (c.perpetratorId !== shooterId || c.charge) continue;
    if (c.kind !== 'shootout' && c.kind !== SHOOTOUT_HOMICIDE) continue;
    // A file that already names a different victim cannot absorb another killing.
    if (victimId != null && c.victimId != null && c.victimId !== victimId) continue;
    const last = c.lastShotAt ?? c.police?.openedAt ?? c.reportedAt;
    if (last == null || now - last > GUNFIGHT_MERGE_MINUTES) continue;
    const scene = c.police?.pos;
    if (scene) {
      const dx = scene.x - pos.x, dy = scene.y - pos.y;
      if (dx * dx + dy * dy > GUNFIGHT_MERGE_M * GUNFIGHT_MERGE_M) continue;
    }
    return c;
  }
  return undefined;
}

/** First shot from this person opens his file. A later shot of his joins it.
 * A killing changes that file to Shootout and homicide. Another killer, or a
 * second victim, opens a new file. */
export function fileGunfight(w: WorldState, rng: Rng, shooter: Person, pos: { x: number; y: number },
  homicide: boolean, victimId?: ID): void {
  const existing = recentGunfight(w, shooter.id, pos, homicide ? victimId : undefined);
  if (existing) {
    existing.shots = (existing.shots ?? 1) + 1;
    existing.lastShotAt = campaignMinute(w);
    if (existing.police) existing.police.pos = pos;
    if (homicide) {
      existing.kind = SHOOTOUT_HOMICIDE;
      if (existing.victimId == null && victimId != null) existing.victimId = victimId;
    }
    appendGunfightWitnesses(w, rng, existing, {
      gangId: shooter.gangId!, perpetratorId: shooter.id, type: 'shootout', pos,
      ...(homicide && victimId != null ? { victimId } : {}),
    }, homicide ? 9 : 4);
    return;
  }
  const crime = recordCrime(w, rng, {
    gangId: shooter.gangId!, perpetratorId: shooter.id, type: 'shootout',
    pos, ...(homicide && victimId != null ? { victimId } : {}),
    severity: homicide ? 9 : 4,
  });
  crime.shots = 1;
  crime.lastShotAt = campaignMinute(w);
  if (homicide) crime.kind = SHOOTOUT_HOMICIDE;
}

/** Both deliberate combat and accidental fire use the same allocated weapon. */
function exchange(w: WorldState, rng: Rng, a: Person, b: Person, loadout: Loadout, shots = 1, peaceFire = false): void {
  // Witness variability must not consume draws from the rare peace-fire shot stream.
  const reportGunfight = (pos: Person['pos'], homicide: boolean, victimId?: ID) => {
    const witnessRng = peaceFire ? new Rng(rng.state ^ Math.imul(a.id, 0x9e3779b1) ^ campaignMinute(w)) : rng;
    fileGunfight(w, witnessRng, a, pos, homicide, victimId);
  };
  const lawShooter = a.gangId == null && (a.role === 'police' || a.role === 'fbi');
  const { weapon, spec, skill } = attackProfile(loadout, a);
  // Gunfire follows the original roll (fireRoll.ts): no hit points, a wound
  // class of 3 or 4 kills and anything less only staggers. Close combat keeps
  // the remake model until the original's move tables (0x465330) are traced.
  const shot = weapon ? originalFireRoll(rng, a, b, weapon, Math.sqrt(dist2(a.pos, b.pos)), shots) : null;
  const hit = shot ? shot.hit : rng.chance(Math.min(
    0.9,
    spec.accuracy * (0.45 + skill * 0.14) * (1 - (b.skills.stealth - 0.5) * 0.07),
  ));
  const wasUnderFire = (b.underFireUntil ?? 0) > absoluteMinute(w);
  presentAttack(w, a, b, weapon, hit);
  b.underFireUntil = absoluteMinute(w) + UNDER_FIRE_MINUTES;

  if (lawShooter) {
    const agencyLabel = a.role === 'fbi' ? 'FBI agents' : 'Police';
    const killerLabel = a.role === 'fbi' ? 'Federal agents' : 'the police';
    const playerTarget = b.gangId != null && !!w.gangs[b.gangId]?.isPlayer;
    if (hit) {
      if (weapon) {
        const rawDamage = shot ? 64 : spec.damage * rng.range(0.7, 1.25);
        const limoHit = resolveArmoredLimoHit(w, rng, b, rawDamage, Boolean(shot?.kills));
        if (limoHit.ricochet) {
          if (playerTarget) {
            addMessage(w, 'police', `${agencyLabel} gunfire ricochets off ${b.name}'s armored limousine!`, b.pos, b.id, 'gunshot', undefined, 'gunfight');
          }
          return;
        }
        if (limoHit.lethal) b.hp = 0;
        else if (limoHit.protectedByLimo || !shot) b.hp = Math.max(1, b.hp - limoHit.damage);
      } else {
        b.hp -= spec.damage * rng.range(0.7, 1.25);
      }
      if (b.hp <= 0) {
        killPerson(w, b, `gunned down by ${killerLabel}`, undefined, a.id);
        if (playerTarget) {
          addMessage(w, 'police', `${b.name} was shot dead by ${a.role === 'fbi' ? 'FBI agents' : 'police'} in a gunfight!`, b.pos, b.id, 'gunshot', undefined, 'gunfight');
        }
      } else {
        if (b.gangId != null && w.gangs[b.gangId]?.bossId === b.id) {
          recordBossTrauma(w, b.gangId, 10 * 1440);
        }
        if (playerTarget) {
          addMessage(w, 'police', `${agencyLabel} return fire — ${b.name} is hit!`, b.pos, b.id, 'gunshot', undefined, 'gunfight');
        }
      }
    } else if (!wasUnderFire && playerTarget) {
      addMessage(w, 'police', `${agencyLabel} open fire — ${b.name} is pinned down!`, b.pos, b.id, 'gunshot', undefined, 'gunfight');
    }
    return;
  }

  if (weapon && b.gangId != null && b.gangId !== a.gangId) {
    notifyAiIncident(w, {
      victimGangId: b.gangId,
      kind: 'gunfire',
      pos: b.pos,
      attackerGangId: a.gangId,
      attackerPersonId: a.id,
    }, rng);
  }
  const showCombatMsg =
    (a.gangId != null && !!w.gangs[a.gangId]?.isPlayer) ||
    (b.gangId != null && !!w.gangs[b.gangId]?.isPlayer);
  if (hit) {
    if (weapon) {
      const rawDamage = shot ? 64 : spec.damage * rng.range(0.7, 1.25);
      const limoHit = resolveArmoredLimoHit(w, rng, b, rawDamage, Boolean(shot?.kills));
      if (limoHit.ricochet) {
        reportGunfight(b.pos, false);
        if (showCombatMsg) {
          addMessage(w, 'combat', `Gunfire ricochets off ${b.name}'s armored limousine!`, b.pos, b.id, 'gunshot', undefined, 'gunfight');
        }
        return;
      }
      if (limoHit.lethal) b.hp = 0;
      else if (limoHit.protectedByLimo || !shot) b.hp = Math.max(1, b.hp - limoHit.damage);
    } else {
      b.hp -= spec.damage * rng.range(0.7, 1.25);
    }
    if (b.hp <= 0) {
      killPerson(w, b, `${weapon ? 'gunned down' : 'killed in close combat'} by ${w.gangs[a.gangId!]?.name ?? 'a rival'}`, a.gangId!, a.id);
      completeAmbush(w, a, b);
      if (weapon) reportGunfight(b.pos, true, b.id);
      else recordCrime(w, rng, {
        gangId: a.gangId!, perpetratorId: a.id, type: 'kill',
        pos: b.pos, victimId: b.id, severity: 9,
      });
      if (showCombatMsg) {
        addMessage(w, 'combat', `${b.name} was ${weapon ? 'shot dead' : 'killed in close combat'} in the street.`, b.pos, b.id, weapon ? 'gunshot' : undefined, undefined, 'gunfight');
      }
    } else {
      if (b.gangId != null && w.gangs[b.gangId]?.bossId === b.id) {
        recordBossTrauma(w, b.gangId, 10 * 1440);
      }
      if (weapon) reportGunfight(b.pos, false);
      if (showCombatMsg)
        addMessage(w, 'combat', weapon ? `Shots exchanged — ${b.name} is hit.` : `${b.name} was struck in close combat.`, b.pos, b.id, weapon ? 'gunshot' : undefined, undefined, 'gunfight');
    }
  } else {
    if (weapon) {
      reportGunfight(a.pos, false);
      if (!wasUnderFire && b.gangId != null && w.gangs[b.gangId]?.isPlayer) {
        addMessage(w, 'combat', `${b.name} is under gunfire in the street!`, b.pos, b.id, 'gunshot', undefined, 'gunfight');
      }
    } else recordCrime(w, rng, {
      gangId: a.gangId!, perpetratorId: a.id, type: 'assault',
      pos: a.pos, severity: 4,
    });
  }
}

/**
 * Gunfights and arrests. Runs every tick over a spatial grid so the cost stays
 * proportional to the number of people actually on the street.
 */
export function tickCombat(
  w: WorldState,
  rng: Rng,
  minutes: number,
  territory: TerritoryIndex | undefined,
  loadout: Loadout = allocateWeapons(w),
  peaceFireExclusions?: ReadonlySet<ID>,
): void {
  const actors = combatants(w);
  if (actors.length < 2) return;
  const grid = buildGrid(actors, w);

  for (const a of actors) {
    if (a.status !== 'active') continue;
    const nearby = neighbours(grid, w, a);
    const order = a.orderId == null ? null : w.orders[a.orderId];
    if (order?.type === 'ambush' && order.state === 'executing' && order.assignedIds.includes(a.id)) {
      // An explicit violent order is distinct from incidental diplomacy fire.
      // Priority avoids distractions on the way; it must not suppress the job.
      if (!inAmbushArea(w, order, a.pos)) continue;
      // Fists cannot reach the pavement from a car: an unarmed ambusher holds
      // the area on foot (the original's ambush), the car waiting for him.
      if (a.inVehicle && !attackProfile(loadout, a).weapon) { stepOut(w, a, pavementBeside(w, a.pos)); continue; }
      const range2 = attackProfile(loadout, a).spec.range ** 2;
      let target = order.ambushTargetId == null ? undefined : w.people[order.ambushTargetId];
      if (!validAmbushTarget(w, order, target)) {
        delete order.ambushTargetId;
        target = nearby.filter(p => validAmbushTarget(w, order, p) && dist2(a.pos, p.pos) <= range2)
          .sort((p, q) => dist2(a.pos, p.pos) - dist2(a.pos, q.pos) || p.id - q.id)[0];
      }
      if (target && dist2(a.pos, target.pos) <= range2) {
        order.ambushTargetId = target.id;
        clearDestination(a);
        // Deliberately firing on a treaty partner breaks that treaty. Known
        // arrows retain their existing weekly update rather than leaking intel.
        w.gangs[order.gangId].offered[target.gangId!] = 'war';
        // The victim's gang answers in kind, unless it is the player's: his
        // stance is his to set.
        // (An ambush is an attempt on their lives: it counts as a killing.)
        provoke(w, target.gangId, order.gangId, INCIDENT_HOSTILITY.kill);
        // An ambusher fires every tick, so the rate of fire scales each attempt.
        exchange(w, rng, a, target, loadout, fireRate(attackProfile(loadout, a).weapon));
      }
      continue;
    }
    let inBattle = false;
    if (a.role === 'police' || a.role === 'fbi') {
      const armedThreats = nearby
        .filter(b => b.status === 'active' && b.gangId != null && isActiveArmedThreatToLaw(w, a, b, loadout))
        .sort((p, q) => dist2(a.pos, p.pos) - dist2(a.pos, q.pos) || p.id - q.id);
      if (armedThreats.length > 0) {
        const gunman = armedThreats[0];
        inBattle = true;
        if (a.inVehicle) dismountLawVehicleForGunfight(w, a);
        if (!a.emergencyResponse && !a.policeTask) clearDestination(a);
        const { weapon } = attackProfile(loadout, a);
        if (rng.chance(Math.min(1, 0.35 * fireRate(weapon) * minutes))) {
          exchange(w, rng, a, gunman, loadout);
        }
        continue;
      }
      for (const b of nearby) {
        if (b.status !== 'active' || b.gangId == null) continue;
        // An RTS arrest needs an identified case and actual contact. General
        // heat, hostile opinion and FBI rank are not arrest authority.
        tryCaseArrest(w, rng, a, b);
      }
      continue;
    }

    for (const b of nearby) {
      if (b.status !== 'active') continue;

      // ---- gangster self-defense / explicit attack against law enforcement
      if (a.gangId != null && (b.role === 'police' || b.role === 'fbi')) {
        const { spec, weapon } = attackProfile(loadout, a);
        if (!weapon) continue;
        if (dist2(a.pos, b.pos) > spec.range * spec.range) continue;
        const explicitTarget =
          (a.streetOrder?.targetPersonId === b.id &&
            (a.streetOrder.type === 'kill' || a.streetOrder.type === 'assault')) ||
          (order?.targetPersonId === b.id &&
            (order.type === 'kill' || order.type === 'driveBy' || order.type === 'assault'));
        const underLawFire =
          (a.underFireUntil ?? 0) > absoluteMinute(w) && isActiveArmedThreatToLaw(w, b, a, loadout);
        if (!explicitTarget && !underLawFire) continue;
        if (!hasWitnessLineOfSight(w, a.pos, b.pos)) continue;
        inBattle = true;
        if (!rng.chance(0.09 * fireRate(weapon) * minutes)) continue;
        exchange(w, rng, a, b, loadout);
        break;
      }

      // ---- gang on gang
      if (!gangHostile(w, a, b, territory)) continue;
      const { spec, weapon } = attackProfile(loadout, a);
      const range = spec.range;
      if (dist2(a.pos, b.pos) > range * range) continue;
      inBattle = true;

      // Rate of fire: a chance per minute so short passes rarely end in death.
      if (!rng.chance(0.09 * fireRate(weapon) * minutes)) continue;

      exchange(w, rng, a, b, loadout);
      break; // one exchange per actor per tick
    }

    // Remake tuning: one rare opportunity per armed, low-Intelligence hood,
    // independent of crowd size. No second ordinary rate-of-fire roll.
    if (inBattle || a.role !== 'hood' || a.gangId == null || a.skills.intelligence >= 2.5 ||
        hasExplicitTask(w, a) || peaceFireExclusions?.has(a.id)) continue;
    const profile = attackProfile(loadout, a);
    if (!profile.weapon) continue;
    const target = peacefulTarget(w, a, nearby, profile.spec.range);
    if (!target) continue;
    const probability = Math.min(1, 0.0001 * Math.max(0, 2.5 - a.skills.intelligence) * Math.max(0, minutes));
    if (peaceFireOpportunity(rng.state, w.week, w.minute, a.id, probability)) exchange(w, rng, a, target, loadout, 1, true);
  }
}
