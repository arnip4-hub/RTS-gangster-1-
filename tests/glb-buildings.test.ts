import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { newCampaignOptions } from '../src/app/newGame';
import { BuildingOutline } from '../src/render/buildingOutline';
import { BuildingPickBounds } from '../src/render/buildingPickBounds';
import { InstancePool } from '../src/render/pool';
import {
  buildSceneBuildings,
  refreshSceneBuildings,
  type SceneBuildingsHost,
} from '../src/render/scene/sceneBuildings';
import { applySceneTimeOfDay, type TimeOfDayHost } from '../src/render/scene/sceneOverlays';
import {
  APARTMENT_GLB_VARIANTS,
  apartmentGlbVariantFor,
  prepareGlbBuildingModel,
  type ApartmentGlbVariant,
} from '../src/render/sculptGlbBuilding';
import type { RoadSurfaceMaterial } from '../src/render/roadSurface';
import { TaggedViews } from '../src/render/taggedView';
import { TextureOwner } from '../src/render/textureOwnership';
import { cityTextures } from '../src/render/textures';
import { createWorld } from '../src/sim/citygen';
import {
  apartmentBuildingVariantIndex,
  buildingDoor,
  buildingDoors,
  exitBuildingDoor,
  isAtBuildingDoor,
  nearestBuildingDoor,
} from '../src/sim/world';

