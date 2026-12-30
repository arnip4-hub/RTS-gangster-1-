import { FULL_WEEK_MINUTES, weekDuration } from '../calendar';
import { hasUndisclosedWitnessLinkAgainstGang, isDisclosedActionableWitness } from '../caseEvidence';
import { freeCaptive } from '../captivity';
import { donationAmount, donationTarget } from '../charity';
import { newId } from '../citygen';
import { ORDERS } from '../constants';
import { BUILDING_BY_ID } from '../data/buildings';
import {
  estimateMinutes,
  expandTargets,
  fitsWeek,
  huntStops,
  isValidAreaTarget,
  nearestOffice,
  premisesAskingPrice,
  releaseGuardPost,
  weekCharge,
  whereaboutsUnknown,
} from '../execution';
import { orderAreaStops } from '../orderTargets';
import { addMessage } from '../events';
import { recoverExportGoods } from '../exportGoods';
import { isStorageSite } from '../goodsStorage';
import { clearDestination } from '../movement';
import { kidnappableBy } from '../officialFamilies';
import { crewDriveBySeatCapacity, crewHasFirearm, orderStaffing } from '../orderStaffing';
import { centreLotNeedsFront, purchasablePremisesType } from '../premises';
import { cancelTramTrip } from '../tramCommute';
import { alight, releaseTransportOrder, sendHome } from '../transport';
import type { Building, ID, Order, OrderOptions, OrderType, Team, Vec2, WorldState } from '../types';
import { roadPosition } from '../vehicleNavigation';
import { allBuildings, buildingsOfBlock, CENTRE_LOT, dist } from '../world';
import { BUY_REACH_BLOCKS, CENTRE_LOT_NEEDS_FRONT, nearTerritory } from './resourcesApi';
import { fail, ok, validPoint, type ApiResult } from './types';

export function defaultOptions(overrides: Partial<OrderOptions> = {}): OrderOptions {
  return {
    repeat: false,
    isPublic: false,
    priority: false,
    manpower: 1,
    wait: false,
    preferredHoodId: null,
    ...overrides,
  };
}

export interface IssueOrderInput {
  teamId: ID;
  type: OrderType;
  buildingIds?: ID[];
  blockIds?: ID[];
  personId?: ID | null;
  pos?: Vec2 | null;
  opts?: Partial<OrderOptions>;
  /** The queued order this one replaces (Edit Order): its own site is not a duplicate. */
  replacingOrderId?: ID;
  /** Force an RTS street hunt even if the target's name is in `knownPeople` when current whereabouts are unknown. */
  forceHunt?: boolean;
}

/** Orders that cannot be active twice at the same site. A new attempt is
 * allowed once the first order has finished, failed or been cancelled. */
const ONE_PER_SITE: ReadonlySet<OrderType> = new Set<OrderType>([
  'extort', 'collectProtection', 'raid', 'smashUp', 'driveBy', 'torch', 'bomb', 'buyPremises', 'setUpBusiness', 'runBusiness',
]);

/** This gang already has an order of this kind on the books for the site. */
export function siteAlreadyOrdered(w: WorldState, gangId: ID, type: OrderType, buildingId: ID, ignoreOrderId?: ID): boolean {
  if (!ONE_PER_SITE.has(type)) return false;
  for (const o of Object.values(w.orders)) {
    if (o.gangId !== gangId || o.type !== type || o.id === ignoreOrderId || o.isStreetOrder) continue;
    if (o.state !== 'queued' && o.state !== 'travelling' && o.state !== 'executing' && o.state !== 'waiting') continue;
    if (type === 'collectProtection') {
      if (o.targetBuildingIds.slice(Math.max(0, o.cursor)).includes(buildingId)) return true;
      continue;
    }
    if (o.targetBuildingIds.includes(buildingId)) return true;
  }
  return false;
}

