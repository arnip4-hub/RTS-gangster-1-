import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultGameOptions, newCampaignOptions } from '../src/app/newGame';
import {
  buildSceneTraffic,
  createExtraGlbVehiclePool,
  refreshSceneTraffic,
  type SceneVehiclesHost,
} from '../src/render/scene/sceneVehicles';
import type { DriverEntry } from '../src/render/scene/sceneTypes';
import { PERIOD_FLEET_PROFILES } from '../src/render/sculptPeriodFleet';
import {
  CONVERTIBLE_OCCUPANT_SEATS,
  FIRE_ENGINE_OCCUPANT_SEATS,
  SPEEDSTER_OCCUPANT_SEATS,
  sculptSeatedFirefighterGeometry,
  sculptSeatedOccupantGeometry,
} from '../src/render/sculptSeatedOccupants';
import { blockSidewalkBounds } from '../src/render/streetSurface';
import { TaggedViews } from '../src/render/taggedView';
import { isTrafficTaxi, periodTrafficPaint, trafficBodyForSlot } from '../src/render/vehicleLivery';
import { VEHICLE_PROFILE_BY_TYPE } from '../src/render/vehicles';
import { createWorld } from '../src/sim/citygen';
import { Rng } from '../src/sim/rng';
import * as traffic from '../src/sim/traffic';
import type { GameOptions } from '../src/sim/types';

afterEach(() => vi.restoreAllMocks());

function sceneFixture(options: GameOptions) {
  const { world, rng } = createWorld(options);
  const material = new THREE.MeshBasicMaterial();
  const scene = new THREE.Scene();
  const pools = buildSceneTraffic(scene, material, material, material, material);
  const tagged = new TaggedViews();
  // Treat each vehicle as a close-up for this fixture, independent of city size.
  vi.spyOn(tagged, 'contains').mockReturnValue(true);
  const host: SceneVehiclesHost = {
    ...pools,
    world,
    camera: new THREE.OrthographicCamera(),
    target: new THREE.Vector3(),
    graphicsQuality: 'full',
    subMinute: 0,
    simClock: 0,
    actionDelta: 0,
    streetsOpen: true,
    drivers: [],
    standingCars: [],
    pulledIn: new Map(),
    kerbScratch: { x: 0, y: 0 },
    lastVehicleYaw: new Map(),
    activeVehicleYaw: new Set(),
    tagged,
    dummy: new THREE.Object3D(),
    colorScratch: new THREE.Color(),
    groundReach: () => Infinity,
    vehicleProfile: (kind) => kind === 'fireEngine' ? VEHICLE_PROFILE_BY_TYPE.fireEngine : PERIOD_FLEET_PROFILES[kind],
  };
  return {
    host, pools, rng, scene,
    dispose() {
      for (const pool of Object.values(pools)) {
        if ('dispose' in pool) pool.dispose();
        else for (const { high, lod } of Object.values(pool)) {
          high.dispose();
          lod.dispose();
        }
      }
    },
  };
}

function coatsAt(view: { count: number; getColorAt(index: number, color: THREE.Color): void }): number[] {
  const color = new THREE.Color();
  return Array.from({ length: view.count }, (_, index) => {
    view.getColorAt(index, color);
    return color.getHex();
  });
}

function expectSeatInCar(
  body: THREE.InstancedMesh,
  seats: { getMatrixAt(index: number, target: THREE.Matrix4): void },
  index: number,
  anchor: readonly [number, number, number],
): void {
  const carMatrix = new THREE.Matrix4(), seatMatrix = new THREE.Matrix4();
  body.getMatrixAt(0, carMatrix);
  seats.getMatrixAt(index, seatMatrix);
  const local = carMatrix.clone().invert().multiply(seatMatrix);
  const position = new THREE.Vector3(), rotation = new THREE.Quaternion(), scale = new THREE.Vector3();
  local.decompose(position, rotation, scale);
  position.toArray().forEach((value, axis) => expect(value).toBeCloseTo(anchor[axis], 3));
  expect(rotation.angleTo(new THREE.Quaternion())).toBeCloseTo(0, 3);
}

