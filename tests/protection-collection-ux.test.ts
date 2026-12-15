import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { selectableOrderSite } from '../src/app/orderSelection';
import { useGame } from '../src/app/store';
import { defaultOptions, promote } from '../src/sim/api';
import { allBuildings, teamsOf } from '../src/sim/world';
import { buildingActions } from '../src/ui/buildingActions';
import { BuildingPanel } from '../src/ui/BuildingPanel';
import {
  dispatchCollectUnpaidDirect,
  getProtectionCollectionSummary,
} from '../src/ui/directBuildingOrder';
import { RtsBottomCommandBar } from '../src/ui/RtsBottomCommandBar';

const initialStore = { ...useGame.getState() };

function renderLiveMarkup(element: ReturnType<typeof createElement>): string {
  Object.assign(useGame.getInitialState(), useGame.getState());
  return renderToStaticMarkup(element).replaceAll('&#x27;', "'");
}

afterEach(() => {
  Object.assign(useGame.getInitialState(), initialStore);
  useGame.setState(initialStore, true);
});

function setupLiveProtectionCity(seed = 845) {
  useGame.getState().startGame({
    ...defaultGameOptions(),
    citySize: 10,
    seed,
    startMoney: 50_000,
    startHoods: 6,
  });
  const sim = useGame.getState().sim!;
  const w = sim.world;
  const gang = sim.playerGang;
  w.orders = {};
  for (const t of Object.values(w.teams)) {
    t.orderIds = [];
    t.timeUsed = 0;
  }
  // Clear any random pre-existing player protection agreements for clean exact counts
  for (const b of allBuildings(w)) {
    if (b.protection?.gangId === gang.id) b.protection = null;
  }
  return { sim, w, gang };
}

