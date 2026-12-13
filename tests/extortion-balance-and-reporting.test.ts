import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { issueOrder } from '../src/sim/api';
import { isBusinessOpen } from '../src/sim/businessHours';
import { beginWeekOrders, isValidAreaTarget, tickOrders } from '../src/sim/execution';
import { extortSuccessChance } from '../src/sim/execution/orderTick';
import { rtsWitnessStatements } from '../src/sim/witnessStatements';
import { Sim } from '../src/sim/sim';
import type { Building } from '../src/sim/types';
import { allBuildings, buildingDoor } from '../src/sim/world';

afterEach(() => vi.restoreAllMocks());

function fixture(seed = 404) {
  const sim = new Sim({ ...defaultGameOptions(), continuousTime: true, seed, citySize: 10, startHoods: 8 });
  sim.launchWeek();
  const w = sim.world, gang = sim.playerGang, team = w.teams[gang.teamIds[0]];
  w.minute = 10 * 60;
  w.crimes = [];
  for (const person of Object.values(w.people)) {
    if (person.role === 'police' || person.role === 'fbi') {
      person.buildingId = null;
      person.inVehicle = false;
      person.pos = { x: -1000, y: -1000 };
      person.dest = null;
      person.path = [];
      delete person.emergencyResponse;
    }
  }
  return { sim, w, gang, team };
}

type Fixture = ReturnType<typeof fixture>;

function nearbyExtortable(s: Fixture): Building[] {
  const hq = allBuildings(s.w).find(b => b.ownerGangId === s.gang.id && b.isHQ)!;
  const home = s.w.blocks[hq.blockId];
  return allBuildings(s.w).filter(building => {
    const block = s.w.blocks[building.blockId];
    return building.ownerPersonId != null && building.ownerGangId == null && building.protection == null &&
      building.state === 'trading' && isBusinessOpen(s.w, building, s.w.minute) &&
      Math.abs(block.gx - home.gx) <= 2 && Math.abs(block.gy - home.gy) <= 2 &&
      isValidAreaTarget(s.w, s.gang.id, 'extort', building);
  });
}

function prepareNearTerritory(s: Fixture, sites: Building[]): void {
  const claimed = new Set<number>();
  for (const building of allBuildings(s.w)) {
    if (building.ownerGangId === s.gang.id || building.protection?.gangId === s.gang.id) {
      claimed.add(s.w.blocks[building.blockId].layout?.mergedInto ?? building.blockId);
    }
  }
  for (const site of sites) {
    const merged = s.w.blocks[site.blockId].layout?.mergedInto ?? site.blockId;
    if (claimed.has(merged)) continue;
    const foothold = allBuildings(s.w).find(candidate =>
      candidate.id !== site.id &&
      (s.w.blocks[candidate.blockId].layout?.mergedInto ?? candidate.blockId) === merged &&
      !isValidAreaTarget(s.w, s.gang.id, 'extort', candidate));
    if (foothold) {
      foothold.ownerGangId = s.gang.id;
      claimed.add(merged);
    }
  }
  for (const site of sites) {
    const owner = s.w.people[site.ownerPersonId!];
    owner.opinion[s.gang.id] = 0;
    (owner.hostility ??= {})[s.gang.id] = 50;
    (owner.fear ??= {})[s.gang.id] = 140;
  }
}

function prepareCrew(s: Fixture, intimidation: number): void {
  for (const id of [s.team.lieutenantId, ...s.team.memberIds]) {
    s.w.people[id].skills.intimidation = intimidation;
  }
  s.team.weapons.pistol = 2;
}

function resolveAtSite(s: Fixture, site: Building, manpower: number, forcedSuccess?: boolean) {
  const { w, gang, team, sim } = s;
  for (const crew of Object.values(w.teams)) {
    crew.orderIds = [];
    crew.timeUsed = 0;
  }
  for (const id of [team.lieutenantId, ...team.memberIds]) {
    const person = w.people[id];
    person.orderId = null;
    delete person.resumeOrderId;
    person.streetOrder = null;
    person.buildingId = null;
    person.inVehicle = false;
    person.dest = null;
    person.path = [];
    person.pos = buildingDoor(w, site);
  }
  const issue = issueOrder(w, gang.id, {
    teamId: team.id,
    type: 'extort',
    buildingIds: [site.id],
    opts: { priority: true, manpower },
  });
  expect(issue.ok, JSON.stringify(issue)).toBe(true);
  beginWeekOrders(w);
  const order = w.orders[team.orderIds.at(-1)!];
  order.state = 'executing';
  order.cursor = 0;
  order.workLeft = 1;
  for (const id of order.assignedIds) {
    const actor = w.people[id];
    actor.pos = buildingDoor(w, site);
    actor.buildingId = null;
    actor.inVehicle = false;
    actor.dest = null;
    actor.path = [];
  }
  const crimeCount = w.crimes.length;
  if (forcedSuccess == null) tickOrders(w, sim.rng, 1);
  else {
    const naturalChance = sim.rng.chance.bind(sim.rng);
    let pendingSuccess: boolean | undefined = forcedSuccess;
    const chance = vi.spyOn(sim.rng, 'chance').mockImplementation(probability => {
      if (pendingSuccess != null) {
        const result = pendingSuccess;
        pendingSuccess = undefined;
        return result;
      }
      return naturalChance(probability);
    });
    tickOrders(w, sim.rng, 1);
    chance.mockRestore();
  }
  return {
    order,
    succeeded: site.protection?.gangId === gang.id,
    crimeCount: w.crimes.length - crimeCount,
    reported: w.crimes.slice(crimeCount).some(crime =>
      crime.kind === 'extort' && crime.buildingId === site.id && crime.reported),
  };
}

