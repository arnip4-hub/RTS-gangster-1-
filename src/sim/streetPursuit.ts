import { stampedMinute } from './calendar';
import { WALK_SPEED } from './constants';
import { addMessage } from './events';
import { clearDestination, setDestination } from './movement';
import { alight, syncVehicle, vehicleDriver, vehicleOf } from './transport';
import type { Person, Vec2, WorldState } from './types';
import { roadPosition } from './vehicleNavigation';
import { attackProfile, UNARMED, type Loadout } from './weapons';
import { hasWitnessLineOfSight } from './witnessStatements';
import { dist } from './world';

export function streetOrderRange(p: Person, loadout: Loadout): number {
  return p.streetOrder?.type === 'tail' ? 18 : p.streetOrder?.type === 'assault' ? UNARMED.range : attackProfile(loadout,p).spec.range;
}

/**
 * When an armed gunman on a `kill` pursuit closes within shouting & effective pistol/rifle
 * distance of a walking quarry on the street, he calls out ("Hold it!") so the target freezes
 * and turns around in shock (`shockReaction`) for a brief window instead of strolling out of
 * weapon range every tick.
 */
export function shoutToHaltTarget(
  w: WorldState,
  pursuer: Person,
  target: Person,
  weaponRange: number,
): boolean {
  if (weaponRange <= UNARMED.range) return false;
  if (pursuer.inVehicle || pursuer.buildingId != null || pursuer.status !== 'active') return false;
  if (target.status !== 'active' || target.inVehicle || target.buildingId != null) return false;
  if (target.burningEscape?.week === w.week) return false;
  if (!target.dest && target.path.length === 0) return false;
  if (target.shockReaction && target.shockReaction.week === w.week && w.minute < target.shockReaction.untilMinute) {
    return false;
  }
  if ((target.underFireUntil ?? 0) > stampedMinute(w)) return false;

  const shoutRange = Math.min(weaponRange * 0.92, 20);
  const d = dist(pursuer.pos, target.pos);
  if (d > shoutRange) return false;

  // Do not freeze someone right in the middle of an active street crossing lane.
  const next = target.path[0];
  if (next?.cross && Math.hypot(next.x - target.pos.x, next.y - target.pos.y) < next.cross - 0.75) {
    return false;
  }
  if (!hasWitnessLineOfSight(w, pursuer.pos, target.pos)) return false;

  const resume = target.dest ? { ...target.dest } : null;
  clearDestination(target);
  target.shockReaction = {
    week: w.week,
    startMinute: w.minute,
    untilMinute: w.minute + 3,
    victimId: pursuer.id,
    from: { ...target.pos },
    to: { ...target.pos },
    resume,
  };

  const playerInvolved =
    (pursuer.gangId != null && !!w.gangs[pursuer.gangId]?.isPlayer) ||
    (target.gangId != null && !!w.gangs[target.gangId]?.isPlayer);
  if (playerInvolved) {
    addMessage(
      w,
      'combat',
      `${pursuer.name} shouts "${target.name} — hold it!" — ${target.name} stops and turns!`,
      target.pos,
      pursuer.id,
    );
  }
  return true;
}

/** How far a target may move before a pursuer re-plans: two minutes' walk.
 * (A fixed 12 m was one minute's walk before the clock took the original's
 * pace; at 0.54 m a minute it left pursuers chasing stale points for ~20 min.) */
export const PURSUIT_REPLAN_M = Math.max(1.5, WALK_SPEED * 2);

/**
 * Turn a pursuer toward where his man now is without throwing away the leg he
 * is on. A pavement route always begins at the nearest corner, which is often
 * the one behind him: planned afresh each time the target moved, he walked back
 * to that corner over and over (pacing one block face while the target ambled
 * off). So he keeps heading for his next waypoint when it is a crossing or
 * brings him closer, and the new route is taken up from there.
 */
export function replanPursuit(w: WorldState, p: Person, to: Vec2): void {
  const next = p.dest ? p.path[0] : undefined;
  if (next && (next.cross || dist(next, to) < dist(p.pos, to))) {
    const route = { ...p, pos: { x: next.x, y: next.y } };
    setDestination(w, route, to);
    p.dest = route.dest;
    p.path = [{ ...next }, ...route.path];
  } else setDestination(w, p, to);
}

