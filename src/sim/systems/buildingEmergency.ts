import {campaignMinute} from '../calendar';
import {blockRect,cityStreetInset} from '../cityLayout';
import {createPerson} from '../citygen';
import {addMessage,officialRoleTitle,recordCrime,recordOfficialAssassinationFallout} from '../events';
import {killPerson} from '../execution';
import {clearDestination,setDestination,stepPerson} from '../movement';
import {presentPhoto} from '../presentationEvents';
import {trafficContext} from '../traffic';
import {parkedSpots} from '../transport';
import {onRoad,parkingSpot,pavementBeside,roadHeading} from '../vehicleNavigation';
import {buildingDoor,dist} from '../world';
import {escapeSample} from '../burningEscape';
import type {Rng} from '../rng';
import { minuteRate } from '../constants';
import { policeOnDuty } from '../duty';
import { policeRescueArrival } from '../captivity';
import type {Building,EmergencyResponse,ID,Person,Vec2,WorldState} from '../types';
import { peopleList, buildingList } from '../entityLists';
import { recordPoliceObservation } from '../policeCases';
import { dispatchPoliceFleet, policeBoardingTimedOut, policeFleetCar, releasePoliceBoarding,
  startPoliceBoarding, syncPoliceFleetPassenger, tickPoliceFleet } from '../policeFleet';

/** Transient runtime set of buildings with an active unextinguished blaze in the current session.
 *  Keeps WorldState / save schemas untouched while ensuring every fire gets a Fire Engine crew
 *  even when >2 fires ignite simultaneously or a responder is incapacitated en route. */
const unextinguishedFires = new WeakMap<WorldState, Set<ID>>();

function activeFireSet(w: WorldState): Set<ID> {
  let set = unextinguishedFires.get(w);
  if (!set) {
    set = new Set<ID>();
    unextinguishedFires.set(w, set);
  }
  return set;
}

export function isFireAwaitingBrigade(w: WorldState, buildingId: ID): boolean {
  return unextinguishedFires.get(w)?.has(buildingId) ?? false;
}

/** Keep an incident's elapsed time and its people in place at an RTS week
 * boundary. Its local minute stamps may become negative if it began Sunday
 * night; those stamps still describe the same journey after Monday midnight. */
export function carryBuildingEmergencies(w: WorldState, oldWeek: number, minutes: number): void {
  const pendingFires = unextinguishedFires.get(w);
  if (pendingFires) {
    for (const id of [...pendingFires]) {
      const site = w.buildings[id];
      if (!site || (site.state === 'trading' && site.fireWeek == null)) pendingFires.delete(id);
    }
  }
  for (const p of peopleList(w)) {
    if (p.status !== 'active') {
      delete p.emergencyResponse;
      delete p.shockReaction;
      continue;
    }
    const escape = p.burningEscape;
    if (escape?.week === oldWeek) {
      escape.week = w.week;
      escape.startMinute = Math.max(-minutes, escape.startMinute - minutes);
    }
    const response = p.emergencyResponse;
    if (response?.week === oldWeek) {
      if (response.startMinute - minutes < -minutes) {
        p.inVehicle = false;
        const home = response.homeBuildingId != null ? w.buildings[response.homeBuildingId] : undefined;
        if (home && home.state !== 'destroyed') {
          clearDestination(p);
          p.buildingId = home.id;
          p.pos = { ...w.lots[home.lotId].center };
        } else if (!p.streetOrder && p.orderId == null) {
          setDestination(w, p, response.home);
        }
        delete p.emergencyResponse;
      } else {
        response.week = w.week;
        response.startMinute -= minutes;
        response.untilMinute -= minutes;
        if (response.arrivedMinute != null) response.arrivedMinute -= minutes;
      }
    }
    const shock = p.shockReaction;
    if (shock?.week === oldWeek) {
      if (shock.startMinute - minutes < -minutes) {
        delete p.shockReaction;
        if (shock.resume && !p.streetOrder && p.orderId == null) setDestination(w, p, shock.resume);
      } else {
        shock.week = w.week;
        shock.startMinute -= minutes;
        shock.untilMinute -= minutes;
      }
    }
  }
}

