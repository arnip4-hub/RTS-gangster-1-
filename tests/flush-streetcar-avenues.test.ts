import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { newCampaignOptions } from '../src/app/newGame';
import { createWorld } from '../src/sim/citygen';
import { activeBlocks, cityBlockAt, cityStreetInset, hasFootway } from '../src/sim/cityLayout';
import { CELL, LANE_OFFSET, PAVEMENT_OFFSET } from '../src/sim/constants';
import { walkRoute } from '../src/sim/movement';
import { carsAt } from '../src/sim/traffic';
import { TRAM_TRACK } from '../src/sim/trams';
import type { PathPoint } from '../src/sim/types';
import { projectedAvenueCenter, projectVehiclePoint, unprojectPoint } from '../src/render/avenueProjection';
import { BuildingPickBounds } from '../src/render/buildingPickBounds';
import { CityLandscape } from '../src/render/cityLandscape';
import {
  hydrantGeometry,
  lampGlowGeometry,
  lampPostGeometry,
  slabGeometry,
  trashCanGeometry,
  treeGeometry,
} from '../src/render/geometry';
import { InstancePool } from '../src/render/pool';
import { riverCrossing } from '../src/render/riverBanks';
import { refreshSceneStreet, type SceneBuildingsHost } from '../src/render/scene/sceneBuildings';
import { streetSurfaceHeight, visualBlockSidewalkBounds } from '../src/render/streetSurface';
import { StreetTrams } from '../src/render/streetTrams';
import { TaggedViews } from '../src/render/taggedView';
import { KERB_H } from '../src/render/util';

const world = createWorld({ ...newCampaignOptions(), seed: 404 }).world;

