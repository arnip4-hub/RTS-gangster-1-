import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { prepareSculptCoupeRoof } from './sculptCoupeRoof';
import { FIRE_ENGINE_CHARCOAL_PAINT, FIRE_ENGINE_TRIM_PAINT } from './vehicleLivery';
import { paintedVehicleMaterial, prepareVehicleBodyPaint, vehiclePaintPixels } from './vehiclePaint';
import { VEHICLE_PROFILE } from './vehicles';

export type SculptAssetVehicleId = 'coupe' | 'truck' | 'speedster';
export const SCULPT_VEHICLE_KINDS: SculptAssetVehicleId[] = ['coupe', 'truck', 'speedster'];
export function isSculptAssetVehicleId(kind: string): kind is SculptAssetVehicleId {
  return kind === 'coupe' || kind === 'truck' || kind === 'speedster';
}
export const SCULPT_VEHICLE_PROFILE: Record<
  SculptAssetVehicleId,
  (typeof VEHICLE_PROFILE)[SculptAssetVehicleId]
> = {
  coupe: VEHICLE_PROFILE.coupe,
  truck: VEHICLE_PROFILE.truck,
  // The supplied sporting car has its fabric roof raised. Picking and markers
  // must include it instead of using the procedural open car's low windscreen.
  speedster: { ...VEHICLE_PROFILE.speedster, height: 1.72 },
};

/** Envelope and cowl lamp anchor for the 1920s open-cab municipal pumper-ladder. */
export const FIRE_ENGINE_PROFILE = {
  length: 6.10,
  width: 2.02,
  height: 2.08,
  nose: 2.86,
  lampY: 1.04,
  beaconX: 0.92,
  beaconY: 1.68,
} as const;

interface FirePart {
  geometry: THREE.BufferGeometry;
  color: number;
  paint?: boolean;
}

const TYRE_BLACK = 0x1b1b1d;
const CHARCOAL = FIRE_ENGINE_CHARCOAL_PAINT;
const BRASS = FIRE_ENGINE_TRIM_PAINT;
const STEEL = 0x5c6268;
const GLASS = 0x57717b;
const LEATHER = 0x3b2419;
const LADDER_WOOD = 0xb88644;
const LADDER_RUNG = 0xc99b59;
const HOSE_CANVAS = 0xcabfa0;
const HOSE_CANVAS_ALT = 0xb5a889;
const RUBY_LENS = 0xb51620;
const PAINT_CARRIER = 0xf4f0e8;

function fBox(
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  color: number,
  paint = false,
  radius = 0.022,
): FirePart {
  const geometry = new RoundedBoxGeometry(w, h, d, 1, Math.min(radius, w / 3, h / 3, d / 3));
  geometry.translate(x, y, z);
  return { geometry, color, paint };
}

function fCylinder(
  radiusTop: number,
  radiusBottom: number,
  height: number,
  x: number,
  y: number,
  z: number,
  color: number,
  axis: 'x' | 'y' | 'z' = 'y',
  radialSegments = 14,
  paint = false,
): FirePart {
  const geometry = new THREE.CylinderGeometry(radiusTop, radiusBottom, height, radialSegments);
  if (axis === 'z') geometry.rotateX(Math.PI / 2);
  if (axis === 'x') geometry.rotateZ(Math.PI / 2);
  geometry.translate(x, y, z);
  return { geometry, color, paint };
}