export function validBuildingTarget(w: WorldState, gangId: ID, type: OrderType, b: Building, opts: OrderOptions): boolean {
  if (b.state === 'destroyed') return false;
  switch (type) {
    case 'buyPremises':
      return b.ownerGangId == null && purchasablePremisesType(b) && !centreLotNeedsFront(w, gangId, b);
    case 'setUpBusiness': {
      if (b.isHQ || b.discovered || b.fbiClosedWeek != null) return false;
      const business = opts.businessTypeId ? BUILDING_BY_ID[opts.businessTypeId] : null;
      if (b.ownerGangId !== gangId || !business || business.cls === 'municipal' || business.cls === 'empty') return false;
      const isCentre = w.lots[b.lotId]?.index === CENTRE_LOT;
      if (business.cls !== 'illegal') return !isCentre;
      // Direct back-room setup: open an illegal operation directly inside any owned trading legal building.
      if (!isCentre) {
        return b.state === 'trading' &&
          ['commercial', 'industrial', 'tenement', 'charity'].includes(b.cls) &&
          b.hidesId == null;
      }
      // Legacy centre-lot setup (kept for existing saves & tests).
      const front = opts.frontBuildingId != null ? w.buildings[opts.frontBuildingId] : null;
      return !!front && !front.isHQ && front.ownerGangId === gangId && front.blockId === b.blockId && front.state === 'trading' &&
        ['commercial', 'industrial', 'tenement', 'charity'].includes(front.cls) && (front.hidesId == null || front.hidesId === b.id);
    }
    case 'export': return b.ownerGangId === gangId && b.typeId === 'warehouse';
    case 'runBusiness': return b.ownerGangId === gangId && b.cls !== 'empty' && b.fbiClosedWeek == null;
    case 'guardBusiness': return b.cls !== 'empty' && (b.ownerGangId === gangId || b.protection?.gangId === gangId);
    case 'donate': return donationTarget(b);
    case 'driveBy':
      return (
        b.cls !== 'empty' &&
        b.cls !== 'municipal' &&
        b.ownerGangId !== gangId &&
        b.protection?.gangId !== gangId
      );
    default: return b.cls !== 'empty';
  }
}

/** Pure draft shared by the job card and accepted orders. No IDs or time are consumed. */
export function previewOrder(w: WorldState, gangId: ID, input: IssueOrderInput): Order | null {
  return draftOrder(w, gangId, input, false);
}

function draftOrder(w: WorldState, gangId: ID, input: IssueOrderInput, acceptExplicitCollection: boolean): Order | null {
  const gang = w.gangs[gangId], team = w.teams[input.teamId];
  if (!gang || !team || team.gangId !== gangId || !ORDERS[input.type]) return null;
  const def = ORDERS[input.type];
  const opts = defaultOptions(input.opts);
  const blockIds = [...new Set((input.blockIds ?? []).map(id => w.blocks[id]?.layout?.mergedInto ?? id))];
  const isPersonDriveBy = input.type === 'driveBy' && input.personId != null;
  const buildingIds = isPersonDriveBy ? [] : [...new Set(input.buildingIds ?? [])];
  const targetBuildingIds = expandTargets(w, gangId, input.type, blockIds, buildingIds, opts)
    .filter(id => {
      if (buildingIds.includes(id)) {
        return input.type !== 'collectProtection' || acceptExplicitCollection ||
          !siteAlreadyOrdered(w, gangId, input.type, id, input.replacingOrderId);
      }
      if (input.type === 'extort') {
        return !siteAlreadyOrdered(w, gangId, input.type, id, input.replacingOrderId);
      }
      if (input.type === 'collectProtection') {
        const site = w.buildings[id];
        return (
          !!site &&
          !siteAlreadyOrdered(w, gangId, 'collectProtection', id, input.replacingOrderId) &&
          site.protection?.collectedWeek !== w.week &&
          !site.protection?.refusing &&
          site.fbiClosedWeek == null
        );
      }
      return true;
    });
  const charity = w.buildings[targetBuildingIds[0]];
  if (input.type === 'donate' && opts.amount == null && charity && donationTarget(charity)) opts.amount = donationAmount(w, charity);
  const order: Order = {
    id: -1,
    gangId,
    teamId: team.id,
    type: input.type,
    targetBuildingIds,
    targetBlockIds: blockIds,
    targetPersonId: input.personId ?? null,
    targetPos: input.pos ? { ...input.pos } : null,
    opts,
    assignedIds: [],
    state: 'queued',
    cursor: 0,
    workLeft: 0,
    estimatedMinutes: 0,
    results: [],
    failReason: null,
    isStreetOrder: false,
    completedTargets: 0,
  };
  if ((def.target === 'person' || isPersonDriveBy) && order.targetPersonId != null) {
    const target = w.people[order.targetPersonId];
    if (target && (input.forceHunt || whereaboutsUnknown(gang, target))) {
      order.hunting = true;
      order.huntStopIds = huntStops(w, gangId);
    }
  }
  orderAreaStops(w, order);
  order.estimatedMinutes = estimateMinutes(w, team, order);
  return order;
}

