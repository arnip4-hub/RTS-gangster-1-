import { notifyAiIncident } from '../ai';
import { breakTruceIfActive, evaluateHonestAttribution, recordAttributedKidnapping } from '../ai/diplomacyWarfare';
import { issueAiRansomDemand } from '../ai/hostageWarfare';
import { checkPostRansomBetrayal, recordBossTrauma, recordPremisesAttacked } from '../ai/memory';
import { INCIDENT_HOSTILITY, provoke } from '../aiStance';
import { BLAST_DAMAGE, blastFear, opinionShift, shiftAttitude } from '../attitudes';
import { respondToBureauViolence } from '../bureauViolence';
import { campaignMinute } from '../calendar';
import { freeCaptive, ransomQuote } from '../captivity';
import { canCarryBulkCargo, cargoVehicles, cargoWarehouse, emptyGoods, loadCargo, unloadCargo } from '../cargo';
import { VEHICLES } from '../constants';
import { peopleList } from '../entityLists';
import { addNews, recordCrime, shiftLocalOpinion } from '../events';
import { receiveOrderCash } from '../finances';
import { breakWildcatStrikeByForce, breakWildcatStrikeNearPerson } from '../laborUnions';
import { handleJurorViolenceBlowback } from '../rtsCourts';
import { clearDestination, setDestination } from '../movement';
import { kidnappableBy } from '../officialFamilies';
import { rememberPersonalEvent } from '../personalHistory';
import { presentAttack, presentBuildingEffect, presentThrow, THROW_TIMING } from '../presentationEvents';
import { startBuildingEmergency } from '../systems/buildingEmergency';
import { observeTargetRace } from '../targetRace';
import { dismount, isProtectedByArmoredLimo, orderVehicles, reboardOrRouteActors, resolveArmoredLimoHit, stepOut } from '../transport';
import type { Person } from '../types';
import { isFortifiedLawBuilding, policeWithin } from '../hitTactics';
import { buildingDoor, buildingsOfBlock, dist, placeName, typeOf } from '../world';
import { burnBuilding, damageBuilding, destroyBuilding, finishOrder, isIndestructibleCivicLandmark, killPerson, knockDown, nearestOffice, reportToGang } from './teamLifecycle';
import { actorSkill, blastAtVictim, onTheStreet, orderChance, orderCrewSkill, type OrderResolutionContext } from './orderDispatch';
import { standingGuards } from './standingOrderTick';

