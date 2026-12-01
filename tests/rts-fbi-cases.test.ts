import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultGameOptions, newCampaignOptions } from '../src/app/newGame';
import { issueOrder, repairBuilding, sellBuilding, setTrading, shutdownBuilding } from '../src/sim/api';
import { finishBuildingRepairs } from '../src/sim/buildingDamage';
import { finishTradingRestarts } from '../src/sim/businessState';
import { campaignMinute } from '../src/sim/calendar';
import { addCaseEvidence, caseEvidenceStrength, ensurePoliceFile, refreshCaseIdentity } from '../src/sim/caseEvidence';
import { createWorld } from '../src/sim/citygen';
import { damageBuilding, destroyBuilding } from '../src/sim/execution';
import { dispatchRtsFbi, observeRtsFbiLead, raidRtsSite, serveRtsSiteWarrants } from '../src/sim/fbiRts';
import { tickPoliceCases, tryCaseArrest } from '../src/sim/policeCases';
import { Rng } from '../src/sim/rng';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { businessProfit, weeklyEconomy } from '../src/sim/systems/economy';
import {
  CRACKDOWN_PAYROLL, dispatchFbi, evasionWeeks, fbiZeal, payrollCrackdown,
  recordAccountantWeek, tickFbi, weeklyFbi,
} from '../src/sim/systems/fbi';
import type { CrimeRecord, Gang, GoodsDelivery, Person, WorldState } from '../src/sim/types';
import { parkingSpot } from '../src/sim/vehicleNavigation';
import { buildingDoor, dist } from '../src/sim/world';

afterEach(() => vi.restoreAllMocks());

function fixture() {
  const sim = new Sim({ ...defaultGameOptions(), seed: 404, citySize: 10, startMoney: 100_000 });
  const w = sim.world, gang = sim.playerGang, team = w.teams[gang.teamIds[0]];
  w.phase = 'week'; w.minute = 480; w.orders = {}; w.crimes = []; w.policeIds = [];
  for (const t of Object.values(w.teams)) t.orderIds = [];
  const agent = w.people[w.fbiIds[0]]; w.fbiIds = [agent.id];
  agent.buildingId = null; agent.status = 'active'; agent.inVehicle = false;
  agent.dest = null; agent.path = []; delete agent.fbiAssignment; delete agent.policeTask;
  const buildings = Object.values(w.buildings);
  const pair = buildings.map(site => ({ site, front: buildings.find(b => b.blockId === site.blockId &&
    b.cls === 'commercial' && b.ownerPersonId != null) }))
    .find(({ site, front }) => site.cls === 'empty' && w.lots[site.lotId].index === 4 && front)!;
  const site = pair.site, front = pair.front!;
  site.ownerGangId = gang.id; site.typeId = 'casino'; site.cls = 'illegal'; site.state = 'trading'; site.cover = .1;
  site.frontId = front.id; front.hidesId = site.id; front.ownerGangId = gang.id; front.cover = .1;
  site.stock = { liquor: 50, stolen: 20, counterfeit: 0 };
  const manager = w.people[team.memberIds[0]], mate = w.people[team.lieutenantId];
  manager.buildingId = site.id; manager.pos = { ...w.lots[site.lotId].center }; manager.status = 'active';
  site.managerId = manager.id;
  mate.buildingId = null; mate.pos = { x: 5000, y: 5000 }; mate.status = 'active';
  const informer = w.people[front.ownerPersonId!]; informer.status = 'active';
  const door = buildingDoor(w, front);
  const next = Object.values(w.buildings).find(b => b.id !== front.id && dist(buildingDoor(w, b), door) > 35 && dist(buildingDoor(w, b), door) < 80)!;
  agent.pos = buildingDoor(w, next);
  return { sim, w, gang, team, site, front, agent, manager, mate, informer, door };
}
type Fixture = ReturnType<typeof fixture>;

