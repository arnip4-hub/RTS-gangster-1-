import { cancelOrder } from '../api/ordersApi';
import { fail, ok, type ApiResult } from '../api/types';
import { campaignMinute, FULL_DAY_MINUTES, FULL_WEEK_MINUTES, hourOfDay } from '../calendar';
import { newId } from '../citygen';
import { peopleList } from '../entityLists';
import { addMessage, addNews, recordCrime } from '../events';
import { killPerson, knockDown, nearestOffice } from '../execution/teamLifecycle';
import { payCash, receiveCash } from '../finances';
import { buildingMapIntel } from '../mapIntel';
import type { Rng } from '../rng';
import { alight, allocateStreetOrderTransport, sendHome } from '../transport';
import type {
  Building,
  DiplomacyOffer,
  Gang,
  ID,
  OrderType,
  Person,
  Vec2,
  Vendetta,
  VendettaReason,
  WorldState,
} from '../types';
import { allBuildings, buildingDoor, buildingsOfBlock, dist, gangManpower, ownedBuildings, placeName, powerRating, teamsOf } from '../world';
import { evaluateGangFinances, releaseVentureEscrowForEmergency } from './cfo';
import { gangDoctrine, gangOperatingReserve } from './doctrines';
import {
  evaluateAiIncomingRansomOffer,
  resolveUnpaidAiRansom,
  settleRansomDemandOffer,
} from './hostageWarfare';
import {
  bumpRivalInteractions,
  checkPostRansomBetrayal,
  cleanupEliminatedGangMemory,
  evaluateVisibleKingpin,
  recordMemberKidnapped,
  recordRetaliatoryDamage,
  recordSitDownBetrayal,
  recordSitDownHonoured,
  recordTruceBetrayal,
  recordTruceHonoured,
  recordUltimatumPaid,
  recordUltimatumRefused,
} from './memory';

export const ULTIMATUM_DURATION_MINUTES = FULL_DAY_MINUTES; // 24h (1,440 min)
export const ULTIMATUM_COOLDOWN_MINUTES = 4 * FULL_DAY_MINUTES; // 4 days (5,760 min)
export const ULTIMATUM_TRUCE_MINUTES = 4 * FULL_DAY_MINUTES; // 4 days (5,760 min)
export const PAID_TRUCE_MINUTES = 7 * FULL_DAY_MINUTES; // 7 days (10,080 min)
export const SIT_DOWN_TRUCE_MINUTES = 14 * FULL_DAY_MINUTES; // 14 days (20,160 min)
export const LT_VENDETTA_MINUTES = 14 * FULL_DAY_MINUTES; // 14 days (20,160 min)
export const MEMBER_VENDETTA_MINUTES = 7 * FULL_DAY_MINUTES; // 7 days (10,080 min)

const HOSTILE_ORDER_TYPES: ReadonlySet<OrderType> = new Set([
  'smashUp',
  'driveBy',
  'torch',
  'bomb',
  'raid',
  'hijack',
  'kill',
  'assault',
  'kidnap',
]);

const BOOTLEGGER_KEY_SITES = new Set([
  'brewery',
  'moonshineStill',
  'warehouse',
  'haulageCompany',
  'iceHouse',
  'slaughterhouse',
  'speakeasy',
]);

export interface TruceQuote {
  accepted: boolean;
  cost: number;
  reason: string;
}

export function describeDiplomacyBlock(w: WorldState, blockId: ID | undefined): string {
  if (blockId == null || !w.blocks[blockId]) return 'contested turf';
  const blk = w.blocks[blockId];
  return blk.layout?.name ?? `Block (${blk.gx + 1}, ${blk.gy + 1})`;
}

function gangAlertAnchorPos(w: WorldState, gangId: ID, blockId?: ID): Vec2 | null {
  if (blockId != null && w.blocks[blockId]) return { ...w.blocks[blockId].center };
  const office = nearestOffice(w, gangId, w.blocks[0]?.center ?? { x: 0, y: 0 });
  if (office && w.lots[office.lotId]) return { ...w.lots[office.lotId].center };
  return w.blocks[0] ? { ...w.blocks[0].center } : null;
}

export function truceRemainingMinutes(w: WorldState, gangAId: ID, gangBId: ID): number {
  const now = campaignMinute(w);
  const aUntil = w.gangs[gangAId]?.truceUntil?.[gangBId] ?? 0;
  const bUntil = w.gangs[gangBId]?.truceUntil?.[gangAId] ?? 0;
  return Math.max(0, Math.max(aUntil, bUntil) - now);
}

export function hasActiveTruce(w: WorldState, gangAId: ID, gangBId: ID): boolean {
  return truceRemainingMinutes(w, gangAId, gangBId) > 0;
}

export function activeVendettas(w: WorldState, gang: Gang, targetGangId?: ID): Vendetta[] {
  if (!gang.vendettas?.length) return [];
  const now = campaignMinute(w);
  return gang.vendettas.filter(
    (v) =>
      now < v.expiresAt &&
      !!w.gangs[v.targetGangId] &&
      !w.gangs[v.targetGangId].eliminated &&
      (targetGangId == null || v.targetGangId === targetGangId) &&
      (v.targetPersonId == null || w.people[v.targetPersonId]?.status !== 'dead'),
  );
}

export function vendettaLabel(w: WorldState, v: Vendetta): string {
  const target = v.targetPersonId != null ? w.people[v.targetPersonId] : undefined;
  switch (v.reason) {
    case 'killedLieutenant':
      return v.victimName
        ? `Blood feud: Lt. ${v.victimName.split(' ').at(-1)} killed`
        : target
          ? `Blood feud: ${target.name} marked`
          : 'Blood feud: Slain lieutenant';
    case 'brokenTruce':
      return 'Blood feud: Broken truce';
    case 'kidnappedMember':
      return v.victimName
        ? `Vendetta: ${v.victimName.split(' ').at(-1)} kidnapped`
        : 'Vendetta: Kidnapped member';
    case 'killedMember':
      return 'Vendetta: Slain crewmen';
  }
}

export function pendingOffersBetween(w: WorldState, gangAId: ID, gangBId: ID): DiplomacyOffer[] {
  const now = campaignMinute(w);
  return (w.diplomacyOffers ?? []).filter(
    (o) =>
      (o.status === 'pending' || o.status === 'scheduled') &&
      now < o.expiresAt &&
      ((o.fromGangId === gangAId && o.toGangId === gangBId) ||
        (o.fromGangId === gangBId && o.toGangId === gangAId)),
  );
}

export function pendingOffersForGang(w: WorldState, gangId: ID): DiplomacyOffer[] {
  const now = campaignMinute(w);
  return (w.diplomacyOffers ?? []).filter(
    (o) => o.status === 'pending' && o.toGangId === gangId && now < o.expiresAt,
  );
}

export function activeSitDownsForGang(w: WorldState, gangId: ID): DiplomacyOffer[] {
  const now = campaignMinute(w);
  return (w.diplomacyOffers ?? []).filter(
    (o) =>
      o.kind === 'sitDown' &&
      o.status === 'scheduled' &&
      now < o.expiresAt &&
      (o.fromGangId === gangId || o.toGangId === gangId),
  );
}

function addOrRefreshVendetta(
  w: WorldState,
  gang: Gang,
  entry: {
    targetGangId: ID;
    targetPersonId?: ID;
    victimName?: string;
    reason: VendettaReason;
    durationMinutes: number;
  },
): void {
  if (gang.id === entry.targetGangId || !w.gangs[entry.targetGangId]) return;
  const now = campaignMinute(w);
  const validTargetId =
    entry.targetPersonId != null &&
    w.people[entry.targetPersonId] &&
    w.people[entry.targetPersonId].status !== 'dead' &&
    w.people[entry.targetPersonId].gangId === entry.targetGangId
      ? entry.targetPersonId
      : undefined;

  const list = (gang.vendettas ??= []).filter((v) => now < v.expiresAt);
  const existing = list.find(
    (v) =>
      v.targetGangId === entry.targetGangId &&
      v.reason === entry.reason &&
      (validTargetId == null || v.targetPersonId == null || v.targetPersonId === validTargetId),
  );
  if (existing) {
    existing.expiresAt = Math.max(existing.expiresAt, now + entry.durationMinutes);
    if (validTargetId != null) existing.targetPersonId = validTargetId;
    if (entry.victimName) existing.victimName = entry.victimName;
    gang.vendettas = list;
    return;
  }
  list.push({
    targetGangId: entry.targetGangId,
    ...(validTargetId != null ? { targetPersonId: validTargetId } : {}),
    ...(entry.victimName ? { victimName: entry.victimName } : {}),
    reason: entry.reason,
    createdAt: now,
    expiresAt: now + entry.durationMinutes,
  });
  if (list.length > 16) list.splice(0, list.length - 16);
  gang.vendettas = list;
}

