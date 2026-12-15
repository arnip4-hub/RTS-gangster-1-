import { useEffect, useState } from 'react';
import { act, useGame } from '../../app/store';
import {
  assaultPrisoner,
  cancelOrder,
  demote,
  interrogatePrisoner,
  killMember,
  killPrisoner,
  moveToPool,
  outOfReach,
  payCaptiveRansom,
  releasePrisoner,
  repeatOrder,
  respondDiplomacyOffer,
  sackPerson,
} from '../../sim/api';
import { describeDiplomacyBlock } from '../../sim/ai/diplomacyWarfare';
import { safeHouseKnownToGang } from '../../sim/ai/hostageWarfare';
import { ORDERS, ORDER_GROUPS } from '../../sim/constants';
import { campaignMinute } from '../../sim/calendar';
import { demandRansom, pressureOfficial, pressureOwner, ransomQuote, refusedOwnerSites } from '../../sim/captivity';
import { peopleList } from '../../sim/entityLists';
import { freeForDispatch, readyForPlanning } from '../../sim/orderStaffing';
import { atOffice } from '../../sim/transport';
import type { ID, Order, Person, Team, WorldState } from '../../sim/types';
import { buildingName, money, placeName } from '../../sim/world';
import { buildingMapIntel } from '../../sim/mapIntel';
import { allocateGangWeapons } from '../../sim/weapons';
import { HoodWeaponSelector } from '../ArmoryRosterModal';
import { ConfirmDialog, Empty, Hint, Icon, Kicker, Pill, SkillList, Stamp } from '../common';
import { Portrait } from '../Portrait';
import { resourceDragProps, useResourceDrop } from '../resourceDrag';
import { Advisor } from './Advisor';
import { ABSENT, PayRoll, hours } from './RightSheet';
import { personWantedLabel } from '../policeCaseView';

