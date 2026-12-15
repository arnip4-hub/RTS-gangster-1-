import { useEffect, useRef, useState } from 'react';
import { selectableOrderSite } from '../app/orderSelection';
import { act, useGame } from '../app/store';
import { VIEW_ZOOM } from '../render/viewModes';
import {
  assignedGuardsOfBuilding,
  assignGuardToBuilding,
  defaultOptions,
  hireRecruit,
  hireRecruitToGuardRoster,
  issueOrder,
  MAX_BUILDING_GUARDS,
} from '../sim/api';
import { streetLocation } from '../sim/cityLayout';
import { MAX_TEAM_SIZE } from '../sim/constants';
import { buildingList } from '../sim/entityLists';
import { isValidAreaTarget } from '../sim/execution';
import { buildingMapIntel } from '../sim/mapIntel';
import { specialistAskingWage } from '../sim/originalWages';
import { siteBuilding } from '../sim/premises';
import {
  SKILLS,
  SKILL_LABELS,
  type Building,
  type ID,
  type Person,
  type Skill,
  type WorldState,
} from '../sim/types';
import { buildingDoor, buildingName, dist, money, ownedBuildings, skillAvg, teamsOf } from '../sim/world';
import { Empty, SkillList, Stars } from './common';
import { resolveDirectDispatchTeamId } from './directBuildingOrder';
import {
  filterRecruits,
  isStaffRole,
  RECRUIT_TABS,
  recruitsOnTab,
  recruitVenueLabel,
  STAFF_SKILLS,
  staffHireLabel,
  tabForRecruitRole,
  type RecruitTabId,
} from './organizer/recruitTabs';
import { Portrait } from './Portrait';

export type RecruitSortPreset = 'default' | 'combatDesc' | 'overallAsc';

let lastRecruitTab: RecruitTabId = 'hood';
let lastSortPreset: RecruitSortPreset = 'default';
let lastSkillSort: Skill | '' = '';

export function resetRecruitRosterMemory(): void {
  lastRecruitTab = 'hood';
  lastSortPreset = 'default';
  lastSkillSort = '';
}

export function setRecruitRosterActiveTab(tabId: RecruitTabId): void {
  lastRecruitTab = tabId;
}

export interface RecruitmentHauntEntry {
  building: Building;
  center: { x: number; y: number };
  distance: number;
}

export function resolveRecruitDispatchTeamId(
  w: WorldState,
  gangId: ID,
  preferredTeamId?: ID | null,
): ID | null {
  const gang = w.gangs[gangId];
  if (!gang) return null;
  if (preferredTeamId != null && gang.teamIds.includes(preferredTeamId) && w.teams[preferredTeamId]) {
    return preferredTeamId;
  }
  const hq =
    ownedBuildings(w, gangId).find((b) => b.isHQ && b.state !== 'destroyed') ??
    ownedBuildings(w, gangId)[0] ??
    buildingList(w)[0] ??
    null;
  const st = useGame.getState();
  const effectiveSelectedIds = st.selectedPersonIds.length
    ? st.selectedPersonIds
    : st.selectedPersonId != null
      ? [st.selectedPersonId]
      : [];
  if (hq) {
    return resolveDirectDispatchTeamId(
      w,
      gangId,
      hq.id,
      st.selectedTeamId,
      effectiveSelectedIds,
      st.selectedTeamId,
    );
  }
  return teamsOf(w, gang)[0]?.id ?? null;
}

