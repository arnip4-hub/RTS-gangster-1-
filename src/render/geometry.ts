/**
 * Procedural geometry for New Temperance. Everything here is built from THREE
 * primitives and merged into a handful of low-poly shapes that are then drawn
 * with InstancedMesh, so the whole city stays inside a couple of dozen draw
 * calls. Baked vertex colours carry the parts of a shape that must not be
 * recoloured per instance (hat brims, tyres, iron work); the instance colour
 * multiplies over the top and carries gang colours and shading.
 */

import * as THREE from 'three';
import { FIRE_ESCAPE } from './fireEscapeLayout';
import { ornamentRgb, ORNAMENT_PALETTE } from './ornamentLayout';

interface Part {
  geo: THREE.BufferGeometry;
  /** Baked colour, multiplied by the per-instance colour at draw time. */
  color?: [number, number, number];
  matrix?: THREE.Matrix4;
}

const M = () => new THREE.Matrix4();

function place(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0): THREE.Matrix4 {
  const m = M();
  m.compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(1, 1, 1),
  );
  return m;
}

/** Remaps a primitive's [0..1] UVs into a guttered sub-rectangle [u0..u1] x [v0..v1] of an atlas. */
function remapUvs(
  geo: THREE.BufferGeometry,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
): THREE.BufferGeometry {
  const uv = geo.getAttribute('uv');
  if (!uv) return geo;
  for (let i = 0; i < uv.count; i++) {
    const u = Math.max(0, Math.min(1, uv.getX(i)));
    const v = Math.max(0, Math.min(1, uv.getY(i)));
    uv.setXY(i, u0 + u * (u1 - u0), v0 + v * (v1 - v0));
  }
  return geo;
}

/** Merge parts into one non-indexed geometry with position/normal/uv/color. */
function merge(parts: Part[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];

  for (const part of parts) {
    const g = part.geo.index ? part.geo.toNonIndexed() : part.geo.clone();
    if (part.matrix) g.applyMatrix4(part.matrix);
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const pos = g.getAttribute('position');
    const nor = g.getAttribute('normal');
    const uv = g.getAttribute('uv');
    const [cr, cg, cb] = part.color ?? [1, 1, 1];
    for (let i = 0; i < pos.count; i++) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      normals.push(nor.getX(i), nor.getY(i), nor.getZ(i));
      uvs.push(uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0);
      colors.push(cr, cg, cb);
    }
    g.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  out.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return out;
}

// ------------------------------------------------------------------ masses

/**
 * The wall shell of a building mass: four walls (material 0, the facade) and a
 * flat roof (material 1). A unit cube standing on y = 0, so one instance
 * matrix scales it to width / height / depth in metres.
 */
