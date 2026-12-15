import * as THREE from 'three';
import { BLOCK_SIZE, CELL, LANE_OFFSET } from '../../sim/constants';
import { activeCarSlots, MAX_CARS } from '../../sim/traffic';
import type { VehicleTypeId, WorldState } from '../../sim/types';
import { kerbside } from '../../sim/vehicleNavigation';
import { projectVehiclePoint, projectVehiclePose } from '../avenueProjection';
import type { MovingVehicleAudioSource } from '../cityAudio';
import type { GraphicsQuality } from '../graphicsQuality';
import { InstancePool } from '../pool';
import { SculptReviewLayer } from '../sculptReviewLayer';
import { createFireEngineMaterial, FIRE_ENGINE_PROFILE, sculptFireEngineGeometry } from '../sculptVehicles';
import { visualStreetSurfaceHeight } from '../streetSurface';
import { TaggedViews } from '../taggedView';
import {
  isTrafficTaxi,
  nextVehicleRoll,
  retainVehicleYaw,
  TAXI_VEHICLE_PAINT,
  trafficPaint,
  truckCanvasPaint,
} from '../vehicleLivery';
import { createVehicleMaterial, vehicleGeometry, vehicleLightGeometry } from '../vehicles';
import { MAX_AGENTS, VEHICLE_GROUND_CLEARANCE, type DriverEntry } from './sceneTypes';

export function buildSceneTraffic(
  scene: THREE.Scene,
  headlampMat: THREE.MeshBasicMaterial,
  taillightMat: THREE.MeshBasicMaterial,
  taxiSignMat: THREE.MeshBasicMaterial,
  beaconMat: THREE.MeshBasicMaterial,
): {
  sedans: InstancePool;
  trucks: InstancePool;
  hearses: InstancePool;
  fireEnginesHigh: InstancePool;
  fireEnginesLod: InstancePool;
  speedsters: InstancePool;
  headlamps: InstancePool;
  taillights: InstancePool;
  taxiSigns: InstancePool;
  policeBeacons: InstancePool;
} {
  const carMat = createVehicleMaterial();
  const fireMat = createFireEngineMaterial();
  const capacity = MAX_CARS + MAX_AGENTS;
  const sedans = new InstancePool(vehicleGeometry('coupe'), carMat, capacity, {
    color: true,
    castShadow: true,
    dynamic: true,
  });
  const trucks = new InstancePool(vehicleGeometry('truck'), carMat, capacity, {
    color: true,
    castShadow: true,
    dynamic: true,
  });
  const hearses = new InstancePool(vehicleGeometry('hearse'), carMat, 256, {
    color: true,
    castShadow: true,
    dynamic: true,
  });
  const fireEnginesHigh = new InstancePool(sculptFireEngineGeometry('high'), fireMat, 32, {
    color: true,
    castShadow: true,
    dynamic: true,
  });
  const fireEnginesLod = new InstancePool(sculptFireEngineGeometry('lod'), fireMat, 64, {
    color: true,
    castShadow: true,
    dynamic: true,
  });
  const speedsters = new InstancePool(vehicleGeometry('speedster'), carMat, MAX_AGENTS, {
    color: true,
    castShadow: true,
    dynamic: true,
  });
  sedans.mesh.name = 'vehicle-coupe';
  trucks.mesh.name = 'vehicle-truck';
  hearses.mesh.name = 'vehicle-police-coroner';
  fireEnginesHigh.mesh.name = 'vehicle-fire-engine';
  fireEnginesLod.mesh.name = 'vehicle-fire-engine-lod';
  speedsters.mesh.name = 'vehicle-speedster';
  const headlamps = new InstancePool(vehicleLightGeometry(), headlampMat, capacity, { dynamic: true });
  const taillights = new InstancePool(vehicleLightGeometry(), taillightMat, capacity, { dynamic: true });
  const taxiSigns = new InstancePool(new THREE.BoxGeometry(0.42, 0.16, 0.28), taxiSignMat, capacity, { dynamic: true });
  const policeBeacons = new InstancePool(new THREE.SphereGeometry(0.09, 8, 6), beaconMat, capacity, { dynamic: true, color: true });
  for (const p of [sedans, trucks, hearses, fireEnginesHigh, fireEnginesLod, speedsters, headlamps, taillights, taxiSigns, policeBeacons]) {
    scene.add(p.mesh);
  }
  return { sedans, trucks, hearses, fireEnginesHigh, fireEnginesLod, speedsters, headlamps, taillights, taxiSigns, policeBeacons };
}

