import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { useGame } from '../src/app/store';
import {
  assignedGuardsOfBuilding,
  assignGuardToBuilding,
  buyVehicle,
  buyWeapon,
  hireRecruit,
  hireRecruitToGuardRoster,
  sackPerson,
  setBuildingGuardPolicy,
  setPreferredWeapon,
  transferGuardToPool,
  transferToGuardRoster,
} from '../src/sim/api';
import { VEHICLES, WEAPONS } from '../src/sim/constants';
import { killPerson } from '../src/sim/execution/teamLifecycle';
import { Rng } from '../src/sim/rng';
import { Sim } from '../src/sim/sim';
import { weeklyEconomy } from '../src/sim/systems/economy';
import { allocateWeapons } from '../src/sim/weapons';
import { allBuildings, buildingDoor, buildingName, dist, gangManpower, gangMembers, ownedBuildings } from '../src/sim/world';
import { ArmoryRosterModal, resolveGuardDestinationBuildingId } from '../src/ui/ArmoryRosterModal';
import { staffFirstCrew } from './helpers/crew';

const initialStore = { ...useGame.getState() };
afterEach(() => {
  Object.assign(useGame.getInitialState(), initialStore);
  useGame.setState(initialStore, true);
});

function makeLiveSim(seed = 5150, citySize = 10): Sim {
  const sim = new Sim({
    ...defaultGameOptions(),
    seed,
    citySize,
    startMoney: 35_000,
    startHoods: 7,
  });
  staffFirstCrew(sim);
  sim.launchWeek();
  return sim;
}

