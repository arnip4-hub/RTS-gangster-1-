/**
 * District- and time-of-day-aware city ambience beds on `ambienceBus`, plus
 * procedural fire roar/crackle fallback when `bed-fire.mp3` is absent.
 *
 * Purely presentational and strictly non-musical: never mutates WorldState or
 * simulation RNG, reuses the shared noise AudioBuffer, and never plays score
 * or jazz recordings on the ambience channel.
 */

export interface DistrictAmbienceWeights {
  /** 0..1 activity level: high 08:00-19:00, evening taper 19:00-23:00, low 23:00-06:00. */
  dayActivity: number;
  /** 0..1 urban street/downtown density. */
  urban: number;
  /** 0..1 working harbor waterfront proximity. */
  harbor: number;
  /** 0..1 river/open water proximity. */
  water: number;
  /** 0..1 heavy industrial belt proximity. */
  industrial: number;
  /** 0..1 elevated railway / rail corridor proximity. */
  rail: number;
  /** 0..1 park and planted avenue proximity. */
  park: number;
  /** True when Organizer Book or Business Overview is open fullscreen (~45% duck + lowpass). */
  indoorsDuck: boolean;
}

export const DEFAULT_AMBIENCE_WEIGHTS: DistrictAmbienceWeights = {
  dayActivity: 1,
  urban: 1,
  harbor: 0,
  water: 0,
  industrial: 0,
  rail: 0,
  park: 0,
  indoorsDuck: false,
};

interface SynthAmbienceRig {
  urbanAirSrc: AudioBufferSourceNode;
  urbanAirFilter: BiquadFilterNode;
  urbanAirGain: GainNode;

  streetBustleSrc: AudioBufferSourceNode;
  streetBustleFilter: BiquadFilterNode;
  streetBustleLfo: OscillatorNode;
  streetBustleLfoDepth: GainNode;
  streetBustleGain: GainNode;

  waterSrc: AudioBufferSourceNode;
  waterFilter: BiquadFilterNode;
  waterLfo: OscillatorNode;
  waterLfoDepth: GainNode;
  waterGain: GainNode;

  boilerOscA: OscillatorNode;
  boilerOscB: OscillatorNode;
  boilerFilter: BiquadFilterNode;
  boilerGain: GainNode;

  breezeSrc: AudioBufferSourceNode;
  breezeFilter: BiquadFilterNode;
  breezeLfo: OscillatorNode;
  breezeLfoDepth: GainNode;
  breezeGain: GainNode;
}

export class CityAmbienceController {
  private ctx: AudioContext | null = null;
  private synth: SynthAmbienceRig | null = null;
  private activeCues = new Set<() => void>();

  private clock = 0;
  private nextFoghornAt = 12 + Math.random() * 20;
  private nextSteamHissAt = 6 + Math.random() * 8;
  private nextTrainWhistleAt = 18 + Math.random() * 25;

