import { describe, expect, it } from 'vitest';
import { defaultGameOptions, newCampaignOptions } from '../src/app/newGame';
import { hireRecruit, issueOrder } from '../src/sim/api';
import { campaignMinute, FULL_DAY_MINUTES } from '../src/sim/calendar';
import { addCaseEvidence, ensurePoliceFile, refreshCaseIdentity } from '../src/sim/caseEvidence';
import { tickOrders } from '../src/sim/execution';
import { setDestination, stepPerson } from '../src/sim/movement';
import { tickPoliceCases } from '../src/sim/policeCases';
import { dispatchPoliceFleet, tickPoliceFleet } from '../src/sim/policeFleet';
import { Rng } from '../src/sim/rng';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { tickAmbient } from '../src/sim/systems/ambient';
import { isActiveArmedThreatToLaw, tickCombat } from '../src/sim/systems/combat';
import { payrollCrackdown } from '../src/sim/systems/fbi';
import { canPersonBoardVehicle, parkedSpots, withinBoardingReach } from '../src/sim/transport';
import { parkingSpot, pavementBeside } from '../src/sim/vehicleNavigation';
import { allocateWeapons } from '../src/sim/weapons';
import { allBuildings, buildingDoor, dist } from '../src/sim/world';
import { cityPlanActivity } from '../src/ui/cityPlanActivity';
import { staffFirstCrew } from './helpers/crew';

