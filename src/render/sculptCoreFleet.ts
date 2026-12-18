import * as THREE from 'three';
import {
  addBumper,
  addRadiator,
  addRunningGear,
  coachPatch,
  coachPoint,
  coachRod,
  loftCoachwork,
  type CoachPart,
  type CoachStation,
  type Detail,
} from './sculptCoachwork';
import { VEHICLE_TRIM_FINISH } from './vehiclePaint';

export type CoreFleetKind = 'coupe' | 'speedster' | 'truck' | 'openStakeTruck';

const BODY = 0xf3eee3;
const RUBBER = 0x191b1d;
const CHROME = 0xc5c3b8;
const GLASS = 0x33474d;
const OXBLOOD = 0x6e3630;
const LEATHER = 0xaa764b;
const PICKLED_OAK = 0x503e2c;
const TIMBER_END = 0x473626;
const CANVAS = 0x918366;
const LAMP_RED = 0x91201b;
const { chrome, glass, matte } = VEHICLE_TRIM_FINISH;

const COUPE_BODY: readonly CoachStation[] = [
  [-2.24, .50, .75, .86, .56],
  [-2.12, .45, .83, .98, .67],
  [-1.82, .44, .91, 1.09, .77],
  [-1.18, .43, .97, 1.16, .78],
  [-.45, .43, .99, 1.19, .77],
  [.41, .43, 1.00, 1.20, .76],
  [.78, .47, .98, 1.16, .69],
  [1.67, .53, .90, 1.10, .58],
  [2.08, .56, .86, 1.05, .48],
];

const COUPE_CAB: readonly CoachStation[] = [
  [-1.84, .88, 1.04, 1.13, .64],
  [-1.57, .94, 1.27, 1.64, .67],
  [-1.31, .96, 1.35, 1.83, .71],
  [-.84, .96, 1.37, 1.91, .73],
  [-.26, .96, 1.37, 1.90, .73],
  [.16, .97, 1.33, 1.83, .71],
  [.40, .98, 1.24, 1.63, .68],
  [.56, 1.00, 1.09, 1.20, .62],
];

const SPEEDSTER_BODY: readonly CoachStation[] = [
  [-2.21, .53, .65, .70, .18],
  [-1.98, .47, .76, .85, .43],
  [-1.58, .45, .86, 1.00, .62],
  [-1.25, .42, .85, .99, .71],
  [-.98, .41, .66, .74, .75],
  [-.44, .41, .66, .74, .73],
  [.07, .44, .67, .76, .71],
  [.37, .45, .89, 1.09, .67],
  [.81, .49, .88, 1.08, .60],
  [1.66, .52, .83, 1.03, .52],
  [2.08, .53, .80, .97, .42],
];

const TRUCK_HOOD: readonly CoachStation[] = [
  [1.14, .53, .98, 1.26, .71],
  [1.44, .55, .98, 1.24, .69],
  [1.96, .58, .96, 1.21, .64],
  [2.45, .60, .94, 1.18, .58],
  [2.59, .61, .92, 1.16, .54],
];

const TRUCK_CAB: readonly CoachStation[] = [
  [.18, .59, 1.26, 1.82, .76],
  [.33, .54, 1.34, 1.97, .80],
  [.58, .53, 1.38, 2.01, .81],
  [.95, .53, 1.36, 1.99, .80],
  [1.15, .57, 1.30, 1.91, .77],
  [1.30, .59, 1.19, 1.60, .73],
  [1.40, .61, 1.05, 1.28, .69],
];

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

function coachGlass(
  parts: CoachPart[],
  shell: readonly CoachStation[],
  x0: number,
  x1: number,
  a0: number,
  a1: number,
  detail: Detail,
): void {
  parts.push({
    geometry: coachPatch(shell, x0, x1, a0, a1, detail, .005, .11),
    color: RUBBER,
    finish: matte,
  });
  parts.push({
    geometry: coachPatch(shell, x0 + .024, x1 - .024, a0 + .030, a1 - .035, detail, .009, .10),
    color: GLASS,
    finish: glass,
  });
}

function sideWindows(
  parts: CoachPart[],
  shell: readonly CoachStation[],
  panes: readonly (readonly [number, number])[],
  detail: Detail,
): void {
  for (const [x0, x1] of panes) {
    coachGlass(parts, shell, x0, x1, .13, 1.04, detail);
    coachGlass(parts, shell, x0, x1, Math.PI - 1.04, Math.PI - .13, detail);
  }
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
  const parts: CoachPart[] = [
    { geometry: loftCoachwork(COUPE_BODY, detail), color: BODY, paint: true },
    { geometry: loftCoachwork(COUPE_CAB, detail), color: BODY, paint: true },
    {
      geometry: coachPatch(COUPE_CAB, -1.46, .28, .92, Math.PI - .92, detail, .004, .19),
      color: 0x212427,
      finish: matte,
    },
  ];
  addRunningGear(parts, {
    axles: [-1.42, 1.47], radius: .35, halfWidth: .93,
    front: 2.19, rear: -2.18, fenderColor: RUBBER, rimColor: 0x313741,
    wheelStyle: 'artillery',
  }, detail);
  addRadiator(parts, {
    x: 2.13, y: .85, width: .71, height: .61, bumperX: 2.23, halfWidth: .93, lampY: .91,
    rake: .055, guard: true,
  }, detail);
  sideWindows(parts, COUPE_CAB, [[-1.35, -.92], [-.84, .32]], detail);
  coachGlass(parts, COUPE_CAB, .24, .52, .42, Math.PI - .42, detail);
  coachGlass(parts, COUPE_CAB, -1.73, -1.46, .59, Math.PI - .59, detail);
  rearTrim(parts, -2.24, 1.56, .66, detail);
  spareWheel(parts, [-2.22, .92, .03], 'x', .288, detail);
  if (detail === 'high') {
    for (const side of [-1, 1]) {
      coachLine(parts, COUPE_BODY, -1.92, 1.96, side > 0 ? .12 : Math.PI - .12, CHROME, detail);
      box(parts, [.16, .025, .027], [-.70, 1.063, side * .782], CHROME, chrome);
      for (let i = 0; i < 5; i++) {
        const x = .99 + .12 * i;
        const top = coachPoint(COUPE_BODY, x, side > 0 ? .38 : Math.PI - .38, .010);
        box(parts, [.020, .10, .013], [top.x, top.y, top.z], 0x41413d);
      }
    }
  }
  return parts;
}

