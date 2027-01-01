import schema from './world-schema.json';
import type { WorldState } from './types';
import { yieldForInput } from '../yieldForInput';
import { blockRect } from './cityLayout';
import { cityTramLines, tramCount, tramLineValid, tramRoute } from './trams';
import { BLOCK_MODULE_BY_ID, moduleFacing, moduleRect, moduleSetback } from './blockModules';
import { BUILDING_BY_ID } from './data/buildings';
import { canCarryBulkCargo } from './cargo';
import { MAX_TEAM_SIZE, VEHICLES } from './constants';
import { campaignMinute, weekDuration } from './calendar';
import { onRoad, vehiclePathOnRoad } from './vehicleNavigation';
import { peopleList, buildingList } from './entityLists';
import { validateLawReferences } from './lawSave';

type Shape = { ref?: string; type?: string; literal?: unknown; union?: Shape[];
  array?: Shape; object?: Record<string, { optional: boolean; shape: Shape }>; values?: Shape };
const defs: Record<string, Shape> = schema.defs;
export const SAVE_SCHEMA_VERSION = 2;

type Failure = { path: string; message: string };
type Property = NonNullable<Shape['object']>[string];
const propertyEntries = new WeakMap<Shape, [string, Property][]>();
// Union branches only need success/failure: their detailed errors are discarded.
const invalidBranch: Failure = { path: '', message: '' };
const failure = (message: string): Failure => ({ path: '', message });

function properties(shape: Shape): [string, Property][] {
  let entries = propertyEntries.get(shape);
  if (!entries) {
    // The generated schema is immutable during a page's lifetime.
    entries = Object.entries(shape.object ?? {});
    propertyEntries.set(shape, entries);
  }
  return entries;
}

