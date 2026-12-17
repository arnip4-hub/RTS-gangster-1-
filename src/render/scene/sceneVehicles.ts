import * as THREE from 'three';
import { BLOCK_SIZE, CELL, LANE_OFFSET, STREET_WIDTH } from '../../sim/constants';
import { activeCarSlots, MAX_CARS } from '../../sim/traffic';
import type { Vec2, VehicleTypeId, WorldState } from '../../sim/types';
import { kerbside, PARKED_OFFSET } from '../../sim/vehicleNavigation';
import { cityBlockAt, cityStreetInset } from '../../sim/cityLayout';
import { projectVehiclePoint, projectVehiclePose } from '../avenueProjection';
import type { MovingVehicleAudioSource } from '../cityAudio';
import type { GraphicsQuality } from '../graphicsQuality';
import { InstancePool } from '../pool';
import {
  PERIOD_FLEET_PROFILES,
  PERIOD_SCULPT_VEHICLE_KINDS,
  sculptPeriodVehicleGeometry,
  type PeriodSculptVehicleKind,
} from '../sculptPeriodFleet';
import { SculptReviewLayer } from '../sculptReviewLayer';
import {
  createFireEngineMaterial,
  FIRE_ENGINE_PROFILE,
  isSculptAssetVehicleId,
  sculptFireEngineGeometry,
} from '../sculptVehicles';
import { visualStreetSurfaceHeight } from '../streetSurface';
import { TaggedViews } from '../taggedView';
import {
  isTrafficTaxi,
  nextVehicleRoll,
  periodTrafficPaint,
  retainVehicleYaw,
  TAXI_VEHICLE_PAINT,
  trafficBodyForSlot,
  truckCanvasPaint,
} from '../vehicleLivery';
import { createVehicleMaterial, vehicleGeometry, vehicleLightGeometry } from '../vehicles';
import { MAX_AGENTS, VEHICLE_GROUND_CLEARANCE, type DriverEntry } from './sceneTypes';

export type PeriodFleetPools = Record<
  PeriodSculptVehicleKind,
  { high: InstancePool; lod: InstancePool }
>;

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
  periodFleet: PeriodFleetPools;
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
  const speedsters = new InstancePool(vehicleGeometry('speedster'), carMat, capacity, {
    color: true,
    castShadow: true,
    dynamic: true,
  });
  const periodFleet = {} as PeriodFleetPools;
  for (const kind of PERIOD_SCULPT_VEHICLE_KINDS) {
    const cap = kind === 'policeCruiser' || kind === 'paddyWagon' ? MAX_AGENTS : capacity;
    const high = new InstancePool(sculptPeriodVehicleGeometry(kind, 'high'), fireMat, cap, {
      color: true,
      castShadow: true,
      dynamic: true,
    });
    const lod = new InstancePool(sculptPeriodVehicleGeometry(kind, 'lod'), fireMat, cap, {
      color: true,
      castShadow: true,
      dynamic: true,
    });
    high.mesh.name = `vehicle-${kind}`;
    lod.mesh.name = `vehicle-${kind}-lod`;
    periodFleet[kind] = { high, lod };
  }
  sedans.mesh.name = 'vehicle-coupe';
  trucks.mesh.name = 'vehicle-truck';
  hearses.mesh.name = 'vehicle-police-coroner';
  fireEnginesHigh.mesh.name = 'vehicle-fire-engine';
  fireEnginesLod.mesh.name = 'vehicle-fire-engine-lod';
  speedsters.mesh.name = 'vehicle-speedster';
  const headlamps = new InstancePool(vehicleLightGeometry(), headlampMat, capacity, { dynamic: true });
  const taillights = new InstancePool(vehicleLightGeometry(), taillightMat, capacity, { dynamic: true });
  const taxiSigns = new InstancePool(new THREE.BoxGeometry(0.26, 0.12, 0.48), taxiSignMat, capacity, { dynamic: true });
  const policeBeacons = new InstancePool(new THREE.SphereGeometry(0.09, 8, 6), beaconMat, capacity, { dynamic: true, color: true });
  for (const p of [sedans, trucks, hearses, fireEnginesHigh, fireEnginesLod, speedsters, headlamps, taillights, taxiSigns, policeBeacons]) {
    scene.add(p.mesh);
  }
  for (const pair of Object.values(periodFleet)) {
    scene.add(pair.high.mesh);
    scene.add(pair.lod.mesh);
  }
  return {
    sedans,
    trucks,
    hearses,
    fireEnginesHigh,
    fireEnginesLod,
    speedsters,
    periodFleet,
    headlamps,
    taillights,
    taxiSigns,
    policeBeacons,
  };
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
  pullDir?: Map<string, 1 | -1>;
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
  periodFleet: PeriodFleetPools;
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

