import { afterEach, describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import {
  LIVE_ALERT_CYCLE_WINDOW_MS,
  LIVE_ALERT_MAX_VISIBLE,
  liveSpatialAlerts,
  resolveAlertTarget,
  useGame,
} from '../src/app/store';
import { VIEW_ZOOM } from '../src/render/viewModes';
import { addMessage } from '../src/sim/events';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { allBuildings } from '../src/sim/world';

afterEach(() => {
  useGame.setState({ screen: 'menu', sim: null, attract: false });
});

describe('Live Event Alerts & [Space] jump-to-incident', () => {
  it('surfaces spatial alerts across incident types, caps HUD stack to 3, and jumps/cycles camera on Space', () => {
    useGame.getState().startGame({ ...defaultGameOptions(), seed: 515, citySize: 10 });
    const sim = useGame.getState().sim!;
    const w = sim.world;
    const gang = sim.playerGang;

    const sites = allBuildings(w).filter((b) => b.ownerGangId === gang.id);
    const site = sites[0]!;
    const siteCenter = w.lots[site.lotId].center;
    const block = w.blocks[3]!;
    const lieutenant = w.people[w.teams[gang.teamIds[0]].lieutenantId]!;

    // Push critical alerts covering coordinates, buildingId, blockId, and personId resolution.
    const a1 = addMessage(w, 'combat', 'Your hoods are in a gunfight!', { x: 240, y: 310 }, lieutenant.id, 'gunshot', null, 'gunfight');
    const a2 = addMessage(w, 'combat', 'Premise raided by rivals!', null, null, undefined, site.id, 'buildingAttack');
    const a3 = addMessage(w, 'failed', 'A freight truck was hijacked.', null, null, undefined, null, 'hijack', block.id);
    const a4 = addMessage(w, 'waiting', 'Accountant caught manager skimming $450.', null, lieutenant.id, undefined, null, 'skimming');

    expect(resolveAlertTarget(w, a1)).toMatchObject({ x: 240, y: 310 });
    expect(resolveAlertTarget(w, a2)).toMatchObject({ x: siteCenter.x, y: siteCenter.y, buildingId: site.id });
    expect(resolveAlertTarget(w, a3)).toMatchObject({ x: block.center.x, y: block.center.y });
    expect(resolveAlertTarget(w, a4)).toMatchObject({ x: lieutenant.pos.x, y: lieutenant.pos.y, personId: lieutenant.id });

    const allAlerts = liveSpatialAlerts(w, useGame.getState().dismissedAlertIds);
    expect(allAlerts.slice(0, 4).map((m) => m.id)).toEqual([a4.id, a3.id, a2.id, a1.id]);
    expect(allAlerts.slice(0, LIVE_ALERT_MAX_VISIBLE)).toHaveLength(3);

    // Open Organizer + Business Overview + 2D Plan, then trigger Space jump-to-incident.
    useGame.setState({
      organizerOpen: true,
      businessOverviewOpen: true,
      weekPlanOpen: true,
      planningView: 'plan',
      cameraRequest: null,
    });

    expect(useGame.getState().jumpToLatestAlert(10_000)).toBe(true);
    let state = useGame.getState();
    expect(state.organizerOpen).toBe(false);
    expect(state.businessOverviewOpen).toBe(false);
    expect(state.weekPlanOpen).toBe(false);
    expect(state.planningView).toBe('city');
    expect(state.cameraRequest).toEqual({
      x: lieutenant.pos.x,
      y: lieutenant.pos.y,
      zoom: VIEW_ZOOM.street,
    });

    // Pressing Space again within the cycle window steps reverse-chronologically to a3, then a2.
    expect(useGame.getState().jumpToLatestAlert(10_000 + 1_200)).toBe(true);
    expect(useGame.getState().cameraRequest).toEqual({
      x: block.center.x,
      y: block.center.y,
      zoom: VIEW_ZOOM.street,
    });

    expect(useGame.getState().jumpToLatestAlert(10_000 + 2_400)).toBe(true);
    expect(useGame.getState().cameraRequest).toEqual({
      x: siteCenter.x,
      y: siteCenter.y,
      zoom: VIEW_ZOOM.street,
    });

    // Waiting past the cycle window resets to the most recent active alert (unless dismissed).
    useGame.getState().dismissAlert(a4.id);
    expect(useGame.getState().jumpToLatestAlert(10_000 + 2_400 + LIVE_ALERT_CYCLE_WINDOW_MS + 500)).toBe(true);
    expect(useGame.getState().cameraRequest).toEqual({
      x: block.center.x,
      y: block.center.y,
      zoom: VIEW_ZOOM.street,
    });

    expect(() => validateSaveWorld(JSON.parse(JSON.stringify(w)))).not.toThrow();
  });
});
