import * as THREE from 'three';
import {
  addBonnetTrim, addBumper, addCoachWheel, addCoachWindow, addDoorHardware, addRadiator, addRakedWindshield, addRearDoor,
  addRunningGear, coachPatch, coachPoint, coachRod, coachRoofInsert, loftCoachwork, sideWindowPair, SMOKED_GLASS,
  bonnetFirewallX, coachworkStretch, rearPanel, shiftCoachStations,
  type CoachPart, type CoachStation, type Detail, type WindowOpening,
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

const hearseFirewall = bonnetFirewallX(2.59, -2.60, .265);
const ambulanceFirewall = bonnetFirewallX(2.49, -2.51, .225);

const HEARSE: readonly CoachStation[] = [
  [-2.60, .61, 1.28, 1.915, .645],
  [-2.52, .56, 1.29, 2.058, .738, .03, .12, .08],
  [-2.32, .54, 1.29, 2.13, .79, .03, .12, .08],
  [-1.96, .53, 1.29, 2.18, .81, 0, .12, .082],
  [-1.14, .52, 1.29, 2.20, .83, 0, .12, .086],
  [-.45, .52, 1.29, 2.18, .82, 0, .12, .08],
  [hearseFirewall, .55, 1.32, 2.135, .75, -.233, .14, .08],
];
const AMBULANCE: readonly CoachStation[] = [
  [-2.51, .59, 1.31, 1.98, .655],
  [-2.42, .56, 1.32, 2.105, .759, .035, .12, .08],
  [-2.22, .52, 1.33, 2.22, .81, .02, .12, .08],
  [-1.76, .52, 1.33, 2.25, .83, 0, .12, .08],
  [-.75, .52, 1.33, 2.26, .83, 0, .12, .085],
  [.16, .51, 1.33, 2.23, .81, 0, .12, .08],
  [ambulanceFirewall, .55, 1.35, 2.195, .748, -.194, .12, .08],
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

function domeBody(parts: CoachPart[], body: readonly CoachStation[], color: number, detail: Detail,
  front: number, windows: readonly WindowOpening[]): void {
  parts.push({ geometry: loftCoachwork(body, detail, windows, true), color });
  const [firewall, , belt] = body[body.length - 1];
  const bonnet: readonly CoachStation[] = [
    [firewall - .026, .51, belt - .25, belt + .075, .68, 0, .10, .08],
    [firewall + .18, .51, belt - .264, belt + .064, .646, 0, .10, .073],
    [(firewall + front) / 2, .52, belt - .28, belt + .024, .558, 0, .10, .065],
    [front - .19, .54, belt - .29, belt - .020, .419, 0, .10, .06],
    [front, .57, belt - .30, belt - .035, .36, 0, .10, .055],
  ];
  parts.push({ geometry: loftCoachwork(bonnet, detail), color });
  addRakedWindshield(parts, body, detail, color, false, color);
  addBonnetTrim(parts, bonnet, detail);
  for (const [angle, side] of [[0, 1], [Math.PI, -1]]) {
    const points = body.slice(1).map(([x], i) => coachPoint(body, i === body.length - 2 ? x - .01 : x, angle + side * .839, .017));
    parts.push({ geometry: coachRod(points, .012, 'lod'), color, finish: chrome });
  }
  addDoorHardware(parts, body, firewall - .11, 'lod');
}

function tailFittings(parts: CoachPart[], bumperX: number, halfWidth: number, lampX: number, lampZ: number,
  detail: Detail, color = CHROME): void {
  addBumper(parts, bumperX, halfWidth * .92, detail, true, color);
  for (const side of [-1, 1]) {
    const lamp = new THREE.Vector3(lampX, .77, side * lampZ);
    parts.push(roundProfile([[0, -.044], [.053, -.044], [.064, -.023], [.062, .02], [0, .02]],
      lamp, detail, color, chrome, 'x'));
    parts.push(roundProfile([[0, -.050], [.049, -.050], [.053, -.044], [0, -.044]], lamp, detail, RED, glass, 'x'));
  }
}

function sideCross(parts: CoachPart[], body: readonly CoachStation[], x: number, angle: number,
  side: number, detail: Detail, depth = .025): void {
  parts.push(skinPart(body, x - .038, x + .038, angle - .14, angle + .14, side, detail, RED, depth, 0));
  for (const direction of [-1, 1]) {
    const arm = x + direction * .079;
    parts.push(skinPart(body, arm - .041, arm + .041, angle - .045, angle + .045, side, detail, RED, depth, 0));
  }
}

function buildHearse(detail: Detail): CoachPart[] {
  const parts: CoachPart[] = [];
  const bays = [[-2.17, -1.43], [-1.39, -.65], [-.61, .20]] as const;
  const gallery = bays.flatMap(([x0, x1]) => sideWindowPair(x0, x1, .075, .675));
  const front = sideWindowPair(.285, hearseFirewall - .105, .09, .70);
  domeBody(parts, HEARSE, BLACK, detail, 2.42, [...gallery, ...front]);
  for (const opening of [...gallery, ...front]) addCoachWindow(parts, HEARSE, opening, detail, SMOKED_GLASS, 0x332f30);
  addRunningGear(parts, { axles: [-1.74, 1.77], radius: .37, halfWidth: .99, front: 2.76, rear: -2.76,
    fenderColor: BLACK, rimColor: 0x34373a, whitewall: true, wheelStyle: 'wire', frontFenderTuck: .07 }, detail);
  addRadiator(parts, { x: 2.48, y: .907, lampY: 1.06, width: .75, height: .784, bumperX: 2.70, halfWidth: .99 }, detail);
  tailFittings(parts, -2.67, .99, -2.607, .528, detail);
  addRearDoor(parts, { x: HEARSE[0][0], width: .985, bottom: .74, top: 1.792, glass: SMOKED_GLASS, seam: 0x39393d }, detail);
  parts.push({ geometry: rearPanel(-2.623, .814, 0, .35, .139, .016, 'lod'), color: 0x212325, finish: matte });
  for (const side of [-1, 1]) {
    for (const [x0, x1] of bays) {
      const middle = (x0 + x1) / 2;
      for (let fold = 0; fold < (detail === 'high' ? 2 : 1); fold++) {
        const top = .643 - .04 * fold;
        parts.push(beltRod(HEARSE, [[x0 + .062, top], [x0 + .15, top - .041], [middle, top - .080],
          [x1 - .15, top - .041], [x1 - .058, top]], side, -.023, .007,
        'lod', fold === 0 ? 0xb3b4ad : 0x828482));
      }
    }
    parts.push(beltRod(HEARSE, [[-2.45, .16], [-2.37, .19], [-2.30, .35], [-2.24, .47], [-2.15, .49]],
      side, .030, .021, detail, CHROME));
    parts.push(beltRod(HEARSE, [[-2.46, -.11], [-1.84, -.11], [-.88, -.11], [.54, -.11], [hearseFirewall - .015, -.10]],
      side, .014, .010, detail, CHROME));
    parts.push(beltRod(HEARSE, [[-1.93, 1.03], [-1.79, 1.04], [-1.49, 1.05], [-.75, 1.06], [.12, 1.06], [.23, 1.07]],
      side, .036, .016, detail, CHROME));
    for (const x of [-1.82, -1.07, .14]) {
      const bottom = coachPoint(HEARSE, x, sideAngle(1.05, side), .005);
      const top = coachPoint(HEARSE, x + .025, sideAngle(1.05, side), .033);
      parts.push({ geometry: coachRod([bottom, top], .014, detail), color: CHROME, finish: chrome });
    }
  }
  addCoachWheel(parts, hearseFirewall + .285, .99, .735, 1, 0.283, BLACK, 'wire', false, detail);
  return parts;
}

function buildAmbulance(detail: Detail): CoachPart[] {
  const parts: CoachPart[] = [];
  const rearPanes = [[-2.23, -1.22], [-1.13, -.10]] as const;
  const frosted = rearPanes.flatMap(([x0, x1]) => sideWindowPair(x0, x1, .07, .68));
  const front = sideWindowPair(.19, ambulanceFirewall - .10, .085, .69);
  domeBody(parts, AMBULANCE, IVORY, detail, 2.32, [...frosted, ...front]);
  for (const opening of frosted) addCoachWindow(parts, AMBULANCE, opening, detail, 0xa4adad, 0xcac0ad);
  for (const opening of front) addCoachWindow(parts, AMBULANCE, opening, detail, SMOKED_GLASS, 0x9b9486);
  addRunningGear(parts, { axles: [-1.66, 1.69], radius: .36, halfWidth: .97, front: 2.65, rear: -2.66,
    fenderColor: GREEN, rimColor: 0x8e8980, whitewall: true, wheelStyle: 'wire', frontFenderTuck: .07 }, detail);
  addRadiator(parts, { x: 2.38, y: .933, lampY: 1.02, width: .74, height: .80, bumperX: 2.61, halfWidth: .97 }, detail);
  tailFittings(parts, -2.56, .97, -2.521, .54, detail);
  addRearDoor(parts, { x: AMBULANCE[0][0], width: 1.035, bottom: .708, top: 1.814, split: true,
    glass: 0xa4adad, seam: 0x918a79 }, detail);
  for (const side of [-1, 1]) {
    const z = side * .261;
    parts.push(
      { geometry: rearPanel(-2.532, 1.515, z, .068, .159, .004, 'lod'), color: RED },
      { geometry: rearPanel(-2.533, 1.515, z, .161, .067, .004, 'lod'), color: RED },
    );
  }
  parts.push({ geometry: coachRoofInsert(AMBULANCE, -2.08, .36, .91, detail, .22),
    color: PADDED_ROOF, finish: matte });
  for (const side of [-1, 1]) {
    for (const [x0, x1] of rearPanes) {
      sideCross(parts, AMBULANCE, (x0 + x1) / 2, .355, side, detail, -.025);
    }
    parts.push(skinPart(AMBULANCE, -2.39, ambulanceFirewall - .06, -.92, -.68, side, detail, GREEN, .010, .02));
    parts.push(beltRod(AMBULANCE, [[-2.34, -.08], [-1.65, -.09], [-.65, -.09], [.69, -.10], [ambulanceFirewall - .03, -.11]],
      side, .015, .009, detail, CHROME));
    sideCross(parts, AMBULANCE, .44, -.40, side, detail);
    if (detail === 'high') {
      for (const x of [-1.175, .085, ambulanceFirewall - .14]) {
        parts.push(beltRod(AMBULANCE, [[x + .017, -.69], [x, -.31], [x + .042, -.084]], side, .008,
          .006, detail, 0xaa9f85));
      }
      parts.push(beltRod(AMBULANCE, [[.25, -.17], [.32, -.16], [.39, -.17]], side, .030, .014, detail, CHROME));
    }
  }
  const beacon = new THREE.Vector3(.05, 2.23, 0);
  parts.push(roundProfile([[0, -.055], [.106, -.055], [.106, -.035], [.084, -.021], [0, -.021]],
    beacon, detail, BRASS, chrome));
  parts.push(roundProfile([[0, -.024], [.067, -.024], [.077, .011], [.074, .044], [.054, .071], [0, .079]],
    beacon, detail, RED, glass));
  parts.push(roundProfile([[0, -.085], [.085, -.085], [.059, -.061], [.043, -.015], [.032, .050], [0, .075]],
    new THREE.Vector3(ambulanceFirewall + .12, .93, .72), detail, BRASS, chrome));
  parts.push(roundProfile([[0, -.095], [.037, -.073], [.035, .028], [.046, .066], [.074, .10], [0, .10]],
    new THREE.Vector3(ambulanceFirewall + .24, 1.34, .58), detail, CHROME, chrome, 'x'));
  return parts;
}

// Armour keeps its broad sheet-steel faces, with short bevels at the folded corners.
const ARMOR_STATIONS = [
  [-2.68, .66, 2.22, .71], [-2.60, .59, 2.34, .84], [-2.46, .56, 2.36, .90],
  [-.91, .56, 2.36, .90], [-.25, .56, 2.31, .89], [.20, .55, 2.18, .86],
  [.44, .55, 1.96, .82], [.70, .56, 1.58, .75], [.84, .64, 1.38, .62],
] as const;
const ARMOR_RING = [
  [-.87, 0], [.87, 0], [1, .055], [1, .12], [.97, .65],
  [.94, .84], [.86, .918], [.66, .97], [.05, 1], [-.05, 1],
  [-.66, .97], [-.86, .918], [-.94, .84], [-.97, .65], [-1, .12], [-1, .055],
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
  const smooth = indexedSurface(positions, indices);
  const plates = smooth.toNonIndexed();
  smooth.dispose();
  plates.computeVertexNormals();
  return plates;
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
  const parts: CoachPart[] = [];
  const armor: CoachPart[] = [{ geometry: foldedArmor(), color: ARMOR, finish: matte }];
  const firewall = bonnetFirewallX(2.66, -2.68, .222);
  const armorX = coachworkStretch(-2.68, .71, -2.68, firewall);
  const bonnet = shiftCoachStations([
    [.71, .56, 1.05, 1.39, .70, 0, .08, .045], [1.11, .54, 1.045, 1.365, .66, 0, .08, .045],
    [1.75, .55, 1.03, 1.329, .59, 0, .08, .042], [2.29, .56, 1.01, 1.30, .51, 0, .08, .042],
    [2.50, .58, .99, 1.285, .424, 0, .08, .043],
  ], coachworkStretch(.71, 2.50, firewall, 2.50));
  parts.push({ geometry: loftCoachwork(bonnet, detail), color: ARMOR, finish: matte });
  addBonnetTrim(parts, bonnet, detail, 0x8f8d82);
  addRunningGear(parts, { axles: [-1.85, 1.85], radius: .40, halfWidth: 1.02, front: 2.80, rear: -2.80,
    fenderColor: ARMOR_TRIM, rimColor: 0x393b36, wheelStyle: 'disc' }, detail);
  addRadiator(parts, { x: 2.55, y: .90, width: .83, height: .79, bumperX: 2.74, halfWidth: 1.02,
    lampY: 1.05, color: 0x77776a, guard: true }, detail);
  tailFittings(parts, -2.72, 1.02, -2.692, .60, detail, 0x77776a);
  const rearX = ARMOR_STATIONS[0][0];
  addRearDoor(parts, { x: rearX, width: 1.285, bottom: .73, top: 2.05, split: true, seam: 0x272c29 }, detail);
  for (const side of [-1, 1]) {
    for (const y of [.90, 1.845]) {
      parts.push({
        geometry: new THREE.BoxGeometry(.046, .115, .157).translate(rearX - .019, y, side * .589),
        color: ARMOR_TRIM, finish: matte,
      });
    }
    if (detail === 'high') for (let i = 0; i < 7; i++) {
      parts.push({ geometry: new THREE.IcosahedronGeometry(.015).translate(rearX - .007, .809 + i * .184, side * .668),
        color: RIVET, finish: matte });
    }
  }

  for (const z of [-.34, .34]) {
    armor.push(armorVisionSlit([[.527, z - .270], [.527, z + .270], [.643, z + .260], [.643, z - .260]],
      .016, ARMOR_TRIM, matte));
    armor.push(armorVisionSlit([[.547, z - .227], [.547, z + .227], [.619, z + .222], [.619, z - .222]],
      .025, 0x162024, glass));
    const edge = [.483, .608];
    const geometry = indexedSurface([
      edge[0] + .012, 1.925, z - .26, edge[0] + .012, 1.925, z + .26,
      edge[1] + .099, 1.879, z + .258, edge[1] + .099, 1.879, z - .258,
      edge[1] + .090, 1.844, z - .258, edge[1] + .090, 1.844, z + .258,
    ], [0, 1, 2, 0, 2, 3, 3, 2, 5, 3, 5, 4]);
    armor.push({ geometry, color: ARMOR, finish: matte });
  }
  for (const side of [-1, 1]) {
    for (const height of [.68, 1.97]) {
      const seam = [-2.46, -1.82, -.90, -.26].map(x => armorSidePoint(x, height, side, .021));
      armor.push({ geometry: coachRod(seam, .022, 'lod'), color: 0x6d7062, finish: matte });
    }
    for (const x of [-2.42, -.33]) {
      const seam = [.72, 1.29, 1.94].map(y => armorSidePoint(x, y, side, .024));
      armor.push({ geometry: coachRod(seam, .018, 'lod'), color: ARMOR_TRIM, finish: matte });
    }
    const frame = [[-1.27, .68], [-.40, .68], [-.40, 1.90], [-1.29, 1.90]] as const;
    armor.push(armorPlate(frame, side, 0x292d29));
    armor.push(armorPlate([[-1.242, .714], [-.427, .714], [-.427, 1.870], [-1.26, 1.868]], side, 0x51534a, .021));
    armor.push(armorPlate([[-1.071, 1.578], [-.670, 1.578], [-.670, 1.705], [-1.071, 1.705]], side, ARMOR_TRIM, .032));
    armor.push(armorPlate([[-1.033, 1.605], [-.704, 1.605], [-.704, 1.669], [-1.033, 1.669]], side, 0x252e30, .037));
    armor.push(armorPlate([[-.23, .69], [.548, .69], [.548, 1.18], [.341, 1.609], [-.225, 1.776]],
      side, ARMOR_TRIM));
    armor.push(armorPlate([[-.202, .722], [.519, .722], [.519, 1.18], [.309, 1.585], [-.196, 1.739]],
      side, 0x51534a, .022));
    armor.push(armorPlate([[-.089, 1.446], [.340, 1.367], [.260, 1.520], [-.087, 1.583]], side, 0x252e30, .032));
    for (const y of [.80, 1.39, 1.79]) {
      const points = [[-1.33, y - .04], [-1.14, y - .04], [-1.14, y + .04], [-1.33, y + .04]] as const;
      armor.push(armorPlate(points, side, 0x66695c, .040));
    }
    const handle = [.043, .194, .238].map((x, i) => armorSidePoint(x, 1.20 + (i === 1 ? .009 : 0), side, .054));
    armor.push({ geometry: coachRod(handle, .018, detail), color: RIVET, finish: matte });
    if (detail === 'high') {
      for (let i = 0; i < 16; i++) {
        const x = -2.40 + i * .18;
        for (const [y, offset] of [[.699, .016], [2.085 - Math.max(0, x + .40) * .86, .018]]) {
          const p = armorSidePoint(x, y, side, offset);
          armor.push({ geometry: new THREE.IcosahedronGeometry(.017).translate(p.x, p.y, p.z), color: RIVET, finish: matte });
        }
        const peak = x < -.9 ? 2.36 : 2.36 - Math.max(0, x + .9) * (x > -.25 ? .20 : .076);
        armor.push({ geometry: new THREE.IcosahedronGeometry(.015).translate(x, peak - .061, side * .66), color: RIVET, finish: matte });
      }
      for (const x of [-1.20, -.48]) {
        for (let i = 0; i < 9; i++) {
          const p = armorSidePoint(x, .76 + i * .128, side, .034);
          armor.push({ geometry: new THREE.IcosahedronGeometry(.015).translate(p.x, p.y, p.z), color: RIVET, finish: matte });
        }
      }
    }
  }
  // Stretch the plated shell and its fittings together to retain their seam alignment.
  for (const part of armor) part.geometry.scale(armorX(1) - armorX(0), 1, 1).translate(armorX(0), 0, 0);
  parts.push(...armor);
  return parts;
}

export function buildSpecialtyFleet(kind: 'hearse' | 'ambulance' | 'armoredBankTruck', detail: Detail): CoachPart[] {
  switch (kind) {
    case 'hearse': return buildHearse(detail);
    case 'ambulance': return buildAmbulance(detail);
    case 'armoredBankTruck': return buildBankTruck(detail);
  }
}