/**
 * Cancel in-flight hostile crew & street orders between two newly-truced gangs
 * so an already-travelling crew does not inadvertently break a fresh truce.
 */
function standDownHostileOrdersBetween(w: WorldState, gangAId: ID, gangBId: ID): void {
  const pair = new Set<ID>([gangAId, gangBId]);
  for (const o of Object.values(w.orders)) {
    if (!pair.has(o.gangId) || o.isStreetOrder) continue;
    if (
      o.state !== 'queued' &&
      o.state !== 'travelling' &&
      o.state !== 'waiting' &&
      !(o.state === 'executing' && !o.kidnapDelivery && !o.raidDelivery)
    ) {
      continue;
    }
    if (!HOSTILE_ORDER_TYPES.has(o.type)) continue;
    const otherId = o.gangId === gangAId ? gangBId : gangAId;
    const hitsOtherPerson = o.targetPersonId != null && w.people[o.targetPersonId]?.gangId === otherId;
    const hitsOtherSite = o.targetBuildingIds.some((bid) => {
      const b = w.buildings[bid];
      return b && (b.ownerGangId === otherId || b.protection?.gangId === otherId);
    });
    if (hitsOtherPerson || hitsOtherSite) {
      cancelOrder(w, o.id);
    }
  }
  for (const p of peopleList(w)) {
    if (p.gangId == null || !pair.has(p.gangId) || !p.streetOrder) continue;
    if (p.streetOrder.type !== 'kill' && p.streetOrder.type !== 'assault') continue;
    const otherId = p.gangId === gangAId ? gangBId : gangAId;
    const target = p.streetOrder.targetPersonId != null ? w.people[p.streetOrder.targetPersonId] : undefined;
    if (target?.gangId === otherId) {
      alight(w, p);
      p.streetOrder = null;
      p.dest = null;
      p.path = [];
      if (p.status === 'active' && p.orderId == null && p.resumeOrderId == null) sendHome(w, p);
    }
  }
}

export function establishTruce(w: WorldState, gangAId: ID, gangBId: ID, durationMinutes: number): void {
  const a = w.gangs[gangAId];
  const b = w.gangs[gangBId];
  if (!a || !b || gangAId === gangBId) return;
  const until = campaignMinute(w) + durationMinutes;
  (a.truceUntil ??= {})[gangBId] = Math.max(a.truceUntil[gangBId] ?? 0, until);
  (b.truceUntil ??= {})[gangAId] = Math.max(b.truceUntil[gangAId] ?? 0, until);
  a.offered[gangBId] = 'ceasefire';
  b.offered[gangAId] = 'ceasefire';
  a.known[gangBId] = 'ceasefire';
  b.known[gangAId] = 'ceasefire';

  for (const offer of w.diplomacyOffers ?? []) {
    if (
      offer.status === 'pending' &&
      ((offer.fromGangId === gangAId && offer.toGangId === gangBId) ||
        (offer.fromGangId === gangBId && offer.toGangId === gangAId))
    ) {
      offer.status = 'expired';
    }
  }
  standDownHostileOrdersBetween(w, gangAId, gangBId);
}

export function escalatePairToWar(w: WorldState, gangAId: ID, gangBId: ID, alertText?: string, blockId?: ID): void {
  const a = w.gangs[gangAId];
  const b = w.gangs[gangBId];
  if (!a || !b || gangAId === gangBId) return;
  if (a.truceUntil) delete a.truceUntil[gangBId];
  if (b.truceUntil) delete b.truceUntil[gangAId];
  a.offered[gangBId] = 'war';
  b.offered[gangAId] = 'war';
  a.known[gangBId] = 'war';
  b.known[gangAId] = 'war';
  if (alertText && (a.isPlayer || b.isPlayer)) {
    const rivalId = a.isPlayer ? gangBId : gangAId;
    addMessage(
      w,
      'combat',
      alertText,
      gangAlertAnchorPos(w, rivalId, blockId),
      w.gangs[rivalId]?.bossId ?? null,
      undefined,
      null,
      'diplomacy',
      blockId ?? null,
    );
  }
}

/**
 * If `breakerGangId` attacks or declares hostilities on `victimGangId` during an
 * active truce, immediately clear the truce, flip to war, and record a high-severity
 * `'brokenTruce'` vendetta on `victimGangId`.
 */
export function breakTruceIfActive(w: WorldState, breakerGangId: ID, victimGangId: ID): boolean {
  if (!hasActiveTruce(w, breakerGangId, victimGangId)) return false;
  const breaker = w.gangs[breakerGangId];
  const victim = w.gangs[victimGangId];
  if (!breaker || !victim) return false;

  if (breaker.truceUntil) delete breaker.truceUntil[victimGangId];
  if (victim.truceUntil) delete victim.truceUntil[breakerGangId];

  victim.offered[breakerGangId] = 'war';
  victim.known[breakerGangId] = 'war';
  if (breaker.offered[victimGangId] !== 'war' && breaker.offered[victimGangId] !== 'aggression') {
    breaker.offered[victimGangId] = 'war';
  }
  breaker.known[victimGangId] = 'war';

  addOrRefreshVendetta(w, victim, {
    targetGangId: breakerGangId,
    reason: 'brokenTruce',
    durationMinutes: LT_VENDETTA_MINUTES,
  });
  recordTruceBetrayal(w, breakerGangId, victimGangId);

  if (victim.isPlayer || breaker.isPlayer) {
    const text = breaker.isPlayer
      ? `You broke your truce with ${victim.name}! They have sworn a blood feud.`
      : `${breaker.name} broke their truce with you — gang war has resumed!`;
    const otherId = breaker.isPlayer ? victimGangId : breakerGangId;
    addMessage(
      w,
      'combat',
      text,
      gangAlertAnchorPos(w, otherId),
      w.gangs[otherId]?.bossId ?? null,
      undefined,
      null,
      'diplomacy',
    );
  }
  return true;
}

/**
 * Determine whether `victimGang` honestly witnessed or attributed an attack at
 * `pos` to `attackerGangId` (and optionally `attackerPersonId`) without reading
 * private simulation culprit truth on unwitnessed killings.
 */
export function evaluateHonestAttribution(
  w: WorldState,
  victimGang: Gang,
  attackerGangId: ID,
  pos: Vec2,
  attackerPersonId?: ID,
  excludeVictimId?: ID,
): { attributed: boolean; knownKillerId?: ID } {
  const h = hourOfDay(w.minute);
  const isNight = h >= 20 || h < 5;
  const gangSightRange = isNight ? 42 : 75;
  const faceSightRange = isNight ? 28 : 54;

  let nearStaffedOrDaytimePremises = false;
  for (const b of allBuildings(w)) {
    if (b.state === 'destroyed') continue;
    if (b.ownerGangId !== victimGang.id && b.protection?.gangId !== victimGang.id) continue;
    if (dist(buildingDoor(w, b), pos) <= 38 || dist(w.lots[b.lotId].center, pos) <= 38) {
      const hasStaffOrGuards =
        (b.managerId != null && w.people[b.managerId]?.status === 'active') ||
        b.guardIds.some((id) => id >= 0 && w.people[id]?.status === 'active');
      if (!isNight || hasStaffOrGuards) {
        nearStaffedOrDaytimePremises = true;
        break;
      }
    }
  }

  let closestAllyDist = Infinity;
  for (const p of peopleList(w)) {
    if (p.gangId !== victimGang.id || p.id === excludeVictimId) continue;
    if (p.status !== 'active' && p.status !== 'beaten') continue;
    if (p.buildingId != null) continue;
    const d = dist(p.pos, pos);
    if (d < closestAllyDist) closestAllyDist = d;
  }

  const witnessedByGangOrTurf = closestAllyDist <= gangSightRange || nearStaffedOrDaytimePremises;
  if (!witnessedByGangOrTurf) {
    return { attributed: false };
  }

  let knownKillerId: ID | undefined;
  if (
    attackerPersonId != null &&
    w.people[attackerPersonId]?.gangId === attackerGangId &&
    (victimGang.knownPeople.includes(attackerPersonId) ||
      closestAllyDist <= faceSightRange ||
      (!isNight && nearStaffedOrDaytimePremises))
  ) {
    knownKillerId = attackerPersonId;
    if (!victimGang.knownPeople.includes(attackerPersonId)) {
      victimGang.knownPeople.push(attackerPersonId);
    }
  }

  return { attributed: true, knownKillerId };
}

/**
 * Called before `killPerson` clears `victim.gangId` / `team.lieutenantId`:
 * - Settles any personal vendettas targeting `victim.id` across all gangs.
 * - If `causeGangId` killed a rival member and the killing was honestly witnessed/attributed,
 *   breaks any active truce and records a `'killedLieutenant'` or `'killedMember'` vendetta.
 */
