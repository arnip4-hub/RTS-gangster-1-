import { describe, expect, it } from 'vitest';
import { defaultGameOptions, newCampaignOptions } from '../src/app/newGame';
import { projectPoint } from '../src/render/avenueProjection';
import { resolveGaitProfile } from '../src/render/gaitArchetypes';
import { previewActorMotion, previewStreetPosition } from '../src/render/previewActorMotion';
import { createWorld } from '../src/sim/citygen';
import { cityBlockAt, cityStreetInset, hasFootway } from '../src/sim/cityLayout';
import { CELL, PAVEMENT_OFFSET } from '../src/sim/constants';
import { previewPosition, setDestination, stepPerson, walkRoute } from '../src/sim/movement';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { carsAt, crossingBlocked, tickTraffic, trafficContext } from '../src/sim/traffic';
import { TRAM_LENGTH, tramsAt } from '../src/sim/trams';

describe('escorted detainee gait, continuous avenue crosswalks, and tram/truck pedestrian safety', () => {
  it('interpolates escorted detainees smoothly behind the arresting officer with active walk motion and restrained gait', () => {
    const w = createWorld({ ...defaultGameOptions(), seed: 412, citySize: 10 }).world;
    w.phase = 'week';
    w.minute = 600;

    const officer = w.people[w.policeIds[0]!]!;
    const gang = Object.values(w.gangs).find((g) => g.isPlayer)!;
    const suspect = Object.values(w.people).find((p) => p.gangId === gang.id && p.role === 'hood')!;

    officer.status = 'active';
    officer.buildingId = null;
    officer.inVehicle = false;
    officer.pos = { x: 2 * CELL + 12, y: 2 * CELL + PAVEMENT_OFFSET };
    setDestination(w, officer, { x: 2 * CELL + 38, y: 2 * CELL + PAVEMENT_OFFSET });
    expect(officer.path.length).toBeGreaterThan(0);

    suspect.status = 'arrested';
    suspect.buildingId = null;
    suspect.inVehicle = false;
    suspect.dest = null;
    suspect.path = [];
    suspect.pos = { ...officer.pos };
    suspect.custody = {
      crimeId: 1,
      officerId: officer.id,
      arrestedAt: 600,
      reviewAt: 660,
      releaseAt: 2040,
      transport: 'escorted',
    };

    const m01 = previewActorMotion(suspect, 0.1, { x: 0, y: 0, facing: 0, moving: false }, w);
    const m08 = previewActorMotion(suspect, 0.8, { x: 0, y: 0, facing: 0, moving: false }, w);
    const off08 = previewStreetPosition(officer, w, 0.8, { x: 0, y: 0 });
    const sus08 = previewStreetPosition(suspect, w, 0.8, { x: 0, y: 0 });

    expect(m01.moving).toBe(true);
    expect(m08.moving).toBe(true);
    // Walking due east (+X): facing ≈ +π/2, sub-minute X advances smoothly between 0.1 and 0.8
    expect(m01.facing).toBeCloseTo(Math.PI / 2, 3);
    expect(m08.x - m01.x).toBeGreaterThan(0.9);
    expect(sus08.x).toBeCloseTo(m08.x, 6);
    expect(sus08.y).toBeCloseTo(m08.y, 6);
    // Offset 0.68m behind (-X) and 0.30m to the right (-Y when heading +X)
    expect(sus08.x).toBeCloseTo(off08.x - 0.68, 3);
    expect(sus08.y).toBeCloseTo(off08.y - 0.30, 3);

    const gait = resolveGaitProfile(w, suspect);
    expect(gait.swaggerMod).toBeLessThan(0.35);

    // During `scene` handcuffing, detainee stands 0.62m in front of officer facing him without stacking
    suspect.custody.transport = 'scene';
    const sceneMotion = previewActorMotion(suspect, 0.4, { x: 0, y: 0, facing: 0, moving: false }, w);
    const off04 = previewStreetPosition(officer, w, 0.4, { x: 0, y: 0 });
    expect(sceneMotion.moving).toBe(false);
    expect(Math.hypot(sceneMotion.x - off04.x, sceneMotion.y - off04.y)).toBeCloseTo(0.62, 3);
  });

  it('emits one continuous cross leg across Original City avenues and crosses at natural 1:1 visual speed', () => {
    const w = createWorld({ ...newCampaignOptions(), seed: 404 }).world;
    w.phase = 'week';
    w.minute = 600;

    const avenues = w.cityLayout!.original!.avenues;
    const aveCol = avenues.cols[0]!;
    // Find a cross-street row where both blocks flanking the avenue have real pedestrian sidewalks
    let crossRow = 3;
    for (let r = 2; r < w.gridH - 2; r++) {
      if (avenues.rows.includes(r) || avenues.rows.includes(r - 1)) continue;
      const westBlk = cityBlockAt(w, aveCol - 1, r);
      const eastBlk = cityBlockAt(w, aveCol + 1, r);
      if (westBlk && eastBlk && hasFootway(westBlk) && hasFootway(eastBlk)) {
        crossRow = r;
        break;
      }
    }

    const p = Object.values(w.people).find((q) => q.role === 'citizen' && q.status === 'active')!;
    const pad = PAVEMENT_OFFSET + cityStreetInset(w);
    const westSidewalk = { x: aveCol * CELL - pad, y: crossRow * CELL + pad };
    const eastSidewalk = { x: (aveCol + 1) * CELL + pad, y: crossRow * CELL + pad };

    const path = walkRoute(westSidewalk, eastSidewalk, p.id, w);
    const avenueCrossLegs = path.filter((pt) => (pt.cross ?? 0) > CELL);
    expect(avenueCrossLegs).toHaveLength(1);
    expect(avenueCrossLegs[0]!.x).toBeGreaterThan((aveCol + 1) * CELL + 4);

    // Zero unflagged mid-avenue asphalt stops between `aveCol * CELL - 4` and `(aveCol + 1) * CELL + 4`
    const midAsphaltUnflagged = path.filter(
      (pt) => !pt.cross && pt.x > aveCol * CELL - 4 && pt.x < (aveCol + 1) * CELL + 4,
    );
    expect(midAsphaltUnflagged).toHaveLength(0);

    // Step across on open road and verify seamless sub-minute preview + reasonable visual crossing duration
    p.buildingId = null;
    p.inVehicle = false;
    p.pos = { ...westSidewalk };
    p.dest = { ...eastSidewalk };
    p.path = path.map((pt) => ({ ...pt }));

    let minutesTaken = 0;
    while (p.dest && minutesTaken < 40) {
      const startPos = { ...p.pos };
      const halfPreview = previewPosition(p, 0.5, { x: 0, y: 0 }, w);
      const fullPreview = previewPosition(p, 1.0, { x: 0, y: 0 }, w);
      stepPerson(p, 1, undefined, w);
      expect(fullPreview.x).toBeCloseTo(p.pos.x, 5);
      expect(fullPreview.y).toBeCloseTo(p.pos.y, 5);
      if (Math.hypot(p.pos.x - startPos.x, p.pos.y - startPos.y) > 2) {
        expect(halfPreview.x).toBeGreaterThan(Math.min(startPos.x, p.pos.x));
        expect(halfPreview.x).toBeLessThan(Math.max(startPos.x, p.pos.x));
      }
      minutesTaken++;
    }
    expect(p.dest).toBeNull();
    // 25m visual crossing at ~1.8 m/min takes ~15–17 minutes instead of ~37 minutes
    expect(minutesTaken).toBeLessThanOrEqual(19);
  });

  it('halts approaching trams and avenue trucks short of crossing pedestrians, yields at kerbs, and validates w.trams saves', () => {
    const w = createWorld({ ...newCampaignOptions(), seed: 404 }).world;
    w.phase = 'week';
    w.minute = 540; // 09:00 daytime freight trucks & trams active

    // Isolate street pedestrians so only our controlled test pedestrian interacts with the target tram & truck
    for (const person of Object.values(w.people)) {
      if (person.buildingId == null && !person.inVehicle) {
        person.pos = { x: -9000, y: -9000 };
        person.dest = null;
        person.path = [];
      }
    }

    tickTraffic(w);
    expect(w.trams).toBeUndefined();

    // 1. Find a visible tram well clear of map ends
    const initialTrams = tramsAt(w, w.minute);
    const tramIdx = initialTrams.findIndex(
      (t) => t.visible && !t.halted && !t.dwelling && t.along > 200 && t.along < 1200,
    );
    expect(tramIdx).toBeGreaterThanOrEqual(0);
    const tram = initialTrams[tramIdx]!;
    const alongXTram = Math.abs(tram.dx) > 0.5;
    const tramDir = alongXTram ? Math.sign(tram.dx) : Math.sign(tram.dy);

    // Verify kerb yielding (`crossingBlocked`) returns true when this tram is bearing down on the crossing
    const kerbCrossS = (alongXTram ? tram.x : tram.y) + tramDir * 14;
    const aveCenterCoord = alongXTram
      ? Math.floor(tram.y / CELL) * CELL + 0.5 * CELL
      : Math.floor(tram.x / CELL) * CELL + 0.5 * CELL;
    const aveBaseIndex = Math.floor(aveCenterCoord / CELL);
    const ctxBefore = trafficContext(w);
    expect(
      alongXTram
        ? crossingBlocked(ctxBefore, true, aveBaseIndex, kerbCrossS, kerbCrossS, aveCenterCoord)
        : crossingBlocked(ctxBefore, false, aveBaseIndex, kerbCrossS, aveCenterCoord, kerbCrossS),
    ).toBe(true);

    // 2. Place a pedestrian actively crossing the avenue 7.5m ahead of the tram's front bumper
    const walkerForTram = Object.values(w.people).find((p) => p.role === 'citizen' && p.status === 'active')!;
    walkerForTram.buildingId = null;
    walkerForTram.inVehicle = false;
    const frontNose = TRAM_LENGTH * 0.5;
    const pedAheadTram = (alongXTram ? tram.x : tram.y) + tramDir * (frontNose + 6.5);
    if (alongXTram) {
      walkerForTram.pos = { x: pedAheadTram, y: tram.y };
      const farY = (aveBaseIndex + 1) * CELL + 6.9;
      walkerForTram.dest = { x: pedAheadTram, y: farY };
      walkerForTram.path = [{ x: pedAheadTram, y: farY, cross: CELL + 13.8 }];
    } else {
      walkerForTram.pos = { x: tram.x, y: pedAheadTram };
      const farX = (aveBaseIndex + 1) * CELL + 6.9;
      walkerForTram.dest = { x: farX, y: pedAheadTram };
      walkerForTram.path = [{ x: farX, y: pedAheadTram, cross: CELL + 13.8 }];
    }

    // 3. Also pick a moving daytime freight truck and place a crossing pedestrian 5.8m ahead in its lane
    const initialCars = carsAt(w, w.minute);
    const truckIdx = initialCars.findIndex((c) => c.truck && !c.halted);
    expect(truckIdx).toBeGreaterThanOrEqual(0);
    const truck = initialCars[truckIdx]!;
    const walkerForTruck = Object.values(w.people).find(
      (p) => p.role === 'citizen' && p.status === 'active' && p.id !== walkerForTram.id,
    )!;
    walkerForTruck.buildingId = null;
    walkerForTruck.inVehicle = false;
    const pedAheadTruck = truck.s + truck.dir * 5.8;
    if (truck.axisX) {
      walkerForTruck.pos = { x: pedAheadTruck, y: truck.y };
      walkerForTruck.dest = { x: pedAheadTruck, y: truck.y + 6 };
      walkerForTruck.path = [{ x: pedAheadTruck, y: truck.y + 6, cross: 14 }];
    } else {
      walkerForTruck.pos = { x: truck.x, y: pedAheadTruck };
      walkerForTruck.dest = { x: truck.x + 6, y: pedAheadTruck };
      walkerForTruck.path = [{ x: truck.x + 6, y: pedAheadTruck, cross: 14 }];
    }

    tickTraffic(w);

    const haltedTram = tramsAt(w, w.minute)[tramIdx]!;
    const haltedTramMid = tramsAt(w, w.minute + 0.5)[tramIdx]!;
    expect(haltedTram.halted).toBe(true);
    expect(haltedTramMid.x).toBeCloseTo(haltedTram.x, 6);
    expect(haltedTramMid.y).toBeCloseTo(haltedTram.y, 6);
    // Tram front nose stays clear of the pedestrian's body
    const vTram = projectPoint(w, haltedTram);
    const vPedTram = projectPoint(w, walkerForTram.pos);
    const tramCenterDist = Math.hypot(vPedTram.x - vTram.x, vPedTram.y - vTram.y);
    expect(tramCenterDist).toBeGreaterThan(TRAM_LENGTH * 0.5);

    const haltedTruck = carsAt(w, w.minute)[truckIdx]!;
    expect(haltedTruck.halted).toBe(true);
    expect((pedAheadTruck - haltedTruck.s) * haltedTruck.dir).toBeGreaterThan(3.0);

    // Next minute tick records integer delay on `w.trams` and passes strict `validateSaveWorld`
    w.minute++;
    tickTraffic(w);
    expect(w.trams?.delay[tramIdx]).toBe(1);
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
  });
});
