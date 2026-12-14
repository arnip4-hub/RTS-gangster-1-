import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { useGame } from '../src/app/store';
import type { CityRenderer } from '../src/render/scene';
import { VIEW_ZOOM } from '../src/render/viewModes';
import { transferToGuardRoster } from '../src/sim/api';
import { isValidAreaTarget } from '../src/sim/execution';
import { allBuildings, buildingName, ownedBuildings } from '../src/sim/world';
import { ArmoryRosterModal } from '../src/ui/ArmoryRosterModal';
import { BuildingPanel } from '../src/ui/BuildingPanel';
import {
  buildBusinessLedgerRows,
  BusinessOverview,
  filterBusinessLedgerRows,
  pruneBusinessSelection,
  selectVisibleLieutenantKeys,
  selectVisibleUnauditedKeys,
} from '../src/ui/BusinessOverview';
import { cameraApi } from '../src/ui/CityView';
import { HelpSheet } from '../src/ui/HelpSheet';
import { LieutenantsTab } from '../src/ui/organizer/LieutenantsTab';
import { Organizer } from '../src/ui/organizer/Organizer';
import { RightSheet } from '../src/ui/organizer/RightSheet';
import { resetRecruitRosterMemory } from '../src/ui/RecruitRosterPanel';
import { handleGameKeyDown, resetCrewHotkeyState } from '../src/ui/useGameKeyboard';
import { WeekHud } from '../src/ui/WeekHud';

const initialStore = { ...useGame.getState() };

function renderMarkup(element: ReturnType<typeof createElement>): string {
  Object.assign(useGame.getInitialState(), useGame.getState());
  return renderToStaticMarkup(element)
    .replaceAll('&#x27;', "'")
    .replaceAll('&amp;', '&');
}

afterEach(() => {
  cameraApi.ref = null;
  cameraApi.hoverPoint = null;
  resetCrewHotkeyState();
  resetRecruitRosterMemory();
  Object.assign(useGame.getInitialState(), initialStore);
  useGame.setState(initialStore, true);
});

function startLiveCity(seed = 910) {
  useGame.getState().startGame({
    ...defaultGameOptions(),
    citySize: 10,
    seed,
    startMoney: 50_000,
    startHoods: 7,
  });
  const sim = useGame.getState().sim!;
  return { sim, w: sim.world, gang: sim.playerGang };
}

