import { MoneyRoll } from '../MoneyRoll';
import { MapAccess } from '../MapAccess';
import { JobCardPanel } from '../JobCardPanel';
import { specialistOwnerTab, useGame, type OrganizerTab } from '../../app/store';
import type { OverlayKind } from '../../render/scene';
import { ORDERS } from '../../sim/constants';
import { freeForDispatch, readyForPlanning } from '../../sim/orderStaffing';
import { gangAssets, territoryCount, gangManpower, money, dayIndex } from '../../sim/world';
import { WEEK_DAYS } from '../WeekClock';
import { closeLiveBook, openWeekSection } from '../weekQuickNavigation';
import { BusinessOverview } from '../BusinessOverview';
import { cameraApi } from '../CityView';
import { VIEW_ZOOM } from '../../render/viewModes';
import { Icon, Kicker, Rivets } from '../common';
import { AccountantTab } from './AccountantTab';
import { DiplomacyTab } from './DiplomacyTab';
import { LawyerTab } from './LawyerTab';
import { LieutenantStrip, LieutenantsTab } from './LieutenantsTab';
import { MapsTab } from './MapsTab';
import { LieutenantAreaControls } from './LieutenantAreaControls';
import { NewspaperTab } from './NewspaperTab';
import { OptionsTab } from './OptionsTab';
import { RightSheet } from './RightSheet';
import { TutorialPanel } from '../TutorialPanel';
import { SpecialistJobCard } from '../SpecialistJobCard';
import { SPECIALIST_JOB_NAMES } from '../../sim/specialistJobs';
import { buildingList } from '../../sim/entityLists';

const TABS: { id: OrganizerTab; label: string; key: string }[] = [
  { id: 'lieutenants', label: 'Lieutenants', key: 'F1' },
  { id: 'accountant', label: 'Accountant', key: 'F2' },
  { id: 'lawyer', label: 'Lawyer', key: 'F3' },
  { id: 'diplomacy', label: 'Diplomacy', key: 'F4' },
  { id: 'newspaper', label: 'Newspaper', key: 'F5' },
  { id: 'maps', label: 'City Maps', key: 'M' },
  { id: 'options', label: 'Game Options', key: 'F8' },
];

const MAP_OVERLAYS: { id: OverlayKind; label: string }[] = [
  { id: 'territory', label: 'Territory' },
  { id: 'lieutenant', label: "Lt's area" },
  { id: 'landValue', label: 'Land value' },
  { id: 'security', label: 'Security' },
  { id: 'hostility', label: 'Hostility' },
  { id: 'crime', label: 'Crime hot spots' },
  { id: 'events', label: 'Recent events' },
];

/**
 * The manual's Organizer hierarchy: all eight sections across the top,
 * lieutenant details and orders on the left, map/resources on the right.
 */