describe('1930s flush street-running streetcar avenues', () => {
  it('omits distant tram geometry while retaining tagged trams and audio positions', () => {
    const trams = new StreetTrams(world);
    try {
      trams.update(420);
      const sources = trams.audioSources.slice();
      const [first, second] = sources;
      expect(sources.length).toBeGreaterThan(2);
      const focus = new THREE.Vector3(first.x, 0, first.z);
      const tagged = { contains: (x: number, z: number) => x === second.x && z === second.z };
      trams.update(420, focus, 0.01, tagged);
      // Each five-layer set has the same instances. The line body is its first mesh.
      const bodies = trams.group.children.filter(mesh => mesh.name.endsWith('-0')) as THREE.InstancedMesh[];
      expect(bodies.reduce((sum, body) => sum + body.count, 0)).toBe(2);
      expect(trams.audioSources).toEqual(sources);
      expect(bodies.filter(mesh => mesh.visible)).toHaveLength(1);
    } finally {
      trams.dispose();
    }
  });

  it('removes raised avenue medians, grass, median trees & stone X-slabs and runs trams & rails 100% flush at y = 0', () => {
    const flushAvenues = activeBlocks(world).filter(
      (b) => b.layout?.use === 'avenue' && !riverCrossing(b),
    );
    expect(flushAvenues.length).toBeGreaterThan(20);
    const crossing36 = flushAvenues.find((b) => b.original?.content === 36);
    expect(crossing36).toBeDefined();

    // 1. streetSurfaceHeight is 0 across every non-bridge avenue block (centre, tracks, safety zone, and X-crossing)
    for (const blk of flushAvenues) {
      const cx = (blk.gx + 0.5) * CELL;
      const cz = (blk.gy + 0.5) * CELL;
      expect(streetSurfaceHeight(world, cx, cz)).toBe(0);
      expect(streetSurfaceHeight(world, cx + TRAM_TRACK, cz)).toBe(0);
      expect(streetSurfaceHeight(world, cx, cz - (TRAM_TRACK + 1.6))).toBe(0);
    }

    // 2. StreetTrams roll directly on flush street rails (y ≈ 0.06, never KERB_H + 0.06 = 0.40)
    const trams = new StreetTrams(world);
    trams.update(420);
    const tramMesh = trams.group.children[0] as THREE.InstancedMesh;
    const mat = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    let visibleTrams = 0;
    for (let i = 0; i < tramMesh.count; i++) {
      tramMesh.getMatrixAt(i, mat);
      if (mat.elements[0] === 0 && mat.elements[5] === 0 && mat.elements[10] === 0) continue;
      pos.setFromMatrixPosition(mat);
      visibleTrams++;
      expect(pos.y).toBeCloseTo(0.06, 4);
      expect(pos.y).toBeLessThan(0.1);
    }
    expect(visibleTrams).toBeGreaterThan(10);
    trams.dispose();

    // 3. refreshSceneStreet emits ZERO raised pavement slabs or median lamps inside flush avenue blocks,
    //    while broadening ONLY avenue-facing outer sidewalks with >= 1.2m car-lane clearance
    const pool = (geo: THREE.BufferGeometry, cap: number, color = false) =>
      new InstancePool(geo, new THREE.MeshBasicMaterial(), cap, { color });
    const pavement = pool(slabGeometry(), 2048, true);
    const lamps = pool(lampPostGeometry(), 8192);
    const lampGlow = pool(lampGlowGeometry(), 8192);
    const hydrants = pool(hydrantGeometry(), 4096);
    const trashCans = pool(trashCanGeometry(), 8192);
    const trees = pool(treeGeometry(), 4096);
    const scene = new THREE.Scene();
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(2000, 2000),
      { legacyRails: { value: 0 }, setLineNames() {}, setRoadBlocks() {} } as unknown as THREE.Material,
    );
    const host = {
      world,
      scene,
      ground,
      pavement,
      lamps,
      lampGlow,
      hydrants,
      trashCans,
      trees,
      buildingPickBounds: new BuildingPickBounds(),
      tagged: new TaggedViews(),
      streetFurniture: [],
      furnitureAt: new THREE.Vector3(Infinity, 0, Infinity),
      furnitureReach: 0,
      furnitureTagged: '',
      target: new THREE.Vector3(900, 0, 900),
      dummy: new THREE.Object3D(),
      colorScratch: new THREE.Color(),
      groundReach: () => 5000,
    } as unknown as SceneBuildingsHost;

    refreshSceneStreet(host);

    const inFlushAvenueInterior = (vx: number, vz: number, margin = 2.5) => {
      const sim = unprojectPoint(world, { x: vx, y: vz });
      const gx = Math.floor(sim.x / CELL), gy = Math.floor(sim.y / CELL);
      const blk = cityBlockAt(world, gx, gy);
      if (!blk || blk.layout?.use !== 'avenue' || riverCrossing(blk)) return false;
      return (
        sim.x > blk.gx * CELL + margin &&
        sim.x < (blk.gx + 1) * CELL - margin &&
        sim.y > blk.gy * CELL + margin &&
        sim.y < (blk.gy + 1) * CELL - margin
      );
    };

    for (let i = 0; i < pavement.count; i++) {
      pavement.mesh.getMatrixAt(i, mat);
      pos.setFromMatrixPosition(mat);
      expect(inFlushAvenueInterior(pos.x, pos.z, 1.0)).toBe(false);
    }
    for (let i = 0; i < lamps.count; i++) {
      lamps.mesh.getMatrixAt(i, mat);
      pos.setFromMatrixPosition(mat);
      expect(inFlushAvenueInterior(pos.x, pos.z, 0.5)).toBe(false);
    }

    // Verify compressed avenue outer sidewalk kerbs stay >= 2.2m clear of projected outer car lanes
    const aveCol = world.cityLayout!.original!.avenues.cols[0];
    const westNeighbor = activeBlocks(world).find((b) => b.gx === aveCol - 1 && hasFootway(b));
    expect(westNeighbor).toBeDefined();
    const westSb = visualBlockSidewalkBounds(world, westNeighbor!);
    const westOuterCarX = projectVehiclePoint(world, aveCol * CELL - LANE_OFFSET, westNeighbor!.center.y, false).x;
    expect(westOuterCarX - (westSb.x + westSb.w)).toBeGreaterThanOrEqual(2.2);

    for (const p of [pavement, lamps, lampGlow, hydrants, trashCans, trees]) p.dispose();
    ground.geometry.dispose();

    // 4. CityLandscape: zero median trees, zero grass, zero raised median stone, and zero ugly white/ochre street lines;
    //    only dark weathered Belgian-block granite trackbed (0x565450) and dark steel rails sit flush at road grade
    const landscape = new CityLandscape(world, false);
    for (const tree of landscape.trees) {
      expect(inFlushAvenueInterior(tree.x, tree.z, 0.5)).toBe(false);
    }

    let graniteTrackVertices = 0;
    let brightWireframeVertices = 0;
    for (const child of landscape.group.children) {
      if (!(child instanceof THREE.Mesh)) continue;
      const m = child.material;
      if (!(m instanceof THREE.MeshStandardMaterial)) continue;
      const hex = m.color.getHex();
      const attr = child.geometry.getAttribute('position');
      if (!attr) continue;
      for (let i = 0; i < attr.count; i++) {
        const vx = attr.getX(i), vy = attr.getY(i), vz = attr.getZ(i);
        if (!inFlushAvenueInterior(vx, vz, 3.0)) continue;
        expect(hex).not.toBe(0x7f9067);
        if (hex === 0xb8b2a2) expect(vy).toBeLessThan(KERB_H * 0.5);
        if (hex === 0x565450) {
          graniteTrackVertices++;
          expect(vy).toBeLessThan(0.03);
        }
        if (hex === 0xc8b88a || hex === 0xffffff) {
          brightWireframeVertices++;
        }
      }
    }
    expect(graniteTrackVertices).toBeGreaterThan(100);
    expect(brightWireframeVertices).toBe(0);

    // Tall boulevard lampposts have frosted milk-glass globes by day and warm glow + light pools at night
    const glassMeshes = landscape.group.children.filter(
      (c): c is THREE.Mesh =>
        c instanceof THREE.Mesh &&
        c.material instanceof THREE.MeshStandardMaterial &&
        c.material.color.getHex() === 0xd8ceb4,
    );
    expect(glassMeshes.length).toBe(1);
    expect(glassMeshes[0].geometry.getAttribute('position').count).toBeGreaterThan(1000);

    const basicGlowMeshes = landscape.group.children.filter(
      (c): c is THREE.Mesh =>
        c instanceof THREE.Mesh &&
        c.material instanceof THREE.MeshBasicMaterial &&
        (c.material.color.getHex() === 0xffdf9e || c.material.color.getHex() === 0xffd28a),
    );
    expect(basicGlowMeshes.length).toBe(2);
    expect(basicGlowMeshes.every((m) => !m.visible)).toBe(true);
    landscape.updateTimeOfDay(1, 1);
    expect(basicGlowMeshes.every((m) => m.visible)).toBe(true);
    expect((glassMeshes[0].material as THREE.MeshStandardMaterial).emissiveIntensity).toBeGreaterThan(1);
    landscape.updateTimeOfDay(0, 0);
    expect(basicGlowMeshes.every((m) => !m.visible)).toBe(true);

    landscape.dispose();
  });

  it('keeps pedestrians on real outer building sidewalks along avenues while preserving direct tram boardPos walks', () => {
    const aveRow = world.cityLayout!.original!.avenues.rows[0];
    const aveCol = world.cityLayout!.original!.avenues.cols[0];
    const paveOff = PAVEMENT_OFFSET + cityStreetInset(world);

    // Find a multi-block horizontal run along `aveRow` where row `aveRow - 1` has real footway blocks
    const fromH = { x: 4.5 * CELL, y: aveRow * CELL - paveOff };
    const toH = { x: 11.5 * CELL, y: aveRow * CELL - paveOff };
    const routeH: PathPoint[] = [fromH, ...walkRoute(fromH, toH, 17, world)];

    for (let i = 1; i < routeH.length; i++) {
      const a = routeH[i - 1], b = routeH[i];
      const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
      // Any longitudinal east-west walking segment (> 25m along X) must stay on the building row,
      // never strolling down the parallel horizontal avenue `aveRow` (perpendicular cross-avenue spans are marked `cross`).
      if (dx > 25 && dy < 4) {
        const midX = (a.x + b.x) / 2, midY = (a.y + b.y) / 2;
        expect(Math.floor(midY / CELL)).not.toBe(aveRow);
        const blk = cityBlockAt(world, Math.floor(midX / CELL), Math.floor(midY / CELL));
        if (blk?.layout?.use === 'avenue') {
          // Only perpendicular crossing over a vertical avenue (never walking longitudinally along an E-W avenue)
          expect([35, 36, 37]).toContain(blk.original?.content);
        } else {
          expect(blk && hasFootway(blk)).toBe(true);
        }
      }
    }

    // Also test a walker starting on the avenue-facing corner and walking 6 blocks along a vertical avenue
    const fromV = { x: aveCol * CELL - paveOff, y: 3.5 * CELL };
    const toV = { x: aveCol * CELL - paveOff, y: 10.5 * CELL };
    const routeV: PathPoint[] = [fromV, ...walkRoute(fromV, toV, 24, world)];
    for (let i = 1; i < routeV.length; i++) {
      const a = routeV[i - 1], b = routeV[i];
      const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
      if (dy > 25 && dx < 4) {
        const midX = (a.x + b.x) / 2, midY = (a.y + b.y) / 2;
        expect(Math.floor(midX / CELL)).not.toBe(aveCol);
        const blk = cityBlockAt(world, Math.floor(midX / CELL), Math.floor(midY / CELL));
        if (blk?.layout?.use === 'avenue') {
          // Only perpendicular crossing over a horizontal avenue (never walking longitudinally along a N-S avenue)
          expect([34, 36, 41]).toContain(blk.original?.content);
        } else {
          expect(blk && hasFootway(blk)).toBe(true);
        }
      }
    }

    // Direct walk to/from a tram safety-zone boardPos inside the avenue remains intact
    const boardPos = { x: 8 * CELL, y: (aveRow + 0.5) * CELL - (TRAM_TRACK + 1.6) };
    const toBoard = walkRoute(fromH, boardPos, 31, world);
    expect(toBoard.at(-1)).toEqual(boardPos);
    const fromBoard = walkRoute(boardPos, toH, 31, world);
    expect(fromBoard.at(-1)).toEqual(toH);
  });

  it('keeps sim traffic pure at ±LANE_OFFSET while projecting avenue cars into well-separated visual lanes alongside streetcars', () => {
    const aveCols = new Set(world.cityLayout!.original!.avenues.cols);
    const aveRows = new Set(world.cityLayout!.original!.avenues.rows);

    let outerLaneVisualSamples = 0;
    let innerTramSideVisualSamples = 0;

    for (const minute of [60, 240, 510, 840, 1320]) {
      for (const c of carsAt(world, minute)) {
        expect(Math.round((c.axisX ? c.y : c.x) / CELL)).toBe(c.line);
        expect(Math.abs((c.axisX ? c.y : c.x) - c.line * CELL)).toBeLessThanOrEqual(LANE_OFFSET * 2.1);

        const vp = projectVehiclePoint(world, c.x, c.y, c.axisX);
        if (c.axisX && (aveRows.has(c.line) || aveRows.has(c.line - 1))) {
          const aveRow = aveRows.has(c.line) ? c.line : c.line - 1;
          const vCenter = projectedAvenueCenter(world, 'y', aveRow);
          const distFromCenter = Math.abs(vp.y - vCenter);
          expect(distFromCenter - TRAM_TRACK).toBeGreaterThanOrEqual(3.6);
          if (distFromCenter > 7.7) outerLaneVisualSamples++;
          else innerTramSideVisualSamples++;
        } else if (!c.axisX && (aveCols.has(c.line) || aveCols.has(c.line - 1))) {
          const aveCol = aveCols.has(c.line) ? c.line : c.line - 1;
          const vCenter = projectedAvenueCenter(world, 'x', aveCol);
          const distFromCenter = Math.abs(vp.x - vCenter);
          expect(distFromCenter - TRAM_TRACK).toBeGreaterThanOrEqual(3.6);
          if (distFromCenter > 7.7) outerLaneVisualSamples++;
          else innerTramSideVisualSamples++;
        }
      }
    }

    expect(outerLaneVisualSamples).toBeGreaterThan(0);
    expect(innerTramSideVisualSamples).toBeGreaterThan(0);
  });
});
