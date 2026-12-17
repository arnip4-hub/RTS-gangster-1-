import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { defaultGameOptions, newCampaignOptions } from '../src/app/newGame';
import { projectVehiclePoint } from '../src/render/avenueProjection';
import { computeVehicleKerbPose, edgeOutVehicle } from '../src/render/scene/sceneVehicles';
import { VEHICLE_GROUND_CLEARANCE } from '../src/render/scene/sceneTypes';
import { visualBlockSidewalkBounds } from '../src/render/streetSurface';
import { KERB_H, paveWidth } from '../src/render/util';
import { VEHICLE_PROFILE } from '../src/render/vehicles';
import { cityBlockAt, cityStreetInset } from '../src/sim/cityLayout';
import { CELL, LANE_OFFSET, STREET_WIDTH } from '../src/sim/constants';
import { Sim } from '../src/sim/sim';
import type { Block, WorldState } from '../src/sim/types';
import { PARKED_OFFSET, roadHeading } from '../src/sim/vehicleNavigation';
import { kerbParkedOffset, visualKerbside as kerbside } from '../src/render/scene/sceneVehicles';

const worldCache = new Map<'classic' | 'varied' | 'original', WorldState>();

function createLayoutWorld(kind: 'classic' | 'varied' | 'original'): WorldState {
  const cached = worldCache.get(kind);
  if (cached) return cached;
  const w =
    kind === 'original'
      ? new Sim({ ...newCampaignOptions(), seed: 404 }).world
      : new Sim({
          ...defaultGameOptions(),
          seed: 404,
          citySize: 12,
          cityLayout: kind,
        }).world;
  worldCache.set(kind, w);
  return w;
}

function findInteriorSidewalkBlock(w: WorldState): Block {
  for (let gy = 1; gy < w.gridH - 1; gy++) {
    for (let gx = 1; gx < w.gridW - 1; gx++) {
      const b = cityBlockAt(w, gx, gy);
      if (!b || b.gx !== gx || b.gy !== gy) continue;
      const use = b.layout?.use;
      if (use === 'avenue' || use === 'water') continue;
      if ((b.layout?.spanX ?? 1) !== 1 || (b.layout?.spanY ?? 1) !== 1) continue;
      const north = cityBlockAt(w, gx, gy - 1);
      const west = cityBlockAt(w, gx - 1, gy);
      if (north?.layout?.use === 'avenue' || north?.layout?.use === 'water') continue;
      if (west?.layout?.use === 'avenue' || west?.layout?.use === 'water') continue;
      return b;
    }
  }
  throw new Error('Expected at least one interior sidewalk-fronted block');
}

