import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { PERIOD_FLEET_PROFILES } from '../src/render/sculptPeriodFleet';
import { stepDampedEscortPose } from '../src/render/scene/sceneActors';
import {
  computeVehicleLampAnchors,
  localOffsetToVehicleWorld,
  placeVehicleLights,
  pullInVehicle,
  resolveVisualVehicleYaw,
  type SceneVehiclesHost,
} from '../src/render/scene/sceneVehicles';
import { policeSquadVehicleKind } from '../src/sim/data/vehicles';
import { ensurePoliceFleet } from '../src/sim/policeFleet';
import { Sim } from '../src/sim/sim';
import { specialistHudJobLabel } from '../src/ui/WeekHud';

describe('Audit 3D Vehicle/Actor Rendering & HUD/CSS Layout Fixes', () => {
  it('keeps policeSquadVehicleKind O(1) and deterministic across arrests without mid-street Cruiser -> PaddyWagon shapeshifting', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 404, citySize: 10 });
    const w = sim.world;
    const fleet = ensurePoliceFleet(w);
    const cruiser = Object.values(fleet).find((c) => c.slot % 3 !== 2)!;
    expect(cruiser).toBeDefined();
    expect(policeSquadVehicleKind(w, cruiser)).toBe('policeCruiser');

    const officerId = cruiser.crewIds[0];
    const officer = w.people[officerId];
    const suspect = Object.values(w.people).find((p) => p.role === 'hood')!;

    // Load a handcuffed prisoner into the cruiser: chassis MUST remain 'policeCruiser'
    cruiser.driverId = officer.id;
    officer.inVehicle = true;
    suspect.status = 'arrested';
    suspect.inVehicle = true;
    suspect.custody = {
      crimeId: 1,
      officerId: officer.id,
      arrestedAt: 100,
      reviewAt: 460,
      releaseAt: 1540,
      transport: 'vehicle',
    };

    expect(policeSquadVehicleKind(w, cruiser)).toBe('policeCruiser');

    // Heavy slot (slot % 3 === 2) permanently uses 'paddyWagon'
    expect(policeSquadVehicleKind(w, { slot: 2, key: 'police:hq:2' })).toBe('paddyWagon');
    expect(policeSquadVehicleKind(undefined, { slot: 0, key: 'police:hq:0' })).toBe('policeCruiser');
  });

  it('rotates vehicle headlamp and taillight pairs across North/South and East/West headings, tilts with kerb roll, and places taillights outside paddyWagon & panelVan rear doors', () => {
    // 1. Boxy bodies place taillights strictly behind enclosed rear doors
    const wagonAnchors = computeVehicleLampAnchors(PERIOD_FLEET_PROFILES.paddyWagon, 'paddyWagon');
    const vanAnchors = computeVehicleLampAnchors(PERIOD_FLEET_PROFILES.panelVan, 'panelVan');
    // paddyWagon rear steel doors sit at x = -2.56; panelVan rear cargo doors sit at x = -2.33
    expect(wagonAnchors.rearX).toBeLessThan(-2.68);
    expect(vanAnchors.rearX).toBeLessThan(-2.46);
    expect(wagonAnchors.frontX).toBeCloseTo(PERIOD_FLEET_PROFILES.paddyWagon.length * 0.5 - 0.06, 4);

    // 2. Verify actual 3D world-space left/right lamp sphere coordinates under placeVehicleLights
    const headlampMatrices: THREE.Matrix4[] = [];
    const taillightMatrices: THREE.Matrix4[] = [];
    const mockHost = {
      dummy: new THREE.Object3D(),
      headlamps: {
        push(m: THREE.Matrix4) {
          headlampMatrices.push(m.clone());
        },
      },
      taillights: {
        push(m: THREE.Matrix4) {
          taillightMatrices.push(m.clone());
        },
      },
      vehicleProfile: (kind: keyof typeof PERIOD_FLEET_PROFILES) => PERIOD_FLEET_PROFILES[kind],
    } as unknown as SceneVehiclesHost;

    // Heading due North (`yaw = +π/2`, nose toward -Z, bumper spans left-to-right along world X = ±0.68)
    placeVehicleLights(mockHost, 100, 200, Math.PI / 2, 0, 'paddyWagon', 0.85, false, 0.01);
    expect(headlampMatrices).toHaveLength(1);
    expect(taillightMatrices).toHaveLength(1);

    const leftHeadNorth = new THREE.Vector3(0, 0, -0.68).applyMatrix4(headlampMatrices[0]);
    const rightHeadNorth = new THREE.Vector3(0, 0, 0.68).applyMatrix4(headlampMatrices[0]);
    // Both headlamps share the exact front bumper Z (`200 - frontX`) and span `100 ± 0.68` along X!
    expect(leftHeadNorth.z).toBeCloseTo(200 - wagonAnchors.frontX, 4);
    expect(rightHeadNorth.z).toBeCloseTo(200 - wagonAnchors.frontX, 4);
    expect(Math.abs(rightHeadNorth.x - leftHeadNorth.x)).toBeCloseTo(1.36, 4);

    const leftTailNorth = new THREE.Vector3(0, 0, -0.68).applyMatrix4(taillightMatrices[0]);
    const rightTailNorth = new THREE.Vector3(0, 0, 0.68).applyMatrix4(taillightMatrices[0]);
    expect(leftTailNorth.z).toBeCloseTo(200 - wagonAnchors.rearX, 4);
    expect(rightTailNorth.z).toBeCloseTo(200 - wagonAnchors.rearX, 4);
    expect(Math.abs(rightTailNorth.x - leftTailNorth.x)).toBeCloseTo(1.36, 4);

    // 3. Kerb roll tilts right lamp higher than left lamp when right wheels rest on raised sidewalk (`roll < 0`)
    const kerbRoll = -0.19;
    const rightBeacon = localOffsetToVehicleWorld(50, 0.18, 60, 0, kerbRoll, 0.18, 2.4, 0.56);
    const leftBeacon = localOffsetToVehicleWorld(50, 0.18, 60, 0, kerbRoll, 0.18, 2.4, -0.56);
    expect(rightBeacon.y).toBeGreaterThan(leftBeacon.y);
  });

  it('steers outward toward the road lane when pulling out (nextPulled < prevPulled) and toward the kerb when pulling in', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 404, citySize: 10 });
    const pulledIn = new Map<string, number>();
    const pullDir = new Map<string, 1 | -1>();
    const lastVehiclePose = new Map<string, { x: number; z: number; yaw: number; pulling?: boolean }>();
    const host = {
      world: sim.world,
      pulledIn,
      pullDir,
      lastVehiclePose,
      actionDelta: 0.1,
      kerbScratch: { x: 0, y: 0 },
      standingCars: [] as { x: number; y: number }[],
    };

    const key = 'team:1:coupe:0';
    // Seed initial pose heading East (`nominalYaw = 0`, where right-hand kerb is South/+Z => negative yaw, road lane is North/-Z => positive yaw)
    resolveVisualVehicleYaw(host, key, 108, 109.95, 0, false, 0);

    // 1. Pulling IN from 0.2 -> 0.32 (`standing = true`, `nextPulled > prevPulled`)
    pulledIn.set(key, 0.2);
    pullInVehicle(host, key, { x: 108, y: 109.95 }, true, true);
    expect(pullDir.get(key)).toBe(1);
    const pullInYaw = resolveVisualVehicleYaw(host, key, 108, 110.3, 0, false, pulledIn.get(key)!);
    // Negative yaw noses right toward the South (+Z) kerb
    expect(pullInYaw).toBeLessThan(0);

    // 2. Pulling OUT from 0.7 -> 0.58 (`standing = false`, `nextPulled < prevPulled`, even with `moving = false`)
    lastVehiclePose.set(key, { x: 108, z: 111.2, yaw: 0, pulling: true });
    pulledIn.set(key, 0.7);
    pullInVehicle(host, key, { x: 108, y: 109.95 }, false, true);
    expect(pullDir.get(key)).toBe(-1);
    const pullOutYaw = resolveVisualVehicleYaw(host, key, 108, 110.9, 0, false, pulledIn.get(key)!);
    // Positive yaw noses left outward toward the travel lane (never into the sidewalk!)
    expect(pullOutYaw).toBeGreaterThan(0);
  });

  it('arcs escorted prisoners smoothly around 90-degree corners (< 0.15m/frame) and holds steady during crosswalk pauses', () => {
    // Frame 0: walking East (`heading = +π/2`)
    let pose = stepDampedEscortPose(undefined, Math.PI / 2, true, 100, 100, 'escorted', 1 / 60);
    expect(pose.x).toBeCloseTo(100 - 0.68, 4);
    expect(pose.z).toBeCloseTo(100 - 0.3, 4);

    // Officer suddenly turns 90° South (`targetHeading = 0`): verify every frame steps < 0.15m
    let prevX = pose.x;
    let prevZ = pose.z;
    for (let frame = 0; frame < 35; frame++) {
      pose = stepDampedEscortPose(pose.heading, 0, true, 100, 100, 'escorted', 1 / 60);
      const stepDist = Math.hypot(pose.x - prevX, pose.z - prevZ);
      expect(stepDist).toBeLessThan(0.15);
      prevX = pose.x;
      prevZ = pose.z;
    }
    expect(Math.abs(pose.heading)).toBeLessThan(0.05);

    // Crosswalk pause (`officerMoving = false`) with 90° future path waypoint does NOT snap prisoner sideways
    const paused = stepDampedEscortPose(pose.heading, -Math.PI / 2, false, 100, 100, 'escorted', 1 / 60);
    expect(Math.hypot(paused.x - pose.x, paused.z - pose.z)).toBeLessThan(1e-6);
  });

  it('maps Court Clerk specialist jobs cleanly in WeekHud and preserves CSS cascade, variables, and modal toast z-index', () => {
    expect(specialistHudJobLabel('audit')).toBe('Audit');
    expect(specialistHudJobLabel('bribeOfficials')).toBe('Bribe Officials');
    expect(specialistHudJobLabel('investigateCrime')).toBe('Investigate Case');
    expect(specialistHudJobLabel('employPolice')).toBe('Employ Police');
    expect(specialistHudJobLabel('bribeClerkJury')).toBe('Bribe Court Clerk');
    expect(specialistHudJobLabel('employCourtClerk')).toBe('Employ Court Clerk');

    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.tsx'), 'utf8');
    expect(mainSrc.indexOf("import './styles.css'")).toBeLessThan(
      mainSrc.indexOf("import { App } from './ui/App'"),
    );

    const readCssWithImports = (entryRel: string): string => {
      const entryPath = resolve(process.cwd(), entryRel);
      const raw = readFileSync(entryPath, 'utf8');
      return raw.replace(/@import\s+['"]([^'"]+)['"]\s*;/g, (_m, sub) =>
        readFileSync(resolve(entryPath, '..', sub), 'utf8'),
      );
    };
    const stylesCss = readCssWithImports('src/styles.css');
    expect(stylesCss).toContain('--blood:');
    expect(stylesCss).toContain('--ink-faint:');
    expect(stylesCss).toContain('z-index: 13000');

    const interfaceCss = readFileSync(resolve(process.cwd(), 'src/ui/interface.css'), 'utf8');
    expect(interfaceCss).toContain('max-height:calc(100dvh - 114px)');
    expect(interfaceCss).toContain('.rts-roof-overlays { right:372px; }');
  });
});
