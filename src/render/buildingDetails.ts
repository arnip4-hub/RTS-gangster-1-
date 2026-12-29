/**
 * Reusable 1930s procedural 3D architectural relief & rooftop modular geometries.
 * Every geometry is built via MeshBuilder with vertex colors and clean normals so
 * it batches into a single InstancedMesh draw call across the entire city.
 */

import * as THREE from 'three';
import { MeshBuilder, type RGB } from './architecture';
import { interiorLinearRgb } from './interiorMaterials';
import { ORNAMENT_PALETTE, ornamentRgb } from './ornamentLayout';

const STONE_LIGHT: RGB = interiorLinearRgb(0xc8bc9e);
const STONE_MID: RGB = interiorLinearRgb(0xad9f82);
const STONE_DARK: RGB = interiorLinearRgb(0x7e725c);
const GLASS_DARK: RGB = interiorLinearRgb(0x182128);
const IRON_DARK: RGB = interiorLinearRgb(0x202426);
const IRON_MID: RGB = interiorLinearRgb(0x3a4042);
const BRONZE: RGB = interiorLinearRgb(0x6e5636);
const COPPER: RGB = ornamentRgb(ORNAMENT_PALETTE.copper);
const COPPER_DARK: RGB = interiorLinearRgb(0x3b5752);
const PAPER_WHITE: RGB = interiorLinearRgb(0xded9cc);
const WOOD_PALLET: RGB = interiorLinearRgb(0x6c4f33);

/**
 * Procedural 128×128 dressed ashlar limestone grain & bump relief DataTextures so
 * 3D architectural relief pools (bay windows, chamfers, quoins, plinths, portals)
 * carry authentic carved masonry micro-detail rather than flat plastic shading.
 */
export function createDressedStoneTextures(): { albedo: THREE.DataTexture; bump: THREE.DataTexture } {
  const S = 128;
  const albedo = new Uint8Array(S * S * 4);
  const bump = new Uint8Array(S * S * 4);
  const courseH = 16;
  const blockW = 32;
  for (let y = 0; y < S; y++) {
    const row = Math.floor(y / courseH);
    const ly = y % courseH;
    for (let x = 0; x < S; x++) {
      const sx = (x + (row % 2) * (blockW / 2)) % S;
      const col = Math.floor(sx / blockW);
      const lx = sx % blockW;
      const joint = ly === 0 || lx === 0;
      const blockHash = ((Math.imul(col + 7, 73856093) ^ Math.imul(row + 13, 19349663)) >>> 0) % 19;
      const grain = ((Math.imul(x + 3, 83492791) ^ Math.imul(y + 11, 2971215073)) >>> 0) % 15;
      const shade = joint ? 196 : Math.min(255, 224 + blockHash - 6 + Math.floor(grain * 0.6));
      const idx = (y * S + x) * 4;
      albedo[idx] = shade;
      albedo[idx + 1] = Math.round(shade * 0.98);
      albedo[idx + 2] = Math.round(shade * 0.94);
      albedo[idx + 3] = 255;
      const bv = joint ? 72 : Math.min(250, 178 + blockHash + grain);
      bump[idx] = bump[idx + 1] = bump[idx + 2] = bv;
      bump[idx + 3] = 255;
    }
  }
  const makeTex = (data: Uint8Array<ArrayBuffer>, srgb: boolean) => {
    const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.needsUpdate = true;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    return t;
  };
  return { albedo: makeTex(albedo, true), bump: makeTex(bump, false) };
}

/**
 * 5-stepped 1930s carved stone entrance stoop with top threshold landing, cheek walls & wrought-iron handrails.
 * Top landing sits at y = 0.52m and extends back to z = -0.46m so raised doors sit flush on top of the stoop!
 */
export function stoopStepsGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const tread: RGB = [0.90, 0.86, 0.78];
  const cheek: RGB = [0.80, 0.75, 0.67];
  const steps = 4;
  const totalH = 0.52;
  const totalD = 0.96;
  const w = 1.62;
  // Rear threshold platform meeting the building wall seamlessly at y = 0..0.52m
  m.box(0, 0, -0.32, w + 0.16, totalH, 0.40, tread);
  for (let i = 0; i < steps; i++) {
    const frac = (steps - i) / steps;
    const sh = totalH / steps;
    const sd = totalD * frac;
    m.box(0, i * sh, (totalD - sd) * -0.5 + 0.08, w, sh + 0.01, sd, tread);
  }
  // Flanking carved stone cheek balustrades & wrought-iron railings
  for (const sx of [-0.88, 0.88]) {
    m.box(sx, 0, 0.02, 0.15, totalH + 0.22, totalD * 1.02, cheek);
    m.box(sx, totalH + 0.22, 0.02, 0.19, 0.06, totalD * 1.06, tread);
    // Wrought-iron front newel post & angled handrail
    m.box(sx, totalH * 0.35, totalD * 0.46, 0.045, 0.62, 0.045, IRON_DARK);
    const rail = new THREE.BoxGeometry(0.04, 0.045, totalD * 0.94);
    rail.rotateX(0.45);
    rail.translate(sx, totalH + 0.46, 0.02);
    m.primitive(rail, IRON_DARK);
  }
  return m.finish('stepped-entrance-stoop');
}

/**
 * Carved stone doorway portal surround with flanking pilasters, keystone lintel, and cornice hood.
 * Centered at x = 0, y = 0..3.25m, z = 0..0.26m.
 */
