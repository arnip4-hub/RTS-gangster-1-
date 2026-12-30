import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { defaultGameOptions, newCampaignOptions } from '../src/app/newGame';
import { CUT_WALL, sectionMasses } from '../src/render/architecture';
import { BuildingOutline } from '../src/render/buildingOutline';
import { BuildingPickBounds } from '../src/render/buildingPickBounds';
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
import { FACING_YAW, lotFacing, profileForLot } from '../src/render/profile';
import { rubbleGeometry } from '../src/render/rubble';
import { refreshSceneBuildings, type SceneBuildingsHost } from '../src/render/scene/sceneBuildings';
import { TaggedViews } from '../src/render/taggedView';
import { TextureOwner } from '../src/render/textureOwnership';
import { cityTextures } from '../src/render/textures';
import { BLOCK_MODULE_BY_ID, BLOCK_MODULES, moduleSetback } from '../src/sim/blockModules';
import { activeBlocks, blockRect, lotRect } from '../src/sim/cityLayout';
import { BUILDING_BY_ID } from '../src/sim/data/buildings';
import { leaveStreetBuilding } from '../src/sim/streetBuilding';
import {
  assignValidGangHqIfMissing,
  DOUBLE_LOT_COMMERCIAL_TYPES,
  isPureApartmentBlock,
  isValidHqBuilding,
  siteBuilding,
} from '../src/sim/premises';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { blockClaimants, claimedTerritoryBlocks } from '../src/sim/territory';
import { atOffice, officeDoors } from '../src/sim/transport';
import type { WorldState } from '../src/sim/types';
import { allBuildings, buildingDoor, CENTRE_LOT, dist } from '../src/sim/world';

function makeTestSceneHost(world: WorldState) {
  const owner = new TextureOwner();
  const tex = cityTextures();
  const nB = Math.max(2048, Object.keys(world.buildings).length + 128);
  const pool = (geo: THREE.BufferGeometry = slabGeometry(), cap = nB, color = true, uv = false) =>
    new InstancePool(geo, new THREE.MeshBasicMaterial(), cap, { color, uv });

  const wallPools = Array.from({ length: 20 }, () => pool(wallShellGeometry(), 1024, true, true));
  const cutawayWalls = Array.from({ length: 20 }, () => pool(wallShellGeometry(true), 512, true, true));
  const fireDamageDecor = new FireDamageDecor(owner, 256);
  const scene = new THREE.Scene();
  const buildingOutline = new BuildingOutline();

  const poolEntries = {
    rubble: pool(rubbleGeometry(true), 1024),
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
    closedFronts: new InstancePool(slabGeometry(), closedFrontMaterial(owner), 256, {}),
    plinthBase: pool(slabGeometry(), 1024, true, true),
    signs: pool(slabGeometry(), 1024, false, true),
    banners: pool(),
    awnings: pool(awningGeometry(), 1024, true),
    awningStripes: pool(awningStripeGeometry(), 1024, false),
    marquees: pool(steppedMarqueeGeometry(), 256, true),
    bladeSigns: pool(verticalBladeSignGeometry(), 512, true, true),
    pilasters: pool(slabGeometry(), 1024, true),
    stoops: pool(slabGeometry(), 256, true),
    skylights: pool(slabGeometry(), 1024, true),
    fireEscapes: pool(fireEscapeGeometry(), 512, false),
    sawteeth: pool(sawtoothGeometry(), 256, false),
    smokestacks: pool(slabGeometry(), 128, false),
    industrialSilos: pool(slabGeometry(), 128, false),
    loadingCanopies: pool(slabGeometry(), 128, false),
    tanks: pool(waterTankGeometry(), 512, false),
    dockCranes: pool(slabGeometry(), 32, false),
    trainSheds: pool(slabGeometry(), 32, false),
    stationClocks: pool(slabGeometry(), 32, false),
    chimneys: pool(chimneyGeometry(), 1024, false),
    bulkheads: pool(bulkheadGeometry(), 512, false),
    columns: pool(columnGeometry(), 256, true),
    pediments: pool(pedimentGeometry(), 128, true),
    spires: pool(spireGeometry(), 64, true),
    domes: pool(domeGeometry(), 64, true),
    picks: pool(slabGeometry(), nB, false),
    sightProxies: pool(slabGeometry(), nB, false),
  };

  const host = {
    world,
    scene,
    tex,
    ownedTextures: owner,
    ground: new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000), new THREE.MeshBasicMaterial()),
    wallPools,
    cutawayWalls,
    ...poolEntries,
    fireDamageDecor,
    buildingOutline,
    decor: [...Object.values(poolEntries), ...fireDamageDecor.pools],
    shopPools: {},
    shopMats: {},
    deliveredStorefronts: new Set<string>(),
    buildingIds: [] as number[],
    selectedBuildingId: null as number | null,
    footprints: new Map(),
    buildingPickBounds: new BuildingPickBounds(),
    overlays: [],
    overlayGang: 1 as number | null,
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
    target: new THREE.Vector3(250, 0, 250),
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
    dispose() {
      buildingOutline.dispose();
      owner.dispose();
      for (const p of [...wallPools, ...cutawayWalls, ...Object.values(poolEntries), ...fireDamageDecor.pools]) p.dispose();
      host.ground.geometry.dispose();
      (host.ground.material as THREE.Material).dispose();
    },
  };
  return host as unknown as SceneBuildingsHost & { dispose(): void; buildingOutline: BuildingOutline };
}

