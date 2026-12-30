import { DRIVE_MIN_DISTANCE, DRIVE_SPEED, LANE_OFFSET, movementScale, ORDERS, VEHICLES, WALK_SPEED } from './constants';
import { cityStreetInset } from './cityLayout';
import { municipalResponderSpeedMultiplier } from './data/vehicles';
import { campaignMinute, stampedMinute } from './calendar';
import { peopleList } from './entityLists';
import { hash32 } from './hash';
import { canCarryBulkCargo, cargoWarehouse, routeCargoReturn, unloadCargo } from './cargo';
import { clearDestination, setDestination } from './movement';
import { onRoad, parkingSpot, pavementBeside } from './vehicleNavigation';
import { allBuildings, buildingDoor, dist } from './world';
import type { Rng } from './rng';
import type { FleetVehicle, Gang, ID, OrderType, Person, Team, Vec2, VehicleId, WorldState } from './types';

// Seat counts, cargo units and speed multipliers are remake tuning. The manual
// establishes relative performance, not these numerical limits.
const kinds: VehicleId[] = [
  'speedster',
  'touringSedan',
  'armoredLimo',
  'coupe',
  'panelVan',
  'truck',
];
export const FOOT_CARGO = 8;
const busy = (v: FleetVehicle | undefined): boolean => !!v && (!!v.cargo || v.orderId != null || v.occupantIds.length > 0);
export function vehicleOf(w: WorldState | undefined, p: Person): FleetVehicle | undefined {
  return p.vehicleKey ? w?.vehicleFleet?.[p.vehicleKey] : undefined;
}
export function vehicleDriver(w: WorldState, p: Person): Person {
  const v = vehicleOf(w,p);
  return p.inVehicle && v?.driverId != null ? w.people[v.driverId] ?? p : p;
}
/** Game minutes a returning truck stays at the warehouse while its goods go in. */
export const RETURN_UNLOAD_MINUTES = 8;
const absoluteMinute = stampedMinute;
/** Sprint / pursuit foot-speed multiplier over normal walking pace. */
export const SPRINT_PACE = 1.65;
/** A pursuer on foot moves this much faster than a walker. */
export const PURSUIT_PACE = SPRINT_PACE;
/** The original runs 1 in 64 civilian errand legs (POP Â§4.1, rand 0x281 â†’ run
 * flag). Chosen from the person and the leg's destination, so nothing extra is
 * saved and a restored game makes the same choice. */
export function runningCivilian(p: Person): boolean {
  return p.role === 'citizen' && !p.inVehicle && p.dest != null &&
    hash32(p.id * 7919 + Math.round(p.dest.x * 4) * 131 + Math.round(p.dest.y * 4)) % 64 === 0;
}
/** On a planned order after a named person who has been placed (not asking
 * round the pool halls for him): he hurries as a man on a street order does. */
function closingOnHisMan(p: Person, w?: WorldState): boolean {
  const order = w && p.orderId != null ? w.orders[p.orderId] : undefined;
  return !!order && order.state === 'travelling' && !order.hunting && !order.exportDelivery && !order.raidDelivery &&
    ORDERS[order.type].target === 'person';
}
/** True when a person on foot is sprinting or pursuing above normal walking speed. */
export function isPersonRunningOnFoot(p: Person, w?: WorldState): boolean {
  return !p.inVehicle && !!(
    p.runMode ||
    p.sprintLeg ||
    p.streetOrder?.running ||
    p.streetOrder?.type === 'assault' ||
    p.streetOrder?.type === 'kill' ||
    runningCivilian(p) ||
    closingOnHisMan(p, w)
  );
}
export function transportSpeed(p: Person, w?: WorldState): number {
  const pace = w ? movementScale() : 1;
  // Someone sent after a person on foot or placed in Run Mode hurries, so an
  // ambling target cannot hold a lead at walking pace.
  if (!p.inVehicle) return (isPersonRunningOnFoot(p, w) ? WALK_SPEED * SPRINT_PACE : WALK_SPEED) * pace;
  const municipalMult = municipalResponderSpeedMultiplier(p, w);
  if (municipalMult != null) {
    return DRIVE_SPEED * municipalMult * (0.85 + p.skills.driving * 0.1) * pace;
  }
  const v = vehicleOf(w,p), driver = v?.driverId == null ? p : w?.people[v.driverId] ?? p;
  const kind = v?.kind ?? w?.vipFleet?.[`vip:${p.id}`]?.kind ?? (p.role === 'accountant' || p.role === 'lawyer' ?
    w?.gangs[p.gangId!]?.staffVehicles?.[p.role] : null);
  return DRIVE_SPEED * (kind ? VEHICLES[kind].speed : p.role === 'police' ? 1.6 : 1) * (.75 + driver.skills.driving * .1) * pace;
}
const isGangOffice = (b: WorldState['buildings'][number], gangId: ID) =>
  b.ownerGangId === gangId && (b.isHQ || b.typeId === 'office') && b.state !== 'destroyed';

function base(w: WorldState, gangId: ID, near: Vec2): Vec2 {
  const offices = allBuildings(w).filter(b => isGangOffice(b, gangId));
  offices.sort((a,b) => dist(buildingDoor(w,a),near)-dist(buildingDoor(w,b),near));
  return offices[0] ? buildingDoor(w,offices[0]) : near;
}
const ownOffice = (w: WorldState, gangId: ID) =>
  allBuildings(w).some(b => isGangOffice(b, gangId));
/** How near the office door counts as having gone in. */
const OFFICE_DOOR_M = 4;
/**
 * Back at the office with nothing to do: one of the gang's men who has walked
 * (or been driven) home and is waiting inside for his next order. Derived from
 * where he is, so nothing is added to a save; and never `buildingId`, which
 * means running a business and would take him out of his crew's staffing.
 */
const rememberedOfficeDoor = new WeakMap<WorldState, Map<ID, WorldState['buildings'][number]>>();