export function handleDiplomacyOnPersonDeath(
  w: WorldState,
  victim: Person,
  causeGangId?: ID,
  killerPersonId?: ID,
): void {
  // 1. Settle/clean up any vendetta across all gangs that targeted `victim.id`.
  for (const g of Object.values(w.gangs)) {
    if (!g.vendettas?.length) continue;
    const updated: Vendetta[] = [];
    for (const v of g.vendettas) {
      if (v.targetPersonId === victim.id) {
        if (v.reason === 'brokenTruce') {
          delete v.targetPersonId;
          updated.push(v);
        }
        // Personal blood grudge is fulfilled once `targetPersonId` is dead!
        continue;
      }
      updated.push(v);
    }
    if (updated.length) g.vendettas = updated;
    else delete g.vendettas;
  }

  if (
    victim.gangId == null ||
    causeGangId == null ||
    victim.gangId === causeGangId ||
    !w.gangs[victim.gangId] ||
    !w.gangs[causeGangId]
  ) {
    return;
  }

  const victimGang = w.gangs[victim.gangId];
  const wasDiscoveredCaptive =
    victim.capturedBy === causeGangId && !!victim.captivity?.rivalDiscovered;
  const attr = wasDiscoveredCaptive
    ? { attributed: true, knownKillerId: killerPersonId }
    : evaluateHonestAttribution(w, victimGang, causeGangId, victim.pos, killerPersonId, victim.id);

  if (!attr.attributed) return;

  breakTruceIfActive(w, causeGangId, victimGang.id);
  checkPostRansomBetrayal(w, causeGangId, victimGang.id);

  const isLeader =
    victim.role === 'boss' ||
    victim.role === 'lieutenant' ||
    victimGang.teamIds.some((tid) => w.teams[tid]?.lieutenantId === victim.id);
  recordRetaliatoryDamage(w, victimGang.id, causeGangId, isLeader ? 26 : 16);

  if (isLeader) {
    addOrRefreshVendetta(w, victimGang, {
      targetGangId: causeGangId,
      targetPersonId: attr.knownKillerId,
      victimName: victim.name,
      reason: 'killedLieutenant',
      durationMinutes: LT_VENDETTA_MINUTES,
    });
    return;
  }

  const now = campaignMinute(w);
  const winMap = (victimGang.attributedKillWindow ??= {});
  const prev = winMap[causeGangId];
  const freshCount =
    prev && now - prev.since <= MEMBER_VENDETTA_MINUTES ? prev.count + 1 : 1;
  winMap[causeGangId] = { count: freshCount, since: prev && freshCount > 1 ? prev.since : now };

  if (freshCount >= 2 || victim.role === 'accountant' || victim.role === 'lawyer') {
    addOrRefreshVendetta(w, victimGang, {
      targetGangId: causeGangId,
      targetPersonId: attr.knownKillerId,
      victimName: victim.name,
      reason: 'killedMember',
      durationMinutes: MEMBER_VENDETTA_MINUTES,
    });
  }
}

export function recordAttributedKidnapping(
  w: WorldState,
  victim: Person,
  attackerGangId: ID,
  attackerPersonId?: ID,
): boolean {
  if (
    victim.gangId == null ||
    victim.gangId === attackerGangId ||
    !w.gangs[victim.gangId] ||
    !w.gangs[attackerGangId]
  ) {
    return false;
  }
  const victimGang = w.gangs[victim.gangId];
  const attr = evaluateHonestAttribution(
    w,
    victimGang,
    attackerGangId,
    victim.pos,
    attackerPersonId,
    victim.id,
  );
  if (!attr.attributed) return false;

  breakTruceIfActive(w, attackerGangId, victimGang.id);
  const isLeaderVictim =
    victim.role === 'boss' ||
    victim.role === 'lieutenant' ||
    victimGang.teamIds.some((tid) => w.teams[tid]?.lieutenantId === victim.id);
  recordMemberKidnapped(w, victimGang.id, isLeaderVictim, attackerGangId);
  addOrRefreshVendetta(w, victimGang, {
    targetGangId: attackerGangId,
    targetPersonId: attr.knownKillerId,
    victimName: victim.name,
    reason: 'kidnappedMember',
    durationMinutes: MEMBER_VENDETTA_MINUTES,
  });
  return true;
}

export function cleanupEliminatedGangDiplomacy(w: WorldState, eliminatedGangId: ID): void {
  cleanupEliminatedGangMemory(w, eliminatedGangId);
  if (w.diplomacyOffers) {
    w.diplomacyOffers = w.diplomacyOffers.filter(
      (o) => o.fromGangId !== eliminatedGangId && o.toGangId !== eliminatedGangId,
    );
    if (!w.diplomacyOffers.length) delete w.diplomacyOffers;
  }
  for (const g of Object.values(w.gangs)) {
    if (g.truceUntil) {
      delete g.truceUntil[eliminatedGangId];
      if (!Object.keys(g.truceUntil).length) delete g.truceUntil;
    }
    if (g.ultimatumCooldownUntil) {
      delete g.ultimatumCooldownUntil[eliminatedGangId];
      if (!Object.keys(g.ultimatumCooldownUntil).length) delete g.ultimatumCooldownUntil;
    }
    if (g.attributedKillWindow) {
      delete g.attributedKillWindow[eliminatedGangId];
      if (!Object.keys(g.attributedKillWindow).length) delete g.attributedKillWindow;
    }
    if (g.vendettas) {
      g.vendettas = g.vendettas.filter((v) => v.targetGangId !== eliminatedGangId);
      if (!g.vendettas.length) delete g.vendettas;
    }
  }
  for (const p of peopleList(w)) {
    if (p.captivity?.knownCaptorGangId === eliminatedGangId) {
      delete p.captivity.knownCaptorGangId;
    }
  }
}

/**
 * Find a city block where `gang` holds established turf (`>= 2` standing owned or
 * protected premises) and `gang` honestly knows (`buildingMapIntel`) that
 * `encroacherId` has moved onto that exact block (or adjacent depot block for bootleggers).
 */
export function findEncroachedTurfBlock(
  w: WorldState,
  gang: Gang,
  encroacherId: ID,
): { blockId: ID; encroacherProtectsOnBlock: boolean } | null {
  const doctrine = gangDoctrine(w, gang);
  let best: { blockId: ID; encroacherProtectsOnBlock: boolean; score: number } | null = null;

  for (const blk of w.blocks) {
    const sites = buildingsOfBlock(w, blk).filter((b) => b.state !== 'destroyed');
    if (!sites.length) continue;

    let myHoldings = 0;
    let hasBootleggerHub = false;
    let encroacherOwned = 0;
    let encroacherProtected = 0;

    for (const b of sites) {
      if (b.ownerGangId === gang.id || b.protection?.gangId === gang.id) {
        myHoldings++;
        if (b.ownerGangId === gang.id && BOOTLEGGER_KEY_SITES.has(b.typeId)) {
          hasBootleggerHub = true;
        }
      }
      const intel = buildingMapIntel(b, gang.id);
      if (intel.ownerGangId === encroacherId) encroacherOwned++;
      if (intel.protectionGangId === encroacherId) encroacherProtected++;
    }

    if (myHoldings < 2) continue;
    if (encroacherOwned + encroacherProtected === 0) continue;
    if (doctrine === 'bootlegger' && !hasBootleggerHub && myHoldings < 3) continue;

    const score =
      myHoldings * 15 +
      (hasBootleggerHub ? 25 : 0) +
      encroacherProtected * 12 +
      encroacherOwned * 8 +
      blk.landValue * 0.2;
    if (!best || score > best.score) {
      best = {
        blockId: blk.id,
        encroacherProtectsOnBlock: encroacherProtected > 0,
        score,
      };
    }
  }

  return best ? { blockId: best.blockId, encroacherProtectsOnBlock: best.encroacherProtectsOnBlock } : null;
}

