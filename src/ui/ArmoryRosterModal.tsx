import { useMemo, useState } from 'react';
import { act, useGame, type ArmoryRosterTab } from '../app/store';
import {
  assignedGuardsOfBuilding,
  assignGuardToBuilding,
  MAX_BUILDING_GUARDS,
  setPreferredWeapon,
  transferGuardToPool,
  transferToGuardRoster,
  unassignGuardFromBuilding,
} from '../sim/api';
import { WEAPONS } from '../sim/constants';
import type { Building, ID, Person, WeaponId, WorldState } from '../sim/types';
import { allocateGangWeapons, type Firearm, type Loadout } from '../sim/weapons';
import { buildingDoor, buildingName, money, ownedBuildings, teamsOf } from '../sim/world';
import { VehiclesGaragePanel, WeaponsArmoryPanel } from './ArmoryPanels';
import { CrewsHoodsRosterPanel } from './CrewsHoodsRosterPanel';
import { Empty, Hint, Kicker, Modal, Pill, Stars } from './common';
import { RecruitRosterPanel } from './RecruitRosterPanel';

export const PERSONAL_FIREARMS: readonly Firearm[] = ['pistol', 'shotgun', 'rifle', 'tommy', 'twinPistols'];

function availableFirearmStock(w: WorldState, person: Person, weapon: Firearm): number {
  const gang = person.gangId != null ? w.gangs[person.gangId] : null;
  if (!gang) return 0;
  const hqCount = gang.weapons[weapon] ?? 0;
  const teamCount =
    person.teamId != null && w.teams[person.teamId]?.gangId === gang.id
      ? w.teams[person.teamId].weapons[weapon] ?? 0
      : 0;
  return hqCount + teamCount;
}

export function HoodWeaponSelector({
  person,
  loadout,
  compact = false,
}: {
  person: Person;
  loadout?: Loadout | null;
  compact?: boolean;
}) {
  const sim = useGame((s) => s.sim)!;
  const notify = useGame((s) => s.notify);
  useGame((s) => s.version);

  const w = sim.world;
  const gang = sim.playerGang;
  if (person.gangId !== gang.id || person.role === 'accountant' || person.role === 'lawyer') return null;

  const resolvedLoadout = loadout ?? allocateGangWeapons(w, gang.id);
  const equipped = resolvedLoadout.get(person.id);
  const prefValue = person.preferredWeapon ?? 'auto';

  const onChange = (val: string) => {
    const next: WeaponId | 'unarmed' | null =
      val === 'auto' ? null : val === 'unarmed' ? 'unarmed' : (val as WeaponId);
    const res = act((s) => setPreferredWeapon(s.world, gang.id, person.id, next));
    if (res) notify(res);
  };

  return (
    <span className="row wrap" style={{ gap: 4, alignItems: 'center' }} onClick={(e) => e.stopPropagation()}>
      {!compact && (
        <span className="tiny muted" title="Currently carried weapon">
          Equipped: <b>{equipped ? WEAPONS[equipped].name : 'Unarmed'}</b>
        </span>
      )}
      <select
        aria-label={`Weapon preference for ${person.name}`}
        className="text-input"
        style={{
          padding: compact ? '1px 4px' : '2px 6px',
          fontSize: compact ? 11 : 12,
          height: compact ? 22 : 25,
          maxWidth: compact ? 132 : 176,
        }}
        value={prefValue}
        onChange={(e) => onChange(e.target.value)}
        title={`Choose preferred weapon for ${person.name} (currently ${equipped ? WEAPONS[equipped].name : 'Unarmed'})`}
      >
        <option value="auto">
          Auto{equipped ? ` (${WEAPONS[equipped].name})` : ' (Unarmed)'}
        </option>
        <option value="unarmed">Unarmed (Fists / Knife)</option>
        {PERSONAL_FIREARMS.map((wid) => {
          const stock = availableFirearmStock(w, person, wid);
          return (
            <option key={wid} value={wid}>
              {WEAPONS[wid].name} ({stock} avail)
            </option>
          );
        })}
      </select>
    </span>
  );
}

/**
 * Resolve which owned building should be preselected for an unassigned guard:
 * 1. Explicit per-row dropdown pick if still eligible (`< MAX_BUILDING_GUARDS`)
 * 2. Preserved `contextBuildingId` from the building the player came from if eligible
 * 3. First available candidate building
 */