export function issueOrder(w: WorldState, gangId: ID, input: IssueOrderInput): ApiResult {
  const gang = w.gangs[gangId];
  const team = w.teams[input.teamId];
  if (!gang || !team || team.gangId !== gangId) return fail('No such crew.');
  const lt = w.people[team.lieutenantId];
  if (!lt || lt.status === 'dead' || lt.status === 'jailed' || lt.status === 'kidnapped') {
    return fail('That lieutenant is not available. Promote somebody to take the crew.');
  }

  const def = ORDERS[input.type];
  if (!def) return fail('No such order.');
  if (input.type === 'hijack') {
    if (!allBuildings(w).some(b => b.ownerGangId === gangId && b.state === 'trading' && isStorageSite(b)))
      return fail('Own a working warehouse, haulage company or ice house before hijacking freight.');
    if (input.pos && dist(input.pos, roadPosition(w, input.pos)) > 22)
      return fail('Choose a roadside point where trucks can pass.');
  }
  if (input.type === 'export' && !team.vehicles.truck && !team.vehicles.panelVan) {
    return fail('Allocate a Truck or Panel Van to this crew before ordering Export.');
  }
  if (input.type === 'bomb' && !(team.weapons.explosives ?? 0) && !(gang.weapons.explosives ?? 0)) return fail('Buy explosives before ordering a Bomb.');
  const opts = defaultOptions(input.opts);
  if (input.type === 'driveBy') {
    const seats = crewDriveBySeatCapacity(team);
    if (seats <= 0) return fail('Allocate a Coupe, Speedster, Touring Sedan, or Armored Limousine to this crew before ordering a Drive-By.');
    if (!crewHasFirearm(team)) return fail('Arm this crew with firearms before ordering a Drive-By.');
    if (opts.manpower > seats) return fail(`This crew's cars only seat ${seats} shooter${seats === 1 ? '' : 's'} for a Drive-By.`);
  }
  if (!Number.isInteger(opts.manpower) || opts.manpower < 1) return fail('Choose a positive whole number of people.');
  if (opts.manpower > team.memberIds.length + 1) return fail(`${lt.name} has only ${team.memberIds.length + 1} people.`);
  if (opts.manpower > def.maxManpower) return fail(`${def.name} takes at most ${def.maxManpower} ${def.maxManpower === 1 ? 'person' : 'people'}.`);
  if (opts.preferredHoodId != null && opts.preferredHoodId !== team.lieutenantId && !team.memberIds.includes(opts.preferredHoodId)) {
    return fail('That person is not in this crew.');
  }
  const staffing = orderStaffing(w, team, { type: input.type, opts }, true);
  if (staffing.reason) return fail(staffing.reason);
  if (opts.amount != null && (!Number.isFinite(opts.amount) || opts.amount < 0)) return fail('Choose a valid amount.');
  if (input.type === 'donate' && opts.amount === 0) return fail('A donation must be greater than zero.');
  if (opts.protectionLevel != null && (!Number.isFinite(opts.protectionLevel) || opts.protectionLevel < 0 || opts.protectionLevel > 2)) return fail('Choose a protection rate between zero and double.');
  const isPersonDriveBy = input.type === 'driveBy' && input.personId != null;
  const buildingIds = isPersonDriveBy ? [] : [...new Set(input.buildingIds ?? [])];
  const blockIds = [...new Set((input.blockIds ?? []).map(id => w.blocks[id]?.layout?.mergedInto ?? id))];
  if (blockIds.some((id) => !w.blocks[id])) return fail('No such block.');
  if (buildingIds.some((id) => !w.buildings[id])) return fail('No such site.');
  if (def.target === 'building' && !isPersonDriveBy && (buildingIds.length !== 1 || !validBuildingTarget(w, gangId, input.type, w.buildings[buildingIds[0]], opts))) {
    const site = buildingIds.length === 1 ? w.buildings[buildingIds[0]] : null;
    if (input.type === 'buyPremises' && site && site.ownerGangId == null && purchasablePremisesType(site) && centreLotNeedsFront(w, gangId, site))
      return fail(CENTRE_LOT_NEEDS_FRONT);
    return fail(input.type === 'driveBy' ? 'Choose a rival building or outdoor target for a Drive-By.' : 'Choose a valid site for that order.');
  }
  if (def.target === 'building' && !isPersonDriveBy && siteAlreadyOrdered(w, gangId, input.type, buildingIds[0], input.replacingOrderId))
    return fail(`Another ${def.name} order already has that site this week.`);
  if (def.target === 'area' && buildingIds.some((id) => !isValidAreaTarget(w, gangId, input.type, w.buildings[id], opts))) {
    return fail('That site is not valid for this order.');
  }
  if (input.type === 'extort' && buildingIds.some(id => siteAlreadyOrdered(w, gangId, input.type, id, input.replacingOrderId)))
    return fail('An Extort order already targets that business. Wait for it to finish or cancel it first.');
  if (def.target === 'person' || isPersonDriveBy) {
    const target = input.personId != null ? w.people[input.personId] : null;
    if (!target || ['dead', 'jailed', 'kidnapped'].includes(target.status)) return fail('Choose an available target.');
    if (isPersonDriveBy && target.gangId === gangId) return fail('Choose a rival or non-gang street target.');
    if (input.type === 'kidnap' && !kidnappableBy(target, gangId)) return fail('Choose an active rival or civilian.');
    if (input.type === 'pressureWitness' && !isDisclosedActionableWitness(w, gangId, target.id)) {
      return fail(
        hasUndisclosedWitnessLinkAgainstGang(w, gangId, target.id)
          ? 'Have your lawyer inspect the police file (or bribe the DA) to confirm who is testifying first.'
          : 'Choose a named witness who still plans to testify in your open case.',
      );
    }
  }
  if (def.target === 'point' && !validPoint(w, input.pos)) return fail('Choose a place inside the city.');

  // Legacy planners can queue an explicit collection, which settles idempotently at the property.
  const order = draftOrder(w, gangId, { ...input, buildingIds, blockIds, opts }, w.phase === 'planning')!;
  const targetBuildingIds = order.targetBuildingIds;

  if (def.target === 'area' && !targetBuildingIds.length) {
    if (input.type === 'extort' && blockIds.some(id => buildingsOfBlock(w, w.blocks[id]).some(b =>
      isValidAreaTarget(w, gangId, 'extort', b) && siteAlreadyOrdered(w, gangId, 'extort', b.id, input.replacingOrderId)))) {
      return fail('Every available business there already has an Extort order.');
    }
    if (input.type === 'collectProtection' && blockIds.some(id => buildingsOfBlock(w, w.blocks[id]).some(b =>
      isValidAreaTarget(w, gangId, 'collectProtection', b)))) {
      return fail('Every protected business on that block has already paid, is refusing, or already has a crew assigned.');
    }
    return fail('Nothing there for that order.');
  }
  if (input.type === 'buyPremises') {
    const site = w.buildings[targetBuildingIds[0]];
    if (site && !nearTerritory(w, gangId, site.blockId, BUY_REACH_BLOCKS)) {
      return fail(`Too far from your territory: you can only buy within ${BUY_REACH_BLOCKS} blocks of it.`);
    }
  }

  const price = input.type === 'buyPremises' ? premisesAskingPrice(w, w.buildings[targetBuildingIds[0]])
    : input.type === 'setUpBusiness' ? BUILDING_BY_ID[opts.businessTypeId!]?.cost ?? 0
    : input.type === 'donate' ? order.opts.amount ?? 0
    : 0;
  if (price > gang.cash) return fail(`You cannot afford it: it costs $${Math.round(price).toLocaleString('en-US')}.`);

  if (opts.preferredHoodId != null && !def.wholeWeek) {
    const his = team.orderIds.map((id) => w.orders[id]).filter((o) => o && o.id !== input.replacingOrderId && o.state === 'queued' &&
      !ORDERS[o.type].wholeWeek && o.opts.preferredHoodId === opts.preferredHoodId)
      .reduce((sum, o) => sum + o.estimatedMinutes, 0);
    if (his + order.estimatedMinutes > weekDuration(w) * 1.02)
      return fail(`${w.people[opts.preferredHoodId]?.name ?? 'That person'} has not got the time for another job this week. Send somebody else, or let the lieutenant choose.`);
  }

  const charge = weekCharge(w, team, order);
  if (!fitsWeek(w, team, order, team.timeUsed)) {
    if (def.target === 'area' && targetBuildingIds.length > 1) {
      for (let k = targetBuildingIds.length - 1; k >= 1; k--) {
        const part = { ...order, targetBuildingIds: targetBuildingIds.slice(0, k), targetBlockIds: [] };
        part.estimatedMinutes = estimateMinutes(w, team, part);
        if (fitsWeek(w, team, part, team.timeUsed)) {
          return {
            ok: false,
            error: `${lt.name} has not got the time for all ${targetBuildingIds.length} sites — he could manage ${k} of them.`,
            suggestion: { buildingIds: part.targetBuildingIds, count: k, total: targetBuildingIds.length },
          };
        }
      }
    }
    return fail(
      `${lt.name} has not got the time. Reduce the area, add manpower, or leave it until next week.`,
    );
  }
  order.id = newId(w);
  w.orders[order.id] = order;
  team.orderIds.push(order.id);
  team.timeUsed += charge;
  if (w.options.tutorialId === 4 && gang.isPlayer && input.type === 'explore') {
    const targetBlocks = new Set(targetBuildingIds.map((id) => w.buildings[id]?.blockId));
    const targetsRival = allBuildings(w).some((building) => {
      const owner = building.ownerGangId ?? building.protection?.gangId;
      return targetBlocks.has(building.blockId) && building.cls !== 'empty' && building.state !== 'destroyed' &&
        owner != null && owner !== gangId && !!w.gangs[owner] && !w.gangs[owner].eliminated;
    });
    if (targetsRival) (w.tutorialActions ??= {}).rivalExplorationOrdered = true;
  }
  return ok(`${lt.name} accepted the order.`);
}

