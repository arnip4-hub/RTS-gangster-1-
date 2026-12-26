import { campaignMinute, FULL_DAY_MINUTES } from './calendar';
import { BLOCK_SIZE } from './constants';
import { activeBlocks, cityStreetInset, hasFootway } from './cityLayout';
import { clearDestination, setDestination, stepPerson } from './movement';
import { policeFacilities } from './policeStations';
import { specialistParticipants, specialistVisitTargets } from './specialistJobs';
import { trafficContext } from './traffic';
import { parkedSpots } from './transport';
import type { Block, Building, Person, PoliceSquadCar, Vec2, WorldState } from './types';
import { buildingDoor, dist } from './world';
import { onRoad, parkingSpot, pavementBeside, roadHeading } from './vehicleNavigation';

const BOARDING_TIMEOUT = 45;

export function startPoliceBoarding(w: WorldState, car: PoliceSquadCar, state: 'boardingStation' | 'boardingScene'): void {
  if (car.state !== state || car.boardingSince == null) car.boardingSince = campaignMinute(w);
  delete car.patrolRetryAt;
  car.state = state;
}

export function policeBoardingTimedOut(w: WorldState, car: PoliceSquadCar): boolean {
  const now = campaignMinute(w);
  car.boardingSince ??= now;
  return now - car.boardingSince >= BOARDING_TIMEOUT;
}

export function releasePoliceBoarding(w: WorldState, car: PoliceSquadCar): void {
  car.state = car.state === 'boardingStation' ? 'parkedStation' : 'parkedScene';
  car.driverId = car.partnerId = null;
  delete car.boardingSince;
  delete car.destination;
  delete car.taskTarget;
  delete car.crimeId;
  if (car.state === 'parkedStation') car.patrolRetryAt = campaignMinute(w) + 15;
}

function activePolice(w: WorldState): Person[] {
  return w.policeIds.map((id) => w.people[id]).filter((p): p is Person =>
    !!p && p.role === 'police' && p.status === 'active');
}

function fleetSize(officerCount: number): number {
  if (officerCount < 2) return 0;
  return Math.min(12, Math.max(2, Math.floor(officerCount / 3)));
}

function stationQuotas(size: number, facilities: Building[]): number[] {
  const weights = facilities.map((station) => station.typeId === 'policeHQ' ? 4 : 2);
  if (!weights.length) return [];
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const quotas = weights.map((weight) => Math.floor(size * weight / total));
  let remainder = size - quotas.reduce((sum, quota) => sum + quota, 0);
  const order = weights.map((weight, i) => ({ i, remainder: size * weight % total }))
    .sort((a, b) => b.remainder - a.remainder || a.i - b.i);
  for (let i = 0; i < remainder; i++) quotas[order[i % order.length].i]++;
  return quotas;
}

function moveIntoStation(w: WorldState, p: Person, stationId: number): void {
  clearDestination(p);
  p.inVehicle = false;
  p.buildingId = stationId;
  p.pos = { ...w.lots[w.buildings[stationId].lotId].center };
}

/** Create the persistent fleet without drawing from the simulation RNG. */
export function ensurePoliceFleet(w: WorldState, placeCrewsAtStations = false): Record<string, PoliceSquadCar> {
  if (w.policeFleet) return w.policeFleet;
  const facilities = policeFacilities(w);
  const officers = activePolice(w);
  const size = fleetSize(officers.length);
  const quotas = stationQuotas(size, facilities);
  const usedSpots: Vec2[] = [];
  const fleet: Record<string, PoliceSquadCar> = {};
  let officerIndex = 0;

  facilities.forEach((station, facilityIndex) => {
    for (let slot = 0; slot < (quotas[facilityIndex] ?? 0); slot++) {
      const crew = officers.slice(officerIndex, officerIndex + 2);
      if (crew.length < 2) break;
      officerIndex += 2;
      const key = `police:${station.id}:${slot}`;
      const stationSlotPos = parkingSpot(w, buildingDoor(w, station), usedSpots);
      usedSpots.push(stationSlotPos);
      const car: PoliceSquadCar = {
        key,
        homeStationId: station.id,
        slot,
        stationSlotPos: { ...stationSlotPos },
        stationSlotFacing: roadHeading(w, stationSlotPos),
        pos: { ...stationSlotPos },
        state: 'parkedStation',
        driverId: null,
        partnerId: null,
        crewIds: [crew[0].id, crew[1].id],
      };
      fleet[key] = car;
      if (placeCrewsAtStations) {
        for (const officer of crew) moveIntoStation(w, officer, station.id);
      }
    }
  });
  w.policeFleet = fleet;
  return fleet;
}

