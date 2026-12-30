import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { liveSpatialAlerts, useGame } from '../src/app/store';
import { planIdleCrews } from '../src/sim/ai';
import {
  AI_KIDNAP_COOLDOWN_MAX,
  AI_KIDNAP_COOLDOWN_MIN,
  issueAiRansomDemand,
  RANSOM_DEADLINE_MAX,
  RANSOM_DEADLINE_MIN,
  safeHouseKnownToGang,
} from '../src/sim/ai/hostageWarfare';
import { cancelOrder, issueOrder, payCaptiveRansom, promote } from '../src/sim/api';
import { campaignMinute } from '../src/sim/calendar';
import { freeCaptive, tickCaptivity } from '../src/sim/captivity';
import { destroyBuilding, killPerson } from '../src/sim/execution';
import { Rng } from '../src/sim/rng';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { dismount } from '../src/sim/transport';
import { allBuildings, buildingDoor } from '../src/sim/world';

function makeLiveSim(seed = 6101): Sim {
  const sim = new Sim({
    ...defaultGameOptions(),
    seed,
    citySize: 8,
    startHoods: 6,
    continuousTime: true,
  });
  sim.launchWeek();
  return sim;
}

function clearGangOrders(sim: Sim, gangId: number): void {
  const w = sim.world;
  const gang = w.gangs[gangId];
  for (const tid of gang.teamIds) {
    const t = w.teams[tid];
    if (!t) continue;
    for (const oid of [...t.orderIds]) cancelOrder(w, oid);
    t.orderIds = [];
    t.timeUsed = 0;
  }
}

