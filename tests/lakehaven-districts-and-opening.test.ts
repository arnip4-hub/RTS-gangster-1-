import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { defaultGameOptions, newCampaignOptions } from '../src/app/newGame';
import { OPENING_BRIEF } from '../src/app/tutorials';
import { blockDistrictInfo } from '../src/sim/districts';
import { newspaperEdition } from '../src/sim/newspaper';
import { Sim } from '../src/sim/sim';
import { cityDisplayName } from '../src/sim/types';
import { allBuildings, ownedBuildings, protectedBuildings } from '../src/sim/world';
import { getProtectionCollectionSummary } from '../src/ui/directBuildingOrder';
import { NewspaperContent } from '../src/ui/organizer/NewspaperTab';

describe('Lakehaven campaign identity', () => {
  it('keeps the default setup and its legacy opening edition', () => {
    const options = defaultGameOptions();
    expect(options).toMatchObject({ startMoney: 6000, startHoods: 5, startBusinesses: 3, citySize: 10, cityLayout: 'varied' });
    expect(options).not.toHaveProperty('cityName');
    const sim = new Sim({ ...options, seed: 1930 });
    sim.launchWeek();
    expect(cityDisplayName(sim.world)).toBe('New Temperance');
    expect(newspaperEdition(sim.world, sim.playerGang.id).items[0]?.headline).toBe('WELCOME TO NEW TEMPERANCE');
  });

  it('opens the metropolis with a front, three protection accounts, and discreet home-block familiarity', () => {
    const options = { ...newCampaignOptions(), seed: 1930 };
    expect(options).toMatchObject({ cityName: 'Lakehaven', citySize: 40, cityHeight: 32,
      startMoney: 7500, startHoods: 5, startBusinesses: 4 });
    const sim = new Sim(options);
    sim.launchWeek();
    const { world } = sim, player = sim.playerGang;
    expect(world.phase).toBe('week');
    expect(world.minute).toBe(8 * 60);
    expect(player.cash).toBe(7500);
    expect(protectedBuildings(world, player.id)).toHaveLength(3);
    expect(getProtectionCollectionSummary(world, player.id).uncoveredUnpaidIds).toHaveLength(3);
    expect(newspaperEdition(world, player.id).items[0]).toMatchObject({
      headline: 'WELCOME TO LAKEHAVEN',
      body: expect.stringContaining('A new week begins in Lakehaven'),
    });
    const paper = renderToStaticMarkup(createElement(NewspaperContent, { sim }));
    expect(paper).toContain('WELCOME TO LAKEHAVEN');
    expect(paper).not.toContain('New Temperance');
    const holdings = ownedBuildings(world, player.id);
    expect(holdings.filter((b) => b.cls !== 'illegal')).toHaveLength(1);
    const hq = holdings.find((b) => b.isHQ)!;
    const publicStorefronts = world.blocks[hq.blockId].lotIds.map((id) => world.buildings[world.lots[id].buildingId])
      .filter((b) => b.ownerGangId == null && !b.protection && b.hidesId == null &&
        ['commercial', 'industrial', 'tenement', 'charity'].includes(b.cls));
    expect(publicStorefronts.length).toBeGreaterThan(0);
    for (const site of publicStorefronts) expect(site.knowledge[player.id]).toBeGreaterThanOrEqual(2);
    const rivalHqs = allBuildings(world).filter((b) => b.isHQ && b.ownerGangId !== player.id);
    expect(rivalHqs).toHaveLength(3);
    for (const rival of rivalHqs) {
      expect(rival.knowledge[player.id]).toBe(0);
      for (const site of ownedBuildings(world, rival.ownerGangId!)) expect(site.knowledge[player.id]).toBe(0);
    }
    expect(Sim.fromSave(structuredClone(world)).world.options.cityName).toBe('Lakehaven');

    expect(OPENING_BRIEF.map((step) => step.done(world, player.id))).toEqual([false, false, false, false, false]);
    protectedBuildings(world, player.id)[0].protection!.collectedWeek = world.week;
    world.teams[player.teamIds[0]].weapons.pistol = 1;
    expect(OPENING_BRIEF.map((step) => step.done(world, player.id))).toEqual([true, false, true, false, false]);
  });
});

describe('Lakehaven wards', () => {
  it('uses public landmark geography, local land value and squalor without touching RNG or intel', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 1933, citySize: 10 });
    const w = sim.world;
    const rng = vi.spyOn(sim.rng, 'next');
    w.cityLayout = undefined;
    for (const block of w.blocks) {
      block.layout = undefined;
      block.district = 'commercial';
      block.landValue = 45;
      block.squalor = 30;
      for (const lotId of block.lotIds) {
        const b = w.buildings[w.lots[lotId].buildingId];
        b.typeId = 'drugStore';
        b.cls = 'commercial';
      }
    }

    const at = (x: number, y: number) => w.blocks[y * w.gridW + x];
    const setLandmark = (x: number, y: number, typeId: string) => {
      const b = w.buildings[w.lots[at(x, y).lotIds[0]].buildingId];
      b.typeId = typeId;
      return b;
    };
    const docks = setLandmark(1, 1, 'docks');
    setLandmark(7, 1, 'railroad');
    setLandmark(5, 5, 'courthouse');
    at(1, 7).landValue = 78;
    at(7, 8).squalor = 72;
    const rngState = sim.rng.state;
    const intel = { ...docks.knowledge };

    const classifications = [
      [at(2, 1), 'Lakehaven Docks & Harbor'],
      [at(7, 2), 'Foundry Row & Rail Yards'],
      [at(5, 4), 'The Civic Loop'],
      [at(1, 7), 'Lakeshore Gilded Mile'],
      [at(7, 8), 'Southside Tenements'],
      [at(0, 4), 'Midtown Market'],
    ] as const;
    const clone = structuredClone(w);
    for (const [block, name] of classifications) {
      const info = blockDistrictInfo(w, block.id);
      expect(info.name).toBe(name);
      expect(info.hint.length).toBeGreaterThan(0);
      expect(blockDistrictInfo(w, block.id)).toBe(info);
      expect(blockDistrictInfo(clone, block.id)).toEqual(info);
    }
    expect(rng).not.toHaveBeenCalled();
    expect(sim.rng.state).toBe(rngState);
    expect(docks.knowledge).toEqual(intel);
  });
});
