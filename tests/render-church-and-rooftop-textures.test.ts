import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { defaultGameOptions } from '../src/app/newGame';
import { BUILDING_BY_ID } from '../src/sim/data/buildings';
import { activeBlocks, blockRect } from '../src/sim/cityLayout';
import { Sim } from '../src/sim/sim';
import type { Building, Lot, WorldState } from '../src/sim/types';
import { massesForView } from '../src/render/architecture';
import { BuildingOutline } from '../src/render/buildingOutline';
import { BuildingPickBounds } from '../src/render/buildingPickBounds';
import { CityLandscape } from '../src/render/cityLandscape';
import {
  bulkheadGeometry,
  chimneyGeometry,
  domeGeometry,
  sawtoothGeometry,
  skylightGeometry,
  spireGeometry,
  waterTankGeometry,
} from '../src/render/geometry';
import { BELFRY, churchBelfryLayout } from '../src/render/ornamentLayout';
import { InstancePool } from '../src/render/pool';
import { lotFacing, profileFor, profileForLot } from '../src/render/profile';
import { buildSceneBuildings, refreshSceneBuildings, type SceneBuildingsHost } from '../src/render/scene/sceneBuildings';
import { TaggedViews } from '../src/render/taggedView';
import { TextureOwner } from '../src/render/textureOwnership';
import { cityTextures, FACADE_PALETTES } from '../src/render/textures';

function makeChurchBuilding(id = 404): Building {
  const t = BUILDING_BY_ID.church;
  return {
    id,
    typeId: t.id,
    cls: t.cls,
    state: 'trading',
    lotId: id,
    blockId: 0,
    ownerGangId: null,
    managerId: null,
    ownerPersonId: null,
    protection: null,
    frontId: null,
    hidesId: null,
    stock: { liquor: 0, stolen: 0, counterfeit: 0 },
    lastProfit: 0,
    repairCost: 0,
    cover: 0,
    fbiSuspicion: 0,
    discovered: true,
    knowledge: {},
    guardIds: [],
    isHQ: false,
  };
}

function extractPixels(tex: THREE.Texture): { data: Uint8Array | Uint8ClampedArray; width: number; height: number } | null {
  const img = tex.image as { data?: Uint8Array | Uint8ClampedArray; width?: number; height?: number } | undefined;
  if (img?.data && img.width && img.height) {
    return { data: img.data, width: img.width, height: img.height };
  }
  if (typeof HTMLCanvasElement !== 'undefined' && img instanceof HTMLCanvasElement) {
    const ctx = img.getContext('2d');
    if (ctx) return { data: ctx.getImageData(0, 0, img.width, img.height).data, width: img.width, height: img.height };
  }
  return null;
}

function createRealBuildingsHost(world: WorldState): SceneBuildingsHost {
  const ownedTextures = new TextureOwner();
  const tex = cityTextures();
  const facadeMats = tex.facades.map(
    (f) =>
      new THREE.MeshStandardMaterial({
        map: ownedTextures.clone(f.map),
        bumpMap: ownedTextures.clone(f.bump),
        roughnessMap: ownedTextures.clone(f.roughness),
        emissiveMap: ownedTextures.clone(f.lights),
      }),
  );
  const shopMat = new THREE.MeshStandardMaterial({
    map: ownedTextures.clone(tex.storefront.map),
    emissiveMap: ownedTextures.clone(tex.storefront.lights),
  });
  const host = {
    world,
    scene: new THREE.Scene(),
    tex,
    ownedTextures,
    facadeMats,
    shopMat,
    glowMat: new THREE.MeshBasicMaterial(),
    roofMat: new THREE.MeshStandardMaterial(),
    plinthMat: new THREE.MeshStandardMaterial(),
    signMat: new THREE.MeshStandardMaterial(),
    awnMat: new THREE.MeshStandardMaterial(),
    sawMat: new THREE.MeshStandardMaterial(),
    ground: new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000), new THREE.MeshBasicMaterial()),
    wallPools: [],
    cutawayWalls: [],
    furniture: new Map(),
    shopPools: {},
    shopMats: {},
    deliveredStorefronts: new Set<string>(),
    decor: [],
    buildingIds: [],
    roomCache: [],
    furnishedAt: new THREE.Vector3(Infinity, 0, Infinity),
    furnishedRadius: 0,
    streetFurniture: [],
    furnitureAt: new THREE.Vector3(Infinity, 0, Infinity),
    furnitureReach: 0,
    furnitureTagged: '',
    furnishMatrix: new THREE.Matrix4(),
    furnishColor: new THREE.Color(),
    footprints: new Map(),
    buildingPickBounds: new BuildingPickBounds(),
    buildingOutline: new BuildingOutline(),
    selectedBuildingId: null,
    overlays: [],
    overlayGang: null,
    overlayTeamBlocks: [],
    planningAvailable: new Set<number>(),
    planningSelected: new Set<number>(),
    planningCrimes: new Set<number>(),
    planningBlue: new THREE.Color('#22c7ba'),
    planningRed: new THREE.Color('#ff3b9d'),
    planningYellow: new THREE.Color('#e4b422'),
    hiddenRoofs: false,
    buildingsRemoved: false,
    buildingsDirty: true,
    makingBuildingView: false,
    foregroundCutaways: new Set<number>(),
    target: new THREE.Vector3(),
    zoom: 1.5,
    width: 1280,
    height: 720,
    tagged: new TaggedViews(),
    dummy: new THREE.Object3D(),
    colorScratch: new THREE.Color(),
    tintScratch: new THREE.Color(),
    uvScratch: new THREE.Vector4(),
    clearBuildingViews: () => {},
    roomPools: () => [],
    groundReach: () => 500,
  } as unknown as SceneBuildingsHost;

  buildSceneBuildings(host);
  return host;
}

