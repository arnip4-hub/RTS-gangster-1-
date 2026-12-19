import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { prepareSculptCoupeRoof } from './sculptCoupeRoof';
import {
  addBonnetTrim, addRadiator, addRunningGear, coachPoint, coachRod, loftCoachwork, mergeCoachParts,
  coachworkStretch, FIRE_ENGINE_CAB_SHIFT, rearPanel, shiftCoachStations,
  type CoachPart, type CoachStation, type Detail,
} from './sculptCoachwork';
import { FIRE_ENGINE_CHARCOAL_PAINT, FIRE_ENGINE_PAINT, FIRE_ENGINE_TRIM_PAINT } from './vehicleLivery';
import {
  applyProceduralVehicleFinish, paintedVehicleMaterial, prepareVehicleBodyPaint, vehiclePaintPixels, VEHICLE_TRIM_FINISH,
} from './vehiclePaint';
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

/** Envelope and cowl lamp anchor for the 1931 open-cab municipal pumper-ladder. */
export const FIRE_ENGINE_PROFILE = {
  length: 6.10,
  width: 2.02,
  height: 2.08,
  nose: 2.86,
  lampY: 1.04,
  beaconX: .92 + FIRE_ENGINE_CAB_SHIFT,
  beaconY: 1.68,
} as const;

const TYRE_BLACK = 0x1b1b1d;
const CHARCOAL = FIRE_ENGINE_CHARCOAL_PAINT;
const BRASS = FIRE_ENGINE_TRIM_PAINT;
const GLASS = 0x26333d;
const BENCH_LEATHER = 0x282323;
const LADDER_WOOD = 0xa56d3d;
const HOSE_CANVAS = 0x9f7850;
const RUBY_LENS = 0xb51620;

function firePart(geometry: THREE.BufferGeometry, color: number): CoachPart {
  const finish = color === BRASS ? VEHICLE_TRIM_FINISH.chrome :
    color === GLASS || color === RUBY_LENS ? VEHICLE_TRIM_FINISH.glass :
    color === TYRE_BLACK || color === BENCH_LEATHER || color === HOSE_CANVAS ? VEHICLE_TRIM_FINISH.matte :
    VEHICLE_TRIM_FINISH.neutral;
  return { geometry, color, finish };
}

function fCylinder(
  radiusTop: number, radiusBottom: number, height: number, x: number, y: number, z: number, color: number,
  axis: 'x' | 'y' | 'z', segments: number,
): CoachPart {
  const geometry = new THREE.CylinderGeometry(radiusTop, radiusBottom, height, segments);
  if (axis === 'z') geometry.rotateX(Math.PI / 2);
  if (axis === 'x') geometry.rotateZ(Math.PI / 2);
  return firePart(geometry.translate(x, y, z), color);
}

