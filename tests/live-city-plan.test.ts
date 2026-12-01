import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { RECRUIT_VENUE_ZOOM, useGame } from '../src/app/store';
import { VIEW_ZOOM } from '../src/render/viewModes';
import { CELL } from '../src/sim/constants';
import { siteBuilding } from '../src/sim/premises';
import { computePlanCameraView } from '../src/ui/Blueprint';
import { handleMapHit } from '../src/ui/mapClick';

function liveCity() {
  useGame.getState().startGame({ ...defaultGameOptions(), seed: 404, citySize: 10 });
  const sim = useGame.getState().sim!;
  sim.launchWeek();
  return sim;
}

describe('live overhead City Plan', () => {
  it('accepts a live move order from the overhead map without closing it', () => {
    const sim = liveCity();
    const actorId = sim.world.teams[sim.playerGang.teamIds[0]].lieutenantId;
    const destination = sim.world.blocks[0].center;
    const state = useGame.getState();
    state.setWeekPlanOpen(true);
    state.setPickMode({ kind: 'streetOrder', orderType: 'goTo', personIds: [actorId] });

    handleMapHit({ blockId: 0, buildingId: null, personId: null, point: destination }, { fromPlan: true });

    expect(sim.world.people[actorId].streetOrder?.pos).toEqual(destination);
    expect(useGame.getState().weekPlanOpen).toBe(true);
    expect(useGame.getState().pickMode).toBeNull();
  });

  it('switches to Rooftop to refine a planned point order', () => {
    const sim = liveCity();
    const destination = sim.world.blocks[0].center;
    const state = useGame.getState();
    state.setWeekPlanOpen(true);
    state.beginOrder('goTo', sim.playerGang.teamIds[0]);

    handleMapHit({ blockId: 0, buildingId: null, personId: null, point: destination }, { fromPlan: true });

    expect(useGame.getState().jobCard?.pos).toEqual(destination);
    expect(useGame.getState().weekPlanOpen).toBe(false);
    expect(useGame.getState().cameraRequest).toEqual({ ...destination, zoom: VIEW_ZOOM.roof });
  });

  it('sends a selected crew into an owned building from the overhead map', () => {
    const sim = liveCity(), w = sim.world;
    const crew = w.teams[sim.playerGang.teamIds[0]];
    const ids = [crew.lieutenantId, ...crew.memberIds];
    const site = Object.values(w.buildings).find(b => b.isHQ && b.ownerGangId === sim.playerGang.id)!;
    const state = useGame.getState();
    state.setWeekPlanOpen(true);
    state.setPickMode({ kind: 'streetOrder', orderType: 'enterBuilding', personIds: ids });
    handleMapHit({ blockId: site.blockId, buildingId: site.id, personId: null, point: w.lots[site.lotId].center }, { fromPlan: true });
    for (const id of ids) expect(w.people[id].streetOrder).toMatchObject({ type: 'enterBuilding', buildingId: site.id });
    expect(useGame.getState().weekPlanOpen).toBe(true);
    expect(useGame.getState().pickMode).toBeNull();
  });

  it('opens the 2D City Plan for crew and specialist orders when the Organizer is open, and preserves the 3D city view when closed', () => {
    const sim = liveCity();
    const teamId = sim.playerGang.teamIds[0];

    useGame.setState({ organizerOpen: true, planningView: 'city', weekPlanOpen: false });
    useGame.getState().beginOrder('extort', teamId);
    expect(useGame.getState().planningView).toBe('plan');
    expect(useGame.getState().weekPlanOpen).toBe(true);

    useGame.getState().cancelJobCard();
    useGame.setState({ organizerOpen: true, planningView: 'city', weekPlanOpen: false });
    useGame.getState().beginSpecialistOrder('employPolice');
    expect(useGame.getState().planningView).toBe('plan');
    expect(useGame.getState().weekPlanOpen).toBe(true);

    useGame.getState().cancelSpecialistCard();
    useGame.setState({ organizerOpen: false, planningView: 'city', weekPlanOpen: false });
    useGame.getState().beginOrder('extort', teamId);
    expect(useGame.getState().planningView).toBe('city');
    expect(useGame.getState().weekPlanOpen).toBe(false);

    useGame.getState().cancelJobCard();
    useGame.getState().beginSpecialistOrder('employPolice');
    expect(useGame.getState().planningView).toBe('city');
    expect(useGame.getState().weekPlanOpen).toBe(false);
  });

  it('focuses a recruit venue in the 2D City Plan while keeping Recruits open and leaving simulation RNG untouched', () => {
    const sim = liveCity();
    const w = sim.world;
    const recruit = Object.values(w.people).find(
      (p) => p.status !== 'dead' && p.gangId === null && p.role === 'hood' && p.buildingId != null && w.buildings[p.buildingId],
    )!;
    expect(recruit).toBeDefined();
    if (!sim.playerGang.recruitIds.includes(recruit.id)) {
      sim.playerGang.recruitIds.push(recruit.id);
    }
    const rngBefore = w.rngState;
    const venue = siteBuilding(w, w.buildings[recruit.buildingId!]);
    const lotCenter = w.lots[venue.lotId].center;

    useGame.setState({
      organizerOpen: true,
      organizerCollapsed: true,
      planningView: 'city',
      weekPlanOpen: false,
      sheet: { kind: 'recruits' },
      selectedBuildingId: null,
    });

    useGame.getState().focusRecruit(recruit.id);

    const after = useGame.getState();
    expect(after.organizerOpen).toBe(true);
    expect(after.organizerCollapsed).toBe(false);
    expect(after.planningView).toBe('plan');
    expect(after.weekPlanOpen).toBe(true);
    expect(after.sheet).toEqual({ kind: 'recruits' });
    expect(after.selectedBuildingId).toBe(venue.id);
    expect(after.selectedPersonId).toBe(recruit.id);
    expect(after.cameraRequest).toEqual({
      x: lotCenter.x,
      y: lotCenter.y,
      zoom: RECRUIT_VENUE_ZOOM,
    });

    const area = { x: 0, y: 0, w: 640, h: 480 };
    const zoomedView = computePlanCameraView(w, area, 1, after.cameraRequest!);
    expect(zoomedView.zoom).toBeGreaterThanOrEqual(RECRUIT_VENUE_ZOOM);
    // Target lot projects cleanly onto the centre of the 2D City Plan viewport.
    const cityW = w.gridW * CELL;
    const cityH = w.gridH * CELL;
    const scale = Math.min(area.w / cityW, area.h / cityH) * zoomedView.zoom;
    const ox = area.x + (area.w - cityW * scale) / 2 + zoomedView.panX;
    const oy = area.y + (area.h - cityH * scale) / 2 + zoomedView.panY;
    expect(ox + lotCenter.x * scale).toBeCloseTo(area.x + area.w / 2, 4);
    expect(oy + lotCenter.y * scale).toBeCloseTo(area.y + area.h / 2, 4);
    expect(w.rngState).toBe(rngBefore);
  });
});
