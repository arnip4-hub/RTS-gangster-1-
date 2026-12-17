import { describe, expect, it, vi } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import {
  buyVehicle,
  callWildcatStrike,
  cancelOrder,
  issueOrder,
  settleWildcatStrike,
  setUnionEmbargo,
  STRIKE_SETTLEMENT_COST,
  transferVehicle,
  WILDCAT_STRIKE_COST,
} from '../src/sim/api';
import { campaignMinute } from '../src/sim/calendar';
import { extortSuccessChance } from '../src/sim/execution/orderTick';
import { killPerson } from '../src/sim/execution/teamLifecycle';
import { tickGoods } from '../src/sim/goodsDelivery';
import {
  controllingUnionGangId,
  isBuildingOnStrike,
  STRIKE_SETTLEMENT_PAYOUT,
  UNION_INDUSTRIAL_EXTORT_BONUS,
  UNION_STRIKE_COOLDOWN_MINUTES,
  weeklyUnionDuesSkim,
  WILDCAT_STRIKE_MINUTES,
} from '../src/sim/laborUnions';
import { Rng } from '../src/sim/rng';
import { Sim } from '../src/sim/sim';
import { businessProfit, weeklyEconomy } from '../src/sim/systems/economy';
import { allocateWeapons } from '../src/sim/weapons';
import { allBuildings, buildingDoor, dist } from '../src/sim/world';
import { staffFirstCrew } from './helpers/crew';

function makeCompactSim(seed = 1931, citySize = 12): Sim {
  const sim = new Sim({
    ...defaultGameOptions(),
    seed,
    citySize,
    startMoney: 25_000,
    startHoods: 8,
  });
  staffFirstCrew(sim);
  sim.launchWeek();
  return sim;
}

function ensureTradeUnion(sim: Sim) {
  const w = sim.world;
  let union = allBuildings(w).find((b) => b.typeId === 'tradeUnion' && b.state === 'trading');
  if (!union) {
    union = allBuildings(w).find(
      (b) => !b.isHQ && b.ownerGangId == null && b.cls === 'industrial' && b.typeId !== 'docks' && b.typeId !== 'railroad',
    )!;
    union.typeId = 'tradeUnion';
    union.cls = 'industrial';
    union.state = 'trading';
  }
  union.ownerGangId = null;
  union.protection = null;
  delete union.embargoGangId;
  delete union.unionCooldownUntil;
  return union;
}

