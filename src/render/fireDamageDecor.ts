import * as THREE from 'three';
import type { fireDamageStage } from '../sim/buildingDamage';
import { patchInstancedUv } from './materialUv';
import { InstancePool } from './pool';
import type { Mass } from './profile';
import { TextureOwner } from './textureOwnership';
import { limitTextureSize, readTextureQuality, textureLimit } from './textureQuality';
import { makeHeadlessCanvas } from './textures';
import { KERB_H, STOREY_H, mulberry32, r01 } from './util';

interface DamageTemplates {
  decalMap: THREE.Texture;
  decalBump: THREE.Texture;
  boardMap: THREE.Texture;
  noticeMap: THREE.Texture;
}

let cachedDamageTemplates: DamageTemplates | null = null;

function createDamageCanvas(w: number, h: number) {
  if (typeof document !== 'undefined') {
    const el = document.createElement('canvas');
    el.width = w; el.height = h;
    const c = el.getContext('2d');
    if (c) return { canvas: el as HTMLCanvasElement | { width: number; height: number; data: Uint8Array }, ctx: c };
  }
  return makeHeadlessCanvas(w, h);
}

function wrapTex(
  canvas: HTMLCanvasElement | { width: number; height: number; data: Uint8Array },
  srgb: boolean,
  repeat = false,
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
  t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.anisotropy = 8;
  limitTextureSize(t, textureLimit(readTextureQuality()));
  return t;
}

/**
 * Builds and caches at module level:
 * 1. `1024×512` 4-Quadrant RGBA + Bump Battle & Fire Damage Atlas:
 *    - Tile A (top-left, `uv = [0.5, 0.5, 0, 0.5]`): Tommy-Gun Drive-By bullet stitch & shattered plate glass
 *    - Tile B (top-right, `uv = [0.5, 0.5, 0.5, 0.5]`): Dynamite / bomb blast star scorch & structural masonry cracks
 *    - Tile C (bottom-left, `uv = [0.5, 0.5, 0, 0]`): Arson V-shaped window smoke plumes & charred sashes
 *    - Tile D (bottom-right, `uv = [0.5, 0.5, 0.5, 0]`): Blast-scorched / ash-strewn ground ruin crater slab
 * 2. `256×128` weathered wood-grain plank texture with nail heads
 * 3. `1024×256` 4-slot 1930s handbill notice atlas
 */
