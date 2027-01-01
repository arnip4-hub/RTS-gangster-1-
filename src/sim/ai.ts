import { originalWeeklyStance, rollOriginalProfile, stanceOfHostility, startingHostility } from './aiStance';
import { cityBlockAt } from './cityLayout';
import { campaignMinute, FULL_DAY_MINUTES, hourOfDay } from './calendar';
import {
  assignedGuardsOfBuilding,
  assignGuardToBuilding,
  buyVehicle,
  buyWeapon,
  callWildcatStrike,
  cancelOrder,
  hireRecruit,
  issueStreetOrder,
  moveToTeam,
  issueOrder,
  promote,
  setBuildingGuardPolicy,
  setDiplomacy,
  setRunForOffice,
  settleWildcatStrike,
  setUnionEmbargo,
  bribeOfficial,
  bribePrice,
  employPoliceOfficer,
  toggleEvadeTax,
  transferToGuardRoster,
  transferVehicle,
  transferWeapon,
  unassignedGuardRoster,
  interrogatePrisoner,
  killPrisoner,
  repairBuilding,
  setTrading,
} from './api';
import { CELL, MAX_TEAMS, MAX_TEAM_SIZE, ORDERS, VEHICLES, WEAPONS } from './constants';
import { BUILDING_BY_ID } from './data/buildings';
import { blockAtPos } from './events';
import { nearestOffice, replaceLieutenant } from './execution';
import { isStorageSite } from './goodsStorage';
import {
  controlledUnionsOf,
  controllingUnionGangId,
  isBuildingOnStrike,
  isEligibleWildcatStrikeTarget,
  readyUnionForWildcatStrike,
  tradeUnions,
} from './laborUnions';
import {
  crewCanDriveBy,
  crewDriveBySeatCapacity,
  crewHasFirearm,
  crewWeaponLoadout,
  freeForDispatch,
} from './orderStaffing';
import { alight } from './transport';
import { buildingMapIntel, personMapPosition } from './mapIntel';
import type { Rng } from './rng';
import { campaignWeeklyCost, canRunForOffice, electionBlocksRequired } from './systems/politics';
import { managerSkillScoreForType, slumRacketMultiplier } from './systems/economy';
import { originalElectionPoll } from './originalElection';
import type { Block, Building, Gang, ID, OrderType, Person, Team, Vec2, WorldState } from './types';
import {
  allBuildings,
  buildingDoor,
  buildingsOfBlock,
  dist,
  gangManpower,
  gangMembers,
  ownedBuildings,
  powerRating,
  teamsOf,
  territoryCount,
  withBuildingIndex,
} from './world';
import { peopleList } from './entityLists';
import { quitGangPayroll } from './payrollMark';
import { actOnAuditFindings, manageAccountantAudits, manageStaffVehicles } from './ai/auditsAndStaff';
import {
  activeVendettas,
  establishTruce,
  evaluateHonestAttribution,
  findEncroachedTurfBlock,
  hasActiveTruce,
  issueTurfUltimatumOffer,
  maybeSendAiTruceOffer,
  pendingOffersBetween,
  ULTIMATUM_TRUCE_MINUTES,
} from './ai/diplomacyWarfare';
import { gangDoctrine, type LiveJob } from './ai/doctrines';
import {
  canAffordPayrollExpansion,
  estimateOwnedBuildingWeeklyProfit,
  evaluateGangFinances,
  isCrewOperational,
  ratchetVentureEscrow,
  rebalanceSolvency,
  releaseVentureEscrowForEmergency,
} from './ai/cfo';
import { evaluateVisibleKingpin, isUnderTrauma } from './ai/memory';
import {
  advanceGangVenture,
  evaluateHonestCityMarket,
  syncActiveVenture,
  unscoutedVentureBlocks,
} from './ai/venturePlanner';
import {
  buildHostageAndKidnapCrewJobs,
  manageAiCaptives,
  maybeTraceCaptiveViaSnitch,
  stampAiKidnapCooldown,
} from './ai/hostageWarfare';
import { buildLegalCrewJobs, lawyerIdleForVisit, manageLegalWarfare } from './ai/legalWarfare';
import {
  manageFreight,
  pickFreightCorridorAmbush,
  sabotageDoctrineOrderBias,
  scoreRivalSabotageTarget,
} from './ai/supplyChain';

/** Blocks within `radius` of anywhere the gang already has a presence. */
function homeBlocks(w: WorldState, gang: Gang, radius: number): Block[] {
  const seeds = new Set<number>();
  for (const b of allBuildings(w)) {
    if (b.ownerGangId === gang.id || b.protection?.gangId === gang.id) seeds.add(b.blockId);
  }
  if (!seeds.size) {
    const office = nearestOffice(w, gang.id, w.blocks[0].center);
    if (office) seeds.add(office.blockId);
  }
  const out = new Map<number, Block>();
  for (const id of seeds) {
    const s = w.blocks[id];
    if (!s) continue;
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const gx = s.gx + dx;
        const gy = s.gy + dy;
        if (gx < 0 || gy < 0 || gx >= w.gridW || gy >= w.gridH) continue;
        const blk = cityBlockAt(w, gx, gy);
        if (blk) out.set(blk.id, blk);
      }
    }
  }
  return [...out.values()];
}

function aggression(gang: Gang, w?: WorldState): number {
  if (w && isUnderTrauma(w, gang)) return 0.22;
  return gang.personality === 'aggressive' ? 1 : gang.personality === 'normal' ? 0.55 : 0.2;
}

/** Revisit a rival's free crews every half hour of continuous city time. The
 * gang id spreads the work over different minutes instead of one large tick. */
export const LIVE_AI_INTERVAL = 30;

/** Minimum game minutes between immediate event-driven emergency crew dispatches per AI gang. */
export const AI_REACTION_COOLDOWN_MINUTES = 18;

export type AiTimePhase = 'day' | 'night' | 'transition';

/** Classify the 24-hour clock into daytime commercial hours (`07:00-19:00`) vs covert nocturnal hours (`20:00-05:00`). */
export function aiTimePhase(w: WorldState): AiTimePhase {
  const hour = hourOfDay(w.minute);
  if (hour >= 7 && hour < 19) return 'day';
  if (hour >= 20 || hour < 5) return 'night';
  return 'transition';
}

/** Score modifier shifting AI crews toward scouting/extortion/business by day and covert heavy attacks after dark. */
export function aiDayNightOrderBias(type: OrderType, phase: AiTimePhase): number {
  if (phase === 'day') {
    switch (type) {
      case 'explore': return 38;
      case 'extort': return 36;
      case 'collectProtection': return 32;
      case 'recruit': return 30;
      case 'buyPremises':
      case 'setUpBusiness': return 28;
      case 'guardBusiness': return 22;
      case 'patrol': return 18;
      case 'pressureWitness': return 18;
      case 'bribe': return 16;
      case 'torch':
      case 'bomb':
      case 'smashUp':
      case 'driveBy':
      case 'raid':
      case 'hijack':
      case 'kidnap':
      case 'kill': return -58;
      default: return 0;
    }
  }
  if (phase === 'night') {
    switch (type) {
      case 'torch': return 52;
      case 'bomb': return 56;
      case 'driveBy': return 48;
      case 'hijack': return 50;
      case 'raid': return 46;
      case 'kill': return 45;
      case 'smashUp': return 44;
      case 'kidnap': return 42;
      case 'pressureWitness': return 34;
      case 'bribe': return -10;
      case 'explore': return -28;
      case 'extort':
      case 'collectProtection': return -42;
      case 'recruit': return -25;
      default: return 0;
    }
  }
  return 0;
}

export interface AiIncidentEvent {
  victimGangId: ID;
  kind: 'buildingAttack' | 'hijack' | 'gunfire';
  pos: Vec2;
  buildingId?: ID | null;
  attackerGangId?: ID | null;
  attackerPersonId?: ID | null;
  excludeVictimId?: ID;
}

/**
 * Immediate event-driven reaction when an AI gang's premises, protected shop,
 * freight truck, or street crew comes under attack — without waiting for the
 * 30-minute `LIVE_AI_INTERVAL`. Respects `AI_REACTION_COOLDOWN_MINUTES` and
 * only preempts idle, waiting, or low-priority `explore`/`patrol` crews.
 */
export function notifyAiIncident(w: WorldState, event: AiIncidentEvent, rng?: Rng): boolean {
  void rng;
  if (w.phase !== 'week' || w.settlementStage != null) return false;
  const gang = w.gangs[event.victimGangId];
  if (!gang || gang.eliminated || gang.isPlayer) return false;
  const now = campaignMinute(w);
  if (gang.aiLastReactionAt != null && now - gang.aiLastReactionAt < AI_REACTION_COOLDOWN_MINUTES) {
    return false;
  }

  // Honest attribution check: an unwitnessed street attack far from `gang`'s turf/witnesses
  // cannot trigger an omniscient counter-dispatch!
  const rawAttacker = event.attackerPersonId != null ? w.people[event.attackerPersonId] : null;
  const attr =
    rawAttacker && rawAttacker.gangId != null && rawAttacker.gangId !== gang.id
      ? evaluateHonestAttribution(w, gang, rawAttacker.gangId, event.pos, rawAttacker.id, event.excludeVictimId)
      : { attributed: false as const, knownKillerId: undefined };
  if (event.kind === 'gunfire' && event.buildingId == null && !attr.attributed) {
    return false;
  }

  const firearmKinds = ['tommy', 'shotgun', 'rifle', 'twinPistols', 'pistol'] as const;
  const eligibleTeams: Team[] = [];
  for (const team of teamsOf(w, gang)) {
    const lt = w.people[team.lieutenantId];
    if (!lt || lt.status !== 'active') continue;
    const rosterIds = [team.lieutenantId, ...team.memberIds];
    if (rosterIds.some(id => w.people[id]?.streetOrder || w.people[id]?.resumeOrderId != null)) continue;
    const activeOrders = team.orderIds
      .map(id => w.orders[id])
      .filter(o => o && openOrder(o.state));
    // Never abort active high-value raids, kidnappings, assaults, heists, or deliveries.
    const preemptible = activeOrders.every(
      o => o.state === 'waiting' || o.type === 'explore' || o.type === 'patrol',
    );
    if (!preemptible) continue;

    let armed = crewHasFirearm(team) || crewWeaponLoadout(w, team).size > 0;
    if (!armed) {
      for (const wk of firearmKinds) {
        if ((gang.weapons[wk] ?? 0) > 0 && transferWeapon(w, gang.id, wk, team.id, true).ok) {
          armed = true;
          break;
        }
      }
    }
    if (!armed) continue;
    eligibleTeams.push(team);
  }

  if (!eligibleTeams.length) return false;
  eligibleTeams.sort(
    (a, b) =>
      dist(w.people[a.lieutenantId].pos, event.pos) - dist(w.people[b.lieutenantId].pos, event.pos) ||
      a.id - b.id,
  );
  const chosen = eligibleTeams[0];

  // Cancel any low-priority scout/patrol/waiting orders on the responding crew.
  for (const oid of [...chosen.orderIds]) {
    const o = w.orders[oid];
    if (o && openOrder(o.state)) cancelOrder(w, o.id);
  }
  chosen.timeUsed = 0;

  // Equip an available HQ car onto the responding crew when faster than walking.
  const hasCrewCar = (chosen.vehicles.speedster ?? 0) + (chosen.vehicles.coupe ?? 0) > 0;
  if (!hasCrewCar && dist(w.people[chosen.lieutenantId].pos, event.pos) > 150) {
    for (const vk of ['speedster', 'coupe'] as const) {
      if ((gang.vehicles[vk] ?? 0) > 0 && transferVehicle(w, gang.id, vk, chosen.id, true).ok) {
        break;
      }
    }
  }

  const activeMemberIds = [chosen.lieutenantId, ...chosen.memberIds].filter((id) => {
    const p = w.people[id];
    return !!p && p.status === 'active' && p.gangId === gang.id && p.buildingId == null;
  });
  if (!activeMemberIds.length) return false;

  const attacker = attr.knownKillerId != null ? w.people[attr.knownKillerId] : null;
  const sightRadius = aiTimePhase(w) === 'night' ? 42 : 75;
  const attackerSeen =
    !!attacker &&
    attacker.status === 'active' &&
    attacker.gangId !== gang.id &&
    gangMembers(w, gang).some(
      (m) =>
        m.status === 'active' &&
        m.id !== event.excludeVictimId &&
        m.buildingId == null &&
        dist(m.pos, attacker.pos) <= sightRadius,
    );

  const site = event.buildingId != null ? w.buildings[event.buildingId] : null;
  const targetPos = site ? buildingDoor(w, site) : event.pos;

  let dispatched = false;
  if (attackerSeen && attacker) {
    dispatched = issueStreetOrder(w, gang.id, activeMemberIds, 'kill', attacker.id, null).ok;
    if (dispatched) {
      for (const id of activeMemberIds) {
        const m = w.people[id];
        if (m?.streetOrder?.type === 'kill') m.streetOrder.untilMinute = w.minute + 120;
      }
    }
  }
  if (!dispatched && site && site.ownerGangId === gang.id && site.state !== 'destroyed') {
    const res = issueOrder(w, gang.id, {
      teamId: chosen.id,
      type: 'guardBusiness',
      buildingIds: [site.id],
      opts: { manpower: Math.min(activeMemberIds.length, ORDERS.guardBusiness.maxManpower), priority: true },
    });
    if (res.ok) {
      w.orders[chosen.orderIds.at(-1)!].aiGuardUntil = now + 180;
      dispatched = true;
    }
  }
  if (!dispatched) {
    const blkId = site?.blockId ?? blockAtPos(w, targetPos);
    if (blkId != null && w.blocks[blkId]) {
      const res = issueOrder(w, gang.id, {
        teamId: chosen.id,
        type: 'patrol',
        blockIds: [blkId],
        opts: { manpower: Math.min(activeMemberIds.length, ORDERS.patrol.maxManpower), priority: true },
      });
      if (res.ok) {
        w.orders[chosen.orderIds.at(-1)!].aiGuardUntil = now + 180;
        dispatched = true;
      }
    }
  }
  if (!dispatched) {
    dispatched = issueStreetOrder(w, gang.id, activeMemberIds, 'guard', null, targetPos).ok;
    if (dispatched) {
      for (const id of activeMemberIds) {
        const m = w.people[id];
        if (m?.streetOrder?.type === 'guard') m.streetOrder.untilMinute = w.minute + 105;
      }
    }
  }
  if (!dispatched) return false;

  gang.aiLastReactionAt = now;
  if (site) {
    gang.aiGoal = {
      kind: 'defend',
      chosenAt: now,
      until: now + LIVE_GOAL_MINUTES,
      targetBuildingId: site.id,
      acted: true,
    };
  }
  return true;
}