export function entryPortalGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const jamb: RGB = [0.92, 0.88, 0.80];
  const cap: RGB = [0.98, 0.94, 0.86];
  // Left & right fluted stone door pilasters (leaving clear 1.32m doorway opening)
  for (const sx of [-0.82, 0.82]) {
    m.box(sx, 0, 0.10, 0.30, 0.36, 0.22, cap);
    m.box(sx, 0.36, 0.09, 0.24, 2.42, 0.18, jamb);
    m.box(sx, 2.78, 0.11, 0.32, 0.16, 0.24, cap);
  }
  // Carved entablature frieze, central keystone & projecting cornice hood
  m.box(0, 2.86, 0.10, 1.98, 0.24, 0.20, jamb);
  m.box(0, 2.82, 0.14, 0.34, 0.34, 0.24, cap);
  m.box(0, 3.10, 0.14, 2.24, 0.14, 0.28, cap);
  return m.finish('carved-entry-portal');
}

/**
 * Galvanized 1930s sheet-metal rooftop turbine ventilator & gooseneck exhaust duct pair.
 */
export function rooftopVentGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const zinc: RGB = interiorLinearRgb(0x6e7478);
  const zincDark: RGB = interiorLinearRgb(0x474c50);
  // Square sheet-metal curb + cylindrical stack + ribbed turbine cowl
  m.box(-0.34, 0, 0, 0.56, 0.16, 0.56, zincDark);
  const pipe = new THREE.CylinderGeometry(0.18, 0.20, 0.55, 10);
  pipe.translate(-0.34, 0.42, 0);
  m.primitive(pipe, zinc);
  const cowl = new THREE.CylinderGeometry(0.28, 0.26, 0.30, 10);
  cowl.translate(-0.34, 0.82, 0);
  m.primitive(cowl, zinc);
  const cone = new THREE.ConeGeometry(0.31, 0.14, 10);
  cone.translate(-0.34, 1.03, 0);
  m.primitive(cone, zincDark);

  // Companion gooseneck HVAC exhaust hood
  m.box(0.38, 0, 0.04, 0.48, 0.68, 0.44, zinc);
  m.box(0.38, 0.68, 0.14, 0.50, 0.26, 0.64, zincDark);
  return m.finish('rooftop-ventilator');
}

/**
 * Projecting 3-sided trapezoidal residential bay window stack.
 * Unit height y = 0..1 (scaled by total bay height), width = 2.0m, projects +0.76m along +Z.
 * Masonry faces carry [0.96, 0.94, 0.92] so instance color tints them to the exact brick/stone
 * of the parent wing, while sills/cornices stay warm weathered sandstone.
 */
export function bayWindowStackGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const wall: RGB = [0.96, 0.94, 0.91];
  const trim: RGB = [0.80, 0.74, 0.64];
  const glass: RGB = [0.11, 0.15, 0.19];
  const sill: RGB = [0.72, 0.66, 0.57];

  // Solid trapezoidal core: base width 2.0 at z=0, front face width 1.30 at z=+0.74
  const bw = 1.0;
  const fw = 0.65;
  const pz = 0.74;
  // Front wall (+Z)
  m.quad([-fw, 0.03, pz], [fw, 0.03, pz], [fw, 0.96, pz], [-fw, 0.96, pz], wall);
  // Left & right angled cheek walls
  m.quad([-bw, 0.03, 0], [-fw, 0.03, pz], [-fw, 0.96, pz], [-bw, 0.96, 0], wall);
  m.quad([fw, 0.03, pz], [bw, 0.03, 0], [bw, 0.96, 0], [fw, 0.96, pz], wall);
  // Top cap & bottom corbel soffit
  m.quad([-bw, 0.96, 0], [-fw, 0.96, pz], [fw, 0.96, pz], [bw, 0.96, 0], trim);
  m.quad([-bw, 0.03, 0], [bw, 0.03, 0], [fw, 0.03, pz], [-fw, 0.03, pz], sill);

  // Projecting stone cornice cap & base corbel ledge
  m.box(0, 0.955, pz * 0.52, 1.46, 0.045, pz * 1.12, trim);
  m.box(0, 0.0, pz * 0.45, 1.56, 0.04, pz * 0.95, sill);

  // Three vertical dark recessed window glazing strips (front + two angled flanks)
  const bands = 3;
  for (let i = 0; i < bands; i++) {
    const y0 = 0.09 + i * 0.285;
    const y1 = y0 + 0.19;
    // Front window pane + mullion
    m.quad([-0.46, y0, pz + 0.014], [0.46, y0, pz + 0.014], [0.46, y1, pz + 0.014], [-0.46, y1, pz + 0.014], glass);
    m.box(0, y0, pz + 0.02, 0.06, y1 - y0, 0.03, trim);
    // Stone sill & header lintel per window tier
    m.box(0, y0 - 0.02, pz + 0.03, 1.12, 0.025, 0.07, sill);
    m.box(0, y1 + 0.005, pz + 0.025, 1.12, 0.022, 0.06, trim);
    // Angled left & right window panes
    const lx0 = -0.90, lz0 = 0.21, lx1 = -0.72, lz1 = 0.59;
    m.quad([lx0 - 0.012, y0, lz0 + 0.008], [lx1 - 0.012, y0, lz1 + 0.008], [lx1 - 0.012, y1, lz1 + 0.008], [lx0 - 0.012, y1, lz0 + 0.008], glass);
    m.quad([-lx1 + 0.012, y0, lz1 + 0.008], [-lx0 + 0.012, y0, lz0 + 0.008], [-lx0 + 0.012, y1, lz0 + 0.008], [-lx1 + 0.012, y1, lz1 + 0.008], glass);
  }
  return m.finish('bay-window-stack');
}

/**
 * 45-degree chamfered corner masonry bay.
 * Centered at the building's corner apex (0, y, 0) where the +X and +Z walls meet.
 * The beveled face sits at 45° facing (+X, +Z) with projecting limestone corner quoins,
 * recessed upper window stack, and a top bevel cornice cap. Unit y = 0..1.
 */
