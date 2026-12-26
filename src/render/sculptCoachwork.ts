import * as THREE from 'three';
import { VEHICLE_TRIM_FINISH as FINISH, type VehicleTrimFinish } from './vehiclePaint';

export type Detail = 'high' | 'lod';
export interface CoachPart {
  geometry: THREE.BufferGeometry;
  color: number;
  paint?: boolean;
  finish?: VehicleTrimFinish;
}

/** Stations run rear-to-front along +X. Rake shifts the upper body along X in metres. */
export type CoachStation = readonly [
  x: number, bottom: number, belt: number, roof: number, halfWidth: number, rake?: number, tumblehome?: number, crown?: number,
];

// The seated figures share these longitudinal shifts with their steering wheels and benches.
export const SPEEDSTER_COCKPIT_SHIFT = .45;
export const FIRE_ENGINE_CAB_SHIFT = .89;

export function bonnetFirewallX(radiatorFace: number, tail: number, hoodFraction: number): number {
  return THREE.MathUtils.lerp(radiatorFace, tail, hoodFraction);
}

/** Resize a longitudinal section between two fixed model-space references. */
export function coachworkStretch(from: number, to: number, newFrom: number, newTo: number): (x: number) => number {
  const scale = (newTo - newFrom) / (to - from);
  return x => newFrom + (x - from) * scale;
}

export function shiftCoachStations(stations: readonly CoachStation[], atX: (x: number) => number): CoachStation[] {
  return stations.map(([x, ...station]) => [atX(x), ...station]);
}

function stationValue(stations: readonly CoachStation[], i: number, column: number): number {
  return stations[i][column] ?? (column === 6 ? 0.12 : 0);
}

function coachSection(stations: readonly CoachStation[], x: number): CoachStation {
  const right = stations.findIndex(section => section[0] > x);
  if (right === 0) return stations[0];
  if (right < 0) return stations[stations.length - 1];
  const j = right - 1;
  const i0 = Math.max(0, j - 1), i3 = Math.min(stations.length - 1, right + 1);
  const length = stations[right][0] - stations[j][0];
  const t = (x - stations[j][0]) / length;
  const t2 = t * t, t3 = t2 * t;
  const sample = (column: number) => {
    const a = stationValue(stations, j, column), b = stationValue(stations, right, column);
    const m0 = length * (b - stationValue(stations, i0, column)) / (stations[right][0] - stations[i0][0]);
    const m1 = length * (stationValue(stations, i3, column) - a) / (stations[i3][0] - stations[j][0]);
    const value = (2 * t3 - 3 * t2 + 1) * a + (t3 - 2 * t2 + t) * m0 +
      (-2 * t3 + 3 * t2) * b + (t3 - t2) * m1;
    return THREE.MathUtils.clamp(value, Math.min(a, b), Math.max(a, b));
  };
  return [x, sample(1), sample(2), sample(3), sample(4), sample(5), sample(6), sample(7)];
}

const EAVE_ANGLE = .86;
const EAVE = Math.sin(EAVE_ANGLE);
export const SMOKED_GLASS = 0x151f28;

function sectionPoint(section: CoachStation, angle: number): THREE.Vector3 {
  const [x, bottom, belt, roof, width, rake = 0, tumblehome = 0.12, crown = 0] = section;
  const s = Math.sin(angle), c = Math.cos(angle);
  if (crown > 0 && s >= 0) {
    const upper = s / EAVE;
    const rise = upper <= 1
      ? (roof - belt - crown) * upper
      : roof - belt - crown + crown * (s - EAVE) / (1 - EAVE);
    const lateral = upper <= 1 ? 1 - tumblehome * upper : (1 - tumblehome) * Math.abs(c) / Math.cos(EAVE_ANGLE);
    return new THREE.Vector3(x + rake * rise / (roof - belt), belt + rise, Math.sign(c) * width * lateral);
  }
  const upper = Math.max(0, s);
  const height = Math.sign(s) * Math.abs(s) ** (s >= 0 ? 0.87 : 0.58);
  const lateral = Math.sign(c) * Math.abs(c) ** (s >= 0 ? 0.58 : 0.50);
  return new THREE.Vector3(
    x + rake * upper,
    belt + height * (s >= 0 ? roof - belt : belt - bottom),
    lateral * width * (1 - tumblehome * upper - 0.065 * Math.max(0, -s)),
  );
}