export function wallShellGeometry(openRoof = false): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];

  const quad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    n: [number, number, number],
  ) => {
    const base = pos.length / 3;
    for (const v of [a, b, c, d]) pos.push(v[0], v[1], v[2]);
    for (let i = 0; i < 4; i++) nor.push(n[0], n[1], n[2]);
    uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  const h = 0.5;
  // +Z, -Z, +X, -X
  quad([-h, 0, h], [h, 0, h], [h, 1, h], [-h, 1, h], [0, 0, 1]);
  quad([h, 0, -h], [-h, 0, -h], [-h, 1, -h], [h, 1, -h], [0, 0, -1]);
  quad([h, 0, h], [h, 0, -h], [h, 1, -h], [h, 1, h], [1, 0, 0]);
  quad([-h, 0, -h], [-h, 0, h], [-h, 1, h], [-h, 1, -h], [-1, 0, 0]);
  if (openRoof) {
    // Cutaways expose the inside of every wall. Give those faces their own
    // winding/normals instead of changing the shared facade material side.
    const vertexCount = pos.length / 3;
    const outerIndices = idx.slice();
    for (let i = 0; i < vertexCount; i++) {
      pos.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
      nor.push(-nor[i * 3], -nor[i * 3 + 1], -nor[i * 3 + 2]);
      uv.push(1 - uv[i * 2], uv[i * 2 + 1]);
    }
    for (let i = 0; i < outerIndices.length; i += 3)
      idx.push(vertexCount + outerIndices[i], vertexCount + outerIndices[i + 2], vertexCount + outerIndices[i + 1]);
  }
  const wallIndices = idx.length;
  // Roof.
  if (!openRoof) quad([-h, 1, h], [h, 1, h], [h, 1, -h], [-h, 1, -h], [0, 1, 0]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.addGroup(0, wallIndices, 0);
  if (!openRoof) geo.addGroup(wallIndices, idx.length - wallIndices, 1);
  return geo;
}

/**
 * A closed band standing on y = 0 in a unit cube, with every side face mapped
 * the same way up and the same way round, so lettering reads correctly on all
 * four elevations. Storefronts, sign bands and ownership banners use it.
 */
export function bandGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];

  const quad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    n: [number, number, number],
  ) => {
    const base = pos.length / 3;
    for (const v of [a, b, c, d]) pos.push(v[0], v[1], v[2]);
    for (let i = 0; i < 4; i++) nor.push(n[0], n[1], n[2]);
    uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  const h = 0.5;
  quad([-h, 0, h], [h, 0, h], [h, 1, h], [-h, 1, h], [0, 0, 1]);
  quad([h, 0, -h], [-h, 0, -h], [-h, 1, -h], [h, 1, -h], [0, 0, -1]);
  quad([h, 0, h], [h, 0, -h], [h, 1, -h], [h, 1, h], [1, 0, 0]);
  quad([-h, 0, -h], [-h, 0, h], [-h, 1, h], [-h, 1, -h], [-1, 0, 0]);
  quad([-h, 1, h], [h, 1, h], [h, 1, -h], [-h, 1, -h], [0, 1, 0]);
  quad([-h, 0, -h], [h, 0, -h], [h, 0, h], [-h, 0, h], [0, -1, 0]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

/** A closed unit box standing on y = 0 — cornices, parapets, plinth blocks. */
export function slabGeometry(): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(1, 1, 1);
  geo.translate(0, 0.5, 0);
  return geo;
}

// ------------------------------------------------------------------ people

/**
 * A 1920s pawn: overcoat, shoulders, a felt hat, standing on a coloured base
 * disc that carries the faction colour. Deliberately over-scale so it still
 * reads at rooftop height.
 */
/**
 * The band of height occupied by a pawn's legs. The walk shader swings every
 * vertex inside it fore and aft by the sign of its x, which is what turns one
 * rigid instanced mesh into a figure that strides.
 */
export const PAWN_LEG_LO = 0.24;
export const PAWN_LEG_HI = 0.64;

const TROUSER: [number, number, number] = [0.15, 0.14, 0.16];

export function pawnGeometry(): THREE.BufferGeometry {
  // The coat is left almost white so the instance colour *is* the coat: a
  // baked-in grey multiplied by a tint came out too dark to see on a pavement.
  const coat: [number, number, number] = [0.88, 0.87, 0.9];
  const coatLit: [number, number, number] = [1, 1, 1];
  const felt: [number, number, number] = [0.1, 0.1, 0.11];
  const collar: [number, number, number] = [0.72, 0.7, 0.64];

  return merge([
    // Base disc — pure white so the instance colour comes through unchanged.
    { geo: new THREE.CylinderGeometry(0.92, 1.0, 0.16, 14), color: [1, 1, 1], matrix: place(0, 0.08, 0) },
    { geo: new THREE.CylinderGeometry(0.78, 0.82, 0.07, 14), color: [0.62, 0.62, 0.62], matrix: place(0, 0.19, 0) },
    // Legs, below the skirt of the coat: these are what the walk shader moves.
    { geo: new THREE.CylinderGeometry(0.17, 0.19, 0.42, 6), color: TROUSER, matrix: place(-0.2, 0.44, 0) },
    { geo: new THREE.CylinderGeometry(0.17, 0.19, 0.42, 6), color: TROUSER, matrix: place(0.2, 0.44, 0) },
    // Overcoat: a skirt with a slight flare and a belted waist.
    { geo: new THREE.CylinderGeometry(0.44, 0.62, 0.95, 8), color: coat, matrix: place(0, 1.1, 0) },
    { geo: new THREE.CylinderGeometry(0.45, 0.45, 0.1, 8), color: felt, matrix: place(0, 1.56, 0) },
    // Chest, with a pale shirt front showing under the lapels.
    { geo: new THREE.CylinderGeometry(0.42, 0.46, 0.6, 8), color: coatLit, matrix: place(0, 1.9, 0) },
    { geo: new THREE.BoxGeometry(0.2, 0.5, 0.12), color: collar, matrix: place(0, 1.95, 0.42) },
    // Shoulders, cut wider than the head so the figure reads from above.
    { geo: new THREE.CylinderGeometry(0.5, 0.55, 0.22, 8), color: coat, matrix: place(0, 2.29, 0) },
    // Head and felt hat.
    { geo: new THREE.CylinderGeometry(0.23, 0.25, 0.24, 7), color: [0.55, 0.44, 0.36], matrix: place(0, 2.5, 0) },
    { geo: new THREE.CylinderGeometry(0.62, 0.62, 0.07, 12), color: felt, matrix: place(0, 2.64, 0.03) },
    { geo: new THREE.CylinderGeometry(0.28, 0.34, 0.4, 10), color: [0.17, 0.16, 0.17], matrix: place(0, 2.87, 0.02) },
    { geo: new THREE.CylinderGeometry(0.35, 0.35, 0.07, 10), color: felt, matrix: place(0, 2.73, 0.02) },
  ]);
}

/**
 * The crowd's pawn: the same silhouette as pawnGeometry at a fraction of the
 * triangles, so a few thousand of them can fill the pavements. It keeps the leg
 * band of the full pawn so the same walk shader drives it.
 */
export function crowdPawnGeometry(): THREE.BufferGeometry {
  const coat: [number, number, number] = [0.88, 0.87, 0.9];
  const felt: [number, number, number] = [0.1, 0.1, 0.11];
  return merge([
    { geo: new THREE.CylinderGeometry(0.17, 0.19, 0.42, 4), color: TROUSER, matrix: place(-0.2, 0.44, 0) },
    { geo: new THREE.CylinderGeometry(0.17, 0.19, 0.42, 4), color: TROUSER, matrix: place(0.2, 0.44, 0) },
    { geo: new THREE.CylinderGeometry(0.44, 0.6, 0.95, 5), color: coat, matrix: place(0, 1.1, 0) },
    { geo: new THREE.CylinderGeometry(0.42, 0.46, 0.6, 5), color: coat, matrix: place(0, 1.9, 0) },
    { geo: new THREE.CylinderGeometry(0.5, 0.55, 0.22, 5), color: coat, matrix: place(0, 2.29, 0) },
    { geo: new THREE.CylinderGeometry(0.23, 0.25, 0.24, 5), color: [0.55, 0.44, 0.36], matrix: place(0, 2.5, 0) },
    { geo: new THREE.CylinderGeometry(0.6, 0.6, 0.07, 6), color: felt, matrix: place(0, 2.64, 0.03) },
    { geo: new THREE.CylinderGeometry(0.28, 0.33, 0.4, 5), color: [0.17, 0.16, 0.17], matrix: place(0, 2.87, 0.02) },
  ]);
}

/** A brick chimney stack; two or three sit on most roofs. Mapped to Quadrant C of RooftopPropAtlas. */
export function chimneyGeometry(): THREE.BufferGeometry {
  return merge([
    {
      geo: remapUvs(new THREE.BoxGeometry(0.85, 2.4, 0.85), 0.015, 0.485, 0.015, 0.43),
      color: [0.90, 0.86, 0.82],
      matrix: place(0, 1.2, 0),
    },
    {
      geo: remapUvs(new THREE.BoxGeometry(1.0, 0.16, 1.0), 0.515, 0.735, 0.02, 0.165),
      color: [0.80, 0.78, 0.75],
      matrix: place(0, 2.45, 0),
    },
    {
      geo: remapUvs(new THREE.CylinderGeometry(0.13, 0.15, 0.36, 6), 0.02, 0.48, 0.44, 0.495),
      color: [0.84, 0.76, 0.70],
      matrix: place(-0.19, 2.66, 0),
    },
    {
      geo: remapUvs(new THREE.CylinderGeometry(0.13, 0.15, 0.36, 6), 0.02, 0.48, 0.44, 0.495),
      color: [0.84, 0.76, 0.70],
      matrix: place(0.19, 2.66, 0),
    },
  ]);
}

/** The stair bulkhead that gets you out onto the roof. Mapped to BulkheadTextureSet. */
export function bulkheadGeometry(): THREE.BufferGeometry {
  const housing = new THREE.BoxGeometry(2.6, 2.1, 2.0).toNonIndexed();
  const hNor = housing.getAttribute('normal');
  const hUv = housing.getAttribute('uv');
  for (let i = 0; i < hUv.count; i++) {
    const u = Math.max(0, Math.min(1, hUv.getX(i)));
    const v = Math.max(0, Math.min(1, hUv.getY(i)));
    if (hNor.getZ(i) > 0.5) {
      // Front (+Z) wall carries the Kalamine metal access door + concrete lintel + louver vent
      hUv.setXY(i, 0.51 + u * 0.48, 0.505 + v * 0.485);
    } else if (Math.abs(hNor.getY(i)) > 0.5) {
      hUv.setXY(i, 0.04 + u * 0.92, 0.04 + v * 0.42);
    } else {
      // Side & rear walls carry small-scale weathered common brick + tar base flashing
      hUv.setXY(i, 0.01 + u * 0.48, 0.505 + v * 0.485);
    }
  }
  const prism = new THREE.CylinderGeometry(0.72, 0.72, 1, 3, 1);
  prism.rotateY(Math.PI / 6);
  prism.rotateZ(Math.PI / 2);
  prism.scale(2.9, 0.5, 1.6);
  remapUvs(prism, 0.03, 0.97, 0.03, 0.47);
  const doorRelief = remapUvs(new THREE.BoxGeometry(0.86, 1.44, 0.07), 0.585, 0.775, 0.515, 0.895);
  return merge([
    { geo: housing, color: [0.94, 0.92, 0.90], matrix: place(0, 1.05, 0) },
    { geo: prism, color: [0.88, 0.88, 0.88], matrix: place(0, 2.25, 0) },
    { geo: doorRelief, color: [0.90, 0.90, 0.90], matrix: place(-0.26, 0.73, 1.01) },
  ]);
}

/**
 * Low-profile 1930s pitched cast-iron & chicken-wire glass rooftop skylight monitor
 * (`1.64m x 0.32m x 1.14m`), mapped to Quadrant B of RooftopPropAtlas.
 */
export function skylightGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const uv: number[] = [];

  const pushTri = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    ua: [number, number],
    ub: [number, number],
    uc: [number, number],
    k: [number, number, number],
  ) => {
    pos.push(...a, ...b, ...c);
    uv.push(...ua, ...ub, ...uc);
    col.push(...k, ...k, ...k);
  };
  const pushQuad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    u0: number,
    u1: number,
    v0: number,
    v1: number,
    k: [number, number, number],
  ) => {
    pushTri(a, b, c, [u0, v0], [u1, v0], [u1, v1], k);
    pushTri(a, c, d, [u0, v0], [u1, v1], [u0, v1], k);
  };

  const hx = 0.78;
  const hz = 0.53;
  const rx = 0.46; // hipped ridge half-length along X
  const yBase = 0.04;
  const yRidge = 0.25;
  const glassTint: [number, number, number] = [0.96, 0.98, 0.98];

  const FL: [number, number, number] = [-hx, yBase, hz];
  const FR: [number, number, number] = [hx, yBase, hz];
  const BL: [number, number, number] = [-hx, yBase, -hz];
  const BR: [number, number, number] = [hx, yBase, -hz];
  const RL: [number, number, number] = [-rx, yRidge, 0];
  const RR: [number, number, number] = [rx, yRidge, 0];

  // Front (+Z) and Back (-Z) pitched wire-glass slopes mapped across Quadrant B muntin bays
  pushQuad(FL, FR, RR, RL, 0.52, 0.98, 0.53, 0.97, glassTint);
  pushQuad(BR, BL, RL, RR, 0.52, 0.98, 0.53, 0.97, glassTint);
  // Left (-X) and Right (+X) hipped wire-glass end triangles
  pushTri(BL, FL, RL, [0.54, 0.53], [0.96, 0.53], [0.75, 0.97], glassTint);
  pushTri(FR, BR, RR, [0.54, 0.53], [0.96, 0.53], [0.75, 0.97], glassTint);

  const hood = new THREE.BufferGeometry();
  hood.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  hood.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  hood.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  hood.computeVertexNormals();

  const ironFrame: [number, number, number] = [0.52, 0.54, 0.54];
  const curb = remapUvs(new THREE.BoxGeometry(1.64, 0.10, 1.14), 0.505, 0.525, 0.52, 0.98);
  const ridgeBar = remapUvs(new THREE.BoxGeometry(0.96, 0.036, 0.06), 0.505, 0.525, 0.52, 0.98);
  return merge([
    { geo: curb, color: ironFrame, matrix: place(0, -0.01, 0) },
    { geo: hood, color: glassTint },
    { geo: ridgeBar, color: ironFrame, matrix: place(0, yRidge + 0.008, 0) },
  ]);
}

