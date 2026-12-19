import * as THREE from 'three';
import { BLOCK_SIZE } from '../../sim/constants';
import type { Block, ID, PersonRole, VehicleTypeId } from '../../sim/types';
import { InstancePool } from '../pool';
import { riverCrossing } from '../riverBanks';
import { PAVE_W, rint } from '../util';

export type OverlayKind =
  | 'territory'
  | 'landValue'
  | 'security'
  | 'hostility'
  | 'crime'
  | 'events'
  | 'lieutenant';

/** Placed wall extents retained for the architecture review tools. */
export interface PlacedMass {
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  d: number;
  yaw: number;
}

export interface TerritoryOutline {
  x: number;
  z: number;
  halfW: number;
  halfD: number;
  radiusX: number;
  radiusZ: number;
  colors: string[];
  inner: boolean;
}

export interface PickResult {
  buildingId: ID | null;
  blockId: ID | null;
  personId: ID | null;
  point: { x: number; y: number };
}

export interface DriverEntry {
  x: number;
  z: number;
  facing: number;
  hex: number;
  kind: VehicleTypeId;
  /** Actual seated riders in an open cockpit, including a stationary driver. */
  occupants?: number;
  driverHex?: number;
  passengerHex?: number;
  role?: PersonRole;
  delivery?: boolean;
  moving?: boolean;
  coroner?: boolean;
  carKey: string;
  emergency?: boolean;
  pullingIn?: boolean;
}

export type Placements = {
  pool: InstancePool;
  matrices: Float32Array;
  colors: Float32Array | null;
  count: number;
};

export type RoomItem = {
  pool: InstancePool;
  m: number[];
  r: number;
  g: number;
  b: number;
};

/** An opened mass waiting to be furnished when the camera comes near. */
export type QueuedRooms = {
  x: number;
  z: number;
  px: number;
  pz: number;
  yaw: number;
  light: number;
  massIndex: number;
  id: number;
  cls: string;
  typeId: string;
  dx: number;
  dz: number;
  w: number;
  d: number;
  floor: number;
  top: number;
  multiStorey: boolean;
  items?: RoomItem[];
};

export const PX_PER_METRE = 2;
export const MAX_AGENTS = 3600;
/** Original street imagery uses 2:1 ground diagonals: sin(elevation) = 1/2. */
export const CAMERA_ELEVATION = Math.PI / 6;
/** Half-width of a block's pavement slab. */
export const SLAB_HALF = BLOCK_SIZE / 2 + PAVE_W;
export const TERRITORY_CORNER_STEPS = 6;
/** Keep tyre soles just clear of the road, in metres. */
export const VEHICLE_GROUND_CLEARANCE = 0.008;
/** How far round a watched person the Tagged inset needs its street furniture. */
export const TAGGED_FURNITURE_REACH = 90;

export const COAT_COLORS = [0x7a6a52, 0x5f6650, 0x3f4a63, 0x6b3a35, 0xa8926d, 0x45464c, 0x8c8a86, 0x5a4a3c];
export const AWNING_COLORS = [0x2f4636, 0x5a2b28, 0x2c3a56, 0x6a5322, 0x7a6a52, 0x39383a, 0x8a3b2c, 0x3f5a4a, 0x6b4a6a, 0xa08452];
const awningScratch = new THREE.Color();

/** Cornices, copings and porticoes are weathered soot-darkened stone, never glowing chalk. */
export const STONE = new THREE.Color(0.42, 0.39, 0.35);
export const RUSTIC_STONE = new THREE.Color(0.35, 0.32, 0.28);
/** Painted shopfront joinery: the period ran to dark, glossy colours. */
export const SHOP_PAINT = [0x4a6b52, 0x8c5a4a, 0x50607e, 0x9a8656, 0x6d5a48, 0x7a6f62, 0x5c4e6b, 0x8a7a5c];

export function avenueRoadway(b: Block | undefined): boolean {
  return riverCrossing(b);
}

export function snapshotPlacements(pool: InstancePool): Placements {
  const mesh = pool.mesh, count = mesh.count;
  return {
    pool,
    count,
    matrices: (mesh.instanceMatrix.array as Float32Array).slice(0, count * 16),
    colors: mesh.instanceColor ? (mesh.instanceColor.array as Float32Array).slice(0, count * 3) : null,
  };
}

const cullMatrix = new THREE.Matrix4(), cullColor = new THREE.Color();

export function refillNear(p: Placements, centres: [number, number, number][]): void {
  p.pool.reset();
  for (let i = 0; i < p.count; i++) {
    const px = p.matrices[i * 16 + 12], pz = p.matrices[i * 16 + 14];
    if (!centres.some(([x, z, reach]) => Math.abs(px - x) <= reach && Math.abs(pz - z) <= reach)) continue;
    cullMatrix.fromArray(p.matrices, i * 16);
    if (p.colors) cullColor.fromArray(p.colors, i * 3);
    p.pool.push(cullMatrix, p.colors ? cullColor : undefined);
  }
  p.pool.commit();
}

export function rpickColor(id: number, salt: number): THREE.Color {
  return awningScratch.setHex(AWNING_COLORS[rint(id, salt, AWNING_COLORS.length)]);
}
