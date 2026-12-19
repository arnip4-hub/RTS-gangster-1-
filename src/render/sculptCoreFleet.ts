import * as THREE from 'three';
import {
  addBonnetTrim,
  addBumper,
  addCoachWheel,
  addCoachWindow,
  addDoorHardware,
  addRakedWindshield,
  sideWindowPair,
  SMOKED_GLASS,
  addRadiator,
  addRunningGear,
  coachPoint,
  coachRod,
  coachRoofInsert,
  loftCoachwork,
  rearPanel,
  bonnetFirewallX,
  coachworkStretch,
  shiftCoachStations,
  SPEEDSTER_COCKPIT_SHIFT,
  type CoachPart,
  type CoachStation,
  type Detail,
  type WindowOpening,
} from './sculptCoachwork';
import { VEHICLE_TRIM_FINISH } from './vehiclePaint';

export type CoreFleetKind = 'coupe' | 'speedster' | 'truck' | 'openStakeTruck';

const BODY = 0xf3eee3;
const RUBBER = 0x191b1d;
const CHROME = 0xc5c3b8;
const GLASS = SMOKED_GLASS;
const OXBLOOD = 0x6e3630;
const LEATHER = 0xaa764b;
const PICKLED_OAK = 0x503e2c;
const TIMBER_END = 0x473626;
const CANVAS = 0x918366;
const LAMP_RED = 0x91201b;
const { chrome, glass, matte } = VEHICLE_TRIM_FINISH;

const coupeFirewall = bonnetFirewallX(2.20, -2.24, .28);
const coupeCabX = coachworkStretch(-1.84, .36, -1.13, coupeFirewall);
const truckCabShift = bonnetFirewallX(2.67, -2.63, .22) - 1.31;

const COUPE_BODY: readonly CoachStation[] = [
  [-2.24, .50, .77, .91, .54],
  [-2.12, .45, .83, .98, .67],
  [-1.82, .44, .88, 1.075, .746],
  [-1.18, .43, .97, 1.16, .78],
  [-.45, .43, .99, 1.19, .77],
  [coupeFirewall + .04, .43, 1.00, 1.212, .722],
];

const COUPE_CAB: readonly CoachStation[] = shiftCoachStations([
  [-1.84, .88, 1.04, 1.13, .64],
  [-1.57, .94, 1.20, 1.63, .68, .025, .13, .085],
  [-1.31, .96, 1.24, 1.83, .71, .03, .13, .080],
  [-.84, .96, 1.24, 1.91, .73, 0, .13, .074],
  [-.26, .96, 1.24, 1.90, .73, 0, .13, .074],
  [.36, .98, 1.24, 1.859, .70, -.172, .13, .074],
], coupeCabX);

const COUPE_HOOD: readonly CoachStation[] = shiftCoachStations([
  [.335, .46, .99, 1.276, .703, 0, .10, .068],
  [.52, .48, .99, 1.252, .665, 0, .10, .065],
  [1.21, .51, .98, 1.221, .578, 0, .10, .063],
  [1.91, .56, .96, 1.175, .42, 0, .10, .06],
  [2.043, .56, .96, 1.167, .34, 0, .10, .06],
], coachworkStretch(.335, 2.043, coupeFirewall - .025, 2.043));

const SPEEDSTER_BODY: readonly CoachStation[] = [
  [-2.21, .53, .644, .703, .20],
  [-1.98, .47, .742, .829, .44],
  [-1.58, .45, .83, .949, .61],
  [-1.21, .42, .86, 1.00, .71, 0, .12, .07],
  [-.92, .41, .70, .83, .749],
  [-.65, .41, .66, .74, .75],
  [.07 + SPEEDSTER_COCKPIT_SHIFT, .44, .67, .76, .71],
  [.274 + SPEEDSTER_COCKPIT_SHIFT, .46, .88, 1.05, .69, 0, .12, .064],
];

const SPEEDSTER_HOOD: readonly CoachStation[] = shiftCoachStations([
  [.252, .46, .87, 1.103, .68, 0, .12, .065],
  [.57, .48, .87, 1.088, .61, 0, .12, .06],
  [1.21, .50, .865, 1.05, .52, 0, .12, .055],
  [1.91, .53, .86, 1.01, .375, 0, .12, .05],
  [2.045, .55, .86, 1.00, .29, 0, .12, .045],
], coachworkStretch(.252, 2.045, .252 + SPEEDSTER_COCKPIT_SHIFT, 2.045));

