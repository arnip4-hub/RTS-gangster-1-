import './driver-crossings.suite';
import './street-order-vehicles.suite';
import './street-run-mode.suite';
import './traffic-yield.suite';
import './tram-commute.suite';
import './transport.suite';
import './vehicle-choice.suite';
import './vehicle-enamel.suite';
import './vehicle-heading-and-motion.suite';
import './vehicle-livery.suite';
import './vehicle-paint.suite';
import './vehicle-roll.suite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { useGame } from '../src/app/store';
import {
  callNearestVehiclePickup,
  issueOrder,
  issueStreetOrder,
  leaveVehicle,
  moveToTeam,
  orderBoardVehicle,
} from '../src/sim/api';
import { CELL, DRIVE_MIN_DISTANCE, RTS_MINUTES_PER_SECOND } from '../src/sim/constants';
import { Sim } from '../src/sim/sim';
import { allBuildings, buildingDoor, dist } from '../src/sim/world';
import { handleMapHit, handleStreetRightClick, resetStreetRightClickState } from '../src/ui/mapClick';

afterEach(() => vi.unstubAllGlobals());

function setupThreeManCarMission(seed = 712) {
  useGame.getState().startGame({ ...defaultGameOptions(), seed, citySize: 12, startHoods: 5 });
  const sim = useGame.getState().sim!;
  const w = sim.world;
  const gang = sim.playerGang;
  const team = w.teams[gang.teamIds[0]];
  w.orders = {};
  for (const t of Object.values(w.teams)) t.orderIds = [];
  w.vehicleFleet = {};
  team.vehicles = { coupe: 1, truck: 0, speedster: 0 , panelVan: 0, touringSedan: 0, armoredLimo: 0 };

  while (team.memberIds.length < 2 && gang.poolIds.length > 0) {
    moveToTeam(w, gang.id, gang.poolIds[0], team.id);
  }
  while (team.memberIds.length > 2) {
    const extraId = team.memberIds.pop()!;
    w.people[extraId].teamId = null;
    gang.poolIds.push(extraId);
  }
  const crewIds = [team.lieutenantId, ...team.memberIds];
  expect(crewIds.length).toBe(3);

  const hq = allBuildings(w).find((b) => b.ownerGangId === gang.id && b.isHQ)!;
  const hqDoor = buildingDoor(w, hq);
  for (const id of crewIds) {
    const p = w.people[id];
    p.pos = { ...hqDoor };
    p.buildingId = null;
    p.orderId = null;
    p.streetOrder = null;
    delete p.resumeOrderId;
    p.inVehicle = false;
    delete p.vehicleKey;
  }

  const target = allBuildings(w).find(
    (b) =>
      b.cls === 'commercial' &&
      b.ownerGangId !== gang.id &&
      b.state === 'trading' &&
      dist(buildingDoor(w, b), hqDoor) > DRIVE_MIN_DISTANCE + 120,
  )!;

  expect(
    issueOrder(w, gang.id, {
      teamId: team.id,
      type: 'raid',
      buildingIds: [target.id],
      opts: { manpower: 3 },
    }).ok,
  ).toBe(true);
  const order = w.orders[team.orderIds[0]];

  // Step 5 minutes so all 3 men board the coupe and drive out onto the streets.
  for (let m = 0; m < 6; m++) {
    sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
  }
  const carKey = `team:${team.id}:coupe:0`;
  expect(crewIds.every((id) => w.people[id].inVehicle && w.people[id].vehicleKey === carKey)).toBe(true);

  return { sim, w, gang, team, crewIds, target, order, carKey };
}