const policeFleetCrewCache = new WeakMap<
  WorldState,
  { fleetRef: Record<string, PoliceSquadCar> | undefined; week: number; minute: number; ids: Set<number> }
>();

export function policeFleetOfficer(w: WorldState, officerId: number): boolean {
  const fleet = w.policeFleet;
  if (!fleet) return false;
  let cached = policeFleetCrewCache.get(w);
  if (!cached || cached.fleetRef !== fleet || cached.week !== w.week || cached.minute !== w.minute) {
    const ids = new Set<number>();
    for (const car of Object.values(fleet)) {
      ids.add(car.crewIds[0]);
      ids.add(car.crewIds[1]);
    }
    cached = { fleetRef: fleet, week: w.week, minute: w.minute, ids };
    policeFleetCrewCache.set(w, cached);
  }
  return cached.ids.has(officerId);
}

function activeCrew(w: WorldState, car: PoliceSquadCar): [Person, Person] | undefined {
  const driver = w.people[car.crewIds[0]], partner = w.people[car.crewIds[1]];
  if (!driver || !partner || driver.status !== 'active' || partner.status !== 'active' ||
      driver.role !== 'police' || partner.role !== 'police') return undefined;
  return [driver, partner];
}

function isActivePolice(p: Person | undefined): boolean {
  return !!p && p.role === 'police' && p.status === 'active';
}

function detachNonPoliceFromCar(w: WorldState, carKey: string, id: number | null): void {
  if (id == null) return;
  const p = w.people[id];
  if (!p || isActivePolice(p)) return;
  if (p.emergencyResponse?.squadCarKey === carKey) delete p.emergencyResponse;
  if (p.policeTask?.squadCarKey === carKey) delete p.policeTask;
  if (p.inVehicle && !p.vehicleKey) {
    p.inVehicle = false;
    if (onRoad(w, p.pos)) p.pos = pavementBeside(w, p.pos);
    if (!p.streetOrder && p.orderId == null) clearDestination(p);
  }
}