export function atOffice(w: WorldState, p: Person, doors?: Vec2[]): boolean {
  if (p.gangId == null || p.status !== 'active' || (p.role !== 'hood' && p.role !== 'lieutenant')) return false;
  const holdingAtBase =
    p.orderId != null &&
    w.orders[p.orderId]?.state === 'waiting' &&
    w.orders[p.orderId]?.businessHold != null;
  if ((!holdingAtBase && p.orderId != null) || p.resumeOrderId != null || p.streetOrder || p.dest || p.vehicleKey || p.inVehicle || p.buildingId != null) return false;
  if (doors) return doors.some(door => dist(p.pos, door) <= OFFICE_DOOR_M);
  let byGang = rememberedOfficeDoor.get(w);
  const last = byGang?.get(p.gangId);
  if (
    last &&
    w.buildings[last.id] === last &&
    isGangOffice(last, p.gangId) &&
    (dist(p.pos, buildingDoor(w, last)) <= OFFICE_DOOR_M || dist(p.pos, w.lots[last.lotId].center) <= OFFICE_DOOR_M)
  ) {
    return true;
  }
  for (const b of allBuildings(w)) {
    if (isGangOffice(b, p.gangId)) {
      if (!byGang) { byGang = new Map(); rememberedOfficeDoor.set(w, byGang); }
      byGang.set(p.gangId, b);
      if (dist(p.pos, buildingDoor(w, b)) <= OFFICE_DOOR_M || dist(p.pos, w.lots[b.lotId].center) <= OFFICE_DOOR_M) {
        return true;
      }
    }
  }
  return false;
}
/** The doors (and interior office centres, so initial/hired HQ members count as inside) a gang's men wait at. */
export function officeDoors(w: WorldState, gangId: ID): Vec2[] {
  const offices = allBuildings(w).filter(b => isGangOffice(b, gangId));
  return [
    ...offices.map(b => buildingDoor(w, b)),
    ...offices.map(b => w.lots[b.lotId].center),
  ];
}
/** What somebody with no order is doing, for the week's status lines. */
export function restingStatus(w: WorldState, p: Person): string {
  if (atOffice(w, p)) return 'At the office';
  const ganged = p.gangId != null && (p.role === 'hood' || p.role === 'lieutenant');
  if (p.dest) return ganged && ownOffice(w, p.gangId!) ? 'Returning to the office' : 'Travelling';
  return 'Idle';
}
/** Where every parked or targeted vehicle across the city stands (gang cars, squad cars, VIP cars, hearses, fire engines, deliveries). */
export function parkedSpots(w: WorldState, exceptKey = ''): Vec2[] {
  const out: Vec2[] = [];
  const now = campaignMinute(w);
  for (const [key, v] of Object.entries(w.vehicleFleet ?? {})) {
    if (key === exceptKey) continue;
    const driver = v.driverId == null ? undefined : w.people[v.driverId];
    if (driver?.inVehicle && driver.dest) {
      out.push(driver.dest);
    } else {
      out.push(v.pos);
      if (v.destination && dist(v.destination, v.pos) > 0.5) out.push(v.destination);
    }
  }
  for (const car of Object.values(w.policeFleet ?? {})) {
    if (car.key === exceptKey) continue;
    out.push(car.pos);
    if (car.destination && dist(car.destination, car.pos) > 0.5) out.push(car.destination);
  }
  for (const car of Object.values(w.vipFleet ?? {})) {
    if (car.key === exceptKey) continue;
    out.push(car.pos);
    if (car.targetSlotPos && dist(car.targetSlotPos, car.pos) > 0.5) out.push(car.targetSlotPos);
  }
  for (const d of Object.values(w.goodsDeliveries ?? {})) {
    if (`delivery:${d.sourceId}` === exceptKey) continue;
    out.push(d.pos);
    const end = d.path.at(-1);
    if (end && dist(end, d.pos) > 0.5) out.push(end);
  }
  for (const q of peopleList(w)) {
    if (q.status === 'dead' && q.bodyRecovery?.hearseRoute?.length) {
      const hKey = `hearse:${q.id}`;
      if (hKey !== exceptKey && now < (q.bodyRecovery.collectedAt ?? 0)) {
        const hearseTarget = q.bodyRecovery.hearseRoute.at(-1);
        if (hearseTarget) out.push(hearseTarget);
      }
      continue;
    }
    const respKey = q.emergencyResponse?.squadCarKey ?? `p${q.id}`;
    if (respKey !== exceptKey) {
      if (q.emergencyResponse?.curbSpot) out.push(q.emergencyResponse.curbSpot);
      else if (q.emergencyResponse?.vehicle && q.emergencyResponse.stage === 'approaching') {
        out.push(q.emergencyResponse.target);
      }
    }
    const taskKey = q.policeTask?.squadCarKey ?? `p${q.id}`;
    if (taskKey !== exceptKey && q.policeTask?.parkedCarPos) {
      out.push(q.policeTask.parkedCarPos);
    }
  }
  return out;
}
function makeVehicle(w: WorldState, key: string, kind: VehicleId, gangId: ID, teamId: ID|null, staffId: ID|null, slot: number, near: Vec2): FleetVehicle {
  return (w.vehicleFleet ??= {})[key] ??= { kind, gangId, teamId, staffId, slot,
    pos: parkingSpot(w,base(w,gangId,near),parkedSpots(w,key)), driverId:null, occupantIds:[], orderId:null,
    destination:null, boarding:false, returning:false };
}