describe('extortion balance and quiet reporting', () => {
  it('raises compliance with extra manpower, a firearm, and owner fear, and succeeds near territory', () => {
    const s = fixture();
    const sites = nearbyExtortable(s);
    prepareNearTerritory(s, sites);
    expect(sites.length).toBeGreaterThanOrEqual(30);
    const owner = s.w.people[sites[0].ownerPersonId!];
    const lead = s.w.people[s.team.lieutenantId];
    const helpers = Object.values(s.w.people).filter(person =>
      person.role === 'hood' && person.status === 'active' && person.id !== lead.id).slice(0, 2);
    expect(helpers).toHaveLength(2);
    const [helperA, helperB] = helpers;
    lead.skills.intimidation = 3;
    helperA.skills.intimidation = 1.5;
    helperB.skills.intimidation = 1.5;
    const unarmed = new Map<number, 'pistol'>();
    const base = extortSuccessChance(s.w, s.gang.id, [lead], unarmed, sites[0], owner, buildingDoor(s.w, sites[0]));
    const extraCrew = extortSuccessChance(s.w, s.gang.id, [lead, helperA, helperB], unarmed,
      sites[0], owner, buildingDoor(s.w, sites[0]));
    const armed = extortSuccessChance(s.w, s.gang.id, [lead], new Map([[lead.id, 'pistol' as const]]),
      sites[0], owner, buildingDoor(s.w, sites[0]));
    (owner.fear ??= {})[s.gang.id] = 220;
    const frightened = extortSuccessChance(s.w, s.gang.id, [lead], unarmed,
      sites[0], owner, buildingDoor(s.w, sites[0]));
    expect(extraCrew).toBeGreaterThan(base);
    expect(armed).toBeGreaterThan(base);
    expect(frightened).toBeGreaterThan(base);

    prepareCrew(s, 2.5);
    let successes = 0;
    for (const site of sites.slice(0, 30)) {
      const outcome = resolveAtSite(s, site, 2);
      successes += Number(outcome.succeeded);
    }
    expect(successes).toBeGreaterThanOrEqual(21);
  });

  it('keeps successful counter deals quiet even with shoppers inside the shop', () => {
    const s = fixture(405), site = nearbyExtortable(s)[0];
    expect(site).toBeDefined();
    prepareNearTerritory(s, [site]);
    prepareCrew(s, 3);
    const center = s.w.lots[site.lotId].center;
    const shoppers = Object.values(s.w.people).filter(person =>
      person.role === 'citizen' && person.status === 'active' && person.id !== site.ownerPersonId).slice(0, 6);
    expect(shoppers).toHaveLength(6);
    for (const shopper of shoppers) {
      shopper.buildingId = site.id;
      shopper.pos = { ...center };
    }
    const outcome = resolveAtSite(s, site, 2, true);
    expect(outcome.succeeded).toBe(true);
    expect(outcome.crimeCount).toBe(0);
    expect(s.w.policeIds.some(id => s.w.people[id].emergencyResponse?.crimeId != null)).toBe(false);
  });

  it('limits private counter observations to the proprietor and on-duty officers at the premises', () => {
    const s = fixture(406), site = nearbyExtortable(s)[0];
    expect(site).toBeDefined();
    const owner = s.w.people[site.ownerPersonId!], lead = s.w.people[s.team.lieutenantId];
    const center = s.w.lots[site.lotId].center, door = buildingDoor(s.w, site);
    lead.buildingId = null;
    lead.pos = { ...door };
    owner.buildingId = site.id;
    owner.pos = { ...center };
    const shoppers = Object.values(s.w.people).filter(person =>
      person.role === 'citizen' && person.status === 'active' && person.id !== owner.id).slice(0, 6);
    for (const shopper of shoppers) {
      shopper.buildingId = site.id;
      shopper.pos = { ...center };
    }
    const outdoor = Object.values(s.w.people).filter(person =>
      person.role === 'citizen' && person.status === 'active' && person.id !== owner.id &&
      !shoppers.some(shopper => shopper.id === person.id)).slice(0, 6);
    for (const pedestrian of outdoor) {
      pedestrian.buildingId = null;
      pedestrian.pos = { x: door.x + 2, y: door.y };
    }
    const insideOfficer = s.w.people[s.w.policeIds[0]];
    insideOfficer.buildingId = site.id;
    insideOfficer.pos = { ...center };
    const doorOfficer = s.w.people[s.w.policeIds[1]];
    doorOfficer.buildingId = null;
    doorOfficer.pos = { x: door.x + 2, y: door.y };
    const statements = rtsWitnessStatements(s.w, s.sim.rng, {
      gangId: s.gang.id,
      perpetratorId: lead.id,
      type: 'extort',
      pos: door,
      buildingId: site.id,
      victimId: owner.id,
    }, 5);
    expect(new Set(statements.map(statement => statement.witnessId))).toEqual(
      new Set([owner.id, insideOfficer.id, doorOfficer.id]),
    );
  });

  it('rarely records nearby refusals as police complaints', () => {
    const s = fixture(407);
    const sites = nearbyExtortable(s);
    prepareNearTerritory(s, sites);
    expect(sites.length).toBeGreaterThanOrEqual(30);
    prepareCrew(s, 0.5);
    let refusals = 0, complaints = 0;
    for (const site of sites.slice(0, 30)) {
      const outcome = resolveAtSite(s, site, 1, false);
      expect(outcome.succeeded).toBe(false);
      refusals++;
      complaints += Number(outcome.reported);
    }
    expect(complaints / refusals).toBeLessThan(0.2);
  });
});
