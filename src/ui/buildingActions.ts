import { selectableOrderPerson, selectableOrderSite } from '../app/orderSelection';
import { defaultOptions } from '../sim/api';
import { ORDERS } from '../sim/constants';
import { isBuildingOnStrike } from '../sim/laborUnions';
import { knownShopkeeper, buildingMapIntel } from '../sim/mapIntel';
import { crewCanDriveBy } from '../sim/orderStaffing';
import type { Building, ID, OrderOptions, OrderType, Team, WorldState } from '../sim/types';

const ACTIVE_COLLECTION_STATES = new Set(['queued', 'travelling', 'executing', 'waiting']);

/** Return the player/gang crew currently assigned an active `collectProtection` order covering `building`, if any. */
export function activeCollectionTeamForBuilding(
  w: WorldState,
  gangId: ID,
  building: Building,
): Team | null {
  const gang = w.gangs[gangId];
  if (!gang) return null;
  const mergedBlockId = w.blocks[building.blockId]?.layout?.mergedInto ?? building.blockId;
  for (const tid of gang.teamIds) {
    const team = w.teams[tid];
    if (!team) continue;
    for (const oid of team.orderIds) {
      const o = w.orders[oid];
      if (!o || o.type !== 'collectProtection' || !ACTIVE_COLLECTION_STATES.has(o.state)) continue;
      const remainingSiteIds =
        o.state === 'executing' || o.state === 'travelling'
          ? o.targetBuildingIds.slice(Math.max(0, o.cursor))
          : o.targetBuildingIds;
      if (
        remainingSiteIds.includes(building.id) ||
        o.targetBlockIds.includes(building.blockId) ||
        o.targetBlockIds.includes(mergedBlockId)
      ) {
        return team;
      }
    }
  }
  return null;
}

export type BuildingActionGroup = 'property' | 'protection' | 'people' | 'crime';

export interface BuildingAction {
  type: OrderType;
  label: string;
  group: BuildingActionGroup;
  /** The ordinary order card still handles costs, crews and final confirmation. */
  opts?: Partial<OrderOptions>;
  personId?: ID;
}

const SITE_ACTIONS: readonly BuildingAction[] = [
  { type: 'buyPremises', label: ORDERS.buyPremises.name, group: 'property' },
  { type: 'setUpBusiness', label: ORDERS.setUpBusiness.name, group: 'property' },
  { type: 'runBusiness', label: ORDERS.runBusiness.name, group: 'property' },
  { type: 'export', label: ORDERS.export.name, group: 'property' },
  { type: 'donate', label: ORDERS.donate.name, group: 'property' },
  { type: 'extort', label: ORDERS.extort.name, group: 'protection' },
  { type: 'collectProtection', label: ORDERS.collectProtection.name, group: 'protection' },
  { type: 'adjustProtection', label: ORDERS.adjustProtection.name, group: 'protection' },
  { type: 'intimidate', label: ORDERS.intimidate.name, group: 'protection' },
  { type: 'guardBusiness', label: ORDERS.guardBusiness.name, group: 'people' },
  { type: 'explore', label: ORDERS.explore.name, group: 'people' },
  { type: 'patrol', label: ORDERS.patrol.name, group: 'people' },
  { type: 'recruit', label: `${ORDERS.recruit.name} (Hoods)`, group: 'people', opts: { recruitKind: 'hood' } },
  { type: 'recruit', label: `${ORDERS.recruit.name} (Accountant)`, group: 'people', opts: { recruitKind: 'accountant' } },
  { type: 'recruit', label: `${ORDERS.recruit.name} (Lawyer)`, group: 'people', opts: { recruitKind: 'lawyer' } },
  { type: 'raid', label: ORDERS.raid.name, group: 'crime' },
  { type: 'driveBy', label: ORDERS.driveBy.name, group: 'crime' },
  { type: 'smashUp', label: ORDERS.smashUp.name, group: 'crime' },
  { type: 'torch', label: ORDERS.torch.name, group: 'crime' },
  { type: 'bomb', label: ORDERS.bomb.name, group: 'crime' },
  { type: 'ambush', label: ORDERS.ambush.name, group: 'crime' },
];

/** Action availability comes from the same target rules as the Organizer/map,
 * never from extra knowledge of a rival's hidden owner or illegal premises. */
export function buildingActions(w: WorldState, gangId: ID, buildingId: ID, selectedTeamId?: ID | null): BuildingAction[] {
  const building = w.buildings[buildingId];
  const gang = w.gangs[gangId];
  if (!building || !gang || !buildingMapIntel(building, gangId).siteKnown) return [];
  const mine = building.ownerGangId === gangId;
  const chosenTeam = selectedTeamId != null ? w.teams[selectedTeamId] : undefined;
  const driveByEligible = chosenTeam
    ? crewCanDriveBy(chosenTeam)
    : gang.teamIds.some((tid) => crewCanDriveBy(w.teams[tid]));
  const onStrike = isBuildingOnStrike(w, building);
  const actions = SITE_ACTIONS.filter(action => {
    if (mine && action.group === 'crime') return false;
    if (action.type === 'driveBy' && !driveByEligible) return false;
    // Do not advertise purchase/ownership information about unknown rivals.
    if (action.type === 'buyPremises' && (building.knowledge[gangId] ?? 0) < 2) return false;
    if (action.type === 'setUpBusiness' && (building.discovered || building.fbiClosedWeek != null)) return false;
    if (action.type === 'collectProtection' && building.protection?.gangId === gangId) {
      if (building.protection.collectedWeek === w.week || building.protection.refusing) return false;
      if (activeCollectionTeamForBuilding(w, gangId, building) != null) return false;
    }
    const target = ORDERS[action.type].target;
    return (target === 'building' || target === 'area') &&
      selectableOrderSite(w, gangId, { type: action.type, opts: defaultOptions(action.opts) }, building);
  }).map((action) =>
    onStrike && action.type === 'intimidate'
      ? { ...action, label: `${ORDERS.intimidate.name} (Break Picket)` }
      : action,
  );
  const isUnion = building.typeId === 'tradeUnion';
  const roleNoun = isUnion ? 'Union Boss' : 'Proprietor';
  const shopkeeper = knownShopkeeper(w, building, gangId);
  if (shopkeeper) for (const [type, label, group] of [
    ['bribe', `${ORDERS.bribe.name} (${roleNoun})`, 'protection'],
    ['assault', `${ORDERS.assault.name} (${roleNoun})`, 'crime'],
    ['kidnap', `${ORDERS.kidnap.name} (${roleNoun})`, 'crime'],
    ['kill', `${ORDERS.kill.name} (${roleNoun})`, 'crime'],
    ...(driveByEligible ? ([['driveBy', `Drive-By (${roleNoun})`, 'crime']] as const) : []),
  ] as const) {
    if (selectableOrderPerson(w, gangId, type, shopkeeper))
      actions.push({ type, label, group, personId: shopkeeper.id });
  }
  return actions;
}