export function chamferCornerGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const wall: RGB = [0.95, 0.93, 0.90];
  const quoin: RGB = [0.88, 0.85, 0.78];
  const glass: RGB = [0.16, 0.21, 0.25];

  // Octagonal prism slice protruding proudly over the 90° corner:
  // Bevel runs from (0.28, -1.35) to (-1.35, 0.28) — wait: place centered at corner (0, 0)
  // extending slightly outward (+0.32m) along +X/+Z so it cleanly masks the sharp 90° corner.
  const r = 1.55;
  const c = 0.22; // outward proud offset
  // Points in XZ around the corner (y = 0..1):
  // P0 = (-r, c), P1 = (c, c) trimmed to bevel: A = (-r, c), B = (c, -r) -> bevel face between (-0.75, c+0.25) and (c+0.25, -0.75)
  const A: [number, number] = [-r, c];
  const B: [number, number] = [-0.28, c];
  const C: [number, number] = [c, -0.28];
  const D: [number, number] = [c, -r];
  const I: [number, number] = [-r, -r];

  // Three outer faces: +Z stub (A->B), 45° chamfer (B->C), +X stub (C->D)
  const pushFace = (p0: [number, number], p1: [number, number], col: RGB) => {
    m.quad([p0[0], 0, p0[1]], [p1[0], 0, p1[1]], [p1[0], 1, p1[1]], [p0[0], 1, p0[1]], col);
  };
  pushFace(A, B, wall);
  pushFace(B, C, wall);
  pushFace(C, D, wall);
  // Top roof cap
  m.triangle([I[0], 1, I[1]], [A[0], 1, A[1]], [B[0], 1, B[1]], quoin);
  m.triangle([I[0], 1, I[1]], [B[0], 1, B[1]], [C[0], 1, C[1]], quoin);
  m.triangle([I[0], 1, I[1]], [C[0], 1, C[1]], [D[0], 1, D[1]], quoin);

  // Projecting bevel cornice rim at top (y = 0.95..1.0)
  const diag = new THREE.BoxGeometry(1.18, 0.055, 0.22);
  diag.rotateY(Math.PI / 4);
  diag.translate(-0.02, 0.975, -0.02);
  m.primitive(diag, quoin);

  // Recessed dark window bays stacked vertically on the 45° chamfer face
  for (let i = 0; i < 4; i++) {
    const y = 0.14 + i * 0.21;
    const win = new THREE.BoxGeometry(0.46, 0.13, 0.05);
    win.rotateY(Math.PI / 4);
    win.translate(-0.01, y, -0.01);
    m.primitive(win, glass);

    const sill = new THREE.BoxGeometry(0.58, 0.022, 0.09);
    sill.rotateY(Math.PI / 4);
    sill.translate(0.01, y - 0.075, 0.01);
    m.primitive(sill, quoin);
  }

  // Alternating limestone corner quoins flanking both edges of the chamfer
  for (let i = 0; i < 10; i++) {
    const y = 0.05 + i * 0.092;
    const long = i % 2 === 0 ? 0.28 : 0.17;
    m.box(B[0] - 0.06, y, B[1] + 0.03, long, 0.068, 0.10, quoin);
    m.box(C[0] + 0.03, y, C[1] - 0.06, 0.10, 0.068, long, quoin);
  }
  return m.finish('chamfer-corner-bay');
}

/**
 * Streamline Moderne curved quarter-cylinder corner bay with horizontal ribbon windows
 * and projecting limestone speed-bands (Department Store variant D).
 * Unit y = 0..1; corner apex sits at (0, y, 0), curving smoothly from +Z to +X.
 */
export function roundedCornerGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const stone: RGB = [0.96, 0.94, 0.90];
  const band: RGB = [1.0, 0.98, 0.94];
  const glass: RGB = [0.15, 0.22, 0.27];

  const r = 1.95;
  const cx = -r + 0.22;
  const cz = -r + 0.22;
  const segs = 10;

  // Curved masonry cylinder quadrant
  const cyl = new THREE.CylinderGeometry(r, r, 1, segs, 1, false, 0, Math.PI / 2);
  cyl.translate(cx, 0.5, cz);
  m.primitive(cyl, stone);

  // Horizontal Streamline Moderne ribbon windows & projecting stone spandrel bands
  for (let i = 0; i < 4; i++) {
    const y = 0.15 + i * 0.22;
    const winArc = new THREE.CylinderGeometry(r + 0.025, r + 0.025, 0.115, segs, 1, true, 0.08, Math.PI / 2 - 0.16);
    winArc.translate(cx, y, cz);
    m.primitive(winArc, glass);

    const speedBand = new THREE.CylinderGeometry(r + 0.075, r + 0.075, 0.035, segs, 1, false, 0, Math.PI / 2);
    speedBand.translate(cx, y - 0.075, cz);
    m.primitive(speedBand, band);
  }
  // Top rounded parapet cap
  const topCap = new THREE.CylinderGeometry(r + 0.08, r + 0.08, 0.045, segs, 1, false, 0, Math.PI / 2);
  topCap.translate(cx, 0.98, cz);
  m.primitive(topCap, band);

  return m.finish('rounded-corner-bay');
}

/**
 * Vertical column of alternating long-and-short projecting limestone corner quoin blocks.
 * Unit y = 0..1, centered at an exterior +X/+Z corner (0, y, 0).
 */
