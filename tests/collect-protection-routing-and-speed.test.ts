import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { isBusinessOpenSoon } from '../src/sim/businessHours';
import { FULL_DAY_MINUTES } from '../src/sim/calendar';
import { RTS_MINUTES_PER_SECOND } from '../src/sim/constants';
import { issueOrder } from '../src/sim/api';
import { Sim } from '../src/sim/sim';
import type { Building, Order, Skills, Vec2 } from '../src/sim/types';
import { allBuildings, buildingDoor } from '../src/sim/world';

const START_OF_BUSINESS = 9 * 60;

function fixture() {
  const sim = new Sim({ ...defaultGameOptions(), seed: 404, citySize: 10, startMoney: 100_000, startHoods: 8 });
  const w = sim.world, gang = sim.playerGang, team = w.teams[gang.teamIds[0]];
  for (const id of [team.lieutenantId, ...team.memberIds]) {
    const person = w.people[id];
    for (const skill of Object.keys(person.skills) as (keyof Skills)[]) person.skills[skill] = 5;
    person.loyalty = 100;
  }
  return { sim, w, gang, team };
}

function protect(gangId: number, sites: Building[]): void {
  for (const site of sites) {
    site.state = 'trading';
    site.protection = { gangId, weekly: 80, base: 80, refusing: false, grievance: 0 };
  }
}

function placeCrew(w: ReturnType<typeof fixture>['w'], teamId: number, pos: Vec2): void {
  const team = w.teams[teamId];
  for (const id of [team.lieutenantId, ...team.memberIds]) {
    const person = w.people[id];
    if (!person || person.status !== 'active') continue;
    person.buildingId = null;
    person.inVehicle = false;
    person.pos = { ...pos };
    person.dest = null;
    person.path = [];
  }
}

function issueLive(
  s: ReturnType<typeof fixture>,
  type: 'collectProtection' | 'adjustProtection',
  sites: Building[],
  startAt: Building,
): Order {
  s.sim.launchWeek();
  s.w.minute = START_OF_BUSINESS;
  placeCrew(s.w, s.team.id, buildingDoor(s.w, startAt));
  const result = issueOrder(s.w, s.gang.id, {
    teamId: s.team.id,
    type,
    buildingIds: sites.map(site => site.id),
    opts: { priority: true, manpower: 1, protectionLevel: 1.5 },
  });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  return s.w.orders[s.team.orderIds.at(-1)!];
}

function daytimePremises(w: ReturnType<typeof fixture>['w']): Building[] {
  return allBuildings(w).filter(b =>
    b.state === 'trading' && b.cls !== 'empty' && !b.isHQ && isBusinessOpenSoon(w, b, START_OF_BUSINESS));
}

function manhattan(a: Vec2, b: Vec2): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function areaTriple(s: ReturnType<typeof fixture>): [Building, Building, Building] {
  const byCoords = new Map(s.w.blocks.map(block => [`${block.gx},${block.gy}`, block]));
  const sites = daytimePremises(s.w);
  for (const base of s.w.blocks) {
    if (base.layout?.mergedInto != null) continue;
    const far = byCoords.get(`${base.gx + 3},${base.gy}`);
    const near = byCoords.get(`${base.gx},${base.gy + 1}`);
    if (!far || !near) continue;
    const nearA = sites.find(b => b.blockId === base.id);
    const far3Blocks = sites.find(b => b.blockId === far.id);
    const nearB = sites.find(b => b.blockId === near.id);
    if (nearA && far3Blocks && nearB) return [nearA, far3Blocks, nearB];
  }
  throw new Error('Could not find daytime premises across the required three-block pattern.');
}

function areaOrder(s: ReturnType<typeof fixture>, ids: number[]): Order {
  const result = issueOrder(s.w, s.gang.id, {
    teamId: s.team.id,
    type: 'collectProtection',
    buildingIds: ids,
    opts: { priority: true, manpower: 1 },
  });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  return s.w.orders[s.team.orderIds.at(-1)!];
}

