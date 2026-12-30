import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { selectableOrderSite } from '../src/app/orderSelection';
import { defaultOptions, issueOrder, type IssueOrderInput } from '../src/sim/api';
import { businessHoursFor, isBusinessOpen, minutesUntilBusinessOpens } from '../src/sim/businessHours';
import { isValidAreaTarget } from '../src/sim/execution';
import { MINUTES_PER_SECOND, Sim } from '../src/sim/sim';
import { homeFor } from '../src/sim/systems/ambient';
import type { Building, Skills } from '../src/sim/types';
import { allBuildings, buildingDoor, dist } from '../src/sim/world';

const stub = (typeId: string, cls = 'commercial') => ({ typeId, cls }) as Pick<Building, 'typeId' | 'cls'>;
const at = (day: number, h: number, m = 0) => day * 1440 + h * 60 + m;

function fixture(seed: number, skill = 5) {
  const sim = new Sim({ ...defaultGameOptions(), seed, citySize: 10, startMoney: 100_000, startHoods: 8 });
  const w = sim.world, gang = sim.playerGang, team = w.teams[gang.teamIds[0]];
  for (const id of [team.lieutenantId, ...team.memberIds]) {
    for (const k of Object.keys(w.people[id].skills) as (keyof Skills)[]) w.people[id].skills[k] = skill;
  }
  gang.weapons.explosives = 5;
  return { sim, w, gang, team };
}
type Fx = ReturnType<typeof fixture>;

/** Issues the order at `minute` of an already running week and runs it to its end (or `cap` minutes). */
function runFrom(s: Fx, minute: number, input: Omit<IssueOrderInput, 'teamId'>, cap = 1500, each?: (w: Fx['w']) => void) {
  s.sim.launchWeek();
  s.w.minute = minute;
  const result = issueOrder(s.w, s.gang.id, { ...input, teamId: s.team.id, opts: { priority: true, manpower: 1, ...input.opts } });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  const order = s.w.orders[s.team.orderIds.at(-1)!];
  let held = false;
  let heldAt = -1;
  let heldEarly = false;
  let stateAt4am = '';
  for (let i = 0; i < cap * 4 && s.w.minute < minute + cap && !['done', 'failed'].includes(order.state); i++) {
    s.sim.advance(1 / MINUTES_PER_SECOND, 1);
    if (order.businessHold) { held = true; heldAt = s.w.minute; if (s.w.minute < minute + 20) heldEarly = true; }
    if (!stateAt4am && s.w.minute >= 4 * 60 && minute < 4 * 60) stateAt4am = order.state;
    each?.(s.w);
  }
  return { order, held, heldAt, heldEarly, stateAt4am, endMinute: s.w.minute };
}

function dayShop(s: Fx, ...types: string[]) {
  return allBuildings(s.w).find(
    b => b.ownerPersonId != null && b.state === 'trading' && (types.length ? types.includes(b.typeId) : ['retail', 'essential'].includes(businessHoursFor(b).kind)) &&
      isValidAreaTarget(s.w, s.gang.id, 'extort', b),
  );
}