describe('kerbside sidewalk parking, 3D wheel elevation, and proportional lane clearance', () => {
  const sedanWidth = VEHICLE_PROFILE.coupe.width;
  const sedanHalfWidth = sedanWidth * 0.5;

  it.each([
    ['classic', 3.56],
    ['original', 3.56],
    ['varied', 6.56],
  ] as const)(
    'straddles the sidewalk kerb in %s cities while clearing the driving lane',
    (kind, expectedOffset) => {
      const w = createLayoutWorld(kind);
      const block = findInteriorSidewalkBlock(w);
      const centreY = block.gy * CELL;
      const midX = block.gx * CELL + CELL * 0.5;

      const offset = kerbParkedOffset(w, { x: midX, y: centreY }, true, 1);
      expect(offset).toBeCloseTo(expectedOffset, 4);

      const parked = kerbside(w, { x: midX, y: centreY + LANE_OFFSET }, { x: 0, y: 0 });
      expect(parked.x).toBeCloseTo(midX, 4);
      expect(parked.y - centreY).toBeCloseTo(expectedOffset, 4);

      const kerbEdge = STREET_WIDTH / 2 + cityStreetInset(w) - paveWidth(w);
      const outerFlank = (parked.y - centreY) + sedanHalfWidth;
      const innerFlank = (parked.y - centreY) - sedanHalfWidth;

      // Outer wheels mount ~0.45m-0.75m past the kerb onto the raised sidewalk slab
      expect(outerFlank - kerbEdge).toBeGreaterThan(0.45);
      expect(outerFlank - kerbEdge).toBeLessThan(0.78);
      // Plenty of clear pedestrian walkway remains on the sidewalk (and clear of >=0.96m hydrants/bins)
      expect(paveWidth(w) - (outerFlank - kerbEdge)).toBeGreaterThan(2.4);
      // Road-side flank stays outside the travel lane centreline
      expect(innerFlank).toBeGreaterThan(LANE_OFFSET + 0.45);
    },
  );

  it('keeps inner avenue tram flanks at PARKED_OFFSET while outer avenue flanks mount the projected sidewalk', () => {
    const w = createLayoutWorld('original');
    let aveBlock: Block | undefined;
    let buildingSideBlock: Block | undefined;
    for (let gy = 2; gy < w.gridH - 2 && !aveBlock; gy++) {
      for (let gx = 1; gx < w.gridW - 2; gx++) {
        const left = cityBlockAt(w, gx, gy);
        const right = cityBlockAt(w, gx + 1, gy);
        if (
          left &&
          right &&
          left.layout?.use !== 'avenue' &&
          left.layout?.use !== 'water' &&
          right.layout?.use === 'avenue'
        ) {
          buildingSideBlock = left;
          aveBlock = right;
          break;
        }
      }
    }
    expect(aveBlock).toBeDefined();
    expect(buildingSideBlock).toBeDefined();

    const seamX = aveBlock!.gx * CELL;
    const midY = buildingSideBlock!.gy * CELL + CELL * 0.5;

    // Inner tram-side flank (+1 into avenue block) stays at 2.8m clear of streetcar tracks
    expect(kerbParkedOffset(w, { x: seamX, y: midY }, false, 1)).toBeCloseTo(PARKED_OFFSET, 4);

    // Outer building-side flank (-1 into building block) mounts the compressed visual sidewalk
    const outerOffset = kerbParkedOffset(w, { x: seamX, y: midY }, false, -1);
    expect(outerOffset).toBeCloseTo(3.72, 4);

    const lanePos = { x: seamX - LANE_OFFSET, y: midY };
    const parkedSim = kerbside(w, lanePos, { x: 0, y: 0 });
    const parkedVis = projectVehiclePoint(w, parkedSim.x, parkedSim.y);
    const slab = visualBlockSidewalkBounds(w, buildingSideBlock!);
    const eastKerbVis = slab.x + slab.w;
    const mountDepth = eastKerbVis - (parkedVis.x - sedanHalfWidth);
    expect(mountDepth).toBeGreaterThan(0.4);
    expect(mountDepth).toBeLessThan(0.78);

    const aveYaw = roadHeading(w, lanePos) - Math.PI / 2;
    const avePose = computeVehicleKerbPose(w, parkedVis.x, parkedVis.y, aveYaw, sedanWidth, 1);
    expect(avePose.hRight).toBeCloseTo(KERB_H, 2);
    expect(avePose.hLeft).toBeCloseTo(0, 3);
  });

  it('elevates and tilts 3D kerb-parked vehicles so right wheels rest on KERB_H and left wheels stay on asphalt', () => {
    const w = createLayoutWorld('original');
    const block = findInteriorSidewalkBlock(w);
    const midX = block.gx * CELL + CELL * 0.5;
    const midY = block.gy * CELL + CELL * 0.5;

    // Test all 4 cardinal kerbs bounding the interior block (right-hand kerb in direction of travel)
    const cases: { lanePos: { x: number; y: number }; label: string }[] = [
      { lanePos: { x: midX, y: block.gy * CELL + LANE_OFFSET }, label: 'north kerb heading east' },
      { lanePos: { x: midX, y: (block.gy + 1) * CELL - LANE_OFFSET }, label: 'south kerb heading west' },
      { lanePos: { x: block.gx * CELL + LANE_OFFSET, y: midY }, label: 'west kerb heading north' },
      { lanePos: { x: (block.gx + 1) * CELL - LANE_OFFSET, y: midY }, label: 'east kerb heading south' },
    ];

    for (const tc of cases) {
      const yaw = roadHeading(w, tc.lanePos) - Math.PI / 2;
      const parkedSim = kerbside(w, tc.lanePos, { x: 0, y: 0 });
      const parkedVis = projectVehiclePoint(w, parkedSim.x, parkedSim.y);
      const pose = computeVehicleKerbPose(w, parkedVis.x, parkedVis.y, yaw, sedanWidth, 1);

      expect(pose.hRight, tc.label).toBeCloseTo(KERB_H, 2);
      expect(pose.hLeft, tc.label).toBeCloseTo(0, 3);
      expect(pose.vehY, tc.label).toBeGreaterThan(VEHICLE_GROUND_CLEARANCE + KERB_H * 0.45);
      expect(pose.kerbTilt, tc.label).toBeLessThan(-0.15);

      // Verify actual 3D world Y of right (+Z local) and left (-Z local) wheel contact patches under 'YXZ' Euler
      const dummy = new THREE.Object3D();
      dummy.position.set(parkedVis.x, pose.vehY, parkedVis.y);
      dummy.rotation.set(pose.kerbTilt, yaw, 0, 'YXZ');
      dummy.updateMatrixWorld(true);

      const rightWheelWorld = new THREE.Vector3(0, 0, pose.halfTrack).applyMatrix4(dummy.matrixWorld);
      const leftWheelWorld = new THREE.Vector3(0, 0, -pose.halfTrack).applyMatrix4(dummy.matrixWorld);

      expect(rightWheelWorld.y, `${tc.label} right wheel`).toBeCloseTo(VEHICLE_GROUND_CLEARANCE + KERB_H, 2);
      expect(leftWheelWorld.y, `${tc.label} left wheel`).toBeCloseTo(VEHICLE_GROUND_CLEARANCE, 2);
    }
  });

  it('eliminates mid-road swerving past kerb-parked cars while preserving clearance around mid-pull-in cars', () => {
    const line = 4;
    const centreY = line * CELL;
    const movingCar = { axisX: true, line, x: 200, y: centreY + LANE_OFFSET };

    // Original (4.12m) & Varied (6.42m) kerb-parked cars need zero lane swerve
    expect(Math.abs(edgeOutVehicle([{ x: 202, y: centreY + 4.12 }], movingCar))).toBeLessThanOrEqual(0.05);
    expect(Math.abs(edgeOutVehicle([{ x: 202, y: centreY + 6.42 }], movingCar))).toBe(0);

    // Classic narrow street (3.42m) edges gently (~0.71m) instead of full 1.42m oncoming-lane swerve
    const classicSwerve = Math.abs(edgeOutVehicle([{ x: 202, y: centreY + 3.42 }], movingCar));
    expect(classicSwerve).toBeGreaterThan(0.65);
    expect(classicSwerve).toBeLessThan(0.8);

    // A car only partway pulled in (~2.8m) still triggers strong passing clearance (> 1.1m)
    const partialSwerve = Math.abs(edgeOutVehicle([{ x: 202, y: centreY + 2.8 }], movingCar));
    expect(partialSwerve).toBeGreaterThan(1.1);
    expect(partialSwerve).toBeLessThanOrEqual(1.42);
  });
});
