import { visualKerbside } from './sceneVehicles';
import * as THREE from 'three';
import { coronerPickupAt, hearseAt } from '../../sim/bodyRecovery';
import { BURNING_TIMING, escapeSample } from '../../sim/burningEscape';
import { campaignMinute } from '../../sim/calendar';
import { BLOCK_SIZE, GANG_COLORS, MINUTES_PER_SECOND } from '../../sim/constants';
import { peopleList } from '../../sim/entityLists';
import { previewGoodsDelivery } from '../../sim/goodsDelivery';
import { driveFrom, previewVehicle } from '../../sim/movement';
import { specialistParticipants } from '../../sim/specialistJobs';
import { atOffice, officeDoors, vehicleDriver, vehicleOf } from '../../sim/transport';
import type { ID, Person, PoliceSquadCar, Vec2, VehicleTypeId, WorldState } from '../../sim/types';
import { policeSquadVehicleKind } from '../../sim/data/vehicles';
import { roadHeading } from '../../sim/vehicleNavigation';
import { ActorLayer, ActorMotion, actorStyleFor } from '../actorLayer';
import { projectPoint, projectVehiclePose, projectX, projectY } from '../avenueProjection';
import { BurningPeople } from '../burningPeople';
import { CharacterActions, liveCharacterAction, type CharacterAction } from '../characterActions';
import {
  characterInView,
  characterNeedsDetail,
  characterPixelHeight,
  DETAIL_KEEP_METRES,
  MAX_DETAILED_STREET_CHARACTERS,
} from '../characterDetail';
import {
  bossInsideOffice,
  carriesExplosives,
  characterPriority,
  streetPersonVisible,
  workingInside,
} from '../characterPresentation';
import type { CharacterWardrobe } from '../characterWardrobe';
import { heldCorpseAction, streetCorpseStage } from '../corpsePresentation';
import { dailyMotion, deliveryDriver, isRunningFootMotion, loadingShuttle } from '../dailyMotion';
import { CHARACTER_SCALE } from '../detailedCharacters';
import { EmergencyHoses } from '../emergencyHoses';
import { packGaitAux, resolveGaitProfile } from '../gaitArchetypes';
import { LIGHT_DETAILED_STREET_CHARACTERS, type GraphicsQuality } from '../graphicsQuality';
import { drawBars, drawHand, markerTexture } from '../markerTextures';
import { PedestrianFlow, type PedestrianFlowInput } from '../pedestrianFlow';
import { InstancePool } from '../pool';
import { previewActorMotion, previewStreetPosition, type PreviewActorMotion } from '../previewActorMotion';
import { SculptReviewLayer } from '../sculptReviewLayer';
import { streetSurfaceHeight, visualStreetSurfaceHeight } from '../streetSurface';
import { TaggedViews } from '../taggedView';
import { TextureOwner } from '../textureOwnership';
import { KERB_H, r01, rint } from '../util';
import { CORONER_VEHICLE_PAINT, FIRE_ENGINE_PAINT, vehiclePaintFor } from '../vehicleLivery';
import { vehicleForPerson } from '../vehicles';
import { COAT_COLORS, MAX_AGENTS, VEHICLE_GROUND_CLEARANCE, type DriverEntry } from './sceneTypes';

export function buildSceneAgents(scene: THREE.Scene, ownedTextures: TextureOwner): {
  actors: ActorLayer;
  agentMesh: THREE.InstancedMesh;
  footRings: InstancePool;
  waitMarks: InstancePool;
  arrestMarks: InstancePool;
} {
  const actors = new ActorLayer(scene, MAX_AGENTS);
  for (const mesh of actors.meshes) mesh.userData.actorRootHeight = KERB_H + 0.008;
  const mat = new THREE.MeshBasicMaterial({ visible: false });
  const agentGeo = new THREE.BoxGeometry(0.68, 1.97, 0.66);
  agentGeo.translate(0, 0.985, 0);
  const agentMesh = new THREE.InstancedMesh(agentGeo, mat, MAX_AGENTS);
  agentMesh.name = 'actor-picking-envelopes';
  agentMesh.userData.pickingOnly = true;
  agentMesh.frustumCulled = false;
  agentMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  agentMesh.count = 0;
  scene.add(agentMesh);

  const ringGeo = new THREE.RingGeometry(0.42, 0.51, 24);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false });
  const footRings = new InstancePool(ringGeo, ringMat, MAX_AGENTS / 4, { color: true, dynamic: true });
  footRings.mesh.renderOrder = 9;
  scene.add(footRings.mesh);

  const markGeo = new THREE.PlaneGeometry(1.45, 1.45);
  const markMat = (draw: (ctx: CanvasRenderingContext2D) => void) =>
    new THREE.MeshBasicMaterial({ map: ownedTextures.own(markerTexture(draw)), transparent: true, depthTest: false, depthWrite: false });
  const waitMarks = new InstancePool(markGeo, markMat(drawHand), MAX_AGENTS / 4, { dynamic: true });
  const arrestMarks = new InstancePool(markGeo, markMat(drawBars), MAX_AGENTS / 8, { dynamic: true });
  for (const p of [waitMarks, arrestMarks]) {
    p.mesh.renderOrder = 12;
    scene.add(p.mesh);
  }
  return { actors, agentMesh, footRings, waitMarks, arrestMarks };
}

export interface SceneActorsHost {
  world: WorldState;
  camera: THREE.OrthographicCamera;
  target: THREE.Vector3;
  height: number;
  graphicsQuality: GraphicsQuality;
  subMinute: number;
  simClock: number;
  actionDelta: number;
  actionsEnabled: boolean;
  overlayGang: ID | null;
  selectedPersonId: ID | null;
  peopleGrid: { key: string; cells: Map<number, Person[]> } | null;
  agentIds: ID[];
  burningPeople?: BurningPeople;
  emergencyHoses?: EmergencyHoses;
  actors: ActorLayer;
  actorMotion: ActorMotion;
  pedestrianFlow?: PedestrianFlow;
  characterActions: CharacterActions;
  sculptModels: SculptReviewLayer | null;
  sculptModelsActive: boolean;
  drivers: DriverEntry[];
  standingCars: { x: number; y: number }[];
  pulledIn: Map<string, number>;
  lastVehicleYaw?: Map<string, number>;
  footRings: InstancePool;
  waitMarks: InstancePool;
  arrestMarks: InstancePool;
  tagged: TaggedViews;
  corpseFacings: Map<ID, number>;
  escortHeadings?: Map<ID, number>;
  shuttleSeen: Map<number, { x: number; y: number }>;
  lastDetailedIds: ReadonlySet<number>;
  characterDetailStats: { bodyPixels: number; inView: number; eligible: number; detailed: number; simplified: number };
  actorPreview: PreviewActorMotion;
  taggedPreview: PreviewActorMotion;
  projScratch: THREE.Vector3;
  dummy: THREE.Object3D;
  colorScratch: THREE.Color;
  tintScratch: THREE.Color;
  agentMesh: THREE.InstancedMesh;
  selectionRing: THREE.Mesh;
  personHalo: THREE.Mesh;
  groundReach(): number;
  wardrobeFor(person: Person): CharacterWardrobe | undefined;
  vehicleProfile(kind: VehicleTypeId): { width: number; height: number; length: number; nose: number; lampY: number };
  pullIn(key: string, pos: { x: number; y: number }, standing: boolean, advance?: boolean): void;
}

function snapCardinalFacing(facing: number): number {
  return Math.round(facing / (Math.PI / 2)) * (Math.PI / 2);
}

/**
 * Rate-damped escort trailing pose anchored to the arresting officer's rendered position.
 * Swings smoothly along a natural arc (< 0.15m/frame) around 90° corners and holds steady
 * during crosswalk pauses so `ActorMotion.sample` never triggers a > 0.9m gait reset.
 */