  private ensureSynth(ctx: AudioContext, out: GainNode, noise: AudioBuffer): SynthAmbienceRig {
    if (this.synth && this.ctx === ctx) return this.synth;
    this.dispose();
    this.ctx = ctx;
    const now = ctx.currentTime;
    const dur = Math.max(0.2, noise.duration);

    // 1a. Warm low-end city air / distant avenue rumble.
    const urbanAirSrc = ctx.createBufferSource();
    urbanAirSrc.buffer = noise;
    urbanAirSrc.loop = true;
    const urbanAirFilter = ctx.createBiquadFilter();
    urbanAirFilter.type = 'lowpass';
    urbanAirFilter.frequency.setValueAtTime(220, now);
    urbanAirFilter.Q.value = 0.7;
    const urbanAirGain = ctx.createGain();
    urbanAirGain.gain.setValueAtTime(0, now);
    urbanAirSrc.connect(urbanAirFilter).connect(urbanAirGain).connect(out);
    urbanAirSrc.start(now, 0.05 % dur);

    // 1b. Daytime cobblestone & open-avenue street wash (slowly breathing mid-band air, zero musical pitch).
    const streetBustleSrc = ctx.createBufferSource();
    streetBustleSrc.buffer = noise;
    streetBustleSrc.loop = true;
    const streetBustleFilter = ctx.createBiquadFilter();
    streetBustleFilter.type = 'bandpass';
    streetBustleFilter.frequency.setValueAtTime(520, now);
    streetBustleFilter.Q.value = 0.9;
    const streetBustleLfo = ctx.createOscillator();
    streetBustleLfo.type = 'sine';
    streetBustleLfo.frequency.setValueAtTime(0.09, now);
    const streetBustleLfoDepth = ctx.createGain();
    streetBustleLfoDepth.gain.value = 130;
    const streetBustleGain = ctx.createGain();
    streetBustleGain.gain.setValueAtTime(0, now);
    streetBustleLfo.connect(streetBustleLfoDepth).connect(streetBustleFilter.frequency);
    streetBustleSrc.connect(streetBustleFilter).connect(streetBustleGain).connect(out);
    streetBustleLfo.start(now);
    streetBustleSrc.start(now, 0.27 % dur);

    // 2. Harbor / river water lapping against timber piers.
    const waterSrc = ctx.createBufferSource();
    waterSrc.buffer = noise;
    waterSrc.loop = true;
    const waterFilter = ctx.createBiquadFilter();
    waterFilter.type = 'bandpass';
    waterFilter.frequency.setValueAtTime(380, now);
    waterFilter.Q.value = 1.45;
    const waterLfo = ctx.createOscillator();
    waterLfo.type = 'sine';
    waterLfo.frequency.setValueAtTime(0.27, now);
    const waterLfoDepth = ctx.createGain();
    waterLfoDepth.gain.value = 120;
    const waterGain = ctx.createGain();
    waterGain.gain.setValueAtTime(0, now);
    waterLfo.connect(waterLfoDepth).connect(waterFilter.frequency);
    waterSrc.connect(waterFilter).connect(waterGain).connect(out);
    waterLfo.start(now);
    waterSrc.start(now, 0.43 % dur);

    // 3. Heavy industrial 55 Hz boiler drone + warm 110 Hz overtone.
    const boilerOscA = ctx.createOscillator();
    const boilerOscB = ctx.createOscillator();
    boilerOscA.type = 'sawtooth';
    boilerOscB.type = 'triangle';
    boilerOscA.frequency.setValueAtTime(55, now);
    boilerOscB.frequency.setValueAtTime(110.4, now);
    const mixB = ctx.createGain();
    mixB.gain.value = 0.45;
    const boilerFilter = ctx.createBiquadFilter();
    boilerFilter.type = 'lowpass';
    boilerFilter.frequency.setValueAtTime(145, now);
    boilerFilter.Q.value = 1.6;
    const boilerGain = ctx.createGain();
    boilerGain.gain.setValueAtTime(0, now);
    boilerOscA.connect(boilerFilter);
    boilerOscB.connect(mixB).connect(boilerFilter);
    boilerFilter.connect(boilerGain).connect(out);
    boilerOscA.start(now);
    boilerOscB.start(now);

    // 4. Park trees & late-night soft filtered breeze.
    const breezeSrc = ctx.createBufferSource();
    breezeSrc.buffer = noise;
    breezeSrc.loop = true;
    const breezeFilter = ctx.createBiquadFilter();
    breezeFilter.type = 'bandpass';
    breezeFilter.frequency.setValueAtTime(560, now);
    breezeFilter.Q.value = 0.85;
    const breezeLfo = ctx.createOscillator();
    breezeLfo.type = 'sine';
    breezeLfo.frequency.setValueAtTime(0.14, now);
    const breezeLfoDepth = ctx.createGain();
    breezeLfoDepth.gain.value = 180;
    const breezeGain = ctx.createGain();
    breezeGain.gain.setValueAtTime(0, now);
    breezeLfo.connect(breezeLfoDepth).connect(breezeFilter.frequency);
    breezeSrc.connect(breezeFilter).connect(breezeGain).connect(out);
    breezeLfo.start(now);
    breezeSrc.start(now, 0.89 % dur);

    this.synth = {
      urbanAirSrc,
      urbanAirFilter,
      urbanAirGain,
      streetBustleSrc,
      streetBustleFilter,
      streetBustleLfo,
      streetBustleLfoDepth,
      streetBustleGain,
      waterSrc,
      waterFilter,
      waterLfo,
      waterLfoDepth,
      waterGain,
      boilerOscA,
      boilerOscB,
      boilerFilter,
      boilerGain,
      breezeSrc,
      breezeFilter,
      breezeLfo,
      breezeLfoDepth,
      breezeGain,
    };
    return this.synth;
  }

