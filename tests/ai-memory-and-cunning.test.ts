import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { planGang, planIdleCrews } from '../src/sim/ai';
import {
  establishTruce,
  hasActiveTruce,
  PAID_TRUCE_MINUTES,
  pruneDiplomacyState,
} from '../src/sim/ai/diplomacyWarfare';
import {
  evaluateVisibleKingpin,
  isRivalDoctrineRevealed,
  isRivalTemperamentRevealed,
  isUnderTrauma,
  recordBossTrauma,
  recordObservedRivalDelivery,
  recordPremisesAttacked,
  recordRansomBetrayal,
  recordRansomHonoured,
  recordTruckHijacked,
  rivalDoctrineDisplay,
  rivalTemperamentDisplay,
} from '../src/sim/ai/memory';
import { manageFreight } from '../src/sim/ai/supplyChain';
import { evaluateHonestCityMarket, selectDoctrineVenture } from '../src/sim/ai/venturePlanner';
import {
  buySnitchInfo,
  cancelOrder,
  issueTurfUltimatum,
  promote,
  quoteTruceTerms,
  respondDiplomacyOffer,
  setDiplomacy,
} from '../src/sim/api';
import { FULL_DAY_MINUTES } from '../src/sim/calendar';
import { killPerson, releaseGangHoldings } from '../src/sim/execution';
import { Rng } from '../src/sim/rng';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { allBuildings, buildingsOfBlock, CENTRE_LOT, ownedBuildings } from '../src/sim/world';

function createCunningSim(seed = 7101, citySize = 10): Sim {
  const sim = new Sim({
    ...defaultGameOptions(),
    seed,
    citySize,
    continuousTime: true,
  });
  sim.launchWeek();
  return sim;
}

function clearCrewOrders(sim: Sim, gangId: number): void {
  const w = sim.world;
  const gang = w.gangs[gangId];
  for (const tid of gang.teamIds) {
    const team = w.teams[tid];
    if (!team) continue;
    for (const oid of [...team.orderIds]) cancelOrder(w, oid);
    team.orderIds = [];
    team.timeUsed = 0;
  }
}

