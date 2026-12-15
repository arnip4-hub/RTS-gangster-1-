import { selectableOrderSite } from '../app/orderSelection';
import { act, useGame } from '../app/store';
import { defaultOptions, issueOrder } from '../sim/api';
import { personHasActiveWarrant } from '../sim/caseEvidence';
import { ORDERS } from '../sim/constants';
import {
  crewDriveBySeatCapacity,
  freeForDispatch,
  orderStaffing,
  readyForPlanning,
} from '../sim/orderStaffing';
import type { ID, OrderType, Team, Vec2, WorldState } from '../sim/types';
import { allBuildings, buildingDoor, buildingName, dist } from '../sim/world';
import {
  activeCollectionTeamForBuilding,
  buildingActions,
  type BuildingAction,
} from './buildingActions';
import { prepareBuildingOrder } from './prepareBuildingOrder';

/** Single-site and proprietor orders that can be dispatched in 1 click without opening the Organizer Book. */
export const DIRECT_DISPATCH_TYPES: ReadonlySet<OrderType> = new Set<OrderType>([
  'extort',
  'collectProtection',
  'intimidate',
  'explore',
  'raid',
  'driveBy',
  'smashUp',
  'torch',
  'bomb',
  'buyPremises',
  'runBusiness',
  'export',
  'recruit',
  'bribe',
  'donate',
  'guardBusiness',
  'patrol',
  'ambush',
  'assault',
  'kidnap',
  'kill',
]);

export function isDirectDispatchSupported(action: Pick<BuildingAction, 'type'>): boolean {
  return DIRECT_DISPATCH_TYPES.has(action.type);
}

function isTeamIdle(w: WorldState, team: Team): boolean {
  return !team.orderIds.some((oid) => {
    const o = w.orders[oid];
    return o && (o.state === 'queued' || o.state === 'travelling' || o.state === 'executing' || o.state === 'waiting');
  });
}

function teamAnchorDistance(w: WorldState, team: Team, buildingId: ID): number {
  const b = w.buildings[buildingId];
  const lt = w.people[team.lieutenantId];
  if (!b || !lt) return Number.POSITIVE_INFINITY;
  return dist(lt.pos, buildingDoor(w, b));
}

function teamHasCleanDispatchableMember(w: WorldState, team: Team): boolean {
  return [team.lieutenantId, ...team.memberIds].some((id) => {
    const p = w.people[id];
    return !!p && readyForPlanning(w, p) && freeForDispatch(w, p) && !personHasActiveWarrant(w, id);
  });
}

function teamHasAnyCleanMember(w: WorldState, team: Team): boolean {
  return [team.lieutenantId, ...team.memberIds].some((id) => {
    const p = w.people[id];
    return !!p && readyForPlanning(w, p) && !personHasActiveWarrant(w, id);
  });
}

/**
 * Resolve the player Crew (`Team`) for a 1-click building order:
 * 1. Explicit `preferredTeamId` if valid for the player's gang
 * 2. Store `selectedTeamId` if valid (and has at least 1 clean member, unless no crew does)
 * 3. Team owning any currently selected gang member (`selectedPersonIds`)
 * 4. Nearest idle player `Team` with a clean member (falling back to nearest valid player `Team`)
 */
export function resolveDirectDispatchTeamId(
  w: WorldState,
  gangId: ID,
  buildingId: ID,
  preferredTeamId: ID | null = null,
  selectedPersonIds: readonly ID[] = [],
  storeSelectedTeamId: ID | null = null,
): ID | null {
  const gang = w.gangs[gangId];
  if (!gang) return null;
  const validTeam = (tid: ID | null | undefined): tid is ID =>
    tid != null &&
    gang.teamIds.includes(tid) &&
    w.teams[tid]?.gangId === gangId &&
    (() => {
      const lt = w.people[w.teams[tid].lieutenantId];
      return !!lt && !['dead', 'jailed', 'kidnapped'].includes(lt.status);
    })();

  if (validTeam(preferredTeamId)) return preferredTeamId;

  const candidates = gang.teamIds.filter((tid): tid is ID => validTeam(tid));
  const anyCrewHasClean = candidates.some((tid) => teamHasAnyCleanMember(w, w.teams[tid]));

  if (
    validTeam(storeSelectedTeamId) &&
    (!anyCrewHasClean || teamHasAnyCleanMember(w, w.teams[storeSelectedTeamId]))
  ) {
    return storeSelectedTeamId;
  }

  for (const pid of selectedPersonIds) {
    const p = w.people[pid];
    if (!p || p.gangId !== gangId) continue;
    if (
      validTeam(p.teamId) &&
      (!anyCrewHasClean || teamHasAnyCleanMember(w, w.teams[p.teamId]))
    ) {
      return p.teamId;
    }
    const ledTeamId = gang.teamIds.find((tid) => w.teams[tid]?.lieutenantId === pid);
    if (
      validTeam(ledTeamId) &&
      (!anyCrewHasClean || teamHasAnyCleanMember(w, w.teams[ledTeamId]))
    ) {
      return ledTeamId;
    }
  }

  if (!candidates.length) return gang.teamIds[0] ?? null;

  const cleanFree = candidates.filter((tid) => teamHasCleanDispatchableMember(w, w.teams[tid]));
  const cleanAny = candidates.filter((tid) => teamHasAnyCleanMember(w, w.teams[tid]));
  const cleanPool = cleanFree.length ? cleanFree : cleanAny.length ? cleanAny : candidates;
  const idle = cleanPool.filter((tid) => isTeamIdle(w, w.teams[tid]));
  const pool = idle.length ? idle : cleanPool;
  pool.sort(
    (a, b) =>
      teamAnchorDistance(w, w.teams[a], buildingId) - teamAnchorDistance(w, w.teams[b], buildingId) || a - b,
  );
  return pool[0] ?? null;
}