function replaceUnavailableCrews(w: WorldState, fleet: Record<string, PoliceSquadCar>): void {
  const assigned = new Set<number>();
  const cars = Object.values(fleet).sort((a, b) => a.key.localeCompare(b.key));
  for (const car of cars) {
    for (const id of car.crewIds) {
      if (isActivePolice(w.people[id])) assigned.add(id);
    }
  }

  const pickReplacement = (excludeId?: number): Person | undefined => {
    const free = activePolice(w).find(
      (p) =>
        p.id !== excludeId &&
        !assigned.has(p.id) &&
        !p.emergencyResponse &&
        !p.policeTask &&
        !p.streetOrder &&
        p.orderId == null &&
        !p.inVehicle,
    );
    if (free) return free;
    const anyActive = activePolice(w).find((p) => p.id !== excludeId && !assigned.has(p.id));
    if (anyActive) return anyActive;
    return Object.values(w.people).find((p) => p.role === 'police' && p.id !== excludeId && !assigned.has(p.id))
      ?? Object.values(w.people).find((p) => p.role === 'police' && p.id !== excludeId);
  };

  for (const car of cars) {
    const driver = car.driverId == null ? undefined : w.people[car.driverId];
    const partner = car.partnerId == null ? undefined : w.people[car.partnerId];
    const driverOk = isActivePolice(driver);
    const partnerOk = isActivePolice(partner);

    if (car.state !== 'parkedStation' || car.driverId != null || car.partnerId != null) {
      if (!driverOk) detachNonPoliceFromCar(w, car.key, car.driverId);
      if (!partnerOk) detachNonPoliceFromCar(w, car.key, car.partnerId);

      const unattendedScene = car.state === 'parkedScene' && car.driverId == null && car.partnerId == null;
      const soloTask = driverOk && car.partnerId == null && driver?.policeTask?.squadCarKey === car.key;
      if ((!driverOk || !partnerOk) && !unattendedScene && !soloTask) {
        const survivor = driverOk ? driver! : partnerOk ? partner! : undefined;
        if (survivor && (survivor.inVehicle || car.state === 'patrolling' || car.state === 'responding' || car.state === 'returning' || car.state === 'parkedScene' || car.state === 'boardingScene')) {
          car.driverId = survivor.id;
          car.partnerId = null;
          if (survivor.emergencyResponse?.squadCarKey === car.key) {
            delete survivor.emergencyResponse;
          }
          if (!survivor.policeTask) {
            car.state = 'returning';
            survivor.buildingId = null;
            survivor.inVehicle = true;
            survivor.pos = { ...car.pos };
            car.destination = { ...car.stationSlotPos };
            delete car.crimeId;
            delete car.taskTarget;
            clearDestination(survivor);
            setDestination(w, survivor, car.stationSlotPos);
          }
        } else {
          if (survivor) {
            if (survivor.emergencyResponse?.squadCarKey === car.key) delete survivor.emergencyResponse;
            if (survivor.policeTask?.squadCarKey === car.key) delete survivor.policeTask.squadCarKey;
            if (survivor.inVehicle && !survivor.vehicleKey) {
              survivor.inVehicle = false;
              if (onRoad(w, survivor.pos)) survivor.pos = pavementBeside(w, survivor.pos);
            }
          }
          car.pos = { ...car.stationSlotPos };
          car.state = 'parkedStation';
          car.driverId = null;
          car.partnerId = null;
          delete car.destination;
          delete car.crimeId;
          delete car.taskTarget;
        }
      }
    }

    const crew: [number, number] = [car.crewIds[0], car.crewIds[1]];
    if (car.driverId != null) crew[0] = car.driverId;
    if (car.partnerId != null && car.partnerId !== crew[0]) crew[1] = car.partnerId;

    for (let slot = 0; slot < 2; slot++) {
      const other = crew[1 - slot];
      const current = w.people[crew[slot]];
      if (current && current.role === 'police' && current.id !== other && (current.status === 'active' || car.driverId != null)) {
        assigned.add(current.id);
        continue;
      }
      const replacement = pickReplacement(other);
      if (replacement) {
        crew[slot] = replacement.id;
        assigned.add(replacement.id);
      }
    }
    if (
      crew[0] === crew[1] ||
      !w.people[crew[0]] ||
      !w.people[crew[1]] ||
      w.people[crew[0]].role !== 'police' ||
      w.people[crew[1]].role !== 'police'
    ) {
      for (const p of Object.values(w.people)) {
        if (p.emergencyResponse?.squadCarKey === car.key) delete p.emergencyResponse.squadCarKey;
        if (p.policeTask?.squadCarKey === car.key) delete p.policeTask.squadCarKey;
      }
      delete fleet[car.key];
      continue;
    }
    car.crewIds = crew;
  }
}

export function reconcilePoliceFleetCrews(w: WorldState): void {
  if (!w.policeFleet) return;
  replaceUnavailableCrews(w, w.policeFleet);
}

function syncPassenger(driver: Person, partner: Person): void {
  partner.buildingId = null;
  partner.pos = { ...driver.pos };
  partner.inVehicle = driver.inVehicle;
  partner.dest = driver.dest ? { ...driver.dest } : null;
  partner.path = driver.path.map((point) => ({ ...point }));
  partner.halted = driver.halted;
}

function startStationDeparture(w: WorldState, car: PoliceSquadCar, crew: [Person, Person]): void {
  const station = w.buildings[car.homeStationId];
  if (!station || station.state === 'destroyed') return;
  const [driver, partner] = crew;
  car.driverId = driver.id;
  car.partnerId = partner.id;
  startPoliceBoarding(w, car, 'boardingStation');
  const kerb = pavementBeside(w, car.pos);
  for (const officer of crew) {
    if (officer.buildingId != null) {
      const building = w.buildings[officer.buildingId];
      if (building) officer.pos = buildingDoor(w, building);
    }
    officer.buildingId = null;
    officer.inVehicle = false;
    clearDestination(officer);
    setDestination(w, officer, kerb);
  }
}

const footwayBlocksCache = new WeakMap<WorldState, Block[]>();

function getFootwayBlocks(w: WorldState): Block[] {
  let cached = footwayBlocksCache.get(w);
  if (!cached) {
    cached = activeBlocks(w).filter(hasFootway).sort((a, b) => a.id - b.id);
    footwayBlocksCache.set(w, cached);
  }
  return cached;
}