// ------------------------------------------------------------------ vehicles

const TYRE: [number, number, number] = [0.11, 0.1, 0.1];
const CHROME: [number, number, number] = [0.72, 0.7, 0.66];

function wheels(x: number, z: number, r: number): Part[] {
  const out: Part[] = [];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      out.push({
        geo: new THREE.CylinderGeometry(r, r, 0.34, 9),
        color: TYRE,
        matrix: place(sx * x, r, sz * z, 0, 0, Math.PI / 2),
      });
    }
  }
  return out;
}

/** A boxy period sedan, nose pointing along +X. */
export function sedanGeometry(): THREE.BufferGeometry {
  return merge([
    // Chassis / bonnet — white, so the instance colour paints the coachwork.
    { geo: new THREE.BoxGeometry(6.2, 1.15, 2.35), color: [1, 1, 1], matrix: place(0, 1.0, 0) },
    { geo: new THREE.BoxGeometry(2.3, 0.85, 2.15), color: [0.92, 0.92, 0.92], matrix: place(1.95, 1.85, 0) },
    // Passenger cabin, a touch darker.
    { geo: new THREE.BoxGeometry(2.9, 1.5, 2.2), color: [0.62, 0.62, 0.64], matrix: place(-0.85, 2.05, 0) },
    { geo: new THREE.BoxGeometry(3.0, 0.16, 2.3), color: [0.22, 0.22, 0.23], matrix: place(-0.85, 2.86, 0) },
    // Running boards and mudguards.
    { geo: new THREE.BoxGeometry(4.4, 0.18, 2.9), color: [0.2, 0.2, 0.21], matrix: place(-0.2, 0.86, 0) },
    // Radiator and lamps housing.
    { geo: new THREE.BoxGeometry(0.28, 1.1, 1.9), color: CHROME, matrix: place(3.16, 1.15, 0) },
    ...wheels(2.05, 1.18, 0.62),
  ]);
}

/** A stake-bed delivery truck. */
export function truckGeometry(): THREE.BufferGeometry {
  return merge([
    { geo: new THREE.BoxGeometry(3.0, 1.2, 2.5), color: [1, 1, 1], matrix: place(2.1, 1.05, 0) },
    { geo: new THREE.BoxGeometry(2.0, 1.7, 2.4), color: [0.6, 0.6, 0.62], matrix: place(1.5, 2.2, 0) },
    { geo: new THREE.BoxGeometry(2.1, 0.16, 2.5), color: [0.22, 0.22, 0.23], matrix: place(1.5, 3.06, 0) },
    // Load bed with a canvas tilt.
    { geo: new THREE.BoxGeometry(5.0, 0.4, 2.6), color: [0.32, 0.28, 0.23], matrix: place(-1.6, 1.35, 0) },
    { geo: new THREE.BoxGeometry(4.7, 1.9, 2.45), color: [0.78, 0.75, 0.68], matrix: place(-1.6, 2.5, 0) },
    { geo: new THREE.BoxGeometry(4.8, 0.2, 2.6), color: [0.55, 0.52, 0.46], matrix: place(-1.6, 3.5, 0) },
    { geo: new THREE.BoxGeometry(0.26, 1.1, 2.0), color: CHROME, matrix: place(3.6, 1.2, 0) },
    ...wheels(2.4, 1.25, 0.72),
  ]);
}

/** Two glowing lamps at the nose of a car, drawn only after dark. */
export function headlampGeometry(): THREE.BufferGeometry {
  return merge([
    { geo: new THREE.SphereGeometry(0.34, 8, 6), color: [1, 1, 1], matrix: place(0, 0, 0.78) },
    { geo: new THREE.SphereGeometry(0.34, 8, 6), color: [1, 1, 1], matrix: place(0, 0, -0.78) },
  ]);
}

// ------------------------------------------------------------------ street

/** Cast-iron standard with a lantern head. */
/** The original's corner lamp stands about 1.8 people tall (Gold Rush street
 * view, 71 px vs 40 px); the authored 4.62 m post is scaled to that (A23). */
export const LAMP_SCALE = 3.25 / 4.62;
/** The original's sidewalk tree stands about 2.1 people tall (84 px vs 40 px). */
export const TREE_SCALE = 3.8 / 5.32;

