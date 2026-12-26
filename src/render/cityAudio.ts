import * as THREE from 'three';
import { DEFAULT_AMBIENCE_WEIGHTS, type DistrictAmbienceWeights } from '../audio/cityAmbience';
import type { NightlifeSpilloverInput } from '../audio/nightlifeSpillover';
import { streetSound, type ShotKind } from '../audio/streetSound';
import {
  MAX_VEHICLE_VOICES,
  MIN_STREET_AUDIO_ZOOM,
  type TramVoiceInput,
  type VehicleAudioKind,
  type VehicleVoiceInput,
} from '../audio/vehicleAudio';
import { hourOfDay } from '../sim/calendar';
import { CELL } from '../sim/constants';
import { presentationEvents } from '../sim/presentationEvents';
import { tramsAt } from '../sim/trams';
import type { Block, Building, WorldState } from '../sim/types';
import { buildingDoor } from '../sim/world';
import { cityZones } from '../sim/zones';

/** At most this many one-shots start in any tenth of a second; a fast clock
 * would otherwise fire a whole minute's gunfight at once. */
const BURST_LIMIT = 6;

export interface ResponderAudioSource {
  id: number;
  x: number;
  z: number;
  vx?: number;
  vz?: number;
  inVehicle: boolean;
  /** Optional responder kind; defaults to 'police' when omitted. */
  kind?: 'police' | 'fbi' | 'fireEngine';
  /** True when an on-foot officer is actively pursuing/searching for a suspect. */
  pursuingFoot?: boolean;
}

export interface MovingVehicleAudioSource {
  key: string;
  kind: VehicleAudioKind;
  x: number;
  z: number;
  vx: number;
  vz: number;
  /** Normalized speed factor (~0.1..1.4). */
  speed: number;
}

export interface TramAudioSource {
  key: string;
  x: number;
  z: number;
  dx: number;
  dz: number;
  moving: boolean;
  stopped: boolean;
}

export interface CityAudioSceneDetails {
  responderList?: readonly ResponderAudioSource[];
  vehicles?: readonly MovingVehicleAudioSource[];
  trams?: readonly TramAudioSource[];
  subMinute?: number;
  indoors?: boolean;
}

/** Smooth 0..1 curve for city daytime bustle vs. late-night quiet (23:00-05:30). */
export function computeDayActivity(hour: number): number {
  const h = ((hour % 24) + 24) % 24;
  if (h >= 8 && h < 19) return 1;
  if (h >= 19 && h < 23) {
    const t = (h - 19) / 4;
    return 1 - 0.9 * (t * t * (3 - 2 * t));
  }
  if (h >= 5.5 && h < 8) {
    const t = (h - 5.5) / 2.5;
    return 0.1 + 0.9 * (t * t * (3 - 2 * t));
  }
  return 0.1;
}

function blockAt(w: WorldState, gx: number, gy: number): Block | undefined {
  if (gx < 0 || gy < 0 || gx >= w.gridW || gy >= w.gridH) return undefined;
  const b = w.blocks[gy * w.gridW + gx];
  return b?.layout?.mergedInto == null ? b : w.blocks[b.layout.mergedInto];
}

/**
 * Pure camera-zone & time-of-day weight calculation (`0..1` per layer).
 * Never mutates WorldState or touches simulation RNG.
 */
