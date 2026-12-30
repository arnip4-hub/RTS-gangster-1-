import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import {
  AI_REACTION_COOLDOWN_MINUTES,
  aiDayNightOrderBias,
  aiTimePhase,
  liveAiDue,
  notifyAiIncident,
  planIdleCrews,
} from '../src/sim/ai';
import { issueOrder } from '../src/sim/api';
import { setAttitude } from '../src/sim/attitudes';
import { Rng } from '../src/sim/rng';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import type { OrderType } from '../src/sim/types';
import { allBuildings, buildingDoor, teamsOf } from '../src/sim/world';

const NOCTURNAL_VIOLENT: readonly OrderType[] = [
  'torch',
  'bomb',
  'smashUp',
  'raid',
  'hijack',
  'kill',
  'kidnap',
];

const DAYTIME_COMMERCIAL: readonly OrderType[] = [
  'explore',
  'extort',
  'collectProtection',
  'recruit',
  'buyPremises',
  'setUpBusiness',
  'guardBusiness',
];

function prepareRivalForClockTrial(seed: number, minuteOfWeek: number): OrderType[] {
  const sim = new Sim({ ...defaultGameOptions(), seed, citySize: 12, startHoods: 6 });
  sim.launchWeek();
  const w = sim.world;
  w.minute = minuteOfWeek;

  const rival = Object.values(w.gangs).find((g) => !g.isPlayer && !g.eliminated)!;
  const player = sim.playerGang;
  rival.personality = 'aggressive';
  rival.offered[player.id] = 'war';
  player.offered[rival.id] = 'war';
  rival.cash = 60_000;
  rival.weapons.tommy = 4;
  rival.weapons.explosives = 4;
  rival.vehicles.coupe = 2;
  delete rival.aiGoal;

  // Give the rival high hostility and scouted intel on player premises so both commercial and violent options are legal.
  setAttitude(w.people[rival.bossId], player.id, { hostility: 92, fear: 0 });
  if (!allBuildings(w).some((b) => b.ownerGangId === player.id && !b.isHQ)) {
    const extraPlayerShop = allBuildings(w).find((b) => !b.isHQ && b.ownerGangId == null && b.cls === 'commercial' && b.state === 'trading')!;
    extraPlayerShop.ownerGangId = player.id;
    extraPlayerShop.knowledge[player.id] = 4;
  }
  for (const b of allBuildings(w)) {
    if (b.ownerGangId === player.id && !b.isHQ) {
      b.knowledge[rival.id] = 4;
    }
  }
  for (const pId of [player.bossId, ...player.teamIds.map((tid) => w.teams[tid].lieutenantId)]) {
    if (!rival.knownPeople.includes(pId)) rival.knownPeople.push(pId);
  }

  // Clear existing orders so all rival crews pick fresh orders at this exact hour.
  w.orders = {};
  for (const team of teamsOf(w, rival)) {
    team.orderIds = [];
    team.timeUsed = 0;
    team.weapons.pistol = 2;
    team.weapons.explosives = 1;
    team.vehicles.coupe = 1;
    for (const pid of [team.lieutenantId, ...team.memberIds]) {
      const p = w.people[pid];
      if (!p) continue;
      p.orderId = null;
      p.streetOrder = null;
      delete p.resumeOrderId;
    }
  }

  planIdleCrews(w, rival, false, new Rng(seed * 97 + minuteOfWeek));
  return Object.values(w.orders)
    .filter((o) => o.gangId === rival.id)
    .map((o) => o.type);
}

