import * as THREE from 'three';
import {
  addBonnetTrim, addBumper, addCoachWheel, addCoachWindow, addDoorHardware, addRadiator, addRakedWindshield, addRearDoor,
  addRunningGear, bonnetFirewallX, bulletLamp, coachPatch, coachPoint, coachRod, coachRoofInsert, sideWindowPair, SMOKED_GLASS,
  loftCoachwork, mergeCoachParts, rearPanel, type CoachPart, type CoachStation, type Detail, type WindowOpening,
} from './sculptCoachwork';
import { buildCoreFleet } from './sculptCoreFleet';
import { buildSpecialtyFleet } from './sculptSpecialtyFleet';
import { VEHICLE_TRIM_FINISH as FINISH } from './vehiclePaint';

export const PERIOD_SCULPT_VEHICLE_KINDS = [
  'policeCruiser', 'paddyWagon', 'panelVan', 'touringSedan', 'armoredLimo', 'checkerCab',
] as const;
type ClosedCoachKind = typeof PERIOD_SCULPT_VEHICLE_KINDS[number];
export const ALL_PERIOD_ROAD_VEHICLES = [
  ...PERIOD_SCULPT_VEHICLE_KINDS, 'coupe', 'speedster', 'truck', 'openStakeTruck', 'hearse', 'ambulance', 'armoredBankTruck',
] as const;
export type PeriodSculptVehicleKind = typeof ALL_PERIOD_ROAD_VEHICLES[number];

export const PERIOD_FLEET_PROFILES: Record<
  PeriodSculptVehicleKind,
  { length: number; width: number; height: number; nose: number; lampY: number; beaconX?: number; beaconY?: number }
> = {
  coupe: { length: 4.64, width: 1.86, height: 1.92, nose: 2.15, lampY: 0.91 },
  speedster: { length: 4.54, width: 1.84, height: 1.42, nose: 2.10, lampY: 0.84 },
  truck: { length: 5.54, width: 1.98, height: 2.43, nose: 2.61, lampY: 1.06 },
  openStakeTruck: { length: 5.54, width: 1.98, height: 2.43, nose: 2.61, lampY: 1.06 },
  hearse: { length: 5.54, width: 1.98, height: 2.43, nose: 2.61, lampY: 1.06 },
  ambulance: { length: 5.34, width: 1.94, height: 2.32, nose: 2.50, lampY: 1.02, beaconX: 0.05, beaconY: 2.23 },
  armoredBankTruck: { length: 5.62, width: 2.04, height: 2.42, nose: 2.66, lampY: 1.05 },
  policeCruiser: {
    length: 4.88,
    width: 1.90,
    height: 1.90,
    nose: 2.26,
    lampY: 0.92,
    beaconX: 0.08,
    beaconY: 2.02,
  },
  paddyWagon: {
    length: 5.36,
    width: 1.96,
    height: 2.34,
    nose: 2.48,
    lampY: 1.00,
    beaconX: 0.18,
    beaconY: 2.40,
  },
  panelVan: {
    length: 4.92,
    width: 1.90,
    height: 2.12,
    nose: 2.28,
    lampY: 0.95,
  },
  touringSedan: {
    length: 5.02,
    width: 1.90,
    height: 1.88,
    nose: 2.34,
    lampY: 0.92,
  },
  armoredLimo: {
    length: 5.48,
    width: 1.96,
    height: 1.92,
    nose: 2.58,
    lampY: 0.94,
  },
  checkerCab: {
    length: 4.86,
    width: 1.88,
    height: 1.94,
    nose: 2.24,
    lampY: 0.92,
  },
};

const CHROME = 0xc8c3b7, BRASS = 0xcea253, BLACK = 0x181a20, PADDING = 0x303039;
const ARMORED_GLASS = 0x111920, NAVY = 0x202e43, IVORY = 0xf0e9da, CANARY = 0xeab62f;
const CARRIER = 0xf5f2eb, RUBY = 0xb41322;

interface CoachDesign {
  rear: number;
  front: number;
  halfWidth: number;
  roof: number;
  back: number;
  hoodFraction: number;
  paint: boolean;
  color: number;
  hoodColor: number;
  fender: number;
  windows: [number, number][];
}

