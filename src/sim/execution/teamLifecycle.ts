import { handleDiplomacyOnPersonDeath } from '../ai/diplomacyWarfare';
import { MEMBER_DEATH_FEAR, shiftAttitude } from '../attitudes';
import { releaseAllAssignedGuardsOnBuilding, releaseAssignedBuildingGuard } from '../buildingGuards';
import { campaignMinute, stampedMinute } from '../calendar';
import { freeCaptive, invalidateRansomOffersForCaptive } from '../captivity';
import { assignValidGangHqIfMissing } from '../premises';
import { caseEvidenceStrength, refreshCaseIdentity } from '../caseEvidence';
import { hoodPayDemand, newId } from '../citygen';
import { emptyVehicles, ORDERS, VEHICLE_ORDER, WEAPON_ORDER } from '../constants';
import { buildingList, peopleList } from '../entityLists';
import { addMessage } from '../events';
import { recoverExportGoods } from '../exportGoods';
import { ensureUnionBossSeated, isTradeUnion } from '../laborUnions';
import { clearDestination, setDestination } from '../movement';
import { originalWageQuote } from '../originalWages';
import { rememberPersonalEvent } from '../personalHistory';
import { presentDeath } from '../presentationEvents';
import { reclaimStaffVehicle } from '../specialists';
import { closeCourtCase, handleJurorViolenceBlowback } from '../rtsCourts';
import { onMayorDeath, refreshNominees } from '../systems/politics';
import { ejectCompromisedHideoutOccupants } from '../streetBuilding';
import { alight, dismount, releaseTransportOrder, sendHome } from '../transport';
import type { Building, Gang, ID, LiveAlertKind, MessageCategory, Order, Person, Team, Vec2, WorldState } from '../types';
import { allBuildings, dist, typeOf } from '../world';

export function reportToGang(
  w: WorldState,
  gangId: ID,
  category: MessageCategory,
  text: string,
  pos: Vec2 | null = null,
  personId: ID | null = null,
  sound?: 'gunshot',
  buildingId?: ID | null,
  alertKind?: LiveAlertKind,
  blockId?: ID | null,
): void {
  if (!w.gangs[gangId]?.isPlayer) return;
  addMessage(w, category, text, pos, personId, sound, buildingId, alertKind, blockId);
}

export function orderActors(w: WorldState, order: Order): Person[] {
  const out: Person[] = [];
  for (const id of order.assignedIds) {
    const p = w.people[id];
    if (p && p.orderId === order.id && p.status === 'active' && p.burningEscape?.week !== w.week) out.push(p);
  }
  return out;
}

export function nearestOffice(w: WorldState, gangId: ID, near: Vec2): Building | null {
  let best: Building | null = null;
  let bestD = Infinity;
  for (const b of allBuildings(w)) {
    if (b.ownerGangId !== gangId || (!b.isHQ && b.typeId !== 'office') || b.state === 'destroyed') continue;
    const d = dist(w.lots[b.lotId].center, near);
    if (d < bestD) {
      bestD = d;
      best = b;
    }
  }
  return best;
}

export function releaseGuardPost(w: WorldState, personId: ID): void {
  for (const b of buildingList(w)) if (b.guardIds.includes(personId))
    b.guardIds = b.guardIds.filter(id => id !== personId);
}

export function finishOrder(w: WorldState, order: Order, failReason: string | null, shelterCrew = false): void {
  if (order.kidnapDelivery) {
    const captive = w.people[order.kidnapDelivery.victimId];
    if (captive?.capturedBy === order.gangId) freeCaptive(w, captive, `${captive.name} escaped during transport.`);
    delete order.kidnapDelivery;
  }
  releaseTransportOrder(w, order.id);
  if (failReason) recoverExportGoods(w, order);
  const partly = !!failReason && order.completedTargets > 0;
  order.state = failReason && !partly ? 'failed' : 'done';
  order.failReason = failReason;
  delete order.dispatchWaitReason;
  delete order.ambushTargetId;
  delete order.targetPaid;
  delete order.driveByLurkUntil;
  delete order.getawayToVehicle;
  delete order.fusePlanted;
  if (failReason) {
    reportToGang(w, order.gangId, 'failed', `${partly ? 'Order cut short' : 'Order failed'}: ${ORDERS[order.type].name} — ${failReason}`);
  }
  for (const id of order.assignedIds) {
    const p = w.people[id];
    if (!p || p.orderId !== order.id) continue;
    if (order.type === 'guardBusiness') releaseGuardPost(w, p.id);
    delete p.sprintLeg;
    p.orderId = null;
    if (p.status === 'active' && p.buildingId == null) {
      sendHome(w, p, shelterCrew);
    }
  }
  order.assignedIds = [];
}

