import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { PeriodSculptVehicleKind } from './sculptPeriodFleet';
import { limitTextureSize, textureLimit } from './textureQuality';

const SCULPT_BASE = `${import.meta.env.BASE_URL}art/city/sculpt/`;

export const CHECKER_CAB_MODEL_URL = `${SCULPT_BASE}checkerCab.glb`;
export const FIRE_ENGINE_MODEL_URL = `${SCULPT_BASE}fireEngine.glb`;
export const FBI_CAR_MODEL_URL = `${SCULPT_BASE}FBIcar.glb`;

export const PERIOD_GLB_VEHICLE_URLS: Record<PeriodSculptVehicleKind, string> = {
  ambulance: `${SCULPT_BASE}ambulance.glb`,
  armoredBankTruck: `${SCULPT_BASE}armoredBankTruck.glb`,
  armoredLimo: `${SCULPT_BASE}armoredLimo.glb`,
  checkerCab: CHECKER_CAB_MODEL_URL,
  coupe: `${SCULPT_BASE}coupe.glb`,
  hearse: `${SCULPT_BASE}hearse.glb`,
  openStakeTruck: `${SCULPT_BASE}openStakeTruck.glb`,
  paddyWagon: `${SCULPT_BASE}paddyWagon.glb`,
  panelVan: `${SCULPT_BASE}panelVan.glb`,
  policeCruiser: `${SCULPT_BASE}policeCruiser.glb`,
  speedster: `${SCULPT_BASE}speedster.glb`,
  touringSedan: `${SCULPT_BASE}touringSedan.glb`,
  truck: `${SCULPT_BASE}truck.glb`,
};

export const EXTRA_GLB_VEHICLE_KINDS = [
  'bus',
  'convertible',
  'deliverytruck',
  'dumptruck',
  'firetruck',
  'pickuptruck',
  'towtruck',
  'van',
] as const;
export type ExtraGlbVehicleKind = typeof EXTRA_GLB_VEHICLE_KINDS[number];

export const EXTRA_GLB_VEHICLE_SPECS: Record<ExtraGlbVehicleKind, { url: string } & GlbVehicleDimensions> = {
  bus: { url: `${SCULPT_BASE}bus.glb`, length: 6.40, width: 2.16, height: 2.71 },
  convertible: { url: `${SCULPT_BASE}convertible.glb`, length: 4.82, width: 1.94, height: 1.50 },
  deliverytruck: { url: `${SCULPT_BASE}deliverytruck.glb`, length: 5.54, width: 2.02, height: 2.50 },
  dumptruck: { url: `${SCULPT_BASE}dumptruck.glb`, length: 5.60, width: 2.04, height: 2.36 },
  firetruck: { url: `${SCULPT_BASE}firetruck.glb`, length: 6.20, width: 2.06, height: 2.56 },
  pickuptruck: { url: `${SCULPT_BASE}pickuptruck.glb`, length: 4.92, width: 1.84, height: 2.01 },
  towtruck: { url: `${SCULPT_BASE}towtruck.glb`, length: 5.36, width: 1.96, height: 2.76 },
  van: { url: `${SCULPT_BASE}van.glb`, length: 4.72, width: 2.00, height: 2.32 },
};

export interface GlbVehicleDimensions {
  length: number;
  width: number;
  height: number;
}

export interface GlbVehicleModel {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
  /** Release geometry, material, and cloned textures owned by this instance. */
  release(): void;
}

function buildVehicleMaterial(
  source: THREE.Material | undefined,
  textures: Set<THREE.Texture>,
  maxTexture: number | null,
): THREE.MeshStandardMaterial {
  const srcStd = source instanceof THREE.MeshStandardMaterial ? source : null;
  const material = new THREE.MeshStandardMaterial({
    roughness: srcStd?.roughnessMap ? 0.85 : 0.55,
    metalness: srcStd?.metalnessMap ? 0.42 : 0.08,
  });
  if (srcStd) {
    material.color.copy(srcStd.color);
    material.map = srcStd.map;
    material.normalMap = srcStd.normalMap;
    material.roughnessMap = srcStd.roughnessMap;
    material.metalnessMap = srcStd.metalnessMap;
    material.side = srcStd.side;
  }
  for (const map of [material.map, material.normalMap, material.roughnessMap, material.metalnessMap]) {
    if (!map) continue;
    textures.add(map);
    limitTextureSize(map, maxTexture);
    map.generateMipmaps = false;
    map.minFilter = THREE.LinearFilter;
    map.magFilter = THREE.LinearFilter;
    map.needsUpdate = true;
  }
  return material;
}

