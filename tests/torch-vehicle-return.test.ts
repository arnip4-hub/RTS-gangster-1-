import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { useGame } from '../src/app/store';
import { issueOrder, issueStreetOrder, leaveVehicle, returnToBase } from '../src/sim/api';
import { DRIVE_MIN_DISTANCE, RTS_MINUTES_PER_SECOND } from '../src/sim/constants';
import { allBuildings, buildingDoor, dist } from '../src/sim/world';

function startLiveCity(seed = 808) {
  useGame.getState().startGame({ ...defaultGameOptions(), seed, citySize: 12, startHoods: 4 });
  return useGame.getState().sim!;
}

describe('Torch crew vehicle exit, shared return-home & mid-return re-dispatch', () => {
  it('drives 2 men to a Torch target (even with kerb parking offset > 16m), steps both out during execution, and drives both back to HQ', () => {
    const sim = startLiveCity(808);
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    team.vehicles = { coupe: 1, truck: 0, speedster: 0 , panelVan: 0, touringSedan: 0, armoredLimo: 0 };

    // Keep exactly 2 members on this crew so both ride together.
    while (team.memberIds.length > 1) {
      const extraId = team.memberIds.pop()!;
      w.people[extraId].teamId = null;
      gang.poolIds.push(extraId);
    }
    const crewIds = [team.lieutenantId, ...team.memberIds];
    expect(crewIds.length).toBe(2);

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
    expect(target).toBeDefined();

    // Park a dummy fleet car right beside the target door to force vehicleRoute's kerb offset (> 16m from door).
    const targetDoor = buildingDoor(w, target);
    (w.vehicleFleet ??= {})['dummy:blocker'] = {
      kind: 'coupe',
      gangId: -99,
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

    const res = issueOrder(w, gang.id, {
      teamId: team.id,
      type: 'torch',
      buildingIds: [target.id],
      opts: { manpower: 2 },
    });
    expect(res.ok).toBe(true);
    const order = w.orders[team.orderIds.at(-1)!];

    // Advance 1 minute to dispatch and board the coupe.
    sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    expect(order.state).toBe('travelling');
    expect(crewIds.every((id) => w.people[id].inVehicle)).toBe(true);

    // Advance until order reaches 'executing' — must never stall in 'travelling'!
    let reachedExecuting = false;
    for (let m = 0; m < 240; m++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
      if (order.state === 'executing') {
        reachedExecuting = true;
        break;
      }
    }
    expect(reachedExecuting).toBe(true);
    // Both crew members visibly step out of the car while torching the building!
    expect(crewIds.every((id) => !w.people[id].inVehicle)).toBe(true);
    expect(crewIds.every((id) => !!w.people[id].vehicleKey)).toBe(true);

    // Advance until Torch finishes (either done or failed roll), and verify BOTH re-board and drive home!
    for (let m = 0; m < 120 && order.state === 'executing'; m++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    }
    expect(['done', 'failed']).toContain(order.state);

    const car = w.vehicleFleet![`team:${team.id}:coupe:0`];
    expect(car).toBeDefined();
    expect(car.returning).toBe(true);
    expect(car.occupantIds.sort()).toEqual([...crewIds].sort());
    expect(crewIds.every((id) => w.people[id].inVehicle)).toBe(true);
  });

  it('reclaims and shares the parked car for BOTH men after manual Get out of Vehicle + Return to Base, and turns them right back around on a new Torch order', () => {
    const sim = startLiveCity(809);
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    team.vehicles = { coupe: 1, truck: 0, speedster: 0 , panelVan: 0, touringSedan: 0, armoredLimo: 0 };

    while (team.memberIds.length > 1) {
      const extraId = team.memberIds.pop()!;
      w.people[extraId].teamId = null;
      gang.poolIds.push(extraId);
    }
    const [ltId, hoodId] = [team.lieutenantId, team.memberIds[0]];
    const hq = allBuildings(w).find((b) => b.ownerGangId === gang.id && b.isHQ)!;
    const hqDoor = buildingDoor(w, hq);

    // Pick a building > DRIVE_MIN_DISTANCE so they drive out, OR even ~150m when returning.
    const target = allBuildings(w).find(
      (b) =>
        b.cls === 'commercial' &&
        b.ownerGangId !== gang.id &&
        b.state === 'trading' &&
        dist(buildingDoor(w, b), hqDoor) > DRIVE_MIN_DISTANCE + 40,
    )!;
    expect(
      issueOrder(w, gang.id, {
        teamId: team.id,
        type: 'torch',
        buildingIds: [target.id],
        opts: { manpower: 2 },
      }).ok,
    ).toBe(true);

    // Drive well away from HQ (> 120m) so the car is genuinely out across town.
    for (let m = 0; m < 120 && dist(w.people[ltId].pos, hqDoor) <= 120; m++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    }
    expect(dist(w.people[ltId].pos, hqDoor)).toBeGreaterThan(120);
    expect(w.people[ltId].inVehicle).toBe(true);
    expect(w.people[hoodId].inVehicle).toBe(true);

    // Player manually clicks "Get out of Vehicle" on both men.
    expect(leaveVehicle(w, gang.id, ltId).ok).toBe(true);
    expect(leaveVehicle(w, gang.id, hoodId).ok).toBe(true);
    expect(w.people[ltId].inVehicle).toBe(false);
    expect(w.people[hoodId].inVehicle).toBe(false);
    expect(w.people[ltId].vehicleKey).toBeUndefined();
    expect(w.people[hoodId].vehicleKey).toBeUndefined();

    // Player clicks "Return to Base" on both men — they must NOT abandon the coupe and walk!
    expect(returnToBase(w, gang.id, ltId).ok).toBe(true);
    expect(returnToBase(w, gang.id, hoodId).ok).toBe(true);

    const carKey = `team:${team.id}:coupe:0`;
    const car = w.vehicleFleet![carKey];
    expect(car.returning).toBe(true);
    expect(car.orderId).toBeNull();
    expect(w.people[ltId].vehicleKey).toBe(carKey);
    expect(w.people[hoodId].vehicleKey).toBe(carKey);

    // Also test when player sends them toward HQ via right-click `goTo` streetOrder, then re-issues Torch!
    expect(issueStreetOrder(w, gang.id, [ltId, hoodId], 'goTo', null, hqDoor).ok).toBe(true);
    expect(w.people[ltId].streetOrder?.type).toBe('goTo');

    const retryRes = issueOrder(w, gang.id, {
      teamId: team.id,
      type: 'torch',
      buildingIds: [target.id],
      opts: { manpower: 2 },
    });
    expect(retryRes.ok).toBe(true);
    const retryOrder = w.orders[team.orderIds.at(-1)!];

    // On the very next tick, both men break off their HQ walk/drive and take the new Torch order immediately!
    sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    expect(retryOrder.state).toBe('travelling');
    expect(retryOrder.assignedIds.sort()).toEqual([ltId, hoodId].sort());
    expect(w.people[ltId].streetOrder).toBeNull();
    expect(w.people[hoodId].streetOrder).toBeNull();
    expect(w.people[ltId].orderId).toBe(retryOrder.id);
    expect(w.people[hoodId].orderId).toBe(retryOrder.id);
  });
});
