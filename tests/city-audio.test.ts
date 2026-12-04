import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

const calls: { kind: string; gain: number; pan: number }[] = [];
let lastVehicles: { key: string; gain: number; pan: number }[] = [];
let lastSirenTarget: { key: string; gain: number; pan: number; doppler: number } | null = null;
let lastFireBellTarget: { key: string; gain: number; pan: number; doppler: number } | null = null;
let lastNightlife: { buildingId?: number; proximity: number; pan: number; indoorsDuck: boolean } | null = null;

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
    fireBell: (gain: number, pan: number) => calls.push({ kind: 'fireBell', gain, pan }),
    siren: (gain: number, pan: number) => calls.push({ kind: 'siren', gain, pan }),
    setBeds: () => {},
    updateVehicles: (vehicles: { key: string; gain: number; pan: number }[]) => {
      lastVehicles = vehicles;
    },
    updateSiren: (target: { key: string; gain: number; pan: number; doppler: number } | null) => {
      lastSirenTarget = target;
    },
    updateFireBell: (target: { key: string; gain: number; pan: number; doppler: number } | null) => {
      lastFireBellTarget = target;
    },
    updateNightlife: (spillover: { buildingId?: number; proximity: number; pan: number; indoorsDuck: boolean } | null) => {
      lastNightlife = spillover;
    },
  },
}));