/** A closed site must not regain stale guards on the following tick. */
export function stopBusinessGuards(w: WorldState, b: Building, reason: string): void {
  for (const order of Object.values(w.orders)) {
    if (order.type === 'guardBusiness' && order.targetBuildingIds.includes(b.id) &&
        order.state !== 'done' && order.state !== 'failed') finishOrder(w, order, reason);
  }
  releaseAllAssignedGuardsOnBuilding(w, b);
  b.guardIds = [];
}

function releaseManager(w: WorldState, b: Building): void {
  if (b.managerId == null) return;
  const mgr = w.people[b.managerId];
  b.managerId = null;
  if (!mgr) return;
  mgr.buildingId = null;
  delete mgr.layingLow;
  const gangId = b.ownerGangId;
  if (gangId != null) {
    const gang = w.gangs[gangId];
    if (gang && !gang.poolIds.includes(mgr.id)) gang.poolIds.push(mgr.id);
    const office = nearestOffice(w, gangId, mgr.pos);
    if (office) setDestination(w, mgr, w.lots[office.lotId].center);
  }
}

/** Indestructible municipal & civic landmarks clamp structural damage at `'damaged'` (never `'destroyed'`). */
export function isIndestructibleCivicLandmark(b: Building): boolean {
  return b.cls === 'municipal';
}

export function damageBuilding(w: WorldState, b: Building, severity: number): void {
  if (b.state === 'destroyed') return;
  delete b.repairCompleteWeek;
  delete b.resumeTradingWeek;
  if (isIndestructibleCivicLandmark(b)) {
    b.state = 'damaged';
    const t = typeOf(b);
    b.repairCost = Math.round((t?.cost ?? 12000) * (0.18 + severity * 0.3));
    b.repairCompleteWeek = w.week + 1;
    return;
  }
  if (severity >= 0.8 && b.state === 'damaged') return destroyBuilding(w, b);
  b.state = 'damaged';
  const t = typeOf(b);
  b.repairCost = Math.round((t?.cost ?? 4000) * (0.18 + severity * 0.3));
  releaseManager(w, b);
  if (b.hidesId != null) {
    const hidden = w.buildings[b.hidesId];
    if (hidden) {
      if (hidden.state === 'trading') hidden.state = 'ceased';
      delete hidden.resumeTradingWeek;
    }
  }
}

export function burnBuilding(w: WorldState, b: Building): void {
  ejectCompromisedHideoutOccupants(w, b, 'fire');
  if (b.hidesId != null && w.buildings[b.hidesId]) {
    ejectCompromisedHideoutOccupants(w, w.buildings[b.hidesId], 'fire');
  }
  damageBuilding(w, b, .85);
  if (!isIndestructibleCivicLandmark(b) && b.state === 'damaged') b.fireWeek = w.week;
}

