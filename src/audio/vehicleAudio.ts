import type { VehicleTypeId } from '../sim/types';

/**
 * Procedural 1920s vehicle engines, streetcar rail rumble & double brass bell,
 * dual-rotor mechanical coaster siren, and dual-pea brass police whistle.
 *
 * Purely presentational: never mutates WorldState or simulation RNG, reuses
 * the rig's shared noise AudioBuffer, and enforces strict voice caps (at most
 * 4 vehicle engine voices + 1 tram voice + 1 coaster siren).
 */

export const MAX_VEHICLE_VOICES = 4;
export const MIN_STREET_AUDIO_ZOOM = 0.28;

export interface StreetRigEndpoints {
  ctx: AudioContext;
  dry: GainNode;
  wet: GainNode;
  noise: AudioBuffer;
}

export type VehicleAudioKind = VehicleTypeId;

export interface VehicleVoiceInput {
  key: string;
  kind: VehicleAudioKind;
  gain: number;
  pan: number;
  /** Normalized speed factor (0 = idling/crawling, 1 = normal cruise, >1 = brisk). */
  speed: number;
  /** Radial Doppler multiplier relative to camera (~0.88..1.14). */
  doppler: number;
}

export interface TramVoiceInput {
  key: string;
  gain: number;
  pan: number;
  moving: boolean;
}

export interface SirenTargetInput {
  key: string;
  gain: number;
  pan: number;
  doppler: number;
}

export interface FireBellTargetInput {
  key: string;
  gain: number;
  pan: number;
  doppler: number;
}

interface EngineSlot {
  key: string | null;
  kind: VehicleAudioKind | null;
  fundOsc: OscillatorNode;
  bodyOsc: OscillatorNode;
  puffOsc: OscillatorNode;
  puffDepth: GainNode;
  rattleSrc: AudioBufferSourceNode;
  rattleFilter: BiquadFilterNode;
  rattleGain: GainNode;
  bodyFilter: BiquadFilterNode;
  fundGain: GainNode;
  bodyGain: GainNode;
  voiceGain: GainNode;
  panner: StereoPannerNode;
  drySend: GainNode;
  wetSend: GainNode;
}

interface TramSlot {
  noiseSrc: AudioBufferSourceNode;
  railFilter: BiquadFilterNode;
  humOsc: OscillatorNode;
  humGain: GainNode;
  voiceGain: GainNode;
  panner: StereoPannerNode;
  drySend: GainNode;
  wetSend: GainNode;
}

interface CoasterSirenNode {
  rotorA: OscillatorNode;
  rotorB: OscillatorNode;
  hornFilter: BiquadFilterNode;
  voiceGain: GainNode;
  panner: StereoPannerNode;
  drySend: GainNode;
  wetSend: GainNode;
  phase: number;
  windingUp: boolean;
  rotorLevel: number;
}

interface FireBellBus {
  inputGain: GainNode;
  panner: StereoPannerNode;
  drySend: GainNode;
  wetSend: GainNode;
}

interface EngineProfile {
  baseHz: number;
  spanHz: number;
  fundWave: OscillatorType;
  bodyWave: OscillatorType;
  bodyRatio: number;
  cutoffBase: number;
  cutoffSpan: number;
  filterQ: number;
  puffRatio: number;
  puffAmount: number;
  rattleFreq: number;
  rattleLevel: number;
  fundLevel: number;
  bodyLevel: number;
}

