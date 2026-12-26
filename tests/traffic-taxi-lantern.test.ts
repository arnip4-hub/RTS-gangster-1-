import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { newCampaignOptions } from '../src/app/newGame';
import { projectVehiclePoint, projectVehiclePose } from '../src/render/avenueProjection';
import {
  buildSceneTraffic,
  createTaxiSignTexture,
  refreshSceneTraffic,
  replacePeriodFleetHighPool,
  type SceneVehiclesHost,
} from '../src/render/scene/sceneVehicles';
import { prepareGlbVehicleModel } from '../src/render/sculptGlbVehicle';
import { PERIOD_FLEET_PROFILES } from '../src/render/sculptPeriodFleet';
import { visualStreetSurfaceHeight } from '../src/render/streetSurface';
import { TaggedViews } from '../src/render/taggedView';
import {
  isTrafficTaxi,
  PERIOD_TRAFFIC_PAINTS,
  periodTrafficPaint,
  trafficBodyForSlot,
  VEHICLE_PAINTS,
} from '../src/render/vehicleLivery';
import { createWorld } from '../src/sim/citygen';
import { activeCarSlots } from '../src/sim/traffic';

function collectPositions(pool: { mesh: THREE.InstancedMesh }): [number, number][] {
  const matrix = new THREE.Matrix4();
  return Array.from({ length: pool.mesh.count }, (_, i) => {
    pool.mesh.getMatrixAt(i, matrix);
    return [Math.round(matrix.elements[12] * 100), Math.round(matrix.elements[14] * 100)];
  });
}

