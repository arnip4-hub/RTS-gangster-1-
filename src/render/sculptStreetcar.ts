import * as THREE from 'three';
import { TRAM_LENGTH } from '../sim/trams';

const CREAM = 0xe3d5af;
const WOOD = 0x91542e;
const GOLD = 0xb18a4c;
const IRON = 0x34322d;
const RUBBER = 0x232725;
const END_SHOULDER = TRAM_LENGTH / 2 - 1.04;
const END_CURVE = 0.84;
const GLASS = 0x151f28;

type Surface = 'livery' | 'coach' | 'glass' | 'brass' | 'running';
type Ring = readonly [y: number, halfWidth: number, shoulder: number, endCurve: number];
type Point = readonly [number, number, number];
type PanelProject = (u: number, h: number, offset: number) => Point;

const surfaces: Record<Surface, [roughness: number, metalness: number]> = {
  livery: [.37, .14],
  coach: [.48, .09],
  glass: [.12, .11],
  brass: [.22, .69],
  running: [.77, .24],
};

export interface StreetcarPart {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
}

function loft(rings: readonly Ring[], segments: number): THREE.BufferGeometry {
  const xyz: number[] = [];
  const indices: number[] = [];
  // Two shallow elliptical bows join the straight sides. Continuous cross-section
  // normals soften both the end shoulders and the roof crown.
  for (const [y, width, shoulder, bow] of rings) {
    for (const end of [1, -1]) {
      for (let i = 0; i <= segments; i++) {
        const angle = i * Math.PI / segments;
        xyz.push(end * width * Math.cos(angle), y, end * (shoulder + bow * Math.sin(angle)));
      }
    }
  }
  const n = (segments + 1) * 2;
  for (let r = 0; r < rings.length - 1; r++) {
    for (let i = 0; i < n; i++) {
      const a = r * n + i, b = r * n + (i + 1) % n;
      indices.push(a, a + n, b, b, a + n, b + n);
    }
  }
  for (let i = 1; i < n - 1; i++) {
    const top = (rings.length - 1) * n;
    indices.push(0, i, i + 1, top, top + i + 1, top + i);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function sideSurface(sign: number): PanelProject {
  return (length, y, offset) => [sign * (bodySide(y) + offset), y, length];
}

function vestibuleSurface(sign: number): PanelProject {
  return (angle, y, offset) => [
    (bodySide(y) + offset) * Math.sin(angle),
    y,
    sign * (END_SHOULDER + (END_CURVE + offset) * Math.cos(angle)),
  ];
}

function bodySide(y: number): number {
  const taper = THREE.MathUtils.clamp((y - 1.55) / 1.21, 0, 1);
  return 1.171 - .047 * taper * taper;
}

/** Actual curved window apertures: the outward lip and darker pane follow the car body. */
function panel(
  project: PanelProject,
  u0: number, u1: number, y0: number, y1: number,
  offset: number, arch: number, reverse: boolean,
  frame = false, detailed = true,
): THREE.BufferGeometry {
  const vertices: number[] = [];
  const faces: number[] = [];
  const column = (progress: number): readonly number[] => {
    const corners = Math.max(0, 1 - Math.min(progress, 1 - progress) * 13) ** 2;
    const bottom = y0 + arch * .43 * corners;
    const top = y1 - arch * (corners * .9 + (progress - .5) ** 2 * .4);
    return frame ? [bottom, bottom + .041, top - .043, top] : [bottom, (bottom + top) * .5, top];
  };
  const samples = detailed ? [0, .047, .10, .22, .36, .50, .64, .78, .90, .953, 1] : [0, .073, .30, .50, .70, .927, 1];
  const rows = frame ? 4 : 3;
  samples.forEach((u, i) => {
    column(u).forEach(y => vertices.push(...project(THREE.MathUtils.lerp(u0, u1, u), y, offset)));
    if (!i) return;
    for (let j = 0; j < rows - 1; j++) {
      if (frame && j === 1 && i > 1 && i < samples.length - 1) continue;
      const a = (i - 1) * rows + j, b = i * rows + j;
      if (reverse) faces.push(a, a + 1, b, b, a + 1, b + 1);
      else faces.push(a, b, a + 1, b, b + 1, a + 1);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  g.setIndex(faces);
  g.computeVertexNormals();
  return g;
}

function cylinder(a: Point, b: Point, radius: number, sections: number, nextRadius = radius): THREE.CylinderGeometry {
  const start = new THREE.Vector3(...a), end = new THREE.Vector3(...b);
  const axis = end.clone().sub(start);
  const geometry = new THREE.CylinderGeometry(nextRadius, radius, axis.length(), sections);
  geometry.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.normalize()));
  start.lerp(end, .5);
  geometry.translate(start.x, start.y, start.z);
  return geometry;
}

/** Merge each material layer once. Colour carries a restrained baked sill/undercarriage shadow. */
function bake(entries: readonly [THREE.BufferGeometry, number][]): THREE.BufferGeometry {
  const positions: number[] = [], normals: number[] = [], colors: number[] = [];
  const tint = new THREE.Color();
  for (const [source, hex] of entries) {
    const geometry = source.index ? source.toNonIndexed() : source;
    const xyz = geometry.getAttribute('position'), normal = geometry.getAttribute('normal');
    tint.setHex(hex);
    for (let i = 0; i < xyz.count; i++) {
      const y = xyz.getY(i), ny = normal.getY(i);
      const lift = .75 + .25 * THREE.MathUtils.smoothstep(y, .08, 1.42) + .035 * Math.max(0, ny);
      positions.push(xyz.getX(i), y, xyz.getZ(i));
      normals.push(normal.getX(i), ny, normal.getZ(i));
      colors.push(tint.r * lift, tint.g * lift, tint.b * lift);
    }
    if (geometry !== source) geometry.dispose();
    source.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  merged.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

/** Double-ended 1930s streetcar with a painted lower body in the first instanced layer. */
export function sculptStreetcar(lod: 'high' | 'lod' = 'high'): StreetcarPart[] {
  const detailed = lod === 'high';
  const parts: Record<Surface, [THREE.BufferGeometry, number][]> = { livery: [], coach: [], glass: [], brass: [], running: [] };
  const add = (surface: Surface, geometry: THREE.BufferGeometry, color: number): void => {
    parts[surface].push([geometry, color]);
  };
  const rings = (surface: Surface, color: number, profile: readonly Ring[]): void =>
    add(surface, loft(profile, detailed ? 16 : 8), color);
  const trim = (surface: Surface, color: number, a: Point, b: Point, radius: number, sections = 5): void =>
    add(surface, cylinder(a, b, radius, sections), color);
  const box = (surface: Surface, color: number, x: number, y: number, z: number, w: number, h: number, l: number): void =>
    add(surface, new THREE.BoxGeometry(w, h, l).translate(x, y, z), color);
  const window = (surface: PanelProject, u0: number, u1: number, y0: number, y1: number, flip: boolean): void => {
    // The dark pane sits behind the wood lip. A layered reveal makes the
    // arches legible from the RTS view without transparent instance sorting.
    const margin = (u1 - u0) * .025;
    add('coach', panel(surface, u0, u1, y0, y1, .032, .096, flip, true, detailed), WOOD);
    if (detailed) add('coach', panel(surface, u0, u1, y0, y1, .014, .096, flip, true), 0x59351f);
    add('glass', panel(surface, u0 + margin, u1 - margin, y0 + .024, y1 - .024, -.006, .089, flip, false, detailed), GLASS);
  };

  // Belly, swelled waist and waist moulding. Two smooth bows meet the
  // vestibules and roll inward towards the skirt, with the bogies exposed.
  rings('livery', 0xe5dfd2, [
    [.46, 1.028, END_SHOULDER, .71], [.49, 1.09, END_SHOULDER, .755],
    [.59, 1.154, END_SHOULDER, .80], [.79, 1.17, END_SHOULDER, .83],
    [1.35, 1.171, END_SHOULDER, END_CURVE], [1.48, 1.167, END_SHOULDER, END_CURVE],
  ]);
  rings('coach', CREAM, [
    [1.43, 1.171, END_SHOULDER, END_CURVE], [1.535, 1.174, END_SHOULDER, END_CURVE],
    [1.57, 1.132, END_SHOULDER, END_CURVE - .042], [2.63, 1.083, END_SHOULDER, END_CURVE - .042],
    [2.667, 1.13, END_SHOULDER, END_CURVE], [2.74, 1.121, END_SHOULDER, END_CURVE],
  ]);
  rings('livery', 0xc9c2b5, [[2.698, 1.138, END_SHOULDER, .855], [2.745, 1.148, END_SHOULDER, .86]]);
  rings('coach', CREAM, [
    [2.729, 1.143, END_SHOULDER, .857], [2.776, 1.193, END_SHOULDER, .89],
    [2.83, 1.187, END_SHOULDER, .885], [2.895, 1.103, 4.37, .87],
    [2.965, .85, 4.18, .84], [3.013, .47, 3.97, .76], [3.03, .035, 3.82, .62],
  ]);

  // Clerestory glazing sits underneath its second curved, cantilevered roof.
  rings('coach', WOOD, [[2.955, .755, 3.47, .19], [3.045, .749, 3.47, .19], [3.208, .729, 3.46, .18]]);
  rings('coach', CREAM, [[3.158, .732, 3.48, .18], [3.178, .762, 3.50, .205], [3.196, .762, 3.50, .205]]);
  rings('coach', CREAM, [
    [3.198, .744, 3.48, .205], [3.20, .797, 3.53, .222], [3.279, .797, 3.53, .218],
    [3.329, .639, 3.45, .219], [3.369, .343, 3.37, .193], [3.381, .025, 3.30, .169],
  ]);
  for (const side of [-1, 1]) {
    for (let bay = -4; bay <= 4; bay++) {
      box('glass', GLASS, side * .748, 3.111, bay * .758, .013, .147, .681);
      if (detailed) trim('coach', WOOD, [side * .76, 3.054, bay * .758 - .32], [side * .76, 3.054, bay * .758 + .32], .011);
    }
  }
  for (const end of [-1, 1]) box('glass', GLASS, 0, 3.115, end * 3.648, .80, .136, .024);

  for (const side of [-1, 1]) {
    const surface = sideSurface(side);
    for (let bay = 0; bay < 6; bay++) {
      const center = (bay - 2.5) * 1.027;
      window(surface, center - .465, center + .465, 1.56, 2.62, side > 0);
      trim('coach', WOOD, surface(center - .418, 2.277, .03), surface(center + .418, 2.277, .03), .023);
    }
    // Raised posts and the cantrail sit ahead of the dark glazing belt.
    for (let post = 0; post < 7; post++) {
      const z = (post - 3) * 1.027;
      trim('coach', CREAM, surface(z, 1.485, -.022), surface(z, 2.70, .015), .048, 4);
    }
    trim('coach', WOOD, surface(-3.10, 1.525, .034), surface(3.10, 1.525, .034), .025);
    trim('coach', WOOD, surface(-3.10, 2.668, .025), surface(3.10, 2.668, .025), .020);
    const line = (z0: number, y0: number, z1: number, y1: number): void =>
      trim('brass', GOLD, surface(z0, y0, .014), surface(z1, y1, .014), .010);
    line(-3.055, .663, 3.055, .663);
    line(-3.055, 1.36, 3.055, 1.36);
    line(-3.055, .663, -3.055, 1.36);
    line(3.055, .663, 3.055, 1.36);
    if (detailed) line(0, .663, 0, 1.36);
    for (const end of [-1, 1]) {
      const center = end * 3.811;
      add('coach', panel(surface, center - .490, center + .490, .55, 2.644, .032, .067, side > 0, true, detailed), WOOD);
      for (const leaf of [-1, 1]) {
        const leafCenter = center + leaf * .232;
        window(surface, leafCenter - .192, leafCenter + .192, 1.42, 2.59, side > 0);
        add('coach', panel(surface, leafCenter - .217, leafCenter + .217, .59, 1.48, .029, .015, side > 0, false, detailed), WOOD);
        add('running', panel(surface, leafCenter - .164, leafCenter + .164, .69, 1.335, .03, .05, side > 0, false, detailed), 0x4e3c2e);
        trim('coach', WOOD, surface(leafCenter - .17, 2.07, .037), surface(leafCenter + .17, 2.07, .037), .019);
      }
      trim('brass', GOLD, surface(center + .051, 1.46, .038), surface(center + .051, 1.55, .038), .015);
      box('running', IRON, side * 1.09, .397, center, .214, .068, .875);
      box('brass', 0xbfae86, side * 1.191, .422, center, .016, .019, .862);
      if (detailed) {
        for (const bracket of [-1, 1]) {
          const z = center + bracket * .398;
          trim('brass', GOLD, surface(z, 1.42, .044), surface(z, 1.90, .044), .012);
        }
      }
    }
  }

  for (const end of [-1, 1]) {
    const surface = vestibuleSurface(end);
    for (const [left, right] of [[-1.465, -.53], [-.495, .495], [.53, 1.465]]) {
      window(surface, left, right, 1.57, 2.62, end < 0);
      if (detailed) {
        for (let i = 0; i < 4; i++) {
          const a = THREE.MathUtils.lerp(left + .038, right - .038, i / 4);
          const b = THREE.MathUtils.lerp(left + .038, right - .038, (i + 1) / 4);
          trim('coach', WOOD, surface(a, 2.272, .036), surface(b, 2.272, .036), .019);
        }
      }
    }
    const steps = detailed ? 12 : 7;
    for (let i = 0; i < steps; i++) {
      const start = -1.39 + 2.78 * i / steps;
      const next = -1.39 + 2.78 * (i + 1) / steps;
      trim('brass', GOLD, surface(start, 1.36, .017), surface(next, 1.36, .017), .011);
      trim('brass', GOLD, surface(start, .672, .022), surface(next, .672, .022), .010);
    }

    // Cowcatcher slats rake out below the end skirt, following its rounded face.
    const slats = detailed ? 17 : 7;
    const catcher = (angle: number, y: number, bow: number): Point =>
      [.91 * Math.sin(angle), y, end * (END_SHOULDER + bow * Math.cos(angle))];
    for (let i = 0; i < slats; i++) {
      const at = -1.34 + 2.68 * i / (slats - 1);
      trim('running', IRON, catcher(at, .442, .80), catcher(at, .091, 1.03), .023);
      if (i > 0) {
        const previous = at - 2.68 / (slats - 1);
        trim('running', IRON, catcher(previous, .093, 1.035), catcher(at, .093, 1.035), .028);
      }
    }

    const lampAnchor = END_SHOULDER + END_CURVE;
    add('brass', cylinder([0, 1.092, end * (lampAnchor - .035)], [0, 1.092, end * (lampAnchor + .116)], .108, 12, .136), GOLD);
    add('glass', cylinder([0, 1.092, end * (lampAnchor + .12)], [0, 1.092, end * (lampAnchor + .143)], .104, 12, .100), 0xf7d38a);

    // Cream wayboards over the ends, with recessed dark enamel faces.
    box('coach', CREAM, 0, 3.01, end * 4.91, 1.28, .247, .215);
    box('running', 0x3c362d, 0, 3.012, end * 5.024, 1.124, .158, .024);
    if (detailed) {
      for (const side of [-1, 1]) {
        trim('brass', GOLD, [side * .958, 1.68, end * 5.01], [side * .958, 2.144, end * 5.01], .018);
      }
    }
  }

  // The two open bogies leave the centre of the body and the full wheel
  // silhouettes visible. Axles, sprung bearings and narrow rails replace a slab.
  for (const truck of [-1, 1]) {
    const z = truck * 2.62;
    for (const side of [-1, 1]) {
      trim('running', IRON, [side * .61, .426, z - .95], [side * .61, .426, z + .95], .113, 4);
      if (detailed) trim('running', 0x58524a, [side * .83, .46, z - .84], [side * .83, .46, z + .84], .044, 4);
      for (const axle of [-1, 1]) {
        const wheelZ = z + axle * .60;
        const sections = detailed ? 18 : 10;
        add('running', cylinder([side * .581, .34, wheelZ], [side * .776, .34, wheelZ], .34, sections, .314), RUBBER);
        add('running', cylinder([side * .776, .34, wheelZ], [side * .817, .34, wheelZ], .228, sections), 0x53534c);
        add('brass', cylinder([side * .818, .34, wheelZ], [side * .867, .34, wheelZ], .105, 8), 0x44423c);
        if (detailed) {
          trim('running', 0x4f4a42, [side * .869, .33, wheelZ], [side * .866, .177, z + axle * .09], .047);
          trim('running', 0x524e43, [side * .862, .175, z + axle * .09], [side * .846, .366, z], .039);
        }
      }
    }
    box('running', 0x302c25, 0, .36, z, 1.39, .17, .32);
  }

  for (const side of [-1, 1]) {
    trim('running', IRON, [side * .62, .47, -3.9], [side * .62, .47, 3.9], .08, 4);
    for (const end of [-1, 1]) {
      if (detailed) {
        for (let vent = 0; vent < 4; vent++) {
          const z = end * (3.78 + vent * .122);
          trim('coach', 0xb2a786, [side * .654, 2.982 - vent * .008, z], [side * .891, 2.953 - vent * .008, z], .016);
        }
      }
      trim('coach', 0xc1b694, [side * .363, 3.388, end * 2.01], [side * .363, 3.388, end * 3.03], .021);
    }
  }
  box('running', IRON, 0, 3.405, -.18, .38, .072, .71);
  const trolleyShoe: Point = [.06, 4.49, 2.63];
  trim('running', IRON, [0, 3.433, -.22], trolleyShoe, .028, 7);
  trim('running', IRON, trolleyShoe, [.06, 4.49, 2.81], .038, 6);
  if (detailed) {
    trim('brass', 0x605847, [.06, 4.473, 2.69], [0, 3.05, 4.54], .008);
    trim('running', IRON, [.16, 3.432, -.5], [0, 3.666, .40], .02);
    trim('running', IRON, [-.16, 3.432, -.5], [0, 3.666, .40], .02);
  }

  return (Object.keys(surfaces) as Surface[]).map((kind) => {
    const [roughness, metalness] = surfaces[kind];
    return {
      geometry: bake(parts[kind]),
      material: new THREE.MeshStandardMaterial({ roughness, metalness, vertexColors: true }),
    };
  });
}