export function lampPostGeometry(): THREE.BufferGeometry {
  const iron: [number, number, number] = [0.17, 0.17, 0.18];
  return merge([
    { geo: new THREE.CylinderGeometry(.14, .18, .36, 10), color: iron, matrix: place(0, .18, 0) },
    { geo: new THREE.CylinderGeometry(.055, .085, 3.78, 10), color: iron, matrix: place(0, 2.25, 0) },
    { geo: new THREE.CylinderGeometry(.10, .07, .12, 10), color: iron, matrix: place(0, 4.14, 0) },
    { geo: new THREE.CylinderGeometry(.04, .04, .92, 8), color: iron, matrix: place(0, 4.16, 0, 0, 0, Math.PI / 2) },
    ...[-.44, .44].map(x => ({ geo: new THREE.CylinderGeometry(.11, .085, .12, 10), color: iron, matrix: place(x, 4.24, 0) })),
    ...[-.44, .44].map(x => ({ geo: new THREE.SphereGeometry(.186, 12, 8), color: [.82, .78, .66] as [number, number, number], matrix: place(x, 4.43, 0) })),
  ]).scale(LAMP_SCALE, LAMP_SCALE, LAMP_SCALE);
}

/** The lantern glass — a separate mesh so it can light up at dusk. */
export function lampGlowGeometry(): THREE.BufferGeometry {
  return merge([
    ...[-.44, .44].map(x => ({ geo: new THREE.SphereGeometry(.19, 12, 8), color: [1, 1, 1] as [number, number, number], matrix: place(x, 4.43, 0) })),
  ]).scale(LAMP_SCALE, LAMP_SCALE, LAMP_SCALE);
}

export function hydrantGeometry(): THREE.BufferGeometry {
  const darkIron: [number, number, number] = [0.20, 0.21, 0.22];
  const vermilion: [number, number, number] = [0.74, 0.18, 0.13];
  const silverIron: [number, number, number] = [0.74, 0.75, 0.73];
  return merge([
    // Cast-iron kerb base flange (x in [-0.20, +0.20], y in [0, 0.05])
    { geo: new THREE.CylinderGeometry(0.185, 0.20, 0.05, 10), color: darkIron, matrix: place(0, 0.025, 0) },
    // Fire-plug vermilion standpipe barrel
    { geo: new THREE.CylinderGeometry(0.145, 0.175, 0.53, 10), color: vermilion, matrix: place(0, 0.315, 0) },
    // Contrasting weathered-iron upper flange & bonnet dome + operating nut (max.y = 0.7800 exact)
    { geo: new THREE.CylinderGeometry(0.165, 0.165, 0.045, 10), color: silverIron, matrix: place(0, 0.595, 0) },
    { geo: new THREE.SphereGeometry(0.145, 10, 8), color: silverIron, matrix: place(0, 0.615, 0) },
    { geo: new THREE.CylinderGeometry(0.038, 0.045, 0.04, 6), color: silverIron, matrix: place(0, 0.76, 0) },
    // Side hose-nozzle bosses & silver caps along local Z (size.x stays <= 0.40)
    { geo: new THREE.CylinderGeometry(0.072, 0.072, 0.38, 8), color: vermilion, matrix: place(0, 0.43, 0, Math.PI / 2, 0, 0) },
    { geo: new THREE.CylinderGeometry(0.082, 0.082, 0.05, 8), color: silverIron, matrix: place(0, 0.43, -0.205, Math.PI / 2, 0, 0) },
    { geo: new THREE.CylinderGeometry(0.082, 0.082, 0.05, 8), color: silverIron, matrix: place(0, 0.43, 0.205, Math.PI / 2, 0, 0) },
  ]);
}

/** Galvanised municipal refuse can, common beside shopfronts and tenements.
 * Brightened zinc body, crisp dark corrugation ribs, side wire handles, and a
 * domed lid keep it readable against grey pavement from isometric height. */
export function trashCanGeometry(): THREE.BufferGeometry {
  const zinc: [number, number, number] = [0.52, 0.54, 0.53];
  const ribDark: [number, number, number] = [0.26, 0.28, 0.27];
  const lidBright: [number, number, number] = [0.60, 0.62, 0.60];
  const parts: Part[] = [
    // Bottom ring & tapered galvanized barrel
    { geo: new THREE.CylinderGeometry(0.235, 0.24, 0.04, 12), color: ribDark, matrix: place(0, 0.02, 0) },
    { geo: new THREE.CylinderGeometry(0.27, 0.23, 0.70, 12), color: zinc, matrix: place(0, 0.37, 0) },
    // Side wire handles (size.x = 0.61 < 0.70)
    { geo: new THREE.BoxGeometry(0.03, 0.11, 0.08), color: ribDark, matrix: place(-0.285, 0.58, 0) },
    { geo: new THREE.BoxGeometry(0.03, 0.11, 0.08), color: ribDark, matrix: place(0.285, 0.58, 0) },
    // Domed galvanized lid & top handle (max.y = 0.87 exact)
    { geo: new THREE.CylinderGeometry(0.295, 0.305, 0.045, 12), color: lidBright, matrix: place(0, 0.7425, 0) },
    { geo: new THREE.CylinderGeometry(0.14, 0.29, 0.055, 12), color: lidBright, matrix: place(0, 0.7925, 0) },
    { geo: new THREE.BoxGeometry(0.13, 0.05, 0.035), color: ribDark, matrix: place(0, 0.845, 0) },
  ];
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI * 2) / 8;
    parts.push({
      geo: new THREE.BoxGeometry(0.026, 0.58, 0.026),
      color: ribDark,
      matrix: place(Math.cos(a) * 0.252, 0.38, Math.sin(a) * 0.252, 0, -a, 0),
    });
  }
  return merge(parts);
}

export function treeGeometry(): THREE.BufferGeometry {
  const rgb = (hex: number) => new THREE.Color(hex).toArray() as [number, number, number];
  const bark = rgb(0x493b2b);
  const parts: Part[] = [
    { geo: new THREE.CylinderGeometry(.075, .115, 2.9, 8), color: bark, matrix: place(0, 1.45, 0) },
  ];
  // Thin forks stay visible below the crown, unlike the old intersecting
  // icosahedra, which read as three pale stones from street distance.
  for (const [x, y, z] of [[-.72, 3.45, .18], [.76, 3.35, -.12], [.08, 3.65, -.67]]) {
    const start = new THREE.Vector3(0, 2.35, 0);
    const end = new THREE.Vector3(x, y, z);
    const direction = end.clone().sub(start);
    const matrix = new THREE.Matrix4().compose(start.add(end).multiplyScalar(.5),
      new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.clone().normalize()),
      new THREE.Vector3(1, 1, 1));
    parts.push({ geo: new THREE.CylinderGeometry(.035, .065, direction.length(), 6), color: bark, matrix });
  }
  const crown = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) => {
    const geo = new THREE.SphereGeometry(1, 9, 7);
    geo.scale(sx, sy, sz);
    parts.push({ geo, color: rgb(hex), matrix: place(x, y, z) });
  };
  // Overlapping olive lobes form a single irregular canopy with a narrow
  // trunk and the same approximate street footprint as the original prop.
  crown(0, 4.15, 0, 1.16, 1.17, 1.03, 0x5b7138);
  crown(-.70, 3.65, .14, .76, .82, .68, 0x4d6735);
  crown(.73, 3.62, -.14, .80, .84, .72, 0x658043);
  crown(.04, 3.60, -.62, .67, .73, .62, 0x526b36);
  return merge(parts).scale(TREE_SCALE, TREE_SCALE, TREE_SCALE);
}