describe('checker cab timetable and roof lantern', () => {
  it('keeps service and freight slots deterministic and reserves bullion runs for business hours', () => {
    const slots = Array.from({ length: 1024 }, (_, slot) => slot);
    const freight = (minute: number) => slots.map(slot => trafficBodyForSlot(slot, true, false, minute));
    const night = freight(449);
    const share = (fleet: string[], kind: string) => fleet.filter(body => body === kind).length / fleet.length;
    expect(share(night, 'openStakeTruck')).toBeCloseTo(0.30, 1);
    expect(share(night, 'truck')).toBeCloseTo(0.38, 1);
    expect(share(night, 'panelVan')).toBeCloseTo(0.32, 1);
    const morning = freight(450);
    expect(share(morning, 'armoredBankTruck')).toBeGreaterThan(0.025);
    expect(share(morning, 'armoredBankTruck')).toBeLessThan(0.05);
    expect(freight(1109)).toEqual(morning);
    expect(freight(1110)).toEqual(night);
    expect(freight(450 + 1440)).toEqual(morning);
    const cars = slots.map(slot => trafficBodyForSlot(slot, false, isTrafficTaxi(slot), 450));
    expect(share(cars, 'ambulance')).toBeGreaterThan(0.01);
    expect(share(cars, 'ambulance')).toBeLessThan(0.04);
    expect(cars.every((kind, slot) => (kind === 'checkerCab') === isTrafficTaxi(slot))).toBe(true);
  });

  it('renders slot-based taxis across minutes, with the illuminated lens only after dusk', () => {
    const { world } = createWorld({ ...newCampaignOptions(), seed: 1928 });
    const texture = createTaxiSignTexture();
    const material = new THREE.MeshBasicMaterial({ map: texture });
    const pools = buildSceneTraffic(new THREE.Scene(), material, material, material, material);
    const host: SceneVehiclesHost = {
      ...pools,
      world,
      camera: new THREE.OrthographicCamera(),
      target: new THREE.Vector3(),
      graphicsQuality: 'light',
      subMinute: 0,
      simClock: 0,
      actionDelta: 0,
      streetsOpen: true,
      drivers: [{ x: 64, z: 62, facing: Math.PI / 2, hex: 0x203042, kind: 'paddyWagon', carKey: 'station:1' }],
      standingCars: [],
      pulledIn: new Map(),
      kerbScratch: { x: 0, y: 0 },
      lastVehicleYaw: new Map(),
      activeVehicleYaw: new Set(),
      tagged: new TaggedViews(),
      dummy: new THREE.Object3D(),
      colorScratch: new THREE.Color(),
      groundReach: () => Infinity,
      vehicleProfile: (kind) => kind === 'paddyWagon' ? PERIOD_FLEET_PROFILES.paddyWagon
        : { length: 4.64, width: 1.86, height: 1.92, nose: 2.32, lampY: 0.65 },
    };
    const cabs = pools.periodFleet.checkerCab.lod;
    const fixture = { width: 0.258, height: 0.088, depth: 0.484 };
    expect((pools.taxiSigns.mesh.geometry as THREE.BoxGeometry).parameters).toMatchObject(fixture);
    const matrix = new THREE.Matrix4(), sign = new THREE.Matrix4();
    const reportedTaxiSlots = new Set<number>();
    const basePaints = new Set<number>();
    const periodPaints = new Set<number>();
    const shadow = pools.contactShadows.mesh;
    const light = pools.headlampRoadPools.mesh;
    const shadowMaterial = shadow.material as THREE.MeshBasicMaterial;
    const lightMaterial = light.material as THREE.MeshBasicMaterial;
    let disposedOverlays = 0;
    for (const mat of [shadowMaterial, lightMaterial]) {
      expect(mat.depthWrite).toBe(false);
      expect(mat.polygonOffset).toBe(true);
      mat.map!.addEventListener('dispose', () => disposedOverlays++);
    }
    expect(lightMaterial.blending).toBe(THREE.AdditiveBlending);

    try {
      for (const [minute, dusk] of [[720, 0], [721, 0], [1260, 0.02], [1260, 0.05], [1261, 0.4]]) {
        world.minute = minute;
        const active = activeCarSlots(world, minute);
        const taxiSlots = active.filter(({ car, slot }) => !car.truck && isTrafficTaxi(slot));
        const expectedPositions = taxiSlots.map(({ car }) => {
          const { x, y } = projectVehiclePoint(world, car.x, car.y, car.axisX);
          return [Math.round(x * 100), Math.round(y * 100)];
        });
        refreshSceneTraffic(host, dusk);
        expect(collectPositions(cabs)).toEqual(expectedPositions);
        for (const kind of ['openStakeTruck', 'armoredBankTruck', 'ambulance'] as const) {
          expect(pools.periodFleet[kind].lod.mesh.count).toBe(active.filter(({ car, slot }) =>
            trafficBodyForSlot(slot, car.truck, !car.truck && isTrafficTaxi(slot), minute) === kind).length);
        }
        expect(pools.taxiSigns.mesh.visible).toBe(dusk > 0.02);
        expect(pools.taxiSigns.mesh.count).toBe(dusk > 0.02 ? taxiSlots.length : 0);
        expect(shadow.visible).toBe(true);
        expect(shadow.count).toBe(active.length + 1);
        expect(light.visible).toBe(dusk > 0.05);
        expect(light.count).toBe(dusk > 0.05 ? active.length + 1 : 0);

        const drive = host.drivers[0];
        const center = projectVehiclePose(world, drive.x, drive.z, drive.facing);
        shadow.getMatrixAt(active.length, matrix);
        const shadowPos = new THREE.Vector3().setFromMatrixPosition(matrix);
        const shadowSize = new THREE.Vector3().setFromMatrixScale(matrix);
        expect(shadowPos.x).toBeCloseTo(center.x);
        expect(shadowPos.z).toBeCloseTo(center.y);
        expect(shadowPos.y).toBeCloseTo(visualStreetSurfaceHeight(world, center.x, center.y) + 0.035);
        expect(shadowSize.x).toBeCloseTo(PERIOD_FLEET_PROFILES.paddyWagon.length);
        expect(shadowSize.z).toBeCloseTo(PERIOD_FLEET_PROFILES.paddyWagon.width);
        if (dusk > 0.05) {
          light.getMatrixAt(active.length, matrix);
          const lightPos = new THREE.Vector3().setFromMatrixPosition(matrix);
          expect(lightPos.x - center.x).toBeGreaterThan(PERIOD_FLEET_PROFILES.paddyWagon.nose);
          expect(lightPos.z).toBeCloseTo(center.y);
        }

        for (const { car, slot } of active) {
          if (car.truck) continue;
          if (isTrafficTaxi(slot)) {
            if (minute === 720) reportedTaxiSlots.add(slot);
            else expect(reportedTaxiSlots.has(slot)).toBe(true);
          } else {
            basePaints.add(car.color);
            periodPaints.add(periodTrafficPaint(car.color, slot));
          }
        }

        if (dusk > 0.02) {
          expect(taxiSlots.length).toBeGreaterThan(0);
          for (let i = 0; i < taxiSlots.length; i++) {
            cabs.mesh.getMatrixAt(i, matrix);
            pools.taxiSigns.mesh.getMatrixAt(i, sign);
            const expected = new THREE.Vector3(0.28, 1.89, 0).applyMatrix4(matrix);
            const actual = new THREE.Vector3().setFromMatrixPosition(sign);
            expect(actual.distanceTo(expected)).toBeLessThan(0.0002);
            expect(new THREE.Vector3().setFromMatrixScale(sign).distanceTo(new THREE.Vector3(1, 1, 1))).toBeLessThan(0.00001);
          }
        }
      }
      const daytime = activeCarSlots(world, 720).filter(({ car }) => !car.truck);
      expect(reportedTaxiSlots.size / daytime.length).toBeGreaterThan(0.10);
      expect(reportedTaxiSlots.size / daytime.length).toBeLessThan(0.20);
      expect(basePaints.size).toBe(VEHICLE_PAINTS.length);
      expect(periodPaints).toEqual(new Set(PERIOD_TRAFFIC_PAINTS.map(({ color }) => color)));

      host.streetsOpen = false;
      refreshSceneTraffic(host, 0.4);
      expect(pools.taxiSigns.mesh.visible).toBe(false);
      expect(pools.taxiSigns.mesh.count).toBe(0);
      expect(shadow.visible).toBe(false);
      expect(shadow.count).toBe(0);
      expect(light.visible).toBe(false);
      expect(light.count).toBe(0);
    } finally {
      for (const pool of Object.values(pools)) {
        if ('dispose' in pool) pool.dispose();
        else for (const { high, lod } of Object.values(pool)) { high.dispose(); lod.dispose(); }
      }
      texture.dispose();
    }
    expect(disposedOverlays).toBe(2);
  });

  it('normalizes the checkerCab GLB asset to the checkerCab profile and swaps its high pool cleanly', () => {
    const glbPath = path.resolve(process.cwd(), 'public/art/city/sculpt/checkerCab.glb');
    expect(fs.existsSync(glbPath)).toBe(true);
    const bytes = fs.readFileSync(glbPath);
    expect(bytes.toString('utf8', 0, 4)).toBe('glTF');
    const jsonLen = bytes.readUInt32LE(12);
    const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + jsonLen)) as {
      meshes: { primitives: { attributes: Record<string, number> }[] }[];
      accessors: { min?: number[]; max?: number[] }[];
    };
    const pos = gltf.accessors[gltf.meshes[0].primitives[0].attributes.POSITION];
    expect(pos.min).toBeDefined();
    expect(pos.max).toBeDefined();
    const rawSize = [pos.max![0] - pos.min![0], pos.max![1] - pos.min![1], pos.max![2] - pos.min![2]];
    expect(rawSize[0]).toBeGreaterThan(rawSize[2]);

    const root = new THREE.Group();
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(rawSize[0], rawSize[1], rawSize[2]).translate(0, rawSize[1] / 2, 0),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 }),
    );
    root.add(mesh);

    const profile = PERIOD_FLEET_PROFILES.checkerCab;
    const model = prepareGlbVehicleModel(root, profile);
    const box = model.geometry.boundingBox!;
    const size = box.getSize(new THREE.Vector3());
    expect(box.min.y).toBeCloseTo(0, 4);
    expect(size.x).toBeCloseTo(profile.length, 4);
    expect(size.y).toBeCloseTo(profile.height, 4);
    expect(size.z).toBeCloseTo(profile.width, 4);

    const scene = new THREE.Scene();
    const dummyMat = new THREE.MeshBasicMaterial();
    const pools = buildSceneTraffic(scene, dummyMat, dummyMat, dummyMat, dummyMat);
    const sharedMat = pools.periodFleet.touringSedan.high.mesh.material;
    const swapped = replacePeriodFleetHighPool(scene, pools.periodFleet, 'checkerCab', model.geometry, model.material);
    expect(swapped).not.toBeNull();
    expect(pools.periodFleet.checkerCab.high).toBe(swapped);
    expect(swapped!.mesh.material).toBe(model.material);
    expect(swapped!.mesh.instanceColor).toBeNull();
    expect(pools.periodFleet.touringSedan.high.mesh.material).toBe(sharedMat);

    for (const pool of Object.values(pools)) {
      if ('dispose' in pool) pool.dispose();
      else for (const { high, lod } of Object.values(pool)) { high.dispose(); lod.dispose(); }
    }
    model.release();
    dummyMat.dispose();
  });
});
