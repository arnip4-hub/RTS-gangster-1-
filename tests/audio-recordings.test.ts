import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ starts: [] as string[], available: false, decoded: [] as string[] }));
vi.mock('../src/audio/samples', () => ({
  loadSamples: vi.fn(async () => {}),
  sample: (name: string) => state.available ? { name } : null,
  playSample: () => false,
}));
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); state.starts.length = 0; state.available = false; });

describe('recorded score', () => {
  it('stays silent without a recording and starts the requested loop once available', async () => {
    const param = () => ({ value: 1, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(), cancelScheduledValues: vi.fn() });
    const gain = () => ({ gain: param(), connect: vi.fn(), disconnect: vi.fn() });
    class FakeContext {
      state = 'running'; currentTime = 0; sampleRate = 100; destination = {};
      createGain = gain;
      createBuffer = () => ({ getChannelData: () => new Float32Array(200) });
      createOscillator = () => { throw new Error('Synthetic music must not play'); };
      createBufferSource = () => {
        const source = { buffer: { name: '' }, loop: false, connect: () => ({ connect: vi.fn() }),
          disconnect: vi.fn(), stop: vi.fn(), start: () => { expect(source.loop).toBe(true); state.starts.push(source.buffer.name); } };
        return source;
      };
    }
    vi.stubGlobal('window', { AudioContext: FakeContext });
    const { audio } = await import('../src/audio/audio');
    audio.music('week');
    expect(state.starts).toEqual([]);
    state.available = true;
    audio.music('week');
    audio.music('week');
    expect(state.starts).toEqual(['music-week']);
    audio.music('planning');
    expect(state.starts).toEqual(['music-week', 'music-planning']);
    audio.setMusicPlaces({ gameMusic: false });
    audio.music('week');
    expect(state.starts).toHaveLength(2);
    audio.setMusicPlaces({ gameMusic: true });
    expect(state.starts).toEqual(['music-week', 'music-planning', 'music-week']);
  });
});
