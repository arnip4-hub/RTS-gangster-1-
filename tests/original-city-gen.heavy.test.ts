import { describe, expect, it } from 'vitest';
import { C, generateOriginalCitySafe } from '../src/sim/originalCityGen';

const SEEDS = Array.from({ length: 300 }, (_, i) => i * 7919 + 1);

describe('original city generator multi-seed stress', () => {
  it('keeps generated maps complete, within district budgets and in the recovered layout distribution', () => {
    const plans = SEEDS.map(seed => generateOriginalCitySafe({ seed, churches: 2 }));
    const layouts = [1, 2, 3].map(layout => plans.filter(plan => plan.layout === layout).length);

    for (const plan of plans) {
      expect(plan.content.every(content => content !== C.EMPTY)).toBe(true);
      expect(plan.districts).toHaveLength(12);
      for (const district of plan.districts) expect(district.claimed).toBe(district.budget);

      const [c0, c1, c2, c3] = plan.avenues.cols;
      const [r0, r1, r2, r3] = plan.avenues.rows;
      expect(c0).toBeGreaterThanOrEqual(4);
      expect(c0).toBeLessThanOrEqual(7);
      expect(c1).toBeGreaterThanOrEqual(11);
      expect(c1).toBeLessThanOrEqual(14);
      expect(c2).toBeGreaterThanOrEqual(26);
      expect(c2).toBeLessThanOrEqual(29);
      expect(c3).toBeGreaterThanOrEqual(35);
      expect(c3).toBeLessThanOrEqual(38);
      expect(r0).toBeGreaterThanOrEqual(3);
      expect(r0).toBeLessThanOrEqual(5);
      expect(r1).toBeGreaterThanOrEqual(10);
      expect(r1).toBeLessThanOrEqual(12);
      expect(r2).toBeGreaterThanOrEqual(21);
      expect(r2).toBeLessThanOrEqual(23);
      expect(r3).toBeGreaterThanOrEqual(26);
      expect(r3).toBeLessThanOrEqual(28);
    }

    expect(layouts[2]).toBeGreaterThan(240);
    expect(layouts[0] + layouts[1]).toBeGreaterThan(0);
  });
});