export function computeCameraAmbienceWeights(
  world: WorldState,
  x: number,
  z: number,
  indoors = false,
): DistrictAmbienceWeights {
  const dayActivity = computeDayActivity(hourOfDay(world.minute ?? 480));
  if (!Array.isArray(world.blocks) || !world.gridW || !world.gridH) {
    return {
      ...DEFAULT_AMBIENCE_WEIGHTS,
      dayActivity,
      indoorsDuck: indoors,
    };
  }

  const zones = cityZones(world);
  const railColumn = world.cityLayout?.original?.railColumn;
  const cx = Math.max(0, Math.min(world.gridW - 1, Math.floor(x / CELL)));
  const cy = Math.max(0, Math.min(world.gridH - 1, Math.floor(z / CELL)));

  let totalW = 0;
  let urbanSum = 0;
  let harborSum = 0;
  let waterSum = 0;
  let industrialSum = 0;
  let railSum = 0;
  let parkSum = 0;

  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const b = blockAt(world, cx + dx, cy + dy);
      if (!b) continue;
      const distBlocks = Math.hypot(dx, dy);
      const w = 1 / (1 + distBlocks * 1.15);
      totalW += w;

      const use = b.layout?.use ?? 'urban';
      const isWater = use === 'water' || zones.harborWaterEdges.has(b.id);
      const isPark = use === 'park';
      const isHarbor = zones.harborBlocks.has(b.id) || zones.harborWaterEdges.has(b.id);
      const isInd = zones.industrialBeltBlocks.has(b.id) || b.district === 'industrial';
      const isRail = zones.railAdjacent.has(b.id) || (railColumn != null && Math.abs(b.gx - railColumn) <= 1);

      if (isWater) waterSum += w;
      if (isHarbor) harborSum += w;
      if (isInd && !isWater && !isPark) industrialSum += w;
      if (isRail) railSum += w;
      if (isPark) parkSum += w;
      else if (use === 'avenue') parkSum += w * 0.22;

      if (isWater) urbanSum += w * 0.08;
      else if (isPark) urbanSum += w * 0.24;
      else if (b.district === 'downtown' || b.district === 'commercial' || use === 'plaza' || use === 'avenue') urbanSum += w * 1.0;
      else if (isInd) urbanSum += w * 0.55;
      else urbanSum += w * 0.78;
    }
  }

  if (totalW <= 0) {
    return { ...DEFAULT_AMBIENCE_WEIGHTS, dayActivity, indoorsDuck: indoors };
  }

  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const water = clamp01((waterSum / totalW) * 1.35);
  const park = clamp01((parkSum / totalW) * 1.35);
  const harbor = clamp01((harborSum / totalW) * 1.55);
  const industrial = clamp01((industrialSum / totalW) * 1.4);
  const rail = clamp01((railSum / totalW) * 1.5);
  // Open water and deep parkland naturally quieten surrounding street traffic bustle.
  const urbanRaw = urbanSum / totalW;
  const urban = clamp01(urbanRaw * (1 - water * 0.55) * (1 - park * 0.35));

  return {
    dayActivity,
    urban,
    harbor,
    water,
    industrial,
    rail,
    park,
    indoorsDuck: indoors,
  };
}

function computeDoppler(x: number, z: number, vx: number, vz: number, target: THREE.Vector3): number {
  const rx = target.x - x;
  const rz = target.z - z;
  const d = Math.hypot(rx, rz);
  if (d < 1) return 1;
  const radialApproach = (vx * rx + vz * rz) / d;
  return THREE.MathUtils.clamp(1 + radialApproach * 0.012, 0.88, 1.14);
}

/** Minimum camera street zoom (0..1) required to hear muffled nightlife spillover. */
export const MIN_NIGHTLIFE_AUDIO_ZOOM = 0.35;
/** Maximum street earshot (~1.25 city blocks) for muffled nightlife music spillover. */
export const MAX_NIGHTLIFE_EARSHOT = CELL * 1.25;

const NIGHTLIFE_VENUE_TYPES = new Set<string>(['speakeasy', 'jazzClub', 'whorehouse', 'brothel']);

export function isNightlifeHour(hour: number): boolean {
  const h = ((hour % 24) + 24) % 24;
  return h >= 19 || h < 3;
}

function isOpenNightlifeVenue(world: WorldState, b: Building): boolean {
  if (!NIGHTLIFE_VENUE_TYPES.has(b.typeId as string)) return false;
  if (b.state !== undefined) {
    if (b.state !== 'trading') return false;
    if (b.fbiClosedWeek != null) return false;
    if (b.fireWeek != null && b.fireWeek === world.week) return false;
    if (b.frontId != null) {
      const front = world.buildings?.[b.frontId];
      if (front && front.state === 'destroyed') return false;
    }
    return true;
  }
  const mock = b as unknown as {
    trading?: boolean;
    shutdown?: boolean;
    damaged?: boolean;
    fbiClosedWeek?: number | null;
  };
  return mock.trading !== false && !mock.shutdown && !mock.damaged && mock.fbiClosedWeek == null;
}