function patrolDestination(w: WorldState, car: PoliceSquadCar, stepBias = 0): Vec2 | undefined {
  const station = w.buildings[car.homeStationId];
  if (!station) return undefined;
  const origin = w.lots[station.lotId].center;
  const blocks = getFootwayBlocks(w)
    .filter((block) => Math.abs(block.center.x - origin.x) + Math.abs(block.center.y - origin.y) <= BLOCK_SIZE * 9);
  if (!blocks.length) return undefined;
  const minSep = BLOCK_SIZE * 1.25;
  const maxStep = BLOCK_SIZE * 3.0;
  const farFromCar = (pt: Vec2) => dist(pt, car.pos) > minSep;
  const beatStepFromCar = (pt: Vec2) => {
    const d = dist(pt, car.pos);
    return d > minSep && d <= maxStep;
  };
  const hotStep = blocks.filter((block) => block.crimeHeat > 20 && beatStepFromCar(block.center));
  const hotFar = blocks.filter((block) => block.crimeHeat > 20 && farFromCar(block.center));
  const anyStep = blocks.filter((block) => beatStepFromCar(block.center));
  const anyFar = blocks.filter((block) => farFromCar(block.center));
  const candidates =
    hotStep.length > 0
      ? hotStep
      : hotFar.length > 0
        ? hotFar
        : anyStep.length > 0
          ? anyStep
          : anyFar.length > 0
            ? anyFar
            : blocks;
  const taken = parkedSpots(w, car.key);
  const posSalt =
    Math.imul(Math.round(car.pos.x / 12), 31) + Math.imul(Math.round(car.pos.y / 12), 17);
  const baseIndex =
    (((car.slot * 17 + w.minute * 3 + car.homeStationId + posSalt + stepBias * 7) %
      candidates.length) +
      candidates.length) %
    candidates.length;
  for (let offset = 0; offset < candidates.length; offset++) {
    const block = candidates[(baseIndex + offset) % candidates.length];
    const spot = parkingSpot(w, block.center, taken);
    if (dist(spot, car.pos) > minSep || anyFar.length === 0) return spot;
  }
  return parkingSpot(w, candidates[baseIndex].center, taken);
}

function tickStationBoarding(w: WorldState, car: PoliceSquadCar, minutes: number, traffic: ReturnType<typeof trafficContext>): void {
  const lead = car.driverId == null ? undefined : w.people[car.driverId];
  if (lead?.policeTask?.squadCarKey === car.key) return;
  const crew = activeCrew(w, car);
  if (!crew) {
    releasePoliceBoarding(w, car);
    return;
  }
  const [driver, partner] = crew;
  const kerb = pavementBeside(w, car.pos);
  const reach = 5.5 + cityStreetInset(w);
  const withinReach = (officer: Person) =>
    dist(officer.pos, kerb) <= 3.5 || dist(officer.pos, car.pos) <= reach;
  const canBoard = (officer: Person) => officer.buildingId == null && !officer.policeTask &&
    !officer.streetOrder && officer.orderId == null &&
    (!officer.emergencyResponse || officer.emergencyResponse.squadCarKey === car.key);
  for (const officer of crew) {
    if (canBoard(officer) && !withinReach(officer)) {
      if (!officer.dest || dist(officer.dest, kerb) > 1.5) setDestination(w, officer, kerb);
      stepPerson(officer, minutes, traffic);
    }
  }
  if (crew.some((officer) => !canBoard(officer) || !withinReach(officer))) {
    if (!policeBoardingTimedOut(w, car)) return;
    releasePoliceBoarding(w, car);
    for (const officer of crew) {
      const response = officer.emergencyResponse;
      if (response?.squadCarKey === car.key) {
        delete response.squadCarKey;
        delete response.leadResponderId;
        response.vehicle = false;
        response.target = { ...response.lookAt };
        if (officer.buildingId == null) setDestination(w, officer, response.target);
        else delete officer.emergencyResponse;
      } else if (canBoard(officer)) clearDestination(officer);
    }
    return;
  }
  delete car.boardingSince;
  for (const officer of crew) {
    officer.pos = { ...car.pos };
    officer.inVehicle = true;
    clearDestination(officer);
  }
  if (car.destination) {
    car.state = 'responding';
    setDestination(w, driver, car.destination);
  } else {
    car.state = 'patrolling';
    const target = patrolDestination(w, car);
    if (target) {
      car.destination = target;
      setDestination(w, driver, target);
    }
  }
  syncPassenger(driver, partner);
}