/** Materialize physical curbside `cache:` vehicles outside HQ for every unmaterialized `gang.vehicles` slot. */
export function ensureGangVehicles(w: WorldState, gangId: ID): void {
  const gang = w.gangs[gangId];
  if (!gang) return;
  const hq =
    allBuildings(w).find((b) => b.ownerGangId === gangId && b.isHQ && b.state !== 'destroyed') ??
    allBuildings(w).find((b) => b.ownerGangId === gangId && b.state !== 'destroyed');
  const near = hq ? buildingDoor(w, hq) : w.people[gang.bossId]?.pos ?? { x: 0, y: 0 };
  for (const kind of kinds) {
    const count = gang.vehicles[kind] ?? 0;
    for (let slot = 0; slot < count; slot++) {
      makeVehicle(w, `cache:${gangId}:${kind}:${slot}`, kind, gangId, null, null, slot, near);
    }
  }
}
export function syncVehicle(w: WorldState, v: FleetVehicle): void {
  const d = v.driverId == null ? undefined : w.people[v.driverId];
  if (!d?.inVehicle) return;
  v.pos = {...d.pos};
  for (const id of v.occupantIds) {
    const p = w.people[id];
    if (!p || p === d || !p.inVehicle) continue;
    p.pos = {...d.pos}; p.dest = d.dest ? {...d.dest} : null;
    p.path = d.path.map(x => ({...x})); p.halted = d.halted;
  }
}
/** A walker on the pavement beside a car parked in the lane is ~3.5-5m away (+ streetInset on 40x32 layouts). */
export const BOARDING_REACH_M = 5.5;
export function boardingReachM(w?: WorldState): number {
  return BOARDING_REACH_M + cityStreetInset(w);
}
export function withinBoardingReach(w: WorldState, personPos: Vec2, vehiclePos: Vec2): boolean {
  if (dist(personPos, vehiclePos) <= boardingReachM(w)) return true;
  return cityStreetInset(w) > 0 && onRoad(w, vehiclePos) && dist(personPos, pavementBeside(w, vehiclePos)) <= 2.5;
}
export function tryBoard(w: WorldState, v: FleetVehicle): void {
  if (!v.boarding || !v.occupantIds.length) return;
  const people = v.occupantIds.map(id => w.people[id]);
  if (people.some(p => {
    const o = p?.orderId != null ? w.orders[p.orderId] : undefined;
    return !!o && (o.state === 'executing' || (o.state === 'waiting' && !o.businessHold));
  })) return;
  if (v.boardAfter != null) { if (absoluteMinute(w) < v.boardAfter) return; delete v.boardAfter; }
  if (people.some(p => !p || !withinBoardingReach(w, p.pos, v.pos))) return;
  v.boarding = false;
  for(const p of people){
    p.inVehicle=true;
    delete p.sprintLeg;
    if (p.streetOrder?.running && !p.runMode) delete p.streetOrder.running;
    p.pos={...v.pos};
    clearDestination(p);
  }
  const driver = w.people[v.driverId!];
  if(v.destination)setDestination(w,driver,v.destination);
  syncVehicle(w,v);
}
function reserve(w:WorldState,key:string,v:FleetVehicle,people:Person[],to:Vec2,orderId:ID|null):void {
  v.occupantIds=people.map(p=>p.id);v.driverId=people.reduce((a,b)=>a.skills.driving>=b.skills.driving?a:b).id;
  v.orderId=orderId;v.destination={...to};v.boarding=true;v.returning=false;
  for(const p of people){p.vehicleKey=key;p.inVehicle=false;setDestination(w,p,v.pos);}
  // Planned crew orders (`orderId != null`) board beside the HQ kerb at once;
  // live street orders (`orderId === null`) walk from the door/pavement to the car.
  const snapReach = Math.max(16, boardingReachM(w) + 8);
  if(orderId!=null){
    for(const p of people)if(dist(p.pos,v.pos)<=snapReach||withinBoardingReach(w,p.pos,v.pos)){p.pos={...v.pos};clearDestination(p);}
    tryBoard(w,v);
  }
}
/** The estimator and dispatch use the same free cars, riders and drivers. */
export function transportPlan(w:WorldState,team:Team,people:Person[],type:OrderType) {
  const remaining=[...people];
  const cars:{key:string;kind:VehicleId;slot:number;riders:Person[]}[]=[];
  const preference: VehicleId[] =
    type === 'driveBy'
      ? people.length > 4
        ? ['touringSedan', 'armoredLimo', 'speedster', 'coupe', 'panelVan']
        : ['speedster', 'touringSedan', 'armoredLimo', 'coupe', 'panelVan']
      : type === 'export' || type === 'raid'
        ? ['truck', 'panelVan', 'armoredLimo', 'touringSedan', 'coupe', 'speedster']
        : people.length >= 5
          ? ['touringSedan', 'armoredLimo', 'coupe', 'panelVan', 'speedster', 'truck']
          : kinds;
  let freeBulkCarriers =
    type === 'export'
      ? (['truck', 'panelVan'] as const).reduce(
          (sum, k) =>
            sum +
            Math.max(
              0,
              (team.vehicles[k] ?? 0) -
                Object.values(w.vehicleFleet ?? {}).filter(
                  (v) => v.teamId === team.id && v.kind === k && busy(v),
                ).length,
            ),
          0,
        )
      : 0;
  for(const kind of preference){
    for(let slot=0;slot<(team.vehicles[kind]??0)&&remaining.length;slot++){
      const key=`team:${team.id}:${kind}:${slot}`;
      if(busy(w.vehicleFleet?.[key]))continue;
      // Left out across town: only crew members near that parked car take it; faraway members skip it.
      const parked=w.vehicleFleet?.[key];
      const eligible=parked?remaining.filter(p=>dist(parked.pos,p.pos)<=DRIVE_MIN_DISTANCE):remaining;
      if(!eligible.length)continue;
      const isExportCarrier = type === 'export' && canCarryBulkCargo(kind);
      const seats = isExportCarrier
        ? Math.min(VEHICLES[kind].capacity, Math.ceil(eligible.length / Math.max(1, freeBulkCarriers)))
        : VEHICLES[kind].capacity;
      const riders=eligible.slice(0,seats);
      for(const r of riders){const idx=remaining.indexOf(r);if(idx>=0)remaining.splice(idx,1);}
      cars.push({key,kind,slot,riders});
      if (isExportCarrier) freeBulkCarriers--;
    }
  }
  return {cars,walkers:remaining};
}
/** Each car is reserved once, including parked cars retained by an active job. */
export function allocateTransport(w:WorldState,team:Team,people:Person[],to:Vec2,orderId:ID,type:OrderType):void {
  reconcileTransport(w);
  // Only men going far enough to drive take a car (exports, raids, and drive-bys always use vehicles).
  const drivers=type==='export'||type==='raid'||type==='driveBy'?people:people.filter(p=>dist(p.pos,to)>DRIVE_MIN_DISTANCE);
  const plan=transportPlan(w,team,drivers,type);
  for(const {key,kind,slot,riders} of plan.cars)reserve(w,key,makeVehicle(w,key,kind,team.gangId,team.id,null,slot,to),riders,to,orderId);
  for(const p of [...plan.walkers,...people.filter(p=>!drivers.includes(p))]){p.inVehicle=false;delete p.vehicleKey;setDestination(w,p,to);}
}

function fasterViaCar(p: Person, carPos: Vec2, to: Vec2, kind: VehicleId): boolean {
  if (dist(p.pos, carPos) > DRIVE_MIN_DISTANCE) return false;
  const walkMinutes = dist(p.pos, to) / WALK_SPEED;
  const driveSpeed = DRIVE_SPEED * VEHICLES[kind].speed * (0.75 + p.skills.driving * 0.1);
  const viaCarMinutes = dist(p.pos, carPos) / WALK_SPEED + dist(carPos, to) / driveSpeed;
  return viaCarMinutes < walkMinutes;
}

/**
 * Allocate free crew (`team:`) or HQ reserve (`cache:`) vehicles for live RTS
 * street orders when travelling further than `DRIVE_MIN_DISTANCE` and not in Run Mode.
 */