/** Sample the body or follow its surface with glass, moulding and upholstery. */
export function coachPoint(stations: readonly CoachStation[], x: number, angle: number, offset = 0): THREE.Vector3 {
  const section = coachSection(stations, x);
  const point = sectionPoint(section, angle);
  if (offset !== 0) {
    const tangent = sectionPoint(coachSection(stations, x + 0.001), angle)
      .sub(sectionPoint(coachSection(stations, x - 0.001), angle));
    const around = sectionPoint(section, angle + 0.001).sub(sectionPoint(section, angle - 0.001));
    point.addScaledVector(tangent.cross(around).normalize(), offset);
  }
  return point;
}

function indexedSurface(positions: number[], indices: number[]): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function quad(indices: number[], a: number, b: number, c: number, d: number, reverse = false): void {
  if (reverse) indices.push(a, c, b, a, d, c);
  else indices.push(a, b, c, a, c, d);
}

export type WindowOpening = readonly [start: number, end: number, low: number, top: number];

export function sideWindowPair(x0: number, x1: number, low: number, top: number): [WindowOpening, WindowOpening] {
  return [[x0, x1, low, top], [x0, x1, Math.PI - top, Math.PI - low]];
}

const sorted = (positions: number[]) => [...new Set(positions)].sort((a, b) => a - b);

function sectionAngles(stations: readonly CoachStation[], detail: Detail, windows: readonly WindowOpening[] = []): number[] {
  const sides = detail === 'high' ? 28 : 12;
  const angles = Array.from({ length: sides }, (_, i) => 2 * Math.PI * i / sides);
  if (stations.some(section => section[7])) angles.push(EAVE_ANGLE, Math.PI - EAVE_ANGLE, Math.PI / 2);
  for (const [, , low, top] of windows) angles.push(low, top);
  return sorted(angles);
}

export function loftCoachwork(
  stations: readonly CoachStation[], detail: Detail, windows: readonly WindowOpening[] = [], openFront = false,
): THREE.BufferGeometry {
  const angles = sectionAngles(stations, detail, windows);
  const sides = angles.length;
  const subdiv = detail === 'high' ? (windows.length ? 3 : 4) : (windows.length ? 1 : 2);
  const xs = [stations[0][0]];
  for (let i = 1; i < stations.length; i++) {
    for (let j = 1; j <= subdiv; j++) {
      xs.push(THREE.MathUtils.lerp(stations[i - 1][0], stations[i][0], j / subdiv));
    }
  }
  for (const [start, end] of windows) xs.push(start, end);
  const rows = sorted(xs);
  const positions: number[] = [], indices: number[] = [];
  for (const [row, x] of rows.entries()) {
    const section = coachSection(stations, x);
    for (const [side, angle] of angles.entries()) {
      const point = sectionPoint(section, angle);
      positions.push(point.x, point.y, point.z);
      if (row === 0) continue;
      const next = (side + 1) % sides;
      const xMid = (rows[row - 1] + x) / 2;
      const aMid = (angle + (next ? angles[next] : 2 * Math.PI)) / 2;
      if (windows.some(([start, end, low, top]) => start < xMid && xMid < end && low < aMid && aMid < top)) continue;
      quad(indices, (row - 1) * sides + side, row * sides + side, row * sides + next, (row - 1) * sides + next);
    }
  }

  // End panels use separate vertices so their normals do not soften the firewall crease.
  for (const row of openFront ? [0] : [0, rows.length - 1]) {
    const base = positions.length / 3;
    positions.push(...positions.slice(row * sides * 3, (row + 1) * sides * 3));
    for (let side = 1; side < sides - 1; side++) {
      if (row === 0) indices.push(base, base + side, base + side + 1);
      else indices.push(base, base + side + 1, base + side);
    }
  }
  return indexedSurface(positions, indices);
}

export function addCoachWindow(
  parts: CoachPart[], shell: readonly CoachStation[], opening: WindowOpening, detail: Detail,
  color = SMOKED_GLASS, surround = 0x25292c,
): void {
  const [x0, x1, a0, a1] = opening;
  const edge = (inset: number, depth: number) => {
    const x = (u: number) => THREE.MathUtils.lerp(x0 + inset, x1 - inset, u);
    const a = (v: number) => THREE.MathUtils.lerp(a0 + inset, a1 - inset, v);
    const arch = depth < 0 ? .18 : 0;
    const knots = [[0,0], [.065,0], [.5,0], [.935,0], [1,0], [1,1 - arch],
      [.935,1 - arch * .32], [.75,1 - arch * .08], [.5,1],
      [.25,1 - arch * .08], [.065,1 - arch * .32], [0,1 - arch]];
    return knots.map(([u, v]) => coachPoint(shell, x(u), a(v), depth));
  };
  const outer = edge(-.012, .015), inner = edge(.011, -.035);
  const positions = [...outer, ...inner].flatMap(p => p.toArray());
  const indices: number[] = [];
  for (let i = 0; i < outer.length; i++) {
    const next = (i + 1) % outer.length;
    quad(indices, i, next, outer.length + next, outer.length + i);
  }
  parts.push({ geometry: indexedSurface(positions, indices), color: surround });
  parts.push({ geometry: coachPatch(shell, x0, x1, a0, a1, detail, -.036), color, finish: FINISH.glass });
}

