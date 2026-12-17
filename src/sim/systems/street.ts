import { notifyAiIncident } from '../ai';
import { breakTruceIfActive, evaluateHonestAttribution } from '../ai/diplomacyWarfare';
import { isOnStreet } from '../ambush';
import { addMessage, officialRoleTitle, recordCrime, recordOfficialAssassinationFallout } from '../events';
import { respondToBureauViolence } from '../bureauViolence';
import { handleJurorViolenceBlowback } from '../rtsCourts';
import { keepContactDistance, killPerson, knockDown } from '../execution';
import { buildingDoor, dist } from '../world';
import { fireRate, originalFireRoll } from '../fireRoll';
import { presentAttack } from '../presentationEvents';
import { absoluteMinute, UNDER_FIRE_MINUTES } from './combat';
import { clearDestination, setDestination, stepPerson } from '../movement';
import { arriveAtTramPlatformIfClose } from '../tramCommute';
import { trafficContext } from '../traffic';
import { ORDERS, VEHICLES } from '../constants';
import { prepareStreetPursuit, shoutToHaltTarget, streetOrderRange } from '../streetPursuit';
import { alight, boardPersonIntoVehicle, boardingReachM, canPersonBoardVehicle, resolveArmoredLimoHit, sendHome, syncVehicle, vehicleOf, walkToParkedVehicle, withinBoardingReach } from '../transport';
import { onRoad, pavementBeside, roadPosition } from '../vehicleNavigation';
import { leaveStreetBuilding } from '../streetBuilding';
import type { Rng } from '../rng';
import type { Person, WorldState } from '../types';
import { closeCombatBlow, endCloseCombat, meleeWeapon, spendLostTurn, type Blow } from '../closeCombat';
import { allocateWeapons, attackProfile, type Loadout } from '../weapons';
import { peopleList } from '../entityLists';
import { BUILDING_BY_ID } from '../data/buildings';
import { breakWildcatStrikeNearPerson } from '../laborUnions';
import { isCoastClearForHit, isFortifiedLawBuilding, policeWithin, resolveHitApproach, tailPoint, vantagePoint } from '../hitTactics';
import type { Building } from '../types';

/** Going in after a man indoors: walk to the door, spend a few minutes inside, then settle it there. */
function breachStep(w: WorldState, rng: Rng, p: Person, so: NonNullable<Person['streetOrder']>, target: Person, building: Building, loadout: Loadout, minutes: number): void {
  const gangId = p.gangId;
  if (gangId == null) return;
  const door = buildingDoor(w, building);
  if (dist(p.pos, door) > 3.5) {
    so.hitStatus = `Heading for ${BUILDING_BY_ID[building.typeId]?.name ?? 'the building'} to get ${target.name}`;
    if (!p.dest && !p.tramTrip && !vehicleOf(w, p)?.boarding) setDestination(w, p, door);
    if (p.inVehicle && dist(p.pos, roadPosition(w, door)) <= 2) { alight(w, p); clearDestination(p); }
    else stepPerson(p, minutes, trafficContext(w));
    return;
  }
  if (p.inVehicle || p.vehicleKey) alight(w, p);
  clearDestination(p);
  p.pos = { ...door };
  so.indoorBreachLeft = (so.indoorBreachLeft ?? 8) - minutes;
  so.hitStatus = `Inside ${BUILDING_BY_ID[building.typeId]?.name ?? 'the building'} after ${target.name}`;
  if (so.indoorBreachLeft > 0) return;
  // Settled indoors: only that building's occupants can have seen it.
  const { weapon, spec, skill } = attackProfile(loadout, p);
  const guards = building.guardIds.filter((id) => id === -1 || w.people[id]?.status === 'active').length;
  const chance = (weapon ? Math.min(0.92, spec.accuracy * (0.55 + skill * 0.14)) : 0.5) * Math.pow(0.85, guards);
  if (target.gangId != null && target.gangId !== gangId && w.gangs[target.gangId] &&
    evaluateHonestAttribution(w, w.gangs[target.gangId], gangId, target.pos, p.id, target.id).attributed) {
    breakTruceIfActive(w, gangId, target.gangId);
  }
  if (!rng.chance(chance)) {
    so.indoorBreachLeft = 3; // try again
    recordCrime(w, rng, { gangId: gangId, perpetratorId: p.id, type: weapon ? 'shootout' : 'streetAssault', pos: target.pos, buildingId: building.id, severity: 5 });
    return;
  }
  if (so.type === 'kill') {
    killPerson(w, target, weapon ? 'shot dead in a hit' : 'killed in close combat', gangId, p.id);
    recordCrime(w, rng, { gangId: gangId, perpetratorId: p.id, type: 'streetKill', pos: target.pos, buildingId: building.id, victimId: target.id, severity: 10 });
    addMessage(w, 'combat', `${target.name} was ${weapon ? 'shot dead' : 'killed'} inside ${BUILDING_BY_ID[building.typeId]?.name ?? 'the building'} by ${p.name}.`, door, p.id, weapon ? 'gunshot' : undefined, undefined, 'gunfight');
  } else {
    target.hp = Math.max(5, target.hp - 45);
    knockDown(w, target);
    breakWildcatStrikeNearPerson(w, target);
    handleJurorViolenceBlowback(w, gangId, target.id, 'assault', rng);
    recordCrime(w, rng, { gangId: gangId, perpetratorId: p.id, type: 'streetAssault', pos: target.pos, buildingId: building.id, victimId: target.id, severity: 5 });
    addMessage(w, 'combat', `${p.name} gave ${target.name} a beating inside ${BUILDING_BY_ID[building.typeId]?.name ?? 'the building'}.`, door, p.id);
  }
  respondToBureauViolence(w, gangId, target);
  delete so.indoorBreachLeft; delete so.hitStatus;
  p.pos = { ...door };
  p.streetOrder = null;
  standDown(w, p);
}

/**
 * Orders given directly to hoods during the working week: kill, assault, tail
 * and go-to. They pre-empt whatever the lieutenant had planned.
 */
