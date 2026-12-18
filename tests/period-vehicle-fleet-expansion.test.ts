import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { useGame } from '../src/app/store';
import {
  ALL_PERIOD_ROAD_VEHICLES,
  PERIOD_FLEET_PROFILES,
  PERIOD_SCULPT_VEHICLE_KINDS,
  sculptPeriodVehicleGeometry,
} from '../src/render/sculptPeriodFleet';
import { SCULPT_VEHICLE_KINDS, sculptFireEngineGeometry } from '../src/render/sculptVehicles';
import { sculptStreetcar } from '../src/render/sculptStreetcar';
import { PERIOD_TRAFFIC_PAINTS, trafficBodyForSlot } from '../src/render/vehicleLivery';
import { VEHICLE_TRIM_FINISH } from '../src/render/vehiclePaint';
import { vehicleForPerson } from '../src/render/vehicles';
import {
  buyVehicle,
  buyWeapon,
  hireRecruit,
  issueOrder,
  issueStreetOrder,
  sellVehicle,
  transferVehicle,
  transferWeapon,
} from '../src/sim/api';
import { canCarryBulkCargo, loadCargo, unloadCargo } from '../src/sim/cargo';
import { createPerson } from '../src/sim/citygen';
import { VEHICLE_ORDER, VEHICLES } from '../src/sim/constants';
import { policeSquadVehicleKind } from '../src/sim/data/vehicles';
import { ensurePoliceFleet } from '../src/sim/policeFleet';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { tickCombat } from '../src/sim/systems/combat';
import {
  allocateTransport,
  dismount,
  ensureGangVehicles,
  vehicleOf,
} from '../src/sim/transport';
import type { Order, VehicleId } from '../src/sim/types';
import { roadPosition } from '../src/sim/vehicleNavigation';
import { ensureVipFleet } from '../src/sim/vipFleet';
import { allBuildings, buildingDoor } from '../src/sim/world';
import { VehiclesGaragePanel } from '../src/ui/ArmoryPanels';
import { iconUrl } from '../src/ui/art';

