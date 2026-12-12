import { NO_ORIGINAL_CHANNEL, opinionSet } from './attitudes';
import { INCIDENT_HOSTILITY, provoke } from './aiStance';
import { cityBlockAt } from './cityLayout';
import { respondToBureauViolence } from './bureauViolence';
import { campaignMinute } from './calendar';
import { ORDERS } from './constants';
import { BUILDING_BY_ID } from './data/buildings';
import { closestNewspaper, publishingNewspapers } from './newspaper';
import type { Rng } from './rng';
import type {
  CrimeRecord,
  Building,
  ID,
  LiveAlertKind,
  MessageCategory,
  NewsItem,
  OrderType,
  Person,
  SimMessage,
  Vec2,
  WorldState,
} from './types';
import { buildingDoor, buildingName, dist2, placeName } from './world';
import { buildingMapIntel } from './mapIntel';
import { peopleList } from './entityLists';
import { clearDestination, setDestination } from './movement';
import { parkingSpot } from './vehicleNavigation';
import { minuteRate } from './constants';
import { policeOnDuty } from './duty';
import { ensurePoliceFile } from './caseEvidence';
import { rtsWitnessStatements } from './witnessStatements';



export function addMessage(
  w: WorldState,
  category: MessageCategory,
  text: string,
  pos: Vec2 | null = null,
  personId: ID | null = null,
  sound?: 'gunshot',
  buildingId?: ID | null,
  alertKind?: LiveAlertKind,
  blockId?: ID | null,
): SimMessage {
  const entry: SimMessage = {
    id: w.sequences.message++,
    minute: w.minute,
    category,
    text,
    pos: pos ? { x: pos.x, y: pos.y } : null,
    personId,
    ...(sound ? { sound } : {}),
    ...(buildingId != null ? { buildingId } : {}),
    ...(blockId != null ? { blockId } : {}),
    ...(alertKind ? { alertKind } : {}),
  };
  w.messages.push(entry);
  // Keep the log bounded; the UI only ever shows the most recent entries.
  if (w.messages.length > 400) w.messages.splice(0, w.messages.length - 400);
  return entry;
}

export function addNews(w: WorldState, item: Omit<NewsItem, 'week'>): void {
  w.news.push({ ...item, week: w.week, eventAt: campaignMinute(w) });
  if (w.news.length > 600) w.news.splice(0, w.news.length - 600);
}

/** Called only at a successful business transaction's commit point. */
export function reportBusinessMove(w: WorldState, gangId: ID, b: Building, move: 'bought' | 'sold' | 'established'): void {
  // The major-business threshold is remake tuning, not a recovered original constant.
  if (b.cls === 'illegal' || b.cls === 'empty' || (BUILDING_BY_ID[b.typeId]?.cost ?? 0) < 20000) return;
  const protectedPurchase = move === 'bought' && publishingNewspapers(w).some(p => p.ownerGangId === gangId);
  addNews(w, {
    section: 'business',
    kind: move === 'bought' ? 'purchase' : move === 'sold' ? 'sale' : 'opening', buildingId: b.id,
    headline: move === 'established' ? 'NEW BUSINESS OPENS' : 'MAJOR PREMISES CHANGE HANDS',
    body: `${placeName(w, b)} was ${move} by ${w.gangs[gangId].name}.`,
    gangId,
    ...(protectedPurchase ? { paperOwnerId: gangId } : {}),
  });
}

/** People close enough to have seen something happen. */
export function witnessesNear(w: WorldState, pos: Vec2, radius: number, exclude: ID[]): Person[] {
  const r2 = radius * radius;
  const out: Person[] = [];
  for (const p of peopleList(w)) {
    if (p.status === 'dead' || p.status === 'jailed') continue;
    if (exclude.includes(p.id)) continue;
    if (p.role !== 'citizen' && p.role !== 'owner' && p.role !== 'police' && p.role !== 'clergy' && p.role !== 'reporter')
      continue;
    // A tram's riders are off the map's cell lists while they ride (0x712810).
    if (p.tram?.phase === 'riding' || p.tramTrip?.phase === 'riding') continue;
    // Somebody asleep or at his desk indoors sees nothing outside, unless it happens at his own door.
    if (p.buildingId != null && !p.dest && !p.inVehicle && !p.burningEscape && dist2(p.pos, pos) > 16) continue;
    if (dist2(p.pos, pos) <= r2) out.push(p);
  }
  return out;
}