export interface SceneVehiclesHost {
  world: WorldState;
  camera: THREE.OrthographicCamera;
  target: THREE.Vector3;
  graphicsQuality?: GraphicsQuality;
  subMinute: number;
  simClock: number;
  actionDelta: number;
  streetsOpen: boolean;
  sculptModels: SculptReviewLayer | null;
  sculptModelsActive: boolean;
  drivers: DriverEntry[];
  audioVehicles?: MovingVehicleAudioSource[];
  standingCars: { x: number; y: number }[];
  pulledIn: Map<string, number>;
  kerbScratch: { x: number; y: number };
  lastVehicleYaw: Map<string, number>;
  lastVehiclePose?: Map<string, { x: number; z: number; yaw: number; pulling?: boolean }>;
  activeVehicleYaw: Set<string>;
  sedans: InstancePool;
  trucks: InstancePool;
  hearses: InstancePool;
  fireEnginesHigh: InstancePool;
  fireEnginesLod: InstancePool;
  speedsters: InstancePool;
  headlamps: InstancePool;
  taillights: InstancePool;
  taxiSigns: InstancePool;
  policeBeacons: InstancePool;
  tagged: TaggedViews;
  dummy: THREE.Object3D;
  colorScratch: THREE.Color;
  groundReach(): number;
  vehicleProfile(kind: VehicleTypeId): { width: number; height: number; length: number; nose: number; lampY: number };
}

export function pullInVehicle(
  host: Pick<SceneVehiclesHost, 'world' | 'pulledIn' | 'actionDelta' | 'kerbScratch' | 'standingCars'>,
  key: string,
  pos: { x: number; y: number },
  standing: boolean,
  advance = true,
): void {
  const was = host.pulledIn.get(key) ?? (standing ? 1 : 0);
  const step = advance ? host.actionDelta * 1.2 : 0;
  const now = standing ? Math.min(1, was + step) : Math.max(0, was - step);
  if (now <= 0) { host.pulledIn.set(key, 0); return; }
  host.pulledIn.set(key, now);
  const k = now * now * (3 - 2 * now), kerb = kerbside(host.world, pos, host.kerbScratch);
  pos.x += (kerb.x - pos.x) * k;
  pos.y += (kerb.y - pos.y) * k;
  if (advance && now > 0.5) host.standingCars.push({ x: pos.x, y: pos.y });
}

export function edgeOutVehicle(
  standingCars: readonly { x: number; y: number }[],
  c: { axisX: boolean; line: number; x: number; y: number },
): number {
  const centre = c.line * CELL;
  const side = Math.sign((c.axisX ? c.y : c.x) - centre);
  const minSafeCenterGap = 2.18;
  let out = 0;
  for (const s of standingCars) {
    const across = (c.axisX ? s.y : s.x) - centre;
    const along = Math.abs(c.axisX ? s.x - c.x : s.y - c.y);
    const needed = LANE_OFFSET + minSafeCenterGap - Math.abs(across);
    if (Math.sign(across) !== side || needed <= 0.02 || along > 9.5) continue;
    const maxOut = Math.min(1.42, needed);
    out = Math.max(out, maxOut * Math.min(1, (9.5 - along) / 4.2));
  }
  return out * side;
}

/**
 * Sample left/right wheel-track surface heights in visual 3D space so a kerb-straddling
 * parked vehicle elevates and tilts naturally onto the raised sidewalk slab (`KERB_H = 0.34m`)
 * without clipping its kerb-side wheels into the concrete.
 */
