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
 * Permanent, zero-allocation `O(1)` chassis assignment for a `PoliceSquadCar`
 * derived solely from its deterministic slot (`car.slot % 3 === 2 ? 'paddyWagon' : 'policeCruiser'`),
 * preventing per-frame `w.people` allocations and mid-street vehicle shapeshifting during arrests.
 */
export function policeSquadVehicleKind(
  _w: WorldState | undefined,
  car: Pick<PoliceSquadCar, 'slot' | 'key'>,
): 'policeCruiser' | 'paddyWagon' {
  return car.slot % 3 === 2 ? 'paddyWagon' : 'policeCruiser';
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
