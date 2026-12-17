import { describe, expect, it } from 'vitest';
import { liveSpatialAlerts, useGame } from '../src/app/store';
import { defaultGameOptions } from '../src/app/newGame';
import { planGang, planIdleCrews } from '../src/sim/ai';
import {
  activeVendettas,
  hasActiveTruce,
  LT_VENDETTA_MINUTES,
  PAID_TRUCE_MINUTES,
  tickDiplomacyOffers,
  truceRemainingMinutes,
  ULTIMATUM_DURATION_MINUTES,
  ULTIMATUM_TRUCE_MINUTES,
} from '../src/sim/ai/diplomacyWarfare';
import {
  cancelOrder,
  issueOrder,
  issueTurfUltimatum,
  proposePaidTruce,
  quoteTruceTerms,
  respondDiplomacyOffer,
  setDiplomacy,
} from '../src/sim/api';
import { campaignMinute, FULL_WEEK_MINUTES } from '../src/sim/calendar';
import { killPerson, releaseGangHoldings } from '../src/sim/execution';
import { Rng } from '../src/sim/rng';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { allBuildings, buildingsOfBlock } from '../src/sim/world';

function createTestSim(seed = 4242): Sim {
  const sim = new Sim({
    ...defaultGameOptions(),
    seed,
    citySize: 8,
    continuousTime: true,
  });
  sim.launchWeek();
  return sim;
}