export function liveAiDue(minute: number, gangId: ID): boolean {
  return minute % LIVE_AI_INTERVAL === (gangId * 5) % LIVE_AI_INTERVAL;
}

const openOrder = (state: string) =>
  state === 'queued' || state === 'travelling' || state === 'waiting' || state === 'executing';

function idleCrew(w: WorldState, team: Team): boolean {
  const lieutenant = w.people[team.lieutenantId];
  if (!lieutenant || (lieutenant.status !== 'active' && lieutenant.status !== 'beaten')) return false;
  if (team.orderIds.some(id => w.orders[id] && openOrder(w.orders[id].state))) return false;
  return ![team.lieutenantId, ...team.memberIds].some(id => w.people[id]?.streetOrder || w.people[id]?.resumeOrderId != null);
}

const LIVE_GOAL_MINUTES = 6 * 60;
const LAW_SIGHT_RADIUS = CELL * 3;

/**
 * Trigger `layLow` ONLY when active pursuing/investigating law enforcement is near
 * HQ, an illicit centre-lot site, or a street crew member carrying heat — never
 * because a routine beat cop walked past one of 30 protected legal shops.
 */
function observedLaw(w: WorldState, gang: Gang): Person[] {
  const sensitiveSites = ownedBuildings(w, gang.id)
    .filter((b) => b.state !== 'destroyed' && (b.isHQ || b.cls === 'illegal'))
    .map((b) => w.lots[b.lotId].center);
  const hotCrewPositions = gangMembers(w, gang)
    .filter((p) => {
      if (p.status !== 'active' || p.buildingId != null) return false;
      if (p.wanted > 0) return true;
      return w.crimes.some(
        (c) =>
          c.reported &&
          c.police?.stage !== 'closed' &&
          (c.police?.suspectId === p.id || c.police?.stage === 'wanted' && c.gangId === gang.id),
      );
    })
    .map((p) => p.pos);
  if (!sensitiveSites.length && !hotCrewPositions.length) return [];

  return [...w.policeIds, ...w.fbiIds]
    .map((id) => w.people[id])
    .filter((p): p is Person => {
      if (!p || p.status !== 'active' || p.buildingId != null) return false;
      const activePursuit =
        (p.emergencyResponse?.kind === 'police' && p.emergencyResponse.stage !== 'returning') ||
        (!!p.fbiAssignment && p.fbiAssignment.phase !== 'travelling') ||
        (!!p.policeTask && p.policeTask.phase !== 'returning' && (p.policeTask.kind === 'arrest' || p.policeTask.kind === 'surveillance'));
      if (!activePursuit) return false;
      return (
        sensitiveSites.some((pos) => dist(pos, p.pos) <= CELL * 1.8) ||
        hotCrewPositions.some((pos) => dist(pos, p.pos) <= CELL * 2)
      );
    });
}

/** A rival learns of a reported attack or visible damage to one of its sites.
 * A perpetrator's identity is usable for retaliation only if already known. */
function recentThreat(w: WorldState, gang: Gang) {
  for (let i = w.crimes.length - 1; i >= 0; i--) {
    const crime = w.crimes[i];
    if (crime.leadOnly || crime.week !== w.week || crime.gangId === gang.id || crime.id <= (gang.aiLastThreatId ?? 0) ||
      crime.buildingId == null) continue;
    const site = w.buildings[crime.buildingId];
    const visibleDamage = (site?.state === 'damaged' || site?.state === 'destroyed') &&
      ['smashUp', 'torch', 'bomb', 'raid', 'hijack'].includes(crime.kind);
    if (site && (site.ownerGangId === gang.id || site.protection?.gangId === gang.id) &&
      (crime.reported || visibleDamage)) return crime;
  }
  return null;
}

const DESTRUCTIVE_RIVAL_ORDERS: ReadonlySet<OrderType> = new Set([
  'smashUp', 'driveBy', 'torch', 'bomb', 'raid', 'hijack', 'kill', 'kidnap',
]);

function uncollectedProtectionSites(w: WorldState, gangId: ID): Building[] {
  const out: Building[] = [];
  for (const b of allBuildings(w)) {
    if (b.state !== 'trading' || b.protection?.gangId !== gangId || b.protection.refusing) continue;
    if (b.protection.collectedWeek !== w.week) out.push(b);
  }
  return out;
}

function liveGoal(w: WorldState, gang: Gang, law: Person[]): NonNullable<Gang['aiGoal']> {
  const now = campaignMinute(w);
  const threat = recentThreat(w, gang);
  const uncollected = uncollectedProtectionSites(w, gang.id).length;
  const dayOfWeek = Math.floor(w.minute / FULL_DAY_MINUTES);
  if (law.length && (gang.aiGoal?.kind !== 'layLow' || now >= gang.aiGoal.until)) {
    gang.aiGoal = { kind: 'layLow', chosenAt: now, until: now + 2 * 60 };
  } else if (gang.aiGoal?.kind === 'layLow' && now < gang.aiGoal.until) {
    return gang.aiGoal;
  } else if (threat && (!gang.aiGoal || now - gang.aiGoal.chosenAt >= LIVE_AI_INTERVAL)) {
    gang.aiLastThreatId = threat.id;
    const knownAttacker = gang.knownPeople.includes(threat.perpetratorId) &&
      w.gangs[threat.gangId] && !w.gangs[threat.gangId].eliminated && threat.gangId !== gang.id;
    gang.aiGoal = {
      kind: gang.personality === 'aggressive' && knownAttacker ? 'retaliate' : 'defend',
      chosenAt: now, until: now + LIVE_GOAL_MINUTES, targetBuildingId: threat.buildingId!,
      ...(knownAttacker ? { targetGangId: threat.gangId } : {}),
    };
  } else if (gang.aiGoal?.kind === 'expand' && now < gang.aiGoal.until && (uncollected >= 6 || (dayOfWeek >= 4 && uncollected >= 3))) {
    gang.aiGoal = { kind: 'income', chosenAt: now, until: gang.aiGoal.until };
  } else if (!gang.aiGoal || now >= gang.aiGoal.until) {
    const needsCash = gang.cash < gangManpower(w, gang) * 250 + 2000;
    const needsCollection = uncollected >= 5 || (dayOfWeek >= 3 && uncollected >= 2);
    const incomeCycle = (Math.floor(now / LIVE_GOAL_MINUTES) + gang.id) % (gang.personality === 'passive' ? 2 : 3) === 0;
    gang.aiGoal = {
      kind: needsCash || needsCollection || incomeCycle ? 'income' : 'expand',
      chosenAt: now,
      until: now + LIVE_GOAL_MINUTES,
    };
  }
  return gang.aiGoal;
}

/** One scored job for each genuinely idle crew. The planner sees its own
 * assets, mapped fronts and reported attacks, never the player's live orders. */
export function planIdleCrews(w: WorldState, gang: Gang, autopilot = false, rng?: Rng): void {
  if (w.phase !== 'week' || w.settlementStage != null || (gang.isPlayer && !autopilot) || gang.eliminated) return;
  withBuildingIndex(w, () => planIdleCrewsIndexed(w, gang, autopilot, rng));
}