function nightlifeDoorPosition(world: WorldState, b: Building): { x: number; y: number } | null {
  const entrance = b.frontId != null ? world.buildings?.[b.frontId] ?? b : b;
  if (entrance.lotId != null && world.lots?.[entrance.lotId] && world.blocks?.[entrance.blockId]) {
    return buildingDoor(world, b);
  }
  const fallback = (b as unknown as { pos?: { x: number; y: number } }).pos ?? world.lots?.[b.lotId]?.center;
  return fallback ? { x: fallback.x, y: fallback.y } : null;
}

interface CachedNightlifeVenue {
  building: Building;
  staticDoor: { x: number; y: number } | null;
}

interface CachedNightlifeList {
  buildingsRef: WorldState['buildings'];
  week: number;
  minute: number;
  venues: CachedNightlifeVenue[];
}
const nightlifeVenueCache = new WeakMap<WorldState, CachedNightlifeList>();

function getCandidateNightlifeVenues(world: WorldState): CachedNightlifeVenue[] {
  const buildings = world.buildings;
  const week = world.week ?? 0;
  const minute = world.minute ?? 0;
  const cached = nightlifeVenueCache.get(world);
  if (cached && cached.buildingsRef === buildings && cached.week === week && cached.minute === minute) {
    return cached.venues;
  }
  const venues: CachedNightlifeVenue[] = [];
  for (const key in buildings) {
    const b = buildings[key as unknown as number];
    if (!b || !NIGHTLIFE_VENUE_TYPES.has(b.typeId as string)) continue;
    const entrance = b.frontId != null ? buildings[b.frontId] ?? b : b;
    const staticDoor =
      entrance.lotId != null && world.lots?.[entrance.lotId] && world.blocks?.[entrance.blockId]
        ? buildingDoor(world, b)
        : null;
    venues.push({ building: b, staticDoor });
  }
  nightlifeVenueCache.set(world, { buildingsRef: buildings, week, minute, venues });
  return venues;
}

/**
 * Pure evening/late-night street proximity & stereo pan check for open
 * `speakeasy`, `jazzClub`, and `whorehouse` (`brothel`) venues.
 */
export function findNearestNightlifeSpillover(
  world: WorldState,
  camera: THREE.Camera,
  target: THREE.Vector3,
  zoom: number,
  running: boolean,
  fast: boolean,
  indoors = false,
  scratch = new THREE.Vector3(),
): NightlifeSpilloverInput | null {
  if (!running || fast || zoom < MIN_NIGHTLIFE_AUDIO_ZOOM || !world.buildings) return null;
  if (!isNightlifeHour(hourOfDay(world.minute ?? 480))) return null;

  let bestBuildingId = -1;
  let bestDistSq = MAX_NIGHTLIFE_EARSHOT * MAX_NIGHTLIFE_EARSHOT;
  let bestDoor: { x: number; y: number } | null = null;

  const venues = getCandidateNightlifeVenues(world);
  for (let i = 0; i < venues.length; i++) {
    const entry = venues[i];
    const b = entry.building;
    if (!b || !NIGHTLIFE_VENUE_TYPES.has(b.typeId as string) || !isOpenNightlifeVenue(world, b)) continue;
    const door = entry.staticDoor ?? nightlifeDoorPosition(world, b);
    if (!door) continue;
    const dx = door.x - target.x;
    const dz = door.y - target.z;
    const dSq = dx * dx + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestBuildingId = b.id;
      bestDoor = door;
    }
  }

  if (!bestDoor || bestBuildingId < 0) return null;

  const bestDist = Math.sqrt(bestDistSq);
  const linear = Math.max(0, Math.min(1, 1 - Math.max(0, bestDist - 3) / (MAX_NIGHTLIFE_EARSHOT - 3)));
  const smoothDist = linear * linear * (3 - 2 * linear);
  const zoomFactor = Math.min(1, 0.5 + ((zoom - MIN_NIGHTLIFE_AUDIO_ZOOM) / (1 - MIN_NIGHTLIFE_AUDIO_ZOOM)) * 0.5);
  const proximity = smoothDist * zoomFactor;
  if (proximity <= 0.008) return null;

  scratch.set(bestDoor.x, 1, bestDoor.y).project(camera);
  const pan = THREE.MathUtils.clamp(scratch.x * 0.85, -0.95, 0.95);

  return {
    buildingId: bestBuildingId,
    proximity,
    pan,
    indoorsDuck: indoors,
  };
}

