import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { activeHearseDrivers, hearseAt, tickBodyRecovery } from '../src/sim/bodyRecovery';
import { campaignMinute } from '../src/sim/calendar';
import { CELL, WEAPONS } from '../src/sim/constants';
import { killPerson } from '../src/sim/execution';
import { setDestination, stepPerson } from '../src/sim/movement';
import { Sim } from '../src/sim/sim';
import { tickStreetOrders } from '../src/sim/systems/street';
import { roadAheadRoom, trafficContext } from '../src/sim/traffic';
import { MIN_PARKING_GAP, pavementBeside } from '../src/sim/vehicleNavigation';
import { dist } from '../src/sim/world';

afterEach(() => vi.restoreAllMocks());

function compactSim(seed = 6101) {
  const sim = new Sim({
    ...defaultGameOptions(),
    citySize: 10,
    cityLayout: 'classic',
    seed,
    startMoney: 50_000,
  });
  sim.launchWeek();
  return sim;
}

describe('Kill pursuit shout-to-stop & anti-rubber-band firing', () => {
  it('shouts to freeze a walking quarry on approach and fires without oscillating out of range', () => {
    const sim = compactSim(6101);
    const w = sim.world;
    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    const shooter = w.people[team.lieutenantId];

    // Give shooter a pistol (range 22m) and clear other weapons.
    for (const k of Object.keys(gang.weapons) as (keyof typeof gang.weapons)[]) gang.weapons[k] = 0;
    for (const k of Object.keys(team.weapons) as (keyof typeof team.weapons)[]) team.weapons[k] = 0;
    team.weapons.pistol = 1;

    const target = Object.values(w.people).find(
      (p) => p.role === 'citizen' && p.status === 'active' && p.gangId == null,
    )!;
    expect(target).toBeDefined();

    // Place both on the same straight sidewalk leg 28m apart, with target walking away down the block.
    const sidewalk = pavementBeside(w, { x: 2 * CELL + 10, y: 2 * CELL + 1.95 });
    const farEnd = { x: sidewalk.x + 36, y: sidewalk.y };
    shooter.buildingId = null;
    shooter.inVehicle = false;
    delete shooter.vehicleKey;
    shooter.pos = { x: sidewalk.x, y: sidewalk.y };
    shooter.dest = null;
    shooter.path = [];

    target.buildingId = null;
    target.inVehicle = false;
    target.pos = { x: sidewalk.x + 21, y: sidewalk.y };
    setDestination(w, target, farEnd);
    expect(target.dest).not.toBeNull();

    shooter.streetOrder = { type: 'kill', targetPersonId: target.id, pos: null };

    // Force non-lethal misses so we observe multiple consecutive ticks after closing in.
    vi.spyOn(sim.rng, 'chance').mockReturnValue(false);

    // Step 1: shooter closes in, shouts "hold it!", freezing target in shockReaction and firing!
    tickStreetOrders(w, sim.rng, 1);
    expect(target.shockReaction).toBeDefined();
    expect(target.shockReaction?.victimId).toBe(shooter.id);
    expect(target.dest).toBeNull();
    expect(w.messages.some((m) => m.text.includes('hold it!'))).toBe(true);

    // Even if target bolts every tick afterwards, shooter closes inside holdRange and fires EVERY tick without losing range!
    let shotsFired = w.crimes.filter((c) => c.perpetratorId === shooter.id).length;
    for (let tick = 0; tick < 5; tick++) {
      delete target.shockReaction;
      setDestination(w, target, farEnd);
      stepPerson(target, 1, trafficContext(w));
      const beforeCrimes = w.crimes.filter((c) => c.perpetratorId === shooter.id).length;
      tickStreetOrders(w, sim.rng, 1);
      const afterCrimes = w.crimes.filter((c) => c.perpetratorId === shooter.id).length;
      expect(dist(shooter.pos, target.pos)).toBeLessThanOrEqual(WEAPONS.pistol.range);
      expect(afterCrimes).toBeGreaterThan(beforeCrimes);
      shotsFired = afterCrimes;
    }
    expect(shotsFired).toBeGreaterThanOrEqual(5);
  });
});

describe('Coroner hearse & police squad car parking and traffic yielding', () => {
  it('never parks the coroner hearse on top of a crime-scene police car and registers hearse in traffic yielding', () => {
    const sim = compactSim(6202);
    const w = sim.world;
    const gang = sim.playerGang;
    const victim = Object.values(w.people).find(
      (p) => p.role === 'citizen' && p.status === 'active' && p.gangId == null,
    )!;
    const sidewalk = pavementBeside(w, { x: 3 * CELL + 24, y: 3 * CELL + 1.95 });
    victim.buildingId = null;
    victim.inVehicle = false;
    victim.pos = { ...sidewalk };

    // Place an active officer nearby so the body is discovered, police cars dispatch, and hearse is scheduled.
    const officer = w.people[w.policeIds[0]];
    officer.status = 'active';
    officer.buildingId = null;
    officer.inVehicle = false;
    officer.pos = { x: sidewalk.x + 2, y: sidewalk.y };

    killPerson(w, victim, 'shot down in the street', gang.id);
    expect(victim.bodyRecovery).toBeDefined();

    tickBodyRecovery(w);
    expect(victim.bodyRecovery?.hearseRoute?.length).toBeGreaterThan(1);

    const hearseParkSpot = victim.bodyRecovery!.hearseRoute!.at(-1)!;

    // Check against every police squad car (both parked and responding target spots).
    for (const cruiser of Object.values(w.policeFleet ?? {})) {
      if (cruiser.destination) {
        expect(dist(hearseParkSpot, cruiser.destination)).toBeGreaterThanOrEqual(MIN_PARKING_GAP - 1e-4);
      }
      if (cruiser.state === 'parkedScene') {
        expect(dist(hearseParkSpot, cruiser.pos)).toBeGreaterThanOrEqual(MIN_PARKING_GAP - 1e-4);
      }
    }
    for (const p of Object.values(w.people)) {
      if (p.emergencyResponse?.vehicle) {
        const spot = p.emergencyResponse.curbSpot ?? p.emergencyResponse.target;
        expect(dist(hearseParkSpot, spot)).toBeGreaterThanOrEqual(MIN_PARKING_GAP - 1e-4);
      }
    }

    // Advance clock into the hearse's outbound drive and verify trafficContext sees the hearse and cars yield behind it.
    const startAt = victim.bodyRecovery!.hearseStartAt!;
    const arriveAt = victim.bodyRecovery!.hearseArriveAt!;
    w.minute = Math.min(arriveAt - 1, startAt + 1);
    const sample = hearseAt(victim, campaignMinute(w));
    expect(sample).not.toBeNull();
    const hearseDrv = activeHearseDrivers(w);
    expect(hearseDrv.length).toBe(1);

    if (hearseDrv[0].path.length > 0) {
      const nextPt = hearseDrv[0].path[0];
      const dx = nextPt.x - hearseDrv[0].pos.x;
      const dy = nextPt.y - hearseDrv[0].pos.y;
      const len = Math.hypot(dx, dy);
      if (len > 1) {
        const behind = {
          x: hearseDrv[0].pos.x - (dx / len) * 6,
          y: hearseDrv[0].pos.y - (dy / len) * 6,
        };
        const tCtx = trafficContext(w);
        const room = roadAheadRoom(tCtx, behind, nextPt, { id: 99999 });
        expect(room).toBeLessThan(6);
      }
    }
  });
});
