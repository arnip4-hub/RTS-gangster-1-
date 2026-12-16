import { act, useGame } from '../app/store';
import {
  callNearestVehiclePickup,
  clearStreetOrder,
  leaveVehicle,
  returnToBase,
} from '../sim/api';
import { ORDERS, VEHICLES } from '../sim/constants';
import { crewCanDriveBy } from '../sim/orderStaffing';
import type { ID, Person } from '../sim/types';
import { buildingName } from '../sim/world';
import { VIEW_ZOOM } from '../render/viewModes';
import { buildingActions, type BuildingAction } from './buildingActions';
import { cameraApi } from './CityView';
import { Icon } from './common';
import {
  dispatchBuildingOrderDirect,
  dispatchCollectUnpaidDirect,
  getProtectionCollectionSummary,
  isDirectDispatchSupported,
  resolveDirectDispatchTeamId,
} from './directBuildingOrder';
import { prepareBuildingOrder } from './prepareBuildingOrder';
import { openLiveBook } from './weekQuickNavigation';

type StreetOrderPickKind =
  | 'goTo'
  | 'enterBuilding'
  | 'hideOut'
  | 'boardVehicle'
  | 'pickUp'
  | 'guard'
  | 'patrol'
  | 'tail'
  | 'kill'
  | 'assault';

function isFighter(p: Person): boolean {
  return p.role !== 'accountant' && p.role !== 'lawyer';
}

/** Prioritize the most tactical 1-click building commands on the compact bottom bar. */
const PRIORITY_BUILDING_TYPES: readonly BuildingAction['type'][] = [
  'extort',
  'collectProtection',
  'intimidate',
  'explore',
  'raid',
  'smashUp',
  'torch',
  'bomb',
  'driveBy',
  'buyPremises',
  'runBusiness',
  'guardBusiness',
  'patrol',
  'donate',
  'recruit',
  'export',
  'ambush',
];

