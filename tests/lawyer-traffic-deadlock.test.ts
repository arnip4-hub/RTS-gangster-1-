import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import {
  assignStaffVehicle,
  hireRecruit,
  orderClerkJuryBribe,
  orderCrimeInquiry,
} from '../src/sim/api';
import { campaignMinute, FULL_DAY_MINUTES } from '../src/sim/calendar';
import { ensurePoliceFile } from '../src/sim/caseEvidence';
import { CELL, LANE_OFFSET } from '../src/sim/constants';
import { tickPoliceCases } from '../src/sim/policeCases';
import { startPoliceBoarding, syncPoliceFleetPassenger, tickPoliceFleet } from '../src/sim/policeFleet';
import { Sim } from '../src/sim/sim';
import { tickBuildingEmergencies } from '../src/sim/systems/buildingEmergency';
import type { CrimeRecord } from '../src/sim/types';
import { isWheelDriver, roadAheadRoom, streetKey, tickTraffic, trafficContext, type Car, type TrafficContext } from '../src/sim/traffic';
import { setDestination } from '../src/sim/movement';
import { allBuildings, buildingDoor, dist } from '../src/sim/world';

describe('lawyer & police squad-car traffic deadlock prevention', () => {
  it('lets an approaching driver pass a stopped cross-street car clear of its lane', () => {
    const junction = { x: 15 * CELL, y: 22 * CELL };
    const position = { x: junction.x + 5.84, y: junction.y - LANE_OFFSET };
    const next = { x: junction.x - CELL, y: position.y };
    const car: Car = {
      axisX: false, line: 15, dir: -1, truck: false, speed: 5, color: 0, halted: true, waited: 1,
      x: junction.x - LANE_OFFSET, y: junction.y + 2, s: junction.y + 2,
    };
    const context: TrafficContext = {
      cars: [car], carsByStreet: new Map([[streetKey(false, car.line), [car]]]), drivers: [], crossings: [],
    };
    expect(roadAheadRoom(context, position, next)).toBe(Infinity);
    car.halted = false;
    expect(roadAheadRoom(context, position, next)).toBeCloseTo(0.34);
    car.halted = true;
    car.y = car.s = junction.y - 3.01;
    expect(roadAheadRoom(context, position, next)).toBeCloseTo(0.34);
  });

  it('releases a stalled station departure after 45 minutes, including after reload', () => {
    let sim = new Sim({ ...defaultGameOptions(), seed: 615, citySize: 10 });
    let w = sim.world;
    w.minute = 600;
    const key = Object.keys(w.policeFleet!)[0];
    const original = w.policeFleet![key];
    original.driverId = original.crewIds[0];
    original.partnerId = original.crewIds[1];
    const driverId = original.driverId, partnerId = original.partnerId;
    w.people[driverId].buildingId = null;
    w.people[driverId].pos = { ...original.pos };
    expect(w.people[partnerId].buildingId).not.toBeNull();
    startPoliceBoarding(w, original, 'boardingStation');
    w.minute += 44;
    sim = Sim.fromSave(structuredClone(w));
    w = sim.world;
    const car = w.policeFleet![key];
    tickPoliceFleet(w);
    expect(car.state).toBe('boardingStation');
    w.minute++;
    tickPoliceFleet(w);
    expect(car.state).toBe('parkedStation');
    expect(car.boardingSince).toBeUndefined();
    expect(w.people[partnerId].buildingId).not.toBeNull();
    expect(w.people[driverId].inVehicle).toBe(false);
    expect(car.patrolRetryAt).toBeDefined();
    w = Sim.fromSave(structuredClone(w)).world;
    w.minute += 1;
    tickPoliceFleet(w);
    expect(w.policeFleet![key].state).toBe('parkedStation');
    expect(w.policeFleet![key].patrolRetryAt).toBe(car.patrolRetryAt);
  });

  it('leaves a stalled scene car parked and releases its responders to return on foot', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 615, citySize: 10 });
    const w = sim.world;
    w.minute = 600;
    const car = Object.values(w.policeFleet!)[0];
    const [lead, partner] = car.crewIds.map(id => w.people[id]);
    car.driverId = lead.id;
    car.partnerId = partner.id;
    car.state = 'parkedScene';
    lead.buildingId = null;
    lead.pos = { ...car.pos };
    for (const officer of [lead, partner]) {
      officer.emergencyResponse = {
        week: w.week, buildingId: null, startMinute: 500, untilMinute: 700, kind: 'police', stage: 'working',
        arrivedMinute: 520, target: { ...car.pos }, home: { ...car.stationSlotPos }, lookAt: { ...car.pos },
        curbSpot: { ...car.pos }, homeBuildingId: car.homeStationId, vehicle: true, squadCarKey: car.key, leadResponderId: lead.id,
      };
    }
    tickBuildingEmergencies(w, sim.rng, 1);
    expect(car.state).toBe('boardingScene');
    w.minute += 45;
    tickBuildingEmergencies(w, sim.rng, 1);
    expect(car.state).toBe('parkedScene');
    expect(car.driverId).toBeNull();
    expect(lead.emergencyResponse).toMatchObject({ stage: 'returning', vehicle: false });
    expect(lead.emergencyResponse?.squadCarKey).toBeUndefined();
    expect(partner.emergencyResponse).toBeUndefined();
  });

  it('never freezes a squad car in roadAheadRoom when partner.id < driver.id during patrol or policeTask dispatch', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 615, citySize: 10 });
    sim.launchWeek();
    const w = sim.world;
    w.minute = 9 * 60;

    const policeHQ = allBuildings(w).find((b) => b.typeId === 'policeHQ')!;
    const hqCars = Object.values(w.policeFleet ?? {}).filter((c) => c.homeStationId === policeHQ.id);
    expect(hqCars.length).toBeGreaterThanOrEqual(2);

    // Case A: Patrolling squad car where driver.id > partner.id (partner.id < driver.id)
    const patrolCar = hqCars[0]!;
    const sortedPatrolCrew = [...patrolCar.crewIds].sort((a, b) => a - b) as [number, number];
    const patrolPartner = w.people[sortedPatrolCrew[0]]!;
    const patrolDriver = w.people[sortedPatrolCrew[1]]!;
    expect(patrolPartner.id).toBeLessThan(patrolDriver.id);

    patrolCar.crewIds = [patrolDriver.id, patrolPartner.id];
    patrolCar.driverId = patrolDriver.id;
    patrolCar.partnerId = patrolPartner.id;
    patrolCar.state = 'patrolling';
    const patrolStart = { ...patrolCar.stationSlotPos };
    patrolCar.pos = { ...patrolStart };
    patrolDriver.buildingId = null;
    patrolPartner.buildingId = null;
    patrolDriver.pos = { ...patrolStart };
    patrolDriver.inVehicle = true;
    patrolPartner.inVehicle = true;

    const farShop = allBuildings(w)
      .filter((b) => b.cls === 'commercial')
      .sort((a, b) => dist(buildingDoor(w, b), patrolStart) - dist(buildingDoor(w, a), patrolStart))[0]!;
    const targetDoor = buildingDoor(w, farShop);
    patrolCar.destination = { ...targetDoor };
    setDestination(w, patrolDriver, targetDoor);
    syncPoliceFleetPassenger(w, patrolCar);

    expect(isWheelDriver(w, patrolDriver)).toBe(true);
    expect(isWheelDriver(w, patrolPartner)).toBe(false);

    tickTraffic(w);
    const ctxA = trafficContext(w);
    expect(ctxA.drivers.some((d) => d.id === patrolDriver.id)).toBe(true);
    expect(ctxA.drivers.some((d) => d.id === patrolPartner.id)).toBe(false);
    expect(
      roadAheadRoom(ctxA, patrolDriver.pos, patrolDriver.path[0]!, patrolDriver, patrolDriver.path[1]),
    ).toBeGreaterThan(0);

    for (let step = 0; step < 18; step++) {
      w.minute++;
      tickTraffic(w);
      tickPoliceFleet(w, 1);
    }
    expect(dist(patrolCar.pos, patrolStart)).toBeGreaterThan(35);

    // Case B: Police-case task (`routeTask`) where higher-ID officer drives and lower-ID crewmate rides along
    const taskCar = hqCars[1]!;
    const sortedTaskCrew = [...taskCar.crewIds].sort((a, b) => a - b) as [number, number];
    const taskPartner = w.people[sortedTaskCrew[0]]!;
    const taskDriver = w.people[sortedTaskCrew[1]]!;
    expect(taskPartner.id).toBeLessThan(taskDriver.id);

    taskDriver.buildingId = policeHQ.id;
    taskPartner.buildingId = policeHQ.id;
    taskDriver.inVehicle = false;
    taskPartner.inVehicle = false;
    delete taskDriver.policeTask;
    delete taskPartner.policeTask;

    const now = campaignMinute(w);
    const crime: CrimeRecord = {
      id: w.sequences.crime++,
      week: w.week,
      gangId: sim.playerGang.id,
      perpetratorId: sim.playerGang.bossId,
      kind: 'raid',
      buildingId: farShop.id,
      victimId: null,
      witnesses: [],
      arrestRisk: 0.8,
      reported: true,
      reportedAt: now - 40,
      investigatorId: taskDriver.id,
    };
    w.crimes.push(crime);
    ensurePoliceFile(w, crime, targetDoor);

    taskDriver.policeTask = {
      crimeId: crime.id,
      kind: 'surveillance',
      phase: 'travelling',
      target: { ...targetDoor },
      until: now + 240,
      workLeft: 20,
      squadCarKey: taskCar.key,
    };
    // Seat both in the squad car outside policeHQ as after boarding completes
    taskCar.driverId = taskDriver.id;
    taskCar.partnerId = taskPartner.id;
    taskCar.state = 'responding';
    const taskStart = { ...taskCar.stationSlotPos };
    taskCar.pos = { ...taskStart };
    taskDriver.buildingId = null;
    taskPartner.buildingId = null;
    taskDriver.inVehicle = true;
    taskPartner.inVehicle = true;
    taskDriver.pos = { ...taskStart };
    setDestination(w, taskDriver, targetDoor);
    syncPoliceFleetPassenger(w, taskCar);

    tickTraffic(w);
    const ctxB = trafficContext(w);
    expect(ctxB.drivers.some((d) => d.id === taskDriver.id)).toBe(true);
    expect(ctxB.drivers.some((d) => d.id === taskPartner.id)).toBe(false);
    expect(
      roadAheadRoom(ctxB, taskDriver.pos, taskDriver.path[0]!, taskDriver, taskDriver.path[1]),
    ).toBeGreaterThan(0);

    for (let step = 0; step < 18; step++) {
      w.minute++;
      tickTraffic(w);
      tickPoliceCases(w, sim.rng, 1);
    }
    expect(dist(taskCar.pos, taskStart)).toBeGreaterThan(35);
  });

  it('ignores same-tick dismounted drivers and lets following cars pass mid-block vehicles stalled >= 4 minutes', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 616, citySize: 10 });
    sim.launchWeek();
    const w = sim.world;
    w.minute = 10 * 60;
    // Clear ambient cars so roadAheadRoom tests pure sim-driver interactions on line 2
    const laneY = 2 * CELL + LANE_OFFSET;
    const leader = Object.values(w.people).find((p) => p.role === 'citizen' && p.status === 'active')!;
    const follower = Object.values(w.people).find(
      (p) => p.role === 'citizen' && p.status === 'active' && p.id !== leader.id,
    )!;

    leader.buildingId = null;
    leader.inVehicle = true;
    leader.pos = { x: 2 * CELL + 24, y: laneY };
    leader.dest = { x: 4 * CELL, y: laneY };
    leader.path = [{ x: 3 * CELL, y: laneY }, { x: 4 * CELL, y: laneY }];

    follower.buildingId = null;
    follower.inVehicle = true;
    follower.pos = { x: 2 * CELL + 17, y: laneY };
    follower.dest = { x: 4 * CELL, y: laneY };
    follower.path = [{ x: 3 * CELL, y: laneY }, { x: 4 * CELL, y: laneY }];

    tickTraffic(w);
    let ctx = trafficContext(w);
    ctx.carsByStreet.clear();

    // Initially blocked behind moving/freshly-stopped leader 7m ahead (FOLLOW_GAP = 7 -> room = 0)
    expect(roadAheadRoom(ctx, follower.pos, follower.path[0]!, follower)).toBe(0);

    // Same-tick dismount: leader steps out onto footway mid-tick before follower's system runs
    leader.inVehicle = false;
    expect(roadAheadRoom(ctx, follower.pos, follower.path[0]!, follower)).toBe(Infinity);

    // Re-seat leader and freeze him motionless mid-block for 4 consecutive minutes
    leader.inVehicle = true;
    for (let step = 0; step < 4; step++) {
      w.minute++;
      tickTraffic(w);
      ctx = trafficContext(w);
      ctx.carsByStreet.clear();
    }
    expect(roadAheadRoom(ctx, follower.pos, follower.path[0]!, follower)).toBe(Infinity);
  });

  it('drives a gang Lawyer staff car through active policeFleet traffic to complete investigateCrime and bribeClerkJury', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 617, citySize: 10, startMoney: 250_000 });
    const w = sim.world;
    const gang = sim.playerGang;
    w.orders = {};
    w.specialistJobs = {};
    for (const t of Object.values(w.teams)) {
      t.orderIds = [];
      t.timeUsed = 0;
    }

    // Force every squad car crew order so higher Person.id drives and lower Person.id is partner
    for (const car of Object.values(w.policeFleet ?? {})) {
      const sorted = [...car.crewIds].sort((a, b) => b - a) as [number, number];
      car.crewIds = sorted;
    }

    const lawyer = Object.values(w.people).find((p) => p.role === 'lawyer' && p.gangId == null)!;
    expect(hireRecruit(w, gang.id, lawyer.id, 'pool').ok).toBe(true);
    gang.vehicles.coupe++;
    expect(assignStaffVehicle(w, gang.id, 'lawyer', 'coupe').ok).toBe(true);

    const policeHQ = allBuildings(w).find((b) => b.typeId === 'policeHQ')!;
    const hqOfficerId =
      Object.values(w.policeFleet ?? {}).find((c) => c.homeStationId === policeHQ.id)?.crewIds[0] ??
      w.policeIds[0]!;

    const now = campaignMinute(w);
    const crime: CrimeRecord = {
      id: w.sequences.crime++,
      week: w.week,
      gangId: gang.id,
      perpetratorId: gang.bossId,
      kind: 'extort',
      buildingId: null,
      victimId: null,
      witnesses: [],
      arrestRisk: 0.7,
      reported: true,
      reportedAt: now,
      investigatorId: hqOfficerId,
    };
    w.crimes.push(crime);
    ensurePoliceFile(w, crime, buildingDoor(w, policeHQ));

    const jurors = Object.values(w.people)
      .filter((p) => p.role === 'owner' && p.status === 'active')
      .slice(0, 6)
      .map((p) => p.id);
    const defendantId = w.teams[gang.teamIds[0]]!.lieutenantId;
    const caseId = 9001;
    w.cases[caseId] = {
      id: caseId,
      gangId: gang.id,
      defendantId,
      crime: 'extort',
      strength: 65,
      witnessIds: [],
      jurorIds: jurors,
      judgeId: w.judgeIds[0]!,
      daId: w.daIds[0]!,
      weeksToTrial: 1,
      trialAt: now + 9 * FULL_DAY_MINUTES,
      status: 'awaiting',
      knowsWitnesses: false,
      knowsJurors: false,
      judgeBribed: false,
      bribedWitnessIds: [],
      bribedJurorIds: [],
    };

    expect(orderCrimeInquiry(w, gang.id, crime.id).ok).toBe(true);
    expect(orderClerkJuryBribe(w, gang.id, caseId).ok).toBe(true);

    const jobs = Object.values(w.specialistJobs!);
    expect(jobs).toHaveLength(2);

    sim.launchWeek();
    for (let step = 0; step < 900 && jobs.some((j) => j.state !== 'done'); step++) {
      sim.advance(1, 1);
    }

    expect(jobs.every((j) => j.state === 'done')).toBe(true);
    expect(crime.investigatorKnown).toBe(true);
    expect(w.cases[caseId]!.knowsJurors).toBe(true);
    expect(w.cases[caseId]!.leakedByClerk).toBe(true);
  });
});
