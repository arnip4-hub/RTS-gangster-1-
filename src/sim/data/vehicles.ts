import type { MunicipalVehicleId, Person } from '../types';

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
};

export function isMunicipalVehicleId(id: string): id is MunicipalVehicleId {
  return id === 'hearse' || id === 'fireEngine';
}

export function municipalResponderSpeedMultiplier(p: Person): number | null {
  const kind = p.emergencyResponse?.vehicleKind;
  if (!kind) return null;
  const def = MUNICIPAL_VEHICLES[kind];
  if (!def) return null;
  return p.emergencyResponse?.stage === 'returning' ? def.returnSpeed : def.speed;
}