export function stepDampedEscortPose(
  prevHeading: number | undefined,
  targetHeading: number,
  officerMoving: boolean,
  officerX: number,
  officerZ: number,
  transport: 'escorted' | 'scene',
  dt: number,
): { x: number; z: number; facing: number; heading: number } {
  let heading: number;
  if (prevHeading == null) {
    heading = targetHeading;
  } else if (!officerMoving) {
    heading = prevHeading;
  } else {
    let diff = targetHeading - prevHeading;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    const maxStep = Math.min(0.18, Math.max(0.015, (dt > 0 ? dt : 1 / 60) * 3.2));
    const step = Math.max(-maxStep, Math.min(maxStep, diff));
    heading = prevHeading + step;
  }
  if (transport === 'scene') {
    let faceOfficer = heading + Math.PI;
    while (faceOfficer > Math.PI) faceOfficer -= Math.PI * 2;
    while (faceOfficer < -Math.PI) faceOfficer += Math.PI * 2;
    return {
      x: officerX + Math.sin(heading) * 0.62,
      z: officerZ + Math.cos(heading) * 0.62,
      facing: faceOfficer,
      heading,
    };
  }
  return {
    x: officerX - Math.sin(heading) * 0.68 + Math.cos(heading) * 0.30,
    z: officerZ - Math.cos(heading) * 0.68 - Math.sin(heading) * 0.30,
    facing: heading,
    heading,
  };
}

/**
 * Determine a driven vehicle's true road heading:
 * 1. Sub-minute motion tangent when actively advancing (`preview.moving`),
 * 2. Next active route waypoint (`driver.path` / `driver.dest`) when paused at an intersection or pedestrian crossing
 *    (preventing `roadHeading`'s horizontal/vertical tie-breaker at junctions from snapping stopped cars 90Â° sideways!),
 * 3. Last driving road axis when arriving/parked at the kerb,
 * 4. Nearest street lane fallback (`roadHeading`) on cold spawn.
 */
export function resolveDrivingFacing(
  w: WorldState,
  driver: Person,
  rawPos: { x: number; y: number },
  preview: PreviewActorMotion,
  lastYaw?: number,
): number {
  if (preview.moving) return preview.facing;
  const trail = driveFrom.get(driver);
  if (trail && trail.length > 0) {
    const lastPt = trail[trail.length - 1];
    const tdx = driver.pos.x - lastPt.x;
    const tdy = driver.pos.y - lastPt.y;
    if (tdx * tdx + tdy * tdy > 0.04) return Math.atan2(tdx, tdy);
  }
  if (driver.path.length >= 2) {
    const hop0x = driver.path[0].x - driver.pos.x;
    const hop0y = driver.path[0].y - driver.pos.y;
    const leg1x = driver.path[1].x - driver.path[0].x;
    const leg1y = driver.path[1].y - driver.path[0].y;
    if (hop0x * hop0x + hop0y * hop0y <= 18 && leg1x * leg1x + leg1y * leg1y > 20) {
      return Math.atan2(leg1x, leg1y);
    }
  }
  for (const wp of driver.path) {
    const dx = wp.x - driver.pos.x;
    const dy = wp.y - driver.pos.y;
    if (dx * dx + dy * dy > 0.04) return Math.atan2(dx, dy);
  }
  if (driver.dest) {
    const dx = driver.dest.x - driver.pos.x;
    const dy = driver.dest.y - driver.pos.y;
    if (dx * dx + dy * dy > 0.04) return Math.atan2(dx, dy);
  }
  if (lastYaw != null) return snapCardinalFacing(lastYaw + Math.PI / 2);
  return roadHeading(w, rawPos);
}

type ActorScratch = {
  nearby: Person[];
  visitedCells: Set<number>;
  people: Person[];
  policeFleetOccupants: Map<ID, PoliceSquadCar>;
  firePassengers: Map<ID, Person>;
  flowInputs: PedestrianFlowInput[];
  vehicleObstacles: { x: number; z: number; facing: number; halfL: number; halfW: number }[];
};
const actorScratch = new WeakMap<SceneActorsHost, ActorScratch>();

export function findPeopleNear(
  host: Pick<SceneActorsHost, 'world' | 'peopleGrid'>,
  areas: readonly { x: number; z: number; r: number }[],
  watched: ReadonlySet<ID>,
  out: Person[] = [],
  seen: Set<number> = new Set(),
): Person[] {
  const w = host.world;
  const CELL = BLOCK_SIZE;
  const key = `${w.week}:${w.minute}:${w.nextId}`;
  if (host.peopleGrid?.key !== key) {
    const cells = new Map<number, Person[]>();
    for (const p of peopleList(w)) {
      const vx = projectX(w, p.pos.x);
      const vy = projectY(w, p.pos.y);
      const c = Math.floor(vx / CELL) * 4096 + Math.floor(vy / CELL);
      const list = cells.get(c);
      if (list) list.push(p); else cells.set(c, [p]);
    }
    host.peopleGrid = { key, cells };
  }
  seen.clear();
  out.length = 0;
  for (const a of areas) {
    const x0 = Math.floor((a.x - a.r) / CELL) - 1, x1 = Math.floor((a.x + a.r) / CELL) + 1;
    const z0 = Math.floor((a.z - a.r) / CELL) - 1, z1 = Math.floor((a.z + a.r) / CELL) + 1;
    for (let gx = x0; gx <= x1; gx++) for (let gz = z0; gz <= z1; gz++) {
      const cellKey = gx * 4096 + gz;
      if (seen.has(cellKey)) continue;
      seen.add(cellKey);
      const list = host.peopleGrid.cells.get(cellKey);
      if (list) for (const p of list) out.push(p);
    }
  }
  for (const id of watched) { const p = w.people[id]; if (p && !out.includes(p)) out.push(p); }
  return out.sort((a, b) => a.id - b.id);
}

const cachedOfficeDoors = new WeakMap<
  WorldState,
  { week: number; minute: number; byGang: Map<ID, Vec2[]> }
>();

type BodyRecoveryPerson = Person & { bodyRecovery: NonNullable<Person['bodyRecovery']> };

const cachedBodyRecovery = new WeakMap<
  WorldState,
  { key: string; list: BodyRecoveryPerson[] }
>();

/** Dead people with an active coroner/hearse recovery record, cached once per sim minute. */
export function activeBodyRecoveryPeople(w: WorldState): readonly BodyRecoveryPerson[] {
  const key = `${w.week}:${w.minute}:${w.nextId}:${w.crimes?.length ?? 0}`;
  const cached = cachedBodyRecovery.get(w);
  if (cached && cached.key === key) return cached.list;
  const list: BodyRecoveryPerson[] = [];
  for (const p of peopleList(w)) {
    if (p.status === 'dead' && p.bodyRecovery) list.push(p as BodyRecoveryPerson);
  }
  cachedBodyRecovery.set(w, { key, list });
  return list;
}

function getCachedOfficeDoors(w: WorldState, gangId: ID): Vec2[] {
  let entry = cachedOfficeDoors.get(w);
  if (!entry || entry.week !== w.week || entry.minute !== w.minute) {
    entry = { week: w.week, minute: w.minute, byGang: new Map() };
    cachedOfficeDoors.set(w, entry);
  }
  let doors = entry.byGang.get(gangId);
  if (!doors) {
    doors = officeDoors(w, gangId);
    entry.byGang.set(gangId, doors);
  }
  return doors;
}