const DEFAULT_SIDEWALK_WIDTH = 3.2;
const ORIGINAL_SIDEWALK_WIDTH = 6.2;
const KERB_MOUNT_INSET = 0.24;

/**
 * Lateral distance from the street centreline for a parked/standing vehicle:
 * - On an inner avenue median or water flank (`use === 'avenue' | 'water'`), stays at `PARKED_OFFSET` (2.8m)
 *   clear of streetcar tracks and river edges.
 * - On any sidewalk-fronted block edge, pulls up `kerbEdge - 0.24m` (`3.42m` classic, `4.12m` original,
 *   `6.42m` varied) so the kerb-side wheels mount ~0.50–0.58m onto the sidewalk slab and clear the driving lane.
 */
export function kerbParkedOffset(
  w: WorldState,
  centre: Vec2,
  horizontal: boolean,
  sideSign: 1 | -1,
): number {
  let adj;
  let opp;
  if (horizontal) {
    const row = Math.round(centre.y / CELL);
    const gx = Math.max(0, Math.min(w.gridW - 1, Math.floor(centre.x / CELL)));
    adj = cityBlockAt(w, gx, sideSign < 0 ? row - 1 : row);
    opp = cityBlockAt(w, gx, sideSign < 0 ? row : row - 1);
  } else {
    const col = Math.round(centre.x / CELL);
    const gy = Math.max(0, Math.min(w.gridH - 1, Math.floor(centre.y / CELL)));
    adj = cityBlockAt(w, sideSign < 0 ? col - 1 : col, gy);
    opp = cityBlockAt(w, sideSign < 0 ? col : col - 1, gy);
  }
  if (!adj || adj.layout?.use === 'avenue' || adj.layout?.use === 'water') {
    return PARKED_OFFSET;
  }
  const pave = w.cityLayout?.original ? ORIGINAL_SIDEWALK_WIDTH : DEFAULT_SIDEWALK_WIDTH;
  const kerbEdge = STREET_WIDTH / 2 + cityStreetInset(w) - pave;
  const avenueOuterExtra = w.cityLayout?.original && opp?.layout?.use === 'avenue' ? 0.16 : 0;
  return kerbEdge - KERB_MOUNT_INSET + avenueOuterExtra;
}

export function visualKerbside(w: WorldState, p: Vec2, out: Vec2): Vec2 {
  return kerbside(w, p, out, kerbParkedOffset);
}

