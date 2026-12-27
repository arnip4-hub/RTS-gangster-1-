import * as THREE from 'three';
import { FIRE_ENGINE_CAB_SHIFT, SPEEDSTER_COCKPIT_SHIFT, type Detail } from './sculptCoachwork';

type Point = readonly [x: number, y: number, z: number];
type Finish = readonly [color: number, tint: number];
type Section = {
  at: Point;
  foreAft: number;
  across: number;
  finish: Finish;
  pitch?: number;
  crease?: number;
  ribs?: number;
};

export type SeatedOccupantRole = 'driver' | 'passenger';
export type SeatedFirefighterRole = 'driver' | 'officer';

// In vehicle-local space, +X is forward and Y rests on the seat cushion.
export const SPEEDSTER_OCCUPANT_SEATS = {
  driver: [-.60 + SPEEDSTER_COCKPIT_SHIFT, .90, -.275],
  passenger: [-.60 + SPEEDSTER_COCKPIT_SHIFT, .90, .275],
} as const satisfies Record<SeatedOccupantRole, Point>;
export const CONVERTIBLE_OCCUPANT_SEATS = {
  driver: [-.08, .90, -.30],
  passenger: [-.08, .90, .30],
  rearRight: [-1.08, .78, .29],
  rearLeft: [-1.08, .78, -.29],
} as const;
export const FIRE_ENGINE_OCCUPANT_SEATS = {
  driver: [.15 + FIRE_ENGINE_CAB_SHIFT, 1.00, -.34],
  officer: [.15 + FIRE_ENGINE_CAB_SHIFT, 1.00, .34],
} as const satisfies Record<SeatedFirefighterRole, Point>;

const COAT: Finish = [0xd7d0c2, 1];
const TROUSERS: Finish = [0xaaa59d, 1];
const SHIRT: Finish = [0xe0d6be, 0];
const TIE: Finish = [0x583b31, 0];
const SKIN: Finish = [0xc89269, 0];
const SKIN_SHADE: Finish = [0xb47c5a, 0];
const FACE: Finish = [0xd3a17c, 0];
const HAT: Finish = [0xc0b5a1, 1];
const HAT_BAND: Finish = [0x493a30, 0];
const TURNOUT: Finish = [0x36363a, 0];
const TURNOUT_LAP: Finish = [0x2c292a, 0];
const TURNOUT_COLLAR: Finish = [0x5a4135, 0];
const HELMET: Finish = [0x4c3530, 0];
const HELMET_BRIM: Finish = [0x312526, 0];
const BRASS: Finish = [0xbd8c45, 0];
const GLOVE: Finish = [0x594437, 0];

class OccupantSculpt {
  private readonly positions: number[] = [];
  private readonly indices: number[] = [];
  private readonly colors: number[] = [];
  private readonly tint: number[] = [];
  private readonly color = new THREE.Color();

  get vertexCount(): number {
    return this.positions.length / 3;
  }

  private vertex(at: Point, finish: Finish, shade = 1): number {
    const index = this.vertexCount;
    this.positions.push(...at);
    this.color.setHex(finish[0]).multiplyScalar(shade);
    this.colors.push(this.color.r, this.color.g, this.color.b);
    this.tint.push(finish[1]);
    return index;
  }

  private join(rings: number[][], capStart?: number, capEnd?: number): void {
    const first = rings[0], last = rings[rings.length - 1];
    for (let i = 0; i < first.length; i++) {
      const next = (i + 1) % first.length;
      if (capStart != null) this.indices.push(capStart, first[i], first[next]);
      if (capEnd != null) this.indices.push(capEnd, last[next], last[i]);
      for (let j = 1; j < rings.length; j++) {
        const lower = rings[j - 1], upper = rings[j];
        this.indices.push(lower[i], upper[i], lower[next], lower[next], upper[i], upper[next]);
      }
    }
  }

  profile(sides: number, sections: Section[], capBottom = false, capTop = true): void {
    const rings = sections.map(({ at: [x, y, z], foreAft, across, finish, pitch = 0, crease = 0, ribs = 0 }) =>
      Array.from({ length: sides }, (_, i) => {
        const angle = i * Math.PI * 2 / sides;
        const forward = Math.cos(angle), lateral = Math.sin(angle);
        const rib = i % 2 === 0 ? ribs : 0;
        return this.vertex([
          x + (foreAft + rib) * forward,
          y + pitch * forward + crease * Math.abs(lateral) + rib,
          z + (across + rib) * lateral,
        ], finish, 1 + rib * 11);
      }));
    const bottom = sections[0], top = sections[sections.length - 1];
    this.join(rings,
      capBottom ? this.vertex(bottom.at, bottom.finish) : undefined,
      capTop ? this.vertex(top.at, top.finish) : undefined);
  }

