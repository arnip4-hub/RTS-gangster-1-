import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { newCampaignOptions } from '../src/app/newGame';
import { BuildingOutline } from '../src/render/buildingOutline';
import { BuildingPickBounds } from '../src/render/buildingPickBounds';
import { InstancePool } from '../src/render/pool';
import {
  churchArchetypeFor,
  departmentStoreArchetypeFor,
  newspaperArchetypeFor,
  policeArchetypeFor,
  profileFor,
  profileForLot,
  type BuildingArchetype,
} from '../src/render/profile';
import {
  buildSceneBuildings,
  refreshSceneBuildings,
  type SceneBuildingsHost,
} from '../src/render/scene/sceneBuildings';
import { TaggedViews } from '../src/render/taggedView';
import { TextureOwner } from '../src/render/textureOwnership';
import { cityTextures } from '../src/render/textures';
import { BUILDING_BY_ID } from '../src/sim/data/buildings';
import { buildingList } from '../src/sim/entityLists';
import { Sim } from '../src/sim/sim';
import type { Building, Lot, WorldState } from '../src/sim/types';
import { apartmentBlockLeader, CENTRE_LOT } from '../src/sim/world';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

function makeBuilding(typeId: string, id: number, blockId = id): Building {
  const def = BUILDING_BY_ID[typeId];
  return {
    id,
    typeId,
    cls: def.cls,
    state: 'trading',
    lotId: 0,
    blockId,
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

function makeFullBlockLot(blockId: number, buildingId: number): Lot {
  return {
    id: blockId,
    blockId,
    index: 0,
    center: { x: 100, y: 100 },
    bounds: { x: 83, y: 83, w: 34, h: 34 },
    footprint: { w: 34, h: 34 },
    buildingId,
  };
}

function makeBuiltHost(world: WorldState): SceneBuildingsHost {
  const owner = new TextureOwner();
  const tex = cityTextures();
  const facadeMats = tex.facades.map(f => new THREE.MeshStandardMaterial({ map: owner.clone(f.map) }));
  const churchMats = tex.churchFacades.map(f => new THREE.MeshStandardMaterial({ map: owner.clone(f.map) }));
  const shopMat = new THREE.MeshStandardMaterial({ map: owner.clone(tex.storefront.map) });
  const outline = new BuildingOutline();

  const host = {
    world,
    scene: new THREE.Scene(),
    tex,
    ownedTextures: owner,
    facadeMats,
    churchMats,
    shopMat,
    glowMat: new THREE.MeshBasicMaterial(),
    ground: new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000), new THREE.MeshBasicMaterial()),
    wallPools: [] as InstancePool[],
    cutawayWalls: [] as InstancePool[],
    churchWallPools: [] as InstancePool[],
    churchCutawayWalls: [] as InstancePool[],
    furniture: new Map(),
    roomCache: [],
    furnishedAt: new THREE.Vector3(Infinity, 0, Infinity),
    furnishedRadius: 0,
    streetFurniture: [],
    furnitureAt: new THREE.Vector3(Infinity, 0, Infinity),
    furnitureReach: 0,
    furnitureTagged: '',
    furnishMatrix: new THREE.Matrix4(),
    furnishColor: new THREE.Color(),
    shopPools: {},
    shopMats: {},
    deliveredStorefronts: new Set<string>(),
    decor: [] as InstancePool[],
    buildingIds: [] as number[],
    buildingOutline: outline,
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
    groundCutawayAll: false,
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
    roomPools(): InstancePool[] {
      return [host.cutawayCaps, host.cutawayLinings, ...(host.furniture?.values() ?? [])].filter(Boolean);
    },
    groundReach: () => 500,
  } as unknown as SceneBuildingsHost;

  buildSceneBuildings(host);

  cleanup.push(() => {
    outline.dispose();
    owner.dispose();
    for (const p of [
      ...host.wallPools,
      ...host.cutawayWalls,
      ...(host.churchWallPools ?? []),
      ...(host.churchCutawayWalls ?? []),
      ...host.decor,
      ...host.roomPools(),
      host.territoryLines,
    ]) {
      p?.dispose();
    }
    for (const m of [...facadeMats, ...churchMats]) m.dispose();
    shopMat.dispose();
    host.glowMat.dispose();
    host.ground.geometry.dispose();
    (host.ground.material as THREE.Material).dispose();
  });

  return host;
}

