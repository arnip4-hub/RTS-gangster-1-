import { useState, type ReactNode } from 'react';
import { allocateWeapons } from '../sim/weapons';
import { VEHICLES, WEAPONS } from '../sim/constants';
import { Icon } from './common';
import { act, useGame } from '../app/store';
import { bossDeploymentStatus } from '../app/streetRoster';
import {
  attachBossEscort,
  callNearestVehiclePickup,
  clearStreetOrder,
  dismissBossEscort,
  leaveVehicle,
  returnToBase,
  setBossLayLow,
  stepBossOutside,
} from '../sim/api';
import { crewCanDriveBy } from '../sim/orderStaffing';
import { atOffice } from '../sim/transport';
import type { Person, WorldState } from '../sim/types';
import { openLiveBook } from './weekQuickNavigation';
import { VIEW_ZOOM } from '../render/viewModes';
import { cameraApi } from './CityView';
import { Portrait } from './Portrait';
import { HOOD_SLOTS, hoodPage, updateHoodSelection } from './hoodSelection';

const ORDER_NAMES = {
  goTo: 'Moving',
  enterBuilding: 'Entering building',
  hideOut: 'Going to ground',
  boardVehicle: 'Boarding car',
  pickUp: 'Picking up ally',
  guard: 'Guarding',
  patrol: 'Patrolling',
  tail: 'Tailing',
  kill: 'Attacking',
  assault: 'Assaulting',
} as const;
type LiveCommand = keyof typeof ORDER_NAMES;

function personDuty(w: WorldState, p: Person): string {
  if (p.status !== 'active') return p.status === 'beaten' ? 'Recovering' : p.status;
  if (p.tramTrip?.phase === 'riding') return 'Riding tram';
  if (p.tramTrip?.phase === 'waiting') return 'Waiting for tram';
  if (p.layingLow && p.buildingId != null) return 'Laying low';
  const running = !p.inVehicle && !!(p.runMode || p.streetOrder?.running || p.sprintLeg);
  if (p.streetOrder) {
    if (p.streetOrder.type === 'hideOut' && p.buildingId != null) return 'Laying low';
    if (p.streetOrder.type === 'enterBuilding' && p.buildingId != null) return 'Inside building';
    if (p.streetOrder.type === 'goTo' && running) return 'Running';
    return ORDER_NAMES[p.streetOrder.type];
  }
  if (p.escortOfId != null) return running ? 'Escorting (Run)' : 'Escorting Boss';
  if (p.orderId != null) return 'On assignment';
  if (p.dest) return running ? 'Running' : 'Travelling';
  if (p.buildingId != null || atOffice(w, p)) return p.runMode ? 'At HQ (Run)' : 'At HQ';
  return p.runMode ? 'Available (Run)' : 'Available';
}

function isFighter(p: Person): boolean {
  return p.role !== 'accountant' && p.role !== 'lawyer';
}

