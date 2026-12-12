import { useState } from 'react';
import { BUILDING_BY_ID } from '../sim/data/buildings';
import { hitLocation, isFortifiedLawBuilding } from '../sim/hitTactics';
import type { ID, WorldState } from '../sim/types';
import { useGame } from '../app/store';
import { Modal } from './common';

export type HitMethod = 'breach' | 'stakeoutTail' | 'driveBy';
export type HitExecutor =
  | { kind: 'selected'; personIds: ID[] }
  | { kind: 'team'; teamId: ID };

/** Whether any of the gang's crews has a car and a gun to send on a drive-by. */
export function crewCanDriveBy(w: WorldState, gangId: ID): boolean {
  const gang = w.gangs[gangId];
  if (!gang) return false;
  return gang.teamIds.some((id) => {
    const t = w.teams[id];
    if (!t) return false;
    const car = (t.vehicles.coupe ?? 0) + (t.vehicles.speedster ?? 0) > 0;
    const guns = (t.weapons.pistol ?? 0) + (t.weapons.tommy ?? 0) + (t.weapons.shotgun ?? 0) + (t.weapons.rifle ?? 0) + (t.weapons.twinPistols ?? 0) > 0;
    return car && guns;
  });
}

/** The line shown on a witness row: where the person is right now. */
export function hitLocationPill(w: WorldState, personId: ID): string {
  const p = w.people[personId];
  if (!p) return '';
  const building = p.buildingId != null ? w.buildings?.[p.buildingId] : undefined;
  if (!building) return 'On street';
  return `Indoors: ${BUILDING_BY_ID[building.typeId]?.name ?? 'building'}`;
}

function recommendedMethod(w: WorldState, targetId: ID): HitMethod {
  const target = w.people[targetId];
  const loc = target ? hitLocation(w, target) : null;
  return loc?.kind === 'fortified' || loc?.policeNearby ? 'stakeoutTail' : 'breach';
}

/** The three method cards and the live target intelligence (controlled; used by the modal and in tests). */
export function HitPlanBody({ world: w, gangId, targetId, method, onMethod }: {
  world: WorldState; gangId: ID; targetId: ID; method: HitMethod; onMethod: (m: HitMethod) => void;
}) {
  const target = w.people[targetId];
  const loc = target ? hitLocation(w, target) : null;
  if (!target || !loc) return null;
  const fortified = loc.kind === 'fortified';
  const recommended = recommendedMethod(w, targetId);
  const canDriveBy = crewCanDriveBy(w, gangId);
  const placeName = loc.building ? BUILDING_BY_ID[loc.building.typeId]?.name ?? 'a building' : '';
  const where = loc.kind === 'street'
    ? `On street${loc.policeNearby ? ' \u2014 a beat cop or police building is close' : ''}`
    : loc.kind === 'fortified' ? `Inside ${placeName} (guarded law building)` : `Indoors at ${placeName}`;
  const locked = (m: HitMethod) => (m === 'breach' && fortified) || (m === 'driveBy' && !canDriveBy);
  const card = (m: HitMethod, title: string, text: string, note?: string) => (
    <button type="button" className={`hit-method${method === m ? ' selected' : ''}`} role="radio" aria-checked={method === m}
      disabled={locked(m)} onClick={() => onMethod(m)} style={{ display: 'block', width: '100%', textAlign: 'left', margin: '6px 0', padding: 8 }}>
      <b>{title}{m === recommended ? ' \u00b7 recommended' : ''}</b>
      <div className="tiny">{text}</div>
      {note && <div className="tiny" style={{ color: locked(m) ? '#8a1f11' : '#8a5a00' }}>{note}</div>}
    </button>
  );
  return (
    <>
      <div className="tiny" data-testid="hit-location"><b>{target.name}</b>{' \u00b7 '}{where}</div>
      <div role="radiogroup" aria-label="Hit method">
        {card('breach', '1. Go Inside',
          'Move directly to the target \u2014 enter the building if they are indoors and finish the job quickly (~15 min).',
          fortified ? 'Guarded law facility \u2014 cannot storm Police/FBI/Courthouse' : undefined)}
        {card('stakeoutTail', '2. Stakeout & Tail',
          'Wait across the street if indoors, shadow the target at a safe distance, and strike only once clear of police stations and beat cops.')}
        {card('driveBy', '3. Drive-By',
          'Mow the target down from a moving Coupe or Speedster without stepping out on foot, then speed away.',
          !canDriveBy ? 'Requires a crew with a Coupe/Speedster and firearms'
            : target.buildingId != null ? 'Target is currently indoors \u2014 car will stake out the street (up to 60 min) and hit them once they step out clear of police.' : undefined)}
      </div>
    </>
  );
}

