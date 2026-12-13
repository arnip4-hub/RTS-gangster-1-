import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { streetPersonVisible } from '../src/render/characterPresentation';
import { Sim } from '../src/sim/sim';
import { activeCarsAt, carCount, carsAt } from '../src/sim/traffic';

describe('day/night 3D polish', () => {
  it('hides indoor sleepers at night and thins background traffic', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 404, citySize: 10 });
    const w = sim.world;
    // Traffic: the raw timetable is untouched; the filtered view thins out overnight, lorries first.
    expect(carsAt(w, 0)).toHaveLength(carCount(w));
    const night = activeCarsAt(w, 3 * 60).length, day = activeCarsAt(w, 12 * 60).length;
    expect(day).toBe(carsAt(w, 12 * 60).length);
    expect(night).toBeLessThanOrEqual(day * 0.25);
    const dayTrucks = activeCarsAt(w, 12 * 60).filter((c) => c.truck).length;
    const nightTrucks = activeCarsAt(w, 3 * 60).filter((c) => c.truck).length;
    expect(nightTrucks / Math.max(1, dayTrucks)).toBeLessThanOrEqual(night / Math.max(1, day) + 0.05);
    const home = Object.values(w.buildings).find((b) => b.cls === 'tenement')!;
    const citizens = Object.values(w.people).filter((p) => p.role === 'citizen').slice(0, 8);
    expect(citizens.length).toBeGreaterThan(0);
    for (const p of citizens) {
      p.buildingId = null; p.dest = null; p.path = []; p.inVehicle = false;
      expect(streetPersonVisible(p, null)).toBe(true);
      p.buildingId = home.id;
      expect(streetPersonVisible(p, null)).toBe(false);
      expect(streetPersonVisible(p, p.id)).toBe(true);
    }
  });
});
