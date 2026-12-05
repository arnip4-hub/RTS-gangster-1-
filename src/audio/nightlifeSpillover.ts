/**
 * Muffled 1920s nightlife spillover ("through-the-basement-door" upright bass
 * and detuned saloon piano) audible on the street when the 3D camera is close
 * to an open `speakeasy`, `jazzClub`, or `whorehouse` (`brothel`) at night.
 *
 * Purely presentational: never mutates WorldState or touches simulation RNG,
 * routes through `audio.ambienceBus()`, and pauses pattern scheduling whenever
 * out of earshot, during daytime, paused, or fast-forwarding.
 */

export interface NightlifeSpilloverInput {
  buildingId?: number;
  /** Smooth 0..1 street proximity (1 right outside the venue door, 0 down the block). */
  proximity: number;
  /** Stereo placement -1..1 relative to the camera view. */
  pan: number;
  /** True when Organizer Book or Business Overview is open fullscreen. */
  indoorsDuck: boolean;
}

interface NightlifeRig {
  submix: GainNode;
  doorFilter: BiquadFilterNode;
  panner: StereoPannerNode;
  masterGain: GainNode;
}

/** 16-beat (4-bar) walking upright bass over Cm7 -> Fm7 -> Dm7b5 -> G7 (~55-131 Hz). */
const BASS_WALK_HZ: readonly number[] = [
  // Bar 1: Cm7 (C2, Eb2, G2, Bb2)
  65.41, 77.78, 98.00, 116.54,
  // Bar 2: Fm7 (F2, Ab2, C3, Eb2)
  87.31, 103.83, 130.81, 77.78,
  // Bar 3: Dm7b5 (D2, F2, Ab2, C2)
  73.42, 87.31, 103.83, 65.41,
  // Bar 4: G7 (G2, B1, D2, Db2 tritone slip back to C2)
  98.00, 61.74, 73.42, 69.30,
];

interface PianoCompVoicing {
  notes: readonly number[];
  /** Optional blues grace-note frequency slipping into `notes[top]`. */
  graceFromHz?: number;
}

/** Warm mid-low speakeasy saloon piano voicings per bar (`Cm7`, `Fm7`, `Dm7b5`, `G7b9`). */
const BAR_CHORDS: readonly PianoCompVoicing[] = [
  { notes: [155.56, 233.08, 293.66], graceFromHz: 277.18 }, // Cm9: Eb3, Bb3, D4 (grace C#4->D4)
  { notes: [174.61, 207.65, 311.13], graceFromHz: 293.66 }, // Fm7: F3, Ab3, Eb4 (grace D4->Eb4)
  { notes: [164.81, 207.65, 261.63] },                      // Dm7b5: E3/F3 warm cluster -> F3, Ab3, C4
  { notes: [146.83, 246.94, 311.13], graceFromHz: 293.66 }, // G7#5: D3, B3, D#4
];

const BPM = 98;
const BEAT_SEC = 60 / BPM;
const SWING_RATIO = 0.63;

export class NightlifeSpilloverController {
  private ctx: AudioContext | null = null;
  private rig: NightlifeRig | null = null;
  private step = 0;
  private beatAccum = 0;
  private active = false;
  private state = { active: false, proximity: 0, pan: 0, cutoffHz: 360 };

  get status(): { active: boolean; proximity: number; pan: number; cutoffHz: number } {
    return { ...this.state };
  }

  private ensureRig(ctx: AudioContext, out: GainNode): NightlifeRig {
    if (this.rig && this.ctx === ctx) return this.rig;
    this.dispose();
    this.ctx = ctx;

    const submix = ctx.createGain();
    submix.gain.value = 1;

    // Heavy wooden speakeasy door + brick basement occlusion lowpass filter.
    const doorFilter = ctx.createBiquadFilter();
    doorFilter.type = 'lowpass';
    doorFilter.frequency.value = 360;
    doorFilter.Q.value = 1.25;

    const panner = ctx.createStereoPanner();
    panner.pan.value = 0;

    const masterGain = ctx.createGain();
    masterGain.gain.value = 0;

    submix.connect(doorFilter);
    doorFilter.connect(panner);
    panner.connect(masterGain);
    masterGain.connect(out);

    this.rig = { submix, doorFilter, panner, masterGain };
    return this.rig;
  }

