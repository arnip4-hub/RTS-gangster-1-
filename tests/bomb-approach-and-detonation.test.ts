import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { useGame } from '../src/app/store';
import { issueOrder } from '../src/sim/api';
import { DRIVE_MIN_DISTANCE, RTS_MINUTES_PER_SECOND } from '../src/sim/constants';
import { presentationEvents } from '../src/sim/presentationEvents';
import { Sim } from '../src/sim/sim';
import { allBuildings, buildingDoor, dist } from '../src/sim/world';

afterEach(() => vi.restoreAllMocks());

function setupCarBombJob(seed = 808) {
  useGame.getState().startGame({ ...defaultGameOptions(), seed, citySize: 12, startHoods: 4 });
  const sim = useGame.getState().sim!;
  const w = sim.world;
  const gang = sim.playerGang;
  const team = w.teams[gang.teamIds[0]];
  team.vehicles = { coupe: 1, truck: 0, speedster: 0 };
  team.weapons.explosives = 2;

  while (team.memberIds.length > 1) {
    const extraId = team.memberIds.pop()!;
    w.people[extraId].teamId = null;
    gang.poolIds.push(extraId);
  }
  const crewIds = [team.lieutenantId, ...team.memberIds];
  for (const id of crewIds) {
    w.people[id].skills.explosives = 5;
    w.people[id].skills.driving = 4;
  }

  const hq = allBuildings(w).find((b) => b.ownerGangId === gang.id && b.isHQ)!;
  const hqDoor = buildingDoor(w, hq);
  for (const id of crewIds) {
    const p = w.people[id];
    p.pos = { ...hqDoor };
    p.inVehicle = false;
    delete p.vehicleKey;
  }

  const target = allBuildings(w).find(
    (b) =>
      b.cls === 'commercial' &&
      b.ownerGangId !== gang.id &&
      b.state === 'trading' &&
      dist(buildingDoor(w, b), hqDoor) > DRIVE_MIN_DISTANCE + 80,
  )!;
  const targetDoor = buildingDoor(w, target);

  // Force the getaway car to park down the kerb from the target's front door using a valid rival cache vehicle.
  const rival = Object.values(w.gangs).find((g) => !g.isPlayer)!;
  rival.vehicles.coupe = Math.max(1, rival.vehicles.coupe ?? 0);
  (w.vehicleFleet ??= {})[`cache:${rival.id}:coupe:0`] = {
    kind: 'coupe',
    gangId: rival.id,
    teamId: null,
    staffId: null,
    slot: 0,
    pos: { x: targetDoor.x, y: targetDoor.y },
    driverId: null,
    occupantIds: [],
    orderId: null,
    destination: null,
    boarding: false,
    returning: false,
  };

  return { sim, w, gang, team, crewIds, target, targetDoor };
}

describe('Car-borne Bomb approach, fuse getaway & premature-blast lethality', () => {
  it('walks bombers from the parked car right up to the building door to plant the fuse, sprints them back to the getaway car, and levels the building', () => {
    const { sim, w, gang, team, crewIds, target, targetDoor } = setupCarBombJob(808);

    const res = issueOrder(w, gang.id, {
      teamId: team.id,
      type: 'bomb',
      buildingIds: [target.id],
      opts: { manpower: 2 },
    });
    expect(res.ok).toBe(true);
    const order = w.orders[team.orderIds.at(-1)!];

    let sawApproachAtDoor = false;
    let sawGetawaySprint = false;
    for (let m = 0; m < 300 && !['done', 'failed'].includes(order.state); m++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
      if (order.state === 'executing') {
        if (!order.fusePlanted && crewIds.every((id) => dist(w.people[id].pos, targetDoor) > 6)) {
          expect(target.state).toBe('trading');
        }
        if (crewIds.every((id) => !w.people[id].inVehicle && dist(w.people[id].pos, targetDoor) <= 3.5)) {
          sawApproachAtDoor = true;
        }
        if (order.getawayToVehicle && order.fusePlanted) {
          sawGetawaySprint = true;
          expect(target.state).toBe('trading');
          const roundTrip = Sim.fromSave(structuredClone(w));
          expect(roundTrip.world.orders[order.id].getawayToVehicle).toBe(true);
          expect(roundTrip.world.orders[order.id].fusePlanted).toBe(true);
        }
      }
    }

    expect(sawApproachAtDoor).toBe(true);
    expect(sawGetawaySprint).toBe(true);
    expect(order.state).toBe('done');
    expect(target.state).toBe('destroyed');
    expect(team.weapons.explosives).toBe(1);

    const car = w.vehicleFleet![`team:${team.id}:coupe:0`];
    expect(car.returning).toBe(true);
    expect(car.occupantIds.sort()).toEqual([...crewIds].sort());
    expect(crewIds.every((id) => w.people[id].inVehicle)).toBe(true);
  });

  it('kills the bomber at the building front if the bomb goes off early, while any surviving partner flees in the getaway car', () => {
    const { sim, w, gang, team, target, targetDoor } = setupCarBombJob(911);

    const res = issueOrder(w, gang.id, {
      teamId: team.id,
      type: 'bomb',
      buildingIds: [target.id],
      opts: { manpower: 2 },
    });
    expect(res.ok).toBe(true);
    const order = w.orders[team.orderIds.at(-1)!];

    for (let m = 0; m < 240 && order.state !== 'executing'; m++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    }
    expect(order.state).toBe('executing');
    const [leadId, partnerId] = order.assignedIds;

    vi.spyOn(sim.rng, 'chance').mockReturnValue(false);
    for (let m = 0; m < 120 && order.state === 'executing'; m++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    }

    expect(order.state).toBe('failed');
    expect(order.failReason).toBe('The bomb went off early.');
    expect(target.state).toBe('trading');

    // Premature blast happened at the building front (never back at the parked car) and killed the bomber!
    const bomber = w.people[leadId];
    expect(bomber.status).toBe('dead');
    expect(bomber.hp).toBe(0);
    expect(dist(bomber.pos, targetDoor)).toBeLessThanOrEqual(3.5);
    expect(presentationEvents(w).events.some((e) => e.kind === 'explosion' && e.buildingId == null)).toBe(true);

    // Surviving partner took shrapnel wounds, ran back to the coupe, and is driving home.
    const partner = w.people[partnerId];
    expect(partner.status).toBe('active');
    expect(partner.hp).toBeLessThan(100);
    expect(partner.inVehicle).toBe(true);
    const car = w.vehicleFleet![`team:${team.id}:coupe:0`];
    expect(car.returning).toBe(true);
  });
});