function planIdleCrewsIndexed(w: WorldState, gang: Gang, _autopilot = false, rng?: Rng): void {
  const law = observedLaw(w, gang);
  const goal = liveGoal(w, gang, law);
  const timePhase = aiTimePhase(w);
  const now = campaignMinute(w);

  // Specialist, venture sync & snitch intelligence run even when all street crews are busy or detained.
  syncActiveVenture(w, gang);
  actOnAuditFindings(w, gang);
  manageStaffVehicles(w, gang);
  manageLegalWarfare(w, rng, gang, false);
  manageAccountantAudits(w, gang);
  maybeTraceCaptiveViaSnitch(w, rng, gang);

  const fin = evaluateGangFinances(w, gang);
  const myOwned = ownedBuildings(w, gang.id);
  const hasEstablishedIllicitVenue = myOwned.some(
    (b) => !b.isHQ && b.cls === 'illegal' && b.state === 'trading' && b.fbiClosedWeek == null,
  );

  // Reassign free street hoods stranded on a crew whose Lieutenant is dead, jailed, or kidnapped
  // (or balance an empty newly promoted crew) so active crews have muscle for rescues and openings.
  const operationalTeams = teamsOf(w, gang).filter((t) => {
    const lt = w.people[t.lieutenantId];
    return !!lt && lt.status !== 'dead' && lt.status !== 'jailed' && lt.status !== 'kidnapped';
  });
  if (operationalTeams.length > 0) {
    for (const t of teamsOf(w, gang)) {
      const lt = w.people[t.lieutenantId];
      const incap = !lt || lt.status === 'dead' || lt.status === 'jailed' || lt.status === 'kidnapped';
      if (!incap) continue;
      for (const mid of [...t.memberIds]) {
        const mp = w.people[mid];
        if (!mp || mp.status !== 'active' || mp.role !== 'hood' || mp.buildingId != null || !freeForDispatch(w, mp)) {
          continue;
        }
        const dest = operationalTeams
          .filter((ot) => ot.memberIds.length < MAX_TEAM_SIZE - 1)
          .sort((a, b) => a.memberIds.length - b.memberIds.length || a.id - b.id)[0];
        if (!dest) break;
        if (mp.vehicleKey) alight(w, mp);
        moveToTeam(w, gang.id, mid, dest.id);
      }
    }
    for (let pass = 0; pass < 2; pass++) {
      const idleOps = operationalTeams.filter((t) => idleCrew(w, t));
      if (idleOps.length < 2) break;
      idleOps.sort((a, b) => a.memberIds.length - b.memberIds.length || a.id - b.id);
      const smallest = idleOps[0];
      const largest = idleOps[idleOps.length - 1];
      if (smallest.memberIds.length > 0 || largest.memberIds.length < 2) break;
      const donor = largest.memberIds.map((id) => w.people[id]).find(freeHoodForReassignment);
      if (!donor || !moveToTeam(w, gang.id, donor.id, smallest.id).ok) break;
    }
  }

  const teams = teamsOf(w, gang).filter(team => idleCrew(w, team));
  if (!teams.length) return;
  const maxCrewSize = Math.max(...teams.map(t => t.memberIds.length + 1));

  const near = homeBlocks(w, gang, 3);
  const sites = near.flatMap(block => buildingsOfBlock(w, block));
  const ordered = new Map<string, Set<ID>>();
  const explored = new Set<ID>();
  for (const order of Object.values(w.orders)) {
    if (order.gangId !== gang.id || order.isStreetOrder || order.state === 'cancelled') continue;
    let used = ordered.get(order.type);
    if (!used) ordered.set(order.type, used = new Set());
    for (const id of order.targetBuildingIds) used.add(id);
    if (order.type === 'explore') for (const id of order.targetBlockIds) explored.add(id);
  }

  const doctrine = gangDoctrine(w, gang);
  // Check whether any peaceful rival has encroached onto a stronghold block (>= 2 holdings):
  // issue a 24-hour turf ultimatum rather than silently attacking or ignoring it.
  if (gang.personality !== 'passive') {
    for (const other of Object.values(w.gangs)) {
      if (other.id === gang.id || other.eliminated) continue;
      if (hasActiveTruce(w, gang.id, other.id)) continue;
      if (pendingOffersBetween(w, gang.id, other.id).length > 0) continue;
      const cur = gang.offered[other.id] ?? 'peace';
      const theirStance = gang.known[other.id] ?? 'peace';
      if ((cur === 'peace' || cur === 'ceasefire') && theirStance !== 'war' && theirStance !== 'aggression') {
        const encroached = findEncroachedTurfBlock(w, gang, other.id);
        if (encroached) {
          issueTurfUltimatumOffer(w, gang.id, other.id, encroached.blockId);
        }
      }
    }
  }

  // Hostile/rival targets eligible for covert night raids, arson, bombings, hijackings, and hits.
  const hostileRivals = new Set<ID>(
    Object.values(w.gangs)
      .filter((other) => {
        if (other.id === gang.id || other.eliminated) return false;
        if (hasActiveTruce(w, gang.id, other.id)) return false;
        if (pendingOffersBetween(w, gang.id, other.id).some((o) => o.kind === 'ultimatum')) return false;
        if (activeVendettas(w, gang, other.id).length > 0) return true;
        const stance = gang.offered[other.id] ?? 'peace';
        if (stance === 'war' || stance === 'aggression' || goal.targetGangId === other.id) return true;
        if (
          timePhase === 'night' &&
          (w.week >= 3 || hasEstablishedIllicitVenue) &&
          (gang.personality === 'aggressive' || doctrine === 'enforcer' || gang.personality === 'normal') &&
          stance === 'ceasefire'
        ) {
          return true;
        }
        return false;
      })
      .map((other) => other.id),
  );
  const hasBloodVendetta = [...hostileRivals].some((rid) =>
    activeVendettas(w, gang, rid).some((v) => v.reason === 'killedLieutenant' || v.reason === 'brokenTruce'),
  );
  const nightCooldown = hasBloodVendetta
    ? 240
    : doctrine === 'enforcer'
      ? 360
      : gang.personality === 'aggressive'
        ? 420
        : 660;
  const nightStrikeReady =
    (goal.kind === 'retaliate' && !goal.acted) ||
    gang.aiLastNightAttackAt == null ||
    now - gang.aiLastNightAttackAt >= nightCooldown;
  const hasStorage = myOwned.some(
    (b) => b.state === 'trading' && isStorageSite(b),
  );
  const homeOffice = nearestOffice(w, gang.id, w.blocks[0]?.center ?? { x: 0, y: 0 });
  const hasOffice = homeOffice != null;
  const totalExplosives =
    (gang.weapons.explosives ?? 0) +
    teamsOf(w, gang).reduce((sum, t) => sum + (t.weapons.explosives ?? 0), 0);
  const wantsRecruits = gangManpower(w, gang) < gang.teamIds.length * 4 + 3 && gang.cash > 2500;

  const jobs: LiveJob[] = [
    ...buildLegalCrewJobs(w, gang, maxCrewSize, timePhase, nightStrikeReady),
    ...buildHostageAndKidnapCrewJobs(
      w,
      gang,
      maxCrewSize,
      timePhase,
      nightStrikeReady,
      hostileRivals,
      ordered,
      explored,
    ),
  ];
  // Re-staff any owned trading business left without a manager (e.g. after sacking a skimmer).
  if (maxCrewSize >= 2) {
    for (const b of myOwned) {
      if (
        !b.isHQ &&
        b.cls !== 'empty' &&
        b.state === 'trading' &&
        b.fbiClosedWeek == null &&
        b.managerId == null &&
        !ordered.get('runBusiness')?.has(b.id)
      ) {
        jobs.push({
          input: { teamId: -1, type: 'runBusiness', buildingIds: [b.id], opts: { manpower: 2 } },
          siteId: b.id,
          blockId: b.blockId,
          base: 142,
        });
      }
    }
  }

  // Batch uncollected protected rackets into multi-stop street collection runs (up to 4 nearby stops per crew).
  const dueCollections = uncollectedProtectionSites(w, gang.id)
    .filter(b => !ordered.get('collectProtection')?.has(b.id));
  const dayOfWeek = Math.floor(w.minute / FULL_DAY_MINUTES);
  const singleCrewSavingPriority =
    teams.length === 1 &&
    dueCollections.length > 6 &&
    timePhase === 'day' &&
    dayOfWeek <= 5 &&
    gang.activeVenture != null;
  if (dueCollections.length) {
    const remaining = [...dueCollections];
    while (remaining.length) {
      const seedSite = remaining.shift()!;
      const seedBlock = w.blocks[seedSite.blockId];
      const batch: Building[] = [seedSite];
      for (let i = 0; i < remaining.length && batch.length < 4; ) {
        const blk = w.blocks[remaining[i].blockId];
        if (seedBlock && blk && Math.abs(seedBlock.gx - blk.gx) + Math.abs(seedBlock.gy - blk.gy) <= 2) {
          batch.push(remaining.splice(i, 1)[0]);
        } else {
          i++;
        }
      }
      const collectionBase =
        (timePhase === 'day' ? 142 : 96) +
        (goal.kind === 'income' ? 24 : 0) +
        (singleCrewSavingPriority ? 58 : 0) +
        Math.min(28, batch.length * 6 + dueCollections.length * 2);
      jobs.push({
        input: { teamId: -1, type: 'collectProtection', buildingIds: batch.map(x => x.id), opts: { manpower: 1 } },
        siteId: seedSite.id,
        blockId: seedSite.blockId,
        base: collectionBase,
      });
    }
  }

  // Tactical MO CounterAdaptation:
  // 1. Repeated Arson/Bombing/Raids (`premisesAttacked >= 1`) or Trauma -> station armed guards at top-profit illicit venue/HQ!
  const minCrewSize = Math.min(...teams.map((t) => t.memberIds.length + 1));
  const guardPatrolManpower = minCrewSize >= 2 ? 2 : 1;
  const trucksHijacked = gang.tacticalMo?.trucksHijacked ?? 0;
  const premisesAttacked = gang.tacticalMo?.premisesAttacked ?? 0;
  const underTrauma = isUnderTrauma(w, gang);
  if (premisesAttacked >= 1 || underTrauma) {
    const guardCandidates = myOwned
      .filter(
        (b) =>
          b.state === 'trading' &&
          b.fbiClosedWeek == null &&
          b.guardIds.filter((id) => id >= 0 && w.people[id]?.status === 'active').length === 0 &&
          !ordered.get('guardBusiness')?.has(b.id) &&
          (b.cls === 'illegal' || b.hidesId != null || (underTrauma && b.isHQ)),
      )
      .sort((a, b) => {
        const aVal =
          (a.typeId === 'brewery' ? 3200 : a.typeId === 'moonshineStill' ? 1600 : BUILDING_BY_ID[a.typeId]?.profit ?? 0) +
          (!a.isHQ ? 2000 : 0);
        const bVal =
          (b.typeId === 'brewery' ? 3200 : b.typeId === 'moonshineStill' ? 1600 : BUILDING_BY_ID[b.typeId]?.profit ?? 0) +
          (!b.isHQ ? 2000 : 0);
        return bVal - aVal || a.id - b.id;
      });
    const keyVenue = guardCandidates[0];
    if (keyVenue) {
      jobs.push({
        input: {
          teamId: -1,
          type: 'guardBusiness',
          buildingIds: [keyVenue.id],
          opts: { manpower: guardPatrolManpower },
        },
        siteId: keyVenue.id,
        blockId: keyVenue.blockId,
        base: 206 + Math.min(32, premisesAttacked * 14) + (underTrauma ? 16 : 0),
      });
    }
  }

  // 2. Repeated Truck Hijacks (`trucksHijacked >= 1`) -> dispatch armed convoy-escort patrol on supply hub blocks!
  if (trucksHijacked >= 1 && (teams.length >= 2 || dueCollections.length <= 4)) {
    const supplyHub = myOwned.find(
      (b) =>
        b.state === 'trading' &&
        (isStorageSite(b) || b.typeId === 'brewery' || b.typeId === 'moonshineStill') &&
        !ordered.get('patrol')?.has(b.blockId),
    );
    if (supplyHub) {
      jobs.push({
        input: {
          teamId: -1,
          type: 'patrol',
          blockIds: [supplyHub.blockId],
          opts: { manpower: guardPatrolManpower },
        },
        siteId: supplyHub.id,
        blockId: supplyHub.blockId,
        base: 224 + Math.min(24, trucksHijacked * 12),
      });
    }
  }

  // Warehouse export runs when contraband stock accumulates and a crew has a truck
  // (when suffering active truck hijacks, require >= 2 armed crewmen or daytime safer dispatch).
  const anyCrewHasTruck = teams.some(
    (t) =>
      (t.vehicles.truck ?? 0) > 0 &&
      (trucksHijacked === 0 || (t.memberIds.length >= 1 && (crewHasFirearm(t) || timePhase === 'day'))),
  );
  if (anyCrewHasTruck) {
    for (const wh of myOwned) {
      if (wh.typeId !== 'warehouse' || wh.state !== 'trading' || ordered.get('export')?.has(wh.id)) continue;
      const exportable = wh.stock.liquor * 26 + wh.stock.stolen * 34 + wh.stock.counterfeit * 900;
      if (exportable >= 1800) {
        jobs.push({
          input: { teamId: -1, type: 'export', buildingIds: [wh.id], opts: { manpower: Math.min(2, maxCrewSize) } },
          siteId: wh.id,
          blockId: wh.blockId,
          base: (doctrine === 'bootlegger' ? 138 : 118) + Math.min(24, Math.round(exportable / 400)),
        });
      }
    }
  }

  const inFlightExtortStops = ordered.get('extort')?.size ?? 0;
  const canExpandRackets = fin.protectedShopCount + inFlightExtortStops < fin.collectionCapacity;
  for (const b of sites) {
    if (b.state !== 'trading') continue;

    // Unknown ownership or protection is not evidence that a site is free.
    // Cap extortion at `collectionCapacity` (~14/foot crew, ~24/car crew) so crews collect 85–100% every week.
    const intel = buildingMapIntel(b, gang.id);
    if (
      canExpandRackets &&
      (b.knowledge[gang.id] ?? 0) >= 2 &&
      intel.ownerGangId == null &&
      intel.protectionGangId == null &&
      !ordered.get('extort')?.has(b.id)
    )
      jobs.push({
        input: { teamId: -1, type: 'extort', buildingIds: [b.id], opts: { manpower: 1 } },
        siteId: b.id,
        blockId: b.blockId,
        base:
          (goal.kind === 'expand' ? 105 : 55) +
          (doctrine === 'enforcer' ? 12 : 0) +
          (b.typeId === 'tradeUnion' ? (doctrine === 'bootlegger' || doctrine === 'syndicate' ? 54 : 40) : 0),
      });

    // Daytime recruitment at known haunts and daytime guarding of profitable unguarded shops.
    if (wantsRecruits && (b.knowledge[gang.id] ?? 0) >= 2 && BUILDING_BY_ID[b.typeId]?.recruit === 'hood' &&
      !ordered.get('recruit')?.has(b.id)) {
      jobs.push({
        input: { teamId: -1, type: 'recruit', buildingIds: [b.id], opts: { manpower: 1, recruitKind: 'hood' } },
        siteId: b.id, blockId: b.blockId, base: gangManpower(w, gang) < 5 ? 96 : 78,
      });
    }
    if (timePhase === 'day' && b.ownerGangId === gang.id && b.guardIds.length === 0 &&
      (BUILDING_BY_ID[b.typeId]?.profit ?? 0) >= 650 && !ordered.get('guardBusiness')?.has(b.id)) {
      jobs.push({
        input: { teamId: -1, type: 'guardBusiness', buildingIds: [b.id], opts: { manpower: 1 } },
        siteId: b.id, blockId: b.blockId, base: 58,
      });
    }
  }

  // City-wide mapped Trade Union halls & strikebreaking on our own struck industrial fronts.
  for (const union of tradeUnions(w)) {
    if (union.state !== 'trading' || (union.knowledge[gang.id] ?? 0) < 2) continue;
    if (controllingUnionGangId(w, union) != null) continue;
    if (canExpandRackets && !union.protection && union.ownerGangId == null && !ordered.get('extort')?.has(union.id)) {
      jobs.push({
        input: { teamId: -1, type: 'extort', buildingIds: [union.id], opts: { manpower: Math.min(2, maxCrewSize) } },
        siteId: union.id,
        blockId: union.blockId,
        base: 148 + (doctrine === 'bootlegger' || doctrine === 'syndicate' ? 22 : 10),
      });
    } else if (
      union.extortRefusedBy?.includes(gang.id) &&
      union.ownerPersonId != null &&
      w.people[union.ownerPersonId]?.status === 'active' &&
      w.people[union.ownerPersonId]?.bribedBy == null &&
      fin.discretionaryCash >= 1800
    ) {
      jobs.push({
        input: { teamId: -1, type: 'bribe', personId: union.ownerPersonId, opts: { manpower: 1 } },
        siteId: union.id,
        blockId: union.blockId,
        base: 142,
      });
    }
  }
  for (const mySite of myOwned) {
    if (mySite.cls !== 'illegal' && isBuildingOnStrike(w, mySite) && !ordered.get('intimidate')?.has(mySite.id)) {
      jobs.push({
        input: { teamId: -1, type: 'intimidate', buildingIds: [mySite.id], opts: { manpower: Math.min(2, maxCrewSize) } },
        siteId: mySite.id,
        blockId: mySite.blockId,
        base: 194,
      });
    }
  }

  // Rival operations across all mapped city sites: weighted by economic bottleneck
  // leverage (`brewery`, depots, `casino`, `brothel`, `speakeasy`), doctrine, and Anti-Kingpin focus.
  const hijackQueued = ordered.has('hijack');
  const anyCrewCanDriveBy = teams.some((t) => crewCanDriveBy(t));
  const anyCrewHasTommy = teams.some((t) => crewCanDriveBy(t) && (t.weapons.tommy ?? 0) > 0);
  if (hostileRivals.size > 0 && nightStrikeReady) {
    const visibleKingpinId = evaluateVisibleKingpin(w, gang.id);
    const marketSignals = doctrine === 'bootlegger' ? evaluateHonestCityMarket(w, gang) : null;
    for (const b of allBuildings(w)) {
      if (b.state !== 'trading' || b.isHQ) continue;
      const intel = buildingMapIntel(b, gang.id);
      if (!intel.siteKnown || intel.isHQ) continue;
      const rivalOwner = intel.ownerGangId != null && hostileRivals.has(intel.ownerGangId) ? intel.ownerGangId : null;
      const rivalProtector =
        rivalOwner == null && intel.protectionGangId != null && hostileRivals.has(intel.protectionGangId)
          ? intel.protectionGangId
          : null;
      if (rivalOwner != null) {
        const bottleneck = scoreRivalSabotageTarget(w, gang, b, rivalOwner);
        if (!Number.isFinite(bottleneck)) continue;
        const grudges = activeVendettas(w, gang, rivalOwner);
        const vendettaBoost = grudges.some((v) => v.reason === 'killedLieutenant' || v.reason === 'brokenTruce')
          ? 44
          : grudges.length > 0
            ? 28
            : 0;
        const kingpinBias =
          visibleKingpinId != null && visibleKingpinId !== gang.id
            ? rivalOwner === visibleKingpinId
              ? 28
              : -24
            : 0;
        const aggBoost = Math.round(aggression(gang, w) * 16) + bottleneck + vendettaBoost + kingpinBias;
        const retBoost = goal.kind === 'retaliate' && !goal.acted && goal.targetGangId === rivalOwner ? 55 : 0;
        if (!ordered.get('smashUp')?.has(b.id)) {
          jobs.push({
            input: { teamId: -1, type: 'smashUp', buildingIds: [b.id], opts: { manpower: 2 } },
            siteId: b.id,
            blockId: b.blockId,
            base: 88 + aggBoost + retBoost + sabotageDoctrineOrderBias(doctrine, 'smashUp', b.typeId),
          });
        }
        if (!ordered.get('torch')?.has(b.id)) {
          jobs.push({
            input: { teamId: -1, type: 'torch', buildingIds: [b.id], opts: { manpower: 2 } },
            siteId: b.id,
            blockId: b.blockId,
            base: 94 + aggBoost + retBoost + sabotageDoctrineOrderBias(doctrine, 'torch', b.typeId),
          });
        }
        if (totalExplosives > 0 && !ordered.get('bomb')?.has(b.id)) {
          jobs.push({
            input: { teamId: -1, type: 'bomb', buildingIds: [b.id], opts: { manpower: 2 } },
            siteId: b.id,
            blockId: b.blockId,
            base: 102 + aggBoost + retBoost + sabotageDoctrineOrderBias(doctrine, 'bomb', b.typeId),
          });
        }
        if (!ordered.get('raid')?.has(b.id)) {
          jobs.push({
            input: { teamId: -1, type: 'raid', buildingIds: [b.id], opts: { manpower: 2 } },
            siteId: b.id,
            blockId: b.blockId,
            base:
              94 +
              aggBoost +
              (goal.kind === 'income' ? 14 : 0) +
              sabotageDoctrineOrderBias(doctrine, 'raid', b.typeId),
          });
        }
        if (
          anyCrewCanDriveBy &&
          (doctrine === 'enforcer' || doctrine === 'bootlegger') &&
          (b.driveBySuppressedUntil ?? 0) <= now &&
          !ordered.get('driveBy')?.has(b.id)
        ) {
          const garrisonedBoost = b.guardIds.length > 0 ? 34 : 0;
          const highEarnerBoost = ['casino', 'speakeasy', 'whorehouse', 'bookmaker', 'jazzClub', 'gamblingDen'].includes(b.typeId)
            ? 22
            : (BUILDING_BY_ID[b.typeId]?.profit ?? 0) >= 650
              ? 14
              : 0;
          const tommyBoost = anyCrewHasTommy ? 18 : 0;
          jobs.push({
            input: { teamId: -1, type: 'driveBy', buildingIds: [b.id], opts: { manpower: 2 } },
            siteId: b.id,
            blockId: b.blockId,
            base:
              96 +
              aggBoost +
              retBoost +
              garrisonedBoost +
              highEarnerBoost +
              tommyBoost +
              sabotageDoctrineOrderBias(doctrine, 'driveBy', b.typeId),
          });
        }
      } else if (rivalProtector != null) {
        const grudges = activeVendettas(w, gang, rivalProtector);
        const vendettaBoost = grudges.some((v) => v.reason === 'killedLieutenant' || v.reason === 'brokenTruce')
          ? 38
          : grudges.length > 0
            ? 24
            : 0;
        const kingpinBias =
          visibleKingpinId != null && visibleKingpinId !== gang.id
            ? rivalProtector === visibleKingpinId
              ? 24
              : -20
            : 0;
        const aggBoost = Math.round(aggression(gang, w) * 16) + vendettaBoost + kingpinBias;
        const retBoost = goal.kind === 'retaliate' && !goal.acted && goal.targetGangId === rivalProtector ? 50 : 0;
        if (!ordered.get('smashUp')?.has(b.id)) {
          jobs.push({
            input: { teamId: -1, type: 'smashUp', buildingIds: [b.id], opts: { manpower: 2 } },
            siteId: b.id,
            blockId: b.blockId,
            base: 92 + aggBoost + retBoost + (doctrine === 'enforcer' ? 12 : 0),
          });
        }
        if ((gang.personality === 'aggressive' || doctrine === 'enforcer') && !ordered.get('torch')?.has(b.id)) {
          jobs.push({
            input: { teamId: -1, type: 'torch', buildingIds: [b.id], opts: { manpower: 2 } },
            siteId: b.id,
            blockId: b.blockId,
            base: 96 + aggBoost + retBoost + (doctrine === 'enforcer' ? 14 : 0),
          });
        }
      }
    }

    // Smart freight corridor `hijack` ambush between known rival supply hubs and retail clusters.
    if (!hijackQueued && hasStorage) {
      const corridor = pickFreightCorridorAmbush(w, gang, hostileRivals);
      if (corridor) {
        const ambushBlkId = blockAtPos(w, corridor.pos) ?? corridor.anchorBuilding.blockId;
        const anchorOwner = buildingMapIntel(corridor.anchorBuilding, gang.id).ownerGangId;
        const kingpinHijackBoost =
          visibleKingpinId != null && visibleKingpinId !== gang.id && anchorOwner === visibleKingpinId ? 26 : 0;
        const marketHijackBoost = marketSignals?.saturatedRivalLiquorSupply ? 24 : 0;
        jobs.push({
          input: { teamId: -1, type: 'hijack', pos: corridor.pos, opts: { manpower: 2 } },
          siteId: corridor.anchorBuilding.id,
          blockId: ambushBlkId,
          base:
            98 +
            Math.round(aggression(gang, w) * 16) +
            corridor.leverage +
            kingpinHijackBoost +
            marketHijackBoost +
            sabotageDoctrineOrderBias(doctrine, 'hijack', corridor.anchorBuilding.typeId),
        });
      }
    }

    // Personal blood-feud hits against specific attributed killers/kidnappers (`Vendetta.targetPersonId`)
    // when honestly known (`gang.knownPeople`) and locatable via map intel, street sight, or hunt.
    const ownWatchers = gangMembers(w, gang).filter((m) => m.status === 'active' && m.buildingId == null);
    const vendettaMarkedIds = new Set<ID>();
    for (const v of activeVendettas(w, gang)) {
      if (!hostileRivals.has(v.targetGangId) || v.targetPersonId == null) continue;
      if (vendettaMarkedIds.has(v.targetPersonId)) continue;
      const quarry = w.people[v.targetPersonId];
      if (!quarry || quarry.status !== 'active' || quarry.gangId !== v.targetGangId) continue;
      if (!gang.knownPeople.includes(quarry.id)) continue;
      const mapPos = personMapPosition(w, gang.id, quarry);
      const streetSpotted =
        quarry.buildingId == null &&
        ownWatchers.some((m) => dist(m.pos, quarry.pos) <= CELL * 1.5);
      const anchorPos = mapPos ?? (streetSpotted ? quarry.pos : homeOffice ? w.lots[homeOffice.lotId].center : null);
      if (!anchorPos) continue;
      const alreadyHunted = Object.values(w.orders).some(
        (o) =>
          o.gangId === gang.id &&
          !o.isStreetOrder &&
          openOrder(o.state) &&
          (o.type === 'kill' || o.type === 'driveBy') &&
          o.targetPersonId === quarry.id,
      );
      if (alreadyHunted) continue;
      vendettaMarkedIds.add(quarry.id);
      const blkId = blockAtPos(w, anchorPos) ?? homeOffice?.blockId ?? 0;
      const feudBonus = v.reason === 'killedLieutenant' ? 52 : 34;
      const needsHunt = mapPos == null && !streetSpotted;
      if (
        anyCrewCanDriveBy &&
        (doctrine === 'enforcer' || doctrine === 'bootlegger') &&
        quarry.buildingId == null
      ) {
        jobs.push({
          input: {
            teamId: -1,
            type: 'driveBy',
            personId: quarry.id,
            opts: { manpower: Math.min(3, maxCrewSize) },
            ...(needsHunt ? { forceHunt: true } : {}),
          },
          blockId: blkId,
          base: 148 + feudBonus + (anyCrewHasTommy ? 20 : 8) + (needsHunt ? 0 : 18),
        });
      }
      jobs.push({
        input: {
          teamId: -1,
          type: 'kill',
          personId: quarry.id,
          opts: { manpower: Math.min(3, maxCrewSize) },
          ...(needsHunt ? { forceHunt: true } : {}),
        },
        blockId: blkId,
        base: 142 + feudBonus + (needsHunt ? 0 : 18),
      });
    }

    // Nocturnal targeted hits against known hostile rival members on the street.
    // (`kidnap` is scheduled exclusively through `buildHostageAndKidnapCrewJobs` with a 5-7 day cooldown.)
    const knownTargets = gang.knownPeople
      .map((id) => w.people[id])
      .filter((p): p is Person =>
        !!p && p.gangId != null && hostileRivals.has(p.gangId) &&
        !vendettaMarkedIds.has(p.id) &&
        p.status === 'active' && p.role !== 'boss' && p.buildingId == null &&
        (personMapPosition(w, gang.id, p) != null ||
          ownWatchers.some((m) => dist(m.pos, p.pos) <= CELL * 1.5)),
      )
      .slice(0, 4);
    for (const target of knownTargets) {
      const honestPos = personMapPosition(w, gang.id, target) ?? target.pos;
      const blkId = blockAtPos(w, honestPos) ?? 0;
      const vendettaBoost = activeVendettas(w, gang, target.gangId!).length > 0 ? 28 : 0;
      const hijackerHuntBoost =
        trucksHijacked >= 1 && gang.tacticalMo?.lastHijackerGangId === target.gangId ? 32 : 0;
      const aggBoost =
        Math.round(aggression(gang, w) * 20) +
        (doctrine === 'syndicate' ? 14 : 0) +
        vendettaBoost +
        hijackerHuntBoost;
      if (
        anyCrewCanDriveBy &&
        (doctrine === 'enforcer' || doctrine === 'bootlegger') &&
        (target.role === 'lieutenant' || vendettaBoost > 0)
      ) {
        jobs.push({
          input: { teamId: -1, type: 'driveBy', personId: target.id, opts: { manpower: 2 } },
          blockId: blkId,
          base: 112 + aggBoost + (target.role === 'lieutenant' ? 24 : 8) + (anyCrewHasTommy ? 18 : 6),
        });
      }
      jobs.push({
        input: { teamId: -1, type: 'kill', personId: target.id, opts: { manpower: 2 } },
        blockId: blkId, base: 102 + aggBoost,
      });
    }
    void hasOffice;
  }

  if (goal.kind === 'defend' && !goal.acted) {
    const threatened = goal.targetBuildingId == null ? null : w.buildings[goal.targetBuildingId];
    const site = threatened?.ownerGangId === gang.id ? threatened :
      sites.find(b => b.blockId === threatened?.blockId && b.ownerGangId === gang.id && b.state === 'trading');
    if (site && site.state !== 'destroyed' && !ordered.get('guardBusiness')?.has(site.id))
      jobs.push({ input: { teamId: -1, type: 'guardBusiness', buildingIds: [site.id], opts: { manpower: 1 } },
        siteId: site.id, blockId: site.blockId, base: 185 });
    else if (threatened && near.some(block => block.id === threatened.blockId))
      jobs.push({ input: { teamId: -1, type: 'patrol', blockIds: [threatened.blockId], opts: { manpower: 1 } },
        blockId: threatened.blockId, base: 180 });
  }

  const ventureScoutBlocks = new Set(unscoutedVentureBlocks(w, gang));
  const hasUrgentPreExploreJob = jobs.some((j) => j.base >= 165);
  let localExploreCount = 0;
  const nearIds = new Set<ID>();
  for (const block of near) {
    nearIds.add(block.id);
    if (explored.has(block.id)) continue;
    const unknown = buildingsOfBlock(w, block).filter(b => b.cls !== 'empty' && b.cls !== 'illegal' &&
      (b.knowledge[gang.id] ?? 0) < 2).length;
    if (unknown) {
      localExploreCount++;
      const ventureBoost =
        singleCrewSavingPriority || hasUrgentPreExploreJob
          ? 0
          : ventureScoutBlocks.has(block.id) && gang.activeVenture == null
            ? timePhase === 'day'
              ? 156
              : 32
            : ventureScoutBlocks.has(block.id) && !hasEstablishedIllicitVenue
              ? timePhase === 'day'
                ? 56
                : 18
              : 0;
      jobs.push({ input: { teamId: -1, type: 'explore', blockIds: [block.id], opts: { manpower: 1 } },
        blockId: block.id, base: (goal.kind === 'expand' ? 75 : 42) + ventureBoost + Math.min(unknown, 8) });
    }
  }
  // Once immediate neighborhood blocks are mapped, scout outward across the city to discover rival turf.
  if (localExploreCount < 2 && !singleCrewSavingPriority) {
    const anchor = homeOffice ? w.lots[homeOffice.lotId].center : (w.blocks[0]?.center ?? { x: 0, y: 0 });
    const outward = w.blocks
      .filter(blk => !nearIds.has(blk.id) && !explored.has(blk.id))
      .map(blk => ({
        blk,
        unknown: buildingsOfBlock(w, blk).filter(b => b.cls !== 'empty' && b.cls !== 'illegal' &&
          (b.knowledge[gang.id] ?? 0) < 2).length,
        d: dist(anchor, blk.center),
      }))
      .filter(entry => entry.unknown > 0)
      .sort((a, b) => a.d - b.d || a.blk.id - b.blk.id)
      .slice(0, 6);
    for (const { blk, unknown } of outward) {
      const slumFit = Math.max(
        slumRacketMultiplier(w, { blockId: blk.id, typeId: 'numbersRacket' }).mult,
        slumRacketMultiplier(w, { blockId: blk.id, typeId: 'loanShark' }).mult,
      );
      jobs.push({
        input: { teamId: -1, type: 'explore', blockIds: [blk.id], opts: { manpower: 1 } },
        blockId: blk.id,
        base: (goal.kind === 'expand' ? 68 : 28) + Math.min(unknown, 8) + (slumFit >= 1.25 ? 6 : 0),
      });
    }
  }

  const holdings = new Set(allBuildings(w).filter(b => b.ownerGangId === gang.id || b.protection?.gangId === gang.id)
    .map(b => b.blockId));
  const nearbyHoldings = new Map(w.blocks.map(block => [block.id, [...holdings].filter(id => {
    const owned = w.blocks[id];
    return owned ? Math.abs(owned.gx - block.gx) + Math.abs(owned.gy - block.gy) <= 1 : false;
  }).length]));
  const score = (job: LiveJob, team: Team) => {
    const block = w.blocks[job.blockId] ?? w.blocks[0];
    const pos = job.siteId == null ? block.center : w.lots[w.buildings[job.siteId].lotId].center;
    const rawTravel = dist(w.people[team.lieutenantId].pos, pos) / CELL;
    const crossTownPriority =
      job.base >= 165 ||
      DESTRUCTIVE_RIVAL_ORDERS.has(job.input.type) ||
      job.input.type === 'pressureWitness' ||
      job.input.type === 'bribe';
    const travel = crossTownPriority
      ? Math.min(rawTravel, 4) + Math.max(0, rawTravel - 4) * 0.25
      : rawTravel;
    const site = job.siteId == null ? undefined : w.buildings[job.siteId];
    const baseProfit = site ? BUILDING_BY_ID[site.typeId]?.profit ?? 0 : 0;
    const nominalProfit =
      site && (site.typeId === 'numbersRacket' || site.typeId === 'loanShark')
        ? baseProfit * slumRacketMultiplier(w, site).mult
        : baseProfit;
    const managerFitBonus =
      job.input.type === 'runBusiness' && site
        ? Math.max(
            0,
            ...team.memberIds
              .filter((id) => id !== team.lieutenantId && w.people[id]?.status === 'active')
              .map((id) => managerSkillScoreForType(w.people[id].skills, site.typeId) * 22),
          )
        : 0;
    const violent = ['extort', 'smashUp', 'driveBy', 'torch', 'bomb', 'raid', 'hijack', 'kidnap', 'kill'].includes(job.input.type);
    const risk = violent
      ? law.filter(p => dist(p.pos, pos) <= LAW_SIGHT_RADIUS).length * (timePhase === 'night' ? 55 : 95)
      : 0;
    const rawClockBias = aiDayNightOrderBias(job.input.type, timePhase);
    const clockBias = job.base >= 240 ? Math.max(0, rawClockBias) : rawClockBias;
    const stopCount = Math.max(1, job.input.buildingIds?.length ?? 1);
    const jitter = rng ? rng.range(-2.5, 2.5) : 0;
    return job.base + clockBias + managerFitBonus + Math.min(14, nominalProfit / 1000) + (nearbyHoldings.get(block.id) ?? 0) * 5 - travel * 7 -
      (ORDERS[job.input.type].minutesPerTarget * stopCount) / 55 - risk + jitter;
  };

  const isJobAllowedUnderGoal = (j: LiveJob): boolean => {
    const candidateType = j.input.type;
    if (goal.kind === 'layLow' && j.base < 240) {
      const isOvertCrime =
        ORDERS[candidateType].severity > 0 &&
        candidateType !== 'bribe' &&
        candidateType !== 'pressureWitness';
      if (isOvertCrime) return false;
      if (
        ORDERS[candidateType].severity > 0 &&
        law.some((p) => dist(p.pos, w.blocks[j.blockId].center) <= LAW_SIGHT_RADIUS)
      ) {
        return false;
      }
    }
    return true;
  };

  const hasUrgentCrewJob = jobs.some(
    (j) => j.base >= 165 && j.input.type !== 'collectProtection' && isJobAllowedUnderGoal(j),
  );
  const lateWeekCollectionCrunch =
    Math.floor(w.minute / FULL_DAY_MINUTES) >= 4 && dueCollections.length >= 4 && teams.length === 1;
  for (const team of teams) {
    // Done jobs remain in the weekly report, but no longer consume a live crew's
    // capacity. issueOrder still validates the next job's actual size.
    team.timeUsed = 0;
    // Legal commerce (`buyPremises`, `setUpBusiness`, `runBusiness`) has `severity === 0`,
    // so `layLow` NEVER blocks VenturePlanner execution! During nocturnal gang wars (`timePhase === 'night'`),
    // do not preempt armed covert night raids/arson/bombings with closed-until-morning real-estate errands.
    const skipNightPropertyPreempt =
      timePhase === 'night' &&
      goal.kind !== 'layLow' &&
      hostileRivals.size > 0 &&
      jobs.some(
        (j) =>
          DESTRUCTIVE_RIVAL_ORDERS.has(j.input.type) ||
          j.input.type === 'kill' ||
          j.input.type === 'kidnap' ||
          j.input.type === 'hijack',
      );
    if (!hasUrgentCrewJob && !lateWeekCollectionCrunch && !skipNightPropertyPreempt) {
      manageProperty(w, rng, gang, [team.id]);
      if (!idleCrew(w, team)) continue;
    }
    for (let attempt = 0; attempt < 6 && jobs.length; attempt++) {
      let best = -1, bestScore = -Infinity;
      for (let i = 0; i < jobs.length; i++) {
        const candidateType = jobs[i].input.type;
        if ((jobs[i].input.opts?.manpower ?? 1) > team.memberIds.length + 1) continue;
        if (candidateType === 'export' && (team.vehicles.truck ?? 0) <= 0) continue;
        if (
          candidateType === 'driveBy' &&
          (!crewCanDriveBy(team) || (jobs[i].input.opts?.manpower ?? 1) > crewDriveBySeatCapacity(team))
        ) {
          continue;
        }
        if (candidateType === 'bomb' && (team.weapons.explosives ?? 0) <= 0 && (gang.weapons.explosives ?? 0) <= 0) continue;
        if (candidateType === 'kill' && !crewHasFirearm(team) && crewWeaponLoadout(w, team).size === 0) continue;
        if (goal.kind === 'layLow' && jobs[i].base < 240) {
          const isOvertCrime =
            ORDERS[candidateType].severity > 0 &&
            candidateType !== 'bribe' &&
            candidateType !== 'pressureWitness';
          if (isOvertCrime) continue;
          if (
            ORDERS[candidateType].severity > 0 &&
            law.some((p) => dist(p.pos, w.blocks[jobs[i].blockId].center) <= LAW_SIGHT_RADIUS)
          ) {
            continue;
          }
        }
        const value = score(jobs[i], team);
        if (value > bestScore || value === bestScore && jobs[i].blockId < jobs[best]?.blockId) {
          best = i; bestScore = value;
        }
      }
      if (best < 0) break;
      const job = jobs.splice(best, 1)[0];
      // Provision a car & firearms from HQ cache onto a rescue-raid crew before dispatch when available.
      if (job.input.type === 'raid' && job.base >= 240) {
        if ((team.vehicles.speedster ?? 0) + (team.vehicles.coupe ?? 0) === 0) {
          for (const vk of ['speedster', 'coupe'] as const) {
            if ((gang.vehicles[vk] ?? 0) > 0 && transferVehicle(w, gang.id, vk, team.id, true).ok) break;
          }
        }
        if (!crewHasFirearm(team)) {
          for (const wk of ['tommy', 'shotgun', 'rifle', 'twinPistols', 'pistol'] as const) {
            if ((gang.weapons[wk] ?? 0) > 0 && transferWeapon(w, gang.id, wk, team.id, true).ok) break;
          }
        }
      }
      const result = issueOrder(w, gang.id, { ...job.input, teamId: team.id });
      if (!result.ok) continue;
      if (job.input.type === 'kidnap') {
        stampAiKidnapCooldown(w, rng, gang);
      }
      if (job.input.type === 'guardBusiness' || job.input.type === 'patrol') {
        w.orders[team.orderIds.at(-1)!].aiGuardUntil = campaignMinute(w) + LIVE_GOAL_MINUTES;
        goal.acted = true;
      }
      if (DESTRUCTIVE_RIVAL_ORDERS.has(job.input.type)) {
        gang.aiLastNightAttackAt = now;
        goal.acted = true;
        for (let i = jobs.length - 1; i >= 0; i--) {
          if (DESTRUCTIVE_RIVAL_ORDERS.has(jobs[i].input.type)) jobs.splice(i, 1);
        }
      }
      break;
    }
  }
}

