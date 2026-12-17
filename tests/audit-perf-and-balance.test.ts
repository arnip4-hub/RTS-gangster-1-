import { describe, expect, it, vi } from 'vitest';

const gainDisconnects: string[] = [];
const sourceStops: string[] = [];
let bedFireSample: AudioBuffer | null = null;
let mockAudioBus: { ctx: AudioContext; out: GainNode; noise: AudioBuffer } | null = null;
let mockAmbienceBus: { ctx: AudioContext; out: GainNode; noise: AudioBuffer } | null = null;

vi.mock('../src/audio/audio', () => ({
  audio: {
    bus: () => mockAudioBus,
    ambienceBus: () => mockAmbienceBus,
  },
}));

vi.mock('../src/audio/samples', () => ({
  sample: (name: string) => (name === 'bed-fire' ? bedFireSample : null),
  playSample: () => false,
}));

import { streetSound } from '../src/audio/streetSound';
import { VehicleAudioPool } from '../src/audio/vehicleAudio';
import { defaultGameOptions } from '../src/app/newGame';
import { Sim } from '../src/sim/sim';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { allocateGangWeapons, allocateWeapons } from '../src/sim/weapons';
import { allBuildings, buildingDoor, gangMembers } from '../src/sim/world';
import { recordCrime, tickWitnessReports } from '../src/sim/events';
import { caseEvidenceStrength, caseHasWarrant } from '../src/sim/caseEvidence';
import { tickPoliceCases } from '../src/sim/policeCases';
import { hourOfDay } from '../src/sim/calendar';

function makeAudioParam() {
  return {
    value: 0,
    setValueAtTime: vi.fn((v: number) => {
      void v;
    }),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
  };
}

function makeMockAudioContext() {
  let gainIdx = 0;
  let srcIdx = 0;
  let stereoPanners = 0;
  const oscillators: { onended: (() => void) | null; stopCalls: number }[] = [];
  const gainNodes: { label: string; disconnected: boolean }[] = [];

  const ctx = {
    state: 'running',
    currentTime: 2,
    sampleRate: 8000,
    createBuffer: (_ch: number, length: number) => ({
      duration: length / 8000,
      getChannelData: () => new Float32Array(length),
    }),
    createConvolver: () => ({
      buffer: null,
      connect: vi.fn((dest: unknown) => dest),
      disconnect: vi.fn(),
    }),
    createGain: () => {
      const label = `gain-${gainIdx++}`;
      const record = { label, disconnected: false };
      gainNodes.push(record);
      return {
        __label: label,
        gain: makeAudioParam(),
        connect: vi.fn((dest: unknown) => dest),
        disconnect: vi.fn(() => {
          record.disconnected = true;
          gainDisconnects.push(label);
        }),
      };
    },
    createStereoPanner: () => {
      stereoPanners++;
      return {
        pan: makeAudioParam(),
        connect: vi.fn((dest: unknown) => dest),
        disconnect: vi.fn(),
      };
    },
    createBiquadFilter: () => ({
      type: 'lowpass',
      frequency: makeAudioParam(),
      Q: { value: 1 },
      connect: vi.fn((dest: unknown) => dest),
      disconnect: vi.fn(),
    }),
    createBufferSource: () => {
      const label = `src-${srcIdx++}`;
      return {
        buffer: null,
        loop: false,
        playbackRate: { value: 1 },
        onended: null as (() => void) | null,
        connect: vi.fn((dest: unknown) => dest),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(() => {
          sourceStops.push(label);
        }),
      };
    },
    createOscillator: () => {
      const oscRecord = { onended: null as (() => void) | null, stopCalls: 0 };
      oscillators.push(oscRecord);
      return {
        type: 'sine',
        frequency: makeAudioParam(),
        detune: makeAudioParam(),
        set onended(fn: (() => void) | null) {
          oscRecord.onended = fn;
        },
        get onended() {
          return oscRecord.onended;
        },
        connect: vi.fn((dest: unknown) => dest),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(() => {
          oscRecord.stopCalls++;
        }),
      };
    },
  } as unknown as AudioContext;

  return {
    ctx,
    getStereoPannerCount: () => stereoPanners,
    oscillators,
    gainNodes,
  };
}

