import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { manageProperty, planIdleCrews } from '../src/sim/ai';
import { ALL_AI_DOCTRINES, DOCTRINE_LABELS, gangDoctrine } from '../src/sim/ai/doctrines';
import {
  analyzeGangSupplyChain,
  manageFreight,
  pickFreightCorridorAmbush,
  scorePremisesAcquisitionForGang,
  scoreRivalSabotageTarget,
} from '../src/sim/ai/supplyChain';
import { cancelOrder, setDiplomacy } from '../src/sim/api';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { roadPosition } from '../src/sim/vehicleNavigation';
import { allBuildings, buildingsOfBlock, dist } from '../src/sim/world';

describe('AI Upgrade #1 — Rival Doctrines, Vertical Supply Chains, Freight & Bottleneck Sabotage', () => {
  it('assigns all three distinct doctrines across 3 AI gangs, round-trips saves, and migrates legacy saves without touching RNG', () => {
    const sim = new Sim({
      ...defaultGameOptions(),
      seed: 1927,
      citySize: 10,
      continuousTime: true,
    });
    const w = sim.world;
    const rivals = Object.values(w.gangs).filter((g) => !g.isPlayer);
    expect(rivals.length).toBe(3);

    const assigned = new Set(rivals.map((g) => g.doctrine));
    expect(assigned).toEqual(new Set(ALL_AI_DOCTRINES));
    for (const r of rivals) {
      expect(DOCTRINE_LABELS[gangDoctrine(w, r)].length).toBeGreaterThan(5);
    }

    // Standard save round-trip preserves doctrines and schema validity.
    const roundTrip = Sim.fromSave(structuredClone(w));
    expect(
      Object.values(roundTrip.world.gangs)
        .filter((g) => !g.isPlayer)
        .map((g) => g.doctrine),
    ).toEqual(rivals.map((g) => g.doctrine));

    // Legacy save missing `gang.doctrine` restores all 3 archetypes deterministically without advancing `rngState`.
    const legacySnapshot = structuredClone(w);
    const savedRngState = legacySnapshot.rngState;
    for (const g of Object.values(legacySnapshot.gangs)) {
      delete g.doctrine;
    }
    const migrated = Sim.fromSave(legacySnapshot);
    expect(migrated.world.rngState).toBe(savedRngState);
    const migratedDoctrines = new Set(
      Object.values(migrated.world.gangs)
        .filter((g) => !g.isPlayer)
        .map((g) => g.doctrine),
    );
    expect(migratedDoctrines).toEqual(new Set(ALL_AI_DOCTRINES));
    expect(() => validateSaveWorld(structuredClone(migrated.world))).not.toThrow();
  });

  it('prioritizes vertical supply-chain acquisitions in manageProperty and manages dynamic freight policies & depot trucks', () => {
    const sim = new Sim({
      ...defaultGameOptions(),
      seed: 1930,
      citySize: 10,
      startHoods: 6,
      continuousTime: true,
    });
    sim.launchWeek();
    const w = sim.world;
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer && !g.eliminated)!;
    rival.doctrine = 'bootlegger';
    rival.cash = 36_000;

    const team = w.teams[rival.teamIds[0]];
    for (const oid of [...team.orderIds]) cancelOrder(w, oid);
    team.orderIds = [];
    team.timeUsed = 0;

    // Reset unscouted knowledge so only controlled adjacent candidates are on the market for `rival`.
    for (const b of allBuildings(w)) {
      if (b.ownerGangId !== rival.id) {
        b.knowledge[rival.id] = 0;
        if (b.protection?.gangId === rival.id) b.protection = null;
      }
    }

    // Give the bootlegger two liquor-hungry speakeasies (`stock.liquor = 4`) and zero producers/depots.
    const hqFront = allBuildings(w).find((b) => b.ownerGangId === rival.id && !b.isHQ)!;
    const hqBlock = w.blocks[hqFront.blockId];
    const neighborBlocks = w.blocks.filter(
      (blk) =>
        blk.id !== hqBlock.id &&
        Math.abs(blk.gx - hqBlock.gx) + Math.abs(blk.gy - hqBlock.gy) <= 2 &&
        buildingsOfBlock(w, blk).some((b) => b.cls === 'commercial' && b.ownerGangId == null),
    );
    expect(neighborBlocks.length).toBeGreaterThanOrEqual(2);

    // Convert two owned centre-lot sites into hungry speakeasies for `rival`.
    for (const blk of neighborBlocks.slice(0, 2)) {
      const centreLotId = blk.lotIds.find((lid) => w.lots[lid].index === 4);
      if (centreLotId == null) continue;
      const site = w.buildings[w.lots[centreLotId].buildingId];
      site.typeId = 'speakeasy';
      site.cls = 'illegal';
      site.state = 'trading';
      site.ownerGangId = rival.id;
      site.stock = { liquor: 4, stolen: 0, counterfeit: 0 };
      site.knowledge[rival.id] = 4;
    }

    const chain = analyzeGangSupplyChain(w, rival.id);
    expect(chain.needsLiquorProducer).toBe(true);
    expect(chain.hungryLiquorVenues).toBeGreaterThanOrEqual(1);

    // Place two scouted purchasable buildings within BUY_REACH_BLOCKS: an `iceHouse` (upstream ice + 450 liquor depot + 0.95 brewery front) vs an unrelated `barbers`.
    const candidateEdgeSites = neighborBlocks
      .flatMap((blk) => buildingsOfBlock(w, blk))
      .filter((b) => b.cls === 'commercial' && b.ownerGangId == null && b.protection == null && w.lots[b.lotId].index !== 4);
    expect(candidateEdgeSites.length).toBeGreaterThanOrEqual(2);

    const upstreamDepot = candidateEdgeSites[0];
    upstreamDepot.typeId = 'iceHouse';
    upstreamDepot.cls = 'industrial';
    upstreamDepot.state = 'trading';
    upstreamDepot.knowledge[rival.id] = 3;

    const unrelatedShop = candidateEdgeSites[1];
    unrelatedShop.typeId = 'barbers';
    unrelatedShop.cls = 'commercial';
    unrelatedShop.state = 'trading';
    unrelatedShop.knowledge[rival.id] = 3;

    expect(scorePremisesAcquisitionForGang(w, rival, upstreamDepot, chain)).toBeGreaterThan(
      scorePremisesAcquisitionForGang(w, rival, unrelatedShop, chain) * 2.2,
    );

    manageProperty(w, sim.rng, rival, [team.id]);
    const buyOrder = team.orderIds.map((id) => w.orders[id]).find((o) => o?.type === 'buyPremises');
    expect(buyOrder?.targetBuildingIds).toEqual([upstreamDepot.id]);

    // Transfer ownership of the `iceHouse` depot to `rival` with backed-up liquor stock and test `manageFreight`.
    upstreamDepot.ownerGangId = rival.id;
    upstreamDepot.stock = { liquor: 160, stolen: 0, counterfeit: 0 };
    upstreamDepot.freightTrucks = 0;

    // High FBI suspicion -> switches contraband shipping to `'quiet'` and buys an extra depot service truck.
    rival.suspicion = 55;
    manageFreight(w, rival, sim.rng);
    expect(upstreamDepot.freightPolicy).toBe('quiet');
    expect(upstreamDepot.freightTrucks).toBeGreaterThanOrEqual(1);

    // Low FBI suspicion + starving downstream speakeasies -> switches shipping to `'fast'`.
    rival.suspicion = 5;
    w.blocks[upstreamDepot.blockId].crimeHeat = 0;
    manageFreight(w, rival, sim.rng);
    expect(upstreamDepot.freightPolicy).toBe('fast');
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
  });

  it('weights known rival supply bottlenecks and casinos far above minor shops while respecting fog-of-war on undiscovered sites', () => {
    const sim = new Sim({
      ...defaultGameOptions(),
      seed: 1935,
      citySize: 10,
      startHoods: 7,
      continuousTime: true,
    });
    sim.launchWeek();
    const w = sim.world;
    w.minute = 1 * 60; // Nocturnal 01:00
    const player = sim.playerGang;
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer && !g.eliminated)!;
    rival.doctrine = 'enforcer';
    rival.personality = 'aggressive';
    rival.weapons.tommy = 2;
    rival.weapons.explosives = 1;
    delete rival.aiLastNightAttackAt;
    delete rival.aiGoal;
    setDiplomacy(w, rival.id, player.id, 'war');

    const team = w.teams[rival.teamIds[0]];
    for (const oid of [...team.orderIds]) cancelOrder(w, oid);
    team.orderIds = [];
    team.timeUsed = 0;

    // Clear rival's knowledge of player buildings so we control exact fog-of-war visibility.
    for (const b of allBuildings(w)) {
      if (b.ownerGangId === player.id) b.knowledge[rival.id] = 0;
    }

    const freeSites = allBuildings(w).filter(
      (b) => b.ownerGangId == null && !b.isHQ && b.cls === 'commercial' && b.state === 'trading',
    );
    const minorShop = freeSites[0];
    minorShop.ownerGangId = player.id;
    minorShop.typeId = 'barbers';
    minorShop.cls = 'commercial';
    minorShop.knowledge[rival.id] = 3; // Known to rival

    const knownBrewery = freeSites[1];
    knownBrewery.ownerGangId = player.id;
    knownBrewery.typeId = 'brewery';
    knownBrewery.cls = 'illegal';
    knownBrewery.knowledge[rival.id] = 3; // Known/discovered by rival scouts

    const knownOutlet = freeSites[2];
    knownOutlet.ownerGangId = player.id;
    knownOutlet.typeId = 'jazzClub';
    knownOutlet.cls = 'commercial';
    knownOutlet.knowledge[rival.id] = 3;

    const hiddenCasino = freeSites[3];
    hiddenCasino.ownerGangId = player.id;
    hiddenCasino.typeId = 'casino';
    hiddenCasino.cls = 'illegal';
    hiddenCasino.knowledge[rival.id] = 0; // Undiscovered hidden back-lot casino!

    // 1. Undiscovered hidden site MUST score `-Infinity` (never leaked through fog-of-war).
    expect(scoreRivalSabotageTarget(w, rival, hiddenCasino, player.id)).toBe(-Infinity);

    // 2. Known upstream `brewery` bottleneck scores far above `barbers`.
    const breweryScore = scoreRivalSabotageTarget(w, rival, knownBrewery, player.id);
    const barberScore = scoreRivalSabotageTarget(w, rival, minorShop, player.id);
    expect(breweryScore).toBeGreaterThan(barberScore + 30);

    // 3. `planIdleCrews` targets the known bottleneck/outlet and NEVER targets `hiddenCasino`.
    // Place crew equidistant from `minorShop` and `knownBrewery` so economic leverage decides cleanly.
    const midX = (w.lots[minorShop.lotId].center.x + w.lots[knownBrewery.lotId].center.x) / 2;
    const midY = (w.lots[minorShop.lotId].center.y + w.lots[knownBrewery.lotId].center.y) / 2;
    for (const id of [team.lieutenantId, ...team.memberIds]) {
      w.people[id].pos = { x: midX, y: midY };
      w.people[id].buildingId = null;
    }

    planIdleCrews(w, rival, false, sim.rng);
    const issued = team.orderIds.map((id) => w.orders[id]).filter(Boolean);
    expect(issued.length).toBeGreaterThan(0);
    expect(issued.some((o) => o.targetBuildingIds.includes(hiddenCasino.id))).toBe(false);
    expect(issued[0].targetBuildingIds.some(id => id === knownBrewery.id || id === knownOutlet.id)).toBe(true);

    // 4. Freight corridor `hijack` ambush positions on a valid road segment between `knownBrewery` and `knownOutlet`.
    rival.doctrine = 'bootlegger';
    const ambush = pickFreightCorridorAmbush(w, rival, new Set([player.id]));
    expect(ambush).not.toBeNull();
    expect(dist(ambush!.pos, roadPosition(w, ambush!.pos))).toBeLessThanOrEqual(20);
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
  });
});
