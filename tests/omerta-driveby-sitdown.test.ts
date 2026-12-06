import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import {
  activeSitDownsForGang,
  ambushSitDown,
  cancelOrder,
  canHoldSitDown,
  issueOrder,
  orderPrisonHit,
  proposeSitDown,
  SIT_DOWN_TRUCE_MINUTES,
  togglePrisonCommissary,
} from '../src/sim/api';
import { hasActiveTruce, truceRemainingMinutes } from '../src/sim/ai/diplomacyWarfare';
import { estimateOwnedBuildingWeeklyProfit } from '../src/sim/ai/cfo';
import { campaignMinute } from '../src/sim/calendar';
import { placeInPrison, weeklyOmertaAndInformants } from '../src/sim/prison';
import { Rng } from '../src/sim/rng';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { businessProfit, weeklyEconomy } from '../src/sim/systems/economy';
import { allBuildings, CENTRE_LOT } from '../src/sim/world';
import { buildingActions } from '../src/ui/buildingActions';

function createBatchASim(seed = 8101, citySize = 10): Sim {
  const sim = new Sim({
    ...defaultGameOptions(),
    seed,
    citySize,
    continuousTime: true,
  });
  sim.launchWeek();
  return sim;
}

function clearGangOrders(sim: Sim, gangId: number): void {
  const w = sim.world;
  const gang = w.gangs[gangId];
  for (const tid of gang.teamIds) {
    const team = w.teams[tid];
    if (!team) continue;
    for (const oid of [...team.orderIds]) cancelOrder(w, oid);
    team.orderIds = [];
    team.timeUsed = 0;
  }
}

function snapshotWorld(sim: Sim) {
  sim.world.rngState = sim.rng.state;
  return structuredClone(sim.world);
}

