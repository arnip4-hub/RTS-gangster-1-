import { nearestPoliceStation } from './policeStations';
import { campaignMinute } from './calendar';
import { peopleList } from './entityLists';
import { buildingDoor, dist } from './world';
import { parkingSpot, vehicleRoute } from './vehicleNavigation';
import type { CrimeRecord, ID, Person, Vec2, WorldState } from './types';
import { addCaseEvidence, ensurePoliceFile } from './caseEvidence';
import { minuteRate } from './constants';
import { addNews, dispatchCrimePolice } from './events';
import { type Driver } from './traffic';
import { parkedSpots } from './transport';
import { hasWitnessLineOfSight } from './witnessStatements';

const HEARSE_METRES_PER_MINUTE = 9;
const activeHearseIdsByWorld = new WeakMap<WorldState, Set<ID>>();

function trackedHearseSet(w: WorldState): Set<ID> {
  let set = activeHearseIdsByWorld.get(w);
  if (!set) {
    set = new Set<ID>();
    for (const p of peopleList(w)) {
      if (p.status === 'dead' && p.bodyRecovery?.hearseRoute?.length) {
        set.add(p.id);
      }
    }
    activeHearseIdsByWorld.set(w, set);
  }
  return set;
}
const COVER_RADIUS = 12;
const DEATH_KINDS = new Set(['kill', 'streetKill', 'shootout', 'assault', 'streetAssault', 'bomb', 'torch', 'suspiciousDeath']);
const BODY_DISCOVERERS = new Set(['citizen', 'owner', 'reporter', 'clergy', 'firefighter']);

function routeLength(points: Vec2[]): number {
  let length = 0;
  for (let i = 1; i < points.length; i++) length += dist(points[i - 1], points[i]);
  return length;
}

/** Police must actually be present before a street victim is covered. The
 *  coroner then drives from the police station along the normal road network. */
export function tickBodyRecovery(w: WorldState): void {
  if (w.phase !== 'week') return;
  const now = campaignMinute(w);
  let officers: Person[] | undefined;
  let civilianReportsLeft = w.minute % 5 === 0 ? 8 : 0;
  let civilians: Person[] | undefined;
  let station: Vec2 | undefined;
  const people = peopleList(w);
  for (let i = 0; i < people.length; i++) {
    const p = people[i];
    if (p.status !== 'dead' || !p.bodyRecovery || p.bodyRecovery.coveredAt != null) continue;
    officers ??= w.policeIds.map(id => w.people[id]).filter((q): q is Person =>
      !!q && q.status === 'active' && q.role === 'police' && !q.inVehicle);
    const officer = officers.find(officer => officer.buildingId == null && dist(officer.pos, p.pos) <= COVER_RADIUS);
    if (!officer) {
      if (civilianReportsLeft <= 0) continue;
      const existing = crimeForBody(w, p);
      if (existing?.reported || existing?.police?.statements.some(s => s.description?.startsWith('Found a body') &&
          !s.withdrawn && w.people[s.witnessId]?.status === 'active')) continue;
      civilians ??= peopleList(w).filter(q => q.status === 'active' && q.buildingId == null &&
        !q.inVehicle && q.tram?.phase !== 'riding' && q.tramTrip?.phase !== 'riding' && BODY_DISCOVERERS.has(q.role));
      const discoverer = civilians.filter(q => dist(q.pos, p.pos) <= COVER_RADIUS && hasWitnessLineOfSight(w, q.pos, p.pos))
        .sort((a, b) => dist(a.pos, p.pos) - dist(b.pos, p.pos) || a.id - b.id)[0];
      civilianReportsLeft--;
      if (discoverer) {
        const crime = existing ?? newBodyInquiry(w, p);
        const file = ensurePoliceFile(w, crime, p.pos);
        const delay = 5 + ((Math.imul(p.id, 31) ^ discoverer.id) >>> 0) % 26;
        file.statements.push({ witnessId: discoverer.id, observation: 'description', confidence: 95,
          reliability: 85, observedAt: now, reportedAt: now + delay,
          description: 'Found a body in the street; did not see who caused the death.' });
      }
      continue;
    }
    reportDiscoveredBody(w, p, officer);
    station = (() => {
      const policeHQ = nearestPoliceStation(w, p.pos);
      return policeHQ ? buildingDoor(w, policeHQ) : officers[0].pos;
    })();
    const taken = parkedSpots(w, `hearse:${p.id}`);
    const destination = parkingSpot(w, p.pos, taken);
    const route = vehicleRoute(w, station, destination, (p.id & 1) === 0, taken);
    const points = [route.start, ...route.path];
    const travel = Math.max(3, Math.ceil(routeLength(points) / HEARSE_METRES_PER_MINUTE));
    p.bodyRecovery.coveredAt = now;
    p.bodyRecovery.hearseStartAt = now + 5;
    p.bodyRecovery.hearseArriveAt = now + 5 + travel;
    p.bodyRecovery.collectedAt = now + 5 + travel + 9;
    p.bodyRecovery.hearseRoute = points;
    trackedHearseSet(w).add(p.id);
  }

  // Prune completed hearse entries from the O(1) active tracking set.
  const tracked = trackedHearseSet(w);
  if (tracked.size > 0) {
    for (const vid of [...tracked]) {
      const vp = w.people[vid];
      const rec = vp?.bodyRecovery;
      if (!vp || vp.status !== 'dead' || !rec || rec.hearseStartAt == null || rec.hearseArriveAt == null || rec.collectedAt == null) {
        tracked.delete(vid);
        continue;
      }
      const travel = rec.hearseArriveAt - rec.hearseStartAt;
      if (now > rec.collectedAt + travel + 1) {
        tracked.delete(vid);
      }
    }
  }
}