export function formatEstMinutes(minutes: number): string {
  const m = Math.max(1, Math.round(minutes));
  if (m < 60) return `~${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem === 0 ? `~${h}h` : `~${h}h ${rem}m`;
}

export interface CrewReadinessSummary {
  headcount: number;
  readyCount: number;
  tabState: 'combat' | 'active' | 'idle' | 'incapacitated';
  locationLabel: string;
  locationTone: 'good' | 'warn' | 'bad';
  taskSummary: string;
}

export function summarizeCrewReadiness(w: WorldState, team: Team): CrewReadinessSummary {
  const lt = w.people[team.lieutenantId];
  const crew = [lt, ...team.memberIds.map((id) => w.people[id])].filter(
    (p): p is Person => !!p && p.status !== 'dead',
  );
  const headcount = crew.length;
  const readyMembers = crew.filter((p) => readyForPlanning(w, p) && freeForDispatch(w, p));
  const readyCount = readyMembers.length;
  const now = campaignMinute(w);
  const activeMembers = crew.filter((p) => p.status === 'active');
  const inCombat = activeMembers.some((p) => (p.underFireUntil ?? 0) > now);
  const inCar = activeMembers.some((p) => p.inVehicle);
  const onStreet = activeMembers.some((p) => !p.inVehicle && !atOffice(w, p));
  const ltIncapacitated = !lt || lt.status !== 'active';

  const liveOrders = team.orderIds
    .map((id) => w.orders[id])
    .filter(
      (o): o is Order =>
        !!o &&
        (o.state === 'queued' ||
          o.state === 'travelling' ||
          o.state === 'executing' ||
          o.state === 'waiting'),
    );
  const activeOrder =
    liveOrders.find(
      (o) => o.state === 'executing' || o.state === 'travelling' || o.state === 'waiting',
    ) ?? null;
  const queuedOrders = liveOrders.filter((o) => o.state === 'queued');
  const streetOrderMembers = activeMembers.filter((p) => p.streetOrder != null);

  const tabState: CrewReadinessSummary['tabState'] = inCombat
    ? 'combat'
    : ltIncapacitated
      ? 'incapacitated'
      : activeOrder != null || queuedOrders.length > 0 || streetOrderMembers.length > 0
        ? 'active'
        : 'idle';

  const locationLabel = inCombat
    ? 'COMBAT'
    : !activeMembers.length
      ? (ABSENT[lt?.status ?? ''] ?? 'UNAVAILABLE').toUpperCase()
      : inCar
        ? 'IN CAR'
        : onStreet
          ? 'ON STREET'
          : 'AT HQ';
  const locationTone: CrewReadinessSummary['locationTone'] = inCombat || !activeMembers.length
    ? 'bad'
    : inCar || onStreet
      ? 'warn'
      : 'good';

  let taskSummary: string;
  if (activeOrder) {
    const totalStops = activeOrder.targetBuildingIds.length;
    const remainingStops = Math.max(0, totalStops - activeOrder.cursor);
    const progress =
      totalStops > 1
        ? `${remainingStops}/${totalStops} stops`
        : activeOrder.state === 'travelling'
          ? 'en route'
          : activeOrder.state === 'waiting'
            ? 'waiting'
            : 'executing';
    const queuedSuffix = queuedOrders.length > 0 ? ` · +${queuedOrders.length} queued` : '';
    taskSummary = `Active: ${ORDERS[activeOrder.type].name} (${progress})${queuedSuffix}`;
  } else if (queuedOrders.length > 0) {
    const extra = queuedOrders.length - 1;
    taskSummary = `Active: ${ORDERS[queuedOrders[0]!.type].name} (queued)${extra > 0 ? ` · +${extra} queued` : ''}`;
  } else if (streetOrderMembers.length > 0) {
    const stLabel = streetOrderMembers[0]!.streetOrder!.type;
    taskSummary = `Active: Street ${stLabel} (${streetOrderMembers.length} active)`;
  } else {
    const absentCount = crew.length - activeMembers.length;
    const busyCount = activeMembers.length - readyCount;
    if (readyCount > 0) {
      const note =
        absentCount > 0
          ? ` · ${absentCount} unavailable`
          : busyCount > 0
            ? ` · ${busyCount} in transit`
            : '';
      taskSummary = `Idle · ${readyCount} ready for orders${note}`;
    } else if (absentCount > 0) {
      taskSummary = `Unavailable · ${absentCount} wounded/arrested`;
    } else {
      taskSummary = 'In transit · 0 ready for orders';
    }
  }

  return {
    headcount,
    readyCount,
    tabState,
    locationLabel,
    locationTone,
    taskSummary,
  };
}

type Mode = 'orders' | 'reports';

const GROUP_BLURB: Record<(typeof ORDER_GROUPS)[number]['id'], string> = {
  business: 'Collect protection, buy premises, run businesses',
  personnel: 'Recruit, patrol, guard, explore',
  minor: 'Extort, intimidate, raid, kidnap',
  violent: 'Assault, smash up, arson, bombing',
};

/** What an order is aimed at, by name: the place itself where it has one or
 * two, and how many more besides (the journal used to say only "block 3,4"). */
function describeTargets(o: Order, w: WorldState): string {
  if (o.targetPersonId != null) return w.people[o.targetPersonId]?.name ?? 'somebody';
  const sites = o.targetBuildingIds.map((id) => w.buildings[id]).filter(Boolean);
  if (sites.length === 1) return placeName(w, sites[0]);
  if (sites.length > 1) {
    const kinds = [...new Set(sites.map((b) => buildingName(w, b.id)))];
    const named = kinds.slice(0, 2).join(', ');
    return `${sites.length} sites: ${named}${kinds.length > 2 ? ` and ${kinds.length - 2} other kind${kinds.length - 2 === 1 ? '' : 's'}` : ''}`;
  }
  if (o.targetBlockIds.length === 1) {
    const b = w.blocks[o.targetBlockIds[0]];
    return b ? `block ${b.gx},${b.gy}` : 'a block';
  }
  if (o.targetBlockIds.length) return `${o.targetBlockIds.length} blocks`;
  return 'a place';
}

/** The weekly order card stays visible while work is underway, so show the
 * current stop there instead of making movement look like an idle journey. */
function liveOrderProgress(o: Order, w: WorldState): string {
  if (o.state === 'queued') return o.dispatchWaitReason ? `Queued · ${o.dispatchWaitReason}` : 'Queued · waiting to start';
  if (o.state === 'done') return `Complete · ${o.cursor} of ${o.targetBuildingIds.length} stops visited`;
  if (o.state === 'failed') return `Stopped${o.failReason ? ` · ${o.failReason}` : ''}`;
  const site = w.buildings[o.targetBuildingIds[o.cursor]];
  const stop = o.targetBuildingIds.length ? `stop ${Math.min(o.cursor + 1, o.targetBuildingIds.length)} of ${o.targetBuildingIds.length}` : '';
  const where = site ? `${placeName(w, site)}${stop ? ` · ${stop}` : ''}` : stop || 'the assigned location';
  if (o.state === 'travelling') return `On the way to ${where}`;
  if (o.state === 'executing') return `Working at ${where}`;
  if (o.state === 'waiting') return o.businessHold ? o.businessHold.label : `Waiting at ${where}`;
  return '';
}

/** Every site of an order with who holds it, as far as this gang knows: the tooltip of its journal line. */
function targetDetails(o: Order, w: WorldState, gangId: ID): string {
  const lines = o.targetBuildingIds.map((id) => w.buildings[id]).filter(Boolean).slice(0, 14).map((b) => {
    const intel = buildingMapIntel(b, gangId);
    const owner = b.ownerPersonId != null && intel.siteKnown ? w.people[b.ownerPersonId]?.name : undefined;
    const holder = intel.ownerGangId != null ? `owned by ${intel.ownerGangId === gangId ? 'you' : w.gangs[intel.ownerGangId]?.name}`
      : intel.protectionGangId != null ? `pays ${intel.protectionGangId === gangId ? 'you' : w.gangs[intel.protectionGangId]?.name}` : 'independent';
    return `${placeName(w, b)} · ${holder}${owner ? ` · ${owner}` : ''}`;
  });
  if (o.targetBuildingIds.length > 14) lines.push(`…and ${o.targetBuildingIds.length - 14} more`);
  return lines.length ? `${lines.join('\n')}\n\nClick to show on the map.` : 'Click to show on the map.';
}

/**
 * The original's This Week's Orders rolodex (manual pp.15, 41; Deep26 §3.10b):
 * every person given an order this week, what the order is and its target,
 * stepped with Previous/Next while the map highlights the order's area.
 */
function OrdersRolodex() {
  const sim = useGame((s) => s.sim);
  useGame((s) => s.version);
  const reviewOrderId = useGame((s) => s.reviewOrderId);
  const setReviewOrder = useGame((s) => s.setReviewOrder);
  const [index, setIndex] = useState(0);
  useEffect(() => () => setReviewOrder(null), [setReviewOrder]);
  if (!sim) return null;
  const w = sim.world, gang = sim.playerGang;
  const orders = gang.teamIds.flatMap(id => w.teams[id]?.orderIds ?? []).map(id => w.orders[id])
    .filter((o): o is Order => !!o && o.state === 'queued');
  if (!orders.length) return null;
  const at = Math.min(index, orders.length - 1), o = orders[at];
  const team = w.teams[o.teamId], who = o.assignedIds.length
    ? o.assignedIds.map(id => w.people[id]?.name).filter(Boolean).join(', ')
    : `${w.people[team?.lieutenantId ?? -1]?.name ?? 'A crew'}'s crew`;
  const show = (i: number) => { const next = (i + orders.length) % orders.length; setIndex(next); setReviewOrder(orders[next].id); };
  return (
    <div className="orders-rolodex" role="region" aria-label="This week's orders">
      <Kicker style={{ marginBottom: 4 }}>This week's orders · {at + 1} of {orders.length}</Kicker>
      <div className="row between" style={{ gap: 6 }}>
        <button className="btn sm" aria-label="Previous order" onClick={() => show(at - 1)}>‹</button>
        <button className={`btn sm${reviewOrderId === o.id ? ' on' : ''}`} style={{ flex: 1, textAlign: 'left' }}
          title="Show this order's area on the map" onClick={() => setReviewOrder(reviewOrderId === o.id ? null : o.id)}>
          <Icon name={`orders/${o.type}`} size={14} /> <b style={{ fontWeight: 500 }}>{who}</b> · {ORDERS[o.type].name} · {describeTargets(o, w)}
        </button>
        <button className="btn sm" aria-label="Next order" onClick={() => show(at + 1)}>›</button>
      </div>
    </div>
  );
}