describe('1920s-1930s Period Vehicle Fleet Expansion', () => {
  it.each([{ size: 32, folder: 'icons', pixels: 256 }, { size: 16, folder: 'icons-small', pixels: 32 }])(
    'ships three dedicated $size px vehicle icons in $folder', ({ size, folder, pixels }) => {
      const icons = ['panelVan', 'touringSedan', 'armoredLimo'].map((kind) => {
        const url = iconUrl(`vehicles/${kind}`, size);
        expect(url).toBe(`/art/${folder}/vehicles/${kind}.png`);
        const png = readFileSync(`public${url}`);
        expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        expect(png.readUInt32BE(16)).toBe(pixels);
        expect(png.readUInt32BE(20)).toBe(pixels);
        expect(png[25]).toBe(6); // RGBA
        return png.toString('base64');
      });
      expect(new Set(icons).size).toBe(3);
    },
  );

  it('supports buying, transferring, materializing, boarding, saving, and selling all 6 purchasable VehicleIds while preserving legacy stats', () => {
    expect(VEHICLE_ORDER).toEqual([
      'coupe',
      'panelVan',
      'touringSedan',
      'truck',
      'speedster',
      'armoredLimo',
    ]);
    // Legacy vehicles retain exact original stats & prices
    expect(VEHICLES.coupe).toMatchObject({ name: 'Coupe', cost: 3000, speed: 1, capacity: 4, cargo: 60 });
    expect(VEHICLES.truck).toMatchObject({ name: 'Truck', cost: 3000, speed: 0.38, capacity: 10, cargo: 400 });
    expect(VEHICLES.speedster).toMatchObject({ name: 'Speedster', cost: 5000, speed: 1.45, capacity: 2, cargo: 20 });

    // New vehicles match exact 1930s syndicate specs
    expect(VEHICLES.panelVan).toMatchObject({ name: 'Panel Van', cost: 3600, speed: 0.78, capacity: 4, cargo: 200 });
    expect(VEHICLES.touringSedan).toMatchObject({ name: 'Touring Sedan', cost: 4500, speed: 1.15, capacity: 6, cargo: 80 });
    expect(VEHICLES.armoredLimo).toMatchObject({ name: 'Armored Limousine', cost: 8500, speed: 0.94, capacity: 6, cargo: 90 });

    const sim = new Sim({ ...defaultGameOptions(), seed: 1931, citySize: 10, startMoney: 80000 });
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];

    // Clear initial coupe so we test every vehicle cleanly from 0
    gang.vehicles.coupe = 0;
    team.vehicles.coupe = 0;
    w.vehicleFleet = {};

    const farSite = allBuildings(w)
      .filter(b => b.ownerGangId == null)
      .sort((a, b) => {
        const hq = allBuildings(w).find(x => x.isHQ && x.ownerGangId === gang.id)!;
        const da = Math.hypot(buildingDoor(w, a).x - buildingDoor(w, hq).x, buildingDoor(w, a).y - buildingDoor(w, hq).y);
        const db = Math.hypot(buildingDoor(w, b).x - buildingDoor(w, hq).x, buildingDoor(w, b).y - buildingDoor(w, hq).y);
        return db - da;
      })[0]!;

    for (const kind of VEHICLE_ORDER) {
      expect(buyVehicle(w, gang.id, kind).ok, `buy ${kind}`).toBe(true);
      expect(gang.vehicles[kind]).toBe(1);
      ensureGangVehicles(w, gang.id);
      expect(w.vehicleFleet?.[`cache:${gang.id}:${kind}:0`]?.kind).toBe(kind);

      expect(transferVehicle(w, gang.id, kind, team.id, true).ok, `transfer ${kind} -> team`).toBe(true);
      expect(team.vehicles[kind]).toBe(1);
      expect(gang.vehicles[kind]).toBe(0);

      const lt = w.people[team.lieutenantId];
      const hq = allBuildings(w).find(x => x.isHQ && x.ownerGangId === gang.id)!;
      lt.buildingId = null;
      lt.pos = { ...buildingDoor(w, hq) };
      const orderId = 700 + VEHICLE_ORDER.indexOf(kind);
      w.orders[orderId] = {
        id: orderId,
        gangId: gang.id,
        teamId: team.id,
        type: 'extort',
        targetBuildingIds: [farSite.id],
        targetBlockIds: [],
        targetPersonId: null,
        targetPos: null,
        opts: { manpower: 1, repeat: false, priority: false, wait: false, isPublic: false, preferredHoodId: null },
        state: 'travelling',
        cursor: 0,
        workLeft: 30,
        failReason: null,
        isStreetOrder: false,
        completedTargets: 0,
        assignedIds: [lt.id],
        estimatedMinutes: 60,
        results: [],
      };
      lt.orderId = orderId;

      allocateTransport(w, team, [lt], buildingDoor(w, farSite), orderId, 'extort');
      expect(lt.inVehicle, `board ${kind}`).toBe(true);
      expect(vehicleOf(w, lt)?.kind).toBe(kind);
      expect(() => validateSaveWorld(w)).not.toThrow();

      // Dismount, clear order, return to HQ garage, and sell cleanly
      dismount(w, lt);
      lt.orderId = null;
      if (w.vehicleFleet?.[`team:${team.id}:${kind}:0`]) {
        w.vehicleFleet[`team:${team.id}:${kind}:0`].orderId = null;
      }
      delete w.orders[orderId];
      expect(transferVehicle(w, gang.id, kind, team.id, false).ok, `transfer ${kind} -> HQ`).toBe(true);
      expect(sellVehicle(w, gang.id, kind).ok, `sell ${kind}`).toBe(true);
      expect(gang.vehicles[kind]).toBe(0);
    }

    // Verify Garage UI renders all 6 vehicles & tactical capability pills
    const prevInitialSim = useGame.getInitialState().sim;
    const prevSim = useGame.getState().sim;
    useGame.setState({ sim });
    Object.assign(useGame.getInitialState(), useGame.getState());
    try {
      const html = renderToStaticMarkup(createElement(VehiclesGaragePanel, { defaultTeamId: null }));
      expect(html).toContain('Panel Van');
      expect(html).toContain('Touring Sedan');
      expect(html).toContain('Armored Limousine');
      expect(html).toContain('Bulk Freight (Raid/Export)');
      expect(html).toContain('6-Man Squad');
      expect(html).toContain('Armored (-45% Gunfire)');
    } finally {
      useGame.setState({ sim: prevSim });
      useGame.getInitialState().sim = prevInitialSim;
    }
  });

  it('backfills missing panelVan, touringSedan, and armoredLimo counts to 0 when validating or loading legacy saves', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 404, citySize: 10 });
    const raw = JSON.parse(JSON.stringify(sim.world));
    for (const g of Object.values(raw.gangs) as { vehicles: Record<string, unknown> }[]) {
      delete g.vehicles.panelVan;
      delete g.vehicles.touringSedan;
      delete g.vehicles.armoredLimo;
    }
    for (const t of Object.values(raw.teams) as { vehicles: Record<string, unknown> }[]) {
      delete t.vehicles.panelVan;
      delete t.vehicles.touringSedan;
      delete t.vehicles.armoredLimo;
    }

    expect(() => validateSaveWorld(raw)).not.toThrow();
    const restored = Sim.fromSave(raw);
    for (const g of Object.values(restored.world.gangs)) {
      expect(g.vehicles.panelVan).toBe(0);
      expect(g.vehicles.touringSedan).toBe(0);
      expect(g.vehicles.armoredLimo).toBe(0);
    }
    for (const t of Object.values(restored.world.teams)) {
      expect(t.vehicles.panelVan).toBe(0);
      expect(t.vehicles.touringSedan).toBe(0);
      expect(t.vehicles.armoredLimo).toBe(0);
    }
  });

  it('loads and delivers up to 200 cases of bulk contraband in a panelVan and validates save state', () => {
    expect(canCarryBulkCargo('panelVan')).toBe(true);
    expect(canCarryBulkCargo('truck')).toBe(true);
    expect(canCarryBulkCargo('coupe')).toBe(false);

    const sim = new Sim({ ...defaultGameOptions(), seed: 515, citySize: 10, startMoney: 50000 });
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    team.vehicles.coupe = 0;
    team.vehicles.panelVan = 1;

    const warehouse = allBuildings(w).find(b => b.typeId === 'warehouse')!;
    warehouse.ownerGangId = gang.id;
    warehouse.state = 'trading';
    warehouse.stock = { liquor: 0, stolen: 0, counterfeit: 0 };

    const lt = w.people[team.lieutenantId];
    const vanRoadPos = roadPosition(w, buildingDoor(w, warehouse));
    lt.buildingId = null;
    lt.pos = { ...vanRoadPos };
    lt.inVehicle = true;
    const vanKey = `team:${team.id}:panelVan:0`;
    lt.vehicleKey = vanKey;

    const order: Order = {
      id: 888,
      gangId: gang.id,
      teamId: team.id,
      type: 'raid',
      targetBuildingIds: [warehouse.id],
      targetBlockIds: [],
      targetPersonId: null,
      targetPos: null,
      opts: { manpower: 1, repeat: false, priority: false, wait: false, isPublic: false, preferredHoodId: null },
      state: 'executing',
      cursor: 0,
      workLeft: 30,
      failReason: null,
      isStreetOrder: false,
      completedTargets: 0,
      assignedIds: [lt.id],
      estimatedMinutes: 60,
      results: [],
    };
    w.orders[order.id] = order;
    lt.orderId = order.id;
    (w.vehicleFleet ??= {})[vanKey] = {
      kind: 'panelVan',
      gangId: gang.id,
      teamId: team.id,
      staffId: null,
      slot: 0,
      pos: { ...vanRoadPos },
      driverId: lt.id,
      occupantIds: [lt.id],
      orderId: order.id,
      destination: null,
      boarding: false,
      returning: false,
    };

    // Offer 260 cases: Panel Van caps its haul at 200 cases
    const loadedKeys = loadCargo(
      w,
      order,
      [lt],
      warehouse,
      { liquor: 260, stolen: 0, counterfeit: 0 },
      'raid',
    );
    expect(loadedKeys).toEqual([vanKey]);
    expect(w.vehicleFleet[vanKey].cargo?.goods.liquor).toBe(200);
    expect(() => validateSaveWorld(w)).not.toThrow();

    const unloaded = unloadCargo(w, w.vehicleFleet[vanKey], warehouse);
    expect(unloaded).toBe(200);
    expect(warehouse.stock.liquor).toBe(200);
    expect(w.vehicleFleet[vanKey].cargo).toBeUndefined();
  });

  it('seats a full 6-man crew in one touringSedan for driveBy, puts Boss parties in HQ armoredLimo, and deflects gunfire aboard armoredLimo', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 616, citySize: 12, startHoods: 9, startMoney: 90000 });
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];

    // Fill crew to 6 active men (1 lieutenant + 5 hoods)
    while (team.memberIds.length < 5) {
      const extra =
        gang.poolIds.shift() ??
        (() => {
          const p = createPerson(w, sim.rng, 'hood', w.people[team.lieutenantId].pos, { gangId: gang.id });
          gang.recruitIds.push(p.id);
          hireRecruit(w, gang.id, p.id, 'pool');
          return gang.poolIds.shift()!;
        })();
      team.memberIds.push(extra);
      w.people[extra].teamId = team.id;
    }
    const sixCrewIds = [team.lieutenantId, ...team.memberIds];
    expect(sixCrewIds).toHaveLength(6);

    // Arm crew and equip with 1 Touring Sedan + 1 Coupe (should prefer 6-seat Touring Sedan so all 6 ride together!)
    for (let i = 0; i < 6; i++) {
      buyWeapon(w, gang.id, 'pistol');
      transferWeapon(w, gang.id, 'pistol', team.id, true);
    }
    buyVehicle(w, gang.id, 'touringSedan');
    transferVehicle(w, gang.id, 'touringSedan', team.id, true);

    const rival = Object.values(w.gangs).find(g => !g.isPlayer)!;
    const rivalSite = allBuildings(w).find(b => b.ownerGangId === rival.id && !b.isHQ) ??
      allBuildings(w).find(b => b.ownerGangId === rival.id)!;
    rivalSite.knowledge[gang.id] = 4;

    const res = issueOrder(w, gang.id, {
      teamId: team.id,
      type: 'driveBy',
      buildingIds: [rivalSite.id],
      opts: { manpower: 6 },
    });
    expect(res.ok).toBe(true);
    sim.launchWeek();

    const activeOrder = w.orders[team.orderIds[0]];
    expect(activeOrder.assignedIds).toHaveLength(6);
    const sedanKey = `team:${team.id}:touringSedan:0`;
    expect(w.vehicleFleet?.[sedanKey]?.occupantIds).toHaveLength(6);
    for (const id of activeOrder.assignedIds) {
      expect(w.people[id].vehicleKey).toBe(sedanKey);
    }

    // Boss escort party prefers HQ's Armored Limousine over Coupe & Speedster
    gang.vehicles.coupe = 1;
    gang.vehicles.speedster = 1;
    buyVehicle(w, gang.id, 'armoredLimo');
    const boss = w.people[gang.bossId];
    const hq = allBuildings(w).find(b => b.isHQ && b.ownerGangId === gang.id)!;
    const farCorner = allBuildings(w)
      .filter(b => b.id !== hq.id)
      .sort((a, b) => {
        const da = Math.hypot(buildingDoor(w, a).x - buildingDoor(w, hq).x, buildingDoor(w, a).y - buildingDoor(w, hq).y);
        const db = Math.hypot(buildingDoor(w, b).x - buildingDoor(w, hq).x, buildingDoor(w, b).y - buildingDoor(w, hq).y);
        return db - da;
      })[0]!;

    expect(issueStreetOrder(w, gang.id, [boss.id], 'goTo', null, buildingDoor(w, farCorner)).ok).toBe(true);
    expect(boss.vehicleKey).toBe(`cache:${gang.id}:armoredLimo:0`);

    // Verify Armored Limousine ballistic deflection in street combat compared to unarmored Coupe
    const countDeathsUnderBarrage = (carKind: VehicleId): number => {
      let deaths = 0;
      for (let trial = 0; trial < 32; trial++) {
        const testSim = new Sim({ ...defaultGameOptions(), seed: 900 + trial, citySize: 10 });
        testSim.launchWeek();
        const tw = testSim.world;
        const pGang = testSim.playerGang;
        const rGang = Object.values(tw.gangs).find(g => !g.isPlayer)!;
        pGang.offered[rGang.id] = 'war';
        pGang.known[rGang.id] = 'war';
        rGang.offered[pGang.id] = 'war';
        rGang.known[pGang.id] = 'war';

        const rider = tw.people[tw.teams[pGang.teamIds[0]].lieutenantId];
        const shooter = tw.people[tw.teams[rGang.teamIds[0]].lieutenantId];
        tw.teams[rGang.teamIds[0]].weapons.tommy = 2;

        const spot = roadPosition(tw, { x: 270, y: 270 });
        pGang.vehicles[carKind] = 1;
        const cKey = `cache:${pGang.id}:${carKind}:0`;
        rider.buildingId = null;
        rider.pos = { ...spot };
        rider.inVehicle = true;
        rider.vehicleKey = cKey;
        rider.streetOrder = { type: 'guard', targetPersonId: null, pos: { ...spot } };
        (tw.vehicleFleet ??= {})[cKey] = {
          kind: carKind,
          gangId: pGang.id,
          teamId: null,
          staffId: null,
          slot: 0,
          pos: { ...spot },
          driverId: rider.id,
          occupantIds: [rider.id],
          orderId: null,
          destination: null,
          boarding: false,
          returning: false,
        };

        shooter.buildingId = null;
        shooter.inVehicle = false;
        delete shooter.vehicleKey;
        shooter.pos = { x: spot.x + 3.5, y: spot.y };
        shooter.streetOrder = { type: 'kill', targetPersonId: rider.id, pos: null };

        for (let m = 0; m < 6 && rider.status === 'active'; m++) {
          tw.minute++;
          tickCombat(tw, testSim.rng, 1, undefined);
        }
        if (rider.status === 'dead') deaths++;
      }
      return deaths;
    };

    const coupeDeaths = countDeathsUnderBarrage('coupe');
    const limoDeaths = countDeathsUnderBarrage('armoredLimo');
    expect(coupeDeaths).toBeGreaterThan(0);
    expect(limoDeaths).toBeLessThan(coupeDeaths);
  });

  it('builds a merged indexed road fleet and a lighter curved streetcar for distant views', () => {
    expect(new Set(ALL_PERIOD_ROAD_VEHICLES).size).toBe(13);
    const paintable = new Set([...VEHICLE_ORDER, 'openStakeTruck']);
    for (const kind of [...ALL_PERIOD_ROAD_VEHICLES, 'fireEngine'] as const) {
      const make = (detail: 'high' | 'lod') => kind === 'fireEngine'
        ? sculptFireEngineGeometry(detail) : sculptPeriodVehicleGeometry(kind, detail);
      const high = make('high'), lod = make('lod');
      expect(high.index!.count).toBeGreaterThan(lod.index!.count);
      for (const mesh of [high, lod]) {
        expect(mesh.groups).toHaveLength(0);
        expect(mesh.boundingBox!.min.y).toBeCloseTo(0);
        expect(mesh.getAttribute('position').array.every(Number.isFinite)).toBe(true);
        expect(mesh.getAttribute('normal').array.every(Number.isFinite)).toBe(true);
        expect(mesh.getAttribute('aBodyPaint').array.includes(1)).toBe(paintable.has(kind));
        expect(mesh.getAttribute('aBodyPaint').array.includes(0)).toBe(true);
        mesh.dispose();
      }
    }
    const high = sculptStreetcar('high'), lod = sculptStreetcar('lod');
    expect(high).toHaveLength(lod.length);
    expect(high[0].material.color.getHex()).toBe(0xffffff);
    expect(high[0].geometry.boundingBox!.max.y).toBeLessThan(3);
    const vertexCount = (parts: typeof high) => parts.reduce((sum, p) => sum + p.geometry.getAttribute('position').count, 0);
    expect(vertexCount(high)).toBeGreaterThan(vertexCount(lod));
    for (const { geometry, material } of [...high, ...lod]) {
      expect(geometry.getAttribute('position').array.every(Number.isFinite)).toBe(true);
      geometry.dispose();
      material.dispose();
    }
  });

  it('builds grounded high & lod 3D geometries for all 6 period vehicles while keeping SCULPT_VEHICLE_KINDS strictly to the 3 GLB assets', () => {
    expect(SCULPT_VEHICLE_KINDS).toEqual(['coupe', 'truck', 'speedster']);
    const fleetBounds = {
      policeCruiser: [-2.31, 2.41, 2.085, 0.994],
      paddyWagon: [-2.77, 2.61, 2.472, 1.01],
      panelVan: [-2.45, 2.43, 2.105, 0.98],
      touringSedan: [-2.41, 2.49, 1.855, 0.994],
      armoredLimo: [-2.65, 2.73, 1.885, 1.024],
      checkerCab: [-2.27, 2.39, 1.95, 0.97],
    } as const;

    for (const kind of PERIOD_SCULPT_VEHICLE_KINDS) {
      const high = sculptPeriodVehicleGeometry(kind, 'high');
      const lod = sculptPeriodVehicleGeometry(kind, 'lod');
      const prof = PERIOD_FLEET_PROFILES[kind];

      expect(high.getAttribute('position').count).toBeGreaterThan(lod.getAttribute('position').count);
      expect(lod.getAttribute('position').count).toBeLessThan(18_000);
      for (const geo of [high, lod]) {
        expect(geo.getAttribute('position').count).toBeGreaterThan(100);
        expect(geo.getAttribute('normal').count).toBe(geo.getAttribute('position').count);
        expect(geo.getAttribute('color').count).toBe(geo.getAttribute('position').count);
        expect(geo.getAttribute('aTint').count).toBe(geo.getAttribute('position').count);
        geo.computeBoundingBox();
        const box = geo.boundingBox!;
        const [rear, front, roof, halfWidth] = fleetBounds[kind];
        expect(box.min.x).toBeCloseTo(rear, 4);
        expect(box.max.x).toBeCloseTo(front, 4);
        expect(box.max.y).toBeCloseTo(roof, 4);
        expect(box.min.z).toBeCloseTo(-halfWidth, 4);
        expect(box.max.z).toBeCloseTo(halfWidth, 4);
        expect(box.min.y, `${kind} grounded at y=0`).toBeCloseTo(0, 4);
        expect(box.max.y, `${kind} height`).toBeGreaterThan(prof.height * 0.85);
        expect(box.max.x - box.min.x, `${kind} length`).toBeGreaterThan(prof.length * 0.85);
        expect(geo.groups).toHaveLength(0);
        const trim = geo.getAttribute('aTrimFinish');
        expect(trim.count).toBe(geo.getAttribute('position').count);
        expect(new Set(trim.array)).toEqual(new Set(Object.values(VEHICLE_TRIM_FINISH)));
        const mask = geo.getAttribute('aBodyPaint');
        expect(mask.array.every((painted, i) => !painted || trim.array[i] === VEHICLE_TRIM_FINISH.neutral)).toBe(true);
        geo.dispose();
      }
    }

    // Traffic diversification & 18-color enamel palette
    expect(PERIOD_TRAFFIC_PAINTS.length).toBe(18);
    const seenCarBodies = new Set<string>();
    const seenTruckBodies = new Set<string>();
    for (let slot = 0; slot < 80; slot++) {
      seenCarBodies.add(trafficBodyForSlot(slot, false, false));
      seenTruckBodies.add(trafficBodyForSlot(slot, true, false));
    }
    expect(trafficBodyForSlot(3, false, true)).toBe('checkerCab');
    expect([...seenCarBodies].sort()).toEqual(['ambulance', 'armoredLimo', 'coupe', 'speedster', 'touringSedan']);
    expect([...seenTruckBodies].sort()).toEqual(['openStakeTruck', 'panelVan', 'truck']);

    // Police Cruiser vs Paddy Wagon & Federal Touring Sedan assignment
    const sim = new Sim({ ...defaultGameOptions(), seed: 717, citySize: 12 });
    const w = sim.world;
    const fleet = ensurePoliceFleet(w);
    const policeKinds = new Set(Object.values(fleet).map(car => policeSquadVehicleKind(w, car)));
    expect(policeKinds.has('policeCruiser')).toBe(true);
    const fbiHead = w.people[w.fbiHeadId];
    expect(vehicleForPerson(w, fbiHead)).toBe('touringSedan');

    const vip = ensureVipFleet(w);
    const mayorCar = vip[`vip:${w.mayorId}`];
    expect(mayorCar?.kind).toBe('armoredLimo');
  });
});
