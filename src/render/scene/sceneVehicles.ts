import * as THREE from 'three';
import { BLOCK_SIZE, CELL, LANE_OFFSET, STREET_WIDTH } from '../../sim/constants';
import { r01 } from '../../sim/hash';
import { activeCarSlots, MAX_CARS } from '../../sim/traffic';
import type { Vec2, VehicleTypeId, WorldState } from '../../sim/types';
import { kerbside, PARKED_OFFSET } from '../../sim/vehicleNavigation';
import { cityBlockAt, cityStreetInset } from '../../sim/cityLayout';
import { projectVehiclePoint, projectVehiclePose } from '../avenueProjection';
import type { MovingVehicleAudioSource } from '../cityAudio';
import type { GraphicsQuality } from '../graphicsQuality';
import { InstancePool } from '../pool';
import {
  ALL_PERIOD_ROAD_VEHICLES,
  PERIOD_FLEET_PROFILES,
  sculptPeriodVehicleGeometry,
  type PeriodSculptVehicleKind,
} from '../sculptPeriodFleet';
import type { ExtraGlbVehicleKind } from '../sculptGlbVehicle';
import {
  createFireEngineMaterial,
  FIRE_ENGINE_PROFILE,
  sculptFireEngineGeometry,
} from '../sculptVehicles';
import {
  CONVERTIBLE_OCCUPANT_SEATS,
  FIRE_ENGINE_OCCUPANT_SEATS,
  SPEEDSTER_OCCUPANT_SEATS,
} from '../sculptSeatedOccupants';
import { visualStreetSurfaceHeight } from '../streetSurface';
import { TaggedViews } from '../taggedView';
import {
  isTrafficTaxi,
  nextVehicleRoll,
  periodTrafficPaint,
  retainVehicleYaw,
  TAXI_VEHICLE_PAINT,
  trafficBodyForSlot,
} from '../vehicleLivery';
import { vehicleLightGeometry } from '../vehicles';
import { buildCockpitOccupants, type SeatedOccupantInstances } from './sceneCockpits';
import { VEHICLE_GROUND_CLEARANCE, type DriverEntry } from './sceneTypes';

export type PeriodFleetPools = Record<
  PeriodSculptVehicleKind,
  { high: InstancePool; lod: InstancePool }
>;
type SceneVehicleKind = PeriodSculptVehicleKind | 'fireEngine';

function vehicleAudioKind(kind: PeriodSculptVehicleKind): VehicleTypeId {
  if (kind === 'openStakeTruck' || kind === 'armoredBankTruck') return 'truck';
  if (kind === 'checkerCab') return 'coupe';
  if (kind === 'ambulance') return 'panelVan';
  return kind;
}