export function issueTurfUltimatumOffer(
  w: WorldState,
  fromGangId: ID,
  toGangId: ID,
  contestedBlockId?: ID,
): ApiResult {
  const fromGang = w.gangs[fromGangId];
  const toGang = w.gangs[toGangId];
  if (!fromGang || !toGang || fromGang.eliminated || toGang.eliminated || fromGangId === toGangId) {
    return fail('Choose an active rival gang.');
  }
  if (hasActiveTruce(w, fromGangId, toGangId)) {
    return fail('An active truce prevents issuing ultimatums right now.');
  }
  if (pendingOffersBetween(w, fromGangId, toGangId).length > 0) {
    return fail('There is already a pending diplomatic demand or offer with that gang.');
  }
  const now = campaignMinute(w);
  const cooldownUntil = fromGang.ultimatumCooldownUntil?.[toGangId] ?? 0;
  if (now < cooldownUntil) {
    return fail('Too soon since the last ultimatum to that gang.');
  }

  const doctrine = gangDoctrine(w, fromGang);
  const encroached =
    contestedBlockId != null && w.blocks[contestedBlockId]
      ? {
          blockId: contestedBlockId,
          encroacherProtectsOnBlock: buildingsOfBlock(w, w.blocks[contestedBlockId]).some(
            (b) => b.protection?.gangId === toGangId,
          ),
        }
      : findEncroachedTurfBlock(w, fromGang, toGangId);

  const blockRef =
    encroached &&
    (doctrine === 'enforcer' ||
      (doctrine === 'bootlegger' && encroached.encroacherProtectsOnBlock) ||
      (doctrine === 'syndicate' && contestedBlockId != null))
      ? encroached.blockId
      : undefined;

  const landVal = encroached ? w.blocks[encroached.blockId]?.landValue ?? 45 : 45;
  const rawDemand =
    1000 + Math.min(950, powerRating(w, fromGang) * 0.4 + landVal * 6);
  const docMult = doctrine === 'enforcer' ? 1.25 : doctrine === 'syndicate' ? 1.15 : 1.0;
  const submissiveness = fromGang.rivalMemory?.[toGangId]?.submissiveness ?? 0;
  const pushoverMult =
    submissiveness > 0
      ? 1 +
        (submissiveness / 100) *
          (fromGang.personality === 'aggressive' || doctrine === 'enforcer' ? 0.55 : 0.3)
      : 1;
  const maxDemand = submissiveness >= 25 ? 3600 : 2500;
  const cashDemand = Math.max(
    1000,
    Math.min(maxDemand, Math.round((rawDemand * docMult * pushoverMult) / 50) * 50),
  );

  const offer: DiplomacyOffer = {
    id: newId(w),
    fromGangId,
    toGangId,
    kind: 'ultimatum',
    cashDemand,
    ...(blockRef != null ? { contestedBlockId: blockRef } : {}),
    createdAt: now,
    expiresAt: now + ULTIMATUM_DURATION_MINUTES,
    status: 'pending',
  };
  (w.diplomacyOffers ??= []).push(offer);
  (fromGang.ultimatumCooldownUntil ??= {})[toGangId] = now + ULTIMATUM_COOLDOWN_MINUTES;

  if (toGang.isPlayer) {
    const turfClause =
      blockRef != null ? ` and pull protection out of ${describeDiplomacyBlock(w, blockRef)}` : '';
    addMessage(
      w,
      'combat',
      `${fromGang.name} issued a 24h Ultimatum: pay $${cashDemand.toLocaleString('en-US')}${turfClause} or face gang war!`,
      gangAlertAnchorPos(w, fromGangId, blockRef ?? encroached?.blockId),
      fromGang.bossId,
      undefined,
      null,
      'diplomacy',
      blockRef ?? encroached?.blockId ?? null,
    );
  }

  return ok(`24-hour ultimatum delivered to ${toGang.name} ($${cashDemand.toLocaleString('en-US')}).`);
}

export function quoteTruceTerms(w: WorldState, fromGangId: ID, toGangId: ID): TruceQuote {
  const fromGang = w.gangs[fromGangId];
  const toGang = w.gangs[toGangId];
  if (!fromGang || !toGang || fromGang.eliminated || toGang.eliminated || fromGangId === toGangId) {
    return { accepted: false, cost: 0, reason: 'No such rival gang.' };
  }
  if (hasActiveTruce(w, fromGangId, toGangId)) {
    return { accepted: false, cost: 0, reason: 'A truce is already in force with this gang.' };
  }
  const atConflict =
    fromGang.offered[toGangId] === 'war' ||
    fromGang.offered[toGangId] === 'aggression' ||
    toGang.offered[fromGangId] === 'war' ||
    toGang.offered[fromGangId] === 'aggression' ||
    fromGang.known[toGangId] === 'war' ||
    fromGang.known[toGangId] === 'aggression';
  if (!atConflict) {
    return { accepted: false, cost: 0, reason: 'You are not currently at war with this gang.' };
  }

  const now = campaignMinute(w);
  const doctrine = gangDoctrine(w, toGang);
  const grudges = activeVendettas(w, toGang, fromGangId);
  const infamy = fromGang.underworldInfamy ?? 0;
  const trust = toGang.rivalMemory?.[fromGangId]?.trust ?? 0;
  const kingpinId = evaluateVisibleKingpin(w, toGangId);
  const antiKingpinCoalition =
    kingpinId != null && kingpinId !== fromGangId && kingpinId !== toGangId;
  const receiverDesperate =
    teamsOf(w, toGang).filter((t) => w.people[t.lieutenantId]?.status === 'active').length === 0;

  const freshBrokenTruce = grudges.find(
    (v) => v.reason === 'brokenTruce' && now - v.createdAt < 3 * FULL_DAY_MINUTES,
  );
  if (freshBrokenTruce) {
    return {
      accepted: false,
      cost: 0,
      reason: `${toGang.name} refuses all truce talks after you broke an earlier truce.`,
    };
  }

  if (
    !antiKingpinCoalition &&
    !receiverDesperate &&
    (infamy >= 65 ||
      trust <= -65 ||
      (infamy >= 42 && (toGang.personality === 'passive' || doctrine === 'syndicate')))
  ) {
    return {
      accepted: false,
      cost: 0,
      reason: `${toGang.name} refuses to bargain with a notorious word-breaker.`,
    };
  }

  const freshLtKill = grudges.find(
    (v) => v.reason === 'killedLieutenant' && now - v.createdAt < 2 * FULL_DAY_MINUTES,
  );
  if (freshLtKill && doctrine === 'enforcer' && !antiKingpinCoalition) {
    return {
      accepted: false,
      cost: 0,
      reason: `${toGang.name} demands blood for their slain lieutenant and will not settle yet.`,
    };
  }

  const myPower = Math.max(1, powerRating(w, fromGang));
  const theirPower = Math.max(1, powerRating(w, toGang));
  const powerFactor = Math.max(0.55, Math.min(2.2, theirPower / myPower));
  const docMult = doctrine === 'syndicate' ? 0.9 : doctrine === 'enforcer' ? 1.35 : 1.0;

  const otherWars = Object.values(w.gangs).filter(
    (g) =>
      g.id !== toGang.id &&
      g.id !== fromGang.id &&
      !g.eliminated &&
      (toGang.offered[g.id] === 'war' || toGang.offered[g.id] === 'aggression'),
  ).length;
  const multiWarDiscount = otherWars >= 1 ? 0.75 : 1.0;
  const coalitionMult = antiKingpinCoalition ? 0.45 : 1.0;

  const treacheryMult =
    infamy >= 45 || trust <= -45
      ? 2.65
      : infamy >= 20 || trust <= -20
        ? 2.1
        : infamy > 0 || trust < 0
          ? 1 + Math.max(infamy, Math.max(0, -trust)) * 0.025
          : 1;
  const trustDiscount = trust > 0 && infamy < 20 ? Math.max(0.68, 1 - trust * 0.004) : 1;

  let bloodMoney = 0;
  for (const v of grudges) {
    if (v.reason === 'killedLieutenant' || v.reason === 'brokenTruce') bloodMoney += 2600;
    else bloodMoney += 1100;
  }

  const rawCost =
    (1500 * powerFactor * docMult * multiWarDiscount + bloodMoney) *
    treacheryMult *
    trustDiscount *
    coalitionMult;
  const minCost = antiKingpinCoalition ? 600 : 800;
  const cost = Math.max(minCost, Math.round(rawCost / 50) * 50);

  return {
    accepted: true,
    cost,
    reason: antiKingpinCoalition
      ? `${toGang.name} is willing to sign a cheap $${cost.toLocaleString('en-US')} truce against ${w.gangs[kingpinId!]?.name ?? 'the dominant syndicate'}.`
      : treacheryMult >= 1.5
        ? `${toGang.name} demands a steep $${cost.toLocaleString('en-US')} treachery premium for a 7-day truce.`
        : bloodMoney > 0
          ? `${toGang.name} demands blood-money compensation to suspend their vendetta for 7 days.`
          : `${toGang.name} will sign a 7-day non-aggression truce for $${cost.toLocaleString('en-US')}.`,
  };
}

function pickNeutralSitDownVenue(w: WorldState, gangA: Gang, gangB: Gang): Building | null {
  const posA = gangAlertAnchorPos(w, gangA.id) ?? { x: 0, y: 0 };
  const posB = gangAlertAnchorPos(w, gangB.id) ?? { x: 0, y: 0 };
  const mid = { x: (posA.x + posB.x) * 0.5, y: (posA.y + posB.y) * 0.5 };

  const preferred = allBuildings(w).filter(
    (b) =>
      b.ownerGangId == null &&
      b.state === 'trading' &&
      (b.typeId === 'restaurant' || b.typeId === 'cafe'),
  );
  const pool =
    preferred.length > 0
      ? preferred
      : allBuildings(w).filter(
          (b) => b.ownerGangId == null && b.state === 'trading' && b.cls === 'commercial',
        );
  if (!pool.length) return null;
  pool.sort(
    (a, b) =>
      dist(w.lots[a.lotId].center, mid) - dist(w.lots[b.lotId].center, mid) || a.id - b.id,
  );
  return pool[0];
}