/** The 1930s Hit Plan: choose how the crew gets to the target before any order is issued. */
export function HitPlanModal({ world: w, gangId, targetId, onClose, onChoose }: {
  world: WorldState; gangId: ID; targetId: ID; onClose: () => void; onChoose: (method: HitMethod, executor?: HitExecutor) => void;
}) {
  const target = w.people[targetId];
  const [method, setMethod] = useState<HitMethod>(() => recommendedMethod(w, targetId));
  const selectedPersonIds = useGame((s) => s.selectedPersonIds);
  const gang = w.gangs[gangId];
  const selectedActors = [...new Set(selectedPersonIds)].filter((id) => {
    const person = w.people[id];
    return person?.gangId === gangId && person.status === 'active' && (person.role === 'hood' || person.role === 'lieutenant' || person.role === 'boss');
  });
  const teams = gang?.teamIds.map((id) => w.teams[id]).filter((team) => team != null) ?? [];
  const [executor, setExecutor] = useState<HitExecutor>(() =>
    selectedActors.length ? { kind: 'selected', personIds: selectedActors } : teams[0] ? { kind: 'team', teamId: teams[0].id } : { kind: 'team', teamId: -1 });
  if (!target) return null;
  const blocked = (method === 'breach' && hitLocation(w, target).kind === 'fortified') || (method === 'driveBy' && !crewCanDriveBy(w, gangId));
  const activeHitStatus =
    Object.values(w.people).find((person) => person.streetOrder?.targetPersonId === targetId && person.streetOrder.hitStatus)?.streetOrder?.hitStatus
    ?? Object.values(w.orders).find((order) => order.targetPersonId === targetId && (order.type === 'kill' || order.type === 'assault' || order.type === 'driveBy') && order.hitStatus)?.hitStatus;
  return (
    <Modal title="Hit Plan" kicker={target.name} onClose={onClose} width={520}
      footer={<>
        <button type="button" className="btn brass" disabled={blocked} onClick={() => onChoose(method, executor)}>Dispatch Hit</button>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
      </>}>
      <HitPlanBody world={w} gangId={gangId} targetId={targetId} method={method} onMethod={setMethod} />
      {activeHitStatus && <div className="tiny" style={{ color: '#8a1f11', marginTop: 8 }}><b>Active hit:</b> {activeHitStatus}</div>}
      <div style={{ marginTop: 10 }}>
        <b className="tiny">Executor</b>
        {selectedActors.length > 0 && (
          <label className="row" style={{ display: 'flex', gap: 6, marginTop: 4 }}>
            <input type="radio" name="hit-executor" checked={executor.kind === 'selected'}
              onChange={() => setExecutor({ kind: 'selected', personIds: selectedActors })} />
            <span>Selected street unit ({selectedActors.length})</span>
          </label>
        )}
        {teams.map((team) => (
          <label className="row" key={team.id} style={{ display: 'flex', gap: 6, marginTop: 4 }}>
            <input type="radio" name="hit-executor" checked={executor.kind === 'team' && executor.teamId === team.id}
              onChange={() => setExecutor({ kind: 'team', teamId: team.id })} />
            <span>{team.name}</span>
          </label>
        ))}
      </div>
    </Modal>
  );
}

export { isFortifiedLawBuilding };