describe('open-cockpit vehicle occupants', () => {
  it('does not upload unused vehicle instances or update empty vehicle buffers', () => {
    const { host, pools, dispose } = sceneFixture({ ...defaultGameOptions(), seed: 1928 });
    vi.spyOn(traffic, 'activeCarSlots').mockReturnValue([]);
    const body = pools.periodFleet.speedster.high.mesh;
    try {
      const version = body.instanceMatrix.version;
      refreshSceneTraffic(host, 0);
      expect(body.count).toBe(0);
      expect(body.instanceMatrix.version).toBe(version);

      host.drivers = [{ x: 62, z: 63, facing: 0, hex: 0x833625, kind: 'speedster', carKey: 'speedster:solo', occupants: 1 }];
      refreshSceneTraffic(host, 0);
      expect(body.count).toBe(1);
      expect(body.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 16 }]);
      expect(body.instanceColor!.updateRanges).toEqual([{ start: 0, count: 3 }]);

      const uploadedVersion = body.instanceMatrix.version;
      host.drivers = [];
      refreshSceneTraffic(host, 0);
      expect(body.count).toBe(0);
      expect(body.instanceMatrix.version).toBe(uploadedVersion);
    } finally {
      dispose();
    }
  });

  it('keeps both seat poses topology-compatible for instancing and within the geometry budget', () => {
    for (const detail of ['high', 'lod'] as const) {
      const roadster = [sculptSeatedOccupantGeometry('driver', detail), sculptSeatedOccupantGeometry('passenger', detail)];
      const fire = [sculptSeatedFirefighterGeometry('driver', detail), sculptSeatedFirefighterGeometry('officer', detail)];
      for (const [driver, passenger] of [roadster, fire]) {
        try {
          const driverTriangles = driver.getIndex()!.count / 3;
          expect(driverTriangles).toBeGreaterThan(0);
          expect(driverTriangles).toBeLessThanOrEqual(detail === 'high' ? 260 : 60);
          expect(driver.getIndex()!.array).toEqual(passenger.getIndex()!.array);
          expect(driver.getAttribute('color').array).toEqual(passenger.getAttribute('color').array);
          expect(driver.getAttribute('aTint').array).toEqual(passenger.getAttribute('aTint').array);
          expect(driver.getAttribute('aBodyPaint').array).toEqual(driver.getAttribute('aTint').array);
          expect(driver.getAttribute('position').array).not.toEqual(passenger.getAttribute('position').array);
        } finally {
          driver.dispose();
          passenger.dispose();
        }
      }
    }
  });

  it('renders a driver in every nearby ambient speedster and repeatable passengers and coats without drawing simulation RNG', () => {
    const { host, pools, rng, scene, dispose } = sceneFixture({ ...newCampaignOptions(), seed: 1928 });
    const { openCarDrivers, openCarPassengers, fireCabCrew } = pools;
    host.world.minute = 720;
    const speedsters = traffic.activeCarSlots(host.world, host.world.minute)
      .filter(({ car, slot }) => trafficBodyForSlot(slot, car.truck, !car.truck && isTrafficTaxi(slot),
        host.world.minute) === 'speedster');
    const withPassengers = speedsters.filter(({ slot }) => (slot * 7 + 3) % 11 < 5);
    expect(withPassengers.length).toBeGreaterThan(0);
    expect(withPassengers.length).toBeLessThan(speedsters.length);
    const before = rng.state;
    const next = vi.spyOn(Rng.prototype, 'next');
    try {
      refreshSceneTraffic(host, 0);
      expect(openCarDrivers.count).toBe(speedsters.length);
      expect(openCarPassengers.count).toBe(withPassengers.length);
      expect(openCarDrivers.mesh).toBe(openCarPassengers.mesh);
      expect(openCarDrivers.mesh.count).toBe(speedsters.length + withPassengers.length);
      expect(fireCabCrew.mesh).not.toBe(openCarDrivers.mesh);
      expect(scene.children).toContain(openCarDrivers.mesh);
      expect(scene.children).toContain(fireCabCrew.mesh);
      const driverCoats = coatsAt(openCarDrivers);
      const passengerCoats = coatsAt(openCarPassengers);
      speedsters.forEach(({ car, slot }, index) => {
        expect(driverCoats[index]).not.toBe(periodTrafficPaint(car.color, slot));
      });
      refreshSceneTraffic(host, 0);
      expect(coatsAt(openCarDrivers)).toEqual(driverCoats);
      expect(coatsAt(openCarPassengers)).toEqual(passengerCoats);
      expect(next).not.toHaveBeenCalled();
      expect(rng.state).toBe(before);
    } finally {
      dispose();
    }
  });

  it('uses actual speedster occupancy and keeps occupied seats aligned while mounting the kerb', () => {
    const { host, pools, dispose } = sceneFixture({ ...defaultGameOptions(), cityLayout: 'classic', seed: 1928 });
    const { openCarDrivers, openCarPassengers } = pools;
    vi.spyOn(traffic, 'activeCarSlots').mockReturnValue([]);
    const block = Object.values(host.world.blocks).find(({ gx, gy }) => gx === 1 && gy === 1)!;
    const sidewalk = blockSidewalkBounds(host.world, block);
    const parked: DriverEntry = {
      x: sidewalk.cx,
      z: sidewalk.y,
      facing: Math.PI / 2,
      hex: 0x833625,
      kind: 'speedster',
      carKey: 'speedster:crew',
    };
    host.pulledIn.set(parked.carKey, 1);
    try {
      for (const occupants of [0, 1, 2]) {
        host.drivers = [{ ...parked, occupants }];
        refreshSceneTraffic(host, 0);
        expect(pools.periodFleet.speedster.high.mesh.count).toBe(1);
        expect(openCarDrivers.count).toBe(occupants > 0 ? 1 : 0);
        expect(openCarPassengers.count).toBe(occupants > 1 ? 1 : 0);
        expect(openCarDrivers.mesh.count).toBe(occupants);
      }
      const carBody = pools.periodFleet.speedster.high.mesh;
      const tiltedBody = new THREE.Matrix4();
      carBody.getMatrixAt(0, tiltedBody);
      expect(Math.abs(tiltedBody.elements[6])).toBeGreaterThan(0.05);
      expectSeatInCar(carBody, openCarDrivers, 0, SPEEDSTER_OCCUPANT_SEATS.driver);
      expectSeatInCar(carBody, openCarPassengers, 0, SPEEDSTER_OCCUPANT_SEATS.passenger);

      for (const [moving, pullingIn, count] of [[false, false, 0], [true, false, 1], [false, true, 1]] as const) {
        host.drivers = [{ ...parked, moving, pullingIn }];
        refreshSceneTraffic(host, 0);
        expect(openCarDrivers.count).toBe(count);
        expect(openCarPassengers.count).toBe(0);
      }
    } finally {
      dispose();
    }
  });

  it('seats two helmeted firefighters in an active open cab and clears the seat pools when streets close', () => {
    const { host, pools, dispose } = sceneFixture({ ...defaultGameOptions(), seed: 1928 });
    const { fireCabCrew } = pools;
    vi.spyOn(traffic, 'activeCarSlots').mockReturnValue([]);
    const engine: DriverEntry = { x: 62, z: 63, facing: 0, hex: 0x8e302a, kind: 'fireEngine', carKey: 'fire:crew' };
    try {
      host.drivers = [{ ...engine, occupants: 0, emergency: true }];
      refreshSceneTraffic(host, 0);
      expect(fireCabCrew.count).toBe(0);
      host.drivers = [{ ...engine, emergency: true, moving: true }];
      refreshSceneTraffic(host, 0);
      expect(fireCabCrew.mesh.count).toBe(2);
      expectSeatInCar(pools.fireEnginesHigh.mesh, fireCabCrew, 0, FIRE_ENGINE_OCCUPANT_SEATS.driver);
      expectSeatInCar(pools.fireEnginesHigh.mesh, fireCabCrew, 1, FIRE_ENGINE_OCCUPANT_SEATS.officer);

      host.streetsOpen = false;
      refreshSceneTraffic(host, 0);
      expect(fireCabCrew.count).toBe(0);
      expect(fireCabCrew.mesh.visible).toBe(false);
      expect(pools.openCarDrivers.mesh.visible).toBe(false);
    } finally {
      dispose();
    }
  });

  it('always renders both a driver and passenger(s) in every ambient convertible and keeps distant in-view speedsters occupied', () => {
    const { host, pools, scene, dispose } = sceneFixture({ ...newCampaignOptions(), seed: 1928 });
    const { openCarDrivers, openCarPassengers } = pools;
    host.world.minute = 720;
    const convGeo = new THREE.BoxGeometry(4.82, 1.50, 1.94);
    const convMat = new THREE.MeshStandardMaterial();
    const convPool = createExtraGlbVehiclePool(scene, 'convertible', convGeo, convMat);
    host.extraGlbVehicles = { convertible: convPool };
    try {
      refreshSceneTraffic(host, 0);
      const convertibleCount = convPool.mesh.count;
      expect(convertibleCount).toBeGreaterThan(0);
      const speedsters = traffic.activeCarSlots(host.world, host.world.minute)
        .filter(({ car, slot }) => trafficBodyForSlot(slot, car.truck, !car.truck && isTrafficTaxi(slot),
          host.world.minute) === 'speedster');
      // Every convertible AND every speedster gets a driver; every convertible also gets at least 1 passenger.
      expect(openCarDrivers.count).toBe(convertibleCount + speedsters.length);
      expect(openCarPassengers.count).toBeGreaterThanOrEqual(convertibleCount);

      // Verify first convertible's driver and front passenger align with CONVERTIBLE_OCCUPANT_SEATS.
      const firstConvMatrix = new THREE.Matrix4();
      convPool.mesh.getMatrixAt(0, firstConvMatrix);
      const invConv = firstConvMatrix.clone().invert();
      const seatMatrix = new THREE.Matrix4();
      const hasSeatAt = (
        seats: { count: number; getMatrixAt(index: number, target: THREE.Matrix4): void },
        anchor: readonly [number, number, number],
      ) => {
        for (let i = 0; i < seats.count; i++) {
          seats.getMatrixAt(i, seatMatrix);
          const pos = new THREE.Vector3().setFromMatrixPosition(invConv.clone().multiply(seatMatrix));
          if (pos.distanceTo(new THREE.Vector3(...anchor)) < 0.01) return true;
        }
        return false;
      };
      expect(hasSeatAt(openCarDrivers, CONVERTIBLE_OCCUPANT_SEATS.driver)).toBe(true);
      expect(hasSeatAt(openCarPassengers, CONVERTIBLE_OCCUPANT_SEATS.passenger)).toBe(true);

      // Even outside nearCamera reach, an in-view speedster still keeps its driver visible.
      vi.restoreAllMocks();
      vi.spyOn(traffic, 'activeCarSlots').mockReturnValue([]);
      host.target.set(9999, 0, 9999);
      host.drivers = [{ x: 62, z: 63, facing: 0, hex: 0x833625, kind: 'speedster', carKey: 'speedster:far', occupants: 1 }];
      refreshSceneTraffic(host, 0);
      expect(openCarDrivers.count).toBe(1);
    } finally {
      convPool.dispose();
      dispose();
    }
  });
});
