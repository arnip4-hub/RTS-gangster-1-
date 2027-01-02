/**
 * 1930s Prohibition-Era Metropolis Texture Library (Chicago / New York).
 * Builds 20 distinct period facade sets (albedo + night emissive + bump + roughness),
 * 1930s storefronts (mahogany/brass bulkheads, prism transoms, Vitrolite Deco glass),
 * rolled tar-and-gravel roofs with copper flashing, illuminated vertical blade signs,
 * fascia sign atlases, flagstone pavements, and cracked brick/timber ruin rubble.
 */

import * as THREE from 'three';
import { BUILDING_TYPES } from '../sim/data/buildings';
import { limitTextureSize, readTextureQuality, textureLimit } from './textureQuality';
import { TILE_BAYS, TILE_STOREYS, mulberry32 } from './util';

interface HeadlessSurface {
  width: number;
  height: number;
  data: Uint8Array;
}

function parseCssRgb(style: unknown): [number, number, number, number] {
  if (typeof style !== 'string') return [128, 128, 128, 255];
  const s = style.trim();
  if (s === 'transparent') return [0, 0, 0, 0];
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      return [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16),
        255,
      ];
    }
    if (hex.length >= 6) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
        255,
      ];
    }
  }
  const m = s.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/);
  if (m) {
    return [
      Math.max(0, Math.min(255, Math.round(Number(m[1])))),
      Math.max(0, Math.min(255, Math.round(Number(m[2])))),
      Math.max(0, Math.min(255, Math.round(Number(m[3])))),
      m[4] != null ? Math.max(0, Math.min(255, Math.round(Number(m[4]) * 255))) : 255,
    ];
  }
  return [128, 128, 128, 255];
}

/** Headless RGBA rasterizer used only when `document` is absent in pure Node tests. */
export function makeHeadlessCanvas(w: number, h: number): { canvas: HeadlessSurface; ctx: CanvasRenderingContext2D } {
  const data = new Uint8Array(w * h * 4);
  let tx = 0, ty = 0, globalAlpha = 1;
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  const stack: Array<{ tx: number; ty: number; alpha: number; fill: unknown; stroke: unknown; lw: number }> = [];
  let pathBox: { x0: number; y0: number; x1: number; y1: number } | null = null;
  const expandPath = (x: number, y: number) => {
    const px = x + tx, py = y + ty;
    if (!pathBox) pathBox = { x0: px, y0: py, x1: px, y1: py };
    else {
      pathBox.x0 = Math.min(pathBox.x0, px);
      pathBox.y0 = Math.min(pathBox.y0, py);
      pathBox.x1 = Math.max(pathBox.x1, px);
      pathBox.y1 = Math.max(pathBox.y1, py);
    }
  };
  const blendRect = (rx: number, ry: number, rw: number, rh: number, style: unknown) => {
    const [r, g, b, sa] = parseCssRgb(style && typeof style === 'object' && 'c0' in style ? (style as { c0: string }).c0 : style);
    const a = (sa / 255) * globalAlpha;
    if (a <= 0) return;
    const x0 = Math.max(0, Math.floor(rx)), y0 = Math.max(0, Math.floor(ry));
    const x1 = Math.min(w, Math.ceil(rx + rw)), y1 = Math.min(h, Math.ceil(ry + rh));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const idx = (y * w + x) * 4;
        const inv = 1 - a;
        data[idx] = Math.round(data[idx] * inv + r * a);
        data[idx + 1] = Math.round(data[idx + 1] * inv + g * a);
        data[idx + 2] = Math.round(data[idx + 2] * inv + b * a);
        data[idx + 3] = Math.max(data[idx + 3], Math.round(a * 255));
      }
    }
  };
  const makeGrad = () => {
    const grad = {
      c0: '#808080',
      addColorStop(offset: number, color: string) {
        if (offset <= 0.5) grad.c0 = color;
      },
    };
    return grad;
  };
  const ctx = {
    get fillStyle() { return fillStyle as string; },
    set fillStyle(v: unknown) { fillStyle = v; },
    get strokeStyle() { return strokeStyle as string; },
    set strokeStyle(v: unknown) { strokeStyle = v; },
    get globalAlpha() { return globalAlpha; },
    set globalAlpha(v: number) { globalAlpha = Math.max(0, Math.min(1, v)); },
    get lineWidth() { return lineWidth; },
    set lineWidth(v: number) { lineWidth = v; },
    font: '12px serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineJoin: 'miter',
    lineCap: 'butt',
    imageSmoothingQuality: 'high',
    save() { stack.push({ tx, ty, alpha: globalAlpha, fill: fillStyle, stroke: strokeStyle, lw: lineWidth }); },
    restore() {
      const s = stack.pop();
      if (s) { tx = s.tx; ty = s.ty; globalAlpha = s.alpha; fillStyle = s.fill; strokeStyle = s.stroke; lineWidth = s.lw; }
    },
    translate(dx: number, dy: number) { tx += dx; ty += dy; },
    rotate() {},
    scale() {},
    clip() {},
    clearRect(x: number, y: number, rw: number, rh: number) {
      const x0 = Math.max(0, Math.floor(x + tx)), y0 = Math.max(0, Math.floor(y + ty));
      const x1 = Math.min(w, Math.ceil(x + tx + rw)), y1 = Math.min(h, Math.ceil(y + ty + rh));
      for (let py = y0; py < y1; py++) for (let px = x0; px < x1; px++) {
        const idx = (py * w + px) * 4;
        data[idx] = data[idx + 1] = data[idx + 2] = data[idx + 3] = 0;
      }
    },
    fillRect(x: number, y: number, rw: number, rh: number) { blendRect(x + tx, y + ty, rw, rh, fillStyle); },
    strokeRect(x: number, y: number, rw: number, rh: number) {
      blendRect(x + tx, y + ty, rw, lineWidth, strokeStyle);
      blendRect(x + tx, y + ty + rh - lineWidth, rw, lineWidth, strokeStyle);
      blendRect(x + tx, y + ty, lineWidth, rh, strokeStyle);
      blendRect(x + tx + rw - lineWidth, y + ty, lineWidth, rh, strokeStyle);
    },
    beginPath() { pathBox = null; },
    closePath() {},
    moveTo(x: number, y: number) { expandPath(x, y); },
    lineTo(x: number, y: number) { expandPath(x, y); },
    quadraticCurveTo(cx: number, cy: number, x: number, y: number) { expandPath(cx, cy); expandPath(x, y); },
    arc(x: number, y: number, r: number) { expandPath(x - r, y - r); expandPath(x + r, y + r); },
    rect(x: number, y: number, rw: number, rh: number) { expandPath(x, y); expandPath(x + rw, y + rh); },
    fill() { if (pathBox) blendRect(pathBox.x0, pathBox.y0, Math.max(1, pathBox.x1 - pathBox.x0), Math.max(1, pathBox.y1 - pathBox.y0), fillStyle); },
    stroke() { if (pathBox) blendRect(pathBox.x0, pathBox.y0, Math.max(1, pathBox.x1 - pathBox.x0 + lineWidth), Math.max(1, pathBox.y1 - pathBox.y0 + lineWidth), strokeStyle); },
    fillText(text: string, x: number, y: number) { blendRect(x + tx - text.length * 3, y + ty - 6, text.length * 6, 12, fillStyle); },
    measureText(text: string) { return { width: text.length * 9 } as TextMetrics; },
    createLinearGradient() { return makeGrad() as unknown as CanvasGradient; },
    createRadialGradient() { return makeGrad() as unknown as CanvasGradient; },
    drawImage() {},
  } as unknown as CanvasRenderingContext2D;
  return { canvas: { width: w, height: h, data }, ctx };
}

function makeCanvas(w: number, h: number): { canvas: HTMLCanvasElement | HeadlessSurface; ctx: CanvasRenderingContext2D } {
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (ctx) return { canvas, ctx };
  }
  return makeHeadlessCanvas(w, h);
}

function texture(
  canvas: HTMLCanvasElement | HeadlessSurface,
  repeat = true,
  srgb = true,
  maxLimit: number | null = textureLimit(readTextureQuality()),
): THREE.Texture {
  let t: THREE.Texture;
  if ('data' in canvas) {
    const dt = new THREE.DataTexture(canvas.data as unknown as BufferSource, canvas.width, canvas.height, THREE.RGBAFormat);
    dt.needsUpdate = true;
    t = dt;
  } else {
    t = new THREE.CanvasTexture(canvas);
  }
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 8;
  if (repeat) {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
  } else {
    t.wrapS = THREE.ClampToEdgeWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
  }
  limitTextureSize(t, maxLimit);
  return t;
}

// ------------------------------------------------------------------ 20 1930s Facades

export interface FacadePalette {
  name: string;
  kind: 'brick' | 'stone' | 'stucco';
  wall: string;
  wallDark: string;
  joint: string;
  trim: string;
  sill: string;
  reveal: string;
  style?:
    | 'clapboard'
    | 'castIron'
    | 'decoTerraCotta'
    | 'decoLimestone'
    | 'tapestryBrick'
    | 'steelSash'
    | 'beauxArts'
    | 'ghostSign';
}