/** A rooftop water tank on a timber/steel frame. Mapped to Quadrant A of RooftopPropAtlas. */
export function waterTankGeometry(): THREE.BufferGeometry {
  const trestleSteel: [number, number, number] = [0.46, 0.48, 0.50];
  const ironHoop: [number, number, number] = [0.24, 0.25, 0.26];
  const parts: Part[] = [
    // Warm weathered redwood/cedar stave tank barrel
    {
      geo: remapUvs(new THREE.CylinderGeometry(1.35, 1.35, 2.6, 14), 0.01, 0.49, 0.585, 0.908),
      color: [0.88, 0.72, 0.56],
      matrix: place(0, 3.5, 0),
    },
    // Weathered dark-slate conical shingle roof cap + finial
    {
      geo: remapUvs(new THREE.ConeGeometry(1.52, 0.88, 14), 0.015, 0.485, 0.92, 0.992),
      color: [0.56, 0.51, 0.46],
      matrix: place(0, 5.22, 0),
    },
    {
      geo: remapUvs(new THREE.CylinderGeometry(0.06, 0.09, 0.32, 6), 0.02, 0.48, 0.505, 0.575),
      color: ironHoop,
      matrix: place(0, 5.74, 0),
    },
    // Tank bottom platform deck
    {
      geo: remapUvs(new THREE.CylinderGeometry(1.44, 1.44, 0.14, 12), 0.02, 0.48, 0.505, 0.575),
      color: trestleSteel,
      matrix: place(0, 2.18, 0),
    },
  ];
  // Proud iron tension hoops
  for (const hy of [2.62, 3.25, 3.88, 4.46]) {
    parts.push({
      geo: remapUvs(new THREE.CylinderGeometry(1.375, 1.375, 0.055, 14), 0.02, 0.48, 0.505, 0.575),
      color: ironHoop,
      matrix: place(0, hy, 0),
    });
  }
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      parts.push({
        geo: remapUvs(new THREE.BoxGeometry(0.18, 2.2, 0.18), 0.02, 0.48, 0.505, 0.575),
        color: trestleSteel,
        matrix: place(sx * 0.98, 1.1, sz * 0.98),
      });
    }
  }
  // Horizontal & cross-tie steel trestle struts
  for (const sz of [-0.98, 0.98]) {
    parts.push({
      geo: remapUvs(new THREE.BoxGeometry(1.96, 0.09, 0.09), 0.02, 0.48, 0.505, 0.575),
      color: trestleSteel,
      matrix: place(0, 1.15, sz),
    });
  }
  for (const sx of [-0.98, 0.98]) {
    parts.push({
      geo: remapUvs(new THREE.BoxGeometry(0.09, 0.09, 1.96), 0.02, 0.48, 0.505, 0.575),
      color: trestleSteel,
      matrix: place(sx, 1.15, 0),
    });
  }
  return merge(parts);
}

/** Open iron landing and a complete descending flight, hung on +Z.
 * Every instance joins the next 4.2 m floor below, so the last landing never
 * emits an unused ladder above the roof. The front flight leaves headroom. */
export function fireEscapeGeometry(): THREE.BufferGeometry {
  const iron = new THREE.Color(0x424640).toArray() as [number, number, number];
  const parts: Part[] = [];
  const box = (w: number, h: number, d: number, x: number, y: number, z: number) =>
    parts.push({ geo: new THREE.BoxGeometry(w, h, d), color: iron, matrix: place(x, y, z) });
  const beam = (a: THREE.Vector3, b: THREE.Vector3, thickness: number) => {
    const direction = b.clone().sub(a);
    const matrix = new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(.5),
      new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.clone().normalize()),
      new THREE.Vector3(1, 1, 1));
    parts.push({ geo: new THREE.BoxGeometry(thickness, direction.length(), thickness), color: iron, matrix });
  };
  const f = FIRE_ESCAPE, half = f.width / 2;
  // Open load-bearing grating: daylight remains between the individual bars.
  for (let i = 0; i <= 10; i++) box(.07, .05, f.landingDepth, -half + i * f.width / 10, -.025, f.landingDepth / 2);
  for (const z of [.025, f.landingDepth - .025]) box(f.width, .08, .065, 0, -.04, z);
  // End bridges meet the upper and lower ends of the front-mounted flight.
  // Their open middle leaves full headroom over the stair below.
  for (const side of [-1, 1]) {
    box(.075, .08, f.outerDepth, side * half, -.04, f.outerDepth / 2);
    for (const z of [1.15, 1.56, 1.97]) box(.55, .05, .065, side * 2.025, -.025, z);
    for (const z of [.04, 1.10, 1.99]) box(.065, f.railHeight, .065, side * half, f.railHeight / 2, z);
    box(.065, .065, f.outerDepth, side * half, f.railHeight, f.outerDepth / 2);
    box(.55, .065, .065, side * 2.025, f.railHeight, 1.99);
  }
  // Front guard rails stop short of the two access bridges.
  for (const x of [-1.65, 1.65]) box(.065, f.railHeight, .065, x, f.railHeight / 2, 1.10);
  for (const y of [.52, f.railHeight]) box(3.3, .065, .065, 0, y, 1.10);
  const lowerX = -f.flightRun / 2, upperX = f.flightRun / 2;
  // Stringers and handrails connect identical points on adjacent landings.
  for (const z of [f.flightCentreZ - f.flightWidth / 2, f.flightCentreZ + f.flightWidth / 2]) {
    beam(new THREE.Vector3(lowerX, -f.rise, z), new THREE.Vector3(upperX, 0, z), .075);
    beam(new THREE.Vector3(lowerX, -f.rise + .97, z), new THREE.Vector3(upperX, .97, z), .06);
    beam(new THREE.Vector3(lowerX, -f.rise, z), new THREE.Vector3(lowerX, -f.rise + .97, z), .06);
    beam(new THREE.Vector3(upperX, 0, z), new THREE.Vector3(upperX, .97, z), .06);
  }
  // Discrete level treads replace the opaque ramp. The first rests on the
  // previous landing (or pavement), and the last meets this landing at y=0.
  for (let step = 0; step <= f.steps; step++) {
    const t = step / f.steps;
    box(.18, .045, f.flightWidth, lowerX + t * f.flightRun, -f.rise + t * f.rise - .0225, f.flightCentreZ);
  }
  const result = merge(parts);
  for (const part of parts) part.geo.dispose();
  result.name = 'open-iron-fire-escape';
  result.userData.floorRiseMetres = f.rise;
  return result;
}

/**
 * One bay of a saw-tooth factory roof: a right-angled prism with the glazed
 * north light standing vertical at +Z and slate sloping away to -Z. Written
 * out as explicit vertices so it survives the non-uniform scaling that fits
 * it to a building's footprint.
 */