describe('AI day/night tactical weighting and immediate incident responses', () => {
  it('weights AI crews toward daytime commercial/scouting ops at 11:00 and covert/violent ops at 01:00', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 701, citySize: 10 });
    sim.world.minute = 11 * 60;
    expect(aiTimePhase(sim.world)).toBe('day');
    expect(aiDayNightOrderBias('explore', 'day')).toBeGreaterThan(0);
    expect(aiDayNightOrderBias('bomb', 'day')).toBeLessThan(0);

    sim.world.minute = 1 * 60;
    expect(aiTimePhase(sim.world)).toBe('night');
    expect(aiDayNightOrderBias('torch', 'night')).toBeGreaterThan(0);
    expect(aiDayNightOrderBias('extort', 'night')).toBeLessThan(0);

    let dayCommercial = 0;
    let dayViolent = 0;
    let nightCommercial = 0;
    let nightViolent = 0;

    for (let s = 1; s <= 16; s++) {
      for (const t of prepareRivalForClockTrial(800 + s, 11 * 60)) {
        if (DAYTIME_COMMERCIAL.includes(t)) dayCommercial++;
        if (NOCTURNAL_VIOLENT.includes(t)) dayViolent++;
      }
      for (const t of prepareRivalForClockTrial(800 + s, 1 * 60)) {
        if (DAYTIME_COMMERCIAL.includes(t)) nightCommercial++;
        if (NOCTURNAL_VIOLENT.includes(t)) nightViolent++;
      }
    }

    expect(dayCommercial).toBeGreaterThan(dayViolent);
    expect(nightViolent).toBeGreaterThan(dayViolent);
    expect(dayCommercial).toBeGreaterThan(nightCommercial);
  });

  it('dispatches an idle or scouting armed rival crew immediately on building attack while respecting cooldown and preserving high-value orders', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 912, citySize: 12, startHoods: 8 });
    sim.launchWeek();
    const w = sim.world;
    const player = sim.playerGang;
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer && !g.eliminated)!;

    // Pick a minute far from the 30-minute LIVE_AI_INTERVAL tick for this rival.
    let startMinute = 601;
    while (liveAiDue(startMinute, rival.id) || liveAiDue(startMinute + 1, rival.id)) {
      startMinute++;
    }
    w.minute = startMinute;

    const rivalSites = allBuildings(w).filter((b) => b.ownerGangId === rival.id && !b.isHQ && b.state === 'trading');
    const targetSite = rivalSites[0] ?? allBuildings(w).find((b) => b.ownerGangId === rival.id)!;
    const rivalTeams = teamsOf(w, rival);
    expect(rivalTeams.length).toBeGreaterThanOrEqual(1);

    // Clear existing rival orders; give team 0 a pistol and a free HQ coupe so it can respond immediately by car.
    for (const t of rivalTeams) {
      for (const oid of t.orderIds) delete w.orders[oid];
      t.orderIds = [];
      t.timeUsed = 0;
      t.vehicles = { truck: 0, coupe: 0, speedster: 0 , panelVan: 0, touringSedan: 0, armoredLimo: 0 };
      for (const pid of [t.lieutenantId, ...t.memberIds]) {
        const p = w.people[pid];
        if (!p) continue;
        p.buildingId = null;
        p.orderId = null;
        p.streetOrder = null;
        delete p.resumeOrderId;
      }
    }
    const responderTeam = rivalTeams[0];
    responderTeam.weapons.pistol = 2;
    rival.vehicles.coupe = Math.max(1, rival.vehicles.coupe ?? 0);

    // Put responderTeam on a low-priority 'explore' order to verify low-priority scouting is cleanly preempted.
    const scoutBlock = w.blocks.find((blk) => allBuildings(w).some((b) => b.blockId === blk.id && b.ownerGangId == null))!;
    expect(issueOrder(w, rival.id, { teamId: responderTeam.id, type: 'explore', blockIds: [scoutBlock.id] }).ok).toBe(true);

    // If the rival has a second crew, place it on an active raid to ensure high-value orders are never aborted.
    let busyRaidOrderId: number | null = null;
    if (rivalTeams.length > 1) {
      const playerSite = allBuildings(w).find((b) => b.ownerGangId === player.id && !b.isHQ)!;
      playerSite.knowledge[rival.id] = 4;
      rivalTeams[1].weapons.tommy = 1;
      const raidRes = issueOrder(w, rival.id, {
        teamId: rivalTeams[1].id,
        type: 'raid',
        buildingIds: [playerSite.id],
      });
      if (raidRes.ok) {
        busyRaidOrderId = rivalTeams[1].orderIds.at(-1)!;
        w.orders[busyRaidOrderId].state = 'travelling';
      }
    }

    // Place a player crew at the rival's owned building right as its Torch attack resolves on the next 1-minute tick.
    const playerTeam = w.teams[player.teamIds[0]];
    for (const oid of playerTeam.orderIds) delete w.orders[oid];
    playerTeam.orderIds = [];
    playerTeam.timeUsed = 0;
    const door = buildingDoor(w, targetSite);
    const attackerIds = [playerTeam.lieutenantId, ...playerTeam.memberIds].filter((pid) => w.people[pid]);
    for (const pid of attackerIds) {
      const p = w.people[pid]!;
      p.buildingId = null;
      p.inVehicle = false;
      delete p.vehicleKey;
      p.orderId = null;
      p.streetOrder = null;
      p.pos = { ...door };
    }
    targetSite.knowledge[player.id] = 4;
    expect(issueOrder(w, player.id, { teamId: playerTeam.id, type: 'torch', buildingIds: [targetSite.id] }).ok).toBe(true);
    const torchOrder = w.orders[playerTeam.orderIds.at(-1)!];
    torchOrder.state = 'executing';
    torchOrder.assignedIds = [...attackerIds];
    for (const pid of attackerIds) w.people[pid].orderId = torchOrder.id;
    torchOrder.workLeft = 1;

    // Advance just 1 game minute — Torch executes immediately and triggers notifyAiIncident without waiting 30 min!
    sim.advance(1, 1);

    const responderMembers = [responderTeam.lieutenantId, ...responderTeam.memberIds].map((id) => w.people[id]);
    const dispatchedViaStreet = responderMembers.some((p) => p?.streetOrder != null);
    const dispatchedViaOrder = responderTeam.orderIds.some((oid) => {
      const o = w.orders[oid];
      return o && (o.type === 'guardBusiness' || o.type === 'patrol');
    });
    expect(dispatchedViaStreet || dispatchedViaOrder).toBe(true);
    expect(rival.aiLastReactionAt).toBeDefined();

    if (busyRaidOrderId != null) {
      expect(w.orders[busyRaidOrderId].state).not.toBe('cancelled');
    }

    // Cooldown prevents thrashing if another incident happens 5 game minutes later.
    w.minute += 5;
    const blockedByCooldown = notifyAiIncident(
      w,
      { victimGangId: rival.id, kind: 'buildingAttack', pos: door, buildingId: targetSite.id },
      sim.rng,
    );
    expect(blockedByCooldown).toBe(false);

    // Reset responder crew to idle and advance past cooldown -> dispatches cleanly again.
    for (const oid of responderTeam.orderIds) delete w.orders[oid];
    responderTeam.orderIds = [];
    for (const p of responderMembers) {
      if (!p) continue;
      p.orderId = null;
      p.streetOrder = null;
    }
    w.minute += AI_REACTION_COOLDOWN_MINUTES;
    const afterCooldown = notifyAiIncident(
      w,
      { victimGangId: rival.id, kind: 'buildingAttack', pos: door, buildingId: targetSite.id },
      sim.rng,
    );
    expect(afterCooldown).toBe(true);
    expect(() => validateSaveWorld(JSON.parse(JSON.stringify(w)))).not.toThrow();
  });
});
