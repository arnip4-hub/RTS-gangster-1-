import { campaignMinute } from '../sim/calendar';
import type { OrderType, Person, WorldState } from '../sim/types';

export type GaitArchetype =
  | 'citizen'
  | 'boss'
  | 'gangster'
  | 'beatCop'
  | 'fbi'
  | 'worker'
  | 'lady'
  | 'snitch'
  | 'panicked';

export type ArmCarryMode =
  | 'normal'
  | 'leftPocket'
  | 'rightLapelHolster'
  | 'dutyBelt'
  | 'handbagLeft'
  | 'panicGuard';

export const ARCHETYPE_CODE: Record<GaitArchetype, number> = {
  citizen: 0,
  boss: 1,
  gangster: 2,
  beatCop: 3,
  fbi: 4,
  worker: 5,
  lady: 6,
  snitch: 7,
  panicked: 8,
};

export const ARM_CARRY_CODE: Record<ArmCarryMode, number> = {
  normal: 0,
  leftPocket: 1,
  rightLapelHolster: 2,
  dutyBelt: 3,
  handbagLeft: 4,
  panicGuard: 5,
};

export interface GaitProfile {
  archetype: GaitArchetype;
  archetypeCode: number;
  armCarry: ArmCarryMode;
  armCarryCode: number;
  /** Stride length multiplier relative to `ACTOR_STRIDE_METRES`. */
  strideScale: number;
  /** Upper-body swagger / arm-swing multiplier encoded in `aGait.z`. */
  swaggerMod: number;
  /** Deterministic per-person phase [0, 2π) for breathing & observation head scans. */
  idlePhase: number;
}

const HOSTILE_GANG_ORDERS: ReadonlySet<OrderType> = new Set([
  'extort',
  'intimidate',
  'assault',
  'kill',
  'raid',
  'kidnap',
  'guardBusiness',
  'patrol',
  'driveBy',
  'ambush',
  'torch',
  'bomb',
  'hijack',
]);

const HOSTILE_STREET_ORDERS = new Set(['kill', 'assault', 'guard', 'patrol', 'tail']);

