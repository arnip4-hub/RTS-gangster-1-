import { describe, expect, it } from 'vitest';
import { newCampaignOptions } from '../src/app/newGame';
import { streetPersonVisible } from '../src/render/characterPresentation';
import { CELL } from '../src/sim/constants';
import { hash32 } from '../src/sim/hash';
import { Sim } from '../src/sim/sim';
import { cityPlanActivity } from '../src/ui/cityPlanActivity';

function originalWeek(seed: number): Sim {
  const sim = new Sim({ ...newCampaignOptions(), seed });
  sim.launchWeek();
  sim.world.minute = 0;
  return sim;
}

function advanceMinutes(sim: Sim, minutes: number): void {
  let remaining = minutes;
  while (remaining > 0) {
    const step = Math.min(240, remaining);
    sim.advance(step, 1);
    remaining -= step;
  }
}

function citizens(sim: Sim) {
  return Object.values(sim.world.people).filter(
    (person) => person.role === 'citizen' && person.status === 'active',
  );
}

function outdoorCitizens(sim: Sim) {
  return citizens(sim).filter(
    (person) =>
      person.buildingId == null &&
      !person.inVehicle &&
      person.tramTrip?.phase !== 'riding' &&
      person.tram?.phase !== 'riding' &&
      streetPersonVisible(person, null),
  );
}

describe('citizen daily lifecycle', () => {
  const sim = originalWeek(731);
  let total = 0;
  let at0730 = 0;
  let at1230 = 0;

  it('stagger-wakes across the morning hours (05:55 -> 09:00) and keeps non-worker sidewalk walkers continuously marked on the city plan', () => {
    total = citizens(sim).length;
    expect(total).toBeGreaterThan(0);

    advanceMinutes(sim, 5 * 60 + 55);
    const at0555 = outdoorCitizens(sim).length;
    advanceMinutes(sim, 10);
    const at0605 = outdoorCitizens(sim).length;
    advanceMinutes(sim, 10);
    const at0615 = outdoorCitizens(sim).length;
    advanceMinutes(sim, 75);
    at0730 = outdoorCitizens(sim).length;

    expect(at0605 / total).toBeLessThan(0.45);
    expect(at0615).toBeGreaterThan(at0555);
    expect(at0730).toBeGreaterThan(at0615);

    // Advance to 08:55 and run the 20-minute continuous non-worker sidewalk marker check through 09:15.
    advanceMinutes(sim, 85);
    const candidate = citizens(sim).find(
      (person) =>
        hash32(person.id * 2654435761) % 100 >= 50 &&
        hash32(person.id * 191) % 241 >= 25 &&
        person.buildingId == null &&
        !!person.dest &&
        !person.tramTrip &&
        !person.tram &&
        !person.inVehicle,
    );
    expect(candidate).toBeTruthy();

    let at0900 = 0;
    for (let minute = 0; minute < 20; minute++) {
      sim.advance(1, 1);
      if (sim.world.minute === 9 * 60) {
        at0900 = outdoorCitizens(sim).length;
      }
      expect(candidate!.buildingId).toBeNull();
      expect(candidate!.dest).not.toBeNull();
      const marker = cityPlanActivity(sim.world, sim.playerGang.id).find(
        (entry) =>
          entry.kind === 'civilian' &&
          entry.pos.x === candidate!.pos.x &&
          entry.pos.y === candidate!.pos.y,
      );
      expect(marker).toBeTruthy();
    }
    expect(at0900).toBeGreaterThan(at0730);
  });

  it('balances indoor work/shops at 10:00, midday street activity at 12:30, and keeps 15:30 walkers off the map perimeter', () => {
    // Currently at 09:15 -> advance 45 minutes to 10:00.
    advanceMinutes(sim, 45);
    const at1000 = outdoorCitizens(sim).length;
    const atWorkOrShops = citizens(sim).filter((person) => {
      if (person.buildingId == null || person.buildingId === person.homeBuildingId) return false;
      const building = sim.world.buildings[person.buildingId];
      return !!building && ['industrial', 'commercial', 'municipal'].includes(building.cls);
    }).length;
    expect(atWorkOrShops / total).toBeGreaterThanOrEqual(0.25);
    expect(atWorkOrShops / total).toBeLessThanOrEqual(0.6);
    expect(at1000).toBeLessThan(total);

    // Advance 150 minutes to 12:30 midday.
    advanceMinutes(sim, 150);
    at1230 = outdoorCitizens(sim).length;
    expect(at1230 / total).toBeGreaterThanOrEqual(0.35);
    expect(at1230 / total).toBeLessThanOrEqual(0.7);

    // Advance 180 minutes to 15:30 afternoon and verify perimeter walker ratio <= 0.18.
    advanceMinutes(sim, 180);
    const outside = outdoorCitizens(sim);
    const perimeter = outside.filter((person) => {
      const gx = Math.floor(person.pos.x / CELL);
      const gy = Math.floor(person.pos.y / CELL);
      return gx === 0 || gx === sim.world.gridW - 1 || gy === 0 || gy === sim.world.gridH - 1;
    });
    expect(outside.length).toBeGreaterThan(0);
    expect(perimeter.length / outside.length).toBeLessThanOrEqual(0.18);
  });

  it('quiets the streets overnight by 03:00', () => {
    // Currently at 15:30 -> advance 11h30m to 03:00 overnight.
    advanceMinutes(sim, 11 * 60 + 30);
    expect(sim.world.minute % (24 * 60)).toBe(3 * 60);
    expect(outdoorCitizens(sim).length).toBeLessThanOrEqual(at1230 * 0.15);
  });
});