/** The illuminated insert uses bold dark lettering on amber glass. */
export function createTaxiSignTexture(): THREE.DataTexture {
  const strokes = [
    [14, 12, 22, 12], [18, 12, 18, 4],                                // T
    [24, 4, 28, 12], [28, 12, 32, 4], [25.6, 7.6, 30.4, 7.6],         // A
    [35, 12, 42, 4], [35, 4, 42, 12],                                 // X
    [45.5, 12, 52.5, 12], [49, 12, 49, 4], [45.5, 4, 52.5, 4],        // I
  ];
  const width = 64, height = 16;
  const amber = [255, 214, 116], ink = [54, 32, 16];
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let distance = Infinity;
      for (const [ax, ay, bx, by] of strokes) {
        const dx = bx - ax, dy = by - ay;
        const t = THREE.MathUtils.clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy), 0, 1);
        distance = Math.min(distance, Math.hypot(x - ax - t * dx, y - ay - t * dy));
      }
      const coverage = 1 - THREE.MathUtils.smoothstep(distance, 0.54, 1.36);
      const p = 4 * (y * width + x);
      for (let c = 0; c < 3; c++) pixels[p + c] = Math.round(THREE.MathUtils.lerp(amber[c], ink[c], coverage));
      pixels[p + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(pixels, width, height);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/** Build each road overlay once per renderer, then fill it with vehicle transforms. */
function buildVehicleGroundPool(capacity: number, headlights: boolean): InstancePool {
  const size = 32;
  const pixels = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++) {
    const z = (2 * j + 1) / size - 1;
    for (let i = 0; i < size; i++) {
      const progress = (i + 0.5) / size;
      const x = progress * 2 - 1;
      const capsule = Math.hypot(Math.max(0, Math.abs(x) - 0.43) / 0.57, z);
      // In +X, each beam spreads between the bumper and the end of the pool.
      const beam = Math.abs(Math.abs(z) - 0.35) / (0.27 + progress * 0.29);
      const alpha = headlights
        ? (1 - THREE.MathUtils.smoothstep(beam, 0.1, 1)) * THREE.MathUtils.smoothstep(progress, 0, 0.12)
          * (1 - THREE.MathUtils.smoothstep(progress, 0.19, 1))
        : 1 - THREE.MathUtils.smoothstep(capsule, 0.26, 1);
      const p = 4 * (j * size + i);
      pixels[p] = pixels[p + 1] = pixels[p + 2] = 255;
      pixels[p + 3] = Math.round(255 * alpha);
    }
  }
  const map = new THREE.DataTexture(pixels, size, size);
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  const material = new THREE.MeshBasicMaterial({
    map,
    color: headlights ? 0xffc579 : 0x201d25,
    transparent: true,
    opacity: headlights ? 0.19 : 0.38,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    blending: headlights ? THREE.AdditiveBlending : THREE.NormalBlending,
    toneMapped: false,
  });
  material.addEventListener('dispose', () => map.dispose());
  // Give the shadow's feather enough room to appear just beyond the tyres.
  const geometry = new THREE.PlaneGeometry(headlights ? 1 : 1.12, headlights ? 1 : 1.36).rotateX(-Math.PI / 2);
  const pool = new InstancePool(geometry, material, capacity, { dynamic: true });
  pool.mesh.name = headlights ? 'vehicle-headlamp-road-pools' : 'vehicle-contact-shadows';
  pool.mesh.renderOrder = headlights ? 2 : 1;
  pool.mesh.visible = false;
  return pool;
}

const TRAFFIC_VEHICLE_CAPACITY = MAX_CARS + 384;
const TRAFFIC_SERVICE_CAPACITY = 384;

export function buildSceneTrafficFleetBatch(
  scene: THREE.Scene,
  fleetMaterial: THREE.MeshStandardMaterial,
  periodFleet: PeriodFleetPools,
  kinds: readonly PeriodSculptVehicleKind[],
): void {
  for (const kind of kinds) {
    const cap = kind === 'checkerCab' || kind === 'ambulance' || kind === 'armoredBankTruck' || kind === 'openStakeTruck'
      ? MAX_CARS
      : kind === 'policeCruiser' || kind === 'paddyWagon' ? TRAFFIC_SERVICE_CAPACITY : kind === 'hearse' ? 256 : TRAFFIC_VEHICLE_CAPACITY;
    const high = new InstancePool(sculptPeriodVehicleGeometry(kind, 'high'), fleetMaterial, cap, {
      color: true,
      castShadow: true,
      dynamic: true,
    });
    const lod = new InstancePool(sculptPeriodVehicleGeometry(kind, 'lod'), fleetMaterial, cap, {
      color: true,
      castShadow: false,
      dynamic: true,
    });
    high.mesh.name = `vehicle-${kind}`;
    lod.mesh.name = `vehicle-${kind}-lod`;
    high.mesh.visible = lod.mesh.visible = false;
    periodFleet[kind] = { high, lod };
    scene.add(high.mesh);
    scene.add(lod.mesh);
  }
}

/** Swap a single period-fleet high-detail pool to a loaded GLB model without disposing shared fleetMaterial. */
export function replacePeriodFleetHighPool(
  scene: THREE.Scene,
  periodFleet: PeriodFleetPools,
  kind: PeriodSculptVehicleKind,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
): InstancePool | null {
  const pair = periodFleet[kind];
  if (!pair) return null;
  const previous = pair.high;
  previous.mesh.removeFromParent();
  previous.mesh.dispose();
  previous.mesh.geometry.dispose();
  const next = new InstancePool(geometry, material, previous.capacity, {
    color: false,
    castShadow: true,
    dynamic: true,
  });
  next.mesh.name = `vehicle-${kind}`;
  next.mesh.visible = false;
  pair.high = next;
  scene.add(next.mesh);
  return next;
}

