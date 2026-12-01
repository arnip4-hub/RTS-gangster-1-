/**
 * The game's audio. Recorded sounds and score (samples.ts, public/audio) load
 * in the background. The score is recordings only; missing music stays
 * silent until its MP3 becomes available. Interface effects have their own bus.
 */
import { loadSamples, playSample, sample, type SampleName } from './samples';

/** Which piece of score is wanted: the menu's ballad, planning's speakeasy band, or the live RTS jazz rotation. */
export type MusicTrack = 'menu' | 'planning' | 'week';
const PLAYLISTS: Record<MusicTrack, readonly SampleName[]> = {
  menu: ['music-menu'],
  planning: ['music-planning', 'bed-street-sidewalk', 'bed-street-sidewalk-alt'],
  week: ['music-week', 'bed-street', 'music-planning', 'bed-street-sidewalk', 'bed-street-sidewalk-alt'],
};
const CROSSFADE = 1.6;
const PREFS_KEY = 'og.audio';

/** Sound settings kept between sessions, with the original's two music
 * switches: music at the menus (InterfaceAmbient) and in the game (GameAmbient). */
interface AudioPrefs { music: number; sfx: number; ambience: number; menuMusic: boolean; gameMusic: boolean }

function readPrefs(): AudioPrefs {
  const prefs: AudioPrefs = { music: 0.35, sfx: 0.5, ambience: 0.5, menuMusic: true, gameMusic: true };
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<AudioPrefs>;
    if (typeof saved.music === 'number' && saved.music >= 0 && saved.music <= 1) prefs.music = saved.music;
    if (typeof saved.sfx === 'number' && saved.sfx >= 0 && saved.sfx <= 1) prefs.sfx = saved.sfx;
    if (typeof saved.ambience === 'number' && saved.ambience >= 0 && saved.ambience <= 1) prefs.ambience = saved.ambience;
    if (typeof saved.menuMusic === 'boolean') prefs.menuMusic = saved.menuMusic;
    if (typeof saved.gameMusic === 'boolean') prefs.gameMusic = saved.gameMusic;
  } catch { /* defaults */ }
  return prefs;
}

class AudioEngine {
  private ctx: AudioContext | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private ambienceGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private track: MusicTrack | null = null;
  private playlistIndices: Record<MusicTrack, number> = { menu: 0, planning: 0, week: 0 };
  private playing: { track: MusicTrack; sampleName: SampleName; src: AudioBufferSourceNode; gain: GainNode } | null = null;

  private prefs = readPrefs();
  musicVolume = this.prefs.music;
  sfxVolume = this.prefs.sfx;
  ambienceVolume = this.prefs.ambience;
  get menuMusic(): boolean { return this.prefs.menuMusic; }
  get gameMusic(): boolean { return this.prefs.gameMusic; }

