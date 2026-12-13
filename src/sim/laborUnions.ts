import { campaignMinute, FULL_DAY_MINUTES } from './calendar';
import { createPerson } from './citygen';
import { BUILDING_BY_ID } from './data/buildings';
import { buildingList, peopleList } from './entityLists';
import { addMessage } from './events';
import { payCash, receiveCash } from './finances';
import { Rng } from './rng';
import type { ApiResult } from './api/types';
import type { Building, ID, Person, Vec2, WorldState } from './types';
import { buildingDoor, buildingName, dist } from './world';

export const WILDCAT_STRIKE_COST = 600;
export const WILDCAT_STRIKE_HOURS = 48;
export const WILDCAT_STRIKE_MINUTES = WILDCAT_STRIKE_HOURS * 60;
export const UNION_STRIKE_COOLDOWN_HOURS = 72;
export const UNION_STRIKE_COOLDOWN_MINUTES = 3 * FULL_DAY_MINUTES;
export const STRIKE_SETTLEMENT_COST = 900;
export const STRIKE_SETTLEMENT_PAYOUT = 450;
export const UNION_EMBARGO_TARIFF = 0.35;
export const UNION_INDUSTRIAL_EXTORT_BONUS = 0.18;
export const UNION_RECRUIT_SKILL_BONUS = 0.6;

export type UnionActionResult = ApiResult & { reason?: string };

const unionOk = (message?: string): UnionActionResult => ({ ok: true, message });
const unionFail = (reason: string): UnionActionResult => ({ ok: false, error: reason, reason });

