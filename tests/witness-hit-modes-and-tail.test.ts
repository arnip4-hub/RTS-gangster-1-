import './ambush-diplomacy.suite';
import './car-gunfire.suite';
import './contact-distance.suite';
import './drive-by.suite';
import './street-kill.suite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { streetPersonVisible } from '../src/render/characterPresentation';
import { cancelOrder, issueOrder, issueStreetOrder } from '../src/sim/api';
import { CELL } from '../src/sim/constants';
import { isCoastClearForHit, isFortifiedLawBuilding, resolveHitApproach, vantagePoint } from '../src/sim/hitTactics';
import { Sim } from '../src/sim/sim';
import { pavementBeside } from '../src/sim/vehicleNavigation';
import type { Building, Person } from '../src/sim/types';
import { allBuildings, buildingDoor, dist } from '../src/sim/world';
import { HitPlanBody } from '../src/ui/HitPlanModal';

function setup(seed = 8104) {
  const sim = new Sim({ ...defaultGameOptions(), seed, citySize: 10, continuousTime: true });
  sim.launchWeek();
  const w = sim.world, gang = sim.playerGang;
  for (const g of Object.values(w.gangs)) for (const tid of g.teamIds) {
    const team = w.teams[tid];
    for (const oid of [...(team?.orderIds ?? [])]) cancelOrder(w, oid);
    if (team) { team.orderIds = []; team.timeUsed = 0; }
  }
  const team = w.teams[gang.teamIds[0]!]!;
  const hood = w.people[team.memberIds[0]!]!;
  hood.skills.firearms = 5; hood.skills.driving = 5;
  gang.weapons.pistol = Math.max(gang.weapons.pistol ?? 0, 3);
  const witness = Object.values(w.people).find((p) => p.role === 'clergy' && p.status === 'active')!; // clergy stay put indoors in the ambient routine
  return { sim, w, gang, team, hood, witness };
}
const pin = (p: Person, x: number, y: number, buildingId: number | null) => {
  p.buildingId = buildingId; p.pos = { x, y }; p.dest = null; p.path = []; p.inVehicle = false;
};