function productivePremisesCount(w: WorldState, gangId: ID): number {
  return ownedBuildings(w, gangId).filter(
    (b) => b.typeId !== 'office' && b.cls !== 'empty' && b.state !== 'destroyed' && b.fbiClosedWeek == null,
  ).length;
}

function hasEstablishedIllicitVenueOf(w: WorldState, gangId: ID): boolean {
  return ownedBuildings(w, gangId).some(
    (b) => !b.isHQ && b.cls === 'illegal' && b.state === 'trading' && b.fbiClosedWeek == null,
  );
}

/** Periodic gang-level administration for one computer-controlled gang
 * (`autopilot` includes the demo player gang in Attract Mode). Live crew orders
 * are dispatched continuously by `planIdleCrews`. */
export function planGang(w: WorldState, rng: Rng, gang: Gang, autopilot = false): void {
  if (gang.eliminated || (gang.isPlayer && !autopilot)) return;
  const boss = w.people[gang.bossId];
  if (!boss || boss.status === 'dead') return;

  rebalanceSolvency(w, gang);
  manageRepairs(w, gang);
  actOnAuditFindings(w, gang);
  syncActiveVenture(w, gang, rng);
  ratchetVentureEscrow(w, gang);

  // Prioritize revenue-generating premises & illegal back-lot setups before
  // discretionary payroll/specialist/vehicle spending.
  const preStaffTeams = teamsOf(w, gang).filter((t) => {
    const lt = w.people[t.lieutenantId];
    return lt && lt.status !== 'dead' && lt.status !== 'jailed' && lt.status !== 'kidnapped';
  });
  const preFree = preStaffTeams.find((team) => idleCrew(w, team));
  if (preFree) {
    manageProperty(w, rng, gang, [preFree.id]);
  }
  manageFreight(w, gang, rng);

  manageStaff(w, rng, gang);
  manageDiplomacy(w, rng, gang);
  manageLaborUnions(w, rng, gang);
  manageSpecialists(w, rng, gang);
  managePrisoners(w, rng, gang);
  manageEquipment(w, rng, gang);

  const teams = teamsOf(w, gang).filter((t) => {
    const lt = w.people[t.lieutenantId];
    return lt && lt.status !== 'dead' && lt.status !== 'jailed' && lt.status !== 'kidnapped';
  });
  if (!teams.length) return;

  const free = teams.find((team) => idleCrew(w, team));
  if (free && !preFree) {
    manageProperty(w, rng, gang, [free.id]);
  }
}

