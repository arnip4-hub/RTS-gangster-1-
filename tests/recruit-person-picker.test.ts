import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { useGame } from '../src/app/store';
import { issueOrder } from '../src/sim/api';
import { peopleList } from '../src/sim/entityLists';
import { typeOf } from '../src/sim/world';
import { handleMapHit } from '../src/ui/mapClick';

describe('Recruit order person ticking & venue dispatch', () => {
  it('lets the player tick an accountant, lawyer, or hood by person and adds their venue directly to the Recruit order', () => {
    useGame.getState().startGame({ ...defaultGameOptions(), seed: 404, citySize: 12 });
    const sim = useGame.getState().sim!;
    const w = sim.world;
    const gang = sim.playerGang;
    const teamId = gang.teamIds[0];

    // Begin a Recruit job card (starts on 'hood' by default, with any pre-allocated blocks cleared).
    useGame.getState().beginOrder('recruit', teamId);
    useGame.getState().updateJobCard({ blockIds: [], buildingIds: [] });

    const accountant = peopleList(w).find(
      (p) =>
        p.gangId == null &&
        p.status === 'active' &&
        p.role === 'accountant' &&
        p.buildingId != null &&
        typeOf(w.buildings[p.buildingId])?.recruit === 'accountant',
    )!;
    expect(accountant).toBeDefined();
    const accVenueId = accountant.buildingId!;

    // Clicking/ticking the person (with `buildingId: null`, just like a person hit) auto-switches `recruitKind`
    // to 'accountant' and selects their Accountancy Firm / Finance Company on the Recruit job card!
    handleMapHit({
      personId: accountant.id,
      buildingId: null,
      blockId: null,
      point: { ...accountant.pos },
    });

    const afterTick = useGame.getState().jobCard!;
    expect(afterTick.opts.recruitKind).toBe('accountant');
    expect(afterTick.buildingIds).toContain(accVenueId);

    // Clicking/ticking the same person again unticks their venue cleanly.
    handleMapHit({
      personId: accountant.id,
      buildingId: null,
      blockId: null,
      point: { ...accountant.pos },
    });
    expect(useGame.getState().jobCard!.buildingIds).not.toContain(accVenueId);

    // Tick again and confirm/issue the Recruit order directly to that venue!
    handleMapHit({
      personId: accountant.id,
      buildingId: null,
      blockId: null,
      point: { ...accountant.pos },
    });
    const readyCard = useGame.getState().jobCard!;
    const res = issueOrder(w, gang.id, {
      teamId: readyCard.teamId,
      type: readyCard.type,
      buildingIds: readyCard.buildingIds,
      blockIds: readyCard.blockIds,
      opts: readyCard.opts,
    });
    expect(res.ok).toBe(true);
    const createdOrder = Object.values(w.orders).find((o) => o.teamId === teamId && o.type === 'recruit')!;
    expect(createdOrder).toBeDefined();
    expect(createdOrder.opts.recruitKind).toBe('accountant');
    expect(createdOrder.targetBuildingIds).toEqual([accVenueId]);
  });

  it('supports ticking multiple hood candidates across different haunts on a single Recruit order', () => {
    useGame.getState().startGame({ ...defaultGameOptions(), seed: 405, citySize: 12 });
    const sim = useGame.getState().sim!;
    const w = sim.world;
    const gang = sim.playerGang;
    const teamId = gang.teamIds[0];

    useGame.getState().beginOrder('recruit', teamId);
    useGame.getState().updateJobCard({ blockIds: [], buildingIds: [] });

    const hoods = peopleList(w).filter(
      (p) =>
        p.gangId == null &&
        p.status === 'active' &&
        p.role === 'hood' &&
        p.buildingId != null &&
        typeOf(w.buildings[p.buildingId])?.recruit === 'hood',
    );
    const first = hoods[0];
    const second = hoods.find((p) => p.buildingId !== first.buildingId)!;
    expect(first).toBeDefined();
    expect(second).toBeDefined();

    handleMapHit({ personId: first.id, buildingId: null, blockId: null, point: { ...first.pos } });
    handleMapHit({ personId: second.id, buildingId: null, blockId: null, point: { ...second.pos } });

    const jc = useGame.getState().jobCard!;
    expect(jc.opts.recruitKind).toBe('hood');
    expect(jc.buildingIds).toEqual([first.buildingId!, second.buildingId!]);
  });
});