export function resolveGuardDestinationBuildingId(
  candidateSites: readonly Pick<Building, 'id'>[],
  explicitPick: string | undefined,
  contextBuildingId: ID | null,
): string {
  if (explicitPick && candidateSites.some((b) => String(b.id) === explicitPick)) {
    return explicitPick;
  }
  if (contextBuildingId != null && candidateSites.some((b) => b.id === contextBuildingId)) {
    return String(contextBuildingId);
  }
  return candidateSites[0] ? String(candidateSites[0].id) : '';
}

export function ArmoryRosterModal() {
  const sim = useGame((s) => s.sim);
  const storedTab = useGame((s) => s.armoryRosterTab);
  const guardContextBuildingId = useGame(
    (s) => s.guardContextBuildingId ?? s.armoryTargetBuildingId,
  );
  const armoryContextTeamId = useGame((s) => s.armoryContextTeamId);
  const selectedBuildingId = useGame((s) => s.selectedBuildingId);
  const openArmoryRoster = useGame((s) => s.openArmoryRoster);
  const closeArmoryRoster = useGame((s) => s.closeArmoryRoster);
  const setGuardContextBuilding = useGame((s) => s.setGuardContextBuilding);
  const requestCamera = useGame((s) => s.requestCamera);
  const selectBuilding = useGame((s) => s.selectBuilding);
  const notify = useGame((s) => s.notify);
  useGame((s) => s.version);

  const [guardBuildingPick, setGuardBuildingPick] = useState<Record<ID, string>>({});

  if (!sim) return null;
  const w = sim.world;
  const gang = sim.playerGang;
  const teams = teamsOf(w, gang);
  const loadout = useMemo(() => allocateGangWeapons(w, gang.id), [w, gang.id, w.week, w.minute, sim]);

  const recruits = gang.recruitIds
    .map((id) => w.people[id])
    .filter((p): p is Person => !!p && p.status === 'active' && p.gangId == null);
  const tab: ArmoryRosterTab =
    storedTab ?? (recruits.length > 0 ? 'recruits' : 'armory');

  const guardRoster = (gang.guardPoolIds ?? [])
    .map((id) => w.people[id])
    .filter((p): p is Person => !!p && p.gangId === gang.id && p.status !== 'dead');

  const guardableBuildings: Building[] = ownedBuildings(w, gang.id).filter(
    (b) => b.cls !== 'empty' && b.state !== 'destroyed' && b.fbiClosedWeek == null,
  );
  const rawContextId = guardContextBuildingId ?? selectedBuildingId;
  const contextBuilding =
    rawContextId != null
      ? guardableBuildings.find((b) => b.id === rawContextId) ?? null
      : null;
  const contextGuardCount = contextBuilding
    ? assignedGuardsOfBuilding(w, contextBuilding.id).length
    : 0;
  const contextHasGuardRoom =
    contextBuilding != null && contextGuardCount < MAX_BUILDING_GUARDS;

  const crewAndPoolCount =
    teams.reduce((sum, tm) => sum + 1 + tm.memberIds.length, 0) +
    gang.poolIds.filter((id) => w.people[id]?.gangId === gang.id && w.people[id]?.status !== 'dead')
      .length;

  const TABS: { id: ArmoryRosterTab; label: string; countPill?: number }[] = [
    { id: 'roster', label: `Crews & Hoods (${crewAndPoolCount})` },
    { id: 'recruits', label: `Recruits (${recruits.length})`, countPill: recruits.length || undefined },
    { id: 'guards', label: `Guards & Weapons (${guardRoster.length})` },
    { id: 'armory', label: 'HQ Armory' },
    { id: 'garage', label: 'Vehicles' },
  ];

  return (
    <Modal
      title="HQ Armory, Garage & Roster"
      kicker={`${gang.name} · Safe ${money(gang.cash)}`}
      onClose={closeArmoryRoster}
      width={860}
      footer={
        <button type="button" className="btn lg" onClick={closeArmoryRoster}>
          Close [Esc]
        </button>
      }
    >
      <div className="sub-tabs" role="tablist" aria-label="Armory and Roster sections" style={{ marginBottom: 10 }}>
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={tab === t.id ? 'on' : ''}
            onClick={() => openArmoryRoster(t.id)}
          >
            {t.label}
            {t.countPill != null && (
              <span className="tag good" style={{ marginLeft: 6, padding: '0 5px' }}>
                {t.countPill}
              </span>
            )}
          </button>
        ))}
      </div>

      {(tab === 'recruits' || tab === 'guards') && contextBuilding && (
        <div
          className="row between wrap"
          role="status"
          style={{
            gap: 8,
            padding: '6px 10px',
            marginBottom: 10,
            border: '1px solid var(--brass-line)',
            background: 'rgba(184, 134, 42, 0.14)',
            alignItems: 'center',
          }}
        >
          <span className="tiny">
            🛡 Target premise: Assigning guards for: <b>{buildingName(w, contextBuilding.id)}</b> (
            {contextGuardCount}/{MAX_BUILDING_GUARDS})
            {!contextHasGuardRoom ? ' · Full' : ' · Preselected for guard assignment'}
          </span>
          <span className="row wrap" style={{ gap: 6, alignItems: 'center' }}>
            {guardableBuildings.length > 1 && (
              <select
                aria-label="Switch guard target building"
                className="text-input"
                style={{ padding: '1px 5px', height: 23, fontSize: 11 }}
                value={String(contextBuilding.id)}
                onChange={(e) => {
                  setGuardBuildingPick({});
                  setGuardContextBuilding(e.target.value ? Number(e.target.value) : null);
                }}
              >
                {guardableBuildings.map((b) => (
                  <option key={b.id} value={String(b.id)}>
                    {buildingName(w, b.id)} ({assignedGuardsOfBuilding(w, b.id).length}/
                    {MAX_BUILDING_GUARDS})
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                selectBuilding(contextBuilding.id);
                requestCamera(buildingDoor(w, contextBuilding));
                closeArmoryRoster();
              }}
            >
              Back to {buildingName(w, contextBuilding.id)}
            </button>
            <button
              type="button"
              className="btn sm quiet"
              onClick={() => setGuardContextBuilding(null)}
            >
              Clear target
            </button>
          </span>
        </div>
      )}

      {tab === 'roster' && (
        <CrewsHoodsRosterPanel
          defaultTeamId={armoryContextTeamId}
          loadout={loadout}
          maxHeight={485}
        />
      )}

      {tab === 'recruits' && (
        <div aria-label="Recruit Triage">
          <Hint>
            Send crews on <b>Recruit</b> orders at gyms, pool halls, docks, the labour exchange, or trade unions to
            discover candidates. Triage elite talent into your street crews and sort lower-star bruisers into your{' '}
            <b>Building Guard Roster</b> for dedicated premise defense.
          </Hint>
          <RecruitRosterPanel
            defaultTeamId={armoryContextTeamId}
            contextBuildingId={contextBuilding?.id ?? null}
            onLocated={closeArmoryRoster}
            maxListHeight={395}
          />
        </div>
      )}

      {tab === 'guards' && (
        <div aria-label="Guard Roster and Crew Weapons" style={{ maxHeight: 470, overflowY: 'auto', paddingRight: 4 }}>
          <section style={{ marginBottom: 14 }}>
            <div className="row between wrap" style={{ marginBottom: 6 }}>
              <Kicker>
                Building Guard Roster ({guardRoster.length} guard{guardRoster.length === 1 ? '' : 's'} ·{' '}
                {money(guardRoster.reduce((sum, g) => sum + g.pay, 0))}/wk wages)
              </Kicker>
              <span className="tiny muted">Station up to {MAX_BUILDING_GUARDS} sentries on any owned building — zero Team slots used</span>
            </div>
            {guardRoster.length === 0 ? (
              <Empty>
                Your Building Guard Roster is empty. Hire recruits directly into the Guard Roster on the{' '}
                <b>Recruits</b> tab, or move any reserve/crew hood below with <b>Move to Guard Roster</b>.
              </Empty>
            ) : (
              guardRoster.map((g) => {
                const site = g.assignedGuardBuildingId != null ? w.buildings[g.assignedGuardBuildingId] : null;
                const candidateSites = guardableBuildings.filter(
                  (b) => assignedGuardsOfBuilding(w, b.id).length < MAX_BUILDING_GUARDS,
                );
                const chosenSiteId = resolveGuardDestinationBuildingId(
                  candidateSites,
                  guardBuildingPick[g.id],
                  contextBuilding?.id ?? null,
                );
                return (
                  <div
                    key={g.id}
                    className="row between wrap"
                    style={{ gap: 8, padding: '6px 4px', borderBottom: '1px dotted var(--dots)', alignItems: 'center' }}
                  >
                    <div style={{ minWidth: 185 }}>
                      <b>{g.name}</b>{' '}
                      <span className="tiny muted">({money(g.pay)}/wk)</span>
                      <div className="tiny muted">
                        Guns <Stars value={g.skills.firearms} /> · Fists <Stars value={g.skills.fists} />
                      </div>
                    </div>
                    <div>
                      {site ? (
                        <button
                          type="button"
                          className="btn sm quiet"
                          title="Jump to guarded building"
                          onClick={() => {
                            selectBuilding(site.id);
                            requestCamera(buildingDoor(w, site));
                            closeArmoryRoster();
                          }}
                        >
                          🛡 Guarding <b>{buildingName(w, site.id)}</b>
                        </button>
                      ) : g.status !== 'active' ? (
                        <Pill kind="bad">{g.status}</Pill>
                      ) : (
                        <Pill kind="warn">Unassigned at HQ</Pill>
                      )}
                    </div>
                    <HoodWeaponSelector person={g} loadout={loadout} compact />
                    <div className="row wrap" style={{ gap: 4 }}>
                      {site ? (
                        <button
                          type="button"
                          className="btn sm"
                          onClick={() =>
                            notify(act((s) => unassignGuardFromBuilding(s.world, gang.id, site.id, g.id))!)
                          }
                        >
                          Stand Down
                        </button>
                      ) : (
                        g.status === 'active' &&
                        candidateSites.length > 0 && (
                          <>
                            <select
                              aria-label={`Select building for ${g.name}`}
                              className="text-input"
                              style={{ padding: '1px 5px', height: 23, fontSize: 11, maxWidth: 145 }}
                              value={chosenSiteId}
                              onChange={(e) =>
                                setGuardBuildingPick((prev) => ({ ...prev, [g.id]: e.target.value }))
                              }
                            >
                              {candidateSites.map((b) => (
                                <option key={b.id} value={String(b.id)}>
                                  {buildingName(w, b.id)} ({assignedGuardsOfBuilding(w, b.id).length}/{MAX_BUILDING_GUARDS})
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              className="btn sm brass"
                              disabled={!chosenSiteId}
                              onClick={() =>
                                notify(
                                  act((s) =>
                                    assignGuardToBuilding(s.world, gang.id, Number(chosenSiteId), g.id),
                                  )!,
                                )
                              }
                            >
                              Station
                            </button>
                          </>
                        )
                      )}
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => notify(act((s) => transferGuardToPool(s.world, gang.id, g.id))!)}
                      >
                        Return to HQ Pool
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </section>

          <section>
            <Kicker style={{ marginBottom: 6 }}>Boss, Crews &amp; HQ Reserve — Personal Weapon Assignments</Kicker>
            {(() => {
              const rows: { person: Person; badge: string; canMoveToGuard: boolean }[] = [];
              const boss = w.people[gang.bossId];
              if (boss && boss.status !== 'dead') {
                rows.push({ person: boss, badge: 'Boss', canMoveToGuard: false });
              }
              for (const tm of teams) {
                const lt = w.people[tm.lieutenantId];
                if (lt && lt.status !== 'dead') {
                  rows.push({ person: lt, badge: `${tm.name} (Lt)`, canMoveToGuard: false });
                }
                for (const mid of tm.memberIds) {
                  const m = w.people[mid];
                  if (m && m.status !== 'dead') {
                    rows.push({ person: m, badge: tm.name, canMoveToGuard: m.status === 'active' });
                  }
                }
              }
              for (const pid of gang.poolIds) {
                const p = w.people[pid];
                if (p && p.status !== 'dead') {
                  rows.push({ person: p, badge: 'HQ Pool', canMoveToGuard: p.status === 'active' });
                }
              }
              if (!rows.length) return <Empty>No active street members.</Empty>;
              return rows.map(({ person, badge, canMoveToGuard }) => (
                <div
                  key={person.id}
                  className="row between wrap"
                  style={{ gap: 8, padding: '5px 4px', borderBottom: '1px dotted var(--dots)', alignItems: 'center' }}
                >
                  <div style={{ minWidth: 195 }}>
                    <b>{person.name}</b> <span className="tag">{badge}</span>
                    <div className="tiny muted">
                      Guns <Stars value={person.skills.firearms} /> · Fists <Stars value={person.skills.fists} />
                    </div>
                  </div>
                  <HoodWeaponSelector person={person} loadout={loadout} />
                  <div>
                    {canMoveToGuard && (
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => notify(act((s) => transferToGuardRoster(s.world, gang.id, person.id))!)}
                      >
                        Move to Guard Roster
                      </button>
                    )}
                  </div>
                </div>
              ));
            })()}
          </section>
        </div>
      )}

      {tab === 'armory' && (
        <WeaponsArmoryPanel
          defaultTeamId={armoryContextTeamId}
          loadout={loadout}
          maxHeight={470}
        />
      )}

      {tab === 'garage' && (
        <VehiclesGaragePanel defaultTeamId={armoryContextTeamId} maxHeight={470} />
      )}
    </Modal>
  );
}
