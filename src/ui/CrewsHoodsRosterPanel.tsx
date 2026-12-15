import { useEffect, useState } from 'react';
import { act, useGame } from '../app/store';
import {
  demote,
  moveToPool,
  moveToTeam,
  payCrewBonus,
  promote,
  sackPerson,
  setPay,
  transferToGuardRoster,
} from '../sim/api';
import { streetLocation } from '../sim/cityLayout';
import { MAX_TEAMS, MAX_TEAM_SIZE, ORDERS } from '../sim/constants';
import { restingStatus } from '../sim/transport';
import type { ID, Person, Team, WorldState } from '../sim/types';
import type { Loadout } from '../sim/weapons';
import { buildingName, money, teamsOf } from '../sim/world';
import { HoodWeaponSelector } from './ArmoryRosterModal';
import { Empty, Stars } from './common';
import { selectCrewTab } from './HoodsCommandBar';
import { Portrait } from './Portrait';

const STATUS_LABELS: Record<string, string> = {
  arrested: 'Arrested',
  onTrial: 'On trial',
  jailed: 'In prison',
  kidnapped: 'Kidnapped',
  beaten: 'Recovering',
  dead: 'Dead',
};

function describeMemberStatus(w: WorldState, p: Person): string {
  if (p.status !== 'active') return STATUS_LABELS[p.status] ?? p.status;
  if (p.orderId != null && w.orders[p.orderId]) {
    const o = w.orders[p.orderId];
    return `${ORDERS[o.type].name} (${o.state})`;
  }
  if (p.streetOrder) {
    return `Street: ${p.streetOrder.type}`;
  }
  if (p.buildingId != null && w.buildings[p.buildingId]) {
    return `Inside ${buildingName(w, p.buildingId)}`;
  }
  const loc = streetLocation(w, p.pos);
  return loc ? `${restingStatus(w, p)} · ${loc}` : restingStatus(w, p);
}

function InlinePayControl({ person }: { person: Person }) {
  const notify = useGame((s) => s.notify);
  const step = Math.max(5, Math.round(person.payDemand * 0.1));
  const underpaid = person.pay < person.payDemand;

  return (
    <span className="row wrap tiny" style={{ gap: 3, alignItems: 'center' }}>
      <span className="muted">Pay:</span>
      <button
        type="button"
        className="btn sm"
        style={{ padding: '1px 5px' }}
        title="Decrease weekly pay"
        onClick={() => notify(act((s) => setPay(s.world, person.id, Math.max(0, person.pay - step)))!)}
      >
        −
      </button>
      <input
        type="number"
        aria-label={`Weekly pay for ${person.name}`}
        className="text-input mono"
        min={0}
        step={5}
        style={{ width: 58, height: 22, padding: '1px 4px', fontSize: 11 }}
        value={person.pay}
        onChange={(e) => {
          const val = Number(e.target.value);
          if (Number.isFinite(val) && val >= 0) {
            act((s) => setPay(s.world, person.id, val));
          }
        }}
      />
      <button
        type="button"
        className="btn sm"
        style={{ padding: '1px 5px' }}
        title="Increase weekly pay"
        onClick={() => notify(act((s) => setPay(s.world, person.id, person.pay + step))!)}
      >
        +
      </button>
      {underpaid ? (
        <button
          type="button"
          className="btn sm brass"
          style={{ padding: '1px 6px' }}
          title={`Match ${person.name}'s demand of ${money(person.payDemand)}/wk`}
          onClick={() => notify(act((s) => setPay(s.world, person.id, person.payDemand))!)}
        >
          Meet ({money(person.payDemand)})
        </button>
      ) : (
        <span className="muted">(wants {money(person.payDemand)})</span>
      )}
    </span>
  );
}

