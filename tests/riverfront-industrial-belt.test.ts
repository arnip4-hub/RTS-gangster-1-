import { describe, expect, it } from 'vitest';
import { newCampaignOptions } from '../src/app/newGame';
import { unprojectPoint } from '../src/render/avenueProjection';
import { CityLandscape } from '../src/render/cityLandscape';
import { lotFacing, profileForLot } from '../src/render/profile';
import { riverBank } from '../src/render/riverBanks';
import { createWorld } from '../src/sim/citygen';
import { blockRect } from '../src/sim/cityLayout';
import { BUILDING_BY_ID } from '../src/sim/data/buildings';
import { ORIGINAL_KIND_TYPES } from '../src/sim/data/originalKinds';
import { C } from '../src/sim/originalCityGen';
import { originalElectionCity, originalElectionPoll } from '../src/sim/originalElection';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { CENTRE_LOT } from '../src/sim/world';
import { cityZones, harborBanks, riverfrontBanks } from '../src/sim/zones';

const SEEDS = [404, 1928, 77] as const;
const RIVERFRONT_INDUSTRIAL_TYPES = new Set([
  'warehouse',
  'foundry',
  'mill',
  'cannery',
  'haulageCompany',
  'iceHouse',
  'garageDepot',
  'hardwareStore',
  'tradeUnion',
  'autoShop',
  'printers',
  'plumbers',
]);

