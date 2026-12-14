import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { bossInsideOffice, streetPersonVisible } from '../src/render/characterPresentation';
import { issueOrder, issueStreetOrder } from '../src/sim/api';
import { Sim } from '../src/sim/sim';
import { atOffice, officeDoors, restingStatus } from '../src/sim/transport';
import { buildingDoor, dist, gangMembers } from '../src/sim/world';

describe('Initial HQ indoor residency & front-door street exit', () => {
  it('keeps all starting gang members inside HQ (even when selected) and steps them out the front door on their first order', () => {
    const sim = new Sim({ ...defaultGameOptions(), citySize: 10, seed: 7711, startHoods: 6 });
    sim.launchWeek();
    const w = sim.world;
    const gang = sim.playerGang;
    const hq = Object.values(w.buildings).find((b) => b.ownerGangId === gang.id && b.isHQ)!;
    const door = buildingDoor(w, hq);
    const center = w.lots[hq.lotId].center;
    const doors = officeDoors(w, gang.id);

    // Every single member of the player's gang starts hidden indoors at game start — even if selected!
    for (const m of gangMembers(w, gang)) {
      const hiddenIn3d =
        bossInsideOffice(m) ||
        atOffice(w, m, doors) ||
        !streetPersonVisible(m, m.id);
      expect(hiddenIn3d, `${m.name} (${m.role}) should start hidden inside HQ`).toBe(true);
      if (m.role === 'hood' && m.buildingId == null) {
        expect(atOffice(w, m)).toBe(true);
        expect(restingStatus(w, m)).toBe('At the office');
      }
      if (m.role === 'lieutenant') {
        expect(atOffice(w, m)).toBe(true);
        expect(restingStatus(w, m)).toBe('At the office');
      }
    }

    // Giving a pool hood a live street Go-To order steps him cleanly out `buildingDoor(hq)` instead of walking through walls from `lot.center`.
    const poolHood = w.people[gang.poolIds[0]];
    expect(dist(poolHood.pos, center)).toBeLessThan(1);
    const targetPoint = { x: door.x + 25, y: door.y };
    expect(issueStreetOrder(w, gang.id, [poolHood.id], 'goTo', null, targetPoint).ok).toBe(true);
    expect(atOffice(w, poolHood, doors)).toBe(false);
    expect(streetPersonVisible(poolHood, null)).toBe(true);
    expect(dist(poolHood.pos, door)).toBeLessThan(1.5);

    // Issuing a planned crew order also steps every assigned crew member out `buildingDoor(hq)` rather than starting inside `lot.center`.
    const team = w.teams[gang.teamIds[0]];
    const lt = w.people[team.lieutenantId];
    expect(dist(lt.pos, center)).toBeLessThan(1);
    expect(
      issueOrder(w, gang.id, {
        teamId: team.id,
        type: 'explore',
        blockIds: [hq.blockId],
        opts: { manpower: 2 },
      }).ok,
    ).toBe(true);
    sim.advance(1, 1);
    const order = w.orders[team.orderIds[0]];
    expect(order.assignedIds.length).toBeGreaterThan(0);
    for (const id of order.assignedIds) {
      // Either boarded crew car at HQ kerb or stepped out HQ door — never stuck at interior `lot.center`.
      expect(dist(w.people[id].pos, center)).toBeGreaterThan(2.5);
    }
  });
});
