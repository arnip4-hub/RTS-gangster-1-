import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { selectableOrderSite, selectedOrderSites } from '../src/app/orderSelection';
import { useGame } from '../src/app/store';
import { defaultOptions, promote, rolloverOrders, siteAlreadyOrdered } from '../src/sim/api';
import { allBuildings, buildingsOfBlock, teamsOf } from '../src/sim/world';
import { buildingActions } from '../src/ui/buildingActions';
import { BuildingPanel } from '../src/ui/BuildingPanel';
import {
  dispatchCollectUnpaidDirect,
  getProtectionCollectionSummary,
} from '../src/ui/directBuildingOrder';
import { handleMapBox, handleMapHit } from '../src/ui/mapClick';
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
  it('hides Collect Protection in both buildingActions and Book selectableOrderSite once paid this week or refusing', () => {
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

    // Unpaid this week -> exposed in both 1-click buildingActions and Book selectableOrderSite
    expect(
      buildingActions(w, gang.id, shop.id, team.id).some((a) => a.type === 'collectProtection'),
    ).toBe(true);
    expect(selectableOrderSite(w, gang.id, collectDraft, shop)).toBe(true);

    // Paid this week -> blocked in both 1-click buildingActions and Book selectableOrderSite
    shop.protection.collectedWeek = w.week;
    expect(
      buildingActions(w, gang.id, shop.id, team.id).some((a) => a.type === 'collectProtection'),
    ).toBe(false);
    expect(selectableOrderSite(w, gang.id, collectDraft, shop)).toBe(false);

    // Refusing -> blocked from Collect Protection (Intimidate offered instead)
    delete shop.protection.collectedWeek;
    shop.protection.refusing = true;
    const refusingTypes = buildingActions(w, gang.id, shop.id, team.id).map((a) => a.type);
    expect(refusingTypes).not.toContain('collectProtection');
    expect(refusingTypes).toContain('intimidate');
    expect(selectableOrderSite(w, gang.id, collectDraft, shop)).toBe(false);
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

  it('prevents Book [O] -> Collect Protection from re-selecting already-ordered, already-paid, or refusing shops while preserving Edit Order and Repeat rollover', () => {
    const { w, gang } = setupLiveProtectionCity(849);
    // Ensure we have 2 crews
    if (gang.poolIds.length > 0) {
      promote(w, gang.id, gang.poolIds[0]!);
    }
    const [team1, team2] = teamsOf(w, gang);
    expect(team1).toBeDefined();
    expect(team2).toBeDefined();
    team1!.allocatedBlockIds = [];
    team2!.allocatedBlockIds = [];

    // Find a block with at least 3 trading commercial/industrial premises, plus a second block with 1 paid shop
    const multiBlock = w.blocks.find((blk) => {
      const candidates = buildingsOfBlock(w, blk).filter(
        (b) => b.cls !== 'empty' && b.cls !== 'municipal' && b.ownerGangId == null && b.state === 'trading',
      );
      return candidates.length >= 3;
    })!;
    expect(multiBlock).toBeDefined();
    const blockShops = buildingsOfBlock(w, multiBlock).filter(
      (b) => b.cls !== 'empty' && b.cls !== 'municipal' && b.ownerGangId == null && b.state === 'trading',
    );
    const [shopA, shopB, shopC] = blockShops;

    const paidBlock = w.blocks.find((blk) => {
      if (blk.id === multiBlock.id) return false;
      return buildingsOfBlock(w, blk).some(
        (b) => b.cls !== 'empty' && b.cls !== 'municipal' && b.ownerGangId == null && b.state === 'trading',
      );
    })!;
    const paidShop = buildingsOfBlock(w, paidBlock).find(
      (b) => b.cls !== 'empty' && b.cls !== 'municipal' && b.ownerGangId == null && b.state === 'trading',
    )!;

    for (const s of [shopA!, shopB!, shopC!, paidShop]) {
      s.knowledge[gang.id] = 3;
    }
    shopA!.protection = { gangId: gang.id, weekly: 80, base: 80, refusing: false, grievance: 0 };
    shopB!.protection = { gangId: gang.id, weekly: 90, base: 90, refusing: false, grievance: 0 };
    shopC!.protection = { gangId: gang.id, weekly: 100, base: 100, refusing: false, grievance: 0 };
    paidShop.protection = {
      gangId: gang.id,
      weekly: 115,
      base: 115,
      refusing: false,
      grievance: 0,
      collectedWeek: w.week,
    };

    // 1. Crew 1 opens Book -> Collect Protection and orders shops A and B with Repeat enabled
    useGame.getState().beginOrder('collectProtection', team1!.id);
    useGame.getState().updateJobOpts({ repeat: true });
    useGame.getState().toggleJobTargetBuilding(shopA!.id);
    useGame.getState().toggleJobTargetBuilding(shopB!.id);
    const commitRes = useGame.getState().commitJobCard();
    expect(commitRes?.ok).toBe(true);

    const crew1Order = w.orders[team1!.orderIds[0]!]!;
    expect(new Set(crew1Order.targetBuildingIds)).toEqual(new Set([shopA!.id, shopB!.id]));
    expect(siteAlreadyOrdered(w, gang.id, 'collectProtection', shopA!.id)).toBe(true);
    expect(siteAlreadyOrdered(w, gang.id, 'collectProtection', shopB!.id)).toBe(true);
    expect(siteAlreadyOrdered(w, gang.id, 'collectProtection', shopC!.id)).toBe(false);

    // 2. Crew 2 opens Book -> Collect Protection: A, B, and paidShop are NOT selectable
    useGame.getState().beginOrder('collectProtection', team2!.id);
    const card2 = () => useGame.getState().jobCard!;
    expect(selectableOrderSite(w, gang.id, card2(), shopA!)).toBe(false);
    expect(selectableOrderSite(w, gang.id, card2(), shopB!)).toBe(false);
    expect(selectableOrderSite(w, gang.id, card2(), paidShop)).toBe(false);
    expect(selectableOrderSite(w, gang.id, card2(), shopC!)).toBe(true);

    // Clicking A directly refuses with duplicate-order error
    useGame.getState().toggleJobTargetBuilding(shopA!.id);
    expect(selectedOrderSites(w, gang.id, card2())).toEqual([]);
    expect(useGame.getState().toast?.text).toBe(
      'A Collect Protection order already targets that business.',
    );

    // Clicking paidShop directly or clicking paidBlock refuses with paid error
    useGame.getState().toggleJobTargetBuilding(paidShop.id);
    expect(selectedOrderSites(w, gang.id, card2())).toEqual([]);
    expect(useGame.getState().toast?.text).toBe(
      'That business has already paid protection this week.',
    );

    handleMapHit(
      { buildingId: paidShop.id, blockId: paidBlock.id, personId: null, point: w.lots[paidShop.lotId].center },
      { site: false },
    );
    expect(selectedOrderSites(w, gang.id, card2())).toEqual([]);
    expect(useGame.getState().toast?.text).toBe(
      'Every protected business on that block has already paid, is refusing, or already has a crew assigned.',
    );

    handleMapBox([paidBlock.id]);
    expect(selectedOrderSites(w, gang.id, card2())).toEqual([]);

    // Box-selecting multiBlock selects ONLY remaining unassigned & unpaid shopC!
    handleMapBox([multiBlock.id]);
    expect(selectedOrderSites(w, gang.id, card2())).toEqual([shopC!.id]);

    // If shopC gets paid while Book is open, commitJobCard prunes it and rejects cleanly
    shopC!.protection!.collectedWeek = w.week;
    const staleCommit = useGame.getState().commitJobCard();
    expect(staleCommit?.ok).toBe(false);
    expect(useGame.getState().toast?.text).toBe(
      'Every selected business has already paid or already has a Collect Protection order.',
    );
    delete shopC!.protection!.collectedWeek;
    useGame.getState().cancelJobCard();

    // Once shopC is also ordered by Crew 2, clicking multiBlock for a new card reports all shops covered
    useGame.getState().beginOrder('collectProtection', team2!.id);
    useGame.getState().toggleJobTargetBuilding(shopC!.id);
    expect(useGame.getState().commitJobCard()?.ok).toBe(true);

    useGame.getState().beginOrder('collectProtection', team2!.id);
    useGame.getState().toggleJobTargetBlock(multiBlock.id);
    expect(selectedOrderSites(w, gang.id, useGame.getState().jobCard!)).toEqual([]);
    expect(useGame.getState().toast?.text).toBe(
      'Every protected business on that block has already paid, is refusing, or already has a crew assigned.',
    );
    useGame.getState().cancelJobCard();

    // 3. Editing Crew 1's queued order (`editingOrderId = crew1Order.id`) still recognizes its own unpaid stops A & B
    const editDraft = {
      type: 'collectProtection' as const,
      opts: crew1Order.opts,
      editingOrderId: crew1Order.id,
    };
    expect(selectableOrderSite(w, gang.id, editDraft, shopA!)).toBe(true);
    expect(selectableOrderSite(w, gang.id, editDraft, shopB!)).toBe(true);
    expect(selectableOrderSite(w, gang.id, editDraft, shopC!)).toBe(false);

    // 4. Weekly rollover re-queues Crew 1's finished Repeat route cleanly for next week
    shopA!.protection!.collectedWeek = w.week;
    shopB!.protection!.collectedWeek = w.week;
    crew1Order.state = 'done';
    crew1Order.cursor = 2;
    crew1Order.completedTargets = 2;
    w.week += 1;
    rolloverOrders(w);

    expect(crew1Order.state).toBe('queued');
    expect(crew1Order.cursor).toBe(0);
    expect(new Set(crew1Order.targetBuildingIds)).toEqual(new Set([shopA!.id, shopB!.id]));
  });
});