/**
 * Hears the city the camera is looking at: the presentation stream's shots,
 * blows, falls, blasts and flashes become placed sounds, louder near the
 * centre of the view and in Street View; nearby 1920s vehicles, trams,
 * mechanical coaster sirens, police whistles, and district/time-of-day beds
 * track the live camera. Purely presentational; never fires random traffic horns.
 */
export class CityAudio {
  private sequence = 0;
  private world: WorldState | null = null;
  private week = -1;
  private window = 0;
  private started = 0;
  private clock = 0;
  /** When each gunman in a car was last given the engine roar, and which step-outs have had their door. */
  private roared = new Map<number, number>();
  private doors = new Set<string>();
  /** Tram stop-departure and intersection-bell tracking. */
  private tramStopped = new Map<string, boolean>();
  private tramBellCooldown = new Map<string, number>();
  private tramLastJunction = new Map<string, string>();
  /** Foot-officer pursuit whistle cooldowns. */
  private whistledOfficers = new Map<number, number>();
  private nextWhistleAt = 0;
  private scratch = new THREE.Vector3();
  private vehicleVoices: VehicleVoiceInput[] = [];
  private ambienceCache: {
    cx: number;
    cy: number;
    minute: number;
    indoors: boolean;
    weights: DistrictAmbienceWeights;
  } | null = null;