export function cornerQuoinsGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const blockA: RGB = [0.96, 0.94, 0.89];
  const blockB: RGB = [0.89, 0.86, 0.80];
  const count = 12;
  const step = 1 / count;
  const h = step * 0.72;
  for (let i = 0; i < count; i++) {
    const y = i * step + step * 0.12;
    const even = i % 2 === 0;
    const lx = even ? 0.56 : 0.30;
    const lz = even ? 0.30 : 0.56;
    const col = even ? blockA : blockB;
    m.box(-lx * 0.5 + 0.07, y, 0.02, lx, h, 0.14, col);
    m.box(0.02, y, -lz * 0.5 + 0.07, 0.14, h, lz, col);
  }
  return m.finish('corner-quoins');
}

/**
 * Projecting 1-storey rusticated ashlar stone plinth skirt (unit 1×1×1, y = 0..1).
 * Adds 3 horizontal dressed-stone courses, a crisp projecting water-table cap ledge at top,
 * and recessed cast-iron barred basement cellar windows along all 4 sides (matching single_apt1..2 & apt1..4).
 */
export function rusticPlinthGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const body: RGB = [0.88, 0.86, 0.81];
  const course: RGB = [0.94, 0.92, 0.87];
  const cap: RGB = [0.98, 0.96, 0.91];
  const cellarWell: RGB = [0.10, 0.12, 0.14];
  m.box(0, 0, 0, 1.0, 0.94, 1.0, body);
  // Three proud dressed ashlar courses
  for (const y of [0.06, 0.35, 0.64]) {
    m.box(0, y, 0, 1.012, 0.22, 1.012, course);
  }
  // Recessed barred basement cellar windows on +Z, -Z, +X, -X (2 bays per side)
  for (const off of [-0.28, 0.28]) {
    for (const sz of [-1, 1]) {
      m.box(off, 0.18, sz * 0.504, 0.15, 0.38, 0.014, cellarWell);
      m.box(off, 0.14, sz * 0.508, 0.17, 0.05, 0.018, cap);
    }
    for (const sx of [-1, 1]) {
      m.box(sx * 0.504, 0.18, off, 0.014, 0.38, 0.15, cellarWell);
      m.box(sx * 0.508, 0.14, off, 0.018, 0.05, 0.17, cap);
    }
  }
  // Projecting water-table stone cap ledge
  m.box(0, 0.935, 0, 1.024, 0.065, 1.024, cap);
  return m.finish('rustic-stone-plinth');
}

/**
 * Continuous 4-sided projecting carved stone belt-course / stringcourse ring (unit 1×1×1).
 * Scaled around a building mass `(m.w + 0.22, 0.20, m.d + 0.22)` between storeys for crisp
 * shadow-casting architectural relief without flat white bars.
 */
export function windowTrimBandGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const stone: RGB = [0.90, 0.85, 0.76];
  const lip: RGB = [0.96, 0.91, 0.82];
  const soffit: RGB = [0.58, 0.53, 0.46];
  m.box(0, 0.0, 0, 0.985, 0.28, 0.985, soffit);
  m.box(0, 0.28, 0, 1.0, 0.50, 1.0, stone);
  m.box(0, 0.78, 0, 1.012, 0.22, 1.012, lip);
  return m.finish('window-trim-band');
}

/**
 * Courtyard low stone wall + wrought-iron palisade fence + central masonry gateposts
 * and tall arched double wrought-iron gate.
 * Unit width x = -0.5..+0.5, height = 2.65m, centered at z = 0.
 */
export function courtyardFenceGateGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  // Left & right low limestone plinth walls (leaving central 0.30 gate opening)
  m.box(-0.33, 0, 0, 0.34, 0.72, 0.34, STONE_MID);
  m.box(-0.33, 0.72, 0, 0.36, 0.10, 0.40, STONE_LIGHT);
  m.box(0.33, 0, 0, 0.34, 0.72, 0.34, STONE_MID);
  m.box(0.33, 0.72, 0, 0.36, 0.10, 0.40, STONE_LIGHT);

  // Two masonry gateposts flanking the central double iron gate
  for (const gx of [-0.155, 0.155]) {
    m.box(gx, 0, 0, 0.065, 2.38, 0.48, STONE_MID);
    m.box(gx, 2.38, 0, 0.082, 0.16, 0.56, STONE_LIGHT);
    m.box(gx, 2.54, 0, 0.048, 0.14, 0.36, STONE_DARK);
  }
  // End piers
  for (const ex of [-0.48, 0.48]) {
    m.box(ex, 0, 0, 0.055, 2.10, 0.42, STONE_MID);
    m.box(ex, 2.10, 0, 0.070, 0.12, 0.48, STONE_LIGHT);
  }

  // Wrought-iron fence rails & vertical pickets on both wings
  for (const side of [-1, 1]) {
    m.box(side * 0.32, 0.92, 0, 0.30, 0.06, 0.06, IRON_DARK);
    m.box(side * 0.32, 1.92, 0, 0.30, 0.06, 0.06, IRON_DARK);
    for (let k = 0; k < 7; k++) {
      const px = side * (0.195 + k * 0.042);
      m.box(px, 0.82, 0, 0.012, 1.24, 0.04, IRON_DARK);
    }
  }

  // Central double arched wrought-iron gate + overhead scroll arch
  m.box(0, 0.16, 0, 0.26, 0.08, 0.06, IRON_DARK);
  m.box(0, 1.98, 0, 0.26, 0.08, 0.06, IRON_DARK);
  m.box(0, 2.30, 0, 0.22, 0.09, 0.06, IRON_MID);
  for (let k = -3; k <= 3; k++) {
    const px = k * 0.038;
    const archExtra = Math.max(0, 0.32 - Math.abs(k) * 0.08);
    m.box(px, 0.16, 0, 0.012, 1.92 + archExtra, 0.04, IRON_DARK);
  }
  return m.finish('courtyard-fence-gate');
}