/** 20 authentic 1930s Chicago / New York masonry, terra-cotta, cast-iron & ghost-sign palettes. */
export const FACADE_PALETTES: FacadePalette[] = [
  // 0..5: Core brick, limestone, stucco & church lancet stone
  {
    name: 'redBrick',
    kind: 'brick',
    wall: '#8e4c39',
    wallDark: '#6b3527',
    joint: '#b9a68e',
    trim: '#d9ccb2',
    sill: '#cbbda0',
    reveal: '#3a2a24',
  },
  {
    name: 'brownBrick',
    kind: 'brick',
    wall: '#6f5240',
    wallDark: '#513a2c',
    joint: '#a2907a',
    trim: '#c4b79c',
    sill: '#b6a88c',
    reveal: '#31251f',
  },
  {
    name: 'buffBrick',
    kind: 'brick',
    wall: '#b2924f',
    wallDark: '#8e7139',
    joint: '#d6c8a4',
    trim: '#e5dabb',
    sill: '#d2c5a2',
    reveal: '#3c3223',
  },
  {
    name: 'limestone',
    kind: 'stone',
    wall: '#a2967f',
    wallDark: '#877c67',
    joint: '#7a715e',
    trim: '#bfb49b',
    sill: '#b2a78e',
    reveal: '#4a4536',
  },
  {
    name: 'stucco',
    kind: 'stucco',
    wall: '#a89a83',
    wallDark: '#8a7c66',
    joint: '#988a74',
    trim: '#cfc4ac',
    sill: '#c0b59c',
    reveal: '#3a332a',
  },
  {
    name: 'church',
    kind: 'stone',
    wall: '#8c887f',
    wallDark: '#646058',
    joint: '#4d4a44',
    trim: '#bab4a6',
    sill: '#a6a092',
    reveal: '#262421',
  },
  // 6..11: Rebuilt non-mossy, distinct 1930s urban facades
  {
    name: 'darkGranite',
    kind: 'stone',
    wall: '#525150',
    wallDark: '#383736',
    joint: '#6e6c68',
    trim: '#8d8982',
    sill: '#7d7972',
    reveal: '#232221',
  },
  {
    name: 'terracottaDeco',
    kind: 'stone',
    wall: '#9e886b',
    wallDark: '#826d54',
    joint: '#746049',
    trim: '#b8a386',
    sill: '#a99376',
    reveal: '#3d352a',
    style: 'decoTerraCotta',
  },
  {
    name: 'sootedBrick',
    kind: 'brick',
    wall: '#684438',
    wallDark: '#432922',
    joint: '#8e7868',
    trim: '#a89482',
    sill: '#968270',
    reveal: '#251915',
  },
  {
    name: 'paintedClapboard',
    kind: 'stucco',
    wall: '#cbbda2',
    wallDark: '#a6967a',
    joint: '#8e7f66',
    trim: '#e6dcc8',
    sill: '#d8ccb4',
    reveal: '#463d30',
    style: 'clapboard',
  },
  {
    name: 'glazedBrick',
    kind: 'brick',
    wall: '#9a6b43',
    wallDark: '#7a5231',
    joint: '#8e7459',
    trim: '#b69878',
    sill: '#a48566',
    reveal: '#4a3828',
  },
  {
    name: 'castIronLoft',
    kind: 'stone',
    wall: '#3d413f',
    wallDark: '#272a29',
    joint: '#565b58',
    trim: '#6e736e',
    sill: '#5d625e',
    reveal: '#1b1d1c',
    style: 'castIron',
  },
  // 12..19: 8 New 1930s American Metropolis Facade Sets
  {
    name: 'chicagoCommonBrick',
    kind: 'brick',
    wall: '#9f6347',
    wallDark: '#7a4731',
    joint: '#c5b49b',
    trim: '#dfd3bc',
    sill: '#cfc1a6',
    reveal: '#39261d',
  },
  {
    name: 'brownstoneRow',
    kind: 'stone',
    wall: '#69473b',
    wallDark: '#4c3128',
    joint: '#55392f',
    trim: '#876253',
    sill: '#7b584a',
    reveal: '#2a1b16',
  },
  {
    name: 'artDecoLimestone',
    kind: 'stone',
    wall: '#a49880',
    wallDark: '#887d67',
    joint: '#756b58',
    trim: '#bfb49c',
    sill: '#b1a68e',
    reveal: '#3f3a30',
    style: 'decoLimestone',
  },
  {
    name: 'tapestryBrick',
    kind: 'brick',
    wall: '#854234',
    wallDark: '#5b2b24',
    joint: '#c3b298',
    trim: '#ded3bb',
    sill: '#cfc2a6',
    reveal: '#34201c',
    style: 'tapestryBrick',
  },
  {
    name: 'creamTerraCotta',
    kind: 'stone',
    wall: '#a8744c',
    wallDark: '#885b3a',
    joint: '#7c5538',
    trim: '#c49670',
    sill: '#b3845e',
    reveal: '#423124',
    style: 'decoTerraCotta',
  },
  {
    name: 'industrialSteelSash',
    kind: 'brick',
    wall: '#6e4538',
    wallDark: '#4b2c23',
    joint: '#998574',
    trim: '#b6a693',
    sill: '#9e8e7c',
    reveal: '#241a16',
    style: 'steelSash',
  },
  {
    name: 'beauxArtsAshlar',
    kind: 'stone',
    wall: '#9e937d',
    wallDark: '#827864',
    joint: '#6e6654',
    trim: '#b8ad96',
    sill: '#aaa08a',
    reveal: '#3e3a30',
    style: 'beauxArts',
  },
  {
    name: 'ghostSignBrick',
    kind: 'brick',
    wall: '#824938',
    wallDark: '#5d3125',
    joint: '#ad9a83',
    trim: '#cabba2',
    sill: '#bba98f',
    reveal: '#32221c',
    style: 'ghostSign',
  },
];

const FACADE_TILE = 512;

/** Mix two #rrggbb colours; t=0 gives a, t=1 gives b. */
function mixHex(a: string, b: string, t: number): string {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const r = Math.round(((pa >> 16) & 255) * (1 - t) + ((pb >> 16) & 255) * t);
  const g = Math.round(((pa >> 8) & 255) * (1 - t) + ((pb >> 8) & 255) * t);
  const bl = Math.round((pa & 255) * (1 - t) + (pb & 255) * t);
  return `rgb(${r},${g},${bl})`;
}

function paintBrick(
  ctx: CanvasRenderingContext2D,
  bumpCtx: CanvasRenderingContext2D,
  pal: FacadePalette,
  rng: () => number,
  w: number,
  h: number,
) {
  ctx.fillStyle = pal.joint;
  ctx.fillRect(0, 0, w, h);
  bumpCtx.fillStyle = '#585858';
  bumpCtx.fillRect(0, 0, w, h);

  const course = 6.4;
  const brick = 22;
  const tapestry = pal.style === 'tapestryBrick';
  for (let y = 0, row = 0; y < h; y += course, row++) {
    const off = (row % 2) * (brick / 2);
    for (let x = -brick, col = 0; x < w + brick; x += brick, col++) {
      let shade = 0.84 + rng() * 0.32;
      if (tapestry && (row + col) % 5 === 0) shade = 0.35 + rng() * 0.2;
      ctx.fillStyle = mixHex(pal.wallDark, pal.wall, Math.max(0, Math.min(1, shade - 0.25)));
      ctx.fillRect(x + off + 0.7, y + 0.7, brick - 1.4, course - 1.4);
      const bVal = Math.round(168 + rng() * 52);
      bumpCtx.fillStyle = `rgb(${bVal},${bVal},${bVal})`;
      bumpCtx.fillRect(x + off + 0.8, y + 0.8, brick - 1.6, course - 1.6);
    }
  }
  // Coal-smoke raking & weathering (strictly warm/neutral charcoal — zero green moss).
  ctx.globalAlpha = 0.11;
  for (let i = 0; i < 80; i++) {
    const x = rng() * w;
    const y = rng() * h;
    const r = 20 + rng() * 88;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, i % 3 === 0 ? '#141110' : '#f4eee2');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  ctx.globalAlpha = 1;
}

function paintStone(
  ctx: CanvasRenderingContext2D,
  bumpCtx: CanvasRenderingContext2D,
  pal: FacadePalette,
  rng: () => number,
  w: number,
  h: number,
) {
  ctx.fillStyle = pal.wall;
  ctx.fillRect(0, 0, w, h);
  bumpCtx.fillStyle = '#bcbcbc';
  bumpCtx.fillRect(0, 0, w, h);

  if (pal.style === 'castIron') {
    // 1930s SoHo / Chicago Loop cast-iron bay facade: fluted pilasters & riveted spandrels
    const bayW = w / TILE_BAYS;
    const cellH = h / TILE_STOREYS;
    for (let c = 0; c < TILE_BAYS; c++) {
      const bx = c * bayW;
      ctx.fillStyle = pal.wallDark;
      ctx.fillRect(bx, 0, 16, h);
      ctx.fillRect(bx + bayW - 16, 0, 16, h);
      ctx.fillStyle = pal.trim;
      ctx.fillRect(bx + 4, 0, 4, h);
      ctx.fillRect(bx + bayW - 8, 0, 4, h);
      bumpCtx.fillStyle = '#f0f0f0';
      bumpCtx.fillRect(bx + 2, 0, 12, h);
      bumpCtx.fillRect(bx + bayW - 14, 0, 12, h);
      for (let r = 0; r < TILE_STOREYS; r++) {
        const sy = r * cellH;
        ctx.fillStyle = mixHex(pal.wallDark, pal.trim, 0.45);
        ctx.fillRect(bx + 16, sy + cellH - 26, bayW - 32, 24);
        ctx.strokeStyle = pal.trim;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(bx + 20, sy + cellH - 22, bayW - 40, 16);
      }
    }
    return;
  }

  const course = pal.style === 'beauxArts' ? 22 : 26;
  const block = pal.style === 'beauxArts' ? 68 : 74;
  for (let y = 0, row = 0; y < h; y += course, row++) {
    const off = (row % 2) * (block / 2);
    for (let x = -block; x < w + block; x += block) {
      ctx.fillStyle = mixHex(pal.wallDark, pal.wall, 0.35 + rng() * 0.65);
      ctx.fillRect(x + off + 1, y + 1, block - 2, course - 2);
      const bv = Math.round(186 + rng() * 44);
      bumpCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bumpCtx.fillRect(x + off + 1.5, y + 1.5, block - 3, course - 3);
    }
    ctx.strokeStyle = pal.joint;
    ctx.globalAlpha = pal.style === 'beauxArts' ? 0.68 : 0.5;
    ctx.lineWidth = pal.style === 'beauxArts' ? 2.0 : 1.4;
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(w, y + 0.5);
    ctx.stroke();
    ctx.globalAlpha = 1;
    bumpCtx.fillStyle = '#525252';
    bumpCtx.fillRect(0, y, w, 2);
  }

  if (pal.style === 'decoLimestone' || pal.style === 'decoTerraCotta') {
    const bayW = w / TILE_BAYS;
    for (let c = 0; c < TILE_BAYS; c++) {
      const px = c * bayW;
      ctx.fillStyle = pal.trim;
      ctx.fillRect(px + 2, 0, 10, h);
      ctx.fillRect(px + bayW - 12, 0, 10, h);
      ctx.fillStyle = pal.wallDark;
      ctx.fillRect(px + 12, 0, 2, h);
      bumpCtx.fillStyle = '#f2f2f2';
      bumpCtx.fillRect(px + 2, 0, 10, h);
      bumpCtx.fillRect(px + bayW - 12, 0, 10, h);
    }
  }
}

function paintStuccoOrClapboard(
  ctx: CanvasRenderingContext2D,
  bumpCtx: CanvasRenderingContext2D,
  pal: FacadePalette,
  rng: () => number,
  w: number,
  h: number,
) {
  ctx.fillStyle = pal.wall;
  ctx.fillRect(0, 0, w, h);
  bumpCtx.fillStyle = '#b0b0b0';
  bumpCtx.fillRect(0, 0, w, h);

  if (pal.style === 'clapboard') {
    const boardH = 9;
    for (let y = 0, row = 0; y < h; y += boardH, row++) {
      ctx.fillStyle = mixHex(pal.wallDark, pal.wall, 0.45 + (row % 3) * 0.18 + rng() * 0.18);
      ctx.fillRect(0, y, w, boardH - 1.5);
      ctx.fillStyle = 'rgba(28,22,16,0.34)';
      ctx.fillRect(0, y + boardH - 1.5, w, 1.5);
      bumpCtx.fillStyle = '#dcdcdc';
      bumpCtx.fillRect(0, y, w, boardH - 2);
      bumpCtx.fillStyle = '#555555';
      bumpCtx.fillRect(0, y + boardH - 2, w, 2);
    }
    ctx.fillStyle = pal.trim;
    ctx.fillRect(0, 0, 10, h);
    ctx.fillRect(w - 10, 0, 10, h);
    return;
  }

  ctx.globalAlpha = 0.055;
  for (let i = 0; i < 2400; i++) {
    ctx.fillStyle = rng() > 0.5 ? '#ffffff' : '#000000';
    const s = 1 + rng() * 3;
    ctx.fillRect(rng() * w, rng() * h, s, s);
  }
  ctx.globalAlpha = 0.12;
  for (let i = 0; i < 22; i++) {
    ctx.fillStyle = '#2b241c';
    ctx.fillRect(rng() * w, 0, 2 + rng() * 6, h);
  }
  ctx.globalAlpha = 1;
}

function paintGhostSignOverlay(ctx: CanvasRenderingContext2D, w: number, _h: number, seed: number) {
  const ads = [
    ['COAL & ICE', 'PROMPT DELIVERY'],
    ['CIGARS 5¢', 'HAVANA LEAF'],
    ['HOTEL', 'ROOMS $1 UP'],
    ['TAILORING', 'SUITS PRESSED'],
    ['DRUGS & SODA', 'PRESCRIPTIONS'],
  ];
  const [topLine, subLine] = ads[seed % ads.length];
  ctx.save();
  ctx.globalAlpha = 0.30;
  ctx.fillStyle = '#ebe1c8';
  ctx.fillRect(26, 20, w - 52, 92);
  ctx.strokeStyle = '#261f1b';
  ctx.lineWidth = 4;
  ctx.strokeRect(32, 26, w - 64, 80);
  ctx.fillStyle = '#241d18';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 38px Georgia, "Times New Roman", serif';
  ctx.fillText(topLine, w / 2, 54);
  ctx.font = 'bold 20px Georgia, "Times New Roman", serif';
  ctx.fillText(subLine, w / 2, 86);
  ctx.restore();
}

