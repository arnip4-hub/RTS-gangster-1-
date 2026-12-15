import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { useGame } from '../src/app/store';
import type { CityRenderer } from '../src/render/scene';
import { VIEW_ZOOM } from '../src/render/viewModes';
import { ORDERS } from '../src/sim/constants';
import { promoteToLieutenant } from '../src/sim/execution';
import { hireRecruit } from '../src/sim/api';
import { atOffice } from '../src/sim/transport';
import { buildingDoor, buildingName, dist } from '../src/sim/world';
import { buildingActions } from '../src/ui/buildingActions';
import { cameraApi } from '../src/ui/CityView';
import { dispatchBuildingOrderDirect } from '../src/ui/directBuildingOrder';
import { compactCrewTabLabel, crewTabStatus, selectCrewTab } from '../src/ui/HoodsCommandBar';
import { handleMapHit } from '../src/ui/mapClick';
import {
  getMinimapZoom,
  minimapCanvasToWorld,
  minimapWorldToCanvas,
  orderMoveFromMinimapRightClick,
  panCameraFromMinimapPoint,
  setMinimapZoom,
  toggleMinimapZoom,
} from '../src/ui/Minimap';
import { prepareBuildingOrder } from '../src/ui/prepareBuildingOrder';
import { RtsBottomCommandBar } from '../src/ui/RtsBottomCommandBar';
import { handleGameKeyDown, resetCrewHotkeyState } from '../src/ui/useGameKeyboard';
import { WeekHud } from '../src/ui/WeekHud';

const initialStore = { ...useGame.getState() };

function renderLiveMarkup(element: ReturnType<typeof createElement>): string {
  Object.assign(useGame.getInitialState(), useGame.getState());
  return renderToStaticMarkup(element).replaceAll('&#x27;', "'");
}

afterEach(() => {
  cameraApi.ref = null;
  cameraApi.hoverPoint = null;
  setMinimapZoom(1);
  resetCrewHotkeyState();
  Object.assign(useGame.getInitialState(), initialStore);
  useGame.setState(initialStore, true);
});

function startLiveCity(seed = 808) {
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
  return { sim, w, gang };
}

describe('Canonical ORDERS-aligned naming in buildingActions', () => {
  it('returns canonical ORDERS names (Extort, Collect Protection, Adjust Protection, Intimidate, Explore, Run Business, Donate to Charity, Smash Up) instead of legacy synonyms', () => {
    const { w, gang } = startLiveCity(811);
    const team = w.teams[gang.teamIds[0]];
    team.vehicles.coupe = 1;
    team.weapons.tommy = 2;

    // 1. Independent scouted commercial shop with known proprietor
    const shop = Object.values(w.buildings).find(
      (b) => b.cls === 'commercial' && b.ownerGangId == null && b.state === 'trading',
    )!;
    shop.typeId = 'grocers';
    shop.knowledge[gang.id] = 3;
    const citizen = Object.values(w.people).find(
      (p) => p.role === 'citizen' && p.status === 'active' && p.gangId == null,
    )!;
    shop.ownerPersonId = citizen.id;

    const shopActions = buildingActions(w, gang.id, shop.id, team.id);
    const shopLabels = shopActions.map((a) => a.label);
    expect(shopLabels).toContain(ORDERS.extort.name); // 'Extort'
    expect(shopLabels).not.toContain('Demand protection');
    expect(shopLabels).toContain(ORDERS.explore.name); // 'Explore'
    expect(shopLabels).not.toContain('Investigate site');
    expect(shopLabels).toContain(ORDERS.patrol.name); // 'Patrol'
    expect(shopLabels).toContain(ORDERS.raid.name); // 'Raid'
    expect(shopLabels).toContain(ORDERS.driveBy.name); // 'Drive-By Shooting'
    expect(shopLabels).toContain(ORDERS.smashUp.name); // 'Smash Up'
    expect(shopLabels).toContain(ORDERS.torch.name); // 'Torch'
    expect(shopLabels).toContain(ORDERS.bomb.name); // 'Bomb'
    expect(shopLabels).toContain(ORDERS.ambush.name); // 'Ambush'
    expect(shopLabels).toContain('Bribe (Proprietor)');
    expect(shopLabels).toContain('Assault (Proprietor)');
    expect(shopLabels).toContain('Kidnap (Proprietor)');
    expect(shopLabels).toContain('Kill (Proprietor)');
    expect(shopLabels).toContain('Drive-By (Proprietor)');

    // 2. Protected shop -> Collect Protection & Adjust Protection when compliant; Intimidate when refusing
    shop.protection = { gangId: gang.id, weekly: 95, base: 95, refusing: false, grievance: 0 };
    const compliantLabels = buildingActions(w, gang.id, shop.id, team.id).map((a) => a.label);
    expect(compliantLabels).toContain(ORDERS.collectProtection.name); // 'Collect Protection'
    expect(compliantLabels).not.toContain('Collect payment');
    expect(compliantLabels).toContain(ORDERS.adjustProtection.name); // 'Adjust Protection'
    expect(compliantLabels).not.toContain('Change payment');

    shop.protection.refusing = true;
    const refusingLabels = buildingActions(w, gang.id, shop.id, team.id).map((a) => a.label);
    expect(refusingLabels).not.toContain(ORDERS.collectProtection.name);
    expect(refusingLabels).toContain(ORDERS.adjustProtection.name);
    expect(refusingLabels).toContain(ORDERS.intimidate.name); // 'Intimidate'
    expect(refusingLabels).not.toContain('Intimidate refuser');

    // 3. Owned warehouse -> Run Business, Export Goods, Guard Business
    shop.protection = null;
    shop.ownerGangId = gang.id;
    shop.typeId = 'warehouse';
    shop.cls = 'industrial';
    const ownedLabels = buildingActions(w, gang.id, shop.id, team.id).map((a) => a.label);
    expect(ownedLabels).toContain(ORDERS.runBusiness.name); // 'Run Business'
    expect(ownedLabels).not.toContain('Assign manager');
    expect(ownedLabels).toContain(ORDERS.export.name); // 'Export Goods'
    expect(ownedLabels).toContain(ORDERS.guardBusiness.name); // 'Guard Business'

    // 4. Charity & Recruitment haunt -> Donate to Charity, Recruit (Hoods)
    const charity = Object.values(w.buildings).find((b) => b.id !== shop.id && !b.isHQ)!;
    charity.typeId = 'church';
    charity.cls = 'charity';
    charity.state = 'trading';
    charity.ownerGangId = null;
    charity.knowledge[gang.id] = 3;
    const charityLabels = buildingActions(w, gang.id, charity.id, team.id).map((a) => a.label);
    expect(charityLabels).toContain(ORDERS.donate.name); // 'Donate to Charity'
    expect(charityLabels).not.toContain('Make donation');

    charity.typeId = 'gym';
    charity.cls = 'commercial';
    const gymLabels = buildingActions(w, gang.id, charity.id, team.id).map((a) => a.label);
    expect(gymLabels).toContain('Recruit (Hoods)');
  });
});

