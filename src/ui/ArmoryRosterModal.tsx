import { useMemo, useState } from 'react';
import { act, useGame, type ArmoryRosterTab } from '../app/store';
import {
  assignedGuardsOfBuilding,
  assignGuardToBuilding,
  buyVehicle,
  buyWeapon,
  hireRecruit,
  hireRecruitToGuardRoster,
  MAX_BUILDING_GUARDS,
  sellVehicle,
  sellWeapon,
  setPreferredWeapon,
  transferGuardToPool,
  transferToGuardRoster,
  unassignGuardFromBuilding,
} from '../sim/api';
import { VEHICLES, VEHICLE_ORDER, WEAPONS, WEAPON_ORDER } from '../sim/constants';
import { specialistAskingWage } from '../sim/originalWages';
import type { Building, ID, Person, VehicleId, WeaponId, WorldState } from '../sim/types';
import { allocateGangWeapons, type Firearm, type Loadout } from '../sim/weapons';
import { buildingDoor, buildingName, money, ownedBuildings, skillAvg, teamsOf } from '../sim/world';
import { Empty, Hint, Icon, Kicker, Modal, Pill, SkillList, Stars } from './common';
import { isStaffRole, recruitVenueLabel, STAFF_SKILLS } from './organizer/recruitTabs';
import { Portrait } from './Portrait';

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

