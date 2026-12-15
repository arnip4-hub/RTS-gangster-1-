import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { selectableOrderPerson } from '../src/app/orderSelection';
import { cancelOrder, hireRecruit, issueOrder, orderCrimeInquiry } from '../src/sim/api';
import { campaignMinute, FULL_DAY_MINUTES } from '../src/sim/calendar';
import {
  addCaseEvidence,
  caseEvidenceStrength,
  ensurePoliceFile,
  isDisclosedActionableWitness,
  isPoliceFileDisclosedToGang,
  refreshCaseIdentity,
} from '../src/sim/caseEvidence';
import { tickWitnessReports } from '../src/sim/events';
import { tickRtsCourts } from '../src/sim/rtsCourts';
import { Sim, MINUTES_PER_SECOND } from '../src/sim/sim';
import { specialistJobActive, tickSpecialistJobs } from '../src/sim/specialistJobs';
import type { CrimeRecord, Person } from '../src/sim/types';
import { allBuildings, buildingDoor, teamsOf } from '../src/sim/world';
import { PoliceCaseFiles } from '../src/ui/PoliceCasePanel';

function setupCity(seed = 910) {
  const sim = new Sim({
    ...defaultGameOptions(),
    seed,
    citySize: 10,
    startMoney: 100_000,
    startHoods: 6,
    continuousTime: true,
  });
  sim.launchWeek();
  const w = sim.world;
  const gang = sim.playerGang;
  w.minute = 10 * 60; // Daytime 10:00
  for (const g of Object.values(w.gangs)) {
    for (const t of teamsOf(w, g)) {
      for (const oid of [...t.orderIds]) cancelOrder(w, oid);
      t.orderIds = [];
      t.timeUsed = 0;
    }
  }
  w.crimes = [];
  w.cases = {};
  w.specialistJobs = {};
  // Park all police/FBI away from test encounter spots unless explicitly placed
  for (const p of Object.values(w.people)) {
    if (p.role === 'police' || p.role === 'fbi') {
      p.pos = { x: 10, y: 10 };
      p.buildingId = null;
      p.dest = null;
      p.path = [];
      delete p.policeTask;
      delete p.emergencyResponse;
    }
  }
  const team = teamsOf(w, gang)[0]!;
  return { sim, w, gang, team };
}

function setCrewSkills(w: Sim['world'], team: Sim['world']['teams'][number], level: number) {
  for (const id of [team.lieutenantId, ...team.memberIds]) {
    const p = w.people[id]!;
    for (const k of Object.keys(p.skills) as (keyof Person['skills'])[]) {
      p.skills[k] = k === 'knives' ? 0.5 : level;
    }
  }
}

