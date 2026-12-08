import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { newCampaignOptions } from '../src/app/newGame';
import { createWorld } from '../src/sim/citygen';
import { activeBlocks, blockRect, cityBlockAt, cityStreetInset, hasFootway } from '../src/sim/cityLayout';
import { CELL, LANE_OFFSET, PAVEMENT_OFFSET, STREET_WIDTH } from '../src/sim/constants';
import { walkRoute } from '../src/sim/movement';
import { carsAt } from '../src/sim/traffic';
import { TRAM_TRACK } from '../src/sim/trams';
import type { PathPoint } from '../src/sim/types';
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
import { avenueSidewalkExtra, blockSidewalkBounds, streetSurfaceHeight } from '../src/render/streetSurface';
import { StreetTrams } from '../src/render/streetTrams';
import { TaggedViews } from '../src/render/taggedView';
import { KERB_H, paveWidth } from '../src/render/util';

const world = createWorld({ ...newCampaignOptions(), seed: 404 }).world;

describe('1930s flush street-running streetcar avenues', () => {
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

    const inFlushAvenueInterior = (x: number, z: number, margin = 2.5) => {
      const gx = Math.floor(x / CELL), gy = Math.floor(z / CELL);
      const blk = cityBlockAt(world, gx, gy);
      if (!blk || blk.layout?.use !== 'avenue' || riverCrossing(blk)) return false;
      return (
        x > blk.gx * CELL + margin &&
        x < (blk.gx + 1) * CELL - margin &&
        z > blk.gy * CELL + margin &&
        z < (blk.gy + 1) * CELL - margin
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

    // Verify outer sidewalk broadening & strict >= 1.2m clearance from outer car lane
    const extra = avenueSidewalkExtra(world);
    expect(extra).toBeGreaterThan(0.5);
    const kerbClearFromLine = STREET_WIDTH / 2 + cityStreetInset(world) - paveWidth(world) - extra;
    expect(kerbClearFromLine - LANE_OFFSET).toBeGreaterThanOrEqual(1.2 - 1e-6);

    const borderingBlock = activeBlocks(world).find((b) => {
      if (!hasFootway(b)) return false;
      const sb = blockSidewalkBounds(world, b);
      return sb.westPad > 0 || sb.eastPad > 0 || sb.northPad > 0 || sb.southPad > 0;
    });
    expect(borderingBlock).toBeDefined();
    const sb = blockSidewalkBounds(world, borderingBlock!);
    const r = blockRect(borderingBlock!);
    expect(sb.w > r.w + 2 * paveWidth(world) || sb.h > r.h + 2 * paveWidth(world)).toBe(true);

    for (const p of [pavement, lamps, lampGlow, hydrants, trashCans, trees]) p.dispose();
    ground.geometry.dispose();

    // 4. CityLandscape: zero median trees, zero grass, zero raised median stone in avenue blocks;
    //    flush Belgian-block granite trackbed (0x6f6b66) and safety-zone paint (0xc8b88a) present at road grade
    const landscape = new CityLandscape(world, false);
    for (const tree of landscape.trees) {
      expect(inFlushAvenueInterior(tree.x, tree.z, 0.5)).toBe(false);
    }

    let graniteTrackVertices = 0;
    let safetyZonePaintVertices = 0;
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
        // Zero park grass (0x7f9067) or raised civic stone (0xb8b2a2 at KERB_H) inside flush avenues
        expect(hex).not.toBe(0x7f9067);
        if (hex === 0xb8b2a2) expect(vy).toBeLessThan(KERB_H * 0.5);
        if (hex === 0x6f6b66) {
          graniteTrackVertices++;
          expect(vy).toBeLessThan(0.03);
        }
        if (hex === 0xc8b88a) {
          safetyZonePaintVertices++;
          expect(vy).toBeLessThan(0.03);
        }
      }
    }
    expect(graniteTrackVertices).toBeGreaterThan(100);
    expect(safetyZonePaintVertices).toBeGreaterThan(80);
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
          // Crossing perpendicularly over a vertical avenue must be flagged as a street crossing
          expect(blk.original?.content).toBe(35);
          expect(b.cross).toBeGreaterThan(0);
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
          // Crossing perpendicularly over a horizontal avenue must be flagged as a street crossing
          expect([34, 41]).toContain(blk.original?.content);
          expect(b.cross).toBeGreaterThan(0);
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

  it('distributes ambient avenue cars across multi-lane boulevard tiers alongside the streetcars without encroaching on TRAM_TRACK', () => {
    const aveCols = new Set(world.cityLayout!.original!.avenues.cols);
    const aveRows = new Set(world.cityLayout!.original!.avenues.rows);

    let outerLaneSamples = 0;
    let midAvenueSamples = 0;
    let innerTramSideSamples = 0;

    for (const minute of [60, 240, 510, 840, 1320]) {
      for (const c of carsAt(world, minute)) {
        expect(Math.round((c.axisX ? c.y : c.x) / CELL)).toBe(c.line);
        const gx = Math.floor(c.x / CELL), gy = Math.floor(c.y / CELL);
        const blk = cityBlockAt(world, gx, gy);
        if (blk?.layout?.use === 'avenue' && !riverCrossing(blk)) {
          // Verify car stays >= 3.6m clear of the avenue's central TRAM_TRACK rails
          if (aveRows.has(blk.gy) && c.axisX) {
            const centerDist = Math.abs(c.y - (blk.gy + 0.5) * CELL);
            expect(centerDist - TRAM_TRACK).toBeGreaterThanOrEqual(3.6);
          }
          if (aveCols.has(blk.gx) && !c.axisX) {
            const centerDist = Math.abs(c.x - (blk.gx + 0.5) * CELL);
            expect(centerDist - TRAM_TRACK).toBeGreaterThanOrEqual(3.6);
          }
        }

        const flanksAve = c.axisX
          ? aveRows.has(c.line) || aveRows.has(c.line - 1)
          : aveCols.has(c.line) || aveCols.has(c.line - 1);
        if (!flanksAve) continue;
        const off = Math.abs((c.axisX ? c.y : c.x) - c.line * CELL);
        if (off < 3.5) outerLaneSamples++;
        else if (off < 11.5) midAvenueSamples++;
        else innerTramSideSamples++;
      }
    }

    expect(outerLaneSamples).toBeGreaterThan(0);
    expect(midAvenueSamples).toBeGreaterThan(0);
    expect(innerTramSideSamples).toBeGreaterThan(0);
  });
});
