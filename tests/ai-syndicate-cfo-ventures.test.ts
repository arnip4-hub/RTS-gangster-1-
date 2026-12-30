import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { planGang, planIdleCrews } from '../src/sim/ai';
import { committedOrderCash, evaluateGangFinances } from '../src/sim/ai/cfo';
import { selectDoctrineVenture } from '../src/sim/ai/venturePlanner';
import { cancelOrder, hireRecruit, issueOrder, sackPerson, sellBuilding, setDiplomacy, shutdownBuilding } from '../src/sim/api';
import { campaignMinute, FULL_DAY_MINUTES } from '../src/sim/calendar';
import { BUILDING_BY_ID } from '../src/sim/data/buildings';
import { damageBuilding, premisesAskingPrice } from '../src/sim/execution';
import { receiveCash } from '../src/sim/finances';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { weeklyEconomy } from '../src/sim/systems/economy';
import type { Protection, VehicleId, WeaponId } from '../src/sim/types';
import { allBuildings, buildingsOfBlock, CENTRE_LOT, ownedBuildings, teamsOf } from '../src/sim/world';

const emptyWeapons = (): Record<WeaponId, number> => ({
  explosives: 0,
  pistol: 0,
  shotgun: 0,
  rifle: 0,
  tommy: 0,
  twinPistols: 0,
});

const emptyVehicles = (): Record<VehicleId, number> => ({
  truck: 0,
  coupe: 0,
  speedster: 0,
  panelVan: 0,
  touringSedan: 0,
  armoredLimo: 0,
});

const makeProtection = (gangId: number, weekly: number, collectedWeek: number): Protection => ({
  gangId,
  weekly,
  base: weekly,
  grievance: 0,
  refusing: false,
  collectedWeek,
});

function clearCrewOrders(sim: Sim, gangId: number): void {
  const w = sim.world;
  const gang = w.gangs[gangId];
  for (const t of teamsOf(w, gang)) {
    for (const oid of [...t.orderIds]) cancelOrder(w, oid);
    t.orderIds = [];
    t.timeUsed = 0;
  }
}

function makeAllRivalsPeaceful(sim: Sim): void {
  const w = sim.world;
  const gangs = Object.values(w.gangs);
  for (const a of gangs) {
    for (const b of gangs) {
      if (a.id === b.id) continue;
      setDiplomacy(w, a.id, b.id, 'peace');
    }
  }
}