describe('Procedural 1930s Building Architecture Upgrade & GLB Building Rollback', () => {
  it('completely removes experimental building GLB loader & assets while keeping vehicle GLBs untouched', () => {
    const root = resolve(__dirname, '..');
    expect(existsSync(resolve(root, 'src/render/sculptGlbBuilding.ts'))).toBe(false);
    expect(existsSync(resolve(root, 'public/art/city/sculpt/buildings'))).toBe(false);

    // Vehicle GLB loader and vehicle assets remain untouched
    expect(existsSync(resolve(root, 'src/render/sculptGlbVehicle.ts'))).toBe(true);
    const vehicleGlbs = readdirSync(resolve(root, 'public/art/city/sculpt')).filter(f => f.endsWith('.glb'));
    expect(vehicleGlbs.length).toBeGreaterThanOrEqual(20);
  });

  it('keeps pure apartment blocks as 1 unified building entity without CENTRE_LOT backyard fragmentation', () => {
    const sim = new Sim({ ...newCampaignOptions(), seed: 1935 });
    const w = sim.world;
    const unifiedAptBlocks = w.blocks.filter(blk => {
      if (blk.lotIds.length !== 1) return false;
      const lot = w.lots[blk.lotIds[0]];
      const b = lot && w.buildings[lot.buildingId];
      return !!b && (b.cls === 'tenement' || b.cls === 'residential') && apartmentBlockLeader(w, blk)?.id === b.id;
    });
    expect(unifiedAptBlocks.length).toBeGreaterThan(20);

    for (const blk of unifiedAptBlocks) {
      expect(blk.lotIds).toHaveLength(1);
      const lot = w.lots[blk.lotIds[0]];
      expect(lot.index).not.toBe(CENTRE_LOT);
      const b = w.buildings[lot.buildingId];
      const prof = profileForLot(b, BUILDING_BY_ID[b.typeId], lot, 'south', { district: blk.district });
      expect(prof.archetype).toMatch(/^apt/);
      expect(prof.masses.length).toBeGreaterThanOrEqual(3);
      expect(prof.roof).toBe('flat');
    }

    // All 5 pure apartment archetypes are reachable deterministically across block IDs
    const seen = new Set<BuildingArchetype>();
    for (let blockId = 1; blockId <= 15; blockId++) {
      const b = makeBuilding('tenementPoor', 1000 + blockId, blockId);
      const lot = makeFullBlockLot(blockId, b.id);
      const p = profileForLot(b, BUILDING_BY_ID.tenementPoor, lot, 'south', { district: 'residential' });
      if (p.archetype) seen.add(p.archetype);
    }
    expect(seen).toEqual(new Set([
      'aptArtDecoForecourt',
      'aptBeauxArtsStepDown',
      'aptMultiWingBrick',
      'aptTenementBoiler',
      'aptEnclosedCourtyard',
    ]));
  });

  it('produces all distinct seeded archetype variations for churches, police, newspapers, department stores, HQs, and courthouse', () => {
    const churches = new Set<BuildingArchetype>();
    const police = new Set<BuildingArchetype>();
    const news = new Set<BuildingArchetype>();
    const depts = new Set<BuildingArchetype>();

    for (let blockId = 1; blockId <= 80; blockId++) {
      const cb = makeBuilding('church', 2000 + blockId, blockId);
      churches.add(churchArchetypeFor(cb));
      const cp = profileFor(cb, BUILDING_BY_ID.church);
      expect(cp.roof).toBe('gable');
      expect(cp.spire).toBe(true);

      const pb = makeBuilding('policeStation', 3000 + blockId, blockId);
      police.add(policeArchetypeFor(pb));
      const pp = profileFor(pb, BUILDING_BY_ID.policeStation);
      expect(pp.roof).toBe('flat');
      expect(pp.masses.length).toBeGreaterThanOrEqual(3);

      const nb = makeBuilding('newspaper', 4000 + blockId, blockId);
      news.add(newspaperArchetypeFor(nb));
      const np = profileFor(nb, BUILDING_BY_ID.newspaper);
      expect(np.roof).toBe('flat');
      expect(np.masses.length).toBeGreaterThanOrEqual(3);
      expect(np.masses[np.masses.length - 1].y).toBeGreaterThan(0);

      const db = makeBuilding('departmentStore', 5000 + blockId, blockId);
      depts.add(departmentStoreArchetypeFor(db));
      const dp = profileFor(db, BUILDING_BY_ID.departmentStore);
      expect(dp.roof).toBe('flat');
      expect(dp.masses.length).toBeGreaterThanOrEqual(4);
    }

    expect(churches).toEqual(new Set([
      'churchGothicGrey',
      'churchRedBrickCloister',
      'churchGeorgianSteeple',
      'churchTwinSpireCathedral',
    ]));
    expect(police).toEqual(new Set(['policeClassical', 'policeCornerGarage', 'policeArtDeco']));
    expect(news).toEqual(new Set(['newspaperArtDecoTower', 'newspaperBeauxArtsCorner', 'newspaperPrintingPlant']));
    expect(depts).toEqual(new Set([
      'deptArtDecoStepped',
      'deptBeauxArtsGrand',
      'deptClassicBrick',
      'deptStreamlineModerne',
    ]));

    expect(profileFor(makeBuilding('policeHQ', 9001, 1), BUILDING_BY_ID.policeHQ).archetype).toBe('policeHQBeauxArts');
    expect(profileFor(makeBuilding('fbiHQ', 9002, 2), BUILDING_BY_ID.fbiHQ).archetype).toBe('fbiHQFortress');
    expect(profileFor(makeBuilding('courthouse', 9003, 3), BUILDING_BY_ID.courthouse).archetype).toBe('courthouseBeauxArts');
  });

  it('populates batched 3D architectural relief pools, outlines unified apartments as one entity, and hides upper/roof details in cutaway mode', () => {
    const sim = new Sim({ ...newCampaignOptions(), seed: 1938 });
    const w = sim.world;

    // Guarantee every landmark archetype variant is represented in the test world
    const byType = (tId: string) => buildingList(w).filter(b => b.typeId === tId && b.state !== 'destroyed');
    expect(byType('policeHQ').length).toBeGreaterThan(0);
    expect(byType('fbiHQ').length).toBeGreaterThan(0);
    expect(byType('courthouse').length).toBeGreaterThan(0);
    expect(byType('church').length).toBeGreaterThan(0);
    expect(byType('policeStation').length).toBeGreaterThan(0);
    expect(byType('newspaper').length).toBeGreaterThan(0);
    expect(byType('departmentStore').length).toBeGreaterThan(0);

    const host = makeBuiltHost(w);
    // Pick a unified pure apartment block to verify single-entity outline
    const aptBlock = w.blocks.find(blk => {
      if (blk.lotIds.length !== 1) return false;
      const b = w.buildings[w.lots[blk.lotIds[0]].buildingId];
      return !!b && (b.cls === 'tenement' || b.cls === 'residential');
    });
    expect(aptBlock).toBeDefined();
    const aptId = w.lots[aptBlock!.lotIds[0]].buildingId;
    host.selectedBuildingId = aptId;

    // Normal full-height street view
    host.hiddenRoofs = false;
    host.groundCutawayAll = false;
    refreshSceneBuildings(host);

    expect(host.bayWindows!.count).toBeGreaterThan(0);
    expect(host.chamferCorners!.count).toBeGreaterThan(0);
    expect(host.quoins!.count).toBeGreaterThan(0);
    expect(host.rusticPlinths!.count).toBeGreaterThan(0);
    expect(host.windowTrim!.count).toBeGreaterThan(0);
    expect(host.courtyardGates!.count).toBeGreaterThan(0);
    expect(host.atriumSkylights!.count).toBeGreaterThan(0);
    expect(host.policeLanterns!.count).toBeGreaterThan(0);
    expect(host.policeLanternGlow!.count).toBe(host.policeLanterns!.count);
    expect(host.radioMasts!.count).toBeGreaterThan(0);
    expect(host.garageBays!.count).toBeGreaterThan(0);
    expect(host.parapetEagles!.count).toBeGreaterThan(0);
    expect(host.entryPortals!.count).toBeGreaterThan(0);
    expect(host.rooftopVents!.count).toBeGreaterThan(0);
    expect(host.tex.churchFacades).toHaveLength(3);
    expect(host.churchWallPools!.reduce((sum, p) => sum + p.count, 0)).toBeGreaterThan(0);
    // Selection outline covers the entire unified multi-wing apartment block as one entity
    expect(host.buildingOutline!.partCount).toBeGreaterThan(3);

    // Cutaway mode (CUT_WALL = 1.35m): all upper-storey & rooftop ornaments cleanly hidden!
    host.hiddenRoofs = true;
    host.groundCutawayAll = true;
    refreshSceneBuildings(host);

    expect(host.bayWindows!.count).toBe(0);
    expect(host.chamferCorners!.count).toBe(0);
    expect(host.roundedCorners!.count).toBe(0);
    expect(host.quoins!.count).toBe(0);
    expect(host.windowTrim!.count).toBe(0);
    expect(host.atriumSkylights!.count).toBe(0);
    expect(host.glassRotundas!.count).toBe(0);
    expect(host.radioMasts!.count).toBe(0);
    expect(host.copperFleches!.count).toBe(0);
    expect(host.parapetEagles!.count).toBe(0);
    expect(host.policeLanterns!.count).toBe(0);
    expect(host.courtyardGates!.count).toBe(0);
    expect(host.entryPortals!.count).toBe(0);
    expect(host.rooftopVents!.count).toBe(0);
  });
});