/**
 * When the crew has not got the time for every site picked, the farthest from
 * its office are left off until the rest fit the week.
 */
export function fitAreaToWeek(w: WorldState, gangId: ID, input: IssueOrderInput, editingMinutes = 0):
  { buildingIds: ID[]; dropped: number; total: number } | null {
  const team = w.teams[input.teamId], def = ORDERS[input.type];
  if (!team || def?.target !== 'area') return null;
  const order = previewOrder(w, gangId, input);
  if (!order || order.targetBuildingIds.length < 2) return null;
  const committed = Math.max(0, team.timeUsed - editingMinutes);
  if (fitsWeek(w, team, order, committed)) return null;
  const office = nearestOffice(w, gangId, w.blocks[0].center);
  const from = office ? w.lots[office.lotId].center : null;
  const sites = [...order.targetBuildingIds].sort((a, b) => from
    ? dist(from, w.lots[w.buildings[a].lotId].center) - dist(from, w.lots[w.buildings[b].lotId].center) : 0);
  for (let k = sites.length - 1; k >= 1; k--) {
    const part = { ...order, targetBuildingIds: sites.slice(0, k), targetBlockIds: [] };
    part.estimatedMinutes = estimateMinutes(w, team, part);
    if (fitsWeek(w, team, part, committed)) return { buildingIds: part.targetBuildingIds, dropped: sites.length - k, total: sites.length };
  }
  return { buildingIds: [], dropped: sites.length, total: sites.length };
}

