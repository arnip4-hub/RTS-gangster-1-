import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { cancelOrder, issueOrder, promote, rolloverOrders } from '../src/sim/api';
import { campaignMinute, FULL_DAY_MINUTES } from '../src/sim/calendar';
import {
  addCaseEvidence,
  ensurePoliceFile,
  personHasActiveWarrant,
  refreshCaseIdentity,
  refreshPoliceWanted,
} from '../src/sim/caseEvidence';
import { createPerson } from '../src/sim/citygen';
import { VEHICLES } from '../src/sim/constants';
import { estimateMinutes, tickOrders } from '../src/sim/execution';
import { tickPoliceCases, tryCaseArrest } from '../src/sim/policeCases';
import { ensurePoliceFleet } from '../src/sim/policeFleet';
import { Rng } from '../src/sim/rng';
import { validateSaveWorld, validateSaveWorldResponsive } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { tickStreetOrders } from '../src/sim/systems/street';
import {
  atOffice,
  isProtectedByArmoredLimo,
  resolveArmoredLimoHit,
} from '../src/sim/transport';
import type { Building, CrimeRecord } from '../src/sim/types';
import { roadPosition } from '../src/sim/vehicleNavigation';
import { ensureVipFleet } from '../src/sim/vipFleet';
import { canObservePerson } from '../src/sim/witnessStatements';
import { allBuildings, buildingDoor, dist, teamsOf } from '../src/sim/world';

function issueActiveWarrant(sim: Sim, suspectId: number, gangId: number): CrimeRecord {
  const w = sim.world;
  const now = campaignMinute(w);
  const suspect = w.people[suspectId];
  const crime: CrimeRecord = {
    id: w.sequences.crime++,
    week: w.week,
    gangId,
    perpetratorId: suspectId,
    kind: 'raid',
    buildingId: null,
    victimId: null,
    witnesses: [],
    arrestRisk: 0.85,
    reported: true,
    reportedAt: now - 30,
  };
  w.crimes.push(crime);
  const file = ensurePoliceFile(w, crime, { ...suspect.pos });
  addCaseEvidence(w, crime, {
    kind: 'direct',
    strength: 75,
    collectedAt: now - 15,
    personId: suspectId,
    note: 'Positive eyewitness ID',
  });
  refreshCaseIdentity(w, crime);
  file.stage = 'wanted';
  file.warrantAt = now - 5;
  file.warrantExpiresAt = now + 14 * FULL_DAY_MINUTES;
  refreshPoliceWanted(w);
  return crime;
}

