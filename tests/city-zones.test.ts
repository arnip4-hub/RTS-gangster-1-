import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { riverBank } from '../src/render/riverBanks';
import { Sim } from '../src/sim/sim';
import { cityZones, harborBanks } from '../src/sim/zones';
import { validateSaveWorld } from '../src/sim/saveSchema';

describe('derived harbor and industrial zoning', () => {
  it('classifies an original-city harbor reach and matching quay edges without save fields', () => {
    const w = new Sim({ ...defaultGameOptions(), seed: 404, citySize: 40, cityHeight: 32 }).world;
    const zones = cityZones(w);
    expect(cityZones(w)).toBe(zones);
    expect(zones.harborBlocks.size).toBeGreaterThanOrEqual(6);
    expect(zones.harborBlocks.size).toBeLessThanOrEqual(10);
    const docks = w.cityLayout!.original!.docks!;
    expect(zones.harborBlocks.has(w.blocks[docks.y * w.gridW + docks.x].id)).toBe(true);
    expect(zones.industrialBeltBlocks.size).toBeGreaterThan(zones.harborBlocks.size);
    expect(zones.harborWaterEdges.size).toBeGreaterThan(0);
    for (const [id, edges] of zones.harborWaterEdges) {
      const water = w.blocks[id];
      expect([37, 40]).not.toContain(water.original?.content);
      expect(harborBanks(w, water)).toEqual(edges);
      expect(riverBank(w, water).quays).toHaveLength(edges.length);
    }
    expect(() => validateSaveWorld(w)).not.toThrow();
  });

  it('assigns saved harbor and heavy-work kits in new varied compact cities', () => {
    const w = new Sim({ ...defaultGameOptions(), seed: 404, citySize: 14, cityHeight: undefined, cityLayout: 'varied' }).world;
    const modules = w.blocks.map(block => block.layout?.module?.id).filter(Boolean);
    expect(modules).toContain('harbor-wharf-v1');
    expect(modules).toContain('heavy-foundry-v1');
    expect(() => validateSaveWorld(w)).not.toThrow();
    expect(Sim.fromSave(structuredClone(w)).world).toEqual(w);
  });
});