  /**
   * `reach` is the ground distance from the view centre to its edge, `zoom`
   * 0..1 from the plan up to Street View, `running` whether the week's clock moves.
   */
  update(
    world: WorldState,
    camera: THREE.Camera,
    target: THREE.Vector3,
    reach: number,
    zoom: number,
    delta: number,
    running: boolean,
    fast: boolean,
    fires: { x: number; z: number }[],
    responders: number,
    sceneDetails?: CityAudioSceneDetails,
  ): void {
    const stream = presentationEvents(world);
    if (world !== this.world || world.week !== this.week) {
      this.world = world;
      this.week = world.week;
      this.sequence = stream.sequence;
      this.roared.clear();
      this.doors.clear();
      this.tramStopped.clear();
      this.tramBellCooldown.clear();
      this.tramLastJunction.clear();
      this.whistledOfficers.clear();
      this.nextWhistleAt = 0;
      this.ambienceCache = null;
    }
    this.clock += delta;
    if (this.clock - this.window > 0.1) {
      this.window = this.clock;
      this.started = 0;
    }
    const near = 0.35 + 0.65 * zoom;
    const place = (x: number, z: number) => {
      const d = Math.hypot(x - target.x, z - target.z);
      const gain = Math.max(0, 1 - d / (reach * 1.3)) * near;
      this.scratch.set(x, 1, z).project(camera);
      return { gain: gain * gain, pan: THREE.MathUtils.clamp(this.scratch.x * 0.8, -0.9, 0.9) };
    };

    for (const e of stream.events) {
      if (e.sequence <= this.sequence || e.week !== world.week || world.minute - e.minute > 1) continue;
      if (fast || this.started >= BURST_LIMIT) continue;
      const { gain, pan } = place(e.pos.x, e.pos.y);
      if (gain < 0.02) continue;
      this.started++;
      const actor = world.people[e.actorId];
      // A man out of his car to strike (a blow, a throw): its door goes first.
      const car = actor?.vehicleKey ? world.vehicleFleet?.[actor.vehicleKey] : undefined;
      const door = car?.boardAfter != null && !actor.inVehicle ? `${actor.vehicleKey}:${car.boardAfter}` : null;
      if (door && !this.doors.has(door)) {
        this.doors.add(door);
        streetSound.carDoor?.(gain, pan);
      }
      if (e.kind === 'attack') {
        if (e.weapon) streetSound.shot((e.weapon as ShotKind) ?? 'pistol', gain, pan);
        else streetSound.blow(!!e.hit, gain * 0.8, pan);
        // Shots from a car: the engine driven hard under them, once a burst.
        if (e.weapon && actor?.inVehicle && this.clock - (this.roared.get(actor.id) ?? -Infinity) > 4) {
          this.roared.set(actor.id, this.clock);
          streetSound.carSpeed?.(gain, pan);
        }
      } else if (e.kind === 'death') streetSound.fall(gain * 0.7, pan);
      else if (e.kind === 'explosion') streetSound.explosion(Math.min(1, gain * 1.4), pan);
      else if (e.kind === 'photo') streetSound.flash(gain * 0.6, pan);
    }
    this.sequence = stream.sequence;

    // District & time-of-day continuous ambience beds + fire roar/crackle.
    const indoors = !!sceneDetails?.indoors;
    const ambCx = Math.floor(target.x / CELL);
    const ambCy = Math.floor(target.z / CELL);
    const ambMinute = world.minute ?? 480;
    let weights: DistrictAmbienceWeights;
    if (
      this.ambienceCache &&
      this.ambienceCache.cx === ambCx &&
      this.ambienceCache.cy === ambCy &&
      this.ambienceCache.minute === ambMinute &&
      this.ambienceCache.indoors === indoors
    ) {
      weights = this.ambienceCache.weights;
    } else {
      weights = computeCameraAmbienceWeights(world, target.x, target.z, indoors);
      this.ambienceCache = { cx: ambCx, cy: ambCy, minute: ambMinute, indoors, weights };
    }
    let fire = 0;
    for (const f of fires) fire = Math.max(fire, place(f.x, f.z).gain);
    const trafficBed = running ? 0.25 + 0.75 * zoom : zoom * 0.3;
    streetSound.setBeds(trafficBed, fire, weights, delta, running, fast);

    // Muffled 1920s nightlife spillover outside open speakeasies, jazz clubs, and brothels at night.
    const nightlife = findNearestNightlifeSpillover(
      world,
      camera,
      target,
      zoom,
      running,
      fast,
      indoors,
      this.scratch,
    );
    streetSound.updateNightlife?.(nightlife, delta, running, fast);

    // Pooled 1920s vehicle engines (strictly capped at 4 nearest moving vehicles; silent on fast/pause/high plan zoom).
    const vehicleVoices = this.vehicleVoices;
    vehicleVoices.length = 0;
    const audibleStreet = running && !fast && zoom >= MIN_STREET_AUDIO_ZOOM;
    if (audibleStreet && sceneDetails?.vehicles?.length) {
      for (const v of sceneDetails.vehicles) {
        const { gain, pan } = place(v.x, v.z);
        if (gain < 0.015) continue;
        vehicleVoices.push({
          key: v.key,
          kind: v.kind,
          gain,
          pan,
          speed: v.speed,
          doppler: computeDoppler(v.x, v.z, v.vx, v.vz, target),
        });
      }
      if (vehicleVoices.length > MAX_VEHICLE_VOICES) {
        vehicleVoices.sort((a, b) => b.gain - a.gain);
        vehicleVoices.length = MAX_VEHICLE_VOICES;
      }
    }

    // Scheduled streetcars: rolling steel-wheel rumble + double brass bell (`ding-ding!`) on departure or junction entry.
    let nearestTram: TramVoiceInput | null = null;
    if (audibleStreet) {
      const trams: readonly TramAudioSource[] = sceneDetails?.trams
        ? sceneDetails.trams
        : world.cityLayout
          ? tramsAt(world, world.minute + (sceneDetails?.subMinute ?? 0))
              .filter(t => t.visible)
              .map(t => ({
                key: `tram:${t.line}:${t.index}`,
                x: t.x,
                z: t.y,
                dx: t.dx,
                dz: t.dy,
                moving: !t.halted && !t.dwelling,
                stopped: t.halted || t.dwelling,
              }))
          : [];

      for (const t of trams) {
        const { gain, pan } = place(t.x, t.z);
        const wasStopped = this.tramStopped.get(t.key) ?? t.stopped;
        this.tramStopped.set(t.key, t.stopped);

        if (gain >= 0.015 && t.moving && (!nearestTram || gain > nearestTram.gain)) {
          nearestTram = { key: t.key, gain, pan, moving: true };
        }

        if (gain >= 0.08 && t.moving) {
          const lastBell = this.tramBellCooldown.get(t.key) ?? -Infinity;
          const departedStop = wasStopped && !t.stopped;
          const alongX = Math.abs(t.dx) >= Math.abs(t.dz);
          const axisCoord = alongX ? t.x : t.z;
          const nearestCross = Math.round(axisCoord / CELL) * CELL;
          const enteringJunction = Math.abs(axisCoord - nearestCross) <= 5.5;
          const jKey = `${Math.round(t.x / CELL)}:${Math.round(t.z / CELL)}`;
          const newJunction = enteringJunction && this.tramLastJunction.get(t.key) !== jKey;
          if (enteringJunction) this.tramLastJunction.set(t.key, jKey);

          if ((departedStop && this.clock - lastBell > 4) || (newJunction && this.clock - lastBell > 14)) {
            this.tramBellCooldown.set(t.key, this.clock);
            streetSound.tramBell?.(gain, pan);
          }
        }
      }
    }
    streetSound.updateVehicles?.(vehicleVoices, nearestTram, zoom, running, fast);

    // Spatial 1920s mechanical coaster siren, clanging brass fire bell, & foot-officer brass pursuit whistle.
    if (!running || fast) {
      streetSound.updateSiren?.(null, delta, running, fast);
      streetSound.updateFireBell?.(null, delta, running, fast);
      return;
    }

    const responderList = sceneDetails?.responderList;
    if (responderList) {
      let bestSirenVehicle: { key: string; gain: number; pan: number; doppler: number } | null = null;
      let bestFireBellVehicle: { key: string; gain: number; pan: number; doppler: number } | null = null;
      for (const r of responderList) {
        const { gain, pan } = place(r.x, r.z);
        if (gain < 0.015) continue;
        if (r.inVehicle) {
          const doppler = computeDoppler(r.x, r.z, r.vx ?? 0, r.vz ?? 0, target);
          if (r.kind === 'fireEngine') {
            if (!bestFireBellVehicle || gain > bestFireBellVehicle.gain) {
              bestFireBellVehicle = { key: `fire:${r.id}`, gain, pan, doppler };
            }
          } else if (!bestSirenVehicle || gain > bestSirenVehicle.gain) {
            bestSirenVehicle = { key: `resp:${r.id}`, gain, pan, doppler };
          }
        } else if (r.pursuingFoot && zoom >= MIN_STREET_AUDIO_ZOOM && gain >= 0.06) {
          const prevWhistle = this.whistledOfficers.get(r.id) ?? -Infinity;
          if (this.clock >= this.nextWhistleAt && this.clock - prevWhistle > 24) {
            this.whistledOfficers.set(r.id, this.clock);
            this.nextWhistleAt = this.clock + 8;
            streetSound.policeWhistle?.(gain, pan);
          }
        }
      }
      streetSound.updateSiren?.(bestSirenVehicle, delta, running, fast);
      streetSound.updateFireBell?.(bestFireBellVehicle, delta, running, fast);
    } else if (responders > 0) {
      streetSound.updateSiren?.({ key: 'responder', gain: 0.6 * near, pan: 0, doppler: 1 }, delta, running, fast);
      streetSound.updateFireBell?.(null, delta, running, fast);
    } else {
      streetSound.updateSiren?.(null, delta, running, fast);
      streetSound.updateFireBell?.(null, delta, running, fast);
    }
  }
}