/** Swap the fire-engine high-detail pool to a loaded GLB model without disposing shared fleetMaterial. */
export function replaceFireEngineHighPool(
  scene: THREE.Scene,
  previous: InstancePool,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
): InstancePool {
  previous.mesh.removeFromParent();
  previous.mesh.dispose();
  previous.mesh.geometry.dispose();
  const next = new InstancePool(geometry, material, previous.capacity, {
    color: false,
    castShadow: true,
    dynamic: true,
  });
  next.mesh.name = 'vehicle-fire-engine';
  next.mesh.visible = false;
  scene.add(next.mesh);
  return next;
}

/** Create the dedicated high-detail FBI car pool once `FBIcar.glb` has loaded. */
export function createFbiCarHighPool(
  scene: THREE.Scene,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  capacity = 64,
): InstancePool {
  const pool = new InstancePool(geometry, material, capacity, {
    color: false,
    castShadow: true,
    dynamic: true,
  });
  pool.mesh.name = 'vehicle-fbi-car';
  pool.mesh.visible = false;
  scene.add(pool.mesh);
  return pool;
}

/** Create an extra GLB visual-variant traffic/service pool once its asset has loaded. */
export function createExtraGlbVehiclePool(
  scene: THREE.Scene,
  kind: ExtraGlbVehicleKind,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  capacity = kind === 'firetruck' ? 32 : MAX_CARS,
): InstancePool {
  const pool = new InstancePool(geometry, material, capacity, {
    color: false,
    castShadow: true,
    dynamic: true,
  });
  pool.mesh.name = `vehicle-${kind}`;
  pool.mesh.visible = false;
  scene.add(pool.mesh);
  return pool;
}

function ambientExtraGlbVariant(
  slot: number,
  body: PeriodSculptVehicleKind,
): ExtraGlbVehicleKind | null {
  if (body === 'truck') {
    const roll = r01(slot, 741);
    if (roll < 0.24) return 'bus';
    if (roll < 0.62) return 'deliverytruck';
    return null;
  }
  if (body === 'openStakeTruck') {
    const roll = r01(slot, 742);
    if (roll < 0.32) return 'dumptruck';
    if (roll < 0.64) return 'pickuptruck';
    if (roll < 0.80) return 'towtruck';
    return null;
  }
  if (body === 'panelVan') {
    return r01(slot, 743) < 0.5 ? 'van' : null;
  }
  if (body === 'coupe' || body === 'touringSedan') {
    return r01(slot, 744) < 0.28 ? 'convertible' : null;
  }
  return null;
}

function oddKeyHash(key: string): boolean {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return ((h >>> 0) & 1) === 1;
}