describe('1930s business hours', () => {
  it('defines authentic schedules', () => {
    const w = {} as never;
    expect(isBusinessOpen(w, stub('bakers'), at(0, 12))).toBe(true);
    expect(isBusinessOpen(w, stub('bakers'), at(0, 7, 59))).toBe(false);
    expect(isBusinessOpen(w, stub('bakers'), at(5, 12))).toBe(true); // Saturday
    expect(isBusinessOpen(w, stub('bakers'), at(6, 10))).toBe(true); // Sunday essentials 09-15
    expect(isBusinessOpen(w, stub('printers'), at(6, 10))).toBe(false);
    expect(isBusinessOpen(w, stub('poolHall'), at(2, 23, 15))).toBe(true);
    expect(isBusinessOpen(w, stub('poolHall'), at(2, 23, 45))).toBe(false);
    expect(isBusinessOpen(w, stub('hotelSmall'), at(2, 3))).toBe(true);
    expect(isBusinessOpen(w, stub('jazzClub'), at(2, 1))).toBe(true); // wraps past midnight
    expect(isBusinessOpen(w, stub('jazzClub'), at(2, 5))).toBe(false);
    expect(isBusinessOpen(w, stub('jazzClub'), at(2, 16))).toBe(true);
    expect(minutesUntilBusinessOpens(w, stub('bakers'), at(0, 1, 30))).toBe(6 * 60 + 30);
    expect(minutesUntilBusinessOpens(w, stub('printers'), at(5, 19))).toBe(at(7, 8) - at(5, 19)); // closed Sunday
    for (const typeId of ['bakers', 'printers', 'cafe', 'jazzClub', 'hotelLarge', 'foundry']) {
      let windows = 0;
      for (let m = 0; m < 7 * 1440; m += 30) if (isBusinessOpen(w, stub(typeId), m) && !isBusinessOpen(w, stub(typeId), m - 30)) windows++;
      expect(windows, typeId).toBeGreaterThanOrEqual(typeId === 'hotelLarge' ? 0 : 6);
    }
  });

  it('holds proprietor orders overnight (never failing) and finishes them once the shop opens', () => {
    let proved = false;
    for (let seed = 1; seed <= 8 && !proved; seed++) {
      const s = fixture(seed);
      const site = dayShop(s);
      if (!site) continue;
      const { order, held, endMinute } = runFrom(s, 90, { type: 'extort', buildingIds: [site.id] });
      expect(held).toBe(true);
      expect(['done', 'failed']).toContain(order.state);
      // Nothing resolved while the shop was shut: the visit happened after it opened at 08:00.
      expect(endMinute).toBeGreaterThanOrEqual(8 * 60);
      const text = order.results.join(' | ');
      expect(text.includes('now pays') || order.results.some(r => r.endsWith('refused your protection.')), text).toBe(true);
      proved = true;
    }
    expect(proved).toBe(true);
  });

  it('keeps the crew waiting under the order, not failed, through the small hours', () => {
    const s = fixture(3);
    const site = dayShop(s)!;
    s.sim.launchWeek();
    s.w.minute = 90;
    expect(issueOrder(s.w, s.gang.id, { teamId: s.team.id, type: 'extort', buildingIds: [site.id], opts: { priority: true, manpower: 1 } }).ok).toBe(true);
    const order = s.w.orders[s.team.orderIds.at(-1)!];
    while (s.w.minute < 5 * 60 + 30) s.sim.advance(1 / MINUTES_PER_SECOND, 1);
    expect(order.state).toBe('waiting');
    expect(order.businessHold?.label).toMatch(/Waiting for business hours \(opens 08:00\)/);
    expect(order.results).toEqual([]);
  });

  it.each(['collectProtection', 'buyPremises'] as const)('%s also waits for the doors to open', (type) => {
    let proved = false;
    for (let seed = 1; seed <= 8 && !proved; seed++) {
      const s = fixture(seed);
      let site: Building | undefined;
      if (type === 'collectProtection') {
        site = dayShop(s);
        if (!site) continue;
        site.protection = { gangId: s.gang.id, weekly: 120, base: 120, refusing: false, grievance: 0 };
        s.w.people[site.ownerPersonId!].opinion[s.gang.id] = 0;
      } else {
        const card = { type: 'buyPremises' as const, opts: defaultOptions() };
        const hq = allBuildings(s.w).find(b => b.isHQ && b.ownerGangId === s.gang.id)!;
        site = allBuildings(s.w)
          .filter(b => b.ownerPersonId != null && b.state === 'trading' && ['retail', 'essential'].includes(businessHoursFor(b).kind) && selectableOrderSite(s.w, s.gang.id, card, b))
          .sort((a, b) => dist(s.w.lots[a.lotId].center, s.w.lots[hq.lotId].center) - dist(s.w.lots[b.lotId].center, s.w.lots[hq.lotId].center))[0];
        if (!site) continue;
      }
      const { order, held, endMinute } = runFrom(s, 90, { type, buildingIds: [site.id] });
      expect(held).toBe(true);
      expect(order.state, order.failReason ?? order.results.join(' | ')).toBe('done');
      expect(endMinute).toBeGreaterThanOrEqual(8 * 60);
      proved = true;
    }
    expect(proved).toBe(true);
  });

  it('dispatches immediately to venues that are open in the evening', () => {
    let proved = 0;
    for (const typeId of ['poolHall', 'hotelSmall']) {
      for (let seed = 1; seed <= 8; seed++) {
        const s = fixture(seed);
        const site = dayShop(s, typeId);
        if (!site) continue;
        s.w.people[site.ownerPersonId!].opinion[s.gang.id] = 80;
        const { order, heldEarly, endMinute } = runFrom(s, at(0, 21, 30), { type: 'extort', buildingIds: [site.id], opts: { manpower: 2 } }, 140);
        // Open now: dispatched at once, no overnight hold, however long the walk takes.
        expect(heldEarly).toBe(false);
        expect(order.state).not.toBe('failed');
        expect(endMinute).toBeGreaterThan(at(0, 21, 30));
        proved++;
        break;
      }
    }
    expect(proved).toBeGreaterThan(0);
  });

  it('keeps destructive actions and late-night home intimidation available at 02:30', () => {
    for (const type of ['smashUp', 'torch', 'bomb'] as const) {
      let proved = false;
      for (let seed = 1; seed <= 8 && !proved; seed++) {
        const s = fixture(seed);
        const site = dayShop(s);
        if (!site) continue;
        const { order, held, stateAt4am } = runFrom(s, at(0, 2, 30), { type, buildingIds: [site.id] }, 900);
        expect(held, type).toBe(false);
        // Still working/travelling in the small hours: never parked waiting for the shop to open.
        expect(['travelling', 'executing', ''], type).toContain(stateAt4am);
        expect(['done', 'failed'], type).toContain(order.state);
        expect(order.results.length, type).toBeGreaterThan(0);
        proved = true;
      }
      expect(proved, type).toBe(true);
    }

    let knocked = false;
    for (let seed = 1; seed <= 10 && !knocked; seed++) {
      const s = fixture(seed);
      const site = dayShop(s);
      if (!site) continue;
      const owner = s.w.people[site.ownerPersonId!];
      site.extortRefusedBy = [s.gang.id];
      s.sim.launchWeek();
      s.w.minute = at(0, 2, 30);
      const home = homeFor(s.w, owner);
      if (!home || home.id === site.id) continue;
      owner.buildingId = home.id;
      owner.pos = { ...s.w.lots[home.lotId].center };
      owner.dest = null; owner.path = [];
      expect(issueOrder(s.w, s.gang.id, { teamId: s.team.id, type: 'intimidate', buildingIds: [site.id], opts: { priority: true, manpower: 1 } }).ok).toBe(true);
      const order = s.w.orders[s.team.orderIds.at(-1)!];
      const homeDoor = buildingDoor(s.w, home), shopDoor = buildingDoor(s.w, site);
      let closestHome = Infinity;
      let closestShop = Infinity;
      for (let i = 0; i < 2800 && s.w.minute < at(0, 2, 30) + 700 && !['done', 'failed'].includes(order.state); i++) {
        s.sim.advance(1 / MINUTES_PER_SECOND, 1);
        for (const id of order.assignedIds) {
          const p = s.w.people[id];
          if (p.buildingId != null) continue;
          closestHome = Math.min(closestHome, dist(p.pos, homeDoor));
          closestShop = Math.min(closestShop, dist(p.pos, shopDoor));
        }
      }
      expect(order.businessHold).toBeUndefined();
      if (!order.results.join(' ').includes('has seen sense')) continue;
      expect(closestHome).toBeLessThan(closestShop + 1);
      expect(closestHome).toBeLessThan(20);
      expect(site.protection?.gangId).toBe(s.gang.id);
      knocked = true;
    }
    expect(knocked).toBe(true);
  });
});
