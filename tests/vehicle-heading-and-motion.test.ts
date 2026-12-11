import { describe, expect, it } from 'vitest';
import { newCampaignOptions } from '../src/app/newGame';
import { projectVehiclePoint, projectVehiclePose } from '../src/render/avenueProjection';
import { resolveVisualVehicleYaw } from '../src/render/scene/sceneVehicles';
import { createWorld } from '../src/sim/citygen';
import { CELL, LANE_OFFSET } from '../src/sim/constants';
import { applyLiveMovement, driveFrom, noteDrive, previewPosition, setDestination } from '../src/sim/movement';
import { carsAt } from '../src/sim/traffic';
import { roadHeading } from '../src/sim/vehicleNavigation';

const world = createWorld({ ...newCampaignOptions(), seed: 404 }).world;

describe('vehicle forward motion, corner steering, and avenue projection monotonicity', () => {
  it('projects vehicle coordinates strictly monotonically across all avenue lanes, kerb offsets, and corner axis switches', () => {
    const maxSimX = world.gridW * CELL;
    const maxSimY = world.gridH * CELL;

    let prevVx = -Infinity;
    for (let sx = 0; sx <= maxSimX; sx += 0.25) {
      const vxA = projectVehiclePoint(world, sx, 5 * CELL, false).x;
      const vxB = projectVehiclePoint(world, sx, 5 * CELL, true).x;
      const vxC = projectVehiclePose(world, sx, 5 * CELL, 0.73).x;
      // Zero teleport when axisX or facing changes at any corner
      expect(Math.abs(vxA - vxB)).toBeLessThan(1e-9);
      expect(Math.abs(vxA - vxC)).toBeLessThan(1e-9);
      // Strictly positive derivative everywhere (zero backward jump at ±2.6..4.4m!)
      expect(vxA).toBeGreaterThan(prevVx);
      prevVx = vxA;
    }

    let prevVy = -Infinity;
    for (let sy = 0; sy <= maxSimY; sy += 0.25) {
      const vyA = projectVehiclePoint(world, 5 * CELL, sy, true).y;
      const vyB = projectVehiclePoint(world, 5 * CELL, sy, false).y;
      expect(Math.abs(vyA - vyB)).toBeLessThan(1e-9);
      expect(vyA).toBeGreaterThan(prevVy);
      prevVy = vyA;
    }
  });

  it('keeps background traffic (including river dead-end U-turns and avenue turns) facing its actual visual motion', () => {
    const poseHost = {
      actionDelta: 1 / 30,
      lastVehiclePose: new Map<string, { x: number; z: number; yaw: number }>(),
    };

    const prevPos = new Map<number, { x: number; z: number }>();
    let movingStepsChecked = 0;
    let backwardSteps = 0;
    let sidewaysSteps = 0;

    // Sample 15 minutes at fine 0.04-minute steps (~0.24s) across all ~320 background cars
    for (let step = 0; step <= 375; step++) {
      const t = 120 + step * 0.04;
      const cars = carsAt(world, t);
      for (let i = 0; i < cars.length; i++) {
        const c = cars[i];
        const vp = projectVehiclePoint(world, c.x, c.y, c.axisX);
        const nominalYaw = c.axisX ? (c.dir > 0 ? 0 : Math.PI) : c.dir > 0 ? -Math.PI / 2 : Math.PI / 2;
        const yaw = resolveVisualVehicleYaw(poseHost, `t:${i}`, vp.x, vp.y, nominalYaw, !c.halted, 0);

        const last = prevPos.get(i);
        prevPos.set(i, { x: vp.x, z: vp.y });
        if (!last || c.halted) continue;

        const dx = vp.x - last.x;
        const dz = vp.y - last.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 0.02 || dist > 10) continue;

        // Forward nose unit vector in Three.js XZ plane: (cos(yaw), -sin(yaw))
        const fwdX = Math.cos(yaw);
        const fwdZ = -Math.sin(yaw);
        const cosAlign = (dx * fwdX + dz * fwdZ) / dist;

        movingStepsChecked++;
        if (cosAlign < 0) backwardSteps++;
        // Even mid-90°-corner damping stays well forward of pure 90° sideways sliding
        if (cosAlign < 0.15) sidewaysSteps++;
      }
    }

    expect(movingStepsChecked).toBeGreaterThan(20_000);
    expect(backwardSteps).toBe(0);
    expect(sidewaysSteps).toBe(0);
  });

  it('clears stale driveFrom trails when boarding or snapping onto a road route mid-minute so cars never interpolate backwards', () => {
    const { world: w } = createWorld({ ...newCampaignOptions(), seed: 77 });
    w.phase = 'week';
    const gang = Object.values(w.gangs)[0];
    const driver = w.people[gang.bossId];
    driver.buildingId = null;

    // Seed an old vehicle trail far east of where the driver now stands on the sidewalk
    const col = 8, row = 8;
    noteDrive(driver, { x: col * CELL + 35, y: row * CELL + LANE_OFFSET });
    expect(driveFrom.has(driver)).toBe(true);

    // Driver stands on the west sidewalk and boards a car mid-minute (`subMinute = 0.5`) heading west/south
    driver.inVehicle = false;
    driver.pos = { x: col * CELL - 8.4, y: row * CELL + 12 };
    applyLiveMovement(w, 0.5, () => {
      driver.inVehicle = true;
      setDestination(w, driver, { x: col * CELL - LANE_OFFSET, y: (row + 2) * CELL });
    });

    expect(driveFrom.has(driver)).toBe(false);
    const p0 = previewPosition(driver, 0.5, { x: 0, y: 0 }, w);
    const p1 = previewPosition(driver, 0.9, { x: 0, y: 0 }, w);
    expect(p0).toEqual(driver.pos);
    expect(p1).toEqual(driver.pos);

    // Also verify intersection tie-break position: at exact corner (col*CELL - 1.95, row*CELL + 1.95),
    // roadHeading picks horizontal (+pi/2), whereas a southbound car's route waypoint keeps it facing south (0 rad).
    const cornerPos = { x: col * CELL - LANE_OFFSET, y: row * CELL + LANE_OFFSET };
    expect(Math.abs(roadHeading(w, cornerPos))).toBeCloseTo(Math.PI / 2, 4);
    const nextWp = { x: col * CELL - LANE_OFFSET, y: (row + 1) * CELL };
    const routeFacing = Math.atan2(nextWp.x - cornerPos.x, nextWp.y - cornerPos.y);
    expect(routeFacing).toBeCloseTo(0, 6);
  });
});
