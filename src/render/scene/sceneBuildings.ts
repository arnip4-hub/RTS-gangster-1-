import * as THREE from 'three';
import { fireDamageStage } from '../../sim/buildingDamage';
import { campaignMinute } from '../../sim/calendar';
import { activeBlocks, blockRect, streetNameIndex } from '../../sim/cityLayout';
import { BLOCK_SIZE, GANG_COLORS } from '../../sim/constants';
import { BUILDING_BY_ID } from '../../sim/data/buildings';
import { buildingList } from '../../sim/entityLists';
import { buildingMapIntel } from '../../sim/mapIntel';
import { siteBuilding } from '../../sim/premises';
import type { Building, ID, WorldState } from '../../sim/types';
import { apartmentBlockFacing, CENTRE_LOT, isBackRoomBuilding, LOT_SIZE } from '../../sim/world';
import { cityZones } from '../../sim/zones';
import {
  centreSiteHalfExtent,
  dockCraneGeometry,
  entryDoorGeometry,
  frontageGeometry,
  frontOf,
  industrialSiloGeometry,
  interiorGeometry,
  loadingCanopyGeometry,
  massesForView,
  mouldingsFor,
  parapetWallsFor,
  pitchedRoofGeometry,
  rusticationCourses,
  sectionMasses,
  smokestackGeometry,
  stationClockGeometry,
  storedGoodsGeometry,
  trainShedGeometry,
  worksMachineGeometry,
} from '../architecture';
import { BuildingOutline } from '../buildingOutline';
import { createDressedStoneTextures, STOOP_TOP_Y, stoopStepsGeometry } from '../buildingDetails';
import { hasAvenueCompression, projectPoint } from '../avenueProjection';
import { BuildingPickBounds } from '../buildingPickBounds';
import { CityEffects } from '../cityEffects';
import { CityLandscape } from '../cityLandscape';
import { closedFrontMaterial } from '../closedFront';
import { cutawayRoomLayout, FURNITURE_KINDS, furnitureGeometry, kitFor, type FurnitureKind } from '../cutawayRooms';
import { FireDamageDecor } from '../fireDamageDecor';
import { fireEscapeLevels } from '../fireEscapeLayout';
import {
  awningGeometry,
  awningStripeGeometry,
  bulkheadGeometry,
  chimneyGeometry,
  columnGeometry,
  domeGeometry,
  fireEscapeGeometry,
  hydrantGeometry,
  lampGlowGeometry,
  lampPostGeometry,
  pedimentGeometry,
  sawtoothGeometry,
  skylightGeometry,
  slabGeometry,
  spireGeometry,
  steppedMarqueeGeometry,
  trashCanGeometry,
  treeGeometry,
  verticalBladeSignGeometry,
  wallShellGeometry,
  waterTankGeometry,
} from '../geometry';
import { industrialFixtureFor, industrialFixtureOffsets } from '../interiorFixtures';
import { createInteriorMaterials } from '../interiorMaterials';
import { patchInstancedUv, patchRoofUv, patchWorldPlanarUv } from '../materialUv';
import { churchBelfryLayout, civicDomeLayout, porticoColumnScale } from '../ornamentLayout';
import { InstancePool } from '../pool';
import { FACING_YAW, lotFacing, profileFor, profileForLot, storefrontStyle, type LotRenderContext } from '../profile';
import { KERB_CORNER_RADIUS, RoadSurfaceMaterial } from '../roadSurface';
import { createPitchedRoofMaterials } from '../roofMaterials';
import { rubbleGeometry, ruinRubble } from '../rubble';
import { rubblePiles, SculptRubble, type RubblePlacement } from '../sculptRubble';
import { SculptTrees, type TreePlacement } from '../sculptTrees';
import { visualBlockSidewalkBounds, visualRiverBanks } from '../streetSurface';
import { TaggedViews } from '../taggedView';
import { TextureOwner } from '../textureOwnership';
import type { CityTextures } from '../textures';
import { BAY_W, KERB_H, paveWidth, r01, rint, STOREY_H, TILE_BAYS, TILE_STOREYS } from '../util';
import { roundedPavementSlabGeometry } from './sceneOverlays';
import {
  buildArchitecturalDetailPools,
  placeBuildingDetails,
  type ArchitecturalDetailPools,
} from './sceneBuildingDetails';
import {
  avenueRoadway,
  refillNear,
  rpickColor,
  RUSTIC_STONE,
  SHOP_PAINT,
  SLAB_HALF,
  snapshotPlacements,
  STONE,
  TAGGED_FURNITURE_REACH,
  type OverlayKind,
  type PlacedMass,
  type Placements,
  type QueuedRooms,
  type RoomItem,
} from './sceneTypes';

export interface SceneBuildingsHost extends ArchitecturalDetailPools {
  world: WorldState;
  scene: THREE.Scene;
  tex: CityTextures;
  ownedTextures: TextureOwner;
  facadeMats: THREE.MeshStandardMaterial[];
  churchMats?: THREE.MeshStandardMaterial[];
  shopMat: THREE.MeshStandardMaterial;
  glowMat: THREE.MeshBasicMaterial;
  roofMat: THREE.MeshStandardMaterial;
  plinthMat: THREE.MeshStandardMaterial;
  signMat: THREE.MeshStandardMaterial;
  bladeSignMat?: THREE.MeshStandardMaterial;
  skylightMat?: THREE.MeshStandardMaterial;
  awnMat: THREE.MeshStandardMaterial;
  sawMat: THREE.MeshStandardMaterial;
  ground: THREE.Mesh;
  landscape?: CityLandscape;
  wallPools: InstancePool[];
  cutawayWalls: InstancePool[];
  churchWallPools?: InstancePool[];
  churchCutawayWalls?: InstancePool[];
  interiorRooms: InstancePool;
  interiorWorks: InstancePool;
  interiorMachines: InstancePool;
  interiorStorage: InstancePool;
  cutawayCaps: InstancePool;
  cutawayLinings: InstancePool;
  territoryLines: InstancePool;
  furniture: Map<FurnitureKind, InstancePool>;
  roomCache: QueuedRooms[];
  furnishedAt: THREE.Vector3;
  furnishedRadius: number;
  streetFurniture: Placements[];
  furnitureAt: THREE.Vector3;
  furnitureReach: number;
  furnitureTagged: string;
  furnishMatrix: THREE.Matrix4;
  furnishColor: THREE.Color;
  sightProxies: InstancePool;
  entryDoors: InstancePool;
  cutawayDoors: InstancePool;
  gableRoofs: InstancePool;
  hipRoofs: InstancePool;
  mansardRoofs: InstancePool;
  cornice: InstancePool;
  rubble: InstancePool;
  rubbleModels?: SculptRubble;
  fireDamageDecor: FireDamageDecor;
  shopBase: InstancePool;
  shopPools: Partial<Record<string, InstancePool>>;
  shopMats: Partial<Record<string, THREE.MeshStandardMaterial>>;
  closedFronts: InstancePool;
  deliveredStorefronts?: Set<string>;
  plinthBase: InstancePool;
  signs: InstancePool;
  banners: InstancePool;
  awnings: InstancePool;
  awningStripes?: InstancePool;
  marquees: InstancePool;
  bladeSigns: InstancePool;
  pilasters: InstancePool;
  stoops: InstancePool;
  skylights: InstancePool;
  fireEscapes: InstancePool;
  sawteeth: InstancePool;
  smokestacks: InstancePool;
  industrialSilos: InstancePool;
  loadingCanopies: InstancePool;
  columns: InstancePool;
  pediments: InstancePool;
  spires: InstancePool;
  domes: InstancePool;
  tanks: InstancePool;
  dockCranes: InstancePool;
  trainSheds: InstancePool;
  stationClocks: InstancePool;
  chimneys: InstancePool;
  bulkheads: InstancePool;
  picks: InstancePool;
  decor: InstancePool[];
  buildingIds: ID[];
  pavement: InstancePool;
  riverPavement?: InstancePool;
  lamps: InstancePool;
  lampGlow: InstancePool;
  hydrants: InstancePool;
  trashCans: InstancePool;
  trees: InstancePool;
  treeModels?: SculptTrees;
  cityEffects?: CityEffects;
  buildingOutline?: BuildingOutline;
  selectedBuildingId: ID | null;
  footprints: Map<ID, PlacedMass[]>;
  buildingPickBounds: BuildingPickBounds;
  overlays: OverlayKind[];
  overlayGang: ID | null;
  overlayTeamBlocks: ID[];
  planningAvailable: Set<ID>;
  planningSelected: Set<ID>;
  planningCrimes: Set<ID>;
  planningBlue: THREE.Color;
  planningRed: THREE.Color;
  planningYellow: THREE.Color;
  hiddenRoofs: boolean;
  groundCutawayAll?: boolean;
  buildingsRemoved: boolean;
  buildingsDirty: boolean;
  makingBuildingView: boolean;
  foregroundCutaways: Set<ID>;
  target: THREE.Vector3;
  zoom: number;
  width: number;
  height: number;
  tagged: TaggedViews;
  dummy: THREE.Object3D;
  colorScratch: THREE.Color;
  tintScratch: THREE.Color;
  uvScratch: THREE.Vector4;
  clearBuildingViews(): void;
  roomPools(): InstancePool[];
  groundReach(): number;
}

