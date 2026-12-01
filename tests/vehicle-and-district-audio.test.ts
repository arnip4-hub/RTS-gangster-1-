import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { defaultGameOptions } from '../src/app/newGame';
import { CityAmbienceController, DEFAULT_AMBIENCE_WEIGHTS } from '../src/audio/cityAmbience';
import { streetSound } from '../src/audio/streetSound';
import { VehicleAudioPool } from '../src/audio/vehicleAudio';
import { CityAudio, computeCameraAmbienceWeights } from '../src/render/cityAudio';
import { CELL } from '../src/sim/constants';
import { Sim } from '../src/sim/sim';
import { cityZones } from '../src/sim/zones';

function createFakeAudioContext() {
  let bufferCreations = 0;
  const stoppedNodes: string[] = [];

  const makeParam = (initial = 0) => {
    const p = {
      value: initial,
      setValueAtTime: vi.fn((v: number) => { p.value = v; }),
      exponentialRampToValueAtTime: vi.fn((v: number) => { p.value = v; }),
      setTargetAtTime: vi.fn((v: number) => { p.value = v; }),
      cancelScheduledValues: vi.fn(),
    };
    return p;
  };

  const makeNode = (kind: string, extra: Record<string, unknown> = {}) => {
    const node: Record<string, unknown> = {
      connect: vi.fn((dest: unknown) => dest),
      disconnect: vi.fn(),
      ...extra,
    };
    if (kind === 'osc' || kind === 'bufferSource') {
      node.start = vi.fn();
      node.stop = vi.fn(() => { stoppedNodes.push(kind); });
    }
    return node;
  };

  const ctx = {
    state: 'running',
    currentTime: 0,
    sampleRate: 44100,
    destination: {},
    createGain: () => makeNode('gain', { gain: makeParam(1) }),
    createStereoPanner: () => makeNode('panner', { pan: makeParam(0) }),
    createBiquadFilter: () => makeNode('filter', { type: 'lowpass', frequency: makeParam(400), Q: { value: 1 } }),
    createOscillator: () => makeNode('osc', { type: 'sine', frequency: makeParam(220) }),
    createBufferSource: () => makeNode('bufferSource', { buffer: null, loop: false, playbackRate: { value: 1 } }),
    createConvolver: () => makeNode('convolver', { buffer: null }),
    createBuffer: (_ch: number, len: number) => {
      bufferCreations++;
      return {
        duration: len / 44100,
        getChannelData: () => new Float32Array(len),
      };
    },
  };

  return {
    ctx: ctx as unknown as AudioContext,
    getBufferCreations: () => bufferCreations,
    stoppedNodes,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('1920s vehicle audio pool, mechanical coaster siren, and tram/whistle cues', () => {
  it('caps pooled vehicle voices at 4, pans left/right, reuses shared noise buffer, and silences on fast/pause/dispose', () => {
    const { ctx, getBufferCreations, stoppedNodes } = createFakeAudioContext();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const sharedNoise = ctx.createBuffer(1, 44100, 44100);
    const initialBuffers = getBufferCreations();

    const pool = new VehicleAudioPool();
    const rig = { ctx, dry, wet, noise: sharedNoise };

    const sixCars = [
      { key: 'c1', kind: 'coupe' as const, gain: 0.9, pan: -0.75, speed: 1.0, doppler: 1.05 },
      { key: 'c2', kind: 'truck' as const, gain: 0.8, pan: 0.65, speed: 0.75, doppler: 0.96 },
      { key: 'c3', kind: 'speedster' as const, gain: 0.7, pan: -0.25, speed: 1.25, doppler: 1.08 },
      { key: 'c4', kind: 'hearse' as const, gain: 0.6, pan: 0.4, speed: 0.85, doppler: 1.0 },
      { key: 'c5', kind: 'coupe' as const, gain: 0.5, pan: 0.1, speed: 0.9, doppler: 1.0 },
      { key: 'c6', kind: 'truck' as const, gain: 0.4, pan: -0.1, speed: 0.7, doppler: 1.0 },
    ];

    for (let frame = 0; frame < 30; frame++) {
      pool.updateVehicles(rig, sixCars, { key: 'tram:0:0', gain: 0.5, pan: 0.2, moving: true }, 1.0, true, false);
      pool.updateSiren(rig, { key: 'resp:1', gain: 0.85, pan: -0.6, doppler: 1.04 }, 0.05, true, false);
    }

    expect(pool.activeVehicleCount).toBe(4);
    expect(pool.sirenState.active).toBe(true);
    expect(pool.sirenState.pan).toBeCloseTo(-0.6, 5);
    // Zero per-frame AudioBuffer allocations!
    expect(getBufferCreations()).toBe(initialBuffers);

    // Siren tracks responder moving to the right side of the screen.
    pool.updateSiren(rig, { key: 'resp:1', gain: 0.85, pan: 0.7, doppler: 0.95 }, 0.1, true, false);
    expect(pool.sirenState.pan).toBeCloseTo(0.7, 5);

    // Fast-forward silences vehicles and siren immediately.
    pool.updateVehicles(rig, sixCars, { key: 'tram:0:0', gain: 0.5, pan: 0.2, moving: true }, 1.0, true, true);
    pool.updateSiren(rig, { key: 'resp:1', gain: 0.85, pan: 0.7, doppler: 1 }, 0.05, true, true);
    expect(pool.activeVehicleCount).toBe(0);
    expect(pool.sirenState.active).toBe(false);

    // Zoomed out to City Plan height silences street vehicle voices.
    pool.updateVehicles(rig, sixCars, null, 0.1, true, false);
    expect(pool.activeVehicleCount).toBe(0);

    // Clean disposal stops all pooled oscillators & buffer sources.
    pool.dispose();
    expect(stoppedNodes.length).toBeGreaterThan(0);
  });

  it('triggers tram departure bell and foot-officer whistle with cooldowns', () => {
    const world = { week: 1, minute: 600, people: {} } as never;
    const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, -500, 500);
    camera.position.set(100, 100, 100);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    const target = new THREE.Vector3(0, 0, 0);

    const bells: number[] = [];
    const whistles: number[] = [];
    const cityAudio = new CityAudio();

    const bellSpy = vi.spyOn(streetSound, 'tramBell').mockImplementation((_g, pan) => { bells.push(pan); });
    const whistleSpy = vi.spyOn(streetSound, 'policeWhistle').mockImplementation((_g, pan) => { whistles.push(pan); });
    vi.spyOn(streetSound, 'setBeds').mockImplementation(() => {});
    vi.spyOn(streetSound, 'updateVehicles').mockImplementation(() => {});
    vi.spyOn(streetSound, 'updateSiren').mockImplementation(() => {});

    // Frame 1: tram stopped at station, foot officer begins pursuit on left.
    cityAudio.update(world, camera, target, 80, 1, 0.5, true, false, [], 0, {
      trams: [{ key: 'tram:0:1', x: -15, z: 15, dx: 1, dz: 0, moving: false, stopped: true }],
      responderList: [{ id: 77, x: -20, z: 20, inVehicle: false, pursuingFoot: true }],
    });
    expect(whistles.length).toBe(1);
    expect(whistles[0]).toBeLessThan(0);
    expect(bells.length).toBe(0);

    // Frame 2: tram pulls away from stop -> rings double brass bell once; officer whistle stays on cooldown.
    cityAudio.update(world, camera, target, 80, 1, 0.5, true, false, [], 0, {
      trams: [{ key: 'tram:0:1', x: -14, z: 15, dx: 1, dz: 0, moving: true, stopped: false }],
      responderList: [{ id: 77, x: -19, z: 19, inVehicle: false, pursuingFoot: true }],
    });
    expect(bells.length).toBe(1);
    expect(bells[0]).toBeLessThan(0);
    expect(whistles.length).toBe(1);

    bellSpy.mockRestore();
    whistleSpy.mockRestore();
  });
});

describe('district and time-of-day ambience weights', () => {
  it('shifts smoothly between daytime downtown, harbor waterfront, industrial/rail belt, and 02:00 night hours', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 101 });
    const w = sim.world;
    const zones = cityZones(w);

    const downtownBlock = w.blocks.find(
      b => b.layout?.mergedInto == null &&
        (b.district === 'downtown' || b.district === 'commercial') &&
        !zones.harborBlocks.has(b.id) &&
        !zones.industrialBeltBlocks.has(b.id),
    )!;
    const harborId = [...zones.harborBlocks][0]!;
    const harborBlock = w.blocks[harborId]!;
    const indRailId = [...zones.railAdjacent][0] ?? [...zones.industrialBeltBlocks][0]!;
    const indBlock = w.blocks[indRailId]!;

    // 12:00 noon (minute 720) vs 02:00 night (minute 120) without mutating simulation RNG.
    const rngBefore = w.rngState;
    w.minute = 12 * 60;
    const dayDowntown = computeCameraAmbienceWeights(
      w,
      (downtownBlock.gx + 0.5) * CELL,
      (downtownBlock.gy + 0.5) * CELL,
      false,
    );
    const dayHarbor = computeCameraAmbienceWeights(
      w,
      (harborBlock.gx + 0.5) * CELL,
      (harborBlock.gy + 0.5) * CELL,
      false,
    );
    const dayIndustrial = computeCameraAmbienceWeights(
      w,
      (indBlock.gx + 0.5) * CELL,
      (indBlock.gy + 0.5) * CELL,
      true,
    );

    w.minute = 2 * 60;
    const nightDowntown = computeCameraAmbienceWeights(
      w,
      (downtownBlock.gx + 0.5) * CELL,
      (downtownBlock.gy + 0.5) * CELL,
      false,
    );

    expect(w.rngState).toBe(rngBefore);
    expect(dayDowntown.dayActivity).toBeCloseTo(1, 5);
    expect(nightDowntown.dayActivity).toBeCloseTo(0.1, 5);
    expect(dayDowntown.urban).toBeGreaterThan(0.5);

    expect(dayHarbor.harbor).toBeGreaterThan(dayDowntown.harbor);
    expect(dayIndustrial.industrial).toBeGreaterThan(dayDowntown.industrial);
    if (zones.railAdjacent.size > 0) {
      expect(dayIndustrial.rail).toBeGreaterThan(0.2);
    }
    expect(dayIndustrial.indoorsDuck).toBe(true);
    expect(dayDowntown.indoorsDuck).toBe(false);
  });

  it('keeps CityAmbienceController strictly non-musical without streaming bed-street MP3s on ambienceBus', () => {
    vi.stubGlobal('Audio', class {
      constructor() {
        throw new Error('CityAmbienceController must never stream recorded jazz MP3s onto ambienceBus');
      }
    });
    const { ctx, stoppedNodes } = createFakeAudioContext();
    const out = ctx.createGain();
    const sharedNoise = ctx.createBuffer(1, 44100, 44100);
    const ctrl = new CityAmbienceController();

    ctrl.update(ctx, out, sharedNoise, 0.9, { ...DEFAULT_AMBIENCE_WEIGHTS, dayActivity: 1, urban: 1 }, 0.05, true, false);
    ctrl.update(ctx, out, sharedNoise, 0.9, { ...DEFAULT_AMBIENCE_WEIGHTS, dayActivity: 0.1, urban: 0.8 }, 0.05, true, false);
    ctrl.dispose();
    expect(stoppedNodes.length).toBeGreaterThan(0);
  });
});