export function allocateStreetOrderTransport(
  w: WorldState,
  gangId: ID,
  actors: Person[],
  to: Vec2,
  explicitRun = false,
): void {
  reconcileTransport(w);
  const gang = w.gangs[gangId];
  if (!gang) return;

  const alreadySeated: Person[] = [];
  const specialists: Person[] = [];
  const candidates: Person[] = [];
  const walkers: Person[] = [];

  for (const p of actors) {
    if (p.inVehicle && vehicleOf(w, p)) {
      alreadySeated.push(p);
    } else if (p.role === 'accountant' || p.role === 'lawyer') {
      if (explicitRun || p.runMode) walkers.push(p);
      else specialists.push(p);
    } else if (
      (p.role === 'hood' || p.role === 'lieutenant' || p.role === 'boss') &&
      !explicitRun &&
      !p.runMode &&
      dist(p.pos, to) > DRIVE_MIN_DISTANCE
    ) {
      candidates.push(p);
    } else {
      walkers.push(p);
    }
  }

  for (const p of alreadySeated) {
    setDestination(w, p, to);
  }
  for (const p of specialists) {
    startStaffJourney(w, p, to);
  }

  // Keep an active Boss and his accompanying bodyguards together in one HQ cache car when available.
  const hasBossParty = candidates.some((p) => p.role === 'boss');

  // 1. Try each crew's own assigned vehicles first (`team:${teamId}:${kind}:${slot}`).
  const byTeam = new Map<ID, Person[]>();
  const unassigned: Person[] = [];
  for (const p of candidates) {
    if (hasBossParty && (p.role === 'boss' || p.escortOfId != null)) {
      unassigned.push(p);
    } else if (p.teamId != null && w.teams[p.teamId]?.gangId === gangId) {
      let list = byTeam.get(p.teamId);
      if (!list) { list = []; byTeam.set(p.teamId, list); }
      list.push(p);
    } else {
      unassigned.push(p);
    }
  }
  if (hasBossParty) {
    unassigned.sort((a, b) => Number(b.role === 'boss') - Number(a.role === 'boss') || Number(b.escortOfId != null) - Number(a.escortOfId != null));
  }

  const overflowForCache: Person[] = [];
  for (const [teamId, members] of byTeam) {
    const team = w.teams[teamId]!;
    const remaining = [...members];
    const teamOrder: VehicleId[] =
      members.length >= 5
        ? ['touringSedan', 'armoredLimo', 'coupe', 'panelVan', 'speedster', 'truck']
        : kinds;
    for (const kind of teamOrder) {
      for (let slot = 0; slot < (team.vehicles[kind] ?? 0) && remaining.length > 0; slot++) {
        const key = `team:${team.id}:${kind}:${slot}`;
        if (busy(w.vehicleFleet?.[key])) continue;
        const carPos = w.vehicleFleet?.[key]?.pos ?? parkingSpot(w, base(w, gangId, remaining[0].pos), parkedSpots(w, key));
        const eligible = remaining.filter((p) => fasterViaCar(p, carPos, to, kind));
        if (!eligible.length) continue;
        const riders = eligible.slice(0, VEHICLES[kind].capacity);
        for (const r of riders) {
          const idx = remaining.indexOf(r);
          if (idx >= 0) remaining.splice(idx, 1);
        }
        const v = makeVehicle(w, key, kind, gangId, team.id, null, slot, riders[0].pos);
        reserve(w, key, v, riders, to, null);
      }
    }
    overflowForCache.push(...remaining);
  }

  // 2. Boss, bodyguards, pool hoods, and overflow crew hoods take free HQ `cache:` cars.
  // Boss parties prefer the Armored Limousine first, then Touring Sedan, Coupe, Speedster, Panel Van, and Truck.
  const cacheCandidates = [...unassigned, ...overflowForCache];
  const cacheOrder: VehicleId[] = hasBossParty
    ? ['armoredLimo', 'touringSedan', 'coupe', 'speedster', 'panelVan', 'truck']
    : cacheCandidates.length >= 5
      ? ['touringSedan', 'armoredLimo', 'coupe', 'panelVan', 'speedster', 'truck']
      : kinds;
  for (const kind of cacheOrder) {
    for (let slot = 0; slot < (gang.vehicles[kind] ?? 0) && cacheCandidates.length > 0; slot++) {
      const key = `cache:${gangId}:${kind}:${slot}`;
      if (busy(w.vehicleFleet?.[key])) continue;
      const carPos = w.vehicleFleet?.[key]?.pos ?? parkingSpot(w, base(w, gangId, cacheCandidates[0].pos), parkedSpots(w, key));
      const eligible = cacheCandidates.filter((p) => fasterViaCar(p, carPos, to, kind));
      if (!eligible.length) continue;
      const riders = eligible.slice(0, VEHICLES[kind].capacity);
      for (const r of riders) {
        const idx = cacheCandidates.indexOf(r);
        if (idx >= 0) cacheCandidates.splice(idx, 1);
      }
      const v = makeVehicle(w, key, kind, gangId, null, null, slot, riders[0].pos);
      reserve(w, key, v, riders, to, null);
    }
  }

  for (const p of [...walkers, ...cacheCandidates]) {
    p.inVehicle = false;
    delete p.vehicleKey;
    setDestination(w, p, to);
  }
}
export function startStaffJourney(w:WorldState,p:Person,to:Vec2):void {
  const role=p.role==='accountant'?'accountant':'lawyer',kind=w.gangs[p.gangId!]?.staffVehicles?.[role];
  const current=vehicleOf(w,p);
  if(current&&p.inVehicle){setDestination(w,p,to);return;}
  if(!kind){if(current)dismount(w,p);else{p.inVehicle=false;delete p.vehicleKey;}setDestination(w,p,to);return;}
  const key=`staff:${p.id}`,v=makeVehicle(w,key,kind,p.gangId!,null,p.id,0,p.pos);
  // A dedicated car may be parked back at the office. Do not make a specialist
  // walk across town to fetch it when the whole errand is quicker on foot.
  const walkMinutes=dist(p.pos,to)/WALK_SPEED;
  const driveSpeed=DRIVE_SPEED*VEHICLES[kind].speed*(.75+p.skills.driving*.1);
  const viaCarMinutes=dist(p.pos,v.pos)/WALK_SPEED+dist(v.pos,to)/driveSpeed;
  if(walkMinutes<=viaCarMinutes){if(current)dismount(w,p);else{p.inVehicle=false;delete p.vehicleKey;}setDestination(w,p,to);return;}
  reserve(w,key,v,[p],to,null);
}
/** Leaving parks the vehicle; it does not copy its keys to the whole team. */
export function dismount(w:WorldState,p:Person):void {
  const v=vehicleOf(w,p);
  if(v){
    if(v.driverId===p.id&&p.inVehicle)v.pos={...p.pos};
    v.occupantIds=v.occupantIds.filter(id=>id!==p.id);
    if(v.driverId===p.id)v.driverId=bestDriver(w,v.occupantIds);
    if(!v.occupantIds.length){
      v.boarding=false;v.destination=null;v.returning=false;
      delete v.boardAfter;
      if(!v.cargo)v.orderId=null;
    }
    else if(v.boarding)tryBoard(w,v);
  }
  delete p.vehicleKey;p.inVehicle=false;
}
/** The best driver left in the car takes the wheel (not whoever sat first). */
function bestDriver(w:WorldState,ids:ID[]):ID|null{
  let best:Person|undefined;
  for(const id of ids){const p=w.people[id];if(p&&(!best||p.skills.driving>best.skills.driving||p.skills.driving===best.skills.driving&&p.id<best.id))best=p;}
  return best?.id??null;
}
/** Out of the car — or out of a reservation on one he was walking to — and
 *  onto the pavement beside it, not left standing in the traffic lane. */
export function alight(w:WorldState,p:Person):void {
  const seated=p.inVehicle;
  if(p.vehicleKey)dismount(w,p);
  else p.inVehicle=false;
  if(seated&&onRoad(w,p.pos))p.pos=pavementBeside(w,p.pos);
}
export function releaseTransportOrder(w:WorldState,orderId:ID):void {
  for(const v of Object.values(w.vehicleFleet??{}))if(v.orderId===orderId)v.orderId=null;
}
export function availableVehicle(w:WorldState,team:Team,kind:VehicleId):boolean {
  const used=Object.values(w.vehicleFleet??{}).filter(v=>v.teamId===team.id&&v.kind===kind&&busy(v)).length;
  return used<(team.vehicles[kind]??0);
}
/** Get out beside the car for a job at the kerb (a thrown molotov or bomb):
 * the seat stays reserved and the car waits, boarding, to take them back. */
export function stepOut(w:WorldState,p:Person,toward:Vec2):void {
  const v=vehicleOf(w,p);
  if(!v||!p.inVehicle)return;
  const d=dist(v.pos,toward),k=d>0?Math.min(2,d)/d:0;
  const idx=Math.max(0,v.occupantIds.indexOf(p.id));
  const spread=v.occupantIds.length>1?(idx-(v.occupantIds.length-1)*0.5)*0.7:0;
  const tx=d>0?-(toward.y-v.pos.y)/d:1,ty=d>0?(toward.x-v.pos.x)/d:0;
  p.inVehicle=false;
  p.pos={x:v.pos.x+(toward.x-v.pos.x)*k+tx*spread,y:v.pos.y+(toward.y-v.pos.y)*k+ty*spread};
  clearDestination(p);v.boarding=true;v.destination=null;
  // Out long enough to be seen to throw (he was back in the car the same minute).
  v.boardAfter=absoluteMinute(w)+STEP_OUT_MINUTES;
}
/** Minutes a man who steps out for a job at the kerb stays out (a throw, a blow). */
export const STEP_OUT_MINUTES = 3;

/**
 * Step out beside a parked car and stride directly across/along the street's
 * sidewalk up to `door` for an indoor premises job (Raid, Smash Up, Extort, etc.),
 * keeping the vehicle reserved (`v.boarding = true`) for the getaway or next stop.
 */