describe('1930s flush urban streetwalls, 2-lot commercial merges, full-block department stores, and perimeter restaurant HQs', () => {
  it('places every Gang HQ in a street-facing 2-lot commercial restaurant (never CENTRE_LOT or apartment blocks) with independent neighbours', () => {
    for (const opts of [
      { ...defaultGameOptions(), seed: 404, citySize: 12 },
      { ...newCampaignOptions(), seed: 404 },
    ]) {
      const sim = new Sim(opts);
      const w = sim.world;
      expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();

      const hqs = allBuildings(w).filter(b => b.isHQ);
      expect(hqs).toHaveLength(4);
      expect(allBuildings(w).filter(b => b.typeId === 'office')).toHaveLength(0);

      for (const gang of Object.values(w.gangs)) {
        expect(gang.hqBuildingId).not.toBeNull();
        const hq = w.buildings[gang.hqBuildingId!];
        expect(hq).toBeDefined();
        expect(hq.isHQ).toBe(true);
        expect(hq.typeId).toBe('restaurant');
        expect(hq.cls).toBe('commercial');
        expect(hq.ownerGangId).toBe(gang.id);
        expect(hq.frontId).toBeNull();
        expect(hq.hidesId).toBeNull();

        const lot = w.lots[hq.lotId];
        const block = w.blocks[hq.blockId];
        const r = blockRect(block);
        expect(lot.index).not.toBe(CENTRE_LOT);
        expect(isPureApartmentBlock(w, block)).toBe(false);
        expect(isValidHqBuilding(w, hq)).toBe(true);
        // Double-frontage 2-lot restaurant parcel
        expect(Math.max(lot.bounds!.w, lot.bounds!.h)).toBeGreaterThanOrEqual(20);
        // Flush to at least one outer street kerb
        const touchesKerb =
          Math.abs(lot.bounds!.x - r.x) < 1e-4 ||
          Math.abs(lot.bounds!.y - r.y) < 1e-4 ||
          Math.abs(lot.bounds!.x + lot.bounds!.w - (r.x + r.w)) < 1e-4 ||
          Math.abs(lot.bounds!.y + lot.bounds!.h - (r.y + r.h)) < 1e-4;
        expect(touchesKerb).toBe(true);

        // Other perimeter businesses on the HQ's commercial block remain independent and unmerged
        const otherPerimeter = block.lotIds
          .map(id => w.lots[id])
          .filter(l => l.index !== CENTRE_LOT && l.buildingId !== hq.id)
          .map(l => w.buildings[l.buildingId]);
        expect(otherPerimeter.length).toBeGreaterThanOrEqual(4);
        for (const other of otherPerimeter) {
          expect(other.ownerGangId).toBeNull();
          expect(siteBuilding(w, other).id).toBe(other.id);
        }
        expect(siteBuilding(w, hq).id).toBe(hq.id);

        // HQ block sits inside the gang's turf / sphere of influence
        expect(claimedTerritoryBlocks(w, gang.id).has(block.id)).toBe(true);
        expect(blockClaimants(w, block)).toContain(gang.id);

        // Boss, manager, crew spawning and street entry/exit through buildingDoor
        const boss = w.people[gang.bossId];
        expect(boss.buildingId).toBe(hq.id);
        expect(hq.managerId).not.toBeNull();
        expect(w.people[hq.managerId!].buildingId).toBe(hq.id);
        expect(officeDoors(w, gang.id).length).toBeGreaterThanOrEqual(2);

        const door = buildingDoor(w, hq);
        // Door lies on the street pavement just outside the block kerb (~1.6m out)
        const outsideBlock =
          door.x < r.x - 1 || door.x > r.x + r.w + 1 || door.y < r.y - 1 || door.y > r.y + r.h + 1;
        expect(outsideBlock).toBe(true);

        if (gang.poolIds.length > 0) {
          const poolHood = w.people[gang.poolIds[0]];
          expect(atOffice(w, poolHood)).toBe(true);
          const cloneHood = structuredClone(poolHood);
          w.people[cloneHood.id] = cloneHood;
          leaveStreetBuilding(w, cloneHood);
          expect(dist(cloneHood.pos, door)).toBeLessThan(0.05);
          w.people[poolHood.id] = poolHood;
        }
      }

      // Restrict HQ relocation strictly to street-facing commercial restaurant premises
      const player = sim.playerGang;
      const oldHq = w.buildings[player.hqBuildingId!];
      const centreLand = allBuildings(w).find(b => w.lots[b.lotId].index === CENTRE_LOT)!;
      const aptTenement = allBuildings(w).find(b => b.cls === 'tenement' && isPureApartmentBlock(w, w.blocks[b.blockId]))!;
      const bakery = allBuildings(w).find(b => b.cls === 'commercial' && b.typeId !== 'restaurant' && b.ownerGangId == null)!;
      const secondRestaurant = allBuildings(w).find(b => b.typeId === 'restaurant' && b.ownerGangId == null && isValidHqBuilding(w, b))!;

      centreLand.ownerGangId = player.id;
      aptTenement.ownerGangId = player.id;
      bakery.ownerGangId = player.id;
      oldHq.state = 'destroyed';
      oldHq.isHQ = false;
      player.hqBuildingId = null;

      expect(assignValidGangHqIfMissing(w, player.id, centreLand)).toBeNull();
      expect(assignValidGangHqIfMissing(w, player.id, aptTenement)).toBeNull();
      expect(assignValidGangHqIfMissing(w, player.id, bakery)).toBeNull();

      secondRestaurant.ownerGangId = player.id;
      const relocated = assignValidGangHqIfMissing(w, player.id, secondRestaurant);
      expect(relocated?.id).toBe(secondRestaurant.id);
      expect(secondRestaurant.isHQ).toBe(true);
      expect(player.hqBuildingId).toBe(secondRestaurant.id);
    }
  }, 120_000);

  it('builds pure apartment blocks as ONE unified zero-gap perimeter structure with stepped wing heights and varied palettes', () => {
    // 1. Authored residential modules have setback = 0 on all perimeter plots and zero vacant side plots
    const residentialModules = BLOCK_MODULES.filter(m => m.plots.some(p => p.use === 'homes'));
    expect(residentialModules.length).toBeGreaterThanOrEqual(3);
    for (const m of residentialModules) {
      for (const p of m.plots.filter(pl => pl.index !== CENTRE_LOT)) {
        expect(p.vacant).toBeFalsy();
        expect(moduleSetback(p)).toBe(0);
      }
    }

    // 2. Every perimeter apartment wing fills 100% of its lot bounds flush party-wall to party-wall and highlights as ONE siteBuilding
    const sim = new Sim({ ...defaultGameOptions(), seed: 1931, citySize: 12 });
    const w = sim.world;
    const pureAptBlocks = activeBlocks(w).filter(b => isPureApartmentBlock(w, b));
    expect(pureAptBlocks.length).toBeGreaterThan(4);

    for (const blk of pureAptBlocks) {
      const r = blockRect(blk);
      const perimeterLots = blk.lotIds.map(id => w.lots[id]).filter(l => l.index !== CENTRE_LOT);
      const lead = siteBuilding(w, w.buildings[perimeterLots[0].buildingId]);
      const heights = new Set<number>();
      const facades = new Set<number>();

      // Verify full 4-street perimeter coverage with zero gaps along North, South, East, West kerbs
      let northSpan = 0, southSpan = 0, westSpan = 0, eastSpan = 0;
      for (const lot of perimeterLots) {
        const b = w.buildings[lot.buildingId];
        expect(siteBuilding(w, b).id).toBe(lead.id);
        const facing = lotFacing(lot, blk.center, b.id);
        const prof = profileForLot(b, BUILDING_BY_ID[b.typeId], lot, facing, {
          district: blk.district,
          isCornerLot: [0, 2, 6, 8].includes(lot.index),
        });
        const rotated = facing === 'east' || facing === 'west';
        const worldW = rotated ? prof.depth : prof.width;
        const worldD = rotated ? prof.width : prof.depth;
        expect(worldW).toBeCloseTo(lot.bounds!.w, 5);
        expect(worldD).toBeCloseTo(lot.bounds!.h, 5);
        expect(prof.masses[0].w).toBeCloseTo(prof.width, 5);
        expect(prof.masses[0].d).toBeCloseTo(prof.depth, 5);

        heights.add(Math.round(prof.height * 10));
        facades.add(prof.facade);

        const lb = lotRect(lot);
        if (Math.abs(lb.y - r.y) < 1e-4) northSpan += lb.w;
        if (Math.abs(lb.y + lb.h - (r.y + r.h)) < 1e-4) southSpan += lb.w;
        if (Math.abs(lb.x - r.x) < 1e-4) westSpan += lb.h;
        if (Math.abs(lb.x + lb.w - (r.x + r.w)) < 1e-4) eastSpan += lb.h;
      }
      expect(northSpan).toBeCloseTo(r.w, 4);
      expect(southSpan).toBeCloseTo(r.w, 4);
      expect(westSpan).toBeCloseTo(r.h, 4);
      expect(eastSpan).toBeCloseTo(r.h, 4);
      expect(heights.size).toBeGreaterThanOrEqual(2);
      expect(facades.size).toBeGreaterThanOrEqual(2);
    }

    // 3. Selecting the unified apartment block outlines all perimeter wings together in 3D, whereas selecting HQ outlines only HQ
    const host = makeTestSceneHost(w);
    try {
      const aptBlk = pureAptBlocks[0];
      const aptWings = aptBlk.lotIds.map(id => w.lots[id]).filter(l => l.index !== CENTRE_LOT);
      const aptLead = siteBuilding(w, w.buildings[aptWings[0].buildingId]);
      host.selectedBuildingId = aptLead.id;
      refreshSceneBuildings(host);
      const aptOutlineCount = host.buildingOutline.partCount;
      expect(aptOutlineCount).toBeGreaterThanOrEqual(aptWings.length * 8);

      const hq = w.buildings[sim.playerGang.hqBuildingId!];
      host.selectedBuildingId = hq.id;
      refreshSceneBuildings(host);
      // HQ outline covers only the HQ restaurant's own instances, not the 6 neighbour shops
      const hqOutlineCount = host.buildingOutline.partCount;
      expect(hqOutlineCount).toBeGreaterThan(0);
      expect(hqOutlineCount).toBeLessThan(aptOutlineCount * 0.5);
    } finally {
      host.dispose();
    }
  });

  it('merges 2 adjacent collinear slots for double-frontage commercial businesses with zero corner notches and full-block department stores', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 404, citySize: 14 });
    const w = sim.world;

    // 1. Commercial blocks fill 100% of blockRect (minus centre 6x6 plot) with flush ground-level masses & zero corner notches
    const commercialBlocks = activeBlocks(w).filter(b => {
      const modId = b.layout?.module?.id ?? '';
      return modId.startsWith('corner-shops') || modId.startsWith('mercantile');
    });
    expect(commercialBlocks.length).toBeGreaterThan(5);

    let sawMergedSingleDouble = false;
    for (const blk of commercialBlocks) {
      const r = blockRect(blk);
      const mod = BLOCK_MODULE_BY_ID[blk.layout!.module!.id];
      if (mod.plots.length === 8) sawMergedSingleDouble = true; // 7 perimeter (6 single + 1 double) + centre 4
      let areaSum = 0;
      for (const lid of blk.lotIds) {
        const lot = w.lots[lid];
        const b = w.buildings[lot.buildingId];
        areaSum += lot.bounds!.w * lot.bounds!.h;
        if (lot.index === CENTRE_LOT || b.cls !== 'commercial') continue;
        const facing = lotFacing(lot, blk.center, b.id);
        const yaw = FACING_YAW[facing];
        const relX = (lot.center.x - blk.center.x) * Math.cos(yaw) - (lot.center.y - blk.center.y) * Math.sin(yaw);
        const prof = profileForLot(b, BUILDING_BY_ID[b.typeId], lot, facing, {
          district: blk.district,
          isCornerLot: [0, 2, 6, 8].includes(lot.index),
          cornerSide: relX < 0 ? -1 : 1,
        });
        const rotated = facing === 'east' || facing === 'west';
        // Ground body mass[0] fills 100% of lot width and depth (no corner L-notch or 0.95 gap)
        expect(rotated ? prof.masses[0].d : prof.masses[0].w).toBeCloseTo(lot.bounds!.w, 5);
        expect(rotated ? prof.masses[0].w : prof.masses[0].d).toBeCloseTo(lot.bounds!.h, 5);
        if (DOUBLE_LOT_COMMERCIAL_TYPES.has(b.typeId)) {
          expect(Math.max(lot.bounds!.w, lot.bounds!.h)).toBeGreaterThanOrEqual(20);
        }
      }
      expect(areaSum).toBeCloseTo(r.w * r.h, 4);
    }
    expect(sawMergedSingleDouble).toBe(true);

    // 2. Department Store occupies 100% of its city block edge-to-edge with wrap-around storefronts & clean CUT_WALL cutaways
    const deptStores = allBuildings(w).filter(b => b.typeId === 'departmentStore');
    expect(deptStores.length).toBeGreaterThanOrEqual(1);
    for (const ds of deptStores) {
      const blk = w.blocks[ds.blockId];
      const lot = w.lots[ds.lotId];
      const r = blockRect(blk);
      expect(blk.lotIds).toHaveLength(1);
      expect(lot.bounds).toEqual(r);
      const facing = lotFacing(lot, blk.center, ds.id);
      const prof = profileForLot(ds, BUILDING_BY_ID.departmentStore, lot, facing, { district: blk.district });
      expect(prof.width).toBeCloseTo(r.w, 5);
      expect(prof.depth).toBeCloseTo(r.h, 5);
      expect(prof.masses[0].w).toBeCloseTo(r.w, 5);
      expect(prof.masses[0].d).toBeCloseTo(r.h, 5);
      expect(prof.masses.length).toBeGreaterThanOrEqual(3);

      const cut = sectionMasses(prof.masses, true, true);
      expect(cut).toHaveLength(1);
      expect(cut[0].h).toBeCloseTo(CUT_WALL, 5);
      expect(cut[0].w).toBeCloseTo(r.w, 5);
      expect(cut[0].d).toBeCloseTo(r.h, 5);
    }

    // Verify wrap-around 4-face storefronts & picking boxes in 3D scene refresh
    const host = makeTestSceneHost(w);
    try {
      refreshSceneBuildings(host);
      expect(host.picks.count).toBe(host.buildingIds.length);
      expect(host.buildingIds).toContain(deptStores[0].id);
      // With >= 1 full-block department store emitting 4 wrap-around shop fronts + 8 wrap-around awning bays
      expect(host.shopBase.count).toBeGreaterThanOrEqual(deptStores.length * 4);
      expect(host.awnings.count).toBeGreaterThanOrEqual(deptStores.length * 8);

      // Ground cutaway mode lowers all buildings cleanly to CUT_WALL (1.35m)
      (host as unknown as { hiddenRoofs: boolean; groundCutawayAll: boolean }).hiddenRoofs = true;
      (host as unknown as { hiddenRoofs: boolean; groundCutawayAll: boolean }).groundCutawayAll = true;
      refreshSceneBuildings(host);
      expect(host.interiorRooms.count).toBeGreaterThan(0);
    } finally {
      host.dispose();
    }
  });
});