const ENGINE_PROFILES: Record<VehicleAudioKind, EngineProfile> = {
  // 1920s Coupe / Sedan: uneven 4-cylinder chug (~26-48 Hz) + lowpass rattle + exhaust puff
  coupe: {
    baseHz: 26,
    spanHz: 22,
    fundWave: 'triangle',
    bodyWave: 'sawtooth',
    bodyRatio: 2.02,
    cutoffBase: 190,
    cutoffSpan: 290,
    filterQ: 1.8,
    puffRatio: 0.5,
    puffAmount: 0.28,
    rattleFreq: 820,
    rattleLevel: 0.045,
    fundLevel: 0.42,
    bodyLevel: 0.28,
  },
  // Hearse / Heavy town car: low, dignified 4-cylinder chug (~24-44 Hz)
  hearse: {
    baseHz: 24,
    spanHz: 20,
    fundWave: 'triangle',
    bodyWave: 'sawtooth',
    bodyRatio: 1.98,
    cutoffBase: 170,
    cutoffSpan: 250,
    filterQ: 1.6,
    puffRatio: 0.5,
    puffAmount: 0.24,
    rattleFreq: 720,
    rattleLevel: 0.038,
    fundLevel: 0.44,
    bodyLevel: 0.25,
  },
  // 1920s Freight / Service Truck: deep heavy chug (~20-36 Hz), low muffler resonance + cargo/chassis rattle
  truck: {
    baseHz: 20,
    spanHz: 16,
    fundWave: 'triangle',
    bodyWave: 'sawtooth',
    bodyRatio: 1.5,
    cutoffBase: 135,
    cutoffSpan: 205,
    filterQ: 2.4,
    puffRatio: 0.5,
    puffAmount: 0.34,
    rattleFreq: 640,
    rattleLevel: 0.085,
    fundLevel: 0.52,
    bodyLevel: 0.34,
  },
  // 1920s Municipal Pumper-Ladder Fire Engine: big-bore 6-cylinder roar (~23-45 Hz) + pump gear rattle
  fireEngine: {
    baseHz: 23,
    spanHz: 22,
    fundWave: 'sawtooth',
    bodyWave: 'triangle',
    bodyRatio: 1.5,
    cutoffBase: 175,
    cutoffSpan: 285,
    filterQ: 2.1,
    puffRatio: 0.5,
    puffAmount: 0.3,
    rattleFreq: 760,
    rattleLevel: 0.065,
    fundLevel: 0.5,
    bodyLevel: 0.36,
  },
  // 1920s Speedster: smoother, throatier 6/8-cylinder purr (~38-72 Hz) with warm harmonic drive
  speedster: {
    baseHz: 38,
    spanHz: 34,
    fundWave: 'sawtooth',
    bodyWave: 'triangle',
    bodyRatio: 1.5,
    cutoffBase: 260,
    cutoffSpan: 480,
    filterQ: 1.35,
    puffRatio: 0.75,
    puffAmount: 0.14,
    rattleFreq: 1050,
    rattleLevel: 0.02,
    fundLevel: 0.36,
    bodyLevel: 0.38,
  },
  // 1930s Commercial Panel Van: brisk 4-cylinder delivery motor (~24-44 Hz) + light sheet-metal rattle
  panelVan: {
    baseHz: 24,
    spanHz: 20,
    fundWave: 'triangle',
    bodyWave: 'sawtooth',
    bodyRatio: 1.85,
    cutoffBase: 170,
    cutoffSpan: 255,
    filterQ: 2.0,
    puffRatio: 0.5,
    puffAmount: 0.29,
    rattleFreq: 760,
    rattleLevel: 0.06,
    fundLevel: 0.46,
    bodyLevel: 0.31,
  },
  // 1930s 4-Door Touring Sedan: smooth straight-six gangster saloon (~30-56 Hz)
  touringSedan: {
    baseHz: 30,
    spanHz: 26,
    fundWave: 'sawtooth',
    bodyWave: 'triangle',
    bodyRatio: 1.65,
    cutoffBase: 215,
    cutoffSpan: 340,
    filterQ: 1.55,
    puffRatio: 0.65,
    puffAmount: 0.2,
    rattleFreq: 880,
    rattleLevel: 0.032,
    fundLevel: 0.4,
    bodyLevel: 0.34,
  },
  // 1930s Armored Limousine: heavy straight-eight / V12 town car (~28-50 Hz), hushed muffler
  armoredLimo: {
    baseHz: 28,
    spanHz: 22,
    fundWave: 'triangle',
    bodyWave: 'triangle',
    bodyRatio: 1.5,
    cutoffBase: 185,
    cutoffSpan: 270,
    filterQ: 1.4,
    puffRatio: 0.75,
    puffAmount: 0.14,
    rattleFreq: 700,
    rattleLevel: 0.018,
    fundLevel: 0.44,
    bodyLevel: 0.3,
  },
  // 1930s Police Interceptor Cruiser: high-compression straight-eight pursuit engine (~32-64 Hz)
  policeCruiser: {
    baseHz: 32,
    spanHz: 32,
    fundWave: 'sawtooth',
    bodyWave: 'triangle',
    bodyRatio: 1.55,
    cutoffBase: 235,
    cutoffSpan: 390,
    filterQ: 1.5,
    puffRatio: 0.7,
    puffAmount: 0.18,
    rattleFreq: 920,
    rattleLevel: 0.028,
    fundLevel: 0.38,
    bodyLevel: 0.36,
  },
  // 1930s Black Maria Paddy Wagon: heavy patrol van (~22-40 Hz) + iron cage chassis rattle
  paddyWagon: {
    baseHz: 22,
    spanHz: 18,
    fundWave: 'triangle',
    bodyWave: 'sawtooth',
    bodyRatio: 1.6,
    cutoffBase: 155,
    cutoffSpan: 235,
    filterQ: 2.2,
    puffRatio: 0.5,
    puffAmount: 0.31,
    rattleFreq: 690,
    rattleLevel: 0.072,
    fundLevel: 0.49,
    bodyLevel: 0.33,
  },
};

function clampPan(pan: number): number {
  return Math.max(-1, Math.min(1, Number.isFinite(pan) ? pan : 0));
}

export class VehicleAudioPool {
  private ctx: AudioContext | null = null;
  private slots: EngineSlot[] = [];
  private tram: TramSlot | null = null;
  private siren: CoasterSirenNode | null = null;
  private fireBellBus: FireBellBus | null = null;
  private activeFireBellStops = new Set<() => void>();
  private activeCount = 0;
  private lastSirenPan = 0;
  private lastSirenGain = 0;
  private lastFireBellPan = 0;
  private lastFireBellGain = 0;
  private fireBellTimer = 0;
  private fireBellAccent = false;
  private fireBellStrikes = 0;

  /** Number of currently audible pooled vehicle engine voices (0..4). */
  get activeVehicleCount(): number {
    return this.activeCount;
  }

  /** Latest active siren gain & stereo pan for inspection/tests. */
  get sirenState(): { active: boolean; gain: number; pan: number } {
    return {
      active: this.lastSirenGain > 0.005,
      gain: this.lastSirenGain,
      pan: this.lastSirenPan,
    };
  }

  /** Latest active fire-engine brass bell state for inspection/tests. */
  get fireBellState(): { active: boolean; gain: number; pan: number; strikes: number } {
    return {
      active: this.lastFireBellGain > 0.005,
      gain: this.lastFireBellGain,
      pan: this.lastFireBellPan,
      strikes: this.fireBellStrikes,
    };
  }