/** Each crime as the original's incidents (aiStance.ts); one whose victim is dead counts as a killing. */
const CRIME_HOSTILITY: Partial<Record<CrimeParams['type'], number>> = {
  intimidate: INCIDENT_HOSTILITY.threaten, extort: INCIDENT_HOSTILITY.threaten, raid: INCIDENT_HOSTILITY.burgle,
  kidnap: INCIDENT_HOSTILITY.abduct, smashUp: INCIDENT_HOSTILITY.sabotage, torch: INCIDENT_HOSTILITY.bomb, bomb: INCIDENT_HOSTILITY.bomb,
  assault: INCIDENT_HOSTILITY.attacked, streetAssault: INCIDENT_HOSTILITY.attacked, kill: INCIDENT_HOSTILITY.attacked,
  streetKill: INCIDENT_HOSTILITY.attacked, shootout: INCIDENT_HOSTILITY.attacked,
};

export interface CrimeParams {
  gangId: ID;
  perpetratorId: ID;
  type: OrderType | 'streetKill' | 'streetAssault' | 'shootout';
  pos: Vec2;
  buildingId?: ID | null;
  victimId?: ID | null;
  isPublic?: boolean;
  /** Overrides the order table severity. */
  severity?: number;
}



/** Collect currently occupied or targeted kerb spots so responding squad cars park neatly in line. */
function activeRoadSpots(w: WorldState): Vec2[] {
  const spots: Vec2[] = [];
  for (const v of Object.values(w.vehicleFleet ?? {})) spots.push(v.pos);
  for (const d of Object.values(w.goodsDeliveries ?? {})) spots.push(d.path.at(-1) ?? d.pos);
  for (const q of peopleList(w)) {
    if (q.emergencyResponse?.curbSpot) spots.push(q.emergencyResponse.curbSpot);
    else if (q.emergencyResponse?.vehicle && q.emergencyResponse.stage === 'approaching') spots.push(q.emergencyResponse.target);
    if (q.policeTask?.parkedCarPos) spots.push(q.policeTask.parkedCarPos);
  }
  return spots;
}

function isBodySceneCrime(w: WorldState, crime: CrimeRecord, pos: Vec2): boolean {
  if (crime.kind === 'kill' || crime.kind === 'streetKill' || crime.kind === 'suspiciousDeath') return true;
  if (crime.victimId != null) {
    const v = w.people[crime.victimId];
    if (v?.status === 'dead' && v.bodyRecovery !== null) return true;
  }
  return peopleList(w).some(
    (q) =>
      q.status === 'dead' &&
      q.bodyRecovery != null &&
      q.bodyRecovery.collectedAt == null &&
      dist2(q.pos, pos) <= 14 * 14,
  );
}

/**
 * Dispatch responding police cars to a reported crime or discovered street body:
 * - Standard non-lethal calls send 1 on-duty officer by car.
 * - Homicide / street-corpse scenes send 4 officers by car (calling out reserve
 *   precinct officers if fewer than 4 are on the current shift) so a full 4-man
 *   cordon secures the body until the coroner's hearse collects it.
 */
