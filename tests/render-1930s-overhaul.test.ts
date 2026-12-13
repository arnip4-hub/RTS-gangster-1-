import './building-outline.suite';
import './building-variety.suite';
import './landmark-dressing.suite';
import './render-ground-base.suite';
import './render-interior-fixtures.suite';
import './storefront-material.suite';
import './street-building.suite';
import './texture-quality.suite';
import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { defaultGameOptions } from '../src/app/newGame';
import { parapetWallsFor } from '../src/render/architecture';
import { BuildingPickBounds } from '../src/render/buildingPickBounds';
import { CityLandscape } from '../src/render/cityLandscape';
import { closedFrontMaterial } from '../src/render/closedFront';
import { FireDamageDecor } from '../src/render/fireDamageDecor';
import {
  awningGeometry,
  awningStripeGeometry,
  bulkheadGeometry,
  chimneyGeometry,
  columnGeometry,
  domeGeometry,
  fireEscapeGeometry,
  pedimentGeometry,
  sawtoothGeometry,
  slabGeometry,
  spireGeometry,
  steppedMarqueeGeometry,
  verticalBladeSignGeometry,
  wallShellGeometry,
  waterTankGeometry,
} from '../src/render/geometry';
import { InstancePool } from '../src/render/pool';
import { FREIGHT_BUILDINGS, lotFacing, profileFor, profileForLot } from '../src/render/profile';
import { rubbleGeometry } from '../src/render/rubble';
import {
  buildSceneBuildings,
  computeBuildingSignature,
  refreshSceneBuildings,
  trimTintFor,
  type SceneBuildingsHost,
} from '../src/render/scene/sceneBuildings';
import { TaggedViews } from '../src/render/taggedView';
import { TextureOwner } from '../src/render/textureOwnership';
import { cityTextures, FACADE_PALETTES } from '../src/render/textures';
import { STOREY_H } from '../src/render/util';
import { campaignMinute } from '../src/sim/calendar';
import { activeBlocks, blockRect } from '../src/sim/cityLayout';
import { BUILDING_BY_ID } from '../src/sim/data/buildings';
import { buildingList } from '../src/sim/entityLists';
import { Sim } from '../src/sim/sim';
import type { Building, Lot, WorldState } from '../src/sim/types';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

