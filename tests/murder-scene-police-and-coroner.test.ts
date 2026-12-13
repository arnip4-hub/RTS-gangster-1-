import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { defaultGameOptions } from '../src/app/newGame';
import { DeathMarks, drapedSheetGeometry } from '../src/render/deathMarks';
import { coronerPickupAt, hearseAt, tickBodyRecovery } from '../src/sim/bodyRecovery';
import { campaignMinute } from '../src/sim/calendar';
import { RTS_MINUTES_PER_SECOND } from '../src/sim/constants';
import { recordCrime, tickWitnessReports } from '../src/sim/events';
import { killPerson } from '../src/sim/execution';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import { tickBuildingEmergencies } from '../src/sim/systems/buildingEmergency';
import { tickLaw } from '../src/sim/systems/law';
import { buildingDoor, dist } from '../src/sim/world';

describe('Murder scene: parked police cars, upward-lit coroner sheet, and hearse body pickup', () => {
  it('drapedSheetGeometry winds every triangle CCW (+Y face normal) with FrontSide so it never renders as a black box', () => {
    const geo = drapedSheetGeometry();
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
    const idx = geo.getIndex()!;
    expect(idx).toBeTruthy();

    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    const faceN = new THREE.Vector3();

    let upwardFaces = 0;
    for (let i = 0; i < idx.count; i += 3) {
      a.fromBufferAttribute(pos, idx.getX(i));
      b.fromBufferAttribute(pos, idx.getX(i + 1));
      c.fromBufferAttribute(pos, idx.getX(i + 2));
      e1.subVectors(b, a);
      e2.subVectors(c, a);
      faceN.crossVectors(e1, e2);
      if (faceN.lengthSq() > 1e-10) {
        // Every non-degenerate triangle MUST face upward (+Y) when viewed from above!
        expect(faceN.y).toBeGreaterThan(0);
        upwardFaces++;
      }
    }
    expect(upwardFaces).toBeGreaterThan(100);

    for (let v = 0; v < norm.count; v++) {
      expect(norm.getY(v)).toBeGreaterThan(0);
    }

    const marks = new DeathMarks(4);
    try {
      const sheetMesh = marks.group.children[0] as THREE.InstancedMesh;
      const mat = sheetMesh.material as THREE.MeshStandardMaterial;
      expect(mat.side).toBe(THREE.FrontSide);
      expect(mat.color.r).toBeGreaterThan(0.8);
      expect(mat.color.g).toBeGreaterThan(0.8);
      expect(mat.color.b).toBeGreaterThan(0.75);
    } finally {
      marks.dispose();
    }
    geo.dispose();
  });

  it('dispatches 4 police officers by car who park along the kerb, hold a 4-man cordon until the hearse collects the body, and only then re-board to leave', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 404, citySize: 10 });
    sim.launchWeek();
    const w = sim.world;
    const killer = w.people[sim.playerGang.teamIds.map((id) => w.teams[id].lieutenantId)[0]];
    const shop = Object.values(w.buildings).find((b) => b.cls === 'commercial' && b.state === 'trading')!;
    const scenePos = buildingDoor(w, shop);
    killer.pos = { ...scenePos };

    // Place a civilian witness right beside the scene and police far enough away to drive.
    const witness = Object.values(w.people).find(
      (p) => p.role === 'citizen' && p.status === 'active' && p.id !== killer.id,
    )!;
    witness.buildingId = null;
    witness.inVehicle = false;
    witness.pos = { x: scenePos.x + 3, y: scenePos.y };

    const farShop = Object.values(w.buildings).find(
      (b) => b.id !== shop.id && dist(buildingDoor(w, b), scenePos) > 160,
    )!;
    for (const id of w.policeIds) {
      const cop = w.people[id];
      cop.buildingId = null;
      cop.inVehicle = false;
      cop.pos = { ...buildingDoor(w, farShop) };
      delete cop.emergencyResponse;
      delete cop.policeTask;
    }

    const victim = Object.values(w.people).find(
      (p) => p.role === 'citizen' && p.status === 'active' && p.id !== witness.id,
    )!;
    victim.buildingId = null;
    victim.inVehicle = false;
    victim.pos = { ...scenePos };
    killPerson(w, victim, 'gunned down');

    const crime = recordCrime(w, sim.rng, {
      gangId: sim.playerGang.id,
      perpetratorId: killer.id,
      type: 'streetKill',
      pos: scenePos,
      victimId: victim.id,
      severity: 10,
      isPublic: true,
    });

    // Advance until witness report dispatches the 4-officer homicide detail by car.
    for (let m = 0; m < 45 && !w.policeIds.some((id) => w.people[id].emergencyResponse?.crimeId === crime.id); m++) {
      w.minute++;
      tickWitnessReports(w);
    }
    const squad = w.policeIds
      .map((id) => w.people[id])
      .filter((p) => p.emergencyResponse?.crimeId === crime.id);
    expect(squad).toHaveLength(4);
    expect(squad.every((p) => p.inVehicle)).toBe(true);

    // Step until all 4 officers arrive at the scene, park in non-overlapping kerb spots, and step out onto the sidewalk.
    for (let m = 0; m < 140 && squad.some((p) => p.emergencyResponse?.stage === 'approaching'); m++) {
      w.minute++;
      tickBuildingEmergencies(w, sim.rng, 1);
      tickBodyRecovery(w);
    }
    expect(squad.every((p) => p.emergencyResponse?.stage === 'working')).toBe(true);
    expect(squad.every((p) => !p.inVehicle)).toBe(true);
    expect(squad.every((p) => p.emergencyResponse?.curbSpot != null)).toBe(true);

    // Two physical cars carry the four-person response; each car's officers share one curb spot.
    const carKeys = [...new Set(squad.map((officer) => officer.emergencyResponse!.squadCarKey))];
    expect(carKeys).toHaveLength(2);
    for (const key of carKeys) {
      expect(squad.filter((officer) => officer.emergencyResponse!.squadCarKey === key)).toHaveLength(2);
    }
    for (let i = 0; i < carKeys.length; i++) {
      for (let j = i + 1; j < carKeys.length; j++) {
        expect(dist(w.policeFleet![carKeys[i]!]!.pos, w.policeFleet![carKeys[j]!]!.pos)).toBeGreaterThanOrEqual(5);
      }
    }
    expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();

    // Ensure body recovery has scheduled the coroner hearse.
    tickBodyRecovery(w);
    expect(victim.bodyRecovery?.coveredAt).toBeDefined();
    const collectedAt = victim.bodyRecovery!.collectedAt!;
    expect(collectedAt).toBeGreaterThan(campaignMinute(w));

    // Step right up to 1 minute BEFORE `collectedAt`: ALL 4 officers MUST still be holding the scene (`stage === 'working'`)!
    while (campaignMinute(w) < collectedAt - 1) {
      w.minute++;
      tickBuildingEmergencies(w, sim.rng, 1);
      tickBodyRecovery(w);
    }
    expect(squad.every((p) => p.emergencyResponse?.stage === 'working')).toBe(true);
    expect(squad.every((p) => !p.inVehicle)).toBe(true);

    // Step past `collectedAt + 1` (body has been picked up by the hearse!) and let the 4 officers walk back to their squad cars & drive away.
    for (let m = 0; m < 15 && squad.some((p) => p.emergencyResponse?.stage === 'working'); m++) {
      w.minute++;
      tickBuildingEmergencies(w, sim.rng, 1);
    }
    expect(
      squad.every((p) => !p.emergencyResponse || (p.emergencyResponse.stage === 'returning' && p.inVehicle)),
    ).toBe(true);

    // Also verify case investigator (`policeTask`) keeps `parkedCarPos` while working on foot!
    for (let m = 0; m < 60; m++) {
      sim.advance(1 / RTS_MINUTES_PER_SECOND, 1);
      const taskCop = w.policeIds
        .map((id) => w.people[id])
        .find((p) => p.policeTask && p.policeTask.phase === 'working' && p.policeTask.parkedCarPos != null);
      if (taskCop) {
        expect(taskCop.inVehicle).toBe(false);
        expect(taskCop.policeTask?.parkedCarPos).toBeDefined();
        expect(() => validateSaveWorld(structuredClone(w))).not.toThrow();
        break;
      }
      tickLaw(w, sim.rng);
    }
  });

  it('steps 2 coroner attendants out of the hearse, lifts and carries the draped sheet into the rear doors, and re-boards before departure', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 409, citySize: 10 });
    sim.launchWeek();
    const w = sim.world;
    const victim = Object.values(w.people).find((p) => p.role === 'citizen' && p.status === 'active')!;
    const officer = w.people[w.policeIds[0]];
    const shop = Object.values(w.buildings).find((b) => b.cls === 'commercial' && b.state === 'trading')!;
    const door = buildingDoor(w, shop);

    victim.buildingId = null;
    victim.inVehicle = false;
    victim.pos = { ...door };
    officer.buildingId = null;
    officer.inVehicle = false;
    officer.pos = { x: door.x + 1.5, y: door.y };

    killPerson(w, victim, 'shot on sidewalk');
    tickBodyRecovery(w);

    const rec = victim.bodyRecovery!;
    expect(rec.coveredAt).toBeDefined();
    expect(rec.hearseArriveAt).toBeDefined();
    expect(rec.collectedAt).toBeGreaterThan(rec.hearseArriveAt! + 5);

    const arrive = rec.hearseArriveAt!;
    const collect = rec.collectedAt!;
    const span = collect - arrive;
    const hearse = hearseAt(victim, arrive + span * 0.5)!;
    expect(hearse).toBeTruthy();

    // Before arrival: no attendants out on street.
    expect(coronerPickupAt(victim, arrive - 0.5)).toBeNull();

    // Phase 1 (walking from hearse to corpse): 2 walking attendants, sheet still on ground.
    const p1 = coronerPickupAt(victim, arrive + span * 0.15)!;
    expect(p1.attendants).toHaveLength(2);
    expect(p1.attendants.every((a) => a.walking && !a.carrying)).toBe(true);
    expect(p1.sheetLiftY).toBe(0);
    expect(p1.sheetLoaded).toBe(false);

    // Phase 3 (carrying draped body to rear doors of hearse): both attendants carrying, sheet lifted & moving toward hearse.
    const p3 = coronerPickupAt(victim, arrive + span * 0.68)!;
    expect(p3.attendants.every((a) => a.walking && a.carrying)).toBe(true);
    expect(p3.sheetLiftY).toBeGreaterThan(0.45);
    expect(p3.sheetLoaded).toBe(false);
    expect(dist(p3.sheetPos, hearse.pos)).toBeLessThan(dist(victim.pos, hearse.pos) + 0.5);

    // Phase 4 (sheet loaded inside hearse; attendants walking back into cab): DeathMarks hides loaded sheet smoothly!
    const p4 = coronerPickupAt(victim, arrive + span * 0.93)!;
    expect(p4.sheetLoaded).toBe(true);

    const marks = new DeathMarks(8);
    try {
      w.minute = (arrive + span * 0.68) - (w.week - 1) * 10080;
      marks.update(w);
      expect((marks.group.children[0] as THREE.InstancedMesh).count).toBe(1);

      w.minute = (arrive + span * 0.93) - (w.week - 1) * 10080;
      marks.update(w);
      expect((marks.group.children[0] as THREE.InstancedMesh).count).toBe(0);
    } finally {
      marks.dispose();
    }
  });
});
