import { campaignMinute, FULL_DAY_MINUTES, FULL_WEEK_MINUTES } from '../calendar';
import { peopleList } from '../entityLists';
import { buildingMapIntel } from '../mapIntel';
import type { Gang, GangTacticalMo, ID, RivalMemoryEntry, WorldState } from '../types';
import { allBuildings } from '../world';
import { DOCTRINE_LABELS, DOCTRINE_SUMMARIES, gangDoctrine } from './doctrines';

const clampInt = (lo: number, hi: number, v: number): number =>
  Math.max(lo, Math.min(hi, Math.round(v)));

export function getRivalMemory(gang: Gang, rivalId: ID): RivalMemoryEntry | undefined {
  return gang.rivalMemory?.[rivalId];
}

export function ensureRivalMemory(gang: Gang, rivalId: ID): RivalMemoryEntry {
  const table = (gang.rivalMemory ??= {});
  let entry = table[rivalId];
  if (!entry) {
    entry = {
      trust: 0,
      submissiveness: 0,
      deterrence: 0,
    };
    table[rivalId] = entry;
  }
  return entry;
}

function ensureTacticalMo(gang: Gang): GangTacticalMo {
  return (gang.tacticalMo ??= {
    trucksHijacked: 0,
    premisesAttacked: 0,
    kidnappings: 0,
  });
}

export function bumpRivalInteractions(w: WorldState, gangAId: ID, gangBId: ID, delta = 1): void {
  if (gangAId === gangBId) return;
  const a = w.gangs[gangAId];
  const b = w.gangs[gangBId];
  if (!a || !b) return;
  const memA = ensureRivalMemory(a, gangBId);
  const memB = ensureRivalMemory(b, gangAId);
  memA.interactions = clampInt(0, 1000, (memA.interactions ?? 0) + delta);
  memB.interactions = clampInt(0, 1000, (memB.interactions ?? 0) + delta);
}

/**
 * Unlock a rival gang's operational doctrine & temperament dossier for `viewerGangId`
 * (called immediately when `buySnitchInfo` covers `rivalGangId`).
 */
export function unlockSnitchGangIntel(w: WorldState, viewerGangId: ID, rivalGangId: ID): void {
  if (viewerGangId === rivalGangId) return;
  const viewer = w.gangs[viewerGangId];
  const rival = w.gangs[rivalGangId];
  if (!viewer || !rival) return;
  const entry = ensureRivalMemory(viewer, rivalGangId);
  entry.snitchIntelUnlocked = true;
}

/**
 * Record a visually observed illicit freight delivery or hijack encounter involving `rivalGangId`.
 */
export function recordObservedRivalDelivery(w: WorldState, viewerGangId: ID, rivalGangId: ID): void {
  if (viewerGangId === rivalGangId) return;
  const viewer = w.gangs[viewerGangId];
  const rival = w.gangs[rivalGangId];
  if (!viewer || !rival || viewer.eliminated || rival.eliminated) return;
  const entry = ensureRivalMemory(viewer, rivalGangId);
  entry.observedDeliveries = clampInt(0, 1000, (entry.observedDeliveries ?? 0) + 1);
}

/**
 * True ONLY when `viewerGangId` has honestly uncovered `rivalGangId`'s operational doctrine via:
 * (a) a purchased Snitch report covering `rivalGangId`,
 * (b) at least 1 discovered centre-lot illicit building (`knowledge >= 3` or `rivalDiscovered`), or
 * (c) at least 2 visually observed illicit freight deliveries / hijack encounters.
 */
export function isRivalDoctrineRevealed(w: WorldState, viewerGangId: ID, rivalGangId: ID): boolean {
  if (viewerGangId === rivalGangId) return true;
  const viewer = w.gangs[viewerGangId];
  const rival = w.gangs[rivalGangId];
  if (!viewer || !rival) return false;

  const mem = viewer.rivalMemory?.[rivalGangId];
  if (mem?.snitchIntelUnlocked) return true;
  if ((mem?.observedDeliveries ?? 0) >= 2) return true;

  for (const b of allBuildings(w)) {
    if (b.ownerGangId !== rivalGangId || b.state === 'destroyed' || b.cls !== 'illegal') continue;
    if (!b.isHQ && (b.knowledge[viewerGangId] ?? 0) >= 3) return true;
  }

  for (const p of peopleList(w)) {
    const hold = p.captivity;
    if (
      hold?.rivalDiscovered &&
      p.capturedBy === rivalGangId &&
      p.gangId === viewerGangId &&
      w.buildings[hold.officeId]?.ownerGangId === rivalGangId
    ) {
      return true;
    }
  }

  return false;
}