describe('SyndicateCFO & Multi-Step VenturePlanner', () => {
  it('locks in-flight order cash against double-spending and never fire-sales premises, crew weapons, or the sole car on weekday mornings', () => {
    const sim = new Sim({
      ...defaultGameOptions(),
      seed: 1931,
      citySize: 10,
      startHoods: 5,
      startBusinesses: 3,
      continuousTime: true,
    });
    sim.launchWeek();
    makeAllRivalsPeaceful(sim);
    const w = sim.world;
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer && !g.eliminated)!;
    clearCrewOrders(sim, rival.id);

    const team = w.teams[rival.teamIds[0]];
    team.weapons = { ...emptyWeapons(), pistol: 2 };
    rival.weapons = emptyWeapons();
    rival.vehicles = emptyVehicles();
    team.vehicles = { ...emptyVehicles(), panelVan: 1 };

    // Pick a scouted purchasable shop near rival's territory and issue `buyPremises`.
    const hq = ownedBuildings(w, rival.id).find((b) => b.isHQ)!;
    const hqBlk = w.blocks[hq.blockId];
    const targetShop = allBuildings(w).find((b) => {
      const blk = w.blocks[b.blockId];
      return (
        b.ownerGangId == null &&
        b.protection == null &&
        b.cls === 'commercial' &&
        w.lots[b.lotId].index !== CENTRE_LOT &&
        buildingsOfBlock(w, blk).some((site) =>
          w.lots[site.lotId].index === CENTRE_LOT && site.cls === 'empty' && site.ownerGangId == null
        ) &&
        Math.abs(blk.gx - hqBlk.gx) + Math.abs(blk.gy - hqBlk.gy) <= 2
      );
    })!;
    targetShop.knowledge[rival.id] = 3;

    const ask = premisesAskingPrice(w, targetShop);
    rival.cash = ask + 1400; // Well below legacy `wageBill * 2 + 500` panic threshold once committed!

    const issued = issueOrder(w, rival.id, {
      teamId: team.id,
      type: 'buyPremises',
      buildingIds: [targetShop.id],
      opts: { manpower: 2 },
    });
    expect(issued.ok).toBe(true);

    // Committed escrow matches the asking price while the crew travels.
    expect(committedOrderCash(w, rival)).toBe(ask);
    const snap = evaluateGangFinances(w, rival);
    expect(snap.committedCash).toBe(ask);
    expect(snap.availableLiquidCash).toBe(1400);
    expect(snap.mobileCrews).toBeGreaterThan(0);

    const ownedBefore = ownedBuildings(w, rival.id).map((b) => b.id).sort((a, b) => a - b);
    const crewPistolsBefore = team.weapons.pistol ?? 0;

    // Advance to Tuesday 06:00 (weekday morning) and run `planGang`.
    w.minute = FULL_DAY_MINUTES + 360;
    planGang(w, sim.rng, rival);

    // 1. Committed cash was NOT spent by `manageStaff`, `manageSpecialists`, or `manageEquipment`.
    expect(rival.cash).toBeGreaterThanOrEqual(ask);
    // 2. Weekday morning `rebalanceSolvency` did NOT fire-sale any owned building, active crew weapon, or sole car!
    expect(ownedBuildings(w, rival.id).map((b) => b.id).sort((a, b) => a - b)).toEqual(ownedBefore);
    expect(team.weapons.pistol ?? 0).toBe(crewPistolsBefore);
    expect((team.vehicles.panelVan ?? 0) + (rival.vehicles.panelVan ?? 0)).toBe(1);

    const centre = buildingsOfBlock(w, w.blocks[targetShop.blockId]).find((site) =>
      w.lots[site.lotId].index === CENTRE_LOT
    )!;
    rival.activeVenture = {
      targetTypeId: 'casino', stage: 'acquireFront', targetCash: 0,
      blockId: targetShop.blockId, frontBuildingId: targetShop.id, centreBuildingId: centre.id,
      startedAt: campaignMinute(w),
    };
    const fitOut = BUILDING_BY_ID.casino.cost;
    const remainingAfterFront = premisesAskingPrice(w, centre) + fitOut;
    const operatingReserve = evaluateGangFinances(w, rival).operatingReserve;
    rival.cash = operatingReserve + ask + remainingAfterFront + 500;
    const funded = evaluateGangFinances(w, rival);
    expect(funded.ventureTarget).toBe(ask + remainingAfterFront);
    expect(funded.ventureSavings).toBe(remainingAfterFront);
    expect(funded.discretionaryCash).toBeLessThanOrEqual(500);

    rival.doctrine = 'syndicate';
    rival.activeVenture.targetTypeId = 'whorehouse';
    expect(evaluateGangFinances(w, rival).ventureTarget).toBe(
      ask + remainingAfterFront + BUILDING_BY_ID.whorehouse.cost
    );
  });

  it('keeps legal commerce running under layLow and assigns an active manager immediately on newly opened AI businesses', () => {
    const sim = new Sim({
      ...defaultGameOptions(),
      seed: 1932,
      citySize: 10,
      startHoods: 6,
      startBusinesses: 3,
      continuousTime: true,
    });
    sim.launchWeek();
    makeAllRivalsPeaceful(sim);
    const w = sim.world;
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer && !g.eliminated)!;
    rival.doctrine = 'bootlegger';
    rival.cash = 22_000;
    clearCrewOrders(sim, rival.id);

    // Force `layLow` active for the next 4 hours.
    const now = campaignMinute(w);
    rival.aiGoal = { kind: 'layLow', chosenAt: now, until: now + 240 };

    // 1. Unstaff an existing trading front (`managerId = null`) -> `planIdleCrews` must still dispatch `runBusiness` (`manpower: 2`) under `layLow`!
    const hq = ownedBuildings(w, rival.id).find((b) => b.isHQ)!;
    const hqBlk = w.blocks[hq.blockId];
    let existingFront = ownedBuildings(w, rival.id).find((b) => !b.isHQ && b.cls !== 'illegal' && b.cls !== 'empty');
    if (!existingFront) {
      existingFront =
        allBuildings(w).find(
          (b) => !b.isHQ && b.ownerGangId == null && b.cls === 'commercial' && b.state === 'trading' && b.blockId === hq.blockId,
        ) ??
        allBuildings(w).find(
          (b) =>
            !b.isHQ &&
            b.ownerGangId == null &&
            b.cls === 'commercial' &&
            b.state === 'trading' &&
            Math.abs(w.blocks[b.blockId].gx - hqBlk.gx) + Math.abs(w.blocks[b.blockId].gy - hqBlk.gy) <= 1,
        )!;
      existingFront.typeId = 'perfumeShop';
      existingFront.ownerGangId = rival.id;
      existingFront.ownerPersonId = null;
      existingFront.protection = null;
      existingFront.knowledge[rival.id] = 4;
    }
    if (existingFront.managerId != null) {
      const oldMgr = w.people[existingFront.managerId];
      if (oldMgr) {
        oldMgr.buildingId = null;
        if (!rival.poolIds.includes(oldMgr.id)) rival.poolIds.push(oldMgr.id);
      }
      existingFront.managerId = null;
    }

    planIdleCrews(w, rival, false, sim.rng);
    const runOrder = teamsOf(w, rival)
      .flatMap((t) => t.orderIds.map((id) => w.orders[id]))
      .find((o) => o?.type === 'runBusiness');
    expect(runOrder).toBeDefined();
    expect(runOrder?.targetBuildingIds).toEqual([existingFront.id]);

    // Step until `runBusiness` finishes and verify `existingFront.managerId` is staffed!
    for (let i = 0; i < 320 && (existingFront.managerId == null || w.orders[runOrder!.id]?.state !== 'done'); i++) {
      sim.advance(1, 1);
    }
    expect(existingFront.managerId).not.toBeNull();
    expect(w.people[existingFront.managerId!]?.status).toBe('active');

    // 2. Keep `layLow` active and verify `buyPremises` -> `setUpBusiness` completes under `layLow` with an active `managerId != null`!
    clearCrewOrders(sim, rival.id);
    // Scout nearby fronts too in case starting fronts lack cover >= 0.45 for speakeasy.
    for (const blk of w.blocks) {
      if (Math.abs(blk.gx - hqBlk.gx) + Math.abs(blk.gy - hqBlk.gy) <= 3) {
        for (const b of buildingsOfBlock(w, blk)) {
          if (b.cls !== 'illegal') b.knowledge[rival.id] = Math.max(b.knowledge[rival.id] ?? 0, 3);
        }
      }
    }
    rival.aiGoal = { kind: 'layLow', chosenAt: campaignMinute(w), until: campaignMinute(w) + 2000 };

    planIdleCrews(w, rival, false, sim.rng);
    const ventureOrder1 = teamsOf(w, rival)
      .flatMap((t) => t.orderIds.map((id) => w.orders[id]))
      .find((o) => o?.type === 'buyPremises' || o?.type === 'setUpBusiness');
    expect(['buyPremises', 'setUpBusiness']).toContain(ventureOrder1?.type);

    for (let step = 0; step < 90; step++) {
      rival.aiGoal = { kind: 'layLow', chosenAt: campaignMinute(w), until: campaignMinute(w) + 2000 };
      planIdleCrews(w, rival, false, sim.rng);
      sim.advance(25, 1);
      const speakeasy = ownedBuildings(w, rival.id).find((b) => b.typeId === 'speakeasy' && b.state === 'trading');
      if (speakeasy) break;
    }

    const openedSpeakeasy = ownedBuildings(w, rival.id).find((b) => b.typeId === 'speakeasy');
    expect(openedSpeakeasy).toBeDefined();
    expect(openedSpeakeasy?.state).toBe('trading');
    expect(openedSpeakeasy?.managerId).not.toBeNull();
    expect(w.people[openedSpeakeasy!.managerId!]?.status).toBe('active');

    // 3. Also verify `collectProtection` still dispatches under `layLow` when no venture is funded.
    clearCrewOrders(sim, rival.id);
    rival.cash = 900; // Below venture target so crew picks street work under `layLow`
    const shopForRacket = allBuildings(w).find(
      (b) => b.ownerGangId == null && b.cls === 'commercial' && b.state === 'trading' && w.lots[b.lotId].index !== CENTRE_LOT,
    )!;
    shopForRacket.protection = makeProtection(rival.id, 180, w.week - 1);
    shopForRacket.knowledge[rival.id] = 3;
    rival.aiGoal = { kind: 'layLow', chosenAt: campaignMinute(w), until: campaignMinute(w) + 240 };

    planIdleCrews(w, rival, false, sim.rng);
    const collectOrder = teamsOf(w, rival)
      .flatMap((t) => t.orderIds.map((id) => w.orders[id]))
      .find((o) => o?.type === 'collectProtection');
    expect(collectOrder).toBeDefined();
  });

  it('executes multi-step Bootlegger (Speakeasy -> Moonshine Still) and Syndicate (Vice -> Whorehouse -> Casino) roadmaps with valid saves', () => {
    const sim = new Sim({
      ...defaultGameOptions(),
      seed: 1933,
      citySize: 12,
      startHoods: 8,
      startBusinesses: 3,
      continuousTime: true,
    });
    sim.launchWeek();
    makeAllRivalsPeaceful(sim);
    const w = sim.world;
    const rivals = Object.values(w.gangs).filter((g) => !g.isPlayer && !g.eliminated);
    const bootlegger = rivals[0];
    const syndicate = rivals[1];
    bootlegger.doctrine = 'bootlegger';
    syndicate.doctrine = 'syndicate';
    delete bootlegger.activeVenture;
    delete syndicate.activeVenture;

    // Scout nearby commercial/industrial blocks as completed `explore` orders would and fund both gangs.
    for (const gang of [bootlegger, syndicate]) {
      gang.cash = 85_000;
      clearCrewOrders(sim, gang.id);
      const hq = ownedBuildings(w, gang.id).find((b) => b.isHQ)!;
      const hqBlk = w.blocks[hq.blockId];
      for (const blk of w.blocks) {
        if (Math.abs(blk.gx - hqBlk.gx) + Math.abs(blk.gy - hqBlk.gy) <= 4) {
          for (const b of buildingsOfBlock(w, blk)) {
            if (b.cls !== 'illegal') b.knowledge[gang.id] = Math.max(b.knowledge[gang.id] ?? 0, 3);
          }
        }
      }
    }

    // Verify Roadmap Step 1 selection before stepping:
    expect(selectDoctrineVenture(w, bootlegger)?.targetTypeId).toBe('speakeasy');
    expect(['bookmaker', 'gamblingDen', 'loanShark']).toContain(selectDoctrineVenture(w, syndicate)?.targetTypeId);

    // Step live simulation so both gangs execute their multi-step venture chains.
    for (let step = 0; step < 190; step++) {
      if (step % 15 === 0) {
        planGang(w, sim.rng, bootlegger);
        planGang(w, sim.rng, syndicate);
      }
      planIdleCrews(w, bootlegger, false, sim.rng);
      planIdleCrews(w, syndicate, false, sim.rng);
      sim.advance(25, 1);

      const bootTypes = new Set(ownedBuildings(w, bootlegger.id).filter((b) => b.state === 'trading').map((b) => b.typeId));
      const syndTypes = new Set(ownedBuildings(w, syndicate.id).filter((b) => b.state === 'trading').map((b) => b.typeId));
      const bootDone = bootTypes.has('speakeasy') && (bootTypes.has('moonshineStill') || bootTypes.has('brewery'));
      const syndDone =
        ['bookmaker', 'gamblingDen', 'loanShark'].some((t) => syndTypes.has(t)) &&
        syndTypes.has('whorehouse') &&
        syndTypes.has('casino');
      if (bootDone && syndDone) break;
    }

    const bootOwned = ownedBuildings(w, bootlegger.id);
    const syndOwned = ownedBuildings(w, syndicate.id);

    const bootSpeakeasy = bootOwned.find((b) => b.typeId === 'speakeasy' && b.state === 'trading');
    const bootProducer = bootOwned.find(
      (b) => (b.typeId === 'moonshineStill' || b.typeId === 'brewery') && b.state === 'trading',
    );
    expect(bootSpeakeasy).toBeDefined();
    expect(bootProducer).toBeDefined();
    expect(bootSpeakeasy?.managerId).not.toBeNull();
    expect(bootProducer?.managerId).not.toBeNull();

    expect(syndOwned.some((b) => ['bookmaker', 'gamblingDen', 'loanShark'].includes(b.typeId) && b.state === 'trading')).toBe(true);
    expect(syndOwned.some((b) => b.typeId === 'whorehouse' && b.state === 'trading')).toBe(true);
    expect(syndOwned.some((b) => b.typeId === 'casino' && b.state === 'trading')).toBe(true);

    // Verify save schema & `Sim.fromSave` round-trip with active ventures & `BUILDING_BY_ID` references.
    w.rngState = sim.rng.state;
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
    const restored = Sim.fromSave(structuredClone(w));
    expect(ownedBuildings(restored.world, bootlegger.id).some((b) => b.typeId === 'speakeasy')).toBe(true);
    expect(ownedBuildings(restored.world, syndicate.id).some((b) => b.typeId === 'casino')).toBe(true);

    // Also verify `sellBuilding` and `shutdownBuilding` clean up `activeVenture` building references cleanly.
    const extraFront = ownedBuildings(w, bootlegger.id).find(
      (b) => !b.isHQ && b.hidesId == null && b.cls !== 'empty' && b.cls !== 'illegal',
    );
    if (extraFront) {
      bootlegger.activeVenture = {
        targetTypeId: 'speakeasy',
        stage: 'acquireCentreLot',
        blockId: extraFront.blockId,
        frontBuildingId: extraFront.id,
        targetCash: BUILDING_BY_ID.speakeasy.cost,
        startedAt: campaignMinute(w),
      };
      expect(sellBuilding(w, bootlegger.id, extraFront.id).ok).toBe(true);
      expect(bootlegger.activeVenture).toBeUndefined();
    }
    bootlegger.activeVenture = {
      targetTypeId: 'speakeasy',
      stage: 'setupIllicit',
      blockId: bootSpeakeasy!.blockId,
      centreBuildingId: bootSpeakeasy!.id,
      targetCash: BUILDING_BY_ID.speakeasy.cost,
      startedAt: campaignMinute(w),
    };
    expect(shutdownBuilding(w, bootlegger.id, bootSpeakeasy!.id).ok).toBe(true);
    expect(bootlegger.activeVenture).toBeUndefined();
    w.rngState = sim.rng.state;
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
  });

  it('releases neglected protection rackets after 3 uncollected Sundays and cleanly collapses irreparably insolvent crewless AI gangs', () => {
    const sim = new Sim({
      ...defaultGameOptions(),
      seed: 1934,
      citySize: 10,
      continuousTime: true,
    });
    sim.launchWeek();
    makeAllRivalsPeaceful(sim);
    const w = sim.world;
    const [racketGang, doomedGang] = Object.values(w.gangs).filter((g) => !g.isPlayer && !g.eliminated);

    // 1. Racket Decay: set up one collected shop and one neglected shop for `racketGang`.
    const candidateShops = allBuildings(w).filter(
      (b) => b.ownerGangId == null && b.cls === 'commercial' && b.state === 'trading' && w.lots[b.lotId].index !== CENTRE_LOT,
    );
    const collectedShop = candidateShops[0];
    const neglectedShop = candidateShops[1];
    collectedShop.protection = makeProtection(racketGang.id, 160, w.week);
    neglectedShop.protection = makeProtection(racketGang.id, 160, w.week - 1);

    // Sunday 1: neglected = 1 week
    weeklyEconomy(w, sim.rng);
    expect(collectedShop.protection?.gangId).toBe(racketGang.id);
    expect(neglectedShop.protection?.gangId).toBe(racketGang.id);
    expect(neglectedShop.uncollectedWeeks).toBe(1);

    // Sunday 2: mark `collectedShop` collected for current week; neglected = 2 weeks
    w.week++;
    collectedShop.protection!.collectedWeek = w.week;
    weeklyEconomy(w, sim.rng);
    expect(collectedShop.protection?.gangId).toBe(racketGang.id);
    expect(neglectedShop.protection?.gangId).toBe(racketGang.id);
    expect(neglectedShop.uncollectedWeeks).toBe(2);

    // Sunday 3: neglected = 3 consecutive weeks -> protection drops to `null`!
    w.week++;
    collectedShop.protection!.collectedWeek = w.week;
    weeklyEconomy(w, sim.rng);
    expect(collectedShop.protection?.gangId).toBe(racketGang.id);
    expect(neglectedShop.protection).toBeNull();
    expect(neglectedShop.uncollectedWeeks ?? 0).toBe(0);

    // 2. Irreparable Insolvency Collapse: strip `doomedGang` to smashed HQ-only, $0 cash, 0 crews, 0 pool, 0 liquidatable assets, 0 recruits.
    clearCrewOrders(sim, doomedGang.id);
    for (const b of [...ownedBuildings(w, doomedGang.id)]) {
      if (b.isHQ) {
        if (b.managerId != null) {
          const mgr = w.people[b.managerId];
          b.managerId = null;
          if (mgr) {
            mgr.buildingId = null;
            sackPerson(w, doomedGang.id, mgr.id);
          }
        }
        damageBuilding(w, b, 1500);
      } else {
        sellBuilding(w, doomedGang.id, b.id);
      }
    }
    for (const tid of [...doomedGang.teamIds]) {
      const t = w.teams[tid];
      if (!t) continue;
      for (const mid of [...t.memberIds]) sackPerson(w, doomedGang.id, mid);
      const lt = w.people[t.lieutenantId];
      if (lt) {
        lt.gangId = null;
        lt.role = 'hood';
      }
      delete w.teams[tid];
    }
    doomedGang.teamIds = [];
    for (const pid of [...doomedGang.poolIds]) sackPerson(w, doomedGang.id, pid);
    doomedGang.poolIds = [];
    doomedGang.recruitIds = [];
    doomedGang.weapons = emptyWeapons();
    doomedGang.vehicles = emptyVehicles();
    doomedGang.cash = 0;

    // Give `doomedGang` an uncollected protected shop so we can verify holdings release on collapse.
    const doomedRacket = candidateShops[2];
    doomedRacket.protection = makeProtection(doomedGang.id, 150, w.week - 1);

    // Jump right before Sunday 1 midnight rollover and step across settlement.
    w.minute = 7 * FULL_DAY_MINUTES - 2;
    sim.advance(5, 1);
    expect(doomedGang.eliminated).toBe(false);
    expect(doomedGang.insolventWeeks).toBe(1);

    // Keep `doomedGang` empty of recruits/assets and cross Sunday 2 midnight rollover -> clean insolvency collapse!
    doomedGang.recruitIds = [];
    doomedGang.cash = 0;
    w.minute = 7 * FULL_DAY_MINUTES - 2;
    sim.advance(5, 1);

    expect(doomedGang.eliminated).toBe(true);
    expect(doomedRacket.protection).toBeNull();
    expect(w.news.some((n) => n.headline === 'SYNDICATE FOLDS IN INSOLVENCY')).toBe(true);
    w.rngState = sim.rng.state;
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
    expect(() => Sim.fromSave(structuredClone(w))).not.toThrow();
  });

  it('ratchets ventureEscrow >= 80% across repeated daily planGang calls with discretionary temptations and saves past $8,500 for a speakeasy', () => {
    const sim = new Sim({
      ...defaultGameOptions(),
      seed: 1935,
      citySize: 10,
      startHoods: 6,
      startBusinesses: 3,
      continuousTime: true,
    });
    sim.launchWeek();
    makeAllRivalsPeaceful(sim);
    const w = sim.world;
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer && !g.eliminated)!;
    rival.doctrine = 'bootlegger';
    delete rival.activeVenture;
    rival.ventureEscrow = 0;
    rival.weeklyDiscretionarySpent = 0;
    clearCrewOrders(sim, rival.id);

    // Give `rival` an owned `cafe` front + owned `emptyLand` centre lot on a nearby block so `activeVenture` is `setupIllicit` ('speakeasy', $8,000).
    const hq = ownedBuildings(w, rival.id).find((b) => b.isHQ)!;
    const hqBlk = w.blocks[hq.blockId];
    const front = allBuildings(w).find((b) => {
      const blk = w.blocks[b.blockId];
      const centreLotId = blk.lotIds.find((lid) => w.lots[lid].index === CENTRE_LOT);
      const centreBld = centreLotId != null ? w.buildings[w.lots[centreLotId].buildingId] : undefined;
      return (
        b.ownerGangId == null &&
        b.cls === 'commercial' &&
        w.lots[b.lotId].index !== CENTRE_LOT &&
        !!centreBld &&
        centreBld.cls === 'empty' &&
        centreBld.ownerGangId == null &&
        Math.abs(blk.gx - hqBlk.gx) + Math.abs(blk.gy - hqBlk.gy) <= 2
      );
    })!;
    front.ownerGangId = rival.id;
    front.typeId = 'cafe';
    front.cls = 'commercial';
    front.state = 'trading';
    front.knowledge[rival.id] = 4;
    const freePoolOrCrewHood = rival.poolIds[0] ?? w.teams[rival.teamIds[0]].memberIds.pop()!;
    rival.poolIds = rival.poolIds.filter((id) => id !== freePoolOrCrewHood);
    w.people[freePoolOrCrewHood].teamId = null;
    w.people[freePoolOrCrewHood].buildingId = front.id;
    front.managerId = freePoolOrCrewHood;
    const blk = w.blocks[front.blockId];
    const centreLotId = blk.lotIds.find((lid) => w.lots[lid].index === CENTRE_LOT)!;
    const centre = w.buildings[w.lots[centreLotId].buildingId];
    centre.typeId = 'emptyLand';
    centre.cls = 'empty';
    centre.state = 'empty';
    centre.ownerGangId = rival.id;

    // Create maximum daily discretionary temptations: unarmed crew, idle lawyer, hostile Mayor/Chief, un-bribed beat cops, eager recruits!
    const team = w.teams[rival.teamIds[0]];
    team.weapons = emptyWeapons();
    rival.weapons = emptyWeapons();
    rival.vehicles = emptyVehicles();
    team.vehicles = { ...emptyVehicles(), coupe: 1 };
    const freeLawyer = Object.values(w.people).find((p) => p.gangId == null && p.role === 'lawyer' && p.status === 'active');
    if (freeLawyer) hireRecruit(w, rival.id, freeLawyer.id, 'pool');
    if (w.people[w.mayorId]) w.people[w.mayorId].opinion[rival.id] = -20;
    if (w.people[w.policeChiefId]) w.people[w.policeChiefId].opinion[rival.id] = -20;

    // Keep the crew temporarily occupied on a patrol order during the savings phase so we test pure multi-day `planGang` accumulation!
    const holdOrder = issueOrder(w, rival.id, {
      teamId: team.id,
      type: 'patrol',
      blockIds: [front.blockId],
      opts: { manpower: 1 },
    });
    expect(holdOrder.ok).toBe(true);

    rival.cash = 3600;
    let peakFreeCash = 0;
    let prevEscrow = 0;

    // Simulate 8 daily morning `planGang` calls with +$950/day street income (~$6,650/wk gross).
    for (let d = 0; d < 8; d++) {
      w.minute = ((d % 6) * FULL_DAY_MINUTES) + 360;
      receiveCash(w, rival, 'protection', 950);

      const preSnap = evaluateGangFinances(w, rival);
      peakFreeCash = Math.max(peakFreeCash, preSnap.freeCashAboveReserve);
      const expectedDayEscrow = preSnap.ventureEscrow;

      planGang(w, sim.rng, rival);

      expect(w.gangs[rival.id].activeVenture?.targetTypeId).toBe('speakeasy');
      expect(w.gangs[rival.id].activeVenture?.stage).toBe('setupIllicit');

      const expectedFloor = Math.min(8000, Math.floor(peakFreeCash * 0.8));
      expect(rival.ventureEscrow ?? 0).toBe(expectedDayEscrow);
      expect(rival.ventureEscrow ?? 0).toBeGreaterThanOrEqual(prevEscrow);
      expect(rival.ventureEscrow ?? 0).toBeGreaterThanOrEqual(expectedFloor);
      prevEscrow = rival.ventureEscrow ?? 0;
    }

    // Despite 8 consecutive days of guns/bribe/cop/recruit temptations, cash cleanly crosses > $8,500!
    expect(rival.cash).toBeGreaterThan(8500);
    expect(rival.ventureEscrow).toBe(8000);

    // Free the crew and verify `planIdleCrews` immediately dispatches `setUpBusiness` ('speakeasy') and releases escrow on spend!
    clearCrewOrders(sim, rival.id);
    planIdleCrews(w, rival, false, sim.rng);
    const setupOrder = team.orderIds.map((id) => w.orders[id]).find((o) => o?.type === 'setUpBusiness');
    expect(setupOrder?.opts.businessTypeId).toBe('speakeasy');

    w.rngState = sim.rng.state;
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
    expect(() => Sim.fromSave(structuredClone(w))).not.toThrow();
  });
});
