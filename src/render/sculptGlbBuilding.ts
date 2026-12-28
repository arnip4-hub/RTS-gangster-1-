import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Building } from '../sim/types';
import { apartmentBuildingVariantIndex } from '../sim/world';
import { limitTextureSize, textureLimit } from './textureQuality';

const BUILDING_BASE = `${import.meta.env.BASE_URL}art/city/sculpt/buildings/`;

export const APARTMENT_GLB_VARIANTS = [
  'apartmentbuilding1',
  'apartmentbuilding2',
  'apartmentbuilding3',
  'apartmentbuilding4',
  'apartmentbuilding5',
] as const;
export type ApartmentGlbVariant = typeof APARTMENT_GLB_VARIANTS[number];

export const APARTMENT_GLB_URLS: Record<ApartmentGlbVariant, string> = {
  apartmentbuilding1: `${BUILDING_BASE}apartmentbuilding1.glb`,
  apartmentbuilding2: `${BUILDING_BASE}apartmentbuilding2.glb`,
  apartmentbuilding3: `${BUILDING_BASE}apartmentbuilding3.glb`,
  apartmentbuilding4: `${BUILDING_BASE}apartmentbuilding4.glb`,
  apartmentbuilding5: `${BUILDING_BASE}apartmentbuilding5.glb`,
};

export function apartmentGlbVariantFor(
  building: Pick<Building, 'id' | 'cls' | 'blockId'>,
): ApartmentGlbVariant | null {
  const index = apartmentBuildingVariantIndex(building);
  return index == null ? null : APARTMENT_GLB_VARIANTS[index];
}

export interface GlbBuildingModel {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
  /** Natural height / footprint ratio of the source model. */
  aspectY: number;
  release(): void;
}

/**
 * Patch a building PBR material so each instance in an `InstancePool` can be
 * sliced cleanly at any height via `aUvXform.x` (normalized `0..1` height fraction;
 * values > 1 render the full building). Backfaces exposed by the cutaway slice
 * render as dark architectural wall-cut interiors with zero emissive bleed.
 */
export function patchGlbBuildingCutawayMaterial(material: THREE.MeshStandardMaterial): void {
  material.side = THREE.DoubleSide;
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec4 aUvXform;
        varying float vCutY;
        varying float vCutFrac;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vCutY = position.y;
        vCutFrac = aUvXform.x;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying float vCutY;
        varying float vCutFrac;`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        if (vCutY > vCutFrac) discard;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        if (!gl_FrontFacing) {
          diffuseColor.rgb = vec3(0.38, 0.30, 0.22);
          totalEmissiveRadiance = vec3(0.0);
        }`);
  };
  material.customProgramCacheKey = () => 'glb-building-cutaway-v1';
}

/**
 * Matching depth material for directional shadows so sliced cutaway buildings
 * cast short cutaway shadows instead of phantom full-height roof shadows.
 */
export function createGlbBuildingCutawayDepthMaterial(): THREE.MeshDepthMaterial {
  const depthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depthMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec4 aUvXform;
        varying float vCutY;
        varying float vCutFrac;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vCutY = position.y;
        vCutFrac = aUvXform.x;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying float vCutY;
        varying float vCutFrac;`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        if (vCutY > vCutFrac) discard;`);
  };
  depthMat.customProgramCacheKey = () => 'glb-building-cutaway-depth-v1';
  return depthMat;
}