export function rivalDoctrineDisplay(
  w: WorldState,
  viewerGangId: ID,
  rivalGangId: ID,
): { revealed: boolean; label: string; summary: string } {
  const rival = w.gangs[rivalGangId];
  if (!rival) {
    return {
      revealed: false,
      label: 'Unknown Operations',
      summary: 'Operations unknown.',
    };
  }
  if (!isRivalDoctrineRevealed(w, viewerGangId, rivalGangId)) {
    return {
      revealed: false,
      label: 'Unknown Operations',
      summary:
        'Operations unknown — scout a hidden back-lot racket, spot their contraband trucks, or buy snitch intel.',
    };
  }
  const doc = gangDoctrine(w, rival);
  return {
    revealed: true,
    label: DOCTRINE_LABELS[doc],
    summary: DOCTRINE_SUMMARIES[doc],
  };
}

/**
 * True ONLY when `viewerGangId` has bought Snitch intel on `rivalGangId` OR
 * completed `>= 2` direct diplomatic/attributed hostile interactions with them.
 */
export function isRivalTemperamentRevealed(w: WorldState, viewerGangId: ID, rivalGangId: ID): boolean {
  if (viewerGangId === rivalGangId) return true;
  const viewer = w.gangs[viewerGangId];
  const rival = w.gangs[rivalGangId];
  if (!viewer || !rival) return false;
  if (rival.sitDownBetrayer) return true;
  const mem = viewer.rivalMemory?.[rivalGangId];
  if (mem?.snitchIntelUnlocked) return true;
  return (mem?.interactions ?? 0) >= 2;
}

export function rivalTemperamentDisplay(
  w: WorldState,
  viewerGangId: ID,
  rivalGangId: ID,
): { revealed: boolean; label: string; summary: string } {
  const rival = w.gangs[rivalGangId];
  if (!rival) {
    return {
      revealed: false,
      label: 'Unproven Reputation',
      summary: 'Reputation unproven.',
    };
  }
  if (!isRivalTemperamentRevealed(w, viewerGangId, rivalGangId)) {
    return {
      revealed: false,
      label: 'Unproven Reputation',
      summary:
        'Reputation unproven — test them in diplomacy or combat, or buy a snitch dossier.',
    };
  }

  const viewer = w.gangs[viewerGangId];
  const mem = viewer?.rivalMemory?.[rivalGangId];
  const infamy = rival.underworldInfamy ?? 0;
  const trust = mem?.trust ?? 0;
  const docKnown = isRivalDoctrineRevealed(w, viewerGangId, rivalGangId);
  const doc = gangDoctrine(w, rival);

  if (rival.sitDownBetrayer || infamy >= 35 || trust <= -35) {
    return {
      revealed: true,
      label: 'Word-Breaker',
      summary: rival.sitDownBetrayer
        ? 'Pariah across the underworld for ambushing a neutral-ground Sit-Down summit.'
        : 'Notorious across the underworld for breaking truces or betraying ransom deals.',
    };
  }
  if (trust >= 25 && infamy < 15) {
    return {
      revealed: true,
      label: docKnown && doc === 'syndicate' ? 'Honourable Syndicate' : 'Man of His Word',
      summary: 'Has honoured prior truces and ransom bargains without treachery.',
    };
  }
  if (rival.personality === 'aggressive') {
    return {
      revealed: true,
      label: 'Hot-Blooded Enforcer',
      summary: 'Quick to press ultimatums, retaliate in blood, and escalate turf disputes.',
    };
  }
  if (rival.personality === 'passive') {
    return {
      revealed: true,
      label: 'Cautious Earner',
      summary: 'Prefers quiet rackets and negotiated settlements over costly street wars.',
    };
  }
  return {
    revealed: true,
    label: docKnown && doc === 'syndicate' ? 'Cold Calculator' : 'Pragmatic Boss',
    summary: 'Weighs odds, leverage, and tribute margins before committing muscle.',
  };
}

/**
 * Breaking an active truce spikes public `underworldInfamy` on `breakerId`
 * and sharply lowers trust across the victim and wider underworld.
 */