  update(
    ctx: AudioContext,
    out: GainNode,
    noise: AudioBuffer,
    trafficLevel: number,
    weights: DistrictAmbienceWeights,
    dt = 0.016,
    running = true,
    fast = false,
  ): void {
    const s = this.ensureSynth(ctx, out, noise);
    const now = ctx.currentTime;
    const duck = weights.indoorsDuck ? 0.55 : 1;
    const baseLevel = Math.max(0, Math.min(1, trafficLevel));
    const dayScale = 0.16 + 0.84 * weights.dayActivity;
    const nightFactor = Math.max(0, 1 - weights.dayActivity);

    // Non-musical urban city air + daytime open-street wash.
    const urbanAirTarget = baseLevel * (0.03 + 0.065 * weights.urban * dayScale) * duck;
    s.urbanAirFilter.frequency.setTargetAtTime(weights.indoorsDuck ? 150 : 190 + 105 * weights.dayActivity, now, 0.5);
    s.urbanAirGain.gain.setTargetAtTime(urbanAirTarget, now, 0.5);

    const bustleTarget = baseLevel * weights.urban * weights.dayActivity * 0.045 * duck;
    s.streetBustleFilter.frequency.setTargetAtTime(weights.indoorsDuck ? 340 : 460 + 180 * weights.dayActivity, now, 0.6);
    s.streetBustleGain.gain.setTargetAtTime(bustleTarget, now, 0.6);

    // Harbor & river water lapping.
    const waterfront = Math.max(weights.harbor, weights.water * 0.85);
    const waterTarget = baseLevel * waterfront * 0.085 * duck;
    s.waterGain.gain.setTargetAtTime(waterTarget, now, 0.5);

    // Heavy industrial boiler hum (stronger on active shifts, lower rumble overnight).
    const shiftScale = 0.32 + 0.68 * weights.dayActivity;
    const boilerTarget = baseLevel * weights.industrial * shiftScale * 0.055 * duck;
    s.boilerFilter.frequency.setTargetAtTime(weights.indoorsDuck ? 105 : 130 + 45 * weights.dayActivity, now, 0.5);
    s.boilerGain.gain.setTargetAtTime(boilerTarget, now, 0.5);

    // Park trees & quiet late-night breeze away from heavy industry.
    const quietNight = nightFactor * Math.max(0, 1 - weights.industrial * 0.75);
    const breezeStrength = Math.max(weights.park, quietNight * 0.7);
    const breezeTarget = baseLevel * breezeStrength * 0.045 * duck;
    s.breezeGain.gain.setTargetAtTime(breezeTarget, now, 0.6);

    // Sparse district signature cues (never fire when paused, fast-forwarding, or silent).
    if (!running || fast || baseLevel < 0.08) {
      if (!running || fast) this.stopActiveCues();
      return;
    }
    const step = Math.max(0, Math.min(0.25, dt));
    this.clock += step;

    // Distant 1920s steamship foghorn near harbor/river every 35-75s.
    if ((weights.harbor > 0.25 || weights.water > 0.45) && this.clock >= this.nextFoghornAt) {
      this.nextFoghornAt = this.clock + 35 + Math.random() * 40;
      const stop = playDistantFoghorn(ctx, out, waterfront * baseLevel * duck, () => this.activeCues.delete(stop));
      this.activeCues.add(stop);
    }

    // Periodic industrial steam-valve hiss during work hours every 10-20s.
    if (weights.industrial > 0.3 && weights.dayActivity > 0.35 && this.clock >= this.nextSteamHissAt) {
      this.nextSteamHissAt = this.clock + 10 + Math.random() * 10;
      const stop = playSteamValveHiss(ctx, out, noise, weights.industrial * baseLevel * duck, () => this.activeCues.delete(stop));
      this.activeCues.add(stop);
    }

    // Occasional distant lonesome steam locomotive whistle / rail clatter near rail corridor every 40-85s.
    if (weights.rail > 0.25 && this.clock >= this.nextTrainWhistleAt) {
      this.nextTrainWhistleAt = this.clock + 40 + Math.random() * 45;
      const stop = playDistantLocomotiveWhistle(ctx, out, noise, weights.rail * baseLevel * duck, () => this.activeCues.delete(stop));
      this.activeCues.add(stop);
    }
  }