  /** Browsers require a gesture before audio can start. */
  ensure(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
      this.loadRecordings();
      return;
    }
    try {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      this.ctx = new Ctor();
      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = this.musicVolume * 0.5;
      this.musicGain.connect(this.ctx.destination);
      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.value = this.sfxVolume;
      this.sfxGain.connect(this.ctx.destination);
      this.ambienceGain = this.ctx.createGain();
      this.ambienceGain.gain.value = this.ambienceVolume;
      this.ambienceGain.connect(this.ctx.destination);

      const len = 2 * this.ctx.sampleRate;
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buf;
      // Recordings arrive in the background; the score switches over when its track has.
      this.loadRecordings();
    } catch {
      this.ctx = null;
    }
  }

  private loadRecordings(): void {
    void loadSamples(() => { if (this.track) this.music(this.track); });
  }

  /** The live context and effects bus, for the street sound layer (streetSound.ts). */
  bus(): { ctx: AudioContext; out: GainNode; noise: AudioBuffer } | null {
    return this.ctx && this.sfxGain && this.noiseBuffer ? { ctx: this.ctx, out: this.sfxGain, noise: this.noiseBuffer } : null;
  }

  /** Separate mix bus for continuous city ambience, away from discrete effects. */
  ambienceBus(): { ctx: AudioContext; out: GainNode } | null {
    return this.ctx && this.ambienceGain ? { ctx: this.ctx, out: this.ambienceGain } : null;
  }

  setMusicVolume(v: number): void {
    this.musicVolume = v;
    if (this.musicGain) this.musicGain.gain.value = v * 0.5;
    this.savePrefs({ music: v });
  }

  setSfxVolume(v: number): void {
    this.sfxVolume = v;
    if (this.sfxGain) this.sfxGain.gain.value = v;
    this.savePrefs({ sfx: v });
  }

  setAmbienceVolume(v: number): void {
    this.ambienceVolume = v;
    if (this.ambienceGain) this.ambienceGain.gain.value = v;
    this.savePrefs({ ambience: v });
  }

  /** The original's music switches; the score follows at once. */
  setMusicPlaces(places: { menuMusic?: boolean; gameMusic?: boolean }): void {
    this.savePrefs(places);
    const track = this.track;
    if (track) { this.track = null; this.music(track); }
  }

  private savePrefs(change: Partial<AudioPrefs>): void {
    this.prefs = { ...this.prefs, ...change };
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(this.prefs)); } catch { /* kept for this session */ }
  }

  private silenceMusic(): void {
    this.fadeOutRecorded();
  }

  /**
   * Play the score for `track`, crossfading from whatever is playing. Single-piece
   * menus loop seamlessly; multi-track gameplay playlists advance through each
   * decoded noir jazz recording in turn. No synthetic score plays while loading.
   */
  music(track: MusicTrack): void {
    this.ensure();
    this.track = track;
    if (!this.ctx || !this.musicGain || !this.noiseBuffer) return;
    if (!(track === 'menu' ? this.prefs.menuMusic : this.prefs.gameMusic)) { this.silenceMusic(); return; }
    if (this.playing?.track === track) return;
    this.playFromPlaylist(track, this.playlistIndices[track]);
  }

  private playFromPlaylist(track: MusicTrack, preferredIndex: number): void {
    if (!this.ctx || !this.musicGain) return;
    const list = PLAYLISTS[track];
    let chosenName: SampleName | null = null;
    let chosenIdx = 0;
    for (let offset = 0; offset < list.length; offset++) {
      const idx = (preferredIndex + offset) % list.length;
      if (sample(list[idx])) {
        chosenName = list[idx];
        chosenIdx = idx;
        break;
      }
    }
    if (!chosenName) {
      this.fadeOutRecorded();
      return;
    }
    const buf = sample(chosenName)!;
    this.playlistIndices[track] = chosenIdx;
    this.fadeOutRecorded();
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const singleTrack = list.length === 1;
    src.loop = singleTrack;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(1, now + CROSSFADE);
    src.connect(gain).connect(this.musicGain);
    const active = { track, sampleName: chosenName, src, gain };
    if (!singleTrack) {
      src.onended = () => {
        if (this.playing !== active) return;
        this.playing = null;
        try { src.disconnect(); gain.disconnect(); } catch { /* ignore */ }
        if (this.track !== track) return;
        if (!(track === 'menu' ? this.prefs.menuMusic : this.prefs.gameMusic)) return;
        this.playFromPlaylist(track, (chosenIdx + 1) % list.length);
      };
    }
    src.start(now);
    this.playing = active;
  }

  /** Start the score for a game screen (defaults to the live RTS `'week'` rotation). */
  startMusic(track: MusicTrack = 'week'): void { this.music(track); }

  stopMusic(): void {
    this.fadeOutRecorded();
    this.track = null;
  }

  private fadeOutRecorded(): void {
    const p = this.playing;
    if (!p || !this.ctx) return;
    const now = this.ctx.currentTime;
    this.playing = null;
    p.gain.gain.cancelScheduledValues(now);
    p.gain.gain.setValueAtTime(Math.max(0.0001, p.gain.gain.value), now);
    p.gain.gain.exponentialRampToValueAtTime(0.0001, now + CROSSFADE);
    p.src.onended = () => { p.src.disconnect(); p.gain.disconnect(); };
    p.src.stop(now + CROSSFADE + 0.05);
  }

  /** A recorded interface cue straight to the effects bus; false if not loaded. */
  private cue(name: SampleName, gain: number): boolean {
    return !!this.sfxGain && playSample(name, this.sfxGain, gain, 0.97 + Math.random() * 0.06);
  }

  private noise(duration: number, filterFreq: number, gainValue: number, type: BiquadFilterType = 'bandpass'): void {
    if (!this.ctx || !this.sfxGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = filterFreq;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(gainValue, now);
    gain.gain.exponentialRampToValueAtTime(0.0005, now + duration);
    src.connect(filter).connect(gain).connect(this.sfxGain);
    src.start(now);
    src.stop(now + duration);
  }

  private tone(freq: number, duration: number, type: OscillatorType = 'sine', gainValue = 0.18): void {
    if (!this.ctx || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(gainValue, now);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + duration);
    osc.connect(gain).connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + duration);
  }

  click(): void {
    this.ensure();
    this.tone(880, 0.05, 'square', 0.06);
  }

  /** A bakelite plaque pressed home: a dull clack with a woody body. */
  plaque(): void {
    this.ensure();
    if (this.cue('ui-click', 0.55)) return;
    this.noise(0.06, 1800, 0.32, 'bandpass');
    this.tone(150, 0.08, 'triangle', 0.12);
  }

  /** The faint tick of a fingertip over a plaque or tab. */
  hover(): void {
    this.ensure();
    this.noise(0.025, 4200, 0.05, 'highpass');
  }

  /** A ledger page turned: a swept rustle of paper. */
  pageTurn(): void {
    this.ensure();
    if (this.cue('ui-page', 0.5)) return;
    if (!this.ctx || !this.sfxGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 0.7;
    filter.frequency.setValueAtTime(900, now);
    filter.frequency.exponentialRampToValueAtTime(4200, now + 0.22);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0005, now);
    gain.gain.exponentialRampToValueAtTime(0.16, now + 0.06);
    gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.3);
    src.connect(filter).connect(gain).connect(this.sfxGain);
    src.start(now, Math.random());
    src.stop(now + 0.32);
  }

  gunshot(): void {
    this.ensure();
    if (this.cue('shot-pistol', 0.6)) return;
    this.noise(0.22, 1400, 0.55, 'lowpass');
    this.tone(90, 0.16, 'square', 0.16);
  }

  cash(): void {
    this.ensure();
    if (this.cue('ui-cash', 0.45)) return;
    this.tone(1046, 0.09, 'triangle', 0.13);
    window.setTimeout(() => this.tone(1568, 0.13, 'triangle', 0.1), 70);
  }

  alert(): void {
    this.ensure();
    this.tone(392, 0.16, 'sawtooth', 0.11);
    window.setTimeout(() => this.tone(311, 0.24, 'sawtooth', 0.1), 150);
  }

  siren(): void {
    this.ensure();
    this.cue('siren', 0.25);
  }

  typewriter(): void {
    this.ensure();
    this.noise(0.04, 2600, 0.22, 'bandpass');
  }
}

export const audio = new AudioEngine();
