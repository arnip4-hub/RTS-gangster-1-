import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { ActorMotion } from '../src/render/actorLayer';
import { CharacterActions } from '../src/render/characterActions';
import { refreshSceneAgents, type SceneActorsHost } from '../src/render/scene/sceneActors';
import { MAX_AGENTS } from '../src/render/scene/sceneTypes';
import { TaggedViews } from '../src/render/taggedView';
import { VEHICLE_PROFILE_BY_TYPE } from '../src/render/vehicles';
import { createPerson } from '../src/sim/citygen';
import { Sim } from '../src/sim/sim';
import type { EmergencyResponse, Person } from '../src/sim/types';

describe('open cockpit riders from live scene actors', () => {
  it('reads actual seats and leaves their drawing to the vehicle renderer', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 404, citySize: 12 });
    sim.launchWeek();
    const w = sim.world;
    const people = Object.values(w.people);
    const [driver, passenger] = people.filter(p => p.gangId === sim.playerGang.id && p.role === 'hood');
    const speedsterKey = 'speedster-test';
    const carPos = { x: 145, y: 108 };
    const firePos = { x: 159, y: 162 };
    const lead = createPerson(w, sim.rng, 'firefighter', firePos);
    const crew = createPerson(w, sim.rng, 'firefighter', firePos);
    const fireResponse: EmergencyResponse = {
      week: w.week, buildingId: null, kind: 'fire', stage: 'approaching', vehicleKind: 'fireEngine',
      startMinute: w.minute, untilMinute: w.minute + 20, vehicle: true, leadResponderId: lead.id,
      target: firePos, lookAt: firePos, home: firePos, curbSpot: firePos,
    };
    for (const p of [driver, passenger, lead, crew]) {
      Object.assign(p, { buildingId: null, orderId: null, dest: null, path: [], status: 'active', inVehicle: false });
    }
    for (const p of [driver, passenger]) {
      p.pos = { ...carPos };
      p.vehicleKey = speedsterKey;
    }
    for (const p of [lead, crew]) {
      p.pos = { ...firePos };
      p.emergencyResponse = { ...fireResponse };
      p.inVehicle = true;
    }
    const speedster = {
      kind: 'speedster' as const, gangId: sim.playerGang.id, teamId: driver.teamId,
      staffId: null, slot: 0, pos: carPos, driverId: driver.id, occupantIds: [driver.id, passenger.id],
      orderId: null, destination: null, boarding: true, returning: false,
    };
    w.vehicleFleet = { [speedsterKey]: speedster };

    const drawnOnFoot = new Set<number>();
    const marker = { reset() {}, push() {}, commit() {} } as unknown as SceneActorsHost['footRings'];
    const geometry = new THREE.BoxGeometry();
    const material = new THREE.MeshBasicMaterial();
    const host: SceneActorsHost = {
      world: w, camera: new THREE.OrthographicCamera(-120, 120, 120, -120, 0.1, 1000),
      target: new THREE.Vector3(150, 0, 135), height: 720, graphicsQuality: 'light',
      simClock: 0, subMinute: 0, actionDelta: 0, actionsEnabled: false, overlayGang: null, selectedPersonId: null,
      peopleGrid: null, agentIds: [], actors: {
        reset: () => drawnOnFoot.clear(), push: (p: Person) => drawnOnFoot.add(p.id), commit() {},
      } as unknown as SceneActorsHost['actors'],
      actorMotion: new ActorMotion(), characterActions: new CharacterActions(w), sculptModels: null,
      sculptModelsActive: false, drivers: [], standingCars: [], pulledIn: new Map(),
      footRings: marker, waitMarks: marker, arrestMarks: marker, tagged: new TaggedViews(),
      corpseFacings: new Map(), shuttleSeen: new Map(), lastDetailedIds: new Set(),
      characterDetailStats: { bodyPixels: 0, inView: 0, eligible: 0, detailed: 0, simplified: 0 },
      actorPreview: { x: 0, y: 0, facing: 0, moving: false }, taggedPreview: { x: 0, y: 0, facing: 0, moving: false },
      projScratch: new THREE.Vector3(), dummy: new THREE.Object3D(), colorScratch: new THREE.Color(),
      tintScratch: new THREE.Color(), agentMesh: new THREE.InstancedMesh(geometry, material, MAX_AGENTS),
      selectionRing: new THREE.Mesh(geometry, material), personHalo: new THREE.Mesh(geometry, material),
      groundReach: () => 160, wardrobeFor: () => undefined, pullIn() {},
      vehicleProfile: kind => VEHICLE_PROFILE_BY_TYPE[kind],
    };

    const speedsterEntry = () => host.drivers.find(d => d.carKey === speedsterKey);
    const fireEntry = () => host.drivers.find(d => d.carKey === `fireEngine:${lead.id}`);
    try {
      refreshSceneAgents(host);
      expect(speedsterEntry()?.occupants).toBe(0);
      expect(fireEntry()).toMatchObject({ occupants: 2, driverHex: expect.any(Number), passengerHex: expect.any(Number) });
      expect(drawnOnFoot.has(lead.id)).toBe(false);
      expect(drawnOnFoot.has(crew.id)).toBe(false);

      speedster.boarding = false;
      driver.inVehicle = true;
      crew.inVehicle = false;
      refreshSceneAgents(host);
      expect(speedsterEntry()).toMatchObject({ occupants: 1, moving: false, driverHex: expect.any(Number) });
      expect(speedsterEntry()?.passengerHex).toBeUndefined();
      expect(fireEntry()?.occupants).toBe(1);
      expect(fireEntry()?.passengerHex).toBeUndefined();

      passenger.inVehicle = true;
      lead.inVehicle = false;
      lead.emergencyResponse!.stage = crew.emergencyResponse!.stage = 'working';
      refreshSceneAgents(host);
      expect(host.drivers.filter(d => d.carKey === speedsterKey)).toHaveLength(1);
      expect(speedsterEntry()).toMatchObject({ occupants: 2, driverHex: expect.any(Number), passengerHex: expect.any(Number) });
      expect(drawnOnFoot.has(driver.id)).toBe(false);
      expect(drawnOnFoot.has(passenger.id)).toBe(false);
      expect(fireEntry()).toMatchObject({ occupants: 0, moving: false, emergency: true });
      expect(drawnOnFoot.has(lead.id)).toBe(true);
      expect(drawnOnFoot.has(crew.id)).toBe(true);
    } finally {
      host.agentMesh.dispose();
      geometry.dispose();
      material.dispose();
    }
  });
});
