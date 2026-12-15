import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { useGame } from '../src/app/store';
import { cancelOrder, issueOrder, moveToTeam } from '../src/sim/api';
import { campaignMinute, FULL_DAY_MINUTES } from '../src/sim/calendar';
import {
  addCaseEvidence,
  caseHasWarrant,
  ensurePoliceFile,
  personHasActiveWarrant,
  refreshCaseIdentity,
  refreshPoliceWanted,
} from '../src/sim/caseEvidence';
import { tickOrders } from '../src/sim/execution';
import { tickPoliceCases } from '../src/sim/policeCases';
import { Rng } from '../src/sim/rng';
import type { CrimeRecord, ID, WorldState } from '../src/sim/types';
import { allBuildings, teamsOf } from '../src/sim/world';
import { buildingActions } from '../src/ui/buildingActions';
import { dispatchBuildingOrderDirect } from '../src/ui/directBuildingOrder';
import { HoodsCommandBar, selectCrewTab } from '../src/ui/HoodsCommandBar';

const initialStore = { ...useGame.getState() };

function renderLiveMarkup(element: ReturnType<typeof createElement>): string {
  Object.assign(useGame.getInitialState(), useGame.getState());
  return renderToStaticMarkup(element).replaceAll('&#x27;', "'");
}

afterEach(() => {
  Object.assign(useGame.getInitialState(), initialStore);
  useGame.setState(initialStore, true);
});

function setupWarrantCity(seed = 960) {
  useGame.getState().startGame({
    ...defaultGameOptions(),
    seed,
    citySize: 10,
    startMoney: 100_000,
    startHoods: 6,
    continuousTime: true,
  });
  const sim = useGame.getState().sim!;
  const w = sim.world;
  const gang = sim.playerGang;
  w.minute = 10 * 60;
  for (const g of Object.values(w.gangs)) {
    for (const t of teamsOf(w, g)) {
      for (const oid of [...t.orderIds]) cancelOrder(w, oid);
      t.orderIds = [];
      t.timeUsed = 0;
    }
  }
  w.crimes = [];
  w.cases = {};
  const team = teamsOf(w, gang)[0]!;
  const hq = allBuildings(w).find((b) => b.ownerGangId === gang.id && b.isHQ)!;
  return { sim, w, gang, team, hq };
}

function attachActiveWarrant(w: WorldState, gangId: ID, suspectId: ID): CrimeRecord {
  const now = campaignMinute(w);
  const suspect = w.people[suspectId]!;
  const crime: CrimeRecord = {
    id: w.sequences.crime++,
    week: w.week,
    gangId,
    perpetratorId: suspectId,
    kind: 'raid',
    buildingId: null,
    victimId: null,
    witnesses: [],
    arrestRisk: 0.9,
    reported: true,
    reportedAt: now - 60,
  };
  w.crimes.push(crime);
  const file = ensurePoliceFile(w, crime, { ...suspect.pos });
  addCaseEvidence(w, crime, {
    kind: 'direct',
    personId: suspectId,
    strength: 70,
    collectedAt: now - 30,
    note: 'Positive direct identification.',
  });
  refreshCaseIdentity(w, crime);
  file.stage = 'wanted';
  file.warrantAt = now - 10;
  file.warrantExpiresAt = now + FULL_DAY_MINUTES;
  refreshPoliceWanted(w);
  return crime;
}