function makeDummyBuilding(typeId: string, id = 101): Building {
  const def = BUILDING_BY_ID[typeId];
  return {
    id,
    typeId,
    cls: def.cls,
    state: 'trading',
    lotId: 0,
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

function extractPixelBytes(tex: THREE.Texture): Uint8Array | Uint8ClampedArray | null {
  const img = tex.image as { data?: Uint8Array | Uint8ClampedArray; width?: number; height?: number } | undefined;
  if (img?.data) return img.data;
  if (typeof HTMLCanvasElement !== 'undefined' && img instanceof HTMLCanvasElement) {
    const ctx = img.getContext('2d');
    if (ctx) return ctx.getImageData(0, 0, img.width, img.height).data;
  }
  return null;
}

function makeSceneBuildingsHost(world: WorldState) {
  const owner = new TextureOwner();
  const tex = cityTextures();
  const pool = (geo: THREE.BufferGeometry = slabGeometry(), cap = 2048, color = true, uv = false) =>
    new InstancePool(geo, new THREE.MeshBasicMaterial(), cap, { color, uv });

  const wallPools = Array.from({ length: 20 }, () => pool(wallShellGeometry(), 1024, true, true));
  const cutawayWalls = Array.from({ length: 20 }, () => pool(wallShellGeometry(true), 512, true, true));
  const fireDamageDecor = new FireDamageDecor(owner, 512);

  const poolEntries = {
    rubble: pool(rubbleGeometry(true), 4096),
    interiorRooms: pool(),
    interiorWorks: pool(),
    interiorMachines: pool(),
    interiorStorage: pool(),
    entryDoors: pool(),
    cutawayDoors: pool(),
    gableRoofs: pool(),
    hipRoofs: pool(),
    mansardRoofs: pool(),
    cornice: pool(slabGeometry(), 12000),
    shopBase: pool(slabGeometry(), 1024, true, true),
    closedFronts: new InstancePool(slabGeometry(), closedFrontMaterial(owner), 512, {}),
    plinthBase: pool(slabGeometry(), 1024, true, true),
    signs: pool(slabGeometry(), 1024, false, true),
    banners: pool(),
    awnings: pool(awningGeometry(), 1024, true),
    awningStripes: pool(awningStripeGeometry(), 1024, false),
    marquees: pool(steppedMarqueeGeometry(), 512, true),
    bladeSigns: pool(verticalBladeSignGeometry(), 1024, true, true),
    pilasters: pool(slabGeometry(), 2048, true),
    stoops: pool(slabGeometry(), 512, true),
    skylights: pool(slabGeometry(), 1024, true),
    fireEscapes: pool(fireEscapeGeometry(), 1024, false),
    sawteeth: pool(sawtoothGeometry(), 512, false),
    smokestacks: pool(slabGeometry(), 256, false),
    industrialSilos: pool(slabGeometry(), 256, false),
    loadingCanopies: pool(slabGeometry(), 256, false),
    tanks: pool(waterTankGeometry(), 1024, false),
    dockCranes: pool(slabGeometry(), 32, false),
    trainSheds: pool(slabGeometry(), 32, false),
    stationClocks: pool(slabGeometry(), 32, false),
    chimneys: pool(chimneyGeometry(), 1536, false),
    bulkheads: pool(bulkheadGeometry(), 1024, false),
    columns: pool(columnGeometry(), 512, true),
    pediments: pool(pedimentGeometry(), 256, true),
    spires: pool(spireGeometry(), 64, true),
    domes: pool(domeGeometry(), 64, true),
    picks: pool(slabGeometry(), 1024, false),
    sightProxies: pool(slabGeometry(), 1024, false),
  };

  const decor: InstancePool[] = [...Object.values(poolEntries), ...fireDamageDecor.pools];
  const host = {
    world,
    scene: new THREE.Scene(),
    tex,
    ownedTextures: owner,
    ground: new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000), new THREE.MeshBasicMaterial()),
    wallPools,
    cutawayWalls,
    ...poolEntries,
    fireDamageDecor,
    decor,
    shopPools: {},
    shopMats: {},
    deliveredStorefronts: new Set<string>(),
    buildingIds: [] as number[],
    selectedBuildingId: null,
    footprints: new Map(),
    buildingPickBounds: new BuildingPickBounds(),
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
    target: new THREE.Vector3(400, 0, 400),
    zoom: 1.4,
    width: 1280,
    height: 720,
    tagged: new TaggedViews(),
    dummy: new THREE.Object3D(),
    colorScratch: new THREE.Color(),
    tintScratch: new THREE.Color(),
    uvScratch: new THREE.Vector4(),
    clearBuildingViews() {},
    roomPools: () => [] as InstancePool[],
    groundReach: () => 500,
  } as unknown as SceneBuildingsHost;

  cleanup.push(() => {
    owner.dispose();
    for (const p of [...wallPools, ...cutawayWalls, ...decor]) p.dispose();
    host.ground.geometry.dispose();
    (host.ground.material as THREE.Material).dispose();
  });

  return host;
}

