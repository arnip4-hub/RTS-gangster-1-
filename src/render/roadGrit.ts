/** Tileable procedural road grit shared by all city drawing modes. */
/** A small tileable grit pattern used to break up the roadway. */
export function makeGritTile(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  const size = 512;
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  let seed = 12345;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const wrappedRect = (x: number, y: number, w: number, h: number) => {
    const xs = x + w > size ? [0, -size] : [0];
    const ys = y + h > size ? [0, -size] : [0];
    for (const ox of xs) for (const oy of ys) ctx.fillRect(x + ox, y + oy, w, h);
  };
  ctx.fillStyle = '#484947';
  ctx.fillRect(0, 0, size, size);
  // Dense, directionless mineral aggregate. Every edge grain is repeated on
  // the opposite edge, so the 24 m texture has no visible tile boundary.
  for (let i = 0; i < 22000; i++) {
    const light = rnd() > .52;
    const neutral = light ? 128 + Math.floor(rnd() * 55) : 24 + Math.floor(rnd() * 42);
    ctx.fillStyle = `rgba(${neutral},${neutral + (light ? 1 : 0)},${neutral},${.06 + rnd() * .16})`;
    const grain = .45 + rnd() * 1.25;
    wrappedRect(rnd() * size, rnd() * size, grain, grain);
  }
  // Very soft neutral mottling, also wrapped in both axes. No brown stains or
  // directional brush marks are introduced here.
  for (let i = 0; i < 30; i++) {
    const x = rnd() * size, y = rnd() * size, radius = 22 + rnd() * 68;
    for (const ox of [-size, 0, size]) for (const oy of [-size, 0, size]) {
      const g = ctx.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, radius);
      const shade = rnd() > .5 ? 188 : 18;
      g.addColorStop(0, `rgba(${shade},${shade},${shade},0.035)`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(x + ox - radius, y + oy - radius, radius * 2, radius * 2);
    }
  }
  return c;
}