export function computeVehicleKerbPose(
  w: WorldState,
  dx: number,
  dz: number,
  yaw: number,
  vehicleWidth: number,
  pulled: number,
): { vehY: number; kerbTilt: number; hLeft: number; hRight: number; halfTrack: number } {
  const halfTrack = Math.min(0.88, vehicleWidth * 0.44);
  if (pulled <= 0.01) {
    return { vehY: VEHICLE_GROUND_CLEARANCE, kerbTilt: 0, hLeft: 0, hRight: 0, halfTrack };
  }
  const rightX = Math.sin(yaw);
  const rightZ = Math.cos(yaw);
  const hRight = visualStreetSurfaceHeight(w, dx + rightX * halfTrack, dz + rightZ * halfTrack);
  const hLeft = visualStreetSurfaceHeight(w, dx - rightX * halfTrack, dz - rightZ * halfTrack);
  const lift = Math.min(1, pulled * 1.15);
  const vehY = VEHICLE_GROUND_CLEARANCE + 0.5 * (hLeft + hRight) * lift;
  const kerbTilt = -Math.atan2(hRight - hLeft, halfTrack * 2) * lift;
  return { vehY, kerbTilt, hLeft, hRight, halfTrack };
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Smoothly steers a rendered vehicle along its actual visual 3D trajectory (corners, `edgeOutVehicle`
 * passing, avenue crossings, and kerb parking) while rejecting >115° reverse jitter so a vehicle
 * never snaps 90° sideways or flips 180° backwards.
 */
export function resolveVisualVehicleYaw(
  host: Pick<SceneVehiclesHost, 'actionDelta' | 'lastVehiclePose'>,
  key: string,
  x: number,
  z: number,
  nominalYaw: number,
  moving: boolean,
  pulledProgress = 0,
): number {
  const map = host.lastVehiclePose;
  if (!map) return nominalYaw;
  const prev = map.get(key);
  if (!prev) {
    map.set(key, { x, z, yaw: nominalYaw });
    return nominalYaw;
  }
  const dx = x - prev.x;
  const dz = z - prev.z;
  const dist = Math.hypot(dx, dz);
  if (dist > 14) {
    prev.x = x;
    prev.z = z;
    prev.yaw = nominalYaw;
    return nominalYaw;
  }

  const pulling = pulledProgress > 0.005 && pulledProgress < 0.995;
  const wasPulling = !!prev.pulling;
  prev.pulling = pulling;
  let targetYaw = nominalYaw;

  if (pulling) {
    // Nose gently (~9°) into the right-hand kerb when pulling in, or left out into the lane when pulling out
    const sign = moving ? 1 : -1;
    targetYaw = nominalYaw + sign * 0.16 * Math.sin(Math.PI * pulledProgress);
  } else if (moving && !wasPulling && dist > 0.003) {
    const velYaw = Math.atan2(-dz, dx);
    const diff = wrapAngle(velYaw - nominalYaw);
    if (Math.abs(diff) <= Math.PI * 0.64) {
      targetYaw = velYaw;
    }
  }

  const dt = Math.min(0.1, Math.max(0, host.actionDelta || 0));
  if (moving || pulling) {
    if (dist > 0.003 || pulling) {
      const alpha = dt > 0 ? 1 - Math.exp(-11.5 * dt) : 1;
      prev.yaw = wrapAngle(prev.yaw + wrapAngle(targetYaw - prev.yaw) * alpha);
      prev.x = x;
      prev.z = z;
    }
  } else {
    const delta = wrapAngle(targetYaw - prev.yaw);
    if (Math.abs(delta) > 0.001 && dt > 0) {
      const alpha = 1 - Math.exp(-10 * dt);
      prev.yaw = wrapAngle(prev.yaw + delta * alpha);
    } else if (dt <= 0) {
      prev.yaw = targetYaw;
    }
    prev.x = x;
    prev.z = z;
  }
  return prev.yaw;
}

export function nextSceneVehicleRoll(
  host: Pick<SceneVehiclesHost, 'activeVehicleYaw' | 'lastVehicleYaw'>,
  key: string,
  yaw: number,
  moving: boolean,
): number {
  host.activeVehicleYaw.add(key);
  const roll = nextVehicleRoll(host.lastVehicleYaw.get(key), yaw, moving);
  host.lastVehicleYaw.set(key, yaw);
  return roll;
}

function placeVehicleLights(
  host: SceneVehiclesHost,
  x: number,
  z: number,
  yaw: number,
  kind: VehicleTypeId,
  dusk: number,
  pullingIn: boolean,
  baseY = VEHICLE_GROUND_CLEARANCE,
): void {
  if (dusk <= 0.02) return;
  const { nose, lampY } = host.vehicleProfile(kind);
  host.dummy.rotation.set(0, 0, 0);
  host.dummy.position.set(x + Math.cos(yaw) * nose, lampY + baseY, z - Math.sin(yaw) * nose);
  host.dummy.scale.setScalar(1);
  host.dummy.updateMatrix();
  host.headlamps.push(host.dummy.matrix);
  host.dummy.position.set(x - Math.cos(yaw) * nose * 0.92, lampY * 0.72 + baseY, z + Math.sin(yaw) * nose * 0.92);
  host.dummy.scale.setScalar(pullingIn ? 1.15 : 1);
  host.dummy.updateMatrix();
  host.taillights.push(host.dummy.matrix);
  host.dummy.scale.setScalar(1);
}

function placeTaxiSign(host: SceneVehiclesHost, x: number, z: number, yaw: number, baseY = VEHICLE_GROUND_CLEARANCE): void {
  const roof = host.vehicleProfile('coupe').height + 0.12;
  host.dummy.rotation.set(0, 0, 0);
  host.dummy.position.set(x, baseY + roof, z);
  host.dummy.rotation.set(0, yaw, 0);
  host.dummy.updateMatrix();
  host.taxiSigns.push(host.dummy.matrix);
}

function placePoliceBeacon(host: SceneVehiclesHost, x: number, z: number, emergency: boolean, baseY = VEHICLE_GROUND_CLEARANCE): void {
  const blink = emergency ? 0.35 + 0.65 * Math.abs(Math.sin(host.simClock * 6)) : 0.2;
  host.colorScratch.setRGB(1, 0.25, 0.15).multiplyScalar(blink);
  const roof = host.vehicleProfile('coupe').height + 0.05;
  host.dummy.rotation.set(0, 0, 0);
  host.dummy.position.set(x, baseY + roof, z);
  host.dummy.scale.setScalar(1);
  host.dummy.updateMatrix();
  host.policeBeacons.push(host.dummy.matrix, host.colorScratch);
}

function placeFireBeacon(host: SceneVehiclesHost, x: number, z: number, yaw: number, active: boolean, baseY = VEHICLE_GROUND_CLEARANCE): void {
  const pulse = active ? 0.42 + 0.58 * (0.5 + 0.5 * Math.sin(host.simClock * 7.2)) : 0.16;
  host.colorScratch.setRGB(1, 0.14, 0.10).multiplyScalar(pulse);
  host.dummy.rotation.set(0, 0, 0);
  host.dummy.position.set(
    x + Math.cos(yaw) * FIRE_ENGINE_PROFILE.beaconX,
    baseY + FIRE_ENGINE_PROFILE.beaconY,
    z - Math.sin(yaw) * FIRE_ENGINE_PROFILE.beaconX,
  );
  host.dummy.scale.setScalar(active ? 1.25 : 0.92);
  host.dummy.updateMatrix();
  host.policeBeacons.push(host.dummy.matrix, host.colorScratch);
  host.dummy.scale.setScalar(1);
}

export function refreshSceneTraffic(host: SceneVehiclesHost, dusk: number, camera = host.camera): void {
  const w = host.world;

  host.sedans.reset();
  host.trucks.reset();
  host.hearses.reset();
  host.fireEnginesHigh.reset();
  host.fireEnginesLod.reset();
  host.speedsters.reset();
  host.sculptModels?.resetVehicles();
  host.headlamps.reset();
  host.taillights.reset();
  host.taxiSigns.reset();
  host.policeBeacons.reset();
  host.activeVehicleYaw.clear();

  const carReach = host.groundReach() + BLOCK_SIZE, carCx = host.target.x, carCz = host.target.z;
  const audioReach = host.groundReach() * 1.35;
  const mainView = camera === host.camera;
  if (mainView && host.audioVehicles) host.audioVehicles.length = 0;
  for (const { car: c, slot: carIndex } of activeCarSlots(w, w.minute + host.subMinute)) {
    const out = host.standingCars.length ? edgeOutVehicle(host.standingCars, c) : 0;
    const simX = c.axisX ? c.x : c.x - out;
    const simZ = c.axisX ? c.y - out : c.y;
    const vp = projectVehiclePoint(w, simX, simZ, c.axisX);
    const x = vp.x;
    const z = vp.y;
    if (mainView && (Math.abs(x - carCx) > carReach || Math.abs(z - carCz) > carReach) && !host.tagged.contains(x, z)) continue;
    const truck = c.truck;
    const nominalYaw = c.axisX ? (c.dir > 0 ? 0 : Math.PI) : c.dir > 0 ? -Math.PI / 2 : Math.PI / 2;

    const trafficKey = `t:${carIndex}`;
    const yaw = resolveVisualVehicleYaw(host, trafficKey, x, z, nominalYaw, !c.halted, 0);
    if (mainView && host.audioVehicles && !c.halted && Math.abs(x - carCx) <= audioReach && Math.abs(z - carCz) <= audioReach) {
      const mps = Math.max(1.5, c.speed * 1.8);
      host.audioVehicles.push({
        key: trafficKey,
        kind: truck ? 'truck' : 'coupe',
        x,
        z,
        vx: c.axisX ? c.dir * mps : 0,
        vz: c.axisX ? 0 : c.dir * mps,
        speed: THREE.MathUtils.clamp(c.speed / 3.4, 0.35, 1.25),
      });
    }
    const roll = nextSceneVehicleRoll(host, trafficKey, yaw, !c.halted);
    host.dummy.position.set(x, VEHICLE_GROUND_CLEARANCE, z);
    host.dummy.rotation.set(roll, yaw, 0, 'YXZ');
    host.dummy.scale.setScalar(1);
    host.dummy.updateMatrix();
    const taxi = !truck && isTrafficTaxi(c.color);
    const paint = taxi ? TAXI_VEHICLE_PAINT : trafficPaint(c.color);
    host.colorScratch.setHex(paint);
    const canvas = truckCanvasPaint(trafficKey);
    if (host.sculptModelsActive && host.sculptModels?.pushVehicle(truck ? 'truck' : 'coupe', host.dummy.matrix, paint, truck ? 2 : 0, canvas)) {
      /* Detailed vehicle */
    } else (truck ? host.trucks : host.sedans).push(host.dummy.matrix, host.colorScratch);
    if (taxi) placeTaxiSign(host, x, z, yaw);
    placeVehicleLights(host, x, z, yaw, truck ? 'truck' : 'coupe', dusk, false);
  }

  for (const d of host.drivers) {
    let simX = d.x;
    let simZ = d.z;
    if (d.moving && host.standingCars.length) {
      const axisX = Math.abs(Math.sin(d.facing)) >= Math.abs(Math.cos(d.facing));
      const out = edgeOutVehicle(host.standingCars, { axisX, line: Math.round((axisX ? simZ : simX) / CELL), x: simX, y: simZ });
      if (axisX) simZ -= out; else simX -= out;
    }
    const vp = projectVehiclePose(w, simX, simZ, d.facing);
    const dx = vp.x;
    const dz = vp.y;
    const nominalYaw = d.facing - Math.PI / 2;
    const pulled = host.pulledIn.get(d.carKey) ?? 0;
    const yaw = resolveVisualVehicleYaw(host, d.carKey, dx, dz, nominalYaw, !!d.moving, pulled);
    if (mainView && host.audioVehicles && d.moving && !d.pullingIn && Math.abs(dx - carCx) <= audioReach && Math.abs(dz - carCz) <= audioReach) {
      const mps =
        d.kind === 'fireEngine'
          ? d.emergency ? 8.2 : 6.4
          : d.emergency
            ? 8.5
            : d.kind === 'speedster'
              ? 7.5
              : d.kind === 'truck'
                ? 5.2
                : 6.2;
      host.audioVehicles.push({
        key: d.carKey,
        kind: d.coroner ? 'hearse' : d.kind,
        x: dx,
        z: dz,
        vx: Math.sin(d.facing) * mps,
        vz: Math.cos(d.facing) * mps,
        speed:
          d.kind === 'fireEngine'
            ? d.emergency ? 1.32 : 0.95
            : d.emergency
              ? 1.35
              : d.kind === 'speedster'
                ? 1.2
                : d.kind === 'truck'
                  ? 0.8
                  : 1.0,
      });
    }
    const { vehY, kerbTilt } = computeVehicleKerbPose(
      w,
      dx,
      dz,
      yaw,
      host.vehicleProfile(d.kind).width,
      pulled,
    );
    const roll = nextSceneVehicleRoll(host, d.carKey, yaw, !!d.moving) + kerbTilt;
    host.dummy.position.set(dx, vehY, dz);
    host.dummy.rotation.set(roll, yaw, 0, 'YXZ');
    host.dummy.scale.setScalar(1);
    host.dummy.updateMatrix();
    host.colorScratch.setHex(d.hex);
    const police = (d.role === 'police' || d.role === 'policeChief') && d.kind === 'coupe';
    const canvas = !d.coroner && d.kind === 'truck' ? truckCanvasPaint(d.carKey) : 0;
    if (d.coroner) {
      host.hearses.push(host.dummy.matrix, host.colorScratch);
    } else if (d.kind === 'fireEngine') {
      const nearCamera =
        host.graphicsQuality !== 'light' &&
        (Math.hypot(dx - carCx, dz - carCz) <= BLOCK_SIZE * 2.6 || host.tagged.contains(dx, dz));
      (nearCamera ? host.fireEnginesHigh : host.fireEnginesLod).push(host.dummy.matrix, host.colorScratch);
      placeFireBeacon(host, dx, dz, yaw, !!d.emergency, vehY);
    } else if (host.sculptModelsActive && (d.kind === 'coupe' || d.kind === 'truck' || d.kind === 'speedster') &&
      host.sculptModels?.pushVehicle(d.kind, host.dummy.matrix, d.hex, police ? 1 : canvas ? 2 : 0, canvas)) {
      /* Detailed vehicle */
    } else {
      (d.kind === 'truck' ? host.trucks : d.kind === 'speedster' ? host.speedsters : host.sedans).push(host.dummy.matrix, host.colorScratch);
    }
    if (police) placePoliceBeacon(host, dx, dz, !!d.emergency, vehY);
    placeVehicleLights(host, dx, dz, yaw, d.kind, dusk, !!d.pullingIn, vehY);
  }

  host.sedans.commit();
  host.trucks.commit();
  host.hearses.commit();
  host.fireEnginesHigh.commit();
  host.fireEnginesLod.commit();
  host.speedsters.commit();
  host.sculptModels?.commitVehicles();
  host.headlamps.commit();
  host.taillights.commit();
  host.taxiSigns.commit();
  host.policeBeacons.commit();
  retainVehicleYaw(host.lastVehicleYaw, host.activeVehicleYaw);
  if (host.lastVehiclePose) {
    for (const key of host.lastVehiclePose.keys()) {
      if (!host.activeVehicleYaw.has(key)) host.lastVehiclePose.delete(key);
    }
  }
  const night = dusk > 0.02 && host.streetsOpen;
  host.headlamps.mesh.visible = night;
  host.taillights.mesh.visible = night;
}