/** Finding a victim proves that something happened; it does not reveal who
 * caused it. An unexplained death can have a file with no known offender. */
function reportDiscoveredBody(w: WorldState, victim: Person, officer: Person): void {
  const crime = crimeForBody(w, victim) ?? newBodyInquiry(w, victim);
  if (!crime.reported && crime.leadOnly) addNews(w, { section: 'crime', headline: 'BODY FOUND; POLICE OPEN INQUIRY',
    body: `Police discovered the body of ${victim.name}. The circumstances are under investigation; no suspect has been named.`, gangId: null });
  crime.reported = true;
  crime.reportedAt ??= campaignMinute(w);
  crime.investigatorId ??= officer.id;
  ensurePoliceFile(w, crime, victim.pos);
  addCaseEvidence(w, crime, { kind: 'scene', strength: 18, collectedAt: campaignMinute(w),
    note: 'Police documented a body at the scene. The offender is not identified by the discovery.' });

  // Hold the discovering officer at the body scene and summon backup to form a full 4-officer cordon.
  if (
    officer.role === 'police' &&
    officer.status === 'active' &&
    !officer.emergencyResponse &&
    !officer.policeTask &&
    !officer.streetOrder &&
    officer.orderId == null
  ) {
    officer.inVehicle = false;
    officer.emergencyResponse = {
      week: w.week,
      buildingId: crime.buildingId,
      crimeId: crime.id,
      startMinute: w.minute,
      untilMinute: w.minute + 240 * minuteRate(),
      kind: 'police',
      stage: 'working',
      arrivedMinute: w.minute,
      target: { ...victim.pos },
      lookAt: { ...victim.pos },
      home: { ...officer.pos },
      ...(officer.homeBuildingId != null ? { homeBuildingId: officer.homeBuildingId } : {}),
      vehicle: false,
    };
  }
  dispatchCrimePolice(w, crime, victim.pos, 4);
}

function crimeForBody(w: WorldState, victim: Person): CrimeRecord | undefined {
  return [...w.crimes].reverse().find(c => !c.charge && c.victimId === victim.id && DEATH_KINDS.has(c.kind));
}

function newBodyInquiry(w: WorldState, victim: Person): CrimeRecord {
  const crime: CrimeRecord = { id: w.sequences.crime++, week: w.week, gangId: 0, perpetratorId: 0,
    kind: 'suspiciousDeath', buildingId: null, victimId: victim.id, witnesses: [],
    arrestRisk: 0, reported: false, leadOnly: true };
  w.crimes.push(crime);
  return crime;
}

export function bodySceneStage(p: Person, now: number): 'body' | 'sheet' | 'gone' {
  const recovery = p.bodyRecovery;
  if (!recovery || recovery.coveredAt == null || now < recovery.coveredAt) return 'body';
  if (recovery.collectedAt == null || now < recovery.collectedAt) return 'sheet';
  return 'gone';
}

