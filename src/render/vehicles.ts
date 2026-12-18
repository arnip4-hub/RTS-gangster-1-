import * as THREE from 'three';
import { VEHICLE_ORDER } from '../sim/constants';
import { policeSquadVehicleKind } from '../sim/data/vehicles';
import type { Person, VehicleId, VehicleTypeId, WorldState } from '../sim/types';
import { PERIOD_FLEET_PROFILES, sculptPeriodVehicleGeometry } from './sculptPeriodFleet';
import { applyProceduralVehicleFinish } from './vehiclePaint';
import { mergeCoachParts } from './sculptCoachwork';

/** Generous selection envelopes, in the same metres as the street layout. Geometry bounds are measured in the review harness. */
export const VEHICLE_PROFILE: Record<VehicleId, { length: number; width: number; height: number; nose: number; lampY: number }> = {
  coupe: { length: 4.64, width: 1.86, height: 1.92, nose: 2.15, lampY: 0.91 },
  panelVan: { ...PERIOD_FLEET_PROFILES.panelVan },
  touringSedan: { ...PERIOD_FLEET_PROFILES.touringSedan },
  truck: { length: 5.54, width: 1.98, height: 2.43, nose: 2.61, lampY: 1.06 },
  speedster: { length: 4.54, width: 1.84, height: 1.42, nose: 2.10, lampY: 0.84 },
  armoredLimo: { ...PERIOD_FLEET_PROFILES.armoredLimo },
};

export const VEHICLE_PROFILE_BY_TYPE: Record<VehicleTypeId, { length: number; width: number; height: number; nose: number; lampY: number }> = {
  ...VEHICLE_PROFILE,
  hearse: { ...VEHICLE_PROFILE.truck },
  fireEngine: { length: 6.10, width: 2.02, height: 2.08, nose: 2.86, lampY: 1.04 },
  policeCruiser: {
    length: PERIOD_FLEET_PROFILES.policeCruiser.length,
    width: PERIOD_FLEET_PROFILES.policeCruiser.width,
    height: PERIOD_FLEET_PROFILES.policeCruiser.height,
    nose: PERIOD_FLEET_PROFILES.policeCruiser.nose,
    lampY: PERIOD_FLEET_PROFILES.policeCruiser.lampY,
  },
  paddyWagon: {
    length: PERIOD_FLEET_PROFILES.paddyWagon.length,
    width: PERIOD_FLEET_PROFILES.paddyWagon.width,
    height: PERIOD_FLEET_PROFILES.paddyWagon.height,
    nose: PERIOD_FLEET_PROFILES.paddyWagon.nose,
    lampY: PERIOD_FLEET_PROFILES.paddyWagon.lampY,
  },
};

/** Returns a fresh merged geometry for callers that need the detailed road body. */
export function vehicleGeometry(kind: VehicleId | 'hearse'): THREE.BufferGeometry {
  return sculptPeriodVehicleGeometry(kind, 'high');
}

export function createVehicleMaterial(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ roughness: .48, metalness: .17, vertexColors: true });
  material.onBeforeCompile = applyProceduralVehicleFinish;
  material.customProgramCacheKey = () => 'og-period-vehicle-v2';
  return material;
}

export function vehicleLightGeometry(): THREE.BufferGeometry {
  const parts: Parameters<typeof mergeCoachParts>[0] = [];
  for (const side of [-1, 1]) {
    const geometry = new THREE.SphereGeometry(.105, 8, 5);
    geometry.translate(0, 0, side * .68);
    parts.push({ geometry, color: 0xffffff });
  }
  return mergeCoachParts(parts, false);
}

/** Prefer the saved vehicle; legacy/review figures keep a deterministic fallback. */
export function vehicleForPerson(world: WorldState, person: Person): VehicleTypeId {
  if (person.emergencyResponse?.vehicleKind) return person.emergencyResponse.vehicleKind;
  if (person.vehicleKey && world.vehicleFleet?.[person.vehicleKey]) {
    return world.vehicleFleet[person.vehicleKey].kind;
  }
  if (world.vipFleet?.[`vip:${person.id}`]) {
    return world.vipFleet[`vip:${person.id}`].kind;
  }
  if (person.role === 'fbi' || person.role === 'fbiHead') return 'touringSedan';
  if (person.role === 'police' || person.role === 'policeChief') {
    const squadKey = person.emergencyResponse?.squadCarKey ?? person.policeTask?.squadCarKey;
    const car = squadKey
      ? world.policeFleet?.[squadKey]
      : Object.values(world.policeFleet ?? {}).find(
          (c) => c.driverId === person.id || c.partnerId === person.id,
        );
    return car ? policeSquadVehicleKind(world, car) : 'policeCruiser';
  }
  if (person.role === 'accountant' || person.role === 'lawyer') {
    const kind = world.gangs?.[person.gangId!]?.staffVehicles?.[person.role];
    if (kind) return kind;
  }
  const team = person.teamId != null ? world.teams[person.teamId] : undefined;
  if (!team) return 'coupe';
  const choices: VehicleId[] = [];
  for (const kind of VEHICLE_ORDER) {
    // Legacy or isolated visual-review figures without a saved seat.
    if ((team.vehicles[kind] ?? 0) > 0) choices.push(kind);
  }
  if (!choices.length) return 'coupe';
  const crew = [team.lieutenantId, ...team.memberIds].filter((id, index, ids) => ids.indexOf(id) === index);
  const slot = Math.max(0, crew.indexOf(person.id));
  return choices[slot % choices.length];
}
