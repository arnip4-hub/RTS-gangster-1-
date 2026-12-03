import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { useGame } from '../src/app/store';
import { issueStreetOrder, returnToBase, setRunMode } from '../src/sim/api';
import { DRIVE_MIN_DISTANCE, WALK_SPEED, movementScale } from '../src/sim/constants';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { tickStreetOrders } from '../src/sim/systems/street';
import { transportSpeed } from '../src/sim/transport';
import { allBuildings, buildingDoor, dist } from '../src/sim/world';

function startCity(seed = 606) {
  useGame.getState().startGame({ ...defaultGameOptions(), seed, citySize: 12, startHoods: 6 });
  const sim = useGame.getState().sim!;
  return sim;
}

describe('RTS street order vehicle allocation', () => {
  it('lets a non-lieutenant crew hood take the crew car on long street orders (> 150m)', () => {
    const sim = startCity(606);
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    const hood = w.people[team.memberIds[0]];
    const hq = allBuildings(w).find((b) => b.ownerGangId === gang.id && b.isHQ)!;
    const hqDoor = buildingDoor(w, hq);

    hood.buildingId = null;
    hood.inVehicle = false;
    delete hood.vehicleKey;
    hood.pos = { ...hqDoor };

    const farBlock = w.blocks.find((blk) => dist(blk.center, hqDoor) > DRIVE_MIN_DISTANCE + 200)!;
    expect(farBlock).toBeDefined();

    const res = issueStreetOrder(w, gang.id, [hood.id], 'goTo', null, farBlock.center);
    expect(res.ok).toBe(true);
    expect(hood.vehicleKey).toBe(`team:${team.id}:coupe:0`);

    // Step until boarded (walks from HQ door across pavement to kerb), then verify driving speed.
    for (let i = 0; i < 20 && !hood.inVehicle; i++) {
      tickStreetOrders(w, sim.rng, 1);
    }
    expect(hood.inVehicle).toBe(true);
    expect(transportSpeed(hood, w)).toBeGreaterThan(WALK_SPEED * movementScale() * 2.5);
  });

  it('lets unassigned pool hoods at HQ take a free gang cache car and validates cleanly on save', () => {
    const sim = startCity(607);
    const w = sim.world;
    const gang = sim.playerGang;
    expect(gang.poolIds.length).toBeGreaterThan(0);
    expect(gang.vehicles.coupe).toBeGreaterThanOrEqual(1);

    const poolHood = w.people[gang.poolIds[0]];
    expect(poolHood.teamId).toBeNull();
    const hq = allBuildings(w).find((b) => b.ownerGangId === gang.id && b.isHQ)!;
    const hqDoor = buildingDoor(w, hq);
    poolHood.buildingId = null;
    poolHood.inVehicle = false;
    delete poolHood.vehicleKey;
    poolHood.pos = { ...hqDoor };

    const farBlock = w.blocks.find((blk) => dist(blk.center, hqDoor) > DRIVE_MIN_DISTANCE + 200)!;
    expect(issueStreetOrder(w, gang.id, [poolHood.id], 'goTo', null, farBlock.center).ok).toBe(true);
    expect(poolHood.vehicleKey).toBe(`cache:${gang.id}:coupe:0`);

    const snapshot = JSON.parse(JSON.stringify(w));
    expect(() => validateSaveWorld(snapshot)).not.toThrow();
    const restored = Sim.fromSave(snapshot);
    expect(restored.world.people[poolHood.id].vehicleKey).toBe(`cache:${gang.id}:coupe:0`);
  });

  it('keeps hoods on foot when in Run Mode or on short trips (<= 150m)', () => {
    const sim = startCity(608);
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    const hoodA = w.people[team.lieutenantId];
    const hoodB = w.people[team.memberIds[0]];
    const hq = allBuildings(w).find((b) => b.ownerGangId === gang.id && b.isHQ)!;
    const hqDoor = buildingDoor(w, hq);

    hoodA.pos = { ...hqDoor };
    hoodB.pos = { ...hqDoor };
    hoodA.inVehicle = false;
    hoodB.inVehicle = false;
    delete hoodA.vehicleKey;
    delete hoodB.vehicleKey;

    // Short trip (< 150m): walks instead of taking a car.
    const nearTarget = { x: hqDoor.x + 40, y: hqDoor.y };
    issueStreetOrder(w, gang.id, [hoodA.id], 'goTo', null, nearTarget);
    expect(hoodA.vehicleKey).toBeUndefined();
    expect(hoodA.inVehicle).toBe(false);

    // Long trip (> 150m) with active Run Mode: sprints on foot instead of taking a car.
    const farBlock = w.blocks.find((blk) => dist(blk.center, hqDoor) > DRIVE_MIN_DISTANCE + 200)!;
    setRunMode(w, gang.id, [hoodB.id], true);
    issueStreetOrder(w, gang.id, [hoodB.id], 'goTo', null, farBlock.center);
    expect(hoodB.vehicleKey).toBeUndefined();
    expect(hoodB.inVehicle).toBe(false);
    expect(hoodB.streetOrder?.running).toBe(true);
  });

  it('drives to a distant guard post, alights onto the pavement, and drives the parked car home on returnToBase', () => {
    const sim = startCity(609);
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    const hood = w.people[team.memberIds[0]];
    const hq = allBuildings(w).find((b) => b.ownerGangId === gang.id && b.isHQ)!;
    const hqDoor = buildingDoor(w, hq);

    hood.pos = { ...hqDoor };
    hood.inVehicle = false;
    delete hood.vehicleKey;

    const farBlock = w.blocks.find((blk) => dist(blk.center, hqDoor) > DRIVE_MIN_DISTANCE + 200)!;
    const guardPost = { x: farBlock.center.x, y: farBlock.center.y - 22 };
    expect(issueStreetOrder(w, gang.id, [hood.id], 'guard', null, guardPost).ok).toBe(true);
    expect(hood.vehicleKey).toBe(`team:${team.id}:coupe:0`);

    for (let i = 0; i < 450 && (hood.inVehicle || hood.vehicleKey || hood.dest); i++) {
      w.minute++;
      tickStreetOrders(w, sim.rng, 1);
    }
    expect(hood.inVehicle).toBe(false);
    expect(hood.vehicleKey).toBeUndefined();
    expect(dist(hood.pos, guardPost)).toBeLessThanOrEqual(2);

    // Returning to base reclaims the parked coupe beside him rather than walking across town.
    expect(returnToBase(w, gang.id, hood.id).ok).toBe(true);
    expect(hood.vehicleKey).toBe(`team:${team.id}:coupe:0`);
    expect(w.vehicleFleet?.[`team:${team.id}:coupe:0`]?.returning).toBe(true);
  });
});