function disposeRealBuildingsHost(host: SceneBuildingsHost): void {
  for (const pool of [...host.wallPools, ...host.cutawayWalls, ...host.decor, host.picks, host.sightProxies]) {
    if (!pool) continue;
    pool.mesh.geometry.dispose();
    const mats = Array.isArray(pool.mesh.material) ? pool.mesh.material : [pool.mesh.material];
    for (const m of mats) m.dispose();
  }
  host.buildingOutline?.dispose();
  host.ownedTextures.dispose();
}

describe('1930s Neo-Gothic church architecture, churchyard landscaping & rooftop prop textures', () => {
  it('authors a 5-mass cruciform Neo-Gothic church preserving [nave, tower] belfry contracts and stained-glass rose facade', () => {
    const type = BUILDING_BY_ID.church;
    const b = makeChurchBuilding(5165);
    const p = profileFor(b, type);

    expect(p.roof).toBe('gable');
    expect(p.spire).toBe(true);
    expect(p.columns).toBe(2);
    expect(p.pediment).toBe(true);
    expect(p.masses.length).toBeGreaterThanOrEqual(4);

    const [nave, tower, transept, narthex, chancel] = massesForView(p, false, false).masses;
    expect(tower.w).toBeLessThan(nave.w);
    expect(tower.dz - tower.d / 2).toBeCloseTo(nave.dz - nave.d / 2, 4);
    expect(transept.w).toBeGreaterThan(nave.w * 1.3);
    expect(narthex.dz + narthex.d / 2).toBeGreaterThan(nave.dz + nave.d / 2);
    expect(chancel.dz - chancel.d / 2).toBeCloseTo(-p.depth / 2, 4);

    const layout = churchBelfryLayout(tower);
    expect(layout.top).toBeGreaterThan((nave.h + p.roofHeight) * 1.8);
    expect(layout.top).toBeLessThan((nave.h + p.roofHeight) * 2.2);
    expect(BELFRY.baseWidth * layout.scaleXZ).toBeLessThan(tower.w);

    // Also verify fitted lot massing on a real church parcel (21m x 36m)
    const lot: Lot = {
      id: 901,
      blockId: 12,
      index: 0,
      center: { x: 120, y: 160 },
      bounds: { x: 109.5, y: 142, w: 21, h: 36 },
      buildingId: b.id,
    };
    const fitted = profileForLot(b, type, lot, 'south', { district: 'civic' });
    expect(fitted.masses.length).toBeGreaterThanOrEqual(4);
    expect(fitted.roofHeight).toBeGreaterThanOrEqual(3.6);
    const [fNave, fTower, fTransept, fNarthex] = fitted.masses;
    expect(fTransept.w).toBeGreaterThan(fNave.w * 1.3);
    expect(fNarthex.dz + fNarthex.d / 2).toBeGreaterThan(fNave.dz + fNave.d / 2);
    const fittedLayout = churchBelfryLayout(fTower);
    expect(fittedLayout.top).toBeGreaterThan((fNave.h + fitted.roofHeight) * 1.8);
    expect(fittedLayout.top).toBeLessThan((fNave.h + fitted.roofHeight) * 2.2);

    // Verify charcoal-weathered limestone church palette & jewel-toned stained glass + rose window night lights
    expect(FACADE_PALETTES[5].name).toBe('church');
    expect(FACADE_PALETTES[5].wall).toBe('#8c887f');
    const churchFacade = cityTextures().facades[5];
    const litPx = extractPixels(churchFacade.lights);
    expect(litPx).not.toBeNull();
    if (litPx) {
      let roseGlowPixels = 0;
      let lancetGlowPixels = 0;
      const sx = litPx.width / 512;
      const sy = litPx.height / 512;
      for (let y = Math.floor(66 * sy); y < Math.ceil(178 * sy); y++) {
        for (let x = Math.floor(200 * sx); x < Math.ceil(312 * sx); x++) {
          const idx = (y * litPx.width + x) * 4;
          if (litPx.data[idx] + litPx.data[idx + 1] + litPx.data[idx + 2] > 80) roseGlowPixels++;
        }
      }
      for (let y = Math.floor(310 * sy); y < Math.ceil(460 * sy); y++) {
        for (let x = Math.floor(35 * sx); x < Math.ceil(475 * sx); x++) {
          const idx = (y * litPx.width + x) * 4;
          if (litPx.data[idx] + litPx.data[idx + 1] + litPx.data[idx + 2] > 80) lancetGlowPixels++;
        }
      }
      expect(roseGlowPixels).toBeGreaterThan(20);
      expect(lancetGlowPixels).toBeGreaterThan(80);
    }
  });

  it('maps finite non-degenerate UVs onto all 7 rooftop prop geometries and binds TextureOwner map/bumpMap/roughnessMap', () => {
    const propGeometries: [string, THREE.BufferGeometry][] = [
      ['waterTank', waterTankGeometry()],
      ['skylight', skylightGeometry()],
      ['chimney', chimneyGeometry()],
      ['spire', spireGeometry()],
      ['dome', domeGeometry()],
      ['sawtooth', sawtoothGeometry()],
      ['bulkhead', bulkheadGeometry()],
    ];

    for (const [label, geo] of propGeometries) {
      const uv = geo.getAttribute('uv');
      expect(uv, `${label} uv attribute`).toBeDefined();
      expect(uv.count, `${label} uv count`).toBe(geo.getAttribute('position').count);
      let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
      for (let i = 0; i < uv.count; i++) {
        const u = uv.getX(i), v = uv.getY(i);
        expect(Number.isFinite(u), `${label} finite u`).toBe(true);
        expect(Number.isFinite(v), `${label} finite v`).toBe(true);
        expect(u, `${label} u >= 0`).toBeGreaterThanOrEqual(0);
        expect(u, `${label} u <= 1`).toBeLessThanOrEqual(1);
        expect(v, `${label} v >= 0`).toBeGreaterThanOrEqual(0);
        expect(v, `${label} v <= 1`).toBeLessThanOrEqual(1);
        minU = Math.min(minU, u); maxU = Math.max(maxU, u);
        minV = Math.min(minV, v); maxV = Math.max(maxV, v);
      }
      expect(maxU - minU, `${label} non-degenerate U span`).toBeGreaterThan(0.2);
      expect(maxV - minV, `${label} non-degenerate V span`).toBeGreaterThan(0.2);
      geo.dispose();
    }

    const world = new Sim({ ...defaultGameOptions(), citySize: 10, seed: 404 }).world;
    const host = createRealBuildingsHost(world);
    refreshSceneBuildings(host);

    const shared = cityTextures();
    const sharedUuids = new Set([
      shared.rooftopProps.map.uuid,
      shared.rooftopProps.bump.uuid,
      shared.rooftopProps.roughness.uuid,
      shared.rooftopProps.lights.uuid,
      shared.bulkhead.map.uuid,
      shared.bulkhead.bump.uuid,
      shared.bulkhead.roughness.uuid,
    ]);

    const poolsToVerify: [string, InstancePool | undefined, boolean][] = [
      ['tanks', host.tanks, false],
      ['skylights', host.skylights, true],
      ['chimneys', host.chimneys, false],
      ['bulkheads', host.bulkheads, false],
      ['spires', host.spires, false],
      ['domes', host.domes, false],
      ['sawteeth', host.sawteeth, true],
    ];

    const trackedDisposals: string[] = [];
    for (const [name, pool, expectEmissive] of poolsToVerify) {
      expect(pool, `${name} pool`).toBeDefined();
      const mat = pool!.mesh.material as THREE.MeshStandardMaterial;
      expect(mat.map, `${name} map`).toBeInstanceOf(THREE.Texture);
      expect(mat.bumpMap, `${name} bumpMap`).toBeInstanceOf(THREE.Texture);
      expect(mat.roughnessMap, `${name} roughnessMap`).toBeInstanceOf(THREE.Texture);
      if (expectEmissive) expect(mat.emissiveMap, `${name} emissiveMap`).toBeInstanceOf(THREE.Texture);

      for (const t of [mat.map!, mat.bumpMap!, mat.roughnessMap!, ...(mat.emissiveMap ? [mat.emissiveMap] : [])]) {
        expect(sharedUuids.has(t.uuid), `${name} clones texture instead of sharing raw template`).toBe(false);
        t.addEventListener('dispose', () => trackedDisposals.push(`${name}:${t.uuid}`));
      }
    }

    let sharedDisposed = false;
    const onSharedDispose = () => { sharedDisposed = true; };
    shared.rooftopProps.map.addEventListener('dispose', onSharedDispose);
    shared.bulkhead.map.addEventListener('dispose', onSharedDispose);

    disposeRealBuildingsHost(host);

    expect(trackedDisposals.length).toBeGreaterThanOrEqual(15);
    expect(sharedDisposed).toBe(false);
    shared.rooftopProps.map.removeEventListener('dispose', onSharedDispose);
    shared.bulkhead.map.removeEventListener('dispose', onSharedDispose);
  });

  it('landscapes church civic blocks with trimmed outer lawns, stone walkways, iron perimeter fences & >= 3.2m clearance', () => {
    const world = new Sim({ ...defaultGameOptions(), citySize: 10, seed: 404 }).world;
    let churchBuilding = Object.values(world.buildings).find((b) => b.typeId === 'church');
    if (!churchBuilding) {
      // Deterministically convert a civic landmark block to a church if a small seed omitted one
      const civicBlock = activeBlocks(world).find((b) => b.layout?.use === 'civic')!;
      const lot = world.lots[civicBlock.lotIds[0]];
      const bld = world.buildings[lot.buildingId];
      bld.typeId = 'church';
      bld.cls = BUILDING_BY_ID.church.cls;
      churchBuilding = bld;
    }

    const churchBlock = world.blocks[churchBuilding.blockId];
    const churchLot = world.lots[churchBuilding.lotId];
    const rect = blockRect(churchBlock);
    const facing = lotFacing(churchLot, churchBlock.center, churchBuilding.id);
    const prof = profileForLot(churchBuilding, BUILDING_BY_ID.church, churchLot, facing);
    const turned = facing === 'east' || facing === 'west';
    const halfX = (turned ? prof.depth : prof.width) / 2;
    const halfZ = (turned ? prof.width : prof.depth) / 2;
    const env = {
      x0: Math.min(churchLot.bounds ? churchLot.bounds.x : Infinity, churchLot.center.x - halfX),
      z0: Math.min(churchLot.bounds ? churchLot.bounds.y : Infinity, churchLot.center.y - halfZ),
      x1: Math.max(churchLot.bounds ? churchLot.bounds.x + churchLot.bounds.w : -Infinity, churchLot.center.x + halfX),
      z1: Math.max(churchLot.bounds ? churchLot.bounds.y + churchLot.bounds.h : -Infinity, churchLot.center.y + halfZ),
    };

    const landscape = new CityLandscape(world, false);
    const inBlock = (x: number, z: number) =>
      x >= rect.x - 0.1 && x <= rect.x + rect.w + 0.1 && z >= rect.y - 0.1 && z <= rect.y + rect.h + 0.1;
    const clearOutsideChurch = (x: number, z: number) =>
      Math.max(env.x0 - x, x - env.x1, env.z0 - z, z - env.z1);

    // 1. Every tree on the church block must sit strictly >= 3.8m clear outside lot.bounds / church walls
    const churchTrees = landscape.trees.filter((t) => inBlock(t.x, t.z));
    expect(churchTrees.length).toBeGreaterThan(0);
    for (const tree of churchTrees) {
      expect(clearOutsideChurch(tree.x, tree.z)).toBeGreaterThanOrEqual(3.8);
    }

    // 2. Churchyard dark-emerald lawn meshes (0x3e5c3e) must exist on the church block and never intrude within 3.2m of church walls
    let churchyardLawnVertices = 0;
    let churchyardIronVertices = 0;
    for (const child of landscape.group.children) {
      if (!(child instanceof THREE.Mesh)) continue;
      const mat = child.material as THREE.MeshStandardMaterial;
      if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
      const hex = mat.color.getHex();
      const pos = child.geometry.getAttribute('position');
      if (hex === 0x3e5c3e) {
        for (let i = 0; i < pos.count; i++) {
          const x = pos.getX(i), z = pos.getZ(i);
          if (!inBlock(x, z)) continue;
          churchyardLawnVertices++;
          expect(clearOutsideChurch(x, z)).toBeGreaterThanOrEqual(3.2);
        }
      } else if (hex === 0x414c43 && pos) {
        for (let i = 0; i < pos.count; i++) {
          const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
          if (!inBlock(x, z) || y > 2.0) continue;
          churchyardIronVertices++;
          expect(clearOutsideChurch(x, z)).toBeGreaterThanOrEqual(3.2);
        }
      }
    }

    expect(churchyardLawnVertices).toBeGreaterThan(0);
    expect(churchyardIronVertices).toBeGreaterThan(0);
    landscape.dispose();
  });
});