function lead(s: Fixture) {
  s.informer.squealedOn = { [s.gang.id]: campaignMinute(s.w) };
  dispatchFbi(s.w, s.sim.rng);
  return s.w.crimes.find(c => c.leadOnly && c.buildingId === s.front.id)!;
}
function minute(s: Fixture) { s.w.minute++; tickFbi(s.w, s.sim.rng, 1); tickPoliceCases(s.w, s.sim.rng, 1); }
function knownCrime(s: Fixture): CrimeRecord {
  const c: CrimeRecord = { id: s.w.sequences.crime++, week: s.w.week, gangId: s.gang.id,
    perpetratorId: s.manager.id, kind: 'kill', buildingId: null, victimId: null,
    witnesses: [], arrestRisk: 0, reported: true, reportedAt: campaignMinute(s.w) - 60 };
  s.w.crimes.push(c);
  const f = ensurePoliceFile(s.w, c, s.door, 'fbi');
  addCaseEvidence(s.w, c, { kind: 'direct', strength: 65, personId: s.manager.id,
    collectedAt: campaignMinute(s.w), note: 'Known person observed committing this offense' });
  refreshCaseIdentity(s.w, c);
  f.warrantAt = campaignMinute(s.w); f.warrantExpiresAt = campaignMinute(s.w) + 1440; f.stage = 'wanted';
  return c;
}
function authorizeSearch(s: Fixture) {
  const c = lead(s), now = campaignMinute(s.w);
  addCaseEvidence(s.w, c, { kind: 'surveillance', strength: 70, collectedAt: now, buildingId: s.front.id, note: 'Observed illicit trade' });
  c.police!.raidDueAt = now;
  s.agent.pos = { ...s.door };
  return c;
}

describe('RTS federal knowledge and physical arrests', () => {
  it('does not learn unseen murders, hidden stock or a teammate through weekly settlement', () => {
    const s = fixture();
    for (let i = 0; i < 3; i++) s.w.crimes.push({ id: s.w.sequences.crime++, week: s.w.week,
      gangId: s.gang.id, perpetratorId: s.manager.id, kind: 'kill', buildingId: null,
      victimId: null, witnesses: [], arrestRisk: 0, reported: false });
    weeklyFbi(s.w, s.sim.rng); dispatchFbi(s.w, s.sim.rng);
    expect(s.manager.crimeSuspicion).toBeUndefined(); expect(s.mate.crimeSuspicion).toBeUndefined();
    expect(s.manager.fbiWarrant).toBeUndefined(); expect(s.mate.fbiWarrant).toBeUndefined();
    expect(s.manager.status).toBe('active'); expect(s.mate.status).toBe('active');
    expect(s.agent.policeTask).toBeUndefined(); expect(s.agent.fbiAssignment).toBeUndefined();
    expect(s.w.crimes).toHaveLength(3); expect(s.site.state).toBe('trading');
  });

  it('cannot make a low-Intelligence accountant wanted without an identified case', () => {
    const s = fixture();
    s.manager.role = 'accountant'; s.manager.skills.intelligence = .5;
    s.manager.taxEvasionWeeks = []; s.gang.accountantId = s.manager.id; s.w.fbiZeal = 207;
    weeklyFbi(s.w, s.sim.rng); dispatchFbi(s.w, s.sim.rng);
    expect(s.manager.fbiWarrant).toBeUndefined();
    expect(s.manager.wanted).toBe(0);
  });

  it('serves only an identified individual warrant after physically reaching the suspect', () => {
    const s = fixture(), crime = knownCrime(s);
    s.manager.buildingId = null; s.manager.pos = { ...s.door };
    s.agent.pos = { x: s.door.x + 1000, y: s.door.y };
    expect(serveRtsSiteWarrants(s.w, s.sim.rng, s.front, s.agent)).toBe(0);
    expect(tryCaseArrest(s.w, s.sim.rng, s.agent, s.manager, crime.id)).toBe(false);
    expect(s.manager.status).toBe('active'); expect(s.mate.status).toBe('active');
    s.agent.pos = { ...s.manager.pos };
    vi.spyOn(s.sim.rng, 'chance').mockReturnValue(false);
    expect(tryCaseArrest(s.w, s.sim.rng, s.agent, s.manager, crime.id)).toBe(true);
    expect(s.manager.status).toBe('arrested'); expect(s.manager.custody?.crimeId).toBe(crime.id);
    expect(s.mate.status).toBe('active');
  });

  it('requires actual tax disclosures and retains the disclosed documentary evidence in custody', () => {
    const s = fixture(), accountant = Object.values(s.w.people).find(p => p.role === 'accountant')!;
    accountant.status = 'jailed'; accountant.taxRecords = { [s.gang.id]: 5000 };
    const c: CrimeRecord = { id: s.w.sequences.crime++, week: s.w.week, gangId: s.gang.id,
      perpetratorId: s.gang.bossId, kind: 'taxEvasion', buildingId: null, victimId: null,
      witnesses: [accountant.id], arrestRisk: .2, reported: true };
    s.w.crimes.push(c); dispatchRtsFbi(s.w);
    expect(c.police?.evidence.some(e => e.kind === 'financial' && e.personId === s.gang.bossId)).toBe(true);
    expect(caseEvidenceStrength(s.w, c)).toBeGreaterThanOrEqual(55);
    expect(s.w.people[s.gang.bossId].status).toBe('active');
  });
});

