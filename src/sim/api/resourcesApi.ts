import { VEHICLES, WEAPONS } from '../constants';
import { payCash, receiveAssetCash } from '../finances';
import { canonicalAreaBlocks, lieutenantAreaChoices } from '../lieutenantAreas';
import { ensureGangVehicles, removeFleetVehicle } from '../transport';
import type { FreightPolicy, ID, Person, Team, VehicleId, WeaponId, WorldState } from '../types';
import { allBuildings, buildingDoor, dist, territoryBlocks } from '../world';
import { reestimateTeamOrders } from './ordersApi';
import { fail, ok, type ApiResult } from './types';

/** How far from your territory you may buy, in blocks. */
export const BUY_REACH_BLOCKS = 2;

/** Why the land in the middle of a block cannot be bought yet. */
export const CENTRE_LOT_NEEDS_FRONT = 'Buy a business on this block first: the land behind it is only sold to somebody who owns one of its fronts.';

/** Distance between occupied grid cells, including both ends of merged blocks. */
export function nearTerritory(w: WorldState, gangId: ID, blockId: ID, reach: number): boolean {
  const source = w.blocks[blockId];
  const blk = source && w.blocks[source.layout?.mergedInto ?? source.id];
  if (!blk || !Number.isFinite(reach) || reach < 0) return false;
  return territoryBlocks(w, gangId).some(a => {
    const dx = Math.max(0, a.gx - (blk.gx + (blk.layout?.spanX ?? 1) - 1),
      blk.gx - (a.gx + (a.layout?.spanX ?? 1) - 1));
    const dy = Math.max(0, a.gy - (blk.gy + (blk.layout?.spanY ?? 1) - 1),
      blk.gy - (a.gy + (a.layout?.spanY ?? 1) - 1));
    return dx + dy <= reach;
  });
}

/** A depot includes one service truck; each purchased truck adds a route slot. */
export function buyFreightTruck(w: WorldState, gangId: ID, buildingId: ID): ApiResult {
  const b = w.buildings[buildingId], gang = w.gangs[gangId];
  if (!b || !gang || b.ownerGangId !== gangId || !['haulageCompany', 'iceHouse', 'warehouse'].includes(b.typeId))
    return fail('Select one of your trading depots.');
  if (b.state !== 'trading') return fail('The depot must be trading.');
  if ((b.freightTrucks ?? 0) >= 4) return fail('This depot cannot hold more trucks.');
  if (gang.cash < 3000) return fail('A service truck costs $3,000.');
  payCash(w, gang, 'purchases', 3000, 'capital');
  b.freightTrucks = (b.freightTrucks ?? 0) + 1;
  return ok('A service truck has joined the depot. It costs $150 a week to run.');
}

export function setFreightPolicy(w: WorldState, gangId: ID, buildingId: ID, policy: FreightPolicy): ApiResult {
  const b = w.buildings[buildingId];
  if (!b || b.ownerGangId !== gangId || !['haulageCompany', 'iceHouse', 'warehouse', 'slaughterhouse'].includes(b.typeId))
    return fail('Select one of your freight businesses.');
  if (!['fast', 'cheap', 'quiet'].includes(policy)) return fail('Choose a valid shipping policy.');
  b.freightPolicy = policy;
  return ok(`Shipping policy set to ${policy}.`);
}

