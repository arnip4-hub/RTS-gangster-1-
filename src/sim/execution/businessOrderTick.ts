import { effectiveHostility, fearOf, hostilityOf, NO_ORIGINAL_CHANNEL, opinionShift, ownerSquealLevel, setAttitude, shiftAttitude } from '../attitudes';
import { resetBusinessInvestigation } from '../businessState';
import { campaignMinute } from '../calendar';
import { activeCaseStatements, addCaseEvidence, caseEvidenceStrength, ensurePoliceFile, refreshCaseIdentity, refreshPoliceWanted } from '../caseEvidence';
import { canCarryBulkCargo, cargoVehicles, loadCargo } from '../cargo';
import { donationAmount, donationTarget } from '../charity';
import { createPerson, hoodPayDemand } from '../citygen';
import { VEHICLES } from '../constants';
import { BUILDING_BY_ID, coverQuality } from '../data/buildings';
import { peopleList } from '../entityLists';
import { addNews, recordCrime, reportBusinessMove, shiftLocalOpinion } from '../events';
import { isExportTerminal, nearestExportTerminal } from '../exportGoods';
import { receiveCash, receiveOrderCash } from '../finances';
import { activeEmbargoControllerAgainst, breakWildcatStrikeByForce, controlledUnionsOf, isBuildingOnStrike, UNION_EMBARGO_TARIFF, UNION_RECRUIT_SKILL_BONUS } from '../laborUnions';
import { setDestination } from '../movement';
import { ensureOwnerRelative } from '../officialFamilies';
import { assignValidGangHqIfMissing, centreLotNeedsFront, purchasablePremisesType } from '../premises';
import { recordSqueal } from '../squealers';
import { observeTargetRace } from '../targetRace';
import { claimedTerritoryBlocks, distanceToTerritory } from '../territory';
import { isWeekend, policeOnDuty } from '../duty';
import { orderVehicles, sendHome } from '../transport';
import type { Building, ID, OrderType, Person } from '../types';
import { onGangPayroll } from '../payrollMark';
import { allBuildings, buildingDoor, buildingName, CENTRE_LOT, dist, placeName, typeOf } from '../world';
import { isValidAreaTarget } from './orderPlanning';
import { buildingValue, forgetWhatWasThere, premisesAskingPrice } from './sitePricing';
import { finishOrder, reportToGang } from './teamLifecycle';
import { assignManager, extortSuccessChance, managerCandidates, orderChance, roll, spend, squealIfAbove200, type OrderResolutionContext } from './orderDispatch';

export const BUSINESS_RESOLVED_ORDERS: ReadonlySet<OrderType> = new Set<OrderType>([
  'buyPremises',
  'setUpBusiness',
  'runBusiness',
  'collectProtection',
  'adjustProtection',
  'export',
  'donate',
  'explore',
  'recruit',
  'bribe',
  'intimidate',
  'pressureWitness',
  'extort',
]);