export function stepOutToDoor(w: WorldState, p: Person, door: Vec2): void {
  const v = vehicleOf(w, p);
  if (!v || !p.inVehicle) return;
  const kerbPav = onRoad(w, v.pos) ? pavementBeside(w, v.pos) : { ...v.pos };
  const idx = Math.max(0, v.occupantIds.indexOf(p.id));
  const spread = v.occupantIds.length > 1 ? (idx - (v.occupantIds.length - 1) * 0.5) * 0.65 : 0;
  const nx = kerbPav.x - v.pos.x;
  const ny = kerbPav.y - v.pos.y;
  const nl = Math.hypot(nx, ny);
  const horizontalRoad = Math.abs(ny) >= Math.abs(nx);
  const tx = nl > 1e-4 ? -ny / nl : 1;
  const ty = nl > 1e-4 ? nx / nl : 0;
  p.inVehicle = false;
  p.pos = { x: kerbPav.x + tx * spread, y: kerbPav.y + ty * spread };
  clearDestination(p);
  v.boarding = true;
  v.destination = null;
  delete v.boardAfter;
  if (dist(p.pos, door) <= 2.5) {
    p.pos = { ...door };
    return;
  }
  const sameCorridor = horizontalRoad
    ? Math.abs(door.y - v.pos.y) <= 16 && Math.abs(door.x - v.pos.x) <= 42
    : Math.abs(door.x - v.pos.x) <= 16 && Math.abs(door.y - v.pos.y) <= 42;
  if (sameCorridor) {
    const alignOnDoorSidewalk = horizontalRoad
      ? { x: p.pos.x, y: door.y }
      : { x: door.x, y: p.pos.y };
    p.dest = { ...door };
    p.halted = false;
    p.path =
      dist(p.pos, alignOnDoorSidewalk) > 0.5 && dist(alignOnDoorSidewalk, door) > 0.5
        ? [alignOnDoorSidewalk, { ...door }]
        : [{ ...door }];
  } else {
    setDestination(w, p, door);
  }
}

/**
 * Walk a crew member back from a building door along the sidewalk to a waiting
 * parked vehicle `v` without detouring around street corners.
 */
export function walkToParkedVehicle(w: WorldState, p: Person, v: FleetVehicle): void {
  const kerbSnapReach = Math.max(8 + 2 * LANE_OFFSET + cityStreetInset(w), boardingReachM(w) + 1.5);
  if (withinBoardingReach(w, p.pos, v.pos) || (!p.sprintLeg && dist(p.pos, v.pos) <= kerbSnapReach)) {
    p.pos = { ...v.pos };
    clearDestination(p);
    return;
  }
  const kerb = onRoad(w, v.pos) ? pavementBeside(w, v.pos) : v.pos;
  const horizontalRoad = Math.abs(kerb.y - v.pos.y) >= Math.abs(kerb.x - v.pos.x);
  const sameCorridor = horizontalRoad
    ? Math.abs(p.pos.y - v.pos.y) <= 16 && Math.abs(p.pos.x - v.pos.x) <= 42
    : Math.abs(p.pos.x - v.pos.x) <= 16 && Math.abs(p.pos.y - v.pos.y) <= 42;
  if (sameCorridor) {
    const alignByCar = horizontalRoad
      ? { x: v.pos.x, y: p.pos.y }
      : { x: p.pos.x, y: v.pos.y };
    p.dest = { x: v.pos.x, y: v.pos.y };
    p.halted = false;
    p.path =
      dist(p.pos, alignByCar) > 0.5
        ? [alignByCar, { x: v.pos.x, y: v.pos.y }]
        : [{ x: v.pos.x, y: v.pos.y }];
    return;
  }
  setDestination(w, p, kerb);
  if (!p.tramTrip) {
    p.dest = { x: v.pos.x, y: v.pos.y };
    p.path.push({ x: v.pos.x, y: v.pos.y });
  }
}

/**
 * Route actors to `to`, first walking back to and re-boarding any waiting
 * reserved vehicle (`v.boarding`) they stepped out of for an indoor job.
 */