const TRUCK_HOOD: readonly CoachStation[] = shiftCoachStations([
  [1.14, .53, 1.03, 1.398, .71, 0, .10, .088],
  [1.44, .55, 1.015, 1.377, .67, 0, .10, .083],
  [1.96, .58, 1.00, 1.34, .61, 0, .10, .078],
  [2.43, .60, .98, 1.312, .44, 0, .10, .066],
  [2.52, .61, .96, 1.302, .388, 0, .10, .06],
], coachworkStretch(1.14, 2.52, 1.27 + truckCabShift, 2.52));

const TRUCK_CAB: readonly CoachStation[] = shiftCoachStations([
  [.18, .59, 1.26, 1.82, .76],
  [.33, .54, 1.34, 1.97, .80, .012, .12, .082],
  [.58, .53, 1.35, 2.01, .81, 0, .12, .082],
  [.95, .53, 1.35, 2.00, .80, 0, .12, .082],
  [1.31, .59, 1.35, 1.987, .733, -.155, .12, .082],
], x => x + truckCabShift);

const CARGO_CANOPY: readonly CoachStation[] = [
  [-2.63, .83, 1.99, 2.28, .82],
  [-2.56, .82, 2.02, 2.36, .88],
  [-2.25, .82, 2.06, 2.43, .91],
  [-1.12, .82, 2.06, 2.43, .91],
  [-.02, .82, 2.06, 2.40, .90],
  [.15, .83, 2.01, 2.31, .86],
];

function box(
  parts: CoachPart[],
  size: readonly [number, number, number],
  at: readonly [number, number, number],
  color: number,
  finish: CoachPart['finish'] = matte,
  paint = false,
): void {
  parts.push({ geometry: new THREE.BoxGeometry(...size).translate(...at), color, finish, paint });
}

function drum(
  parts: CoachPart[],
  at: readonly [number, number, number],
  radius: number,
  height: number,
  axis: 'x' | 'y' | 'z',
  color: number,
  finish: CoachPart['finish'],
  detail: Detail,
): void {
  const geometry = new THREE.CylinderGeometry(radius, radius, height, detail === 'high' ? 16 : 8);
  if (axis === 'x') geometry.rotateZ(Math.PI / 2);
  if (axis === 'z') geometry.rotateX(Math.PI / 2);
  parts.push({ geometry: geometry.translate(...at), color, finish });
}

function coachLine(
  parts: CoachPart[],
  shell: readonly CoachStation[],
  x0: number,
  x1: number,
  angle: number,
  color: number,
  detail: Detail,
): void {
  const points = Array.from({ length: detail === 'high' ? 8 : 4 }, (_, i) =>
    coachPoint(shell, THREE.MathUtils.lerp(x0, x1, i / (detail === 'high' ? 7 : 3)), angle, .012));
  parts.push({ geometry: coachRod(points, .011, detail), color, finish: chrome });
}

function rearTrim(parts: CoachPart[], x: number, width: number, height: number, detail: Detail): void {
  addBumper(parts, x, width / 2, detail, true);
  for (const side of [-1, 1]) {
    drum(parts, [x + .10, height, side * width * .40], .049, .047, 'x', CHROME, chrome, detail);
    drum(parts, [x + .071, height, side * width * .40], .037, .014, 'x', LAMP_RED, glass, detail);
  }
}

function spareWheel(
  parts: CoachPart[],
  at: readonly [number, number, number],
  axis: 'x' | 'z',
  radius: number,
  detail: Detail,
): void {
  drum(parts, at, radius, .16, axis, RUBBER, matte, detail);
  const face: [number, number, number] = [...at];
  face[axis === 'x' ? 0 : 2] -= .082;
  drum(parts, face, radius * .66, .031, axis, 0x252c31, matte, detail);
  drum(parts, face, radius * .23, .047, axis, CHROME, chrome, detail);
}

