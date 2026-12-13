import { previewPosition } from '../sim/movement';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { act, useGame } from '../app/store';
import {
  callNearestVehiclePickup,
  cancelOrder,
  clearStreetOrder,
  issueOrder,
  issueStreetOrder,
  leaveVehicle,
  returnToBase,
  setWaiting,
} from '../sim/api';
import { crewCanDriveBy, crewDriveBySeatCapacity } from '../sim/orderStaffing';
import { ORDERS } from '../sim/constants';
import { cargoActivity, goodsTotal } from '../sim/cargo';
import { restingStatus } from '../sim/transport';
import { cameraApi, taggedViewApi } from './CityView';
import { VIEW_ZOOM } from '../render/viewModes';
import { Portrait } from './Portrait';
import { InterfaceButton } from './InterfaceControls';
import { cancelSpecialistJob, setSpecialistWaiting, SPECIALIST_JOB_NAMES, specialistJobActive } from '../sim/specialistJobs';
import { personProfile } from '../sim/personProfile';
import { personListIds, togglePersonList } from '../sim/personLists';
import { FULL_DAY_MINUTES } from '../sim/calendar';
import type { PersonalMemory, WorldState } from '../sim/types';
import { HitPlanModal, type HitExecutor } from './HitPlanModal';
import { HoodWeaponSelector } from './ArmoryRosterModal';

export const DEFAULT_TAGGED_WIDTH = 294;
export const DEFAULT_TAGGED_VIEWPORT_H = 154;
export const MIN_TAGGED_WIDTH = 246;
export const MAX_TAGGED_WIDTH = 960;
export const MIN_TAGGED_VIEWPORT_H = 96;
export const MAX_TAGGED_VIEWPORT_H = 740;

export type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export interface TaggedWindowLayout {
  floating: boolean;
  x: number;
  y: number;
  width: number;
  viewportHeight: number;
  z: number;
}