/** Re-estimate a crew's queued orders and update its weekly budget commitment. */
export function reestimateTeamOrders(w: WorldState, team: Team | undefined): void {
  if (!team) return;
  let used = 0;
  for (const id of team.orderIds) {
    const order = w.orders[id];
    if (!order || order.state === 'cancelled') continue;
    if (order.state === 'queued') order.estimatedMinutes = estimateMinutes(w, team, order);
    used += weekCharge(w, team, order);
  }
  team.timeUsed = used;
}

/** Replace a queued job only after the revised job passes the usual validation. */
export function replaceOrder(w: WorldState, gangId: ID, orderId: ID, input: IssueOrderInput): ApiResult {
  const old = w.orders[orderId], team = w.teams[input.teamId];
  if (!old || old.gangId !== gangId || old.teamId !== input.teamId || old.state !== 'queued' || !team)
    return fail('Only a queued order can be edited.');
  const committed = team.timeUsed, index = team.orderIds.indexOf(orderId);
  team.timeUsed = Math.max(0, committed - weekCharge(w, team, old));
  const result = issueOrder(w, gangId, { ...input, replacingOrderId: orderId });
  if (!result.ok) { team.timeUsed = committed; return result; }
  const replacement = team.orderIds.pop()!;
  team.orderIds.splice(index, 1, replacement);
  delete w.orders[orderId];
  return result;
}

