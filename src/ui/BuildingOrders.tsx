import { useEffect, useState } from 'react';
import { useGame } from '../app/store';
import { prepareBuildingOrder } from './prepareBuildingOrder';
import { ORDERS } from '../sim/constants';
import type { ID } from '../sim/types';
import { Icon } from './common';
import { buildingActions, type BuildingActionGroup } from './buildingActions';
import {
  dispatchBuildingOrderDirect,
  isDirectDispatchSupported,
  resolveDirectDispatchTeamId,
} from './directBuildingOrder';

const GROUPS: { id: BuildingActionGroup; label: string }[] = [
  { id: 'property', label: 'Property and business' },
  { id: 'protection', label: 'Protection and influence' },
  { id: 'people', label: 'Personnel and surveillance' },
  { id: 'crime', label: 'Hostile operations' },
];

/**
 * In live 3D street play (`!organizerOpen`), primary action clicks dispatch the
 * chosen crew immediately in 1 click without leaving the street, alongside a `Plan…`
 * button for multi-block or detailed JobCard configuration.
 */
export function BuildingOrders({ buildingId }: { buildingId: ID }) {
  const sim = useGame(s => s.sim)!;
  const preferredTeamId = useGame(s => s.selectedTeamId);
  const selectedPersonIds = useGame(s => s.selectedPersonIds);
  const organizerOpen = useGame(s => s.organizerOpen);
  const [teamChoice, setTeamChoice] = useState<ID | null>(() =>
    resolveDirectDispatchTeamId(
      sim.world,
      sim.playerGang.id,
      buildingId,
      preferredTeamId,
      selectedPersonIds,
      preferredTeamId,
    ),
  );
  useEffect(() => {
    if (preferredTeamId != null && sim.playerGang.teamIds.includes(preferredTeamId)) {
      setTeamChoice(preferredTeamId);
    }
  }, [preferredTeamId, sim.playerGang.teamIds]);
  useGame(s => s.version);
  const w = sim.world, gang = sim.playerGang;
  const teamId = teamChoice != null && gang.teamIds.includes(teamChoice)
    ? teamChoice
    : resolveDirectDispatchTeamId(w, gang.id, buildingId, preferredTeamId, selectedPersonIds, preferredTeamId);
  const actions = buildingActions(w, gang.id, buildingId, teamId);
  const liveDirectMode = w.phase === 'week' && !organizerOpen;

  return <section className="building-order-panel" aria-label="Building orders">
    <div className="building-section-heading">
      <b>Orders for this property</b>
      <small>{liveDirectMode ? '1-click dispatch · Plan… for area sweep' : 'Choose an action, then confirm in the Organizer'}</small>
    </div>
    {gang.teamIds.length ? <label className="building-order-crew">
      <span>Assigned crew</span>
      <select aria-label="Crew for building order" value={teamId ?? ''}
        onChange={event => {
          const next = Number(event.target.value);
          setTeamChoice(next);
          useGame.getState().selectTeam(next);
        }}>
        {gang.teamIds.map(id => w.teams[id]?.gangId === gang.id &&
          <option key={id} value={id}>{w.teams[id].name}</option>)}
      </select>
    </label> : <div className="note">Promote a lieutenant and form a crew to plan orders here.</div>}
    {!actions.length && <div className="note">No building orders are currently available. The site's condition, ownership or your information may limit them.</div>}
    {GROUPS.map(group => {
      const items = actions.filter(action => action.group === group.id);
      return items.length ? <details key={group.id} className="building-order-group"
        open={group.id === 'property' || group.id === 'protection'}>
        <summary>{group.label} <span>{items.length}</span></summary>
        <div className="building-order-buttons">
          {items.map(action => {
            const direct = liveDirectMode && isDirectDispatchSupported(action);
            const key = `${action.type}:${action.opts?.recruitKind ?? action.personId ?? ''}`;
            return (
              <div key={key} className="building-order-action-pair">
                <button
                  type="button"
                  className={`btn sm building-order-main${action.group === 'crime' ? ' danger' : ''}`}
                  disabled={teamId == null}
                  title={direct ? `${action.label} — 1-click dispatch (${ORDERS[action.type].desc})` : ORDERS[action.type].desc}
                  onClick={() =>
                    direct
                      ? dispatchBuildingOrderDirect(buildingId, teamId, action)
                      : prepareBuildingOrder(buildingId, teamId, action)
                  }
                >
                  <Icon name={`orders/${action.type}`} size={15} />
                  <span>{action.label}</span>
                </button>
                {direct && (
                  <button
                    type="button"
                    className="btn sm building-order-plan"
                    disabled={teamId == null}
                    title={`Open ${action.label} in the Organizer Book to pick multiple blocks or adjust manpower`}
                    onClick={() => prepareBuildingOrder(buildingId, teamId, action)}
                  >
                    Plan…
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </details> : null;
    })}
  </section>;
}
