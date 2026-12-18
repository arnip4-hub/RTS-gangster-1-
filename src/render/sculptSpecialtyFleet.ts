import * as THREE from 'three';
import {
  addBumper, addCoachWheel, addRadiator, addRunningGear, coachPatch, coachPoint, coachRod, loftCoachwork,
  type CoachPart, type CoachStation, type Detail,
} from './sculptCoachwork';
import { VEHICLE_TRIM_FINISH } from './vehiclePaint';

const { chrome, glass, matte } = VEHICLE_TRIM_FINISH;
const CHROME = 0xbcc2c1;
const BRASS = 0xc99e54;
const BLACK = 0x171a20;
const IVORY = 0xf0e7cd;
const GREEN = 0x203d38;
const PADDED_ROOF = 0x292d34;
const RED = 0xb92d30;
const ARMOR = 0x454840;
const ARMOR_TRIM = 0x353933;
const RIVET = 0x797b6d;

const HEARSE: readonly CoachStation[] = [
  [-2.60, .65, 1.28, 1.85, .49],
  [-2.52, .56, 1.29, 2.01, .71],
  [-2.32, .54, 1.31, 2.13, .79],
  [-1.96, .53, 1.32, 2.18, .81],
  [-1.14, .52, 1.31, 2.20, .83],
  [-.45, .52, 1.29, 2.18, .82],
  [.20, .53, 1.28, 2.11, .77],
  [.52, .54, 1.26, 1.98, .72, -.06],
  [.73, .55, 1.20, 1.49, .67, -.08],
  [.78, .60, 1.11, 1.34, .55],
];
const AMBULANCE: readonly CoachStation[] = [
  [-2.51, .63, 1.27, 1.88, .57],
  [-2.42, .56, 1.30, 2.08, .74],
  [-2.22, .52, 1.33, 2.22, .81],
  [-1.76, .52, 1.33, 2.25, .83],
  [-.75, .52, 1.32, 2.26, .83],
  [-.14, .51, 1.31, 2.23, .81],
  [.38, .51, 1.29, 2.14, .76],
  [.59, .52, 1.26, 1.95, .71, -.06],
  [.75, .56, 1.17, 1.46, .66, -.08],
  [.81, .63, 1.09, 1.36, .54],
];

function sideAngle(angle: number, side: number): number {
  return side > 0 ? angle : Math.PI - angle;
}

function skinPart(body: readonly CoachStation[], x0: number, x1: number, low: number, high: number,
  side: number, detail: Detail, color: number, offset = .007, rounding = .19, finish?: CoachPart['finish']): CoachPart {
  const a = sideAngle(low, side), b = sideAngle(high, side);
  return { geometry: coachPatch(body, x0, x1, Math.min(a, b), Math.max(a, b), detail, offset, rounding), color, finish };
}

function beltRod(body: readonly CoachStation[], knots: readonly (readonly [number, number])[], side: number,
  offset: number, radius: number, detail: Detail, color: number): CoachPart {
  return { geometry: coachRod(knots.map(([x, angle]) => coachPoint(body, x, sideAngle(angle, side), offset)), radius, detail),
    color, finish: chrome };
}

function roundProfile(points: [number, number][], position: THREE.Vector3, detail: Detail,
  color: number, finish: CoachPart['finish'], axis: 'x' | 'y' | 'z' = 'y'): CoachPart {
  const geometry = new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(r, y)), detail === 'high' ? 16 : 8);
  if (axis === 'x') geometry.rotateZ(-Math.PI / 2);
  if (axis === 'z') geometry.rotateX(Math.PI / 2);
  geometry.translate(position.x, position.y, position.z);
  return { geometry, color, finish };
}

function domeBody(parts: CoachPart[], body: readonly CoachStation[], color: number, detail: Detail, front: number): void {
  parts.push({ geometry: loftCoachwork(body, detail), color });
  const bonnet: readonly CoachStation[] = [
    [.48, .51, 1.09, 1.41, .64],
    [.83, .51, 1.06, 1.39, .63],
    [1.15, .52, 1.03, 1.34, .59],
    [front - .43, .52, 1.00, 1.23, .49],
    [front - .10, .54, .95, 1.16, .42],
    [front, .57, .94, 1.13, .36],
  ];
  parts.push({ geometry: loftCoachwork(bonnet, detail), color });
  parts.push({ geometry: coachPatch(body, .46, .744, .58, Math.PI - .58, detail, .009, .18),
    color: 0x3a4a50, finish: glass });
  if (detail === 'high') {
    for (const side of [-1, 1]) {
      parts.push(beltRod(bonnet, [[.81, .23], [1.17, .24], [front - .36, .27]], side, .012, .009, detail, CHROME));
    }
  }
}

