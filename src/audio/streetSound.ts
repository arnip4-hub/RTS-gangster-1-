import { audio } from './audio';
import {
  CityAmbienceController,
  createProceduralFireBed,
  DEFAULT_AMBIENCE_WEIGHTS,
  type DistrictAmbienceWeights,
} from './cityAmbience';
import {
  NightlifeSpilloverController,
  type NightlifeSpilloverInput,
} from './nightlifeSpillover';
import { playSample, sample, type SampleName } from './samples';
import {
  synthesizeCarSpeed,
  synthesizeCoasterSirenOneShot,
  synthesizeFireBellClang,
  synthesizePoliceWhistle,
  synthesizeTramBell,
  VehicleAudioPool,
  type FireBellTargetInput,
  type SirenTargetInput,
  type TramVoiceInput,
  type VehicleVoiceInput,
} from './vehicleAudio';

/**
 * The street, heard: weapon reports, blasts, blows, fire, 1920s vehicles,
 * streetcars, whistles, mechanical sirens, and district/time-of-day ambience,
 * synthesised and placed in the stereo field. Discrete street events pass
 * through a short procedural street reverb on `sfxGain`; continuous city beds
 * route through `ambienceGain`. Nothing here touches the simulation.
 */
export type ShotKind = 'pistol' | 'twinPistols' | 'shotgun' | 'rifle' | 'tommy' | 'police';

interface FireHandle {
  gain: GainNode;
  stop: () => void;
  recorded: boolean;
  tickCrackle?: (fireLevel: number) => void;
}

interface Rig {
  ctx: AudioContext;
  dry: GainNode;
  wet: GainNode;
  ambience: GainNode;
  noise: AudioBuffer;
  fire: FireHandle | null;
}

let rig: Rig | null = null;
const vehiclePool = new VehicleAudioPool();
const ambienceController = new CityAmbienceController();
const nightlifeController = new NightlifeSpilloverController();
const pendingTimers = new Set<ReturnType<typeof setTimeout>>();
const activeOneShots = new Set<() => void>();

function cancelTransientStreetCues(): void {
  for (const timer of pendingTimers) clearTimeout(timer);
  pendingTimers.clear();
  for (const stop of activeOneShots) {
    try { stop(); } catch { /* ignore */ }
  }
  activeOneShots.clear();
}

interface VoiceHandle {
  input: GainNode;
  disconnect: () => void;
}

function voiceHandle(r: Rig, gain: number, pan: number, wetness = 0.5): VoiceHandle {
  const g = r.ctx.createGain();
  g.gain.value = gain;
  const panner = r.ctx.createStereoPanner();
  panner.pan.value = Math.max(-1, Math.min(1, pan));
  g.connect(panner);
  const dry = r.ctx.createGain();
  dry.gain.value = 1 - wetness * 0.5;
  const wet = r.ctx.createGain();
  wet.gain.value = wetness;
  panner.connect(dry).connect(r.dry);
  panner.connect(wet).connect(r.wet);
  let closed = false;
  return {
    input: g,
    disconnect: () => {
      if (closed) return;
      closed = true;
      try { g.disconnect(); } catch { /* ignore */ }
      try { panner.disconnect(); } catch { /* ignore */ }
      try { dry.disconnect(); } catch { /* ignore */ }
      try { wet.disconnect(); } catch { /* ignore */ }
    },
  };
}

function registerVoiceOneShot(v: VoiceHandle, build: (dest: GainNode, onDone: () => void) => () => void): void {
  let stopInner: (() => void) | null = null;
  const finish = () => {
    activeOneShots.delete(stopAll);
    v.disconnect();
  };
  const stopAll = () => {
    activeOneShots.delete(stopAll);
    try { stopInner?.(); } catch { /* ignore */ }
    v.disconnect();
  };
  stopInner = build(v.input, finish);
  activeOneShots.add(stopAll);
}