export function reboardOrRouteActors(w: WorldState, actors: Person[], to: Vec2): void {
  const waitingVehicles = new Set<FleetVehicle>();
  for (const a of actors) {
    const v = vehicleOf(w, a);
    if (v && !a.inVehicle && v.boarding) {
      delete v.boardAfter;
      v.returning = false;
      v.destination = { ...to };
      walkToParkedVehicle(w, a, v);
      waitingVehicles.add(v);
    } else {
      setDestination(w, a, to);
    }
  }
  for (const v of waitingVehicles) {
    tryBoard(w, v);
  }
}
export function sendHome(w:WorldState,p:Person,shelter = false):void {
  if(p.status!=='active'||p.gangId==null)return;
  const destination=base(w,p.gangId,p.pos),v=vehicleOf(w,p);
  p.buildingId=null;
  delete p.layingLow;
  if (shelter && ownOffice(w, p.gangId)) {
    const shelterSite = allBuildings(w)
      .filter((b) => isGangOffice(b, p.gangId!))
      .sort((a, b) => dist(buildingDoor(w, a), p.pos) - dist(buildingDoor(w, b), p.pos))[0];
    if (shelterSite) {
      p.streetOrder = {
        type: 'hideOut',
        targetPersonId: null,
        pos: null,
        buildingId: shelterSite.id,
      };
    }
  }
  // Back into the waiting car after stepping out for the job.
  if(v&&!p.inVehicle&&v.boarding&&!p.sprintLeg){
    delete v.boardAfter;
    v.returning=true;
    if(!v.cargo)v.orderId=null;
    v.destination=parkingSpot(w,destination,parkedSpots(w,p.vehicleKey!));
    walkToParkedVehicle(w,p,v);
    tryBoard(w,v);
    return;
  }
  if(v?.cargo?.purpose==='return'){routeCargoReturn(w,v);return;}
  // Home to a parking spot of its own by the office (not the one point every car stopped on).
  if(v&&p.inVehicle){
    delete v.boardAfter;
    v.returning=true;
    if(!v.cargo)v.orderId=null;
    setDestination(w,vehicleDriver(w,p),parkingSpot(w,destination,parkedSpots(w,p.vehicleKey!)));
  }
  else if(p.role==='lawyer'||p.role==='accountant'){
    startStaffJourney(w,p,destination);const car=vehicleOf(w,p);if(car)car.returning=true;
  }else {
    if(v)dismount(w,p);
    if((p.role==='hood'||p.role==='lieutenant'||p.role==='boss')&&!p.sprintLeg&&dist(p.pos,destination)>STRANDED_DISTANCE){
      // 1. Share a nearby crew/cache car already returning to HQ with open seats so partners ride home together.
      const sharedReturn=Object.entries(w.vehicleFleet??{})
        .filter(([,car])=>
          car.gangId===p.gangId&&car.staffId==null&&(car.teamId==null||car.teamId===p.teamId)&&
          car.returning&&!car.cargo&&!car.unloading&&car.orderId==null&&
          car.occupantIds.length<VEHICLES[car.kind].capacity&&
          dist(p.pos,car.pos)<=STRANDED_DISTANCE&&(car.boarding||dist(p.pos,car.pos)<=12))
        .sort(([,a],[,b])=>Number(b.teamId===p.teamId)-Number(a.teamId===p.teamId)||dist(p.pos,a.pos)-dist(p.pos,b.pos))[0];
      if(sharedReturn){
        const [carKey,car]=sharedReturn;
        if(!car.occupantIds.includes(p.id))car.occupantIds.push(p.id);
        p.vehicleKey=carKey;
        car.driverId=bestDriver(w,car.occupantIds);
        delete car.boardAfter;
        car.destination??=parkingSpot(w,destination,parkedSpots(w,carKey));
        if(dist(p.pos,car.pos)<=10&&car.occupantIds.every(id=>id===p.id||!!w.people[id]?.inVehicle)){
          p.inVehicle=true;p.pos={...car.pos};clearDestination(p);
          const drv=w.people[car.driverId!];
          if(drv&&car.destination)setDestination(w,drv,car.destination);
          syncVehicle(w,car);
        }else{
          for(const id of car.occupantIds){
            const r=w.people[id];if(!r)continue;
            r.inVehicle=false;
            if(dist(r.pos,car.pos)<=10){r.pos={...car.pos};clearDestination(r);}
            else setDestination(w,r,car.pos);
          }
          car.boarding=true;
          tryBoard(w,car);
        }
        return;
      }
      // 2. Reclaim the nearest idle crew/cache car parked nearby (always drive a stranded car home rather than abandoning it).
      const nearbyIdle=Object.entries(w.vehicleFleet??{})
        .filter(([,car])=>
          car.gangId===p.gangId&&car.staffId==null&&(car.teamId==null||car.teamId===p.teamId)&&
          !busy(car)&&!car.boarding&&dist(p.pos,car.pos)<=STRANDED_DISTANCE&&
          (stranded(w,car)||(!p.runMode&&dist(p.pos,destination)>DRIVE_MIN_DISTANCE&&fasterViaCar(p,car.pos,destination,car.kind))))
        .sort(([,a],[,b])=>Number(b.teamId===p.teamId)-Number(a.teamId===p.teamId)||dist(p.pos,a.pos)-dist(p.pos,b.pos))[0];
      if(nearbyIdle){
        const [carKey,car]=nearbyIdle;
        reserve(w,carKey,car,[p],parkingSpot(w,destination,parkedSpots(w,carKey)),null);
        car.returning=true;
        if(dist(p.pos,car.pos)<=10){p.pos={...car.pos};clearDestination(p);tryBoard(w,car);}
        return;
      }
    }
    setDestination(w,p,destination);
  }
}
/** Called after actual movement, also by tests that step the order system. */
export function afterTransportStep(w:WorldState,p:Person,arrived:boolean):boolean {
  const v=vehicleOf(w,p);
  if(!v)return arrived;
  if(v.boarding){tryBoard(w,v);return false;}
  if(p.inVehicle){
    syncVehicle(w,v);
    if(arrived&&v.cargo?.purpose==='return'&&!p.streetOrder&&p.orderId==null){
      const warehouse=v.cargo.destinationId==null?undefined:w.buildings[v.cargo.destinationId];
      const moved=warehouse?unloadCargo(w,v,warehouse):0;
      // Emptied: stay a few minutes while the cases go in (reconcileTransport ends it).
      if(warehouse&&moved>0&&!v.cargo){v.unloading={buildingId:warehouse.id,until:absoluteMinute(w)+RETURN_UNLOAD_MINUTES};return false;}
      if(v.cargo)routeCargoReturn(w,v);else sendHome(w,p);
      return false;
    }
    if(arrived&&v.returning){
      for(const id of [...v.occupantIds]){
        const rider=w.people[id];dismount(w,rider);
        // Home: out of the car and in at the office door, not left standing in the lane beside it.
        if(rider?.gangId!=null&&rider.status==='active'&&ownOffice(w,rider.gangId)){
          const door=base(w,rider.gangId,rider.pos);
          rider.pos={...door};
          if(rider.role==='boss'&&!rider.streetOrder&&rider.orderId==null){
            const office=allBuildings(w).find(b=>isGangOffice(b,rider.gangId!)&&dist(buildingDoor(w,b),door)<=4);
            if(office){rider.buildingId=office.id;delete rider.layingLow;rider.pos={...w.lots[office.lotId].center};clearDestination(rider);}
          }
        }
      }
    }
  }
  return arrived;
}
/** Clean interrupted seats, promote a surviving passenger, release ended jobs. */
export function reconcileTransport(w:WorldState):void {
  for(const [key,v] of Object.entries(w.vehicleFleet??{})){
    if(v.unloading&&absoluteMinute(w)>=v.unloading.until){
      delete v.unloading;const driver=v.driverId==null?undefined:w.people[v.driverId];if(driver)sendHome(w,driver);
    }
    for(const id of [...v.occupantIds]){
      const p=w.people[id];
      if(!p||p.status!=='active'||p.burningEscape?.week===w.week||p.gangId!==v.gangId||
        p.vehicleKey!==key||(!v.boarding&&!p.inVehicle)){
        if(p&&p.vehicleKey===key)alight(w,p);
        else {v.occupantIds=v.occupantIds.filter(x=>x!==id);if(v.driverId===id)v.driverId=bestDriver(w,v.occupantIds);}
      }
    }
    if(v.orderId!=null&&!['queued','travelling','executing','waiting'].includes(w.orders[v.orderId]?.state))v.orderId=null;
    if(v.driverId!=null)syncVehicle(w,v);
    if(v.cargo?.purpose==='return'){
      if(!v.occupantIds.length){
        const courier=freeCourier(w,v);
        const warehouse=cargoWarehouse(w,v.gangId,v.pos,v.cargo.goods);
        if(courier&&warehouse)reserve(w,key,v,[courier],buildingDoor(w,warehouse),null);
      }
      routeCargoReturn(w,v);
    }
    // A car left standing away from the offices (its crew walked on, or was
    // killed or taken) stays where it was left; a free man goes for it and
    // drives it home, as one does for an abandoned truck.
    // Not at once: the man who left it there may want it again (an hour standing first).
    // (Out of the week it only waits: a load between weeks changed nothing.)
    else if(v.staffId==null&&!busy(v)&&!v.boarding&&stranded(w,v)){
      if(w.phase==='week'){
        const now=absoluteMinute(w);v.idleSince??=now;
        const courier=now-v.idleSince>=STRANDED_MINUTES?freeCourier(w,v):undefined;
        if(courier){delete v.idleSince;reserve(w,key,v,[courier],parkingSpot(w,base(w,v.gangId,v.pos),parkedSpots(w,key)),null);v.returning=true;}
      }
    }
    else delete v.idleSince;
  }
}
/** The nearest free man of the car's crew (or gang) to fetch it: the first on the books could be across town. */
function freeCourier(w:WorldState,v:FleetVehicle):Person|undefined{
  const team=v.teamId==null?null:w.teams[v.teamId];
  const gang=w.gangs[v.gangId];
  const pick=(ids:ID[])=>ids.map(id=>w.people[id]).filter(p=>p?.status==='active'&&p.gangId===v.gangId&&
    p.buildingId==null&&p.orderId==null&&p.resumeOrderId==null&&!p.streetOrder&&!p.dest&&!p.vehicleKey&&!p.inVehicle&&p.burningEscape?.week!==w.week)
    .sort((a,b)=>dist(a.pos,v.pos)-dist(b.pos,v.pos)||a.id-b.id)[0];
  if(team)return pick([...team.memberIds,team.lieutenantId]);
  return pick(gang?.poolIds??[])??pick((gang?.teamIds??[]).flatMap(tid=>{
    const t=w.teams[tid];
    return t?[...t.memberIds,t.lieutenantId]:[];
  }));
}
/** Further than this from the nearest office, an empty car is out on the streets, not parked at home. */
const STRANDED_DISTANCE=25;
/** How long a car left out stands before somebody fetches it, in minutes. */
const STRANDED_MINUTES=60;
function stranded(w:WorldState,v:FleetVehicle):boolean{return dist(v.pos,base(w,v.gangId,v.pos))>STRANDED_DISTANCE;}
function hasAccompanyingVehicle(w: WorldState, p: Person): boolean {
  if (!p.vehicleKey) return false;
  if (p.inVehicle) return true;
  const v = w.vehicleFleet?.[p.vehicleKey];
  return !!v && v.boarding && v.occupantIds.includes(p.id);
}
export function orderVehicles(w:WorldState,people:Person[]):FleetVehicle[]{
  const keys=new Set(people.filter(p=>hasAccompanyingVehicle(w,p)).map(p=>p.vehicleKey).filter((k):k is string=>!!k));
  return [...keys].map(k=>w.vehicleFleet?.[k]).filter((v):v is FleetVehicle=>!!v);
}
export function cargoCapacity(w:WorldState,people:Person[]):number {
  return orderVehicles(w,people).reduce((n,v)=>n+VEHICLES[v.kind].cargo,0)+people.filter(p=>!hasAccompanyingVehicle(w,p)).length*FOOT_CARGO;
}
export function canPersonBoardVehicle(
  w: WorldState,
  p: Person,
  vehicleKey: string | null | undefined,
): boolean {
  if (!vehicleKey || vehicleKey.startsWith('vip:') || vehicleKey.startsWith('police:')) return false;
  const v = w.vehicleFleet?.[vehicleKey];
  if (!v || p.gangId == null || v.gangId !== p.gangId || p.status !== 'active') return false;
  const isSpecialist = p.role === 'accountant' || p.role === 'lawyer';
  const ownStaffCar = v.staffId === p.id || vehicleKey === `staff:${p.id}`;
  if (isSpecialist) {
    if (!ownStaffCar) return false;
  } else if (v.staffId != null) {
    return false;
  }
  if (p.inVehicle && p.vehicleKey === vehicleKey && v.occupantIds.includes(p.id)) return true;
  const seatedCount = v.occupantIds.filter((id) => id !== p.id && !!w.people[id]?.inVehicle).length;
  if (seatedCount >= VEHICLES[v.kind].capacity) return false;
  if (v.occupantIds.length >= VEHICLES[v.kind].capacity && !v.occupantIds.includes(p.id)) {
    if (!v.occupantIds.some((id) => !w.people[id]?.inVehicle)) return false;
  }
  return true;
}