export function buildSceneBuildings(host: SceneBuildingsHost): void {
  const nB = Math.max(64, Object.keys(host.world.buildings).length);
  const cap = Math.max(nB + 800, nB * 4);
  const openCap = Math.max(nB, nB * 2);

  const roofMat = new THREE.MeshStandardMaterial({
    map: host.ownedTextures.clone(host.tex.roof, 1, 1),
    roughness: 0.95,
    metalness: 0,
  });
  patchRoofUv(roofMat);
  host.roofMat = roofMat;

  const shell = wallShellGeometry();
  const openShell = wallShellGeometry(true);
  for (const mat of host.facadeMats) {
    const pool = new InstancePool(shell, [mat, roofMat], cap, {
      color: true,
      uv: true,
      castShadow: true,
      receiveShadow: true,
    });
    host.wallPools.push(pool);
    host.scene.add(pool.mesh);
    const openPool = new InstancePool(openShell, mat, openCap, { color: true, uv: true, castShadow: true, receiveShadow: true });
    host.cutawayWalls.push(openPool);
    host.scene.add(openPool.mesh);
  }
  if (host.churchMats && host.churchMats.length > 0) {
    host.churchWallPools ??= [];
    host.churchCutawayWalls ??= [];
    for (const cMat of host.churchMats) {
      const cPool = new InstancePool(shell, [cMat, roofMat], 96, {
        color: true,
        uv: true,
        castShadow: true,
        receiveShadow: true,
      });
      host.churchWallPools.push(cPool);
      host.scene.add(cPool.mesh);
      const cOpen = new InstancePool(openShell, cMat, 96, { color: true, uv: true, castShadow: true, receiveShadow: true });
      host.churchCutawayWalls.push(cOpen);
      host.scene.add(cOpen.mesh);
    }
  }
  shell.dispose();
  openShell.dispose();

  const interior = createInteriorMaterials(host.ownedTextures);
  host.interiorRooms = new InstancePool(interiorGeometry(), interior.rooms, nB * 4, { color: true, receiveShadow: true });
  host.interiorWorks = new InstancePool(interiorGeometry(true), interior.works, Math.max(256, nB * 2), { color: true, receiveShadow: true });
  host.interiorMachines = new InstancePool(
    worksMachineGeometry(),
    new THREE.MeshStandardMaterial({ roughness: 0.82, metalness: 0.16, vertexColors: true }),
    nB * 3,
    { castShadow: true, receiveShadow: true },
  );
  host.interiorStorage = new InstancePool(
    storedGoodsGeometry(),
    new THREE.MeshStandardMaterial({ roughness: 0.94, vertexColors: true }),
    nB * 3,
    { castShadow: true, receiveShadow: true },
  );

  const nearRooms = Math.min(Math.max(nB * 3, 320), 960);
  const unitBox = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  host.cutawayCaps = new InstancePool(
    unitBox,
    new THREE.MeshStandardMaterial({ roughness: 0.96, metalness: 0 }),
    nearRooms * 75,
    { color: true, castShadow: true, receiveShadow: true },
  );
  host.cutawayLinings = new InstancePool(
    unitBox,
    new THREE.MeshStandardMaterial({ roughness: 0.98, metalness: 0 }),
    nearRooms * 14,
    { color: true, castShadow: true, receiveShadow: true },
  );
  const lineBox = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  host.territoryLines = new InstancePool(
    lineBox,
    new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0 }),
    Math.max(128, host.world.gridW * host.world.gridH * 128),
    { color: true, receiveShadow: true },
  );
  host.scene.add(host.territoryLines.mesh);
  lineBox.dispose();
  unitBox.dispose();

  const furnitureMat = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0.02, vertexColors: true });
  for (const kind of FURNITURE_KINDS) {
    const geometry = furnitureGeometry(kind);
    host.furniture.set(
      kind,
      new InstancePool(geometry, furnitureMat, kind === 'stairs' ? nearRooms : nearRooms * 5, {
        color: true,
        castShadow: true,
        receiveShadow: true,
      }),
    );
    geometry.dispose();
  }

  const doorMat = new THREE.MeshStandardMaterial({ roughness: 0.95, vertexColors: true });
  host.entryDoors = new InstancePool(entryDoorGeometry(), doorMat, nB * 3 + 64, { color: true, castShadow: true, receiveShadow: true });
  host.cutawayDoors = new InstancePool(entryDoorGeometry(true), doorMat, nB * 3 + 64, { color: true, castShadow: true, receiveShadow: true });
  const pitchedMat = createPitchedRoofMaterials(host.ownedTextures);
  host.gableRoofs = new InstancePool(pitchedRoofGeometry(), pitchedMat.gable, nB * 3, { color: true, castShadow: true, receiveShadow: true });
  host.hipRoofs = new InstancePool(pitchedRoofGeometry(true), pitchedMat.hip, nB * 3, { color: true, castShadow: true, receiveShadow: true });
  host.mansardRoofs = new InstancePool(pitchedRoofGeometry(true), pitchedMat.hip, nB * 3, { color: true, castShadow: true, receiveShadow: true });

  const front = frontageGeometry();
  const slab = slabGeometry();

  const corniceMat = new THREE.MeshStandardMaterial({
    color: host.tex?.plinth ? new THREE.Color(5.2, 5.2, 5.2) : new THREE.Color(1, 1, 1),
    roughness: 0.96,
    metalness: 0.0,
    ...(host.tex?.plinth ? { map: host.ownedTextures.clone(host.tex.plinth, 1, 1) } : {}),
  });
  host.cornice = new InstancePool(slab, corniceMat, nB * 26 + 4200, {
    color: true,
    castShadow: true,
    receiveShadow: true,
  });

  const rubbleMat = new THREE.MeshStandardMaterial({
    roughness: 0.96,
    color: 0xb8a898,
    ...(host.tex.rubble ? { map: host.ownedTextures.clone(host.tex.rubble, 1, 1) } : {}),
  });
  host.rubble = new InstancePool(
    rubbleGeometry(true),
    rubbleMat,
    nB * 64,
    { color: true, castShadow: true, receiveShadow: true },
  );
  host.closedFronts = new InstancePool(front, closedFrontMaterial(host.ownedTextures), nB, { receiveShadow: true });
  host.shopBase = new InstancePool(front, host.shopMat, nB, {
    color: true,
    uv: true,
    castShadow: true,
    receiveShadow: true,
  });
  host.shopPools.classicDisplay = host.shopBase;
  host.shopMats.classicDisplay = host.shopMat;
  for (const style of [
    'provisionMarket', 'artDecoGlazed', 'cafeBistro', 'nightlifeLobby', 'financialStone', 'serviceBay',
    'pawnSecured', 'apothecarySoda', 'luxuryBoutique', 'poolParlor', 'fireEngineBay', 'hotelCanopy',
  ]) {
    const mat = host.shopMat.clone();
    mat.map = host.ownedTextures.clone(host.tex.storefront.map);
    mat.emissiveMap = host.ownedTextures.clone(host.tex.storefront.lights);
    patchInstancedUv(mat);
    host.shopMats[style] = mat;
    host.shopPools[style] = new InstancePool(front, mat, nB, { color: true, uv: true, castShadow: true, receiveShadow: true });
  }

  const plinthMat = new THREE.MeshStandardMaterial({
    map: host.ownedTextures.clone(host.tex.plinth, 1, 1),
    roughness: 0.9,
    metalness: 0,
  });
  patchInstancedUv(plinthMat);
  host.plinthMat = plinthMat;
  host.plinthBase = new InstancePool(front, plinthMat, nB, {
    color: true,
    uv: true,
    castShadow: true,
    receiveShadow: true,
  });

  const signMat = new THREE.MeshStandardMaterial({
    map: host.ownedTextures.clone(host.tex.signs.map),
    roughness: 0.7,
    metalness: 0.05,
    emissive: new THREE.Color(0xffd08a),
    emissiveIntensity: 0,
  });
  patchInstancedUv(signMat);
  host.signMat = signMat;
  host.signs = new InstancePool(front, signMat, nB, { uv: true, castShadow: false, receiveShadow: true });

  const bannerMat = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.05 });
  host.banners = new InstancePool(front.clone(), bannerMat, nB, { color: true, receiveShadow: true });

  const awnMat = new THREE.MeshStandardMaterial({ roughness: 0.85, side: THREE.DoubleSide, vertexColors: true });
  host.awnMat = awnMat;
  host.awnings = new InstancePool(awningGeometry(), awnMat, nB * 2, { color: true, castShadow: true });
  const awnStripeMat = new THREE.MeshStandardMaterial({ roughness: 0.82, metalness: 0.08, side: THREE.DoubleSide, vertexColors: true });
  host.awningStripes = new InstancePool(awningStripeGeometry(), awnStripeMat, nB * 2, { castShadow: false, receiveShadow: true });
  const marqueeGeo = steppedMarqueeGeometry();
  const bladeGeo = verticalBladeSignGeometry();
  const pilasterGeo = new THREE.BoxGeometry(0.24, 1, 0.2);
  const stoopGeo = stoopStepsGeometry();
  const skylightGeo = skylightGeometry();
  host.marquees = new InstancePool(
    marqueeGeo,
    new THREE.MeshStandardMaterial({ roughness: 0.58, metalness: 0.18, vertexColors: true, emissive: 0x2c1e10 }),
    nB,
    { color: true, castShadow: true },
  );
  const bladeSignMat = new THREE.MeshStandardMaterial({
    roughness: 0.52,
    metalness: 0.14,
    vertexColors: true,
    ...(host.tex.bladeSigns
      ? {
        map: host.ownedTextures.clone(host.tex.bladeSigns.map),
        emissiveMap: host.ownedTextures.clone(host.tex.bladeSigns.lights),
        emissive: new THREE.Color(0xffd28a),
        emissiveIntensity: 0.35,
      }
      : { color: 0x2a2420, emissive: 0x181410 }),
  });
  if (host.tex.bladeSigns) patchInstancedUv(bladeSignMat);
  host.bladeSignMat = bladeSignMat;
  host.bladeSigns = new InstancePool(bladeGeo, bladeSignMat, nB, {
    color: true,
    uv: !!host.tex.bladeSigns,
    castShadow: true,
  });
  const pilasterMat = new THREE.MeshStandardMaterial({
    color: host.tex?.plinth ? new THREE.Color(5.2, 5.2, 5.2) : new THREE.Color(1, 1, 1),
    roughness: 0.96,
    metalness: 0.0,
    ...(host.tex?.plinth ? { map: host.ownedTextures.clone(host.tex.plinth, 1, 1) } : {}),
  });
  host.pilasters = new InstancePool(pilasterGeo, pilasterMat, nB * 3 + 128, { color: true, castShadow: true });
  host.stoops = new InstancePool(stoopGeo, new THREE.MeshStandardMaterial({ color: 0xafa38e, roughness: 0.9, vertexColors: true }), nB * 3 + 64, { color: true, castShadow: true, receiveShadow: true });
  stoopGeo.dispose();

  const propTex = host.tex.rooftopProps;
  const bulkheadTex = host.tex.bulkhead;
  const skylightMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.88,
    metalness: 0.16,
    vertexColors: true,
    ...(propTex
      ? {
        map: host.ownedTextures.clone(propTex.map),
        bumpMap: host.ownedTextures.clone(propTex.bump),
        bumpScale: 0.032,
        roughnessMap: host.ownedTextures.clone(propTex.roughness),
        emissiveMap: host.ownedTextures.clone(propTex.lights),
        emissive: new THREE.Color(0xffca7a),
        emissiveIntensity: 0.14,
      }
      : { color: 0x7c8e96, roughness: 0.32 }),
  });
  host.skylightMat = skylightMat;
  host.skylights = new InstancePool(skylightGeo, skylightMat, nB * 3, { color: true, castShadow: true, receiveShadow: true });

  const ironMat = new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0.35, vertexColors: true });
  host.fireEscapes = new InstancePool(fireEscapeGeometry(), ironMat, nB, { castShadow: true });

  const roofPropMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.92,
    metalness: 0.06,
    vertexColors: true,
    ...(propTex
      ? {
        map: host.ownedTextures.clone(propTex.map),
        bumpMap: host.ownedTextures.clone(propTex.bump),
        bumpScale: 0.038,
        roughnessMap: host.ownedTextures.clone(propTex.roughness),
      }
      : { color: 0xb6a994 }),
  });
  host.sawMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.92,
    metalness: 0.10,
    vertexColors: true,
    ...(propTex
      ? {
        map: host.ownedTextures.clone(propTex.map),
        bumpMap: host.ownedTextures.clone(propTex.bump),
        bumpScale: 0.036,
        roughnessMap: host.ownedTextures.clone(propTex.roughness),
        emissiveMap: host.ownedTextures.clone(propTex.lights),
        emissive: new THREE.Color(0xffca7a),
        emissiveIntensity: 0.12,
      }
      : {}),
  });
  host.sawteeth = new InstancePool(sawtoothGeometry(), host.sawMat, nB * 4, { castShadow: true, receiveShadow: true });
  const worksExteriorMat = new THREE.MeshStandardMaterial({ roughness: 0.82, metalness: 0.12, vertexColors: true });
  host.smokestacks = new InstancePool(smokestackGeometry(), worksExteriorMat, nB * 2, { castShadow: true, receiveShadow: true });
  host.industrialSilos = new InstancePool(industrialSiloGeometry(), worksExteriorMat, nB * 3, { castShadow: true, receiveShadow: true });
  host.loadingCanopies = new InstancePool(loadingCanopyGeometry(), worksExteriorMat, nB, { castShadow: true, receiveShadow: true });
  host.tanks = new InstancePool(waterTankGeometry(), roofPropMat, nB, { castShadow: true, receiveShadow: true });

  const landmarkMat = new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0.25, vertexColors: true });
  host.dockCranes = new InstancePool(dockCraneGeometry(), landmarkMat, 16, { castShadow: true, receiveShadow: true });
  host.trainSheds = new InstancePool(
    trainShedGeometry(),
    new THREE.MeshStandardMaterial({ roughness: 0.3, metalness: 0.35, vertexColors: true, side: THREE.DoubleSide }),
    16,
    { castShadow: true, receiveShadow: true },
  );
  host.stationClocks = new InstancePool(stationClockGeometry(), landmarkMat, 64, {});
  host.chimneys = new InstancePool(chimneyGeometry(), roofPropMat, nB * 3, { castShadow: true, receiveShadow: true });
  const bulkheadMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.92,
    metalness: 0.08,
    vertexColors: true,
    ...(bulkheadTex
      ? {
        map: host.ownedTextures.clone(bulkheadTex.map),
        bumpMap: host.ownedTextures.clone(bulkheadTex.bump),
        bumpScale: 0.035,
        roughnessMap: host.ownedTextures.clone(bulkheadTex.roughness),
      }
      : { color: 0xb6a994 }),
  });
  host.bulkheads = new InstancePool(bulkheadGeometry(), bulkheadMat, nB * 2, { castShadow: true, receiveShadow: true });

  const porticoStoneTex = createDressedStoneTextures();
  const stoneMat = new THREE.MeshStandardMaterial({
    map: host.ownedTextures.own(porticoStoneTex.albedo),
    bumpMap: host.ownedTextures.own(porticoStoneTex.bump),
    bumpScale: 0.024,
    roughness: 0.88,
    metalness: 0.02,
    vertexColors: true,
  });
  const ornamentCrownMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(1.26, 1.26, 1.26),
    roughness: 0.90,
    metalness: 0.12,
    vertexColors: true,
    ...(propTex
      ? {
        map: host.ownedTextures.clone(propTex.map),
        bumpMap: host.ownedTextures.clone(propTex.bump),
        bumpScale: 0.04,
        roughnessMap: host.ownedTextures.clone(propTex.roughness),
      }
      : {}),
  });
  host.columns = new InstancePool(columnGeometry(), stoneMat, 600, { color: true, castShadow: true });
  host.pediments = new InstancePool(pedimentGeometry(), stoneMat, 160, { color: true, castShadow: true });
  host.spires = new InstancePool(spireGeometry(), ornamentCrownMat, 64, { color: true, castShadow: true, receiveShadow: true });
  host.domes = new InstancePool(domeGeometry(), ornamentCrownMat, 32, { color: true, castShadow: true, receiveShadow: true });

  const pickMat = new THREE.MeshBasicMaterial();
  host.picks = new InstancePool(slab, pickMat, nB, {});
  host.picks.makePickable();
  host.picks.mesh.visible = false;
  host.sightProxies = new InstancePool(slab, new THREE.MeshBasicMaterial(), nB, {});
  host.sightProxies.makePickable();
  host.sightProxies.mesh.visible = false;

  front.dispose();
  const detailPools = buildArchitecturalDetailPools(host, nB);
  host.fireDamageDecor = new FireDamageDecor(host.ownedTextures, nB);
  host.decor = [
    host.rubble, ...host.fireDamageDecor.pools,
    host.interiorRooms, host.interiorWorks, host.interiorMachines, host.interiorStorage,
    host.entryDoors, host.cutawayDoors, host.gableRoofs, host.hipRoofs, host.mansardRoofs,
    host.cornice,
    host.shopBase, ...Object.values(host.shopPools).filter((p): p is InstancePool => !!p && p !== host.shopBase),
    host.closedFronts,
    host.plinthBase,
    host.signs,
    host.banners,
    host.awnings, host.awningStripes, host.marquees, host.bladeSigns, host.pilasters, host.stoops, host.skylights,
    host.fireEscapes,
    host.sawteeth,
    host.smokestacks,
    host.industrialSilos,
    host.loadingCanopies,
    host.tanks,
    host.dockCranes,
    host.trainSheds,
    host.stationClocks,
    host.chimneys,
    host.bulkheads,
    host.columns,
    host.pediments,
    host.spires,
    host.domes,
    ...detailPools,
    host.picks, host.sightProxies,
  ];
  for (const p of host.decor) host.scene.add(p.mesh);
  for (const p of host.roomPools()) host.scene.add(p.mesh);
}

