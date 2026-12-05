import type { IssueOrderInput } from '../api';
import type { AiDoctrine, Gang, ID, Person, WorldState } from '../types';
import { allBuildings } from '../world';
import { evaluateGangFinances } from './cfo';

export interface LiveJob {
  input: IssueOrderInput;
  siteId?: ID;
  blockId: ID;
  base: number;
}

export const ALL_AI_DOCTRINES: readonly AiDoctrine[] = ['bootlegger', 'syndicate', 'enforcer'];

export const DOCTRINE_LABELS: Record<AiDoctrine, string> = {
  bootlegger: 'Bootlegging & Freight',
  syndicate: 'High-Class Vice & Graft',
  enforcer: 'Street Muscle & Rackets',
};

export const DOCTRINE_SUMMARIES: Record<AiDoctrine, string> = {
  bootlegger: 'Vertical supply chains, service depots, cargo hijacking, and contraband freight.',
  syndicate: 'Downtown casinos & brothels, bought officials, and quiet courtroom interference.',
  enforcer: 'Contiguous protection rackets, heavy street crews, and nocturnal raids.',
};

const DOCTRINE_PERMUTATIONS: readonly (readonly [AiDoctrine, AiDoctrine, AiDoctrine])[] = [
  ['bootlegger', 'syndicate', 'enforcer'],
  ['bootlegger', 'enforcer', 'syndicate'],
  ['syndicate', 'bootlegger', 'enforcer'],
  ['syndicate', 'enforcer', 'bootlegger'],
  ['enforcer', 'bootlegger', 'syndicate'],
  ['enforcer', 'syndicate', 'bootlegger'],
];

function personalityDoctrineAffinity(personality: Gang['personality'], doctrine: AiDoctrine): number {
  if (doctrine === 'enforcer') {
    return personality === 'aggressive' ? 22 : personality === 'passive' ? -16 : 4;
  }
  if (doctrine === 'syndicate') {
    return personality === 'passive' ? 20 : personality === 'normal' ? 8 : -4;
  }
  return personality === 'normal' ? 12 : 4;
}

function deterministicSeedIndex(seed: number, modulus: number): number {
  const h = Math.imul((seed ^ 0x9e3779b9) >>> 0, 2654435761) >>> 0;
  return h % modulus;
}

/**
 * Deterministically assign diversified doctrines across all non-player gangs
 * without consuming `w.rng` (so existing RNG streams and save loads stay 100%
 * deterministic). In a standard 4-gang game, the 3 AI gangs always cover all
 * three archetypes (`'bootlegger'`, `'syndicate'`, `'enforcer'`).
 */
export function ensureGangDoctrines(w: WorldState): void {
  const rivals = Object.values(w.gangs)
    .filter((g) => !g.isPlayer)
    .sort((a, b) => a.id - b.id);
  if (!rivals.length) return;

  const seedOffset = deterministicSeedIndex(w.options.seed ?? 1, DOCTRINE_PERMUTATIONS.length);

  if (rivals.length === 3 && rivals.every((g) => g.doctrine == null)) {
    let bestPerm = DOCTRINE_PERMUTATIONS[seedOffset];
    let bestScore = -Infinity;
    for (let k = 0; k < DOCTRINE_PERMUTATIONS.length; k++) {
      const perm = DOCTRINE_PERMUTATIONS[(seedOffset + k) % DOCTRINE_PERMUTATIONS.length];
      const score =
        personalityDoctrineAffinity(rivals[0].personality, perm[0]) +
        personalityDoctrineAffinity(rivals[1].personality, perm[1]) +
        personalityDoctrineAffinity(rivals[2].personality, perm[2]);
      if (score > bestScore) {
        bestScore = score;
        bestPerm = perm;
      }
    }
    rivals[0].doctrine = bestPerm[0];
    rivals[1].doctrine = bestPerm[1];
    rivals[2].doctrine = bestPerm[2];
    return;
  }

  const used = new Set<AiDoctrine>(
    rivals.map((g) => g.doctrine).filter((d): d is AiDoctrine => d != null),
  );
  const baseOrder = DOCTRINE_PERMUTATIONS[seedOffset];
  for (let i = 0; i < rivals.length; i++) {
    const g = rivals[i];
    if (g.doctrine) continue;
    const unused = baseOrder.filter((d) => !used.has(d));
    const pool = unused.length ? unused : baseOrder;
    const chosen = [...pool].sort(
      (a, b) => personalityDoctrineAffinity(g.personality, b) - personalityDoctrineAffinity(g.personality, a),
    )[0];
    g.doctrine = chosen;
    used.add(chosen);
  }
}

/**
 * Pure deterministic doctrine lookup (`gang.doctrine` when present, or a
 * deterministic fallback derived from `w.options.seed`, `gang.id`, and
 * `gang.personality` without mutating state or reading hidden rival buildings).
 */
export function gangDoctrine(w: WorldState, gang: Gang): AiDoctrine {
  if (gang.doctrine) return gang.doctrine;
  const rivals = Object.values(w.gangs)
    .filter((g) => !g.isPlayer)
    .sort((a, b) => a.id - b.id);
  const idx = rivals.findIndex((g) => g.id === gang.id);
  const perm = DOCTRINE_PERMUTATIONS[deterministicSeedIndex(w.options.seed ?? 1, DOCTRINE_PERMUTATIONS.length)];
  if (idx >= 0 && idx < 3) return perm[idx];
  if (gang.personality === 'aggressive') return 'enforcer';
  if (gang.personality === 'passive') return 'syndicate';
  return perm[(gang.id >>> 0) % 3];
}

export const resolveGangDoctrine = gangDoctrine;

/**
 * Minimum cash cushion kept intact before discretionary legal/specialist/depot spending:
 * locks `committedOrderCash` + `operatingReserve` + 70% `ventureSavings` so in-flight
 * property orders and active venture savings are never cannibalized.
 */
export function gangOperatingReserve(w: WorldState, gang: Gang): number {
  const fin = evaluateGangFinances(w, gang);
  return fin.committedCash + fin.operatingReserve + fin.ventureSavings;
}

/**
 * Strategic value of defending or appealing for a gang member (`0..150`).
 * Bosses, Lieutenants, specialists, managers, and skilled veterans rank far
 * above low-skill disposable pool thugs.
 */
export function memberLegalValue(w: WorldState, gang: Gang, person: Person): number {
  if (person.id === gang.bossId || person.role === 'boss') return 145;
  if (
    person.role === 'lieutenant' ||
    gang.teamIds.some((tid) => w.teams[tid]?.lieutenantId === person.id)
  ) {
    return 98 + person.skills.organization * 4 + person.skills.firearms * 3;
  }
  if (
    person.id === gang.accountantId ||
    person.id === gang.lawyerId ||
    person.role === 'accountant' ||
    person.role === 'lawyer'
  ) {
    return 88 + person.skills.intelligence * 5;
  }
  const managesPremises = allBuildings(w).some(
    (b) => b.ownerGangId === gang.id && b.state !== 'destroyed' && b.managerId === person.id,
  );
  if (managesPremises) {
    return 72 + person.skills.business * 5;
  }
  const topCombatOrCraft = Math.max(
    person.skills.firearms,
    person.skills.intimidation,
    person.skills.stealth,
    person.skills.driving,
  );
  if (topCombatOrCraft >= 3.5 || person.skills.intelligence + person.skills.firearms >= 6) {
    return 64 + (person.skills.firearms + person.skills.intimidation) * 4;
  }
  return 24 + person.skills.firearms * 3;
}