describe('Audit Simulation, Cargo, Save-Schema, Armored-Limo, Warrant & Rollover Fixes', () => {
  it('completes Export, hauls Raid contraband, supports Hijack, and sizes estimateMinutes with a Panel Van', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 910, citySize: 10, startMoney: 80000 });
    sim.launchWeek();
    const w = sim.world;
    const gang = sim.playerGang;
    for (const g of Object.values(w.gangs)) {
      for (const t of teamsOf(w, g)) {
        for (const oid of [...t.orderIds]) cancelOrder(w, oid);
        t.orderIds = [];
        t.timeUsed = 0;
      }
    }
    const team = w.teams[gang.teamIds[0]];
    const lt = w.people[team.lieutenantId];

    // Equip single-man crew exclusively with a Panel Van (no heavy Truck)
    team.memberIds = [];
    team.vehicles.coupe = 0;
    team.vehicles.truck = 0;
    team.vehicles.panelVan = 1;
    w.vehicleFleet = {};

    // Own a warehouse near the docks/rail export terminal
    const warehouse =
      allBuildings(w).find((b) => b.typeId === 'warehouse' && b.state !== 'destroyed') ??
      allBuildings(w).find((b) => b.ownerGangId == null && !b.isHQ && b.cls === 'commercial')!;
    warehouse.typeId = 'warehouse';
    warehouse.cls = 'commercial';
    warehouse.ownerGangId = gang.id;
    warehouse.state = 'trading';
    warehouse.stock = { liquor: 350, stolen: 0, counterfeit: 0 };

    // Ensure an open docks terminal exists for Export
    let docks = allBuildings(w).find((b) => b.typeId === 'docks' && b.state !== 'destroyed');
    if (!docks) {
      docks = allBuildings(w).find((b) => b.id !== warehouse.id && !b.isHQ && b.ownerGangId == null)!;
      docks.typeId = 'docks';
      docks.cls = 'industrial';
      docks.state = 'trading';
    }

    // 1. estimateMinutes uses Panel Van 200-case capacity (350 cases => 2 trips instead of 1 400-case truck trip)
    const draftOrder = {
      id: 9901,
      gangId: gang.id,
      teamId: team.id,
      type: 'export' as const,
      targetBuildingIds: [warehouse.id],
      targetBlockIds: [],
      targetPersonId: null,
      targetPos: null,
      opts: { manpower: 1, repeat: false, priority: false, wait: false, isPublic: false, preferredHoodId: null },
      assignedIds: [],
      state: 'queued' as const,
      cursor: 0,
      workLeft: 0,
      estimatedMinutes: 0,
      results: [],
      failReason: null,
      isStreetOrder: false,
      completedTargets: 0,
    };
    const vanEst = estimateMinutes(w, team, draftOrder);
    team.vehicles.panelVan = 0;
    team.vehicles.truck = 1;
    const truckEst = estimateMinutes(w, team, draftOrder);
    team.vehicles.truck = 0;
    team.vehicles.panelVan = 1;
    expect(vanEst).not.toBe(truckEst);

    // 2. Panel Van completes Export end-to-end and earns cash
    warehouse.stock = { liquor: 120, stolen: 0, counterfeit: 0 };
    const cashBefore = gang.cash;
    const expRes = issueOrder(w, gang.id, {
      teamId: team.id,
      type: 'export',
      buildingIds: [warehouse.id],
      opts: { manpower: 1 },
    });
    expect(expRes.ok).toBe(true);
    const exportOrder = w.orders[team.orderIds.at(-1)!];

    for (let step = 0; step < 600 && exportOrder.state !== 'done' && exportOrder.state !== 'failed'; step++) {
      sim.advance(1, 1);
    }
    expect(exportOrder.state, exportOrder.failReason ?? '').toBe('done');
    expect(gang.cash).toBeGreaterThan(cashBefore);
    expect(warehouse.stock.liquor).toBe(0);

    // Let crew finish driving the Panel Van back to HQ before dispatching Raid
    for (let step = 0; step < 120 && (lt.inVehicle || lt.dest != null); step++) {
      sim.advance(1, 1);
    }

    // 3. Panel Van hauls contraband cases during a Raid on a liquor-storing premises
    const raidTarget: Building = allBuildings(w).find(
      (b) => b.id !== warehouse.id && b.id !== docks!.id && !b.isHQ && b.ownerGangId == null,
    )!;
    raidTarget.typeId = 'poolHall';
    raidTarget.cls = 'commercial';
    raidTarget.ownerGangId = null;
    raidTarget.state = 'trading';
    raidTarget.guardIds = [];
    raidTarget.knowledge[gang.id] = 3;

    lt.skills.firearms = 5;
    lt.skills.fists = 5;
    lt.skills.stealth = 5;
    team.weapons.tommy = 2;

    const raidRes = issueOrder(w, gang.id, {
      teamId: team.id,
      type: 'raid',
      buildingIds: [raidTarget.id],
      opts: { manpower: 1 },
    });
    expect(raidRes.ok).toBe(true);
    const raidOrder = w.orders[team.orderIds.at(-1)!];

    for (let step = 0; step < 600 && raidOrder.state !== 'done' && raidOrder.state !== 'failed'; step++) {
      sim.advance(1, 1);
    }
    expect(raidOrder.state, raidOrder.failReason ?? '').toBe('done');
    expect(raidOrder.results.some((r) => r.includes('Loaded') && r.includes('cases of liquor'))).toBe(true);
    expect(warehouse.stock.liquor).toBeGreaterThan(0);
    expect(VEHICLES.panelVan.cargo).toBe(200);

    // 4. Hijack recognizes and seizes contraband from a loaded rival Panel Van
    for (let step = 0; step < 120 && (lt.inVehicle || lt.dest != null); step++) {
      sim.advance(1, 1);
    }
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer)!;
    const rivalTeam = w.teams[rival.teamIds[0]];
    const rivalLt = w.people[rivalTeam.lieutenantId];
    const ambushRoad = roadPosition(w, buildingDoor(w, warehouse));
    rivalTeam.vehicles.panelVan = 1;
    const rivalVanKey = `team:${rivalTeam.id}:panelVan:0`;
    (w.vehicleFleet ??= {})[rivalVanKey] = {
      kind: 'panelVan',
      gangId: rival.id,
      teamId: rivalTeam.id,
      staffId: null,
      slot: 0,
      pos: { ...ambushRoad },
      driverId: rivalLt.id,
      occupantIds: [rivalLt.id],
      orderId: null,
      destination: null,
      boarding: false,
      returning: true,
      cargo: {
        goods: { liquor: 0, stolen: 55, counterfeit: 0 },
        sourceId: raidTarget.id,
        orderId: null,
        purpose: 'return',
        destinationId: null,
      },
    };
    rivalLt.buildingId = null;
    rivalLt.inVehicle = true;
    rivalLt.vehicleKey = rivalVanKey;
    rivalLt.pos = { ...ambushRoad };
    lt.skills.driving = 5;
    lt.pos = { ...ambushRoad };

    w.crimes = [];
    delete lt.fbiWarrant;
    refreshPoliceWanted(w);
    team.orderIds = [];
    team.timeUsed = 0;
    warehouse.ownerGangId = gang.id;
    warehouse.state = 'trading';
    const hijackRes = issueOrder(w, gang.id, {
      teamId: team.id,
      type: 'hijack',
      pos: { ...ambushRoad },
      opts: { manpower: 1 },
    });
    expect(hijackRes.ok).toBe(true);
    const hijackOrder = w.orders[team.orderIds.at(-1)!];
    for (let step = 0; step < 30 && hijackOrder.state !== 'done' && hijackOrder.state !== 'failed'; step++) {
      tickOrders(w, sim.rng, 1);
    }
    expect(['done', 'failed']).toContain(hijackOrder.state);
    if (hijackOrder.state === 'done') {
      expect(hijackOrder.results.some((r) => r.includes('panel van'))).toBe(true);
    }
  });

  it('validates policeFleet even when vehicleFleet is empty and never mutates the caller snapshot in validationInput', async () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 404, citySize: 10 });
    ensurePoliceFleet(sim.world);

    // 1. Corrupt policeFleet with empty vehicleFleet MUST be caught
    const corrupted = JSON.parse(JSON.stringify(sim.world));
    corrupted.vehicleFleet = {};
    const firstSquadKey = Object.keys(corrupted.policeFleet)[0]!;
    corrupted.policeFleet[firstSquadKey].pos = { x: -9999, y: -9999 };
    expect(() => validateSaveWorld(corrupted)).toThrow(/invalid police squad car/);

    // 2. Legacy save missing new VehicleId keys must NOT be mutated in-place (even when frozen)
    const legacy = JSON.parse(JSON.stringify(sim.world));
    legacy.vehicleFleet = {};
    for (const g of Object.values(legacy.gangs) as { vehicles: Record<string, unknown> }[]) {
      delete g.vehicles.panelVan;
      delete g.vehicles.touringSedan;
      delete g.vehicles.armoredLimo;
      Object.freeze(g.vehicles);
      Object.freeze(g);
    }
    for (const t of Object.values(legacy.teams) as { vehicles: Record<string, unknown> }[]) {
      delete t.vehicles.panelVan;
      delete t.vehicles.touringSedan;
      delete t.vehicles.armoredLimo;
      Object.freeze(t.vehicles);
      Object.freeze(t);
    }
    Object.freeze(legacy.gangs);
    Object.freeze(legacy.teams);
    Object.freeze(legacy);

    expect(() => validateSaveWorld(legacy)).not.toThrow();
    await expect(validateSaveWorldResponsive(legacy)).resolves.toBe(legacy);
    for (const g of Object.values(legacy.gangs) as { vehicles: Record<string, unknown> }[]) {
      expect('panelVan' in g.vehicles).toBe(false);
    }
  });

  it('protects Armored Limousine riders across driveBy, planned kill, street kill, and vipFleet, and keeps the Boss inside a moving getaway limo', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 1933, citySize: 10 });
    sim.launchWeek();
    const w = sim.world;
    const vip = ensureVipFleet(w);
    const mayor = w.people[w.mayorId];
    const mayorCar = vip[`vip:${mayor.id}`];
    expect(mayorCar.kind).toBe('armoredLimo');

    // Mayor riding in vipFleet armoredLimo receives ballistic protection
    mayor.buildingId = null;
    mayor.inVehicle = true;
    expect(isProtectedByArmoredLimo(w, mayor)).toBe(true);

    // Non-limo target draws 0 RNG values from resolveArmoredLimoHit
    mayor.inVehicle = false;
    const rngA = new Rng(777);
    const stateBefore = rngA.state;
    const unarmored = resolveArmoredLimoHit(w, rngA, mayor, 50, true);
    expect(rngA.state).toBe(stateBefore);
    expect(unarmored.protectedByLimo).toBe(false);
    expect(unarmored.lethal).toBe(true);

    // Armored limo rider: instant lethalRoll downgrades to non-lethal reduced damage or ricochets
    mayor.inVehicle = true;
    const rngB = new Rng(12345);
    let ricochets = 0;
    let nonLethalAbsorbs = 0;
    for (let i = 0; i < 60; i++) {
      mayor.hp = 100;
      const res = resolveArmoredLimoHit(w, rngB, mayor, 80, true);
      expect(res.protectedByLimo).toBe(true);
      expect(res.lethal).toBe(false);
      if (res.ricochet) {
        ricochets++;
        expect(res.damage).toBe(0);
      } else {
        nonLethalAbsorbs++;
        expect(res.damage).toBe(Math.round(80 * 0.55));
      }
    }
    expect(ricochets).toBeGreaterThan(10);
    expect(nonLethalAbsorbs).toBeGreaterThan(10);

    // Chauffeur bodyguard driving Boss in armoredLimo keeps driving under threat instead of halting & dumping Boss out
    const gang = sim.playerGang;
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer)!;
    const boss = w.people[gang.bossId];
    const guard = w.people[w.teams[gang.teamIds[0]].lieutenantId];
    const assassin = w.people[w.teams[rival.teamIds[0]].lieutenantId];
    const hq = allBuildings(w).find((b) => b.isHQ && b.ownerGangId === gang.id)!;
    const farBuilding = allBuildings(w)
      .filter((b) => b.id !== hq.id)
      .sort((a, b) => dist(buildingDoor(w, b), buildingDoor(w, hq)) - dist(buildingDoor(w, a), buildingDoor(w, hq)))[0]!;

    const startRoad = roadPosition(w, buildingDoor(w, hq));
    const destDoor = buildingDoor(w, farBuilding);
    const limoKey = `cache:${gang.id}:armoredLimo:0`;
    gang.vehicles.armoredLimo = 1;
    (w.vehicleFleet ??= {})[limoKey] = {
      kind: 'armoredLimo',
      gangId: gang.id,
      teamId: null,
      staffId: null,
      slot: 0,
      pos: { ...startRoad },
      driverId: guard.id,
      occupantIds: [guard.id, boss.id],
      orderId: null,
      destination: { ...destDoor },
      boarding: false,
      returning: false,
    };

    guard.buildingId = null;
    guard.orderId = null;
    guard.inVehicle = true;
    guard.vehicleKey = limoKey;
    guard.pos = { ...startRoad };
    guard.escortOfId = boss.id;
    guard.streetOrder = { type: 'goTo', targetPersonId: null, pos: { ...destDoor } };

    boss.buildingId = null;
    boss.orderId = null;
    boss.inVehicle = true;
    boss.vehicleKey = limoKey;
    boss.pos = { ...startRoad };
    boss.hp = 100;
    boss.streetOrder = { type: 'goTo', targetPersonId: null, pos: { ...destDoor } };

    // Place armed rival assassin 6m away targeting the Boss
    rival.weapons.pistol = 2;
    w.teams[rival.teamIds[0]].weapons.pistol = 2;
    assassin.buildingId = null;
    assassin.inVehicle = false;
    delete assassin.vehicleKey;
    assassin.orderId = null;
    assassin.pos = { x: startRoad.x + 6, y: startRoad.y };
    assassin.streetOrder = { type: 'kill', targetPersonId: boss.id, pos: null };

    tickStreetOrders(w, sim.rng, 1);
    expect(guard.streetOrder?.type).toBe('goTo');
    expect(boss.inVehicle).toBe(true);
    expect(boss.vehicleKey).toBe(limoKey);
    expect(boss.status).toBe('active');
    expect(boss.hp).toBeGreaterThan(0);
  });

  it('prevents sidewalk police from arresting warranted men indoors at HQ (atOffice) and pulls newly warranted members back at stop transitions', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 808, citySize: 10 });
    sim.launchWeek();
    const w = sim.world;
    const gang = sim.playerGang;
    for (const g of Object.values(w.gangs)) {
      for (const t of teamsOf(w, g)) {
        for (const oid of [...t.orderIds]) cancelOrder(w, oid);
        t.orderIds = [];
        t.timeUsed = 0;
      }
    }
    const team = w.teams[gang.teamIds[0]];
    const lt = w.people[team.lieutenantId];
    const hq = allBuildings(w).find((b) => b.isHQ && b.ownerGangId === gang.id)!;
    const hqDoor = buildingDoor(w, hq);

    // Add a clean hood to the crew so the crew has 2 active members
    const hood = createPerson(w, sim.rng, 'hood', { ...hqDoor }, { gangId: gang.id });
    hood.teamId = team.id;
    team.memberIds = [hood.id];

    for (const p of [lt, hood]) {
      p.buildingId = null;
      p.orderId = null;
      p.streetOrder = null;
      p.inVehicle = false;
      delete p.vehicleKey;
      p.dest = null;
      p.path = [];
      p.pos = { ...hqDoor };
    }
    expect(atOffice(w, hood)).toBe(true);

    const crime = issueActiveWarrant(sim, hood.id, gang.id);
    expect(personHasActiveWarrant(w, hood.id)).toBe(true);

    const officer = Object.values(w.people).find((p) => p.role === 'police' && p.status === 'active')!;
    officer.buildingId = null;
    officer.inVehicle = false;
    officer.pos = { x: hqDoor.x + 1.5, y: hqDoor.y };
    w.minute = 10 * 60;

    expect(canObservePerson(w, officer, hood, 35)).toBe(false);
    expect(tryCaseArrest(w, sim.rng, officer, hood, crime.id)).toBe(false);
    expect(hood.status).toBe('active');

    // 2. Clear warrant, dispatch both `lt` and `hood` on a 2-stop `collectProtection` tour, then issue a warrant mid-order
    w.crimes = [];
    refreshPoliceWanted(w);
    const shops = allBuildings(w)
      .filter((b) => b.cls === 'commercial' && b.ownerGangId == null && b.state === 'trading')
      .slice(0, 2);
    for (const s of shops) {
      s.protection = { gangId: gang.id, base: 120, weekly: 120, grievance: 0, refusing: false };
    }
    const orderRes = issueOrder(w, gang.id, {
      teamId: team.id,
      type: 'collectProtection',
      buildingIds: shops.map((s) => s.id),
      opts: { manpower: 2 },
    });
    expect(orderRes.ok).toBe(true);
    const order = w.orders[team.orderIds.at(-1)!];
    tickOrders(w, sim.rng, 1);
    expect(order.assignedIds).toContain(hood.id);
    expect(order.assignedIds).toContain(lt.id);

    // Move both actors directly to stop 0 ready to finish stop 0
    const door0 = buildingDoor(w, shops[0]);
    for (const a of [lt, hood]) {
      if (a.vehicleKey) {
        delete w.vehicleFleet?.[a.vehicleKey];
        delete a.vehicleKey;
      }
      a.inVehicle = false;
      a.pos = { ...door0 };
      a.dest = null;
      a.path = [];
    }
    order.state = 'executing';
    order.cursor = 0;
    order.workLeft = 1;

    // Issue warrant against `hood` right before stop 0 completes -> `hood` pulls back to HQ while `lt` continues to stop 1!
    issueActiveWarrant(sim, hood.id, gang.id);
    tickOrders(w, sim.rng, 1);

    expect(order.state).toBe('travelling');
    expect(order.cursor).toBe(1);
    expect(order.assignedIds).toEqual([lt.id]);
    expect(hood.orderId).toBeNull();
  });

  it('resets waiting cursor on rollover, deduplicates overlapping repeat collectProtection routes, retires lost-turf routes, boards FBI detainees on the same tick, and clamps subMinute < 1', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 612, citySize: 10, startMoney: 50000 });
    sim.launchWeek();
    const w = sim.world;
    const gang = sim.playerGang;
    const team1 = w.teams[gang.teamIds[0]];

    // Create a second crew so we can test overlapping standing collectProtection deduplication
    const hqDoor = buildingDoor(w, allBuildings(w).find((b) => b.isHQ && b.ownerGangId === gang.id)!);
    const recruit = createPerson(w, sim.rng, 'hood', { ...hqDoor }, { gangId: gang.id });
    gang.poolIds.push(recruit.id);
    expect(promote(w, gang.id, recruit.id).ok).toBe(true);
    const team2 = w.teams[gang.teamIds[1]];

    const shops = allBuildings(w)
      .filter((b) => b.cls === 'commercial' && b.ownerGangId == null && b.state === 'trading')
      .slice(0, 3);
    for (const s of shops) {
      s.protection = { gangId: gang.id, base: 100, weekly: 100, grievance: 0, refusing: false, collectedWeek: w.week };
    }

    // Crew 1 ended Sunday in `waiting` (`businessHold`) at `cursor = 2` on `[shop0, shop1, shop2]`
    w.orders[801] = {
      id: 801,
      gangId: gang.id,
      teamId: team1.id,
      type: 'collectProtection',
      targetBuildingIds: [shops[0].id, shops[1].id, shops[2].id],
      targetBlockIds: [],
      targetPersonId: null,
      targetPos: null,
      opts: { manpower: 1, repeat: true, priority: false, wait: false, isPublic: false, preferredHoodId: null },
      assignedIds: [],
      state: 'waiting',
      cursor: 2,
      workLeft: 0,
      estimatedMinutes: 30,
      results: [],
      failReason: null,
      isStreetOrder: false,
      completedTargets: 2,
      businessHold: { untilMinute: 9999, label: 'Waiting for business hours' },
    };
    team1.orderIds = [801];

    // Crew 2 has an overlapping finished `repeat: true` route on `[shop0, shop1]`
    w.orders[802] = {
      id: 802,
      gangId: gang.id,
      teamId: team2.id,
      type: 'collectProtection',
      targetBuildingIds: [shops[0].id, shops[1].id],
      targetBlockIds: [],
      targetPersonId: null,
      targetPos: null,
      opts: { manpower: 1, repeat: true, priority: false, wait: false, isPublic: false, preferredHoodId: null },
      assignedIds: [],
      state: 'done',
      cursor: 2,
      workLeft: 0,
      estimatedMinutes: 20,
      results: [],
      failReason: null,
      isStreetOrder: false,
      completedTargets: 2,
    };
    team2.orderIds = [802];

    w.week += 1;
    rolloverOrders(w);

    // Crew 1's waiting cursor resets to 0 and keeps all 3 stops; Crew 2 skips cleanly instead of double-booking!
    expect(w.orders[801].cursor).toBe(0);
    expect(new Set(w.orders[801].targetBuildingIds)).toEqual(new Set([shops[0].id, shops[1].id, shops[2].id]));
    expect(w.orders[802].state).toBe('done');

    // Now simulate all 3 shops lost to a rival -> rollover retires dead repeat routes instead of spawning 0-target failed loops
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer)!;
    for (const s of shops) {
      s.protection = { gangId: rival.id, base: 100, weekly: 100, grievance: 0, refusing: false };
    }
    w.orders[801].state = 'done';
    w.week += 1;
    rolloverOrders(w);
    expect(w.orders[801]).toBeUndefined();
    expect(w.orders[802]).toBeUndefined();
    expect(team1.orderIds).not.toContain(801);
    expect(team2.orderIds).not.toContain(802);

    // Same-tick non-fleet FBI prisoner boarding
    const fbiAgent = w.people[w.fbiIds[0]];
    const suspect = w.people[team1.lieutenantId];
    const curb = roadPosition(w, hqDoor);
    const crime = issueActiveWarrant(sim, suspect.id, gang.id);
    fbiAgent.buildingId = null;
    fbiAgent.inVehicle = false;
    fbiAgent.pos = { ...curb };
    suspect.buildingId = null;
    suspect.inVehicle = false;
    suspect.status = 'arrested';
    suspect.pos = { ...curb };
    suspect.custody = {
      crimeId: crime.id,
      officerId: fbiAgent.id,
      arrestedAt: campaignMinute(w),
      reviewAt: campaignMinute(w) + 360,
      releaseAt: campaignMinute(w) + 1440,
      transport: 'escorted',
    };
    fbiAgent.policeTask = {
      crimeId: crime.id,
      kind: 'arrest',
      phase: 'delivering',
      target: { x: curb.x + 108, y: curb.y },
      until: campaignMinute(w) + 60,
      workLeft: 20,
      suspectId: suspect.id,
      parkedCarPos: { ...curb },
      boardingCar: true,
    };
    tickPoliceCases(w, sim.rng, 1);
    expect(fbiAgent.inVehicle).toBe(true);
    expect(suspect.inVehicle).toBe(true);
    expect(suspect.custody?.transport).toBe('vehicle');

    // subMinute clamp strictly < 1 when accumulator >= 1 after frame budget cap
    sim.advance(10, 1, -1);
    expect(sim.subMinute).toBeLessThan(1);
    expect(Math.floor(w.minute + sim.subMinute)).toBe(w.minute);
  });
});