interface WindowCell {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FacadeTextureSet {
  map: THREE.Texture;
  lights: THREE.Texture;
  bump: THREE.Texture;
  roughness: THREE.Texture;
  palette: FacadePalette;
}

function makeFacade(pal: FacadePalette, seed: number): Omit<FacadeTextureSet, 'palette'> {
  const S = FACADE_TILE;
  const { canvas, ctx } = makeCanvas(S, S);
  const lit = makeCanvas(S, S);
  const bump = makeCanvas(S, S);
  const rough = makeCanvas(S, S);
  const rng = mulberry32(seed);

  if (pal.kind === 'brick') paintBrick(ctx, bump.ctx, pal, rng, S, S);
  else if (pal.kind === 'stone') paintStone(ctx, bump.ctx, pal, rng, S, S);
  else paintStuccoOrClapboard(ctx, bump.ctx, pal, rng, S, S);

  if (pal.style === 'ghostSign') paintGhostSignOverlay(ctx, S, S, seed);

  lit.ctx.fillStyle = '#000000';
  lit.ctx.fillRect(0, 0, S, S);

  const wallRough = pal.style === 'decoTerraCotta' || pal.name === 'glazedBrick' ? '#b8b8b8' : '#e4e4e4';
  rough.ctx.fillStyle = wallRough;
  rough.ctx.fillRect(0, 0, S, S);

  const cellW = S / TILE_BAYS;
  const cellH = S / TILE_STOREYS;
  const arched = pal.kind === 'stone' && !pal.style && rng() > 0.55;
  const steelSash = pal.style === 'steelSash';
  const castIron = pal.style === 'castIron';

  for (let r = 1; r < TILE_STOREYS; r++) {
    ctx.fillStyle = pal.trim;
    ctx.globalAlpha = 0.34;
    ctx.fillRect(0, r * cellH - 3, S, 3);
    ctx.globalAlpha = 0.2;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, r * cellH, S, 2);
    ctx.globalAlpha = 1;
  }

  for (let r = 0; r < TILE_STOREYS; r++) {
    for (let c = 0; c < TILE_BAYS; c++) {
      const cx = c * cellW;
      const cy = r * cellH;
      const ww = cellW * (steelSash ? 0.68 : castIron ? 0.62 : 0.46);
      const wh = cellH * (steelSash ? 0.58 : castIron ? 0.56 : 0.50);
      const wx = cx + (cellW - ww) / 2;
      const wy = cy + cellH * (pal.style === 'ghostSign' && r === 0 ? 0.36 : 0.22);
      if (pal.style === 'ghostSign' && r === 0) continue; // upper blank frieze carries the painted 1930s ghost sign
      const cell: WindowCell = { x: wx, y: wy, w: ww, h: wh };
      drawWindow(ctx, bump.ctx, rough.ctx, cell, pal, arched, steelSash, rng);
      if (rng() < 0.46) drawWindowLight(lit.ctx, cell, arched, steelSash, rng);
    }
  }

  return {
    map: texture(canvas, true, true),
    lights: texture(lit.canvas, true, true),
    bump: texture(bump.canvas, true, false),
    roughness: texture(rough.canvas, true, false),
  };
}

function makeChurchFacade(pal: FacadePalette): Omit<FacadeTextureSet, 'palette'> {
  const S = FACADE_TILE;
  const { canvas, ctx } = makeCanvas(S, S);
  const lit = makeCanvas(S, S);
  const bump = makeCanvas(S, S);
  const rough = makeCanvas(S, S);
  const rng = mulberry32(5703);
  paintStone(ctx, bump.ctx, pal, rng, S, S);
  lit.ctx.fillStyle = '#000000';
  lit.ctx.fillRect(0, 0, S, S);
  rough.ctx.fillStyle = '#dcdcdc';
  rough.ctx.fillRect(0, 0, S, S);

  // Urban coal-soot raking under stringcourses & cornice bands
  for (const bandY of [14, 246, 258, 496]) {
    ctx.fillStyle = pal.trim;
    ctx.fillRect(0, bandY, S, 7);
    ctx.fillStyle = 'rgba(22,20,18,0.34)';
    ctx.fillRect(0, bandY + 7, S, 5);
    bump.ctx.fillStyle = '#ececec';
    bump.ctx.fillRect(0, bandY, S, 6);
    bump.ctx.fillStyle = '#585858';
    bump.ctx.fillRect(0, bandY + 6, S, 3);
  }

  const lancet = (g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) => {
    g.beginPath();
    g.moveTo(x, y + h);
    g.lineTo(x, y + w * 0.62);
    g.quadraticCurveTo(x + w * 0.05, y + w * 0.18, x + w / 2, y);
    g.quadraticCurveTo(x + w * 0.95, y + w * 0.18, x + w, y + w * 0.62);
    g.lineTo(x + w, y + h);
    g.closePath();
  };

  const jewelColors = ['#9c2d38', '#2b4f91', '#cc8f32', '#2b6b53'];
  const jewelLit = ['#d9534f', '#4e80d6', '#f2b857', '#49a07c'];

  const drawLancetWindow = (x: number, y: number, w: number, h: number, seedIdx: number) => {
    // Chamfered limestone hood-mould & deep Gothic reveal
    ctx.fillStyle = pal.trim;
    lancet(ctx, x - 8, y - 9, w + 16, h + 16);
    ctx.fill();
    bump.ctx.fillStyle = '#eaeaea';
    lancet(bump.ctx, x - 8, y - 9, w + 16, h + 16);
    bump.ctx.fill();

    ctx.fillStyle = pal.reveal;
    lancet(ctx, x - 3, y - 3, w + 6, h + 6);
    ctx.fill();
    bump.ctx.fillStyle = '#2a2a2a';
    lancet(bump.ctx, x - 2, y - 2, w + 4, h + 4);
    bump.ctx.fill();

    // Dark leaded stained-glass base
    const glass = ctx.createLinearGradient(x, y, x + w, y + h);
    glass.addColorStop(0, '#2b3342');
    glass.addColorStop(0.5, '#1d212b');
    glass.addColorStop(1, '#14171e');
    ctx.fillStyle = glass;
    lancet(ctx, x, y, w, h);
    ctx.fill();

    rough.ctx.fillStyle = '#2e2e2e';
    lancet(rough.ctx, x, y, w, h);
    rough.ctx.fill();

    // Jewel-toned stained-glass lancet panels + diamond lead cames + Y-tracery
    ctx.save();
    lancet(ctx, x, y, w, h);
    ctx.clip();
    const paneW = Math.max(6, (w - 6) / 3);
    const paneRows = 5;
    const paneH = (h - w * 0.45) / paneRows;
    for (let col = 0; col < 3; col++) {
      for (let pr = 0; pr < paneRows; pr++) {
        const px = x + 3 + col * paneW;
        const py = y + w * 0.42 + pr * paneH;
        const jc = jewelColors[(seedIdx + col + pr * 2) % jewelColors.length];
        const lc = jewelLit[(seedIdx + col + pr * 2) % jewelLit.length];
        ctx.fillStyle = jc;
        ctx.globalAlpha = 0.76;
        ctx.fillRect(px + 1, py + 1, paneW - 2, paneH - 2);
        lit.ctx.fillStyle = lc;
        lit.ctx.globalAlpha = 0.78;
        lit.ctx.fillRect(px + 1.5, py + 1.5, Math.max(2, paneW - 3), Math.max(2, paneH - 3));
      }
    }
    // Upper pointed arch jewel rosette
    const topColor = jewelColors[(seedIdx + 1) % jewelColors.length];
    ctx.fillStyle = topColor;
    ctx.globalAlpha = 0.78;
    ctx.fillRect(x + w * 0.24, y + w * 0.14, w * 0.52, w * 0.28);
    lit.ctx.fillStyle = jewelLit[(seedIdx + 1) % jewelLit.length];
    lit.ctx.globalAlpha = 0.82;
    lit.ctx.fillRect(x + w * 0.26, y + w * 0.16, w * 0.48, w * 0.24);
    ctx.globalAlpha = 1;
    lit.ctx.globalAlpha = 1;

    // Fine lead cames & carved stone mullions
    ctx.strokeStyle = 'rgba(22,22,24,0.86)';
    ctx.lineWidth = 1.6;
    for (let yy = y + w * 0.45; yy < y + h; yy += 18) {
      ctx.beginPath(); ctx.moveTo(x, yy); ctx.lineTo(x + w, yy); ctx.stroke();
    }
    ctx.fillStyle = pal.trim;
    for (const fraction of [1 / 3, 2 / 3]) {
      const mx = x + w * fraction - 1.4;
      ctx.fillRect(mx, y + w * 0.24, 2.8, h - w * 0.24);
      lit.ctx.fillStyle = '#121212';
      lit.ctx.fillRect(mx, y + w * 0.24, 2.8, h - w * 0.24);
    }
    ctx.restore();

    // Projecting weathered limestone drip-sill
    ctx.fillStyle = pal.sill;
    ctx.fillRect(x - 10, y + h + 1, w + 20, 7);
    ctx.fillStyle = 'rgba(18,16,15,0.42)';
    ctx.fillRect(x - 9, y + h + 8, w + 18, 3);
    bump.ctx.fillStyle = '#f2f2f2';
    bump.ctx.fillRect(x - 10, y + h + 1, w + 20, 6);
  };

  // Lower storey: 4 rhythmic pointed Gothic lancet bays across all 4 bays
  for (let bay = 0; bay < TILE_BAYS; bay++) {
    const x = bay * 128 + 39;
    drawLancetWindow(x, 300, 50, 166, bay);
  }
  // Upper outer bays (bay 0 and bay 3): flanking clerestory lancets
  drawLancetWindow(39, 44, 50, 162, 4);
  drawLancetWindow(3 * 128 + 39, 44, 50, 162, 7);

  // Upper central register (spanning bays 1 & 2): Grand Gothic Rose Window
  const rcx = 256, rcy = 122, rr = 56;
  const drawDisc = (g: CanvasRenderingContext2D, r: number, color: string) => {
    g.fillStyle = color;
    g.beginPath();
    g.arc(rcx, rcy, r, 0, Math.PI * 2);
    g.fill();
  };
  drawDisc(ctx, rr + 9, pal.trim);
  drawDisc(bump.ctx, rr + 9, '#efefef');
  drawDisc(ctx, rr + 3, pal.reveal);
  drawDisc(bump.ctx, rr + 2, '#282828');
  drawDisc(ctx, rr, '#1a1e28');
  drawDisc(rough.ctx, rr, '#2c2c2c');

  // 12 radial stained-glass petals & stone wheel spokes
  const petals = 12;
  for (let i = 0; i < petals; i++) {
    const ang = (i / petals) * Math.PI * 2;
    const pr = rr * 0.62;
    const px = rcx + Math.cos(ang) * pr;
    const py = rcy + Math.sin(ang) * pr;
    const jc = jewelColors[i % jewelColors.length];
    const lc = jewelLit[i % jewelLit.length];
    ctx.fillStyle = jc;
    ctx.fillRect(px - 8, py - 8, 16, 16);
    lit.ctx.fillStyle = lc;
    lit.ctx.fillRect(px - 7, py - 7, 14, 14);

    const ir = rr * 0.30;
    const ix = rcx + Math.cos(ang + 0.26) * ir;
    const iy = rcy + Math.sin(ang + 0.26) * ir;
    ctx.fillStyle = jewelColors[(i + 2) % jewelColors.length];
    ctx.fillRect(ix - 5, iy - 5, 10, 10);
    lit.ctx.fillStyle = jewelLit[(i + 2) % jewelLit.length];
    lit.ctx.fillRect(ix - 4.5, iy - 4.5, 9, 9);
  }
  // Central ruby oculus + radial stone mullions
  ctx.fillStyle = '#b33642';
  ctx.fillRect(rcx - 8, rcy - 8, 16, 16);
  lit.ctx.fillStyle = '#ee6055';
  lit.ctx.fillRect(rcx - 7, rcy - 7, 14, 14);

  ctx.strokeStyle = pal.trim;
  ctx.lineWidth = 3;
  for (let i = 0; i < petals; i++) {
    const ang = (i / petals) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(rcx + Math.cos(ang) * 10, rcy + Math.sin(ang) * 10);
    ctx.lineTo(rcx + Math.cos(ang) * rr, rcy + Math.sin(ang) * rr);
    ctx.stroke();
  }
  // Crossbar stone tracery for crisp headless & Canvas2D readability
  ctx.fillStyle = pal.trim;
  ctx.fillRect(rcx - rr, rcy - 1.5, rr * 2, 3);
  ctx.fillRect(rcx - 1.5, rcy - rr, 3, rr * 2);
  bump.ctx.fillStyle = '#dcdcdc';
  bump.ctx.fillRect(rcx - rr, rcy - 1.5, rr * 2, 3);
  bump.ctx.fillRect(rcx - 1.5, rcy - rr, 3, rr * 2);

  return {
    map: texture(canvas, true, true),
    lights: texture(lit.canvas, true, true),
    bump: texture(bump.canvas, true, false),
    roughness: texture(rough.canvas, true, false),
  };
}