describe('1930s Prohibition Metropolis Architecture, 20-Palette Library & Battle-Damage Overhaul', () => {
  it('gives school & newspaper bespoke multi-mass flat-roofed 1930s profiles and eliminates grass/tree clipping on civic blocks', () => {
    const civicLot: Lot = {
      id: 1,
      blockId: 0,
      index: 4,
      center: { x: 100, y: 100 },
      bounds: { x: 83, y: 83, w: 34, h: 34 },
      footprint: { w: 34, h: 34 },
      buildingId: 1,
    };

    const schoolB = makeDummyBuilding('school', 301);
    const schoolProf = profileForLot(schoolB, BUILDING_BY_ID.school, civicLot, 'south', { district: 'civic' });
    expect(schoolProf.roof).toBe('flat');
    expect(schoolProf.masses.length).toBeGreaterThanOrEqual(3);
    expect(schoolProf.columns).toBe(4);
    expect(schoolProf.pediment).toBe(true);
    expect(schoolProf.height).toBeGreaterThanOrEqual(STOREY_H * 3);

    const newsB = makeDummyBuilding('newspaper', 302);
    const newsProf = profileForLot(newsB, BUILDING_BY_ID.newspaper, civicLot, 'south', { district: 'downtown' });
    expect(newsProf.roof).toBe('flat');
    expect(newsProf.masses.length).toBeGreaterThanOrEqual(3);
    expect(newsProf.height).toBeGreaterThanOrEqual(STOREY_H * 5);
    expect(newsProf.masses[newsProf.masses.length - 1].y).toBeGreaterThan(0);

    // Verify CityLandscape civic paving & tree clearance across a full world
    const world = new Sim({ ...defaultGameOptions(), seed: 1931, citySize: 12 }).world;
    // Ensure at least one civic block hosts a newspaper and one hosts a school
    const civicBlocks = activeBlocks(world).filter(b => b.layout?.use === 'civic');
    expect(civicBlocks.length).toBeGreaterThan(0);
    if (civicBlocks[0]) {
      const lotId = civicBlocks[0].lotIds[0];
      const lot = lotId != null ? world.lots[lotId] : undefined;
      const b = lot ? world.buildings[lot.buildingId] : undefined;
      if (b) {
        b.typeId = 'newspaper';
        b.cls = BUILDING_BY_ID.newspaper.cls;
      }
    }

    const landscape = new CityLandscape(world, false);
    cleanup.push(() => landscape.dispose());

    for (const blk of civicBlocks) {
      const r = blockRect(blk);
      const blockTrees = landscape.trees.filter(
        t => t.x >= r.x && t.x <= r.x + r.w && t.z >= r.y && t.z <= r.y + r.h,
      );
      const hasNewspaper = blk.lotIds
        .map(id => world.lots[id])
        .some(l => l && world.buildings[l.buildingId]?.typeId === 'newspaper');
      if (hasNewspaper) {
        expect(blockTrees).toHaveLength(0);
      } else {
        for (const tree of blockTrees) {
          for (const lid of blk.lotIds) {
            const lot = world.lots[lid];
            const b = lot ? world.buildings[lot.buildingId] : undefined;
            if (!lot || !b || b.cls === 'empty' || b.state === 'destroyed') continue;
            const facing = lotFacing(lot, blk.center, b.id);
            const prof = profileForLot(b, BUILDING_BY_ID[b.typeId], lot, facing, { district: blk.district });
            const clearX = Math.abs(tree.x - lot.center.x) - prof.width * 0.5;
            const clearZ = Math.abs(tree.z - lot.center.y) - prof.depth * 0.5;
            expect(Math.max(clearX, clearZ)).toBeGreaterThanOrEqual(2.75);
          }
        }
      }
    }

    // Verify grass meshes (material index 0) never cover civic blocks
    const grassMesh = landscape.group.children.find(
      c => c instanceof THREE.Mesh && (c.material as THREE.MeshStandardMaterial).color.getHex() === 0x5c7246,
    ) as THREE.Mesh | undefined;
    if (grassMesh) {
      const pos = grassMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (const blk of civicBlocks) {
        const r = blockRect(blk);
        for (let i = 0; i < pos.count; i++) {
          const vx = pos.getX(i);
          const vz = pos.getZ(i);
          const insideCivic = vx > r.x + 1 && vx < r.x + r.w - 1 && vz > r.y + 1 && vz < r.y + r.h - 1;
          expect(insideCivic).toBe(false);
        }
      }
    }
  });

  it('enforces dense 3-6 storey 1930s heights (>=80% commercial >=3 storeys, 100% tenement 4-6 storeys), 100% flat urban roofs, and dark textured trim', () => {
    const sampleIds = Array.from({ length: 20 }, (_, idx) => 101 + idx * 37);
    let commercialTotal = 0;
    let commercialThreePlus = 0;

    for (const def of Object.values(BUILDING_BY_ID)) {
      for (const id of sampleIds) {
        const b = makeDummyBuilding(def.id, id);
        const p = profileFor(b, def);

        if (def.cls === 'commercial') {
          commercialTotal++;
          if (p.height >= STOREY_H * 2.95) commercialThreePlus++;
          expect(p.height, `${def.id} height`).toBeGreaterThanOrEqual(STOREY_H * 2 - 0.01);
          expect(p.roof, `${def.id} roof`).toBe('flat');
        }
        if (def.cls === 'tenement') {
          expect(p.height, `${def.id} height`).toBeGreaterThanOrEqual(STOREY_H * 3.95);
          expect(p.height, `${def.id} max height`).toBeLessThanOrEqual(STOREY_H * 6.05);
          expect(p.roof, `${def.id} roof`).toBe('flat');
        }
        if (def.cls === 'residential') {
          expect(p.height, `${def.id} residential height`).toBeGreaterThanOrEqual(STOREY_H * 2.95);
          expect(p.roof, `${def.id} residential roof`).toBe('flat');
        }
        if (FREIGHT_BUILDINGS.has(def.id)) {
          expect(p.height, `${def.id} freight height`).toBeGreaterThanOrEqual(5.4 - 0.01);
          expect(p.roof, `${def.id} freight roof`).toBe('flat');
        }
        if (def.id === 'church') {
          expect(p.roof).toBe('gable');
        } else if (def.cls === 'municipal' || def.cls === 'charity' || def.cls === 'industrial') {
          expect(p.roof, `${def.id} roof`).toBe('flat');
        }
      }
    }

    expect(commercialThreePlus / Math.max(1, commercialTotal)).toBeGreaterThanOrEqual(0.8);

    // Narrow lot slenderness cap
    const narrowLot: Lot = {
      id: 2,
      blockId: 0,
      index: 1,
      center: { x: 50, y: 50 },
      footprint: { w: 7.2, h: 16.0 },
      buildingId: 2,
    };
    const narrowTenement = makeDummyBuilding('tenementPoor', 777);
    const narrowProf = profileForLot(narrowTenement, BUILDING_BY_ID.tenementPoor, narrowLot, 'south', {
      district: 'residential',
    });
    expect(narrowProf.height).toBeLessThanOrEqual(7.2 * 2.15 + 0.05);

    // Low, tight 1998-style parapet segments stay tightly aligned around mass perimeter
    const segs = parapetWallsFor({ dx: 0, dz: 0, w: 12, d: 14, h: 10 }, true);
    expect(segs.length).toBeGreaterThanOrEqual(9);
    expect(segs.some(s => s.coping)).toBe(true);
    expect(segs.some(s => !s.coping)).toBe(true);
    for (const s of segs) {
      expect(Math.abs(s.dx) + s.w / 2).toBeLessThanOrEqual(6.05);
      expect(Math.abs(s.dz) + s.d / 2).toBeLessThanOrEqual(7.05);
      expect(s.bottom).toBeGreaterThanOrEqual(9.95);
    }

    // Verify real buildSceneBuildings cornice material binds a non-null texture map and brick copings stay dark (< 0.36 sRGB luma)
    const builtOwner = new TextureOwner();
    const builtTex = cityTextures();
    const builtScene = new THREE.Scene();
    const builtHost = {
      world: { buildings: {}, gridW: 4, gridH: 4 } as unknown as WorldState,
      scene: builtScene,
      tex: builtTex,
      ownedTextures: builtOwner,
      facadeMats: builtTex.facades.map(f => new THREE.MeshStandardMaterial({ map: builtOwner.clone(f.map) })),
      shopMat: new THREE.MeshStandardMaterial({ map: builtOwner.clone(builtTex.storefront.map) }),
      wallPools: [] as InstancePool[],
      cutawayWalls: [] as InstancePool[],
      furniture: new Map(),
      shopPools: {},
      shopMats: {},
      decor: [] as InstancePool[],
      roomPools(): InstancePool[] {
        return [builtHost.cutawayCaps, builtHost.cutawayLinings, ...(builtHost.furniture?.values() ?? [])].filter(Boolean);
      },
    } as unknown as SceneBuildingsHost;
    buildSceneBuildings(builtHost);
    cleanup.push(() => {
      builtOwner.dispose();
      for (const p of [...builtHost.wallPools, ...builtHost.cutawayWalls, ...builtHost.decor, ...builtHost.roomPools()]) {
        p?.dispose();
      }
      for (const m of builtHost.facadeMats) m.dispose();
      builtHost.shopMat.dispose();
    });

    const corniceMat = builtHost.cornice.mesh.material as THREE.MeshStandardMaterial;
    expect(corniceMat.map).toBeInstanceOf(THREE.Texture);
    expect(corniceMat.roughness).toBeGreaterThanOrEqual(0.95);

    const wallCol = new THREE.Color(1, 1, 1);
    const outCol = new THREE.Color();
    const srgb = { r: 0, g: 0, b: 0 };
    for (const brickFacade of [0, 1, 2, 4, 8, 12, 13, 15, 17, 19]) {
      for (const bId of [11, 84, 209, 513]) {
        trimTintFor(brickFacade, 'commercial', true, bId, wallCol, outCol);
        outCol.getRGB(srgb, THREE.SRGBColorSpace);
        const luma = 0.2126 * srgb.r + 0.7152 * srgb.g + 0.0722 * srgb.b;
        expect(luma, `brick facade ${brickFacade} coping sRGB luminance`).toBeLessThan(0.36);
      }
    }

    // Also verify actual refreshSceneBuildings cornice instance colours on brick tenements stay < 0.36 sRGB luminance
    const trimWorld = new Sim({ ...defaultGameOptions(), seed: 1936, citySize: 8 }).world;
    const trimHost = makeSceneBuildingsHost(trimWorld);
    for (const b of buildingList(trimWorld)) {
      b.typeId = 'tenementPoor';
      b.cls = 'tenement';
      b.state = 'trading';
      b.ownerGangId = null;
    }
    refreshSceneBuildings(trimHost);
    expect(trimHost.cornice.count).toBeGreaterThan(20);
    const instCol = new THREE.Color();
    for (let i = 0; i < trimHost.cornice.count; i++) {
      trimHost.cornice.mesh.getColorAt(i, instCol);
      instCol.getRGB(srgb, THREE.SRGBColorSpace);
      const luma = 0.2126 * srgb.r + 0.7152 * srgb.g + 0.0722 * srgb.b;
      expect(luma).toBeLessThan(0.36);
    }

    // 3D marquee & vertical blade sign geometries have valid attributes and UVs
    const marquee = steppedMarqueeGeometry();
    const blade = verticalBladeSignGeometry();
    cleanup.push(() => {
      marquee.dispose();
      blade.dispose();
    });
    marquee.computeBoundingBox();
    blade.computeBoundingBox();
    expect(marquee.boundingBox!.max.z).toBeGreaterThan(1.5);
    expect(blade.boundingBox!.max.y - blade.boundingBox!.min.y).toBeGreaterThan(2.8);
    expect(blade.getAttribute('uv')).toBeTruthy();
  });

  it('provides all 20 distinct 1930s facade palettes without green moss and respects TextureOwner disposal', () => {
    expect(FACADE_PALETTES).toHaveLength(20);
    const tex = cityTextures();
    expect(tex.facades).toHaveLength(20);
    expect(tex.bladeSigns).toBeDefined();
    expect(tex.rubble).toBeDefined();

    for (let i = 0; i < 20; i++) {
      const f = tex.facades[i];
      expect(f.map).toBeInstanceOf(THREE.Texture);
      expect(f.lights).toBeInstanceOf(THREE.Texture);
      expect(f.bump).toBeInstanceOf(THREE.Texture);
      expect(f.roughness).toBeInstanceOf(THREE.Texture);
    }

    // Palette 6 (darkGranite) and Palette 11 (castIronLoft) must be distinct and free of green moss
    const bytes6 = extractPixelBytes(tex.facades[6].map);
    const bytes11 = extractPixelBytes(tex.facades[11].map);
    expect(bytes6).not.toBeNull();
    expect(bytes11).not.toBeNull();
    if (bytes6 && bytes11) {
      let diffSamples = 0;
      let mossyPixels6 = 0;
      const step = Math.max(4, Math.floor(bytes6.length / 4096) * 4);
      for (let i = 0; i < Math.min(bytes6.length, bytes11.length); i += step) {
        if (
          Math.abs(bytes6[i] - bytes11[i]) +
            Math.abs(bytes6[i + 1] - bytes11[i + 1]) +
            Math.abs(bytes6[i + 2] - bytes11[i + 2]) >
          12
        ) {
          diffSamples++;
        }
        const r = bytes6[i];
        const g = bytes6[i + 1];
        const b = bytes6[i + 2];
        if (g > r + 18 && g > b + 18) mossyPixels6++;
      }
      expect(diffSamples).toBeGreaterThan(20);
      expect(mossyPixels6).toBe(0);
    }

    // TextureOwner clones dispose cleanly without touching shared template
    const owner = new TextureOwner();
    let templateDisposed = false;
    const onTemplateDispose = () => {
      templateDisposed = true;
    };
    tex.facades[14].map.addEventListener('dispose', onTemplateDispose);
    const cloned = owner.clone(tex.facades[14].map);
    let cloneDisposed = false;
    cloned.addEventListener('dispose', () => {
      cloneDisposed = true;
    });
    owner.dispose();
    tex.facades[14].map.removeEventListener('dispose', onTemplateDispose);
    expect(cloneDisposed).toBe(true);
    expect(templateDisposed).toBe(false);
  });

  it('renders distinct drive-by bullet scars, bomb blast scorches, arson fire boarding, padlocking & ruin craters and updates signatures', () => {
    const world = new Sim({ ...defaultGameOptions(), seed: 1933, citySize: 10 }).world;
    const host = makeSceneBuildingsHost(world);

    const commercialTargets = buildingList(world).filter(
      b => b.cls === 'commercial' && b.state === 'trading' && world.lots[b.lotId] != null,
    );
    expect(commercialTargets.length).toBeGreaterThanOrEqual(4);
    const [bDriveBy, bBlast, bArson, bDestroyed] = commercialTargets;

    refreshSceneBuildings(host);
    const baseSig = computeBuildingSignature(host);
    expect(host.fireDamageDecor.pools.every(p => p.count === 0)).toBe(true);

    // 1. Active Tommy-gun Drive-By bullet scars & patch planks
    const nowMin = campaignMinute(world);
    bDriveBy.driveBySuppressedUntil = nowMin + 60;
    const driveBySig = computeBuildingSignature(host);
    expect(driveBySig).not.toBe(baseSig);
    refreshSceneBuildings(host);
    const [stainPool, boardsPool, railsPool, signsPool, ruinSlabsPool] = host.fireDamageDecor.pools;
    expect(stainPool.count).toBeGreaterThan(0);
    expect(boardsPool.count).toBeGreaterThan(0);

    // Expire drive-by suppression -> clears bullet decals cleanly
    bDriveBy.driveBySuppressedUntil = nowMin - 1;
    expect(computeBuildingSignature(host)).toBe(baseSig);
    refreshSceneBuildings(host);
    expect(stainPool.count).toBe(0);
    expect(boardsPool.count).toBe(0);

    // 2. Non-fire Bomb / Dynamite Blast damage
    bBlast.state = 'damaged';
    const blastSig = computeBuildingSignature(host);
    expect(blastSig).not.toBe(baseSig);
    refreshSceneBuildings(host);
    expect(stainPool.count).toBeGreaterThan(0);
    expect(boardsPool.count).toBeGreaterThan(0);
    expect(signsPool.count).toBeGreaterThan(0);

    // Repair blast damage -> clears decals cleanly
    bBlast.state = 'trading';
    refreshSceneBuildings(host);
    expect(stainPool.count).toBe(0);
    expect(signsPool.count).toBe(0);

    // 3. Arson / Fire damage stages ('scorched' -> 'repairing') & Prohibition padlocking
    bArson.fireWeek = world.week;
    bArson.state = 'damaged';
    bDriveBy.fbiClosedWeek = world.week;
    const fireSig = computeBuildingSignature(host);
    expect(fireSig).not.toBe(baseSig);
    refreshSceneBuildings(host);
    expect(stainPool.count).toBeGreaterThan(0);
    expect(boardsPool.count).toBeGreaterThan(0);
    expect(signsPool.count).toBeGreaterThan(0);
    expect(host.closedFronts.count).toBeGreaterThan(0);

    bArson.fireWeek = world.week - 1;
    bArson.repairCompleteWeek = world.week + 2;
    refreshSceneBuildings(host);
    expect(railsPool.count).toBeGreaterThan(0);

    // 4. Destroyed ruin crater scorch & textured rubble
    const rubbleBefore = host.rubble.count;
    bDestroyed.state = 'destroyed';
    const ruinSig = computeBuildingSignature(host);
    expect(ruinSig).not.toBe(fireSig);
    refreshSceneBuildings(host);
    expect(ruinSlabsPool.count).toBeGreaterThan(0);
    expect(host.rubble.count).toBeGreaterThan(rubbleBefore);
  });
});