export function buildSceneTrafficBase(
  scene: THREE.Scene,
  headlampMat: THREE.MeshBasicMaterial,
  taillightMat: THREE.MeshBasicMaterial,
  taxiSignMat: THREE.MeshBasicMaterial,
  beaconMat: THREE.MeshBasicMaterial,
): ReturnType<typeof buildCockpitOccupants> & {
  fleetMaterial: THREE.MeshStandardMaterial;
  fireEnginesHigh: InstancePool;
  fireEnginesLod: InstancePool;
  fbiCarsHigh?: InstancePool;
  extraGlbVehicles?: Partial<Record<ExtraGlbVehicleKind, InstancePool>>;
  periodFleet: PeriodFleetPools;
  headlamps: InstancePool;
  taillights: InstancePool;
  taxiSigns: InstancePool;
  policeBeacons: InstancePool;
  contactShadows: InstancePool;
  headlampRoadPools: InstancePool;
} {
  const fleetMaterial = createFireEngineMaterial();
  const capacity = TRAFFIC_VEHICLE_CAPACITY;
  const fireEnginesHigh = new InstancePool(sculptFireEngineGeometry('high'), fleetMaterial, 32, {
    color: true,
    castShadow: true,
    dynamic: true,
  });
  const fireEnginesLod = new InstancePool(sculptFireEngineGeometry('lod'), fleetMaterial, 64, {
    color: true,
    castShadow: false,
    dynamic: true,
  });
  const periodFleet = {} as PeriodFleetPools;
  fireEnginesHigh.mesh.name = 'vehicle-fire-engine';
  fireEnginesLod.mesh.name = 'vehicle-fire-engine-lod';
  const headlamps = new InstancePool(vehicleLightGeometry(), headlampMat, capacity, { dynamic: true });
  const taillights = new InstancePool(vehicleLightGeometry(), taillightMat, capacity, { dynamic: true });
  // The two X faces sit 4 mm ahead of the sculpted lens and leave the black housing exposed.
  const taxiLens = new THREE.BoxGeometry(0.258, 0.088, 0.484);
  const normals = taxiLens.getAttribute('normal'), uvs = taxiLens.getAttribute('uv');
  for (let i = 0; i < normals.count; i++) {
    if (normals.getX(i) === 0) uvs.setXY(i, 0, 0);
  }
  const taxiSigns = new InstancePool(taxiLens, taxiSignMat, capacity, { dynamic: true });
  const policeBeacons = new InstancePool(new THREE.SphereGeometry(0.09, 8, 6), beaconMat, capacity, { dynamic: true, color: true });
  const contactShadows = buildVehicleGroundPool(capacity, false);
  const headlampRoadPools = buildVehicleGroundPool(capacity, true);
  const cockpits = buildCockpitOccupants(scene, 3 * capacity, 2 * (fireEnginesHigh.capacity + fireEnginesLod.capacity));
  for (const p of [fireEnginesHigh, fireEnginesLod, headlamps, taillights,
    taxiSigns, policeBeacons, contactShadows, headlampRoadPools]) {
    scene.add(p.mesh);
  }
  return {
    fleetMaterial,
    fireEnginesHigh,
    fireEnginesLod,
    periodFleet,
    headlamps,
    taillights,
    taxiSigns,
    policeBeacons,
    contactShadows,
    headlampRoadPools,
    ...cockpits,
  };
}