function windowPath(ctx: CanvasRenderingContext2D, c: WindowCell, arched: boolean) {
  ctx.beginPath();
  if (arched) {
    const r = c.w / 2;
    ctx.moveTo(c.x, c.y + c.h);
    ctx.lineTo(c.x, c.y + r);
    ctx.arc(c.x + r, c.y + r, r, Math.PI, 0);
    ctx.lineTo(c.x + c.w, c.y + c.h);
    ctx.closePath();
  } else {
    ctx.rect(c.x, c.y, c.w, c.h);
  }
}

function drawWindow(
  ctx: CanvasRenderingContext2D,
  bumpCtx: CanvasRenderingContext2D,
  roughCtx: CanvasRenderingContext2D,
  c: WindowCell,
  pal: FacadePalette,
  arched: boolean,
  steelSash: boolean,
  rng: () => number,
) {
  // Lintel / Beaux-Arts / Deco chevron surround
  ctx.fillStyle = pal.trim;
  ctx.globalAlpha = 0.85;
  ctx.fillRect(c.x - 5, c.y - 8, c.w + 10, 8);
  if (pal.style === 'beauxArts') {
    ctx.fillRect(c.x - 8, c.y - 11, c.w + 16, 4);
  } else if (pal.style === 'decoTerraCotta' || pal.style === 'decoLimestone') {
    ctx.fillRect(c.x + c.w * 0.25, c.y - 13, c.w * 0.5, 5);
  }
  ctx.globalAlpha = 1;

  ctx.fillStyle = pal.reveal;
  ctx.globalAlpha = 0.88;
  windowPath(ctx, { x: c.x - 2, y: c.y - 2, w: c.w + 4, h: c.h + 3 }, arched);
  ctx.fill();
  ctx.globalAlpha = 1;

  bumpCtx.fillStyle = '#282828';
  bumpCtx.fillRect(c.x - 1, c.y - 1, c.w + 2, c.h + 2);
  roughCtx.fillStyle = '#2d2d2d';
  roughCtx.fillRect(c.x, c.y, c.w, c.h);

  const g = ctx.createLinearGradient(c.x, c.y, c.x + c.w, c.y + c.h);
  g.addColorStop(0, '#2e3a46');
  g.addColorStop(0.45, '#192028');
  g.addColorStop(0.46, '#3a4552');
  g.addColorStop(1, '#131920');
  ctx.fillStyle = g;
  windowPath(ctx, c, arched);
  ctx.fill();

  ctx.strokeStyle = steelSash ? 'rgba(72,78,80,0.85)' : 'rgba(226,219,200,0.58)';
  ctx.lineWidth = steelSash ? 1.8 : 2;
  ctx.beginPath();
  if (steelSash) {
    for (let k = 1; k < 4; k++) {
      ctx.moveTo(c.x + (c.w * k) / 4, c.y);
      ctx.lineTo(c.x + (c.w * k) / 4, c.y + c.h);
    }
    for (let k = 1; k < 3; k++) {
      ctx.moveTo(c.x, c.y + (c.h * k) / 3);
      ctx.lineTo(c.x + c.w, c.y + (c.h * k) / 3);
    }
  } else {
    ctx.moveTo(c.x + c.w / 2, c.y + (arched ? c.w / 2 : 0));
    ctx.lineTo(c.x + c.w / 2, c.y + c.h);
    ctx.moveTo(c.x, c.y + c.h * 0.46);
    ctx.lineTo(c.x + c.w, c.y + c.h * 0.46);
  }
  ctx.stroke();

  ctx.fillStyle = pal.sill;
  ctx.fillRect(c.x - 6, c.y + c.h, c.w + 12, 6);
  ctx.fillStyle = 'rgba(0,0,0,0.32)';
  ctx.fillRect(c.x - 6, c.y + c.h + 6, c.w + 12, 3);
  bumpCtx.fillStyle = '#f2f2f2';
  bumpCtx.fillRect(c.x - 6, c.y + c.h, c.w + 12, 5);

  if (!steelSash && rng() < 0.3) {
    ctx.fillStyle = 'rgba(214,199,168,0.72)';
    ctx.fillRect(c.x + 1, c.y + 1, c.w - 2, c.h * (0.2 + rng() * 0.35));
  }
}

function drawWindowLight(
  ctx: CanvasRenderingContext2D,
  c: WindowCell,
  arched: boolean,
  steelSash: boolean,
  rng: () => number,
) {
  const warm = rng();
  const col = warm > 0.75 ? '#ffe6a8' : warm > 0.35 ? '#ffcf80' : '#f3b562';
  ctx.fillStyle = col;
  windowPath(ctx, c, arched);
  ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.75)';
  ctx.lineWidth = steelSash ? 2.0 : 2.5;
  ctx.beginPath();
  if (steelSash) {
    for (let k = 1; k < 4; k++) {
      ctx.moveTo(c.x + (c.w * k) / 4, c.y);
      ctx.lineTo(c.x + (c.w * k) / 4, c.y + c.h);
    }
    for (let k = 1; k < 3; k++) {
      ctx.moveTo(c.x, c.y + (c.h * k) / 3);
      ctx.lineTo(c.x + c.w, c.y + (c.h * k) / 3);
    }
  } else {
    ctx.moveTo(c.x + c.w / 2, c.y);
    ctx.lineTo(c.x + c.w / 2, c.y + c.h);
    ctx.moveTo(c.x, c.y + c.h * 0.46);
    ctx.lineTo(c.x + c.w, c.y + c.h * 0.46);
  }
  ctx.stroke();
  if (rng() < 0.35) {
    ctx.fillStyle = 'rgba(20,14,8,0.8)';
    ctx.fillRect(c.x + 1, c.y + 1, c.w - 2, c.h * (0.25 + rng() * 0.3));
  }
}

// ------------------------------------------------------------------ 1930s Rolled Tar-and-Gravel Roof

function makeRoof(): THREE.Texture {
  const S = 256;
  const { canvas, ctx } = makeCanvas(S, S);
  const rng = mulberry32(9001);
  // Weathered slate-tar grey flat roof base
  ctx.fillStyle = '#565450';
  ctx.fillRect(0, 0, S, S);
  // Rolled bitumen felt seams & mopped tar lap lines
  for (let y = 0; y < S; y += 28) {
    ctx.fillStyle = y % 56 === 0 ? '#42403d' : '#4b4945';
    ctx.fillRect(0, y, S, 3);
  }
  // Fine slag & river-gravel ballast
  ctx.globalAlpha = 0.52;
  for (let i = 0; i < 5500; i++) {
    ctx.fillStyle = rng() > 0.55 ? '#6e6a63' : rng() > 0.25 ? '#45433f' : '#7f7a71';
    ctx.fillRect(rng() * S, rng() * S, 1.8, 1.8);
  }
  // Hot-mopped pitch repair patches
  ctx.globalAlpha = 0.32;
  for (let i = 0; i < 8; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#32302d' : '#6b675f';
    ctx.fillRect(rng() * S, rng() * S, 26 + rng() * 64, 18 + rng() * 44);
  }
  // Oxidized copper / lead perimeter flashing hint
  ctx.globalAlpha = 0.22;
  ctx.strokeStyle = '#627368';
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, S - 4, S - 4);
  ctx.globalAlpha = 1;
  return texture(canvas);
}

// ------------------------------------------------------------------ 1930s Storefronts