export function destroyBuilding(w: WorldState, b: Building): void {
  if (isIndestructibleCivicLandmark(b)) {
    ejectCompromisedHideoutOccupants(w, b, 'explosion');
    damageBuilding(w, b, 1.0);
    const blk = w.blocks[b.blockId];
    blk.squalor = Math.min(100, blk.squalor + 4);
    blk.landValue = Math.max(5, blk.landValue - 3);
    return;
  }
  ejectCompromisedHideoutOccupants(w, b, 'explosion');
  if (b.hidesId != null && w.buildings[b.hidesId]) {
    ejectCompromisedHideoutOccupants(w, w.buildings[b.hidesId], 'front destroyed');
  }
  delete b.repairCompleteWeek;
  delete b.resumeTradingWeek; delete b.fbiRaidWeek;
  delete b.driveBySuppressedUntil;
  delete b.embargoGangId;
  delete b.unionCooldownUntil;
  delete b.strikeUntil;
  delete b.strikeByGangId;
  releaseManager(w, b);
  if (b.hidesId != null) {
    const hidden = w.buildings[b.hidesId];
    if (hidden) {
      if (w.lots[hidden.lotId]?.buildingId !== hidden.id) {
        releaseManager(w, hidden);
        stopBusinessGuards(w, hidden, 'The front building was destroyed.');
        for (const captive of peopleList(w)) {
          if (captive.status === 'kidnapped' && captive.captivity?.stage === 'held' && captive.captivity.officeId === hidden.id) {
            freeCaptive(w, captive, `${captive.name} escaped after the safe house was destroyed.`);
          }
        }
        hidden.frontId = null;
        hidden.ownerGangId = null;
        hidden.cls = 'empty';
        hidden.typeId = 'emptyLand';
        hidden.state = 'empty';
        hidden.cover = 0;
        delete hidden.resumeTradingWeek;
      } else {
        hidden.state = 'ceased';
        hidden.frontId = null;
        delete hidden.resumeTradingWeek;
      }
    }
    b.hidesId = null;
  }
  if (b.frontId != null) {
    const front = w.buildings[b.frontId];
    if (front && front.hidesId === b.id) front.hidesId = null;
    b.frontId = null;
  }
  const wasHQ = b.isHQ;
  const previousOwnerId = b.ownerGangId;
  b.state = 'destroyed';
  b.protection = null;
  b.isHQ = false;
  if (wasHQ && previousOwnerId != null) {
    const ownerGang = w.gangs[previousOwnerId];
    if (ownerGang && ownerGang.hqBuildingId === b.id) ownerGang.hqBuildingId = null;
    assignValidGangHqIfMissing(w, previousOwnerId);
  }
  for (const captive of peopleList(w)) {
    if (captive.status === 'kidnapped' && captive.captivity?.stage === 'held' && captive.captivity.officeId === b.id) {
      freeCaptive(w, captive, `${captive.name} escaped after the safe house was destroyed.`);
    }
  }
  const blk = w.blocks[b.blockId];
  blk.squalor = Math.min(100, blk.squalor + 6);
  blk.landValue = Math.max(5, blk.landValue - 4);
}

/** How long a beating keeps a man down before he gets up on his own. */
export const BEATEN_MINUTES = 120;

/** A beaten man drops what he was doing and stays down for a while. */
export function knockDown(w: WorldState, victim: Person): void {
  victim.status = 'beaten';
  victim.orderId = null;
  victim.streetOrder = null;
  clearDestination(victim);
  victim.beatenUntil = stampedMinute(w) + BEATEN_MINUTES;
}

export function setLieutenantPay(w: WorldState, gang: Gang, hood: Person): void {
  if (w.cityLayout?.original) {
    const quote = originalWageQuote(hood, gang.id);
    if (quote > hood.payDemand + 20) hood.payDemand = quote;
  } else hood.payDemand = Math.max(hood.payDemand, hoodPayDemand(hood, 'lieutenant'));
  hood.pay = hood.payDemand;
}

