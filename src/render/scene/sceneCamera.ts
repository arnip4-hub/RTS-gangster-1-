import * as THREE from 'three';
import type { VehicleTypeId, WorldState } from '../../sim/types';
import { projectedCitySize } from '../avenueProjection';
import { CityEffects } from '../cityEffects';
import type { FurnitureKind } from '../cutawayRooms';
import { CHARACTER_SCALE } from '../detailedCharacters';
import { FireDamageDecor } from '../fireDamageDecor';
import { InstancePool } from '../pool';
import { SculptTrees } from '../sculptTrees';
import { TaggedView } from '../taggedView';
import { clamp, lerp, smoothstep } from '../util';
import { vehicleForPerson } from '../vehicles';
import { CAMERA_ELEVATION } from './sceneTypes';

export interface SceneCameraHost {
  world: WorldState;
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  renderer: THREE.WebGLRenderer;
  sun: THREE.DirectionalLight;
  bounce: THREE.DirectionalLight;
  target: THREE.Vector3;
  zoom: number;
  width: number;
  height: number;
  flipped: boolean;
  streetsOpen: boolean;
  hiddenRoofs: boolean;
  buildingSig: number;
  selectionRing: THREE.Mesh;
  taggedCutPlane: THREE.Plane;
  wallPools: InstancePool[];
  cutawayWalls: InstancePool[];
  decor: InstancePool[];
  picks: InstancePool;
  signs: InstancePool;
  awnings: InstancePool;
  awningStripes?: InstancePool;
  marquees?: InstancePool;
  bladeSigns?: InstancePool;
  pilasters?: InstancePool;
  skylights?: InstancePool;
  bulkheads?: InstancePool;
  chimneys?: InstancePool;
  fireDamageDecor?: FireDamageDecor;
  hydrants: InstancePool;
  trashCans?: InstancePool;
  trees: InstancePool;
  treeModels?: SculptTrees;
  fireEscapes: InstancePool;
  interiorMachines: InstancePool;
  cutawayCaps: InstancePool;
  cutawayLinings: InstancePool;
  furniture: Map<FurnitureKind, InstancePool>;
  interiorStorage: InstancePool;
  lamps: InstancePool;
  tanks: InstancePool;
  columns: InstancePool;
  cityEffects?: CityEffects;
  vehicleProfile(kind: VehicleTypeId): { width: number; height: number; length: number; nose: number; lampY: number };
  useTaggedBuildings(hidden: boolean): (() => void) | null;
}

export function computeGroundReach(zoom: number, width: number, height: number): number {
  const viewH = 240 / zoom;
  const viewW = viewH * (width / height);
  return viewH * Math.SQRT1_2 / (2 * Math.sin(CAMERA_ELEVATION)) + viewW * Math.SQRT1_2 / 2;
}

export function clampSceneTarget(host: Pick<SceneCameraHost, 'world' | 'target' | 'zoom' | 'width' | 'height'>): void {
  const { width: cityW, height: cityH } = projectedCitySize(host.world);
  const reach = computeGroundReach(host.zoom, host.width, host.height);
  const low = (span: number) => Math.min(span / 2, reach - 40);
  const high = (span: number) => Math.max(span / 2, span - reach + 40);
  host.target.x = clamp(host.target.x, low(cityW), high(cityW));
  host.target.z = clamp(host.target.z, low(cityH), high(cityH));
}

export function updateSceneCamera(host: SceneCameraHost): void {
  const aspect = host.width / host.height;
  const viewH = 240 / host.zoom;
  const viewW = viewH * aspect;
  host.camera.left = -viewW / 2;
  host.camera.right = viewW / 2;
  host.camera.top = viewH / 2;
  host.camera.bottom = -viewH / 2;

  const dist = 900;
  const side = host.flipped ? -1 : 1;
  const dir = new THREE.Vector3(side, Math.SQRT2 * Math.tan(CAMERA_ELEVATION), side).normalize();
  host.camera.position.copy(host.target).addScaledVector(dir, dist);
  host.camera.lookAt(host.target);
  host.camera.updateProjectionMatrix();

  host.bounce.position.set(side * 720, 120, side * 560);

  const minShadowExtent = lerp(110, 60, smoothstep(4, 8, host.zoom));
  const s = clamp(viewH * 0.85, minShadowExtent, 620);
  const cam = host.sun.shadow.camera;
  cam.left = -s;
  cam.right = s;
  cam.top = s;
  cam.bottom = -s;
  cam.updateProjectionMatrix();

  const streetDetail = host.zoom > 0.42;
  const near = host.zoom > 0.8;
  const close = host.zoom > 1.6;
  host.signs.mesh.visible = streetDetail;
  host.awnings.mesh.visible = streetDetail;
  if (host.awningStripes) host.awningStripes.mesh.visible = streetDetail;
  if (host.marquees) host.marquees.mesh.visible = streetDetail;
  if (host.bladeSigns) host.bladeSigns.mesh.visible = streetDetail;
  if (host.pilasters) host.pilasters.mesh.visible = streetDetail;
  if (host.skylights) host.skylights.mesh.visible = streetDetail;
  if (host.bulkheads) host.bulkheads.mesh.visible = streetDetail;
  if (host.chimneys) host.chimneys.mesh.visible = streetDetail;
  if (host.fireDamageDecor) {
    for (const p of host.fireDamageDecor.pools) p.mesh.visible = streetDetail;
  }
  host.hydrants.mesh.visible = streetDetail;
  if (host.trashCans) host.trashCans.mesh.visible = streetDetail;
  host.trees.mesh.visible = host.zoom > 0.7;
  if (host.treeModels) host.treeModels.group.visible = host.zoom > 0.7;
  host.fireEscapes.mesh.visible = streetDetail;
  host.interiorMachines.mesh.visible = near;
  host.cutawayCaps.mesh.visible = near;
  host.cutawayLinings.mesh.visible = near;
  for (const pool of host.furniture.values()) pool.mesh.visible = near;
  host.interiorStorage.mesh.visible = near;
  host.lamps.mesh.visible = host.zoom > 0.75;
  host.tanks.mesh.visible = streetDetail;
  host.columns.mesh.visible = close || host.zoom > 0.9;

  if (host.scene.fog) {
    const fog = host.scene.fog as THREE.Fog;
    fog.near = 700 + viewH * 1.4;
    fog.far = 1700 + viewH * 5.5;
  }
}