function makeStorefront(): { map: THREE.Texture; lights: THREE.Texture } {
  const W = 512;
  const H = 256;
  const { canvas, ctx } = makeCanvas(W, H);
  const lit = makeCanvas(W, H);
  const rng = mulberry32(4242);

  // Dressed limestone surround & mahogany/brass lower bulkhead
  ctx.fillStyle = '#8b7f6c';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#3f281d';
  ctx.fillRect(0, H - 48, W, 48);
  ctx.fillStyle = '#b59a5b';
  ctx.fillRect(0, H - 50, W, 3);

  lit.ctx.fillStyle = '#000000';
  lit.ctx.fillRect(0, 0, W, H);

  const bays = 2;
  const bw = W / bays;
  for (let i = 0; i < bays; i++) {
    const x = i * bw;
    // Vitrolite / limestone pilasters
    ctx.fillStyle = '#9c8f7b';
    ctx.fillRect(x, 0, 22, H - 46);
    ctx.fillRect(x + bw - 22, 0, 22, H - 46);
    // Mahogany bulkhead kick panels with brass trim
    ctx.strokeStyle = '#b59a5b';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 28, H - 40, bw - 56, 28);

    const gx = x + 28;
    const gw = bw - 56;
    const transomY = 18;
    const transomH = 30;
    const gy = transomY + transomH + 6;
    const gh = H - 48 - gy - 6;

    // Leaded prism-glass transom header above display window
    ctx.fillStyle = '#6b7b84';
    ctx.fillRect(gx, transomY, gw, transomH);
    ctx.strokeStyle = 'rgba(218,212,190,0.48)';
    ctx.lineWidth = 1.2;
    for (let tx = gx; tx <= gx + gw; tx += 14) {
      ctx.beginPath(); ctx.moveTo(tx, transomY); ctx.lineTo(tx, transomY + transomH); ctx.stroke();
    }
    ctx.strokeStyle = '#4c3626';
    ctx.lineWidth = 4;
    ctx.strokeRect(gx, transomY, gw, transomH);

    // Plate glass display window + gilt window lettering band
    const g = ctx.createLinearGradient(gx, gy, gx + gw * 0.7, gy + gh);
    g.addColorStop(0, '#788794');
    g.addColorStop(0.35, '#424d57');
    g.addColorStop(0.37, '#84929f');
    g.addColorStop(0.65, '#333d47');
    g.addColorStop(1, '#1d242c');
    ctx.fillStyle = g;
    ctx.fillRect(gx, gy, gw, gh);
    ctx.strokeStyle = '#4e3828';
    ctx.lineWidth = 6;
    ctx.strokeRect(gx + 3, gy + 3, gw - 6, gh - 6);
    // Subtle gold-leaf window rule
    ctx.fillStyle = 'rgba(222,192,118,0.68)';
    ctx.fillRect(gx + 18, gy + 18, gw - 36, 3);

    if (i % 2 === 1) {
      const dw = gw * 0.3;
      ctx.fillStyle = '#3f2c20';
      ctx.fillRect(gx + gw - dw - 6, gy + 6, dw, gh - 6);
      ctx.fillStyle = '#8698a6';
      ctx.fillRect(gx + gw - dw + 2, gy + 14, dw - 16, gh * 0.45);
      ctx.fillStyle = '#d2b679';
      ctx.fillRect(gx + gw - dw - 2, gy + gh * 0.55, 5, 8);
    }

    ctx.fillStyle = 'rgba(24,20,15,0.48)';
    for (let k = 0; k < 5; k++) {
      const sw = 12 + rng() * 26;
      const sh = 18 + rng() * 42;
      ctx.fillRect(gx + 12 + rng() * (gw - 40), gy + gh - sh - 8, sw, sh);
    }

    const lg = lit.ctx.createLinearGradient(gx, gy, gx, gy + gh);
    lg.addColorStop(0, '#ffe0a8');
    lg.addColorStop(1, '#c98c46');
    lit.ctx.fillStyle = lg;
    lit.ctx.fillRect(gx + 5, gy + 5, gw - 10, gh - 10);
    lit.ctx.fillStyle = '#c8a668';
    lit.ctx.fillRect(gx + 3, transomY + 3, gw - 6, transomH - 6);
    lit.ctx.fillStyle = 'rgba(0,0,0,0.55)';
    for (let k = 0; k < 4; k++) {
      lit.ctx.fillRect(gx + 14 + k * (gw / 4.6), gy + gh * 0.42, 10, gh * 0.5);
    }
  }

  ctx.globalAlpha = 0.24;
  const grime = ctx.createLinearGradient(0, H - 84, 0, H);
  grime.addColorStop(0, 'rgba(0,0,0,0)');
  grime.addColorStop(1, '#0c0a08');
  ctx.fillStyle = grime;
  ctx.fillRect(0, H - 84, W, 84);
  ctx.globalAlpha = 1;

  return { map: texture(canvas), lights: texture(lit.canvas) };
}

// ------------------------------------------------------------------ 1930s Vertical Blade Sign Atlas

const BLADE_WORDS = ['HOTEL', 'DRUGS', 'CAFE', 'POOL', 'PAWN', 'PRESS', 'CINEMA', 'LOUNGE'] as const;
const BLADE_PALETTES: [string, string, string][] = [
  ['#6a1a18', '#f6e7c2', '#e0b85c'],
  ['#16382b', '#f2e8cc', '#d4b45e'],
  ['#18263d', '#f5ebd0', '#deb962'],
  ['#2b1e16', '#f7e5b8', '#d9a84e'],
  ['#4a2f12', '#f7ecd0', '#e3c068'],
  ['#1f2428', '#f5ead0', '#d8b45c'],
  ['#5c1622', '#fff0ca', '#e8c266'],
  ['#1c3238', '#f4ead2', '#dbb45a'],
];

function makeBladeSignAtlas(): { map: THREE.Texture; lights: THREE.Texture; cols: number } {
  const cols = BLADE_WORDS.length;
  const colW = 64;
  const W = cols * colW;
  const H = 256;
  const { canvas, ctx } = makeCanvas(W, H);
  const lit = makeCanvas(W, H);

  lit.ctx.fillStyle = '#000000';
  lit.ctx.fillRect(0, 0, W, H);

  for (let i = 0; i < cols; i++) {
    const ox = i * colW;
    const word = BLADE_WORDS[i];
    const [bg, ink, bulb] = BLADE_PALETTES[i % BLADE_PALETTES.length];
    ctx.fillStyle = bg;
    ctx.fillRect(ox, 0, colW, H);
    ctx.strokeStyle = bulb;
    ctx.lineWidth = 4;
    ctx.strokeRect(ox + 4, 6, colW - 8, H - 12);

    // Incandescent border bulbs
    for (let y = 12; y <= H - 12; y += 16) {
      for (const bx of [ox + 6, ox + colW - 8]) {
        ctx.fillStyle = '#fff2c6';
        ctx.fillRect(bx, y, 3, 3);
        lit.ctx.fillStyle = '#ffd98a';
        lit.ctx.fillRect(bx, y, 3, 3);
      }
    }

    // Stacked vertical porcelain-enamel lettering
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    lit.ctx.textAlign = 'center';
    lit.ctx.textBaseline = 'middle';
    const step = (H - 48) / word.length;
    ctx.font = 'bold 28px Georgia, "Times New Roman", serif';
    lit.ctx.font = 'bold 28px Georgia, "Times New Roman", serif';
    for (let k = 0; k < word.length; k++) {
      const ly = 26 + (k + 0.5) * step;
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      ctx.fillText(word[k], ox + colW / 2 + 1.5, ly + 1.5);
      ctx.fillStyle = ink;
      ctx.fillText(word[k], ox + colW / 2, ly);
      lit.ctx.fillStyle = '#ffe29e';
      lit.ctx.fillText(word[k], ox + colW / 2, ly);
    }
  }

  return {
    map: texture(canvas, false, true),
    lights: texture(lit.canvas, false, true),
    cols,
  };
}

// ------------------------------------------------------------------ Cracked Brick & Charred Timber Ruin Rubble

function makeRubbleTexture(): THREE.Texture {
  const S = 128;
  const { canvas, ctx } = makeCanvas(S, S);
  const rng = mulberry32(6174);
  ctx.fillStyle = '#7e6a58';
  ctx.fillRect(0, 0, S, S);
  // Broken brick courses & pale crushed lime mortar
  for (let i = 0; i < 160; i++) {
    const x = rng() * S, y = rng() * S;
    const kind = rng();
    ctx.fillStyle = kind < 0.48
      ? mixHex('#6d382a', '#96523e', rng()) // broken red/brown clay brick
      : kind < 0.78
        ? mixHex('#a89e8c', '#c7beaa', rng()) // crushed lime mortar chunks
        : mixHex('#231e1b', '#3b312a', rng()); // charred timber & soot
    ctx.fillRect(x, y, 4 + rng() * 14, 3 + rng() * 8);
  }
  ctx.strokeStyle = 'rgba(22,18,15,0.55)';
  ctx.lineWidth = 1.4;
  for (let i = 0; i < 28; i++) {
    const x = rng() * S, y = rng() * S;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rng() - 0.5) * 28, y + (rng() - 0.5) * 28);
    ctx.stroke();
  }
  return texture(canvas, true, true);
}

/** Fine masonry water table for legacy plinth profiles. */
function makePlinth(): THREE.Texture {
  const W = 256;
  const H = 128;
  const { canvas, ctx } = makeCanvas(W, H);
  const rng = mulberry32(777);
  ctx.fillStyle = '#5f584c';
  ctx.fillRect(0, 0, W, H);
  for (let y = 0; y < H; y += 8) {
    for (let x = -24; x < W + 24; x += 24) {
      const off = ((y / 8) % 2) * 12;
      ctx.fillStyle = mixHex('#615a50', '#746b5c', rng());
      ctx.fillRect(x + off, y + 1, 23, 7);
    }
  }
  ctx.globalAlpha = 0.28;
  const grime = ctx.createLinearGradient(0, H * 0.4, 0, H);
  grime.addColorStop(0, 'rgba(0,0,0,0)');
  grime.addColorStop(1, '#0c0a08');
  ctx.fillStyle = grime;
  ctx.fillRect(0, 0, W, H);
  ctx.globalAlpha = 1;
  return texture(canvas);
}

// ------------------------------------------------------------------ Fascia Signage

export const SIGN_COLS = 8;
export const SIGN_ROWS = 8;
const SIGN_TILE_W = 512;
const SIGN_TILE_H = 64;

export interface SignAtlas {
  map: THREE.Texture;
  index: Record<string, number>;
  cols: number;
  rows: number;
}

const SIGN_STYLES: { bg: string; ink: string; rule: string }[] = [
  { bg: '#1f2f28', ink: '#e8d9ac', rule: '#b99a4e' },
  { bg: '#3a1c1c', ink: '#eddcb6', rule: '#c0a05a' },
  { bg: '#1b2436', ink: '#e6e0cd', rule: '#a9b4c8' },
  { bg: '#241f1a', ink: '#e9c987', rule: '#8c7440' },
  { bg: '#3d3016', ink: '#f2e6c4', rule: '#c8b06a' },
  { bg: '#2b1730', ink: '#e9d7c2', rule: '#a98bb0' },
];

function signable(cls: string): boolean {
  return cls === 'commercial' || cls === 'industrial' || cls === 'municipal' || cls === 'charity';
}

export type SignBoards = { styles: HTMLImageElement[]; civic: HTMLImageElement; industrial: HTMLImageElement };

function makeSignAtlas(boards?: SignBoards): SignAtlas {
  const W = SIGN_COLS * SIGN_TILE_W;
  const H = SIGN_ROWS * SIGN_TILE_H;
  const { canvas, ctx } = makeCanvas(W, H);
  ctx.clearRect(0, 0, W, H);

  const index: Record<string, number> = {};
  const types = BUILDING_TYPES.filter((t) => signable(t.cls));
  let i = 0;
  for (const t of types) {
    if (i >= SIGN_COLS * SIGN_ROWS) break;
    index[t.id] = i;
    const col = i % SIGN_COLS;
    const row = Math.floor(i / SIGN_COLS);
    drawSignTile(ctx, col * SIGN_TILE_W, row * SIGN_TILE_H, t.name, t.cls, i, boards);
    i++;
  }

  const map = texture(canvas, false);
  return { map, index, cols: SIGN_COLS, rows: SIGN_ROWS };
}

function drawSignTile(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  name: string,
  cls: string,
  seed: number,
  boards?: SignBoards,
) {
  const W = SIGN_TILE_W;
  const H = SIGN_TILE_H;
  const civic = cls === 'municipal' || cls === 'charity';
  const industrial = cls === 'industrial';
  const style = SIGN_STYLES[seed % SIGN_STYLES.length];

  const bg = civic ? '#cfc7ae' : industrial ? '#37393a' : style.bg;
  const ink = civic ? '#3a3427' : industrial ? '#dcd8cd' : style.ink;
  const ruleCol = civic ? '#8d846a' : industrial ? '#7e8184' : style.rule;

  ctx.save();
  ctx.translate(ox, oy);

  const board = boards ? (civic ? boards.civic : industrial ? boards.industrial : boards.styles[seed % SIGN_STYLES.length]) : null;
  if (board) {
    ctx.drawImage(board, 0, 0, W, H);
  } else {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, 'rgba(255,255,255,0.14)');
    g.addColorStop(0.5, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.3)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = ruleCol;
    ctx.fillRect(10, 6, W - 20, 2);
    ctx.fillRect(10, H - 8, W - 20, 2);
  }

  const label = name.toUpperCase();
  const family = civic ? '"Times New Roman", Georgia, serif' : 'Georgia, "Times New Roman", serif';
  let size = 34;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (;;) {
    ctx.font = `bold ${size}px ${family}`;
    const spacing = size * 0.11;
    if (measureTracked(ctx, label, spacing) <= W - 44 || size <= 13) break;
    size -= 1;
  }
  const spacing = size * 0.11;
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  fillTracked(ctx, label, W / 2, H / 2 + 2.5, spacing);
  ctx.fillStyle = ink;
  fillTracked(ctx, label, W / 2, H / 2, spacing);

  ctx.restore();
}