describe('Crew Tabs, 1–8 indoor HQ selection & 1-click direct building dispatch', () => {
  it('selects indoor HQ crew members via key 1 or Crew Tab 1 and dispatches 1-click Extort without opening Organizer', () => {
    const { w, gang } = startLiveCity(822);
    const team1 = w.teams[gang.teamIds[0]];
    const hq = Object.values(w.buildings).find((b) => b.ownerGangId === gang.id && b.isHQ)!;
    const lt = w.people[team1.lieutenantId];

    // Confirm Crew 1 starts indoors at HQ
    expect(atOffice(w, lt)).toBe(true);
    expect(crewTabStatus(w, team1)).toEqual({ tag: 'IDLE', inCombat: false });

    // Select an independent commercial shop on the 3D street
    const shop = Object.values(w.buildings).find(
      (b) => b.cls === 'commercial' && b.ownerGangId == null && b.state === 'trading',
    )!;
    shop.typeId = 'cafe';
    shop.protection = null;
    shop.knowledge[gang.id] = 3;
    useGame.getState().selectBuilding(shop.id);

    // Pressing '1' selects Crew 1 AND populates selectedPersonIds with Crew 1's active indoor members
    // without losing selectedBuildingId or complaining "Nobody from that crew is out."
    expect(handleGameKeyDown({ key: '1' }, null, 1_000)).toBe(true);
    let state = useGame.getState();
    expect(state.selectedTeamId).toBe(team1.id);
    expect(state.selectedPersonIds).toEqual([team1.lieutenantId, ...team1.memberIds]);
    expect(state.selectedBuildingId).toBe(shop.id);
    expect(state.toast?.text ?? '').not.toContain('Nobody from that crew is out');

    // Double-pressing '1' within 400ms centers the 3D camera on the HQ doorway
    expect(handleGameKeyDown({ key: '1' }, null, 1_220)).toBe(true);
    expect(useGame.getState().cameraRequest).toEqual(buildingDoor(w, hq));

    // Clicking Crew Tab directly works identically, and HUD renders Crew Tabs + RtsBottomCommandBar without 8 empty portrait slots
    selectCrewTab(`team:${team1.id}`);
    const hudHtml = renderLiveMarkup(createElement(WeekHud));
    expect(hudHtml).toContain('[1]');
    expect(hudHtml).toContain(`<b>${compactCrewTabLabel(w, team1)}</b>`);
    expect(hudHtml).toContain(team1.name);
    expect(hudHtml).toContain('Pin Watch [T]');
    expect(hudHtml).not.toContain('hood-bar-empty');
    expect(hudHtml).not.toContain('<b>Recruit</b>');

    const cmdBarHtml = renderLiveMarkup(createElement(RtsBottomCommandBar));
    expect(cmdBarHtml).toContain('Extort');
    expect(cmdBarHtml).toContain('Plan…');

    // 1-click Extort dispatches Crew 1 immediately without opening Organizer!
    const extortAction = buildingActions(w, gang.id, shop.id, team1.id).find(
      (a) => a.type === 'extort',
    )!;
    expect(extortAction.label).toBe('Extort');
    const ordersBefore = team1.orderIds.length;
    expect(dispatchBuildingOrderDirect(shop.id, team1.id, extortAction)).toBe(true);

    state = useGame.getState();
    expect(state.organizerOpen).toBe(false);
    expect(team1.orderIds).toHaveLength(ordersBefore + 1);
    const createdOrder = w.orders[team1.orderIds[team1.orderIds.length - 1]];
    expect(createdOrder.type).toBe('extort');
    expect(createdOrder.targetBuildingIds).toEqual([shop.id]);
    expect(state.toast?.text).toBe(`${team1.name}: Extort -> ${buildingName(w, shop.id)}`);
    expect(crewTabStatus(w, team1).tag).toBe('EXTORT');

    // Clicking `Plan…` (`prepareBuildingOrder`) on another shop still opens Organizer Book pre-targeted
    const secondShop = Object.values(w.buildings).find(
      (b) => b.id !== shop.id && b.cls === 'commercial' && b.ownerGangId == null && b.state === 'trading',
    )!;
    secondShop.typeId = 'bakers';
    secondShop.protection = null;
    secondShop.knowledge[gang.id] = 3;
    useGame.getState().selectBuilding(secondShop.id);
    const exploreAction = buildingActions(w, gang.id, secondShop.id, team1.id).find(
      (a) => a.type === 'explore',
    )!;
    expect(prepareBuildingOrder(secondShop.id, team1.id, exploreAction)).toBe(true);
    expect(useGame.getState().organizerOpen).toBe(true);
    expect(useGame.getState().jobCard?.type).toBe('explore');
  });
});