/** His street order is done (the man is dead, beaten or gone). With a planned
 * order to go back to he rejoins it (execution.ts); otherwise he makes for the
 * office, as the original's men did, rather than stand where it ended. */
function standDown(w: WorldState, p: Person): void {
  if (p.gangId != null && p.status === 'active' && p.orderId == null && p.resumeOrderId == null && !p.streetOrder) sendHome(w, p);
}

export function tickStreetOrders(w: WorldState, rng: Rng, minutes: number, loadout: Loadout = allocateWeapons(w)): void {
  if (minutes <= 0) return;
  const allPeople = peopleList(w);

  // Flush & Ambush against surviving City Officials stumbling out of a bombed or torched building:
  // armed members of the attacking syndicate (or hostile gunmen on kill/guard/ambush intent) stationed
  // outside within <= 32m cut down the flushed official on the steps.
  for (const official of allPeople) {
    const esc = official.burningEscape;
    if (
      !esc ||
      esc.week !== w.week ||
      esc.fatal ||
      official.status !== 'active' ||
      official.buildingId != null ||
      officialRoleTitle(official.role) == null ||
      w.minute < esc.startMinute
    ) {
      continue;
    }
    const shooter = allPeople.find((cand) => {
      if (
        cand.gangId == null ||
        cand.status !== 'active' ||
        cand.buildingId != null ||
        cand.burningEscape?.week === w.week ||
        dist(cand.pos, official.pos) > 32
      ) {
        return false;
      }
      if (!attackProfile(loadout, cand).weapon) return false;
      if (esc.gangId != null && cand.gangId === esc.gangId) return true;
      const cso = cand.streetOrder;
      if (cso && (cso.type === 'kill' || cso.type === 'assault') && cso.targetPersonId === official.id) return true;
      if (cso && (cso.type === 'guard' || cso.type === 'patrol') && (official.opinion[cand.gangId] ?? 0) < -15) return true;
      const cord = cand.orderId != null ? w.orders[cand.orderId] : undefined;
      if (
        cord &&
        ((cord.type === 'kill' && cord.targetPersonId === official.id) ||
          ((cord.type === 'ambush' || cord.type === 'bomb' || cord.type === 'torch') &&
            (cord.targetBuildingIds.includes(esc.buildingId) || (official.opinion[cand.gangId] ?? 0) < -15)))
      ) {
        return true;
      }
      return false;
    });
    if (!shooter || shooter.gangId == null) continue;
    const { weapon } = attackProfile(loadout, shooter);
    const struckBuildingId = esc.buildingId;
    presentAttack(w, shooter, official, weapon, true);
    delete official.burningEscape;
    killPerson(w, official, 'gunned down fleeing a bombed or burning building', shooter.gangId, shooter.id);
    const crime = recordCrime(w, rng, {
      gangId: shooter.gangId,
      perpetratorId: shooter.id,
      type: 'kill',
      buildingId: struckBuildingId,
      victimId: official.id,
      pos: official.pos,
      severity: 10,
      isPublic: true,
    });
    recordOfficialAssassinationFallout(
      w,
      rng,
      official,
      'ambush',
      struckBuildingId,
      official.pos,
      shooter.gangId,
      shooter.id,
      crime,
    );
    addMessage(
      w,
      'combat',
      `${official.name} stumbled out of the blaze and was gunned down on the steps by ${shooter.name}!`,
      official.pos,
      shooter.id,
      'gunshot',
      struckBuildingId,
      'gunfight',
    );
  }

  for (const guard of allPeople) {
    if (guard.escortOfId == null) continue;
    const boss = w.people[guard.escortOfId];
    if (
      !boss ||
      boss.gangId == null ||
      boss.gangId !== guard.gangId ||
      boss.status === 'dead' ||
      (boss.status === 'jailed' && boss.jailWeeks >= 999) ||
      guard.status === 'dead' ||
      guard.status === 'jailed'
    ) {
      delete guard.escortOfId;
      continue;
    }
    if (guard.status !== 'active') continue;
    if (boss.buildingId == null) {
      const guardCar = guard.inVehicle && guard.vehicleKey ? w.vehicleFleet?.[guard.vehicleKey] : undefined;
      const bossHasActiveTravel =
        boss.dest != null ||
        guardCar?.destination != null ||
        (boss.streetOrder != null &&
          (boss.streetOrder.type === 'goTo' ||
            boss.streetOrder.type === 'enterBuilding' ||
            boss.streetOrder.type === 'hideOut'));
      const drivingBossToSafety =
        !!guardCar &&
        guardCar.driverId === guard.id &&
        boss.inVehicle &&
        boss.vehicleKey === guard.vehicleKey &&
        bossHasActiveTravel;
      const attacker = drivingBossToSafety
        ? undefined
        : allPeople.find(
            (e) =>
              e.id !== guard.id &&
              e.gangId !== guard.gangId &&
              e.status === 'active' &&
              isOnStreet(e, w) &&
              dist(e.pos, boss.pos) <= 42 &&
              ((e.streetOrder?.targetPersonId === boss.id &&
                (e.streetOrder.type === 'kill' || e.streetOrder.type === 'assault')) ||
                (e.orderId != null &&
                  w.orders[e.orderId]?.targetPersonId === boss.id &&
                  ['kill', 'assault', 'kidnap', 'driveBy'].includes(w.orders[e.orderId]!.type))),
          );
      if (attacker && (!guard.streetOrder || (guard.streetOrder.type !== 'kill' && guard.streetOrder.type !== 'assault'))) {
        leaveStreetBuilding(w, guard);
        guard.streetOrder = { type: 'kill', targetPersonId: attacker.id, pos: null };
        continue;
      }
      if (!guard.streetOrder && !guard.inVehicle && !guard.vehicleKey) {
        if (guard.buildingId != null) leaveStreetBuilding(w, guard);
        if (dist(guard.pos, boss.pos) > 4.5 && (!guard.dest || dist(guard.dest, boss.pos) > 4)) {
          if (boss.runMode || boss.sprintLeg || boss.streetOrder?.running) guard.sprintLeg = true;
          else if (!guard.runMode) delete guard.sprintLeg;
          setDestination(w, guard, boss.pos);
        }
      }
    } else if (boss.layingLow && w.buildings[boss.buildingId]) {
      const hideout = w.buildings[boss.buildingId];
      if (guard.buildingId !== hideout.id && (guard.streetOrder?.type !== 'hideOut' || guard.streetOrder.buildingId !== hideout.id)) {
        guard.streetOrder = {
          type: 'hideOut',
          targetPersonId: null,
          pos: buildingDoor(w, hideout),
          buildingId: hideout.id,
        };
      }
    }
  }
  const completeCarPickup = (car: NonNullable<WorldState['vehicleFleet']>[string], pickedUp?: Person) => {
    let resumeOrdId: number | null = car.orderId;
    for (const id of car.occupantIds) {
      const occ = w.people[id];
      if (!occ) continue;
      if (occ.streetOrder?.type === 'pickUp' || occ.streetOrder?.type === 'boardVehicle') {
        occ.streetOrder = null;
      }
      if (resumeOrdId == null && occ.resumeOrderId != null) {
        const cand = w.orders[occ.resumeOrderId];
        if (cand && ['travelling', 'executing', 'waiting'].includes(cand.state)) {
          resumeOrdId = cand.id;
        }
      }
    }
    const drv = car.driverId != null ? w.people[car.driverId] : null;
    if (drv) clearDestination(drv);
    const resumeOrd = resumeOrdId != null ? w.orders[resumeOrdId] : null;
    if (resumeOrd && ['travelling', 'executing', 'waiting'].includes(resumeOrd.state)) {
      car.orderId = resumeOrd.id;
      for (const id of car.occupantIds) {
        const occ = w.people[id];
        if (!occ || !occ.inVehicle) continue;
        if (occ.resumeOrderId === resumeOrd.id || occ.teamId === resumeOrd.teamId) {
          if (occ.orderId == null) occ.resumeOrderId = resumeOrd.id;
          if (!resumeOrd.assignedIds.includes(occ.id)) {
            resumeOrd.assignedIds.push(occ.id);
          }
        }
      }
      resumeOrd.reportedCrewSize = resumeOrd.assignedIds.length;
    }
    syncVehicle(w, car);
    if (pickedUp) {
      const suffix = resumeOrd ? ` — resuming ${ORDERS[resumeOrd.type].name}` : '';
      addMessage(
        w,
        'waiting',
        `${pickedUp.name} was picked up in the ${VEHICLES[car.kind].name}${suffix}.`,
        car.pos,
        pickedUp.id,
      );
    }
  };

  for (const p of allPeople) {
    // A fight that has gone quiet is over: the man gets back on his feet.
    const blow = p.closeCombat?.lastBlow;
    if (blow && (blow.week !== w.week || w.minute - blow.minute > CLOSE_COMBAT_QUIET)) endCloseCombat(p);
    // A beaten man gets back on his feet after a while, not at the week's end.
    if (p.status === 'beaten' && p.beatenUntil != null && p.beatenUntil <= absoluteMinute(w)) {
      p.status = 'active';
      delete p.beatenUntil;
    }
    const so = p.streetOrder;
    if (!so || p.status !== 'active' || p.burningEscape?.week===w.week) continue;

    if (so.untilMinute != null && w.minute >= so.untilMinute) {
      const target = so.targetPersonId != null ? w.people[so.targetPersonId] : null;
      const engagedOutdoors =
        so.type === 'kill' &&
        !!target &&
        (target.status === 'active' || target.status === 'beaten') &&
        isOnStreet(target, w) &&
        dist(p.pos, target.pos) <= streetOrderRange(p, loadout);
      if (engagedOutdoors) {
        so.untilMinute = w.minute + 30;
      } else {
        leaveStreetBuilding(w, p);
        alight(w, p);
        p.streetOrder = null;
        clearDestination(p);
        standDown(w, p);
        continue;
      }
    }

    if (so.type === 'enterBuilding' || so.type === 'hideOut') {
      const building = so.buildingId == null ? null : w.buildings[so.buildingId];
      const invalidHideout =
        so.type === 'hideOut' &&
        (building?.cls === 'empty' || building?.state === 'empty' || building?.fbiClosedWeek != null);
      if (!building || building.state === 'destroyed' || building.ownerGangId !== p.gangId || invalidHideout) {
        leaveStreetBuilding(w, p);
        delete p.layingLow;
        p.streetOrder = null;
        clearDestination(p);
        standDown(w, p);
        continue;
      }
      // Keep the command while indoors: otherwise the interrupted weekly job
      // would immediately take the visitor back out again.
      if (p.buildingId === building.id && !p.inVehicle) {
        if (so.type === 'hideOut') {
          p.layingLow = true;
          // Staying out of sight accelerates personal / gang heat cool-off while unlocated.
          if (!building.discovered && w.minute % 60 === 0) {
            if (p.crimeSuspicion != null) {
              if (p.crimeSuspicion <= 1) delete p.crimeSuspicion;
              else p.crimeSuspicion -= 1;
            }
            if (p.role === 'boss' && p.gangId != null && w.gangs[p.gangId]) {
              const g = w.gangs[p.gangId];
              g.suspicion = Math.max(0, g.suspicion - 0.05);
            }
          }
        }
        continue;
      }
      const door = buildingDoor(w, building);
      if (!p.dest && !p.tramTrip && !vehicleOf(w, p)?.boarding) setDestination(w, p, door);
      const reachedDoor = stepPerson(p, minutes, trafficContext(w));
      if (p.tramTrip) { arriveAtTramPlatformIfClose(w, p); continue; }
      if (!reachedDoor) continue;
      if (p.inVehicle || p.vehicleKey) {
        const car = p.vehicleKey ? w.vehicleFleet?.[p.vehicleKey] : undefined;
        if (car && car.driverId != null && car.driverId !== p.id && dist(p.pos, roadPosition(w, door)) > 18) {
          continue;
        }
        const riders = car ? [...car.occupantIds].map(id => w.people[id]) : [p];
        // Park together, then finish each person's short kerb-to-door step on foot.
        for (const rider of riders) {
          if (
            !rider?.streetOrder ||
            (rider.streetOrder.type !== 'enterBuilding' && rider.streetOrder.type !== 'hideOut') ||
            rider.streetOrder.buildingId !== building.id
          ) continue;
          alight(w, rider);
          setDestination(w, rider, door);
        }
        if (!stepPerson(p, minutes * 0.5, trafficContext(w))) continue;
      }
      p.buildingId = building.id;
      if (so.type === 'hideOut') p.layingLow = true;
      else delete p.layingLow;
      delete p.sprintLeg;
      if (so.running && !p.runMode) delete so.running;
      p.pos = { ...w.lots[building.lotId].center };
      clearDestination(p);
      continue;
    }

    if (so.type === 'boardVehicle') {
      const carKey = so.targetVehicleKey ?? null;
      const car = carKey ? w.vehicleFleet?.[carKey] : undefined;
      if (p.inVehicle && p.vehicleKey === carKey) {
        p.streetOrder = null;
        continue;
      }
      if (!car || !canPersonBoardVehicle(w, p, carKey)) {
        if (onRoad(w, p.pos)) p.pos = pavementBeside(w, p.pos);
        p.streetOrder = null;
        clearDestination(p);
        standDown(w, p);
        continue;
      }
      if (p.buildingId != null) {
        leaveStreetBuilding(w, p);
        p.buildingId = null;
      }
      const drv = car.driverId != null ? w.people[car.driverId] : null;
      const incomingPickup =
        !!drv &&
        drv.inVehicle &&
        drv.streetOrder?.type === 'pickUp' &&
        drv.streetOrder.targetPersonId === p.id;

      // If a seated teammate is driving this car nearby (and not specifically pulling up on `pickUp`),
      // hold the car at the kerb (or have it pull over) so it never drives off and strands `p` on foot!
      if (
        drv &&
        drv.inVehicle &&
        !incomingPickup &&
        drv.streetOrder?.type !== 'pickUp' &&
        !car.cargo &&
        (drv.orderId == null || w.orders[drv.orderId]?.type !== 'driveBy')
      ) {
        if (dist(p.pos, car.pos) <= 30) {
          clearDestination(drv);
          syncVehicle(w, car);
        } else if (drv.dest || drv.orderId != null) {
          // Car started driving away after `boardVehicle` was issued — turn it back to pick `p` up!
          for (const occId of car.occupantIds) {
            const occ = w.people[occId];
            if (!occ?.inVehicle) continue;
            if (occ.orderId != null) {
              const ord = w.orders[occ.orderId];
              if (ord && !ord.exportDelivery && !ord.raidDelivery) occ.resumeOrderId = ord.id;
              occ.orderId = null;
            }
          }
          setDestination(w, drv, p.pos);
          const pullUpSpot = drv.dest ? { ...drv.dest } : { ...car.pos };
          const pullUpKerb = onRoad(w, pullUpSpot) ? pavementBeside(w, pullUpSpot) : pullUpSpot;
          for (const occId of car.occupantIds) {
            const occ = w.people[occId];
            if (!occ?.inVehicle) continue;
            occ.streetOrder = {
              type: 'pickUp',
              targetPersonId: p.id,
              pos: { ...pullUpKerb },
              targetVehicleKey: carKey,
            };
          }
          syncVehicle(w, car);
          so.pos = { ...pullUpKerb };
          if (dist(p.pos, pullUpKerb) > 2.5) setDestination(w, p, pullUpKerb);
          else clearDestination(p);
          continue;
        }
      }

      const reach = Math.max(8.5, boardingReachM(w) + 1);
      if (withinBoardingReach(w, p.pos, car.pos) || dist(p.pos, car.pos) <= reach) {
        if (boardPersonIntoVehicle(w, p, carKey!)) {
          if (incomingPickup) completeCarPickup(car, p);
          else addMessage(w, 'waiting', `${p.name} climbed into the ${VEHICLES[car.kind].name}.`, car.pos, p.id);
        } else {
          if (onRoad(w, p.pos)) p.pos = pavementBeside(w, p.pos);
          p.streetOrder = null;
          clearDestination(p);
          standDown(w, p);
        }
        continue;
      }

      // While a pickup car is en route from further away, walk to the car's planned kerbside pull-up spot
      // and wait there — never chase the car's old road position around the block!
      if (incomingPickup && drv?.dest && dist(p.pos, car.pos) > 13) {
        const pullUpKerb = onRoad(w, drv.dest) ? pavementBeside(w, drv.dest) : drv.dest;
        if (dist(p.pos, pullUpKerb) <= 2.5) {
          clearDestination(p);
          continue;
        }
        if (!p.dest || !so.pos || dist(so.pos, pullUpKerb) > 5) {
          so.pos = { ...pullUpKerb };
          setDestination(w, p, pullUpKerb);
        }
        stepPerson(p, minutes, trafficContext(w));
        if (p.tramTrip) arriveAtTramPlatformIfClose(w, p);
        if ((withinBoardingReach(w, p.pos, car.pos) || dist(p.pos, car.pos) <= reach) && boardPersonIntoVehicle(w, p, carKey!)) {
          completeCarPickup(car, p);
        }
        continue;
      }

      const approach = onRoad(w, car.pos) ? pavementBeside(w, car.pos) : car.pos;
      if (!p.dest && !p.tramTrip) {
        so.pos = { ...approach };
        if (dist(p.pos, approach) <= 2.5) {
          p.dest = { ...car.pos };
          p.path = [{ ...car.pos }];
        } else {
          setDestination(w, p, approach);
        }
      } else if (!p.tramTrip && so.pos && dist(so.pos, approach) > 5) {
        so.pos = { ...approach };
        setDestination(w, p, approach);
      }

      stepPerson(p, minutes, trafficContext(w));
      if (p.tramTrip) {
        arriveAtTramPlatformIfClose(w, p);
        continue;
      }
      if (withinBoardingReach(w, p.pos, car.pos) || dist(p.pos, car.pos) <= reach) {
        if (boardPersonIntoVehicle(w, p, carKey!)) {
          if (incomingPickup) completeCarPickup(car, p);
          else addMessage(w, 'waiting', `${p.name} climbed into the ${VEHICLES[car.kind].name}.`, car.pos, p.id);
        } else {
          if (onRoad(w, p.pos)) p.pos = pavementBeside(w, p.pos);
          p.streetOrder = null;
          clearDestination(p);
          standDown(w, p);
        }
      } else if (dist(p.pos, approach) <= 2.5) {
        p.dest = { ...car.pos };
        p.path = [{ ...car.pos }];
      }
      continue;
    }

    if (so.type === 'pickUp') {
      const carKey = p.vehicleKey ?? so.targetVehicleKey ?? null;
      const car = carKey ? w.vehicleFleet?.[carKey] : undefined;
      if (!car || !p.inVehicle || car.gangId !== p.gangId) {
        p.streetOrder = null;
        clearDestination(p);
        continue;
      }
      if (car.driverId !== p.id) {
        syncVehicle(w, car);
        continue;
      }

      const passenger = so.targetPersonId != null ? w.people[so.targetPersonId] : null;
      const seatedCount = car.occupantIds.filter((id) => !!w.people[id]?.inVehicle).length;
      if (
        !passenger ||
        passenger.status !== 'active' ||
        passenger.gangId !== p.gangId ||
        (passenger.inVehicle && passenger.vehicleKey === carKey) ||
        seatedCount >= VEHICLES[car.kind].capacity
      ) {
        completeCarPickup(car, passenger && passenger.vehicleKey === carKey ? passenger : undefined);
        continue;
      }

      if (passenger.buildingId != null) {
        leaveStreetBuilding(w, passenger);
        passenger.buildingId = null;
      }

      const atPullUpKerb = !!so.pos && dist(car.pos, so.pos) <= 10;
      const passengerMovedAway = !!so.pos && dist(passenger.pos, so.pos) > 28;
      if (dist(car.pos, passenger.pos) > 8.5 && (p.dest != null || !atPullUpKerb || passengerMovedAway)) {
        if (!p.dest || !so.pos || passengerMovedAway) {
          setDestination(w, p, passenger.pos);
          const pullUpSpot = p.dest ? { ...p.dest } : { ...car.pos };
          so.pos = onRoad(w, pullUpSpot) ? pavementBeside(w, pullUpSpot) : pullUpSpot;
        }
        const reached = stepPerson(p, minutes, trafficContext(w));
        if (!reached && dist(car.pos, passenger.pos) > 8.5) {
          continue;
        }
      }

      // Car has pulled up at the kerb — hold parked here while the passenger climbs aboard!
      clearDestination(p);
      syncVehicle(w, car);
      so.pos = onRoad(w, car.pos) ? pavementBeside(w, car.pos) : { ...car.pos };

      if (dist(passenger.pos, car.pos) <= 8.5) {
        if (boardPersonIntoVehicle(w, passenger, carKey!)) {
          completeCarPickup(car, passenger);
          continue;
        }
      }

      if (passenger.streetOrder?.type !== 'boardVehicle' || passenger.streetOrder.targetVehicleKey !== carKey) {
        passenger.streetOrder = {
          type: 'boardVehicle',
          targetPersonId: null,
          pos: { ...so.pos },
          targetVehicleKey: carKey,
        };
      }
      if (!passenger.dest) {
        walkToParkedVehicle(w, passenger, car);
      }
      continue;
    }

    if (so.type === 'goTo') {
      if (!so.pos) {
        p.streetOrder = null;
        clearDestination(p);
        continue;
      }
      if (!p.dest && !p.tramTrip && !vehicleOf(w, p)?.boarding) setDestination(w, p, so.pos);
      const reached = stepPerson(p, minutes, trafficContext(w));
      if (p.tramTrip) {
        arriveAtTramPlatformIfClose(w, p);
        continue;
      }
      if (reached) {
        if (p.inVehicle || p.vehicleKey) {
          const car = vehicleOf(w, p);
          if (car && car.driverId != null && car.driverId !== p.id && so.pos && dist(p.pos, roadPosition(w, so.pos)) > 18) {
            continue;
          }
          const riders = car ? [...car.occupantIds].map(id => w.people[id]) : [p];
          for (const rider of riders) {
            if (!rider) continue;
            const rOrder = rider.streetOrder;
            if (rOrder?.type === 'goTo' && rOrder.pos && dist(rider.pos, rOrder.pos) <= 18) {
              alight(w, rider);
              if (dist(rider.pos, rOrder.pos) > 1.5) {
                setDestination(w, rider, rOrder.pos);
              } else {
                rider.streetOrder = null;
                clearDestination(rider);
              }
            } else if (rider === p) {
              alight(w, rider);
              rider.streetOrder = null;
              clearDestination(rider);
            }
          }
          continue;
        }
        p.streetOrder = null;
        clearDestination(p);
      }
      continue;
    }

    // Guard holds the map position; patrol loops between the original location
    // and the point selected on the map until cancelled or recalled.
    if (so.type === 'guard' || so.type === 'patrol') {
      if (!so.pos || (so.type === 'patrol' && !so.patrolOrigin)) {
        p.streetOrder = null;
        clearDestination(p);
        continue;
      }
      if (so.type === 'guard') {
        const boarding = !!vehicleOf(w, p)?.boarding;
        if (!p.dest && !p.tramTrip && !boarding && dist(p.pos, so.pos) > 1) setDestination(w, p, so.pos);
        const reached = p.dest ? stepPerson(p, minutes, trafficContext(w)) : dist(p.pos, so.pos) <= 1;
        if (p.tramTrip) {
          arriveAtTramPlatformIfClose(w, p);
          continue;
        }
        if (reached && (p.inVehicle || p.vehicleKey)) {
          const car = vehicleOf(w, p);
          const riders = car ? [...car.occupantIds].map(id => w.people[id]) : [p];
          for (const rider of riders) {
            if (rider?.streetOrder?.type !== 'guard') continue;
            alight(w, rider);
            if (rider.streetOrder.pos && dist(rider.pos, rider.streetOrder.pos) > 1) {
              setDestination(w, rider, rider.streetOrder.pos);
            }
          }
        }
        continue;
      }
      const targetPos = so.patrolReturning ? so.patrolOrigin! : so.pos;
      if (!p.dest && !vehicleOf(w, p)?.boarding) setDestination(w, p, targetPos);
      if (stepPerson(p, minutes, trafficContext(w))) {
        if (p.inVehicle || p.vehicleKey) {
          const car = vehicleOf(w, p);
          const riders = car ? [...car.occupantIds].map(id => w.people[id]) : [p];
          for (const rider of riders) {
            if (rider?.streetOrder?.type !== 'patrol') continue;
            const rTarget = rider.streetOrder.patrolReturning ? rider.streetOrder.patrolOrigin! : rider.streetOrder.pos!;
            alight(w, rider);
            setDestination(w, rider, rTarget);
          }
          continue;
        }
        so.patrolReturning = !so.patrolReturning;
        setDestination(w, p, so.patrolReturning ? so.patrolOrigin! : so.pos);
      }
      continue;
    }

    const target = so.targetPersonId != null ? w.people[so.targetPersonId] : null;
    if (!target || (target.status !== 'active' && target.status !== 'beaten')) {
      p.streetOrder = null;
      clearDestination(p);
      standDown(w, p);
      continue;
    }

    const { weapon, spec, skill } = attackProfile(loadout, p);
    const range = streetOrderRange(p,loadout);
    const isHit = so.type === 'kill' || so.type === 'assault';
    const approach = isHit ? resolveHitApproach(w, so.hitApproach, target) : 'breach';
    // A man sheltering in a police station is stalked from then on, even once he steps outside.
    if (isHit && approach === 'stakeoutTail') so.hitApproach = 'stakeoutTail';
    if (isHit && !so.indoorBreachLeft && so.hitStatus) delete so.hitStatus;
    if (!isOnStreet(target, w)) {
      const targetBuilding = target.buildingId != null ? w.buildings[target.buildingId] : null;
      const live = !!targetBuilding && targetBuilding.state !== 'destroyed';
      if (isHit && live && approach === 'stakeoutTail') {
        const door = buildingDoor(w, targetBuilding!);
        // A man ducking into an ordinary building well away from the law can simply be followed in.
        if (!isFortifiedLawBuilding(targetBuilding) && isCoastClearForHit(w, door, [p.id]).clear && !policeWithin(w, door, 25, [p.id])) {
          so.hitApproach = 'breach';
          continue;
        }
        so.hitStatus = `Staking out ${BUILDING_BY_ID[targetBuilding!.typeId]?.name ?? 'the building'} for ${target.name}`;
        const vantage = vantagePoint(door, p.pos, 20);
        if (dist(p.pos, vantage) > 3) {
          if (!p.dest && !p.tramTrip && !vehicleOf(w, p)?.boarding) setDestination(w, p, vantage);
          stepPerson(p, minutes, trafficContext(w));
        } else {
          if (p.inVehicle || p.vehicleKey) alight(w, p);
          clearDestination(p);
        }
        continue;
      }
      if (isHit && live && approach === 'breach' && !isFortifiedLawBuilding(targetBuilding)) {
        breachStep(w, rng, p, so, target, targetBuilding!, loadout, minutes);
        continue;
      }
      const waitDoor = targetBuilding && targetBuilding.state !== 'destroyed' ? buildingDoor(w, targetBuilding) : target.pos;
      const car = vehicleOf(w, p);
      if (p.inVehicle && dist(p.pos, roadPosition(w, waitDoor)) <= 2) {
        alight(w, p);
        clearDestination(p);
      }
      if (dist(p.pos, waitDoor) > 3.5) {
        if (!p.dest && !p.tramTrip && !car?.boarding) setDestination(w, p, waitDoor);
        stepPerson(p, minutes, trafficContext(w));
      } else {
        if (p.inVehicle || p.vehicleKey) alight(w, p);
        clearDestination(p);
      }
      continue;
    }
    if (isHit && approach === 'stakeoutTail') {
      // Out on the street: follow quietly until neither a law building nor a patrolling officer is near.
      if (!isCoastClearForHit(w, target.pos, [p.id]).clear) {
        so.shadowing = true;
        so.hitStatus = `Tailing ${target.name} — waiting until clear of police`;
        const gap = dist(p.pos, target.pos);
        if (gap > 22) {
          if (!p.dest || gap > 30) setDestination(w, p, tailPoint(p.pos, target.pos, 18));
          stepPerson(p, minutes, trafficContext(w));
        } else if (gap < 14) clearDestination(p);
        continue;
      }
      if (so.shadowing) { so.shadowing = false; delete so.hitStatus; }
    }
    if (so.type === 'kill' && weapon && isOnStreet(target, w)) {
      shoutToHaltTarget(w, p, target, range);
    }
    let settledInHoldRange = prepareStreetPursuit(w, p, target, range);
    if (!settledInHoldRange) {
      stepPerson(p, minutes, trafficContext(w));
      if (so.type === 'kill' && weapon && isOnStreet(target, w)) {
        shoutToHaltTarget(w, p, target, range);
      }
      settledInHoldRange = prepareStreetPursuit(w, p, target, range);
      const canFireWhileClosing =
        so.type === 'kill' &&
        !!weapon &&
        !p.inVehicle &&
        !vehicleOf(w, p)?.boarding &&
        dist(p.pos, target.pos) <= range;
      if (!settledInHoldRange && !canFireWhileClosing) continue;
    }
    if (so.type === 'tail') continue;
    if (!isOnStreet(target, w)) continue;
    if (so.type === 'assault' && (p.inVehicle || p.vehicleKey)) {
      alight(w, p);
      clearDestination(p);
      if (dist(p.pos, target.pos) > range) continue;
    }

    // Only clear the pursuit route once comfortably inside hold range (or when target stopped),
    // so an armed pursuer firing at 70-100% range keeps closing instead of losing range next tick.
    if (settledInHoldRange) clearDestination(p);
    if (p.gangId == null) {
      p.streetOrder = null;
      clearDestination(p);
      continue;
    }

    // Original city rules: a Kill without a gun becomes an Assault
    // (0x4D6E40 sets order type 0x18), including in continuous time. It ends
    // when the victim is down or spent instead of endlessly repeating blows.
    if (so.type === 'kill' && !weapon && w.cityLayout?.original) so.type = 'assault';

    if (so.type === 'kill' && !weapon) {
      // Close combat: the original's Cart.txt exchange (closeCombat.ts).
      if (
        target.gangId != null &&
        target.gangId !== p.gangId &&
        w.gangs[target.gangId] &&
        evaluateHonestAttribution(w, w.gangs[target.gangId], p.gangId, target.pos, p.id, target.id).attributed
      ) {
        breakTruceIfActive(w, p.gangId, target.gangId);
      }
      keepContactDistance([p], target);
      const blow = exchange(w, rng, p, target, true, loadout);
      if (blow?.lethal) {
        killPerson(w, target, 'killed in close combat', p.gangId ?? undefined, p.id);
        recordCrime(w, rng, { gangId: p.gangId, perpetratorId: p.id, type: 'streetKill', pos: target.pos, victimId: target.id, severity: 10 });
        addMessage(w, 'combat', `${target.name} was killed in close combat by ${p.name}.`, target.pos, p.id);
        endCloseCombat(p); p.streetOrder = null; standDown(w, p);
      } else if (blow && !blow.hit) {
        recordCrime(w, rng, { gangId: p.gangId, perpetratorId: p.id, type: 'streetAssault', pos: p.pos, severity: 5 });
      }
      if (blow?.hit && !so.bureauResponseApplied && respondToBureauViolence(w, p.gangId, target)) so.bureauResponseApplied = true;
      if (blow && w.gangs[p.gangId]?.isPlayer && !blow.lethal) addMessage(w, 'combat', blowReport(p, target, blow), target.pos, p.id);
      // The victim's answer may have killed him.
      if ((p.status as string) !== 'active') { endCloseCombat(target); p.streetOrder = null; }
      continue;
    }

    if (so.type === 'kill') {
      // One attempt per simulation tick (6.7 real seconds at Normal). Skill
      // controls accuracy, not minutes of random inactivity before firing.
      // Guns use the original fire roll (fireRoll.ts), scaled by rate of fire;
      // melee keeps the remake model.
      const wasTargetUnderFire = (target.underFireUntil ?? 0) > absoluteMinute(w);
      const shot = weapon ? originalFireRoll(rng, p, target, weapon, dist(p.pos, target.pos), fireRate(weapon)) : null;
      if (!weapon) keepContactDistance([p], target);
      const hit = shot ? shot.hit : rng.chance(Math.min(0.9, spec.accuracy * (0.45 + skill * 0.14) * (1 - (target.skills.stealth - 0.5) * 0.07)));
      presentAttack(w, p, target, weapon, hit);
      target.underFireUntil = absoluteMinute(w) + UNDER_FIRE_MINUTES;
      if (target.gangId != null && target.gangId !== p.gangId && w.gangs[target.gangId]) {
        const attr = evaluateHonestAttribution(w, w.gangs[target.gangId], p.gangId, target.pos, p.id, target.id);
        if (attr.attributed) {
          breakTruceIfActive(w, p.gangId, target.gangId);
          notifyAiIncident(w, {
            victimGangId: target.gangId,
            kind: 'gunfire',
            pos: target.pos,
            attackerGangId: p.gangId,
            attackerPersonId: attr.knownKillerId ?? null,
            excludeVictimId: target.id,
          }, rng);
        }
      }
      if (hit) {
        if (weapon) {
          const rawDamage = shot ? 64 : spec.damage * rng.range(0.7, 1.25);
          const limoHit = resolveArmoredLimoHit(w, rng, target, rawDamage, Boolean(shot?.kills));
          if (limoHit.ricochet) {
            if (!so.bureauResponseApplied && respondToBureauViolence(w, p.gangId, target)) {
              so.bureauResponseApplied = true;
            }
            recordCrime(w, rng, {
              gangId: p.gangId,
              perpetratorId: p.id,
              type: 'shootout',
              pos: p.pos,
              severity: 5,
            });
            if (w.gangs[p.gangId]?.isPlayer || (target.gangId != null && w.gangs[target.gangId]?.isPlayer)) {
              addMessage(
                w,
                'combat',
                `Gunfire from ${p.name} ricochets off ${target.name}'s armored limousine!`,
                target.pos,
                target.gangId != null && w.gangs[target.gangId]?.isPlayer ? target.id : p.id,
                'gunshot',
                undefined,
                'gunfight',
              );
            }
            continue;
          }
          if (limoHit.lethal) target.hp = 0;
          else if (limoHit.protectedByLimo || !shot) target.hp = Math.max(1, target.hp - limoHit.damage);
        } else {
          target.hp -= spec.damage * rng.range(0.7, 1.25);
        }
        const lethal = target.hp <= 0;
        if (lethal) {
          killPerson(w, target, weapon ? 'shot down in the street' : 'killed in close combat', p.gangId ?? undefined, p.id);
        }
        const bureauTarget = target.role === 'fbi' || target.role === 'fbiHead';
        let injury = so.bureauInjuryCrimeId == null ? undefined : w.crimes.find(c =>
          c.id === so.bureauInjuryCrimeId && c.victimId === target.id && c.perpetratorId === p.id);
        if (injury && lethal) {
          injury.kind = 'streetKill';
        } else if (!injury && (lethal || bureauTarget && !so.bureauResponseApplied)) {
          injury = recordCrime(w, rng, {
            gangId: p.gangId,
            perpetratorId: p.id,
            type: lethal ? 'streetKill' : 'shootout',
            pos: target.pos,
            victimId: target.id,
            severity: lethal ? 10 : 8,
          });
          if (bureauTarget && !lethal) so.bureauInjuryCrimeId = injury.id;
        }
        // A response needs an identified attack and only happens once per order.
        if (bureauTarget && injury && !so.bureauResponseApplied && respondToBureauViolence(w, p.gangId, target, injury)) {
          so.bureauResponseApplied = true;
        }
        if (lethal) {
          addMessage(w, 'combat', `${target.name} was ${weapon ? 'shot dead' : 'killed in close combat'} by ${p.name}.`, target.pos, p.id, weapon ? 'gunshot' : undefined, undefined, 'gunfight');
          p.streetOrder = null; standDown(w, p);
        } else if (w.gangs[p.gangId]?.isPlayer || (target.gangId != null && w.gangs[target.gangId]?.isPlayer)) {
          addMessage(w, 'combat', weapon ? `${p.name} shot ${target.name}, who is wounded but still standing.`
            : `${p.name} struck ${target.name} — ${Math.ceil(target.hp)} hp remaining.`, target.pos, target.gangId != null && w.gangs[target.gangId]?.isPlayer ? target.id : p.id, weapon ? 'gunshot' : undefined, undefined, 'gunfight');
        }
      } else {
        recordCrime(w, rng, {
          gangId: p.gangId,
          perpetratorId: p.id,
          type: weapon ? 'shootout' : 'streetAssault',
          pos: p.pos,
          severity: 5,
        });
        if (w.gangs[p.gangId]?.isPlayer) {
          addMessage(w, 'combat', `${p.name} ${weapon ? 'fired at' : 'swung at'} ${target.name} and missed.`, target.pos, p.id, weapon ? 'gunshot' : undefined);
        } else if (!wasTargetUnderFire && target.gangId != null && w.gangs[target.gangId]?.isPlayer) {
          addMessage(w, 'combat', `${target.name} is under attack by ${p.name}!`, target.pos, target.id, weapon ? 'gunshot' : undefined, undefined, 'gunfight');
        }
      }
      continue;
    }

    if (so.type === 'assault') {
      // The same exchange with bare fists; the beating ends once he is down or spent.
      if (
        target.gangId != null &&
        target.gangId !== p.gangId &&
        w.gangs[target.gangId] &&
        evaluateHonestAttribution(w, w.gangs[target.gangId], p.gangId, target.pos, p.id, target.id).attributed
      ) {
        breakTruceIfActive(w, p.gangId, target.gangId);
      }
      keepContactDistance([p], target);
      const blow = exchange(w, rng, p, target, false, loadout);
      if (!blow) continue;
      if (blow.lethal) {
        killPerson(w, target, 'beaten to death', p.gangId ?? undefined, p.id);
        recordCrime(w, rng, { gangId: p.gangId, perpetratorId: p.id, type: 'streetKill', pos: target.pos, victimId: target.id, severity: 10 });
        addMessage(w, 'combat', `${target.name} died from a beating by ${p.name}.`, target.pos, p.id);
        endCloseCombat(p); p.streetOrder = null; standDown(w, p);
        continue;
      }
      if (!blow.hit) {
        if (w.gangs[p.gangId]?.isPlayer) addMessage(w, 'combat', blowReport(p, target, blow), target.pos, p.id);
        continue;
      }
      // The fight also ends at 0 stamina (0x465C20), down or not.
      if (blow.posture === 'standing' && !blow.exhausted) {
        if (w.gangs[p.gangId]?.isPlayer) addMessage(w, 'combat', blowReport(p, target, blow), target.pos, p.id);
        continue;
      }
      target.hp = Math.max(5, target.hp);
      knockDown(w, target);
      breakWildcatStrikeNearPerson(w, target);
      handleJurorViolenceBlowback(w, p.gangId, target.id, 'assault', rng);
      recordCrime(w, rng, {
        gangId: p.gangId,
        perpetratorId: p.id,
        type: 'streetAssault',
        pos: target.pos,
        victimId: target.id,
        severity: 5,
      });
      respondToBureauViolence(w, p.gangId, target);
      addMessage(w, 'combat', `${p.name} gave ${target.name} a beating.`, target.pos, p.id);
      endCloseCombat(p);
      p.streetOrder = null; standDown(w, p);
    }
  }
}

