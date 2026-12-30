import { interrogatePrisoner } from '../api/prisonersDiplomacyApi';
import { fail, ok, type ApiResult } from '../api/types';
import { campaignMinute, FULL_DAY_MINUTES, hourOfDay } from '../calendar';
import {
  demandRansom,
  freeCaptive,
  invalidateRansomOffersForCaptive,
  pressureOfficial,
  pressureOwner,
  ransomQuote,
  refusedOwnerSites,
} from '../captivity';
import { newId } from '../citygen';
import { CELL } from '../constants';
import { peopleList } from '../entityLists';
import { addMessage, blockAtPos } from '../events';
import { killPerson, nearestOffice } from '../execution/teamLifecycle';
import { payCash, receiveCash } from '../finances';
import { buildingMapIntel, personMapPosition } from '../mapIntel';
import type { Rng } from '../rng';
import { sendHome } from '../transport';
import type {
  Building,
  DiplomacyOffer,
  Gang,
  ID,
  Person,
  Vec2,
  WorldState,
} from '../types';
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
} from '../world';
import type { AiTimePhase } from '../ai';
import { evaluateGangFinances, releaseVentureEscrowForEmergency } from './cfo';
import { gangDoctrine, gangOperatingReserve, type LiveJob } from './doctrines';
import { recordRansomHonoured } from './memory';

export { invalidateRansomOffersForCaptive };

/** 5 to 7 game days between AI kidnap orders per gang (7,200..10,080 minutes). */
export const AI_KIDNAP_COOLDOWN_MIN = 5 * FULL_DAY_MINUTES;
export const AI_KIDNAP_COOLDOWN_MAX = 7 * FULL_DAY_MINUTES;
/** Maximum captives an AI gang will hold/abduct at once. */
export const MAX_AI_CAPTIVES = 2;
/** 36 to 48 game hours on formal ransom demands (2,160..2,880 minutes). */
export const RANSOM_DEADLINE_MIN = 36 * 60;
export const RANSOM_DEADLINE_MAX = 48 * 60;

/**
 * True ONLY when `viewerGangId` has genuinely discovered `officeId` (`knowledge >= 3`)
 * or traced `captive` to that safe house (`rivalDiscovered === true`).
 */
export function safeHouseKnownToGang(
  w: WorldState,
  viewerGangId: ID,
  officeId: ID,
  captive?: Person,
): boolean {
  const office = w.buildings[officeId];
  if (!office || office.state === 'destroyed') return false;
  if ((office.knowledge[viewerGangId] ?? 0) >= 3) return true;
  if (captive?.captivity?.officeId === officeId && captive.captivity.rivalDiscovered) {
    return true;
  }
  return false;
}

/**
 * Determine which rival gangs `gang` honestly suspects of holding `captive`
 * (via witnessed snatch, received ransom demand, or active war/aggression).
 */
export function suspectedCaptorGangIds(w: WorldState, gang: Gang, captive: Person): Set<ID> {
  const out = new Set<ID>();
  if (captive.captivity?.knownCaptorGangId != null) {
    const g = w.gangs[captive.captivity.knownCaptorGangId];
    if (g && !g.eliminated && g.id !== gang.id) out.add(g.id);
  }
  for (const o of w.diplomacyOffers ?? []) {
    if (o.kind === 'ransomDemand' && o.captivePersonId === captive.id && o.toGangId === gang.id) {
      const g = w.gangs[o.fromGangId];
      if (g && !g.eliminated && g.id !== gang.id) out.add(g.id);
    }
  }
  if (out.size > 0) return out;

  for (const other of Object.values(w.gangs)) {
    if (other.id === gang.id || other.eliminated) continue;
    const myStance = gang.offered[other.id] ?? 'peace';
    const theirStance = gang.known[other.id] ?? 'peace';
    if (
      myStance === 'war' ||
      myStance === 'aggression' ||
      theirStance === 'war' ||
      theirStance === 'aggression'
    ) {
      out.add(other.id);
    }
  }
  if (out.size > 0) return out;

  for (const other of Object.values(w.gangs)) {
    if (other.id !== gang.id && !other.eliminated) out.add(other.id);
  }
  return out;
}

/**
 * Strictly fog-of-war honest safe-house lookup for `captive`:
 * NEVER reads `captive.captivity.officeId` unless `rivalDiscovered` is already true!
 * Otherwise returns only standing rival `'office'` buildings that `gang` has
 * already uncovered (`(b.knowledge[gang.id] ?? 0) >= 3`) belonging to suspected captors.
 */
