import { useState, type ReactNode } from 'react';
import { allocateWeapons } from '../sim/weapons';
import { VEHICLES, WEAPONS } from '../sim/constants';
import { Icon } from './common';
import { act, useGame } from '../app/store';
import { clearStreetOrder, returnToBase } from '../sim/api';
import { crewCanDriveBy } from '../sim/orderStaffing';
import type { Person } from '../sim/types';
import { openLiveBook } from './weekQuickNavigation';
import { VIEW_ZOOM } from '../render/viewModes';
import { cameraApi } from './CityView';
import { Portrait } from './Portrait';
import { HOOD_SLOTS, hoodPage, updateHoodSelection } from './hoodSelection';

const ORDER_NAMES = {
  goTo: 'Moving', enterBuilding: 'Entering building', guard: 'Guarding', patrol: 'Patrolling', tail: 'Tailing',
  kill: 'Attacking', assault: 'Assaulting',
} as const;
type LiveCommand = keyof typeof ORDER_NAMES;

function personDuty(p: Person): string {
  if (p.status !== 'active') return p.status === 'beaten' ? 'Recovering' : p.status;
  if (p.tramTrip?.phase === 'riding') return 'Riding tram';
  if (p.tramTrip?.phase === 'waiting') return 'Waiting for tram';
  const running = !p.inVehicle && !!(p.runMode || p.streetOrder?.running || p.sprintLeg);
  if (p.streetOrder) {
    if (p.streetOrder.type === 'enterBuilding' && p.buildingId != null) return 'Inside building';
    if (p.streetOrder.type === 'goTo' && running) return 'Running';
    return ORDER_NAMES[p.streetOrder.type];
  }
  if (p.orderId != null) return 'On assignment';
  if (p.dest) return running ? 'Running' : 'Travelling';
  return p.runMode ? 'Available (Run)' : 'Available';
}

function isFighter(p: Person): boolean {
  return p.role !== 'accountant' && p.role !== 'lawyer';
}