describe('Bribe & Pressure Witness fixes', () => {
  it('never files a self-reported police complaint when a juror accepts a bribe, while allowing reports on refusal or officer observation', () => {
    let verifiedAccepted = false;
    for (const seed of [911, 912, 913, 914, 915]) {
      const { sim, w, gang, team } = setupCity(seed);
      setCrewSkills(w, team, 5);
      const jurorShop = allBuildings(w).find(
        (b) => b.cls === 'commercial' && b.state === 'trading' && b.ownerPersonId != null,
      )!;
      const juror = w.people[jurorShop.ownerPersonId!]!;
      jurorShop.knowledge[gang.id] = 3;
      juror.opinion[gang.id] = 20;
      if (!gang.knownPeople.includes(juror.id)) gang.knownPeople.push(juror.id);
      const door = buildingDoor(w, jurorShop);
      const lt = w.people[team.lieutenantId]!;
      lt.buildingId = null;
      lt.pos = { ...door };

      const caseId = w.sequences.court++;
      w.cases[caseId] = {
        id: caseId,
        gangId: gang.id,
        defendantId: team.memberIds[0]!,
        crime: 'racketeering',
        judgeId: w.judgeIds[0]!,
        daId: w.daIds[0]!,
        witnessIds: [],
        jurorIds: [juror.id],
        weeksToTrial: 2,
        status: 'onTrial',
        knowsWitnesses: true,
        knowsJurors: true,
        judgeBribed: false,
        strength: 65,
      };

      const res = issueOrder(w, gang.id, {
        teamId: team.id,
        type: 'bribe',
        personId: juror.id,
        opts: { amount: 1200, priority: true, manpower: 1 },
      });
      expect(res.ok).toBe(true);
      const order = w.orders[team.orderIds.at(-1)!]!;
      for (let m = 0; m < 1000 && !['done', 'failed'].includes(order.state); m++) {
        for (const p of Object.values(w.people)) {
          if (p.role === 'police' || p.role === 'fbi') {
            p.buildingId = null;
            p.pos = { x: 10, y: 10 };
          }
        }
        sim.advance(1 / MINUTES_PER_SECOND, 1);
      }
      if (juror.bribedBy !== gang.id) continue;

      expect(w.cases[caseId]!.bribedJurorIds).toContain(juror.id);
      // Advance 60 more minutes so any delayed witness report timer would have fired
      for (let m = 0; m < 60; m++) {
        tickWitnessReports(w);
        sim.advance(1 / MINUTES_PER_SECOND, 1);
      }
      const bribeCrimes = w.crimes.filter((c) => c.kind === 'bribe' && c.gangId === gang.id);
      expect(bribeCrimes.length).toBeGreaterThan(0);
      expect(bribeCrimes.every((c) => c.reported === false)).toBe(true);
      expect(
        bribeCrimes.some((c) => c.police?.statements.some((s) => s.witnessId === juror.id)),
      ).toBe(false);
      verifiedAccepted = true;
      break;
    }
    expect(verifiedAccepted).toBe(true);

    // Refused juror bribe CAN generate a witness statement / police report from the refusing juror
    let verifiedRefusedReport = false;
    for (const seed of [920, 921, 922, 923, 924, 925, 926, 927]) {
      const { sim, w, gang, team } = setupCity(seed);
      setCrewSkills(w, team, 0.5);
      const jurorShop = allBuildings(w).find(
        (b) => b.cls === 'commercial' && b.state === 'trading' && b.ownerPersonId != null,
      )!;
      const juror = w.people[jurorShop.ownerPersonId!]!;
      jurorShop.knowledge[gang.id] = 3;
      juror.opinion[gang.id] = -90;
      if (!gang.knownPeople.includes(juror.id)) gang.knownPeople.push(juror.id);
      const door = buildingDoor(w, jurorShop);
      const lt = w.people[team.lieutenantId]!;
      lt.buildingId = null;
      lt.pos = { ...door };

      const caseId = w.sequences.court++;
      w.cases[caseId] = {
        id: caseId,
        gangId: gang.id,
        defendantId: team.memberIds[0]!,
        crime: 'racketeering',
        judgeId: w.judgeIds[0]!,
        daId: w.daIds[0]!,
        witnessIds: [],
        jurorIds: [juror.id],
        weeksToTrial: 2,
        status: 'onTrial',
        knowsWitnesses: true,
        knowsJurors: true,
        judgeBribed: false,
        strength: 65,
      };

      expect(
        issueOrder(w, gang.id, {
          teamId: team.id,
          type: 'bribe',
          personId: juror.id,
          opts: { amount: 500, priority: true, manpower: 1 },
        }).ok,
      ).toBe(true);
      const order = w.orders[team.orderIds.at(-1)!]!;
      for (let m = 0; m < 1000 && !['done', 'failed'].includes(order.state); m++) {
        for (const p of Object.values(w.people)) {
          if (p.role === 'police' || p.role === 'fbi') {
            p.buildingId = null;
            p.pos = { x: 10, y: 10 };
          }
        }
        sim.advance(1 / MINUTES_PER_SECOND, 1);
      }
      if (juror.bribedBy === gang.id) continue;
      for (let m = 0; m < 45; m++) {
        w.minute += 1;
        tickWitnessReports(w);
      }
      const refusedBribe = w.crimes.find((c) => c.kind === 'bribe' && c.gangId === gang.id);
      if (refusedBribe?.reported) {
        expect(refusedBribe.witnesses).toContain(juror.id);
        verifiedRefusedReport = true;
        break;
      }
    }
    expect(verifiedRefusedReport).toBe(true);
  });

  it('allows pressureWitness on a disclosed pre-indictment PoliceFile witness after Lawyer inquiry and withdraws their testimony', () => {
    let silencedPreIndictment = false;
    for (const seed of [931, 932, 933, 934, 935]) {
      const { sim, w, gang, team } = setupCity(seed);
      setCrewSkills(w, team, 5);

      const freeLawyer = Object.values(w.people).find(
        (p) => p.role === 'lawyer' && p.gangId == null && p.status === 'active',
      )!;
      expect(hireRecruit(w, gang.id, freeLawyer.id, 'pool').ok).toBe(true);

      const witness = Object.values(w.people).find(
        (p) => p.role === 'citizen' && p.status === 'active' && p.gangId == null,
      )!;
      const officer = w.people[w.policeIds[0]!]!;
      const suspect = w.people[team.memberIds[0]!]!;
      const now = campaignMinute(w);

      const crime: CrimeRecord = {
        id: w.sequences.crime++,
        week: w.week,
        gangId: gang.id,
        perpetratorId: suspect.id,
        kind: 'bribe',
        buildingId: null,
        victimId: witness.id,
        witnesses: [witness.id],
        arrestRisk: 0.7,
        reported: true,
        reportedAt: now - 10,
        investigatorId: officer.id,
        investigatorKnown: false,
      };
      w.crimes.push(crime);
      const file = ensurePoliceFile(w, crime, { ...suspect.pos });
      file.disclosureKnown = false;
      file.statements.push({
        witnessId: witness.id,
        observation: 'face',
        suspectId: suspect.id,
        confidence: 88,
        reliability: 85,
        observedAt: now - 15,
        reportedAt: now - 10,
        interviewedAt: now - 5,
      });
      refreshCaseIdentity(w, crime);
      expect(file.suspectId).toBe(suspect.id);
      expect(caseEvidenceStrength(w, crime)).toBeGreaterThan(35);

      // Before disclosure: fair-play lock blocks pressureWitness with clear hint
      expect(isPoliceFileDisclosedToGang(w, crime, gang.id)).toBe(false);
      expect(isDisclosedActionableWitness(w, gang.id, witness.id)).toBe(false);
      expect(selectableOrderPerson(w, gang.id, 'pressureWitness', witness)).toBe(false);
      const blockedRes = issueOrder(w, gang.id, {
        teamId: team.id,
        type: 'pressureWitness',
        personId: witness.id,
      });
      expect(blockedRes.ok).toBe(false);
      if (!blockedRes.ok) {
        expect(blockedRes.error).toContain('Have your lawyer inspect the police file');
      }

      // Lawyer completes `investigateCrime` inquiry at Police HQ before any arrest or CourtCase exists
      expect(orderCrimeInquiry(w, gang.id, crime.id).ok).toBe(true);
      const station =
        allBuildings(w).find((b) => b.typeId === 'policeHQ') ??
        allBuildings(w).find((b) => b.typeId === 'courthouse')!;
      freeLawyer.buildingId = null;
      freeLawyer.pos = { ...buildingDoor(w, station) };
      for (let m = 0; m < 35; m++) tickSpecialistJobs(w, 1);
      expect(
        Object.values(w.specialistJobs ?? {}).some((j) => specialistJobActive(j)),
      ).toBe(false);

      // Now disclosed: PoliceCaseFiles renders Pressure action, and pressureWitness is selectable & accepted!
      expect(isPoliceFileDisclosedToGang(w, crime, gang.id)).toBe(true);
      expect(isDisclosedActionableWitness(w, gang.id, witness.id)).toBe(true);
      expect(selectableOrderPerson(w, gang.id, 'pressureWitness', witness)).toBe(true);

      const panelHtml = renderToStaticMarkup(
        createElement(PoliceCaseFiles, {
          world: w,
          viewer: gang.id,
          crimes: [crime],
          canInquire: true,
          canHit: true,
          investigationStatus: () => null,
          onInquiry() {},
          onBribeOfficer() {},
          onPlanHit() {},
          onBribeCitizen() {},
          onPressureCitizen() {},
        }),
      );
      expect(panelHtml).toContain(witness.name);
      expect(panelHtml).toContain('Pressure');

      if (!gang.knownPeople.includes(witness.id)) gang.knownPeople.push(witness.id);
      const spot = { x: 240, y: 240 };
      const lt = w.people[team.lieutenantId]!;
      lt.buildingId = null;
      lt.pos = { ...spot };
      witness.buildingId = null;
      witness.pos = { x: spot.x + 1, y: spot.y };
      witness.dest = null;
      witness.path = [];

      const okRes = issueOrder(w, gang.id, {
        teamId: team.id,
        type: 'pressureWitness',
        personId: witness.id,
        opts: { priority: true, manpower: 1 },
      });
      expect(okRes.ok).toBe(true);
      const order = w.orders[team.orderIds.at(-1)!]!;
      for (let m = 0; m < 1200 && !['done', 'failed'].includes(order.state); m++) {
        witness.buildingId = null;
        witness.pos = { x: spot.x + 1, y: spot.y };
        for (const pid of w.policeIds) {
          w.people[pid]!.pos = { x: 10, y: 10 };
        }
        sim.advance(1 / MINUTES_PER_SECOND, 1);
      }
      if (order.state !== 'done') continue;

      expect(file.statements[0]!.withdrawn).toBe(true);
      expect(file.suspectId).toBeUndefined();
      expect(caseEvidenceStrength(w, crime)).toBe(0);
      expect(isDisclosedActionableWitness(w, gang.id, witness.id)).toBe(false);
      silencedPreIndictment = true;
      break;
    }
    expect(silencedPreIndictment).toBe(true);
  });

  it('automatically sets court.knowsWitnesses = true upon indictment when the source PoliceFile was already disclosed', () => {
    const { sim, w, gang, team } = setupCity(940);
    const defendant = w.people[team.memberIds[0]!]!;
    const officer = w.people[w.policeIds[0]!]!;
    const witness = Object.values(w.people).find(
      (p) => p.role === 'citizen' && p.status === 'active' && p.gangId == null,
    )!;
    const now = campaignMinute(w);

    const crime: CrimeRecord = {
      id: w.sequences.crime++,
      week: w.week,
      gangId: gang.id,
      perpetratorId: defendant.id,
      kind: 'raid',
      buildingId: null,
      victimId: null,
      witnesses: [witness.id],
      arrestRisk: 0.6,
      reported: true,
      reportedAt: now - 30,
      investigatorId: officer.id,
      investigatorKnown: true,
    };
    w.crimes.push(crime);
    const file = ensurePoliceFile(w, crime, { ...defendant.pos });
    file.disclosureKnown = true; // Already disclosed by Lawyer before indictment!
    file.statements.push({
      witnessId: witness.id,
      observation: 'face',
      suspectId: defendant.id,
      confidence: 92,
      reliability: 90,
      observedAt: now - 30,
      reportedAt: now - 25,
      interviewedAt: now - 10,
    });
    addCaseEvidence(w, crime, {
      kind: 'scene',
      strength: 30,
      collectedAt: now - 10,
      note: 'Forced entry marks at the scene.',
    });
    refreshCaseIdentity(w, crime);
    file.stage = 'arrested';
    defendant.status = 'arrested';
    defendant.custody = {
      crimeId: crime.id,
      officerId: officer.id,
      arrestedAt: now,
      reviewAt: now + 60,
      releaseAt: now + FULL_DAY_MINUTES,
    };

    w.minute += 60;
    tickRtsCourts(w, sim.rng);

    const court = Object.values(w.cases).find((c) => c.defendantId === defendant.id)!;
    expect(court).toBeDefined();
    expect(court.knowsWitnesses).toBe(true);
    expect(court.witnessIds).toContain(witness.id);
    expect(selectableOrderPerson(w, gang.id, 'pressureWitness', witness)).toBe(true);
    expect(
      issueOrder(w, gang.id, {
        teamId: team.id,
        type: 'pressureWitness',
        personId: witness.id,
      }).ok,
    ).toBe(true);
  });
});
