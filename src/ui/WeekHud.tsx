import { useEffect, useRef, useState } from 'react';
import {
  LIVE_ALERT_MAX_VISIBLE,
  LIVE_ALERT_TTL_MS,
  act,
  liveSpatialAlerts,
  useGame,
} from '../app/store';
import { streetRoster } from '../app/streetRoster';
import { audio } from '../audio/audio';
import type { OverlayKind } from '../render/scene';
import { VIEW_ZOOM, viewForZoom, type CityViewMode } from '../render/viewModes';
import { evaluateGangFinances } from '../sim/ai/cfo';
import { cargoActivity } from '../sim/cargo';
import { blockDistrictInfo } from '../sim/districts';
import { cityBlockAt, streetLocation } from '../sim/cityLayout';
import { CELL, ORDERS, WEAPONS } from '../sim/constants';
import { personMapPosition } from '../sim/mapIntel';
import { personListIds, togglePersonList, type PersonListKind } from '../sim/personLists';
import { restingStatus } from '../sim/transport';
import type {
  Gang,
  LiveAlertKind,
  MessageCategory,
  Person,
  SimMessage,
  WorldState,
} from '../sim/types';
import { allocateGangWeapons } from '../sim/weapons';
import { dayIndex } from '../sim/world';
import { BusinessOverview } from './BusinessOverview';
import { cameraApi, CompassBadge } from './CityView';
import { Icon } from './common';
import { HoodsCommandBar } from './HoodsCommandBar';
import { InterfaceButton, WindowHeading } from './InterfaceControls';
import './interface.css';
import { MapAccess } from './MapAccess';
import { Minimap } from './Minimap';
import { MoneyRoll } from './MoneyRoll';
import { RightSheet } from './organizer/RightSheet';
import { RtsBottomCommandBar } from './RtsBottomCommandBar';
import { TaggedWindow } from './TaggedWindow';
import { TutorialPanel } from './TutorialPanel';
import { WEEK_DAYS, WeekClock, weekTime, weekTime24 } from './WeekClock';
import { closeLiveBook, openWeekSection } from './weekQuickNavigation';

let rosterCache: {
  w: WorldState;
  gangId: number;
  at: number;
  roster: ReturnType<typeof streetRoster>;
} | null = null;
function rosterFor(w: WorldState, gang: Gang): ReturnType<typeof streetRoster> {
  const now = performance.now();
  if (
    rosterCache &&
    rosterCache.w === w &&
    rosterCache.gangId === gang.id &&
    now - rosterCache.at < 400
  ) {
    return rosterCache.roster;
  }
  rosterCache = { w, gangId: gang.id, at: now, roster: streetRoster(w, gang) };
  return rosterCache.roster;
}

let loadoutCache: {
  w: WorldState;
  gangId: number;
  week: number;
  minute: number;
  sig: string;
  loadout: ReturnType<typeof allocateGangWeapons>;
} | null = null;
function gangLoadoutFor(w: WorldState, gang: Gang): ReturnType<typeof allocateGangWeapons> {
  const prefSig = Object.values(w.people)
    .filter((p) => p.gangId === gang.id && p.preferredWeapon != null)
    .map((p) => `${p.id}:${p.preferredWeapon}`)
    .join(',');
  const sig = `${Object.values(gang.weapons).join(',')}|${gang.teamIds
    .map((id) => Object.values(w.teams[id]?.weapons ?? {}).join(','))
    .join(';')}|${prefSig}`;
  if (
    loadoutCache &&
    loadoutCache.w === w &&
    loadoutCache.gangId === gang.id &&
    loadoutCache.week === w.week &&
    loadoutCache.minute === w.minute &&
    loadoutCache.sig === sig
  ) {
    return loadoutCache.loadout;
  }
  const loadout = allocateGangWeapons(w, gang.id);
  loadoutCache = { w, gangId: gang.id, week: w.week, minute: w.minute, sig, loadout };
  return loadout;
}

let netDeltaCache: {
  w: WorldState;
  gangId: number;
  week: number;
  bucket: number;
  cash: number;
  net: number;
} | null = null;
function projectedWeeklyNetFor(w: WorldState, gang: Gang): number {
  const bucket = Math.floor(w.minute / 15);
  if (
    netDeltaCache &&
    netDeltaCache.w === w &&
    netDeltaCache.gangId === gang.id &&
    netDeltaCache.week === w.week &&
    netDeltaCache.bucket === bucket &&
    netDeltaCache.cash === gang.cash
  ) {
    return netDeltaCache.net;
  }
  const snap = evaluateGangFinances(w, gang);
  const net = Math.round(
    snap.realisticWeeklyRevenue - snap.fixedWeeklyOverhead - snap.projectedFullWeekTax,
  );
  netDeltaCache = { w, gangId: gang.id, week: w.week, bucket, cash: gang.cash, net };
  return net;
}

