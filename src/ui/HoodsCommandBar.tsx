import type { ReactNode } from 'react';
import { act, useGame } from '../app/store';
import { bossDeploymentStatus } from '../app/streetRoster';
import { bossInsideOffice } from '../render/characterPresentation';
import {
  attachBossEscort,
  dismissBossEscort,
  returnToBase,
  setBossLayLow,
  stepBossOutside,
} from '../sim/api';
import { campaignMinute } from '../sim/calendar';
import { personHasActiveWarrant } from '../sim/caseEvidence';
import { ORDERS, VEHICLES, WEAPONS } from '../sim/constants';
import { buildingList } from '../sim/entityLists';
import { selectableCrewMemberIds } from '../sim/orderStaffing';
import { atOffice } from '../sim/transport';
import type { Gang, ID, OrderType, Person, Team, Vec2, WorldState } from '../sim/types';
import { allocateGangWeapons } from '../sim/weapons';
import { buildingDoor, buildingName } from '../sim/world';
import { HoodWeaponSelector } from './ArmoryRosterModal';
import { Icon } from './common';
import { Portrait } from './Portrait';

export type HudCrewTabKey = 'boss' | 'pool' | 'guards' | `team:${number}`;

const ORDER_NAMES = {
  goTo: 'Moving',
  enterBuilding: 'Entering',
  hideOut: 'Going to ground',
  boardVehicle: 'Boarding car',
  pickUp: 'Picking up',
  guard: 'Guarding',
  patrol: 'Patrolling',
  tail: 'Tailing',
  kill: 'Attacking',
  assault: 'Assaulting',
} as const;

const SHORT_ORDER_TAG: Partial<Record<OrderType, string>> = {
  buyPremises: 'BUY',
  setUpBusiness: 'SET UP',
  runBusiness: 'MANAGE',
  collectProtection: 'COLLECT',
  adjustProtection: 'ADJUST',
  export: 'EXPORT',
  donate: 'DONATE',
  guardBusiness: 'GUARD',
  pressureWitness: 'PRESSURE',
  driveBy: 'DRIVE-BY',
  hijack: 'HIJACK',
};

function personDuty(w: WorldState, p: Person): string {
  if (p.status !== 'active') return p.status === 'beaten' ? 'Recovering' : p.status;
  if (p.tramTrip?.phase === 'riding') return 'Riding tram';
  if (p.tramTrip?.phase === 'waiting') return 'Waiting tram';
  if (p.layingLow && p.buildingId != null) return 'Laying low';
  const running = !p.inVehicle && !!(p.runMode || p.streetOrder?.running || p.sprintLeg);
  if (p.streetOrder) {
    if (p.streetOrder.type === 'hideOut' && p.buildingId != null) return 'Laying low';
    if (p.streetOrder.type === 'enterBuilding' && p.buildingId != null) return 'Inside';
    if (p.streetOrder.type === 'goTo' && running) return 'Sprinting';
    return ORDER_NAMES[p.streetOrder.type];
  }
  if (p.escortOfId != null) return running ? 'Escort (Run)' : 'Escorting Boss';
  if (p.assignedGuardBuildingId != null && w.buildings[p.assignedGuardBuildingId]) {
    return `Guard · ${buildingName(w, p.assignedGuardBuildingId)}`;
  }
  if (p.orderId != null && w.orders[p.orderId]) {
    const ord = w.orders[p.orderId];
    if (ord.state === 'waiting') return 'Waiting';
    return ORDERS[ord.type].name;
  }
  if (p.inVehicle && p.vehicleKey && w.vehicleFleet?.[p.vehicleKey]) {
    return `In ${VEHICLES[w.vehicleFleet[p.vehicleKey].kind].name}`;
  }
  if (p.dest) return running ? 'Running' : 'Travelling';
  if (p.buildingId != null || atOffice(w, p)) return p.runMode ? 'At HQ (Run)' : 'At HQ';
  return p.runMode ? 'Ready (Run)' : 'Ready';
}

export function activeCrewMemberIds(w: WorldState, gangId: ID, team: Team): ID[] {
  return [team.lieutenantId, ...team.memberIds].filter((id) => {
    const p = w.people[id];
    return !!p && p.gangId === gangId && p.status === 'active';
  });
}

