import { notifyAiIncident } from '../ai';
import { evaluateHonestAttribution, hasActiveTruce } from '../ai/diplomacyWarfare';
import { recordObservedRivalDelivery, recordTruckHijacked } from '../ai/memory';
import { validAmbushTarget } from '../ambush';
import { canCarryBulkCargo, emptyGoods, goodsTotal, routeCargoReturn } from '../cargo';
import { blockPavement } from '../cityLayout';
import { VEHICLES } from '../constants';
import { buildingList } from '../entityLists';
import { recordCrime, shiftLocalOpinion } from '../events';
import { divertHijackedDelivery } from '../goodsDelivery';
import { goodsRoom, isStorageSite } from '../goodsStorage';
import { clearDestination, setDestination, stepPerson } from '../movement';
import type { Rng } from '../rng';
import { trafficContext } from '../traffic';
import { arriveAtTramPlatformIfClose } from '../tramCommute';
import { dismount, orderVehicles } from '../transport';
import type { Building, Order, Person, WorldState } from '../types';
import { attackProfile, type Loadout } from '../weapons';
import { buildingDoor, dist, placeName } from '../world';
import { standingBlocks } from './orderPlanning';
import { finishOrder, reportToGang } from './teamLifecycle';
import { roll, targetPos } from './orderDispatch';

/** An ambush has fulfilled its order once its crew kills a rival at the post. */
export function completeAmbush(w: WorldState, actor: Person, victim: Person): void {
  const order = actor.orderId == null ? null : w.orders[actor.orderId];
  if (order?.type !== 'ambush' || order.state !== 'executing') return;
  order.completedTargets++;
  order.results.push(`Ambushed ${victim.name}. The crew is returning to headquarters.`);
  finishOrder(w, order, null);
}

export function standingGuards(w: WorldState, b: Building): number {
  let n = b.guardIds.includes(-1) ? 1 : 0;
  for (const id of b.guardIds) if (id !== -1 && w.people[id]?.status === 'active') n++;
  return n;
}

