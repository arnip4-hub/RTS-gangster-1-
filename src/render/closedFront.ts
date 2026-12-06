import * as THREE from 'three';
import type { TextureOwner } from './textureOwnership';
import { limitTextureSize, readTextureQuality, textureLimit } from './textureQuality';
import { makeHeadlessCanvas } from './textures';
import { mulberry32 } from './util';

let cachedClosedFrontTex: THREE.Texture | null = null;

function getClosedFrontTemplate(): THREE.Texture {
  if (cachedClosedFrontTex) return cachedClosedFrontTex;
  const w = 512, h = 256;
  let canvas: HTMLCanvasElement | { width: number; height: number; data: Uint8Array };
  let ctx: CanvasRenderingContext2D;
  if (typeof document !== 'undefined') {
    const el = document.createElement('canvas');
    el.width = w; el.height = h;
    const c = el.getContext('2d');
    if (c) { canvas = el; ctx = c; }
    else { const hc = makeHeadlessCanvas(w, h); canvas = hc.canvas; ctx = hc.ctx; }
  } else {
    const hc = makeHeadlessCanvas(w, h);
    canvas = hc.canvas;
    ctx = hc.ctx;
  }

  const rng = mulberry32(1931);
  const plank = (x: number, y: number, len: number, thick: number, angle: number, shade: number) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    const r = 104 + shade, g = 76 + shade, b = 48 + Math.round(shade * 0.7);
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(-len / 2, -thick / 2, len, thick);
    // Weathered wood grain streaks
    for (let k = -thick / 2 + 2; k < thick / 2 - 2; k += 3) {
      ctx.fillStyle = k % 6 === 0 ? 'rgba(42,28,15,0.34)' : 'rgba(182,150,108,0.16)';
      ctx.fillRect(-len / 2 + 2, k, len - 4, 1.4);
    }
    ctx.fillStyle = 'rgba(28,18,10,0.6)';
    ctx.fillRect(-len / 2, thick / 2 - 2.5, len, 2.5);
    // Dark iron nail heads at both ends
    ctx.fillStyle = '#1d1b19';
    for (const ex of [-len / 2 + 12, len / 2 - 16]) {
      for (const ey of [-thick / 4, thick / 4 - 2]) {
        ctx.fillRect(ex + (rng() - 0.5) * 2, ey, 4.5, 4.5);
      }
    }
    ctx.restore();
  };

  // Three horizontal rough-sawn planks + crooked X-bracing across the padlocked shopfront
  plank(w / 2, 56, w * 0.96, 30, -0.015, -4);
  plank(w / 2, 132, w * 0.95, 28, 0.012, 4);
  plank(w / 2, 204, w * 0.96, 30, -0.008, 8);
  plank(w / 2, h / 2, w * 1.02, 26, Math.atan2(h * 0.78, w), -8);
  plank(w / 2, h / 2, w * 1.02, 26, -Math.atan2(h * 0.78, w), 6);

  // Crisp 1930s pasted Federal Prohibition padlock notice
  const nx = w * 0.31, ny = h * 0.24, nw = w * 0.38, nh = h * 0.52;
  ctx.fillStyle = '#ede3ca';
  ctx.fillRect(nx, ny, nw, nh);
  ctx.strokeStyle = '#3a3228';
  ctx.lineWidth = 3;
  ctx.strokeRect(nx + 4, ny + 4, nw - 8, nh - 8);
  ctx.fillStyle = '#1f1b17';
  ctx.textAlign = 'center';
  ctx.font = 'bold 22px Georgia, serif';
  ctx.fillText('PADLOCKED', w / 2, ny + 36);
  ctx.font = 'bold 13px Georgia, serif';
  ctx.fillText('BY ORDER OF THE', w / 2, ny + 64);
  ctx.fillText('U.S. PROHIBITION', w / 2, ny + 84);
  ctx.fillText('BUREAU', w / 2, ny + 104);

  let map: THREE.Texture;
  if ('data' in canvas) {
    const dt = new THREE.DataTexture(canvas.data as unknown as BufferSource, canvas.width, canvas.height, THREE.RGBAFormat);
    dt.needsUpdate = true;
    map = dt;
  } else {
    map = new THREE.CanvasTexture(canvas);
  }
  map.colorSpace = THREE.SRGBColorSpace;
  limitTextureSize(map, textureLimit(readTextureQuality()));
  cachedClosedFrontTex = map;
  return map;
}

/**
 * A shopfront the FBI / Prohibition Bureau has padlocked: weathered wood-grain
 * planks nailed across the ground floor and a crisp pasted 1930s Federal notice.
 */
export function closedFrontMaterial(owner?: TextureOwner): THREE.MeshStandardMaterial {
  const template = getClosedFrontTemplate();
  const map = owner ? owner.clone(template) : template.clone();
  return new THREE.MeshStandardMaterial({
    map,
    transparent: true,
    alphaTest: 0.1,
    roughness: 0.9,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
}