// The bumper extremities and crown heights also bound the existing traffic selection proxies.
const DESIGNS: Record<ClosedCoachKind, CoachDesign> = {
  policeCruiser: { rear: -2.31, front: 2.41, halfWidth: 0.994, roof: 1.90, back: -1.38, hoodFraction: .267,
    paint: false, color: IVORY, hoodColor: BLACK, fender: BLACK, windows: [[-1.34, -.77], [-.68, .10], [.19, 1.02]] },
  paddyWagon: { rear: -2.77, front: 2.61, halfWidth: 1.01, roof: 2.34, back: -2.44, hoodFraction: .223,
    paint: false, color: NAVY, hoodColor: NAVY, fender: NAVY, windows: [[-2.21, -1.44], [-1.22, -.44], [.15, 1.26]] },
  panelVan: { rear: -2.45, front: 2.43, halfWidth: 0.98, roof: 2.105, back: -2.20, hoodFraction: .222,
    paint: true, color: CARRIER, hoodColor: CARRIER, fender: BLACK, windows: [[.18, 1.20]] },
  touringSedan: { rear: -2.41, front: 2.49, halfWidth: 0.994, roof: 1.855, back: -1.76, hoodFraction: .277,
    paint: true, color: CARRIER, hoodColor: CARRIER, fender: 0x332124, windows: [[-1.58, -.85], [-.76, .08], [.17, .972]] },
  armoredLimo: { rear: -2.65, front: 2.73, halfWidth: 1.024, roof: 1.885, back: -2.08, hoodFraction: .265,
    paint: true, color: CARRIER, hoodColor: CARRIER, fender: 0x273543, windows: [[-1.38, -.68], [-.59, .24], [.33, 1.17]] },
  checkerCab: { rear: -2.27, front: 2.39, halfWidth: 0.97, roof: 1.842, back: -1.64, hoodFraction: .266,
    paint: false, color: CANARY, hoodColor: CANARY, fender: NAVY, windows: [[-1.62, -.91], [-.82, .023], [.113, .99]] },
};

function cylinder(radius: number, height: number, x: number, y: number, z: number, color: number, detail: Detail, finish = FINISH.chrome): CoachPart {
  return { geometry: new THREE.CylinderGeometry(radius, radius, height, detail === 'high' ? 14 : 8).translate(x, y, z), color, finish };
}

function rail(parts: CoachPart[], points: THREE.Vector3[], radius: number, color: number, detail: Detail, finish: CoachPart['finish'] = FINISH.chrome): void {
  parts.push({ geometry: coachRod(points, radius, detail), color, finish });
}

function shellLine(
  parts: CoachPart[], shell: readonly CoachStation[], points: [number, number][], radius: number, color: number,
  detail: Detail, offset = 0.012, finish: CoachPart['finish'] = FINISH.chrome,
): void {
  rail(parts, points.map(([x, angle]) => coachPoint(shell, x, angle, offset)), radius, color, detail, finish);
}

function bonnetFor(nose: number, firewall: number, cowl: number): CoachStation[] {
  // The broad scuttle and the narrower bonnet meet at a separate firewall seam.
  const end = nose - .103;
  return [
    [firewall - .025, .47, cowl - .29, cowl, .70, 0, .09, .076],
    [firewall + .20, .49, cowl - .30, cowl - .022, .655, 0, .09, .069],
    [(firewall + end) / 2, .51, cowl - .31, cowl - .062, .555, 0, .09, .064],
    [end - .14, .55, cowl - .32, cowl - .102, .389, 0, .08, .05],
    [end, .57, cowl - .33, cowl - .116, .322, 0, .08, .043],
  ];
}