function check(value: unknown, shape: Shape, depth = 0, details = true): Failure | null {
  if (depth > 80) return details ? failure('is too deeply nested') : invalidBranch;
  if (shape.ref) return check(value, defs[shape.ref], depth + 1, details);
  if ('literal' in shape) return value === shape.literal ? null : details ? failure('has an unsupported value') : invalidBranch;
  if (shape.type) {
    if (typeof value === shape.type && (shape.type !== 'number' || Number.isFinite(value))) return null;
    return details ? failure(`must be ${shape.type}`) : invalidBranch;
  }
  if (shape.union) {
    return shape.union.some(s => check(value, s, depth + 1, false) === null)
      ? null : details ? failure('has an invalid value') : invalidBranch;
  }
  if (shape.array) {
    if (!Array.isArray(value)) return details ? failure('must be a list') : invalidBranch;
    for (let i = 0; i < value.length; i++) {
      const error = check(value[i], shape.array, depth + 1, details);
      if (error) { if (details) error.path = `[${i}]${error.path}`; return error; }
    }
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return details ? failure('must be an object') : invalidBranch;
  const record = value as Record<string, unknown>;
  for (const [key, prop] of properties(shape)) {
    if (record[key] === undefined && prop.optional) continue;
    const error = check(record[key], prop.shape, depth + 1, details);
    if (error) { if (details) error.path = `.${key}${error.path}`; return error; }
  }
  if (shape.values) for (const [key, item] of Object.entries(record)) {
    const error = check(item, shape.values, depth + 1, details);
    if (error) { if (details) error.path = `.${key}${error.path}`; return error; }
  }
  return null;
}
// Split the root's collections into entities. Each entity still uses the exact
// synchronous checker, including union errors, property order and depth limits.
function* checkBatches(value: unknown, shape: Shape, depth = 0, levels = 0): Generator<void, Failure | null> {
  if (depth > 80 || levels >= 2 || shape.type || 'literal' in shape || shape.union) {
    const error = check(value, shape, depth);
    yield;
    return error;
  }
  if (shape.ref) return yield* checkBatches(value, defs[shape.ref], depth + 1, levels);
  if (shape.array) {
    if (!Array.isArray(value)) return failure('must be a list');
    for (let i = 0; i < value.length; i++) {
      const error = yield* checkBatches(value[i], shape.array, depth + 1, levels + 1);
      if (error) { error.path = `[${i}]${error.path}`; return error; }
    }
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return failure('must be an object');
  const record = value as Record<string, unknown>;
  for (const [key, prop] of properties(shape)) {
    if (record[key] === undefined && prop.optional) continue;
    const error = yield* checkBatches(record[key], prop.shape, depth + 1, levels + 1);
    if (error) { error.path = `.${key}${error.path}`; return error; }
  }
  if (shape.values) for (const [key, item] of Object.entries(record)) {
    const error = yield* checkBatches(item, shape.values, depth + 1, levels + 1);
    if (error) { error.path = `.${key}${error.path}`; return error; }
  }
  return null;
}

function withLegacyVehicleCounts<T extends { vehicles?: unknown }>(entity: T): T {
  const record = entity.vehicles;
  if (!record || typeof record !== 'object' || Array.isArray(record)) return entity;
  const v = record as Record<string, unknown>;
  if (
    typeof v.coupe !== 'number' ||
    typeof v.truck !== 'number' ||
    typeof v.speedster !== 'number' ||
    (v.panelVan !== undefined && v.touringSedan !== undefined && v.armoredLimo !== undefined)
  ) {
    return entity;
  }
  return {
    ...entity,
    vehicles: {
      ...v,
      panelVan: v.panelVan ?? 0,
      touringSedan: v.touringSedan ?? 0,
      armoredLimo: v.armoredLimo ?? 0,
    },
  };
}

function cloneRecordIfVehiclesBackfilled<T extends { vehicles?: unknown }>(
  map: Record<string, T> | undefined,
): Record<string, T> | undefined {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return map;
  let cloned: Record<string, T> | null = null;
  for (const [k, item] of Object.entries(map)) {
    if (!item || typeof item !== 'object') continue;
    const updated = withLegacyVehicleCounts(item);
    if (updated !== item) {
      if (!cloned) cloned = { ...map };
      cloned[k] = updated;
    }
  }
  return cloned ?? map;
}

function validationInput(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Save does not contain a world.');
  const w = value as WorldState;
  if (w.schemaVersion != null && w.schemaVersion !== 1 && w.schemaVersion !== SAVE_SCHEMA_VERSION) throw Error('This save needs a different version of the game.');
  const gangs = cloneRecordIfVehiclesBackfilled(w.gangs as unknown as Record<string, { vehicles?: unknown }>) as WorldState['gangs'] | undefined;
  const teams = cloneRecordIfVehiclesBackfilled(w.teams as unknown as Record<string, { vehicles?: unknown }>) as WorldState['teams'] | undefined;
  const legacy = w.schemaVersion == null || w.schemaVersion === 1;
  const candidate: WorldState = {
    ...w,
    ...(gangs !== w.gangs ? { gangs: gangs! } : {}),
    ...(teams !== w.teams ? { teams: teams! } : {}),
    sequences: legacy ? w.sequences ?? { message: 1, crime: 1, court: 1 } : w.sequences,
  };
  return { w, candidate };
}

function assertStructure(error: Failure | null): void {
  if (error) throw Error(`Cannot load save: world${error.path} ${error.message}.`);
}

function validateReferences(w: WorldState, candidate: WorldState): void {
  if (!Number.isInteger(w.week) || w.week < 1 || !Number.isInteger(w.minute) || w.minute < 0 || w.minute > weekDuration(w) ||
    !Number.isInteger(w.gridW) || !Number.isInteger(w.gridH) || w.gridW < 1 || w.gridH < 1 || w.blocks.length !== w.gridW * w.gridH) throw Error('Save has invalid world dimensions or clock.');
  const ids = (xs: number[]) => xs.every(id => Number.isSafeInteger(id) && id >= 0);
  const mayorTerm = w.election.mayorTerm;
  if (mayorTerm && (!ids([mayorTerm.personId]) || !w.people[mayorTerm.personId] ||
      !Number.isInteger(mayorTerm.weeks) || mayorTerm.weeks < 0 || mayorTerm.weeks >= 22))
    throw Error('Save has an invalid mayor election counter.');
  const race = w.targetRace;
  if (race && (race.mode !== w.options.mode || !w.gangs[race.gangId] ||
      race.target !== (race.mode === 'wealth' ? w.options.wealthTarget : w.options.territoryTarget) ||
      race.target < 1 || race.value < race.target ||
      race.mode === 'territory' && (!Number.isSafeInteger(race.target) || !Number.isSafeInteger(race.value)) ||
      !Number.isInteger(race.week) || race.week < 1 || race.week > w.week ||
      !Number.isInteger(race.minute) || race.minute < 0 || race.minute > weekDuration(w) ||
      race.week === w.week && race.minute > w.minute || !ids(race.tiedGangIds) ||
      !race.tiedGangIds.includes(race.gangId) || new Set(race.tiedGangIds).size !== race.tiedGangIds.length ||
      race.tiedGangIds.some(id => !w.gangs[id]) ||
      w.phase === 'gameOver' && w.outcome?.won !== w.gangs[race.gangId].isPlayer))
    throw Error('Save has an invalid target-race result.');
  for (const map of [w.people, w.gangs, w.teams, w.buildings, w.lots, w.orders, w.cases, w.specialistJobs ?? {}]) {
    for (const [key, item] of Object.entries(map)) if (String(item.id) !== key || !ids([item.id])) throw Error('Save has invalid or mismatched entity IDs.');
  }
  if (Object.values(w.gangs).filter(g => g.isPlayer).length !== 1) throw Error('Save must contain exactly one player gang.');
  for (const g of Object.values(w.gangs)) if (!w.people[g.bossId] || g.teamIds.some(id => !w.teams[id])) throw Error('Save has a missing boss or crew.');
  for (const t of Object.values(w.teams)) if (!w.gangs[t.gangId] || !w.people[t.lieutenantId] || t.memberIds.some(id => !w.people[id])) throw Error('Save has a damaged crew roster.');
  const seats=new Set<number>();
  for(const [key,d] of Object.entries(w.goodsDeliveries??{})){
    if(key!==String(d.slot ? -d.sourceId*10-d.slot : d.sourceId)||!w.buildings[d.sourceId]||!w.gangs[d.gangId]||
      d.targetId!=null&&!w.buildings[d.targetId]||!Number.isSafeInteger(d.amount)||d.amount<0||d.amount>VEHICLES.truck.cargo||
      d.slot!=null&&(!Number.isSafeInteger(d.slot)||d.slot<0||d.slot>4)||
      d.manifestCases!=null&&(!Number.isSafeInteger(d.manifestCases)||d.manifestCases<0||d.manifestCases>40)||
      d.manifestKind!=null&&d.manifestKind!=='meat'&&d.manifestKind!=='ice'||
      (d.returning?d.amount!==0:d.amount===0)||d.targetId==null&&d.path.length>0||
      !onRoad(w,d.pos)||!vehiclePathOnRoad(w,d.pos,d.path))throw Error('Save has invalid business delivery cargo or route.');
  }
  for(const [key,v] of Object.entries(w.vehicleFleet??{})){
    const team=v.teamId==null?null:w.teams[v.teamId],staff=v.staffId==null?null:w.people[v.staffId];
    const validOwner=team?team.gangId===v.gangId&&key===`team:${team.id}:${v.kind}:${v.slot}`&&v.slot<(team.vehicles[v.kind]??0):
      staff?staff.gangId===v.gangId&&['accountant','lawyer'].includes(staff.role)&&key===`staff:${staff.id}`:
      !!w.gangs[v.gangId]&&key===`cache:${v.gangId}:${v.kind}:${v.slot}`&&v.slot<(w.gangs[v.gangId].vehicles[v.kind]??0);
    if(!validOwner||!Number.isInteger(v.slot)||v.slot<0||v.occupantIds.length>VEHICLES[v.kind].capacity||
      v.driverId!=null&&!v.occupantIds.includes(v.driverId)||v.occupantIds.length>0&&v.driverId==null||
      v.orderId!=null&&!w.orders[v.orderId])throw Error('Save has invalid vehicle ownership or seats.');
    for(const id of v.occupantIds){
      if(seats.has(id)||!w.people[id]||w.people[id].vehicleKey!==key)throw Error('Save has duplicate or missing vehicle passengers.');
      seats.add(id);
    }
    if(v.cargo&&(!canCarryBulkCargo(v.kind)||!w.buildings[v.cargo.sourceId]||
      v.cargo.destinationId!=null&&!w.buildings[v.cargo.destinationId]||
      v.cargo.orderId!=null&&!w.orders[v.cargo.orderId]||Object.values(v.cargo.goods).some(n=>n<0)||
      v.cargo.purpose==='return'&&v.cargo.orderId!=null||
      v.cargo.purpose!=='return'&&(v.cargo.orderId==null||w.orders[v.cargo.orderId]?.type!==v.cargo.purpose||w.orders[v.cargo.orderId]?.gangId!==v.gangId)))throw Error('Save has invalid vehicle cargo.');
  }
  for (const [policeKey, car] of Object.entries(w.policeFleet ?? {})) {
    const station = w.buildings[car.homeStationId];
    if (policeKey !== car.key || !station || !['policeHQ', 'policeStation'].includes(station.typeId) ||
        car.crewIds.length !== 2 || car.crewIds[0] === car.crewIds[1] ||
        car.crewIds.some((id) => !w.people[id] || w.people[id].role !== 'police') ||
        car.driverId != null && (!w.people[car.driverId] || w.people[car.driverId].role !== 'police') ||
        car.partnerId != null && (!w.people[car.partnerId] || w.people[car.partnerId].role !== 'police') ||
        !onRoad(w, car.pos) || !onRoad(w, car.stationSlotPos) ||
        car.destination != null && (!Number.isFinite(car.destination.x) || !Number.isFinite(car.destination.y)) ||
        car.taskTarget != null && (!Number.isFinite(car.taskTarget.x) || !Number.isFinite(car.taskTarget.y)))
      throw Error('Save has an invalid police squad car.');
  }
  for (const [key, car] of Object.entries(w.vipFleet ?? {})) {
    const owner = w.people[car.ownerId];
    if (
      key !== car.key ||
      key !== `vip:${car.ownerId}` ||
      !owner ||
      !w.buildings[car.workBuildingId] ||
      !w.buildings[car.homeBuildingId] ||
      (car.targetBuildingId != null && !w.buildings[car.targetBuildingId]) ||
      !Number.isFinite(car.paintHex) ||
      !onRoad(w, car.pos) ||
      !onRoad(w, car.workSlotPos) ||
      !onRoad(w, car.homeSlotPos) ||
      (car.targetSlotPos != null && !onRoad(w, car.targetSlotPos))
    ) {
      throw Error('Save has an invalid VIP motorcar.');
    }
  }
  for(const p of Object.values(w.people))if(p.vehicleKey&&!w.vehicleFleet?.[p.vehicleKey]?.occupantIds.includes(p.id))throw Error('Save has a missing vehicle reservation.');
  for (const [i, b] of w.blocks.entries()) if (b.id !== i || b.lotIds.some(id => !w.lots[id])) throw Error('Save has damaged city blocks.');
  if (!w.cityLayout && w.blocks.some(b => b.layout)) throw Error('Save is missing its city layout.');
  if (w.cityLayout) {
    const streetInset = w.blocks[0]?.layout?.streetInset ?? 0;
    if (streetInset !== 0 && streetInset !== 3) throw Error('Save has invalid street clearance.');
    for (const b of w.blocks) {
      const l = b.layout;
      if ((l?.streetInset ?? 0) !== streetInset) throw Error('Save has inconsistent street clearance.');
      if (l?.module) {
        const m = BLOCK_MODULE_BY_ID[l.module.id], turn = l.module.turn;
        if (!m || !Number.isInteger(turn) || turn < 0 || turn > 3 || l.use !== 'urban' || l.mergedInto != null)
          throw Error('Save has an invalid block module.');
        const r = blockRect(b), size = moduleRect(m, turn, { x: 0, y: 0, w: m.width, h: m.depth });
        if (r.w !== size.w || r.h !== size.h || b.lotIds.length !== m.plots.length)
          throw Error('Save has an invalid block module footprint.');
        const used = new Set<number>();
        for (const id of b.lotIds) {
          const lot = w.lots[id], slot = m.plots.find(p => p.index === lot.index);
          if (!slot || used.has(slot.index)) throw Error('Save has damaged block module parcels.');
          used.add(slot.index);
          const p = moduleRect(m, turn, slot), bounds = lot.bounds;
          if (!bounds || Math.abs(bounds.x - r.x - p.x) > .001 || Math.abs(bounds.y - r.y - p.y) > .001 ||
            bounds.w !== p.w || bounds.h !== p.h || lot.facing !== moduleFacing(slot.facing, turn) ||
            Math.abs(lot.center.x - r.x - p.x - p.w / 2) > .001 || Math.abs(lot.center.y - r.y - p.y - p.h / 2) > .001)
            throw Error('Save has displaced block module parcels.');
          const margin = moduleSetback(slot);
          if (!lot.footprint || Math.abs(lot.footprint.w - (p.w - margin * 2)) > .001 ||
            Math.abs(lot.footprint.h - (p.h - margin * 2)) > .001) throw Error('Save has a damaged block module envelope.');
        }
      }
      if (!l) continue;
      if (![l.spanX, l.spanY].every(n => Number.isSafeInteger(n) && n >= 1 && n <= 4) ||
        b.gx + l.spanX > w.gridW || b.gy + l.spanY > w.gridH) throw Error('Save has invalid city sites.');
      if (l.mergedInto != null) {
        const root = w.blocks[l.mergedInto];
        if (!root?.layout || root.layout.mergedInto != null || b.lotIds.length || b.gx < root.gx || b.gy < root.gy ||
          b.gx >= root.gx + root.layout.spanX || b.gy >= root.gy + root.layout.spanY) throw Error('Save has damaged joined blocks.');
      } else {
        for (let y = b.gy; y < b.gy + l.spanY; y++) for (let x = b.gx; x < b.gx + l.spanX; x++) {
          const cell = w.blocks[y * w.gridW + x];
          if (cell !== b && cell.layout?.mergedInto !== b.id) throw Error('Save has overlapping city sites.');
        }
      }
    }
    for (const lot of Object.values(w.lots)) {
      if (!w.blocks[lot.blockId]?.lotIds.includes(lot.id)) throw Error('Save has an orphan parcel.');
      const r = lot.bounds;
      if (r && (r.w <= 0 || r.h <= 0 || r.x < 0 || r.y < 0 || r.x + r.w > w.gridW * 54 || r.y + r.h > w.gridH * 54))
        throw Error('Save has invalid parcel bounds.');
      if (lot.footprint && (!r || lot.footprint.w <= 0 || lot.footprint.h <= 0 ||
        lot.footprint.w > r.w || lot.footprint.h > r.h)) throw Error('Save has invalid building envelope.');
    }
    // The original 40 x 32 city (or 60 x 48 Kingsborough metropolis): its generator data must stay consistent.
    const original = w.cityLayout.original;
    if (original) {
      const isKb = original.metropolisLayout === 'kingsborough';
      const validSize =
        (w.gridW === 40 && w.gridH === 32) ||
        (isKb && w.gridW === 60 && w.gridH === 48);
      if (!validSize) throw Error('Save has an original city of the wrong size.');
      const inRange = (n: number, lo: number, hi: number) => Number.isInteger(n) && n >= lo && n <= hi;
      if (w.blocks.some(b => !b.original || !inRange(b.original.content, 0, 80) || !inRange(b.original.landValue, 0, 255)))
        throw Error('Save has damaged original block data.');
      const validAveCount = isKb
        ? original.avenues.cols.length >= 4 && original.avenues.cols.length <= 6 &&
          original.avenues.rows.length >= 4 && original.avenues.rows.length <= 6
        : original.avenues.cols.length === 4 && original.avenues.rows.length === 4;
      if (!validAveCount ||
        original.avenues.cols.some(x => !inRange(x, 0, w.gridW - 1)) || original.avenues.rows.some(y => !inRange(y, 0, w.gridH - 1)))
        throw Error('Save has invalid original avenues.');
      if (w.blocks.some(b => (b.layout?.use === 'avenue' || b.layout?.use === 'water') && b.lotIds.length))
        throw Error('Save has parcels on avenues or water.');
    } else if (w.blocks.some(b => b.original)) throw Error('Save has original block data without an original city.');
    for (const line of w.cityLayout.tramLines) {
      if (line.points.length < 2 || line.points.some(p => p.x < 0 || p.y < 0 || p.x > w.gridW * 54 || p.y > w.gridH * 54))
        throw Error('Save has invalid tram routes.');
      // Original city: down the middle of an avenue; elsewhere along open streets.
      if (!tramLineValid(w, line)) throw Error('Save has a tram route outside its streets.');
    }
  }
  // Tram riding is the original city's (tramRiding.ts): each tram's minutes
  // stood, and every ride on a tram the city runs.
  const trams = w.cityLayout?.original ? tramCount(w) : 0;
  if (w.trams && (!trams || w.trams.delay.length !== trams || w.trams.halted.length !== trams ||
      w.trams.delay.some(d => !Number.isInteger(d) || d < 0))) throw Error('Save has an invalid tram timetable.');
  for (const p of peopleList(w)) if (p.tram && (!Number.isInteger(p.tram.tram) || p.tram.tram < 0 || p.tram.tram >= trams ||
      !Number.isInteger(p.tram.since) || p.tram.since < 0 || p.inVehicle)) throw Error('Save has an invalid tram ride.');
  const commuteLines = cityTramLines(w);
  for (const p of peopleList(w)) if (p.tramTrip) {
    const trip = p.tramTrip, line = commuteLines[trip.line];
    if (!line || !Number.isInteger(trip.line) || p.inVehicle || p.tram ||
        trip.boardLoop < 0 || trip.boardLoop >= tramRoute(line).loop ||
        trip.dropLoop < 0 || trip.dropLoop >= tramRoute(line).loop ||
        trip.since < 0 || trip.since > (w.week + 1) * weekDuration(w) ||
        trip.phase === 'riding' && (trip.tram == null || !Number.isInteger(trip.tram) ||
          trip.tram < 0 || trip.tram >= tramCount(w) || trip.lastLoop == null || trip.remaining == null))
      throw Error('Save has an invalid tram commute.');
  }
  for (const p of peopleList(w)) for (const channel of [p.hostility, p.fear]) {
    if (channel && Object.entries(channel).some(([id, v]) => !w.gangs[Number(id)] || !Number.isInteger(v) || v < 0 || v > 255))
      throw Error('Save has invalid hostility or fear.');
  }
  if (w.election.beganInWeek && !w.election.active) throw Error('Save has an election guard without an election.');
  if (w.fbiZeal != null && (!Number.isInteger(w.fbiZeal) || w.fbiZeal < 128 || w.fbiZeal > 207))
    throw Error('Save has an invalid FBI zeal.');
  if (w.fbiCrackdownDue != null && typeof w.fbiCrackdownDue !== 'boolean') throw Error('Save has an invalid FBI crackdown flag.');
  for (const g of Object.values(w.gangs)) {
    for (const ids of [g.watchPersonIds,g.hitPersonIds]) if (ids &&
      (ids.length>Object.keys(w.people).length || new Set(ids).size!==ids.length || ids.some(id=>!w.people[id])))
      throw Error('Save has an invalid person list.');
    if (
      g.guardPoolIds &&
      (!Array.isArray(g.guardPoolIds) ||
        g.guardPoolIds.length > Object.keys(w.people).length ||
        new Set(g.guardPoolIds).size !== g.guardPoolIds.length ||
        g.guardPoolIds.some(
          (id) =>
            !w.people[id] ||
            g.poolIds.includes(id) ||
            g.teamIds.some((tid) => w.teams[tid]?.lieutenantId === id || w.teams[tid]?.memberIds.includes(id)),
        ))
    ) {
      throw Error('Save has an invalid building guard roster.');
    }
    const byte = (v: number) => Number.isInteger(v) && v >= 0 && v <= 255;
    if (g.aiProfile && (g.aiProfile.length !== 7 || !g.aiProfile.every(byte) || g.aiProfile[6] > 2))
      throw Error('Save has an invalid AI profile.');
    for (const table of [g.aiHostility, g.aiHostilitySnapshot]) if (table && Object.entries(table)
      .some(([id, v]) => !w.gangs[Number(id)] || !byte(v))) throw Error('Save has invalid AI hostility.');
    if (g.fbiTotal != null && !byte(g.fbiTotal)) throw Error('Save has an invalid FBI suspicion total.');
    if (g.fbiWeekRise != null && !byte(g.fbiWeekRise)) throw Error('Save has an invalid FBI weekly rise.');
    if (g.fbiRaidWeek != null && (!Number.isInteger(g.fbiRaidWeek) || g.fbiRaidWeek < 1 || g.fbiRaidWeek > w.week + 1))
      throw Error('Save has an invalid FBI raid week.');
    for (const stampMap of [g.truceUntil, g.ultimatumCooldownUntil]) {
      if (
        stampMap &&
        Object.entries(stampMap).some(
          ([id, v]) => !w.gangs[Number(id)] || Number(id) === g.id || !Number.isFinite(v) || v < 0,
        )
      ) {
        throw Error('Save has an invalid diplomacy timestamp table.');
      }
    }
    if (
      g.attributedKillWindow &&
      Object.entries(g.attributedKillWindow).some(
        ([id, win]) =>
          !w.gangs[Number(id)] ||
          Number(id) === g.id ||
          !Number.isInteger(win.count) ||
          win.count < 0 ||
          !Number.isFinite(win.since) ||
          win.since < 0,
      )
    ) {
      throw Error('Save has an invalid attributed kill window.');
    }
    if (
      g.aiNextKidnapAt != null &&
      (!Number.isFinite(g.aiNextKidnapAt) || g.aiNextKidnapAt < 0)
    ) {
      throw Error('Save has an invalid AI kidnap cooldown.');
    }
    if (
      g.insolventWeeks != null &&
      (!Number.isSafeInteger(g.insolventWeeks) || g.insolventWeeks < 0 || g.insolventWeeks > 100)
    ) {
      throw Error('Save has an invalid AI insolvency counter.');
    }
    if (
      g.ventureEscrow != null &&
      (!Number.isFinite(g.ventureEscrow) || g.ventureEscrow < 0)
    ) {
      throw Error('Save has an invalid venture escrow.');
    }
    if (
      g.weeklyDiscretionarySpent != null &&
      (!Number.isFinite(g.weeklyDiscretionarySpent) || g.weeklyDiscretionarySpent < 0)
    ) {
      throw Error('Save has an invalid weekly discretionary spend.');
    }
    if (
      g.underworldInfamy != null &&
      (!Number.isInteger(g.underworldInfamy) || g.underworldInfamy < 0 || g.underworldInfamy > 100)
    ) {
      throw Error('Save has an invalid underworld infamy score.');
    }
    if (g.sitDownBetrayer != null && typeof g.sitDownBetrayer !== 'boolean') {
      throw Error('Save has an invalid sit-down betrayer flag.');
    }
    if (
      g.rivalMemory &&
      Object.entries(g.rivalMemory).some(
        ([id, m]) =>
          !w.gangs[Number(id)] ||
          Number(id) === g.id ||
          !m ||
          !Number.isInteger(m.trust) ||
          m.trust < -100 ||
          m.trust > 100 ||
          !Number.isInteger(m.submissiveness) ||
          m.submissiveness < 0 ||
          m.submissiveness > 100 ||
          !Number.isInteger(m.deterrence) ||
          m.deterrence < 0 ||
          m.deterrence > 100 ||
          (m.refusedUltimatumUntil != null && (!Number.isFinite(m.refusedUltimatumUntil) || m.refusedUltimatumUntil < 0)) ||
          (m.lastRansomPaidAt != null && (!Number.isFinite(m.lastRansomPaidAt) || m.lastRansomPaidAt < 0)) ||
          (m.interactions != null && (!Number.isInteger(m.interactions) || m.interactions < 0 || m.interactions > 1000)) ||
          (m.observedDeliveries != null && (!Number.isInteger(m.observedDeliveries) || m.observedDeliveries < 0 || m.observedDeliveries > 1000)) ||
          (m.snitchIntelUnlocked != null && typeof m.snitchIntelUnlocked !== 'boolean'),
      )
    ) {
      throw Error('Save has an invalid rival memory table.');
    }
    if (
      g.tacticalMo &&
      (!Number.isInteger(g.tacticalMo.trucksHijacked) ||
        g.tacticalMo.trucksHijacked < 0 ||
        g.tacticalMo.trucksHijacked > 100 ||
        !Number.isInteger(g.tacticalMo.premisesAttacked) ||
        g.tacticalMo.premisesAttacked < 0 ||
        g.tacticalMo.premisesAttacked > 100 ||
        !Number.isInteger(g.tacticalMo.kidnappings) ||
        g.tacticalMo.kidnappings < 0 ||
        g.tacticalMo.kidnappings > 100 ||
        (g.tacticalMo.lastHijackerGangId != null &&
          (!w.gangs[g.tacticalMo.lastHijackerGangId] || g.tacticalMo.lastHijackerGangId === g.id)) ||
        (g.tacticalMo.traumaUntil != null &&
          (!Number.isFinite(g.tacticalMo.traumaUntil) || g.tacticalMo.traumaUntil < 0)))
    ) {
      throw Error('Save has invalid tactical MO state.');
    }
    const venture = g.activeVenture;
    if (
      venture &&
      (!['acquireFront', 'acquireCentreLot', 'setupIllicit', 'acquireDepot'].includes(venture.stage) ||
        !BUILDING_BY_ID[venture.targetTypeId] ||
        (venture.blockId != null && !w.blocks[venture.blockId]) ||
        (venture.frontBuildingId != null && !w.buildings[venture.frontBuildingId]) ||
        (venture.centreBuildingId != null && !w.buildings[venture.centreBuildingId]) ||
        !Number.isFinite(venture.targetCash) ||
        venture.targetCash < 0 ||
        !Number.isFinite(venture.startedAt) ||
        venture.startedAt < 0)
    ) {
      throw Error('Save has an invalid gang venture.');
    }
    if (
      g.vendettas &&
      g.vendettas.some(
        (v) =>
          !w.gangs[v.targetGangId] ||
          v.targetGangId === g.id ||
          (v.targetPersonId != null && (!w.people[v.targetPersonId] || w.people[v.targetPersonId].status === 'dead')) ||
          !Number.isFinite(v.createdAt) ||
          v.createdAt < 0 ||
          !Number.isFinite(v.expiresAt) ||
          v.expiresAt < v.createdAt,
      )
    ) {
      throw Error('Save has an invalid gang vendetta.');
    }
  }
  if (
    w.diplomacyOffers &&
    w.diplomacyOffers.some(
      (o) =>
        !w.gangs[o.fromGangId] ||
        !w.gangs[o.toGangId] ||
        o.fromGangId === o.toGangId ||
        (o.contestedBlockId != null && !w.blocks[o.contestedBlockId]) ||
        (o.captivePersonId != null && !w.people[o.captivePersonId]) ||
        (o.kind === 'ransomDemand' && o.captivePersonId == null) ||
        (o.venueBuildingId != null && !w.buildings[o.venueBuildingId]) ||
        (o.fromEnvoyId != null && !w.people[o.fromEnvoyId]) ||
        (o.toEnvoyId != null && !w.people[o.toEnvoyId]) ||
        (o.sitDownAt != null && (!Number.isFinite(o.sitDownAt) || o.sitDownAt < o.createdAt)) ||
        (o.ambushByGangIds != null &&
          (o.ambushByGangIds.length > 2 ||
            o.ambushByGangIds.some((gid) => gid !== o.fromGangId && gid !== o.toGangId))) ||
        (o.status === 'scheduled' && o.kind !== 'sitDown') ||
        !Number.isFinite(o.cashDemand) ||
        o.cashDemand < 0 ||
        !Number.isFinite(o.createdAt) ||
        o.createdAt < 0 ||
        !Number.isFinite(o.expiresAt) ||
        o.expiresAt < o.createdAt,
    )
  ) {
    throw Error('Save has an invalid diplomacy offer.');
  }
  for (const b of buildingList(w)) {
    const production=b.goodsProduction;
    if(Object.values(b.stock).some(n=>n<0)||production&&(!Number.isInteger(production.week)||production.week<1||production.week>w.week||
      !Number.isInteger(production.day)||production.day<0||production.day>4||production.remainder<0||production.remainder>=1))throw Error('Save has invalid goods stock or production.');
    const legal=b.legalProduction;
    if (b.legalStock && Object.values(b.legalStock).some(n=>!Number.isSafeInteger(n)||n<0) ||
      legal && (!Number.isInteger(legal.week)||legal.week<1||legal.week>w.week||!Number.isInteger(legal.day)||legal.day<0||legal.day>4) ||
      b.freightTrucks != null && (!Number.isSafeInteger(b.freightTrucks)||b.freightTrucks<0||b.freightTrucks>4) ||
      b.interimIncome != null && (!Number.isSafeInteger(b.interimIncome)||b.interimIncome<0))
      throw Error('Save has invalid freight or daily business receipts.');
    if (!w.lots[b.lotId] || !w.blocks[b.blockId]) throw Error('Save has a building outside the city.');
    if (b.uncollectedWeeks != null && (!Number.isSafeInteger(b.uncollectedWeeks) || b.uncollectedWeeks < 0 || b.uncollectedWeeks > 100))
      throw Error('Save has an invalid uncollected protection week count.');
    if (b.acquisitionCost != null && b.acquisitionCost < 0) throw Error('Save has an invalid property cost basis.');
    if (b.driveBySuppressedUntil != null && (!Number.isFinite(b.driveBySuppressedUntil) || b.driveBySuppressedUntil < 0))
      throw Error('Save has an invalid drive-by suppression timer.');
    if (b.embargoGangId != null && !w.gangs[b.embargoGangId])
      throw Error('Save has an invalid union embargo gang reference.');
    if (b.strikeByGangId != null && !w.gangs[b.strikeByGangId])
      throw Error('Save has an invalid strike gang reference.');
    if (b.unionCooldownUntil != null && (!Number.isFinite(b.unionCooldownUntil) || b.unionCooldownUntil < 0))
      throw Error('Save has an invalid union strike cooldown.');
    if (b.strikeUntil != null && (!Number.isFinite(b.strikeUntil) || b.strikeUntil < 0))
      throw Error('Save has an invalid building strike timer.');
    if (
      b.guardWeaponPolicy != null &&
      b.guardWeaponPolicy !== 'auto' &&
      b.guardWeaponPolicy !== 'unarmed' &&
      !['pistol', 'shotgun', 'rifle', 'tommy', 'twinPistols', 'explosives'].includes(b.guardWeaponPolicy)
    ) {
      throw Error('Save has an invalid building guard weapon policy.');
    }
    if (b.autoReplaceGuards != null && typeof b.autoReplaceGuards !== 'boolean')
      throw Error('Save has an invalid auto-replace guards flag.');
    if (b.desiredGuardCount != null && (!Number.isInteger(b.desiredGuardCount) || b.desiredGuardCount < 0 || b.desiredGuardCount > 4))
      throw Error('Save has an invalid desired building guard count.');
    for (const week of [b.ceasedWeek,b.fbiDiscoveredWeek,b.fbiClosedWeek,b.fbiSearchedWeek,b.launderingWeek]) {
      if (week != null && (!Number.isInteger(week) || week < 1 || week > w.week)) throw Error('Save has an invalid business history week.');
    }
    if (b.resumeTradingWeek != null && (!Number.isInteger(b.resumeTradingWeek) || b.resumeTradingWeek <= w.week ||
        b.state !== 'ceased' || b.ceasedWeek == null || b.resumeTradingWeek !== b.ceasedWeek+1 || b.fbiClosedWeek != null))
      throw Error('Save has an invalid trading restart.');
    if (b.fbiRaidWeek != null && (!Number.isInteger(b.fbiRaidWeek) || b.fbiDiscoveredWeek == null ||
        b.fbiRaidWeek !== b.fbiDiscoveredWeek+1 || !b.discovered || b.fbiClosedWeek != null))
      throw Error('Save has an invalid FBI raid schedule.');
    if (b.fbiClosedWeek != null && (!b.discovered || b.state === 'trading')) throw Error('Save has an invalid FBI closure.');
    if (b.fireWeek!=null&&(!Number.isInteger(b.fireWeek)||b.fireWeek<1||b.fireWeek>w.week)) throw Error('Save has an invalid fire-damage week.');
    if (b.repairCompleteWeek!=null&&(!Number.isInteger(b.repairCompleteWeek)||b.repairCompleteWeek<=w.week||b.state!=='damaged'||b.fireWeek==null)) throw Error('Save has an invalid fire-repair schedule.');
  }
  for (const p of peopleList(w)) {
    if (p.gangId != null && !w.gangs[p.gangId]) throw Error('Save has a person in a missing gang.');
    if (p.familyOfId != null && (!w.people[p.familyOfId] || p.role!=='citizen' ||
      !['spouse','sibling'].includes(p.familyRelation ?? '')))
      throw Error('Save has an invalid family relationship.');
    if (p.personalMemories && (!Array.isArray(p.personalMemories) || p.personalMemories.length > 12 ||
      p.personalMemories.some(m => !['kidnapped','familyMissing','familyKidnapped','familyPressured','familyKilled'].includes(m.kind) ||
        !Number.isSafeInteger(m.atMinute) || m.atMinute < 0 || m.atMinute > campaignMinute(w) ||
        !Number.isInteger(m.intensity) || m.intensity < 1 || m.intensity > 100 ||
        m.gangId != null && !w.gangs[m.gangId] || m.personId != null && !w.people[m.personId])))
      throw Error('Save has invalid personal memories.');
    if (p.householdCash != null && (!Number.isSafeInteger(p.householdCash) || p.householdCash<0))
      throw Error('Save has invalid household money.');
    if (p.prisonOperation && (p.status !== 'jailed' || p.prisonOperation.dueAt < 0 ||
      p.prisonOperation.kind === 'attack' && (p.prisonOperation.targetId == null || !w.people[p.prisonOperation.targetId]) ||
      p.prisonOperation.kind === 'contact' && p.prisonOperation.targetId != null))
      throw Error('Save has an invalid prison task.');
    if (p.prisonSince != null && (p.prisonSince < 0 || p.prisonSince > campaignMinute(w) || p.prisonId == null))
      throw Error('Save has an invalid prison placement.');
    if (p.commissaryEnabled != null && typeof p.commissaryEnabled !== 'boolean')
      throw Error('Save has an invalid commissary flag.');
    if (p.daPressure != null && (!Number.isFinite(p.daPressure) || p.daPressure < 0 || p.daPressure > 100))
      throw Error('Save has an invalid DA pressure score.');
    if (p.waveringAlerted != null && typeof p.waveringAlerted !== 'boolean')
      throw Error('Save has an invalid wavering flag.');
    if (p.lawyerVisitedWeek != null && (!Number.isInteger(p.lawyerVisitedWeek) || p.lawyerVisitedWeek < 1 || p.lawyerVisitedWeek > w.week))
      throw Error('Save has an invalid lawyer prison visit week.');
    if (p.statesWitnessForGangId != null && !w.gangs[p.statesWitnessForGangId])
      throw Error('Save has an invalid State\'s Witness gang reference.');
    if (
      p.preferredWeapon != null &&
      p.preferredWeapon !== 'unarmed' &&
      !['pistol', 'shotgun', 'rifle', 'tommy', 'twinPistols', 'explosives'].includes(p.preferredWeapon)
    ) {
      throw Error('Save has an invalid preferred weapon.');
    }
    if (p.assignedGuardBuildingId != null && !w.buildings[p.assignedGuardBuildingId])
      throw Error('Save has an invalid assigned guard building reference.');
    const hold=p.captivity;
    if (hold && (p.status!=='kidnapped' || p.capturedBy==null || !w.gangs[p.capturedBy] ||
      !w.buildings[hold.officeId] || hold.searchProgress<0 || !Number.isFinite(hold.searchProgress) ||
      (hold.knownCaptorGangId != null && !w.gangs[hold.knownCaptorGangId]) ||
      hold.startedAt<0 || hold.nextEscapeAt<hold.startedAt ||
      hold.stage==='held' && !w.gangs[p.capturedBy].prisonerIds.includes(p.id) ||
      hold.stage==='transport' && !Object.values(w.orders).some(o=>o.kidnapDelivery?.victimId===p.id)))
      throw Error('Save has invalid captivity.');
    if (p.taxRecords && (p.role !== 'accountant' || Object.entries(p.taxRecords).some(([id, n]) => !w.gangs[Number(id)] || n < 0)))
      throw Error('Save has invalid accountant tax records.');
    if (p.taxEvasionWeeks && (p.role !== 'accountant' || !Array.isArray(p.taxEvasionWeeks) || p.taxEvasionWeeks.length > 16 ||
        p.taxEvasionWeeks.some(n => !Number.isInteger(n) || n < 0))) throw Error('Save has an invalid accountant evasion history.');
    // An accountant's warrant (his check) or any member's (the member pass);
    // it stays with a man who is promoted or leaves.
    if (p.fbiWarrant != null && typeof p.fbiWarrant !== 'boolean') throw Error('Save has an invalid FBI warrant.');
    if (p.crimeSuspicion != null && (!Number.isInteger(p.crimeSuspicion) || p.crimeSuspicion < 1 || p.crimeSuspicion > 0x7FFF))
      throw Error('Save has an invalid personal FBI suspicion.');
    if (p.fbiAgentZeal != null && (!Number.isInteger(p.fbiAgentZeal) || p.fbiAgentZeal < 128 || p.fbiAgentZeal > 255 || p.role !== 'fbi'))
      throw Error('Save has an invalid FBI agent zeal.');
    const f = p.fbiAssignment;
    if (f && (p.role !== 'fbi' || !w.fbiIds.includes(p.id) || !w.buildings[f.buildingId] ||
        !Number.isInteger(f.assignedWeek) || f.assignedWeek < 1 || f.assignedWeek > w.week ||
        !Number.isInteger(f.searchPoint) || f.searchPoint < 0 || f.searchPoint > (f.kind === 'search' ? 2 : 0) ||
        f.workLeft < 0 || f.workLeft > (f.kind === 'search' ? 20 : 10))) throw Error('Save has an invalid FBI assignment.');
    if (p.retainerShort != null && (typeof p.retainerShort !== 'boolean' || p.role !== 'police' || p.employedBy == null))
      throw Error('Save has an invalid retainer flag.');
    if (p.layingLow != null && (typeof p.layingLow !== 'boolean' || (p.layingLow && (p.buildingId == null || !w.buildings[p.buildingId]))))
      throw Error('Save has an invalid hideout state.');
    if (p.escortOfId != null && (!w.people[p.escortOfId] || p.escortOfId === p.id || p.gangId == null || w.people[p.escortOfId].gangId !== p.gangId))
      throw Error('Save has an invalid bodyguard escort target.');
    if (p.streetOrder?.type === 'hideOut' && (p.streetOrder.buildingId == null || !w.buildings[p.streetOrder.buildingId]))
      throw Error('Save has a hideout order without a valid building.');
    const e=p.burningEscape,r=p.emergencyResponse,s=p.shockReaction;
    const earliest = (week: number) => week > 1 ? -weekDuration(w) : 0;
    if(e&&(!Number.isInteger(e.week)||e.week<1||e.week>w.week||!w.buildings[e.buildingId]||e.startMinute<earliest(e.week)))throw Error('Save has an invalid burning escape.');
    if(r&&(!Number.isInteger(r.week)||r.week<1||r.week>w.week||r.buildingId!=null&&!w.buildings[r.buildingId]||r.startMinute<earliest(r.week)||r.untilMinute<=r.startMinute||r.homeBuildingId!=null&&!w.buildings[r.homeBuildingId]||r.crimeId!=null&&!w.crimes.some(c=>c.id===r.crimeId)||r.squadCarKey!=null&&!w.policeFleet?.[r.squadCarKey]))throw Error('Save has an invalid emergency response.');
    if(p.policeTask?.squadCarKey!=null&&!w.policeFleet?.[p.policeTask.squadCarKey])throw Error('Save has a police task without its squad car.');
    if(s&&(!Number.isInteger(s.week)||s.week<1||s.week>w.week||!w.people[s.victimId]||s.startMinute<earliest(s.week)||s.untilMinute<=s.startMinute))throw Error('Save has an invalid shock reaction.');
  }
  for (const o of [...Object.values(w.orders), ...w.lastWeekOrders]) {
    if (o.kidnapDelivery && (!w.buildings[o.kidnapDelivery.officeId] || !w.people[o.kidnapDelivery.victimId] ||
      o.type!=='kidnap' || o.state!=='travelling' && o.state!=='executing'))
      throw Error('Save has invalid kidnapping transport.');
    if (o.workedMinutes != null && (o.workedMinutes < 0 || o.workedMinutes > weekDuration(w)))
      throw Error('Save has an invalid order duty duration.');
    if (o.reportedCrewSize != null && (!Number.isSafeInteger(o.reportedCrewSize) || o.reportedCrewSize < 1 || o.reportedCrewSize > MAX_TEAM_SIZE))
      throw Error('Save has an invalid order crew count.');
    if (o.refusals?.some(r => !Number.isSafeInteger(r.line) || r.line < 0 || r.line >= o.results.length || !w.buildings[r.buildingId]))
      throw Error('Save has an invalid order refusal.');
    if (o.driveByLurkUntil != null && (!Number.isFinite(o.driveByLurkUntil) || o.driveByLurkUntil < 0))
      throw Error('Save has an invalid drive-by lurk deadline.');
    if (o.checkedHqForTarget != null && typeof o.checkedHqForTarget !== 'boolean')
      throw Error('Save has an invalid HQ-search marker.');
  }
  for (const o of Object.values(w.orders)) {
    if (!w.teams[o.teamId] || !w.gangs[o.gangId]) throw Error('Save has an order for a missing crew.');
    if (o.ambushTargetId != null && (o.type !== 'ambush' || !w.people[o.ambushTargetId]))
      throw Error('Save has an invalid ambush target.');
    if ((o.huntHallId != null && !w.buildings[o.huntHallId]) || o.huntVisitedIds?.some(id => !w.buildings[id]) ||
      (o.huntLeg != null && !o.huntTip))
      throw Error('Save has an invalid hunt.');
    const cargo = o.exportDelivery;
    if(o.raidDelivery&&(o.type!=='raid'||!w.buildings[o.raidDelivery.warehouseId]))throw Error('Save has an invalid raid delivery.');
    if(o.exportPending&&(o.type!=='export'||!w.buildings[o.exportPending.warehouseId]||Object.values(o.exportPending.goods).some(n=>n<0)))throw Error('Save has invalid pending export goods.');
    if (cargo && (o.type !== 'export' || !['travelling', 'executing', 'waiting'].includes(o.state) ||
      !w.buildings[cargo.warehouseId] || !w.buildings[cargo.terminalId] ||
      ![0.55, 1].includes(cargo.rate) || Object.values(cargo.goods).some(n => !Number.isFinite(n) || n < 0)))
      throw Error('Save has an invalid export shipment.');
    if(cargo?.vehicleKeys){
      const sums={liquor:0,stolen:0,counterfeit:0};
      if(new Set(cargo.vehicleKeys).size!==cargo.vehicleKeys.length)throw Error('Save has duplicate export trucks.');
      for(const key of cargo.vehicleKeys){const v=w.vehicleFleet?.[key];
        if(!v?.cargo||v.cargo.orderId!==o.id||v.cargo.purpose!=='export')throw Error('Save has a missing export truck load.');
        for(const k of Object.keys(sums) as (keyof typeof sums)[])sums[k]+=v.cargo.goods[k];
      }
      if(Object.keys(sums).some(k=>sums[k as keyof typeof sums]!==cargo.goods[k as keyof typeof sums]))throw Error('Save has inconsistent export cargo.');
    }
  }
  if (!Number.isSafeInteger(w.nextId) || w.nextId < 1 || Object.values(candidate.sequences).some(n => !Number.isSafeInteger(n) || n < 1)) throw Error('Save has invalid sequence counters.');
  for (const j of Object.values(w.specialistJobs ?? {})) {
    if (!w.gangs[j.gangId] || !w.people[j.actorId] || (j.targetPersonId != null && !w.people[j.targetPersonId]) ||
      (j.auditBuildingId != null && (j.type !== 'audit' || !w.buildings[j.auditBuildingId])) ||
      (j.auditTourId != null && (j.type !== 'audit' || !Number.isSafeInteger(j.auditTourId) || j.auditTourId < 1 || j.auditTourId > j.id)) ||
      j.blockIds.some(id => !w.blocks[id]) || !ids(j.visitedPersonIds) || j.visitedPersonIds.some(id => !w.people[id]) ||
      !Number.isInteger(j.week) || j.week < 1 || j.week > w.week || j.quotedPrice < 0 || j.workLeft < 0 ||
      (j.progressMinutes != null && (!Number.isFinite(j.progressMinutes) || j.progressMinutes < 0)) ||
      !Number.isInteger(j.completed) || j.completed < 0 || !Number.isInteger(j.patrolIndex) || j.patrolIndex < 0 ||
      (j.type === 'investigateCrime' && (j.crimeId == null || !Number.isSafeInteger(j.crimeId) ||
        (['queued', 'travelling', 'working'].includes(j.state) && !w.crimes.some(c => c.id === j.crimeId)))) ||
      (j.type === 'bribeClerkJury' && (j.caseId == null || !Number.isSafeInteger(j.caseId) || j.caseId < 0)) ||
      (j.targetPersonId == null &&
        j.type !== 'investigateCrime' &&
        j.type !== 'bribeClerkJury' &&
        j.type !== 'employCourtClerk' &&
        (j.type !== 'employPolice' || !j.blockIds.length)))
      throw Error('Save has an invalid specialist job.');
  }
  for (const [key, r] of Object.entries(w.auditRecords ?? {})) {
    if (!w.gangs[r.gangId] || !w.people[r.targetPersonId] || r.week < 1 || r.week > w.week || r.minute < 0 ||
      r.declared > r.gross || r.withheld < 0 || r.skimRate < 0 || r.skimRate > 1 ||
      (r.scope === 'premise' ? r.buildingId == null || !w.buildings[r.buildingId] || key !== `building:${r.buildingId}` : r.buildingId != null || key !== `person:${r.targetPersonId}`)) throw Error('Save has an invalid audit record.');
  }
  for (const table of [w.auditTakings, w.prevAuditTakings]) {
    for (const [key, t] of Object.entries(table ?? {})) {
      if (!w.people[t.targetPersonId] || t.week < 1 || t.week > w.week || t.declared > t.gross ||
        !(key === `person:${t.targetPersonId}` || (key.startsWith('building:') && w.buildings[Number(key.slice(9))]))) throw Error('Save has invalid scoped audit takings.');
    }
  }
  for (const [id, t] of Object.entries(w.personTakings ?? {})) {
    // Businesses can run at a loss; skimming still cannot increase what is handed over.
    if (!w.people[Number(id)] || !Number.isInteger(t.week) || t.week < 1 || t.week > w.week || t.declared > t.gross)
      throw Error('Save has invalid audit takings.');
  }
  for (const g of Object.values(w.gangs)) {
    if (Object.entries(g.prisonIntel ?? {}).some(([id, intel]) => !w.people[Number(id)] ||
      !w.people[intel.sourceId] || w.people[intel.sourceId].gangId !== g.id ||
      intel.learnedAt < 0 || intel.learnedAt > campaignMinute(w)))
      throw Error('Save has invalid prison intelligence.');
    if(g.history.some(p=>p.cash!=null&&p.assets<0))throw Error('Save has invalid asset history.');
    if (g.scorePeaks && (g.scorePeaks.cash < 0 || !Number.isSafeInteger(g.scorePeaks.territory) ||
      g.scorePeaks.territory < 0 || !Number.isSafeInteger(g.scorePeaks.manpower) || g.scorePeaks.manpower < 0))
      throw Error('Save has invalid score peaks.');
    if (g.exposedTax != null && (g.exposedTax < 0 || g.exposedTax > g.uncoveredTax)) throw Error('Save has invalid disclosed tax.');
    for (const report of [g.finances, g.lastFinanceReport]) {
      if (report?.riskyIncome != null && report.riskyIncome < 0) throw Error('Save has invalid risky income.');
      if (report?.closedSiteUpkeep != null && (report.closedSiteUpkeep < 0 || report.closedSiteUpkeep > report.costs.upkeep))
        throw Error('Save has invalid closed-site upkeep.');
      if (report?.campaignCost != null && (!Number.isSafeInteger(report.campaignCost) || report.campaignCost < 0 ||
          report.campaignCost + (report.closedSiteUpkeep ?? 0) > report.costs.upkeep))
        throw Error('Save has invalid campaign costs.');
      if (report?.courtClerkCost != null && (!Number.isSafeInteger(report.courtClerkCost) || report.courtClerkCost < 0 ||
          report.courtClerkCost + (report.campaignCost ?? 0) + (report.closedSiteUpkeep ?? 0) > report.costs.upkeep))
        throw Error('Save has invalid courthouse clerk costs.');
    }
  }
  const largestEntityId = [w.people, w.gangs, w.teams, w.buildings, w.lots, w.orders, w.specialistJobs ?? {}]
    .reduce((max, map) => Object.values(map).reduce((n, item) => Math.max(n, item.id), max), 0);
  if (w.nextId <= largestEntityId) throw Error('Save would reuse an existing entity ID.');
  for (const records of [w.messages, w.crimes]) {
    if (records.some(r => !Number.isSafeInteger(r.id) || r.id < 1) || new Set(records.map(r => r.id)).size !== records.length)
      throw Error('Save has invalid or repeated event IDs.');
  }
  if (w.weeklyEditions != null) {
    if (!Array.isArray(w.weeklyEditions) || w.weeklyEditions.length > 8) {
      throw Error('Save has an oversized or invalid Chronicle archive.');
    }
    for (const ed of w.weeklyEditions) {
      if (!Number.isInteger(ed.week) || ed.week < 1 || ed.week > w.week + 1 ||
        !Number.isInteger(ed.editionNumber) || ed.editionNumber < 1 ||
        !ed.bannerHeadline || !ed.leadBody || !Array.isArray(ed.crimeBeat) || !Array.isArray(ed.obituaries) ||
        !Array.isArray(ed.marketDesk?.turfNotes)) {
        throw Error('Save has an invalid Chronicle edition.');
      }
    }
  }
  if (w.turfSnapshot != null) {
    for (const [id, counts] of Object.entries(w.turfSnapshot)) {
      if (!w.gangs[Number(id)] || !Number.isSafeInteger(counts.storefronts) || counts.storefronts < 0 ||
        !Number.isSafeInteger(counts.rackets) || counts.rackets < 0) {
        throw Error('Save has an invalid Chronicle turf snapshot.');
      }
    }
  }
  if (w.phase === 'gameOver' && !w.outcome) throw Error('Finished save is missing its outcome.');
  validateLawReferences(w);
}

/** Validate before installing a world; migration only adds known legacy fields. */
export function validateSaveWorld(value: unknown): asserts value is WorldState {
  const { w, candidate } = validationInput(value);
  assertStructure(check(candidate, schema.root));
  validateReferences(w, candidate);
}

/** The caller owns this snapshot and must not mutate it during validation. */
export async function validateSaveWorldResponsive(value: unknown, signal?: AbortSignal): Promise<WorldState> {
  signal?.throwIfAborted();
  const { w, candidate } = validationInput(value);
  const checks = checkBatches(candidate, schema.root);
  let deadline = performance.now() + 6;
  let step = checks.next();
  while (!step.done) {
    if (performance.now() >= deadline) {
      await yieldForInput();
      signal?.throwIfAborted();
      deadline = performance.now() + 6;
    }
    step = checks.next();
  }
  assertStructure(step.value);
  // Keep the final cross-entity pass out of the last structural batch.
  await yieldForInput();
  signal?.throwIfAborted();
  validateReferences(w, candidate);
  return w;
}