  sleeve(points: Point[], finishes: Finish[], radii: number[]): void {
    const guide = new THREE.Vector3(0, 0, 1);
    const stations = points.map(point => new THREE.Vector3(...point));
    const rings = stations.map((at, i) => {
      const axis = stations[Math.min(i + 1, stations.length - 1)].clone()
        .sub(stations[Math.max(i - 1, 0)]).normalize();
      const forward = axis.clone().cross(guide).normalize();
      const side = forward.clone().cross(axis);
      const radius = radii[i];
      return Array.from({ length: 4 }, (_, j) => {
        const angle = (j + .5) * Math.PI / 2;
        const point = at.clone().addScaledVector(forward, radius * Math.cos(angle))
          .addScaledVector(side, radius * Math.sin(angle));
        return this.vertex(point.toArray(), finishes[i]);
      });
    });
    const last = points.length - 1;
    this.join(rings, undefined, this.vertex(points[last], finishes[last]));
  }

  patch(points: Point[], finish: Finish): void {
    const vertices = points.map(point => this.vertex(point, finish));
    for (let i = 1; i + 1 < vertices.length; i++) this.indices.push(vertices[0], vertices[i], vertices[i + 1]);
  }

  turnHead(start: number, pivot: Point, yaw: number, pitch: number): void {
    const neck = new THREE.Vector3(...pivot);
    const rotation = new THREE.Euler(0, yaw, pitch, 'YXZ');
    const point = new THREE.Vector3();
    for (let i = start * 3; i < this.positions.length; i += 3) {
      point.fromArray(this.positions, i).sub(neck).applyEuler(rotation).add(neck).toArray(this.positions, i);
    }
  }

  geometry(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    const tint = new THREE.Float32BufferAttribute(this.tint, 1);
    geometry.setAttribute('aTint', tint);
    geometry.setAttribute('aBodyPaint', tint);
    geometry.setIndex(this.indices);
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return geometry;
  }
}