describe('GLB apartment buildings: 3D sliced cutaway, night windows, outlines, and multi-doors', () => {
  it('stores all 4 optimized apartment GLBs with EXT_texture_webp, KHR_mesh_quantization, and night-window emissives', () => {
    for (const variant of APARTMENT_GLB_VARIANTS) {
      const glbPath = path.resolve(process.cwd(), 'public/art/city/sculpt/buildings', `${variant}.glb`);
      expect(fs.existsSync(glbPath), variant).toBe(true);
      const bytes = fs.readFileSync(glbPath);
      expect(bytes.length, variant).toBeLessThan(1_500_000);
      expect(bytes.toString('utf8', 0, 4), variant).toBe('glTF');
      const jsonLen = bytes.readUInt32LE(12);
      const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + jsonLen)) as {
        extensionsUsed?: string[];
        materials: { emissiveTexture?: { index: number } }[];
      };
      expect(gltf.extensionsUsed, variant).toContain('EXT_texture_webp');
      expect(gltf.extensionsUsed, variant).toContain('KHR_mesh_quantization');
      expect(gltf.materials[0].emissiveTexture, variant).toBeDefined();
    }
  });

  it('normalizes GLB building bounds, slices per-instance cutaway heights, outlines selected apartments, and drives night emissives', () => {
    const { world } = createWorld({ ...newCampaignOptions(), seed: 1928 });
    const tenements = Object.values(world.buildings).filter((b) => b.cls === 'tenement');
    expect(tenements.length).toBeGreaterThan(0);
    const chosen = tenements[0];
    chosen.state = 'damaged';

    const scene = new THREE.Scene();
    const ownedTextures = new TextureOwner();
    const tex = cityTextures();
    const facadeMats = tex.facades.map(
      (f) => new THREE.MeshStandardMaterial({ map: f.map, emissiveMap: f.lights, emissive: 0xffd08a, emissiveIntensity: 0 }),
    );
    const glbModels = Object.fromEntries(
      APARTMENT_GLB_VARIANTS.map((variant) => {
        const root = new THREE.Group();
        root.add(new THREE.Mesh(
          new THREE.BoxGeometry(1, 0.65, 1).translate(0, 0.325, 0),
          new THREE.MeshStandardMaterial({ color: 0xffffff, emissiveMap: new THREE.DataTexture(new Uint8Array(4), 1, 1) }),
        ));
        return [variant, prepareGlbBuildingModel(root)];
      }),
    ) as Record<ApartmentGlbVariant, ReturnType<typeof prepareGlbBuildingModel>>;

    const firstBox = glbModels.apartmentbuilding1.geometry.boundingBox!;
    expect(firstBox.min.y).toBeCloseTo(0, 4);
    expect(firstBox.max.y).toBeCloseTo(1, 4);
    expect(firstBox.max.x - firstBox.min.x).toBeCloseTo(1, 4);
    expect(firstBox.max.z - firstBox.min.z).toBeCloseTo(1, 4);
    expect(glbModels.apartmentbuilding1.material.side).toBe(THREE.DoubleSide);
    expect(glbModels.apartmentbuilding1.material.customProgramCacheKey()).toBe('glb-building-cutaway-v1');

    expect(APARTMENT_GLB_VARIANTS).toHaveLength(5);
    const glbBuildings = Object.fromEntries(
      APARTMENT_GLB_VARIANTS.map((variant) => {
        const pool = new InstancePool(glbModels[variant].geometry, glbModels[variant].material, 2048, {
          color: true,
          uv: true,
          castShadow: true,
          receiveShadow: true,
        });
        scene.add(pool.mesh);
        return [variant, pool];
      }),
    ) as Record<ApartmentGlbVariant, InstancePool>;
    const glbBuildingAspects = Object.fromEntries(
      APARTMENT_GLB_VARIANTS.map((v) => [v, glbModels[v].aspectY]),
    ) as Record<ApartmentGlbVariant, number>;
    const glbBuildingMats = APARTMENT_GLB_VARIANTS.map((v) => glbModels[v].material);

    const outline = new BuildingOutline();
    const host = {
      world,
      scene,
      tex,
      ownedTextures,
      facadeMats,
      glbBuildings,
      glbBuildingAspects,
      glbBuildingMats,
      shopMat: new THREE.MeshStandardMaterial(),
      glowMat: new THREE.MeshBasicMaterial(),
      roofMat: new THREE.MeshStandardMaterial(),
      plinthMat: new THREE.MeshStandardMaterial(),
      signMat: new THREE.MeshStandardMaterial(),
      awnMat: new THREE.MeshStandardMaterial(),
      sawMat: new THREE.MeshStandardMaterial(),
      ground: new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0.02 }) as unknown as RoadSurfaceMaterial,
      ),
      shopPools: {},
      shopMats: {},
      wallPools: [],
      cutawayWalls: [],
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
      decor: [],
      buildingIds: [],
      buildingOutline: outline,
      selectedBuildingId: chosen.id,
      footprints: new Map(),
      buildingPickBounds: new BuildingPickBounds(),
      overlays: [],
      overlayGang: null,
      overlayTeamBlocks: [],
      planningAvailable: new Set(),
      planningSelected: new Set(),
      planningCrimes: new Set(),
      planningBlue: new THREE.Color(0x4488ff),
      planningRed: new THREE.Color(0xff4444),
      planningYellow: new THREE.Color(0xffcc44),
      hiddenRoofs: false,
      groundCutawayAll: true,
      buildingsRemoved: false,
      buildingsDirty: true,
      makingBuildingView: false,
      foregroundCutaways: new Set(),
      target: new THREE.Vector3(),
      zoom: 1,
      width: 1280,
      height: 720,
      tagged: new TaggedViews(),
      dummy: new THREE.Object3D(),
      colorScratch: new THREE.Color(),
      tintScratch: new THREE.Color(),
      uvScratch: new THREE.Vector4(),
      clearBuildingViews() {},
      roomPools: () => [],
      groundReach: () => 200,
    } as unknown as SceneBuildingsHost;

    buildSceneBuildings(host);
    refreshSceneBuildings(host);

    const chosenVariant = apartmentGlbVariantFor(chosen)!;
    const chosenPool = glbBuildings[chosenVariant];
    expect(chosenPool.count).toBeGreaterThan(0);
    // All 5 variants are populated across full apartment blocks (~115 blocks each, ~580 total)
    let totalBlocks = 0;
    for (const variant of APARTMENT_GLB_VARIANTS) {
      expect(glbBuildings[variant].count, variant).toBeGreaterThan(80);
      totalBlocks += glbBuildings[variant].count;
    }
    expect(totalBlocks).toBeGreaterThan(500);
    expect(totalBlocks).toBeLessThan(700);
    // Each GLB apartment fills ONE entire city block (~32.6m x 32.6m) at true 1:1 proportions (~21m tall)
    const chosenFootprint = host.footprints.get(chosen.id)!;
    expect(chosenFootprint).toHaveLength(1);
    expect(chosenFootprint[0].w).toBeGreaterThan(30);
    expect(chosenFootprint[0].d).toBeGreaterThan(30);
    expect(chosenFootprint[0].h).toBeGreaterThan(15);
    expect(chosenFootprint[0].h).toBeLessThan(28);
    // Follower residential lots on the same tenement block do not emit duplicate meshes
    const sameBlockRes = Object.values(world.buildings).find(
      (b) => b.blockId === chosen.blockId && b.cls === 'residential',
    )!;
    expect(sameBlockRes).toBeDefined();
    expect(host.footprints.get(sameBlockRes.id)?.length).toBe(0);

    // Placing an illegal business on the block's centre lot (lot 4) keeps the 3D apartment block
    // intact AND keeps the centre illegal lot independently registered in buildingIds for picking
    const centreLotId = world.blocks[chosen.blockId].lotIds.find((lid) => world.lots[lid]?.index === 4);
    expect(centreLotId).toBeDefined();
    const centreBldg = world.buildings[world.lots[centreLotId!].buildingId];
    centreBldg.cls = 'illegal';
    centreBldg.typeId = 'office';
    centreBldg.state = 'trading';
    centreBldg.frontId = chosen.id;
    chosen.hidesId = centreBldg.id;
    refreshSceneBuildings(host);
    expect(host.footprints.get(chosen.id)).toHaveLength(1);
    expect(host.buildingIds).toContain(centreBldg.id);
    // Intact pass sets cutFrac = 2.0 (> 1, no clipping)
    const intactCut = (chosenPool.mesh.geometry.getAttribute('aUvXform') as THREE.InstancedBufferAttribute).getX(0);
    expect(intactCut).toBeCloseTo(2.0, 3);
    // Selected GLB apartment is registered with BuildingOutline
    expect(outline.partCount).toBeGreaterThan(0);

    // Switch to Cutaway (hiddenRoofs = true): GLB pool stays populated with sliced cutFrac < 0.45!
    host.hiddenRoofs = true;
    refreshSceneBuildings(host);
    expect(chosenPool.count).toBeGreaterThan(0);
    const slicedCut = (chosenPool.mesh.geometry.getAttribute('aUvXform') as THREE.InstancedBufferAttribute).getX(0);
    expect(slicedCut).toBeGreaterThan(0.05);
    expect(slicedCut).toBeLessThanOrEqual(0.45);

    // Night lighting drives emissiveIntensity on all GLB apartment materials
    scene.background = new THREE.Color();
    const todHost: TimeOfDayHost = {
      world,
      flipped: false,
      target: new THREE.Vector3(),
      sun: new THREE.DirectionalLight(),
      hemi: new THREE.HemisphereLight(),
      bounce: new THREE.DirectionalLight(),
      scene,
      facadeMats,
      glbBuildingMats,
      shopMats: {},
      glowMat: host.glowMat,
      headlampMat: new THREE.MeshBasicMaterial(),
      taillightMat: new THREE.MeshBasicMaterial(),
      lampGlow: { mesh: { visible: false } },
      groundMat: host.ground.material as RoadSurfaceMaterial,
    };
    world.phase = 'week';
    world.minute = 720; // noon
    applySceneTimeOfDay(todHost);
    expect(glbBuildingMats[0].emissiveIntensity).toBeCloseTo(0, 3);
    world.minute = 60; // 01:00 night
    applySceneTimeOfDay(todHost);
    expect(glbBuildingMats[0].emissiveIntensity).toBeGreaterThan(1.0);

    // Cleanup
    outline.dispose();
    for (const p of Object.values(glbBuildings)) p.dispose();
    for (const m of Object.values(glbModels)) m.release();
    for (const p of [...host.wallPools, ...host.cutawayWalls, ...host.decor]) p.dispose();
    for (const m of facadeMats) m.dispose();
    ownedTextures.dispose();
  });

  it('exposes multiple street-facing doors on multi-stoop apartment blocks and routes people to nearest/spread stoops', () => {
    const { world } = createWorld({ ...newCampaignOptions(), seed: 1928 });
    const tenements = Object.values(world.buildings).filter((b) => b.cls === 'tenement');
    const variant0 = tenements.find((b) => apartmentBuildingVariantIndex(b) === 0);
    const variant3 = tenements.find((b) => apartmentBuildingVariantIndex(b) === 3);
    const variant4 = tenements.find((b) => apartmentBuildingVariantIndex(b) === 4);
    expect(variant0).toBeDefined();
    expect(variant3).toBeDefined();
    expect(variant4).toBeDefined();

    // All lots on the same apartment block map to the same full-block variant
    const sameBlockRes = Object.values(world.buildings).find(
      (b) => b.blockId === variant0!.blockId && b.cls === 'residential',
    )!;
    expect(sameBlockRes).toBeDefined();
    expect(apartmentBuildingVariantIndex(sameBlockRes)).toBe(0);

    // 4-sided courtyard block (variant 0) exposes stoops around the entire block perimeter (8 stoops)
    const doors0 = buildingDoors(world, variant0!);
    expect(doors0.length).toBe(8);
    const doors3 = buildingDoors(world, variant3!);
    expect(doors3.length).toBe(3);

    // Nearest door picks the closest stoop
    const farEnd = doors3[2];
    const picked = nearestBuildingDoor(world, variant3!, { x: farEnd.x + 0.2, y: farEnd.y + 0.2 });
    expect(picked.x).toBeCloseTo(farEnd.x, 4);
    expect(picked.y).toBeCloseTo(farEnd.y, 4);
    expect(isAtBuildingDoor(world, variant3!, picked, 1.0)).toBe(true);

    // Exiting spreads different people across multiple stoops
    const exits = new Set([0, 1, 2].map((id) => {
      const p = exitBuildingDoor(world, variant3!, id);
      return `${p.x.toFixed(2)},${p.y.toFixed(2)}`;
    }));
    expect(exits.size).toBe(3);

    // Non-tenement single-door building preserves exact primary buildingDoor
    const shop = Object.values(world.buildings).find((b) => b.cls === 'commercial')!;
    expect(buildingDoors(world, shop)).toEqual([buildingDoor(world, shop)]);
  });
});
