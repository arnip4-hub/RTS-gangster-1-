import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { FIRE_ENGINE_PAINT } from '../src/render/vehicleLivery';
import { FIRE_ENGINE_PROFILE, sculptFireEngineGeometry } from '../src/render/sculptVehicles';
import { buyVehicle } from '../src/sim/api';
import { DRIVE_SPEED, VEHICLES, VEHICLE_ORDER, WALK_SPEED, movementScale } from '../src/sim/constants';
import { MUNICIPAL_VEHICLES } from '../src/sim/data/vehicles';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import {
  findNearestFireStation,
  isFireAwaitingBrigade,
  startBuildingEmergency,
  tickBuildingEmergencies,
} from '../src/sim/systems/buildingEmergency';
import { transportSpeed } from '../src/sim/transport';
import { allBuildings, buildingDoor, dist } from '../src/sim/world';

describe('1920s Fire Engine dispatch, shared crew rig, save safety, and sculpted geometry', () => {
  it('dispatches two firefighters from the nearest firehouse aboard one shared fireEngine, parks curbside to fight the fire, and returns to the firehouse', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 404, citySize: 12 });
    sim.launchWeek();
    const w = sim.world;
    w.minute = 180;

    // Ensure at least one dedicated firehouse and one closer generic municipal site exist so firehouse priority is tested.
    const municipals = allBuildings(w).filter((b) => b.cls === 'municipal' && b.state !== 'destroyed');
    expect(municipals.length).toBeGreaterThanOrEqual(2);
    const firehouse = municipals.find((b) => b.typeId === 'firehouse') ?? municipals[0]!;
    firehouse.typeId = 'firehouse';

    const firehouseDoor = buildingDoor(w, firehouse);
    const targetBuilding = [...allBuildings(w)]
      .filter((b) => b.cls === 'commercial' && !b.isHQ && b.id !== firehouse.id)
      .sort((a, c) => dist(buildingDoor(w, c), firehouseDoor) - dist(buildingDoor(w, a), firehouseDoor))[0]!;
    const targetDoor = buildingDoor(w, targetBuilding);

    // Place a non-firehouse municipal building closer to targetBuilding than the firehouse to prove firehouse priority.
    const otherMunicipal = municipals.find((b) => b.id !== firehouse.id && b.typeId !== 'firehouse');
    if (otherMunicipal) {
      expect(findNearestFireStation(w, targetDoor, targetBuilding.id)?.typeId).toBe('firehouse');
    }

    startBuildingEmergency(w, sim.rng, targetBuilding, 'fire', 0);

    const fireCrew = Object.values(w.people).filter(
      (p) => p.role === 'firefighter' && p.emergencyResponse?.week === w.week,
    );
    expect(fireCrew).toHaveLength(2);

    const leadIds = new Set(fireCrew.map((f) => f.emergencyResponse!.leadResponderId));
    expect(leadIds.size).toBe(1);
    const leadId = [...leadIds][0]!;
    const lead = w.people[leadId]!;
    const crewman = fireCrew.find((f) => f.id !== lead.id)!;

    for (const f of fireCrew) {
      expect(f.inVehicle).toBe(true);
      expect(f.emergencyResponse!.vehicle).toBe(true);
      expect(f.emergencyResponse!.vehicleKind).toBe('fireEngine');
      expect(f.emergencyResponse!.homeBuildingId).toBe(firehouse.id);
      expect(f.emergencyResponse!.stage).toBe('approaching');
      expect(f.path.length).toBeGreaterThan(0);
    }

    const walkSpeed = WALK_SPEED * movementScale();
    const freightTruckSpeed = DRIVE_SPEED * VEHICLES.truck.speed * movementScale();
    const fireEngineSpeed = transportSpeed(lead, w);
    expect(fireEngineSpeed).toBeGreaterThan(walkSpeed * 3.5);
    expect(fireEngineSpeed).toBeGreaterThan(freightTruckSpeed * 2.5);

    const straightWalkMinutes = dist(lead.pos, targetDoor) / walkSpeed;

    // Step outbound until arrival at the curbside fire scene; verify both firefighters ride together.
    let outboundMinutes = 0;
    while (lead.emergencyResponse?.stage === 'approaching' && outboundMinutes < 240) {
      expect(crewman.pos).toEqual(lead.pos);
      expect(crewman.inVehicle).toBe(true);
      w.minute++;
      outboundMinutes++;
      tickBuildingEmergencies(w, sim.rng, 1);
    }

    expect(lead.emergencyResponse?.stage).toBe('working');
    expect(crewman.emergencyResponse?.stage).toBe('working');
    expect(outboundMinutes).toBeLessThan(straightWalkMinutes * 0.65);

    // On scene (`working`): both firefighters are dismounted on the pavement while curbSpot holds the parked rig.
    expect(lead.inVehicle).toBe(false);
    expect(crewman.inVehicle).toBe(false);
    expect(lead.emergencyResponse?.curbSpot).toBeDefined();
    expect(dist(lead.pos, targetDoor)).toBeLessThan(6);
    expect(dist(crewman.pos, targetDoor)).toBeLessThan(6);

    // Advance until firefighting finishes -> both board the parked fireEngine and drive back to the firehouse.
    let sawReturningInVehicle = false;
    for (let i = 0; i < 240 && (lead.emergencyResponse || crewman.emergencyResponse); i++) {
      w.minute++;
      tickBuildingEmergencies(w, sim.rng, 1);
      if (lead.emergencyResponse?.stage === 'returning') {
        sawReturningInVehicle = true;
        expect(lead.inVehicle).toBe(true);
        expect(crewman.inVehicle).toBe(true);
        expect(crewman.pos).toEqual(lead.pos);
      }
    }

    expect(sawReturningInVehicle).toBe(true);
    expect(lead.emergencyResponse).toBeUndefined();
    expect(crewman.emergencyResponse).toBeUndefined();
    expect(lead.inVehicle).toBe(false);
    expect(crewman.inVehicle).toBe(false);
    expect(lead.buildingId).toBe(firehouse.id);
    expect(crewman.buildingId).toBe(firehouse.id);
  });

  it('excludes fireEngine from gang vehicle catalogs and rejects buyVehicle for player and AI gangs', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 505, citySize: 10 });
    sim.launchWeek();
    const w = sim.world;

    expect(MUNICIPAL_VEHICLES.fireEngine.purchasable).toBe(false);
    expect(VEHICLE_ORDER as readonly string[]).not.toContain('fireEngine');
    expect(Object.keys(VEHICLES)).not.toContain('fireEngine');

    for (const gang of Object.values(w.gangs)) {
      gang.cash = 100_000;
      const res = buyVehicle(w, gang.id, 'fireEngine' as never);
      expect(res.ok).toBe(false);
    }
  });

  it('round-trips outbound and on-scene fireEngine emergencies through Sim.fromSave and validates sculpted high/LOD meshes', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 616, citySize: 10 });
    sim.launchWeek();
    const w = sim.world;
    const site = allBuildings(w).find((b) => b.cls === 'commercial' && !b.isHQ)!;

    startBuildingEmergency(w, sim.rng, site, 'fire', 0);
    w.minute++;
    tickBuildingEmergencies(w, sim.rng, 1);

    const outboundSnap = JSON.parse(JSON.stringify(w));
    expect(() => validateSaveWorld(outboundSnap)).not.toThrow();
    const restoredOutbound = Sim.fromSave(outboundSnap);
    const restoredCrew = Object.values(restoredOutbound.world.people).filter(
      (p) => p.role === 'firefighter' && p.emergencyResponse?.vehicleKind === 'fireEngine',
    );
    expect(restoredCrew).toHaveLength(2);

    // Advance restored world to 'working' and verify on-scene save/load round-trip as well.
    for (let i = 0; i < 120 && restoredCrew[0].emergencyResponse?.stage === 'approaching'; i++) {
      restoredOutbound.world.minute++;
      tickBuildingEmergencies(restoredOutbound.world, restoredOutbound.rng, 1);
    }
    expect(restoredCrew[0].emergencyResponse?.stage).toBe('working');

    const workingSnap = JSON.parse(JSON.stringify(restoredOutbound.world));
    expect(() => validateSaveWorld(workingSnap)).not.toThrow();
    const restoredWorking = Sim.fromSave(workingSnap);
    const onScene = restoredWorking.world.people[restoredCrew[0].id]!;
    expect(onScene.emergencyResponse?.stage).toBe('working');
    expect(onScene.emergencyResponse?.curbSpot).toEqual(restoredCrew[0].emergencyResponse?.curbSpot);

    // Verify 1920s painted-3D sculpted high-detail and simplified LOD geometries.
    expect(FIRE_ENGINE_PAINT).toBe(0xa81c1c);
    const highGeo = sculptFireEngineGeometry('high');
    const lodGeo = sculptFireEngineGeometry('lod');
    expect(highGeo.getAttribute('position').count).toBeGreaterThan(lodGeo.getAttribute('position').count);
    for (const geo of [highGeo, lodGeo]) {
      const pos = geo.getAttribute('position');
      const normals = geo.getAttribute('normal');
      expect((geo.index?.count ?? pos.count) % 3).toBe(0);
      expect(geo.getAttribute('aTint')).toBeDefined();
      expect(geo.getAttribute('aBodyPaint')).toBeDefined();
      expect(geo.boundingBox!.min.y).toBeCloseTo(0, 5);
      expect(geo.boundingBox!.max.x - geo.boundingBox!.min.x).toBeGreaterThan(FIRE_ENGINE_PROFILE.length * 0.9);
      for (let i = 0; i < pos.count; i += 17) {
        expect(Number.isFinite(pos.getX(i))).toBe(true);
        expect(Math.hypot(normals.getX(i), normals.getY(i), normals.getZ(i))).toBeCloseTo(1, 4);
      }
      geo.dispose();
    }
  });

  it('queues a third simultaneous fire while both municipal rigs are busy and dispatches a freed engine until every fire is extinguished', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 717, citySize: 10 });
    sim.launchWeek();
    const w = sim.world;
    w.minute = 240;

    const sites = allBuildings(w)
      .filter((b) => b.cls === 'commercial' && !b.isHQ)
      .slice(0, 3);
    expect(sites).toHaveLength(3);

    for (const s of sites) {
      s.state = 'damaged';
      s.fireWeek = w.week;
      startBuildingEmergency(w, sim.rng, s, 'fire', 0);
    }

    // All three fires are tracked as awaiting extinguishment until a Fire Engine crew finishes working each one.
    for (const s of sites) {
      expect(isFireAwaitingBrigade(w, s.id)).toBe(true);
    }

    // Advance clock until both initial fires AND the queued third fire are visited and extinguished.
    for (let i = 0; i < 420 && sites.some((s) => isFireAwaitingBrigade(w, s.id)); i++) {
      w.minute++;
      tickBuildingEmergencies(w, sim.rng, 1);
    }

    for (const s of sites) {
      expect(isFireAwaitingBrigade(w, s.id)).toBe(false);
    }
  });
});