type RecruitSortMode = 'found' | 'combatDesc' | 'overallAsc' | 'businessDesc';
type RecruitFilterRole = 'all' | 'hood' | 'staff';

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
  const tab = useGame((s) => s.armoryRosterTab);
  const armoryTargetBuildingId = useGame((s) => s.armoryTargetBuildingId);
  const selectedBuildingId = useGame((s) => s.selectedBuildingId);
  const openArmoryRoster = useGame((s) => s.openArmoryRoster);
  const closeArmoryRoster = useGame((s) => s.closeArmoryRoster);
  const requestCamera = useGame((s) => s.requestCamera);
  const selectBuilding = useGame((s) => s.selectBuilding);
  const notify = useGame((s) => s.notify);
  useGame((s) => s.version);

  const [sortMode, setSortMode] = useState<RecruitSortMode>('combatDesc');
  const [roleFilter, setRoleFilter] = useState<RecruitFilterRole>('all');
  const [hireTargetTeam, setHireTargetTeam] = useState<string>('pool');
  const [guardBuildingPick, setGuardBuildingPick] = useState<Record<ID, string>>({});

  if (!sim) return null;
  const w = sim.world;
  const gang = sim.playerGang;
  const teams = teamsOf(w, gang);
  const loadout = useMemo(() => allocateGangWeapons(w, gang.id), [w, gang.id, w.week, w.minute, sim]);

  const recruits = gang.recruitIds
    .map((id) => w.people[id])
    .filter((p): p is Person => !!p && p.status === 'active' && p.gangId == null);

  const sortedRecruits = [...recruits]
    .filter((p) =>
      roleFilter === 'all' ? true : roleFilter === 'hood' ? p.role === 'hood' : isStaffRole(p.role),
    )
    .sort((a, b) => {
      if (sortMode === 'combatDesc') {
        return (
          b.skills.firearms + b.skills.fists + b.skills.intimidation * 0.5 -
          (a.skills.firearms + a.skills.fists + a.skills.intimidation * 0.5)
        );
      }
      if (sortMode === 'overallAsc') {
        const allSkills = ['firearms', 'fists', 'intimidation', 'driving', 'stealth', 'business', 'organization', 'intelligence'] as const;
        return skillAvg(a, [...allSkills]) - skillAvg(b, [...allSkills]);
      }
      if (sortMode === 'businessDesc') {
        return (
          b.skills.business + b.skills.organization + b.skills.intelligence -
          (a.skills.business + a.skills.organization + a.skills.intelligence)
        );
      }
      return 0;
    });

  const guardRoster = (gang.guardPoolIds ?? [])
    .map((id) => w.people[id])
    .filter((p): p is Person => !!p && p.gangId === gang.id && p.status !== 'dead');

  const guardableBuildings: Building[] = ownedBuildings(w, gang.id).filter(
    (b) => b.cls !== 'empty' && b.state !== 'destroyed' && b.fbiClosedWeek == null,
  );
  const rawContextId = armoryTargetBuildingId ?? selectedBuildingId;
  const contextBuilding =
    rawContextId != null
      ? guardableBuildings.find((b) => b.id === rawContextId) ?? null
      : null;
  const contextGuardCount = contextBuilding
    ? assignedGuardsOfBuilding(w, contextBuilding.id).length
    : 0;
  const contextHasGuardRoom =
    contextBuilding != null && contextGuardCount < MAX_BUILDING_GUARDS;

  const guardSet = new Set(gang.guardPoolIds ?? []);
  const equippedByCrews: Record<WeaponId, number> = {
    pistol: 0, shotgun: 0, rifle: 0, tommy: 0, twinPistols: 0, explosives: 0,
  };
  const equippedByGuards: Record<WeaponId, number> = {
    pistol: 0, shotgun: 0, rifle: 0, tommy: 0, twinPistols: 0, explosives: 0,
  };
  for (const [pid, wid] of loadout.entries()) {
    if (guardSet.has(pid)) equippedByGuards[wid] = (equippedByGuards[wid] ?? 0) + 1;
    else equippedByCrews[wid] = (equippedByCrews[wid] ?? 0) + 1;
  }

  const buyMultipleWeapons = (wid: WeaponId, count: number) => {
    let bought = 0;
    let lastRes = null;
    for (let i = 0; i < count; i++) {
      const res = act((s) => buyWeapon(s.world, gang.id, wid));
      lastRes = res;
      if (!res?.ok) break;
      bought++;
    }
    if (bought > 1) {
      notify({ ok: true, message: `Bought ${bought} × ${WEAPONS[wid].name} into HQ Vault.` });
    } else if (lastRes) {
      notify(lastRes);
    }
  };

  const TABS: { id: ArmoryRosterTab; label: string; badge?: number }[] = [
    { id: 'recruits', label: 'Recruits', badge: recruits.length || undefined },
    { id: 'guards', label: `Guards & Weapons (${guardRoster.length})` },
    { id: 'armory', label: 'HQ Armory' },
    { id: 'garage', label: 'HQ Garage' },
  ];

  return (
    <Modal
      title="HQ Armory, Garage & Roster"
      kicker={`${gang.name} · Safe ${money(gang.cash)}`}
      onClose={closeArmoryRoster}
      width={780}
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
            {t.badge != null && (
              <span className="tag good" style={{ marginLeft: 6, padding: '0 5px' }}>
                {t.badge}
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
            🛡 Target premise: <b>{buildingName(w, contextBuilding.id)}</b> ({contextGuardCount}/
            {MAX_BUILDING_GUARDS} guards)
            {!contextHasGuardRoom ? ' · Full' : ' · Preselected for guard assignment'}
          </span>
          <span className="row wrap" style={{ gap: 6 }}>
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
              onClick={() => openArmoryRoster(tab, null)}
            >
              Clear target
            </button>
          </span>
        </div>
      )}

      {tab === 'recruits' && (
        <div aria-label="Recruit Triage">
          <Hint>
            Send crews on <b>Recruit</b> orders at gyms, pool halls, docks, the labour exchange, or trade unions to
            discover candidates. Triage elite talent into your street crews and sort lower-star bruisers into your{' '}
            <b>Building Guard Roster</b> for dedicated premise defense.
          </Hint>
          <div className="row between wrap" style={{ gap: 8, margin: '8px 0 10px' }}>
            <div className="row wrap" style={{ gap: 6, alignItems: 'center' }}>
              <span className="tiny muted">Sort:</span>
              <button
                type="button"
                className={`btn sm${sortMode === 'combatDesc' ? ' brass' : ''}`}
                onClick={() => setSortMode('combatDesc')}
              >
                Best Combat
              </button>
              <button
                type="button"
                className={`btn sm${sortMode === 'overallAsc' ? ' brass' : ''}`}
                onClick={() => setSortMode('overallAsc')}
                title="Surface cheaper 1–2 star bruisers first to hire as Building Guards"
              >
                Lowest Overall (Guard Triage)
              </button>
              <button
                type="button"
                className={`btn sm${sortMode === 'businessDesc' ? ' brass' : ''}`}
                onClick={() => setSortMode('businessDesc')}
              >
                Best Business / Org
              </button>
              <button
                type="button"
                className={`btn sm${sortMode === 'found' ? ' brass' : ''}`}
                onClick={() => setSortMode('found')}
              >
                As Found
              </button>
            </div>
            <div className="row wrap" style={{ gap: 6, alignItems: 'center' }}>
              <span className="tiny muted">Filter:</span>
              {(['all', 'hood', 'staff'] as const).map((rf) => (
                <button
                  key={rf}
                  type="button"
                  className={`btn sm${roleFilter === rf ? ' on' : ''}`}
                  onClick={() => setRoleFilter(rf)}
                >
                  {rf === 'all' ? 'All' : rf === 'hood' ? 'Hoods' : 'Specialists'}
                </button>
              ))}
              <span className="tiny muted" style={{ marginLeft: 4 }}>Crew target:</span>
              <select
                aria-label="Crew hire destination"
                className="text-input"
                style={{ padding: '2px 6px', height: 25, fontSize: 12 }}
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
            </div>
          </div>

          <div style={{ maxHeight: 410, overflowY: 'auto', paddingRight: 4 }}>
            {sortedRecruits.length === 0 ? (
              <Empty>
                No discovered recruits waiting. Dispatch a crew on a <b>Recruit</b> order at a gymnasium, pool hall,
                docks, labour exchange, or trade union to scout new muscle.
              </Empty>
            ) : (
              sortedRecruits.map((p) => {
                const staff = isStaffRole(p.role);
                const wage = staff ? specialistAskingWage(w, p, gang.id) : p.payDemand;
                const venue = recruitVenueLabel(w, p);
                return (
                  <div
                    key={p.id}
                    style={{
                      padding: '8px 6px',
                      borderBottom: '1px dotted var(--dots)',
                    }}
                  >
                    <div className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
                      <Portrait person={p} size={52} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row between wrap">
                          <b>{p.name}</b>
                          <span className="tiny mono">
                            {p.role} · <b>{money(wage)}/wk</b>
                            {venue ? ` · at ${venue}` : ''}
                          </span>
                        </div>
                        <div style={{ margin: '5px 0' }}>
                          <SkillList skills={p.skills} columns={3} only={staff ? STAFF_SKILLS : undefined} />
                        </div>
                        <div className="row wrap" style={{ gap: 6 }}>
                          {staff ? (
                            <button
                              type="button"
                              className="btn sm brass"
                              onClick={() => notify(act((s) => hireRecruit(s.world, gang.id, p.id, 'pool'))!)}
                            >
                              Hire as {p.role}
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="btn sm brass"
                                onClick={() => {
                                  const teamId = hireTargetTeam === 'pool' ? undefined : Number(hireTargetTeam);
                                  notify(
                                    act((s) =>
                                      hireRecruit(
                                        s.world,
                                        gang.id,
                                        p.id,
                                        teamId != null ? 'team' : 'pool',
                                        teamId,
                                      ),
                                    )!,
                                  );
                                }}
                              >
                                {hireTargetTeam === 'pool'
                                  ? 'Hire to HQ Pool'
                                  : `Hire to ${w.teams[Number(hireTargetTeam)]?.name ?? 'Crew'}`}
                              </button>
                                <button
                                  type="button"
                                  className="btn sm"
                                  title="Hire directly into your dedicated Building Guard Roster without using a crew slot"
                                  onClick={() =>
                                    notify(act((s) => hireRecruitToGuardRoster(s.world, gang.id, p.id))!)
                                  }
                                >
                                  🛡 Hire to Building Guard Roster
                                </button>
                                {contextBuilding && contextHasGuardRoom && (
                                  <button
                                    type="button"
                                    className="btn sm brass"
                                    title={`Hire into Building Guard Roster and immediately station at ${buildingName(w, contextBuilding.id)}`}
                                    onClick={() => {
                                      const res = act((s) => {
                                        const hired = hireRecruitToGuardRoster(s.world, gang.id, p.id);
                                        if (!hired.ok) return hired;
                                        return assignGuardToBuilding(s.world, gang.id, contextBuilding.id, p.id);
                                      });
                                      if (res) notify(res);
                                    }}
                                  >
                                    🛡 Hire &amp; Station at {buildingName(w, contextBuilding.id)}
                                  </button>
                                )}
                              <button
                                type="button"
                                className="btn sm quiet"
                                onClick={() => notify(act((s) => hireRecruit(s.world, gang.id, p.id, 'lieutenant'))!)}
                              >
                                Hire as Lieutenant
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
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
        <div aria-label="HQ Armory" style={{ maxHeight: 470, overflowY: 'auto', paddingRight: 4 }}>
          <Hint>
            Buy and sell firearms and explosives directly into your central <b>HQ Vault</b> without needing a free
            lieutenant. Building Guards, HQ Reserve hoods, the Boss, and any hood with an explicit weapon preference
            draw directly from HQ Vault stock.
          </Hint>
          {WEAPON_ORDER.map((wid) => {
            const spec = WEAPONS[wid];
            const hqVault = gang.weapons[wid] ?? 0;
            const teamTotal = teams.reduce((sum, tm) => sum + (tm.weapons[wid] ?? 0), 0);
            const inCrewHands = equippedByCrews[wid] ?? 0;
            const inGuardHands = equippedByGuards[wid] ?? 0;
            const concealTag =
              wid === 'pistol' || wid === 'twinPistols'
                ? 'Concealable sidearm'
                : wid === 'explosives'
                  ? 'Demolition charge (Bomb orders)'
                  : 'Heavy longarm (visible to police when drawn)';
            return (
              <div key={wid} style={{ padding: '8px 4px', borderBottom: '1px dotted var(--dots)' }}>
                <div className="row between wrap" style={{ gap: 8 }}>
                  <div>
                    <b>
                      <Icon name={`weapons/${wid}`} size={18} /> {spec.name}
                    </b>{' '}
                    <span className="tiny muted">· {concealTag}</span>
                    <div className="tiny muted" style={{ marginTop: 2 }}>
                      {spec.desc}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <b className="mono">{money(spec.cost)}</b>
                    <div className="tiny muted">resale {money(Math.round(spec.cost * 0.5))}</div>
                  </div>
                </div>
                <div className="row between wrap" style={{ gap: 8, marginTop: 6, alignItems: 'center' }}>
                  <div className="row wrap" style={{ gap: 6 }}>
                    <span className="tag good">HQ Vault: {hqVault}</span>
                    <span className="tag">Team Caches: {teamTotal}</span>
                    {wid !== 'explosives' && (
                      <>
                        <span className="tag">Equipped by Crews: {inCrewHands}</span>
                        <span className="tag">Equipped by Guards: {inGuardHands}</span>
                      </>
                    )}
                  </div>
                  <div className="row wrap" style={{ gap: 5 }}>
                    <button
                      type="button"
                      className="btn sm brass"
                      disabled={gang.cash < spec.cost}
                      onClick={() => buyMultipleWeapons(wid, 1)}
                    >
                      Buy +1
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={gang.cash < spec.cost}
                      onClick={() => buyMultipleWeapons(wid, 5)}
                    >
                      Buy +5
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={hqVault <= 0}
                      onClick={() => notify(act((s) => sellWeapon(s.world, gang.id, wid))!)}
                    >
                      Sell −1
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {tab === 'garage' && (
        <div aria-label="HQ Garage" style={{ maxHeight: 470, overflowY: 'auto', paddingRight: 4 }}>
          <Hint>
            Cars bought into <b>HQ Curb</b> park immediately outside your headquarters so the Boss, bodyguards, or any
            street hood can board them directly — no lieutenant required.
          </Hint>
          {VEHICLE_ORDER.map((vid: VehicleId) => {
            const spec = VEHICLES[vid];
            const hqCars = gang.vehicles[vid] ?? 0;
            const teamCars = teams.reduce((sum, tm) => sum + (tm.vehicles[vid] ?? 0), 0);
            const staffCars =
              (gang.staffVehicles?.accountant === vid ? 1 : 0) + (gang.staffVehicles?.lawyer === vid ? 1 : 0);
            const fleetEntries = Object.entries(w.vehicleFleet ?? {}).filter(
              ([, fv]) => fv.gangId === gang.id && fv.kind === vid,
            );
            const movingOnStreet = fleetEntries.filter(([, fv]) => fv.occupantIds.length > 0).length;
            return (
              <div key={vid} style={{ padding: '10px 4px', borderBottom: '1px dotted var(--dots)' }}>
                <div className="row between wrap" style={{ gap: 8 }}>
                  <div>
                    <b>
                      <Icon name={`vehicles/${vid}`} size={18} /> {spec.name}
                    </b>
                    <div className="tiny muted" style={{ marginTop: 2 }}>
                      {spec.desc}
                    </div>
                    <div className="tiny" style={{ marginTop: 3 }}>
                      Seats <b>{spec.capacity}</b> · Trunk cargo <b>{spec.cargo}</b> cases · Speed{' '}
                      <b>{Math.round(spec.speed * 100)}%</b> · Clean local plates
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <b className="mono">{money(spec.cost)}</b>
                    <div className="tiny muted">resale {money(Math.round(spec.cost * 0.5))}</div>
                  </div>
                </div>
                <div className="row between wrap" style={{ gap: 8, marginTop: 8, alignItems: 'center' }}>
                  <div className="row wrap" style={{ gap: 6 }}>
                    <span className="tag good">HQ Curbside: {hqCars}</span>
                    <span className="tag">Team Cars: {teamCars}</span>
                    {staffCars > 0 && <span className="tag">Specialist Cars: {staffCars}</span>}
                    <span className="tag">
                      {movingOnStreet > 0 ? `${movingOnStreet} active on street` : `${fleetEntries.length} parked ready`}
                    </span>
                  </div>
                  <div className="row wrap" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="btn sm brass"
                      disabled={gang.cash < spec.cost}
                      onClick={() => notify(act((s) => buyVehicle(s.world, gang.id, vid))!)}
                    >
                      Buy to HQ Curb ({money(spec.cost)})
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={hqCars <= 0}
                      onClick={() => notify(act((s) => sellVehicle(s.world, gang.id, vid))!)}
                    >
                      Sell from HQ
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Modal>
  );
}