/**
 * Seat `p` directly aboard an existing friendly `w.vehicleFleet[vehicleKey]` car
 * (including a specialist's own assigned `staff:${p.id}` car) when an open seat is available,
 * electing a driver if empty and rejoining the car's active crew mission or live street destination.
 */
export function boardPersonIntoVehicle(w: WorldState, p: Person, vehicleKey: string): boolean {
  if (!canPersonBoardVehicle(w, p, vehicleKey)) return false;
  const v = w.vehicleFleet![vehicleKey]!;
  if (p.inVehicle && p.vehicleKey === vehicleKey && v.occupantIds.includes(p.id)) {
    p.streetOrder = null;
    return true;
  }
  const seatedCount = v.occupantIds.filter((id) => id !== p.id && !!w.people[id]?.inVehicle).length;
  if (seatedCount >= VEHICLES[v.kind].capacity) return false;
  if (v.occupantIds.length >= VEHICLES[v.kind].capacity && !v.occupantIds.includes(p.id)) {
    // Evict any stale unseated reservation only if not actively boarding at the kerb
    const stale = v.occupantIds.find((id) => !w.people[id]?.inVehicle);
    if (!stale) return false;
    const stalePerson = w.people[stale];
    if (stalePerson) alight(w, stalePerson);
    if (v.occupantIds.length >= VEHICLES[v.kind].capacity) return false;
  }
  if (p.vehicleKey && p.vehicleKey !== vehicleKey) {
    alight(w, p);
  }
  p.buildingId = null;
  delete p.layingLow;
  delete p.sprintLeg;
  if (p.streetOrder?.running && !p.runMode) delete p.streetOrder.running;
  p.streetOrder = null;
  if (!v.occupantIds.includes(p.id)) v.occupantIds.push(p.id);
  p.vehicleKey = vehicleKey;
  p.inVehicle = true;
  p.pos = { ...v.pos };
  clearDestination(p);

  const currentDriver = v.driverId != null ? w.people[v.driverId] : null;
  if (!currentDriver || !currentDriver.inVehicle || currentDriver.vehicleKey !== vehicleKey) {
    const seatedIds = v.occupantIds.filter((id) => !!w.people[id]?.inVehicle);
    v.driverId = bestDriver(w, seatedIds.length ? seatedIds : v.occupantIds);
  }
  if (v.occupantIds.every((id) => !!w.people[id]?.inVehicle)) {
    v.boarding = false;
    delete v.boardAfter;
  }
  delete v.idleSince;

  // Rejoin the car's active planned crew mission if `p` belongs to that crew or stepped off it earlier.
  const driver = v.driverId != null ? w.people[v.driverId] : null;
  const activeOrderId = v.orderId ?? driver?.orderId ?? null;
  const activeOrder = activeOrderId != null ? w.orders[activeOrderId] : null;
  if (
    activeOrder &&
    ['travelling', 'executing', 'waiting'].includes(activeOrder.state) &&
    (p.resumeOrderId === activeOrder.id || p.teamId === activeOrder.teamId) &&
    (p.role === 'hood' || p.role === 'lieutenant')
  ) {
    delete p.resumeOrderId;
    p.orderId = activeOrder.id;
    if (!activeOrder.assignedIds.includes(p.id)) activeOrder.assignedIds.push(p.id);
    activeOrder.reportedCrewSize = activeOrder.assignedIds.length;
    v.orderId = activeOrder.id;
  } else if (driver && driver.id !== p.id && driver.streetOrder) {
    const dso = driver.streetOrder;
    if (['goTo', 'enterBuilding', 'hideOut', 'guard'].includes(dso.type)) {
      p.streetOrder = {
        type: dso.type,
        targetPersonId: dso.targetPersonId,
        pos: dso.pos ? { ...dso.pos } : null,
        buildingId: dso.buildingId ?? null,
      };
    }
  }

  syncVehicle(w, v);
  return true;
}

