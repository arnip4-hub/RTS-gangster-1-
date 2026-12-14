import { act, useGame } from '../app/store';
import { isFortifiedLawBuilding } from '../sim/hitTactics';
import type { PickResult } from '../render/scene';
import {
  BUY_REACH_BLOCKS,
  CENTRE_LOT_NEEDS_FRONT,
  allocateBlocks,
  findGangVehicleAtPoint,
  issueOrder,
  issueStreetOrder,
  nearTerritory,
  orderBoardVehicle,
  orderVehiclePickup,
} from '../sim/api';
import { crewDriveBySeatCapacity } from '../sim/orderStaffing';
import { centreLotNeedsFront, purchasablePremisesType, siteBuilding } from '../sim/premises';
import { ORDERS } from '../sim/constants';
import { VIEW_ZOOM } from '../render/viewModes';
import type { ID } from '../sim/types';
import { toggleOrderBlocks, orderPersonAtSite, selectableOrderPerson, selectableOrderSite } from '../app/orderSelection';
import { specialistPeopleBySite } from '../app/specialistSelection';
import { canonicalAreaBlocks, lieutenantAreaChoices } from '../sim/lieutenantAreas';
import { buildingList } from '../sim/entityLists';
import { isConcealedFromGang } from '../sim/mapIntel';
import { allocateGangWeapons } from '../sim/weapons';
import { typeOf } from '../sim/world';
import type { Building, WorldState } from '../sim/types';

export interface MapClickOptions {
  /** For an area order: this click means one site, not the whole block. */
  site?: boolean;
  /** Ctrl held: add the person to the street selection rather than replacing it. */
  add?: boolean;
  /** The click came from the City Plan rather than the 3D city. */
  fromPlan?: boolean;
  /** Sprint on foot when issuing a direct move/guard/patrol street order. */
  running?: boolean;
}

export const DOUBLE_RIGHT_CLICK_MS = 320;
export const DOUBLE_RIGHT_CLICK_METRES = 8;

let lastStreetRightClick: { at: number; point: { x: number; y: number } } | null = null;

export function resetStreetRightClickState(): void {
  lastStreetRightClick = null;
}

export function isDoubleRightClick(
  prev: { at: number; point: { x: number; y: number } } | null,
  now: number,
  point: { x: number; y: number },
): boolean {
  if (!prev) return false;
  if (now - prev.at < 0 || now - prev.at > DOUBLE_RIGHT_CLICK_MS) return false;
  return Math.hypot(point.x - prev.point.x, point.y - prev.point.y) <= DOUBLE_RIGHT_CLICK_METRES;
}

/**
 * Direct right-click move command on the 3D street during live RTS play:
 * - Single normal Right-Click issues `goTo` preserving each unit's current `Walk`/`Run` toggle state.
 * - Shift + Right-Click or Double-Right-Click (within ~320ms near the same ground point)
 *   issues `goTo` with `running: true` immediately.
 */