function buildCoupe(detail: Detail): CoachPart[] {
  const backlight: WindowOpening = [coupeCabX(-1.77), coupeCabX(-1.522), .99, Math.PI - .99];
  const openings = [backlight, ...sideWindowPair(coupeCabX(-1.37), coupeCabX(-.93), .092, .69),
    ...sideWindowPair(coupeCabX(-.84), coupeCabX(.287), .092, .69)];
  const parts: CoachPart[] = [
    { geometry: loftCoachwork(COUPE_BODY, detail), color: BODY, paint: true },
    { geometry: loftCoachwork(COUPE_CAB, detail, openings, true), color: BODY, paint: true },
    { geometry: loftCoachwork(COUPE_HOOD, detail), color: BODY, paint: true },
    {
      geometry: coachRoofInsert(COUPE_CAB, coupeCabX(-1.40), coupeCabX(.281), 1.00, detail, .19),
      color: 0x212427,
      finish: matte,
    },
  ];
  addRunningGear(parts, {
    axles: [-1.42, 1.47], radius: .35, halfWidth: .93,
    front: 2.19, rear: -2.18, fenderColor: RUBBER, rimColor: 0x313741,
    wheelStyle: 'artillery', frontFenderTuck: .07,
  }, detail);
  addRadiator(parts, {
    x: 2.09, y: .828, width: .71, height: .717, bumperX: 2.23, halfWidth: .93, lampY: .91,
    rake: .083,
  }, detail);
  for (const opening of openings) addCoachWindow(parts, COUPE_CAB, opening, detail);
  addRakedWindshield(parts, COUPE_CAB, detail, BODY, true, RUBBER);
  addBonnetTrim(parts, COUPE_HOOD, detail);
  addDoorHardware(parts, COUPE_BODY, coupeCabX(.21), 'lod');
  rearTrim(parts, -2.24, 1.56, .66, detail);
  const spare: CoachPart[] = [];
  spareWheel(spare, [0, 0, 0], 'x', .288, detail);
  for (const part of spare) part.geometry.rotateZ(-.22).translate(-2.21, .91, 0);
  parts.push(...spare);
  box(parts, [.17, .082, .22], [-2.17, .652, 0], RUBBER);
  const bootSeam = [[-2.13, 1.57], [-2.08, .65], [-1.79, .58], [-1.66, 1.57],
    [-1.79, 2.56], [-2.08, 2.49], [-2.13, 1.57]];
  parts.push({ geometry: coachRod(bootSeam.map(([x, a]) => coachPoint(COUPE_BODY, x, a, .008)), .007, 'lod'),
    color: 0x3f4147, finish: matte });
  for (const side of [-1, 1]) {
    coachLine(parts, COUPE_BODY, -1.83, coupeFirewall - .02, side > 0 ? .12 : Math.PI - .12, CHROME, detail);
    coachLine(parts, COUPE_CAB, coupeCabX(-1.41), coupeCabX(.329), side > 0 ? .83 : Math.PI - .83, 0x55504d, 'lod');
  }
  return parts;
}