export function knownCandidateSafeHouses(w: WorldState, gang: Gang, captive: Person): Building[] {
  const hold = captive.captivity;
  if (!hold || hold.stage !== 'held') return [];

  if (hold.rivalDiscovered) {
    const traced = w.buildings[hold.officeId];
    if (
      traced &&
      traced.state !== 'destroyed' &&
      traced.ownerGangId !== gang.id &&
      (traced.knowledge[gang.id] ?? 0) >= 3
    ) {
      return [traced];
    }
  }

  const suspects = suspectedCaptorGangIds(w, gang, captive);
  return allBuildings(w).filter(
    (b) =>
      (b.isHQ || b.typeId === 'office') &&
      b.state !== 'destroyed' &&
      b.ownerGangId != null &&
      b.ownerGangId !== gang.id &&
      suspects.has(b.ownerGangId) &&
      (b.knowledge[gang.id] ?? 0) >= 3,
  );
}

function isHighValueMember(w: WorldState, p: Person): boolean {
  if (p.role === 'lieutenant' || p.role === 'lawyer' || p.role === 'accountant' || p.role === 'boss') {
    return true;
  }
  if (p.gangId != null && w.gangs[p.gangId]?.teamIds.some((tid) => w.teams[tid]?.lieutenantId === p.id)) {
    return true;
  }
  return false;
}

export function quoteAiRansomDemand(
  w: WorldState,
  captor: Gang,
  captive: Person,
  discountMultiplier = 1,
): number {
  const doctrine = gangDoctrine(w, captor);
  const docMult = doctrine === 'enforcer' ? 1.15 : doctrine === 'syndicate' ? 1.08 : 0.95;
  const victimGang = captive.gangId != null ? w.gangs[captive.gangId] : undefined;
  const wealthFactor = victimGang ? Math.min(1.25, Math.max(0.8, (victimGang.cash + 4000) / 14000)) : 1;

  if (isHighValueMember(w, captive)) {
    const raw = (3100 + (captive.skills.intelligence + captive.skills.organization) * 90) * docMult * wealthFactor * discountMultiplier;
    return Math.max(2500, Math.min(4500, Math.round(raw / 50) * 50));
  }
  const raw = (1250 + (captive.skills.firearms + captive.skills.intimidation) * 45) * docMult * wealthFactor * discountMultiplier;
  return Math.max(1000, Math.min(1800, Math.round(raw / 50) * 50));
}

function playerSafeAlertAnchor(w: WorldState, playerGangId: ID, officeId: ID, captive: Person): {
  pos: Vec2 | null;
  buildingId: ID | null;
} {
  if (safeHouseKnownToGang(w, playerGangId, officeId, captive)) {
    const office = w.buildings[officeId];
    return {
      pos: office ? buildingDoor(w, office) : null,
      buildingId: office ? office.id : null,
    };
  }
  const playerHq = nearestOffice(w, playerGangId, w.blocks[0]?.center ?? { x: 0, y: 0 });
  return {
    pos: playerHq ? { ...w.lots[playerHq.lotId].center } : w.blocks[0] ? { ...w.blocks[0].center } : null,
    buildingId: null,
  };
}

/**
 * Issue a formal 36–48h Ransom Demand (`DiplomacyOffer` with `kind: 'ransomDemand'`)
 * once an AI gang holds a rival/player gang member at an owned safe house.
 */
export function issueAiRansomDemand(
  w: WorldState,
  rng: Rng,
  captorGangId: ID,
  captiveId: ID,
  discountMultiplier = 1,
): DiplomacyOffer | null {
  const captor = w.gangs[captorGangId];
  const captive = w.people[captiveId];
  const hold = captive?.captivity;
  if (
    !captor ||
    captor.eliminated ||
    !captive ||
    captive.status !== 'kidnapped' ||
    captive.capturedBy !== captorGangId ||
    hold?.stage !== 'held' ||
    captive.gangId == null ||
    captive.gangId === captorGangId
  ) {
    return null;
  }
  const toGang = w.gangs[captive.gangId];
  if (!toGang || toGang.eliminated) return null;

  const now = campaignMinute(w);
  const existing = (w.diplomacyOffers ?? []).find(
    (o) => o.kind === 'ransomDemand' && o.captivePersonId === captive.id && o.status === 'pending' && now < o.expiresAt,
  );
  if (existing) return existing;

  const cashDemand = quoteAiRansomDemand(w, captor, captive, discountMultiplier);
  const deadlineMinutes = rng.int(36, 48) * 60; // 2,160..2,880 minutes (36-48h)

  hold.knownCaptorGangId = captor.id;
  hold.lastDemandAt = now;
  hold.demandCount = (hold.demandCount ?? 0) + 1;

  const offer: DiplomacyOffer = {
    id: newId(w),
    fromGangId: captor.id,
    toGangId: toGang.id,
    kind: 'ransomDemand',
    cashDemand,
    captivePersonId: captive.id,
    createdAt: now,
    expiresAt: now + deadlineMinutes,
    status: 'pending',
  };
  (w.diplomacyOffers ??= []).push(offer);

  if (toGang.isPlayer) {
    const anchor = playerSafeAlertAnchor(w, toGang.id, hold.officeId, captive);
    const hours = Math.round(deadlineMinutes / 60);
    addMessage(
      w,
      'combat',
      `${captor.name} demands $${cashDemand.toLocaleString('en-US')} ransom within ${hours}h for your captured ${captive.role}, ${captive.name}!`,
      anchor.pos,
      captive.id,
      undefined,
      anchor.buildingId,
      'diplomacy',
    );
  }
  return offer;
}

