import { originalWeeklyStance, rollOriginalProfile, stanceOfHostility, startingHostility } from './aiStance';
import { cityBlockAt } from './cityLayout';
import { campaignMinute, FULL_DAY_MINUTES, hourOfDay } from './calendar';
import {
  buyVehicle,
  buyWeapon,
  cancelOrder,
  hireRecruit,
  issueStreetOrder,
  moveToTeam,
  sellBuilding,
  sellVehicle,
  sellWeapon,
  issueOrder,
  promote,
  setDiplomacy,
  setRunForOffice,
  bribeOfficial,
  bribePrice,
  employPoliceOfficer,
  toggleEvadeTax,
  transferVehicle,
  transferWeapon,
  interrogatePrisoner,
  killPrisoner,
  nearTerritory,
  BUY_REACH_BLOCKS,
  repairBuilding,
  setTrading,
} from './api';
import { CELL, MAX_TEAMS, MAX_TEAM_SIZE, ORDERS, WEAPONS } from './constants';
import { BUILDING_BY_ID, ILLEGAL_TYPES } from './data/buildings';
import { blockAtPos } from './events';
import { nearestOffice, premisesAskingPrice } from './execution';
import { isStorageSite } from './goodsStorage';
import { crewHasFirearm, crewWeaponLoadout } from './orderStaffing';
import { centreLotNeedsFront, purchasablePremisesType } from './premises';
import { buildingMapIntel, personMapPosition } from './mapIntel';
import type { Rng } from './rng';
import { campaignWeeklyCost, canRunForOffice, electionBlocksRequired } from './systems/politics';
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
} from './world';
import { peopleList } from './entityLists';
import { quitGangPayroll } from './payrollMark';
import { actOnAuditFindings, manageAccountantAudits, manageStaffVehicles } from './ai/auditsAndStaff';
import {
  activeVendettas,
  evaluateHonestAttribution,
  findEncroachedTurfBlock,
  hasActiveTruce,
  issueTurfUltimatumOffer,
  maybeSendAiTruceOffer,
  pendingOffersBetween,
} from './ai/diplomacyWarfare';
import { gangDoctrine, type LiveJob } from './ai/doctrines';
import {
  buildHostageAndKidnapCrewJobs,
  manageAiCaptives,
  maybeTraceCaptiveViaSnitch,
  stampAiKidnapCooldown,
} from './ai/hostageWarfare';
import { buildLegalCrewJobs, lawyerIdleForVisit, manageLegalWarfare } from './ai/legalWarfare';
import {
  analyzeGangSupplyChain,
  manageFreight,
  pickFreightCorridorAmbush,
  sabotageDoctrineOrderBias,
  scoreIllegalSetupForGang,
  scorePremisesAcquisitionForGang,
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

function aggression(gang: Gang): number {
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
      case 'pressureWitness': return 18;
      case 'bribe': return 16;
      case 'torch':
      case 'bomb':
      case 'smashUp':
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
  if (!lieutenant || lieutenant.status === 'dead' || lieutenant.status === 'jailed' || lieutenant.status === 'kidnapped') return false;
  if (team.orderIds.some(id => w.orders[id] && openOrder(w.orders[id].state))) return false;
  return ![team.lieutenantId, ...team.memberIds].some(id => w.people[id]?.streetOrder || w.people[id]?.resumeOrderId != null);
}

const LIVE_GOAL_MINUTES = 6 * 60;
const LAW_SIGHT_RADIUS = CELL * 3;

/** A gang can notice an actual responder or FBI agent only near its own
 * people or premises. Assignment targets and investigation data stay private. */
function observedLaw(w: WorldState, gang: Gang): Person[] {
  const witnesses = gangMembers(w, gang).filter(p => p.status === 'active' && p.buildingId == null)
    .map(p => p.pos);
  for (const b of ownedBuildings(w, gang.id)) witnesses.push(w.lots[b.lotId].center);
  return [...w.policeIds, ...w.fbiIds].map(id => w.people[id]).filter((p): p is Person =>
    !!p && p.status === 'active' && p.buildingId == null &&
    (p.emergencyResponse?.kind === 'police' || !!p.fbiAssignment || !!p.policeTask) &&
    witnesses.some(pos => dist(pos, p.pos) <= LAW_SIGHT_RADIUS));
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
  'smashUp', 'torch', 'bomb', 'raid', 'hijack', 'kill', 'kidnap',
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
  const law = observedLaw(w, gang);
  const goal = liveGoal(w, gang, law);
  const timePhase = aiTimePhase(w);
  const now = campaignMinute(w);

  // Specialist & snitch intelligence runs even when all street crews are busy or detained.
  actOnAuditFindings(w, gang);
  manageStaffVehicles(w, gang);
  manageLegalWarfare(w, rng, gang, false);
  manageAccountantAudits(w, gang);
  maybeTraceCaptiveViaSnitch(w, rng, gang);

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
  const hasStorage = allBuildings(w).some(
    (b) => b.ownerGangId === gang.id && b.state === 'trading' && isStorageSite(b),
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
    for (const b of ownedBuildings(w, gang.id)) {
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
      const collectionBase = (goal.kind === 'income' ? 132 : 88) + Math.min(28, batch.length * 6 + dueCollections.length * 2);
      jobs.push({
        input: { teamId: -1, type: 'collectProtection', buildingIds: batch.map(x => x.id), opts: { manpower: 1 } },
        siteId: seedSite.id,
        blockId: seedSite.blockId,
        base: collectionBase,
      });
    }
  }

  // Warehouse export runs when contraband stock accumulates and a crew has a truck.
  const anyCrewHasTruck = teams.some((t) => (t.vehicles.truck ?? 0) > 0);
  if (anyCrewHasTruck) {
    for (const wh of ownedBuildings(w, gang.id)) {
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

  for (const b of sites) {
    if (b.state !== 'trading') continue;

    // Unknown ownership or protection is not evidence that a site is free.
    // Scout first; the API may still refuse an attempted extortion if intel is stale.
    const intel = buildingMapIntel(b, gang.id);
    if ((b.knowledge[gang.id] ?? 0) >= 2 && intel.ownerGangId == null && intel.protectionGangId == null &&
      !ordered.get('extort')?.has(b.id))
      jobs.push({
        input: { teamId: -1, type: 'extort', buildingIds: [b.id], opts: { manpower: 1 } },
        siteId: b.id,
        blockId: b.blockId,
        base: (goal.kind === 'expand' ? 105 : 55) + (doctrine === 'enforcer' ? 12 : 0),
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

  // Rival operations across all mapped city sites: weighted by economic bottleneck
  // leverage (`brewery`, depots, `casino`, `brothel`, `speakeasy`) and doctrine.
  const hijackQueued = ordered.has('hijack');
  if (hostileRivals.size > 0 && nightStrikeReady) {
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
        const aggBoost = Math.round(aggression(gang) * 16) + bottleneck + vendettaBoost;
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
      } else if (rivalProtector != null) {
        const grudges = activeVendettas(w, gang, rivalProtector);
        const vendettaBoost = grudges.some((v) => v.reason === 'killedLieutenant' || v.reason === 'brokenTruce')
          ? 38
          : grudges.length > 0
            ? 24
            : 0;
        const aggBoost = Math.round(aggression(gang) * 16) + vendettaBoost;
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
        jobs.push({
          input: { teamId: -1, type: 'hijack', pos: corridor.pos, opts: { manpower: 2 } },
          siteId: corridor.anchorBuilding.id,
          blockId: ambushBlkId,
          base:
            98 +
            Math.round(aggression(gang) * 16) +
            corridor.leverage +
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
          o.type === 'kill' &&
          o.targetPersonId === quarry.id,
      );
      if (alreadyHunted) continue;
      vendettaMarkedIds.add(quarry.id);
      const blkId = blockAtPos(w, anchorPos) ?? homeOffice?.blockId ?? 0;
      const feudBonus = v.reason === 'killedLieutenant' ? 52 : 34;
      const needsHunt = mapPos == null && !streetSpotted;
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
      const aggBoost = Math.round(aggression(gang) * 20) + (doctrine === 'syndicate' ? 14 : 0) + vendettaBoost;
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

  let localExploreCount = 0;
  const nearIds = new Set<ID>();
  for (const block of near) {
    nearIds.add(block.id);
    if (explored.has(block.id)) continue;
    const unknown = buildingsOfBlock(w, block).filter(b => b.cls !== 'empty' && b.cls !== 'illegal' &&
      (b.knowledge[gang.id] ?? 0) < 2).length;
    if (unknown) {
      localExploreCount++;
      jobs.push({ input: { teamId: -1, type: 'explore', blockIds: [block.id], opts: { manpower: 1 } },
        blockId: block.id, base: (goal.kind === 'expand' ? 75 : 30) + Math.min(unknown, 8) });
    }
  }
  // Once immediate neighborhood blocks are mapped, scout outward across the city to discover rival turf.
  if (localExploreCount < 2) {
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
      jobs.push({
        input: { teamId: -1, type: 'explore', blockIds: [blk.id], opts: { manpower: 1 } },
        blockId: blk.id,
        base: (goal.kind === 'expand' ? 68 : 28) + Math.min(unknown, 8),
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
      DESTRUCTIVE_RIVAL_ORDERS.has(job.input.type) ||
      job.input.type === 'pressureWitness' ||
      job.input.type === 'bribe';
    const travel = crossTownPriority
      ? Math.min(rawTravel, 4) + Math.max(0, rawTravel - 4) * 0.25
      : rawTravel;
    const nominalProfit = job.siteId == null ? 0 : BUILDING_BY_ID[w.buildings[job.siteId].typeId]?.profit ?? 0;
    const violent = ['extort', 'smashUp', 'torch', 'bomb', 'raid', 'hijack', 'kidnap', 'kill'].includes(job.input.type);
    const risk = violent
      ? law.filter(p => dist(p.pos, pos) <= LAW_SIGHT_RADIUS).length * (timePhase === 'night' ? 55 : 95)
      : 0;
    const rawClockBias = aiDayNightOrderBias(job.input.type, timePhase);
    const clockBias = job.base >= 240 ? Math.max(0, rawClockBias) : rawClockBias;
    const stopCount = Math.max(1, job.input.buildingIds?.length ?? 1);
    const jitter = rng ? rng.range(-2.5, 2.5) : 0;
    return job.base + clockBias + Math.min(12, nominalProfit / 1000) + (nearbyHoldings.get(block.id) ?? 0) * 5 - travel * 7 -
      (ORDERS[job.input.type].minutesPerTarget * stopCount) / 55 - risk + jitter;
  };

  const hasUrgentCrewJob = jobs.some((j) => j.base >= 145);
  const ownedNonHqCount = productivePremisesCount(w, gang.id);
  const hasOwnedEmptyCentreLot = ownedBuildings(w, gang.id).some(
    (b) => b.cls === 'empty' && w.lots[b.lotId]?.index === 4,
  );
  const wantPropertyExpansion =
    goal.kind === 'expand' || ownedNonHqCount < 4 || hasOwnedEmptyCentreLot;
  for (const team of teams) {
    // Done jobs remain in the weekly report, but no longer consume a live crew's
    // capacity. issueOrder still validates the next job's actual size.
    team.timeUsed = 0;
    if (
      !hasUrgentCrewJob &&
      goal.kind !== 'layLow' &&
      (timePhase === 'day' || timePhase === 'transition') &&
      wantPropertyExpansion &&
      gang.cash >= 3000 &&
      rng
    ) {
      manageProperty(w, rng, gang, [team.id]);
      if (!idleCrew(w, team)) continue;
    }
    for (let attempt = 0; attempt < 6 && jobs.length; attempt++) {
      let best = -1, bestScore = -Infinity;
      for (let i = 0; i < jobs.length; i++) {
        const candidateType = jobs[i].input.type;
        if ((jobs[i].input.opts?.manpower ?? 1) > team.memberIds.length + 1) continue;
        if (candidateType === 'export' && (team.vehicles.truck ?? 0) <= 0) continue;
        if (candidateType === 'bomb' && (team.weapons.explosives ?? 0) <= 0 && (gang.weapons.explosives ?? 0) <= 0) continue;
        if (candidateType === 'kill' && !crewHasFirearm(team) && crewWeaponLoadout(w, team).size === 0) continue;
        if (goal.kind === 'layLow' && jobs[i].base < 240) {
          if (candidateType !== 'explore' && candidateType !== 'bribe' && candidateType !== 'pressureWitness') continue;
          if (law.some(p => dist(p.pos, w.blocks[jobs[i].blockId].center) <= LAW_SIGHT_RADIUS)) continue;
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
    (b) => !b.isHQ && b.cls !== 'empty' && b.state !== 'destroyed' && b.fbiClosedWeek == null,
  ).length;
}

/** Periodic gang-level administration for one computer-controlled gang
 * (`autopilot` includes the demo player gang in Attract Mode). Live crew orders
 * are dispatched continuously by `planIdleCrews`. */
export function planGang(w: WorldState, rng: Rng, gang: Gang, autopilot = false): void {
  if (gang.eliminated || (gang.isPlayer && !autopilot)) return;
  const boss = w.people[gang.bossId];
  if (!boss || boss.status === 'dead') return;

  manageCashflow(w, gang);
  manageRepairs(w, gang);
  actOnAuditFindings(w, gang);

  // Prioritize revenue-generating premises & illegal back-lot setups before
  // luxury payroll/specialist/vehicle spending drains expansion seed capital.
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

/**
 * Payroll before everything. A boss short of cash sells the guns, then the
 * cars, then a shop — exactly what the manual tells the player to do — rather
 * than letting his people go unpaid until they walk out.
 */
/** Mend what was smashed or burned, and open again what was shut, while the
 *  wages are covered: a torched shop otherwise stood idle for good. */
function manageRepairs(w: WorldState, gang: Gang): void {
  const reserve = gangManpower(w, gang) * 220;
  for (const b of ownedBuildings(w, gang.id)) {
    if (b.state === 'damaged' && b.repairCompleteWeek == null && gang.cash - b.repairCost > reserve) repairBuilding(w, gang.id, b.id);
  }
  // Fronts first: a hidden business opens only behind a trading front.
  const shut = ownedBuildings(w, gang.id).filter((b) => b.state === 'ceased' && b.fbiClosedWeek == null);
  shut.sort((x, y) => Number(x.cls === 'illegal') - Number(y.cls === 'illegal'));
  for (const b of shut) setTrading(w, gang.id, b.id, true);
}

function manageCashflow(w: WorldState, gang: Gang): void {
  const wageBill = gangMembers(w, gang)
    .filter((p) => p.role !== 'boss')
    .reduce((sum, p) => sum + p.pay, 0);
  const target = wageBill * 2 + 500;
  if (gang.cash >= target) return;

  for (const wid of ['pistol', 'shotgun', 'rifle', 'tommy'] as (keyof Gang['weapons'])[]) {
    while (gang.cash < target && (gang.weapons[wid] ?? 0) > 0) {
      if (!sellWeapon(w, gang.id, wid).ok) break;
    }
    for (const t of teamsOf(w, gang)) {
      while (gang.cash < target && (t.weapons[wid] ?? 0) > 0) {
        if (!sellWeapon(w, gang.id, wid, t.id).ok) break;
      }
    }
  }
  for (const vid of ['coupe', 'truck', 'speedster'] as (keyof Gang['vehicles'])[]) {
    // Loaded trucks can survive the weekend. A refused sale leaves inventory
    // unchanged; try other assets instead of retrying the same vehicle forever.
    while (gang.cash < target && (gang.vehicles[vid] ?? 0) > 0) {
      if (!sellVehicle(w, gang.id, vid).ok) break;
    }
    for (const t of teamsOf(w, gang)) {
      while (gang.cash < target && (t.vehicles[vid] ?? 0) > 0) {
        if (!sellVehicle(w, gang.id, vid, t.id).ok) break;
      }
    }
  }
  if (gang.cash >= target) return;

  // Then the least valuable premises that is not the headquarters.
  const sellable = ownedBuildings(w, gang.id)
    .filter((b) => !b.isHQ && b.hidesId == null && b.cls !== 'empty')
    .sort((a, b) => (BUILDING_BY_ID[a.typeId]?.profit ?? 0) - (BUILDING_BY_ID[b.typeId]?.profit ?? 0));
  for (const b of sellable) {
    if (gang.cash >= target) break;
    sellBuilding(w, gang.id, b.id);
  }
}

function freeHoodForReassignment(p: Person | undefined): p is Person {
  return !!p && p.status === 'active' && p.role === 'hood' &&
    p.orderId == null && !p.streetOrder && p.resumeOrderId == null && !p.vehicleKey && p.buildingId == null;
}

function manageStaff(w: WorldState, rng: Rng, gang: Gang): void {
  // Hire recruits prudently while early revenue premises are still being established,
  // preventing early payroll bloat from starving property expansion.
  const premisesCount = productivePremisesCount(w, gang.id);
  const maxEarlyHoods = premisesCount < 3 && gang.cash < 14000 ? 6 : 11;
  const expansionSeedReserve = premisesCount < 3 ? 2800 : 0;
  const desperate = gangManpower(w, gang) < 2;
  for (const id of [...gang.recruitIds]) {
    const p = w.people[id];
    if (!p || p.gangId != null) {
      gang.recruitIds = gang.recruitIds.filter((x) => x !== id);
      continue;
    }
    if (!desperate && gangManpower(w, gang) >= maxEarlyHoods) break;
    if (gang.cash - expansionSeedReserve < p.payDemand * (desperate ? 1.5 : 4)) break;
    const teams = teamsOf(w, gang)
      .filter((t) => w.people[t.lieutenantId]?.status === 'active' && t.memberIds.length < MAX_TEAM_SIZE - 1)
      .sort((a, b) => a.memberIds.length - b.memberIds.length || a.id - b.id);
    const room = teams[0];
    hireRecruit(w, gang.id, id, room ? 'team' : 'pool', room?.id);
  }

  // Promote a second/third lieutenant once manpower and cash support parallel crews,
  // drawing from either the pool or an idle crew with 3+ hoods ('enforcer' promotes earlier).
  const doctrine = gangDoctrine(w, gang);
  const totalManpower = gangManpower(w, gang);
  const secondCrewCash = doctrine === 'enforcer' ? 3400 : 4200;
  const thirdCrewCash = doctrine === 'enforcer' ? 7200 : 8500;
  const wantSecondCrew = gang.teamIds.length < 2 && totalManpower >= 4 && gang.cash >= secondCrewCash;
  const wantThirdCrew =
    gang.teamIds.length === 2 &&
    totalManpower >= (doctrine === 'enforcer' ? 7 : 8) &&
    gang.cash >= thirdCrewCash;
  const wantSparePoolCrew = gang.teamIds.length < MAX_TEAMS && gang.poolIds.length >= 3 && gang.cash > secondCrewCash;
  if (wantSecondCrew || wantThirdCrew || wantSparePoolCrew) {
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

  // Reserves include the extra starting hoods. Put them to work after any
  // promotion, filling the smallest crew first instead of leaving them idle.
  for (const id of [...gang.poolIds]) {
    const p = w.people[id];
    if (!freeHoodForReassignment(p)) continue;
    const room = teamsOf(w, gang)
      .filter(t => w.people[t.lieutenantId]?.status === 'active' && t.memberIds.length < MAX_TEAM_SIZE - 1)
      .sort((a, b) => a.memberIds.length - b.memberIds.length || a.id - b.id)[0];
    if (!room) break;
    moveToTeam(w, gang.id, id, room.id);
  }

  // Balance lopsided idle crews so newly promoted lieutenants get working muscle.
  for (let pass = 0; pass < 4; pass++) {
    const idleTeams = teamsOf(w, gang).filter(t => idleCrew(w, t));
    if (idleTeams.length < 2) break;
    idleTeams.sort((a, b) => a.memberIds.length - b.memberIds.length || a.id - b.id);
    const smallest = idleTeams[0];
    const largest = idleTeams[idleTeams.length - 1];
    if (largest.memberIds.length - smallest.memberIds.length < 2) break;
    const transferable = largest.memberIds.map(id => w.people[id]).find(freeHoodForReassignment);
    if (!transferable) break;
    if (!moveToTeam(w, gang.id, transferable.id, smallest.id).ok) break;
  }

  // Keep people paid — an AI that starves its hoods simply falls apart.
  for (const t of teamsOf(w, gang)) {
    for (const id of [t.lieutenantId, ...t.memberIds]) {
      const p = w.people[id];
      if (!p) continue;
      if (p.pay < p.payDemand && gang.cash > p.payDemand * 3) p.pay = p.payDemand;
    }
  }
  void rng;
}

function manageSpecialists(w: WorldState, rng: Rng, gang: Gang): void {
  const doctrine = gangDoctrine(w, gang);
  const premisesCount = productivePremisesCount(w, gang.id);
  const specCount = (gang.accountantId != null ? 1 : 0) + (gang.lawyerId != null ? 1 : 0);
  const urgentLegalCrisis =
    Object.values(w.cases).some((c) => c.gangId === gang.id && (c.status === 'awaiting' || c.status === 'onTrial')) ||
    peopleList(w).some((p) => p.gangId === gang.id && p.status === 'arrested');
  const firstSpecGate = premisesCount >= 3 ? (doctrine === 'syndicate' ? 4200 : 5500) : 6800;
  const secondSpecGate = premisesCount >= 3 ? (doctrine === 'syndicate' ? 5800 : 7200) : 11500;
  const gate = specCount === 0 ? firstSpecGate : secondSpecGate;
  const wantAccountant = gang.accountantId == null && gang.cash > gate;
  const wantLawyer =
    gang.lawyerId == null && (gang.cash > gate || (urgentLegalCrisis && gang.cash > 3600));

  if (wantAccountant || wantLawyer) {
    const underLegalHeat =
      w.crimes.some((c) => c.gangId === gang.id && c.reported && c.police?.stage !== 'closed') ||
      Object.values(w.cases).some((c) => c.gangId === gang.id);
    const free = peopleList(w).filter(
      (p) =>
        p.gangId == null &&
        p.status === 'active' &&
        ((wantAccountant && p.role === 'accountant') || (wantLawyer && p.role === 'lawyer')),
    );
    if (free.length) {
      const pick = free.sort((a, b) => {
        if (underLegalHeat && (a.role === 'lawyer') !== (b.role === 'lawyer')) {
          return a.role === 'lawyer' ? -1 : 1;
        }
        return b.skills.intelligence - a.skills.intelligence;
      })[0];
      hireRecruit(w, gang.id, pick.id, 'pool');
    }
  }

  if (gang.accountantId != null && !gang.evadingTax && gang.lastWeekIncome.legal > 1500) {
    toggleEvadeTax(w, gang.id);
  }

  manageStaffVehicles(w, gang);
  manageLegalWarfare(w, rng, gang, true);
  manageAccountantAudits(w, gang);

  // Keep the officials sweet when the heat rises (daily-scaled and gated on free lawyer & business base).
  if (gang.lawyerId != null && lawyerIdleForVisit(w, gang) && (premisesCount >= 3 || gang.cash > 12000)) {
    const mayor = w.people[w.mayorId];
    const chief = w.people[w.policeChiefId];
    for (const official of [chief, mayor]) {
      if (!official) continue;
      const view = official.opinion[gang.id] ?? 0;
      const price = bribePrice(w, official, gang.id);
      const mult = doctrine === 'syndicate' ? 2.8 : 4;
      const chance = doctrine === 'syndicate' ? 0.38 : 0.22;
      if (view < (doctrine === 'syndicate' ? 20 : 10) && gang.cash > price * mult && rng.chance(chance)) {
        bribeOfficial(w, gang.id, official.id);
        break;
      }
    }
    // A couple of officers on the payroll near home when area tour hasn't filled slots.
    if (gang.employedPoliceIds.length < 3 && gang.cash > 11000 && rng.chance(0.35)) {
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
 * - Not standing, and under the blocks needed (0x902894), past phase 3 (fewer
 *   than 3 weeks left) or with no more cash than the week's campaign cost
 *   (0x6DD210 / 0x902814): if a gang's boss (class 0x1E) leads the poll, the
 *   "stance 4 toward his gang" below. Nothing else.
 * - Otherwise without a lawyer (gang+0x48C): task 0x27, "Recruit a lawyer"
 *   (0x676D60). Not ported: its affordability gate reads takings and wage
 *   lanes the remake does not keep; manageSpecialists hires lawyers its own way.
 * - Otherwise it enters (0x4BC040) and withdraws at once (0x4BC0A0) unless it
 *   leads or has more than four-fifths of the leader's votes. Kept in, it sets
 *   the flag and loops straight into the standing branch the same week.
 * - Standing, and not the leader: a gang's boss leading gets the stance-4
 *   write; a civic leader gets task 0x24, "Bribe" (0x4B3970: order 0x29,
 *   bribe officials, through the lawyer, when the price is under the week's
 *   planning budget gang+0x518). Then task 0x25, "Donate" (0x4B35F0), not
 *   ported: see the review.
 * Nothing here draws the RNG.
 */
function originalElectionCampaign(w: WorldState, gang: Gang): void {
  if (!w.election.active) return;
  // The ballot as polled this week; 0x4BCC50 recounts on every call, which
  // differs only by what changed since the weekly poll.
  let votes = (c: Candidate) => c.votes;
  if (!gang.runningForOffice) {
    if (territoryCount(w, gang.id) < electionBlocksRequired(w) || w.election.weeksLeft < 3 ||
      gang.cash <= campaignWeeklyCost(w, gang.id)) {
      if (pollLeader(w, votes)?.c.kind === 'gang') resetToStartingStances(w, gang);
      return;
    }
    if (gang.lawyerId == null || !setRunForOffice(w, gang.id, true).ok) return;
    // Entered: the poll is recounted with the new candidate on the ballot.
    const poll = originalElectionPoll(w);
    votes = c => poll?.votes.get(c.id) ?? 0;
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
    // Task 0x24 on the civic leader, if it can be afforded (cash for the budget).
    const official = w.people[leader.id];
    if (official && official.bribedBy !== gang.id && gang.cash > bribePrice(w, official, gang.id)) bribeOfficial(w, gang.id, official.id);
  }
}

/**
 * What 0x6AFA90 does when a gang's boss leads the poll. It writes stance 4
 * (War) toward his gang, then calls 0x6DDE60, the weekly commit of a gang's
 * pending stances: last week's row (+0x4C3) takes the current one, War
 * included, and the current row (+0x4BB) takes the pending row (+0x4BF). For
 * a computer gang only the setup 0x6CBE10 writes +0x4BF, with its starting
 * stances, so the War is overwritten at once and the gang stands at its
 * starting stance toward every gang until next week's stance machine. The
 * attack task 0x1A it then makes on the leader's gang (0x73A3D0) gives up at
 * once (returns 2) at Peace, so it goes ahead only against the player when the
 * gang started at Cease-fire or worse toward him; that attack planning is not
 * ported (no planner tree).
 */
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

  // Never spend the wage bill (or early property seed money) on hardware.
  const premisesCount = productivePremisesCount(w, gang.id);
  const expansionSeed = premisesCount < 3 && !atWar && gang.cash < 15000 ? 2400 : 0;
  const reserve = gangManpower(w, gang) * 220 + 1000 + expansionSeed;
  const spare = Math.max(0, gang.cash - reserve);
  const budget = atWar
    ? spare * (doctrine === 'enforcer' ? 0.58 : 0.5)
    : spare * (doctrine === 'enforcer' ? 0.34 : 0.22);
  let spent = 0;

  // What the gang owns is in its cache and with its crews (the cache is
  // handed out every week, so counting it alone bought more every week).
  const total = (cache: Record<string, number>) => Object.values(cache).reduce((s, n) => s + n, 0);
  let armedCount = total(gang.weapons) + teams.reduce((s, t) => s + total(t.weapons), 0);
  let explosivesCount = (gang.weapons.explosives ?? 0) + teams.reduce((s, t) => s + (t.weapons.explosives ?? 0), 0);
  const bodies = gangManpower(w, gang);
  while (spent < budget && armedCount < bodies) {
    const choice = rng.weighted([
      { item: 'pistol' as const, weight: doctrine === 'enforcer' ? 3 : 5 },
      { item: 'shotgun' as const, weight: atWar || doctrine === 'enforcer' ? 4 : 1 },
      { item: 'rifle' as const, weight: atWar ? 3 : 1 },
      { item: 'tommy' as const, weight: (atWar && gang.cash > 16000) || (doctrine === 'enforcer' && gang.cash > 12000) ? 3 : 0 },
      {
        item: 'explosives' as const,
        weight:
          doctrine === 'syndicate'
            ? atWar && explosivesCount < 1
              ? 1
              : 0
            : explosivesCount < 2 && (atWar || doctrine === 'enforcer' || (gang.personality === 'aggressive' && gang.cash > 9000))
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

  const cars = total(gang.vehicles) + teams.reduce((s, t) => s + total(t.vehicles), 0);
  const firstCarGate = doctrine === 'enforcer' ? 5800 : 6800;
  const maxDesiredCars = premisesCount < 3 && !atWar ? 1 : teams.length;
  const earlyCarGate = premisesCount < 3 && !atWar ? Math.max(firstCarGate, 7400) : firstCarGate;
  if ((cars < maxDesiredCars && gang.cash >= earlyCarGate) || (cars < teams.length + 1 && gang.cash >= 13500)) {
    const hasCrewTruck = (gang.vehicles.truck ?? 0) + teams.reduce((s, t) => s + (t.vehicles.truck ?? 0), 0) > 0;
    const carKind =
      doctrine === 'bootlegger' && !hasCrewTruck
        ? rng.chance(0.65) ? 'truck' : 'coupe'
        : doctrine === 'enforcer' && gang.cash >= 9000
          ? rng.chance(0.45) ? 'speedster' : 'coupe'
          : rng.chance(0.75) ? 'coupe' : 'truck';
    buyVehicle(w, gang.id, carKind);
  }

  // Push the cache out to the crews.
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
      const allCrewsHaveWheels = teams.every(
        (t) => (t.vehicles.speedster ?? 0) + (t.vehicles.coupe ?? 0) + (t.vehicles.truck ?? 0) >= 1,
      );
      if (
        specialistWantsCar &&
        allCrewsHaveWheels &&
        (kind === 'coupe' || kind === 'speedster') &&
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
    if (myBlocks.some(m => Math.abs(m.gx - blk.gx) + Math.abs(m.gy - blk.gy) <= 2)) overlap++;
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
  const myPower = powerRating(w, gang);
  const now = campaignMinute(w);
  const graceOver = now >= Math.round(2.5 * FULL_DAY_MINUTES);
  let activeConflicts = others.filter((o) => {
    const s = gang.offered[o.id] ?? 'peace';
    const k = gang.known[o.id] ?? 'peace';
    return s === 'war' || s === 'aggression' || k === 'war' || k === 'aggression';
  }).length;
  const maxUnprovokedConflicts = gang.personality === 'aggressive' || doctrine === 'enforcer' ? 2 : 1;

  for (const other of others) {
    // Never escalate or break a binding truce in diplomatic administration.
    if (hasActiveTruce(w, gang.id, other.id)) continue;

    const theirPower = powerRating(w, other);
    const ratio = myPower / Math.max(1, theirPower);
    const current = gang.offered[other.id] ?? 'peace';
    const theirs = gang.known[other.id] ?? 'peace';
    const provoked = gang.aiGoal?.targetGangId === other.id;
    const grudges = activeVendettas(w, gang, other.id);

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
      const reply = gang.personality === 'passive' ? 'ceasefire' : 'aggression';
      setDiplomacy(w, gang.id, other.id, reply);
      if (reply === 'aggression') activeConflicts++;
      continue;
    }

    // Direct block encroachment onto established turf (`>= 2` holdings): issue a 24h Ultimatum first!
    if ((current === 'peace' || current === 'ceasefire') && gang.personality !== 'passive') {
      const encroached = findEncroachedTurfBlock(w, gang, other.id);
      if (encroached && issueTurfUltimatumOffer(w, gang.id, other.id, encroached.blockId).ok) {
        continue;
      }
    }

    if (ratio < 0.6 && (current === 'war' || current === 'aggression') && rng.chance(0.35)) {
      setDiplomacy(w, gang.id, other.id, 'ceasefire');
      continue;
    }
    if (gang.personality === 'passive') {
      if (current !== 'peace' && theirs === 'peace' && rng.chance(0.25)) {
        setDiplomacy(w, gang.id, other.id, 'peace');
      }
      continue;
    }

    if (!graceOver || ratio < 0.75) continue;

    const overlap = turfOverlapCount(w, gang.id, other.id);
    const hostility = (gang.aiHostility?.[other.id] ?? 35) / 100;
    const doctrineDrive =
      doctrine === 'enforcer' && overlap > 0
        ? 0.08
        : doctrine === 'syndicate'
          ? -0.04
          : 0;
    const drive =
      aggression(gang) * 0.22 +
      Math.min(0.24, overlap * 0.06) +
      Math.max(0, ratio - 0.85) * 0.25 +
      Math.max(0, hostility - 0.35) * 0.2 +
      doctrineDrive;

    if (current === 'peace' && activeConflicts < maxUnprovokedConflicts) {
      if ((overlap > 0 || ratio >= 0.92 || w.week >= 2) && rng.chance(Math.min(0.45, drive))) {
        if (overlap > 0 && issueTurfUltimatumOffer(w, gang.id, other.id).ok) {
          continue;
        }
        setDiplomacy(w, gang.id, other.id, 'ceasefire');
      }
    } else if (current === 'ceasefire' && activeConflicts < maxUnprovokedConflicts) {
      if (rng.chance(Math.min(0.42, drive))) {
        if (issueTurfUltimatumOffer(w, gang.id, other.id).ok) {
          continue;
        }
        setDiplomacy(w, gang.id, other.id, 'aggression');
        activeConflicts++;
      }
    } else if (current === 'aggression' && ratio >= 0.95) {
      if ((overlap >= 2 || gang.personality === 'aggressive') && rng.chance(0.2)) {
        setDiplomacy(w, gang.id, other.id, 'war');
      }
    }
  }
}

export function manageProperty(w: WorldState, rng: Rng, gang: Gang, teamIds: ID[]): void {
  void rng;
  if (!teamIds.length) return;
  const teamId = teamIds[0];
  const wageReserve = Math.min(2800, gangManpower(w, gang) * 150 + 800);
  const chain = analyzeGangSupplyChain(w, gang.id);

  // Set up an illegal business on land already owned, scored by supply/demand & doctrine.
  const emptyOwned = ownedBuildings(w, gang.id).filter(
    (b) => b.cls === 'empty' && w.lots[b.lotId].index === 4,
  );
  for (const land of emptyOwned) {
    const blockFronts = buildingsOfBlock(w, w.blocks[land.blockId]).filter(
      (b) => b.ownerGangId === gang.id && b.cls !== 'illegal' && b.cls !== 'empty' && b.hidesId == null &&
        b.state === 'trading',
    );
    if (!blockFronts.length) continue;
    const affordable = ILLEGAL_TYPES.filter(
      (t) => t.id !== 'office' && gang.cash - t.cost >= wageReserve,
    );
    if (!affordable.length) continue;
    let bestCombo: { t: (typeof affordable)[number]; front: Building; score: number } | null = null;
    for (const front of blockFronts) {
      for (const t of affordable) {
        const score = scoreIllegalSetupForGang(w, gang, t, front, chain);
        if (!bestCombo || score > bestCombo.score) {
          bestCombo = { t, front, score };
        }
      }
    }
    if (!bestCombo) continue;
    // A refused order (the front not fit to cover it) is no reason to stop buying.
    if (issueOrder(w, gang.id, {
      teamId,
      type: 'setUpBusiness',
      buildingIds: [land.id],
      opts: { businessTypeId: bestCombo.t.id, frontBuildingId: bestCombo.front.id, manpower: 1 },
    }).ok) return;
  }

  // Otherwise buy something worth having once cash covers asking price + payroll reserve.
  if (gang.cash < 3000) return;
  const candidates: Building[] = [];
  for (const blk of w.blocks) {
    if (!nearTerritory(w, gang.id, blk.id, BUY_REACH_BLOCKS)) continue;
    for (const b of buildingsOfBlock(w, blk)) {
      if (b.state === 'destroyed') continue;
      if (!purchasablePremisesType(b)) continue;
      // The middle of a block is only sold to the owner of one of its fronts.
      if (centreLotNeedsFront(w, gang.id, b)) continue;
      if (b.cls === 'empty') {
        if (w.lots[b.lotId]?.index !== 4 || b.ownerGangId != null) continue;
      } else {
        // A live rival must scout a front before assuming it is on the market;
        // upgrading one of its own extorted shops into an owned front is allowed.
        const intel = buildingMapIntel(b, gang.id);
        if ((b.knowledge[gang.id] ?? 0) < 2 || intel.ownerGangId != null) continue;
        if (intel.protectionGangId != null && intel.protectionGangId !== gang.id) continue;
      }
      if (gang.cash - premisesAskingPrice(w, b) < wageReserve) continue;
      candidates.push(b);
    }
  }
  if (!candidates.length) return;

  const target = candidates
    .map((b) => ({ b, score: scorePremisesAcquisitionForGang(w, gang, b, chain) }))
    .sort((a, b) => b.score - a.score || a.b.id - b.b.id)[0]?.b;
  if (target) {
    issueOrder(w, gang.id, {
      teamId,
      type: 'buyPremises',
      buildingIds: [target.id],
      opts: { manpower: 1 },
    });
  }
}
