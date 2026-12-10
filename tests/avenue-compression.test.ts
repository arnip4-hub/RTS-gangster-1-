import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { defaultGameOptions, newCampaignOptions } from '../src/app/newGame';
import {
  hasAvenueCompression,
  projectedAvenueCenter,
  projectedCitySize,
  projectPoint,
  projectRect,
  projectVehiclePoint,
  projectX,
  projectY,
  unprojectPoint,
} from '../src/render/avenueProjection';
import { riverCrossing } from '../src/render/riverBanks';
import { pickGroundPoint, pickScene, type ScenePickingHost } from '../src/render/scene/scenePicking';
import { visualBlockSidewalkBounds } from '../src/render/streetSurface';
import { StreetTrams } from '../src/render/streetTrams';
import { r01 } from '../src/render/util';
import { createWorld } from '../src/sim/citygen';
import { activeBlocks, blockRect, cityBlockAt, hasFootway } from '../src/sim/cityLayout';
import { CELL, LANE_OFFSET } from '../src/sim/constants';
import { Sim } from '../src/sim/sim';
import { TRAM_TRACK } from '../src/sim/trams';

const originalWorld = createWorld({ ...newCampaignOptions(), seed: 404 }).world;

describe('1930s Bijective Avenue Axis Compression & Picking Round-Trip', () => {
  it('stays exact identity on compact cities and is strictly monotonic & bijective within 1e-6m across 500 sampled points on 40x32 cities', () => {
    const compact = new Sim({ ...defaultGameOptions(), seed: 77, citySize: 10 }).world;
    expect(hasAvenueCompression(compact)).toBe(false);
    expect(projectPoint(compact, { x: 123.45, y: 234.56 })).toEqual({ x: 123.45, y: 234.56 });
    expect(unprojectPoint(compact, { x: 123.45, y: 234.56 })).toEqual({ x: 123.45, y: 234.56 });

    expect(hasAvenueCompression(originalWorld)).toBe(true);
    const maxSimX = originalWorld.gridW * CELL;
    const maxSimY = originalWorld.gridH * CELL;

    // Strict monotonicity along both X and Y axes
    let prevVx = -Infinity;
    for (let sx = 0; sx <= maxSimX; sx += 1.5) {
      const vx = projectX(originalWorld, sx);
      expect(vx).toBeGreaterThan(prevVx);
      prevVx = vx;
    }
    let prevVy = -Infinity;
    for (let sy = 0; sy <= maxSimY; sy += 1.5) {
      const vy = projectY(originalWorld, sy);
      expect(vy).toBeGreaterThan(prevVy);
      prevVy = vy;
    }

    // 500 deterministic points across blocks, sidewalks, cross-streets, and avenue interiors
    for (let i = 0; i < 500; i++) {
      const pt = {
        x: r01(i, 701) * maxSimX,
        y: r01(i, 702) * maxSimY,
      };
      const projected = projectPoint(originalWorld, pt);
      const roundTrip = unprojectPoint(originalWorld, projected);
      expect(Math.abs(roundTrip.x - pt.x)).toBeLessThan(1e-6);
      expect(Math.abs(roundTrip.y - pt.y)).toBeLessThan(1e-6);
    }
  });

  it('preserves exact 1:1 non-avenue block dimensions while compressing visual kerb-to-kerb avenue widths to 22m..27m', () => {
    for (const blk of activeBlocks(originalWorld)) {
      if (blk.layout?.use === 'avenue' || blk.layout?.use === 'water') continue;
      const raw = blockRect(blk);
      const proj = projectRect(originalWorld, raw);
      expect(Math.abs(proj.w - raw.w)).toBeLessThan(1e-6);
      expect(Math.abs(proj.h - raw.h)).toBeLessThan(1e-6);
      if ((blk.layout?.spanX ?? 1) === 1 && (blk.layout?.spanY ?? 1) === 1) {
        expect(Math.abs(proj.w - 34)).toBeLessThan(1e-6);
        expect(Math.abs(proj.h - 34)).toBeLessThan(1e-6);
      }
    }

    // Check visual kerb-to-kerb gap across every vertical avenue column
    for (const col of originalWorld.cityLayout!.original!.avenues.cols) {
      let checked = 0;
      for (let gy = 0; gy < originalWorld.gridH; gy++) {
        const aveBlk = cityBlockAt(originalWorld, col, gy);
        const leftBlk = cityBlockAt(originalWorld, col - 1, gy);
        const rightBlk = cityBlockAt(originalWorld, col + 1, gy);
        if (!aveBlk || riverCrossing(aveBlk)) continue;
        if (!leftBlk || !rightBlk || !hasFootway(leftBlk) || !hasFootway(rightBlk)) continue;
        const leftSb = visualBlockSidewalkBounds(originalWorld, leftBlk);
        const rightSb = visualBlockSidewalkBounds(originalWorld, rightBlk);
        const kerbToKerb = rightSb.x - (leftSb.x + leftSb.w);
        expect(kerbToKerb).toBeGreaterThanOrEqual(22.0);
        expect(kerbToKerb).toBeLessThanOrEqual(27.0);
        checked++;
      }
      expect(checked).toBeGreaterThan(0);
    }

    // Check visual kerb-to-kerb gap across every horizontal avenue row
    for (const row of originalWorld.cityLayout!.original!.avenues.rows) {
      let checked = 0;
      for (let gx = 0; gx < originalWorld.gridW; gx++) {
        const aveBlk = cityBlockAt(originalWorld, gx, row);
        const northBlk = cityBlockAt(originalWorld, gx, row - 1);
        const southBlk = cityBlockAt(originalWorld, gx, row + 1);
        if (!aveBlk || riverCrossing(aveBlk)) continue;
        if (!northBlk || !southBlk || !hasFootway(northBlk) || !hasFootway(southBlk)) continue;
        const northSb = visualBlockSidewalkBounds(originalWorld, northBlk);
        const southSb = visualBlockSidewalkBounds(originalWorld, southBlk);
        const kerbToKerb = southSb.y - (northSb.y + northSb.h);
        expect(kerbToKerb).toBeGreaterThanOrEqual(22.0);
        expect(kerbToKerb).toBeLessThanOrEqual(27.0);
        checked++;
      }
      expect(checked).toBeGreaterThan(0);
    }
  });

  it('keeps projected trams at ±1.55m and opposing avenue car lanes >= 2.8m apart and >= 2.2m clear of trams & kerbs', () => {
    const tramHalfBody = 1.2; // WIDTH = 2.4m in StreetTrams
    const tramOuterEnvelope = TRAM_TRACK + tramHalfBody; // 2.75m from projected avenue centre

    // 1. Verify live StreetTrams instances sit at exact ±1.55m around projected avenue centrelines
    const trams = new StreetTrams(originalWorld);
    trams.update(315);
    const tramMesh = trams.group.children[0] as THREE.InstancedMesh;
    const mat = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const aveColCenters = originalWorld.cityLayout!.original!.avenues.cols.map((c) =>
      projectedAvenueCenter(originalWorld, 'x', c),
    );
    const aveRowCenters = originalWorld.cityLayout!.original!.avenues.rows.map((r) =>
      projectedAvenueCenter(originalWorld, 'y', r),
    );
    let checkedTrams = 0;
    for (let i = 0; i < tramMesh.count; i++) {
      tramMesh.getMatrixAt(i, mat);
      if (mat.elements[0] === 0 && mat.elements[5] === 0 && mat.elements[10] === 0) continue;
      pos.setFromMatrixPosition(mat);
      const bestXDiff = Math.min(...aveColCenters.map((cx) => Math.abs(Math.abs(pos.x - cx) - TRAM_TRACK)));
      const bestZDiff = Math.min(...aveRowCenters.map((cz) => Math.abs(Math.abs(pos.z - cz) - TRAM_TRACK)));
      expect(Math.min(bestXDiff, bestZDiff)).toBeLessThan(1e-4);
      checkedTrams++;
    }
    expect(checkedTrams).toBeGreaterThan(10);
    trams.dispose();

    // 2. Verify avenue-flank car lanes along vertical avenues
    for (const col of originalWorld.cityLayout!.original!.avenues.cols) {
      const vCenter = projectedAvenueCenter(originalWorld, 'x', col);
      const sampleY = 6.5 * CELL;
      const westOuter = projectVehiclePoint(originalWorld, col * CELL - LANE_OFFSET, sampleY, false).x;
      const westInner = projectVehiclePoint(originalWorld, col * CELL + LANE_OFFSET, sampleY, false).x;
      const eastInner = projectVehiclePoint(originalWorld, (col + 1) * CELL - LANE_OFFSET, sampleY, false).x;
      const eastOuter = projectVehiclePoint(originalWorld, (col + 1) * CELL + LANE_OFFSET, sampleY, false).x;

      // Opposing lane separation on each carriageway >= 2.8m
      expect(westInner - westOuter).toBeGreaterThanOrEqual(2.8);
      expect(eastOuter - eastInner).toBeGreaterThanOrEqual(2.8);

      // Clearance from tram body outer envelope (±2.75m) >= 2.2m
      expect((vCenter - tramOuterEnvelope) - westInner).toBeGreaterThanOrEqual(2.2);
      expect(eastInner - (vCenter + tramOuterEnvelope)).toBeGreaterThanOrEqual(2.2);

      // Clearance from outer sidewalk kerbs >= 2.2m
      for (let gy = 0; gy < originalWorld.gridH; gy++) {
        const leftBlk = cityBlockAt(originalWorld, col - 1, gy);
        const rightBlk = cityBlockAt(originalWorld, col + 1, gy);
        if (leftBlk && hasFootway(leftBlk)) {
          const leftKerb = visualBlockSidewalkBounds(originalWorld, leftBlk);
          expect(westOuter - (leftKerb.x + leftKerb.w)).toBeGreaterThanOrEqual(2.2);
          break;
        }
        if (rightBlk && hasFootway(rightBlk)) {
          const rightKerb = visualBlockSidewalkBounds(originalWorld, rightBlk);
          expect(rightKerb.x - eastOuter).toBeGreaterThanOrEqual(2.2);
          break;
        }
      }
    }

    // 3. Verify avenue-flank car lanes along horizontal avenues
    for (const row of originalWorld.cityLayout!.original!.avenues.rows) {
      const vCenter = projectedAvenueCenter(originalWorld, 'y', row);
      const sampleX = 8.5 * CELL;
      const northOuter = projectVehiclePoint(originalWorld, sampleX, row * CELL - LANE_OFFSET, true).y;
      const northInner = projectVehiclePoint(originalWorld, sampleX, row * CELL + LANE_OFFSET, true).y;
      const southInner = projectVehiclePoint(originalWorld, sampleX, (row + 1) * CELL - LANE_OFFSET, true).y;
      const southOuter = projectVehiclePoint(originalWorld, sampleX, (row + 1) * CELL + LANE_OFFSET, true).y;

      expect(northInner - northOuter).toBeGreaterThanOrEqual(2.8);
      expect(southOuter - southInner).toBeGreaterThanOrEqual(2.8);
      expect((vCenter - tramOuterEnvelope) - northInner).toBeGreaterThanOrEqual(2.2);
      expect(southInner - (vCenter + tramOuterEnvelope)).toBeGreaterThanOrEqual(2.2);
    }
  });

  it('unprojects 3D ground raycast hits back into exact simulation coordinates and block IDs', () => {
    const { width: projW, height: projH } = projectedCitySize(originalWorld);
    const groundGeo = new THREE.PlaneGeometry(projW, projH);
    groundGeo.rotateX(-Math.PI / 2);
    const ground = new THREE.Mesh(groundGeo, new THREE.MeshBasicMaterial());
    ground.position.set(projW / 2, 0, projH / 2);
    ground.updateMatrixWorld(true);

    // Top-down orthographic camera looking at a shifted urban block beyond several avenues
    const targetBlk = activeBlocks(originalWorld).find(
      (b) => b.gx > 22 && b.gy > 18 && b.layout?.use === 'urban',
    )!;
    expect(targetBlk).toBeDefined();
    const vCenter = projectPoint(originalWorld, targetBlk.center);
    expect(Math.abs(vCenter.x - targetBlk.center.x)).toBeGreaterThan(30);

    const camera = new THREE.OrthographicCamera(-100, 100, 100, -100, 1, 1000);
    camera.position.set(vCenter.x, 400, vCenter.y);
    camera.up.set(0, 0, -1);
    camera.lookAt(vCenter.x, 0, vCenter.y);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);

    const host = {
      world: originalWorld,
      camera,
      ground,
      raycaster: new THREE.Raycaster(),
      pointer: new THREE.Vector2(),
      projScratch: new THREE.Vector3(),
      streetsOpen: false,
      agentMesh: { count: 0 },
      picks: { mesh: { count: 0 } },
    } as unknown as ScenePickingHost;

    const rect = { left: 0, top: 0, width: 200, height: 200 } as DOMRect;
    const pt = pickGroundPoint(host, 100, 100, rect);
    expect(pt).not.toBeNull();
    expect(pt!.x).toBeCloseTo(targetBlk.center.x, 3);
    expect(pt!.y).toBeCloseTo(targetBlk.center.y, 3);

    const pick = pickScene(host, 100, 100, rect);
    expect(pick.blockId).toBe(targetBlk.id);
    expect(pick.point.x).toBeCloseTo(targetBlk.center.x, 3);
    expect(pick.point.y).toBeCloseTo(targetBlk.center.y, 3);

    groundGeo.dispose();
    (ground.material as THREE.Material).dispose();
  });
});
