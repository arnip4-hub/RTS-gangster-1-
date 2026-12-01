import { audio } from './audio';

/**
 * Recorded sounds and music in
 * public/audio. Music takes priority and failed recordings may be retried.
 * The game never waits on audio.
 */
export type SampleName =
  | 'shot-pistol' | 'shot-shotgun' | 'shot-rifle' | 'shot-tommy' | 'shot-twin' | 'explosion' | 'punch' | 'fall'
  | 'camera-flash' | 'siren' | 'car-speed' | 'car-door' | 'bed-fire' | 'ui-click' | 'ui-page' | 'ui-cash'
  | 'music-planning' | 'music-week' | 'music-menu'
  | 'bed-street' | 'bed-street-sidewalk' | 'bed-street-sidewalk-alt';

const ALL: SampleName[] = [
  'music-menu', 'music-planning', 'music-week',
  'ui-click', 'ui-page', 'ui-cash', 'shot-pistol', 'shot-shotgun', 'shot-rifle', 'shot-tommy', 'shot-twin',
  'explosion', 'punch', 'fall', 'camera-flash', 'siren', 'car-speed', 'car-door', 'bed-fire',
  'bed-street', 'bed-street-sidewalk', 'bed-street-sidewalk-alt',
];

const buffers = new Map<SampleName, AudioBuffer>();
let loading: Promise<void> | null = null;
let retryAfter = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
const RETRY_MS = 5000;

/** Prioritize the score, skip decoded recordings, and retry failed files. */
export function loadSamples(loaded?: (name: SampleName) => void): Promise<void> {
  const bus = audio.bus();
  if (!bus || loading) return loading ?? Promise.resolve();
  if (buffers.size === ALL.length || Date.now() < retryAfter) return Promise.resolve();
  loading = (async () => {
    for (const name of ALL) {
      if (buffers.has(name)) continue;
      try {
        const res = await fetch(`${import.meta.env.BASE_URL}audio/${name}.mp3`, { signal: AbortSignal.timeout(15000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        buffers.set(name, await bus.ctx.decodeAudioData(await res.arrayBuffer()));
      } catch (error) {
        console.warn(`Audio recording unavailable: ${name}`, error);
        continue;
      }
      loaded?.(name);
    }
  })().finally(() => {
    loading = null;
    if (buffers.size === ALL.length) return;
    retryAfter = Date.now() + RETRY_MS;
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      retryAfter = 0;
      void loadSamples(loaded);
    }, RETRY_MS);
  });
  return loading;
}

export function sample(name: SampleName): AudioBuffer | null { return buffers.get(name) ?? null; }

/** Play a loaded sample into `dest`; false if it is not loaded yet. */
export function playSample(name: SampleName, dest: AudioNode, gain = 1, rate = 1): boolean {
  const bus = audio.bus(), buf = buffers.get(name);
  if (!bus || !buf) return false;
  const src = bus.ctx.createBufferSource(); src.buffer = buf; src.playbackRate.value = rate;
  const g = bus.ctx.createGain(); g.gain.value = gain;
  src.connect(g).connect(dest); src.start();
  return true;
}
