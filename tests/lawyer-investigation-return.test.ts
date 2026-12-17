import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { assignStaffVehicle, bribeOfficial, hireRecruit } from '../src/sim/api';
import { Sim } from '../src/sim/sim';
import { RTS_MINUTES_PER_SECOND as MINUTES_PER_SECOND } from '../src/sim/constants';

const tick = (sim: Sim) => sim.advance(1 / MINUTES_PER_SECOND, 1);

describe('kerbside boarding of a parked staff car', () => {
  it('the lawyer boards his parked car right after the visit instead of oscillating on the pavement', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 404, citySize: 10, startMoney: 500_000 });
    const w = sim.world, gang = sim.playerGang;
    w.orders = {}; w.specialistJobs = {};
    const lawyer = Object.values(w.people).find(p => p.role === 'lawyer' && p.gangId == null)!;
    expect(hireRecruit(w, gang.id, lawyer.id, 'pool').ok).toBe(true);
    gang.vehicles.coupe++;
    expect(assignStaffVehicle(w, gang.id, 'lawyer', 'coupe').ok).toBe(true);
    expect(bribeOfficial(w, gang.id, w.policeChiefId).ok).toBe(true);
    const job = Object.values(w.specialistJobs!).find(j => j.actorId === lawyer.id)!;
    sim.launchWeek();
    for (let i = 0; i < 3000 && job.state !== 'done'; i++) tick(sim);
    expect(job.state).toBe('done');
    let boarded = false;
    for (let i = 0; i < 30 && !boarded; i++) { tick(sim); boarded = lawyer.inVehicle || lawyer.buildingId != null; }
    expect(boarded).toBe(true);
    for (let i = 0; i < 400 && lawyer.dest != null; i++) tick(sim);
    expect(lawyer.inVehicle).toBe(false);
    expect(lawyer.buildingId).not.toBeNull();
  });
});