const SINGLE_MANPOWER_ERRANDS: ReadonlySet<OrderType> = new Set<OrderType>([
  'explore',
  'buyPremises',
  'donate',
  'bribe',
  'runBusiness',
  'collectProtection',
]);

const MULTI_MANPOWER_OPERATIONS: ReadonlySet<OrderType> = new Set<OrderType>([
  'raid',
  'smashUp',
  'torch',
  'bomb',
  'driveBy',
  'kill',
  'assault',
  'kidnap',
  'ambush',
  'patrol',
  'guardBusiness',
]);

function chooseDirectManpower(
  w: WorldState,
  team: Team,
  action: BuildingAction,
  selectedPersonIds: readonly ID[],
): number {
  const def = ORDERS[action.type];
  const crewIds = [team.lieutenantId, ...team.memberIds];
  const isDispatchable = (id: ID): boolean => {
    const p = w.people[id];
    return (
      !!p &&
      crewIds.includes(id) &&
      readyForPlanning(w, p) &&
      freeForDispatch(w, p) &&
      !personHasActiveWarrant(w, id)
    );
  };
  const selectedInTeam = selectedPersonIds.filter(isDispatchable);
  const totalActive = crewIds.filter(isDispatchable).length;
  const maxAllowed =
    action.type === 'driveBy'
      ? Math.max(1, Math.min(def.maxManpower, crewDriveBySeatCapacity(team), Math.max(1, totalActive)))
      : Math.max(1, Math.min(def.maxManpower, Math.max(1, totalActive)));

  const desired = SINGLE_MANPOWER_ERRANDS.has(action.type)
    ? 1
    : MULTI_MANPOWER_OPERATIONS.has(action.type)
      ? selectedInTeam.length > 0
        ? Math.min(maxAllowed, selectedInTeam.length)
        : action.type === 'driveBy'
          ? maxAllowed
          : Math.min(maxAllowed, Math.min(4, Math.max(2, totalActive)))
      : selectedInTeam.length > 0
        ? Math.min(maxAllowed, selectedInTeam.length)
        : 1;

  for (let mp = desired; mp >= 1; mp--) {
    const opts = defaultOptions({ ...action.opts, manpower: mp });
    if (!orderStaffing(w, team, { type: action.type, opts }, true).reason) {
      return mp;
    }
  }
  return 1;
}

/**
 * Commit a single-site or proprietor building order immediately in 1 click without opening
 * the Organizer Book or leaving the 3D street view. Multi-parameter orders (`setUpBusiness`,
 * `adjustProtection`) fall back cleanly to `prepareBuildingOrder`.
 */