export function buildSceneStreet(host: SceneBuildingsHost): void {
  const nBlocks = Math.max(16, host.world.blocks.length);

  const slabGeo = roundedPavementSlabGeometry(SLAB_HALF * 2, SLAB_HALF * 2, KERB_H, KERB_CORNER_RADIUS);
  const paveTop = new THREE.MeshStandardMaterial({
    map: host.ownedTextures.clone(host.tex.pavement, (SLAB_HALF * 2) / 3, (SLAB_HALF * 2) / 3),
    roughness: 0.94,
    metalness: 0.02,
  });
  const kerbSide = new THREE.MeshStandardMaterial({
    map: host.ownedTextures.clone(host.tex.kerb, (SLAB_HALF * 2) / 6, 1),
    roughness: 0.9,
  });
  host.pavement = new InstancePool(slabGeo, [paveTop, kerbSide], nBlocks * 2, { color: true, receiveShadow: true });
  host.scene.add(host.pavement.mesh);
  const riverPaveTop = new THREE.MeshStandardMaterial({
    map: host.ownedTextures.clone(host.tex.pavement, 1, 1),
    roughness: 0.94,
    metalness: 0.02,
  });
  patchWorldPlanarUv(riverPaveTop, 3);
  const riverSlabGeo = roundedPavementSlabGeometry(SLAB_HALF * 2, SLAB_HALF * 2, KERB_H, 0.02);
  host.riverPavement = new InstancePool(riverSlabGeo, [riverPaveTop, kerbSide], Math.max(64, nBlocks), { color: true, receiveShadow: true });
  host.scene.add(host.riverPavement.mesh);

  const ironMat = new THREE.MeshStandardMaterial({ roughness: 0.65, metalness: 0.3, vertexColors: true });
  host.lamps = new InstancePool(lampPostGeometry(), ironMat, nBlocks * 6, { castShadow: true });
  host.lampGlow = new InstancePool(lampGlowGeometry(), host.glowMat, nBlocks * 6, {});
  const propMat = new THREE.MeshStandardMaterial({ roughness: 0.85, vertexColors: true });
  host.hydrants = new InstancePool(hydrantGeometry(), propMat, nBlocks * 4, { castShadow: true });
  host.trashCans = new InstancePool(trashCanGeometry(), propMat, nBlocks * 10, { castShadow: true });
  host.trees = new InstancePool(treeGeometry(), propMat, nBlocks * 3, { castShadow: true });

  for (const p of [host.lamps, host.lampGlow, host.hydrants, host.trashCans, host.trees]) host.scene.add(p.mesh);
}

export function computeBuildingSignature(host: SceneBuildingsHost): number {
  const w = host.world;
  const nowMin = w.week != null && w.minute != null ? campaignMinute(w) : 0;
  let s = ((w.week ?? 0) * 131 + (host.hiddenRoofs ? 7 : 0) + (host.groundCutawayAll ? 29 : 0) + (host.buildingsRemoved ? 13 : 0)) >>> 0;
  for (const id of host.foregroundCutaways) s = (Math.imul(s, 31) + id) >>> 0;
  for (const o of host.overlays) s = (Math.imul(s, 31) + o.length * 17 + o.charCodeAt(0)) >>> 0;
  s = (Math.imul(s, 31) + (host.overlayGang ?? -1) + host.overlayTeamBlocks.length * 7) >>> 0;
  for (const id of host.overlayTeamBlocks) s = (Math.imul(s, 31) + id) >>> 0;
  for (const actual of buildingList(w)) {
    const b = host.cityEffects?.buildingBeforeImpact(actual.id) ?? actual;
    const intel = buildingMapIntel(b, host.overlayGang);
    const suppressed = b.driveBySuppressedUntil != null && nowMin < b.driveBySuppressedUntil ? 2048 : 0;
    const v =
      (intel.ownerGangId ?? 9) * 31 +
      (intel.protectionGangId ?? 9) * 7 +
      b.state.length * 3 +
      b.state.charCodeAt(0) +
      (intel.isHQ ? 1024 : 0) +
      b.typeId.length * 13 +
      (b.fireWeek ?? 0) * 29 +
      (b.repairCompleteWeek ?? 0) * 47 +
      (b.fbiClosedWeek != null ? (b.fbiClosedWeek + 1) * 53 : 0) +
      suppressed;
    s = (Math.imul(s, 33) ^ v) >>> 0;
  }
  if (host.overlays.some((o) => o === 'landValue' || o === 'crime' || o === 'security' || o === 'events')) {
    for (const blk of activeBlocks(w)) {
      s = (Math.imul(s, 33) ^ ((blk.landValue | 0) * 7 + (blk.crimeHeat | 0) * 3 + (blk.policePresence | 0))) >>> 0;
    }
  }
  return s;
}

const BRICK_TRIM_FACADES = new Set([0, 1, 2, 4, 8, 12, 13, 15, 17, 19]);
const DARK_IRON_FACADES = new Set([6, 11]);

/**
 * Period 1930s dark coal-sooted terracotta, pressed-tin, charcoal-iron & weathered limestone trim tints.
 * Never produces bright white chalk borders around brick or stone roofs.
 */
export function trimTintFor(
  facadeIdx: number,
  cls: string,
  coping: boolean,
  buildingId: number,
  wallColor: THREE.Color,
  out: THREE.Color,
): THREE.Color {
  const damageGain = Math.min(1, (wallColor.r + wallColor.g + wallColor.b) / 3);
  const vJitter = 0.92 + r01(buildingId, 135) * 0.16;
  const brickLike =
    BRICK_TRIM_FACADES.has(facadeIdx) ||
    cls === 'tenement' ||
    cls === 'industrial' ||
    cls === 'residential';
  if (brickLike) {
    if (!coping) {
      // Dark weathered brick parapet wall matching the wall masonry
      return out.setRGB(0.28 * vJitter * damageGain, 0.22 * vJitter * damageGain, 0.19 * vJitter * damageGain, THREE.SRGBColorSpace);
    }
    // Working-class sooted brick, industrial works & ~30% of tenements wear patinated charcoal pressed-tin;
    // Residential, commercial & civic brick buildings wear warm weathered buff limestone / terra-cotta coping (scaled by corniceMat 5.2x, sRGB luma < 0.36).
    const pressedTin =
      facadeIdx === 8 ||
      facadeIdx === 17 ||
      cls === 'industrial' ||
      (cls === 'tenement' && r01(buildingId, 139) < 0.32);
    if (pressedTin) {
      const tV = (0.21 + r01(buildingId, 136) * 0.04) * damageGain;
      return out.setRGB(tV, tV * 1.03, tV * 0.99, THREE.SRGBColorSpace);
    }
    const rS = (0.305 + r01(buildingId, 136) * 0.042) * damageGain;
    const gS = (0.285 + r01(buildingId, 137) * 0.038) * damageGain;
    const bS = (0.245 + r01(buildingId, 138) * 0.034) * damageGain;
    return out.setRGB(rS, gS, bS, THREE.SRGBColorSpace);
  }
  if (DARK_IRON_FACADES.has(facadeIdx)) {
    return out.setRGB(0.23 * damageGain, 0.24 * damageGain, 0.25 * damageGain, THREE.SRGBColorSpace);
  }
  // Limestone, cream terra-cotta & civic ashlar: weathered medium-dark soot-limestone (darker than wall)
  return out.setRGB(
    0.44 * vJitter * damageGain,
    0.41 * vJitter * damageGain,
    0.37 * vJitter * damageGain,
    THREE.SRGBColorSpace,
  );
}

function bladeSignColFor(typeId: string, id: number, cols: number): number {
  if (cols <= 1) return 0;
  if (typeId === 'hotelSmall' || typeId === 'hotelLarge') return 0 % cols;
  if (typeId === 'chineseRestaurant') return 1 % cols;
  if (typeId === 'pharmacist') return 2 % cols;
  if (typeId === 'poolHall' || typeId === 'gamblingDen' || typeId === 'bettingShop') return 3 % cols;
  if (typeId === 'pawnbroker' || typeId === 'loanShark') return 4 % cols;
  if (
    typeId === 'coffeeShop' ||
    typeId === 'diner' ||
    typeId === 'restaurant' ||
    typeId === 'italianRestaurant' ||
    typeId === 'frenchRestaurant' ||
    typeId === 'speakeasy' ||
    typeId === 'bar'
  ) return 5 % cols;
  if (typeId === 'newspaper' || typeId === 'radioStation' || typeId === 'bookshop') return 6 % cols;
  if (
    typeId === 'cinema' ||
    typeId === 'theatre' ||
    typeId === 'nightclub' ||
    typeId === 'cabaret' ||
    typeId === 'danceHall'
  ) return 7 % cols;
  return rint(id, 127, cols);
}

function addCutawayRooms(
  host: SceneBuildingsHost,
  b: Building,
  m: { dx: number; dz: number; y: number; w: number; d: number; h: number; floorY?: number },
  massIndex: number,
  yaw: number,
  intact: { y: number; h: number }[],
  light: number,
  px: number,
  pz: number,
): void {
  host.roomCache.push({
    x: px,
    z: pz,
    px,
    pz,
    yaw,
    light,
    massIndex,
    id: b.id,
    cls: b.cls,
    typeId: b.typeId,
    dx: m.dx,
    dz: m.dz,
    w: m.w,
    d: m.d,
    floor: KERB_H + (m.floorY ?? 0) + 0.071,
    top: KERB_H + m.y + m.h,
    multiStorey: intact.some(x => x.y + x.h > 5),
  });
}