function assignFireEngineCrew(
  w: WorldState,
  b: Building,
  fireCrew: Person[],
  station: Building | undefined,
  firehouse: Vec2,
  pavement: Vec2,
  lotCenter: Vec2,
  nx: number,
  ny: number,
  startMinute: number,
  untilMinute: number,
): void {
  if (fireCrew.length === 0) return;
  const taken = parkedSpots(w, `p${fireCrew[0].id}`);
  const stationRoad = parkingSpot(w, firehouse, taken);
  taken.push(stationRoad);
  const curbSpot = parkingSpot(w, pavement, taken);
  const parkedFacing = roadHeading(w, curbSpot);
  const lead = fireCrew[0];
  lead.buildingId = null;
  lead.orderId = null;
  lead.streetOrder = null;
  lead.pos = { ...stationRoad };
  lead.inVehicle = true;
  clearDestination(lead);
  setDestination(w, lead, curbSpot);
  if (!lead.path.length) {
    lead.dest = { ...curbSpot };
    lead.path = [{ ...curbSpot }];
  }
  fireCrew.forEach((f, idx) => {
    const sideSlot = idx === 0 ? -1.1 : 1.1;
    const target: Vec2 = { x: pavement.x + ny * sideSlot + nx * 0.55, y: pavement.y - nx * sideSlot + ny * 0.55 };
    f.buildingId = null;
    f.orderId = null;
    f.streetOrder = null;
    f.emergencyResponse = {
      week: w.week,
      buildingId: b.id,
      startMinute,
      untilMinute,
      kind: 'fire',
      stage: 'approaching',
      vehicle: true,
      vehicleKind: 'fireEngine',
      leadResponderId: lead.id,
      curbSpot: { ...curbSpot },
      stationRoad: { ...stationRoad },
      parkedFacing,
      homeBuildingId: station?.id,
      home: { ...stationRoad },
      target,
      lookAt: { ...lotCenter },
    };
    if (f !== lead) {
      f.pos = { ...lead.pos };
      f.inVehicle = true;
      f.dest = lead.dest ? { ...lead.dest } : { ...curbSpot };
      f.path = lead.path.map((pt) => ({ ...pt }));
    }
  });
}
/** Nearest intact Fire House (`typeId === 'firehouse'`), falling back to any municipal building only if none exists. */
export function findNearestFireStation(w: WorldState, near: Vec2, excludeBuildingId?: ID): Building | undefined {
  const candidates = buildingList(w).filter(
    (site) => site.state !== 'destroyed' && site.id !== excludeBuildingId,
  );
  const firehouses = candidates
    .filter((site) => site.typeId === 'firehouse')
    .sort((a, c) => dist(w.lots[a.lotId].center, near) - dist(w.lots[c.lotId].center, near));
  if (firehouses.length > 0) return firehouses[0];
  return candidates
    .filter((site) => site.cls === 'municipal')
    .sort((a, c) => Number(c.typeId === 'cityHall') - Number(a.typeId === 'cityHall') || a.id - c.id)[0];
}

function occupantEmergencyPriority(b: Building, p: Person): number {
  if (p.role === 'boss') return 0;
  if (officialRoleTitle(p.role) != null) return 1;
  if (
    p.role === 'lieutenant' ||
    p.role === 'hood' ||
    p.escortOfId != null ||
    p.role === 'accountant' ||
    p.role === 'lawyer'
  ) {
    return 2;
  }
  if (
    p.role === 'police' ||
    p.role === 'fbi' ||
    p.role === 'snitch' ||
    p.role === 'owner' ||
    b.ownerPersonId === p.id ||
    p.role === 'reporter' ||
    p.role === 'clergy'
  ) {
    return 3;
  }
  return 4;
}

