import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { planGang, planIdleCrews } from '../src/sim/ai';
import { actOnAuditFindings, manageAccountantAudits, manageStaffVehicles } from '../src/sim/ai/auditsAndStaff';
import { buildLegalCrewJobs, isCrimeDisclosedToGang, manageLegalWarfare } from '../src/sim/ai/legalWarfare';
import { cancelOrder, COURT_APPEAL_COST, hireRecruit } from '../src/sim/api';
import { campaignMinute, FULL_DAY_MINUTES } from '../src/sim/calendar';
import { ensurePoliceFile } from '../src/sim/caseEvidence';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { specialistJobActive, tickSpecialistJobs } from '../src/sim/specialistJobs';
import { tickRtsCourts } from '../src/sim/rtsCourts';
import type { CourtCase } from '../src/sim/types';
import { allBuildings, buildingDoor, teamsOf } from '../src/sim/world';

function setupRivalFixture(seed = 808) {
  const sim = new Sim({
    ...defaultGameOptions(),
    seed,
    citySize: 10,
    startHoods: 6,
    continuousTime: true,
  });
  sim.launchWeek();
  const w = sim.world;
  w.minute = 10 * 60; // Daytime 10:00
  const rival = Object.values(w.gangs).find((g) => !g.isPlayer && !g.eliminated)!;
  rival.cash = 28_000;

  // Hire an active Lawyer and Accountant onto the rival gang roster.
  const freeLawyer = Object.values(w.people).find((p) => p.role === 'lawyer' && p.gangId == null && p.status === 'active')!;
  const freeAccountant = Object.values(w.people).find((p) => p.role === 'accountant' && p.gangId == null && p.status === 'active')!;
  expect(hireRecruit(w, rival.id, freeLawyer.id, 'pool').ok).toBe(true);
  expect(hireRecruit(w, rival.id, freeAccountant.id, 'pool').ok).toBe(true);

  // Cancel any initial auto-orders cleanly so we observe AI decisions.
  for (const team of teamsOf(w, rival)) {
    for (const oid of [...team.orderIds]) cancelOrder(w, oid);
    team.orderIds = [];
    team.timeUsed = 0;
  }
  for (const p of Object.values(w.people)) {
    if (p.gangId === rival.id) {
      p.orderId = null;
      p.streetOrder = null;
    }
  }
  w.specialistJobs = {};

  return { sim, w, rival, lawyer: freeLawyer, accountant: freeAccountant };
}