export function recordTruceBetrayal(w: WorldState, breakerId: ID, victimId: ID): void {
  if (breakerId === victimId) return;
  const breaker = w.gangs[breakerId];
  const victim = w.gangs[victimId];
  if (!breaker || !victim) return;

  breaker.underworldInfamy = clampInt(0, 100, (breaker.underworldInfamy ?? 0) + 45);
  const victimMem = ensureRivalMemory(victim, breakerId);
  victimMem.trust = clampInt(-100, 100, victimMem.trust - 55);
  victimMem.submissiveness = clampInt(0, 100, victimMem.submissiveness - 25);

  for (const other of Object.values(w.gangs)) {
    if (other.id === breakerId || other.id === victimId || other.eliminated) continue;
    const m = ensureRivalMemory(other, breakerId);
    m.trust = clampInt(-100, 100, m.trust - 20);
  }
  bumpRivalInteractions(w, breakerId, victimId, 1);
}

/**
 * Harming or executing a hostage after ransom was paid (or betraying a fresh ransom bargain)
 * spikes `underworldInfamy` even harder than a broken truce.
 */
export function recordRansomBetrayal(w: WorldState, betrayerId: ID, victimId: ID): void {
  if (betrayerId === victimId) return;
  const betrayer = w.gangs[betrayerId];
  const victim = w.gangs[victimId];
  if (!betrayer || !victim) return;

  betrayer.underworldInfamy = clampInt(0, 100, (betrayer.underworldInfamy ?? 0) + 55);
  const victimMem = ensureRivalMemory(victim, betrayerId);
  victimMem.trust = clampInt(-100, 100, victimMem.trust - 65);
  delete victimMem.lastRansomPaidAt;

  for (const other of Object.values(w.gangs)) {
    if (other.id === betrayerId || other.id === victimId || other.eliminated) continue;
    const m = ensureRivalMemory(other, betrayerId);
    m.trust = clampInt(-100, 100, m.trust - 25);
  }
  bumpRivalInteractions(w, betrayerId, victimId, 1);
}

/**
 * Peaceful completion of a neutral-venue Sit-Down significantly raises bilateral trust.
 */
export function recordSitDownHonoured(w: WorldState, gangAId: ID, gangBId: ID): void {
  if (gangAId === gangBId) return;
  const a = w.gangs[gangAId];
  const b = w.gangs[gangBId];
  if (!a || !b) return;
  const memA = ensureRivalMemory(a, gangBId);
  const memB = ensureRivalMemory(b, gangAId);
  memA.trust = clampInt(-100, 100, memA.trust + 28);
  memB.trust = clampInt(-100, 100, memB.trust + 28);
  bumpRivalInteractions(w, gangAId, gangBId, 1);
}

/**
 * Turning a neutral-ground Sit-Down into a bloodbath brands `betrayerId` across the
 * entire underworld (`underworldInfamy = 100`, permanent `sitDownBetrayer = true`).
 */
export function recordSitDownBetrayal(w: WorldState, betrayerId: ID, victimId: ID): void {
  if (betrayerId === victimId) return;
  const betrayer = w.gangs[betrayerId];
  const victim = w.gangs[victimId];
  if (!betrayer || !victim) return;

  betrayer.underworldInfamy = 100;
  betrayer.sitDownBetrayer = true;

  const victimMem = ensureRivalMemory(victim, betrayerId);
  victimMem.trust = -100;
  victimMem.submissiveness = 0;

  for (const other of Object.values(w.gangs)) {
    if (other.id === betrayerId || other.id === victimId || other.eliminated) continue;
    const m = ensureRivalMemory(other, betrayerId);
    m.trust = clampInt(-100, 100, m.trust - 65);
    m.interactions = clampInt(0, 1000, (m.interactions ?? 0) + 2);
  }
  bumpRivalInteractions(w, betrayerId, victimId, 2);
}

/**
 * Check if `attackerId` just harmed/killed a member of `victimGangId` within 24h of
 * receiving a ransom payment from `victimGangId`, and record a ransom betrayal if so.
 */
export function checkPostRansomBetrayal(w: WorldState, attackerId: ID, victimGangId: ID): boolean {
  if (attackerId === victimGangId) return false;
  const victim = w.gangs[victimGangId];
  const paidAt = victim?.rivalMemory?.[attackerId]?.lastRansomPaidAt;
  if (paidAt == null) return false;
  if (campaignMinute(w) - paidAt <= FULL_DAY_MINUTES) {
    recordRansomBetrayal(w, attackerId, victimGangId);
    return true;
  }
  return false;
}