export function resolveBusinessOrderTarget(ctx: OrderResolutionContext): string | null | void {
  const { w, rng, team, gang, order, actors, lead, building, victim, here, loadout, say, miss, refused, signUp } = ctx;
  switch (order.type) {
    case 'buyPremises': {
      if (!building) return finishOrder(w, order, 'No such site.');
      if (building.ownerGangId != null) return finishOrder(w, order, 'Somebody else already owns it.');
      if (building.state === 'destroyed' || !purchasablePremisesType(building))
        return finishOrder(w, order, 'Those premises are no longer available to buy.');
      if (centreLotNeedsFront(w, gang.id, building))
        return finishOrder(w, order, 'You no longer own a business on that block, so the land behind it was not for sale.');
      const cost = premisesAskingPrice(w, building);
      if (!spend(w, gang, cost, 'capital')) return finishOrder(w, order, 'You could not cover the asking price.');
      let staffed: boolean | null = null;
      building.acquisitionCost = cost;
      const seller = building.ownerPersonId != null ? w.people[building.ownerPersonId] : null;
      if (seller) setAttitude(seller, gang.id, { hostility: hostilityOf(seller, gang.id) >> 1, fear: fearOf(seller, gang.id) - 64 });
      building.ownerGangId = gang.id;
      building.protection = null;
      building.knowledge[gang.id] = 4;
      assignValidGangHqIfMissing(w, gang.id, building);
      if (building.cls !== 'empty' && building.state !== 'damaged' && building.fbiClosedWeek == null) {
        building.state = 'trading';
        staffed = assignManager(w, team, building, actors, true);
      }
      say(`Bought ${placeName(w, building)} for $${cost.toLocaleString('en-US')}.`);
      if (staffed) say(`${w.people[building.managerId ?? -1]?.name ?? 'A hood'} stays on to run it.`);
      else if (staffed === false) {
        say('Nobody was free to stay and run it: send a hood with Run Business.');
        reportToGang(w, gang.id, 'waiting', `${placeName(w, building)} has nobody running it.`, here, lead.id);
      }
      reportBusinessMove(w, gang.id, building, 'bought');
      reportToGang(w, gang.id, 'waiting', `Acquired ${placeName(w, building)}.`, here, lead.id);
      break;
    }

    case 'setUpBusiness': {
      if (!building) return finishOrder(w, order, 'No such site.');
      if (building.discovered || building.fbiClosedWeek != null) return finishOrder(w, order, 'Shut down the operation found by the FBI before rebuilding.');
      if (building.ownerGangId !== gang.id) return finishOrder(w, order, 'You do not own that land.');
      const typeId = order.opts.businessTypeId;
      const t = typeId ? BUILDING_BY_ID[typeId] : null;
      if (!t) return finishOrder(w, order, 'No business type was chosen.');
      const lot = w.lots[building.lotId];
      if (t.cls !== 'illegal' && lot.index === CENTRE_LOT)
        return finishOrder(w, order, 'Only illegal businesses belong in the centre of a block.');
      if (building.isHQ && t.cls !== 'illegal')
        return finishOrder(w, order, 'You cannot convert your headquarters restaurant into another legal business.');
      if (t.cls === 'municipal') return finishOrder(w, order, 'Only the city builds those.');

      // Direct back-room illegal operation inside an owned trading legal building (no separate centre lot needed).
      if (t.cls === 'illegal' && lot.index !== CENTRE_LOT) {
        if (
          building.state !== 'trading' ||
          !['commercial', 'industrial', 'tenement', 'charity'].includes(building.cls)
        ) {
          return finishOrder(w, order, 'You need an active legal building to host an illegal operation.');
        }
        if (building.hidesId != null) {
          return finishOrder(w, order, 'This building already hides an illegal operation.');
        }
        if (!spend(w, gang, t.cost, 'capital')) return finishOrder(w, order, 'You could not afford the fit-out.');
        const hiddenId = w.nextId++;
        const hidden: Building = {
          id: hiddenId,
          lotId: building.lotId,
          blockId: building.blockId,
          typeId: t.id,
          cls: 'illegal',
          state: 'trading',
          ownerGangId: gang.id,
          ownerPersonId: null,
          managerId: null,
          guardIds: [],
          protection: null,
          frontId: building.id,
          hidesId: null,
          cover: coverQuality(t.id, building.typeId),
          isHQ: false,
          fbiSuspicion: 0,
          discovered: false,
          stock: { liquor: 0, stolen: 0, counterfeit: 0 },
          knowledge: { [gang.id]: 4 },
          repairCost: 0,
          lastProfit: 0,
          acquisitionCost: t.cost,
        };
        w.buildings[hiddenId] = hidden;
        building.hidesId = hiddenId;
        if (!assignManager(w, team, hidden, actors, true)) {
          say('Nobody was free to stay and run it: send a hood with Run Business.');
          reportToGang(w, gang.id, 'waiting', `The new ${t.name} has nobody running it.`, here, lead.id);
        }
        say(`Opened a ${t.name} inside ${placeName(w, building)}.`);
        reportBusinessMove(w, gang.id, hidden, 'established');
        reportToGang(w, gang.id, 'waiting', `Opened a ${t.name} inside ${placeName(w, building)}.`, here, lead.id);
        break;
      }

      let front: Building | null = null;
      if (t.cls === 'illegal') {
        const fId = order.opts.frontBuildingId;
        front = fId != null ? w.buildings[fId] : null;
        if (!front || front.ownerGangId !== gang.id || front.blockId !== building.blockId)
          return finishOrder(w, order, 'That illegal business has no front on the block.');
        if (front.hidesId != null && front.hidesId !== building.id)
          return finishOrder(w, order, 'That front already hides another operation.');
      }
      if (!spend(w, gang, t.cost, 'capital')) return finishOrder(w, order, 'You could not afford the fit-out.');
      building.acquisitionCost = (building.acquisitionCost ?? buildingValue(w, building)) + t.cost;

      building.typeId = t.id;
      building.cls = t.cls;
      assignValidGangHqIfMissing(w, gang.id, building);
      resetBusinessInvestigation(w, building);
      forgetWhatWasThere(building, gang.id);
      delete building.ceasedWeek; delete building.resumeTradingWeek;
      building.state = 'trading';
      delete building.fireWeek;
      delete building.repairCompleteWeek;
      building.stock = { liquor: 0, stolen: 0, counterfeit: 0 };
      if (front) {
        building.frontId = front.id;
        front.hidesId = building.id;
        building.cover = coverQuality(t.id, front.typeId);
      } else if (building.hidesId != null) {
        const hidden = w.buildings[building.hidesId];
        if (hidden) hidden.cover = coverQuality(hidden.typeId, t.id);
      }
      if (!assignManager(w, team, building, actors, true)) {
        say('Nobody was free to stay and run it: send a hood with Run Business.');
        reportToGang(w, gang.id, 'waiting', `The new ${t.name} has nobody running it.`, here, lead.id);
      }
      say(`Opened a ${t.name}.`);
      reportBusinessMove(w, gang.id, building, 'established');
      reportToGang(w, gang.id, 'waiting', `Opened a ${t.name}.`, here, lead.id);
      break;
    }

    case 'runBusiness': {
      if (!building || building.ownerGangId !== gang.id)
        return finishOrder(w, order, 'That is not one of your sites.');
      if (building.fbiClosedWeek != null) return finishOrder(w, order, 'The business was closed by the FBI.');
      if (!managerCandidates(team, actors).length)
        return finishOrder(w, order, `No hood was free to run ${placeName(w, building)}.`);
      if (building.managerId != null) {
        const old = w.people[building.managerId];
        if (old) {
          old.buildingId = null;
          old.pos = buildingDoor(w, building);
          sendHome(w, old);
          if (team.memberIds.length < 9) {
            team.memberIds.push(old.id);
            old.teamId = team.id;
          } else {
            gang.poolIds.push(old.id);
          }
        }
        building.managerId = null;
      }
      assignManager(w, team, building, actors);
      say(`New management installed at ${placeName(w, building)}.`);
      break;
    }

    case 'collectProtection': {
      if (!building || building.protection?.gangId !== gang.id) return;
      if (building.state !== 'trading') {
        miss(`${placeName(w, building)} is closed — nothing to collect.`);
        return;
      }
      const payer = building.ownerPersonId != null ? w.people[building.ownerPersonId] : null;
      const hostile = !!w.cityLayout?.original && !!payer && payer.status !== 'dead' && effectiveHostility(payer, gang.id) >= 180;
      if (hostile) shiftAttitude(payer!, gang.id, 16, 0);
      if (building.protection.refusing || hostile) {
        building.protection.refusedWeek = w.week;
        if (payer) ensureOwnerRelative(w, rng, payer);
        refused(`${w.people[building.ownerPersonId ?? -1]?.name ?? 'The owner'} refused to pay.`, building);
        if (!hostile && payer && w.cityLayout?.original) squealIfAbove200(w, gang, payer, building, here);
        reportToGang(
          w,
          gang.id,
          'failed',
          `${payer ? `${payer.name} at ` : ''}${placeName(w, building)} refused to pay protection.`,
          here,
          payer?.id ?? lead.id,
          undefined,
          building.id,
        );
        return;
      }
      if (building.protection.collectedWeek === w.week) {
        miss(`${placeName(w, building)} has already paid this week.`);
        return;
      }
      const take = building.protection.weekly;
      building.protection.collectedWeek = w.week;
      delete building.uncollectedWeeks;
      receiveOrderCash(w, gang, order, 'protection', take);
      building.protection.grievance = Math.max(0, building.protection.grievance - 0.4);
      say(`Collected $${take.toLocaleString('en-US')} from ${placeName(w, building)}.`);
      break;
    }

    case 'adjustProtection': {
      if (!building || building.protection?.gangId !== gang.id) return;
      const level = order.opts.protectionLevel ?? 1;
      const newWeekly = Math.round(building.protection.base * Math.max(0, Math.min(2, level)));
      const owner = building.ownerPersonId != null ? w.people[building.ownerPersonId] : null;
      const increase = newWeekly - building.protection.weekly;
      building.protection.weekly = newWeekly;
      if (owner) {
        opinionShift(owner, gang.id, -increase / 40, w.cityLayout?.original ? NO_ORIGINAL_CHANNEL : undefined);
        if (increase > 0) building.protection.grievance += increase / building.protection.base;
        else building.protection.grievance = Math.max(0, building.protection.grievance - 1);
      }
      say(`Protection at ${placeName(w, building)} set to $${newWeekly.toLocaleString('en-US')}.`);
      break;
    }

    case 'export': {
      const cargo = order.exportDelivery;
      if (cargo) {
        const terminal = w.buildings[cargo.terminalId];
        if (!isExportTerminal(terminal)) return finishOrder(w, order, 'The export terminal has closed.');
        const gross = Math.round((cargo.goods.liquor * 26 + cargo.goods.stolen * 34 + cargo.goods.counterfeit * 900) * cargo.rate);
        for (const v of cargoVehicles(w, order.id)) delete v.cargo;
        delete order.exportDelivery;
        const embargo =
          cargo.goods.liquor > 0 || cargo.goods.stolen > 0
            ? activeEmbargoControllerAgainst(w, gang.id)
            : null;
        if (embargo) {
          const controller = w.gangs[embargo.controllerGangId];
          const cut = Math.round(gross * UNION_EMBARGO_TARIFF);
          const net = Math.max(0, gross - cut);
          if (controller && !controller.eliminated && cut > 0) {
            receiveCash(w, controller, 'illegal', cut);
            if (controller.isPlayer) {
              reportToGang(
                w,
                controller.id,
                'waiting',
                `Your waterfront union embargo skimmed $${cut.toLocaleString('en-US')} off ${gang.name}'s ${placeName(w, terminal)} shipment!`,
                buildingDoor(w, terminal),
                null,
                undefined,
                terminal.id,
              );
            }
          }
          receiveOrderCash(w, gang, order, 'illegal', net);
          const embargoMsg = `Dockers' union embargoed your shipment — ${controller?.name ?? 'a rival union'} skimmed $${cut.toLocaleString('en-US')} off the pier!`;
          say(`Exported goods through ${placeName(w, terminal)} for $${net.toLocaleString('en-US')} after $${cut.toLocaleString('en-US')} union pier tariff.`);
          say(embargoMsg);
          reportToGang(w, gang.id, 'failed', embargoMsg, buildingDoor(w, terminal), lead.id, undefined, terminal.id);
        } else {
          receiveOrderCash(w, gang, order, 'illegal', gross);
          say(`Exported goods through ${placeName(w, terminal)} for $${gross.toLocaleString('en-US')}.`);
        }
        if (!order.targetPaid) { order.completedTargets++; order.targetPaid = true; }
        const warehouse = w.buildings[cargo.warehouseId];
        if (warehouse?.ownerGangId === gang.id && warehouse.typeId === 'warehouse' && warehouse.state !== 'destroyed' &&
          Object.entries(order.exportPending?.goods ?? {}).some(([k, n]) => n > 0 && warehouse.stock[k as keyof typeof warehouse.stock] > 0)) {
          order.state = 'travelling'; for (const a of actors) setDestination(w, a, buildingDoor(w, warehouse));
          say('Returning for the remaining export goods.');
        } else delete order.exportPending;
        break;
      }
      if (!building || building.ownerGangId !== gang.id || building.typeId !== 'warehouse' || building.state === 'destroyed')
        return finishOrder(w, order, 'You need a warehouse of your own to export from.');
      const terminal = nearestExportTerminal(w, buildingDoor(w, building));
      if (!terminal) return finishOrder(w, order, 'Neither the docks nor the railroad terminal is open.');
      const freight = orderVehicles(w, actors).filter(v => canCarryBulkCargo(v.kind));
      if (!freight.length) return finishOrder(w, order, 'No truck or panel van reached the warehouse. Export was cancelled.');
      const rate = 1;
      const liquor = building.stock.liquor;
      const stolen = building.stock.stolen;
      const counterfeit = building.stock.counterfeit;
      const gross = Math.round((liquor * 26 + stolen * 34 + counterfeit * 900) * rate);
      if (gross <= 0) {
        if (order.targetPaid) { say('Nothing was left to export.'); delete order.exportPending; break; }
        return finishOrder(w, order, 'The warehouse was empty.');
      }
      let room = freight.reduce((sum, v) => sum + VEHICLES[v.kind].cargo, 0);
      order.exportPending ??= { warehouseId: building.id, goods: { ...building.stock } };
      const goods = { liquor: 0, stolen: 0, counterfeit: 0 };
      for (const kind of ['counterfeit', 'stolen', 'liquor'] as const) {
        goods[kind] = Math.min(building.stock[kind], order.exportPending.goods[kind], room);
        building.stock[kind] -= goods[kind];
        order.exportPending.goods[kind] -= goods[kind];
        room -= goods[kind];
      }
      if (!Object.values(goods).some(n => n > 0)) return finishOrder(w, order, 'Nobody can carry the export goods.');
      const vehicleKeys = loadCargo(w, order, actors, building, goods, 'export');
      order.exportDelivery = { warehouseId: building.id, terminalId: terminal.id, goods, rate, vehicleKeys };
      order.state = 'travelling';
      for (const a of actors) setDestination(w, a, buildingDoor(w, terminal));
      say(`Loaded export goods; delivering to ${placeName(w, terminal)}.`);
      break;
    }

    case 'donate': {
      if (!building || !donationTarget(building)) return finishOrder(w, order, 'No charity there.');
      const blk = w.blocks[building.blockId];
      const amount = order.opts.amount ?? donationAmount(w, building);
      if (!Number.isFinite(amount) || amount <= 0) return finishOrder(w, order, 'No donation was offered.');
      if (!spend(w, gang, amount)) return finishOrder(w, order, 'You could not spare the money.');
      const impact = (amount / 1000) * (1 + blk.squalor / 60);
      shiftLocalOpinion(w, here, 90, gang.id, Math.min(18, impact * 4));
      gang.goodwill = Math.min(40, gang.goodwill + Math.min(4, impact));
      say(`Donated $${amount.toLocaleString('en-US')} to ${placeName(w, building)}.`);
      addNews(w, { section: 'charity', kind: 'donation', buildingId: building.id, amount,
        headline: 'CHARITY THANKS ITS BENEFACTORS',
        body: `${placeName(w, building)} thanked ${gang.name} for a donation of $${amount.toLocaleString('en-US')} to help local families.`,
        gangId: gang.id });
      break;
    }

    case 'explore': {
      if (!building) return;
      building.knowledge[gang.id] = Math.max(building.knowledge[gang.id] ?? 0, 3);
      let uncoveredOfficeId: ID | null = building.typeId === 'office' ? building.id : null;
      if (building.hidesId != null) {
        const hidden = w.buildings[building.hidesId];
        if (hidden && hidden.ownerGangId !== gang.id) {
          const found = roll(rng, actors, ['stealth', 'intelligence'], 0.35 + hidden.cover * 0.4);
          if (found) {
            hidden.knowledge[gang.id] = 3;
            if (hidden.typeId === 'office') uncoveredOfficeId = hidden.id;
            say(`Found a ${buildingName(w, hidden.id)} behind ${placeName(w, building)}.`);
            reportToGang(w, gang.id, 'waiting', `Your hoods uncovered a hidden ${buildingName(w, hidden.id)}.`, here, lead.id);
          }
        }
      }
      if (uncoveredOfficeId != null) {
        const safeHouse = w.buildings[uncoveredOfficeId];
        for (const p of peopleList(w)) {
          if (
            p.gangId === gang.id &&
            p.status === 'kidnapped' &&
            p.captivity?.stage === 'held' &&
            p.captivity.officeId === uncoveredOfficeId
          ) {
            p.captivity.rivalDiscovered = true;
            if (safeHouse?.ownerGangId != null) {
              p.captivity.knownCaptorGangId = safeHouse.ownerGangId;
            }
            reportToGang(
              w,
              gang.id,
              'waiting',
              `Your scouts traced ${p.name} to ${placeName(w, safeHouse)}! A rescue raid can bring them home.`,
              buildingDoor(w, safeHouse),
              p.id,
              undefined,
              safeHouse.id,
              'kidnap',
            );
          }
        }
      }
      if (building.ownerGangId != null && building.ownerGangId !== gang.id) {
        const mgr = building.managerId != null ? w.people[building.managerId] : null;
        if (mgr && !gang.knownPeople.includes(mgr.id)) gang.knownPeople.push(mgr.id);
      }
      const holder = building.ownerGangId != null ? w.gangs[building.ownerGangId] : null;
      const payee = building.protection ? w.gangs[building.protection.gangId] : null;
      const standing = holder
        ? `owned by ${holder.id === gang.id ? 'you' : holder.name}`
        : payee
          ? `paying $${building.protection!.weekly.toLocaleString('en-US')} a week to ${payee.id === gang.id ? 'you' : payee.name}`
          : 'paying nobody';
      say(`Looked over ${placeName(w, building)}: ${standing}.`);
      break;
    }

    case 'recruit': {
      if (!building) return;
      const kind = typeOf(building)?.recruit;
      if (!kind) return;
      const seeking = (p: Person, at: number) => p.gangId == null && p.status === 'active' && p.buildingId === at && p.role === kind;
      let candidates = peopleList(w).filter((p) => seeking(p, building.id));
      if (!candidates.length && building.typeId === 'tradeUnion' && kind === 'hood') {
        for (let i = 0; i < 2; i++) {
          const spawned = createPerson(w, rng, 'hood', { ...w.lots[building.lotId].center }, {
            quality: 1.15,
            buildingId: building.id,
          });
          spawned.payDemand = hoodPayDemand(spawned, 'hood');
          candidates.push(spawned);
        }
      }
      if (!candidates.length) {
        const atCenter = w.lots[building.lotId].center;
        const elsewhere = allBuildings(w)
          .filter(
            (b) =>
              b.id !== building.id &&
              b.state === 'trading' &&
              typeOf(b)?.recruit === kind &&
              peopleList(w).some((p) => seeking(p, b.id)),
          )
          .sort((a, b) => dist(w.lots[a.lotId].center, atCenter) - dist(w.lots[b.lotId].center, atCenter))[0];
        say(
          elsewhere
            ? `Nobody worth hiring at ${placeName(w, building)} — word is there are people looking for work at ${placeName(w, elsewhere)}.`
            : `Nobody worth hiring at ${placeName(w, building)}.`,
        );
        return;
      }
      const persuaded = roll(rng, actors, ['intelligence'], 0.25);
      if (!persuaded) {
        miss(`Nobody at ${placeName(w, building)} was interested.`);
        return;
      }
      const take = rng.int(1, Math.min(3, candidates.length));
      const veteranUnionPerks =
        kind === 'hood' &&
        (building.typeId === 'labourExchange' || building.typeId === 'docks' || building.typeId === 'tradeUnion') &&
        controlledUnionsOf(w, gang.id).length > 0;
      let added = 0;
      for (let i = 0; i < take; i++) {
        const c = candidates[i];
        if (!gang.recruitIds.includes(c.id)) {
          if (veteranUnionPerks) {
            c.skills.driving = Math.min(5, Math.round((c.skills.driving + UNION_RECRUIT_SKILL_BONUS) * 10) / 10);
            c.skills.intimidation = Math.min(5, Math.round((c.skills.intimidation + UNION_RECRUIT_SKILL_BONUS) * 10) / 10);
            c.skills.firearms = Math.min(5, Math.round((c.skills.firearms + UNION_RECRUIT_SKILL_BONUS) * 10) / 10);
          }
          gang.recruitIds.push(c.id);
          added++;
        }
      }
      say(added ? `${added} ${kind === 'hood' ? 'hood(s)' : kind + '(s)'} willing to work for you.` : 'Nobody new was willing to work for you.');
      break;
    }

    case 'bribe': {
      if (!victim) return finishOrder(w, order, 'The target could not be found.');
      const cost = order.opts.amount ?? Math.round(300 + victim.skills.intelligence * 260);
      if (!spend(w, gang, cost)) return finishOrder(w, order, 'You could not cover the bribe.');
      const courtTargets = Object.values(w.cases).filter(c => c.gangId === gang.id &&
        (c.status === 'awaiting' || c.status === 'onTrial') &&
        (c.witnessIds.includes(victim.id) || c.jurorIds.includes(victim.id)));
      const nowMin = campaignMinute(w);
      const policeWitnessFiles = w.crimes.filter(cr =>
        (cr.gangId === gang.id || (cr.police?.suspectId != null && w.people[cr.police.suspectId]?.gangId === gang.id)) &&
        cr.reported &&
        (cr.reportedAt == null || cr.reportedAt <= nowMin) &&
        cr.police != null &&
        cr.police.stage !== 'closed' &&
        cr.police.stage !== 'charged' &&
        activeCaseStatements(w, cr).some(s => s.witnessId === victim.id));
      const targetSite = building ?? (victim.buildingId != null ? w.buildings[victim.buildingId] : undefined);
      const door = targetSite ? buildingDoor(w, targetSite) : here;
      const officerAtDoor = peopleList(w).find(p => {
        if (p.status !== 'active' || (p.role !== 'police' && p.role !== 'fbi') ||
            p.bribedBy != null || onGangPayroll(p, gang.id)) return false;
        if (p.role === 'police' ? !policeOnDuty(w, p) : isWeekend(w)) return false;
        return (targetSite != null && p.buildingId === targetSite.id) || (p.buildingId == null && dist(p.pos, door) <= 7);
      });
      const accepted = roll(rng, actors, ['intelligence'], 0.2 + Math.max(0, -(victim.opinion[gang.id] ?? 0)) / 200);
      if (accepted) {
        victim.bribedBy = gang.id;
        opinionShift(victim, gang.id, Math.min(100, (victim.opinion[gang.id] ?? 0) + 35) - (victim.opinion[gang.id] ?? 0), NO_ORIGINAL_CHANNEL);
        for (const c of courtTargets) {
          if (c.witnessIds.includes(victim.id) && !c.bribedWitnessIds?.includes(victim.id))
            (c.bribedWitnessIds ??= []).push(victim.id);
          if (c.jurorIds.includes(victim.id) && !c.bribedJurorIds?.includes(victim.id))
            (c.bribedJurorIds ??= []).push(victim.id);
        }
        if (policeWitnessFiles.length > 0) {
          for (const cr of policeWitnessFiles) {
            for (const s of cr.police?.statements ?? []) {
              if (s.witnessId === victim.id) s.withdrawn = true;
            }
            refreshCaseIdentity(w, cr);
          }
          refreshPoliceWanted(w);
        }
        if (courtTargets.length > 0 || officerAtDoor != null) {
          recordCrime(w, rng, {
            gangId: gang.id,
            perpetratorId: lead.id,
            type: 'bribe',
            pos: here,
            buildingId: targetSite?.id ?? null,
            victimId: victim.id,
            suppressVictimReport: true,
          });
        }
        say(`${victim.name} took the money.`);
      } else {
        opinionShift(victim, gang.id, -10, NO_ORIGINAL_CHANNEL);
        miss(`${victim.name} refused the money.`);
        if (courtTargets.length > 0 || policeWitnessFiles.length > 0 || officerAtDoor != null) {
          recordCrime(w, rng, {
            gangId: gang.id,
            perpetratorId: lead.id,
            type: 'bribe',
            pos: here,
            buildingId: targetSite?.id ?? null,
            victimId: victim.id,
          });
        }
      }
      break;
    }

    case 'intimidate': {
      const target = victim ?? (building?.ownerPersonId != null ? w.people[building.ownerPersonId] : null);
      if (building && isBuildingOnStrike(w, building) && (building.ownerGangId === gang.id || !target)) {
        const broke = rng.chance(orderChance(actors, 'intimidate', loadout, 0.2));
        if (broke) {
          breakWildcatStrikeByForce(w, building);
          say(`Broke the wildcat picket line outside ${placeName(w, building)}.`);
          reportToGang(w, gang.id, 'waiting', `Your crew broke up the wildcat picket line outside ${placeName(w, building)}.`, here, lead.id, undefined, building.id);
        } else {
          miss(`The picket line outside ${placeName(w, building)} held its ground.`);
        }
        break;
      }
      if (!target) return;
      const success = rng.chance(orderChance(actors, 'intimidate', loadout, 0.25 + Math.max(0, -(target.opinion[gang.id] ?? 0)) / 220));
      const door = building ? buildingDoor(w, building) : here;
      const officerAtDoor = peopleList(w).find(p => {
        if (p.status !== 'active' || (p.role !== 'police' && p.role !== 'fbi') ||
            p.bribedBy != null || onGangPayroll(p, gang.id)) return false;
        if (p.role === 'police' ? !policeOnDuty(w, p) : isWeekend(w)) return false;
        return (building != null && p.buildingId === building.id) || (p.buildingId == null && dist(p.pos, door) <= 7);
      });
      let shouldRecordCrime = officerAtDoor != null;
      if (!success && !shouldRecordCrime && target.status === 'active') {
        const influenceBlock = building ? (w.blocks[building.blockId]?.layout?.mergedInto ?? building.blockId) : null;
        const influence = influenceBlock != null && claimedTerritoryBlocks(w, gang.id).has(influenceBlock);
        const squeal = ownerSquealLevel(target, gang.id, influence);
        const squealChance = Math.max(0.12, Math.min(0.30, 0.12 + Math.max(0, squeal - 80) / 700));
        shouldRecordCrime = rng.chance(squealChance);
      }
      if (shouldRecordCrime) {
        recordCrime(w, rng, {
          gangId: gang.id,
          perpetratorId: lead.id,
          type: 'intimidate',
          pos: here,
          buildingId: building?.id ?? null,
          victimId: target.id,
        });
      }
      if (success) {
        if (building?.protection?.gangId === gang.id) {
          building.protection.refusing = false;
          building.protection.grievance = 0;
        }
        const premises = target.buildingId != null ? w.buildings[target.buildingId] : building;
        const premisesGang = premises ? premises.ownerGangId ?? premises.protection?.gangId ?? null : null;
        const cowed = premisesGang == null || premisesGang === gang.id;
        opinionShift(target, gang.id, -6, target.role === 'owner' ? (cowed ? { hostility: -32, fear: 32 } : { hostility: 0, fear: 0 })
          : ['citizen', 'clergy', 'reporter'].includes(target.role) ? { hostility: 0, fear: 10 } : { hostility: 0, fear: 0 });
        for (const c of w.cases ? Object.values(w.cases) : []) {
          const i = c.witnessIds.indexOf(target.id);
          if (i >= 0 && c.gangId === gang.id) c.witnessIds.splice(i, 1);
        }
        say(`${target.name} has seen sense.`);
        if (building && breakWildcatStrikeByForce(w, building)) {
          say(`Broke the wildcat picket line outside ${placeName(w, building)}.`);
        }
        if (building && !building.protection && isValidAreaTarget(w, gang.id, 'intimidate', building)) signUp(building);
      } else {
        opinionShift(target, gang.id, -16, { hostility: 0, fear: 0 });
        if (building) refused(`${target.name} would not be moved.`, building);
        else miss(`${target.name} would not be moved.`);
      }
      break;
    }

    case 'pressureWitness': {
      if (!victim) return finishOrder(w, order, 'The witness could not be found.');
      const nowMin = campaignMinute(w);
      const cases = Object.values(w.cases).filter(c => c.gangId === gang.id &&
        ['awaiting', 'onTrial'].includes(c.status) && c.witnessIds.includes(victim.id) &&
        !c.bribedWitnessIds?.includes(victim.id) && !c.silencedWitnessIds?.includes(victim.id));
      const openCrimeFiles = w.crimes.filter(cr =>
        (cr.gangId === gang.id || (cr.police?.suspectId != null && w.people[cr.police.suspectId]?.gangId === gang.id)) &&
        cr.reported &&
        (cr.reportedAt == null || cr.reportedAt <= nowMin) &&
        cr.police != null &&
        cr.police.stage !== 'closed' &&
        cr.police.stage !== 'charged' &&
        activeCaseStatements(w, cr).some(s => s.witnessId === victim.id));
      if (!cases.length && !openCrimeFiles.length) {
        return finishOrder(w, order, `${victim.name} is no longer due to testify.`);
      }
      const targetSite = building ?? (victim.buildingId != null ? w.buildings[victim.buildingId] : undefined);
      const crime = recordCrime(w, rng, {
        gangId: gang.id,
        perpetratorId: lead.id,
        type: 'pressureWitness',
        pos: victim.pos,
        buildingId: targetSite?.id ?? null,
        victimId: victim.id,
        suppressVictimReport: true,
      });
      const fileWitnessTamperingComplaint = () => {
        crime.reported = true;
        crime.reportedAt ??= nowMin;
        if (!crime.witnesses.includes(victim.id)) crime.witnesses.push(victim.id);
        const file = ensurePoliceFile(w, crime, victim.pos);
        if (!file.statements.some(s => s.witnessId === victim.id)) {
          file.statements.push({
            witnessId: victim.id,
            observation: 'face',
            suspectId: lead.id,
            confidence: 84,
            reliability: Math.round(65 + victim.skills.intelligence * 5),
            observedAt: nowMin,
            reportedAt: nowMin,
            description: 'Witness reported being threatened not to testify.',
          });
        }
        refreshCaseIdentity(w, crime);
        refreshPoliceWanted(w);
      };
      if (roll(rng, actors, ['intimidation', 'stealth'], .3 + Math.max(0, -(victim.opinion[gang.id] ?? 0)) / 240)) {
        const linkedCrimeIds = new Set<number>(openCrimeFiles.map(cr => cr.id));
        for (const c of cases) {
          if (!c.silencedWitnessIds?.includes(victim.id)) (c.silencedWitnessIds ??= []).push(victim.id);
          if (c.sourceCrimeId != null) linkedCrimeIds.add(c.sourceCrimeId);
          for (const cid of c.companionCrimeIds ?? []) linkedCrimeIds.add(cid);
        }
        for (const cid of linkedCrimeIds) {
          const cr = w.crimes.find(item => item.id === cid);
          if (!cr?.police) continue;
          for (const s of cr.police.statements) {
            if (s.witnessId === victim.id) s.withdrawn = true;
          }
          const linkedCourt = cases.find(c => c.sourceCrimeId === cr.id);
          refreshCaseIdentity(w, cr, linkedCourt);
          if (linkedCourt) {
            linkedCourt.strength = caseEvidenceStrength(w, cr, linkedCourt);
          }
        }
        refreshPoliceWanted(w);
        opinionShift(victim, gang.id, -12, { hostility: 4, fear: 22 });
        say(`${victim.name} agreed not to testify.`);
        if (rng.chance(.12)) {
          fileWitnessTamperingComplaint();
          gang.evidence = Math.min(100, gang.evidence + 2);
          say(`${victim.name} still reported the threat to police.`);
        }
      } else {
        fileWitnessTamperingComplaint();
        gang.evidence = Math.min(100, gang.evidence + 5);
        for (const c of cases) c.strength = Math.min(100, c.strength + 6);
        miss(`${victim.name} refused and reported the threat to police.`);
      }
      break;
    }

    case 'extort': {
      if (!building) return;
      if (building.protection) {
        miss(`${placeName(w, building)} already pays somebody.`);
        return;
      }
      if (!isValidAreaTarget(w, gang.id, 'extort', building)) {
        miss(`${placeName(w, building)} is no longer available to extort.`);
        return;
      }
      const owner = building.ownerPersonId != null ? w.people[building.ownerPersonId] : null;
      const success = rng.chance(extortSuccessChance(w, gang.id, actors, loadout, building, owner, here));
      if (!success && owner && !w.cityLayout?.original) opinionShift(owner, gang.id, -18, { hostility: 0, fear: 0 });
      const influenceBlock = w.blocks[building.blockId]?.layout?.mergedInto ?? building.blockId;
      const influence = claimedTerritoryBlocks(w, gang.id).has(influenceBlock);
      const squeal = owner ? ownerSquealLevel(owner, gang.id, influence) : 140;
      const distance = distanceToTerritory(w, gang.id, here);
      const door = buildingDoor(w, building);
      const officerAtDoor = !success ? peopleList(w).find(p => {
        if (p.status !== 'active' || (p.role !== 'police' && p.role !== 'fbi') ||
            p.bribedBy != null || onGangPayroll(p, gang.id)) return false;
        if (p.role === 'police' ? !policeOnDuty(w, p) : isWeekend(w)) return false;
        return p.buildingId === building.id || p.buildingId == null && dist(p.pos, door) <= 7;
      }) : undefined;
      const baseSquealChance = squeal > 200 ? 0.42
        : influence || distance <= 90 ? 0.08
          : Math.max(0.08, Math.min(0.28, (squeal - 80) / 500));
      const crewDeterrent = squeal > 200 || influence || distance <= 90 ? 0
        : actors.length >= 2 || actors.some(actor => loadout.has(actor.id)) ? 0.05 : 0;
      const ownerSquealed = !success && owner?.status === 'active' &&
        rng.chance(Math.max(0.03, baseSquealChance - crewDeterrent));
      const extortCrime = !success && (ownerSquealed || officerAtDoor) ? recordCrime(w, rng, {
        gangId: gang.id,
        perpetratorId: lead.id,
        type: 'extort',
        pos: here,
        buildingId: building.id,
        victimId: owner?.id ?? null,
      }) : null;
      if (success) {
        if (owner) opinionShift(owner, gang.id, -8, { hostility: -16, fear: 16 });
        signUp(building);
      } else {
        if (ownerSquealed && owner && extortCrime) {
          recordSqueal(w, gang.id, owner);
          gang.evidence = Math.min(100, gang.evidence + 3);
          reportToGang(w, gang.id, 'police', `${owner.name} squealed to the police about your hoods.`, here, owner.id, undefined, building.id);
          const nowMin = campaignMinute(w);
          extortCrime.reported = true;
          extortCrime.reportedAt ??= nowMin;
          if (!extortCrime.witnesses.includes(owner.id)) extortCrime.witnesses.push(owner.id);
          const file = ensurePoliceFile(w, extortCrime, here);
          const existing = file.statements.find(s => s.witnessId === owner.id);
          if (existing) {
            existing.observation = 'face';
            existing.suspectId = lead.id;
            existing.confidence = Math.max(existing.confidence, 82);
            existing.reliability = Math.max(existing.reliability, 78);
            existing.reportedAt ??= nowMin;
          } else {
            file.statements.push({
              witnessId: owner.id,
              observation: 'face',
              suspectId: lead.id,
              confidence: 82,
              reliability: 78,
              observedAt: nowMin,
              reportedAt: nowMin,
              description: 'Premises owner identified the extortionist who demanded protection money.',
            });
          }
          addCaseEvidence(w, extortCrime, {
            kind: 'informant',
            strength: 18,
            personId: lead.id,
            witnessId: owner.id,
            buildingId: building.id,
            collectedAt: nowMin,
            note: `Sworn extortion complaint by owner ${owner.id} at ${building.id}`,
          });
        } else if (officerAtDoor && extortCrime) {
          reportToGang(
            w,
            gang.id,
            'police',
            `An officer witnessed the refused extortion at ${placeName(w, building)}.`,
            here,
            officerAtDoor.id,
            undefined,
            building.id,
          );
        }
        if (!building.extortRefusedBy?.includes(gang.id)) (building.extortRefusedBy ??= []).push(gang.id);
        if (owner) ensureOwnerRelative(w, rng, owner);
        refused(`${placeName(w, building)} refused your protection.`, building);
        reportToGang(
          w,
          gang.id,
          'failed',
          `${owner ? `${owner.name} at ` : ''}${placeName(w, building)} refused your protection demand.`,
          here,
          owner?.id ?? lead.id,
          undefined,
          building.id,
        );
      }
      break;
    }

    default:
      break;
  }
  observeTargetRace(w, [gang.id]);
  return ctx.getMissed();
}