export function sawtoothGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const uv: number[] = [];
  const slate: [number, number, number] = [0.74, 0.75, 0.77];
  const glass: [number, number, number] = [0.94, 0.97, 0.97];
  const under: [number, number, number] = [0.56, 0.55, 0.53];

  const tri = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    ua: [number, number],
    ub: [number, number],
    uc: [number, number],
    k: [number, number, number],
  ) => {
    for (const v of [a, b, c]) pos.push(v[0], v[1], v[2]);
    uv.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
    for (let i = 0; i < 3; i++) col.push(k[0], k[1], k[2]);
  };
  const quad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    u0: number,
    u1: number,
    v0: number,
    v1: number,
    k: [number, number, number],
  ) => {
    tri(a, b, c, [u0, v0], [u0, v1], [u1, v1], k);
    tri(a, c, d, [u0, v0], [u1, v1], [u1, v0], k);
  };

  const x0 = -0.5;
  const x1 = 0.5;
  // Profile: eaves at -Z on the deck, ridge above the glazing at +Z.
  const A0: [number, number, number] = [x0, 0.06, -0.5];
  const A1: [number, number, number] = [x1, 0.06, -0.5];
  const B0: [number, number, number] = [x0, 0.06, 0.5];
  const B1: [number, number, number] = [x1, 0.06, 0.5];
  const C0: [number, number, number] = [x0, 1, 0.5];
  const C1: [number, number, number] = [x1, 1, 0.5];

  quad(A0, C0, C1, A1, 0.515, 0.735, 0.19, 0.485, slate); // sloping slate -> Quadrant D slate shingles
  quad(B1, C1, C0, B0, 0.52, 0.98, 0.53, 0.97, glass); // vertical north-light glazing -> Quadrant B wire-glass
  quad(A1, B1, B0, A0, 0.515, 0.735, 0.02, 0.165, under); // deck -> Quadrant D stone/trim
  tri(A0, B0, C0, [0.52, 0.02], [0.73, 0.02], [0.73, 0.165], under); // end caps
  tri(A1, C1, B1, [0.52, 0.02], [0.73, 0.165], [0.73, 0.02], under);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return geo;
}

/** A classical column with base and capital, one metre tall before scaling. */
export function columnGeometry(): THREE.BufferGeometry {
  const stone: [number, number, number] = [1, 1, 1];
  return merge([
    { geo: new THREE.BoxGeometry(1.5, 0.12, 1.5), color: [0.92, 0.92, 0.9], matrix: place(0, 0.06, 0) },
    { geo: new THREE.CylinderGeometry(0.44, 0.5, 0.78, 10), color: stone, matrix: place(0, 0.5, 0) },
    { geo: new THREE.BoxGeometry(1.35, 0.14, 1.35), color: [0.95, 0.95, 0.93], matrix: place(0, 0.94, 0) },
  ]);
}

/** A centred pediment: local X is width, Y is up, Z is shallow depth.
 * The triangle rests exactly on the entablature; its apex is above x=0. */
export function pedimentGeometry(): THREE.BufferGeometry {
  const triangle = new THREE.Shape();
  triangle.moveTo(-.5, 0);
  triangle.lineTo(.5, 0);
  triangle.lineTo(0, .55);
  triangle.closePath();
  const prism = new THREE.ExtrudeGeometry(triangle, { depth: 1, bevelEnabled: false });
  prism.translate(0, .26, -.5);
  const base = new THREE.BoxGeometry(1, .26, 1);
  const geometry = merge([
    { geo: base, color: [1, 1, 1], matrix: place(0, .13, 0) },
    { geo: prism, color: [.96, .96, .94] },
  ]);
  base.dispose(); prism.dispose();
  return geometry;
}

/** Neo-Gothic stone belfry with real 4-sided openings, corner pinnacles, octagonal slate spire, and copper-collared cross.
 * Preserves BELFRY dimensions (height = 9.23, width < 3.1), < 220 triangles, and ORNAMENT_PALETTE vertex colours. */
export function spireGeometry(): THREE.BufferGeometry {
  const stone = ornamentRgb(ORNAMENT_PALETTE.stone), trim = ornamentRgb(ORNAMENT_PALETTE.trim);
  const slate = ornamentRgb(ORNAMENT_PALETTE.slate), metal = ornamentRgb(ORNAMENT_PALETTE.metal);
  const copper = ornamentRgb(ORNAMENT_PALETTE.copper);
  const stoneUv = (g: THREE.BufferGeometry) => remapUvs(g, 0.515, 0.735, 0.015, 0.17);
  const slateUv = (g: THREE.BufferGeometry) => remapUvs(g, 0.515, 0.735, 0.19, 0.485);
  const copperUv = (g: THREE.BufferGeometry) => remapUvs(g, 0.765, 0.985, 0.04, 0.48);

  const parts: Part[] = [
    { geo: stoneUv(new THREE.BoxGeometry(2.8, 1.12, 2.8)), color: stone, matrix: place(0, 0.56, 0) },
    { geo: stoneUv(new THREE.BoxGeometry(2.96, 0.12, 2.96)), color: trim, matrix: place(0, 1.10, 0) },
  ];
  // Four stone corner piers leave front, rear and side belfry openings clear at y = 1.77.
  for (const x of [-1.12, 1.12]) {
    for (const z of [-1.12, 1.12]) {
      parts.push({ geo: stoneUv(new THREE.BoxGeometry(0.40, 1.22, 0.40)), color: stone, matrix: place(x, 1.77, z) });
      // Pointed Neo-Gothic stone corner pinnacles above the upper cornice
      parts.push({ geo: stoneUv(new THREE.ConeGeometry(0.21, 0.56, 4)), color: trim, matrix: place(x * 1.035, 2.93, z * 1.035, 0, Math.PI / 4, 0) });
    }
  }
  parts.push(
    // Stone lancet architrave frieze + upper projecting cornice above openingTop (2.38)
    { geo: stoneUv(new THREE.BoxGeometry(2.74, 0.14, 2.74)), color: stone, matrix: place(0, 2.45, 0) },
    { geo: stoneUv(new THREE.BoxGeometry(2.98, 0.14, 2.98)), color: trim, matrix: place(0, 2.58, 0) },
    // Suspended cast bronze church bell
    { geo: copperUv(new THREE.ConeGeometry(0.44, 0.60, 8)), color: ornamentRgb(ORNAMENT_PALETTE.shadow), matrix: place(0, 2.00, 0) },
    // Crisp octagonal dark-slate steeple spire (y = 2.63..8.49)
    { geo: slateUv(new THREE.ConeGeometry(1.46, 5.86, 8)), color: slate, matrix: place(0, 5.56, 0, 0, Math.PI / 8, 0) },
    // Verdigris copper finial collar + Latin cross topping out at BELFRY.height = 9.23
    { geo: copperUv(new THREE.BoxGeometry(0.22, 0.18, 0.22)), color: copper, matrix: place(0, 8.44, 0) },
    { geo: copperUv(new THREE.BoxGeometry(0.12, 0.86, 0.12)), color: metal, matrix: place(0, 8.80, 0) },
    { geo: copperUv(new THREE.BoxGeometry(0.60, 0.12, 0.12)), color: metal, matrix: place(0, 9.00, 0) },
  );
  const result = merge(parts);
  result.name = 'roof-mounted-belfry-and-spire';
  result.userData.openBelfry = true;
  return result;
}

/** Beaux-Arts civic dome: windowed octagonal stone drum, ribbed verdigris copper dome, and lantern cupola.
 * Preserves CIVIC_DOME envelope (width ~2.16, height ~1.855) and maps to Quadrant D of RooftopPropAtlas. */