function remapDetailUvs(geo: THREE.BufferGeometry, u0: number, u1: number, v0: number, v1: number): THREE.BufferGeometry {
  const uv = geo.getAttribute('uv');
  if (uv) {
    for (let i = 0; i < uv.count; i++) {
      const u = Math.max(0, Math.min(1, uv.getX(i)));
      const v = Math.max(0, Math.min(1, uv.getY(i)));
      uv.setXY(i, u0 + u * (u1 - u0), v0 + v * (v1 - v0));
    }
  }
  return geo;
}

/**
 * Grand stepped pyramidal / hipped glass-and-iron atrium skylight.
 * UVs map glass slopes to Quadrant B (cast-iron muntins & teal wire-glass) and curbs
 * to Quadrant D (ashlar stone & verdigris copper) of RooftopPropAtlas (`host.skylightMat`).
 */
export function atriumSkylightGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  // Verdigris copper & dressed stone skylight curb
  m.box(0, 0, 0, 1.0, 0.22, 1.0, STONE_MID);
  m.box(0, 0.22, 0, 1.03, 0.06, 1.03, COPPER);
  const curbCount = m.positions.length / 3;

  // Hipped glass pyramid from y=0.28 to y=0.96
  const hx = 0.47, hz = 0.47, rx = 0.18, y0 = 0.28, y1 = 0.96;
  const FL: [number, number, number] = [-hx, y0, hz];
  const FR: [number, number, number] = [hx, y0, hz];
  const BL: [number, number, number] = [-hx, y0, -hz];
  const BR: [number, number, number] = [hx, y0, -hz];
  const RL: [number, number, number] = [-rx, y1, 0];
  const RR: [number, number, number] = [rx, y1, 0];

  const white: RGB = [0.96, 0.98, 0.98];
  m.quad(FL, FR, RR, RL, white);
  m.quad(BR, BL, RL, RR, white);
  m.triangle(BL, FL, RL, white);
  m.triangle(FR, BR, RR, white);
  const glassEnd = m.positions.length / 3;

  // Cast-iron ridge ventilator lantern & hip ribs
  m.box(0, y1 - 0.01, 0, rx * 2.2, 0.07, 0.09, COPPER_DARK);
  for (const t of [-0.30, -0.10, 0.10, 0.30]) {
    m.quad([t - 0.014, y0 + 0.01, hz], [t + 0.014, y0 + 0.01, hz], [t * 0.4 + 0.012, y1 + 0.01, 0], [t * 0.4 - 0.012, y1 + 0.01, 0], IRON_DARK);
    m.quad([t + 0.014, y0 + 0.01, -hz], [t - 0.014, y0 + 0.01, -hz], [t * 0.4 - 0.012, y1 + 0.01, 0], [t * 0.4 + 0.012, y1 + 0.01, 0], IRON_DARK);
  }
  const geo = m.finish('atrium-skylight');
  const uv = geo.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) {
    if (i < curbCount) {
      uv.setXY(i, 0.52 + (i % 2) * 0.20, 0.03 + ((i >> 1) % 2) * 0.13);
    } else if (i < glassEnd) {
      const u = Math.max(0, Math.min(1, uv.getX(i)));
      const v = Math.max(0, Math.min(1, uv.getY(i)));
      uv.setXY(i, 0.525 + u * 0.45, 0.535 + v * 0.43);
    } else {
      uv.setXY(i, 0.512, 0.55);
    }
  }
  return geo;
}

/**
 * Grand circular Beaux-Arts glass-and-iron rotunda dome (Department Store variant B).
 * Mapped to RooftopPropAtlas (`host.skylightMat`) so radial wire-glass bays & copper ribs gleam realistically.
 */
export function glassRotundaDomeGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const drum = remapDetailUvs(new THREE.CylinderGeometry(1.0, 1.03, 0.24, 20), 0.52, 0.73, 0.02, 0.16);
  drum.translate(0, 0.12, 0);
  m.primitive(drum, STONE_LIGHT);
  const drumEnd = m.positions.length / 3;

  const glassDome = new THREE.SphereGeometry(0.96, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2);
  glassDome.scale(1, 0.68, 1);
  glassDome.translate(0, 0.24, 0);
  m.primitive(glassDome, [0.95, 0.98, 0.98]);
  const glassEnd = m.positions.length / 3;

  // Horizontal iron rings & verdigris copper oculus lantern
  const ring = new THREE.CylinderGeometry(0.74, 0.76, 0.04, 18, 1, true);
  ring.translate(0, 0.66, 0);
  m.primitive(ring, IRON_DARK);

  const oculus = new THREE.CylinderGeometry(0.24, 0.28, 0.11, 14);
  oculus.translate(0, 0.91, 0);
  m.primitive(oculus, COPPER);

  const finial = new THREE.ConeGeometry(0.24, 0.14, 12);
  finial.translate(0, 1.02, 0);
  m.primitive(finial, COPPER_DARK);

  // 12 radial cast-iron ribs arching over the hemisphere
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI * 2) / 12;
    const rib = new THREE.BoxGeometry(0.042, 0.58, 0.055);
    rib.rotateZ(-0.56);
    rib.rotateY(a);
    rib.translate(Math.cos(a) * 0.65, 0.54, -Math.sin(a) * 0.65);
    m.primitive(rib, IRON_DARK);
  }

  const geo = m.finish('glass-rotunda-dome');
  const pos = geo.getAttribute('position');
  const uv = geo.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) {
    if (i < drumEnd) {
      uv.setXY(i, 0.53 + (i % 2) * 0.18, 0.03 + ((i >> 1) % 2) * 0.12);
    } else if (i < glassEnd) {
      const px = pos.getX(i);
      const pz = pos.getZ(i);
      const py = Math.max(0, Math.min(1, (pos.getY(i) - 0.24) / 0.66));
      const ang = (Math.atan2(pz, px) / (Math.PI * 2) + 1) % 1;
      const sectorU = (ang * 3) % 1;
      uv.setXY(i, 0.525 + sectorU * 0.45, 0.535 + py * 0.43);
    } else {
      uv.setXY(i, 0.78, 0.12);
    }
  }
  return geo;
}