describe('AI Upgrade #2 — Legal, Witness, Courtroom & Specialist Warfare', () => {
  it('obeys strict fair-play disclosure: investigates undisclosed PoliceFiles via Lawyer first and never targets undisclosed officers or witnesses', () => {
    const { sim, w, rival, lawyer } = setupRivalFixture(1931);
    rival.doctrine = 'enforcer';

    const team = w.teams[rival.teamIds[0]];
    const lt = w.people[team.lieutenantId];
    const officer = w.people[w.policeIds[0]];
    const witness = Object.values(w.people).find((p) => p.role === 'citizen' && p.status === 'active')!;
    const juror = Object.values(w.people).find((p) => p.role === 'owner' && p.status === 'active')!;

    // Create a serious reported felony file against `rival` whose officer & witness are NOT disclosed yet.
    const now = campaignMinute(w);
    const crimeId = w.sequences.crime++;
    const crime = {
      id: crimeId,
      week: w.week,
      reportedAt: now,
      investigatorId: officer.id,
      investigatorKnown: false,
      gangId: rival.id,
      perpetratorId: lt.id,
      kind: 'Shootout and homicide',
      buildingId: null,
      victimId: null,
      witnesses: [witness.id],
      arrestRisk: 0.8,
      reported: true,
    };
    w.crimes.push(crime);
    const file = ensurePoliceFile(w, crime, { ...lt.pos });
    file.disclosureKnown = false;
    file.statements.push({
      witnessId: witness.id,
      observation: 'face',
      suspectId: lt.id,
      confidence: 85,
      reliability: 80,
      observedAt: now,
      reportedAt: now,
    });

    // Also open an undisclosed CourtCase (`knowsWitnesses: false`, `knowsJurors: false`).
    const courtId = w.sequences.court++;
    w.cases[courtId] = {
      id: courtId,
      defendantId: lt.id,
      gangId: rival.id,
      crime: 'Shootout and homicide',
      sourceCrimeId: crime.id,
      investigatorId: officer.id,
      investigatorKnown: false,
      judgeId: w.judgeIds[0],
      daId: w.daIds[0],
      witnessIds: [witness.id],
      jurorIds: [juror.id],
      weeksToTrial: 0,
      status: 'awaiting',
      knowsWitnesses: false,
      knowsJurors: false,
      judgeBribed: false,
      strength: 72,
      openedAt: now,
      trialAt: now + 2 * FULL_DAY_MINUTES,
      reviewAt: now + 60,
    };

    expect(isCrimeDisclosedToGang(w, crime, rival.id)).toBe(false);

    // Crew legal job builder MUST return zero jobs against undisclosed witnesses/jurors.
    const crewLegalJobs = buildLegalCrewJobs(w, rival, team.memberIds.length + 1, 'day', true);
    expect(crewLegalJobs).toEqual([]);

    // Lawyer warfare MUST queue a real `investigateCrime` inquiry rather than bribing `officer` directly.
    expect(manageLegalWarfare(w, sim.rng, rival, false)).toBe(true);
    const jobs = Object.values(w.specialistJobs ?? {}).filter((j) => j.gangId === rival.id && specialistJobActive(j));
    expect(jobs.length).toBe(1);
    expect(jobs[0].type).toBe('investigateCrime');
    expect(jobs[0].crimeId).toBe(crime.id);
    expect(jobs[0].actorId).toBe(lawyer.id);
    expect(jobs.some((j) => j.targetPersonId === officer.id)).toBe(false);

    // Place lawyer at the police station door and complete the 30-minute courthouse/station inquiry.
    const station = allBuildings(w).find((b) => b.typeId === 'policeHQ') ?? allBuildings(w).find((b) => b.typeId === 'courthouse')!;
    lawyer.pos = { ...buildingDoor(w, station) };
    lawyer.buildingId = null;
    for (let m = 0; m < 35; m++) tickSpecialistJobs(w, 1);

    expect(isCrimeDisclosedToGang(w, crime, rival.id)).toBe(true);
    expect(w.cases[courtId].knowsWitnesses).toBe(true);
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
  });

  it('applies doctrine courtroom tactics (syndicate bribery + leverage discount vs enforcer pressureWitness) and files post-conviction appeals', () => {
    const { sim, w, rival } = setupRivalFixture(1932);
    const team = w.teams[rival.teamIds[0]];
    const lt = w.people[team.lieutenantId];
    const witness = Object.values(w.people).find((p) => p.role === 'citizen' && p.status === 'active' && !p.familyOfId)!;
    const judgeId = w.judgeIds[0];
    const daId = w.daIds[0];
    const now = campaignMinute(w);

    // Give the gang active vice-venue leverage on the trial Judge so the Judge carries a discounted bribe price.
    const viceVenue = allBuildings(w).find((b) => b.ownerGangId === rival.id) ?? allBuildings(w)[0];
    (w.people[judgeId].leverage ??= {})[rival.id] = { venueId: viceVenue.id, untilMinute: now + FULL_DAY_MINUTES };

    const courtId = w.sequences.court++;
    const baseCase: CourtCase = {
      id: courtId,
      defendantId: lt.id,
      gangId: rival.id,
      crime: 'Armed robbery',
      judgeId,
      daId,
      witnessIds: [witness.id],
      jurorIds: [],
      weeksToTrial: 0,
      status: 'awaiting',
      knowsWitnesses: true,
      knowsJurors: false,
      judgeBribed: false,
      strength: 68,
      openedAt: now,
      trialAt: now + 2 * FULL_DAY_MINUTES,
      reviewAt: now + 60,
    };
    w.cases[courtId] = baseCase;

    // 1. `'syndicate'` prefers quiet financial interference: bribes disclosed witness & compromised trial judge.
    rival.doctrine = 'syndicate';
    const syndicateJobs = buildLegalCrewJobs(w, rival, team.memberIds.length + 1, 'day', true);
    expect(syndicateJobs.some((j) => j.input.type === 'bribe' && j.input.personId === witness.id)).toBe(true);
    expect(manageLegalWarfare(w, sim.rng, rival, false)).toBe(true);
    const lawyerBribe = Object.values(w.specialistJobs ?? {}).find(
      (j) => j.gangId === rival.id && j.type === 'bribeOfficials' && specialistJobActive(j),
    );
    expect(lawyerBribe?.targetPersonId).toBe(judgeId);

    // 2. `'enforcer'` prefers street intimidation (`pressureWitness`) on the disclosed witness.
    w.specialistJobs = {};
    rival.doctrine = 'enforcer';
    planIdleCrews(w, rival, false, sim.rng);
    const crewOrders = team.orderIds.map((id) => w.orders[id]).filter(Boolean);
    expect(crewOrders.some((o) => o.type === 'pressureWitness' && o.targetPersonId === witness.id)).toBe(true);

    // 3. Post-conviction appeal (`fileCourtAppeal`) for a convicted Lieutenant + subtle newspaper coverage without HUD spam.
    w.specialistJobs = {};
    lt.status = 'jailed';
    lt.jailWeeks = 12;
    w.cases[courtId].status = 'convicted';
    w.cases[courtId].appealCount = 0;
    w.cases[courtId].judgeBribed = true;
    w.cases[courtId].strength = 30;
    const cashBeforeAppeal = rival.cash;
    const playerMsgCountBefore = w.messages.length;

    expect(manageLegalWarfare(w, sim.rng, rival, false)).toBe(false); // Appeal is instant paperwork; lawyer remains free for visits if none needed
    expect(w.cases[courtId].status).toBe('appealing');
    expect(w.cases[courtId].appealCount).toBe(1);
    expect(rival.cash).toBe(cashBeforeAppeal - COURT_APPEAL_COST);
    expect(w.messages.length).toBe(playerMsgCountBefore);

    // Fast-forward past the 1-day appeal deadline and verify valid save state + zero player HUD spam.
    w.week += 1;
    tickRtsCourts(w, sim.rng);
    expect(w.messages.length).toBe(playerMsgCountBefore);
    if (w.cases[courtId]?.appealDecision === 'overturned') {
      expect(w.news.some((n) => n.headline === 'CONVICTION OVERTURNED' && n.gangId === rival.id)).toBe(true);
    }
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
  });

  it('dispatches Accountant audit tours, assigns specialist staff vehicles, and sacks crooked managers cleanly', () => {
    const { sim, w, rival, accountant } = setupRivalFixture(1933);
    rival.doctrine = 'syndicate';

    const team = w.teams[rival.teamIds[0]];
    team.vehicles.coupe = 1;
    rival.vehicles.coupe = 2; // Spare cars in HQ cache

    // Ensure rival owns a trading business with a manager.
    let managedSite = allBuildings(w).find(
      (b) => b.ownerGangId === rival.id && !b.isHQ && b.state === 'trading' && b.managerId != null,
    );
    if (!managedSite) {
      const candidateSite = allBuildings(w).find((b) => !b.isHQ && b.cls === 'commercial' && b.state === 'trading')!;
      const hood = Object.values(w.people).find((p) => p.role === 'hood' && p.gangId == null && p.status === 'active')!;
      hood.gangId = rival.id;
      hood.buildingId = candidateSite.id;
      candidateSite.ownerGangId = rival.id;
      candidateSite.managerId = hood.id;
      managedSite = candidateSite;
    }
    const crookedManagerId = managedSite.managerId!;

    // 1. Spare HQ cars are assigned to the Lawyer and Accountant via `assignStaffVehicle`.
    manageStaffVehicles(w, rival);
    expect(rival.staffVehicles?.lawyer).toBe('coupe');
    expect(rival.staffVehicles?.accountant).toBe('coupe');

    // 2. Idle Accountant queues a multi-stop `orderAuditTour` across unaudited premises & lieutenants.
    expect(manageAccountantAudits(w, rival)).toBe(true);
    const auditJobs = Object.values(w.specialistJobs ?? {}).filter(
      (j) => j.gangId === rival.id && j.type === 'audit' && specialistJobActive(j),
    );
    expect(auditJobs.length).toBeGreaterThanOrEqual(2);
    expect(auditJobs.every((j) => j.actorId === accountant.id)).toBe(true);
    expect(auditJobs.some((j) => j.auditBuildingId === managedSite!.id)).toBe(true);

    // 3. Simulate completed audit catching the manager skimming $450, then run AI staff cleanup.
    for (const j of auditJobs) j.state = 'done';
    (w.auditRecords ??= {})[`building:${managedSite.id}`] = {
      gangId: rival.id,
      week: w.week,
      minute: w.minute,
      targetPersonId: crookedManagerId,
      buildingId: managedSite.id,
      scope: 'premise',
      gross: 1500,
      declared: 1050,
      withheld: 450,
      skimRate: 0.3,
      estimated: false,
    };

    actOnAuditFindings(w, rival);
    expect(managedSite.managerId).toBeNull();
    expect(w.people[crookedManagerId].gangId).toBeNull();

    // Subsequent crew planning queues `runBusiness` to install fresh management and keeps saves 100% valid.
    planGang(w, sim.rng, rival, false);
    planIdleCrews(w, rival, false, sim.rng);
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
  });
});
