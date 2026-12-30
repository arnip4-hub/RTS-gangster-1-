import { INDOOR_ORDERS } from '../ambush';
import { campaignMinute, weekDuration } from '../calendar';
import { cargoVehicles, cargoWarehouse, emptyGoods, goodsTotal, refreshExportCargo } from '../cargo';
import { DRIVE_MIN_DISTANCE, ORDERS } from '../constants';
import { peopleList } from '../entityLists';
import { isExportTerminal, nearestExportTerminal, recoverExportGoods } from '../exportGoods';
import { clearDestination, setDestination, stepPerson } from '../movement';
import { isConcealedFromGang } from '../mapIntel';
import { OPENING_DEPARTURE_LEAD, isBusinessOpen, minutesUntilBusinessOpens } from '../businessHours';
import { protectionFee } from '../premises';
import { presentThrow } from '../presentationEvents';
import type { Rng } from '../rng';
import { replanPursuit, shoutToHaltTarget } from '../streetPursuit';
import { originalHuntArrived, originalHuntFinds, startOriginalHunt } from '../systems/originalHunt';
import { trafficContext } from '../traffic';
import { arriveAtTramPlatformIfClose } from '../tramCommute';
import { afterTransportStep, allocateTransport, dismount, reboardOrRouteActors, reconcileTransport, stepOut, stepOutToDoor, transportPlan, walkToParkedVehicle } from '../transport';
import type { Building, Order, Person, Team, WorldState } from '../types';
import { allocateWeapons, attackProfile, type Loadout } from '../weapons';
import { buildingDoor, dist, placeName } from '../world';
import { huntStops } from './orderPlanning';
import { finishOrder, orderActors, reportToGang } from './teamLifecycle';
import { assignOrder, awaitingStreetCrew, beginWeekOrders, CONTACT_DISTANCE, driveByPoliceHolds, extortSuccessChance, HIT_ORDERS, honestStreetDriveByTargetPos, HUNT_SIGHT, HUNT_TIP_ERROR, huntAskMinutes, huntPos, huntSharpness, isProprietorOrder, keepContactDistance, knownTargetGangHq, onTheStreet, orderChance, orderFailureReason, pullBackWarrantedActorsBeforeNextStop, rejoinPlannedOrders, releaseBusinessHold, roll, selectOpenStop, stakeoutHolds, startBusinessHold, targetPos, throwStandSpot, tickBusinessHold, visitSite, workForTarget, type OrderResolutionContext } from './orderDispatch';
import { completeAmbush, standingGuards, tickStandingOrder } from './standingOrderTick';
import { BUSINESS_RESOLVED_ORDERS, resolveBusinessOrderTarget } from './businessOrderTick';
import { resolveCombatOrderTarget } from './combatOrderTick';

function resolveTarget(
  w: WorldState,
  rng: Rng,
  team: Team,
  order: Order,
  actors: Person[],
  loadout: Loadout,
  preRolledSuccess?: boolean,
  skipThrowCue = false,
): string | null | void {
  const gang = w.gangs[order.gangId];
  if (!gang) return;
  const def = ORDERS[order.type];
  const lead = actors[0];
  const bId = order.targetBuildingIds[order.cursor];
  const building = bId != null ? w.buildings[bId] : null;
  const victim =
    order.targetPersonId != null
      ? w.people[order.targetPersonId]
      : order.type === 'bribe' && building?.ownerPersonId != null
        ? w.people[building.ownerPersonId]
        : null;
  if ((order.type === 'kill' || (order.type === 'driveBy' && order.targetPersonId != null)) && victim?.status === 'dead') {
    order.results.push(`${victim.name} is already dead.`);
    return;
  }
  if (order.type === 'driveBy' && order.targetPersonId != null) {
    if (!victim || ['jailed', 'kidnapped'].includes(victim.status)) {
      return finishOrder(w, order, 'The target could not be found.');
    }
    if (victim.buildingId != null || !onTheStreet(victim)) {
      order.state = 'travelling';
      order.driveByLurkUntil ??= campaignMinute(w) + 60;
      return;
    }
  }
  if (def.target === 'person' && !order.kidnapDelivery && (!victim || !onTheStreet(victim))) return finishOrder(w, order, 'The target could not be found.');
  const here = building ? w.lots[building.lotId].center : victim ? victim.pos : lead.pos;
  if (victim && !order.kidnapDelivery && order.type !== 'driveBy') keepContactDistance(actors, victim);

  const say = (s: string) => order.results.push(s);
  let missed: string | null = null;
  const miss = (s: string) => { order.results.push(s); missed = s; };
  const refused = (s: string, site: Building) => {
    (order.refusals ??= []).push({ line: order.results.length, buildingId: site.id });
    site.knowledge[gang.id] = Math.max(site.knowledge[gang.id] ?? 0, 2);
    miss(s);
  };
  const signUp = (site: Building) => {
    const base = protectionFee(site);
    site.protection = { gangId: gang.id, weekly: base, base, refusing: false, grievance: 0 };
    delete site.uncollectedWeeks;
    site.knowledge[gang.id] = Math.max(site.knowledge[gang.id] ?? 0, 2);
    delete site.extortRefusedBy;
    say(`${placeName(w, site)} now pays $${base.toLocaleString('en-US')} a week.`);
  };

  const ctx: OrderResolutionContext = {
    w,
    rng,
    team,
    gang,
    order,
    actors,
    lead,
    building,
    victim,
    here,
    loadout,
    preRolledSuccess,
    skipThrowCue,
    say: (s: string) => { say(s); },
    miss,
    refused,
    signUp,
    getMissed: () => missed,
  };
  void def;
  return BUSINESS_RESOLVED_ORDERS.has(order.type)
    ? resolveBusinessOrderTarget(ctx)
    : resolveCombatOrderTarget(ctx);
}

