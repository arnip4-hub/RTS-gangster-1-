import * as THREE from 'three';
import { cityBlockAt } from '../../sim/cityLayout';
import { CELL } from '../../sim/constants';
import type { ID, Person, VehicleTypeId, WorldState } from '../../sim/types';
import { projectPoint, projectVehiclePose, projectX, projectY, unprojectPoint } from '../avenueProjection';
import { CHARACTER_SCALE } from '../detailedCharacters';
import { InstancePool } from '../pool';
import { previewStreetPosition, type PreviewActorMotion } from '../previewActorMotion';
import { streetSurfaceHeight } from '../streetSurface';
import { actorSightlineHits } from '../taggedView';
import { KERB_H } from '../util';
import { vehicleForPerson } from '../vehicles';
import { CAMERA_ELEVATION, MAX_AGENTS, type PickResult } from './sceneTypes';

export interface ScenePickingHost {
  world: WorldState;
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  ground: THREE.Mesh;
  raycaster: THREE.Raycaster;
  pointer: THREE.Vector2;
  projScratch: THREE.Vector3;
  streetsOpen: boolean;
  planningPeople?: Map<ID, { x: number; y: number }>;
  planningPersonMarks: InstancePool | null;
  agentMesh: THREE.InstancedMesh;
  agentIds: ID[];
  picks: InstancePool;
  sightProxies?: InstancePool;
  buildingIds: ID[];
  selectedPersonId: ID | null;
  selectedPersonIds?: ID[];
  selectedBuildingId: ID | null;
  hiddenRoofs: boolean;
  groundCutawayAll?: boolean;
  autoFocusCutaway?: boolean;
  buildingsRemoved: boolean;
  subMinute: number;
  taggedPreview: PreviewActorMotion;
  target: THREE.Vector3;
  flipped: boolean;
  buildingSig: number;
  foregroundCutaways: Set<ID>;
  cutawayRay: THREE.Raycaster;
  cutawayPoint: THREE.Vector3;
  cutawayCamera: THREE.Vector3;
  cutawayPerson: ID | null;
  cutawayBuilding: ID | null;
  cutawayFlipped: boolean;
  cutawayRevision: number;
  cutawayRadius: number;
  mat4: THREE.Matrix4;
  buildingsDirty: boolean;
  vehicleProfile(kind: VehicleTypeId): { width: number; height: number; length: number; nose: number; lampY: number };
  useTaggedBuildings(hidden: boolean): (() => void) | null;
  clearBuildingViews(): void;
}

export function projectScenePoint(host: ScenePickingHost, x: number, y: number, rect: DOMRect): { x: number; y: number } {
  host.projScratch.set(projectX(host.world, x), KERB_H + 1, projectY(host.world, y)).project(host.camera);
  return { x: ((host.projScratch.x + 1) / 2) * rect.width, y: ((1 - host.projScratch.y) / 2) * rect.height };
}

export function pickGroundPoint(host: ScenePickingHost, clientX: number, clientY: number, rect: DOMRect): { x: number; y: number } | null {
  if (!rect.width || !rect.height) return null;
  host.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  host.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  host.raycaster.setFromCamera(host.pointer, host.camera);
  const hit = host.raycaster.intersectObject(host.ground, false)[0];
  return hit ? unprojectPoint(host.world, { x: hit.point.x, y: hit.point.z }) : null;
}

export function pickScene(host: ScenePickingHost, clientX: number, clientY: number, rect: DOMRect): PickResult {
  host.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  host.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  host.raycaster.setFromCamera(host.pointer, host.camera);

  const result: PickResult = { buildingId: null, blockId: null, personId: null, point: { x: 0, y: 0 } };

  if (!host.streetsOpen && host.planningPeople?.size) {
    let nearest = 9;
    for (const [id, pos] of host.planningPeople) {
      const projected = new THREE.Vector3(projectX(host.world, pos.x), KERB_H + 0.35, projectY(host.world, pos.y)).project(host.camera);
      if (projected.z < -1 || projected.z > 1) continue;
      const distance = Math.hypot((projected.x - host.pointer.x) * rect.width / 2, (projected.y - host.pointer.y) * rect.height / 2);
      if (distance < nearest) { nearest = distance; result.personId = id; result.point = { ...pos }; }
    }
    if (result.personId != null) return result;
  }

  if (host.streetsOpen && host.agentMesh.count > 0) {
    const hits = host.raycaster.intersectObject(host.agentMesh, false);
    if (hits.length && hits[0].instanceId != null) {
      result.personId = host.agentIds[hits[0].instanceId] ?? null;
    }
  }
  if (host.picks.mesh.count > 0) {
    const hits = host.raycaster.intersectObject(host.picks.mesh, false);
    if (hits.length && hits[0].instanceId != null) {
      const id = host.buildingIds[hits[0].instanceId];
      if (id != null) {
        result.buildingId = id;
        result.blockId = host.world.buildings[id]?.blockId ?? null;
        result.point = unprojectPoint(host.world, { x: hits[0].point.x, y: hits[0].point.z });
      }
    }
  }
  const groundHit = host.raycaster.intersectObject(host.ground, false);
  if (groundHit.length) {
    const p = groundHit[0].point;
    result.point = unprojectPoint(host.world, { x: p.x, y: p.z });
    if (result.blockId == null) {
      const gx = Math.floor(result.point.x / CELL);
      const gy = Math.floor(result.point.y / CELL);
      if (gx >= 0 && gy >= 0 && gx < host.world.gridW && gy < host.world.gridH) {
        result.blockId = cityBlockAt(host.world, gx, gy)?.id ?? null;
      }
    }
  }
  return result;
}