/**
 * Bake the GLB's node transforms and normalize the vehicle mesh so its long
 * horizontal axis runs along +X (matching `sceneVehicles`), centered in X/Z,
 * tyres grounded at y = 0, and scaled to the target profile dimensions.
 */
export function prepareGlbVehicleModel(
  root: THREE.Object3D,
  dimensions: GlbVehicleDimensions,
): GlbVehicleModel {
  root.updateMatrixWorld(true);
  const sources: THREE.Mesh[] = [];
  root.traverse((child) => {
    if (child instanceof THREE.Mesh) sources.push(child);
  });
  if (!sources.length) throw new Error('GLB vehicle model has no mesh');

  const parts = sources.map((mesh) => {
    const geo = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    return geo;
  });

  const geometry = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
  if (parts.length > 1) parts.forEach((p) => p.dispose());
  if (!geometry) throw new Error('GLB vehicle model failed to merge geometry');

  geometry.computeBoundingBox();
  const bounds = geometry.boundingBox!;
  const initialSize = bounds.getSize(new THREE.Vector3());
  if (initialSize.z > initialSize.x) {
    geometry.rotateY(Math.PI / 2);
    geometry.computeBoundingBox();
  }

  const size = geometry.boundingBox!.getSize(new THREE.Vector3());
  const center = geometry.boundingBox!.getCenter(new THREE.Vector3());
  if (![size.x, size.y, size.z].every((v) => Number.isFinite(v) && v > 0)) {
    geometry.dispose();
    throw new Error('GLB vehicle model has invalid bounds');
  }

  geometry
    .translate(-center.x, -geometry.boundingBox!.min.y, -center.z)
    .scale(dimensions.length / size.x, dimensions.height / size.y, dimensions.width / size.z);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  const textures = new Set<THREE.Texture>();
  const primaryMat = Array.isArray(sources[0].material) ? sources[0].material[0] : sources[0].material;
  const material = buildVehicleMaterial(primaryMat, textures, textureLimit());

  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    child.geometry.dispose();
    for (const m of Array.isArray(child.material) ? child.material : [child.material]) m.dispose();
  });

  return {
    geometry,
    material,
    release() {
      geometry.dispose();
      material.dispose();
      textures.forEach((t) => t.dispose());
    },
  };
}

const cachedTemplates = new Map<string, Promise<GlbVehicleModel | null>>();

function cloneGlbVehicleModel(template: GlbVehicleModel): GlbVehicleModel {
  const geometry = template.geometry.clone();
  const material = template.material.clone();
  const textures = new Set<THREE.Texture>();
  const cloneTex = (tex: THREE.Texture | null): THREE.Texture | null => {
    if (!tex) return null;
    const cloned = tex.clone();
    cloned.needsUpdate = true;
    textures.add(cloned);
    return cloned;
  };
  material.map = cloneTex(template.material.map);
  material.normalMap = cloneTex(template.material.normalMap);
  material.roughnessMap = cloneTex(template.material.roughnessMap);
  material.metalnessMap = cloneTex(template.material.metalnessMap);
  return {
    geometry,
    material,
    release() {
      geometry.dispose();
      material.dispose();
      textures.forEach((t) => t.dispose());
    },
  };
}

/** Load and normalize a GLB vehicle once per session, returning an independently releasable clone. */
export async function loadGlbVehicleModel(
  url: string,
  dimensions: GlbVehicleDimensions,
): Promise<GlbVehicleModel | null> {
  let pending = cachedTemplates.get(url);
  if (!pending) {
    pending = new GLTFLoader()
      .loadAsync(url)
      .then((gltf) => prepareGlbVehicleModel(gltf.scene, dimensions))
      .catch(() => {
        cachedTemplates.delete(url);
        return null;
      });
    cachedTemplates.set(url, pending);
  }
  const template = await pending;
  return template ? cloneGlbVehicleModel(template) : null;
}