describe('1930s labor racketeering: Trade Union control, embargoes, wildcat strikes, and recruits', () => {
  it('recognizes control via extortion, ownership, or bribing the Union Boss, grants +18% industrial leverage, +30% Teamsters profit & weekly dues skim, and resets on Union Boss assassination', () => {
    const sim = makeCompactSim(4101);
    const w = sim.world;
    const player = sim.playerGang;
    const rival = Object.values(w.gangs).find((g) => g.id !== player.id && !g.eliminated)!;
    const union = ensureTradeUnion(sim);
    const unionBoss = w.people[union.ownerPersonId!]!;
    expect(unionBoss).toBeTruthy();
    expect(controllingUnionGangId(w, union)).toBeNull();

    // Baseline industrial extortion chance near the union hall without union control.
    const unionBlk = w.blocks[union.blockId];
    const nearbyFactory = allBuildings(w).find((b) => {
      if (b.id === union.id || b.cls !== 'industrial' || b.state !== 'trading') return false;
      const blk = w.blocks[b.blockId];
      return Math.max(Math.abs(blk.gx - unionBlk.gx), Math.abs(blk.gy - unionBlk.gy)) <= 10;
    })!;
    expect(nearbyFactory).toBeTruthy();
    nearbyFactory.ownerGangId = null;
    nearbyFactory.protection = null;

    const team = w.teams[player.teamIds[0]];
    const actors = [w.people[team.lieutenantId]];
    actors[0].skills.intimidation = 2;
    const loadout = allocateWeapons(w);
    const here = w.lots[nearbyFactory.lotId].center;
    const baseChance = extortSuccessChance(w, player.id, actors, loadout, nearbyFactory, null, here);

    // 1. Control via Bribe on the Union Boss (`bribedBy`).
    unionBoss.bribedBy = player.id;
    expect(controllingUnionGangId(w, union)).toBe(player.id);
    const leveragedChance = extortSuccessChance(w, player.id, actors, loadout, nearbyFactory, null, here);
    expect(leveragedChance - baseChance).toBeCloseTo(UNION_INDUSTRIAL_EXTORT_BONUS, 5);

    // Teamsters racket receives +30% profit when owner controls a Trade Union.
    const teamstersSite = allBuildings(w).find((b) => !b.isHQ && b.id !== union.id && b.id !== nearbyFactory.id)!;
    teamstersSite.typeId = 'teamsters';
    teamstersSite.cls = 'illegal';
    teamstersSite.state = 'trading';
    teamstersSite.ownerGangId = player.id;
    teamstersSite.managerId = null;
    const profitWithUnion = businessProfit(w, teamstersSite, new Rng(77));
    unionBoss.bribedBy = null;
    const profitWithoutUnion = businessProfit(w, teamstersSite, new Rng(77));
    expect(profitWithUnion).toBeGreaterThan(Math.round(profitWithoutUnion * 1.25));

    // 2. Control via Extortion ("sweetheart arrangement") + Weekly Union Welfare Fund Skim ($450..$1,150).
    union.protection = { gangId: rival.id, weekly: 152, base: 152, refusing: false, grievance: 0 };
    union.embargoGangId = player.id;
    expect(controllingUnionGangId(w, union)).toBe(rival.id);
    const expectedSkim = weeklyUnionDuesSkim(w, union);
    expect(expectedSkim).toBeGreaterThanOrEqual(450);
    expect(expectedSkim).toBeLessThanOrEqual(1150);

    const rivalIllegalBefore = rival.lastWeekIncome.illegal;
    weeklyEconomy(w, new Rng(99));
    expect(rival.lastWeekIncome.illegal - rivalIllegalBefore).toBeGreaterThanOrEqual(expectedSkim);

    // Assassinating the Union Boss seats a fresh independent Union Boss and breaks rival control!
    const oldBossId = union.ownerPersonId!;
    killPerson(w, w.people[oldBossId], 'gunned down outside the union hall', player.id);
    expect(w.people[oldBossId].status).toBe('dead');
    expect(union.ownerPersonId).not.toBeNull();
    expect(union.ownerPersonId).not.toBe(oldBossId);
    expect(w.people[union.ownerPersonId!].status).toBe('active');
    expect(w.people[union.ownerPersonId!].bribedBy).toBeNull();
    expect(controllingUnionGangId(w, union)).toBeNull();

    // 3. Control via direct ownership (`buyPremises` / `ownerGangId`).
    union.ownerGangId = player.id;
    expect(controllingUnionGangId(w, union)).toBe(player.id);
  });

  it('enforces a 35% waterfront & rail export embargo ($910 skimmed to Gang A, $1,690 net to Gang B on 100 liquor) and restores 100% ($2,600) once cleared', () => {
    const runExportWithEmbargo = (clearAfterSetting: boolean) => {
      const sim = makeCompactSim(4202);
      const w = sim.world;
      if (w.minute < 9 * 60) w.minute = 9 * 60;
      const gangB = sim.playerGang;
      const gangA = Object.values(w.gangs).find((g) => g.id !== gangB.id && !g.eliminated)!;
      // Freeze AI gangA administrative re-embargo so explicit set -> clear behavior is tested deterministically.
      gangA.isPlayer = true;
      const union = ensureTradeUnion(sim);
      union.protection = { gangId: gangA.id, weekly: 152, base: 152, refusing: false, grievance: 0 };
      expect(controllingUnionGangId(w, union)).toBe(gangA.id);

      const teamB = w.teams[gangB.teamIds[0]];
      const ltB = w.people[teamB.lieutenantId];
      ltB.loyalty = 100;
      ltB.skills.organization = 5;
      for (const mid of teamB.memberIds) {
        w.people[mid].loyalty = 100;
        w.people[mid].skills.organization = 5;
      }

      const hqB = allBuildings(w).find((b) => b.ownerGangId === gangB.id && b.isHQ)!;
      ltB.buildingId = hqB.id;
      gangB.cash = 30_000;
      expect(buyVehicle(w, gangB.id, 'truck').ok).toBe(true);
      expect(transferVehicle(w, gangB.id, 'truck', teamB.id, true).ok).toBe(true);
      ltB.buildingId = null;
      ltB.pos = buildingDoor(w, hqB);

      let docks = allBuildings(w).find((b) => (b.typeId === 'docks' || b.typeId === 'railroad') && b.state !== 'destroyed');
      if (!docks) {
        docks = allBuildings(w).find((b) => !b.isHQ && b.id !== union.id)!;
        docks.typeId = 'docks';
        docks.cls = 'industrial';
        docks.state = 'trading';
      }
      const warehouse = allBuildings(w)
        .filter((b) => !b.isHQ && b.id !== union.id && b.id !== docks!.id && b.cls !== 'municipal')
        .sort((a, b) => dist(buildingDoor(w, a), buildingDoor(w, docks!)) - dist(buildingDoor(w, b), buildingDoor(w, docks!)))[0]!;
      warehouse.typeId = 'warehouse';
      warehouse.cls = 'industrial';
      warehouse.state = 'trading';
      warehouse.ownerGangId = gangB.id;
      warehouse.stock = { liquor: 100, stolen: 0, counterfeit: 0 };

      expect(setUnionEmbargo(w, gangA.id, union.id, gangB.id).ok).toBe(true);
      expect(union.embargoGangId).toBe(gangB.id);
      if (clearAfterSetting) {
        expect(setUnionEmbargo(w, gangA.id, union.id, null).ok).toBe(true);
        expect(union.embargoGangId).toBeUndefined();
      }

      const illegalA0 = gangA.lastWeekIncome.illegal;
      const cashB0 = gangB.cash;
      const exp = issueOrder(w, gangB.id, {
        teamId: teamB.id,
        type: 'export',
        buildingIds: [warehouse.id],
        opts: { manpower: 2 },
      });
      expect(exp.ok).toBe(true);

      for (let m = 0; m < 420; m++) {
        sim.advance(1, 1);
        const ord = Object.values(w.orders).find((o) => o.gangId === gangB.id && o.type === 'export');
        if (ord && (ord.state === 'done' || ord.state === 'failed')) break;
      }

      const finished = Object.values(w.orders).find((o) => o.gangId === gangB.id && o.type === 'export')!;
      expect(finished.state).toBe('done');
      return {
        skimmedToA: gangA.lastWeekIncome.illegal - illegalA0,
        paidToB: gangB.cash - cashB0,
        results: finished.results,
      };
    };

    const embargoed = runExportWithEmbargo(false);
    expect(embargoed.skimmedToA).toBe(910);
    expect(embargoed.paidToB).toBe(1690);
    expect(embargoed.results.some((r) => /embargoed your shipment/i.test(r) && r.includes('$910'))).toBe(true);

    const cleared = runExportWithEmbargo(true);
    expect(cleared.skimmedToA).toBe(0);
    expect(cleared.paidToB).toBe(2600);
  });

  it('launches a 48h Wildcat Strike ($600, 72h cooldown, zero police heat) that zeroes profit, halts contraband production, forms a daytime picket line, and ends via $900 settlement or Intimidate', () => {
    const sim = makeCompactSim(4303);
    const w = sim.world;
    // Set clock to Monday 10:00 AM daytime.
    w.minute = 10 * 60;
    const gangA = sim.playerGang;
    const gangB = Object.values(w.gangs).find((g) => g.id !== gangA.id && !g.eliminated)!;
    const union = ensureTradeUnion(sim);
    union.ownerGangId = gangA.id;

    // Rival owns an industrial cannery fronting an illegal brewery.
    const blk = w.blocks.find((b) =>
      b.lotIds.some((lid) => w.lots[lid].index === 4) && b.lotIds.length >= 2,
    )!;
    const frontLot = blk.lotIds.map((lid) => w.lots[lid]).find((l) => l.index !== 4)!;
    const centreLot = blk.lotIds.map((lid) => w.lots[lid]).find((l) => l.index === 4)!;
    const cannery = w.buildings[frontLot.buildingId];
    cannery.typeId = 'cannery';
    cannery.cls = 'industrial';
    cannery.state = 'trading';
    cannery.ownerGangId = gangB.id;

    const brewery = w.buildings[centreLot.buildingId];
    brewery.typeId = 'brewery';
    brewery.cls = 'illegal';
    brewery.state = 'trading';
    brewery.ownerGangId = gangB.id;
    brewery.frontId = cannery.id;
    cannery.hidesId = brewery.id;
    brewery.stock = { liquor: 0, stolen: 0, counterfeit: 0 };
    delete brewery.goodsProduction;

    expect(businessProfit(w, cannery, new Rng(12))).toBeGreaterThan(0);

    const crimesBefore = w.crimes.length;
    const cashABefore = gangA.cash;
    const now0 = campaignMinute(w);
    const strikeRes = callWildcatStrike(w, gangA.id, cannery.id);
    expect(strikeRes.ok).toBe(true);
    expect(cashABefore - gangA.cash).toBe(WILDCAT_STRIKE_COST);
    expect(w.crimes.length).toBe(crimesBefore);
    expect(cannery.strikeUntil).toBe(now0 + WILDCAT_STRIKE_MINUTES);
    expect(union.unionCooldownUntil).toBe(now0 + UNION_STRIKE_COOLDOWN_MINUTES);
    expect(isBuildingOnStrike(w, cannery)).toBe(true);
    expect(isBuildingOnStrike(w, brewery)).toBe(true);

    // Cooldown prevents calling a second strike from the same union hall immediately.
    const otherPlant = allBuildings(w).find(
      (b) => b.id !== union.id && b.id !== cannery.id && b.cls === 'industrial' && b.typeId !== 'docks' && b.typeId !== 'railroad',
    )!;
    expect(callWildcatStrike(w, gangA.id, otherPlant.id).ok).toBe(false);

    // Struck factory earns $0 profit and produces 0 daily contraband batches.
    expect(businessProfit(w, cannery, new Rng(12))).toBe(0);
    w.minute = 10 * 60 + 1;
    tickGoods(w, 1);
    expect(brewery.stock.liquor).toBe(0);

    // Save/restore round-trip with active strike, embargo, and cooldown fields.
    union.embargoGangId = gangB.id;
    const restored = Sim.fromSave(JSON.parse(JSON.stringify(w)));
    expect(isBuildingOnStrike(restored.world, restored.world.buildings[cannery.id])).toBe(true);
    expect(restored.world.buildings[union.id].embargoGangId).toBe(gangB.id);

    // Advance a few daytime minutes so nearby citizens take up picket positions outside `cannery`.
    // Keep AI gangB below auto-settlement cash while observing the daytime picket line.
    gangB.cash = 400;
    const canneryDoor = buildingDoor(w, cannery);
    const nearCitizens = Object.values(w.people)
      .filter((p) => p.role === 'citizen' && p.status === 'active')
      .slice(0, 5);
    for (const c of nearCitizens) {
      c.buildingId = null;
      c.dest = null;
      c.path = [];
      c.pos = { x: canneryDoor.x + 5, y: canneryDoor.y + 3 };
    }
    for (let m = 0; m < 18; m++) sim.advance(1, 1);
    const picketers = Object.values(w.people).filter(
      (p) =>
        p.role === 'citizen' &&
        p.status === 'active' &&
        p.buildingId === null &&
        dist(p.pos, canneryDoor) <= 6,
    );
    expect(picketers.length).toBeGreaterThanOrEqual(3);

    // Counterplay A: Paying the $900 Union Settlement clears the strike and transfers $450 to Gang A.
    gangB.cash = 10_000;
    const gangACashPreSettle = gangA.cash;
    const settleRes = settleWildcatStrike(w, gangB.id, cannery.id);
    expect(settleRes.ok).toBe(true);
    expect(gangB.cash).toBe(10_000 - STRIKE_SETTLEMENT_COST);
    expect(gangA.cash - gangACashPreSettle).toBe(STRIKE_SETTLEMENT_PAYOUT);
    expect(isBuildingOnStrike(w, cannery)).toBe(false);
    expect(isBuildingOnStrike(w, brewery)).toBe(false);
    expect(businessProfit(w, cannery, new Rng(12))).toBeGreaterThan(0);
    w.minute = 11 * 60 + 1;
    tickGoods(w, 1);
    expect(brewery.stock.liquor).toBeGreaterThan(0);

    // Counterplay B: Breaking a wildcat strike by force via crew `Intimidate`.
    delete union.unionCooldownUntil;
    expect(callWildcatStrike(w, gangA.id, cannery.id).ok).toBe(true);
    expect(isBuildingOnStrike(w, cannery)).toBe(true);

    staffFirstCrew(sim);
    const teamBId = gangB.teamIds[0];
    const teamB = w.teams[teamBId];
    for (const id of teamB.orderIds) cancelOrder(w, id);
    const ltB = w.people[teamB.lieutenantId];
    ltB.skills.intimidation = 5;
    ltB.buildingId = null;
    ltB.pos = { ...canneryDoor };
    for (const mid of teamB.memberIds) {
      w.people[mid].skills.intimidation = 5;
      w.people[mid].buildingId = null;
      w.people[mid].pos = { ...canneryDoor };
    }
    const breakOrder = issueOrder(w, gangB.id, {
      teamId: teamBId,
      type: 'intimidate',
      buildingIds: [cannery.id],
      opts: { manpower: Math.min(3, 1 + teamB.memberIds.length) },
    });
    expect(breakOrder.ok).toBe(true);
    const intimidation = vi.spyOn(sim.rng, 'chance').mockImplementation(probability => probability >= 0.2);
    try {
      for (let m = 0; m < 120 && isBuildingOnStrike(w, cannery); m++) sim.advance(1, 1);
      expect(isBuildingOnStrike(w, cannery)).toBe(false);
    } finally {
      intimidation.mockRestore();
    }
  });

  it('grants +0.6 driving, intimidation, and firearms to newly recruited hoods at union/dock/exchange haunts when controlling a Trade Union', () => {
    const runRecruitTrial = (controlsUnion: boolean) => {
      const sim = makeCompactSim(4404);
      const w = sim.world;
      w.minute = 10 * 60;
      const gang = sim.playerGang;
      const union = ensureTradeUnion(sim);
      if (controlsUnion) union.ownerGangId = gang.id;

      const exchange = allBuildings(w).find((b) => b.typeId === 'labourExchange' || b.typeId === 'docks') ?? union;
      const candidates = Object.values(w.people).filter(
        (p) => p.role === 'hood' && p.gangId == null && p.status === 'active',
      );
      expect(candidates.length).toBeGreaterThanOrEqual(2);
      for (const c of candidates.slice(0, 2)) {
        c.buildingId = exchange.id;
        c.skills.driving = 2.0;
        c.skills.intimidation = 2.0;
        c.skills.firearms = 2.0;
      }

      const team = w.teams[gang.teamIds[0]];
      const lt = w.people[team.lieutenantId];
      lt.skills.intelligence = 5;
      lt.buildingId = null;
      lt.pos = buildingDoor(w, exchange);
      for (const mid of team.memberIds) {
        w.people[mid].skills.intelligence = 5;
        w.people[mid].buildingId = null;
        w.people[mid].pos = buildingDoor(w, exchange);
      }

      gang.recruitIds = [];
      const res = issueOrder(w, gang.id, {
        teamId: team.id,
        type: 'recruit',
        buildingIds: [exchange.id],
        opts: { manpower: 2, recruitKind: 'hood' },
      });
      expect(res.ok).toBe(true);
      for (let m = 0; m < 150 && gang.recruitIds.length === 0; m++) {
        sim.advance(1, 1);
      }
      expect(gang.recruitIds.length).toBeGreaterThan(0);
      return w.people[gang.recruitIds[0]];
    };

    const plainRecruit = runRecruitTrial(false);
    const unionRecruit = runRecruitTrial(true);
    expect(unionRecruit.skills.driving - plainRecruit.skills.driving).toBeCloseTo(0.6, 5);
    expect(unionRecruit.skills.intimidation - plainRecruit.skills.intimidation).toBeCloseTo(0.6, 5);
    expect(unionRecruit.skills.firearms - plainRecruit.skills.firearms).toBeCloseTo(0.6, 5);
  });
});