function tailFittings(parts: CoachPart[], rear: number, width: number, detail: Detail, color = CHROME): void {
  addBumper(parts, rear, width * .92, detail, true, color);
  for (const side of [-1, 1]) {
    const lamp = new THREE.Vector3(rear + .10, .64, side * width * .74);
    parts.push(roundProfile([[0, -.044], [.053, -.044], [.064, -.023], [.062, .02], [0, .02]],
      lamp, detail, color, chrome, 'x'));
    parts.push(roundProfile([[0, -.050], [.049, -.050], [.053, -.044], [0, -.044]], lamp, detail, RED, glass, 'x'));
  }
}

function sideWindow(parts: CoachPart[], body: readonly CoachStation[], x0: number, x1: number, low: number,
  high: number, side: number, detail: Detail, color: number, border: number): void {
  parts.push(skinPart(body, x0 - .027, x1 + .027, low - .025, high + .028, side, detail, border, .011, .26,
    border === CHROME ? chrome : undefined));
  parts.push(skinPart(body, x0, x1, low, high, side, detail, color, .018, .26, glass));
}

function sideCross(parts: CoachPart[], body: readonly CoachStation[], x: number, angle: number,
  side: number, detail: Detail): void {
  parts.push(skinPart(body, x - .038, x + .038, angle - .14, angle + .14, side, detail, RED, .025, 0));
  for (const direction of [-1, 1]) {
    const arm = x + direction * .079;
    parts.push(skinPart(body, arm - .041, arm + .041, angle - .045, angle + .045, side, detail, RED, .025, 0));
  }
}

function buildHearse(detail: Detail): CoachPart[] {
  const parts: CoachPart[] = [];
  domeBody(parts, HEARSE, BLACK, detail, 2.47);
  addRunningGear(parts, { axles: [-1.74, 1.77], radius: .37, halfWidth: .99, front: 2.76, rear: -2.76,
    fenderColor: BLACK, rimColor: 0x34373a, whitewall: true, wheelStyle: 'artillery' }, detail);
  addRadiator(parts, { x: 2.48, y: 1.04, lampY: 1.06, width: .75, height: .76, bumperX: 2.70, halfWidth: .99 }, detail);
  tailFittings(parts, -2.67, .99, detail);
  for (const side of [-1, 1]) {
    const bays = [[-2.05, -1.56], [-1.51, -.96], [-.91, -.34]];
    for (const [x0, x1] of bays) {
      sideWindow(parts, HEARSE, x0, x1, .07, .57, side, detail, 0x323f46, CHROME);
      const middle = (x0 + x1) / 2;
      // Shallow swag folds follow the glass, with slim hanging edges at the ends.
      for (let fold = 0; fold < (detail === 'high' ? 3 : 1); fold++) {
        const top = .525 - .045 * fold;
        parts.push(beltRod(HEARSE, [[x0 + .046, top], [x0 + .13, top - .09], [middle, top - .145],
          [x1 - .13, top - .09], [x1 - .05, top]], side, .025, detail === 'high' ? .011 : .014,
        detail, fold % 2 === 0 ? 0x9ea8a8 : 0x7e8586));
      }
      for (const x of [x0 + .05, x1 - .051]) {
        parts.push(skinPart(HEARSE, x - .023, x + .023, .10, .49, side, detail, 0x8b9597, .026, .14, matte));
      }
    }
    sideWindow(parts, HEARSE, -.26, .38, .083, .54, side, detail, 0x34444b, CHROME);
    parts.push(beltRod(HEARSE, [[-2.45, .16], [-2.37, .19], [-2.30, .35], [-2.24, .47], [-2.15, .49]],
      side, .030, .021, detail, CHROME));
    parts.push(beltRod(HEARSE, [[-2.46, -.11], [-1.84, -.11], [-.88, -.11], [.34, -.11], [.66, -.10]],
      side, .014, .010, detail, CHROME));
    parts.push(beltRod(HEARSE, [[-1.93, 1.03], [-1.79, 1.04], [-1.49, 1.05], [-.75, 1.06], [-.33, 1.06], [-.23, 1.07]],
      side, .077, .016, detail, CHROME));
    for (const x of [-1.82, -1.07, -.31]) {
      const bottom = coachPoint(HEARSE, x, sideAngle(1.05, side), .005);
      const top = coachPoint(HEARSE, x + .025, sideAngle(1.05, side), .074);
      parts.push({ geometry: coachRod([bottom, top], .014, detail), color: CHROME, finish: chrome });
    }
  }
  addCoachWheel(parts, 0.96, 0.79, 0.735, 1, 0.283, BLACK, 'wire', false, detail);
  return parts;
}