/**
 * Resolve a refused or expired AI ransom demand according to captor doctrine & blood grudges.
 */
export function resolveUnpaidAiRansom(
  w: WorldState,
  rng: Rng | undefined,
  captor: Gang,
  victimGang: Gang,
  captive: Person,
): void {
  if (
    captive.status !== 'kidnapped' ||
    captive.capturedBy !== captor.id ||
    captive.captivity?.stage !== 'held'
  ) {
    return;
  }
  const now = campaignMinute(w);
  const doctrine = gangDoctrine(w, captor);
  const hasBloodVendetta = (captor.vendettas ?? []).some(
    (v) =>
      now < v.expiresAt &&
      v.targetGangId === victimGang.id &&
      (v.reason === 'killedLieutenant' || v.reason === 'brokenTruce'),
  );
  const roll = (p: number) => (rng ? rng.chance(p) : p >= 0.5);

  if (doctrine === 'enforcer' || hasBloodVendetta) {
    const executeProb = hasBloodVendetta ? 0.5 : 0.32;
    if (roll(executeProb)) {
      captor.evidence = Math.min(100, captor.evidence + 12);
      // Mark knownCaptorGangId / rivalDiscovered so custody execution carries real attribution & body consequences.
      if (captive.captivity) captive.captivity.rivalDiscovered = true;
      killPerson(w, captive, `executed in captivity by ${captor.name} after ransom was refused`, captor.id, captor.bossId);
      captor.prisonerIds = captor.prisonerIds.filter((id) => id !== captive.id);
      if (victimGang.isPlayer) {
        const hq = nearestOffice(w, victimGang.id, w.blocks[0]?.center ?? { x: 0, y: 0 });
        addMessage(
          w,
          'combat',
          `${captor.name} executed ${captive.name} after their ransom demand went unpaid!`,
          hq ? { ...w.lots[hq.lotId].center } : null,
          captive.id,
          'gunshot',
          null,
          'kidnap',
        );
      }
      return;
    }
    // Otherwise rough up the hostage and keep holding them under guard.
    captive.hp = Math.max(12, captive.hp - (rng ? rng.int(18, 32) : 24));
    if (victimGang.isPlayer) {
      const anchor = playerSafeAlertAnchor(w, victimGang.id, captive.captivity.officeId, captive);
      addMessage(
        w,
        'combat',
        `${captor.name} beat ${captive.name} after you refused their ransom — they are still holding him.`,
        anchor.pos,
        captive.id,
        undefined,
        anchor.buildingId,
        'kidnap',
      );
    }
    return;
  }

  // `'syndicate'` or `'bootlegger'`:
  // Hold a valuable captive for one discounted follow-up demand, or dump a beaten low-value hood rather than risk murder heat.
  if (isHighValueMember(w, captive) && (captive.captivity.demandCount ?? 1) < 2 && rng) {
    issueAiRansomDemand(w, rng, captor.id, captive.id, 0.82);
    return;
  }
  if (!isHighValueMember(w, captive) && captive.interrogationValue <= 25 && roll(0.55)) {
    captive.hp = Math.max(15, captive.hp - 20);
    freeCaptive(w, captive, `${captor.name} roughed up ${captive.name} and dumped them back onto the street.`);
    if ((captive.status as Person['status']) === 'active') sendHome(w, captive);
  }
}

/**
 * Settle a player or AI response to a pending `ransomDemand` `DiplomacyOffer`.
 */