/**
 * Wrought-iron precinct police lantern bracket & collar, projecting +Z from wall.
 */
export function policeLanternGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  // Wall backplate & curved bracket arm
  m.box(0, 0, 0.025, 0.18, 0.44, 0.05, IRON_DARK);
  m.box(0, 0.08, 0.24, 0.06, 0.06, 0.44, IRON_DARK);
  // Diagonal brace
  const brace = new THREE.BoxGeometry(0.05, 0.34, 0.05);
  brace.rotateX(0.78);
  brace.translate(0, -0.04, 0.16);
  m.primitive(brace, IRON_DARK);
  // Lantern cup & top finial cap
  const cup = new THREE.CylinderGeometry(0.14, 0.08, 0.11, 10);
  cup.translate(0, 0.14, 0.44);
  m.primitive(cup, IRON_MID);
  const cap = new THREE.ConeGeometry(0.16, 0.12, 10);
  cap.translate(0, 0.52, 0.44);
  m.primitive(cap, IRON_DARK);
  return m.finish('police-lantern-bracket');
}

/**
 * Glowing cobalt-blue glass globe for precinct police lanterns (companion to policeLanternGeometry).
 */
export function policeLanternGlowGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const globe = new THREE.SphereGeometry(0.23, 12, 10);
  globe.translate(0, 0.34, 0.46);
  m.primitive(globe, [1, 1, 1]);
  return m.finish('police-lantern-globe');
}

/**
 * Ornate wrought-iron projecting street clock bracket with double-faced cream dial
 * (Beaux-Arts Newspaper corner publishing house). Mounts at z = 0, projects +1.15m along +Z.
 */
export function cornerClockBracketGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  // Mounting plate & upper/lower iron scroll arms
  m.box(0, 0, 0.03, 0.18, 1.35, 0.06, IRON_DARK);
  m.box(0, 0.56, 0.42, 0.07, 0.08, 0.84, IRON_DARK);
  m.box(0, -0.52, 0.36, 0.07, 0.08, 0.72, IRON_DARK);
  // Cast-iron cylindrical clock drum (faces ±X so both streets read the dial!)
  const rim = new THREE.CylinderGeometry(0.56, 0.56, 0.24, 18);
  rim.rotateZ(Math.PI / 2);
  rim.translate(0, 0.04, 0.78);
  m.primitive(rim, IRON_DARK);
  // Cream illuminated faces on both sides
  const face = new THREE.CylinderGeometry(0.47, 0.47, 0.27, 18);
  face.rotateZ(Math.PI / 2);
  face.translate(0, 0.04, 0.78);
  m.primitive(face, PAPER_WHITE);
  // Brass top crown finial
  const crown = new THREE.ConeGeometry(0.14, 0.30, 8);
  crown.translate(0, 0.74, 0.78);
  m.primitive(crown, BRONZE);
  // Hands on both sides
  for (const sx of [-0.145, 0.145]) {
    m.box(sx, 0.14, 0.78, 0.02, 0.32, 0.04, IRON_DARK);
    m.box(sx, 0.04, 0.90, 0.02, 0.04, 0.24, IRON_DARK);
  }
  return m.finish('corner-clock-bracket');
}

/**
 * Tapered 4-legged steel lattice rooftop radio transmission tower.
 * Unit height y = 0..1 (scaled to 8..16m), base footprint 2.1×2.1m.
 */
export function radioMastGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const baseHalf = 0.95;
  const topHalf = 0.14;
  const levels = 5;
  const bodyH = 0.76;

  // 4 tapered corner angle-iron legs
  const up = new THREE.Vector3(0, 1, 0);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const a = new THREE.Vector3(sx * baseHalf, 0, sz * baseHalf);
      const b = new THREE.Vector3(sx * topHalf, bodyH, sz * topHalf);
      const delta = b.clone().sub(a);
      const leg = new THREE.BoxGeometry(0.085, delta.length(), 0.085);
      leg.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, delta.clone().normalize()));
      const mid = a.clone().add(b).multiplyScalar(0.5);
      leg.translate(mid.x, mid.y, mid.z);
      m.primitive(leg, IRON_MID);
    }
  }
  // Horizontal lattice rings
  for (let i = 0; i <= levels; i++) {
    const t = i / levels;
    const y = t * bodyH;
    const hw = baseHalf + (topHalf - baseHalf) * t;
    const span = hw * 2;
    m.box(0, y, hw, span, 0.026, 0.05, IRON_DARK);
    m.box(0, y, -hw, span, 0.026, 0.05, IRON_DARK);
    m.box(hw, y, 0, 0.05, 0.026, span, IRON_DARK);
    m.box(-hw, y, 0, 0.05, 0.026, span, IRON_DARK);
  }
  // Upper aerial spire + cross dipole bars
  const mast = new THREE.CylinderGeometry(0.035, 0.06, 0.24, 8);
  mast.translate(0, bodyH + 0.12, 0);
  m.primitive(mast, IRON_MID);
  m.box(0, bodyH + 0.14, 0, 1.05, 0.024, 0.04, IRON_DARK);
  m.box(0, bodyH + 0.14, 0, 0.04, 0.024, 1.05, IRON_DARK);
  return m.finish('radio-lattice-mast');
}