function tickPatrolling(
  w: WorldState,
  car: PoliceSquadCar,
  minutes: number,
  traffic: ReturnType<typeof trafficContext>,
  awaited: ReadonlySet<number>,
  meeting: ReadonlySet<number>,
): void {
  const crew = activeCrew(w, car);
  if (!crew) {
    car.state = 'parkedStation';
    car.driverId = car.partnerId = null;
    delete car.destination;
    return;
  }
  const [driver, partner] = crew;
  if (!driver.inVehicle) {
    startPoliceBoarding(w, car, 'boardingStation');
    return;
  }
  if (
    awaited.has(driver.id) ||
    awaited.has(partner.id) ||
    meeting.has(driver.id) ||
    meeting.has(partner.id)
  ) {
    if (driver.dest) clearDestination(driver);
    delete car.destination;
    syncPassenger(driver, partner);
    return;
  }
  if (!driver.dest) {
    const target = patrolDestination(w, car, 0);
    if (target) {
      car.destination = target;
      setDestination(w, driver, target);
    }
  }
  if (driver.dest) stepPerson(driver, minutes, traffic);
  car.pos = { ...driver.pos };
  if (!driver.dest) {
    const nextTarget = patrolDestination(w, car, 1);
    if (nextTarget) {
      car.destination = nextTarget;
      setDestination(w, driver, nextTarget);
    }
  }
  syncPassenger(driver, partner);
}

function tickReturning(w: WorldState, car: PoliceSquadCar, minutes: number, traffic: ReturnType<typeof trafficContext>): void {
  if (car.driverId == null) {
    car.partnerId = null;
    car.pos = { ...car.stationSlotPos };
    car.state = 'parkedStation';
    return;
  }
  const driver = w.people[car.driverId];
  const partner = car.partnerId == null ? undefined : w.people[car.partnerId];
  const station = w.buildings[car.homeStationId];
  if (!driver || !isActivePolice(driver) || !station) {
    car.driverId = car.partnerId = null;
    car.pos = { ...car.stationSlotPos };
    car.state = 'parkedStation';
    return;
  }
  const activeRiders = partner && isActivePolice(partner) ? [driver, partner] : [driver];
  const door = buildingDoor(w, station);
  if (driver.inVehicle) {
    if (!driver.dest || dist(driver.dest, car.stationSlotPos) > 1) {
      car.destination = { ...car.stationSlotPos };
      setDestination(w, driver, car.stationSlotPos);
    }
    if (driver.dest) stepPerson(driver, minutes, traffic);
    car.pos = { ...driver.pos };
    if (partner && isActivePolice(partner)) syncPassenger(driver, partner);
    if (driver.dest) return;
    car.pos = { ...car.stationSlotPos };
    for (const officer of activeRiders) {
      officer.inVehicle = false;
      officer.pos = onRoad(w, car.pos) ? pavementBeside(w, car.pos) : { ...car.pos };
      clearDestination(officer);
      setDestination(w, officer, door);
    }
  }
  for (const officer of activeRiders) {
    if (!officer.dest && dist(officer.pos, door) > 3.2) setDestination(w, officer, door);
    if (officer.dest) stepPerson(officer, minutes, traffic);
    if (!officer.dest && dist(officer.pos, door) <= 3.2) {
      officer.buildingId = station.id;
      officer.pos = { ...w.lots[station.lotId].center };
      officer.inVehicle = false;
    }
  }
  if (activeRiders.every((officer) => officer.buildingId === station.id)) {
    car.driverId = car.partnerId = null;
    car.state = 'parkedStation';
    delete car.destination;
    delete car.crimeId;
    delete car.taskTarget;
  }
}

