import * as THREE from 'three';
import {
  addBumper, addCoachWheel, addRadiator, addRunningGear, bulletLamp, coachPatch, coachPoint, coachRod,
  loftCoachwork, mergeCoachParts, type CoachPart, type CoachStation, type Detail,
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
const GLASS = 0x2d3d43, ARMORED_GLASS = 0x243036, NAVY = 0x202e43, IVORY = 0xf0e9da, CANARY = 0xeab62f;
const CARRIER = 0xf5f2eb, RUBY = 0xb41322;

interface CoachDesign {
  rear: number;
  front: number;
  halfWidth: number;
  roof: number;
  back: number;
  paint: boolean;
  color: number;
  hoodColor: number;
  fender: number;
  windows: [number, number][];
}

// The bumper extremities and crown heights also bound the existing traffic selection proxies.
const DESIGNS: Record<ClosedCoachKind, CoachDesign> = {
  policeCruiser: { rear: -2.31, front: 2.41, halfWidth: 0.994, roof: 1.90, back: -1.31,
    paint: false, color: IVORY, hoodColor: BLACK, fender: BLACK, windows: [[-1.62, -1.05], [-0.97, -0.31], [-0.23, 0.51]] },
  paddyWagon: { rear: -2.77, front: 2.61, halfWidth: 1.01, roof: 2.34, back: -2.44,
    paint: false, color: NAVY, hoodColor: NAVY, fender: NAVY, windows: [[-2.21, -1.55], [-1.35, -0.70], [-0.36, 0.58]] },
  panelVan: { rear: -2.45, front: 2.43, halfWidth: 0.98, roof: 2.105, back: -2.20,
    paint: true, color: CARRIER, hoodColor: CARRIER, fender: BLACK, windows: [[-0.26, 0.57]] },
  touringSedan: { rear: -2.41, front: 2.49, halfWidth: 0.994, roof: 1.855, back: -1.62,
    paint: true, color: CARRIER, hoodColor: CARRIER, fender: 0x332124, windows: [[-1.70, -1.20], [-1.11, -0.41], [-0.33, 0.56]] },
  armoredLimo: { rear: -2.65, front: 2.73, halfWidth: 1.024, roof: 1.885, back: -2.08,
    paint: true, color: CARRIER, hoodColor: CARRIER, fender: 0x273543, windows: [[-1.39, -0.56], [-0.47, 0.52]] },
  checkerCab: { rear: -2.27, front: 2.39, halfWidth: 0.97, roof: 1.842, back: -1.77,
    paint: false, color: CANARY, hoodColor: CANARY, fender: NAVY, windows: [[-1.79, -1.19], [-1.12, -0.42], [-0.34, 0.55]] },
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

function bonnetFor(profile: typeof PERIOD_FLEET_PROFILES[PeriodSculptVehicleKind]): CoachStation[] {
  return [
    [0.42, 0.47, 0.88, 1.33, 0.715],
    [0.82, 0.49, 0.91, 1.28, 0.696],
    [1.31, 0.52, 0.905, 1.23, 0.635],
    [profile.nose - 0.30, 0.56, 0.89, 1.18, 0.485],
    [profile.nose - 0.085, 0.59, 0.88, 1.15, 0.378],
    [profile.nose - 0.033, 0.65, 0.85, 1.101, 0.304, -0.065],
  ];
}

function buildCabin(kind: ClosedCoachKind, design: CoachDesign): CoachStation[] {
  const { rear, roof, back } = design;
  const upright = kind === 'panelVan' || kind === 'paddyWagon';
  return [
    [rear + 0.14, 0.52, 0.77, upright ? 1.57 : 0.98, upright ? 0.53 : 0.44, 0.04],
    [Math.min(rear + 0.25, back - 0.06), 0.45, 0.94, upright ? roof - 0.14 : 1.15, 0.71, 0.05],
    [back, 0.42, 1.10, roof - 0.06, 0.79, 0.03],
    [Math.max(back + 0.23, -1.44), 0.41, 1.125, roof - 0.012, 0.80],
    [-0.46, 0.41, 1.14, roof, 0.793],
    [0.26, 0.43, 1.13, roof - 0.018, 0.774, upright ? -0.043 : -0.066],
    [0.54, 0.46, 1.13, roof - 0.070, 0.749, -0.16],
    [0.70, 0.48, 1.09, 1.31, 0.709, -0.018],
    [0.83, 0.51, 0.98, 1.22, 0.69],
  ];
}

function crownInsert(
  parts: CoachPart[], shell: readonly CoachStation[], x0: number, x1: number, a0: number, a1: number,
  detail: Detail, color = PADDING,
): void {
  parts.push({
    geometry: coachPatch(shell, x0, x1, a0, a1, detail, 0.004, 0.10),
    color, finish: FINISH.matte,
  });
}

function glassPanels(parts: CoachPart[], shell: readonly CoachStation[], design: CoachDesign, kind: ClosedCoachKind, detail: Detail): void {
  for (const side of [0, Math.PI]) {
    const a = side === 0 ? 1 : -1;
    for (const [i, [x0, x1]] of design.windows.entries()) {
      const narrow = kind === 'armoredLimo';
      const barred = kind === 'paddyWagon' && i < 2;
      const low = barred ? 0.22 : narrow ? 0.21 : 0.11;
      const top = narrow ? 0.44 : barred ? 0.63 : 0.70;
      parts.push(
        { geometry: coachPatch(shell, x0 - 0.017, x1 + 0.017, side + a * (low - 0.025), side + a * (top + 0.028), detail, 0.008, 0.17),
          color: kind === 'checkerCab' ? 0xd29931 : 0x262c2e, finish: FINISH.matte },
        { geometry: coachPatch(shell, x0, x1, side + a * low, side + a * top, detail, 0.015, 0.14),
          color: narrow ? ARMORED_GLASS : GLASS, finish: FINISH.glass },
      );
      if (barred) for (let bar = 1; bar <= 5; bar++) {
        const x = THREE.MathUtils.lerp(x0, x1, bar / 6);
        shellLine(parts, shell, [[x, side + a * (low + 0.015)], [x, side + a * (top - 0.03)]], 0.011, CHROME, 'lod', 0.023);
      }
    }
    // Coachline and door handles follow the gentle waist rather than floating on a plane.
    shellLine(parts, shell, [[design.back, side - a * 0.053], [-0.74, side - a * 0.029], [0.03, side - a * 0.025], [0.55, side - a * 0.052]],
      0.009, kind === 'paddyWagon' ? IVORY : 0x908b83, detail);
    for (const x of [0.02, ...(kind === 'panelVan' || kind === 'paddyWagon' ? [] : [-0.88])]) {
      shellLine(parts, shell, [[x - 0.06, side - a * 0.18], [x + 0.04, side - a * 0.18]], 0.012, CHROME, 'lod', 0.029);
      if (detail === 'high') shellLine(parts, shell, [[x - 0.12, side], [x - 0.12, side - a * 0.29], [x - 0.08, side - a * 0.70]],
        0.006, BLACK, 'lod', 0.006, FINISH.matte);
    }
  }
  parts.push(
    { geometry: coachPatch(shell, 0.565, 0.716, 0.31, Math.PI - 0.31, detail, 0.014, 0.21), color: BLACK, finish: FINISH.matte },
    { geometry: coachPatch(shell, 0.578, 0.702, 0.35, Math.PI - 0.35, detail, 0.021, 0.18), color: GLASS, finish: FINISH.glass },
  );
  shellLine(parts, shell, [[0.566, 0.39], [0.565, 0.81], [0.567, Math.PI / 2], [0.565, 2.34], [0.566, 2.751]],
    0.021, kind === 'checkerCab' || design.paint ? BLACK : design.color, detail, 0.033, FINISH.matte);
  shellLine(parts, shell, [[0.585, Math.PI / 2], [0.698, Math.PI / 2]], 0.010, CHROME, 'lod', 0.026);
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
    const x0 = -2.01, x1 = -0.43;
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
  switch (kind) {
    case 'panelVan':
      crownInsert(parts, shell, -2.05, 0.34, 0.82, Math.PI - 0.82, detail);
      for (const angle of [0.96, 1.16, 1.36, 1.57, 1.77, 1.97, 2.17]) {
        if (detail === 'lod' && angle !== 1.57 && angle !== 0.96 && angle !== 2.17) continue;
        shellLine(parts, shell, [[-1.99, angle], [-1.55, angle], [-0.58, angle], [0.20, angle]], 0.009, 0x494742, detail, 0.012, FINISH.matte);
      }
      vanSignboards(parts, shell, detail);
      for (const z of [-0.20, 0.20]) {
        rail(parts, [new THREE.Vector3(-2.30, 1.05, z), new THREE.Vector3(-2.29, 1.30, z)], 0.014, CHROME, 'lod');
      }
      break;
    case 'touringSedan':
    case 'armoredLimo': {
      const limo = kind === 'armoredLimo';
      crownInsert(parts, shell, limo ? -1.94 : -1.48, limo ? -0.88 : 0.28, 0.84, Math.PI - 0.84, detail);
      spare(parts, 1.01, 0.83, design.halfWidth - 0.16, 1, detail);
      if (limo) {
        spare(parts, 1.01, 0.83, -design.halfWidth + 0.16, -1, detail);
        for (const [angle, side] of [[0, 1], [Math.PI, -1]]) shellLine(parts, shell,
          [[-1.97, angle + side * 0.19], [-1.84, angle + side * 0.22], [-1.74, angle + side * 0.36],
            [-1.64, angle + side * 0.50], [-1.52, angle + side * 0.53]], 0.015, CHROME, detail, 0.022);
        parts.push(cylinder(0.033, 0.098, design.front - 0.32, 1.207, 0, CHROME, detail));
      } else {
        parts.push({
          geometry: loftCoachwork([[-2.27, 0.55, 0.64, 0.77, 0.38], [-2.19, 0.53, 0.70, 0.87, 0.47],
            [-1.95, 0.52, 0.72, 0.885, 0.48], [-1.86, 0.50, 0.68, 0.83, 0.42]], detail), color: BLACK, finish: FINISH.matte,
        });
      }
      break;
    }
    case 'checkerCab': {
      parts.push({ geometry: coachPatch(shell, -1.97, 0.43, 0.76, Math.PI - 0.76, detail, 0.017, 0.105), color: NAVY });
      for (const [angle, side] of [[0, 1], [Math.PI, -1]]) {
        const cells = 35, start = -1.89, end = 0.68;
        parts.push({ geometry: coachPatch(shell, start, end, angle, angle - side * 0.081, detail, 0.013), color: IVORY });
        for (let i = 0; i < cells; i++) {
          const x0 = THREE.MathUtils.lerp(start, end, i / cells), x1 = THREE.MathUtils.lerp(start, end, (i + 1) / cells);
          const row = i % 2;
          const points = [[x0, angle - side * 0.04 * row], [x1, angle - side * 0.04 * row],
            [x1, angle - side * 0.04 * (row + 1)], [x0, angle - side * 0.04 * (row + 1)]]
            .map(([x, a]) => coachPoint(shell, x, a, 0.017));
          const geometry = new THREE.BufferGeometry().setFromPoints([points[0], points[1], points[2], points[3]]);
          geometry.setIndex(side < 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]);
          geometry.computeVertexNormals();
          parts.push({ geometry, color: BLACK, finish: FINISH.matte });
        }
      }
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
      mount.position.set(-2.075, 0.84, 0);
      mount.updateMatrix();
      for (const part of wheel) parts.push({ ...part, geometry: part.geometry.applyMatrix4(mount.matrix) });
      break;
    }
    case 'paddyWagon': {
      parts.push({
        geometry: loftCoachwork([[-1.63, 2.20, 2.32, 2.349, 0.37], [-1.52, 2.18, 2.33, 2.365, 0.45],
          [-0.57, 2.18, 2.33, 2.365, 0.45], [-0.46, 2.19, 2.31, 2.348, 0.37]], detail), color: NAVY,
      });
      for (const [angle, side] of [[0, 1], [Math.PI, -1]]) parts.push({
        geometry: coachPatch(shell, -2.27, -0.40, angle + side * 0.025, angle - side * 0.18, detail, 0.012), color: IVORY,
      });
      for (const z of [-0.56, 0.56]) beacon(parts, 0.18, 2.40, z, 2.472, detail);
      const bell = new THREE.LatheGeometry([new THREE.Vector2(0.08, 0), new THREE.Vector2(0.059, 0.033),
        new THREE.Vector2(0.032, 0.11), new THREE.Vector2(0.004, 0.13)], 12).translate(0.84, 1.045, 0.73);
      parts.push({ geometry: bell, color: BRASS, finish: FINISH.chrome });
      break;
    }
    case 'policeCruiser':
      beacon(parts, 0.08, 2.02, 0, 2.085, detail);
      for (const [angle, side] of [[0, 1], [Math.PI, -1]]) crest(parts, shell, 0.15, angle - side * 0.35, side, detail);
      parts.push(...bulletLamp(0.68, 1.46, 0.63, 0.075, CHROME, detail), ...bulletLamp(1.24, 0.99, -0.74, 0.10, CHROME, detail));
      break;
  }
}

function buildClosedCoach(kind: ClosedCoachKind, detail: Detail): THREE.BufferGeometry {
  const design = DESIGNS[kind], profile = PERIOD_FLEET_PROFILES[kind];
  const shell = buildCabin(kind, design), bonnet = bonnetFor(profile);
  const parts: CoachPart[] = [
    { geometry: loftCoachwork(shell, detail), color: design.color, paint: design.paint },
    { geometry: loftCoachwork(bonnet, detail), color: design.hoodColor, paint: design.paint },
  ];
  const whitewall = kind === 'touringSedan' || kind === 'armoredLimo';
  const bumperInset = detail === 'high' ? 0.052 : 0.028;
  const rearAxle = design.rear + (kind === 'armoredLimo' || kind === 'paddyWagon' ? 0.97 : 0.86);
  addRunningGear(parts, {
    axles: [rearAxle, profile.nose - 0.56], radius: kind === 'paddyWagon' ? 0.393 : 0.36,
    halfWidth: design.halfWidth, rear: design.rear + 0.045, front: design.front - 0.055,
    fenderColor: design.fender, rimColor: kind === 'checkerCab' ? 0xd59b2b : design.fender, whitewall,
    wheelStyle: whitewall ? 'wire' : 'artillery',
  }, detail);
  addRadiator(parts, { x: profile.nose + 0.019, y: 0.887, width: 0.67, height: 0.68,
    bumperX: design.front - bumperInset, halfWidth: design.halfWidth, lampY: profile.lampY, rake: 0.17 }, detail);
  addBumper(parts, design.rear + bumperInset, design.halfWidth * 0.88, detail, true);
  for (const side of [-1, 1]) parts.push(...bulletLamp(design.rear + 0.19, 0.70, side * 0.62, 0.045, CHROME, 'lod', -1));
  glassPanels(parts, shell, design, kind, detail);
  decorateCabin(parts, shell, kind, design, detail);
  if (detail === 'high') {
    for (const [angle, side] of [[0, 1], [Math.PI, -1]]) {
      shellLine(parts, bonnet, [[0.81, angle + side * 0.19], [1.34, angle + side * 0.20],
        [profile.nose - 0.24, angle + side * 0.27]], 0.009, CHROME, detail);
      for (let n = 0; n < 11; n++) {
        const x = 1.02 + n * 0.063;
        shellLine(parts, bonnet, [[x, angle - side * 0.25], [x + 0.035, angle - side * 0.034]], 0.008, BLACK, 'lod', 0.009, FINISH.matte);
      }
    }
  }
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
