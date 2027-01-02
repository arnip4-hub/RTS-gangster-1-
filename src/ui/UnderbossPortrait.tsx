import { useEffect, useRef, useState } from 'react';
import { audio } from '../audio/audio';

type Face = 'neutral' | 'smile' | 'talk';

const BASE = import.meta.env.BASE_URL;
const FACES: Record<Face, string> = {
  neutral: `${BASE}art/portraits/underboss/neutral.webp`,
  smile: `${BASE}art/portraits/underboss/smile.webp`,
  talk: `${BASE}art/portraits/underboss/talk.webp`,
};

const buffers = new Map<string, Promise<AudioBuffer | null>>();
function loadLine(ctx: AudioContext, name: string): Promise<AudioBuffer | null> {
  let hit = buffers.get(name);
  if (!hit) {
    hit = fetch(`${BASE}audio/voice/${name}.wav`)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
      .then((data) => ctx.decodeAudioData(data))
      .catch(() => null);
    buffers.set(name, hit);
  }
  return hit;
}

/** Remembers which lines the underboss already delivered this session. */
const spoken = new Set<string>();

/**
 * The underboss's painted bust. He smiles, and when a voice line plays his
 * mouth follows the loudness of the recording (three painted frames).
 */
export function UnderbossPortrait({ line, size = 'sm' }: { line: string | null; size?: 'sm' | 'lg' }) {
  const [face, setFace] = useState<Face>('smile');
  const [muted, setMuted] = useState(false);
  const stopRef = useRef<(() => void) | null>(null);

  const play = (name: string) => {
    stopRef.current?.();
    audio.ensure();
    const bus = audio.bus();
    if (!bus) return;
    const { ctx, out } = bus;
    let cancelled = false;
    let raf = 0;
    let source: AudioBufferSourceNode | null = null;
    stopRef.current = () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      try { source?.stop(); } catch { /* already ended */ }
      setFace('smile');
    };
    void loadLine(ctx, name).then((buf) => {
      if (!buf || cancelled) return;
      source = ctx.createBufferSource();
      source.buffer = buf;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      analyser.connect(out);
      const samples = new Float32Array(analyser.fftSize);
      let open = false;
      const step = () => {
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const s of samples) sum += s * s;
        const rms = Math.sqrt(sum / samples.length);
        // Hysteresis keeps the jaw from flickering on every sample window.
        open = open ? rms > 0.025 : rms > 0.05;
        setFace(open ? 'talk' : 'neutral');
        raf = requestAnimationFrame(step);
      };
      source.onended = () => {
        cancelAnimationFrame(raf);
        if (!cancelled) setFace('smile');
      };
      source.start();
      step();
    });
  };

  useEffect(() => {
    if (!line || muted || spoken.has(line)) return;
    spoken.add(line);
    // A short beat so the card is on screen before he speaks.
    const t = window.setTimeout(() => play(line), 350);
    return () => window.clearTimeout(t);
  }, [line, muted]);

  useEffect(() => () => stopRef.current?.(), []);

  return (
    <div className={`underboss-portrait face-${face}${size === 'lg' ? ' lg' : ''}`}>
      {(Object.keys(FACES) as Face[]).map((f) => (
        <img key={f} src={FACES[f]} alt={f === 'neutral' ? 'Your underboss' : ''} aria-hidden={f !== 'neutral'}
          className={f === face ? 'on' : ''} draggable={false} />
      ))}
      <div className="underboss-controls">
        <button className="btn sm" title="Hear it again" aria-label="Replay the underboss"
          disabled={!line || muted} onClick={() => line && play(line)}>▶</button>
        <button className="btn sm" title={muted ? 'Let him talk' : 'Quiet'} aria-pressed={muted}
          aria-label={muted ? 'Unmute the underboss' : 'Mute the underboss'}
          onClick={() => { if (!muted) stopRef.current?.(); setMuted(!muted); }}>{muted ? '🔇' : '🔊'}</button>
      </div>
    </div>
  );
}