/** Called before damage releases managers and destroys resident associations. */
export function startBuildingEmergency(w:WorldState,rng:Rng,b:Building,kind:'fire'|'explosion',delay=0,
  culprit?:Person,forceFatal?:boolean):Person[]{
  const rate = minuteRate();
  const secs=(seconds:number)=>seconds*rate;
  // Those actually inside: a reporter on the newspaper's books but out on the
  // street across town is not caught in its fire.
  // Sort strictly by occupant importance so Bosses, City Officials, Gang Figures,
  // and Shopkeepers are NEVER crowded out by sleeping ambient citizens!
  const inside=w.lots[b.lotId].center;
  const allInside=peopleList(w)
    .filter(p=>p.status==='active'&&p.burningEscape?.week!==w.week&&
      (p.buildingId===b.id||(b.hidesId!=null&&p.buildingId===b.hidesId)||(b.frontId!=null&&p.buildingId===b.frontId))&&
      !p.inVehicle&&!p.dest&&dist(p.pos,inside)<36)
    .sort((a,c)=>occupantEmergencyPriority(b,a)-occupantEmergencyPriority(b,c)||a.id-c.id);
  let citizenRunners=0;
  const residents=allInside.filter(p=>p.role!=='citizen'||++citizenRunners<=3);
  const pavement=buildingDoor(w,b),lot=w.lots[b.lotId],r=blockRect(w.blocks[b.blockId]);
  const facing=lot.facing??(Math.abs(pavement.x-lot.center.x)>Math.abs(pavement.y-lot.center.y)?
    pavement.x<lot.center.x?'west':'east':pavement.y<lot.center.y?'north':'south');
  const nx=facing==='east'?1:facing==='west'?-1:0,ny=facing==='south'?1:facing==='north'?-1:0;
  const startMinute=w.minute+delay*rate;
  residents.forEach((p,i)=>{
    // Two short, unobstructed legs: through the frontage, then along its pavement.
    const end={x:pavement.x+ny*(i%2?-1:1)*(7+i),y:pavement.y-nx*(i%2?-1:1)*(7+i)};
    if(nx)end.y=Math.max(r.y+1.5,Math.min(r.y+r.h-1.5,end.y));
    else end.x=Math.max(r.x+1.5,Math.min(r.x+r.w-1.5,end.x));
    const door={x:pavement.x-nx*1.6,y:pavement.y-ny*1.6};
    p.burningEscape={week:w.week,buildingId:b.id,startMinute:startMinute+secs(.3)*i,
      minutesPerSecond: rate,
      fatal:forceFatal??rng.chance(kind==='fire'?.25:.5),door,pavement:{...pavement},end,
      gangId:culprit?.gangId??null,perpetratorId:culprit?.id??null};
    p.buildingId=null;
    delete p.layingLow;
    p.pos={...door};p.inVehicle=false;p.orderId=null;p.streetOrder=null;clearDestination(p);
  });
  const burning=residents.find(p=>p.burningEscape?.fatal);
  if(burning){
    const bystanders=peopleList(w).filter(p=>p.role==='citizen'&&p.status==='active'&&
      p.buildingId==null&&!p.inVehicle&&p.burningEscape?.week!==w.week&&!p.shockReaction&&p.orderId==null&&!p.streetOrder&&
      Math.abs((p.pos.x-pavement.x)*nx+(p.pos.y-pavement.y)*ny)<2&&
      dist(p.pos,pavement)<15).sort((a,c)=>dist(a.pos,pavement)-dist(c.pos,pavement)).slice(0,6);
    bystanders.forEach((p,i)=>{
      // A short step along this pavement, away from the incident, never into traffic.
      const side=(p.pos.x-pavement.x)*ny-(p.pos.y-pavement.y)*nx>=0?1:-1;
      const to={x:p.pos.x+ny*side*.55,y:p.pos.y-nx*side*.55};
      if(nx)to.y=Math.max(Math.min(r.y+1,p.pos.y),Math.min(Math.max(r.y+r.h-1,p.pos.y),to.y));
      else to.x=Math.max(Math.min(r.x+1,p.pos.x),Math.min(Math.max(r.x+r.w-1,p.pos.x),to.x));
      p.shockReaction={week:w.week,startMinute:startMinute+secs(.8+i*.17),untilMinute:startMinute+secs(14.7+i*.17),
        victimId:burning.id,from:{...p.pos},to,resume:p.dest?{...p.dest}:null};
      clearDestination(p);
    });
  }
  // Reuse existing people. Keep total municipal fire crew bounded even if one is temporarily incapacitated.
  const allLivingFiremen=peopleList(w).filter(p=>p.role==='firefighter'&&p.status!=='dead');
  const firemen=allLivingFiremen.filter(p=>p.status==='active');
  const station=findNearestFireStation(w,pavement,b.id);
  const firehouse=station?buildingDoor(w,station):{x:r.x-1.6,y:r.y-1.6};
  while(firemen.length<2&&allLivingFiremen.length<4){
    const created=createPerson(w,rng,'firefighter',firehouse,{female:false});
    if(station)created.buildingId=station.id;
    allLivingFiremen.push(created);
    firemen.push(created);
  }
  const available=(p:Person)=>p.status==='active'&&!p.emergencyResponse&&!p.policeTask&&p.burningEscape?.week!==w.week&&
    !p.streetOrder&&p.orderId==null&&(!p.inVehicle||(p.role==='firefighter'&&!p.vehicleKey));
  const nearest=(people:Person[])=>people.filter(available).sort((a,c)=>dist(a.pos,pavement)-dist(c.pos,pavement));
  const squadCars = dispatchPoliceFleet(w, {
    desiredOfficers: 1,
    buildingId: b.id,
    lookAt: lot.center,
    durationMinutes: secs(300),
  });
  const police=squadCars.length ? [] : nearest(w.policeIds.map(id=>w.people[id]).filter((p):p is Person=>!!p&&policeOnDuty(w,p))).slice(0,1);
  const fireCrew=nearest(firemen).slice(0,2);
  const reporters=nearest(peopleList(w).filter(p=>p.role==='reporter'&&
    (p.buildingId==null||w.buildings[p.buildingId]?.ownerPersonId!==p.id))).slice(0,1);

  // Police and field reporters respond along pavement/foot routes as before.
  const footResponders=[...police,...reporters];
  footResponders.forEach((p,idx)=>{
    const slot=p.role==='police'?-1:2+idx;
    const target:Vec2={x:pavement.x+ny*slot*1.4+nx*.55,y:pavement.y-nx*slot*1.4+ny*.55};
    p.emergencyResponse={week:w.week,buildingId:b.id,startMinute,untilMinute:startMinute+secs(300),
      kind:p.role==='reporter'?'reporter':'police',stage:'approaching',
      home:{...p.pos},target,lookAt:{...lot.center}};
    clearDestination(p);setDestination(w,p,target);
  });

  // Dispatch the firefighter pair together aboard a single 1920s Fire Engine from the nearest Fire House.
  if (kind === 'fire') {
    activeFireSet(w).add(b.id);
  }
  assignFireEngineCrew(
    w,
    b,
    fireCrew,
    station,
    firehouse,
    pavement,
    lot.center,
    nx,
    ny,
    startMinute,
    startMinute + secs(300),
  );

  addMessage(w,'police',`Police, the fire brigade and the press are responding to the ${kind==='fire'?'fire':'bombing'}.`,pavement);
  return residents;
}