export function dispatchBuildingOrderDirect(
  buildingId: ID,
  preferredTeamId: ID | null,
  action: BuildingAction,
): boolean {
  const state = useGame.getState();
  const sim = state.sim;
  if (!sim || !sim.world.buildings[buildingId]) return false;

  if (!isDirectDispatchSupported(action)) {
    const fallbackTeamId = resolveDirectDispatchTeamId(
      sim.world,
      sim.playerGang.id,
      buildingId,
      preferredTeamId,
      state.selectedPersonIds,
      state.selectedTeamId,
    );
    if (state.selectedBuildingId !== buildingId) state.selectBuilding(buildingId);
    return prepareBuildingOrder(buildingId, fallbackTeamId, action);
  }

  const w = sim.world;
  const gang = sim.playerGang;
  const teamId = resolveDirectDispatchTeamId(
    w,
    gang.id,
    buildingId,
    preferredTeamId,
    state.selectedPersonIds,
    state.selectedTeamId,
  );
  if (teamId == null || !w.teams[teamId]) {
    state.notify('Promote a lieutenant and form a crew before giving orders.');
    return false;
  }

  const available = buildingActions(w, gang.id, buildingId, teamId).some(
    (candidate) =>
      candidate.type === action.type &&
      candidate.personId === action.personId &&
      candidate.opts?.recruitKind === action.opts?.recruitKind,
  );
  if (!available) {
    state.notify('That order is no longer available at this site.');
    return false;
  }

  const team = w.teams[teamId];
  const manpower = chooseDirectManpower(w, team, action, state.selectedPersonIds);
  const res = act((s) =>
    issueOrder(s.world, s.playerGang.id, {
      teamId,
      type: action.type,
      ...(action.personId != null ? { personId: action.personId } : { buildingIds: [buildingId] }),
      opts: {
        ...action.opts,
        manpower,
        ...(action.type === 'bribe' && action.opts?.amount == null ? { amount: 1000 } : {}),
      },
    }),
  );
  if (!res) return false;
  if (!res.ok) {
    state.notify(res);
    return false;
  }

  state.selectTeam(teamId);
  const freshWorld = useGame.getState().sim?.world ?? w;
  const siteTitle = buildingName(freshWorld, buildingId);
  const targetTitle =
    action.personId != null ? freshWorld.people[action.personId]?.name ?? siteTitle : siteTitle;
  const orderLabel = action.opts?.recruitKind ? action.label : ORDERS[action.type].name;
  state.notify(`${team.name}: ${orderLabel} -> ${targetTitle}`);
  return true;
}

export interface SelectedBuildingProtectionInfo {
  status: 'paid' | 'refusing' | 'enRoute' | 'due';
  weekly: number;
  uncollectedWeeks: number;
  enRouteTeamName: string | null;
}

export interface ProtectionCollectionSummary {
  selected: SelectedBuildingProtectionInfo | null;
  uncoveredUnpaidIds: ID[];
  uncoveredTotalDue: number;
  uncoveredBlockIds: ID[];
  uncoveredBlockDue: number;
  inFlightCount: number;
}

function canonicalBlockId(w: WorldState, blockId: ID): ID {
  return w.blocks[blockId]?.layout?.mergedInto ?? blockId;
}

export function getProtectionCollectionSummary(
  w: WorldState,
  gangId: ID,
  selectedBuildingId?: ID | null,
): ProtectionCollectionSummary {
  const selectedBuilding =
    selectedBuildingId != null ? w.buildings[selectedBuildingId] : undefined;
  const selectedBlock =
    selectedBuilding != null ? canonicalBlockId(w, selectedBuilding.blockId) : null;

  let selected: SelectedBuildingProtectionInfo | null = null;
  if (selectedBuilding && selectedBuilding.protection?.gangId === gangId) {
    const prot = selectedBuilding.protection;
    const enRouteTeam = activeCollectionTeamForBuilding(w, gangId, selectedBuilding);
    const status: SelectedBuildingProtectionInfo['status'] =
      prot.collectedWeek === w.week
        ? 'paid'
        : prot.refusing
          ? 'refusing'
          : enRouteTeam != null
            ? 'enRoute'
            : 'due';
    selected = {
      status,
      weekly: prot.weekly,
      uncollectedWeeks: selectedBuilding.uncollectedWeeks ?? 0,
      enRouteTeamName: enRouteTeam?.name ?? null,
    };
  }

  const uncoveredUnpaidIds: ID[] = [];
  let uncoveredTotalDue = 0;
  const uncoveredBlockIds: ID[] = [];
  let uncoveredBlockDue = 0;
  let inFlightCount = 0;
  const collectDraft = { type: 'collectProtection' as const, opts: defaultOptions() };

  const buildings = [...allBuildings(w)].sort((a, b) => a.id - b.id);
  for (const b of buildings) {
    const prot = b.protection;
    if (
      !prot ||
      prot.gangId !== gangId ||
      prot.refusing ||
      prot.collectedWeek === w.week ||
      b.state === 'destroyed' ||
      b.state === 'empty' ||
      b.fbiClosedWeek != null
    ) {
      continue;
    }
    if (activeCollectionTeamForBuilding(w, gangId, b) != null) {
      inFlightCount++;
      continue;
    }
    if (!selectableOrderSite(w, gangId, collectDraft, b)) continue;
    uncoveredUnpaidIds.push(b.id);
    uncoveredTotalDue += prot.weekly;
    if (selectedBlock != null && canonicalBlockId(w, b.blockId) === selectedBlock) {
      uncoveredBlockIds.push(b.id);
      uncoveredBlockDue += prot.weekly;
    }
  }

  return {
    selected,
    uncoveredUnpaidIds,
    uncoveredTotalDue,
    uncoveredBlockIds,
    uncoveredBlockDue,
    inFlightCount,
  };
}

