import { describe, expect, it } from 'vitest';
import { defaultGameOptions, newCampaignOptions } from '../src/app/newGame';
import { orderBoardVehicle } from '../src/sim/api';
import { CELL } from '../src/sim/constants';
import { killPerson } from '../src/sim/execution';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { homeFor } from '../src/sim/systems/ambient';
import {
  boardPersonIntoVehicle,
  canPersonBoardVehicle,
  parkedSpots,
} from '../src/sim/transport';
import { onRoad } from '../src/sim/vehicleNavigation';
import { ensureVipFleet, MAX_ELITE_OWNER_CARS, syncVipFleet } from '../src/sim/vipFleet';
import { buildingDoor, dist } from '../src/sim/world';
import { cityPlanActivity } from '../src/ui/cityPlanActivity';

describe('Persistent VIP Personal Motorcar Fleet (vipFleet)', () => {
  it('assigns motorcars to all civic officials plus <= 8 elite bank/hotel/department-store owners on non-overlapping road slots without touching RNG', () => {
    const sim = new Sim({ ...newCampaignOptions(), seed: 707 });
    sim.launchWeek();
    const w = sim.world;
    const fleet = Object.values(w.vipFleet ?? {});

    const officialIds = [
      w.mayorId,
      w.policeChiefId,
      w.fbiHeadId,
      ...w.judgeIds,
      ...w.daIds,
    ].filter((id) => w.people[id]?.status === 'active');

    for (const id of officialIds) {
      expect(w.vipFleet?.[`vip:${id}`]).toBeTruthy();
    }

    const ownerCars = fleet.filter((car) => w.people[car.ownerId]?.role === 'owner');
    expect(ownerCars.length).toBeGreaterThanOrEqual(1);
    expect(ownerCars.length).toBeLessThanOrEqual(MAX_ELITE_OWNER_CARS);
    expect(fleet.length).toBe(officialIds.length + ownerCars.length);

    // Zero regular citizens or small shopkeepers get VIP cars, and elite owners get upscale commute homes.
    const allowedEliteTypes = new Set([
      'bankLarge',
      'bankSmall',
      'bank',
      'hotelLarge',
      'departmentStore',
      'hotelSmall',
    ]);
    for (const car of fleet) {
      const owner = w.people[car.ownerId];
      expect(owner.role).not.toBe('citizen');
      if (owner.role === 'owner') {
        const work = w.buildings[car.workBuildingId];
        const home = w.buildings[car.homeBuildingId];
        expect(allowedEliteTypes.has(work.typeId)).toBe(true);
        expect(dist(w.lots[work.lotId].center, w.lots[home.lotId].center)).toBeGreaterThanOrEqual(2 * CELL);
      }
      expect(onRoad(w, car.pos)).toBe(true);
      expect(onRoad(w, car.workSlotPos)).toBe(true);
      expect(onRoad(w, car.homeSlotPos)).toBe(true);
    }

    // Verify all initial parked curb positions across vipFleet, policeFleet, and vehicleFleet stay >= 5m apart.
    const allCurbCars: { key: string; pos: { x: number; y: number } }[] = [
      ...fleet.map((c) => ({ key: c.key, pos: c.pos })),
      ...Object.values(w.policeFleet ?? {}).map((c) => ({ key: c.key, pos: c.pos })),
      ...Object.entries(w.vehicleFleet ?? {}).map(([k, c]) => ({ key: k, pos: c.pos })),
    ];
    for (let i = 0; i < allCurbCars.length; i++) {
      for (let j = i + 1; j < allCurbCars.length; j++) {
        expect(
          dist(allCurbCars[i].pos, allCurbCars[j].pos),
          `${allCurbCars[i].key} vs ${allCurbCars[j].key}`,
        ).toBeGreaterThanOrEqual(5);
      }
    }

    // Re-running ensureVipFleet / syncVipFleet consumes zero draws from sim.rng and validates save schema.
    const rngBefore = sim.rng.state;
    delete w.vipFleet;
    ensureVipFleet(w, (world, person) => homeFor(world, person));
    syncVipFleet(w, (world, person) => homeFor(world, person));
    expect(sim.rng.state).toBe(rngBefore);
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
  });

  it('executes the full physical Door -> Walk to Parked Car -> Drive -> Park at Home -> Walk Into Home commute loop', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 708, citySize: 12 });
    sim.launchWeek();
    const w = sim.world;

    // Pick a Judge whose home is > 160m from the Courthouse so the evening commute drives.
    const judge = w.judgeIds
      .map((id) => w.people[id])
      .find((p) => {
        const car = w.vipFleet?.[`vip:${p.id}`];
        if (!car) return false;
        const work = w.buildings[car.workBuildingId];
        const home = w.buildings[car.homeBuildingId];
        return dist(buildingDoor(w, work), buildingDoor(w, home)) > 170;
      })!;
    expect(judge).toBeTruthy();

    const car = w.vipFleet![`vip:${judge.id}`]!;
    const courthouse = w.buildings[car.workBuildingId];
    const home = w.buildings[car.homeBuildingId];

    // Seat Judge on afternoon duty inside the Courthouse at 17:30 with his car parkedWork outside.
    w.minute = 17 * 60 + 30;
    judge.buildingId = courthouse.id;
    judge.inVehicle = false;
    judge.dest = null;
    judge.path = [];
    judge.pos = { ...w.lots[courthouse.lotId].center };
    delete judge.leisureVisit;
    car.pos = { ...car.workSlotPos };
    car.facing = car.workSlotFacing;
    car.state = 'parkedWork';
    car.targetBuildingId = null;
    car.targetSlotPos = null;

    // Jump to 22:30 (late-night homeward window) and step minute-by-minute, observing every physical transition.
    w.minute = 22 * 60 + 30;
    let sawOutdoorFootExitToCar = false;
    let sawDrivingOnRoad = false;
    let sawSmooth2dCarMarker = false;
    let sawParkedHomeOnFootToDoor = false;

    for (let step = 0; step < 240 && judge.buildingId !== home.id; step++) {
      sim.advance(1, 1);
      const liveCar = w.vipFleet![`vip:${judge.id}`]!;

      if (judge.buildingId === null && !judge.inVehicle && liveCar.state === 'boarding') {
        sawOutdoorFootExitToCar = true;
      }
      if (judge.inVehicle && liveCar.state === 'driving') {
        sawDrivingOnRoad = true;
        expect(onRoad(w, liveCar.pos)).toBe(true);
        if (judge.path.length > 0) {
          const m0 = cityPlanActivity(w, sim.playerGang.id, 0).filter((m) => m.kind === 'car');
          const mHalf = cityPlanActivity(w, sim.playerGang.id, 0.5).filter((m) => m.kind === 'car');
          if (m0.some((a, idx) => mHalf[idx] && dist(a.pos, mHalf[idx].pos) > 0.1)) {
            sawSmooth2dCarMarker = true;
          }
        }
      }
      if (!judge.inVehicle && judge.buildingId === null && liveCar.state === 'parkedHome') {
        sawParkedHomeOnFootToDoor = true;
      }
    }

    const settledCar = w.vipFleet![`vip:${judge.id}`]!;
    expect(sawOutdoorFootExitToCar).toBe(true);
    expect(sawDrivingOnRoad).toBe(true);
    expect(sawSmooth2dCarMarker).toBe(true);
    expect(sawParkedHomeOnFootToDoor).toBe(true);
    expect(judge.buildingId).toBe(home.id);
    expect(judge.inVehicle).toBe(false);
    expect(settledCar.state).toBe('parkedHome');
    expect(dist(settledCar.pos, settledCar.homeSlotPos)).toBeLessThan(0.5);
    expect(onRoad(w, settledCar.pos)).toBe(true);
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
  });

  it('rejects gangster boarding/hijacking of VIP motorcars, excludes VIP spots from parkedSpots, and retires cars on VIP death', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 709, citySize: 10 });
    sim.launchWeek();
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    const hood = w.people[team.lieutenantId];

    const mayorCar = w.vipFleet![`vip:${w.mayorId}`]!;
    expect(mayorCar).toBeTruthy();

    // Gangsters cannot claim or board a `vip:` motorcar.
    hood.buildingId = null;
    hood.inVehicle = false;
    hood.pos = { ...mayorCar.pos };
    expect(canPersonBoardVehicle(w, hood, mayorCar.key)).toBe(false);
    expect(boardPersonIntoVehicle(w, hood, mayorCar.key)).toBe(false);
    expect(orderBoardVehicle(w, gang.id, [hood.id], mayorCar.key).ok).toBe(false);

    // `parkedSpots` includes all VIP car positions so gang/police vehicles never park on top of them.
    const occupied = parkedSpots(w, '');
    expect(occupied.some((p) => dist(p, mayorCar.pos) < 0.01)).toBe(true);

    // Retiring a slain VIP removes `vip:<oldId>` cleanly on sync.
    const slainOwnerCar = Object.values(w.vipFleet!).find(
      (c) => w.people[c.ownerId]?.role === 'owner',
    );
    if (slainOwnerCar) {
      const oldId = slainOwnerCar.ownerId;
      killPerson(w, w.people[oldId], 'assassinated');
      syncVipFleet(w, (world, person) => homeFor(world, person));
      expect(w.vipFleet![`vip:${oldId}`]).toBeUndefined();
      expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
    }
  });
});