function lieutenantCanReceivePurchase(w: WorldState, gangId: ID, teamId?: ID): boolean {
  const gang = w.gangs[gangId];
  if (!gang) return false;
  if (w.phase === 'planning') return true;
  if (teamId == null && gang.isPlayer) {
    const boss = w.people[gang.bossId];
    if (boss && boss.status === 'active') return true;
    const anyActiveLt = gang.teamIds.some((id) => {
      const ltId = w.teams[id]?.lieutenantId;
      return ltId != null && w.people[ltId]?.status === 'active';
    });
    if (anyActiveLt) return true;
  }
  const lieutenants = (teamId == null ? gang.teamIds : [teamId])
    .map(id => w.teams[id])
    .filter((team): team is Team => !!team && team.gangId === gangId)
    .map(team => w.people[team.lieutenantId])
    .filter((p): p is Person => !!p && p.status === 'active');
  const premises = allBuildings(w).filter(b => b.ownerGangId === gangId && b.state !== 'destroyed');
  return lieutenants.some(p => premises.some(b => p.buildingId === b.id ||
    (p.buildingId == null && !p.dest && !p.inVehicle && dist(p.pos, buildingDoor(w, b)) <= 5)));
}

export function buyWeapon(w: WorldState, gangId: ID, weapon: WeaponId, teamId?: ID): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang) return fail('No such gang.');
  if (teamId != null && w.teams[teamId]?.gangId !== gangId) return fail('No such crew.');
  if (!WEAPONS[weapon]) return fail('No such weapon.');
  if (!lieutenantCanReceivePurchase(w, gangId, teamId)) return fail('A lieutenant must be at headquarters or another gang-owned building to receive weapons.');
  const cost = WEAPONS[weapon].cost;
  if (gang.cash < cost) return fail('You cannot afford it.');
  payCash(w, gang, 'purchases', cost, 'capital');
  if (teamId != null && w.teams[teamId]) {
    w.teams[teamId].weapons[weapon] = (w.teams[teamId].weapons[weapon] ?? 0) + 1;
  } else {
    gang.weapons[weapon] = (gang.weapons[weapon] ?? 0) + 1;
  }
  if (w.options.tutorialId === 4 && gang.isPlayer) {
    (w.tutorialActions ??= {}).weaponBought = true;
  }
  return ok(`Bought a ${WEAPONS[weapon].name}.`);
}

export function sellWeapon(w: WorldState, gangId: ID, weapon: WeaponId, teamId?: ID): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang) return fail('No such gang.');
  if (teamId != null && w.teams[teamId]?.gangId !== gangId) return fail('No such crew.');
  if (!WEAPONS[weapon]) return fail('No such weapon.');
  const store = teamId != null && w.teams[teamId] ? w.teams[teamId].weapons : gang.weapons;
  if ((store[weapon] ?? 0) <= 0) return fail('You have none to sell.');
  store[weapon]--;
  receiveAssetCash(w, gang, Math.round(WEAPONS[weapon].cost * 0.5), WEAPONS[weapon].cost);
  return ok(`Sold a ${WEAPONS[weapon].name}.`);
}

export function transferWeapon(
  w: WorldState,
  gangId: ID,
  weapon: WeaponId,
  teamId: ID,
  toTeam: boolean,
): ApiResult {
  const gang = w.gangs[gangId];
  const team = w.teams[teamId];
  if (!gang || !team || team.gangId !== gangId) return fail('No such crew.');
  if (!WEAPONS[weapon]) return fail('No such weapon.');
  if (toTeam) {
    if ((gang.weapons[weapon] ?? 0) <= 0) return fail('None in the cache.');
    gang.weapons[weapon]--;
    team.weapons[weapon] = (team.weapons[weapon] ?? 0) + 1;
  } else {
    if ((team.weapons[weapon] ?? 0) <= 0) return fail('The crew has none.');
    team.weapons[weapon]--;
    gang.weapons[weapon] = (gang.weapons[weapon] ?? 0) + 1;
  }
  return ok();
}

