import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { useGame } from '../src/app/store';
import { transferToGuardRoster } from '../src/sim/api';
import { allBuildings, buildingName, ownedBuildings } from '../src/sim/world';
import { ArmoryRosterModal } from '../src/ui/ArmoryRosterModal';
import { BuildingPanel } from '../src/ui/BuildingPanel';
import { HoodsCommandBar } from '../src/ui/HoodsCommandBar';
import { LieutenantsTab } from '../src/ui/organizer/LieutenantsTab';
import { RightSheet } from '../src/ui/organizer/RightSheet';
import { resetRecruitRosterMemory } from '../src/ui/RecruitRosterPanel';

const initialStore = { ...useGame.getState() };

function renderMarkup(element: ReturnType<typeof createElement>): string {
  Object.assign(useGame.getInitialState(), useGame.getState());
  return renderToStaticMarkup(element)
    .replaceAll('&#x27;', "'")
    .replaceAll('&amp;', '&');
}

afterEach(() => {
  resetRecruitRosterMemory();
  Object.assign(useGame.getInitialState(), initialStore);
  useGame.setState(initialStore, true);
});

function startLiveCity(seed = 940) {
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

describe('openArmoryRoster tab memory & "Many Doors, One Room" unified management panels', () => {
  it('remembers last active tab (e.g. garage) across default reopens even when recruitIds.length > 0, while showing live Recruits (N) count pill', () => {
    const { w, gang } = startLiveCity(941);

    // Populate pending recruits so `gang.recruitIds.length > 0`
    const freeHoods = Object.values(w.people)
      .filter((p) => p.gangId == null && p.role === 'hood' && p.status === 'active')
      .slice(0, 2);
    gang.recruitIds = freeHoods.map((p) => p.id);
    expect(gang.recruitIds).toHaveLength(2);

    // Before first open in session, armoryRosterTab is null
    expect(useGame.getState().armoryRosterTab).toBeNull();

    // Very first default open with recruits waiting lands on 'recruits'
    useGame.getState().openArmoryRoster();
    expect(useGame.getState().armoryRosterOpen).toBe(true);
    expect(useGame.getState().armoryRosterTab).toBe('recruits');

    // Player switches to 'garage' ('Vehicles'), closes modal, and calls openArmoryRoster() with NO arguments
    useGame.getState().openArmoryRoster('garage');
    expect(useGame.getState().armoryRosterTab).toBe('garage');

    useGame.getState().closeArmoryRoster();
    expect(useGame.getState().armoryRosterOpen).toBe(false);
    // Tab memory survives closeArmoryRoster!
    expect(useGame.getState().armoryRosterTab).toBe('garage');

    // Default reopen MUST return to 'garage' instead of hijacking back to 'recruits'!
    useGame.getState().openArmoryRoster();
    expect(useGame.getState().armoryRosterOpen).toBe(true);
    expect(useGame.getState().armoryRosterTab).toBe('garage');

    const garageHtml = renderMarkup(createElement(ArmoryRosterModal));
    expect(garageHtml).toContain('aria-label="HQ Garage"');
    // Live pending count remains clearly visible on the Recruits tab header without hijacking the tab
    expect(garageHtml).toContain('Recruits (2)');
  });

  it('opens ArmoryRosterModal directly on recruits over the 3D city (organizerOpen === false) from HoodsCommandBar with crew context', () => {
    const { w, gang } = startLiveCity(942);
    const teamId = gang.teamIds[0];
    const freeHood = Object.values(w.people).find(
      (p) => p.gangId == null && p.role === 'hood' && p.status === 'active',
    )!;
    gang.recruitIds = [freeHood.id];

    // Switch away to 'armory' first and close
    useGame.getState().openArmoryRoster('armory');
    useGame.getState().closeArmoryRoster();
    expect(useGame.getState().organizerOpen).toBe(false);

    // HoodsCommandBar renders direct Recruit shortcut over live 3D play
    const barHtml = renderMarkup(createElement(HoodsCommandBar));
    expect(barHtml).toContain('Recruit');
    expect(barHtml).toContain('Recruits (1)');

    // Clicking Recruit in HoodsCommandBar calls openArmoryRoster('recruits', { teamId })
    useGame.getState().openArmoryRoster('recruits', { teamId });
    const s = useGame.getState();
    expect(s.armoryRosterOpen).toBe(true);
    expect(s.armoryRosterTab).toBe('recruits');
    expect(s.armoryContextTeamId).toBe(teamId);
    expect(s.organizerOpen).toBe(false);

    const modalHtml = renderMarkup(createElement(ArmoryRosterModal));
    expect(modalHtml).toContain(`Hire to ${w.teams[teamId].name}`);
    expect(modalHtml).toContain('Hire to HQ Pool');
  });

  it('passes { buildingId } into openArmoryRoster from BuildingPanel and pre-selects guardContextBuildingId in Guards', () => {
    const { w, gang } = startLiveCity(943);

    const extraSite = allBuildings(w)
      .filter((b) => b.ownerGangId == null && b.cls !== 'empty' && b.state !== 'destroyed')
      .sort((a, b) => b.id - a.id)[0]!;
    extraSite.ownerGangId = gang.id;
    extraSite.typeId = 'warehouse';
    extraSite.cls = 'industrial';
    extraSite.state = 'trading';

    const guardable = ownedBuildings(w, gang.id).filter(
      (b) => b.cls !== 'empty' && b.state !== 'destroyed' && b.fbiClosedWeek == null,
    );
    expect(guardable.length).toBeGreaterThanOrEqual(2);
    expect(guardable[0].id).not.toBe(extraSite.id);

    expect(transferToGuardRoster(w, gang.id, gang.poolIds[0]).ok).toBe(true);

    useGame.getState().selectBuilding(extraSite.id);
    const panelHtml = renderMarkup(createElement(BuildingPanel));
    expect(panelHtml).toContain('Guard Roster…');

    useGame.getState().openArmoryRoster('guards', { buildingId: extraSite.id });
    expect(useGame.getState().armoryRosterOpen).toBe(true);
    expect(useGame.getState().armoryRosterTab).toBe('guards');
    expect(useGame.getState().guardContextBuildingId).toBe(extraSite.id);

    const guardsHtml = renderMarkup(createElement(ArmoryRosterModal));
    expect(guardsHtml).toContain(
      `Assigning guards for: <b>${buildingName(w, extraSite.id)}</b> (0/4)`,
    );
    expect(guardsHtml).toContain(`value="${extraSite.id}" selected=""`);
  });

  it('keeps full feature parity across Book RightSheet and ArmoryRosterModal for Recruits, Weapons, Pool weapon preferences, and single Vehicles entry', () => {
    const { w, gang } = startLiveCity(944);
    const teamId = gang.teamIds[0];

    const free = Object.values(w.people).filter(
      (p) => p.gangId == null && p.status === 'active',
    );
    const hood = free.find((p) => p.role === 'hood')!;
    const acc = free.find((p) => p.role === 'citizen')!;
    acc.role = 'accountant';
    const law = free.find((p) => p.role === 'citizen' && p.id !== acc.id)!;
    law.role = 'lawyer';
    gang.recruitIds = [hood.id, acc.id, law.id];

    // 1. Weapons parity (HQ Vault team-free Buy +1/+5 + crew transfers in both RightSheet & ArmoryRosterModal)
    useGame.getState().openArmoryRoster('armory', { teamId });
    const modalWeaponsHtml = renderMarkup(createElement(ArmoryRosterModal));
    useGame.getState().closeArmoryRoster();

    useGame.setState({ organizerOpen: true, selectedTeamId: teamId, sheet: { kind: 'weapons' } });
    const sheetWeaponsHtml = renderMarkup(createElement(RightSheet));

    for (const html of [modalWeaponsHtml, sheetWeaponsHtml]) {
      expect(html).toContain('HQ Vault:');
      expect(html).toContain('Buy +1');
      expect(html).toContain('Buy +5');
      expect(html).toContain(`Buy to ${w.teams[teamId].name}`);
    }

    // 2. Vehicles parity & standardized single `Vehicles` label
    useGame.getState().openArmoryRoster('garage', { teamId });
    const modalVehiclesHtml = renderMarkup(createElement(ArmoryRosterModal));
    useGame.getState().closeArmoryRoster();

    useGame.setState({ sheet: { kind: 'vehicles' } });
    const sheetVehiclesHtml = renderMarkup(createElement(RightSheet));

    for (const html of [modalVehiclesHtml, sheetVehiclesHtml]) {
      expect(html).toContain('HQ Curbside:');
      expect(html).toContain('Buy to HQ Curb');
      expect(html).toContain(`Buy to ${w.teams[teamId].name}`);
    }
    expect(sheetVehiclesHtml).toContain('<h4>Vehicles</h4>');
    expect(modalVehiclesHtml).toContain('>Vehicles<');

    const ltHtml = renderMarkup(createElement(LieutenantsTab));
    expect(ltHtml.match(/title="Vehicles \(V\)"/g) ?? []).toHaveLength(1);
    expect(ltHtml).not.toMatch(/>\s*Cars\s*</);

    // 3. Pool sheet exposes per-hood preferred weapon selector & Guard Roster transfer
    useGame.setState({ sheet: { kind: 'hoods' } });
    const poolHtml = renderMarkup(createElement(RightSheet));
    expect(poolHtml).toContain('Weapon preference for');
    expect(poolHtml).toContain('🛡 Guard');
  });
});