  private stopActiveCues(): void {
    for (const stop of this.activeCues) {
      try { stop(); } catch { /* ignore */ }
    }
    this.activeCues.clear();
  }

  dispose(): void {
    this.stopActiveCues();
    if (this.synth) {
      const s = this.synth;
      try { s.urbanAirSrc.stop(); } catch { /* ignore */ }
      try { s.streetBustleSrc.stop(); } catch { /* ignore */ }
      try { s.streetBustleLfo.stop(); } catch { /* ignore */ }
      try { s.waterSrc.stop(); } catch { /* ignore */ }
      try { s.waterLfo.stop(); } catch { /* ignore */ }
      try { s.boilerOscA.stop(); } catch { /* ignore */ }
      try { s.boilerOscB.stop(); } catch { /* ignore */ }
      try { s.breezeSrc.stop(); } catch { /* ignore */ }
      try { s.breezeLfo.stop(); } catch { /* ignore */ }
      try { s.urbanAirGain.disconnect(); } catch { /* ignore */ }
      try { s.streetBustleGain.disconnect(); } catch { /* ignore */ }
      try { s.waterGain.disconnect(); } catch { /* ignore */ }
      try { s.boilerGain.disconnect(); } catch { /* ignore */ }
      try { s.breezeGain.disconnect(); } catch { /* ignore */ }
      this.synth = null;
    }
    this.ctx = null;
  }
}

/**
 * Distant 1920s steamship foghorn: warm detuned fifth sawtooth (~68 Hz + 102 Hz)
 * through a 260 Hz lowpass filter with a slow swell and harbour tail.
 */
