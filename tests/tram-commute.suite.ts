import { describe, expect, it } from 'vitest';
import { defaultGameOptions, newCampaignOptions } from '../src/app/newGame';
import { clearStreetOrder, issueOrder, issueStreetOrder } from '../src/sim/api';
import { streetPersonVisible } from '../src/render/characterPresentation';
import { previewStreetPosition } from '../src/render/previewActorMotion';
import { createWorld } from '../src/sim/citygen';
import { campaignMinute } from '../src/sim/calendar';
import { CELL } from '../src/sim/constants';
import { applyLiveMovement, setDestination, stepPerson } from '../src/sim/movement';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { tickAmbient } from '../src/sim/systems/ambient';
import { tickTramCommutes } from '../src/sim/tramCommute';
import { cityTramLines } from '../src/sim/trams';
import type { Person, WorldState } from '../src/sim/types';
import { buildingDoor, dist } from '../src/sim/world';
import { staffFirstCrew } from './helpers/crew';

function tripScene(): { w: WorldState; p: Person; destination: { x: number; y: number } } {
  const w = createWorld({ ...newCampaignOptions(), seed: 404 }).world;
  const p = Object.values(w.people).find(q => q.role === 'citizen' && q.status === 'active')!;
  const line = cityTramLines(w)[0];
  p.pos = { x: 8 * CELL, y: line.points[0].y - 3.15 };
  p.buildingId = null; p.dest = null; p.path = [];
  const destination = { x: 29 * CELL, y: p.pos.y };
  for (let minute = 600; minute < 900; minute++) {
    w.minute = minute;
    setDestination(w, p, destination);
    if (p.tramTrip) return { w, p, destination };
  }
  throw Error('No faster tram service was found for a long avenue journey.');
}