/** Can only dispose of a car which has actually returned and is unreserved. */
export function removeFleetVehicle(w:WorldState,owner:Team|Gang,kind:VehicleId):boolean {
  const count=owner.vehicles[kind]??0,prefix='lieutenantId' in owner?`team:${owner.id}`:`cache:${owner.id}`;
  for(let slot=count-1;slot>=0;slot--){
    const key=`${prefix}:${kind}:${slot}`,v=w.vehicleFleet?.[key];
    if(busy(v))continue;
    const lastKey=`${prefix}:${kind}:${count-1}`,last=w.vehicleFleet?.[lastKey];
    if(w.vehicleFleet){delete w.vehicleFleet[key];delete w.vehicleFleet[lastKey];
      for(const p of Object.values(w.people)){
        if(p.streetOrder?.targetVehicleKey===key)p.streetOrder=null;
        else if(last&&last!==v&&p.streetOrder?.targetVehicleKey===lastKey)p.streetOrder.targetVehicleKey=key;
      }
      if(last&&last!==v){last.slot=slot;w.vehicleFleet[key]=last;for(const id of last.occupantIds)w.people[id].vehicleKey=key;
        for(const o of Object.values(w.orders))if(o.exportDelivery?.vehicleKeys)o.exportDelivery.vehicleKeys=o.exportDelivery.vehicleKeys.map(k=>k===lastKey?key:k);}}
    return true;
  }
  return false;
}
/** Empty cars at the offices are back in the garage after the weekend; one left out
 * on the streets, and undelivered loads, keep their place. */
export function resetWeekTransport(w:WorldState):void {
  for(const p of Object.values(w.people))if(p.vehicleKey&&!w.vehicleFleet?.[p.vehicleKey]?.cargo){delete p.vehicleKey;p.inVehicle=false;clearDestination(p);}
  for(const [key,v] of Object.entries(w.vehicleFleet??{})){
    if(v.cargo){v.cargo.purpose='return';v.cargo.orderId=null;v.orderId=null;}
    // Left out on the streets: it is still there next week (fetched, or taken from where it stands).
    // One whose crew was still aboard when the week ran out comes home with them: they start the next
    // week at the office, and a car left across town was passed over, so a repeated order went on foot.
    else if(v.staffId==null&&stranded(w,v)&&!v.occupantIds.length){
      v.occupantIds=[];v.driverId=null;v.orderId=null;v.destination=null;v.boarding=false;v.returning=false;
      delete v.boardAfter;delete v.unloading;
    }
    else delete w.vehicleFleet![key];
  }
  if(!Object.keys(w.vehicleFleet??{}).length)delete w.vehicleFleet;
}
/** Old saves had a boolean car per hood. Preserve legal positions/routes while
 * limiting those cars to the owned fleet; nearby same-job riders share a seat. */
export function restoreLegacyTransport(w:WorldState):void {
  if(w.vehicleFleet||w.phase!=='week')return;
  for(const p of Object.values(w.people)){
    if(!p.inVehicle||p.status!=='active')continue;
    const team=p.teamId==null?undefined:w.teams[p.teamId];
    const staff=p.role==='accountant'||p.role==='lawyer'?w.gangs[p.gangId!]?.staffVehicles?.[p.role]:null;
    if(!team&&!staff)continue; // police and standalone review figures are not team inventory
    const shared=team&&Object.entries(w.vehicleFleet??{}).find(([,v])=>v.teamId===team.id&&v.orderId===p.orderId&&(p.orderId!=null ? dist(v.pos,p.pos)<3 : dist(v.pos,p.pos)<0.01)&&v.occupantIds.length<VEHICLES[v.kind].capacity);
    if(shared){p.vehicleKey=shared[0];shared[1].occupantIds.push(p.id);syncVehicle(w,shared[1]);continue;}
    let key:string|undefined,kind:VehicleId|undefined,slot=0;
    if(staff){key=`staff:${p.id}`;kind=staff;}
    else for(const k of (p.orderId!=null&&['export','raid'].includes(w.orders[p.orderId]?.type)?['truck','panelVan','armoredLimo','touringSedan','coupe','speedster']:['coupe','touringSedan','armoredLimo','panelVan','truck','speedster']) as VehicleId[]){
      for(let i=0;i<(team!.vehicles[k]??0);i++)if(!w.vehicleFleet?.[`team:${team!.id}:${k}:${i}`]){key=`team:${team!.id}:${k}:${i}`;kind=k;slot=i;break;}
      if(key)break;
    }
    if(!key||!kind){const dest=p.dest;dismount(w,p);if(dest)setDestination(w,p,dest);continue;}
    (w.vehicleFleet??={})[key]={kind,gangId:p.gangId!,teamId:team?.id??null,staffId:staff?p.id:null,slot,pos:{...p.pos},
      driverId:p.id,occupantIds:[p.id],orderId:p.orderId,destination:p.dest?{...p.dest}:null,boarding:false,returning:!p.orderId&&!p.streetOrder};
    p.vehicleKey=key;
  }
}
/** Planning uses the slowest dispatched traveller; excess people go on foot. */
export function plannedTravelSpeed(w:WorldState,team:Team,people:Person[],type:OrderType):number {
  const plan=transportPlan(w,team,people,type);
  const speeds=plan.cars.map(c=>DRIVE_SPEED*VEHICLES[c.kind].speed*(.75+Math.max(...c.riders.map(p=>p.skills.driving))*.1));
  if(plan.walkers.length||!speeds.length)speeds.push(WALK_SPEED);
  return Math.min(...speeds) * movementScale();
}

export interface ArmoredLimoHitResolution {
  protectedByLimo: boolean;
  ricochet: boolean;
  damage: number;
  lethal: boolean;
  savedFromLethal: boolean;
}

/**
 * True when `person` is physically riding aboard an `armoredLimo` in either the
 * gang's `w.vehicleFleet` or the city's VIP/official `w.vipFleet`.
 */
export function isProtectedByArmoredLimo(w: WorldState | undefined, person: Person): boolean {
  if (!w || person.inVehicle !== true) return false;
  if (person.vehicleKey != null && w.vehicleFleet?.[person.vehicleKey]?.kind === 'armoredLimo') return true;
  if (person.id != null && w.vipFleet) {
    for (const car of Object.values(w.vipFleet)) {
      if (car.kind === 'armoredLimo' && car.ownerId != null && car.ownerId === person.id) return true;
    }
  }
  return false;
}

/**
 * Resolves incoming gunfire against a person who may be riding inside an `armoredLimo`.
 * Consumes ZERO draws from `rng` whenever `isProtectedByArmoredLimo(w, target)` is `false`.
 */
export function resolveArmoredLimoHit(
  w: WorldState,
  rng: Rng,
  target: Person,
  incomingDamage: number,
  lethalRoll: boolean,
): ArmoredLimoHitResolution {
  if (!isProtectedByArmoredLimo(w, target)) {
    const damage = Math.max(0, incomingDamage);
    return {
      protectedByLimo: false,
      ricochet: false,
      damage,
      lethal: lethalRoll || target.hp - damage <= 0,
      savedFromLethal: false,
    };
  }
  if (rng.chance(0.45)) {
    return {
      protectedByLimo: true,
      ricochet: true,
      damage: 0,
      lethal: false,
      savedFromLethal: false,
    };
  }
  const baseDamage = incomingDamage > 0 ? incomingDamage : 64;
  const reducedDamage = Math.max(1, Math.round(baseDamage * 0.55));
  if (target.hp - reducedDamage <= 0) {
    if (rng.chance(0.35)) {
      return {
        protectedByLimo: true,
        ricochet: false,
        damage: Math.max(0, target.hp - 1),
        lethal: false,
        savedFromLethal: true,
      };
    }
    return {
      protectedByLimo: true,
      ricochet: false,
      damage: Math.max(target.hp, reducedDamage),
      lethal: true,
      savedFromLethal: false,
    };
  }
  return {
    protectedByLimo: true,
    ricochet: false,
    damage: reducedDamage,
    lethal: false,
    savedFromLethal: lethalRoll,
  };
}