  private ensurePool(rig: StreetRigEndpoints): void {
    if (this.ctx === rig.ctx && this.slots.length === MAX_VEHICLE_VOICES) return;
    this.dispose();
    this.ctx = rig.ctx;
    const now = rig.ctx.currentTime;

    for (let i = 0; i < MAX_VEHICLE_VOICES; i++) {
      const fundOsc = rig.ctx.createOscillator();
      const bodyOsc = rig.ctx.createOscillator();
      const puffOsc = rig.ctx.createOscillator();
      fundOsc.type = 'triangle';
      bodyOsc.type = 'sawtooth';
      puffOsc.type = 'sine';
      fundOsc.frequency.setValueAtTime(28, now);
      bodyOsc.frequency.setValueAtTime(56, now);
      puffOsc.frequency.setValueAtTime(14, now);

      const fundGain = rig.ctx.createGain();
      const bodyGain = rig.ctx.createGain();
      const puffDepth = rig.ctx.createGain();
      fundGain.gain.setValueAtTime(0.4, now);
      bodyGain.gain.setValueAtTime(0.28, now);
      puffDepth.gain.setValueAtTime(0.2, now);

      const bodyFilter = rig.ctx.createBiquadFilter();
      bodyFilter.type = 'lowpass';
      bodyFilter.frequency.setValueAtTime(240, now);
      bodyFilter.Q.value = 1.8;

      const rattleSrc = rig.ctx.createBufferSource();
      rattleSrc.buffer = rig.noise;
      rattleSrc.loop = true;
      const rattleFilter = rig.ctx.createBiquadFilter();
      rattleFilter.type = 'bandpass';
      rattleFilter.frequency.setValueAtTime(720, now);
      rattleFilter.Q.value = 2.2;
      const rattleGain = rig.ctx.createGain();
      rattleGain.gain.setValueAtTime(0.04, now);

      const voiceGain = rig.ctx.createGain();
      voiceGain.gain.setValueAtTime(0, now);
      const panner = rig.ctx.createStereoPanner();
      panner.pan.setValueAtTime(0, now);

      const drySend = rig.ctx.createGain();
      drySend.gain.value = 0.85;
      const wetSend = rig.ctx.createGain();
      wetSend.gain.value = 0.22;

      fundOsc.connect(fundGain).connect(bodyFilter);
      bodyOsc.connect(bodyGain).connect(bodyFilter);
      puffOsc.connect(puffDepth).connect(bodyGain.gain);
      bodyFilter.connect(voiceGain);
      rattleSrc.connect(rattleFilter).connect(rattleGain).connect(voiceGain);
      voiceGain.connect(panner);
      panner.connect(drySend).connect(rig.dry);
      panner.connect(wetSend).connect(rig.wet);

      fundOsc.start(now);
      bodyOsc.start(now);
      puffOsc.start(now);
      rattleSrc.start(now, (i * 0.37) % Math.max(0.1, rig.noise.duration));

      this.slots.push({
        key: null,
        kind: null,
        fundOsc,
        bodyOsc,
        puffOsc,
        puffDepth,
        rattleSrc,
        rattleFilter,
        rattleGain,
        bodyFilter,
        fundGain,
        bodyGain,
        voiceGain,
        panner,
        drySend,
        wetSend,
      });
    }

    // Single pooled streetcar rolling-rail voice.
    const noiseSrc = rig.ctx.createBufferSource();
    noiseSrc.buffer = rig.noise;
    noiseSrc.loop = true;
    const railFilter = rig.ctx.createBiquadFilter();
    railFilter.type = 'bandpass';
    railFilter.frequency.setValueAtTime(430, now);
    railFilter.Q.value = 2.6;

    const humOsc = rig.ctx.createOscillator();
    humOsc.type = 'triangle';
    humOsc.frequency.setValueAtTime(84, now);
    const humGain = rig.ctx.createGain();
    humGain.gain.setValueAtTime(0.32, now);

    const tramGain = rig.ctx.createGain();
    tramGain.gain.setValueAtTime(0, now);
    const tramPanner = rig.ctx.createStereoPanner();
    tramPanner.pan.setValueAtTime(0, now);
    const tramDry = rig.ctx.createGain();
    tramDry.gain.value = 0.82;
    const tramWet = rig.ctx.createGain();
    tramWet.gain.value = 0.26;

    noiseSrc.connect(railFilter).connect(tramGain);
    humOsc.connect(humGain).connect(tramGain);
    tramGain.connect(tramPanner);
    tramPanner.connect(tramDry).connect(rig.dry);
    tramPanner.connect(tramWet).connect(rig.wet);

    noiseSrc.start(now, 0.21);
    humOsc.start(now);

    this.tram = {
      noiseSrc,
      railFilter,
      humOsc,
      humGain,
      voiceGain: tramGain,
      panner: tramPanner,
      drySend: tramDry,
      wetSend: tramWet,
    };
  }

  private ensureSiren(rig: StreetRigEndpoints): CoasterSirenNode {
    if (this.siren && this.ctx === rig.ctx) return this.siren;
    if (this.ctx && this.ctx !== rig.ctx) this.dispose();
    this.ctx = rig.ctx;
    const now = rig.ctx.currentTime;
    const rotorA = rig.ctx.createOscillator();
    const rotorB = rig.ctx.createOscillator();
    rotorA.type = 'sawtooth';
    rotorB.type = 'triangle';
    rotorA.frequency.setValueAtTime(260, now);
    rotorB.frequency.setValueAtTime(260 * 1.2, now);

    const mixA = rig.ctx.createGain();
    const mixB = rig.ctx.createGain();
    mixA.gain.value = 0.52;
    mixB.gain.value = 0.48;

    const hornFilter = rig.ctx.createBiquadFilter();
    hornFilter.type = 'lowpass';
    hornFilter.frequency.setValueAtTime(750, now);
    hornFilter.Q.value = 2.6;

    const voiceGain = rig.ctx.createGain();
    voiceGain.gain.setValueAtTime(0, now);
    const panner = rig.ctx.createStereoPanner();
    panner.pan.setValueAtTime(0, now);

    const drySend = rig.ctx.createGain();
    drySend.gain.value = 0.62;
    const wetSend = rig.ctx.createGain();
    wetSend.gain.value = 0.48;

    rotorA.connect(mixA).connect(hornFilter);
    rotorB.connect(mixB).connect(hornFilter);
    hornFilter.connect(voiceGain).connect(panner);
    panner.connect(drySend).connect(rig.dry);
    panner.connect(wetSend).connect(rig.wet);

    rotorA.start(now);
    rotorB.start(now);

    this.siren = {
      rotorA,
      rotorB,
      hornFilter,
      voiceGain,
      panner,
      drySend,
      wetSend,
      phase: 0,
      windingUp: true,
      rotorLevel: 0,
    };
    return this.siren;
  }