const { CityAudio } = await import('../src/render/cityAudio');
const { NightlifeSpilloverController } = await import('../src/audio/nightlifeSpillover');
const { VehicleAudioPool } = await import('../src/audio/vehicleAudio');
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

  it('activates muffled 1920s nightlife spillover outside open speakeasy, jazzClub, and brothel venues only at night and street zoom', () => {
    const { camera, target, audio } = setup();
    const nightWorld = {
      week: 1,
      minute: 21 * 60 + 30, // 21:30 evening
      rngState: 987654321,
      people: {},
      buildings: {
        1: { id: 1, typeId: 'speakeasy', state: 'trading', fbiClosedWeek: null, pos: { x: -12, y: 12 } },
      },
    } as never;

    // Close to an open speakeasy at 21:30 -> active & panned left in isometric view.
    audio.update(nightWorld, camera, target, 60, 0.85, 0.05, true, false, [], 0);
    expect(lastNightlife).not.toBeNull();
    expect(lastNightlife!.buildingId).toBe(1);
    expect(lastNightlife!.proximity).toBeGreaterThan(0.4);
    expect(lastNightlife!.pan).toBeLessThan(0);

    // Late night 01:30 outside an open brothel (`whorehouse`) to the right -> active & panned right.
    const lateNightWorld = {
      week: 1,
      minute: 1 * 60 + 30, // 01:30
      people: {},
      buildings: {
        2: { id: 2, typeId: 'whorehouse', state: 'trading', fbiClosedWeek: null, pos: { x: 14, y: -14 } },
      },
    } as never;
    audio.update(lateNightWorld, camera, target, 60, 0.9, 0.05, true, false, [], 0);
    expect(lastNightlife).not.toBeNull();
    expect(lastNightlife!.buildingId).toBe(2);
    expect(lastNightlife!.pan).toBeGreaterThan(0);

    // Jazz club right outside the door is louder than half a block away.
    const jazzDoorWorld = {
      week: 1,
      minute: 22 * 60,
      people: {},
      buildings: {
        3: { id: 3, typeId: 'jazzClub', state: 'trading', fbiClosedWeek: null, pos: { x: 2, y: 2 } },
      },
    } as never;
    audio.update(jazzDoorWorld, camera, target, 60, 1, 0.05, true, false, [], 0);
    const doorProx = lastNightlife!.proximity;
    (jazzDoorWorld as { buildings: Record<number, { pos: { x: number; y: number } }> }).buildings[3].pos = { x: 32, y: 0 };
    audio.update(jazzDoorWorld, camera, target, 60, 1, 0.05, true, false, [], 0);
    expect(lastNightlife!.proximity).toBeLessThan(doorProx);

    // Silent at midday (12:00).
    const middayWorld = { ...(nightWorld as object), minute: 12 * 60 } as never;
    audio.update(middayWorld, camera, target, 60, 0.9, 0.05, true, false, [], 0);
    expect(lastNightlife).toBeNull();

    // Silent when zoomed out to overhead plan height (`zoom < 0.35`), paused, or fast-forwarding.
    audio.update(nightWorld, camera, target, 60, 0.2, 0.05, true, false, [], 0);
    expect(lastNightlife).toBeNull();
    audio.update(nightWorld, camera, target, 60, 0.9, 0.05, false, false, [], 0);
    expect(lastNightlife).toBeNull();
    audio.update(nightWorld, camera, target, 60, 0.9, 0.05, true, true, [], 0);
    expect(lastNightlife).toBeNull();

    // Silent when venue is FBI-closed or damaged/derelict.
    const closedWorld = {
      week: 1,
      minute: 22 * 60,
      people: {},
      buildings: {
        1: { id: 1, typeId: 'speakeasy', state: 'trading', fbiClosedWeek: 1, pos: { x: 2, y: 2 } },
        2: { id: 2, typeId: 'jazzClub', state: 'damaged', fbiClosedWeek: null, pos: { x: 3, y: 3 } },
      },
    } as never;
    audio.update(closedWorld, camera, target, 60, 0.9, 0.05, true, false, [], 0);
    expect(lastNightlife).toBeNull();
    expect((nightWorld as { rngState: number }).rngState).toBe(987654321);
  });

  it('routes muffled upright bass and detuned saloon piano through a heavy lowpass occlusion filter and pauses when silent', () => {
    let createdOscillators = 0;
    const detunes: number[] = [];
    let filterCutoff = 0;
    let masterTarget = 0;

    const makeParam = (onTarget?: (v: number) => void) => ({
      value: 0,
      setValueAtTime: vi.fn((v: number) => { onTarget?.(v); }),
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
      setTargetAtTime: vi.fn((v: number) => { onTarget?.(v); }),
    });

    const mockCtx = {
      currentTime: 10,
      createGain: () => {
        let isMaster = false;
        const node = {
          gain: makeParam((v) => { if (isMaster) masterTarget = v; }),
          connect: vi.fn((dest: unknown) => {
            if (dest === ambienceOut) isMaster = true;
            return dest;
          }),
          disconnect: vi.fn(),
        };
        return node;
      },
      createBiquadFilter: () => ({
        type: 'lowpass',
        frequency: makeParam((v) => { filterCutoff = v; }),
        Q: { value: 1 },
        connect: vi.fn((dest: unknown) => dest),
        disconnect: vi.fn(),
      }),
      createStereoPanner: () => ({
        pan: makeParam(),
        connect: vi.fn((dest: unknown) => dest),
        disconnect: vi.fn(),
      }),
      createOscillator: () => {
        createdOscillators++;
        return {
          type: 'sine',
          frequency: makeParam(),
          detune: makeParam((v) => detunes.push(v)),
          connect: vi.fn((dest: unknown) => dest),
          start: vi.fn(),
          stop: vi.fn(),
        };
      },
    } as unknown as AudioContext;
    const ambienceOut = {} as GainNode;

    const ctrl = new NightlifeSpilloverController();
    ctrl.update(mockCtx, ambienceOut, { proximity: 0.9, pan: -0.4, indoorsDuck: false }, 0.05, true, false);
    expect(ctrl.status.active).toBe(true);
    expect(filterCutoff).toBeGreaterThan(500);
    expect(filterCutoff).toBeLessThanOrEqual(580);
    expect(masterTarget).toBeGreaterThan(0.1);
    expect(createdOscillators).toBeGreaterThanOrEqual(2);
    expect(detunes).toContain(-3.5);
    expect(detunes).toContain(3.5);

    // Pause / leave earshot -> ramps master gain to 0 and stops scheduling new oscillators.
    const countBeforeSilence = createdOscillators;
    ctrl.update(mockCtx, ambienceOut, null, 0.7, true, false);
    ctrl.update(mockCtx, ambienceOut, null, 0.7, true, false);
    expect(ctrl.status.active).toBe(false);
    expect(masterTarget).toBe(0);
    expect(createdOscillators).toBe(countBeforeSilence);

    ctrl.dispose();
    expect(ctrl.status.active).toBe(false);
  });

  it('routes outbound fireEngine responders to spatial clanging brass fire-bell audio without traffic horns and silences when parked or fast-forwarding', () => {
    const { world, camera, target, audio } = setup();
    calls.length = 0;

    // Outbound fireEngine approaching from the left: activates spatial fire bell, NOT police coaster siren, and fires zero horns.
    audio.update(world, camera, target, 60, 1, 0.05, true, false, [], 1, {
      vehicles: [{ key: 'fireEngine:77', kind: 'fireEngine', x: -24, z: 24, vx: 8.2, vz: -8.2, speed: 1.32 }],
      responderList: [{ id: 77, x: -24, z: 24, vx: 8.2, vz: -8.2, inVehicle: true, kind: 'fireEngine' }],
    });
    expect(lastFireBellTarget).not.toBeNull();
    expect(lastFireBellTarget!.pan).toBeLessThan(0);
    expect(lastFireBellTarget!.doppler).toBeGreaterThan(1);
    expect(lastSirenTarget).toBeNull();
    expect(calls.filter((c) => c.kind === 'horn')).toEqual([]);

    // Parked at the fire scene (`inVehicle: false`) or fast-forwarding -> fire bell silences immediately.
    audio.update(world, camera, target, 60, 1, 0.05, true, false, [], 0, {
      responderList: [{ id: 77, x: -24, z: 24, inVehicle: false, kind: 'fireEngine' }],
    });
    expect(lastFireBellTarget).toBeNull();

    audio.update(world, camera, target, 60, 1, 0.05, true, true, [], 1, {
      responderList: [{ id: 77, x: 20, z: -20, inVehicle: true, kind: 'fireEngine' }],
    });
    expect(lastFireBellTarget).toBeNull();

    // Verify VehicleAudioPool synthesizes rapid ~4.1 strikes/sec resonant brass bell clangs (780 / 1690 / 2420 Hz) and stops when parked.
    const oscFreqs: number[] = [];
    const makeParam = (onSet?: (v: number) => void) => ({
      value: 0,
      setValueAtTime: vi.fn((v: number) => onSet?.(v)),
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
      setTargetAtTime: vi.fn((v: number) => onSet?.(v)),
    });
    const mockRig = {
      ctx: {
        currentTime: 5,
        createGain: () => ({ gain: makeParam(), connect: vi.fn((d: unknown) => d), disconnect: vi.fn() }),
        createStereoPanner: () => ({ pan: makeParam(), connect: vi.fn((d: unknown) => d), disconnect: vi.fn() }),
        createBiquadFilter: () => ({ type: 'bandpass', frequency: makeParam(), Q: { value: 1 }, connect: vi.fn((d: unknown) => d), disconnect: vi.fn() }),
        createBufferSource: () => ({ buffer: null, loop: false, connect: vi.fn((d: unknown) => d), start: vi.fn(), stop: vi.fn() }),
        createOscillator: () => ({
          type: 'sine',
          frequency: makeParam((hz) => oscFreqs.push(Math.round(hz))),
          connect: vi.fn((d: unknown) => d),
          start: vi.fn(),
          stop: vi.fn(),
        }),
      } as unknown as AudioContext,
      dry: {} as GainNode,
      wet: {} as GainNode,
      noise: {} as AudioBuffer,
    };

    const pool = new VehicleAudioPool();
    for (let step = 0; step < 20; step++) {
      pool.updateFireBell(mockRig, { key: 'fire:77', gain: 0.85, pan: 0.45, doppler: 1 }, 0.05, true, false);
    }
    expect(pool.fireBellState.active).toBe(true);
    expect(pool.fireBellState.pan).toBeCloseTo(0.45, 5);
    expect(pool.fireBellState.strikes).toBeGreaterThanOrEqual(4);
    expect(pool.fireBellState.strikes).toBeLessThanOrEqual(6);
    expect(oscFreqs).toContain(780);
    expect(oscFreqs).toContain(1690);
    expect(oscFreqs).toContain(2420);

    const strikesBeforePark = pool.fireBellState.strikes;
    pool.updateFireBell(mockRig, null, 0.05, true, false);
    expect(pool.fireBellState.active).toBe(false);
    expect(pool.fireBellState.strikes).toBe(strikesBeforePark);
    pool.dispose();
  });
});
