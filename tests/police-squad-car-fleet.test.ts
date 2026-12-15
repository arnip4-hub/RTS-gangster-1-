import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { defaultGameOptions, newCampaignOptions } from '../src/app/newGame';
import { ActorMotion } from '../src/render/actorLayer';
import { projectPoint } from '../src/render/avenueProjection';
import { CharacterActions } from '../src/render/characterActions';
import { refreshSceneAgents, type SceneActorsHost } from '../src/render/scene/sceneActors';
import { createWorld } from '../src/sim/citygen';
import { BLOCK_SIZE, CELL } from '../src/sim/constants';
import { policeFacilities } from '../src/sim/policeStations';
import { dispatchPoliceFleet, tickPoliceFleet } from '../src/sim/policeFleet';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { tickBuildingEmergencies } from '../src/sim/systems/buildingEmergency';
import { trafficContext } from '../src/sim/traffic';
import { buildingDoor, dist } from '../src/sim/world';
import { cityPlanActivity } from '../src/ui/cityPlanActivity';

describe('persistent municipal police squad-car fleet', () => {
  it('creates four HQ cars and two cars at each district station without consuming campaign RNG', () => {
    const options = { ...newCampaignOptions(), seed: 404 };
    const first = createWorld(options);
    const second = createWorld(options);
    const fleet = Object.values(first.world.policeFleet ?? {});
    const stations = policeFacilities(first.world);
    expect(fleet).toHaveLength(12);
    expect(first.world.rngState).toBe(second.world.rngState);
    expect(new Set(fleet.flatMap((car) => car.crewIds)).size).toBe(24);
    for (const station of stations) {
      const expected = station.typeId === 'policeHQ' ? 4 : 2;
      expect(fleet.filter((car) => car.homeStationId === station.id)).toHaveLength(expected);
    }
    const compact = createWorld({ ...defaultGameOptions(), seed: 405, citySize: 10 }).world;
    expect(Object.keys(compact.policeFleet ?? {})).toHaveLength(
      Math.min(12, Math.max(2, Math.floor(compact.policeIds.length / 3))),
    );
    const legacy = structuredClone(first.world);
    delete legacy.policeFleet;
    const restored = Sim.fromSave(legacy);
    expect(Object.keys(restored.world.policeFleet ?? {})).toHaveLength(12);
  });

  it('boards a two-officer crew, responds in its saved car, parks at the scene, and returns to its station', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 712, citySize: 10 });
    sim.launchWeek();
    const w = sim.world;
    const site = Object.values(w.buildings).find((building) => building.cls === 'commercial' && building.state === 'trading')!;
    const crew = dispatchPoliceFleet(w, {
      desiredOfficers: 2,
      buildingId: site.id,
      lookAt: buildingDoor(w, site),
      durationMinutes: 240,
    });
    expect(crew).toHaveLength(2);
    const lead = crew[0], partner = crew[1];
    const car = w.policeFleet![lead.emergencyResponse!.squadCarKey!]!;
    const station = w.buildings[car.homeStationId];
    expect(partner.emergencyResponse?.squadCarKey).toBe(car.key);
    expect(lead.inVehicle).toBe(false);
    expect(car.state).toBe('boardingStation');
    expect(cityPlanActivity(w, sim.playerGang.id).filter((marker) => marker.kind === 'policeCar'))
      .toHaveLength(Object.keys(w.policeFleet ?? {}).length);

    for (let i = 0; i < 180 && lead.emergencyResponse?.stage === 'approaching'; i++) {
      w.minute++;
      tickBuildingEmergencies(w, sim.rng, 1);
    }
    expect(lead.emergencyResponse?.stage).toBe('working');
    expect(partner.emergencyResponse?.stage).toBe('working');
    expect(lead.inVehicle).toBe(false);
    expect(partner.inVehicle).toBe(false);
    expect(car.state).toBe('parkedScene');
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
    const restoredScene = Sim.fromSave(structuredClone(w)).world;
    expect(restoredScene.policeFleet?.[car.key]?.state).toBe('parkedScene');

    for (let i = 0; i < 240 && lead.emergencyResponse; i++) {
      w.minute++;
      tickBuildingEmergencies(w, sim.rng, 1);
    }
    expect(lead.emergencyResponse).toBeUndefined();
    expect(partner.emergencyResponse).toBeUndefined();
    expect(car.state).toBe('parkedStation');
    expect(lead.buildingId).toBe(station.id);
    expect(partner.buildingId).toBe(station.id);
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
  });

  it('renders exactly one squad car with zero ghost passenger cars or duplicate traffic/map drivers while patrolling', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 718, citySize: 10 });
    sim.launchWeek();
    const w = sim.world;
    w.minute = 9 * 60;

    let patrolling = Object.values(w.policeFleet ?? {}).find((c) => c.state === 'patrolling');
    for (let step = 0; step < 30 && !patrolling; step++) {
      w.minute++;
      tickPoliceFleet(w, 1);
      patrolling = Object.values(w.policeFleet ?? {}).find(
        (c) =>
          c.state === 'patrolling' &&
          c.driverId != null &&
          c.partnerId != null &&
          w.people[c.driverId]?.inVehicle &&
          w.people[c.partnerId]?.inVehicle,
      );
    }
    expect(patrolling).toBeDefined();
    const car = patrolling!;
    const driver = w.people[car.driverId!]!;
    const partner = w.people[car.partnerId!]!;
    expect(driver.inVehicle).toBe(true);
    expect(partner.inVehicle).toBe(true);
    expect(driver.vehicleKey).toBeUndefined();
    expect(partner.vehicleKey).toBeUndefined();
    expect(driver.emergencyResponse).toBeUndefined();
    expect(partner.emergencyResponse).toBeUndefined();

    const poolStub = { reset: () => {}, push: () => {}, commit: () => {} };
    const projected = projectPoint(w, car.pos);
    const pulledIn = new Map<string, number>();
    const standingCars: { x: number; y: number }[] = [];
    const host: SceneActorsHost = {
      world: w,
      camera: new THREE.OrthographicCamera(-120, 120, 120, -120, 0.1, 1000),
      target: new THREE.Vector3(projected.x, 0, projected.y),
      height: 720,
      graphicsQuality: 'light',
      subMinute: 0.45,
      simClock: 10,
      actionDelta: 1 / 60,
      actionsEnabled: false,
      overlayGang: sim.playerGang.id,
      selectedPersonId: null,
      peopleGrid: null,
      agentIds: [],
      actors: { reset: () => {}, push: () => {}, commit: () => {} } as unknown as SceneActorsHost['actors'],
      actorMotion: new ActorMotion(),
      characterActions: new CharacterActions(w),
      sculptModels: null,
      sculptModelsActive: false,
      drivers: [],
      standingCars,
      pulledIn,
      lastVehicleYaw: new Map(),
      footRings: poolStub as unknown as SceneActorsHost['footRings'],
      waitMarks: poolStub as unknown as SceneActorsHost['waitMarks'],
      arrestMarks: poolStub as unknown as SceneActorsHost['arrestMarks'],
      tagged: {
        watchedIds: () => new Set<number>(),
        views: new Map(),
        contains: () => false,
      } as unknown as SceneActorsHost['tagged'],
      corpseFacings: new Map(),
      shuttleSeen: new Map(),
      lastDetailedIds: new Set(),
      characterDetailStats: { bodyPixels: 0, inView: 0, eligible: 0, detailed: 0, simplified: 0 },
      actorPreview: { x: 0, y: 0, facing: 0, moving: false },
      taggedPreview: { x: 0, y: 0, facing: 0, moving: false },
      projScratch: new THREE.Vector3(),
      dummy: new THREE.Object3D(),
      colorScratch: new THREE.Color(),
      tintScratch: new THREE.Color(),
      agentMesh: new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 256),
      selectionRing: new THREE.Mesh(),
      personHalo: new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()),
      groundReach: () => 400,
      wardrobeFor: () => undefined,
      vehicleProfile: () => ({ width: 1.8, height: 1.6, length: 4.4, nose: 2.1, lampY: 0.7 }),
      pullIn: (key, pos, standing) => {
        pulledIn.set(key, standing ? 1 : 0);
        if (standing) standingCars.push({ x: pos.x, y: pos.y });
      },
    };

    refreshSceneAgents(host);

    expect(host.drivers.filter((d) => d.carKey === car.key)).toHaveLength(1);
    expect(host.drivers.some((d) => d.carKey === `p${driver.id}`)).toBe(false);
    expect(host.drivers.some((d) => d.carKey === `p${partner.id}`)).toBe(false);
    expect(pulledIn.has(`p${driver.id}`)).toBe(false);
    expect(pulledIn.has(`p${partner.id}`)).toBe(false);
    expect(pulledIn.get(car.key)).toBe(0);
    expect(host.agentIds.filter((id) => id === driver.id)).toHaveLength(1);
    expect(host.agentIds.includes(partner.id)).toBe(false);

    const tdrivers = trafficContext(w).drivers;
    expect(tdrivers.filter((d) => d.id === driver.id || d.id === partner.id).length).toBeLessThanOrEqual(1);
    expect(tdrivers.some((d) => d.id === partner.id)).toBe(false);

    const markers = cityPlanActivity(w, sim.playerGang.id);
    expect(markers.filter((m) => m.kind === 'policeCar')).toHaveLength(
      Object.keys(w.policeFleet ?? {}).length,
    );
    expect(
      markers.some(
        (m) => m.kind === 'police' && Math.hypot(m.pos.x - driver.pos.x, m.pos.y - driver.pos.y) < 0.5,
      ),
    ).toBe(false);
  });

  it('advances patrolling squad cars across multiple distinct blocks instead of looping around a single block', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 724, citySize: 10 });
    sim.launchWeek();
    const w = sim.world;
    w.minute = 10 * 60;

    let car = Object.values(w.policeFleet ?? {}).find((c) => c.state === 'patrolling');
    for (let step = 0; step < 25 && !car; step++) {
      w.minute++;
      tickPoliceFleet(w, 1);
      car = Object.values(w.policeFleet ?? {}).find((c) => c.state === 'patrolling');
    }
    expect(car).toBeDefined();
    const squad = car!;
    const driver = w.people[squad.driverId!]!;
    const rngBefore = w.rngState;

    const visitedBlocks = new Set<number>();
    const assignedTargets: string[] = [];
    let prevDestKey = squad.destination ? `${Math.round(squad.destination.x)},${Math.round(squad.destination.y)}` : '';
    if (prevDestKey) assignedTargets.push(prevDestKey);

    for (let step = 0; step < 25; step++) {
      const posBefore = { ...squad.pos };
      w.minute++;
      tickPoliceFleet(w, 1);
      expect(squad.state).toBe('patrolling');
      expect(driver.dest).not.toBeNull();

      let nearestBlockId: number | null = null;
      let nearestBlockDist = CELL * 0.9;
      for (const blk of w.blocks) {
        const d = dist(blk.center, squad.pos);
        if (d < nearestBlockDist) {
          nearestBlockDist = d;
          nearestBlockId = blk.id;
        }
      }
      if (nearestBlockId != null) visitedBlocks.add(nearestBlockId);

      const nextKey = squad.destination ? `${Math.round(squad.destination.x)},${Math.round(squad.destination.y)}` : '';
      if (nextKey && nextKey !== prevDestKey) {
        expect(dist(squad.destination!, squad.pos)).toBeGreaterThan(BLOCK_SIZE);
        expect(dist(squad.destination!, posBefore)).toBeGreaterThan(BLOCK_SIZE * 0.75);
        assignedTargets.push(nextKey);
        prevDestKey = nextKey;
      }
    }

    expect(w.rngState).toBe(rngBefore);
    expect(new Set(assignedTargets).size).toBeGreaterThanOrEqual(2);
    expect(visitedBlocks.size).toBeGreaterThanOrEqual(3);
  });
});