function buildCabin(kind: ClosedCoachKind, design: CoachDesign, firewall: number): CoachStation[] {
  const { rear, roof, back } = design;
  const upright = kind === 'panelVan' || kind === 'paddyWagon';
  const belt = upright ? 1.29 : 1.22;
  const frontRoof = roof - .033;
  const rake = -(frontRoof - belt) * Math.tan(THREE.MathUtils.degToRad(upright ? 13 : 16));
  const shaped = (x: number, floor: number, waist: number, top: number, width: number, rake = 0): CoachStation =>
    [x, floor, waist, top, width, rake, .13, .075];
  // Roof-to-tail transitions follow the body style rather than sharing a fastback.
  const tail: Record<ClosedCoachKind, CoachStation[]> = {
    policeCruiser: [
      [rear + .14, .52, .84, .99, .53],
      [-1.94, .46, .935, 1.17, .67],
      [-1.65, .44, 1.10, 1.47, .755],
    ],
    touringSedan: [
      [-2.12, .51, .92, 1.19, .58],
      [-1.98, .46, 1.13, 1.48, .755],
    ],
    armoredLimo: [
      [rear + .14, .52, 1.03, 1.39, .55],
      [-2.36, .46, 1.18, 1.66, .71],
    ],
    checkerCab: [
      [rear + .14, .52, .88, 1.13, .57],
      [-1.87, .45, 1.14, 1.48, .745],
    ],
    panelVan: [
      [rear + .14, .56, belt, roof - .22, .64],
      [rear + .23, .46, belt, roof - .108, .746, .025],
    ],
    paddyWagon: [
      [rear + .14, .56, belt, roof - .24, .65],
      [rear + .235, .46, belt, roof - .11, .751, .022],
    ],
  };
  return [
    ...tail[kind],
    shaped(back, .42, belt, roof - .085, .79),
    shaped(Math.max(back + .23, -1.44), .41, belt, roof - .019, .805),
    shaped(.03, .41, belt, roof, .793),
    shaped(firewall, .46, belt, frontRoof, .722, rake),
  ];
}

function crownInsert(
  parts: CoachPart[], shell: readonly CoachStation[], x0: number, x1: number, edge: number,
  detail: Detail, color = PADDING,
): void {
  parts.push({
    geometry: coachRoofInsert(shell, x0, x1, edge, detail, .10),
    color, finish: FINISH.matte,
  });
}

function glassPanels(
  parts: CoachPart[], shell: readonly CoachStation[], design: CoachDesign, kind: ClosedCoachKind, detail: Detail,
): WindowOpening[] {
  const [firewall] = shell[shell.length - 1];
  const openings: WindowOpening[] = [];
  for (const [i, [start, end]] of design.windows.entries()) {
    const narrow = kind === 'armoredLimo';
    const barred = kind === 'paddyWagon' && i < 2;
    const top = narrow ? .475 : barred ? .61 : .72;
    const low = narrow ? .14 : barred ? .43 : .085;
    const pair = sideWindowPair(start, Math.min(end, firewall - .07), low, top);
    for (const opening of pair) {
      openings.push(opening);
      addCoachWindow(parts, shell, opening, detail, narrow ? ARMORED_GLASS : SMOKED_GLASS);
      if (!barred) continue;
      const [x0, x1, a0, a1] = opening;
      for (let bar = 1; bar <= 6; bar++) {
        const x = THREE.MathUtils.lerp(x0, x1, bar / 7);
        shellLine(parts, shell, [[x, a0], [x, a1]], .009, 0x363a3c, 'lod', -.015, FINISH.matte);
      }
    }
  }
  for (const [angle, side] of [[0, 1], [Math.PI, -1]]) {
    const waist = [design.back, -1.04, -.50, firewall - .045].filter(x => x >= design.back);
    if (kind !== 'checkerCab') shellLine(parts, shell, waist.map(x => [x, angle - side * .012]),
      .012, kind === 'paddyWagon' ? NAVY : CHROME, 'lod', .015);
    shellLine(parts, shell, [design.back + .06, -.95, -.39, firewall - .013].filter(x => x >= design.back)
      .map(x => [x, angle + side * .845]), .011, design.color, 'lod', .017, FINISH.neutral);
  }
  const backlight: Partial<Record<ClosedCoachKind, WindowOpening>> = {
    policeCruiser: [-1.88, -1.43, 1.00, Math.PI - 1.00],
    touringSedan: [-2.055, -1.81, 1.02, Math.PI - 1.02],
    armoredLimo: [-2.37, -2.105, 1.06, Math.PI - 1.06],
    checkerCab: [-1.99, -1.68, 1.05, Math.PI - 1.05],
  };
  const rearGlass = backlight[kind];
  if (rearGlass) {
    openings.push(rearGlass);
    addCoachWindow(parts, shell, rearGlass, detail);
  }
  const lastBay = design.windows[design.windows.length - 1];
  addDoorHardware(parts, shell, lastBay[0] + .12, 'lod');
  if (kind !== 'panelVan' && kind !== 'paddyWagon') {
    const rearBay = design.windows[design.windows.length - 2];
    addDoorHardware(parts, shell, rearBay[0] + .12, 'lod');
  }
  return openings;
}