const CATEGORIES: Record<MessageCategory, { name: string; short: string; key: string }> = {
  combat: { name: 'Combat messages', short: 'Combat', key: 'F5' },
  police: { name: 'Gangsters and Police messages', short: 'Police', key: 'F6' },
  failed: { name: 'Failed Order messages', short: 'Failed', key: 'F7' },
  waiting: { name: 'Waiting and Priority messages', short: 'Waiting', key: 'F8' },
};

const OVERLAYS: { id: OverlayKind; label: string; caption: string }[] = [
  { id: 'territory', label: 'Territory', caption: 'Turf' },
  { id: 'lieutenant', label: 'Lieutenant’s area', caption: 'Lt. area' },
  { id: 'landValue', label: 'Land value', caption: 'Value' },
  { id: 'security', label: 'Security', caption: 'Security' },
  { id: 'hostility', label: 'Hostility', caption: 'Hostility' },
  { id: 'crime', label: 'Crime hot spots', caption: 'Crime' },
  { id: 'events', label: 'Recent events', caption: 'Events' },
];

const SPECIALIST_HUD_JOB_LABELS: Record<
  NonNullable<WorldState['specialistJobs']>[number]['type'],
  string
> = {
  audit: 'Audit',
  bribeOfficials: 'Bribe Officials',
  investigateCrime: 'Investigate Case',
  employPolice: 'Employ Police',
  bribeClerkJury: 'Bribe Court Clerk',
  employCourtClerk: 'Employ Court Clerk',
};

export function specialistHudJobLabel(
  type: NonNullable<WorldState['specialistJobs']>[number]['type'],
): string {
  return SPECIALIST_HUD_JOB_LABELS[type];
}

function currentOrder(p: Person, w: WorldState) {
  const staff = Object.values(w.specialistJobs ?? {}).find(
    (j) =>
      j.actorId === p.id && j.week === w.week && ['travelling', 'working'].includes(j.state),
  );
  if (staff) {
    return staff.paused ? 'Waiting' : specialistHudJobLabel(staff.type);
  }
  if (p.tramTrip?.phase === 'riding') return 'Riding tram';
  if (p.tramTrip?.phase === 'waiting') return 'Waiting for tram';
  if (p.streetOrder) {
    return p.streetOrder.type === 'hideOut' && p.buildingId != null
      ? 'Laying low'
      : p.streetOrder.type === 'enterBuilding' && p.buildingId != null
        ? 'Inside building'
        : (
            {
              goTo: 'Go to',
              enterBuilding: 'Entering building',
              hideOut: 'Going to ground',
              guard: 'Guard',
              patrol: 'Patrol',
              kill: 'Kill',
              assault: 'Assault',
              tail: 'Tail',
              boardVehicle: 'Boarding car',
              pickUp: 'Picking up',
            } as const
          )[p.streetOrder.type];
  }
  const order = p.orderId == null ? null : w.orders[p.orderId];
  return order?.state === 'waiting'
    ? order.businessHold
      ? order.businessHold.label
      : 'Waiting'
    : cargoActivity(w, p) ?? (order ? ORDERS[order.type].name : restingStatus(w, p));
}

const ALERT_LABELS: Record<LiveAlertKind, string> = {
  gunfight: 'Gunfight',
  buildingAttack: 'Premise Attacked',
  hijack: 'Truck Hijack',
  lawRaid: 'Police / FBI',
  kidnap: 'Kidnapping',
  skimming: 'Audit Alert',
  diplomacy: 'Diplomacy',
};

function alertHeading(m: SimMessage): string {
  if (m.alertKind) return ALERT_LABELS[m.alertKind];
  if (m.category === 'police') return 'Police Alert';
  if (m.category === 'combat') return 'Street Incident';
  return 'Incident';
}

