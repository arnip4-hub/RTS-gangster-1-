import { describe, expect, it } from 'vitest';
import { defaultGameOptions, newCampaignOptions } from '../src/app/newGame';
import { BURNING_TIMING } from '../src/sim/burningEscape';
import { CELL, RTS_MINUTES_PER_SECOND } from '../src/sim/constants';
import { peopleList } from '../src/sim/entityLists';
import { burnBuilding, destroyBuilding } from '../src/sim/execution';
import { Sim } from '../src/sim/sim';
import { homeFor, officialCivicOffice, tickAmbient } from '../src/sim/systems/ambient';
import { startBuildingEmergency, tickBuildingEmergencies } from '../src/sim/systems/buildingEmergency';
import { tickStreetOrders } from '../src/sim/systems/street';
import { allocateWeapons } from '../src/sim/weapons';
import { allBuildings, buildingDoor, dist } from '../src/sim/world';

const secs = (s: number) => s * RTS_MINUTES_PER_SECOND;

describe('Official arson/bomb priority, indestructible civic landmarks, 24h schedules & local homes', () => {
  it('evaluates 100% of officials ahead of 10 sleeping citizens under crowd cap, and ambushes surviving flushed officials on the steps', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 404, citySize: 12 });
    sim.launchWeek();
    const w = sim.world;
    w.minute = 2 * 60 + 30; // 02:30 AM

    const apartment =
      allBuildings(w).find((b) => b.typeId === 'tenementRich' && b.state !== 'destroyed') ??
      allBuildings(w).find((b) => b.cls === 'tenement' && b.state !== 'destroyed')!;
    const aptCenter = w.lots[apartment.lotId].center;

    // Seat 10 sleeping ambient citizens (with lower/varied IDs) inside the apartment building...
    const citizens = peopleList(w)
      .filter((p) => p.role === 'citizen' && p.status === 'active')
      .slice(0, 10);
    expect(citizens).toHaveLength(10);
    for (const c of citizens) {
      c.buildingId = apartment.id;
      c.pos = { ...aptCenter };
      c.inVehicle = false;
      c.dest = null;
      c.path = [];
    }

    // ...alongside the Mayor, Police Chief, and a District Attorney!
    const mayor = w.people[w.mayorId];
    const chief = w.people[w.policeChiefId];
    const da = w.people[w.daIds[0]];
    const officials = [mayor, chief, da];
    for (const off of officials) {
      off.buildingId = apartment.id;
      off.pos = { ...aptCenter };
      off.inVehicle = false;
      off.dest = null;
      off.path = [];
    }

    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    team.weapons.tommy = 1;
    const crewIds = [team.lieutenantId, ...team.memberIds];
    const armed = allocateWeapons(w);
    const triggerman = w.people[crewIds.find((id) => armed.has(id)) ?? team.lieutenantId];
    const door = buildingDoor(w, apartment);
    triggerman.buildingId = null;
    triggerman.inVehicle = false;
    triggerman.pos = { x: door.x + 4, y: door.y };

    // Trigger non-fatal fire flush (`forceFatal = false`) so surviving officials stumble out onto the steps!
    const evaluated = startBuildingEmergency(w, sim.rng, apartment, 'fire', 0, triggerman, false);
    burnBuilding(w, apartment);

    // All 3 officials MUST be evaluated and flushed outdoors (`buildingId === null`), while generic citizens cap at 3!
    for (const off of officials) {
      expect(evaluated).toContain(off);
      expect(off.buildingId).toBeNull();
      expect(off.burningEscape?.week).toBe(w.week);
    }
    expect(evaluated.filter((p) => p.role === 'citizen').length).toBeLessThanOrEqual(3);

    // Advance 2 ticks with the armed attacker stationed outside (<= 32m): surviving flushed officials are cut down on the steps!
    const loadout = allocateWeapons(w);
    w.minute += 2;
    tickStreetOrders(w, sim.rng, 1, loadout);

    expect(mayor.status).toBe('dead');
    expect(chief.status).toBe('dead');
    expect(da.status).toBe('dead');
    expect(w.news.some((n) => n.headline.startsWith('CITY SHOCKED:'))).toBe(true);
  });

  it('clamps bombed/torched civic landmarks (cityHall, policeHQ) at damaged (never destroyed) and executes clean official succession', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 515, citySize: 12 });
    sim.launchWeek();
    const w = sim.world;
    w.minute = 12 * 60; // 12:00 PM midday

    const cityHall = allBuildings(w).find((b) => b.typeId === 'cityHall')!;
    const policeHQ = allBuildings(w).find((b) => b.typeId === 'policeHQ')!;
    expect(cityHall).toBeDefined();
    expect(policeHQ).toBeDefined();

    const oldMayor = w.people[w.mayorId];
    const oldChief = w.people[w.policeChiefId];
    const oldFbiHead = w.people[w.fbiHeadId];

    oldMayor.buildingId = cityHall.id;
    oldMayor.pos = { ...w.lots[cityHall.lotId].center };
    oldMayor.dest = null;
    oldMayor.path = [];
    oldMayor.inVehicle = false;

    oldChief.buildingId = policeHQ.id;
    oldChief.pos = { ...w.lots[policeHQ.lotId].center };
    oldChief.dest = null;
    oldChief.path = [];
    oldChief.inVehicle = false;

    oldFbiHead.buildingId = cityHall.id;
    oldFbiHead.pos = { ...w.lots[cityHall.lotId].center };
    oldFbiHead.dest = null;
    oldFbiHead.path = [];
    oldFbiHead.inVehicle = false;

    const bomber = w.people[w.teams[sim.playerGang.teamIds[0]].lieutenantId];

    // Bomb City Hall TWICE and torch Police HQ: landmarks MUST clamp to `'damaged'`, NEVER `'destroyed'`!
    const cityHallVictims = startBuildingEmergency(w, sim.rng, cityHall, 'explosion', 0, bomber, true);
    destroyBuilding(w, cityHall);
    destroyBuilding(w, cityHall);
    expect(cityHall.state).toBe('damaged');
    expect(cityHall.state).not.toBe('destroyed');
    expect(cityHallVictims).toContain(oldMayor);
    expect(cityHallVictims).toContain(oldFbiHead);

    const policeHqVictims = startBuildingEmergency(w, sim.rng, policeHQ, 'fire', 0, bomber, true);
    burnBuilding(w, policeHQ);
    expect(policeHQ.state).toBe('damaged');
    expect(policeHQ.fireWeek).toBe(w.week);
    expect(policeHqVictims).toContain(oldChief);

    // Advance past burning-escape fatality completion so the officials perish from the blast/fire.
    const fatalDone = Math.ceil(secs(BURNING_TIMING.flee + BURNING_TIMING.death)) + 3;
    w.minute += fatalDone;
    tickBuildingEmergencies(w, sim.rng, fatalDone);

    expect(oldMayor.status).toBe('dead');
    expect(oldChief.status).toBe('dead');
    expect(oldFbiHead.status).toBe('dead');
    expect(w.election.active).toBe(true);
    expect(w.election.candidates.length).toBeGreaterThanOrEqual(2);
    expect(w.news.some((n) => n.headline.includes('CITY SHOCKED:') && n.headline.includes('MAYOR'))).toBe(true);

    // Finish week settlement: new Police Chief and new Bureau Director swear in, and civic landmarks repair cleanly!
    sim.finishWeek();
    expect(w.people[w.policeChiefId].id).not.toBe(oldChief.id);
    expect(w.people[w.policeChiefId].status).toBe('active');
    expect(w.people[w.fbiHeadId].id).not.toBe(oldFbiHead.id);
    expect(w.people[w.fbiHeadId].status).toBe('active');
    expect(cityHall.state).toBe('trading');
    expect(policeHQ.state).toBe('trading');
    expect(() => Sim.fromSave(structuredClone(w))).not.toThrow();
  });

  it('follows a 24-hour official schedule: civic office at midday (12:00) and upscale residence late at night (02:30)', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 618, citySize: 12 });
    sim.launchWeek();
    const w = sim.world;

    const officials = [
      w.people[w.mayorId],
      w.people[w.policeChiefId],
      w.people[w.daIds[0]],
      w.people[w.judgeIds[0]],
    ];

    // Teleport the officials to the doors of their civic offices shortly before noon, so the
    // schedule (not travel time) is what is under test: they are inside their office at 12:00.
    w.minute = 11 * 60 + 55;
    for (const off of officials) {
      const office = officialCivicOffice(w, off)!;
      expect(office).toBeDefined();
      off.buildingId = null;
      off.inVehicle = false;
      off.dest = null;
      off.path = [];
      off.pos = buildingDoor(w, office);
    }
    for (let m = 0; m < 5; m++) {
      w.minute++;
      tickAmbient(w, sim.rng, 1);
    }
    expect(w.minute).toBe(12 * 60);
    for (const off of officials) {
      const expectedOffice = officialCivicOffice(w, off)!;
      expect(off.buildingId).toBe(expectedOffice.id);
    }

    // Late at night (02:30 AM Tuesday) they retire indoors at their assigned upscale home.
    w.minute = 24 * 60 + 145;
    for (const off of officials) {
      const home = homeFor(w, off)!;
      expect(home).toBeDefined();
      off.buildingId = null;
      off.inVehicle = false;
      off.dest = null;
      off.path = [];
      off.pos = buildingDoor(w, home);
    }
    for (let m = 0; m < 5; m++) {
      w.minute++;
      tickAmbient(w, sim.rng, 1);
    }
    expect(w.minute).toBe(24 * 60 + 150);
    for (const off of officials) {
      expect(off.buildingId).toBe(homeFor(w, off)!.id);
    }
  });

  it('assigns >= 90% of shopkeepers and citizens to neighborhood-local homes (<= 6 blocks) on an original 40x32 city', () => {
    const sim = new Sim({ ...newCampaignOptions(), seed: 404 });
    const w = sim.world;
    const spawnPositions = new Map<number, { x: number; y: number }>();
    for (const p of peopleList(w)) {
      spawnPositions.set(p.id, { ...p.pos });
    }

    const ownerDistsBlocks: number[] = [];
    for (const b of allBuildings(w)) {
      if (b.ownerPersonId == null) continue;
      const owner = w.people[b.ownerPersonId];
      if (!owner || owner.role !== 'owner') continue;
      const home = homeFor(w, owner);
      expect(home).toBeDefined();
      const dBlocks = dist(w.lots[b.lotId].center, w.lots[home!.lotId].center) / CELL;
      ownerDistsBlocks.push(dBlocks);
    }
    expect(ownerDistsBlocks.length).toBeGreaterThan(200);
    ownerDistsBlocks.sort((a, b) => a - b);
    const ownersWithin6 = ownerDistsBlocks.filter((d) => d <= 6).length / ownerDistsBlocks.length;
    const ownerMedian = ownerDistsBlocks[Math.floor(ownerDistsBlocks.length / 2)];
    expect(ownersWithin6).toBeGreaterThanOrEqual(0.9);
    expect(ownerMedian).toBeLessThanOrEqual(3.5);

    const citizenDistsBlocks: number[] = [];
    for (const p of peopleList(w)) {
      if (p.role !== 'citizen') continue;
      const home = homeFor(w, p);
      expect(home).toBeDefined();
      const spawn = spawnPositions.get(p.id)!;
      const dBlocks = dist(spawn, w.lots[home!.lotId].center) / CELL;
      citizenDistsBlocks.push(dBlocks);
    }
    expect(citizenDistsBlocks.length).toBeGreaterThan(1000);
    const citizensWithin6 = citizenDistsBlocks.filter((d) => d <= 6).length / citizenDistsBlocks.length;
    expect(citizensWithin6).toBeGreaterThanOrEqual(0.9);
  });
});