describe('Hotkey safety: Space alert guard, F7 vs B separation & [T] Pin Watch', () => {
  it('never pops the camera out of street zoom into roof zoom when pressing Space twice with zero live alerts', () => {
    const { w, gang } = startLiveCity(833);
    w.messages = [];

    let currentZoom = VIEW_ZOOM.street;
    const setZoom = vi.fn((z: number) => {
      currentZoom = z;
    });
    cameraApi.ref = {
      getZoom: () => currentZoom,
      setZoom,
      getTarget: () => ({ x: 100, y: 100 }),
      areBuildingsRemoved: () => false,
      isFlipped: () => false,
      panBy: vi.fn(),
    } as unknown as CityRenderer;

    expect(handleGameKeyDown({ key: ' ' })).toBe(true);
    expect(handleGameKeyDown({ key: ' ' })).toBe(true);
    expect(currentZoom).toBe(VIEW_ZOOM.street);
    expect(setZoom).not.toHaveBeenCalledWith(VIEW_ZOOM.roof);

    // Tab cleanly toggles Street <-> Rooftop elevation instead
    expect(handleGameKeyDown({ key: 'Tab' })).toBe(true);
    expect(currentZoom).toBe(VIEW_ZOOM.roof);
    expect(handleGameKeyDown({ key: 'Tab' })).toBe(true);
    expect(currentZoom).toBe(VIEW_ZOOM.street);

    // F7 opens Failed messages instead of colliding with Businesses [B]
    expect(handleGameKeyDown({ key: 'F7' })).toBe(true);
    expect(useGame.getState().messageBox).toBe('failed');
    expect(useGame.getState().businessOverviewOpen).toBe(false);

    expect(handleGameKeyDown({ key: 'b' })).toBe(true);
    expect(useGame.getState().businessOverviewOpen).toBe(true);
    expect(handleGameKeyDown({ key: 'b' })).toBe(true);
    expect(useGame.getState().businessOverviewOpen).toBe(false);

    // Routine left-click on a street character focuses without spawning a TaggedWindow; [T] pins & unpins
    const hoodId = gang.poolIds[0];
    handleMapHit({
      blockId: 0,
      buildingId: null,
      personId: hoodId,
      point: w.people[hoodId].pos,
    });
    expect(useGame.getState().selectedPersonId).toBe(hoodId);
    expect(useGame.getState().taggedPersonIds).toEqual([]);

    expect(handleGameKeyDown({ key: 't' })).toBe(true);
    expect(useGame.getState().taggedPersonIds).toEqual([hoodId]);
    expect(handleGameKeyDown({ key: 't' })).toBe(true);
    expect(useGame.getState().taggedPersonIds).toEqual([]);
  });
});