/** Compact top-bar crew label using the lieutenant's first name without repeating `'s Crew`. */
export function compactCrewTabLabel(w: WorldState, team: Team): string {
  const lt = w.people[team.lieutenantId];
  const firstName = lt?.name.trim().split(/\s+/)[0];
  if (firstName) return firstName;
  const stripped = team.name.replace(/(?:'s|\u2019s)?\s+crew$/i, '').trim();
  return stripped || team.name;
}

export function crewTabStatus(w: WorldState, team: Team): { tag: string; inCombat: boolean } {
  const now = campaignMinute(w);
  const members = [team.lieutenantId, ...team.memberIds]
    .map((id) => w.people[id])
    .filter((p): p is Person => !!p && p.status === 'active');

  const inCombat = members.some(
    (p) => (p.underFireUntil ?? -1) >= now || p.closeCombat != null,
  );
  if (inCombat) return { tag: 'COMBAT', inCombat: true };

  for (const oid of team.orderIds) {
    const o = w.orders[oid];
    if (!o) continue;
    if (o.state === 'executing' || o.state === 'travelling' || o.state === 'waiting' || o.state === 'queued') {
      if (o.type === 'kill' && o.opts.hitApproach === 'stakeoutTail') {
        return { tag: 'STAKEOUT', inCombat: false };
      }
      if (o.state === 'waiting') {
        return { tag: 'WAIT', inCombat: false };
      }
      const tag = SHORT_ORDER_TAG[o.type] ?? ORDERS[o.type].name.toUpperCase();
      return { tag, inCombat: false };
    }
  }

  const streetLead = members.find((p) => p.streetOrder != null);
  if (streetLead?.streetOrder) {
    const st = streetLead.streetOrder.type;
    const tag =
      st === 'kill'
        ? streetLead.streetOrder.hitApproach === 'stakeoutTail'
          ? 'STAKEOUT'
          : 'ATTACK'
        : st === 'assault'
          ? 'ASSAULT'
          : st === 'guard'
            ? 'GUARD'
            : st === 'patrol'
              ? 'PATROL'
              : st === 'tail'
                ? 'TAIL'
                : st === 'hideOut'
                  ? 'HIDING'
                  : 'MOVING';
    return { tag, inCombat: false };
  }

  return { tag: 'IDLE', inCombat: false };
}

function gangHqDoor(w: WorldState, gang: Gang): Vec2 | null {
  const hq =
    buildingList(w).find((b) => b.ownerGangId === gang.id && b.isHQ && b.state !== 'destroyed') ??
    buildingList(w).find((b) => b.ownerGangId === gang.id && b.typeId === 'office' && b.state !== 'destroyed');
  return hq ? buildingDoor(w, hq) : null;
}

function personCameraPoint(w: WorldState, gang: Gang, p: Person): Vec2 {
  if (p.buildingId != null && w.buildings[p.buildingId]) {
    return buildingDoor(w, w.buildings[p.buildingId]);
  }
  if (atOffice(w, p)) {
    return gangHqDoor(w, gang) ?? { x: p.pos.x, y: p.pos.y };
  }
  return { x: p.pos.x, y: p.pos.y };
}

function applyRosterSelection(ids: ID[]): void {
  const state = useGame.getState();
  if (state.selectedBuildingId != null) {
    state.selectPeopleForBuilding(ids);
  } else {
    state.selectPeople(ids);
  }
}

/**
 * Select a top-bar Crew / Boss / Pool / Guards tab, putting all active members of that
 * tab into `selectedPersonIds` (including members waiting indoors at HQ!), and optionally
 * centering the 3D camera on the group lead (or HQ doorway when indoors).
 */
export function selectCrewTab(
  tab: HudCrewTabKey,
  opts: { centerCamera?: boolean } = {},
): ID[] {
  const state = useGame.getState();
  const sim = state.sim;
  if (!sim) return [];
  const w = sim.world;
  const gang = sim.playerGang;

  if (tab === 'boss') {
    const bossInfo = bossDeploymentStatus(w, gang);
    const boss = bossInfo.boss;
    const ids = boss && boss.status !== 'dead' ? [boss.id, ...bossInfo.escortIds] : [];
    applyRosterSelection(ids);
    useGame.setState({ hudCrewTab: 'boss' });
    if (opts.centerCamera && boss) {
      state.requestCamera(personCameraPoint(w, gang, boss));
    }
    return ids;
  }

  if (tab === 'pool') {
    const activeIds = gang.poolIds.filter((id) => {
      const p = w.people[id];
      return !!p && p.gangId === gang.id && p.status === 'active';
    });
    const cleanIds = activeIds.filter((id) => !personHasActiveWarrant(w, id));
    const ids = cleanIds.length > 0 ? cleanIds : activeIds;
    applyRosterSelection(ids);
    useGame.setState({ hudCrewTab: 'pool' });
    if (opts.centerCamera) {
      const lead = ids.length ? w.people[ids[0]] : null;
      const target = lead ? personCameraPoint(w, gang, lead) : gangHqDoor(w, gang);
      if (target) state.requestCamera(target);
    }
    return ids;
  }

  if (tab === 'guards') {
    const ids = (gang.guardPoolIds ?? []).filter((id) => {
      const p = w.people[id];
      return !!p && p.gangId === gang.id && p.status === 'active';
    });
    applyRosterSelection(ids);
    useGame.setState({ hudCrewTab: 'guards' });
    if (opts.centerCamera) {
      const lead = ids.length ? w.people[ids[0]] : null;
      const target = lead ? personCameraPoint(w, gang, lead) : gangHqDoor(w, gang);
      if (target) state.requestCamera(target);
    }
    return ids;
  }

  const teamId = Number(tab.slice(5));
  const team = gang.teamIds.includes(teamId) ? w.teams[teamId] : null;
  if (!team) return [];
  const ids = selectableCrewMemberIds(w, gang.id, team);
  state.selectTeam(team.id);
  applyRosterSelection(ids);
  useGame.setState({ hudCrewTab: `team:${team.id}` });
  if (opts.centerCamera) {
    const lead =
      (ids.includes(team.lieutenantId) && w.people[team.lieutenantId]?.status === 'active'
        ? w.people[team.lieutenantId]
        : ids.length
          ? w.people[ids[0]]
          : w.people[team.lieutenantId]) ?? null;
    const target = lead ? personCameraPoint(w, gang, lead) : gangHqDoor(w, gang);
    if (target) state.requestCamera(target);
  }
  return ids;
}

/** Select `gang.teamIds[oneBasedIndex - 1]` (keys `1`..`8`), including indoor HQ crews. */
export function selectCrewByNumber(
  oneBasedIndex: number,
  opts: { centerCamera?: boolean } = {},
): ID[] {
  const sim = useGame.getState().sim;
  if (!sim) return [];
  const teamId = sim.playerGang.teamIds[oneBasedIndex - 1];
  if (teamId == null || !sim.world.teams[teamId]) return [];
  return selectCrewTab(`team:${teamId}`, opts);
}

/** Toggle a floating TaggedWindow (`Pin Watch [T]`) for the currently active selected character. */
export function toggleSelectedPersonWatch(): boolean {
  const state = useGame.getState();
  const sim = state.sim;
  if (!sim || sim.world.phase !== 'week') return false;
  const candidateId =
    state.selectedPersonId ??
    state.selectedPersonIds[state.selectedPersonIds.length - 1] ??
    null;
  if (candidateId == null) return false;
  const person = sim.world.people[candidateId];
  if (!person || bossInsideOffice(person)) return false;
  if (state.taggedPersonIds.includes(candidateId)) {
    state.closeTaggedPerson(candidateId);
  } else {
    state.tagPerson(candidateId);
  }
  return true;
}

/**
 * Renders:
 * 1. Top-Bar Center Strip: Horizontal brass-trimmed Crew Tabs (`[Boss]`, `[1] Crew 1 · STATUS (N)`, ..., `[P] Pool`, `[G] Guards`)
 * 2. Focused ~188px Left Sidebar: Active Crew Member Cards with health/status/weapon selector, `Pin Watch [T]`, and the Tactical Minimap footer.
 */
export function HoodsCommandBar({ sidebarFooter }: { sidebarFooter?: ReactNode }) {
  const sim = useGame((s) => s.sim)!;
  const selectedTeamId = useGame((s) => s.selectedTeamId);
  const hudCrewTab = useGame((s) => s.hudCrewTab);
  const selectedIds = useGame((s) => s.selectedPersonIds);
  const selectedPersonId = useGame((s) => s.selectedPersonId);
  const taggedIds = useGame((s) => s.taggedPersonIds);
  const organizerOpen = useGame((s) => s.organizerOpen);
  const activePick = useGame((s) => s.pickMode);
  useGame((s) => s.version);

  const game = useGame.getState;
  const w = sim.world;
  const gang = sim.playerGang;
  const bossInfo = bossDeploymentStatus(w, gang);
  const boss = bossInfo.boss;
  const loadout = allocateGangWeapons(w, gang.id);

  // Resolve active tab cleanly even on initial load or after team changes
  const defaultTeamId =
    selectedTeamId != null && gang.teamIds.includes(selectedTeamId)
      ? selectedTeamId
      : gang.teamIds[0] ?? null;
  const activeTab: HudCrewTabKey = (() => {
    if (hudCrewTab === 'boss' || hudCrewTab === 'pool') return hudCrewTab;
    if (hudCrewTab === 'guards' && Array.isArray(gang.guardPoolIds)) return 'guards';
    if (hudCrewTab?.startsWith('team:')) {
      const tid = Number(hudCrewTab.slice(5));
      if (gang.teamIds.includes(tid) && w.teams[tid]) return `team:${tid}`;
    }
    return defaultTeamId != null ? `team:${defaultTeamId}` : 'pool';
  })();

  const activeTeam =
    activeTab.startsWith('team:') ? w.teams[Number(activeTab.slice(5))] ?? null : null;

  const memberList: Person[] = (
    activeTab === 'boss'
      ? [gang.bossId, ...bossInfo.escortIds]
      : activeTab === 'pool'
        ? gang.poolIds
        : activeTab === 'guards'
          ? gang.guardPoolIds ?? []
          : activeTeam
            ? [activeTeam.lieutenantId, ...activeTeam.memberIds]
            : []
  )
    .map((id) => w.people[id])
    .filter((p): p is Person => !!p && p.gangId === gang.id && p.status !== 'dead');

  const activeTabTitle =
    activeTab === 'boss'
      ? '♛ Boss & Escort'
      : activeTab === 'pool'
        ? `HQ Pool (${memberList.length})`
        : activeTab === 'guards'
          ? `Guards (${memberList.length})`
          : activeTeam
            ? activeTeam.name
            : 'Roster';

  const bossSelected = !!boss && selectedIds.includes(boss.id);
  const watchTargetId =
    selectedPersonId ?? selectedIds[selectedIds.length - 1] ?? null;
  const watchTarget = watchTargetId != null ? w.people[watchTargetId] : null;
  const canPinWatch = !!watchTarget && !bossInsideOffice(watchTarget);
  const isWatchPinned = watchTargetId != null && taggedIds.includes(watchTargetId);

  const clickMemberCard = (
    p: Person,
    e: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean },
  ) => {
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      const next = selectedIds.includes(p.id)
        ? selectedIds.filter((id) => id !== p.id)
        : [...selectedIds, p.id];
      applyRosterSelection(next);
    } else {
      applyRosterSelection([p.id]);
    }
  };

  const bossQuickControls = boss && bossSelected && boss.status === 'active' && (
    <div className="boss-quick-actions" role="group" aria-label="Boss tactical actions">
      <div className="boss-quick-head">
        <span>♛ Boss Controls</span>
        <small>
          {bossInfo.statusLabel}
          {bossInfo.escortIds.length
            ? ` · +${bossInfo.escortIds.length} guard${bossInfo.escortIds.length === 1 ? '' : 's'}`
            : ''}
        </small>
      </div>
      {boss.buildingId != null ? (
        <>
          <button
            type="button"
            className="hood-action hood-action-boss"
            onClick={() => {
              const res = act((s) => stepBossOutside(s.world, s.playerGang.id));
              if (res) game().notify(res);
            }}
            title="Step out through the front door onto the pavement for direct RTS control"
          >
            Step Out onto Street
          </button>
          <button
            type="button"
            className="hood-action hood-action-boss"
            onClick={() => {
              const res = act((s) => attachBossEscort(s.world, s.playerGang.id, 2));
              if (res) {
                game().notify(res);
                if (res.ok && useGame.getState().sim) {
                  const fresh = bossDeploymentStatus(
                    useGame.getState().sim!.world,
                    useGame.getState().sim!.playerGang,
                  );
                  applyRosterSelection([boss.id, ...fresh.escortIds]);
                }
              }
            }}
            title="Pull up to 2 armed hoods from your pool or idle crew to escort the Boss"
          >
            {boss.layingLow ? 'Summon 2 Bodyguards' : 'Deploy + 2 Bodyguards'}
          </button>
          <button
            type="button"
            className="hood-action"
            aria-pressed={!!boss.layingLow}
            onClick={() => {
              const res = act((s) => setBossLayLow(s.world, s.playerGang.id, !boss.layingLow));
              if (res) game().notify(res);
            }}
          >
            {boss.layingLow ? 'Stop Hiding' : 'Lay Low Here'}
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            className="hood-action hood-action-boss"
            onClick={() => {
              const res = act((s) => attachBossEscort(s.world, s.playerGang.id, 2));
              if (res) {
                game().notify(res);
                if (res.ok && useGame.getState().sim) {
                  const fresh = bossDeploymentStatus(
                    useGame.getState().sim!.world,
                    useGame.getState().sim!.playerGang,
                  );
                  applyRosterSelection([boss.id, ...fresh.escortIds]);
                }
              }
            }}
          >
            Take Escort (2 Bodyguards)
          </button>
          <button
            type="button"
            className="hood-action"
            onClick={() => {
              const res = act((s) => returnToBase(s.world, s.playerGang.id, boss.id));
              if (res) game().notify(res);
            }}
          >
            Return Boss to HQ
          </button>
        </>
      )}
      {bossInfo.escortIds.length > 0 && (
        <button
          type="button"
          className="hood-action"
          onClick={() => {
            const res = act((s) => dismissBossEscort(s.world, s.playerGang.id));
            if (res) {
              game().notify(res);
              if (res.ok) applyRosterSelection([boss.id]);
            }
          }}
        >
          Dismiss Escort ({bossInfo.escortIds.length})
        </button>
      )}
      <button
        type="button"
        className="hood-action"
        aria-pressed={activePick?.kind === 'streetOrder' && activePick.orderType === 'hideOut'}
        onClick={() => {
          if (activePick?.kind === 'streetOrder' && activePick.orderType === 'hideOut') {
            game().setPickMode(null);
            return;
          }
          const party = [boss.id, ...bossInfo.escortIds].filter(
            (id) => w.people[id]?.status === 'active',
          );
          game().setPickMode({ kind: 'streetOrder', orderType: 'hideOut', personIds: party });
          game().notify("Click one of your gang's buildings or safehouses to hide out inside.");
        }}
      >
        Hide Out in Building…
      </button>
    </div>
  );

  const poolActiveCount = gang.poolIds.filter(
    (id) => w.people[id]?.gangId === gang.id && w.people[id]?.status === 'active',
  ).length;
  const guardIds = Array.isArray(gang.guardPoolIds) ? gang.guardPoolIds : null;
  const guardsActiveCount = guardIds
    ? guardIds.filter((id) => w.people[id]?.gangId === gang.id && w.people[id]?.status === 'active')
        .length
    : 0;
  const validTeams = gang.teamIds
    .map((tid, idx) => ({ team: w.teams[tid], idx }))
    .filter((entry): entry is { team: Team; idx: number } => !!entry.team);
  const totalTopTabs =
    (boss ? 1 : 0) + validTeams.length + 1 + (guardIds != null ? 1 : 0);
  const multiRowTabs = totalTopTabs > 4;
  const compactCards = memberList.length >= 5;

  const sidebarBody = (
    <>
      <div className="rts-roster-header">
        <div className="rts-roster-title-row">
          <b className="rts-roster-title">{activeTabTitle}</b>
          <button
            type="button"
            className={`rts-pin-watch-btn${isWatchPinned ? ' is-pinned' : ''}`}
            disabled={!canPinWatch}
            aria-pressed={isWatchPinned}
            title="Pin or unpin a live 3D watch window for the selected character [T]"
            onClick={() => toggleSelectedPersonWatch()}
          >
            {isWatchPinned ? 'Pinned [T]' : 'Pin Watch [T]'}
          </button>
        </div>
        <div className="rts-roster-sub-row">
          <span>{selectedIds.length} sel</span>
          <div className="rts-roster-bulk">
            <button
              type="button"
              disabled={!memberList.length}
              onClick={() => {
                const activeIds = memberList
                  .filter((p) => p.status === 'active')
                  .map((p) => p.id);
                const cleanIds = activeIds.filter((id) => !personHasActiveWarrant(w, id));
                applyRosterSelection(cleanIds.length > 0 ? cleanIds : activeIds);
              }}
            >
              All
            </button>
            <button
              type="button"
              disabled={!selectedIds.length}
              onClick={() => applyRosterSelection([])}
            >
              None
            </button>
            <button
              type="button"
              title="Manage crew members, HQ pool hoods, and promotions"
              onClick={() =>
                game().openArmoryRoster('roster', {
                  teamId: activeTeam?.id ?? null,
                })
              }
            >
              Crew / Hoods
            </button>
            {gang.recruitIds.length > 0 && (
              <button
                type="button"
                className="rts-recruits-ready-btn"
                title="Review and hire discovered recruits directly over the 3D city"
                onClick={() =>
                  game().openArmoryRoster('recruits', {
                    teamId: activeTeam?.id ?? null,
                  })
                }
              >
                Recruits ({gang.recruitIds.length})
              </button>
            )}
          </div>
        </div>
      </div>

      {bossQuickControls}

      <div
        className={`rts-member-list${compactCards ? ' is-compact-list' : ''}`}
        role="list"
        aria-label={`${activeTabTitle} members`}
      >
        {memberList.length === 0 ? (
          <div className="rts-member-empty">
            {activeTab === 'pool'
              ? 'No unassigned hoods waiting in HQ Pool.'
              : activeTab === 'guards'
                ? 'No guards in Building Guard Roster yet.'
                : 'No active members in this group.'}
          </div>
        ) : (
          memberList.map((p) => {
            const isSelected = selectedIds.includes(p.id);
            const equipped = loadout.get(p.id);
            const hasWarrant = personHasActiveWarrant(w, p.id);
            const idleOrAtHq =
              p.status === 'active' &&
              p.orderId == null &&
              !p.streetOrder &&
              !p.dest &&
              (p.buildingId != null || atOffice(w, p));
            const duty = personDuty(w, p);
            const hpPct = Math.max(0, Math.min(100, Math.round(p.hp)));
            const dutyCode =
              hasWarrant || p.wanted > 0
                ? 'police'
                : p.layingLow
                  ? 'hideOut'
                  : p.streetOrder?.type ??
                    (p.dest
                      ? 'goTo'
                      : p.buildingId != null || atOffice(w, p)
                        ? 'inside'
                        : 'idle');
            const rankTag =
              p.role === 'boss'
                ? '♛'
                : p.role === 'lieutenant'
                  ? 'Lt.'
                  : p.assignedGuardBuildingId != null || (guardIds?.includes(p.id) ?? false)
                    ? 'Grd'
                    : null;
            return (
              <div
                key={p.id}
                role="listitem"
                tabIndex={0}
                aria-selected={isSelected}
                className={`rts-member-card${isSelected ? ' is-selected' : ''}${p.status !== 'active' ? ' is-incapacitated' : ''}${hasWarrant ? ' has-warrant' : ''}`}
                title={`${p.name}${hasWarrant ? ' · ACTIVE ARREST WARRANT (Laying low unless explicitly selected)' : ''} · ${duty} · ${hpPct} HP · Click to isolate, Shift-click to toggle, Double-click to center camera`}
                onClick={(e) => clickMemberCard(p, e)}
                onDoubleClick={() => game().requestCamera(personCameraPoint(w, gang, p))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    clickMemberCard(p, e);
                  }
                }}
              >
                <div className="rts-member-top">
                  <Portrait person={p} gang={gang} size={compactCards ? 22 : 28} />
                  <div className="rts-member-meta">
                    <div className="rts-member-name-row">
                      {rankTag && <span className="rts-member-rank">{rankTag}</span>}
                      <b className="rts-member-name">{p.name}</b>
                    </div>
                    {hasWarrant && (
                      <div className="rts-warrant-row">
                        <span
                          className="rts-warrant-badge"
                          title="Active arrest warrant — lieutenant leaves this member laying low unless explicitly selected"
                        >
                          {idleOrAtHq ? 'WARRANT · LAYING LOW' : 'WARRANT'}
                        </span>
                      </div>
                    )}
                    <div className="rts-member-duty-row">
                      <i className="rts-activity-dot" data-duty={dutyCode} />
                      <span className="rts-member-duty">{duty}</span>
                      {p.inVehicle && <Icon name="vehicles/coupe" size={11} />}
                    </div>
                    <div className="rts-member-hp" aria-label={`Health ${hpPct}%`}>
                      <span
                        style={{ width: `${hpPct}%` }}
                        data-low={hpPct <= 35 ? 'true' : undefined}
                      />
                    </div>
                  </div>
                </div>
                <div className="rts-member-weapon-row" onClick={(e) => e.stopPropagation()}>
                  <span className="rts-member-weapon-icon" title={equipped ? WEAPONS[equipped].name : 'Unarmed'}>
                    {equipped ? <Icon name={`weapons/${equipped}`} size={12} /> : '✊'}
                  </span>
                  <HoodWeaponSelector person={p} loadout={loadout} compact />
                </div>
              </div>
            );
          })
        )}
      </div>
    </>
  );

  return (
    <>
      <nav
        className={`hood-command-bar rts-crew-tabs${multiRowTabs ? ' is-multi-row' : ''}`}
        aria-label="Crew and roster tabs"
      >
        {boss && (
          <button
            type="button"
            className={`rts-crew-tab rts-crew-tab-boss state-${bossInfo.state}`}
            aria-pressed={activeTab === 'boss'}
            title={`${boss.name} (The Boss) · ${bossInfo.statusLabel}${bossInfo.escortIds.length ? ` · +${bossInfo.escortIds.length} bodyguards` : ''} · Click to select, double-click to center camera`}
            onClick={() => selectCrewTab('boss')}
            onDoubleClick={() => selectCrewTab('boss', { centerCamera: true })}
          >
            <span className="rts-crew-tab-key">♛</span>
            <b>Boss</b>
            <span className="rts-crew-tab-status">· {bossInfo.statusLabel}</span>
            {bossInfo.escortIds.length > 0 && (
              <span className="rts-crew-tab-count">+{bossInfo.escortIds.length}</span>
            )}
          </button>
        )}
        {validTeams.map(({ team: t, idx }) => {
          const count = activeCrewMemberIds(w, gang.id, t).length;
          const status = crewTabStatus(w, t);
          const tabKey: HudCrewTabKey = `team:${t.id}`;
          const shortName = compactCrewTabLabel(w, t);
          return (
            <button
              key={t.id}
              type="button"
              className={`rts-crew-tab${status.inCombat ? ' is-combat' : ''}`}
              aria-pressed={activeTab === tabKey}
              title={`[${idx + 1}] ${t.name} · ${status.tag} (${count} active) · Click or press ${idx + 1} to select crew, double-click / double-tap ${idx + 1} to center camera`}
              onClick={() => selectCrewTab(tabKey)}
              onDoubleClick={() => selectCrewTab(tabKey, { centerCamera: true })}
            >
              <span className="rts-crew-tab-key">[{idx + 1}]</span>
              <b>{shortName}</b>
              <span className="rts-crew-tab-status">· {status.tag}</span>
              <span className="rts-crew-tab-count">({count})</span>
            </button>
          );
        })}
        <button
          type="button"
          className="rts-crew-tab rts-crew-tab-aux"
          aria-pressed={activeTab === 'pool'}
          title={`HQ Reserve Pool (${poolActiveCount} active) · Click to view pool hoods, double-click to center on HQ`}
          onClick={() => selectCrewTab('pool')}
          onDoubleClick={() => selectCrewTab('pool', { centerCamera: true })}
        >
          <span className="rts-crew-tab-key">[P]</span>
          <b>Pool</b>
          <span className="rts-crew-tab-count">({poolActiveCount})</span>
        </button>
        {guardIds != null && (
          <button
            type="button"
            className="rts-crew-tab rts-crew-tab-aux"
            aria-pressed={activeTab === 'guards'}
            title={`Building Guard Roster (${guardsActiveCount} active) · Click to view guards`}
            onClick={() => selectCrewTab('guards')}
            onDoubleClick={() => selectCrewTab('guards', { centerCamera: true })}
          >
            <span className="rts-crew-tab-key">[G]</span>
            <b>Guards</b>
            <span className="rts-crew-tab-count">({guardsActiveCount})</span>
          </button>
        )}
      </nav>
      {!organizerOpen && (
        <aside className="rts-left-sidebar" aria-label="Active crew roster">
          <div className="rts-sidebar-scroll">{sidebarBody}</div>
          {sidebarFooter}
        </aside>
      )}
    </>
  );
}