describe('v1.1.0 bugfixes and armed police/FBI shootouts', () => {
  it('opens lethal police & FBI fire on active armed gunmen without criminal self-warrants, while arresting cold-warrant suspects', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 511, citySize: 10 });
    staffFirstCrew(sim);
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    w.phase = 'week';
    w.minute = 600;
    w.crimes = [];
    w.cases = {};
    w.messages = [];

    for (const p of Object.values(w.people)) {
      p.buildingId = null;
      p.inVehicle = false;
      p.orderId = null;
      p.streetOrder = null;
      p.dest = null;
      p.path = [];
      p.pos = { x: -9000, y: -9000 };
      delete p.policeTask;
      delete p.emergencyResponse;
    }

    const gunman = w.people[team.lieutenantId];
    const coldSuspect = w.people[team.memberIds[0]];
    const officer = w.people[w.policeIds[0]];
    const fbiAgent = w.people[w.fbiIds[0]];
    const publicShop = allBuildings(w).find(
      b => b.cls === 'commercial' && b.ownerGangId == null && b.state === 'trading',
    )!;
    const roadAnchor = parkingSpot(w, buildingDoor(w, publicShop), []);
    const streetPos = pavementBeside(w, roadAnchor);

    team.weapons.tommy = 2;
    team.weapons.pistol = 2;

    gunman.status = 'active';
    gunman.pos = { ...streetPos };
    officer.status = 'active';
    officer.bribedBy = null;
    officer.employedBy = null;
    officer.skills.firearms = 5;
    officer.pos = { ...roadAnchor };
    fbiAgent.status = 'active';
    fbiAgent.bribedBy = null;
    fbiAgent.employedBy = null;
    fbiAgent.skills.firearms = 5;
    fbiAgent.pos = {
      x: (streetPos.x + roadAnchor.x) * 0.5,
      y: (streetPos.y + roadAnchor.y) * 0.5,
    };

    // Active gunman who fired moments ago (within 3 minutes).
    const now = campaignMinute(w);
    w.crimes.push({
      id: w.sequences.crime++,
      week: w.week,
      gangId: gang.id,
      perpetratorId: gunman.id,
      kind: 'shootout',
      buildingId: null,
      victimId: null,
      witnesses: [],
      arrestRisk: 0.9,
      reported: true,
      reportedAt: now,
      lastShotAt: now,
    });

    const loadout = allocateWeapons(w);
    expect(isActiveArmedThreatToLaw(w, officer, gunman, loadout)).toBe(true);
    expect(isActiveArmedThreatToLaw(w, fbiAgent, gunman, loadout)).toBe(true);

    const crimeCountBefore = w.crimes.length;
    for (let step = 0; step < 25 && gunman.status === 'active'; step++) {
      tickCombat(w, sim.rng, 1, undefined);
    }

    expect(gunman.status).toBe('dead');
    // Law enforcement gunfire NEVER creates a CrimeRecord against police or FBI.
    expect(
      w.crimes.some(c => c.perpetratorId === officer.id || c.perpetratorId === fbiAgent.id),
    ).toBe(false);
    expect(w.crimes.length).toBe(crimeCountBefore);
    expect(w.messages.some(m => m.category === 'police' && m.sound === 'gunshot')).toBe(true);

    // Cold-warrant suspect (crime 60 minutes ago, NOT actively shooting) is ARRESTED, never shot!
    coldSuspect.status = 'active';
    coldSuspect.pos = { ...streetPos };
    officer.status = 'active';
    officer.hp = 100;
    officer.pos = { x: streetPos.x + 1, y: streetPos.y };
    fbiAgent.pos = { x: -9000, y: -9000 };

    const coldCrime = {
      id: w.sequences.crime++,
      week: w.week,
      gangId: gang.id,
      perpetratorId: coldSuspect.id,
      kind: 'raid',
      buildingId: null,
      victimId: null,
      witnesses: [],
      arrestRisk: 0.95,
      reported: true,
      reportedAt: now - 60,
    };
    w.crimes.push(coldCrime);
    const file = ensurePoliceFile(w, coldCrime, streetPos);
    addCaseEvidence(w, coldCrime, {
      kind: 'direct',
      personId: coldSuspect.id,
      strength: 80,
      collectedAt: now - 45,
      note: 'Identified suspect on warrant',
    });
    refreshCaseIdentity(w, coldCrime);
    file.stage = 'wanted';
    file.warrantAt = now - 30;
    file.warrantExpiresAt = now + FULL_DAY_MINUTES;

    expect(isActiveArmedThreatToLaw(w, officer, coldSuspect, allocateWeapons(w))).toBe(false);
    const arrestRng = new Rng(77);
    arrestRng.chance = () => false;
    tickCombat(w, arrestRng, 1, undefined);
    expect(coldSuspect.status).toBe('arrested');
  });

  it('excludes policeFleet cruisers from parking overlaps and smoothly interpolates moving policeCar 2D markers', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 512, citySize: 10 });
    sim.launchWeek();
    const w = sim.world;
    const fleetCars = Object.values(w.policeFleet ?? {});
    expect(fleetCars.length).toBeGreaterThan(0);

    const occupied = parkedSpots(w, '');
    for (const cruiser of fleetCars) {
      expect(occupied.some(p => dist(p, cruiser.pos) < 0.01)).toBe(true);
      const chosen = parkingSpot(w, cruiser.pos, occupied);
      expect(dist(chosen, cruiser.pos)).toBeGreaterThanOrEqual(5);
    }

    // Put a fleet cruiser in moving state along a road path and verify sub-minute interpolation on CityPlan.
    const cruiser = fleetCars[0];
    const farBuilding = allBuildings(w).find(
      b => dist(buildingDoor(w, b), cruiser.pos) > 160,
    )!;
    const driver = w.people[cruiser.crewIds[0]];
    cruiser.driverId = driver.id;
    cruiser.state = 'responding';
    driver.buildingId = null;
    driver.pos = { ...cruiser.pos };
    driver.inVehicle = true;
    setDestination(w, driver, parkingSpot(w, buildingDoor(w, farBuilding), []));
    expect(driver.path.length).toBeGreaterThan(0);
    stepPerson(driver, 1, undefined, w);
    cruiser.pos = { ...driver.pos };

    const idx = Object.values(w.policeFleet!).findIndex(c => c.key === cruiser.key);
    const atZero = cityPlanActivity(w, sim.playerGang.id, 0).filter(m => m.kind === 'policeCar')[idx];
    const atHalf = cityPlanActivity(w, sim.playerGang.id, 0.5).filter(m => m.kind === 'policeCar')[idx];
    expect(atZero).toBeTruthy();
    expect(atHalf).toBeTruthy();
    expect(dist(atHalf.pos, atZero.pos)).toBeGreaterThan(0.2);
  });

  it('keeps squad-car partners out of station buildingIds during tasks and hands off cleanly on FBI corrupt-cop dismissal', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 513, citySize: 10 });
    sim.launchWeek();
    const w = sim.world;
    const gang = sim.playerGang;

    // 1. Trigger a policeTask car run and assert partner never retains a stale station buildingId while moving.
    const targetShop = allBuildings(w).find(b => b.cls === 'commercial' && b.state === 'trading')!;
    const scenePos = buildingDoor(w, targetShop);
    const crime = {
      id: w.sequences.crime++,
      week: w.week,
      gangId: gang.id,
      perpetratorId: w.teams[gang.teamIds[0]].lieutenantId,
      kind: 'smashUp',
      buildingId: targetShop.id,
      victimId: null,
      witnesses: [],
      arrestRisk: 0.8,
      reported: true,
      reportedAt: campaignMinute(w) - 20,
    };
    w.crimes.push(crime);
    const file = ensurePoliceFile(w, crime, scenePos);
    file.nextReviewAt = 0;

    for (let step = 0; step < 30; step++) {
      w.minute++;
      tickPoliceCases(w, sim.rng);
      tickPoliceFleet(w, 1);
      for (const car of Object.values(w.policeFleet ?? {})) {
        if (car.state === 'responding' || car.state === 'patrolling' || car.state === 'parkedScene') {
          for (const riderId of [car.driverId, car.partnerId]) {
            if (riderId == null) continue;
            const rider = w.people[riderId];
            expect(rider.buildingId).toBeNull();
          }
        }
      }
    }

    // 2. Dispatch a cruiser whose driver is on gang payroll, then trigger FBI payroll crackdown dismissal.
    const activeCar = Object.values(w.policeFleet ?? {})[0];
    const farSite = allBuildings(w).find(b => dist(buildingDoor(w, b), activeCar.pos) > 150)!;
    activeCar.state = 'parkedStation';
    activeCar.driverId = null;
    activeCar.partnerId = null;
    for (const cid of activeCar.crewIds) {
      const cop = w.people[cid];
      cop.inVehicle = false;
      delete cop.policeTask;
      delete cop.emergencyResponse;
    }
    const responders = dispatchPoliceFleet(w, {
      desiredOfficers: 2,
      lookAt: buildingDoor(w, farSite),
      durationMinutes: 30,
    });
    expect(responders.length).toBeGreaterThanOrEqual(2);
    // Ensure the gang has an active lawyer and trigger an FBI payroll crackdown dismissing the corrupt driver.
    if (gang.lawyerId == null) {
      const recruitLawyer = Object.values(w.people).find(
        p => p.role === 'lawyer' && p.gangId == null && p.status === 'active',
      )!;
      expect(hireRecruit(w, gang.id, recruitLawyer.id, 'pool').ok).toBe(true);
    }
    const dispatchedKey = responders[0].emergencyResponse!.squadCarKey!;
    const dispatchedCar = w.policeFleet![dispatchedKey];
    const corruptDriver = w.people[dispatchedCar.driverId!];
    const extraPolice = w.policeIds.filter(id => id !== corruptDriver.id).slice(0, 2);
    for (const pid of [corruptDriver.id, ...extraPolice]) {
      w.people[pid].employedBy = gang.id;
      w.people[pid].bribedBy = gang.id;
    }
    gang.employedPoliceIds = [corruptDriver.id, ...extraPolice];
    w.fbiZeal = 200;
    w.fbiCrackdownDue = true;

    const crackdownRng = new Rng(99);
    crackdownRng.int = () => 0; // deterministically pick index 0 (`corruptDriver.id`)
    payrollCrackdown(w, crackdownRng);

    expect(corruptDriver.role).toBe('citizen');
    expect(corruptDriver.inVehicle).toBe(false);
    for (const car of Object.values(w.policeFleet ?? {})) {
      expect(car.crewIds).not.toContain(corruptDriver.id);
      expect(car.driverId).not.toBe(corruptDriver.id);
      expect(car.partnerId).not.toBe(corruptDriver.id);
      expect(car.crewIds.every(id => w.people[id]?.role === 'police')).toBe(true);
    }
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
  });

  it('keeps compliant intimidate discreet without triggering shoppers, distributes citizen workplaces, and checks 40x32 boarding reach', () => {
    // 1. Quiet compliant intimidate with 5 indoor citizen shoppers present.
    const sim = new Sim({ ...defaultGameOptions(), seed: 514, citySize: 10 });
    staffFirstCrew(sim);
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    w.phase = 'week';
    w.minute = 10 * 60; // 10:00 AM open hours
    w.crimes = [];

    const site = allBuildings(w).find(
      b => b.cls === 'commercial' && b.state === 'trading' && b.ownerPersonId != null && !b.protection,
    )!;
    site.protection = { gangId: gang.id, weekly: 50, base: 50, refusing: true, grievance: 4 };
    const siteDoor = buildingDoor(w, site);
    for (const id of [team.lieutenantId, ...team.memberIds]) {
      const m = w.people[id];
      m.buildingId = null;
      m.inVehicle = false;
      m.pos = { ...siteDoor };
      m.skills.intimidation = 5;
      m.skills.firearms = 5;
    }
    team.weapons.tommy = 3;

    // Move all police far away and place 5 active citizen shoppers right inside the shop.
    for (const pid of w.policeIds) {
      w.people[pid].pos = { x: -5000, y: -5000 };
      w.people[pid].buildingId = null;
    }
    const shoppers = Object.values(w.people)
      .filter(p => p.role === 'citizen' && p.status === 'active')
      .slice(0, 5);
    const siteCenter = w.lots[site.lotId].center;
    for (const shopper of shoppers) {
      shopper.buildingId = site.id;
      shopper.pos = { ...siteCenter };
    }

    expect(issueOrder(w, gang.id, { teamId: team.id, type: 'intimidate', buildingIds: [site.id] }).ok).toBe(true);
    const order = w.orders[team.orderIds.at(-1)!];
    const sureRng = new Rng(123);
    sureRng.chance = () => true;
    for (let m = 0; m < 180 && order.state !== 'done' && order.state !== 'failed'; m++) {
      w.minute++;
      tickOrders(w, sureRng, 1);
    }
    expect(site.protection!.refusing).toBe(false);
    expect(w.crimes.filter(c => c.kind === 'intimidate')).toHaveLength(0);

    // 2. Original 40x32 city: boarding reach & specialist staff car boarding + citizen workplace spread.
    const bigSim = new Sim({ ...newCampaignOptions(), seed: 515 });
    bigSim.launchWeek();
    const bw = bigSim.world;
    const hq = allBuildings(bw).find(b => b.isHQ && b.ownerGangId === bigSim.playerGang.id)!;
    const door = buildingDoor(bw, hq);
    const roadSpot = parkingSpot(bw, door, []);
    expect(withinBoardingReach(bw, door, roadSpot)).toBe(true);

    const lawyer = Object.values(bw.people).find(
      p => p.role === 'lawyer' && p.gangId === bigSim.playerGang.id,
    );
    if (lawyer) {
      const staffKey = `staff:${lawyer.id}`;
      bw.vehicleFleet ??= {};
      bw.vehicleFleet[staffKey] = {
        kind: 'coupe',
        gangId: bigSim.playerGang.id,
        teamId: null,
        staffId: lawyer.id,
        slot: 0,
        pos: roadSpot,
        driverId: null,
        occupantIds: [],
        orderId: null,
        destination: null,
        boarding: false,
        returning: false,
      };
      expect(canPersonBoardVehicle(bw, lawyer, staffKey)).toBe(true);
    }

    bw.minute = 9 * 60 + 30; // 09:30 AM shift hours
    tickAmbient(bw, bigSim.rng, 1);
    const activeCitizens = Object.values(bw.people).filter(
      p => p.role === 'citizen' && p.status === 'active' && p.homeBuildingId != null,
    );
    const destinationIds = new Set<number>();
    for (const c of activeCitizens) {
      if (c.dest) {
        const hit = allBuildings(bw).find(
          b => ['industrial', 'commercial'].includes(b.cls) && dist(buildingDoor(bw, b), c.dest!) <= 2,
        );
        if (hit) destinationIds.add(hit.id);
      }
    }
    expect(destinationIds.size).toBeGreaterThan(3);
  });
});