export function addRakedWindshield(
  parts: CoachPart[], shell: readonly CoachStation[], detail: Detail,
  color: number, paint: boolean, visorColor = color,
): void {
  const front = shell[shell.length - 1];
  const [x, , belt, roof, width, rake = 0, , crown = .08] = front;
  const planeX = (y: number) => x + rake * Math.max(0, y - belt) / (roof - belt);
  const y0 = belt + .03, y1 = roof - crown - .04;
  const opening = new THREE.Path();
  const z0 = width * .83, z1 = width * .72;
  opening.moveTo(-z0 + .035, y0);
  opening.lineTo(z0 - .035, y0);
  opening.quadraticCurveTo(z0, y0, z0 - .005, y0 + .05);
  opening.lineTo(z1, y1 - .035);
  opening.quadraticCurveTo(z1 - .01, y1, z1 - .05, y1);
  opening.lineTo(-z1 + .05, y1);
  opening.quadraticCurveTo(-z1 + .01, y1, -z1, y1 - .035);
  opening.lineTo(-z0 + .005, y0 + .05);
  opening.quadraticCurveTo(-z0, y0, -z0 + .035, y0);
  opening.closePath();
  const outer = new THREE.Shape(sectionAngles(shell, detail).map(angle => {
    const point = sectionPoint(front, angle);
    return new THREE.Vector2(-point.z, point.y);
  }));
  outer.holes.push(opening);
  const place = (geometry: THREE.BufferGeometry, offset: number) => {
    geometry.rotateY(Math.PI / 2);
    const vertices = geometry.getAttribute('position');
    for (let i = 0; i < vertices.count; i++) vertices.setX(i, vertices.getX(i) + planeX(vertices.getY(i)) + offset);
    geometry.computeVertexNormals();
    return geometry;
  };
  const segments = detail === 'high' ? 4 : 2;
  parts.push({ geometry: place(new THREE.ExtrudeGeometry(outer, { depth: .036, bevelEnabled: false, curveSegments: segments }), -.036), color, paint });
  parts.push({ geometry: place(new THREE.ShapeGeometry(new THREE.Shape(opening.getPoints(segments)), segments), -.034), color: SMOKED_GLASS, finish: FINISH.glass });
  const brow = new THREE.BoxGeometry(.10, .024, z1 * 2 + .07).translate(planeX(y1) + .018, y1 + .020, 0);
  parts.push({ geometry: brow, color: visorColor, paint: paint && visorColor === color });
  const center = coachRod([new THREE.Vector3(planeX(y0) - .025, y0, 0), new THREE.Vector3(planeX(y1) - .025, y1, 0)], .009, 'lod');
  parts.push({ geometry: center, color: CHROME, finish: FINISH.chrome });
}

/** A rear-facing pressed panel, optionally cut out to leave a narrow seam. */
export function rearPanel(
  x: number, y: number, z: number, width: number, height: number, radius: number, detail: Detail, border = 0,
): THREE.BufferGeometry {
  const round = (path: THREE.Path, w: number, h: number, r: number) => {
    const a = w / 2, b = h / 2;
    path.moveTo(-a + r, -b);
    path.lineTo(a - r, -b);
    path.quadraticCurveTo(a, -b, a, -b + r);
    path.lineTo(a, b - r);
    path.quadraticCurveTo(a, b, a - r, b);
    path.lineTo(-a + r, b);
    path.quadraticCurveTo(-a, b, -a, b - r);
    path.lineTo(-a, -b + r);
    path.quadraticCurveTo(-a, -b, -a + r, -b);
  };
  const face = new THREE.Shape();
  round(face, width, height, radius);
  if (border > 0) {
    const hole = new THREE.Path();
    round(hole, width - border * 2, height - border * 2, Math.max(.002, radius - border));
    face.holes.push(hole);
  }
  return new THREE.ShapeGeometry(face, detail === 'high' ? 5 : 2).rotateY(-Math.PI / 2).translate(x, y, z);
}

interface RearDoor {
  x: number;
  width: number;
  bottom: number;
  top: number;
  split?: boolean;
  glass?: number;
  seam?: number;
}