/** The end of an escape: the fatally burned die; a survivor is free to go
 *  about his business again (the record held him on the pavement all week). */
function finishEscape(w:WorldState,rng:Rng,p:Person):void{
  const escape=p.burningEscape;
  if(!escape)return;
  p.buildingId=null;
  if(escape.fatal){
    // The body keeps the record: it is drawn charred where it fell.
    killPerson(w,p,'died from burns after escaping into the street',escape.gangId??undefined,escape.perpetratorId??undefined);
    const method:'arson'|'bombing'=w.buildings[escape.buildingId]?.fireWeek===w.week?'arson':'bombing';
    let loggedCrime;
    if(escape.gangId!=null&&escape.perpetratorId!=null){
      loggedCrime=recordCrime(w,rng,{gangId:escape.gangId,
        perpetratorId:escape.perpetratorId,type:'kill',buildingId:escape.buildingId,victimId:p.id,pos:p.pos,severity:10});
    }
    if(officialRoleTitle(p.role)!=null){
      recordOfficialAssassinationFallout(
        w,
        rng,
        p,
        method,
        escape.buildingId,
        p.pos,
        escape.gangId??null,
        escape.perpetratorId??null,
        loggedCrime,
      );
    }
    addMessage(w,'combat',`${p.name} escaped the building but died from burns.`,p.pos,p.id);
  }else delete p.burningEscape;
}

/** Escapes still under way when the week ends finish with it (week settlement). */
export function settleBurningEscapes(w:WorldState,rng:Rng):void{
  for(const p of peopleList(w)){
    const escape=p.burningEscape;
    if(!escape||escape.week!==w.week||p.status!=='active')continue;
    p.pos={...escapeSample(escape,Infinity).pos};
    finishEscape(w,rng,p);
  }
}

function fireEngineCrewMembers(w: WorldState, leadId: ID): Person[] {
  const out: Person[] = [];
  for (const q of peopleList(w)) {
    if (
      q.status === 'active' &&
      q.emergencyResponse?.week === w.week &&
      q.emergencyResponse.vehicleKind === 'fireEngine' &&
      (q.id === leadId || q.emergencyResponse.leadResponderId === leadId)
    ) {
      out.push(q);
    }
  }
  return out;
}

function syncFireCrewToLead(w: WorldState, lead: Person): void {
  const lr = lead.emergencyResponse;
  if (!lr) return;
  for (const c of fireEngineCrewMembers(w, lead.id)) {
    if (c.id === lead.id) continue;
    c.inVehicle = lead.inVehicle;
    c.pos = { ...lead.pos };
    c.dest = lead.dest ? { ...lead.dest } : null;
    c.path = lead.path.map((pt) => ({ ...pt }));
    c.halted = lead.halted;
    if (c.emergencyResponse) c.emergencyResponse.stage = lr.stage;
  }
}

function finishFireEngineReturn(w: WorldState, lead: Person): void {
  for (const m of fireEngineCrewMembers(w, lead.id)) {
    const mr = m.emergencyResponse;
    m.inVehicle = false;
    clearDestination(m);
    const home = mr?.homeBuildingId != null ? w.buildings[mr.homeBuildingId] : undefined;
    if (home && home.state !== 'destroyed') {
      m.buildingId = home.id;
      m.pos = { ...w.lots[home.lotId].center };
    } else if (mr) {
      m.pos = { ...mr.home };
    }
    delete m.emergencyResponse;
  }
}

function beginFireEngineReturn(w: WorldState, lead: Person, extinguished = false): void {
  const res = lead.emergencyResponse;
  if (!res) return;
  if (extinguished && res.buildingId != null) {
    unextinguishedFires.get(w)?.delete(res.buildingId);
  }
  const boardAt = res.curbSpot ?? lead.pos;
  const returnTo = res.stationRoad ?? res.home;
  res.stage = 'returning';
  lead.pos = { ...boardAt };
  lead.inVehicle = true;
  clearDestination(lead);
  setDestination(w, lead, returnTo);
  if (!lead.dest) {
    finishFireEngineReturn(w, lead);
    return;
  }
  syncFireCrewToLead(w, lead);
}

function uncollectedBodyForResponse(w: WorldState, response: EmergencyResponse): Person | undefined {
  const now = campaignMinute(w);
  const crime = response.crimeId != null ? w.crimes.find((c) => c.id === response.crimeId) : undefined;
  const named = crime?.victimId != null ? w.people[crime.victimId] : undefined;
  if (
    named &&
    named.status === 'dead' &&
    named.bodyRecovery != null &&
    (named.bodyRecovery.collectedAt == null || now < named.bodyRecovery.collectedAt + 1)
  ) {
    return named;
  }
  return peopleList(w).find(
    (q) =>
      q.status === 'dead' &&
      q.bodyRecovery != null &&
      (q.bodyRecovery.collectedAt == null || now < q.bodyRecovery.collectedAt + 1) &&
      dist(q.pos, response.lookAt) <= 14,
  );
}

const CORDON_OFFSETS: readonly [number, number][] = [
  [-2.0, -0.75],
  [2.0, 0.75],
  [-0.9, 1.85],
  [0.9, -1.85],
];

