import { describe, expect, it } from 'vitest';
import { defaultGameOptions, newCampaignOptions } from '../src/app/newGame';
import { useGame } from '../src/app/store';
import { ActorMotion } from '../src/render/actorLayer';
import { projectVehiclePoint, projectVehiclePose } from '../src/render/avenueProjection';
import { previewActorMotion, previewStreetPosition, type PreviewActorMotion } from '../src/render/previewActorMotion';
import { resolveDrivingFacing } from '../src/render/scene/sceneActors';
import { pullInVehicle, resolveVisualVehicleYaw } from '../src/render/scene/sceneVehicles';
import { issueStreetOrder } from '../src/sim/api';
import { createWorld } from '../src/sim/citygen';
import { CELL, LANE_OFFSET } from '../src/sim/constants';
import { applyLiveMovement, driveFrom, noteDrive, previewPosition, setDestination } from '../src/sim/movement';
import { carsAt } from '../src/sim/traffic';
import { vehicleDriver } from '../src/sim/transport';
import { roadHeading } from '../src/sim/vehicleNavigation';
import { buildingDoor } from '../src/sim/world';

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

  it('never drives a gang car backwards or sideways after walking on foot, boarding, and reversing 180° mid-drive', () => {
    useGame.getState().startGame({ ...defaultGameOptions(), seed: 808, citySize: 18, startHoods: 4 });
    const sim = useGame.getState().sim!;
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    w.orders = {};
    for (const t of Object.values(w.teams)) t.orderIds = [];
    w.vehicleFleet = {};
    team.vehicles = { coupe: 1, truck: 0, speedster: 0 , panelVan: 0, touringSedan: 0, armoredLimo: 0 };
    const hood = w.people[team.lieutenantId];
    hood.buildingId = null;
    hood.orderId = null;
    hood.streetOrder = null;
    delete hood.resumeOrderId;
    delete hood.vehicleKey;
    hood.inVehicle = false;

    // 1. Seed ActorMotion with a Westward on-foot walk (-pi/2) right before boarding the car!
    const actorMotion = new ActorMotion();
    actorMotion.sample(hood.id, 500, 300, true, -Math.PI / 2);
    actorMotion.sample(hood.id, 498, 300, true, -Math.PI / 2);

    // 2. Place hood at HQ door (beside the crew coupe), drive across town, then reverse 180° mid-drive!
    const hq = Object.values(w.buildings).find((b) => b.ownerGangId === gang.id && b.isHQ)!;
    const hqDoor = buildingDoor(w, hq);
    const farA = Object.values(w.buildings)
      .filter((b) => b.cls === 'commercial')
      .sort((a, b) => {
        const distanceA = Math.hypot(buildingDoor(w, a).x - hqDoor.x, buildingDoor(w, a).y - hqDoor.y);
        const distanceB = Math.hypot(buildingDoor(w, b).x - hqDoor.x, buildingDoor(w, b).y - hqDoor.y);
        return distanceB - distanceA;
      })[0]!;
    hood.pos = { ...hqDoor };
    const westTarget = buildingDoor(w, farA);
    const eastTarget = { ...hqDoor };

    expect(issueStreetOrder(w, gang.id, [hood.id], 'goTo', null, westTarget).ok).toBe(true);

    const poseHost = {
      world: w,
      actionDelta: 1 / 30,
      pulledIn: new Map<string, number>(),
      kerbScratch: { x: 0, y: 0 },
      standingCars: [] as { x: number; y: number }[],
      lastVehicleYaw: new Map<string, number>(),
      lastVehiclePose: new Map<string, { x: number; z: number; yaw: number; pulling?: boolean }>(),
    };
    const previewScratch: PreviewActorMotion = { x: 0, y: 0, facing: 0, moving: false };
    const rawScratch = { x: 0, y: 0 };

    let prevRenderPos: { x: number; z: number } | null = null;
    let drivenFrames = 0;
    let backwardFrames = 0;
    let sidewaysFrames = 0;
    let reversedIssued = false;

    // Run 80 RTS minutes at 30 FPS (speed 2x -> 1,200 frames), reversing 180° mid-drive just like in the user's video!
    const dt = 1 / 30;
    for (let frame = 0; frame < 1200; frame++) {
      sim.advance(dt, 2);
      const subMinute = sim.subMinute ?? 0;

      if (!reversedIssued && drivenFrames >= 60 && hood.inVehicle) {
        reversedIssued = true;
        applyLiveMovement(w, subMinute, () => {
          expect(issueStreetOrder(w, gang.id, [hood.id], 'goTo', null, eastTarget).ok).toBe(true);
        });
        prevRenderPos = null; // Reset across explicit lane-change command click
      }

      if (!hood.inVehicle) {
        prevRenderPos = null;
        continue;
      }

      const activeDriver = vehicleDriver(w, hood);
      const carKey = hood.vehicleKey ?? `p${hood.id}`;
      const preview = previewActorMotion(hood, subMinute, previewScratch, w);
      const rawPos = { ...previewStreetPosition(hood, w, subMinute, rawScratch) };
      poseHost.standingCars.length = 0;
      pullInVehicle(poseHost, carKey, rawPos, !activeDriver.dest, true);

      const baseRoadFacing = resolveDrivingFacing(
        w,
        activeDriver,
        rawPos,
        preview,
        poseHost.lastVehicleYaw.get(carKey),
      );
      const vPos = projectVehiclePose(w, rawPos.x, rawPos.y, baseRoadFacing);

      // Simulate sceneActors' exact ActorMotion call (moving = false while driving)
      const motion = actorMotion.sample(hood.id, vPos.x, vPos.y, false, baseRoadFacing);
      // Stale pedestrian motion.facing is still -pi/2 (West), which previously overwrote Eastward driving!
      expect(motion.facing).toBeCloseTo(-Math.PI / 2, 5);

      const driving = true;
      let facing = baseRoadFacing;
      if (!driving) facing = motion.facing;

      const pulled = poseHost.pulledIn.get(carKey) ?? 0;
      const moving = pulled === 0 && (preview.moving || (!!activeDriver.dest && !activeDriver.halted));
      const nominalYaw = facing - Math.PI / 2;
      const yaw = resolveVisualVehicleYaw(poseHost, carKey, vPos.x, vPos.y, nominalYaw, moving, pulled);
      poseHost.lastVehicleYaw.set(carKey, yaw);

      if (prevRenderPos && moving && pulled === 0) {
        const dx = vPos.x - prevRenderPos.x;
        const dz = vPos.y - prevRenderPos.z;
        const stepDist = Math.hypot(dx, dz);
        if (stepDist > 0.008 && stepDist < 3.0) {
          const fwdX = Math.cos(yaw);
          const fwdZ = -Math.sin(yaw);
          const cosAlign = (dx * fwdX + dz * fwdZ) / stepDist;
          drivenFrames++;
          if (cosAlign < 0) backwardFrames++;
          if (cosAlign < 0.15) sidewaysFrames++;
        }
      }
      prevRenderPos = { x: vPos.x, z: vPos.y };
    }

    expect(reversedIssued).toBe(true);
    expect(drivenFrames).toBeGreaterThan(200);
    expect(backwardFrames).toBe(0);
    expect(sidewaysFrames).toBe(0);
  });
});