export function domeGeometry(): THREE.BufferGeometry {
  const stone = ornamentRgb(ORNAMENT_PALETTE.stone);
  const trim = ornamentRgb(ORNAMENT_PALETTE.trim);
  const copper = ornamentRgb(ORNAMENT_PALETTE.copper);
  const shadow = ornamentRgb(ORNAMENT_PALETTE.shadow);
  const metal = ornamentRgb(ORNAMENT_PALETTE.metal);
  const stoneUv = (g: THREE.BufferGeometry) => remapUvs(g, 0.515, 0.735, 0.015, 0.17);
  const copperUv = (g: THREE.BufferGeometry) => remapUvs(g, 0.76, 0.985, 0.04, 0.48);

  const dome = copperUv(new THREE.SphereGeometry(0.98, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2));
  dome.scale(1, 0.80, 1);

  const parts: Part[] = [
    // Stepped octagonal limestone plinth & windowed clerestory drum (y = 0..0.52)
    { geo: stoneUv(new THREE.CylinderGeometry(1.06, 1.08, 0.14, 12)), color: trim, matrix: place(0, 0.07, 0) },
    { geo: stoneUv(new THREE.CylinderGeometry(0.98, 1.01, 0.34, 12)), color: stone, matrix: place(0, 0.31, 0) },
    // Dark clerestory window band recessed slightly inside colonnade piers
    { geo: stoneUv(new THREE.CylinderGeometry(0.995, 0.995, 0.17, 12)), color: shadow, matrix: place(0, 0.31, 0) },
    // Projecting stone cornice ring beneath copper dome
    { geo: stoneUv(new THREE.CylinderGeometry(1.05, 1.02, 0.07, 16)), color: trim, matrix: place(0, 0.50, 0) },
    // Ribbed oxidized verdigris-copper hemisphere (y = 0.51..1.29)
    { geo: dome, color: copper, matrix: place(0, 0.51, 0) },
    // Octagonal cupola lantern + copper cap + gilded finial (topping at y = 1.855)
    { geo: stoneUv(new THREE.CylinderGeometry(0.24, 0.27, 0.25, 8)), color: trim, matrix: place(0, 1.38, 0) },
    { geo: stoneUv(new THREE.CylinderGeometry(0.25, 0.25, 0.11, 8)), color: shadow, matrix: place(0, 1.38, 0) },
    { geo: copperUv(new THREE.ConeGeometry(0.28, 0.20, 8)), color: copper, matrix: place(0, 1.60, 0) },
    { geo: copperUv(new THREE.CylinderGeometry(0.035, 0.06, 0.20, 6)), color: metal, matrix: place(0, 1.755, 0) },
  ];

  // 12 classical drum colonnettes & 12 standing-seam copper dome ribs
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI * 2) / 12;
    const cx = Math.cos(a);
    const cz = Math.sin(a);
    parts.push({
      geo: stoneUv(new THREE.BoxGeometry(0.085, 0.33, 0.085)),
      color: trim,
      matrix: place(cx * 0.99, 0.31, cz * 0.99, 0, -a, 0),
    });
    parts.push({
      geo: copperUv(new THREE.BoxGeometry(0.045, 0.62, 0.055)),
      color: trim,
      matrix: place(cx * 0.78, 0.88, cz * 0.78, cz * 0.48, 0, -cx * 0.48),
    });
  }

  const result = merge(parts);
  result.name = 'shallow-civic-dome';
  return result;
}

function singleTriGeometry(
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
): THREE.BufferGeometry {
  const va = new THREE.Vector3(...a);
  const vb = new THREE.Vector3(...b);
  const vc = new THREE.Vector3(...c);
  const n = vb.clone().sub(va).cross(vc.clone().sub(va)).normalize();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b, ...c], 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute([n.x, n.y, n.z, n.x, n.y, n.z, n.x, n.y, n.z], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2));
  return g;
}

/**
 * Tailored 1930s canvas shopfront awning in unit local space:
 * - `x in [-0.5, +0.5]`
 * - Wall header bar flush at `z = 0, y = 0`
 * - Slopes DOWNWARD (`rx ≈ +0.415 rad`) to the front roller bar at `(y = -0.44, z = 1.0)`
 * - Closed triangular side cheeks and a 9-tab scalloped front valance down to `y = -0.66`.
 */
export function awningGeometry(): THREE.BufferGeometry {
  const drop = 0.44;
  const slopeLen = Math.hypot(1.0, drop);
  const slopeRx = Math.atan2(drop, 1.0); // +0.4145 rad tilts +Z downward
  const parts: Part[] = [
    // Wall header batten seated flush at z = 0..0.036, y ≈ 0
    { geo: new THREE.BoxGeometry(1.0, 0.04, 0.036), color: [0.80, 0.78, 0.74], matrix: place(0, -0.012, 0.018) },
    // Sloped canvas canopy from (y = 0, z = 0) down to (y = -0.44, z = 1.0)
    {
      geo: new THREE.BoxGeometry(1.0, 0.024, slopeLen),
      color: [1, 1, 1],
      matrix: place(0, -drop * 0.5 - 0.01, 0.5, slopeRx, 0, 0),
    },
    // Closed triangular side cheeks (outer & inner faces for crisp silhouettes)
    { geo: singleTriGeometry([-0.5, -drop, 0.0], [-0.5, -drop, 1.0], [-0.5, 0.0, 0.0]), color: [0.85, 0.85, 0.85] },
    { geo: singleTriGeometry([-0.49, 0.0, 0.0], [-0.49, -drop, 1.0], [-0.49, -drop, 0.0]), color: [0.72, 0.72, 0.72] },
    { geo: singleTriGeometry([0.5, -drop, 1.0], [0.5, -drop, 0.0], [0.5, 0.0, 0.0]), color: [0.85, 0.85, 0.85] },
    { geo: singleTriGeometry([0.49, 0.0, 0.0], [0.49, -drop, 0.0], [0.49, -drop, 1.0]), color: [0.72, 0.72, 0.72] },
    // Continuous upper front valance joined directly at (y = -0.44, z = 1.0) with zero air gap
    { geo: new THREE.BoxGeometry(1.0, 0.125, 0.026), color: [0.92, 0.92, 0.92], matrix: place(0, -0.50, 0.987) },
  ];

  // 9 scalloped / tabbed valance drops reaching y = -0.66
  const bays = 9;
  const bayW = 1.0 / bays;
  for (let i = 0; i < bays; i++) {
    const cx = -0.5 + (i + 0.5) * bayW;
    parts.push({
      geo: new THREE.BoxGeometry(bayW * 0.82, 0.10, 0.024),
      color: [0.90, 0.90, 0.90],
      matrix: place(cx, -0.61, 0.988),
    });
  }
  return merge(parts);
}

/**
 * Untinted companion mesh for `awningGeometry()`:
 * - Alternating aged-cream woven canvas stripes (`#e4dac6`) seated `+0.006m` proud of the dyed slope & valance tabs
 * - Two wrought-iron diagonal stay arms (`#222426`) from `(±0.46, -0.72, 0.01)` to `(±0.46, -0.45, 0.96)`.
 */
