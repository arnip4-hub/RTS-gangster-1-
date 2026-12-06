import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { defaultGameOptions } from '../src/app/newGame';
import { Sim } from '../src/sim/sim';
import { activeBlocks, blockRect } from '../src/sim/cityLayout';
import {
  awningGeometry,
  awningStripeGeometry,
  columnGeometry,
  domeGeometry,
  fireEscapeGeometry,
  hydrantGeometry,
  lampGlowGeometry,
  lampPostGeometry,
  pedimentGeometry,
  slabGeometry,
  spireGeometry,
  trashCanGeometry,
  treeGeometry,
  wallShellGeometry,
} from '../src/render/geometry';
import { BuildingPickBounds } from '../src/render/buildingPickBounds';
import { InstancePool } from '../src/render/pool';
import { TaggedViews } from '../src/render/taggedView';
import { paveWidth } from '../src/render/util';
import {
  refreshSceneBuildings,
  refreshSceneStreet,
  type SceneBuildingsHost,
} from '../src/render/scene/sceneBuildings';
import { updateSceneCamera, type SceneCameraHost } from '../src/render/scene/sceneCamera';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});

function assertValidNormalsAndPositions(geo: THREE.BufferGeometry) {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const col = geo.getAttribute('color') as THREE.BufferAttribute;
  expect(pos).toBeTruthy();
  expect(norm).toBeTruthy();
  expect(col).toBeTruthy();
  expect(pos.count).toBeGreaterThan(0);
  for (let i = 0; i < pos.count; i++) {
    expect(Number.isFinite(pos.getX(i))).toBe(true);
    expect(Number.isFinite(pos.getY(i))).toBe(true);
    expect(Number.isFinite(pos.getZ(i))).toBe(true);
    const len = Math.hypot(norm.getX(i), norm.getY(i), norm.getZ(i));
    expect(len).toBeCloseTo(1, 3);
  }
}

