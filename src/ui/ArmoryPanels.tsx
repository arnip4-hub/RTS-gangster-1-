import { useEffect, useMemo, useState } from 'react';
import { act, useGame } from '../app/store';
import {
  buyVehicle,
  buyWeapon,
  sellVehicle,
  sellWeapon,
  transferVehicle,
  transferWeapon,
} from '../sim/api';
import { canCarryBulkCargo } from '../sim/cargo';
import { VEHICLES, VEHICLE_ORDER, WEAPONS, WEAPON_ORDER } from '../sim/constants';
import type { ID, VehicleId, WeaponId } from '../sim/types';
import { allocateGangWeapons, type Loadout } from '../sim/weapons';
import { money, teamsOf } from '../sim/world';
import { Hint, Icon } from './common';
import { resourceDragProps } from './resourceDrag';

export function WeaponsArmoryPanel({
  defaultTeamId = null,
  loadout: externalLoadout,
  maxHeight,
}: {
  defaultTeamId?: ID | null;
  loadout?: Loadout | null;
  maxHeight?: number;
}) {
  const sim = useGame((s) => s.sim);
  const notify = useGame((s) => s.notify);
  useGame((s) => s.version);

  const [selectedTeamKey, setSelectedTeamKey] = useState<string>(() =>
    defaultTeamId != null ? String(defaultTeamId) : 'hq',
  );
  useEffect(() => {
    setSelectedTeamKey(defaultTeamId != null ? String(defaultTeamId) : 'hq');
  }, [defaultTeamId]);

  const w = sim?.world;
  const gang = sim?.playerGang;
  const computedLoadout = useMemo(
    () => (w && gang && !externalLoadout ? allocateGangWeapons(w, gang.id) : null),
    [w, gang, externalLoadout, sim],
  );

  if (!sim || !w || !gang) return null;
  const teams = teamsOf(w, gang);
  const loadout = externalLoadout ?? computedLoadout!;
  const team =
    selectedTeamKey !== 'hq' && w.teams[Number(selectedTeamKey)]
      ? w.teams[Number(selectedTeamKey)]
      : undefined;

  const guardSet = new Set(gang.guardPoolIds ?? []);
  const equippedByCrews: Record<WeaponId, number> = {
    pistol: 0,
    shotgun: 0,
    rifle: 0,
    tommy: 0,
    twinPistols: 0,
    explosives: 0,
  };
  const equippedByGuards: Record<WeaponId, number> = {
    pistol: 0,
    shotgun: 0,
    rifle: 0,
    tommy: 0,
    twinPistols: 0,
    explosives: 0,
  };
  for (const [pid, wid] of loadout.entries()) {
    if (guardSet.has(pid)) equippedByGuards[wid] = (equippedByGuards[wid] ?? 0) + 1;
    else equippedByCrews[wid] = (equippedByCrews[wid] ?? 0) + 1;
  }

  const buyMultipleToHq = (wid: WeaponId, count: number) => {
    let bought = 0;
    let lastRes = null;
    for (let i = 0; i < count; i++) {
      const res = act((s) => buyWeapon(s.world, gang.id, wid));
      lastRes = res;
      if (!res?.ok) break;
      bought++;
    }
    if (bought > 1) {
      notify({ ok: true, message: `Bought ${bought} × ${WEAPONS[wid].name} into HQ Vault.` });
    } else if (lastRes) {
      notify(lastRes);
    }
  };

  return (
    <div
      aria-label="HQ Armory"
      style={maxHeight != null ? { maxHeight, overflowY: 'auto', paddingRight: 4 } : undefined}
    >
      <Hint>
        Buy and sell firearms and explosives directly into your central <b>HQ Vault</b> without needing a free
        lieutenant. Building Guards, HQ Reserve hoods, the Boss, and any hood with an explicit weapon preference draw
        directly from HQ Vault stock.
      </Hint>

      {teams.length > 0 && (
        <div className="row between wrap" style={{ gap: 6, margin: '6px 0 8px', alignItems: 'center' }}>
          <span className="tiny muted">Crew cache transfer target:</span>
          <select
            aria-label="Armory crew target"
            className="text-input"
            style={{ padding: '2px 6px', height: 24, fontSize: 11.5 }}
            value={team ? String(team.id) : 'hq'}
            onChange={(e) => setSelectedTeamKey(e.target.value)}
          >
            <option value="hq">HQ Vault only (no crew selected)</option>
            {teams.map((tm) => (
              <option key={tm.id} value={String(tm.id)}>
                {tm.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {WEAPON_ORDER.map((wid) => {
        const spec = WEAPONS[wid];
        const hqVault = gang.weapons[wid] ?? 0;
        const teamStock = team ? team.weapons[wid] ?? 0 : 0;
        const teamTotal = teams.reduce((sum, tm) => sum + (tm.weapons[wid] ?? 0), 0);
        const inCrewHands = equippedByCrews[wid] ?? 0;
        const inGuardHands = equippedByGuards[wid] ?? 0;
        const concealTag =
          wid === 'pistol' || wid === 'twinPistols'
            ? 'Concealable sidearm'
            : wid === 'explosives'
              ? 'Demolition charge (Bomb orders)'
              : 'Heavy longarm (visible to police when drawn)';
        return (
          <div
            key={wid}
            style={{ padding: '8px 4px', borderBottom: '1px dotted var(--dots)' }}
            {...(hqVault > 0
              ? {
                  ...resourceDragProps({ kind: 'weapon', id: wid }),
                  title: 'Drag onto a lieutenant tab to transfer from HQ Vault',
                }
              : {})}
          >
            <div className="row between wrap" style={{ gap: 8 }}>
              <div>
                <b>
                  <Icon name={`weapons/${wid}`} size={18} /> {spec.name}
                </b>{' '}
                <span className="tiny muted">· {concealTag}</span>
                <div className="tiny muted" style={{ marginTop: 2 }}>
                  {spec.desc}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <b className="mono">{money(spec.cost)}</b>
                <div className="tiny muted">resale {money(Math.round(spec.cost * 0.5))}</div>
              </div>
            </div>
            <div className="row between wrap" style={{ gap: 8, marginTop: 6, alignItems: 'center' }}>
              <div className="row wrap" style={{ gap: 6 }}>
                <span className="tag good">HQ Vault: {hqVault}</span>
                {team ? (
                  <span className="tag">{team.name}: {teamStock}</span>
                ) : (
                  <span className="tag">Team Caches: {teamTotal}</span>
                )}
                {wid !== 'explosives' && (
                  <>
                    <span className="tag">Equipped by Crews: {inCrewHands}</span>
                    <span className="tag">Equipped by Guards: {inGuardHands}</span>
                  </>
                )}
              </div>
              <div className="row wrap" style={{ gap: 5 }}>
                <button
                  type="button"
                  className="btn sm brass"
                  disabled={gang.cash < spec.cost}
                  onClick={() => buyMultipleToHq(wid, 1)}
                >
                  Buy +1
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled={gang.cash < spec.cost}
                  onClick={() => buyMultipleToHq(wid, 5)}
                >
                  Buy +5
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled={hqVault <= 0}
                  onClick={() => notify(act((s) => sellWeapon(s.world, gang.id, wid))!)}
                >
                  Sell −1
                </button>
                {team && (
                  <>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={gang.cash < spec.cost}
                      onClick={() => notify(act((s) => buyWeapon(s.world, gang.id, wid, team.id))!)}
                    >
                      Buy to {team.name}
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={teamStock <= 0}
                      onClick={() => notify(act((s) => sellWeapon(s.world, gang.id, wid, team.id))!)}
                    >
                      Sell from {team.name}
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={hqVault <= 0}
                      onClick={() =>
                        notify(act((s) => transferWeapon(s.world, gang.id, wid, team.id, true))!)
                      }
                    >
                      → {team.name}
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={teamStock <= 0}
                      onClick={() =>
                        notify(act((s) => transferWeapon(s.world, gang.id, wid, team.id, false))!)
                      }
                    >
                      → HQ
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function VehiclesGaragePanel({
  defaultTeamId = null,
  maxHeight,
}: {
  defaultTeamId?: ID | null;
  maxHeight?: number;
}) {
  const sim = useGame((s) => s.sim);
  const notify = useGame((s) => s.notify);
  useGame((s) => s.version);

  const [selectedTeamKey, setSelectedTeamKey] = useState<string>(() =>
    defaultTeamId != null ? String(defaultTeamId) : 'hq',
  );
  useEffect(() => {
    setSelectedTeamKey(defaultTeamId != null ? String(defaultTeamId) : 'hq');
  }, [defaultTeamId]);

  if (!sim) return null;
  const w = sim.world;
  const gang = sim.playerGang;
  const teams = teamsOf(w, gang);
  const team =
    selectedTeamKey !== 'hq' && w.teams[Number(selectedTeamKey)]
      ? w.teams[Number(selectedTeamKey)]
      : undefined;

  return (
    <div
      aria-label="HQ Garage"
      style={maxHeight != null ? { maxHeight, overflowY: 'auto', paddingRight: 4 } : undefined}
    >
      <Hint>
        Vehicles bought into <b>HQ Curb</b> park immediately outside your headquarters so the Boss, bodyguards, or any
        street hood can board them directly — no lieutenant required.
      </Hint>

      {teams.length > 0 && (
        <div className="row between wrap" style={{ gap: 6, margin: '6px 0 8px', alignItems: 'center' }}>
          <span className="tiny muted">Crew vehicle target:</span>
          <select
            aria-label="Vehicles crew target"
            className="text-input"
            style={{ padding: '2px 6px', height: 24, fontSize: 11.5 }}
            value={team ? String(team.id) : 'hq'}
            onChange={(e) => setSelectedTeamKey(e.target.value)}
          >
            <option value="hq">HQ Curb only (no crew selected)</option>
            {teams.map((tm) => (
              <option key={tm.id} value={String(tm.id)}>
                {tm.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {VEHICLE_ORDER.map((vid: VehicleId) => {
        const spec = VEHICLES[vid];
        const hqCars = gang.vehicles[vid] ?? 0;
        const teamStock = team ? team.vehicles[vid] ?? 0 : 0;
        const teamCars = teams.reduce((sum, tm) => sum + (tm.vehicles[vid] ?? 0), 0);
        const staffCars =
          (gang.staffVehicles?.accountant === vid ? 1 : 0) +
          (gang.staffVehicles?.lawyer === vid ? 1 : 0);
        const fleetEntries = Object.entries(w.vehicleFleet ?? {}).filter(
          ([, fv]) => fv.gangId === gang.id && fv.kind === vid,
        );
        const movingOnStreet = fleetEntries.filter(([, fv]) => fv.occupantIds.length > 0).length;
        return (
          <div
            key={vid}
            style={{ padding: '10px 4px', borderBottom: '1px dotted var(--dots)' }}
            {...(hqCars > 0
              ? {
                  ...resourceDragProps({ kind: 'vehicle', id: vid }),
                  title: 'Drag onto a lieutenant tab to transfer from HQ Curb',
                }
              : {})}
          >
            <div className="row between wrap" style={{ gap: 8 }}>
              <div>
                <b>
                  <Icon name={`vehicles/${vid}`} size={18} /> {spec.name}
                </b>
                <div className="tiny muted" style={{ marginTop: 2 }}>
                  {spec.desc}
                </div>
                <div className="row wrap" style={{ gap: 5, marginTop: 5, alignItems: 'center' }}>
                  <span className="pill tiny">Seats: {spec.capacity}</span>
                  <span className="pill tiny">
                    Speed: {Math.round(spec.speed * 100)}% (
                    {spec.speed >= 1.35
                      ? 'Fast'
                      : spec.speed >= 1.1
                        ? 'Brisk'
                        : spec.speed >= 0.75
                          ? 'Medium'
                          : 'Slow'}
                    )
                  </span>
                  <span className="pill tiny">Cargo: {spec.cargo} cases</span>
                  {canCarryBulkCargo(vid) && (
                    <span className="pill warn tiny">Bulk Freight (Raid/Export)</span>
                  )}
                  {(vid === 'touringSedan' || vid === 'armoredLimo') && (
                    <span className="pill good tiny">6-Man Squad</span>
                  )}
                  {vid === 'armoredLimo' && (
                    <span className="pill good tiny">Armored (-45% Gunfire)</span>
                  )}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <b className="mono">{money(spec.cost)}</b>
                <div className="tiny muted">resale {money(Math.round(spec.cost * 0.5))}</div>
              </div>
            </div>
            <div className="row between wrap" style={{ gap: 8, marginTop: 8, alignItems: 'center' }}>
              <div className="row wrap" style={{ gap: 6 }}>
                <span className="tag good">HQ Curbside: {hqCars}</span>
                {team ? (
                  <span className="tag">{team.name}: {teamStock}</span>
                ) : (
                  <span className="tag">Team Vehicles: {teamCars}</span>
                )}
                {staffCars > 0 && <span className="tag">Specialist Vehicles: {staffCars}</span>}
                <span className="tag">
                  {movingOnStreet > 0
                    ? `${movingOnStreet} active on street`
                    : `${fleetEntries.length} parked ready`}
                </span>
              </div>
              <div className="row wrap" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn sm brass"
                  disabled={gang.cash < spec.cost}
                  onClick={() => notify(act((s) => buyVehicle(s.world, gang.id, vid))!)}
                >
                  Buy to HQ Curb ({money(spec.cost)})
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled={hqCars <= 0}
                  onClick={() => notify(act((s) => sellVehicle(s.world, gang.id, vid))!)}
                >
                  Sell from HQ
                </button>
                {team && (
                  <>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={gang.cash < spec.cost}
                      onClick={() =>
                        notify(act((s) => buyVehicle(s.world, gang.id, vid, team.id))!)
                      }
                    >
                      Buy to {team.name}
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={teamStock <= 0}
                      onClick={() =>
                        notify(act((s) => sellVehicle(s.world, gang.id, vid, team.id))!)
                      }
                    >
                      Sell from {team.name}
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={hqCars <= 0}
                      onClick={() =>
                        notify(act((s) => transferVehicle(s.world, gang.id, vid, team.id, true))!)
                      }
                    >
                      → {team.name}
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={teamStock <= 0}
                      onClick={() =>
                        notify(act((s) => transferVehicle(s.world, gang.id, vid, team.id, false))!)
                      }
                    >
                      → HQ
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
