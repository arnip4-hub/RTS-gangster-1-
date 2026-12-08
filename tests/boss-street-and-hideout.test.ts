import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { bossDeploymentStatus, streetRoster } from '../src/app/streetRoster';
import { bossInsideOffice, streetPersonVisible } from '../src/render/characterPresentation';
import {
  attachBossEscort,
  dismissBossEscort,
  issueOrder,
  issueStreetOrder,
  returnToBase,
  sellBuilding,
  setBossLayLow,
  stepBossOutside,
} from '../src/sim/api';
import { ensurePoliceFile } from '../src/sim/caseEvidence';
import { RTS_MINUTES_PER_SECOND } from '../src/sim/constants';
import { burnBuilding } from '../src/sim/execution/teamLifecycle';
import { isConcealedFromGang, personMapPosition } from '../src/sim/mapIntel';
import { clearDestination } from '../src/sim/movement';
import { tickPoliceCases } from '../src/sim/policeCases';
import { Sim } from '../src/sim/sim';
import { weeklyOpinion } from '../src/sim/systems/opinion';
import { tickStreetOrders } from '../src/sim/systems/street';
import type { Building, WorldState } from '../src/sim/types';
import { allocateWeapons } from '../src/sim/weapons';
import { allBuildings, buildingDoor, dist } from '../src/sim/world';
import { buildingDispatchRoster } from '../src/ui/buildingDispatchSelection';

function createScene() {
  const sim = new Sim({
    ...defaultGameOptions(),
    seed: 404,
    citySize: 10,
    startHoods: 5,
    startMoney: 250_000,
  });
  sim.launchWeek();
  const w = sim.world;
  const gang = sim.playerGang;
  const boss = w.people[gang.bossId];
  const hq = allBuildings(w).find((b) => b.ownerGangId === gang.id && b.isHQ)!;
  const front = allBuildings(w).find((b) => b.ownerGangId === gang.id && !b.isHQ && b.cls !== 'empty')!;

  // Claim a distant commercial storefront (> DRIVE_MIN_DISTANCE = 150m from HQ) as a secondary safehouse.
  const safehouse = allBuildings(w)
    .filter(
      (b): b is Building =>
        b.ownerGangId == null &&
        b.cls === 'commercial' &&
        b.state === 'trading' &&
        dist(buildingDoor(w, b), buildingDoor(w, hq)) > 220,
    )
    .sort((a, b) => dist(buildingDoor(w, a), buildingDoor(w, hq)) - dist(buildingDoor(w, b), buildingDoor(w, hq)))[0]!;
  safehouse.ownerGangId = gang.id;
  safehouse.protection = null;
  safehouse.knowledge = { [gang.id]: 4 };

  return { sim, w, gang, boss, hq, front, safehouse };
}