/** Tailgate or upright coach doors with a pressed reveal and fitted pulls. */
export function addRearDoor(parts: CoachPart[], door: RearDoor, detail: Detail): void {
  const { x, width, bottom, top, split = false, glass, seam = 0x343439 } = door;
  const height = top - bottom, y = (top + bottom) / 2;
  const leaves = split ? [-1, 1] : [0];
  for (const side of leaves) {
    const z = side * width * .252;
    const span = split ? width * .484 : width;
    parts.push({ geometry: rearPanel(x - .008, y, z, span, height, .048, detail, .013), color: seam, finish: FINISH.matte });
    if (glass !== undefined) {
      const paneY = top - height * .27, paneH = height * .31;
      parts.push(
        { geometry: rearPanel(x - .014, paneY, z, span * .82, paneH, .036, detail), color: seam, finish: FINISH.matte },
        { geometry: rearPanel(x - .018, paneY, z, span * .74, paneH - .042, .022, detail), color: glass, finish: FINISH.glass },
      );
    }
    const pullZ = split ? side * .075 : 0;
    const pullY = y - height * .11;
    parts.push({
      geometry: coachRod([new THREE.Vector3(x - .012, pullY, pullZ - .054),
        new THREE.Vector3(x - .032, pullY, pullZ - .043), new THREE.Vector3(x - .032, pullY, pullZ + .042)], .013, 'lod'),
      color: CHROME, finish: FINISH.chrome,
    });
  }
}

export function addDoorHardware(parts: CoachPart[], shell: readonly CoachStation[], x: number, detail: Detail): void {
  for (const [angle, side] of [[0, 1], [Math.PI, -1]]) {
    const line = [[x, .065], [x, -.22], [x + .035, -.69]].map(([at, a]) => coachPoint(shell, at, angle + side * a, .009));
    const handle = [[x - .18, -.17], [x - .09, -.17], [x - .077, -.22]].map(([at, a]) => coachPoint(shell, at, angle + side * a, .025));
    parts.push({ geometry: coachRod(line, .006, detail), color: 0x292829, finish: FINISH.matte });
    parts.push({ geometry: coachRod(handle, .010, detail), color: CHROME, finish: FINISH.chrome });
  }
}

export function addBonnetTrim(parts: CoachPart[], bonnet: readonly CoachStation[], detail: Detail, bright = CHROME): void {
  const start = bonnet[0][0], end = bonnet[bonnet.length - 1][0];
  const line = (angle: number) => bonnet.map(([x], i) =>
    coachPoint(bonnet, i === 0 ? x + .008 : i === bonnet.length - 1 ? x - .012 : x, angle, .015));
  parts.push({ geometry: coachRod(line(Math.PI / 2), .010, 'lod'), color: bright, finish: FINISH.chrome });
  if (detail === 'lod') return;
  for (const [angle, side] of [[0, 1], [Math.PI, -1]]) {
    parts.push({ geometry: coachRod(line(angle + side * .055), .010, 'lod'), color: bright, finish: FINISH.chrome });
    const n = 9;
    for (let i = 0; i < n; i++) {
      const x = THREE.MathUtils.lerp(start, end, .23 + .56 * i / (n - 1));
      const bottom = coachPoint(bonnet, x, angle - side * .36, .010);
      const top = coachPoint(bonnet, x - .020, angle + side * .025, .012);
      parts.push({ geometry: coachRod([bottom, top], .009, 'lod'), color: 0x202429, finish: FINISH.matte });
    }
  }
}

/** A rounded-corner patch on the same analytic surface as the underlying shell. */
export function coachPatch(
  stations: readonly CoachStation[], x0: number, x1: number, angle0: number, angle1: number,
  detail: Detail, offset = 0.004, round = 0,
): THREE.BufferGeometry {
  const rounded = round > 0;
  const columns = detail === 'high' ? (rounded ? 8 : 4) : (rounded ? 4 : 2);
  // Keep a vertex at the crown even for low-detail patches spanning both sides of a roof.
  const crossesCrown = (angle0 - Math.PI / 2) * (angle1 - Math.PI / 2) < 0;
  const rows = detail === 'high'
    ? (rounded ? 6 : crossesCrown ? 4 : 2)
    : crossesCrown ? 4 : (rounded ? 3 : 1);
  const positions: number[] = [], indices: number[] = [];
  const reverse = (x1 - x0) * (angle1 - angle0) < 0;
  const radius = THREE.MathUtils.clamp(round, 0, 0.48);
  for (let i = 0; i <= columns; i++) {
    const u = i / columns;
    const corner = radius - Math.min(u, 1 - u);
    const inset = corner > 0 ? radius - Math.sqrt(radius * radius - corner * corner) : 0;
    for (let j = 0; j <= rows; j++) {
      const v = THREE.MathUtils.lerp(inset, 1 - inset, j / rows);
      const point = coachPoint(stations, THREE.MathUtils.lerp(x0, x1, u), THREE.MathUtils.lerp(angle0, angle1, v), offset);
      positions.push(point.x, point.y, point.z);
      if (i > 0 && j > 0) {
        const index = i * (rows + 1) + j;
        quad(indices, index - rows - 2, index - 1, index, index - rows - 1, reverse);
      }
    }
  }
  return indexedSurface(positions, indices);
}