describe('10-item UX backlog fixes: hotkeys, filter-scoped selection, draft preservation & unified HQ/recruits', () => {
  it('aligns HelpSheet, Organizer & live hotkeys: B vs Shift+B, F vs Shift+F, F7 Failed messages, and Space zero-alert zoom safety', () => {
    const { w } = startLiveCity(911);
    w.messages = [];

    const helpHtml = renderMarkup(createElement(HelpSheet, { onClose: () => {} }));
    expect(helpHtml).toContain('B Businesses');
    expect(helpHtml).toContain('Shift+B Hide / Remove buildings');
    expect(helpHtml).toContain('F Find');
    expect(helpHtml).toContain('Shift+F Flip / Reverse camera');
    expect(helpHtml).toContain('F7 Failed');
    expect(helpHtml).toContain('Space jumps/cycles live alerts');
    expect(helpHtml).not.toContain('Space toggles Street');

    // Organizer Flip tooltip also documents Shift+F
    useGame.getState().setOrganizerOpen(true);
    const orgHtml = renderMarkup(createElement(Organizer));
    expect(orgHtml).toContain('title="Flip the view (Shift+F)"');
    useGame.getState().setOrganizerOpen(false);

    // WeekHud Reverse & Remove tooltips document Shift+F and Shift+B
    const hudHtml = renderMarkup(createElement(WeekHud));
    expect(hudHtml).toContain('Shift+B');
    expect(hudHtml).toContain('Shift+F');

    let currentZoom = VIEW_ZOOM.street;
    const setZoom = vi.fn((z: number) => {
      currentZoom = z;
    });
    const toggleBuildingsRemoved = vi.fn();
    const flipView = vi.fn();
    cameraApi.ref = {
      getZoom: () => currentZoom,
      setZoom,
      getTarget: () => ({ x: 120, y: 120 }),
      areBuildingsRemoved: () => false,
      isFlipped: () => false,
      toggleBuildingsRemoved,
      flipView,
      panBy: vi.fn(),
    } as unknown as CityRenderer;

    // F7 opens 'failed' message box instead of BusinessOverview
    expect(handleGameKeyDown({ key: 'F7' })).toBe(true);
    expect(useGame.getState().messageBox).toBe('failed');
    expect(useGame.getState().businessOverviewOpen).toBe(false);

    // Unshifted B opens/closes BusinessOverview; Shift+B toggles buildings removed
    expect(handleGameKeyDown({ key: 'b' })).toBe(true);
    expect(useGame.getState().businessOverviewOpen).toBe(true);
    expect(toggleBuildingsRemoved).not.toHaveBeenCalled();
    expect(handleGameKeyDown({ key: 'b' })).toBe(true);
    expect(useGame.getState().businessOverviewOpen).toBe(false);

    expect(handleGameKeyDown({ key: 'B', shiftKey: true })).toBe(true);
    expect(toggleBuildingsRemoved).toHaveBeenCalledTimes(1);
    expect(useGame.getState().businessOverviewOpen).toBe(false);

    // Unshifted F triggers Find without flipping camera; Shift+F flips camera in both live and planning views
    expect(handleGameKeyDown({ key: 'f' })).toBe(true);
    expect(flipView).not.toHaveBeenCalled();

    expect(handleGameKeyDown({ key: 'F', shiftKey: true })).toBe(true);
    expect(flipView).toHaveBeenCalledTimes(1);

    w.phase = 'planning';
    expect(handleGameKeyDown({ key: 'f' })).toBe(true);
    expect(flipView).toHaveBeenCalledTimes(1);
    expect(handleGameKeyDown({ key: 'F', shiftKey: true })).toBe(true);
    expect(flipView).toHaveBeenCalledTimes(2);
    w.phase = 'week';

    // Space with zero alerts never flips zoom from street to roof
    expect(handleGameKeyDown({ key: ' ' })).toBe(true);
    expect(currentZoom).toBe(VIEW_ZOOM.street);
    expect(setZoom).not.toHaveBeenCalledWith(VIEW_ZOOM.roof);
  });

  it('scopes BusinessOverview bulk selection strictly to visible filtered rows and prunes hidden selections on filter/search change', () => {
    const { w, gang } = startLiveCity(912);

    // Give the gang two auditable owned premises: Business A (Legal Cafe) and Business B (Illegal Speakeasy),
    // each with an active manager so both are auditable.
    const candidates = allBuildings(w).filter(
      (b) => b.ownerGangId == null && b.cls !== 'empty' && b.state !== 'destroyed',
    );
    const bizA = candidates[0]!;
    const bizB = candidates[1]!;
    const [mgrAId, mgrBId] = gang.poolIds.slice(0, 2);
    gang.poolIds = gang.poolIds.slice(2);

    bizA.ownerGangId = gang.id;
    bizA.typeId = 'cafe';
    bizA.cls = 'commercial';
    bizA.state = 'trading';
    bizA.managerId = mgrAId;
    w.people[mgrAId].buildingId = bizA.id;
    w.people[mgrAId].status = 'active';

    bizB.ownerGangId = gang.id;
    bizB.typeId = 'speakeasy';
    bizB.cls = 'illegal';
    bizB.state = 'trading';
    bizB.managerId = mgrBId;
    w.people[mgrBId].buildingId = bizB.id;
    w.people[mgrBId].status = 'active';

    const allRows = buildBusinessLedgerRows(w, gang.id);
    const keyA = `building:${bizA.id}`;
    const keyB = `building:${bizB.id}`;
    const ltKey = `person:${w.teams[gang.teamIds[0]].lieutenantId}`;
    const pending = new Set<string>();

    expect(allRows.find((r) => r.key === keyA)?.auditable).toBe(true);
    expect(allRows.find((r) => r.key === keyB)?.auditable).toBe(true);

    // Filter + search showing ONLY Business A (Cafe) while hiding Business B (Speakeasy) and Lieutenants
    const visibleCafeOnly = filterBusinessLedgerRows(allRows, w, gang.id, 'Owned Premises', 'Cafe');
    expect(visibleCafeOnly.map((r) => r.key)).toContain(keyA);
    expect(visibleCafeOnly.map((r) => r.key)).not.toContain(keyB);
    expect(visibleCafeOnly.map((r) => r.key)).not.toContain(ltKey);

    // Select All Unaudited on this filtered view selects ONLY Business A (never hidden Business B or Lieutenants!)
    const selectedFromCafeFilter = selectVisibleUnauditedKeys(visibleCafeOnly, pending, w.week);
    expect(selectedFromCafeFilter).toEqual([keyA]);
    expect(selectedFromCafeFilter).not.toContain(keyB);

    // Select Lieutenants while on Owned Premises selects 0 rows (since no lieutenant rows are visible)
    expect(selectVisibleLieutenantKeys(visibleCafeOnly, pending)).toEqual([]);

    // Switching filter to 'Illegal Rackets' prunes Business A immediately so hidden Business A cannot be mutated
    const visibleIllegalOnly = filterBusinessLedgerRows(allRows, w, gang.id, 'Illegal Rackets', '');
    expect(visibleIllegalOnly.map((r) => r.key)).toEqual([keyB]);
    expect(pruneBusinessSelection([keyA, keyB], visibleIllegalOnly, pending)).toEqual([keyB]);
    expect(pruneBusinessSelection([keyA], visibleIllegalOnly, pending)).toEqual([]);

    // SSR smoke check for BusinessOverview component
    useGame.setState({ businessOverviewOpen: true });
    const boHtml = renderMarkup(createElement(BusinessOverview));
    expect(boHtml).toContain('Business Overview');
    expect(boHtml).toContain('Audit Selected (0)');
  });

  it('preserves draft JobCard across Organizer tab switches, shows the Draft Order Banner, and clears only on cancelJobCard or commitJobCard', () => {
    const { w, gang } = startLiveCity(913);
    const teamId = gang.teamIds[0];
    const targetShop = allBuildings(w).find((b) =>
      isValidAreaTarget(w, gang.id, 'extort', b),
    )!;

    const s = useGame.getState();
    s.setOrganizerOpen(true);
    s.beginOrder('extort', teamId);
    s.updateJobCard({ buildingIds: [targetShop.id] });
    s.updateJobOpts({ manpower: 2 });

    expect(useGame.getState().jobCard?.buildingIds).toEqual([targetShop.id]);
    expect(useGame.getState().jobCard?.opts.manpower).toBe(2);

    // Switch to Accountant -> draft is preserved, and Organizer displays the Draft Order Banner
    useGame.getState().setTab('accountant');
    expect(useGame.getState().organizerTab).toBe('accountant');
    expect(useGame.getState().jobCard?.type).toBe('extort');
    expect(useGame.getState().jobCard?.buildingIds).toEqual([targetShop.id]);
    expect(useGame.getState().jobCard?.opts.manpower).toBe(2);

    const pausedHtml = renderMarkup(createElement(Organizer));
    expect(pausedHtml).toContain('Draft order in progress:');
    expect(pausedHtml).toContain('Extort');
    expect(pausedHtml).toContain('Resume Order');
    expect(pausedHtml).toContain('Discard');

    // Resume Order returns to Lieutenants tab with every target and option intact
    useGame.getState().resumeDraftOrder();
    expect(useGame.getState().organizerTab).toBe('lieutenants');
    expect(useGame.getState().jobCard?.buildingIds).toEqual([targetShop.id]);
    expect(useGame.getState().jobCard?.opts.manpower).toBe(2);
    expect(useGame.getState().pickMode).toEqual({ kind: 'order' });

    // commitJobCard issues the order and clears the draft
    const commitRes = useGame.getState().commitJobCard();
    expect(commitRes?.ok).toBe(true);
    expect(useGame.getState().jobCard).toBeNull();
    const lastOrderId = w.teams[teamId].orderIds.at(-1)!;
    expect(w.orders[lastOrderId].type).toBe('extort');
    expect(w.orders[lastOrderId].targetBuildingIds).toEqual([targetShop.id]);

    // A second draft preserved across tabs is cleared cleanly by cancelJobCard()
    useGame.getState().beginOrder('explore', teamId);
    useGame.getState().setTab('lawyer');
    expect(useGame.getState().jobCard?.type).toBe('explore');
    useGame.getState().cancelJobCard();
    expect(useGame.getState().jobCard).toBeNull();
  });

  it('remembers hqModalTab on default reopen, carries guardContextBuildingId into Guard Roster, unifies RecruitRosterPanel, and standardizes single Vehicles button', () => {
    const { w, gang } = startLiveCity(914);

    // 1. HQ Tab Memory: switching to 'garage', closing, and reopening with no tab arg restores 'garage'
    useGame.getState().openHqModal('garage');
    expect(useGame.getState().hqModalTab).toBe('garage');
    expect(useGame.getState().armoryRosterTab).toBe('garage');
    useGame.getState().closeHqModal();
    expect(useGame.getState().armoryRosterOpen).toBe(false);

    useGame.getState().openHqModal();
    expect(useGame.getState().armoryRosterOpen).toBe(true);
    expect(useGame.getState().armoryRosterTab).toBe('garage');
    useGame.getState().closeHqModal();

    // 2. Guard Building Context from BuildingPanel -> Guard Roster
    const extraBuilding = allBuildings(w)
      .filter((b) => b.ownerGangId == null && b.cls !== 'empty' && b.state !== 'destroyed')
      .sort((a, b) => b.id - a.id)[0]!;
    extraBuilding.ownerGangId = gang.id;
    extraBuilding.typeId = 'warehouse';
    extraBuilding.cls = 'industrial';
    extraBuilding.state = 'trading';

    expect(ownedBuildings(w, gang.id).length).toBeGreaterThanOrEqual(2);
    expect(transferToGuardRoster(w, gang.id, gang.poolIds[0]).ok).toBe(true);

    // Add one hood, one accountant, and one lawyer to recruitIds to verify unified role tabs
    const freePeople = Object.values(w.people).filter(
      (p) => p.gangId == null && p.status === 'active',
    );
    const hoodRec = freePeople.find((p) => p.role === 'hood')!;
    const accRec = freePeople.find((p) => p.role === 'citizen')!;
    accRec.role = 'accountant';
    const lawRec = freePeople.find((p) => p.role === 'citizen' && p.id !== accRec.id)!;
    lawRec.role = 'lawyer';
    gang.recruitIds = [hoodRec.id, accRec.id, lawRec.id];

    useGame.getState().selectBuilding(extraBuilding.id);
    const panelHtml = renderMarkup(createElement(BuildingPanel, { id: extraBuilding.id }));
    expect(panelHtml).toContain('Guard Roster…');

    useGame.getState().openHqModal('guards', extraBuilding.id);
    expect(useGame.getState().guardContextBuildingId).toBe(extraBuilding.id);

    const guardsModalHtml = renderMarkup(createElement(ArmoryRosterModal));
    expect(guardsModalHtml).toContain(
      `Assigning guards for: <b>${buildingName(w, extraBuilding.id)}</b> (0/4)`,
    );
    expect(guardsModalHtml).toContain(`value="${extraBuilding.id}" selected=""`);

    // 3. Unified RecruitRosterPanel in BOTH HQ Armory Recruits tab AND Organizer RightSheet
    useGame.getState().openHqModal('recruits', extraBuilding.id);
    const hqRecruitsHtml = renderMarkup(createElement(ArmoryRosterModal));

    useGame.getState().closeHqModal();
    useGame.setState({ organizerOpen: true, sheet: { kind: 'recruits' } });
    const sheetRecruitsHtml = renderMarkup(createElement(RightSheet));

    for (const html of [hqRecruitsHtml, sheetRecruitsHtml]) {
      expect(html).toContain('Hoods · 1');
      expect(html).toContain('Accountants · 1');
      expect(html).toContain('Lawyers · 1');
      expect(html).toContain('aria-label="Search recruits"');
      expect(html).toContain('Default');
      expect(html).toContain('Best Combat');
      expect(html).toContain('Lowest Overall');
      expect(html).toContain('Hire to Guard Roster');
    }
    expect(hqRecruitsHtml).toContain(`Hire & Station at ${buildingName(w, extraBuilding.id)}`);

    // 4. Single standardized `Vehicles` button/title without duplicate `Cars` button
    const ltHtml = renderMarkup(createElement(LieutenantsTab));
    const vehiclesBtnMatches = ltHtml.match(/title="Vehicles \(V\)"/g) ?? [];
    expect(vehiclesBtnMatches).toHaveLength(1);
    expect(ltHtml).not.toMatch(/>\s*Cars\s*</);

    useGame.setState({ sheet: { kind: 'vehicles' } });
    const vehiclesSheetHtml = renderMarkup(createElement(RightSheet));
    expect(vehiclesSheetHtml).toContain('<h4>Vehicles</h4>');
    expect(vehiclesSheetHtml).not.toContain('Motor Cars');
    expect(hqRecruitsHtml).toContain('>Vehicles<');
    expect(hqRecruitsHtml).not.toContain('>HQ Garage<');
  });
});