function cordonPostForOfficer(w: WorldState, officer: Person, response: EmergencyResponse): Vec2 {
  const peers = w.policeIds
    .map((id) => w.people[id])
    .filter(
      (q): q is Person =>
        !!q &&
        q.status === 'active' &&
        q.emergencyResponse?.week === w.week &&
        (response.crimeId != null
          ? q.emergencyResponse.crimeId === response.crimeId
          : dist(q.emergencyResponse.lookAt, response.lookAt) <= 6),
    )
    .sort((a, b) => a.id - b.id);
  const slot = Math.max(0, peers.findIndex((q) => q.id === officer.id));
  const basePav = onRoad(w, response.lookAt) ? pavementBeside(w, response.lookAt) : { ...response.lookAt };
  const [ox, oy] = CORDON_OFFSETS[slot % CORDON_OFFSETS.length];
  const candidate = { x: basePav.x + ox, y: basePav.y + oy };
  return onRoad(w, candidate) ? pavementBeside(w, candidate) : candidate;
}

function routeResponderFootStep(w: WorldState, p: Person, goal: Vec2): void {
  if (dist(p.pos, goal) <= 0.8) {
    p.pos = { ...goal };
    clearDestination(p);
    return;
  }
  const crossAllowance = 16 + cityStreetInset(w) * 2.2;
  const dx = Math.abs(goal.x - p.pos.x);
  const dy = Math.abs(goal.y - p.pos.y);
  if (dx <= 44 && dy <= crossAllowance) {
    const mid = { x: p.pos.x, y: goal.y };
    p.dest = { ...goal };
    p.halted = false;
    p.path = dist(p.pos, mid) > 0.5 && dist(mid, goal) > 0.5 ? [mid, { ...goal }] : [{ ...goal }];
    return;
  }
  if (dy <= 44 && dx <= crossAllowance) {
    const mid = { x: goal.x, y: p.pos.y };
    p.dest = { ...goal };
    p.halted = false;
    p.path = dist(p.pos, mid) > 0.5 && dist(mid, goal) > 0.5 ? [mid, { ...goal }] : [{ ...goal }];
    return;
  }
  setDestination(w, p, goal);
}