describe('Boss direct street control, doorway exit, cache vehicles & weapons', () => {
  it('exits cleanly through buildingDoor, prioritizes cache weapons & cars, renders on the 3D street, and steps back inside HQ on return', () => {
    const { sim, w, gang, boss, hq, safehouse } = createScene();
    gang.weapons.tommy = 1;
    gang.weapons.pistol = 1;
    gang.vehicles.coupe = 1;

    // Starts indoors at HQ: off the 3D street and excluded from streetRoster(w, gang).
    expect(boss.buildingId).toBe(hq.id);
    expect(bossInsideOffice(boss)).toBe(true);
    expect(streetPersonVisible(boss, null)).toBe(false);
    expect(streetRoster(w, gang).count).toBe(0);
    expect(bossDeploymentStatus(w, gang).state).toBe('atHq');

    // Step outside onto the HQ pavement doorway (never walking through walls from lot.center).
    const hqDoor = buildingDoor(w, hq);
    expect(stepBossOutside(w, gang.id).ok).toBe(true);
    expect(boss.buildingId).toBeNull();
    expect(boss.pos).toEqual(hqDoor);
    expect(bossInsideOffice(boss)).toBe(false);
    expect(streetPersonVisible(boss, null)).toBe(true);
    expect(bossDeploymentStatus(w, gang).state).toBe('onStreet');
    expect(streetRoster(w, gang).count).toBe(0);

    // Deployed Boss gets first pick of gang cache firearms ahead of idle pool hoods.
    expect(allocateWeapons(w).get(boss.id)).toBe('tommy');

    // Cross-town street order allocates an HQ cache car (`cache:${gang.id}:coupe:0`).
    const farDest = buildingDoor(w, safehouse);
    expect(issueStreetOrder(w, gang.id, [boss.id], 'goTo', null, farDest).ok).toBe(true);
    expect(boss.vehicleKey).toBe(`cache:${gang.id}:coupe:0`);

    for (let i = 0; i < 120 && boss.streetOrder != null; i++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    }
    expect(boss.streetOrder).toBeNull();
    expect(dist(boss.pos, farDest)).toBeLessThan(6);
    expect(streetPersonVisible(boss, null)).toBe(true);

    // Return to base sends the Boss back to HQ and re-seats him indoors upon arrival.
    expect(returnToBase(w, gang.id, boss.id).ok).toBe(true);
    for (let i = 0; i < 120 && boss.buildingId !== hq.id; i++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    }
    expect(boss.buildingId).toBe(hq.id);
    expect(bossInsideOffice(boss)).toBe(true);
    expect(bossDeploymentStatus(w, gang).state).toBe('atHq');
  });
});