function buildSpeedster(detail: Detail): CoachPart[] {
  const parts: CoachPart[] = [
    { geometry: loftCoachwork(SPEEDSTER_BODY, detail), color: BODY, paint: true },
  ];
  addRunningGear(parts, {
    axles: [-1.43, 1.49], radius: .34, halfWidth: .92,
    front: 2.15, rear: -2.11, fenderColor: RUBBER, rimColor: OXBLOOD, wheelStyle: 'wire',
  }, detail);
  addRadiator(parts, {
    x: 2.10, y: .82, width: .59, height: .55, bumperX: 2.20, halfWidth: .92, lampY: .84,
    rake: .115,
  }, detail);
  // A sunken open cockpit has a leather-lined floor and two separate bucket seats.
  box(parts, [1.18, .069, 1.17], [-.44, .74, 0], 0x423326);
  for (const side of [-1, 1]) {
    box(parts, [1.28, .153, .11], [-.46, .85, side * .674], BODY, matte, true);
    const cushion: CoachStation[] = [[-.81, .77, .84, .875, .17], [-.72, .76, .84, .91, .24],
      [-.45, .76, .84, .91, .232], [-.34, .78, .84, .886, .175]];
    parts.push({ geometry: loftCoachwork(cushion, detail).translate(0, 0, side * .275), color: LEATHER, finish: matte });
    const seat = new THREE.SphereGeometry(1, detail === 'high' ? 16 : 10, detail === 'high' ? 10 : 6)
      .scale(.117, .213, .235).rotateZ(.17).translate(-.83, 1.005, side * .275);
    parts.push({ geometry: seat, color: LEATHER, finish: matte });
    if (detail === 'high') {
      box(parts, [.11, .021, .025], [-.7, .925, side * .735], CHROME, chrome);
    }
  }
  if (detail === 'high') {
    const steering = new THREE.TorusGeometry(.132, .018, 5, 14)
      .rotateY(Math.PI / 2).rotateZ(.27).translate(-.12, 1.10, -.28);
    parts.push({ geometry: steering, color: 0x644430, finish: matte });
  }
  // Low, raked screen with chrome perimeter bars.
  const screen = new THREE.BoxGeometry(.022, .267, 1.20).rotateZ(.26).translate(.217, 1.231, 0);
  parts.push({ geometry: screen, color: GLASS, finish: glass });
  box(parts, [.04, .025, 1.25], [.184, 1.357, 0], CHROME, chrome);
  box(parts, [.04, .023, 1.25], [.251, 1.10, 0], CHROME, chrome);
  for (const z of [-.60, .60]) {
    const pin = new THREE.BoxGeometry(.034, .285, .028).rotateZ(.26).translate(.217, 1.231, z);
    parts.push({ geometry: pin, color: CHROME, finish: chrome });
  }
  spareWheel(parts, [.50, .82, -.68], 'z', .291, detail);
  rearTrim(parts, -2.17, 1.17, .65, detail);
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
  const parts: CoachPart[] = [
    { geometry: loftCoachwork(TRUCK_HOOD, detail), color: BODY, paint: true },
    { geometry: loftCoachwork(TRUCK_CAB, detail), color: BODY, paint: true },
  ];
  addRunningGear(parts, {
    axles: [-1.81, 1.81], radius: .43, halfWidth: .99,
    front: 2.62, rear: -2.68, fenderColor: RUBBER, rimColor: 0x454745,
    wheelStyle: 'disc',
  }, detail);
  addRadiator(parts, {
    x: 2.57, y: 1.00, width: .82, height: .69, bumperX: 2.68, halfWidth: .99, lampY: 1.06,
    rake: .023, guard: true,
  }, detail);
  sideWindows(parts, TRUCK_CAB, [[.36, 1.11]], detail);
  coachGlass(parts, TRUCK_CAB, 1.12, 1.37, .33, Math.PI - .33, detail);
  if (detail === 'high') coachLine(parts, TRUCK_CAB, 1.12, 1.37, Math.PI / 2, CHROME, detail);

  box(parts, [2.87, .16, 1.80], [-1.25, .79, 0], PICKLED_OAK);
  for (const side of [-1, 1]) {
    box(parts, [2.86, .25, .071], [-1.25, .98, side * .892], PICKLED_OAK);
    if (open) {
      for (const height of [1.23, 1.38]) {
        box(parts, [2.83, .083, .066], [-1.25, height, side * .887], PICKLED_OAK);
      }
      for (const x of [-2.63, -1.89, -1.11, -.38, .14]) {
        box(parts, [.080, .67, .096], [x, 1.12, side * .930], TIMBER_END);
      }
    }
    if (detail === 'high') box(parts, [.15, .024, .027], [.47, 1.245, side * .823], CHROME, chrome);
  }
  box(parts, [.079, .37, 1.81], [-2.664, 1.015, 0], PICKLED_OAK);
  rearTrim(parts, -2.73, 1.68, .59, detail);
  if (open) addFreightLoad(parts, detail);
  else addCanvasCanopy(parts, detail);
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
