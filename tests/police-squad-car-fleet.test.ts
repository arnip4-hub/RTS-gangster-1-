import { describe, expect, it } from 'vitest';
import { defaultGameOptions, newCampaignOptions } from '../src/app/newGame';
import { createWorld } from '../src/sim/citygen';
import { policeFacilities } from '../src/sim/policeStations';
import { dispatchPoliceFleet } from '../src/sim/policeFleet';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { tickBuildingEmergencies } from '../src/sim/systems/buildingEmergency';
import { buildingDoor } from '../src/sim/world';
import { cityPlanActivity } from '../src/ui/cityPlanActivity';

describe('persistent municipal police squad-car fleet', () => {
  it('creates four HQ cars and two cars at each district station without consuming campaign RNG', () => {
    const options = { ...newCampaignOptions(), seed: 404 };
    const first = createWorld(options);
    const second = createWorld(options);
    const fleet = Object.values(first.world.policeFleet ?? {});
    const stations = policeFacilities(first.world);
    expect(fleet).toHaveLength(12);
    expect(first.world.rngState).toBe(second.world.rngState);
    expect(new Set(fleet.flatMap((car) => car.crewIds)).size).toBe(24);
    for (const station of stations) {
      const expected = station.typeId === 'policeHQ' ? 4 : 2;
      expect(fleet.filter((car) => car.homeStationId === station.id)).toHaveLength(expected);
    }
    const compact = createWorld({ ...defaultGameOptions(), seed: 405, citySize: 10 }).world;
    expect(Object.keys(compact.policeFleet ?? {})).toHaveLength(
      Math.min(12, Math.max(2, Math.floor(compact.policeIds.length / 3))),
    );
    const legacy = structuredClone(first.world);
    delete legacy.policeFleet;
    const restored = Sim.fromSave(legacy);
    expect(Object.keys(restored.world.policeFleet ?? {})).toHaveLength(12);
  });

  it('boards a two-officer crew, responds in its saved car, parks at the scene, and returns to its station', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 712, citySize: 10 });
    sim.launchWeek();
    const w = sim.world;
    const site = Object.values(w.buildings).find((building) => building.cls === 'commercial' && building.state === 'trading')!;
    const crew = dispatchPoliceFleet(w, {
      desiredOfficers: 2,
      buildingId: site.id,
      lookAt: buildingDoor(w, site),
      durationMinutes: 240,
    });
    expect(crew).toHaveLength(2);
    const lead = crew[0], partner = crew[1];
    const car = w.policeFleet![lead.emergencyResponse!.squadCarKey!]!;
    const station = w.buildings[car.homeStationId];
    expect(partner.emergencyResponse?.squadCarKey).toBe(car.key);
    expect(lead.inVehicle).toBe(false);
    expect(car.state).toBe('boardingStation');
    expect(cityPlanActivity(w, sim.playerGang.id).filter((marker) => marker.kind === 'policeCar'))
      .toHaveLength(Object.keys(w.policeFleet ?? {}).length);

    for (let i = 0; i < 180 && lead.emergencyResponse?.stage === 'approaching'; i++) {
      w.minute++;
      tickBuildingEmergencies(w, sim.rng, 1);
    }
    expect(lead.emergencyResponse?.stage).toBe('working');
    expect(partner.emergencyResponse?.stage).toBe('working');
    expect(lead.inVehicle).toBe(false);
    expect(partner.inVehicle).toBe(false);
    expect(car.state).toBe('parkedScene');
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
    const restoredScene = Sim.fromSave(structuredClone(w)).world;
    expect(restoredScene.policeFleet?.[car.key]?.state).toBe('parkedScene');

    for (let i = 0; i < 240 && lead.emergencyResponse; i++) {
      w.minute++;
      tickBuildingEmergencies(w, sim.rng, 1);
    }
    expect(lead.emergencyResponse).toBeUndefined();
    expect(partner.emergencyResponse).toBeUndefined();
    expect(car.state).toBe('parkedStation');
    expect(lead.buildingId).toBe(station.id);
    expect(partner.buildingId).toBe(station.id);
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
  });
});