/** Leave room for the coarser body triangles underneath a distant roof insert. */
export function coachRoofInsert(
  stations: readonly CoachStation[], x0: number, x1: number, edge: number, detail: Detail, rounding: number, offset = .004,
): THREE.BufferGeometry {
  const clearance = detail === 'lod' ? .032 : 0;
  return coachPatch(stations, x0, x1, edge, Math.PI - edge, detail, offset + clearance, rounding);
}

export function coachRod(points: THREE.Vector3[], radius: number, detail: Detail): THREE.BufferGeometry {
  const line = new THREE.CatmullRomCurve3(points);
  return new THREE.TubeGeometry(line, (points.length - 1) * (detail === 'high' ? 4 : 2), radius, detail === 'high' ? 6 : 4);
}

/** A crowned fender closes beneath its upper skin and drops into an inboard splash apron. */
function clamshell(
  x: number, side: number, radius: number, outer: number, inward: number, low: number, high: number, detail: Detail, tuck = 0,
): THREE.BufferGeometry {
  const steps = detail === 'high' ? 22 : 11;
  const positions: number[] = [], indices: number[] = [];
  const sectionSize = 8;
  for (let i = 0; i <= steps; i++) {
    const angle = Math.PI * i / steps;
    const along = -Math.cos(angle);
    const arch = Math.sin(angle);
    const end = Math.abs(along) ** 4;
    const y = 0.34 + (radius * 2 + 0.11 - 0.34) * arch ** 0.92;
    const branch = Math.max(0, along * inward);
    const fx = THREE.MathUtils.clamp(x + along * (radius + 0.24) +
      inward * (.24 - tuck) * branch ** 3, low, high);
    const edge = outer - 0.13 * end;
    const inner = outer - 0.43 + 0.036 * end;
    const width = edge - inner;
    const apron = Math.min(y - 0.022, 0.40 + 0.12 * arch);
    const profile = [
      [inner - 0.15 * arch, apron], [inner, y - 0.04], [inner + width * 0.24, y + 0.012],
      [inner + width * 0.58, y + 0.037], [inner + width * 0.87, y + 0.016],
      [edge, y - 0.034], [edge - 0.023, y - 0.062], [inner + width * 0.68, y - 0.046],
    ];
    for (const [z, height] of profile) positions.push(fx, height, side * z);
    if (i === 0) continue;
    const previous = (i - 1) * sectionSize, current = i * sectionSize;
    for (let j = 0; j < sectionSize; j++) {
      const next = (j + 1) % sectionSize;
      quad(indices, previous + j, current + j, current + next, previous + next, side > 0);
    }
  }
  const last = steps * sectionSize;
  for (let j = 1; j < sectionSize - 1; j++) {
    if (side < 0) indices.push(0, j, j + 1, last, last + j + 1, last + j);
    else indices.push(0, j + 1, j, last, last + j, last + j + 1);
  }
  return indexedSurface(positions, indices);
}

interface RunningGear {
  axles: [rear: number, front: number];
  radius: number;
  halfWidth: number;
  front: number;
  rear: number;
  fenderColor: number;
  rimColor: number;
  whitewall?: boolean;
  frontFenderTuck?: number;
  wheelStyle?: 'wire' | 'artillery' | 'disc';
}
const RUBBER = 0x1d1c1d, STEEL = 0x25282a, CHROME = 0xc1bfb5, LENS = 0xf1dfaa;

function axleProfile(profile: number[][], x: number, y: number, z: number, side: number, segments: number): THREE.BufferGeometry {
  return new THREE.LatheGeometry(profile.map(([r, depth]) => new THREE.Vector2(r, depth)), segments)
    .rotateX(side * Math.PI / 2).translate(x, y, z);
}