/** Game minutes without a blow after which a fighter is no longer engaged. */
const CLOSE_COMBAT_QUIET = 20;

/** Who fights back: gang members, police and FBI, while on their feet. */
const FIGHTS_BACK = new Set<Person['role']>(['boss', 'lieutenant', 'hood', 'police', 'fbi', 'policeChief', 'fbiHead']);

/**
 * One exchange (0x465330 alternates attack and defend): the attacker's blow
 * unless he has a turn to lose, then the victim's answer if he can give one.
 * Returns the attacker's blow, or null when he sat this exchange out.
 */
function exchange(w: WorldState, rng: Rng, p: Person, target: Person, kill: boolean, loadout: Loadout): Blow | null {
  if (spendLostTurn(p)) return null;
  // Original city: close combat never kills (a gunless Kill is an Assault, 0x4D6E40).
  const meleeKills = !w.cityLayout?.original;
  const blow = closeCombatBlow(rng, p, target, meleeWeapon(p, kill), loadout.get(p.id), w.minute, w.week, meleeKills);
  presentAttack(w, p, target, undefined, blow.hit, { attack: blow.attack, reaction: blow.entry[0] });
  if (blow.lethal || !FIGHTS_BACK.has(target.role) || target.closeCombat?.posture !== 'standing') return blow;
  if (spendLostTurn(target)) return blow;
  const answer = closeCombatBlow(rng, target, p, meleeWeapon(target, kill), loadout.get(target.id), w.minute, w.week, meleeKills);
  presentAttack(w, target, p, undefined, answer.hit, { attack: answer.attack, reaction: answer.entry[0] });
  if (answer.lethal) {
    killPerson(w, p, 'killed in close combat', target.gangId ?? undefined);
    addMessage(w, 'combat', `${p.name} was killed in close combat by ${target.name}.`, p.pos, target.id);
  }
  return blow;
}

const POSTURE_WORDS = { standing: 'still standing', kneeling: 'now kneeling', down: 'now on the ground' } as const;
function blowReport(p: Person, target: Person, blow: Blow): string {
  return blow.hit ? `${p.name} landed a blow on ${target.name}, ${POSTURE_WORDS[blow.posture]}.`
    : `${p.name} swung at ${target.name} and missed.`;
}