export function settleRansomDemandOffer(
  w: WorldState,
  responder: Gang,
  offer: DiplomacyOffer,
  accept: boolean,
  rng?: Rng,
): ApiResult {
  const sender = w.gangs[offer.fromGangId];
  const captive = offer.captivePersonId != null ? w.people[offer.captivePersonId] : undefined;
  if (
    !sender ||
    sender.eliminated ||
    !captive ||
    captive.status !== 'kidnapped' ||
    captive.capturedBy !== sender.id ||
    captive.captivity?.stage !== 'held'
  ) {
    offer.status = 'expired';
    return fail('That captive is no longer being held.');
  }

  if (accept) {
    if (responder.cash < offer.cashDemand) {
      return fail(
        `You need $${offer.cashDemand.toLocaleString('en-US')} in cash to pay ${captive.name}'s ransom.`,
      );
    }
    payCash(w, responder, 'purchases', offer.cashDemand);
    receiveCash(w, sender, 'other', offer.cashDemand);
    offer.status = 'accepted';
    recordRansomHonoured(w, sender.id, responder.id);
    freeCaptive(
      w,
      captive,
      `${captive.name} was released unharmed after ${responder.isPlayer ? 'you' : responder.name} paid $${offer.cashDemand.toLocaleString('en-US')} ransom.`,
    );
    if ((captive.status as Person['status']) === 'active') sendHome(w, captive);
    return ok(
      `Paid $${offer.cashDemand.toLocaleString('en-US')} to ${sender.name} — ${captive.name} has been released unharmed.`,
    );
  }

  offer.status = 'refused';
  resolveUnpaidAiRansom(w, rng, sender, responder, captive);
  return ok(`Refused ${sender.name}'s ransom demand for ${captive.name}.`);
}

/**
 * Convenience helper to pay the active ransom demand for `captivePersonId` directly from Prisoners UI.
 */
export function payCaptiveRansomByPerson(
  w: WorldState,
  gangId: ID,
  captivePersonId: ID,
): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang) return fail('No such gang.');
  const now = campaignMinute(w);
  const offer = (w.diplomacyOffers ?? []).find(
    (o) =>
      o.kind === 'ransomDemand' &&
      o.toGangId === gangId &&
      o.captivePersonId === captivePersonId &&
      o.status === 'pending' &&
      now < o.expiresAt,
  );
  if (!offer) return fail('There is no active ransom demand for that person.');
  return settleRansomDemandOffer(w, gang, offer, true);
}

/**
 * Evaluate whether an AI gang (`payer`) accepts an incoming `ransomDemand` `DiplomacyOffer`.
 */
export function evaluateAiIncomingRansomOffer(
  w: WorldState,
  rng: Rng,
  receiver: Gang,
  offer: DiplomacyOffer,
): void {
  const sender = w.gangs[offer.fromGangId];
  const captive = offer.captivePersonId != null ? w.people[offer.captivePersonId] : undefined;
  if (
    !sender ||
    sender.eliminated ||
    !captive ||
    captive.status !== 'kidnapped' ||
    captive.capturedBy !== sender.id ||
    captive.captivity?.stage !== 'held'
  ) {
    offer.status = 'expired';
    return;
  }

  // If the AI already knows which safe house holds its member and has crews, prefer armed rescue over paying!
  const knowsSafeHouse = knownCandidateSafeHouses(w, receiver, captive).length > 0;
  const activeCrews = teamsOf(w, receiver).filter(
    (t) => w.people[t.lieutenantId]?.status === 'active',
  ).length;
  const doctrine = gangDoctrine(w, receiver);
  const highValue = isHighValueMember(w, captive);
  const fin = evaluateGangFinances(w, receiver);
  const reserve = highValue
    ? fin.committedCash + fin.operatingReserve
    : gangOperatingReserve(w, receiver);
  const canAfford = receiver.cash - offer.cashDemand >= reserve;

  if (!canAfford) {
    // Wait until closer to expiry while trying to trace & rescue, rather than instantly refusing at +30m!
    if (campaignMinute(w) < offer.expiresAt - 180) return;
    settleRansomDemandOffer(w, receiver, offer, false, rng);
    return;
  }

  if (knowsSafeHouse && activeCrews >= 1 && (doctrine === 'enforcer' || powerRating(w, receiver) >= powerRating(w, sender) * 0.85)) {
    // Give the rescue raid time to execute before refusing.
    if (campaignMinute(w) < offer.expiresAt - 180) return;
    settleRansomDemandOffer(w, receiver, offer, false, rng);
    return;
  }

  let payChance = highValue ? 0.72 : 0.35;
  if (doctrine === 'syndicate') payChance += 0.2;
  else if (doctrine === 'enforcer') payChance -= 0.25;
  if (knowsSafeHouse && activeCrews >= 1) payChance -= 0.35;

  if (rng.chance(Math.max(0.05, Math.min(0.95, payChance)))) {
    if (highValue) releaseVentureEscrowForEmergency(w, receiver, offer.cashDemand);
    settleRansomDemandOffer(w, receiver, offer, true, rng);
  } else if (campaignMinute(w) >= offer.expiresAt - 180) {
    settleRansomDemandOffer(w, receiver, offer, false, rng);
  }
}