/** Pinned Boss portrait card, eight persistent visible hood slots, crew/pool paging and direct live RTS commands. */
export function HoodsCommandBar({ sidebarFooter }: { sidebarFooter?: ReactNode }) {
  const sim = useGame(s => s.sim)!;
  const selectedTeamId = useGame(s => s.selectedTeamId);
  const selectedIds = useGame(s => s.selectedPersonIds);
  const weekPlanOpen = useGame(s => s.weekPlanOpen);
  useGame(s => s.version);

  const [group, setGroup] = useState<string>(() => selectedTeamId != null ? String(selectedTeamId) : 'all');
  const [page, setPage] = useState(0);
  const [anchor, setAnchor] = useState<number | null>(null);
  const organizerOpen = useGame(s => s.organizerOpen);
  const game = useGame.getState;
  const w = sim.world, gang = sim.playerGang;
  const bossInfo = bossDeploymentStatus(w, gang);
  const boss = bossInfo.boss;
  const teamId = group === 'pool' || group === 'boss' ? null : Number(group);
  const team = teamId != null && gang.teamIds.includes(teamId) ? w.teams[teamId] : null;
  const allIds = [...new Set([...gang.teamIds.flatMap(id => {
    const t = w.teams[id]; return t ? [t.lieutenantId, ...t.memberIds] : [];
  }), ...gang.poolIds])];
  const people: Person[] = (
    group === 'boss'
      ? [gang.bossId, ...bossInfo.escortIds]
      : group === 'all'
        ? allIds
        : team
          ? [team.lieutenantId, ...team.memberIds]
          : gang.poolIds
  ).map(id => w.people[id])
    .filter((p): p is Person => !!p && p.gangId === gang.id && p.status !== 'dead');
  const { page: activePage, pageCount, slots } = hoodPage(people, page);
  const shownIds = slots.filter((p): p is Person => p !== null).map(p => p.id);
  const ownSelected = [...new Set(selectedIds)]
    .map(id => w.people[id])
    .filter((p): p is Person => !!p && p.gangId === gang.id && p.status !== 'dead');
  const movable = ownSelected.filter(p => p.status === 'active');
  const fighters = movable.filter(isFighter);
  const footFighters = fighters.filter(p => !p.inVehicle);
  const seatedRiders = fighters.filter(p => p.inVehicle && !!p.vehicleKey);
  const hasAvailableFleetCar = Object.values(w.vehicleFleet ?? {}).some(
    v =>
      v.gangId === gang.id &&
      v.staffId == null &&
      !v.cargo &&
      v.occupantIds.filter(id => !!w.people[id]?.inVehicle).length < VEHICLES[v.kind].capacity,
  );
  const runningActive = movable.some(p => !!(p.runMode || p.streetOrder?.running || p.sprintLeg));
  const streetOrders = ownSelected.filter(p => !!p.streetOrder || !!p.layingLow);
  const activePick = useGame(s => s.pickMode);
  const weaponMemberIds = [...new Set([gang.bossId, ...allIds])];
  const loadout = allocateWeapons(w, weaponMemberIds.map(id => w.people[id]).filter((p): p is Person => !!p));
  const single = ownSelected.length === 1 ? ownSelected[0] : null;
  const singleCar = single?.vehicleKey ? w.vehicleFleet?.[single.vehicleKey] : undefined;
  const singleWeapon = single ? loadout.get(single.id) : undefined;
  const bossSelected = !!boss && selectedIds.includes(boss.id);
  const driveByTeam =
    (team && crewCanDriveBy(team) ? team : null) ??
    (single?.teamId != null && w.teams[single.teamId] && crewCanDriveBy(w.teams[single.teamId])
      ? w.teams[single.teamId]
      : null) ??
    gang.teamIds.map((id) => w.teams[id]).find((t) => !!t && crewCanDriveBy(t)) ??
    null;

  const showGroup = (key: string) => {
    setGroup(key); setPage(0); setAnchor(null);
    if (key === 'boss') {
      if (boss && boss.status !== 'dead') {
        game().selectPeople([boss.id, ...bossInfo.escortIds]);
      }
    } else if (key === 'pool' || key === 'all') {
      game().selectPeople([]);
    } else {
      const t = w.teams[Number(key)];
      game().selectTeam(t?.id ?? null);
      game().selectPeople(t ? [t.lieutenantId, ...t.memberIds].filter(id => !!w.people[id] && w.people[id].status !== 'dead') : []);
    }
  };

  const selectBossCard = (e: { ctrlKey?: boolean; metaKey?: boolean }) => {
    if (!boss || boss.status === 'dead') return;
    if (e.ctrlKey || e.metaKey) {
      game().togglePersonSelected(boss.id);
      return;
    }
    const party = [boss.id, ...bossInfo.escortIds];
    game().selectPeople(party);
    setAnchor(boss.id);
  };

  const focusBossCamera = () => {
    if (!boss) return;
    if (boss.buildingId != null && w.buildings[boss.buildingId]) {
      const site = w.buildings[boss.buildingId];
      game().requestCamera(w.lots[site.lotId].center);
    } else {
      game().centreOnPerson(boss.id);
    }
  };

  const choose = (p: Person, modifiers: {ctrlKey?:boolean;metaKey?:boolean;shiftKey?:boolean}) => {
    const next = updateHoodSelection(selectedIds, p.id, shownIds, anchor, modifiers);
    game().selectPeople(next);
    if (!modifiers.shiftKey) setAnchor(p.id);
  };

  const startCommand = (kind: LiveCommand) => {
    if (activePick?.kind === 'streetOrder' && activePick.orderType === kind) { game().setPickMode(null); return; }
    const targeted = kind === 'kill' || kind === 'assault' || kind === 'tail';
    const actors =
      kind === 'boardVehicle'
        ? footFighters
        : kind === 'pickUp'
          ? seatedRiders
          : targeted
            ? fighters
            : movable;
    if (!actors.length) {
      game().notify(
        kind === 'boardVehicle'
          ? 'Select at least one gang member on foot to board a car.'
          : kind === 'pickUp'
            ? 'Select a gang car with riders aboard first.'
            : targeted
              ? 'Select at least one available hood, lieutenant, or your Boss.'
              : 'Select an available member of your gang.',
      );
      return;
    }
    if ((targeted || kind === 'boardVehicle' || kind === 'pickUp') && weekPlanOpen) {
      game().setWeekPlanOpen(false);
      cameraApi.ref?.setZoom(VIEW_ZOOM.roof);
    }
    game().setPickMode({ kind: 'streetOrder', orderType: kind, personIds: actors.map(p => p.id) });
    game().notify(targeted
      ? `Click a person to ${kind} with ${actors.length} selected.`
      : kind === 'boardVehicle' ? "Click one of your gang's cars on the street to climb in."
      : kind === 'pickUp' ? 'Click one of your gang members on foot to drive over and pick them up.'
      : kind === 'patrol' ? 'Click the other end of the patrol route.'
      : kind === 'guard' ? 'Click the position to guard.'
      : kind === 'hideOut' ? "Click one of your gang's buildings or back-room safehouses to hide out inside."
      : kind === 'enterBuilding' ? 'Click one of your gang\'s buildings to enter and stay inside.'
      : `Click the destination for ${actors.length} selected.`);
  };

  /** Stakeout & Tail: wait across the street, shadow the target, strike only once clear of police. */
  const startStakeoutTail = () => {
    if (!fighters.length) { game().notify('Select at least one available hood, lieutenant, or your Boss.'); return; }
    if (activePick?.kind === 'streetOrder' && activePick.hitApproach === 'stakeoutTail') { game().setPickMode(null); return; }
    game().setPickMode({ kind: 'streetOrder', orderType: 'kill', personIds: fighters.map(p => p.id), hitApproach: 'stakeoutTail' });
    game().notify(`Click the person to stake out and tail with ${fighters.length} selected.`);
  };

  const flee = () => {
    if (!movable.length) { game().notify('Nobody available to retreat.'); return; }
    const result = act(s => movable.map(p => returnToBase(s.world, s.playerGang.id, p.id)));
    if (!result) return;
    const failures = result.filter(r => !r.ok);
    game().setPickMode(null);
    game().notify(failures.length
      ? `${result.length - failures.length} recalled; ${failures.length} could not retreat.`
      : `${result.length} member${result.length === 1 ? '' : 's'} retreating to base.`);
  };

  const stop = () => {
    if (!streetOrders.length) { game().notify('No active street orders to stop.'); return; }
    const result = act(s => clearStreetOrder(s.world, streetOrders.map(p => p.id)));
    if (result) {
      game().setPickMode(null);
      game().notify(`Stopped ${streetOrders.length} street order${streetOrders.length === 1 ? '' : 's'}.`);
    }
  };

  const openPanel = (kind: 'hoods' | 'recruits' | 'weapons' | 'vehicles') => game().setSheet({kind});
  const openDetails = () => {
    if (!ownSelected.length) return;
    game().selectPerson(ownSelected[0].id);
  };
  const openCrew = () => {
    if (team) game().selectTeam(team.id);
    openLiveBook();
  };

  const bossQuickControls = boss && bossSelected && boss.status === 'active' && (
    <div className="boss-quick-actions" role="group" aria-label="Boss tactical actions">
      <div className="boss-quick-head">
        <span>♛ Boss Controls</span>
        <small>{bossInfo.statusLabel}{bossInfo.escortIds.length ? ` · +${bossInfo.escortIds.length} guard${bossInfo.escortIds.length === 1 ? '' : 's'}` : ''}</small>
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
                  const fresh = bossDeploymentStatus(useGame.getState().sim!.world, useGame.getState().sim!.playerGang);
                  game().selectPeople([boss.id, ...fresh.escortIds]);
                }
              }
            }}
            title="Pull up to 2 armed hoods from your pool or idle crew to escort the Boss step-by-step"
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
            title={boss.layingLow ? 'Come off the mattresses and resume normal visibility' : 'Go to the mattresses inside this building to conceal your whereabouts'}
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
                  const fresh = bossDeploymentStatus(useGame.getState().sim!.world, useGame.getState().sim!.playerGang);
                  game().selectPeople([boss.id, ...fresh.escortIds]);
                }
              }
            }}
            title="Rally up to 2 armed bodyguards from your pool or idle crew to follow and protect the Boss"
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
            title="Drive or walk back to headquarters and step safely indoors"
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
              if (res.ok) game().selectPeople([boss.id]);
            }
          }}
          title="Stand down the Boss's bodyguard escort"
        >
          Dismiss Escort ({bossInfo.escortIds.length})
        </button>
      )}
      <button
        type="button"
        className="hood-action"
        aria-pressed={activePick?.kind === 'streetOrder' && activePick.orderType === 'hideOut'}
        onClick={() => startCommand('hideOut')}
        title="Click any gang-owned business, warehouse, restaurant, or secret back-room on the map to hide out inside"
      >
        Hide Out in Building…
      </button>
    </div>
  );

  const commandControls = <>
    <div className="rts-selection-card">
      {single ? <>
        <div className="rts-selected-heading"><Portrait person={single} gang={gang} size={42}/><b>{single.role === 'boss' ? `♛ ${single.name}` : single.name}</b></div>
        <label>Health <meter min={0} max={100} value={Math.max(0, Math.min(100, single.hp))}/></label>
        <label>Loyalty <meter min={0} max={100} value={single.loyalty}/></label>
        {(['firearms','fists','driving','stealth'] as const).map(skill => <div className="rts-skill" key={skill}><span>{skill}</span><span title={String(single.skills[skill])}>{'★'.repeat(Math.max(0,Math.min(5,Math.round(single.skills[skill]))))}{'☆'.repeat(5-Math.max(0,Math.min(5,Math.round(single.skills[skill]))))}</span></div>)}
        <div className="rts-equipment"><span>{singleWeapon && <Icon name={`weapons/${singleWeapon}`} size={13}/>} {singleWeapon ? WEAPONS[singleWeapon].name : 'Unarmed'}</span><span><Icon name={`vehicles/${singleCar?.kind ?? 'coupe'}`} size={13}/> {singleCar ? VEHICLES[singleCar.kind].name : single.inVehicle ? 'In vehicle' : 'On foot'}</span></div>
      </> : ownSelected.length ? <>
        <b>{bossSelected ? `♛ Boss + ${ownSelected.length - 1}` : `${ownSelected.length} Selected`}</b><small>{ownSelected.filter(p => loadout.has(p.id)).length} armed · {ownSelected.filter(p => p.inVehicle).length} in vehicles</small>
        <div className="rts-squad">{ownSelected.map(p => <button key={p.id} title={p.name} onClick={() => game().selectPeople([p.id])}><Portrait person={p} gang={gang} size={25}/></button>)}</div>
      </> : <><b>Gang readiness</b><small>{allIds.filter(id => w.people[id]?.status === 'active').length} available</small><button disabled={!gang.teamIds.length} onClick={() => showGroup(String(gang.teamIds[0]))}>Select crew</button></>}
    </div>
    {bossQuickControls}
        <div className="hood-bar-controls">
          <div className="hood-bar-selection">
            <b>{ownSelected.length} selected</b>
            <button onClick={() => { game().selectPeople(people.map(p => p.id)); setAnchor(null); }}
              disabled={!people.length}>All</button>
            <button onClick={() => { game().selectPeople([]); setAnchor(null); }} disabled={!selectedIds.length}>None</button>
          </div>
          <div className="hood-bar-orders" role="group" aria-label="Live orders">
            {ownSelected.length > 0 && (
              <button
                type="button"
                className={`hood-action hood-action-stance${runningActive ? ' is-running' : ''}`}
                disabled={!movable.length}
                aria-pressed={runningActive}
                onClick={() => game().toggleSelectedRunMode()}
                title="Toggle Walk / Run stance on foot [R] · Shift+Right-Click or Double-Right-Click on the street to sprint"
              >
                {runningActive ? 'Run [R]' : 'Walk / Run [R]'}
              </button>
            )}
            {([
              ['kill','Attack'],['guard','Guard'],['patrol','Patrol'],['goTo','Go To'],['enterBuilding','Enter Building'],['hideOut','Hide Out'],['assault','Assault'],['tail','Tail'],
            ] as [LiveCommand,string][]).map(([kind,label]) =>
              <button key={kind} className="hood-action" disabled={kind === 'tail' || kind === 'kill' || kind === 'assault' ? !fighters.length : !movable.length}
                aria-pressed={activePick?.kind === 'streetOrder' && activePick.orderType === kind}
                onClick={() => startCommand(kind)} onContextMenu={e => { e.preventDefault(); game().setPickMode(null); }} title={kind === 'guard' ? 'Hold the position selected on the map' :
                  kind === 'patrol' ? 'Keep travelling between current and selected positions' :
                  kind === 'tail' ? 'Follow a person selected on the street' :
                  kind === 'hideOut' ? 'Slip inside an owned premise or back-room safehouse and lay low out of sight' :
                  kind === 'enterBuilding' ? 'Enter a gang-owned building and stay until given another command' :
                  kind === 'goTo' ? 'Move selected people to a location' : `${label} a selected target`}>{label}</button>)}
            <button className="hood-action" disabled={!fighters.length}
              aria-pressed={activePick?.kind === 'streetOrder' && activePick.hitApproach === 'stakeoutTail'}
              onClick={startStakeoutTail} title="Wait across the street, shadow the target and strike only once clear of police">Stakeout &amp; Tail</button>
            {driveByTeam && (
              <button
                type="button"
                className="hood-action"
                aria-pressed={activePick?.kind === 'driveBy'}
                onClick={() => {
                  if (activePick?.kind === 'driveBy') {
                    game().setPickMode(null);
                    return;
                  }
                  if (weekPlanOpen) {
                    game().setWeekPlanOpen(false);
                    cameraApi.ref?.setZoom(VIEW_ZOOM.roof);
                  }
                  game().setPickMode({ kind: 'driveBy', teamId: driveByTeam.id });
                  game().notify(`Click a rival building or outdoor rival target for ${driveByTeam.name}'s Drive-By.`);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  game().setPickMode(null);
                }}
                title="Sweep past a rival storefront OR gun down an outdoor rival target from a car without stepping onto the sidewalk"
              >
                Drive-By
              </button>
            )}
            {footFighters.length > 0 && (
              <>
                <button
                  type="button"
                  className="hood-action"
                  disabled={!hasAvailableFleetCar}
                  aria-pressed={activePick?.kind === 'streetOrder' && activePick.orderType === 'boardVehicle'}
                  onClick={() => startCommand('boardVehicle')}
                  onContextMenu={(e) => { e.preventDefault(); game().setPickMode(null); }}
                  title="Click one of your gang's cars on the street (or right-click it directly) to walk over and get in"
                >
                  Board Car
                </button>
                <button
                  type="button"
                  className="hood-action"
                  disabled={!hasAvailableFleetCar}
                  onClick={() => {
                    const res = act((s) =>
                      callNearestVehiclePickup(s.world, s.playerGang.id, footFighters.map((p) => p.id)),
                    );
                    if (res) game().notify(res);
                  }}
                  title="Summon the nearest occupied gang car with an open seat to drive over and pick them up"
                >
                  Call Pickup
                </button>
              </>
            )}
            {seatedRiders.length > 0 && (
              <>
                <button
                  type="button"
                  className="hood-action"
                  aria-pressed={activePick?.kind === 'streetOrder' && activePick.orderType === 'pickUp'}
                  onClick={() => startCommand('pickUp')}
                  onContextMenu={(e) => { e.preventDefault(); game().setPickMode(null); }}
                  title="Click one of your gang members on foot (or right-click them directly) to drive over and pick them up"
                >
                  Pick Up
                </button>
                <button
                  type="button"
                  className="hood-action"
                  onClick={() => {
                    const results = act((s) =>
                      seatedRiders.map((p) => leaveVehicle(s.world, s.playerGang.id, p.id)),
                    );
                    const last = results?.at(-1);
                    if (last) game().notify(last);
                  }}
                  title="Step out of the vehicle onto the sidewalk"
                >
                  Get Out
                </button>
              </>
            )}
            <button className="hood-action" onClick={() => openPanel('vehicles')}>Vehicle</button>
            <button className="hood-action hood-action-retreat" disabled={!movable.length} onClick={flee}
              title="Break off assignments and retreat to the nearest gang office">Flee / HQ</button>
            <button className="hood-action" disabled={!streetOrders.length && activePick?.kind !== 'streetOrder'} onClick={() => { if (activePick?.kind === 'streetOrder') game().setPickMode(null); else stop(); }}
              title="Cancel selected live street orders; do not cancel planned weekly work">Override / Stop</button>
          </div>
        </div>
        <div className="hood-bar-resources">
          <span className="hood-bar-hint">Click: select · Right-click map: move · Shift/2×Right-click: sprint</span>
          <button disabled={!ownSelected.length} onClick={openDetails}>Hood details</button>
          <button disabled={!team} onClick={openCrew}>Crew details</button>
          <button onClick={() => openPanel('hoods')}>Hood pool</button>
          <button onClick={() => openPanel('recruits')}>Recruit</button>
          <button onClick={() => openPanel('weapons')}>Weapons</button>
          <button onClick={() => openPanel('vehicles')}>Cars</button>
        </div>

  </>;
  return <>
    <section className="hood-command-bar" aria-label="Hoods command bar">
      {boss && (
        <button
          type="button"
          className={`hood-boss-card state-${bossInfo.state}`}
          aria-pressed={bossSelected}
          aria-label={`The Boss: ${boss.name}, ${bossInfo.statusLabel}`}
          title={`${boss.name} (The Boss) · ${bossInfo.statusLabel}${bossInfo.escortIds.length ? ` · +${bossInfo.escortIds.length} bodyguards` : ''} · Click to select, double-click to center view`}
          onClick={selectBossCard}
          onDoubleClick={focusBossCamera}
        >
          <span className="hood-boss-crown">♛ BOSS</span>
          <Portrait person={boss} gang={gang} size={30} />
          <span className="rts-slot-badges">
            {loadout.has(boss.id) && <Icon name={`weapons/${loadout.get(boss.id)}`} size={12} />}
            {boss.inVehicle && <Icon name="vehicles/coupe" size={12} />}
            {bossInfo.escortIds.length > 0 && <span className="boss-escort-count" title={`${bossInfo.escortIds.length} bodyguards`}>+{bossInfo.escortIds.length}</span>}
          </span>
          <span className="hood-boss-status">{bossInfo.statusLabel}</span>
        </button>
      )}
      <div className="hood-bar-header">
        <select className="hood-crew-tabs" aria-label="Select a crew or the pool" value={group} onChange={e => showGroup(e.target.value)}>
          <option value="all">All</option>
          <option value="boss">♛ Boss{bossInfo.escortIds.length ? ` (+${bossInfo.escortIds.length})` : ''}</option>
          {gang.teamIds.map(id => w.teams[id] && <option key={id} value={String(id)}>{w.teams[id].name}</option>)}
          <option value="pool">Pool ({gang.poolIds.length})</option>
        </select>
        <div className="hood-bar-pages" aria-label="Hood pages">
          <button disabled={activePage === 0} onClick={() => setPage(Math.max(0, activePage - 1))} aria-label="Previous eight hoods">‹</button>
          <span>{activePage + 1} / {pageCount}</span>
          <button disabled={activePage >= pageCount - 1} onClick={() => setPage(activePage + 1)} aria-label="Next eight hoods">›</button>
        </div>
      </div>
      <div className="hood-bar-roster" role="group" aria-label="Eight Hoods slots">
        {slots.map((p, index) => p ? <button key={p.id} className="hood-bar-slot" aria-pressed={selectedIds.includes(p.id)}
          aria-label={`Slot ${index + 1}: ${p.name}, ${personDuty(w, p)}`} title={`${p.name} · ${personDuty(w, p)} · Ctrl-click to multi-select; Shift-click for a range`}
          onClick={e => choose(p, e)} onDoubleClick={() => game().centreOnPerson(p.id)}>
          <span className="hood-slot-number">{index + 1 + activePage * HOOD_SLOTS}</span>
          <Portrait person={p} gang={gang} size={30}/>
          <span className="rts-slot-badges">{loadout.has(p.id) && <Icon name={`weapons/${loadout.get(p.id)}`} size={12}/>}
          {p.inVehicle && <Icon name="vehicles/coupe" size={12}/>}
          <i className="rts-activity-dot" title={personDuty(w, p)} data-duty={p.wanted > 0 ? 'police' : p.layingLow ? 'hideOut' : p.streetOrder?.type ?? (p.dest ? 'goTo' : (p.buildingId != null || atOffice(w, p)) ? 'inside' : 'idle')}/></span>
          <span className="hood-slot-text"><b>{p.name}</b></span>
        </button> : <div className="hood-bar-empty" key={`empty-${index}`} aria-label={`Empty slot ${index + 1}`}><span className="hood-slot-number">{index + 1 + activePage * HOOD_SLOTS}</span></div>)}
      </div>
    </section>
    {!organizerOpen && (weekPlanOpen ? <details className="rts-map-orders"><summary>Hood orders &amp; details</summary><div>{commandControls}{sidebarFooter}</div></details> :
      <aside className="rts-left-sidebar" aria-label="Live hood orders"><div className="rts-sidebar-scroll">{commandControls}</div>{sidebarFooter}</aside>)}
  </>;
}