function spare(parts: CoachPart[], x: number, y: number, z: number, side: number, detail: Detail): void {
  addCoachWheel(parts, x, y, z, side, 0.30, BLACK, 'wire', false, detail);
}

function beacon(parts: CoachPart[], x: number, y: number, z: number, top: number, detail: Detail): void {
  parts.push(cylinder(0.087, 0.035, x, y - 0.046, z, BRASS, detail));
  const lens = new THREE.SphereGeometry(1, detail === 'high' ? 12 : 8, detail === 'high' ? 8 : 4)
    .scale(0.057, top - y, 0.057).translate(x, y, z);
  parts.push({ geometry: lens, color: RUBY, finish: FINISH.glass });
}

function crest(
  parts: CoachPart[], shell: readonly CoachStation[], x: number, angle: number, side: number, detail: Detail,
): void {
  const pos = coachPoint(shell, x, angle, 0.023);
  const vertices: number[] = [pos.x, pos.y, pos.z + side * 0.003], triangles: number[] = [];
  for (let i = 0; i < 12; i++) {
    const a = i * Math.PI / 6;
    const r = i % 2 === 0 ? 0.139 : 0.078;
    vertices.push(pos.x + r * Math.sin(a), pos.y + r * Math.cos(a), pos.z + side * 0.002);
    const next = (i + 1) % 12 + 1;
    triangles.push(0, side > 0 ? next : i + 1, side > 0 ? i + 1 : next);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(triangles);
  geometry.computeVertexNormals();
  parts.push({ geometry, color: BRASS, finish: FINISH.chrome });
  const badge = new THREE.SphereGeometry(0.052, detail === 'high' ? 10 : 6, 5).scale(1, 1, 0.14).translate(pos.x, pos.y, pos.z + side * 0.007);
  parts.push({ geometry: badge, color: 0x9c7838, finish: FINISH.chrome });
}

function vanSignboards(parts: CoachPart[], shell: readonly CoachStation[], detail: Detail): void {
  for (const [angle, side] of [[0, 1], [Math.PI, -1]]) {
    const x0 = -2.01, x1 = -.01;
    const at = (v: number) => angle + side * v;
    parts.push(
      { geometry: coachPatch(shell, x0 - 0.017, x1 + 0.017, at(0.121), at(0.576), detail, 0.010, 0.18),
        color: 0x53442e, finish: FINISH.matte },
      { geometry: coachPatch(shell, x0, x1, at(0.137), at(0.56), detail, 0.015, 0.17),
        color: 0xe4d5ae, finish: FINISH.matte },
    );
    const frame: [number, number][] = [[x0 + 0.08, at(0.178)], [x0 + 0.32, at(0.16)], [x1 - 0.32, at(0.16)],
      [x1 - 0.08, at(0.178)], [x1 - 0.045, at(0.23)], [x1 - 0.045, at(0.475)], [x1 - 0.08, at(0.518)], [x1 - 0.32, at(0.539)],
      [x0 + 0.32, at(0.539)], [x0 + 0.08, at(0.517)], [x0 + 0.045, at(0.475)], [x0 + 0.045, at(0.23)], [x0 + 0.08, at(0.178)]];
    shellLine(parts, shell, frame, 0.006, 0x6c5a3d, 'lod', 0.022, FINISH.matte);
    const middle = (x0 + x1) / 2;
    shellLine(parts, shell, [[middle - 0.10, at(0.345)], [middle, at(0.48)], [middle + 0.10, at(0.345)],
      [middle, at(0.225)], [middle - 0.10, at(0.345)]], 0.009, 0x776241, detail, 0.025);
    for (const w of [-1, 1]) for (let feather = 0; feather < (detail === 'high' ? 3 : 2); feather++) {
      shellLine(parts, shell, [[middle + w * 0.095, at(0.34 - feather * 0.027)],
        [middle + w * 0.24, at(0.39 - feather * 0.035)],
        [middle + w * (0.41 - feather * 0.045), at(0.43 - feather * 0.027)]],
      0.006, 0x6c5a3d, 'lod', 0.024, FINISH.matte);
    }
  }
}

function decorateCabin(
  parts: CoachPart[], shell: readonly CoachStation[], kind: ClosedCoachKind, design: CoachDesign, detail: Detail,
): void {
  const [firewall] = shell[shell.length - 1];
  switch (kind) {
    case 'panelVan':
      crownInsert(parts, shell, -2.05, firewall - .27, 0.82, detail);
      for (const angle of [0.96, 1.16, 1.36, 1.57, 1.77, 1.97, 2.17]) {
        if (detail === 'lod' && angle !== 1.57 && angle !== 0.96 && angle !== 2.17) continue;
        shellLine(parts, shell, [[-1.99, angle], [-1.55, angle], [-0.31, angle], [firewall - .31, angle]], 0.009, 0x494742, detail, 0.012, FINISH.matte);
      }
      vanSignboards(parts, shell, detail);
      break;
    case 'touringSedan':
    case 'armoredLimo': {
      const limo = kind === 'armoredLimo';
      crownInsert(parts, shell, limo ? -1.94 : -1.48, limo ? -0.61 : firewall - .27, 0.98, detail);
      spare(parts, firewall + .28, .99, design.halfWidth - .16, 1, detail);
      if (limo) {
        spare(parts, firewall + .28, .99, -design.halfWidth + .16, -1, detail);
        for (const [angle, side] of [[0, 1], [Math.PI, -1]]) shellLine(parts, shell,
          [[-1.97, angle + side * 0.19], [-1.84, angle + side * 0.22], [-1.74, angle + side * 0.36],
            [-1.64, angle + side * 0.50], [-1.52, angle + side * 0.53]], 0.015, CHROME, detail, 0.022);
        parts.push(cylinder(0.033, 0.098, design.front - 0.32, 1.207, 0, CHROME, detail));
      } else {
        const caseX = -2.305;
        parts.push({
          geometry: loftCoachwork([[caseX, .60, .90, 1.145, .51, 0, .06, .050],
            [-2.235, .56, .90, 1.195, .555, 0, .06, .055],
            [-1.94, .56, .90, 1.195, .555, 0, .06, .055]], detail),
          color: 0x272527, finish: FINISH.matte,
        });
        for (const side of [-1, 1]) {
          const z = side * .331;
          rail(parts, [new THREE.Vector3(caseX - .011, .64, z), new THREE.Vector3(caseX - .016, 1.105, z),
            new THREE.Vector3(-2.23, 1.212, z), new THREE.Vector3(-2.025, 1.211, z)], .019,
          0x594a41, 'lod', FINISH.matte);
          parts.push({ geometry: rearPanel(caseX - .023, 1.07, z, .062, .046, .009, 'lod'),
            color: CHROME, finish: FINISH.chrome });
        }
      }
      break;
    }
    case 'checkerCab': {
      parts.push({ geometry: coachRoofInsert(shell, -1.60, firewall - .025, .76, detail, .105, .017), color: NAVY });
      const checkerPositions: number[] = [];
      const checkerIndices: number[] = [];
      const cells = detail === 'high' ? 40 : 20, start = -1.63, end = firewall - .025;
      for (const [angle, side] of [[0, 1], [Math.PI, -1]]) {
        parts.push({ geometry: coachPatch(shell, start, end, angle - side * .024, angle + side * .055, detail, .019), color: IVORY });
        const lower = angle - side * .024, middle = angle - side * .002, upper = angle + side * .055;
        for (let i = 0; i < cells; i++) {
          const x0 = THREE.MathUtils.lerp(start, end, i / cells), x1 = THREE.MathUtils.lerp(start, end, (i + 1) / cells);
          const a0 = i % 2 ? middle : lower, a1 = i % 2 ? upper : middle;
          const base = checkerPositions.length / 3;
          const p0 = coachPoint(shell, x0, a0, .023);
          const p1 = coachPoint(shell, x1, a0, .023);
          const p2 = coachPoint(shell, x1, a1, .023);
          const p3 = coachPoint(shell, x0, a1, .023);
          checkerPositions.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, p2.x, p2.y, p2.z, p3.x, p3.y, p3.z);
          if (side > 0) checkerIndices.push(base, base + 1, base + 2, base, base + 2, base + 3);
          else checkerIndices.push(base, base + 2, base + 1, base, base + 3, base + 2);
        }
      }
      const checkerGeo = new THREE.BufferGeometry();
      checkerGeo.setAttribute('position', new THREE.Float32BufferAttribute(checkerPositions, 3));
      checkerGeo.setIndex(checkerIndices);
      checkerGeo.computeVertexNormals();
      parts.push({ geometry: checkerGeo, color: BLACK, finish: FINISH.matte });
      // Exact anchor shared with the illuminated insert in sceneVehicles.
      parts.push(
        { geometry: new THREE.BoxGeometry(0.24, 0.12, 0.56).translate(0.28, 1.89, 0), color: BLACK },
        { geometry: new THREE.BoxGeometry(0.25, 0.080, 0.478).translate(0.28, 1.89, 0),
          color: 0xc29744, finish: FINISH.glass },
      );
      const mount = new THREE.Group();
      const wheel: CoachPart[] = [];
      addCoachWheel(wheel, 0, 0, 0, 1, 0.29, CANARY, 'artillery', false, detail);
      mount.rotation.y = -Math.PI / 2;
      mount.position.set(-2.16, .83, 0);
      mount.rotation.x = .13;
      mount.updateMatrix();
      for (const part of wheel) parts.push({ ...part, geometry: part.geometry.applyMatrix4(mount.matrix) });
      break;
    }
    case 'paddyWagon': {
      parts.push({
        geometry: loftCoachwork([[-1.63, 2.20, 2.32, 2.349, 0.37], [-1.52, 2.18, 2.33, 2.365, 0.45],
          [-0.27, 2.18, 2.33, 2.365, 0.45], [-0.16, 2.19, 2.31, 2.348, 0.37]], detail), color: NAVY,
      });
      for (const [angle, side] of [[0, 1], [Math.PI, -1]]) parts.push({
        geometry: coachPatch(shell, -2.27, .03, angle - side * .065, angle - side * .156, detail, .013), color: IVORY,
      });
      for (const z of [-0.56, 0.56]) beacon(parts, 0.18, 2.40, z, 2.472, detail);
      const bell = new THREE.LatheGeometry([new THREE.Vector2(0.08, 0), new THREE.Vector2(0.059, 0.033),
        new THREE.Vector2(0.032, 0.11), new THREE.Vector2(0.004, 0.13)], 12).translate(firewall + .085, 1.045, .73);
      parts.push({ geometry: bell, color: BRASS, finish: FINISH.chrome });
      break;
    }
    case 'policeCruiser':
      beacon(parts, 0.08, 2.02, 0, 2.085, detail);
      for (const [angle, side] of [[0, 1], [Math.PI, -1]]) crest(parts, shell, .66, angle - side * 0.35, side, detail);
      parts.push(...bulletLamp(firewall + .075, 1.46, 0.63, 0.075, CHROME, detail), ...bulletLamp(1.24, 0.99, -0.74, 0.10, CHROME, detail));
      break;
  }
}