function measureTracked(ctx: CanvasRenderingContext2D, text: string, spacing: number): number {
  let w = 0;
  for (const ch of text) w += ctx.measureText(ch).width + spacing;
  return w - spacing;
}

function fillTracked(ctx: CanvasRenderingContext2D, text: string, cx: number, cy: number, spacing: number) {
  const total = measureTracked(ctx, text, spacing);
  let x = cx - total / 2;
  const prev = ctx.textAlign;
  ctx.textAlign = 'left';
  for (const ch of text) {
    ctx.fillText(ch, x, cy);
    x += ctx.measureText(ch).width + spacing;
  }
  ctx.textAlign = prev;
}

// ------------------------------------------------------------------ Ground

function makePavement(): THREE.Texture {
  const S = 256;
  const { canvas, ctx } = makeCanvas(S, S);
  const rng = mulberry32(31337);
  ctx.fillStyle = '#8b8881';
  ctx.fillRect(0, 0, S, S);
  const slabW = 64, slabH = 48;
  for (let y = 0, row = 0; y < S; y += slabH, row++) {
    const offset = row % 2 ? -slabW / 2 : 0;
    for (let x = offset; x < S; x += slabW) {
      ctx.fillStyle = mixHex('#8e8b83', '#a09d94', 0.18 + rng() * 0.64);
      ctx.fillRect(x + 0.9, y + 0.9, slabW - 1.8, slabH - 1.8);
    }
  }
  ctx.globalAlpha = 0.11;
  for (let i = 0; i < 2800; i++) {
    ctx.fillStyle = rng() > 0.5 ? '#ffffff' : '#4a4b4f';
    const grain = 0.5 + rng() * 1.1;
    ctx.fillRect(rng() * S, rng() * S, grain, grain);
  }
  ctx.globalAlpha = 1;
  return texture(canvas);
}

function makeKerb(): THREE.Texture {
  const W = 128;
  const H = 32;
  const { canvas, ctx } = makeCanvas(W, H);
  const rng = mulberry32(5150);
  ctx.fillStyle = '#86847c';
  ctx.fillRect(0, 0, W, H);
  for (let x = 0; x < W; x += 32) {
    ctx.fillStyle = mixHex('#828078', '#a3a096', 0.2 + rng() * 0.6);
    ctx.fillRect(x + 0.75, 0, 30.5, H);
  }
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, 'rgba(255,255,255,0.18)');
  g.addColorStop(0.2, 'rgba(255,255,255,0.04)');
  g.addColorStop(1, 'rgba(20,22,23,0.38)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  return texture(canvas);
}

// ------------------------------------------------------------------ Rooftop Props & Bulkhead

export interface RooftopPropAtlas {
  map: THREE.Texture;
  bump: THREE.Texture;
  roughness: THREE.Texture;
  lights: THREE.Texture;
}

export interface BulkheadTextureSet {
  map: THREE.Texture;
  bump: THREE.Texture;
  roughness: THREE.Texture;
}

/**
 * 512x512 4-quadrant procedural PBR atlas for 1930s rooftop props (clamp-to-edge, guttered):
 * - Quadrant A (top-left,  x: 0..256,   y: 0..256   -> u: 0.00..0.50, v: 0.50..1.00): Cedar water tank staves, iron hoops, shingle cap & steel trestle
 * - Quadrant B (top-right, x: 256..512, y: 0..256   -> u: 0.50..1.00, v: 0.50..1.00): Cast-iron muntins + dirty green wire-glass skylight & sawtooth glazing
 * - Quadrant C (bot-left,  x: 0..256,   y: 256..512 -> u: 0.00..0.50, v: 0.00..0.50): Fine weathered chimney brick, coal-soot upper rim & terracotta flue pots
 * - Quadrant D (bot-right, x: 256..512, y: 256..512 -> u: 0.50..1.00, v: 0.00..0.50): Diamond steeple slate shingles, ashlar belfry stone & verdigris standing-seam copper
 */
function makeRooftopPropAtlas(): RooftopPropAtlas {
  const S = 512;
  const { canvas, ctx } = makeCanvas(S, S);
  const bump = makeCanvas(S, S);
  const rough = makeCanvas(S, S);
  const lit = makeCanvas(S, S);
  const rng = mulberry32(193107);

  ctx.fillStyle = '#9a968e';
  ctx.fillRect(0, 0, S, S);
  bump.ctx.fillStyle = '#808080';
  bump.ctx.fillRect(0, 0, S, S);
  rough.ctx.fillStyle = '#cccccc';
  rough.ctx.fillRect(0, 0, S, S);
  lit.ctx.fillStyle = '#000000';
  lit.ctx.fillRect(0, 0, S, S);

  // ---------------- Quadrant A (x: 0..256, y: 0..256): Cedar Water Tank
  // Conical shingle cap band (y: 0..42 -> v: 0.918..1.00)
  ctx.fillStyle = '#b4a592';
  ctx.fillRect(0, 0, 256, 44);
  rough.ctx.fillStyle = '#dedede';
  rough.ctx.fillRect(0, 0, 256, 44);
  for (let row = 0; row < 5; row++) {
    const sy = row * 8.5;
    for (let sx = (row % 2) * 7; sx < 252; sx += 14) {
      ctx.fillStyle = mixHex('#9a8976', '#cfc1ae', 0.25 + rng() * 0.65);
      ctx.fillRect(sx, sy, 12.5, 7.2);
      bump.ctx.fillStyle = '#b8b8b8';
      bump.ctx.fillRect(sx, sy, 12.5, 6.2);
    }
    ctx.fillStyle = '#483e35';
    ctx.fillRect(0, sy + 7.2, 256, 1.3);
    bump.ctx.fillStyle = '#404040';
    bump.ctx.fillRect(0, sy + 7.2, 256, 1.3);
  }

  // Vertical weathered cedar/redwood staves + iron tension hoops (y: 44..216 -> v: 0.578..0.914)
  const staveCount = 24;
  const staveW = 256 / staveCount;
  for (let i = 0; i < staveCount; i++) {
    const sx = i * staveW;
    ctx.fillStyle = mixHex('#a88b6d', '#dec4a6', 0.2 + rng() * 0.72);
    ctx.fillRect(sx, 44, staveW - 1.4, 172);
    // Vertical wood-grain streaks & water stains
    ctx.fillStyle = 'rgba(62,45,31,0.22)';
    ctx.fillRect(sx + staveW * 0.35, 44, 1.4, 172);
    ctx.fillStyle = '#413226';
    ctx.fillRect(sx + staveW - 1.4, 44, 1.4, 172);
    bump.ctx.fillStyle = '#bcbcbc';
    bump.ctx.fillRect(sx + 0.6, 44, staveW - 2.0, 172);
    bump.ctx.fillStyle = '#383838';
    bump.ctx.fillRect(sx + staveW - 1.5, 44, 1.5, 172);
    rough.ctx.fillStyle = '#e0e0e0';
    rough.ctx.fillRect(sx, 44, staveW, 172);
  }
  // 4 wrought-iron tension hoops + turnbuckle lugs + rust streaks
  for (const hy of [64, 106, 150, 192]) {
    ctx.fillStyle = 'rgba(116,64,34,0.38)';
    ctx.fillRect(0, hy + 5, 256, 6);
    ctx.fillStyle = '#343638';
    ctx.fillRect(0, hy, 256, 5.5);
    ctx.fillStyle = '#6c7075';
    ctx.fillRect(0, hy + 0.8, 256, 1.4);
    bump.ctx.fillStyle = '#f6f6f6';
    bump.ctx.fillRect(0, hy, 256, 5.5);
    rough.ctx.fillStyle = '#686868';
    rough.ctx.fillRect(0, hy, 256, 5.5);
    for (let bx = 22; bx < 250; bx += 64) {
      ctx.fillStyle = '#252729';
      ctx.fillRect(bx, hy - 2, 8, 9.5);
      ctx.fillStyle = '#8b5332';
      ctx.fillRect(bx + 2, hy + 7, 4, 8);
      bump.ctx.fillStyle = '#ffffff';
      bump.ctx.fillRect(bx, hy - 2, 8, 9.5);
    }
  }

  // Bolted steel trestle girder strip (y: 216..256 -> v: 0.50..0.578)
  ctx.fillStyle = '#787d82';
  ctx.fillRect(0, 216, 256, 40);
  rough.ctx.fillStyle = '#8c8c8c';
  rough.ctx.fillRect(0, 216, 256, 40);
  bump.ctx.fillStyle = '#9e9e9e';
  bump.ctx.fillRect(0, 216, 256, 40);
  for (let rx = 8; rx < 252; rx += 16) {
    ctx.fillStyle = '#45494d';
    ctx.fillRect(rx, 222, 4, 4);
    ctx.fillRect(rx, 244, 4, 4);
    bump.ctx.fillStyle = '#f0f0f0';
    bump.ctx.fillRect(rx, 222, 4, 4);
    bump.ctx.fillRect(rx, 244, 4, 4);
  }

  // ---------------- Quadrant B (x: 256..512, y: 0..256): Wire-Glass & Cast-Iron Skylight / Sawtooth
  ctx.fillStyle = '#3b4042';
  ctx.fillRect(256, 0, 256, 256);
  bump.ctx.fillStyle = '#eaeaea';
  bump.ctx.fillRect(256, 0, 256, 256);
  rough.ctx.fillStyle = '#d8d8d8';
  rough.ctx.fillRect(256, 0, 256, 256);

  const panes = 5;
  const paneMargin = 12;
  const totalPaneW = 256 - paneMargin * 2;
  const muntinW = 6;
  const singlePaneW = (totalPaneW - muntinW * (panes - 1)) / panes;
  for (let p = 0; p < panes; p++) {
    const px = 256 + paneMargin + p * (singlePaneW + muntinW);
    const py = 14;
    const ph = 228;
    // Dirty green-teal 1930s factory wire-glass
    ctx.fillStyle = mixHex('#739190', '#a9c4c1', 0.35 + (p % 2) * 0.25);
    ctx.fillRect(px, py, singlePaneW, ph);
    // Specular sky reflection band
    ctx.fillStyle = 'rgba(225,242,240,0.34)';
    ctx.fillRect(px + 3, py + 8, singlePaneW * 0.42, ph - 20);
    // Soot accumulation at bottom curb
    ctx.fillStyle = 'rgba(38,42,40,0.36)';
    ctx.fillRect(px, py + ph - 26, singlePaneW, 26);

    // Fine chicken-wire safety mesh grid inside glass
    ctx.fillStyle = 'rgba(54,66,66,0.32)';
    for (let wy = py + 10; wy < py + ph - 4; wy += 12) {
      ctx.fillRect(px, wy, singlePaneW, 1);
    }
    for (let wx = px + 6; wx < px + singlePaneW - 2; wx += 10) {
      ctx.fillRect(wx, py, 1, ph);
    }
    // Horizontal glazing bar mid-span
    ctx.fillStyle = '#383d3f';
    ctx.fillRect(px, py + ph * 0.5 - 2.5, singlePaneW, 5);

    bump.ctx.fillStyle = '#525252';
    bump.ctx.fillRect(px, py, singlePaneW, ph);
    bump.ctx.fillStyle = '#eaeaea';
    bump.ctx.fillRect(px, py + ph * 0.5 - 2.5, singlePaneW, 5);

    // Low roughness (shiny ~0.25) on glass panes vs 0.85 on iron muntins
    rough.ctx.fillStyle = '#404040';
    rough.ctx.fillRect(px, py, singlePaneW, ph);
    rough.ctx.fillStyle = '#d6d6d6';
    rough.ctx.fillRect(px, py + ph * 0.5 - 2.5, singlePaneW, 5);

    // Warm night interior factory/attic glow
    lit.ctx.fillStyle = p % 2 === 0 ? '#cfa05e' : '#b38548';
    lit.ctx.fillRect(px + 2, py + 4, singlePaneW - 4, ph * 0.5 - 8);
    lit.ctx.fillRect(px + 2, py + ph * 0.5 + 4, singlePaneW - 4, ph * 0.5 - 8);
  }

  // ---------------- Quadrant C (x: 0..256, y: 256..512): Sooted Chimney Brick & Terracotta Flue
  // Terracotta flue-pot rim band at top of quadrant (y: 256..288 -> v: 0.437..0.50)
  ctx.fillStyle = '#c88763';
  ctx.fillRect(0, 256, 256, 32);
  ctx.fillStyle = '#332b28';
  ctx.fillRect(0, 256, 256, 9);
  bump.ctx.fillStyle = '#c8c8c8';
  bump.ctx.fillRect(0, 256, 256, 32);
  rough.ctx.fillStyle = '#b6b6b6';
  rough.ctx.fillRect(0, 256, 256, 32);

  // Small-scale weathered chimney brick courses (y: 288..512 -> v: 0.00..0.437)
  ctx.fillStyle = '#bfb3a1'; // mortar bed
  ctx.fillRect(0, 288, 256, 224);
  bump.ctx.fillStyle = '#3a3a3a';
  bump.ctx.fillRect(0, 288, 256, 224);
  rough.ctx.fillStyle = '#e2e2e2';
  rough.ctx.fillRect(0, 288, 256, 224);

  const cRows = 16;
  const cCols = 8;
  const cH = 224 / cRows;
  const cW = 256 / cCols;
  for (let r = 0; r < cRows; r++) {
    const by = 288 + r * cH;
    const sootT = Math.max(0, 1 - r / 5.5); // heavy coal-soot charring near upper rim
    const off = (r % 2) * (cW * 0.5);
    for (let c = -1; c <= cCols; c++) {
      const bx = Math.max(0, c * cW + off + 1);
      const bw = Math.min(256, (c + 1) * cW + off - 1) - bx;
      if (bw <= 1) continue;
      const baseBrick = mixHex('#8e4f3e', '#c47b62', 0.2 + rng() * 0.68);
      ctx.fillStyle = sootT > 0.02 ? mixHex(baseBrick, '#262322', sootT * 0.78) : baseBrick;
      ctx.fillRect(bx, by + 1, bw, cH - 2);
      bump.ctx.fillStyle = '#c8c8c8';
      bump.ctx.fillRect(bx, by + 1, bw, cH - 2);
    }
  }

  // ---------------- Quadrant D (x: 256..512, y: 256..512): Slate Shingles, Belfry Stone & Verdigris Copper
  // Left sub-panel (x: 256..384 -> u: 0.50..0.75):
  //   Upper (y: 256..420 -> v: 0.18..0.50): Diamond/staggered dark steeple slate shingles
  ctx.fillStyle = '#8b929c';
  ctx.fillRect(256, 256, 128, 164);
  rough.ctx.fillStyle = '#9e9e9e';
  rough.ctx.fillRect(256, 256, 128, 164);
  const sRows = 14;
  const sH = 164 / sRows;
  for (let r = 0; r < sRows; r++) {
    const sy = 256 + r * sH;
    const off = (r % 2) * 8;
    for (let sx = 256 - off; sx < 382; sx += 16) {
      const x0 = Math.max(256, sx);
      const w0 = Math.min(384, sx + 14.5) - x0;
      if (w0 <= 1) continue;
      ctx.fillStyle = mixHex('#747c87', '#aeb6c2', 0.2 + rng() * 0.72);
      ctx.fillRect(x0, sy, w0, sH - 1.4);
      bump.ctx.fillStyle = '#c4c4c4';
      bump.ctx.fillRect(x0, sy, w0, sH - 1.6);
    }
    ctx.fillStyle = '#3b4048';
    ctx.fillRect(256, sy + sH - 1.4, 128, 1.4);
    bump.ctx.fillStyle = '#363636';
    bump.ctx.fillRect(256, sy + sH - 1.5, 128, 1.5);
  }

  //   Lower (y: 420..512 -> v: 0.00..0.18): Dressed ashlar belfry limestone courses
  ctx.fillStyle = '#757168';
  ctx.fillRect(256, 420, 128, 92);
  bump.ctx.fillStyle = '#484848';
  bump.ctx.fillRect(256, 420, 128, 92);
  rough.ctx.fillStyle = '#d8d8d8';
  rough.ctx.fillRect(256, 420, 128, 92);
  for (let r = 0; r < 5; r++) {
    const ay = 420 + r * 18.4;
    const off = (r % 2) * 16;
    for (let ax = 256 - off; ax < 382; ax += 32) {
      const x0 = Math.max(256, ax + 1);
      const w0 = Math.min(384, ax + 31) - x0;
      if (w0 <= 1) continue;
      ctx.fillStyle = mixHex('#a8a396', '#d2cdc0', 0.25 + rng() * 0.65);
      ctx.fillRect(x0, ay + 1, w0, 16.4);
      bump.ctx.fillStyle = '#cccccc';
      bump.ctx.fillRect(x0, ay + 1, w0, 16.4);
    }
  }

  // Right sub-panel (x: 384..512, y: 256..512 -> u: 0.75..1.00, v: 0.00..0.50): Verdigris Standing-Seam Copper
  ctx.fillStyle = '#86b5a5';
  ctx.fillRect(384, 256, 128, 256);
  rough.ctx.fillStyle = '#727272';
  rough.ctx.fillRect(384, 256, 128, 256);
  const seamCount = 16;
  const seamW = 128 / seamCount;
  for (let i = 0; i < seamCount; i++) {
    const cx = 384 + i * seamW;
    ctx.fillStyle = mixHex('#74a595', '#a6d2c3', 0.22 + rng() * 0.68);
    ctx.fillRect(cx + 1, 256, seamW - 2, 256);
    // Warm oxidised bronze-patina mottling bands
    ctx.fillStyle = 'rgba(98,86,66,0.22)';
    ctx.fillRect(cx + 1, 256 + (i % 3) * 44, seamW - 2, 52);
    // Standing rib seam + shadow
    ctx.fillStyle = '#c8ece0';
    ctx.fillRect(cx, 256, 1.3, 256);
    ctx.fillStyle = '#3d5c53';
    ctx.fillRect(cx + seamW - 1.2, 256, 1.2, 256);
    bump.ctx.fillStyle = '#9a9a9a';
    bump.ctx.fillRect(cx + 1.3, 256, seamW - 2.5, 256);
    bump.ctx.fillStyle = '#f4f4f4';
    bump.ctx.fillRect(cx, 256, 1.5, 256);
  }
  // Horizontal copper cross-lock seams
  for (let cy = 288; cy < 508; cy += 48) {
    ctx.fillStyle = '#496b61';
    ctx.fillRect(384, cy, 128, 1.6);
    bump.ctx.fillStyle = '#dcdcdc';
    bump.ctx.fillRect(384, cy, 128, 1.6);
  }

  return {
    map: texture(canvas, false, true),
    bump: texture(bump.canvas, false, false),
    roughness: texture(rough.canvas, false, false),
    lights: texture(lit.canvas, false, true),
  };
}