function hash32(x: number): number {
  let h = x | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

export function isTradeUnion(b: Building | null | undefined): b is Building {
  if (!b || b.state === 'destroyed') return false;
  return b.typeId === 'tradeUnion' || BUILDING_BY_ID[b.typeId]?.special === 'union';
}

export function tradeUnions(w: WorldState): Building[] {
  return buildingList(w)
    .filter((b) => isTradeUnion(b))
    .sort((a, b) => a.id - b.id);
}

/**
 * Seats a fresh independent Union Boss whenever an unowned `tradeUnion` loses its
 * proprietor (`Kill` / `Drive-By`), resetting old bribes and sweetheart deals so
 * rival syndicates can break an enemy's labor grip.
 */
export function ensureUnionBossSeated(
  w: WorldState,
  union: Building,
  resetSweetheartDeal = false,
): Person | null {
  if (!isTradeUnion(union)) return null;
  if (union.ownerPersonId != null) {
    const existing = w.people[union.ownerPersonId];
    if (existing && existing.status !== 'dead') return existing;
  }
  if (union.ownerGangId != null) return null;
  const lot = w.lots[union.lotId];
  if (!lot) return null;
  const localRng = new Rng(
    hash32(
      w.options.seed ^
        Math.imul(union.id, 0x9e3779b9) ^
        Math.imul(w.nextId + 17, 0x85ebca6b),
    ),
  );
  const freshBoss = createPerson(w, localRng, 'owner', { ...lot.center }, {
    buildingId: union.id,
    quality: 1.1,
  });
  freshBoss.bribedBy = null;
  union.ownerPersonId = freshBoss.id;
  if (resetSweetheartDeal) {
    union.protection = null;
    delete union.embargoGangId;
  }
  return freshBoss;
}

/**
 * Who holds sway over a `tradeUnion` Labor Hall:
 *  1. Direct ownership (`union.ownerGangId`), OR
 *  2. Active protection / "sweetheart arrangement" (`union.protection?.gangId` and not refusing), OR
 *  3. Bought Union Boss (`w.people[union.ownerPersonId].bribedBy === gangId`).
 */
export function controllingUnionGangId(w: WorldState, union: Building | null | undefined): ID | null {
  if (!isTradeUnion(union) || union.state === 'ceased') return null;
  if (union.ownerGangId != null) {
    const ownerGang = w.gangs[union.ownerGangId];
    if (ownerGang && !ownerGang.eliminated) return union.ownerGangId;
  }
  if (union.protection?.gangId != null && !union.protection.refusing) {
    const protGang = w.gangs[union.protection.gangId];
    if (protGang && !protGang.eliminated) return union.protection.gangId;
  }
  const boss = union.ownerPersonId != null ? w.people[union.ownerPersonId] : null;
  if (boss && boss.status !== 'dead' && boss.bribedBy != null) {
    const briber = w.gangs[boss.bribedBy];
    if (briber && !briber.eliminated) return boss.bribedBy;
  }
  return null;
}

export function controlledUnionsOf(w: WorldState, gangId: ID): Building[] {
  return tradeUnions(w).filter((u) => controllingUnionGangId(w, u) === gangId);
}

/** Count standing industrial workplaces within `radiusBlocks` (Chebyshev) of `union`. */
export function nearbyIndustrialCountForUnion(w: WorldState, union: Building, radiusBlocks = 6): number {
  const origin = w.blocks[w.blocks[union.blockId]?.layout?.mergedInto ?? union.blockId] ?? w.blocks[union.blockId];
  if (!origin) return 0;
  let count = 0;
  for (const b of buildingList(w)) {
    if (b.id === union.id || b.state === 'destroyed' || b.cls !== 'industrial') continue;
    const blk = w.blocks[w.blocks[b.blockId]?.layout?.mergedInto ?? b.blockId] ?? w.blocks[b.blockId];
    if (!blk) continue;
    if (Math.max(Math.abs(blk.gx - origin.gx), Math.abs(blk.gy - origin.gy)) <= radiusBlocks) {
      count++;
    }
  }
  return count;
}

/** Weekly illegal Union Welfare Fund Skim: `$450 + $35 * nearbyIndustrialCount`, capped at `$1,150/wk`. */
export function weeklyUnionDuesSkim(w: WorldState, union: Building): number {
  const industrialCount = nearbyIndustrialCountForUnion(w, union, 6);
  return Math.min(1150, 450 + 35 * industrialCount);
}

/** `+18%` industrial extortion leverage within 10 blocks of any `tradeUnion` controlled by `gangId`. */
export function hasUnionIndustrialLeverage(w: WorldState, gangId: ID, building: Building): boolean {
  if (building.cls !== 'industrial' || building.state === 'destroyed') return false;
  const targetBlk =
    w.blocks[w.blocks[building.blockId]?.layout?.mergedInto ?? building.blockId] ?? w.blocks[building.blockId];
  if (!targetBlk) return false;
  for (const union of controlledUnionsOf(w, gangId)) {
    const uBlk = w.blocks[w.blocks[union.blockId]?.layout?.mergedInto ?? union.blockId] ?? w.blocks[union.blockId];
    if (!uBlk) continue;
    if (Math.max(Math.abs(uBlk.gx - targetBlk.gx), Math.abs(uBlk.gy - targetBlk.gy)) <= 10) {
      return true;
    }
  }
  return false;
}

/** Active dock & rail export embargo against `exportingGangId`, if any rival-controlled union hall enforces one. */
export function activeEmbargoControllerAgainst(
  w: WorldState,
  exportingGangId: ID,
): { union: Building; controllerGangId: ID } | null {
  for (const union of tradeUnions(w)) {
    if (union.embargoGangId !== exportingGangId) continue;
    const controllerGangId = controllingUnionGangId(w, union);
    if (controllerGangId == null || controllerGangId === exportingGangId) continue;
    return { union, controllerGangId };
  }
  return null;
}

export function setUnionEmbargo(
  w: WorldState,
  gangId: ID,
  unionId: ID,
  rivalGangId: ID | null,
): UnionActionResult {
  const gang = w.gangs[gangId];
  if (!gang || gang.eliminated) return unionFail('No such syndicate.');
  const union = w.buildings[unionId];
  if (!isTradeUnion(union)) return unionFail('That building is not a Trade Union hall.');
  if (controllingUnionGangId(w, union) !== gangId) {
    return unionFail('Your syndicate does not control this Trade Union hall.');
  }
  if (rivalGangId == null) {
    delete union.embargoGangId;
    return unionOk(`Lifted the waterfront & rail embargo at ${buildingName(w, union.id)}.`);
  }
  const rival = w.gangs[rivalGangId];
  if (!rival || rival.eliminated || rival.id === gangId) {
    return unionFail('Choose an active rival syndicate to embargo.');
  }
  union.embargoGangId = rivalGangId;
  return unionOk(
    `Waterfront & rail embargo ordered against ${rival.name}: 35% union pier tariff on their liquor & stolen exports.`,
  );
}

export function isBuildingOnStrike(w: WorldState, b: Building | null | undefined): boolean {
  if (!b || b.state === 'destroyed') return false;
  const now = campaignMinute(w);
  if ((b.strikeUntil ?? 0) > now) return true;
  if (b.frontId != null) {
    const front = w.buildings[b.frontId];
    if (front && (front.strikeUntil ?? 0) > now) return true;
  }
  if (b.hidesId != null) {
    const hidden = w.buildings[b.hidesId];
    if (hidden && (hidden.strikeUntil ?? 0) > now) return true;
  }
  return false;
}

export function strikeMinutesRemaining(w: WorldState, b: Building | null | undefined): number {
  if (!b || b.state === 'destroyed') return 0;
  const now = campaignMinute(w);
  let until = b.strikeUntil ?? 0;
  if (b.frontId != null) until = Math.max(until, w.buildings[b.frontId]?.strikeUntil ?? 0);
  if (b.hidesId != null) until = Math.max(until, w.buildings[b.hidesId]?.strikeUntil ?? 0);
  return Math.max(0, until - now);
}

export function strikeSponsorGangId(w: WorldState, b: Building | null | undefined): ID | null {
  if (!b || !isBuildingOnStrike(w, b)) return null;
  if (b.strikeByGangId != null) return b.strikeByGangId;
  if (b.frontId != null && w.buildings[b.frontId]?.strikeByGangId != null) {
    return w.buildings[b.frontId].strikeByGangId ?? null;
  }
  if (b.hidesId != null && w.buildings[b.hidesId]?.strikeByGangId != null) {
    return w.buildings[b.hidesId].strikeByGangId ?? null;
  }
  return null;
}

export function unionCooldownMinutesRemaining(w: WorldState, union: Building): number {
  return Math.max(0, (union.unionCooldownUntil ?? 0) - campaignMinute(w));
}

export function readyUnionForWildcatStrike(w: WorldState, gangId: ID): Building | null {
  const now = campaignMinute(w);
  return controlledUnionsOf(w, gangId).find((u) => (u.unionCooldownUntil ?? 0) <= now) ?? null;
}

/**
 * Eligible Wildcat Strike targets:
 *  - Any standing industrial workplace (`cls === 'industrial'`, excluding `tradeUnion`, `docks`, `railroad`)
 *    not owned by `gangId`; OR
 *  - An illegal `brewery` / `moonshineStill` fronted by an industrial building not owned by `gangId`.
 */
export function isEligibleWildcatStrikeTarget(w: WorldState, gangId: ID, b: Building | null | undefined): boolean {
  if (!b || b.state === 'destroyed' || b.cls === 'empty') return false;
  if (isBuildingOnStrike(w, b)) return false;
  const special = BUILDING_BY_ID[b.typeId]?.special;
  if (special === 'union' || special === 'docks' || special === 'railroad') return false;
  if (b.ownerGangId === gangId) return false;

  if (b.cls === 'industrial') return true;
  if (b.typeId === 'brewery' || b.typeId === 'moonshineStill') {
    const front = b.frontId != null ? w.buildings[b.frontId] : null;
    if (front && front.state !== 'destroyed' && front.cls === 'industrial' && front.ownerGangId !== gangId) {
      return true;
    }
  }
  return false;
}

function primaryStreetStrikeSite(w: WorldState, b: Building): Building {
  if (b.cls === 'illegal' && b.frontId != null) {
    const front = w.buildings[b.frontId];
    if (front && front.state !== 'destroyed') return front;
  }
  return b;
}

export function clearBuildingStrikeState(w: WorldState, b: Building): void {
  delete b.strikeUntil;
  delete b.strikeByGangId;
  if (b.frontId != null && w.buildings[b.frontId]) {
    delete w.buildings[b.frontId].strikeUntil;
    delete w.buildings[b.frontId].strikeByGangId;
  }
  if (b.hidesId != null && w.buildings[b.hidesId]) {
    delete w.buildings[b.hidesId].strikeUntil;
    delete w.buildings[b.hidesId].strikeByGangId;
  }
}

export function callWildcatStrike(
  w: WorldState,
  gangId: ID,
  targetBuildingId: ID,
): UnionActionResult {
  const gang = w.gangs[gangId];
  if (!gang || gang.eliminated) return unionFail('No such syndicate.');
  const target = w.buildings[targetBuildingId];
  if (!target || target.state === 'destroyed') return unionFail('That premises no longer stands.');
  if (isBuildingOnStrike(w, target)) return unionFail('Workers at that site are already out on a wildcat strike.');
  if (target.ownerGangId === gangId) return unionFail('You would not call a walkout on your own plant.');
  if (!isEligibleWildcatStrikeTarget(w, gangId, target)) {
    return unionFail('Wildcat strikes can only be called on rival or independent industrial plants and industrial brewery fronts.');
  }
  const controlled = controlledUnionsOf(w, gangId);
  if (!controlled.length) {
    return unionFail('You must control a Trade Union hall (via Extort, Buy Premises, or Bribe) to call a strike.');
  }
  const union = readyUnionForWildcatStrike(w, gangId);
  if (!union) {
    const waitHours = Math.max(1, Math.ceil(Math.min(...controlled.map((u) => unionCooldownMinutesRemaining(w, u))) / 60));
    return unionFail(`Your Trade Union hall is cooling down (${waitHours}h until next strike call).`);
  }
  if (gang.cash < WILDCAT_STRIKE_COST) {
    return unionFail(`Calling a wildcat strike requires a $${WILDCAT_STRIKE_COST.toLocaleString('en-US')} strike fund.`);
  }

  payCash(w, gang, 'purchases', WILDCAT_STRIKE_COST);
  const now = campaignMinute(w);
  const until = now + WILDCAT_STRIKE_MINUTES;
  union.unionCooldownUntil = now + UNION_STRIKE_COOLDOWN_MINUTES;

  const streetSite = primaryStreetStrikeSite(w, target);
  streetSite.strikeUntil = until;
  streetSite.strikeByGangId = gangId;
  target.strikeUntil = until;
  target.strikeByGangId = gangId;
  if (streetSite.hidesId != null && w.buildings[streetSite.hidesId]) {
    const hidden = w.buildings[streetSite.hidesId];
    hidden.strikeUntil = until;
    hidden.strikeByGangId = gangId;
  }

  const label = buildingName(w, streetSite.id);
  const door = buildingDoor(w, streetSite);
  const victimGangId = streetSite.ownerGangId ?? target.ownerGangId ?? streetSite.protection?.gangId ?? null;
  if (victimGangId != null && victimGangId !== gangId && w.gangs[victimGangId]?.isPlayer) {
    addMessage(
      w,
      'failed',
      `Wildcat walkout! ${gang.name}'s union delegates pulled the workers out at ${label} for 48 hours.`,
      door,
      null,
      undefined,
      streetSite.id,
    );
  }
  if (gang.isPlayer) {
    addMessage(
      w,
      'waiting',
      `Picket line up at ${label}: operations and shipments halted for 48 hours.`,
      door,
      null,
      undefined,
      streetSite.id,
    );
  }
  return unionOk(`Called a 48-hour wildcat strike on ${label} ($${WILDCAT_STRIKE_COST} strike fund).`);
}

export function settleWildcatStrike(
  w: WorldState,
  gangId: ID,
  targetBuildingId: ID,
): UnionActionResult {
  const gang = w.gangs[gangId];
  if (!gang || gang.eliminated) return unionFail('No such syndicate.');
  const target = w.buildings[targetBuildingId];
  if (!target || !isBuildingOnStrike(w, target)) {
    return unionFail('That premises is not currently on strike.');
  }
  if (gang.cash < STRIKE_SETTLEMENT_COST) {
    return unionFail(`Settling with the union delegates costs $${STRIKE_SETTLEMENT_COST.toLocaleString('en-US')}.`);
  }
  const sponsorId = strikeSponsorGangId(w, target);
  payCash(w, gang, 'purchases', STRIKE_SETTLEMENT_COST);
  if (sponsorId != null && sponsorId !== gangId && w.gangs[sponsorId] && !w.gangs[sponsorId].eliminated) {
    const sponsor = w.gangs[sponsorId];
    receiveCash(w, sponsor, 'illegal', STRIKE_SETTLEMENT_PAYOUT);
    if (sponsor.isPlayer) {
      addMessage(
        w,
        'waiting',
        `${gang.name} paid $${STRIKE_SETTLEMENT_COST.toLocaleString('en-US')} to settle the walkout at ${buildingName(w, target.id)} — your union skimmed $${STRIKE_SETTLEMENT_PAYOUT.toLocaleString('en-US')}!`,
        buildingDoor(w, primaryStreetStrikeSite(w, target)),
        null,
        undefined,
        target.id,
      );
    }
  }
  clearBuildingStrikeState(w, target);
  return unionOk(
    `Paid $${STRIKE_SETTLEMENT_COST.toLocaleString('en-US')} union settlement — workers at ${buildingName(w, target.id)} returned to their posts.`,
  );
}

/** Crew `Intimidate`, `Smash Up`, or `Assault` breaks an active picket line immediately. */
export function breakWildcatStrikeByForce(w: WorldState, target: Building | null | undefined): boolean {
  if (!target || !isBuildingOnStrike(w, target)) return false;
  const sponsorId = strikeSponsorGangId(w, target);
  const streetSite = primaryStreetStrikeSite(w, target);
  clearBuildingStrikeState(w, target);
  if (sponsorId != null && w.gangs[sponsorId]?.isPlayer) {
    addMessage(
      w,
      'combat',
      `Strikebreakers scattered your wildcat picket line outside ${buildingName(w, streetSite.id)}!`,
      buildingDoor(w, streetSite),
      null,
      undefined,
      streetSite.id,
    );
  }
  return true;
}

export function breakWildcatStrikeNearPerson(w: WorldState, victim: Person): Building | null {
  for (const b of buildingList(w)) {
    if (!isBuildingOnStrike(w, b)) continue;
    if (
      b.ownerPersonId === victim.id ||
      b.managerId === victim.id ||
      victim.buildingId === b.id ||
      dist(victim.pos, buildingDoor(w, b)) <= 12
    ) {
      if (breakWildcatStrikeByForce(w, b)) return b;
    }
  }
  return null;
}

export interface PicketAssignment {
  buildingId: ID;
  spot: Vec2;
}

const picketRosterCache = new WeakMap<WorldState, Map<ID, ID[]>>();
const picketCache = new WeakMap<WorldState, { stamp: number; byPerson: Map<ID, PicketAssignment> }>();

/**
 * Deterministic daytime (`07:00–19:00`) sidewalk picket lines outside active wildcat-struck
 * industrial sites: assigns 3–4 nearby active `citizen` walkers to pace peacefully along the kerb.
 */
export function picketAssignmentForCitizen(w: WorldState, personId: ID, clockMinute: number): PicketAssignment | null {
  if (clockMinute < 7 * 60 || clockMinute >= 19 * 60) return null;
  const now = campaignMinute(w);
  let cached = picketCache.get(w);
  if (!cached || cached.stamp !== now) {
    const byPerson = new Map<ID, PicketAssignment>();
    let rosters = picketRosterCache.get(w);
    if (!rosters) {
      rosters = new Map<ID, ID[]>();
      picketRosterCache.set(w, rosters);
    }
    const struckSites = buildingList(w).filter(
      (b) => b.cls !== 'illegal' && b.state !== 'destroyed' && (b.strikeUntil ?? 0) > now,
    );
    const activeSiteIds = new Set(struckSites.map((s) => s.id));
    for (const siteId of [...rosters.keys()]) {
      if (!activeSiteIds.has(siteId)) rosters.delete(siteId);
    }
    if (struckSites.length > 0) {
      const eligibleCitizen = (p: Person | undefined): p is Person =>
        !!p &&
        p.role === 'citizen' &&
        p.status === 'active' &&
        p.gangId == null &&
        !p.burningEscape &&
        !p.shockReaction;
      const citizens = peopleList(w).filter(eligibleCitizen);
      const used = new Set<ID>();
      for (const site of struckSites) {
        const door = buildingDoor(w, site);
        const center = w.lots[site.lotId]?.center ?? door;
        const dx = door.x - center.x;
        const dy = door.y - center.y;
        const len = Math.hypot(dx, dy) || 1;
        const tx = -dy / len;
        const ty = dx / len;
        const nx = dx / len;
        const ny = dy / len;

        const kept = (rosters.get(site.id) ?? []).filter((cid) => {
          if (used.has(cid)) return false;
          const cp = w.people[cid];
          return eligibleCitizen(cp);
        });
        for (const cid of kept) used.add(cid);

        if (kept.length < 4) {
          const effectivePos = (c: Person): Vec2 =>
            c.buildingId != null && w.buildings[c.buildingId]
              ? buildingDoor(w, w.buildings[c.buildingId])
              : c.pos;
          const score = (c: Person) => (c.buildingId == null ? 0 : 12) + dist(effectivePos(c), door);
          const recruits = citizens
            .filter((c) => !used.has(c.id))
            .sort((a, b) => score(a) - score(b) || a.id - b.id)
            .slice(0, 4 - kept.length);
          for (const c of recruits) {
            kept.push(c.id);
            used.add(c.id);
          }
        }
        rosters.set(site.id, kept);

        const phase = Math.floor(now / 6) % 2 === 0 ? 1 : -1;
        for (let i = 0; i < kept.length; i++) {
          const cid = kept[i];
          const baseOffset = (i - (kept.length - 1) * 0.5) * 1.45;
          const pace = phase * (i % 2 === 0 ? 0.55 : -0.55);
          const along = baseOffset + pace;
          byPerson.set(cid, {
            buildingId: site.id,
            spot: {
              x: door.x + tx * along + nx * 0.35,
              y: door.y + ty * along + ny * 0.35,
            },
          });
        }
      }
    }
    cached = { stamp: now, byPerson };
    picketCache.set(w, cached);
  }
  return cached.byPerson.get(personId) ?? null;
}