describe('RTS federal surveillance and search', () => {
  it('cannot raid a full hidden operation remotely or without locally acquired grounds', () => {
    const s = fixture(); lead(s);
    s.agent.pos = { x: 5000, y: 5000 };
    expect(raidRtsSite(s.w, s.sim.rng, s.front, s.agent)).toBe(false);
    expect(serveRtsSiteWarrants(s.w, s.sim.rng, s.front, s.agent)).toBe(0);
    s.agent.pos = { ...s.door };
    expect(raidRtsSite(s.w, s.sim.rng, s.front, s.agent)).toBe(false);
    expect(s.site.state).toBe('trading'); expect(s.site.stock.liquor).toBe(50);
    expect(s.manager.status).toBe('active'); expect(s.mate.status).toBe('active');
  });

  it('travels to a known lead, observes actual unloading and returns for the due search', () => {
    const s = fixture(), c = lead(s);
    vi.spyOn(s.sim.rng, 'chance').mockImplementation(probability => probability >= .1);
    const sources = Object.values(s.w.buildings).filter(b => b.id !== s.front.id && b.id !== s.site.id).slice(0, 2);
    const pos = parkingSpot(s.w, s.door, []);
    const delivery = (sourceId: number): GoodsDelivery => ({ sourceId, gangId: s.gang.id,
      kind: 'liquor', amount: 20, targetId: s.site.id, returning: false, pos: { ...pos },
      path: [], heading: 0, halted: true, unloadLeft: 3 });
    s.w.goodsDeliveries = Object.fromEntries(sources.map(b => [b.id, delivery(b.id)]));
    let deadline: number | undefined, sawTravel = false;
    for (let i = 0; i < 1000 && s.site.fbiClosedWeek == null; i++) {
      minute(s);
      sawTravel ||= s.agent.policeTask?.phase === 'travelling';
      if (c.police?.raidDueAt != null) {
        deadline ??= c.police.raidDueAt;
        if (campaignMinute(s.w) < deadline) expect(s.site.state).toBe('trading');
        s.w.goodsDeliveries = {};
      }
    }
    expect(sawTravel).toBe(true); expect(deadline).toBeDefined();
    expect(c.police?.siteObservationCount).toBe(2);
    expect(s.site.fbiClosedWeek).toBe(s.w.week);
    expect(s.manager.status).toBe('arrested'); expect(s.manager.custody?.crimeId).toBe(c.id);
    expect(s.mate.status).toBe('active');
    expect(c.police?.evidence.some(e => e.kind === 'financial' && e.personId === s.manager.id)).toBe(true);
  });

  it('cannot observe unloading through an occupied building wall', () => {
    const s = fixture(), c = lead(s);
    s.agent.pos = { ...s.door };
    s.agent.policeTask = { crimeId: c.id, kind: 'surveillance', phase: 'working',
      target: s.door, until: campaignMinute(s.w) + 360, workLeft: 60 };
    const delivery: GoodsDelivery = { sourceId: s.site.id, gangId: s.gang.id, kind: 'liquor',
      amount: 10, targetId: s.front.id, returning: false, path: [], heading: 0,
      halted: true, unloadLeft: 20, pos: { ...s.w.lots[s.front.lotId].center } };
    s.w.goodsDeliveries = { [s.site.id]: delivery };
    vi.spyOn(s.sim.rng, 'chance').mockReturnValue(true);
    observeRtsFbiLead(s.w, s.sim.rng, s.agent);
    expect(c.police?.siteObservationCount ?? 0).toBe(0);
    // The same load becomes observable only when actually brought outside.
    delivery.pos = { ...s.door }; s.w.minute += 15;
    observeRtsFbiLead(s.w, s.sim.rng, s.agent);
    expect(c.police?.siteObservationCount).toBe(1);
  });

  it('can carry out an already due urgent search at the weekend', () => {
    const s = fixture(); s.w.minute = 5 * 1440 + 720;
    // The owner made the report on Friday; the authorized operation is due Saturday.
    s.informer.squealedOn = { [s.gang.id]: campaignMinute(s.w) - 1440 };
    s.w.minute -= 1440; dispatchRtsFbi(s.w); s.w.minute += 1440;
    const c = s.w.crimes.find(c => c.leadOnly)!;
    for (let i = 0; i < 2; i++) addCaseEvidence(s.w, c, { kind: 'surveillance', strength: 28,
      collectedAt: campaignMinute(s.w) - 180, buildingId: s.front.id, note: `Prior observed illicit unloading ${i}` });
    c.police!.siteObservationCount = 2; c.police!.raidDueAt = campaignMinute(s.w) + 2;
    c.police!.nextReviewAt = campaignMinute(s.w) + 2;
    vi.spyOn(s.sim.rng, 'chance').mockImplementation(probability => probability >= .1);
    for (let i = 0; i < 600 && s.site.fbiClosedWeek == null; i++) minute(s);
    expect(s.w.minute).toBeLessThan(6 * 1440);
    expect(s.site.fbiClosedWeek).toBe(s.w.week);
  });

  it('keeps acquired grounds, the deadline and travelling agent across save/restore', () => {
    const s = fixture(), c = lead(s);
    for (let i = 0; i < 2; i++) addCaseEvidence(s.w, c, { kind: 'surveillance', strength: 28,
      collectedAt: campaignMinute(s.w), buildingId: s.front.id, note: `Observed consignment before save ${i}` });
    c.police!.siteObservationCount = 2; c.police!.raidDueAt = campaignMinute(s.w) + 120;
    c.police!.nextReviewAt = campaignMinute(s.w);
    for (let i = 0; i < 60 && !s.agent.policeTask; i++) minute(s);
    expect(s.agent.policeTask?.kind).toBe('surveillance');
    expect(s.agent.policeTask?.phase).toBe('travelling');
    const deadline = c.police!.raidDueAt;
    const restored = Sim.fromSave(structuredClone(s.w)), w = restored.world;
    expect(w.people[s.agent.id].policeTask).toEqual(s.agent.policeTask);
    expect(w.crimes.find(crime => crime.id === c.id)?.police?.raidDueAt).toBe(deadline);
    vi.spyOn(restored.rng, 'chance').mockImplementation(probability => probability >= .1);
    for (let i = 0; i < 600 && w.buildings[s.site.id].fbiClosedWeek == null; i++) {
      w.minute++; tickFbi(w, restored.rng, 1); tickPoliceCases(w, restored.rng, 1);
    }
    expect(w.buildings[s.site.id].fbiClosedWeek).toBe(w.week);
    expect(w.people[s.manager.id].custody?.crimeId).toBe(c.id);
    expect(w.people[s.mate.id].status).toBe('active');
  });

  it('does not recreate a concluded legacy discovery after loading', () => {
    const s = fixture(); s.site.discovered = true; s.site.fbiDiscoveredWeek = 1;
    dispatchRtsFbi(s.w);
    const c = s.w.crimes.find(c => c.leadOnly)!; c.police!.stage = 'closed';
    const restored = structuredClone(s.w), count = restored.crimes.length;
    dispatchRtsFbi(restored);
    expect(restored.crimes).toHaveLength(count);
    expect(restored.people[s.manager.id].wanted).toBe(0);
  });
});