describe('witness hit modes', () => {
  it('Go Inside: a hitman breaches an ordinary building, kills within 35 minutes and re-emerges', () => {
    const s = setup();
    const shop = allBuildings(s.w).find((b) => b.cls === 'commercial' && b.state === 'trading')!;
    const door = buildingDoor(s.w, shop), centre = s.w.lots[shop.lotId].center;
    expect(isFortifiedLawBuilding(shop)).toBe(false);
    expect(resolveHitApproach(s.w, undefined, { ...s.witness, buildingId: shop.id })).toBe('breach');
    pin(s.hood, door.x + 4, door.y, null);
    pin(s.witness, centre.x, centre.y, shop.id);
    expect(issueStreetOrder(s.w, s.gang.id, [s.hood.id], 'kill', s.witness.id, null, { hitApproach: 'breach' }).ok).toBe(true);
    let hidden = false, minutes = 0;
    while (s.witness.status !== 'dead' && minutes < 35) {
      if (s.witness.status === 'active') pin(s.witness, centre.x, centre.y, shop.id);
      s.sim.advance(1, 1); minutes++;
      if (s.hood.streetOrder?.indoorBreachLeft != null && !streetPersonVisible(s.hood, null)) hidden = true;
    }
    expect(s.witness.status).toBe('dead');
    expect(hidden).toBe(true);
    expect(s.w.crimes.some((c) => c.victimId === s.witness.id && c.buildingId === shop.id)).toBe(true);
    expect(s.hood.buildingId).toBeNull();
    expect(streetPersonVisible(s.hood, null) || s.hood.streetOrder == null).toBe(true);
  });

  it('Stakeout & Tail: waits outside the police HQ, tails while police are near, strikes only when clear', () => {
    const s = setup();
    const hq = allBuildings(s.w).find((b) => b.typeId === 'policeHQ') as Building;
    const door = buildingDoor(s.w, hq), centre = s.w.lots[hq.lotId].center;
    const dir = door.x < (s.w.gridW * 54) / 2 ? 1 : -1;
    const cop = s.w.people[s.w.policeIds[0]!]!;
    expect(resolveHitApproach(s.w, 'breach', { ...s.witness, buildingId: hq.id })).toBe('stakeoutTail');
    const hoodStart = vantagePoint(door, { x: door.x + dir * 200, y: door.y }, 32);
    pin(s.hood, hoodStart.x, hoodStart.y, null);
    pin(s.witness, centre.x, centre.y, hq.id);
    pin(cop, door.x + dir * 15, door.y, null);
    expect(issueStreetOrder(s.w, s.gang.id, [s.hood.id], 'kill', s.witness.id, null, { hitApproach: 'breach' }).ok).toBe(true);
    // A: inside the HQ - discreet stakeout, never breached.
    for (let i = 0; i < 12; i++) {
      pin(s.witness, centre.x, centre.y, hq.id); pin(cop, door.x + dir * 15, door.y, null);
      s.sim.advance(1, 1);
      expect(s.witness.status).toBe('active');
      expect(s.hood.buildingId).toBeNull();
      expect(dist(s.hood.pos, door)).toBeGreaterThanOrEqual(14);
    }
    // B: out on the street within reach of the station and a beat cop - tailing, no shots.
    const near = { x: door.x + dir * 25, y: door.y };
    expect(isCoastClearForHit(s.w, near, [s.hood.id]).clear).toBe(false);
    for (let i = 0; i < 15; i++) {
      pin(s.witness, near.x, near.y, null); pin(cop, near.x + 8, near.y, null);
      s.sim.advance(1, 1);
      expect(s.witness.status).toBe('active');
      expect(s.witness.hp).toBeGreaterThanOrEqual(100);
    }
    expect(s.hood.streetOrder?.shadowing).toBe(true);
    // C: clear of the station and every officer - the strike comes.
    const spots = [70, 90, 120, 160].flatMap((d) => [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy]) => ({ x: door.x + dx * d, y: door.y + dy * d })))
      .filter((p) => p.x > 20 && p.y > 20 && p.x < s.w.gridW * 54 - 20 && p.y < s.w.gridH * 54 - 20);
    const clear = spots.find((p) => isCoastClearForHit(s.w, p, [s.hood.id]).clear)!;
    expect(clear).toBeDefined();
    const farCop = { x: door.x - dir * 200, y: door.y + 200 };
    const corners = [
      { x: CELL, y: CELL },
      { x: (s.w.gridW - 1) * CELL, y: CELL },
      { x: CELL, y: (s.w.gridH - 1) * CELL },
      { x: (s.w.gridW - 1) * CELL, y: (s.w.gridH - 1) * CELL },
    ];
    const remote = corners.sort((a, b) => dist(b, clear) - dist(a, clear))[0];
    const otherCops = s.w.policeIds.filter((id) => id !== cop.id).map((id) => s.w.people[id]!);
    expect(isCoastClearForHit(s.w, clear, [s.hood.id]).clear).toBe(true);
    for (let i = 0; i < 90 && s.witness.status === 'active'; i++) {
      pin(cop, farCop.x, farCop.y, null);
      for (const officer of otherCops) pin(officer, remote.x, remote.y, null);
      if (s.witness.status === 'active') pin(s.witness, clear.x, clear.y, null);
      s.sim.advance(1, 1);
    }
    expect(s.witness.status).toBe('dead');
  });

  it('Drive-By: holds fire beside a police officer, then fires from the car once the street is clear', () => {
    const s = setup(8104);
    const rival = Object.values(s.w.gangs).find((g) => !g.isPlayer && !g.eliminated)!;
    s.team.vehicles.speedster = 1; s.team.weapons.tommy = 2;
    const rivalTeam = s.w.teams[rival.teamIds[0]!]!;
    const victim = s.w.people[rivalTeam.lieutenantId]!;
    const cop = s.w.people[s.w.policeIds[0]!]!;
    const hq = allBuildings(s.w).find((b) => b.ownerGangId === s.gang.id && b.isHQ)!;
    const base = buildingDoor(s.w, hq);
    const spot = pavementBeside(s.w, { x: base.x + 12, y: base.y });
    s.gang.knownPeople.push(victim.id);
    const police = s.w.policeIds.map((id) => s.w.people[id]!).filter((p) => p.id !== cop.id);
    const hold = () => {
      pin(victim, spot.x, spot.y, null); victim.status = 'active'; victim.hp = 85;
      for (const p of police) if (dist(p.pos, spot) < 60) pin(p, spot.x + 400, spot.y + 400, null);
    };
    hold();
    expect(issueOrder(s.w, s.gang.id, { teamId: s.team.id, type: 'driveBy', personId: victim.id, opts: { manpower: 2 } }).ok).toBe(true);
    const order = s.w.orders[s.team.orderIds.at(-1)!]!;
    // With an officer ten metres from the target the car never fires.
    for (let i = 0; i < 25 && order.state !== 'done' && order.state !== 'failed'; i++) {
      hold(); pin(cop, spot.x + 10, spot.y, null);
      s.sim.advance(1, 1);
    }
    expect(s.w.crimes.some((c) => c.kind === 'driveBy' && c.victimId === victim.id)).toBe(false);
    // Officer walks away - volley from inside the car.
    let firedFromCar = false;
    for (let i = 0; i < 150 && order.state !== 'done' && order.state !== 'failed'; i++) {
      hold(); pin(cop, spot.x + 500, spot.y + 500, null);
      s.sim.advance(1, 1);
      if (order.state === 'executing') firedFromCar = order.assignedIds.every((id) => s.w.people[id]!.inVehicle);
    }
    // This test covers when the order resolves and whether it fires from the car,
    // not the random combat roll. A genuine miss is valid; dispatch, transport,
    // targeting or timeout failures must still fail the test.
    expect(['done', 'failed'], order.failReason ?? order.results.join('; ')).toContain(order.state);
    expect(firedFromCar, order.failReason ?? order.results.join('; ')).toBe(true);
    expect(s.w.crimes.some((c) => c.kind === 'driveBy' && c.victimId === victim.id)).toBe(true);
    if (order.state === 'failed') {
      expect(order.failReason).toContain('dove behind cover');
    } else {
      expect(order.failReason).toBeNull();
    }
  });

  it('Hit Plan modal: shows the target location, disables Go Inside inside a police HQ and recommends Stakeout & Tail', () => {
    const s = setup();
    const hq = allBuildings(s.w).find((b) => b.typeId === 'policeHQ') as Building;
    pin(s.witness, s.w.lots[hq.lotId].center.x, s.w.lots[hq.lotId].center.y, hq.id);
    const html = renderToStaticMarkup(createElement(HitPlanBody, { world: s.w, gangId: s.gang.id, targetId: s.witness.id, method: 'stakeoutTail', onMethod() {} }));
    expect(html).toContain('Inside Police Headquarters');
    expect(html).toContain('Guarded law facility');
    expect(html).toMatch(/Stakeout &amp; Tail[^<]*recommended/);
    expect(html).toMatch(/aria-checked="true"[^>]*>(?:(?!<button).)*Stakeout/s);
    expect(html).toMatch(/disabled=""[^>]*>\s*<b>1\. Go Inside/);
  });
});