describe('Vehicle re-boarding & ally pickup after a rider steps out onto foot', () => {
  it('picks up a 3rd man who stepped out on a Go To order without ejecting the other 2 riders, and resumes the mission together', () => {
    const { sim, w, gang, crewIds, order, carKey } = setupThreeManCarMission(712);
    const [aId, bId, cId] = crewIds;

    // Give the 3rd man (`cId`) an individual Go To command — he drops out onto foot while A & B stay in the car.
    const sideSpot = [
      { x: w.people[cId].pos.x + 18, y: w.people[cId].pos.y },
      { x: w.people[cId].pos.x - 18, y: w.people[cId].pos.y },
      { x: w.people[cId].pos.x, y: w.people[cId].pos.y + 18 },
      { x: w.people[cId].pos.x, y: w.people[cId].pos.y - 18 },
    ].find((point) => w.blocks.some(
      (block) => block.gx === Math.floor(point.x / CELL) && block.gy === Math.floor(point.y / CELL),
    ));
    if (!sideSpot) throw new Error('Could not find a valid nearby Go To point for the pickup test.');
    expect(issueStreetOrder(w, gang.id, [cId], 'goTo', null, sideSpot).ok).toBe(true);
    expect(w.people[cId].inVehicle).toBe(false);
    expect(w.people[aId].inVehicle).toBe(true);
    expect(w.people[bId].inVehicle).toBe(true);

    // Let the car drive a couple blocks ahead while C walks on foot.
    for (let m = 0; m < 8; m++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    }
    expect(w.people[cId].inVehicle).toBe(false);

    // Summon pickup for C (`callNearestVehiclePickup` / "Call Pickup" button)!
    const pickupRes = callNearestVehiclePickup(w, gang.id, [cId]);
    expect(pickupRes.ok).toBe(true);
    expect(w.people[aId].inVehicle).toBe(true);
    expect(w.people[bId].inVehicle).toBe(true);
    expect(w.people[aId].streetOrder?.type).toBe('pickUp');

    // Verify save schema round-trip mid-pickup!
    const midSave = Sim.fromSave(structuredClone(w));
    expect(midSave.world.people[aId].streetOrder?.type).toBe('pickUp');

    // Advance until the coupe drives back, pulls C aboard WITHOUT A or B getting out, and resumes `order`!
    for (let m = 0; m < 60 && !w.people[cId].inVehicle; m++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
      // A and B must NEVER be ejected onto foot during pickup!
      expect(w.people[aId].inVehicle).toBe(true);
      expect(w.people[bId].inVehicle).toBe(true);
    }

    expect(w.people[cId].inVehicle).toBe(true);
    expect(w.people[cId].vehicleKey).toBe(carKey);
    expect(w.vehicleFleet![carKey].occupantIds.sort()).toEqual([aId, bId, cId].sort());

    // Advance 1 more minute so `rejoinPlannedOrders` re-attaches all 3 men to the active Explore mission!
    sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    expect(crewIds.every((id) => w.people[id].orderId === order.id)).toBe(true);
    expect(crewIds.every((id) => w.people[id].inVehicle)).toBe(true);
  });

  it('lets a footman walk to and board both an occupied gang car (via right-click) and an empty parked gang car', () => {
    const { sim, w, gang, crewIds, carKey } = setupThreeManCarMission(713);
    const [aId, bId, cId] = crewIds;

    // C steps out of the car (`leaveVehicle`), while A & B wait nearby.
    expect(leaveVehicle(w, gang.id, cId).ok).toBe(true);
    expect(w.people[cId].inVehicle).toBe(false);

    // Select C on foot and right-click on A (seated in the coupe) -> issues `boardVehicle`!
    resetStreetRightClickState();
    useGame.getState().selectPeople([cId]);
    const rightClickedCar = handleStreetRightClick({
      blockId: 0,
      buildingId: null,
      personId: aId,
      point: { ...w.vehicleFleet![carKey].pos },
    });
    expect(rightClickedCar).toBe(true);

    for (let m = 0; m < 15 && !w.people[cId].inVehicle; m++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    }
    expect(w.people[cId].inVehicle).toBe(true);
    expect(w.people[cId].vehicleKey).toBe(carKey);

    // Also verify selecting the car (A) and right-clicking on an ally on foot issues `pickUp`!
    expect(leaveVehicle(w, gang.id, bId).ok).toBe(true);
    w.people[bId].pos = { x: w.vehicleFleet![carKey].pos.x + 28, y: w.vehicleFleet![carKey].pos.y };
    useGame.getState().selectPeople([aId]);
    const rightClickedAlly = handleStreetRightClick({
      blockId: 0,
      buildingId: null,
      personId: bId,
      point: { ...w.people[bId].pos },
    });
    expect(rightClickedAlly).toBe(true);
    expect(w.people[aId].streetOrder?.type).toBe('pickUp');

    for (let m = 0; m < 50 && !w.people[bId].inVehicle; m++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    }
    expect(w.people[bId].inVehicle).toBe(true);

    // Now have all 3 step out and hold A & B on foot so the coupe sits completely EMPTY & PARKED,
    // then board it with C via `Board Car` pickMode!
    for (const id of crewIds) expect(leaveVehicle(w, gang.id, id).ok).toBe(true);
    expect(issueStreetOrder(w, gang.id, [aId, bId], 'guard', null, { ...w.people[aId].pos }).ok).toBe(true);
    expect(w.vehicleFleet![carKey].occupantIds).toEqual([]);
    w.people[cId].pos = { x: w.vehicleFleet![carKey].pos.x + 20, y: w.vehicleFleet![carKey].pos.y };

    useGame.getState().setPickMode({ kind: 'streetOrder', orderType: 'boardVehicle', personIds: [cId] });
    handleMapHit({
      blockId: 0,
      buildingId: null,
      personId: null,
      point: { ...w.vehicleFleet![carKey].pos },
    });
    expect(useGame.getState().pickMode).toBeNull();
    expect(w.people[cId].streetOrder?.type).toBe('boardVehicle');

    for (let m = 0; m < 35 && !w.people[cId].inVehicle; m++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    }
    expect(w.people[cId].inVehicle).toBe(true);
    expect(w.vehicleFleet![carKey].driverId).toBe(cId);
    expect(orderBoardVehicle(w, gang.id, [aId], carKey).ok).toBe(true);
  });
});