function pickSitDownEnvoy(w: WorldState, gang: Gang): Person | null {
  for (const tid of gang.teamIds) {
    const t = w.teams[tid];
    const lt = t ? w.people[t.lieutenantId] : undefined;
    if (lt && lt.status === 'active') return lt;
  }
  const hood = peopleList(w).find(
    (p) => p.gangId === gang.id && p.role === 'hood' && p.status === 'active',
  );
  if (hood) return hood;
  const boss = w.people[gang.bossId];
  return boss && boss.status === 'active' ? boss : null;
}

export function canHoldSitDown(
  w: WorldState,
  fromGangId: ID,
  toGangId: ID,
): { ok: boolean; reason: string } {
  const fromGang = w.gangs[fromGangId];
  const toGang = w.gangs[toGangId];
  if (!fromGang || !toGang || fromGang.eliminated || toGang.eliminated || fromGangId === toGangId) {
    return { ok: false, reason: 'Choose an active rival family.' };
  }
  if (fromGang.sitDownBetrayer) {
    return {
      ok: false,
      reason: 'Your outfit betrayed a neutral-ground Sit-Down — no family in the city will meet your envoys!',
    };
  }
  if (toGang.sitDownBetrayer) {
    return {
      ok: false,
      reason: `${toGang.name} betrayed a Sit-Down — nobody in the underworld trusts their parley.`,
    };
  }
  if ((fromGang.underworldInfamy ?? 0) >= 65) {
    return {
      ok: false,
      reason: `${toGang.name} refuses an unguarded Sit-Down due to your notorious Word-Breaker infamy.`,
    };
  }
  if ((toGang.underworldInfamy ?? 0) >= 65) {
    return {
      ok: false,
      reason: `${toGang.name}'s extreme Word-Breaker infamy makes a neutral Sit-Down impossible.`,
    };
  }
  if (hasActiveTruce(w, fromGangId, toGangId)) {
    return { ok: false, reason: `A truce with ${toGang.name} is already in force.` };
  }
  if (pendingOffersBetween(w, fromGangId, toGangId).length > 0) {
    return { ok: false, reason: `A diplomatic offer or Sit-Down with ${toGang.name} is already active.` };
  }
  if (!pickNeutralSitDownVenue(w, fromGang, toGang)) {
    return { ok: false, reason: 'No neutral public restaurant or cafe is open for a Sit-Down.' };
  }
  if (!pickSitDownEnvoy(w, fromGang) || !pickSitDownEnvoy(w, toGang)) {
    return { ok: false, reason: 'Both families need an active representative envoy.' };
  }
  return {
    ok: true,
    reason: 'Propose a physical Sit-Down at a neutral restaurant (12–18h out) for a 14-day Peace & Turf Pact.',
  };
}

function shouldAiAcceptSitDown(w: WorldState, sender: Gang, receiver: Gang): boolean {
  if (receiver.sitDownBetrayer || sender.sitDownBetrayer) return false;
  if ((sender.underworldInfamy ?? 0) >= 65) return false;
  const trust = receiver.rivalMemory?.[sender.id]?.trust ?? 0;
  if (trust <= -60 && receiver.personality !== 'aggressive') return false;
  const bloodGrudge = activeVendettas(w, receiver, sender.id).some(
    (v) => v.reason === 'killedLieutenant' || v.reason === 'brokenTruce',
  );
  const myPower = Math.max(1, powerRating(w, receiver));
  const theirPower = Math.max(1, powerRating(w, sender));
  if (bloodGrudge && myPower > theirPower * 1.45 && receiver.personality === 'aggressive') {
    return false;
  }
  return true;
}

function shouldAiSecretlyAmbushSitDown(w: WorldState, rng: Rng, aiGang: Gang, opponentId: ID): boolean {
  if (aiGang.isPlayer || aiGang.sitDownBetrayer || aiGang.personality !== 'aggressive') return false;
  const severeGrudge = activeVendettas(w, aiGang, opponentId).some(
    (v) => v.reason === 'killedLieutenant' || v.reason === 'brokenTruce',
  );
  const trust = aiGang.rivalMemory?.[opponentId]?.trust ?? 0;
  if (!severeGrudge || trust > -20) return false;
  return rng.chance(0.28);
}

export function proposeSitDown(
  w: WorldState,
  rng: Rng,
  fromGangId: ID,
  toGangId: ID,
): ApiResult {
  const check = canHoldSitDown(w, fromGangId, toGangId);
  if (!check.ok) return fail(check.reason);
  const fromGang = w.gangs[fromGangId]!;
  const toGang = w.gangs[toGangId]!;
  const venue = pickNeutralSitDownVenue(w, fromGang, toGang)!;
  const fromEnvoy = pickSitDownEnvoy(w, fromGang)!;
  const toEnvoy = pickSitDownEnvoy(w, toGang)!;
  const now = campaignMinute(w);

  if (!toGang.isPlayer) {
    if (!shouldAiAcceptSitDown(w, fromGang, toGang)) {
      return fail(`${toGang.name} refused to send an envoy to a Sit-Down right now.`);
    }
    const leadMinutes = rng.int(720, 1080); // 12–18 hours out
    const sitDownAt = now + leadMinutes;
    const aiAmbushes = shouldAiSecretlyAmbushSitDown(w, rng, toGang, fromGangId);
    const offer: DiplomacyOffer = {
      id: newId(w),
      fromGangId,
      toGangId,
      kind: 'sitDown',
      cashDemand: 0,
      venueBuildingId: venue.id,
      sitDownAt,
      fromEnvoyId: fromEnvoy.id,
      toEnvoyId: toEnvoy.id,
      ...(aiAmbushes ? { ambushByGangIds: [toGang.id] } : {}),
      createdAt: now,
      expiresAt: sitDownAt + 180,
      status: 'scheduled',
    };
    (w.diplomacyOffers ??= []).push(offer);
    if (fromGang.isPlayer) {
      addMessage(
        w,
        'waiting',
        `${toGang.name} agreed to a Sit-Down at ${placeName(w, venue)} in ${Math.round(leadMinutes / 60)}h.`,
        w.lots[venue.lotId].center,
        toEnvoy.id,
        undefined,
        venue.id,
        'diplomacy',
      );
    }
    return ok(
      `Sit-Down scheduled with ${toGang.name} at ${placeName(w, venue)} in ${Math.round(leadMinutes / 60)} hours.`,
    );
  }

  const offer: DiplomacyOffer = {
    id: newId(w),
    fromGangId,
    toGangId,
    kind: 'sitDown',
    cashDemand: 0,
    venueBuildingId: venue.id,
    fromEnvoyId: fromEnvoy.id,
    createdAt: now,
    expiresAt: now + 720,
    status: 'pending',
  };
  (w.diplomacyOffers ??= []).push(offer);
  addMessage(
    w,
    'waiting',
    `${fromGang.name} requests a neutral-venue Sit-Down at ${placeName(w, venue)} for a 14-day Peace & Turf Pact.`,
    w.lots[venue.lotId].center,
    fromGang.bossId,
    undefined,
    venue.id,
    'diplomacy',
  );
  return ok(`Requested a Sit-Down with ${toGang.name} at ${placeName(w, venue)}.`);
}

export function ambushSitDown(w: WorldState, rng: Rng, gangId: ID, offerId: ID): ApiResult {
  const gang = w.gangs[gangId];
  const offer = (w.diplomacyOffers ?? []).find((o) => o.id === offerId);
  if (!gang || !offer || offer.kind !== 'sitDown') {
    return fail('No such Sit-Down summit.');
  }
  if (offer.fromGangId !== gangId && offer.toGangId !== gangId) {
    return fail('Your family is not a party to that Sit-Down.');
  }
  const now = campaignMinute(w);
  if (offer.status === 'pending' && offer.toGangId === gangId) {
    // Accept the incoming invitation AND secretly arm the ambush!
    const sender = w.gangs[offer.fromGangId];
    if (!sender || sender.eliminated) return fail('That gang is no longer active.');
    const toEnvoy = pickSitDownEnvoy(w, gang);
    if (!toEnvoy) return fail('You need an active envoy to stage the Sit-Down.');
    const leadMinutes = rng.int(720, 1080);
    offer.sitDownAt = now + leadMinutes;
    offer.expiresAt = offer.sitDownAt + 180;
    offer.toEnvoyId = toEnvoy.id;
    offer.status = 'scheduled';
  }
  if (offer.status !== 'scheduled' || offer.sitDownAt == null || now >= offer.sitDownAt) {
    return fail('The Sit-Down envoys have already met or the summit has expired.');
  }
  const list = new Set(offer.ambushByGangIds ?? []);
  list.add(gangId);
  offer.ambushByGangIds = [...list];
  const venue = offer.venueBuildingId != null ? w.buildings[offer.venueBuildingId] : undefined;
  return ok(
    `Double-cross armed at ${venue ? placeName(w, venue) : 'the restaurant'} — your hit squad will open fire when the rival envoy arrives. Every family in the city will brand you a traitor!`,
  );
}