/**
 * 256x256 procedural PBR texture set for 1930s rooftop stair/elevator penthouses (`bulkheads`):
 * - Top half (y: 0..128 -> v: 0.50..1.00):
 *     - Left (x: 0..128 -> u: 0.00..0.50): Small-scale weathered common brick + tar base flashing skirt
 *     - Right (x: 128..256 -> u: 0.50..1.00): Brick wall with recessed Kalamine metal access door & louvered vent grille
 * - Bottom half (y: 128..256 -> v: 0.00..0.50): Seamed tarred sheet-metal penthouse roof cap
 */
function makeBulkheadTextures(): BulkheadTextureSet {
  const S = 256;
  const { canvas, ctx } = makeCanvas(S, S);
  const bump = makeCanvas(S, S);
  const rough = makeCanvas(S, S);
  const rng = mulberry32(193319);

  // Top half (y: 0..128): Weathered common brick + tar base flashing
  ctx.fillStyle = '#a89c8a';
  ctx.fillRect(0, 0, S, 128);
  bump.ctx.fillStyle = '#3c3c3c';
  bump.ctx.fillRect(0, 0, S, 128);
  rough.ctx.fillStyle = '#e0e0e0';
  rough.ctx.fillRect(0, 0, S, 128);

  const rows = 14;
  const cols = 12;
  const bh = 128 / rows;
  const bw = S / cols;
  for (let r = 0; r < rows; r++) {
    const by = r * bh;
    const off = (r % 2) * (bw * 0.5);
    for (let c = -1; c <= cols; c++) {
      const x0 = Math.max(0, c * bw + off + 0.9);
      const w0 = Math.min(S, (c + 1) * bw + off - 0.9) - x0;
      if (w0 <= 1) continue;
      ctx.fillStyle = mixHex('#724437', '#a66853', 0.2 + rng() * 0.7);
      ctx.fillRect(x0, by + 0.8, w0, bh - 1.6);
      bump.ctx.fillStyle = '#c4c4c4';
      bump.ctx.fillRect(x0, by + 0.8, w0, bh - 1.6);
    }
  }
  // Black tar base flashing skirt along bottom of walls (y: 110..128 -> v: 0.50..0.57)
  ctx.fillStyle = '#252628';
  ctx.fillRect(0, 111, S, 17);
  ctx.fillStyle = '#3d3f42';
  ctx.fillRect(0, 110, S, 2);
  bump.ctx.fillStyle = '#d8d8d8';
  bump.ctx.fillRect(0, 110, S, 18);
  rough.ctx.fillStyle = '#888888';
  rough.ctx.fillRect(0, 110, S, 18);

  // Kalamine sheet-metal rooftop access door on front wall half (x: 150..198, y: 26..124)
  ctx.fillStyle = '#b9b09f'; // concrete lintel
  ctx.fillRect(146, 18, 56, 8);
  bump.ctx.fillStyle = '#eeeeee';
  bump.ctx.fillRect(146, 18, 56, 8);

  ctx.fillStyle = '#2c3033'; // dark steel door frame
  ctx.fillRect(149, 26, 50, 98);
  ctx.fillStyle = '#535b5e'; // painted Kalamine metal door leaf
  ctx.fillRect(154, 31, 40, 91);
  bump.ctx.fillStyle = '#686868';
  bump.ctx.fillRect(154, 31, 40, 91);
  rough.ctx.fillStyle = '#707070';
  rough.ctx.fillRect(149, 26, 50, 98);

  // Recessed upper & lower door panels + brass/iron latch
  for (const [py, ph] of [[37, 34], [78, 36]] as const) {
    ctx.fillStyle = '#434a4d';
    ctx.fillRect(160, py, 28, ph);
    ctx.strokeStyle = '#6b7478';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(160, py, 28, ph);
    bump.ctx.fillStyle = '#484848';
    bump.ctx.fillRect(160, py, 28, ph);
  }
  ctx.fillStyle = '#202224';
  ctx.fillRect(188, 72, 4, 7);

  // Louvered cast-iron mechanical vent grille beside door (x: 208..242, y: 34..72)
  ctx.fillStyle = '#2f3235';
  ctx.fillRect(208, 34, 34, 38);
  rough.ctx.fillStyle = '#787878';
  rough.ctx.fillRect(208, 34, 34, 38);
  for (let ly = 38; ly < 69; ly += 5) {
    ctx.fillStyle = '#5f6569';
    ctx.fillRect(211, ly, 28, 2.2);
    ctx.fillStyle = '#181a1c';
    ctx.fillRect(211, ly + 2.2, 28, 2.0);
    bump.ctx.fillStyle = '#eaeaea';
    bump.ctx.fillRect(211, ly, 28, 2.2);
    bump.ctx.fillStyle = '#242424';
    bump.ctx.fillRect(211, ly + 2.2, 28, 2.0);
  }

  // Bottom half (y: 128..256 -> v: 0.00..0.50): Tarred standing-seam sheet-metal penthouse roof cap
  ctx.fillStyle = '#5d6064';
  ctx.fillRect(0, 128, S, 128);
  rough.ctx.fillStyle = '#8c8c8c';
  rough.ctx.fillRect(0, 128, S, 128);
  bump.ctx.fillStyle = '#989898';
  bump.ctx.fillRect(0, 128, S, 128);

  for (let sx = 0; sx < S; sx += 24) {
    ctx.fillStyle = mixHex('#505357', '#71757a', 0.25 + rng() * 0.6);
    ctx.fillRect(sx + 2, 128, 20, 128);
    ctx.fillStyle = '#8a8f94';
    ctx.fillRect(sx, 128, 2, 128);
    ctx.fillStyle = '#2c2e30';
    ctx.fillRect(sx + 22, 128, 2, 128);
    bump.ctx.fillStyle = '#f0f0f0';
    bump.ctx.fillRect(sx, 128, 2.2, 128);
  }
  // Tarred perimeter coping weld
  ctx.fillStyle = '#2d2f32';
  ctx.fillRect(0, 130, S, 5);
  ctx.fillRect(0, 249, S, 7);

  return {
    map: texture(canvas, false, true),
    bump: texture(bump.canvas, false, false),
    roughness: texture(rough.canvas, false, false),
  };
}

