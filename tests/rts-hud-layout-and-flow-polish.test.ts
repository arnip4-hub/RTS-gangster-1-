import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { useGame } from '../src/app/store';
import { VIEW_ZOOM } from '../src/render/viewModes';
import { peopleList } from '../src/sim/entityLists';
import type { WeaponId } from '../src/sim/types';
import { allBuildings, buildingDoor, ownedBuildings, teamsOf } from '../src/sim/world';
import { buildingActions } from '../src/ui/buildingActions';
import { dispatchBuildingOrderDirect } from '../src/ui/directBuildingOrder';
import { selectCrewTab } from '../src/ui/HoodsCommandBar';
import { handleStreetRightClick, resetStreetRightClickState } from '../src/ui/mapClick';
import { prepareBuildingOrder } from '../src/ui/prepareBuildingOrder';
import { handleGameKeyDown } from '../src/ui/useGameKeyboard';
import { WeekHud } from '../src/ui/WeekHud';
import { openWeekSection } from '../src/ui/weekQuickNavigation';

const initialStore = { ...useGame.getState() };

function renderLiveMarkup(element: ReturnType<typeof createElement>): string {
  Object.assign(useGame.getInitialState(), useGame.getState());
  return renderToStaticMarkup(element).replaceAll('&#x27;', "'");
}

afterEach(() => {
  resetStreetRightClickState();
  Object.assign(useGame.getInitialState(), initialStore);
  useGame.setState(initialStore, true);
});

function emptyWeapons(): Record<WeaponId, number> {
  return {
    pistol: 0,
    shotgun: 0,
    rifle: 0,
    tommy: 0,
    twinPistols: 0,
    explosives: 0,
  };
}

function startCompactLiveCity(seed: number) {
  useGame.getState().startGame({
    ...defaultGameOptions(),
    citySize: 10,
    opponents: 'normal',
    seed,
  });
  const sim = useGame.getState().sim!;
  return { sim, w: sim.world, gang: sim.playerGang };
}

