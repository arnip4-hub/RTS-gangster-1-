import { useEffect, useRef, useState } from 'react';
import { act, useGame } from '../app/store';
import {
  assignedGuardsOfBuilding,
  assignGuardToBuilding,
  hireRecruit,
  hireRecruitToGuardRoster,
  MAX_BUILDING_GUARDS,
} from '../sim/api';
import { specialistAskingWage } from '../sim/originalWages';
import { siteBuilding } from '../sim/premises';
import { SKILLS, SKILL_LABELS, type Building, type ID, type Person, type Skill } from '../sim/types';
import { buildingName, money, ownedBuildings, skillAvg, teamsOf } from '../sim/world';
import { Empty, SkillList, Stars } from './common';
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

        {tab === 'hood' && (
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
                  {tm.name} ({tm.memberIds.length + 1}/9)
                </option>
              ))}
            </select>
          </label>
        )}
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
