import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { defaultGameOptions } from '../src/app/newGame';
import { act, useGame } from '../src/app/store';
import { ActorMotion } from '../src/render/actorLayer';
import { streetRunClip } from '../src/render/characterMotion';
import { dailyMotion, isRunningFootMotion } from '../src/render/dailyMotion';
import { issueStreetOrder, returnToBase, setRunMode } from '../src/sim/api';
import { WALK_SPEED, movementScale } from '../src/sim/constants';
import { applyLiveMovement, previewPosition, stepPerson } from '../src/sim/movement';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { SPRINT_PACE, transportSpeed, tryBoard } from '../src/sim/transport';
import { dist } from '../src/sim/world';
import {
  DOUBLE_RIGHT_CLICK_MS,
  handleStreetRightClick,
  resetStreetRightClickState,
} from '../src/ui/mapClick';

function startLiveSim(seed = 515) {
  useGame.getState().startGame({ ...defaultGameOptions(), seed, citySize: 10 });
  const sim = useGame.getState().sim!;
  if (sim.world.phase !== 'week') sim.launchWeek();
  resetStreetRightClickState();
  return sim;
}

describe('RTS street Run Mode', () => {
  it('moves runners 1.65x faster than walkers without mid-minute position teleporting', () => {
    const sim = startLiveSim(515);
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    const walker = w.people[team.lieutenantId];
    const sprinter = w.people[team.memberIds[0]];

    // Place both hoods side-by-side on foot on the same street.
    walker.inVehicle = false;
    delete walker.vehicleKey;
    walker.buildingId = null;
    sprinter.inVehicle = false;
    delete sprinter.vehicleKey;
    sprinter.buildingId = null;

    const startPos = { x: w.blocks[0].center.x, y: w.blocks[0].center.y - 23 };
    const destPos = { x: w.blocks[3].center.x, y: startPos.y };
    walker.pos = { ...startPos };
    sprinter.pos = { ...startPos };

    expect(issueStreetOrder(w, gang.id, [walker.id], 'goTo', null, destPos).ok).toBe(true);
    expect(issueStreetOrder(w, gang.id, [sprinter.id], 'goTo', null, destPos, { running: true }).ok).toBe(true);

    expect(transportSpeed(walker, w)).toBeCloseTo(WALK_SPEED * movementScale(), 6);
    expect(transportSpeed(sprinter, w)).toBeCloseTo(WALK_SPEED * SPRINT_PACE * movementScale(), 6);
    expect(transportSpeed(sprinter, w) / transportSpeed(walker, w)).toBeCloseTo(1.65, 6);

    // Step 1 minute and compare ground covered along the same street corridor.
    stepPerson(walker, 1, undefined, w);
    stepPerson(sprinter, 1, undefined, w);
    const walkedDist = dist(startPos, walker.pos);
    const sprintedDist = dist(startPos, sprinter.pos);
    expect(sprintedDist / walkedDist).toBeCloseTo(SPRINT_PACE, 3);

    // Mid-tick toggle via `applyLiveMovement` (`fraction = 0.5`):
    // visible screen position must not jump a single millimetre at the moment of toggling.
    const visibleBefore = previewPosition(walker, 0.5, { x: 0, y: 0 }, w);
    const toggleRes = applyLiveMovement(w, 0.5, () => setRunMode(w, gang.id, [walker.id], true));
    expect(toggleRes.ok).toBe(true);
    expect(walker.runMode).toBe(true);
    const visibleAfter = previewPosition(walker, 0.5, { x: 0, y: 0 }, w);
    expect(visibleAfter.x).toBeCloseTo(visibleBefore.x, 6);
    expect(visibleAfter.y).toBeCloseTo(visibleBefore.y, 6);

    // Over the remaining half-minute (0.5 -> 1.0), the newly running hood advances at sprint speed.
    const posAtToggle = { ...visibleAfter };
    stepPerson(walker, 1, undefined, w);
    expect(dist(posAtToggle, walker.pos)).toBeCloseTo(0.5 * WALK_SPEED * SPRINT_PACE * movementScale(), 3);
  });

  it('clears temporary sprint flags on vehicle boarding or indoor/HQ arrival while preserving active runMode stance', () => {
    const sim = startLiveSim(516);
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    const tempRunner = w.people[team.lieutenantId];
    const stanceRunner = w.people[team.memberIds[0]];

    tempRunner.inVehicle = false;
    delete tempRunner.vehicleKey;
    stanceRunner.inVehicle = false;
    delete stanceRunner.vehicleKey;

    // Temporary sprint via `returnToBase(..., { running: true })` clears upon reaching HQ.
    expect(returnToBase(w, gang.id, tempRunner.id, { running: true }).ok).toBe(true);
    expect(tempRunner.sprintLeg).toBe(true);
    expect(transportSpeed(tempRunner, w)).toBeCloseTo(WALK_SPEED * SPRINT_PACE * movementScale(), 6);
    for (let i = 0; i < 60 && tempRunner.dest; i++) stepPerson(tempRunner, 1, undefined, w);
    expect(tempRunner.dest).toBeNull();
    expect(tempRunner.sprintLeg).toBeUndefined();
    expect(transportSpeed(tempRunner, w)).toBeCloseTo(WALK_SPEED * movementScale(), 6);

    // Temporary streetOrder.running clears automatically if boarding a fleet vehicle,
    // whereas persistent `runMode` stays enabled for future foot legs.
    setRunMode(w, gang.id, [stanceRunner.id], true);
    issueStreetOrder(w, gang.id, [tempRunner.id], 'goTo', null, w.blocks[2].center, { running: true });
    issueStreetOrder(w, gang.id, [stanceRunner.id], 'goTo', null, w.blocks[2].center);
    expect(tempRunner.streetOrder?.running).toBe(true);

    const carKey = `test:car`;
    (w.vehicleFleet ??= {})[carKey] = {
      kind: 'coupe',
      gangId: gang.id,
      teamId: team.id,
      staffId: null,
      slot: 0,
      pos: { ...tempRunner.pos },
      driverId: tempRunner.id,
      occupantIds: [tempRunner.id, stanceRunner.id],
      orderId: null,
      destination: { ...w.blocks[2].center },
      boarding: true,
      returning: false,
    };
    tempRunner.vehicleKey = carKey;
    stanceRunner.vehicleKey = carKey;
    stanceRunner.pos = { ...tempRunner.pos };
    tryBoard(w, w.vehicleFleet[carKey]);

    expect(tempRunner.inVehicle).toBe(true);
    expect(tempRunner.streetOrder?.running).toBeUndefined();
    expect(stanceRunner.runMode).toBe(true);
  });

  it('supports Walk/Run toggle, Shift+Right-Click sprint, and Double-Right-Click sprint while single Right-Click keeps current stance', () => {
    const sim = startLiveSim(517);
    const w = sim.world;
    const gang = sim.playerGang;
    const hoodId = w.teams[gang.teamIds[0]].lieutenantId;
    const hood = w.people[hoodId];
    hood.inVehicle = false;
    delete hood.vehicleKey;

    useGame.getState().selectPeople([hoodId]);
    const targetHit = {
      blockId: 1,
      buildingId: null,
      personId: null,
      point: { x: w.blocks[1].center.x, y: w.blocks[1].center.y },
    };

    // Single normal Right-Click in Walk stance -> walks (`running` unset).
    expect(handleStreetRightClick(targetHit, { shiftKey: false, now: 1000 })).toBe(true);
    expect(hood.streetOrder?.type).toBe('goTo');
    expect(hood.streetOrder?.running).toBeUndefined();

    // Second Right-Click within 320ms near the same point -> upgrades immediately to sprint!
    expect(handleStreetRightClick(targetHit, { shiftKey: false, now: 1000 + DOUBLE_RIGHT_CLICK_MS - 40 })).toBe(true);
    expect(hood.streetOrder?.running).toBe(true);

    // Single Right-Click > 320ms later resets back to current Walk stance.
    expect(handleStreetRightClick(targetHit, { shiftKey: false, now: 2000 })).toBe(true);
    expect(hood.streetOrder?.running).toBeUndefined();

    // Shift + Right-Click sprints immediately on the first click.
    expect(handleStreetRightClick(targetHit, { shiftKey: true, now: 3000 })).toBe(true);
    expect(hood.streetOrder?.running).toBe(true);

    // Store `toggleSelectedRunMode()` (`R` hotkey / Command Bar button) toggles persistent `runMode`,
    // and a subsequent single normal Right-Click preserves `runMode`.
    useGame.getState().toggleSelectedRunMode(true);
    expect(hood.runMode).toBe(true);
    expect(handleStreetRightClick(targetHit, { shiftKey: false, now: 4000 })).toBe(true);
    expect(hood.streetOrder?.running).toBe(true);

    act((s) => setRunMode(s.world, s.playerGang.id, [hoodId], false));
    expect(hood.runMode).toBeUndefined();
    expect(hood.streetOrder?.running).toBeUndefined();
  });

  it('activates 3D running gait, forward torso lean, elbow bend, and brisker stride cadence for runners', () => {
    const sim = startLiveSim(518);
    const w = sim.world;
    const gang = sim.playerGang;
    const hood = w.people[w.teams[gang.teamIds[0]].lieutenantId];
    hood.inVehicle = false;
    delete hood.vehicleKey;

    expect(isRunningFootMotion(w, hood)).toBe(false);
    expect(dailyMotion(w, hood).gait).toBeUndefined();

    setRunMode(w, gang.id, [hood.id], true);
    expect(isRunningFootMotion(w, hood)).toBe(true);
    expect(dailyMotion(w, hood).gait).toBe('run');

    // Verify `streetRunClip` forward Spine lean (~0.14 rad) and elbow flexion.
    const identity = [0, 0, 0, 1];
    const walkClip = new THREE.AnimationClip('walk', 1, [
      new THREE.QuaternionKeyframeTrack('Spine.quaternion', [0, 0.5, 1], [...identity, ...identity, ...identity]),
      new THREE.QuaternionKeyframeTrack('LeftForeArm.quaternion', [0, 0.5, 1], [...identity, ...identity, ...identity]),
      new THREE.QuaternionKeyframeTrack('LeftUpLeg.quaternion', [0, 0.5, 1], [
        ...new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, 0, 0)).toArray(),
        ...new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.2, 0, 0)).toArray(),
        ...new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, 0, 0)).toArray(),
      ]),
    ]);
    const runClip = streetRunClip(walkClip);
    const spineTrack = runClip.tracks.find((t) => t.name === 'Spine.quaternion')!;
    const spineEuler = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().fromArray(spineTrack.values, 0));
    expect(spineEuler.x).toBeCloseTo(0.14, 3);

    const elbowTrack = runClip.tracks.find((t) => t.name === 'LeftForeArm.quaternion')!;
    const elbowEuler = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().fromArray(elbowTrack.values, 0));
    expect(elbowEuler.z).toBeCloseTo(0.32, 3);

    // Verify `ActorMotion` advances stride phase faster per metre when running.
    const walkMotion = new ActorMotion();
    const runMotion = new ActorMotion();
    walkMotion.sample(1, 0, 0, true, 0, false);
    runMotion.sample(1, 0, 0, true, 0, true);
    const wPhase = walkMotion.sample(1, 0.4, 0, true, 0, false).phase;
    const rPhase = runMotion.sample(1, 0.4, 0, true, 0, true).phase;
    expect(rPhase).toBeGreaterThan(wPhase);
  });

  it('preserves runMode and streetOrder.running across Sim.fromSave and passes save schema validation', () => {
    const sim = startLiveSim(519);
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    const stanceHood = w.people[team.lieutenantId];
    const orderSprinter = w.people[team.memberIds[0]];
    stanceHood.inVehicle = false;
    delete stanceHood.vehicleKey;
    orderSprinter.inVehicle = false;
    delete orderSprinter.vehicleKey;

    setRunMode(w, gang.id, [stanceHood.id], true);
    issueStreetOrder(w, gang.id, [orderSprinter.id], 'goTo', null, w.blocks[2].center, { running: true });

    const snapshot = JSON.parse(JSON.stringify(sim.world));
    expect(() => validateSaveWorld(snapshot)).not.toThrow();

    const restored = Sim.fromSave(snapshot);
    expect(restored.world.people[stanceHood.id].runMode).toBe(true);
    expect(restored.world.people[orderSprinter.id].streetOrder?.running).toBe(true);
    expect(transportSpeed(restored.world.people[stanceHood.id], restored.world)).toBeCloseTo(
      WALK_SPEED * SPRINT_PACE * movementScale(),
      6,
    );
    expect(transportSpeed(restored.world.people[orderSprinter.id], restored.world)).toBeCloseTo(
      WALK_SPEED * SPRINT_PACE * movementScale(),
      6,
    );
  });
});