export function setScenePlanningPeople(host: ScenePickingHost, people: Person[], selected: ID | null): void {
  host.planningPeople = new Map(people.map(p => [p.id, { ...p.pos }]));
  if (!host.planningPersonMarks && people.length) {
    const geometry = new THREE.RingGeometry(0.8, 1.8, 24);
    geometry.rotateX(-Math.PI / 2);
    host.planningPersonMarks = new InstancePool(
      geometry,
      new THREE.MeshBasicMaterial({ depthTest: false, depthWrite: false, toneMapped: false }),
      MAX_AGENTS,
      { color: true },
    );
    host.planningPersonMarks.mesh.renderOrder = 12;
    host.scene.add(host.planningPersonMarks.mesh);
  }
  const marks = host.planningPersonMarks;
  if (!marks) return;
  marks.reset();
  const matrix = new THREE.Matrix4(), blue = new THREE.Color(0x387cdf), red = new THREE.Color(0xd63832);
  for (const p of people) {
    marks.push(
      matrix.makeTranslation(projectX(host.world, p.pos.x), KERB_H + 0.35, projectY(host.world, p.pos.y)),
      p.id === selected ? red : blue,
    );
  }
  marks.commit();
}

export function updateSceneForegroundCutaways(host: ScenePickingHost): void {
  if (host.hiddenRoofs && host.groundCutawayAll) {
    if (host.foregroundCutaways.size > 0) {
      host.foregroundCutaways = new Set();
      if (typeof host.clearBuildingViews === 'function') host.clearBuildingViews();
      host.buildingsDirty = true;
    }
    host.cutawayPerson = null;
    host.cutawayBuilding = null;
    host.cutawayPoint.set(Infinity, Infinity, Infinity);
    host.cutawayCamera.set(Infinity, Infinity, Infinity);
    return;
  }

  const person = host.selectedPersonId == null ? null : host.world.people[host.selectedPersonId];
  const extraIds = host.selectedPersonIds?.length ? host.selectedPersonIds : person ? [person.id] : [];
  const watchedPeople: Person[] = [];
  for (const id of extraIds) {
    const p = host.world.people?.[id];
    if (p) watchedPeople.push(p);
  }
  if (person && !watchedPeople.includes(person)) watchedPeople.unshift(person);

  const selectedBuilding =
    host.selectedBuildingId != null ? host.world.buildings?.[host.selectedBuildingId] : undefined;
  const selectedLot = selectedBuilding ? host.world.lots?.[selectedBuilding.lotId] : undefined;
  const vSelBuilding = selectedLot ? projectPoint(host.world, selectedLot.center) : null;

  const next = new Set<ID>();
  const watching = watchedPeople.length > 0 || host.selectedBuildingId != null || !!host.autoFocusCutaway;
  if (host.hiddenRoofs && !host.buildingsRemoved && host.streetsOpen && watching) {
    const lead = watchedPeople[0] ?? person;
    const rawPos = lead ? previewStreetPosition(lead, host.world, host.subMinute, host.taggedPreview) : null;
    const vPos = rawPos
      ? lead?.inVehicle
        ? projectVehiclePose(host.world, rawPos.x, rawPos.y, host.taggedPreview.facing)
        : projectPoint(host.world, rawPos)
      : null;
    const profile = lead && host.vehicleProfile(vehicleForPerson(host.world, lead));
    const radius = lead?.inVehicle && profile ? Math.hypot(profile.length, profile.width) / 2 + 0.2 : 0.35 * CHARACTER_SCALE;
    const h = lead?.inVehicle && profile ? profile.height / 2 : CHARACTER_SCALE;
    const point =
      rawPos && vPos
        ? new THREE.Vector3(vPos.x, streetSurfaceHeight(host.world, rawPos.x, rawPos.y) + h, vPos.y)
        : vSelBuilding
          ? new THREE.Vector3(vSelBuilding.x, KERB_H + 1.4, vSelBuilding.y)
          : host.target;
    const multiSig = watchedPeople.length > 1 ? watchedPeople.reduce((acc, p) => (acc * 31 + p.id) | 0, 7) : (lead?.id ?? null);
    if (
      host.cutawayRadius === radius &&
      host.cutawayPerson === multiSig &&
      host.cutawayBuilding === host.selectedBuildingId &&
      host.cutawayFlipped === host.flipped &&
      host.cutawayRevision === host.buildingSig &&
      host.cutawayPoint.distanceToSquared(point) < 0.25 &&
      host.cutawayCamera.distanceToSquared(host.target) < 0.25
    ) return;

    const restore = host.useTaggedBuildings(false);
    try {
      const side = host.flipped ? -1 : 1;
      const direction = new THREE.Vector3(side, Math.SQRT2 * Math.tan(CAMERA_ELEVATION), side).normalize();
      const sight = (host.sightProxies ?? host.picks).mesh;
      sight.updateMatrixWorld(true);
      const focus = new THREE.Vector3(host.target.x, KERB_H + 1, host.target.z);
      const geometry = sight.geometry;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      const localFocus = new THREE.Vector3();
      for (let i = 0; i < sight.count; i++) {
        sight.getMatrixAt(i, host.mat4);
        localFocus.copy(focus).applyMatrix4(host.mat4.invert());
        if (geometry.boundingBox!.containsPoint(localFocus)) next.add(host.buildingIds[i]);
      }
      const focusRadius = host.autoFocusCutaway ? 14 : 6;
      const hits = actorSightlineHits(host.cutawayRay, focus, direction, focusRadius, sight);
      if (vSelBuilding) {
        const bFocus = new THREE.Vector3(vSelBuilding.x, KERB_H + 1.4, vSelBuilding.y);
        const bRadius = Math.max(6, Math.min(14, (selectedLot?.bounds?.w ?? 12) * 0.45));
        hits.push(...actorSightlineHits(host.cutawayRay, bFocus, direction, bRadius, sight));
      }
      for (const wp of watchedPeople) {
        const wpRaw = wp === lead && rawPos ? rawPos : previewStreetPosition(wp, host.world, host.subMinute, host.taggedPreview);
        const wpProj = wp.inVehicle
          ? projectVehiclePose(host.world, wpRaw.x, wpRaw.y, host.taggedPreview.facing)
          : projectPoint(host.world, wpRaw);
        const wpProf = host.vehicleProfile(vehicleForPerson(host.world, wp));
        const wpRad = wp.inVehicle && wpProf ? Math.hypot(wpProf.length, wpProf.width) / 2 + 0.35 : Math.max(radius, 1.4);
        const wpH = wp.inVehicle && wpProf ? wpProf.height / 2 : CHARACTER_SCALE;
        const wpPoint = new THREE.Vector3(wpProj.x, streetSurfaceHeight(host.world, wpRaw.x, wpRaw.y) + wpH, wpProj.y);
        hits.push(...actorSightlineHits(host.cutawayRay, wpPoint, direction, wpRad, sight));
      }
      for (const hit of hits) {
        if (hit.instanceId != null) {
          const id = host.buildingIds[hit.instanceId];
          if (id != null) next.add(id);
        }
      }
      if (host.selectedBuildingId != null) next.add(host.selectedBuildingId);
    } finally {
      restore?.();
    }
    host.cutawayPerson = multiSig;
    host.cutawayBuilding = host.selectedBuildingId;
    host.cutawayRadius = radius;
    host.cutawayPoint.copy(point);
    host.cutawayCamera.copy(host.target);
    host.cutawayFlipped = host.flipped;
    host.cutawayRevision = host.buildingSig;
  } else {
    host.cutawayPerson = null;
    host.cutawayBuilding = null;
    host.cutawayPoint.set(Infinity, Infinity, Infinity);
    host.cutawayCamera.set(Infinity, Infinity, Infinity);
  }
  if (next.size !== host.foregroundCutaways.size || [...next].some(id => !host.foregroundCutaways.has(id))) {
    host.foregroundCutaways = next;
    if (typeof host.clearBuildingViews === 'function') host.clearBuildingViews();
    host.buildingsDirty = true;
  }
}