export function disbandTeam(w: WorldState, gang: Gang, teamId: ID, keepLieutenant: boolean): void {
  const team = w.teams[teamId];
  if (!team || team.gangId !== gang.id) return;
  for (const id of team.orderIds) { const o = w.orders[id]; if (o) recoverExportGoods(w, o, !orderActors(w, o).length); }
  for (const [key, v] of Object.entries(w.vehicleFleet ?? {})) if (v.teamId === teamId) {
    if (v.cargo) {
      v.cargo.purpose = 'return'; v.cargo.orderId = null; v.orderId = null;
      v.slot += (gang.vehicles[v.kind] ?? 0); v.teamId = null;
      const newKey = `cache:${gang.id}:${v.kind}:${v.slot}`;
      w.vehicleFleet![newKey] = v;
      for (const id of v.occupantIds) w.people[id].vehicleKey = newKey;
    } else for (const id of [...v.occupantIds]) { const p = w.people[id]; if (p) dismount(w, p); }
    delete w.vehicleFleet![key];
  }
  for (const kind of VEHICLE_ORDER) gang.vehicles[kind] = (gang.vehicles[kind] ?? 0) + (team.vehicles[kind] ?? 0);
  for (const kind of WEAPON_ORDER) gang.weapons[kind] = (gang.weapons[kind] ?? 0) + (team.weapons[kind] ?? 0);
  for (const oid of team.orderIds) {
    const order = w.orders[oid];
    if (order) {
      if (order.kidnapDelivery) {
        const captive = w.people[order.kidnapDelivery.victimId];
        if (captive?.capturedBy === order.gangId) {
          freeCaptive(w, captive, `${captive.name} escaped when the crew was broken up.`);
        }
        delete order.kidnapDelivery;
      }
      releaseTransportOrder(w, order.id);
      recoverExportGoods(w, order, !orderActors(w, order).length);
      for (const id of order.assignedIds) {
        if (order.type === 'guardBusiness') releaseGuardPost(w, id);
        const p = w.people[id];
        if (p && p.orderId === oid) p.orderId = null;
      }
    }
    delete w.orders[oid];
  }
  for (const id of team.memberIds) {
    const m = w.people[id];
    if (!m || m.status === 'dead') continue;
    if (m.resumeOrderId != null && !w.orders[m.resumeOrderId]) delete m.resumeOrderId;
    m.teamId = null;
    if (!gang.poolIds.includes(id)) gang.poolIds.push(id);
    if (m.vehicleKey) sendHome(w, m);
  }
  if (keepLieutenant) {
    const lt = w.people[team.lieutenantId];
    if (lt && lt.status !== 'dead') {
      if (lt.resumeOrderId != null && !w.orders[lt.resumeOrderId]) delete lt.resumeOrderId;
      lt.role = 'hood';
      lt.teamId = null;
      if (!gang.poolIds.includes(lt.id)) gang.poolIds.push(lt.id);
      if (lt.vehicleKey) sendHome(w, lt);
    }
  }
  gang.teamIds = gang.teamIds.filter((id) => id !== teamId);
  delete w.teams[teamId];
}

export function replaceLieutenant(w: WorldState, gang: Gang, t: Team): void {
  const lt = w.people[t.lieutenantId];
  const stand = t.memberIds
    .map((id) => w.people[id])
    .filter((p) => p && p.status === 'active')
    .sort(
      (a, b) =>
        b.skills.organization + b.skills.intelligence - (a.skills.organization + a.skills.intelligence),
    )[0];
  if (!stand) {
    if (!lt || lt.status === 'dead') disbandTeam(w, gang, t.id, false);
    return;
  }
  t.memberIds = t.memberIds.filter((id) => id !== stand.id);
  if (lt && lt.status !== 'dead') {
    lt.role = 'hood';
    if (!t.memberIds.includes(lt.id)) t.memberIds.push(lt.id);
  }
  stand.role = 'lieutenant';
  stand.teamId = t.id;
  setLieutenantPay(w, gang, stand);
  t.lieutenantId = stand.id;
  t.name = `${stand.name.split(' ')[0]}'s Crew`;
  w.weekLog.push(`${stand.name} has taken over the crew for ${gang.name}.`);
}