export function cancelOrder(w: WorldState, orderId: ID): ApiResult {
  const order = w.orders[orderId];
  if (!order) return fail('No such order.');
  recoverExportGoods(w, order);
  if (order.kidnapDelivery) {
    const captive = w.people[order.kidnapDelivery.victimId];
    if (captive?.capturedBy === order.gangId) freeCaptive(w, captive, `${captive.name} escaped during transport.`);
  }
  releaseTransportOrder(w, order.id);
  const team = w.teams[order.teamId];
  if (team) {
    team.orderIds = team.orderIds.filter((id) => id !== orderId);
    team.timeUsed = Math.max(0, team.timeUsed - weekCharge(w, team, order));
  }
  for (const id of order.assignedIds) {
    if (order.type === 'guardBusiness') releaseGuardPost(w, id);
    const p = w.people[id];
    if (p?.orderId === orderId) {
      p.orderId = null;
      if (!p.streetOrder) { clearDestination(p); sendHome(w, p); }
    }
  }
  order.state = 'cancelled';
  delete w.orders[orderId];
  return ok('Order cancelled.');
}

/** Archive finished orders while keeping active crews on their live jobs. */
function refreshRolloverCollectTargets(
  w: WorldState,
  order: Order,
  claimed: Set<ID>,
): { status: 'synthetic' | 'retired' | 'skipped' | 'active'; targets: ID[] } {
  if (
    order.targetBlockIds.length === 0 &&
    order.targetBuildingIds.length > 0 &&
    order.targetBuildingIds.every((id) => w.buildings[id]?.cls === 'charity')
  ) {
    return { status: 'synthetic', targets: order.targetBuildingIds };
  }
  const blocks = new Set(order.targetBlockIds.map((id) => w.blocks[id]?.layout?.mergedInto ?? id));
  const rosterSet = new Set<ID>();
  for (const blockId of blocks) {
    const blk = w.blocks[blockId];
    if (!blk) continue;
    for (const b of buildingsOfBlock(w, blk)) {
      if (b.state !== 'destroyed' && b.ownerGangId == null && b.protection?.gangId === order.gangId) {
        rosterSet.add(b.id);
      }
    }
  }
  for (const id of order.targetBuildingIds) {
    const b = w.buildings[id];
    if (!b || blocks.has(b.blockId)) continue;
    if (b.state !== 'destroyed' && b.ownerGangId == null && b.protection?.gangId === order.gangId) {
      rosterSet.add(id);
    }
  }
  const rosterIds = [...rosterSet];
  if (rosterIds.length === 0) {
    return { status: 'retired', targets: [] };
  }
  const eligibleIds = rosterIds.filter((id) => {
    const b = w.buildings[id];
    return (
      !!b &&
      b.state === 'trading' &&
      !b.protection?.refusing &&
      b.fbiClosedWeek == null &&
      b.protection?.collectedWeek !== w.week &&
      !claimed.has(id)
    );
  });
  if (eligibleIds.length === 0) {
    return { status: 'skipped', targets: order.targetBlockIds.length > 0 ? [] : rosterIds };
  }
  for (const id of eligibleIds) claimed.add(id);
  return { status: 'active', targets: eligibleIds };
}