export function dispatchCrimePolice(
  w: WorldState,
  crime: CrimeRecord,
  pos: Vec2,
  desiredOverride?: number,
): Person[] {
  if (w.phase !== 'week') return [];
  const homicide = isBodySceneCrime(w, crime, pos);
  const desired = desiredOverride ?? (homicide ? 4 : 1);
  const existing = w.policeIds
    .map((id) => w.people[id])
    .filter(
      (p): p is Person =>
        !!p &&
        p.status === 'active' &&
        p.emergencyResponse?.week === w.week &&
        p.emergencyResponse.crimeId === crime.id &&
        p.emergencyResponse.stage !== 'returning',
    );
  const needed = Math.max(0, desired - existing.length);
  if (needed <= 0) return existing;

  const candidates = w.policeIds
    .map((id) => w.people[id])
    .filter(
      (p): p is Person =>
        !!p &&
        p.status === 'active' &&
        p.role === 'police' &&
        (homicide || policeOnDuty(w, p)) &&
        !p.emergencyResponse &&
        !p.streetOrder &&
        p.orderId == null &&
        !p.inVehicle &&
        !p.policeTask,
    )
    .sort(
      (a, b) =>
        Number(policeOnDuty(w, b)) - Number(policeOnDuty(w, a)) ||
        dist2(a.pos, pos) - dist2(b.pos, pos) ||
        a.id - b.id,
    )
    .slice(0, needed);

  if (!candidates.length) return existing;

  const taken = activeRoadSpots(w);
  const dispatched: Person[] = [...existing];
  const durationMinutes = (homicide ? 240 : 90) * minuteRate();

  for (const officer of candidates) {
    // An officer may be indoors at home or the station when the call comes in.
    // Put him at the door first; the actual route uses the normal road graph.
    const home = officer.buildingId != null ? w.buildings[officer.buildingId] : undefined;
    const homeBuildingId = home?.id;
    const homePos = home ? buildingDoor(w, home) : { ...officer.pos };
    if (home) {
      officer.buildingId = null;
      officer.pos = { ...homePos };
    }
    const target = parkingSpot(w, pos, taken);
    taken.push(target);
    officer.inVehicle = true;
    clearDestination(officer);
    setDestination(w, officer, target);
    officer.emergencyResponse = {
      week: w.week,
      buildingId: crime.buildingId,
      crimeId: crime.id,
      startMinute: w.minute,
      untilMinute: w.minute + durationMinutes,
      kind: 'police',
      stage: 'approaching',
      target,
      lookAt: { ...pos },
      home: homePos,
      ...(homeBuildingId == null ? {} : { homeBuildingId }),
      vehicle: true,
    };
    dispatched.push(officer);
  }
  return dispatched;
}

/**
 * Record a crime: works out who saw it, how much heat it generates and how
 * likely the police are to build a case.
 */
export function recordCrime(w: WorldState, rng: Rng, params: CrimeParams): CrimeRecord {
  const severity =
    params.severity ??
    (params.type in ORDERS ? ORDERS[params.type as OrderType].severity : 8);

  return recordRtsCrime(w, rng, params, severity);
}

/** Continuous play stores the event separately from what reaches police. A
 * civilian's later call is not a warrant, and a sound identifies nobody. */
function recordRtsCrime(w: WorldState, rng: Rng, params: CrimeParams, severity: number): CrimeRecord {
  const crime: CrimeRecord = {
    id: w.sequences.crime++, week: w.week, gangId: params.gangId,
    perpetratorId: params.perpetratorId, kind: params.type,
    buildingId: params.buildingId ?? null, victimId: params.victimId ?? null,
    witnesses: [], arrestRisk: 0, reported: false,
  };
  const statements = rtsWitnessStatements(w, rng, params, severity);
  const file = ensurePoliceFile(w, crime, params.pos);
  file.statements = statements;
  w.crimes.push(crime);
  publishWitnessReports(w, crime);

  const victim = params.victimId == null ? null : w.people[params.victimId];
  const premises = params.buildingId == null ? undefined : w.buildings[params.buildingId];
  const wronged = victim?.gangId ?? premises?.ownerGangId ?? premises?.protection?.gangId;
  provoke(w, wronged, params.gangId, victim?.status === 'dead' ? INCIDENT_HOSTILITY.kill : CRIME_HOSTILITY[params.type] ?? 0);
  const block = blockAtPos(w, params.pos);
  if (block != null) w.blocks[block].crimeHeat = Math.min(100, w.blocks[block].crimeHeat + severity * 1.6);
  if (victim && victim.status === 'dead' && officialRoleTitle(victim.role)) {
    const method: 'bombing' | 'arson' | 'ambush' =
      params.type === 'bomb'
        ? 'bombing'
        : params.type === 'torch'
          ? 'arson'
          : params.buildingId != null && w.buildings[params.buildingId]?.fireWeek === w.week
            ? 'arson'
            : params.buildingId != null && w.buildings[params.buildingId]?.state !== 'trading'
              ? 'bombing'
              : 'ambush';
    recordOfficialAssassinationFallout(
      w,
      rng,
      victim,
      method,
      params.buildingId ?? null,
      params.pos,
      params.gangId,
      params.perpetratorId,
      crime,
    );
  }
  // Personal wanted status comes from a specifically identified warrant in
  // policeCases.ts. Neither world truth nor an unknown offender raises it.
  return crime;
}


