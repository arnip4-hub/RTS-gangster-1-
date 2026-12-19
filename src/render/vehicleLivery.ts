import { hourOfDay } from '../sim/calendar';
import { r01 } from '../sim/hash';
import type { PersonRole } from '../sim/types';

/** Restrained 12-slot base period enamel paints (`TRAFFIC_PAINT_SLOTS = 12`), shared by fleet & save tests. */
export const VEHICLE_PAINTS = [
  { id: 'black', label: 'Raven black', color: 0x22252a },
  { id: 'forest', label: 'Brewster green', color: 0x394e3d },
  { id: 'bottle', label: 'Bottle green', color: 0x345653 },
  { id: 'bordeaux', label: 'Bordeaux', color: 0x713e40 },
  { id: 'navy', label: 'Midnight navy', color: 0x384968 },
  { id: 'slate', label: 'Slate blue', color: 0x6c7e8c },
  { id: 'cream', label: 'Ivory cream', color: 0xc9bb98 },
  { id: 'sand', label: 'Sand beige', color: 0xa48d6e },
  { id: 'olive', label: 'Olive drab', color: 0x777b55 },
  { id: 'maroon', label: 'Claret maroon', color: 0x593541 },
  { id: 'charcoal', label: 'Gunmetal charcoal', color: 0x50545a },
  { id: 'steel', label: 'Steel grey', color: 0x8a8e8b },
] as const;

/** Expanded 18-color 1928–1933 automotive nitrocellulose enamel palette for varied street traffic. */
export const PERIOD_TRAFFIC_PAINTS = [
  ...VEHICLE_PAINTS,
  { id: 'cordovan', label: 'Cordovan brown', color: 0x5b3b2c },
  { id: 'ochre', label: 'Sahara tan', color: 0xb79968 },
  { id: 'prussian', label: 'Prussian blue', color: 0x2b4057 },
  { id: 'crimson', label: 'Coach crimson', color: 0x87322e },
  { id: 'sage', label: 'Willow sage', color: 0x62735f },
  { id: 'espresso', label: 'Walnut espresso', color: 0x3f2e24 },
] as const;

export type AmbientTrafficBodyKind =
  | 'truck'
  | 'openStakeTruck'
  | 'armoredBankTruck'
  | 'panelVan'
  | 'ambulance'
  | 'checkerCab'
  | 'coupe'
  | 'touringSedan'
  | 'speedster'
  | 'armoredLimo';

/**
 * Deterministically picks the 1930s street vehicle body for a background traffic timetable slot
 * without drawing from `sim.rng`:
 * - Commercial slots: ~30% open stake truck, ~38% canvas truck, ~32% panel van.
 *   A small, independent subset represents bank runs between 07:30 and 18:30.
 * - Taxi slots keep their cabs. Rare municipal ambulances use other motorcar slots.
 * - Civilian motorcar slots: ~34% `coupe`, ~34% `touringSedan`, ~18% `speedster`, ~14% `armoredLimo`.
 */
export function trafficBodyForSlot(
  slot: number,
  isTruck: boolean,
  isTaxi: boolean,
  minute = 0,
): AmbientTrafficBodyKind {
  if (isTruck) {
    const roll = (Math.imul(slot, 2654435761) >>> 0) % 100;
    const hour = hourOfDay(minute);
    if (hour >= 7.5 && hour < 18.5 && r01(slot, 616) < 0.038) return 'armoredBankTruck';
    if (roll < 30) return 'openStakeTruck';
    return roll < 68 ? 'truck' : 'panelVan';
  }
  if (isTaxi) {
    return 'checkerCab';
  }
  if (r01(slot, 621) < 0.022) return 'ambulance';
  // Hash the body slot independently of the periodic roadster passenger sampler.
  const roll = r01(slot, 622) * 100;
  if (roll < 34) return 'coupe';
  if (roll < 68) return 'touringSedan';
  if (roll < 86) return 'speedster';
  return 'armoredLimo';
}

export const POLICE_VEHICLE_PAINT = 0x26364b;
export const FEDERAL_VEHICLE_PAINT = 0x23272c;
export const CORONER_VEHICLE_PAINT = 0x1c1e23;
export const FIRE_ENGINE_PAINT = 0xa81c1c;
export const FIRE_ENGINE_TRIM_PAINT = 0xd8ae48;
export const FIRE_ENGINE_CHARCOAL_PAINT = 0x222428;
export const TAXI_VEHICLE_PAINT = 0xd69a24;
export const POLICE_DOOR_PAINT = 0xd8d0bc;
export const TRUCK_CANVAS_PAINTS = [0x5c6344, 0xa48d6e, 0x6b5344, 0x4e5647] as const;

function stableHash(identity: string | number): number {
  let hash = 2166136261;
  for (const character of String(identity)) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return hash >>> 0;
}

/** About 15% of general coupe traffic, stable for a slot across minutes. */
export function isTrafficTaxi(slot: number): boolean {
  return ((slot * 17 + 3) >>> 0) % 20 < 3;
}

export function truckCanvasPaint(identity: string | number): number {
  return TRUCK_CANVAS_PAINTS[stableHash(identity) % TRUCK_CANVAS_PAINTS.length];
}

/** A stable car key survives a driver or passenger change and a save reload. */
export function vehiclePaintFor(identity: string | number, role?: PersonRole): number {
  if (role === 'firefighter') return FIRE_ENGINE_PAINT;
  if (role === 'police' || role === 'policeChief') return POLICE_VEHICLE_PAINT;
  if (role === 'fbi' || role === 'fbiHead') return FEDERAL_VEHICLE_PAINT;
  return VEHICLE_PAINTS[stableHash(identity) % VEHICLE_PAINTS.length].color;
}

/** Background traffic already has a stable paint slot in its timetable. */
export function trafficPaint(index: number): number {
  return VEHICLE_PAINTS[((index % VEHICLE_PAINTS.length) + VEHICLE_PAINTS.length) % VEHICLE_PAINTS.length].color;
}

/** Deterministic 18-color period enamel paint for street traffic slots. */
export function periodTrafficPaint(colorIndex: number, slot: number): number {
  const idx = (((colorIndex + slot * 5) % PERIOD_TRAFFIC_PAINTS.length) + PERIOD_TRAFFIC_PAINTS.length) % PERIOD_TRAFFIC_PAINTS.length;
  return PERIOD_TRAFFIC_PAINTS[idx].color;
}

/** Body roll about the car's long axis. A missing last yaw means the first frame. */
export function nextVehicleRoll(last: number | undefined, yaw: number, moving: boolean): number {
  if (last == null || !moving) return 0;
  let delta = yaw - last;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  return Math.max(-.045, Math.min(.045, delta * 2.2));
}

/** Drop yaw samples for cars that were not drawn this frame. */
export function retainVehicleYaw(samples: Map<string, number>, active: Set<string>): void {
  for (const key of samples.keys()) if (!active.has(key)) samples.delete(key);
}