  /** Plucked woody upright bass note (warm triangle + sine fundamental, 8ms attack, ~0.38s decay). */
  private triggerUprightBass(ctx: AudioContext, dest: AudioNode, at: number, freq: number, gainScale = 1): void {
    const body = ctx.createOscillator();
    body.type = 'triangle';
    body.frequency.setValueAtTime(freq * 1.004, at);
    body.frequency.exponentialRampToValueAtTime(freq, at + 0.035);

    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(freq, at);

    const bodyMix = ctx.createGain();
    bodyMix.gain.value = 0.58;
    const subMix = ctx.createGain();
    subMix.gain.value = 0.52;

    const env = ctx.createGain();
    const peak = 0.34 * gainScale;
    env.gain.setValueAtTime(0.0004, at);
    env.gain.linearRampToValueAtTime(peak, at + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0008, at + 0.38);

    body.connect(bodyMix).connect(env);
    sub.connect(subMix).connect(env);
    env.connect(dest);

    body.start(at);
    sub.start(at);
    body.stop(at + 0.41);
    sub.stop(at + 0.41);
    body.onended = () => {
      try { env.disconnect(); } catch { /* ignore */ }
    };
  }

  /** Single muffled upright-piano voice using two gently detuned oscillators (±3.5 cents). */
  private triggerSaloonPianoNote(
    ctx: AudioContext,
    dest: AudioNode,
    at: number,
    freq: number,
    duration: number,
    peak: number,
  ): void {
    const oscA = ctx.createOscillator();
    oscA.type = 'triangle';
    oscA.frequency.setValueAtTime(freq, at);
    oscA.detune.setValueAtTime(-3.5, at);

    const oscB = ctx.createOscillator();
    oscB.type = 'sine';
    oscB.frequency.setValueAtTime(freq, at);
    oscB.detune.setValueAtTime(3.5, at);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0004, at);
    env.gain.linearRampToValueAtTime(peak, at + 0.01);
    env.gain.exponentialRampToValueAtTime(0.0006, at + duration);

    oscA.connect(env);
    oscB.connect(env);
    env.connect(dest);