function buildAmbulance(detail: Detail): CoachPart[] {
  const parts: CoachPart[] = [];
  domeBody(parts, AMBULANCE, IVORY, detail, 2.34);
  addRunningGear(parts, { axles: [-1.66, 1.69], radius: .36, halfWidth: .97, front: 2.65, rear: -2.66,
    fenderColor: GREEN, rimColor: 0x8e8980, whitewall: true, wheelStyle: 'artillery' }, detail);
  addRadiator(parts, { x: 2.38, y: 1.01, lampY: 1.02, width: .74, height: .76, bumperX: 2.61, halfWidth: .97 }, detail);
  tailFittings(parts, -2.56, .97, detail);
  parts.push({ geometry: coachPatch(AMBULANCE, -2.08, -.36, .91, Math.PI - .91, detail, .004, .22),
    color: PADDED_ROOF, finish: matte });
  for (const side of [-1, 1]) {
    for (const [x0, x1] of [[-2.23, -1.42], [-1.33, -.60]]) {
      sideWindow(parts, AMBULANCE, x0, x1, .06, .61, side, detail, 0xb4c1bf, 0xbcb6a5);
      sideCross(parts, AMBULANCE, (x0 + x1) / 2, .319, side, detail);
    }
    sideWindow(parts, AMBULANCE, -.48, .40, .075, .56, side, detail, 0x3a494f, 0xbeb8a4);
    parts.push(skinPart(AMBULANCE, -2.39, .61, -.92, -.68, side, detail, GREEN, .010, .02));
    parts.push(beltRod(AMBULANCE, [[-2.34, -.08], [-1.65, -.09], [-.65, -.09], [.36, -.10], [.63, -.11]],
      side, .015, .009, detail, CHROME));
    sideCross(parts, AMBULANCE, .02, -.40, side, detail);
    if (detail === 'high') {
      for (const x of [-1.36, -.54, .52]) {
        parts.push(beltRod(AMBULANCE, [[x + .017, -.69], [x, -.31], [x + .042, -.084]], side, .008,
          .006, detail, 0xaa9f85));
      }
      parts.push(beltRod(AMBULANCE, [[-.28, -.17], [-.21, -.16], [-.14, -.17]], side, .030, .014, detail, CHROME));
    }
  }
  const beacon = new THREE.Vector3(.05, 2.23, 0);
  parts.push(roundProfile([[0, -.055], [.106, -.055], [.106, -.035], [.084, -.021], [0, -.021]],
    beacon, detail, BRASS, chrome));
  parts.push(roundProfile([[0, -.024], [.067, -.024], [.077, .011], [.074, .044], [.054, .071], [0, .079]],
    beacon, detail, RED, glass));
  parts.push(roundProfile([[0, -.085], [.085, -.085], [.059, -.061], [.043, -.015], [.032, .050], [0, .075]],
    new THREE.Vector3(.78, .93, .72), detail, BRASS, chrome));
  parts.push(roundProfile([[0, -.095], [.037, -.073], [.035, .028], [.046, .066], [.074, .10], [0, .10]],
    new THREE.Vector3(.91, 1.34, .58), detail, CHROME, chrome, 'x'));
  return parts;
}

// Armour keeps its broad sheet-steel faces, with short bevels at the folded corners.
const ARMOR_STATIONS = [
  [-2.68, .66, 2.22, .71], [-2.60, .59, 2.34, .84], [-2.46, .56, 2.36, .90],
  [-.91, .56, 2.36, .90], [-.25, .56, 2.31, .89], [.20, .55, 2.18, .86],
  [.44, .55, 1.96, .82], [.70, .56, 1.58, .75], [.84, .64, 1.38, .62],
] as const;
const ARMOR_RING = [
  [-.87, 0], [.87, 0], [.97, .024], [1, .063], [1, .12], [.97, .65],
  [.94, .84], [.93, .865], [.903, .887], [.86, .918], [.70, .964],
  [.67, .970], [.05, 1], [-.05, 1], [-.67, .970], [-.70, .964],
  [-.86, .918], [-.903, .887], [-.93, .865], [-.94, .84], [-.97, .65],
  [-1, .12], [-1, .063], [-.97, .024],
] as const;

