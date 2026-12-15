import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { useGame } from '../src/app/store';
import { defaultGameOptions } from '../src/app/newGame';
import { issueOrder } from '../src/sim/api';
import { tickOrders } from '../src/sim/execution';
import { Sim } from '../src/sim/sim';
import { allBuildings } from '../src/sim/world';
import { JobCardPanel } from '../src/ui/JobCardPanel';
import { Organizer } from '../src/ui/organizer/Organizer';

const initialStore = { ...useGame.getState() };

function renderLiveMarkup(element: ReturnType<typeof createElement>): string {
  Object.assign(useGame.getInitialState(), useGame.getState());
  return renderToStaticMarkup(element).replaceAll('&#x27;', "'");
}

afterEach(() => {
  Object.assign(useGame.getInitialState(), initialStore);
  useGame.setState(initialStore, true);
});

describe('live Organizer', () => {
  it('opens and closes independently of the working-week clock', () => {
    useGame.getState().startGame({ ...defaultGameOptions(), seed: 404, citySize: 10 });
    const state = useGame.getState();
    state.sim!.launchWeek();

    expect(state.sim!.world.phase).toBe('week');
    expect(state.organizerOpen).toBe(false);
    state.setOrganizerOpen(true);
    expect(useGame.getState().organizerOpen).toBe(true);
    expect(useGame.getState().sim!.world.phase).toBe('week');
    state.setOrganizerOpen(false);
    expect(useGame.getState().organizerOpen).toBe(false);
  });

  it('dispatches an order added while the week is already running', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 404, citySize: 10 });
    const w = sim.world, gang = sim.playerGang, team = w.teams[gang.teamIds[0]];
    sim.launchWeek();

    const result = issueOrder(w, gang.id, { teamId: team.id, type: 'goTo', pos: w.blocks[0].center });
    expect(result.ok).toBe(true);
    const order = w.orders[team.orderIds.at(-1)!];
    expect(order.state).toBe('queued');

    tickOrders(w, sim.rng, 1);
    expect(order.state).toBe('travelling');
    expect(order.assignedIds).not.toHaveLength(0);
  });

  it('replaces turn-based workweek percentage gauges with live RTS crew readiness and active order status', () => {
    useGame.getState().startGame({ ...defaultGameOptions(), seed: 409, citySize: 10, startHoods: 5 });
    const state = useGame.getState();
    const sim = state.sim!;
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]!]!;
    w.orders = {};
    for (const t of Object.values(w.teams)) {
      t.orderIds = [];
      t.timeUsed = 0;
    }

    state.setOrganizerOpen(true);
    state.setTab('lieutenants');

    const idleHtml = renderLiveMarkup(createElement(Organizer, { live: true }));
    expect(idleHtml).not.toContain('week assigned');
    expect(idleHtml).not.toContain('crew time assigned');
    expect(idleHtml).not.toContain('mini-dial');
    expect(idleHtml).not.toContain('class="dial"');
    expect(idleHtml).toContain('lt-status-dot is-idle');
    expect(idleHtml).toContain('READY');
    expect(idleHtml).toContain('Idle ·');
    expect(idleHtml).toContain('No active orders');
    expect(idleHtml).toContain('crew available');

    // Open a JobCard for an Extort target -> shows `Available now:` and `Est. time: ~` without `% of the week`
    const shop = allBuildings(w).find(
      (b) => b.cls === 'commercial' && b.ownerGangId == null && b.state === 'trading',
    )!;
    shop.protection = null;
    useGame.getState().beginOrder('extort', team.id);
    useGame.getState().updateJobCard({ buildingIds: [shop.id] });

    const jobCardHtml = renderLiveMarkup(createElement(JobCardPanel));
    expect(jobCardHtml).not.toContain('of the week');
    expect(jobCardHtml).toContain('Available now:');
    expect(jobCardHtml).toContain('Est. time: ~');

    // Issue the order and verify active order status replaces percentage readouts
    useGame.getState().cancelJobCard();
    expect(issueOrder(w, gang.id, { teamId: team.id, type: 'extort', buildingIds: [shop.id] }).ok).toBe(true);
    tickOrders(w, sim.rng, 1);

    const activeHtml = renderLiveMarkup(createElement(Organizer, { live: true }));
    expect(activeHtml).not.toContain('week assigned');
    expect(activeHtml).not.toContain('crew time assigned');
    expect(activeHtml).toContain('lt-status-dot is-active');
    expect(activeHtml).toContain('Active: Extort');
    expect(activeHtml).toContain('1 active/queued order');
  });
});
