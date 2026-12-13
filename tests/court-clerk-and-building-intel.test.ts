import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import {
  CLERK_JURY_BRIBE_COST,
  CLERK_PAYROLL_WEEKLY_COST,
  hireRecruit,
  queueClerkJuryBribe,
  queueEmployCourtClerk,
} from '../src/sim/api';
import { BLAST_DAMAGE, blastFear, setAttitude } from '../src/sim/attitudes';
import { summarizeBuildingIntel } from '../src/sim/buildingIntelSummary';
import { campaignMinute, FULL_DAY_MINUTES } from '../src/sim/calendar';
import { addCaseEvidence, ensurePoliceFile } from '../src/sim/caseEvidence';
import { minuteRate } from '../src/sim/constants';
import { killPerson } from '../src/sim/execution';
import { normalizeRtsCourts, RTS_REASSIGNMENT_DELAY, tickRtsCourts } from '../src/sim/rtsCourts';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { specialistJobActive } from '../src/sim/specialistJobs';
import { weeklyEconomy } from '../src/sim/systems/economy';
import { payrollCrackdown } from '../src/sim/systems/fbi';
import type { CrimeRecord, ID } from '../src/sim/types';
import { allBuildings } from '../src/sim/world';

function createCourtFixture(seed = 404) {
  const sim = new Sim({
    ...defaultGameOptions(),
    cityLayout: 'classic',
    continuousTime: true,
    seed,
    citySize: 10,
    startMoney: 25_000,
  });
  sim.launchWeek();
  const w = sim.world;
  const gang = sim.playerGang;
  const lawyer = Object.values(w.people).find(
    (p) => p.role === 'lawyer' && p.gangId == null && p.status === 'active',
  )!;
  expect(hireRecruit(w, gang.id, lawyer.id, 'pool').ok).toBe(true);
  return { sim, w, gang, lawyer };
}

function indictMember(
  sim: Sim,
  defendantId: ID,
  kind: string = 'raid',
  atMinute = sim.world.minute,
) {
  const w = sim.world;
  w.minute = atMinute;
  const now = campaignMinute(w);
  const defendant = w.people[defendantId];
  const officer = w.people[w.policeIds[0]];
  const crime: CrimeRecord = {
    id: w.sequences.crime++,
    week: w.week,
    gangId: defendant.gangId!,
    perpetratorId: defendant.id,
    kind,
    buildingId: null,
    victimId: null,
    witnesses: [officer.id],
    arrestRisk: 0.9,
    reported: true,
    reportedAt: now,
    investigatorId: officer.id,
  };
  w.crimes.push(crime);
  const file = ensurePoliceFile(w, crime, defendant.pos);
  addCaseEvidence(w, crime, {
    kind: 'direct',
    strength: 80,
    personId: defendant.id,
    witnessId: officer.id,
    collectedAt: now,
    note: 'Direct eyewitness identification.',
  });
  file.suspectId = defendant.id;
  file.identityConfidence = 92;
  file.stage = 'arrested';
  defendant.status = 'arrested';
  defendant.custody = {
    crimeId: crime.id,
    officerId: officer.id,
    arrestedAt: now,
    reviewAt: now,
    releaseAt: now + FULL_DAY_MINUTES,
  };
  tickRtsCourts(w, sim.rng);
  const court = Object.values(w.cases).find(
    (c) => c.defendantId === defendant.id && ['awaiting', 'onTrial'].includes(c.status),
  )!;
  expect(court).toBeDefined();
  return court;
}

function advanceLawyerJobUntilDone(sim: Sim) {
  const w = sim.world;
  const lawyerId = sim.playerGang.lawyerId!;
  for (
    let i = 0;
    i < 720 &&
    Object.values(w.specialistJobs ?? {}).some(
      (j) => j.actorId === lawyerId && specialistJobActive(j),
    );
    i++
  ) {
    sim.advance(1 / minuteRate(), 1);
  }
}