/**
 * Recessed double paddy-wagon garage door or steel roll-up truck bay inside dressed stone jambs.
 * Unit width = 1.0, height = 3.0m, projects +0.09m along +Z.
 * Neutral/green door panels tint cleanly via instance color.
 */
export function garageBayGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const doorBase: RGB = [0.95, 0.95, 0.95];
  const doorRecess: RGB = [0.76, 0.78, 0.76];
  // Dressed limestone header lintel & jamb piers
  m.box(-0.46, 0, 0.055, 0.09, 2.95, 0.11, STONE_LIGHT);
  m.box(0.46, 0, 0.055, 0.09, 2.95, 0.11, STONE_LIGHT);
  m.box(0, 2.74, 0.065, 1.04, 0.26, 0.13, STONE_LIGHT);
  // Recessed garage doors
  m.box(0, 0.02, 0.025, 0.84, 2.72, 0.05, doorBase);
  // Center vertical meeting stile & horizontal ribs
  m.box(0, 0.02, 0.055, 0.032, 2.70, 0.03, IRON_DARK);
  for (const y of [0.55, 1.10, 1.65, 2.20]) {
    m.box(0, y, 0.052, 0.82, 0.04, 0.025, doorRecess);
  }
  // Upper transom glass panes
  m.box(-0.21, 2.28, 0.055, 0.34, 0.34, 0.025, GLASS_DARK);
  m.box(0.21, 2.28, 0.055, 0.34, 0.34, 0.025, GLASS_DARK);
  return m.finish('garage-bay-door');
}

/**
 * Stack of cylindrical white newsprint paper rolls on a timber loading skid
 * (Newspaper variant C — Industrial Printing Plant).
 */
export function newsprintRollStackGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  m.box(0, 0, 0, 1.85, 0.14, 1.15, WOOD_PALLET);
  const positions: [number, number, number][] = [
    [-0.45, 0.44, 0],
    [0.45, 0.44, 0],
    [0, 0.94, 0],
  ];
  for (const [x, y, z] of positions) {
    const roll = new THREE.CylinderGeometry(0.32, 0.32, 0.96, 12);
    roll.rotateX(Math.PI / 2);
    roll.translate(x, y, z);
    m.primitive(roll, PAPER_WHITE);
    const core = new THREE.CylinderGeometry(0.08, 0.08, 0.99, 8);
    core.rotateX(Math.PI / 2);
    core.translate(x, y, z);
    m.primitive(core, WOOD_PALLET);
  }
  return m.finish('newsprint-roll-stack');
}

/**
 * Slender oxidized verdigris-copper Gothic crossing spire / flèche
 * (Cathedral variant D — Monumental Twin-Spire Limestone Cathedral).
 * Unit height y = 0..1 (scaled to ~12..16m).
 */
export function copperFlecheGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const base = new THREE.CylinderGeometry(0.82, 0.94, 0.24, 8);
  base.translate(0, 0.12, 0);
  m.primitive(base, COPPER_DARK);

  const lantern = new THREE.CylinderGeometry(0.68, 0.74, 0.22, 8);
  lantern.translate(0, 0.35, 0);
  m.primitive(lantern, COPPER);

  const needle = new THREE.ConeGeometry(0.66, 0.48, 8);
  needle.translate(0, 0.70, 0);
  m.primitive(needle, COPPER);

  // Delicate finial cross
  m.box(0, 0.90, 0, 0.08, 0.10, 0.08, BRONZE);
  m.box(0, 0.95, 0, 0.32, 0.04, 0.06, BRONZE);
  return m.finish('copper-crossing-fleche');
}

/**
 * Stripped-Classical limestone parapet eagle relief crest crowning FBI HQ.
 * Width = 5.6m, height = 1.65m, depth = 0.48m, centered on x=0, z=0, y=0..1.65.
 */
export function parapetEagleGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  // Stepped limestone parapet plinth
  m.box(0, 0, 0, 5.6, 0.42, 0.48, STONE_LIGHT);
  m.box(0, 0.42, 0, 4.4, 0.85, 0.42, STONE_MID);
  m.box(0, 1.27, 0, 3.2, 0.26, 0.46, STONE_LIGHT);
  // Sculpted stylized Art-Deco spread eagle wings + shield body projecting on +Z
  m.box(0, 0.48, 0.25, 0.72, 0.92, 0.18, STONE_LIGHT);
  m.box(0, 0.82, 0.22, 3.4, 0.46, 0.14, STONE_LIGHT);
  m.box(0, 0.62, 0.21, 2.5, 0.24, 0.12, STONE_MID);
  return m.finish('parapet-eagle-crest');
}

export const GARAGE_GREEN_HEX = 0x2a4a38;
export const LOADING_STEEL_HEX = 0x5c6468;
export const COPPER_TINT_HEX = 0x5a847a;
export const STOOP_TOP_Y = 0.52;

/**
 * Full 1st-storey dressed-stone / brownstone entrance vestibule bay (`2.72m` wide × `3.95m` tall).
 * Masks the repeating ground-floor window texture behind the doorway so half-windows never peek
 * out behind door pilasters, and mounts twin wrought-iron & bronze carriage lanterns on the piers.
 */