function ready(): Rig | null {
  const bus = audio.bus();
  const ambienceBus = audio.ambienceBus();
  // A context still waiting for a click would play everything queued at once.
  if (!bus || !ambienceBus || bus.ctx.state !== 'running') return null;
  if (rig?.ctx === bus.ctx) return rig;

  vehiclePool.dispose();
  ambienceController.dispose();
  nightlifeController.dispose();

  const { ctx, out, noise } = bus;
  // Street reverb: 1.4 s of decaying, slightly darkened noise as an impulse.
  const length = Math.floor(ctx.sampleRate * 1.4);
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i++) {
      const t = i / length;
      lp += ((Math.random() * 2 - 1) - lp) * 0.35;
      // Early reflections off the facades, then a smooth tail.
      const early = i < ctx.sampleRate * 0.06 && Math.random() < 0.004 ? 2.5 : 1;
      data[i] = lp * Math.pow(1 - t, 3.2) * early;
    }
  }
  const convolver = ctx.createConvolver();
  convolver.buffer = impulse;
  const wet = ctx.createGain();
  wet.gain.value = 0.55;
  const dry = ctx.createGain();
  dry.gain.value = 1;
  wet.connect(convolver).connect(out);
  dry.connect(out);
  rig = { ctx, dry, wet, ambience: ambienceBus.out, noise, fire: null };
  return rig;
}

/** A voice: gain and stereo position, feeding dry and reverb sends. */
function voice(r: Rig, gain: number, pan: number, wetness = 0.5): GainNode {
  const g = r.ctx.createGain();
  g.gain.value = gain;
  const panner = r.ctx.createStereoPanner();
  panner.pan.value = Math.max(-1, Math.min(1, pan));
  g.connect(panner);
  const dry = r.ctx.createGain();
  dry.gain.value = 1 - wetness * 0.5;
  const wet = r.ctx.createGain();
  wet.gain.value = wetness;
  panner.connect(dry).connect(r.dry);
  panner.connect(wet).connect(r.wet);
  return g;
}

/** A recorded sound through a placed voice; recordings carry their own room,
 * so they take a lighter reverb send. False when not loaded yet. */
function recorded(r: Rig, name: SampleName, gain: number, pan: number, wet = 0.15, rate = 1): boolean {
  if (!sample(name)) return false;
  return playSample(name, voice(r, gain, pan, wet), 1, rate * (0.96 + Math.random() * 0.08));
}

function burst(r: Rig, dest: AudioNode, at: number, duration: number, type: BiquadFilterType, freq: number, peak: number, q = 0.7): void {
  const src = r.ctx.createBufferSource();
  src.buffer = r.noise;
  const f = r.ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = r.ctx.createGain();
  g.gain.setValueAtTime(peak, at);
  g.gain.exponentialRampToValueAtTime(0.0004, at + duration);
  src.connect(f).connect(g).connect(dest);
  src.start(at, Math.random() * 1.5);
  src.stop(at + duration + 0.02);
}

function thump(r: Rig, dest: AudioNode, at: number, from: number, to: number, duration: number, peak: number): void {
  const o = r.ctx.createOscillator();
  o.type = 'sine';
  o.frequency.setValueAtTime(from, at);
  o.frequency.exponentialRampToValueAtTime(to, at + duration);
  const g = r.ctx.createGain();
  g.gain.setValueAtTime(peak, at);
  g.gain.exponentialRampToValueAtTime(0.0004, at + duration);
  o.connect(g).connect(dest);
  o.start(at);
  o.stop(at + duration + 0.02);
}