  private ensureFireBellBus(rig: StreetRigEndpoints): FireBellBus {
    if (this.fireBellBus && this.ctx === rig.ctx) return this.fireBellBus;
    if (this.ctx && this.ctx !== rig.ctx) this.dispose();
    this.ctx = rig.ctx;
    const now = rig.ctx.currentTime;

    const inputGain = rig.ctx.createGain();
    inputGain.gain.setValueAtTime(1, now);
    const panner = rig.ctx.createStereoPanner();
    panner.pan.setValueAtTime(0, now);

    const drySend = rig.ctx.createGain();
    drySend.gain.value = 0.78;
    const wetSend = rig.ctx.createGain();
    wetSend.gain.value = 0.44;

    inputGain.connect(panner);
    panner.connect(drySend).connect(rig.dry);
    panner.connect(wetSend).connect(rig.wet);

    this.fireBellBus = { inputGain, panner, drySend, wetSend };
    return this.fireBellBus;
  }

  private stopActiveFireBellStrikes(): void {
    for (const stop of this.activeFireBellStops) {
      try { stop(); } catch { /* ignore */ }
    }
    this.activeFireBellStops.clear();
  }

  updateVehicles(
    rig: StreetRigEndpoints,
    vehicles: readonly VehicleVoiceInput[],
    tram: TramVoiceInput | null,
    zoom: number,
    running: boolean,
    fast: boolean,
  ): void {
    this.ensurePool(rig);
    const now = rig.ctx.currentTime;
    const audible = running && !fast && zoom >= MIN_STREET_AUDIO_ZOOM;
    const tau = !running || fast ? 0.035 : 0.09;

    const chosen = audible
      ? vehicles
          .filter(v => v.gain >= 0.015)
          .slice()
          .sort((a, b) => b.gain - a.gain)
          .slice(0, MAX_VEHICLE_VOICES)
      : [];

    this.activeCount = chosen.length;

    // Keep persistent slot bindings by vehicle key to avoid voice-stealing clicks.
    const assigned = new Array<VehicleVoiceInput | null>(this.slots.length).fill(null);
    const remaining: VehicleVoiceInput[] = [];
    for (const v of chosen) {
      const existingIdx = this.slots.findIndex((s, idx) => s.key === v.key && assigned[idx] === null);
      if (existingIdx >= 0) assigned[existingIdx] = v;
      else remaining.push(v);
    }
    for (const v of remaining) {
      const freeIdx = assigned.findIndex(a => a === null);
      if (freeIdx >= 0) assigned[freeIdx] = v;
    }

    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      const target = assigned[i];
      if (!target) {
        slot.key = null;
        slot.voiceGain.gain.setTargetAtTime(0, now, tau);
        continue;
      }

      const profile = ENGINE_PROFILES[target.kind] ?? ENGINE_PROFILES.coupe;
      if (slot.kind !== target.kind) {
        slot.kind = target.kind;
        slot.fundOsc.type = profile.fundWave;
        slot.bodyOsc.type = profile.bodyWave;
        slot.bodyFilter.Q.value = profile.filterQ;
        slot.fundGain.gain.setTargetAtTime(profile.fundLevel, now, 0.05);
        slot.bodyGain.gain.setTargetAtTime(profile.bodyLevel, now, 0.05);
        slot.puffDepth.gain.setTargetAtTime(profile.puffAmount, now, 0.05);
        slot.rattleFilter.frequency.setTargetAtTime(profile.rattleFreq, now, 0.05);
        slot.rattleGain.gain.setTargetAtTime(profile.rattleLevel, now, 0.05);
      }

      slot.key = target.key;
      const speed01 = Math.max(0.08, Math.min(1.45, target.speed));
      const doppler = Math.max(0.86, Math.min(1.16, target.doppler));
      const fundHz = (profile.baseHz + profile.spanHz * speed01) * doppler;
      const cutoff = (profile.cutoffBase + profile.cutoffSpan * speed01) * doppler;

      slot.fundOsc.frequency.setTargetAtTime(fundHz, now, 0.08);
      slot.bodyOsc.frequency.setTargetAtTime(fundHz * profile.bodyRatio, now, 0.08);
      slot.puffOsc.frequency.setTargetAtTime(Math.max(6, fundHz * profile.puffRatio), now, 0.08);
      slot.bodyFilter.frequency.setTargetAtTime(cutoff, now, 0.08);
      slot.panner.pan.setTargetAtTime(clampPan(target.pan), now, 0.07);
      // Modest street mix level so engines sit naturally beneath gunfire and dialogue.
      slot.voiceGain.gain.setTargetAtTime(Math.min(0.22, target.gain * 0.16), now, tau);
    }

