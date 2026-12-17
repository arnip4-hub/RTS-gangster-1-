import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { useGame } from '../src/app/store';
import { workingInside } from '../src/render/characterPresentation';
import { issueOrder } from '../src/sim/api';
import { RTS_MINUTES_PER_SECOND } from '../src/sim/constants';
import { Sim } from '../src/sim/sim';
import { allBuildings, buildingDoor, dist } from '../src/sim/world';

afterEach(() => vi.restoreAllMocks());

function startLiveCity(seed = 404) {
  useGame.getState().startGame({
    ...defaultGameOptions(),
    seed,
    citySize: 12,
    startHoods: 6,
    startMoney: 100_000,
  });
  return useGame.getState().sim!;
}

describe('Car-borne Raid arrival, sidewalk dismount, indoor entry, HUD notice & getaway', () => {
  it('drives 2 men to raid a Bank (even with crowded kerb offset > 26m), steps out, enters the Bank door, posts a live HUD report, and drives home', () => {
    const sim = startLiveCity(404);
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    team.vehicles = { coupe: 1, truck: 0, speedster: 0 , panelVan: 0, touringSedan: 0, armoredLimo: 0 };
    team.weapons = { ...team.weapons, pistol: 2 };

    while (team.memberIds.length > 1) {
      const extraId = team.memberIds.pop()!;
      w.people[extraId].teamId = null;
      gang.poolIds.push(extraId);
    }
    const crewIds = [team.lieutenantId, ...team.memberIds];
    expect(crewIds).toHaveLength(2);
    for (const id of crewIds) {
      w.people[id].skills.firearms = 5;
      w.people[id].skills.fists = 5;
      w.people[id].skills.driving = 4;
    }

    const hq = allBuildings(w).find((b) => b.ownerGangId === gang.id && b.isHQ)!;
    const hqDoor = buildingDoor(w, hq);
    for (const id of crewIds) {
      w.people[id].pos = { ...hqDoor };
      w.people[id].inVehicle = false;
      delete w.people[id].vehicleKey;
    }

    const bank =
      allBuildings(w).find(
        (b) =>
          (b.typeId === 'bankLarge' || b.typeId === 'bankSmall') &&
          b.state === 'trading' &&
          dist(buildingDoor(w, b), hqDoor) > 120,
      ) ??
      allBuildings(w).find(
        (b) => b.cls === 'commercial' && b.state === 'trading' && dist(buildingDoor(w, b), hqDoor) > 120,
      )!;
    expect(bank).toBeDefined();
    const bankDoor = buildingDoor(w, bank);

    // Crowd the kerb beside the bank door with 4 parked cars so vehicleRoute parks > 24m away.
    (w.vehicleFleet ??= {});
    for (let k = 0; k < 4; k++) {
      w.vehicleFleet[`dummy:parked:${k}`] = {
        kind: 'coupe',
        gangId: -99,
        teamId: null,
        staffId: null,
        slot: k,
        pos: { x: bankDoor.x + (k - 1) * 6, y: bankDoor.y },
        driverId: null,
        occupantIds: [],
        orderId: null,
        destination: null,
        boarding: false,
        returning: false,
      };
    }

    vi.spyOn(sim.rng, 'chance').mockReturnValue(true);

    const cashBefore = gang.cash;
    const msgIdBefore = w.messages.at(-1)?.id ?? 0;
    const res = issueOrder(w, gang.id, {
      teamId: team.id,
      type: 'raid',
      buildingIds: [bank.id],
      opts: { manpower: 2, priority: true },
    });
    expect(res.ok).toBe(true);
    const order = w.orders[team.orderIds.at(-1)!];

    // Allow the two men to walk from headquarters to the parked coupe.
    for (let m = 0; m < 60 && !crewIds.every((id) => w.people[id].inVehicle); m++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    }
    expect(order.state).toBe('travelling');
    expect(crewIds.every((id) => w.people[id].inVehicle)).toBe(true);

    // Advance until both men have stepped out of the car and entered the Bank (`workingInside === true`).
    let sawSteppedOutOnSidewalk = false;
    let sawBothInsideBank = false;
    for (let m = 0; m < 300 && order.state !== 'done' && order.state !== 'failed'; m++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
      if (crewIds.every((id) => !w.people[id].inVehicle)) {
        sawSteppedOutOnSidewalk = true;
      }
      if (order.state === 'executing' && crewIds.every((id) => workingInside(w, w.people[id]))) {
        sawBothInsideBank = true;
        // Mid-raid save/load integrity while the getaway car waits outside (`boarding = true`).
        for (const k of Object.keys(w.vehicleFleet)) {
          if (k.startsWith('dummy:')) delete w.vehicleFleet[k];
        }
        expect(() => Sim.fromSave(structuredClone(w))).not.toThrow();
        break;
      }
    }
    expect(sawSteppedOutOnSidewalk).toBe(true);
    expect(sawBothInsideBank).toBe(true);

    // Finish the raid inside the Bank.
    for (let m = 0; m < 160 && order.state === 'executing'; m++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    }
    expect(order.state).toBe('done');
    expect(gang.cash).toBeGreaterThan(cashBefore);

    // Live HUD notification was posted for the player!
    const newMsgs = w.messages.filter((m) => m.id > msgIdBefore);
    expect(newMsgs.some((m) => m.text.startsWith('Raided '))).toBe(true);

    // Within ~20 minutes of walking back along the sidewalk from the Bank door to the parked coupe, both men re-board and drive home.
    for (let m = 0; m < 25 && !crewIds.every((id) => w.people[id].inVehicle); m++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    }
    const car = w.vehicleFleet![`team:${team.id}:coupe:0`];
    expect(car).toBeDefined();
    expect(car.returning).toBe(true);
    expect(crewIds.every((id) => w.people[id].inVehicle)).toBe(true);
  });

  it('steps 2 men out of their car and into a Grocers before resolving a botched raid, then re-boards both for the getaway', () => {
    const sim = startLiveCity(515);
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    team.vehicles = { coupe: 1, truck: 0, speedster: 0 , panelVan: 0, touringSedan: 0, armoredLimo: 0 };

    while (team.memberIds.length > 1) {
      const extraId = team.memberIds.pop()!;
      w.people[extraId].teamId = null;
      gang.poolIds.push(extraId);
    }
    const crewIds = [team.lieutenantId, ...team.memberIds];
    const hq = allBuildings(w).find((b) => b.ownerGangId === gang.id && b.isHQ)!;
    const hqDoor = buildingDoor(w, hq);
    for (const id of crewIds) {
      w.people[id].pos = { ...hqDoor };
      w.people[id].inVehicle = false;
      delete w.people[id].vehicleKey;
    }

    const grocer =
      allBuildings(w).find(
        (b) => b.typeId === 'grocers' && b.state === 'trading' && dist(buildingDoor(w, b), hqDoor) > 80,
      ) ??
      allBuildings(w).find(
        (b) => b.cls === 'commercial' && b.state === 'trading' && dist(buildingDoor(w, b), hqDoor) > 80,
      )!;
    expect(grocer).toBeDefined();

    vi.spyOn(sim.rng, 'chance').mockReturnValue(false);

    const res = issueOrder(w, gang.id, {
      teamId: team.id,
      type: 'raid',
      buildingIds: [grocer.id],
      opts: { manpower: 2, priority: true },
    });
    expect(res.ok).toBe(true);
    const order = w.orders[team.orderIds.at(-1)!];

    let enteredGrocer = false;
    for (let m = 0; m < 300 && order.state !== 'done' && order.state !== 'failed'; m++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
      if (order.state === 'executing' && crewIds.every((id) => workingInside(w, w.people[id]))) {
        enteredGrocer = true;
      }
    }
    expect(enteredGrocer).toBe(true);
    expect(order.state).toBe('failed');
    expect(order.failReason).toMatch(/botched/);

    for (let m = 0; m < 8 && !crewIds.every((id) => w.people[id].inVehicle); m++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    }
    expect(crewIds.every((id) => w.people[id].inVehicle)).toBe(true);
  });

  it('steps 2 men out of a raid truck to enter a stocked warehouse, loads stolen cases onto the waiting truck, re-boards, and delivers them to the gang warehouse', () => {
    const sim = startLiveCity(404);
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    team.vehicles = { coupe: 0, truck: 1, speedster: 0 , panelVan: 0, touringSedan: 0, armoredLimo: 0 };
    team.weapons = { ...team.weapons, pistol: 2 };

    while (team.memberIds.length > 1) {
      const extraId = team.memberIds.pop()!;
      w.people[extraId].teamId = null;
      gang.poolIds.push(extraId);
    }
    const crewIds = [team.lieutenantId, ...team.memberIds];
    for (const id of crewIds) {
      w.people[id].skills.firearms = 5;
      w.people[id].skills.fists = 5;
      w.people[id].skills.driving = 4;
    }

    const warehouses = allBuildings(w).filter((b) => b.typeId === 'warehouse');
    for (const b of warehouses) b.ownerGangId = null;
    const ownStore = warehouses[0]!;
    const targetStore = warehouses[1]!;
    ownStore.ownerGangId = gang.id;
    ownStore.stock = { liquor: 0, stolen: 0, counterfeit: 0 };
    targetStore.stock = { liquor: 50, stolen: 0, counterfeit: 0 };

    vi.spyOn(sim.rng, 'chance').mockReturnValue(true);
    vi.spyOn(sim.rng, 'pick').mockImplementation((items) =>
      items.includes('liquor') ? 'liquor' : items[0],
    );

    const res = issueOrder(w, gang.id, {
      teamId: team.id,
      type: 'raid',
      buildingIds: [targetStore.id],
      opts: { manpower: 2, priority: true },
    });
    expect(res.ok).toBe(true);
    const order = w.orders[team.orderIds.at(-1)!];

    let enteredTargetWarehouse = false;
    let sawRaidDelivery = false;
    for (let m = 0; m < 600 && order.state !== 'done' && order.state !== 'failed'; m++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
      if (order.state === 'executing' && !order.raidDelivery && crewIds.every((id) => workingInside(w, w.people[id]))) {
        enteredTargetWarehouse = true;
      }
      if (order.raidDelivery) {
        sawRaidDelivery = true;
      }
    }
    expect(enteredTargetWarehouse).toBe(true);
    expect(sawRaidDelivery).toBe(true);
    expect(order.state).toBe('done');
    expect(order.completedTargets).toBe(1);
    expect(ownStore.stock.liquor).toBeGreaterThan(0);
    expect(ownStore.stock.liquor + targetStore.stock.liquor).toBe(50);
  });
});