describe('1930s riverfront industrial, warehouse & working-canal corridor', () => {
  const worlds = SEEDS.map(seed => ({
    seed,
    world: createWorld({ ...newCampaignOptions(), seed }).world,
  }));

  it('zones >= 80% of river-adjacent urban blocks as industrial across both banks and places >= 10 riverfront warehouses (kind 152)', () => {
    for (const { seed, world: w } of worlds) {
      const at = (gx: number, gy: number) =>
        gx >= 0 && gy >= 0 && gx < w.gridW && gy < w.gridH ? w.blocks[gy * w.gridW + gx] : undefined;
      const isWater = (gx: number, gy: number) => at(gx, gy)?.layout?.use === 'water';

      const directRiverUrban = w.blocks.filter(b => {
        const use = b.layout?.use;
        if (b.layout?.mergedInto != null || use !== 'urban') return false;
        if (b.original?.content === C.RAIL || b.layout?.rail) return false;
        return (
          isWater(b.gx, b.gy - 1) ||
          isWater(b.gx, b.gy + 1) ||
          isWater(b.gx - 1, b.gy) ||
          isWater(b.gx + 1, b.gy)
        );
      });

      expect(directRiverUrban.length, `seed ${seed} riverfront urban blocks`).toBeGreaterThan(30);

      const industrialBankBlocks = directRiverUrban.filter(b => {
        if (b.district !== 'industrial') return false;
        return b.lotIds.some(lotId => {
          const bld = w.buildings[w.lots[lotId]?.buildingId];
          return bld != null && RIVERFRONT_INDUSTRIAL_TYPES.has(bld.typeId);
        });
      });

      const coverage = industrialBankBlocks.length / directRiverUrban.length;
      expect(coverage, `seed ${seed} industrial coverage`).toBeGreaterThanOrEqual(0.8);

      // Spans both West & East halves and both North & South riverbanks
      expect(industrialBankBlocks.some(b => b.gx < 12), `seed ${seed} west river`).toBe(true);
      expect(industrialBankBlocks.some(b => b.gx >= 28), `seed ${seed} east river`).toBe(true);
      expect(
        industrialBankBlocks.some(b => isWater(b.gx, b.gy + 1)),
        `seed ${seed} north bank`,
      ).toBe(true);
      expect(
        industrialBankBlocks.some(b => isWater(b.gx, b.gy - 1)),
        `seed ${seed} south bank`,
      ).toBe(true);

      // At least 10 'warehouse' (originalKind === 152) buildings along the river corridor
      const zones = cityZones(w);
      const corridorWarehouses = Object.values(w.buildings).filter(b => {
        if (b.typeId !== 'warehouse' || b.originalKind !== 152) return false;
        return zones.riverfrontBlocks.has(b.blockId) || zones.industrialBeltBlocks.has(b.blockId);
      });
      expect(corridorWarehouses.length, `seed ${seed} warehouses`).toBeGreaterThanOrEqual(10);

      // Exact originalKind -> typeId invariant preserved on every building
      for (const b of Object.values(w.buildings)) {
        if (b.originalKind == null || b.cls === 'illegal' || b.originalKind === 170) continue;
        expect(b.typeId).toBe(ORIGINAL_KIND_TYPES[b.originalKind].typeId);
      }
    }
  });

  it('preserves >= 30% of riverfront industrial blocks with an emptyLand CENTRE_LOT (index 4) for bootlegging', () => {
    for (const { seed, world: w } of worlds) {
      const zones = cityZones(w);
      const riverIndBlocks = [...zones.riverfrontBlocks]
        .map(id => w.blocks[id])
        .filter(b => b && b.layout?.use === 'urban' && b.district === 'industrial');

      expect(riverIndBlocks.length, `seed ${seed} riverfrontBlocks`).toBeGreaterThan(25);

      const withBuildableCentre = riverIndBlocks.filter(b =>
        b.lotIds.some(lotId => {
          const lot = w.lots[lotId];
          if (!lot || lot.index !== CENTRE_LOT) return false;
          const bld = w.buildings[lot.buildingId];
          return bld?.typeId === 'emptyLand' && bld.cls === 'empty';
        }),
      );

      const ratio = withBuildableCentre.length / riverIndBlocks.length;
      expect(ratio, `seed ${seed} buildable centre-lot ratio`).toBeGreaterThanOrEqual(0.3);
    }
  });

  it('builds continuous working canal bulkheads, multi-bay 3D warehouse compounds, and clean save/election state', () => {
    for (const { seed, world: w } of worlds) {
      const zones = cityZones(w);
      expect(zones.harborBlocks.size).toBeGreaterThanOrEqual(6);
      expect(zones.harborBlocks.size).toBeLessThanOrEqual(10);
      expect(zones.riverfrontBlocks.size).toBeGreaterThan(zones.harborBlocks.size * 2);
      expect(zones.riverfrontWaterEdges.size).toBeGreaterThan(zones.harborWaterEdges.size);

      let totalCanalWharves = 0;
      for (const [waterId, rEdges] of zones.riverfrontWaterEdges) {
        const water = w.blocks[waterId];
        const hEdges = harborBanks(w, water);
        expect(riverfrontBanks(w, water)).toEqual(rEdges);
        const rb = riverBank(w, water);
        expect(rb.quays).toHaveLength(hEdges.length);
        expect(rb.canalWharves).toHaveLength(rEdges.filter(e => !hEdges.includes(e)).length);
        totalCanalWharves += rb.canalWharves.length;
      }
      expect(totalCanalWharves, `seed ${seed} canal wharves`).toBeGreaterThan(20);

      // Full-block riverfront warehouses compose into 3-4 articulated flat-roofed masses inside blockRect ± 1m
      const fullBlockWarehouses = Object.values(w.buildings).filter(
        b => b.typeId === 'warehouse' && b.originalKind === 152 && zones.riverfrontBlocks.has(b.blockId),
      );
      expect(fullBlockWarehouses.length).toBeGreaterThan(0);
      for (const wh of fullBlockWarehouses) {
        const lot = w.lots[wh.lotId];
        const blk = w.blocks[wh.blockId];
        const facing = lotFacing(lot, blk.center, wh.id);
        const prof = profileForLot(wh, BUILDING_BY_ID[wh.typeId], lot, facing, {
          district: blk.district,
          waterfront: true,
        });
        expect(prof.roof).toBe('flat');
        expect(prof.masses.length).toBeGreaterThanOrEqual(3);
        const r = blockRect(blk);
        const turned = facing === 'east' || facing === 'west';
        const hx = (turned ? prof.depth : prof.width) / 2;
        const hz = (turned ? prof.width : prof.depth) / 2;
        expect(lot.center.x - hx).toBeGreaterThanOrEqual(r.x - 1);
        expect(lot.center.x + hx).toBeLessThanOrEqual(r.x + r.w + 1);
        expect(lot.center.y - hz).toBeGreaterThanOrEqual(r.y - 1);
        expect(lot.center.y + hz).toBeLessThanOrEqual(r.y + r.h + 1);
      }

      // Save schema & original election vote tallies stay valid
      expect(() => validateSaveWorld(JSON.parse(JSON.stringify(w)))).not.toThrow();
      w.election.active = true;
      w.election.candidates = [
        { id: w.mayorId, kind: 'mayor', gangId: null, votes: 0 },
        { id: w.judgeIds[0], kind: 'judge', gangId: null, votes: 0 },
      ];
      expect(originalElectionCity(w)).toBeDefined();
      const poll = originalElectionPoll(w)!;
      expect(poll.votes.get(w.mayorId)! + poll.votes.get(w.judgeIds[0])!).toBe(100);
    }

    // 3D CityLandscape builds canal bulkheads & freight yard clutter cleanly with zero trees on riverfront industrial blocks
    const w0 = worlds[0].world;
    const zones0 = cityZones(w0);
    const landscape = new CityLandscape(w0, false);
    for (const tree of landscape.trees) {
      const simPt = unprojectPoint(w0, { x: tree.x, y: tree.z });
      const gx = Math.floor(simPt.x / 54);
      const gy = Math.floor(simPt.y / 54);
      const blk = w0.blocks[gy * w0.gridW + gx];
      if (blk && blk.layout?.use === 'urban' && zones0.riverfrontBlocks.has(blk.id)) {
        expect.fail(`Unexpected ornamental tree on riverfront industrial block ${blk.gx},${blk.gy}`);
      }
    }
    landscape.dispose();
  });
});