export function buyVehicle(w: WorldState, gangId: ID, vehicle: VehicleId, teamId?: ID): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang) return fail('No such gang.');
  if (teamId != null && w.teams[teamId]?.gangId !== gangId) return fail('No such crew.');
  if (!VEHICLES[vehicle]) return fail('No such vehicle.');
  if (!lieutenantCanReceivePurchase(w, gangId, teamId)) return fail('A lieutenant must be at headquarters or another gang-owned building to receive a vehicle.');
  const cost = VEHICLES[vehicle].cost;
  if (gang.cash < cost) return fail('You cannot afford it.');
  payCash(w, gang, 'purchases', cost, 'capital');
  if (teamId != null && w.teams[teamId]) {
    w.teams[teamId].vehicles[vehicle] = (w.teams[teamId].vehicles[vehicle] ?? 0) + 1;
    reestimateTeamOrders(w, w.teams[teamId]);
  } else {
    gang.vehicles[vehicle] = (gang.vehicles[vehicle] ?? 0) + 1;
    ensureGangVehicles(w, gangId);
  }
  return ok(`Bought a ${VEHICLES[vehicle].name}.`);
}

export function sellVehicle(w: WorldState, gangId: ID, vehicle: VehicleId, teamId?: ID): ApiResult {
  const gang = w.gangs[gangId];
  if (!gang) return fail('No such gang.');
  if (teamId != null && w.teams[teamId]?.gangId !== gangId) return fail('No such crew.');
  if (!VEHICLES[vehicle]) return fail('No such vehicle.');
  const store = teamId != null && w.teams[teamId] ? w.teams[teamId].vehicles : gang.vehicles;
  if ((store[vehicle] ?? 0) <= 0) return fail('You have none to sell.');
  if (!removeFleetVehicle(w, teamId != null ? w.teams[teamId] : gang, vehicle))
    return fail('That vehicle is out with a crew or carrying goods. Bring it back first.');
  store[vehicle]--;
  if (teamId != null) reestimateTeamOrders(w, w.teams[teamId]);
  receiveAssetCash(w, gang, Math.round(VEHICLES[vehicle].cost * 0.5), VEHICLES[vehicle].cost);
  return ok(`Sold a ${VEHICLES[vehicle].name}.`);
}

export function transferVehicle(
  w: WorldState,
  gangId: ID,
  vehicle: VehicleId,
  teamId: ID,
  toTeam: boolean,
): ApiResult {
  const gang = w.gangs[gangId];
  const team = w.teams[teamId];
  if (!gang || !team || team.gangId !== gangId) return fail('No such crew.');
  if (!VEHICLES[vehicle]) return fail('No such vehicle.');
  if (toTeam) {
    if ((gang.vehicles[vehicle] ?? 0) <= 0) return fail('None in the cache.');
    if (!removeFleetVehicle(w, gang, vehicle)) return fail('That vehicle is still carrying goods. Bring it back first.');
    gang.vehicles[vehicle]--;
    team.vehicles[vehicle] = (team.vehicles[vehicle] ?? 0) + 1;
  } else {
    if ((team.vehicles[vehicle] ?? 0) <= 0) return fail('The crew has none.');
    if (!removeFleetVehicle(w, team, vehicle)) return fail('That vehicle is out with a crew. Bring it back first.');
    team.vehicles[vehicle]--;
    gang.vehicles[vehicle] = (gang.vehicles[vehicle] ?? 0) + 1;
    ensureGangVehicles(w, gangId);
  }
  reestimateTeamOrders(w, team);
  return ok();
}

export function allocateBlocks(w: WorldState, gangId: ID, teamId: ID, blockIds: ID[]): ApiResult {
  const gang = w.gangs[gangId];
  const team = w.teams[teamId];
  if (!gang || !team || team.gangId !== gangId) return fail('No such crew.');
  if (blockIds.some((id) => !w.blocks[id])) return fail('No such block.');
  blockIds = canonicalAreaBlocks(w, blockIds);
  const { selected, other, available } = lieutenantAreaChoices(w, gangId, teamId);
  const additions = blockIds.filter(id => !selected.has(id));
  if (additions.some(id => other.has(id))) return fail('Release that area from its current lieutenant first.');
  if (additions.some(id => !available.has(id))) return fail('Choose blocks containing a business you own or protect.');
  team.allocatedBlockIds = blockIds;
  return ok();
}
