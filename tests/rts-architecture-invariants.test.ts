import { afterEach, describe, expect, it } from 'vitest';
import { defaultGameOptions, newCampaignOptions } from '../src/app/newGame';
import { applyScenario, SCENARIOS } from '../src/app/scenarios';
import { useGame } from '../src/app/store';
import { applyTutorial, captureTutorialProgress, TUTORIALS } from '../src/app/tutorials';
import { hireRecruit, issueOrder } from '../src/sim/api';
import { FULL_DAY_MINUTES, FULL_WEEK_MINUTES } from '../src/sim/calendar';
import { DAY_START_HOUR, MINUTES_PER_DAY } from '../src/sim/constants';
import { isValidAreaTarget } from '../src/sim/execution';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { reservedAudit } from '../src/sim/specialistJobs';
import { allBuildings, dist } from '../src/sim/world';

afterEach(() => {
  useGame.getState().endAttract();
  useGame.setState({ screen: 'menu', sim: null, attract: false });
});

describe('RTS architecture invariants', () => {
  it('enforces continuousTime: true across New Game, every Scenario, every Tutorial, and Attract Mode', () => {
    expect(newCampaignOptions().continuousTime).toBe(true);

    for (const scenario of SCENARIOS) {
      const opts = applyScenario(defaultGameOptions(), scenario);
      expect(opts.continuousTime, `scenario ${scenario.id}`).toBe(true);
    }

    for (const tutorial of TUTORIALS) {
      const opts = applyTutorial(defaultGameOptions(), tutorial);
      expect(opts.continuousTime, `tutorial ${tutorial.id}`).toBe(true);
    }

    useGame.setState({ screen: 'menu', sim: null, attract: false });
    useGame.getState().startAttract();
    const attractSim = useGame.getState().sim!;
    expect(attractSim.world.options.continuousTime).toBe(true);
    expect(attractSim.world.phase).toBe('week');
  });

  it('migrates a legacy classic save (continuousTime: false) and legacy auditTargets cleanly on Sim.fromSave', () => {
    const legacy = new Sim({ ...defaultGameOptions(), continuousTime: false, seed: 404, citySize: 10, startMoney: 100_000 });
    const w = legacy.world, gang = legacy.playerGang;
    const accountant = Object.values(w.people).find(p => p.role === 'accountant' && p.gangId == null)!;
    expect(hireRecruit(w, gang.id, accountant.id, 'pool').ok).toBe(true);

    legacy.launchWeek();
    // Day 2 (Tuesday), 2 hours into the classic 8am–4pm working day -> Tuesday 10:00 (minute 2040).
    w.minute = MINUTES_PER_DAY + 120;
    const ltId = w.teams[gang.teamIds[0]].lieutenantId;
    w.auditTargets[gang.id] = ltId;

    const illegal = allBuildings(w).find(b => b.ownerGangId === gang.id && !b.isHQ)!;
    illegal.discovered = true;

    const snapshot = JSON.parse(JSON.stringify(w));
    expect(snapshot.options.continuousTime).toBe(false);

    const restored = Sim.fromSave(snapshot);
    expect(restored.world.options.continuousTime).toBe(true);
    expect(restored.world.minute).toBe(FULL_DAY_MINUTES + DAY_START_HOUR * 60 + 120);
    expect(restored.world.minute).toBeLessThan(FULL_WEEK_MINUTES);
    expect(restored.world.auditTargets).toEqual({});
    expect(reservedAudit(restored.world, gang.id)?.targetPersonId).toBe(ltId);
    expect(() => validateSaveWorld(JSON.parse(JSON.stringify(restored.world)))).not.toThrow();
  });

  it('completes Tutorial 1 inside live RTS Week 1 without waiting for phase === planning or week > 1', () => {
    const lesson = TUTORIALS[0];
    useGame.getState().startGame(applyTutorial(defaultGameOptions(), lesson));
    const sim = useGame.getState().sim!;
    const w = sim.world, gang = sim.playerGang;
    expect(w.options.continuousTime).toBe(true);

    // Launch immediately into live RTS street play and open the Book pages in live mode.
    sim.launchWeek();
    expect(w.phase).toBe('week');

    useGame.getState().recordTutorialVisit('lieutenantsViewed');
    // Reports should not latch before an order has actually been executed in Week 1.
    useGame.getState().recordTutorialVisit('reportsViewed');
    expect(w.tutorialActions?.lieutenantsViewed).toBe(true);
    expect(w.tutorialActions?.reportsViewed).toBeUndefined();

    const bossPos = w.people[gang.bossId].pos;
    const nearbySite = [...allBuildings(w)]
      .filter(b => isValidAreaTarget(w, gang.id, 'extort', b))
      .sort((a, b) => dist(w.lots[a.lotId].center, bossPos) - dist(w.lots[b.lotId].center, bossPos))[0]!;
    expect(issueOrder(w, gang.id, { teamId: gang.teamIds[0], type: 'extort', blockIds: [nearbySite.blockId] }).ok).toBe(true);
    const orderId = w.teams[gang.teamIds[0]].orderIds.at(-1)!;

    let guard = 0;
    while (!['done', 'failed'].includes(w.orders[orderId]?.state ?? '') && guard++ < 600) {
      sim.advance(1, 1);
      captureTutorialProgress(w);
    }
    expect(['done', 'failed']).toContain(w.orders[orderId]?.state);
    expect(w.week).toBe(1);
    expect(w.phase).toBe('week');

    useGame.getState().recordTutorialVisit('reportsViewed');
    const completed = captureTutorialProgress(w);
    expect(completed.slice().sort()).toEqual([0, 1, 2, 3, 4]);
  });

  it('keeps Attract Mode running continuously across live AI intervals without stalling on planning', () => {
    useGame.setState({ screen: 'menu', sim: null, attract: false });
    useGame.getState().startAttract();
    const sim = useGame.getState().sim!;
    expect(sim.autopilot).toBe(true);
    expect(sim.world.options.continuousTime).toBe(true);

    // Clear initial orders and verify live autopilot re-dispatches the demo gang on the next AI interval.
    sim.world.orders = {};
    for (const teamId of sim.playerGang.teamIds) sim.world.teams[teamId].orderIds = [];
    for (let i = 0; i < 35; i++) sim.advance(1, 1);

    const liveOrders = Object.values(sim.world.orders).filter(o => o.gangId === sim.playerGang.id);
    expect(liveOrders.length).toBeGreaterThan(0);
    expect(sim.world.phase).toBe('week');
  });
});
