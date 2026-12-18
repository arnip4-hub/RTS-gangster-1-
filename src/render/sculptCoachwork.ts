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
  x: number, bottom: number, belt: number, roof: number, halfWidth: number, rake?: number, tumblehome?: number,
];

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
  return [x, sample(1), sample(2), sample(3), sample(4), sample(5), sample(6)];
}

function sectionPoint(section: CoachStation, angle: number): THREE.Vector3 {
  const [x, bottom, belt, roof, width, rake = 0, tumblehome = 0.12] = section;
  const s = Math.sin(angle), c = Math.cos(angle);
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

export function loftCoachwork(stations: readonly CoachStation[], detail: Detail): THREE.BufferGeometry {
  const sides = detail === 'high' ? 28 : 12;
  const subdiv = detail === 'high' ? 4 : 2;
  const sections = [stations[0]];
  for (let i = 1; i < stations.length; i++) {
    for (let j = 1; j <= subdiv; j++) {
      sections.push(coachSection(stations, THREE.MathUtils.lerp(stations[i - 1][0], stations[i][0], j / subdiv)));
    }
  }
  const positions: number[] = [], indices: number[] = [];
  for (const [row, section] of sections.entries()) {
    for (let side = 0; side < sides; side++) {
      const point = sectionPoint(section, 2 * Math.PI * side / sides);
      positions.push(point.x, point.y, point.z);
      if (row === 0) continue;
      const next = (side + 1) % sides;
      quad(indices, (row - 1) * sides + side, row * sides + side, row * sides + next, (row - 1) * sides + next);
    }
  }
  const last = (sections.length - 1) * sides;
  for (let side = 1; side < sides - 1; side++) {
    indices.push(0, side, side + 1, last, last + side + 1, last + side);
  }
  return indexedSurface(positions, indices);
}

/** A rounded-corner patch on the same analytic surface as the underlying shell. */
export function coachPatch(
  stations: readonly CoachStation[], x0: number, x1: number, angle0: number, angle1: number,
  detail: Detail, offset = 0.004, round = 0,
): THREE.BufferGeometry {
  const columns = detail === 'high' ? 14 : 6, rows = detail === 'high' ? 10 : 4;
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

export function coachRod(points: THREE.Vector3[], radius: number, detail: Detail): THREE.BufferGeometry {
  const line = new THREE.CatmullRomCurve3(points);
  return new THREE.TubeGeometry(line, (points.length - 1) * (detail === 'high' ? 4 : 2), radius, detail === 'high' ? 6 : 4);
}

/** A crowned fender closes beneath its upper skin and drops into an inboard splash apron. */
function clamshell(
  x: number, side: number, radius: number, outer: number, inward: number, low: number, high: number, detail: Detail,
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
    const fx = THREE.MathUtils.clamp(x + along * (radius + 0.24) + 0.24 * inward * Math.max(0, along * inward) ** 3, low, high);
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
  const segments = detail === 'high' ? 24 : 12;
  const tyre = [[0.57 * radius, -0.085], [0.86 * radius, -0.095], [0.97 * radius, -0.064],
    [radius, -0.038], [radius, 0.044], [0.97 * radius, 0.077], [0.89 * radius, 0.093], [0.58 * radius, 0.09]];
  parts.push({ geometry: axleProfile(tyre, x, y, z, side, segments), color: RUBBER, finish: FINISH.matte });
  if (whitewall) {
    parts.push({ geometry: axleProfile([[radius * 0.88, 0.094], [radius * 0.79, 0.097], [radius * 0.60, 0.092]],
      x, y, z, side, segments), color: 0xf1e5c9, finish: FINISH.matte });
  }
  parts.push({ geometry: axleProfile([[0, 0.086], [radius * 0.56, 0.084], [radius * 0.62, 0.09], [radius * 0.63, 0.105],
    [radius * 0.59, 0.106], [radius * 0.54, 0.09], [0, 0.09]], x, y, z, side, segments),
    color: style === 'wire' ? CHROME : rimColor, finish: style === 'wire' ? FINISH.chrome : FINISH.neutral });
  const hub = [[0, 0.147], [radius * 0.10, 0.148], [radius * 0.20, 0.138], [radius * 0.235, 0.106], [radius * 0.235, 0.092]];
  parts.push({ geometry: axleProfile(hub.reverse(), x, y, z, side, detail === 'high' ? 16 : 8),
    color: style === 'disc' ? rimColor : CHROME, finish: style === 'disc' ? FINISH.neutral : FINISH.chrome });
  if (detail === 'lod' || style === 'disc') return;
  const count = style === 'wire' ? 16 : 8;
  const positions: number[] = [], triangles: number[] = [];
  for (let i = 0; i < count; i++) {
    const a = i * 2 * Math.PI / count;
    const width = style === 'wire' ? 0.027 : 0.11;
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
      parts.push({ geometry: clamshell(x, side, radius, halfWidth, x === rear ? 1 : -1, spec.rear, spec.front, detail),
        color: spec.fenderColor });
    }
    const boardRear = rear + radius + 0.27, boardFront = front - radius - 0.27;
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
  const segments = detail === 'high' ? 16 : 8;
  const lathe = new THREE.LatheGeometry([
    new THREE.Vector2(0, -radius * 1.2), new THREE.Vector2(radius * 0.5, -radius * 1.04),
    new THREE.Vector2(radius * 0.87, -radius * 0.61), new THREE.Vector2(radius, 0),
    new THREE.Vector2(radius * 0.95, 0.12 * radius), new THREE.Vector2(radius * 0.82, radius * 0.12),
  ], segments).rotateZ(-direction * Math.PI / 2).translate(x, y, z);
  const lens = new THREE.SphereGeometry(radius * 0.85, segments, 5).scale(0.16, 1, 1)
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
  const count = detail === 'high' ? 7 : 4;
  const lampY = spec.lampY ?? y + 0.045;
  const bar = new THREE.CylinderGeometry(0.018, 0.018, halfWidth * 1.56, 6).rotateX(Math.PI / 2)
    .translate(x - 0.12, lampY - 0.12, 0);
  parts.push({ geometry: bar, color, finish: FINISH.chrome });
  for (const side of [-1, 1]) parts.push(...bulletLamp(x - 0.06, lampY, side * halfWidth * 0.68, 0.12, color, detail));
  for (let i = -count; i <= count; i += 1) {
    const k = i / (count + 1);
    const blade = guard
      ? coachRod([new THREE.Vector3(x + 0.06 - rake * height * k * 0.42, y + height * k * 0.42, -width * 0.42),
        new THREE.Vector3(x + 0.10 - rake * height * k * 0.42, y + height * k * 0.42, 0),
        new THREE.Vector3(x + 0.06 - rake * height * k * 0.42, y + height * k * 0.42, width * 0.42)], 0.012, 'lod')
      : coachRod([new THREE.Vector3(x + 0.047 + 0.052 * (1 - Math.abs(k)) + rake * height * 0.36, y - height * 0.36, k * width * 0.42),
        new THREE.Vector3(x + 0.047 + 0.052 * (1 - Math.abs(k)) - rake * height * 0.36, y + height * (0.37 - 0.10 * k * k), k * width * 0.42)], 0.005, 'lod');
    parts.push({ geometry: blade, color: guard ? color : 0x777574, finish: FINISH.chrome });
  }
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