function playDistantFoghorn(ctx: AudioContext, out: GainNode, strength: number, onDone?: () => void): () => void {
  const now = ctx.currentTime;
  const dur = 3.2;
  const oscA = ctx.createOscillator();
  const oscB = ctx.createOscillator();
  oscA.type = 'sawtooth';
  oscB.type = 'sawtooth';
  oscA.frequency.setValueAtTime(68, now);
  oscA.frequency.exponentialRampToValueAtTime(65.5, now + dur);
  oscB.frequency.setValueAtTime(102.3, now);
  oscB.frequency.exponentialRampToValueAtTime(98.5, now + dur);

  const mixB = ctx.createGain();
  mixB.gain.value = 0.55;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(260, now);
  lp.Q.value = 1.4;

  const env = ctx.createGain();
  const peak = Math.max(0.008, Math.min(0.085, strength * 0.08));
  env.gain.setValueAtTime(0.0005, now);
  env.gain.exponentialRampToValueAtTime(peak, now + 0.55);
  env.gain.setValueAtTime(peak * 0.9, now + 1.85);
  env.gain.exponentialRampToValueAtTime(0.0004, now + dur);

  oscA.connect(lp);
  oscB.connect(mixB).connect(lp);
  lp.connect(env).connect(out);
  oscA.start(now);
  oscB.start(now);
  oscA.stop(now + dur + 0.05);
  oscB.stop(now + dur + 0.05);

  let cleaned = false;
  const cleanup = (forceStop = false) => {
    if (cleaned) return;
    cleaned = true;
    if (forceStop) {
      try { oscA.stop(); } catch { /* ignore */ }
      try { oscB.stop(); } catch { /* ignore */ }
    }
    try { env.disconnect(); } catch { /* ignore */ }
    onDone?.();
  };
  oscA.onended = () => cleanup(false);
  return () => cleanup(true);
}

/** Soft periodic factory steam-valve hiss on industrial blocks during work hours. */
function playSteamValveHiss(ctx: AudioContext, out: GainNode, noise: AudioBuffer, strength: number, onDone?: () => void): () => void {
  const now = ctx.currentTime;
  const dur = 0.75;
  const src = ctx.createBufferSource();
  src.buffer = noise;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.setValueAtTime(2350, now);
  bp.Q.value = 2.2;
  const env = ctx.createGain();
  const peak = Math.max(0.004, Math.min(0.045, strength * 0.04));
  env.gain.setValueAtTime(0.0004, now);
  env.gain.exponentialRampToValueAtTime(peak, now + 0.08);
  env.gain.exponentialRampToValueAtTime(0.0004, now + dur);
  src.connect(bp).connect(env).connect(out);
  src.start(now, Math.random() * Math.max(0.1, noise.duration - dur));
  src.stop(now + dur + 0.03);

  let cleaned = false;
  const cleanup = (forceStop = false) => {
    if (cleaned) return;
    cleaned = true;
    if (forceStop) {
      try { src.stop(); } catch { /* ignore */ }
    }
    try { env.disconnect(); } catch { /* ignore */ }
    onDone?.();
  };
  src.onended = () => cleanup(false);
  return () => cleanup(true);
}

/** Distant lonesome 3-chime steam locomotive whistle + faint rail clatter near rail blocks. */
function playDistantLocomotiveWhistle(ctx: AudioContext, out: GainNode, noise: AudioBuffer, strength: number, onDone?: () => void): () => void {
  const now = ctx.currentTime;
  const freqs = [294, 370, 440];
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(880, now);
  lp.Q.value = 1.1;

  const env = ctx.createGain();
  const peak = Math.max(0.006, Math.min(0.06, strength * 0.055));
  env.gain.setValueAtTime(0.0004, now);
  env.gain.exponentialRampToValueAtTime(peak, now + 0.3);
  env.gain.setValueAtTime(peak * 0.75, now + 1.1);
  env.gain.exponentialRampToValueAtTime(0.0004, now + 2.3);
  lp.connect(env).connect(out);

  const oscs: OscillatorNode[] = [];
  for (const f of freqs) {
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(f, now);
    osc.frequency.exponentialRampToValueAtTime(f * 0.985, now + 2.3);
    const part = ctx.createGain();
    part.gain.value = 0.34;
    osc.connect(part).connect(lp);
    osc.start(now);
    osc.stop(now + 2.35);
    oscs.push(osc);
  }

  // Subtle rhythmic rail-joint clack beneath the whistle.
  const clacks: { src: AudioBufferSourceNode; g: GainNode }[] = [];
  for (let i = 0; i < 4; i++) {
    const at = now + 0.15 + i * 0.36;
    const clack = ctx.createBufferSource();
    clack.buffer = noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1150;
    bp.Q.value = 3.2;
    const g = ctx.createGain();
    g.gain.setValueAtTime(peak * 0.35, at);
    g.gain.exponentialRampToValueAtTime(0.0003, at + 0.07);
    clack.connect(bp).connect(g).connect(out);
    clack.start(at, (i * 0.23) % Math.max(0.1, noise.duration));
    clack.stop(at + 0.09);
    clack.onended = () => {
      try { g.disconnect(); } catch { /* ignore */ }
    };
    clacks.push({ src: clack, g });
  }

  let cleaned = false;
  const cleanup = (forceStop = false) => {
    if (cleaned) return;
    cleaned = true;
    if (forceStop) {
      for (const osc of oscs) {
        try { osc.stop(); } catch { /* ignore */ }
      }
      for (const c of clacks) {
        try { c.src.stop(); } catch { /* ignore */ }
      }
    }
    for (const c of clacks) {
      try { c.g.disconnect(); } catch { /* ignore */ }
    }
    try { env.disconnect(); } catch { /* ignore */ }
    onDone?.();
  };
  oscs[0].onended = () => cleanup(false);
  return () => cleanup(true);
}

