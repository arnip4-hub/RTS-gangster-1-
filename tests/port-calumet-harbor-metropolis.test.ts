import { expect, it } from 'vitest';
import { newCampaignOptions, newHarborCampaignOptions } from '../src/app/newGame';
import { elevatedRailEnd, streetGraph } from '../src/sim/cityLayout';
import { CELL } from '../src/sim/constants';
import { generateOriginalCitySafe } from '../src/sim/originalCityGen';
import { blockDistrictInfo } from '../src/sim/districts';
import { newspaperEdition } from '../src/sim/newspaper';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { cityTramLines, tramLineValid } from '../src/sim/trams';
import { cityZones } from '../src/sim/zones';
import { riverBank } from '../src/render/riverBanks';

it.each([1928, 404, 77])('preserves the river and builds a playable Port Calumet for seed %i', (seed) => {
  expect(newCampaignOptions()).toMatchObject({ cityName: 'Lakehaven', citySize: 40, cityHeight: 32 });
  expect(generateOriginalCitySafe({ seed, metropolisLayout: 'river' })).toEqual(generateOriginalCitySafe({ seed }));
  const sim = new Sim({ ...newHarborCampaignOptions(), seed });
  sim.launchWeek();
  const w = sim.world, player = sim.playerGang;
  expect(w.options.cityName).toBe('Port Calumet');
  expect(w.cityLayout?.original?.metropolisLayout).toBe('harbor');
  expect(newspaperEdition(w, player.id).items[0]?.headline).toBe('WELCOME TO PORT CALUMET');
  const water = w.blocks.filter(b => b.layout?.use === 'water');
  expect(water.filter(b => b.gy === 31)).toHaveLength(40);
  const slips = water.filter(b => b.gy === 25).map(b => b.gx);
  expect(slips.filter((x, i) => i === 0 || slips[i - 1] + 1 !== x)).toHaveLength(2);
  expect(cityZones(w).harborBlocks.size).toBeGreaterThanOrEqual(12);
  expect(water.filter(b => riverBank(w, b).quays.some(q => q.piers.length > 0)).length).toBeGreaterThan(1);
  expect(water.some(b => b.gx >= 26 && riverBank(w, b).railings.length > 0)).toBe(true);
  expect(w.blocks.some(b => b.gx >= 26 && blockDistrictInfo(w, b.id).name === 'Seaside Esplanade')).toBe(true);
  const buildings = Object.values(w.buildings);
  for (const type of ['cityHall', 'courthouse', 'policeHQ', 'fbiHQ', 'hospital', 'bankLarge', 'docks', 'railroad']) {
    expect(buildings.some(b => b.typeId === type), type).toBe(true);
  }
  expect(buildings.filter(b => b.typeId === 'policeStation')).toHaveLength(4);
  const hqs = buildings.filter(b => b.isHQ);
  expect(new Set(hqs.map(b => Number(w.blocks[b.blockId].gx >= 20) + 2 * Number(w.blocks[b.blockId].gy >= 16))).size).toBe(4);
  for (const hq of hqs.filter(b => b.ownerGangId !== player.id)) {
    expect(hq.knowledge[player.id]).toBe(0);
    expect(hq.frontId).toBeNull();
    expect(hq.typeId).toBe('restaurant');
  }
  const graph = streetGraph(w);
  const seen = new Set([graph.neighbours.findIndex(n => n.length)]);
  const pending = [...seen];
  for (const node of pending) for (const next of graph.neighbours[node]) {
    if (!seen.has(next)) { seen.add(next); pending.push(next); }
  }
  expect(seen.size).toBe(graph.neighbours.filter(n => n.length > 0).length);
  const column = w.cityLayout!.original!.railColumn!;
  expect(elevatedRailEnd(w)).toBe(water.find(b => b.gx === column)!.gy * CELL);
  expect(water.some(b => b.layout?.rail)).toBe(false);
  for (const line of cityTramLines(w)) {
    expect(tramLineValid(w, line)).toBe(true);
    const [a, b] = line.points;
    if (a.x === b.x) expect(b.y).toBe(water.find(cell => cell.gx === Math.floor(a.x / CELL))!.gy * CELL);
  }
  for (let i = 0; i < 60; i++) sim.advance(1, 1);
  expect(w.minute).toBe(540);
  expect(Object.values(w.people).every(p => Number.isFinite(p.pos.x) && Number.isFinite(p.pos.y))).toBe(true);
  expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
}, 120_000);