describe('Tactical RTS Minimap: drag camera scrub, 1×/2× zoom toggle & right-click goTo move', () => {
  it('pans camera during drag, toggles 1×/2× radar zoom accurately, and issues a goTo street order on right-click', () => {
    const { w, gang } = startLiveCity(844);
    const vp1 = { width: 174, height: 162, zoom: 1 as const };

    // Left-dragging across the minimap updates cameraRequest continuously
    const stepA = panCameraFromMinimapPoint(30, 40, vp1)!;
    expect(stepA).not.toBeNull();
    expect(useGame.getState().cameraRequest).toEqual(stepA);

    const stepB = panCameraFromMinimapPoint(120, 115, vp1)!;
    expect(dist(stepA, stepB)).toBeGreaterThan(80);
    expect(useGame.getState().cameraRequest).toEqual(stepB);

    // 1× <-> 2× zoom toggle & round-trip coordinate accuracy
    expect(getMinimapZoom()).toBe(1);
    expect(toggleMinimapZoom()).toBe(2);
    expect(getMinimapZoom()).toBe(2);
    const vp2 = { width: 174, height: 162, zoom: 2 as const, centerSim: stepB };
    const samplePt = { x: stepB.x + 22, y: stepB.y - 18 };
    const cvPt = minimapWorldToCanvas(w, samplePt, vp2);
    const roundTrip = minimapCanvasToWorld(w, cvPt.x, cvPt.y, vp2);
    expect(roundTrip.x).toBeCloseTo(samplePt.x, 3);
    expect(roundTrip.y).toBeCloseTo(samplePt.y, 3);
    expect(toggleMinimapZoom()).toBe(1);

    // Right-clicking the minimap with a selected outdoor hood issues a live `goTo` street order
    const hood = w.people[gang.poolIds[0]];
    const hq = Object.values(w.buildings).find((b) => b.ownerGangId === gang.id && b.isHQ)!;
    hood.buildingId = null;
    hood.pos = { ...buildingDoor(w, hq) };
    useGame.getState().selectPeople([hood.id]);

    const moveDest = orderMoveFromMinimapRightClick(132, 124, vp1, { shiftKey: true });
    expect(moveDest).not.toBeNull();
    expect(hood.streetOrder?.type).toBe('goTo');
    expect(hood.streetOrder?.running).toBe(true);
    expect(hood.streetOrder?.pos).toEqual(moveDest);
    expect(dist(hood.pos, moveDest!)).toBeGreaterThan(25);
  });

  it('switches top-bar crew tabs to 2-row .is-multi-row for up to 8 lieutenants and enables .is-compact-list for >= 5 members', () => {
    const { w, gang } = startLiveCity(864);

    // With 1 crew + Boss + Pool + Guards = 4 tabs -> stays single-row (no .is-multi-row)
    const initialHtml = renderLiveMarkup(createElement(WeekHud));
    expect(initialHtml).toContain('hood-command-bar rts-crew-tabs"');
    expect(initialHtml).not.toContain('is-multi-row');
    expect(initialHtml).not.toContain('is-compact-list');

    // Promote up to 8 lieutenants (MAX_TEAMS = 8) and put >= 5 members in Crew 1
    const freeHoods = Object.values(w.people)
      .filter((p) => p.gangId == null && p.role === 'hood' && p.status === 'active')
      .slice(0, 14);
    for (const h of freeHoods) {
      gang.recruitIds.push(h.id);
      hireRecruit(w, gang.id, h.id, 'pool');
    }
    while (gang.teamIds.length < 8 && gang.poolIds.length > 0) {
      const pid = gang.poolIds[0];
      promoteToLieutenant(w, gang, w.people[pid]);
    }
    expect(gang.teamIds).toHaveLength(8);

    const team1 = w.teams[gang.teamIds[0]];
    while (team1.memberIds.length < 5 && gang.poolIds.length > 0) {
      const pid = gang.poolIds.shift()!;
      w.people[pid].teamId = team1.id;
      team1.memberIds.push(pid);
    }
    selectCrewTab(`team:${team1.id}`);

    const multiHtml = renderLiveMarkup(createElement(WeekHud));
    expect(multiHtml).toContain('rts-crew-tabs is-multi-row');
    expect(multiHtml).toContain('[8]');
    expect(multiHtml).toContain('rts-member-list is-compact-list');
  });
});