export function handleStreetRightClick(
  hit: PickResult,
  opts: { shiftKey?: boolean; altKey?: boolean; now?: number } = {},
): boolean {
  const state = useGame.getState();
  const s = state.sim;
  if (!s || s.world.phase !== 'week' || state.pickMode) return false;
  const onMap = hit.blockId != null || hit.buildingId != null;
  if (!onMap) return false;
  const w = s.world;
  const gang = s.playerGang;
  const rawIds = state.selectedPersonIds.length
    ? state.selectedPersonIds
    : state.selectedPersonId != null
      ? [state.selectedPersonId]
      : [];
  const activeIds = [...new Set(rawIds)].filter(
    (id) => w.people[id]?.gangId === gang.id && w.people[id]?.status === 'active',
  );
  if (!activeIds.length) return false;

  const now = opts.now ?? (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const doubleRightClick = isDoubleRightClick(lastStreetRightClick, now, hit.point);
  const sprint = !!opts.shiftKey || doubleRightClick;
  lastStreetRightClick = doubleRightClick
    ? null
    : { at: now, point: { x: hit.point.x, y: hit.point.y } };

  const activeActors = activeIds.map((id) => w.people[id]);

  // 1. Selected footmen right-clicking a friendly gang car (occupied with free seats, or empty parked) board it!
  if (activeActors.every((a) => !a.inVehicle)) {
    const carKey = findGangVehicleAtPoint(w, gang.id, hit.point, hit.personId, 5.8);
    if (carKey) {
      const res = act((sim) =>
        orderBoardVehicle(
          sim.world,
          sim.playerGang.id,
          activeIds,
          carKey,
          sprint ? { running: true } : undefined,
        ),
      );
      if (res) state.notify(res);
      return !!res?.ok;
    }
  }

  // 2. Selected car riders right-clicking a friendly gang member on foot drive over to pick them up!
  const carRider = activeActors.find((a) => a.inVehicle && !!a.vehicleKey);
  if (carRider?.vehicleKey && hit.personId != null && !activeIds.includes(hit.personId)) {
    const ally = w.people[hit.personId];
    if (
      ally &&
      ally.gangId === gang.id &&
      ally.status === 'active' &&
      !ally.inVehicle &&
      ally.role !== 'accountant' &&
      ally.role !== 'lawyer'
    ) {
      const res = act((sim) =>
        orderVehiclePickup(sim.world, sim.playerGang.id, carRider.vehicleKey!, ally.id),
      );
      if (res) state.notify(res);
      return !!res?.ok;
    }
  }

  // 3. Selected combatants right-clicking an active, non-concealed rival gang member attack immediately!
  const fighters = activeActors.filter((a) => a.role !== 'accountant' && a.role !== 'lawyer');
  if (fighters.length > 0 && hit.personId != null) {
    const target = w.people[hit.personId];
    if (
      target &&
      target.gangId != null &&
      target.gangId !== gang.id &&
      target.status === 'active' &&
      !isConcealedFromGang(w, gang.id, target)
    ) {
      const loadout = allocateGangWeapons(w, gang.id);
      const anyArmed = fighters.some((f) => loadout.has(f.id));
      const attackKind: 'kill' | 'assault' = opts.altKey || !anyArmed ? 'assault' : 'kill';
      const fighterIds = fighters.map((f) => f.id);
      const res = act((sim) =>
        issueStreetOrder(
          sim.world,
          sim.playerGang.id,
          fighterIds,
          attackKind,
          target.id,
          null,
          null,
          sprint ? { running: true } : undefined,
        ),
      );
      if (res) state.notify(res);
      return !!res?.ok;
    }
  }

  const res = act((sim) =>
    issueStreetOrder(
      sim.world,
      sim.playerGang.id,
      activeIds,
      'goTo',
      null,
      hit.point,
      null,
      sprint ? { running: true } : undefined,
    ),
  );
  if (res && !res.ok) state.notify(res);
  return !!res?.ok;
}

/**
 * What a click on the city means, whichever map it lands on — the 3D city or
 * the blueprint plan. Depending on what the player is doing it picks a job
 * card's targets, allocates a lieutenant's blocks, gives a street order, or
 * simply selects what was clicked.
 */
function resolveOrderSiteFromPerson(w: WorldState, gangId: ID, personId: ID | null): Building | null {
  if (personId == null) return null;
  const p = w.people[personId];
  if (!p) return null;
  if (p.gangId != null && p.gangId !== gangId && isConcealedFromGang(w, gangId, p)) return null;
  if (p.buildingId != null && w.buildings[p.buildingId]) {
    const raw = w.buildings[p.buildingId];
    return typeOf(raw)?.recruit ? raw : siteBuilding(w, raw);
  }
  const ownedOrManaged = buildingList(w).find((b) => b.ownerPersonId === p.id || b.managerId === p.id);
  return ownedOrManaged ? siteBuilding(w, ownedOrManaged) : null;
}

export function handleMapHit(hit: PickResult, opts: MapClickOptions = {}): void {
  const state = useGame.getState();
  const s = state.sim;
  if (!s) return;
  const mode = state.pickMode;
  // The terraces of an apartment block are part of it: a click on one is a click on the block's tenement.
  const clicked = hit.buildingId != null ? s.world.buildings[hit.buildingId] : undefined;
  if (clicked) hit = { ...hit, buildingId: siteBuilding(s.world, clicked).id };

  // `point` is only meaningful when something in the city was actually hit;
  // a click on the sky leaves it at the map origin.
  const onMap = hit.blockId != null || hit.buildingId != null;
  if (mode?.kind === 'specialist' && state.specialistCard) {
    const id = hit.personId ?? (hit.buildingId == null ? null : specialistPeopleBySite(s.world, s.playerGang.id, state.specialistCard.type).get(hit.buildingId));
    if (id != null) state.selectSpecialistTarget(id);
    return;
  }

  // ---- picking targets for a job card
  if (mode?.kind === 'order' && state.jobCard) {
    const def = ORDERS[state.jobCard.type];
    if (state.jobCard.type === 'driveBy') {
      if (hit.personId != null) {
        const person = s.world.people[hit.personId];
        if (person && selectableOrderPerson(s.world, s.playerGang.id, 'driveBy', person)) {
          state.updateJobCard({ personId: person.id, buildingIds: [] });
          if (onMap) state.updateJobCard({ pos: hit.point });
          return;
        }
      }
      if (hit.buildingId != null && s.world.buildings[hit.buildingId] &&
        selectableOrderSite(s.world, s.playerGang.id, state.jobCard, s.world.buildings[hit.buildingId])) {
        state.updateJobCard({ buildingIds: [hit.buildingId], personId: null });
        if (onMap) state.updateJobCard({ pos: hit.point });
        return;
      }
    }
    switch (def.target) {
      case 'person': {
        const site = hit.buildingId != null ? s.world.buildings[hit.buildingId] : null;
        const id = hit.personId ?? (site ? orderPersonAtSite(s.world, s.playerGang.id, state.jobCard.type, site) : null);
        const person = id != null ? s.world.people[id] : null;
        if (person && selectableOrderPerson(s.world, s.playerGang.id, state.jobCard.type, person)) state.updateJobCard({ personId: person.id });
        break;
      }
      case 'building': {
        // One site at a time: a second click chooses somewhere else.
        const targetSiteId = hit.buildingId ?? resolveOrderSiteFromPerson(s.world, s.playerGang.id, hit.personId)?.id ?? null;
        if (targetSiteId != null && s.world.buildings[targetSiteId] &&
          selectableOrderSite(s.world, s.playerGang.id, state.jobCard, s.world.buildings[targetSiteId]))
          state.updateJobCard({ buildingIds: [targetSiteId] });
        else if (targetSiteId != null && state.jobCard.type === 'buyPremises') {
          // A site that looks for sale and is not: say which rule is in the way.
          const site = s.world.buildings[targetSiteId];
          if (site && site.ownerGangId == null && site.state !== 'destroyed' && purchasablePremisesType(site)) {
            if (centreLotNeedsFront(s.world, s.playerGang.id, site)) state.notify({ ok: false, error: CENTRE_LOT_NEEDS_FRONT });
            else if (!nearTerritory(s.world, s.playerGang.id, site.blockId, BUY_REACH_BLOCKS))
              state.notify({ ok: false, error: `Too far from your territory: you can only buy within ${BUY_REACH_BLOCKS} blocks of it.` });
          }
        }
        break;
      }
      case 'area': {
        // A click takes the whole block; a shift-click (or ticking a person at a haunt/business) takes just that site.
        if (hit.buildingId != null && opts.site) {
          state.toggleJobTargetBuilding(hit.buildingId);
          break;
        }
        if (hit.personId != null) {
          const hitPerson = s.world.people[hit.personId];
          if (
            state.jobCard.type === 'recruit' &&
            hitPerson &&
            hitPerson.gangId == null &&
            (hitPerson.role === 'hood' || hitPerson.role === 'accountant' || hitPerson.role === 'lawyer') &&
            (state.jobCard.opts.recruitKind ?? 'hood') !== hitPerson.role
          ) {
            state.updateJobOpts({ recruitKind: hitPerson.role });
          }
          const latestCard = useGame.getState().jobCard;
          const personSite = resolveOrderSiteFromPerson(s.world, s.playerGang.id, hit.personId);
          if (personSite && latestCard && selectableOrderSite(s.world, s.playerGang.id, latestCard, personSite)) {
            useGame.getState().toggleJobTargetBuilding(personSite.id);
            break;
          }
        }
        if (hit.blockId != null) state.toggleJobTargetBlock(hit.blockId);
        break;
      }
      case 'point':
        if (!onMap) break;
        state.updateJobCard({ pos: hit.point });
        // Deep26 §3.6: a City Plan click zooms to Rooftop View, where the
        // pavement point is picked precisely (the next click refines it).
        if (opts.fromPlan) {
          if (s.world.phase === 'week') state.setWeekPlanOpen(false);
          else state.setPlanningView('city');
          state.requestCamera({ ...hit.point, zoom: VIEW_ZOOM.roof });
        }
        return;
      default:
        break;
    }
    if (onMap) state.updateJobCard({ pos: hit.point });
    return;
  }

  // ---- allocating a lieutenant's patch
  if (mode?.kind === 'lieutenantArea') {
    if (hit.blockId == null) return;
    const team = s.world.teams[mode.teamId];
    if (!team) {
      state.setPickMode(null);
      state.notify('That crew no longer exists.');
      return;
    }
    const id = canonicalAreaBlocks(s.world, [hit.blockId])[0];
    if (id == null) return;
    const current = canonicalAreaBlocks(s.world, team.allocatedBlockIds);
    const next = current.includes(id) ? current.filter(b => b !== id) : [...current, id];
    const res = act((sim) => allocateBlocks(sim.world, sim.playerGang.id, mode.teamId, next));
    if (res && !res.ok) state.notify(res);
    return;
  }

  // ---- the lawyer's tour: blocks toggle in and out
  if (mode?.kind === 'policeArea') {
    if (hit.blockId != null) state.togglePoliceAreaBlock(hit.blockId);
    return;
  }

  // ---- direct live RTS Drive-By target pick (building OR outdoor rival person)
  if (mode?.kind === 'driveBy') {
    const team = s.world.teams[mode.teamId];
    if (!team) {
      state.setPickMode(null);
      state.notify('That crew is no longer available.');
      return;
    }
    const manpower = Math.max(
      1,
      Math.min(4, crewDriveBySeatCapacity(team), team.memberIds.length + 1),
    );
    if (hit.personId != null) {
      const target = s.world.people[hit.personId];
      if (!target || !selectableOrderPerson(s.world, s.playerGang.id, 'driveBy', target)) {
        state.notify({ ok: false, error: 'Click an active rival character or rival building for a Drive-By.' });
        return;
      }
      const res = act((sim) =>
        issueOrder(sim.world, sim.playerGang.id, {
          teamId: mode.teamId,
          type: 'driveBy',
          personId: target.id,
          opts: { manpower },
        }),
      );
      if (res?.ok) state.setPickMode(null);
      if (res) state.notify(res);
      return;
    }
    if (hit.buildingId != null) {
      const res = act((sim) =>
        issueOrder(sim.world, sim.playerGang.id, {
          teamId: mode.teamId,
          type: 'driveBy',
          buildingIds: [hit.buildingId!],
          opts: { manpower },
        }),
      );
      if (res?.ok) state.setPickMode(null);
      if (res) state.notify(res);
      return;
    }
    state.notify('Click a rival storefront or an outdoor rival target for the Drive-By.');
    return;
  }

  // ---- live street orders
  if (mode?.kind === 'streetOrder') {
    let res;
    if (mode.orderType === 'boardVehicle') {
      const carKey = findGangVehicleAtPoint(
        s.world,
        s.playerGang.id,
        onMap ? hit.point : null,
        hit.personId,
        6.8,
      );
      if (!carKey) {
        state.notify("Click one of your gang's vehicles on the street to climb in.");
        return;
      }
      res = act((sim) => orderBoardVehicle(sim.world, sim.playerGang.id, mode.personIds, carKey));
    } else if (mode.orderType === 'pickUp') {
      const ally = hit.personId != null ? s.world.people[hit.personId] : null;
      if (
        !ally ||
        ally.gangId !== s.playerGang.id ||
        ally.status !== 'active' ||
        ally.inVehicle ||
        ally.role === 'accountant' ||
        ally.role === 'lawyer'
      ) {
        state.notify('Click one of your gang members on foot to drive over and pick them up.');
        return;
      }
      const carKey = mode.personIds
        .map((id) => s.world.people[id]?.vehicleKey)
        .find((k): k is string => !!k && !!s.world.vehicleFleet?.[k]);
      if (!carKey) {
        state.notify("Select one of your gang's occupied cars first.");
        return;
      }
      res = act((sim) => orderVehiclePickup(sim.world, sim.playerGang.id, carKey, ally.id));
    } else if (mode.orderType === 'enterBuilding' || mode.orderType === 'hideOut') {
      if (hit.buildingId == null) {
        state.notify(
          mode.orderType === 'hideOut'
            ? "Click one of your gang's buildings or safehouses to hide out inside."
            : "Click one of your gang's buildings.",
        );
        return;
      }
      const orderType = mode.orderType;
      res = act((sim) => issueStreetOrder(sim.world, sim.playerGang.id, mode.personIds, orderType, null, null, hit.buildingId));
    } else if (mode.orderType === 'goTo' || mode.orderType === 'guard' || mode.orderType === 'patrol') {
      if (!onMap) {
        state.notify('Click somewhere in the city.');
        return;
      }
      const sprint = !!(opts.running ?? opts.site);
      res = act((sim) =>
        issueStreetOrder(
          sim.world,
          sim.playerGang.id,
          mode.personIds,
          mode.orderType,
          null,
          hit.point,
          null,
          sprint ? { running: true } : undefined,
        ),
      );
    } else if (hit.personId != null) {
      let hitApproach = mode.hitApproach;
      const victim = s.world.people[hit.personId];
      const insideLaw = victim?.buildingId != null && isFortifiedLawBuilding(s.world.buildings[victim.buildingId]);
      if (mode.orderType === 'kill' && insideLaw && hitApproach !== 'stakeoutTail') {
        hitApproach = 'stakeoutTail';
        state.notify('Target is inside a guarded law building \u2014 switching to Stakeout & Tail.');
      }
      res = act((sim) => issueStreetOrder(sim.world, sim.playerGang.id, mode.personIds, mode.orderType, hit.personId, null, hitApproach && (mode.orderType === 'kill' || mode.orderType === 'assault') ? { hitApproach } : undefined));
    } else {
      state.notify('Click on a person to complete that order.');
      return;
    }
    if (res?.ok) {
      state.setPickMode(null);
      state.notify(`${res.message ?? 'Orders given.'}${state.paused ? ' Paused — press Space to continue.' : ''}`);
    } else if (res) state.notify(res);
    return;
  }

  // ---- plain selection; Shift/Ctrl-click gathers your own people; routine left-click focuses without auto-spawning TaggedWindow
  if (hit.personId != null && (opts.add || opts.site) && s.world.people[hit.personId]?.gangId === s.playerGang.id) state.togglePersonSelected(hit.personId);
  else if (hit.personId != null && s.world.phase === 'week') state.focusPerson(hit.personId);
  else if (hit.personId != null) state.selectPerson(hit.personId);
  else if (hit.buildingId != null) state.selectBuilding(hit.buildingId);
  else {
    state.selectBuilding(null);
    state.selectPerson(null);
  }
}

/** A box dragged over the plan for an area order: every block inside it. */
export function handleMapBox(blockIds: ID[]): void {
  const state = useGame.getState();
  if (!state.sim) return;
  const sim = state.sim, mode = state.pickMode;
  const ids = [...new Set(blockIds.map(id => sim.world.blocks[id]?.layout?.mergedInto ?? id))].filter(id => sim.world.blocks[id]);
  if (!ids.length) return;
  if (mode?.kind === 'lieutenantArea') {
    const team = sim.world.teams[mode.teamId];
    if (team) {
      const { selected, available } = lieutenantAreaChoices(sim.world, sim.playerGang.id, team.id);
      const eligible = ids.filter(id => available.has(id));
      if (!eligible.length) { state.notify('No unassigned territory in that area.'); return; }
      const current = [...selected];
      const next = eligible.every(id => selected.has(id)) ? current.filter(id => !eligible.includes(id)) : [...new Set([...current, ...eligible])];
      state.notify(act(s => allocateBlocks(s.world, s.playerGang.id, team.id, next))!);
    } else {
      state.setPickMode(null);
      state.notify('That crew no longer exists.');
    }
    return;
  }
  if (mode?.kind === 'policeArea') {
    const remove = ids.every(id => state.policeAreaBlockIds.includes(id));
    for (const id of ids) if (remove || !state.policeAreaBlockIds.includes(id)) state.togglePoliceAreaBlock(id);
    return;
  }
  if (mode?.kind !== 'order' || !state.jobCard) return;
  const def = ORDERS[state.jobCard.type];
  // Other orders have no use for a box.
  if (def.target !== 'area') return;
  state.updateJobCard(toggleOrderBlocks(sim.world, sim.playerGang.id, state.jobCard, ids));
}
