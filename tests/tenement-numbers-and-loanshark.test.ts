import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { scoreIllegalSetupForGang } from '../src/sim/ai/supplyChain';
import { hostilityOf, setAttitude } from '../src/sim/attitudes';
import { summarizeBuildingIntel } from '../src/sim/buildingIntelSummary';
import { FULL_DAY_MINUTES } from '../src/sim/calendar';
import { BUILDING_BY_ID, coverQuality } from '../src/sim/data/buildings';
import { Rng } from '../src/sim/rng';
import { Sim } from '../src/sim/sim';
import {
  businessProfit,
  dailyBusinessIncome,
  slumRacketMultiplier,
} from '../src/sim/systems/economy';
import { allBuildings } from '../src/sim/world';

function createFixture(seed = 808) {
  const sim = new Sim({
    ...defaultGameOptions(),
    cityLayout: 'classic',
    continuousTime: true,
    seed,
    citySize: 10,
    startMoney: 40_000,
  });
  sim.launchWeek();
  return sim;
}

describe('1930s Tenement & Working-Class Racket Economics (numbersRacket & loanShark)', () => {
  it('inverts squalor and rewards tenement density so a slum numbersRacket earns >= 1.45x a sterile low-squalor block', () => {
    const sim = createFixture(808);
    const w = sim.world;
    const gang = sim.playerGang;

    // Pick two well-separated blocks: corner (1,1) as dense tenement slum, corner (8,8) as sterile low-squalor downtown.
    const slumBlock = w.blocks.find((b) => b.gx === 1 && b.gy === 1) ?? w.blocks[0];
    const sterileBlock = w.blocks.find((b) => b.gx === 8 && b.gy === 8) ?? w.blocks[w.blocks.length - 1];

    slumBlock.squalor = 140;
    slumBlock.landValue = 18;
    sterileBlock.squalor = 10;
    sterileBlock.landValue = 92;

    // Seed tenement buildings around (1,1) and ensure zero tenements within radius <= 2 of (8,8).
    let seededTenements = 0;
    for (const blk of w.blocks) {
      const nearSlum = Math.max(Math.abs(blk.gx - slumBlock.gx), Math.abs(blk.gy - slumBlock.gy)) <= 2;
      const nearSterile = Math.max(Math.abs(blk.gx - sterileBlock.gx), Math.abs(blk.gy - sterileBlock.gy)) <= 2;
      for (const lotId of blk.lotIds) {
        const site = w.buildings[w.lots[lotId].buildingId];
        if (!site || site.isHQ) continue;
        if (nearSterile && (site.cls === 'tenement' || site.typeId === 'residence')) {
          site.typeId = 'office';
          site.cls = 'commercial';
        } else if (nearSlum && seededTenements < 14 && site.cls !== 'municipal') {
          site.typeId = 'tenementPoor';
          site.cls = 'tenement';
          site.state = 'trading';
          seededTenements++;
        }
      }
    }
    expect(seededTenements).toBeGreaterThanOrEqual(8);

    const mgr = Object.values(w.people).find((p) => p.gangId === gang.id && p.role === 'hood')!;
    mgr.skills.organization = 4;
    mgr.skills.business = 3;

    const slumSite = w.buildings[w.lots[slumBlock.lotIds[0]].buildingId];
    slumSite.typeId = 'numbersRacket';
    slumSite.cls = 'illegal';
    slumSite.ownerGangId = gang.id;
    slumSite.managerId = mgr.id;
    slumSite.state = 'trading';

    const sterileSite = w.buildings[w.lots[sterileBlock.lotIds[0]].buildingId];
    sterileSite.typeId = 'numbersRacket';
    sterileSite.cls = 'illegal';
    sterileSite.ownerGangId = gang.id;
    sterileSite.managerId = mgr.id;
    sterileSite.state = 'trading';

    const slumEarn = businessProfit(w, slumSite, new Rng(12345));
    const sterileEarn = businessProfit(w, sterileSite, new Rng(12345));

    expect(slumEarn).toBeGreaterThanOrEqual(Math.ceil(sterileEarn * 1.45));
    expect(slumRacketMultiplier(w, slumSite).label).toContain('Numbers Racket');
    expect(summarizeBuildingIntel(w, slumSite, gang.id).racketFit?.favorable).toBe(true);

    // AI scoring also favors the high-squalor tenement front over the sterile block for numbersRacket.
    const slumFront = { ...slumSite, typeId: 'barbers', cls: 'commercial' as const };
    const sterileFront = { ...sterileSite, typeId: 'barbers', cls: 'commercial' as const };
    expect(
      scoreIllegalSetupForGang(w, gang, BUILDING_BY_ID.numbersRacket, slumFront),
    ).toBeGreaterThan(
      scoreIllegalSetupForGang(w, gang, BUILDING_BY_ID.numbersRacket, sterileFront),
    );
  });

  it('gives working-class fronts ideal 0.95 cover for loanShark & numbersRacket and scales loanShark >= 1.35x with a 5-star Intimidation enforcer', () => {
    expect(coverQuality('loanShark', 'pawnbroker')).toBe(0.95);
    expect(coverQuality('loanShark', 'poolHall')).toBe(0.95);
    expect(coverQuality('loanShark', 'cafe')).toBe(0.95);
    expect(coverQuality('loanShark', 'autoShop')).toBe(0.95);
    expect(coverQuality('numbersRacket', 'laundry')).toBe(0.95);
    expect(coverQuality('numbersRacket', 'milkBar')).toBe(0.95);
    expect(coverQuality('numbersRacket', 'poolHall')).toBe(0.95);

    const sim = createFixture(809);
    const w = sim.world;
    const gang = sim.playerGang;
    const hoods = Object.values(w.people).filter((p) => p.gangId === gang.id && p.role === 'hood');
    const enforcer = hoods[0];
    const clerk = hoods[1];

    enforcer.skills.intimidation = 5;
    enforcer.skills.business = 3;
    clerk.skills.intimidation = 1;
    clerk.skills.business = 3;

    const sharkSite = allBuildings(w).find((b) => !b.isHQ && b.cls === 'commercial')!;
    sharkSite.typeId = 'loanShark';
    sharkSite.cls = 'illegal';
    sharkSite.ownerGangId = gang.id;
    sharkSite.state = 'trading';

    sharkSite.managerId = enforcer.id;
    const enforcerProfit = businessProfit(w, sharkSite, new Rng(777));

    sharkSite.managerId = clerk.id;
    const clerkProfit = businessProfit(w, sharkSite, new Rng(777));

    expect(enforcerProfit).toBeGreaterThanOrEqual(Math.ceil(clerkProfit * 1.35));
  });

  it('raises local crimeHeat & proprietor hostility on dailyBusinessIncome for loanShark, and suppresses hostility when an owned soupKitchen operates within 4 blocks', () => {
    const sim = createFixture(810);
    const w = sim.world;
    const gang = sim.playerGang;
    const block = w.blocks.find((b) => b.gx === 4 && b.gy === 4 && b.lotIds.length >= 2) ?? w.blocks[12];
    block.crimeHeat = 10;

    const sharkSite = w.buildings[w.lots[block.lotIds[0]].buildingId];
    sharkSite.typeId = 'loanShark';
    sharkSite.cls = 'illegal';
    sharkSite.ownerGangId = gang.id;
    sharkSite.state = 'trading';

    // Find an unprotected independent proprietor on the same or adjacent block.
    const neighborShop = allBuildings(w).find((b) => {
      const nb = w.blocks[b.blockId];
      return (
        b.id !== sharkSite.id &&
        b.ownerGangId == null &&
        b.protection == null &&
        b.ownerPersonId != null &&
        nb != null &&
        Math.max(Math.abs(nb.gx - block.gx), Math.abs(nb.gy - block.gy)) <= 1
      );
    })!;
    expect(neighborShop).toBeDefined();
    const neighborOwner = w.people[neighborShop.ownerPersonId!];
    setAttitude(neighborOwner, gang.id, { hostility: 64, fear: 16 });

    // Day 1 without soupKitchen: crimeHeat rises (+2.5) and proprietor hostility rises (+3).
    w.minute = FULL_DAY_MINUTES;
    dailyBusinessIncome(w, new Rng(9001));
    expect(block.crimeHeat).toBeCloseTo(12.5, 5);
    const hostilityAfterUnchecked = hostilityOf(neighborOwner, gang.id);
    expect(hostilityAfterUnchecked).toBeGreaterThan(64);

    // Establish an owned trading soupKitchen within <= 4 blocks: suppresses further hostility rise.
    const nearbyBlock = w.blocks.find(
      (b) =>
        b.id !== block.id &&
        b.lotIds.length > 0 &&
        Math.max(Math.abs(b.gx - block.gx), Math.abs(b.gy - block.gy)) <= 3,
    )!;
    const kitchenSite = w.buildings[w.lots[nearbyBlock.lotIds[0]].buildingId];
    kitchenSite.typeId = 'soupKitchen';
    kitchenSite.cls = 'charity';
    kitchenSite.ownerGangId = gang.id;
    kitchenSite.state = 'trading';

    w.minute = 2 * FULL_DAY_MINUTES;
    dailyBusinessIncome(w, new Rng(9002));
    expect(block.crimeHeat).toBeCloseTo(15.0, 5);
    expect(hostilityOf(neighborOwner, gang.id)).toBe(hostilityAfterUnchecked);
  });
});