function indexedSurface(positions: number[], indices: number[]): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function foldedArmor(): THREE.BufferGeometry {
  const positions: number[] = [], indices: number[] = [];
  const stride = ARMOR_RING.length;
  for (const [x, lower, upper, width] of ARMOR_STATIONS) {
    for (const [side, height] of ARMOR_RING) positions.push(x, THREE.MathUtils.lerp(lower, upper, height), side * width);
  }
  for (let ring = 0; ring < ARMOR_STATIONS.length - 1; ring++) {
    for (let point = 0; point < stride; point++) {
      const a = ring * stride + point, next = ring * stride + (point + 1) % stride;
      indices.push(a, a + stride, next, next, a + stride, next + stride);
    }
  }
  for (const ring of [0, ARMOR_STATIONS.length - 1]) {
    const [x, lower, upper] = ARMOR_STATIONS[ring];
    const hub = positions.length / 3;
    positions.push(x, (lower + upper) / 2, 0);
    // Duplicate the cap boundary for a clean rolled edge around the riveted rear plate.
    const start = positions.length / 3;
    for (let point = 0; point < stride; point++) {
      const from = (ring * stride + point) * 3;
      positions.push(positions[from], positions[from + 1], positions[from + 2]);
      const a = start + point, b = start + (point + 1) % stride;
      if (ring === 0) indices.push(hub, a, b);
      else indices.push(hub, b, a);
    }
  }
  return indexedSurface(positions, indices);
}

function armorSidePoint(x: number, y: number, side: number, offset: number): THREE.Vector3 {
  const i = ARMOR_STATIONS.findIndex(station => station[0] >= x);
  const first = ARMOR_STATIONS[Math.max(0, i - 1)], next = ARMOR_STATIONS[Math.max(0, i)];
  const blend = i > 0 ? (x - first[0]) / (next[0] - first[0]) : 0;
  const h = THREE.MathUtils.mapLinear(y, THREE.MathUtils.lerp(first[1], next[1], blend),
    THREE.MathUtils.lerp(first[2], next[2], blend), 0, 1);
  const width = THREE.MathUtils.lerp(first[3], next[3], blend);
  const inset = .03 * THREE.MathUtils.clamp((h - .12) / .53, 0, 1) + .03 * THREE.MathUtils.clamp((h - .65) / .19, 0, 1);
  return new THREE.Vector3(x, y, side * (width * (1 - inset) + offset));
}

function armorPlate(points: readonly (readonly [number, number])[], side: number, color: number, offset = .012): CoachPart {
  const positions = points.flatMap(([x, y]) => armorSidePoint(x, y, side, offset).toArray());
  const indices: number[] = [];
  for (let i = 1; i < points.length - 1; i++) {
    if (side > 0) indices.push(0, i, i + 1);
    else indices.push(0, i + 1, i);
  }
  return { geometry: indexedSurface(positions, indices), color, finish: matte };
}

function armorVisionSlit(points: readonly (readonly [number, number])[], rise: number, color: number,
  finish: CoachPart['finish']): CoachPart {
  const positions = points.flatMap(([x, z]) => [x + rise, 1.96 - (x - .44) * .38 / .26, z]);
  return { geometry: indexedSurface(positions, [0, 1, 2, 0, 2, 3]), color, finish };
}

