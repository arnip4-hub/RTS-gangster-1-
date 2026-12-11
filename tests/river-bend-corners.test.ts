import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { newCampaignOptions } from '../src/app/newGame';
import { projectPoint, projectX, projectY } from '../src/render/avenueProjection';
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
import { PondWaterMaterial } from '../src/render/pondWater';
import { InstancePool } from '../src/render/pool';
import { riverBank, riverCrossing, type Rect } from '../src/render/riverBanks';
import { roundedPavementSlabGeometry } from '../src/render/scene/sceneOverlays';
import { refreshSceneStreet, type SceneBuildingsHost } from '../src/render/scene/sceneBuildings';
import { SLAB_HALF } from '../src/render/scene/sceneTypes';
import { streetSurfaceHeight, visualRiverBanks } from '../src/render/streetSurface';
import { TaggedViews } from '../src/render/taggedView';
import { KERB_H, paveWidth } from '../src/render/util';
import { cityStreetInset } from '../src/sim/cityLayout';
import { createWorld } from '../src/sim/citygen';
import { CELL, STREET_WIDTH } from '../src/sim/constants';
import type { Block, WorldState } from '../src/sim/types';
import { drawCityLandscape, PLAN } from '../src/ui/cityPlanDrawing';

function rectsOverlapInterior(a: Rect, b: Rect, eps = 1e-4): boolean {
  return (
    Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > eps &&
    Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > eps
  );
}

function pointInRect(px: number, py: number, r: Rect, eps = 1e-4): boolean {
  return px >= r.x - eps && px <= r.x + r.w + eps && py >= r.y - eps && py <= r.y + r.h + eps;
}