/** Advance routine patrol shifts and the physical station boarding/return legs. */
export function tickPoliceFleet(w: WorldState, minutes = 1): void {
  if (minutes <= 0) return;
  const fleet = ensurePoliceFleet(w);
  replaceUnavailableCrews(w, fleet);
  const traffic = trafficContext(w);
  const clock = w.minute % FULL_DAY_MINUTES;
  const night = clock < 5 * 60 || clock >= 23 * 60;
  const activeCount = night
    ? Math.min(Object.keys(fleet).length, Math.max(2, Math.ceil(Object.keys(fleet).length * 0.23)))
    : Math.ceil(Object.keys(fleet).length * 0.65);
  const cars = Object.values(fleet).sort((a, b) => a.homeStationId - b.homeStationId || a.slot - b.slot);
  const stations = [...new Set(cars.map((car) => car.homeStationId))];
  const groups = stations.map((stationId) => cars.filter((car) => car.homeStationId === stationId));
  const offset = groups.length ? Math.floor(w.minute / (4 * 60)) % groups.length : 0;
  const selected: PoliceSquadCar[] = [];
  for (let round = 0; selected.length < activeCount; round++) {
    let added = false;
    for (let i = 0; i < groups.length && selected.length < activeCount; i++) {
      const group = groups[(i + offset) % groups.length];
      const car = group[round];
      if (car) { selected.push(car); added = true; }
    }
    if (!added) break;
  }
  const activeKeys = new Set(selected.map((car) => car.key));
  const awaited = specialistVisitTargets(w);
  const meeting = specialistParticipants(w);

  for (const car of cars) {
    if (car.state === 'responding' || car.state === 'parkedScene' || car.state === 'boardingScene') continue;
    const crew = activeCrew(w, car);
    if (
      car.state === 'parkedStation' &&
      activeKeys.has(car.key) && (car.patrolRetryAt ?? 0) <= campaignMinute(w) &&
      crew?.every(
        (p) =>
          p.status === 'active' &&
          !p.emergencyResponse &&
          !p.policeTask &&
          !p.streetOrder &&
          p.orderId == null &&
          !awaited.has(p.id) &&
          !meeting.has(p.id),
      )
    ) {
      startStationDeparture(w, car, crew);
    }
    if (car.state === 'boardingStation') tickStationBoarding(w, car, minutes, traffic);
    else if (car.state === 'patrolling') {
      if (!activeKeys.has(car.key)) {
        car.state = 'returning';
      } else tickPatrolling(w, car, minutes, traffic, awaited, meeting);
    } else if (car.state === 'returning') {
      const lead = car.driverId == null ? undefined : w.people[car.driverId];
      if (!lead?.emergencyResponse && !lead?.policeTask) tickReturning(w, car, minutes, traffic);
    }
  }
}

export interface PoliceFleetDispatch {
  desiredOfficers: number;
  crimeId?: number;
  buildingId?: number;
  rescueCaptiveId?: number;
  lookAt: Vec2;
  durationMinutes: number;
}

function syntheticCluster(w: WorldState): boolean {
  const officers = activePolice(w);
  if (officers.length < 10) return false;
  const anchor = officers[0].pos;
  return officers.every((officer) => officer.buildingId == null && !officer.inVehicle &&
    Math.hypot(officer.pos.x - anchor.x, officer.pos.y - anchor.y) <= 1);
}