function buildBankTruck(detail: Detail): CoachPart[] {
  const parts: CoachPart[] = [{ geometry: foldedArmor(), color: ARMOR, finish: matte }];
  const bonnet: readonly CoachStation[] = [
    [.70, .53, 1.05, 1.39, .70], [1.11, .53, 1.04, 1.37, .66],
    [1.75, .54, 1.03, 1.28, .59], [2.29, .56, .98, 1.19, .51], [2.55, .59, .97, 1.13, .47],
  ];
  parts.push({ geometry: loftCoachwork(bonnet, detail), color: ARMOR, finish: matte });
  addRunningGear(parts, { axles: [-1.85, 1.85], radius: .40, halfWidth: 1.02, front: 2.80, rear: -2.80,
    fenderColor: ARMOR_TRIM, rimColor: 0x393b36, wheelStyle: 'disc' }, detail);
  addRadiator(parts, { x: 2.56, y: 1.05, width: .83, height: .78, bumperX: 2.74, halfWidth: 1.02,
    lampY: 1.05, color: 0x77776a, guard: true }, detail);
  tailFittings(parts, -2.72, 1.02, detail, 0x77776a);

  for (const z of [-.34, .34]) {
    parts.push(armorVisionSlit([[.527, z - .270], [.527, z + .270], [.643, z + .260], [.643, z - .260]],
      .016, ARMOR_TRIM, matte));
    parts.push(armorVisionSlit([[.547, z - .227], [.547, z + .227], [.619, z + .222], [.619, z - .222]],
      .025, 0x162024, glass));
    const edge = [.483, .57];
    const geometry = indexedSurface([
      edge[0] + .012, 1.925, z - .26, edge[0] + .012, 1.925, z + .26,
      edge[1] + .052, 1.850, z + .258, edge[1] + .052, 1.850, z - .258,
      edge[1] + .035, 1.823, z - .258, edge[1] + .035, 1.823, z + .258,
    ], [0, 1, 2, 0, 2, 3, 3, 2, 5, 3, 5, 4]);
    parts.push({ geometry, color: ARMOR, finish: matte });
  }
  for (const side of [-1, 1]) {
    const frame = [[-1.27, .68], [-.40, .68], [-.40, 1.90], [-1.29, 1.90]] as const;
    parts.push(armorPlate(frame, side, 0x292d29));
    parts.push(armorPlate([[-1.242, .714], [-.427, .714], [-.427, 1.870], [-1.26, 1.868]], side, 0x51534a, .021));
    parts.push(armorPlate([[-1.071, 1.578], [-.670, 1.578], [-.670, 1.705], [-1.071, 1.705]], side, ARMOR_TRIM, .032));
    parts.push(armorPlate([[-1.033, 1.605], [-.704, 1.605], [-.704, 1.669], [-1.033, 1.669]], side, 0x252e30, .037));
    parts.push(armorPlate([[-.23, .69], [.548, .69], [.548, 1.18], [.341, 1.609], [-.225, 1.776]],
      side, ARMOR_TRIM));
    parts.push(armorPlate([[-.202, .722], [.519, .722], [.519, 1.18], [.309, 1.585], [-.196, 1.739]],
      side, 0x51534a, .022));
    parts.push(armorPlate([[-.089, 1.446], [.340, 1.367], [.260, 1.520], [-.087, 1.583]], side, 0x252e30, .032));
    for (const y of [.80, 1.39, 1.79]) {
      const points = [[-1.33, y - .04], [-1.14, y - .04], [-1.14, y + .04], [-1.33, y + .04]] as const;
      parts.push(armorPlate(points, side, 0x66695c, .040));
    }
    const handle = [.043, .194, .238].map((x, i) => armorSidePoint(x, 1.20 + (i === 1 ? .009 : 0), side, .054));
    parts.push({ geometry: coachRod(handle, .018, detail), color: RIVET, finish: matte });
    for (let i = 0; i < (detail === 'high' ? 13 : 6); i++) {
      const x = 1.22 + i * (detail === 'high' ? .074 : .16);
      parts.push(skinPart(bonnet, x - .014, x + .014, -.25, .24, side, detail, 0x383b35, .013, .30, matte));
    }
    if (detail === 'high') {
      for (let i = 0; i < 16; i++) {
        const x = -2.40 + i * .18;
        for (const [y, offset] of [[.699, .016], [2.085 - Math.max(0, x + .40) * .86, .018]]) {
          const p = armorSidePoint(x, y, side, offset);
          parts.push({ geometry: new THREE.IcosahedronGeometry(.017).translate(p.x, p.y, p.z), color: RIVET, finish: matte });
        }
        const peak = x < -.9 ? 2.36 : 2.36 - Math.max(0, x + .9) * (x > -.25 ? .20 : .076);
        parts.push({ geometry: new THREE.IcosahedronGeometry(.015).translate(x, peak - .061, side * .66), color: RIVET, finish: matte });
      }
      for (const x of [-1.20, -.48]) {
        for (let i = 0; i < 9; i++) {
          const p = armorSidePoint(x, .76 + i * .128, side, .034);
          parts.push({ geometry: new THREE.IcosahedronGeometry(.015).translate(p.x, p.y, p.z), color: RIVET, finish: matte });
        }
      }
    }
  }
  return parts;
}

export function buildSpecialtyFleet(kind: 'hearse' | 'ambulance' | 'armoredBankTruck', detail: Detail): CoachPart[] {
  switch (kind) {
    case 'hearse': return buildHearse(detail);
    case 'ambulance': return buildAmbulance(detail);
    case 'armoredBankTruck': return buildBankTruck(detail);
  }
}