/**
 * Letting an active truce expire peacefully to completion builds bilateral `trust`.
 */
export function recordTruceHonoured(w: WorldState, gangAId: ID, gangBId: ID): void {
  if (gangAId === gangBId) return;
  const a = w.gangs[gangAId];
  const b = w.gangs[gangBId];
  if (!a || !b || a.eliminated || b.eliminated) return;

  const memA = ensureRivalMemory(a, gangBId);
  const memB = ensureRivalMemory(b, gangAId);
  memA.trust = clampInt(-100, 100, memA.trust + 18);
  memB.trust = clampInt(-100, 100, memB.trust + 18);
  if (a.underworldInfamy) a.underworldInfamy = clampInt(0, 100, a.underworldInfamy - 6);
  if (b.underworldInfamy) b.underworldInfamy = clampInt(0, 100, b.underworldInfamy - 6);
  bumpRivalInteractions(w, gangAId, gangBId, 1);
}

/**
 * Releasing a ransomed captive unharmed builds bilateral `trust` and stamps `lastRansomPaidAt`.
 */
export function recordRansomHonoured(w: WorldState, captorId: ID, payerId: ID): void {
  if (captorId === payerId) return;
  const captor = w.gangs[captorId];
  const payer = w.gangs[payerId];
  if (!captor || !payer) return;

  const payerMem = ensureRivalMemory(payer, captorId);
  const captorMem = ensureRivalMemory(captor, payerId);
  payerMem.trust = clampInt(-100, 100, payerMem.trust + 20);
  payerMem.lastRansomPaidAt = campaignMinute(w);
  captorMem.trust = clampInt(-100, 100, captorMem.trust + 10);
  if (captor.underworldInfamy) {
    captor.underworldInfamy = clampInt(0, 100, captor.underworldInfamy - 5);
  }
  bumpRivalInteractions(w, captorId, payerId, 1);
}

/**
 * Paying an ultimatum marks `payerId` as more submissive in `senderId`'s eyes.
 */
export function recordUltimatumPaid(w: WorldState, senderId: ID, payerId: ID): void {
  if (senderId === payerId) return;
  const sender = w.gangs[senderId];
  const payer = w.gangs[payerId];
  if (!sender || !payer) return;

  const mem = ensureRivalMemory(sender, payerId);
  mem.submissiveness = clampInt(0, 100, mem.submissiveness + 30);
  mem.deterrence = clampInt(0, 100, mem.deterrence - 12);
  delete mem.refusedUltimatumUntil;
  bumpRivalInteractions(w, senderId, payerId, 1);
}

/**
 * Refusing (or ignoring) an ultimatum opens a 7-day window where retaliatory
 * damage inflicted by `refuserId` sharply raises `deterrence` on `senderId`.
 */
export function recordUltimatumRefused(w: WorldState, senderId: ID, refuserId: ID): void {
  if (senderId === refuserId) return;
  const sender = w.gangs[senderId];
  const refuser = w.gangs[refuserId];
  if (!sender || !refuser) return;

  const mem = ensureRivalMemory(sender, refuserId);
  mem.submissiveness = clampInt(0, 100, mem.submissiveness - 18);
  mem.refusedUltimatumUntil = campaignMinute(w) + FULL_WEEK_MINUTES;
  bumpRivalInteractions(w, senderId, refuserId, 1);
}

/**
 * Record real attributed damage (`kill`, `torch`, `bomb`, `raid`, `smashUp`, `hijack`)
 * inflicted by `attackerId` onto `victimId`. Doubles deterrence when following a refused ultimatum!
 */
export function recordRetaliatoryDamage(
  w: WorldState,
  victimId: ID,
  attackerId: ID,
  baseSeverity = 16,
): void {
  if (victimId === attackerId) return;
  const victim = w.gangs[victimId];
  const attacker = w.gangs[attackerId];
  if (!victim || !attacker) return;

  const now = campaignMinute(w);
  const mem = ensureRivalMemory(victim, attackerId);
  const afterRefusedUltimatum =
    mem.refusedUltimatumUntil != null && now <= mem.refusedUltimatumUntil;
  const gain = afterRefusedUltimatum ? Math.round(baseSeverity * 2.1) : baseSeverity;
  mem.deterrence = clampInt(0, 100, mem.deterrence + gain);
  mem.submissiveness = clampInt(0, 100, mem.submissiveness - (afterRefusedUltimatum ? 25 : 10));
  bumpRivalInteractions(w, victimId, attackerId, 1);
}