export function vestibuleBayGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const ashlar: RGB = [0.92, 0.88, 0.80];
  const trim: RGB = [0.97, 0.93, 0.86];
  const alcove: RGB = [0.16, 0.14, 0.12];
  // Full 1-storey dressed stone surround masking wall UVs behind the entrance bay
  m.box(0, 0, 0.035, 2.72, 3.92, 0.07, ashlar);
  // Left & right rusticated stone piers + upper entablature frieze & cornice cap
  for (const sx of [-1.02, 1.02]) {
    m.box(sx, 0, 0.08, 0.68, 3.62, 0.12, ashlar);
    m.box(sx, 3.52, 0.10, 0.74, 0.14, 0.16, trim);
  }
  // Deep recessed vestibule shadow box behind the raised double doors
  m.box(0, 0.48, 0.065, 1.38, 2.94, 0.04, alcove);
  // Carved over-door spandrel tablet & full-bay 1st-floor entablature cornice
  m.box(0, 3.42, 0.09, 1.44, 0.34, 0.13, trim);
  m.box(0, 3.78, 0.11, 2.86, 0.16, 0.20, trim);
  // Twin wrought-iron & bronze entrance carriage lantern brackets at x = ±0.98m, y = 2.18m
  for (const sx of [-0.98, 0.98]) {
    m.box(sx, 2.10, 0.15, 0.10, 0.26, 0.04, IRON_DARK);
    m.box(sx, 2.18, 0.22, 0.04, 0.04, 0.14, IRON_DARK);
    m.box(sx, 2.38, 0.26, 0.16, 0.05, 0.16, BRONZE);
    m.box(sx, 2.08, 0.26, 0.12, 0.04, 0.12, BRONZE);
  }
  return m.finish('dressed-vestibule-bay');
}

/**
 * Warm amber tungsten glass lantern globes paired with `vestibuleBayGeometry()` (`x = ±0.98m, y = 2.23m`).
 */
export function entryLanternGlowGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  for (const sx of [-0.98, 0.98]) {
    m.box(sx, 2.12, 0.26, 0.11, 0.24, 0.11, [1, 1, 1]);
  }
  return m.finish('entry-lantern-glow');
}

/**
 * 1930s Beaux-Arts / Chicago-NYC bracketed corbel cornice strip (`x = -0.5..+0.5`, `y = 0..0.40m`, projects `+0.28m` on `+Z`).
 * Adds sculpted corbel brackets (modillions) and a dentil frieze under flat-roof crown cornices.
 */
export function corbelBracketStripGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const frieze: RGB = [0.90, 0.86, 0.78];
  const bracket: RGB = [0.97, 0.93, 0.86];
  const shadow: RGB = [0.64, 0.60, 0.53];
  // Continuous moulded frieze backing against the upper facade wall
  m.box(0, 0.02, 0.045, 1.0, 0.30, 0.09, frieze);
  m.box(0, 0.26, 0.11, 1.0, 0.08, 0.22, shadow);
  m.box(0, 0.33, 0.15, 1.01, 0.07, 0.30, bracket);
  // 8 rhythmic projecting S-scroll corbel brackets along the unit width
  const n = 8;
  for (let i = 0; i < n; i++) {
    const bx = -0.435 + (i * 0.87) / (n - 1);
    m.box(bx, 0.04, 0.095, 0.034, 0.28, 0.16, bracket);
    m.box(bx, 0.16, 0.145, 0.038, 0.17, 0.24, bracket);
  }
  return m.finish('corbel-bracket-cornice');
}

/**
 * Vertical column of 3 cast-iron 1930s masonry star-washer tie-rods (`*`) for brick party walls
 * (matching single_apt1.jpeg). Unit height `y = 0..1`, mounts flush at `z = 0`.
 */
export function partyWallStarTieGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  for (const y of [0.22, 0.52, 0.82]) {
    const vert = new THREE.BoxGeometry(0.055, 0.30, 0.035);
    vert.translate(0, y, 0.018);
    m.primitive(vert, IRON_DARK);
    const diagA = new THREE.BoxGeometry(0.05, 0.28, 0.035);
    diagA.rotateZ(Math.PI / 3);
    diagA.translate(0, y, 0.018);
    m.primitive(diagA, IRON_DARK);
    const diagB = new THREE.BoxGeometry(0.05, 0.28, 0.035);
    diagB.rotateZ(-Math.PI / 3);
    diagB.translate(0, y, 0.018);
    m.primitive(diagB, IRON_DARK);
    m.box(0, y - 0.035, 0.025, 0.07, 0.07, 0.05, IRON_MID);
  }
  return m.finish('party-wall-star-ties');
}

/**
 * 1930s civic & schoolyard flagpole: carved octagonal limestone pedestal, white-painted tapered
 * steel mast (`y = 0..9.2m`), brass ball finial, and subtle 1930s cloth flag banner.
 */
export function schoolFlagpoleGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const poleWhite: RGB = [0.90, 0.89, 0.86];
  const flagRed: RGB = interiorLinearRgb(0x8e2b29);
  const flagNavy: RGB = interiorLinearRgb(0x1f2f4d);
  const flagCream: RGB = interiorLinearRgb(0xdcd4c0);
  // Stepped limestone yard pedestal
  m.box(0, 0, 0, 0.92, 0.24, 0.92, STONE_MID);
  m.box(0, 0.24, 0, 0.68, 0.42, 0.68, STONE_LIGHT);
  // Tapered white steel mast
  const mast = new THREE.CylinderGeometry(0.038, 0.085, 8.3, 8);
  mast.translate(0, 4.80, 0);
  m.primitive(mast, poleWhite);
  // Brass ball finial
  const ball = new THREE.SphereGeometry(0.11, 8, 6);
  ball.translate(0, 9.02, 0);
  m.primitive(ball, BRONZE);
  // Subtle 2-wave period American banner near top of mast
  m.box(0.56, 7.65, 0.02, 1.06, 0.96, 0.03, flagRed);
  m.box(0.56, 7.90, 0.025, 1.06, 0.16, 0.034, flagCream);
  m.box(0.56, 8.22, 0.025, 1.06, 0.16, 0.034, flagCream);
  m.box(0.28, 8.12, 0.03, 0.48, 0.50, 0.038, flagNavy);
  return m.finish('civic-school-flagpole');
}