describe('3D Protection Collection UX: Paid Badges, Stale Filter & 1-Click Unpaid Sweep', () => {
  it('hides Collect Protection in buildingActions once paid this week or refusing while keeping selectableOrderSite true for JobCard recurring routes', () => {
    const { w, gang } = setupLiveProtectionCity(846);
    const team = teamsOf(w, gang)[0]!;
    const shop = allBuildings(w).find(
      (b) => b.cls === 'commercial' && b.ownerGangId == null && b.state === 'trading',
    )!;
    shop.typeId = 'grocers';
    shop.knowledge[gang.id] = 3;
    shop.protection = {
      gangId: gang.id,
      weekly: 95,
      base: 95,
      refusing: false,
      grievance: 0,
    };

    const collectDraft = { type: 'collectProtection' as const, opts: defaultOptions() };

    // Unpaid this week -> exposed in both 1-click buildingActions and JobCard selectableOrderSite
    expect(
      buildingActions(w, gang.id, shop.id, team.id).some((a) => a.type === 'collectProtection'),
    ).toBe(true);
    expect(selectableOrderSite(w, gang.id, collectDraft, shop)).toBe(true);

    // Paid this week -> hidden from 1-click buildingActions, STILL selectable in JobCard for Repeat routes
    shop.protection.collectedWeek = w.week;
    expect(
      buildingActions(w, gang.id, shop.id, team.id).some((a) => a.type === 'collectProtection'),
    ).toBe(false);
    expect(selectableOrderSite(w, gang.id, collectDraft, shop)).toBe(true);

    // Refusing -> hidden from 1-click Collect Protection (Intimidate offered instead)
    delete shop.protection.collectedWeek;
    shop.protection.refusing = true;
    const refusingTypes = buildingActions(w, gang.id, shop.id, team.id).map((a) => a.type);
    expect(refusingTypes).not.toContain('collectProtection');
    expect(refusingTypes).toContain('intimidate');
  });

  it('renders Paid weekly badges in BuildingPanel and RtsBottomCommandBar when collectedWeek === w.week', () => {
    const { w, gang } = setupLiveProtectionCity(847);
    const shops = allBuildings(w).filter(
      (b) => b.cls === 'commercial' && b.ownerGangId == null && b.state === 'trading',
    );
    const paidShop = shops[0]!;
    const dueShop = shops[1]!;

    paidShop.knowledge[gang.id] = 3;
    paidShop.protection = {
      gangId: gang.id,
      weekly: 110,
      base: 110,
      refusing: false,
      grievance: 0,
      collectedWeek: w.week,
    };

    dueShop.knowledge[gang.id] = 3;
    dueShop.uncollectedWeeks = 2;
    dueShop.protection = {
      gangId: gang.id,
      weekly: 85,
      base: 85,
      refusing: false,
      grievance: 0,
    };

    useGame.getState().selectBuilding(paidShop.id);
    const panelPaidHtml = renderLiveMarkup(createElement(BuildingPanel));
    const barPaidHtml = renderLiveMarkup(createElement(RtsBottomCommandBar));

    expect(panelPaidHtml).toContain('Paid this week ✓');
    expect(barPaidHtml).toContain(`Paid WK ${w.week} ✓ ($110)`);
    // Still offers 1-click Collect Unpaid for the remaining due shop ($85)
    expect(barPaidHtml).toContain('Collect Unpaid (1 · $85)');

    useGame.getState().selectBuilding(dueShop.id);
    const panelDueHtml = renderLiveMarkup(createElement(BuildingPanel));
    const barDueHtml = renderLiveMarkup(createElement(RtsBottomCommandBar));
    expect(panelDueHtml).toContain('2 weeks uncollected — risks lapsing at 3 weeks');
    expect(barDueHtml).toContain('Due: $85 · 2w overdue!');
  });

  it('dispatches 1-click Collect Unpaid across only the 3 unpaid shops ($270), keeps organizerOpen false, and prevents double-dispatch', () => {
    const { w, gang } = setupLiveProtectionCity(848);
    // Promote a second crew so we can verify double-click protection even when another idle crew exists
    if (gang.poolIds.length > 0) {
      promote(w, gang.id, gang.poolIds[0]!);
    }

    const shops = allBuildings(w)
      .filter((b) => b.cls === 'commercial' && b.ownerGangId == null && b.state === 'trading')
      .slice(0, 4);
    expect(shops).toHaveLength(4);

    const [unpaidA, unpaidB, unpaidC, alreadyPaid] = shops;
    unpaidA!.protection = { gangId: gang.id, weekly: 80, base: 80, refusing: false, grievance: 0 };
    unpaidB!.protection = { gangId: gang.id, weekly: 90, base: 90, refusing: false, grievance: 0 };
    unpaidC!.protection = { gangId: gang.id, weekly: 100, base: 100, refusing: false, grievance: 0 };
    alreadyPaid!.protection = {
      gangId: gang.id,
      weekly: 120,
      base: 120,
      refusing: false,
      grievance: 0,
      collectedWeek: w.week,
    };

    // With no building selected, bottom command bar exposes 1-click `Collect Unpaid (3 · $270)`
    useGame.getState().selectBuilding(null);
    const beforeSummary = getProtectionCollectionSummary(w, gang.id, null);
    expect(beforeSummary.uncoveredUnpaidIds).toHaveLength(3);
    expect(beforeSummary.uncoveredTotalDue).toBe(270);
    expect(beforeSummary.inFlightCount).toBe(0);

    const barBeforeHtml = renderLiveMarkup(createElement(RtsBottomCommandBar));
    expect(barBeforeHtml).toContain('Collect Unpaid (3 · $270)');

    expect(dispatchCollectUnpaidDirect('all')).toBe(true);

    const stateAfter = useGame.getState();
    expect(stateAfter.organizerOpen).toBe(false);
    expect(stateAfter.toast?.text).toContain('Collect Protection -> 3 unpaid premises ($270)');

    const activeCollectOrders = Object.values(w.orders).filter(
      (o) => o.gangId === gang.id && o.type === 'collectProtection',
    );
    expect(activeCollectOrders).toHaveLength(1);
    expect(new Set(activeCollectOrders[0]!.targetBuildingIds)).toEqual(
      new Set([unpaidA!.id, unpaidB!.id, unpaidC!.id]),
    );
    expect(activeCollectOrders[0]!.targetBuildingIds).not.toContain(alreadyPaid!.id);

    // All 3 unpaid shops are now tracked as in-flight; clicking a second time does not double-dispatch
    const afterSummary = getProtectionCollectionSummary(w, gang.id, unpaidA!.id);
    expect(afterSummary.uncoveredUnpaidIds).toHaveLength(0);
    expect(afterSummary.inFlightCount).toBe(3);
    expect(afterSummary.selected?.status).toBe('enRoute');
    expect(
      buildingActions(w, gang.id, unpaidA!.id).some((a) => a.type === 'collectProtection'),
    ).toBe(false);

    expect(dispatchCollectUnpaidDirect('all')).toBe(false);
    expect(
      Object.values(w.orders).filter((o) => o.gangId === gang.id && o.type === 'collectProtection'),
    ).toHaveLength(1);

    useGame.getState().selectBuilding(null);
    const barAfterHtml = renderLiveMarkup(createElement(RtsBottomCommandBar));
    expect(barAfterHtml).toContain('Collecting (3 en route)');
  });
});
