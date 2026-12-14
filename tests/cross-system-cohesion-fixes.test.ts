import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { useGame } from '../src/app/store';
import { VIEW_ZOOM } from '../src/render/viewModes';
import { planGang } from '../src/sim/ai';
import {
  committedOrderCash,
  estimateOwnedBuildingWeeklyProfit,
  evaluateGangFinances,
  rebalanceSolvency,
} from '../src/sim/ai/cfo';
import { manageLegalWarfare } from '../src/sim/ai/legalWarfare';
import {
  assignGuardToBuilding,
  CLERK_JURY_BRIBE_COST,
  CLERK_PAYROLL_WEEKLY_COST,
  hireRecruit,
  hireRecruitToGuardRoster,
  queueClerkJuryBribe,
} from '../src/sim/api';
import { campaignMinute, FULL_DAY_MINUTES, weekDuration } from '../src/sim/calendar';
import { peopleList } from '../src/sim/entityLists';
import { weeklyUnionDuesSkim } from '../src/sim/laborUnions';
import { Sim } from '../src/sim/sim';
import { weeklyFbi } from '../src/sim/systems/fbi';
import type { WeaponId } from '../src/sim/types';
import { allocateWeapons } from '../src/sim/weapons';
import { allBuildings, ownedBuildings, teamsOf } from '../src/sim/world';
import { buildingActions } from '../src/ui/buildingActions';
import { dispatchBuildingOrderDirect } from '../src/ui/directBuildingOrder';

function emptyWeapons(): Record<WeaponId, number> {
  return {
    pistol: 0,
    shotgun: 0,
    rifle: 0,
    tommy: 0,
    twinPistols: 0,
    explosives: 0,
  };
}

function makeCompactSim(seed = 812) {
  const sim = new Sim({
    ...defaultGameOptions(),
    citySize: 10,
    opponents: 'normal',
    seed,
  });
  sim.launchWeek();
  return sim;
}

