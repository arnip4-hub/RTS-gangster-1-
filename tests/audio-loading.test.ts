import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../src/audio/audio', () => ({
  audio: { bus: () => ({ ctx: { decodeAudioData: async (data: ArrayBuffer) => data } }) },
}));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules(); });

it('prioritizes music and retries failed files without reloading successful recordings', async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const requested: string[] = [];
  const fetcher = vi.fn(async (url: string) => {
    const name = url.split('/').pop()!;
    requested.push(name);
    if (name === 'music-menu.mp3' && requested.filter(n => n === name).length === 1) {
      return { ok: false, status: 503 };
    }
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
  });
  vi.stubGlobal('fetch', fetcher);
  const { loadSamples, sample } = await import('../src/audio/samples');
  const loaded = vi.fn();
  await loadSamples(loaded);
  expect(requested.slice(0, 3)).toEqual(['music-menu.mp3', 'music-planning.mp3', 'music-week.mp3']);
  expect(requested).not.toContain('horn.mp3');
  expect(sample('music-menu')).toBeNull();
  expect(sample('music-week')).not.toBeNull();
  const previousCount = requested.length;
  await vi.advanceTimersByTimeAsync(5000);
  expect(sample('music-menu')).not.toBeNull();
  expect(requested.slice(previousCount)).toEqual(['music-menu.mp3']);
  expect(loaded).toHaveBeenCalledWith('music-menu');
});