function tickPoliceSquadResponse(w: WorldState, lead: Person, minutes: number,
  traffic: ReturnType<typeof trafficContext>, rng: Rng, secs: (seconds: number) => number): void {
  const response = lead.emergencyResponse;
  if (!response?.squadCarKey) return;
  const car = policeFleetCar(w, response.squadCarKey);
  const partner = car?.partnerId == null ? undefined : w.people[car.partnerId];
  if (!car || !partner || partner.status !== 'active') {
    lead.inVehicle = false;
    delete lead.emergencyResponse;
    return;
  }
  const mateResponse = partner.emergencyResponse;
  if (!mateResponse) {
    partner.emergencyResponse = { ...response };
  }
  if (response.stage === 'approaching') {
    if (car.state === 'boardingStation') return;
    const arrived = !lead.dest || stepPerson(lead, Math.min(minutes, Math.max(0, w.minute - response.startMinute)), traffic);
    if (!arrived) {
      car.pos = { ...lead.pos };
      syncPoliceFleetPassenger(w, car);
      return;
    }
    car.pos = { ...lead.pos };
    car.state = 'parkedScene';
    delete car.destination;
    response.curbSpot = { ...lead.pos };
    response.parkedFacing = roadHeading(w, lead.pos);
    response.stage = 'working';
    response.arrivedMinute = w.minute;
    lead.inVehicle = false;
    lead.pos = pavementBeside(w, lead.pos);
    clearDestination(lead);
    if (partner.emergencyResponse) {
      partner.emergencyResponse.stage = 'working';
      partner.emergencyResponse.arrivedMinute = w.minute;
      partner.emergencyResponse.curbSpot = { ...response.curbSpot };
      partner.emergencyResponse.parkedFacing = response.parkedFacing;
    }
    partner.inVehicle = false;
    partner.pos = cordonPostForOfficer(w, partner, partner.emergencyResponse!);
    clearDestination(partner);
    if (response.crimeId != null) recordPoliceObservation(w, response.crimeId, lead.id);
    if (response.rescueCaptiveId != null) policeRescueArrival(w, rng, response.rescueCaptiveId);
    return;
  }

  if (response.stage === 'working') {
    const waitingForBody = response.crimeId != null &&
      !!uncollectedBodyForResponse(w, response) &&
      w.minute - response.startMinute < secs(360);
    if (waitingForBody) {
      response.untilMinute = Math.max(response.untilMinute, w.minute + secs(30));
      if (dist(lead.pos, response.lookAt) <= 14) recordPoliceObservation(w, response.crimeId!, lead.id);
      return;
    }
    const readyToLeave = w.minute - (response.arrivedMinute ?? 0) >= secs(response.crimeId == null ? 53 : 18);
    if (!readyToLeave && w.minute <= response.untilMinute) {
      if (response.crimeId != null && dist(lead.pos, response.lookAt) <= 14)
        recordPoliceObservation(w, response.crimeId, lead.id);
      return;
    }

    const curbSpot = response.curbSpot ?? car.pos;
    const curbKerb = pavementBeside(w, curbSpot);
    const reach = 5.5 + cityStreetInset(w);
    const atCurb = (officer: Person) =>
      dist(officer.pos, curbKerb) <= 3.5 || dist(officer.pos, curbSpot) <= reach;
    startPoliceBoarding(w, car, 'boardingScene');
    for (const officer of [lead, partner]) {
      if (officer.buildingId == null && !atCurb(officer)) {
        if (!officer.dest || dist(officer.dest, curbKerb) > 1.5) routeResponderFootStep(w, officer, curbKerb);
        stepPerson(officer, minutes, traffic);
      }
    }
    if ([lead, partner].some((officer) => officer.buildingId != null || !atCurb(officer))) {
      if (!policeBoardingTimedOut(w, car)) return;
      releasePoliceBoarding(w, car);
      const station = w.buildings[car.homeStationId];
      for (const officer of [lead, partner]) {
        const reply = officer.emergencyResponse;
        if (reply?.squadCarKey !== car.key) continue;
        delete reply.squadCarKey;
        delete reply.leadResponderId;
        reply.vehicle = false;
        reply.stage = 'returning';
        reply.home = station ? buildingDoor(w, station) : { ...car.stationSlotPos };
        officer.inVehicle = false;
        if (officer.buildingId == null) setDestination(w, officer, reply.home);
        else delete officer.emergencyResponse;
      }
      return;
    }
    delete car.boardingSince;
    for (const officer of [lead, partner]) {
      officer.pos = { ...car.pos };
      officer.inVehicle = true;
      clearDestination(officer);
      if (officer.emergencyResponse) officer.emergencyResponse.stage = 'returning';
    }
    car.state = 'returning';
    car.pos = { ...curbSpot };
    car.destination = { ...car.stationSlotPos };
    setDestination(w, lead, car.stationSlotPos);
    syncPoliceFleetPassenger(w, car);
    return;
  }

  if (lead.inVehicle) {
    if (lead.dest && !stepPerson(lead, Math.min(minutes, Math.max(0, w.minute - response.startMinute)), traffic)) {
      car.pos = { ...lead.pos };
      syncPoliceFleetPassenger(w, car);
      return;
    }
    car.pos = { ...car.stationSlotPos };
    const station = w.buildings[car.homeStationId];
    if (station && dist(car.stationSlotPos, buildingDoor(w, station)) <= 28) {
      for (const officer of [lead, partner]) {
        clearDestination(officer);
        officer.inVehicle = false;
        officer.buildingId = station.id;
        officer.pos = { ...w.lots[station.lotId].center };
      }
      delete lead.emergencyResponse;
      delete partner.emergencyResponse;
      car.state = 'parkedStation';
      car.driverId = car.partnerId = null;
      delete car.destination;
      delete car.crimeId;
      delete car.taskTarget;
      return;
    }
    for (const officer of [lead, partner]) {
      officer.inVehicle = false;
      clearDestination(officer);
      if (station) setDestination(w, officer, buildingDoor(w, station));
    }
    syncPoliceFleetPassenger(w, car);
    return;
  }

  const station = w.buildings[car.homeStationId];
  if (!station) return;
  const door = buildingDoor(w, station);
  for (const officer of [lead, partner]) {
    if (!officer.dest && dist(officer.pos, door) > 3.2) routeResponderFootStep(w, officer, door);
    if (officer.dest) stepPerson(officer, minutes, traffic);
    if (!officer.dest && dist(officer.pos, door) <= 3.2) {
      clearDestination(officer);
      officer.buildingId = station.id;
      officer.pos = { ...w.lots[station.lotId].center };
      officer.inVehicle = false;
    }
  }
  if ([lead, partner].every((officer) => officer.buildingId === station.id)) {
    delete lead.emergencyResponse;
    delete partner.emergencyResponse;
    car.state = 'parkedStation';
    car.driverId = car.partnerId = null;
    delete car.destination;
    delete car.crimeId;
  }
}