/** The same black coroner van drives in, pauses while loading, and leaves. */
export function hearseAt(p: Person, now: number): { pos: Vec2; facing: number; remainingPath?: Vec2[] } | null {
  const recovery = p.bodyRecovery;
  const points = recovery?.hearseRoute;
  const start = recovery?.hearseStartAt, arrival = recovery?.hearseArriveAt, collected = recovery?.collectedAt;
  if (!points?.length || start == null || arrival == null || collected == null) return null;
  const travel = arrival - start;
  if (now < start || now > collected + travel) return null;
  const back = now >= collected;
  const parkedAtScene = now >= arrival && now < collected;
  if (parkedAtScene) {
    const end = points[points.length - 1];
    const prev = points.length > 1 ? points[points.length - 2] : points[0];
    const facing = dist(prev, end) > 1e-4 ? Math.atan2(end.x - prev.x, end.y - prev.y) : 0;
    return { pos: { ...end }, facing, remainingPath: [] };
  }
  const fraction = now < arrival ? (now - start) / travel : 1 - (now - collected) / travel;
  const total = routeLength(points);
  let remaining = Math.max(0, Math.min(1, fraction)) * total;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], leg = dist(a, b);
    if (remaining <= leg || i === points.length - 1) {
      const t = leg ? Math.min(1, remaining / leg) : 0;
      const pos = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      const facing = Math.atan2((back ? -1 : 1) * (b.x - a.x), (back ? -1 : 1) * (b.y - a.y));
      const remainingPath: Vec2[] = back
        ? [{ ...a }, ...points.slice(0, i - 1).reverse().map((pt) => ({ ...pt }))]
        : [{ ...b }, ...points.slice(i + 1).map((pt) => ({ ...pt }))];
      return { pos, facing, remainingPath: remainingPath.filter((pt) => dist(pos, pt) > 0.35) };
    }
    remaining -= leg;
  }
  return { pos: points[0], facing: 0, remainingPath: [] };
}

/** Active coroner hearses currently driving or standing on city roads, for traffic & crossing yielding. */
export function activeHearseDrivers(w: WorldState): Driver[] {
  if (w.phase !== 'week') return [];
  const tracked = trackedHearseSet(w);
  if (tracked.size === 0) return [];
  const now = campaignMinute(w);
  const out: Driver[] = [];
  for (const id of tracked) {
    const p = w.people[id];
    if (!p || p.status !== 'dead' || !p.bodyRecovery) continue;
    const sample = hearseAt(p, now);
    if (!sample) continue;
    out.push({
      id: -800_000 - p.id,
      pos: sample.pos,
      halted: !(sample.remainingPath && sample.remainingPath.length > 0),
      path: sample.remainingPath ?? [],
    });
  }
  return out;
}

export interface CoronerAttendantSample {
  id: number;
  pos: Vec2;
  facing: number;
  walking: boolean;
  carrying: boolean;
}

export interface CoronerPickupSample {
  attendants: [CoronerAttendantSample, CoronerAttendantSample];
  sheetPos: Vec2;
  sheetLiftY: number;
  /** World-space rotation around +Y aligning the sheet's +X length axis. */
  sheetYaw: number | null;
  sheetLoaded: boolean;
}

