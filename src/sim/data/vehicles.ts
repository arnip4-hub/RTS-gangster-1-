import type { MunicipalVehicleId, Person, PoliceSquadCar, WorldState } from '../types';

export interface MunicipalVehicleDef {
  id: MunicipalVehicleId;
  name: string;
  /** Outbound emergency response speed multiplier relative to `DRIVE_SPEED`. */
  speed: number;
  /** Non-emergency return speed multiplier relative to `DRIVE_SPEED`. */
  returnSpeed: number;
  capacity: number;
  purchasable: false;
  desc: string;
}

/**
 * Municipal-only responder vehicles. Never included in `VEHICLES` or `VEHICLE_ORDER`,
 * so player and AI gangs can never purchase, store, or sell them.
 */
export const MUNICIPAL_VEHICLES: Record<MunicipalVehicleId, MunicipalVehicleDef> = {
  hearse: {
    id: 'hearse',
    name: 'Coroner Hearse',
    speed: 0.9,
    returnSpeed: 0.85,
    capacity: 2,
    purchasable: false,
    desc: 'Municipal coroner coach dispatched from Police Headquarters.',
  },
  fireEngine: {
    id: 'fireEngine',
    name: 'Fire Engine',
    speed: 1.32,
    returnSpeed: 1.05,
    capacity: 6,
    purchasable: false,
    desc: '1920s open-cab municipal pumper-ladder dispatched from the nearest Fire House.',
  },
  policeCruiser: {
    id: 'policeCruiser',
    name: 'Police Cruiser',
    speed: 1.6,
    returnSpeed: 1.18,
    capacity: 4,
    purchasable: false,
    desc: '1930s black-and-white precinct patrol interceptor with roof beacon and fender siren.',
  },
  paddyWagon: {
    id: 'paddyWagon',
    name: 'Patrol Wagon',
    speed: 1.38,
    returnSpeed: 1.05,
    capacity: 8,
    purchasable: false,
    desc: '1930s enclosed steel Black Maria prisoner & raid wagon with barred side windows.',
  },
};

export function isMunicipalVehicleId(id: string): id is MunicipalVehicleId {
  return id === 'hearse' || id === 'fireEngine' || id === 'policeCruiser' || id === 'paddyWagon';
}

/**
 * Deterministically assigns `'paddyWagon'` vs `'policeCruiser'` to a `PoliceSquadCar`
 * without drawing from `sim.rng`:
 * - Transporting an arrested prisoner (`custody.transport === 'vehicle'`),
 * - Heavy `policeHQ` patrol-wagon slot (`car.slot % 3 === 2`), or
 * - Multi-officer (> 2) raid / arrest squad assigned to `car.key`.
 */
export function policeSquadVehicleKind(
  w: WorldState | undefined,
  car: PoliceSquadCar,
): 'policeCruiser' | 'paddyWagon' {
  if (w) {
    const station = w.buildings?.[car.homeStationId];
    if (station?.typeId === 'policeHQ' && car.slot % 3 === 2) {
      return 'paddyWagon';
    }
    let assignedOfficers = 0;
    for (const p of Object.values(w.people ?? {})) {
      if (
        p.status === 'arrested' &&
        p.inVehicle &&
        p.custody?.transport === 'vehicle' &&
        (p.custody.officerId === car.driverId ||
          p.custody.officerId === car.partnerId ||
          car.crewIds.includes(p.custody.officerId))
      ) {
        return 'paddyWagon';
      }
      if (
        p.role === 'police' &&
        (p.emergencyResponse?.squadCarKey === car.key || p.policeTask?.squadCarKey === car.key)
      ) {
        assignedOfficers++;
        if (assignedOfficers > 2) return 'paddyWagon';
      }
    }
  } else if (car.slot % 3 === 2) {
    return 'paddyWagon';
  }
  return 'policeCruiser';
}

export function municipalResponderSpeedMultiplier(p: Person, w?: WorldState): number | null {
  const kind = p.emergencyResponse?.vehicleKind;
  if (kind) {
    const def = MUNICIPAL_VEHICLES[kind];
    if (!def) return null;
    return p.emergencyResponse?.stage === 'returning' ? def.returnSpeed : def.speed;
  }
  if ((p.role === 'police' || p.role === 'policeChief') && p.inVehicle && w?.policeFleet) {
    const squadKey = p.emergencyResponse?.squadCarKey ?? p.policeTask?.squadCarKey;
    const car = squadKey
      ? w.policeFleet[squadKey]
      : Object.values(w.policeFleet).find(c => c.driverId === p.id || c.partnerId === p.id);
    if (car) {
      const pKind = policeSquadVehicleKind(w, car);
      return MUNICIPAL_VEHICLES[pKind].speed;
    }
  }
  return null;
}