function buildBuildingMaterial(
  source: THREE.Material | undefined,
  textures: Set<THREE.Texture>,
  maxTexture: number | null,
): THREE.MeshStandardMaterial {
  const srcStd = source instanceof THREE.MeshStandardMaterial ? source : null;
  const material = new THREE.MeshStandardMaterial({
    roughness: srcStd?.roughnessMap ? 0.94 : 0.88,
    // Masonry/brick/limestone apartments are non-metallic; omitting metalnessMap avoids
    // dark mirror reflections in scenes without an IBL environment map.
    metalness: 0.04,
    normalScale: new THREE.Vector2(0.7, 0.7),
    emissive: new THREE.Color(0xffd28a),
    emissiveIntensity: 0,
  });
  if (srcStd) {
    material.color.copy(srcStd.color).multiplyScalar(1.3);
    material.map = srcStd.map;
    material.normalMap = srcStd.normalMap;
    material.roughnessMap = srcStd.roughnessMap;
    material.emissiveMap = srcStd.emissiveMap;
  } else {
    material.color.setRGB(1.3, 1.28, 1.25);
  }
  for (const map of [
    material.map,
    material.normalMap,
    material.roughnessMap,
    material.emissiveMap,
  ]) {
    if (!map) continue;
    textures.add(map);
    limitTextureSize(map, maxTexture);
    map.generateMipmaps = false;
    map.minFilter = THREE.LinearFilter;
    map.magFilter = THREE.LinearFilter;
    map.needsUpdate = true;
  }
  patchGlbBuildingCutawayMaterial(material);
  return material;
}

/**
 * Normalize a building GLB into a unit lot box: X in [-0.5, 0.5], Z in [-0.5, 0.5],
 * Y in [0, 1], front street entrance facing +Z.
 */
export function prepareGlbBuildingModel(root: THREE.Object3D): GlbBuildingModel {
  root.updateMatrixWorld(true);
  const sources: THREE.Mesh[] = [];
  root.traverse((child) => {
    if (child instanceof THREE.Mesh) sources.push(child);
  });
  if (!sources.length) throw new Error('GLB building model has no mesh');

  const parts = sources.map((mesh) => {
    const geo = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    return geo;
  });
  const geometry = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
  if (parts.length > 1) parts.forEach((p) => p.dispose());
  if (!geometry) throw new Error('GLB building model failed to merge geometry');

  geometry.computeBoundingBox();
  const bounds = geometry.boundingBox!;
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  if (![size.x, size.y, size.z].every((v) => Number.isFinite(v) && v > 0)) {
    geometry.dispose();
    throw new Error('GLB building model has invalid bounds');
  }

  const aspectY = size.y / Math.max(size.x, size.z);
  geometry
    .translate(-center.x, -bounds.min.y, -center.z)
    .scale(1 / size.x, 1 / size.y, 1 / size.z);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  const textures = new Set<THREE.Texture>();
  const primaryMat = Array.isArray(sources[0].material) ? sources[0].material[0] : sources[0].material;
  const material = buildBuildingMaterial(primaryMat, textures, textureLimit());

  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    child.geometry.dispose();
    for (const m of Array.isArray(child.material) ? child.material : [child.material]) m.dispose();
  });

  return {
    geometry,
    material,
    aspectY,
    release() {
      geometry.dispose();
      material.dispose();
      textures.forEach((t) => t.dispose());
    },
  };
}

const cachedTemplates = new Map<string, Promise<GlbBuildingModel | null>>();

function cloneGlbBuildingModel(template: GlbBuildingModel): GlbBuildingModel {
  const geometry = template.geometry.clone();
  const material = template.material.clone();
  material.onBeforeCompile = template.material.onBeforeCompile;
  material.customProgramCacheKey = template.material.customProgramCacheKey;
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
  material.emissiveMap = cloneTex(template.material.emissiveMap);
  return {
    geometry,
    material,
    aspectY: template.aspectY,
    release() {
      geometry.dispose();
      material.dispose();
      textures.forEach((t) => t.dispose());
    },
  };
}

export async function loadGlbBuildingModel(url: string): Promise<GlbBuildingModel | null> {
  let pending = cachedTemplates.get(url);
  if (!pending) {
    pending = new GLTFLoader()
      .loadAsync(url)
      .then((gltf) => prepareGlbBuildingModel(gltf.scene))
      .catch((err) => {
        console.warn('[sculptGlbBuilding] Failed to load', url, err);
        cachedTemplates.delete(url);
        return null;
      });
    cachedTemplates.set(url, pending);
  }
  const template = await pending;
  return template ? cloneGlbBuildingModel(template) : null;
}