describe('AI Upgrade #3: Living Diplomacy — Ultimatums, Vendettas, and Paid Truces', () => {
  it('issues a 24h turf ultimatum on stronghold encroachment, opens Diplomacy on alert click, and handles accept vs expiry', () => {
    const sim = createTestSim(5101);
    const w = sim.world;
    const player = sim.playerGang;
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer && !g.eliminated)!;
    rival.personality = 'aggressive';
    rival.doctrine = 'enforcer';
    rival.offered[player.id] = 'peace';
    rival.known[player.id] = 'peace';
    player.offered[rival.id] = 'peace';
    player.known[rival.id] = 'peace';

    // Pick a block with at least 3 standing commercial buildings so rival holds 2 and player encroaches on 1.
    const contestedBlock = w.blocks.find(
      (blk) => buildingsOfBlock(w, blk).filter((b) => b.state === 'trading' && !b.isHQ).length >= 3,
    )!;
    const blockSites = buildingsOfBlock(w, contestedBlock).filter((b) => b.state === 'trading' && !b.isHQ);
    blockSites[0].ownerGangId = rival.id;
    blockSites[0].knowledge[rival.id] = 4;
    blockSites[1].ownerGangId = null;
    blockSites[1].protection = { gangId: rival.id, weekly: 180, base: 180, refusing: false, grievance: 0 };
    blockSites[1].knowledge[rival.id] = 3;

    // Player extorts a third shop on the rival's stronghold block, and rival scouts know it.
    const playerProtectedSite = blockSites[2];
    playerProtectedSite.ownerGangId = null;
    playerProtectedSite.protection = {
      gangId: player.id,
      weekly: 160,
      base: 160,
      refusing: false,
      grievance: 0,
    };
    playerProtectedSite.knowledge[rival.id] = 3;

    // Also give player an owned premise on that block to ensure accepting only relinquishes protection, not ownership!
    const extraOwned = blockSites[3];
    if (extraOwned) {
      extraOwned.ownerGangId = player.id;
      extraOwned.knowledge[rival.id] = 3;
    }

    planGang(w, new Rng(99), rival);

    // Rival issued a 24h ultimatum rather than silently flipping straight to war.
    expect(rival.offered[player.id]).toBe('peace');
    const pending = (w.diplomacyOffers ?? []).filter(
      (o) => o.fromGangId === rival.id && o.toGangId === player.id && o.status === 'pending',
    );
    expect(pending.length).toBe(1);
    const offer = pending[0];
    expect(offer.kind).toBe('ultimatum');
    expect(offer.cashDemand).toBeGreaterThanOrEqual(1000);
    expect(offer.cashDemand).toBeLessThanOrEqual(2500);
    expect(offer.contestedBlockId).toBe(contestedBlock.id);
    expect(offer.expiresAt - offer.createdAt).toBe(ULTIMATUM_DURATION_MINUTES);

    // Player received a high-priority `'diplomacy'` Live Alert whose focusAlert opens Organizer -> Diplomacy.
    const alerts = liveSpatialAlerts(w);
    const dipAlert = alerts.find((m) => m.alertKind === 'diplomacy');
    expect(dipAlert).toBeDefined();

    useGame.setState({ sim, organizerOpen: false, organizerTab: 'lieutenants' });
    expect(useGame.getState().focusAlert(dipAlert!.id)).toBe(true);
    expect(useGame.getState().organizerOpen).toBe(true);
    expect(useGame.getState().organizerTab).toBe('diplomacy');

    // Accepting pays cashDemand, relinquishes protection on contestedBlockId (keeping owned premises), and sets 4-day truce.
    player.cash = 10_000;
    const rivalCashBefore = rival.cash;
    const res = respondDiplomacyOffer(w, player.id, offer.id, true);
    expect(res.ok).toBe(true);
    expect(player.cash).toBe(10_000 - offer.cashDemand);
    expect(rival.cash).toBe(rivalCashBefore + offer.cashDemand);
    expect(playerProtectedSite.protection).toBeNull();
    if (extraOwned) {
      expect(extraOwned.ownerGangId).toBe(player.id);
    }
    expect(hasActiveTruce(w, player.id, rival.id)).toBe(true);
    expect(truceRemainingMinutes(w, player.id, rival.id)).toBe(ULTIMATUM_TRUCE_MINUTES);
    expect(() => validateSaveWorld(w)).not.toThrow();

    // Verify expiry path on a second rival's ultimatum: after 24h (1,440 min) unanswered, both gangs flip to war.
    const rival2 = Object.values(w.gangs).find((g) => !g.isPlayer && !g.eliminated && g.id !== rival.id)!;
    rival2.offered[player.id] = 'peace';
    player.offered[rival2.id] = 'peace';
    const issued2 = issueTurfUltimatum(w, rival2.id, player.id, contestedBlock.id);
    expect(issued2.ok).toBe(true);
    const offer2 = w.diplomacyOffers!.find((o) => o.fromGangId === rival2.id && o.status === 'pending')!;
    w.minute += ULTIMATUM_DURATION_MINUTES;
    tickDiplomacyOffers(w, new Rng(101));
    expect(offer2.status).toBe('expired');
    expect(rival2.offered[player.id]).toBe('war');
    expect(player.offered[rival2.id]).toBe('war');
    expect(() => validateSaveWorld(w)).not.toThrow();
  });

  it('negotiates 7-day paid truces, cancels in-flight hostile orders, survives Sunday week rollover, and punishes truce betrayal', () => {
    const sim = createTestSim(5202);
    const w = sim.world;
    const player = sim.playerGang;
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer && !g.eliminated)!;
    rival.doctrine = 'syndicate';

    // Put player & rival at war late on Sunday evening (minute 9,900 of 10,080) to test rollover!
    w.week = 1;
    w.minute = 9900;
    player.offered[rival.id] = 'war';
    player.known[rival.id] = 'war';
    rival.offered[player.id] = 'war';
    rival.known[player.id] = 'war';

    // Give rival an active hostile raid order targeting a player premise to verify stand-down on truce.
    const playerHq = allBuildings(w).find((b) => b.ownerGangId === player.id)!;
    playerHq.knowledge[rival.id] = 3;
    const rivalTeamId = rival.teamIds[0];
    const nonHqSite = allBuildings(w).find((b) => b.state === 'trading' && !b.isHQ && b.ownerGangId == null)!;
    nonHqSite.ownerGangId = player.id;
    nonHqSite.knowledge[rival.id] = 3;
    const raidIssued = issueOrder(w, rival.id, {
      teamId: rivalTeamId,
      type: 'smashUp',
      buildingIds: [nonHqSite.id],
      opts: { manpower: 1 },
    });
    expect(raidIssued.ok).toBe(true);

    const quote = quoteTruceTerms(w, player.id, rival.id);
    expect(quote.accepted).toBe(true);
    expect(quote.cost).toBeGreaterThanOrEqual(800);

    player.cash = quote.cost + 5000;
    const rivalCashBefore = rival.cash;
    const bought = proposePaidTruce(w, player.id, rival.id);
    expect(bought.ok).toBe(true);
    expect(player.cash).toBe(5000);
    expect(rival.cash).toBe(rivalCashBefore + quote.cost);
    expect(hasActiveTruce(w, player.id, rival.id)).toBe(true);
    expect(truceRemainingMinutes(w, player.id, rival.id)).toBe(PAID_TRUCE_MINUTES);

    // Rival's in-flight hostile order against player's site was cancelled on truce signing.
    const openHostile = Object.values(w.orders).filter(
      (o) =>
        o.gangId === rival.id &&
        o.type === 'smashUp' &&
        o.targetBuildingIds.includes(nonHqSite.id) &&
        o.state !== 'cancelled',
    );
    expect(openHostile.length).toBe(0);

    // Advance across Sunday midnight rollover into Week 2!
    sim.finishWeek();
    expect(w.week).toBe(2);
    expect(hasActiveTruce(w, player.id, rival.id)).toBe(true);
    const remainingAfterRollover = truceRemainingMinutes(w, player.id, rival.id);
    expect(remainingAfterRollover).toBeGreaterThan(FULL_WEEK_MINUTES - 500);
    expect(remainingAfterRollover).toBeLessThanOrEqual(PAID_TRUCE_MINUTES);
    expect(() => validateSaveWorld(w)).not.toThrow();

    // During active truce at night, rival AI never dispatches hostile attacks against the player.
    w.minute = 22 * 60; // 22:00 night
    planIdleCrews(w, rival, false, new Rng(77));
    const truceViolations = Object.values(w.orders).filter(
      (o) =>
        o.gangId === rival.id &&
        o.state !== 'cancelled' &&
        ['smashUp', 'torch', 'bomb', 'raid', 'kill', 'kidnap'].includes(o.type) &&
        o.targetBuildingIds.some((bid) => w.buildings[bid]?.ownerGangId === player.id),
    );
    expect(truceViolations.length).toBe(0);

    // Betraying the truce clears truceUntil, flips to war, and records a `'brokenTruce'` vendetta that blocks re-buying a truce.
    setDiplomacy(w, player.id, rival.id, 'war');
    expect(hasActiveTruce(w, player.id, rival.id)).toBe(false);
    const grudges = activeVendettas(w, rival, player.id);
    expect(grudges.some((v) => v.reason === 'brokenTruce')).toBe(true);
    const blockedQuote = quoteTruceTerms(w, player.id, rival.id);
    expect(blockedQuote.accepted).toBe(false);
    expect(() => validateSaveWorld(w)).not.toThrow();
  });

  it('records vendettas ONLY on honestly witnessed/attributed killings, weights AI retaliation, and cleans up on death & gang elimination', () => {
    const sim = createTestSim(5303);
    const w = sim.world;
    w.minute = 23 * 60; // 23:00 night
    const player = sim.playerGang;
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer && !g.eliminated)!;
    rival.doctrine = 'bootlegger';
    player.offered[rival.id] = 'war';
    rival.offered[player.id] = 'war';

    const playerLt = w.people[w.teams[player.teamIds[0]].lieutenantId];
    const rivalTeam = w.teams[rival.teamIds[0]];
    const loneHood = w.people[rivalTeam.memberIds[0]];

    // 1. Move `loneHood` to an isolated corner far from any rival member or rival premise -> UNWITNESSED kill!
    const isolatedPos = { x: -9999, y: -9999 };
    loneHood.buildingId = null;
    loneHood.pos = { ...isolatedPos };
    killPerson(w, loneHood, 'ambushed in dark alley', player.id, playerLt.id);

    // Zero AI cheating: unwitnessed lone killing must NOT create a vendetta or magically reveal `playerLt`!
    expect(activeVendettas(w, rival, player.id).length).toBe(0);
    expect(rival.knownPeople.includes(playerLt.id)).toBe(false);

    // 2. Now kill rival's Lieutenant right outside rival's HQ in broad daylight -> ATTRIBUTED `'killedLieutenant'` vendetta!
    w.minute = 12 * 60; // 12:00 noon
    const rivalHq = allBuildings(w).find((b) => b.ownerGangId === rival.id && b.isHQ)!;
    const rivalLt = w.people[rivalTeam.lieutenantId];
    rivalLt.buildingId = null;
    rivalLt.pos = { ...w.lots[rivalHq.lotId].center };

    const baseTruceQuote = quoteTruceTerms(w, player.id, rival.id);
    expect(baseTruceQuote.accepted).toBe(true);

    killPerson(w, rivalLt, 'gunned down on headquarters steps', player.id, playerLt.id);

    const vendettas = activeVendettas(w, rival, player.id);
    expect(vendettas.length).toBe(1);
    expect(vendettas[0].reason).toBe('killedLieutenant');
    expect(vendettas[0].targetPersonId).toBe(playerLt.id);
    expect(vendettas[0].expiresAt - campaignMinute(w)).toBe(LT_VENDETTA_MINUTES);
    expect(rival.knownPeople.includes(playerLt.id)).toBe(true);

    // Blood-money truce quote increases sharply due to active `'killedLieutenant'` vendetta.
    const bloodQuote = quoteTruceTerms(w, player.id, rival.id);
    expect(bloodQuote.accepted).toBe(true);
    expect(bloodQuote.cost).toBeGreaterThanOrEqual(baseTruceQuote.cost + 2000);

    // Make `playerLt` honestly locatable at player's mapped office and verify AI prioritizes a `kill` hit on `playerLt`!
    const playerHq = allBuildings(w).find((b) => b.ownerGangId === player.id && b.isHQ)!;
    playerHq.knowledge[rival.id] = 3;
    playerLt.buildingId = null;
    playerLt.pos = { ...w.lots[playerHq.lotId].center };
    rival.weapons.pistol = (rival.weapons.pistol ?? 0) + 3;
    planGang(w, new Rng(123), rival);
    for (const tid of rival.teamIds) {
      const t = w.teams[tid];
      if (!t) continue;
      for (const oid of [...t.orderIds]) cancelOrder(w, oid);
      t.orderIds = [];
      t.timeUsed = 0;
    }
    w.minute = 22 * 60; // night strike window
    delete rival.aiLastNightAttackAt;
    planIdleCrews(w, rival, false, new Rng(124));

    const hitOnKiller = Object.values(w.orders).find(
      (o) => o.gangId === rival.id && (o.type === 'kill' || o.type === 'driveBy') && o.targetPersonId === playerLt.id,
    );
    expect(hitOnKiller).toBeDefined();
    expect(() => validateSaveWorld(w)).not.toThrow();

    // 3. Once `playerLt` dies, the personal blood grudge targeting `playerLt.id` is settled and removed!
    killPerson(w, playerLt, 'killed in reprisal', rival.id);
    expect(activeVendettas(w, rival, player.id).length).toBe(0);
    expect(() => validateSaveWorld(w)).not.toThrow();

    // 4. Eliminating a gang cleans up all diplomatic offers, truces, cooldowns, and vendettas referencing it.
    rival.eliminated = true;
    releaseGangHoldings(w, rival.id);
    expect(() => validateSaveWorld(w)).not.toThrow();
  });
});
