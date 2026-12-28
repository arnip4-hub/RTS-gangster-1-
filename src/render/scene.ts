import * as THREE from 'three';
import { streetSound } from '../audio/streetSound';
import { campaignMinute } from '../sim/calendar';
import { BLOCK_SIZE } from '../sim/constants';
import { cityStreetInset } from '../sim/cityLayout';
import type { Building, ID, Person, VehicleTypeId, WorldState } from '../sim/types';
import { roadHeading } from '../sim/vehicleNavigation';
import { yieldForInput } from '../yieldForInput';
import { yieldForPaint } from '../yieldForPaint';
import { ActorLayer, ActorMotion } from './actorLayer';
import {
  projectedCitySize,
  projectPoint,
  projectVehiclePose,
  projectX,
  projectY,
  unprojectPoint,
} from './avenueProjection';
import { BuildingOutline } from './buildingOutline';
import { BuildingPickBounds } from './buildingPickBounds';
import { BurningPeople } from './burningPeople';
import { CarGunfire } from './carGunfire';
import { CharacterActions } from './characterActions';
import { bossInsideOffice, useDetailedModels } from './characterPresentation';
import { resolveCharacterWardrobe, type CharacterWardrobe } from './characterWardrobe';
import { CityAudio, type MovingVehicleAudioSource, type ResponderAudioSource } from './cityAudio';
import { CityEffects } from './cityEffects';
import { CityLandscape } from './cityLandscape';
import type { FurnitureKind } from './cutawayRooms';
import { loadingShuttle } from './dailyMotion';
import { DeathMarks } from './deathMarks';
import { EmergencyHoses } from './emergencyHoses';
import { FireDamageDecor } from './fireDamageDecor';
import { graphicsPixelRatio, readGraphicsQuality, type GraphicsQuality } from './graphicsQuality';
import { patchInstancedUv } from './materialUv';
import { PedestrianFlow } from './pedestrianFlow';
import { InstancePool, PoolView, type PoolSnapshot } from './pool';
import { prepareScene } from './prepareScene';
import { previewStreetPosition, type PreviewActorMotion } from './previewActorMotion';
import { makeGritTile } from './roadGrit';
import { RoadSurfaceMaterial } from './roadSurface';
import { activeBodyRecoveryPeople, buildSceneAgents, refreshSceneAgents, type SceneActorsHost } from './scene/sceneActors';
import {
  buildSceneBuildings,
  buildSceneStreet,
  computeBuildingSignature,
  cullSceneStreetFurniture,
  furnishSceneNear,
  refreshSceneBuildings,
  refreshSceneStreet,
  type SceneBuildingsHost,
} from './scene/sceneBuildings';
import {
  clampSceneTarget,
  computeGroundReach,
  panSceneKeyboard,
  renderSceneTaggedView,
  updateSceneCamera,
  type KeyboardPanMode,
  type SceneCameraHost,
} from './scene/sceneCamera';
import {
  applySceneTimeOfDay,
  buildSceneLights,
  buildSceneSelection,
  computeBlockOwners,
  computeGroundSignature,
  computeOverlayColor,
  drawSceneGround,
  drawSceneGroundBase,
  laySceneTerritoryLines,
  type GroundOverlayHost,
  type TimeOfDayHost,
} from './scene/sceneOverlays';
import {
  pickGroundPoint,
  pickScene,
  projectScenePoint,
  setScenePlanningPeople,
  updateSceneForegroundCutaways,
  type ScenePickingHost,
} from './scene/scenePicking';
import {
  CAMERA_ELEVATION,
  MAX_AGENTS,
  PX_PER_METRE,
  type DriverEntry,
  type OverlayKind,
  type PickResult,
  type PlacedMass,
  type Placements,
  type QueuedRooms,
  type TerritoryOutline,
} from './scene/sceneTypes';
import {
  buildSceneTrafficBase,
  buildSceneTrafficFleetBatch,
  createExtraGlbVehiclePool,
  createFbiCarHighPool,
  createTaxiSignTexture,
  pullInVehicle,
  refreshSceneTraffic,
  replaceFireEngineHighPool,
  replacePeriodFleetHighPool,
  type PeriodFleetPools,
  type SceneVehiclesHost,
} from './scene/sceneVehicles';
import type { SeatedOccupantInstances } from './scene/sceneCockpits';
import {
  APARTMENT_GLB_URLS,
  APARTMENT_GLB_VARIANTS,
  createGlbBuildingCutawayDepthMaterial,
  loadGlbBuildingModel,
  type ApartmentGlbVariant,
  type GlbBuildingModel,
} from './sculptGlbBuilding';
import {
  EXTRA_GLB_VEHICLE_KINDS,
  EXTRA_GLB_VEHICLE_SPECS,
  FBI_CAR_MODEL_URL,
  FIRE_ENGINE_MODEL_URL,
  loadGlbVehicleModel,
  PERIOD_GLB_VEHICLE_URLS,
  type ExtraGlbVehicleKind,
  type GlbVehicleModel,
} from './sculptGlbVehicle';
import { ALL_PERIOD_ROAD_VEHICLES, PERIOD_FLEET_PROFILES, type PeriodSculptVehicleKind } from './sculptPeriodFleet';
import { FIRE_ENGINE_PROFILE } from './sculptVehicles';
import { SculptReviewLayer } from './sculptReviewLayer';
import { SculptRubble } from './sculptRubble';
import { SculptTrees } from './sculptTrees';
import { releaseAttachedShaders, ShadowMaterialOwner } from './shadowMaterialOwnership';
import { streetSurfaceHeight, visualStreetSurfaceHeight } from './streetSurface';
import { TaggedView, TaggedViews, type TaggedViewRect } from './taggedView';
import { TextureOwner } from './textureOwnership';
import { cityTextures, loadIllustratedCityArt, type CityArt, type CityTextures } from './textures';
import { KERB_H, paveWidth } from './util';
import { VEHICLE_PROFILE_BY_TYPE, vehicleForPerson } from './vehicles';
import { VIEW_ZOOM } from './viewModes';
import { waitForGpu } from './waitForGpu';

export type { OverlayKind, PickResult };

/** Canvases whose city released its WebGL context, and the means to restore it. */
const releasedContexts = new WeakMap<HTMLCanvasElement, WEBGL_lose_context>();
async function restoreReleasedContext(canvas: HTMLCanvasElement): Promise<void> {
  const lose = releasedContexts.get(canvas);
  if (!lose) return;
  releasedContexts.delete(canvas);
  await new Promise<void>(done => {
    const timer = setTimeout(done, 2000);
    canvas.addEventListener('webglcontextrestored', () => { clearTimeout(timer); done(); }, { once: true });
    lose.restoreContext();
  });
}

/** Fresh identity token whenever Vite HMR re-evaluates `src/render/*`, prompting `CityView` to rebuild its WebGL scene in place. */
export const CITY_RENDERER_HMR_TOKEN = {};