describe('Fix Batch B — Web Audio leak cleanup, hot-path helpers, and 2-week AI/law balance', () => {
  it('disconnects bed-fire GainNode, cancels pending fall timers on quiet(), and pools fire-bell panner nodes', () => {
    vi.useFakeTimers();
    try {
      gainDisconnects.length = 0;
      sourceStops.length = 0;
      const { ctx, getStereoPannerCount, oscillators, gainNodes } = makeMockAudioContext();
      const out = ctx.createGain();
      const ambienceOut = ctx.createGain();
      const noise = ctx.createBuffer(1, 8000, 8000);
      bedFireSample = ctx.createBuffer(1, 8000, 8000);
      mockAudioBus = { ctx, out, noise };
      mockAmbienceBus = { ctx, out: ambienceOut, noise };

      // Activate recorded `bed-fire` and schedule a delayed body-fall cue.
      streetSound.setBeds(0.5, 0.85, undefined, 0.05, true, false);
      streetSound.fall(0.8, 0.2);

      const disconnectsBeforeQuiet = gainDisconnects.length;
      streetSound.quiet();

      // `bed-fire` source stopped AND its gain node disconnected cleanly.
      expect(sourceStops.length).toBeGreaterThanOrEqual(1);
      expect(gainDisconnects.length).toBeGreaterThan(disconnectsBeforeQuiet);

      // Advancing past 350ms after `quiet()` must NOT trigger the cancelled body-fall synth.
      const oscCountAfterQuiet = oscillators.length;
      vi.advanceTimersByTime(500);
      expect(oscillators.length).toBe(oscCountAfterQuiet);

      // Verify `VehicleAudioPool` reuses a single persistent StereoPannerNode across many fire-bell clangs
      // and disconnects per-strike GainNodes when `onended` fires or when paused/disposed.
      const pannersBeforePool = getStereoPannerCount();
      const pool = new VehicleAudioPool();
      const rig = { ctx, dry: out, wet: out, noise };
      for (let i = 0; i < 40; i++) {
        pool.updateFireBell(rig, { key: 'fireEngine:10', gain: 0.9, pan: -0.35, doppler: 1.02 }, 0.05, true, false);
      }
      expect(pool.fireBellState.strikes).toBeGreaterThanOrEqual(8);
      // Only 1 persistent StereoPannerNode allocated for the fire-bell bus across 8+ clangs!
      expect(getStereoPannerCount() - pannersBeforePool).toBe(1);

      // Firing `onended` on completed strike oscillators disconnects their strike GainNodes.
      const disconnectedBeforeEnded = gainNodes.filter((g) => g.disconnected).length;
      for (const osc of oscillators) osc.onended?.();
      expect(gainNodes.filter((g) => g.disconnected).length).toBeGreaterThan(disconnectedBeforeEnded);

      // Pausing (`running = false`) immediately silences the fire-bell bus.
      pool.updateFireBell(rig, { key: 'fireEngine:10', gain: 0.9, pan: -0.35, doppler: 1.02 }, 0.05, false, false);
      expect(pool.fireBellState.active).toBe(false);
      pool.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('computes player-gang weapon loadouts identically to full-city allocation', () => {
    const sim = new Sim({
      ...defaultGameOptions(),
      seed: 404,
      citySize: 10,
      continuousTime: true,
    });
    sim.launchWeek();
    const w = sim.world;
    const player = Object.values(w.gangs).find((g) => g.isPlayer)!;
    const full = allocateWeapons(w);
    const scoped = allocateGangWeapons(w, player.id);

    for (const member of gangMembers(w, player)) {
      expect(scoped.get(member.id)).toBe(full.get(member.id));
    }
  });

  it('builds warrant-level police evidence when brazen daytime extortion sprees are reported across multiple shops', () => {
    const sim = new Sim({
      ...defaultGameOptions(),
      seed: 5150,
      citySize: 10,
      continuousTime: true,
    });
    sim.launchWeek();
    const w = sim.world;
    w.minute = 11 * 60; // Bright daytime commercial hours

    const rival = Object.values(w.gangs).find((g) => !g.isPlayer)!;
    const suspect = w.people[w.teams[rival.teamIds[0]].lieutenantId];
    const shops = allBuildings(w)
      .filter((b) => b.cls === 'commercial' && b.ownerGangId == null && b.ownerPersonId != null && w.people[b.ownerPersonId])
      .slice(0, 4);
    expect(shops.length).toBeGreaterThanOrEqual(3);

    for (const [i, shop] of shops.entries()) {
      const officer = w.people[w.policeIds[i]];
      officer.buildingId = null;
      officer.inVehicle = false;
      officer.pos = { ...buildingDoor(w, shop) };
      const owner = w.people[shop.ownerPersonId!];
      owner.buildingId = shop.id;
      owner.pos = { ...w.lots[shop.lotId].center };
      suspect.pos = { ...buildingDoor(w, shop) };
      suspect.buildingId = null;
      const crime = recordCrime(w, sim.rng, {
        type: 'extort',
        gangId: rival.id,
        perpetratorId: suspect.id,
        buildingId: shop.id,
        victimId: owner.id,
        pos: buildingDoor(w, shop),
        isPublic: true,
      });
      crime.reported = true;
      crime.reportedAt ??= w.minute;
      if (crime.police) {
        for (const stmt of crime.police.statements) stmt.reportedAt ??= w.minute;
      }
    }

    // Advance witness reports and police case ticks across ~4 hours so officers interview complaining shopkeepers.
    for (let step = 0; step < 240; step++) {
      w.minute++;
      tickWitnessReports(w);
      tickPoliceCases(w, sim.rng);
    }

    const extortWarrantIssued = w.crimes.some(
      (c) =>
        c.kind === 'extort' &&
        c.perpetratorId === suspect.id &&
        (caseHasWarrant(w, c) || caseEvidenceStrength(w, c) >= 45 || c.police?.stage === 'wanted'),
    );
    expect(extortWarrantIssued).toBe(true);
  });

  it(
    'progresses AI gangs across 2 full RTS weeks (daily admin, protection collection, crew/rivalry growth, nocturnal strikes, valid saves, and bounded tick time)',
    () => {
      const sim = new Sim({
        ...defaultGameOptions(),
        seed: 1929,
        citySize: 8,
        continuousTime: true,
      });
      sim.launchWeek();
      const w = sim.world;
      let protectionCollections = 0;
      let nocturnalHostileOrders = 0;
      const seenOrders = new Set<number>();

      const observeLiveActivity = () => {
        for (const b of allBuildings(w)) {
          if (b.protection && !w.gangs[b.protection.gangId]?.isPlayer && b.protection.collectedWeek === w.week) {
            protectionCollections++;
          }
        }
        const h = hourOfDay(w.minute);
        const isNight = h >= 20 || h < 5;
        if (isNight) {
          for (const o of Object.values(w.orders)) {
            if (seenOrders.has(o.id) || w.gangs[o.gangId]?.isPlayer) continue;
            if (['smashUp', 'torch', 'bomb', 'raid', 'hijack', 'kill', 'kidnap'].includes(o.type)) {
              seenOrders.add(o.id);
              nocturnalHostileOrders++;
            }
          }
        }
      };

      const t0 = Date.now();
      while (w.week === 1 && w.phase === 'week') {
        sim.advance(60, 1);
        observeLiveActivity();
      }
      const week1Ms = Date.now() - t0;
      expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();

      const t1 = Date.now();
      while (w.week === 2 && w.phase === 'week') {
        sim.advance(60, 1);
        observeLiveActivity();
      }
      const week2Ms = Date.now() - t1;
      expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();

      const aiGangs = Object.values(w.gangs).filter((g) => !g.isPlayer && !g.eliminated);
      expect(aiGangs.length).toBeGreaterThan(0);

      // 1. Daily `planGang` ran across both weeks (`aiLastAdminDay >= 13`).
      expect(Math.max(...aiGangs.map((g) => g.aiLastAdminDay ?? -1))).toBeGreaterThanOrEqual(13);

      // 2. AI gangs collected protection revenue from their rackets.
      expect(protectionCollections).toBeGreaterThan(0);

      // 3. Healthy AI gangs progressed beyond a single starting crew or expanded owned premises.
      const maxTeams = Math.max(...aiGangs.map((g) => g.teamIds.length));
      const maxOwnedPremises = Math.max(
        ...aiGangs.map((g) => allBuildings(w).filter((b) => b.ownerGangId === g.id && b.state !== 'destroyed').length),
      );
      expect(maxTeams >= 2 || maxOwnedPremises >= 3).toBe(true);

      // 4. Diplomacy broke out of universal permanent `'peace'` into active rivalry/friction.
      const nonPeaceStances = aiGangs.flatMap((g) =>
        Object.entries(g.offered)
          .filter(([otherId]) => Number(otherId) !== g.id)
          .map(([, stance]) => stance)
          .filter((s) => s !== 'peace' && s !== 'alliance'),
      );
      expect(nonPeaceStances.length).toBeGreaterThan(0);

      // 5. Nocturnal hostile actions occurred (`20:00–05:00` or stamped `aiLastNightAttackAt`).
      const recordedNightStrike = aiGangs.some((g) => g.aiLastNightAttackAt != null) || nocturnalHostileOrders > 0;
      expect(recordedNightStrike).toBe(true);

      // 6. Week 2 CPU cost stays well-bounded relative to Week 1 (no quadratic historical scan blowup).
      expect(week2Ms).toBeLessThan(Math.max(week1Ms * 2.1, week1Ms + 4000));
    },
    240_000,
  );
});