export function recordTruckHijacked(
  w: WorldState,
  victimGangId: ID,
  attributedAttackerGangId?: ID | null,
): void {
  const victim = w.gangs[victimGangId];
  if (!victim || victim.eliminated) return;
  const mo = ensureTacticalMo(victim);
  mo.trucksHijacked = clampInt(0, 20, mo.trucksHijacked + 1);
  if (
    attributedAttackerGangId != null &&
    attributedAttackerGangId !== victimGangId &&
    w.gangs[attributedAttackerGangId] &&
    !w.gangs[attributedAttackerGangId].eliminated
  ) {
    mo.lastHijackerGangId = attributedAttackerGangId;
    recordObservedRivalDelivery(w, attributedAttackerGangId, victimGangId);
    recordObservedRivalDelivery(w, victimGangId, attributedAttackerGangId);
    recordRetaliatoryDamage(w, victimGangId, attributedAttackerGangId, 18);
  }
}

export function recordPremisesAttacked(
  w: WorldState,
  victimGangId: ID,
  attributedAttackerGangId?: ID | null,
  severity = 16,
): void {
  const victim = w.gangs[victimGangId];
  if (!victim || victim.eliminated) return;
  const mo = ensureTacticalMo(victim);
  mo.premisesAttacked = clampInt(0, 20, mo.premisesAttacked + 1);
  if (
    attributedAttackerGangId != null &&
    attributedAttackerGangId !== victimGangId &&
    w.gangs[attributedAttackerGangId] &&
    !w.gangs[attributedAttackerGangId].eliminated
  ) {
    checkPostRansomBetrayal(w, attributedAttackerGangId, victimGangId);
    recordRetaliatoryDamage(w, victimGangId, attributedAttackerGangId, severity);
  }
}

export function recordMemberKidnapped(
  w: WorldState,
  victimGangId: ID,
  isLeadership: boolean,
  attributedAttackerGangId?: ID | null,
): void {
  const victim = w.gangs[victimGangId];
  if (!victim || victim.eliminated) return;
  const mo = ensureTacticalMo(victim);
  mo.kidnappings = clampInt(0, 20, mo.kidnappings + 1);
  if (isLeadership) {
    recordBossTrauma(w, victimGangId, 9 * FULL_DAY_MINUTES);
  }
  if (
    attributedAttackerGangId != null &&
    attributedAttackerGangId !== victimGangId &&
    w.gangs[attributedAttackerGangId] &&
    !w.gangs[attributedAttackerGangId].eliminated
  ) {
    checkPostRansomBetrayal(w, attributedAttackerGangId, victimGangId);
    recordRetaliatoryDamage(w, victimGangId, attributedAttackerGangId, 18);
  }
}

/**
 * Trigger 1–2 weeks of defensive consolidation & legal/cop protection when the Boss
 * narrowly survives an assassination/kidnapping or the FBI opens an illicit-venue inquiry.
 */
export function recordBossTrauma(
  w: WorldState,
  gangId: ID,
  durationMinutes = 10 * FULL_DAY_MINUTES,
): void {
  const gang = w.gangs[gangId];
  if (!gang || gang.eliminated) return;
  const mo = ensureTacticalMo(gang);
  const until = campaignMinute(w) + durationMinutes;
  mo.traumaUntil = Math.max(mo.traumaUntil ?? 0, until);
}

export function isUnderTrauma(w: WorldState, gang: Gang): boolean {
  return (gang.tacticalMo?.traumaUntil ?? 0) > campaignMinute(w);
}

/**
 * Anti-Kingpin Underworld Balancing (100% Honest Fog-of-War):
 * Returns the dominant gang's ID if and only if a single active gang visibly controls
 * strictly `> 50%` of known protected storefronts + public fronts on `viewerGangId`'s map
 * (with at least 6 known claimed public storefronts so Day-1 noise never misfires).
 */
export function evaluateVisibleKingpin(w: WorldState, viewerGangId: ID): ID | null {
  let totalKnownClaimed = 0;
  const counts = new Map<ID, number>();

  for (const b of allBuildings(w)) {
    if (b.state === 'destroyed' || b.cls === 'illegal' || b.cls === 'empty' || b.cls === 'municipal') {
      continue;
    }
    const intel = buildingMapIntel(b, viewerGangId);
    const controller = intel.ownerGangId ?? intel.protectionGangId;
    if (controller == null || !w.gangs[controller] || w.gangs[controller].eliminated) continue;
    totalKnownClaimed++;
    counts.set(controller, (counts.get(controller) ?? 0) + 1);
  }

  if (totalKnownClaimed < 6) return null;
  for (const [gangId, count] of counts) {
    if (count * 2 > totalKnownClaimed) {
      return gangId;
    }
  }
  return null;
}