/** Keep a pursuit's route until its target moves. Restarting a pavement route
 * every minute sends the walker back to the same junction indefinitely. */
export function prepareStreetPursuit(w: WorldState, p: Person, target: Person, range: number): boolean {
  const order = p.streetOrder!;
  const d = dist(p.pos, target.pos);
  const inReach = d <= range;
  const targetMoving = target.dest != null || target.path.length > 0;
  // Hysteresis for ranged gunfights: against a moving target, keep closing to 68% of max range
  // (while firing along the way) instead of stopping at 99% of range and immediately losing range next tick.
  const holdRange =
    range > UNARMED.range && order.type !== 'tail' && targetMoving && !p.inVehicle
      ? Math.max(UNARMED.range + 2, range * 0.68)
      : range;
  const inHoldReach = d <= holdRange;
  const car = vehicleOf(w, p);
  const escortedVip = p.escortOfId != null ? w.people[p.escortOfId] : undefined;
  const ridingWithMovingVip =
    p.inVehicle &&
    !!car &&
    !!escortedVip &&
    escortedVip.inVehicle &&
    escortedVip.vehicleKey === p.vehicleKey &&
    (car.destination != null ||
      (car.driverId != null && car.driverId !== p.id && w.people[car.driverId]?.dest != null));
  if (ridingWithMovingVip && car && car.driverId !== p.id) {
    syncVehicle(w, car);
    order.pos = { ...target.pos };
    return range > UNARMED.range && inReach;
  }
  if (range === UNARMED.range && inReach && (p.inVehicle || p.vehicleKey)) {
    alight(w, p);
    clearDestination(p);
    delete p.sprintLeg;
    return dist(p.pos, target.pos) <= range;
  }
  if (car?.boarding) {
    if (inHoldReach) {
      alight(w, p);
      clearDestination(p);
      delete p.sprintLeg;
      return dist(p.pos, target.pos) <= range;
    }
    car.destination = { ...target.pos };
    order.pos = { ...target.pos };
    if (!p.dest && dist(p.pos, car.pos) > 3) setDestination(w, p, car.pos);
    return false;
  }
  // Cars stop on the road. Finish the last leg on foot when the target cannot
  // be reached from there, and never try to punch someone from inside a car.
  if (p.inVehicle && ((!inReach && dist(p.pos,roadPosition(w,target.pos)) < .5) ||
      // Beside the target's stretch of road with no route left: on foot from
      // here (re-planning across the road and back, he never got out).
      (range === UNARMED.range && !p.dest && dist(p.pos,roadPosition(w,target.pos)) < PURSUIT_REPLAN_M))) {
    alight(w,p);
    clearDestination(p);
  }
  if (inHoldReach) {
    clearDestination(p);
    delete p.sprintLeg;
    return true;
  }
  if (p.inVehicle && car && vehicleDriver(w, p) !== p) {
    syncVehicle(w, car);
    order.pos = { ...target.pos };
    return false;
  }

  // On-foot hitmen closing on a moving quarry hustle so they never match walk speed forever.
  if (!p.inVehicle && (order.type === 'kill' || order.type === 'assault') && targetMoving) {
    p.sprintLeg = true;
  }

  if (!p.dest) {
    setDestination(w,p,target.pos);
    order.pos = {...target.pos};
  } else if (order.pos && dist(order.pos,target.pos) > PURSUIT_REPLAN_M) {
    // Finish the current leg before changing direction. In particular, keep
    // the current crossing and its traffic check rather than retreating to it.
    // Keep heading for the next waypoint when it is a crossing or brings him
    // closer; otherwise re-plan from where he stands, since that waypoint
    // would turn him back just as he is closing in.
    replanPursuit(w, p, target.pos);
    order.pos = {...target.pos};
  } else if (!order.pos) {
    // Historical saves did not store the position used for the pursuit.
    order.pos = {...target.pos};
  }
  return false;
}