/** Fog-of-war safe known recruitment venues for `recruitKind`, sorted nearest-first. */
export function knownRecruitmentHaunts(
  w: WorldState,
  gangId: ID,
  recruitKind: RecruitTabId,
  preferredTeamId?: ID | null,
): { valid: RecruitmentHauntEntry[]; totalKnownForRole: number; teamId: ID | null } {
  const gang = w.gangs[gangId];
  if (!gang) return { valid: [], totalKnownForRole: 0, teamId: null };
  const teamId = resolveRecruitDispatchTeamId(w, gangId, preferredTeamId);
  const team = teamId != null ? w.teams[teamId] ?? null : null;
  const hq =
    ownedBuildings(w, gangId).find((b) => b.isHQ && b.state !== 'destroyed') ??
    ownedBuildings(w, gangId)[0] ??
    null;
  const lt = team ? w.people[team.lieutenantId] : null;
  const anchorPos =
    lt && lt.status === 'active'
      ? lt.pos
      : hq
        ? buildingDoor(w, hq)
        : { x: 0, y: 0 };

  const recruitOpts = defaultOptions({ recruitKind, manpower: 1 });
  const recruitCard = { type: 'recruit' as const, opts: recruitOpts };
  const totalKnownForRole = buildingList(w).filter(
    (b) =>
      buildingMapIntel(b, gangId).siteKnown &&
      b.state !== 'destroyed' &&
      isValidAreaTarget(w, gangId, 'recruit', b, recruitOpts),
  ).length;

  const valid = buildingList(w)
    .filter((b) => selectableOrderSite(w, gangId, recruitCard, b))
    .map((b) => {
      const center = w.lots[b.lotId]?.center ?? buildingDoor(w, b);
      return {
        building: b,
        center,
        distance: Math.round(dist(anchorPos, center)),
      };
    })
    .sort((a, b) => a.distance - b.distance || a.building.id - b.building.id);

  return { valid, totalKnownForRole, teamId };
}

/** 1-click 3D dispatch of a single-site `recruit` order without opening the 2D Organizer Book. */
export function dispatchRecruitHauntOrder(
  venueId: ID,
  recruitKind: RecruitTabId,
  preferredTeamId?: ID | null,
): boolean {
  const state = useGame.getState();
  const sim = state.sim;
  if (!sim) return false;
  const w = sim.world;
  const gang = sim.playerGang;
  const venue = w.buildings[venueId];
  if (!venue) return false;

  const teamId = resolveRecruitDispatchTeamId(w, gang.id, preferredTeamId);
  const team = teamId != null ? w.teams[teamId] ?? null : null;
  if (!team) {
    state.notify('Promote a lieutenant in Crews & Hoods before sending a Recruit order.');
    return false;
  }
  const rolePlural =
    recruitKind === 'accountant'
      ? 'Accountants'
      : recruitKind === 'lawyer'
        ? 'Lawyers'
        : 'Hoods';

  const res = act((s) =>
    issueOrder(s.world, s.playerGang.id, {
      teamId: team.id,
      type: 'recruit',
      buildingIds: [venue.id],
      blockIds: [],
      opts: defaultOptions({ recruitKind, manpower: 1 }),
    }),
  );
  if (!res) return false;
  if (res.ok) {
    state.notify(`${team.name}: Recruiting ${rolePlural} -> ${buildingName(w, venue.id)}`);
    return true;
  }
  state.notify(res);
  return false;
}

export function sortRecruitsList(
  list: readonly Person[],
  preset: RecruitSortPreset,
  skillSort: Skill | '' = '',
): Person[] {
  if (skillSort) {
    return [...list].sort((a, b) => b.skills[skillSort] - a.skills[skillSort]);
  }
  if (preset === 'combatDesc') {
    return [...list].sort(
      (a, b) =>
        b.skills.firearms +
        b.skills.fists +
        b.skills.intimidation * 0.5 -
        (a.skills.firearms + a.skills.fists + a.skills.intimidation * 0.5),
    );
  }
  if (preset === 'overallAsc') {
    return [...list].sort((a, b) => skillAvg(a, [...SKILLS]) - skillAvg(b, [...SKILLS]));
  }
  return [...list];
}

export interface RecruitRosterPanelProps {
  /** Optional crew pre-selected when opened from a Lieutenant tab (`RightSheet`). */
  defaultTeamId?: ID | null;
  /** Optional explicit guard-assignment building context (`guardContextBuildingId`). */
  contextBuildingId?: ID | null;
  /** Optional callback after clicking `Locate` (e.g. closing `ArmoryRosterModal` so the map is visible). */
  onLocated?: () => void;
  /** Render the active managers summary line at the bottom (`RightSheet`). */
  showManagersNote?: boolean;
  /** Optional max-height scroll container for modal embedding. */
  maxListHeight?: number;
}