export function buildSceneTraffic(
  scene: THREE.Scene,
  headlampMat: THREE.MeshBasicMaterial,
  taillightMat: THREE.MeshBasicMaterial,
  taxiSignMat: THREE.MeshBasicMaterial,
  beaconMat: THREE.MeshBasicMaterial,
): ReturnType<typeof buildCockpitOccupants> & {
  fireEnginesHigh: InstancePool;
  fireEnginesLod: InstancePool;
  fbiCarsHigh?: InstancePool;
  extraGlbVehicles?: Partial<Record<ExtraGlbVehicleKind, InstancePool>>;
  periodFleet: PeriodFleetPools;
  headlamps: InstancePool;
  taillights: InstancePool;
  taxiSigns: InstancePool;
  policeBeacons: InstancePool;
  contactShadows: InstancePool;
  headlampRoadPools: InstancePool;
} {
  const { fleetMaterial, ...built } = buildSceneTrafficBase(scene, headlampMat, taillightMat, taxiSignMat, beaconMat);
  buildSceneTrafficFleetBatch(scene, fleetMaterial, built.periodFleet, ALL_PERIOD_ROAD_VEHICLES);
  return built;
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
  drivers: DriverEntry[];
  audioVehicles?: MovingVehicleAudioSource[];
  standingCars: { x: number; y: number }[];
  pulledIn: Map<string, number>;
  pullDir?: Map<string, 1 | -1>;
  kerbScratch: { x: number; y: number };
  lastVehicleYaw: Map<string, number>;
  lastVehiclePose?: Map<string, { x: number; z: number; yaw: number; pulling?: boolean }>;
  activeVehicleYaw: Set<string>;
  fireEnginesHigh: InstancePool;
  fireEnginesLod: InstancePool;
  fbiCarsHigh?: InstancePool;
  extraGlbVehicles?: Partial<Record<ExtraGlbVehicleKind, InstancePool>>;
  periodFleet: PeriodFleetPools;
  headlamps: InstancePool;
  taillights: InstancePool;
  taxiSigns: InstancePool;
  policeBeacons: InstancePool;
  contactShadows?: InstancePool;
  headlampRoadPools?: InstancePool;
  openCarDrivers?: SeatedOccupantInstances;
  openCarPassengers?: SeatedOccupantInstances;
  fireCabCrew?: SeatedOccupantInstances;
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
  kind: SceneVehicleKind,
): { frontX: number; frontY: number; rearX: number; rearY: number } {
  const halfL = profile.length * 0.5;
  const boxyRear =
    kind === 'paddyWagon' ||
    kind === 'panelVan' ||
    kind === 'truck' ||
    kind === 'openStakeTruck' ||
    kind === 'armoredBankTruck' ||
    kind === 'ambulance' ||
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
  kind: SceneVehicleKind,
  dusk: number,
  pullingIn: boolean,
  baseY = VEHICLE_GROUND_CLEARANCE,
): void {
  if (dusk <= 0.02) return;
  const profile = kind === 'fireEngine' ? host.vehicleProfile(kind) : PERIOD_FLEET_PROFILES[kind];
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

/** Road overlays follow heading and road height independently of body roll. */
function placeVehicleGroundEffects(
  host: SceneVehiclesHost,
  x: number,
  z: number,
  yaw: number,
  kind: SceneVehicleKind,
  hasRoadLight: boolean,
  kerbTilt = 0,
  kerbHeight?: number,
): void {
  if (!host.streetsOpen || (!host.contactShadows && !host.headlampRoadPools)) return;
  const profile = kind === 'fireEngine' ? host.vehicleProfile(kind) : PERIOD_FLEET_PROFILES[kind];
  const dummy = host.dummy;
  if (host.contactShadows) {
    const ground = kerbHeight ?? visualStreetSurfaceHeight(host.world, x, z);
    dummy.position.set(x, ground + 0.035, z);
    dummy.rotation.set(kerbTilt, yaw, 0, 'YXZ');
    dummy.scale.set(profile.length, 1, profile.width);
    dummy.updateMatrix();
    host.contactShadows.push(dummy.matrix);
  }
  if (hasRoadLight && host.headlampRoadPools) {
    const length = 6.5;
    const offset = profile.nose + length * 0.5;
    const lx = x + Math.cos(yaw) * offset;
    const lz = z - Math.sin(yaw) * offset;
    dummy.position.set(lx, visualStreetSurfaceHeight(host.world, lx, lz) + 0.04, lz);
    dummy.rotation.set(0, yaw, 0, 'YXZ');
    dummy.scale.set(length, 1, profile.width * 2.1);
    dummy.updateMatrix();
    host.headlampRoadPools.push(dummy.matrix);
  }
  dummy.scale.setScalar(1);
}

function placeTaxiSign(
  host: SceneVehiclesHost,
  x: number,
  z: number,
  yaw: number,
  roll: number,
  baseY = VEHICLE_GROUND_CLEARANCE,
): void {
  const pos = localOffsetToVehicleWorld(x, baseY, z, yaw, roll, 0.28, 1.89, 0);
  host.dummy.position.set(pos.x, pos.y, pos.z);
  host.dummy.rotation.set(roll, yaw, 0, 'YXZ');
  host.dummy.scale.setScalar(1);
  host.dummy.updateMatrix();
  host.taxiSigns.push(host.dummy.matrix);
}

function placeServiceBeacon(
  host: SceneVehiclesHost,
  x: number,
  z: number,
  yaw: number,
  roll: number,
  kind: 'ambulance' | 'coupe' | 'policeCruiser' | 'paddyWagon',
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
  const profile = PERIOD_FLEET_PROFILES[kind];
  const bx = profile.beaconX ?? 0;
  const roof = profile.beaconY ?? profile.height + 0.05;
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

const WOOL_COATS = [0x695b49, 0x425050, 0x616054, 0x443b38, 0x62556b, 0x3a4b3d, 0x78644d, 0x4b4b56];
const CHARCOAL_COAT = new THREE.Color(0x373634);

function placeCockpitSeat(
  host: SceneVehiclesHost,
  pool: SeatedOccupantInstances | undefined,
  x: number, y: number, z: number, yaw: number, roll: number,
  seat: readonly [number, number, number],
  pose?: 0 | 1,
): void {
  if (!pool) return;
  const at = localOffsetToVehicleWorld(x, y, z, yaw, roll, ...seat);
  host.dummy.position.set(at.x, at.y, at.z);
  host.dummy.rotation.set(roll, yaw, 0, 'YXZ');
  host.dummy.scale.setScalar(1);
  host.dummy.updateMatrix();
  pool.push(host.dummy.matrix, host.colorScratch, pose);
}

export function refreshSceneTraffic(host: SceneVehiclesHost, dusk: number, camera = host.camera): void {
  const w = host.world;
  const night = dusk > 0.02 && host.streetsOpen;
  const roadLightsOn = dusk > 0.05 && host.streetsOpen;

  host.fireEnginesHigh.reset();
  host.fireEnginesLod.reset();
  host.fbiCarsHigh?.reset();
  if (host.extraGlbVehicles) {
    for (const pool of Object.values(host.extraGlbVehicles)) pool?.reset();
  }
  for (const pair of Object.values(host.periodFleet)) {
    pair.high.reset();
    pair.lod.reset();
  }
  host.headlamps.reset();
  host.taillights.reset();
  host.taxiSigns.reset();
  host.policeBeacons.reset();
  host.contactShadows?.reset();
  host.headlampRoadPools?.reset();
  host.openCarDrivers?.reset();
  host.fireCabCrew?.reset();
  host.activeVehicleYaw.clear();

  const groundReach = host.groundReach();
  const carReach = groundReach + BLOCK_SIZE, carCx = host.target.x, carCz = host.target.z;
  const audioReach = groundReach * 1.35;
  const mainView = camera === host.camera;
  const isInView = (x: number, z: number) => !mainView ||
    (Math.abs(x - carCx) <= carReach && Math.abs(z - carCz) <= carReach) || host.tagged.contains(x, z);
  const detailedReachSq = (BLOCK_SIZE * 1.8) ** 2;
  const isNear = (x: number, z: number) =>
    (x - carCx) ** 2 + (z - carCz) ** 2 <= detailedReachSq || host.tagged.contains(x, z);
  const detailedBodies = host.graphicsQuality !== 'light';

  if (mainView && host.audioVehicles) host.audioVehicles.length = 0;
  const minute = w.minute + host.subMinute;
  for (const { car: c, slot: carIndex } of activeCarSlots(w, minute)) {
    const out = host.standingCars.length ? edgeOutVehicle(host.standingCars, c) : 0;
    const simX = c.axisX ? c.x : c.x - out;
    const simZ = c.axisX ? c.y - out : c.y;
    const vp = projectVehiclePoint(w, simX, simZ, c.axisX);
    const x = vp.x;
    const z = vp.y;
    if (!isInView(x, z)) continue;
    const taxi = !c.truck && isTrafficTaxi(carIndex);
    const body = trafficBodyForSlot(carIndex, c.truck, taxi, minute);
    const nominalYaw = c.axisX ? (c.dir > 0 ? 0 : Math.PI) : c.dir > 0 ? -Math.PI / 2 : Math.PI / 2;

    const trafficKey = `t:${carIndex}`;
    const yaw = resolveVisualVehicleYaw(host, trafficKey, x, z, nominalYaw, !c.halted, 0);
    if (mainView && host.audioVehicles && !c.halted && Math.abs(x - carCx) <= audioReach && Math.abs(z - carCz) <= audioReach) {
      const mps = Math.max(1.5, c.speed * 1.8);
      host.audioVehicles.push({
        key: trafficKey,
        kind: vehicleAudioKind(body),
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
    const paint = taxi ? TAXI_VEHICLE_PAINT : body === 'ambulance' || body === 'armoredBankTruck' ? 0xffffff
      : periodTrafficPaint(c.color, carIndex);
    const nearCamera = (detailedBodies || body === 'speedster') && isNear(x, z);
    const extraKind = detailedBodies && nearCamera ? ambientExtraGlbVariant(carIndex, body) : null;
    const extraPool = extraKind ? host.extraGlbVehicles?.[extraKind] : undefined;
    if (extraPool) {
      extraPool.push(host.dummy.matrix);
      if (extraKind === 'convertible' && host.streetsOpen) {
        const woolIndex = (carIndex * 5) % WOOL_COATS.length;
        host.colorScratch.setHex(WOOL_COATS[woolIndex]);
        placeCockpitSeat(host, host.openCarDrivers, x, VEHICLE_GROUND_CLEARANCE, z, yaw, roll, CONVERTIBLE_OCCUPANT_SEATS.driver);
        host.colorScratch.setHex(WOOL_COATS[(woolIndex + 3) % WOOL_COATS.length]);
        placeCockpitSeat(host, host.openCarPassengers, x, VEHICLE_GROUND_CLEARANCE, z, yaw, roll, CONVERTIBLE_OCCUPANT_SEATS.passenger);
        if ((carIndex * 11 + 5) % 7 < 3) {
          host.colorScratch.setHex(WOOL_COATS[(woolIndex + 5) % WOOL_COATS.length]);
          placeCockpitSeat(host, host.openCarPassengers, x, VEHICLE_GROUND_CLEARANCE, z, yaw, roll, CONVERTIBLE_OCCUPANT_SEATS.rearRight);
        }
      }
    } else {
      const pool = detailedBodies && nearCamera ? host.periodFleet[body].high : host.periodFleet[body].lod;
      pool.push(host.dummy.matrix, host.colorScratch.setHex(paint));
    }
    if (!extraPool && body === 'speedster' && host.streetsOpen) {
      const woolIndex = (carIndex * 5) % WOOL_COATS.length;
      host.colorScratch.setHex(WOOL_COATS[woolIndex]);
      placeCockpitSeat(host, host.openCarDrivers, x, VEHICLE_GROUND_CLEARANCE, z, yaw, roll, SPEEDSTER_OCCUPANT_SEATS.driver);
      if ((carIndex * 7 + 3) % 11 < 5) {
        host.colorScratch.setHex(WOOL_COATS[(woolIndex + 3) % WOOL_COATS.length]);
        placeCockpitSeat(host, host.openCarPassengers, x, VEHICLE_GROUND_CLEARANCE, z, yaw, roll, SPEEDSTER_OCCUPANT_SEATS.passenger);
      }
    }
    if (taxi && night) placeTaxiSign(host, x, z, yaw, roll);
    if (night && body === 'ambulance') placeServiceBeacon(host, x, z, yaw, roll, body, !c.halted);
    if (night) placeVehicleLights(host, x, z, yaw, roll, body, dusk, false);
    placeVehicleGroundEffects(host, x, z, yaw, body, roadLightsOn);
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
    if (!isInView(dx, dz)) continue;
    const kind = d.coroner ? 'hearse' : d.kind;
    const pulled = host.pulledIn.get(d.carKey) ?? 0;
    const yaw = resolveVisualVehicleYaw(host, d.carKey, dx, dz, d.facing - Math.PI / 2, !!d.moving, pulled);
    const { vehY, kerbTilt, hLeft, hRight } = computeVehicleKerbPose(
      w,
      dx,
      dz,
      yaw,
      host.vehicleProfile(kind).width,
      pulled,
    );
    const roll = nextSceneVehicleRoll(host, d.carKey, yaw, !!d.moving) + kerbTilt;
    host.dummy.position.set(dx, vehY, dz);
    host.dummy.rotation.set(roll, yaw, 0, 'YXZ');
    host.dummy.scale.setScalar(1);
    host.dummy.updateMatrix();
    host.colorScratch.setHex(d.hex);
    const nearCamera = (detailedBodies || kind === 'speedster' || kind === 'fireEngine') && isNear(dx, dz);
    const detailed = detailedBodies && nearCamera;
    const useExtraFiretruck = kind === 'fireEngine' && detailed && !!host.extraGlbVehicles?.firetruck && oddKeyHash(d.carKey);
    if (kind === 'fireEngine') {
      if (useExtraFiretruck) {
        host.extraGlbVehicles!.firetruck!.push(host.dummy.matrix);
      } else {
        (detailed ? host.fireEnginesHigh : host.fireEnginesLod).push(host.dummy.matrix, host.colorScratch);
      }
      placeFireBeacon(host, dx, dz, yaw, roll, !!d.emergency, vehY);
    } else if (detailed && (d.role === 'fbi' || d.role === 'fbiHead') && host.fbiCarsHigh) {
      host.fbiCarsHigh.push(host.dummy.matrix);
    } else if (detailed && d.delivery && host.extraGlbVehicles?.deliverytruck && oddKeyHash(d.carKey)) {
      host.extraGlbVehicles.deliverytruck.push(host.dummy.matrix);
    } else {
      (detailed ? host.periodFleet[kind].high : host.periodFleet[kind].lod).push(
        host.dummy.matrix,
        host.colorScratch,
      );
    }
    if (host.streetsOpen && kind === 'speedster') {
      const occupants = d.occupants ?? Number(!!(d.moving || d.pullingIn));
      if (occupants > 0) {
        host.colorScratch.setHex(d.driverHex ?? d.hex).lerp(CHARCOAL_COAT, 0.73);
        placeCockpitSeat(host, host.openCarDrivers, dx, vehY, dz, yaw, roll, SPEEDSTER_OCCUPANT_SEATS.driver);
      }
      if (occupants > 1) {
        host.colorScratch.setHex(d.passengerHex ?? 0x686552).multiplyScalar(0.79);
        placeCockpitSeat(host, host.openCarPassengers, dx, vehY, dz, yaw, roll, SPEEDSTER_OCCUPANT_SEATS.passenger);
      }
    }
    // A parked engine can keep its warning beacon on after its crew has dismounted.
    if (host.streetsOpen && nearCamera && kind === 'fireEngine' && !useExtraFiretruck && (d.moving || (d.occupants ?? Number(!!d.emergency)) > 0)) {
      host.colorScratch.setHex(0xffffff);
      placeCockpitSeat(host, host.fireCabCrew, dx, vehY, dz, yaw, roll, FIRE_ENGINE_OCCUPANT_SEATS.driver, 0);
      placeCockpitSeat(host, host.fireCabCrew, dx, vehY, dz, yaw, roll, FIRE_ENGINE_OCCUPANT_SEATS.officer, 1);
    }
    if (kind === 'policeCruiser' || kind === 'paddyWagon' ||
      (kind === 'coupe' && (d.role === 'police' || d.role === 'policeChief'))) {
      placeServiceBeacon(host, dx, dz, yaw, roll, kind, !!d.emergency, vehY);
    }
    if (night) placeVehicleLights(host, dx, dz, yaw, roll, kind, dusk, !!d.pullingIn, vehY);
    placeVehicleGroundEffects(host, dx, dz, yaw, kind, roadLightsOn, kerbTilt,
      pulled > 0.01 ? (hLeft + hRight) * 0.5 : undefined);
  }

  host.openCarDrivers?.commit(host.streetsOpen);
  host.fireCabCrew?.commit(host.streetsOpen);
  host.fireEnginesHigh.commit(true);
  host.fireEnginesLod.commit(true);
  host.fireEnginesHigh.mesh.visible = host.streetsOpen && host.fireEnginesHigh.mesh.count > 0;
  host.fireEnginesLod.mesh.visible = host.streetsOpen && host.fireEnginesLod.mesh.count > 0;
  if (host.fbiCarsHigh) {
    host.fbiCarsHigh.commit(true);
    host.fbiCarsHigh.mesh.visible = host.streetsOpen && host.fbiCarsHigh.mesh.count > 0;
  }
  if (host.extraGlbVehicles) {
    for (const pool of Object.values(host.extraGlbVehicles)) {
      if (!pool) continue;
      pool.commit(true);
      pool.mesh.visible = host.streetsOpen && pool.mesh.count > 0;
    }
  }
  for (const pair of Object.values(host.periodFleet)) {
    pair.high.commit(true);
    pair.lod.commit(true);
    pair.high.mesh.visible = host.streetsOpen && pair.high.mesh.count > 0;
    pair.lod.mesh.visible = host.streetsOpen && pair.lod.mesh.count > 0;
  }
  host.headlamps.commit(true);
  host.taillights.commit(true);
  host.taxiSigns.commit(true);
  host.policeBeacons.commit(true);
  if (host.contactShadows) {
    host.contactShadows.commit(true);
    host.contactShadows.mesh.visible = host.streetsOpen;
  }
  if (host.headlampRoadPools) {
    host.headlampRoadPools.commit(true);
    host.headlampRoadPools.mesh.visible = roadLightsOn;
    const material = host.headlampRoadPools.mesh.material as THREE.MeshBasicMaterial;
    material.opacity = 0.19 * THREE.MathUtils.smoothstep(dusk, 0.05, 0.78);
  }
  retainVehicleYaw(host.lastVehicleYaw, host.activeVehicleYaw);
  if (host.lastVehiclePose) {
    for (const key of host.lastVehiclePose.keys()) {
      if (!host.activeVehicleYaw.has(key)) host.lastVehiclePose.delete(key);
    }
  }
  host.headlamps.mesh.visible = night;
  host.taillights.mesh.visible = night;
  host.taxiSigns.mesh.visible = night;
}
