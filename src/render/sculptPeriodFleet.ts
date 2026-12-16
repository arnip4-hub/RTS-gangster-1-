import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

export type PeriodSculptVehicleKind =
  | 'policeCruiser'
  | 'paddyWagon'
  | 'panelVan'
  | 'touringSedan'
  | 'armoredLimo'
  | 'checkerCab';

export const PERIOD_SCULPT_VEHICLE_KINDS: readonly PeriodSculptVehicleKind[] = [
  'policeCruiser',
  'paddyWagon',
  'panelVan',
  'touringSedan',
  'armoredLimo',
  'checkerCab',
] as const;

export const PERIOD_FLEET_PROFILES: Record<
  PeriodSculptVehicleKind,
  { length: number; width: number; height: number; nose: number; lampY: number; beaconX?: number; beaconY?: number }
> = {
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

interface FleetPart {
  geometry: THREE.BufferGeometry;
  color: number;
  paint?: boolean;
}

const TYRE_BLACK = 0x181a1d;
const GLOSS_BLACK = 0x16181c;
const ROOF_LEATHER = 0x202328;
const CHROME = 0xc5c2b8;
const BRASS_GOLD = 0xd8ae48;
const GLASS = 0x4f6873;
const ARMORED_GLASS = 0x3f545e;
const PAINT_CARRIER = 0xf4f0e8;
const POLICE_IVORY = 0xeee8d8;
const WAGON_NAVY = 0x1d2b3f;
const SIGNBOARD_CREAM = 0xe8dec3;
const TAXI_CANARY = 0xe0a526;
const CHECKER_WHITE = 0xf4efe2;
const RUBY_LENS = 0xb81722;
const HEADLAMP_LENS = 0xf5e8bc;
const IRON_BAR = 0x3b4046;

function pBox(
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  color: number,
  paint = false,
  radius = 0.024,
): FleetPart {
  const geometry = new RoundedBoxGeometry(w, h, d, 1, Math.min(radius, w / 3, h / 3, d / 3));
  geometry.translate(x, y, z);
  return { geometry, color, paint };
}

function pCylinder(
  radiusTop: number,
  radiusBottom: number,
  height: number,
  x: number,
  y: number,
  z: number,
  color: number,
  axis: 'x' | 'y' | 'z' = 'y',
  radialSegments = 14,
  paint = false,
): FleetPart {
  const geometry = new THREE.CylinderGeometry(radiusTop, radiusBottom, height, radialSegments);
  if (axis === 'z') geometry.rotateX(Math.PI / 2);
  if (axis === 'x') geometry.rotateZ(Math.PI / 2);
  geometry.translate(x, y, z);
  return { geometry, color, paint };
}

function mergeFleetParts(parts: FleetPart[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const tint: number[] = [];
  const bodyPaint: number[] = [];

  for (const part of parts) {
    const geo = part.geometry.index ? part.geometry.toNonIndexed() : part.geometry;
    const pos = geo.getAttribute('position');
    const normal = geo.getAttribute('normal');
    const color = new THREE.Color(part.color);
    const paintFlag = part.paint ? 1 : 0;
    for (let i = 0; i < pos.count; i++) {
      const nx = normal.getX(i);
      const ny = normal.getY(i);
      const nz = normal.getZ(i);
      const nLen = Math.hypot(nx, ny, nz) || 1;
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      normals.push(nx / nLen, ny / nLen, nz / nLen);
      colors.push(color.r, color.g, color.b);
      tint.push(paintFlag);
      bodyPaint.push(paintFlag);
    }
    if (geo !== part.geometry) geo.dispose();
    part.geometry.dispose();
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('aTint', new THREE.Float32BufferAttribute(tint, 1));
  geometry.setAttribute('aBodyPaint', new THREE.Float32BufferAttribute(bodyPaint, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  const minY = geometry.boundingBox?.min.y ?? 0;
  if (Math.abs(minY) > 1e-6) {
    geometry.translate(0, -minY, 0);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  }
  return geometry;
}

function addRunningGear(
  parts: FleetPart[],
  axles: readonly [number, number],
  halfTrack: number,
  wheelRadius: number,
  high: boolean,
  opts: {
    rimColor?: number;
    paintRim?: boolean;
    fenderColor?: number;
    paintFender?: boolean;
    chromeTrim?: boolean;
    chassisLength: number;
    boardLength: number;
  },
): void {
  const seg = high ? 16 : 8;
  const rimColor = opts.rimColor ?? 0x35393e;
  const fenderColor = opts.fenderColor ?? GLOSS_BLACK;
  for (const ax of axles) {
    for (const side of [-1, 1]) {
      const z = side * halfTrack;
      parts.push(pCylinder(wheelRadius, wheelRadius, 0.175, ax, wheelRadius, z, TYRE_BLACK, 'z', seg));
      parts.push(
        pCylinder(wheelRadius * 0.62, wheelRadius * 0.62, 0.19, ax, wheelRadius, z, rimColor, 'z', seg, !!opts.paintRim),
      );
      parts.push(pCylinder(wheelRadius * 0.24, wheelRadius * 0.24, 0.21, ax, wheelRadius, z, CHROME, 'z', seg));
      const fender = new THREE.TorusGeometry(
        wheelRadius + 0.075,
        0.07,
        high ? 6 : 4,
        high ? 18 : 10,
        Math.PI,
      );
      fender.translate(ax, wheelRadius + 0.025, z);
      parts.push({ geometry: fender, color: fenderColor, paint: !!opts.paintFender });
    }
  }
  parts.push(pBox(opts.chassisLength, 0.15, 1.34, -0.02, 0.40, 0, GLOSS_BLACK));
  for (const side of [-1, 1]) {
    parts.push(pBox(opts.boardLength, 0.065, 0.30, 0.0, 0.34, side * (halfTrack - 0.02), fenderColor, !!opts.paintFender));
    if (opts.chromeTrim) {
      parts.push(pBox(opts.boardLength + 0.02, 0.028, 0.028, 0.0, 0.36, side * (halfTrack + 0.13), CHROME, false, 0.005));
    }
  }
}

function addClassicFrontEnd(
  parts: FleetPart[],
  noseX: number,
  hoodCenterX: number,
  hoodLen: number,
  hoodY: number,
  hoodH: number,
  hoodW: number,
  lampY: number,
  bumperW: number,
  high: boolean,
  opts: {
    hoodColor: number;
    paintHood: boolean;
    vGrille?: boolean;
    bumperGuards?: boolean;
    hoodOrnament?: boolean;
  },
): void {
  const seg = high ? 14 : 8;
  parts.push(pBox(hoodLen, hoodH, hoodW, hoodCenterX, hoodY, 0, opts.hoodColor, opts.paintHood, 0.055));
  if (high) {
    const louverCount = 7;
    for (const side of [-1, 1]) {
      for (let i = 0; i < louverCount; i++) {
        const lx = hoodCenterX - hoodLen * 0.34 + (i / (louverCount - 1)) * hoodLen * 0.68;
        parts.push(pBox(0.018, hoodH * 0.46, 0.016, lx, hoodY - 0.01, side * (hoodW * 0.5 + 0.004), 0x383a3f, false, 0.003));
      }
    }
  }
  // Chrome radiator shell & slats
  if (opts.vGrille) {
    for (const side of [-1, 1]) {
      const halfShell = new RoundedBoxGeometry(0.11, hoodH + 0.08, hoodW * 0.48, 1, 0.02);
      halfShell.rotateY(side * -0.18);
      halfShell.translate(noseX - 0.03, hoodY + 0.01, side * (hoodW * 0.21));
      parts.push({ geometry: halfShell, color: CHROME });
    }
    parts.push(pBox(0.05, hoodH + 0.10, 0.05, noseX + 0.02, hoodY + 0.01, 0, CHROME, false, 0.01));
  } else {
    parts.push(pBox(0.10, hoodH + 0.07, hoodW - 0.08, noseX, hoodY + 0.01, 0, CHROME, false, 0.024));
    parts.push(pBox(0.106, hoodH - 0.05, hoodW - 0.22, noseX + 0.006, hoodY + 0.01, 0, GLOSS_BLACK, false, 0.008));
    const slats = high ? 6 : 3;
    for (let i = 0; i < slats; i++) {
      const sz = ((i / (slats - 1)) - 0.5) * (hoodW - 0.34);
      parts.push(pBox(0.016, hoodH - 0.08, 0.016, noseX + 0.06, hoodY + 0.01, sz, CHROME, false, 0.003));
    }
  }
  if (opts.hoodOrnament) {
    parts.push(pCylinder(0.032, 0.04, 0.08, noseX - 0.01, hoodY + hoodH * 0.5 + 0.07, 0, CHROME, 'y', 8));
    if (high) {
      parts.push(pBox(0.13, 0.026, 0.024, noseX + 0.02, hoodY + hoodH * 0.5 + 0.11, 0, CHROME, false, 0.004));
    }
  }
  // Twin chrome headlamps + tie bar
  parts.push(pBox(0.03, 0.028, bumperW * 0.78, noseX - 0.02, lampY - 0.08, 0, CHROME, false, 0.005));
  for (const side of [-1, 1]) {
    const lz = side * (hoodW * 0.5 + 0.11);
    parts.push(pCylinder(0.13, 0.11, 0.16, noseX - 0.02, lampY, lz, CHROME, 'x', seg));
    parts.push(pCylinder(0.105, 0.105, 0.02, noseX + 0.065, lampY, lz, HEADLAMP_LENS, 'x', seg));
  }
  // Front chrome bumper
  parts.push(pBox(0.10, 0.085, bumperW, noseX + 0.16, 0.41, 0, CHROME, false, 0.016));
  if (opts.bumperGuards) {
    for (const side of [-1, 1]) {
      parts.push(pBox(0.12, 0.22, 0.065, noseX + 0.17, 0.43, side * 0.46, CHROME, false, 0.012));
    }
  }
}

function addSixWindowDoors(
  parts: FleetPart[],
  cabinCenterX: number,
  cabinLen: number,
  cabinW: number,
  windowY: number,
  windowH: number,
  pillarColor: number,
  paintPillars: boolean,
  glassColor: number,
  high: boolean,
  thickFrames = false,
): void {
  const paneGap = thickFrames ? 0.11 : 0.075;
  const paneLen = (cabinLen - 0.26 - paneGap * 2) / 3;
  const x0 = cabinCenterX + (paneLen + paneGap);
  const x1 = cabinCenterX;
  const x2 = cabinCenterX - (paneLen + paneGap);
  for (const side of [-1, 1]) {
    const gz = side * (cabinW * 0.5 + 0.008);
    for (const px of [x0, x1, x2]) {
      parts.push(pBox(paneLen, windowH, 0.024, px, windowY, gz, glassColor, false, 0.008));
      if (thickFrames && high) {
        parts.push(pBox(paneLen + 0.03, 0.032, 0.038, px, windowY + windowH * 0.5, side * (cabinW * 0.5 + 0.015), CHROME, false, 0.004));
        parts.push(pBox(paneLen + 0.03, 0.032, 0.038, px, windowY - windowH * 0.5, side * (cabinW * 0.5 + 0.015), CHROME, false, 0.004));
      }
    }
    // B and C vertical pillars
    for (const pillarX of [cabinCenterX + (paneLen + paneGap) * 0.5, cabinCenterX - (paneLen + paneGap) * 0.5]) {
      parts.push(
        pBox(
          thickFrames ? 0.095 : 0.065,
          windowH + 0.06,
          0.038,
          pillarX,
          windowY,
          side * (cabinW * 0.5 + 0.014),
          pillarColor,
          paintPillars,
          0.008,
        ),
      );
    }
    if (high) {
      // Chrome door handles on front and rear doors
      for (const hx of [x0 - paneLen * 0.25, x1 - paneLen * 0.25]) {
        parts.push(pBox(0.14, 0.026, 0.042, hx, windowY - windowH * 0.5 - 0.14, side * (cabinW * 0.5 + 0.024), CHROME, false, 0.005));
      }
    }
  }
}

function buildPoliceCruiser(high: boolean): THREE.BufferGeometry {
  const parts: FleetPart[] = [];
  const seg = high ? 14 : 8;
  addRunningGear(parts, [-1.54, 1.56], 0.85, 0.37, high, {
    rimColor: GLOSS_BLACK,
    fenderColor: GLOSS_BLACK,
    chromeTrim: true,
    chassisLength: 4.50,
    boardLength: 2.26,
  });

  // High-contrast gloss black hood & rear trunk, paired with crisp ivory-white 4-door cabin & white roof!
  addClassicFrontEnd(parts, 2.20, 1.44, 1.42, 0.96, 0.54, 1.30, 0.92, 1.78, high, {
    hoodColor: GLOSS_BLACK,
    paintHood: false,
  });

  // Ivory-white 4-door cabin lower & upper body + ivory-white roof crown
  parts.push(pBox(2.26, 0.56, 1.50, -0.38, 0.82, 0, POLICE_IVORY, false, 0.05));
  parts.push(pBox(2.14, 0.64, 1.44, -0.40, 1.40, 0, POLICE_IVORY, false, 0.045));
  parts.push(pBox(2.20, 0.15, 1.50, -0.40, 1.78, 0, POLICE_IVORY, false, 0.05));
  // Exterior sun visor in gloss black
  parts.push(pBox(0.24, 0.05, 1.46, 0.72, 1.72, 0, GLOSS_BLACK, false, 0.01));
  // Windscreen & rear window
  parts.push(pBox(0.036, 0.44, 1.24, 0.68, 1.46, 0, GLASS, false, 0.008));
  parts.push(pBox(0.036, 0.36, 1.12, -1.48, 1.46, 0, GLASS, false, 0.008));

  addSixWindowDoors(parts, -0.40, 2.10, 1.44, 1.45, 0.42, POLICE_IVORY, false, GLASS, high);

  // Black rear trunk & chrome rear bumper
  parts.push(pBox(0.56, 0.58, 1.36, -1.78, 0.84, 0, GLOSS_BLACK, false, 0.05));
  parts.push(pBox(0.10, 0.085, 1.76, -2.26, 0.41, 0, CHROME, false, 0.016));

  // Running-board spare tire on driver flank
  parts.push(pCylinder(0.33, 0.33, 0.16, 0.88, 0.72, -0.84, TYRE_BLACK, 'z', seg));
  parts.push(pCylinder(0.16, 0.16, 0.175, 0.88, 0.72, -0.84, CHROME, 'z', seg));

  // Raised ruby roof beacon turret (`beaconX = 0.08, beaconY = 2.02`)
  parts.push(pCylinder(0.075, 0.095, 0.10, 0.08, 1.90, 0, CHROME, 'y', 10));
  const beaconDome = new THREE.SphereGeometry(0.085, high ? 12 : 8, high ? 10 : 6);
  beaconDome.translate(0.08, 2.00, 0);
  parts.push({ geometry: beaconDome, color: RUBY_LENS });

  if (high) {
    // Left-fender chrome mechanical coaster siren horn
    parts.push(pCylinder(0.055, 0.085, 0.24, 1.86, 0.84, -0.66, CHROME, 'x', 12));
    parts.push(pCylinder(0.095, 0.055, 0.10, 2.01, 0.84, -0.66, CHROME, 'x', 12));
    // Driver A-pillar chrome searchlight
    parts.push(pCylinder(0.075, 0.055, 0.13, 0.62, 1.48, -0.78, CHROME, 'x', 10));
    parts.push(pCylinder(0.062, 0.062, 0.02, 0.69, 1.48, -0.78, HEADLAMP_LENS, 'x', 10));
    // Gold 5-point star / shield door emblems on both front ivory doors
    for (const side of [-1, 1]) {
      const shield = new THREE.CylinderGeometry(0.13, 0.13, 0.024, 5);
      shield.rotateX(Math.PI / 2);
      shield.rotateZ(Math.PI / 10);
      shield.translate(0.12, 0.96, side * 0.76);
      parts.push({ geometry: shield, color: BRASS_GOLD });
    }
  } else {
    for (const side of [-1, 1]) {
      parts.push(pBox(0.22, 0.20, 0.022, 0.12, 0.96, side * 0.76, BRASS_GOLD, false, 0.01));
    }
  }

  return mergeFleetParts(parts);
}

function buildPaddyWagon(high: boolean): THREE.BufferGeometry {
  const parts: FleetPart[] = [];
  const seg = high ? 14 : 8;
  addRunningGear(parts, [-1.76, 1.78], 0.88, 0.41, high, {
    rimColor: GLOSS_BLACK,
    fenderColor: GLOSS_BLACK,
    chromeTrim: false,
    chassisLength: 5.02,
    boardLength: 2.34,
  });

  // Front hood & radiator in deep midnight-navy / black
  addClassicFrontEnd(parts, 2.40, 1.78, 1.18, 1.00, 0.60, 1.38, 1.00, 1.84, high, {
    hoodColor: WAGON_NAVY,
    paintHood: false,
  });

  // Enclosed police cab + sun visor
  parts.push(pBox(1.06, 1.18, 1.58, 0.70, 1.24, 0, WAGON_NAVY, false, 0.04));
  parts.push(pBox(1.12, 0.14, 1.66, 0.68, 1.88, 0, GLOSS_BLACK, false, 0.04));
  parts.push(pBox(0.24, 0.05, 1.60, 1.24, 1.80, 0, GLOSS_BLACK, false, 0.01));
  parts.push(pBox(0.04, 0.44, 1.36, 1.24, 1.54, 0, GLASS, false, 0.008));
  for (const side of [-1, 1]) {
    parts.push(pBox(0.66, 0.44, 0.026, 0.72, 1.54, side * 0.80, GLASS, false, 0.008));
  }

  // Brass cowl bell on exterior driver cowl + twin ruby roof warning lamps flush on front brow of rear box
  parts.push(pCylinder(0.045, 0.095, 0.13, 1.22, 1.44, -0.83, BRASS_GOLD, 'y', seg));
  for (const side of [-1, 1]) {
    parts.push(pCylinder(0.055, 0.068, 0.08, 0.18, 2.33, side * 0.56, BRASS_GOLD, 'y', 8));
    const lamp = new THREE.SphereGeometry(0.072, high ? 10 : 6, high ? 8 : 6);
    lamp.translate(0.18, 2.40, side * 0.56);
    parts.push({ geometry: lamp, color: RUBY_LENS });
  }

  // Tall enclosed midnight-navy steel prisoner compartment + arched black roof
  parts.push(pBox(2.78, 1.52, 1.78, -1.16, 1.36, 0, WAGON_NAVY, false, 0.05));
  parts.push(pBox(2.86, 0.22, 1.84, -1.16, 2.20, 0, GLOSS_BLACK, false, 0.08));

  // Ivory-white department beltline plaque & barred side security windows along both flanks
  for (const side of [-1, 1]) {
    const zSide = side * 0.90;
    parts.push(pBox(2.54, 0.22, 0.026, -1.16, 1.38, zSide, POLICE_IVORY, false, 0.008));
    parts.push(pBox(2.58, 0.032, 0.034, -1.16, 1.26, zSide, BRASS_GOLD, false, 0.004));
    // Two high security clerestory windows per flank with vertical iron bars
    for (const wx of [-0.52, -1.78]) {
      parts.push(pBox(0.86, 0.30, 0.024, wx, 1.82, side * 0.896, 0x1a2228, false, 0.006));
      const barCount = high ? 5 : 2;
      for (let b = 0; b < barCount; b++) {
        const bx = wx - 0.32 + (b / Math.max(1, barCount - 1)) * 0.64;
        parts.push(pCylinder(0.013, 0.013, 0.30, bx, 1.82, side * 0.91, IRON_BAR, 'y', 6));
      }
    }
  }

  // Rear double doors, barred peep window, vertical brass grab rails, and rear tailboard step
  parts.push(pBox(0.05, 1.34, 1.54, -2.56, 1.36, 0, 0x162233, false, 0.01));
  parts.push(pBox(0.06, 1.36, 0.03, -2.57, 1.36, 0, GLOSS_BLACK, false, 0.004));
  parts.push(pBox(0.06, 0.28, 0.42, -2.57, 1.76, 0, 0x1a2228, false, 0.006));
  if (high) {
    for (const bz of [-0.12, 0, 0.12]) {
      parts.push(pCylinder(0.012, 0.012, 0.28, -2.585, 1.76, bz, IRON_BAR, 'y', 6));
    }
  }
  for (const side of [-1, 1]) {
    parts.push(pCylinder(0.02, 0.02, 1.12, -2.59, 1.26, side * 0.80, BRASS_GOLD, 'y', 8));
  }
  parts.push(pBox(0.26, 0.07, 1.66, -2.64, 0.36, 0, GLOSS_BLACK, false, 0.01));

  return mergeFleetParts(parts);
}

function buildPanelVan(high: boolean): THREE.BufferGeometry {
  const parts: FleetPart[] = [];
  addRunningGear(parts, [-1.56, 1.58], 0.85, 0.38, high, {
    rimColor: PAINT_CARRIER,
    paintRim: true,
    fenderColor: GLOSS_BLACK,
    chromeTrim: false,
    chassisLength: 4.54,
    boardLength: 2.18,
  });

  // Louvered painted hood + chrome radiator grille
  addClassicFrontEnd(parts, 2.22, 1.56, 1.26, 0.94, 0.56, 1.32, 0.95, 1.76, high, {
    hoodColor: PAINT_CARRIER,
    paintHood: true,
  });

  // Seamless Art-Deco enclosed cab + rounded cargo van body (`paint: true`)
  parts.push(pBox(3.26, 1.28, 1.64, -0.70, 1.28, 0, PAINT_CARRIER, true, 0.065));
  // Arched roof crown: painted outer eaves + dark weatherproof roof insert
  parts.push(pBox(3.22, 0.20, 1.62, -0.70, 1.97, 0, PAINT_CARRIER, true, 0.08));
  parts.push(pBox(2.94, 0.07, 1.34, -0.72, 2.07, 0, ROOF_LEATHER, false, 0.03));
  // Sun visor & windscreen + front cab side windows
  parts.push(pBox(0.20, 0.045, 1.52, 0.95, 1.84, 0, GLOSS_BLACK, false, 0.01));
  parts.push(pBox(0.038, 0.44, 1.34, 0.94, 1.56, 0, GLASS, false, 0.008));
  for (const side of [-1, 1]) {
    parts.push(pBox(0.70, 0.44, 0.026, 0.46, 1.56, side * 0.825, GLASS, false, 0.008));
    if (high) {
      parts.push(pBox(0.14, 0.026, 0.042, 0.18, 1.18, side * 0.84, CHROME, false, 0.005));
    }
    // Contrasting cream/ivory commercial signboard inset band framed in dark molding
    parts.push(pBox(2.06, 0.52, 0.026, -1.16, 1.44, side * 0.828, 0x2c251d, false, 0.012));
    parts.push(pBox(1.98, 0.44, 0.032, -1.16, 1.44, side * 0.832, SIGNBOARD_CREAM, false, 0.008));
    parts.push(pBox(3.16, 0.032, 0.036, -0.70, 1.08, side * 0.835, CHROME, false, 0.005));
  }

  // Split rear barn doors with twin small glass panes & chrome centre latch
  parts.push(pBox(0.045, 1.22, 0.034, -2.34, 1.29, 0, GLOSS_BLACK, false, 0.004));
  for (const side of [-1, 1]) {
    parts.push(pBox(0.04, 0.30, 0.40, -2.34, 1.58, side * 0.36, GLASS, false, 0.008));
  }
  if (high) {
    parts.push(pBox(0.05, 0.16, 0.05, -2.36, 1.22, 0.06, CHROME, false, 0.006));
  }
  parts.push(pBox(0.10, 0.085, 1.76, -2.40, 0.41, 0, CHROME, false, 0.016));

  return mergeFleetParts(parts);
}

function buildTouringSedan(high: boolean): THREE.BufferGeometry {
  const parts: FleetPart[] = [];
  const seg = high ? 14 : 8;
  addRunningGear(parts, [-1.64, 1.66], 0.85, 0.37, high, {
    rimColor: PAINT_CARRIER,
    paintRim: true,
    fenderColor: GLOSS_BLACK,
    chromeTrim: true,
    chassisLength: 4.66,
    boardLength: 2.38,
  });

  // Long louvered hood + chrome radiator
  addClassicFrontEnd(parts, 2.28, 1.50, 1.48, 0.95, 0.52, 1.30, 0.92, 1.78, high, {
    hoodColor: PAINT_CARRIER,
    paintHood: true,
    hoodOrnament: true,
  });

  // Long 4-door six-window saloon body (`paint: true`) + leatherette roof crown insert
  parts.push(pBox(2.44, 0.56, 1.52, -0.44, 0.82, 0, PAINT_CARRIER, true, 0.05));
  parts.push(pBox(2.34, 0.62, 1.44, -0.46, 1.39, 0, PAINT_CARRIER, true, 0.045));
  parts.push(pBox(2.38, 0.14, 1.50, -0.46, 1.76, 0, PAINT_CARRIER, true, 0.05));
  parts.push(pBox(2.06, 0.05, 1.22, -0.48, 1.83, 0, ROOF_LEATHER, false, 0.025));

  // Sun visor, windscreen, rear window & 3 side windows per flank (A/B/C/D pillars)
  parts.push(pBox(0.22, 0.045, 1.44, 0.74, 1.70, 0, GLOSS_BLACK, false, 0.01));
  parts.push(pBox(0.035, 0.42, 1.24, 0.72, 1.44, 0, GLASS, false, 0.008));
  parts.push(pBox(0.035, 0.36, 1.12, -1.64, 1.44, 0, GLASS, false, 0.008));
  addSixWindowDoors(parts, -0.46, 2.28, 1.44, 1.44, 0.42, PAINT_CARRIER, true, GLASS, high);

  // Chrome beltline molding along hood and 4 doors
  for (const side of [-1, 1]) {
    parts.push(pBox(3.74, 0.026, 0.026, 0.24, 1.12, side * 0.768, CHROME, false, 0.004));
  }

  // Right-side fender-well spare tire
  parts.push(pCylinder(0.34, 0.34, 0.16, 0.94, 0.74, 0.84, TYRE_BLACK, 'z', seg));
  parts.push(pCylinder(0.18, 0.18, 0.175, 0.94, 0.74, 0.84, CHROME, 'z', seg));

  // Rear luggage trunk with vertical chrome/leather straps + chrome rear bumper
  parts.push(pBox(0.46, 0.56, 1.26, -1.92, 0.84, 0, GLOSS_BLACK, false, 0.035));
  if (high) {
    for (const sz of [-0.36, 0.36]) {
      parts.push(pBox(0.48, 0.58, 0.04, -1.92, 0.84, sz, CHROME, false, 0.006));
    }
  }
  parts.push(pBox(0.10, 0.085, 1.78, -2.36, 0.41, 0, CHROME, false, 0.016));

  return mergeFleetParts(parts);
}

function buildArmoredLimo(high: boolean): THREE.BufferGeometry {
  const parts: FleetPart[] = [];
  const seg = high ? 16 : 8;
  addRunningGear(parts, [-1.88, 1.90], 0.88, 0.39, high, {
    rimColor: CHROME,
    fenderColor: GLOSS_BLACK,
    chromeTrim: true,
    chassisLength: 5.12,
    boardLength: 2.66,
  });

  // Long prestigious V-radiator hood + flying hood ornament + twin chrome bumper guards
  addClassicFrontEnd(parts, 2.50, 1.66, 1.62, 0.97, 0.56, 1.36, 0.94, 1.86, high, {
    hoodColor: PAINT_CARRIER,
    paintHood: true,
    vGrille: true,
    hoodOrnament: true,
    bumperGuards: true,
  });

  // Dual chrome-covered side-mount spare tires nestled in BOTH front fenders
  for (const side of [-1, 1]) {
    parts.push(pCylinder(0.35, 0.35, 0.17, 1.04, 0.76, side * 0.88, CHROME, 'z', seg));
    parts.push(pCylinder(0.32, 0.32, 0.18, 1.04, 0.76, side * 0.88, TYRE_BLACK, 'z', seg));
    parts.push(pCylinder(0.18, 0.18, 0.195, 1.04, 0.76, side * 0.88, CHROME, 'z', seg));
  }

  // Extended armored limousine passenger body (`paint: true`) + formal black padded rear landau roof quarter
  parts.push(pBox(2.74, 0.60, 1.58, -0.52, 0.84, 0, PAINT_CARRIER, true, 0.05));
  parts.push(pBox(2.62, 0.62, 1.50, -0.54, 1.42, 0, PAINT_CARRIER, true, 0.04));
  parts.push(pBox(1.56, 0.15, 1.54, -0.02, 1.79, 0, PAINT_CARRIER, true, 0.045));
  // Formal black padded rear roof section (`x = -1.32`)
  parts.push(pBox(1.16, 0.17, 1.56, -1.30, 1.80, 0, GLOSS_BLACK, false, 0.05));

  // Thick armored steel windscreen visor & narrow bullet-resistant glass panes
  parts.push(pBox(0.24, 0.055, 1.50, 0.80, 1.73, 0, GLOSS_BLACK, false, 0.01));
  parts.push(pBox(0.05, 0.34, 1.24, 0.78, 1.47, 0, ARMORED_GLASS, false, 0.008));
  parts.push(pBox(0.05, 0.26, 0.86, -1.86, 1.48, 0, ARMORED_GLASS, false, 0.008));
  addSixWindowDoors(parts, -0.44, 2.34, 1.50, 1.46, 0.33, PAINT_CARRIER, true, ARMORED_GLASS, high, true);

  // Armored steel beltline plating & formal chrome S-curved landau bars on rear roof quarter
  for (const side of [-1, 1]) {
    parts.push(pBox(4.18, 0.036, 0.036, 0.24, 1.15, side * 0.80, CHROME, false, 0.005));
    const landau = new RoundedBoxGeometry(0.42, 0.036, 0.032, 1, 0.008);
    landau.rotateZ(0.58);
    landau.translate(-1.58, 1.52, side * 0.775);
    parts.push({ geometry: landau, color: CHROME });
    if (high) {
      for (const endX of [-1.73, -1.43]) {
        const rosette = pCylinder(0.032, 0.032, 0.04, endX, endX < -1.58 ? 1.42 : 1.62, side * 0.775, CHROME, 'z', 8);
        parts.push(rosette);
      }
    }
  }

  // Bustle trunk + heavy rear chrome bumper with twin vertical bumper guards
  parts.push(pBox(0.54, 0.60, 1.38, -2.14, 0.86, 0, PAINT_CARRIER, true, 0.045));
  parts.push(pBox(0.11, 0.09, 1.86, -2.58, 0.41, 0, CHROME, false, 0.016));
  for (const side of [-1, 1]) {
    parts.push(pBox(0.12, 0.22, 0.065, -2.59, 0.43, side * 0.48, CHROME, false, 0.012));
  }

  return mergeFleetParts(parts);
}

function buildCheckerCab(high: boolean): THREE.BufferGeometry {
  const parts: FleetPart[] = [];
  addRunningGear(parts, [-1.54, 1.56], 0.84, 0.37, high, {
    rimColor: TAXI_CANARY,
    fenderColor: GLOSS_BLACK,
    chromeTrim: false,
    chassisLength: 4.48,
    boardLength: 2.24,
  });

  // Canary-yellow hood & 4-door taxicab body (`paint: false` to preserve authentic yellow + checkerboard livery)
  addClassicFrontEnd(parts, 2.18, 1.42, 1.40, 0.95, 0.53, 1.28, 0.92, 1.76, high, {
    hoodColor: TAXI_CANARY,
    paintHood: false,
  });

  parts.push(pBox(2.26, 0.56, 1.48, -0.38, 0.82, 0, TAXI_CANARY, false, 0.05));
  parts.push(pBox(2.14, 0.64, 1.42, -0.40, 1.40, 0, TAXI_CANARY, false, 0.045));
  parts.push(pBox(2.18, 0.15, 1.48, -0.40, 1.78, 0, GLOSS_BLACK, false, 0.05));
  parts.push(pBox(0.22, 0.048, 1.44, 0.70, 1.71, 0, GLOSS_BLACK, false, 0.01));
  parts.push(pBox(0.036, 0.43, 1.22, 0.67, 1.45, 0, GLASS, false, 0.008));
  parts.push(pBox(0.036, 0.35, 1.10, -1.48, 1.45, 0, GLASS, false, 0.008));
  addSixWindowDoors(parts, -0.40, 2.08, 1.42, 1.45, 0.42, TAXI_CANARY, false, GLASS, high);

  // Authentic alternating black-and-white checkerboard beltline squares along both flanks!
  const squares = high ? 14 : 8;
  const bandLen = 3.16;
  const sqW = bandLen / squares;
  const startX = -1.46 + sqW * 0.5;
  for (const side of [-1, 1]) {
    const zSide = side * 0.752;
    for (let i = 0; i < squares; i++) {
      const sx = startX + i * sqW;
      if (high) {
        parts.push(pBox(sqW * 0.98, 0.058, 0.024, sx, 1.145, zSide, i % 2 === 0 ? GLOSS_BLACK : CHECKER_WHITE, false, 0.003));
        parts.push(pBox(sqW * 0.98, 0.058, 0.024, sx, 1.087, zSide, i % 2 === 0 ? CHECKER_WHITE : GLOSS_BLACK, false, 0.003));
      } else {
        parts.push(pBox(sqW * 0.98, 0.10, 0.024, sx, 1.12, zSide, i % 2 === 0 ? GLOSS_BLACK : CHECKER_WHITE, false, 0.004));
      }
    }
  }

  // Sculpted illuminated TAXI roof lantern housing (`x = 0.28, y = 1.90`)
  parts.push(pBox(0.24, 0.12, 0.56, 0.28, 1.89, 0, GLOSS_BLACK, false, 0.018));
  parts.push(pBox(0.25, 0.085, 0.48, 0.28, 1.89, 0, 0xf8d978, false, 0.01));

  // Rear trunk & chrome rear bumper
  parts.push(pBox(0.50, 0.54, 1.30, -1.76, 0.82, 0, GLOSS_BLACK, false, 0.04));
  parts.push(pBox(0.10, 0.085, 1.74, -2.22, 0.41, 0, CHROME, false, 0.016));

  return mergeFleetParts(parts);
}

export function sculptPeriodVehicleGeometry(
  kind: PeriodSculptVehicleKind,
  detail: 'high' | 'lod' = 'high',
): THREE.BufferGeometry {
  const high = detail === 'high';
  switch (kind) {
    case 'policeCruiser':
      return buildPoliceCruiser(high);
    case 'paddyWagon':
      return buildPaddyWagon(high);
    case 'panelVan':
      return buildPanelVan(high);
    case 'touringSedan':
      return buildTouringSedan(high);
    case 'armoredLimo':
      return buildArmoredLimo(high);
    case 'checkerCab':
      return buildCheckerCab(high);
  }
}