    if (this.tram) {
      if (audible && tram && tram.moving && tram.gain >= 0.015) {
        this.tram.railFilter.frequency.setTargetAtTime(410 + tram.gain * 140, now, 0.1);
        this.tram.humOsc.frequency.setTargetAtTime(78 + tram.gain * 18, now, 0.1);
        this.tram.panner.pan.setTargetAtTime(clampPan(tram.pan), now, 0.08);
        this.tram.voiceGain.gain.setTargetAtTime(Math.min(0.18, tram.gain * 0.14), now, tau);
      } else {
        this.tram.voiceGain.gain.setTargetAtTime(0, now, tau);
      }
    }
  }

  /**
   * Advance the 1920s dual-rotor mechanical coaster siren:
   * ~1.3s motor wind-up, ~2.6s coast-down, 1 : 1.2 minor-third rotor pair
   * through a resonant brass horn lowpass filter (700 -> 2500 -> 800 Hz).
   */
  updateSiren(
    rig: StreetRigEndpoints,
    target: SirenTargetInput | null,
    dt: number,
    running: boolean,
    fast: boolean,
  ): void {
    const step = Math.max(0, Math.min(0.12, dt));
    if (!target || !running || fast || target.gain < 0.01) {
      if (!this.siren) {
        this.lastSirenGain = 0;
        return;
      }
      const now = rig.ctx.currentTime;
      const coastRate = !running || fast ? 8.0 : 0.72;
      this.siren.rotorLevel = Math.max(0, this.siren.rotorLevel - step * coastRate);
      const r = this.siren.rotorLevel;
      const f1 = 190 + 490 * (r * r);
      this.siren.rotorA.frequency.setTargetAtTime(f1, now, 0.06);
      this.siren.rotorB.frequency.setTargetAtTime(f1 * 1.2, now, 0.06);
      this.siren.hornFilter.frequency.setTargetAtTime(650 + 1650 * r, now, 0.08);
      const outGain = !running || fast ? 0 : this.lastSirenGain * r;
      this.siren.voiceGain.gain.setTargetAtTime(outGain, now, !running || fast ? 0.03 : 0.14);
      if (r <= 0.01 || !running || fast) this.lastSirenGain = 0;
      return;
    }

    const s = this.ensureSiren(rig);
    const now = rig.ctx.currentTime;

    // Asymmetric 3.9 s mechanical coaster cycle: 1.3 s wind-up, 2.6 s coast-down.
    if (s.windingUp) {
      s.phase += step / 1.3;
      if (s.phase >= 1) {
        s.phase = 1;
        s.windingUp = false;
      }
    } else {
      s.phase -= step / 2.6;
      if (s.phase <= 0.16) {
        s.phase = 0.16;
        s.windingUp = true;
      }
    }
    s.rotorLevel = s.phase;
    const doppler = Math.max(0.9, Math.min(1.1, target.doppler));
    const curve = s.windingUp ? Math.pow(s.rotorLevel, 0.82) : Math.pow(s.rotorLevel, 1.25);
    const f1 = (275 + 415 * curve) * doppler;
    const hornCutoff = 700 + 1800 * curve + (s.windingUp ? 0 : 100);

    s.rotorA.frequency.setTargetAtTime(f1, now, 0.05);
    s.rotorB.frequency.setTargetAtTime(f1 * 1.2, now, 0.05);
    s.hornFilter.frequency.setTargetAtTime(hornCutoff, now, 0.06);

    const pan = clampPan(target.pan);
    const gain = Math.min(0.24, target.gain * 0.21 * (0.55 + 0.45 * curve));
    s.panner.pan.setTargetAtTime(pan, now, 0.06);
    s.voiceGain.gain.setTargetAtTime(gain, now, 0.08);
    this.lastSirenPan = pan;
    this.lastSirenGain = gain;
  }

  /**
   * Update spatially tracked 1920s rapid clanging brass fire bell (~4.1 strikes/sec
   * pull-cord cadence) while a `'fireEngine'` is driving outbound. Silences immediately
   * when parked on scene (`working`), returning, paused, or fast-forwarding.
   */
  updateFireBell(
    rig: StreetRigEndpoints,
    target: FireBellTargetInput | null,
    dt: number,
    running: boolean,
    fast: boolean,
  ): void {
    const step = Math.max(0, Math.min(0.12, dt));
    if (!target || !running || fast || target.gain < 0.01) {
      if (this.fireBellBus && (!running || fast)) {
        this.fireBellBus.inputGain.gain.setTargetAtTime(0, rig.ctx.currentTime, 0.015);
        this.stopActiveFireBellStrikes();
      }
      this.lastFireBellGain = 0;
      this.fireBellTimer = 0;
      this.fireBellAccent = false;
      return;
    }

    const wasActive = this.lastFireBellGain > 0.005;
    const pan = clampPan(target.pan);
    const doppler = Math.max(0.88, Math.min(1.14, target.doppler));
    const gain = Math.min(0.42, target.gain * 0.38);
    this.lastFireBellPan = pan;
    this.lastFireBellGain = gain;

    const bus = this.ensureFireBellBus(rig);
    const now = rig.ctx.currentTime;
    bus.inputGain.gain.setTargetAtTime(1, now, 0.015);
    bus.panner.pan.setTargetAtTime(pan, now, 0.05);

    if (!wasActive) {
      this.fireBellTimer = 0;
      this.fireBellAccent = true;
      this.triggerSpatialFireBellClang(rig, bus, gain, doppler, true);
      return;
    }

    this.fireBellTimer += step;
    // Alternating pull-cord / rebound clapper interval: 0.228s + 0.256s -> ~4.13 strikes/sec.
    const interval = this.fireBellAccent ? 0.228 : 0.256;
    if (this.fireBellTimer >= interval) {
      this.fireBellTimer = Math.min(this.fireBellTimer - interval, 0.06);
      this.fireBellAccent = !this.fireBellAccent;
      this.triggerSpatialFireBellClang(rig, bus, gain, doppler, this.fireBellAccent);
    }
  }

  private triggerSpatialFireBellClang(
    rig: StreetRigEndpoints,
    bus: FireBellBus,
    gain: number,
    doppler: number,
    accent: boolean,
  ): void {
    const noiseOffset = ((this.fireBellStrikes * 0.173) % 0.9);
    this.fireBellStrikes++;
    const stopStrike = synthesizeFireBellClang(rig, bus.inputGain, gain, doppler, accent, noiseOffset, () => {
      this.activeFireBellStops.delete(stopStrike);
    });
    this.activeFireBellStops.add(stopStrike);
  }

  dispose(): void {
    for (const s of this.slots) {
      try { s.fundOsc.stop(); } catch { /* already stopped */ }
      try { s.bodyOsc.stop(); } catch { /* already stopped */ }
      try { s.puffOsc.stop(); } catch { /* already stopped */ }
      try { s.rattleSrc.stop(); } catch { /* already stopped */ }
      try { s.voiceGain.disconnect(); } catch { /* already disconnected */ }
      try { s.panner.disconnect(); } catch { /* already disconnected */ }
      try { s.drySend.disconnect(); } catch { /* already disconnected */ }
      try { s.wetSend.disconnect(); } catch { /* already disconnected */ }
    }
    this.slots = [];
    this.activeCount = 0;

    if (this.tram) {
      try { this.tram.noiseSrc.stop(); } catch { /* already stopped */ }
      try { this.tram.humOsc.stop(); } catch { /* already stopped */ }
      try { this.tram.voiceGain.disconnect(); } catch { /* already disconnected */ }
      try { this.tram.panner.disconnect(); } catch { /* already disconnected */ }
      try { this.tram.drySend.disconnect(); } catch { /* already disconnected */ }
      try { this.tram.wetSend.disconnect(); } catch { /* already disconnected */ }
      this.tram = null;
    }

    if (this.siren) {
      try { this.siren.rotorA.stop(); } catch { /* already stopped */ }
      try { this.siren.rotorB.stop(); } catch { /* already stopped */ }
      try { this.siren.voiceGain.disconnect(); } catch { /* already disconnected */ }
      try { this.siren.panner.disconnect(); } catch { /* already disconnected */ }
      try { this.siren.drySend.disconnect(); } catch { /* already disconnected */ }
      try { this.siren.wetSend.disconnect(); } catch { /* already disconnected */ }
      this.siren = null;
    }

    this.stopActiveFireBellStrikes();
    if (this.fireBellBus) {
      try { this.fireBellBus.inputGain.disconnect(); } catch { /* already disconnected */ }
      try { this.fireBellBus.panner.disconnect(); } catch { /* already disconnected */ }
      try { this.fireBellBus.drySend.disconnect(); } catch { /* already disconnected */ }
      try { this.fireBellBus.wetSend.disconnect(); } catch { /* already disconnected */ }
      this.fireBellBus = null;
    }
    this.lastSirenGain = 0;
    this.lastSirenPan = 0;
    this.lastFireBellGain = 0;
    this.lastFireBellPan = 0;
    this.fireBellTimer = 0;
    this.fireBellAccent = false;
    this.ctx = null;
  }
}