function smooth01(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

function lerpVec(a: Vec2, b: Vec2, t: number): Vec2 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/**
 * Deterministic 2-man coroner crew pickup while the hearse stands at the scene
 * (`hearseArriveAt <= now < collectedAt`): two attendants step out of the hearse,
 * walk to the sheet-covered body, lift it together, carry it into the rear doors,
 * and step back into the cab before departure.
 */
export function coronerPickupAt(p: Person, now: number): CoronerPickupSample | null {
  const rec = p.bodyRecovery;
  if (!rec || rec.hearseArriveAt == null || rec.collectedAt == null) return null;
  if (now < rec.hearseArriveAt || now >= rec.collectedAt) return null;
  const hearse = hearseAt(p, now);
  if (!hearse) return null;

  const duration = Math.max(0.01, rec.collectedAt - rec.hearseArriveAt);
  const u = Math.max(0, Math.min(0.9999, (now - rec.hearseArriveAt) / duration));

  const fx = Math.sin(hearse.facing);
  const fy = Math.cos(hearse.facing);
  const rx = Math.cos(hearse.facing);
  const ry = -Math.sin(hearse.facing);
  const sideSign = (p.pos.x - hearse.pos.x) * rx + (p.pos.y - hearse.pos.y) * ry >= 0 ? 1 : -1;

  const rearDoor: Vec2 = { x: hearse.pos.x - fx * 2.55, y: hearse.pos.y - fy * 2.55 };
  const rearCorner: Vec2 = {
    x: rearDoor.x + rx * sideSign * 1.05,
    y: rearDoor.y + ry * sideSign * 1.05,
  };
  const cabDoor0: Vec2 = {
    x: hearse.pos.x + fx * 0.48 + rx * sideSign * 1.12,
    y: hearse.pos.y + fy * 0.48 + ry * sideSign * 1.12,
  };
  const cabDoor1: Vec2 = {
    x: hearse.pos.x - fx * 0.36 + rx * sideSign * 1.12,
    y: hearse.pos.y - fy * 0.36 + ry * sideSign * 1.12,
  };

  const dx = rearDoor.x - p.pos.x;
  const dy = rearDoor.y - p.pos.y;
  const dl = Math.hypot(dx, dy);
  const ux = dl > 1e-4 ? dx / dl : -fx;
  const uy = dl > 1e-4 ? dy / dl : -fy;
  const carryFacing = Math.atan2(ux, uy);
  const faceTowardBodyLead = Math.atan2(-ux, -uy);
  const carrySheetYaw = Math.atan2(-uy, ux);

  const bodyHead: Vec2 = { x: p.pos.x + ux * 0.72, y: p.pos.y + uy * 0.72 };
  const bodyFoot: Vec2 = { x: p.pos.x - ux * 0.72, y: p.pos.y - uy * 0.72 };
  const id0 = -900_000 - p.id * 2;
  const id1 = -900_000 - p.id * 2 - 1;

  // Phase 1 (0.00..0.34): step out of hearse cab and walk over to the covered body.
  if (u < 0.34) {
    const k = smooth01(u / 0.34);
    const pos0 = lerpVec(cabDoor0, bodyHead, k);
    const pos1 = lerpVec(cabDoor1, bodyFoot, k);
    const f0 = dist(cabDoor0, bodyHead) > 0.05 ? Math.atan2(bodyHead.x - cabDoor0.x, bodyHead.y - cabDoor0.y) : faceTowardBodyLead;
    const f1 = dist(cabDoor1, bodyFoot) > 0.05 ? Math.atan2(bodyFoot.x - cabDoor1.x, bodyFoot.y - cabDoor1.y) : carryFacing;
    return {
      attendants: [
        { id: id0, pos: pos0, facing: f0, walking: true, carrying: false },
        { id: id1, pos: pos1, facing: f1, walking: true, carrying: false },
      ],
      sheetPos: { ...p.pos },
      sheetLiftY: 0,
      sheetYaw: null,
      sheetLoaded: false,
    };
  }

  // Phase 2 (0.34..0.48): lift the sheet-wrapped body together onto stretcher carry height.
  if (u < 0.48) {
    const k = smooth01((u - 0.34) / 0.14);
    return {
      attendants: [
        { id: id0, pos: bodyHead, facing: faceTowardBodyLead, walking: false, carrying: k > 0.35 },
        { id: id1, pos: bodyFoot, facing: carryFacing, walking: false, carrying: k > 0.35 },
      ],
      sheetPos: { ...p.pos },
      sheetLiftY: k * 0.62,
      sheetYaw: carrySheetYaw,
      sheetLoaded: false,
    };
  }

  // Phase 3 (0.48..0.86): carry the draped body between both attendants into the rear hearse doors.
  if (u < 0.86) {
    const k = (u - 0.48) / 0.38;
    const center = lerpVec(p.pos, rearDoor, k);
    return {
      attendants: [
        { id: id0, pos: { x: center.x + ux * 0.68, y: center.y + uy * 0.68 }, facing: carryFacing, walking: true, carrying: true },
        { id: id1, pos: { x: center.x - ux * 0.68, y: center.y - uy * 0.68 }, facing: carryFacing, walking: true, carrying: true },
      ],
      sheetPos: center,
      sheetLiftY: 0.62 * (k > 0.82 ? 1 - (k - 0.82) / 0.18 * 0.15 : 1),
      sheetYaw: carrySheetYaw,
      sheetLoaded: false,
    };
  }

  // Phase 4 (0.86..1.00): body loaded inside hearse; attendants walk around the side back into the cab.
  const k = smooth01((u - 0.86) / 0.14);
  const pos0 = k < 0.45 ? lerpVec(rearDoor, rearCorner, k / 0.45) : lerpVec(rearCorner, cabDoor0, (k - 0.45) / 0.55);
  const pos1 = k < 0.55 ? lerpVec(rearDoor, rearCorner, k / 0.55) : lerpVec(rearCorner, cabDoor1, (k - 0.55) / 0.45);
  const fReturn = Math.atan2(cabDoor0.x - rearCorner.x, cabDoor0.y - rearCorner.y);
  return {
    attendants: [
      { id: id0, pos: pos0, facing: fReturn, walking: true, carrying: false },
      { id: id1, pos: pos1, facing: fReturn, walking: true, carrying: false },
    ],
    sheetPos: rearDoor,
    sheetLiftY: 0.52,
    sheetYaw: carrySheetYaw,
    sheetLoaded: true,
  };
}