function getDamageTemplates(): DamageTemplates {
  if (cachedDamageTemplates) return cachedDamageTemplates;

  // --- 1. 1024x512 4-Quadrant Damage Decal Atlas + Bump
  const W = 1024, H = 512, TW = 512, TH = 256;
  const decal = createDamageCanvas(W, H);
  const bump = createDamageCanvas(W, H);
  const ctx = decal.ctx;
  const bctx = bump.ctx;
  ctx.clearRect(0, 0, W, H);
  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, W, H);
  const rng = mulberry32(19290214); // St. Valentine's Day 1929 deterministic seed

  // TILE A (canvas top-left x:0..512, y:0..256 -> UV [0.5, 0.5, 0.0, 0.5]):
  // Tommy-Gun Drive-By bullet stitching + spiderweb shattered plate glass!
  ctx.save();
  for (const [paneX, paneW] of [[44, 190], [276, 190]] as const) {
    const paneY = 74, paneH = 146;
    // Jagged dark shattered glass void
    ctx.fillStyle = 'rgba(12, 15, 20, 0.86)';
    ctx.beginPath();
    ctx.moveTo(paneX + 26, paneY + 34);
    ctx.lineTo(paneX + paneW * 0.52, paneY + 14);
    ctx.lineTo(paneX + paneW - 22, paneY + 48);
    ctx.lineTo(paneX + paneW - 34, paneY + paneH - 22);
    ctx.lineTo(paneX + 38, paneY + paneH - 18);
    ctx.closePath();
    ctx.fill();
    // Pale jagged glass shards & radial spiderweb fracture lines
    ctx.strokeStyle = 'rgba(218, 230, 238, 0.78)';
    ctx.lineWidth = 2;
    const cx = paneX + paneW * 0.48, cy = paneY + paneH * 0.46;
    for (let ray = 0; ray < 14; ray++) {
      const ang = (ray / 14) * Math.PI * 2 + rng() * 0.25;
      const len = 38 + rng() * 58;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(ang) * len, cy + Math.sin(ang) * len);
      ctx.stroke();
    }
  }
  // Diagonal .45 ACP Thompson SMG bullet-hole stitching lines across fascia & lower masonry
  for (let pass = 0; pass < 2; pass++) {
    const yStart = pass === 0 ? 52 : 168;
    const slope = pass === 0 ? -0.07 : 0.05;
    for (let x = 28; x < TW - 28; x += 17 + rng() * 9) {
      const y = yStart + (x - 256) * slope + (rng() - 0.5) * 10;
      // Pale chipped limestone/mortar spall halo
      ctx.fillStyle = 'rgba(224, 214, 194, 0.88)';
      ctx.beginPath(); ctx.arc(x, y, 5.2, 0, Math.PI * 2); ctx.fill();
      // Deep dark bullet entry hole
      ctx.fillStyle = 'rgba(18, 15, 14, 0.96)';
      ctx.beginPath(); ctx.arc(x, y, 2.7, 0, Math.PI * 2); ctx.fill();
      bctx.fillStyle = '#181818';
      bctx.fillRect(x - 3, y - 3, 6, 6);
    }
  }
  ctx.restore();

  // TILE B (canvas top-right x:512..1024, y:0..256 -> UV [0.5, 0.5, 0.5, 0.5]):
  // Dynamite / Bomb Blast Star Scorch & Structural Stepped Masonry Cracks!
  ctx.save();
  ctx.translate(TW, 0);
  const bx = TW * 0.5, by = TH - 18;
  const blastGrad = ctx.createRadialGradient(bx, by, 8, bx, by - 40, 210);
  blastGrad.addColorStop(0, 'rgba(14, 12, 11, 0.94)');
  blastGrad.addColorStop(0.45, 'rgba(28, 23, 20, 0.68)');
  blastGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = blastGrad;
  ctx.fillRect(16, 8, TW - 32, TH - 8);
  // Radial powder-flash rays
  ctx.strokeStyle = 'rgba(18, 15, 13, 0.72)';
  for (let r = 0; r < 15; r++) {
    const ang = -Math.PI * (0.08 + (r / 14) * 0.84);
    const len = 95 + rng() * 130;
    ctx.lineWidth = 3 + rng() * 5;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(bx + Math.cos(ang) * len, by + Math.sin(ang) * len);
    ctx.stroke();
  }
  // Spalled exposed red-brick patches where stone veneer blew off
  for (let p = 0; p < 8; p++) {
    const px = 90 + rng() * (TW - 180), py = 60 + rng() * (TH - 95);
    const pw = 28 + rng() * 44, ph = 18 + rng() * 28;
    ctx.fillStyle = 'rgba(208, 198, 178, 0.75)';
    ctx.fillRect(px - 3, py - 3, pw + 6, ph + 6);
    ctx.fillStyle = 'rgba(116, 54, 38, 0.9)';
    ctx.fillRect(px, py, pw, ph);
    bctx.fillStyle = '#383838';
    bctx.fillRect(TW + px, py, pw, ph);
  }
  // Jagged stepped structural mortar cracks climbing 1-2 storeys
  ctx.strokeStyle = 'rgba(16, 14, 12, 0.92)';
  ctx.lineWidth = 3.2;
  for (const startX of [130, 256, 382]) {
    let cx2 = startX, cy2 = TH - 10;
    ctx.beginPath();
    ctx.moveTo(cx2, cy2);
    for (let s = 0; s < 12; s++) {
      cx2 += (rng() - 0.5) * 26;
      cy2 -= 14 + rng() * 12;
      ctx.lineTo(cx2, cy2);
    }
    ctx.stroke();
  }
  ctx.restore();

  // TILE C (canvas bottom-left x:0..512, y:256..512 -> UV [0.5, 0.5, 0.0, 0.0]):
  // Arson Oily V-Shaped Window Smoke Plumes & Blistered/Charred Sashes!
  ctx.save();
  ctx.translate(0, TH);
  for (let k = 0; k < 4; k++) {
    const wx = ((k + 0.5) / 4) * TW;
    // Charred window head & blistered frame
    ctx.fillStyle = 'rgba(18, 14, 12, 0.92)';
    ctx.fillRect(wx - 28, TH * 0.48, 56, 72);
    ctx.strokeStyle = 'rgba(56, 38, 26, 0.88)';
    ctx.lineWidth = 4;
    ctx.strokeRect(wx - 30, TH * 0.48, 60, 72);
    // Billowing V-shaped oily soot plume rising above window lintel
    const plume = ctx.createRadialGradient(wx, TH * 0.48, 6, wx, TH * 0.18, 105);
    plume.addColorStop(0, 'rgba(12, 10, 9, 0.92)');
    plume.addColorStop(0.5, 'rgba(24, 20, 18, 0.58)');
    plume.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = plume;
    ctx.beginPath();
    ctx.moveTo(wx - 24, TH * 0.50);
    ctx.lineTo(wx - 68, 6);
    ctx.lineTo(wx + 68, 6);
    ctx.lineTo(wx + 24, TH * 0.50);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // TILE D (canvas bottom-right x:512..1024, y:256..512 -> UV [0.5, 0.5, 0.5, 0.0]):
  // Blast-Scorched / Ash-Strewn Ground Ruin Crater Slab!
  ctx.save();
  ctx.translate(TW, TH);
  const rx = TW / 2, ry = TH / 2;
  const crater = ctx.createRadialGradient(rx, ry, 18, rx, ry, TW * 0.47);
  crater.addColorStop(0, 'rgba(18, 16, 15, 0.95)');
  crater.addColorStop(0.55, 'rgba(44, 39, 34, 0.82)');
  crater.addColorStop(0.85, 'rgba(86, 78, 68, 0.48)');
  crater.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = crater;
  ctx.fillRect(0, 0, TW, TH);
  for (let i = 0; i < 220; i++) {
    const a = rng() * Math.PI * 2, rad = rng() * (TW * 0.42);
    const sx = rx + Math.cos(a) * rad, sy = ry + Math.sin(a) * rad * 0.48;
    ctx.fillStyle = i % 3 === 0 ? 'rgba(168,158,140,0.65)' : i % 2 === 0 ? 'rgba(112,54,38,0.7)' : 'rgba(20,18,16,0.8)';
    ctx.fillRect(sx, sy, 3 + rng() * 8, 2 + rng() * 6);
  }
  ctx.restore();

  // --- 2. 256x128 Weathered Wood-Grain Plank Texture
  const board = createDamageCanvas(256, 128);
  board.ctx.fillStyle = '#6f5538';
  board.ctx.fillRect(0, 0, 256, 128);
  for (let row = 0; row < 4; row++) {
    const py = row * 32;
    const tone = Math.round((rng() - 0.5) * 22);
    board.ctx.fillStyle = `rgb(${112 + tone},${84 + tone},${54 + Math.round(tone * 0.7)})`;
    board.ctx.fillRect(0, py + 1, 256, 29);
    for (let g = 4; g < 28; g += 4) {
      board.ctx.fillStyle = g % 8 === 0 ? 'rgba(38,24,12,0.36)' : 'rgba(176,142,98,0.18)';
      board.ctx.fillRect(0, py + g, 256, 1.5);
    }
    board.ctx.fillStyle = '#1f1c19';
    for (const nx of [12, 240]) {
      board.ctx.fillRect(nx, py + 7, 4, 4);
      board.ctx.fillRect(nx, py + 20, 4, 4);
    }
  }

  // --- 3. 1024x256 4-Slot 1930s Handbill Notice Atlas (2x2 quadrants)
  const notice = createDamageCanvas(1024, 256);
  const notices: [string, string][] = [
    ['CLOSED FOR REPAIRS', 'TEMPORARILY SHUT'],
    ['CONDEMNED', 'BY ORDER OF FIRE MARSHAL'],
    ['UNDER REPAIR', 'CONTRACTORS AT WORK'],
    ['PADLOCKED', 'U.S. PROHIBITION BUREAU'],
  ];
  notices.forEach(([title, sub], idx) => {
    const col = idx % 2, row = Math.floor(idx / 2);
    const ox = col * 512, oy = row * 128;
    notice.ctx.fillStyle = '#ded2b4';
    notice.ctx.fillRect(ox, oy, 512, 128);
    notice.ctx.strokeStyle = '#3b3126';
    notice.ctx.lineWidth = 4;
    notice.ctx.strokeRect(ox + 8, oy + 8, 496, 112);
    notice.ctx.fillStyle = idx === 1 ? '#5e1a16' : '#262019';
    notice.ctx.textAlign = 'center';
    notice.ctx.font = 'bold 34px Georgia, serif';
    notice.ctx.fillText(title, ox + 256, oy + 58);
    notice.ctx.font = 'bold 19px Georgia, serif';
    notice.ctx.fillText(sub, ox + 256, oy + 94);
  });

  cachedDamageTemplates = {
    decalMap: wrapTex(decal.canvas, true, false),
    decalBump: wrapTex(bump.canvas, false, false),
    boardMap: wrapTex(board.canvas, true, true),
    noticeMap: wrapTex(notice.canvas, true, false),
  };
  return cachedDamageTemplates;
}