function buildClosedCoach(kind: ClosedCoachKind, detail: Detail): THREE.BufferGeometry {
  const design = DESIGNS[kind], profile = PERIOD_FLEET_PROFILES[kind];
  const firewall = bonnetFirewallX(profile.nose + .045, design.rear + .14, design.hoodFraction);
  const shell = buildCabin(kind, design, firewall);
  const [, , belt] = shell[shell.length - 1];
  const bonnet = bonnetFor(profile.nose, firewall, belt + .046);
  const parts: CoachPart[] = [];
  const openings = glassPanels(parts, shell, design, kind, detail);
  parts.push(
    { geometry: loftCoachwork(shell, detail, openings, true), color: design.color, paint: design.paint },
    { geometry: loftCoachwork(bonnet, detail), color: design.hoodColor, paint: design.paint },
  );
  addRakedWindshield(parts, shell, detail, design.color, design.paint, kind === 'checkerCab' ? NAVY : design.color);
  addBonnetTrim(parts, bonnet, detail);
  const whitewall = kind === 'touringSedan' || kind === 'armoredLimo';
  const bumperInset = detail === 'high' ? 0.052 : 0.028;
  const rearAxle = design.rear + (kind === 'armoredLimo' || kind === 'paddyWagon' ? 0.97 : 0.86);
  addRunningGear(parts, {
    axles: [rearAxle, profile.nose - 0.56], radius: kind === 'paddyWagon' ? 0.393 : 0.36,
    halfWidth: design.halfWidth, rear: design.rear + 0.045, front: design.front - 0.055, frontFenderTuck: .07,
    fenderColor: design.fender, rimColor: kind === 'checkerCab' ? 0xd59b2b : design.fender, whitewall,
    wheelStyle: whitewall ? 'wire' : 'artillery',
  }, detail);
  addRadiator(parts, { x: profile.nose - .055, y: belt - .314, width: .69, height: .68,
    bumperX: design.front - bumperInset, halfWidth: design.halfWidth, lampY: profile.lampY, rake: 0.17 }, detail);
  addBumper(parts, design.rear + bumperInset, design.halfWidth * 0.88, detail, true);
  const [tailX, , , tailRoof, tailWidth] = shell[0];
  for (const side of [-1, 1]) {
    const lamps = bulletLamp(tailX - .015, .75, side * tailWidth * .84, .046, CHROME, 'lod', -1);
    lamps[1].color = RUBY;
    parts.push(...lamps);
  }
  if (kind === 'panelVan' || kind === 'paddyWagon') {
    addRearDoor(parts, { x: tailX, width: 1.04, bottom: .69, top: tailRoof - .16, split: true,
      glass: kind === 'paddyWagon' ? SMOKED_GLASS : undefined, seam: kind === 'panelVan' ? 0x534f47 : 0x101923 }, detail);
  } else if (kind !== 'touringSedan' && kind !== 'checkerCab') {
    parts.push({ geometry: rearPanel(tailX - .012, .806, 0, .37, .148, .021, detail),
      color: 0x302b29, finish: FINISH.matte });
  }
  decorateCabin(parts, shell, kind, design, detail);
  const geometry = mergeCoachParts(parts);
  // Keep the established bumper and roof clearances when simplifying the curved parts.
  const { min, max } = geometry.boundingBox!;
  const envelopeHeight = kind === 'policeCruiser' ? 2.085 : kind === 'paddyWagon' ? 2.472 : kind === 'checkerCab' ? 1.95 : design.roof;
  const stretch = (design.front - design.rear) / (max.x - min.x);
  const shift = design.rear - min.x * stretch;
  geometry.scale(stretch, envelopeHeight / max.y, 1);
  geometry.translate(shift, 0, 0);
  return geometry;
}

export function sculptPeriodVehicleGeometry(kind: PeriodSculptVehicleKind, detail: Detail = 'high'): THREE.BufferGeometry {
  switch (kind) {
    case 'coupe': case 'speedster': case 'truck': case 'openStakeTruck':
      return mergeCoachParts(buildCoreFleet(kind, detail));
    case 'hearse': case 'ambulance': case 'armoredBankTruck':
      return mergeCoachParts(buildSpecialtyFleet(kind, detail));
    default:
      return buildClosedCoach(kind, detail);
  }
}