/** An open-cab municipal pumper with red coachwork, brass fittings and a hose bed. */
export function sculptFireEngineGeometry(detail: Detail = 'high'): THREE.BufferGeometry {
  const high = detail === 'high', seg = high ? 16 : 8;
  const parts: CoachPart[] = [];
  const box = (
    w: number, h: number, d: number, x: number, y: number, z: number, color: number, radius = .022,
  ): CoachPart => {
    const geometry = high
      ? new RoundedBoxGeometry(w, h, d, 1, Math.min(radius, w / 3, h / 3, d / 3))
      : new THREE.BoxGeometry(w, h, d);
    return firePart(geometry.translate(x, y, z), color);
  };

  addRunningGear(parts, {
    axles: [-1.96, 1.98], radius: .44, halfWidth: .975, front: 2.71, rear: -2.78,
    fenderColor: FIRE_ENGINE_PAINT, rimColor: FIRE_ENGINE_PAINT, wheelStyle: 'artillery', frontFenderTuck: .07,
  }, detail);

  const bonnet = shiftCoachStations([
    [.65, .54, 1.027, 1.397, .746, 0, .085, .085],
    [.88, .52, 1.024, 1.39, .722, 0, .085, .080],
    [1.26, .51, 1.015, 1.366, .672, 0, .085, .075],
    [1.89, .51, 1.005, 1.330, .60, 0, .085, .070],
    [2.51, .52, .99, 1.291, .50, 0, .085, .060],
    [2.728, .54, .97, 1.277, .435, 0, .085, .056],
  ], coachworkStretch(.65, 2.728, .65 + FIRE_ENGINE_CAB_SHIFT, 2.728));
  parts.push(firePart(loftCoachwork(bonnet, detail), FIRE_ENGINE_PAINT));
  addRadiator(parts, {
    x: 2.77, y: .883, width: .96, height: .817, bumperX: 2.98, halfWidth: .939,
    color: BRASS, rake: .045, lampY: FIRE_ENGINE_PROFILE.lampY,
  }, detail);
  addBonnetTrim(parts, bonnet, detail, BRASS);

  // A raked, split windshield frames the open seating area.
  const cabStart = parts.length;
  const rake = .212, screenX = .62, screenY = 1.53;
  const windshield = (height: number, width: number, z: number, offsetY: number, color: number) => {
    const glass = high
      ? new RoundedBoxGeometry(.028, height, width, 1, .007)
      : new THREE.BoxGeometry(.028, height, width);
    glass.translate(0, offsetY, z).rotateZ(rake).translate(screenX, screenY, 0);
    parts.push(firePart(glass, color));
  };
  windshield(.394, 1.352, 0, 0, GLASS);
  for (const offset of [-.196, .196]) windshield(.032, 1.42, 0, offset, BRASS);
  for (const z of [-.695, 0, .695]) windshield(.424, .031, z, 0, BRASS);

  parts.push(firePart(loftCoachwork([
    [-.22, .53, .72, .82, .69], [-.07, .52, .75, .89, .738],
    [.46, .52, .76, .88, .744], [.65, .54, .74, .83, .732],
  ], detail), FIRE_ENGINE_PAINT));
  parts.push(firePart(loftCoachwork([
    [-.18, .79, .90, 1.01, .60], [-.04, .79, .92, 1.02, .667],
    [.31, .79, .905, 1.007, .663], [.41, .79, .88, .97, .622],
  ], detail), BENCH_LEATHER));
  parts.push(firePart(loftCoachwork([
    [-.27, .88, 1.15, 1.30, .604], [-.18, .87, 1.19, 1.33, .656],
    [-.06, .89, 1.16, 1.30, .647], [.035, .88, 1.08, 1.185, .602],
  ], detail), BENCH_LEATHER));
  if (high) {
    const steering = new THREE.TorusGeometry(.156, .018, 5, 14).rotateY(Math.PI / 2).rotateZ(-.43);
    parts.push(firePart(steering.translate(.465, 1.25, -.34), TYRE_BLACK));
    parts.push(firePart(coachRod([
      new THREE.Vector3(.61, .965, -.34), new THREE.Vector3(.465, 1.25, -.34),
    ], .019, detail), BRASS));
  }

  for (const part of parts.slice(cabStart)) part.geometry.translate(FIRE_ENGINE_CAB_SHIFT, 0, 0);

  // Cast brass bell and the ruby beacon share the raised cowl.
  const bell = new THREE.LatheGeometry([
    new THREE.Vector2(0, 0), new THREE.Vector2(.112, 0), new THREE.Vector2(.115, .023),
    new THREE.Vector2(.094, .038), new THREE.Vector2(.081, .067),
    new THREE.Vector2(.070, .14), new THREE.Vector2(.044, .174), new THREE.Vector2(0, .179),
  ], seg).translate(.95 + FIRE_ENGINE_CAB_SHIFT, 1.419, -.36);
  parts.push(firePart(bell, BRASS));
  parts.push(fCylinder(.032, .058, .076, .95 + FIRE_ENGINE_CAB_SHIFT, 1.62, -.36, BRASS, 'y', seg));
  const { beaconX, beaconY } = FIRE_ENGINE_PROFILE;
  parts.push(fCylinder(.038, .05, .19, beaconX, 1.475, 0, BRASS, 'y', seg));
  parts.push(fCylinder(.084, .062, .093, beaconX, 1.592, 0, BRASS, 'y', seg));
  parts.push(firePart(new THREE.SphereGeometry(.089, seg, high ? 9 : 6)
    .scale(1, 1.09, 1).translate(beaconX, beaconY, 0), RUBY_LENS));

  // The rear body is a deep red, rolled-edge hose bed, separate from the cab.
  const bedX = coachworkStretch(-2.93, -.86, -2.93, -.86 + FIRE_ENGINE_CAB_SHIFT);
  const bed = shiftCoachStations([
    [-2.93, .51, .855, .94, .746], [-2.80, .47, .99, 1.14, .811],
    [-2.36, .47, .99, 1.13, .816], [-1.15, .47, .99, 1.13, .812],
    [-.94, .47, .96, 1.075, .782], [-.86, .50, .875, .95, .738],
  ], bedX);
  parts.push(firePart(loftCoachwork(bed, detail), FIRE_ENGINE_PAINT));
  parts.push(box(.245, .073, 1.78, -2.906, .414, 0, CHARCOAL));
  parts.push(box(bedX(-.954) - bedX(-2.874), .027, 1.41, bedX(-1.914), 1.155, 0, 0x462625, .005));
  for (const x of [-2.40, -1.68].map(bedX)) {
    const y = 1.226;
    parts.push(box(.37, .065, 1.12, x, 1.179, 0, 0x623823, .007));
    parts.push(fCylinder(.118, .118, .94, x, y, 0, 0x5a3425, 'z', seg));
    for (const side of [-1, 1]) {
      parts.push(fCylinder(.201, .201, .037, x, y, side * .464, FIRE_ENGINE_PAINT, 'z', seg));
      parts.push(fCylinder(.201, .201, .014, x, y, side * .487, BRASS, 'z', seg));
      parts.push(fCylinder(.148, .148, .020, x, y, side * .495, FIRE_ENGINE_PAINT, 'z', seg));
      parts.push(fCylinder(.065, .065, .043, x, y, side * .512, BRASS, 'z', 10));
    }
    if (high) {
      for (let i = 0; i < 10; i++) {
        const z = THREE.MathUtils.lerp(-.391, .391, i / 9);
        const coil = new THREE.TorusGeometry(.136 + .006 * (i % 2), .044, 5, seg).translate(x, y, z);
        parts.push(firePart(coil, HOSE_CANVAS));
      }
    } else {
      const profile = Array.from({ length: 13 }, (_, i) => new THREE.Vector2(i % 2 ? .174 : .148, -.437 + .874 * i / 12));
      const coil = new THREE.LatheGeometry(profile, 8).rotateX(Math.PI / 2).translate(x, y, 0);
      parts.push(firePart(coil, HOSE_CANVAS));
    }
  }

  // The tailboard has a shallow locker and paired lamps below the hose bed.
  const tailX = bed[0][0];
  parts.push(firePart(rearPanel(tailX - .009, .726, 0, 1.265, .271, .033, detail, .012), BRASS));
  parts.push(box(.036, .033, .159, tailX - .028, .714, 0, BRASS, .008));
  for (const side of [-1, 1]) {
    const z = side * .645;
    parts.push(fCylinder(.044, .051, .039, tailX - .010, .77, z, BRASS, 'x', 8));
    parts.push(fCylinder(.034, .035, .017, tailX - .034, .77, z, RUBY_LENS, 'x', 8));
    // The brass extinguishers sit on the rear step underneath the ladder brackets.
    parts.push(fCylinder(.076, .076, .283, -2.79, 1.19, z, BRASS, 'y', seg));
    parts.push(fCylinder(.044, .065, .076, -2.79, 1.366, z, BRASS, 'y', seg));
  }

  // Midship brass pump gauges and thumb valves break up the side silhouette.
  const pumpStart = parts.length;
  parts.push(box(.616, .562, 1.44, -.564, .907, 0, CHARCOAL, .040));
  parts.push(fCylinder(.23, .28, .19, -.564, 1.226, 0, BRASS, 'y', seg));
  parts.push(firePart(new THREE.SphereGeometry(.168, seg, high ? 10 : 6)
    .scale(1, .75, 1).translate(-.564, 1.352, 0), BRASS));
  for (const side of [-1, 1]) {
    parts.push(box(.636, .321, .039, -.578, .989, side * .735, BRASS, .012));
    parts.push(box(.603, .285, .044, -.578, .989, side * .741, CHARCOAL, .011));
    for (const gx of [-.765, -.565, -.365]) {
      parts.push(fCylinder(.073, .073, .054, gx, 1.036, side * .762, BRASS, 'z', 10));
      parts.push(fCylinder(.055, .055, .057, gx, 1.036, side * .767, 0xe9dec2, 'z', 10));
      if (high) {
        parts.push(firePart(new THREE.BoxGeometry(.012, .065, .008).rotateZ(-.44)
          .translate(gx, 1.036, side * .799), CHARCOAL));
      }
    }
    parts.push(fCylinder(.083, .106, .24, -.634, .839, side * .838, BRASS, 'z', seg));
    parts.push(fCylinder(.064, .064, .06, -.634, .839, side * .955, GLASS, 'z', 8));
    parts.push(fCylinder(.08, .088, .374, -.873, .982, side * .863, BRASS, 'y', seg));
    parts.push(fCylinder(.04, .064, .064, -.873, 1.195, side * .863, BRASS, 'y', 8));
    if (high) {
      parts.push(box(.19, .035, .035, -.878, 1.238, side * .866, TYRE_BLACK));
    }

  }
  for (const part of parts.slice(pumpStart)) part.geometry.translate(FIRE_ENGINE_CAB_SHIFT, 0, 0);

  const ladderX = coachworkStretch(-2.815, -.385, -2.815, -.385 + FIRE_ENGINE_CAB_SHIFT);
  for (const side of [-1, 1]) {
    const lz = side * .927;
    const sideFinish = side === 1 ? 0 : Math.PI;
    const pinstripe = (stations: readonly CoachStation[], radius: number) =>
      firePart(coachRod(stations.map(([x]) => coachPoint(stations, x, sideFinish, .010)), radius, detail), BRASS);
    parts.push(pinstripe(bonnet, .011), pinstripe(bed, .009));
    // The varnished wooden ladder is carried above the bed by brass brackets.
    for (const x of [-2.62, -1.08].map(bedX)) {
      parts.push(box(.050, .33, .18, x, 1.28, side * .85, BRASS, .009));
    }
    for (const y of [1.20, 1.49]) {
      parts.push(box(ladderX(-.385) - ladderX(-2.815), .045, .054, ladderX(-1.60), y, lz, LADDER_WOOD, .007));
      for (const x of [-2.78, -.43].map(ladderX)) parts.push(box(.067, .052, .060, x, y, lz, BRASS, .007));
    }
    const rungs = high ? 9 : 4;
    for (let r = 0; r < rungs; r++) {
      parts.push(fCylinder(.02, .02, .297, ladderX(-2.67 + r * 2.12 / (rungs - 1)), 1.345, lz, LADDER_WOOD, 'y', 6));
    }
  }

  return mergeCoachParts(parts);
}

/** Glossy fire-department enamel material supporting `aTint` vermilion coachwork coloring. */
export function createFireEngineMaterial(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    roughness: 0.34,
    metalness: 0.22,
    vertexColors: true,
  });
  material.onBeforeCompile = applyProceduralVehicleFinish;
  material.customProgramCacheKey = () => 'og-fire-engine-enamel-v2';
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