export function addCoachWheel(
  parts: CoachPart[], x: number, y: number, z: number, side: number, radius: number, rimColor: number,
  style: 'wire' | 'artillery' | 'disc', whitewall: boolean, detail: Detail,
): void {
  if (detail === 'lod') {
    // Simplified 2-cylinder distant wheel preserving exact ground contact (radius) and outer hub depth (0.148).
    const tyre = new THREE.CylinderGeometry(radius, radius, 0.185, 8)
      .rotateX(side * Math.PI / 2)
      .translate(x, y, z);
    const hub = new THREE.CylinderGeometry(radius * 0.24, radius * 0.58, 0.056, 8)
      .rotateX(side * Math.PI / 2)
      .translate(x, y, z + side * 0.120);
    parts.push(
      { geometry: tyre, color: RUBBER, finish: FINISH.matte },
      { geometry: hub, color: style === 'wire' ? CHROME : rimColor, finish: FINISH.chrome },
    );
    return;
  }
  const segments = 24;
  const tyre = [[0.57 * radius, -0.085], [0.86 * radius, -0.095], [0.97 * radius, -0.064],
    [radius, -0.038], [radius, 0.044], [0.97 * radius, 0.077], [0.89 * radius, 0.093], [0.58 * radius, 0.09]];
  parts.push({ geometry: axleProfile(tyre, x, y, z, side, segments), color: RUBBER, finish: FINISH.matte });
  if (whitewall) {
    parts.push({ geometry: axleProfile([[radius * 0.88, 0.094], [radius * 0.79, 0.097], [radius * 0.60, 0.092]],
      x, y, z, side, segments), color: 0xf1e5c9, finish: FINISH.matte });
  }
  // The recessed well is darker than the spokes, so the rim reads under flat city light.
  const wellColor = style === 'disc' ? rimColor : new THREE.Color(rimColor).multiplyScalar(.45).getHex();
  parts.push({ geometry: axleProfile([[0, 0.073], [radius * 0.56, 0.077], [radius * 0.62, 0.09], [radius * 0.63, 0.105],
    [radius * 0.59, 0.106], [radius * 0.54, 0.09], [0, 0.09]], x, y, z, side, segments),
    color: wellColor, finish: FINISH.neutral });
  const hub = [[0, 0.147], [radius * 0.10, 0.148], [radius * 0.20, 0.138], [radius * 0.235, 0.106], [radius * 0.235, 0.092]];
  parts.push({ geometry: axleProfile(hub.reverse(), x, y, z, side, 16),
    color: CHROME, finish: FINISH.chrome });
  parts.push({ geometry: axleProfile([[radius * .65, .104], [radius * .635, .112], [radius * .611, .104]],
    x, y, z, side, segments), color: CHROME, finish: FINISH.chrome });
  const count = style === 'wire' ? 16 : 8;
  const positions: number[] = [], triangles: number[] = [];
  for (let i = 0; i < count; i++) {
    const a = i * 2 * Math.PI / count;
    const width = style === 'wire' ? .034 : .14;
    const crossing = style === 'wire' ? (i % 2 === 0 ? -0.24 : 0.24) : 0;
    for (const [angle, r, depth] of [[a + crossing - width, 0.19, 0.135], [a - width, 0.58, 0.106],
      [a + width, 0.58, 0.106], [a + crossing + width, 0.19, 0.135]]) {
      positions.push(x + Math.cos(angle) * r * radius, y + Math.sin(angle) * r * radius, z + side * depth);
    }
    quad(triangles, i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 3, side < 0);
  }
  parts.push({ geometry: indexedSurface(positions, triangles), color: style === 'wire' ? CHROME : rimColor,
    finish: style === 'wire' ? FINISH.chrome : FINISH.neutral });
}

export function addRunningGear(parts: CoachPart[], spec: RunningGear, detail: Detail): void {
  const { axles: [rear, front], radius, halfWidth } = spec;
  for (const side of [-1, 1]) {
    for (const x of [rear, front]) {
      addCoachWheel(parts, x, radius, side * (halfWidth - 0.148), side, radius, spec.rimColor,
        spec.wheelStyle ?? 'artillery', !!spec.whitewall, detail);
      const tuck = x === front ? spec.frontFenderTuck : undefined;
      parts.push({
        geometry: clamshell(x, side, radius, halfWidth, x === rear ? 1 : -1, spec.rear, spec.front, detail, tuck),
        color: spec.fenderColor,
      });
    }
    const boardRear = rear + radius + 0.27, boardFront = front - radius - 0.27 + (spec.frontFenderTuck ?? 0);
    // The steel step and raised inner sill form a single running-board extrusion.
    // The low outer lip stays below the doors while the apron rises into the body shell.
    const boardStations: CoachStation[] = [
      [boardRear - 0.10, 0.34, 0.36, 0.39, 0.055], [boardRear + 0.04, 0.32, 0.36, 0.40, 0.153],
      [boardFront - 0.04, 0.32, 0.36, 0.40, 0.153], [boardFront + 0.10, 0.34, 0.36, 0.39, 0.055],
    ];
    parts.push({ geometry: loftCoachwork(boardStations, 'lod').translate(0, 0, side * (halfWidth - 0.193)),
      color: STEEL, finish: FINISH.matte });
    const apronStations: CoachStation[] = [
      [boardRear - 0.27, 0.40, 0.49, 0.56, 0.059], [boardRear + 0.04, 0.367, 0.50, 0.63, 0.14],
      [boardFront - 0.04, 0.367, 0.50, 0.63, 0.14], [boardFront + 0.25, 0.40, 0.48, 0.56, 0.059],
    ];
    parts.push({ geometry: loftCoachwork(apronStations, 'lod').translate(0, 0, side * (halfWidth - 0.35)),
      color: spec.fenderColor });
    parts.push({ geometry: new THREE.BoxGeometry(front - rear + 0.30, 0.11, 0.09)
      .translate((front + rear) / 2, 0.40, side * 0.33), color: STEEL, finish: FINISH.matte });
  }
}