export function resolveCombatOrderTarget(ctx: OrderResolutionContext): string | null | void {
  const { w, rng, team, gang, order, actors, lead, building, victim, here, loadout, preRolledSuccess, skipThrowCue, say, miss } = ctx;
  switch (order.type) {
    case 'raid': {
      if (order.raidDelivery) {
        const warehouse = w.buildings[order.raidDelivery.warehouseId];
        for (const v of cargoVehicles(w, order.id)) if (warehouse) unloadCargo(w, v, warehouse);
        if (cargoVehicles(w, order.id).length) { order.state = 'travelling'; return; }
        delete order.raidDelivery; say('The raided goods reached the warehouse.'); break;
      }
      if (!building) return;
      if (building.state === 'destroyed') return finishOrder(w, order, 'The site is gone.');
      const knownCaptive = peopleList(w).find(p => p.gangId === gang.id && p.status === 'kidnapped' &&
        p.captivity?.stage === 'held' && p.captivity.officeId === building.id && (building.knowledge[gang.id] ?? 0) >= 3);
      if (building.state !== 'trading' && !knownCaptive) return finishOrder(w, order, `${placeName(w, building)} is shut; there was nothing worth taking.`);
      const defGangId = building.ownerGangId ?? building.protection?.gangId ?? null;
      const t = typeOf(building);
      const blk = w.blocks[building.blockId];
      const guards = standingGuards(w, building);
      const odds = orderChance(actors, 'raid', loadout, 0.28 + guards * 0.12);
      const success = rng.chance(odds);
      recordCrime(w, rng, {
        gangId: gang.id,
        perpetratorId: lead.id,
        type: 'raid',
        pos: here,
        buildingId: building.id,
      });
      if (defGangId != null && defGangId !== gang.id) {
        const defGang = w.gangs[defGangId];
        const attributed = !!defGang && evaluateHonestAttribution(w, defGang, gang.id, here, lead.id).attributed;
        if (attributed) {
          breakTruceIfActive(w, gang.id, defGangId);
        }
        if (success) {
          recordPremisesAttacked(w, defGangId, attributed ? gang.id : null, 18);
        }
        notifyAiIncident(w, {
          victimGangId: defGangId,
          kind: 'buildingAttack',
          pos: here,
          buildingId: building.id,
          attackerGangId: gang.id,
          attackerPersonId: lead.id,
        }, rng);
      }
      if (success) {
        if (defGangId != null && defGangId !== gang.id) {
          reportToGang(w, defGangId, 'combat', `${placeName(w, building)} was raided by ${gang.name}!`, here, lead.id, undefined, building.id, 'buildingAttack', building.blockId);
        }
        const captive = knownCaptive;
        if (captive) {
          const rescueMsg = `Rescued ${captive.name} from ${placeName(w, building)}.`;
          freeCaptive(w, captive, `${captive.name} was rescued from ${placeName(w, building)}.`);
          say(rescueMsg);
          reportToGang(w, gang.id, 'waiting', rescueMsg, here, captive.id, undefined, building.id);
          order.completedTargets++; order.targetPaid = true;
          break;
        }
        const haul = Math.round(((t?.profit ?? 200) * 1.6 + blk.landValue * 12) * rng.range(0.6, 1.5));
        receiveOrderCash(w, gang, order, 'other', haul);
        const haulMsg = `Raided ${placeName(w, building)} for $${haul.toLocaleString('en-US')}.`;
        say(haulMsg);
        order.completedTargets++;
        order.targetPaid = true;

        let loadedGoodsMsg: string | null = null;
        const freeCarriers = orderVehicles(w, actors).filter(v => canCarryBulkCargo(v.kind) && !v.cargo);
        if (freeCarriers.length > 0 && t?.stores?.length) {
          const kind = rng.pick(t.stores);
          const desired = rng.int(10, 40);
          const tracked = building.typeId === 'warehouse' || building.cls === 'illegal' || building.stock[kind] > 0;
          const carrierCapacity = freeCarriers.reduce((sum, v) => sum + VEHICLES[v.kind].cargo, 0);
          const amount = Math.min(desired, tracked ? building.stock[kind] : desired, carrierCapacity);
          const goods = { ...emptyGoods(), [kind]: amount };
          const store = cargoWarehouse(w, gang.id, lead.pos, goods);
          if (store && amount > 0) {
            loadCargo(w, order, actors, building, goods, 'raid');
            if (tracked) building.stock[kind] -= amount;
            order.raidDelivery = { warehouseId: store.id }; order.state = 'travelling';
            reboardOrRouteActors(w, actors, buildingDoor(w, store));
            loadedGoodsMsg = `Loaded ${amount} cases of ${kind}; delivering to ${placeName(w, store)}.`;
            say(loadedGoodsMsg);
          }
        }
        reportToGang(
          w,
          gang.id,
          'waiting',
          loadedGoodsMsg ? `${haulMsg} ${loadedGoodsMsg}` : haulMsg,
          here,
          lead.id,
          undefined,
          building.id,
        );
        if (rng.chance(0.4) && !building.guardIds.includes(-1)) {
          building.guardIds.push(-1);
        }
      } else {
        const stars = orderCrewSkill(actors, 'raid', loadout), armed = actors.some(p => loadout.has(p.id));
        const why = guards > 0
          ? `The place was guarded (${guards} on the door${building.guardIds.includes(-1) ? ', the police among them' : ''})`
          : stars < 3 ? armed ? `The crew is short on firearms skill (${stars.toFixed(1)} stars between them)`
            : `The crew went in without guns and is short on fists (${stars.toFixed(1)} stars between them)`
          : 'The luck ran against them';
        return finishOrder(w, order, `The raid on ${placeName(w, building)} was botched. ${why}; their chances were about ${Math.round(odds * 100)}%.`);
      }
      break;
    }

    case 'kidnap': {
      if (order.kidnapDelivery) {
        const captive = w.people[order.kidnapDelivery.victimId];
        let office = w.buildings[order.kidnapDelivery.officeId];
        if (!office || office.ownerGangId !== gang.id || office.state === 'destroyed' || (!office.isHQ && office.typeId !== 'office')) {
          const alt = nearestOffice(w, gang.id, lead.pos);
          if (alt && captive?.capturedBy === gang.id && captive.captivity?.stage === 'transport') {
            order.kidnapDelivery.officeId = alt.id;
            captive.captivity.officeId = alt.id;
            order.state = 'travelling';
            for (const a of actors) setDestination(w, a, buildingDoor(w, alt));
            return;
          }
          return finishOrder(w, order, 'The captive was lost on the journey.');
        }
        if (!captive || captive.capturedBy !== gang.id || captive.captivity?.stage !== 'transport')
          return finishOrder(w, order, 'The captive was lost on the journey.');
        captive.captivity.stage = 'held'; captive.pos = { ...w.lots[office.lotId].center };
        captive.buildingId = office.id; captive.inVehicle = false;
        if (!gang.prisonerIds.includes(captive.id)) gang.prisonerIds.push(captive.id);
        delete order.kidnapDelivery;
        // Honest witnessed delivery check: did an active street member of the victim's gang see them brought into `office`?
        if (captive.gangId != null && captive.gangId !== gang.id && w.gangs[captive.gangId]) {
          const victimGang = w.gangs[captive.gangId];
          const deliverySeen = evaluateHonestAttribution(
            w,
            victimGang,
            gang.id,
            buildingDoor(w, office),
            lead.id,
            captive.id,
          );
          if (deliverySeen.attributed && (office.knowledge[victimGang.id] ?? 0) >= 2) {
            captive.captivity.rivalDiscovered = true;
            captive.captivity.knownCaptorGangId = gang.id;
            office.knowledge[victimGang.id] = Math.max(office.knowledge[victimGang.id] ?? 0, 3);
          }
          if (!gang.isPlayer) {
            issueAiRansomDemand(w, rng, gang.id, captive.id);
          }
        }
        say(`${captive.name} reached the safe house.`);
        reportToGang(w, gang.id, 'waiting', `${captive.name} is being held at your office.`, captive.pos, captive.id, undefined, office.id, 'kidnap');
        break;
      }
      if (!victim) return finishOrder(w, order, 'The target could not be found.');
      if (!kidnappableBy(victim, gang.id))
        return finishOrder(w, order, 'The target is no longer available.');
      const success = rng.chance(orderChance(actors, 'kidnap', loadout, 0.35));
      const office = nearestOffice(w, gang.id, victim.pos);
      if (!office) return finishOrder(w, order, 'A safe house is needed before this kidnapping.');
      stepOut(w, lead, victim.pos);
      const crime = recordCrime(w, rng, {
        gangId: gang.id,
        perpetratorId: lead.id,
        type: 'kidnap',
        pos: victim.pos,
        victimId: victim.id,
        severity: victim.familyOfId != null ? 9 : undefined,
      });
      if (success) {
        const abductionPos = { ...victim.pos };
        const witnessedByVictimGang = recordAttributedKidnapping(w, victim, gang.id, lead.id);
        if (witnessedByVictimGang && victim.gangId != null && victim.gangId !== gang.id) {
          notifyAiIncident(w, {
            victimGangId: victim.gangId,
            kind: 'gunfire',
            pos: abductionPos,
            attackerGangId: gang.id,
            attackerPersonId: lead.id,
            excludeVictimId: victim.id,
          }, rng);
        }
        if (victim.role === 'owner') shiftAttitude(victim, gang.id, -32, 32);
        victim.status = 'kidnapped';
        victim.capturedBy = gang.id;
        victim.interrogationValue = victim.gangId == null ? 0 : 100;
        victim.orderId = null;
        victim.streetOrder = null;
        if (victim.vehicleKey) dismount(w, victim);
        victim.inVehicle = false;
        clearDestination(victim);
        victim.captivity = {
          stage: 'transport',
          officeId: office.id,
          crimeId: crime.id,
          startedAt: campaignMinute(w),
          reported: crime.reported,
          discovered: false,
          searchProgress: 0,
          nextEscapeAt: campaignMinute(w) + 360,
          ...(witnessedByVictimGang ? { knownCaptorGangId: gang.id } : {}),
        };
        if (victim.familyOfId != null && w.people[victim.familyOfId])
          shiftAttitude(w.people[victim.familyOfId], gang.id, 80, 30);
        rememberPersonalEvent(w, victim, { kind: 'kidnapped', gangId: gang.id, intensity: 85 });
        if (victim.gangId == null) victim.householdCash ??= ransomQuote(w, victim);
        order.kidnapDelivery = { officeId: office.id, victimId: victim.id }; order.state = 'travelling';
        for (const a of actors) setDestination(w, a, buildingDoor(w, office));
        const pocket = victim.gangId == null ? rng.int(20, 100) : rng.int(120, 900);
        receiveOrderCash(w, gang, order, 'other', pocket);
        say(`Took ${victim.name} — and $${pocket} from his pockets.`);
        reportToGang(w, gang.id, 'waiting', `${victim.name} is being transported to your office.`, abductionPos, victim.id, undefined, office.id, 'kidnap');
        if (victim.gangId != null && victim.gangId !== gang.id) {
          const culpritLabel = witnessedByVictimGang ? gang.name : 'unknown abductors';
          reportToGang(w, victim.gangId, 'combat', `${victim.name} was kidnapped on the street by ${culpritLabel}!`, abductionPos, victim.id, undefined, null, 'kidnap');
        }
        handleJurorViolenceBlowback(w, gang.id, victim.id, 'kidnap', rng);
      } else {
        miss(`${victim.name} got away.`);
        if (rng.chance(0.35) && actors.length) {
          const unlucky = rng.pick(actors);
          unlucky.hp -= 55;
          if (unlucky.hp <= 0) killPerson(w, unlucky, 'killed during a botched kidnapping', gang.id);
        }
      }
      break;
    }

    case 'smashUp': {
      if (!building) return;
      if (building.state === 'destroyed') return finishOrder(w, order, 'The site is gone.');
      const defGangId = building.ownerGangId ?? building.protection?.gangId ?? null;
      const success = rng.chance(orderChance(actors, 'smashUp', loadout, 0.2 + standingGuards(w, building) * 0.15));
      recordCrime(w, rng, {
        gangId: gang.id,
        perpetratorId: lead.id,
        type: 'smashUp',
        pos: here,
        buildingId: building.id,
        isPublic: order.opts.isPublic,
      });
      if (defGangId != null && defGangId !== gang.id) {
        const defGang = w.gangs[defGangId];
        const attributed = !!defGang && evaluateHonestAttribution(w, defGang, gang.id, here, lead.id).attributed;
        if (attributed) {
          breakTruceIfActive(w, gang.id, defGangId);
        }
        if (success) {
          recordPremisesAttacked(w, defGangId, attributed ? gang.id : null, 18);
        }
        notifyAiIncident(w, {
          victimGangId: defGangId,
          kind: 'buildingAttack',
          pos: here,
          buildingId: building.id,
          attackerGangId: gang.id,
          attackerPersonId: lead.id,
        }, rng);
      }
      if (success) {
        damageBuilding(w, building, 0.4);
        if (w.cityLayout?.original) blastFear(w, gang.id, building, BLAST_DAMAGE.smashUp);
        say(`Wrecked ${placeName(w, building)}.`);
        if (breakWildcatStrikeByForce(w, building)) {
          say(`Scattered the wildcat picket line outside ${placeName(w, building)}.`);
        }
        shiftLocalOpinion(w, here, order.opts.isPublic ? 60 : 30, gang.id, -3);
        if (defGangId != null && defGangId !== gang.id) {
          reportToGang(w, defGangId, 'combat', `${placeName(w, building)} was smashed up by ${gang.name}!`, here, lead.id, undefined, building.id, 'buildingAttack', building.blockId);
        }
      } else {
        miss(`Could not get into ${placeName(w, building)}.`);
      }
      break;
    }

    case 'driveBy': {
      const hasTommy =
        (team.weapons.tommy ?? 0) > 0 || actors.some((a) => loadout.get(a.id) === 'tommy');

      // Mode B — Street Drive-By Assassination (`targetPersonId != null`):
      if (order.targetPersonId != null) {
        if (!victim) return finishOrder(w, order, 'The target could not be found.');
        if (victim.status === 'dead') {
          say(`${victim.name} is already dead.`);
          return;
        }
        if (victim.buildingId != null || !onTheStreet(victim)) {
          order.state = 'travelling';
          order.driveByLurkUntil ??= campaignMinute(w) + 60;
          return;
        }
        // Hold fire in front of a police station or beside a patrolling officer; cruise on until the street clears
        // (never for more than 45 minutes of the lurk window).
        const lurkElapsed = order.holdFireSince != null ? campaignMinute(w) - order.holdFireSince : 0;
        if (lurkElapsed < 45) {
          const lawNear = Object.values(w.buildings).some((b) => isFortifiedLawBuilding(b) && b.state !== 'destroyed' && dist(victim.pos, buildingDoor(w, b)) < 35);
          if (lawNear || policeWithin(w, victim.pos, 28, order.assignedIds)) {
            order.holdFireSince ??= campaignMinute(w);
            order.state = 'travelling';
            order.hitStatus = `Cruising \u2014 holding fire on ${victim.name} until the street is clear of police`;
            return;
          }
        }
        delete order.hitStatus; delete order.holdFireSince;
        const victimGangId = victim.gangId;
        const difficulty = Math.max(
          0.04,
          (hasTommy ? 0.08 : 0.22) + (victim.inVehicle ? 0.12 : 0),
        );
        const hitPrimary = rng.chance(orderChance(actors, 'driveBy', loadout, difficulty));
        const nowMin = campaignMinute(w);

        presentAttack(w, lead, victim, hasTommy ? 'tommy' : 'pistol', hitPrimary);
        recordCrime(w, rng, {
          gangId: gang.id,
          perpetratorId: lead.id,
          type: 'driveBy',
          pos: victim.pos,
          victimId: victim.id,
          severity: 9,
          isPublic: true,
        });

        if (victimGangId != null && victimGangId !== gang.id) {
          const defGang = w.gangs[victimGangId];
          const attributed =
            !!defGang && evaluateHonestAttribution(w, defGang, gang.id, victim.pos, lead.id).attributed;
          if (attributed) {
            breakTruceIfActive(w, gang.id, victimGangId);
          }
          checkPostRansomBetrayal(w, gang.id, victimGangId);
          provoke(w, victimGangId, gang.id, INCIDENT_HOSTILITY.attacked);
          notifyAiIncident(
            w,
            {
              victimGangId,
              kind: 'gunfire',
              pos: victim.pos,
              attackerGangId: gang.id,
              attackerPersonId: lead.id,
            },
            rng,
          );
        }

        // Collateral suppression & wounds on adjacent street crewmates in target's group:
        const companions =
          victimGangId != null
            ? peopleList(w)
                .filter(
                  (p) =>
                    p.id !== victim.id &&
                    p.gangId === victimGangId &&
                    p.status === 'active' &&
                    p.buildingId == null &&
                    dist(p.pos, victim.pos) <= (hasTommy ? 14 : 8),
                )
                .slice(0, hasTommy ? 3 : 1)
            : [];
        let collateralHits = 0;
        for (const mate of companions) {
          mate.underFireUntil = nowMin + 30;
          if (rng.chance(hasTommy ? 0.68 : 0.3)) {
            const rawMateDmg = hasTommy ? rng.int(28, 62) : rng.int(15, 32);
            const mateHit = resolveArmoredLimoHit(w, rng, mate, rawMateDmg, false);
            if (mateHit.ricochet) continue;
            collateralHits++;
            if (mateHit.lethal) {
              mate.hp = 0;
              killPerson(w, mate, 'cut down in a street drive-by volley', gang.id, lead.id);
            } else {
              mate.hp -= mateHit.damage;
              if (!mate.inVehicle && rng.chance(hasTommy ? 0.6 : 0.3)) {
                knockDown(w, mate);
              }
            }
          }
        }

        victim.underFireUntil = nowMin + 30;
        shiftLocalOpinion(w, victim.pos, 65, gang.id, -5);
        if (hitPrimary) {
          const volleyDmg =
            (hasTommy ? rng.int(75, 115) : rng.int(45, 78)) +
            Math.max(0, actors.length - 1) * (hasTommy ? 18 : 10);
          const primaryHit = resolveArmoredLimoHit(w, rng, victim, volleyDmg, false);
          if (primaryHit.ricochet) {
            miss(`Bullets ricocheted harmlessly off ${victim.name}'s armored limousine!`);
            if (victimGangId != null && victimGangId !== gang.id) {
              reportToGang(
                w,
                victimGangId,
                'combat',
                `A drive-by volley ricocheted off ${victim.name}'s armored limousine!`,
                victim.pos,
                victim.id,
                'gunshot',
                null,
                'gunfight',
              );
            }
          } else {
            victim.hp = primaryHit.lethal ? 0 : Math.max(1, victim.hp - primaryHit.damage);
            if (victim.hp <= 0) {
              if (w.cityLayout?.original) blastAtVictim(w, gang.id, victim, BLAST_DAMAGE.kill);
              killPerson(
                w,
                victim,
                `cut down in a ${hasTommy ? 'Tommy-gun ' : ''}street drive-by`,
                gang.id,
                lead.id,
              );
              if (victimGangId != null && victimGangId !== gang.id) {
                provoke(w, victimGangId, gang.id, INCIDENT_HOSTILITY.kill - INCIDENT_HOSTILITY.attacked);
              }
              say(
                `Gunned down ${victim.name} from the moving car${
                  collateralHits > 0 ? ` and hit ${collateralHits} nearby crewmate${collateralHits === 1 ? '' : 's'}` : ''
                }.`,
              );
              reportToGang(
                w,
                gang.id,
                'combat',
                `${victim.name} was cut down in your ${hasTommy ? 'Tommy-gun ' : ''}drive-by!`,
                victim.pos,
                victim.id,
                'gunshot',
                null,
                'gunfight',
              );
              if (victimGangId != null && victimGangId !== gang.id) {
                reportToGang(
                  w,
                  victimGangId,
                  'combat',
                  `${victim.name} was gunned down in a ${hasTommy ? 'Tommy-gun ' : ''}street drive-by!`,
                  victim.pos,
                  victim.id,
                  'gunshot',
                  null,
                  'gunfight',
                );
              }
              if (victim.role === 'boss' || victim.role === 'lieutenant' || hasTommy) {
                addNews(w, {
                  section: 'crime',
                  headline: 'SPEEDING SEDAN MOWS DOWN STREET TARGET',
                  body: `Gunmen roaring past in a motor car cut down ${victim.name} in a hail of ${hasTommy ? 'submachine-gun ' : ''}fire before vanishing down the avenue.`,
                  gangId: null,
                });
              }
            } else {
              if (!victim.inVehicle) knockDown(w, victim);
              if (victimGangId != null && w.gangs[victimGangId]?.bossId === victim.id) {
                recordBossTrauma(w, victimGangId, 10 * 1440);
              }
              say(
                `Wounded ${victim.name} from the moving car${
                  collateralHits > 0 ? ` and hit ${collateralHits} nearby crewmate${collateralHits === 1 ? '' : 's'}` : ''
                }${primaryHit.protectedByLimo ? ', though the armored limousine stopped a fatal hit.' : ', leaving him bleeding on the pavement.'}`,
              );
              if (victimGangId != null && victimGangId !== gang.id) {
                reportToGang(
                  w,
                  victimGangId,
                  'combat',
                  `${victim.name} was wounded in a ${hasTommy ? 'Tommy-gun ' : ''}street drive-by!`,
                  victim.pos,
                  victim.id,
                  'gunshot',
                  null,
                  'gunfight',
                );
              }
            }
          }
        } else {
          if (!isProtectedByArmoredLimo(w, victim)) {
            victim.hp = Math.max(12, victim.hp - (hasTommy ? 28 : 16));
          }
          if (victimGangId != null && w.gangs[victimGangId]?.bossId === victim.id) {
            recordBossTrauma(w, victimGangId, 10 * 1440);
          }
          miss(
            `${victim.name} dove behind cover as ${hasTommy ? 'Tommy-gun ' : ''}fire tore up the kerb.`,
          );
          if (victimGangId != null && victimGangId !== gang.id) {
            reportToGang(
              w,
              victimGangId,
              'combat',
              `${victim.name} survived a street drive-by ambush!`,
              victim.pos,
              victim.id,
              'gunshot',
              null,
              'gunfight',
            );
          }
        }
        handleJurorViolenceBlowback(w, gang.id, victim.id, 'driveBy', rng);
        respondToBureauViolence(w, gang.id, victim);
        break;
      }

      // Mode A — Storefront / Venue Drive-By (`targetBuildingIds`):
      if (!building) return;
      if (building.state === 'destroyed') return finishOrder(w, order, 'The site is gone.');
      const defGangId = building.ownerGangId ?? building.protection?.gangId ?? null;
      const difficulty = Math.max(
        0.04,
        0.16 + Math.min(0.16, standingGuards(w, building) * 0.04) - (hasTommy ? 0.12 : 0),
      );
      const success = hasTommy
        ? rng.chance(Math.max(0.9, orderChance(actors, 'driveBy', loadout, difficulty)))
        : rng.chance(orderChance(actors, 'driveBy', loadout, difficulty));

      const exposedGuards = building.guardIds
        .filter((id) => id >= 0)
        .map((id) => w.people[id])
        .filter((g): g is Person => !!g && g.status === 'active');
      if (exposedGuards[0]) {
        presentAttack(w, lead, exposedGuards[0], hasTommy ? 'tommy' : 'pistol', success);
      }

      recordCrime(w, rng, {
        gangId: gang.id,
        perpetratorId: lead.id,
        type: 'driveBy',
        pos: lead.pos,
        buildingId: building.id,
        severity: 7,
        isPublic: true,
      });

      if (defGangId != null && defGangId !== gang.id) {
        const defGang = w.gangs[defGangId];
        const attributed =
          !!defGang && evaluateHonestAttribution(w, defGang, gang.id, here, lead.id).attributed;
        if (attributed) {
          breakTruceIfActive(w, gang.id, defGangId);
        }
        if (success) {
          recordPremisesAttacked(w, defGangId, attributed ? gang.id : null, 18);
        }
        provoke(w, defGangId, gang.id, INCIDENT_HOSTILITY.attacked);
        notifyAiIncident(
          w,
          {
            victimGangId: defGangId,
            kind: 'gunfire',
            pos: here,
            buildingId: building.id,
            attackerGangId: gang.id,
            attackerPersonId: lead.id,
          },
          rng,
        );
      }

      if (success) {
        const nowMin = campaignMinute(w);
        const suppressUntil = nowMin + 7200; // 5 days of customer terror
        building.driveBySuppressedUntil = Math.max(building.driveBySuppressedUntil ?? 0, suppressUntil);
        building.repairCost = Math.min(
          3500,
          building.repairCost + (hasTommy ? rng.int(260, 520) : rng.int(130, 280)),
        );
        if (building.hidesId != null && w.buildings[building.hidesId]) {
          w.buildings[building.hidesId].driveBySuppressedUntil = Math.max(
            w.buildings[building.hidesId].driveBySuppressedUntil ?? 0,
            suppressUntil,
          );
        }
        if (building.frontId != null && w.buildings[building.frontId]) {
          w.buildings[building.frontId].driveBySuppressedUntil = Math.max(
            w.buildings[building.frontId].driveBySuppressedUntil ?? 0,
            suppressUntil,
          );
        }

        let guardsHit = 0;
        for (const g of exposedGuards) {
          g.underFireUntil = nowMin + 30;
          if (rng.chance(hasTommy ? 0.78 : 0.52)) {
            guardsHit++;
            g.hp -= hasTommy ? rng.int(40, 82) : rng.int(22, 48);
            if (g.hp <= 0) {
              killPerson(w, g, `cut down in a drive-by outside ${placeName(w, building)}`, gang.id, lead.id);
            } else if (rng.chance(hasTommy ? 0.65 : 0.35)) {
              knockDown(w, g);
            }
          }
        }

        if (w.cityLayout?.original) blastFear(w, gang.id, building, BLAST_DAMAGE.smashUp);
        shiftLocalOpinion(w, here, 65, gang.id, -4);
        say(
          `Raked ${placeName(w, building)} with ${hasTommy ? 'Tommy-gun ' : ''}drive-by fire${
            guardsHit > 0 ? `, hitting ${guardsHit} guard${guardsHit === 1 ? '' : 's'}` : ''
          } — customers terrified for 5 days.`,
        );
        if (defGangId != null && defGangId !== gang.id) {
          reportToGang(
            w,
            defGangId,
            'combat',
            `${placeName(w, building)} was raked in a ${hasTommy ? 'Tommy-gun ' : ''}drive-by shooting! Customers are staying away.`,
            here,
            lead.id,
            'gunshot',
            building.id,
            'buildingAttack',
            building.blockId,
          );
        }
        if (hasTommy) {
          addNews(w, {
            section: 'crime',
            headline: 'TOMMY-GUN CAR RAKES STOREFRONT',
            body: `Gunmen in a speeding sedan sprayed ${placeName(w, building)} with submachine-gun fire before roaring off into traffic.`,
            gangId: gang.id,
          });
        }
      } else {
        miss(`Traffic spoiled the firing angle outside ${placeName(w, building)}.`);
      }
      break;
    }

    case 'assault': {
      if (!victim) return finishOrder(w, order, 'The target could not be found.');
      const victimGangId = victim.gangId;
      const success = rng.chance(orderChance(actors, 'assault', loadout, 0.18));
      stepOut(w, lead, victim.pos);
      presentAttack(w, lead, victim, undefined, success);
      if (victimGangId != null && victimGangId !== gang.id && w.gangs[victimGangId]) {
        const attr = evaluateHonestAttribution(w, w.gangs[victimGangId], gang.id, victim.pos, lead.id, victim.id);
        if (attr.attributed) {
          breakTruceIfActive(w, gang.id, victimGangId);
          notifyAiIncident(w, {
            victimGangId,
            kind: 'gunfire',
            pos: victim.pos,
            attackerGangId: gang.id,
            attackerPersonId: attr.knownKillerId ?? null,
            excludeVictimId: victim.id,
          }, rng);
        }
      }
      if (success) {
        const knives = actorSkill(actors, ['knives']);
        const fatal = rng.chance(Math.max(0, (knives - 2.5) * 0.09));
        recordCrime(w, rng, {
          gangId: gang.id,
          perpetratorId: lead.id,
          type: fatal ? 'kill' : 'assault',
          pos: victim.pos,
          victimId: victim.id,
        });
        if (fatal) {
          killPerson(w, victim, `beaten to death by ${gang.name}`, gang.id, lead.id);
          provoke(w, victimGangId, gang.id, INCIDENT_HOSTILITY.kill - INCIDENT_HOSTILITY.attacked);
          say(`${victim.name} died from the beating. That is a murder charge.`);
          reportToGang(w, gang.id, 'combat', `${victim.name} was killed during an assault.`, victim.pos, victim.id, undefined, null, 'gunfight');
          if (victimGangId != null && victimGangId !== gang.id) {
            reportToGang(w, victimGangId, 'combat', `${victim.name} was beaten to death by ${gang.name}!`, victim.pos, victim.id, undefined, null, 'gunfight');
          }
        } else {
          victim.hp = Math.max(5, victim.hp - 45);
          knockDown(w, victim);
          if (victimGangId != null && victimGangId !== gang.id) {
            checkPostRansomBetrayal(w, gang.id, victimGangId);
            if (w.gangs[victimGangId]?.bossId === victim.id) {
              recordBossTrauma(w, victimGangId, 10 * 1440);
            }
          }
          opinionShift(victim, gang.id, -25, { hostility: -16, fear: 32 });
          if (victim.role === 'owner' && victim.buildingId != null) {
            const b = w.buildings[victim.buildingId];
            if (b?.protection?.gangId === gang.id) {
              b.protection.refusing = false;
              b.protection.grievance = 0;
            }
          }
          say(`${victim.name} took a beating.`);
          const brokenStrikeSite = breakWildcatStrikeNearPerson(w, victim);
          if (brokenStrikeSite) {
            say(`Scattered the wildcat picket line outside ${placeName(w, brokenStrikeSite)}.`);
          }
          if (victimGangId != null && victimGangId !== gang.id) {
            reportToGang(w, victimGangId, 'combat', `${victim.name} was assaulted by ${gang.name}!`, victim.pos, victim.id, undefined, null, 'gunfight');
          }
        }
        if (w.cityLayout?.original) blastAtVictim(w, gang.id, victim, BLAST_DAMAGE.assault);
        if (!fatal) handleJurorViolenceBlowback(w, gang.id, victim.id, 'assault', rng);
        respondToBureauViolence(w, gang.id, victim);
      } else {
        miss(`${victim.name} was not where he should have been.`);
      }
      break;
    }

    case 'torch': {
      if (!building) return;
      if (building.state === 'destroyed') return finishOrder(w, order, 'The site is gone.');
      const defGangId = building.ownerGangId ?? building.protection?.gangId ?? null;
      if (!skipThrowCue) {
        if (lead.inVehicle) stepOut(w, lead, here);
        presentThrow(w, lead, here, 'molotov');
      }
      const effectDelay = skipThrowCue ? 0 : THROW_TIMING.release + THROW_TIMING.flight;
      const success = preRolledSuccess ?? rng.chance(orderChance(actors, 'torch', loadout, 0.24 + standingGuards(w, building) * 0.12));
      recordCrime(w, rng, {
        gangId: gang.id,
        perpetratorId: lead.id,
        type: 'torch',
        pos: here,
        buildingId: building.id,
        isPublic: order.opts.isPublic,
      });
      if (defGangId != null && defGangId !== gang.id) {
        const defGang = w.gangs[defGangId];
        const attributed = !!defGang && evaluateHonestAttribution(w, defGang, gang.id, here, lead.id).attributed;
        if (attributed) {
          breakTruceIfActive(w, gang.id, defGangId);
        }
        if (success) {
          recordPremisesAttacked(w, defGangId, attributed ? gang.id : null, 18);
        }
        notifyAiIncident(w, {
          victimGangId: defGangId,
          kind: 'buildingAttack',
          pos: here,
          buildingId: building.id,
          attackerGangId: gang.id,
          attackerPersonId: lead.id,
        }, rng);
      }
      if (success) {
        const before = structuredClone(building);
        startBuildingEmergency(w, rng, building, 'fire', effectDelay, lead);
        if (w.cityLayout?.original) blastFear(w, gang.id, building, BLAST_DAMAGE.torch);
        burnBuilding(w, building);
        presentBuildingEffect(w, 'fire', here, building.id, effectDelay, before);
        say(`Put ${placeName(w, building)} to the torch.`);
        shiftLocalOpinion(w, here, order.opts.isPublic ? 70 : 36, gang.id, -6);
        if (defGangId != null && defGangId !== gang.id) {
          reportToGang(w, defGangId, 'combat', `${placeName(w, building)} was torched by ${gang.name}!`, here, lead.id, undefined, building.id, 'buildingAttack', building.blockId);
        }
      } else {
        miss(`The fire at ${placeName(w, building)} would not take.`);
        if (w.cityLayout?.original) blastFear(w, gang.id, building, BLAST_DAMAGE.torchFailed);
      }
      break;
    }

    case 'bomb': {
      if (!building) return;
      if (building.state === 'destroyed') return finishOrder(w, order, 'The site is gone.');
      if ((team.weapons.explosives ?? 0) <= 0 && (gang.weapons.explosives ?? 0) <= 0)
        return finishOrder(w, order, 'No explosives were available.');
      if ((team.weapons.explosives ?? 0) > 0) team.weapons.explosives--;
      else gang.weapons.explosives--;
      const defGangId = building.ownerGangId ?? building.protection?.gangId ?? null;
      const bombAttributed =
        defGangId != null &&
        defGangId !== gang.id &&
        !!w.gangs[defGangId] &&
        evaluateHonestAttribution(w, w.gangs[defGangId], gang.id, here, lead.id).attributed;
      if (bombAttributed && defGangId != null) {
        breakTruceIfActive(w, gang.id, defGangId);
      }
      const siteLabel = placeName(w, building);
      if (!skipThrowCue) {
        if (lead.inVehicle) stepOut(w, lead, here);
        presentThrow(w, lead, here, 'bomb');
      }
      const effectDelay = skipThrowCue ? 0 : THROW_TIMING.release + THROW_TIMING.flight;

      const success = preRolledSuccess ?? rng.chance(orderChance(actors, 'bomb', loadout, 0.14 + standingGuards(w, building) * 0.08));
      recordCrime(w, rng, {
        gangId: gang.id,
        perpetratorId: lead.id,
        type: 'bomb',
        pos: here,
        buildingId: building.id,
        isPublic: order.opts.isPublic,
      });
      if (success) {
        if (defGangId != null && defGangId !== gang.id) {
          recordPremisesAttacked(w, defGangId, bombAttributed ? gang.id : null, 24);
        }
        const before = structuredClone(building);
        startBuildingEmergency(w, rng, building, 'explosion', effectDelay, lead);
        if (w.cityLayout?.original) blastFear(w, gang.id, building, BLAST_DAMAGE.bomb);
        destroyBuilding(w, building);
        presentBuildingEffect(w, 'explosion', here, building.id, effectDelay, before);
        const clampedLandmark = isIndestructibleCivicLandmark(building);
        say(clampedLandmark ? `Blasted ${siteLabel}, heavily damaging the landmark.` : `${siteLabel} is a pile of rubble.`);
        reportToGang(
          w,
          gang.id,
          'combat',
          clampedLandmark ? `Your crew bombed ${siteLabel}, heavily damaging the civic landmark!` : `Your crew bombed ${siteLabel} to rubble!`,
          here,
          lead.id,
          undefined,
          building.id,
          'buildingAttack',
          building.blockId,
        );
        shiftLocalOpinion(w, here, order.opts.isPublic ? 90 : 50, gang.id, -12);
        if (defGangId != null && defGangId !== gang.id) {
          reportToGang(w, defGangId, 'combat', `${siteLabel} was bombed to rubble by ${gang.name}!`, here, lead.id, undefined, building.id, 'buildingAttack', building.blockId);
          notifyAiIncident(w, {
            victimGangId: defGangId,
            kind: 'buildingAttack',
            pos: here,
            buildingId: building.id,
            attackerGangId: gang.id,
            attackerPersonId: lead.id,
          }, rng);
        }
        if (order.opts.isPublic) {
          const blk = w.blocks[building.blockId];
          for (const nb of buildingsOfBlock(w, blk)) {
            if (nb.id !== building.id && rng.chance(0.3)) damageBuilding(w, nb, 0.6);
          }
        }
      } else {
        if (defGangId != null && defGangId !== gang.id) {
          notifyAiIncident(w, {
            victimGangId: defGangId,
            kind: 'buildingAttack',
            pos: here,
            buildingId: building.id,
            attackerGangId: gang.id,
            attackerPersonId: lead.id,
          }, rng);
        }
        miss('The bomb went off early.');
        if (w.cityLayout?.original) blastFear(w, gang.id, building, BLAST_DAMAGE.bombFailed);
        const bomber = lead;
        const blastPos = { ...bomber.pos };
        presentBuildingEffect(w, 'explosion', blastPos);
        for (const mate of actors) {
          if (mate.id !== bomber.id && mate.status === 'active' && dist(mate.pos, blastPos) <= 4.5) {
            mate.hp = Math.max(18, mate.hp - rng.int(24, 42));
          }
        }
        killPerson(w, bomber, 'blown up by his own bomb', gang.id);
        reportToGang(w, gang.id, 'combat', `${bomber.name} was killed when his own bomb went off early outside ${siteLabel}!`, blastPos, bomber.id, undefined, building.id, 'buildingAttack', building.blockId);
      }
      break;
    }

    case 'kill': {
      if (!victim) return finishOrder(w, order, 'The target could not be found.');
      const victimGangId = victim.gangId;
      const guard = victimGangId != null ? 0.18 : 0;
      const armed = actors.some(p => loadout.has(p.id));
      const success = rng.chance(orderChance(actors, 'kill', loadout, 0.24 + guard));
      const shooter = actors.find(p => loadout.has(p.id)) ?? lead;
      if (!loadout.has(shooter.id)) stepOut(w, shooter, victim.pos);
      presentAttack(w, shooter, victim, loadout.get(shooter.id), true);
      const beating = false;
      recordCrime(w, rng, {
        gangId: gang.id,
        perpetratorId: lead.id,
        type: beating ? 'assault' : 'kill',
        pos: victim.pos,
        victimId: victim.id,
      });
      if (victimGangId != null && victimGangId !== gang.id && w.gangs[victimGangId]) {
        const attr = evaluateHonestAttribution(w, w.gangs[victimGangId], gang.id, victim.pos, shooter.id, victim.id);
        if (attr.attributed) {
          breakTruceIfActive(w, gang.id, victimGangId);
          notifyAiIncident(w, {
            victimGangId,
            kind: 'gunfire',
            pos: victim.pos,
            attackerGangId: gang.id,
            attackerPersonId: attr.knownKillerId ?? null,
            excludeVictimId: victim.id,
          }, rng);
        }
      }
      if (success && beating) {
        victim.hp = Math.max(5, victim.hp - 45);
        knockDown(w, victim);
        opinionShift(victim, gang.id, -25, { hostility: -16, fear: 32 });
        say(`Without a gun it came down to fists: ${victim.name} took a beating.`);
        blastAtVictim(w, gang.id, victim, BLAST_DAMAGE.assault);
      } else if (success) {
        const killHit = armed
          ? resolveArmoredLimoHit(w, rng, victim, 72, true)
          : { protectedByLimo: false, ricochet: false, damage: victim.hp, lethal: true, savedFromLethal: false };
        if (killHit.ricochet) {
          miss(`Bullets ricocheted off ${victim.name}'s armored limousine.`);
          if (victimGangId != null && victimGangId !== gang.id) {
            checkPostRansomBetrayal(w, gang.id, victimGangId);
            reportToGang(w, victimGangId, 'combat', `Gunfire ricocheted off ${victim.name}'s armored limousine!`, victim.pos, victim.id, 'gunshot', undefined, 'gunfight');
          }
        } else if (!killHit.lethal) {
          victim.hp = Math.max(1, victim.hp - killHit.damage);
          miss(`${victim.name}'s armored limousine absorbed the worst of the gunfire.`);
          if (victimGangId != null && victimGangId !== gang.id) {
            checkPostRansomBetrayal(w, gang.id, victimGangId);
            if (w.gangs[victimGangId]?.bossId === victim.id) {
              recordBossTrauma(w, victimGangId, 10 * 1440);
            }
            reportToGang(w, victimGangId, 'combat', `${victim.name} was wounded inside his armored limousine by ${gang.name}!`, victim.pos, victim.id, 'gunshot', undefined, 'gunfight');
          }
        } else {
          if (w.cityLayout?.original) blastAtVictim(w, gang.id, victim, BLAST_DAMAGE.kill);
          killPerson(w, victim, `${armed ? 'shot' : 'killed in close combat'} on the orders of ${gang.name}`, gang.id, shooter.id);
          provoke(w, victimGangId, gang.id, INCIDENT_HOSTILITY.kill - INCIDENT_HOSTILITY.attacked);
          say(`${victim.name} is dead.`);
          reportToGang(w, gang.id, 'combat', `${victim.name} has been killed.`, victim.pos, victim.id, armed ? 'gunshot' : undefined, null, 'gunfight');
          if (victimGangId != null && victimGangId !== gang.id) {
            reportToGang(w, victimGangId, 'combat', `${victim.name} was gunned down by ${gang.name}!`, victim.pos, victim.id, armed ? 'gunshot' : undefined, null, 'gunfight');
          }
        }
      } else {
        miss(`${victim.name} survived the attempt.`);
        if (armed && isProtectedByArmoredLimo(w, victim)) {
          const graze = resolveArmoredLimoHit(w, rng, victim, 30, false);
          if (!graze.ricochet) victim.hp = Math.max(10, victim.hp - graze.damage);
        } else {
          victim.hp = Math.max(10, victim.hp - 30);
        }
        if (victimGangId != null && victimGangId !== gang.id) {
          checkPostRansomBetrayal(w, gang.id, victimGangId);
          if (w.gangs[victimGangId]?.bossId === victim.id) {
            recordBossTrauma(w, victimGangId, 10 * 1440);
          }
          reportToGang(w, victimGangId, 'combat', `${victim.name} came under fire from ${gang.name}!`, victim.pos, victim.id, armed ? 'gunshot' : undefined, null, 'gunfight');
        }
      }
      respondToBureauViolence(w, gang.id, victim);
      break;
    }

    default:
      break;
  }
  observeTargetRace(w, [gang.id]);
  return ctx.getMissed();
}