/** Mend what was smashed or burned, and open again what was shut, while the
 *  operating reserve is covered: a torched shop otherwise stood idle for good. */
function manageRepairs(w: WorldState, gang: Gang): void {
  const damaged = ownedBuildings(w, gang.id)
    .filter((b) => b.state === 'damaged' && b.repairCompleteWeek == null)
    .sort(
      (a, b) =>
        Number(b.isHQ || b.cls === 'illegal' || b.hidesId != null || isStorageSite(b)) -
        Number(a.isHQ || a.cls === 'illegal' || a.hidesId != null || isStorageSite(b)),
    );
  for (const b of damaged) {
    const fin = evaluateGangFinances(w, gang);
    const isEssential =
      b.isHQ ||
      b.cls === 'illegal' ||
      b.hidesId != null ||
      isStorageSite(b) ||
      gang.activeVenture?.frontBuildingId === b.id ||
      gang.activeVenture?.centreBuildingId === b.id;
    if (fin.discretionaryCash >= b.repairCost) {
      repairBuilding(w, gang.id, b.id);
    } else if (isEssential && fin.availableLiquidCash - b.repairCost >= fin.operatingReserve) {
      releaseVentureEscrowForEmergency(w, gang, b.repairCost);
      repairBuilding(w, gang.id, b.id);
    }
  }
  // Fronts first: a hidden business opens only behind a trading front.
  const shut = ownedBuildings(w, gang.id).filter((b) => b.state === 'ceased' && b.fbiClosedWeek == null);
  shut.sort((x, y) => Number(x.cls === 'illegal') - Number(y.cls === 'illegal'));
  for (const b of shut) setTrading(w, gang.id, b.id, true);
}