export function laySceneCutawayRooms(host: SceneBuildingsHost, room: QueuedRooms): RoomItem[] {
  const items: RoomItem[] = [], { floor, top, yaw, light } = room;
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  const layout = cutawayRoomLayout(
    room.id * 4 + room.massIndex,
    room.w,
    room.d,
    top - floor,
    kitFor(room.cls, room.typeId),
    { stairs: room.massIndex === 0 && room.multiStorey, partitions: room.cls !== 'industrial', frontDoor: room.massIndex === 0 },
  );
  const put = (pool: InstancePool, x: number, y: number, z: number, w: number, h: number, d: number, extraYaw = 0) => {
    const lx = room.dx + x, lz = room.dz + z;
    host.dummy.position.set(room.px + lx * cos + lz * sin, y, room.pz - lx * sin + lz * cos);
    host.dummy.rotation.set(0, yaw + extraYaw, 0);
    host.dummy.scale.set(w, h, d);
    host.dummy.updateMatrix();
    items.push({ pool, m: host.dummy.matrix.toArray(), r: host.tintScratch.r, g: host.tintScratch.g, b: host.tintScratch.b });
  };
  for (const c of layout.caps) {
    const v = c.tint * light;
    host.tintScratch.setRGB(0.37 * v, 0.355 * v, 0.34 * v, THREE.SRGBColorSpace);
    put(host.cutawayCaps, c.x, top - 0.03, c.z, c.w, c.h, c.d);
  }
  for (const l of layout.linings) {
    const v = l.tint * light;
    host.tintScratch.setRGB(0.62 * v, 0.55 * v, 0.45 * v, THREE.SRGBColorSpace);
    put(host.cutawayLinings, l.x, floor, l.z, l.w, l.h, l.d);
  }
  host.tintScratch.setRGB(light, light, light);
  for (const f of layout.furniture) {
    const pool = host.furniture.get(f.kind);
    if (pool) put(pool, f.x, floor, f.z, 1, 1, 1, f.yaw);
  }
  return items;
}

export function furnishSceneNear(host: SceneBuildingsHost, force: boolean): void {
  if (!host.cutawayCaps || !host.furniture) return;
  const viewH = 240 / host.zoom, viewW = viewH * host.width / Math.max(1, host.height);
  const t = host.target, radius = THREE.MathUtils.clamp(0.5 * Math.hypot(viewW, viewH * 1.8) + 15, 60, 230);
  if (
    !force &&
    radius <= host.furnishedRadius * 1.1 &&
    Math.hypot(t.x - host.furnishedAt.x, t.z - host.furnishedAt.z) < host.furnishedRadius * 0.3
  ) return;
  host.furnishedAt.set(t.x, 0, t.z);
  host.furnishedRadius = radius;
  const pools = host.roomPools();
  for (const p of pools) p.reset();
  if (host.hiddenRoofs && !host.buildingsRemoved) for (const room of host.roomCache) {
    if ((room.x - t.x) ** 2 + (room.z - t.z) ** 2 > radius * radius) continue;
    room.items ??= laySceneCutawayRooms(host, room);
    for (const item of room.items) {
      host.furnishMatrix.fromArray(item.m);
      host.furnishColor.setRGB(item.r, item.g, item.b);
      item.pool.push(host.furnishMatrix, host.furnishColor);
    }
  }
  for (const p of pools) p.commit();
}

export function cullSceneStreetFurniture(host: SceneBuildingsHost): void {
  const reach = host.groundReach() + BLOCK_SIZE, t = host.target;
  const tagged = [...host.tagged.views.values()]
    .filter(v => v.visible)
    .map(v => [Math.round(v.target.x / 10), Math.round(v.target.z / 10)].join(','))
    .join(';');
  if (
    tagged === host.furnitureTagged &&
    Math.abs(reach - host.furnitureReach) < reach * 0.1 &&
    Math.hypot(t.x - host.furnitureAt.x, t.z - host.furnitureAt.z) < BLOCK_SIZE * 0.5
  ) return;
  const fill = reach + BLOCK_SIZE;
  host.furnitureAt.set(t.x, 0, t.z);
  host.furnitureReach = reach;
  host.furnitureTagged = tagged;
  const centres: [number, number, number][] = [[t.x, t.z, fill]];
  for (const v of host.tagged.views.values()) if (v.visible) centres.push([v.target.x, v.target.z, TAGGED_FURNITURE_REACH]);
  for (const placements of host.streetFurniture) refillNear(placements, centres);
}