/**
 * Static, instanced 1930s battle-damage & fire-damage decals, weathered wood-grain
 * boarding, pasted handbills, repair scaffolding, and bombed-ruin ash slabs.
 */
export class FireDamageDecor {
  readonly pools: InstancePool[];
  private dummy = new THREE.Object3D();
  private uv = new THREE.Vector4();

  constructor(owner: TextureOwner, capacity: number) {
    const tpl = getDamageTemplates();
    const decalMap = owner.clone(tpl.decalMap);
    const decalBump = owner.clone(tpl.decalBump);
    const boardMap = owner.clone(tpl.boardMap);
    const noticeMap = owner.clone(tpl.noticeMap);

    const plane = new THREE.PlaneGeometry(1, 1);
    plane.translate(0, 0.5, 0);
    const stainMat = new THREE.MeshStandardMaterial({
      map: decalMap,
      bumpMap: decalBump,
      bumpScale: 0.08,
      roughness: 0.92,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    patchInstancedUv(stainMat);
    const stain = new InstancePool(plane, stainMat, capacity * 16, { uv: true });

    const boards = new InstancePool(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ map: boardMap, roughness: 0.94 }),
      capacity * 10,
      { castShadow: true },
    );
    const rails = new InstancePool(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: 0x5c6668, roughness: 0.82, metalness: 0.2 }),
      capacity * 10,
      { castShadow: true },
    );

    const signMat = new THREE.MeshStandardMaterial({
      map: noticeMap,
      roughness: 0.95,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    patchInstancedUv(signMat);
    const signPlane = new THREE.PlaneGeometry(1, 1);
    const signs = new InstancePool(signPlane, signMat, capacity * 2, { uv: true });
    signPlane.dispose();

    const groundPlane = new THREE.PlaneGeometry(1, 1);
    groundPlane.rotateX(-Math.PI / 2);
    const ruinMat = new THREE.MeshStandardMaterial({
      map: owner.clone(tpl.decalMap),
      roughness: 0.98,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    patchInstancedUv(ruinMat);
    const ruinSlabs = new InstancePool(groundPlane, ruinMat, capacity * 2, { uv: true, receiveShadow: true });

    this.pools = [stain, boards, rails, signs, ruinSlabs];
  }

  private place(
    pool: InstancePool,
    x: number,
    z: number,
    yaw: number,
    dx: number,
    y: number,
    dz: number,
    w: number,
    h: number,
    d: number,
    turn = 0,
    roll = 0,
  ): void {
    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    this.dummy.position.set(x + dx * cos + dz * sin, KERB_H + y, z - dx * sin + dz * cos);
    this.dummy.rotation.set(0, yaw + turn, roll);
    this.dummy.scale.set(w, h, d);
    this.dummy.updateMatrix();
    pool.push(this.dummy.matrix, undefined, this.uv);
  }

  /** Arson / fire damage: Tile C V-shaped window smoke plumes, charred boarding & Fire Marshal / Repair notices. */
  add(
    masses: Mass[],
    x: number,
    z: number,
    yaw: number,
    stage: NonNullable<ReturnType<typeof fireDamageStage>>,
    lowered: boolean,
  ): void {
    const [stain, boards, rails, signs] = this.pools;
    // Tile C: bottom-left quadrant (u: 0..0.5, v: 0..0.5)
    this.uv.set(0.5, 0.5, 0, 0);
    for (const m of masses) {
      for (let face = 0; face < 4; face++) {
        const angle = face * Math.PI / 2, front = face % 2 === 0;
        this.place(
          stain, x, z, yaw,
          m.dx + Math.sin(angle) * (m.w / 2 + 0.065),
          m.y,
          m.dz + Math.cos(angle) * (m.d / 2 + 0.065),
          front ? m.w : m.d, m.h, 1, angle,
        );
      }
    }
    const m = masses[0], front = m.dz + m.d / 2 + 0.16, bh = lowered ? 0.78 : 1.65;
    const plankW = Math.min(3.4, m.w * 0.28);
    if (stage === 'scorched') {
      // Freshly burned: emergency crooked planks across gutted shopfront + Fire Marshal notice (col=1,row=0 => u=0.5,v=0)
      for (const dx of [-0.26, 0.26]) {
        this.place(boards, x, z, yaw, m.dx + m.w * dx, bh - 0.14, front, plankW, 0.22, 0.11, 0, 0.08 * Math.sign(dx));
      }
      this.uv.set(0.5, 0.5, 0.5, 0);
      this.place(signs, x, z, yaw, m.dx, lowered ? 0.73 : 2.55, front + 0.10, Math.min(4.0, m.w * 0.55), 0.58, 1);
      return;
    }
    for (const dx of [-0.3, 0, 0.3]) {
      this.place(boards, x, z, yaw, m.dx + m.w * dx, bh - 0.22, front, plankW, 0.24, 0.12, 0, 0.04 * (dx || 1));
      this.place(boards, x, z, yaw, m.dx + m.w * dx, bh + 0.22, front, plankW, 0.24, 0.12, 0, -0.03 * (dx || -1));
      if (!lowered) {
        this.place(boards, x, z, yaw, m.dx + m.w * dx, bh, front + 0.03, plankW * 0.96, 0.18, 0.10, 0, 0.24);
      }
    }
    // Notice slot: 'awaiting-repair' -> CONDEMNED (col=1,row=1 => u=0.5,v=0.5), 'repairing' -> UNDER REPAIR (col=0,row=0 => u=0,v=0)
    if (stage === 'repairing') this.uv.set(0.5, 0.5, 0, 0);
    else this.uv.set(0.5, 0.5, 0.5, 0.5);
    this.place(signs, x, z, yaw, m.dx, lowered ? 0.73 : 2.65, front + 0.10, Math.min(4.2, m.w * 0.58), 0.62, 1);

    if (stage !== 'repairing') return;
    const height = lowered ? 1.25 : Math.max(...masses.map(body => body.y + body.h)) + 0.3;
    for (const dx of [-0.45, 0, 0.45]) this.place(rails, x, z, yaw, m.dx + dx * m.w, height / 2, front + 0.7, 0.10, height, 0.10);
    for (let y = lowered ? 0.9 : 2.4; y < height; y += STOREY_H) {
      this.place(rails, x, z, yaw, m.dx, y, front + 0.7, m.w * 0.92, 0.10, 0.10);
    }
  }

  /** Tile A: Tommy-Gun Drive-By bullet stitching, shattered plate glass & hasty diagonal patch planks! */
  addDriveByDamage(
    buildingId: number,
    masses: Mass[],
    baseHeight: number,
    x: number,
    z: number,
    yaw: number,
    lowered: boolean,
  ): void {
    if (!masses.length) return;
    const [stain, boards] = this.pools;
    const m0 = masses[0];
    const h = lowered ? Math.min(1.25, m0.h) : Math.min(m0.h, Math.max(3.2, baseHeight + 0.8));
    // Tile A: top-left quadrant (u: 0..0.5, v: 0.5..1.0)
    this.uv.set(0.5, 0.5, 0, 0.5);
    this.place(stain, x, z, yaw, m0.dx, 0.08, m0.dz + m0.d / 2 + 0.072, m0.w * 0.94, h, 1, 0);
    // Side-wall raking bullet spray on one street-corner return
    const sideFace = r01(buildingId, 131) < 0.5 ? 1 : 3;
    const angle = sideFace * Math.PI / 2;
    this.place(
      stain, x, z, yaw,
      m0.dx + Math.sin(angle) * (m0.w / 2 + 0.07),
      0.12,
      m0.dz + m0.d * 0.18,
      Math.min(m0.d * 0.55, 6.5),
      h * 0.85,
      1,
      angle,
    );
    // Hasty diagonal rough-sawn patch planks nailed across shot-out display glass
    const front = m0.dz + m0.d / 2 + 0.13;
    const patchY = lowered ? 0.68 : Math.min(1.55, h * 0.45);
    const plankW = Math.min(2.8, m0.w * 0.28);
    for (const side of [-0.26, 0.26]) {
      this.place(boards, x, z, yaw, m0.dx + m0.w * side, patchY, front, plankW, 0.19, 0.09, 0, side > 0 ? 0.28 : -0.24);
    }
  }

  /** Tile B: Dynamite / Smash-Up / Bomb Blast Star Scorch, Masonry Cracks, Crooked Planks & CLOSED FOR REPAIRS! */
  addBlastDamage(
    buildingId: number,
    masses: Mass[],
    baseHeight: number,
    x: number,
    z: number,
    yaw: number,
    lowered: boolean,
  ): void {
    if (!masses.length) return;
    const [stain, boards, , signs] = this.pools;
    const m0 = masses[0];
    const scarH = lowered ? Math.min(1.3, m0.h) : Math.min(m0.h, Math.max(STOREY_H * 1.65, baseHeight + 2.4));
    // Tile B: top-right quadrant (u: 0.5..1.0, v: 0.5..1.0)
    this.uv.set(0.5, 0.5, 0.5, 0.5);
    this.place(stain, x, z, yaw, m0.dx, 0.02, m0.dz + m0.d / 2 + 0.07, m0.w * 0.96, scarH, 1, 0);
    for (const face of [1, 3]) {
      const angle = face * Math.PI / 2;
      this.place(
        stain, x, z, yaw,
        m0.dx + Math.sin(angle) * (m0.w / 2 + 0.068),
        0.02,
        m0.dz,
        m0.d * 0.72,
        scarH * 0.82,
        1,
        angle,
      );
    }
    const front = m0.dz + m0.d / 2 + 0.15;
    const bh = lowered ? 0.74 : 1.55;
    const plankW = Math.min(3.2, m0.w * 0.28);
    for (const dx of [-0.28, 0, 0.28]) {
      const tilt = (r01(buildingId, 140 + Math.round(dx * 10)) - 0.5) * 0.22;
      this.place(boards, x, z, yaw, m.dxWith(m0, dx), bh - 0.18, front, plankW, 0.22, 0.11, 0, tilt);
      if (!lowered) {
        this.place(boards, x, z, yaw, m.dxWith(m0, dx), bh + 0.22, front, plankW, 0.22, 0.11, 0, -tilt * 1.2);
      }
    }
    // Notice slot: 'CLOSED FOR REPAIRS' (col=0, row=1 => u=0, v=0.5)
    this.uv.set(0.5, 0.5, 0, 0.5);
    this.place(signs, x, z, yaw, m0.dx, lowered ? 0.70 : 2.55, front + 0.09, Math.min(4.0, m0.w * 0.55), 0.58, 1);
  }

  /** Tile D: Blast-scorched, ash-strewn ground crater decal laid under destroyed building footprints. */
  addRuinScorch(width: number, depth: number, x: number, z: number, yaw: number): void {
    const ruinSlabs = this.pools[4];
    if (!ruinSlabs) return;
    // Tile D: bottom-right quadrant (u: 0.5..1.0, v: 0.0..0.5)
    this.uv.set(0.5, 0.5, 0.5, 0);
    this.dummy.position.set(x, KERB_H + 0.024, z);
    this.dummy.rotation.set(0, yaw, 0);
    this.dummy.scale.set(width * 1.08, 1, depth * 1.08);
    this.dummy.updateMatrix();
    ruinSlabs.push(this.dummy.matrix, undefined, this.uv);
  }
}

const m = {
  dxWith(m0: Mass, frac: number): number {
    return m0.dx + m0.w * frac;
  },
};