function hashBits(id: number, salt: number): number {
  let h = Math.imul((id | 0) ^ Math.imul(salt, 0x9e3779b9), 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

export function isHostileGangAssignment(w: WorldState, p: Person): boolean {
  if (p.streetOrder && HOSTILE_STREET_ORDERS.has(p.streetOrder.type)) return true;
  if (p.orderId != null) {
    const order = w.orders?.[p.orderId];
    if (order && order.state !== 'done' && order.state !== 'failed' && HOSTILE_GANG_ORDERS.has(order.type)) {
      return true;
    }
  }
  return false;
}

export interface GaitContextOptions {
  carrying?: boolean;
  weaponDrawn?: boolean;
  firefighting?: boolean;
}

/**
 * Deterministic 1930s role posture & gait resolver shared by both the GPU
 * `ActorLayer` crowd shader and close-up `CharacterMotion` 3D bone rigs.
 */
export function resolveGaitProfile(
  w: WorldState,
  p: Person,
  opts?: GaitContextOptions,
): GaitProfile {
  const idlePhase = ((hashBits(p.id, 17) % 6283) / 1000);
  const handsBusy = !!(opts?.carrying || opts?.weaponDrawn || opts?.firefighting);

  // Handcuffed / escorted detainee — restrained low arm swing & subdued posture
  if (p.status === 'arrested') {
    return buildProfile('snitch', 'leftPocket', 0.96, 0.22, idlePhase);
  }

  const nowAbs = w.week != null && w.minute != null ? campaignMinute(w) : 0;
  const underFire = p.underFireUntil != null && p.underFireUntil > nowAbs;
  const shocked = p.shockReaction?.week === w.week;
  const isLawOrEmergency =
    p.role === 'police' ||
    p.role === 'policeChief' ||
    p.role === 'fbi' ||
    p.role === 'fbiHead' ||
    p.role === 'firefighter';

  // 1. Panicked / Shocked Civilians fleeing gunfire or explosions
  if (p.gangId == null && !isLawOrEmergency && (shocked || underFire)) {
    return buildProfile('panicked', handsBusy ? 'normal' : 'panicGuard', 0.88, 1.25, idlePhase);
  }

  // 2. Syndicate Boss — calm upright authority, left hand resting in overcoat pocket
  const isBoss =
    p.role === 'boss' ||
    (p.gangId != null && w.gangs?.[p.gangId]?.bossId === p.id);
  if (isBoss) {
    return buildProfile('boss', handsBusy ? 'normal' : 'leftPocket', 1.06, 0.78, idlePhase);
  }

  // 3. Uniformed 1930s Beat Cop & Police Chief — squared shoulders, duty-belt elbow clearance, beat scan
  if (p.role === 'police' || p.role === 'policeChief') {
    return buildProfile('beatCop', handsBusy ? 'normal' : 'dutyBelt', 1.03, 0.80, idlePhase);
  }

  // 4. Federal G-Man / Bureau Agent — crisp, taut, disciplined athletic stride
  if (p.role === 'fbi' || p.role === 'fbiHead') {
    return buildProfile('fbi', 'normal', 1.04, 0.88, idlePhase);
  }

  // 5. Gangsters (Lieutenants & Hoods) — broad-shouldered swagger, pocket or lapel-holster carry
  const isGangEnforcer =
    p.role === 'lieutenant' ||
    p.role === 'hood' ||
    (p.gangId != null && p.role !== 'lawyer' && p.role !== 'accountant' && !p.female);
  if (isGangEnforcer) {
    let carry: ArmCarryMode = 'normal';
    if (!handsBusy) {
      if (isHostileGangAssignment(w, p)) {
        carry = 'rightLapelHolster';
      } else if ((hashBits(p.id, 31) & 1) === 0) {
        carry = 'leftPocket';
      }
    }
    return buildProfile('gangster', carry, 1.02, 1.35, idlePhase);
  }

  // 6. Underworld Snitch — hunched cautious shoulders & furtive street glances
  if (p.role === 'snitch') {
    const carry: ArmCarryMode = !handsBusy && (hashBits(p.id, 43) & 1) === 0 ? 'leftPocket' : 'normal';
    return buildProfile('snitch', carry, 0.95, 0.85, idlePhase);
  }

  // 7. 1930s Period Female Pedestrian — poised carriage, tucked elbows, optional handbag carry
  if (p.female) {
    const carry: ArmCarryMode = !handsBusy && (hashBits(p.id, 59) & 1) === 0 ? 'handbagLeft' : 'normal';
    return buildProfile('lady', carry, 0.93, 0.90, idlePhase);
  }

  // 8. Blue-Collar Worker & Firefighter — heavier forward lean & step bounce
  const isWorker =
    p.role === 'firefighter' ||
    (p.role === 'citizen' && Math.abs(p.id) % 3 !== 0);
  if (isWorker) {
    return buildProfile('worker', 'normal', 0.98, 1.12, idlePhase);
  }

  // 9. Suit/Fedora Male Citizen, Lawyer, Accountant, Reporter, Mayor, Judge
  const citizenCarry: ArmCarryMode = !handsBusy && (hashBits(p.id, 73) & 3) === 0 ? 'leftPocket' : 'normal';
  return buildProfile('citizen', citizenCarry, 1.0, 0.95, idlePhase);
}

function buildProfile(
  archetype: GaitArchetype,
  armCarry: ArmCarryMode,
  strideScale: number,
  swaggerMod: number,
  idlePhase: number,
): GaitProfile {
  return {
    archetype,
    archetypeCode: ARCHETYPE_CODE[archetype],
    armCarry,
    armCarryCode: ARM_CARRY_CODE[armCarry],
    strideScale,
    swaggerMod,
    idlePhase,
  };
}

/**
 * Packs slow pause-safe scan wave `[-1, +1]` and smooth corner `turnLean` `[-0.12, +0.12]`
 * into a single non-zero `aGait.w` float for the GPU vertex shader.
 */
export function packGaitAux(simClock: number, idlePhase: number, turnLean: number, archetype: GaitArchetype): number {
  const rate = archetype === 'snitch' ? 3.1 : archetype === 'beatCop' ? 2.5 : 2.1;
  const wave = Math.sin(simClock * rate + idlePhase); // [-1, +1]
  const quantWave = Math.round(Math.max(0, Math.min(250, (wave * 0.5 + 0.5) * 250)));
  const clampedLean = Math.max(-0.12, Math.min(0.12, turnLean));
  const fracLean = Math.max(0.01, Math.min(0.99, (clampedLean + 0.15) / 0.30));
  return quantWave + fracLean;
}