const pendingWitnessCache = new WeakMap<WorldState, { len: number; lastId: number; pending: CrimeRecord[] }>();

function hasUnpublishedWitnessStatement(w: WorldState, crime: CrimeRecord): boolean {
  const file = crime.police;
  if (!file || crime.charge) return false;
  for (let i = 0; i < file.statements.length; i++) {
    const s = file.statements[i];
    if (
      s.reportedAt != null &&
      !s.withdrawn &&
      !crime.witnesses.includes(s.witnessId) &&
      w.people[s.witnessId]?.status !== 'dead'
    ) {
      return true;
    }
  }
  return false;
}

/** Later shots in the same fight add observations to the open file. The same
 * witness saying the same thing twice is not a second statement. */
export function appendGunfightWitnesses(w: WorldState, rng: Rng, crime: CrimeRecord,
  params: CrimeParams, severity: number): void {
  const file = crime.police ?? ensurePoliceFile(w, crime, params.pos);
  const fresh = rtsWitnessStatements(w, rng, params, severity);
  for (const s of fresh) {
    if (file.statements.some(old => old.witnessId === s.witnessId && old.observation === s.observation)) continue;
    file.statements.push(s);
  }
  publishWitnessReports(w, crime);
  pendingWitnessCache.delete(w);
}

/** Saved report deadlines advance on the agreed game clock, across weekends
 * and week boundaries. A captive or arrested witness cannot make a fresh call. */
export function tickWitnessReports(w: WorldState): void {
  if (w.phase !== 'week') return;
  const len = w.crimes.length;
  const lastId = w.crimes.at(-1)?.id ?? 0;
  let entry = pendingWitnessCache.get(w);
  if (!entry || entry.len !== len || entry.lastId !== lastId) {
    entry = {
      len,
      lastId,
      pending: w.crimes.filter((c) => hasUnpublishedWitnessStatement(w, c)),
    };
    pendingWitnessCache.set(w, entry);
  }
  for (let i = entry.pending.length - 1; i >= 0; i--) {
    const crime = entry.pending[i];
    publishWitnessReports(w, crime);
    if (!hasUnpublishedWitnessStatement(w, crime)) {
      entry.pending.splice(i, 1);
    }
  }
}

const REPORTED_CRIME_LABELS: Record<string, string> = {
  extort: 'extortion',
  intimidate: 'intimidation',
  smashUp: 'vandalism',
  torch: 'arson',
  bomb: 'a bombing',
  raid: 'a raid',
  kidnap: 'a kidnapping',
  hijack: 'a hijacking',
  kill: 'a killing',
  streetKill: 'a killing',
  assault: 'an assault',
  streetAssault: 'an assault',
  shootout: 'a shootout',
  pressureWitness: 'witness tampering',
};