describe('Warrant Lay-Low Staffing, 1-Click Scaling, Crew Selection & HQ Auto-Ducking', () => {
  it('excludes a warranted hood in a 3-man crew from automatic 1-man and 2-man orders and leaves him laying low at HQ', () => {
    const { sim, w, gang, team, hq } = setupWarrantCity(961);
    while (team.memberIds.length < 2 && gang.poolIds.length > 0) {
      expect(moveToTeam(w, gang.id, gang.poolIds[0]!, team.id).ok).toBe(true);
    }
    expect(team.memberIds.length).toBeGreaterThanOrEqual(2);
    team.memberIds = team.memberIds.slice(0, 2);

    const lt = w.people[team.lieutenantId]!;
    const hoodA = w.people[team.memberIds[0]!]!;
    const hoodB = w.people[team.memberIds[1]!]!;
    for (const p of [lt, hoodA, hoodB]) {
      p.status = 'active';
      p.buildingId = hq.id;
      p.orderId = null;
      p.streetOrder = null;
    }

    const crime = attachActiveWarrant(w, gang.id, hoodA.id);
    expect(caseHasWarrant(w, crime, hoodA.id)).toBe(true);
    expect(personHasActiveWarrant(w, hoodA.id)).toBe(true);
    expect(personHasActiveWarrant(w, hoodB.id)).toBe(false);
    expect(personHasActiveWarrant(w, lt.id)).toBe(false);

    const shop = allBuildings(w).find(
      (b) => b.cls === 'commercial' && b.ownerGangId == null && b.state === 'trading',
    )!;

    // 3-man order cannot fill automatically when 1 of 3 is laying low on a warrant
    const threeMan = issueOrder(w, gang.id, {
      teamId: team.id,
      type: 'explore',
      buildingIds: [shop.id],
      opts: { manpower: 3, preferredHoodId: null },
    });
    expect(threeMan.ok).toBe(false);
    if (!threeMan.ok) {
      expect(threeMan.error).toContain('has an arrest warrant and is laying low (2 clean available)');
    }

    // 2-man order dispatches ONLY the 2 clean members (Lt + Hood B) and leaves Hood A inside HQ
    const twoMan = issueOrder(w, gang.id, {
      teamId: team.id,
      type: 'explore',
      buildingIds: [shop.id],
      opts: { manpower: 2, preferredHoodId: null },
    });
    expect(twoMan.ok).toBe(true);
    const order = w.orders[team.orderIds.at(-1)!]!;
    tickOrders(w, sim.rng, 1);

    expect(new Set(order.assignedIds)).toEqual(new Set([lt.id, hoodB.id]));
    expect(order.assignedIds).not.toContain(hoodA.id);
    expect(hoodA.buildingId).toBe(hq.id);
    expect(hoodA.orderId).toBeNull();
  });

  it('keeps a warranted Lieutenant safely inside HQ while dispatching his clean crewmate on a 1-man order', () => {
    const { sim, w, gang, team, hq } = setupWarrantCity(962);
    team.memberIds = team.memberIds.slice(0, 1);
    const lt = w.people[team.lieutenantId]!;
    const cleanHood = w.people[team.memberIds[0]!]!;
    lt.buildingId = hq.id;
    cleanHood.buildingId = hq.id;

    attachActiveWarrant(w, gang.id, lt.id);
    expect(personHasActiveWarrant(w, lt.id)).toBe(true);
    expect(personHasActiveWarrant(w, cleanHood.id)).toBe(false);

    const shop = allBuildings(w).find(
      (b) => b.cls === 'commercial' && b.ownerGangId == null && b.state === 'trading',
    )!;
    shop.protection = null;

    const res = issueOrder(w, gang.id, {
      teamId: team.id,
      type: 'extort',
      buildingIds: [shop.id],
      opts: { manpower: 1, preferredHoodId: null },
    });
    expect(res.ok).toBe(true);
    const order = w.orders[team.orderIds.at(-1)!]!;
    tickOrders(w, sim.rng, 1);

    expect(order.assignedIds).toEqual([cleanHood.id]);
    expect(order.assignedIds).not.toContain(lt.id);
    expect(lt.buildingId).toBe(hq.id);
  });

  it('blocks automatic dispatch when everyone in the crew has a warrant, but allows explicit preferredHoodId override', () => {
    const { sim, w, gang, team, hq } = setupWarrantCity(963);
    team.memberIds = team.memberIds.slice(0, 1);
    const lt = w.people[team.lieutenantId]!;
    const wantedHood = w.people[team.memberIds[0]!]!;
    lt.buildingId = hq.id;
    wantedHood.buildingId = hq.id;

    attachActiveWarrant(w, gang.id, lt.id);
    attachActiveWarrant(w, gang.id, wantedHood.id);

    const shop = allBuildings(w).find(
      (b) => b.cls === 'commercial' && b.ownerGangId == null && b.state === 'trading',
    )!;

    const autoRes = issueOrder(w, gang.id, {
      teamId: team.id,
      type: 'explore',
      buildingIds: [shop.id],
      opts: { manpower: 1, preferredHoodId: null },
    });
    expect(autoRes.ok).toBe(false);
    if (!autoRes.ok) {
      expect(autoRes.error).toBe(
        'Everyone in this crew has an active arrest warrant and is laying low.',
      );
    }

    // Explicit preferredHoodId override forces that specific wanted man out
    const forcedRes = issueOrder(w, gang.id, {
      teamId: team.id,
      type: 'explore',
      buildingIds: [shop.id],
      opts: { manpower: 1, preferredHoodId: wantedHood.id },
    });
    expect(forcedRes.ok).toBe(true);
    const order = w.orders[team.orderIds.at(-1)!]!;
    tickOrders(w, sim.rng, 1);
    expect(order.assignedIds).toEqual([wantedHood.id]);
  });

  it('scales 1-click dispatchBuildingOrderDirect (smashUp / raid) down to clean members, filters selectTeam to clean crewmates, renders WARRANT badge, and auto-ducks newly warranted idle street hoods home', () => {
    const { sim, w, gang, team, hq } = setupWarrantCity(964);
    team.memberIds = team.memberIds.slice(0, 1);
    const lt = w.people[team.lieutenantId]!;
    const wantedHood = w.people[team.memberIds[0]!]!;
    lt.buildingId = hq.id;
    wantedHood.buildingId = hq.id;

    attachActiveWarrant(w, gang.id, wantedHood.id);

    // 1. selectTeam & selectCrewTab select ONLY the clean Lieutenant while leaving wantedHood unselected
    useGame.getState().selectTeam(team.id);
    expect(useGame.getState().selectedPersonIds).toEqual([lt.id]);
    expect(selectCrewTab(`team:${team.id}`)).toEqual([lt.id]);

    // Individual card selection still works when the player explicitly isolates wantedHood
    useGame.getState().selectPeople([wantedHood.id]);
    expect(useGame.getState().selectedPersonIds).toEqual([wantedHood.id]);

    // HoodsCommandBar displays crimson WARRANT · LAYING LOW badge on the wanted member card
    const barHtml = renderLiveMarkup(createElement(HoodsCommandBar));
    expect(barHtml).toContain('WARRANT · LAYING LOW');

    // 2. 1-click Smash Up on a 2-man crew (1 wanted + 1 clean) scales manpower to 1 and dispatches only Lt!
    useGame.getState().selectTeam(team.id);
    const targetShop = allBuildings(w).find(
      (b) => b.cls === 'commercial' && b.ownerGangId == null && b.state === 'trading',
    )!;
    targetShop.knowledge[gang.id] = 3;
    const smashAction = buildingActions(w, gang.id, targetShop.id, team.id).find(
      (a) => a.type === 'smashUp',
    )!;
    expect(smashAction).toBeDefined();
    expect(dispatchBuildingOrderDirect(targetShop.id, team.id, smashAction)).toBe(true);

    const smashOrder = w.orders[team.orderIds.at(-1)!]!;
    expect(smashOrder.opts.manpower).toBe(1);
    tickOrders(w, sim.rng, 1);
    expect(smashOrder.assignedIds).toEqual([lt.id]);
    expect(wantedHood.buildingId).toBe(hq.id);

    // 3. An idle outdoor pool hood who newly receives an arrest warrant automatically heads home to HQ
    const poolHood = w.people[gang.poolIds[0]!]!;
    poolHood.status = 'active';
    poolHood.buildingId = null;
    poolHood.inVehicle = false;
    poolHood.orderId = null;
    poolHood.streetOrder = null;
    poolHood.dest = null;
    poolHood.path = [];
    poolHood.pos = { x: hq.lotId >= 0 ? w.lots[hq.lotId].center.x + 120 : 240, y: 240 };

    const now = campaignMinute(w);
    const freshCrime: CrimeRecord = {
      id: w.sequences.crime++,
      week: w.week,
      gangId: gang.id,
      perpetratorId: poolHood.id,
      kind: 'kill',
      buildingId: null,
      victimId: null,
      witnesses: [],
      arrestRisk: 1,
      reported: true,
      reportedAt: now - 60,
    };
    w.crimes.push(freshCrime);
    const file = ensurePoliceFile(w, freshCrime, { ...poolHood.pos });
    file.openedAt = now - 60;
    file.nextReviewAt = 0;
    addCaseEvidence(w, freshCrime, {
      kind: 'direct',
      personId: poolHood.id,
      strength: 75,
      collectedAt: now - 40,
      note: 'Direct identification at the scene.',
    });
    refreshCaseIdentity(w, freshCrime);

    tickPoliceCases(w, new Rng(7));
    expect(caseHasWarrant(w, freshCrime, poolHood.id)).toBe(true);
    expect(poolHood.dest).not.toBeNull();
  });
});
