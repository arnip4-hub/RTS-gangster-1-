import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import {
  bribeOfficial,
  clearStreetOrder,
  employPoliceInArea,
  hireRecruit,
  issueStreetOrder,
  orderAuditTour,
  setWaiting,
} from '../src/sim/api';
import { blockPavement, cityBlockAt } from '../src/sim/cityLayout';
import { campaignMinute, FULL_DAY_MINUTES, FULL_WEEK_MINUTES } from '../src/sim/calendar';
import { addCaseEvidence, ensurePoliceFile } from '../src/sim/caseEvidence';
import { CELL } from '../src/sim/constants';
import { disbandTeam, killPerson } from '../src/sim/execution';
import { raidRtsSite } from '../src/sim/fbiRts';
import { recordTakings } from '../src/sim/finances';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { queueCrimeInquiry, specialistJobActive, tickSpecialistJobs } from '../src/sim/specialistJobs';
import { tickBodyRecovery } from '../src/sim/bodyRecovery';
import { carryBuildingEmergencies, startBuildingEmergency, tickBuildingEmergencies } from '../src/sim/systems/buildingEmergency';
import { defect } from '../src/sim/systems/economy';
import { tickLaw, weeklyLaw } from '../src/sim/systems/law';
import { tickStreetOrders } from '../src/sim/systems/street';
import type { CourtCase, CrimeRecord, Order } from '../src/sim/types';
import { buildingDoor, dist } from '../src/sim/world';

function createRtsSim(seed = 404) {
  const sim = new Sim({ ...defaultGameOptions(), continuousTime: true, citySize: 10, seed, startMoney: 250_000 });
  sim.launchWeek();
  return sim;
}