export function refreshSceneBuildings(host: SceneBuildingsHost): void {
  host.cityEffects?.syncSmolderSites(host.world);
  if (!host.makingBuildingView) host.clearBuildingViews();
  const w = host.world;
  const tex = host.tex;
  host.buildingIds = [];
  const rubblePlacements: RubblePlacement[] = [];
  if (host.rubbleModels) host.rubbleModels.group.visible = !host.buildingsRemoved;

  const churchPools = [...(host.churchWallPools ?? []), ...(host.churchCutawayWalls ?? [])];
  for (const p of [...host.wallPools, ...host.cutawayWalls, ...churchPools]) p.reset();
  for (const p of host.decor) p.reset();
  if (!host.makingBuildingView) host.roomCache = [];
  host.footprints.clear();
  const outline = host.makingBuildingView ? null : host.buildingOutline;
  outline?.clear();
  const outlinePools = outline
    ? [...host.wallPools, ...host.cutawayWalls, ...churchPools, ...host.decor].filter(p => p !== host.picks && p !== host.sightProxies)
    : [];
  const outlineRanges: { mesh: THREE.InstancedMesh; start: number; count: number }[] = [];
  const targetPools = [...host.wallPools, ...host.cutawayWalls, ...churchPools, ...host.decor].filter(
    p => p !== host.picks && p !== host.sightProxies && p.mesh.instanceColor,
  );

  if (host.buildingsRemoved) {
    for (const p of [...host.wallPools, ...host.cutawayWalls, ...churchPools, ...host.decor]) p.commit();
    if (!host.makingBuildingView) furnishSceneNear(host, true);
    host.picks.mesh.boundingSphere = null;
    host.picks.mesh.boundingBox = null;
    host.buildingsDirty = false;
    return;
  }

  const lowered = host.hiddenRoofs;
  const centreHalfExtents = new Map<ID, number>();
  for (const block of w.blocks) {
    const centreLotId = block.lotIds.find(id => w.lots[id]?.index === CENTRE_LOT);
    const centre = centreLotId == null ? undefined : w.buildings[w.lots[centreLotId].buildingId];
    const profile = centre && (centre.cls !== 'empty' || centre.state === 'destroyed')
      ? profileFor(centre, BUILDING_BY_ID[centre.typeId])
      : undefined;
    centreHalfExtents.set(block.id, centreSiteHalfExtent(profile));
  }

  const renderZones = cityZones(w);
  const nowMin = w.week != null && w.minute != null ? campaignMinute(w) : 0;

  for (const actual of buildingList(w)) {
    const b = host.cityEffects?.buildingBeforeImpact(actual.id) ?? actual;
    if (b.cls === 'empty' && b.state !== 'destroyed') continue;
    // Back-room illegal operations live inside their legal front building and have no separate exterior mesh.
    if (isBackRoomBuilding(w, b)) continue;
    const lot = w.lots[b.lotId];
    if (!lot) continue;
    const blk = w.blocks[b.blockId];
    const t = BUILDING_BY_ID[b.typeId];
    const isUnifiedAptBlock =
      !!blk &&
      blk.lotIds.length === 1 &&
      (b.cls === 'tenement' || b.cls === 'residential') &&
      !blk.layout?.rail &&
      blk.original?.content !== 4;
    const facing = isUnifiedAptBlock ? apartmentBlockFacing(w, blk, b) : lotFacing(lot, blk?.center, b.id);
    const facingYaw = FACING_YAW[facing];
    const relX = blk ? (lot.center.x - blk.center.x) * Math.cos(facingYaw) - (lot.center.y - blk.center.y) * Math.sin(facingYaw) : 0;
    const renderContext: LotRenderContext = {
      district: blk?.district,
      waterfront: renderZones.harborBlocks.has(b.blockId) || renderZones.riverfrontBlocks.has(b.blockId),
      isCornerLot: !isUnifiedAptBlock && (lot.index === 0 || lot.index === 2 || lot.index === 6 || lot.index === 8),
      cornerSide: relX < 0 ? -1 : 1,
    };
    const prof = profileForLot(b, t, lot, facing, renderContext);
    let facadeIdx = prof.facade;
    if (
      !prof.ruin &&
      !prof.archetype &&
      renderContext.district === 'downtown' &&
      t?.special == null &&
      host.wallPools.length >= 20 &&
      r01(b.id, 119) < 0.45
    ) {
      const dtExtra = [14, 16, 18, 19];
      facadeIdx = dtExtra[rint(b.id, 120, dtExtra.length)];
    }
    const fireStage = fireDamageStage(b, w.week ?? 1);
    const driveByScarred = !prof.ruin && b.driveBySuppressedUntil != null && nowMin < b.driveBySuppressedUntil;
    const blastDamaged = !prof.ruin && b.state === 'damaged' && !fireStage;
    const siteId = b.cls === 'residential' ? siteBuilding(w, b).id : b.id;
    const outlineStarts = outline && siteId === host.selectedBuildingId ? outlinePools.map(p => p.count) : null;
    const targetColor = host.planningSelected.has(siteId)
      ? host.planningRed
      : host.planningCrimes.has(siteId)
        ? host.planningYellow
        : host.planningAvailable.has(siteId)
          ? host.planningBlue
          : null;
    const targetStarts = targetColor ? targetPools.map(p => p.count) : null;

    const yaw = facingYaw;
    const sinY = Math.sin(yaw);
    const cosY = Math.cos(yaw);
    const vLotCenter = projectPoint(w, lot.center);
    const px = vLotCenter.x;
    const pz = vLotCenter.y;
    const local = (dx: number, dz: number): [number, number] => [
      px + dx * cosY + dz * sinY,
      pz - dx * sinY + dz * cosY,
    ];

    host.buildingPickBounds.reset(px, pz, yaw);

    const paintedFacade = prof.facade < 5;
    const v = paintedFacade ? 0.92 + r01(b.id, 30) * 0.14 : 0.89 + r01(b.id, 30) * 0.18;
    const warmth = (r01(b.id, 31) - 0.5) * 0.065;
    host.colorScratch.setRGB(v + warmth, v + warmth * 0.30, v - warmth * 0.75);
    if (b.state === 'destroyed') host.colorScratch.setRGB(0.26, 0.24, 0.23);
    else if (b.state === 'damaged') host.colorScratch.multiplyScalar(0.52);
    else if (b.state === 'ceased') host.colorScratch.multiplyScalar(0.76);

    const intel = buildingMapIntel(b, host.overlayGang);
    const ownerId = intel.ownerGangId;
    const holdId = ownerId ?? intel.protectionGangId;

    if (fireStage) host.colorScratch.setRGB(0.19, 0.18, 0.17);
    const baseBayStep = prof.spire ? 0 : rint(b.id, 20, TILE_BAYS);
    const uOff = baseBayStep / TILE_BAYS;
    let top = 0;

    const edgeLot = !lot.bounds && lot.index !== CENTRE_LOT && lot.index % 2 === 1;
    const { masses: intactMasses, extension: ext } = massesForView(prof, edgeLot, lowered, centreHalfExtents.get(b.blockId));
    const groundCutaway = lowered && (!!host.groundCutawayAll || host.foregroundCutaways.has(b.id));
    const masses = sectionMasses(intactMasses, lowered, groundCutaway);
    const frontCut = groundCutaway || (lowered && masses.length > 0 && masses[0].floorY === 0);
    if (fireStage && host.fireDamageDecor) {
      host.fireDamageDecor.add(masses, px, pz, yaw, fireStage, lowered);
    } else if (blastDamaged && host.fireDamageDecor) {
      host.fireDamageDecor.addBlastDamage(b.id, masses, prof.baseHeight, px, pz, yaw, lowered);
    }
    if (driveByScarred && host.fireDamageDecor) {
      host.fireDamageDecor.addDriveByDamage(b.id, masses, prof.baseHeight, px, pz, yaw, lowered);
    }
    if (prof.ruin && host.fireDamageDecor) {
      host.fireDamageDecor.addRuinScorch(prof.width, prof.depth, px, pz, yaw);
    }
    const placed: PlacedMass[] = [];
    for (let mi = 0; mi < masses.length; mi++) {
      const m = masses[mi];
      const mh = m.h;
      const massFacade = m.facade ?? facadeIdx;
      const [wx, wz] = local(m.dx, m.dz);
      host.dummy.position.set(wx, KERB_H + m.y, wz);
      host.dummy.rotation.set(0, yaw, 0);
      host.dummy.scale.set(m.w, mh, m.d);
      placed.push({ x: wx, y: KERB_H + m.y, z: wz, w: m.w + 0.5, h: mh, d: m.d + 0.5, yaw });
      host.dummy.updateMatrix();
      const useChurchLancets =
        prof.spire &&
        m.role !== 'wing' &&
        (m.open ? (host.churchCutawayWalls?.length ?? 0) > 0 : (host.churchWallPools?.length ?? 0) > 0);
      const snapGridBays = !prof.spire || m.role === 'wing';
      const uBays = snapGridBays ? Math.max(1, Math.round(m.w / BAY_W)) : m.w / BAY_W;
      const vStoreys = m.open || !snapGridBays ? mh / STOREY_H : Math.max(1, Math.round(mh / STOREY_H));
      const massUOff = snapGridBays ? ((baseBayStep + mi) % TILE_BAYS) / TILE_BAYS : 0;
      host.uvScratch.set(uBays / TILE_BAYS, vStoreys / TILE_STOREYS, massUOff, 0);
      if (useChurchLancets) {
        const cPools = m.open ? host.churchCutawayWalls! : host.churchWallPools!;
        const cIdx =
          prof.archetype === 'churchTwinSpireCathedral' || massFacade === 3
            ? 1
            : prof.archetype === 'churchRedBrickCloister' || prof.archetype === 'churchGeorgianSteeple'
              ? 2
              : 0;
        cPools[cIdx % cPools.length].push(host.dummy.matrix, host.colorScratch, host.uvScratch);
      } else {
        const wallTargetPools = m.open ? host.cutawayWalls : host.wallPools;
        if (wallTargetPools.length > 0) {
          const poolIdx = massFacade < wallTargetPools.length ? massFacade : massFacade % wallTargetPools.length;
          wallTargetPools[poolIdx].push(host.dummy.matrix, host.colorScratch, host.uvScratch);
        }
      }
      if (m.floorY != null && !prof.ruin) {
        host.dummy.position.y = KERB_H + m.floorY + mi * 0.0004;
        host.dummy.scale.set(m.w, 1, m.d);
        host.dummy.updateMatrix();
        host.tintScratch.setRGB(fireStage ? 0.22 : 0.62, fireStage ? 0.2 : 0.6, fireStage ? 0.18 : 0.6);
        (b.cls === 'industrial' ? host.interiorWorks : host.interiorRooms).push(host.dummy.matrix, host.tintScratch);
        if (!host.makingBuildingView && host.cutawayCaps) addCutawayRooms(host, b, m, mi, yaw, intactMasses, fireStage ? 0.3 : 1, px, pz);
      }
      top = Math.max(top, m.y + mh);

      if (m.cap && !m.open) {
        const [cx2, cz2] = local(m.dx, m.dz);
        const groundFloor = m.y === 0 && b.cls !== 'industrial' ? (prof.base === 'shop' ? prof.baseHeight : STOREY_H) : null;
        trimTintFor(massFacade, b.cls, true, b.id, host.colorScratch, host.tintScratch);
        const rusticated = groundFloor != null && prof.base !== 'shop' && (b.cls === 'municipal' || b.cls === 'charity') &&
          !prof.spire && mh > groundFloor + 2.4;
        const bands = mouldingsFor(mh, prof.roof !== 'flat', groundFloor);
        const courses = rusticated ? rusticationCourses(groundFloor) : [];
        for (const band of [...bands, ...courses]) {
          // On flat roofs, give primary and full-height secondary wings crisp projecting 1930s crown cornices
          const isUpperCornice = prof.roof === 'flat' && band.bottom > mh - 1.2 && !courses.includes(band);
          if (isUpperCornice && mi > 0 && mh < STOREY_H * 2.5) continue;
          const projScale = prof.roof === 'flat' && !courses.includes(band) ? 0.72 : 1.0;
          if (band === courses[0]) host.tintScratch.copy(host.colorScratch).multiply(RUSTIC_STONE);
          host.dummy.position.set(cx2, KERB_H + m.y + band.bottom, cz2);
          host.dummy.scale.set(m.w + band.projection * projScale * 2, band.height, m.d + band.projection * projScale * 2);
          host.dummy.updateMatrix();
          host.cornice.push(host.dummy.matrix, host.tintScratch);
        }
        if (prof.roof === 'flat' && !prof.sawtooth && !prof.spire) {
          const steppedFront =
            (mi === 0 && !prof.pediment && !prof.dome && b.cls === 'commercial' && r01(b.id, 122) < 0.35) ||
            (prof.archetype === 'aptArtDecoForecourt' && m.role === 'tower') ||
            (prof.archetype === 'deptClassicBrick' && mi === 0) ||
            (prof.archetype === 'policeArtDeco' && mi === 0);
          const parapetH = 0.26 + r01(b.id, 123) * 0.08;
          for (const seg of parapetWallsFor(m, steppedFront, parapetH, 0.20)) {
            const [sx2, sz2] = local(seg.dx, seg.dz);
            host.dummy.position.set(sx2, KERB_H + m.y + seg.bottom, sz2);
            host.dummy.rotation.set(0, yaw, 0);
            host.dummy.scale.set(seg.w, seg.h, seg.d);
            host.dummy.updateMatrix();
            trimTintFor(massFacade, b.cls, seg.coping, b.id, host.colorScratch, host.tintScratch);
            host.cornice.push(host.dummy.matrix, host.tintScratch);
            top = Math.max(top, m.y + seg.bottom + seg.h);
          }
        }
      }
    }

    host.footprints.set(b.id, placed);
    if (prof.ruin) {
      if (host.rubbleModels?.ready) {
        const kind = b.cls === 'municipal' || b.cls === 'charity' ? 'stone' : 'brick';
        for (const pile of rubblePiles(b.id, prof.width, prof.depth)) {
          const [x, z] = local(pile.x, pile.z);
          rubblePlacements.push({ kind, x, z, size: pile.size, yaw: yaw + pile.yaw });
        }
      } else for (const piece of ruinRubble(b.id, prof.width, prof.depth)) {
        const [rx, rz] = local(piece.x, piece.z);
        host.dummy.position.set(rx, KERB_H + piece.y + piece.h / 2, rz);
        host.dummy.rotation.set(0, yaw + piece.yaw, 0);
        host.dummy.scale.set(piece.w, piece.h, piece.d);
        host.dummy.updateMatrix();
        host.tintScratch.setRGB(0.48 * piece.tint, 0.4 * piece.tint, 0.32 * piece.tint);
        host.rubble.push(host.dummy.matrix, host.tintScratch);
      }
    }

    const fixture = lowered && !prof.ruin && b.cls === 'industrial' ? industrialFixtureFor(b.typeId) : null;
    if (fixture) {
      const pool = fixture === 'machine' ? host.interiorMachines : host.interiorStorage;
      for (const offset of industrialFixtureOffsets(masses[0])) {
        const [fx, fz] = local(offset.x, offset.z);
        host.dummy.position.set(fx, KERB_H + offset.y, fz);
        host.dummy.rotation.set(0, yaw, 0);
        host.dummy.scale.set(1, 1, 1);
        host.dummy.updateMatrix();
        if (pool.push(host.dummy.matrix) >= 0)
          host.buildingPickBounds.include(pool.mesh.geometry, host.dummy.matrix);
      }
    }

    if (prof.base !== 'none' && !prof.ruin) {
      const bh = frontCut ? Math.min(prof.baseHeight, 1.25) : prof.baseHeight;
      const m0 = masses[0];
      const hasPrimaryStoop =
        prof.base === 'entry' &&
        b.cls !== 'industrial' &&
        (prof.spire || prof.columns === 0) &&
        (prof.spire ||
          b.cls === 'tenement' ||
          b.cls === 'residential' ||
          b.cls === 'charity' ||
          r01(b.id, 46) < 0.65);
      const front = frontOf(m0, 0.04);
      const [bx, bz] = local(front.x, front.z);
      host.dummy.position.set(bx, KERB_H, bz);
      host.dummy.rotation.set(0, yaw, 0);
      host.dummy.scale.set(m0.w, bh, 1);
      host.dummy.updateMatrix();
      if (prof.base === 'shop') {
        host.uvScratch.set((m0.w + 0.5) / 6.2, bh / prof.baseHeight, uOff * 0.5, 0);
        const style = storefrontStyle(b.typeId, b.id);
        if (host.deliveredStorefronts?.has(style)) {
          const brightness = 0.96 + r01(b.id, 53) * 0.08;
          const warmth = (r01(b.id, 54) - 0.5) * 0.04;
          host.tintScratch.setRGB(brightness + warmth, brightness, brightness - warmth);
        } else host.tintScratch.setHex(SHOP_PAINT[rint(b.id, 52, SHOP_PAINT.length)]);
        if (b.state === 'damaged') host.tintScratch.multiplyScalar(0.5);
        else if (b.state === 'ceased') host.tintScratch.multiplyScalar(0.7);
        if (fireStage) host.tintScratch.setRGB(0.15, 0.14, 0.13);
        const pool = host.shopPools?.[style] ?? host.shopBase;
        pool.push(host.dummy.matrix, host.tintScratch, host.uvScratch);
        if (b.fbiClosedWeek != null && b.state !== 'destroyed') host.closedFronts.push(host.dummy.matrix);
      } else if (prof.base === 'plinth') {
        host.uvScratch.set((m0.w + 0.5) / 5.0, bh / 3.2, uOff, 0);
        host.plinthBase.push(host.dummy.matrix, host.colorScratch, host.uvScratch);
      } else if (prof.base === 'entry') {
        const entryMass = (prof.spire ? masses.find(m => m.role === 'narthex') ?? masses[3] : undefined) ?? m0;
        const doorFront = frontOf(entryMass, 0.08);
        const [dx, dz] = local(doorFront.x, doorFront.z);
        const doorY = !frontCut && !prof.spire && (hasPrimaryStoop || b.typeId === 'school') ? KERB_H + STOOP_TOP_Y : KERB_H;
        host.dummy.position.set(dx, doorY, dz);
        host.dummy.scale.set(prof.spire ? 1.45 : 1, prof.spire ? 1.12 : 1, 1);
        host.dummy.updateMatrix();
        (frontCut ? host.cutawayDoors : host.entryDoors).push(host.dummy.matrix, host.colorScratch);
      }

      const tile = prof.sign ? tex.signs.index[b.typeId] : undefined;
      if (tile != null && !frontCut && !fireStage) {
        const col = tile % tex.signs.cols;
        const row = Math.floor(tile / tex.signs.cols);
        const signFront = frontOf(m0, 0.09);
        const [sx, sz] = local(signFront.x, signFront.z);
        host.dummy.position.set(sx, KERB_H + (prof.base === 'entry' ? Math.min(2.9, m0.h - 0.7) : bh - 0.64), sz);
        host.dummy.rotation.set(0, yaw, 0);
        host.dummy.scale.set(Math.min(6.4, m0.w * 0.72), 0.55, 1);
        host.dummy.updateMatrix();
        host.uvScratch.set(1 / tex.signs.cols, 1 / tex.signs.rows, col / tex.signs.cols, 1 - (row + 1) / tex.signs.rows);
        host.signs.push(host.dummy.matrix, undefined, host.uvScratch);
      }

      let hasMarquee = false;
      const style = storefrontStyle(b.typeId, b.id);
      if (!frontCut && !fireStage && !prof.ruin) {
        const marqueeEligible =
          prof.base === 'shop' &&
          ((style === 'nightlifeLobby' && r01(b.id, 44) < 0.78) ||
            (style === 'hotelCanopy' && r01(b.id, 44) < 0.68));
        if (marqueeEligible && host.marquees) {
          const mf = frontOf(m0, 0.04);
          const [mx, mz] = local(mf.x, mf.z);
          host.dummy.position.set(mx, KERB_H + Math.min(bh - 0.15, m0.h - 0.35), mz);
          host.dummy.rotation.set(0, yaw, 0);
          host.dummy.scale.set(Math.min(5.4, m0.w * 0.62), 1, 1);
          host.dummy.updateMatrix();
          host.marquees.push(host.dummy.matrix);
          hasMarquee = true;
        }
        if (
          prof.base === 'shop' &&
          prof.awning &&
          !hasMarquee &&
          style !== 'financialStone' &&
          style !== 'fireEngineBay' &&
          style !== 'serviceBay' &&
          style !== 'hotelCanopy'
        ) {
          const awningFront = frontOf(m0, 0.045);
          const hingeY = KERB_H + (tile != null ? Math.max(2.55, bh - 0.68) : Math.max(2.65, bh - 0.42));
          const aw = rpickColor(b.id, 51);
          if (m0.w >= 9.8) {
            const bayWidth = m0.w * 0.39;
            for (const baySide of [-1, 1] as const) {
              const [ax, az] = local(awningFront.x + baySide * (m0.w * 0.25), awningFront.z);
              host.dummy.position.set(ax, hingeY, az);
              host.dummy.rotation.set(0, yaw, 0);
              host.dummy.scale.set(bayWidth, 0.85, 1.25);
              host.dummy.updateMatrix();
              host.awnings.push(host.dummy.matrix, aw);
              host.awningStripes?.push(host.dummy.matrix);
            }
          } else {
            const [ax, az] = local(awningFront.x, awningFront.z);
            host.dummy.position.set(ax, hingeY, az);
            host.dummy.rotation.set(0, yaw, 0);
            host.dummy.scale.set(Math.min(7.6, m0.w * 0.82), 0.85, 1.25);
            host.dummy.updateMatrix();
            host.awnings.push(host.dummy.matrix, aw);
            host.awningStripes?.push(host.dummy.matrix);
          }
        }
        const bladeStyleEligible =
          (prof.base === 'shop' &&
            (style === 'classicDisplay' ||
              style === 'artDecoGlazed' ||
              style === 'nightlifeLobby' ||
              style === 'cafeBistro' ||
              style === 'apothecarySoda' ||
              style === 'pawnSecured' ||
              style === 'poolParlor' ||
              style === 'hotelCanopy')) ||
          b.typeId === 'newspaper' ||
          b.typeId === 'radioStation';
        if (bladeStyleEligible && m0.h >= STOREY_H * 1.85 && r01(b.id, 45) < 0.56 && host.bladeSigns) {
          const signSide = r01(b.id, 125) < 0.5 ? -1 : 1;
          const bf = frontOf(m0, 0.03);
          const [bx2, bz2] = local(bf.x + signSide * Math.max(0, m0.w * 0.34), bf.z);
          const signScaleY = 0.85 + r01(b.id, 126) * 0.35;
          const halfSignH = 1.55 * signScaleY;
          const signY = KERB_H + Math.min(m0.h - halfSignH - 0.35, Math.max(bh + halfSignH + 0.35, 5.2));
          host.dummy.position.set(bx2, signY, bz2);
          host.dummy.rotation.set(0, yaw, 0);
          host.dummy.scale.set(1, signScaleY, 1);
          host.dummy.updateMatrix();
          if (tex.bladeSigns && host.bladeSigns.mesh.geometry.getAttribute('uv')) {
            const cols = tex.bladeSigns.cols;
            const col = bladeSignColFor(b.typeId, b.id, cols);
            host.uvScratch.set(1 / cols, 1, col / cols, 0);
            host.bladeSigns.push(host.dummy.matrix, undefined, host.uvScratch);
          } else {
            host.bladeSigns.push(host.dummy.matrix);
          }
        }
        const pilasterEligible =
          !prof.spire &&
          host.pilasters &&
          (b.cls === 'commercial' ||
            b.cls === 'municipal' ||
            b.cls === 'charity' ||
            renderContext.district === 'downtown') &&
          m0.h >= STOREY_H * 1.85;
        if (pilasterEligible) {
          const deliveredGround = prof.base === 'shop' && host.deliveredStorefronts?.has(style);
          const pilBaseY = deliveredGround ? bh : 0;
          const pilTopY = Math.min(m0.h - 0.42, STOREY_H * 3.4);
          const pilH = pilTopY - pilBaseY;
          if (pilH >= 2.2) {
            const pf = frontOf(m0, 0.06);
            const sides = m0.w >= 13.5 ? [-1, 0, 1] : [-1, 1];
            trimTintFor(facadeIdx, b.cls, true, b.id, host.colorScratch, host.tintScratch);
            for (const side of sides) {
              const [px2, pz2] = local(pf.x + side * (m0.w * 0.5 - 0.14), pf.z);
              host.dummy.position.set(px2, KERB_H + pilBaseY + pilH * 0.5, pz2);
              host.dummy.rotation.set(0, yaw, 0);
              host.dummy.scale.set(1, pilH, 1);
              host.dummy.updateMatrix();
              host.pilasters.push(host.dummy.matrix, host.tintScratch);
            }
          }
        }
        if (prof.spire && host.pilasters) {
          // Stepped Neo-Gothic limestone wall buttresses along nave flanks & narthex corners
          host.tintScratch.copy(host.colorScratch).multiply(STONE);
          const trans = masses.find(m => m.role === 'transept') ?? masses[2];
          for (const zFrac of [-0.39, -0.22, 0.14, 0.34]) {
            const bz = m0.dz + m0.d * zFrac;
            if (trans && Math.abs(bz - trans.dz) < trans.d * 0.54) continue;
            for (const side of [-1, 1]) {
              const bxLocal = m0.dx + side * (m0.w * 0.5 + 0.11);
              const [pxUpper, pzUpper] = local(bxLocal, bz);
              const upperH = m0.h * 0.86;
              host.dummy.position.set(pxUpper, KERB_H + upperH * 0.5, pzUpper);
              host.dummy.rotation.set(0, yaw, 0);
              host.dummy.scale.set(1.5, upperH, 2.0);
              host.dummy.updateMatrix();
              host.pilasters.push(host.dummy.matrix, host.tintScratch);

              const [pxLower, pzLower] = local(m0.dx + side * (m0.w * 0.5 + 0.19), bz);
              const lowerH = m0.h * 0.46;
              host.dummy.position.set(pxLower, KERB_H + lowerH * 0.5, pzLower);
              host.dummy.rotation.set(0, yaw, 0);
              host.dummy.scale.set(1.85, lowerH, 2.4);
              host.dummy.updateMatrix();
              host.pilasters.push(host.dummy.matrix, host.tintScratch);
            }
          }
          const portalMass = masses.find(m => m.role === 'narthex') ?? masses[3] ?? m0;
          const pf = frontOf(portalMass, 0.08);
          for (const side of [-1, 1]) {
            const [pxCorner, pzCorner] = local(portalMass.dx + side * (portalMass.w * 0.5 - 0.05), pf.z);
            const cornerH = portalMass.h * 0.94;
            host.dummy.position.set(pxCorner, KERB_H + cornerH * 0.5, pzCorner);
            host.dummy.rotation.set(0, yaw, 0);
            host.dummy.scale.set(1.6, cornerH, 2.2);
            host.dummy.updateMatrix();
            host.pilasters.push(host.dummy.matrix, host.tintScratch);
          }
        }
        if (hasPrimaryStoop && host.stoops) {
          const stoopMass = (prof.spire ? masses.find(m => m.role === 'narthex') ?? masses[3] : undefined) ?? m0;
          const sf = frontOf(stoopMass, prof.spire ? 0.38 : 0.44);
          const [sx2, sz2] = local(sf.x, sf.z);
          host.dummy.position.set(sx2, KERB_H, sz2);
          host.dummy.rotation.set(0, yaw, 0);
          host.dummy.scale.set(prof.spire ? Math.min(2.4, stoopMass.w / 1.9) : 1, prof.spire ? 1.35 : 1, prof.spire ? 1.4 : 1);
          host.dummy.updateMatrix();
          host.stoops.push(host.dummy.matrix);
        }
      }
    }

    if (
      !lowered &&
      !prof.ruin &&
      prof.roof === 'flat' &&
      !prof.sawtooth &&
      !prof.dome &&
      (b.cls === 'commercial' || b.cls === 'industrial' || b.cls === 'tenement' || b.cls === 'residential') &&
      r01(b.id, 47) < 0.74 &&
      host.skylights
    ) {
      const topMass = masses[masses.length - 1];
      const skylightOffsets = topMass.w >= 14 ? [-topMass.w * 0.20, topMass.w * 0.20] : [topMass.w * 0.04];
      for (const ox of skylightOffsets) {
        const [skx, skz] = local(topMass.dx + ox, topMass.dz + topMass.d * 0.16);
        host.dummy.position.set(skx, KERB_H + topMass.y + topMass.h + 0.06, skz);
        host.dummy.rotation.set(0, yaw, 0);
        host.dummy.scale.set(1, 1, 1);
        host.dummy.updateMatrix();
        host.skylights.push(host.dummy.matrix);
      }
    }

    if (holdId != null && !prof.ruin) {
      const gang = w.gangs[holdId];
      if (gang) {
        const m0 = masses[0];
        const mh = frontCut ? Math.min(m0.h, 1.35) : m0.h;
        const bannerFront = frontOf(m0, 0.11);
        const [nx, nz] = local(bannerFront.x, bannerFront.z);
        host.tintScratch.setStyle(GANG_COLORS[gang.color].light);
        if (ownerId == null) host.tintScratch.multiplyScalar(0.45);
        host.dummy.position.set(nx, KERB_H + mh - (frontCut ? 0.42 : b.isHQ ? 1.2 : 0.9), nz);
        host.dummy.rotation.set(0, yaw, 0);
        host.dummy.scale.set(Math.min(3.8, m0.w * 0.55), frontCut ? 0.18 : b.isHQ ? 0.5 : 0.26, 1);
        host.dummy.updateMatrix();
        host.banners.push(host.dummy.matrix, host.tintScratch);
      }
    }

    if ((!lowered || !groundCutaway) && !prof.ruin) {
      const m0 = masses[0];
      if (!lowered && prof.roof !== 'flat') {
        host.tintScratch.setRGB(0.9 + r01(b.id, 93) * 0.16, 0.9 + r01(b.id, 94) * 0.14, 0.9 + r01(b.id, 95) * 0.12);
        if (fireStage) host.tintScratch.setRGB(0.19, 0.18, 0.17);
        for (const roofMass of masses.filter(m => m.y === 0 && m.cap && m.role !== 'cloister')) {
          const isCrossTransept = prof.spire && (roofMass.role === 'transept' || (!roofMass.role && roofMass === masses[2]));
          const wingRoofH = prof.spire && roofMass !== m0
            ? prof.roofHeight * Math.min(1, (roofMass.h / m0.h) * 0.92)
            : prof.roofHeight;
          const [rx, rz] = local(roofMass.dx, roofMass.dz);
          host.dummy.position.set(rx, KERB_H + roofMass.h, rz);
          host.dummy.rotation.set(0, isCrossTransept ? yaw + Math.PI / 2 : yaw, 0);
          host.dummy.scale.set(
            (isCrossTransept ? roofMass.d : roofMass.w) + 0.28,
            wingRoofH,
            (isCrossTransept ? roofMass.w : roofMass.d) + 0.28,
          );
          host.dummy.updateMatrix();
          const pool = prof.roof === 'gable' ? host.gableRoofs : prof.roof === 'mansard' ? host.mansardRoofs : host.hipRoofs;
          if (pool.push(host.dummy.matrix, host.tintScratch) >= 0)
            host.buildingPickBounds.include(pool.mesh.geometry, host.dummy.matrix);
          top = Math.max(top, roofMass.h + wingRoofH);
        }
      }

      for (const level of fireEscapeLevels(prof, m0)) {
        const y = KERB_H + level;
        const escapeFront = frontOf(m0, 0.05);
        const [fx, fz] = local(escapeFront.x, escapeFront.z);
        host.dummy.position.set(fx, y, fz);
        host.dummy.rotation.set(0, yaw, 0);
        host.dummy.scale.set(Math.min(1, m0.w / 5.2), 1, 1);
        host.dummy.updateMatrix();
        if (host.fireEscapes.push(host.dummy.matrix) >= 0)
          host.buildingPickBounds.include(host.fireEscapes.mesh.geometry, host.dummy.matrix);
      }

      for (const hall of !lowered && prof.sawtooth ? masses.filter(m => m.y === 0 && m.cap) : []) {
        const teeth = Math.max(2, Math.round(prof.sawtooth * hall.w / prof.width));
        for (let k = 0; k < teeth; k++) {
          const bay = hall.w / teeth;
          const [gx2, gz2] = local(hall.dx - hall.w / 2 + (k + 0.5) * bay, hall.dz);
          host.dummy.position.set(gx2, KERB_H + hall.h - 0.1, gz2);
          host.dummy.rotation.set(0, yaw, 0);
          host.dummy.scale.set(bay * 0.98, Math.min(2.1, hall.h * 0.32), hall.d * 0.96);
          host.dummy.updateMatrix();
          if (host.sawteeth.push(host.dummy.matrix) >= 0)
            host.buildingPickBounds.include(host.sawteeth.mesh.geometry, host.dummy.matrix);
        }
      }

      if (prof.columns > 0) {
        const porticoMass = (prof.spire ? masses.find(m => m.role === 'narthex') ?? masses[3] : undefined) ?? m0;
        const municipalPortico = b.cls === 'municipal';
        const colH = prof.spire ? Math.min(porticoMass.h * 0.68, 5.8) : porticoColumnScale(prof, municipalPortico);
        const colBaseY = prof.archetype === 'fbiHQFortress' ? STOREY_H * 1.22 : prof.archetype === 'deptBeauxArtsGrand' ? STOREY_H * 0.96 : 0;
        const colActualH = prof.archetype === 'fbiHQFortress' || prof.archetype === 'deptBeauxArtsGrand' ? m0.h * 0.56 : colH;
        const porticoTint = host.tintScratch.setHex(0xb8a98b).multiply(host.colorScratch);
        const maxClassicalSpread = (prof.columns - 1) * 2.55 + 0.8;
        const spread = prof.spire
          ? porticoMass.w * 0.68
          : prof.archetype === 'policeHQBeauxArts'
            ? porticoMass.w * 0.42
            : Math.min(porticoMass.w * 0.78, maxClassicalSpread);
        const frontOff = prof.spire ? 0.42 : prof.archetype === 'fbiHQFortress' || prof.archetype === 'deptBeauxArtsGrand' ? 0.42 : 0.85;
        for (let k = 0; k < prof.columns; k++) {
          const fx = prof.columns > 1 ? -spread / 2 + (spread * k) / (prof.columns - 1) : 0;
          const [cx2, cz2] = local(porticoMass.dx + fx, frontOf(porticoMass, frontOff).z);
          host.dummy.position.set(cx2, KERB_H + colBaseY, cz2);
          host.dummy.rotation.set(0, yaw, 0);
          host.dummy.scale.set(prof.spire ? 0.72 : 1.0, colActualH, prof.spire ? 0.72 : 1.0);
          host.dummy.updateMatrix();
          if (host.columns.push(host.dummy.matrix, porticoTint) >= 0)
            host.buildingPickBounds.include(host.columns.mesh.geometry, host.dummy.matrix);
        }
        if (prof.pediment) {
          const [cx2, cz2] = local(porticoMass.dx, frontOf(porticoMass, frontOff).z);
          host.dummy.position.set(cx2, KERB_H + colBaseY + colActualH, cz2);
          host.dummy.rotation.set(0, yaw, 0);
          const pedH = prof.spire ? 2.2 : municipalPortico ? Math.max(1.95, spread * 0.18) : 2.9;
          host.dummy.scale.set(
            spread + (prof.spire ? 1.2 : 2.4),
            pedH,
            prof.spire ? 1.1 : 2.6,
          );
          host.dummy.updateMatrix();
          if (host.pediments.push(host.dummy.matrix, porticoTint) >= 0)
            host.buildingPickBounds.include(host.pediments.mesh.geometry, host.dummy.matrix);
        }
      }

      if (!lowered && prof.spire) {
        const tower = masses[1];
        const layout = churchBelfryLayout(tower);
        const [sx2, sz2] = local(layout.x, layout.z);
        host.dummy.position.set(sx2, KERB_H + layout.baseY, sz2);
        host.dummy.rotation.set(0, yaw, 0);
        host.dummy.scale.set(layout.scaleXZ, layout.scaleY, layout.scaleXZ);
        host.dummy.updateMatrix();
        if (host.spires.push(host.dummy.matrix, host.colorScratch) >= 0)
          host.buildingPickBounds.include(host.spires.mesh.geometry, host.dummy.matrix);
        top = Math.max(top, layout.top);
      }

      if (!lowered && prof.dome) {
        const layout = civicDomeLayout(m0);
        const [dx, dz] = local(layout.x, layout.z);
        host.dummy.position.set(dx, KERB_H + layout.baseY, dz);
        host.dummy.rotation.set(0, yaw, 0);
        host.dummy.scale.set(layout.scaleXZ, layout.scaleY, layout.scaleXZ);
        host.dummy.updateMatrix();
        if (host.domes.push(host.dummy.matrix, host.colorScratch) >= 0)
          host.buildingPickBounds.include(host.domes.mesh.geometry, host.dummy.matrix);
        top = Math.max(top, layout.top);
      }

      if (!lowered && prof.waterTank && !prof.dome) {
        const tankMass = masses[masses.length - 1];
        const [tx, tz] = local(tankMass.dx + tankMass.w * 0.24, tankMass.dz - tankMass.d * 0.22);
        host.dummy.position.set(tx, KERB_H + tankMass.y + tankMass.h - 0.15, tz);
        host.dummy.rotation.set(0, yaw + rint(b.id, 55, 4) * 0.4, 0);
        host.dummy.scale.setScalar(0.82);
        host.dummy.updateMatrix();
        host.tanks.push(host.dummy.matrix);
      }

      if (!lowered && prof.smokestacks > 0) {
        const serviceSide = Math.sign(masses[1]?.dx || 1);
        for (let k = 0; k < prof.smokestacks; k++) {
          const stackX = serviceSide * (prof.width * 0.5 - 1.25);
          const stackZ = prof.depth * 0.14 + k * 2.15;
          const [sx, sz] = local(stackX, stackZ);
          const stackH = prof.height * (1.45 + r01(b.id, 110 + k) * 0.4);
          host.dummy.position.set(sx, KERB_H, sz);
          host.dummy.rotation.set(0, yaw, 0);
          host.dummy.scale.set(2, stackH, 2);
          host.dummy.updateMatrix();
          if (host.smokestacks.push(host.dummy.matrix) >= 0)
            host.buildingPickBounds.include(host.smokestacks.mesh.geometry, host.dummy.matrix);
          top = Math.max(top, stackH);
        }
      }
      if (!lowered && prof.silos > 0) {
        const yardSide = -Math.sign(masses[0]?.dx || -1);
        const siloH = Math.max(4.8, Math.min(8, prof.height * 0.72));
        for (let k = 0; k < prof.silos; k++) {
          const siloX = yardSide * (prof.width * 0.5 - 1.2);
          const siloZ = prof.depth * 0.16 + (k - (prof.silos - 1) / 2) * 2.15;
          const [sx, sz] = local(siloX, siloZ);
          host.dummy.position.set(sx, KERB_H, sz);
          host.dummy.rotation.set(0, yaw, 0);
          host.dummy.scale.set(2.15, siloH, 2.15);
          host.dummy.updateMatrix();
          if (host.industrialSilos.push(host.dummy.matrix) >= 0)
            host.buildingPickBounds.include(host.industrialSilos.mesh.geometry, host.dummy.matrix);
          top = Math.max(top, siloH);
        }
      }
      if (!lowered && prof.loadingCanopy) {
        const canopyFront = frontOf(m0, 0.02);
        const [cx, cz] = local(canopyFront.x, canopyFront.z);
        host.dummy.position.set(cx, KERB_H + Math.min(3.15, m0.h - 0.25), cz);
        host.dummy.rotation.set(0, yaw, 0);
        host.dummy.scale.set(Math.min(9, m0.w * 0.72), 1, 1);
        host.dummy.updateMatrix();
        if (host.loadingCanopies.push(host.dummy.matrix) >= 0)
          host.buildingPickBounds.include(host.loadingCanopies.mesh.geometry, host.dummy.matrix);
      }

      if (!lowered && b.typeId === 'docks') {
        const [kx, kz] = local(m0.dx - m0.w * 0.28, m0.dz + m0.d / 2 - 1.3);
        host.dummy.position.set(kx, KERB_H + m0.y + m0.h, kz);
        host.dummy.rotation.set(0, yaw, 0);
        host.dummy.scale.setScalar(1);
        host.dummy.updateMatrix();
        host.dockCranes.push(host.dummy.matrix);
      }
      if (b.typeId === 'railroad') {
        if (!lowered && !w.blocks[b.blockId]?.layout?.rail) {
          const [sx, sz] = local(m0.dx, m0.dz);
          host.dummy.position.set(sx, KERB_H + m0.y + m0.h - 0.05, sz);
          host.dummy.rotation.set(0, yaw, 0);
          host.dummy.scale.set(m0.w * 0.92, Math.min(6, m0.w * 0.3), m0.d * 0.92);
          host.dummy.updateMatrix();
          host.trainSheds.push(host.dummy.matrix);
        }
        const [cx3, cz3] = local(m0.dx, m0.dz + m0.d / 2 + 0.06);
        host.dummy.position.set(cx3, KERB_H + Math.min(m0.h - 1.2, groundCutaway ? 99 : m0.h * 0.78), cz3);
        host.dummy.rotation.set(0, yaw, 0);
        host.dummy.scale.setScalar(1);
        host.dummy.updateMatrix();
        if (!groundCutaway) host.stationClocks.push(host.dummy.matrix);
      }

      if (!lowered) {
        const topMass = masses[masses.length - 1];
        const roofY = KERB_H + topMass.y + topMass.h - 0.22 + (prof.roof === 'flat' ? 0 : prof.roofHeight * 0.7);
        const nChim = prof.spire || prof.smokestacks > 0 ? 0 : prof.sawtooth || prof.roof !== 'flat' ? 1 : rint(b.id, 56, 3);
        for (let k = 0; k < nChim; k++) {
          const edgeSide = k % 2 === 0 ? -1 : 1;
          const [chx, chz] = local(
            topMass.dx + (prof.roof === 'flat' ? edgeSide * topMass.w * 0.38 : topMass.w * 0.15),
            topMass.dz + (prof.roof === 'flat' ? (r01(b.id, 66 + k) - 0.5) * topMass.d * 0.64 : topMass.d * 0.12),
          );
          host.dummy.position.set(chx, roofY, chz);
          host.dummy.rotation.set(0, yaw, 0);
          host.dummy.scale.set(0.62, 0.38 + r01(b.id, 72 + k) * 0.26, 0.62);
          host.dummy.updateMatrix();
          host.chimneys.push(host.dummy.matrix);
        }
        if (prof.roof === 'flat' && !prof.sawtooth && !prof.dome && prof.height > STOREY_H * 1.9 && r01(b.id, 58) < 0.72) {
          const [bx, bz] = local(topMass.dx - topMass.w * 0.22, topMass.dz - topMass.d * 0.18);
          host.dummy.position.set(bx, roofY, bz);
          host.dummy.rotation.set(0, yaw, 0);
          host.dummy.scale.setScalar(1);
          host.dummy.updateMatrix();
          host.bulkheads.push(host.dummy.matrix);
        }
      }
    }

    const detailTop = placeBuildingDetails({
      host,
      b,
      prof,
      masses,
      facadeIdx,
      yaw,
      lowered,
      frontCut,
      fireStage,
      renderContext,
      local,
    });
    top = Math.max(top, detailTop);

    const pw = Math.max(prof.width, prof.spire ? 4.5 : 0) + 1.2;
    const pd = Math.max(prof.depth, 1) + 1.2;
    const ph = lowered ? Math.max(top, 1.35) : Math.max(top, prof.height);
    const sightTop = lowered && !groundCutaway ? Math.max(ph, ...sectionMasses(intactMasses, true, false).map(m => m.y + m.h)) : ph;
    host.buildingPickBounds.includeBody(pw, pd, ext, ph + KERB_H);
    host.buildingPickBounds.writeTransform(host.dummy);
    host.picks.push(host.dummy.matrix);
    if (host.sightProxies) {
      if (sightTop > ph) {
        host.buildingPickBounds.includeBody(pw, prof.depth + 1.2, ext, sightTop + KERB_H);
        host.buildingPickBounds.writeTransform(host.dummy);
      }
      host.sightProxies.push(host.dummy.matrix);
    }
    host.buildingIds.push(b.id);
    if (targetStarts && targetColor) targetPools.forEach((p, i) => p.tintFrom(targetStarts[i], targetColor, 0.78));
    if (outlineStarts) outlinePools.forEach((p, i) => outlineRanges.push({
      mesh: p.mesh,
      start: outlineStarts[i],
      count: p.count - outlineStarts[i],
    }));
  }
  if (outlineRanges.length) outline!.setInstances(outlineRanges);

  if (outline && !outline.partCount && host.selectedBuildingId != null) {
    const selected = w.buildings[host.selectedBuildingId], lot = selected && w.lots[selected.lotId];
    if (lot) {
      const vSel = projectPoint(w, lot.center);
      outline.setLot(vSel.x, vSel.y, LOT_SIZE * 0.86, KERB_H);
    }
  }

  for (const p of [...host.wallPools, ...host.cutawayWalls, ...churchPools]) p.commit();
  for (const p of host.decor) p.commit();
  if (!host.makingBuildingView) furnishSceneNear(host, true);
  host.rubbleModels?.setPlacements(rubblePlacements);
  host.picks.mesh.boundingSphere = null;
  host.picks.mesh.boundingBox = null;
  if (host.sightProxies) { host.sightProxies.mesh.boundingSphere = null; host.sightProxies.mesh.boundingBox = null; }
  host.buildingsDirty = false;
}