export function RtsBottomCommandBar() {
  const sim = useGame((s) => s.sim);
  const organizerOpen = useGame((s) => s.organizerOpen);
  const selectedIds = useGame((s) => s.selectedPersonIds);
  const selectedPersonId = useGame((s) => s.selectedPersonId);
  const selectedTeamId = useGame((s) => s.selectedTeamId);
  const selectedBuildingId = useGame((s) => s.selectedBuildingId);
  const activePick = useGame((s) => s.pickMode);
  const weekPlanOpen = useGame((s) => s.weekPlanOpen);
  useGame((s) => s.version);

  if (!sim || organizerOpen) return null;
  const game = useGame.getState;
  const w = sim.world;
  const gang = sim.playerGang;

  const effectiveSelectedIds = selectedIds.length
    ? selectedIds
    : selectedPersonId != null
      ? [selectedPersonId]
      : [];
  const ownSelected = [...new Set(effectiveSelectedIds)]
    .map((id) => w.people[id])
    .filter((p): p is Person => !!p && p.gangId === gang.id && p.status !== 'dead');
  const movable = ownSelected.filter((p) => p.status === 'active');
  const fighters = movable.filter(isFighter);
  const footFighters = fighters.filter((p) => !p.inVehicle);
  const seatedRiders = fighters.filter((p) => p.inVehicle && !!p.vehicleKey);
  const streetOrders = ownSelected.filter((p) => !!p.streetOrder || !!p.layingLow);
  const runningActive = movable.some((p) => !!(p.runMode || p.streetOrder?.running || p.sprintLeg));

  const hasAvailableFleetCar = Object.values(w.vehicleFleet ?? {}).some(
    (v) =>
      v.gangId === gang.id &&
      v.staffId == null &&
      !v.cargo &&
      v.occupantIds.filter((id) => !!w.people[id]?.inVehicle).length < VEHICLES[v.kind].capacity,
  );

  const currentTeam =
    selectedTeamId != null && gang.teamIds.includes(selectedTeamId) ? w.teams[selectedTeamId] : null;
  const driveByTeam =
    (currentTeam && crewCanDriveBy(currentTeam) ? currentTeam : null) ??
    gang.teamIds.map((id) => w.teams[id]).find((t) => !!t && crewCanDriveBy(t)) ??
    null;

  const startCommand = (kind: StreetOrderPickKind, hitApproach?: 'breach' | 'stakeoutTail') => {
    if (
      activePick?.kind === 'streetOrder' &&
      activePick.orderType === kind &&
      activePick.hitApproach === hitApproach
    ) {
      game().setPickMode(null);
      return;
    }
    const targeted = kind === 'kill' || kind === 'assault' || kind === 'tail';
    const actors =
      kind === 'boardVehicle'
        ? footFighters
        : kind === 'pickUp'
          ? seatedRiders
          : targeted
            ? fighters
            : movable;
    if (!actors.length) {
      game().notify(
        kind === 'boardVehicle'
          ? 'Select at least one gang member on foot to board a car.'
          : kind === 'pickUp'
            ? 'Select a gang car with riders aboard first.'
            : targeted
              ? 'Select at least one available hood, lieutenant, or your Boss.'
              : 'Select an available member of your gang.',
      );
      return;
    }
    if ((targeted || kind === 'boardVehicle' || kind === 'pickUp') && weekPlanOpen) {
      game().setWeekPlanOpen(false);
      cameraApi.ref?.setZoom(VIEW_ZOOM.roof);
    }
    game().setPickMode({
      kind: 'streetOrder',
      orderType: kind,
      personIds: actors.map((p) => p.id),
      ...(hitApproach ? { hitApproach } : {}),
    });
    game().notify(
      hitApproach === 'stakeoutTail'
        ? `Click the target to stake out and tail with ${actors.length} selected.`
        : targeted
          ? `Click a person to ${kind} with ${actors.length} selected.`
          : kind === 'boardVehicle'
            ? "Click one of your gang's cars on the street to climb in."
            : kind === 'pickUp'
              ? 'Click one of your gang members on foot to drive over and pick them up.'
              : kind === 'patrol'
                ? 'Click the other end of the patrol route.'
                : kind === 'guard'
                  ? 'Click the position to guard.'
                  : `Click the destination for ${actors.length} selected.`,
    );
  };

  const retreatToHq = () => {
    if (!movable.length) {
      game().notify('Nobody available to return to HQ.');
      return;
    }
    const result = act((s) => movable.map((p) => returnToBase(s.world, s.playerGang.id, p.id)));
    if (!result) return;
    const failures = result.filter((r) => !r.ok);
    game().setPickMode(null);
    game().notify(
      failures.length
        ? `${result.length - failures.length} recalled; ${failures.length} could not return.`
        : `${result.length} member${result.length === 1 ? '' : 's'} returning to HQ.`,
    );
  };

  const stopOrders = () => {
    if (activePick) {
      game().setPickMode(null);
      return;
    }
    if (!streetOrders.length) {
      game().notify('No active street orders to stop.');
      return;
    }
    const result = act((s) =>
      clearStreetOrder(
        s.world,
        streetOrders.map((p) => p.id),
      ),
    );
    if (result) {
      game().setPickMode(null);
      game().notify(`Stopped ${streetOrders.length} street order${streetOrders.length === 1 ? '' : 's'}.`);
    }
  };

  // Resolve contextual Building Orders when a site is selected
  const resolvedDispatchTeamId: ID | null =
    selectedBuildingId != null
      ? resolveDirectDispatchTeamId(
          w,
          gang.id,
          selectedBuildingId,
          selectedTeamId,
          effectiveSelectedIds,
          selectedTeamId,
        )
      : null;
  const dispatchTeam = resolvedDispatchTeamId != null ? w.teams[resolvedDispatchTeamId] : null;
  const siteActions: BuildingAction[] =
    selectedBuildingId != null
      ? buildingActions(w, gang.id, selectedBuildingId, resolvedDispatchTeamId)
      : [];
  const quickSiteActions = siteActions
    .filter((a) => a.personId == null && isDirectDispatchSupported(a))
    .sort((a, b) => {
      const ia = PRIORITY_BUILDING_TYPES.indexOf(a.type);
      const ib = PRIORITY_BUILDING_TYPES.indexOf(b.type);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    })
    .slice(0, 7);
  const protSummary = getProtectionCollectionSummary(w, gang.id, selectedBuildingId);

  const openPlanForSite = () => {
    if (selectedBuildingId == null) {
      openLiveBook();
      return;
    }
    const first = siteActions[0];
    if (first && prepareBuildingOrder(selectedBuildingId, resolvedDispatchTeamId, first)) {
      return;
    }
    openLiveBook();
  };

  return (
    <section
      className={`rts-bottom-command-bar${selectedBuildingId != null && w.buildings[selectedBuildingId] ? ' has-site-actions' : ''}`}
      aria-label="RTS Command Bar"
    >
      <div className="rts-cmd-group rts-cmd-quick" role="group" aria-label="Quick street commands">
        <span className="rts-cmd-tag">
          {ownSelected.length > 0 ? `${ownSelected.length} SEL` : 'STREET'}
        </span>
        <button
          type="button"
          className="rts-cmd-btn"
          disabled={!movable.length}
          aria-pressed={activePick?.kind === 'streetOrder' && activePick.orderType === 'goTo'}
          title="Move selected units to a street location [F4] (or right-click map)"
          onClick={() => startCommand('goTo')}
        >
          Move
        </button>
        <button
          type="button"
          className={`rts-cmd-btn rts-cmd-stance${runningActive ? ' is-running' : ''}`}
          disabled={!movable.length}
          aria-pressed={runningActive}
          title="Toggle Walk / Sprint pace [R] · Shift+Right-Click to sprint"
          onClick={() => game().toggleSelectedRunMode()}
        >
          {runningActive ? 'Sprint: ON [R]' : 'Sprint [R]'}
        </button>
        <button
          type="button"
          className="rts-cmd-btn rts-cmd-hostile"
          disabled={!fighters.length}
          aria-pressed={
            activePick?.kind === 'streetOrder' &&
            activePick.orderType === 'kill' &&
            activePick.hitApproach !== 'stakeoutTail'
          }
          title="Attack / Kill target [F1]"
          onClick={() => startCommand('kill')}
        >
          Attack [F1]
        </button>
        <button
          type="button"
          className="rts-cmd-btn"
          disabled={!fighters.length}
          aria-pressed={
            activePick?.kind === 'streetOrder' && activePick.hitApproach === 'stakeoutTail'
          }
          title="Stakeout & Tail — shadow target and ambush once clear of police"
          onClick={() => startCommand('kill', 'stakeoutTail')}
        >
          Stakeout
        </button>
        <button
          type="button"
          className="rts-cmd-btn"
          disabled={!fighters.length}
          aria-pressed={activePick?.kind === 'streetOrder' && activePick.orderType === 'assault'}
          title="Assault target [F2]"
          onClick={() => startCommand('assault')}
        >
          Assault
        </button>
        <button
          type="button"
          className="rts-cmd-btn"
          disabled={!movable.length}
          aria-pressed={activePick?.kind === 'streetOrder' && activePick.orderType === 'guard'}
          title="Guard a street position"
          onClick={() => startCommand('guard')}
        >
          Guard
        </button>
        <button
          type="button"
          className="rts-cmd-btn"
          disabled={!movable.length}
          aria-pressed={activePick?.kind === 'streetOrder' && activePick.orderType === 'patrol'}
          title="Patrol back and forth between current spot and a clicked point"
          onClick={() => startCommand('patrol')}
        >
          Patrol
        </button>
        {driveByTeam && (
          <button
            type="button"
            className="rts-cmd-btn rts-cmd-hostile"
            aria-pressed={activePick?.kind === 'driveBy'}
            title={`Sweep past a rival storefront or street target in ${driveByTeam.name}'s car`}
            onClick={() => {
              if (activePick?.kind === 'driveBy') {
                game().setPickMode(null);
                return;
              }
              if (weekPlanOpen) {
                game().setWeekPlanOpen(false);
                cameraApi.ref?.setZoom(VIEW_ZOOM.roof);
              }
              game().setPickMode({ kind: 'driveBy', teamId: driveByTeam.id });
              game().notify(
                `Click a rival building or outdoor rival target for ${driveByTeam.name}'s ${ORDERS.driveBy.name}.`,
              );
            }}
          >
            Drive-By
          </button>
        )}
        {seatedRiders.length > 0 ? (
          <>
            <button
              type="button"
              className="rts-cmd-btn"
              title="Step out of the vehicle onto the kerb"
              onClick={() => {
                const results = act((s) =>
                  seatedRiders.map((p) => leaveVehicle(s.world, s.playerGang.id, p.id)),
                );
                const last = results?.at(-1);
                if (last) game().notify(last);
              }}
            >
              Exit Car
            </button>
            <button
              type="button"
              className="rts-cmd-btn"
              aria-pressed={activePick?.kind === 'streetOrder' && activePick.orderType === 'pickUp'}
              title="Drive over and pick up one of your gang members on foot"
              onClick={() => startCommand('pickUp')}
            >
              Pick Up
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="rts-cmd-btn"
              disabled={!footFighters.length || !hasAvailableFleetCar}
              aria-pressed={
                activePick?.kind === 'streetOrder' && activePick.orderType === 'boardVehicle'
              }
              title="Board one of your gang's cars on the street"
              onClick={() => startCommand('boardVehicle')}
            >
              Board Car
            </button>
            {footFighters.length > 0 && hasAvailableFleetCar && (
              <button
                type="button"
                className="rts-cmd-btn"
                title="Call nearest occupied gang car with an open seat to pick up selected footmen"
                onClick={() => {
                  const res = act((s) =>
                    callNearestVehiclePickup(
                      s.world,
                      s.playerGang.id,
                      footFighters.map((p) => p.id),
                    ),
                  );
                  if (res) game().notify(res);
                }}
              >
                Call Car
              </button>
            )}
          </>
        )}
        <button
          type="button"
          className="rts-cmd-btn rts-cmd-retreat"
          disabled={!movable.length}
          title="Break off and return to nearest gang headquarters"
          onClick={retreatToHq}
        >
          Return to HQ
        </button>
        {(streetOrders.length > 0 || activePick != null) && (
          <button
            type="button"
            className="rts-cmd-btn"
            title="Cancel active street target pick or stop live street order"
            onClick={stopOrders}
          >
            Stop
          </button>
        )}
      </div>

      {selectedBuildingId != null && w.buildings[selectedBuildingId] ? (
        <div
          className="rts-cmd-group rts-cmd-building"
          role="group"
          aria-label="Direct building orders"
        >
          <span className="rts-cmd-tag rts-cmd-crew-tag" title={buildingName(w, selectedBuildingId)}>
            {dispatchTeam ? dispatchTeam.name : 'No Crew'}
          </span>
          {protSummary.selected && (
            <span
              className={`rts-prot-pill is-${protSummary.selected.status.toLowerCase()}`}
              title={`Weekly protection status at ${buildingName(w, selectedBuildingId)}`}
            >
              {protSummary.selected.status === 'paid'
                ? `Paid WK ${w.week} ✓ ($${protSummary.selected.weekly})`
                : protSummary.selected.status === 'enRoute'
                  ? `Collecting (${protSummary.selected.enRouteTeamName ?? 'Crew'})`
                  : protSummary.selected.status === 'refusing'
                    ? `Refusing ($${protSummary.selected.weekly}/wk)`
                    : protSummary.selected.uncollectedWeeks >= 2
                      ? `Due: $${protSummary.selected.weekly} · ${protSummary.selected.uncollectedWeeks}w overdue!`
                      : `Due: $${protSummary.selected.weekly}`}
            </span>
          )}
          {quickSiteActions.map((action) => (
            <button
              key={`${action.type}:${action.opts?.recruitKind ?? ''}`}
              type="button"
              className={`rts-cmd-btn rts-cmd-site${action.group === 'crime' ? ' rts-cmd-hostile' : ''}`}
              disabled={dispatchTeam == null}
              title={`${action.label} — 1-click dispatch ${dispatchTeam?.name ?? 'crew'} to ${buildingName(w, selectedBuildingId)}`}
              onClick={() =>
                dispatchBuildingOrderDirect(selectedBuildingId, resolvedDispatchTeamId, action)
              }
            >
              <Icon name={`orders/${action.type}`} size={13} />
              <span>{action.label}</span>
            </button>
          ))}
          {protSummary.uncoveredBlockIds.length >= 2 && (
            <button
              type="button"
              className="rts-cmd-btn rts-cmd-site rts-cmd-sweep"
              disabled={dispatchTeam == null}
              title={`Dispatch ${dispatchTeam?.name ?? 'crew'} to collect all ${protSummary.uncoveredBlockIds.length} unpaid shops on this block ($${protSummary.uncoveredBlockDue})`}
              onClick={() =>
                dispatchCollectUnpaidDirect(
                  'block',
                  w.buildings[selectedBuildingId]!.blockId,
                  resolvedDispatchTeamId,
                )
              }
            >
              <Icon name="orders/collectProtection" size={13} />
              <span>
                Collect Block ({protSummary.uncoveredBlockIds.length} · ${protSummary.uncoveredBlockDue})
              </span>
            </button>
          )}
          {protSummary.selected?.status === 'paid' && protSummary.uncoveredUnpaidIds.length > 0 && (
            <button
              type="button"
              className="rts-cmd-btn rts-cmd-site rts-cmd-sweep"
              disabled={!gang.teamIds.length}
              title={`Sweep all ${protSummary.uncoveredUnpaidIds.length} remaining unpaid protected premises across town ($${protSummary.uncoveredTotalDue})`}
              onClick={() => dispatchCollectUnpaidDirect('all', null, resolvedDispatchTeamId)}
            >
              <Icon name="orders/collectProtection" size={13} />
              <span>
                Collect Unpaid ({protSummary.uncoveredUnpaidIds.length} · ${protSummary.uncoveredTotalDue})
              </span>
            </button>
          )}
          <button
            type="button"
            className="rts-cmd-btn rts-cmd-plan"
            disabled={dispatchTeam == null && !siteActions.length}
            title="Open Organizer Job Card to configure manpower, options, or multi-block area sweep"
            onClick={openPlanForSite}
          >
            Plan…
          </button>
        </div>
      ) : (
        (protSummary.uncoveredUnpaidIds.length > 0 || protSummary.inFlightCount > 0) && (
          <div
            className="rts-cmd-group rts-cmd-building"
            role="group"
            aria-label="Direct building orders"
          >
            {protSummary.uncoveredUnpaidIds.length > 0 ? (
              <button
                type="button"
                className="rts-cmd-btn rts-cmd-site rts-cmd-sweep"
                disabled={!gang.teamIds.length}
                title={`1-click sweep all ${protSummary.uncoveredUnpaidIds.length} unpaid protected premises ($${protSummary.uncoveredTotalDue})`}
                onClick={() => dispatchCollectUnpaidDirect('all', null, selectedTeamId)}
              >
                <Icon name="orders/collectProtection" size={13} />
                <span>
                  Collect Unpaid ({protSummary.uncoveredUnpaidIds.length} · ${protSummary.uncoveredTotalDue})
                </span>
              </button>
            ) : (
              <span
                className="rts-prot-pill is-enroute"
                title="A crew is currently en route to collect all unpaid protection rackets"
              >
                Collecting ({protSummary.inFlightCount} en route)
              </span>
            )}
          </div>
        )
      )}
    </section>
  );
}