// ------------------------------------------------------------------ Bundle

export interface CityTextures {
  facades: FacadeTextureSet[];
  roof: THREE.Texture;
  rooftopProps: RooftopPropAtlas;
  bulkhead: BulkheadTextureSet;
  storefront: { map: THREE.Texture; lights: THREE.Texture };
  bladeSigns: { map: THREE.Texture; lights: THREE.Texture; cols: number };
  rubble: THREE.Texture;
  plinth: THREE.Texture;
  signs: SignAtlas;
  pavement: THREE.Texture;
  kerb: THREE.Texture;
}

let cached: CityTextures | null = null;

export interface CityArt {
  facades: ({ map: THREE.Texture; lights: THREE.Texture } | null)[];
  roof: THREE.Texture | null;
  storefront: { map: THREE.Texture; lights: THREE.Texture } | null;
  storefronts?: Partial<Record<string, { map: THREE.Texture; lights: THREE.Texture }>>;
  plinth: THREE.Texture | null;
  pavement: THREE.Texture | null;
  kerb: THREE.Texture | null;
  awning: THREE.Texture | null;
  sawtooth: THREE.Texture | null;
  signs: SignAtlas | null;
  road: HTMLImageElement | null;
}

const ART_CITY = `${import.meta.env.BASE_URL}art/city/`;

const SIGN_FILES = ['sign-green', 'sign-oxblood', 'sign-navy', 'sign-walnut', 'sign-olive', 'sign-plum'];

function loadTexture(file: string, repeat = true): Promise<THREE.Texture | null> {
  return new THREE.TextureLoader()
    .loadAsync(ART_CITY + file)
    .then((t) => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 8;
      t.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      limitTextureSize(t, textureLimit(readTextureQuality()));
      return t;
    })
    .catch(() => null);
}

function loadImageFile(file: string): Promise<HTMLImageElement | null> {
  if (typeof Image === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = ART_CITY + file;
  });
}

let artLoading: Promise<CityArt> | null = null;

const derivedSurfaceCache = new WeakMap<THREE.Texture, { bump: THREE.Texture; roughness: THREE.Texture } | null>();

/**
 * Derives matching runtime bump & roughness maps from a loaded albedo image:
 * dark window glazing becomes smooth/glossy while brick and stone stay matte.
 */
export function deriveImageSurfaceMaps(tex: THREE.Texture): { bump: THREE.Texture; roughness: THREE.Texture } | null {
  if (derivedSurfaceCache.has(tex)) return derivedSurfaceCache.get(tex) ?? null;
  if (typeof document === 'undefined') {
    derivedSurfaceCache.set(tex, null);
    return null;
  }
  const img = tex.image as CanvasImageSource & { width?: number; height?: number } | undefined;
  if (!img || !img.width || !img.height) {
    derivedSurfaceCache.set(tex, null);
    return null;
  }
  const size = 256;
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = size;
  srcCanvas.height = size;
  const srcCtx = srcCanvas.getContext('2d');
  if (!srcCtx) {
    derivedSurfaceCache.set(tex, null);
    return null;
  }
  srcCtx.drawImage(img, 0, 0, size, size);
  const src = srcCtx.getImageData(0, 0, size, size).data;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bumpCtx = bumpCanvas.getContext('2d')!;
  const bumpImg = bumpCtx.createImageData(size, size);

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const roughCtx = roughCanvas.getContext('2d')!;
  const roughImg = roughCtx.createImageData(size, size);

  for (let i = 0; i < src.length; i += 4) {
    const lum = Math.round(0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2]);
    // Recessed dark glazing is smooth (~0.24..0.34); masonry is matte (~0.82..0.95).
    const rough = lum < 68
      ? Math.round(62 + (lum / 68) * 24)
      : Math.round(212 + Math.min(30, ((lum - 68) / 187) * 30));
    bumpImg.data[i] = bumpImg.data[i + 1] = bumpImg.data[i + 2] = lum;
    bumpImg.data[i + 3] = 255;
    roughImg.data[i] = roughImg.data[i + 1] = roughImg.data[i + 2] = rough;
    roughImg.data[i + 3] = 255;
  }
  bumpCtx.putImageData(bumpImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);

  const bump = new THREE.CanvasTexture(bumpCanvas);
  bump.wrapS = bump.wrapT = THREE.RepeatWrapping;
  bump.colorSpace = THREE.NoColorSpace;
  bump.needsUpdate = true;

  const roughness = new THREE.CanvasTexture(roughCanvas);
  roughness.wrapS = roughness.wrapT = THREE.RepeatWrapping;
  roughness.colorSpace = THREE.NoColorSpace;
  roughness.needsUpdate = true;

  const out = { bump, roughness };
  derivedSurfaceCache.set(tex, out);
  return out;
}

/**
 * Unified painted 1930s city art: maps all 20 upper-storey facade slots (`0..19`)
 * and the ground plinth to non-white orthographic images while keeping all 13
 * existing ground-floor storefronts intact.
 */
export function loadIllustratedCityArt(): Promise<CityArt> {
  if (artLoading) return artLoading;
  artLoading = (async () => {
    const facadeStems: string[] = [
      'red-brick',         // 0: redBrick
      'brown-brick',       // 1: brownBrick
      'buff-brick',        // 2: buffBrick
      'limestone',         // 3: limestone
      'stucco',            // 4: stucco
      'limestone',         // 5: church
      'dark-granite',      // 6: darkGranite
      'terracotta-deco',   // 7: terracottaDeco
      'sooted-brick',      // 8: sootedBrick
      'painted-clapboard', // 9: paintedClapboard
      'amber-brick',       // 10: glazedBrick (warm amber brick replacing white)
      'cast-iron',         // 11: castIronLoft
      'chicago-brick',     // 12: chicagoCommonBrick
      'brown-brick',       // 13: brownstoneRow
      'art-deco',          // 14: artDecoLimestone
      'tapestry-brick',    // 15: tapestryBrick
      'terracotta-deco',   // 16: creamTerraCotta
      'cast-iron',         // 17: industrialSteelSash
      'limestone',         // 18: beauxArtsAshlar
      'sooted-brick',      // 19: ghostSignBrick
    ];
    const storefrontStems = ['', '-market', '-deco', '-cafe', '-nightlife', '-financial', '-service', '-pawnshop', '-apothecary', '-boutique', '-poolhall', '-firehouse', '-hotel'];
    const styleNames = ['classicDisplay', 'provisionMarket', 'artDecoGlazed', 'cafeBistro', 'nightlifeLobby', 'financialStone', 'serviceBay', 'pawnSecured', 'apothecarySoda', 'luxuryBoutique', 'poolParlor', 'fireEngineBay', 'hotelCanopy'];
    const facadeLoads = facadeStems.flatMap(stem => [loadTexture(`illustrated-facade-${stem}.jpg`), loadTexture(`facade-${stem}-lit.png`)]);
    const storefrontLoads = storefrontStems.flatMap(s => [loadTexture(`illustrated-storefront${s}.jpg`), loadTexture(`storefront${s}-lit.png`)]);
    const [facadeResults, storefrontResults, plinth, awning, sawtooth, ...boards] = await Promise.all([
      Promise.all(facadeLoads),
      Promise.all(storefrontLoads),
      loadTexture('illustrated-plinth-limestone.jpg'),
      loadTexture('awning.png'),
      loadTexture('sawtooth-glazing.jpg'),
      ...SIGN_FILES.map((f) => loadImageFile(`${f}.jpg`)),
      loadImageFile('sign-civic.jpg'),
      loadImageFile('sign-industrial.jpg'),
    ]);
    const facades: CityArt['facades'] = FACADE_PALETTES.map((_, index) => {
      const map = facadeResults[index * 2] as THREE.Texture | null;
      const lights = facadeResults[index * 2 + 1] as THREE.Texture | null;
      return map && lights ? { map, lights } : null;
    });
    const storefronts: Partial<Record<string, { map: THREE.Texture; lights: THREE.Texture }>> = {};
    styleNames.forEach((style, i) => {
      const map = storefrontResults[i * 2] as THREE.Texture | null;
      const lights = storefrontResults[i * 2 + 1] as THREE.Texture | null;
      if (map && lights) storefronts[style] = { map, lights };
    });
    const styles = boards.slice(0, SIGN_FILES.length) as (HTMLImageElement | null)[];
    const civic = boards[SIGN_FILES.length] as HTMLImageElement | null;
    const industrial = boards[SIGN_FILES.length + 1] as HTMLImageElement | null;
    const signs = civic && industrial && styles.every(Boolean) ? makeSignAtlas({ styles: styles as HTMLImageElement[], civic, industrial }) : null;
    const classic = storefronts.classicDisplay ?? null;
    return { facades, storefront: classic, storefronts, pavement: null, road: null, roof: null, plinth, kerb: null, awning, sawtooth, signs };
  })();
  return artLoading;
}

export const loadCityArt = loadIllustratedCityArt;

/** Built once per page, shared by every renderer instance via TextureOwner clones. */
export function cityTextures(): CityTextures {
  if (cached) return cached;
  cached = {
    facades: FACADE_PALETTES.map((p, i) => {
      const f = p.name === 'church' ? makeChurchFacade(p) : makeFacade(p, 1000 + i * 977);
      return { ...f, palette: p };
    }),
    roof: makeRoof(),
    rooftopProps: makeRooftopPropAtlas(),
    bulkhead: makeBulkheadTextures(),
    storefront: makeStorefront(),
    bladeSigns: makeBladeSignAtlas(),
    rubble: makeRubbleTexture(),
    plinth: makePlinth(),
    signs: makeSignAtlas(),
    pavement: makePavement(),
    kerb: makeKerb(),
  };
  return cached;
}
