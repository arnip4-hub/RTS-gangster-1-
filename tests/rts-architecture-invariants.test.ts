import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultGameOptions, newCampaignOptions } from '../src/app/newGame';
import { applyScenario, SCENARIOS } from '../src/app/scenarios';
import { useGame } from '../src/app/store';
import { applyTutorial, captureTutorialProgress, TUTORIALS } from '../src/app/tutorials';
import { readVisualStyle } from '../src/render/visualStyle';
import { hireRecruit, issueOrder } from '../src/sim/api';
import { FULL_DAY_MINUTES, FULL_WEEK_MINUTES, weekDuration } from '../src/sim/calendar';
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

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

describe('RTS architecture invariants', () => {
  it('enforces continuousTime: true and 10,080 min/week across defaultGameOptions, New Game, Scenarios, Tutorials, and Attract Mode', () => {
    expect(defaultGameOptions().continuousTime).toBe(true);
    expect(weekDuration(new Sim(defaultGameOptions()).world)).toBe(10080);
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

  it('keeps zero options.continuousTime branches in src/sim/ outside legacy save migration', () => {
    const simRoot = path.resolve(process.cwd(), 'src/sim');
    const violations: string[] = [];
    for (const file of walkTsFiles(simRoot)) {
      const rel = path.relative(simRoot, file).replace(/\\/g, '/');
      if (rel === 'types.ts') continue;
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((line, idx) => {
        const stripped = line.replace(/\/\/.*$/, '');
        if (!stripped.includes('options.continuousTime')) return;
        // Allowed exclusively in Sim.restoreValidated / migrateLegacyClassicSave in src/sim/sim.ts
        if (rel === 'sim.ts' && (stripped.includes('migrateLegacyClassicSave') || stripped.includes('state.options.continuousTime'))) return;
        violations.push(`${rel}:${idx + 1}: ${line.trim()}`);
      });
    }
    expect(violations).toEqual([]);
  });

  it('migrates a legacy classic save (continuousTime: false) and legacy auditTargets cleanly on Sim.fromSave', () => {
    const base = new Sim({ ...defaultGameOptions(), seed: 404, citySize: 10, startMoney: 100_000 });
    const w = base.world, gang = base.playerGang;
    const accountant = Object.values(w.people).find(p => p.role === 'accountant' && p.gangId == null)!;
    expect(hireRecruit(w, gang.id, accountant.id, 'pool').ok).toBe(true);

    base.launchWeek();
    // Construct an authentic pre-consolidation classic snapshot: Day 2 (Tuesday), 2 hours into 8am–4pm -> Tuesday 10:00 (minute 2040).
    const snapshot = JSON.parse(JSON.stringify(w));
    snapshot.options.continuousTime = false;
    snapshot.minute = MINUTES_PER_DAY + 120;
    const ltId = w.teams[gang.teamIds[0]].lieutenantId;
    snapshot.auditTargets[gang.id] = ltId;

    const illegal =
      allBuildings(w).find(b => b.ownerGangId === gang.id && !b.isHQ) ??
      allBuildings(w).find(b => b.ownerGangId === gang.id)!;
    snapshot.buildings[illegal.id].discovered = true;
    const agentId = w.fbiIds[0];
    snapshot.people[agentId].fbiAssignment = {
      buildingId: illegal.id, kind: 'search', assignedWeek: w.week, phase: 'working', searchPoint: 0, workLeft: 5,
    };

    expect(snapshot.options.continuousTime).toBe(false);

    const restored = Sim.fromSave(snapshot);
    expect(restored.world.options.continuousTime).toBe(true);
    expect(restored.world.minute).toBe(FULL_DAY_MINUTES + DAY_START_HOUR * 60 + 120);
    expect(restored.world.minute).toBeLessThan(FULL_WEEK_MINUTES);
    expect(restored.world.auditTargets).toEqual({});
    expect(restored.world.people[agentId].fbiAssignment).toBeUndefined();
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

  it('launches startGame directly into live 3D street play (Hit the Streets) without opening the Book', () => {
    useGame.getState().startGame(newCampaignOptions());
    const state = useGame.getState();
    expect(state.screen).toBe('game');
    expect(state.sim).not.toBeNull();
    expect(state.sim!.world.phase).toBe('week');
    expect(state.organizerOpen).toBe(false);
    expect(state.businessOverviewOpen).toBe(false);
    expect(state.weekPlanOpen).toBe(false);
    expect(state.planningView).toBe('city');
    expect(state.cameraRequest).not.toBeNull();
  });

  it('keeps api.ts and execution.ts as thin barrels (< 150 lines) and scene.ts modularized (< 2,000 lines)', () => {
    const root = process.cwd();
    const countLines = (relPath: string) =>
      fs.readFileSync(path.resolve(root, relPath), 'utf8').split(/\r?\n/).length;

    expect(countLines('src/sim/api.ts')).toBeLessThan(150);
    expect(countLines('src/sim/execution.ts')).toBeLessThan(150);
    expect(countLines('src/sim/execution/orderTick.ts')).toBeLessThan(1200);
    expect(countLines('src/render/scene.ts')).toBeLessThan(2000);
    expect(countLines('src/styles.css')).toBeLessThan(50);
  });

  it('keeps src/sim completely decoupled from render, ui, app, and audio presentation layers', () => {
    const root = process.cwd();
    const simRoot = path.resolve(root, 'src/sim');
    const forbidden = new Set(['render', 'ui', 'app', 'audio']);
    const violations: string[] = [];
    for (const file of walkTsFiles(simRoot)) {
      const text = fs.readFileSync(file, 'utf8');
      const re = /from\s+['"](\.[^'"]+)['"]/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        const resolved = path.resolve(path.dirname(file), m[1]);
        const rel = path.relative(path.resolve(root, 'src'), resolved).replace(/\\/g, '/');
        const targetLayer = rel.split('/')[0];
        if (forbidden.has(targetLayer)) {
          violations.push(`${path.relative(root, file).replace(/\\/g, '/')} -> src/${rel}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('resolves VisualStyle solely to illustrated3d and keeps zero dead 2D billboard imports in scene modules', () => {
    expect(readVisualStyle()).toBe('illustrated3d');

    const root = process.cwd();
    const sceneFiles = [
      path.resolve(root, 'src/render/scene.ts'),
      ...walkTsFiles(path.resolve(root, 'src/render/scene')),
    ];
    const deadBillboardModules = [
      'illustratedPeople',
      'vehicleSpriteLayer',
      'layeredPilotPeople',
      'illustratedCharacterRenderer',
      'illustratedCharacterSpec',
    ];
    const violations: string[] = [];
    for (const file of sceneFiles) {
      const text = fs.readFileSync(file, 'utf8');
      for (const dead of deadBillboardModules) {
        if (text.includes(dead)) {
          violations.push(`${path.relative(root, file).replace(/\\/g, '/')}: references ${dead}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