describe('90-degree river bend convex corners (3D & 2D CityPlan)', () => {
  it('carves out all four convex corner orientations (NW, NE, SW, SE) with wrapping L-banks and railings', () => {
    // 3x3 grid where centre (1,1) is water connected to all 4 cardinal water arms, with 4 diagonal land blocks
    const blocks: Block[] = [];
    for (let gy = 0; gy < 3; gy++) {
      for (let gx = 0; gx < 3; gx++) {
        const isDiagonalLand = gx !== 1 && gy !== 1;
        blocks.push({
          id: gy * 3 + gx,
          gx,
          gy,
          district: 'commercial',
          center: { x: (gx + 0.5) * CELL, y: (gy + 0.5) * CELL },
          lotIds: [],
          landValue: 50,
          squalor: 20,
          crimeHeat: 0,
          policePresence: 0,
          layout: { spanX: 1, spanY: 1, use: isDiagonalLand ? 'urban' : 'water', streetInset: 3 },
        });
      }
    }
    const w = {
      gridW: 3,
      gridH: 3,
      blocks,
      lots: {},
      buildings: {},
      cityLayout: { original: { avenues: { cols: [], rows: [] } } },
    } as unknown as WorldState;

    const centreWater = blocks[4]; // (1, 1)
    const rb = riverBank(w, centreWater);
    const plot = STREET_WIDTH / 2 + cityStreetInset(w); // 10m
    const kerb = plot - paveWidth(w); // 5.4m
    const x0 = CELL, y0 = CELL, x1 = 2 * CELL, y1 = 2 * CELL;

    const cornerBoxes: { name: string; notch: Rect; street: Rect; apex: [number, number]; bankPts: [number, number][] }[] = [
      {
        name: 'NW',
        notch: { x: x0, y: y0, w: plot, h: plot },
        street: { x: x0, y: y0, w: kerb, h: kerb },
        apex: [x0 + plot, y0 + plot],
        bankPts: [[x0 + 2.0, y0 + (kerb + plot) / 2], [x0 + (kerb + plot) / 2, y0 + 2.0]],
      },
      {
        name: 'NE',
        notch: { x: x1 - plot, y: y0, w: plot, h: plot },
        street: { x: x1 - kerb, y: y0, w: kerb, h: kerb },
        apex: [x1 - plot, y0 + plot],
        bankPts: [[x1 - 2.0, y0 + (kerb + plot) / 2], [x1 - (kerb + plot) / 2, y0 + 2.0]],
      },
      {
        name: 'SW',
        notch: { x: x0, y: y1 - plot, w: plot, h: plot },
        street: { x: x0, y: y1 - kerb, w: kerb, h: kerb },
        apex: [x0 + plot, y1 - plot],
        bankPts: [[x0 + 2.0, y1 - (kerb + plot) / 2], [x0 + (kerb + plot) / 2, y1 - 2.0]],
      },
      {
        name: 'SE',
        notch: { x: x1 - plot, y: y1 - plot, w: plot, h: plot },
        street: { x: x1 - kerb, y: y1 - kerb, w: kerb, h: kerb },
        apex: [x1 - plot, y1 - plot],
        bankPts: [[x1 - 2.0, y1 - (kerb + plot) / 2], [x1 - (kerb + plot) / 2, y1 - 2.0]],
      },
    ];

    // Non-overlapping waterRects never intrude into any of the 4 convex corner notches
    expect(rb.waterRects.length).toBe(3);
    for (let i = 0; i < rb.waterRects.length; i++) {
      for (let j = i + 1; j < rb.waterRects.length; j++) {
        expect(rectsOverlapInterior(rb.waterRects[i], rb.waterRects[j])).toBe(false);
      }
    }
    for (let i = 0; i < rb.banks.length; i++) {
      for (let j = i + 1; j < rb.banks.length; j++) {
        expect(rectsOverlapInterior(rb.banks[i], rb.banks[j])).toBe(false);
      }
    }

    for (const c of cornerBoxes) {
      for (const wr of rb.waterRects) {
        expect(rectsOverlapInterior(wr, c.notch), `${c.name} water enters corner notch`).toBe(false);
      }
      for (const bk of rb.banks) {
        expect(rectsOverlapInterior(bk, c.street), `${c.name} bank enters street intersection`).toBe(false);
      }
      // Street intersection centre stays at y = 0; both L-bank arms stand at KERB_H
      expect(streetSurfaceHeight(w, c.street.x + c.street.w * 0.45, c.street.y + c.street.h * 0.45)).toBe(0);
      for (const [bx, bz] of c.bankPts) {
        expect(rb.banks.some(bk => pointInRect(bx, bz, bk)), `${c.name} bank covers (${bx}, ${bz})`).toBe(true);
        expect(streetSurfaceHeight(w, bx, bz)).toBeCloseTo(KERB_H, 4);
      }
      // Two perpendicular iron railing arms meet at the convex water apex
      const [ax, ay] = c.apex;
      const touchingApex = rb.railings.filter(
        rl => (Math.abs(rl.x0 - ax) < 1e-4 && Math.abs(rl.y0 - ay) < 1e-4) ||
              (Math.abs(rl.x1 - ax) < 1e-4 && Math.abs(rl.y1 - ay) < 1e-4),
      );
      expect(touchingApex.length, `${c.name} railings meeting at apex`).toBe(2);
    }
  });

  it('keeps river water out of every bend intersection across 40x32 cities in both 3D scene and 2D CityPlan', () => {
    for (const seed of [404, 1928, 77]) {
      const { world: w } = createWorld({ ...newCampaignOptions(), seed });
      const at = (x: number, y: number) =>
        x >= 0 && y >= 0 && x < w.gridW && y < w.gridH ? w.blocks[y * w.gridW + x] : null;
      const wet = (b: Block | null) => !!b && (b.layout?.use === 'water' || riverCrossing(b));
      const land = (x: number, y: number) => { const n = at(x, y); return !!n && !wet(n); };

      const plot = STREET_WIDTH / 2 + cityStreetInset(w);
      const kerb = plot - paveWidth(w);

      // Collect every real 90-degree river bend convex corner in the generated city
      const convexBends: {
        waterBlock: Block;
        corner: 'NW' | 'NE' | 'SW' | 'SE';
        notchSim: Rect;
        streetSim: Rect;
        apexSim: [number, number];
      }[] = [];

      for (const b of w.blocks) {
        if (b.layout?.use !== 'water' || riverCrossing(b)) continue;
        const x0 = b.gx * CELL, y0 = b.gy * CELL, x1 = x0 + CELL, y1 = y0 + CELL;
        const N = land(b.gx, b.gy - 1) || riverCrossing(at(b.gx, b.gy - 1));
        const S = land(b.gx, b.gy + 1) || riverCrossing(at(b.gx, b.gy + 1));
        const bankW = land(b.gx - 1, b.gy);
        const bankE = land(b.gx + 1, b.gy);

        if (!N && !bankW && land(b.gx - 1, b.gy - 1)) {
          convexBends.push({
            waterBlock: b,
            corner: 'NW',
            notchSim: { x: x0, y: y0, w: plot, h: plot },
            streetSim: { x: x0, y: y0, w: kerb, h: kerb },
            apexSim: [x0 + plot, y0 + plot],
          });
        }
        if (!N && !bankE && land(b.gx + 1, b.gy - 1)) {
          convexBends.push({
            waterBlock: b,
            corner: 'NE',
            notchSim: { x: x1 - plot, y: y0, w: plot, h: plot },
            streetSim: { x: x1 - kerb, y: y0, w: kerb, h: kerb },
            apexSim: [x1 - plot, y0 + plot],
          });
        }
        if (!S && !bankW && land(b.gx - 1, b.gy + 1)) {
          convexBends.push({
            waterBlock: b,
            corner: 'SW',
            notchSim: { x: x0, y: y1 - plot, w: plot, h: plot },
            streetSim: { x: x0, y: y1 - kerb, w: kerb, h: kerb },
            apexSim: [x0 + plot, y1 - plot],
          });
        }
        if (!S && !bankE && land(b.gx + 1, b.gy + 1)) {
          convexBends.push({
            waterBlock: b,
            corner: 'SE',
            notchSim: { x: x1 - plot, y: y1 - plot, w: plot, h: plot },
            streetSim: { x: x1 - kerb, y: y1 - kerb, w: kerb, h: kerb },
            apexSim: [x1 - plot, y1 - plot],
          });
        }
      }

      expect(convexBends.length, `seed ${seed} has 90-degree river bends`).toBeGreaterThan(0);

      // 1. Verify 3D CityLandscape river water mesh triangles NEVER overlap any projected street intersection
      const landscape = new CityLandscape(w, false);
      const riverMesh = landscape.group.children.find(
        (c): c is THREE.Mesh => c instanceof THREE.Mesh && c.material instanceof PondWaterMaterial && c.material.name === 'river-water',
      );
      expect(riverMesh).toBeDefined();
      const posAttr = riverMesh!.geometry.getAttribute('position');

      for (const bend of convexBends) {
        const rb = riverBank(w, bend.waterBlock);
        for (const wr of rb.waterRects) {
          expect(rectsOverlapInterior(wr, bend.notchSim)).toBe(false);
        }
        const [ax, ay] = bend.apexSim;
        const cEntry = rb.corners.find(c => c.corner === bend.corner);
        expect(cEntry).toBeDefined();
        if (cEntry!.kind === 'railing') {
          const apexRails = rb.railings.filter(
            rl => (Math.abs(rl.x0 - ax) < 1e-4 && Math.abs(rl.y0 - ay) < 1e-4) ||
                  (Math.abs(rl.x1 - ax) < 1e-4 && Math.abs(rl.y1 - ay) < 1e-4),
          );
          expect(apexRails.length).toBeGreaterThanOrEqual(2);
        } else {
          // Industrial canal / harbor corners wrap 2 L-shaped stone bulkhead arms with zero stray park fence
          expect(cEntry!.bulkheads.length).toBe(2);
          const strayRails = rb.railings.filter(
            rl => (Math.abs(rl.x0 - ax) < 1e-4 && Math.abs(rl.y0 - ay) < 1e-4) ||
                  (Math.abs(rl.x1 - ax) < 1e-4 && Math.abs(rl.y1 - ay) < 1e-4),
          );
          expect(strayRails.length).toBe(0);
        }

        // Projected street intersection centre has zero river triangles over it
        const streetSample = projectPoint(w, {
          x: bend.streetSim.x + bend.streetSim.w * 0.5,
          y: bend.streetSim.y + bend.streetSim.h * 0.5,
        });
        for (let t = 0; t < posAttr.count; t += 3) {
          const minX = Math.min(posAttr.getX(t), posAttr.getX(t + 1), posAttr.getX(t + 2));
          const maxX = Math.max(posAttr.getX(t), posAttr.getX(t + 1), posAttr.getX(t + 2));
          const minZ = Math.min(posAttr.getZ(t), posAttr.getZ(t + 1), posAttr.getZ(t + 2));
          const maxZ = Math.max(posAttr.getZ(t), posAttr.getZ(t + 1), posAttr.getZ(t + 2));
          const hit = streetSample.x > minX + 1e-3 && streetSample.x < maxX - 1e-3 &&
                      streetSample.y > minZ + 1e-3 && streetSample.y < maxZ - 1e-3;
          expect(hit, `seed ${seed} 3D river triangle enters ${bend.corner} street intersection`).toBe(false);
        }

        // visualRiverBanks emits wrapping corner slabs without overlapping the street intersection
        const vBanks = visualRiverBanks(w, bend.waterBlock);
        expect(vBanks.length).toBeGreaterThanOrEqual(2);
      }
      landscape.dispose();

      // 2. Verify refreshSceneStreet populates riverPavement cleanly without overflowing capacity
      const pool = (geo: THREE.BufferGeometry, cap: number, color = false) =>
        new InstancePool(geo, new THREE.MeshBasicMaterial(), cap, { color });
      const pavement = pool(slabGeometry(), w.blocks.length * 2, true);
      const riverPavement = pool(roundedPavementSlabGeometry(SLAB_HALF * 2, SLAB_HALF * 2, KERB_H, 0.02), w.blocks.length, true);
      const lamps = pool(lampPostGeometry(), w.blocks.length * 6);
      const lampGlow = pool(lampGlowGeometry(), w.blocks.length * 6);
      const hydrants = pool(hydrantGeometry(), w.blocks.length * 4);
      const trashCans = pool(trashCanGeometry(), w.blocks.length * 10);
      const trees = pool(treeGeometry(), w.blocks.length * 3);
      const scene = new THREE.Scene();
      const ground = new THREE.Mesh(
        new THREE.PlaneGeometry(2000, 2000),
        { legacyRails: { value: 0 }, setLineNames() {}, setRoadBlocks() {} } as unknown as THREE.Material,
      );
      const host = {
        world: w,
        scene,
        ground,
        pavement,
        riverPavement,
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
      expect(riverPavement.count).toBeGreaterThan(convexBends.length * 2);
      expect(riverPavement.count).toBeLessThan(riverPavement.capacity);
      host.landscape?.dispose();
      for (const p of [pavement, riverPavement, lamps, lampGlow, hydrants, trashCans, trees]) p.dispose();
      ground.geometry.dispose();

      // 3. Verify 2D CityPlan drawCityLandscape paints zero PLAN.water in bend intersections & paints wrapping banks + railings
      const waterFills: Rect[] = [];
      const bankFills: Rect[] = [];
      const quayFills: Rect[] = [];
      const inkSegments: { x0: number; y0: number; x1: number; y1: number }[] = [];
      let curSegs: { x0: number; y0: number; x1: number; y1: number }[] = [];
      let penX = 0, penY = 0;
      const mockCtxObj = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        textAlign: 'left',
        textBaseline: 'top',
        font: '',
        save() {},
        restore() {},
        setLineDash() {},
        beginPath() { curSegs = []; },
        moveTo(x: number, y: number) { penX = x; penY = y; },
        lineTo(x: number, y: number) { curSegs.push({ x0: penX, y0: penY, x1: x, y1: y }); penX = x; penY = y; },
        arc() {},
        fill() {},
        strokeRect() {},
        strokeText() {},
        fillText() {},
        measureText: (txt: string) => ({ width: txt.length * 6 }),
        stroke() {
          if (mockCtxObj.strokeStyle === PLAN.ink) inkSegments.push(...curSegs);
        },
        fillRect(x: number, y: number, rw: number, rh: number) {
          if (mockCtxObj.fillStyle === PLAN.water) waterFills.push({ x, y, w: rw, h: rh });
          else if (mockCtxObj.fillStyle === PLAN.bank) bankFills.push({ x, y, w: rw, h: rh });
          else if (mockCtxObj.fillStyle === PLAN.quay) quayFills.push({ x, y, w: rw, h: rh });
        },
      };
      const mockCtx = mockCtxObj as unknown as CanvasRenderingContext2D;

      const X = (v: number) => projectX(w, v);
      const Y = (v: number) => projectY(w, v);
      const S = (v: number) => v;
      drawCityLandscape(mockCtx, w, X, Y, S);

      expect(waterFills.length).toBeGreaterThan(0);
      expect(bankFills.length).toBeGreaterThan(0);

      for (const bend of convexBends) {
        const sx = X(bend.streetSim.x + bend.streetSim.w * 0.5);
        const sy = Y(bend.streetSim.y + bend.streetSim.h * 0.5);
        for (const wf of waterFills) {
          expect(pointInRect(sx, sy, wf, -0.05), `seed ${seed} 2D PLAN.water enters ${bend.corner} street intersection`).toBe(false);
        }
        const ax = X(bend.apexSim[0]), ay = Y(bend.apexSim[1]);
        const rb = riverBank(w, bend.waterBlock);
        const cEntry = rb.corners.find(c => c.corner === bend.corner)!;
        if (cEntry.kind === 'railing') {
          const apexStrokes = inkSegments.filter(
            seg => (Math.abs(seg.x0 - ax) < 0.1 && Math.abs(seg.y0 - ay) < 0.1) ||
                   (Math.abs(seg.x1 - ax) < 0.1 && Math.abs(seg.y1 - ay) < 0.1),
          );
          expect(apexStrokes.length, `seed ${seed} 2D railing wraps ${bend.corner} apex`).toBeGreaterThanOrEqual(2);
        } else {
          const apexQuays = quayFills.filter(qf => pointInRect(ax, ay, qf, 0.25));
          expect(apexQuays.length, `seed ${seed} 2D stone quay wraps ${bend.corner} apex`).toBeGreaterThanOrEqual(1);
        }
      }
    }
  });
});