export function Organizer() {
  const jobCard = useGame(s => s.jobCard);
  const staff = useGame(s => s.specialistCard);
  const selectedTeamId = useGame(s => s.selectedTeamId);
  const sim = useGame((s) => s.sim);
  const tab = useGame((s) => s.organizerTab);
  const businessOpen = useGame(s=>s.businessOverviewOpen);
  const setTab = useGame((s) => s.setTab);
  const collapsed = useGame((s) => s.organizerCollapsed);
  const setCollapsed = useGame((s) => s.setOrganizerCollapsed);
  const pickMode = useGame((s) => s.pickMode);
  const overlays = useGame((s) => s.overlays);
  const toggleOverlay = useGame((s) => s.toggleOverlay);
  const requestCamera = useGame((s) => s.requestCamera);
  const planningView = useGame((s) => s.planningView);
  const weekPlanOpen = useGame((s) => s.weekPlanOpen);
  const setPlanningView = useGame((s) => s.setPlanningView);
  useGame((s) => s.version);

  if (!sim) return null;
  const w = sim.world;
  const gang = sim.playerGang;
  const live = w.phase === 'week';
  const closeLiveOrganizer = closeLiveBook;
  if (!live && businessOpen) return <BusinessOverview/>;

  const mapButtons = (
    <div className="brass flat map-buttons">
      <div className="instrument">
        <Rivets />
        <Kicker className="gold">Map</Kicker>
        {!live && <>
          <button className={`hud-btn${planningView === 'plan' ? ' on' : ''}`} onClick={() => setPlanningView('plan')} title="Street plan with building types and known holdings">
            <Icon name="tabs/maps" size={13} /> City plan
          </button>
          <button className={`hud-btn${planningView === 'city' ? ' on' : ''}`} onClick={() => setPlanningView('city')} title="The city itself">
            City
          </button>
        </>}
        {(live || planningView === 'city') && (
          <>
            <button aria-pressed={live ? weekPlanOpen : planningView === 'plan'} className={`hud-btn${live && weekPlanOpen ? ' on' : ''}`} onClick={() => { if (live) useGame.getState().setWeekPlanOpen(true); else setPlanningView('plan'); cameraApi.ref?.setZoom(VIEW_ZOOM.plan); }} title="Overhead City Plan (Insert)">
              Plan
            </button>
            <button className="hud-btn" onClick={() => { if (live) useGame.getState().setWeekPlanOpen(false); cameraApi.ref?.setZoom(VIEW_ZOOM.roof); }} title="Rooftop (Home)">
              Rooftop
            </button>
            <button className="hud-btn" onClick={() => { if (live) useGame.getState().setWeekPlanOpen(false); cameraApi.ref?.setZoom(VIEW_ZOOM.street); }} title="Street (Page Up)">
              Street
            </button>
            <button className="hud-btn" onClick={() => cameraApi.ref?.flipView()} title="Flip the view (Shift+F)">
              Flip
            </button>
            <button
              className="hud-btn"
              title="Centre on your headquarters"
              onClick={() => {
                const hq = buildingList(w).find((b) => b.ownerGangId === gang.id && b.isHQ);
                if (hq) requestCamera({ x: w.lots[hq.lotId].center.x, y: w.lots[hq.lotId].center.y });
              }}
            >
              ⌂ HQ
            </button>
          </>
        )}
        <span className="sep" />
        {MAP_OVERLAYS.map((o) => (
          <button key={o.id} aria-pressed={overlays.includes(o.id)} className={`hud-btn${overlays.includes(o.id) ? ' on' : ''}`} onClick={() => toggleOverlay(o.id)}>
            <Icon name={`overlays/${o.id}`} size={13} /> {o.label}
          </button>
        ))}
        <button className="hud-btn" title="Clear map overlays" onClick={()=>useGame.getState().setOverlays([])}>Clear</button>
      </div>
    </div>
  );

  if (collapsed) {
    const team = pickMode?.kind === 'lieutenantArea' ? w.teams[pickMode.teamId] : null;
    const lt = team ? w.people[team.lieutenantId] : null;
    const targetKind = jobCard ? ORDERS[jobCard.type].target : null;
    const selection = !jobCard ? '' : targetKind === 'area'
      ? `${jobCard.blockIds.length} block${jobCard.blockIds.length === 1 ? '' : 's'} · ${jobCard.buildingIds.length} individual site${jobCard.buildingIds.length === 1 ? '' : 's'} selected`
      : targetKind === 'building' ? `${jobCard.buildingIds.length} site selected`
      : targetKind === 'person' ? (jobCard.personId != null ? 'Person selected' : 'Choose a person')
      : targetKind === 'point' ? (jobCard.pos ? 'Position selected' : 'Choose a position')
      : 'No target needed';
    return (
      <>
        {staff ? <div className="brass flat order-target-bar" role="region" aria-label="Specialist map selection"><div className="instrument">
          <Kicker className="gold">{SPECIALIST_JOB_NAMES[staff.type]}</Kicker>
          <button className="btn" onClick={() => setCollapsed(false)}>Back to order</button>
          {live && <button className="btn" onClick={closeLiveOrganizer}>Close organizer</button>}
          <MapAccess label="Clipboard" />
          <button className="btn" onClick={() => { useGame.getState().selectSpecialistTarget(null); useGame.getState().clearPoliceArea(); }}>Clear selection</button>
        </div></div> : jobCard ? (
          <div className="brass flat order-target-bar" role="region" aria-label="Order map selection">
            <div className="instrument">
              <div><Kicker className="gold">{ORDERS[jobCard.type].name}</Kicker><span role="status">{selection}</span></div>
              <button className="btn" onClick={() => setCollapsed(false)}>Back to order</button>
              {live && <button className="btn" onClick={closeLiveOrganizer}>Close organizer</button>}
              <MapAccess label="Find by name" />
              <button className="btn" onClick={() => useGame.getState().updateJobCard({ buildingIds: [], blockIds: [], personId: null, pos: null })}>Clear selection</button>
            </div>
          </div>
        ) : planningView === 'plan' ? (
          <div className="brass flat plan-map-bar">
            <div className="instrument">
              <button className="btn" onClick={() => live ? closeLiveOrganizer() : setCollapsed(false)}>{live ? 'Close organizer' : 'Open journal'}</button>
              <MapAccess label="Find by name" />
              <LieutenantAreaControls />
            </div>
          </div>
        ) : <>
          <MapAccess className="btn map-access-floating" />
          <button className="journal-handle" onClick={() => setCollapsed(false)} title="Open the journal">
            <span>▲ Open the journal</span>
          </button>
        </>}
        {!jobCard && !staff && planningView === 'city' && <div className="brass flat map-card">
          <div className="instrument">
            <Rivets />
            <span className="kicker gold">Map</span>
            {team && lt
              ? <LieutenantAreaControls />
              : ' · click a site for its papers'}
          </div>
        </div>}
        {mapButtons}
      </>
    );
  }

  const boss = w.people[gang.bossId];
  const allCrewPeople = gang.teamIds
    .map((id) => w.teams[id])
    .filter(Boolean)
    .flatMap((t) => [w.people[t.lieutenantId], ...t.memberIds.map((mid) => w.people[mid])])
    .filter((p) => !!p && p.status !== 'dead');
  const totalCrewCount = allCrewPeople.length;
  const freeCrewCount = allCrewPeople.filter(
    (p) => readyForPlanning(w, p) && freeForDispatch(w, p),
  ).length;
  const readinessPct =
    totalCrewCount > 0 ? Math.round((freeCrewCount / totalCrewCount) * 100) : 0;
  const activeOrdersCount =
    Object.values(w.orders).filter(
      (o) =>
        o.gangId === gang.id &&
        (o.state === 'queued' ||
          o.state === 'travelling' ||
          o.state === 'executing' ||
          o.state === 'waiting'),
    ).length +
    Object.values(w.specialistJobs ?? {}).filter(
      (j) =>
        j.gangId === gang.id &&
        (j.state === 'queued' || j.state === 'travelling' || j.state === 'working'),
    ).length;
  const wages = Object.values(w.people)
    .filter((p) => p.gangId === gang.id && p.role !== 'boss' && p.status !== 'dead')
    .reduce((s, p) => s + p.pay, 0);
  const staffTab = staff ? specialistOwnerTab(staff.type) : null;
  const activeJobOnThisTab = !!jobCard && tab === 'lieutenants';
  const activeStaffOnThisTab = !!staff && tab === staffTab;
  const activeDraftOnThisTab = activeJobOnThisTab || activeStaffOnThisTab;
  const hasPausedDraft = !!(jobCard || staff) && !activeDraftOnThisTab;
  const draftOrderName = jobCard
    ? ORDERS[jobCard.type].name
    : staff
      ? SPECIALIST_JOB_NAMES[staff.type]
      : '';
  const withStrip = tab === 'lieutenants' && !activeJobOnThisTab;
  const compactBook = live;
  const bookMode = compactBook && activeDraftOnThisTab;

  return (
    <>
      <div className={`organizer-frame${live ? ' live-organizer' : ''}${bookMode ? ' job-book-mode' : ''}${compactBook ? ' compact-live-book' : ''}`}>
        {!compactBook && <div className="journal-tabs" role="tablist" aria-label="Organizer sections">
          {TABS.map((t) => (
            <button key={t.id} role="tab" tabIndex={(tab === 'graphs' ? 'accountant' : tab) === t.id ? 0 : -1} onKeyDown={e => {
              const i = TABS.findIndex(x => x.id === t.id);
              const next = e.key === "ArrowRight" ? (i + 1) % TABS.length : e.key === "ArrowLeft" ? (i + TABS.length - 1) % TABS.length : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : -1;
              if (next >= 0) { e.preventDefault(); setTab(TABS[next].id); (e.currentTarget.parentElement?.children[next] as HTMLElement)?.focus(); }
            }} aria-selected={tab === t.id} aria-controls="organizer-page" className={`jtab${tab === t.id ? ' on' : ''}`} onClick={() => setTab(t.id)} title={t.key}>
              <span className="key">{t.key}</span>
              <span className="label">
                <Icon name={`tabs/${t.id}`} size={14} /> {t.label}
              </span>
            </button>
          ))}
        </div>}
        <div className={`journal planning-journal${withStrip ? ' with-strip' : ''}`}>
          <div className="journal-heading">
            {compactBook ? <div className="book-heading-summary"><Kicker className="gold">Gang Organizer</Kicker><span>Cash <b><MoneyRoll value={gang.cash} /></b></span><span>Week {w.week} · {WEEK_DAYS[dayIndex(w.minute, !!w.options.continuousTime)]}</span></div> : <Kicker className="gold">Gang Organizer · Week {w.week}{live ? ' · Live' : ''}</Kicker>}
            <div className="journal-tools">
              <button className="journal-help" aria-label="Help" title="Help (?)" onClick={()=>useGame.getState().setHelpOpen(true)}>?</button>
              {!activeJobOnThisTab && <MapAccess />}
              {!activeDraftOnThisTab && (
                <button
                  className="btn sm"
                  title="Open HQ Armory, Garage, Guard Roster & Recruits (I)"
                  onClick={() => useGame.getState().openArmoryRoster()}
                >
                  Armory &amp; Roster [I]
                  {gang.recruitIds.length > 0 ? ` (${gang.recruitIds.length})` : ''}
                </button>
              )}
              {!activeDraftOnThisTab && <button className="btn sm" onClick={()=>openWeekSection('businesses')}>Businesses [B]</button>}
              {compactBook && <select className="book-section-select" aria-label="Organizer section" value={tab === 'graphs' ? 'accountant' : tab} onChange={e => setTab(e.target.value as typeof tab)}>
                {TABS.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>}
              <button className={`journal-fold${compactBook && !activeDraftOnThisTab ? ' book-return' : ''}`} onClick={() => live && !jobCard && !staff ? closeLiveOrganizer() : setCollapsed(true)} title={live && !jobCard && !staff ? 'Close the Organizer and return to the city' : 'Fold the journal away to see the whole city'}>
                {live && !jobCard && !staff ? (compactBook ? 'BACK TO THE CITY [ESC]' : '× Close Organizer') : activeJobOnThisTab ? '▼ Pick on map' : '▼ See the city'}
              </button>
            </div>
          </div>
          {hasPausedDraft && (
            <div
              className="draft-order-banner row between wrap"
              role="status"
              aria-label="Draft order in progress"
              style={{
                gap: 8,
                padding: '6px 12px',
                borderBottom: '1px solid var(--brass-line)',
                background: 'linear-gradient(180deg, rgba(184, 134, 42, 0.22), rgba(120, 82, 22, 0.14))',
                alignItems: 'center',
              }}
            >
              <span className="tiny">
                Draft order in progress: <b>{draftOrderName}</b>
              </span>
              <span className="row wrap" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn sm brass"
                  onClick={() => useGame.getState().resumeDraftOrder()}
                >
                  Resume Order
                </button>
                <button
                  type="button"
                  className="btn sm quiet"
                  onClick={() =>
                    jobCard
                      ? useGame.getState().cancelJobCard()
                      : useGame.getState().cancelSpecialistCard()
                  }
                >
                  Discard
                </button>
              </span>
            </div>
          )}
          {withStrip && <LieutenantStrip />}

          <div key={activeStaffOnThisTab && staff ? `staff-${staff.type}` : activeJobOnThisTab && jobCard ? `job-${jobCard.type}` : tab} id="organizer-page" className="paper page" role="tabpanel" aria-label={TABS.find(t => t.id === tab)?.label}>
            {activeStaffOnThisTab ? <SpecialistJobCard /> : activeJobOnThisTab ? <JobCardPanel /> : <>
              {withStrip && <label className="mobile-crew">Lieutenant <select aria-label="Crew" value={selectedTeamId ?? ''} onChange={e => useGame.getState().selectTeam(Number(e.target.value))}>
                {gang.teamIds.map(id => <option key={id} value={id}>{w.teams[id]?.name}</option>)}
              </select></label>}
              <details className="gang-summary">
                <summary><span>Cash <b><MoneyRoll value={gang.cash} /></b></span><span>Gang details</span></summary>
                <div className="gang-summary-body">
                  <b>{boss?.name ?? 'The Boss'}</b>
                  <span>Assets {money(gangAssets(w, gang))}</span>
                  <span>{territoryCount(w, gang.id)} blocks</span>
                  <span>{gangManpower(w, gang)} men · {money(wages)} weekly wages</span>
                </div>
              </details>

              <div className="page-body">
                <TutorialPanel />
                {tab === 'lieutenants' && <LieutenantsTab />}
                {(tab === 'accountant'||tab==='graphs') && <AccountantTab initialGraphs={tab==='graphs'}/>}
                {tab === 'lawyer' && <LawyerTab />}
                {tab === 'diplomacy' && <DiplomacyTab />}
                {tab === 'newspaper' && <NewspaperTab />}
                {tab === 'maps' && <MapsTab />}
                {tab === 'options' && <OptionsTab />}
              </div>

              <div className="page-foot">
                <div className="progress">
                  <div className="bar readiness-bar">
                    <i style={{ width: `${Math.min(100, readinessPct)}%` }} />
                  </div>
                  <span>
                    {activeOrdersCount === 0 ? (
                      <>
                        <b>No active orders</b> · {freeCrewCount}/{totalCrewCount} crew available
                      </>
                    ) : (
                      <>
                        <b>
                          {activeOrdersCount} active/queued{' '}
                          {activeOrdersCount === 1 ? 'order' : 'orders'}
                        </b>{' '}
                        · {freeCrewCount}/{totalCrewCount} crew free
                      </>
                    )}
                  </span>
                </div>
                <div className="brass flat">
                  <button className="hit-streets" onClick={closeLiveOrganizer} title="Close the Organizer and return to the city">
                    Back to the City
                  </button>
                </div>
              </div>
            </>}
          </div>
        </div>

        <RightSheet />
      </div>
      {mapButtons}
    </>
  );
}