export function awningStripeGeometry(): THREE.BufferGeometry {
  const drop = 0.44;
  const slopeLen = Math.hypot(1.0, drop);
  const slopeRx = Math.atan2(drop, 1.0);
  // Normal of the sloped deck (+0, +1/slopeLen, +drop/slopeLen) for +0.006m proud offset
  const ny = 1.0 / slopeLen;
  const nz = drop / slopeLen;
  const cream: [number, number, number] = [0.86, 0.80, 0.68]; // #e4dac6 aged cream
  const iron: [number, number, number] = [0.13, 0.14, 0.15]; // #222426 wrought iron

  const parts: Part[] = [];
  const bays = 9;
  const bayW = 1.0 / bays;
  const stripeW = bayW * 0.84;

  // Alternating cream stripes on bays 1, 3, 5, 7 (aligned 1:1 with scalloped valance tabs)
  for (const idx of [1, 3, 5, 7]) {
    const cx = -0.5 + (idx + 0.5) * bayW;
    parts.push({
      geo: new THREE.BoxGeometry(stripeW, 0.01, slopeLen - 0.012),
      color: cream,
      matrix: place(cx, -drop * 0.5 + ny * 0.006, 0.5 + nz * 0.006, slopeRx, 0, 0),
    });
    parts.push({
      geo: new THREE.BoxGeometry(stripeW * 0.96, 0.215, 0.008),
      color: cream,
      matrix: place(cx, -0.548, 1.005),
    });
  }

  // Two wrought-iron diagonal stay rods + wall brackets
  const up = new THREE.Vector3(0, 1, 0);
  for (const xSide of [-0.46, 0.46]) {
    const start = new THREE.Vector3(xSide, -0.72, 0.01);
    const end = new THREE.Vector3(xSide, -0.45, 0.96);
    const delta = end.clone().sub(start);
    const len = delta.length();
    const mid = start.clone().add(end).multiplyScalar(0.5);
    const rodMat = M().compose(
      mid,
      new THREE.Quaternion().setFromUnitVectors(up, delta.normalize()),
      new THREE.Vector3(1, 1, 1),
    );
    parts.push({ geo: new THREE.CylinderGeometry(0.014, 0.014, len, 6), color: iron, matrix: rodMat });
    parts.push({ geo: new THREE.BoxGeometry(0.032, 0.065, 0.02), color: iron, matrix: place(xSide, -0.72, 0.01) });
  }

  return merge(parts);
}

/**
 * 1930s Vertical Projecting Blade Sign (~0.22m thick, 3.1m tall, projecting 0.95m
 * along +Z on two wrought-iron brackets). UV-mapped side faces allow porcelain-enamel
 * lettering and bulb-trimmed night illumination via instanced UVs.
 */
export function verticalBladeSignGeometry(): THREE.BufferGeometry {
  const iron: [number, number, number] = [0.16, 0.17, 0.18];
  const rim: [number, number, number] = [0.76, 0.68, 0.48];
  const cabinet = new THREE.BoxGeometry(0.20, 3.05, 0.68).toNonIndexed();
  cabinet.translate(0, 0, 0.60);
  const nrm = cabinet.getAttribute('normal');
  const pos = cabinet.getAttribute('position');
  const uv = cabinet.getAttribute('uv');
  for (let i = 0; i < pos.count; i++) {
    if (Math.abs(nrm.getX(i)) > 0.5) {
      const u = (pos.getZ(i) - 0.26) / 0.68;
      const v = (pos.getY(i) + 1.525) / 3.05;
      uv.setXY(i, Math.max(0, Math.min(1, u)), Math.max(0, Math.min(1, v)));
    } else {
      uv.setXY(i, 0.02, 0.02);
    }
  }
  const parts: Part[] = [
    { geo: cabinet, color: [1, 1, 1] },
    { geo: setAllUvs(new THREE.BoxGeometry(0.24, 0.12, 0.74), 0.02, 0.02), color: rim, matrix: place(0, 1.56, 0.60) },
    { geo: setAllUvs(new THREE.BoxGeometry(0.16, 0.14, 0.48), 0.02, 0.02), color: rim, matrix: place(0, -1.58, 0.60) },
    { geo: setAllUvs(new THREE.BoxGeometry(0.05, 0.06, 0.30), 0.02, 0.02), color: iron, matrix: place(0, 1.12, 0.15) },
    { geo: setAllUvs(new THREE.BoxGeometry(0.05, 0.06, 0.30), 0.02, 0.02), color: iron, matrix: place(0, -1.12, 0.15) },
    { geo: setAllUvs(new THREE.BoxGeometry(0.12, 0.22, 0.03), 0.02, 0.02), color: iron, matrix: place(0, 1.12, 0.015) },
    { geo: setAllUvs(new THREE.BoxGeometry(0.12, 0.22, 0.03), 0.02, 0.02), color: iron, matrix: place(0, -1.12, 0.015) },
  ];
  return merge(parts);
}

/**
 * 1930s Stepped Art Deco Theatre / Hotel Canopy Marquee:
 * unit width 1.0, projecting 1.65m outward along +Z from z = 0, with stepped
 * bulb-lit fascia, warm soffit ceiling, and wrought-iron diagonal tie rods.
 */
export function steppedMarqueeGeometry(): THREE.BufferGeometry {
  const bronze: [number, number, number] = [0.34, 0.28, 0.21];
  const creamFascia: [number, number, number] = [0.95, 0.88, 0.72];
  const soffit: [number, number, number] = [0.88, 0.78, 0.58];
  const iron: [number, number, number] = [0.15, 0.16, 0.17];
  const parts: Part[] = [
    { geo: new THREE.BoxGeometry(1.0, 0.24, 1.65), color: bronze, matrix: place(0, 0, 0.825) },
    { geo: new THREE.BoxGeometry(0.94, 0.03, 1.54), color: soffit, matrix: place(0, -0.125, 0.82) },
    { geo: new THREE.BoxGeometry(0.94, 0.16, 0.04), color: creamFascia, matrix: place(0, 0.01, 1.655) },
    { geo: new THREE.BoxGeometry(0.04, 0.15, 1.46), color: creamFascia, matrix: place(-0.505, 0.01, 0.84) },
    { geo: new THREE.BoxGeometry(0.04, 0.15, 1.46), color: creamFascia, matrix: place(0.505, 0.01, 0.84) },
    { geo: new THREE.BoxGeometry(0.62, 0.14, 0.26), color: bronze, matrix: place(0, 0.18, 1.52) },
    { geo: new THREE.BoxGeometry(0.34, 0.10, 0.22), color: creamFascia, matrix: place(0, 0.29, 1.52) },
  ];
  const up = new THREE.Vector3(0, 1, 0);
  for (const xSide of [-0.36, 0.36]) {
    const start = new THREE.Vector3(xSide, 0.68, 0.02);
    const end = new THREE.Vector3(xSide, 0.12, 1.42);
    const delta = end.clone().sub(start);
    const rodMat = M().compose(
      start.clone().add(end).multiplyScalar(0.5),
      new THREE.Quaternion().setFromUnitVectors(up, delta.clone().normalize()),
      new THREE.Vector3(1, 1, 1),
    );
    parts.push({ geo: new THREE.CylinderGeometry(0.014, 0.014, delta.length(), 6), color: iron, matrix: rodMat });
    parts.push({ geo: new THREE.BoxGeometry(0.05, 0.10, 0.03), color: iron, matrix: place(xSide, 0.68, 0.015) });
  }
  return merge(parts);
}

function setAllUvs(geo: THREE.BufferGeometry, u: number, v: number): THREE.BufferGeometry {
  const out = geo.index ? geo.toNonIndexed() : geo;
  const uv = out.getAttribute('uv');
  if (uv) for (let i = 0; i < uv.count; i++) uv.setXY(i, u, v);
  return out;
}