describe('AI Upgrade #4: Bounded Kidnapping, Ransom Demands, Safe-House Fog-of-War & Rescue Raids', () => {
  it('enforces strict anti-cheat safe-house fog-of-war when undiscovered, then dispatches an armed rescue raid once revealed', () => {
    const sim = makeLiveSim(6201);
    const w = sim.world;
    const player = sim.playerGang;
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer && !g.eliminated)!;
    rival.doctrine = 'enforcer';
    rival.offered[player.id] = 'war';
    player.offered[rival.id] = 'war';

    // Ensure rival has a second lieutenant so capturing one still leaves an active crew to scout/rescue!
    const rivalTeam0 = w.teams[rival.teamIds[0]];
    if (rival.teamIds.length < 2 && rivalTeam0.memberIds.length >= 2) {
      promote(w, rival.id, rivalTeam0.memberIds[0]);
    }
    clearGangOrders(sim, rival.id);

    const playerOffice = allBuildings(w).find((b) => b.ownerGangId === player.id && (b.isHQ || b.typeId === 'office'))!;
    // Hide the player's safe house completely from `rival`.
    playerOffice.knowledge[rival.id] = 0;

    // Hold one of rival's Lieutenants captive inside the undiscovered player office.
    const capturedLt = w.people[w.teams[rival.teamIds[0]].lieutenantId];
    capturedLt.status = 'kidnapped';
    capturedLt.capturedBy = player.id;
    capturedLt.buildingId = playerOffice.id;
    capturedLt.pos = { ...w.lots[playerOffice.lotId].center };
    capturedLt.captivity = {
      stage: 'held',
      officeId: playerOffice.id,
      startedAt: campaignMinute(w),
      reported: true,
      discovered: false,
      searchProgress: 0,
      rivalSearchProgress: 0,
      nextEscapeAt: campaignMinute(w) + 5000,
      knownCaptorGangId: player.id,
    };
    player.prisonerIds.push(capturedLt.id);

    // Disable snitch purchase for this phase to verify pure crew fog-of-war & passive tickCaptivity discipline.
    rival.snitchUsedWeek = w.week;

    // Tick several hours of `tickCaptivity` + `planIdleCrews`: passive sitting MUST NOT magically reveal `playerOffice`!
    for (let h = 1; h <= 4; h++) {
      w.minute = 600 + h * 60;
      tickCaptivity(w, new Rng(300 + h));
    }
    expect(capturedLt.captivity.rivalDiscovered).toBeUndefined();
    expect(playerOffice.knowledge[rival.id] ?? 0).toBe(0);

    planIdleCrews(w, rival, false, new Rng(401));

    const prematureRaids = Object.values(w.orders).filter(
      (o) =>
        o.gangId === rival.id &&
        o.state !== 'cancelled' &&
        o.type === 'raid' &&
        o.targetBuildingIds.includes(playerOffice.id),
    );
    expect(prematureRaids.length).toBe(0);

    // Instead, rival dispatches honest `explore` scouting sweeps to find the safe house!
    const scoutJobs = Object.values(w.orders).filter(
      (o) => o.gangId === rival.id && o.state !== 'cancelled' && o.type === 'explore',
    );
    expect(scoutJobs.length).toBeGreaterThan(0);

    // Now reveal `playerOffice` honestly to `rival` (as scouting or a paid snitch trace does) and re-plan!
    clearGangOrders(sim, rival.id);
    playerOffice.knowledge[rival.id] = 3;
    capturedLt.captivity.rivalDiscovered = true;
    rival.weapons.shotgun = 2;
    rival.vehicles.speedster = 1;

    planIdleCrews(w, rival, false, new Rng(402));

    const rescueRaid = Object.values(w.orders).find(
      (o) =>
        o.gangId === rival.id &&
        o.state !== 'cancelled' &&
        o.type === 'raid' &&
        o.targetBuildingIds.includes(playerOffice.id),
    );
    expect(rescueRaid).toBeDefined();

    // Advance 1 tick so `assignOrder` assigns the crew and starts `'travelling'`, then move them to `playerOffice`'s door!
    sim.advance(1, 1);
    expect(rescueRaid!.assignedIds.length).toBeGreaterThan(0);
    for (const aid of rescueRaid!.assignedIds) {
      const actor = w.people[aid];
      dismount(w, actor);
      actor.pos = buildingDoor(w, playerOffice);
      actor.dest = null;
      actor.path = [];
    }
    sim.advance(1, 1);

    const raidAlert = liveSpatialAlerts(w).find(
      (m) => m.alertKind === 'buildingAttack' && m.buildingId === playerOffice.id && m.text.includes('rescue'),
    );
    expect(raidAlert).toBeDefined();
    expect(() => validateSaveWorld(w)).not.toThrow();
  });

  it('issues 36–48h ransom demands without leaking undiscovered safe houses, survives week rollover, pays cleanly, and invalidates on rescue/death/office loss', () => {
    const sim = makeLiveSim(6302);
    const w = sim.world;
    w.week = 1;
    w.minute = 9920; // Late Sunday night to test rollover safety!
    const player = sim.playerGang;
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer && !g.eliminated)!;
    rival.doctrine = 'syndicate';

    const aiOffice = allBuildings(w).find((b) => b.ownerGangId === rival.id && (b.isHQ || b.typeId === 'office'))!;
    aiOffice.knowledge[player.id] = 0; // Player has NOT discovered the AI's safe house!

    // Run a real AI `kidnap` + `kidnapDelivery` of `playerLt` right outside `aiOffice` (with maxed crew skills so snatch succeeds).
    const playerLt = w.people[w.teams[player.teamIds[0]].lieutenantId];
    const aiTeam = w.teams[rival.teamIds[0]];
    clearGangOrders(sim, rival.id);
    for (const id of [aiTeam.lieutenantId, ...aiTeam.memberIds]) {
      const m = w.people[id];
      dismount(w, m);
      m.buildingId = null;
      m.pos = buildingDoor(w, aiOffice);
      m.dest = null;
      m.path = [];
      for (const k of Object.keys(m.skills) as (keyof typeof m.skills)[]) m.skills[k] = 5;
    }
    dismount(w, playerLt);
    playerLt.buildingId = null;
    playerLt.pos = buildingDoor(w, aiOffice);
    playerLt.dest = null;
    playerLt.path = [];
    if (!rival.knownPeople.includes(playerLt.id)) rival.knownPeople.push(playerLt.id);

    const isHeld = () => playerLt.captivity?.stage === 'held';
    for (let attempt = 0; attempt < 6 && !isHeld(); attempt++) {
      playerLt.buildingId = null;
      playerLt.pos = buildingDoor(w, aiOffice);
      const kidnapRes = issueOrder(w, rival.id, {
        teamId: aiTeam.id,
        type: 'kidnap',
        personId: playerLt.id,
        opts: { manpower: 2, priority: true },
      });
      expect(kidnapRes.ok).toBe(true);
      const order = w.orders[aiTeam.orderIds.at(-1)!];
      for (let i = 0; i < 60 && !isHeld() && order.state !== 'failed'; i++) {
        if (order.state === 'executing') order.workLeft = 1;
        sim.advance(1, 1);
      }
    }

    expect(playerLt.captivity?.stage).toBe('held');
    expect(rival.prisonerIds).toContain(playerLt.id);

    const offer = (w.diplomacyOffers ?? []).find(
      (o) => o.kind === 'ransomDemand' && o.captivePersonId === playerLt.id && o.status === 'pending',
    )!;
    expect(offer).toBeDefined();
    expect(offer.cashDemand).toBeGreaterThanOrEqual(2500);
    expect(offer.cashDemand).toBeLessThanOrEqual(4500);
    expect(offer.expiresAt - offer.createdAt).toBeGreaterThanOrEqual(RANSOM_DEADLINE_MIN);
    expect(offer.expiresAt - offer.createdAt).toBeLessThanOrEqual(RANSOM_DEADLINE_MAX);

    // Verify ZERO safe-house address leak to the player!
    expect(safeHouseKnownToGang(w, player.id, aiOffice.id, playerLt)).toBe(false);
    const ransomAlert = liveSpatialAlerts(w).find(
      (m) => m.alertKind === 'diplomacy' && m.text.includes('ransom'),
    )!;
    expect(ransomAlert).toBeDefined();
    expect(ransomAlert.buildingId).toBeUndefined();

    useGame.setState({ sim, organizerOpen: false, organizerTab: 'lieutenants' });
    expect(useGame.getState().focusAlert(ransomAlert.id)).toBe(true);
    expect(useGame.getState().organizerOpen).toBe(true);
    expect(useGame.getState().organizerTab).toBe('diplomacy');

    // Roll across Sunday midnight into Week 2 and validate schema & monotonic timer integrity!
    sim.finishWeek();
    expect(w.week).toBe(2);
    expect(offer.status).toBe('pending');
    expect(() => validateSaveWorld(w)).not.toThrow();

    // Pay ransom -> transfers cash, releases `playerLt` unharmed, and closes offer!
    player.cash = offer.cashDemand + 4000;
    const rivalCashBefore = rival.cash;
    const paid = payCaptiveRansom(w, player.id, playerLt.id);
    expect(paid.ok).toBe(true);
    expect(player.cash).toBe(4000);
    expect(rival.cash).toBe(rivalCashBefore + offer.cashDemand);
    expect(playerLt.status).toBe('active');
    expect(playerLt.captivity).toBeUndefined();
    expect(offer.status).toBe('accepted');
    expect(() => validateSaveWorld(w)).not.toThrow();

    // Verify automatic ransom invalidation on rescue (`freeCaptive`), `killPerson`, and safe-house destruction!
    const playerRoster = [...w.teams[player.teamIds[0]].memberIds, ...player.poolIds]
      .map((id) => w.people[id])
      .filter((p) => p && p.status === 'active');
    const playerHood = playerRoster[0];
    playerHood.status = 'kidnapped';
    playerHood.capturedBy = rival.id;
    playerHood.buildingId = aiOffice.id;
    playerHood.captivity = {
      stage: 'held',
      officeId: aiOffice.id,
      startedAt: campaignMinute(w),
      reported: true,
      discovered: false,
      searchProgress: 0,
      nextEscapeAt: campaignMinute(w) + 3600,
    };
    rival.prisonerIds.push(playerHood.id);
    const offerRescue = issueAiRansomDemand(w, new Rng(55), rival.id, playerHood.id)!;
    expect(offerRescue.status).toBe('pending');
    freeCaptive(w, playerHood, 'Rescued in a raid!');
    expect(offerRescue.status).toBe('expired');
    expect(() => validateSaveWorld(w)).not.toThrow();

    const playerHood2 = playerRoster[1] ?? playerHood;
    playerHood2.status = 'kidnapped';
    playerHood2.capturedBy = rival.id;
    playerHood2.buildingId = aiOffice.id;
    playerHood2.captivity = {
      stage: 'held',
      officeId: aiOffice.id,
      startedAt: campaignMinute(w),
      reported: true,
      discovered: false,
      searchProgress: 0,
      nextEscapeAt: campaignMinute(w) + 3600,
    };
    rival.prisonerIds.push(playerHood2.id);
    const offerDestroyed = issueAiRansomDemand(w, new Rng(56), rival.id, playerHood2.id)!;
    expect(offerDestroyed.status).toBe('pending');
    destroyBuilding(w, aiOffice);
    expect(playerHood2.status).toBe('active');
    expect(offerDestroyed.status).toBe('expired');
    expect(() => validateSaveWorld(w)).not.toThrow();

    // Also test `killPerson` invalidating a pending ransom demand on another rival's office!
    const rival2 = Object.values(w.gangs).find((g) => !g.isPlayer && !g.eliminated && g.id !== rival.id)!;
    const office2 = allBuildings(w).find((b) => b.ownerGangId === rival2.id && (b.isHQ || b.typeId === 'office'))!;
    playerHood2.status = 'kidnapped';
    playerHood2.capturedBy = rival2.id;
    playerHood2.buildingId = office2.id;
    playerHood2.captivity = {
      stage: 'held',
      officeId: office2.id,
      startedAt: campaignMinute(w),
      reported: true,
      discovered: false,
      searchProgress: 0,
      nextEscapeAt: campaignMinute(w) + 3600,
    };
    rival2.prisonerIds.push(playerHood2.id);
    const offerKilled = issueAiRansomDemand(w, new Rng(57), rival2.id, playerHood2.id)!;
    expect(offerKilled.status).toBe('pending');
    killPerson(w, playerHood2, 'killed in crossfire', rival2.id);
    expect(offerKilled.status).toBe('expired');
    expect(() => validateSaveWorld(w)).not.toThrow();
  });

  it('enforces multi-day kidnap cooldowns and never spawns unbounded kidnap orders', () => {
    const sim = makeLiveSim(6403);
    const w = sim.world;
    w.minute = 22 * 60; // 22:00 night
    const player = sim.playerGang;
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer && !g.eliminated)!;
    rival.doctrine = 'enforcer';
    rival.personality = 'aggressive';
    rival.offered[player.id] = 'war';
    player.offered[rival.id] = 'war';

    // Give rival 2 active crews so it meets `>= 2` crew eligibility and could otherwise double-queue if unbounded!
    const t0 = w.teams[rival.teamIds[0]];
    if (rival.teamIds.length < 2 && t0.memberIds.length >= 2) {
      promote(w, rival.id, t0.memberIds[0]);
    }
    clearGangOrders(sim, rival.id);

    // Reveal player HQ and place two known player members right outside so rival has valid kidnap targets.
    const playerHq = allBuildings(w).find((b) => b.ownerGangId === player.id && b.isHQ)!;
    playerHq.knowledge[rival.id] = 3;
    const pTeam = w.teams[player.teamIds[0]];
    for (const pid of [pTeam.lieutenantId, ...pTeam.memberIds.slice(0, 2)]) {
      const m = w.people[pid];
      m.buildingId = null;
      m.pos = { ...w.lots[playerHq.lotId].center };
      if (!rival.knownPeople.includes(pid)) rival.knownPeople.push(pid);
    }

    // Force `kidnap` to be top-scored by removing firearms/explosives and marking playerHq non-targetable for raid.
    rival.weapons = { pistol: 0, shotgun: 0, rifle: 0, tommy: 0, twinPistols: 0, explosives: 0 };
    for (const tid of rival.teamIds) {
      w.teams[tid].weapons = { pistol: 0, shotgun: 0, rifle: 0, tommy: 0, twinPistols: 0, explosives: 0 };
    }

    const startNow = campaignMinute(w);
    planIdleCrews(w, rival, false, new Rng(901));

    const firstPassKidnaps = Object.values(w.orders).filter(
      (o) => o.gangId === rival.id && o.state !== 'cancelled' && o.type === 'kidnap',
    );
    expect(firstPassKidnaps.length).toBe(1);
    expect(rival.aiNextKidnapAt).toBeDefined();
    expect(rival.aiNextKidnapAt! - startNow).toBeGreaterThanOrEqual(AI_KIDNAP_COOLDOWN_MIN);
    expect(rival.aiNextKidnapAt! - startNow).toBeLessThanOrEqual(AI_KIDNAP_COOLDOWN_MAX);

    // Cancel the order and advance 3 full days (4,320 min < 7,200 min min-cooldown): rival MUST NOT schedule another kidnap!
    clearGangOrders(sim, rival.id);
    delete rival.aiLastNightAttackAt;
    w.minute += 3 * 1440;
    planIdleCrews(w, rival, false, new Rng(902));

    const midCooldownKidnaps = Object.values(w.orders).filter(
      (o) => o.gangId === rival.id && o.state !== 'cancelled' && o.type === 'kidnap',
    );
    expect(midCooldownKidnaps.length).toBe(0);
    expect(() => validateSaveWorld(w)).not.toThrow();
  });
});