function formatReportedCrimeSubject(w: WorldState, crime: CrimeRecord): { label: string; siteId: ID | null } {
  const baseLabel = REPORTED_CRIME_LABELS[crime.kind] ?? `a ${crime.kind}`;
  if (crime.buildingId == null) return { label: baseLabel, siteId: null };
  const site = w.buildings[crime.buildingId];
  if (!site) return { label: baseLabel, siteId: null };
  const playerGang = Object.values(w.gangs ?? {}).find(g => g.isPlayer);
  if (!playerGang || !buildingMapIntel(site, playerGang.id).siteKnown) {
    return { label: baseLabel, siteId: null };
  }
  return {
    label: `${baseLabel} at ${buildingName(w, site.id)}`,
    siteId: site.id,
  };
}

function publishWitnessReports(w: WorldState, crime: CrimeRecord): void {
  const file = crime.police;
  if (!file) return;
  const now = campaignMinute(w), fresh = file.statements.filter(s => s.reportedAt != null && s.reportedAt <= now &&
    !s.withdrawn && w.people[s.witnessId]?.status === 'active' && !crime.witnesses.includes(s.witnessId));
  if (!fresh.length) return;
  const first = !crime.reported;
  crime.reported = true;
  crime.reportedAt ??= now;
  crime.witnesses.push(...fresh.map(s => s.witnessId));
  file.lastLeadAt = now;
  file.nextReviewAt = Math.min(file.nextReviewAt, now + 15);
  if (file.stage === 'cold') file.stage = 'investigating';
  if (!first) return;
  if (crime.leadOnly && crime.kind === 'suspiciousDeath') addNews(w, {
    section: 'crime', headline: 'BODY FOUND; POLICE OPEN INQUIRY',
    body: 'A passer-by reported a body in the street. Police are investigating; no suspect has been named.', gangId: null,
  });
  const direct = fresh.find(s => {
    const officer = w.people[s.witnessId];
    return s.observation === 'direct' && (officer?.role === 'fbi' || officer?.role === 'police' && policeOnDuty(w, officer));
  });
  const homicide = isBodySceneCrime(w, crime, file.pos);
  if (direct && homicide) {
    const directCop = w.people[direct.witnessId];
    if (
      directCop &&
      directCop.role === 'police' &&
      directCop.status === 'active' &&
      !directCop.emergencyResponse &&
      !directCop.policeTask &&
      !directCop.streetOrder &&
      directCop.orderId == null
    ) {
      if (directCop.inVehicle) directCop.inVehicle = false;
      clearDestination(directCop);
      directCop.emergencyResponse = {
        week: w.week,
        buildingId: crime.buildingId,
        crimeId: crime.id,
        startMinute: w.minute,
        untilMinute: w.minute + 240 * minuteRate(),
        kind: 'police',
        stage: 'working',
        arrivedMinute: w.minute,
        target: { ...directCop.pos },
        lookAt: { ...file.pos },
        home: { ...directCop.pos },
        ...(directCop.homeBuildingId != null ? { homeBuildingId: directCop.homeBuildingId } : {}),
        vehicle: false,
      };
    }
  }
  const responder =
    direct && !homicide
      ? undefined
      : dispatchCrimePolice(w, crime, file.pos)[0];
  crime.investigatorId ??= direct?.witnessId ?? responder?.id;
  if (responder) {
    const { label, siteId } = formatReportedCrimeSubject(w, crime);
    addMessage(
      w,
      'police',
      `Witnesses reported ${label}; police are responding by car.`,
      file.pos,
      responder.id,
      undefined,
      siteId,
    );
  }
}

/** Index of the block containing a world position, or null if off the grid. */
export function blockAtPos(w: WorldState, pos: Vec2): number | null {
  const CELLSIZE = 54; // BLOCK_SIZE + STREET_WIDTH, kept local to avoid a cycle
  const gx = Math.floor(pos.x / CELLSIZE);
  const gy = Math.floor(pos.y / CELLSIZE);
  if (gx < 0 || gy < 0 || gx >= w.gridW || gy >= w.gridH) return null;
  return cityBlockAt(w, gx, gy)!.id;
}