describe('1930s shopfront awnings & sidewalk street dressing', () => {
  it('slopes awningGeometry downward from z=0 wall hinge to z=1 front valance and pairs clean stripe geometry', () => {
    const awning = awningGeometry();
    const stripes = awningStripeGeometry();
    cleanup.push(() => {
      awning.dispose();
      stripes.dispose();
    });

    assertValidNormalsAndPositions(awning);
    assertValidNormalsAndPositions(stripes);

    awning.computeBoundingBox();
    const box = awning.boundingBox!;
    expect(box.min.x).toBeCloseTo(-0.5, 3);
    expect(box.max.x).toBeCloseTo(0.5, 3);
    expect(box.min.z).toBeGreaterThanOrEqual(-0.02);
    expect(box.max.z).toBeLessThanOrEqual(1.03);
    expect(box.max.y).toBeCloseTo(0.008, 2);
    expect(box.min.y).toBeCloseTo(-0.66, 2);

    const pos = awning.getAttribute('position') as THREE.BufferAttribute;
    let maxWallY = -Infinity;
    let maxFrontY = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      const z = pos.getZ(i);
      const y = pos.getY(i);
      if (z <= 0.08) maxWallY = Math.max(maxWallY, y);
      if (z >= 0.92) maxFrontY = Math.max(maxFrontY, y);
    }
    // Wall header sits at y ≈ 0 while the front edge slopes strictly downward to y ≈ -0.43..-0.66
    expect(maxWallY).toBeGreaterThan(-0.02);
    expect(maxFrontY).toBeLessThan(-0.38);
    expect(maxWallY).toBeGreaterThan(maxFrontY + 0.38);

    stripes.computeBoundingBox();
    const sBox = stripes.boundingBox!;
    expect(sBox.min.z).toBeGreaterThanOrEqual(-0.02);
    expect(sBox.max.z).toBeLessThanOrEqual(1.03);
    expect(sBox.min.y).toBeLessThan(-0.70); // includes diagonal wrought-iron stay brackets
  });

  it('preserves exact hydrant and trash can bounding-box contracts with valid normals', () => {
    const hydrant = hydrantGeometry();
    const trashCan = trashCanGeometry();
    const lamp = lampPostGeometry();
    cleanup.push(() => {
      hydrant.dispose();
      trashCan.dispose();
      lamp.dispose();
    });

    assertValidNormalsAndPositions(hydrant);
    assertValidNormalsAndPositions(trashCan);

    hydrant.computeBoundingBox();
    expect(hydrant.boundingBox!.max.y).toBeCloseTo(0.78, 4);
    expect(hydrant.boundingBox!.getSize(new THREE.Vector3()).x).toBeLessThanOrEqual(0.401);

    trashCan.computeBoundingBox();
    expect(trashCan.boundingBox!.max.y).toBeCloseTo(0.87, 2);
    expect(trashCan.boundingBox!.getSize(new THREE.Vector3()).x).toBeLessThan(0.7);

    lamp.computeBoundingBox();
    expect(lamp.boundingBox!.max.y).toBeCloseTo(3.25, 2);
  });

  it('places paired awnings/stripes and keeps all hydrants & trash cans strictly on sidewalks outside building walls', () => {
    const world = new Sim({ ...defaultGameOptions(), seed: 4242, citySize: 10 }).world;
    const pool = (geo = slabGeometry(), cap = 512, color = true) =>
      new InstancePool(geo, new THREE.MeshBasicMaterial(), cap, { color });

    const wallPools = Array.from({ length: 12 }, () => pool(wallShellGeometry(), 1024));
    const cutawayWalls = Array.from({ length: 12 }, () => pool(wallShellGeometry(true), 512));
    const poolEntries: Record<string, InstancePool> = {
      rubble: pool(slabGeometry(), 1024),
      interiorRooms: pool(),
      interiorWorks: pool(),
      interiorMachines: pool(),
      interiorStorage: pool(),
      entryDoors: pool(),
      cutawayDoors: pool(),
      gableRoofs: pool(),
      hipRoofs: pool(),
      mansardRoofs: pool(),
      cornice: pool(slabGeometry(), 2048),
      shopBase: pool(),
      closedFronts: pool(slabGeometry(), 512, false),
      plinthBase: pool(),
      signs: pool(slabGeometry(), 512, false),
      banners: pool(),
      awnings: pool(awningGeometry(), 1024, true),
      awningStripes: pool(awningStripeGeometry(), 1024, false),
      marquees: pool(),
      bladeSigns: pool(),
      pilasters: pool(slabGeometry(), 1024),
      stoops: pool(),
      skylights: pool(),
      fireEscapes: pool(fireEscapeGeometry(), 512, false),
      sawteeth: pool(slabGeometry(), 512, false),
      smokestacks: pool(slabGeometry(), 256, false),
      industrialSilos: pool(slabGeometry(), 256, false),
      loadingCanopies: pool(slabGeometry(), 256, false),
      tanks: pool(slabGeometry(), 256, false),
      dockCranes: pool(slabGeometry(), 32, false),
      trainSheds: pool(slabGeometry(), 32, false),
      stationClocks: pool(slabGeometry(), 32, false),
      chimneys: pool(slabGeometry(), 512, false),
      bulkheads: pool(slabGeometry(), 512, false),
      columns: pool(columnGeometry(), 512),
      pediments: pool(pedimentGeometry(), 256),
      spires: pool(spireGeometry(), 64),
      domes: pool(domeGeometry(), 64),
      picks: pool(slabGeometry(), 512, false),
      sightProxies: pool(slabGeometry(), 512, false),
    };

    const pavement = pool(slabGeometry(), 256);
    const lamps = pool(lampPostGeometry(), 1024, false);
    const lampGlow = pool(lampGlowGeometry(), 1024, false);
    const hydrants = pool(hydrantGeometry(), 1024, false);
    const trashCans = pool(trashCanGeometry(), 2048, false);
    const trees = pool(treeGeometry(), 1024, false);

    const scene = new THREE.Scene();
    const groundMatMock = {
      legacyRails: { value: 0 },
      setLineNames() {},
      setRoadBlocks() {},
    };
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000), groundMatMock as unknown as THREE.Material);

    const host = {
      world,
      scene,
      tex: { signs: { index: { grocery: 0, speakeasy: 1 }, cols: 4, rows: 4 } },
      ground,
      wallPools,
      cutawayWalls,
      ...poolEntries,
      decor: Object.values(poolEntries),
      shopPools: {},
      shopMats: {},
      deliveredStorefronts: new Set<string>(),
      pavement,
      lamps,
      lampGlow,
      hydrants,
      trashCans,
      trees,
      buildingIds: [],
      footprints: new Map(),
      buildingPickBounds: new BuildingPickBounds(),
      overlays: [],
      overlayGang: null,
      overlayTeamBlocks: [],
      planningAvailable: new Set(),
      planningSelected: new Set(),
      planningCrimes: new Set(),
      planningBlue: new THREE.Color(),
      planningRed: new THREE.Color(),
      planningYellow: new THREE.Color(),
      hiddenRoofs: false,
      buildingsRemoved: false,
      buildingsDirty: true,
      makingBuildingView: true,
      foregroundCutaways: new Set(),
      target: new THREE.Vector3(250, 0, 250),
      zoom: 1.0,
      width: 1280,
      height: 720,
      tagged: new TaggedViews(),
      streetFurniture: [],
      furnitureAt: new THREE.Vector3(Infinity, 0, Infinity),
      furnitureReach: 0,
      furnitureTagged: '',
      dummy: new THREE.Object3D(),
      colorScratch: new THREE.Color(),
      tintScratch: new THREE.Color(),
      uvScratch: new THREE.Vector4(),
      clearBuildingViews() {},
      roomPools: () => [],
      groundReach: () => 5000,
    } as unknown as SceneBuildingsHost;

    cleanup.push(() => {
      host.landscape?.dispose();
      for (const p of [...wallPools, ...cutawayWalls, ...Object.values(poolEntries), pavement, lamps, lampGlow, hydrants, trashCans, trees]) {
        p.dispose();
      }
      ground.geometry.dispose();
    });

    refreshSceneBuildings(host);
    delete (world as { cityLayout?: unknown }).cityLayout;
    refreshSceneStreet(host);

    // Every dyed awning has a 1:1 untinted cream-stripe + iron-stay companion instance
    expect(host.awnings.count).toBeGreaterThan(0);
    expect(host.awningStripes!.count).toBe(host.awnings.count);

    // Hydrants (2 per developed block) & clustered trash cans must populate cleanly
    const developedBlocks = activeBlocks(world).filter(
      b => b.layout?.use !== 'water' && b.layout?.use !== 'avenue',
    );
    expect(host.hydrants.count).toBe(developedBlocks.length * 2);
    expect(host.trashCans.count).toBeGreaterThanOrEqual(developedBlocks.filter(b => b.layout?.use !== 'park').length * 2);

    const pave = paveWidth(world);
    const mat = new THREE.Matrix4();
    const pos = new THREE.Vector3();

    const findContainingSidewalkBlock = (x: number, z: number, minWallClearance: number, minKerbClearance: number) => {
      for (const blk of developedBlocks) {
        const rect = blockRect(blk);
        const dx = Math.abs(x - blk.center.x);
        const dz = Math.abs(z - blk.center.y);
        const halfW = rect.w / 2;
        const halfH = rect.h / 2;
        const withinOuter = dx <= halfW + pave - minKerbClearance + 1e-3 && dz <= halfH + pave - minKerbClearance + 1e-3;
        const outsideWalls = dx >= halfW + minWallClearance - 1e-3 || dz >= halfH + minWallClearance - 1e-3;
        if (withinOuter && outsideWalls) return blk;
      }
      return null;
    };

    // Check every hydrant sits near the kerb and outside all building parcels
    for (let i = 0; i < host.hydrants.count; i++) {
      host.hydrants.mesh.getMatrixAt(i, mat);
      pos.setFromMatrixPosition(mat);
      expect(findContainingSidewalkBlock(pos.x, pos.z, 0.45, 0.45)).not.toBeNull();
    }

    // Check every trash can sits strictly within [wallEdge + 0.48m .. kerbEdge - 0.55m] and outside all building footprints
    for (let i = 0; i < host.trashCans.count; i++) {
      host.trashCans.mesh.getMatrixAt(i, mat);
      pos.setFromMatrixPosition(mat);
      expect(findContainingSidewalkBlock(pos.x, pos.z, 0.48, 0.55)).not.toBeNull();

      // Also verify zero overlap with raw building wall masses (PlacedMass has +0.5 padding -> -0.25 restores actual wall)
      for (const masses of host.footprints.values()) {
        for (const m of masses) {
          const c = Math.cos(-m.yaw);
          const s = Math.sin(-m.yaw);
          const rx = (pos.x - m.x) * c + (pos.z - m.z) * s;
          const rz = -(pos.x - m.x) * s + (pos.z - m.z) * c;
          const wallHalfW = Math.max(0, (m.w - 0.5) / 2);
          const wallHalfD = Math.max(0, (m.d - 0.5) / 2);
          const insideWall = Math.abs(rx) < wallHalfW + 0.25 && Math.abs(rz) < wallHalfD + 0.25;
          expect(insideWall).toBe(false);
        }
      }
    }

    // Verify camera LOD keeps street props & awnings visible down to zoom > 0.42
    const camHost = {
      world,
      scene,
      camera: new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 2000),
      sun: { shadow: { camera: new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 2000) } },
      bounce: new THREE.DirectionalLight(),
      target: new THREE.Vector3(250, 0, 250),
      zoom: 0.55,
      width: 1280,
      height: 720,
      flipped: false,
      signs: host.signs,
      awnings: host.awnings,
      awningStripes: host.awningStripes,
      hydrants: host.hydrants,
      trashCans: host.trashCans,
      trees: host.trees,
      fireEscapes: host.fireEscapes,
      interiorMachines: host.interiorMachines,
      cutawayCaps: pool(),
      cutawayLinings: pool(),
      furniture: new Map(),
      interiorStorage: host.interiorStorage,
      lamps: host.lamps,
      tanks: host.tanks,
      columns: host.columns,
    } as unknown as SceneCameraHost;
    cleanup.push(() => {
      camHost.cutawayCaps.dispose();
      camHost.cutawayLinings.dispose();
    });

    updateSceneCamera(camHost);
    expect(host.awnings.mesh.visible).toBe(true);
    expect(host.awningStripes!.mesh.visible).toBe(true);
    expect(host.hydrants.mesh.visible).toBe(true);
    expect(host.trashCans.mesh.visible).toBe(true);
    expect(host.signs.mesh.visible).toBe(true);

    camHost.zoom = 0.35;
    updateSceneCamera(camHost);
    expect(host.awnings.mesh.visible).toBe(false);
    expect(host.awningStripes!.mesh.visible).toBe(false);
    expect(host.hydrants.mesh.visible).toBe(false);
    expect(host.trashCans.mesh.visible).toBe(false);
    expect(host.signs.mesh.visible).toBe(false);
  });
});