/**
 * The Lieutenants Section, laid out as the original's manual describes it: the
 * Team Details Panel at the top of the page, the Reports Panel below it (which
 * becomes the Orders Panel), the Lieutenant Tabs down the edge of the journal
 * and the Right Panel and the map beside it.
 */
export function LieutenantsTab() {
  const sim = useGame((s) => s.sim)!;
  useEffect(() => { useGame.getState().recordTutorialVisit('lieutenantsViewed'); }, [sim]);
  const selectedTeamId = useGame((s) => s.selectedTeamId);
  const setSheet = useGame((s) => s.setSheet);
  const sheet = useGame((s) => s.sheet);
  const notify = useGame((s) => s.notify);
  const setCollapsed = useGame((s) => s.setOrganizerCollapsed);
  const pickMode = useGame((s) => s.pickMode);
  const beginOrder = useGame((s) => s.beginOrder);
  const updateJobCard = useGame((s) => s.updateJobCard);
  const reviewOrderId = useGame((s) => s.reviewOrderId);
  useGame((s) => s.version);

  const [mode, setMode] = useState<Mode>('orders');
  const [showSkills, setShowSkills] = useState(false);
  const [teamDetailsOpen, setTeamDetailsOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [confirm, setConfirm] = useState<{ text: string; go: () => void } | null>(null);

  const w = sim.world;
  const gang = sim.playerGang;
  const gangLoadout = allocateGangWeapons(w, gang.id);
  const teams = gang.teamIds.map((id) => w.teams[id]).filter(Boolean);
  // The selected team may have been disbanded or lost its lieutenant during
  // the week, so always fall back to one that still exists.
  const team = (selectedTeamId != null ? w.teams[selectedTeamId] : undefined) ?? teams[0];
  const [dropProps, dropOver] = useResourceDrop(team ? { kind: 'team', teamId: team.id } : null);
  // The map stops marking an order once the page moves on to another crew or to the reports.
  useEffect(() => () => useGame.getState().setReviewOrder(null), [team?.id, mode]);

  if (!team) {
    return (
      <div>
        <Advisor />
        <Hint>
          You have no lieutenants, so you cannot give a single order. Promote somebody from the pool, or take on a
          new lieutenant from the people willing to work.
        </Hint>
        <div className="team-buttons">
          <button className="btn brass" onClick={() => setSheet({ kind: 'hoods' })}>
            The pool · {gang.poolIds.length}
          </button>
          <button className="btn" onClick={() => setSheet({ kind: 'recruits' })}>
            Recruitment · {gang.recruitIds.length}
          </button>
        </div>
      </div>
    );
  }

  const lt = w.people[team.lieutenantId];
  const readiness = summarizeCrewReadiness(w, team);
  const members = team.memberIds.map((id) => w.people[id]).filter(Boolean);
  const guns = Object.entries(team.weapons).reduce((s, [id, n]) => s + (id === 'explosives' ? 0 : n), 0);
  const cars = Object.values(team.vehicles).reduce((s, n) => s + n, 0);
  const orders = team.orderIds.map((id) => w.orders[id]).filter(Boolean);

  const rename = (name: string) =>
    act((s) => {
      const t = s.world.teams[team.id];
      if (t) t.name = name.slice(0, 24);
    });

  /** Show an order's target on the map: its area is marked, the view goes to it, and a single site opens its panel. */
  const showOrder = (o: Order) => {
    const state = useGame.getState();
    if (reviewOrderId === o.id) { state.setReviewOrder(null); return; }
    state.setReviewOrder(o.id);
    const site = w.buildings[o.targetBuildingIds[0]];
    const person = o.targetPersonId != null ? w.people[o.targetPersonId] : null;
    if (site) {
      if (o.targetBuildingIds.length === 1 && buildingMapIntel(site, gang.id).siteKnown) state.selectBuilding(site.id);
      state.requestCamera({ ...w.lots[site.lotId].center });
    } else if (person) state.centreOnPerson(person.id);
    else if (o.targetPos) state.requestCamera({ ...o.targetPos });
    else if (o.targetBlockIds.length && w.blocks[o.targetBlockIds[0]]) state.requestCamera({ ...w.blocks[o.targetBlockIds[0]].center });
  };

  /** Re-open a confirmed order on a job card, as the original's Edit Order did. */
  const editOrder = (o: Order) => {
    beginOrder(o.type, o.teamId);
    updateJobCard({
      editingOrderId: o.id,
      buildingIds: o.targetBuildingIds.filter(id => !o.targetBlockIds.includes(w.buildings[id]?.blockId)),
      blockIds: [...o.targetBlockIds],
      personId: o.targetPersonId,
      pos: o.targetPos,
      // A preferred hood who has since left the crew could not be cleared on the card.
      opts: { ...o.opts, preferredHoodId: o.opts.preferredHoodId != null && w.teams[o.teamId]?.memberIds.includes(o.opts.preferredHoodId)
        ? o.opts.preferredHoodId : null },
    });
  };

  return (
    <div className="lieutenant-planning">
      {/* ------------------------------------------------ team details panel */}
      {lt && (
        <section className={`team-panel${dropOver ? ' drop-over' : ''}`} aria-label="Selected lieutenant" {...dropProps}>
          <input aria-label="Crew name" className="team-name" value={team.name} onChange={(e) => rename(e.target.value)} title="Click to rename the team" spellCheck={false} />
          <div className="team-head">
            <div className="avatar">
              <Portrait person={lt} gang={gang} size={64} />
            </div>
            <div style={{ minWidth: 0 }}>
              <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
                <h3 className={lt.pay < lt.payDemand ? 'unhappy' : ''}>{lt.name}</h3>
                <span className="crew-readiness-badges">
                  <Pill
                    kind={
                      readiness.readyCount === readiness.headcount && readiness.headcount > 0
                        ? 'good'
                        : readiness.readyCount > 0
                          ? 'warn'
                          : 'bad'
                    }
                  >
                    {readiness.readyCount}/{readiness.headcount} READY
                  </Pill>
                  <span className={`tag ${readiness.locationTone}`}>
                    {readiness.locationLabel}
                  </span>
                </span>
              </div>
              <div className="counters">
                <span title="The lieutenant leads this crew; the hoods serve under them">
                  <Icon name="groups/personnel" size={16} />
                  1 lieutenant + <b>{members.length}</b> {members.length === 1 ? 'hood' : 'hoods'}
                </span>
                <span title="Weapons in the team's possession">
                  <Icon name="skills/firearms" size={16} />
                  <b>{guns}</b> {guns === 1 ? 'weapon' : 'weapons'}
                </span>
                <span title="Vehicles at the team's disposal">
                  <Icon name="vehicles/coupe" size={16} />
                  <b>{cars}</b> {cars === 1 ? 'vehicle' : 'vehicles'}
                </span>
              </div>
              <div className="row wrap" style={{ gap: 6, marginTop: 8, alignItems: 'center' }}>
                <span className={`tag ${lt.loyalty > 60 ? 'good' : lt.loyalty > 30 ? 'warn' : 'bad'}`}>Loyalty {Math.round(lt.loyalty)}</span>
                <span className="tag">{personWantedLabel(w, lt)}</span>
                <HoodWeaponSelector person={lt} loadout={gangLoadout} compact />
                {lt.status !== 'active' && (
                  <span className="tag bad">
                    <Icon name={`status/${lt.status}`} size={12} /> {ABSENT[lt.status] ?? lt.status}
                  </span>
                )}
              </div>
            </div>
            <div className={`pay-lines${lt.pay < lt.payDemand ? ' unhappy' : ''}`}>
              <Kicker>Wants {money(lt.payDemand)}</Kicker>
              <b>{money(lt.pay)}</b>
              <Kicker>a week</Kicker>
            </div>
          </div>

          {payOpen && <PayRoll person={lt} onClose={() => setPayOpen(false)} />}

          <div className="team-buttons">
            <button className="btn" onClick={() => setConfirm({ text: `Sack ${lt.name}? The team goes back to the pool, and he goes back on the street with a grudge.`, go: () => notify(act((s) => sackPerson(s.world, gang.id, lt.id))!) })}>
              Sack
            </button>
            <button className="btn danger" disabled={!!outOfReach(lt)} title={outOfReach(lt) ? `${lt.name} is ${outOfReach(lt)}: nobody of yours can get at him there` : undefined}
              onClick={() => setConfirm({ text: `Have ${lt.name} killed? The police will not look into it, but your other lieutenants will want more money.`, go: () => notify(act((s) => killMember(s.world, gang.id, lt.id))!) })}>
              Kill
            </button>
            <button className="btn" title="Send the lieutenant and the team back to the pool" onClick={() => setConfirm({ text: `Demote ${lt.name}? His crew goes back to the pool, its orders are cancelled, and its weapons and cars go back to the cache.`, go: () => notify(act((s) => demote(s.world, gang.id, team.id))!) })}>
              Demote
            </button>
            <button aria-pressed={showSkills} className={`btn${showSkills ? ' on' : ''}`} onClick={() => { setShowSkills(!showSkills); setTeamDetailsOpen(true); }} title="Swap the paper between the team and the lieutenant's skills">
              {showSkills ? 'Team' : 'Skills'}
            </button>
            <button aria-expanded={payOpen} className={`btn${payOpen ? ' on' : ''}`} onClick={() => setPayOpen(!payOpen)}>
              Pay
            </button>
            <button
              className={`btn${pickMode?.kind === 'lieutenantArea' ? ' on' : ''}`}
              onClick={() => {
                const on = pickMode?.kind === 'lieutenantArea';
                useGame.getState().selectTeam(team.id);
                useGame.getState().toggleOverlay('lieutenant');
                setCollapsed(!on);
              }}
            >
              <Icon name="overlays/lieutenant" size={14} /> {pickMode?.kind === 'lieutenantArea' ? 'Done' : `Territory · ${team.allocatedBlockIds.length}`}
            </button>
          </div>

          <details className="team-roster" open={teamDetailsOpen} onToggle={e => setTeamDetailsOpen(e.currentTarget.open)}>
            <summary>{showSkills ? 'Lieutenant skills' : `Crew · ${members.length+1} people · view ${members.length} hood${members.length===1?'':'s'}`}{members.some(m => m.status !== 'active') && ' · members absent'}</summary>
          <div className={`paper-strip${showSkills ? ' skills-strip' : ''}`} tabIndex={0} role="region" aria-label={showSkills ? "Lieutenant skills" : "Team members"}>
            {showSkills ? (
              <>
                <Kicker style={{ marginBottom: 6 }}>{lt.name}'s skills</Kicker>
                <SkillList skills={lt.skills} columns={2} />
              </>
            ) : (
              <>
                <Kicker style={{ marginBottom: 4 }}>
                  {team.name} · {members.length} hood{members.length === 1 ? '' : 's'}
                </Kicker>
                {members.length === 0 ? (
                  <Empty>Nobody yet. Open the pool and send some hoods across.</Empty>
                ) : (
                  members.map((m) => {
                    const absent = ABSENT[m.status];
                    const job = orders.find((o) => o.opts.preferredHoodId === m.id || o.assignedIds.includes(m.id));
                    return (
                      <div
                        key={m.id}
                        className={`row-line${m.pay < m.payDemand ? ' unhappy' : ''}`}
                        {...resourceDragProps({ kind: 'hood', id: m.id })}
                        title="Click for his details; drag onto another lieutenant or the pool to move him"
                      >
                        <button className="nm" onClick={() => setSheet(sheet?.kind === 'person' && sheet.id === m.id ? null : { kind: 'person', id: m.id })}>{m.name}</button>
                        <span className="st">
                          {absent ? (
                            <>
                              <Icon name={`status/${m.status}`} size={13} /> {absent}
                            </>
                          ) : job ? (
                            ORDERS[job.type].name
                          ) : (
                            money(m.pay)
                          )}
                          {absent && (m.status === 'kidnapped' ? ' · tied to a chair' : m.status === 'arrested' || m.status === 'onTrial' ? ' · behind bars' : '')}
                        </span>
                        {!absent && <HoodWeaponSelector person={m} loadout={gangLoadout} compact />}
                        <button className="btn sm" onClick={() => notify(act((s) => moveToPool(s.world, gang.id, m.id))!)}>To pool</button>
                      </div>
                    );
                  })
                )}
              </>
            )}
          </div>
          </details>
        </section>
      )}

      {/* ------------------------------------------------ reports / orders panel */}
      <section className="list-box planning-orders" aria-label="Weekly orders and reports">
        <div className="lb-head">
          <div className="sub-tabs">
            <button aria-pressed={mode === 'orders'} className={mode === 'orders' ? 'on' : ''} onClick={() => setMode('orders')}>
              Orders
            </button>
            <button aria-pressed={mode === 'reports'} className={mode === 'reports' ? 'on' : ''} onClick={() => setMode('reports')}>
              Reports
              {peopleList(w).some((p) => p.gangId === gang.id && p.status === 'kidnapped')
                ? ' · Hostage!'
                : gang.prisonerIds.length > 0
                  ? ` · ${gang.prisonerIds.length}`
                  : ''}
            </button>
          </div>
          <span className="planning-time">{readiness.taskSummary}</span>
        </div>
        <div className="lb-body">
          {mode === 'orders' ? (
            <>
              <p className="order-instruction">Choose an order group, then an order and its map target.</p>
              <div className="planning-groups">
                {ORDER_GROUPS.map((g) => (
                  <button key={g.id} aria-pressed={sheet?.kind === 'orders' && sheet.group === g.id} className={`group-btn${sheet?.kind === 'orders' && sheet.group === g.id ? ' on' : ''}`} onClick={() => setSheet({ kind: 'orders', group: g.id })}>
                    <span className="gb-name">
                      <Icon name={`groups/${g.id}`} size={20} /> {g.name}
                    </span>
                    <span className="gb-description">{GROUP_BLURB[g.id]}</span>
                  </button>
                ))}
              </div>
              {orders.length === 0 && <p className="orders-empty">No orders for this crew yet.</p>}
              {orders.length > 0 && (
                <div className="queued-orders" tabIndex={0} role="region" aria-label="This week's orders">
                  <Kicker style={{ marginBottom: 4 }}>
                    Active &amp; queued orders · {orders.length} · {readiness.readyCount}/{readiness.headcount} ready
                  </Kicker>
                  {orders.map((o) => (
                    <div key={o.id} className="row between report-item">
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div>
                          <Icon name={`orders/${o.type}`} size={15} /> <b style={{ fontWeight: 500 }}>{ORDERS[o.type].name}</b> ·{' '}
                          <button className={`order-target-link${reviewOrderId === o.id ? ' on' : ''}`} aria-pressed={reviewOrderId === o.id}
                            title={targetDetails(o, w, gang.id)} onClick={() => showOrder(o)}>
                            {describeTargets(o, w)}
                          </button>
                          {o.type === 'recruit' && o.opts.recruitKind && ` · ${o.opts.recruitKind}s`}
                          {o.opts.manpower > 1 && ` · ${o.opts.manpower} men`}
                          {o.opts.repeat && ' · repeats'}
                          {o.opts.priority && ' · priority'}
                          {o.opts.wait && ' · waits'}
                          <span className="muted"> · {formatEstMinutes(o.estimatedMinutes)}</span>
                        </div>
                        {liveOrderProgress(o, w) && <div className="muted tiny" style={{ marginTop: 3 }}>{liveOrderProgress(o, w)}</div>}
                        {o.type === 'recruit' && o.results.length > 0 &&
                          <div className="muted tiny" style={{ marginTop: 2 }}>Last stop: {o.results[o.results.length - 1]}</div>}
                      </div>
                      <span className="row" style={{ gap: 4 }}>
                        <button className="btn sm" onClick={() => editOrder(o)} title="Open the job card again">
                          Edit
                        </button>
                        <button className="btn sm red-text order-cancel-x" aria-label={`Cancel ${ORDERS[o.type].name}`} onClick={() => notify(act((s) => cancelOrder(s.world, o.id))!)} title="Cancel this order">
                          ×
                        </button>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              <OrdersRolodex />
              <ReportsPanel teamId={team.id} />
            </>
          )}
        </div>
        <div className="lb-foot">
          <button title="Clipboard (C)" className={`btn sm${sheet?.kind === 'clipboard' ? ' on' : ''}`} onClick={() => setSheet(sheet?.kind === 'clipboard' ? null : { kind: 'clipboard' })}>
            Clipboard
          </button>
          <span style={{ flex: 1 }} />
          <button title="Hoods (H)" className={`btn sm${sheet?.kind === 'hoods' ? ' on' : ''}`} onClick={() => setSheet({ kind: 'hoods' })}>
            <Icon name="groups/personnel" size={13} /> Hoods · {gang.poolIds.length}
          </button>
          <button title="Weapons (W)" className={`btn sm${sheet?.kind === 'weapons' ? ' on' : ''}`} onClick={() => setSheet({ kind: 'weapons' })}>
            <Icon name="weapons/pistol" size={13} /> Weapons
          </button>
          <button title="Vehicles (V)" className={`btn sm${sheet?.kind === 'vehicles' ? ' on' : ''}`} onClick={() => setSheet({ kind: 'vehicles' })}>
            <Icon name="vehicles/coupe" size={13} /> Vehicles
          </button>
          <button className={`btn sm${sheet?.kind === 'recruits' ? ' on' : ''}`} onClick={() => setSheet({ kind: 'recruits' })}>
            <Icon name="orders/recruit" size={13} /> Recruitment · {gang.recruitIds.length}
          </button>
        </div>
      </section>

      <Advisor compact />

      {confirm && (
        <ConfirmDialog
          text={confirm.text}
          onYes={() => {
            confirm.go();
            setConfirm(null);
          }}
          onNo={() => setConfirm(null)}
        />
      )}
    </div>
  );
}

/** The Lieutenant Tabs down the left edge of the journal: one per team, eight at most. */
export function LieutenantStrip() {
  const sim = useGame((s) => s.sim)!;
  const selectedTeamId = useGame((s) => s.selectedTeamId);
  const selectTeam = useGame((s) => s.selectTeam);
  const setSheet = useGame((s) => s.setSheet);
  useGame((s) => s.version);
  const w = sim.world;
  const gang = sim.playerGang;
  const teams: (Team | undefined)[] = gang.teamIds.map((id) => w.teams[id]);
  const selected = (selectedTeamId != null ? w.teams[selectedTeamId] : undefined) ?? teams[0];

  const slots = [];
  for (let i = 0; i < 8; i++) {
    const t = teams[i];
    if (!t) {
      slots.push(
        <button key={`e${i}`} className="lt-tab empty" title="A free tab — promote a hood to fill it" onClick={() => setSheet({ kind: 'hoods' })}>
          {i + 1}
        </button>,
      );
      continue;
    }
    slots.push(<LieutenantTab key={t.id} team={t} index={i} selected={selected?.id === t.id} onSelect={() => selectTeam(t.id)} />);
  }
  return <div className="lt-strip">{slots}</div>;
}

/** One lieutenant's tab; hoods, weapons and vehicles dropped on it join that crew. */
function LieutenantTab({ team: t, index, selected, onSelect }: { team: Team; index: number; selected: boolean; onSelect: () => void }) {
  const sim = useGame((s) => s.sim)!;
  const [dropProps, dropOver] = useResourceDrop({ kind: 'team', teamId: t.id });
  const w = sim.world, gang = sim.playerGang;
  const lt = w.people[t.lieutenantId];
  const readiness = summarizeCrewReadiness(w, t);
  return (
    <button
      aria-pressed={selected}
      className={`lt-tab${selected ? ' on' : ''}${lt && lt.status !== 'active' ? ' absent' : ''}${dropOver ? ' drop-over' : ''}`}
      title={`${lt?.name ?? 'Vacant'} — ${t.name} · ${readiness.readyCount}/${readiness.headcount} ready · ${readiness.taskSummary}`}
      onClick={onSelect}
      {...dropProps}
    >
      {lt && <Portrait person={lt} gang={gang} size={58} />}
      <span className="num">{index + 1}</span>
      <i className={`lt-status-dot is-${readiness.tabState}`} aria-hidden="true" />
    </button>
  );
}

function ReportsPanel({ teamId }: { teamId: ID }) {
  const sim = useGame((s) => s.sim)!;
  const version = useGame((s) => s.version);
  useEffect(() => { useGame.getState().recordTutorialVisit('reportsViewed'); }, [sim, sim.world.week, version]);
  const notify = useGame((s) => s.notify);
  const centreOnPerson = useGame((s) => s.centreOnPerson);
  const selectBuilding = useGame((s) => s.selectBuilding);
  const requestCamera = useGame((s) => s.requestCamera);
  const beginOrder = useGame((s) => s.beginOrder);
  const updateJobCard = useGame((s) => s.updateJobCard);
  const w = sim.world;
  const gang = sim.playerGang;
  const nowMin = campaignMinute(w);

  const currentDone = w.options.continuousTime
    ? Object.values(w.orders).filter((o) => o.teamId === teamId && (o.state === 'done' || o.state === 'failed'))
    : [];
  const results = [
    ...currentDone,
    ...w.lastWeekOrders.filter((o) => o.teamId === teamId && !currentDone.some((c) => c.id === o.id)),
  ];
  const heldByRivals = peopleList(w).filter(
    (p) => p.gangId === gang.id && p.status === 'kidnapped' && p.captivity != null,
  );
  const prisoners = gang.prisonerIds.map((id) => w.people[id]).filter(Boolean);
  const deaths = w.weekLog;
  const seen = gang.knownPeople
    .map((id) => w.people[id])
    .filter((p) => p && p.status !== 'dead' && p.gangId != null && p.gangId !== gang.id)
    .slice(0, 12);

  return (
    <>
      <Kicker style={{ marginBottom: 4 }}>Last week's orders</Kicker>
      {results.length === 0 ? (
        <Empty>Nothing to report yet.</Empty>
      ) : (
        results.map((o) => (
          <div key={o.id} className="report-item" style={{ position: 'relative' }}>
            {o.state === 'done' && o.type === 'collectProtection' && <Stamp kind="paid" />}
            <div className="row between">
              <b>
                <Icon name={`orders/${o.type}`} size={14} /> {ORDERS[o.type].name}
              </b>
              <Pill kind={o.state === 'done' ? 'good' : 'bad'}>{o.state}</Pill>
            </div>
            {o.failReason && <div className="muted">{o.failReason}</div>}
            {o.results.map((r, i) => {
              const site = w.buildings[o.refusals?.find((x) => x.line === i)?.buildingId ?? -1];
              return site ? (
                <button
                  key={i}
                  className="report-refusal tiny"
                  title="Show on the map"
                  onClick={() => {
                    selectBuilding(site.id);
                    requestCamera({ x: w.lots[site.lotId].center.x, y: w.lots[site.lotId].center.y });
                  }}
                >
                  · {r}
                </button>
              ) : (
                <div key={i} className="tiny" style={{ marginTop: 2 }}>
                  · {r}
                </div>
              );
            })}
            {/* A Repeat order is already back on the books for this week. */}
            {w.orders[o.id]?.state === 'queued' ? (
              <div className="muted tiny" style={{ marginTop: 6 }}>Repeats this week.</div>
            ) : (
              <button className="btn sm" style={{ marginTop: 6 }} onClick={() => notify(act((s) => repeatOrder(s.world, s.playerGang.id, o))!)}>
                Repeat order
              </button>
            )}
          </div>
        ))
      )}

      {heldByRivals.length > 0 && (
        <>
          <Kicker style={{ margin: '12px 0 4px' }}>Missing / Held by Rivals</Kicker>
          {heldByRivals.map((p) => {
            const hold = p.captivity!;
            const ransomOffer = (w.diplomacyOffers ?? []).find(
              (o) =>
                o.kind === 'ransomDemand' &&
                o.toGangId === gang.id &&
                o.captivePersonId === p.id &&
                o.status === 'pending' &&
                nowMin < o.expiresAt,
            );
            const knownCaptorId = ransomOffer?.fromGangId ?? hold.knownCaptorGangId;
            const captorName = knownCaptorId != null ? w.gangs[knownCaptorId]?.name ?? 'Unknown abductors' : 'Unknown abductors';
            const knownSafeHouse =
              hold.stage === 'held' && safeHouseKnownToGang(w, gang.id, hold.officeId, p)
                ? w.buildings[hold.officeId]
                : undefined;
            const remainingMin = ransomOffer ? Math.max(0, ransomOffer.expiresAt - nowMin) : 0;
            return (
              <div key={p.id} className="report-item">
                <div className="row between wrap" style={{ gap: 6 }}>
                  <b>
                    {p.name} <span className="muted tiny">({p.role})</span>
                  </b>
                  <Pill kind="bad">
                    {hold.stage === 'transport' ? 'In transit' : `Held by ${captorName}`}
                  </Pill>
                </div>
                {ransomOffer && (
                  <div className="tiny" style={{ marginTop: 3 }}>
                    Ransom demanded: <b>{money(ransomOffer.cashDemand)}</b> ·{' '}
                    <b>{hours(remainingMin)} remaining</b>
                  </div>
                )}
                <div className="muted tiny" style={{ marginTop: 3 }}>
                  {knownSafeHouse
                    ? `Safe house: ${placeName(w, knownSafeHouse)} (${describeDiplomacyBlock(w, knownSafeHouse.blockId)})`
                    : 'Safe house unknown — scout rival turf or buy snitch intel'}
                </div>
                <div className="row wrap" style={{ gap: 4, marginTop: 5 }}>
                  {ransomOffer && (
                    <>
                      <button
                        className="btn sm"
                        disabled={gang.cash < ransomOffer.cashDemand}
                        title={
                          gang.cash < ransomOffer.cashDemand
                            ? `You need ${money(ransomOffer.cashDemand)} in cash.`
                            : undefined
                        }
                        onClick={() =>
                          notify(act((s) => payCaptiveRansom(s.world, gang.id, p.id))!)
                        }
                      >
                        Pay Ransom ({money(ransomOffer.cashDemand)})
                      </button>
                      <button
                        className="btn sm danger"
                        onClick={() =>
                          notify(
                            act((s) =>
                              respondDiplomacyOffer(s.world, gang.id, ransomOffer.id, false, s.rng),
                            )!,
                          )
                        }
                      >
                        Refuse
                      </button>
                    </>
                  )}
                  {knownSafeHouse && (
                    <>
                      <button
                        className="btn sm"
                        onClick={() => {
                          selectBuilding(knownSafeHouse.id);
                          requestCamera({
                            x: w.lots[knownSafeHouse.lotId].center.x,
                            y: w.lots[knownSafeHouse.lotId].center.y,
                          });
                        }}
                      >
                        Locate Safe House
                      </button>
                      <button
                        className="btn sm"
                        onClick={() => {
                          beginOrder('raid', teamId);
                          updateJobCard({ buildingIds: [knownSafeHouse.id] });
                        }}
                      >
                        Prepare Rescue Raid
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </>
      )}

      {prisoners.length > 0 && (
        <>
          <Kicker style={{ margin: '12px 0 4px' }}>Prisoners</Kicker>
          {prisoners.map((p) => (
            <div key={p.id} className="report-item">
              <div className="row between">
                <b>{p.name}</b>
                <span className="muted">{p.gangId == null ? 'Civilian' : `will talk: ${Math.round(p.interrogationValue)}%`}</span>
              </div>
              {p.familyOfId != null && <div className="muted tiny">{p.familyRelation} of {w.people[p.familyOfId]?.name ?? 'an official'}</div>}
              <div className="row wrap" style={{ gap: 4, marginTop: 4 }}>
                <button className="btn sm" disabled={p.gangId == null} onClick={() => notify(act((s) => interrogatePrisoner(s.world, s.rng, gang.id, p.id))!)}>
                  Interrogate
                </button>
                {p.captivity?.stage==='held' && <>
                  <button className="btn sm" onClick={() => notify(act(s => demandRansom(s.world,s.rng,gang.id,p.id,Math.ceil(ransomQuote(s.world,p)/2)))!)}>
                    Ask {money(Math.ceil(ransomQuote(w,p)/2))}
                  </button>
                  <button className="btn sm" onClick={() => notify(act(s => demandRansom(s.world,s.rng,gang.id,p.id,ransomQuote(s.world,p)))!)}>
                    Demand {money(ransomQuote(w,p))}
                  </button>
                  {p.familyOfId != null && w.people[p.familyOfId]?.role!=='owner' && <button className="btn sm" disabled={!!p.captivity.pressured}
                    onClick={() => notify(act(s => pressureOfficial(s.world,s.rng,gang.id,p.id))!)}>Pressure official</button>}
                  {p.familyOfId != null && w.people[p.familyOfId]?.role==='owner' && refusedOwnerSites(w,p.familyOfId,gang.id).length>0 &&
                    <button className="btn sm" disabled={!!p.captivity.pressured}
                      onClick={() => notify(act(s => pressureOwner(s.world,s.rng,gang.id,p.id))!)}>Pressure owner</button>}
                </>}
                <button className="btn sm" onClick={() => notify(act((s) => assaultPrisoner(s.world, s.rng, gang.id, p.id))!)}>
                  Assault
                </button>
                <button className="btn sm danger" onClick={() => notify(act((s) => killPrisoner(s.world, gang.id, p.id))!)}>
                  Execute
                </button>
                <button className="btn sm" onClick={() => notify(act((s) => releasePrisoner(s.world, gang.id, p.id))!)}>
                  Release
                </button>
              </div>
            </div>
          ))}
        </>
      )}

      <Kicker style={{ margin: '12px 0 4px' }}>Deaths & defections</Kicker>
      {deaths.length === 0 ? (
        <Empty>A quiet week.</Empty>
      ) : (
        <div className="scroll-list" style={{ maxHeight: 160 }}>
          {deaths.map((d, i) => (
            <div key={i} className="tiny" style={{ padding: '2px 0' }}>
              · {d}
            </div>
          ))}
        </div>
      )}

      <Kicker style={{ margin: '12px 0 4px' }}>Other gangs seen</Kicker>
      {seen.length === 0 ? (
        <Empty>You know nothing of your rivals' people. Explore, or buy from a snitch.</Empty>
      ) : (
        seen.map((p) => (
          <button key={p.id} className="list-row" onClick={() => centreOnPerson(p.id)}>
            <span className="name">{p.name}</span>
            <span className="muted">{w.gangs[p.gangId!]?.name}</span>
          </button>
        ))
      )}
    </>
  );
}