/** Eight persistent visible slots, crew/pool paging and direct live RTS commands. */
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
  const teamId = group === 'pool' ? null : Number(group);
  const team = teamId != null && gang.teamIds.includes(teamId) ? w.teams[teamId] : null;
  const allIds = [...new Set([...gang.teamIds.flatMap(id => {
    const t = w.teams[id]; return t ? [t.lieutenantId, ...t.memberIds] : [];
  }), ...gang.poolIds])];
  const people: Person[] = (group === 'all' ? allIds : team
    ? [team.lieutenantId, ...team.memberIds] : gang.poolIds
  ).map(id => w.people[id])
    .filter((p): p is Person => !!p && p.gangId === gang.id && p.status !== 'dead');
  const { page: activePage, pageCount, slots } = hoodPage(people, page);
  const shownIds = slots.filter((p): p is Person => p !== null).map(p => p.id);
  const ownSelected = [...new Set(selectedIds)]
    .map(id => w.people[id])
    .filter((p): p is Person => !!p && p.gangId === gang.id && p.status !== 'dead');
  const movable = ownSelected.filter(p => p.status === 'active');
  const fighters = movable.filter(isFighter);
  const runningActive = movable.some(p => !!(p.runMode || p.streetOrder?.running || p.sprintLeg));
  const streetOrders = ownSelected.filter(p => !!p.streetOrder);
  const activePick = useGame(s => s.pickMode);
  const loadout = allocateWeapons(w, allIds.map(id => w.people[id]).filter((p): p is Person => !!p));
  const single = ownSelected.length === 1 ? ownSelected[0] : null;
  const singleCar = single?.vehicleKey ? w.vehicleFleet?.[single.vehicleKey] : undefined;
  const singleWeapon = single ? loadout.get(single.id) : undefined;
  const driveByTeam =
    (team && crewCanDriveBy(team) ? team : null) ??
    (single?.teamId != null && w.teams[single.teamId] && crewCanDriveBy(w.teams[single.teamId])
      ? w.teams[single.teamId]
      : null) ??
    gang.teamIds.map((id) => w.teams[id]).find((t) => !!t && crewCanDriveBy(t)) ??
    null;

  const showGroup = (key: string) => {
    setGroup(key); setPage(0); setAnchor(null);
    if (key === 'pool' || key === 'all') {
      game().selectPeople([]);
    } else {
      const t = w.teams[Number(key)];
      game().selectTeam(t?.id ?? null);
      game().selectPeople(t ? [t.lieutenantId, ...t.memberIds].filter(id => !!w.people[id] && w.people[id].status !== 'dead') : []);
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
    const actors = targeted ? fighters : movable;
    if (!actors.length) {
      game().notify(targeted ? 'Select at least one available hood or lieutenant.' : 'Select an available member of your gang.');
      return;
    }
    if (targeted && weekPlanOpen) {
      game().setWeekPlanOpen(false);
      cameraApi.ref?.setZoom(VIEW_ZOOM.roof);
    }
    game().setPickMode({ kind: 'streetOrder', orderType: kind, personIds: actors.map(p => p.id) });
    game().notify(targeted
      ? `Click a person to ${kind} with ${actors.length} selected.`
      : kind === 'patrol' ? 'Click the other end of the patrol route.'
      : kind === 'guard' ? 'Click the position to guard.'
      : kind === 'enterBuilding' ? 'Click one of your gang\'s buildings to enter and stay inside.'
      : `Click the destination for ${actors.length} selected.`);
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

  const commandControls = <>
    <div className="rts-selection-card">
      {single ? <>
        <div className="rts-selected-heading"><Portrait person={single} gang={gang} size={42}/><b>{single.name}</b></div>
        <label>Health <meter min={0} max={100} value={Math.max(0, Math.min(100, single.hp))}/></label>
        <label>Loyalty <meter min={0} max={100} value={single.loyalty}/></label>
        {(['firearms','fists','driving','stealth'] as const).map(skill => <div className="rts-skill" key={skill}><span>{skill}</span><span title={String(single.skills[skill])}>{'★'.repeat(Math.max(0,Math.min(5,Math.round(single.skills[skill]))))}{'☆'.repeat(5-Math.max(0,Math.min(5,Math.round(single.skills[skill]))))}</span></div>)}
        <div className="rts-equipment"><span>{singleWeapon && <Icon name={`weapons/${singleWeapon}`} size={13}/>} {singleWeapon ? WEAPONS[singleWeapon].name : 'Unarmed'}</span><span><Icon name={`vehicles/${singleCar?.kind ?? 'coupe'}`} size={13}/> {singleCar ? VEHICLES[singleCar.kind].name : single.inVehicle ? 'In vehicle' : 'On foot'}</span></div>
      </> : ownSelected.length ? <>
        <b>{ownSelected.length} Selected</b><small>{ownSelected.filter(p => loadout.has(p.id)).length} armed · {ownSelected.filter(p => p.inVehicle).length} in vehicles</small>
        <div className="rts-squad">{ownSelected.map(p => <button key={p.id} title={p.name} onClick={() => game().selectPeople([p.id])}><Portrait person={p} gang={gang} size={25}/></button>)}</div>
      </> : <><b>Gang readiness</b><small>{allIds.filter(id => w.people[id]?.status === 'active').length} available</small><button disabled={!gang.teamIds.length} onClick={() => showGroup(String(gang.teamIds[0]))}>Select crew</button></>}
    </div>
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
              ['kill','Attack'],['guard','Guard'],['patrol','Patrol'],['goTo','Go To'],['enterBuilding','Enter Building'],['assault','Assault'],['tail','Tail'],
            ] as [LiveCommand,string][]).map(([kind,label]) =>
              <button key={kind} className="hood-action" disabled={kind === 'tail' || kind === 'kill' || kind === 'assault' ? !fighters.length : !movable.length}
                aria-pressed={activePick?.kind === 'streetOrder' && activePick.orderType === kind}
                onClick={() => startCommand(kind)} onContextMenu={e => { e.preventDefault(); game().setPickMode(null); }} title={kind === 'guard' ? 'Hold the position selected on the map' :
                  kind === 'patrol' ? 'Keep travelling between current and selected positions' :
                  kind === 'tail' ? 'Follow a person selected on the street' :
                  kind === 'enterBuilding' ? 'Enter a gang-owned building and stay until given another command' :
                  kind === 'goTo' ? 'Move selected people to a location' : `${label} a selected target`}>{label}</button>)}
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
            <button className="hood-action" onClick={() => openPanel('vehicles')}>Vehicle</button>
            <button className="hood-action hood-action-retreat" disabled={!movable.length} onClick={flee}
              title="Break off assignments and retreat to the nearest gang office">Flee / HQ</button>
            <button className="hood-action" disabled={!streetOrders.length && activePick?.kind !== 'streetOrder'} onClick={() => { if (activePick?.kind === 'streetOrder') game().setPickMode(null); else stop(); }}
              title="Cancel selected live street orders; do not cancel planned weekly work">Override / Stop</button>
          </div>
        </div>
        <div className="hood-bar-resources">
          <span className="hood-bar-hint">Click: select · Ctrl: multi-select · Shift: range · Orders: choose target on map</span>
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
      <div className="hood-bar-header">
        <select className="hood-crew-tabs" aria-label="Select a crew or the pool" value={group} onChange={e => showGroup(e.target.value)}>
          <option value="all">All</option>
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
          aria-label={`Slot ${index + 1}: ${p.name}, ${personDuty(p)}`} title={`${p.name} · ${personDuty(p)} · Ctrl-click to multi-select; Shift-click for a range`}
          onClick={e => choose(p, e)} onDoubleClick={() => game().centreOnPerson(p.id)}>
          <span className="hood-slot-number">{index + 1 + activePage * HOOD_SLOTS}</span>
          <Portrait person={p} gang={gang} size={30}/>
          <span className="rts-slot-badges">{loadout.has(p.id) && <Icon name={`weapons/${loadout.get(p.id)}`} size={12}/>}
          {p.inVehicle && <Icon name="vehicles/coupe" size={12}/>}
          <i className="rts-activity-dot" title={personDuty(p)} data-duty={p.wanted > 0 ? 'police' : p.streetOrder?.type ?? (p.dest ? 'goTo' : p.buildingId != null ? 'inside' : 'idle')}/></span>
          <span className="hood-slot-text"><b>{p.name}</b></span>
        </button> : <div className="hood-bar-empty" key={`empty-${index}`} aria-label={`Empty slot ${index + 1}`}><span className="hood-slot-number">{index + 1 + activePage * HOOD_SLOTS}</span></div>)}
      </div>
    </section>
    {!organizerOpen && (weekPlanOpen ? <details className="rts-map-orders"><summary>Hood orders &amp; details</summary><div>{commandControls}{sidebarFooter}</div></details> :
      <aside className="rts-left-sidebar" aria-label="Live hood orders"><div className="rts-sidebar-scroll">{commandControls}</div>{sidebarFooter}</aside>)}
  </>;
}