describe('protection collection duration and area routing', () => {
  it.each([
    ['collectProtection', 5],
    ['adjustProtection', 9],
  ] as const)('%s uses a short counter visit', (type, maxMinutes) => {
    const s = fixture();
    const site = daytimePremises(s.w)[0];
    expect(site).toBeDefined();
    protect(s.gang.id, [site]);
    placeCrew(s.w, s.team.id, buildingDoor(s.w, site));
    const incomeBefore = s.gang.finances!.income.protection;
    const weeklyFee = site.protection!.weekly;
    const order = issueLive(s, type, [site], site);

    let executingAt: number | null = null;
    for (let i = 0; i < 12 && !['done', 'failed'].includes(order.state); i++) {
      s.sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
      if (executingAt == null && order.state === 'executing') executingAt = s.w.minute;
    }

    expect(order.state, order.failReason ?? order.results.join(' ')).toBe('done');
    expect(executingAt).not.toBeNull();
    expect(s.w.minute - executingAt!).toBeLessThanOrEqual(maxMinutes);
    if (type === 'collectProtection') {
      expect(s.gang.finances!.income.protection - incomeBefore).toBe(weeklyFee);
    } else {
      expect(site.protection!.weekly).toBe(Math.round(site.protection!.base * 1.5));
    }
  });

  it('routes a scrambled three-block collection by nearby block before the distant stop', () => {
    const s = fixture();
    const [nearA, far3Blocks, nearB] = areaTriple(s);
    protect(s.gang.id, [nearA, far3Blocks, nearB]);
    s.sim.launchWeek();
    s.w.minute = START_OF_BUSINESS;
    const start = buildingDoor(s.w, nearA);
    placeCrew(s.w, s.team.id, start);
    const order = areaOrder(s, [nearA.id, far3Blocks.id, nearB.id]);

    expect(order.targetBuildingIds).toEqual([nearA.id, nearB.id, far3Blocks.id]);
    expect([...order.targetBuildingIds].sort((a, b) => a - b)).toEqual(
      [nearA.id, far3Blocks.id, nearB.id].sort((a, b) => a - b),
    );
    const routedDistance =
      manhattan(start, buildingDoor(s.w, nearA)) +
      manhattan(buildingDoor(s.w, nearA), buildingDoor(s.w, nearB)) +
      manhattan(buildingDoor(s.w, nearB), buildingDoor(s.w, far3Blocks));
    const scrambledDistance =
      manhattan(start, buildingDoor(s.w, nearA)) +
      manhattan(buildingDoor(s.w, nearA), buildingDoor(s.w, far3Blocks)) +
      manhattan(buildingDoor(s.w, far3Blocks), buildingDoor(s.w, nearB));
    expect(routedDistance).toBeLessThan(scrambledDistance);

    const visited: number[] = [];
    for (let i = 0; i < FULL_DAY_MINUTES && !['done', 'failed'].includes(order.state); i++) {
      const currentStop = order.targetBuildingIds[order.cursor];
      const completed = order.completedTargets;
      s.sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
      if (order.completedTargets > completed) visited.push(currentStop);
    }
    expect(order.state, order.failReason ?? order.results.join(' ')).toBe('done');
    expect(visited).toEqual([nearA.id, nearB.id, far3Blocks.id]);
  });

  it('visits open daytime stops before holding cleanly for a closed speakeasy', () => {
    const s = fixture();
    const speakeasy = daytimePremises(s.w).find(b => b.typeId !== 'speakeasy');
    expect(speakeasy).toBeDefined();
    speakeasy!.typeId = 'speakeasy';
    const shops = daytimePremises(s.w).filter(b => b.id !== speakeasy!.id);
    let pair: [Building, Building] | undefined;
    let bestTotal = Infinity;
    for (const first of shops) {
      const firstDoor = buildingDoor(s.w, first);
      const nightDoor = buildingDoor(s.w, speakeasy!);
      const firstToNight = manhattan(firstDoor, nightDoor) - (first.blockId === speakeasy!.blockId ? 6 : 0);
      for (const next of shops) {
        if (next.id === first.id) continue;
        const nextDoor = buildingDoor(s.w, next);
        const firstToNext = manhattan(firstDoor, nextDoor) - (first.blockId === next.blockId ? 6 : 0);
        if (firstToNext <= firstToNight || firstToNext > 500) continue;
        if (firstToNight + firstToNext < bestTotal) {
          pair = [first, next];
          bestTotal = firstToNight + firstToNext;
        }
      }
    }
    expect(pair).toBeDefined();
    const [openA, openB] = pair!;
    protect(s.gang.id, [openA, speakeasy!, openB]);
    const order = issueLive(s, 'collectProtection', [openA, speakeasy!, openB], openA);
    expect(order.targetBuildingIds).toEqual([openA.id, speakeasy!.id, openB.id]);

    const visited: number[] = [];
    for (let i = 0; i < FULL_DAY_MINUTES && order.state !== 'waiting' && order.state !== 'done' && order.state !== 'failed'; i++) {
      const currentStop = order.targetBuildingIds[order.cursor];
      const completed = order.completedTargets;
      s.sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
      if (order.completedTargets > completed) visited.push(currentStop);
    }
    expect(visited).toEqual([openA.id, openB.id]);
    expect(order.state).toBe('waiting');
    expect(order.targetBuildingIds).toEqual([openA.id, openB.id, speakeasy!.id]);
    expect(order.businessHold?.label).toMatch(/opens 16:00/);
  });
});
