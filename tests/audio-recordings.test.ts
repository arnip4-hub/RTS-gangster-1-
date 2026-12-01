import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ starts: [] as string[], available: false, decoded: [] as string[] }));
vi.mock('../src/audio/samples', () => ({
  loadSamples: vi.fn(async () => {}),
  sample: (name: string) => state.available ? { name } : null,
  playSample: () => false,
}));
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); state.starts.length = 0; state.available = false; });

describe('recorded score', () => {
  it('stays silent without a recording, loops single-track menu score, and rotates through the week jazz playlist', async () => {
    const param = () => ({ value: 1, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(), cancelScheduledValues: vi.fn() });
    const gain = () => ({ gain: param(), connect: vi.fn(), disconnect: vi.fn() });
    const activeSources: { buffer: { name: string }; loop: boolean; onended?: () => void }[] = [];
    class FakeContext {
      state = 'running'; currentTime = 0; sampleRate = 100; destination = {};
      createGain = gain;
      createBuffer = () => ({ getChannelData: () => new Float32Array(200) });
      createOscillator = () => { throw new Error('Synthetic music must not play'); };
      createBufferSource = () => {
        const source = {
          buffer: { name: '' },
          loop: false,
          onended: undefined as (() => void) | undefined,
          connect: () => ({ connect: vi.fn() }),
          disconnect: vi.fn(),
          stop: vi.fn(),
          start: () => {
            state.starts.push(source.buffer.name);
            activeSources.push(source);
          },
        };
        return source;
      };
    }
    vi.stubGlobal('window', { AudioContext: FakeContext });
    const { audio } = await import('../src/audio/audio');

    audio.music('week');
    expect(state.starts).toEqual([]);

    state.available = true;
    audio.music('menu');
    expect(state.starts).toEqual(['music-menu']);
    expect(activeSources.at(-1)?.loop).toBe(true);

    audio.music('week');
    audio.music('week');
    expect(state.starts).toEqual(['music-menu', 'music-week']);
    expect(activeSources.at(-1)?.loop).toBe(false);

    // Advance naturally through the full 5-track noir jazz playlist and wrap around.
    activeSources.at(-1)?.onended?.();
    activeSources.at(-1)?.onended?.();
    activeSources.at(-1)?.onended?.();
    activeSources.at(-1)?.onended?.();
    activeSources.at(-1)?.onended?.();
    expect(state.starts.slice(1)).toEqual([
      'music-week',
      'bed-street',
      'music-planning',
      'bed-street-sidewalk',
      'bed-street-sidewalk-alt',
      'music-week',
    ]);

    const countBeforeMute = state.starts.length;
    audio.setMusicPlaces({ gameMusic: false });
    audio.music('week');
    expect(state.starts).toHaveLength(countBeforeMute);
    audio.setMusicPlaces({ gameMusic: true });
    expect(state.starts.at(-1)).toBe('music-week');
  });
});