/**
 * Shared Recruit Triage & Hiring Panel used identically in:
 * 1. Organizer `RightSheet` (`sheet.kind === 'recruits'`)
 * 2. HQ `Armory & Roster` (`tab === 'recruits'`)
 */
export function RecruitRosterPanel({
  defaultTeamId = null,
  contextBuildingId,
  onLocated,
  showManagersNote = false,
  maxListHeight,
}: RecruitRosterPanelProps) {
  const sim = useGame((s) => s.sim);
  const notify = useGame((s) => s.notify);
  const focusRecruit = useGame((s) => s.focusRecruit);
  const selectedBuildingId = useGame((s) => s.selectedBuildingId);
  const selectedPersonId = useGame((s) => s.selectedPersonId);
  const armoryRosterOpen = useGame((s) => s.armoryRosterOpen);
  const organizerOpen = useGame((s) => s.organizerOpen);
  const storeGuardContextId = useGame(
    (s) => s.guardContextBuildingId ?? s.armoryTargetBuildingId,
  );
  useGame((s) => s.version);

  const [tab, setTab] = useState<RecruitTabId>(lastRecruitTab);
  const [sortPreset, setSortPresetState] = useState<RecruitSortPreset>(lastSortPreset);
  const [skillSort, setSkillSortState] = useState<Skill | ''>(lastSkillSort);
  const [query, setQuery] = useState('');
  const [hireTargetTeam, setHireTargetTeam] = useState<string>(() =>
    defaultTeamId != null ? String(defaultTeamId) : 'pool',
  );

  useEffect(() => {
    setHireTargetTeam(defaultTeamId != null ? String(defaultTeamId) : 'pool');
  }, [defaultTeamId]);

  const autoFocusedKey = useRef('');

  const w = sim?.world;
  const gang = sim?.playerGang;
  const recruits =
    w && gang
      ? gang.recruitIds
          .map((id) => w.people[id])
          .filter((p): p is Person => !!p && p.status === 'active' && p.gangId == null)
      : [];
  const filteredAll = w ? filterRecruits(w, recruits, query) : [];
  const singleMatch =
    query.trim().length > 0 && filteredAll.length === 1 ? filteredAll[0] : null;

  useEffect(() => {
    if (!singleMatch) {
      autoFocusedKey.current = '';
      return;
    }
    const key = `${query.trim().toLowerCase()}:${singleMatch.id}`;
    if (autoFocusedKey.current === key) return;
    autoFocusedKey.current = key;
    const matchTab = tabForRecruitRole(singleMatch.role);
    if (matchTab !== tab) {
      lastRecruitTab = matchTab;
      setTab(matchTab);
    }
    if (!(armoryRosterOpen && !organizerOpen)) {
      focusRecruit(singleMatch.id);
    }
  }, [query, singleMatch, tab, focusRecruit, armoryRosterOpen, organizerOpen]);

  if (!sim || !w || !gang) return null;

  const teams = teamsOf(w, gang);
  const guardRosterEnabled = Array.isArray(gang.guardPoolIds);
  const guardableBuildings: Building[] = ownedBuildings(w, gang.id).filter(
    (b) => b.cls !== 'empty' && b.state !== 'destroyed' && b.fbiClosedWeek == null,
  );
  const effectiveContextId =
    contextBuildingId !== undefined
      ? contextBuildingId
      : storeGuardContextId ?? selectedBuildingId;
  const contextBuilding =
    effectiveContextId != null
      ? guardableBuildings.find((b) => b.id === effectiveContextId) ?? null
      : null;
  const contextGuardCount = contextBuilding
    ? assignedGuardsOfBuilding(w, contextBuilding.id).length
    : 0;
  const contextHasGuardRoom =
    contextBuilding != null && contextGuardCount < MAX_BUILDING_GUARDS;

  const onTab = recruitsOnTab(filteredAll, tab);
  const shown = sortRecruitsList(onTab, sortPreset, skillSort);

  const choosePreset = (preset: RecruitSortPreset) => {
    lastSortPreset = preset;
    lastSkillSort = '';
    setSortPresetState(preset);
    setSkillSortState('');
  };

  const chooseSkillSort = (k: Skill | '') => {
    lastSkillSort = k;
    setSkillSortState(k);
    if (k === '') {
      lastSortPreset = 'default';
      setSortPresetState('default');
    }
  };

  const openTab = (id: RecruitTabId, list?: Element | null) => {
    lastRecruitTab = id;
    setTab(id);
    (list as HTMLElement | null | undefined)?.scrollTo?.({ top: 0 });
  };

  const resolvedTeamId =
    hireTargetTeam !== 'pool' && w.teams[Number(hireTargetTeam)]
      ? Number(hireTargetTeam)
      : null;

  const roleLabels =
    tab === 'accountant'
      ? { singular: 'Accountant', plural: 'Accountants' }
      : tab === 'lawyer'
        ? { singular: 'Lawyer', plural: 'Lawyers' }
        : { singular: 'Hood', plural: 'Hoods' };

  const activeRecruitOrders = Object.values(w.orders).filter(
    (o) =>
      o.gangId === gang.id &&
      !o.isStreetOrder &&
      o.type === 'recruit' &&
      ['queued', 'travelling', 'executing', 'waiting'].includes(o.state),
  );

  const {
    valid: validHaunts,
    totalKnownForRole: allKnownRoleHauntsCount,
    teamId: dispatchTeamId,
  } = knownRecruitmentHaunts(w, gang.id, tab, resolvedTeamId ?? defaultTeamId);
  const dispatchTeam = dispatchTeamId != null ? w.teams[dispatchTeamId] ?? null : null;
  const nearestHaunt = validHaunts[0] ?? null;
  const topHaunts = validHaunts.slice(0, 6);

  const dispatchRecruitToVenue = (venue: Building) => {
    dispatchRecruitHauntOrder(venue.id, tab, resolvedTeamId ?? defaultTeamId);
  };

  const viewVenueOnStreet = (venue: Building, center: { x: number; y: number }) => {
    const st = useGame.getState();
    st.selectBuilding(venue.id);
    st.requestCamera({ x: center.x, y: center.y, zoom: VIEW_ZOOM.street });
    if (armoryRosterOpen && !organizerOpen) {
      st.closeArmoryRoster();
    }
    onLocated?.();
  };

  const listContent =
    shown.length === 0 ? (
      <Empty>
        {query.trim()
          ? `No recruits match "${query.trim()}".`
          : RECRUIT_TABS.find((t) => t.id === tab)!.empty}
      </Empty>
    ) : (
      shown.map((p) => {
        const staff = isStaffRole(p.role);
        const wage = staff ? specialistAskingWage(w, p, gang.id) : p.payDemand;
        const venue = recruitVenueLabel(w, p);
        const rawVenue = p.buildingId != null ? w.buildings[p.buildingId] : undefined;
        const siteId = rawVenue ? siteBuilding(w, rawVenue).id : null;
        const isFocused =
          (siteId != null && selectedBuildingId === siteId) || selectedPersonId === p.id;
        return (
          <div
            key={p.id}
            onClick={() => focusRecruit(p.id)}
            style={{
              padding: '8px 6px',
              borderBottom: '1px dotted var(--dots)',
              cursor: 'pointer',
              borderRadius: 4,
              background: isFocused ? 'rgba(181, 138, 80, 0.16)' : undefined,
            }}
            title="Click to locate on the 2D City Plan"
          >
            <div className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
              <div className="avatar">
                <Portrait person={p} size={56} />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="row between wrap">
                  <b style={{ fontWeight: 500, fontSize: 14 }}>{p.name}</b>
                  <span className="tiny mono">
                    {skillSort && (
                      <>
                        <Stars value={p.skills[skillSort]} /> ·{' '}
                      </>
                    )}
                    {p.role} · wants <b>{money(wage)}/wk</b>
                  </span>
                </div>
                <div className="tiny muted" style={{ marginTop: 2 }}>
                  {venue ? (
                    <>
                      At <b>{venue}</b>
                    </>
                  ) : (
                    'Out on the street'
                  )}
                </div>
                <div style={{ margin: '5px 0' }}>
                  <SkillList
                    skills={p.skills}
                    columns={2}
                    only={staff ? STAFF_SKILLS : undefined}
                  />
                </div>
                <div className="row wrap" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="btn sm quiet"
                    onClick={(e) => {
                      e.stopPropagation();
                      focusRecruit(p.id);
                      onLocated?.();
                    }}
                  >
                    Locate
                  </button>
                  {isStaffRole(p.role) ? (
                    <button
                      type="button"
                      className="btn sm brass"
                      onClick={(e) => {
                        e.stopPropagation();
                        notify(act((s) => hireRecruit(s.world, gang.id, p.id, 'pool'))!);
                      }}
                    >
                      {staffHireLabel(
                        p.role,
                        w.people[
                          (p.role === 'lawyer' ? gang.lawyerId : gang.accountantId) ?? -1
                        ]?.name,
                      )}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn sm brass"
                        onClick={(e) => {
                          e.stopPropagation();
                          notify(
                            act((s) =>
                              hireRecruit(
                                s.world,
                                gang.id,
                                p.id,
                                resolvedTeamId != null ? 'team' : 'pool',
                                resolvedTeamId ?? undefined,
                              ),
                            )!,
                          );
                        }}
                      >
                        {resolvedTeamId != null
                          ? `Hire to ${w.teams[resolvedTeamId]?.name ?? 'Crew'}`
                          : 'Hire to HQ Pool'}
                      </button>
                      {resolvedTeamId != null && (
                        <button
                          type="button"
                          className="btn sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            notify(act((s) => hireRecruit(s.world, gang.id, p.id, 'pool'))!);
                          }}
                        >
                          Hire to HQ Pool
                        </button>
                      )}
                      {p.role === 'hood' && guardRosterEnabled && (
                        <>
                          <button
                            type="button"
                            className="btn sm"
                            title="Hire directly into your dedicated Building Guard Roster without using a crew slot"
                            onClick={(e) => {
                              e.stopPropagation();
                              notify(
                                act((s) => hireRecruitToGuardRoster(s.world, gang.id, p.id))!,
                              );
                            }}
                          >
                            🛡 Hire to Guard Roster
                          </button>
                          {contextBuilding && contextHasGuardRoom && (
                            <button
                              type="button"
                              className="btn sm brass"
                              title={`Hire & Assign to ${buildingName(w, contextBuilding.id)}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                const res = act((s) => {
                                  const hired = hireRecruitToGuardRoster(
                                    s.world,
                                    gang.id,
                                    p.id,
                                  );
                                  if (!hired.ok) return hired;
                                  return assignGuardToBuilding(
                                    s.world,
                                    gang.id,
                                    contextBuilding.id,
                                    p.id,
                                  );
                                });
                                if (res) notify(res);
                              }}
                            >
                              🛡 Hire &amp; Station at {buildingName(w, contextBuilding.id)}
                            </button>
                          )}
                        </>
                      )}
                      {p.role === 'hood' && (
                        <button
                          type="button"
                          className="btn sm quiet"
                          onClick={(e) => {
                            e.stopPropagation();
                            notify(
                              act((s) => hireRecruit(s.world, gang.id, p.id, 'lieutenant'))!,
                            );
                          }}
                        >
                          Hire as Lieutenant
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })
    );

  return (
    <div className="recruit-roster-panel" aria-label="Recruit Roster">
      <div className="row recruit-search" style={{ gap: 6, marginBottom: 8 }}>
        <input
          type="search"
          aria-label="Search recruits"
          className="text-input"
          style={{ flex: 1 }}
          placeholder="Search name, skill or venue..."
          value={query}
          onChange={(e) => {
            const nextQuery = e.target.value;
            setQuery(nextQuery);
            if (nextQuery.trim()) {
              const matches = filterRecruits(w, recruits, nextQuery);
              if (recruitsOnTab(matches, tab).length === 0 && matches.length > 0) {
                const nextTab = tabForRecruitRole(matches[0].role);
                lastRecruitTab = nextTab;
                setTab(nextTab);
              }
            }
          }}
        />
        {query && (
          <button
            type="button"
            className="btn sm quiet"
            onClick={() => setQuery('')}
            aria-label="Clear search"
          >
            Clear
          </button>
        )}
      </div>

      <div className="sub-tabs recruit-tabs" role="tablist" aria-label="Recruit roles">
        {RECRUIT_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            aria-pressed={tab === t.id}
            className={tab === t.id ? 'on' : ''}
            onClick={(e) => openTab(t.id, e.currentTarget.closest?.('.rs-body'))}
          >
            {t.label} · {recruitsOnTab(filteredAll, t.id).length}
          </button>
        ))}
      </div>

      {/* Live Active Recruitment Banner */}
      {activeRecruitOrders.length > 0 && (
        <div
          className="recruit-active-orders"
          role="status"
          style={{
            marginTop: 8,
            padding: '6px 9px',
            border: '1px solid var(--brass-line)',
            background: 'rgba(61, 122, 69, 0.14)',
            display: 'grid',
            gap: 3,
          }}
        >
          {activeRecruitOrders.map((ord) => {
            const tmName = w.teams[ord.teamId]?.name ?? 'Crew';
            const kind = ord.opts.recruitKind ?? 'hood';
            const kindLabel =
              kind === 'accountant' ? 'Accountants' : kind === 'lawyer' ? 'Lawyers' : 'Hoods';
            const stops = ord.targetBuildingIds
              .slice(0, 3)
              .map((bid) => buildingName(w, bid))
              .join(', ');
            return (
              <div key={ord.id} className="tiny">
                <b>Active search:</b> {tmName} → Recruiting {kindLabel}
                {stops ? ` at ${stops}` : ''} <span className="muted">({ord.state})</span>
              </div>
            );
          })}
        </div>
      )}

      {/* 1-Click 3D Recruitment Haunt Dispatch */}
      <section
        className="recruit-haunt-dispatch"
        aria-label={`Known ${roleLabels.singular} recruitment haunts`}
        style={{
          marginTop: 8,
          padding: '7px 9px',
          border: '1px solid var(--rule)',
          background: 'rgba(255, 248, 232, 0.45)',
          display: 'grid',
          gap: 6,
        }}
      >
        <div className="row between wrap" style={{ gap: 6, alignItems: 'center' }}>
          <span className="tiny">
            <b>Send Crew to Scout {roleLabels.plural}:</b>{' '}
            {dispatchTeam ? (
              <span className="muted">
                Dispatching <b>{dispatchTeam.name}</b>
              </span>
            ) : (
              <span className="muted">No active crew — promote a Lieutenant in Crews &amp; Hoods</span>
            )}
          </span>
          {nearestHaunt && dispatchTeam && (
            <button
              type="button"
              className="btn sm brass"
              onClick={() => dispatchRecruitToVenue(nearestHaunt.building)}
            >
              Send {dispatchTeam.name} to Nearest {roleLabels.singular} Haunt (
              {buildingName(w, nearestHaunt.building.id)})
            </button>
          )}
        </div>

        {topHaunts.length > 0 ? (
          <div style={{ display: 'grid', gap: 4, maxHeight: 145, overflowY: 'auto' }}>
            {topHaunts.map((entry) => {
              const blk = w.blocks[entry.building.blockId];
              const place =
                streetLocation(w, entry.center) ||
                (blk ? `Block ${blk.gx},${blk.gy}` : 'City street');
              return (
                <div
                  key={entry.building.id}
                  className="row between wrap"
                  style={{
                    gap: 6,
                    padding: '3px 4px',
                    borderBottom: '1px dotted var(--dots)',
                    alignItems: 'center',
                  }}
                >
                  <span className="tiny" style={{ minWidth: 0, flex: '1 1 180px' }}>
                    <b>{buildingName(w, entry.building.id)}</b>{' '}
                    <span className="muted">
                      · {place} · {entry.distance}m
                    </span>
                  </span>
                  <span className="row" style={{ gap: 4 }}>
                    <button
                      type="button"
                      className="btn sm brass"
                      disabled={!dispatchTeam}
                      onClick={() => dispatchRecruitToVenue(entry.building)}
                    >
                      Recruit Here
                    </button>
                    <button
                      type="button"
                      className="btn sm quiet"
                      onClick={() => viewVenueOnStreet(entry.building, entry.center)}
                    >
                      View
                    </button>
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="tiny muted">
            {!dispatchTeam
              ? 'Promote a hood to Lieutenant in Crews & Hoods to dispatch recruitment searches.'
              : allKnownRoleHauntsCount > 0
                ? `All ${allKnownRoleHauntsCount} known ${roleLabels.singular.toLowerCase()} haunt${allKnownRoleHauntsCount === 1 ? '' : 's'} already have an active Recruit order en route.`
                : `No ${roleLabels.singular.toLowerCase()} recruitment haunts discovered yet — send a crew to Explore commercial and civic blocks.`}
          </div>
        )}
      </section>

      <div className="row between wrap" style={{ gap: 6, margin: '8px 0 6px', alignItems: 'center' }}>
        <div className="row wrap" style={{ gap: 4, alignItems: 'center' }}>
          <span className="tiny muted">Sort:</span>
          <button
            type="button"
            aria-pressed={sortPreset === 'default' && !skillSort}
            className={`btn sm${sortPreset === 'default' && !skillSort ? ' brass' : ''}`}
            onClick={() => choosePreset('default')}
          >
            Default
          </button>
          <button
            type="button"
            aria-pressed={sortPreset === 'combatDesc' && !skillSort}
            className={`btn sm${sortPreset === 'combatDesc' && !skillSort ? ' brass' : ''}`}
            onClick={() => choosePreset('combatDesc')}
          >
            Best Combat
          </button>
          <button
            type="button"
            aria-pressed={sortPreset === 'overallAsc' && !skillSort}
            className={`btn sm${sortPreset === 'overallAsc' && !skillSort ? ' brass' : ''}`}
            title="Surface cheaper 1–2 star bruisers first to hire as Building Guards"
            onClick={() => choosePreset('overallAsc')}
          >
            Lowest Overall
          </button>
          {onTab.length > 1 && (
            <select
              aria-label="Order recruits by skill"
              className="text-input"
              style={{ padding: '2px 6px', height: 24, fontSize: 11.5 }}
              value={skillSort}
              onChange={(e) => chooseSkillSort(e.target.value as Skill | '')}
            >
              <option value="">By skill…</option>
              {(tab === 'hood' ? SKILLS : STAFF_SKILLS).map((k) => (
                <option key={k} value={k}>
                  {SKILL_LABELS[k]}
                </option>
              ))}
            </select>
          )}
        </div>

        <label className="row tiny" style={{ gap: 5, alignItems: 'center' }}>
          <span className="muted">Crew target:</span>
          <select
            aria-label="Crew hire destination"
            className="text-input"
            style={{ padding: '2px 6px', height: 24, fontSize: 11.5 }}
            value={hireTargetTeam}
            onChange={(e) => setHireTargetTeam(e.target.value)}
          >
            <option value="pool">HQ Reserve Pool</option>
            {teams.map((tm) => (
              <option key={tm.id} value={String(tm.id)}>
                {tm.name} ({tm.memberIds.length + 1}/{MAX_TEAM_SIZE})
              </option>
            ))}
          </select>
        </label>
      </div>

      {maxListHeight != null ? (
        <div style={{ maxHeight: maxListHeight, overflowY: 'auto', paddingRight: 4 }}>
          {listContent}
        </div>
      ) : (
        listContent
      )}

      {showManagersNote && (
        <div className="muted" style={{ marginTop: 8 }}>
          Managers currently running your businesses:{' '}
          {Object.values(w.buildings)
            .filter((b) => b.ownerGangId === gang.id && b.managerId != null)
            .map((b) => `${w.people[b.managerId!]?.name} (${buildingName(w, b.id)})`)
            .join(', ') || 'none'}
        </div>
      )}
    </div>
  );
}