/**
 * Check whether an AI gang is eligible to schedule a new `kidnap` order right now
 * under strict frequency & capacity bounds (5–7 day cooldown, max 2 captives, >= 2 crews).
 */
export function canAiScheduleKidnap(w: WorldState, gang: Gang): boolean {
  if (gang.isPlayer || gang.eliminated) return false;
  const now = campaignMinute(w);
  if (gang.aiNextKidnapAt != null && now < gang.aiNextKidnapAt) return false;

  const office = nearestOffice(w, gang.id, w.blocks[0]?.center ?? { x: 0, y: 0 });
  if (!office || office.state === 'destroyed') return false;

  const activeTeams = teamsOf(w, gang).filter(
    (t) => w.people[t.lieutenantId]?.status === 'active',
  );
  if (activeTeams.length < 2 && gangManpower(w, gang) < 6) return false;

  const openKidnapOrders = Object.values(w.orders).filter(
    (o) =>
      o.gangId === gang.id &&
      !o.isStreetOrder &&
      o.type === 'kidnap' &&
      (o.state === 'queued' || o.state === 'travelling' || o.state === 'waiting' || o.state === 'executing'),
  );
  if (openKidnapOrders.length > 0) return false;

  const heldCount = gang.prisonerIds.filter((id) => w.people[id]?.status === 'kidnapped').length;
  if (heldCount + openKidnapOrders.length >= MAX_AI_CAPTIVES) return false;

  return true;
}

export function stampAiKidnapCooldown(w: WorldState, rng: Rng | undefined, gang: Gang): void {
  const cooldown = rng
    ? rng.int(AI_KIDNAP_COOLDOWN_MIN, AI_KIDNAP_COOLDOWN_MAX)
    : Math.round((AI_KIDNAP_COOLDOWN_MIN + AI_KIDNAP_COOLDOWN_MAX) / 2);
  gang.aiNextKidnapAt = campaignMinute(w) + cooldown;
}

/**
 * Honest paid snitch tracing when an AI gang's member is held at an undiscovered safe house:
 * spends real cash and consumes the gang's weekly snitch cooldown (`snitchUsedWeek = w.week`).
 */
export function maybeTraceCaptiveViaSnitch(w: WorldState, rng: Rng | undefined, gang: Gang): void {
  if (!rng || gang.isPlayer || gang.eliminated) return;
  if (gang.snitchUsedWeek === w.week) return;
  if (gang.cash < 2600) return;

  const heldMembers = peopleList(w).filter(
    (p) =>
      p.gangId === gang.id &&
      p.status === 'kidnapped' &&
      p.captivity?.stage === 'held' &&
      knownCandidateSafeHouses(w, gang, p).length === 0,
  );
  if (!heldMembers.length) return;

  const snitch = w.snitchIds
    .map((id) => w.people[id])
    .find((p): p is Person => !!p && p.status === 'active');
  if (!snitch) return;

  const priorityCaptive = heldMembers.sort(
    (a, b) => Number(isHighValueMember(w, b)) - Number(isHighValueMember(w, a)),
  )[0];
  const highVal = isHighValueMember(w, priorityCaptive);
  const fee = highVal ? 750 : 500;
  const fin = evaluateGangFinances(w, gang);
  if (highVal) {
    if (!releaseVentureEscrowForEmergency(w, gang, fee)) return;
  } else if (fin.discretionaryCash < fee) {
    return;
  }

  payCash(w, gang, 'purchases', fee);
  gang.snitchUsedWeek = w.week;

  const hold = priorityCaptive.captivity!;
  hold.rivalSearchProgress = (hold.rivalSearchProgress ?? 0) + (rng.chance(0.75) ? 100 : 55);
  if (hold.rivalSearchProgress >= 100) {
    hold.rivalDiscovered = true;
    const office = w.buildings[hold.officeId];
    if (office) {
      office.knowledge[gang.id] = Math.max(office.knowledge[gang.id] ?? 0, 3);
      hold.knownCaptorGangId = office.ownerGangId ?? hold.knownCaptorGangId;
    }
  }
}

/**
 * Build AI crew jobs for:
 * 1. Armed Rescue `raid`s on genuinely known safe houses holding `gang`'s members.
 * 2. Honest `explore` search sweeps on suspected rival blocks when a captive's safe house is still unknown.
 * 3. Temporary `guardBusiness` duty on `gang`'s own safe house when holding valuable captives.
 * 4. Bounded, doctrine-driven `kidnap` operations (rival Lieutenants/Specialists/Managers & civilian leverage).
 */