function releaseOrderActorsOnRollover(w: WorldState, order: Order): void {
  for (const id of order.assignedIds) {
    const p = w.people[id];
    if (!p) continue;
    if (p.orderId === order.id) p.orderId = null;
    if (p.resumeOrderId === order.id) delete p.resumeOrderId;
    clearDestination(p);
    if (p.status === 'active' && !p.streetOrder) sendHome(w, p);
  }
  order.assignedIds = [];
  releaseTransportOrder(w, order.id);
  delete order.businessHold;
}

export function rolloverOrders(w: WorldState): void {
  w.lastWeekOrders = Object.values(w.orders)
    .filter((o) => o.state === 'done' || o.state === 'failed')
    .map((o) => JSON.parse(JSON.stringify(o)) as Order);

  const claimedCollectByGang = new Map<ID, Set<ID>>();
  const claimSetFor = (gangId: ID): Set<ID> => {
    let set = claimedCollectByGang.get(gangId);
    if (!set) {
      set = new Set<ID>();
      claimedCollectByGang.set(gangId, set);
    }
    return set;
  };

  for (const team of Object.values(w.teams)) {
    const keep: ID[] = [];
    team.timeUsed = 0;
    for (const oid of team.orderIds) {
      const order = w.orders[oid];
      if (!order) continue;
      const def = ORDERS[order.type];
      if (['queued', 'travelling', 'executing', 'waiting'].includes(order.state)) {
        order.cursor = 0;
        if (order.type === 'collectProtection') {
          const check = refreshRolloverCollectTargets(w, order, claimSetFor(order.gangId));
          if (check.status === 'retired') {
            releaseOrderActorsOnRollover(w, order);
            if (order.opts.repeat && w.gangs[order.gangId]?.isPlayer) {
              addMessage(
                w,
                'waiting',
                `Retired standing Collect Protection route for ${team.name}: no protected businesses remain in that area.`,
              );
            }
            delete w.orders[oid];
            continue;
          }
          if (check.status === 'skipped') {
            releaseOrderActorsOnRollover(w, order);
            if (order.opts.repeat) {
              order.targetBuildingIds = check.targets;
              order.completedTargets = 0;
              order.state = 'done';
              order.results = [
                'Skipped this week: protected shops are refusing, closed, or already covered by another crew.',
              ];
              keep.push(oid);
            } else {
              delete w.orders[oid];
            }
            continue;
          }
          if (check.status === 'active') {
            order.targetBuildingIds = check.targets;
            order.completedTargets = 0;
            orderAreaStops(w, order);
            order.estimatedMinutes = estimateMinutes(w, team, order);
          }
        }
        team.timeUsed += weekCharge(w, team, order);
        keep.push(oid);
        continue;
      }
      if (order.opts.repeat && def.supportsRepeat && order.state !== 'cancelled') {
        order.cursor = 0;
        order.completedTargets = 0;
        order.results = [];
        delete order.refusals;
        order.failReason = null;
        order.assignedIds = [];
        delete order.waitReleased;
        delete order.waitResumeState;
        delete order.dispatchWaitReason;
        delete order.reportedCrewSize;
        delete order.workedMinutes;
        delete order.businessHold;
        if (order.type === 'collectProtection') {
          const check = refreshRolloverCollectTargets(w, order, claimSetFor(order.gangId));
          if (check.status === 'retired') {
            if (w.gangs[order.gangId]?.isPlayer) {
              addMessage(
                w,
                'waiting',
                `Retired standing Collect Protection route for ${team.name}: no protected businesses remain in that area.`,
              );
            }
            delete w.orders[oid];
            continue;
          }
          if (check.status === 'skipped') {
            order.targetBuildingIds = check.targets;
            order.state = 'done';
            order.results = [
              'Skipped this week: protected shops are refusing, closed, or already covered by another crew.',
            ];
            keep.push(oid);
            continue;
          }
          if (check.status === 'active') {
            order.targetBuildingIds = check.targets;
          }
        }
        order.state = 'queued';
        orderAreaStops(w, order);
        order.estimatedMinutes = estimateMinutes(w, team, order);
        team.timeUsed += weekCharge(w, team, order);
        keep.push(oid);
      } else {
        delete w.orders[oid];
      }
    }
    team.orderIds = keep;
  }
}