/**
 * Procedural fallback for `streetSound.carSpeed`: punchy 1920s throttle rev
 * plus brief rubber-on-stone tire scrub for drive-bys and rapid departures.
 */
export function synthesizeCarSpeed(rig: StreetRigEndpoints, dest: AudioNode, gain: number, onDone?: () => void): () => void {
  const now = rig.ctx.currentTime;
  const dur = 0.92;

  const osc1 = rig.ctx.createOscillator();
  const osc2 = rig.ctx.createOscillator();
  osc1.type = 'sawtooth';
  osc2.type = 'triangle';
  osc1.frequency.setValueAtTime(42, now);
  osc1.frequency.exponentialRampToValueAtTime(116, now + 0.38);
  osc1.frequency.exponentialRampToValueAtTime(64, now + dur);
  osc2.frequency.setValueAtTime(63, now);
  osc2.frequency.exponentialRampToValueAtTime(174, now + 0.38);
  osc2.frequency.exponentialRampToValueAtTime(96, now + dur);

  const filter = rig.ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.Q.value = 2.1;
  filter.frequency.setValueAtTime(260, now);
  filter.frequency.exponentialRampToValueAtTime(980, now + 0.36);
  filter.frequency.exponentialRampToValueAtTime(340, now + dur);

  const env = rig.ctx.createGain();
  env.gain.setValueAtTime(0.001, now);
  env.gain.exponentialRampToValueAtTime(Math.max(0.02, gain * 0.48), now + 0.08);
  env.gain.exponentialRampToValueAtTime(0.0005, now + dur);

  osc1.connect(filter);
  osc2.connect(filter);
  filter.connect(env).connect(dest);
  osc1.start(now);
  osc2.start(now);
  osc1.stop(now + dur + 0.03);
  osc2.stop(now + dur + 0.03);

  // Brief tire scrub on cobblestones/asphalt.
  const scrub = rig.ctx.createBufferSource();
  scrub.buffer = rig.noise;
  const scrubFilter = rig.ctx.createBiquadFilter();
  scrubFilter.type = 'bandpass';
  scrubFilter.frequency.setValueAtTime(1450, now);
  scrubFilter.Q.value = 2.8;
  const scrubGain = rig.ctx.createGain();
  scrubGain.gain.setValueAtTime(Math.max(0.005, gain * 0.18), now + 0.04);
  scrubGain.gain.exponentialRampToValueAtTime(0.0004, now + 0.32);
  scrub.connect(scrubFilter).connect(scrubGain).connect(dest);
  scrub.start(now + 0.04, Math.random() * 0.8);
  scrub.stop(now + 0.35);

  let cleaned = false;
  const cleanup = (forceStop = false) => {
    if (cleaned) return;
    cleaned = true;
    if (forceStop) {
      try { osc1.stop(); } catch { /* ignore */ }
      try { osc2.stop(); } catch { /* ignore */ }
      try { scrub.stop(); } catch { /* ignore */ }
    }
    try { env.disconnect(); } catch { /* ignore */ }
    try { scrubGain.disconnect(); } catch { /* ignore */ }
    onDone?.();
  };
  osc1.onended = () => cleanup(false);
  return () => cleanup(true);
}

/**
 * Crisp synthesized double brass streetcar bell (`ding-ding!`):
 * inharmonic FM bell pair around 1150 Hz / 2770 Hz with ~0.20s spacing.
 */