function mergeFireEngineParts(parts: FirePart[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const tint: number[] = [];
  const bodyPaint: number[] = [];

  for (const part of parts) {
    const geo = part.geometry.index ? part.geometry.toNonIndexed() : part.geometry;
    const pos = geo.getAttribute('position');
    const normal = geo.getAttribute('normal');
    const color = new THREE.Color(part.color);
    const paintFlag = part.paint ? 1 : 0;
    for (let i = 0; i < pos.count; i++) {
      const nx = normal.getX(i);
      const ny = normal.getY(i);
      const nz = normal.getZ(i);
      const nLen = Math.hypot(nx, ny, nz) || 1;
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      normals.push(nx / nLen, ny / nLen, nz / nLen);
      colors.push(color.r, color.g, color.b);
      tint.push(paintFlag);
      bodyPaint.push(paintFlag);
    }
    if (geo !== part.geometry) geo.dispose();
    part.geometry.dispose();
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('aTint', new THREE.Float32BufferAttribute(tint, 1));
  geometry.setAttribute('aBodyPaint', new THREE.Float32BufferAttribute(bodyPaint, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * Sculpted 1920s American LaFrance / Ahrens-Fox inspired open-cab pumper-ladder:
 * - `'high'`: full detail near camera (spoked wheels, engine louvers, midship pump gauges/valves,
 *   9-rung side extension ladders, brass fire bell, ruby warning lamp, multi-layer canvas hose bed).
 * - `'lod'`: clean simplified silhouette for distant views / light graphics.
 * Grounded at `y = 0`, forward along `+X`.
 */
export function sculptFireEngineGeometry(detail: 'high' | 'lod' = 'high'): THREE.BufferGeometry {
  const high = detail === 'high';
  const seg = high ? 16 : 8;
  const parts: FirePart[] = [];

  const axles: readonly [number, number] = [-1.96, 1.98];
  const wheelRadius = 0.44;
  const halfTrack = 0.90;

  // 1. Spoked red/brass artillery wheels, swept dark charcoal fenders, and brass-edged running boards.
  for (const ax of axles) {
    for (const side of [-1, 1]) {
      const z = side * halfTrack;
      // Rubber tyre + painted vermilion rim + brass hubcap
      parts.push(fCylinder(wheelRadius, wheelRadius, 0.18, ax, wheelRadius, z, TYRE_BLACK, 'z', seg));
      parts.push(fCylinder(wheelRadius * 0.68, wheelRadius * 0.68, 0.19, ax, wheelRadius, z, PAINT_CARRIER, 'z', seg, true));
      parts.push(fCylinder(wheelRadius * 0.24, wheelRadius * 0.24, 0.22, ax, wheelRadius, z, BRASS, 'z', seg));
      if (high) {
        for (let s = 0; s < 4; s++) {
          const spoke = new THREE.BoxGeometry(0.042, wheelRadius * 1.24, 0.20);
          spoke.rotateZ((s * Math.PI) / 4);
          spoke.translate(ax, wheelRadius, z);
          parts.push({ geometry: spoke, color: PAINT_CARRIER, paint: true });
        }
      }
      // Swept charcoal mudguard arch
      const fender = new THREE.TorusGeometry(wheelRadius + 0.08, 0.072, high ? 6 : 4, high ? 18 : 10, Math.PI);
      fender.translate(ax, wheelRadius + 0.03, z);
      parts.push({ geometry: fender, color: CHARCOAL });
    }
  }

  // Heavy chassis frame + dark charcoal running boards with brass trim molding
  parts.push(fBox(5.68, 0.16, 1.36, -0.02, 0.43, 0, CHARCOAL));
  for (const side of [-1, 1]) {
    parts.push(fBox(3.52, 0.07, 0.34, 0.01, 0.37, side * 0.86, CHARCOAL));
    parts.push(fBox(3.54, 0.035, 0.035, 0.01, 0.39, side * 1.02, BRASS, false, 0.006));
  }

  // 2. Long louvered hood, vertical brass radiator grille, bumper, and twin brass headlamps.
  parts.push(fBox(1.52, 0.66, 1.38, 1.98, 0.92, 0, PAINT_CARRIER, true, 0.055));
  for (const side of [-1, 1]) {
    // Gold-leaf beltline stripe along hood & cowl
    parts.push(fBox(2.12, 0.035, 0.02, 1.66, 1.06, side * 0.70, BRASS, false, 0.004));
    if (high) {
      for (let i = 0; i < 8; i++) {
        parts.push(fBox(0.02, 0.28, 0.018, 1.36 + i * 0.15, 0.90, side * 0.698, CHARCOAL, false, 0.003));
      }
    }
  }
  // Tall brass radiator shell + vertical brass slats + radiator motometer cap
  parts.push(fBox(0.11, 0.74, 1.28, 2.78, 0.94, 0, BRASS, false, 0.025));
  parts.push(fBox(0.118, 0.62, 1.12, 2.788, 0.94, 0, CHARCOAL, false, 0.008));
  const slatCount = high ? 7 : 3;
  for (let i = 0; i < slatCount; i++) {
    const t = (i / (slatCount - 1) - 0.5) * 0.96;
    parts.push(fBox(0.018, 0.58, 0.018, 2.846, 0.94, t, BRASS, false, 0.003));
  }
  parts.push(fCylinder(0.045, 0.045, 0.11, 2.78, 1.36, 0, BRASS, 'y', 10));
  parts.push(fBox(0.11, 0.095, 1.92, 2.98, 0.42, 0, BRASS, false, 0.018));

  // Twin polished brass drum headlamps
  for (const side of [-1, 1]) {
    parts.push(fCylinder(0.145, 0.145, 0.17, 2.76, 1.04, side * 0.72, BRASS, 'x', seg));
    parts.push(fCylinder(0.118, 0.118, 0.022, 2.852, 1.04, side * 0.72, 0xf3e4b2, 'x', seg));
  }

  // 3. Open-air bench cab (sculpted cowl, split brass windshield frame, leather bench — NO enclosed roof).
  parts.push(fBox(0.64, 0.74, 1.48, 0.92, 0.96, 0, PAINT_CARRIER, true, 0.045));
  // Split brass windshield frame + glass
  parts.push(fBox(0.042, 0.36, 1.40, 0.68, 1.50, 0, GLASS, false, 0.008));
  parts.push(fBox(0.052, 0.034, 1.46, 0.68, 1.68, 0, BRASS, false, 0.006));
  parts.push(fBox(0.052, 0.38, 0.032, 0.68, 1.50, 0, BRASS, false, 0.005));
  for (const side of [-1, 1]) {
    parts.push(fBox(0.052, 0.40, 0.034, 0.68, 1.49, side * 0.72, BRASS, false, 0.005));
  }
  // Open bench seat, backrest, side bolsters, and brass steering wheel
  parts.push(fBox(0.76, 0.16, 1.46, 0.24, 0.68, 0, PAINT_CARRIER, true, 0.03));
  parts.push(fBox(0.56, 0.15, 1.36, 0.24, 0.84, 0, LEATHER, false, 0.03));
  parts.push(fBox(0.14, 0.44, 1.36, -0.05, 1.11, 0, LEATHER, false, 0.03));
  for (const side of [-1, 1]) {
    parts.push(fBox(0.62, 0.32, 0.08, 0.22, 1.02, side * 0.72, PAINT_CARRIER, true, 0.02));
  }
  if (high) {
    const wheel = new THREE.TorusGeometry(0.16, 0.02, 6, 16);
    wheel.rotateY(Math.PI / 2);
    wheel.rotateZ(-0.42);
    wheel.translate(0.36, 1.24, -0.34);
    parts.push({ geometry: wheel, color: TYRE_BLACK });
    parts.push(fCylinder(0.022, 0.022, 0.56, 0.50, 1.04, -0.34, BRASS, 'y', 8));
  }

  // 4. Cowl-mounted polished brass fire bell + crimson warning beacon lamp housing.
  // Brass fire bell on driver-side cowl (`z = -0.34`)
  parts.push(fCylinder(0.022, 0.028, 0.14, 0.92, 1.40, -0.34, BRASS, 'y', 8));
  parts.push(fCylinder(0.055, 0.115, 0.14, 0.92, 1.52, -0.34, BRASS, 'y', seg));
  parts.push(fCylinder(0.02, 0.055, 0.05, 0.92, 1.61, -0.34, BRASS, 'y', 10));
  // Crimson warning beacon lamp pedestal centered on cowl (`x = 0.92, y = 1.68, z = 0`)
  parts.push(fCylinder(0.032, 0.044, 0.22, FIRE_ENGINE_PROFILE.beaconX, 1.44, 0, BRASS, 'y', 10));
  parts.push(fCylinder(0.082, 0.082, 0.11, FIRE_ENGINE_PROFILE.beaconX, 1.60, 0, BRASS, 'y', 12));
  const beaconGlobe = new THREE.SphereGeometry(0.088, high ? 12 : 8, high ? 10 : 6);
  beaconGlobe.translate(FIRE_ENGINE_PROFILE.beaconX, FIRE_ENGINE_PROFILE.beaconY, 0);
  parts.push({ geometry: beaconGlobe, color: RUBY_LENS });

  // 5. Midship cylindrical brass/steel water pump manifold + pressure gauges & side intakes.
  parts.push(fBox(0.56, 0.42, 1.44, -0.44, 0.72, 0, CHARCOAL));
  parts.push(fCylinder(0.28, 0.28, 1.48, -0.44, 1.06, 0, STEEL, 'z', seg));
  for (const side of [-1, 1]) {
    parts.push(fCylinder(0.295, 0.295, 0.08, -0.44, 1.06, side * 0.74, BRASS, 'z', seg));
    parts.push(fCylinder(0.11, 0.11, 0.22, -0.44, 0.96, side * 0.88, BRASS, 'z', 10));
  }
  // Upright Ahrens-Fox style brass pump pressure dome + twin gauges
  parts.push(fCylinder(0.13, 0.15, 0.30, -0.44, 1.42, 0, BRASS, 'y', seg));
  const pumpDome = new THREE.SphereGeometry(0.13, high ? 12 : 8, high ? 8 : 6);
  pumpDome.translate(-0.44, 1.57, 0);
  parts.push({ geometry: pumpDome, color: BRASS });
  if (high) {
    for (const side of [-1, 1]) {
      parts.push(fCylinder(0.065, 0.065, 0.06, -0.34, 1.38, side * 0.34, BRASS, 'z', 10));
      parts.push(fCylinder(0.048, 0.048, 0.072, -0.34, 1.38, side * 0.34, 0xf5ecd2, 'z', 10));
    }
  }

  // 6. Rear hose bed packed with folded canvas hose layers + tailboard step.
  parts.push(fBox(2.06, 0.18, 1.62, -1.76, 0.62, 0, CHARCOAL));
  for (const side of [-1, 1]) {
    parts.push(fBox(2.04, 0.66, 0.09, -1.75, 1.04, side * 0.77, PAINT_CARRIER, true, 0.025));
    parts.push(fBox(1.98, 0.04, 0.024, -1.75, 1.08, side * 0.822, BRASS, false, 0.004));
    parts.push(fCylinder(0.022, 0.022, 2.04, -1.75, 1.44, side * 0.77, BRASS, 'x', 8));
    // Hard black rubber suction hoses racked above the fenders
    if (high) {
      parts.push(fCylinder(0.055, 0.055, 1.94, -1.74, 0.84, side * 0.88, TYRE_BLACK, 'x', 10));
    }
  }
  // Folded canvas fire hose layers inside the open-top bed
  const hoseLayers = high ? 4 : 2;
  for (let layer = 0; layer < hoseLayers; layer++) {
    const ly = 0.79 + layer * (high ? 0.115 : 0.22);
    parts.push(
      fBox(
        1.92,
        high ? 0.105 : 0.20,
        1.38,
        -1.74,
        ly,
        0,
        layer % 2 === 0 ? HOSE_CANVAS : HOSE_CANVAS_ALT,
        false,
        0.028,
      ),
    );
  }
  // Rear tailboard step + brass rear stanchions
  parts.push(fBox(0.28, 0.075, 1.78, -2.91, 0.45, 0, CHARCOAL));
  for (const side of [-1, 1]) {
    parts.push(fCylinder(0.024, 0.024, 0.96, -2.78, 0.96, side * 0.77, BRASS, 'y', 8));
  }

  // 7. Wooden/brass extension ladders mounted horizontally along both left and right side racks.
  const rungCount = high ? 9 : 5;
  for (const side of [-1, 1]) {
    const lz = side * 0.955;
    // Brass J-hook mounting brackets
    for (const bx of [-0.95, -2.42]) {
      parts.push(fBox(0.06, 0.40, 0.14, bx, 1.38, side * 0.88, BRASS, false, 0.008));
    }
    // Upper and lower varnished wood ladder rails + brass end-shoes
    for (const ry of [1.26, 1.56]) {
      parts.push(fBox(2.42, 0.052, 0.042, -1.56, ry, lz, LADDER_WOOD, false, 0.008));
      parts.push(fBox(0.09, 0.058, 0.048, -0.34, ry, lz, BRASS, false, 0.006));
      parts.push(fBox(0.09, 0.058, 0.048, -2.78, ry, lz, BRASS, false, 0.006));
    }
    // Horizontal wooden rungs
    for (let r = 0; r < rungCount; r++) {
      const rx = -2.62 + (r / Math.max(1, rungCount - 1)) * 2.12;
      parts.push(fCylinder(0.017, 0.017, 0.28, rx, 1.41, lz, LADDER_RUNG, 'y', 8));
    }
  }

  // Ground strictly to y = 0 so tyres rest cleanly on the road surface.
  const merged = mergeFireEngineParts(parts);
  const minY = merged.boundingBox?.min.y ?? 0;
  if (Math.abs(minY) > 1e-6) {
    merged.translate(0, -minY, 0);
    merged.computeBoundingBox();
    merged.computeBoundingSphere();
  }
  return merged;
}

/** Glossy 1920s fire-department enamel material supporting `aTint` vermilion coachwork coloring. */
export function createFireEngineMaterial(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    roughness: 0.34,
    metalness: 0.22,
    vertexColors: true,
  });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aTint;')
      .replace(
        '#include <color_vertex>',
        `#include <color_vertex>
        #if defined(USE_COLOR) && defined(USE_INSTANCING_COLOR)
          vColor.xyz = color.xyz * mix(vec3(1.0), instanceColor, aTint);
        #endif`,
      );
  };
  material.customProgramCacheKey = () => 'og-fire-engine-enamel-v1';
  return material;
}

/** Preserve every GLB primitive and its material, normalized together to +X and ground zero. */
export function createSculptVehicle(root: THREE.Object3D, kind: SculptAssetVehicleId, capacity: number,
  options: { painted?: boolean; coachworkPaint?: boolean; finish?: 'enamel' | 'illustrated' } = {}): {
  parts: THREE.InstancedMesh[]; ownedMaterials: THREE.Material[];
} {
  root.updateMatrixWorld(true);
  const sources: THREE.Mesh[] = [];
  root.traverse(child => { if (child instanceof THREE.Mesh) sources.push(child); });
  if (!sources.length) throw Error(`Sculpt ${kind} has no mesh`);
  const geometry = sources.map(mesh => mesh.geometry.clone().applyMatrix4(mesh.matrixWorld));
  // Midnight's nose is +Z. The two newer FBX exports face -X.
  geometry.forEach(part => part.rotateY(kind === 'coupe' ? Math.PI / 2 : Math.PI));
  const bounds = new THREE.Box3();
  for (const part of geometry) { part.computeBoundingBox(); bounds.union(part.boundingBox!); }
  const size = bounds.getSize(new THREE.Vector3()), center = bounds.getCenter(new THREE.Vector3());
  if (![size.x, size.y, size.z].every(value => Number.isFinite(value) && value > 0)) {
    geometry.forEach(part => part.dispose());
    throw Error(`Sculpt ${kind} has invalid bounds`);
  }
  const profile = SCULPT_VEHICLE_PROFILE[kind], ownedMaterials: THREE.Material[] = [];
  const parts = geometry.map((part, index) => {
    part.translate(-center.x, -bounds.min.y, -center.z);
    part.scale(profile.length / size.x, profile.height / size.y, profile.width / size.z);
    part.computeBoundingBox(); part.computeBoundingSphere();
    let material = sources[index].material;
    const coachwork = options.coachworkPaint ?? !!options.painted;
    const finish = options.finish ?? 'enamel';
    if (coachwork) {
      const source = Array.isArray(material) ? material[0] : material;
      const texture = source instanceof THREE.MeshStandardMaterial
        ? (source.userData.vehiclePaintReferenceMap as THREE.Texture | undefined) ?? source.map : null;
      prepareVehicleBodyPaint(part, kind, profile, material, vehiclePaintPixels(texture));
    }
    if (kind === 'coupe') {
      const roof = prepareSculptCoupeRoof(part, profile.height);
      ownedMaterials.push(roof);
      material = [Array.isArray(material) ? material[0] : material, roof];
    }
    if (coachwork) {
      const clone = (source: THREE.Material) => {
        const painted = paintedVehicleMaterial(source, kind, profile, { finish }); ownedMaterials.push(painted); return painted;
      };
      material = Array.isArray(material) ? material.map(clone) : clone(material);
    }
    const mesh = new THREE.InstancedMesh(part, material, capacity);
    mesh.name = `sculpt-review-${kind}${index ? `-part-${index}` : ''}`;
    mesh.count = 0;
    mesh.castShadow = true; mesh.receiveShadow = true; mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (coachwork) {
      mesh.setColorAt(0, new THREE.Color(1, 1, 1));
      mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    }
    const livery = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
    const canvas = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    livery.setUsage(THREE.DynamicDrawUsage);
    canvas.setUsage(THREE.DynamicDrawUsage);
    mesh.geometry.setAttribute('aLivery', livery);
    mesh.geometry.setAttribute('aCanvas', canvas);
    mesh.raycast = () => {};
    return mesh;
  });
  return { parts, ownedMaterials };
}
