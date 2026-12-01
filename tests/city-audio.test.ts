import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

const calls: { kind: string; gain: number; pan: number }[] = [];
let lastVehicles: { key: string; gain: number; pan: number }[] = [];
let lastSirenTarget: { key: string; gain: number; pan: number; doppler: number } | null = null;

vi.mock('../src/audio/streetSound', () => ({
  streetSound: {
    shot: (_k: string, gain: number, pan: number) => calls.push({ kind: 'shot', gain, pan }),
    blow: (_h: boolean, gain: number, pan: number) => calls.push({ kind: 'blow', gain, pan }),
    fall: (gain: number, pan: number) => calls.push({ kind: 'fall', gain, pan }),
    explosion: (gain: number, pan: number) => calls.push({ kind: 'explosion', gain, pan }),
    flash: (gain: number, pan: number) => calls.push({ kind: 'flash', gain, pan }),
    carDoor: (gain: number, pan: number) => calls.push({ kind: 'carDoor', gain, pan }),
    carSpeed: (gain: number, pan: number) => calls.push({ kind: 'carSpeed', gain, pan }),
    tramBell: (gain: number, pan: number) => calls.push({ kind: 'tramBell', gain, pan }),
    policeWhistle: (gain: number, pan: number) => calls.push({ kind: 'policeWhistle', gain, pan }),
    siren: (gain: number, pan: number) => calls.push({ kind: 'siren', gain, pan }),
    setBeds: () => {},
    updateVehicles: (vehicles: { key: string; gain: number; pan: number }[]) => {
      lastVehicles = vehicles;
    },
    updateSiren: (target: { key: string; gain: number; pan: number; doppler: number } | null) => {
      lastSirenTarget = target;
    },
  },
}));

const { CityAudio } = await import('../src/render/cityAudio');
const { presentAttack, presentBuildingEffect } = await import('../src/sim/presentationEvents');

function setup() {
  const world = { week: 1, minute: 10, people: {} } as never;
  const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, -500, 500);
  camera.position.set(100, 100, 100);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  const audio = new CityAudio();
  const target = new THREE.Vector3(0, 0, 0);
  // Uses the original 10-argument signature to verify backwards compatibility.
  const run = (fast = false, delta = 0.016) =>
    audio.update(world, camera, target, 60, 1, delta, true, fast, [], 0);
  run();
  return { world, camera, target, audio, run };
}

const person = (id: number, x: number, y: number) => ({ id, pos: { x, y } }) as never;

describe('the city heard from the camera', () => {
  it('plays a gunshot near the view loud and one far off quietly or not at all', () => {
    const { world, run } = setup();
    calls.length = 0;
    presentAttack(world, person(1, 2, 2), person(2, 4, 4), 'pistol', true);
    presentAttack(world, person(3, 40, 0), person(4, 42, 0), 'pistol', true);
    presentAttack(world, person(5, 400, 400), person(6, 402, 400), 'pistol', true);
    run();
    expect(calls.length).toBe(2);
    expect(calls[0].gain).toBeGreaterThan(calls[1].gain);
  });

  it('places sounds left and right across the screen', () => {
    const { world, run } = setup();
    calls.length = 0;
    presentBuildingEffect(world, 'explosion', { x: -30, y: 30 });
    presentBuildingEffect(world, 'explosion', { x: 30, y: -30 });
    run();
    expect(calls.map(c => Math.sign(c.pan)).sort()).toEqual([-1, 1]);
  });

  it('limits a burst and stays silent at the fastest speeds', () => {
    const { world, run } = setup();
    calls.length = 0;
    for (let i = 0; i < 20; i++) presentAttack(world, person(i, 1, 1), person(100 + i, 2, 2), undefined, true);
    run();
    expect(calls.length).toBe(6);
    calls.length = 0;
    presentAttack(world, person(50, 1, 1), person(51, 2, 2), 'tommy', true);
    run(true);
    expect(calls.length).toBe(0);
  });

  it('does not play periodic traffic horns', () => {
    const { world, camera, target, audio } = setup();
    calls.length = 0;
    const vehicles = [
      { key: 'v1', kind: 'coupe' as const, x: -12, z: 12, vx: 5, vz: 0, speed: 1 },
      { key: 'v2', kind: 'truck' as const, x: 14, z: -14, vx: -4, vz: 0, speed: 0.8 },
    ];
    for (let i = 0; i < 300; i++) {
      audio.update(world, camera, target, 60, 1, 0.5, true, false, [], 0, { vehicles });
    }
    expect(calls.filter(c => c.kind === 'horn')).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('positions responder sirens spatially left vs. right and caps vehicle voices at 4', () => {
    const { world, camera, target, audio } = setup();
    calls.length = 0;

    const sevenVehicles = Array.from({ length: 7 }, (_, idx) => ({
      key: `car-${idx}`,
      kind: (idx % 2 === 0 ? 'coupe' : 'truck') as 'coupe' | 'truck',
      x: (idx - 3) * 8,
      z: -(idx - 3) * 8,
      vx: 6,
      vz: 0,
      speed: 1,
    }));

    // Left-of-screen responder vs right-of-screen responder in isometric projection.
    audio.update(world, camera, target, 60, 1, 0.05, true, false, [], 1, {
      vehicles: sevenVehicles,
      responderList: [{ id: 10, x: -28, z: 28, vx: 6, vz: -6, inVehicle: true }],
    });
    expect(lastVehicles.length).toBe(4);
    expect(lastSirenTarget).not.toBeNull();
    const leftPan = lastSirenTarget!.pan;
    expect(leftPan).toBeLessThan(0);

    audio.update(world, camera, target, 60, 1, 0.05, true, false, [], 1, {
      vehicles: sevenVehicles,
      responderList: [{ id: 11, x: 28, z: -28, vx: -6, vz: 6, inVehicle: true }],
    });
    const rightPan = lastSirenTarget!.pan;
    expect(rightPan).toBeGreaterThan(0);

    // Silences immediately on fast-forward or pause.
    audio.update(world, camera, target, 60, 1, 0.05, true, true, [], 1, {
      vehicles: sevenVehicles,
      responderList: [{ id: 11, x: 28, z: -28, inVehicle: true }],
    });
    expect(lastVehicles).toEqual([]);
    expect(lastSirenTarget).toBeNull();

    audio.update(world, camera, target, 60, 1, 0.05, false, false, [], 1, {
      vehicles: sevenVehicles,
      responderList: [{ id: 11, x: 28, z: -28, inVehicle: true }],
    });
    expect(lastVehicles).toEqual([]);
    expect(lastSirenTarget).toBeNull();
  });
});