export function synthesizeTramBell(rig: StreetRigEndpoints, dest: AudioNode, gain: number, onDone?: () => void): () => void {
  const base = rig.ctx.currentTime;
  const stoppers: (() => void)[] = [];
  let lastCarrier: OscillatorNode | null = null;
  for (let strike = 0; strike < 2; strike++) {
    const at = base + strike * 0.2;
    const carrier = rig.ctx.createOscillator();
    const mod = rig.ctx.createOscillator();
    const modGain = rig.ctx.createGain();
    const partial = rig.ctx.createOscillator();
    const partialGain = rig.ctx.createGain();
    const env = rig.ctx.createGain();

    carrier.type = 'sine';
    mod.type = 'sine';
    partial.type = 'triangle';

    const carrierHz = strike === 0 ? 1150 : 1168;
    carrier.frequency.setValueAtTime(carrierHz, at);
    mod.frequency.setValueAtTime(2770, at);
    partial.frequency.setValueAtTime(2770 * 1.005, at);

    modGain.gain.setValueAtTime(420, at);
    modGain.gain.exponentialRampToValueAtTime(12, at + 0.18);

    partialGain.gain.setValueAtTime(0.28, at);
    partialGain.gain.exponentialRampToValueAtTime(0.001, at + 0.16);

    const peak = Math.max(0.01, gain * (strike === 0 ? 0.32 : 0.36));
    env.gain.setValueAtTime(0.0008, at);
    env.gain.exponentialRampToValueAtTime(peak, at + 0.006);
    env.gain.exponentialRampToValueAtTime(0.0005, at + 0.46);

    mod.connect(modGain).connect(carrier.frequency);
    carrier.connect(env);
    partial.connect(partialGain).connect(env);
    env.connect(dest);

    mod.start(at);
    carrier.start(at);
    partial.start(at);
    mod.stop(at + 0.48);
    carrier.stop(at + 0.48);
    partial.stop(at + 0.2);
    lastCarrier = carrier;
    stoppers.push(() => {
      try { mod.stop(); } catch { /* ignore */ }
      try { carrier.stop(); } catch { /* ignore */ }
      try { partial.stop(); } catch { /* ignore */ }
      try { env.disconnect(); } catch { /* ignore */ }
    });
  }
  let cleaned = false;
  const cleanup = (forceStop = false) => {
    if (cleaned) return;
    cleaned = true;
    for (const fn of stoppers) fn();
    void forceStop;
    onDone?.();
  };
  if (lastCarrier) lastCarrier.onended = () => cleanup(false);
  return () => cleanup(true);
}

/**
 * Authentic 1920s dual-pea brass police whistle (~2850 Hz + ~3020 Hz
 * modulated pea trill, 0.35s) routed into the street voice/reverb.
 */
export function synthesizePoliceWhistle(rig: StreetRigEndpoints, dest: AudioNode, gain: number, onDone?: () => void): () => void {
  const now = rig.ctx.currentTime;
  const dur = 0.35;

  const peaA = rig.ctx.createOscillator();
  const peaB = rig.ctx.createOscillator();
  const trill = rig.ctx.createOscillator();
  const trillFreqDepth = rig.ctx.createGain();
  const trillAmpDepth = rig.ctx.createGain();

  peaA.type = 'sine';
  peaB.type = 'triangle';
  trill.type = 'sine';

  peaA.frequency.setValueAtTime(2850, now);
  peaB.frequency.setValueAtTime(3020, now);
  trill.frequency.setValueAtTime(29, now);
  trillFreqDepth.gain.value = 55;
  trillAmpDepth.gain.value = 0.14;

  const toneMix = rig.ctx.createGain();
  toneMix.gain.setValueAtTime(0.36, now);

  const breath = rig.ctx.createBufferSource();
  breath.buffer = rig.noise;
  const breathFilter = rig.ctx.createBiquadFilter();
  breathFilter.type = 'bandpass';
  breathFilter.frequency.setValueAtTime(2920, now);
  breathFilter.Q.value = 6;
  const breathGain = rig.ctx.createGain();
  breathGain.gain.value = 0.12;

  const env = rig.ctx.createGain();
  const peak = Math.max(0.012, gain * 0.34);
  env.gain.setValueAtTime(0.0008, now);
  env.gain.exponentialRampToValueAtTime(peak, now + 0.022);
  env.gain.setValueAtTime(peak * 0.92, now + dur - 0.06);
  env.gain.exponentialRampToValueAtTime(0.0005, now + dur);

  trill.connect(trillFreqDepth);
  trillFreqDepth.connect(peaA.frequency);
  trillFreqDepth.connect(peaB.frequency);
  trill.connect(trillAmpDepth).connect(toneMix.gain);

  peaA.connect(toneMix);
  peaB.connect(toneMix);
  toneMix.connect(env);
  breath.connect(breathFilter).connect(breathGain).connect(env);
  env.connect(dest);

  trill.start(now);
  peaA.start(now);
  peaB.start(now);
  breath.start(now, Math.random() * 0.6);

  trill.stop(now + dur + 0.03);
  peaA.stop(now + dur + 0.03);
  peaB.stop(now + dur + 0.03);
  breath.stop(now + dur + 0.03);

  let cleaned = false;
  const cleanup = (forceStop = false) => {
    if (cleaned) return;
    cleaned = true;
    if (forceStop) {
      try { trill.stop(); } catch { /* ignore */ }
      try { peaA.stop(); } catch { /* ignore */ }
      try { peaB.stop(); } catch { /* ignore */ }
      try { breath.stop(); } catch { /* ignore */ }
    }
    try { env.disconnect(); } catch { /* ignore */ }
    onDone?.();
  };
  peaA.onended = () => cleanup(false);
  return () => cleanup(true);
}

/**
 * One-shot mechanical coaster siren fallback (1.3s wind-up + 2.6s coast-down)
 * when `streetSound.siren(gain, pan)` is triggered without an external MP3.
 */
export function synthesizeCoasterSirenOneShot(rig: StreetRigEndpoints, dest: AudioNode, gain: number, onDone?: () => void): () => void {
  const now = rig.ctx.currentTime;
  const windUp = 1.3;
  const coastDown = 2.6;
  const total = windUp + coastDown;

  const rotorA = rig.ctx.createOscillator();
  const rotorB = rig.ctx.createOscillator();
  rotorA.type = 'sawtooth';
  rotorB.type = 'triangle';

  rotorA.frequency.setValueAtTime(260, now);
  rotorA.frequency.exponentialRampToValueAtTime(680, now + windUp);
  rotorA.frequency.exponentialRampToValueAtTime(280, now + total);

  rotorB.frequency.setValueAtTime(260 * 1.2, now);
  rotorB.frequency.exponentialRampToValueAtTime(680 * 1.2, now + windUp);
  rotorB.frequency.exponentialRampToValueAtTime(280 * 1.2, now + total);

  const horn = rig.ctx.createBiquadFilter();
  horn.type = 'lowpass';
  horn.Q.value = 2.6;
  horn.frequency.setValueAtTime(700, now);
  horn.frequency.exponentialRampToValueAtTime(2500, now + windUp);
  horn.frequency.exponentialRampToValueAtTime(800, now + total);

  const env = rig.ctx.createGain();
  const peak = Math.max(0.01, gain * 0.28);
  env.gain.setValueAtTime(0.0008, now);
  env.gain.exponentialRampToValueAtTime(peak, now + windUp * 0.75);
  env.gain.exponentialRampToValueAtTime(0.0005, now + total);

  rotorA.connect(horn);
  rotorB.connect(horn);
  horn.connect(env).connect(dest);

  rotorA.start(now);
  rotorB.start(now);
  rotorA.stop(now + total + 0.05);
  rotorB.stop(now + total + 0.05);

  let cleaned = false;
  const cleanup = (forceStop = false) => {
    if (cleaned) return;
    cleaned = true;
    if (forceStop) {
      try { rotorA.stop(); } catch { /* ignore */ }
      try { rotorB.stop(); } catch { /* ignore */ }
    }
    try { env.disconnect(); } catch { /* ignore */ }
    onDone?.();
  };
  rotorA.onended = () => cleanup(false);
  return () => cleanup(true);
}