export function buildHostageAndKidnapCrewJobs(
  w: WorldState,
  gang: Gang,
  maxCrewSize: number,
  timePhase: AiTimePhase,
  nightStrikeReady: boolean,
  hostileRivals: ReadonlySet<ID>,
  ordered: Map<string, Set<ID>>,
  explored: ReadonlySet<ID>,
): LiveJob[] {
  const jobs: LiveJob[] = [];
  const doctrine = gangDoctrine(w, gang);
  const hour = hourOfDay(w.minute);
  const duskOrNight = hour >= 19 || hour < 5;
  const activeCrews = teamsOf(w, gang).filter(
    (t) => w.people[t.lieutenantId]?.status === 'active',
  ).length;
  const ownWatchers = gangMembers(w, gang).filter(
    (m) => m.status === 'active' && m.buildingId == null,
  );

  // 1 & 2: Rescue held gang members (ONLY raiding genuinely known safe houses; scouting suspected blocks otherwise!)
  const heldOwnMembers = peopleList(w).filter(
    (p) => p.gangId === gang.id && p.status === 'kidnapped' && p.captivity?.stage === 'held',
  );
  for (const captive of heldOwnMembers) {
    const knownOffices = knownCandidateSafeHouses(w, gang, captive);
    if (knownOffices.length > 0) {
      for (const office of knownOffices) {
        if (ordered.get('raid')?.has(office.id)) continue;
        jobs.push({
          input: {
            teamId: -1,
            type: 'raid',
            buildingIds: [office.id],
            opts: { manpower: Math.min(4, Math.max(2, maxCrewSize)), priority: true },
          },
          siteId: office.id,
          blockId: office.blockId,
          base: isHighValueMember(w, captive) ? 265 : 242,
        });
      }
      continue;
    }

    // Safe house is UNKNOWN -> scout suspected rival blocks honestly without reading `captive.captivity.officeId`!
    const suspects = suspectedCaptorGangIds(w, gang, captive);
    const homeOffice = nearestOffice(w, gang.id, w.blocks[0]?.center ?? { x: 0, y: 0 });
    const anchor = homeOffice
      ? w.lots[homeOffice.lotId].center
      : w.blocks[0]?.center ?? { x: 0, y: 0 };

    const candidateBlocks = w.blocks
      .filter((blk) => !explored.has(blk.id))
      .map((blk) => {
        const blockSites = buildingsOfBlock(w, blk).filter((b) => b.state !== 'destroyed');
        let suspectPresence = 0;
        let unexploredFronts = 0;
        for (const b of blockSites) {
          const intel = buildingMapIntel(b, gang.id);
          if (intel.ownerGangId != null && suspects.has(intel.ownerGangId)) suspectPresence += 2;
          else if (intel.protectionGangId != null && suspects.has(intel.protectionGangId)) suspectPresence += 1;
          if (b.cls !== 'empty' && b.cls !== 'illegal' && (b.knowledge[gang.id] ?? 0) < 3) {
            unexploredFronts++;
          }
        }
        // Check whether the block's centre lot (`index === 4`) has not yet been uncovered (`knowledge < 3`)
        // WITHOUT peeking at private `b.hidesId`!
        const centreLotId = blk.lotIds.find((lid) => w.lots[lid]?.index === 4);
        const centreBuilding =
          centreLotId != null ? w.buildings[w.lots[centreLotId].buildingId] : undefined;
        if (
          suspectPresence > 0 &&
          centreBuilding &&
          (centreBuilding.knowledge[gang.id] ?? 0) < 3
        ) {
          unexploredFronts += 2;
        }
        return {
          blk,
          suspectPresence,
          unexploredFronts,
          d: dist(anchor, blk.center),
        };
      })
      .filter((entry) => entry.unexploredFronts > 0)
      .sort(
        (a, b) =>
          b.suspectPresence - a.suspectPresence ||
          a.d - b.d ||
          a.blk.id - b.blk.id,
      )
      .slice(0, 3);

    for (const entry of candidateBlocks) {
      jobs.push({
        input: {
          teamId: -1,
          type: 'explore',
          blockIds: [entry.blk.id],
          opts: { manpower: 1, priority: isHighValueMember(w, captive) },
        },
        blockId: entry.blk.id,
        base: (isHighValueMember(w, captive) ? 196 : 168) + Math.min(20, entry.suspectPresence * 6),
      });
    }
  }

  // 3: Guard owned safe house while holding captives (only when >= 2 active crews so gang isn't paralyzed).
  if (activeCrews >= 2 && gang.prisonerIds.length > 0) {
    const officesWithCaptives = new Map<ID, boolean>();
    for (const pid of gang.prisonerIds) {
      const captive = w.people[pid];
      if (captive?.status !== 'kidnapped' || captive.captivity?.stage !== 'held') continue;
      const oid = captive.captivity.officeId;
      const highVal = isHighValueMember(w, captive) || captive.familyOfId != null;
      officesWithCaptives.set(oid, (officesWithCaptives.get(oid) ?? false) || highVal);
    }
    for (const [oid, highVal] of officesWithCaptives) {
      const office = w.buildings[oid];
      if (!office || office.ownerGangId !== gang.id || office.state === 'destroyed') continue;
      if (ordered.get('guardBusiness')?.has(office.id)) continue;
      const activeGuards = office.guardIds.filter(
        (id) => id >= 0 && w.people[id]?.status === 'active',
      ).length;
      if (activeGuards > 0) continue;
      jobs.push({
        input: {
          teamId: -1,
          type: 'guardBusiness',
          buildingIds: [office.id],
          opts: { manpower: 1 },
        },
        siteId: office.id,
        blockId: office.blockId,
        base: highVal ? 162 : 126,
      });
    }
  }

  // 4: Bounded Kidnapping (strictly gated by 5-7 day cooldown, >= 2 crews, max 2 captives).
  if (maxCrewSize >= 2 && canAiScheduleKidnap(w, gang) && (duskOrNight || (nightStrikeReady && timePhase !== 'day'))) {
    // 4a. Hostile rival Lieutenants, Specialists, Managers, or veteran hoods at honestly known locations.
    if (hostileRivals.size > 0) {
      const rivalCandidates = gang.knownPeople
        .map((id) => w.people[id])
        .filter((p): p is Person => {
          if (!p || p.gangId == null || !hostileRivals.has(p.gangId)) return false;
          if (p.status !== 'active' || p.role === 'boss' || p.buildingId != null) return false;
          const mapPos = personMapPosition(w, gang.id, p);
          const spotted = ownWatchers.some((m) => dist(m.pos, p.pos) <= CELL * 1.5);
          return mapPos != null || spotted;
        });

      let bestRival: { person: Person; pos: Vec2; score: number } | null = null;
      for (const p of rivalCandidates) {
        const pos = personMapPosition(w, gang.id, p) ?? p.pos;
        const roleScore =
          p.role === 'lieutenant'
            ? 48
            : p.role === 'lawyer' || p.role === 'accountant'
              ? 44
              : ownedBuildings(w, p.gangId!).some((b) => b.managerId === p.id)
                ? 28
                : p.skills.firearms + p.skills.intimidation >= 6
                  ? 22
                  : 10;
        const docBonus = doctrine === 'enforcer' ? 14 : doctrine === 'syndicate' ? 10 : 4;
        const total = 104 + roleScore + docBonus + (duskOrNight ? 12 : 0);
        if (!bestRival || total > bestRival.score) {
          bestRival = { person: p, pos, score: total };
        }
      }
      if (bestRival) {
        const blkId = blockAtPos(w, bestRival.pos) ?? 0;
        jobs.push({
          input: {
            teamId: -1,
            type: 'kidnap',
            personId: bestRival.person.id,
            opts: { manpower: Math.min(3, maxCrewSize) },
          },
          blockId: blkId,
          base: bestRival.score,
        });
      }
    }

    // 4b. Leverage Targets ('syndicate' or 'enforcer' only): refusing shop owner's relative or non-FBI official's relative.
    if (doctrine === 'syndicate' || doctrine === 'enforcer') {
      const underCourtOrPoliceHeat =
        gang.evidence >= 35 ||
        Object.values(w.cases).some(
          (c) => c.gangId === gang.id && (c.status === 'awaiting' || c.status === 'onTrial'),
        );
      const desperateForFbiLeverage =
        doctrine === 'enforcer' && gang.personality === 'aggressive' && gang.suspicion >= 82;

      for (const p of peopleList(w)) {
        if (p.status !== 'active' || p.gangId != null || p.familyOfId == null || p.buildingId != null) continue;
        const principal = w.people[p.familyOfId];
        if (!principal || principal.status !== 'active') continue;

        // Honest visibility: relative must either be in `gang.knownPeople` or spotted on the street near a gang watcher / known shop!
        const knownOrSpotted =
          gang.knownPeople.includes(p.id) ||
          ownWatchers.some((m) => dist(m.pos, p.pos) <= CELL * 1.5);
        if (!knownOrSpotted) continue;

        if (principal.role === 'owner') {
          const refusedSites = refusedOwnerSites(w, principal.id, gang.id);
          if (!refusedSites.length) continue;
          const blkId = blockAtPos(w, p.pos) ?? refusedSites[0].blockId;
          jobs.push({
            input: {
              teamId: -1,
              type: 'kidnap',
              personId: p.id,
              opts: { manpower: Math.min(2, maxCrewSize) },
            },
            blockId: blkId,
            base: 126 + (doctrine === 'enforcer' ? 10 : 6),
          });
          break;
        }

        if (underCourtOrPoliceHeat) {
          // Strictly avoid kidnapping the FBI Chief's relative unless desperate high-aggression 'enforcer'!
          if (principal.id === w.fbiHeadId || principal.role === 'fbiHead') {
            if (!desperateForFbiLeverage) continue;
          }
          if (['judge', 'da', 'mayor', 'policeChief', 'fbiHead'].includes(principal.role)) {
            const existingPressure = principal.familyPressure?.[gang.id];
            if (existingPressure && existingPressure.untilMinute > campaignMinute(w)) continue;
            const blkId = blockAtPos(w, p.pos) ?? 0;
            jobs.push({
              input: {
                teamId: -1,
                type: 'kidnap',
                personId: p.id,
                opts: { manpower: Math.min(3, maxCrewSize) },
              },
              blockId: blkId,
              base: principal.role === 'fbiHead' ? 114 : 132,
            });
            break;
          }
        }
      }
    }
  }

  return jobs;
}