export function promoteToLieutenant(w: WorldState, gang: Gang, hood: Person): Team | null {
  if (gang.teamIds.length >= 8) return null;
  if (hood.teamId != null) {
    const old = w.teams[hood.teamId];
    if (old) old.memberIds = old.memberIds.filter((id) => id !== hood.id);
  }
  gang.poolIds = gang.poolIds.filter((id) => id !== hood.id);
  hood.role = 'lieutenant';
  setLieutenantPay(w, gang, hood);
  const team: Team = {
    id: newId(w),
    gangId: gang.id,
    lieutenantId: hood.id,
    name: `${hood.name.split(' ')[0]}'s Crew`,
    memberIds: [],
    weapons: { pistol: 0, shotgun: 0, rifle: 0, tommy: 0, twinPistols: 0, explosives: 0 },
    vehicles: emptyVehicles(),
    allocatedBlockIds: [],
    orderIds: [],
    timeUsed: 0,
  };
  w.teams[team.id] = team;
  gang.teamIds.push(team.id);
  hood.teamId = team.id;
  return team;
}

export function killPerson(
  w: WorldState,
  p: Person,
  reason: string,
  causeGangId?: ID,
  killerPersonId?: ID,
): void {
  const wasInVehicle = p.inVehicle;
  const savedPos = { ...p.pos };
  const savedDest = p.dest ? { ...p.dest } : null;
  const savedPath = p.path.map((pt) => ({ ...pt }));
  alight(w, p);
  p.inVehicle = false;
  if (p.status === 'dead') return;
  invalidateRansomOffersForCaptive(w, p.id);
  handleDiplomacyOnPersonDeath(
    w,
    p,
    (causeGangId ?? p.capturedBy ?? p.burningEscape?.gangId) ?? undefined,
    killerPersonId,
  );
  if (p.emergencyResponse?.vehicleKind === 'fireEngine' && p.emergencyResponse.leadResponderId === p.id) {
    const mate = peopleList(w).find(
      (q) =>
        q.id !== p.id &&
        q.status === 'active' &&
        q.emergencyResponse?.week === w.week &&
        q.emergencyResponse.vehicleKind === 'fireEngine' &&
        q.emergencyResponse.leadResponderId === p.id,
    );
    if (mate?.emergencyResponse) {
      mate.emergencyResponse.leadResponderId = mate.id;
      mate.inVehicle = wasInVehicle;
      if (wasInVehicle) {
        mate.pos = savedPos;
        mate.dest = savedDest;
        mate.path = savedPath;
      }
    }
  }
  const diedOnStreet = (p.status === 'active' || p.status === 'beaten') && p.buildingId == null && !p.captivity;
  if (!p.burningEscape?.fatal) presentDeath(w, p);
  p.status = 'dead';
  const gangId = causeGangId ?? p.capturedBy ?? p.burningEscape?.gangId;
  for (const relative of peopleList(w)) {
    if (relative.status === 'dead' || relative.id === p.id ||
        relative.familyOfId !== p.id && p.familyOfId !== relative.id) continue;
    rememberPersonalEvent(w, relative, { kind: 'familyKilled', personId: p.id,
      ...(gangId == null ? {} : { gangId }), intensity: 100 });
    if (gangId != null) shiftAttitude(relative, gangId, 90, 30);
  }
  delete p.policeTask;
  delete p.custody;
  delete p.emergencyResponse;
  delete p.shockReaction;
  delete p.resumeOrderId;
  if (p.orderId != null) {
    const order = w.orders[p.orderId];
    if (order) order.assignedIds = order.assignedIds.filter((id) => id !== p.id);
  }
  p.hp = 0;
  p.dest = null;
  p.path = [];
  p.orderId = null;
  p.streetOrder = null;
  p.diedWeek = w.week;
  p.diedAt = campaignMinute(w);
  p.bodyRecovery = diedOnStreet ? {} : null;
  if (p.gangId != null && w.gangs[p.gangId]) {
    for (const q of peopleList(w))
      if (q.gangId === p.gangId && q.id !== p.id && q.status !== 'dead') shiftAttitude(q, p.gangId, 0, MEMBER_DEATH_FEAR);
  }
  if (p.id === w.mayorId) onMayorDeath(w);
  else if (w.election.active && w.election.candidates.some(c => c.id === p.id && c.kind !== 'gang')) refreshNominees(w);

  handleJurorViolenceBlowback(w, gangId, p.id, 'kill');

  // A silenced witness: the open case against the killer's gang loses him at once.
  for (const court of Object.values(w.cases ?? {})) {
    if (court.statesWitnessId !== p.id && !court.witnessIds.includes(p.id)) continue;
    const silenced = new Set(court.silencedWitnessIds ?? []);
    silenced.add(p.id);
    court.silencedWitnessIds = [...silenced];
    court.witnessIds = court.witnessIds.filter((id) => id !== p.id);
    if (court.statesWitnessId === p.id) delete court.statesWitnessId;

    for (const crime of w.crimes) {
      if (court.sourceCrimeId != null && crime.id !== court.sourceCrimeId) continue;
      if (crime.police?.statements) {
        for (const statement of crime.police.statements) {
          if (statement.witnessId === p.id) statement.withdrawn = true;
        }
        crime.police.evidence = crime.police.evidence.filter((evidence) => evidence.witnessId !== p.id);
        refreshCaseIdentity(w, crime, court);
        court.strength = caseEvidenceStrength(w, crime, court);
        if (court.strength < 25 || crime.police.identityConfidence < 65) {
          closeCourtCase(w, court, 'dismissed');
        }
      }
    }
    if (w.gangs[court.gangId]?.isPlayer) {
      addMessage(w, 'waiting', `Key witness ${p.name} has been silenced \u2014 prosecution case weakened!`, p.pos, p.id);
    }
  }

  for (const gang of Object.values(w.gangs)) {
    gang.poolIds = gang.poolIds.filter((id) => id !== p.id);
    if (gang.guardPoolIds) gang.guardPoolIds = gang.guardPoolIds.filter((id) => id !== p.id);
    gang.prisonerIds = gang.prisonerIds.filter((id) => id !== p.id);
    gang.recruitIds = gang.recruitIds.filter((id) => id !== p.id);
    gang.knownPeople = gang.knownPeople.filter((id) => id !== p.id);
    gang.employedPoliceIds = gang.employedPoliceIds.filter((id) => id !== p.id);
    if (gang.prisonIntel) {
      for (const [k, intel] of Object.entries(gang.prisonIntel)) {
        if (intel.sourceId === p.id) delete gang.prisonIntel[Number(k)];
      }
      if (!Object.keys(gang.prisonIntel).length) delete gang.prisonIntel;
    }
    if (gang.accountantId === p.id) { reclaimStaffVehicle(w, gang, 'accountant'); gang.accountantId = null; }
    if (gang.lawyerId === p.id) { reclaimStaffVehicle(w, gang, 'lawyer'); gang.lawyerId = null; }
  }
  for (const t of Object.values(w.teams)) {
    t.memberIds = t.memberIds.filter((id) => id !== p.id);
  }
  for (const t of Object.values(w.teams)) {
    const gang = w.gangs[t.gangId];
    if (t.lieutenantId === p.id && gang) replaceLieutenant(w, gang, t);
  }
  p.teamId = null;
  p.capturedBy = null;
  p.interrogationValue = 0;
  delete p.captivity;

  const widowedUnions: Building[] = [];
  for (const b of buildingList(w)) {
    if (b.managerId === p.id) b.managerId = null;
    if (b.ownerPersonId === p.id) {
      b.ownerPersonId = null;
      if (isTradeUnion(b)) widowedUnions.push(b);
    }
    if (b.guardIds.includes(p.id)) b.guardIds = b.guardIds.filter((id) => id !== p.id);
  }
  p.buildingId = null;
  releaseAssignedBuildingGuard(w, p, true);
  for (const union of widowedUnions) {
    ensureUnionBossSeated(w, union, true);
  }

  w.judgeIds = w.judgeIds.filter((id) => id !== p.id);
  w.daIds = w.daIds.filter((id) => id !== p.id);
  w.policeIds = w.policeIds.filter((id) => id !== p.id);
  w.fbiIds = w.fbiIds.filter((id) => id !== p.id);
  w.snitchIds = w.snitchIds.filter((id) => id !== p.id);

  w.weekLog.push(`${p.name} ${reason}.`);
}