export function WeekHud() {
  const sim = useGame((s) => s.sim)!;
  const organizerOpen = useGame((s) => s.organizerOpen);
  const businessOpen = useGame((s) => s.businessOverviewOpen);
  const armoryOpen = useGame((s) => s.armoryRosterOpen);
  const organizerTab = useGame((s) => s.organizerTab);
  const sheet = useGame((s) => s.sheet);
  const weekPlanOpen = useGame((s) => s.weekPlanOpen);
  const filter = useGame((s) => s.messageFilter);
  const override = useGame((s) => s.messageOverride);
  const messageBox = useGame((s) => s.messageBox);
  const taggedIds = useGame((s) => s.taggedPersonIds);
  const dismissedAlertIds = useGame((s) => s.dismissedAlertIds);
  const autoCut = useGame((s) => s.autoLowerRoofs);
  const overlays = useGame((s) => s.overlays);
  const setMessageBox = useGame((s) => s.setMessageBox);
  useGame((s) => s.version);

  const [view, setView] = useState<CityViewMode>('street');
  const [removed, setRemoved] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [rosterMode, setRosterMode] = useState<'people' | 'orders'>('people');
  const [listsOpen, setListsOpen] = useState(false);
  const [autoPauseOpen, setAutoPauseOpen] = useState(false);
  const [tickerCollapsed, setTickerCollapsed] = useState(false);
  const [messageId, setMessageId] = useState<number | null>(null);
  const [place, setPlace] = useState({ street: '', district: '' });
  const [flashes, setFlashes] = useState<MessageCategory[]>([]);
  const [alertNow, setAlertNow] = useState(() => Date.now());

  const lastMessage = useRef(sim.world.messages.at(-1)?.id ?? 0);
  const hudBootMessageId = useRef(sim.world.messages.at(-1)?.id ?? 0);
  const alertSeenAt = useRef<Map<number, number>>(new Map());

  const w = sim.world;
  const gang = sim.playerGang;
  const roster = rosterFor(w, gang);
  const loadout = rosterOpen ? gangLoadoutFor(w, gang) : null;
  const weeklyNet = projectedWeeklyNetFor(w, gang);
  const suspicionPct = Math.max(0, Math.min(100, Math.round(gang.suspicion ?? 0)));
  const openTrialCount = Object.values(w.cases).filter(
    (c) => c.gangId === gang.id && (c.status === 'awaiting' || c.status === 'onTrial'),
  ).length;
  const state = useGame.getState;
  const worldRef = useRef(w);
  worldRef.current = w;

  useEffect(() => {
    const sync = () => {
      const city = cameraApi.ref;
      if (city) {
        setView(useGame.getState().weekPlanOpen ? 'plan' : viewForZoom(city.getZoom()));
        setRemoved(city.areBuildingsRemoved());
        setFlipped(city.isFlipped());
        const world = worldRef.current;
        const point = cameraApi.hoverPoint ?? city.getTarget();
        const block = cityBlockAt(world, Math.floor(point.x / CELL), Math.floor(point.y / CELL));
        const street = streetLocation(world, point);
        const district = block ? blockDistrictInfo(world, block.id).name : '';
        setPlace((previous) => previous.street === street && previous.district === district ? previous : { street, district });
      }
    };
    sync();
    const timer = window.setInterval(sync, 150);
    return () => clearInterval(timer);
  }, []);

  const latest = w.messages.at(-1)?.id ?? 0;
  useEffect(() => {
    if (latest <= lastMessage.current) {
      lastMessage.current = latest;
      return;
    }
    const fresh = w.messages.filter((m) => m.id > lastMessage.current);
    lastMessage.current = latest;
    if (!fresh.length) return;
    if (fresh.some((m) => m.sound === 'gunshot')) audio.gunshot();
    else if (fresh.some((m) => m.category === 'combat')) audio.alert();
    else if (fresh.some((m) => m.category === 'police')) audio.siren();
    else if (fresh.some((m) => m.category === 'failed' || m.alertKind === 'diplomacy'))
      audio.alert();
    if (!override && fresh.some((m) => filter[m.category])) state().setSpeed(1);
    setFlashes([...new Set(fresh.map((m) => m.category))]);
  }, [latest, w.messages, override, filter]);

  useEffect(() => {
    if (!flashes.length) return;
    const timer = window.setTimeout(() => setFlashes([]), 5000);
    return () => clearTimeout(timer);
  }, [flashes]);

  useEffect(() => {
    setMessageId(null);
  }, [messageBox]);

  const nowStamp = Date.now();
  if (latest < hudBootMessageId.current) {
    hudBootMessageId.current = 0;
    alertSeenAt.current.clear();
  }
  const spatialAlerts = liveSpatialAlerts(w, dismissedAlertIds).filter(
    (m) => m.id > hudBootMessageId.current,
  );
  for (const m of spatialAlerts) {
    if (!alertSeenAt.current.has(m.id)) alertSeenAt.current.set(m.id, nowStamp);
  }
  if (alertSeenAt.current.size > 200) {
    const liveIds = new Set(w.messages.map((m) => m.id));
    for (const id of alertSeenAt.current.keys()) {
      if (!liveIds.has(id) || alertSeenAt.current.size > 200) alertSeenAt.current.delete(id);
    }
  }
  const activeAlerts = spatialAlerts
    .filter(
      (m) =>
        Math.max(alertNow, nowStamp) - (alertSeenAt.current.get(m.id) ?? nowStamp) <
        LIVE_ALERT_TTL_MS,
    )
    .slice(0, LIVE_ALERT_MAX_VISIBLE);

  useEffect(() => {
    if (!activeAlerts.length) return;
    const timer = window.setInterval(() => setAlertNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [activeAlerts.length]);

  const messages = w.messages.filter((m) => m.category === messageBox).slice().reverse();
  const messageIndex = Math.max(0, messages.findIndex((m) => m.id === messageId));
  const message = messages[messageIndex];
  const counts = { combat: 0, police: 0, failed: 0, waiting: 0 };
  for (const m of w.messages) counts[m.category]++;

  const zoom = (mode: CityViewMode) => {
    state().setWeekPlanOpen(mode === 'plan');
    setView(mode);
    cameraApi.ref?.setZoom(VIEW_ZOOM[mode]);
  };
  const watch = (p: Person) => {
    state().selectPerson(p.id);
    state().centreOnPerson(p.id);
  };
  const moveCrew = (people: Person[], name: string) => {
    const personIds = people
      .filter((p) => p.status === 'active' && p.gangId === gang.id)
      .map((p) => p.id);
    if (!personIds.length) {
      state().notify(`${name} has nobody available to move.`);
      return;
    }
    state().setPickMode({ kind: 'streetOrder', orderType: 'goTo', personIds });
    state().notify(`Click where ${name} should go.`);
  };
  const eventView = (m: typeof message | undefined) => {
    if (!m) return;
    const site = m.buildingId != null ? w.buildings[m.buildingId] : undefined;
    const targetPos = m.pos ?? (site ? w.lots[site.lotId]?.center : null);
    if (targetPos) state().requestCamera(targetPos);
    if (site) {
      state().selectBuilding(site.id);
      if (m.personId != null && w.people[m.personId]?.role === 'owner')
        state().tagPerson(m.personId);
    } else if (m.personId != null) {
      state().focusPerson(m.personId);
    }
  };
  const mapToggle = () => {
    if (organizerOpen) closeLiveBook();
    else zoom(weekPlanOpen ? 'street' : 'plan');
  };

  const sidebarFooter = (
    <div className="rts-sidebar-footer">
      <div className="rts-people-strip">
        <InterfaceButton
          label="Deployed Roster"
          icon="groups/personnel"
          caption="Streets"
          count={roster.count}
          aria-expanded={rosterOpen}
          aria-controls="street-roster-window"
          onClick={() => setRosterOpen(!rosterOpen)}
        />
        <InterfaceButton
          label="Watch & Hit Lists"
          glyph="☷"
          caption="Lists"
          count={(gang.watchPersonIds?.length ?? 0) + (gang.hitPersonIds?.length ?? 0)}
          aria-expanded={listsOpen}
          aria-controls="person-lists-window"
          onClick={() => setListsOpen(!listsOpen)}
        />
        <InterfaceButton
          label="Clear Pinned Watch Windows"
          glyph="×"
          caption="Untag"
          disabled={!taggedIds.length}
          onClick={() => state().clearTaggedWindows()}
        />
      </div>
      {!weekPlanOpen && <Minimap width={174} height={162} onToggleMap={mapToggle} />}
    </div>
  );

  return (
    <div className="classic-hud">
      {businessOpen && <BusinessOverview />}
      <header className="rts-top-bar">
        <div className="rts-time-pod">
          <div className="rts-time-readout">
            <strong>{weekTime24(w.minute, !!w.options.continuousTime)}</strong>
            <span>
              {WEEK_DAYS[dayIndex(w.minute, !!w.options.continuousTime)].toUpperCase()} · WK{' '}
              {w.week}
            </span>
            <b className="rts-cash-roll">
              <MoneyRoll value={gang.cash} />
            </b>
            <small
              className={`rts-cash-delta ${weeklyNet >= 0 ? 'is-pos' : 'is-neg'}`}
              title="Projected weekly net cashflow after wages, upkeep, and tax"
            >
              {weeklyNet >= 0 ? '+' : '-'}${Math.abs(weeklyNet).toLocaleString('en-US')}/wk
            </small>
          </div>
          <div className="rts-speed-row">
            <WeekClock />
            <button
              type="button"
              className={`rts-heat-pill${suspicionPct >= 65 ? ' is-hot' : ''}${openTrialCount > 0 ? ' has-trials' : ''}`}
              title={`FBI / Police Heat: ${suspicionPct}%${openTrialCount > 0 ? ` · ${openTrialCount} open court case${openTrialCount === 1 ? '' : 's'}` : ''} — Click to open Lawyer & Court Cases`}
              onClick={() => openWeekSection('lawyer')}
            >
              <span>Heat {suspicionPct}%</span>
              {openTrialCount > 0 ? <em className="rts-trial-badge">⚖{openTrialCount}</em> : null}
            </button>
            <div className="rts-autopause-wrap">
              <button
                type="button"
                className={`rts-autopause-toggle${flashes.length ? ' message-flash' : ''}`}
                aria-expanded={autoPauseOpen}
                aria-pressed={!override}
                title="Auto-slow clock rules on incoming alerts"
                onClick={() => setAutoPauseOpen(!autoPauseOpen)}
              >
                ⏱
              </button>
              {autoPauseOpen && (
                <div className="rts-autopause-popover" role="group" aria-label="Auto-pause rules">
                  {(Object.keys(CATEGORIES) as MessageCategory[]).map((c) => (
                    <button
                      key={c}
                      type="button"
                      aria-label={`Slow time for ${CATEGORIES[c].short}`}
                      aria-pressed={filter[c]}
                      className={flashes.includes(c) ? 'message-flash' : ''}
                      title={`${CATEGORIES[c].short} — ${filter[c] ? 'disable' : 'enable'} slowing time`}
                      onClick={() => state().toggleMessageFilter(c)}
                    >
                      <Icon name={`messages/${c}`} size={13} />
                      <span>{CATEGORIES[c].short}</span>
                    </button>
                  ))}
                  <button
                    type="button"
                    aria-label="Message Override"
                    aria-pressed={override}
                    title="Override — keep accelerated time during alerts"
                    onClick={() => state().toggleMessageOverride()}
                  >
                    <Icon name="hud/override" size={13} />
                    <span>Override</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        <HoodsCommandBar sidebarFooter={sidebarFooter} />

        <nav className="rts-right-pod" aria-label="Syndicate books and system">
          <button
            type="button"
            className="week-quick-button"
            aria-pressed={organizerOpen && organizerTab === 'lieutenants'}
            title="Open Gang Organizer Book (O)"
            onClick={() => openWeekSection('lieutenants')}
          >
            <Icon name="tabs/lieutenants" size={13} />
            <span>Book [O]</span>
          </button>
          <button
            type="button"
            className="week-quick-button"
            aria-pressed={armoryOpen}
            title="Open HQ Armory, Garage, Guard Roster & Recruits (I)"
            onClick={() => (armoryOpen ? state().closeArmoryRoster() : state().openArmoryRoster())}
          >
            <Icon name="skills/firearms" size={13} />
            <span>
              Armory [I]
              {gang.recruitIds.length > 0 ? (
                <em className="rts-recruit-badge">{gang.recruitIds.length}</em>
              ) : null}
            </span>
          </button>
          <button
            type="button"
            className="week-quick-button"
            aria-pressed={businessOpen}
            title="Open Business Overview (B)"
            onClick={() => openWeekSection('businesses')}
          >
            <Icon name="orders/runBusiness" size={13} />
            <span>Businesses [B]</span>
          </button>
          <button
            type="button"
            className="week-quick-button"
            aria-pressed={organizerOpen && organizerTab === 'accountant'}
            title="Open Accountant & Finances"
            onClick={() => openWeekSection('accountant')}
          >
            <Icon name="tabs/accountant" size={13} />
            <span>Accountant</span>
          </button>
          <button
            type="button"
            className="week-quick-button"
            aria-pressed={organizerOpen && organizerTab === 'lawyer'}
            title="Open Lawyer & Court Cases"
            onClick={() => openWeekSection('lawyer')}
          >
            <Icon name="tabs/lawyer" size={13} />
            <span>Lawyer</span>
          </button>
          <button
            type="button"
            className="week-quick-button"
            aria-pressed={organizerOpen && organizerTab === 'diplomacy'}
            title="Open Diplomacy & Rival Syndicates"
            onClick={() => openWeekSection('diplomacy')}
          >
            <Icon name="tabs/diplomacy" size={13} />
            <span>Diplomacy</span>
          </button>
          <button
            type="button"
            className="week-quick-button"
            aria-pressed={organizerOpen && organizerTab === 'newspaper'}
            title="Open Newspaper"
            onClick={() => openWeekSection('newspaper')}
          >
            <Icon name="tabs/newspaper" size={13} />
            <span>Newspaper</span>
          </button>
          <MapAccess className="interface-map-search rts-find week-quick-button" label="⌕ Find [F]" />
          <button
            type="button"
            className="week-quick-button"
            aria-pressed={organizerOpen && organizerTab === 'options'}
            title="Open Game Options"
            onClick={() => openWeekSection('options')}
          >
            <span>⚙ Options</span>
          </button>
          <div className="rts-sys-mini">
            <button
              type="button"
              className="week-quick-button"
              title="How to Play (?)"
              onClick={() => state().setHelpOpen(true)}
            >
              ?
            </button>
            <button
              type="button"
              className="week-quick-button"
              title="Save and exit to Main Menu (Ctrl+Q)"
              onClick={() => state().setQuitPrompt(true)}
            >
              Exit
            </button>
          </div>
        </nav>
      </header>

      {!organizerOpen && !weekPlanOpen && (
        <>
          <div
            className={`rts-camera-pill${sheet ? ' sheet-open' : ''}`}
            aria-label="3D camera controls"
          >
            <CompassBadge
              flipped={flipped}
              onToggleFlip={() => {
                cameraApi.ref?.flipView();
                setFlipped(cameraApi.ref?.isFlipped() ?? !flipped);
              }}
            />
            <InterfaceButton
              label="Street View"
              icon="orders/explore"
              caption="Street"
              aria-pressed={view === 'street'}
              title="Street View (Page Up / Tab)"
              onClick={() => zoom('street')}
            />
            <InterfaceButton
              label="Rooftop View"
              glyph="▱"
              caption="Rooftop"
              aria-pressed={view === 'roof'}
              title="Rooftop View (Home / Tab)"
              onClick={() => zoom('roof')}
            />
            <InterfaceButton
              label="Automatic cutaway"
              icon="orders/setUpBusiness"
              caption="Cutaway"
              aria-pressed={autoCut}
              onClick={() => state().setAutoLowerRoofs(!autoCut)}
            />
            <InterfaceButton
              label={removed ? 'Restore buildings' : 'Remove buildings'}
              icon="orders/buyPremises"
              caption={removed ? 'Restore' : 'Remove'}
              aria-pressed={removed}
              title="Remove or restore buildings (Shift+B)"
              onClick={() => cameraApi.ref?.toggleBuildingsRemoved()}
            />
            <InterfaceButton
              label="Reverse view"
              glyph="↔"
              caption="Reverse"
              aria-pressed={flipped}
              title="Reverse view (Shift+F)"
              onClick={() => cameraApi.ref?.flipView()}
            />
          </div>
          {view === 'roof' && (
            <div className="rts-roof-overlays">
              {OVERLAYS.map((o) => (
                <InterfaceButton
                  key={o.id}
                  label={o.label}
                  icon={`overlays/${o.id}`}
                  caption={o.caption}
                  aria-pressed={overlays.includes(o.id)}
                  onClick={() => state().toggleOverlay(o.id)}
                />
              ))}
              <InterfaceButton
                label="Clear overlays"
                glyph="∅"
                caption="Clear"
                onClick={() => state().setOverlays([])}
              />
            </div>
          )}
          {!businessOpen && activeAlerts.length > 0 && (
            <aside
              className={`rts-live-alerts${sheet ? ' sheet-open' : ''}`}
              aria-label="Live event alerts"
            >
              {activeAlerts.map((m, idx) => {
                const ageMs =
                  Math.max(alertNow, nowStamp) - (alertSeenAt.current.get(m.id) ?? nowStamp);
                const fading = ageMs >= LIVE_ALERT_TTL_MS - 3000;
                return (
                  <div
                    key={m.id}
                    role="button"
                    tabIndex={0}
                    className={`rts-alert-toast${fading ? ' is-fading' : ''}`}
                    data-kind={m.alertKind ?? m.category}
                    title={
                      m.alertKind === 'diplomacy'
                        ? 'Click to open Diplomacy in the Organizer (Space)'
                        : 'Click to jump camera to incident (Space)'
                    }
                    onClick={() => {
                      if (state().focusAlert(m.id) && m.alertKind !== 'diplomacy') {
                        setView('street');
                        cameraApi.ref?.setZoom(VIEW_ZOOM.street);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        if (state().focusAlert(m.id) && m.alertKind !== 'diplomacy') {
                          setView('street');
                          cameraApi.ref?.setZoom(VIEW_ZOOM.street);
                        }
                      }
                    }}
                  >
                    <div className="rts-alert-toast-head">
                      <span className="rts-alert-kind">{alertHeading(m)}</span>
                      <time>{weekTime24(m.minute, !!w.options.continuousTime)}</time>
                      {idx === 0 && (
                        <kbd className="rts-alert-space" title="Press Space to jump to latest incident">
                          [Space]
                        </kbd>
                      )}
                      <button
                        type="button"
                        className="rts-alert-dismiss"
                        aria-label="Dismiss alert"
                        title="Dismiss alert"
                        onClick={(e) => {
                          e.stopPropagation();
                          state().dismissAlert(m.id);
                        }}
                      >
                        ×
                      </button>
                    </div>
                    <p className="rts-alert-toast-body">{m.text}</p>
                  </div>
                );
              })}
            </aside>
          )}
          <span className="rts-street-address" title={[place.street, place.district].filter(Boolean).join(' · ')}>
            <span className="rts-address-street">{place.street}</span>
            {place.district && <span className="rts-address-district"> · {place.district}</span>}
          </span>
        </>
      )}

      {!organizerOpen && (
        <div className="rts-bottom-dock">
          <div
            className={`rts-message-ticker${tickerCollapsed ? ' is-collapsed' : ''}`}
            aria-label="Messages"
          >
            {(Object.keys(CATEGORIES) as MessageCategory[]).map((c) => (
              <InterfaceButton
                key={c}
                label={CATEGORIES[c].name}
                icon={`messages/${c}`}
                caption={CATEGORIES[c].short}
                count={counts[c]}
                className={flashes.includes(c) ? 'message-flash' : ''}
                aria-pressed={messageBox === c}
                title={`${CATEGORIES[c].name} (${CATEGORIES[c].key}); right-click to view latest event`}
                onClick={() => {
                  setMessageBox(messageBox === c ? null : c);
                  setMessageId(null);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  eventView(w.messages.filter((m) => m.category === c).at(-1));
                }}
              />
            ))}
            {!tickerCollapsed && (
              <span className="rts-last-message" title={w.messages.at(-1)?.text}>
                {w.messages.at(-1)?.text ?? 'No new reports'}
              </span>
            )}
            <button
              type="button"
              className="rts-ticker-collapse"
              aria-label={tickerCollapsed ? 'Expand report line' : 'Collapse report line'}
              title={tickerCollapsed ? 'Show latest report text' : 'Collapse report text'}
              onClick={() => setTickerCollapsed(!tickerCollapsed)}
            >
              {tickerCollapsed ? '▸' : '◂'}
            </button>
          </div>
          <RtsBottomCommandBar />
        </div>
      )}

      <div className="week-windows">
        {taggedIds.map((id) => (
          <TaggedWindow key={id} id={id} />
        ))}
        {listsOpen && (
          <section
            id="person-lists-window"
            className="interface-window street-list"
            aria-label="Person lists"
          >
            <WindowHeading title="Person lists" onClose={() => setListsOpen(false)} />
            <div className="street-list-content">
              {(['watch', 'hit'] as PersonListKind[]).map((kind) => (
                <div className="street-list-group" key={kind}>
                  <div className="street-list-heading">
                    <b>{kind === 'watch' ? 'Watch list' : 'Hit list'}</b>
                    <span>{personListIds(w, gang.id, kind).length}</span>
                  </div>
                  {personListIds(w, gang.id, kind).map((id) => {
                    const p = w.people[id];
                    const pos =
                      p?.status === 'active' || p?.status === 'beaten'
                        ? personMapPosition(w, gang.id, p)
                        : null;
                    return (
                      p && (
                        <div key={id} className="person-list-entry">
                          <button
                            disabled={!pos}
                            onClick={() => {
                              state().selectPerson(id);
                              state().requestCamera(pos!);
                            }}
                          >
                            {p.name} <small>{p.status === 'active' ? '' : p.status}</small>
                          </button>
                          {kind === 'hit' && (
                            <button
                              disabled={p.status !== 'active' || !gang.teamIds.length}
                              title={`Prepare a Kill order against ${p.name}`}
                              onClick={() => {
                                const game = state();
                                game.setTab('lieutenants');
                                game.beginOrder('kill', gang.teamIds[0]);
                                game.updateJobCard({ personId: id });
                                game.setOrganizerOpen(true);
                                setListsOpen(false);
                              }}
                            >
                              Plan
                            </button>
                          )}
                          <button
                            aria-label={`Remove ${p.name} from ${kind} list`}
                            onClick={() =>
                              state().notify(
                                act((s) => togglePersonList(s.world, gang.id, id, kind)),
                              )
                            }
                          >
                            ×
                          </button>
                        </div>
                      )
                    );
                  })}
                  {!personListIds(w, gang.id, kind).length && (
                    <p className="street-list-summary">No people on this list.</p>
                  )}
                </div>
              ))}
              <p className="street-list-summary">
                The hit list records targets; give a Kill order separately.
              </p>
            </div>
          </section>
        )}
        <div className="week-tutorial">
          <TutorialPanel showOpening />
        </div>
        {rosterOpen && (
          <section
            id="street-roster-window"
            className="interface-window street-list"
            aria-label="Tagged characters"
          >
            <WindowHeading title="Deployed Roster" onClose={() => setRosterOpen(false)} />
            <div className="street-list-summary">On the streets · {roster.count}</div>
            <div className="street-list-content">
              {!roster.count && <p>Nobody deployed. The boss and indoor staff are not counted.</p>}
              {roster.groups.map((group) => (
                <div className="street-list-group" key={group.key}>
                  <div className="street-list-heading">
                    <b>{group.name}</b>
                    <div className="street-list-heading-actions">
                      <span>
                        {group.people.length}
                        {group.team ? ` of ${group.crewSize}` : ''} deployed
                      </span>
                      {group.team && (
                        <button
                          className="street-team-move"
                          title={`Order every deployed member of ${group.name} to move`}
                          onClick={() => moveCrew(group.people, group.name)}
                        >
                          Move crew
                        </button>
                      )}
                    </div>
                  </div>
                  {group.people.map((p) => {
                    const weapon = loadout?.get(p.id);
                    const order = currentOrder(p, w);
                    const role =
                      p.role === 'lieutenant'
                        ? 'Lieutenant'
                        : p.role === 'accountant'
                          ? 'Accountant'
                          : p.role === 'lawyer'
                            ? 'Lawyer'
                            : 'Hood';
                    return (
                      <button
                        key={p.id}
                        className={`street-list-person${group.team && p.id !== group.team.lieutenantId ? ' subordinate' : ''}`}
                        aria-pressed={taggedIds.includes(p.id)}
                        title={`${p.name} · ${role} · ${order} · ${weapon ? WEAPONS[weapon].name : 'Unarmed'}`}
                        onClick={() => watch(p)}
                      >
                        <Icon
                          name={
                            p.role === 'accountant'
                              ? 'roles/accountant'
                              : p.role === 'lawyer'
                                ? 'roles/lawyer'
                                : weapon
                                  ? `weapons/${weapon}`
                                  : 'skills/fists'
                          }
                          size={20}
                        />
                        <span>
                          <b>{rosterMode === 'people' ? p.name : order}</b>
                          <small>{rosterMode === 'people' ? role : p.name}</small>
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
            <footer className="interface-window-tabs">
              <button
                aria-pressed={rosterMode === 'people'}
                onClick={() => setRosterMode('people')}
              >
                People
              </button>
              <button
                aria-pressed={rosterMode === 'orders'}
                onClick={() => setRosterMode('orders')}
              >
                Orders
              </button>
            </footer>
          </section>
        )}
      </div>

      {sheet && !organizerOpen && <RightSheet />}
      {messageBox && (
        <section className="interface-window message-window" aria-label="Message Box">
          <WindowHeading
            title={CATEGORIES[messageBox].name}
            onClose={() => setMessageBox(null)}
          />
          <div className="message-paper" aria-live="polite">
            {message ? (
              <>
                <time>
                  {WEEK_DAYS[dayIndex(message.minute, !!w.options.continuousTime)]} ·{' '}
                  {weekTime(message.minute, !!w.options.continuousTime)}
                </time>
                <p>{message.text}</p>
              </>
            ) : (
              <p>Nothing to report.</p>
            )}
          </div>
          <footer className="message-navigation">
            <button
              aria-label="Most recent message"
              title="Most recent message"
              disabled={!message || messageIndex === 0}
              onClick={() => setMessageId(null)}
            >
              «
            </button>
            <button
              aria-label="Newer message"
              title="Newer message"
              disabled={!message || messageIndex === 0}
              onClick={() => setMessageId(messages[messageIndex - 1].id)}
            >
              ‹
            </button>
            <span>
              {messages.length ? messageIndex + 1 : 0} / {messages.length}
            </span>
            <button
              aria-label="Older message"
              title="Older message"
              disabled={!message || messageIndex === messages.length - 1}
              onClick={() => setMessageId(messages[messageIndex + 1].id)}
            >
              ›
            </button>
            <button
              aria-label="Earliest message"
              title="Earliest message"
              disabled={!message || messageIndex === messages.length - 1}
              onClick={() => setMessageId(messages.at(-1)!.id)}
            >
              »
            </button>
            <button
              disabled={
                !message || (!message.pos && message.personId == null && message.buildingId == null)
              }
              onClick={() => eventView(message)}
            >
              View event
            </button>
            {messageBox === 'police' && (
              <button
                onClick={() => {
                  openWeekSection('lawyer');
                  setMessageBox(null);
                }}
              >
                Investigations
              </button>
            )}
            <button
              disabled={!message}
              title="Remove this report from the message box"
              onClick={() => {
                if (message) {
                  w.messages = w.messages.filter((m) => m.id !== message.id);
                  state().bump();
                }
                setMessageId(null);
              }}
            >
              Clear
            </button>
          </footer>
        </section>
      )}
    </div>
  );
}