/**
 * Heavy 1920s cast-brass fire-engine bell strike: resonant partials around
 * `780 Hz` / `1690 Hz` / `2420 Hz` (shifted by radial Doppler) plus a crisp
 * metallic clapper transient routed through street reverb.
 */
export function synthesizeFireBellClang(
  rig: StreetRigEndpoints,
  dest: AudioNode,
  gain: number,
  doppler = 1,
  accent = true,
  noiseOffset = 0.1,
  onDone?: () => void,
): () => void {
  const now = rig.ctx.currentTime;
  const dur = accent ? 0.36 : 0.31;
  const pitch = Math.max(0.88, Math.min(1.14, doppler)) * (accent ? 1 : 1.008);

  const fund = rig.ctx.createOscillator();
  const mid = rig.ctx.createOscillator();
  const ring = rig.ctx.createOscillator();
  const fmMod = rig.ctx.createOscillator();
  const fmDepth = rig.ctx.createGain();

  fund.type = 'sine';
  mid.type = 'triangle';
  ring.type = 'sine';
  fmMod.type = 'sine';

  fund.frequency.setValueAtTime(780 * pitch, now);
  mid.frequency.setValueAtTime(1690 * pitch, now);
  ring.frequency.setValueAtTime(2420 * pitch, now);
  fmMod.frequency.setValueAtTime(1690 * pitch * 1.41, now);

  fmDepth.gain.setValueAtTime(accent ? 290 : 210, now);
  fmDepth.gain.exponentialRampToValueAtTime(8, now + 0.09);

  const fundGain = rig.ctx.createGain();
  const midGain = rig.ctx.createGain();
  const ringGain = rig.ctx.createGain();
  fundGain.gain.setValueAtTime(0.56, now);
  midGain.gain.setValueAtTime(0.32, now);
  midGain.gain.exponentialRampToValueAtTime(0.02, now + dur * 0.72);
  ringGain.gain.setValueAtTime(0.22, now);
  ringGain.gain.exponentialRampToValueAtTime(0.004, now + dur * 0.55);

  const env = rig.ctx.createGain();
  const peak = Math.max(0.012, gain * (accent ? 0.88 : 0.72));
  env.gain.setValueAtTime(0.0008, now);
  env.gain.exponentialRampToValueAtTime(peak, now + 0.0045);
  env.gain.exponentialRampToValueAtTime(0.0006, now + dur);

  fmMod.connect(fmDepth).connect(fund.frequency);
  fund.connect(fundGain).connect(env);
  mid.connect(midGain).connect(env);
  ring.connect(ringGain).connect(env);

  // Crisp metallic iron clapper transient.
  const clapper = rig.ctx.createBufferSource();
  clapper.buffer = rig.noise;
  const clapperFilter = rig.ctx.createBiquadFilter();
  clapperFilter.type = 'bandpass';
  clapperFilter.frequency.setValueAtTime(3350 * pitch, now);
  clapperFilter.Q.value = 4.5;
  const clapperGain = rig.ctx.createGain();
  clapperGain.gain.setValueAtTime(Math.max(0.006, peak * 0.42), now);
  clapperGain.gain.exponentialRampToValueAtTime(0.0004, now + 0.022);
  clapper.connect(clapperFilter).connect(clapperGain).connect(dest);

  env.connect(dest);

  fmMod.start(now);
  fund.start(now);
  mid.start(now);
  ring.start(now);
  clapper.start(now, noiseOffset);

  fmMod.stop(now + 0.12);
  fund.stop(now + dur + 0.02);
  mid.stop(now + dur + 0.02);
  ring.stop(now + dur * 0.6 + 0.02);
  clapper.stop(now + 0.03);

  let cleaned = false;
  const cleanup = (forceStop = false) => {
    if (cleaned) return;
    cleaned = true;
    if (forceStop) {
      try { fmMod.stop(); } catch { /* ignore */ }
      try { fund.stop(); } catch { /* ignore */ }
      try { mid.stop(); } catch { /* ignore */ }
      try { ring.stop(); } catch { /* ignore */ }
      try { clapper.stop(); } catch { /* ignore */ }
    }
    try { clapperGain.disconnect(); } catch { /* ignore */ }
    try { clapperFilter.disconnect(); } catch { /* ignore */ }
    try { fmDepth.disconnect(); } catch { /* ignore */ }
    try { fundGain.disconnect(); } catch { /* ignore */ }
    try { midGain.disconnect(); } catch { /* ignore */ }
    try { ringGain.disconnect(); } catch { /* ignore */ }
    try { env.disconnect(); } catch { /* ignore */ }
    onDone?.();
  };
  clapper.onended = () => {
    try { clapperGain.disconnect(); } catch { /* ignore */ }
    try { clapperFilter.disconnect(); } catch { /* ignore */ }
  };
  fund.onended = () => cleanup(false);
  return () => cleanup(true);
}