export class CityRenderer implements
  SceneBuildingsHost,
  SceneActorsHost,
  SceneVehiclesHost,
  SceneCameraHost,
  ScenePickingHost,
  GroundOverlayHost,
  TimeOfDayHost {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.OrthographicCamera;
  renderer: THREE.WebGLRenderer;
  graphicsQuality: GraphicsQuality = readGraphicsQuality();
  private wardrobes = new WeakMap<Person, { key: string; value: CharacterWardrobe }>();

  world: WorldState;
  tex: CityTextures;
  ownedTextures = new TextureOwner();
  shadowMaterials = new ShadowMaterialOwner();
  roofMat!: THREE.MeshStandardMaterial;
  plinthMat!: THREE.MeshStandardMaterial;
  signMat!: THREE.MeshStandardMaterial;
  bladeSignMat?: THREE.MeshStandardMaterial;
  skylightMat?: THREE.MeshStandardMaterial;
  awnMat!: THREE.MeshStandardMaterial;
  sawMat!: THREE.MeshStandardMaterial;
  disposed = false;
  preparationRevision = 0;
  private preparedRevision = -1;
  private preparation: Promise<boolean> | null = null;

  ground!: THREE.Mesh;
  landscape?: CityLandscape;
  private deathMarks?: DeathMarks;
  private carGunfire?: CarGunfire;
  private deathMarksChecked = -Infinity;
  corpseFacings = new Map<ID, number>();
  shuttleSeen = new Map<number, { x: number; y: number }>();
  groundCanvas!: HTMLCanvasElement;
  groundCtx!: CanvasRenderingContext2D;
  groundTexture!: THREE.CanvasTexture;
  groundBase: HTMLCanvasElement | null = null;
  private fontsLoaded = () => {
    this.groundMat?.refreshLabels();
    if (this.preparedRevision !== this.preparationRevision) this.preparationRevision++;
  };

  // --- building layers
  wallPools: InstancePool[] = [];
  cutawayWalls: InstancePool[] = [];
  glbBuildings: Partial<Record<ApartmentGlbVariant, InstancePool>> = {};
  glbBuildingAspects: Partial<Record<ApartmentGlbVariant, number>> = {};
  glbBuildingMats: THREE.MeshStandardMaterial[] = [];
  private glbBuildingModels: GlbBuildingModel[] = [];
  private glbBuildingDepthMat: THREE.MeshDepthMaterial | null = null;
  interiorRooms!: InstancePool;
  interiorWorks!: InstancePool;
  interiorMachines!: InstancePool;
  interiorStorage!: InstancePool;
  cutawayCaps!: InstancePool;
  cutawayLinings!: InstancePool;
  furniture = new Map<FurnitureKind, InstancePool>();
  roomCache: QueuedRooms[] = [];
  furnishedAt = new THREE.Vector3(Infinity, 0, Infinity);
  furnishedRadius = 0;
  streetFurniture: Placements[] = [];
  furnitureAt = new THREE.Vector3(Infinity, 0, Infinity);
  furnitureReach = 0;
  furnitureTagged = '';
  furnishMatrix = new THREE.Matrix4();
  furnishColor = new THREE.Color();
  private cityAudio = new CityAudio();
  territoryLines!: InstancePool;
  territorySegments: TerritoryOutline[] = [];
  territoryLaidPx = -1;
  sightProxies!: InstancePool;
  entryDoors!: InstancePool;
  cutawayDoors!: InstancePool;
  gableRoofs!: InstancePool;
  hipRoofs!: InstancePool;
  mansardRoofs!: InstancePool;
  cornice!: InstancePool;
  rubble!: InstancePool;
  rubbleModels?: SculptRubble;
  fireDamageDecor!: FireDamageDecor;
  rubbleLoad: Promise<void> | null = null;
  shopBase!: InstancePool;
  shopPools: Partial<Record<string, InstancePool>> = {};
  shopMats: Partial<Record<string, THREE.MeshStandardMaterial>> = {};
  closedFronts!: InstancePool;
  deliveredStorefronts = new Set<string>();
  plinthBase!: InstancePool;
  signs!: InstancePool;
  banners!: InstancePool;
  awnings!: InstancePool;
  awningStripes!: InstancePool;
  marquees!: InstancePool;
  bladeSigns!: InstancePool;
  pilasters!: InstancePool;
  stoops!: InstancePool;
  skylights!: InstancePool;
  fireEscapes!: InstancePool;
  sawteeth!: InstancePool;
  smokestacks!: InstancePool;
  industrialSilos!: InstancePool;
  loadingCanopies!: InstancePool;
  columns!: InstancePool;
  pediments!: InstancePool;
  spires!: InstancePool;
  domes!: InstancePool;
  tanks!: InstancePool;
  dockCranes!: InstancePool;
  trainSheds!: InstancePool;
  stationClocks!: InstancePool;
  chimneys!: InstancePool;
  bulkheads!: InstancePool;
  picks!: InstancePool;
  decor: InstancePool[] = [];
  buildingIds: ID[] = [];

  // --- street layers
  pavement!: InstancePool;
  riverPavement?: InstancePool;
  lamps!: InstancePool;
  lampGlow!: InstancePool;
  hydrants!: InstancePool;
  trashCans!: InstancePool;
  trees!: InstancePool;
  treeModels?: SculptTrees;
  treeLoad: Promise<void> | null = null;

  // --- movers
  drivers: DriverEntry[] = [];
  audioVehicles: MovingVehicleAudioSource[] = [];
  private indoorsAudio = false;
  actors!: ActorLayer;
  actorMotion = new ActorMotion();
  pedestrianFlow = new PedestrianFlow();
  characterActions: CharacterActions;
  cityEffects?: CityEffects;
  burningPeople?: BurningPeople;
  emergencyHoses?: EmergencyHoses;
  actionDelta = 0;
  actionsEnabled = new URLSearchParams(window.location.search).get('characterActions') === '1';
  actorPreview: PreviewActorMotion = { x: 0, y: 0, facing: 0, moving: false };
  pulledIn = new Map<string, number>();
  pullDir = new Map<string, 1 | -1>();
  escortHeadings = new Map<ID, number>();
  standingCars: { x: number; y: number }[] = [];
  kerbScratch = { x: 0, y: 0 };
  agentMesh!: THREE.InstancedMesh;
  agentIds: ID[] = [];
  footRings!: InstancePool;
  waitMarks!: InstancePool;
  arrestMarks!: InstancePool;
  fireEnginesHigh!: InstancePool;
  fireEnginesLod!: InstancePool;
  fbiCarsHigh?: InstancePool;
  extraGlbVehicles: Partial<Record<ExtraGlbVehicleKind, InstancePool>> = {};
  periodFleet!: PeriodFleetPools;
  headlamps!: InstancePool;
  taillights!: InstancePool;
  taxiSigns!: InstancePool;
  policeBeacons!: InstancePool;
  contactShadows?: InstancePool;
  headlampRoadPools?: InstancePool;
  openCarDrivers?: SeatedOccupantInstances;
  openCarPassengers?: SeatedOccupantInstances;
  fireCabCrew?: SeatedOccupantInstances;
  lastVehicleYaw = new Map<string, number>();
  lastVehiclePose = new Map<string, { x: number; z: number; yaw: number; pulling?: boolean }>();
  activeVehicleYaw = new Set<string>();
  sculptModels: SculptReviewLayer | null = null;
  private sculptLoad: Promise<void> | null = null;
  private glbVehicles: GlbVehicleModel[] = [];
  private preferSculptModels = false;
  sculptModelsActive = false;
  characterDetailStats = { bodyPixels: 0, inView: 0, eligible: 0, detailed: 0, simplified: 0 };
  lastDetailedIds: ReadonlySet<number> = new Set();

  selectionRing!: THREE.Mesh;
  buildingOutline!: BuildingOutline;
  personHalo!: THREE.Mesh;
  selectedPersonId: ID | null = null;
  selectedPersonIds: ID[] = [];
  selectedBuildingId: ID | null = null;
  footprints = new Map<ID, PlacedMass[]>();
  buildingPickBounds = new BuildingPickBounds();
  sun!: THREE.DirectionalLight;
  hemi!: THREE.HemisphereLight;
  bounce!: THREE.DirectionalLight;

  // --- materials that respond to the time of day
  facadeMats: THREE.MeshStandardMaterial[] = [];
  shopMat!: THREE.MeshStandardMaterial;
  glowMat!: THREE.MeshBasicMaterial;
  headlampMat!: THREE.MeshBasicMaterial;
  taillightMat!: THREE.MeshBasicMaterial;
  taxiSignMat!: THREE.MeshBasicMaterial;
  beaconMat!: THREE.MeshBasicMaterial;
  groundMat!: RoadSurfaceMaterial;

  target = new THREE.Vector3();
  zoom = 1.5;
  tagged = new TaggedViews();
  taggedCutPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), KERB_H + 0.8);
  taggedPreview: PreviewActorMotion = { x: 0, y: 0, facing: 0, moving: false };
  flipped = false;
  width = 1;
  height = 1;

  overlays: OverlayKind[] = ['territory'];
  planningAvailable = new Set<ID>();
  planningPeople = new Map<ID, { x: number; y: number }>();
  planningPersonMarks: InstancePool | null = null;
  planningSelected = new Set<ID>();
  planningCrimes = new Set<ID>();
  planningBlue = new THREE.Color('#22c7ba');
  planningRed = new THREE.Color('#ff3b9d');
  planningYellow = new THREE.Color('#e4b422');
  overlayGang: ID | null = null;
  overlayTeamBlocks: ID[] = [];
  recentEventsKey = '';
  recentEventsCache = new Map<ID, number>();
  private groundDirty = true;
  private groundUrgent = true;
  private groundCheckedAt = 0;
  private shadowWatchedAt = -Infinity;
  buildingsUrgent = true;
  private buildingsCheckedAt = 0;
  peopleGrid: { key: string; cells: Map<number, Person[]> } | null = null;
  buildingsDirty = true;
  hiddenRoofs = false;
  groundCutawayAll = true;
  autoFocusCutaway = true;
  buildingsRemoved = false;
  private groundSig: number | null = null;
  buildingSig = -1;
  private buildingViews = new Map<boolean, PoolSnapshot[]>();
  private buildingViewMeshes = new Map<boolean, PoolView[]>();
  makingBuildingView = false;
  foregroundCutaways = new Set<ID>();
  cutawayRay = new THREE.Raycaster();
  cutawayPoint = new THREE.Vector3(Infinity, Infinity, Infinity);
  cutawayPerson: ID | null = null;
  cutawayBuilding: ID | null = null;
  cutawayCamera = new THREE.Vector3(Infinity, Infinity, Infinity);
  cutawayFlipped = false;
  cutawayRevision = -2;
  cutawayRadius = -1;

  raycaster = new THREE.Raycaster();
  pointer = new THREE.Vector2();
  projScratch = new THREE.Vector3();
  dummy = new THREE.Object3D();
  colorScratch = new THREE.Color();
  tintScratch = new THREE.Color();
  uvScratch = new THREE.Vector4();
  mat4 = new THREE.Matrix4();
  clock = 0;
  simClock = 0;
  timeScale = 1;
  subMinute = 0;
  streetsOpen = true;
  private lastFrame = 0;

  constructor(canvas: HTMLCanvasElement, world: WorldState, deferConstruction = false) {
    this.world = world;
    this.characterActions = new CharacterActions(world);
    this.tex = { ...cityTextures() };
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(graphicsPixelRatio(window.devicePixelRatio, this.graphicsQuality));
    this.renderer.shadowMap.enabled = this.graphicsQuality === 'full';
    this.scene.matrixWorldAutoUpdate = false;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;

    this.camera = new THREE.OrthographicCamera(-100, 100, 100, -100, -2000, 4000);
    const { width: cityW, height: cityH } = projectedCitySize(world);
    this.target.set(cityW / 2, 0, cityH / 2);

    this.scene.background = new THREE.Color(0x2b3038);
    this.scene.fog = new THREE.Fog(0x2b3038, 900, 2600);

    if (!deferConstruction) {
      try {
        for (const build of this.constructionSteps()) build();
        this.finishConstruction();
      } catch (error) {
        this.dispose();
        throw error;
      }
    }
  }

  /** Open a city without combining all geometry construction in one input turn. */
  static async create(
    canvas: HTMLCanvasElement,
    world: WorldState,
    isCurrent: () => boolean = () => true,
  ): Promise<CityRenderer | null> {
    await yieldForInput();
    if (!isCurrent()) return null;
    await restoreReleasedContext(canvas);
    if (!isCurrent()) return null;
    const city = new CityRenderer(canvas, world, true);
    try {
      for (const build of city.constructionSteps()) {
        await yieldForInput();
        if (!isCurrent()) { city.dispose(); return null; }
        build();
      }
      if (!isCurrent()) { city.dispose(); return null; }
      city.finishConstruction();
      return city;
    } catch (error) {
      city.dispose();
      throw error;
    }
  }

  private constructionSteps(): (() => void)[] {
    let fleetMaterial: THREE.MeshStandardMaterial | null = null;
    const fleetChunks: (() => void)[] = [];
    for (let i = 0; i < ALL_PERIOD_ROAD_VEHICLES.length; i += 4) {
      const batch = ALL_PERIOD_ROAD_VEHICLES.slice(i, i + 4);
      fleetChunks.push(() => {
        if (fleetMaterial) buildSceneTrafficFleetBatch(this.scene, fleetMaterial, this.periodFleet, batch);
      });
    }
    return [
      () => this.buildLights(),
      () => this.buildGround(),
      () => this.buildMaterials(),
      () => this.buildBuildings(),
      () => this.buildStreet(),
      () => this.buildAgents(),
      () => { fleetMaterial = this.buildTrafficBase(); },
      ...fleetChunks,
      () => this.finishTrafficSetup(),
      () => this.buildSelection(),
      () => {
        this.cityEffects = new CityEffects(this.world, this.scene);
        this.burningPeople = new BurningPeople(this.scene);
        this.emergencyHoses = new EmergencyHoses(this.scene);
        this.carGunfire = new CarGunfire(this.scene);
      },
      () => this.refreshBuildings(),
      () => this.refreshStreet(),
      () => this.updateCamera(),
    ];
  }

  private finishConstruction(): void {
    const rubbleModels = new SculptRubble();
    this.rubbleModels = rubbleModels;
    this.scene.add(rubbleModels.group);
    this.rubbleLoad = rubbleModels.load().then(() => {
      this.rubbleLoad = null;
      if (this.disposed) return;
      this.refreshBuildings();
      this.preparationRevision++;
    });
    this.loadGlbBuildings();
    const treeModels = new SculptTrees();
    this.treeModels = treeModels;
    this.scene.add(treeModels.group);
    this.treeLoad = treeModels.load().then(() => {
      this.treeLoad = null;
      if (this.disposed) return;
      this.refreshStreet();
      this.preparationRevision++;
    });
    document.fonts?.addEventListener('loadingdone', this.fontsLoaded);
    void document.fonts?.ready.then(() => { if (!this.disposed) this.fontsLoaded(); });
    if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__city = this;

    void loadIllustratedCityArt().then((art) => {
      if (!this.disposed) this.applyArt(art);
    });
  }

  private applyArt(art: CityArt): void {
    this.preparationRevision++;
    art.facades.forEach((f, i) => {
      const m = this.facadeMats[i];
      if (!f || !m) return;
      m.map = this.ownedTextures.replace(m.map, f.map);
      m.emissiveMap = this.ownedTextures.replace(m.emissiveMap, f.lights);
      m.emissive.setRGB(1, 1, 1);
      m.needsUpdate = true;
    });
    let storefrontLoaded = false;
    const storefronts = { classicDisplay: art.storefront ?? undefined, ...art.storefronts };
    for (const [style, sf] of Object.entries(storefronts)) {
      if (!sf) continue;
      const mat = this.shopMats[style];
      if (!mat) continue;
      mat.map = this.ownedTextures.replace(mat.map, sf.map);
      mat.emissiveMap = this.ownedTextures.replace(mat.emissiveMap, sf.lights);
      mat.emissive.setRGB(1, 1, 1);
      mat.needsUpdate = true;
      this.deliveredStorefronts.add(style);
      storefrontLoaded = true;
    }
    if (art.roof) {
      this.roofMat.map = this.ownedTextures.replace(this.roofMat.map, art.roof, 1, 1);
      this.roofMat.needsUpdate = true;
    }
    if (art.plinth) {
      this.plinthMat.map = this.ownedTextures.replace(this.plinthMat.map, art.plinth, 1, 1);
      this.plinthMat.needsUpdate = true;
    }
    if (art.awning) {
      this.awnMat.map = this.ownedTextures.replace(this.awnMat.map, art.awning, 1, 1);
      this.awnMat.needsUpdate = true;
    }
    if (art.sawtooth && !this.sawMat.bumpMap && this.sawteeth?.mesh.geometry.getAttribute('uv')) {
      this.sawMat.map = this.ownedTextures.replace(this.sawMat.map, art.sawtooth, 1, 1);
      this.sawMat.needsUpdate = true;
    }
    if (art.signs) {
      this.tex.signs = art.signs;
      this.signMat.map = this.ownedTextures.replace(this.signMat.map, art.signs.map);
      this.signMat.needsUpdate = true;
    }
    if (storefrontLoaded) this.refreshBuildings();
  }

  wardrobeFor(person: Person): CharacterWardrobe | undefined {
    const key = `${person.id}:${person.portrait}:${person.female}:${person.role}:${person.gangId}`;
    let cached = this.wardrobes.get(person);
    if (!cached || cached.key !== key) {
      cached = { key, value: resolveCharacterWardrobe(person) };
      this.wardrobes.set(person, cached);
    }
    return cached.value;
  }

  private buildLights(): void {
    const lights = buildSceneLights(this.scene);
    this.hemi = lights.hemi;
    this.sun = lights.sun;
    this.bounce = lights.bounce;
  }

  private buildGround(): void {
    const w = this.world;
    const { width: cityW, height: cityH } = projectedCitySize(w);

    this.groundCanvas = document.createElement('canvas');
    this.groundCanvas.width = Math.min(4096, Math.round(cityW * PX_PER_METRE));
    this.groundCanvas.height = Math.min(4096, Math.round(cityH * PX_PER_METRE));
    const ctx = this.groundCanvas.getContext('2d');
    if (!ctx) throw new Error('2D context unavailable for the city plan');
    this.groundCtx = ctx;

    this.groundTexture = this.ownedTextures.own(new THREE.CanvasTexture(this.groundCanvas));
    this.groundTexture.colorSpace = THREE.NoColorSpace;
    this.groundTexture.anisotropy = 16;

    const geo = new THREE.PlaneGeometry(cityW, cityH);
    geo.rotateX(-Math.PI / 2);
    this.groundMat = new RoadSurfaceMaterial(this.groundTexture, this.ownedTextures, makeGritTile(), cityStreetInset(w), paveWidth(w));
    this.ground = new THREE.Mesh(geo, this.groundMat);
    this.ground.position.set(cityW / 2, 0, cityH / 2);
    this.ground.receiveShadow = true;
    this.scene.add(this.ground);
  }

  private buildMaterials(): void {
    this.facadeMats = this.tex.facades.map((f, index) => {
      const gain = index < 5 ? [1.15, 1.45, 1.05, 1, 1.05][index] : 1;
      const m = new THREE.MeshStandardMaterial({
        color: new THREE.Color(gain, gain, gain),
        map: this.ownedTextures.clone(f.map),
        emissiveMap: this.ownedTextures.clone(f.lights),
        bumpMap: this.ownedTextures.clone(f.bump),
        bumpScale: 0.045,
        roughnessMap: this.ownedTextures.clone(f.roughness),
        emissive: new THREE.Color(0xffc978),
        emissiveIntensity: 0,
        roughness: 0.92,
        metalness: 0.02,
      });
      patchInstancedUv(m, true);
      return m;
    });

    this.shopMat = new THREE.MeshStandardMaterial({
      map: this.ownedTextures.clone(this.tex.storefront.map),
      emissiveMap: this.ownedTextures.clone(this.tex.storefront.lights),
      emissive: new THREE.Color(0xffc98a),
      emissiveIntensity: 0,
      roughness: 0.72,
      metalness: 0.04,
    });
    patchInstancedUv(this.shopMat);

    this.glowMat = new THREE.MeshBasicMaterial({ color: 0xffdc9a, transparent: true, opacity: 0 });
    this.headlampMat = new THREE.MeshBasicMaterial({ color: 0xfff0c4, transparent: true, opacity: 0 });
    this.taillightMat = new THREE.MeshBasicMaterial({ color: 0xc43a2f, transparent: true, opacity: 0 });
    this.taxiSignMat = new THREE.MeshBasicMaterial({
      map: this.ownedTextures.own(createTaxiSignTexture()),
      toneMapped: false,
    });
    this.beaconMat = new THREE.MeshBasicMaterial({ color: 0xff5a3c, transparent: true, opacity: 0.9 });
  }

  private buildBuildings(): void {
    buildSceneBuildings(this);
  }

  private buildStreet(): void {
    buildSceneStreet(this);
  }

  private buildAgents(): void {
    const built = buildSceneAgents(this.scene, this.ownedTextures);
    this.actors = built.actors;
    this.agentMesh = built.agentMesh;
    this.footRings = built.footRings;
    this.waitMarks = built.waitMarks;
    this.arrestMarks = built.arrestMarks;
  }

  private buildTrafficBase(): THREE.MeshStandardMaterial {
    const built = buildSceneTrafficBase(this.scene, this.headlampMat, this.taillightMat, this.taxiSignMat, this.beaconMat);
    this.fireEnginesHigh = built.fireEnginesHigh;
    this.fireEnginesLod = built.fireEnginesLod;
    this.periodFleet = built.periodFleet;
    this.headlamps = built.headlamps;
    this.taillights = built.taillights;
    this.taxiSigns = built.taxiSigns;
    this.policeBeacons = built.policeBeacons;
    this.contactShadows = built.contactShadows;
    this.headlampRoadPools = built.headlampRoadPools;
    this.openCarDrivers = built.openCarDrivers;
    this.openCarPassengers = built.openCarPassengers;
    this.fireCabCrew = built.fireCabCrew;
    return built.fleetMaterial;
  }

  private finishTrafficSetup(): void {
    this.preferSculptModels = useDetailedModels(window.location.search);
    if (this.preferSculptModels) this.ensureSculptModels();
    this.loadGlbVehicles();
    this.syncVehiclePresentation();
  }

  private loadGlbBuildings(): void {
    const cap = Math.max(128, Math.ceil(this.world.blocks.length * 0.5));
    const depthMat = this.glbBuildingDepthMat ?? (this.glbBuildingDepthMat = createGlbBuildingCutawayDepthMaterial());
    for (const variant of APARTMENT_GLB_VARIANTS) {
      void loadGlbBuildingModel(APARTMENT_GLB_URLS[variant]).then((model) => {
        if (!model) return;
        if (this.disposed) {
          model.release();
          return;
        }
        const pool = new InstancePool(model.geometry, model.material, cap, {
          color: true,
          uv: true,
          castShadow: true,
          receiveShadow: true,
        });
        pool.mesh.name = `building-glb-${variant}`;
        pool.mesh.customDepthMaterial = depthMat;
        this.scene.add(pool.mesh);
        this.glbBuildings[variant] = pool;
        this.glbBuildingAspects[variant] = model.aspectY;
        this.glbBuildingMats.push(model.material);
        this.glbBuildingModels.push(model);
        this.clearBuildingViews();
        this.buildingsDirty = true;
        this.refreshBuildings();
        this.applyTimeOfDay();
        this.preparationRevision++;
      });
    }
  }

  private loadGlbVehicles(): void {
    for (const [kind, url] of Object.entries(PERIOD_GLB_VEHICLE_URLS) as [PeriodSculptVehicleKind, string][]) {
      void loadGlbVehicleModel(url, PERIOD_FLEET_PROFILES[kind]).then((model) => {
        if (!model) return;
        if (this.disposed) {
          model.release();
          return;
        }
        if (!replacePeriodFleetHighPool(this.scene, this.periodFleet, kind, model.geometry, model.material)) {
          model.release();
          return;
        }
        this.glbVehicles.push(model);
        this.preparationRevision++;
        this.syncVehiclePresentation();
      });
    }
    void loadGlbVehicleModel(FIRE_ENGINE_MODEL_URL, FIRE_ENGINE_PROFILE).then((model) => {
      if (!model) return;
      if (this.disposed || !this.fireEnginesHigh) {
        model.release();
        return;
      }
      this.fireEnginesHigh = replaceFireEngineHighPool(this.scene, this.fireEnginesHigh, model.geometry, model.material);
      this.glbVehicles.push(model);
      this.preparationRevision++;
      this.syncVehiclePresentation();
    });
    void loadGlbVehicleModel(FBI_CAR_MODEL_URL, PERIOD_FLEET_PROFILES.touringSedan).then((model) => {
      if (!model) return;
      if (this.disposed) {
        model.release();
        return;
      }
      this.fbiCarsHigh = createFbiCarHighPool(this.scene, model.geometry, model.material);
      this.glbVehicles.push(model);
      this.preparationRevision++;
      this.syncVehiclePresentation();
    });
    for (const kind of EXTRA_GLB_VEHICLE_KINDS) {
      const spec = EXTRA_GLB_VEHICLE_SPECS[kind];
      void loadGlbVehicleModel(spec.url, spec).then((model) => {
        if (!model) return;
        if (this.disposed) {
          model.release();
          return;
        }
        this.extraGlbVehicles[kind] = createExtraGlbVehiclePool(this.scene, kind, model.geometry, model.material);
        this.glbVehicles.push(model);
        this.preparationRevision++;
        this.syncVehiclePresentation();
      });
    }
  }

  private ensureSculptModels(): void {
    if (this.sculptModels) return;
    const layer = new SculptReviewLayer(
      this.scene,
      0,
      () => this.syncVehiclePresentation(),
      MAX_AGENTS,
      { painted: true, vehicles: false },
    );
    this.sculptModels = layer;
    this.sculptLoad = layer.load().then(() => {
      this.sculptLoad = null;
      if (!this.disposed) this.preparationRevision++;
    });
  }

  private syncVehiclePresentation(): void {
    const previousModels = this.sculptModelsActive;
    this.sculptModelsActive = this.preferSculptModels && !!this.sculptModels?.ready && !this.disposed;
    if (previousModels !== this.sculptModelsActive) this.preparationRevision++;
    this.sculptModels?.setVisible(this.streetsOpen && this.sculptModelsActive);
    if (this.fireEnginesHigh) this.fireEnginesHigh.mesh.visible = this.streetsOpen && this.fireEnginesHigh.mesh.count > 0;
    if (this.fireEnginesLod) this.fireEnginesLod.mesh.visible = this.streetsOpen && this.fireEnginesLod.mesh.count > 0;
    if (this.fbiCarsHigh) this.fbiCarsHigh.mesh.visible = this.streetsOpen && this.fbiCarsHigh.mesh.count > 0;
    for (const pool of Object.values(this.extraGlbVehicles)) {
      if (pool) pool.mesh.visible = this.streetsOpen && pool.mesh.count > 0;
    }
    if (this.periodFleet) {
      for (const pair of Object.values(this.periodFleet)) {
        pair.high.mesh.visible = this.streetsOpen && pair.high.mesh.count > 0;
        pair.lod.mesh.visible = this.streetsOpen && pair.lod.mesh.count > 0;
      }
    }
    const fittings = this.streetsOpen;
    if (this.taxiSigns) this.taxiSigns.mesh.visible = fittings && this.taxiSigns.mesh.count > 0;
    if (this.policeBeacons) this.policeBeacons.mesh.visible = fittings;
    if (this.taillights) this.taillights.mesh.visible = fittings && this.taillightMat.opacity > 0.02;
    if (this.contactShadows) this.contactShadows.mesh.visible = fittings && this.contactShadows.mesh.count > 0;
    if (this.headlampRoadPools) this.headlampRoadPools.mesh.visible = fittings && this.headlampRoadPools.mesh.count > 0;
    if (this.openCarDrivers) this.openCarDrivers.mesh.visible = fittings && this.openCarDrivers.mesh.count > 0;
    if (this.fireCabCrew) this.fireCabCrew.mesh.visible = fittings && this.fireCabCrew.mesh.count > 0;
  }

  setSculptModelsEnabled(enabled: boolean): void {
    this.preferSculptModels = enabled;
    if (enabled) this.ensureSculptModels();
    this.syncVehiclePresentation();
  }

  getSculptModelStatus(): {
    requested: boolean;
    ready: boolean;
    active: boolean;
    error: string | null;
    characters: number;
    cachedCharacters: number;
    vehicles: number;
    presentation: { bodyPixels: number; inView: number; eligible: number; detailed: number; simplified: number };
  } {
    return {
      requested: this.preferSculptModels,
      ready: !!this.sculptModels?.ready,
      active: this.sculptModelsActive,
      error: this.sculptModels?.error ?? null,
      characters: this.sculptModels?.characterCount ?? 0,
      cachedCharacters: this.sculptModels?.cachedCharacterCount ?? 0,
      vehicles: this.sculptModels?.vehicleCount ?? 0,
      presentation: { ...this.characterDetailStats },
    };
  }

  private buildSelection(): void {
    const built = buildSceneSelection(this.scene);
    this.selectionRing = built.selectionRing;
    this.buildingOutline = built.buildingOutline;
    this.personHalo = built.personHalo;
  }

  private clearGroundBase(): void {
    if (this.groundBase) {
      this.groundBase.width = 0;
      this.groundBase.height = 0;
      this.groundBase = null;
    }
  }

  drawGroundBase(ctx: CanvasRenderingContext2D): void {
    drawSceneGroundBase(this, ctx);
  }

  drawGround(): void {
    drawSceneGround(this);
  }

  layTerritoryLines(): void {
    laySceneTerritoryLines(this);
  }

  private groundSignature(): number {
    return computeGroundSignature(this);
  }

  blockOwners(blockId: ID): ID[] {
    return computeBlockOwners(this.world, blockId, this.overlayGang);
  }

  overlayColor(blockId: ID): string | null {
    return computeOverlayColor(this, blockId);
  }

  private signature(): number {
    return computeBuildingSignature(this);
  }

  refreshBuildings(): void {
    refreshSceneBuildings(this);
  }

  refreshStreet(): void {
    refreshSceneStreet(this);
  }

  refreshAgents(): void {
    refreshSceneAgents(this);
  }

  vehicleProfile(kind: VehicleTypeId) {
    return kind === 'fireEngine' ? VEHICLE_PROFILE_BY_TYPE.fireEngine : PERIOD_FLEET_PROFILES[kind];
  }

  pullIn(key: string, pos: { x: number; y: number }, standing: boolean, advance = true): void {
    pullInVehicle(this, key, pos, standing, advance);
  }

  shownAt(id: number): { x: number; y: number } | undefined {
    const p = this.world.people[id];
    if (!p) return undefined;
    const shuttle = loadingShuttle(this.world, p, this.simClock);
    return shuttle ? shuttle.pos : p.status === 'dead' ? this.shuttleSeen.get(id) : undefined;
  }

  refreshTraffic(dusk: number, camera = this.camera): void {
    refreshSceneTraffic(this, dusk, camera);
  }

  setWorld(world: WorldState): void {
    const prevSize = projectedCitySize(this.world);
    if (world !== this.world) {
      this.actorMotion?.clear();
      this.pedestrianFlow?.clear();
      this.corpseFacings?.clear();
      this.escortHeadings?.clear();
      this.pullDir?.clear();
      this.lastVehicleYaw?.clear();
      this.lastVehiclePose?.clear();
    }
    this.world = world;
    const nextSize = projectedCitySize(world);
    if (this.ground && (Math.abs(nextSize.width - prevSize.width) > 0.01 || Math.abs(nextSize.height - prevSize.height) > 0.01)) {
      this.ground.geometry.dispose();
      const geo = new THREE.PlaneGeometry(nextSize.width, nextSize.height);
      geo.rotateX(-Math.PI / 2);
      this.ground.geometry = geo;
      this.ground.position.set(nextSize.width / 2, 0, nextSize.height / 2);
      if (this.groundCanvas) {
        this.groundCanvas.width = Math.min(4096, Math.round(nextSize.width * PX_PER_METRE));
        this.groundCanvas.height = Math.min(4096, Math.round(nextSize.height * PX_PER_METRE));
      }
    }
    this.clearGroundBase();
    this.groundDirty = true; this.groundUrgent = true;
    this.buildingsDirty = true; this.buildingsUrgent = true;
    this.peopleGrid = null;
    this.groundSig = null;
    this.buildingSig = -1;
    this.refreshStreet();
  }

  setOverlays(overlays: OverlayKind[], gangId: ID | null, teamBlocks: ID[] = []): void {
    const changed = overlays.join() !== this.overlays.join() || gangId !== this.overlayGang ||
      teamBlocks.join() !== this.overlayTeamBlocks.join();
    this.overlays = overlays;
    if (this.overlayGang !== gangId) { this.buildingsDirty = true; this.buildingsUrgent = true; }
    this.overlayGang = gangId;
    this.overlayTeamBlocks = teamBlocks;
    if (changed) { this.groundDirty = true; this.groundUrgent = true; }
  }

  setHiddenRoofs(hidden: boolean): void {
    if (this.hiddenRoofs === hidden) return;
    this.hiddenRoofs = hidden;
    this.buildingsDirty = true; this.buildingsUrgent = true;
    this.buildingSig = -1;
  }

  setGroundCutawayAll(on: boolean): void {
    if (this.groundCutawayAll === on) return;
    this.groundCutawayAll = on;
    this.buildingsDirty = true; this.buildingsUrgent = true;
    this.buildingSig = -1;
  }

  setSelectedPeople(ids: ID[]): void {
    if (ids.length === this.selectedPersonIds.length && ids.every((id, i) => id === this.selectedPersonIds[i])) return;
    this.selectedPersonIds = [...ids];
  }

  toggleBuildingsRemoved(): void {
    this.buildingsRemoved = !this.buildingsRemoved;
    this.buildingOutline.visible = false;
    this.buildingsDirty = true; this.buildingsUrgent = true;
    this.buildingSig = -1;
  }

  areBuildingsRemoved(): boolean {
    return this.buildingsRemoved;
  }

  isLowered(): boolean {
    return this.hiddenRoofs;
  }

  markDirty(urgent = true): void {
    this.groundDirty = true; if (urgent) this.groundUrgent = true;
    this.buildingsDirty = true; if (urgent) this.buildingsUrgent = true;
  }

  select(building: Building | null, person: Person | null): void {
    if (person && bossInsideOffice(person)) {
      if (!building && person.buildingId != null) {
        building = this.world.buildings[person.buildingId] ?? null;
      }
      person = null;
    }
    if (this.selectedBuildingId !== (building?.id ?? null)) {
      this.selectedBuildingId = building?.id ?? null;
      this.buildingsDirty = true; this.buildingsUrgent = true; this.buildingSig = -1;
    }
    if (building) {
      this.buildingOutline.visible = !this.buildingsRemoved;
      this.selectionRing.visible = false;
      this.personHalo.visible = false;
      this.selectedPersonId = null;
    } else if (person) {
      this.buildingOutline.visible = false;
      this.selectedPersonId = person.id;
      const drawn = this.streetsOpen && this.agentIds.includes(person.id);
      const vp = projectPoint(this.world, person.pos);
      this.selectionRing.position.set(vp.x, KERB_H + 0.35, vp.y);
      this.selectionRing.scale.setScalar(0.28);
      this.selectionRing.visible = !drawn;
      if (!drawn) this.personHalo.visible = false;
    } else {
      this.selectionRing.visible = false;
      this.buildingOutline.visible = false;
      this.personHalo.visible = false;
      this.selectedPersonId = null;
    }
  }

  setTaggedViews(rects: TaggedViewRect[]): void {
    this.tagged.set(rects, this.flipped);
  }

  cullStreetFurniture(): void {
    cullSceneStreetFurniture(this);
  }

  roomPools(): InstancePool[] {
    return [this.cutawayCaps, this.cutawayLinings, ...(this.furniture?.values() ?? [])].filter(Boolean);
  }

  furnishNear(force: boolean): void {
    furnishSceneNear(this, force);
  }

  taggedViewStatus(id: number): { flipped: boolean; obscured: boolean; cutaway: boolean } {
    const view = this.tagged.views.get(id);
    return {
      flipped: view?.side === -1,
      obscured: !!view?.visible && !this.agentIds.includes(id),
      cutaway: !!view?.obscured && view.rect?.mode === 'street',
    };
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    const ratio = graphicsPixelRatio(window.devicePixelRatio, this.graphicsQuality);
    if (ratio !== this.renderer.getPixelRatio()) this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(this.width, this.height, false);
    this.clampTarget();
    this.updateCamera();
  }

  setGraphicsQuality(quality: GraphicsQuality): void {
    if (quality === this.graphicsQuality) return;
    this.graphicsQuality = quality;
    this.renderer.shadowMap.enabled = quality === 'full';
    this.resize(this.width, this.height);
  }

  setTimeScale(rate: number): void {
    this.timeScale = Math.max(0, rate);
  }

  setSubMinute(fraction: number): void {
    this.subMinute = Math.max(0, Math.min(1, fraction));
  }

  setIndoorsAudio(indoors: boolean): void {
    this.indoorsAudio = indoors;
  }

  setStreetsOpen(open: boolean): void {
    if (open === this.streetsOpen) return;
    this.streetsOpen = open;
    this.preparationRevision++;
    this.agentMesh.visible = open;
    this.actors.setVisible(open);
    this.sculptModels?.setVisible(open && this.sculptModelsActive);
    if (!open) this.personHalo.visible = false;
    for (const p of [this.footRings, this.waitMarks, this.arrestMarks]) p.mesh.visible = open;
    this.syncVehiclePresentation();
    this.headlamps.mesh.visible = open;
    if (!open) {
      this.agentMesh.count = 0;
      this.agentIds = [];
      this.burningPeople?.reset();
      this.burningPeople?.commit();
      this.emergencyHoses?.reset();
      this.emergencyHoses?.commit();
      this.actorMotion.clear();
    } else {
      this.updateCamera();
    }
  }

  setZoom(z: number): void {
    this.zoom = Math.max(0.55, Math.min(11, z));
    this.clampTarget();
    this.updateCamera();
  }

  setRoadNames(on: boolean): void {
    if (this.groundMat) this.groundMat.labelStrength.value = on ? 0.28 : 0;
  }

  getZoom(): number {
    return this.zoom;
  }

  flipView(): void {
    this.flipped = !this.flipped;
    this.updateCamera();
  }

  isFlipped(): boolean {
    return this.flipped;
  }

  zoomBy(factor: number): void {
    this.setZoom(this.zoom * factor);
  }

  panBy(dxPixels: number, dyPixels: number): void {
    const scale = (240 / this.zoom) / this.height;
    const side = this.flipped ? -1 : 1;
    const right = new THREE.Vector3(side, 0, -side).normalize();
    const fwd = new THREE.Vector3(side, 0, side).normalize();
    this.target.addScaledVector(right, -dxPixels * scale);
    this.target.addScaledVector(fwd, -dyPixels * scale / Math.sin(CAMERA_ELEVATION));
    this.clampTarget();
    this.updateCamera();
  }

  panKeyboard(
    nx: number,
    ny: number,
    dtSeconds: number,
    mode: KeyboardPanMode = 'screen',
    fast = false,
  ): void {
    panSceneKeyboard(this, nx, ny, dtSeconds, mode, fast);
  }

  centerOn(x: number, y: number): void {
    this.target.set(projectX(this.world, x), 0, projectY(this.world, y));
    this.clampTarget();
    this.updateCamera();
  }

  getTarget(): { x: number; y: number } {
    return unprojectPoint(this.world, { x: this.target.x, y: this.target.z });
  }

  groundReach(): number {
    return computeGroundReach(this.zoom, this.width, this.height);
  }

  private clampTarget(): void {
    clampSceneTarget(this);
  }

  private updateCamera(): void {
    updateSceneCamera(this);
  }

  applyTimeOfDay(): number {
    return applySceneTimeOfDay(this);
  }

  updateForegroundCutaways(): void {
    updateSceneForegroundCutaways(this);
  }

  update(): void {
    const now = performance.now();
    const dt = this.lastFrame ? Math.min(0.1, (now - this.lastFrame) / 1000) : 0;
    this.lastFrame = now;
    this.clock += dt;
    this.landscape?.updateWater(this.clock);
    this.simClock += dt * this.timeScale;
    this.landscape?.updateTrains(this.simClock);
    const bodyNow = campaignMinute(this.world, this.world.minute + this.subMinute);
    const activeHearsePickup = activeBodyRecoveryPeople(this.world).some(
      (p) =>
        p.bodyRecovery?.hearseArriveAt != null &&
        p.bodyRecovery.collectedAt != null &&
        bodyNow >= p.bodyRecovery.hearseArriveAt &&
        bodyNow < p.bodyRecovery.collectedAt,
    );
    if (activeHearsePickup || this.clock - this.deathMarksChecked > 0.25) {
      this.deathMarksChecked = this.clock;
      if (!this.deathMarks) { this.deathMarks = new DeathMarks(256); this.scene.add(this.deathMarks.group); }
      this.deathMarks.update(
        this.world,
        (x, y) => visualStreetSurfaceHeight(this.world, x, y),
        p => projectPoint(this.world, this.shuttleSeen.get(p.id) ?? p.pos),
        this.subMinute,
        pt => projectPoint(this.world, pt),
        p => this.corpseFacings.get(p.id),
      );
    }
    this.actionDelta = dt;
    this.characterActions.update(this.world, dt * Math.min(2, this.timeScale), id => this.shownAt(id));
    this.carGunfire?.update(
      this.world,
      dt * Math.min(2, this.timeScale),
      id => {
        const p = this.world.people[id];
        if (!p) return undefined;
        const raw = previewStreetPosition(p, this.world, this.subMinute, this.taggedPreview);
        return projectVehiclePose(this.world, raw.x, raw.y, roadHeading(this.world, raw));
      },
      (x, y) => visualStreetSurfaceHeight(this.world, x, y),
    );
    const effectRevision = this.cityEffects?.revision;
    if (this.cityEffects) {
      const focusPoints: { x: number; z: number }[] = [{ x: this.target.x, z: this.target.z }];
      if (this.tagged.views.size > 0) {
        for (const t of this.tagged.views.values()) {
          if (t.visible) focusPoints.push({ x: t.target.x, z: t.target.z });
        }
      }
      this.cityEffects.setFocusPoints(focusPoints);
      this.cityEffects.update(this.world, dt * Math.min(2, this.timeScale), this.streetsOpen && !this.buildingsRemoved, this.subMinute);
    }
    if (effectRevision !== this.cityEffects?.revision) { this.buildingsDirty = true; this.buildingsUrgent = true; }

    const groundNow = performance.now();
    if (this.groundDirty && (this.groundUrgent || !(groundNow - this.groundCheckedAt < 1500))) {
      this.groundUrgent = false; this.groundCheckedAt = groundNow;
      const sig = this.groundSignature();
      if (sig !== this.groundSig) {
        this.drawGround();
        this.groundSig = sig;
      }
      this.groundDirty = false;
    }
    this.updateForegroundCutaways();
    if (this.hiddenRoofs && this.furnishedAt) this.furnishNear(false);
    if (this.territorySegments?.length) this.layTerritoryLines();
    if (this.streetFurniture?.length) this.cullStreetFurniture();
    if (this.buildingsDirty && (this.buildingsUrgent || !(groundNow - this.buildingsCheckedAt < 1500))) {
      this.buildingsUrgent = false; this.buildingsCheckedAt = groundNow;
      const sig = this.signature();
      if (sig !== this.buildingSig) {
        this.refreshBuildings();
        this.buildingSig = sig;
      }
      this.buildingsDirty = false;
    }
    const dusk = this.applyTimeOfDay();
    for (const [id, view] of this.tagged.views) {
      const watched = this.world.people[id];
      if (!watched) { this.tagged.views.delete(id); continue; }
      if (!view.visible) continue;
      const pos = previewStreetPosition(watched, this.world, this.subMinute, this.taggedPreview);
      const vPos = watched.inVehicle
        ? projectVehiclePose(this.world, pos.x, pos.y, roadHeading(this.world, pos))
        : projectPoint(this.world, pos);
      const h = watched.inVehicle ? this.vehicleProfile(vehicleForPerson(this.world, watched)).height * 0.5 : 1;
      view.target.set(vPos.x, streetSurfaceHeight(this.world, pos.x, pos.y) + h, vPos.y);
    }
    this.landscape?.updateTrams(this.world.minute + this.subMinute, this.target, this.groundReach() + BLOCK_SIZE, this.tagged);
    if (this.streetsOpen) {
      this.refreshAgents();
      this.refreshTraffic(dusk);
      const zoom01 = THREE.MathUtils.clamp((this.zoom - 0.8) / (VIEW_ZOOM.street - 0.8), 0, 1);
      const responderList: ResponderAudioSource[] = [];
      for (const id of this.agentIds) {
        const p = this.world.people[id];
        if (!p) continue;
        const r = p.emergencyResponse;
        if (r?.vehicleKind === 'fireEngine' && r.leadResponderId != null && r.leadResponderId !== p.id) {
          continue;
        }
        const emergencyApproaching = !!(r && r.week === this.world.week && r.stage === 'approaching' && r.kind !== 'reporter');
        const arrestTask = p.policeTask?.kind === 'arrest' && (p.policeTask.phase === 'travelling' || p.policeTask.phase === 'searching')
          ? p.policeTask
          : undefined;
        const isResponderRole = p.role === 'police' || p.role === 'policeChief' || p.role === 'fbi';
        if (!emergencyApproaching && !(arrestTask && isResponderRole)) continue;
        const pos = previewStreetPosition(p, this.world, this.subMinute, this.taggedPreview);
        const isFireEngine = emergencyApproaching && r?.vehicleKind === 'fireEngine';
        const inVeh = isFireEngine || !!p.inVehicle || !!(emergencyApproaching && r?.vehicle);
        const vResp = inVeh
          ? projectVehiclePose(this.world, pos.x, pos.y, roadHeading(this.world, pos))
          : projectPoint(this.world, pos);
        const goal = p.dest ?? r?.curbSpot ?? r?.target ?? arrestTask?.target;
        let vx = 0, vz = 0;
        if (goal) {
          const dx = goal.x - pos.x, dz = goal.y - pos.y, len = Math.hypot(dx, dz);
          if (len > 0.1) {
            const speed = isFireEngine ? 8.2 : inVeh ? 7.5 : 2.1;
            vx = (dx / len) * speed;
            vz = (dz / len) * speed;
          }
        }
        const kind: ResponderAudioSource['kind'] = isFireEngine
          ? 'fireEngine'
          : p.role === 'fbi'
            ? 'fbi'
            : 'police';
        const pursuingFoot = !inVeh && (p.role === 'police' || p.role === 'policeChief') && !!p.dest;
        responderList.push({ id: p.id, x: vResp.x, z: vResp.y, vx, vz, inVehicle: inVeh, kind, pursuingFoot });
      }
      this.cityAudio.update(
        this.world,
        this.camera,
        this.target,
        this.groundReach(),
        zoom01,
        dt,
        this.timeScale > 0,
        this.timeScale >= 8,
        this.cityEffects?.activeFires() ?? [],
        responderList.filter(r => r.inVehicle).length,
        {
          responderList,
          vehicles: this.audioVehicles,
          trams: this.landscape?.audioTrams,
          subMinute: this.subMinute,
          indoors: this.indoorsAudio,
        },
      );
    } else streetSound.setBeds(0, 0);
  }

  isPrepared(): boolean {
    return !this.disposed && !this.treeLoad && !this.rubbleLoad && !(this.streetsOpen && this.preferSculptModels && this.sculptLoad) && this.preparedRevision === this.preparationRevision;
  }

  prepare(onProgress?: (message: string) => void): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    if (this.isPrepared()) return Promise.resolve(true);
    if (!this.preparation) {
      this.preparation = this.prepareCurrent(onProgress).finally(() => { this.preparation = null; });
    }
    return this.preparation;
  }

  private async prepareCurrent(onProgress?: (message: string) => void): Promise<boolean> {
    while (!this.disposed) {
      onProgress?.(this.streetsOpen && this.sculptLoad ? 'Loading people and vehicles…' : 'Preparing the city…');
      await yieldForPaint();
      if (this.disposed) return false;
      if (this.treeLoad) { onProgress?.('Loading park and street trees…'); await this.treeLoad; }
      if (this.rubbleLoad) { onProgress?.('Loading building debris…'); await this.rubbleLoad; }
      if (this.streetsOpen && this.preferSculptModels && this.sculptLoad) await this.sculptLoad;
      if (this.disposed) return false;
      const revision = this.preparationRevision;
      this.setTimeScale(0);
      onProgress?.('Placing people and vehicles…');
      await yieldForPaint();
      if (this.disposed || revision !== this.preparationRevision) continue;
      this.update();
      onProgress?.('Preparing textures and lighting…');
      await yieldForPaint();
      if (await prepareScene(this.renderer, this.scene, this.camera, () => !this.disposed && revision === this.preparationRevision)) {
        onProgress?.('Finishing the street view…');
        await yieldForPaint();
        const current = () => !this.disposed && revision === this.preparationRevision;
        if (!current()) continue;
        this.render();
        if (!await waitForGpu(this.renderer.getContext() as WebGL2RenderingContext, current)) continue;
        this.preparedRevision = revision;
        this.lastFrame = performance.now();
        return true;
      }
    }
    return false;
  }

  render(): void {
    this.scene.updateMatrixWorld();
    const now = performance.now();
    if (now - this.shadowWatchedAt >= 500) { this.shadowWatchedAt = now; this.shadowMaterials.watch(this.scene); }
    this.cityEffects?.setLowered(this.hiddenRoofs);
    this.renderer.setViewport(0, 0, this.width, this.height);
    this.renderer.setScissorTest(false);
    this.renderer.render(this.scene, this.camera);
    this.buildingOutline.render(this.renderer, this.camera);
    for (const view of this.tagged.views.values()) this.renderTaggedView(view);
  }

  clearBuildingViews(): void {
    for (const views of this.buildingViewMeshes.values()) for (const view of views) view.dispose();
    this.buildingViewMeshes.clear();
    this.buildingViews.clear();
  }

  setPlanningPeople(people: Person[], selected: ID | null): void {
    setScenePlanningPeople(this, people, selected);
  }

  setPlanningTargets(available: Set<ID>, selected: Set<ID>, crimes = new Set<ID>()): void {
    if (
      available.size === this.planningAvailable.size &&
      selected.size === this.planningSelected.size &&
      crimes.size === this.planningCrimes.size &&
      [...available].every(id => this.planningAvailable.has(id)) &&
      [...selected].every(id => this.planningSelected.has(id)) &&
      [...crimes].every(id => this.planningCrimes.has(id))
    ) return;
    this.planningAvailable = available;
    this.planningSelected = selected;
    this.planningCrimes = crimes;
    this.buildingsDirty = true;
    this.buildingSig = -1;
  }

  useTaggedBuildings(hidden: boolean): (() => void) | null {
    if (this.buildingsRemoved || hidden === this.hiddenRoofs) return null;
    const pools = [
      ...this.wallPools,
      ...this.cutawayWalls,
      ...Object.values(this.glbBuildings).filter((p): p is InstancePool => !!p),
      ...this.decor,
    ];
    let current = this.buildingViews.get(this.hiddenRoofs);
    if (!current) {
      current = pools.map(pool => pool.snapshot());
      this.buildingViews.set(this.hiddenRoofs, current);
    }
    let alternate = this.buildingViews.get(hidden);
    if (!alternate) {
      const mainHidden = this.hiddenRoofs, dirty = this.buildingsDirty;
      const ids = this.buildingIds, footprints = this.footprints;
      this.footprints = new Map();
      this.hiddenRoofs = hidden;
      this.makingBuildingView = true;
      try {
        this.refreshBuildings();
        alternate = pools.map(pool => pool.snapshot());
        this.buildingViews.set(hidden, alternate);
      } finally {
        this.hiddenRoofs = mainHidden;
        this.buildingsDirty = dirty;
        this.buildingIds = ids;
        this.footprints = footprints;
        this.makingBuildingView = false;
        pools.forEach((pool, i) => pool.restore(current![i]));
      }
    }
    let views = this.buildingViewMeshes.get(hidden);
    if (!views) {
      views = pools.map((pool, i) => new PoolView(pool.mesh, alternate![i]));
      for (const view of views) this.scene.add(view.mesh);
      this.buildingViewMeshes.set(hidden, views);
      this.shadowMaterials.watch(this.scene);
    }
    const visibility = pools.map(pool => pool.mesh.visible);
    pools.forEach((pool, i) => { views![i].mesh.visible = pool.mesh.visible; pool.mesh.visible = false; });
    return () => pools.forEach((pool, i) => { views![i].mesh.visible = false; pool.mesh.visible = visibility[i]; });
  }

  private renderTaggedView(t: TaggedView): void {
    renderSceneTaggedView(this, t);
  }

  project(x: number, y: number, rect: DOMRect): { x: number; y: number } {
    return projectScenePoint(this, x, y, rect);
  }

  groundPoint(clientX: number, clientY: number, rect: DOMRect): { x: number; y: number } | null {
    return pickGroundPoint(this, clientX, clientY, rect);
  }

  pick(clientX: number, clientY: number, rect: DOMRect): PickResult {
    return pickScene(this, clientX, clientY, rect);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    streetSound.quiet();
    releaseAttachedShaders(this.renderer.getContext(), this.renderer.info.programs ?? []);
    document.fonts?.removeEventListener('loadingdone', this.fontsLoaded);
    this.clearGroundBase();
    this.ownedTextures.dispose();
    this.sun?.shadow.dispose();
    this.sculptModels?.dispose();
    this.cityEffects?.dispose();
    this.deathMarks?.dispose();
    this.carGunfire?.dispose();
    this.burningPeople?.dispose();
    this.emergencyHoses?.dispose();
    this.landscape?.dispose();
    this.treeModels?.dispose();
    this.rubbleModels?.dispose();
    this.planningPersonMarks?.dispose();
    for (const p of [
      ...this.wallPools,
      ...this.cutawayWalls,
      ...Object.values(this.glbBuildings),
      ...this.roomPools(),
      this.territoryLines,
    ].filter((p): p is InstancePool => !!p)) p.dispose();
    for (const model of this.glbBuildingModels) model.release();
    this.glbBuildingModels.length = 0;
    this.glbBuildingMats.length = 0;
    this.glbBuildingDepthMat?.dispose();
    this.glbBuildingDepthMat = null;
    for (const p of [
      ...this.decor,
      this.pavement,
      this.riverPavement,
      this.lamps,
      this.lampGlow,
      this.hydrants,
      this.trashCans,
      this.trees,
      this.footRings,
      this.waitMarks,
      this.arrestMarks,
      this.fireEnginesHigh,
      this.fireEnginesLod,
      this.fbiCarsHigh,
      ...Object.values(this.extraGlbVehicles),
      ...Object.values(this.periodFleet ?? {}).flatMap(pair => [pair.high, pair.lod]),
      this.headlamps,
      this.taillights,
      this.taxiSigns,
      this.policeBeacons,
      this.contactShadows,
      this.headlampRoadPools,
      this.openCarDrivers,
      this.fireCabCrew,
    ]) {
      p?.dispose();
    }
    for (const model of this.glbVehicles) model.release();
    this.glbVehicles.length = 0;
    this.agentMesh?.dispose();
    this.actors?.dispose();
    this.actorMotion.clear();
    this.pedestrianFlow.clear();
    this.agentMesh?.geometry.dispose();
    (this.agentMesh?.material as THREE.Material | undefined)?.dispose();
    this.ground?.geometry.dispose();
    (this.ground?.material as THREE.Material | undefined)?.dispose();
    this.selectionRing?.geometry.dispose();
    (this.selectionRing?.material as THREE.Material | undefined)?.dispose();
    this.buildingOutline?.dispose();
    this.personHalo?.geometry.dispose();
    (this.personHalo?.material as THREE.Material | undefined)?.dispose();
    if (!this.wallPools.length) for (const material of this.facadeMats) material.dispose();
    if (!this.shopBase) this.shopMat?.dispose();
    if (!this.lampGlow) this.glowMat?.dispose();
    if (!this.headlamps) this.headlampMat?.dispose();
    this.taillightMat?.dispose();
    this.taxiSignMat?.dispose();
    this.beaconMat?.dispose();
    this.clearBuildingViews();
    this.tagged.set([], false);
    this.shadowMaterials.dispose();
    const canvas = this.renderer.domElement, lose = this.renderer.getContext().getExtension('WEBGL_lose_context');
    this.renderer.dispose();
    if (lose) {
      canvas.addEventListener('webglcontextlost', event => event.preventDefault(), { once: true });
      releasedContexts.set(canvas, lose);
      lose.loseContext();
    }
    if (import.meta.env.DEV) {
      const dev = window as unknown as Record<string, unknown>;
      if (dev.__city === this) delete dev.__city;
    }
    void this.mat4;
  }
}
