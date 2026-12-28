/**
 * Reusable 1930s procedural 3D architectural relief & rooftop modular geometries.
 * Every geometry is built via MeshBuilder with vertex colors and clean normals so
 * it batches into a single InstancedMesh draw call across the entire city.
 */

import * as THREE from 'three';
import { MeshBuilder, type RGB } from './architecture';
import { interiorLinearRgb } from './interiorMaterials';
import { ORNAMENT_PALETTE, ornamentRgb } from './ornamentLayout';

const STONE_LIGHT: RGB = interiorLinearRgb(0xd8d0bc);
const STONE_MID: RGB = interiorLinearRgb(0xb8af99);
const STONE_DARK: RGB = interiorLinearRgb(0x88806f);
const GLASS_DARK: RGB = interiorLinearRgb(0x202930);
const GLASS_SKY: RGB = interiorLinearRgb(0x6e8590);
const IRON_DARK: RGB = interiorLinearRgb(0x222628);
const IRON_MID: RGB = interiorLinearRgb(0x3a4042);
const BRONZE: RGB = interiorLinearRgb(0x635036);
const COPPER: RGB = ornamentRgb(ORNAMENT_PALETTE.copper);
const COPPER_DARK: RGB = interiorLinearRgb(0x3b5752);
const PAPER_WHITE: RGB = interiorLinearRgb(0xded9cc);
const WOOD_PALLET: RGB = interiorLinearRgb(0x6c4f33);

/**
 * Projecting 3-sided trapezoidal residential bay window stack.
 * Unit height y = 0..1 (scaled by total bay height), width = 2.0m, projects +0.76m along +Z.
 * Neutral light stone/masonry vertex colors multiply cleanly with instance color.
 */
export function bayWindowStackGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const wall: RGB = [0.94, 0.92, 0.88];
  const trim: RGB = [0.84, 0.81, 0.76];
  const glass: RGB = [0.16, 0.21, 0.25];
  const sill: RGB = [0.76, 0.73, 0.68];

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
 * Adds 3 horizontal dressed-stone courses + a crisp projecting water-table cap ledge at top.
 */
export function rusticPlinthGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const body: RGB = [0.88, 0.86, 0.81];
  const course: RGB = [0.94, 0.92, 0.87];
  const cap: RGB = [0.98, 0.96, 0.91];
  m.box(0, 0, 0, 1.0, 0.94, 1.0, body);
  // Three proud dressed ashlar courses
  for (const y of [0.06, 0.35, 0.64]) {
    m.box(0, y, 0, 1.012, 0.22, 1.012, course);
  }
  // Projecting water-table stone cap ledge
  m.box(0, 0.935, 0, 1.024, 0.065, 1.024, cap);
  return m.finish('rustic-stone-plinth');
}

/**
 * Projecting stone belt-course / window-lintel & sill relief strip along +Z.
 * Unit width = 1.0, y = 0..1, proud depth = 0.11m.
 */
export function windowTrimBandGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const stone: RGB = [0.95, 0.93, 0.88];
  const shadow: RGB = [0.80, 0.77, 0.72];
  // Bottom sill course + top header lintel bar
  m.box(0, 0.0, 0.055, 1.0, 0.08, 0.11, shadow);
  m.box(0, 0.90, 0.06, 1.0, 0.10, 0.12, stone);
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

/**
 * Grand stepped pyramidal / hipped glass-and-iron atrium skylight.
 * Unit footprint x,z = -0.5..+0.5, height = 0..1.
 */
export function atriumSkylightGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  // Stone/terracotta skylight curb
  m.box(0, 0, 0, 1.0, 0.24, 1.0, STONE_MID);
  m.box(0, 0.24, 0, 1.03, 0.06, 1.03, STONE_LIGHT);

  // Hipped glass pyramid from y=0.30 to y=0.96
  const hx = 0.46, hz = 0.46, rx = 0.18, y0 = 0.30, y1 = 0.95;
  const FL: [number, number, number] = [-hx, y0, hz];
  const FR: [number, number, number] = [hx, y0, hz];
  const BL: [number, number, number] = [-hx, y0, -hz];
  const BR: [number, number, number] = [hx, y0, -hz];
  const RL: [number, number, number] = [-rx, y1, 0];
  const RR: [number, number, number] = [rx, y1, 0];

  m.quad(FL, FR, RR, RL, GLASS_SKY);
  m.quad(BR, BL, RL, RR, GLASS_SKY);
  m.triangle(BL, FL, RL, GLASS_SKY);
  m.triangle(FR, BR, RR, GLASS_SKY);

  // Iron hip ribs + ridge ventilator cap
  m.box(0, y1 - 0.01, 0, rx * 2.15, 0.06, 0.07, IRON_DARK);
  for (const t of [-0.30, -0.10, 0.10, 0.30]) {
    m.quad([t - 0.012, y0 + 0.01, hz], [t + 0.012, y0 + 0.01, hz], [t * 0.4 + 0.01, y1 + 0.01, 0], [t * 0.4 - 0.01, y1 + 0.01, 0], IRON_DARK);
    m.quad([t + 0.012, y0 + 0.01, -hz], [t - 0.012, y0 + 0.01, -hz], [t * 0.4 - 0.01, y1 + 0.01, 0], [t * 0.4 + 0.01, y1 + 0.01, 0], IRON_DARK);
  }
  return m.finish('atrium-skylight');
}

/**
 * Grand circular Beaux-Arts glass-and-iron rotunda dome (Department Store variant B).
 * Unit radius = 1.0, height = 0..1.
 */
export function glassRotundaDomeGeometry(): THREE.BufferGeometry {
  const m = new MeshBuilder();
  const drum = new THREE.CylinderGeometry(1.0, 1.03, 0.24, 20);
  drum.translate(0, 0.12, 0);
  m.primitive(drum, STONE_LIGHT);

  const glassDome = new THREE.SphereGeometry(0.96, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2);
  glassDome.scale(1, 0.68, 1);
  glassDome.translate(0, 0.24, 0);
  m.primitive(glassDome, GLASS_SKY);

  // Horizontal iron ring & oculus crown
  const ring = new THREE.CylinderGeometry(0.72, 0.74, 0.035, 16, 1, true);
  ring.translate(0, 0.68, 0);
  m.primitive(ring, IRON_DARK);

  const oculus = new THREE.CylinderGeometry(0.24, 0.28, 0.10, 14);
  oculus.translate(0, 0.92, 0);
  m.primitive(oculus, COPPER);

  const finial = new THREE.ConeGeometry(0.22, 0.12, 12);
  finial.translate(0, 1.02, 0);
  m.primitive(finial, COPPER_DARK);

  // 8 radial iron ribs arching over the hemisphere
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI * 2) / 8;
    const rib = new THREE.BoxGeometry(0.045, 0.56, 0.06);
    rib.rotateZ(-0.56);
    rib.rotateY(a);
    rib.translate(Math.cos(a) * 0.64, 0.54, -Math.sin(a) * 0.64);
    m.primitive(rib, IRON_DARK);
  }
  return m.finish('glass-rotunda-dome');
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