export function proposePaidTruceOffer(w: WorldState, fromGangId: ID, toGangId: ID): ApiResult {
  const fromGang = w.gangs[fromGangId];
  const toGang = w.gangs[toGangId];
  if (!fromGang || !toGang) return fail('No such gang.');
  const quote = quoteTruceTerms(w, fromGangId, toGangId);
  if (!quote.accepted) return fail(quote.reason);
  if (fromGang.cash < quote.cost) {
    return fail(
      `You need $${quote.cost.toLocaleString('en-US')} to buy a 7-day truce with ${toGang.name}.`,
    );
  }

  // Player -> AI settles immediately at the quoted price; AI -> Player posts a pending 24h offer!
  if (!toGang.isPlayer) {
    payCash(w, fromGang, 'purchases', quote.cost);
    receiveCash(w, toGang, 'other', quote.cost);
    establishTruce(w, fromGangId, toGangId, PAID_TRUCE_MINUTES);
    return ok(
      `${toGang.name} accepted $${quote.cost.toLocaleString('en-US')} — a 7-day truce is now in force.`,
    );
  }

  if (pendingOffersBetween(w, fromGangId, toGangId).length > 0) {
    return fail('A diplomatic offer is already pending.');
  }
  const now = campaignMinute(w);
  const offer: DiplomacyOffer = {
    id: newId(w),
    fromGangId,
    toGangId,
    kind: 'truceOffer',
    cashDemand: quote.cost,
    createdAt: now,
    expiresAt: now + ULTIMATUM_DURATION_MINUTES,
    status: 'pending',
  };
  (w.diplomacyOffers ??= []).push(offer);
  addMessage(
    w,
    'waiting',
    `${fromGang.name} offers $${quote.cost.toLocaleString('en-US')} for a 7-day truce.`,
    gangAlertAnchorPos(w, fromGangId),
    fromGang.bossId,
    undefined,
    null,
    'diplomacy',
  );
  return ok(`Sent a 7-day truce offer ($${quote.cost.toLocaleString('en-US')}) to ${toGang.name}.`);
}

export function respondToDiplomacyOffer(
  w: WorldState,
  gangId: ID,
  offerId: ID,
  accept: boolean,
  rng?: Rng,
): ApiResult {
  const responder = w.gangs[gangId];
  const offer = (w.diplomacyOffers ?? []).find((o) => o.id === offerId);
  if (!responder || !offer || offer.toGangId !== gangId) {
    return fail('That diplomatic offer is not addressed to your gang.');
  }
  const now = campaignMinute(w);
  if (offer.status !== 'pending' || now >= offer.expiresAt) {
    offer.status = offer.status === 'pending' ? 'expired' : offer.status;
    return fail('That offer has already expired.');
  }
  const sender = w.gangs[offer.fromGangId];
  if (!sender || sender.eliminated) {
    offer.status = 'expired';
    return fail('That gang is no longer active.');
  }

  if (offer.kind === 'ransomDemand') {
    return settleRansomDemandOffer(w, responder, offer, accept, rng);
  }

  if (offer.kind === 'sitDown') {
    if (!accept) {
      offer.status = 'refused';
      bumpRivalInteractions(w, sender.id, responder.id, 1);
      return ok(`Declined ${sender.name}'s Sit-Down invitation.`);
    }
    const checkEnvoy = pickSitDownEnvoy(w, responder);
    if (!checkEnvoy) return fail('You need an active lieutenant or crewman to attend the Sit-Down.');
    const venue =
      (offer.venueBuildingId != null ? w.buildings[offer.venueBuildingId] : null) ??
      pickNeutralSitDownVenue(w, sender, responder);
    if (!venue || venue.state === 'destroyed') {
      offer.status = 'expired';
      return fail('The neutral venue is no longer standing.');
    }
    const leadMinutes = rng ? rng.int(720, 1080) : 840;
    offer.venueBuildingId = venue.id;
    offer.sitDownAt = now + leadMinutes;
    offer.expiresAt = offer.sitDownAt + 180;
    offer.fromEnvoyId = offer.fromEnvoyId ?? pickSitDownEnvoy(w, sender)?.id;
    offer.toEnvoyId = checkEnvoy.id;
    offer.status = 'scheduled';
    return ok(
      `Accepted Sit-Down with ${sender.name} at ${placeName(w, venue)} in ${Math.round(leadMinutes / 60)} hours.`,
    );
  }

  if (offer.kind === 'ultimatum') {
    if (!accept) {
      offer.status = 'refused';
      recordUltimatumRefused(w, sender.id, responder.id);
      escalatePairToWar(
        w,
        sender.id,
        responder.id,
        `${responder.isPlayer ? 'You refused' : responder.name + ' refused'} ${sender.name}'s ultimatum — gang war has begun!`,
        offer.contestedBlockId,
      );
      return ok(`Refused ${sender.name}'s ultimatum. Your gangs are now at war.`);
    }

    if (responder.cash < offer.cashDemand) {
      return fail(
        `You need $${offer.cashDemand.toLocaleString('en-US')} in cash to satisfy this ultimatum.`,
      );
    }
    payCash(w, responder, 'purchases', offer.cashDemand);
    receiveCash(w, sender, 'other', offer.cashDemand);

    if (offer.contestedBlockId != null && w.blocks[offer.contestedBlockId]) {
      for (const b of buildingsOfBlock(w, w.blocks[offer.contestedBlockId])) {
        if (b.protection?.gangId === responder.id) {
          b.protection = null;
        }
      }
    }

    offer.status = 'accepted';
    recordUltimatumPaid(w, sender.id, responder.id);
    establishTruce(w, sender.id, responder.id, ULTIMATUM_TRUCE_MINUTES);
    return ok(
      `Paid $${offer.cashDemand.toLocaleString('en-US')} to ${sender.name}. A 4-day non-aggression truce is now in effect.`,
    );
  }

  // `truceOffer`: `sender` offered `offer.cashDemand` to `responder` for a 7-day truce.
  if (!accept) {
    offer.status = 'refused';
    bumpRivalInteractions(w, sender.id, responder.id, 1);
    return ok(`Rejected ${sender.name}'s truce offer.`);
  }
  if (sender.cash < offer.cashDemand) {
    offer.status = 'expired';
    return fail(`${sender.name} can no longer cover the offered payout.`);
  }
  payCash(w, sender, 'purchases', offer.cashDemand);
  receiveCash(w, responder, 'other', offer.cashDemand);
  offer.status = 'accepted';
  bumpRivalInteractions(w, sender.id, responder.id, 1);
  establishTruce(w, sender.id, responder.id, PAID_TRUCE_MINUTES);
  return ok(
    `Accepted $${offer.cashDemand.toLocaleString('en-US')} from ${sender.name}. A 7-day truce is now in force.`,
  );
}

/**
 * Let a bleeding or overstretched AI gang offer a 7-day paid truce to a war
 * opponent (including the player!) when cash allows.
 */
