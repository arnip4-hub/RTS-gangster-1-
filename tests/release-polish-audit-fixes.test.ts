import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { resolveAlertTarget } from '../src/app/store';
import { notifyAiIncident } from '../src/sim/ai';
import {
  evaluateHonestAttribution,
  hasActiveTruce,
} from '../src/sim/ai/diplomacyWarfare';
import {
  cancelOrder,
  hireRecruit,
  previewOrder,
  shutdownBuilding,
  snitchPrice,
} from '../src/sim/api';
import { campaignMinute } from '../src/sim/calendar';
import { addCaseEvidence, ensurePoliceFile } from '../src/sim/caseEvidence';
import { CELL } from '../src/sim/constants';
import { releaseGangHoldings } from '../src/sim/execution';
import { raidRtsSite } from '../src/sim/fbiRts';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { weeklyLaw } from '../src/sim/systems/law';
import type { CrimeRecord, SimMessage } from '../src/sim/types';
import { allBuildings, buildingDoor, ownedBuildings } from '../src/sim/world';

describe('Final Pre-Release Polish & Audit Fixes', () => {
  it('retains Week 10+ closed crimes referenced by policeTask, custody, or emergencyResponse while pruning unreferenced old closed crimes', () => {
    const sim = new Sim({
      ...defaultGameOptions(),
      seed: 2026,
      citySize: 8,
      continuousTime: true,
    });
    sim.launchWeek();
    const w = sim.world;
    w.week = 12;
    const now = campaignMinute(w);

    const makeClosedWeek1Crime = (kind: string): CrimeRecord => {
      const crime: CrimeRecord = {
        id: w.sequences.crime++,
        week: 1,
        reportedAt: 500,
        gangId: sim.playerGang.id,
        perpetratorId: sim.playerGang.bossId,
        kind,
        buildingId: null,
        victimId: null,
        witnesses: [],
        arrestRisk: 0.4,
        reported: true,
      };
      w.crimes.push(crime);
      const pf = ensurePoliceFile(w, crime, { x: CELL * 2, y: CELL * 2 });
      pf.stage = 'closed';
      pf.lastLeadAt = 500;
      return crime;
    };

    const taskCrime = makeClosedWeek1Crime('assault');
    const custodyCrime = makeClosedWeek1Crime('extort');
    const emergencyCrime = makeClosedWeek1Crime('torch');
    const unreferencedCrime = makeClosedWeek1Crime('smashUp');

    const officerA = w.people[w.policeIds[0]];
    const officerB = w.people[w.policeIds[1]];
    const detainee = w.people[w.teams[sim.playerGang.teamIds[0]].memberIds[0]];

    officerA.policeTask = {
      crimeId: taskCrime.id,
      kind: 'surveillance',
      phase: 'returning',
      target: { ...officerA.pos },
      until: now + 120,
      workLeft: 0,
    };

    detainee.status = 'arrested';
    detainee.custody = {
      crimeId: custodyCrime.id,
      officerId: officerA.id,
      transport: 'station',
      arrestedAt: now - 30,
      reviewAt: now + 90,
      releaseAt: now + 360,
    };

    const targetSite = allBuildings(w).find((b) => b.cls === 'commercial')!;
    const policeHq = allBuildings(w).find((b) => b.typeId === 'policeHQ')!;
    officerB.emergencyResponse = {
      week: w.week,
      buildingId: targetSite.id,
      startMinute: w.minute - 10,
      untilMinute: w.minute + 30,
      kind: 'police',
      stage: 'returning',
      target: buildingDoor(w, targetSite),
      lookAt: { ...w.lots[targetSite.lotId].center },
      home: { ...officerB.pos },
      homeBuildingId: policeHq.id,
      crimeId: emergencyCrime.id,
    };

    weeklyLaw(w, sim.rng);

    const remainingIds = new Set(w.crimes.map((c) => c.id));
    expect(remainingIds.has(taskCrime.id)).toBe(true);
    expect(remainingIds.has(custodyCrime.id)).toBe(true);
    expect(remainingIds.has(emergencyCrime.id)).toBe(true);
    expect(remainingIds.has(unreferencedCrime.id)).toBe(false);

    sim.settleDeferred();
    expect(() => validateSaveWorld(JSON.parse(JSON.stringify(w)))).not.toThrow();
  });

  it('protects HQ/offices and captives during raidRtsSite & shutdownBuilding, and cleans up fronts, managers, specialists, and snitch fees on gang elimination', () => {
    const sim = new Sim({
      ...defaultGameOptions(),
      seed: 2027,
      citySize: 8,
      startHoods: 6,
      continuousTime: true,
    });
    sim.launchWeek();
    const w = sim.world;
    const player = sim.playerGang;
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer && !g.eliminated)!;

    // 1. FBI search of a front hiding an HQ `'office'` frees held captives without FBI-closing `isHQ`.
    const rivalHq = ownedBuildings(w, rival.id).find((b) => b.isHQ && b.typeId === 'office')!;
    const rivalHqFront = allBuildings(w).find((b) => b.hidesId === rivalHq.id)!;
    rivalHq.stock.liquor = 40;

    const now = campaignMinute(w);
    const captive = w.people[w.teams[player.teamIds[0]].memberIds[0]];
    captive.status = 'kidnapped';
    captive.capturedBy = rival.id;
    captive.buildingId = rivalHq.id;
    captive.pos = { ...w.lots[rivalHq.lotId].center };
    captive.captivity = {
      officeId: rivalHq.id,
      stage: 'held',
      startedAt: now - 60,
      reported: true,
      discovered: false,
      searchProgress: 0,
      nextEscapeAt: now + 3600,
    };
    rival.prisonerIds.push(captive.id);

    const fbiCrime: CrimeRecord = {
      id: w.sequences.crime++,
      week: w.week,
      reportedAt: now - 120,
      gangId: rival.id,
      perpetratorId: rival.bossId,
      kind: 'hijack',
      buildingId: rivalHqFront.id,
      victimId: null,
      witnesses: [],
      arrestRisk: 0.7,
      reported: true,
    };
    w.crimes.push(fbiCrime);
    const fbiFile = ensurePoliceFile(w, fbiCrime, buildingDoor(w, rivalHqFront));
    fbiFile.agency = 'fbi';
    fbiFile.stage = 'investigating';
    fbiFile.raidDueAt = now - 1;
    addCaseEvidence(w, fbiCrime, {
      kind: 'financial',
      strength: 75,
      collectedAt: now - 10,
      buildingId: rivalHqFront.id,
      note: 'Federal search warrant evidence',
    });

    const agent = w.people[w.fbiIds[0]];
    agent.status = 'active';
    agent.buildingId = null;
    agent.streetOrder = null;
    agent.orderId = null;
    delete agent.emergencyResponse;
    agent.pos = { ...buildingDoor(w, rivalHqFront) };

    expect(raidRtsSite(w, sim.rng, rivalHqFront, agent)).toBe(true);
    expect(rivalHq.fbiClosedWeek).toBeUndefined();
    expect(rivalHq.state).toBe('trading');
    expect(captive.status).toBe('active');
    expect(captive.captivity).toBeUndefined();
    expect(rival.prisonerIds.includes(captive.id)).toBe(false);

    // 2. Shutting down a secondary `'office'` reroutes in-flight `kidnapDelivery` to HQ rather than `'emptyLand'`.
    const spareBlock = w.blocks.find(
      (blk) =>
        blk.id !== rivalHq.blockId &&
        blk.lotIds.some((lid) => w.lots[lid].index === 4 && w.buildings[w.lots[lid].buildingId]?.cls === 'empty') &&
        blk.lotIds.some((lid) => w.lots[lid].index !== 4 && w.buildings[w.lots[lid].buildingId]?.cls === 'commercial'),
    )!;
    const secFront = w.buildings[w.lots[spareBlock.lotIds.find((lid) => w.lots[lid].index !== 4 && w.buildings[w.lots[lid].buildingId]?.cls === 'commercial')!].buildingId];
    const secOffice = w.buildings[w.lots[spareBlock.lotIds.find((lid) => w.lots[lid].index === 4)!].buildingId];
    secFront.ownerGangId = rival.id;
    secFront.hidesId = secOffice.id;
    secOffice.ownerGangId = rival.id;
    secOffice.typeId = 'office';
    secOffice.cls = 'illegal';
    secOffice.state = 'trading';
    secOffice.frontId = secFront.id;

    const rivalTeam = w.teams[rival.teamIds[0]];
    for (const oid of [...rivalTeam.orderIds]) cancelOrder(w, oid);
    rivalTeam.orderIds = [];
    const playerRoster = [...w.teams[player.teamIds[0]].memberIds, ...player.poolIds];
    const transportOrderId = w.nextId++;
    const victim2 = w.people[playerRoster[1]];
    victim2.status = 'kidnapped';
    victim2.capturedBy = rival.id;
    victim2.captivity = {
      officeId: secOffice.id,
      stage: 'transport',
      startedAt: now,
      reported: false,
      discovered: false,
      searchProgress: 0,
      nextEscapeAt: now + 3600,
    };
    w.orders[transportOrderId] = {
      id: transportOrderId,
      gangId: rival.id,
      teamId: rivalTeam.id,
      type: 'kidnap',
      targetBuildingIds: [],
      targetBlockIds: [],
      targetPersonId: victim2.id,
      targetPos: null,
      opts: { repeat: false, isPublic: false, priority: false, manpower: 1, wait: false, preferredHoodId: null },
      assignedIds: [rivalTeam.lieutenantId],
      state: 'travelling',
      cursor: 0,
      workLeft: 0,
      estimatedMinutes: 30,
      results: [],
      failReason: null,
      isStreetOrder: false,
      completedTargets: 0,
      kidnapDelivery: { victimId: victim2.id, officeId: secOffice.id },
    };
    rivalTeam.orderIds.push(transportOrderId);
    w.people[rivalTeam.lieutenantId].orderId = transportOrderId;

    expect(shutdownBuilding(w, rival.id, secOffice.id).ok).toBe(true);
    expect(secOffice.typeId).toBe('emptyLand');
    expect(w.orders[transportOrderId].kidnapDelivery?.officeId).toBe(rivalHq.id);
    expect(victim2.captivity?.officeId).toBe(rivalHq.id);
    cancelOrder(w, transportOrderId);

    // 3. `releaseGangHoldings` cleans up `front.hidesId`, illegal centre-lot sites, managers, specialists, and snitch pricing.
    const freeLawyer = Object.values(w.people).find((p) => p.role === 'lawyer' && p.gangId == null && p.status === 'active')!;
    expect(hireRecruit(w, rival.id, freeLawyer.id, 'pool').ok).toBe(true);
    const rivalRoster = [...rivalTeam.memberIds, ...rival.poolIds];
    const mgr = w.people[rivalRoster[0]];
    secFront.hidesId = secOffice.id;
    secOffice.typeId = 'speakeasy';
    secOffice.cls = 'illegal';
    secOffice.state = 'trading';
    secOffice.frontId = secFront.id;
    secOffice.managerId = mgr.id;
    mgr.buildingId = secOffice.id;

    const priceBeforeElim = snitchPrice(w, player.id, [rival.id]);
    expect(priceBeforeElim).toBeGreaterThan(400);

    rival.eliminated = true;
    releaseGangHoldings(w, rival.id);

    expect(secFront.hidesId).toBeNull();
    expect(secOffice.typeId).toBe('emptyLand');
    expect(secOffice.cls).toBe('empty');
    expect(secOffice.ownerGangId).toBeNull();
    expect(mgr.buildingId).toBeNull();
    expect(freeLawyer.gangId).toBeNull();
    expect(snitchPrice(w, player.id, [rival.id])).toBe(0);

    sim.settleDeferred();
    expect(() => validateSaveWorld(JSON.parse(JSON.stringify(w)))).not.toThrow();
  });

  it('prevents hidden safe-house alert camera leaks, omniscient AI gunfire counter-attacks, unattributed truce breaks, and hunt-free vendetta hits', () => {
    const sim = new Sim({
      ...defaultGameOptions(),
      seed: 2028,
      citySize: 8,
      startHoods: 6,
      continuousTime: true,
    });
    sim.launchWeek();
    const w = sim.world;
    w.minute = 3 * 60; // 03:00 nocturnal street
    const player = sim.playerGang;
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer && !g.eliminated)!;

    // 1. Missing-person kidnap alert does NOT resolve to undiscovered AI safe-house coordinates.
    const rivalHq = ownedBuildings(w, rival.id).find((b) => b.isHQ && b.typeId === 'office')!;
    rivalHq.knowledge[player.id] = 0;
    const now = campaignMinute(w);
    const playerHood = w.people[w.teams[player.teamIds[0]].memberIds[0]];
    playerHood.status = 'kidnapped';
    playerHood.capturedBy = rival.id;
    playerHood.buildingId = rivalHq.id;
    playerHood.pos = { ...w.lots[rivalHq.lotId].center };
    playerHood.captivity = {
      officeId: rivalHq.id,
      stage: 'held',
      startedAt: now,
      reported: true,
      discovered: false,
      searchProgress: 0,
      nextEscapeAt: now + 3600,
      rivalDiscovered: false,
    };

    const missingMsg: SimMessage = {
      id: 99999,
      minute: w.minute,
      category: 'combat',
      text: `${playerHood.name} has been reported missing — feared kidnapped!`,
      pos: null,
      personId: playerHood.id,
      alertKind: 'kidnap',
    };
    expect(resolveAlertTarget(w, missingMsg)).toBeNull();

    playerHood.captivity!.rivalDiscovered = true;
    expect(resolveAlertTarget(w, missingMsg)).not.toBeNull();

    // 2. Unwitnessed 03:00 street attack neither breaks an active truce nor triggers an omniscient AI `kill` street order.
    const truceExpiry = now + 5000;
    (player.truceUntil ??= {})[rival.id] = truceExpiry;
    (rival.truceUntil ??= {})[player.id] = truceExpiry;
    expect(hasActiveTruce(w, player.id, rival.id)).toBe(true);

    const isolatedSpot = { x: 8, y: 8 };
    for (const p of Object.values(w.people)) {
      if (p.gangId === rival.id) {
        p.pos = { x: (w.gridW - 1) * CELL, y: (w.gridH - 1) * CELL };
        p.buildingId = rivalHq.id;
        p.streetOrder = null;
      }
    }
    const attacker = w.people[w.teams[player.teamIds[0]].lieutenantId];
    const rivalVictim = w.people[w.teams[rival.teamIds[0]].memberIds[0]];
    attacker.pos = { ...isolatedSpot };
    attacker.buildingId = null;
    rivalVictim.pos = { ...isolatedSpot };
    rivalVictim.buildingId = null;

    const attr = evaluateHonestAttribution(w, rival, player.id, isolatedSpot, attacker.id, rivalVictim.id);
    expect(attr.attributed).toBe(false);

    const reacted = notifyAiIncident(
      w,
      {
        victimGangId: rival.id,
        kind: 'gunfire',
        pos: isolatedSpot,
        attackerGangId: player.id,
        attackerPersonId: attacker.id,
        excludeVictimId: rivalVictim.id,
      },
      sim.rng,
    );
    expect(reacted).toBe(false);
    expect(hasActiveTruce(w, player.id, rival.id)).toBe(true);
    expect(
      Object.values(w.people).some((p) => p.gangId === rival.id && p.streetOrder?.type === 'kill'),
    ).toBe(false);

    // 3. `forceHunt: true` forces an RTS street hunt even when the target's name is in `gang.knownPeople`.
    rival.knownPeople.push(attacker.id);
    const rivalTeam = w.teams[rival.teamIds[0]];
    const huntedOrder = previewOrder(w, rival.id, {
      teamId: rivalTeam.id,
      type: 'kill',
      personId: attacker.id,
      forceHunt: true,
    });
    expect(huntedOrder?.hunting).toBe(true);
  });

  it(
    'expands AI property & illicit businesses across a 3-week headless autopilot run without lawyer inquiry churn and passes save round-trip',
    () => {
      const sim = new Sim({
        ...defaultGameOptions(),
        seed: 1931,
        citySize: 8,
        startMoney: 9000,
        startHoods: 6,
        continuousTime: true,
      });
      sim.autopilot = true;
      sim.launchWeek();

      let totalCrimeInquiries = 0;
      const seenInquiryIds = new Set<number>();

      // Advance 3 full weeks (~29,760 live minutes from Monday 08:00 Week 1 to Week 4).
      while (sim.world.phase === 'week' && sim.world.week < 4) {
        sim.advance(240, 1);
        for (const j of Object.values(sim.world.specialistJobs ?? {})) {
          if (j.type === 'investigateCrime' && !seenInquiryIds.has(j.id)) {
            seenInquiryIds.add(j.id);
            totalCrimeInquiries++;
          }
        }
      }

      const w = sim.world;
      const gangs = Object.values(w.gangs).filter((g) => !g.eliminated);
      const maxOwnedSites = Math.max(...gangs.map((g) => ownedBuildings(w, g.id).length));
      const newNonHqBusinesses = allBuildings(w).filter(
        (b) => b.ownerGangId != null && !b.isHQ && b.cls !== 'empty',
      ).length;
      const builtIllegalOps = allBuildings(w).filter(
        (b) => b.ownerGangId != null && !b.isHQ && b.cls === 'illegal',
      ).length;

      // Every gang started with 2 sites (1 HQ + 1 HQ front -> 4 non-HQ sites total across 4 gangs).
      expect(maxOwnedSites).toBeGreaterThan(2);
      expect(newNonHqBusinesses).toBeGreaterThan(4);
      expect(builtIllegalOps).toBeGreaterThanOrEqual(1);
      // Lawyer crime inquiries stay bounded instead of 200+ churn loops.
      expect(totalCrimeInquiries).toBeLessThan(65);

      sim.settleDeferred();
      const snapshot = JSON.parse(JSON.stringify(w));
      expect(() => validateSaveWorld(snapshot)).not.toThrow();
      const restored = Sim.fromSave(snapshot);
      expect(restored.world.week).toBe(w.week);
    },
    240_000,
  );
});