export function tickBuildingEmergencies(w:WorldState,rng:Rng,minutes:number):void{
  const secs = (seconds: number) => seconds * minuteRate();
  const traffic=trafficContext(w);
  tickPoliceFleet(w, minutes);
  for(const p of peopleList(w)){
    const shock=p.shockReaction;
    if(shock){
      if(shock.week!==w.week||p.status!=='active'||w.minute>=shock.untilMinute){
        delete p.shockReaction;
        if(p.status==='active'&&shock.resume&&!p.streetOrder&&p.orderId==null)setDestination(w,p,shock.resume);
      }else if(w.minute>=shock.startMinute){p.pos={...shock.to};clearDestination(p);}
    }
    const escape=p.burningEscape;
    if(escape&&escape.week===w.week&&p.status==='active'){
      const sample=escapeSample(escape,w.minute);p.pos=sample.pos;clearDestination(p);
      if(sample.finished)finishEscape(w,rng,p);
    }
    const response=p.emergencyResponse;
    if(!response)continue;
    if (response.squadCarKey) {
      const leadId = response.leadResponderId ?? p.id;
      if (leadId !== p.id) continue;
      if (p.status !== 'active' || p.streetOrder || p.orderId != null) {
        const car = policeFleetCar(w, response.squadCarKey);
        if (car) { car.state = 'returning'; car.driverId = car.partnerId = null; }
        delete p.emergencyResponse;
        continue;
      }
      tickPoliceSquadResponse(w, p, minutes, traffic, rng, secs);
      continue;
    }
    if(response.week!==w.week||p.status!=='active'||p.streetOrder||p.orderId!=null){
      const wasInVehicle=p.inVehicle;
      if(response.vehicleKind==='fireEngine'&&response.leadResponderId===p.id){
        const mate=peopleList(w).find(q=>q.id!==p.id&&q.status==='active'&&
          q.emergencyResponse?.week===w.week&&q.emergencyResponse.vehicleKind==='fireEngine'&&
          q.emergencyResponse.leadResponderId===p.id);
        if(mate?.emergencyResponse){
          mate.emergencyResponse.leadResponderId=mate.id;
          mate.inVehicle=wasInVehicle;
          if(wasInVehicle){
            mate.pos={...p.pos};
            mate.dest=p.dest?{...p.dest}:null;
            mate.path=p.path.map(pt=>({...pt}));
          }
        }
      }
      p.inVehicle=false;
      // A responder the week (not an order) relieved still returns home.
      if(p.status==='active'&&!p.streetOrder&&p.orderId==null)setDestination(w,p,response.home);
      else if(p.status!=='active')clearDestination(p);
      delete p.emergencyResponse;continue;
    }

    // Shared 1920s Fire Engine crew lifecycle: outbound -> curbside working -> board & return to Fire House.
    if(response.vehicleKind==='fireEngine'){
      if(response.leadResponderId!=null&&response.leadResponderId!==p.id){
        const lead=w.people[response.leadResponderId];
        if(lead&&lead.status==='active'&&lead.emergencyResponse?.week===w.week&&lead.emergencyResponse.vehicleKind==='fireEngine'){
          continue;
        }
        response.leadResponderId=p.id;
      }
      if(w.minute<response.startMinute)continue;
      if(response.stage==='working'){
        if(w.minute-(response.arrivedMinute??0)>=secs(53)||w.minute>response.untilMinute){
          beginFireEngineReturn(w,p,true);
        }
        continue;
      }
      const stepMinutes=Math.min(minutes,w.minute-response.startMinute);
      const arrived=!p.dest||stepPerson(p,stepMinutes,traffic);
      if(arrived){
        if(response.stage==='returning'){
          finishFireEngineReturn(w,p);
        }else{
          const heading=roadHeading(w,response.curbSpot??p.pos);
          for(const m of fireEngineCrewMembers(w,p.id)){
            const mr=m.emergencyResponse!;
            m.inVehicle=false;
            m.pos={...mr.target};
            clearDestination(m);
            mr.stage='working';
            mr.arrivedMinute=w.minute;
            mr.untilMinute=Math.max(mr.untilMinute,w.minute+secs(55));
            mr.parkedFacing=heading;
          }
        }
      }else{
        syncFireCrewToLead(w,p);
        if(w.minute>response.untilMinute&&response.stage!=='returning'){
          beginFireEngineReturn(w,p,false);
        }
      }
      continue;
    }

    if(w.minute<response.startMinute)continue;
    if(response.stage==='working'){
      if(response.kind==='reporter'&&Math.floor(w.minute-(response.arrivedMinute??0))%Math.round(secs(20))===0)presentPhoto(w,p);
      const waitingForBody =
        response.kind === 'police' &&
        response.crimeId != null &&
        !!uncollectedBodyForResponse(w, response) &&
        w.minute - response.startMinute < secs(360);
      if (waitingForBody) {
        response.untilMinute = Math.max(response.untilMinute, w.minute + secs(30));
        if (p.dest) stepPerson(p, minutes, traffic);
        if (response.crimeId != null && dist(p.pos, response.lookAt) <= 14) {
          recordPoliceObservation(w, response.crimeId, p.id);
        }
        continue;
      }
      const readyToLeave = w.minute - (response.arrivedMinute ?? 0) >= secs(response.crimeId == null ? 53 : 18);
      if (!readyToLeave) {
        if (p.dest) stepPerson(p, minutes, traffic);
        if (response.kind === 'police' && response.crimeId != null && dist(p.pos, response.lookAt) <= 14) {
          recordPoliceObservation(w, response.crimeId, p.id);
        }
      } else if (response.vehicle && response.curbSpot && dist(p.pos, response.curbSpot) > 3.0) {
        response.untilMinute = Math.max(response.untilMinute, w.minute + secs(20));
        if (!p.dest || dist(p.dest, response.curbSpot) > 1.2) {
          routeResponderFootStep(w, p, response.curbSpot);
        }
        stepPerson(p, minutes, traffic);
        if (dist(p.pos, response.curbSpot) <= 3.0) {
          response.stage = 'returning';
          p.pos = { ...response.curbSpot };
          p.inVehicle = true;
          clearDestination(p);
          setDestination(w, p, response.home);
        }
      } else {
        response.stage='returning';
        if(response.vehicle){
          if(response.curbSpot)p.pos={...response.curbSpot};
          p.inVehicle=true;
          clearDestination(p);
        }
        setDestination(w,p,response.home);
      }
    }else if(p.dest&&stepPerson(p,Math.min(minutes,w.minute-response.startMinute),traffic)){
      if(response.stage==='returning'){
        if(response.vehicle)p.inVehicle=false;
        const home=response.homeBuildingId==null?undefined:w.buildings[response.homeBuildingId];
        if(home){clearDestination(p);p.buildingId=home.id;p.pos={...w.lots[home.lotId].center};}
        delete p.emergencyResponse;
      } else {
        if(response.vehicle){
          const curb={...p.pos};
          response.curbSpot=curb;
          response.parkedFacing=roadHeading(w,curb);
          p.inVehicle=false;
          if(onRoad(w,p.pos))p.pos=pavementBeside(w,p.pos);
        }
        response.stage='working';response.arrivedMinute=w.minute;if(response.kind==='reporter')presentPhoto(w,p);
        if (response.kind === 'police' && response.crimeId != null) {
          recordPoliceObservation(w,response.crimeId,p.id);
          const post = cordonPostForOfficer(w, p, response);
          if (dist(p.pos, post) > 1.2) routeResponderFootStep(w, p, post);
        }
        if (response.rescueCaptiveId != null) policeRescueArrival(w,rng,response.rescueCaptiveId);
      }
    }
    // Out of time on the job: begin the return leg rather than dropping the
    // response record. A long route must still be allowed to reach the saved
    // home (and, for a night call, re-enter that home) after the deadline.
    if(w.minute>response.untilMinute && response.stage!=='returning'){
      response.stage='returning';
      if(response.vehicle){
        if(response.curbSpot)p.pos={...response.curbSpot};
        p.inVehicle=true;
        clearDestination(p);
      }
      setDestination(w,p,response.home);
    }
  }

  // Dispatch freed or replacement Fire Engine crews to any remaining unextinguished fires.
  const pendingFires = unextinguishedFires.get(w);
  if (pendingFires && pendingFires.size > 0) {
    for (const fireBuildingId of [...pendingFires]) {
      const site = w.buildings[fireBuildingId];
      if (!site || (site.state === 'trading' && site.fireWeek == null)) {
        pendingFires.delete(fireBuildingId);
        continue;
      }
      const alreadyAssigned = peopleList(w).some(
        (q) =>
          q.status === 'active' &&
          q.emergencyResponse?.week === w.week &&
          q.emergencyResponse.kind === 'fire' &&
          q.emergencyResponse.buildingId === fireBuildingId &&
          (q.emergencyResponse.stage === 'approaching' || q.emergencyResponse.stage === 'working'),
      );
      if (alreadyAssigned) continue;

      const lot = w.lots[site.lotId];
      const blk = w.blocks[site.blockId];
      if (!lot || !blk) {
        pendingFires.delete(fireBuildingId);
        continue;
      }
      const pavement = buildingDoor(w, site);
      const r = blockRect(blk);
      const station = findNearestFireStation(w, pavement, site.id);
      const firehouse = station ? buildingDoor(w, station) : { x: r.x - 1.6, y: r.y - 1.6 };

      const allLivingFiremen = peopleList(w).filter((q) => q.role === 'firefighter' && q.status !== 'dead');
      const firemen = allLivingFiremen.filter((q) => q.status === 'active');
      while (firemen.length < 2 && allLivingFiremen.length < 4) {
        const created = createPerson(w, rng, 'firefighter', firehouse, { female: false });
        if (station) created.buildingId = station.id;
        allLivingFiremen.push(created);
        firemen.push(created);
      }
      const available = (q: Person) =>
        q.status === 'active' &&
        !q.emergencyResponse &&
        !q.policeTask &&
        q.burningEscape?.week !== w.week &&
        !q.streetOrder &&
        q.orderId == null &&
        (!q.inVehicle || (q.role === 'firefighter' && !q.vehicleKey));
      const crew = firemen
        .filter(available)
        .sort((a, c) => dist(a.pos, pavement) - dist(c.pos, pavement))
        .slice(0, 2);
      if (crew.length === 0) continue;

      const facing =
        lot.facing ??
        (Math.abs(pavement.x - lot.center.x) > Math.abs(pavement.y - lot.center.y)
          ? pavement.x < lot.center.x
            ? 'west'
            : 'east'
          : pavement.y < lot.center.y
            ? 'north'
            : 'south');
      const nx = facing === 'east' ? 1 : facing === 'west' ? -1 : 0;
      const ny = facing === 'south' ? 1 : facing === 'north' ? -1 : 0;
      assignFireEngineCrew(
        w,
        site,
        crew,
        station,
        firehouse,
        pavement,
        lot.center,
        nx,
        ny,
        w.minute,
        w.minute + secs(300),
      );
    }
  }
}