export function maybeSendAiTruceOffer(w: WorldState, rng: Rng, gang: Gang, opponent: Gang): boolean {
  if (gang.isPlayer || gang.eliminated || opponent.eliminated) return false;
  if (hasActiveTruce(w, gang.id, opponent.id)) return false;
  if (pendingOffersBetween(w, gang.id, opponent.id).length > 0) return false;

  const atWar =
    gang.offered[opponent.id] === 'war' ||
    gang.offered[opponent.id] === 'aggression' ||
    opponent.offered[gang.id] === 'war';
  if (!atWar) return false;

  const activeWars = Object.values(w.gangs).filter(
    (g) =>
      g.id !== gang.id &&
      !g.eliminated &&
      (gang.offered[g.id] === 'war' || gang.offered[g.id] === 'aggression'),
  ).length;
  const activeCrews = teamsOf(w, gang).filter(
    (t) => w.people[t.lieutenantId]?.status === 'active',
  ).length;
  const manpower = gangManpower(w, gang);
  const myPower = Math.max(1, powerRating(w, gang));
  const oppPower = Math.max(1, powerRating(w, opponent));
  const heavyLegalHeat =
    gang.suspicion >= 65 ||
    Object.values(w.cases).filter(
      (c) => c.gangId === gang.id && (c.status === 'awaiting' || c.status === 'onTrial'),
    ).length >= 2;

  const kingpinId = evaluateVisibleKingpin(w, gang.id);
  const antiKingpinCoalition =
    kingpinId != null && kingpinId !== gang.id && kingpinId !== opponent.id;
  const hasCoreVenue = ownedBuildings(w, gang.id).some(
    (b) => !b.isHQ && b.cls === 'illegal' && b.state !== 'destroyed' && b.fbiClosedWeek == null,
  );
  const coreVenueThreatened = hasCoreVenue && (gang.tacticalMo?.premisesAttacked ?? 0) >= 2;

  const bleeding =
    antiKingpinCoalition ||
    coreVenueThreatened ||
    activeWars >= 2 ||
    (activeCrews <= 1 && manpower <= 3) ||
    myPower / oppPower <= 0.68 ||
    heavyLegalHeat;
  if (!bleeding) return false;

  // Don't beg a rival we hold a fresh slain-lieutenant vendetta against unless nearly wiped out or uniting against a Kingpin.
  const hasLtGrudge = activeVendettas(w, gang, opponent.id).some(
    (v) => v.reason === 'killedLieutenant' || v.reason === 'brokenTruce',
  );
  if (hasLtGrudge && manpower > 2 && !antiKingpinCoalition) return false;

  const fin = evaluateGangFinances(w, gang);
  const emergencyTruce =
    activeCrews === 0 ||
    manpower <= 2 ||
    coreVenueThreatened ||
    (activeWars >= 2 && myPower < oppPower * 0.95);
  const maxTruceSpend = emergencyTruce ? fin.freeCashAboveReserve : fin.discretionaryCash;
  const minOffer = antiKingpinCoalition ? 600 : 1200;
  if (maxTruceSpend < minOffer) return false;

  const quote = quoteTruceTerms(w, gang.id, opponent.id);
  if (!quote.accepted) return false;

  const desiredAmount = antiKingpinCoalition
    ? quote.cost
    : Math.round(Math.min(gang.cash * 0.3, Math.max(quote.cost, 1400 + (oppPower - myPower) * 0.6)) / 50) * 50;
  const offerAmount = Math.max(
    minOffer,
    Math.min(3500, maxTruceSpend, desiredAmount),
  );
  if (offerAmount > maxTruceSpend) return false;
  const rollChance = antiKingpinCoalition ? 0.88 : emergencyTruce ? 0.65 : 0.45;
  if (!rng.chance(rollChance)) return false;
  if (emergencyTruce && offerAmount > fin.discretionaryCash) {
    releaseVentureEscrowForEmergency(w, gang, offerAmount);
  }

  const now = campaignMinute(w);
  const offer: DiplomacyOffer = {
    id: newId(w),
    fromGangId: gang.id,
    toGangId: opponent.id,
    kind: 'truceOffer',
    cashDemand: offerAmount,
    createdAt: now,
    expiresAt: now + ULTIMATUM_DURATION_MINUTES,
    status: 'pending',
  };
  (w.diplomacyOffers ??= []).push(offer);

  if (opponent.isPlayer) {
    addMessage(
      w,
      'waiting',
      `${gang.name} offers $${offerAmount.toLocaleString('en-US')} for a 7-day ceasefire truce!`,
      gangAlertAnchorPos(w, gang.id),
      gang.bossId,
      undefined,
      null,
      'diplomacy',
    );
  }
  return true;
}

function evaluateAiIncomingOffer(w: WorldState, rng: Rng, receiver: Gang, offer: DiplomacyOffer): void {
  const sender = w.gangs[offer.fromGangId];
  if (!sender || sender.eliminated) {
    offer.status = 'expired';
    return;
  }
  const doctrine = gangDoctrine(w, receiver);
  const reserve = gangOperatingReserve(w, receiver);
  const myPower = Math.max(1, powerRating(w, receiver));
  const senderPower = Math.max(1, powerRating(w, sender));
  const ratio = myPower / senderPower;
  const activeWars = Object.values(w.gangs).filter(
    (g) =>
      g.id !== receiver.id &&
      !g.eliminated &&
      (receiver.offered[g.id] === 'war' || receiver.offered[g.id] === 'aggression'),
  ).length;

  if (offer.kind === 'ultimatum') {
    const hasVendetta = activeVendettas(w, receiver, sender.id).length > 0;
    const fin = evaluateGangFinances(w, receiver);
    const canAfford =
      fin.activeCrews === 0
        ? fin.freeCashAboveReserve >= offer.cashDemand
        : receiver.cash - offer.cashDemand >= reserve;
    const wantsToYield =
      canAfford &&
      !hasVendetta &&
      (activeWars >= 1 ||
        ratio < 0.82 ||
        receiver.personality === 'passive' ||
        (doctrine === 'syndicate' && ratio < 0.98 && rng.chance(0.65)));

    respondToDiplomacyOffer(w, receiver.id, offer.id, wantsToYield && doctrine !== 'enforcer' ? true : wantsToYield && ratio < 0.65);
    return;
  }

  if (offer.kind === 'ransomDemand') {
    evaluateAiIncomingRansomOffer(w, rng, receiver, offer);
    return;
  }

  if (offer.kind === 'sitDown') {
    const accept = shouldAiAcceptSitDown(w, sender, receiver);
    respondToDiplomacyOffer(w, receiver.id, offer.id, accept, rng);
    if (accept && offer.status === 'scheduled' && shouldAiSecretlyAmbushSitDown(w, rng, receiver, sender.id)) {
      offer.ambushByGangIds = [...new Set([...(offer.ambushByGangIds ?? []), receiver.id])];
    }
    return;
  }

  // Incoming `truceOffer` to AI `receiver`:
  const quote = quoteTruceTerms(w, sender.id, receiver.id);
  const accept = quote.accepted && offer.cashDemand >= quote.cost * 0.85;
  respondToDiplomacyOffer(w, receiver.id, offer.id, accept, rng);
}

function dispatchSitDownEnvoy(w: WorldState, gang: Gang, envoyId: ID | undefined, venue: Building): Person | null {
  let envoy = envoyId != null ? w.people[envoyId] : null;
  if (!envoy || envoy.status !== 'active' || envoy.gangId !== gang.id) {
    envoy = pickSitDownEnvoy(w, gang);
  }
  if (!envoy) return null;
  const door = buildingDoor(w, venue);
  envoy.buildingId = null;
  envoy.streetOrder = {
    type: 'goTo',
    targetPersonId: null,
    pos: { ...door },
    untilMinute: w.minute + 150,
  };
  allocateStreetOrderTransport(w, gang.id, [envoy], door);
  return envoy;
}