describe('Cross-System Cohesion Fixes (Bugs 1–6)', () => {
  it('Bug 1: crew members on Auto equip firearms from HQ Armory (gang.weapons) in live play when team.weapons is empty', () => {
    const sim = makeCompactSim(813);
    const w = sim.world;
    const gang = sim.playerGang;
    const hq = ownedBuildings(w, gang.id).find((b) => b.isHQ)!;
    const team = teamsOf(w, gang)[0]!;

    while (team.memberIds.length < 2 && gang.poolIds.length > 0) {
      const pid = gang.poolIds.shift()!;
      w.people[pid].teamId = team.id;
      team.memberIds.push(pid);
    }
    for (const pid of gang.poolIds) {
      w.people[pid].buildingId = hq.id;
    }

    team.weapons = emptyWeapons();
    gang.weapons = { ...emptyWeapons(), tommy: 1, pistol: 2 };

    const crewIds = [team.lieutenantId, ...team.memberIds];
    for (const id of crewIds) {
      w.people[id].preferredWeapon = null;
    }

    const equipped = allocateWeapons(w);
    const crewWeapons = crewIds.map((id) => equipped.get(id)).filter(Boolean);
    expect(crewWeapons.length).toBe(3);
    expect(crewWeapons).toContain('tommy');
  });

  it('Bug 2: 1-click dispatchBuildingOrderDirect sends >= 2 men when a multi-man crew is resting indoors at HQ', () => {
    useGame.getState().startGame({
      ...defaultGameOptions(),
      citySize: 10,
      seed: 814,
    });
    const sim = useGame.getState().sim!;
    const w = sim.world;
    const gang = sim.playerGang;
    const hq = ownedBuildings(w, gang.id).find((b) => b.isHQ)!;
    const team = teamsOf(w, gang)[0]!;

    while (team.memberIds.length < 2 && gang.poolIds.length > 0) {
      const pid = gang.poolIds.shift()!;
      w.people[pid].teamId = team.id;
      team.memberIds.push(pid);
    }
    const crewIds = [team.lieutenantId, ...team.memberIds];
    expect(crewIds.length).toBeGreaterThanOrEqual(3);
    for (const id of crewIds) {
      const p = w.people[id];
      p.status = 'active';
      p.buildingId = hq.id;
      p.orderId = null;
      p.streetOrder = null;
    }

    useGame.setState({
      selectedTeamId: team.id,
      selectedPersonIds: [],
      selectedPersonId: null,
    });

    const target = allBuildings(w).find(
      (b) =>
        b.ownerGangId !== gang.id &&
        b.state === 'trading' &&
        b.cls === 'commercial' &&
        buildingActions(w, gang.id, b.id, team.id).some((a) => a.type === 'smashUp'),
    )!;
    expect(target).toBeDefined();
    const smashAction = buildingActions(w, gang.id, target.id, team.id).find(
      (a) => a.type === 'smashUp',
    )!;

    const ok = dispatchBuildingOrderDirect(target.id, team.id, smashAction);
    expect(ok).toBe(true);
    const issued = Object.values(w.orders).find(
      (o) => o.teamId === team.id && o.type === 'smashUp' && !o.isStreetOrder,
    );
    expect(issued).toBeDefined();
    expect(issued!.opts.manpower).toBeGreaterThanOrEqual(2);
  });

  it('Bug 3: SyndicateCFO syncs slum rackets, wildcat strikes, trade union skims, and court clerk retainers', () => {
    const sim = makeCompactSim(815);
    const w = sim.world;
    const gang = sim.playerGang;

    // 3a. Slum racket profit vs downtown & wildcat strike zeroing.
    const site = allBuildings(w).find((b) => !b.isHQ && b.cls === 'commercial')!;
    site.ownerGangId = gang.id;
    site.typeId = 'numbersRacket';
    site.cls = 'illegal';
    site.state = 'trading';
    delete site.fbiClosedWeek;

    const blk = w.blocks[site.blockId];
    blk.landValue = 22;
    blk.squalor = 5;
    const lowSqualorProfit = estimateOwnedBuildingWeeklyProfit(w, gang, site);
    blk.squalor = 160;
    const highSqualorProfit = estimateOwnedBuildingWeeklyProfit(w, gang, site);
    expect(highSqualorProfit).toBeGreaterThan(lowSqualorProfit);

    site.strikeUntil = campaignMinute(w) + 1200;
    expect(estimateOwnedBuildingWeeklyProfit(w, gang, site)).toBe(0);
    delete site.strikeUntil;

    // 3b. Trade union dues skim & court clerk retainer in evaluateGangFinances + committedOrderCash.
    const union =
      allBuildings(w).find((b) => b.typeId === 'tradeUnion') ??
      allBuildings(w).find((b) => !b.isHQ && b.id !== site.id)!;
    union.typeId = 'tradeUnion';
    union.state = 'trading';
    union.ownerGangId = null;
    union.protection = {
      gangId: gang.id,
      weekly: 50,
      base: 50,
      grievance: 0,
      refusing: false,
      collectedWeek: w.week,
    };
    const expectedSkim = weeklyUnionDuesSkim(w, union);
    expect(expectedSkim).toBeGreaterThan(0);

    gang.courtClerkPayroll = true;
    const fin = evaluateGangFinances(w, gang);
    expect(fin.expectedUnionDuesSkim).toBe(expectedSkim);
    expect(fin.courtClerkRetainerBill).toBe(CLERK_PAYROLL_WEEKLY_COST);

    // Queue a clerk jury bribe job via an active lawyer and verify committedOrderCash includes $350.
    const lawyer = peopleList(w).find(
      (p) => p.role === 'lawyer' && p.gangId == null && p.status === 'active',
    )!;
    gang.recruitIds.push(lawyer.id);
    gang.cash = 10000;
    expect(hireRecruit(w, gang.id, lawyer.id, 'pool').ok).toBe(true);
    const lt = w.people[teamsOf(w, gang)[0]!.lieutenantId];
    w.cases[9001] = {
      id: 9001,
      defendantId: lt.id,
      gangId: gang.id,
      crime: 'Extortion',
      strength: 62,
      witnessIds: [],
      jurorIds: [peopleList(w).find((p) => p.role === 'citizen')!.id],
      judgeId: w.judgeIds[0],
      daId: w.daIds[0],
      knowsWitnesses: true,
      knowsJurors: false,
      judgeBribed: false,
      weeksToTrial: 2,
      status: 'awaiting',
    };
    const beforeCommitted = committedOrderCash(w, gang);
    expect(queueClerkJuryBribe(w, gang.id, 9001).ok).toBe(true);
    expect(committedOrderCash(w, gang)).toBe(beforeCommitted + CLERK_JURY_BRIBE_COST);

    // 3c. Weekend solvency rebalance dismisses courtClerkPayroll before selling weapons/buildings.
    w.specialistJobs = {};
    w.minute = 6 * FULL_DAY_MINUTES; // Sunday
    gang.weapons = { ...emptyWeapons(), pistol: 3 };
    const preSnap = evaluateGangFinances(w, gang);
    const sundayBillWithoutClerk =
      preSnap.weeklyWageBill +
      preSnap.policeRetainerBill +
      preSnap.freightUpkeep +
      preSnap.closedSiteUpkeep +
      preSnap.estimatedSundayTaxAccruedSoFar;
    gang.cash = sundayBillWithoutClerk + 20; // Short ONLY because of $175 courtClerkPayroll
    rebalanceSolvency(w, gang);
    expect(gang.courtClerkPayroll).toBe(false);
    expect(gang.weapons.pistol).toBe(3);
  });

  it('Bug 4: AI legalWarfare uses Courthouse Clerk for sealed jury rolls and AI manageStaff stations a dedicated building guard', () => {
    const sim = makeCompactSim(816);
    const w = sim.world;
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer)!;
    rival.cash = 9000;
    rival.doctrine = 'enforcer';

    // Give rival an active idle lawyer.
    const lawyer = peopleList(w).find(
      (p) => p.role === 'lawyer' && p.gangId == null && p.status === 'active',
    )!;
    rival.recruitIds.push(lawyer.id);
    expect(hireRecruit(w, rival.id, lawyer.id, 'pool').ok).toBe(true);

    const rivalTeam = teamsOf(w, rival)[0]!;
    const rivalLt = w.people[rivalTeam.lieutenantId];
    const juror = peopleList(w).find((p) => p.role === 'citizen' && p.status === 'active')!;
    w.cases[9101] = {
      id: 9101,
      defendantId: rivalLt.id,
      gangId: rival.id,
      crime: 'Armed robbery',
      strength: 65,
      witnessIds: [],
      jurorIds: [juror.id],
      judgeId: w.judgeIds[0],
      daId: w.daIds[0],
      knowsWitnesses: true,
      knowsJurors: false,
      judgeBribed: false,
      weeksToTrial: 2,
      status: 'awaiting',
    };

    expect(manageLegalWarfare(w, sim.rng, rival, false)).toBe(true);
    const clerkJobs = Object.values(w.specialistJobs ?? {}).filter(
      (j) =>
        j.gangId === rival.id &&
        (j.type === 'bribeClerkJury' || j.type === 'employCourtClerk'),
    );
    expect(clerkJobs.length).toBe(1);

    // AI dedicated building guard assignment when premises are under attack and spare pool hoods exist.
    const racket = allBuildings(w).find(
      (b) => !b.isHQ && b.ownerGangId == null && b.cls === 'commercial',
    )!;
    racket.ownerGangId = rival.id;
    racket.typeId = 'speakeasy';
    racket.cls = 'illegal';
    racket.state = 'trading';
    delete racket.fbiClosedWeek;

    // Ensure rival's primary crew meets hasMinimumStreetCrew (>= 2 memberIds) and has >= 3 spare pool hoods.
    const freeHoods = peopleList(w)
      .filter((p) => p.gangId == null && p.role === 'hood' && p.status === 'active')
      .slice(0, 5);
    for (const h of freeHoods) {
      rival.recruitIds.push(h.id);
      expect(hireRecruit(w, rival.id, h.id, 'pool').ok).toBe(true);
    }
    while (rivalTeam.memberIds.length < 2 && rival.poolIds.length > 0) {
      const pid = rival.poolIds.shift()!;
      w.people[pid].teamId = rivalTeam.id;
      rivalTeam.memberIds.push(pid);
    }

    rival.tacticalMo = {
      trucksHijacked: 0,
      premisesAttacked: 2,
      kidnappings: 0,
    };
    planGang(w, sim.rng, rival, false);
    expect((rival.guardPoolIds ?? []).length).toBeGreaterThanOrEqual(1);
    const stationed = (rival.guardPoolIds ?? []).some(
      (id) => w.people[id]?.assignedGuardBuildingId === racket.id,
    );
    expect(stationed).toBe(true);
  });

  it('Bug 5: guardPoolIds participate in AI boss succession, crew lieutenant rebuild, and launchWeek sentry sync', () => {
    const sim = new Sim({
      ...defaultGameOptions(),
      citySize: 10,
      opponents: 'normal',
      seed: 817,
    });
    const w = sim.world;
    const rival = Object.values(w.gangs).find((g) => !g.isPlayer)!;
    const rivalHq = ownedBuildings(w, rival.id).find((b) => b.isHQ)!;

    // Hire two free hoods and transfer both into rival's Building Guard Roster stationed at rivalHq.
    const freeHoods = peopleList(w)
      .filter((p) => p.gangId == null && p.role === 'hood' && p.status === 'active')
      .slice(0, 2);
    rival.cash = 8000;
    for (const rec of freeHoods) {
      rival.recruitIds.push(rec.id);
      expect(hireRecruitToGuardRoster(w, rival.id, rec.id).ok).toBe(true);
      expect(assignGuardToBuilding(w, rival.id, rivalHq.id, rec.id).ok).toBe(true);
    }
    const [guardA, guardB] = freeHoods;

    // launchWeek() from 'planning' transitions to 'week', resets legacy guardIds, and immediately syncs stationed doorway guards!
    sim.launchWeek();
    sim.advance(5, 1);
    expect(rivalHq.guardIds).toContain(guardA.id);
    expect(rivalHq.guardIds).toContain(guardB.id);

    // Re-running launchWeek() (or transitioning from planning) preserves stationed guardIds with zero gap.
    w.phase = 'planning';
    sim.launchWeek();
    expect(rivalHq.guardIds).toContain(guardA.id);

    // Wipe out rival boss, crews, poolIds, and shop managers — leaving ONLY the guardPoolIds sentries alive!
    for (const t of teamsOf(w, rival)) {
      w.people[t.lieutenantId].status = 'dead';
      for (const mid of t.memberIds) w.people[mid].status = 'dead';
    }
    for (const pid of [...rival.poolIds]) {
      w.people[pid].status = 'dead';
    }
    for (const b of ownedBuildings(w, rival.id)) {
      if (b.managerId != null && w.people[b.managerId]) {
        w.people[b.managerId].status = 'dead';
      }
    }
    rival.poolIds = [];
    w.people[rival.bossId].status = 'dead';

    // Step across weekly settlement (`rebuildCommand` + `checkSuccession`) so the guardPoolIds survivors
    // take over as Boss and Lieutenant instead of letting the gang be wiped out!
    w.minute = weekDuration(w) - 1;
    sim.advance(2, 1);
    expect(rival.eliminated).toBe(false);
    expect([guardA.id, guardB.id]).toContain(rival.bossId);
    const newBossId = rival.bossId;
    expect(w.people[newBossId].role).toBe('boss');
    expect(rival.guardPoolIds ?? []).not.toContain(newBossId);
    expect(w.people[newBossId].assignedGuardBuildingId ?? null).toBeNull();
    expect(teamsOf(w, rival).length).toBeGreaterThanOrEqual(1);
  });

  it('Bug 6: focusRecruit from 3D ArmoryRosterModal pans 3D street camera without opening Organizer, and compact-city weeklyFbi runs scaled crackdown', () => {
    useGame.getState().startGame({
      ...defaultGameOptions(),
      citySize: 10,
      seed: 818,
    });
    const sim = useGame.getState().sim!;
    const w = sim.world;
    const gang = sim.playerGang;

    const candidate = peopleList(w).find(
      (p) => p.gangId == null && p.role === 'hood' && p.status === 'active',
    )!;
    gang.recruitIds.push(candidate.id);

    // Open ArmoryRosterModal in live 3D street view (`organizerOpen === false`).
    useGame.getState().openArmoryRoster('recruits');
    expect(useGame.getState().armoryRosterOpen).toBe(true);
    expect(useGame.getState().organizerOpen).toBe(false);

    useGame.getState().focusRecruit(candidate.id);
    const after3dLocate = useGame.getState();
    expect(after3dLocate.armoryRosterOpen).toBe(false);
    expect(after3dLocate.organizerOpen).toBe(false);
    expect(after3dLocate.weekPlanOpen).toBe(false);
    expect(after3dLocate.selectedPersonId).toBe(candidate.id);
    expect(after3dLocate.cameraRequest?.zoom).toBe(VIEW_ZOOM.street);

    // Compact-city weeklyFbi triggers scaled payrollCrackdown (threshold = max(12, round(100 * 100 / 1280)) = 12).
    const cops = w.policeIds.slice(0, 13);
    for (const cid of cops) {
      const cop = w.people[cid];
      if (cop) {
        cop.employedBy = gang.id;
        if (!gang.employedPoliceIds.includes(cid)) gang.employedPoliceIds.push(cid);
      }
    }
    gang.courtClerkPayroll = true;
    expect(w.fbiCrackdownDue).toBeFalsy();
    weeklyFbi(w, sim.rng);
    expect(w.fbiCrackdownDue).toBe(true);
  });
});