function freeHoodForReassignment(p: Person | undefined): p is Person {
  return !!p && p.status === 'active' && p.role === 'hood' &&
    p.orderId == null && !p.streetOrder && p.resumeOrderId == null && !p.vehicleKey && p.buildingId == null;
}

function needsManagerReserveHood(w: WorldState, gang: Gang): boolean {
  const hasUnmanagedPremise = ownedBuildings(w, gang.id).some(
    (b) => b.typeId !== 'office' && b.cls !== 'empty' && b.state === 'trading' && b.fbiClosedWeek == null && b.managerId == null,
  );
  if (hasUnmanagedPremise) return true;
  for (const o of Object.values(w.orders)) {
    if (o.gangId !== gang.id || o.isStreetOrder || !openOrder(o.state)) continue;
    const expectedActors =
      o.state === 'queued'
        ? Math.min(o.opts.manpower ?? 1, (w.teams[o.teamId]?.memberIds.length ?? 0) + 1)
        : o.assignedIds.length;
    if (o.type === 'setUpBusiness' && expectedActors < 2) return true;
    if (o.type === 'buyPremises' && expectedActors < 2) {
      const site = o.targetBuildingIds[0] != null ? w.buildings[o.targetBuildingIds[0]] : undefined;
      if (site && site.cls !== 'empty') return true;
    }
  }
  return false;
}

function manageStaff(w: WorldState, rng: Rng, gang: Gang): void {
  const doctrine = gangDoctrine(w, gang);
  const hasIllicit = hasEstablishedIllicitVenueOf(w, gang.id);

  // Immediately field a replacement Lieutenant on any crew whose LT is dead, jailed, kidnapped, arrested, or on trial.
  for (const t of teamsOf(w, gang)) {
    if (!isCrewOperational(w, t)) replaceLieutenant(w, gang, t);
  }

  // Hire recruits strictly within SyndicateCFO's 55% revenue payroll ceiling
  // (except when rebuilding `< 1` minimum 3-man street crew).
  for (const id of [...gang.recruitIds]) {
    const p = w.people[id];
    if (!p || p.gangId != null) {
      gang.recruitIds = gang.recruitIds.filter((x) => x !== id);
      continue;
    }
    const fin = evaluateGangFinances(w, gang);
    const coreCrewRebuild = !fin.hasMinimumStreetCrew;
    if (!coreCrewRebuild && gangManpower(w, gang) >= 12) break;
    if (!canAffordPayrollExpansion(fin, p.payDemand, coreCrewRebuild ? 'coreCrew' : 'hood')) break;
    const spendPool = coreCrewRebuild ? fin.availableLiquidCash : fin.discretionaryCash;
    if (spendPool < p.payDemand * (coreCrewRebuild ? 1.2 : 2.5)) break;

    if (fin.activeCrews === 0 && gang.teamIds.length < MAX_TEAMS) {
      if (hireRecruit(w, gang.id, id, 'lieutenant').ok) continue;
    }
    const teams = teamsOf(w, gang)
      .filter((t) => isCrewOperational(w, t) && t.memberIds.length < MAX_TEAM_SIZE - 1)
      .sort((a, b) => a.memberIds.length - b.memberIds.length || a.id - b.id);
    const room = teams[0];
    if (!hireRecruit(w, gang.id, id, room ? 'team' : 'pool', room?.id).ok) break;
  }

  // Promote a 1st (emergency rebuild) or 2nd/3rd Lieutenant once manpower and P&L revenue sustain parallel crews.
  const finForPromo = evaluateGangFinances(w, gang);
  const totalManpower = gangManpower(w, gang);
  const needEmergencyFirstCrew = finForPromo.activeCrews === 0 && gang.teamIds.length < MAX_TEAMS;
  // Step 2B.2: Never promote a non-emergency 2nd crew while `hasIllicit === false` and `activeVenture` is mid-flight!
  const canSustainParallelCrews =
    hasIllicit || (gang.activeVenture == null && finForPromo.realisticWeeklyRevenue >= 3400);
  const wantSecondCrew =
    finForPromo.activeCrews === 1 &&
    gang.teamIds.length < 2 &&
    totalManpower >= 5 &&
    canSustainParallelCrews &&
    canAffordPayrollExpansion(finForPromo, 100, 'hood') &&
    finForPromo.availableLiquidCash >= finForPromo.operatingReserve + 600;
  const wantThirdCrew =
    gang.teamIds.length === 2 &&
    totalManpower >= (doctrine === 'enforcer' ? 7 : 8) &&
    hasIllicit &&
    finForPromo.realisticWeeklyRevenue >= 4200 &&
    canAffordPayrollExpansion(finForPromo, 100, 'hood') &&
    finForPromo.discretionaryCash >= 1200;
  const wantSparePoolCrew =
    gang.teamIds.length < MAX_TEAMS &&
    gang.poolIds.length >= 4 &&
    canSustainParallelCrews &&
    canAffordPayrollExpansion(finForPromo, 100, 'hood') &&
    finForPromo.discretionaryCash >= 1500;

  if (needEmergencyFirstCrew || wantSecondCrew || wantThirdCrew || wantSparePoolCrew) {
    const candidates: Person[] = [];
    for (const id of gang.poolIds) {
      const p = w.people[id];
      if (freeHoodForReassignment(p)) candidates.push(p);
    }
    if (!candidates.length) {
      for (const t of teamsOf(w, gang)) {
        if (!idleCrew(w, t) || t.memberIds.length < 3) continue;
        for (const id of t.memberIds) {
          const p = w.people[id];
          if (freeHoodForReassignment(p)) candidates.push(p);
        }
      }
    }
    const best = candidates.sort(
      (a, b) => b.skills.organization + b.skills.intelligence - (a.skills.organization + a.skills.intelligence),
    )[0];
    if (best) promote(w, gang.id, best.id);
  }

  // Put spare pool hoods onto active street crews, reserving 1 free pool hood if an
  // unmanaged premise or in-flight single-LT opening needs `assignManager(..., fromReserve)`,
  // and stationing 1 dedicated Building Guard Roster sentry on the gang's top unguarded illegal
  // racket when under attack or running >= 2 profitable illegal operations with sufficient manpower.
  const reserveOneForManager = needsManagerReserveHood(w, gang);
  let freePoolIds = gang.poolIds.filter((id) => freeHoodForReassignment(w.people[id]));
  let assignablePoolIds = reserveOneForManager ? freePoolIds.slice(1) : freePoolIds;

  const finForGuards = evaluateGangFinances(w, gang);
  const highValueGuardTypes = new Set(['brewery', 'distillery', 'casino', 'speakeasy', 'whorehouse']);
  const tradingIllicitVenues = ownedBuildings(w, gang.id).filter(
    (b) => !b.isHQ && b.cls === 'illegal' && b.state === 'trading' && b.fbiClosedWeek == null,
  );
  const wantsDedicatedPremiseGuard =
    (gang.tacticalMo?.premisesAttacked ?? 0) >= 1 ||
    (tradingIllicitVenues.length >= 2 &&
      gangManpower(w, gang) >= 7 &&
      finForGuards.discretionaryCash >= 1200);
  if (wantsDedicatedPremiseGuard) {
    const unguardedTarget = [...tradingIllicitVenues]
      .filter((b) => assignedGuardsOfBuilding(w, b.id).length === 0)
      .sort(
        (a, b) =>
          Number(highValueGuardTypes.has(b.typeId)) - Number(highValueGuardTypes.has(a.typeId)) ||
          estimateOwnedBuildingWeeklyProfit(w, gang, b) - estimateOwnedBuildingWeeklyProfit(w, gang, a) ||
          a.id - b.id,
      )[0];
    if (unguardedTarget) {
      const existingFreeGuard = unassignedGuardRoster(w, gang.id)[0];
      if (existingFreeGuard) {
        if (assignGuardToBuilding(w, gang.id, unguardedTarget.id, existingFreeGuard.id).ok) {
          setBuildingGuardPolicy(w, gang.id, unguardedTarget.id, { autoReplace: true });
        }
      } else if (assignablePoolIds.length > 0 && finForGuards.hasMinimumStreetCrew) {
        const lowestSkillPoolId = [...assignablePoolIds].sort((idA, idB) => {
          const pA = w.people[idA];
          const pB = w.people[idB];
          const sumA = pA.skills.business + pA.skills.organization + pA.skills.intelligence + pA.skills.firearms;
          const sumB = pB.skills.business + pB.skills.organization + pB.skills.intelligence + pB.skills.firearms;
          return sumA - sumB || idA - idB;
        })[0];
        if (
          lowestSkillPoolId != null &&
          transferToGuardRoster(w, gang.id, lowestSkillPoolId).ok &&
          assignGuardToBuilding(w, gang.id, unguardedTarget.id, lowestSkillPoolId).ok
        ) {
          setBuildingGuardPolicy(w, gang.id, unguardedTarget.id, { autoReplace: true });
          freePoolIds = gang.poolIds.filter((id) => freeHoodForReassignment(w.people[id]));
          assignablePoolIds = reserveOneForManager ? freePoolIds.slice(1) : freePoolIds;
        }
      }
    }
  }

  for (const id of assignablePoolIds) {
    const room = teamsOf(w, gang)
      .filter((t) => w.people[t.lieutenantId]?.status === 'active' && t.memberIds.length < MAX_TEAM_SIZE - 1)
      .sort((a, b) => a.memberIds.length - b.memberIds.length || a.id - b.id)[0];
    if (!room) break;
    moveToTeam(w, gang.id, id, room.id);
  }

  // Balance lopsided idle crews so newly promoted lieutenants get working muscle.
  for (let pass = 0; pass < 4; pass++) {
    const idleTeams = teamsOf(w, gang).filter((t) => idleCrew(w, t));
    if (idleTeams.length < 2) break;
    idleTeams.sort((a, b) => a.memberIds.length - b.memberIds.length || a.id - b.id);
    const smallest = idleTeams[0];
    const largest = idleTeams[idleTeams.length - 1];
    if (largest.memberIds.length - smallest.memberIds.length < 2) break;
    const transferable = largest.memberIds.map((id) => w.people[id]).find(freeHoodForReassignment);
    if (!transferable) break;
    if (!moveToTeam(w, gang.id, transferable.id, smallest.id).ok) break;
  }

  // Keep people paid within P&L bounds — an AI that starves its hoods falls apart.
  for (const t of teamsOf(w, gang)) {
    for (const id of [t.lieutenantId, ...t.memberIds]) {
      const p = w.people[id];
      if (!p || p.pay >= p.payDemand) continue;
      const fin = evaluateGangFinances(w, gang);
      const delta = p.payDemand - p.pay;
      if (
        fin.availableLiquidCash >= fin.operatingReserve + p.payDemand * 2 &&
        (canAffordPayrollExpansion(fin, delta, 'hood') || fin.discretionaryCash >= p.payDemand * 4)
      ) {
        p.pay = p.payDemand;
      }
    }
  }
  void rng;
}