export function refreshSceneStreet(host: SceneBuildingsHost): void {
  const w = host.world;
  host.landscape?.dispose();
  host.landscape = new CityLandscape(w, host.treeModels?.ready);
  const currentDusk = Math.min(1, Math.max(0, (host.glowMat?.opacity ?? 0) / 0.95));
  host.landscape.updateTimeOfDay(currentDusk, currentDusk);
  host.scene.add(host.landscape.group);
  const treePlacements: TreePlacement[] = [...host.landscape.trees];
  const groundMat = host.ground.material as RoadSurfaceMaterial;
  const compressed = hasAvenueCompression(w);
  groundMat.legacyRails.value = 0;
  if (groundMat.roadMaskFrom) {
    groundMat.roadMaskFrom.value = compressed ? -1 : w.cityLayout ? 0 : 9999;
  }
  groundMat.setLineNames(w.gridW + 1, w.gridH + 1, (axis, line) => streetNameIndex(w, axis, line));
  groundMat.setRoadBlocks(w.gridW, w.gridH, i => {
    if (compressed) return { road: true };
    const b = w.blocks[i], c = b?.original?.content;
    if (b?.layout?.use !== 'avenue' || avenueRoadway(b)) return { road: false };
    return { road: true, line: c === 34 || c === 41 ? 'x' : c === 35 || c === 37 ? 'y' : undefined };
  });
  host.pavement.reset();
  host.riverPavement?.reset();
  host.lamps.reset();
  host.lampGlow.reset();
  host.hydrants.reset();
  host.trashCans.reset();
  host.trees.reset();

  const pave = paveWidth(w);
  for (const blk of activeBlocks(w)) {
    if (blk.layout?.use === 'water' || avenueRoadway(blk)) {
      for (const bank of visualRiverBanks(w, blk)) {
        host.dummy.position.set(bank.x + bank.w / 2, 0, bank.y + bank.h / 2);
        host.dummy.rotation.set(0, 0, 0);
        host.dummy.scale.set(bank.w / (2 * SLAB_HALF), 1, bank.h / (2 * SLAB_HALF));
        host.dummy.updateMatrix();
        host.colorScratch.setRGB(0.92, 0.91, 0.88);
        (host.riverPavement ?? host.pavement).push(host.dummy.matrix, host.colorScratch);
      }
      host.dummy.scale.set(1, 1, 1);
      continue;
    }
    const rect = blockRect(blk);
    const vCenter = projectPoint(w, blk.center);
    const cx = vCenter.x, cz = vCenter.y;

    if (blk.layout?.use === 'avenue') {
      // Flush 1930s street-running streetcar thoroughfare: ZERO raised median slabs or median lamps.
      continue;
    }

    const sb = visualBlockSidewalkBounds(w, blk);
    const padForSide = (side: number) =>
      side === 0 ? sb.southPad : side === 1 ? sb.northPad : side === 2 ? sb.eastPad : sb.westPad;

    host.dummy.position.set(sb.cx, 0, sb.cz);
    host.dummy.rotation.set(0, 0, 0);
    host.dummy.scale.set(sb.w / (2 * SLAB_HALF), 1, sb.h / (2 * SLAB_HALF));
    host.dummy.updateMatrix();
    const shade = 0.88 + r01(blk.id, 5) * 0.2;
    host.colorScratch.setRGB(shade, shade * 0.99, shade * 0.96);
    host.pavement.push(host.dummy.matrix, host.colorScratch);

    host.dummy.scale.set(1, 1, 1);
    const westLampX = sb.x + 1.5, eastLampX = sb.x + sb.w - 1.5;
    const northLampZ = sb.y + 1.5, southLampZ = sb.y + sb.h - 1.5;
    for (let k = 0; k < 4; k++) {
      const lx = k & 1 ? eastLampX : westLampX;
      const lz = k & 2 ? southLampZ : northLampZ;
      host.dummy.position.set(lx, KERB_H, lz);
      host.dummy.rotation.set(0, (k * Math.PI) / 2, 0);
      host.dummy.updateMatrix();
      host.lamps.push(host.dummy.matrix);
      host.lampGlow.push(host.dummy.matrix);
    }

    // Line broadened grand-avenue outer building kerbs with twin-globe 1930s boulevard streetlamps
    for (let side = 0; side < 4; side++) {
      const sPad = padForSide(side);
      if (sPad <= 0) continue;
      const span = side < 2 ? rect.w : rect.h;
      const kerbLine = (side < 2 ? rect.h / 2 : rect.w / 2) + pave + sPad - 1.05;
      for (const sign of [-1, 1] as const) {
        const along = sign * Math.min(span * 0.27, Math.max(2.4, span * 0.5 - 2.6));
        const lx = side < 2 ? cx + along : cx + (side === 2 ? kerbLine : -kerbLine);
        const lz = side < 2 ? cz + (side === 0 ? kerbLine : -kerbLine) : cz + along;
        host.dummy.position.set(lx, KERB_H, lz);
        host.dummy.rotation.set(0, side < 2 ? 0 : Math.PI / 2, 0);
        host.dummy.updateMatrix();
        host.lamps.push(host.dummy.matrix);
        host.lampGlow.push(host.dummy.matrix);
      }
    }

    const corner = rect.w / 2 + pave - 1.5, cornerZ = rect.h / 2 + pave - 1.5;
    let midLampSide = -1;
    let midLampSign = 0;
    if (blk.district !== 'residential' || r01(blk.id, 18) < 0.32) {
      const lampSide = rint(blk.id, 19, 4);
      if (padForSide(lampSide) <= 0) {
        const lampSign = r01(blk.id, 20) < 0.5 ? -1 : 1;
        midLampSide = lampSide;
        midLampSign = lampSign;
        const lampSpan = lampSide < 2 ? rect.w : rect.h;
        const lampAlong = lampSign * Math.min(BLOCK_SIZE * 0.27, Math.max(2.0, lampSpan * 0.5 - 1.8));
        const lx = lampSide < 2 ? cx + lampAlong : cx + (lampSide === 2 ? corner : -corner);
        const lz = lampSide < 2 ? cz + (lampSide === 0 ? cornerZ : -cornerZ) : cz + lampAlong;
        host.dummy.position.set(lx, KERB_H, lz);
        host.dummy.rotation.set(0, lampSide * Math.PI / 2, 0);
        host.dummy.updateMatrix();
        host.lamps.push(host.dummy.matrix);
        host.lampGlow.push(host.dummy.matrix);
      }
    }

    const baseHydrantSide = rint(blk.id, 21, 4);
    for (let hIdx = 0; hIdx < 2; hIdx++) {
      const side = hIdx === 0 ? baseHydrantSide : (baseHydrantSide ^ 1);
      const spanAlong = side < 2 ? rect.w : rect.h;
      const wallHalf = side < 2 ? rect.h / 2 : rect.w / 2;
      const kerbHydrant = wallHalf + pave + padForSide(side) - 0.96;
      let alongSign = r01(blk.id, 22 + hIdx * 3) < 0.5 ? -1 : 1;
      if (side === midLampSide && alongSign === midLampSign) alongSign = -alongSign;
      if (padForSide(side) > 0) alongSign = hIdx === 0 ? 1 : -1;
      const rawAlong = padForSide(side) > 0 ? spanAlong * 0.14 : spanAlong * (0.28 + r01(blk.id, 23 + hIdx * 3) * 0.10);
      const along = alongSign * Math.min(rawAlong, Math.max(2.0, spanAlong * 0.5 - 1.8));
      const hx = side < 2 ? cx + along : cx + (side === 2 ? kerbHydrant : -kerbHydrant);
      const hz = side < 2 ? cz + (side === 0 ? kerbHydrant : -kerbHydrant) : cz + along;
      host.dummy.position.set(hx, KERB_H, hz);
      host.dummy.rotation.set(0, side < 2 ? Math.PI / 2 : 0, 0);
      host.dummy.updateMatrix();
      host.hydrants.push(host.dummy.matrix);
    }

    if (blk.layout?.use !== 'park') {
      const clusterCount = blk.district === 'civic' ? 1 : 2 + rint(blk.id, 64, 2);
      const baseCanSide = rint(blk.id, 65, 4);
      for (let cIdx = 0; cIdx < clusterCount; cIdx++) {
        const canSide = (baseCanSide + cIdx) % 4;
        const spanAlong = canSide < 2 ? rect.w : rect.h;
        const wallHalf = canSide < 2 ? rect.h / 2 : rect.w / 2;
        const groupSize = cIdx === clusterCount - 1 && blk.district !== 'civic'
          ? 2 + rint(blk.id, 66 + cIdx, 2)
          : 2;
        const kerbPickup = cIdx === 2 || (cIdx === 1 && r01(blk.id, 71) < 0.35);
        const crossBase = kerbPickup ? pave - 1.02 : 0.62;
        const seamSign = r01(blk.id, 72 + cIdx) < 0.5 ? -1 : 1;
        const baseAlong = seamSign * (spanAlong / 6) + (r01(blk.id, 76 + cIdx) - 0.5) * 0.45;
        const maxCanAlong = Math.max(1.2, spanAlong * 0.5 - 1.0);
        for (let m = 0; m < groupSize; m++) {
          const alongPos = Math.max(-maxCanAlong, Math.min(maxCanAlong, baseAlong + (m - (groupSize - 1) * 0.5) * 0.64));
          const crossPos = crossBase + (r01(blk.id, 80 + cIdx * 4 + m) - 0.5) * 0.05;
          const outDist = wallHalf + crossPos;
          const bx = canSide < 2 ? cx + alongPos : cx + (canSide === 2 ? outDist : -outDist);
          const bz = canSide < 2 ? cz + (canSide === 0 ? outDist : -outDist) : cz + alongPos;
          host.dummy.position.set(bx, KERB_H, bz);
          host.dummy.rotation.set(0, r01(blk.id, 92 + cIdx * 4 + m) * Math.PI * 2, 0);
          host.dummy.updateMatrix();
          host.trashCans.push(host.dummy.matrix);
        }
      }
    }

    if (
      blk.district === 'residential' ||
      blk.district === 'civic' ||
      (blk.district === 'commercial' ? r01(blk.id, 24) < 0.46 : r01(blk.id, 24) < 0.28)
    ) {
      const n = 1 + rint(blk.id, 25, 3);
      for (let k = 0; k < n; k++) {
        const s2 = rint(blk.id, 26 + k, 4);
        const a2 = (r01(blk.id, 30 + k) - 0.5) * BLOCK_SIZE * 0.7;
        const tx = s2 < 2 ? cx + a2 : cx + (s2 === 2 ? corner - 0.4 : -corner + 0.4);
        const tz = s2 < 2 ? cz + (s2 === 0 ? cornerZ - 0.4 : -cornerZ + 0.4) : cz + a2;
        host.dummy.position.set(tx, KERB_H, tz);
        host.dummy.rotation.set(0, r01(blk.id, 40 + k) * Math.PI * 2, 0);
        const ts = 0.8 + r01(blk.id, 50 + k) * 0.45;
        host.dummy.scale.setScalar(ts);
        host.dummy.updateMatrix();
        treePlacements.push({ kind: 'linden', x: tx, y: KERB_H, z: tz, height: 5.3 * ts, angle: host.dummy.rotation.y });
        if (!host.treeModels?.ready) host.trees.push(host.dummy.matrix);
      }
    }
    host.dummy.scale.set(1, 1, 1);
  }

  host.pavement.commit();
  host.riverPavement?.commit();
  host.lamps.commit();
  host.lampGlow.commit();
  host.hydrants.commit();
  host.trashCans.commit();
  host.streetFurniture = [host.lamps, host.lampGlow, host.hydrants, host.trashCans].map(pool => snapshotPlacements(pool));
  host.furnitureAt.set(Infinity, 0, Infinity);
  cullSceneStreetFurniture(host);
  host.trees.commit();
  host.treeModels?.setPlacements(treePlacements);
}