export function pullInVehicle(
  host: Pick<SceneVehiclesHost, 'world' | 'pulledIn' | 'pullDir' | 'actionDelta' | 'kerbScratch' | 'standingCars'>,
  key: string,
  pos: { x: number; y: number },
  standing: boolean,
  advance = true,
): void {
  const was = host.pulledIn.get(key) ?? (standing ? 1 : 0);
  const step = advance ? host.actionDelta * 1.2 : 0;
  const now = standing ? Math.min(1, was + step) : Math.max(0, was - step);
  if (host.pullDir) {
    const prevDir = host.pullDir.get(key) ?? (standing ? 1 : -1);
    const nextDir: 1 | -1 =
      now > was + 1e-4
        ? 1
        : now < was - 1e-4
          ? -1
          : standing
            ? now < 0.999
              ? 1
              : prevDir
            : now > 0.001
              ? -1
              : prevDir;
    host.pullDir.set(key, nextDir);
  }
  if (now <= 0) { host.pulledIn.set(key, 0); return; }
  host.pulledIn.set(key, now);
  const k = now * now * (3 - 2 * now), kerb = visualKerbside(host.world, pos, host.kerbScratch);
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
  host: Pick<SceneVehiclesHost, 'actionDelta' | 'lastVehiclePose' | 'pullDir'>,
  key: string,
  x: number,
  z: number,
  nominalYaw: number,
  moving: boolean,
  pulledProgress = 0,
  pullDirOverride?: 1 | -1,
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
    // `pullDir > 0` (pulling in toward right-hand kerb) => `sign = -1` (nose toward kerb);
    // `pullDir < 0` (pulling out into road lane) => `sign = +1` (nose outward toward travel lane).
    const dir = pullDirOverride ?? host.pullDir?.get(key) ?? (moving ? -1 : 1);
    const sign = dir < 0 ? 1 : -1;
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

export function localOffsetToVehicleWorld(
  dx: number,
  vehY: number,
  dz: number,
  yaw: number,
  roll: number,
  lx: number,
  ly: number,
  lz: number,
): { x: number; y: number; z: number } {
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const y1 = ly * cr - lz * sr;
  const z1 = ly * sr + lz * cr;
  return {
    x: dx + lx * cy + z1 * sy,
    y: vehY + y1,
    z: dz - lx * sy + z1 * cy,
  };
}

export function computeVehicleLampAnchors(
  profile: { length: number; lampY: number },
  kind: VehicleTypeId | 'checkerCab',
): { frontX: number; frontY: number; rearX: number; rearY: number } {
  const halfL = profile.length * 0.5;
  const boxyRear =
    kind === 'paddyWagon' ||
    kind === 'panelVan' ||
    kind === 'truck' ||
    kind === 'hearse' ||
    kind === 'fireEngine';
  return {
    frontX: halfL - 0.06,
    frontY: profile.lampY,
    rearX: boxyRear ? -halfL - 0.03 : -halfL + 0.04,
    rearY: profile.lampY * 0.72,
  };
}

export function placeVehicleLights(
  host: SceneVehiclesHost,
  x: number,
  z: number,
  yaw: number,
  roll: number,
  kind: VehicleTypeId | 'checkerCab',
  dusk: number,
  pullingIn: boolean,
  baseY = VEHICLE_GROUND_CLEARANCE,
): void {
  if (dusk <= 0.02) return;
  const profile = kind === 'checkerCab' ? PERIOD_FLEET_PROFILES.checkerCab : host.vehicleProfile(kind);
  const { frontX, frontY, rearX, rearY } = computeVehicleLampAnchors(profile, kind);
  const frontPos = localOffsetToVehicleWorld(x, baseY, z, yaw, roll, frontX, frontY, 0);
  host.dummy.rotation.set(roll, yaw, 0, 'YXZ');
  host.dummy.position.set(frontPos.x, frontPos.y, frontPos.z);
  host.dummy.scale.setScalar(1);
  host.dummy.updateMatrix();
  host.headlamps.push(host.dummy.matrix);

  const rearPos = localOffsetToVehicleWorld(x, baseY, z, yaw, roll, rearX, rearY, 0);
  host.dummy.position.set(rearPos.x, rearPos.y, rearPos.z);
  host.dummy.scale.setScalar(pullingIn ? 1.15 : 1);
  host.dummy.updateMatrix();
  host.taillights.push(host.dummy.matrix);
  host.dummy.scale.setScalar(1);
}

function placeTaxiSign(
  host: SceneVehiclesHost,
  x: number,
  z: number,
  yaw: number,
  roll: number,
  baseY = VEHICLE_GROUND_CLEARANCE,
): void {
  const roof = PERIOD_FLEET_PROFILES.checkerCab.height - 0.04;
  const pos = localOffsetToVehicleWorld(x, baseY, z, yaw, roll, 0.28, roof, 0);
  host.dummy.position.set(pos.x, pos.y, pos.z);
  host.dummy.rotation.set(roll, yaw, 0, 'YXZ');
  host.dummy.updateMatrix();
  host.taxiSigns.push(host.dummy.matrix);
}

function placePoliceBeacon(
  host: SceneVehiclesHost,
  x: number,
  z: number,
  yaw: number,
  roll: number,
  kind: VehicleTypeId,
  emergency: boolean,
  baseY = VEHICLE_GROUND_CLEARANCE,
): void {
  const blink = emergency ? 0.38 + 0.62 * Math.abs(Math.sin(host.simClock * 6.4)) : 0.18;
  host.colorScratch.setRGB(1, 0.22, 0.14).multiplyScalar(blink);
  const scale = emergency ? 1.18 : 0.9;
  if (kind === 'paddyWagon') {
    const bx = PERIOD_FLEET_PROFILES.paddyWagon.beaconX ?? 0.18;
    const by = PERIOD_FLEET_PROFILES.paddyWagon.beaconY ?? 2.40;
    for (const side of [-1, 1]) {
      const sz = side * 0.56;
      const pos = localOffsetToVehicleWorld(x, baseY, z, yaw, roll, bx, by, sz);
      host.dummy.rotation.set(roll, yaw, 0, 'YXZ');
      host.dummy.position.set(pos.x, pos.y, pos.z);
      host.dummy.scale.setScalar(scale * 0.85);
      host.dummy.updateMatrix();
      host.policeBeacons.push(host.dummy.matrix, host.colorScratch);
    }
    host.dummy.scale.setScalar(1);
    return;
  }
  const bx = kind === 'policeCruiser' ? (PERIOD_FLEET_PROFILES.policeCruiser.beaconX ?? 0.08) : 0;
  const roof =
    kind === 'policeCruiser'
      ? (PERIOD_FLEET_PROFILES.policeCruiser.beaconY ?? 2.02)
      : host.vehicleProfile(kind).height + 0.05;
  const pos = localOffsetToVehicleWorld(x, baseY, z, yaw, roll, bx, roof, 0);
  host.dummy.rotation.set(roll, yaw, 0, 'YXZ');
  host.dummy.position.set(pos.x, pos.y, pos.z);
  host.dummy.scale.setScalar(scale);
  host.dummy.updateMatrix();
  host.policeBeacons.push(host.dummy.matrix, host.colorScratch);
  host.dummy.scale.setScalar(1);
}

function placeFireBeacon(
  host: SceneVehiclesHost,
  x: number,
  z: number,
  yaw: number,
  roll: number,
  active: boolean,
  baseY = VEHICLE_GROUND_CLEARANCE,
): void {
  const pulse = active ? 0.42 + 0.58 * (0.5 + 0.5 * Math.sin(host.simClock * 7.2)) : 0.16;
  host.colorScratch.setRGB(1, 0.14, 0.10).multiplyScalar(pulse);
  const pos = localOffsetToVehicleWorld(
    x,
    baseY,
    z,
    yaw,
    roll,
    FIRE_ENGINE_PROFILE.beaconX,
    FIRE_ENGINE_PROFILE.beaconY,
    0,
  );
  host.dummy.rotation.set(roll, yaw, 0, 'YXZ');
  host.dummy.position.set(pos.x, pos.y, pos.z);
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
  for (const pair of Object.values(host.periodFleet)) {
    pair.high.reset();
    pair.lod.reset();
  }
  host.sculptModels?.resetVehicles();
  host.headlamps.reset();
  host.taillights.reset();
  host.taxiSigns.reset();
  host.policeBeacons.reset();
  host.activeVehicleYaw.clear();

  const carReach = host.groundReach() + BLOCK_SIZE, carCx = host.target.x, carCz = host.target.z;
  const audioReach = host.groundReach() * 1.35;
  const mainView = camera === host.camera;
  const isNear = (x: number, z: number) =>
    host.graphicsQuality !== 'light' &&
    (Math.hypot(x - carCx, z - carCz) <= BLOCK_SIZE * 2.6 || host.tagged.contains(x, z));

  if (mainView && host.audioVehicles) host.audioVehicles.length = 0;
  for (const { car: c, slot: carIndex } of activeCarSlots(w, w.minute + host.subMinute)) {
    const out = host.standingCars.length ? edgeOutVehicle(host.standingCars, c) : 0;
    const simX = c.axisX ? c.x : c.x - out;
    const simZ = c.axisX ? c.y - out : c.y;
    const vp = projectVehiclePoint(w, simX, simZ, c.axisX);
    const x = vp.x;
    const z = vp.y;
    if (mainView && (Math.abs(x - carCx) > carReach || Math.abs(z - carCz) > carReach) && !host.tagged.contains(x, z)) continue;
    const taxi = !c.truck && isTrafficTaxi(c.color);
    const body = trafficBodyForSlot(carIndex, c.truck, taxi);
    const audioKind: VehicleTypeId = body === 'checkerCab' ? 'coupe' : body;
    const nominalYaw = c.axisX ? (c.dir > 0 ? 0 : Math.PI) : c.dir > 0 ? -Math.PI / 2 : Math.PI / 2;

    const trafficKey = `t:${carIndex}`;
    const yaw = resolveVisualVehicleYaw(host, trafficKey, x, z, nominalYaw, !c.halted, 0);
    if (mainView && host.audioVehicles && !c.halted && Math.abs(x - carCx) <= audioReach && Math.abs(z - carCz) <= audioReach) {
      const mps = Math.max(1.5, c.speed * 1.8);
      host.audioVehicles.push({
        key: trafficKey,
        kind: audioKind,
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
    const paint = taxi ? TAXI_VEHICLE_PAINT : periodTrafficPaint(c.color, carIndex);
    host.colorScratch.setHex(paint);
    if (
      body === 'checkerCab' ||
      body === 'panelVan' ||
      body === 'touringSedan' ||
      body === 'armoredLimo'
    ) {
      const pool = isNear(x, z) ? host.periodFleet[body].high : host.periodFleet[body].lod;
      pool.push(host.dummy.matrix, host.colorScratch);
    } else {
      const canvas = body === 'truck' ? truckCanvasPaint(trafficKey) : 0;
      if (
        host.sculptModelsActive &&
        host.sculptModels?.pushVehicle(body, host.dummy.matrix, paint, body === 'truck' ? 2 : 0, canvas)
      ) {
        /* Detailed GLB vehicle */
      } else {
        (body === 'truck' ? host.trucks : body === 'speedster' ? host.speedsters : host.sedans).push(
          host.dummy.matrix,
          host.colorScratch,
        );
      }
    }
    if (taxi && body !== 'checkerCab') placeTaxiSign(host, x, z, yaw, roll);
    placeVehicleLights(host, x, z, yaw, roll, body === 'checkerCab' ? 'checkerCab' : audioKind, dusk, false);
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
              : d.kind === 'policeCruiser'
                ? 7.6
                : d.kind === 'paddyWagon'
                  ? 6.6
                  : d.kind === 'touringSedan'
                    ? 6.8
                    : d.kind === 'armoredLimo'
                      ? 6.0
                      : d.kind === 'panelVan'
                        ? 5.8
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
                : d.kind === 'policeCruiser'
                  ? 1.22
                  : d.kind === 'paddyWagon'
                    ? 1.05
                    : d.kind === 'touringSedan'
                      ? 1.1
                      : d.kind === 'armoredLimo'
                        ? 0.96
                        : d.kind === 'panelVan'
                          ? 0.9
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
    const police =
      d.kind === 'policeCruiser' ||
      d.kind === 'paddyWagon' ||
      ((d.role === 'police' || d.role === 'policeChief') && d.kind === 'coupe');
    const canvas = !d.coroner && d.kind === 'truck' ? truckCanvasPaint(d.carKey) : 0;
    const nearCamera = isNear(dx, dz);
    if (d.coroner) {
      host.hearses.push(host.dummy.matrix, host.colorScratch);
    } else if (d.kind === 'fireEngine') {
      (nearCamera ? host.fireEnginesHigh : host.fireEnginesLod).push(host.dummy.matrix, host.colorScratch);
      placeFireBeacon(host, dx, dz, yaw, roll, !!d.emergency, vehY);
    } else if (
      d.kind === 'policeCruiser' ||
      d.kind === 'paddyWagon' ||
      d.kind === 'panelVan' ||
      d.kind === 'touringSedan' ||
      d.kind === 'armoredLimo'
    ) {
      (nearCamera ? host.periodFleet[d.kind].high : host.periodFleet[d.kind].lod).push(
        host.dummy.matrix,
        host.colorScratch,
      );
    } else if (
      host.sculptModelsActive &&
      isSculptAssetVehicleId(d.kind) &&
      host.sculptModels?.pushVehicle(d.kind, host.dummy.matrix, d.hex, police ? 1 : canvas ? 2 : 0, canvas)
    ) {
      /* Detailed GLB vehicle */
    } else {
      (d.kind === 'truck' ? host.trucks : d.kind === 'speedster' ? host.speedsters : host.sedans).push(
        host.dummy.matrix,
        host.colorScratch,
      );
    }
    if (police) placePoliceBeacon(host, dx, dz, yaw, roll, d.kind, !!d.emergency, vehY);
    placeVehicleLights(host, dx, dz, yaw, roll, d.coroner ? 'hearse' : d.kind, dusk, !!d.pullingIn, vehY);
  }

  host.sedans.commit();
  host.trucks.commit();
  host.hearses.commit();
  host.fireEnginesHigh.commit();
  host.fireEnginesLod.commit();
  host.speedsters.commit();
  for (const pair of Object.values(host.periodFleet)) {
    pair.high.commit();
    pair.lod.commit();
  }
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