/** Dispatch persistent two-officer cars; callers retain the returned lead officer order. */
export function dispatchPoliceFleet(w: WorldState, request: PoliceFleetDispatch): Person[] {
  const fleet = ensurePoliceFleet(w);
  replaceUnavailableCrews(w, fleet);
  const readyScore = (car: PoliceSquadCar) => {
    if (car.state === 'patrolling') return 0;
    const crew = activeCrew(w, car);
    if (crew?.every((p) => p.buildingId === car.homeStationId || dist(p.pos, car.pos) <= 45)) return 0;
    return 1;
  };
  const cars = Object.values(fleet).filter((car) =>
    car.state === 'parkedStation' || car.state === 'patrolling')
    .sort((a, b) => readyScore(a) - readyScore(b) || dist(a.pos, request.lookAt) - dist(b.pos, request.lookAt) || a.key.localeCompare(b.key));
  const needed = Math.ceil(Math.max(1, request.desiredOfficers) / 2);
  const taken: Vec2[] = [];
  const result: Person[] = [];
  const synthetic = syntheticCluster(w);

  for (const car of cars) {
    if (result.length >= needed * 2) break;
    const crew = activeCrew(w, car);
    if (!crew || crew.some((p) => p.emergencyResponse || p.policeTask || p.streetOrder || p.orderId != null)) continue;
    const [driver, partner] = crew;
    const station = w.buildings[car.homeStationId];
    if (!station) continue;
    car.driverId = driver.id;
    car.partnerId = partner.id;

    if (car.state === 'parkedStation' && synthetic) {
      car.pos = parkingSpot(w, request.lookAt, taken);
      taken.push(car.pos);
      for (const officer of crew) {
        officer.buildingId = null;
        officer.pos = { ...car.pos };
        officer.inVehicle = true;
        clearDestination(officer);
      }
    } else if (car.state === 'parkedStation') {
      car.driverId = driver.id;
      car.partnerId = partner.id;
      startPoliceBoarding(w, car, 'boardingStation');
      const kerb = pavementBeside(w, car.pos);
      const stationDoor = buildingDoor(w, station);
      for (const officer of crew) {
        if (officer.buildingId != null) {
          officer.pos = { ...stationDoor };
        }
        officer.buildingId = null;
        officer.inVehicle = false;
        clearDestination(officer);
        setDestination(w, officer, kerb);
      }
    }

    const target = parkingSpot(w, request.lookAt, taken);
    taken.push(target);
    car.destination = target;
    car.crimeId = request.crimeId;
    if (car.state === 'patrolling' || synthetic) {
      car.state = 'responding';
      driver.inVehicle = true;
      partner.inVehicle = true;
      driver.pos = { ...car.pos };
      partner.pos = { ...car.pos };
      setDestination(w, driver, target);
      syncPassenger(driver, partner);
    }
    const response = {
      week: w.week,
      buildingId: request.buildingId ?? null,
      ...(request.crimeId == null ? {} : { crimeId: request.crimeId }),
      ...(request.rescueCaptiveId == null ? {} : { rescueCaptiveId: request.rescueCaptiveId }),
      startMinute: w.minute,
      untilMinute: w.minute + request.durationMinutes,
      kind: 'police' as const,
      stage: 'approaching' as const,
      target,
      lookAt: { ...request.lookAt },
      home: { ...car.stationSlotPos },
      homeBuildingId: station.id,
      vehicle: true,
      leadResponderId: driver.id,
      squadCarKey: car.key,
    };
    driver.emergencyResponse = { ...response };
    partner.emergencyResponse = { ...response };
    result.push(driver, partner);
  }
  return result;
}

export function policeFleetCar(w: WorldState, key: string | undefined): PoliceSquadCar | undefined {
  return key == null ? undefined : w.policeFleet?.[key];
}

export function assignPoliceCarForTask(w: WorldState, officer: Person): PoliceSquadCar | undefined {
  const fleet = ensurePoliceFleet(w);
  replaceUnavailableCrews(w, fleet);
  const current = Object.values(fleet).find((car) =>
    car.crewIds.includes(officer.id) && ['parkedStation', 'patrolling', 'parkedScene'].includes(car.state));
  if (current) return current;
  if (Object.values(fleet).some((car) => car.crewIds.includes(officer.id))) return undefined;
  const preferWagon = officer.policeTask?.kind === 'arrest';
  const reserve = Object.values(fleet).filter((car) => car.state === 'parkedStation' &&
    car.driverId == null && car.partnerId == null)
    .sort((a, b) => {
      if (
        preferWagon &&
        a.homeStationId === b.homeStationId &&
        w.buildings[a.homeStationId]?.typeId === 'policeHQ'
      ) {
        const wagonDiff = Number(b.slot % 3 === 2) - Number(a.slot % 3 === 2);
        if (wagonDiff !== 0) return wagonDiff;
      }
      return dist(a.pos, officer.pos) - dist(b.pos, officer.pos) || a.key.localeCompare(b.key);
    })
    .find((car) => {
      const crew = activeCrew(w, car);
      return !!crew && crew.every((member) => !member.emergencyResponse && !member.policeTask &&
        !member.streetOrder && member.orderId == null && !member.inVehicle);
    });
  if (!reserve) return undefined;
  const originalCrew = activeCrew(w, reserve);
  const partner = originalCrew?.[1];
  if (!partner) return undefined;
  reserve.crewIds[0] = officer.id;
  return reserve;
}

export function syncPoliceFleetPassenger(w: WorldState, car: PoliceSquadCar): void {
  if (car.driverId == null || car.partnerId == null) return;
  const driver = w.people[car.driverId], partner = w.people[car.partnerId];
  if (driver && partner && driver.inVehicle) syncPassenger(driver, partner);
}
