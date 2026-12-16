import type { Person, Vec2, WorldState } from '../sim/types';
import { previewPosition } from '../sim/movement';
import { escapeSample } from '../sim/burningEscape';
import { MINUTES_PER_SECOND } from '../sim/constants';
import { tramsAt } from '../sim/trams';

export interface PreviewActorMotion { x: number; y: number; facing: number; moving: boolean }

const custodyScratch0 = { x: 0, y: 0 };
const custodyScratch1 = { x: 0, y: 0 };

export function resolveEscortedCustodyMotion(
  p: Person,
  world: WorldState | undefined,
  minutes: number,
): PreviewActorMotion | null {
  if (p.status !== 'arrested' || p.inVehicle || !p.custody || !world?.people) return null;
  const officer = world.people[p.custody.officerId];
  if (!officer || officer.status !== 'active' || officer.inVehicle) return null;

  if (p.custody.transport === 'escorted') {
    previewPosition(officer, minutes, custodyScratch0, world);
    const ox = custodyScratch0.x;
    const oy = custodyScratch0.y;
    previewPosition(officer, minutes + 0.0001, custodyScratch1, world);
    const dx = custodyScratch1.x - ox;
    const dy = custodyScratch1.y - oy;
    const moving = dx * dx + dy * dy > 1e-10;
    let heading: number;
    if (moving) {
      heading = Math.atan2(dx, dy);
    } else if (
      officer.path.length > 0 &&
      Math.hypot(officer.path[0].x - ox, officer.path[0].y - oy) > 1e-4
    ) {
      heading = Math.atan2(officer.path[0].x - ox, officer.path[0].y - oy);
    } else if (
      officer.dest != null &&
      Math.hypot(officer.dest.x - ox, officer.dest.y - oy) > 1e-4
    ) {
      heading = Math.atan2(officer.dest.x - ox, officer.dest.y - oy);
    } else {
      heading = (p.id * 1.618) % (Math.PI * 2);
    }
    const x = ox - Math.sin(heading) * 0.68 + Math.cos(heading) * 0.30;
    const y = oy - Math.cos(heading) * 0.68 - Math.sin(heading) * 0.30;
    return { x, y, facing: heading, moving };
  }

  if (p.custody.transport === 'scene') {
    previewPosition(officer, minutes, custodyScratch0, world);
    const ox = custodyScratch0.x;
    const oy = custodyScratch0.y;
    let officerFacing: number;
    if (
      officer.path.length > 0 &&
      Math.hypot(officer.path[0].x - ox, officer.path[0].y - oy) > 1e-4
    ) {
      officerFacing = Math.atan2(officer.path[0].x - ox, officer.path[0].y - oy);
    } else if (
      officer.dest != null &&
      Math.hypot(officer.dest.x - ox, officer.dest.y - oy) > 1e-4
    ) {
      officerFacing = Math.atan2(officer.dest.x - ox, officer.dest.y - oy);
    } else {
      officerFacing = (officer.id * 1.618) % (Math.PI * 2);
    }
    const x = ox + Math.sin(officerFacing) * 0.62;
    const y = oy + Math.cos(officerFacing) * 0.62;
    return { x, y, facing: Math.atan2(ox - x, oy - y), moving: false };
  }

  return null;
}

/** Match the tangent at the displayed position, including corners consumed
 * between simulation ticks. Sampling never changes the person's route. */
export function previewActorMotion(p: Person, minutes: number, out: PreviewActorMotion, world?:WorldState): PreviewActorMotion {
  const custody = resolveEscortedCustodyMotion(p, world, minutes);
  if (custody) {
    out.x = custody.x;
    out.y = custody.y;
    out.facing = custody.facing;
    out.moving = custody.moving;
    return out;
  }
  previewPosition(p, minutes, out,world);
  const x = out.x, y = out.y;
  // A millimetre of normal walking looks ahead without smoothing over a corner.
  previewPosition(p, minutes + .0001, out,world);
  const dx = out.x - x, dy = out.y - y;
  out.moving = dx * dx + dy * dy > 1e-10;
  out.facing = out.moving ? Math.atan2(dx, dy) : 0;
  out.x = x; out.y = y;
  return out;
}

/** Cameras, culling and cutaways must follow the same incident position as the
 * visible body, even before the next simulation minute commits its route. */
export function previewStreetPosition(p: Person, world: Pick<WorldState, 'week' | 'minute'> & Partial<Pick<WorldState,'people'|'vehicleFleet'|'gangs'>>,
  subMinute: number, out: Vec2): Vec2 {
  const now = world.minute + subMinute;
  if (p.burningEscape?.week === world.week) {
    Object.assign(out, escapeSample(p.burningEscape, now).pos);
  } else if (p.shockReaction?.week === world.week) {
    const reaction = p.shockReaction;
    const fraction = Math.max(0, Math.min(1, (now - reaction.startMinute) / (MINUTES_PER_SECOND * .65)));
    const step = fraction * fraction * (3 - 2 * fraction);
    out.x = reaction.from.x + (reaction.to.x - reaction.from.x) * step;
    out.y = reaction.from.y + (reaction.to.y - reaction.from.y) * step;
  } else if (p.emergencyResponse?.week === world.week && now < p.emergencyResponse.startMinute) {
    Object.assign(out, p.pos);
  } else if (p.tramTrip?.phase === 'riding' && p.tramTrip.tram != null && (world as WorldState).cityLayout) {
    const tram = tramsAt(world as WorldState, world.minute + Math.min(0.9999, Math.max(0, subMinute)))[p.tramTrip.tram];
    if (tram) {
      out.x = tram.x;
      out.y = tram.y;
    } else Object.assign(out, p.pos);
  } else {
    const fullWorld = world.people ? (world as WorldState) : undefined;
    const custody = resolveEscortedCustodyMotion(p, fullWorld, subMinute);
    if (custody) {
      out.x = custody.x;
      out.y = custody.y;
    } else {
      previewPosition(p, subMinute, out, fullWorld);
    }
  }
  return out;
}