export function renderSceneTaggedView(host: SceneCameraHost, t: TaggedView): void {
  const r = t.rect;
  if (!r || !t.visible || !host.streetsOpen) return;
  const left = Math.max(0, r.clipLeft ?? r.x), right = Math.min(host.width, r.clipRight ?? r.x + r.width);
  const top = Math.max(0, r.clipTop), bottom = Math.min(host.height, r.clipBottom);
  if (right <= left || bottom <= top) return;
  const sunPosition = host.sun.position.clone();
  const sunTarget = host.sun.target.position.clone();
  const bouncePosition = host.bounce.position.clone();
  const shadowCamera = host.sun.shadow.camera;
  const shadowBounds = [shadowCamera.left, shadowCamera.right, shadowCamera.top, shadowCamera.bottom];
  const ringVisible = host.selectionRing.visible;
  const restoreBuildings = host.useTaggedBuildings(r.mode === 'street');
  const watched = host.world.people[r.personId];
  const profile = watched && host.vehicleProfile(vehicleForPerson(host.world, watched));
  const radius = watched?.inVehicle && profile ? Math.hypot(profile.length, profile.width) / 2 + 0.2 : 0.35 * CHARACTER_SCALE;
  t.update(t.target.x, t.target.y, t.target.z, host.picks.mesh, host.buildingSig * 2 + (r.mode === 'street' ? 1 : 0), radius);
  const clipping = host.renderer.localClippingEnabled;
  const clipped = new Map<THREE.Material, { planes: THREE.Plane[] | null; shadows: boolean }>();
  try {
    if (t.obscured && r.mode === 'street') {
      for (const pool of [...host.wallPools, ...host.cutawayWalls, ...host.decor]) {
        for (const material of Array.isArray(pool.mesh.material) ? pool.mesh.material : [pool.mesh.material]) {
          if (clipped.has(material)) continue;
          clipped.set(material, { planes: material.clippingPlanes, shadows: material.clipShadows });
          material.clippingPlanes = [host.taggedCutPlane];
          material.clipShadows = true;
        }
      }
      host.renderer.localClippingEnabled = true;
    }
    host.sun.position.add(t.target).sub(sunTarget);
    host.sun.target.position.copy(t.target);
    host.sun.target.updateMatrixWorld(true);
    host.bounce.position.set(t.side * 720, 120, t.side * 560);
    host.sun.updateMatrixWorld();
    host.bounce.updateMatrixWorld();
    const baseExtent = r.mode === 'street' ? 36 : 90;
    const frustumExtent = Math.ceil(Math.max(Math.abs(t.camera.right), Math.abs(t.camera.top)) * 1.5);
    const extent = Math.max(baseExtent, frustumExtent);
    shadowCamera.left = -extent; shadowCamera.right = extent;
    shadowCamera.top = extent; shadowCamera.bottom = -extent;
    shadowCamera.updateProjectionMatrix();
    host.selectionRing.visible = false;
    host.renderer.setViewport(r.x, host.height - r.y - r.height, r.width, r.height);
    host.renderer.setScissor(left, host.height - bottom, right - left, bottom - top);
    host.renderer.setScissorTest(true);
    host.cityEffects?.setLowered(r.mode === 'street');
    host.renderer.render(host.scene, t.camera);
  } finally {
    for (const [material, before] of clipped) {
      material.clippingPlanes = before.planes;
      material.clipShadows = before.shadows;
    }
    host.renderer.localClippingEnabled = clipping;
    restoreBuildings?.();
    host.cityEffects?.setLowered(host.hiddenRoofs);
    host.sun.position.copy(sunPosition);
    host.sun.target.position.copy(sunTarget);
    host.sun.target.updateMatrixWorld(true);
    host.bounce.position.copy(bouncePosition);
    host.sun.updateMatrixWorld();
    host.bounce.updateMatrixWorld();
    [shadowCamera.left, shadowCamera.right, shadowCamera.top, shadowCamera.bottom] = shadowBounds;
    shadowCamera.updateProjectionMatrix();
    host.selectionRing.visible = ringVisible;
    host.renderer.setViewport(0, 0, host.width, host.height);
    host.renderer.setScissorTest(false);
  }
}