function sculptSeatedFigure(driver: boolean, firefighter: boolean, detail: Detail): THREE.BufferGeometry {
  const high = detail === 'high';
  const parts = new OccupantSculpt();
  const lean = driver ? .044 : -.025;
  const coat = firefighter ? TURNOUT : COAT;
  const trousers = firefighter ? TURNOUT_LAP : TROUSERS;
  const collar = firefighter ? TURNOUT_COLLAR : SHIRT;
  const halfShoulders = firefighter ? .225 : .199;
  const at = (x: number, y: number, z = 0): Point => [x + lean * Math.min(1, y / .44), y, z];

  if (high) {
    // The trouser lap projects past the jacket hem and sits flat on the cushion.
    parts.profile(6, [
      { at: [.102, .014, 0], foreAft: .247, across: .167, finish: trousers },
      { at: [.112, .098, 0], foreAft: .218, across: .151, finish: trousers },
    ]);
    parts.profile(7, [
      { at: at(-.037, .063), foreAft: .126, across: .165, finish: coat },
      { at: at(-.029, .326), foreAft: .128, across: halfShoulders, finish: coat },
      { at: at(-.038, .453), foreAft: .064, across: .077, finish: coat },
    ]);
  } else {
    parts.profile(4, [
      { at: [.076, .025, 0], foreAft: .273, across: .181, finish: trousers },
      { at: at(-.033, .402), foreAft: .116, across: halfShoulders, finish: coat },
    ]);
  }

  // Front lapels frame a small shirt wedge or the stand collar on a turnout coat.
  if (high) {
    parts.patch([at(.034, .438, -.054), at(.034, .438, .054), at(.103, .31)], collar);
    if (firefighter) {
      for (const y of [.237, .301]) {
        parts.patch([at(.107, y + .012), at(.107, y, .01), at(.107, y - .012), at(.107, y, -.01)], BRASS);
      }
    } else {
      parts.patch([at(.053, .414, -.012), at(.053, .414, .012), at(.106, .316)], TIE);
    }
  }

  const firstHeadVertex = parts.vertexCount;
  const head = [
    { at: at(-.024, .433), foreAft: .060, across: .052, finish: SKIN_SHADE },
    { at: at(.004, .507), foreAft: .101, across: .075, finish: SKIN },
    { at: at(-.018, .651), foreAft: .104, across: .091, finish: FACE },
  ];
  parts.profile(high ? 8 : 5, high ? head : [head[0], head[2]], true, false);
  if (high) {
    const nose = at(.126, .555);
    parts.patch([nose, at(.063, .610), at(.083, .568, .023), at(.084, .532), at(.083, .568, -.023), at(.063, .610)], SKIN);
  }

  if (firefighter) {
    // The deep rear shield of a period leather fire helmet sweeps down the nape.
    const helmet: Section[] = [
      { at: at(-.065, .671), foreAft: .204, across: .162, finish: HELMET_BRIM, pitch: .047 },
      { at: at(-.025, .709), foreAft: .120, across: .121, finish: HELMET },
      { at: at(-.035, .789), foreAft: .102, across: .102, finish: HELMET, ribs: .008 },
      { at: at(-.038, .835), foreAft: .055, across: .060, finish: HELMET, ribs: .005 },
    ];
    parts.profile(high ? 8 : 5, high ? helmet : [helmet[0], helmet[1], helmet[3]]);
    parts.patch([
      at(.096, .771, -.032), at(.096, .771, .032), at(.124, .723, .023),
      at(.132, .704), at(.124, .723, -.023),
    ], BRASS);
  } else {
    const fedora: Section[] = [
      { at: at(-.011, .664), foreAft: .174, across: .147, finish: HAT_BAND, pitch: -.019 },
      { at: at(-.026, .678), foreAft: .111, across: .098, finish: HAT_BAND },
      { at: at(-.028, .701), foreAft: .106, across: .094, finish: HAT_BAND },
      { at: at(-.028, .708), foreAft: .104, across: .092, finish: HAT },
      { at: at(-.035, .780), foreAft: .086, across: .078, finish: HAT, crease: .023 },
    ];
    parts.profile(high ? 8 : 5, high ? fedora : [fedora[0], fedora[2], fedora[4]]);
  }
  if (!driver) parts.turnHead(firstHeadVertex, at(-.024, .453), firefighter ? -.14 : -.21, .05);

  for (const side of [-1, 1]) {
    const nearCurb = side === 1;
    const shoulder = at(-.031, .341, side * (halfShoulders - .036));
    // Driver palms meet the raked wheel. The rider's curbside arm falls away
    // from the other hand, which rests on the lap toward the vehicle centre.
    const elbow: Point = driver ? [.130, .215, side * (halfShoulders + .018)]
      : [nearCurb ? -.064 : .093, nearCurb ? .195 : .193, side * (halfShoulders + .022)];
    const hand: Point = driver
      ? [firefighter ? .335 : .469, (firefighter ? .285 : .230) + side * .017, side * (firefighter ? .134 : .117)]
      : [nearCurb ? .096 : .201, nearCurb ? .160 : .117, side * (nearCurb ? halfShoulders + .036 : .073)];
    const handFinish = firefighter ? GLOVE : SKIN;
    if (high) {
      const wrist = (t: number): Point => [
        THREE.MathUtils.lerp(elbow[0], hand[0], t),
        THREE.MathUtils.lerp(elbow[1], hand[1], t),
        THREE.MathUtils.lerp(elbow[2], hand[2], t),
      ];
      parts.sleeve([shoulder, elbow, wrist(.77), wrist(.82), hand],
        [coat, coat, collar, handFinish, handFinish], [.076, .060, .042, .041, .036]);
    } else {
      // Upper-facing wedges keep the hand position readable at a distance.
      parts.patch([shoulder, [hand[0], hand[1], hand[2] + .05], hand], coat);
      parts.patch([[hand[0] - .040, hand[1], hand[2]], [hand[0], hand[1], hand[2] + .035], hand], handFinish);
    }
  }

  return parts.geometry();
}

export function sculptSeatedOccupantGeometry(role: SeatedOccupantRole, detail: Detail = 'high'): THREE.BufferGeometry {
  return sculptSeatedFigure(role === 'driver', false, detail);
}

export function sculptSeatedFirefighterGeometry(role: SeatedFirefighterRole, detail: Detail = 'high'): THREE.BufferGeometry {
  return sculptSeatedFigure(role === 'driver', true, detail);
}