export function refreshSceneAgents(host: SceneActorsHost): void {
  let scratch = actorScratch.get(host);
  if (!scratch) {
    scratch = {
      nearby: [], visitedCells: new Set(), people: [], policeFleetOccupants: new Map(), firePassengers: new Map(),
      flowInputs: [], vehicleObstacles: [],
    };
    actorScratch.set(host, scratch);
  }
  const w = host.world;
  host.agentIds = [];
  host.burningPeople?.reset();
  host.emergencyHoses?.reset();
  host.actors.reset();
  host.sculptModels?.resetCharacters();
  host.drivers.length = 0;
  host.standingCars.length = 0;
  let i = 0;
  let haloShown = false;
  const reach = host.groundReach() + BLOCK_SIZE;
  const cx = host.target.x;
  const cz = host.target.z;
  host.footRings.reset();
  host.waitMarks.reset();
  host.arrestMarks.reset();

  const viewer = host.overlayGang != null ? w.gangs[host.overlayGang] : null;
  const known = new Set<ID>(viewer?.knownPeople ?? []);
  const viewerHex = viewer ? Number(GANG_COLORS[viewer.color].light.replace('#', '0x')) : 0xffffff;
  const coatHex = (p: Person): number => {
    if (p.role === 'police') return 0x263e59;
    if (p.role === 'fbi') return 0x24242c;
    if (p.gangId != null) {
      const gang = w.gangs[p.gangId];
      if (gang && (viewer == null || p.gangId === viewer.id || known.has(p.id))) {
        return Number(GANG_COLORS[gang.color].light.replace('#', '0x'));
      }
    } else if (p.role === 'hood' || p.role === 'lieutenant') return 0xf2f2f2;
    else if (p.role === 'snitch') return 0xcfa93f;
    return COAT_COLORS[rint(p.id, 86, COAT_COLORS.length)];
  };
  const cockpitSeats = (driver: Person, passenger?: Person) => ({
    occupants: passenger ? 2 : 1,
    driverHex: coatHex(driver),
    passengerHex: passenger ? coatHex(passenger) : undefined,
  });

  const watchedIds = host.tagged.watchedIds();
  for (const id of host.corpseFacings.keys()) {
    const person = w.people[id];
    if (!person || streetCorpseStage(person, w, host.subMinute) !== 'body') host.corpseFacings.delete(id);
  }
  const burning = (p: Person) => (p.burningEscape?.week === w.week ? p.burningEscape : undefined);
  const areas = [{ x: cx, z: cz, r: reach + 20 }];
  for (const view of host.tagged.views.values()) if (view.visible) areas.push({ x: view.target.x, z: view.target.z, r: 80 + 20 });
  const near = (p: Person) => {
    if (watchedIds.has(p.id)) return true;
    const vx = projectX(w, p.pos.x);
    const vz = projectY(w, p.pos.y);
    return areas.some(a => Math.max(Math.abs(vx - a.x), Math.abs(vz - a.z)) <= a.r);
  };

  const meeting = specialistParticipants(w);
  const doorsOf = (gangId: ID) => getCachedOfficeDoors(w, gangId);
  const { policeFleetOccupants, firePassengers, people } = scratch;
  policeFleetOccupants.clear();
  firePassengers.clear();
  people.length = 0;
  for (const car of Object.values(w.policeFleet ?? {})) {
    if (car.driverId != null && w.people[car.driverId]?.inVehicle) {
      policeFleetOccupants.set(car.driverId, car);
    }
    if (car.partnerId != null && w.people[car.partnerId]?.inVehicle) {
      policeFleetOccupants.set(car.partnerId, car);
    }
    if (car.driverId != null) {
      for (const cid of car.crewIds) {
        if (w.people[cid]?.inVehicle && !w.people[cid]?.vehicleKey) {
          policeFleetOccupants.set(cid, car);
        }
      }
    }
  }
  const visiblePerson = (p: Person) =>
    near(p) &&
    (p.status !== 'arrested' || streetPersonVisible(p, null)) &&
    (p.status === 'dead'
      ? streetCorpseStage(p, w, host.subMinute) === 'body'
      : burning(p)
        ? escapeSample(burning(p)!, w.minute + host.subMinute).time >= 0
        : !bossInsideOffice(p) &&
          !workingInside(w, p) &&
          !(p.gangId != null && atOffice(w, p, doorsOf(p.gangId))) &&
          (streetPersonVisible(p, watchedIds.has(p.id) ? p.id : host.selectedPersonId) ||
            meeting.has(p.id) ||
            ((host.actionsEnabled && host.characterActions.has(p.id) || host.characterActions.hasDeath(p.id)) &&
              !p.inVehicle &&
              p.status !== 'jailed' &&
              p.status !== 'kidnapped')));
  for (const person of findPeopleNear(host, areas, watchedIds, scratch.nearby, scratch.visitedCells)) {
    const response = person.emergencyResponse;
    const lead = response?.leadResponderId;
    if (person.inVehicle && person.status === 'active' && response?.week === w.week &&
      response.vehicleKind === 'fireEngine' && lead != null && lead !== person.id && !firePassengers.has(lead)) {
      firePassengers.set(lead, person);
    }
    if (visiblePerson(person)) people.push(person);
  }
  if (watchedIds.size) people.sort((a, b) => Number(watchedIds.has(b.id)) - Number(watchedIds.has(a.id)));
  const hdIds = new Set<number>(), visibleIds = new Set<number>();
  host.camera.updateMatrixWorld(true);
  const bodyPixels = characterPixelHeight(host.camera, host.height);
  host.characterDetailStats = { bodyPixels, inView: 0, eligible: 0, detailed: 0, simplified: 0 };
  if (host.sculptModelsActive) {
    const lastDetailed = host.lastDetailedIds;
    const detailDistance = (p: Person) =>
      Math.hypot(projectX(w, p.pos.x) - cx, projectY(w, p.pos.y) - cz) - (lastDetailed.has(p.id) ? DETAIL_KEEP_METRES : 0);
    const candidates = people.filter(p => {
      if (p.inVehicle && !loadingShuttle(w, p, host.simClock)) return false;
      if (!near(p)) return false;
      const rawPos = previewStreetPosition(p, w, host.subMinute, host.taggedPreview);
      const vPos = projectPoint(w, rawPos);
      const inTaggedView = host.tagged.contains(vPos.x, vPos.y);
      host.projScratch.set(vPos.x, streetSurfaceHeight(w, rawPos.x, rawPos.y) + 1, vPos.y).project(host.camera);
      const inMainView = characterInView(host.projScratch);
      if (inMainView) visibleIds.add(p.id);
      return inTaggedView || (inMainView && characterNeedsDetail(bodyPixels, p.id === host.selectedPersonId || watchedIds.has(p.id)));
    });
    candidates.sort((a, b) =>
      Number(!!burning(b)) - Number(!!burning(a)) ||
      Number(watchedIds.has(b.id)) - Number(watchedIds.has(a.id)) ||
      Number(host.characterActions.get(b.id)?.kind === 'throw') - Number(host.characterActions.get(a.id)?.kind === 'throw') ||
      (host.actionsEnabled ? Number(host.characterActions.has(b.id)) - Number(host.characterActions.has(a.id)) : 0) ||
      characterPriority(a, host.selectedPersonId, null, viewer?.id ?? null) -
        characterPriority(b, host.selectedPersonId, null, viewer?.id ?? null) ||
      detailDistance(a) - detailDistance(b) ||
      a.id - b.id,
    );
    const detailLimit = host.graphicsQuality === 'light' ? LIGHT_DETAILED_STREET_CHARACTERS : MAX_DETAILED_STREET_CHARACTERS;
    candidates.slice(0, detailLimit).forEach(p => hdIds.add(p.id));
    host.lastDetailedIds = hdIds;
    host.characterDetailStats.inView = visibleIds.size;
    host.characterDetailStats.eligible = candidates.length;
  }

  const deliveryDrivers = Object.values(w.goodsDeliveries ?? {}).flatMap(d => {
    const driver = deliveryDriver(w, d, host.simClock);
    if (!driver) return [];
    const vx = projectX(w, driver.pos.x), vz = projectY(w, driver.pos.y);
    if (Math.abs(vx - cx) > reach || Math.abs(vz - cz) > reach) return [];
    if (host.sculptModelsActive) hdIds.add(driver.id);
    return [driver];
  });
  host.sculptModels?.retainCharacters(hdIds);

  // Pre-compute visual sidewalk flow, rear-approach overtaking & 1930s gang squad unstacking
  let flowPositions: Map<ID, { x: number; z: number; offsetX: number; offsetZ: number }> | undefined;
  if (host.pedestrianFlow) {
    const { flowInputs, vehicleObstacles } = scratch;
    flowInputs.length = 0;
    vehicleObstacles.length = 0;
    for (const p of people) {
      if (flowInputs.length >= MAX_AGENTS) break;
      const shuttle = loadingShuttle(w, p, host.simClock);
      const fell = !shuttle && p.status === 'dead' ? host.shuttleSeen.get(p.id) : undefined;
      const rawPos = shuttle
        ? shuttle.pos
        : fell
          ? fell
          : previewStreetPosition(p, w, host.subMinute, host.taggedPreview);
      const vRaw = projectPoint(w, rawPos);
      const inTagged = host.tagged.contains(vRaw.x, vRaw.y);
      if (!inTagged && (Math.abs(vRaw.x - cx) > reach || Math.abs(vRaw.y - cz) > reach)) continue;

      const preview = previewActorMotion(p, host.subMinute, host.actorPreview, w);
      if (p.emergencyResponse && w.minute + host.subMinute < p.emergencyResponse.startMinute) {
        preview.x = p.pos.x;
        preview.y = p.pos.y;
        preview.moving = false;
      }
      const escape = burning(p);
      const burn = escape && escapeSample(escape, w.minute + host.subMinute);
      const shock = p.shockReaction?.week === w.week ? p.shockReaction : undefined;
      const shockTime = shock ? (w.minute + host.subMinute - shock.startMinute) / MINUTES_PER_SECOND : -1;
      const driving = p.inVehicle && !shuttle;
      const ownCorpse = p.status === 'dead' && streetCorpseStage(p, w, host.subMinute) === 'body';
      const walking = !ownCorpse && (shuttle ? shuttle.walking : burn ? burn.fleeing : shock ? false : preview.moving && !p.inVehicle);
      const running = walking && !shuttle && (!!burn?.fleeing || isRunningFootMotion(w, p));
      const baseFacing = shuttle
        ? shuttle.facing
        : driving
          ? resolveDrivingFacing(
              w,
              vehicleDriver(w, p),
              rawPos,
              preview,
              host.lastVehicleYaw?.get(
                p.emergencyResponse?.vehicleKind === 'fireEngine'
                  ? `fireEngine:${p.emergencyResponse.leadResponderId ?? p.id}`
                  : p.vehicleKey ?? `p${p.id}`,
              ),
            )
          : preview.moving || (p.status === 'arrested' && p.custody != null)
            ? preview.facing
            : r01(p.id, 3) * Math.PI * 2;
      const exempt =
        driving ||
        ownCorpse ||
        !!burn ||
        !!shuttle ||
        (shock != null && shockTime >= 0) ||
        (p.status === 'arrested' && (p.custody?.transport === 'escorted' || p.custody?.transport === 'scene')) ||
        p.emergencyResponse?.stage === 'working' ||
        p.closeCombat != null ||
        boardingBeside(w, p);
      flowInputs.push({
        id: p.id,
        person: p,
        x: vRaw.x,
        z: vRaw.y,
        facing: baseFacing,
        moving: walking,
        running,
        exempt,
      });
    }
    const kerbTmp = { x: 0, y: 0 };
    const pushCarBox = (raw: { x: number; y: number }, parked: boolean, facing: number, halfL = 2.45, halfW = 0.96) => {
      const p = parked ? visualKerbside(w, raw, kerbTmp) : raw;
      const vp = projectVehiclePose(w, p.x, p.y, facing);
      if (Math.abs(vp.x - cx) > reach || Math.abs(vp.y - cz) > reach) return;
      vehicleObstacles.push({ x: vp.x, z: vp.y, facing, halfL, halfW });
    };
    for (const car of Object.values(w.policeFleet ?? {})) {
      const drv = car.driverId == null ? undefined : w.people[car.driverId];
      const moving = drv != null && drv.status === 'active' && drv.inVehicle;
      const pKind = policeSquadVehicleKind(w, car);
      const prof = host.vehicleProfile(pKind);
      pushCarBox(
        moving ? drv.pos : car.pos,
        !moving,
        car.state === 'parkedStation' ? car.stationSlotFacing : roadHeading(w, car.pos),
        prof.length * 0.52,
        prof.width * 0.52,
      );
    }
    for (const car of Object.values(w.vipFleet ?? {})) {
      const owner = w.people[car.ownerId];
      const moving = car.state === 'driving' && owner != null && owner.status === 'active' && owner.inVehicle;
      const prof = host.vehicleProfile(car.kind);
      pushCarBox(moving ? owner.pos : car.pos, !moving, car.facing, prof.length * 0.52, prof.width * 0.52);
    }
    for (const car of Object.values(w.vehicleFleet ?? {})) {
      const drv = car.driverId == null ? undefined : w.people[car.driverId];
      const moving = drv != null && drv.status === 'active' && drv.inVehicle;
      const prof = host.vehicleProfile(car.kind);
      pushCarBox(moving ? drv.pos : car.pos, !moving, roadHeading(w, car.pos), prof.length * 0.52, prof.width * 0.52);
    }
    const flowBodyTime = campaignMinute(w, w.minute + host.subMinute);
    for (const p of people) {
      if (p.status === 'dead' && p.bodyRecovery) {
        const hearse = hearseAt(p, flowBodyTime);
        if (hearse) {
          const moving = flowBodyTime < (p.bodyRecovery.hearseArriveAt ?? 0) || flowBodyTime >= (p.bodyRecovery.collectedAt ?? Infinity);
          pushCarBox(hearse.pos, !moving, hearse.facing, 2.95, 1.02);
        }
      } else if (p.emergencyResponse?.curbSpot && p.emergencyResponse.stage === 'working') {
        const isFire = p.emergencyResponse.vehicleKind === 'fireEngine';
        pushCarBox(p.emergencyResponse.curbSpot, true, p.emergencyResponse.parkedFacing ?? roadHeading(w, p.emergencyResponse.curbSpot), isFire ? 3.25 : 2.45, isFire ? 1.08 : 0.96);
      }
    }
    flowPositions = host.pedestrianFlow.update(w, flowInputs, host.actionDelta, vehicleObstacles);
  }

  for (const p of people) {
    if (i >= MAX_AGENTS) break;
    if (!near(p)) continue;
    const fleetCar = p.inVehicle ? policeFleetOccupants.get(p.id) : undefined;
    if (fleetCar && fleetCar.driverId !== p.id && !loadingShuttle(w, p, host.simClock)) {
      continue;
    }
    const preview = previewActorMotion(p, host.subMinute, host.actorPreview, w);
    if (p.emergencyResponse && w.minute + host.subMinute < p.emergencyResponse.startMinute) {
      preview.x = p.pos.x; preview.y = p.pos.y; preview.moving = false;
    }
    const escape = burning(p), burn = escape && escapeSample(escape, w.minute + host.subMinute);
    const shock = p.shockReaction?.week === w.week ? p.shockReaction : undefined;
    const shockTime = shock ? (w.minute + host.subMinute - shock.startMinute) / MINUTES_PER_SECOND : -1;
    const shuttle = loadingShuttle(w, p, host.simClock);
    if (shuttle) host.shuttleSeen.set(p.id, { ...shuttle.pos });
    else if (p.status !== 'dead') host.shuttleSeen.delete(p.id);
    const fell = !shuttle && p.status === 'dead' ? host.shuttleSeen.get(p.id) : undefined;
    const rawPos = shuttle?.pos ? { ...shuttle.pos } : (fell ? { ...fell } : { ...previewStreetPosition(p, w, host.subMinute, host.taggedPreview) });
    let activeDriver = p;
    let activePullKey = p.vehicleKey ?? `p${p.id}`;
    if (p.inVehicle && !shuttle) {
      const fireCoRider =
        p.emergencyResponse?.vehicleKind === 'fireEngine' &&
        p.emergencyResponse.leadResponderId != null &&
        p.emergencyResponse.leadResponderId !== p.id;
      activeDriver = fireCoRider
        ? w.people[p.emergencyResponse!.leadResponderId!] ?? p
        : vehicleDriver(w, p);
      activePullKey =
        p.emergencyResponse?.vehicleKind === 'fireEngine'
          ? `fireEngine:${p.emergencyResponse.leadResponderId ?? p.id}`
          : fleetCar
            ? fleetCar.key
            : w.vipFleet?.[`vip:${p.id}`]
              ? `vip:${p.id}`
              : p.vehicleKey ?? `p${p.id}`;
      if (!w.vipFleet?.[`vip:${p.id}`] && !fleetCar) {
        host.pullIn(activePullKey, rawPos, !activeDriver.dest, activeDriver === p);
      } else {
        host.pullIn(activePullKey, rawPos, !activeDriver.dest, false);
      }
    }
    const driving = p.inVehicle && !shuttle;
    const driverPreview =
      driving && activeDriver !== p
        ? previewActorMotion(activeDriver, host.subMinute, { x: 0, y: 0, facing: 0, moving: false }, w)
        : preview;
    const baseRoadFacing = shuttle
      ? shuttle.facing
      : driving
        ? resolveDrivingFacing(w, activeDriver, rawPos, driverPreview, host.lastVehicleYaw?.get(activePullKey))
        : preview.moving || (p.status === 'arrested' && p.custody != null)
          ? preview.facing
          : r01(p.id, 3) * Math.PI * 2;
    const vRawPos = driving ? projectVehiclePose(w, rawPos.x, rawPos.y, baseRoadFacing) : projectPoint(w, rawPos);
    const inTaggedView = host.tagged.contains(vRawPos.x, vRawPos.y);
    if (!inTaggedView && (Math.abs(vRawPos.x - cx) > reach || Math.abs(vRawPos.y - cz) > reach)) continue;

    const flowed = !driving ? flowPositions?.get(p.id) : undefined;
    let pos = flowed ? { x: flowed.x, y: flowed.z } : vRawPos;
    let dampedCustodyFacing: number | undefined;
    if (
      !driving &&
      p.status === 'arrested' &&
      p.custody != null &&
      (p.custody.transport === 'escorted' || p.custody.transport === 'scene')
    ) {
      const officer = w.people[p.custody.officerId];
      if (officer && officer.status === 'active' && !officer.inVehicle) {
        const offPreview = previewActorMotion(officer, host.subMinute, { x: 0, y: 0, facing: 0, moving: false }, w);
        const offFlow = flowPositions?.get(officer.id);
        const offVis = offFlow
          ? { x: offFlow.x, y: offFlow.z }
          : projectPoint(w, previewStreetPosition(officer, w, host.subMinute, { x: 0, y: 0 }));
        const targetHeading = offPreview.moving ? offPreview.facing : preview.facing;
        const escortPose = stepDampedEscortPose(
          host.escortHeadings?.get(p.id),
          targetHeading,
          offPreview.moving,
          offVis.x,
          offVis.y,
          p.custody.transport,
          host.actionDelta,
        );
        host.escortHeadings?.set(p.id, escortPose.heading);
        pos = { x: escortPose.x, y: escortPose.z };
        dampedCustodyFacing = escortPose.facing;
      }
    } else {
      host.escortHeadings?.delete(p.id);
    }
    const vehicle = w.vipFleet?.[`vip:${p.id}`]?.kind ?? vehicleForPerson(w, p);
    const ownCorpse = p.status === 'dead' && streetCorpseStage(p, w, host.subMinute) === 'body';
    const walking = !ownCorpse && (shuttle ? shuttle.walking : burn ? burn.fleeing : shock ? false : preview.moving && !p.inVehicle);
    const running = walking && !shuttle && (!!burn?.fleeing || isRunningFootMotion(w, p));
    const cue = host.characterActions.presentation(p.id);
    const response = p.emergencyResponse;
    const incidentAction: CharacterAction | undefined = burn
      ? burn.fleeing
        ? { kind: 'fleeBurning', time: burn.time }
        : escape!.fatal
          ? { kind: 'burnDeath', time: burn.deathTime }
          : undefined
      : shock && shockTime >= 0
        ? { kind: 'shock', time: shockTime }
        : response?.stage === 'working' && response.kind === 'fire'
          ? { kind: 'firefight', time: (w.minute + host.subMinute - (response.arrivedMinute ?? w.minute)) / MINUTES_PER_SECOND }
          : response?.stage === 'working' && response.kind === 'reporter'
            ? { kind: 'photo', time: ((w.minute + host.subMinute - (response.arrivedMinute ?? w.minute)) / MINUTES_PER_SECOND) % 4 }
            : liveCharacterAction(cue, host.actionsEnabled);
    const rawAction = ownCorpse ? heldCorpseAction(p, incidentAction) : incidentAction;
    const action = rawAction && (rawAction.target || rawAction.origin)
      ? {
          ...rawAction,
          target: rawAction.target ? projectPoint(w, rawAction.target) : undefined,
          origin: rawAction.origin ? projectPoint(w, rawAction.origin) : undefined,
        }
      : rawAction;
    const carriedProp = shuttle?.carrying
      ? 'crate'
      : !burn && action?.kind !== 'throw' && carriesExplosives(w, p)
        ? 'explosives'
        : undefined;
    const heldWeapon =
      ownCorpse || burn || response || action?.kind === 'strike' || action?.kind === 'throw'
        ? undefined
        : host.characterActions.heldWeapon(p.id);
    const gaitProfile = !driving && !ownCorpse
      ? resolveGaitProfile(w, p, {
          carrying: !!carriedProp,
          weaponDrawn: !!heldWeapon,
          firefighting: action?.kind === 'firefight',
        })
      : undefined;

    let facing = dampedCustodyFacing ?? baseRoadFacing;
    const smoothTurnDt = !driving && !shuttle && !burn && !ownCorpse ? host.actionDelta : 0;
    const motion = host.actorMotion.sample(
      p.id,
      pos.x,
      pos.y,
      !ownCorpse && (shuttle ? shuttle.walking : burn ? burn.fleeing : preview.moving && !driving),
      facing,
      running,
      smoothTurnDt,
      gaitProfile?.strideScale ?? 1,
    );
    if (!driving && !shuttle) facing = motion.facing;
    if (burn) facing = burn.facing;
    else if (shock) {
      const victim = w.people[shock.victimId];
      const at = victim?.burningEscape ? escapeSample(victim.burningEscape, w.minute + host.subMinute).pos : victim?.pos;
      if (at) {
        const vAt = projectPoint(w, at);
        facing = Math.atan2(vAt.x - pos.x, vAt.y - pos.y);
      }
    } else if (response?.stage === 'working') {
      const vLook = projectPoint(w, response.lookAt);
      facing = Math.atan2(vLook.x - pos.x, vLook.y - pos.y);
    }
    if (action?.target && !driving) facing = Math.atan2(action.target.x - pos.x, action.target.y - pos.y);
    if (ownCorpse) {
      facing = host.corpseFacings.get(p.id) ?? facing;
      host.corpseFacings.set(p.id, facing);
    }
    let surface = VEHICLE_GROUND_CLEARANCE;
    if (!driving) {
      surface = visualStreetSurfaceHeight(w, pos.x, pos.y) + 0.008;
    } else {
      const pulled = host.pulledIn.get(activePullKey) ?? 0;
      if (pulled > 0.01) {
        const halfTrack = Math.min(0.88, host.vehicleProfile(vehicle).width * 0.44);
        const yaw = facing - Math.PI / 2;
        const rx = Math.sin(yaw) * halfTrack;
        const rz = Math.cos(yaw) * halfTrack;
        const hR = visualStreetSurfaceHeight(w, pos.x + rx, pos.y + rz);
        const hL = visualStreetSurfaceHeight(w, pos.x - rx, pos.y - rz);
        surface = VEHICLE_GROUND_CLEARANCE + 0.5 * (hL + hR) * Math.min(1, pulled * 1.15);
      }
    }
    host.dummy.position.set(pos.x, surface, pos.y);
    host.dummy.rotation.set(0, facing, 0);
    if (driving) {
      const profile = host.vehicleProfile(vehicle);
      host.dummy.scale.set(profile.width / 0.68, profile.height / 1.97, profile.length / 0.66);
    } else host.dummy.scale.setScalar(CHARACTER_SCALE);
    host.dummy.updateMatrix();
    host.agentMesh.setMatrixAt(i, host.dummy.matrix);
    if (p.id === host.selectedPersonId) {
      host.selectionRing.visible = false;
      (host.personHalo.material as THREE.MeshBasicMaterial).depthTest = driving;
      host.personHalo.position.set(pos.x, surface + 0.025, pos.y);
      host.personHalo.rotation.set(0, facing, 0);
      host.personHalo.scale.set(driving ? 1.7 : CHARACTER_SCALE, 1, driving ? 3.6 : CHARACTER_SCALE);
      haloShown = true;
    }

    const hex = coatHex(p);
    const own = viewer != null && p.gangId === viewer.id;

    host.colorScratch.setHex(hex);
    if (p.status === 'beaten') host.colorScratch.multiplyScalar(0.6);
    if (burn && escape!.fatal) host.colorScratch.multiplyScalar(0.15);

    if (!driving) {
      const detailed = hdIds.has(p.id) && host.sculptModels?.pushCharacter(
        p.id,
        actorStyleFor(p),
        host.dummy.matrix,
        motion.phase,
        walking,
        {
          role: p.role,
          coat: hex,
          wardrobe: host.wardrobeFor(p),
          firefighting: action?.kind === 'firefight',
          charred: burn && escape!.fatal ? Math.min(1, 0.25 + burn.time / (BURNING_TIMING.flee + 2)) : ownCorpse && p.burningEscape?.fatal ? 1 : 0,
          weapon: heldWeapon,
          carriedProp,
          throwable: action?.kind === 'throw' ? action.throwable : undefined,
        },
        {
          clock: host.simClock,
          delta: host.actionDelta,
          action,
          previewActions: host.actionsEnabled || action?.kind === 'shoot',
          posture: p.closeCombat?.posture,
          archetype: gaitProfile?.archetype,
          armCarry: gaitProfile?.armCarry,
          turnLean: motion.turnLean,
          idlePhase: gaitProfile?.idlePhase,
          firefighting: action?.kind === 'firefight',
          ...(shuttle ? (shuttle.carrying ? { gait: 'carry' as const } : {}) : dailyMotion(w, p)),
        },
      );
      if (!detailed) {
        const gaitVec = gaitProfile
          ? {
              x: gaitProfile.archetypeCode,
              y: gaitProfile.armCarryCode,
              z: gaitProfile.swaggerMod,
              w: packGaitAux(host.simClock, gaitProfile.idlePhase, motion.turnLean, gaitProfile.archetype),
            }
          : undefined;
        host.actors.push(
          p,
          host.dummy.matrix,
          host.colorScratch,
          motion.phase,
          walking ? (running ? 1.65 : 1) : 0,
          action,
          host.wardrobeFor(p),
          gaitVec,
        );
      }
      if (burn && escape!.fatal) host.burningPeople?.push(
        pos.x,
        surface,
        pos.y,
        burn.time,
        burn.deathTime,
        detailed ? host.sculptModels?.burningAnchors(p.id) : undefined,
        p.id,
        burn.fleeing ? { x: Math.sin(burn.facing), z: Math.cos(burn.facing) } : undefined,
      );
      if (action?.kind === 'firefight' && response) {
        const nozzle = host.sculptModels?.fireNozzle(p.id);
        if (nozzle) host.emergencyHoses?.push(nozzle, projectPoint(w, response.lookAt), surface, action.time);
      }
      if (visibleIds.has(p.id)) host.characterDetailStats[detailed ? 'detailed' : 'simplified']++;
    }
    host.agentIds.push(p.id);

    if (own) {
      host.dummy.position.set(pos.x, surface + 0.022, pos.y);
      host.dummy.rotation.set(0, facing, 0);
      host.dummy.scale.set(driving ? 1.9 : 1, 1, driving ? 4 : 1);
      host.dummy.updateMatrix();
      host.tintScratch.setHex(viewerHex);
      host.footRings.push(host.dummy.matrix, host.tintScratch);
    }
    const waiting = p.orderId != null && w.orders[p.orderId]?.state === 'waiting';
    if (waiting || p.status === 'arrested') {
      host.dummy.position.set(pos.x, surface + (driving ? host.vehicleProfile(vehicle).height + 0.9 : 2.75), pos.y);
      host.dummy.quaternion.copy(host.camera.quaternion);
      host.dummy.scale.setScalar(1);
      host.dummy.updateMatrix();
      (p.status === 'arrested' ? host.arrestMarks : host.waitMarks).push(host.dummy.matrix);
    }
    const carPaint = (driving || shuttle) ? vehiclePaintFor(p.vehicleKey ?? `p${p.id}`, p.vehicleKey ? undefined : p.role) : hex;
    if (p.emergencyResponse?.vehicleKind === 'fireEngine') {
      const isFireLead = p.emergencyResponse.leadResponderId == null || p.emergencyResponse.leadResponderId === p.id;
      if (isFireLead) {
        const fireKey = `fireEngine:${p.emergencyResponse.leadResponderId ?? p.id}`;
        if (driving) {
          const pulled = host.pulledIn.get(fireKey) ?? 0;
          host.drivers.push({
            x: rawPos.x,
            z: rawPos.y,
            facing,
            hex: FIRE_ENGINE_PAINT,
            kind: 'fireEngine',
            ...cockpitSeats(p, firePassengers.get(p.id)),
            role: 'firefighter',
            moving: pulled === 0 && !!p.dest,
            carKey: fireKey,
            emergency: p.emergencyResponse.stage === 'approaching',
            pullingIn: pulled > 0.05 && pulled < 0.95,
          });
        } else if (p.emergencyResponse.stage === 'working' && p.emergencyResponse.curbSpot) {
          const parkedPos = { x: p.emergencyResponse.curbSpot.x, y: p.emergencyResponse.curbSpot.y };
          host.pullIn(fireKey, parkedPos, true);
          const parkedPull = host.pulledIn.get(fireKey) ?? 1;
          host.drivers.push({
            x: parkedPos.x,
            z: parkedPos.y,
            facing: p.emergencyResponse.parkedFacing ?? roadHeading(w, p.emergencyResponse.curbSpot),
            hex: FIRE_ENGINE_PAINT,
            kind: 'fireEngine',
            occupants: 0,
            role: 'firefighter',
            moving: false,
            carKey: fireKey,
            emergency: true,
            pullingIn: parkedPull > 0.05 && parkedPull < 0.95,
          });
        }
      }
    } else if (driving && !fleetCar && !p.emergencyResponse?.squadCarKey && !p.policeTask?.squadCarKey &&
      !w.vipFleet?.[`vip:${p.id}`] &&
      (!p.vehicleKey || w.vehicleFleet?.[p.vehicleKey]?.driverId === p.id)) {
      const carKey = p.vehicleKey ?? `p${p.id}`;
      const pulled = host.pulledIn.get(carKey) ?? 0;
      const passengerId = vehicle === 'speedster' ? vehicleOf(w, p)?.occupantIds.find(id => {
        const person = w.people[id];
        return id !== p.id && person?.status === 'active' && person.inVehicle && person.vehicleKey === carKey;
      }) : undefined;
      host.drivers.push({
        x: rawPos.x,
        z: rawPos.y,
        facing,
        hex: carPaint,
        kind: vehicle,
        ...(vehicle === 'speedster' ? cockpitSeats(p, passengerId == null ? undefined : w.people[passengerId]) : {}),
        role: p.role,
        moving: pulled === 0 && (driverPreview.moving || (!!activeDriver.dest && !activeDriver.halted)),
        carKey,
        emergency: !!p.emergencyResponse || !!p.streetOrder,
        pullingIn: pulled > 0.05 && pulled < 0.95,
      });
    } else if (
      !driving &&
      !p.vehicleKey &&
      !p.emergencyResponse?.squadCarKey &&
      !p.policeTask?.squadCarKey &&
      ((p.emergencyResponse?.vehicle && p.emergencyResponse.stage === 'working' && p.emergencyResponse.curbSpot) ||
        p.policeTask?.parkedCarPos)
    ) {
      const parkedSpot =
        p.emergencyResponse?.vehicle && p.emergencyResponse.stage === 'working' && p.emergencyResponse.curbSpot
          ? p.emergencyResponse.curbSpot
          : p.policeTask!.parkedCarPos!;
      const savedFacing =
        p.emergencyResponse?.vehicle && p.emergencyResponse.stage === 'working' && p.emergencyResponse.curbSpot
          ? p.emergencyResponse.parkedFacing
          : p.policeTask?.parkedCarFacing;
      const carKey = `p${p.id}`;
      const parkedPos = { x: parkedSpot.x, y: parkedSpot.y };
      host.pullIn(carKey, parkedPos, true);
      const parkedPull = host.pulledIn.get(carKey) ?? 1;
      const lastYaw = host.lastVehicleYaw?.get(carKey);
      host.drivers.push({
        x: parkedPos.x,
        z: parkedPos.y,
        facing:
          savedFacing ??
          (lastYaw != null ? snapCardinalFacing(lastYaw + Math.PI / 2) : roadHeading(w, parkedPos)),
        hex: vehiclePaintFor(carKey, p.role),
        kind: vehicle,
        ...(vehicle === 'speedster' ? { occupants: 0 } : {}),
        role: p.role,
        moving: false,
        carKey,
        emergency: !!p.emergencyResponse,
        pullingIn: parkedPull > 0.05 && parkedPull < 0.95,
      });
    } else if (shuttle && p.vehicleKey && w.vehicleFleet?.[p.vehicleKey]?.driverId === p.id) {
      const car = w.vehicleFleet[p.vehicleKey];
      const at = previewVehicle(car, car.pos, host.subMinute, { x: 0, y: 0 });
      host.pullIn(p.vehicleKey, at, true);
      const parkedKey = p.vehicleKey ?? `p${p.id}`;
      const parkedPull = host.pulledIn.get(parkedKey) ?? 0;
      const lastParkedYaw = host.lastVehicleYaw?.get(parkedKey);
      host.drivers.push({
        x: at.x,
        z: at.y,
        facing: lastParkedYaw != null ? snapCardinalFacing(lastParkedYaw + Math.PI / 2) : roadHeading(w, car.pos),
        hex: carPaint,
        kind: car.kind,
        ...(car.kind === 'speedster' ? { occupants: 0 } : {}),
        role: p.role,
        carKey: parkedKey,
        pullingIn: parkedPull > 0.05 && parkedPull < 0.95,
      });
    }
    i++;
  }
  for (const car of Object.values(w.policeFleet ?? {})) {
    const pKind = policeSquadVehicleKind(w, car);
    const driver = car.driverId == null ? undefined : w.people[car.driverId];
    const moving = driver != null && driver.status === 'active' && driver.inVehicle;
    if (moving) {
      const preview = previewActorMotion(driver, host.subMinute, host.actorPreview, w);
      const rawPos = { ...previewStreetPosition(driver, w, host.subMinute, host.taggedPreview) };
      const standing = (car.state !== 'patrolling' || !car.destination) && !driver.dest;
      host.pullIn(car.key, rawPos, standing, true);
      const pulled = host.pulledIn.get(car.key) ?? 0;
      const facing = resolveDrivingFacing(w, driver, rawPos, preview, host.lastVehicleYaw?.get(car.key));
      host.drivers.push({
        x: rawPos.x,
        z: rawPos.y,
        facing,
        hex: vehiclePaintFor(car.key, 'police'),
        kind: pKind,
        role: 'police',
        moving: pulled === 0 && (preview.moving || (!!driver.dest && !driver.halted)),
        carKey: car.key,
        emergency: car.state === 'responding' || car.state === 'parkedScene' || car.state === 'boardingScene',
        pullingIn: pulled > 0.05 && pulled < 0.95,
      });
    } else {
      const at = previewVehicle(car, car.pos, host.subMinute, { x: 0, y: 0 });
      host.pullIn(car.key, at, true);
      const parkedPull = host.pulledIn.get(car.key) ?? 0;
      const lastYaw = host.lastVehicleYaw?.get(car.key);
      const facing =
        car.state === 'parkedStation'
          ? car.stationSlotFacing
          : lastYaw != null
            ? snapCardinalFacing(lastYaw + Math.PI / 2)
            : roadHeading(w, car.pos);
      host.drivers.push({
        x: at.x,
        z: at.y,
        facing,
        hex: vehiclePaintFor(car.key, 'police'),
        kind: pKind,
        role: 'police',
        moving: false,
        carKey: car.key,
        emergency: car.state === 'responding' || car.state === 'parkedScene' || car.state === 'boardingScene',
        pullingIn: parkedPull > 0.05 && parkedPull < 0.95,
      });
    }
  }
  for (const car of Object.values(w.vipFleet ?? {})) {
    const owner = w.people[car.ownerId];
    const moving = car.state === 'driving' && owner != null && owner.status === 'active' && owner.inVehicle;
    if (moving) {
      const preview = previewActorMotion(owner, host.subMinute, host.actorPreview, w);
      const rawPos = { ...previewStreetPosition(owner, w, host.subMinute, host.taggedPreview) };
      host.pullIn(car.key, rawPos, !owner.dest, true);
      const pulled = host.pulledIn.get(car.key) ?? 0;
      const facing = resolveDrivingFacing(w, owner, rawPos, preview, host.lastVehicleYaw?.get(car.key));
      host.drivers.push({
        x: rawPos.x,
        z: rawPos.y,
        facing,
        hex: car.paintHex,
        kind: car.kind,
        ...(car.kind === 'speedster' ? cockpitSeats(owner) : {}),
        role: owner.role,
        moving: pulled === 0 && (preview.moving || (!!owner.dest && !owner.halted)),
        carKey: car.key,
        pullingIn: pulled > 0.05 && pulled < 0.95,
      });
    } else {
      const at = previewVehicle(car, car.pos, host.subMinute, { x: 0, y: 0 });
      host.pullIn(car.key, at, true);
      const parkedPull = host.pulledIn.get(car.key) ?? 0;
      const lastYaw = host.lastVehicleYaw?.get(car.key);
      const facing =
        car.state === 'parkedWork'
          ? car.workSlotFacing
          : car.state === 'parkedHome'
            ? car.homeSlotFacing
            : lastYaw != null
              ? snapCardinalFacing(lastYaw + Math.PI / 2)
              : car.facing;
      host.drivers.push({
        x: at.x,
        z: at.y,
        facing,
        hex: car.paintHex,
        kind: car.kind,
        ...(car.kind === 'speedster' ? { occupants: 0 } : {}),
        role: owner?.role,
        moving: false,
        carKey: car.key,
        pullingIn: parkedPull > 0.05 && parkedPull < 0.95,
      });
    }
  }
  for (const [key, car] of Object.entries(w.vehicleFleet ?? {})) if (!car.occupantIds.length || car.boarding) {
    const at = previewVehicle(car, car.pos, host.subMinute, { x: 0, y: 0 });
    host.pullIn(key, at, true);
    const fleetPull = host.pulledIn.get(key) ?? 0;
    const lastFleetYaw = host.lastVehicleYaw?.get(key);
    host.drivers.push({
      x: at.x,
      z: at.y,
      facing: lastFleetYaw != null ? snapCardinalFacing(lastFleetYaw + Math.PI / 2) : roadHeading(w, car.pos),
      hex: vehiclePaintFor(key),
      kind: car.kind,
      ...(car.kind === 'speedster' ? { occupants: 0 } : {}),
      carKey: key,
      pullingIn: fleetPull > 0.05 && fleetPull < 0.95,
    });
  }
  for (const driver of deliveryDrivers) {
    const vDriver = projectPoint(w, driver.pos);
    const motion = host.actorMotion.sample(driver.id, vDriver.x, vDriver.y, driver.walking, driver.facing);
    host.dummy.position.set(vDriver.x, streetSurfaceHeight(w, driver.pos.x, driver.pos.y) + 0.008, vDriver.y);
    host.dummy.rotation.set(0, driver.facing, 0);
    host.dummy.scale.setScalar(CHARACTER_SCALE);
    host.dummy.updateMatrix();
    host.sculptModels?.pushCharacter(
      driver.id,
      'worker',
      host.dummy.matrix,
      motion.phase,
      driver.walking,
      { role: 'citizen', coat: 0x4e5647, carriedProp: driver.carrying ? 'crate' : undefined },
      { clock: host.simClock, delta: host.actionDelta, gait: driver.carrying ? 'carry' : undefined },
    );
  }
  for (const delivery of Object.values(w.goodsDeliveries ?? {})) {
    const pos = previewGoodsDelivery(delivery, host.subMinute);
    const ahead = previewGoodsDelivery(delivery, host.subMinute + 0.0001), dx = ahead.x - pos.x, dy = ahead.y - pos.y;
    const deliveryKey = `delivery:${delivery.sourceId}`;
    host.pullIn(deliveryKey, pos, !delivery.path.length);
    const deliveryPull = host.pulledIn.get(deliveryKey) ?? 0;
    host.drivers.push({
      x: pos.x,
      z: pos.y,
      facing: dx * dx + dy * dy > 1e-10 ? Math.atan2(dx, dy) : delivery.heading,
      hex: vehiclePaintFor(deliveryKey),
      kind: 'truck',
      delivery: true,
      moving: delivery.path.length > 0 && deliveryPull === 0,
      carKey: deliveryKey,
      pullingIn: deliveryPull > 0.05 && deliveryPull < 0.95,
    });
  }
  const bodyTime = campaignMinute(w, w.minute + host.subMinute);
  for (const p of activeBodyRecoveryPeople(w)) {
    const hearse = hearseAt(p, bodyTime);
    if (!hearse) continue;
    const vh = projectVehiclePose(w, hearse.pos.x, hearse.pos.y, hearse.facing);
    if (Math.abs(vh.x - cx) > reach || Math.abs(vh.y - cz) > reach) continue;
    const hearseMoving =
      bodyTime < (p.bodyRecovery.hearseArriveAt ?? 0) ||
      bodyTime >= (p.bodyRecovery.collectedAt ?? Infinity);
    const hearseKey = `hearse:${p.id}`;
    host.pullIn(hearseKey, hearse.pos, !hearseMoving);
    const hearsePull = host.pulledIn.get(hearseKey) ?? 0;
    host.drivers.push({
      x: hearse.pos.x,
      z: hearse.pos.y,
      facing: hearse.facing,
      hex: CORONER_VEHICLE_PAINT,
      kind: 'truck',
      moving: hearseMoving,
      coroner: true,
      carKey: hearseKey,
      pullingIn: !hearseMoving && hearsePull > 0.05 && hearsePull < 0.95,
    });
    const pickup = coronerPickupAt(p, bodyTime);
    if (pickup) {
      for (const att of pickup.attendants) {
        const vAtt = projectPoint(w, att.pos);
        const motion = host.actorMotion.sample(
          att.id,
          vAtt.x,
          vAtt.y,
          att.walking,
          att.facing,
          false,
          host.actionDelta,
        );
        const attSurface = visualStreetSurfaceHeight(w, vAtt.x, vAtt.y) + 0.008;
        host.dummy.position.set(vAtt.x, attSurface, vAtt.y);
        host.dummy.rotation.set(0, motion.facing, 0);
        host.dummy.scale.setScalar(CHARACTER_SCALE);
        host.dummy.updateMatrix();
        const detailed = host.sculptModels?.pushCharacter(
          att.id,
          'fedora',
          host.dummy.matrix,
          motion.phase,
          att.walking,
          { role: 'citizen', coat: 0x1c1f26 },
          {
            clock: host.simClock,
            delta: host.actionDelta,
            gait: att.carrying ? 'carry' : undefined,
          },
        );
        if (!detailed) {
          host.colorScratch.setHex(0x1c1f26);
          host.actors.push(
            { id: att.id, female: false, role: 'citizen', gangId: null } as Person,
            host.dummy.matrix,
            host.colorScratch,
            motion.phase,
            att.walking ? 1 : 0,
          );
        }
        host.agentIds.push(att.id);
      }
    }
  }
  host.burningPeople?.commit();
  host.emergencyHoses?.commit();
  host.agentMesh.count = i;
  host.actors.commit();
  host.sculptModels?.commitCharacters();
  const retainedAgents = new Set(host.agentIds);
  host.actorMotion.retain(retainedAgents);
  host.pedestrianFlow?.retain(retainedAgents);
  host.personHalo.visible = haloShown;
  host.footRings.commit(true);
  host.waitMarks.commit(true);
  host.arrestMarks.commit(true);
  if (i > 0) {
    host.agentMesh.instanceMatrix.clearUpdateRanges?.();
    host.agentMesh.instanceMatrix.addUpdateRange?.(0, i * 16);
    host.agentMesh.instanceMatrix.needsUpdate = true;
  }
  host.agentMesh.boundingSphere = null;
}

function boardingBeside(w: WorldState, p: Person): boolean {
  const v = vehicleOf(w, p);
  return !!v && v.boarding && Math.hypot(p.pos.x - v.pos.x, p.pos.y - v.pos.y) <= 8;
}