export { beginWeekOrders, completeAmbush, CONTACT_DISTANCE, extortSuccessChance, keepContactDistance };
export function tickOrders(w: WorldState, rng: Rng, minutes: number, loadout: Loadout = allocateWeapons(w)): void {
  reconcileTransport(w);
  rejoinPlannedOrders(w);
  for (const team of Object.values(w.teams)) {
    let freedSomething = false;

    for (const oid of team.orderIds) {
      const order = w.orders[oid];
      if (!order) continue;
      if (w.targetRace) return;
      if (order.state === 'done' || order.state === 'failed' || order.state === 'cancelled') continue;
      if (order.aiGuardUntil != null && campaignMinute(w) >= order.aiGuardUntil) {
        finishOrder(w, order, null);
        freedSomething = true;
        continue;
      }
      if (order.state === 'queued') continue;

      const actors = orderActors(w, order);
      if (!actors.length && awaitingStreetCrew(w, order)) continue;
      if (!actors.length) {
        recoverExportGoods(w, order, true);
        finishOrder(w, order, order.failReason ?? 'Nobody was left to carry out the order.');
        freedSomething = true;
        continue;
      }

      if (actors.length < (order.reportedCrewSize ?? order.opts.manpower)) {
        const message = `${ORDERS[order.type].name}: continuing with ${actors.length} of ${order.reportedCrewSize ?? order.opts.manpower} people; the others are unavailable.`;
        order.results.push(message);
        reportToGang(w, order.gangId, 'waiting', message, actors[0].pos, actors[0].id);
      }
      order.reportedCrewSize = actors.length;

      const def = ORDERS[order.type];
      if (order.exportDelivery) refreshExportCargo(w, order);
      if (order.exportDelivery && !goodsTotal(order.exportDelivery.goods)) {
        finishOrder(w, order, 'The export truck is no longer with the couriers.'); freedSomething = true; continue;
      }
      if (order.raidDelivery && order.state !== 'waiting') {
        for (const v of cargoVehicles(w, order.id)) if (!v.occupantIds.some(id => order.assignedIds.includes(id) && w.people[id]?.status === 'active' && (w.people[id].inVehicle || v.boarding))) {
          v.cargo!.purpose = 'return'; v.cargo!.orderId = null; v.orderId = null;
        }
        const loads = cargoVehicles(w, order.id), goods = emptyGoods();
        if (!loads.length) { finishOrder(w, order, 'The raid truck is no longer with the couriers.'); freedSomething = true; continue; }
        for (const v of loads) for (const k of Object.keys(goods) as (keyof typeof goods)[]) goods[k] += v.cargo!.goods[k];
        const warehouse = cargoWarehouse(w, order.gangId, actors[0].pos, goods);
        if (!warehouse) { finishOrder(w, order, 'No warehouse has room for the raided goods. The truck will wait for storage.'); freedSomething = true; continue; }
        if (warehouse.id !== order.raidDelivery.warehouseId) {
          order.raidDelivery.warehouseId = warehouse.id;
          order.state = 'travelling';
          reboardOrRouteActors(w, actors, buildingDoor(w, warehouse));
        }
      }

      if (order.businessHold && order.state !== 'waiting') {
        // The player forced Continue (crew leaves base now); any other state change just ends the hold.
        if (order.waitReleased && order.state === 'travelling') releaseBusinessHold(w, order, actors);
        else delete order.businessHold;
      }
      if (order.businessHold && !tickBusinessHold(w, order, actors, minutes)) continue;

      if (order.state === 'waiting') {
        for (const a of actors) a.dest = null;
        continue;
      }

      if (order.exportDelivery && !isExportTerminal(w.buildings[order.exportDelivery.terminalId])) {
        const terminal = nearestExportTerminal(w, actors[0].pos);
        if (!terminal) {
          finishOrder(w, order, 'Neither the docks nor the railroad terminal is open.');
          freedSomething = true;
          continue;
        }
        order.exportDelivery.terminalId = terminal.id;
        order.state = 'travelling';
        for (const a of actors) setDestination(w, a, buildingDoor(w, terminal));
        order.results.push(`Export delivery redirected to ${placeName(w, terminal)}.`);
      }

      if (order.state === 'travelling') {
        if (isProprietorOrder(order)) {
          const stop = selectOpenStop(w, order, actors[0]?.pos);
          if (!stop.ok) { startBusinessHold(w, order); continue; }
          if (stop.swapped) {
            const nextTp = targetPos(w, order);
            if (nextTp) reboardOrRouteActors(w, actors, nextTp);
          }
        }
        const isPersonDriveBy = order.type === 'driveBy' && order.targetPersonId != null;
        const quarry =
          (order.type === 'kill' || isPersonDriveBy) && order.targetPersonId != null
            ? w.people[order.targetPersonId]
            : null;
        if (quarry?.status === 'dead') {
          order.results.push(`${quarry.name} is dead.`);
          order.completedTargets++;
          finishOrder(w, order, null);
          freedSomething = true;
          continue;
        }
        if (isPersonDriveBy) {
          if (!quarry || ['jailed', 'kidnapped'].includes(quarry.status)) {
            finishOrder(w, order, 'The target is off the streets.');
            freedSomething = true;
            continue;
          }
          const honestNow = honestStreetDriveByTargetPos(w, order.gangId, quarry);
          const concealedDriveBy = isConcealedFromGang(w, order.gangId, quarry);
          const knownHq =
            concealedDriveBy && !order.checkedHqForTarget && quarry.gangId != null
              ? knownTargetGangHq(w, order.gangId, quarry.gangId)
              : null;
          if (honestNow) {
            order.targetPos = { x: honestNow.x, y: honestNow.y };
          } else if (knownHq) {
            const hqDoor = buildingDoor(w, knownHq);
            order.targetPos = { x: hqDoor.x, y: hqDoor.y };
            if (actors.some((a) => dist(a.pos, hqDoor) <= 22)) {
              order.checkedHqForTarget = true;
              delete order.driveByLurkUntil;
              order.hunting = true;
              order.huntStopIds = huntStops(w, order.gangId);
              order.cursor = 0;
              if (w.cityLayout?.original) startOriginalHunt(w, order, actors[0], quarry);
              reportToGang(
                w,
                order.gangId,
                'waiting',
                `Checked headquarters, but ${quarry.name} was nowhere in sight — searching the city.`,
                actors[0].pos,
                actors[0].id,
              );
              if (quarry.gangId != null && w.gangs[quarry.gangId]?.isPlayer) {
                reportToGang(
                  w,
                  quarry.gangId,
                  'combat',
                  `${w.gangs[order.gangId]?.name ?? 'A rival hit car'} prowled past headquarters looking for ${quarry.name} and came up empty!`,
                  hqDoor,
                  quarry.id,
                );
              }
            }
          } else if (!order.hunting && !order.driveByLurkUntil) {
            order.hunting = true;
            order.huntStopIds = huntStops(w, order.gangId);
            order.cursor = 0;
            if (w.cityLayout?.original) startOriginalHunt(w, order, actors[0], quarry);
          }
          if (!order.hunting && quarry.buildingId != null && !knownHq) {
            const nowMin = campaignMinute(w);
            order.driveByLurkUntil ??= nowMin + 60;
            if (nowMin >= order.driveByLurkUntil) {
              const msg = `${quarry.name} stayed indoors out of reach; the hit car broke off.`;
              order.results.push(msg);
              finishOrder(w, order, msg);
              freedSomething = true;
              continue;
            }
            const lurkAt = honestNow ?? order.targetPos ?? actors[0].pos;
            const lurkSorted = [...actors].sort(
              (a, b) =>
                Number(w.vehicleFleet?.[b.vehicleKey ?? '']?.driverId === b.id) -
                Number(w.vehicleFleet?.[a.vehicleKey ?? '']?.driverId === a.id),
            );
            for (const a of lurkSorted) {
              const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
              const boarding = !!car?.boarding;
              const asked = (a.inVehicle ? car?.destination : null) ?? a.dest;
              if (!boarding && (!a.dest || !asked || dist(asked, lurkAt) > 18)) {
                setDestination(w, a, lurkAt);
              } else if (boarding && !a.inVehicle && !a.dest && car) {
                if (dist(a.pos, car.pos) > 3) setDestination(w, a, car.pos);
                else afterTransportStep(w, a, true);
              }
              stepPerson(a, minutes, trafficContext(w));
            }
            continue;
          }
          if (quarry.buildingId == null) {
            delete order.driveByLurkUntil;
          }
        }
        if (!order.hunting && def.target === 'person' && !order.kidnapDelivery && order.targetPersonId != null) {
          const personTarget = w.people[order.targetPersonId];
          if (
            personTarget &&
            personTarget.gangId != null &&
            personTarget.gangId !== order.gangId &&
            isConcealedFromGang(w, order.gangId, personTarget) &&
            (order.checkedHqForTarget || !knownTargetGangHq(w, order.gangId, personTarget.gangId))
          ) {
            order.hunting = true;
            order.huntStopIds = huntStops(w, order.gangId);
            order.cursor = 0;
            if (w.cityLayout?.original) startOriginalHunt(w, order, actors[0], personTarget);
          }
        }
        const tp = targetPos(w, order);
        if (!tp) {
          finishOrder(w, order, 'The target could not be found.');
          freedSomething = true;
          continue;
        }
        const orderTeam = w.teams[order.teamId];
        if ((def.target === 'person' || isPersonDriveBy) && orderTeam && actors.every(a => !a.vehicleKey && !a.inVehicle) &&
            (isPersonDriveBy || actors.some(a => dist(a.pos, tp) > DRIVE_MIN_DISTANCE)) && transportPlan(w, orderTeam, actors, order.type).cars.length)
          allocateTransport(w, orderTeam, actors, tp, order.id, order.type);
        let arrived = 0;
        const targetBuilding = order.type === 'intimidate' ? w.buildings[order.targetBuildingIds[order.cursor]] : undefined;
        const homeVisit = !!targetBuilding && visitSite(w, order, targetBuilding) !== targetBuilding;
        const cargoDrop = Boolean(order.raidDelivery || order.exportDelivery);
        const reachDist = cargoDrop ? 6 : isPersonDriveBy ? 18 : def.target === 'person' ? 16 : 36;
        const steppingActors = [...actors].sort(
          (a, b) =>
            Number(w.vehicleFleet?.[b.vehicleKey ?? '']?.driverId === b.id) -
            Number(w.vehicleFleet?.[a.vehicleKey ?? '']?.driverId === a.id),
        );
        for (const a of steppingActors) {
          const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
          let boarding = !!car?.boarding;
          const asked = (a.inVehicle ? car?.destination : null) ?? (a.tramTrip ? a.tramTrip.finalDest : a.dest);
          if (!boarding && isPersonDriveBy && (!a.dest || !asked || dist(asked, tp) > 10)) setDestination(w, a, tp);
          else if (!boarding && def.target === 'person' && (!a.dest || !asked || dist(asked, tp) > 12)) replanPursuit(w, a, tp);
          else if (!boarding && !a.dest && !a.tramTrip && dist(a.pos, tp) > (a.inVehicle ? reachDist : 6)) setDestination(w, a, tp);
          else if (boarding && !a.inVehicle && !a.dest && car) {
            if (dist(a.pos, car.pos) > 3) walkToParkedVehicle(w, a, car);
            if (!a.dest) afterTransportStep(w, a, true);
            boarding = !!car.boarding;
          }
          let stepped = stepPerson(a, minutes, trafficContext(w));
          if (boarding && stepped && car && !a.inVehicle) {
            afterTransportStep(w, a, true);
            boarding = !!car.boarding;
            if (!boarding && a.inVehicle) stepped = false;
          }
          if (homeVisit && a.inVehicle && stepped && dist(a.pos, tp) > 6) {
            dismount(w, a);
            setDestination(w, a, tp);
            stepped = stepPerson(a, minutes, trafficContext(w));
          }
          if (a.tramTrip) {
            arriveAtTramPlatformIfClose(w, a);
            continue;
          }
          if (order.type === 'kill' && !order.hunting && order.targetPersonId != null) {
            const quarryOnFoot = w.people[order.targetPersonId];
            if (quarryOnFoot && onTheStreet(quarryOnFoot) && !a.inVehicle && loadout.has(a.id)) {
              shoutToHaltTarget(w, a, quarryOnFoot, attackProfile(loadout, a).spec.range);
              if (quarryOnFoot.dest != null && dist(a.pos, quarryOnFoot.pos) > 6) a.sprintLeg = true;
            }
          }
          if (!boarding && (stepped || (dist(a.pos, tp) <= (a.inVehicle ? reachDist : 6) && !a.dest))) arrived++;
        }
        if (order.kidnapDelivery) {
          const captive = w.people[order.kidnapDelivery.victimId];
          if (captive?.capturedBy === order.gangId && captive.captivity?.stage === 'transport') captive.pos = { ...actors[0].pos };
          else { finishOrder(w, order, 'The captive got away during transport.'); freedSomething = true; continue; }
        }
        if (order.hunting) {
          const target = order.targetPersonId != null ? w.people[order.targetPersonId] : null;
          if (target?.status === 'dead') {
            order.results.push(`${target.name} is dead.`);
            if (order.type === 'kill' || isPersonDriveBy) order.completedTargets++;
            finishOrder(w, order, order.type === 'kill' || isPersonDriveBy ? null : `${target.name} is dead.`);
            freedSomething = true;
            continue;
          }
          if (!target) {
            finishOrder(w, order, 'The target could not be found.');
            freedSomething = true;
            continue;
          }
          const sightRange = isPersonDriveBy ? 45 : HUNT_SIGHT;
          const spottedOutdoors =
            onTheStreet(target) &&
            !isConcealedFromGang(w, order.gangId, target) &&
            (!(isPersonDriveBy || target.layingLow) || target.buildingId == null) &&
            actors.some((a) => dist(a.pos, target.pos) <= sightRange);
          if (w.cityLayout?.original ? !!originalHuntFinds(w, rng, order, actors, target) : spottedOutdoors) {
            const gang = w.gangs[order.gangId];
            if (gang && !gang.knownPeople.includes(target.id)) gang.knownPeople.push(target.id);
            order.hunting = false;
            order.cursor = 0;
            if (isPersonDriveBy) order.targetPos = { x: target.pos.x, y: target.pos.y };
            delete order.huntTip; delete order.huntAsking; delete order.huntHallId; delete order.huntLeg;
            reportToGang(w, order.gangId, 'waiting', `${actors[0].name} has found ${target.name}.`, actors[0].pos, actors[0].id);
            for (const a of actors) setDestination(w, a, target.pos);
            continue;
          }
        }
        if (arrived === actors.length && order.hunting) {
          const target = w.people[order.targetPersonId!];
          const next = () => { order.cursor++; const at = huntPos(w, order); for (const a of actors) if (at) setDestination(w, a, at); };
          if (w.cityLayout?.original) {
            const news = originalHuntArrived(w, order, actors, target);
            if (news) reportToGang(w, order.gangId, 'waiting', news, actors[0].pos, actors[0].id);
            const at = huntPos(w, order);
            for (const a of actors) if (at) setDestination(w, a, at);
            continue;
          }
          if (order.huntTip) {
            if (isPersonDriveBy && target.buildingId != null && dist(actors[0].pos, target.pos) <= 45) {
              order.hunting = false;
              order.targetPos = { x: actors[0].pos.x, y: actors[0].pos.y };
              order.driveByLurkUntil = campaignMinute(w) + 60;
              delete order.huntTip;
              continue;
            }
            delete order.huntTip; next(); continue;
          }
          if (order.huntAsking === undefined && !isPersonDriveBy) {
            const stops = order.huntStopIds ?? [];
            const stop = w.buildings[stops[order.cursor % stops.length]];
            if (!stop || !peopleList(w).some(p => p.status === 'active' && p.role === 'hood' && p.gangId == null && p.buildingId === stop.id)) { next(); continue; }
          }
          order.huntAsking = (order.huntAsking ?? (isPersonDriveBy ? 5 : huntAskMinutes(actors))) - minutes;
          if (order.huntAsking > 0) continue;
          delete order.huntAsking;
          if (!isConcealedFromGang(w, order.gangId, target) && roll(rng, actors, ['intelligence', 'intimidation'], 0.35)) {
            const out = rng.range(0, (1 - huntSharpness(actors)) * HUNT_TIP_ERROR), angle = rng.range(0, Math.PI * 2);
            order.huntTip = { x: target.pos.x + Math.cos(angle) * out, y: target.pos.y + Math.sin(angle) * out };
            reportToGang(w, order.gangId, 'waiting', `${actors[0].name} heard where ${target.name} was seen.`, actors[0].pos, actors[0].id);
            for (const a of actors) setDestination(w, a, order.huntTip);
          } else next();
          continue;
        }
        if (arrived === actors.length) {
          if (def.target === 'person' && !order.kidnapDelivery && order.targetPersonId != null) {
            const personTarget = w.people[order.targetPersonId];
            if (personTarget && isConcealedFromGang(w, order.gangId, personTarget)) {
              order.checkedHqForTarget = true;
              order.hunting = true;
              order.huntStopIds = huntStops(w, order.gangId);
              order.cursor = 0;
              if (w.cityLayout?.original) startOriginalHunt(w, order, actors[0], personTarget);
              const nextStop = huntPos(w, order);
              for (const a of actors) if (nextStop) setDestination(w, a, nextStop);
              reportToGang(
                w,
                order.gangId,
                'waiting',
                `Checked headquarters, but ${personTarget.name} was not there — searching the city.`,
                actors[0].pos,
                actors[0].id,
              );
              if (personTarget.gangId != null && w.gangs[personTarget.gangId]?.isPlayer) {
                reportToGang(
                  w,
                  personTarget.gangId,
                  'combat',
                  `${w.gangs[order.gangId]?.name ?? 'A rival hit squad'} searched headquarters for ${personTarget.name} and came up empty!`,
                  actors[0].pos,
                  personTarget.id,
                );
              }
              continue;
            }
          }
        if (isProprietorOrder(order)) {
          // At the door but the proprietor is not in: wait for him to unlock if that is imminent,
          // otherwise (closing time passed mid-journey) go back to base and hold until morning.
          const doorSite = order.targetBuildingIds[order.cursor] != null ? w.buildings[order.targetBuildingIds[order.cursor]] : null;
          if (doorSite && doorSite.state === 'trading' && !isBusinessOpen(w, doorSite)) {
            if (minutesUntilBusinessOpens(w, doorSite) > OPENING_DEPARTURE_LEAD) startBusinessHold(w, order);
            continue;
          }
        }
          if (HIT_ORDERS.has(order.type) && stakeoutHolds(w, order)) continue;
          if (isPersonDriveBy && driveByPoliceHolds(w, order)) continue;
          if (!def.wholeWeek) for (const a of actors) if (!a.inVehicle && a.dest) clearDestination(a);
          if (!(def.target === 'person' && order.workLeft > 0)) order.workLeft = workForTarget(w, order, actors, loadout);
          if (order.opts.wait && !order.waitReleased) {
            order.waitResumeState = 'executing';
            order.state = 'waiting';
            reportToGang(w, order.gangId, 'waiting', `${actors[0].name} is in position and waiting for the word.`, actors[0].pos, actors[0].id);
          } else {
            order.state = 'executing';
            delete order.getawayToVehicle;
            delete order.fusePlanted;
            if (order.type === 'torch' || order.type === 'bomb') {
              const site = order.targetBuildingIds[order.cursor] != null ? w.buildings[order.targetBuildingIds[order.cursor]] : null;
              for (let i = 0; i < actors.length; i++) {
                const a = actors[i];
                const spot = site ? throwStandSpot(w, site, i, actors.length) : tp;
                if (a.inVehicle) stepOutToDoor(w, a, spot);
                else if (site && dist(a.pos, spot) > 1.8) setDestination(w, a, spot);
                if (dist(a.pos, spot) > 1.8) a.sprintLeg = true;
              }
            } else if (INDOOR_ORDERS.has(order.type) && !order.raidDelivery) {
              const site = order.targetBuildingIds[order.cursor] != null ? w.buildings[order.targetBuildingIds[order.cursor]] : null;
              const door = site ? buildingDoor(w, site) : tp;
              for (const a of actors) if (a.inVehicle) stepOutToDoor(w, a, door);
            }
            if (order.type === 'raid') {
              const raidSite = w.buildings[order.targetBuildingIds[order.cursor]];
              if (raidSite && raidSite.ownerGangId != null && raidSite.ownerGangId !== order.gangId && w.gangs[raidSite.ownerGangId]?.isPlayer) {
                const heldTarget = peopleList(w).find(
                  (p) =>
                    p.status === 'kidnapped' &&
                    p.capturedBy === raidSite.ownerGangId &&
                    p.captivity?.stage === 'held' &&
                    p.captivity.officeId === raidSite.id &&
                    p.captivity.rescueAlertOrderId !== order.id,
                );
                if (heldTarget?.captivity) {
                  heldTarget.captivity.rescueAlertOrderId = order.id;
                  reportToGang(
                    w,
                    raidSite.ownerGangId,
                    'combat',
                    `${w.gangs[order.gangId]?.name ?? 'A rival crew'} is raiding ${placeName(w, raidSite)} to rescue ${heldTarget.name}!`,
                    w.lots[raidSite.lotId].center,
                    actors[0].id,
                    'gunshot',
                    raidSite.id,
                    'buildingAttack',
                    raidSite.blockId,
                  );
                }
              }
            }
          }
        }
        continue;
      }

      if (order.state === 'executing') {
        if (def.wholeWeek) {
          if (order.workedMinutes != null) order.workedMinutes = Math.min(weekDuration(w), order.workedMinutes + minutes);
          tickStandingOrder(w, rng, order, actors, minutes, loadout);
          continue;
        }
        if (order.getawayToVehicle) {
          let allNearVehicle = true;
          for (const a of actors) {
            const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
            if (!car || !car.boarding || a.inVehicle) continue;
            if (dist(a.pos, car.pos) > 7.5) {
              allNearVehicle = false;
              a.sprintLeg = true;
              if (!a.dest) walkToParkedVehicle(w, a, car);
              stepPerson(a, minutes, trafficContext(w));
              if (dist(a.pos, car.pos) <= 7.5) {
                clearDestination(a);
              }
            }
          }
          const stillRunning = actors.some((a) => {
            const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
            return !!car && car.boarding && !a.inVehicle && dist(a.pos, car.pos) > 7.5;
          });
          if (!allNearVehicle && stillRunning) continue;
          delete order.getawayToVehicle;
          if (order.fusePlanted) {
            delete order.fusePlanted;
            const missed = resolveTarget(
              w,
              rng,
              team,
              order,
              actors,
              loadout,
              order.type === 'bomb' ? true : undefined,
              true,
            );
            const resolvedState = order.state as Order['state'];
            if (resolvedState === 'travelling') continue;
            if (resolvedState !== 'failed' && !order.targetPaid && !missed) order.completedTargets++;
            delete order.targetPaid;
            if (missed) order.lastMiss = missed;
            order.cursor++;
            const more = def.target === 'area' && order.cursor < order.targetBuildingIds.length;
            if (more && order.state === 'executing') {
              if (pullBackWarrantedActorsBeforeNextStop(w, order)) {
                freedSomething = true;
                continue;
              }
              const nextActors = orderActors(w, order);
              if (isProprietorOrder(order)) selectOpenStop(w, order, nextActors[0]?.pos);
              order.state = 'travelling';
              const tp = targetPos(w, order);
              if (tp) reboardOrRouteActors(w, nextActors, tp);
              continue;
            }
          }
          if (order.state === 'executing') {
            finishOrder(w, order, order.completedTargets > 0 ? null : orderFailureReason(w, order));
          }
          freedSomething = true;
          continue;
        }
        let workingActors = actors.length;
        if (order.type === 'torch' || order.type === 'bomb') {
          const site = order.targetBuildingIds[order.cursor] != null ? w.buildings[order.targetBuildingIds[order.cursor]] : null;
          if (site && site.state !== 'destroyed' && order.workLeft > 0) {
            const door = buildingDoor(w, site);
            workingActors = 0;
            for (let i = 0; i < actors.length; i++) {
              const a = actors[i];
              const spot = throwStandSpot(w, site, i, actors.length);
              if (a.inVehicle) {
                stepOutToDoor(w, a, spot);
                if (dist(a.pos, spot) > 1.8) a.sprintLeg = true;
              }
              if (dist(a.pos, spot) > 1.8) {
                if (!a.dest && !a.tramTrip) {
                  setDestination(w, a, spot);
                  a.sprintLeg = true;
                }
                stepPerson(a, minutes, trafficContext(w));
                if (a.tramTrip) arriveAtTramPlatformIfClose(w, a);
              }
              if (dist(a.pos, spot) <= 1.8) {
                a.pos = { ...spot };
                delete a.sprintLeg;
                if (a.dest) clearDestination(a);
              }
              if (!a.inVehicle && dist(a.pos, door) <= 5.5) {
                workingActors++;
              }
            }
          } else {
            const toward = site ? w.lots[site.lotId].center : actors[0].pos;
            for (const a of actors) if (a.inVehicle) stepOut(w, a, toward);
          }
        } else if (INDOOR_ORDERS.has(order.type) && !order.raidDelivery) {
          const site = order.targetBuildingIds[order.cursor] != null ? w.buildings[order.targetBuildingIds[order.cursor]] : null;
          if (site && site.state !== 'destroyed' && order.workLeft > 0) {
            const door = buildingDoor(w, site);
            workingActors = 0;
            for (const a of actors) {
              if (a.inVehicle) stepOutToDoor(w, a, door);
              if (dist(a.pos, door) > 2.5) {
                if (!a.dest && !a.tramTrip) setDestination(w, a, door);
                stepPerson(a, minutes, trafficContext(w));
                if (a.tramTrip) arriveAtTramPlatformIfClose(w, a);
              }
              if (dist(a.pos, door) <= 2.5) {
                a.pos = { ...door };
                if (a.dest) clearDestination(a);
              }
              if (!a.inVehicle && dist(a.pos, door) <= 6.5) {
                workingActors++;
              }
            }
          }
        }
        if (order.type === 'driveBy' && order.targetPersonId != null) {
          const victim = w.people[order.targetPersonId];
          if (victim && victim.buildingId != null) {
            order.state = 'travelling';
            order.driveByLurkUntil ??= campaignMinute(w) + 60;
            continue;
          }
          if (victim && onTheStreet(victim) && dist(actors[0].pos, victim.pos) > 20) {
            order.state = 'travelling';
            order.targetPos = { x: victim.pos.x, y: victim.pos.y };
            for (const a of actors) setDestination(w, a, victim.pos);
            continue;
          }
        } else if (def.target === 'person') {
          const siteBuilding =
            order.targetBuildingIds[order.cursor] != null
              ? w.buildings[order.targetBuildingIds[order.cursor]]
              : null;
          const victim =
            order.targetPersonId != null
              ? w.people[order.targetPersonId]
              : order.type === 'bribe' && siteBuilding?.ownerPersonId != null
                ? w.people[siteBuilding.ownerPersonId]
                : null;
          if (victim && onTheStreet(victim)) {
            if (order.type === 'kill') {
              for (const a of actors) {
                if (!a.inVehicle && loadout.has(a.id)) {
                  shoutToHaltTarget(w, a, victim, attackProfile(loadout, a).spec.range);
                }
              }
            }
            if (victim.dest && dist(actors[0].pos, victim.pos) > 20) {
              order.state = 'travelling';
              for (const a of actors) {
                if (!a.inVehicle && (order.type === 'kill' || order.type === 'assault')) a.sprintLeg = true;
                replanPursuit(w, a, victim.pos);
              }
              continue;
            }
            if (victim.dest && dist(actors[0].pos, victim.pos) > 4.5) {
              for (const a of actors) {
                if (a.inVehicle) continue;
                if (order.type === 'kill' || order.type === 'assault') a.sprintLeg = true;
                replanPursuit(w, a, victim.pos);
                stepPerson(a, minutes, trafficContext(w));
              }
            } else {
              for (const a of actors) delete a.sprintLeg;
            }
          }
        }
        order.workLeft -= workingActors * minutes;
        if (workingActors > 0 && order.workLeft <= 0) {
          const siteAtDoor =
            order.targetBuildingIds[order.cursor] != null ? w.buildings[order.targetBuildingIds[order.cursor]] : null;
          const getawayNeededAtDoor =
            (order.type === 'bomb' || order.type === 'torch') &&
            !!siteAtDoor &&
            siteAtDoor.state !== 'destroyed' &&
            actors.some((a) => {
              const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
              return !!car && car.boarding && !a.inVehicle && dist(a.pos, car.pos) > 7.5;
            });
          let forcedEarlyBombFailure = false;
          if (getawayNeededAtDoor && siteAtDoor) {
            const gang = w.gangs[order.gangId];
            if (order.type === 'bomb') {
              const hasExplosives = (team.weapons.explosives ?? 0) > 0 || ((gang?.weapons.explosives ?? 0) > 0);
              if (hasExplosives) {
                const plantOk = rng.chance(
                  orderChance(actors, 'bomb', loadout, 0.14 + standingGuards(w, siteAtDoor) * 0.08),
                );
                if (plantOk) {
                  presentThrow(w, actors[0], w.lots[siteAtDoor.lotId].center, 'bomb');
                  order.fusePlanted = true;
                  order.getawayToVehicle = true;
                  for (const a of actors) {
                    const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
                    if (car && car.boarding && !a.inVehicle) {
                      delete car.boardAfter;
                      a.sprintLeg = true;
                      walkToParkedVehicle(w, a, car);
                    }
                  }
                  continue;
                }
                forcedEarlyBombFailure = true;
              }
            } else if (order.type === 'torch') {
              presentThrow(w, actors[0], w.lots[siteAtDoor.lotId].center, 'molotov');
              order.fusePlanted = true;
              order.getawayToVehicle = true;
              for (const a of actors) {
                const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
                if (car && car.boarding && !a.inVehicle) {
                  delete car.boardAfter;
                  a.sprintLeg = true;
                  walkToParkedVehicle(w, a, car);
                }
              }
              continue;
            }
          }

          const missed = resolveTarget(
            w,
            rng,
            team,
            order,
            actors,
            loadout,
            forcedEarlyBombFailure ? false : undefined,
          );
          const resolvedState = order.state as Order['state'];
          if (resolvedState === 'travelling') continue;
          if (resolvedState !== 'failed' && !order.targetPaid && !missed) order.completedTargets++;
          delete order.targetPaid;
          if (missed) order.lastMiss = missed;
          order.cursor++;
          const more = def.target === 'area' && order.cursor < order.targetBuildingIds.length;
          if (more && order.state === 'executing') {
            if (pullBackWarrantedActorsBeforeNextStop(w, order)) {
              freedSomething = true;
              continue;
            }
            const nextActors = orderActors(w, order);
            if (isProprietorOrder(order)) selectOpenStop(w, order, nextActors[0]?.pos);
            order.state = 'travelling';
            const tp = targetPos(w, order);
            if (tp) {
              if (order.type === 'bomb' || order.type === 'torch') {
                for (const a of nextActors) a.sprintLeg = true;
              }
              reboardOrRouteActors(w, nextActors, tp);
            }
          } else if (order.state === 'executing') {
            const remainingActors = orderActors(w, order);
            const needsVehicleGetaway =
              (order.type === 'bomb' || order.type === 'torch') &&
              remainingActors.some((a) => {
                const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
                return !!car && car.boarding && !a.inVehicle && dist(a.pos, car.pos) > 7.5;
              });
            if (needsVehicleGetaway) {
              order.getawayToVehicle = true;
              for (const a of remainingActors) {
                const car = a.vehicleKey ? w.vehicleFleet?.[a.vehicleKey] : undefined;
                if (car && car.boarding && !a.inVehicle) {
                  delete car.boardAfter;
                  a.sprintLeg = true;
                  walkToParkedVehicle(w, a, car);
                }
              }
            } else {
              finishOrder(w, order, order.completedTargets > 0 ? null : orderFailureReason(w, order));
              freedSomething = true;
            }
          } else {
            freedSomething = true;
          }
        }
      }
    }

    if (w.targetRace) return;
    if (freedSomething || team.orderIds.some(id => w.orders[id]?.state === 'queued')) {
      for (const oid of team.orderIds) {
        const order = w.orders[oid];
        if (order && order.state === 'queued') assignOrder(w, team, order);
      }
    }
  }
}