/** One report: a supersonic crack, the muzzle's body and a low thump. */
function report(r: Rig, dest: AudioNode, at: number, kind: ShotKind): void {
  const heavy = kind === 'shotgun', long = kind === 'rifle';
  burst(r, dest, at, long ? 0.05 : 0.03, 'highpass', long ? 2600 : 1800, long ? 0.9 : 0.7);
  burst(r, dest, at, heavy ? 0.32 : long ? 0.22 : 0.16, 'lowpass', heavy ? 900 : 1500, heavy ? 1.1 : 0.8);
  thump(r, dest, at, heavy ? 120 : 160, 45, heavy ? 0.22 : 0.14, heavy ? 0.9 : 0.6);
}

export const streetSound = {
  /** A shot `distance` metres from the listener, `pan` -1..1 across the screen. */
  shot(kind: ShotKind, gain: number, pan: number): void {
    const r = ready();
    if (!r || gain < 0.01) return;
    const name: SampleName = kind === 'tommy' ? 'shot-tommy' : kind === 'twinPistols' ? 'shot-twin' : kind === 'shotgun' ? 'shot-shotgun'
      : kind === 'rifle' ? 'shot-rifle' : 'shot-pistol';
    if (recorded(r, name, gain, pan, 0.2 + (1 - gain) * 0.3)) return;
    const t = r.ctx.currentTime + Math.random() * 0.02;
    const v = voice(r, gain, pan, 0.45 + (1 - gain) * 0.4);
    if (kind === 'tommy') for (let i = 0; i < 5; i++) report(r, v, t + i * 0.075, 'pistol');
    else if (kind === 'twinPistols') { report(r, v, t, 'pistol'); report(r, v, t + 0.11, 'pistol'); }
    else report(r, v, t, kind === 'police' ? 'pistol' : kind);
  },

  /** A bomb or a gas main: a deep boom, debris rattle and a long rumble. */
  explosion(gain: number, pan: number): void {
    const r = ready();
    if (!r || gain < 0.01) return;
    if (recorded(r, 'explosion', gain, pan, 0.3)) return;
    const t = r.ctx.currentTime;
    const v = voice(r, gain, pan, 0.6);
    thump(r, v, t, 90, 28, 1.6, 1.4);
    burst(r, v, t, 0.25, 'highpass', 1200, 0.9);
    burst(r, v, t, 2.4, 'lowpass', 380, 1.2);
    for (let i = 0; i < 9; i++) burst(r, v, t + 0.25 + Math.random() * 1.2, 0.06, 'bandpass', 2200 + Math.random() * 2500, 0.12 + Math.random() * 0.15, 3);
  },

  /** A fist or a club landing; a whoosh for a miss. */
  blow(hit: boolean, gain: number, pan: number): void {
    const r = ready();
    if (!r || gain < 0.01) return;
    if (hit && recorded(r, 'punch', gain, pan, 0.1)) return;
    const t = r.ctx.currentTime, v = voice(r, gain, pan, 0.25);
    burst(r, v, t, 0.12, 'bandpass', 900, 0.25, 1.5);
    if (hit) { thump(r, v, t + 0.08, 140, 60, 0.12, 0.8); burst(r, v, t + 0.08, 0.06, 'lowpass', 700, 0.7); }
  },

  /** A body falling to the pavement. */
  fall(gain: number, pan: number): void {
    const r = ready();
    if (!r || gain < 0.01) return;
    if (sample('fall')) {
      const timer = globalThis.setTimeout(() => {
        pendingTimers.delete(timer);
        if (rig === r) recorded(r, 'fall', gain, pan, 0.1);
      }, 350);
      pendingTimers.add(timer);
      return;
    }
    const t = r.ctx.currentTime + 0.35, v = voice(r, gain, pan, 0.3);
    thump(r, v, t, 90, 40, 0.25, 0.7);
    burst(r, v, t, 0.18, 'lowpass', 500, 0.5);
  },

  /** A camera's shutter and flash powder. */
  flash(gain: number, pan: number): void {
    const r = ready();
    if (!r || gain < 0.01) return;
    if (recorded(r, 'camera-flash', gain, pan, 0.1)) return;
    const t = r.ctx.currentTime, v = voice(r, gain, pan, 0.2);
    burst(r, v, t, 0.04, 'highpass', 3000, 0.35);
    burst(r, v, t + 0.05, 0.25, 'bandpass', 1200, 0.25, 0.8);
  },

  /** A car driven hard past: recorded cue if available, otherwise procedural 1920s throttle rev + tire scrub. */
  carSpeed(gain: number, pan: number): void {
    const r = ready();
    if (!r || gain < 0.01) return;
    if (recorded(r, 'car-speed', gain * 0.6, pan, 0.3)) return;
    registerVoiceOneShot(voiceHandle(r, 1, pan, 0.3), (dest, done) => synthesizeCarSpeed(r, dest, gain, done));
  },

  /** A car door slammed: a man getting out to strike. */
  carDoor(gain: number, pan: number): void {
    const r = ready();
    if (!r || gain < 0.01) return;
    if (recorded(r, 'car-door', gain * 0.7, pan, 0.15)) return;
    const t = r.ctx.currentTime, v = voice(r, gain * 0.6, pan, 0.2);
    thump(r, v, t, 110, 50, 0.12, 0.7);
    burst(r, v, t, 0.05, 'bandpass', 1800, 0.25);
  },

  /** A one-shot police or fire siren pass (recorded or dual-rotor coaster fallback). */
  siren(gain: number, pan: number): void {
    const r = ready();
    if (!r || gain < 0.01) return;
    if (recorded(r, 'siren', gain * 0.3, pan, 0.4)) return;
    registerVoiceOneShot(voiceHandle(r, 1, pan, 0.45), (dest, done) => synthesizeCoasterSirenOneShot(r, dest, gain, done));
  },

  /** Crisp double brass streetcar bell (`ding-ding!`) when departing a stop or crossing an intersection. */
  tramBell(gain: number, pan: number): void {
    const r = ready();
    if (!r || gain < 0.01) return;
    registerVoiceOneShot(voiceHandle(r, 1, pan, 0.32), (dest, done) => synthesizeTramBell(r, dest, gain, done));
  },

  /** Dual-pea 1920s brass police whistle when a foot officer begins a pursuit nearby. */
  policeWhistle(gain: number, pan: number): void {
    const r = ready();
    if (!r || gain < 0.01) return;
    registerVoiceOneShot(voiceHandle(r, 1, pan, 0.42), (dest, done) => synthesizePoliceWhistle(r, dest, gain, done));
  },

  /** Single cast-brass 1920s fire-engine bell clang through street reverb. */
  fireBell(gain: number, pan: number, doppler = 1): void {
    const r = ready();
    if (!r || gain < 0.01) return;
    registerVoiceOneShot(voiceHandle(r, 1, pan, 0.44), (dest, done) =>
      synthesizeFireBellClang(r, dest, gain * 0.42, doppler, true, 0.1, done),
    );
  },

  /** Update pooled 1920s vehicle engines (max 4 nearest) and nearby tram rolling rumble. */
  updateVehicles(
    vehicles: readonly VehicleVoiceInput[],
    tram: TramVoiceInput | null,
    zoom: number,
    running: boolean,
    fast: boolean,
  ): void {
    const r = ready();
    if (!r) return;
    vehiclePool.updateVehicles(r, vehicles, tram, zoom, running, fast);
  },

  /** Update spatially tracked 1920s dual-rotor mechanical coaster siren. */
  updateSiren(
    target: SirenTargetInput | null,
    dt: number,
    running: boolean,
    fast: boolean,
  ): void {
    const r = ready();
    if (!r) return;
    vehiclePool.updateSiren(r, target, dt, running, fast);
  },

  /** Update spatially tracked 1920s rapid clanging brass fire-engine bell. */
  updateFireBell(
    target: FireBellTargetInput | null,
    dt: number,
    running: boolean,
    fast: boolean,
  ): void {
    const r = ready();
    if (!r) return;
    vehiclePool.updateFireBell(r, target, dt, running, fast);
  },

  /** Active pooled vehicle engine voice count (0..4). */
  activeVehicleVoices(): number {
    return vehiclePool.activeVehicleCount;
  },

  /** Current mechanical siren status for diagnostics/tests. */
  sirenStatus(): { active: boolean; gain: number; pan: number } {
    return vehiclePool.sirenState;
  },

  /** Current clanging brass fire-bell status for diagnostics/tests. */
  fireBellStatus(): { active: boolean; gain: number; pan: number; strikes: number } {
    return vehiclePool.fireBellState;
  },

  /** Update muffled 1920s nightlife spillover (`speakeasy`, `jazzClub`, `whorehouse`/`brothel`) on `ambienceGain`. */
  updateNightlife(
    spillover: NightlifeSpilloverInput | null,
    dt: number,
    running: boolean,
    fast: boolean,
  ): void {
    const r = ready();
    if (!r) return;
    nightlifeController.update(r.ctx, r.ambience, spillover, dt, running, fast);
  },

  /** Current muffled nightlife spillover status for diagnostics/tests. */
  nightlifeStatus(): { active: boolean; proximity: number; pan: number; cutoffHz: number } {
    return nightlifeController.status;
  },

  /** Stop all continuous beds, pooled vehicle oscillators, nightlife spillover, and sirens outright. */
  quiet(): void {
    cancelTransientStreetCues();
    vehiclePool.dispose();
    ambienceController.dispose();
    nightlifeController.dispose();
    if (!rig) return;
    try { rig.fire?.stop(); } catch { /* already stopped */ }
    rig.fire = null;
  },

  /**
   * Update continuous district/time-of-day ambience beds on `ambienceGain`,
   * plus nearby burning-building roar/crackle (recorded `bed-fire` or procedural fallback).
   */
  setBeds(
    traffic: number,
    fire: number,
    weights: DistrictAmbienceWeights = DEFAULT_AMBIENCE_WEIGHTS,
    dt = 0.016,
    running = traffic > 0,
    fast = false,
  ): void {
    if (!running || fast || traffic <= 0) {
      cancelTransientStreetCues();
    }
    const r = ready();
    if (!r) return;
    const now = r.ctx.currentTime;

    if (traffic <= 0) {
      vehiclePool.updateVehicles(r, [], null, 0, false, fast);
      vehiclePool.updateSiren(r, null, dt, false, fast);
      vehiclePool.updateFireBell(r, null, dt, false, fast);
      nightlifeController.update(r.ctx, r.ambience, null, dt, false, fast);
    }

    ambienceController.update(r.ctx, r.ambience, r.noise, traffic, weights, dt, running, fast);

    const flames = sample('bed-fire');
    if (r.fire && !r.fire.recorded && flames) {
      r.fire.stop();
      r.fire = null;
    }
    if (!r.fire && fire > 0) {
      if (flames) {
        const src = r.ctx.createBufferSource();
        src.buffer = flames;
        src.loop = true;
        const gain = r.ctx.createGain();
        gain.gain.value = 0;
        src.connect(gain);
        gain.connect(r.dry);
        gain.connect(r.wet);
        src.start(0, Math.random() * flames.duration);
        r.fire = {
          gain,
          stop: () => {
            try { src.stop(); } catch { /* ignore */ }
            try { src.disconnect(); } catch { /* ignore */ }
            try { gain.disconnect(); } catch { /* ignore */ }
          },
          recorded: true,
        };
      } else {
        r.fire = createProceduralFireBed(r.ctx, r.dry, r.wet, r.noise);
      }
    }
    if (r.fire) {
      r.fire.gain.gain.setTargetAtTime(fire * 0.7, now, 0.4);
      if (!r.fire.recorded && running && !fast) r.fire.tickCrackle?.(fire);
    }
  },
};