describe('Hide Out / Lay Low ("Go to the Mattresses"), fog-of-war secrecy & compromise safety', () => {
  it('conceals the Boss in an unscouted hideout so rival hit squads check HQ empty and transition into a street hunt', () => {
    const { sim, w, gang, boss, hq, safehouse } = createScene();
    gang.vehicles.coupe = 1;

    // Clear unrelated rival orders for a focused fog-of-war check.
    w.orders = {};
    for (const t of Object.values(w.teams)) {
      t.orderIds = [];
      t.timeUsed = 0;
    }

    const rival = Object.values(w.gangs).find((g) => !g.isPlayer)!;
    const rivalTeam = w.teams[rival.teamIds[0]];
    rivalTeam.vehicles.coupe = 1;
    rivalTeam.weapons.tommy = 2;
    for (const memberId of [rivalTeam.lieutenantId, ...rivalTeam.memberIds]) {
      const m = w.people[memberId];
      if (!m) continue;
      m.status = 'active';
      m.orderId = null;
      m.streetOrder = null;
      m.buildingId = null;
      clearDestination(m);
    }

    // Rival knows who the Boss is AND has fully scouted the player's HQ,
    // while the player's across-town safehouse remains unscouted (knowledge < 3).
    if (!rival.knownPeople.includes(boss.id)) rival.knownPeople.push(boss.id);
    hq.knowledge[rival.id] = 3;
    if (hq.frontId != null && w.buildings[hq.frontId]) {
      w.buildings[hq.frontId].knowledge[rival.id] = 3;
    }
    safehouse.knowledge[rival.id] = 0;

    // Player sends the Boss to Hide Out across town.
    expect(setBossLayLow(w, gang.id, true, safehouse.id).ok).toBe(true);
    for (let i = 0; i < 120 && !(boss.buildingId === safehouse.id && boss.layingLow); i++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    }
    expect(boss.buildingId).toBe(safehouse.id);
    expect(boss.layingLow).toBe(true);
    expect(bossDeploymentStatus(w, gang).state).toBe('hiding');
    expect(isConcealedFromGang(w, rival.id, boss)).toBe(true);
    expect(personMapPosition(w, rival.id, boss)).toBeNull();

    // Save/load round-trip preserves hideout state cleanly.
    const restored = Sim.fromSave(JSON.parse(JSON.stringify(w)) as WorldState);
    expect(restored.world.people[boss.id].layingLow).toBe(true);
    expect(restored.world.people[boss.id].buildingId).toBe(safehouse.id);

    // Rival dispatches a Kill hit squad targeting the player Boss (clear any AI orders queued during Boss travel).
    for (const oid of [...rivalTeam.orderIds]) delete w.orders[oid];
    rivalTeam.orderIds = [];
    rivalTeam.timeUsed = 0;
    const rivalLt = w.people[rivalTeam.lieutenantId];
    const hqDoor = buildingDoor(w, hq);
    for (const mid of [rivalTeam.lieutenantId, ...rivalTeam.memberIds]) {
      const m = w.people[mid];
      if (!m) continue;
      m.status = 'active';
      m.orderId = null;
      delete m.resumeOrderId;
      m.streetOrder = null;
      m.buildingId = null;
      m.inVehicle = false;
      delete m.vehicleKey;
      m.pos = { x: hqDoor.x + 8, y: hqDoor.y };
      clearDestination(m);
    }
    expect(
      issueOrder(w, rival.id, {
        teamId: rivalTeam.id,
        type: 'kill',
        personId: boss.id,
        opts: { manpower: 1, preferredHoodId: rivalLt.id },
      }).ok,
    ).toBe(true);

    const hitOrder = w.orders[rivalTeam.orderIds[0]];
    for (let i = 0; i < 20 && !hitOrder.checkedHqForTarget; i++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    }

    // Hit squad checked HQ, found the Boss gone, did NOT kill him across town, and switched to street hunting!
    expect(boss.status).toBe('active');
    expect(hitOrder.checkedHqForTarget).toBe(true);
    expect(hitOrder.hunting).toBe(true);
    expect(w.messages.some((m) => m.text.includes('headquarters') && m.text.includes('empty'))).toBe(true);

    // Once the rival scouts the safehouse to knowledge >= 3, concealment is broken.
    safehouse.knowledge[rival.id] = 3;
    expect(isConcealedFromGang(w, rival.id, boss)).toBe(false);
    expect(personMapPosition(w, rival.id, boss)).toEqual(w.lots[safehouse.lotId].center);
  });

  it('protects a laying-low Boss from open-street patrol warrants, applies -1 weekly bunker loyalty drift, and ejects him if compromised', () => {
    const { sim, w, gang, boss, safehouse } = createScene();
    boss.buildingId = safehouse.id;
    boss.pos = { ...w.lots[safehouse.lotId].center };
    expect(setBossLayLow(w, gang.id, true, safehouse.id).ok).toBe(true);
    expect(boss.layingLow).toBe(true);

    // Active street warrant on the Boss, with a beat officer standing right outside the undiscovered safehouse door.
    const crimeId = w.sequences.crime++;
    const crime = {
      id: crimeId,
      week: w.week,
      gangId: gang.id,
      perpetratorId: boss.id,
      kind: 'kill',
      buildingId: null,
      victimId: null,
      witnesses: [],
      reported: true,
      reportedAt: 100,
      arrestRisk: 0.8,
    };
    w.crimes.push(crime);
    const file = ensurePoliceFile(w, crime, { x: 20, y: 20 }, 'police');
    file.suspectId = boss.id;
    file.identityConfidence = 95;
    file.stage = 'wanted';
    file.warrantAt = 100;
    file.warrantExpiresAt = 99_999;

    const cop = w.people[w.policeIds[0]];
    cop.status = 'active';
    cop.buildingId = null;
    cop.pos = buildingDoor(w, safehouse);
    tickPoliceCases(w, sim.rng, 5);
    expect(boss.status).toBe('active');
    expect(boss.layingLow).toBe(true);

    // Weekly settlement bunker trade-off: -1 loyalty on crew while Boss hides away from HQ.
    const poolHood = w.people[gang.poolIds[0]];
    const loyaltyBefore = poolHood.loyalty;
    weeklyOpinion(w, sim.rng);
    expect(poolHood.loyalty).toBe(Math.max(0, loyaltyBefore - 1));

    // Compromise safety: fire or sale ejects the Boss onto buildingDoor with an urgent alert.
    w.messages = [];
    burnBuilding(w, safehouse);
    expect(boss.buildingId).toBeNull();
    expect(boss.layingLow).toBeUndefined();
    expect(boss.pos).toEqual(buildingDoor(w, safehouse));
    expect(w.messages.some((m) => m.text.includes('Hideout compromised'))).toBe(true);

    // Also verify sale ejection on another owned storefront.
    const secondHideout = allBuildings(w).find(
      (b) => b.ownerGangId === gang.id && !b.isHQ && b.cls === 'commercial' && b.hidesId == null && b.id !== safehouse.id,
    );
    if (secondHideout) {
      boss.buildingId = secondHideout.id;
      boss.pos = { ...w.lots[secondHideout.lotId].center };
      expect(setBossLayLow(w, gang.id, true, secondHideout.id).ok).toBe(true);
      expect(sellBuilding(w, gang.id, secondHideout.id).ok).toBe(true);
      expect(boss.buildingId).toBeNull();
      expect(boss.layingLow).toBeUndefined();
      expect(boss.pos).toEqual(buildingDoor(w, secondHideout));
    }
  });
});