export function CrewsHoodsRosterPanel({
  defaultTeamId = null,
  loadout,
  maxHeight = 490,
}: {
  defaultTeamId?: ID | null;
  loadout: Loadout;
  maxHeight?: number;
}) {
  const sim = useGame((s) => s.sim);
  const selectedTeamId = useGame((s) => s.selectedTeamId);
  const organizerOpen = useGame((s) => s.organizerOpen);
  const notify = useGame((s) => s.notify);
  useGame((s) => s.version);

  const w = sim?.world;
  const gang = sim?.playerGang;
  const teams: Team[] = w && gang ? teamsOf(w, gang) : [];

  const initialKey = () => {
    const candidate = defaultTeamId ?? selectedTeamId ?? teams[0]?.id ?? null;
    return candidate != null && teams.some((t) => t.id === candidate) ? String(candidate) : 'pool';
  };

  const [focusKey, setFocusKey] = useState<string>(initialKey);

  useEffect(() => {
    if (defaultTeamId != null && teams.some((t) => t.id === defaultTeamId)) {
      setFocusKey(String(defaultTeamId));
    }
  }, [defaultTeamId]);

  if (!sim || !w || !gang) return null;

  const resolvedTeam: Team | null =
    focusKey !== 'pool'
      ? teams.find((t) => String(t.id) === focusKey) ?? teams[0] ?? null
      : null;

  const lt = resolvedTeam ? w.people[resolvedTeam.lieutenantId] ?? null : null;
  const crewMembers: Person[] = resolvedTeam
    ? resolvedTeam.memberIds
        .map((id) => w.people[id])
        .filter((p): p is Person => !!p && p.gangId === gang.id && p.status !== 'dead')
    : [];
  const poolHoods: Person[] = gang.poolIds
    .map((id) => w.people[id])
    .filter((p): p is Person => !!p && p.gangId === gang.id && p.role === 'hood' && p.status !== 'dead');

  const canPromoteMoreCrews = gang.teamIds.length < MAX_TEAMS;
  const crewHasRoom = resolvedTeam != null && resolvedTeam.memberIds.length < MAX_TEAM_SIZE - 1;
  const guardRosterEnabled = Array.isArray(gang.guardPoolIds);

  const pickTeam = (key: string) => {
    setFocusKey(key);
    if (key !== 'pool') {
      const tid = Number(key);
      if (w.teams[tid]) {
        if (!organizerOpen && w.phase === 'week') selectCrewTab(`team:${tid}`);
        else useGame.getState().selectTeam(tid);
      }
    }
  };

  const handlePromoteHood = (personId: ID) => {
    const beforeIds = new Set(gang.teamIds);
    const res = act((s) => promote(s.world, gang.id, personId));
    if (!res) return;
    notify(res);
    if (res.ok && useGame.getState().sim) {
      const freshGang = useGame.getState().sim!.playerGang;
      const newTeamId = freshGang.teamIds.find((id) => !beforeIds.has(id));
      if (newTeamId != null) {
        pickTeam(String(newTeamId));
      }
    }
  };

  return (
    <div
      className="crews-hoods-roster-panel"
      aria-label="Crews and Hoods Roster"
      style={{ maxHeight, overflowY: 'auto', paddingRight: 4 }}
    >
      {/* Active Crew Selector Strip */}
      <div
        className="row between wrap"
        style={{
          gap: 8,
          padding: '7px 10px',
          marginBottom: 10,
          border: '1px solid var(--brass-line)',
          background: 'rgba(184, 134, 42, 0.12)',
          alignItems: 'center',
        }}
      >
        <div className="row wrap" style={{ gap: 5, alignItems: 'center' }}>
          <span className="tiny">
            <b>Active Crews ({teams.length}/{MAX_TEAMS}):</b>
          </span>
          {teams.map((tm, idx) => {
            const active = resolvedTeam?.id === tm.id && focusKey !== 'pool';
            return (
              <button
                key={tm.id}
                type="button"
                aria-pressed={active}
                className={`btn sm${active ? ' brass' : ''}`}
                onClick={() => pickTeam(String(tm.id))}
              >
                [{idx + 1}] {tm.name} ({tm.memberIds.length + 1}/{MAX_TEAM_SIZE})
              </button>
            );
          })}
          <button
            type="button"
            aria-pressed={focusKey === 'pool' || !resolvedTeam}
            className={`btn sm${focusKey === 'pool' || !resolvedTeam ? ' brass' : ''}`}
            onClick={() => pickTeam('pool')}
          >
            HQ Reserve Pool ({poolHoods.length})
          </button>
        </div>

        <label className="row tiny" style={{ gap: 5, alignItems: 'center' }}>
          <span className="muted">Focus:</span>
          <select
            aria-label="Select crew to manage"
            className="text-input"
            style={{ height: 24, padding: '1px 6px', fontSize: 11.5 }}
            value={resolvedTeam && focusKey !== 'pool' ? String(resolvedTeam.id) : 'pool'}
            onChange={(e) => pickTeam(e.target.value)}
          >
            {teams.map((tm, idx) => (
              <option key={tm.id} value={String(tm.id)}>
                [{idx + 1}] {tm.name} ({tm.memberIds.length + 1}/{MAX_TEAM_SIZE})
              </option>
            ))}
            <option value="pool">HQ Reserve Pool ({poolHoods.length})</option>
          </select>
        </label>
      </div>

      {/* Selected Crew Lieutenant Header Card */}
      {resolvedTeam && lt && (
        <section
          aria-label="Selected Crew Lieutenant"
          style={{
            padding: '8px 10px',
            marginBottom: 10,
            border: '1px solid var(--brass-line)',
            background: 'rgba(255, 248, 232, 0.55)',
          }}
        >
          <div className="row between wrap" style={{ gap: 10, alignItems: 'flex-start' }}>
            <div className="row" style={{ gap: 10, alignItems: 'center', minWidth: 0, flex: '1 1 260px' }}>
              <div className="avatar">
                <Portrait person={lt} gang={gang} size={46} />
              </div>
              <div style={{ minWidth: 0 }}>
                <div className="row wrap" style={{ gap: 6, alignItems: 'center' }}>
                  <b style={{ fontSize: 14 }}>{resolvedTeam.name}</b>
                  <span className="tag">
                    Headcount {resolvedTeam.memberIds.length + 1} / {MAX_TEAM_SIZE}
                  </span>
                  <span className="tiny mono">
                    Lt. <b>{lt.name}</b> · Loyalty <b>{Math.round(lt.loyalty)}%</b>
                  </span>
                </div>
                <div className="tiny muted" style={{ marginTop: 2 }}>
                  {describeMemberStatus(w, lt)}
                </div>
                <div className="tiny" style={{ marginTop: 3 }}>
                  Org <Stars value={lt.skills.organization} /> · Int <Stars value={lt.skills.intelligence} /> · Bus{' '}
                  <Stars value={lt.skills.business} /> · Guns <Stars value={lt.skills.firearms} />
                </div>
              </div>
            </div>

            <div style={{ display: 'grid', gap: 5, justifyItems: 'end' }}>
              <HoodWeaponSelector person={lt} loadout={loadout} compact />
              <InlinePayControl person={lt} />
              <div className="row wrap" style={{ gap: 5 }}>
                <button
                  type="button"
                  className="btn sm brass"
                  disabled={lt.status !== 'active' || gang.cash < 100}
                  title="Pay $100 bonus to boost this Lieutenant's loyalty (+5%)"
                  onClick={() => notify(act((s) => payCrewBonus(s.world, gang.id, lt.id))!)}
                >
                  $100 Bonus
                </button>
                <button
                  type="button"
                  className="btn sm danger"
                  title="Break up this crew and return its Lieutenant and members to the HQ Reserve Pool"
                  onClick={() => {
                    const res = act((s) => demote(s.world, gang.id, resolvedTeam.id));
                    if (res) {
                      notify(res);
                      const remaining = useGame.getState().sim?.playerGang.teamIds[0];
                      setFocusKey(remaining != null ? String(remaining) : 'pool');
                    }
                  }}
                >
                  Disband Crew
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Side-by-Side Crew Members & HQ Reserve Pool */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: resolvedTeam ? 'repeat(auto-fit, minmax(340px, 1fr))' : 'minmax(0, 1fr)',
          gap: 12,
          alignItems: 'start',
        }}
      >
        {resolvedTeam && (
          <section
            aria-label={`${resolvedTeam.name} Members`}
            style={{ border: '1px solid var(--rule)', padding: '8px 9px', background: 'rgba(255,255,255,0.28)' }}
          >
            <div className="row between wrap" style={{ marginBottom: 6 }}>
              <b>
                {resolvedTeam.name} Hoods ({crewMembers.length} / {MAX_TEAM_SIZE - 1})
              </b>
              <span className="tiny muted">
                {crewHasRoom
                  ? `${MAX_TEAM_SIZE - 1 - resolvedTeam.memberIds.length} slot(s) open`
                  : 'Crew at full strength'}
              </span>
            </div>

            {crewMembers.length === 0 ? (
              <Empty>
                No rank-and-file hoods assigned to {resolvedTeam.name} yet. Click <b>+ Add to {resolvedTeam.name}</b> on
                any HQ Pool hood on the right.
              </Empty>
            ) : (
              crewMembers.map((p) => {
                const otherTeams = teams.filter((t) => t.id !== resolvedTeam.id);
                return (
                  <div
                    key={p.id}
                    style={{
                      padding: '7px 4px',
                      borderBottom: '1px dotted var(--dots)',
                      display: 'grid',
                      gap: 5,
                    }}
                  >
                    <div className="row between wrap" style={{ gap: 6, alignItems: 'center' }}>
                      <div className="row" style={{ gap: 7, alignItems: 'center', minWidth: 0 }}>
                        <Portrait person={p} gang={gang} size={32} />
                        <div style={{ minWidth: 0 }}>
                          <b>{p.name}</b>{' '}
                          <span className="tiny muted">· Loyalty {Math.round(p.loyalty)}%</span>
                          <div className="tiny muted">{describeMemberStatus(w, p)}</div>
                        </div>
                      </div>
                      <HoodWeaponSelector person={p} loadout={loadout} compact />
                    </div>

                    <div className="tiny">
                      Guns <Stars value={p.skills.firearms} /> · Fists <Stars value={p.skills.fists} /> · Drive{' '}
                      <Stars value={p.skills.driving} /> · Stealth <Stars value={p.skills.stealth} /> · Intim{' '}
                      <Stars value={p.skills.intimidation} />
                    </div>

                    <InlinePayControl person={p} />

                    <div className="row wrap" style={{ gap: 5, alignItems: 'center' }}>
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => notify(act((s) => moveToPool(s.world, gang.id, p.id))!)}
                      >
                        Move to Pool
                      </button>
                      {otherTeams.length > 0 && (
                        <select
                          aria-label={`Transfer ${p.name} to another crew`}
                          className="text-input"
                          style={{ height: 23, padding: '1px 5px', fontSize: 11 }}
                          value=""
                          onChange={(e) => {
                            const targetId = Number(e.target.value);
                            if (targetId) {
                              notify(act((s) => moveToTeam(s.world, gang.id, p.id, targetId))!);
                            }
                          }}
                        >
                          <option value="">Transfer to Crew…</option>
                          {otherTeams.map((ot) => (
                            <option
                              key={ot.id}
                              value={String(ot.id)}
                              disabled={ot.memberIds.length >= MAX_TEAM_SIZE - 1}
                            >
                              {ot.name} ({ot.memberIds.length + 1}/{MAX_TEAM_SIZE})
                            </option>
                          ))}
                        </select>
                      )}
                      {canPromoteMoreCrews && (
                        <button
                          type="button"
                          className="btn sm brass"
                          title="Promote this hood to Lieutenant of a brand-new crew"
                          onClick={() => handlePromoteHood(p.id)}
                        >
                          Promote to Lt.
                        </button>
                      )}
                      {guardRosterEnabled && (
                        <button
                          type="button"
                          className="btn sm"
                          disabled={p.status !== 'active'}
                          onClick={() => notify(act((s) => transferToGuardRoster(s.world, gang.id, p.id))!)}
                        >
                          To Guards
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn sm danger"
                        onClick={() => notify(act((s) => sackPerson(s.world, gang.id, p.id))!)}
                      >
                        Sack
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </section>
        )}

        {/* HQ Reserve Pool Section */}
        <section
          aria-label="HQ Reserve Pool"
          style={{ border: '1px solid var(--rule)', padding: '8px 9px', background: 'rgba(255,255,255,0.28)' }}
        >
          <div className="row between wrap" style={{ marginBottom: 6 }}>
            <b>HQ Reserve Pool ({poolHoods.length})</b>
            <span className="tiny muted">Unassigned hoods ready for crews, promotion, or guard duty</span>
          </div>

          {poolHoods.length === 0 ? (
            <Empty>
              No unassigned hoods waiting in the HQ Reserve Pool. Switch to the <b>Recruits</b> tab to hire applicants
              or dispatch a crew to a recruitment haunt!
            </Empty>
          ) : (
            poolHoods.map((p) => (
              <div
                key={p.id}
                style={{
                  padding: '7px 4px',
                  borderBottom: '1px dotted var(--dots)',
                  display: 'grid',
                  gap: 5,
                }}
              >
                <div className="row between wrap" style={{ gap: 6, alignItems: 'center' }}>
                  <div className="row" style={{ gap: 7, alignItems: 'center', minWidth: 0 }}>
                    <Portrait person={p} gang={gang} size={32} />
                    <div style={{ minWidth: 0 }}>
                      <b>{p.name}</b>{' '}
                      <span className="tiny muted">· Loyalty {Math.round(p.loyalty)}%</span>
                      <div className="tiny muted">{describeMemberStatus(w, p)}</div>
                    </div>
                  </div>
                  <HoodWeaponSelector person={p} loadout={loadout} compact />
                </div>

                <div className="tiny">
                  Guns <Stars value={p.skills.firearms} /> · Fists <Stars value={p.skills.fists} /> · Drive{' '}
                  <Stars value={p.skills.driving} /> · Stealth <Stars value={p.skills.stealth} /> · Org{' '}
                  <Stars value={p.skills.organization} />
                </div>

                <InlinePayControl person={p} />

                <div className="row wrap" style={{ gap: 5, alignItems: 'center' }}>
                  {resolvedTeam && (
                    <button
                      type="button"
                      className="btn sm brass"
                      disabled={!crewHasRoom}
                      title={
                        crewHasRoom
                          ? `Assign ${p.name} into ${resolvedTeam.name}`
                          : `${resolvedTeam.name} already has ${MAX_TEAM_SIZE} members`
                      }
                      onClick={() =>
                        notify(act((s) => moveToTeam(s.world, gang.id, p.id, resolvedTeam.id))!)
                      }
                    >
                      + Add to {resolvedTeam.name}
                    </button>
                  )}
                  {!resolvedTeam && teams.length > 0 && (
                    <select
                      aria-label={`Assign ${p.name} to crew`}
                      className="text-input"
                      style={{ height: 23, padding: '1px 5px', fontSize: 11 }}
                      value=""
                      onChange={(e) => {
                        const targetId = Number(e.target.value);
                        if (targetId) {
                          notify(act((s) => moveToTeam(s.world, gang.id, p.id, targetId))!);
                        }
                      }}
                    >
                      <option value="">+ Add to Crew…</option>
                      {teams.map((tm) => (
                        <option
                          key={tm.id}
                          value={String(tm.id)}
                          disabled={tm.memberIds.length >= MAX_TEAM_SIZE - 1}
                        >
                          {tm.name} ({tm.memberIds.length + 1}/{MAX_TEAM_SIZE})
                        </option>
                      ))}
                    </select>
                  )}
                  {canPromoteMoreCrews && (
                    <button
                      type="button"
                      className="btn sm brass"
                      title={`Form a new crew with ${p.name} as Lieutenant (${teams.length}/${MAX_TEAMS} crews)`}
                      onClick={() => handlePromoteHood(p.id)}
                    >
                      Promote to New Crew (Lt.)
                    </button>
                  )}
                  {guardRosterEnabled && (
                    <button
                      type="button"
                      className="btn sm"
                      disabled={p.status !== 'active'}
                      onClick={() => notify(act((s) => transferToGuardRoster(s.world, gang.id, p.id))!)}
                    >
                      To Guards
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn sm danger"
                    onClick={() => notify(act((s) => sackPerson(s.world, gang.id, p.id))!)}
                  >
                    Sack
                  </button>
                </div>
              </div>
            ))
          )}
        </section>
      </div>
    </div>
  );
}