/**
 * The Recent Events overlay: reported crimes of this week and last, counted by
 * the block they happened in (the premises', else the victim's or the
 * perpetrator's). Charges laid at an arrest are not fresh events.
 */
export function recentEventCounts(w: WorldState): Map<ID, number> {
  const counts = new Map<ID, number>();
  for (const c of w.crimes) {
    if (c.week < w.week - 1 || !c.reported || c.charge) continue;
    const site = c.buildingId != null ? w.buildings[c.buildingId] : null;
    const pos = site ? null : (c.victimId != null ? w.people[c.victimId] : null)?.pos ?? w.people[c.perpetratorId]?.pos;
    const raw = site ? site.blockId : pos ? blockAtPos(w, pos) : null;
    if (raw == null) continue;
    const id = w.blocks[raw]?.layout?.mergedInto ?? raw;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/** Shift the opinion of everyone in an area toward or against a gang. */
export function shiftLocalOpinion(
  w: WorldState,
  pos: Vec2,
  radius: number,
  gangId: ID,
  delta: number,
  people: Iterable<Person> = Object.values(w.people),
): void {
  const r2 = radius * radius;
  for (const p of people) {
    if (p.role !== 'citizen' && p.role !== 'owner' && p.role !== 'clergy') continue;
    if (dist2(p.pos, pos) > r2) continue;
    // Original city (playtest, 1 October: follow the original): donations, sermons,
    // the press, patrols and public crimes have no attitude writer there.
    opinionSet(p, gangId, Math.max(-100, Math.min(100, (p.opinion[gangId] ?? 0) + delta)),
      w.cityLayout?.original ? NO_ORIGINAL_CHANNEL : undefined);
  }
}

/** For a settlement pass during which nobody moves: visit only nearby people.
 * Influence sources still run in their original order, preserving clamping. */
export function localOpinionShifter(w: WorldState) {
  const cell = 110;
  const buckets = new Map<string, Person[]>();
  for (const p of peopleList(w)) {
    if (p.role !== 'citizen' && p.role !== 'owner' && p.role !== 'clergy') continue;
    const key = `${Math.floor(p.pos.x / cell)},${Math.floor(p.pos.y / cell)}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(p); else buckets.set(key, [p]);
  }
  return (pos: Vec2, radius: number, gangId: ID, delta: number) => {
    for (let x = Math.floor((pos.x - radius) / cell); x <= Math.floor((pos.x + radius) / cell); x++) {
      for (let y = Math.floor((pos.y - radius) / cell); y <= Math.floor((pos.y + radius) / cell); y++) {
        shiftLocalOpinion(w, pos, radius, gangId, delta, buckets.get(`${x},${y}`) ?? []);
      }
    }
  };
}

/** The newspaper nearest a position — used to decide who reports what. */
export function nearestNewspaper(w: WorldState, pos: Vec2): ID | null {
  return closestNewspaper(w, pos)?.id ?? null;
}

export function officialRoleTitle(role: Person['role']): string | null {
  switch (role) {
    case 'mayor':
      return 'Mayor';
    case 'policeChief':
      return 'Police Chief';
    case 'da':
      return 'District Attorney';
    case 'judge':
      return 'Judge';
    case 'fbiHead':
      return 'Bureau Director';
    default:
      return null;
  }
}

const announcedOfficialDeaths = new WeakMap<WorldState, Set<ID>>();

/**
 * Civic assassination fallout when a City Official (`mayor`, `policeChief`, `da`, `judge`, `fbiHead`)
 * is killed in a bombing, arson blaze, or street/steps ambush:
 * - Publishes a major front-page `The City Chronicle` headline ("CITY SHOCKED: ...").
 * - Escalates local & city crime heat and routes witnessed investigations to high-priority FBI/detective review.
 * - Dispatches heavy police cordon + available FBI agent scene response.
 */
export function recordOfficialAssassinationFallout(
  w: WorldState,
  _rng: Rng,
  official: Person,
  method: 'bombing' | 'arson' | 'ambush',
  buildingId: ID | null,
  pos: Vec2,
  gangId: ID | null,
  _perpetratorId: ID | null,
  existingCrime?: CrimeRecord,
): void {
  const title = officialRoleTitle(official.role);
  if (!title) return;
  let seen = announcedOfficialDeaths.get(w);
  if (!seen) {
    seen = new Set<ID>();
    announcedOfficialDeaths.set(w, seen);
  }
  const site = buildingId != null ? w.buildings[buildingId] : undefined;
  const siteLabel = site ? buildingName(w, site.id) : 'the Civic District';
  const methodLabel = method === 'bombing' ? 'Bombing' : method === 'arson' ? 'Arson Fire' : 'Gunfire Ambush';

  if (!seen.has(official.id)) {
    seen.add(official.id);
    const headline = `CITY SHOCKED: ${title.toUpperCase()} ${official.name.toUpperCase()} KILLED IN ${methodLabel.toUpperCase()} AT ${siteLabel.toUpperCase()}!`;
    addNews(w, {
      section: 'crime',
      headline,
      frontPagePriority: 1,
      body: `${title} ${official.name} perished in a brazen ${methodLabel.toLowerCase()} at ${siteLabel}. Police squads and federal Bureau agents have flooded the district in a citywide manhunt.`,
      gangId: null,
    });
    addMessage(
      w,
      'police',
      `CITY SHOCKED: ${title} ${official.name} Killed in ${methodLabel} at ${siteLabel}!`,
      pos,
      official.id,
      undefined,
      buildingId,
      'lawRaid',
    );
  }

  const blk = blockAtPos(w, pos);
  if (blk != null && w.blocks[blk]) {
    w.blocks[blk].crimeHeat = 100;
  }

  if (existingCrime) {
    const file = existingCrime.police ?? ensurePoliceFile(w, existingCrime, pos, 'fbi');
    file.agency = 'fbi';
    file.nextReviewAt = campaignMinute(w);
    dispatchCrimePolice(w, existingCrime, pos, 4);
    if (gangId != null) {
      respondToBureauViolence(w, gangId, official);
      if (existingCrime.reported && file.suspectId != null && file.identityConfidence >= 65 && w.gangs[gangId]) {
        w.gangs[gangId].suspicion = Math.min(100, w.gangs[gangId].suspicion + 10);
      }
    }
  }

  // Also dispatch up to 2 available FBI agents by car to the assassination scene in live week play.
  if (w.phase === 'week') {
    const fbiResponders = w.fbiIds
      .map((id) => w.people[id])
      .filter(
        (a): a is Person =>
          !!a &&
          a.status === 'active' &&
          a.role === 'fbi' &&
          !a.emergencyResponse &&
          !a.policeTask &&
          !a.streetOrder &&
          a.orderId == null &&
          !a.inVehicle,
      )
      .sort((a, b) => dist2(a.pos, pos) - dist2(b.pos, pos))
      .slice(0, 2);
    const taken = activeRoadSpots(w);
    for (const agent of fbiResponders) {
      const originBuilding = agent.buildingId != null ? w.buildings[agent.buildingId] : undefined;
      const homeBuildingId = originBuilding?.id;
      const homePos = originBuilding ? buildingDoor(w, originBuilding) : { ...agent.pos };
      if (originBuilding) {
        agent.buildingId = null;
        agent.pos = { ...homePos };
      }
      const target = parkingSpot(w, pos, taken);
      taken.push(target);
      agent.inVehicle = true;
      clearDestination(agent);
      setDestination(w, agent, target);
      agent.emergencyResponse = {
        week: w.week,
        buildingId,
        ...(existingCrime ? { crimeId: existingCrime.id } : {}),
        startMinute: w.minute,
        untilMinute: w.minute + 240 * minuteRate(),
        kind: 'police',
        stage: 'approaching',
        target,
        lookAt: { ...pos },
        home: homePos,
        ...(homeBuildingId == null ? {} : { homeBuildingId }),
        vehicle: true,
      };
    }
  }
}