describe('Bodyguard escort & building dispatch integration', () => {
  it('attaches 2 armed bodyguards who share the Boss cache car, hide out together, and return fire on attackers', () => {
    const { sim, w, gang, boss, safehouse } = createScene();
    gang.vehicles.coupe = 1;
    gang.vehicles.speedster = 1;
    gang.weapons.tommy = 1;
    gang.weapons.rifle = 2;

    expect(attachBossEscort(w, gang.id, 2).ok).toBe(true);
    const status = bossDeploymentStatus(w, gang);
    expect(status.escortIds).toHaveLength(2);
    expect(boss.buildingId).toBeNull();

    // Building dispatch 'boss' source includes the Boss and his active bodyguards.
    const dispatchGroup = buildingDispatchRoster(w, gang.id, 'boss', []);
    expect(dispatchGroup.map((p) => p.id)).toEqual([boss.id, ...status.escortIds]);

    // Issuing a cross-town Hide Out order to [boss.id] automatically synchronizes both bodyguards into the same 4-seat Coupe!
    expect(issueStreetOrder(w, gang.id, [boss.id], 'hideOut', null, null, safehouse.id).ok).toBe(true);
    const guards = status.escortIds.map((id) => w.people[id]);
    expect(boss.vehicleKey).toBe(`cache:${gang.id}:coupe:0`);
    for (const g of guards) {
      expect(g.vehicleKey).toBe(boss.vehicleKey);
      expect(g.streetOrder?.type).toBe('hideOut');
      expect(g.streetOrder?.buildingId).toBe(safehouse.id);
    }

    for (let i = 0; i < 120 && guards.some((g) => g.buildingId !== safehouse.id); i++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
    }
    expect(boss.buildingId).toBe(safehouse.id);
    expect(boss.layingLow).toBe(true);
    for (const g of guards) {
      expect(g.buildingId).toBe(safehouse.id);
      expect(g.layingLow).toBe(true);
    }

    // Step back outside with the escort and verify bodyguards counter-attack an assailant targeting the Boss.
    expect(stepBossOutside(w, gang.id).ok).toBe(true);
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer)!;
    const assassin = w.people[w.teams[rival.teamIds[0]].lieutenantId];
    assassin.status = 'active';
    assassin.buildingId = null;
    assassin.inVehicle = false;
    clearDestination(assassin);
    // Place within the bodyguard threat radius on the street so the rifle-armed escort opens fire immediately.
    assassin.pos = { x: boss.pos.x + 12, y: boss.pos.y };
    assassin.streetOrder = { type: 'kill', targetPersonId: boss.id, pos: null };

    tickStreetOrders(w, sim.rng, 0.1);
    const updatedAssassin = w.people[assassin.id];
    const escortEngagedOrDroppedAssassin =
      updatedAssassin.status === 'dead' ||
      ((updatedAssassin.underFireUntil ?? 0) > 0 &&
        guards.every((g) => g.streetOrder?.type === 'kill' && g.streetOrder.targetPersonId === assassin.id));
    expect(escortEngagedOrDroppedAssassin).toBe(true);

    expect(dismissBossEscort(w, gang.id).ok).toBe(true);
    expect(bossDeploymentStatus(w, gang).escortIds).toEqual([]);
  });
});