function buildSpeedster(detail: Detail): CoachPart[] {
  const parts: CoachPart[] = [
    { geometry: loftCoachwork(SPEEDSTER_BODY, detail), color: BODY, paint: true },
    { geometry: loftCoachwork(SPEEDSTER_HOOD, detail), color: BODY, paint: true },
  ];
  addRunningGear(parts, {
    axles: [-1.43, 1.49], radius: .34, halfWidth: .92,
    front: 2.15, rear: -2.11, fenderColor: RUBBER, rimColor: OXBLOOD, wheelStyle: 'wire', frontFenderTuck: .07,
  }, detail);
  addRadiator(parts, {
    x: 2.08, y: .704, width: .59, height: .60, bumperX: 2.20, halfWidth: .92, lampY: .84,
    rake: .115,
  }, detail);
  // A sunken open cockpit has a leather-lined floor and two separate bucket seats.
  const cockpit: CoachPart[] = [];
  box(cockpit, [1.43, .069, 1.17], [-.565, .74, 0], 0x423326);
  for (const side of [-1, 1]) {
    const rim = [[-1.36, .85, .63], [-1.12, .92, .695], [-.88, .94, .706], [-.48, .945, .706], [-.03, .925, .66], [.219, 1.025, .602]]
      .map(([x, y, z]) => new THREE.Vector3(x, y, side * z));
    cockpit.push({ geometry: coachRod(rim, .047, detail), color: BODY, paint: true });
    const cushion: CoachStation[] = [[-.81, .77, .84, .875, .17], [-.72, .76, .84, .91, .24],
      [-.45, .76, .84, .91, .232], [-.34, .78, .84, .886, .175]];
    cockpit.push({ geometry: loftCoachwork(cushion, detail).translate(0, 0, side * .275), color: LEATHER, finish: matte });
    const seat = new THREE.SphereGeometry(1, detail === 'high' ? 16 : 10, detail === 'high' ? 10 : 6)
      .scale(.094, .152, .222).rotateZ(.17).translate(-.852, .972, side * .275);
    cockpit.push({ geometry: seat, color: LEATHER, finish: matte });
    if (detail === 'high') {
      box(cockpit, [.11, .021, .025], [-.7, .925, side * .735], CHROME, chrome);
    }
  }
  if (detail === 'high') {
    const steering = new THREE.TorusGeometry(.132, .018, 5, 14)
      .rotateY(Math.PI / 2).rotateZ(.27).translate(-.12, 1.10, -.28);
    cockpit.push({ geometry: steering, color: 0x644430, finish: matte });
  }
  // The split V screen rakes back, with its fixed steering wheel behind it.
  for (const side of [-1, 1]) {
    const points = [
      new THREE.Vector3(.288, 1.10, 0), new THREE.Vector3(.223, 1.10, .602 * side),
      new THREE.Vector3(.162, 1.337, .58 * side), new THREE.Vector3(.223, 1.360, 0),
    ];
    const geometry = new THREE.BufferGeometry().setFromPoints(points);
    geometry.setIndex(side > 0 ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3]);
    geometry.computeVertexNormals();
    const interior = geometry.clone().translate(-.004, 0, 0);
    interior.setIndex(side > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]);
    interior.computeVertexNormals();
    cockpit.push({ geometry, color: GLASS, finish: glass }, { geometry: interior, color: GLASS, finish: glass });
    for (const [edge, point] of points.entries()) {
      cockpit.push({ geometry: coachRod([point, points[(edge + 1) % points.length]], .013, 'lod'), color: CHROME, finish: chrome });
    }
  }
  for (const part of cockpit) part.geometry.translate(SPEEDSTER_COCKPIT_SHIFT, 0, 0);
  parts.push(...cockpit);
  addBonnetTrim(parts, SPEEDSTER_HOOD, detail);
  addCoachWheel(parts, 1.02, .93, -.67, -1, .272, OXBLOOD, 'wire', false, detail);
  rearTrim(parts, -2.17, 1.17, .65, detail);
  parts.push({ geometry: rearPanel(-2.217, .628, 0, .30, .099, .02, detail),
    color: 0x282826, finish: matte });
  return parts;
}

function addCanvasCanopy(parts: CoachPart[], detail: Detail): void {
  parts.push({ geometry: loftCoachwork(CARGO_CANOPY, detail), color: CANVAS, finish: matte });
  // The bows draw shallow ribs over the stretch of the canvas.
  if (detail === 'high') {
    for (const x of [-2.46, -1.88, -1.28, -.68, -.1]) {
      const stations = Array.from({ length: 15 }, (_, i) =>
        coachPoint(CARGO_CANOPY, x, THREE.MathUtils.lerp(-.76, Math.PI + .76, i / 14), .004));
      parts.push({ geometry: coachRod(stations, .018, detail), color: 0x827b63, finish: matte });
    }
    for (const side of [-1, 1]) {
      box(parts, [2.69, .06, .036], [-1.24, 1.215, side * .916], 0x776444);
      for (const x of [-2.41, -1.89, -1.37, -.85, -.33]) {
        box(parts, [.031, .15, .022], [x, 1.22, side * .939], 0x4e4332);
      }
    }
  }
  for (const z of [-.41, .41]) {
    box(parts, [.018, .94, .035], [-2.636, 1.66, z], 0x6b5940);
    box(parts, [.021, .06, .055], [-2.646, 1.22, z], CHROME, chrome);
  }
  // The folded curtain seam follows the rounded rear of the canvas.
  const hem = Array.from({ length: 11 }, (_, i) => coachPoint(CARGO_CANOPY, -2.619, i * Math.PI / 10, .007));
  parts.push({ geometry: coachRod(hem, .016, detail), color: 0x73654d, finish: matte });
}