describe('Category 1 audit critical fixes, save-validation safety, and deadlock prevention', () => {
  it('validates saves when a fatal Sunday-night burningEscape survives two week rollovers', () => {
    const sim = createRtsSim(101);
    const w = sim.world;
    w.orders = {};
    for (const t of Object.values(w.teams)) {
      t.orderIds = [];
      t.timeUsed = 0;
    }

    const site = Object.values(w.buildings).find(
      (b) => b.state === 'trading' && b.cls === 'commercial' && b.ownerPersonId != null,
    )!;
    const victim = w.people[site.ownerPersonId!];
    victim.buildingId = site.id;
    victim.pos = { ...w.lots[site.lotId].center };
    victim.dest = null;
    victim.path = [];
    victim.inVehicle = false;

    w.minute = FULL_WEEK_MINUTES - 1;
    const escaped = startBuildingEmergency(w, sim.rng, site, 'fire', 0, undefined, true);
    expect(escaped.map((p) => p.id)).toContain(victim.id);
    expect(victim.burningEscape?.fatal).toBe(true);

    // Rollover 1: Week 1 -> Week 2 carries the active Sunday-night escape with negative startMinute.
    const week1 = w.week;
    w.week++;
    carryBuildingEmergencies(w, week1, FULL_WEEK_MINUTES);
    w.minute = 0;
    expect(victim.burningEscape!.startMinute).toBeLessThan(0);
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();

    // Advance emergency until the victim dies from burns in Week 2 (corpse retains burningEscape).
    for (let i = 0; i < 15 && victim.status === 'active'; i++) {
      w.minute++;
      tickBuildingEmergencies(w, sim.rng, 1);
    }
    expect(victim.status).toBe('dead');
    expect(victim.burningEscape).toBeDefined();
    expect(victim.emergencyResponse).toBeUndefined();
    expect(victim.shockReaction).toBeUndefined();
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();

    // Rollover 2: Week 2 -> Week 3 leaves corpse's e.week === 2 < w.week === 3 with startMinute < 0.
    const week2 = w.week;
    w.week++;
    carryBuildingEmergencies(w, week2, FULL_WEEK_MINUTES);
    w.minute = 10;
    expect(victim.burningEscape!.week).toBe(week2);
    expect(w.week).toBe(week2 + 1);
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
    expect(() => Sim.fromSave(structuredClone(w))).not.toThrow();
  });

  it('keeps saves valid across disbandTeam kidnapDelivery, defect with prisonIntel, and queued lawyer inquiries', () => {
    const sim = createRtsSim(202);
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    const hood = w.people[team.memberIds[0]];
    const office = Object.values(w.buildings).find((b) => b.isHQ && b.ownerGangId === gang.id)!;

    // 1. Mid-kidnapDelivery order: setWaiting(true) is rejected, and disbandTeam frees captive cleanly.
    const victim = Object.values(w.people).find((p) => p.role === 'owner' && p.status === 'active')!;
    victim.status = 'kidnapped';
    victim.capturedBy = gang.id;
    victim.buildingId = null;
    victim.captivity = {
      stage: 'transport',
      officeId: office.id,
      startedAt: campaignMinute(w),
      reported: false,
      discovered: false,
      searchProgress: 0,
      nextEscapeAt: campaignMinute(w) + 1440,
    };
    const kidnapOrder: Order = {
      id: w.nextId++,
      gangId: gang.id,
      teamId: team.id,
      type: 'kidnap',
      targetBuildingIds: [],
      targetBlockIds: [],
      targetPersonId: victim.id,
      targetPos: null,
      opts: { repeat: false, isPublic: false, priority: false, manpower: 1, wait: false, preferredHoodId: null },
      state: 'travelling',
      cursor: 0,
      workLeft: 10,
      estimatedMinutes: 120,
      assignedIds: [hood.id],
      completedTargets: 0,
      results: [],
      failReason: null,
      isStreetOrder: false,
      kidnapDelivery: { victimId: victim.id, officeId: office.id },
    };
    w.orders[kidnapOrder.id] = kidnapOrder;
    team.orderIds.push(kidnapOrder.id);
    hood.orderId = kidnapOrder.id;

    expect(setWaiting(w, kidnapOrder.id, true).ok).toBe(false);
    disbandTeam(w, gang, team.id, true);
    expect(victim.status).toBe('active');
    expect(victim.captivity).toBeUndefined();
    expect(hood.orderId).toBeNull();
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();

    // 2. Member with prisonIntel sourceId deserts: stale prisonIntel + streetOrder/orderId are cleaned.
    const targetInmate = Object.values(w.people).find((p) => p.id !== hood.id && p.gangId !== gang.id)!;
    gang.prisonIntel = {
      [targetInmate.id]: { prisonId: 0, sourceId: hood.id, learnedAt: campaignMinute(w) },
    };
    hood.streetOrder = { type: 'guard', targetPersonId: null, pos: { ...hood.pos }, buildingId: null };
    defect(w, gang, hood.id);
    expect(hood.gangId).toBeNull();
    expect(hood.streetOrder).toBeNull();
    expect(gang.prisonIntel?.[targetInmate.id]).toBeUndefined();
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();

    // 3. Queued lawyer investigateCrime while lawyer is already travelling on bribeOfficials never writes actorId = -1.
    const lawyer = Object.values(w.people).find((p) => p.role === 'lawyer' && p.gangId == null && p.status === 'active')!;
    expect(hireRecruit(w, gang.id, lawyer.id, 'pool').ok).toBe(true);
    const chief = w.people[w.policeChiefId];
    expect(bribeOfficial(w, gang.id, chief.id).ok).toBe(true);
    tickSpecialistJobs(w, 1);

    const crime: CrimeRecord = {
      id: w.sequences.crime++,
      week: w.week,
      gangId: gang.id,
      perpetratorId: gang.bossId,
      kind: 'extort',
      buildingId: null,
      victimId: null,
      witnesses: [],
      arrestRisk: 0.4,
      reported: true,
      reportedAt: campaignMinute(w),
      investigatorId: w.policeIds[0],
    };
    ensurePoliceFile(w, crime, lawyer.pos);
    w.crimes.push(crime);

    expect(queueCrimeInquiry(w, gang.id, crime.id).ok).toBe(true);
    tickSpecialistJobs(w, 1);
    const inquiry = Object.values(w.specialistJobs!).find((j) => j.crimeId === crime.id)!;
    expect(inquiry.actorId).toBe(lawyer.id);
    expect(inquiry.state).toBe('queued');
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
  });

  it('clears inVehicle on non-fleet police arrival via alight so body recovery dispatches the hearse', () => {
    const sim = createRtsSim(303);
    const w = sim.world;
    w.crimes = [];
    for (const id of w.policeIds) {
      const cop = w.people[id];
      cop.policeTask = undefined;
      cop.emergencyResponse = undefined;
    }

    const victim = Object.values(w.people).find((p) => p.role === 'citizen' && p.status === 'active')!;
    const block = w.blocks.find((b) => !b.layout?.mergedInto && b.lotIds.length > 0)!;
    const corpsePos = blockPavement(block, 3);
    victim.buildingId = null;
    victim.inVehicle = false;
    victim.pos = { ...corpsePos };
    killPerson(w, victim, 'shot in the street');
    expect(victim.bodyRecovery).toEqual({});

    // Isolate the non-fleet fallback from station crew boarding.
    w.policeFleet = {};
    // Pick one officer far enough (> 45m) to drive a non-fleet police car to the scene.
    const officer = w.people[w.policeIds[0]];
    const farBlock = w.blocks.find((b) => !b.layout?.mergedInto && dist(blockPavement(b, 1), corpsePos) > 120)!;
    for (const id of w.policeIds) if (id !== officer.id) w.people[id].status = 'jailed';
    officer.buildingId = null;
    officer.pos = blockPavement(farBlock, 1);
    officer.inVehicle = false;

    const crime: CrimeRecord = {
      id: w.sequences.crime++,
      week: w.week,
      gangId: sim.playerGang.id,
      perpetratorId: sim.playerGang.bossId,
      kind: 'streetKill',
      buildingId: null,
      victimId: victim.id,
      witnesses: [],
      arrestRisk: 0.5,
      reported: true,
      reportedAt: 0,
    };
    const file = ensurePoliceFile(w, crime, corpsePos);
    file.nextReviewAt = 0;
    w.crimes.push(crime);
    w.minute = 60;

    // Dispatch officer; verify they start inVehicle = true without a fleet vehicleKey.
    tickLaw(w, sim.rng);
    const dispatched = w.policeIds.map((id) => w.people[id]).find((p) => p.policeTask?.crimeId === crime.id)!;
    expect(dispatched.vehicleKey).toBeUndefined();
    if (dist(dispatched.pos, corpsePos) > 45) {
      expect(dispatched.inVehicle).toBe(true);
    }

    // Step until officer arrives at the corpse scene and tickBodyRecovery runs.
    for (let i = 0; i < 120 && victim.bodyRecovery?.coveredAt == null; i++) {
      w.minute++;
      tickLaw(w, sim.rng);
      tickBodyRecovery(w);
    }

    expect(dispatched.inVehicle).toBe(false);
    expect(victim.bodyRecovery?.coveredAt).toBeDefined();
    expect(victim.bodyRecovery?.hearseArriveAt).toBeDefined();
  });

  it('prevents street kill orders from shooting indoor targets through building walls', () => {
    const sim = createRtsSim(404);
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    team.weapons.tommy = 2;
    const shooter = w.people[team.lieutenantId];

    const shop = Object.values(w.buildings).find(
      (b) => b.state === 'trading' && b.ownerPersonId != null && b.ownerGangId == null,
    )!;
    const target = w.people[shop.ownerPersonId!];
    const station = Object.values(w.buildings).find(b => b.typeId === 'policeHQ')!;
    target.buildingId = station.id;
    target.pos = { ...w.lots[station.lotId].center };
    target.dest = null;
    target.path = [];
    target.inVehicle = false;
    const initialHp = target.hp;

    const door = buildingDoor(w, shop);
    shooter.buildingId = null;
    shooter.inVehicle = false;
    shooter.pos = { ...door };
    expect(issueStreetOrder(w, gang.id, [shooter.id], 'kill', target.id, null).ok).toBe(true);

    // For 15 minutes while the target remains indoors, zero shots may hit or fire through walls.
    const crimesBefore = w.crimes.length;
    for (let i = 0; i < 15; i++) {
      w.minute++;
      tickStreetOrders(w, sim.rng, 1);
    }
    expect(target.status).toBe('active');
    expect(target.hp).toBe(initialHp);
    expect(w.crimes.length).toBe(crimesBefore);

    // Once the target leaves the fortified zone, the stakeout can turn into street combat.
    const offices = Object.values(w.buildings).filter(b => ['policeHQ', 'policeStation', 'fbiHQ', 'courthouse'].includes(b.typeId));
    const clearDoor = Object.values(w.buildings).map(b => buildingDoor(w, b)).find(pos =>
      offices.every(b => dist(pos, buildingDoor(w, b)) > 60 && dist(pos, w.lots[b.lotId].center) > 60))!;
    for (const officer of [...w.policeIds, ...w.fbiIds, w.policeChiefId]) w.people[officer].status = 'jailed';
    target.buildingId = null;
    target.pos = { x: clearDoor.x + 1.5, y: clearDoor.y };
    shooter.pos = { ...clearDoor };
    for (let i = 0; i < 15 && target.status === 'active' && w.crimes.length === crimesBefore; i++) {
      w.minute++;
      tickStreetOrders(w, sim.rng, 1);
    }
    expect(w.crimes.length > crimesBefore || target.hp < initialHp || target.status === 'dead').toBe(true);
  });

  it('terminates employPolice in a block with < 4 officers, preserves skimming audits across Sunday midnight, and frees raided managers', () => {
    const sim = createRtsSim(505);
    const w = sim.world;
    const gang = sim.playerGang;
    w.orders = {};
    w.specialistJobs = {};
    for (const t of Object.values(w.teams)) {
      t.orderIds = [];
      t.timeUsed = 0;
    }

    const lawyer = Object.values(w.people).find((p) => p.role === 'lawyer' && p.gangId == null && p.status === 'active')!;
    const accountant = Object.values(w.people).find((p) => p.role === 'accountant' && p.gangId == null && p.status === 'active')!;
    expect(hireRecruit(w, gang.id, lawyer.id, 'pool').ok).toBe(true);
    expect(hireRecruit(w, gang.id, accountant.id, 'pool').ok).toBe(true);

    // 1. Place exactly 2 eligible officers in the target block; move all other officers to a distant block.
    const targetBlock = w.blocks.find((b) => !b.layout?.mergedInto && b.lotIds.length > 0)!;
    const otherBlock = w.blocks.find((b) => !b.layout?.mergedInto && b.id !== targetBlock.id && dist(b.center, targetBlock.center) > 150)!;
    const beatPoint = blockPavement(targetBlock, 1);
    const resolvedBlock = cityBlockAt(w, Math.floor(beatPoint.x / CELL), Math.floor(beatPoint.y / CELL))!;

    w.policeIds.forEach((id, idx) => {
      const cop = w.people[id];
      cop.buildingId = null;
      cop.inVehicle = false;
      cop.dest = null;
      cop.path = [];
      cop.pos = idx < 2 ? { ...beatPoint } : blockPavement(otherBlock, 1);
    });
    lawyer.buildingId = null;
    lawyer.pos = { ...beatPoint };
    expect(employPoliceInArea(w, gang.id, [resolvedBlock.id]).ok).toBe(true);
    const tour = Object.values(w.specialistJobs!).find((j) => j.type === 'employPolice')!;

    for (let i = 0; i < 60 && specialistJobActive(tour); i++) {
      tickSpecialistJobs(w, 1);
    }
    expect(tour.state).toBe('done');
    expect(tour.completed).toBe(2);
    expect(gang.employedPoliceIds).toHaveLength(2);

    // 2. Audit crossing Sunday 23:59 -> Monday 00:15 still detects the settled week's skimming.
    const premise = Object.values(w.buildings).find((b) => b.ownerGangId === gang.id && b.managerId != null)!;
    const mgr = w.people[premise.managerId!];
    mgr.loyalty = 20;
    mgr.skills.organization = 1;
    recordTakings(w, mgr.id, 2000, 1500, `building:${premise.id}`);

    w.minute = FULL_WEEK_MINUTES - 10;
    accountant.buildingId = null;
    accountant.pos = buildingDoor(w, premise);
    expect(orderAuditTour(w, gang.id, { buildingIds: [premise.id] }).ok).toBe(true);
    const auditJob = Object.values(w.specialistJobs!).find((j) => j.type === 'audit')!;

    // Start audit work for 10 minutes on Sunday night, then cross Sunday midnight settlement into Week 2.
    tickSpecialistJobs(w, 10);
    expect(auditJob.state).toBe('working');
    sim.finishWeek();
    expect(w.week).toBe(2);
    expect(specialistJobActive(auditJob)).toBe(true);

    for (let i = 0; i < 40 && specialistJobActive(auditJob); i++) {
      w.minute++;
      tickSpecialistJobs(w, 1);
    }
    expect(auditJob.state).toBe('done');
    const record = w.auditRecords![`building:${premise.id}`];
    expect(record.withheld).toBeGreaterThanOrEqual(500);
    expect(auditJob.result).toContain('SKIMMING');

    // 3. FBI raidRtsSite clears buildingId when returning an unarrested manager to poolIds.
    const raidedSite = premise.hidesId != null ? w.buildings[premise.hidesId]! : premise;
    raidedSite.cls = 'illegal';
    raidedSite.isHQ = false;
    raidedSite.stock.liquor = 25;
    raidedSite.managerId = mgr.id;
    mgr.buildingId = raidedSite.id;
    // Manager is temporarily incapacitated so tryCaseArrest does not arrest them inside, testing pool return cleanup.
    mgr.status = 'beaten';
    const agent = w.people[w.fbiIds[0]];
    agent.buildingId = null;
    agent.pos = buildingDoor(w, premise);
    const raidCrime: CrimeRecord = {
      id: w.sequences.crime++,
      week: w.week,
      gangId: gang.id,
      perpetratorId: mgr.id,
      kind: 'bootlegging',
      buildingId: premise.id,
      victimId: null,
      witnesses: [],
      arrestRisk: 0.7,
      reported: true,
      reportedAt: campaignMinute(w) - 120,
    };
    const raidFile = ensurePoliceFile(w, raidCrime, agent.pos, 'fbi');
    addCaseEvidence(w, raidCrime, { kind: 'direct', strength: 60, buildingId: premise.id, collectedAt: campaignMinute(w) - 60, note: 'Surveillance' });
    raidFile.raidDueAt = campaignMinute(w) - 1;
    w.crimes.push(raidCrime);

    expect(raidRtsSite(w, sim.rng, premise, agent)).toBe(true);
    expect(mgr.buildingId).toBeNull();
    expect(gang.poolIds).toContain(mgr.id);

    // Also verify clearStreetOrder cleans up boarding vehicle reservations cleanly.
    const poolHood = w.people[gang.poolIds.find((id) => w.people[id]?.status === 'active')!];
    if (poolHood) {
      gang.vehicles.coupe = Math.max(1, gang.vehicles.coupe);
      const farDest = blockPavement(otherBlock, 2);
      if (issueStreetOrder(w, gang.id, [poolHood.id], 'goTo', null, farDest).ok) {
        expect(clearStreetOrder(w, [poolHood.id]).ok).toBe(true);
        expect(poolHood.vehicleKey).toBeUndefined();
        expect(poolHood.inVehicle).toBe(false);
        expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
      }
    }
  });

  it('retains sourceCrime for appealing court cases across weeklyLaw and prioritizes fresh police files ahead of cold files', () => {
    const sim = createRtsSim(606);
    const w = sim.world;
    const gang = sim.playerGang;
    const defendant = w.people[w.teams[gang.teamIds[0]].memberIds[0]];
    w.crimes = [];
    w.cases = {};

    // 1. Appealing case whose sourceCrime is > 8 weeks old must retain its sourceCrime in weeklyLaw.
    const oldCrime: CrimeRecord = {
      id: w.sequences.crime++,
      week: 1,
      gangId: gang.id,
      perpetratorId: defendant.id,
      kind: 'extort',
      buildingId: null,
      victimId: null,
      witnesses: [],
      arrestRisk: 0.5,
      reported: true,
      reportedAt: 100,
    };
    const oldFile = ensurePoliceFile(w, oldCrime, defendant.pos);
    oldFile.stage = 'closed';
    oldFile.proceduralError = { officerId: w.policeIds[0], at: 120, dueAt: 300 };
    w.crimes.push(oldCrime);

    const court: CourtCase = {
      id: w.sequences.court++,
      gangId: gang.id,
      defendantId: defendant.id,
      crime: 'Extortion',
      sourceCrimeId: oldCrime.id,
      judgeId: w.judgeIds[0],
      daId: w.daIds[0],
      witnessIds: [],
      jurorIds: [],
      weeksToTrial: 0,
      status: 'appealing',
      knowsWitnesses: false,
      knowsJurors: false,
      judgeBribed: false,
      strength: 50,
      appealDueAt: campaignMinute(w) + 5000,
      appealDecision: 'pending',
    };
    w.cases[court.id] = court;

    // Also add an unreferenced closed crime from Week 1 to confirm stale closed crimes ARE pruned.
    const staleClosed: CrimeRecord = {
      id: w.sequences.crime++,
      week: 1,
      gangId: gang.id,
      perpetratorId: defendant.id,
      kind: 'extort',
      buildingId: null,
      victimId: null,
      witnesses: [],
      arrestRisk: 0.2,
      reported: true,
      reportedAt: 50,
    };
    ensurePoliceFile(w, staleClosed, defendant.pos).stage = 'closed';
    w.crimes.push(staleClosed);

    w.week = 12;
    weeklyLaw(w, sim.rng);
    expect(w.crimes.some((c) => c.id === oldCrime.id)).toBe(true);
    expect(w.crimes.some((c) => c.id === staleClosed.id)).toBe(false);

    // 2. Fresh reported crime is reviewed immediately even when 10 older cold files have nextReviewAt <= now.
    const now = campaignMinute(w);
    for (let i = 0; i < 10; i++) {
      const coldCrime: CrimeRecord = {
        id: w.sequences.crime++,
        week: w.week - 1,
        gangId: gang.id,
        perpetratorId: defendant.id,
        kind: 'extort',
        buildingId: null,
        victimId: null,
        witnesses: [],
        arrestRisk: 0.3,
        reported: true,
        reportedAt: now - 5 * FULL_DAY_MINUTES,
      };
      const cf = ensurePoliceFile(w, coldCrime, defendant.pos);
      cf.stage = 'cold';
      cf.lastLeadAt = now - 5 * FULL_DAY_MINUTES;
      cf.nextReviewAt = now - 10;
      w.crimes.push(coldCrime);
    }

    const freshCrime: CrimeRecord = {
      id: w.sequences.crime++,
      week: w.week,
      gangId: gang.id,
      perpetratorId: defendant.id,
      kind: 'kill',
      buildingId: null,
      victimId: null,
      witnesses: [],
      arrestRisk: 0.8,
      reported: true,
      reportedAt: now - 60,
    };
    const freshFile = ensurePoliceFile(w, freshCrime, defendant.pos);
    addCaseEvidence(w, freshCrime, {
      kind: 'direct',
      strength: 75,
      personId: defendant.id,
      collectedAt: now - 45,
      note: 'Direct eyewitness identification',
    });
    freshFile.nextReviewAt = now;
    w.crimes.push(freshCrime);

    tickLaw(w, sim.rng);
    expect(freshFile.stage).toBe('wanted');
    expect(freshFile.warrantAt).toBe(now);
  });
});