export function tickStandingOrder(
  w: WorldState,
  rng: Rng,
  order: Order,
  actors: Person[],
  minutes: number,
  loadout: Loadout,
): void {
  switch (order.type) {
    case 'patrol':
    case 'ambush': {
      if (order.type === 'ambush' && order.ambushTargetId != null) {
        const target = w.people[order.ambushTargetId];
        if (target?.status === 'dead') {
          order.completedTargets++;
          order.results.push(`${target.name} is dead. The ambush crew is returning to headquarters.`);
          finishOrder(w, order, null);
          return;
        }
        if (validAmbushTarget(w, order, target)) {
          for (const a of actors) {
            if (dist(a.pos, target.pos) <= attackProfile(loadout, a).spec.range) clearDestination(a);
            else {
              if (!a.dest) setDestination(w, a, target.pos);
              stepPerson(a, minutes, trafficContext(w));
            }
          }
          return;
        }
        delete order.ambushTargetId;
        for (const a of actors) clearDestination(a);
      }
      for (const a of actors) {
        if (!a.dest) {
          order.cursor++;
          const tp = targetPos(w, order);
          if (tp) {
            const blocks = standingBlocks(w, order);
            const block = w.blocks[blocks[order.cursor % Math.max(1, blocks.length)]];
            setDestination(w, a, w.cityLayout && block ? blockPavement(block, rng.int(0, 100000)) :
              { x: tp.x + rng.range(-14, 14), y: tp.y + rng.range(-14, 14) });
          }
        } else {
          stepPerson(a, minutes, trafficContext(w));
        }
      }
      if (order.type === 'patrol' && rng.chance(0.004 * minutes)) {
        for (const blockId of standingBlocks(w, order)) {
          const blk = w.blocks[blockId];
          if (!blk) continue;
          blk.crimeHeat = Math.max(0, blk.crimeHeat - 0.6);
          shiftLocalOpinion(w, blk.center, 40, order.gangId, 0.5);
        }
      }
      break;
    }
    case 'guardBusiness': {
      const bId = order.targetBuildingIds[0];
      const b = bId != null ? w.buildings[bId] : null;
      if (!b || b.state === 'destroyed' || b.ownerGangId !== order.gangId) {
        finishOrder(w, order, 'The site is gone.');
        return;
      }
      const door = buildingDoor(w, b);
      for (const a of actors) {
        if (a.inVehicle) { dismount(w, a); clearDestination(a); }
        if (dist(a.pos, door) > 5) {
          if (!a.dest && !a.tramTrip) setDestination(w, a, door);
          stepPerson(a, minutes, trafficContext(w));
          if (a.tramTrip) arriveAtTramPlatformIfClose(w, a);
        } else if (!b.guardIds.includes(a.id)) {
          b.guardIds.push(a.id);
        }
        if (b.guardIds.includes(a.id) && b.hidesId != null) {
          const hidden = w.buildings[b.hidesId];
          if (hidden && !hidden.guardIds.includes(a.id)) hidden.guardIds.push(a.id);
        }
      }
      break;
    }
    case 'goTo': {
      for (const a of actors) {
        if (a.dest) stepPerson(a, minutes, trafficContext(w));
        if (a.tramTrip) arriveAtTramPlatformIfClose(w, a);
      }
      break;
    }
    case 'hijack': {
      const point = order.targetPos;
      if (!point) { finishOrder(w, order, 'Choose a roadside position.'); return; }
      for (const a of actors) {
        if (a.inVehicle) { dismount(w, a); clearDestination(a); }
        if (dist(a.pos, point) > 8) {
          if (!a.dest) setDestination(w, a, point);
          stepPerson(a, minutes, trafficContext(w));
        }
      }
      if (actors.every(a => dist(a.pos, point) > 12)) break;
      const delivery = Object.values(w.goodsDeliveries ?? {}).filter(d => d.gangId !== order.gangId &&
        !hasActiveTruce(w, order.gangId, d.gangId) &&
        !d.returning && d.amount > 0 && dist(d.pos, point) <= 20 && w.gangs[d.gangId] &&
        !w.gangs[d.gangId].eliminated).sort((a, b) => dist(a.pos, point) - dist(b.pos, point))[0];
      if (!delivery) {
        const rivalFleetCargo = Object.values(w.vehicleFleet ?? {})
          .filter(
            (v) =>
              v.gangId !== order.gangId &&
              canCarryBulkCargo(v.kind) &&
              !!v.cargo &&
              goodsTotal(v.cargo.goods) > 0 &&
              !hasActiveTruce(w, order.gangId, v.gangId) &&
              dist(v.pos, point) <= 20 &&
              !!w.gangs[v.gangId] &&
              !w.gangs[v.gangId].eliminated,
          )
          .sort((a, b) => dist(a.pos, point) - dist(b.pos, point))[0];
        if (!rivalFleetCargo?.cargo) break;
        const primaryKind = (['counterfeit', 'stolen', 'liquor'] as const).find(
          (k) => rivalFleetCargo.cargo!.goods[k] > 0,
        );
        if (!primaryKind) break;
        const fleetStores = buildingList(w)
          .filter(
            (b) =>
              b.ownerGangId === order.gangId &&
              b.state === 'trading' &&
              isStorageSite(b) &&
              goodsRoom(b, primaryKind) > 0,
          )
          .sort((a, b) => dist(buildingDoor(w, a), point) - dist(buildingDoor(w, b), point));
        if (!fleetStores.length) break;
        const lead = actors[0];
        const victimGang = w.gangs[rivalFleetCargo.gangId];
        const carrierLabel = rivalFleetCargo.kind === 'panelVan' ? 'panel van' : 'truck';
        recordObservedRivalDelivery(w, order.gangId, victimGang.id);
        const hijackAttributed = evaluateHonestAttribution(w, victimGang, order.gangId, rivalFleetCargo.pos, lead.id).attributed;
        const crime = recordCrime(w, rng, {
          gangId: order.gangId,
          perpetratorId: lead.id,
          type: 'hijack',
          pos: rivalFleetCargo.pos,
          buildingId: rivalFleetCargo.cargo.sourceId,
          isPublic: true,
        });
        notifyAiIncident(
          w,
          {
            victimGangId: victimGang.id,
            kind: 'hijack',
            pos: rivalFleetCargo.pos,
            buildingId: rivalFleetCargo.cargo.sourceId,
            attackerGangId: order.gangId,
            attackerPersonId: lead.id,
          },
          rng,
        );
        const success = roll(rng, actors, ['firearms', 'driving', 'stealth'], 0.4);
        if (!success) {
          if (hijackAttributed) recordObservedRivalDelivery(w, victimGang.id, order.gangId);
          order.results.push(`The driver of ${victimGang.name}'s ${carrierLabel} escaped the hijack.`);
          if (!crime.reported) {
            crime.reported = true;
            w.gangs[order.gangId].evidence = Math.min(100, w.gangs[order.gangId].evidence + 3);
          }
          reportToGang(w, order.gangId, 'failed', `The driver of ${victimGang.name}'s ${carrierLabel} escaped your hijack attempt.`, rivalFleetCargo.pos, lead.id, undefined, rivalFleetCargo.cargo.sourceId, 'hijack');
          reportToGang(w, victimGang.id, 'combat', `One of your freight ${carrierLabel}s escaped a hijack attempt.`, rivalFleetCargo.pos, null, undefined, rivalFleetCargo.cargo.sourceId, 'hijack');
          finishOrder(w, order, 'The hijack failed and the driver reported it.');
          return;
        }
        const ownCarrier = orderVehicles(w, actors).find((cv) => canCarryBulkCargo(cv.kind) && !cv.cargo);
        let maxHaul = ownCarrier ? VEHICLES[ownCarrier.kind].cargo : VEHICLES[rivalFleetCargo.kind].cargo;
        const seized = emptyGoods();
        for (const k of ['counterfeit', 'stolen', 'liquor'] as const) {
          const take = Math.min(rivalFleetCargo.cargo.goods[k], goodsRoom(fleetStores[0], k), maxHaul);
          if (take <= 0) continue;
          seized[k] = take;
          rivalFleetCargo.cargo.goods[k] -= take;
          maxHaul -= take;
        }
        const seizedCount = goodsTotal(seized);
        if (seizedCount <= 0) break;
        const sourceId = rivalFleetCargo.cargo.sourceId;
        if (goodsTotal(rivalFleetCargo.cargo.goods) <= 0) delete rivalFleetCargo.cargo;
        if (ownCarrier) {
          ownCarrier.cargo = {
            goods: seized,
            sourceId,
            orderId: null,
            purpose: 'return',
            destinationId: fleetStores[0].id,
          };
          routeCargoReturn(w, ownCarrier);
        } else {
          for (const k of ['counterfeit', 'stolen', 'liquor'] as const) {
            fleetStores[0].stock[k] += seized[k];
          }
        }
        recordTruckHijacked(w, victimGang.id, hijackAttributed ? order.gangId : null);
        order.completedTargets++;
        order.results.push(`Seized ${seizedCount} cases of ${primaryKind} from ${victimGang.name}'s ${carrierLabel} for ${placeName(w, fleetStores[0])}.`);
        reportToGang(w, order.gangId, 'combat', `Your crew hijacked ${victimGang.name}'s ${carrierLabel} carrying ${seizedCount} cases of ${primaryKind}.`, rivalFleetCargo.pos, lead.id, undefined, fleetStores[0].id, 'hijack');
        reportToGang(w, victimGang.id, 'failed', `A freight ${carrierLabel} carrying ${seizedCount} cases of ${primaryKind} was hijacked.`, rivalFleetCargo.pos, null, undefined, sourceId, 'hijack');
        finishOrder(w, order, null);
        break;
      }
      const stores = buildingList(w).filter(b => b.ownerGangId === order.gangId && b.state === 'trading' &&
        isStorageSite(b) && goodsRoom(b, delivery.kind) >= delivery.amount &&
        (!delivery.manifestKind || goodsRoom(b, delivery.manifestKind) >= (delivery.manifestCases ?? 0)));
      stores.sort((a, b) => dist(buildingDoor(w, a), point) - dist(buildingDoor(w, b), point));
      if (!stores.length) break;
      const lead = actors[0], victimGang = w.gangs[delivery.gangId];
      recordObservedRivalDelivery(w, order.gangId, victimGang.id);
      const hijackAttributed = evaluateHonestAttribution(w, victimGang, order.gangId, delivery.pos, lead.id).attributed;
      const crime = recordCrime(w, rng, { gangId: order.gangId, perpetratorId: lead.id,
        type: 'hijack', pos: delivery.pos, buildingId: delivery.sourceId, isPublic: true });
      notifyAiIncident(w, {
        victimGangId: victimGang.id,
        kind: 'hijack',
        pos: delivery.pos,
        buildingId: delivery.sourceId,
        attackerGangId: order.gangId,
        attackerPersonId: lead.id,
      }, rng);
      const success = roll(rng, actors, ['firearms', 'driving', 'stealth'], .4);
      if (!success) {
        if (hijackAttributed) recordObservedRivalDelivery(w, victimGang.id, order.gangId);
        order.results.push(`The driver of ${victimGang.name}'s truck escaped the hijack.`);
        if (!crime.reported) { crime.reported = true; w.gangs[order.gangId].evidence = Math.min(100, w.gangs[order.gangId].evidence + 3); }
        reportToGang(w, order.gangId, 'failed', `The driver of ${victimGang.name}'s truck escaped your hijack attempt.`, delivery.pos, lead.id, undefined, delivery.sourceId, 'hijack');
        reportToGang(w, victimGang.id, 'combat', `One of your freight trucks escaped a hijack attempt.`, delivery.pos, null, undefined, delivery.sourceId, 'hijack');
        finishOrder(w, order, 'The hijack failed and the driver reported it.');
        return;
      }
      recordTruckHijacked(w, victimGang.id, hijackAttributed ? order.gangId : null);
      divertHijackedDelivery(w, delivery, order.gangId, stores[0]);
      order.completedTargets++;
      order.results.push(`Seized ${delivery.amount} cases of ${delivery.kind} from ${victimGang.name}; the truck is bound for ${placeName(w, stores[0])}.`);
      reportToGang(w, order.gangId, 'combat', `Your crew hijacked ${victimGang.name}'s truck carrying ${delivery.amount} cases of ${delivery.kind}.`, delivery.pos, lead.id, undefined, stores[0].id, 'hijack');
      reportToGang(w, victimGang.id, 'failed', `A freight truck carrying ${delivery.amount} cases of ${delivery.kind} was hijacked.`, delivery.pos, null, undefined, delivery.sourceId, 'hijack');
      finishOrder(w, order, null);
      break;
    }
    default:
      break;
  }
}