function manageSpecialists(w: WorldState, rng: Rng, gang: Gang): void {
  const doctrine = gangDoctrine(w, gang);
  const premisesCount = productivePremisesCount(w, gang.id);
  const specCount = (gang.accountantId != null ? 1 : 0) + (gang.lawyerId != null ? 1 : 0);
  const fin = evaluateGangFinances(w, gang);

  const underTrauma = isUnderTrauma(w, gang);
  const urgentLegalCrisis =
    underTrauma ||
    fin.hasUrgentLeadershipCase ||
    Object.values(w.cases).some((c) => c.gangId === gang.id && (c.status === 'awaiting' || c.status === 'onTrial')) ||
    peopleList(w).some((p) => p.gangId === gang.id && p.status === 'arrested');

  const discretionaryGate =
    specCount === 0
      ? doctrine === 'syndicate'
        ? 1400
        : 1800
      : doctrine === 'syndicate'
        ? 2800
        : 3600;

  const underLegalHeat =
    w.crimes.some((c) => c.gangId === gang.id && c.reported && c.police?.stage !== 'closed') ||
    Object.values(w.cases).some((c) => c.gangId === gang.id);

  const freeSpecialists = peopleList(w)
    .filter(
      (p) =>
        p.gangId == null &&
        p.status === 'active' &&
        ((gang.accountantId == null && p.role === 'accountant') ||
          (gang.lawyerId == null && p.role === 'lawyer')),
    )
    .sort((a, b) => {
      if ((urgentLegalCrisis || underLegalHeat) && (a.role === 'lawyer') !== (b.role === 'lawyer')) {
        return a.role === 'lawyer' ? -1 : 1;
      }
      return b.skills.intelligence - a.skills.intelligence;
    });

  for (const pick of freeSpecialists) {
    const isCrisisLawyer = pick.role === 'lawyer' && urgentLegalCrisis;
    const purpose = isCrisisLawyer && fin.hasUrgentLeadershipCase ? 'lawyerCrisis' : 'specialist';
    if (!canAffordPayrollExpansion(fin, pick.payDemand, purpose)) continue;
    const cashOk = isCrisisLawyer
      ? fin.availableLiquidCash >= fin.operatingReserve + pick.payDemand * 1.5
      : fin.discretionaryCash >= discretionaryGate && (premisesCount >= 2 || fin.realisticWeeklyRevenue >= 2200);
    if (!cashOk) continue;
    if (hireRecruit(w, gang.id, pick.id, 'pool').ok) break;
  }

  if (gang.accountantId != null && !gang.evadingTax && gang.lastWeekIncome.legal > 1500) {
    toggleEvadeTax(w, gang.id);
  }

  manageStaffVehicles(w, gang);
  manageLegalWarfare(w, rng, gang, true);
  manageAccountantAudits(w, gang);

  // Keep officials sweet out of genuine discretionary surplus — never venture savings!
  const finAfter = evaluateGangFinances(w, gang);
  if (gang.lawyerId != null && lawyerIdleForVisit(w, gang) && (premisesCount >= 3 || finAfter.discretionaryCash > 4500)) {
    const mayor = w.people[w.mayorId];
    const chief = w.people[w.policeChiefId];
    for (const official of [chief, mayor]) {
      if (!official) continue;
      const view = official.opinion[gang.id] ?? 0;
      const price = bribePrice(w, official, gang.id);
      const mult = doctrine === 'syndicate' ? 1.6 : 2.6;
      const chance = doctrine === 'syndicate' ? 0.38 : 0.22;
      if (view < (doctrine === 'syndicate' ? 20 : 10) && finAfter.discretionaryCash > price * mult && rng.chance(chance)) {
        bribeOfficial(w, gang.id, official.id);
        break;
      }
    }
    // Employ payroll beat cops only when the 55% payroll cap & discretionary cash allow it
    // (capped at 1 core cop until illicit operations are running).
    const finCop = evaluateGangFinances(w, gang);
    const illicitRunningCount = ownedBuildings(w, gang.id).filter(
      (b) => !b.isHQ && b.cls === 'illegal' && b.state === 'trading' && b.fbiClosedWeek == null,
    ).length;
    const underFire = (gang.tacticalMo?.premisesAttacked ?? 0) >= 1 || underTrauma;
    const maxRoutineCops = Math.min(underFire ? 4 : 3, 1 + illicitRunningCount + (underFire ? 1 : 0));
    const copCashGate = underFire ? 1600 : 3500;
    if (
      gang.employedPoliceIds.length < maxRoutineCops &&
      canAffordPayrollExpansion(finCop, 200, 'policeRetainer') &&
      finCop.discretionaryCash > copCashGate &&
      rng.chance(underFire ? 0.65 : 0.35)
    ) {
      const office = nearestOffice(w, gang.id, w.blocks[0].center);
      if (office) {
        const here = w.lots[office.lotId].center;
        const officer = w.policeIds
          .map((id) => w.people[id])
          .filter((p) => p && p.status === 'active' && p.employedBy == null && !quitGangPayroll(p, gang.id))
          .sort((a, b) => dist(a.pos, here) - dist(b.pos, here))[0];
        if (officer) employPoliceOfficer(w, gang.id, officer.id);
      }
    }
  }

  // Stand for office when the moment comes. The original city follows the
  // planner's election task (0x6AFA90, below); compact cities keep the
  // remake's entry roll scaled for daily checks.
  if (w.cityLayout?.original) originalElectionCampaign(w, gang);
  else if (!gang.runningForOffice && canRunForOffice(w, gang.id) && rng.chance(0.35)) setRunForOffice(w, gang.id, true);
}

type Candidate = WorldState['election']['candidates'][number];

/** 0x4BCC50: the first candidate on the ballot with the most votes, none when
 * every count is 0 (it starts from 0 and takes only a strictly larger one). */
function pollLeader(w: WorldState, votes: (c: Candidate) => number): { c: Candidate; votes: number } | null {
  let top: { c: Candidate; votes: number } | null = null;
  for (const c of w.election.candidates) if (votes(c) > (top?.votes ?? 0)) top = { c, votes: votes(c) };
  return top;
}

/**
 * 0x6AFA90, AI planner task 0x32, run every AI week under the permanent root
 * 0x31 (docs/audit/2026-10-28/ai-incidents/review.md, "the election
 * campaign"). gang+0x4CB is the computer gang's "standing" flag, ours
 * `runningForOffice`; outside an election it is cleared (settleElectionCampaign).
 */
function originalElectionCampaign(w: WorldState, gang: Gang): void {
  if (!w.election.active) return;
  let votes = (c: Candidate) => c.votes;
  const fin = evaluateGangFinances(w, gang);
  if (!gang.runningForOffice) {
    if (
      territoryCount(w, gang.id) < electionBlocksRequired(w) ||
      w.election.weeksLeft < 3 ||
      fin.availableLiquidCash <= campaignWeeklyCost(w, gang.id) + fin.operatingReserve
    ) {
      if (pollLeader(w, votes)?.c.kind === 'gang') resetToStartingStances(w, gang);
      return;
    }
    if (gang.lawyerId == null || !setRunForOffice(w, gang.id, true).ok) return;
    const poll = originalElectionPoll(w);
    votes = (c) => poll?.votes.get(c.id) ?? 0;
    const top = pollLeader(w, votes), mine = poll?.votes.get(gang.bossId) ?? 0;
    if (!(top?.c.kind === 'gang' && top.c.gangId === gang.id) && mine * 5 <= 4 * (top?.votes ?? 0)) {
      setRunForOffice(w, gang.id, false);
      return;
    }
  }
  const leader = pollLeader(w, votes)?.c;
  if (!leader || (leader.kind === 'gang' && leader.gangId === gang.id)) return;
  if (leader.kind === 'gang') resetToStartingStances(w, gang);
  else if (gang.lawyerId != null) {
    const official = w.people[leader.id];
    const finBribe = evaluateGangFinances(w, gang);
    if (official && official.bribedBy !== gang.id && finBribe.discretionaryCash > bribePrice(w, official, gang.id)) {
      bribeOfficial(w, gang.id, official.id);
    }
  }
}

function resetToStartingStances(w: WorldState, gang: Gang): void {
  for (const other of Object.values(w.gangs)) {
    if (other.id === gang.id) continue;
    const start = stanceOfHostility(startingHostility(gang, other));
    if ((gang.offered[other.id] ?? 'peace') !== start) setDiplomacy(w, gang.id, other.id, start);
  }
}

function managePrisoners(w: WorldState, rng: Rng, gang: Gang): void {
  manageAiCaptives(w, rng, gang, aggression(gang));
  void interrogatePrisoner;
  void killPrisoner;
}

function manageEquipment(w: WorldState, rng: Rng, gang: Gang): void {
  const doctrine = gangDoctrine(w, gang);
  const atWar = Object.values(w.gangs).some(
    (g) => g.id !== gang.id && !g.eliminated && (gang.offered[g.id] === 'war' || gang.offered[g.id] === 'aggression'),
  );
  const teams = teamsOf(w, gang);
  if (!teams.length) return;

  // Spend ONLY `discretionaryCash` on firearms/explosives so `operatingReserve`
  // and `ventureSavings` (70% lock) are never cannibalized by gun binges.
  const fin = evaluateGangFinances(w, gang);
  const budget = atWar
    ? fin.discretionaryCash * (doctrine === 'enforcer' ? 0.78 : 0.7)
    : fin.discretionaryCash * (doctrine === 'enforcer' ? 0.55 : 0.4);
  let spent = 0;

  const total = (cache: Record<string, number>) => Object.values(cache).reduce((s, n) => s + n, 0);
  let armedCount = total(gang.weapons) + teams.reduce((s, t) => s + total(t.weapons), 0);
  let explosivesCount = (gang.weapons.explosives ?? 0) + teams.reduce((s, t) => s + (t.weapons.explosives ?? 0), 0);
  const bodies = gangManpower(w, gang);
  while (spent < budget && armedCount < bodies) {
    const choice = rng.weighted([
      { item: 'pistol' as const, weight: doctrine === 'enforcer' ? 3 : 5 },
      { item: 'shotgun' as const, weight: atWar || doctrine === 'enforcer' ? 4 : 1 },
      { item: 'rifle' as const, weight: atWar ? 3 : 1 },
      { item: 'tommy' as const, weight: (atWar && fin.discretionaryCash > 3500) || (doctrine === 'enforcer' && fin.discretionaryCash > 2500) ? 3 : 0 },
      {
        item: 'explosives' as const,
        weight:
          doctrine === 'syndicate'
            ? atWar && explosivesCount < 1
              ? 1
              : 0
            : explosivesCount < 2 && (atWar || doctrine === 'enforcer' || (gang.personality === 'aggressive' && fin.discretionaryCash > 2200))
              ? 2
              : 0,
      },
    ]);
    if (spent + WEAPONS[choice].cost > budget) break;
    const before = gang.cash;
    const res = buyWeapon(w, gang.id, choice);
    if (!res.ok) break;
    spent += before - gang.cash;
    armedCount++;
    if (choice === 'explosives') explosivesCount++;
  }

  // Vehicles: Enforcer Roadmap Venture 1 allows buying the 1st street car as soon as
  // `freeCashAboveReserve` covers it; additional/other-doctrine cars come out of `discretionaryCash`.
  const finCar = evaluateGangFinances(w, gang);
  const staffCars =
    (gang.staffVehicles?.lawyer ? 1 : 0) + (gang.staffVehicles?.accountant ? 1 : 0);
  const cars =
    total(gang.vehicles) + teams.reduce((s, t) => s + total(t.vehicles), 0) + staffCars;
  const hasCrewBulkCarrier =
    (gang.vehicles.truck ?? 0) +
      (gang.vehicles.panelVan ?? 0) +
      teams.reduce((s, t) => s + (t.vehicles.truck ?? 0) + (t.vehicles.panelVan ?? 0), 0) >
    0;
  const hasLargeSquad = teams.some((t) => t.memberIds.length + 1 >= 5);
  const hasHqArmoredLimo = (gang.vehicles.armoredLimo ?? 0) > 0;
  const carKind: keyof Gang['vehicles'] =
    doctrine === 'syndicate' && !hasHqArmoredLimo && finCar.discretionaryCash >= 15000
      ? 'armoredLimo'
      : doctrine === 'bootlegger' && !hasCrewBulkCarrier
        ? rng.chance(0.42)
          ? 'panelVan'
          : rng.chance(0.65)
            ? 'truck'
            : 'coupe'
        : (doctrine === 'enforcer' || hasLargeSquad) && finCar.discretionaryCash >= 6000
          ? hasLargeSquad && rng.chance(0.55)
            ? 'touringSedan'
            : rng.chance(0.45)
              ? 'speedster'
              : 'touringSedan'
          : rng.chance(0.68)
            ? 'coupe'
            : rng.chance(0.5)
              ? 'panelVan'
              : 'truck';
  const carCost = VEHICLES[carKind].cost;
  const illicitVenueCount = ownedBuildings(w, gang.id).filter(
    (b) => !b.isHQ && b.cls === 'illegal' && b.state === 'trading' && b.fbiClosedWeek == null,
  ).length;
  const hasIllicit = illicitVenueCount >= 1;
  const enforcerFirstCarReady =
    cars === 0 &&
    doctrine === 'enforcer' &&
    (hasIllicit || gang.cash >= 14000) &&
    finCar.freeCashAboveReserve >= carCost + 400;
  const maxDesiredCrewCars = illicitVenueCount < 2 ? 1 : teams.length + (doctrine === 'syndicate' ? 1 : 0);
  const hasSpecialistNeedingCar =
    (gang.lawyerId != null && !gang.staffVehicles?.lawyer) ||
    (gang.accountantId != null && !gang.staffVehicles?.accountant);
  const discretionaryCarReady =
    (cars < maxDesiredCrewCars && finCar.discretionaryCash >= carCost) ||
    (illicitVenueCount >= 2 && hasSpecialistNeedingCar && cars < teams.length + 1 && finCar.discretionaryCash >= carCost + 5500);
  if (enforcerFirstCarReady || discretionaryCarReady) {
    buyVehicle(w, gang.id, carKind);
  }

  // Push the cache out to the crews (keeping 1 HQ armoredLimo for the Boss when all crews already have wheels).
  for (const [wid, count] of Object.entries(gang.weapons)) {
    for (let i = 0; i < count; i++) {
      const team = teams[i % teams.length];
      transferWeapon(w, gang.id, wid as keyof Gang['weapons'], team.id, true);
    }
  }
  const specialistWantsCar =
    (gang.lawyerId != null && !gang.staffVehicles?.lawyer) ||
    (gang.accountantId != null && !gang.staffVehicles?.accountant);
  for (const [vid, count] of Object.entries(gang.vehicles)) {
    const kind = vid as keyof Gang['vehicles'];
    for (let i = 0; i < count; i++) {
      const allCrewsHaveWheels = teams.every((t) => total(t.vehicles) >= 1);
      if (kind === 'armoredLimo' && allCrewsHaveWheels && (gang.vehicles.armoredLimo ?? 0) <= 1) {
        break;
      }
      if (
        specialistWantsCar &&
        allCrewsHaveWheels &&
        (kind === 'coupe' || kind === 'speedster' || kind === 'touringSedan') &&
        (gang.vehicles[kind] ?? 0) <= 1
      ) {
        break;
      }
      const needy =
        teams.find(
          (t) => (t.vehicles.speedster ?? 0) + (t.vehicles.coupe ?? 0) + (t.vehicles.truck ?? 0) === 0,
        ) ?? teams[i % teams.length];
      transferVehicle(w, gang.id, kind, needy.id, true);
    }
  }
  manageStaffVehicles(w, gang);
}

