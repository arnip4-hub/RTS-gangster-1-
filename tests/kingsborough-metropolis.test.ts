import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { newCampaignOptions, newKingsboroughCampaignOptions } from '../src/app/newGame';
import { profileFor, profileForLot } from '../src/render/profile';
import { STOREY_H } from '../src/render/util';
import { activeBlocks, blockRect, streetRouteNodes } from '../src/sim/cityLayout';
import { CELL } from '../src/sim/constants';
import { BUILDING_BY_ID } from '../src/sim/data/buildings';
import { potentialTerritoryCapacity, reconcileTerritorySetup, territorySetupMaximum } from '../src/sim/newGameValidation';
import { newspaperEdition } from '../src/sim/newspaper';
import { isPureApartmentBlock, isValidHqBuilding, siteBuilding } from '../src/sim/premises';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { cityDisplayName, KINGSBOROUGH, LAKEHAVEN, type Building, type Lot } from '../src/sim/types';
import { allBuildings, CENTRE_LOT, ownedBuildings } from '../src/sim/world';
import { NewspaperContent } from '../src/ui/organizer/NewspaperTab';

describe('Kingsborough 40×32 metropolis preset & architectural massing', () => {
  it('generates Kingsborough with 4×4 Grand Avenues, elongated 2×1..4×1 rowblocks, 4 parks, valid restaurant HQs, and passes save validation while leaving Lakehaven untouched', () => {
    const kbOpts = { ...newKingsboroughCampaignOptions(), seed: 1933 };
    const sim = new Sim(kbOpts);
    sim.launchWeek();
    const w = sim.world;

    expect([w.gridW, w.gridH]).toEqual([40, 32]);
    expect(cityDisplayName(w)).toBe(KINGSBOROUGH);
    expect(w.cityLayout?.original?.metropolisLayout).toBe('kingsborough');
    expect(w.cityLayout?.original?.avenues.cols).toHaveLength(4);
    expect(w.cityLayout?.original?.avenues.rows).toHaveLength(4);
    expect(w.cityLayout?.tramLines.length).toBeGreaterThanOrEqual(8);

    // Street graph stays 100% connected across T-intersections and river bridges.
    const route = streetRouteNodes(w, { x: 0, y: 0 }, { x: w.gridW * CELL, y: w.gridH * CELL });
    expect(route.at(-1)).toEqual({ x: w.gridW * CELL, y: w.gridH * CELL });

    // Newspaper prints WELCOME TO KINGSBOROUGH.
    const edition = newspaperEdition(w, sim.playerGang.id);
    expect(edition.items[0]?.headline).toBe('WELCOME TO KINGSBOROUGH');
    const paperHtml = renderToStaticMarkup(createElement(NewspaperContent, { sim }));
    expect(paperHtml).toContain('WELCOME TO KINGSBOROUGH');

    // 4 multi-block parks & elongated 2×1..4×1 horizontal rowblocks exist.
    const active = activeBlocks(w);
    const parks = active.filter((b) => b.layout?.use === 'park');
    expect(parks).toHaveLength(4);
    for (const park of parks) {
      expect((park.layout?.spanX ?? 1) * (park.layout?.spanY ?? 1)).toBeGreaterThanOrEqual(4);
    }
    const elongatedUrban = active.filter((b) => b.layout?.use === 'urban' && (b.layout?.spanX ?? 1) >= 2 && b.layout?.spanY === 1);
    expect(elongatedUrban.length).toBeGreaterThan(40);
    expect(elongatedUrban.some((b) => (b.layout?.spanX ?? 1) >= 3)).toBe(true);

    // Elongated pure apartment rowblocks subdivide into realistic <= 18m bays and unify under siteBuilding.
    const elongatedApts = elongatedUrban.filter((b) => isPureApartmentBlock(w, b));
    expect(elongatedApts.length).toBeGreaterThan(15);
    for (const blk of elongatedApts.slice(0, 10)) {
      const lead = siteBuilding(w, w.buildings[w.lots[blk.lotIds[0]].buildingId]);
      for (const lotId of blk.lotIds) {
        const lot = w.lots[lotId];
        const b = w.buildings[lot.buildingId];
        expect(siteBuilding(w, b).id).toBe(lead.id);
        expect(Math.max(lot.bounds!.w, lot.bounds!.h)).toBeLessThanOrEqual(20);
      }
    }

    // All 4 Gang HQs are street-facing commercial restaurants (never CENTRE_LOT or pure apartment blocks).
    for (const gang of Object.values(w.gangs)) {
      const hq = ownedBuildings(w, gang.id).find((b) => b.isHQ)!;
      expect(hq).toBeDefined();
      expect(gang.hqBuildingId).toBe(hq.id);
      expect(isValidHqBuilding(w, hq)).toBe(true);
      expect(hq.typeId).toBe('restaurant');
      expect(w.lots[hq.lotId].index).not.toBe(CENTRE_LOT);
    }

    // Territory capacity is consistent with territorySetupMaximum.
    const cap = potentialTerritoryCapacity(w);
    const setupMax = territorySetupMaximum(kbOpts);
    expect(cap).toBeGreaterThanOrEqual(setupMax);
    const reconciled = reconcileTerritorySetup({ ...kbOpts, mode: 'territory', territoryTarget: 500 });
    expect(reconciled.territoryTarget).toBeLessThanOrEqual(cap);

    // Save validation & round-trip succeed cleanly.
    const snapshot = JSON.parse(JSON.stringify(w));
    expect(() => validateSaveWorld(snapshot)).not.toThrow();
    const restored = Sim.fromSave(snapshot);
    expect(cityDisplayName(restored.world)).toBe(KINGSBOROUGH);

    // Existing Lakehaven campaign remains completely untouched.
    const lakehaven = new Sim({ ...newCampaignOptions(), seed: 1933 });
    expect(cityDisplayName(lakehaven.world)).toBe(LAKEHAVEN);
    expect(lakehaven.world.cityLayout?.original?.metropolisLayout).toBeUndefined();
  });

  it('builds full-block 4-5 storey flush department stores without wedding-cake stepping and keeps tall commercial walls vertical for >= 80% of height', () => {
    const fullBlockLot: Lot = {
      id: 1,
      blockId: 0,
      index: 1,
      center: { x: 100, y: 100 },
      bounds: { x: 83, y: 83, w: 34, h: 34 },
      footprint: { w: 34, h: 34 },
      buildingId: 1,
      facing: 'south',
    };
    const makeB = (typeId: string, id: number): Building => ({
      id,
      lotId: 1,
      blockId: 0,
      typeId,
      cls: BUILDING_BY_ID[typeId].cls,
      state: 'trading',
      ownerGangId: null,
      ownerPersonId: null,
      managerId: null,
      guardIds: [],
      protection: null,
      frontId: null,
      hidesId: null,
      cover: 0,
      isHQ: false,
      fbiSuspicion: 0,
      discovered: false,
      stock: { liquor: 0, stolen: 0, counterfeit: 0 },
      knowledge: {},
      repairCost: 0,
      lastProfit: 0,
    });

    const deptProf = profileForLot(makeB('departmentStore', 501), BUILDING_BY_ID.departmentStore, fullBlockLot, 'south', {
      district: 'downtown',
    });
    expect(deptProf.masses[0].w).toBeCloseTo(34, 3);
    expect(deptProf.masses[0].d).toBeCloseTo(34, 3);
    // Main masonry streetwall rises 4..5 full storeys flush to all 4 streets.
    expect(deptProf.masses[0].h).toBeGreaterThanOrEqual(STOREY_H * 4 - 0.01);
    expect(deptProf.masses[0].h).toBeLessThanOrEqual(STOREY_H * 5 + 0.01);
    // No concentric 0.78 / 0.52 pyramid tiers: upper masses are +1 storey corner pavilions.
    for (const m of deptProf.masses.slice(1)) {
      expect(m.y).toBeCloseTo(deptProf.masses[0].h, 3);
      expect(m.h).toBeCloseTo(STOREY_H, 3);
      expect(Math.abs(m.dx)).toBeGreaterThan(5);
      expect(Math.abs(m.dz)).toBeGreaterThan(5);
    }

    // Tall 5-7 storey commercial/civic types carry their streetwall straight up for >= 80% of height.
    for (const typeId of ['hotelLarge', 'bankLarge', 'office', 'newspaper'] as const) {
      const prof = profileFor(makeB(typeId, 600 + typeId.length), BUILDING_BY_ID[typeId]);
      const mainBody = prof.masses[0];
      expect(mainBody.h / prof.height, `${typeId} streetwall fraction`).toBeGreaterThanOrEqual(0.79);
    }

    // Verify full-block department store in generated Kingsborough fills 100% of blockRect.
    const sim = new Sim({ ...newKingsboroughCampaignOptions(), seed: 1934 });
    const dept = allBuildings(sim.world).find((b) => b.typeId === 'departmentStore')!;
    expect(dept).toBeDefined();
    const blk = sim.world.blocks[dept.blockId];
    const br = blockRect(blk);
    const lot = sim.world.lots[dept.lotId];
    expect(lot.bounds!.w).toBeCloseTo(br.w, 3);
    expect(lot.bounds!.h).toBeCloseTo(br.h, 3);
  });
});