function resolveScheduledSitDown(w: WorldState, rng: Rng, offer: DiplomacyOffer): void {
  const sender = w.gangs[offer.fromGangId];
  const receiver = w.gangs[offer.toGangId];
  if (!sender || sender.eliminated || !receiver || receiver.eliminated) {
    offer.status = 'expired';
    return;
  }
  let venue = offer.venueBuildingId != null ? w.buildings[offer.venueBuildingId] : null;
  if (!venue || venue.state === 'destroyed') {
    venue = pickNeutralSitDownVenue(w, sender, receiver);
    if (!venue) {
      offer.status = 'expired';
      return;
    }
    offer.venueBuildingId = venue.id;
  }
  const now = campaignMinute(w);
  const sitDownAt = offer.sitDownAt ?? offer.expiresAt;

  if (!offer.envoysDispatched && now >= sitDownAt - 90) {
    offer.envoysDispatched = true;
    const fEnv = dispatchSitDownEnvoy(w, sender, offer.fromEnvoyId, venue);
    const tEnv = dispatchSitDownEnvoy(w, receiver, offer.toEnvoyId, venue);
    if (fEnv) offer.fromEnvoyId = fEnv.id;
    if (tEnv) offer.toEnvoyId = tEnv.id;
  }

  if (now < sitDownAt) return;

  const fromEnvoy =
    (offer.fromEnvoyId != null ? w.people[offer.fromEnvoyId] : null) ?? pickSitDownEnvoy(w, sender);
  const toEnvoy =
    (offer.toEnvoyId != null ? w.people[offer.toEnvoyId] : null) ?? pickSitDownEnvoy(w, receiver);
  const door = buildingDoor(w, venue);

  for (const env of [fromEnvoy, toEnvoy]) {
    if (!env || env.status !== 'active') continue;
    if (env.streetOrder?.type === 'goTo') env.streetOrder = null;
    if (dist(env.pos, door) > 10) {
      alight(w, env);
      env.pos = { ...door };
      env.dest = null;
      env.path = [];
    }
  }

  const traitors = (offer.ambushByGangIds ?? []).filter(
    (gid) => gid === sender.id || gid === receiver.id,
  );

  // Peaceful Sit-Down Resolution -> 14-day Peace & Turf Pact!
  if (traitors.length === 0) {
    offer.status = 'accepted';
    establishTruce(w, sender.id, receiver.id, SIT_DOWN_TRUCE_MINUTES);
    sender.offered[receiver.id] = 'peace';
    receiver.offered[sender.id] = 'peace';
    sender.known[receiver.id] = 'peace';
    receiver.known[sender.id] = 'peace';
    if (sender.vendettas) {
      sender.vendettas = sender.vendettas.filter((v) => v.targetGangId !== receiver.id);
      if (!sender.vendettas.length) delete sender.vendettas;
    }
    if (receiver.vendettas) {
      receiver.vendettas = receiver.vendettas.filter((v) => v.targetGangId !== sender.id);
      if (!receiver.vendettas.length) delete receiver.vendettas;
    }
    if (sender.ultimatumCooldownUntil) delete sender.ultimatumCooldownUntil[receiver.id];
    if (receiver.ultimatumCooldownUntil) delete receiver.ultimatumCooldownUntil[sender.id];
    recordSitDownHonoured(w, sender.id, receiver.id);

    for (const env of [fromEnvoy, toEnvoy]) {
      if (env && env.status === 'active') sendHome(w, env);
    }

    if (sender.isPlayer || receiver.isPlayer) {
      const other = sender.isPlayer ? receiver : sender;
      addMessage(
        w,
        'waiting',
        `Sit-Down at ${placeName(w, venue)} concluded peacefully — a 14-day Peace & Turf Pact with ${other.name} is now in force!`,
        door,
        other.bossId,
        undefined,
        venue.id,
        'diplomacy',
      );
    }
    addNews(w, {
      section: 'city',
      headline: 'UNDERWORLD SUMMIT BRINGS QUIET STREETS',
      body: `Rumours from ${placeName(w, venue)} suggest rival organisations ${sender.name} and ${receiver.name} shook hands on a fortnight truce.`,
      gangId: null,
    });
    return;
  }

  // Double-Cross Ambush Resolution!
  offer.status = 'refused';
  for (const traitorId of traitors) {
    const traitor = w.gangs[traitorId]!;
    const victimGang = traitorId === sender.id ? receiver : sender;
    const victimEnvoy = traitorId === sender.id ? toEnvoy : fromEnvoy;
    const hitLead =
      (traitorId === sender.id ? fromEnvoy : toEnvoy) ?? w.people[traitor.bossId]!;

    recordSitDownBetrayal(w, traitor.id, victimGang.id);
    addOrRefreshVendetta(w, victimGang, {
      targetGangId: traitor.id,
      targetPersonId: hitLead?.id,
      victimName: victimEnvoy?.name,
      reason: 'brokenTruce',
      durationMinutes: 365 * FULL_DAY_MINUTES,
    });

    if (victimEnvoy && victimEnvoy.status === 'active') {
      recordCrime(w, rng, {
        gangId: traitor.id,
        perpetratorId: hitLead.id,
        type: 'kill',
        pos: door,
        buildingId: venue.id,
        victimId: victimEnvoy.id,
        severity: 9,
        isPublic: true,
      });
      victimEnvoy.hp -= rng.int(88, 138);
      if (victimEnvoy.hp <= 0) {
        killPerson(
          w,
          victimEnvoy,
          `gunned down in ${traitor.name}'s treacherous Sit-Down ambush at ${placeName(w, venue)}`,
          traitor.id,
          hitLead.id,
        );
      } else {
        knockDown(w, victimEnvoy);
      }
    }

    escalatePairToWar(
      w,
      traitor.id,
      victimGang.id,
      `${traitor.isPlayer ? 'Your hitmen ambushed' : `${traitor.name} ambushed`} the Sit-Down at ${placeName(w, venue)} — permanent blood war!`,
      venue.blockId,
    );

    addNews(w, {
      section: 'front',
      headline: 'BLOODBATH AT RESTAURANT SIT-DOWN',
      body: `Machine-gun fire shattered a peace parley at ${placeName(w, venue)} when ${traitor.name} double-crossed ${victimGang.name}'s envoy!`,
      gangId: traitor.id,
    });
  }

  for (const env of [fromEnvoy, toEnvoy]) {
    if (env && env.status === 'active') sendHome(w, env);
  }
}

/**
 * Tick pending 24-hour Ultimatums, 36–48h Ransom Demands, Truce Offers & Scheduled Sit-Downs,
 * expire elapsed truces/vendettas, and let AI bosses respond.
 */
export function tickDiplomacyOffers(w: WorldState, rng: Rng): void {
  if (w.phase !== 'week' || w.settlementStage != null) return;
  const now = campaignMinute(w);

  if (w.diplomacyOffers?.length) {
    for (const offer of w.diplomacyOffers) {
      if (offer.status === 'scheduled' && offer.kind === 'sitDown') {
        resolveScheduledSitDown(w, rng, offer);
        continue;
      }
      if (offer.status !== 'pending') continue;
      const sender = w.gangs[offer.fromGangId];
      const receiver = w.gangs[offer.toGangId];
      if (!sender || sender.eliminated || !receiver || receiver.eliminated) {
        offer.status = 'expired';
        continue;
      }
      if (offer.kind === 'ransomDemand') {
        const captive = offer.captivePersonId != null ? w.people[offer.captivePersonId] : undefined;
        if (
          !captive ||
          captive.status !== 'kidnapped' ||
          captive.capturedBy !== sender.id ||
          captive.captivity?.stage !== 'held'
        ) {
          offer.status = 'expired';
          continue;
        }
      }
      if (now >= offer.expiresAt) {
        offer.status = 'expired';
        if (offer.kind === 'ultimatum') {
          recordUltimatumRefused(w, sender.id, receiver.id);
          escalatePairToWar(
            w,
            sender.id,
            receiver.id,
            `24-hour ultimatum expired — ${sender.name} and ${receiver.isPlayer ? 'your outfit' : receiver.name} are now at war!`,
            offer.contestedBlockId,
          );
        } else if (offer.kind === 'ransomDemand') {
          const captive = offer.captivePersonId != null ? w.people[offer.captivePersonId] : undefined;
          if (captive) {
            resolveUnpaidAiRansom(w, rng, sender, receiver, captive);
          }
        } else if (sender.isPlayer || receiver.isPlayer) {
          const other = sender.isPlayer ? receiver : sender;
          addMessage(w, 'waiting', `Truce offer with ${other.name} expired without an agreement.`);
        }
        continue;
      }
      // AI receivers evaluate pending offers ~30 minutes after delivery.
      if (!receiver.isPlayer && now - offer.createdAt >= 30) {
        evaluateAiIncomingOffer(w, rng, receiver, offer);
      }
    }
  }

  // Periodic lightweight cleanup every simulated hour.
  if (w.minute % 60 === 0) {
    pruneDiplomacyState(w);
  }
}

export function pruneDiplomacyState(w: WorldState): void {
  const now = campaignMinute(w);
  if (w.diplomacyOffers) {
    w.diplomacyOffers = w.diplomacyOffers.filter(
      (o) =>
        o.status === 'pending' ||
        o.status === 'scheduled' ||
        now - o.expiresAt <= FULL_WEEK_MINUTES,
    );
    if (!w.diplomacyOffers.length) delete w.diplomacyOffers;
  }
  for (const g of Object.values(w.gangs)) {
    if (g.truceUntil) {
      for (const [id, until] of Object.entries(g.truceUntil)) {
        const otherId = Number(id);
        const other = w.gangs[otherId];
        if (!other || other.eliminated || g.eliminated) {
          delete g.truceUntil[otherId];
          continue;
        }
        if (now >= until) {
          delete g.truceUntil[otherId];
          if (other.truceUntil) {
            delete other.truceUntil[g.id];
            if (!Object.keys(other.truceUntil).length) delete other.truceUntil;
          }
          recordTruceHonoured(w, g.id, otherId);
        }
      }
      if (!Object.keys(g.truceUntil).length) delete g.truceUntil;
    }
    if (g.ultimatumCooldownUntil) {
      for (const [id, until] of Object.entries(g.ultimatumCooldownUntil)) {
        if (now >= until || !w.gangs[Number(id)] || w.gangs[Number(id)].eliminated) {
          delete g.ultimatumCooldownUntil[Number(id)];
        }
      }
      if (!Object.keys(g.ultimatumCooldownUntil).length) delete g.ultimatumCooldownUntil;
    }
    if (g.vendettas) {
      g.vendettas = g.vendettas.filter(
        (v) =>
          now < v.expiresAt &&
          !!w.gangs[v.targetGangId] &&
          !w.gangs[v.targetGangId].eliminated &&
          (v.targetPersonId == null || w.people[v.targetPersonId]?.status !== 'dead'),
      );
      if (!g.vendettas.length) delete g.vendettas;
    }
  }
}