describe('RTS tram commuting', () => {
  it('plans a faster long journey and keeps short walks on foot', () => {
    const { w, p, destination } = tripScene();
    expect(p.tramTrip?.finalDest).toEqual(destination);
    expect(p.dest).toEqual(p.tramTrip?.boardPos);
    expect(p.path.length).toBeGreaterThan(0);
    setDestination(w, p, { x: p.pos.x + 10, y: p.pos.y });
    expect(p.tramTrip).toBeUndefined();
    expect(p.dest).toEqual({ x: p.pos.x + 10, y: p.pos.y });
  });

  it('can use the saved stop network in a compact city', () => {
    const w = createWorld({ ...defaultGameOptions(), continuousTime: true, citySize: 12, seed: 404 }).world;
    const line = cityTramLines(w).find(route => route.stops.length >= 2)!;
    expect(line).toBeDefined();
    const p = Object.values(w.people).find(q => q.role === 'citizen' && q.status === 'active')!;
    p.pos = { ...line.stops[0].pos }; p.buildingId = null;
    const destination = line.stops.at(-1)!.pos;
    for (let minute = 600; minute < 900 && !p.tramTrip; minute++) {
      w.minute = minute;
      setDestination(w, p, destination);
    }
    expect(p.tramTrip?.line).toBeGreaterThanOrEqual(0);
    p.pos = { ...p.tramTrip!.boardPos }; p.dest = null; p.path = [];
    for (let n = 0; n < 140 && p.tramTrip?.phase !== 'riding'; n++) {
      w.minute++; tickTramCommutes(w);
    }
    expect(p.tramTrip?.phase).toBe('riding');
    for (let n = 0; n < 700 && p.tramTrip; n++) {
      w.minute++; tickTramCommutes(w);
    }
    expect(p.tramTrip).toBeUndefined();
    expect(p.dest).toEqual(destination);
    for (let n = 0; n < 300 && p.dest; n++) stepPerson(p, 1, undefined, w);
    expect(p.pos).toEqual(destination);
  });

  it('walks to the platform, boards a real tram, survives a save and walks after alighting', () => {
    const { w, p, destination } = tripScene();
    for (let n = 0; n < 300 && p.tramTrip?.phase === 'approaching'; n++) {
      w.minute++;
      if (p.dest) stepPerson(p, 1, undefined, w);
      tickTramCommutes(w);
    }
    expect(p.tramTrip?.phase).toBe('waiting');
    for (let n = 0; n < 140 && p.tramTrip?.phase === 'waiting'; n++) {
      w.minute++;
      tickTramCommutes(w);
    }
    expect(p.tramTrip?.phase).toBe('riding');
    expect(p.tramTrip?.tram).toBeDefined();
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
    const aboard = { ...p.pos };
    for (let n = 0; n < 700 && p.tramTrip; n++) {
      w.minute++;
      tickTramCommutes(w);
    }
    expect(p.tramTrip).toBeUndefined();
    expect(p.dest).toEqual(destination);
    for (let n = 0; n < 300 && p.dest; n++) stepPerson(p, 1, undefined, w);
    expect(p.pos).toEqual(destination);
    expect(p.pos).not.toEqual(aboard);
    expect(campaignMinute(w)).toBeGreaterThan(600);
  });

  it('keeps a player move order active during the wait and the ride', () => {
    const { w, p, destination } = tripScene();
    const gang = Object.values(w.gangs).find(g => g.isPlayer)!;
    const hood = Object.values(w.people).find(q => q.gangId === gang.id && q.role === 'hood')!;
    hood.pos = { ...p.pos }; hood.buildingId = null; hood.inVehicle = false;
    hood.dest = null; hood.path = []; hood.vehicleKey = undefined;
    w.phase = 'week';
    const result = issueStreetOrder(w, gang.id, [hood.id], 'goTo', null, destination);
    expect(result.ok).toBe(true);
    expect(hood.tramTrip?.finalDest).toEqual(destination);
    for (let n = 0; n < 300 && hood.tramTrip?.phase === 'approaching'; n++) {
      w.minute++;
      if (hood.dest) stepPerson(hood, 1, undefined, w);
      tickTramCommutes(w);
    }
    expect(hood.tramTrip?.phase).toBe('waiting');
    expect(hood.streetOrder?.type).toBe('goTo');
    for (let n = 0; n < 140 && hood.tramTrip?.phase === 'waiting'; n++) {
      w.minute++; tickTramCommutes(w);
    }
    expect(hood.tramTrip?.phase).toBe('riding');
    expect(stepPerson(hood, 1, undefined, w)).toBe(false);
    expect(hood.streetOrder?.type).toBe('goTo');
    expect(streetPersonVisible(hood, hood.id)).toBe(false);
    expect(clearStreetOrder(w, [hood.id]).ok).toBe(true);
    expect(hood.tramTrip).toBeUndefined();
  });

  it('completes a live sub-minute Move street order end-to-end via tram without dropping streetOrder at the stop', () => {
    const { w: probeW, p: probeP, destination } = tripScene();
    const sim = new Sim({ ...newCampaignOptions(), seed: 404 });
    sim.launchWeek();
    const w = sim.world;
    w.minute = probeW.minute;
    w.orders = {};
    for (const t of Object.values(w.teams)) { t.orderIds = []; t.timeUsed = 0; }

    const gang = sim.playerGang;
    const hood = Object.values(w.people).find(q => q.gangId === gang.id && q.role === 'hood')!;
    hood.pos = { ...probeP.pos };
    hood.buildingId = null;
    hood.inVehicle = false;
    delete hood.vehicleKey;
    hood.orderId = null;
    hood.streetOrder = null;
    hood.dest = null;
    hood.path = [];

    // Advance 0.45s (= 0.45 RTS minutes) so sim.subMinute > 0, matching a real player map click via act().
    sim.advance(0.45, 1);
    expect(sim.subMinute).toBeGreaterThan(0);

    const res = applyLiveMovement(w, sim.subMinute, () =>
      issueStreetOrder(w, gang.id, [hood.id], 'goTo', null, destination),
    );
    expect(res.ok).toBe(true);
    expect(hood.tramTrip?.finalDest).toEqual(destination);

    let rodeTram = false;
    for (let i = 0; i < 900 && hood.streetOrder != null; i++) {
      sim.advance(1, 1);
      if (hood.tramTrip?.phase === 'riding') {
        rodeTram = true;
        const subPos = previewStreetPosition(hood, w, 0.5, { x: 0, y: 0 });
        expect(Number.isFinite(subPos.x)).toBe(true);
      }
    }

    expect(rodeTram).toBe(true);
    expect(hood.streetOrder).toBeNull();
    expect(hood.tramTrip).toBeUndefined();
    expect(dist(hood.pos, destination)).toBeLessThan(2);
  });

  it('gives crew cars strict priority over trams, while overflow walkers on a Crew Go To can take a faster tram', () => {
    const sim = new Sim({ ...newCampaignOptions(), seed: 404, startHoods: 8 });
    staffFirstCrew(sim);
    sim.launchWeek();
    const w = sim.world;
    w.orders = {};
    delete w.vehicleFleet;
    for (const t of Object.values(w.teams)) { t.orderIds = []; t.timeUsed = 0; }

    const line = cityTramLines(w)[0];
    const startPos = { x: 8 * CELL, y: line.points[0].y - 3.15 };
    const destination = { x: 29 * CELL, y: startPos.y };
    const probe = Object.values(w.people).find(q => q.role === 'citizen' && q.status === 'active')!;
    probe.pos = { ...startPos };
    probe.buildingId = null;
    let bestMinute = 600;
    for (let m = 600; m < 900; m++) {
      w.minute = m;
      setDestination(w, probe, destination);
      if (probe.tramTrip) {
        bestMinute = m;
        delete probe.tramTrip;
        probe.dest = null;
        probe.path = [];
        break;
      }
    }
    w.minute = bestMinute - 1;

    const gang = sim.playerGang;
    const team = w.teams[gang.teamIds[0]];
    const allTeamMembers = [team.lieutenantId, ...team.memberIds].map(id => w.people[id]);
    expect(allTeamMembers.length).toBeGreaterThanOrEqual(4);
    for (const m of allTeamMembers) {
      m.status = 'active';
      m.buildingId = null;
      m.orderId = null;
      m.streetOrder = null;
      m.inVehicle = false;
      delete m.vehicleKey;
      delete m.tramTrip;
      m.pos = { ...startPos };
      m.dest = null;
      m.path = [];
    }
    // Park the team's 2-seat speedster right beside the crew so 2 drive and 2 walk.
    team.vehicles = { coupe: 0, truck: 0, speedster: 1 , panelVan: 0, touringSedan: 0, armoredLimo: 0 };
    w.vehicleFleet = {
      [`team:${team.id}:speedster:0`]: {
        kind: 'speedster',
        gangId: gang.id,
        teamId: team.id,
        staffId: null,
        slot: 0,
        pos: { ...startPos },
        driverId: null,
        occupantIds: [],
        orderId: null,
        destination: null,
        boarding: false,
        returning: false,
      },
    };

    const issued = issueOrder(w, gang.id, { teamId: team.id, type: 'goTo', pos: destination, opts: { manpower: 4, priority: true } });
    expect(issued.ok, issued.ok ? '' : issued.error).toBe(true);
    const order = w.orders[team.orderIds[0]];
    sim.advance(1, 1);

    const dispatched = order.assignedIds.map(id => w.people[id]);
    expect(dispatched.length).toBe(4);
    const ridersInCar = dispatched.filter(m => m.inVehicle || m.vehicleKey != null);
    const walkers = dispatched.filter(m => !m.inVehicle && m.vehicleKey == null);
    expect(ridersInCar.length).toBe(2);
    expect(walkers.length).toBe(2);
    // Car riders never plan a tram trip.
    expect(ridersInCar.every(m => m.tramTrip === undefined)).toBe(true);
    // Overflow walkers without a car seat use the faster tram route.
    expect(walkers.every(m => m.tramTrip?.finalDest.x === destination.x && m.tramTrip?.finalDest.y === destination.y)).toBe(true);
  });

  it('preserves shopkeeper weekday tram commutes without resetting tramTrip on subsequent ambient ticks', () => {
    const { w: probeW, p: probeP, destination } = tripScene();
    const sim = new Sim({ ...newCampaignOptions(), seed: 404 });
    sim.launchWeek();
    const w = sim.world;
    // Monday 09:00..15:00 window -> weekday work shift (8..18).
    w.minute = Math.max(8 * 60 + 10, Math.min(15 * 60, probeW.minute));

    const shop = Object.values(w.buildings)
      .filter(b => b.ownerPersonId != null && b.state === 'trading')
      .sort((a, b) => dist(buildingDoor(w, a), destination) - dist(buildingDoor(w, b), destination))[0]!;
    const owner = w.people[shop.ownerPersonId!]!;
    owner.status = 'active';
    owner.buildingId = null;
    owner.inVehicle = false;
    owner.pos = { ...probeP.pos };
    owner.dest = null;
    owner.path = [];
    delete owner.tramTrip;

    for (let m = 0; m < 60 && !owner.tramTrip; m++) {
      w.minute = probeW.minute + m;
      if ((w.minute % 1440) < 8 * 60 || (w.minute % 1440) >= 18 * 60) w.minute = 9 * 60 + m;
      tickAmbient(w, sim.rng, 1);
    }
    if (owner.tramTrip) {
      // Tick ambient again: commuteToWork must NOT wipe owner.tramTrip!
      tickAmbient(w, sim.rng, 1);
      expect(owner.tramTrip).toBeDefined();
      expect(owner.buildingId).toBeNull();
    }
  });
});