interface Radiator {
  x: number;
  y: number;
  width: number;
  height: number;
  bumperX: number;
  halfWidth: number;
  color?: number;
  rake?: number;
  guard?: boolean;
  lampY?: number;
}

export function bulletLamp(x: number, y: number, z: number, radius: number, color: number, detail: Detail, direction = 1): CoachPart[] {
  const segments = detail === 'high' ? 16 : 6;
  const contour = [
    new THREE.Vector2(0, -radius * 1.2), new THREE.Vector2(radius * 0.5, -radius * 1.04),
    new THREE.Vector2(radius * 0.87, -radius * 0.61), new THREE.Vector2(radius, 0),
    new THREE.Vector2(radius * 0.95, 0.12 * radius), new THREE.Vector2(radius * 0.82, radius * 0.12),
  ];
  if (detail === 'lod') contour.splice(1, 1);
  const lathe = new THREE.LatheGeometry(contour, segments).rotateZ(-direction * Math.PI / 2).translate(x, y, z);
  const lens = new THREE.SphereGeometry(radius * 0.85, segments, detail === 'high' ? 5 : 3).scale(0.16, 1, 1)
    .translate(x + direction * 0.11 * radius, y, z);
  return [{ geometry: lathe, color, finish: FINISH.chrome }, { geometry: lens, color: LENS, finish: FINISH.glass }];
}

function radiatorFace(x: number, y: number, width: number, height: number, rake: number, guard: boolean): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-width * 0.36, -height * 0.5);
  shape.quadraticCurveTo(-width * 0.50, -height * 0.45, -width * 0.50, -height * 0.29);
  shape.lineTo(-width * (guard ? 0.50 : 0.44), height * 0.24);
  shape.quadraticCurveTo(-width * 0.42, height * 0.47, 0, height * 0.5);
  shape.quadraticCurveTo(width * 0.42, height * 0.47, width * (guard ? 0.50 : 0.44), height * 0.24);
  shape.lineTo(width * 0.50, -height * 0.29);
  shape.quadraticCurveTo(width * 0.50, -height * 0.45, width * 0.36, -height * 0.5);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.017, bevelEnabled: false, curveSegments: 5 }).rotateY(Math.PI / 2);
  const p = geo.getAttribute('position');
  for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) - rake * p.getY(i) + 0.058 * (1 - Math.abs(p.getZ(i)) * 2 / width));
  geo.computeVertexNormals();
  return geo.translate(x, y, 0);
}

export function addBumper(parts: CoachPart[], x: number, width: number, detail: Detail, rear = false, color = CHROME): void {
  const dir = rear ? -1 : 1;
  const points = [-1, -0.66, 0, 0.66, 1].map(t => new THREE.Vector3(x - dir * 0.22 * t * t, 0.39, width * t));
  const bumper = coachRod(points, 0.028, detail).translate(0, -0.034, 0);
  parts.push({ geometry: bumper, color, finish: FINISH.chrome });
  if (detail === 'high') {
    parts.push({ geometry: coachRod(points, 0.021, detail).translate(0, 0.025, 0), color, finish: FINISH.chrome });
    for (const side of [-1, 1]) {
      parts.push({ geometry: coachRod([new THREE.Vector3(x - dir * 0.025, 0.28, side * width * 0.38),
        new THREE.Vector3(x + dir * 0.03, 0.39, side * width * 0.38),
        new THREE.Vector3(x - dir * 0.025, 0.51, side * width * 0.38)], 0.025, detail), color, finish: FINISH.chrome });
    }
  }
}