function turfOverlapCount(w: WorldState, gangId: ID, otherId: ID): number {
  const myBlocks: Block[] = [];
  const seenMy = new Set<ID>();
  for (const b of allBuildings(w)) {
    if (b.state === 'destroyed') continue;
    if (b.ownerGangId === gangId || b.protection?.gangId === gangId) {
      if (!seenMy.has(b.blockId) && w.blocks[b.blockId]) {
        seenMy.add(b.blockId);
        myBlocks.push(w.blocks[b.blockId]);
      }
    }
  }
  if (!myBlocks.length) return 0;
  let overlap = 0;
  for (const b of allBuildings(w)) {
    if (b.state === 'destroyed') continue;
    const intel = buildingMapIntel(b, gangId);
    if (intel.ownerGangId !== otherId && intel.protectionGangId !== otherId) continue;
    const blk = w.blocks[b.blockId];
    if (!blk) continue;
    if (myBlocks.some((m) => Math.abs(m.gx - blk.gx) + Math.abs(m.gy - blk.gy) <= 2)) overlap++;
  }
  return overlap;
}

function manageDiplomacy(w: WorldState, rng: Rng, gang: Gang): void {
  const others = Object.values(w.gangs).filter((g) => g.id !== gang.id && !g.eliminated);
  if (!others.length) return;
  // The original city runs the original stance machine (0x6DD950) on the gang's
  // rolled profile; compact cities keep the remake's power-ratio & turf appetite.
  if (w.cityLayout?.original) {
    gang.aiProfile ??= rollOriginalProfile(w.options.opponents, rng);
    for (const [id, stance] of originalWeeklyStance(w, rng, gang))
      if ((gang.offered[id] ?? 'peace') !== stance) setDiplomacy(w, gang.id, id, stance);
    return;
  }
  const doctrine = gangDoctrine(w, gang);
  const hasIllicitVenue = hasEstablishedIllicitVenueOf(w, gang.id);
  const myPower = powerRating(w, gang);
  const now = campaignMinute(w);
  const graceOver = now >= Math.round(2.5 * FULL_DAY_MINUTES);
  const underTrauma = isUnderTrauma(w, gang);
  const kingpinId = evaluateVisibleKingpin(w, gang.id);
  let activeConflicts = others.filter((o) => {
    const s = gang.offered[o.id] ?? 'peace';
    const k = gang.known[o.id] ?? 'peace';
    return s === 'war' || s === 'aggression' || k === 'war' || k === 'aggression';
  }).length;
  const maxUnprovokedConflicts = underTrauma
    ? 0
    : gang.personality === 'aggressive' || doctrine === 'enforcer'
      ? 2
      : 1;

  // Evaluate softer pushover targets and visible Kingpins ahead of high-deterrence rivals.
  const orderedOthers = [...others].sort((a, b) => {
    const memA = gang.rivalMemory?.[a.id];
    const memB = gang.rivalMemory?.[b.id];
    const scoreA =
      (a.id === kingpinId ? 35 : 0) + (memA?.submissiveness ?? 0) - (memA?.deterrence ?? 0);
    const scoreB =
      (b.id === kingpinId ? 35 : 0) + (memB?.submissiveness ?? 0) - (memB?.deterrence ?? 0);
    return scoreB - scoreA || a.id - b.id;
  });

  for (const other of orderedOthers) {
    // Never escalate or break a binding truce in diplomatic administration.
    if (hasActiveTruce(w, gang.id, other.id)) continue;

    const theirPower = powerRating(w, other);
    const ratio = myPower / Math.max(1, theirPower);
    const current = gang.offered[other.id] ?? 'peace';
    const theirs = gang.known[other.id] ?? 'peace';
    const provoked = gang.aiGoal?.targetGangId === other.id;
    const grudges = activeVendettas(w, gang, other.id);
    const mem = gang.rivalMemory?.[other.id];
    const submissiveness = mem?.submissiveness ?? 0;
    const deterrence = mem?.deterrence ?? 0;
    const bothUnderdogsAgainstKingpin =
      kingpinId != null && kingpinId !== gang.id && other.id !== kingpinId;

    // Anti-Kingpin Underworld Balancing: non-allied underdogs settle bilateral wars cheaply
    // so they can focus raids, truck hijacks, and turf pressure against the >50% Kingpin!
    if (
      bothUnderdogsAgainstKingpin &&
      (current === 'war' || current === 'aggression' || theirs === 'war' || theirs === 'aggression')
    ) {
      const hasLtBloodGrudge = grudges.some(
        (v) => v.reason === 'killedLieutenant' || v.reason === 'brokenTruce',
      );
      if (maybeSendAiTruceOffer(w, rng, gang, other)) continue;
      if (!other.isPlayer && !hasLtBloodGrudge) {
        establishTruce(w, gang.id, other.id, ULTIMATUM_TRUCE_MINUTES);
        activeConflicts = Math.max(0, activeConflicts - 1);
        continue;
      }
      if (!hasLtBloodGrudge && current !== 'ceasefire' && current !== 'peace') {
        setDiplomacy(w, gang.id, other.id, 'ceasefire');
        activeConflicts = Math.max(0, activeConflicts - 1);
        continue;
      }
    }

    // Bleeding / multi-front AI gangs at war can offer a 7-day Paid Truce.
    if (current === 'war' || current === 'aggression' || theirs === 'war') {
      if (maybeSendAiTruceOffer(w, rng, gang, other)) continue;
    }

    // Active blood vendetta overrides peacetime restraint and escalates straight to war.
    if (grudges.length > 0) {
      if (current !== 'war') {
        setDiplomacy(w, gang.id, other.id, 'war');
        activeConflicts++;
      }
      continue;
    }

    // Hold stance steady while a 24h Ultimatum or Truce Offer is awaiting an answer.
    if (pendingOffersBetween(w, gang.id, other.id).length > 0) continue;

    // Retaliate first: nobody stays at peace with someone shooting at them.
    if (theirs === 'war') {
      if (current !== 'war') {
        setDiplomacy(w, gang.id, other.id, 'war');
        activeConflicts++;
      }
      continue;
    }
    if ((theirs === 'aggression' || provoked) && (current === 'peace' || current === 'alliance')) {
      const reply = gang.personality === 'passive' || underTrauma ? 'ceasefire' : 'aggression';
      setDiplomacy(w, gang.id, other.id, reply);
      if (reply === 'aggression') activeConflicts++;
      continue;
    }

    // Never start unprovoked conflicts with fellow underdogs while a >50% Kingpin dominates the city.
    if (bothUnderdogsAgainstKingpin) continue;

    // Direct block encroachment onto established turf (`>= 2` holdings): issue a 24h Ultimatum first
    // (unless deterred by heavy prior retaliation from `other`).
    if ((current === 'peace' || current === 'ceasefire') && gang.personality !== 'passive' && deterrence < 65) {
      const encroached = findEncroachedTurfBlock(w, gang, other.id);
      if (encroached && issueTurfUltimatumOffer(w, gang.id, other.id, encroached.blockId).ok) {
        continue;
      }
    }

    // Aggressive / Enforcer bosses press repeat steeper ultimatums against known pushovers (`submissiveness >= 28`)!
    if (
      (current === 'peace' || current === 'ceasefire') &&
      submissiveness >= 28 &&
      deterrence < 35 &&
      !underTrauma &&
      (gang.personality === 'aggressive' || doctrine === 'enforcer') &&
      rng.chance(0.55)
    ) {
      if (issueTurfUltimatumOffer(w, gang.id, other.id).ok) continue;
    }

    if ((ratio < 0.6 || underTrauma) && (current === 'war' || current === 'aggression') && rng.chance(0.4)) {
      setDiplomacy(w, gang.id, other.id, 'ceasefire');
      continue;
    }
    if (gang.personality === 'passive' || underTrauma) {
      if (current !== 'peace' && theirs === 'peace' && rng.chance(0.25)) {
        setDiplomacy(w, gang.id, other.id, 'peace');
      }
      continue;
    }

    // Empire-Before-Total-War Pacing: in Weeks 1–2, hold off unprovoked war escalation
    // until at least 1 illicit revenue venue is established (unless retaliating/encroached above).
    if (w.week <= 2 && !hasIllicitVenue && other.id !== kingpinId) continue;

    const minRatio = other.id === kingpinId ? 0.52 : 0.75;
    if (!graceOver || ratio < minRatio) continue;

    const overlap = turfOverlapCount(w, gang.id, other.id);
    const hostility = (gang.aiHostility?.[other.id] ?? 35) / 100;
    const doctrineDrive =
      doctrine === 'enforcer' && overlap > 0
        ? 0.08
        : doctrine === 'syndicate'
          ? -0.04
          : 0;
    const memoryDrive =
      (submissiveness / 100) * (gang.personality === 'aggressive' || doctrine === 'enforcer' ? 0.28 : 0.14) -
      (deterrence / 100) * 0.45 +
      (other.id === kingpinId ? 0.26 : 0);
    const drive =
      aggression(gang, w) * 0.22 +
      Math.min(0.24, overlap * 0.06) +
      Math.max(0, ratio - 0.85) * 0.25 +
      Math.max(0, hostility - 0.35) * 0.2 +
      doctrineDrive +
      memoryDrive;
    if (drive <= 0.04) continue;

    if (current === 'peace' && activeConflicts < maxUnprovokedConflicts) {
      if ((overlap > 0 || ratio >= 0.92 || other.id === kingpinId || w.week >= 2) && rng.chance(Math.min(0.5, drive))) {
        if ((overlap > 0 || submissiveness >= 25) && issueTurfUltimatumOffer(w, gang.id, other.id).ok) {
          continue;
        }
        setDiplomacy(w, gang.id, other.id, 'ceasefire');
      }
    } else if (current === 'ceasefire' && activeConflicts < maxUnprovokedConflicts) {
      if (rng.chance(Math.min(0.48, drive))) {
        if (deterrence < 55 && issueTurfUltimatumOffer(w, gang.id, other.id).ok) {
          continue;
        }
        setDiplomacy(w, gang.id, other.id, 'aggression');
        activeConflicts++;
      }
    } else if (current === 'aggression' && (ratio >= 0.95 || other.id === kingpinId)) {
      if ((overlap >= 2 || gang.personality === 'aggressive' || other.id === kingpinId) && rng.chance(0.25)) {
        setDiplomacy(w, gang.id, other.id, 'war');
      }
    }
  }
}

export function manageProperty(w: WorldState, rng: Rng | undefined, gang: Gang, teamIds: ID[]): void {
  advanceGangVenture(w, rng, gang, teamIds);
}

function manageLaborUnions(w: WorldState, rng: Rng, gang: Gang): void {
  const fin = evaluateGangFinances(w, gang);
  // Settle any crippling strike on an industrial brewery/depot front when flush with cash.
  if (fin.discretionaryCash >= 2400) {
    const struckCritical = ownedBuildings(w, gang.id).find(
      (b) => b.cls !== 'illegal' && isBuildingOnStrike(w, b) && (b.hidesId != null || isStorageSite(b)),
    );
    if (struckCritical) {
      settleWildcatStrike(w, gang.id, struckCritical.id);
    }
  }

  const unions = controlledUnionsOf(w, gang.id);
  if (!unions.length) return;

  const others = Object.values(w.gangs).filter((g) => g.id !== gang.id && !g.eliminated);
  if (!others.length) return;

  const kingpinId = evaluateVisibleKingpin(w, gang.id);
  const rankedRivals = [...others].sort((a, b) => {
    const score = (r: Gang) => {
      const stance = gang.offered[r.id] ?? 'peace';
      const theirStance = gang.known[r.id] ?? 'peace';
      const warScore =
        stance === 'war' || theirStance === 'war'
          ? 60
          : stance === 'aggression' || theirStance === 'aggression'
            ? 35
            : 0;
      const kpScore = r.id === kingpinId ? 45 : 0;
      return warScore + kpScore + (gang.aiHostility?.[r.id] ?? 0) * 0.4 + powerRating(w, r) * 0.02;
    };
    return score(b) - score(a) || a.id - b.id;
  });
  const embargoTarget = rankedRivals[0];
  for (const union of unions) {
    if (embargoTarget && union.embargoGangId !== embargoTarget.id) {
      setUnionEmbargo(w, gang.id, union.id, embargoTarget.id);
    }
  }

  const readyUnion = readyUnionForWildcatStrike(w, gang.id);
  if (!readyUnion || gang.cash < 4500 || fin.discretionaryCash < 1600 || !rng.chance(0.45)) return;

  const rivalSet = new Set(
    rankedRivals
      .filter((r) => !hasActiveTruce(w, gang.id, r.id))
      .map((r) => r.id),
  );
  if (!rivalSet.size) return;

  const strikeCandidates = allBuildings(w)
    .filter((b) => {
      if ((b.knowledge[gang.id] ?? 0) < 2) return false;
      const intel = buildingMapIntel(b, gang.id);
      if (intel.ownerGangId == null || !rivalSet.has(intel.ownerGangId)) return false;
      return isEligibleWildcatStrikeTarget(w, gang.id, b);
    })
    .sort((a, b) => {
      const val = (site: Building) =>
        (site.hidesId != null ? 50 : 0) +
        (isStorageSite(site) ? 35 : 0) +
        (BUILDING_BY_ID[site.typeId]?.profit ?? 0) * 0.05;
      return val(b) - val(a) || a.id - b.id;
    });

  if (strikeCandidates.length > 0) {
    callWildcatStrike(w, gang.id, strikeCandidates[0].id);
  }
}