/**
 * Procedural fire roar + highpass ember crackles when a burning building is
 * near the camera and `sample('bed-fire')` is not loaded.
 */
export interface ProceduralFireHandle {
  gain: GainNode;
  tickCrackle: (fireLevel: number) => void;
  stop: () => void;
  recorded: false;
}

export function createProceduralFireBed(
  ctx: AudioContext,
  dry: GainNode,
  wet: GainNode,
  noise: AudioBuffer,
): ProceduralFireHandle {
  const now = ctx.currentTime;
  const roarSrc = ctx.createBufferSource();
  roarSrc.buffer = noise;
  roarSrc.loop = true;

  const lowRoar = ctx.createBiquadFilter();
  lowRoar.type = 'lowpass';
  lowRoar.frequency.setValueAtTime(280, now);
  lowRoar.Q.value = 1.2;

  const midFlame = ctx.createBiquadFilter();
  midFlame.type = 'bandpass';
  midFlame.frequency.setValueAtTime(620, now);
  midFlame.Q.value = 1.4;

  const flicker = ctx.createOscillator();
  flicker.type = 'sine';
  flicker.frequency.setValueAtTime(3.4, now);
  const flickerDepth = ctx.createGain();
  flickerDepth.gain.value = 190;
  flicker.connect(flickerDepth).connect(midFlame.frequency);

  const roarMix = ctx.createGain();
  roarMix.gain.value = 0.55;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, now);

  roarSrc.connect(lowRoar).connect(roarMix);
  roarSrc.connect(midFlame).connect(roarMix);
  roarMix.connect(gain);
  gain.connect(dry);
  gain.connect(wet);

  roarSrc.start(now, 0.12);
  flicker.start(now);

  let nextCrackleAt = now + 0.08;
  const tickCrackle = (fireLevel: number) => {
    const t = ctx.currentTime;
    if (fireLevel < 0.03 || t < nextCrackleAt) return;
    nextCrackleAt = t + 0.06 + Math.random() * 0.18;
    const snap = ctx.createBufferSource();
    snap.buffer = noise;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 2500 + Math.random() * 1800;
    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.min(0.35, fireLevel * (0.14 + Math.random() * 0.2)), t);
    g.gain.exponentialRampToValueAtTime(0.0004, t + 0.035 + Math.random() * 0.03);
    snap.connect(hp).connect(g).connect(gain);
    snap.start(t, Math.random() * Math.max(0.1, noise.duration - 0.1));
    snap.stop(t + 0.08);
  };

  const stop = () => {
    try { roarSrc.stop(); } catch { /* ignore */ }
    try { flicker.stop(); } catch { /* ignore */ }
    try { gain.disconnect(); } catch { /* ignore */ }
  };

  return { gain, tickCrackle, stop, recorded: false };
}
