import './goods-distribution.suite';
import './small-icons.suite';
import { describe, expect, it } from 'vitest';
import { defaultGameOptions, newCampaignOptions } from '../src/app/newGame';
import { streetPersonVisible } from '../src/render/characterPresentation';
import { createWorld } from '../src/sim/citygen';
import { Sim, MINUTES_PER_SECOND } from '../src/sim/sim';
import { nearestPoliceStation } from '../src/sim/policeStations';
import { buildingDoor, dist } from '../src/sim/world';
import { blockTypeName } from '../src/ui/blockTypeName';
import { planIcon } from '../src/ui/cityPlanDrawing';
import type { Building, WorldState } from '../src/sim/types';

const all = (w: WorldState) => Object.values(w.buildings);
const ofType = (w: WorldState, id: string) => all(w).filter((b) => b.typeId === id);

const worlds = [
  createWorld({ ...newCampaignOptions(), seed: 404 }).world,
  createWorld({ ...defaultGameOptions(), seed: 404, citySize: 10 }).world,
];

describe('police precincts, landmark icons and warehouse blocks', () => {
  it.each([0, 1])('has 1 Police HQ and 3 district stations in separate sectors (world %i)', (i) => {
    const w = worlds[i];
    expect(ofType(w, 'policeHQ')).toHaveLength(1);
    const stations = ofType(w, 'policeStation');
    expect(stations).toHaveLength(3);
    const hq = ofType(w, 'policeHQ')[0];
    const quad = (b: Building) => {
      const blk = w.blocks[b.blockId];
      return (blk.gx >= w.gridW / 2 ? 1 : 0) + (blk.gy >= w.gridH / 2 ? 2 : 0);
    };
    const quads = new Set([hq, ...stations].map(quad));
    expect(quads.size).toBe(4);
    for (const s of stations) expect(nearestPoliceStation(w, w.lots[s.lotId].center)?.id).toBe(s.id);
  });

  it('gives each of the five landmarks its own plan icon', () => {
    const w = worlds[0];
    const icons = ['fbiHQ', 'policeHQ', 'policeStation', 'cityHall', 'courthouse'].map((t) => planIcon(ofType(w, t)[0]));
    expect(icons).toEqual(['fbi', 'police', 'policeStation', 'cityHall', 'courthouse']);
  });

  it('never leaves a ghost "Warehouse" block without a warehouse building', () => {
    for (const seed of [404, 1928, 77]) {
      const w = createWorld({ ...newCampaignOptions(), seed }).world;
      for (const b of w.blocks) {
        if (b.layout?.mergedInto != null || blockTypeName(w, b.gx, b.gy) !== 'Warehouse') continue;
        expect(b.lotIds.length).toBeGreaterThanOrEqual(1);
        expect(b.lotIds.some((id) => w.buildings[w.lots[id].buildingId]?.typeId === 'warehouse')).toBe(true);
      }
    }
  });

  it('keeps station-reserve officers indoors instead of piling up at the doors', () => {
    const sim = new Sim({ ...newCampaignOptions(), seed: 404 });
    const w = sim.world;
    const doors = [...ofType(w, 'policeHQ'), ...ofType(w, 'policeStation')].map((b) => buildingDoor(w, b));
    for (let i = 0; i < 120 * 3; i++) sim.advance(1 / MINUTES_PER_SECOND, 1);
    for (const door of doors) {
      const near = Object.values(w.people).filter((p) => p.role === 'police' && streetPersonVisible(p, null) && dist(p.pos, door) <= 4);
      expect(near.length).toBeLessThanOrEqual(2);
    }
  });
});