describe('AI Cunning, Unpredictability, Honest Intel & Long-Term RivalMemory', () => {
  it('hides rival doctrine & temperament behind honest intel on Day 1 and unlocks via Snitch, back-lot discovery, or observed trucks', () => {
    const sim = createCunningSim(7101, 10);
    const w = sim.world;
    const player = sim.playerGang;
    const rivals = Object.values(w.gangs).filter((g) => !g.isPlayer && !g.eliminated);
    expect(rivals.length).toBeGreaterThanOrEqual(3);

    const [r1, r2, r3] = rivals;
    r1.doctrine = 'enforcer';
    r1.personality = 'aggressive';
    r2.doctrine = 'bootlegger';
    r2.personality = 'normal';
    r3.doctrine = 'syndicate';
    r3.personality = 'passive';

    // Day 1: even if the player scouts a rival's legal street front, hidden doctrine & temperament stay concealed!
    const r1Front = allBuildings(w).find((b) => !b.isHQ && b.ownerGangId == null && b.cls === 'commercial' && b.state === 'trading')!;
    r1Front.ownerGangId = r1.id;
    r1Front.knowledge[player.id] = 3;

    expect(isRivalDoctrineRevealed(w, player.id, r1.id)).toBe(false);
    expect(rivalDoctrineDisplay(w, player.id, r1.id).label).toBe('Unknown Operations');
    expect(isRivalTemperamentRevealed(w, player.id, r1.id)).toBe(false);
    expect(rivalTemperamentDisplay(w, player.id, r1.id).label).toBe('Unproven Reputation');

    // (a) Buying Snitch intel on `r1` immediately unlocks both Doctrine & authentic 1930s Temperament dossier!
    player.cash = 10_000;
    const snitchId = w.snitchIds[0];
    const snitchRes = buySnitchInfo(w, new Rng(11), player.id, snitchId, [r1.id]);
    expect(snitchRes.ok).toBe(true);
    expect(isRivalDoctrineRevealed(w, player.id, r1.id)).toBe(true);
    expect(rivalDoctrineDisplay(w, player.id, r1.id).label).toBe('Street Muscle & Rackets');
    expect(isRivalTemperamentRevealed(w, player.id, r1.id)).toBe(true);
    expect(rivalTemperamentDisplay(w, player.id, r1.id).label).toBe('Hot-Blooded Enforcer');

    // (b) Discovering >= 1 non-HQ centre-lot illicit building (`knowledge >= 3`) on `r2` reveals Doctrine (without spoiling Temperament yet)!
    const r2Block = w.blocks.find((blk) => {
      const lotId = blk.lotIds.find((lid) => w.lots[lid]?.index === CENTRE_LOT);
      const b = lotId != null ? w.buildings[w.lots[lotId].buildingId] : undefined;
      return b && b.cls === 'empty' && b.ownerGangId == null;
    })!;
    const r2CentreLotId = r2Block.lotIds.find((lid) => w.lots[lid]?.index === CENTRE_LOT)!;
    const r2Illicit = w.buildings[w.lots[r2CentreLotId].buildingId];
    r2Illicit.ownerGangId = r2.id;
    r2Illicit.typeId = 'moonshineStill';
    r2Illicit.cls = 'illegal';
    r2Illicit.state = 'trading';
    r2Illicit.knowledge[player.id] = 2; // < 3: still hidden!
    expect(isRivalDoctrineRevealed(w, player.id, r2.id)).toBe(false);

    r2Illicit.knowledge[player.id] = 3; // Explored!
    expect(isRivalDoctrineRevealed(w, player.id, r2.id)).toBe(true);
    expect(rivalDoctrineDisplay(w, player.id, r2.id).label).toBe('Bootlegging & Freight');
    expect(rivalTemperamentDisplay(w, player.id, r2.id).label).toBe('Unproven Reputation');

    // (c) Visually observing >= 2 contraband freight deliveries / hijack encounters involving `r3` unlocks `r3`'s Doctrine!
    expect(isRivalDoctrineRevealed(w, player.id, r3.id)).toBe(false);
    recordObservedRivalDelivery(w, player.id, r3.id);
    expect(isRivalDoctrineRevealed(w, player.id, r3.id)).toBe(false);
    recordObservedRivalDelivery(w, player.id, r3.id);
    expect(isRivalDoctrineRevealed(w, player.id, r3.id)).toBe(true);
    expect(rivalDoctrineDisplay(w, player.id, r3.id).label).toBe('High-Class Vice & Graft');
  });

  it('tracks underworldInfamy, trust, pushover submissiveness, and retaliatory deterrence across truces, ransoms, and ultimatums', () => {
    const sim = createCunningSim(7202, 10);
    const w = sim.world;
    const player = sim.playerGang;
    const [syndicateRival, enforcerRival, passiveRival] = Object.values(w.gangs).filter(
      (g) => !g.isPlayer && !g.eliminated,
    );
    syndicateRival.doctrine = 'syndicate';
    syndicateRival.personality = 'normal';
    enforcerRival.doctrine = 'enforcer';
    enforcerRival.personality = 'aggressive';
    passiveRival.doctrine = 'bootlegger';
    passiveRival.personality = 'passive';

    // 1. Peaceful truce completion builds bilateral trust and lowers future truce price!
    player.offered[enforcerRival.id] = 'war';
    enforcerRival.offered[player.id] = 'war';
    const baseQuote = quoteTruceTerms(w, player.id, enforcerRival.id);
    expect(baseQuote.accepted).toBe(true);

    establishTruce(w, player.id, enforcerRival.id, 120);
    w.minute += 180;
    pruneDiplomacyState(w);
    expect(hasActiveTruce(w, player.id, enforcerRival.id)).toBe(false);
    expect(enforcerRival.rivalMemory?.[player.id]?.trust).toBeGreaterThan(0);

    recordRansomHonoured(w, player.id, enforcerRival.id);
    player.offered[enforcerRival.id] = 'war';
    enforcerRival.offered[player.id] = 'war';
    const trustedQuote = quoteTruceTerms(w, player.id, enforcerRival.id);
    expect(trustedQuote.cost).toBeLessThan(baseQuote.cost);

    // 2. Breaking an active truce spikes public `underworldInfamy` across ALL gangs, marks `"Word-Breaker"`,
    //    triggers 2x+ treachery premium on tough bosses, and triggers outright refusal from cautious/syndicate bosses!
    establishTruce(w, player.id, syndicateRival.id, PAID_TRUCE_MINUTES);
    setDiplomacy(w, player.id, syndicateRival.id, 'war'); // Breaks active truce!
    expect(player.underworldInfamy).toBeGreaterThanOrEqual(45);
    expect(syndicateRival.rivalMemory?.[player.id]?.trust).toBeLessThanOrEqual(-50);
    // Word spreads to third-party gangs too!
    expect(passiveRival.rivalMemory?.[player.id]?.trust).toBeLessThan(0);

    // Cautious / Syndicate boss refuses a high-infamy word-breaker even on a fresh conflict!
    player.offered[passiveRival.id] = 'war';
    passiveRival.offered[player.id] = 'war';
    const refusedQuote = quoteTruceTerms(w, player.id, passiveRival.id);
    expect(refusedQuote.accepted).toBe(false);

    // Advance past the 3-day brokenTruce hard lock (or test `enforcerRival` before infamy hits 65):
    // Enforcer demands > 2x treachery premium from a truce-breaker!
    const treacheryQuote = quoteTruceTerms(w, player.id, enforcerRival.id);
    expect(treacheryQuote.accepted).toBe(true);
    expect(treacheryQuote.cost).toBeGreaterThanOrEqual(Math.round(baseQuote.cost * 1.9));

    // Ransom betrayal pushes infamy >= 65 -> even Enforcer refuses to bargain, and dossier shows `"Word-Breaker"`!
    recordRansomBetrayal(w, syndicateRival.id, player.id);
    recordRansomBetrayal(w, syndicateRival.id, enforcerRival.id);
    expect(syndicateRival.underworldInfamy).toBeGreaterThanOrEqual(65);
    expect(rivalTemperamentDisplay(w, player.id, syndicateRival.id).label).toBe('Word-Breaker');

    // 3. Ultimatum Pushover (`submissiveness`) vs. Retaliatory Deterrence (`deterrence`):
    enforcerRival.offered[player.id] = 'peace';
    player.offered[enforcerRival.id] = 'peace';
    const contestedBlk = w.blocks[0];
    expect(issueTurfUltimatum(w, enforcerRival.id, player.id, contestedBlk.id).ok).toBe(true);
    const ult1 = w.diplomacyOffers!.find(
      (o) => o.fromGangId === enforcerRival.id && o.toGangId === player.id && o.status === 'pending',
    )!;
    const firstDemand = ult1.cashDemand;
    player.cash = 12_000;
    expect(respondDiplomacyOffer(w, player.id, ult1.id, true).ok).toBe(true);
    expect(enforcerRival.rivalMemory?.[player.id]?.submissiveness).toBeGreaterThanOrEqual(25);

    // Expire truce & cooldown -> repeat ultimatum against a pushover demands steeper tribute!
    delete enforcerRival.truceUntil;
    delete player.truceUntil;
    delete enforcerRival.ultimatumCooldownUntil;
    expect(issueTurfUltimatum(w, enforcerRival.id, player.id, contestedBlk.id).ok).toBe(true);
    const ult2 = w.diplomacyOffers!.find(
      (o) => o.fromGangId === enforcerRival.id && o.toGangId === player.id && o.status === 'pending',
    )!;
    expect(ult2.cashDemand).toBeGreaterThan(firstDemand);

    // Refuse `ult2` and inflict attributed retaliatory damage -> `deterrence` spikes and `submissiveness` drops!
    const subBeforeRefusal = enforcerRival.rivalMemory![player.id].submissiveness;
    expect(respondDiplomacyOffer(w, player.id, ult2.id, false).ok).toBe(true);
    w.minute = 12 * 60; // Daylight outside Enforcer HQ for honest witness attribution
    const enfHq = ownedBuildings(w, enforcerRival.id).find((b) => b.isHQ)!;
    const enfHood = w.people[w.teams[enforcerRival.teamIds[0]].memberIds[0]];
    enfHood.buildingId = null;
    enfHood.pos = { ...w.lots[enfHq.lotId].center };
    const playerLt = w.people[w.teams[player.teamIds[0]].lieutenantId];
    killPerson(w, enfHood, 'gunned down in retaliation', player.id, playerLt.id);
    recordPremisesAttacked(w, enforcerRival.id, player.id, 20);

    expect(enforcerRival.rivalMemory![player.id].deterrence).toBeGreaterThanOrEqual(50);
    expect(enforcerRival.rivalMemory![player.id].submissiveness).toBeLessThan(subBeforeRefusal);
  });

  it('adapts tactically to truck hijacks, premises attacks & trauma, and forms anti-kingpin truces when one gang controls >50% of visible turf', () => {
    const sim = createCunningSim(7303, 10);
    const w = sim.world;
    const kingpin = sim.playerGang;
    const [aiA, aiB, aiC] = Object.values(w.gangs).filter((g) => !g.isPlayer && !g.eliminated);

    // 1. Tactical MO Adaptation on `aiA`:
    // Give `aiA` a trading warehouse + high-value `casino` so we verify depot policy, convoy patrol, and venue guarding!
    aiA.doctrine = 'bootlegger';
    aiA.personality = 'aggressive';
    clearCrewOrders(sim, aiA.id);
    const warehouseSite = allBuildings(w).find((b) => b.ownerGangId == null && b.cls !== 'illegal' && b.cls !== 'empty')!;
    warehouseSite.ownerGangId = aiA.id;
    warehouseSite.typeId = 'warehouse';
    warehouseSite.cls = 'industrial';
    warehouseSite.state = 'trading';
    warehouseSite.stock.liquor = 40;
    warehouseSite.freightPolicy = 'fast';

    const centreBlk = w.blocks.find((blk) => {
      const lid = blk.lotIds.find((id) => w.lots[id]?.index === CENTRE_LOT);
      return lid != null && w.buildings[w.lots[lid].buildingId]?.cls === 'empty';
    })!;
    const centreBld = w.buildings[w.lots[centreBlk.lotIds.find((id) => w.lots[id]?.index === CENTRE_LOT)!].buildingId];
    centreBld.ownerGangId = aiA.id;
    centreBld.typeId = 'casino';
    centreBld.cls = 'illegal';
    centreBld.state = 'trading';

    // Ensure `aiA` has 2 crews so both `guardBusiness` (casino) and `patrol` (convoy hub) can be dispatched!
    const aiATeam0 = w.teams[aiA.teamIds[0]];
    const candidateHoodId = aiA.poolIds[0] ?? aiATeam0.memberIds[0];
    if (aiA.teamIds.length < 2 && candidateHoodId != null) {
      promote(w, aiA.id, candidateHoodId);
    }
    recordTruckHijacked(w, aiA.id, aiB.id);
    recordPremisesAttacked(w, aiA.id, aiB.id, 20);
    recordBossTrauma(w, aiA.id, 8 * FULL_DAY_MINUTES);
    expect(isUnderTrauma(w, aiA)).toBe(true);

    manageFreight(w, aiA);
    expect(warehouseSite.freightPolicy).toBe('quiet');

    planIdleCrews(w, aiA, false, new Rng(55));
    const guardCasino = Object.values(w.orders).find(
      (o) =>
        o.gangId === aiA.id &&
        o.state !== 'cancelled' &&
        o.type === 'guardBusiness' &&
        o.targetBuildingIds.includes(centreBld.id),
    );
    const patrolHub = Object.values(w.orders).find(
      (o) =>
        o.gangId === aiA.id &&
        o.state !== 'cancelled' &&
        o.type === 'patrol' &&
        o.targetBlockIds.includes(warehouseSite.blockId),
    );
    expect(guardCasino).toBeDefined();
    expect(patrolHub).toBeDefined();

    // 2. Anti-Kingpin Underworld Balancing (>50% visible public storefronts):
    // Initially nobody is Kingpin.
    expect(evaluateVisibleKingpin(w, aiB.id)).toBeNull();

    // Give `kingpin` visible protection/ownership over 14 public storefronts known to `aiB` and `aiC` (>50% of known claims!).
    const publicShops = allBuildings(w)
      .filter((b) => b.state === 'trading' && b.cls === 'commercial' && b.ownerGangId == null)
      .slice(0, 14);
    for (const shop of publicShops) {
      shop.protection = { gangId: kingpin.id, weekly: 200, base: 200, refusing: false, grievance: 0 };
      shop.knowledge[aiB.id] = 3;
      shop.knowledge[aiC.id] = 3;
    }

    expect(evaluateVisibleKingpin(w, aiB.id)).toBe(kingpin.id);
    expect(evaluateVisibleKingpin(w, aiC.id)).toBe(kingpin.id);

    // Put `aiB` and `aiC` at war with each other -> `quoteTruceTerms` gives coalition discount and `planGang` settles bilateral truce!
    aiB.offered[aiC.id] = 'war';
    aiB.known[aiC.id] = 'war';
    aiC.offered[aiB.id] = 'war';
    aiC.known[aiB.id] = 'war';

    const coalitionQuote = quoteTruceTerms(w, aiB.id, aiC.id);
    expect(coalitionQuote.accepted).toBe(true);
    expect(coalitionQuote.cost).toBeLessThanOrEqual(900);

    planGang(w, new Rng(88), aiB);
    expect(hasActiveTruce(w, aiB.id, aiC.id)).toBe(true);
  });

  it('produces seeded Venture-1 variety, enforces Venture-1 front cap & market adaptation, and survives Sim.fromSave + elimination cleanup', () => {
    const sim = createCunningSim(7404, 12);
    const w = sim.world;
    const [boot, synd, enf] = Object.values(w.gangs).filter((g) => !g.isPlayer && !g.eliminated);
    boot.doctrine = 'bootlegger';
    synd.doctrine = 'syndicate';
    enf.doctrine = 'enforcer';

    // Scout nearby blocks honestly for all three gangs.
    for (const g of [boot, synd, enf]) {
      clearCrewOrders(sim, g.id);
      g.cash = 14_500;
      delete g.activeVenture;
      const hq = ownedBuildings(w, g.id).find((b) => b.isHQ)!;
      const hqBlk = w.blocks[hq.blockId];
      for (const blk of w.blocks) {
        if (Math.abs(blk.gx - hqBlk.gx) + Math.abs(blk.gy - hqBlk.gy) <= 3) {
          for (const b of buildingsOfBlock(w, blk)) {
            if (b.cls !== 'illegal') b.knowledge[g.id] = Math.max(b.knowledge[g.id] ?? 0, 3);
          }
        }
      }
    }

    // 1. Seeded Opening Variety across different deterministic RNG seeds:
    const syndOpenings = new Set<string>();
    const enfOpenings = new Set<string>();
    const bootOpenings = new Set<string>();
    for (let s = 1; s <= 30; s++) {
      const sv = selectDoctrineVenture(w, synd, new Rng(s * 17));
      if (sv) syndOpenings.add(sv.targetTypeId);
      const ev = selectDoctrineVenture(w, enf, new Rng(s * 31));
      if (ev) enfOpenings.add(ev.targetTypeId);
      const bv = selectDoctrineVenture(w, boot, new Rng(s * 43));
      if (bv) bootOpenings.add(bv.targetTypeId);
    }
    expect(syndOpenings.size).toBeGreaterThanOrEqual(2);
    expect(enfOpenings.size).toBeGreaterThanOrEqual(2);
    expect(bootOpenings.size).toBeGreaterThanOrEqual(2);

    // 2. Honest Market Adaptation: discovering rival liquor producers + observed trucks sets `saturatedRivalLiquorSupply`!
    recordObservedRivalDelivery(w, boot.id, synd.id);
    recordObservedRivalDelivery(w, boot.id, enf.id);
    const market = evaluateHonestCityMarket(w, boot);
    expect(market.observedRivalTruckGangs).toBe(2);
    expect(market.saturatedRivalLiquorSupply).toBe(true);

    // 3. Step 2B.1 Venture-1 Hard Front Cap: when owning a non-HQ trading front with a vacant `emptyLand` centre lot,
    //    `selectDoctrineVenture` NEVER picks `acquireFront` (`F:3`), locking onto `acquireCentreLot` / `setupIllicit`!
    const freeFront = allBuildings(w).find((b) => {
      if (b.ownerGangId != null || b.cls !== 'commercial' || b.state !== 'trading' || w.lots[b.lotId].index === CENTRE_LOT) {
        return false;
      }
      const cLot = w.blocks[b.blockId].lotIds.find((lid) => w.lots[lid]?.index === CENTRE_LOT);
      const cBld = cLot != null ? w.buildings[w.lots[cLot].buildingId] : undefined;
      return !!cBld && cBld.cls === 'empty' && cBld.ownerGangId == null;
    })!;
    freeFront.ownerGangId = synd.id;
    freeFront.knowledge[synd.id] = 4;
    for (let s = 1; s <= 10; s++) {
      const lockedPlan = selectDoctrineVenture(w, synd, new Rng(s * 97));
      expect(lockedPlan).not.toBeNull();
      expect(lockedPlan!.stage).not.toBe('acquireFront');
      expect(lockedPlan!.frontBuildingId).toBe(freeFront.id);
    }

    // 4. Populate `rivalMemory`, `underworldInfamy`, and `tacticalMo`, validate schema, round-trip `Sim.fromSave`,
    //    step Sunday weekly decay, and verify `releaseGangHoldings` cleans up all gang ID references!
    synd.underworldInfamy = 48;
    recordTruckHijacked(w, boot.id, synd.id);
    recordPremisesAttacked(w, enf.id, synd.id, 18);

    w.rngState = sim.rng.state;
    const snap = structuredClone(w);
    expect(() => validateSaveWorld(snap)).not.toThrow();
    const restored = Sim.fromSave(snap);
    expect(restored.world.gangs[synd.id].underworldInfamy).toBe(48);
    expect(restored.world.gangs[boot.id].tacticalMo?.lastHijackerGangId).toBe(synd.id);

    // Eliminate `synd` via `releaseGangHoldings` -> zero orphan `synd.id` references remain in `rivalMemory` or `tacticalMo`!
    releaseGangHoldings(restored.world, synd.id);
    expect(restored.world.gangs[boot.id].rivalMemory?.[synd.id]).toBeUndefined();
    expect(restored.world.gangs[enf.id].rivalMemory?.[synd.id]).toBeUndefined();
    expect(restored.world.gangs[boot.id].tacticalMo?.lastHijackerGangId).toBeUndefined();
    expect(() => validateSaveWorld(structuredClone(restored.world))).not.toThrow();
  });
});