/** Re-issue an order that ran last week, exactly as it was given. */
export function repeatOrder(w: WorldState, gangId: ID, archived: Order): ApiResult {
  return issueOrder(w, gangId, {
    teamId: archived.teamId,
    type: archived.type,
    buildingIds: archived.targetBuildingIds,
    blockIds: archived.targetBlockIds,
    personId: archived.targetPersonId,
    pos: archived.targetPos,
    opts: archived.opts,
  });
}

export function setWaiting(w: WorldState, orderId: ID, waiting: boolean): ApiResult {
  const order = w.orders[orderId];
  if (!order) return fail('No such order.');
  if (!['travelling', 'executing', 'waiting'].includes(order.state)) return fail('That order is not in progress.');
  if (waiting) {
    if (order.kidnapDelivery) return fail('Deliver the captive to headquarters first.');
    if (order.state === 'waiting') return ok();
    order.waitResumeState = order.state as 'travelling' | 'executing';
    order.state = 'waiting';
    for (const id of order.assignedIds) {
      const person = w.people[id];
      if (person?.orderId !== orderId || person.streetOrder) continue;
      if (person.tramTrip) cancelTramTrip(w, person);
      const car = person.vehicleKey ? w.vehicleFleet?.[person.vehicleKey] : undefined;
      if (car && person.inVehicle && !order.exportDelivery && !order.raidDelivery && !car.cargo) {
        alight(w, person);
      }
      clearDestination(person);
    }
  } else if (order.state === 'waiting') {
    // A player-forced Continue overrides an overnight business hold: the crew goes out regardless.
    // (the tick then brings them out of base and back on the road).
    if (order.businessHold) { order.waitReleased = true; order.state = 'travelling'; return ok(); }
    order.waitReleased = true;
    order.state = order.waitResumeState ?? 'travelling';
    delete order.waitResumeState;
  }
  return ok();
}

/** How much of a team's week is already committed, 0..1. */
export function teamTimeFraction(team: Team, w?: WorldState): number {
  return Math.min(1, team.timeUsed / (w ? weekDuration(w) : FULL_WEEK_MINUTES));
}