/**
 * Daily/periodic captive management for an AI gang (`managePrisoners` in `ai.ts`):
 * - Issues formal ransom demands for held rival gang members.
 * - Uses `pressureOwner` / `pressureOfficial` on held relatives of refusing owners / officials.
 * - Interrogates rival captives without executing hostages who have an active pending ransom demand.
 */
export function manageAiCaptives(w: WorldState, rng: Rng, gang: Gang, aggressionScore: number): void {
  const now = campaignMinute(w);
  for (const id of [...gang.prisonerIds]) {
    const p = w.people[id];
    if (!p || p.status !== 'kidnapped' || p.capturedBy !== gang.id) {
      gang.prisonerIds = gang.prisonerIds.filter((x) => x !== id);
      continue;
    }
    if (p.captivity?.stage !== 'held') continue;

    // 1. Civilian relative leverage / ransom:
    if (p.gangId == null && p.familyOfId != null) {
      const principal = w.people[p.familyOfId];
      if (principal?.role === 'owner' && !p.captivity.pressured && refusedOwnerSites(w, principal.id, gang.id).length > 0) {
        pressureOwner(w, rng, gang.id, p.id);
        if (refusedOwnerSites(w, principal.id, gang.id).length === 0) {
          freeCaptive(w, p, `${p.name} was released after the shopkeeper signed a protection deal.`);
          if ((p.status as Person['status']) === 'active') sendHome(w, p);
          continue;
        }
      } else if (principal && principal.role !== 'owner' && !p.captivity.pressured) {
        pressureOfficial(w, rng, gang.id, p.id);
      } else {
        const quote = ransomQuote(w, p);
        demandRansom(w, rng, gang.id, p.id, quote);
        if ((p.status as string) !== 'kidnapped') continue;
      }
      continue;
    }

    // 2. Rival/player gang member captive:
    if (p.gangId != null) {
      if ((p.captivity.demandCount ?? 0) === 0) {
        issueAiRansomDemand(w, rng, gang.id, p.id);
      }
      const hasPendingRansom = (w.diplomacyOffers ?? []).some(
        (o) => o.kind === 'ransomDemand' && o.captivePersonId === p.id && o.status === 'pending' && now < o.expiresAt,
      );
      if (p.interrogationValue > 0 && rng.chance(0.5)) {
        interrogatePrisoner(w, rng, gang.id, id);
      }
      // Never execute a captive while a ransom demand is still awaiting payment!
      if (!hasPendingRansom && p.interrogationValue <= 0 && gangDoctrine(w, gang) === 'enforcer' && rng.chance(aggressionScore * 0.25)) {
        captiveExecuteFallback(w, gang, p);
      }
    }
  }
}

function captiveExecuteFallback(w: WorldState, gang: Gang, p: Person): void {
  gang.evidence = Math.min(100, gang.evidence + (p.familyOfId != null ? 30 : 12));
  killPerson(w, p, `killed in custody by ${gang.name}`, gang.id, gang.bossId);
  gang.prisonerIds = gang.prisonerIds.filter((id) => id !== p.id);
}