describe('Batch A — Omertà & State\'s Witnesses, Tommy-Gun Drive-Bys, and Sit-Down Summits', () => {
  it('warns when a neglected inmate wavers, flips State\'s Witness into a felony CourtCase, preserves Omertà with commissary, and silences informants via Prison Hit', () => {
    const sim = createBatchASim(8101, 10);
    const w = sim.world;
    const player = sim.playerGang;
    player.cash = 25_000;

    const team = w.teams[player.teamIds[0]];
    const rosterHoodIds = [...team.memberIds, ...player.poolIds];
    expect(rosterHoodIds.length).toBeGreaterThanOrEqual(2);
    const neglectedHood = w.people[rosterHoodIds[0]];
    const supportedHood = w.people[rosterHoodIds[1]];

    // Give the player a hidden illicit centre-lot speakeasy to verify informant location leaks.
    const hiddenCentre = allBuildings(w).find(
      (b) => w.lots[b.lotId]?.index === CENTRE_LOT && b.cls === 'empty',
    )!;
    hiddenCentre.ownerGangId = player.id;
    hiddenCentre.typeId = 'speakeasy';
    hiddenCentre.cls = 'illegal';
    hiddenCentre.state = 'trading';
    hiddenCentre.discovered = false;

    // Imprison both hoods on 8-week sentences with moderate loyalty (48).
    for (const inmate of [neglectedHood, supportedHood]) {
      inmate.status = 'jailed';
      inmate.jailWeeks = 8;
      inmate.loyalty = 48;
      placeInPrison(w, inmate);
    }

    // Enable weekly family/commissary stipend on `supportedHood` only.
    const stipendRes = togglePrisonCommissary(w, player.id, supportedHood.id, true);
    expect(stipendRes.ok).toBe(true);
    expect(supportedHood.commissaryEnabled).toBe(true);

    const cashBeforeEconomy = player.cash;
    weeklyEconomy(w, new Rng(101));
    expect(player.cash).toBeLessThan(cashBeforeEconomy);

    // Week 1 Omertà pass: `supportedHood` holds firm; `neglectedHood` wavers & emits warning WITHOUT flipping immediately!
    weeklyOmertaAndInformants(w, new Rng(102));
    expect(supportedHood.gangId).toBe(player.id);
    expect(supportedHood.waveringAlerted).toBeUndefined();
    expect(supportedHood.loyalty).toBeGreaterThanOrEqual(48);

    expect(neglectedHood.gangId).toBe(player.id);
    expect(neglectedHood.waveringAlerted).toBe(true);
    expect(w.messages.some((m) => m.text.includes(neglectedHood.name) && m.text.includes('Omertà'))).toBe(true);
    expect(w.news.some((n) => n.headline.includes('DA PRESSURES'))).toBe(true);

    // Week 2 Omertà pass while still neglected -> `neglectedHood` breaks Omertà & flips State's Witness!
    neglectedHood.loyalty = 10; // Ensure deterministic flip on neglected follow-up
    weeklyOmertaAndInformants(w, new Rng(103));

    expect(neglectedHood.gangId).toBeNull();
    expect(neglectedHood.status).toBe('active');
    expect(neglectedHood.jailWeeks).toBe(0);
    expect(neglectedHood.statesWitnessForGangId).toBe(player.id);
    expect(hiddenCentre.discovered).toBe(true);

    const witnessCase = Object.values(w.cases).find(
      (c) => c.gangId === player.id && c.statesWitnessId === neglectedHood.id,
    );
    expect(witnessCase).toBeDefined();
    expect(witnessCase!.strength).toBeGreaterThanOrEqual(70);
    expect([team.lieutenantId, player.bossId]).toContain(witnessCase!.defendantId);

    // Verify `orderPrisonHit` neutralizes a wavering jailed insider before he can flip!
    supportedHood.commissaryEnabled = false;
    supportedHood.waveringAlerted = true;
    supportedHood.daPressure = 72;
    let hitKilled = false;
    for (let seed = 200; seed < 220; seed++) {
      orderPrisonHit(w, new Rng(seed), player.id, supportedHood.id);
      if ((supportedHood.status as string) === 'dead') {
        hitKilled = true;
        break;
      }
    }
    expect(hitKilled).toBe(true);
    expect(() => validateSaveWorld(w)).not.toThrow();
  });

  it('executes Tommy-gun driveBy from a car, suppresses target & hidden back-room revenue by ~42% for 5 days, and speeds away without stranding on foot', () => {
    const sim = createBatchASim(8102, 10);
    const w = sim.world;
    const player = sim.playerGang;
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer && !g.eliminated)!;

    clearGangOrders(sim, player.id);
    clearGangOrders(sim, rival.id);

    const team = w.teams[player.teamIds[0]];
    team.vehicles.coupe = 0;
    team.vehicles.speedster = 0;
    team.weapons.pistol = 0;
    team.weapons.tommy = 0;

    // Set up a rival street front hiding a rival speakeasy on the same block!
    const targetBlk = w.blocks.find((blk) => {
      const centreId = blk.lotIds.find((lid) => w.lots[lid]?.index === CENTRE_LOT);
      const frontId = blk.lotIds.find((lid) => w.lots[lid]?.index !== CENTRE_LOT);
      return (
        centreId != null &&
        frontId != null &&
        w.buildings[w.lots[centreId].buildingId]?.cls === 'empty' &&
        w.buildings[w.lots[frontId].buildingId]?.cls === 'commercial'
      );
    })!;
    const frontSite =
      w.buildings[w.lots[targetBlk.lotIds.find((lid) => w.lots[lid]?.index !== CENTRE_LOT)!].buildingId];
    const hiddenSpeakeasy =
      w.buildings[w.lots[targetBlk.lotIds.find((lid) => w.lots[lid]?.index === CENTRE_LOT)!].buildingId];

    frontSite.ownerGangId = rival.id;
    frontSite.state = 'trading';
    frontSite.knowledge[player.id] = 3;
    frontSite.hidesId = hiddenSpeakeasy.id;

    hiddenSpeakeasy.ownerGangId = rival.id;
    hiddenSpeakeasy.typeId = 'speakeasy';
    hiddenSpeakeasy.cls = 'illegal';
    hiddenSpeakeasy.state = 'trading';
    hiddenSpeakeasy.stock.liquor = 40;
    hiddenSpeakeasy.frontId = frontSite.id;

    // Without car & guns, `driveBy` is rejected and hidden in `buildingActions`.
    expect(buildingActions(w, player.id, frontSite.id, team.id).some((a) => a.type === 'driveBy')).toBe(false);
    expect(
      issueOrder(w, player.id, { teamId: team.id, type: 'driveBy', buildingIds: [frontSite.id], opts: { manpower: 2 } }).ok,
    ).toBe(false);

    // Equip a coupe + Tommy guns on the crew -> `driveBy` unlocks!
    team.vehicles.coupe = 1;
    team.weapons.tommy = 2;
    expect(buildingActions(w, player.id, frontSite.id, team.id).some((a) => a.type === 'driveBy')).toBe(true);

    const baselineFrontEst = estimateOwnedBuildingWeeklyProfit(w, rival, frontSite);
    const baselineSpeakEst = estimateOwnedBuildingWeeklyProfit(w, rival, hiddenSpeakeasy);
    const baselineProfitRoll = businessProfit(w, hiddenSpeakeasy, new Rng(777));
    expect(baselineSpeakEst).toBeGreaterThan(0);

    const orderRes = issueOrder(w, player.id, {
      teamId: team.id,
      type: 'driveBy',
      buildingIds: [frontSite.id],
      opts: { manpower: 2 },
    });
    expect(orderRes.ok).toBe(true);
    const order = w.orders[team.orderIds.at(-1)!];

    // Step minute-by-minute until the drive-by completes!
    let sawInCarExecution = false;
    for (let step = 0; step < 240 && order.state !== 'done' && order.state !== 'failed'; step++) {
      sim.advance(1, 1);
      if (order.state === 'executing') {
        for (const aid of order.assignedIds) {
          expect(w.people[aid].inVehicle).toBe(true);
        }
        sawInCarExecution = true;
      }
    }

    expect(sawInCarExecution).toBe(true);
    expect(order.state).toBe('done');
    expect(frontSite.state).toBe('trading');

    // Both the storefront and hidden speakeasy suffer 5-day (`+7,200` min) customer terror (-42% revenue)!
    const nowMin = campaignMinute(w);
    expect((frontSite.driveBySuppressedUntil ?? 0) - nowMin).toBeGreaterThanOrEqual(7190);
    expect((hiddenSpeakeasy.driveBySuppressedUntil ?? 0) - nowMin).toBeGreaterThanOrEqual(7190);

    const suppressedFrontEst = estimateOwnedBuildingWeeklyProfit(w, rival, frontSite);
    const suppressedSpeakEst = estimateOwnedBuildingWeeklyProfit(w, rival, hiddenSpeakeasy);
    const suppressedProfitRoll = businessProfit(w, hiddenSpeakeasy, new Rng(777));

    expect(suppressedFrontEst).toBeLessThan(baselineFrontEst * 0.65);
    expect(suppressedSpeakEst).toBeLessThan(baselineSpeakEst * 0.65);
    expect(suppressedProfitRoll).toBe(Math.round(baselineProfitRoll * 0.58));

    // Crew stays in its returning getaway car (unless HQ was adjacent and it already parked home)!
    const lt = w.people[team.lieutenantId];
    if (lt.dest != null) {
      expect(lt.inVehicle).toBe(true);
      expect(w.vehicleFleet?.[lt.vehicleKey!]?.returning).toBe(true);
    }
    expect(() => validateSaveWorld(w)).not.toThrow();
  });

  it('resolves peaceful neutral-venue Sit-Downs into 14-day pacts and punishes ambush betrayals with city-wide pariah status + valid Sim.fromSave', () => {
    const sim = createBatchASim(8103, 10);
    const w = sim.world;
    const player = sim.playerGang;
    const [aiA, aiB, aiC] = Object.values(w.gangs).filter((g) => !g.isPlayer && !g.eliminated);

    clearGangOrders(sim, player.id);
    clearGangOrders(sim, aiA.id);
    clearGangOrders(sim, aiB.id);

    // Put player and `aiA` at war, then propose a peaceful Sit-Down!
    player.offered[aiA.id] = 'war';
    aiA.offered[player.id] = 'war';
    expect(canHoldSitDown(w, player.id, aiA.id).ok).toBe(true);

    const sitRes = proposeSitDown(w, new Rng(301), player.id, aiA.id);
    expect(sitRes.ok).toBe(true);

    const scheduled = activeSitDownsForGang(w, player.id);
    expect(scheduled.length).toBe(1);
    const sitOffer = scheduled[0];
    expect(sitOffer.status).toBe('scheduled');
    expect(sitOffer.venueBuildingId).toBeDefined();

    // Verify mid-schedule `Sim.fromSave` integrity!
    const restoredMid = Sim.fromSave(snapshotWorld(sim));
    expect(activeSitDownsForGang(restoredMid.world, player.id).length).toBe(1);

    // Advance past `sitDownAt` -> peaceful 14-day pact (`20,160` min) + raised bilateral trust!
    const waitMins = sitOffer.sitDownAt! - campaignMinute(w) + 5;
    for (let m = 0; m < waitMins; m += 30) {
      sim.advance(Math.min(30, waitMins - m), 1);
    }

    expect(sitOffer.status).toBe('accepted');
    expect(hasActiveTruce(w, player.id, aiA.id)).toBe(true);
    expect(truceRemainingMinutes(w, player.id, aiA.id)).toBeGreaterThan(SIT_DOWN_TRUCE_MINUTES - 120);
    expect(aiA.rivalMemory?.[player.id]?.trust ?? 0).toBeGreaterThanOrEqual(25);
    expect(player.rivalMemory?.[aiA.id]?.trust ?? 0).toBeGreaterThanOrEqual(25);

    // Now propose a Sit-Down with `aiB` and flag `ambushSitDown`!
    player.offered[aiB.id] = 'war';
    aiB.offered[player.id] = 'war';
    const sitResB = proposeSitDown(w, new Rng(302), player.id, aiB.id);
    expect(sitResB.ok).toBe(true);
    const ambushOffer = activeSitDownsForGang(w, player.id).find((o) => o.toGangId === aiB.id)!;
    const rivalEnvoyBefore = w.people[ambushOffer.toEnvoyId!];
    const hpBefore = rivalEnvoyBefore.hp;

    const armRes = ambushSitDown(w, new Rng(303), player.id, ambushOffer.id);
    expect(armRes.ok).toBe(true);

    const waitAmbush = ambushOffer.sitDownAt! - campaignMinute(w) + 5;
    for (let m = 0; m < waitAmbush; m += 30) {
      sim.advance(Math.min(30, waitAmbush - m), 1);
    }

    // Ambush betrayal inflicts heavy casualties, spikes `underworldInfamy` to 100, and permanently blocks Sit-Downs city-wide!
    expect(rivalEnvoyBefore.hp < hpBefore || rivalEnvoyBefore.status === 'dead').toBe(true);
    expect(player.underworldInfamy).toBe(100);
    expect(player.sitDownBetrayer).toBe(true);
    expect(aiB.offered[player.id]).toBe('war');
    expect(w.news.some((n) => n.headline.includes('BLOODBATH AT RESTAURANT SIT-DOWN'))).toBe(true);

    // Neither `aiB` nor uninvolved `aiC` will EVER accept a Sit-Down from the traitor again!
    expect(canHoldSitDown(w, player.id, aiB.id).ok).toBe(false);
    expect(canHoldSitDown(w, player.id, aiC.id).ok).toBe(false);
    expect(canHoldSitDown(w, aiC.id, player.id).ok).toBe(false);

    // Verify full save/restore round-trip after Sit-Down betrayal!
    expect(() => validateSaveWorld(w)).not.toThrow();
    const restoredAfter = Sim.fromSave(snapshotWorld(sim));
    expect(restoredAfter.playerGang.sitDownBetrayer).toBe(true);
    expect(restoredAfter.playerGang.underworldInfamy).toBe(100);
    expect(canHoldSitDown(restoredAfter.world, player.id, aiC.id).ok).toBe(false);
  });
});