function addFreightLoad(parts: CoachPart[], detail: Detail): void {
  for (const [x, z] of [[-2.00, -.44], [-1.45, -.46]]) {
    const barrel = new THREE.LatheGeometry([
      new THREE.Vector2(0, -.29), new THREE.Vector2(.186, -.29),
      new THREE.Vector2(.202, -.23), new THREE.Vector2(.226, 0),
      new THREE.Vector2(.202, .23), new THREE.Vector2(.186, .29),
      new THREE.Vector2(0, .29),
    ], detail === 'high' ? 14 : 7).translate(x, 1.17, z);
    parts.push({ geometry: barrel, color: 0x785538, finish: matte });
    if (detail === 'high') for (const y of [1.02, 1.32]) {
      drum(parts, [x, y, z], .221, .039, 'y', 0x3e3e3a, matte, detail);
    }
  }
  for (const [x, z, length] of [[-.35, -.40, .69], [-.47, .37, .64], [-1.16, .45, .53]]) {
    box(parts, [length, .40, .57], [x, 1.09, z], PICKLED_OAK);
    if (detail === 'high') {
      for (const side of [-1, 1]) {
        box(parts, [.065, .40, .58], [x + side * length * .37, 1.092, z], 0x926b42);
      }
      box(parts, [length, .032, .021], [x, 1.12, z + .287], TIMBER_END);
    }
  }
  for (const [x, y, z, angle] of [[-2.18, 1.03, .40, -.15], [-1.62, 1.03, .43, .24], [-.53, 1.43, .34, -.19]]) {
    const sack = new THREE.SphereGeometry(1, detail === 'high' ? 12 : 7, detail === 'high' ? 9 : 5)
      .scale(.30, .155, .215).rotateY(angle).translate(x, y, z);
    parts.push({ geometry: sack, color: 0xae9c71, finish: matte });
  }
}

function buildTruck(open: boolean, detail: Detail): CoachPart[] {
  const openings = sideWindowPair(.40 + truckCabShift, 1.228 + truckCabShift, .095, .706);
  const parts: CoachPart[] = [
    { geometry: loftCoachwork(TRUCK_HOOD, detail), color: BODY, paint: true },
    { geometry: loftCoachwork(TRUCK_CAB, detail, openings, true), color: BODY, paint: true },
  ];
  addRunningGear(parts, {
    axles: [-1.81, 1.81], radius: .43, halfWidth: .99,
    front: 2.62, rear: -2.68, fenderColor: RUBBER, rimColor: 0x454745,
    wheelStyle: 'disc', frontFenderTuck: .07,
  }, detail);
  addRadiator(parts, {
    x: 2.56, y: .925, width: .79, height: .755, bumperX: 2.68, halfWidth: .99, lampY: 1.06,
    rake: .027,
  }, detail);
  for (const opening of openings) addCoachWindow(parts, TRUCK_CAB, opening, detail);
  addRakedWindshield(parts, TRUCK_CAB, detail, BODY, true, RUBBER);
  addBonnetTrim(parts, TRUCK_HOOD, detail);
  addDoorHardware(parts, TRUCK_CAB, 1.18 + truckCabShift, 'lod');

  const bed: CoachPart[] = [];
  box(bed, [2.87, .16, 1.80], [-1.25, .79, 0], PICKLED_OAK);
  for (const side of [-1, 1]) {
    box(bed, [2.86, .25, .071], [-1.25, .98, side * .892], PICKLED_OAK);
    if (open) {
      for (const height of [1.23, 1.38]) {
        box(bed, [2.83, .083, .066], [-1.25, height, side * .887], PICKLED_OAK);
      }
      for (const x of [-2.63, -1.89, -1.11, -.38, .14]) {
        box(bed, [.080, .67, .096], [x, 1.12, side * .930], TIMBER_END);
      }
    }
    if (detail === 'high') box(parts, [.15, .024, .027], [.47 + truckCabShift, 1.245, side * .823], CHROME, chrome);
  }
  for (const y of [.862, .974, 1.086]) {
    box(bed, [.079, .105, 1.81], [-2.664, y, 0], PICKLED_OAK);
  }
  for (const z of [-.65, .65]) {
    box(bed, [.024, .28, .043], [-2.708, .974, z], 0x3d3c35);
    box(bed, [.024, .065, .14], [-2.708, .88, z], 0x5b584b);
  }
  rearTrim(parts, -2.73, 1.68, .59, detail);
  if (open) addFreightLoad(parts, detail);
  else addCanvasCanopy(bed, detail);
  const bedX = coachworkStretch(-2.7035, .185, -2.7035, .185 + truckCabShift);
  for (const part of bed) part.geometry.scale(bedX(1) - bedX(0), 1, 1).translate(bedX(0), 0, 0);
  parts.push(...bed);
  return parts;
}

/** Sculpted core fleet. Local +X points forward, and the tyres stand at y = 0. */
export function buildCoreFleet(kind: CoreFleetKind, detail: Detail): CoachPart[] {
  switch (kind) {
    case 'coupe': return buildCoupe(detail);
    case 'speedster': return buildSpeedster(detail);
    case 'truck': return buildTruck(false, detail);
    case 'openStakeTruck': return buildTruck(true, detail);
  }
}