const RESIZE_DIRS: readonly ResizeDir[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
const savedLayouts = new Map<number, TaggedWindowLayout>();
let topTaggedZ = 20;

export function resetSavedTaggedWindowLayouts(): void {
  savedLayouts.clear();
  topTaggedZ = 20;
}

export function clampTaggedWindowBox(
  box: Pick<TaggedWindowLayout, 'x' | 'y' | 'width' | 'viewportHeight'>,
  screenW: number,
  screenH: number,
): Pick<TaggedWindowLayout, 'x' | 'y' | 'width' | 'viewportHeight'> {
  const maxW = Math.max(MIN_TAGGED_WIDTH, Math.min(MAX_TAGGED_WIDTH, screenW - 16));
  const maxVpH = Math.max(MIN_TAGGED_VIEWPORT_H, Math.min(MAX_TAGGED_VIEWPORT_H, screenH - 150));
  const width = Math.round(Math.max(MIN_TAGGED_WIDTH, Math.min(maxW, box.width)));
  const viewportHeight = Math.round(Math.max(MIN_TAGGED_VIEWPORT_H, Math.min(maxVpH, box.viewportHeight)));
  const minX = Math.min(0, 96 - width);
  const maxX = Math.max(0, screenW - 96);
  const minY = 4;
  const maxY = Math.max(minY, screenH - 44);
  return {
    x: Math.round(Math.max(minX, Math.min(maxX, box.x))),
    y: Math.round(Math.max(minY, Math.min(maxY, box.y))),
    width,
    viewportHeight,
  };
}

export function applyTaggedResizeDelta(
  start: Pick<TaggedWindowLayout, 'x' | 'y' | 'width' | 'viewportHeight'>,
  dir: ResizeDir,
  dx: number,
  dy: number,
  screenW: number,
  screenH: number,
): Pick<TaggedWindowLayout, 'x' | 'y' | 'width' | 'viewportHeight'> {
  const maxW = Math.max(MIN_TAGGED_WIDTH, Math.min(MAX_TAGGED_WIDTH, screenW - 16));
  const maxVpH = Math.max(MIN_TAGGED_VIEWPORT_H, Math.min(MAX_TAGGED_VIEWPORT_H, screenH - 150));

  let { x, y, width, viewportHeight } = start;

  if (dir.includes('e')) {
    width = Math.max(MIN_TAGGED_WIDTH, Math.min(maxW, start.width + dx));
  } else if (dir.includes('w')) {
    const nextW = Math.max(MIN_TAGGED_WIDTH, Math.min(maxW, start.width - dx));
    x = start.x + (start.width - nextW);
    width = nextW;
  }

  if (dir.includes('s')) {
    viewportHeight = Math.max(MIN_TAGGED_VIEWPORT_H, Math.min(maxVpH, start.viewportHeight + dy));
  } else if (dir.includes('n')) {
    const nextH = Math.max(MIN_TAGGED_VIEWPORT_H, Math.min(maxVpH, start.viewportHeight - dy));
    y = start.y + (start.viewportHeight - nextH);
    viewportHeight = nextH;
  }

  return clampTaggedWindowBox({ x, y, width, viewportHeight }, screenW, screenH);
}

function memoryDescription(w: WorldState, memory: PersonalMemory): string {
  const person = memory.personId == null ? null : w.people[memory.personId];
  const gang = memory.gangId == null ? null : w.gangs[memory.gangId];
  const subject = person?.name ?? 'A family member';
  const by = gang ? ` by ${gang.name}` : '';
  const text = memory.kind === 'kidnapped' ? `Was kidnapped${by}`
    : memory.kind === 'familyMissing' ? `${subject} went missing`
    : memory.kind === 'familyKidnapped' ? `${subject} was kidnapped${by}`
    : memory.kind === 'familyPressured' ? `Was pressured over ${subject}${by}`
    : `${subject} was killed${by}`;
  return `Day ${Math.floor(memory.atMinute / FULL_DAY_MINUTES) + 1} · ${text}`;
}

/** Manual pp. 78-79: a live, independent, draggable & resizable view of the selected character. */
export function TaggedWindow({id}: {id: number}) {
  const sim = useGame(s => s.sim)!;
  const closeTaggedPerson = useGame(s => s.closeTaggedPerson);
  const requestCamera = useGame(s => s.requestCamera);
  const setPickMode = useGame(s => s.setPickMode);
  const pickMode = useGame(s => s.pickMode);
  const notify = useGame(s => s.notify);
  const paused = useGame(s => s.paused);
  const setPaused = useGame(s => s.setPaused);
  useGame(s => s.version);
  const [mode, setMode] = useState<'street' | 'roof'>('street');
  const [showProfile, setShowProfile] = useState(false);
  const [hitPlanOpen, setHitPlanOpen] = useState(false);
  const [layout, setLayout] = useState<TaggedWindowLayout>(() =>
    savedLayouts.get(id) ?? {
      floating: false,
      x: 0,
      y: 0,
      width: DEFAULT_TAGGED_WIDTH,
      viewportHeight: DEFAULT_TAGGED_VIEWPORT_H,
      z: ++topTaggedZ,
    },
  );
  const [draggingHeader, setDraggingHeader] = useState(false);

  const sectionRef = useRef<HTMLElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const candidate = id == null ? null : sim.world.people[id];
  const person = candidate;

  const commitLayout = (updater: (prev: TaggedWindowLayout) => TaggedWindowLayout) => {
    setLayout((prev) => {
      const next = updater(prev);
      if (next.floating) savedLayouts.set(id, next);
      else savedLayouts.delete(id);
      return next;
    });
  };

  useEffect(() => {
    if (!viewport.current || id == null || !person) return;
    const view = { element: viewport.current, personId: id, mode };
    taggedViewApi.views.set(id, view);
    return () => { if (taggedViewApi.views.get(id) === view) taggedViewApi.views.delete(id); };
  }, [id, mode, sim, !!person]);

  useEffect(() => {
    if (!layout.floating) return;
    const onWindowResize = () => {
      commitLayout((prev) => {
        if (!prev.floating) return prev;
        return {
          ...prev,
          ...clampTaggedWindowBox(prev, window.innerWidth, window.innerHeight),
        };
      });
    };
    window.addEventListener('resize', onWindowResize);
    return () => window.removeEventListener('resize', onWindowResize);
  }, [layout.floating, id]);

  if (!person) return null;

  const bringToFront = () => {
    if (!layout.floating) return;
    commitLayout((prev) => ({ ...prev, z: ++topTaggedZ }));
  };

  const resetDock = () => {
    savedLayouts.delete(id);
    setLayout({
      floating: false,
      x: 0,
      y: 0,
      width: DEFAULT_TAGGED_WIDTH,
      viewportHeight: DEFAULT_TAGGED_VIEWPORT_H,
      z: ++topTaggedZ,
    });
  };

  const captureCurrentBox = (): Pick<TaggedWindowLayout, 'x' | 'y' | 'width' | 'viewportHeight'> => {
    const el = sectionRef.current;
    const vp = viewport.current;
    if (!el || !vp) {
      return {
        x: layout.x,
        y: layout.y,
        width: layout.width,
        viewportHeight: layout.viewportHeight,
      };
    }
    const r = el.getBoundingClientRect();
    const vr = vp.getBoundingClientRect();
    return {
      x: layout.floating ? layout.x : r.left,
      y: layout.floating ? layout.y : r.top,
      width: r.width || layout.width,
      viewportHeight: vr.height || layout.viewportHeight,
    };
  };

  const startHeaderDrag = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest('button')) return;
    e.preventDefault();
    e.stopPropagation();

    const startBox = captureCurrentBox();
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const nextZ = ++topTaggedZ;

    setDraggingHeader(true);
    commitLayout(() => ({
      floating: true,
      ...clampTaggedWindowBox(startBox, window.innerWidth, window.innerHeight),
      z: nextZ,
    }));

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startClientX;
      const dy = ev.clientY - startClientY;
      commitLayout((prev) => ({
        ...prev,
        floating: true,
        ...clampTaggedWindowBox(
          {
            x: startBox.x + dx,
            y: startBox.y + dy,
            width: prev.width,
            viewportHeight: prev.viewportHeight,
          },
          window.innerWidth,
          window.innerHeight,
        ),
      }));
    };

    const onUp = () => {
      setDraggingHeader(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const startResize = (dir: ResizeDir) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    const startBox = captureCurrentBox();
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const nextZ = ++topTaggedZ;

    commitLayout(() => ({
      floating: true,
      ...clampTaggedWindowBox(startBox, window.innerWidth, window.innerHeight),
      z: nextZ,
    }));

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startClientX;
      const dy = ev.clientY - startClientY;
      commitLayout((prev) => ({
        ...prev,
        floating: true,
        ...applyTaggedResizeDelta(startBox, dir, dx, dy, window.innerWidth, window.innerHeight),
      }));
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const w = sim.world;
  const profile = personProfile(w, person);
  const mine = person.gangId === sim.playerGang.id;
  const order = person.orderId == null ? null : w.orders[person.orderId];
  const staff = Object.values(w.specialistJobs ?? {}).find(j => j.actorId === person.id && j.week === w.week && specialistJobActive(j) && j.state !== 'queued');
  const active = person.status === 'active' || person.status === 'beaten';
  const waiting = order?.state === 'waiting' || !!staff?.paused;
  const streetTarget = person.streetOrder?.targetPersonId == null ? null : w.people[person.streetOrder.targetPersonId];
  const pursuit = streetTarget ? person.halted ? 'Waiting for traffic' : person.dest ? 'Approaching' :
    person.streetOrder?.type === 'tail' ? 'Watching' : 'Attacking' : null;
  const orderName = person.streetOrder
    ? ({ goTo: 'Go to', enterBuilding: person.buildingId != null ? 'Inside building' : 'Entering building', hideOut: person.buildingId != null ? 'Laying low' : 'Going to ground', boardVehicle: 'Boarding car', pickUp: 'Picking up ally', guard: 'Guard', patrol: 'Patrol', kill: 'Kill', assault: 'Assault', tail: 'Tail' }[person.streetOrder.type] ?? person.streetOrder.type)
    : cargoActivity(w,person) ?? (order ? (order.state === 'waiting' && order.businessHold ? order.businessHold.label : ORDERS[order.type].name) : staff ? SPECIALIST_JOB_NAMES[staff.type] : restingStatus(w, person));
  const cargo=person.vehicleKey?w.vehicleFleet?.[person.vehicleKey]?.cargo:undefined;
  const ownCar = person.vehicleKey ? w.vehicleFleet?.[person.vehicleKey] : undefined;
  const ownCarHasFreeSeat =
    !!ownCar &&
    !ownCar.cargo &&
    ownCar.occupantIds.filter((oid) => !!w.people[oid]?.inVehicle).length <
      (ownCar.kind === 'truck' ? 10 : ownCar.kind === 'speedster' ? 2 : 4);
  const canBoardOrSummonCar =
    !person.inVehicle &&
    person.role !== 'accountant' &&
    person.role !== 'lawyer' &&
    Object.values(w.vehicleFleet ?? {}).some(
      (v) =>
        v.gangId === sim.playerGang.id &&
        v.staffId == null &&
        !v.cargo &&
        v.occupantIds.filter((oid) => !!w.people[oid]?.inVehicle).length <
          (v.kind === 'truck' ? 10 : v.kind === 'speedster' ? 2 : 4),
    );
  const command = (kind: 'kill' | 'assault' | 'tail' | 'goTo' | 'enterBuilding' | 'hideOut' | 'boardVehicle' | 'pickUp') => {
    if (kind !== 'goTo' && kind !== 'enterBuilding' && kind !== 'hideOut' && useGame.getState().weekPlanOpen) {
      useGame.getState().setWeekPlanOpen(false);
      cameraApi.ref?.setZoom(VIEW_ZOOM.roof);
    }
    setPickMode({ kind: 'streetOrder', orderType: kind, personIds: [person.id] });
    notify(
      kind === 'goTo'
        ? 'Click where they should go.'
        : kind === 'boardVehicle'
          ? "Click one of your gang's vehicles on the street to climb in."
          : kind === 'pickUp'
            ? 'Click one of your gang members on foot to drive over and pick them up.'
            : kind === 'hideOut'
              ? "Click one of your gang's buildings or safehouses to hide out inside."
              : kind === 'enterBuilding'
                ? "Click one of your gang's buildings."
                : 'Click the person to target.',
    );
  };

  const pickingHere = pickMode?.kind === 'streetOrder' && pickMode.personIds.includes(id);
  const selectedTeamId = useGame(s => s.selectedTeamId);
  const rivalDriveByTeam =
    !mine && active
      ? (selectedTeamId != null && w.teams[selectedTeamId] && crewCanDriveBy(w.teams[selectedTeamId])
          ? w.teams[selectedTeamId]
          : sim.playerGang.teamIds.map((tid) => w.teams[tid]).find((t) => !!t && crewCanDriveBy(t))) ?? null
      : null;

  const windowStyle = layout.floating
    ? {
        left: `${layout.x}px`,
        top: `${layout.y}px`,
        width: `${layout.width}px`,
        zIndex: layout.z,
      }
    : undefined;
  const viewportStyle = layout.floating
    ? { height: `${layout.viewportHeight}px` }
    : undefined;

  return <section
    ref={sectionRef}
    className={`tagged-window${layout.floating ? ' is-floating' : ''}${draggingHeader ? ' is-dragging' : ''}`}
    style={windowStyle}
    onPointerDown={bringToFront}
    aria-label={`Tagged window: ${person.name}`}
    data-person-id={id}
  >
    <header
      className="tagged-heading interface-window-heading"
      title="Drag to move window · Double-click to dock"
      onPointerDown={startHeaderDrag}
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement | null)?.closest('button')) return;
        if (layout.floating) resetDock();
      }}
    >
      <button className="close" aria-label={`Close tagged window: ${person.name}`} onClick={() => { savedLayouts.delete(id); closeTaggedPerson(id); }}>×</button>
      <Portrait person={person} gang={person.gangId == null ? undefined : w.gangs[person.gangId]} size={24} />
      <h4>{person.name}</h4>
      {layout.floating && (
        <button
          type="button"
          className="tagged-dock-reset"
          aria-label={`Dock tagged window: ${person.name}`}
          title="Reset window position and size"
          onClick={resetDock}
        >
          ⊡
        </button>
      )}
    </header>
    <div className="tagged-toolbar" aria-label="Tagged window controls">
      <InterfaceButton label="Person profile" glyph="ⓘ" aria-pressed={showProfile} title={`Show ${person.name}'s household details`}
        onClick={() => setShowProfile(!showProfile)}/>
      <InterfaceButton label="Center View" icon="hud/follow" title="Center the main view on this character" onClick={() => requestCamera(previewPosition(person, sim.subMinute, { x: 0, y: 0 }))}/>
      <InterfaceButton label="Toggle Display" glyph="▱" aria-pressed={mode === 'roof'} title={`Toggle Display — show ${mode==='street'?'Rooftop':'Street'} View in this window`}
        onClick={() => setMode(mode === 'street' ? 'roof' : 'street')}/>
      {mine && active && <>
        <InterfaceButton label="Cancel Order" glyph="×" disabled={!order&&!person.streetOrder&&!staff} onClick={() => notify(act(s =>
          person.streetOrder ? clearStreetOrder(s.world, [person.id]) : staff ? cancelSpecialistJob(s.world, sim.playerGang.id, staff.id) : cancelOrder(s.world, order!.id)))}/>
        <InterfaceButton label={waiting?'Continue':'Wait'} icon={waiting?'hud/play':'messages/waiting'} disabled={!order&&!staff} aria-pressed={waiting}
          onClick={() => {if(staff)notify(act(s => setSpecialistWaiting(s.world, sim.playerGang.id, staff.id, !waiting))); else if(order)notify(act(s => setWaiting(s.world, order.id, !waiting)));}}/>
        {person.inVehicle ? (
          <InterfaceButton
            label="Get out of Vehicle"
            icon="vehicles/coupe"
            onClick={() => notify(act(s => leaveVehicle(s.world, s.playerGang.id, person.id)))}
          />
        ) : (
          <InterfaceButton
            label="Call Car Pickup"
            icon="vehicles/coupe"
            disabled={!canBoardOrSummonCar}
            title="Summon the nearest occupied gang car with an open seat to pick this person up (or board a nearby parked car)"
            onClick={() =>
              notify(act(s => callNearestVehiclePickup(s.world, s.playerGang.id, [person.id])))
            }
          />
        )}
        <InterfaceButton label="Return to Base" glyph="⌂" onClick={() => notify(act(s => returnToBase(s.world, s.playerGang.id, person.id)))}/>
      </>}
    </div>
    {showProfile && <div className="paper tagged-profile" aria-label={`Profile: ${person.name}`}>
      <div><b>{person.name}</b> · {profile.age} years old</div>
      <div>Spouse: {profile.spouse ?? 'None listed'}</div>
      <div>Children: {profile.children} · Household: {profile.householdSize}</div>
      {person.familyOfId != null && <div>{person.familyRelation} of {w.people[person.familyOfId]?.name ?? 'a resident'}</div>}
      {(person.personalMemories ?? []).length > 0 && <div className="tagged-memory-list" aria-label="Recent personal and family memories">
        <b>Recent memories</b>
        {(person.personalMemories ?? []).slice(-4).reverse().map((memory, index) =>
          <div key={`${memory.atMinute}-${memory.kind}-${index}`}>{memoryDescription(w, memory)}</div>)}
      </div>}
      <div className="tagged-profile-actions">
        <button aria-pressed={personListIds(w,sim.playerGang.id,'watch').includes(person.id)}
          onClick={()=>notify(act(s=>togglePersonList(s.world,sim.playerGang.id,person.id,'watch')))}>Watch list</button>
        <button aria-pressed={personListIds(w,sim.playerGang.id,'hit').includes(person.id)}
          onClick={()=>notify(act(s=>togglePersonList(s.world,sim.playerGang.id,person.id,'hit')))}>Hit list</button>
        {!mine && active && <button className="danger" onClick={() => setHitPlanOpen(true)}>Hit</button>}
      </div>
      <small>Children and unlinked spouses live off the city map.</small>
    </div>}
    <div className="paper tagged-status">
      <b>{mine && active ? (paused ? 'Paused · ' : waiting ? 'Waiting · ' : '') + orderName + (pursuit ? ` · ${pursuit}` : '') : person.status}</b>
      <span>{Math.round(person.hp)} hp{person.inVehicle ? ' · In vehicle' : ''}{cargo?` · ${goodsTotal(cargo.goods)} cases`:''}</span>
    </div>
    {mine && active && person.role !== 'accountant' && person.role !== 'lawyer' && (
      <div className="paper" style={{ padding: '4px 8px', borderBottom: '1px solid var(--dots)' }}>
        <HoodWeaponSelector person={person} compact />
      </div>
    )}
    <div ref={viewport} className="tagged-viewport" style={viewportStyle} data-mode={mode} role="img"
      aria-label={`Live ${mode === 'street' ? 'street' : 'rooftop'} view following ${person.name}`}>
      <span className="tagged-reversed">↔ Reversed</span>
      <span className="tagged-marker" />
      <span className="tagged-cutaway">Cutaway view</span>
      <span className="tagged-obscured">Location marked here</span>
    </div>
    {mine && streetTarget && <div className="paper tagged-target">Target: {streetTarget.name} · {Math.max(0,Math.ceil(streetTarget.hp))} hp</div>}
    {mine && active && <div className="paper street-order-box" aria-label="Street orders">
      {paused && (person.streetOrder || order || person.dest) &&
        <button className="tagged-resume" title="Clock paused — resume to carry out orders" onClick={() => setPaused(false)}>▶ Resume to carry out orders</button>}
      <div className="street-order-buttons">
      {person.role !== 'accountant' && person.role !== 'lawyer' && <>
        <InterfaceButton label="Kill" caption="Kill" icon="street/kill" aria-pressed={pickingHere&&pickMode.orderType==='kill'} onClick={() => command('kill')}/>
        <InterfaceButton label="Assault" caption="Assault" icon="street/assault" aria-pressed={pickingHere&&pickMode.orderType==='assault'} onClick={() => command('assault')}/>
        <InterfaceButton label="Tail" caption="Tail" icon="street/tail" aria-pressed={pickingHere&&pickMode.orderType==='tail'} onClick={() => command('tail')}/>
      </>}
      <InterfaceButton label="Go to" caption="Go to" icon="street/goTo" aria-pressed={pickingHere&&pickMode.orderType==='goTo'} onClick={() => command('goTo')}/>
      {person.role !== 'accountant' && person.role !== 'lawyer' && (
        person.inVehicle ? (
          <InterfaceButton
            label="Pick up ally on foot"
            caption="Pick Up"
            icon="vehicles/coupe"
            disabled={!ownCarHasFreeSeat}
            aria-pressed={pickingHere && pickMode.orderType === 'pickUp'}
            onClick={() => command('pickUp')}
          />
        ) : (
          <InterfaceButton
            label="Board gang vehicle"
            caption="Board Car"
            icon="vehicles/coupe"
            disabled={!canBoardOrSummonCar}
            aria-pressed={pickingHere && pickMode.orderType === 'boardVehicle'}
            onClick={() => command('boardVehicle')}
          />
        )
      )}
      <InterfaceButton label="Enter building" caption="Enter" glyph="⌂" aria-pressed={pickingHere&&pickMode.orderType==='enterBuilding'} onClick={() => command('enterBuilding')}/>
      <InterfaceButton label="Hide out in building" caption="Hide Out" glyph="♛" aria-pressed={pickingHere&&pickMode.orderType==='hideOut'} onClick={() => command('hideOut')}/>
      <InterfaceButton label="Cancel target selection" caption="Cancel" glyph="×" disabled={!pickingHere} onClick={()=>setPickMode(null)}/>
      </div>
    </div>}
    {!mine && active && rivalDriveByTeam && <div className="paper street-order-box" aria-label="Rival target actions">
      <div className="street-order-buttons">
        <InterfaceButton
          label={`Order Drive-By on ${person.name}`}
          caption="Drive-By"
          icon="orders/driveBy"
          title={`Send ${rivalDriveByTeam.name} in a car to gun down ${person.name} on the street`}
          onClick={() => {
            const manpower = Math.max(
              1,
              Math.min(4, crewDriveBySeatCapacity(rivalDriveByTeam), rivalDriveByTeam.memberIds.length + 1),
            );
            notify(
              act((s) =>
                issueOrder(s.world, s.playerGang.id, {
                  teamId: rivalDriveByTeam.id,
                  type: 'driveBy',
                  personId: person.id,
                  opts: { manpower },
                }),
              ),
            );
          }}
        />
      </div>
    </div>}
    {hitPlanOpen && (
      <HitPlanModal
        world={w}
        gangId={sim.playerGang.id}
        targetId={person.id}
        onClose={() => setHitPlanOpen(false)}
        onChoose={(method, executor?: HitExecutor) => {
          setHitPlanOpen(false);
          if (executor?.kind === 'selected') {
            if (method === 'driveBy') {
              const team = Object.values(w.teams).find((candidate) =>
                candidate.gangId === sim.playerGang.id &&
                executor.personIds.every((personId) => candidate.memberIds.includes(personId)));
              if (team) notify(act((s) => issueOrder(s.world, s.playerGang.id, {
                teamId: team.id,
                type: 'driveBy',
                personId: person.id,
                opts: { manpower: executor.personIds.length },
              })));
            } else {
              notify(act((s) => issueStreetOrder(s.world, s.playerGang.id, executor.personIds,
                'kill', person.id, null, { hitApproach: method === 'breach' ? 'breach' : 'stakeoutTail' })));
            }
            return;
          }
          if (executor?.kind === 'team') {
            if (method === 'driveBy') {
              notify(act((s) => issueOrder(s.world, s.playerGang.id, {
                teamId: executor.teamId,
                type: 'driveBy',
                personId: person.id,
                opts: { manpower: Math.max(1, w.teams[executor.teamId]?.memberIds.length ?? 1) },
              })));
            } else {
              const state = useGame.getState();
              state.beginOrder('kill', executor.teamId);
              state.updateJobCard({ personId: person.id });
              state.updateJobOpts({ hitApproach: method });
              state.setOrganizerOpen(true);
            }
          }
        }}
      />
    )}
    {RESIZE_DIRS.map((dir) => (
      <span
        key={dir}
        className={`tagged-resize-handle tagged-resize-${dir}`}
        data-resize-dir={dir}
        onPointerDown={startResize(dir)}
        aria-hidden="true"
      />
    ))}
  </section>;
}