describe('RTS federal closure and business state rules', () => {
  it('does not let a ceased business start earning again in the same week', () => {
    const s = fixture();
    expect(setTrading(s.w, s.gang.id, s.site.id, false).ok).toBe(true);
    expect(setTrading(s.w, s.gang.id, s.site.id, true).ok).toBe(true);
    expect(s.site.state).toBe('ceased');
    expect(s.site.resumeTradingWeek).toBe(s.w.week + 1);
  });

  it('requires shutdown before selling an illegal operation', () => {
    const s = fixture(), before = structuredClone(s.w);
    expect(sellBuilding(s.w, s.gang.id, s.site.id).ok).toBe(false);
    expect(s.w).toEqual(before);
    expect(shutdownBuilding(s.w, s.gang.id, s.site.id).ok).toBe(true);
    expect(sellBuilding(s.w, s.gang.id, s.site.id).ok).toBe(true);
  });

  it('closes a raided operation without imposing bombing damage on the neighbourhood', () => {
    const s = fixture(), block = s.w.blocks[s.site.blockId], value = block.landValue, squalor = block.squalor;
    authorizeSearch(s);
    vi.spyOn(s.sim.rng, 'chance').mockReturnValue(false);
    expect(raidRtsSite(s.w, s.sim.rng, s.front, s.agent)).toBe(true);
    expect(s.site.state).toBe('ceased');
    expect(s.site.stock).toEqual({ liquor: 0, stolen: 0, counterfeit: 0 });
    expect(block.landValue).toBe(value);
    expect(block.squalor).toBe(squalor);
    expect(setTrading(s.w, s.gang.id, s.site.id, true).ok).toBe(false);
  });

  it('cannot reopen a federally closed operation by repairing its facade or installing a manager', () => {
    const s = fixture();
    authorizeSearch(s);
    vi.spyOn(s.sim.rng, 'chance').mockReturnValue(false);
    expect(raidRtsSite(s.w, s.sim.rng, s.front, s.agent)).toBe(true);
    s.site.state = 'damaged'; s.site.repairCost = 100;
    expect(repairBuilding(s.w, s.gang.id, s.site.id).ok).toBe(true);
    expect(s.site.state).toBe('ceased');
    expect(issueOrder(s.w, s.gang.id, { teamId: s.team.id, type: 'runBusiness', buildingIds: [s.site.id] }).ok).toBe(false);
    expect(issueOrder(s.w, s.gang.id, { teamId: s.team.id, type: 'setUpBusiness', buildingIds: [s.site.id],
      opts: { businessTypeId: 'casino', frontBuildingId: s.front.id } }).ok).toBe(false);
    s.site.state = 'damaged'; s.site.fireWeek = 1; s.site.repairCompleteWeek = 2; s.w.week = 2;
    finishBuildingRepairs(s.w);
    expect(s.site.state).toBe('ceased');
    expect(s.site.fbiClosedWeek).toBe(1);
  });

  it('preserves the cease/restart schedule across a save, cancels on damage, and blocks restart behind a damaged front', () => {
    const s = fixture();
    setTrading(s.w, s.gang.id, s.site.id, false);
    setTrading(s.w, s.gang.id, s.site.id, true);
    expect(businessProfit(s.w, s.site, s.sim.rng)).toBe(0);
    const resumed = Sim.fromSave(structuredClone(s.w)), b = resumed.world.buildings[s.site.id];
    expect(b.resumeTradingWeek).toBe(2);
    weeklyEconomy(resumed.world, resumed.rng);
    expect(b.lastProfit).toBe(0);
    resumed.world.week = 2; finishTradingRestarts(resumed.world);
    expect(b.state).toBe('trading'); expect(b.resumeTradingWeek).toBeUndefined();

    const blocked = fixture();
    setTrading(blocked.w, blocked.gang.id, blocked.site.id, false);
    setTrading(blocked.w, blocked.gang.id, blocked.site.id, true);
    damageBuilding(blocked.w, blocked.front, .4);
    blocked.w.week = 2; finishTradingRestarts(blocked.w);
    expect(blocked.site.state).toBe('ceased');
    expect(setTrading(blocked.w, blocked.gang.id, blocked.site.id, true).ok).toBe(false);
    expect(repairBuilding(blocked.w, blocked.gang.id, blocked.front.id).ok).toBe(true);
    expect(setTrading(blocked.w, blocked.gang.id, blocked.site.id, true).ok).toBe(true);

    const destroyed = fixture();
    setTrading(destroyed.w, destroyed.gang.id, destroyed.site.id, false);
    setTrading(destroyed.w, destroyed.gang.id, destroyed.site.id, true);
    destroyBuilding(destroyed.w, destroyed.site);
    expect(destroyed.site.resumeTradingWeek).toBeUndefined();
  });
});