function orderCollectionRoute(w: WorldState, startPos: Vec2, buildingIds: readonly ID[]): ID[] {
  if (buildingIds.length <= 1) return [...buildingIds];
  const byBlock = new Map<ID, ID[]>();
  for (const bid of buildingIds) {
    const b = w.buildings[bid];
    if (!b) continue;
    const blk = canonicalBlockId(w, b.blockId);
    const list = byBlock.get(blk);
    if (list) list.push(bid);
    else byBlock.set(blk, [bid]);
  }

  const ordered: ID[] = [];
  let cursor = { ...startPos };

  while (byBlock.size > 0) {
    let bestBlock: ID | null = null;
    let bestBlockDist = Number.POSITIVE_INFINITY;
    for (const [blkId, ids] of byBlock.entries()) {
      for (const bid of ids) {
        const door = buildingDoor(w, w.buildings[bid]!);
        const d = dist(cursor, door);
        if (d < bestBlockDist || (d === bestBlockDist && (bestBlock == null || blkId < bestBlock))) {
          bestBlockDist = d;
          bestBlock = blkId;
        }
      }
    }
    if (bestBlock == null) break;
    const remainingInBlock = [...(byBlock.get(bestBlock) ?? [])];
    byBlock.delete(bestBlock);

    while (remainingInBlock.length > 0) {
      let bestIdx = 0;
      let bestDist = Number.POSITIVE_INFINITY;
      for (let i = 0; i < remainingInBlock.length; i++) {
        const bid = remainingInBlock[i]!;
        const door = buildingDoor(w, w.buildings[bid]!);
        const d = dist(cursor, door);
        if (
          d < bestDist ||
          (d === bestDist && bid < remainingInBlock[bestIdx]!)
        ) {
          bestDist = d;
          bestIdx = i;
        }
      }
      const chosenId = remainingInBlock.splice(bestIdx, 1)[0]!;
      ordered.push(chosenId);
      cursor = buildingDoor(w, w.buildings[chosenId]!);
    }
  }

  return ordered;
}

/**
 * 1-click sweep of all uncovered unpaid player-protected premises (either citywide or on one block)
 * without opening the Organizer Book.
 */
export function dispatchCollectUnpaidDirect(
  scope: 'all' | 'block',
  blockId?: ID | null,
  preferredTeamId?: ID | null,
): boolean {
  const state = useGame.getState();
  const sim = state.sim;
  if (!sim) return false;
  const w = sim.world;
  const gang = sim.playerGang;
  const summary = getProtectionCollectionSummary(w, gang.id, state.selectedBuildingId);

  let targetIds: ID[];
  if (scope === 'block') {
    const rawBlock =
      blockId ??
      (state.selectedBuildingId != null ? w.buildings[state.selectedBuildingId]?.blockId ?? null : null);
    if (rawBlock == null) return false;
    const mergedTarget = canonicalBlockId(w, rawBlock);
    targetIds = summary.uncoveredUnpaidIds.filter((bid) => {
      const b = w.buildings[bid];
      return !!b && canonicalBlockId(w, b.blockId) === mergedTarget;
    });
  } else {
    targetIds = summary.uncoveredUnpaidIds;
  }

  if (!targetIds.length) {
    state.notify(
      summary.inFlightCount > 0
        ? 'A crew is already collecting your unpaid protection.'
        : 'All compliant protection rackets are paid up this week.',
    );
    return false;
  }

  const anchorBuildingId = targetIds[0]!;
  const teamId = resolveDirectDispatchTeamId(
    w,
    gang.id,
    anchorBuildingId,
    preferredTeamId ?? null,
    state.selectedPersonIds,
    state.selectedTeamId,
  );
  if (teamId == null || !w.teams[teamId]) {
    state.notify('Promote a lieutenant and form a crew before giving orders.');
    return false;
  }

  const team = w.teams[teamId]!;
  const ltPos =
    w.people[team.lieutenantId]?.pos ?? buildingDoor(w, w.buildings[anchorBuildingId]!);
  const orderedIds = orderCollectionRoute(w, ltPos, targetIds);
  const totalDue = orderedIds.reduce(
    (sum, bid) => sum + (w.buildings[bid]?.protection?.weekly ?? 0),
    0,
  );

  const res = act((s) =>
    issueOrder(s.world, s.playerGang.id, {
      teamId,
      type: 'collectProtection',
      buildingIds: orderedIds,
      opts: { manpower: 1 },
    }),
  );
  if (!res) return false;
  if (!res.ok) {
    state.notify(res);
    return false;
  }

  state.selectTeam(teamId);
  state.notify(
    `${team.name}: ${ORDERS.collectProtection.name} -> ${orderedIds.length} unpaid premises ($${totalDue})`,
  );
  return true;
}
