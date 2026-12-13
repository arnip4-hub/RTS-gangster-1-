import './goods-distribution.suite';
import './small-icons.suite';
import { describe, expect, it } from 'vitest';
import { defaultGameOptions, newCampaignOptions } from '../src/app/newGame';
import { streetPersonVisible } from '../src/render/characterPresentation';
import { createWorld } from '../src/sim/citygen';
import { Sim, MINUTES_PER_SECOND } from '../src/sim/sim';
import { CELL, RTS_MINUTES_PER_SECOND } from '../src/sim/constants';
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
  it.each([0, 1])('has 1 Police HQ and 4 district stations across all quadrants (world %i)', (i) => {
    const w = worlds[i];
    expect(ofType(w, 'policeHQ')).toHaveLength(1);
    const stations = ofType(w, 'policeStation');
    expect(stations).toHaveLength(4);
    const hq = ofType(w, 'policeHQ')[0];
    const quad = (b: Building) => {
      const blk = w.blocks[b.blockId];
      return (blk.gx >= w.gridW / 2 ? 1 : 0) + (blk.gy >= w.gridH / 2 ? 2 : 0);
    };
    expect(new Set(stations.map(quad)).size).toBe(4);
    for (const s of stations) {
      const stationBlock = w.blocks[s.blockId];
      const hqBlock = w.blocks[hq.blockId];
      expect(Math.hypot(stationBlock.gx - hqBlock.gx, stationBlock.gy - hqBlock.gy)).toBeGreaterThanOrEqual(i === 0 ? 4 : 2);
      expect(nearestPoliceStation(w, w.lots[s.lotId].center)?.id).toBe(s.id);
    }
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

  it('spreads daytime foot beats across all four quadrants without a Police HQ swarm', () => {
    const sim = new Sim({ ...newCampaignOptions(), seed: 404 });
    sim.launchWeek();
    sim.advance(90 / RTS_MINUTES_PER_SECOND, 1);
    const w = sim.world;
    const outdoorPolice = Object.values(w.people).filter((p) =>
      p.role === 'police' && p.status === 'active' && p.buildingId == null && !p.inVehicle && streetPersonVisible(p, null));
    const quadrant = (gx: number, gy: number) => (gx >= w.gridW / 2 ? 1 : 0) + (gy >= w.gridH / 2 ? 2 : 0);
    const byQuadrant = new Map<number, number>([[0, 0], [1, 0], [2, 0], [3, 0]]);
    for (const officer of outdoorPolice) {
      const gx = Math.floor(officer.pos.x / CELL), gy = Math.floor(officer.pos.y / CELL);
      const q = quadrant(gx, gy);
      byQuadrant.set(q, (byQuadrant.get(q) ?? 0) + 1);
    }
    for (const count of byQuadrant.values()) expect(count).toBeGreaterThanOrEqual(8);

    const hq = ofType(w, 'policeHQ')[0];
    const hqBlock = w.blocks[hq.blockId];
    const nearHq = outdoorPolice.filter((officer) =>
      Math.abs(Math.floor(officer.pos.x / CELL) - hqBlock.gx) <= 5 &&
      Math.abs(Math.floor(officer.pos.y / CELL) - hqBlock.gy) <= 5);
    expect(nearHq.length / outdoorPolice.length).toBeLessThanOrEqual(0.3);
  });
});