describe('FBI zeal, accountant evasion history, and payroll crackdown', () => {
  const roundTrip = (w: WorldState) => validateSaveWorld(JSON.parse(JSON.stringify(w)));
  function originalCity() {
    const w = createWorld({ ...newCampaignOptions(), seed: 404 }).world;
    const player = Object.values(w.gangs).find(g => g.isPlayer)!;
    return { w, player };
  }
  function makeAccountant(w: WorldState, g: Gang, stars: number): Person {
    const p = Object.values(w.people).find(q => q.gangId === g.id && q.id !== g.bossId && q.role !== 'accountant')!;
    p.role = 'accountant'; p.status = 'active'; p.skills.intelligence = stars; p.teamId = null;
    delete p.taxEvasionWeeks; delete p.fbiWarrant;
    g.accountantId = p.id;
    return p;
  }

  it('rolls fbiZeal once in [128, 207] and enforces save schema bounds', () => {
    const { w } = originalCity();
    expect(w.fbiZeal).toBeUndefined();
    const zeal = fbiZeal(w, new Rng(7));
    expect(zeal).toBeGreaterThanOrEqual(128);
    expect(zeal).toBeLessThanOrEqual(207);
    expect(fbiZeal(w, new Rng(99))).toBe(zeal);
    expect(() => roundTrip(w)).not.toThrow();
    w.fbiZeal = 208;
    expect(() => roundTrip(w)).toThrow('FBI zeal');
  });

  it('retains a 16-week accountant evasion ring buffer and enforces save schema bounds', () => {
    const { w, player } = originalCity();
    const p = makeAccountant(w, player, 3);
    for (let i = 0; i < 20; i++) {
      player.taxEvaded.push(i % 3 === 0 ? 0 : 50 + i);
      recordAccountantWeek(w, player);
    }
    expect(p.taxEvasionWeeks!.length).toBe(16);
    expect(evasionWeeks(p)).toBe(11);
    expect(() => roundTrip(w)).not.toThrow();
    p.taxEvasionWeeks!.push(1);
    expect(() => roundTrip(w)).toThrow('evasion history');
  });

  it('flags and executes the payroll crackdown once more than 100 people are on gang payrolls', () => {
    const { w, player } = originalCity();
    for (const p of Object.values(w.people)) p.employedBy = null;
    for (const g of Object.values(w.gangs)) g.employedPoliceIds = [];
    w.fbiZeal = 200;
    const staff = Object.values(w.people).filter(p => p.gangId == null && p.status === 'active').slice(0, CRACKDOWN_PAYROLL + 1);
    for (const p of staff) { p.employedBy = player.id; p.weeklyRetainer = 200; }
    player.employedPoliceIds = staff.map(p => p.id);
    const lawyer = Object.values(w.people).find(q => q.gangId === player.id && q.id !== player.bossId)!;
    lawyer.role = 'lawyer'; player.lawyerId = lawyer.id;

    payrollCrackdown(w, new Rng(5));
    expect(w.fbiCrackdownDue).toBe(true);
    payrollCrackdown(w, new Rng(5));
    expect(w.fbiCrackdownDue).toBeUndefined();
    const dismissed = Math.trunc(200 * 101 / 512);
    expect(player.employedPoliceIds.length).toBe(101 - dismissed);
    expect(() => roundTrip(w)).not.toThrow();
  });
});