describe('Realistic 9-12 day court scheduling, Courthouse Clerk leaks, and Building Intel transparency', () => {
  it('schedules newly indicted cases 8.5..13 days ahead during daytime court hours (09:00-16:00) while preserving legacy normalizeRtsCourts deadlines', () => {
    const { sim, w, gang } = createCourtFixture(601);
    const gangHoods = Object.values(w.people).filter(
      (p) => p.gangId === gang.id && (p.role === 'hood' || p.role === 'lieutenant'),
    );
    const checkpoints = [
      { memberId: gangHoods[0].id, kind: 'raid', minute: 2 * 60 + 15 },
      { memberId: gangHoods[1].id, kind: 'kill', minute: 14 * 60 + 20 },
      { memberId: gangHoods[2].id, kind: 'extort', minute: 23 * 60 + 10 },
    ];

    for (const step of checkpoints) {
      const court = indictMember(sim, step.memberId, step.kind, step.minute);
      const now = campaignMinute(w);
      const leadDays = (court.trialAt! - now) / FULL_DAY_MINUTES;
      expect(leadDays).toBeGreaterThanOrEqual(8.5);
      expect(leadDays).toBeLessThanOrEqual(13);

      const minuteOfDay = court.trialAt! % FULL_DAY_MINUTES;
      expect(minuteOfDay).toBeGreaterThanOrEqual(9 * 60);
      expect(minuteOfDay).toBeLessThanOrEqual(16 * 60);
      expect(court.weeksToTrial).toBeGreaterThanOrEqual(1);
    }

    // Legacy CourtCase without trialAt keeps exact weeksToTrial * FULL_DAY_MINUTES fallback.
    const legacyCase = Object.values(w.cases)[0];
    delete legacyCase.trialAt;
    legacyCase.weeksToTrial = 2;
    normalizeRtsCourts(w);
    expect(legacyCase.trialAt).toBe(campaignMinute(w) + 2 * FULL_DAY_MINUTES);
  });

  it('unseals a case jury roll after a 20-minute $350 one-off Courthouse Clerk bribe visit', () => {
    const { sim, w, gang } = createCourtFixture(602);
    const defendantId = w.teams[gang.teamIds[0]].memberIds[0];
    const court = indictMember(sim, defendantId, 'raid', 10 * 60);
    expect(court.jurorIds).toHaveLength(6);
    expect(court.knowsJurors).toBe(false);
    expect(court.leakedByClerk).toBeUndefined();

    const cashBefore = gang.cash;
    const queued = queueClerkJuryBribe(w, gang.id, court.id);
    expect(queued.ok).toBe(true);
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();

    advanceLawyerJobUntilDone(sim);

    expect(court.knowsJurors).toBe(true);
    expect(court.leakedByClerk).toBe(true);
    expect(gang.cash).toBe(cashBefore - CLERK_JURY_BRIBE_COST);
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
  });

  it('auto-unseals active & newly indicted cases on $175/wk Clerk payroll, bills weekly finances, and triggers Wilkerson / FBI crackdown blowback', () => {
    const { sim, w, gang } = createCourtFixture(603);
    const gangHoods = Object.values(w.people).filter(
      (p) => p.gangId === gang.id && (p.role === 'hood' || p.role === 'lieutenant'),
    );
    const firstCase = indictMember(sim, gangHoods[0].id, 'raid', 9 * 60);
    expect(firstCase.knowsJurors).toBe(false);

    const cashBeforeHire = gang.cash;
    const hireRes = queueEmployCourtClerk(w, gang.id);
    expect(hireRes.ok).toBe(true);
    advanceLawyerJobUntilDone(sim);

    expect(gang.courtClerkPayroll).toBe(true);
    expect(gang.cash).toBe(cashBeforeHire - CLERK_PAYROLL_WEEKLY_COST);
    expect(firstCase.knowsJurors).toBe(true);
    expect(firstCase.leakedByClerk).toBe(true);

    // Newly indicted case immediately receives the 6-juror roll without another Lawyer trip.
    const secondCase = indictMember(sim, gangHoods[1].id, 'extort', 11 * 60);
    expect(secondCase.knowsJurors).toBe(true);
    expect(secondCase.leakedByClerk).toBe(true);

    // Weekly settlement deducts $175/wk for the Courthouse Clerk retainer.
    const cashBeforeSettlement = gang.cash;
    const priorClerkBooked = gang.finances?.courtClerkCost ?? 0;
    weeklyEconomy(w, sim.rng);
    expect(gang.finances?.courtClerkCost).toBe(priorClerkBooked + CLERK_PAYROLL_WEEKLY_COST);
    expect(gang.cash).toBeLessThanOrEqual(cashBeforeSettlement - CLERK_PAYROLL_WEEKLY_COST + 10_000);
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();

    // Wilkerson blowback: killing a juror on a leakedByClerk case under an unbribed Judge
    // fires the mole, replaces all 6 jurors, re-seals knowsJurors, and delays trialAt by 2 days.
    const judge = w.people[firstCase.judgeId];
    expect(judge.bribedBy).toBeNull();
    expect(firstCase.judgeBribed).toBe(false);
    const oldPanel = [...firstCase.jurorIds];
    const beforeWilkersonTrialAt = firstCase.trialAt!;
    killPerson(w, w.people[oldPanel[0]], 'murdered juror', gang.id);

    expect(gang.courtClerkPayroll).toBe(false);
    expect(firstCase.knowsJurors).toBe(false);
    expect(firstCase.leakedByClerk).toBe(false);
    expect(firstCase.jurorIds).toHaveLength(6);
    expect(firstCase.jurorIds).not.toContain(oldPanel[0]);
    expect(firstCase.jurorIds.some((id) => !oldPanel.includes(id))).toBe(true);
    expect(firstCase.trialAt).toBe(beforeWilkersonTrialAt + RTS_REASSIGNMENT_DELAY);

    // FBI payrollCrackdown likewise dismisses the clerk mole and reseals + delays leaked cases.
    gang.courtClerkPayroll = true;
    secondCase.knowsJurors = true;
    secondCase.leakedByClerk = true;
    const secondOldPanel = [...secondCase.jurorIds];
    const beforeCrackdownTrialAt = secondCase.trialAt!;
    w.fbiCrackdownDue = true;
    payrollCrackdown(w, sim.rng);

    expect(gang.courtClerkPayroll).toBe(false);
    expect(secondCase.knowsJurors).toBe(false);
    expect(secondCase.leakedByClerk).toBe(false);
    expect(secondCase.jurorIds).toHaveLength(6);
    expect(secondCase.jurorIds.some((id) => !secondOldPanel.includes(id))).toBe(true);
    expect(secondCase.trialAt).toBe(beforeCrackdownTrialAt + RTS_REASSIGNMENT_DELAY);
  });

  it('reports accurate daytime vs nightlife business hours, enforces fog-of-war on unscouted proprietors, and reflects blastFear immediately', () => {
    const { w, gang } = createCourtFixture(604);
    const all = allBuildings(w);
    const shop = all.find(
      (b) =>
        b.ownerGangId == null &&
        b.ownerPersonId != null &&
        b.state === 'trading' &&
        !['speakeasy', 'jazzClub', 'gamblingDen', 'casino', 'brothel', 'whorehouse', 'hotelSmall', 'hotelLarge'].includes(b.typeId) &&
        b.cls === 'commercial',
    )!;
    expect(shop).toBeDefined();

    // Synthetic or existing speakeasy to verify nightlife hours (16:00-03:00).
    const speakeasy =
      all.find((b) => b.typeId === 'speakeasy' && b.state !== 'destroyed') ??
      ({ ...shop, typeId: 'speakeasy', cls: 'illegal' } as typeof shop);

    // Daytime shop: OPEN NOW at Monday 10:00, CLOSED at Monday 22:00, arriving soon at 07:45.
    expect(summarizeBuildingIntel(w, shop, gang.id, 10 * 60).hours?.badgeLabel).toBe('OPEN NOW');
    const shopNight = summarizeBuildingIntel(w, shop, gang.id, 22 * 60).hours!;
    expect(shopNight.badgeLabel).toBe('CLOSED');
    expect(shopNight.opensAtLabel).toBe('Opens 08:00');
    expect(summarizeBuildingIntel(w, shop, gang.id, 7 * 60 + 45).hours?.proprietorArrivingSoon).toBe(true);

    // Nightlife speakeasy: CLOSED at 11:00 (Opens 16:00), OPEN NOW at 21:00 and 01:30.
    const speakDay = summarizeBuildingIntel(w, speakeasy, gang.id, 11 * 60).hours!;
    expect(speakDay.badgeLabel).toBe('CLOSED');
    expect(speakDay.opensAtLabel).toBe('Opens 16:00');
    expect(summarizeBuildingIntel(w, speakeasy, gang.id, 21 * 60).hours?.badgeLabel).toBe('OPEN NOW');
    expect(summarizeBuildingIntel(w, speakeasy, gang.id, FULL_DAY_MINUTES + 90).hours?.badgeLabel).toBe('OPEN NOW');

    // Fog-of-war: hidden when knowledge < 2 and unprotected.
    shop.knowledge[gang.id] = 1;
    shop.protection = null;
    const unscouted = summarizeBuildingIntel(w, shop, gang.id, 10 * 60);
    expect(unscouted.ownerKnown).toBe(false);
    expect(unscouted.proprietor).toBeNull();
    expect(unscouted.unknownProprietorNote).toBe(
      'Proprietor attitude unknown — scout or visit premises to gauge fear & squeal risk.',
    );

    // Scouted (knowledge = 2): reveals proprietor fear & squeal risk, and blastFear raises fear while lowering squeal risk.
    shop.knowledge[gang.id] = 2;
    const owner = w.people[shop.ownerPersonId!];
    setAttitude(owner, gang.id, { hostility: 110, fear: 12 });
    const beforeBlast = summarizeBuildingIntel(w, shop, gang.id, 10 * 60);
    expect(beforeBlast.ownerKnown).toBe(true);
    expect(beforeBlast.proprietor).not.toBeNull();

    blastFear(w, gang.id, shop, BLAST_DAMAGE.torch);
    const afterBlast = summarizeBuildingIntel(w, shop, gang.id, 10 * 60);
    expect(afterBlast.proprietor!.fearRaw).toBeGreaterThan(beforeBlast.proprietor!.fearRaw);
    expect(afterBlast.proprietor!.fearPct).toBeGreaterThan(beforeBlast.proprietor!.fearPct);
    expect(afterBlast.proprietor!.squealLevel).toBeLessThan(beforeBlast.proprietor!.squealLevel);
    expect(afterBlast.proprietor!.squealGaugePct).toBeLessThan(beforeBlast.proprietor!.squealGaugePct);
    expect(afterBlast.proprietor!.refusalSquealPct).toBeLessThan(beforeBlast.proprietor!.refusalSquealPct);
  });
});