/**
 * Gentle Sunday settlement decay so old grudges, MO counters, and infamy fade gradually unless renewed.
 */
export function decayWeeklyRivalMemory(w: WorldState): void {
  const now = campaignMinute(w);
  for (const g of Object.values(w.gangs)) {
    if (g.eliminated) continue;

    if (g.underworldInfamy != null) {
      const nextInfamy = Math.max(0, Math.round(g.underworldInfamy * 0.85) - 2);
      if (nextInfamy > 0) g.underworldInfamy = nextInfamy;
      else delete g.underworldInfamy;
    }

    if (g.rivalMemory) {
      for (const [rawId, entry] of Object.entries(g.rivalMemory)) {
        const rid = Number(rawId);
        if (!w.gangs[rid] || w.gangs[rid].eliminated || rid === g.id) {
          delete g.rivalMemory[rid];
          continue;
        }
        entry.trust =
          entry.trust > 0
            ? Math.max(0, Math.round(entry.trust * 0.9) - 1)
            : entry.trust < 0
              ? Math.min(0, Math.round(entry.trust * 0.9) + 1)
              : 0;
        entry.submissiveness = Math.max(0, Math.round(entry.submissiveness * 0.85) - 2);
        entry.deterrence = Math.max(0, Math.round(entry.deterrence * 0.85) - 2);
        if (entry.refusedUltimatumUntil != null && now >= entry.refusedUltimatumUntil) {
          delete entry.refusedUltimatumUntil;
        }
        if (entry.lastRansomPaidAt != null && now - entry.lastRansomPaidAt > FULL_DAY_MINUTES) {
          delete entry.lastRansomPaidAt;
        }
        const isEmpty =
          entry.trust === 0 &&
          entry.submissiveness === 0 &&
          entry.deterrence === 0 &&
          entry.refusedUltimatumUntil == null &&
          entry.lastRansomPaidAt == null &&
          !entry.interactions &&
          !entry.observedDeliveries &&
          !entry.snitchIntelUnlocked;
        if (isEmpty) delete g.rivalMemory[rid];
      }
      if (!Object.keys(g.rivalMemory).length) delete g.rivalMemory;
    }

    if (g.tacticalMo) {
      g.tacticalMo.trucksHijacked = Math.max(0, g.tacticalMo.trucksHijacked - 1);
      g.tacticalMo.premisesAttacked = Math.max(0, g.tacticalMo.premisesAttacked - 1);
      g.tacticalMo.kidnappings = Math.max(0, g.tacticalMo.kidnappings - 1);
      if (
        g.tacticalMo.lastHijackerGangId != null &&
        (g.tacticalMo.trucksHijacked === 0 ||
          !w.gangs[g.tacticalMo.lastHijackerGangId] ||
          w.gangs[g.tacticalMo.lastHijackerGangId].eliminated)
      ) {
        delete g.tacticalMo.lastHijackerGangId;
      }
      if (g.tacticalMo.traumaUntil != null && now >= g.tacticalMo.traumaUntil) {
        delete g.tacticalMo.traumaUntil;
      }
      if (
        g.tacticalMo.trucksHijacked === 0 &&
        g.tacticalMo.premisesAttacked === 0 &&
        g.tacticalMo.kidnappings === 0 &&
        g.tacticalMo.lastHijackerGangId == null &&
        g.tacticalMo.traumaUntil == null
      ) {
        delete g.tacticalMo;
      }
    }
  }
}

export function cleanupEliminatedGangMemory(w: WorldState, eliminatedGangId: ID): void {
  const dead = w.gangs[eliminatedGangId];
  if (dead) {
    delete dead.rivalMemory;
    delete dead.underworldInfamy;
    delete dead.tacticalMo;
  }
  for (const g of Object.values(w.gangs)) {
    if (g.rivalMemory) {
      delete g.rivalMemory[eliminatedGangId];
      if (!Object.keys(g.rivalMemory).length) delete g.rivalMemory;
    }
    if (g.tacticalMo?.lastHijackerGangId === eliminatedGangId) {
      delete g.tacticalMo.lastHijackerGangId;
    }
  }
}