    oscA.start(at);
    oscB.start(at);
    oscA.stop(at + duration + 0.03);
    oscB.stop(at + duration + 0.03);
    oscA.onended = () => {
      try { env.disconnect(); } catch { /* ignore */ }
    };
  }

  /** Sparse swung saloon piano chord + occasional lazy blues grace note. */
  private triggerSaloonPianoComp(ctx: AudioContext, dest: AudioNode, at: number, barIndex: number, accent: number): void {
    const voicing = BAR_CHORDS[barIndex % BAR_CHORDS.length];
    if (voicing.graceFromHz && Math.random() < 0.55) {
      this.triggerSaloonPianoNote(ctx, dest, at, voicing.graceFromHz, 0.11, 0.055 * accent);
    }
    const chordDelay = voicing.graceFromHz ? 0.038 : 0;
    for (let i = 0; i < voicing.notes.length; i++) {
      // Slight human roll across fingers (9ms per note).
      const noteAt = at + chordDelay + i * 0.009;
      this.triggerSaloonPianoNote(ctx, dest, noteAt, voicing.notes[i], 0.38, 0.075 * accent);
    }
  }

  private scheduleBeat(ctx: AudioContext, dest: AudioNode, beatIndex: number): void {
    const now = ctx.currentTime + 0.015;
    const stepInLoop = beatIndex % BASS_WALK_HZ.length;
    const barIndex = Math.floor(stepInLoop / 4);
    const beatInBar = stepInLoop % 4;
    const bassFreq = BASS_WALK_HZ[stepInLoop];

    // Walking quarter-note upright bass on every beat, slightly heavier on 2 & 4 backbeat.
    const bassAccent = beatInBar === 1 || beatInBar === 3 ? 1.08 : 0.94;
    this.triggerUprightBass(ctx, dest, now, bassFreq, bassAccent);

    // Occasional soft swung eighth-note ghost skip into the next beat.
    if (beatInBar === 3 && Math.random() < 0.45) {
      const nextFreq = BASS_WALK_HZ[(stepInLoop + 1) % BASS_WALK_HZ.length];
      this.triggerUprightBass(ctx, dest, now + BEAT_SEC * SWING_RATIO, nextFreq * 0.5 * 2, 0.42);
    }

    // Sparse swung off-beat saloon piano comping (beat 1 offbeat and/or beat 3 offbeat).
    if (beatInBar === 0 || (beatInBar === 2 && Math.random() < 0.65)) {
      const offbeatAt = now + BEAT_SEC * SWING_RATIO;
      this.triggerSaloonPianoComp(ctx, dest, offbeatAt, barIndex, beatInBar === 0 ? 1 : 0.82);
    } else if (beatInBar === 1 && Math.random() < 0.28) {
      this.triggerSaloonPianoComp(ctx, dest, now + 0.01, barIndex, 0.72);
    }
  }

  update(
    ctx: AudioContext,
    out: GainNode,
    input: NightlifeSpilloverInput | null,
    dt: number,
    running: boolean,
    fast: boolean,
  ): void {
    const proximity = input ? Math.max(0, Math.min(1, input.proximity)) : 0;
    const audible = running && !fast && proximity > 0.008;

    if (!audible) {
      if (this.rig && this.ctx === ctx) {
        const now = ctx.currentTime;
        this.rig.masterGain.gain.setTargetAtTime(0, now, 0.08);
      }
      this.active = false;
      this.beatAccum = 0;
      this.state = { active: false, proximity: 0, pan: input?.pan ?? 0, cutoffHz: 360 };
      return;
    }

    const r = this.ensureRig(ctx, out);
    const now = ctx.currentTime;
    const pan = Math.max(-1, Math.min(1, input!.pan));
    const duck = input!.indoorsDuck ? 0.55 : 1;
    // Heavy door/wall occlusion: ~360 Hz down the sidewalk, opening gently to ~580 Hz right outside the door.
    const cutoffHz = (360 + 220 * proximity) * (input!.indoorsDuck ? 0.68 : 1);
    const targetGain = proximity * 0.16 * duck;

    r.doorFilter.frequency.setTargetAtTime(cutoffHz, now, 0.18);
    r.panner.pan.setTargetAtTime(pan, now, 0.12);
    r.masterGain.gain.setTargetAtTime(targetGain, now, 0.18);

    if (!this.active) {
      this.active = true;
      this.beatAccum = BEAT_SEC; // Fire first beat immediately on entering earshot.
    } else {
      this.beatAccum += Math.min(0.12, Math.max(0, dt));
    }

    if (this.beatAccum >= BEAT_SEC) {
      this.beatAccum %= BEAT_SEC;
      this.scheduleBeat(ctx, r.submix, this.step++);
    }

    this.state = { active: true, proximity, pan, cutoffHz };
  }

  dispose(): void {
    if (this.rig) {
      try { this.rig.masterGain.disconnect(); } catch { /* ignore */ }
      try { this.rig.panner.disconnect(); } catch { /* ignore */ }
      try { this.rig.doorFilter.disconnect(); } catch { /* ignore */ }
      try { this.rig.submix.disconnect(); } catch { /* ignore */ }
    }
    this.rig = null;
    this.ctx = null;
    this.active = false;
    this.beatAccum = 0;
    this.state = { active: false, proximity: 0, pan: 0, cutoffHz: 360 };
  }
}