export function addRadiator(parts: CoachPart[], spec: Radiator, detail: Detail): void {
  const { x, y, width, height, bumperX, halfWidth, color = CHROME, rake = 0.13, guard = false } = spec;
  parts.push(
    { geometry: radiatorFace(x, y, width, height, rake, guard), color, finish: FINISH.chrome },
    { geometry: radiatorFace(x + 0.018, y, width * 0.87, height * 0.86, rake, guard), color: 0x191c1f, finish: FINISH.matte },
  );
  const count = detail === 'high' ? 5 : 3;
  const lampY = spec.lampY ?? y + 0.045;
  const bar = new THREE.CylinderGeometry(0.018, 0.018, halfWidth * 1.56, 6).rotateX(Math.PI / 2)
    .translate(x - 0.055, lampY - 0.096, 0);
  parts.push({ geometry: bar, color, finish: FINISH.chrome });
  for (const side of [-1, 1]) parts.push(...bulletLamp(x - 0.045, lampY, side * halfWidth * 0.68, .143, color, detail));
  const faceX = (z: number, h: number) => x + .050 - rake * h + .058 * (1 - Math.abs(z) * 2 / width);
  for (let i = -count; i <= count; i++) {
    const k = i / (count + 1);
    const z = k * width * .40, low = -height * .40, high = height * (.40 - .115 * k * k);
    const blade = coachRod([
      new THREE.Vector3(faceX(z, low), y + low, z),
      new THREE.Vector3(faceX(z, high), y + high, z),
    ], .010, 'lod');
    parts.push({ geometry: blade, color, finish: FINISH.chrome });
  }
  if (guard) for (const h of [-.25, .02, .27]) {
    const blade = coachRod([-width * .45, 0, width * .45].map(z =>
      new THREE.Vector3(faceX(z, h * height) + .020, y + h * height, z)), .018, 'lod');
    parts.push({ geometry: blade, color, finish: FINISH.chrome });
  }
  const cap = new THREE.CylinderGeometry(.038, .042, .041, detail === 'high' ? 12 : 6);
  cap.translate(x - rake * height / 2 + .050, y + height / 2 + .018, 0);
  parts.push({ geometry: cap, color, finish: FINISH.chrome });
  addBumper(parts, bumperX, halfWidth * 0.95, detail, false, color);
}

/** Bake one group-free geometry for instancing; all per-part normals are already smooth. */
export function mergeCoachParts(parts: CoachPart[], ground = true): THREE.BufferGeometry {
  const positions: number[] = [], normals: number[] = [], colors: number[] = [], tint: number[] = [], finishes: number[] = [];
  const indices: number[] = [];
  for (const part of parts) {
    const geometry = part.geometry;
    const position = geometry.getAttribute('position'), normal = geometry.getAttribute('normal'), order = geometry.index;
    const color = new THREE.Color(part.color);
    const paint = part.paint ? 1 : 0;
    const finish = paint ? FINISH.neutral : part.finish ?? FINISH.neutral;
    const base = positions.length / 3;
    for (let i = 0; i < (order?.count ?? position.count); i++) indices.push(base + (order ? order.getX(i) : i));
    for (let v = 0; v < position.count; v++) {
      const y = position.getY(v), ny = normal.getY(v);
      const ground = 1 - (0.18 + 0.06 * Math.max(0, -ny)) * (1 - THREE.MathUtils.smoothstep(y, 0.26, 0.55));
      const sill = 1 - 0.08 * (1 - THREE.MathUtils.smoothstep(y, 0.40, 1.0));
      const crown = 1 + 0.04 * Math.max(0, ny) * THREE.MathUtils.smoothstep(y, 0.85, 1.55);
      const shade = Math.max(0.76, ground * sill) * crown;
      positions.push(position.getX(v), y, position.getZ(v));
      normals.push(normal.getX(v), ny, normal.getZ(v));
      colors.push(color.r * shade, color.g * shade, color.b * shade);
      tint.push(paint);
      finishes.push(finish);
    }
    geometry.dispose();
  }
  const result = new THREE.BufferGeometry();
  result.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  result.setIndex(indices);
  result.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  result.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const mask = new THREE.Float32BufferAttribute(tint, 1);
  result.setAttribute('aTint', mask);
  result.setAttribute('aBodyPaint', mask);
  result.setAttribute('aTrimFinish', new THREE.Float32BufferAttribute(finishes, 1));
  result.computeBoundingBox();
  const y = result.boundingBox!.min.y;
  if (ground && Math.abs(y) > 1e-6) result.translate(0, -y, 0);
  result.computeBoundingSphere();
  return result;
}
