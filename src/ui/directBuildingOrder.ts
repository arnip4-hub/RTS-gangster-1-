import { act, useGame } from '../app/store';
import { defaultOptions, issueOrder } from '../sim/api';
import { ORDERS } from '../sim/constants';
import {
  crewDriveBySeatCapacity,
  freeForDispatch,
  orderStaffing,
  readyForPlanning,
} from '../sim/orderStaffing';
import type { ID, OrderType, Team, WorldState } from '../sim/types';
import { buildingDoor, buildingName, dist } from '../sim/world';
import { buildingActions, type BuildingAction } from './buildingActions';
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

/**
 * Resolve the player Crew (`Team`) for a 1-click building order:
 * 1. Explicit `preferredTeamId` if valid for the player's gang
 * 2. Store `selectedTeamId` if valid
 * 3. Team owning any currently selected gang member (`selectedPersonIds`)
 * 4. Nearest idle player `Team` (falling back to the nearest valid player `Team`)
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
  if (validTeam(storeSelectedTeamId)) return storeSelectedTeamId;

  for (const pid of selectedPersonIds) {
    const p = w.people[pid];
    if (!p || p.gangId !== gangId) continue;
    if (validTeam(p.teamId)) return p.teamId;
    const ledTeamId = gang.teamIds.find((tid) => w.teams[tid]?.lieutenantId === pid);
    if (validTeam(ledTeamId)) return ledTeamId;
  }

  const candidates = gang.teamIds.filter((tid): tid is ID => validTeam(tid));
  if (!candidates.length) return gang.teamIds[0] ?? null;

  const idle = candidates.filter((tid) => isTeamIdle(w, w.teams[tid]));
  const pool = idle.length ? idle : candidates;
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
    return !!p && crewIds.includes(id) && readyForPlanning(w, p) && freeForDispatch(w, p);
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