describe('RTS HUD Layout, Overlap & Command-Flow Polish', () => {
  it('dispatches >= 2 indoor HQ crew members on smashUp/raid while keeping single-person errands (explore) at 1', () => {
    const { w, gang } = startCompactLiveCity(901);
    const hq = ownedBuildings(w, gang.id).find((b) => b.isHQ)!;
    const team = teamsOf(w, gang)[0]!;

    while (team.memberIds.length < 2 && gang.poolIds.length > 0) {
      const pid = gang.poolIds.shift()!;
      w.people[pid].teamId = team.id;
      team.memberIds.push(pid);
    }
    const crewIds = [team.lieutenantId, ...team.memberIds];
    expect(crewIds.length).toBeGreaterThanOrEqual(3);
    for (const id of crewIds) {
      const p = w.people[id];
      p.status = 'active';
      p.buildingId = hq.id;
      p.orderId = null;
      p.streetOrder = null;
    }

    // Select the full 3-man crew via top-bar Crew Tab (sets selectedPersonIds to all 3 indoor crew members).
    selectCrewTab(`team:${team.id}`);
    expect(useGame.getState().selectedPersonIds).toEqual(crewIds);

    const shops = allBuildings(w).filter(
      (b) => b.ownerGangId == null && b.state === 'trading' && b.cls === 'commercial',
    );
    const exploreShop = shops[0]!;
    const smashShop = shops[1]!;
    exploreShop.knowledge[gang.id] = 1;
    smashShop.knowledge[gang.id] = 3;

    const exploreAction = buildingActions(w, gang.id, exploreShop.id, team.id).find(
      (a) => a.type === 'explore',
    )!;
    expect(dispatchBuildingOrderDirect(exploreShop.id, team.id, exploreAction)).toBe(true);
    const exploreOrder = Object.values(w.orders).find(
      (o) => o.teamId === team.id && o.type === 'explore' && !o.isStreetOrder,
    )!;
    expect(exploreOrder.opts.manpower).toBe(1);

    const smashAction = buildingActions(w, gang.id, smashShop.id, team.id).find(
      (a) => a.type === 'smashUp',
    )!;
    expect(dispatchBuildingOrderDirect(smashShop.id, team.id, smashAction)).toBe(true);
    const smashOrder = Object.values(w.orders).find(
      (o) => o.teamId === team.id && o.type === 'smashUp' && !o.isStreetOrder,
    )!;
    expect(smashOrder.opts.manpower).toBeGreaterThanOrEqual(2);
  });

  it('resolves an available player crew in prepareBuildingOrder when selectedTeamId is null (after Pool / Guards tab)', () => {
    const { w, gang } = startCompactLiveCity(902);
    const team = teamsOf(w, gang)[0]!;
    const shop = allBuildings(w).find(
      (b) => b.ownerGangId == null && b.state === 'trading' && b.cls === 'commercial',
    )!;
    shop.protection = null;

    // Simulate clicking Pool tab and having selectedTeamId === null while inspecting a building.
    selectCrewTab('pool');
    useGame.setState({ selectedTeamId: null });
    useGame.getState().selectBuilding(shop.id);

    const extortAction = buildingActions(w, gang.id, shop.id).find((a) => a.type === 'extort')!;
    expect(prepareBuildingOrder(shop.id, null, extortAction)).toBe(true);

    const state = useGame.getState();
    expect(state.organizerOpen).toBe(true);
    expect(state.selectedTeamId).toBe(team.id);
    expect(state.jobCard?.teamId).toBe(team.id);
    expect(state.jobCard?.type).toBe('extort');
    expect(state.jobCard?.buildingIds).toEqual([shop.id]);
  });

  it('toggles ArmoryRosterModal closed on [I], closes HelpSheet on [?], and deselects BuildingPanel on Escape', () => {
    const { w, gang } = startCompactLiveCity(903);
    const shop = allBuildings(w).find((b) => !b.isHQ && b.cls === 'commercial')!;
    shop.knowledge[gang.id] = 3;

    // Open ArmoryRosterModal and press 'i' to toggle it closed even while modal state is open.
    useGame.getState().openArmoryRoster('armory');
    expect(useGame.getState().armoryRosterOpen).toBe(true);
    expect(handleGameKeyDown({ key: 'i' })).toBe(true);
    expect(useGame.getState().armoryRosterOpen).toBe(false);

    // Open HelpSheet and press '?' to toggle it closed.
    useGame.getState().setHelpOpen(true);
    expect(useGame.getState().helpOpen).toBe(true);
    expect(handleGameKeyDown({ key: '?' })).toBe(true);
    expect(useGame.getState().helpOpen).toBe(false);

    // Escape in live 3D play clears pickMode first, then closes BuildingPanel (`selectedBuildingId = null`).
    const ltId = teamsOf(w, gang)[0]!.lieutenantId;
    useGame.getState().selectBuilding(shop.id);
    useGame.getState().selectPeopleForBuilding([ltId]);
    useGame.getState().setPickMode({ kind: 'streetOrder', orderType: 'goTo', personIds: [ltId] });

    expect(handleGameKeyDown({ key: 'Escape' })).toBe(true);
    expect(useGame.getState().pickMode).toBeNull();
    expect(useGame.getState().selectedBuildingId).toBe(shop.id);

    expect(handleGameKeyDown({ key: 'Escape' })).toBe(true);
    expect(useGame.getState().selectedBuildingId).toBeNull();
  });

  it('issues a direct street attack order when right-clicking a visible rival gang member while keeping ground right-click as goTo', () => {
    resetStreetRightClickState();
    const { w, gang } = startCompactLiveCity(904);
    const team = teamsOf(w, gang)[0]!;
    const lt = w.people[team.lieutenantId];
    lt.status = 'active';
    lt.buildingId = null;

    const rival = Object.values(w.gangs).find((g) => !g.isPlayer)!;
    const rivalMember = w.people[teamsOf(w, rival)[0]!.lieutenantId];
    rivalMember.status = 'active';
    rivalMember.buildingId = null;
    rivalMember.layingLow = false;

    useGame.getState().selectPeople([lt.id]);

    // Unarmed fighter right-clicking the visible rival issues 'assault'.
    team.weapons = emptyWeapons();
    gang.weapons = emptyWeapons();
    expect(
      handleStreetRightClick(
        {
          point: { ...rivalMember.pos },
          blockId: 0,
          buildingId: null,
          personId: rivalMember.id,
        },
        { now: 4_000 },
      ),
    ).toBe(true);
    expect(lt.streetOrder?.type).toBe('assault');

    // Armed fighter right-clicking the visible rival issues 'kill'!
    team.weapons = { ...emptyWeapons(), pistol: 4 };
    expect(
      handleStreetRightClick(
        {
          point: { ...rivalMember.pos },
          blockId: 0,
          buildingId: null,
          personId: rivalMember.id,
        },
        { now: 5_000 },
      ),
    ).toBe(true);
    expect(lt.streetOrder?.type).toBe('kill');
    expect(lt.streetOrder?.targetPersonId).toBe(rivalMember.id);

    // Right-clicking empty street ground still issues 'goTo'.
    const shop = allBuildings(w).find((b) => !b.isHQ && b.cls === 'commercial')!;
    const dest = buildingDoor(w, shop);
    expect(
      handleStreetRightClick(
        {
          point: dest,
          blockId: shop.blockId,
          buildingId: null,
          personId: null,
        },
        { now: 6_000 },
      ),
    ).toBe(true);
    expect(lt.streetOrder?.type).toBe('goTo');
  });

  it('pans 3D camera on focusRecruit from ArmoryRosterModal without opening Organizer, keeps 3D street behind non-map tabs, and renders the Heat & Court pill', () => {
    const { w, gang } = startCompactLiveCity(905);
    const candidate = peopleList(w).find(
      (p) => p.gangId == null && p.role === 'hood' && p.status === 'active',
    )!;
    gang.recruitIds.push(candidate.id);
    gang.suspicion = 72;
    const lt = w.people[teamsOf(w, gang)[0]!.lieutenantId];
    w.cases[9501] = {
      id: 9501,
      defendantId: lt.id,
      gangId: gang.id,
      crime: 'Extortion',
      strength: 58,
      witnessIds: [],
      jurorIds: [],
      judgeId: w.judgeIds[0],
      daId: w.daIds[0],
      knowsWitnesses: false,
      knowsJurors: false,
      judgeBribed: false,
      weeksToTrial: 2,
      status: 'awaiting',
    };

    const hudMarkup = renderLiveMarkup(createElement(WeekHud));
    expect(hudMarkup).toContain('Heat 72%');
    expect(hudMarkup).toContain('⚖1');

    // Locate from live 3D ArmoryRosterModal closes modal and pans 3D camera without opening Organizer.
    useGame.getState().openArmoryRoster('recruits');
    useGame.getState().focusRecruit(candidate.id);
    expect(useGame.getState().armoryRosterOpen).toBe(false);
    expect(useGame.getState().organizerOpen).toBe(false);
    expect(useGame.getState().weekPlanOpen).toBe(false);
    expect(useGame.getState().cameraRequest?.zoom).toBe(VIEW_ZOOM.street);

    // Non-map Book section ('lawyer') opens Organizer over the live 3D street (`weekPlanOpen === false`).
    openWeekSection('lawyer');
    expect(useGame.getState().organizerOpen).toBe(true);
    expect(useGame.getState().organizerTab).toBe('lawyer');
    expect(useGame.getState().weekPlanOpen).toBe(false);
  });
});