describe('HQ Armory, Garage, preferredWeapon & Building Guard Roster', () => {
  it('allows team-free HQ weapon and vehicle purchases while all lieutenants are out on the street, spawning a physical HQ curbside car', () => {
    const sim = makeLiveSim(5101);
    const w = sim.world;
    const gang = sim.playerGang;
    gang.cash = 40_000;

    // Move every lieutenant out onto the far corner of the street away from all owned premises.
    for (const tid of gang.teamIds) {
      const lt = w.people[w.teams[tid].lieutenantId];
      lt.buildingId = null;
      lt.pos = { x: 2, y: 2 };
    }
    const boss = w.people[gang.bossId];
    expect(boss.status).toBe('active');

    const cash0 = gang.cash;
    const tommies0 = gang.weapons.tommy ?? 0;
    const coupes0 = gang.vehicles.coupe ?? 0;

    const gunRes = buyWeapon(w, gang.id, 'tommy');
    expect(gunRes.ok).toBe(true);
    expect(gang.weapons.tommy).toBe(tommies0 + 1);

    const carRes = buyVehicle(w, gang.id, 'coupe');
    expect(carRes.ok).toBe(true);
    expect(gang.vehicles.coupe).toBe(coupes0 + 1);
    expect(gang.cash).toBe(cash0 - WEAPONS.tommy.cost - VEHICLES.coupe.cost);

    // Physical HQ curbside car exists immediately in `w.vehicleFleet`.
    const expectedKey = `cache:${gang.id}:coupe:${coupes0}`;
    const spawnedCar = w.vehicleFleet?.[expectedKey];
    expect(spawnedCar).toBeDefined();
    expect(spawnedCar!.gangId).toBe(gang.id);
    expect(spawnedCar!.teamId).toBeNull();
    expect(spawnedCar!.kind).toBe('coupe');
  });

  it('honors per-hood preferredWeapon overrides ahead of higher-firearms auto-equip hoods and respects unarmed', () => {
    const sim = makeLiveSim(5202);
    const w = sim.world;
    const gang = sim.playerGang;

    // Zero all weapons across gang and teams, then place 1 Tommy Gun and 1 Pistol in HQ Armory.
    for (const key of Object.keys(gang.weapons) as (keyof typeof gang.weapons)[]) gang.weapons[key] = 0;
    for (const tid of gang.teamIds) {
      const tm = w.teams[tid];
      for (const key of Object.keys(tm.weapons) as (keyof typeof tm.weapons)[]) tm.weapons[key] = 0;
    }
    gang.weapons.tommy = 1;
    gang.weapons.pistol = 1;

    // Move two hoods into the HQ pool: a 2-star shot who explicitly wants the Tommy Gun,
    // and a 4-star shot left on Auto.
    const team = w.teams[gang.teamIds[0]];
    const [idA, idB] = team.memberIds.slice(0, 2);
    team.memberIds = team.memberIds.slice(2);
    const hood2Star = w.people[idA];
    const hood4Star = w.people[idB];
    for (const h of [hood2Star, hood4Star]) {
      h.teamId = null;
      h.buildingId = null;
      h.status = 'active';
      if (!gang.poolIds.includes(h.id)) gang.poolIds.push(h.id);
    }
    // Keep other pool and crew hoods unarmed so only hood2Star and hood4Star compete for the 2 HQ firearms.
    for (const pid of [...gang.poolIds, ...team.memberIds, team.lieutenantId]) {
      if (pid !== hood2Star.id && pid !== hood4Star.id && w.people[pid]) {
        w.people[pid].preferredWeapon = 'unarmed';
      }
    }

    hood2Star.skills.firearms = 2;
    hood4Star.skills.firearms = 4;

    expect(setPreferredWeapon(w, gang.id, hood2Star.id, 'tommy').ok).toBe(true);
    expect(setPreferredWeapon(w, gang.id, hood4Star.id, null).ok).toBe(true);

    const loadout = allocateWeapons(w);
    expect(loadout.get(hood2Star.id)).toBe('tommy');
    expect(loadout.get(hood4Star.id)).toBe('pistol');

    // A crew hood with an explicit preferredWeapon also falls back to HQ Armory when team cache is empty.
    const crewHood = w.people[team.lieutenantId];
    crewHood.status = 'active';
    expect(setPreferredWeapon(w, gang.id, hood2Star.id, 'unarmed').ok).toBe(true);
    expect(setPreferredWeapon(w, gang.id, crewHood.id, 'tommy').ok).toBe(true);
    const loadout2 = allocateWeapons(w);
    expect(loadout2.has(hood2Star.id)).toBe(false);
    expect(loadout2.get(crewHood.id)).toBe('tommy');
  });

  it('triages discovered recruits into guardPoolIds, pays weekly guard wages, stations shotgun guards at a speakeasy without an Order/Team, and auto-replaces fallen guards', () => {
    const sim = makeLiveSim(5303);
    const w = sim.world;
    const gang = sim.playerGang;
    gang.cash = 50_000;

    // Discover 3 unaffiliated hood candidates via Recruit list.
    const freeHoods = Object.values(w.people)
      .filter((p) => p.role === 'hood' && p.gangId == null && p.status === 'active')
      .slice(0, 3);
    expect(freeHoods.length).toBe(3);
    const [weakBruiser, backupBruiser, sharpRecruit] = freeHoods;
    weakBruiser.skills.firearms = 1.5;
    weakBruiser.skills.fists = 2.5;
    backupBruiser.skills.firearms = 2.0;
    backupBruiser.skills.fists = 2.0;
    sharpRecruit.skills.firearms = 4.5;
    gang.recruitIds.push(weakBruiser.id, backupBruiser.id, sharpRecruit.id);

    const manpowerBefore = gangManpower(w, gang);
    expect(hireRecruitToGuardRoster(w, gang.id, weakBruiser.id).ok).toBe(true);
    expect(hireRecruitToGuardRoster(w, gang.id, backupBruiser.id).ok).toBe(true);
    expect(hireRecruit(w, gang.id, sharpRecruit.id, 'pool').ok).toBe(true);

    expect(gang.guardPoolIds).toContain(weakBruiser.id);
    expect(gang.guardPoolIds).toContain(backupBruiser.id);
    expect(gang.poolIds).not.toContain(weakBruiser.id);
    expect(gang.poolIds).toContain(sharpRecruit.id);
    for (const tid of gang.teamIds) {
      expect(w.teams[tid].memberIds).not.toContain(weakBruiser.id);
    }
    expect(gangManpower(w, gang)).toBe(manpowerBefore + 3);
    expect(gangMembers(w, gang).map((p) => p.id)).toContain(weakBruiser.id);

    // Verify weekly payroll includes guardPoolIds wages without double-counting.
    const expectedTotalWages = gangMembers(w, gang)
      .filter((p) => p.role !== 'boss')
      .reduce((sum, p) => sum + p.pay, 0);
    const wagesBefore = gang.finances?.costs.wages ?? 0;
    weeklyEconomy(w, new Rng(123));
    expect((gang.finances?.costs.wages ?? 0) - wagesBefore).toBe(expectedTotalWages);

    // Set up an owned speakeasy behind a legal cafe front on a nearby block.
    const hq = allBuildings(w).find((b) => b.ownerGangId === gang.id && b.isHQ)!;
    const hqDoor = buildingDoor(w, hq);
    const blk = w.blocks
      .filter((b) => b.lotIds.some((lid) => w.lots[lid].index === 4) && b.lotIds.length >= 2)
      .sort((a, b) => dist(a.center, hqDoor) - dist(b.center, hqDoor))[0]!;
    const frontLot = blk.lotIds.map((lid) => w.lots[lid]).find((l) => l.index !== 4)!;
    const centreLot = blk.lotIds.map((lid) => w.lots[lid]).find((l) => l.index === 4)!;
    const cafe = w.buildings[frontLot.buildingId];
    cafe.typeId = 'cafe';
    cafe.cls = 'commercial';
    cafe.state = 'trading';
    cafe.ownerGangId = gang.id;

    const speakeasy = w.buildings[centreLot.buildingId];
    speakeasy.typeId = 'speakeasy';
    speakeasy.cls = 'illegal';
    speakeasy.state = 'trading';
    speakeasy.ownerGangId = gang.id;
    speakeasy.frontId = cafe.id;
    cafe.hidesId = speakeasy.id;

    // Stock HQ Vault with 2 shotguns and set guard policy to `shotgun` + `autoReplace = true`.
    for (const key of Object.keys(gang.weapons) as (keyof typeof gang.weapons)[]) gang.weapons[key] = 0;
    gang.weapons.shotgun = 2;
    gang.weapons.tommy = 1; // Even with a Tommy Gun in HQ Vault, `shotgun` policy equips shotgun!

    const ordersCountBefore = Object.keys(w.orders).length;
    expect(assignGuardToBuilding(w, gang.id, speakeasy.id, weakBruiser.id).ok).toBe(true);
    expect(
      setBuildingGuardPolicy(w, gang.id, speakeasy.id, {
        weaponPolicy: 'shotgun',
        autoReplace: true,
      }).ok,
    ).toBe(true);

    // Zero new team orders created; guard has no `orderId` and no `teamId`.
    expect(Object.keys(w.orders).length).toBe(ordersCountBefore);
    expect(weakBruiser.orderId).toBeNull();
    expect(weakBruiser.teamId).toBeNull();
    expect(weakBruiser.assignedGuardBuildingId).toBe(speakeasy.id);

    // Guard equips `shotgun` per building `guardWeaponPolicy`!
    expect(allocateWeapons(w).get(weakBruiser.id)).toBe('shotgun');

    // Step simulation until weakBruiser walks to the doorway post outside the speakeasy's street front.
    const entranceDoor = buildingDoor(w, speakeasy);
    for (let m = 0; m < 120 && !speakeasy.guardIds.includes(weakBruiser.id); m++) {
      sim.advance(1, 1);
    }
    expect(speakeasy.guardIds).toContain(weakBruiser.id);
    expect(cafe.guardIds).toContain(weakBruiser.id);
    expect(dist(weakBruiser.pos, entranceDoor)).toBeLessThanOrEqual(7.5);

    // Save & restore round-trip validates all new schema fields cleanly.
    const restored = Sim.fromSave(JSON.parse(JSON.stringify(w)));
    expect(restored.world.gangs[gang.id].guardPoolIds).toContain(weakBruiser.id);
    expect(restored.world.buildings[speakeasy.id].guardWeaponPolicy).toBe('shotgun');
    expect(restored.world.buildings[speakeasy.id].autoReplaceGuards).toBe(true);

    // Kill the stationed guard -> `autoReplaceGuards` dispatches `backupBruiser` automatically!
    killPerson(w, weakBruiser, 'gunned down defending the speakeasy', undefined);
    expect(speakeasy.guardIds).not.toContain(weakBruiser.id);
    expect(gang.guardPoolIds).not.toContain(weakBruiser.id);

    // Backup guard is immediately assigned (or assigned on next tickBuildingGuards) and walks to post.
    for (let m = 0; m < 120 && !speakeasy.guardIds.includes(backupBruiser.id); m++) {
      sim.advance(1, 1);
    }
    expect(backupBruiser.assignedGuardBuildingId).toBe(speakeasy.id);
    expect(assignedGuardsOfBuilding(w, speakeasy.id).map((p) => p.id)).toEqual([backupBruiser.id]);
    expect(speakeasy.guardIds).toContain(backupBruiser.id);
    expect(allocateWeapons(w).get(backupBruiser.id)).toBe('shotgun');

    // Transfer between pool and guard roster + firing cleanup never double-counts.
    expect(transferToGuardRoster(w, gang.id, sharpRecruit.id).ok).toBe(true);
    expect(gang.guardPoolIds).toContain(sharpRecruit.id);
    expect(gang.poolIds).not.toContain(sharpRecruit.id);

    expect(transferGuardToPool(w, gang.id, sharpRecruit.id).ok).toBe(true);
    expect(gang.poolIds).toContain(sharpRecruit.id);
    expect(gang.guardPoolIds).not.toContain(sharpRecruit.id);

    expect(sackPerson(w, gang.id, backupBruiser.id).ok).toBe(true);
    expect(gang.guardPoolIds).not.toContain(backupBruiser.id);
    expect(speakeasy.guardIds).not.toContain(backupBruiser.id);
  });

  it('preserves the inspected building as preselected destination when jumping from BuildingPanel into HQ Guard Roster / Recruits', () => {
    useGame.getState().startGame({
      ...defaultGameOptions(),
      citySize: 10,
      seed: 5404,
      startMoney: 40_000,
      startHoods: 7,
    });
    const sim = useGame.getState().sim!;
    const w = sim.world;
    const gang = sim.playerGang;

    // Give the player a non-first owned building (e.g. a Warehouse with higher ID than HQ)
    const owned0 = ownedBuildings(w, gang.id);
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
    expect(owned0.length).toBeGreaterThanOrEqual(1);

    // Put an unassigned guard in `guardPoolIds` and a candidate in `recruitIds`
    const poolHoodId = gang.poolIds[0];
    expect(transferToGuardRoster(w, gang.id, poolHoodId).ok).toBe(true);
    const recruitCandidate = Object.values(w.people).find(
      (p) => p.gangId == null && p.role === 'hood' && p.status === 'active',
    )!;
    gang.recruitIds.push(recruitCandidate.id);

    // 1. Player is inspecting `extraSite` and opens Recruits / Guard Roster -> preserves `extraSite.id` across tab switches!
    useGame.getState().selectBuilding(extraSite.id);
    useGame.getState().openArmoryRoster('recruits', extraSite.id);
    expect(useGame.getState().armoryTargetBuildingId).toBe(extraSite.id);

    Object.assign(useGame.getInitialState(), useGame.getState());
    const recruitsHtml = renderToStaticMarkup(createElement(ArmoryRosterModal)).replaceAll('&#x27;', "'");
    expect(recruitsHtml).toContain(`Target premise:`);
    expect(recruitsHtml).toContain(buildingName(w, extraSite.id));
    expect(recruitsHtml).toContain(`Hire &amp; Station at ${buildingName(w, extraSite.id)}`);

    // Switching tabs inside the modal (`openArmoryRoster('guards')` with no 2nd arg) keeps `extraSite.id` preselected!
    useGame.getState().openArmoryRoster('guards');
    expect(useGame.getState().armoryTargetBuildingId).toBe(extraSite.id);

    Object.assign(useGame.getInitialState(), useGame.getState());
    const guardsHtml = renderToStaticMarkup(createElement(ArmoryRosterModal)).replaceAll('&#x27;', "'");
    expect(guardsHtml).toContain(`value="${extraSite.id}" selected=""`);
    expect(guardsHtml).not.toContain(`value="${guardable[0].id}" selected=""`);

    // 2. Also opening Armory via `[I]` while `selectedBuildingId === extraSite.id` automatically carries `extraSite.id`!
    useGame.getState().closeArmoryRoster();
    expect(useGame.getState().armoryTargetBuildingId).toBeNull();
    useGame.getState().openArmoryRoster('guards');
    expect(useGame.getState().armoryTargetBuildingId).toBe(extraSite.id);

    // 3. Once `extraSite` fills up (excluded from `candidateSites`), `resolveGuardDestinationBuildingId` falls back cleanly
    expect(resolveGuardDestinationBuildingId(guardable, undefined, extraSite.id)).toBe(
      String(extraSite.id),
    );
    const withoutFullSite = guardable.filter((b) => b.id !== extraSite.id);
    expect(resolveGuardDestinationBuildingId(withoutFullSite, undefined, extraSite.id)).toBe(
      String(withoutFullSite[0].id),
    );
  });
});
