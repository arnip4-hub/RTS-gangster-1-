import { Fragment, useState } from 'react';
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
import { WeekClock, weekTime24 } from './WeekClock';
import { filterRecruits, isStaffRole, recruitVenueLabel, STAFF_SKILLS } from './organizer/recruitTabs';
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

type RecruitSortMode = 'found' | 'combatDesc' | 'overallAsc' | 'businessDesc' | 'wage';
type RecruitFilterRole = 'all' | 'hood' | 'staff';

export function ArmoryRosterModal() {
  const sim = useGame((s) => s.sim);
  const tab = useGame((s) => s.armoryRosterTab);
  const openArmoryRoster = useGame((s) => s.openArmoryRoster);
  const closeArmoryRoster = useGame((s) => s.closeArmoryRoster);
  const requestCamera = useGame((s) => s.requestCamera);
  const selectBuilding = useGame((s) => s.selectBuilding);
  const notify = useGame((s) => s.notify);
  useGame((s) => s.version);

  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<ID | null>(null);
  const paused = useGame(s => s.paused);
  const toast = useGame(s => s.toast);
  const [priorNotice] = useState(toast);
  const clearToast = useGame(s => s.clearToast);
  const [sortMode, setSortMode] = useState<RecruitSortMode>('combatDesc');
  const [roleFilter, setRoleFilter] = useState<RecruitFilterRole>('all');
  const [hireTargetTeam, setHireTargetTeam] = useState<string>('pool');
  const [guardBuildingPick, setGuardBuildingPick] = useState<Record<ID, string>>({});

  if (!sim) return null;
  const w = sim.world;
  const gang = sim.playerGang;
  const teams = teamsOf(w, gang);
  const loadout = allocateGangWeapons(w, gang.id);

  const recruits = gang.recruitIds
    .map((id) => w.people[id])
    .filter((p): p is Person => !!p && p.status === 'active' && p.gangId == null);

  const wage = (p: Person) => isStaffRole(p.role) ? specialistAskingWage(w, p, gang.id) : p.payDemand;
  const target = teams.find(t => String(t.id) === hireTargetTeam);
  const sortedRecruits = filterRecruits(w, recruits, query)
    .filter((p) =>
      roleFilter === 'all' ? true : roleFilter === 'hood' ? !isStaffRole(p.role) : isStaffRole(p.role),
    )
    .sort((a, b) => {
      if (sortMode === 'wage') return wage(a) - wage(b);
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
      width={990}
      footer={
        <div className="hq-controls">
          {toast && toast !== priorNotice && <div className="hq-notice" role={toast.bad ? 'alert' : 'status'}>
            {toast.text}
            <button type="button" aria-label="Dismiss message" onClick={clearToast}>×</button>
          </div>}
          <b>{weekTime24(w.minute, true)} · {paused ? 'Paused' : 'Live'}</b>
          <WeekClock/>
          <button type="button" className="btn" onClick={closeArmoryRoster}>Close [Esc]</button>
        </div>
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

      {tab === 'recruits' && (
        <div className="hire-desk" aria-label="Recruit Triage">
          <div className="hire-filters">
            <input type="search" aria-label="Search recruits" placeholder="Name, skill or venue" value={query} onChange={e=>setQuery(e.target.value)}/>
            <select aria-label="Recruit role" value={roleFilter} onChange={e=>setRoleFilter(e.target.value as RecruitFilterRole)}>
              <option value="all">All roles</option>
              <option value="hood">Hoods</option>
              <option value="staff">Specialists</option>
            </select>
            <select aria-label="Sort recruits" value={sortMode} onChange={e=>setSortMode(e.target.value as RecruitSortMode)}>
              <option value="combatDesc">Best combat</option>
              <option value="overallAsc">Lowest overall</option>
              <option value="businessDesc">Best business / org.</option>
              <option value="wage">Lowest wage</option>
              <option value="found">As found</option>
            </select>
            <label>Hire to
              <select aria-label="Crew hire destination" value={target?.id ?? 'pool'} onChange={e=>setHireTargetTeam(e.target.value)}>
                <option value="pool">HQ pool</option>
                {teams.map(t=><option key={t.id} value={t.id}>{t.name} ({t.memberIds.length+1}/9)</option>)}
              </select>
            </label>
          </div>
          {!recruits.length ? <Empty>Send a crew on a <b>Recruit</b> order at a gym, pool hall, docks, labour exchange or trade union to find candidates.</Empty>
            : !sortedRecruits.length ? <Empty>No matches. <button className="btn sm" onClick={()=>{setQuery('');setRoleFilter('all');}}>Clear filters</button></Empty>
            : <div className="hire-scroll">
              <table aria-label="Available recruits">
                <thead><tr><th>Candidate</th><th>Guns</th><th>Fists</th><th>Drive</th><th>Stealth</th><th>Org.</th><th>Wage/wk</th><th>Assignment</th></tr></thead>
                <tbody>{sortedRecruits.map(p=>{
                  const staff = isStaffRole(p.role);
                  const open = expanded === p.id;
                  const venue = recruitVenueLabel(w,p);
                  return <Fragment key={p.id}>
                    <tr>
                      <th scope="row">
                        <button className="hire-profile" aria-expanded={open} onClick={()=>setExpanded(open?null:p.id)}>
                          <Portrait person={p} size={40}/>
                          <span>{p.name}<small>{open?'Close file':'View full file'} ›</small></span>
                        </button>
                      </th>
                      {staff ? <td colSpan={5}>{p.role} · Intelligence <Stars value={p.skills.intelligence}/></td>
                        : (['firearms','fists','driving','stealth','organization'] as const).map(skill=>
                          <td key={skill} title={skill+' '+p.skills[skill]} aria-label={skill+' '+p.skills[skill]+' of 5'}><Stars value={p.skills[skill]}/></td>)}
                      <td><b>{money(wage(p))}</b></td>
                      <td><div className="hire-actions">
                        {staff ? <button onClick={()=>notify(act(s=>hireRecruit(s.world,gang.id,p.id,'pool'))!)}>Hire as {p.role}</button>
                          : <>
                            <button title={target?.name ?? 'HQ pool'} onClick={()=>notify(act(s=>hireRecruit(s.world,gang.id,p.id,target?'team':'pool',target?.id))!)}>
                              {target?'Hire to crew':'Hire to HQ pool'}
                            </button>
                            <button onClick={()=>notify(act(s=>hireRecruitToGuardRoster(s.world,gang.id,p.id))!)}>Hire as guard</button>
                          </>}
                      </div></td>
                    </tr>
                    {open && <tr className="hire-detail"><td colSpan={8}>
                      <div className="row between wrap">
                        <b>{p.role}{venue && ' · '+venue}</b>
                        {!staff && <button className="btn sm" onClick={()=>notify(act(s=>hireRecruit(s.world,gang.id,p.id,'lieutenant'))!)}>Hire as Lieutenant</button>}
                      </div>
                      <SkillList skills={p.skills} columns={3} only={staff ? STAFF_SKILLS : undefined}/>
                    </td></tr>}
                  </Fragment>;
                })}</tbody>
              </table>
            </div>}
          <p>Guards use no crew slots. Open a candidate’s file for full skills and lieutenant hiring.</p>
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
                const chosenSiteId = guardBuildingPick[g.id] ?? (candidateSites[0] ? String(candidateSites[0].id) : '');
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
