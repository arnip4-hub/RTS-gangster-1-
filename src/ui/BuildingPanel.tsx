import { useEffect, useState } from 'react';
import { ArtImage } from './ArtImage';
import { BuildingDispatch } from './BuildingDispatch';
import { BuildingOrders } from './BuildingOrders';
import { buildingActions } from './buildingActions';
import {
  dispatchBuildingOrderDirect,
  dispatchCollectUnpaidDirect,
  getProtectionCollectionSummary,
  resolveDirectDispatchTeamId,
} from './directBuildingOrder';
import { prepareBuildingOrder } from './prepareBuildingOrder';
import { act, useGame } from '../app/store';
import {
  assignedGuardsOfBuilding,
  assignGuardToBuilding,
  buyFreightTruck,
  callWildcatStrike,
  issueStreetOrder,
  MAX_BUILDING_GUARDS,
  quoteBuildingSale,
  recallManager,
  repairBuilding,
  sackManager,
  sellBuilding,
  setBossLayLow,
  setBuildingGuardPolicy,
  setFreightPolicy,
  setPay,
  settleWildcatStrike,
  setTrading,
  setUnionEmbargo,
  shutdownBuilding,
  stepBossOutside,
  STRIKE_SETTLEMENT_COST,
  unassignedGuardRoster,
  unassignGuardFromBuilding,
  WILDCAT_STRIKE_COST,
} from '../sim/api';
import { WEAPONS } from '../sim/constants';
import type { WeaponId } from '../sim/types';
import { allocateGangWeapons } from '../sim/weapons';
import { PERSONAL_FIREARMS } from './ArmoryRosterModal';
import { fearOf, hostilityOf } from '../sim/attitudes';
import { summarizeBuildingIntel } from '../sim/buildingIntelSummary';
import { blockDistrictInfo } from '../sim/districts';
import { streetLocation } from '../sim/cityLayout';
import { businessCarryingCost } from '../sim/businessState';
import { goodsDeliverySummary } from '../sim/goodsDelivery';
import { BUILDING_BY_ID } from '../sim/data/buildings';
import { premisesAskingPrice } from '../sim/execution';
import {
  controlledUnionsOf,
  controllingUnionGangId,
  isBuildingOnStrike,
  isEligibleWildcatStrikeTarget,
  isTradeUnion,
  readyUnionForWildcatStrike,
  strikeMinutesRemaining,
  strikeSponsorGangId,
  unionCooldownMinutesRemaining,
  weeklyUnionDuesSkim,
} from '../sim/laborUnions';
import { protectionFee } from '../sim/premises';
import { buildingMapIntel, knownShopkeeper, personMapPosition } from '../sim/mapIntel';
import { personListIds, togglePersonList } from '../sim/personLists';
import { policeFileDisclosed } from './policeCaseView';
import {fireDamageStage} from '../sim/buildingDamage';
import { buildingDoor, buildingName, allBuildings, dist, isBackRoomBuilding, money } from '../sim/world';
import { thumbUrl } from './art';
import { Icon, Kicker, Meter, Modal, Pill, Rivets, Stamp, Stars } from './common';

export function BuildingPanel() {
  const sim = useGame((s) => s.sim)!;
  const id = useGame((s) => s.selectedBuildingId);
  const selectedTeamId = useGame((s) => s.selectedTeamId);
  const selectedPersonIds = useGame((s) => s.selectedPersonIds);
  const selectedPersonId = useGame((s) => s.selectedPersonId);
  const selectBuilding = useGame((s) => s.selectBuilding);
  const notify = useGame((s) => s.notify);
  useGame((s) => s.version);
  const [confirmation,setConfirmation] = useState<{kind:'shutdown'|'sell';id:number;name:string;price?:number}|null>(null);
  const [dispatchOpen,setDispatchOpen] = useState(false);
  const [selectedGuardPick,setSelectedGuardPick] = useState<string>('');
  useEffect(()=>{setConfirmation(null);setDispatchOpen(false);setSelectedGuardPick('');},[sim,id]);

  if (id == null) return null;
  const w = sim.world;
  const gang = sim.playerGang;
  const b = w.buildings[id];
  if (!b) return null;
  const intel = buildingMapIntel(b, gang.id);
  if (!intel.siteKnown) return null;
  const protection = intel.protectionGangId != null ? b.protection : null;

  const t = BUILDING_BY_ID[b.typeId];
  const blk = w.blocks[b.blockId];
  const district = blockDistrictInfo(w, b.blockId);
  const lot = w.lots[b.lotId];
  const knowledge = b.ownerGangId === gang.id ? 4 : (b.knowledge[gang.id] ?? 0);
  const mine = b.ownerGangId === gang.id;
  const manager = b.managerId != null ? w.people[b.managerId] : null;
  const owner = b.ownerPersonId != null ? w.people[b.ownerPersonId] : null;
  const intelSummary = summarizeBuildingIntel(w, b, gang.id);
  const shopkeeper = knownShopkeeper(w, b, gang.id) ??
    (b.protection?.gangId === gang.id && b.ownerGangId == null && owner && owner.status !== 'dead' ? owner : null);
  const shopkeeperPos = shopkeeper ? personMapPosition(w, gang.id, shopkeeper) : null;
  const shopkeeperHostility = shopkeeper ? Math.round(hostilityOf(shopkeeper, gang.id)) : 0;
  const shopkeeperFear = shopkeeper ? Math.round(fearOf(shopkeeper, gang.id)) : 0;
  const refusedExtort = !mine && b.ownerGangId == null && !!b.extortRefusedBy?.includes(gang.id);
  const refusingProtection = !!protection?.refusing || refusedExtort;
  // Who talked to the police is only known once a police file naming them as a witness is disclosed.
  const shopkeeperDisclosedWitness = !!shopkeeper && w.crimes.some(
    (c) =>
      c.gangId === gang.id &&
      c.reported &&
      policeFileDisclosed(w, c, gang.id) &&
      (c.police?.statements ?? []).some((s) => !s.withdrawn && s.witnessId === shopkeeper.id && s.reportedAt != null),
  );
  const watchListed = !!shopkeeper && personListIds(w, gang.id, 'watch').includes(shopkeeper.id);
  const hitListed = !!shopkeeper && personListIds(w, gang.id, 'hit').includes(shopkeeper.id);
  const effectiveSelectedIds = selectedPersonIds.length
    ? selectedPersonIds
    : selectedPersonId != null
      ? [selectedPersonId]
      : [];
  const defaultTeamId = resolveDirectDispatchTeamId(
    w,
    gang.id,
    b.id,
    selectedTeamId,
    effectiveSelectedIds,
    selectedTeamId,
  );
  const protSummary = getProtectionCollectionSummary(w, gang.id, b.id);
  const proprietorActions = shopkeeper
    ? buildingActions(w, gang.id, b.id, defaultTeamId).filter(
        (action) => action.personId === shopkeeper.id || action.type === 'intimidate',
      )
    : [];
  const selectedStreetActors = w.phase === 'week'
    ? [...new Set(selectedPersonIds)].filter((pid) => {
        const p = w.people[pid];
        return !!p && p.gangId === gang.id && p.status === 'active' && (p.role === 'hood' || p.role === 'lieutenant' || p.role === 'boss');
      })
    : [];
  // The seller may remain in the building after a gang buys it. Only the
  // identified current ownership is reported in the public-facing dossier.
  const ownerName = intel.ownerGangId != null
    ? w.gangs[intel.ownerGangId]?.name ?? 'Identified gang'
    : b.ownerGangId == null && owner && knowledge >= 2 ? owner.name
    : b.cls === 'municipal' ? 'City administration'
    : b.cls === 'charity' ? 'Charitable institution'
    : 'Not yet identified';
  const askingPriceVisible = knowledge >= 2 && b.ownerGangId == null &&
    !['municipal', 'charity', 'residential', 'illegal'].includes(b.cls);
  const front = b.frontId != null ? w.buildings[b.frontId] : null;
  const hides = b.hidesId != null ? w.buildings[b.hidesId] : null;
  const backRoom = isBackRoomBuilding(w, b);
  const cls = b.cls[0].toUpperCase() + b.cls.slice(1);
  const fireStage=fireDamageStage(b,w.week);
  const carryingCost=businessCarryingCost(b);
  const deliverySummary=mine?goodsDeliverySummary(w,b):null;
  const onStrike = isBuildingOnStrike(w, b);
  const strikeHoursLeft = onStrike ? Math.max(1, Math.ceil(strikeMinutesRemaining(w, b) / 60)) : 0;
  const strikeSponsorId = onStrike ? strikeSponsorGangId(w, b) : null;
  const isUnionHall = isTradeUnion(b);
  const unionControllerId = isUnionHall ? controllingUnionGangId(w, b) : null;
  const playerControlsThisUnion = isUnionHall && unionControllerId === gang.id;
  const playerControlledUnions = controlledUnionsOf(w, gang.id);
  const readyPlayerUnion = readyUnionForWildcatStrike(w, gang.id);
  const canCallStrikeHere = !onStrike && isEligibleWildcatStrikeTarget(w, gang.id, b) && playerControlledUnions.length > 0;
  const unionCooldownHours = isUnionHall ? Math.ceil(unionCooldownMinutesRemaining(w, b) / 60) : 0;
  const minPlayerUnionCooldownHours =
    playerControlledUnions.length > 0 && !readyPlayerUnion
      ? Math.max(1, Math.ceil(Math.min(...playerControlledUnions.map((u) => unionCooldownMinutesRemaining(w, u))) / 60))
      : 0;
  const offerSale=()=>{
    const offer=quoteBuildingSale(w,gang.id,b.id);
    if(!offer.ok){notify(offer);return;}
    setConfirmation({kind:'sell',id:b.id,name:buildingName(w,b.id),price:offer.value});
  };
  const accept=()=>{
    if(!confirmation||confirmation.id!==id)return;
    const result=act(s=>confirmation.kind==='sell'
      ?sellBuilding(s.world,gang.id,confirmation.id,confirmation.price)
      :shutdownBuilding(s.world,gang.id,confirmation.id));
    if(result==null)return;
    setConfirmation(null);notify(result);
  };

  return (
    <>
    <div className="brass info-panel">
      <div className="paper">
        <Rivets />
        {refusingProtection && <Stamp kind="refused" />}
        <div className="head">
          <ArtImage className="facade" src={thumbUrl(b.cls, b.state)} alt="" draggable={false} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <Kicker>
              {cls} · block {blk.gx},{blk.gy} · {backRoom ? 'back room' : `lot ${lot.index === 4 ? 'centre' : lot.index}`}
            </Kicker>
            <h4>{t?.name ?? 'Empty land'}</h4>
            <div className="tiny">{streetLocation(w, buildingDoor(w, b))}</div>
            <div className="tiny"><strong>{district.name}</strong> · {district.hint}</div>
            <div className="sub">
              {fireStage==='scorched'?'Fire damaged':fireStage==='repairing'?'Under repair':fireStage==='awaiting-repair'?'Awaiting repairs':b.fbiClosedWeek!=null&&b.state==='ceased'?'Closed by FBI':b.state[0].toUpperCase() + b.state.slice(1)}
              {b.state === 'damaged' && b.repairCompleteWeek==null && ` · repairs ${money(b.repairCost)}`} · land value {blk.landValue}
              {intel.isHQ && ' · headquarters'}
            </div>
            {onStrike && (
              <div className="row wrap" style={{ gap: 6, marginTop: 5, alignItems: 'center' }}>
                <Pill kind="bad">ON WILDCAT STRIKE ({strikeHoursLeft}h left)</Pill>
                <span className="tiny">
                  Picket line outside · production, shipments &amp; takings halted
                </span>
              </div>
            )}
            {intelSummary.hours && (
              <div className="row wrap" style={{ gap: 6, marginTop: 5, alignItems: 'center' }}>
                <Pill kind={intelSummary.hours.isOpenNow ? 'good' : 'bad'}>
                  {intelSummary.hours.badgeLabel}
                </Pill>
                <span className="tiny">
                  {intelSummary.hours.isOpenNow
                    ? intelSummary.hours.scheduleLabel
                    : `${intelSummary.hours.opensAtLabel} · ${intelSummary.hours.scheduleLabel}`}
                  {intelSummary.hours.proprietorArrivingSoon ? ' · Proprietor arriving soon' : ''}
                </span>
              </div>
            )}
          </div>
          <button className="close" onClick={() => selectBuilding(null)} aria-label="Close">
            ×
          </button>
        </div>
        {w.phase === 'week' && <div className="building-dispatch-launch">
          <button type="button" className="btn sm" aria-expanded={dispatchOpen}
            onClick={() => setDispatchOpen(!dispatchOpen)}>
            {dispatchOpen ? 'Hide direct orders' : 'Send hoods / crew here'}
          </button>
          {mine && b.state !== 'destroyed' && b.cls !== 'empty' && b.state !== 'empty' && b.fbiClosedWeek == null && (() => {
            const boss = w.people[gang.bossId];
            if (!boss || boss.status !== 'active') return null;
            const hidingHere = boss.buildingId === b.id && (boss.layingLow || boss.streetOrder?.type === 'hideOut');
            const backRoom = hides && hides.ownerGangId === gang.id && hides.state !== 'destroyed' && hides.cls !== 'empty' && hides.fbiClosedWeek == null ? hides : null;
            return <>
              {hidingHere ? <>
                <Pill kind="good">♛ Boss laying low here</Pill>
                <button type="button" className="btn sm brass" onClick={() => notify(act((s) => stepBossOutside(s.world, gang.id))!)}>
                  Step Boss Outside
                </button>
                <button type="button" className="btn sm" onClick={() => notify(act((s) => setBossLayLow(s.world, gang.id, false))!)}>
                  Stop Hiding
                </button>
              </> : <button
                type="button"
                className="btn sm brass"
                title={`Send ${boss.name} (and any active bodyguards) to hide out inside ${buildingName(w, b.id)}`}
                onClick={() => {
                  const res = act((s) => setBossLayLow(s.world, gang.id, true, b.id));
                  if (res) {
                    notify(res);
                    if (res.ok) useGame.getState().selectPeopleForBuilding([boss.id]);
                  }
                }}
              >
                ♛ Hide Boss Here
              </button>}
              {backRoom && !(boss.buildingId === backRoom.id && boss.layingLow) && (
                <button
                  type="button"
                  className="btn sm brass"
                  title={`Slip ${boss.name} into the secret back-room (${buildingName(w, backRoom.id)}) for maximum concealment`}
                  onClick={() => {
                    const res = act((s) => setBossLayLow(s.world, gang.id, true, backRoom.id));
                    if (res) {
                      notify(res);
                      if (res.ok) useGame.getState().selectPeopleForBuilding([boss.id]);
                    }
                  }}
                >
                  ♛ Hide in Back Room
                </button>
              )}
            </>;
          })()}
          <small>Move, guard, patrol or hide out</small>
        </div>}
        <div className="body">
          <section className="building-dossier" aria-label="Property details">
            <div className="building-section-heading"><b>Property dossier</b><small>Site #{b.id}</small></div>
            <div className="kv"><span>Property</span><b>{buildingName(w, b.id)}</b></div>
            <div className="kv"><span>Type</span><b>{t?.name ?? cls}</b></div>
            <div className="kv"><span>District</span><b>{blk.district} · block {blk.gx},{blk.gy}</b></div>
            <div className="kv"><span>Owner</span><b>{ownerName}</b></div>
            {mine && owner && <div className="kv"><span>Former proprietor</span><b>{owner.name}</b></div>}
            <div className="kv"><span>Status</span><b>{b.state === 'damaged' ? 'Damaged' : b.state === 'ceased' ? 'Not trading' : b.state === 'destroyed' ? 'Destroyed' : b.state === 'empty' ? 'Vacant' : 'Trading'}</b></div>
            {onStrike && (
              <div className="row wrap" style={{ gap: 6, marginTop: 5, alignItems: 'center' }}>
                <Pill kind="bad">ON WILDCAT STRIKE ({strikeHoursLeft}h left)</Pill>
                <span className="tiny">
                  Picket line outside · production, shipments &amp; takings halted
                </span>
              </div>
            )}
            {intelSummary.hours && (
              <div className="kv">
                <span>Business hours</span>
                <b>
                  {intelSummary.hours.badgeLabel}
                  {intelSummary.hours.opensAtLabel ? ` · ${intelSummary.hours.opensAtLabel}` : ` · ${intelSummary.hours.scheduleLabel}`}
                </b>
              </div>
            )}
            <div className="kv"><span>Land value</span><b>{blk.landValue} / 100 · squalor {blk.squalor}</b></div>
            {intelSummary.racketFit && (
              <div className="note" style={{ marginTop: 4 }}>
                <div><b>{intelSummary.racketFit.headline}</b></div>
                {intelSummary.racketFit.secondaryLine && (
                  <div className="tiny muted" style={{ marginTop: 2 }}>{intelSummary.racketFit.secondaryLine}</div>
                )}
                {intelSummary.racketFit.managerTip && (
                  <div className="tiny muted" style={{ marginTop: 2 }}>{intelSummary.racketFit.managerTip}</div>
                )}
              </div>
            )}
            {mine && b.acquisitionCost != null && <div className="kv"><span>Acquisition cost</span><b>{money(b.acquisitionCost)}</b></div>}
            {askingPriceVisible && <div className="kv"><span>Asking price</span><b>about {money(premisesAskingPrice(w, b))}</b></div>}
            {intelSummary.unknownProprietorNote
              ? <div className="note">{intelSummary.unknownProprietorNote}</div>
              : !mine && ownerName === 'Not yet identified' && <div className="note">The proprietor has not been identified. Investigate the site to learn more.</div>}
          </section>
          {shopkeeper && (
            <section className="building-dossier" aria-label="Proprietor details" style={{ marginTop: 8 }}>
              <div className="building-section-heading">
                <b>Proprietor dossier</b>
                <small>{shopkeeper.buildingId === b.id ? 'At the premises' : shopkeeper.status === 'active' ? 'Out in the city' : shopkeeper.status}</small>
              </div>
              <div className="kv"><span>Proprietor</span><b>{shopkeeper.name}</b></div>
              <div className="kv">
                <span>Attitude to gang</span>
                <b>Hostility {shopkeeperHostility} · Fear {shopkeeperFear}</b>
              </div>
              {intelSummary.proprietor && (
                <div style={{ marginTop: 6, marginBottom: 4 }}>
                  <div className="row between wrap tiny" style={{ gap: 6, marginBottom: 3 }}>
                    <span>
                      Fear: <b>{intelSummary.proprietor.fearTier}</b> ({intelSummary.proprietor.fearPct}%)
                    </span>
                    <Pill
                      kind={
                        intelSummary.proprietor.complianceOutlook === 'High compliance'
                          ? 'good'
                          : intelSummary.proprietor.complianceOutlook === 'Stubborn / Hostile'
                            ? 'bad'
                            : 'warn'
                      }
                    >
                      {intelSummary.proprietor.complianceOutlook}
                    </Pill>
                  </div>
                  <Meter value={intelSummary.proprietor.fearPct} />
                  <div className="row between wrap tiny" style={{ gap: 6, margin: '7px 0 3px' }}>
                    <span>Squeal Risk</span>
                    <Pill
                      kind={
                        intelSummary.proprietor.squealRiskTier === 'Low'
                          ? 'good'
                          : intelSummary.proprietor.squealRiskTier === 'High'
                            ? 'bad'
                            : 'warn'
                      }
                    >
                      {intelSummary.proprietor.squealRiskTier} · ~{intelSummary.proprietor.refusalSquealPct}%
                    </Pill>
                  </div>
                  <Meter value={intelSummary.proprietor.squealGaugePct} />
                  <div className="muted tiny" style={{ marginTop: 3 }}>
                    {intelSummary.proprietor.squealGuidance}
                  </div>
                </div>
              )}
              {(refusingProtection || shopkeeperDisclosedWitness) && (
                <div className="row wrap" style={{ gap: 4, margin: '4px 0' }}>
                  {refusingProtection && <Pill kind="warn">{refusedExtort ? 'Refused protection demand' : 'Refusing protection'}</Pill>}
                  {shopkeeperDisclosedWitness && <Pill kind="bad">Confirmed police witness</Pill>}
                </div>
              )}
              <div className="row wrap" style={{ gap: 4, marginTop: 6 }}>
                <button
                  type="button"
                  className="btn sm"
                  title={`Open live window and locate ${shopkeeper.name}`}
                  onClick={() => {
                    const state = useGame.getState();
                    state.tagPerson(shopkeeper.id);
                    if (shopkeeperPos) state.requestCamera(shopkeeperPos);
                  }}
                >
                  Inspect owner
                </button>
                <button
                  type="button"
                  className={`btn sm${watchListed ? ' on' : ''}`}
                  aria-pressed={watchListed}
                  onClick={() => notify(act((s) => togglePersonList(s.world, gang.id, shopkeeper.id, 'watch'))!)}
                >
                  {watchListed ? 'Watching' : 'Watch list'}
                </button>
                <button
                  type="button"
                  className={`btn sm${hitListed ? ' danger' : ''}`}
                  aria-pressed={hitListed}
                  onClick={() => notify(act((s) => togglePersonList(s.world, gang.id, shopkeeper.id, 'hit'))!)}
                >
                  {hitListed ? 'On Hit list' : 'Hit list'}
                </button>
              </div>
              {proprietorActions.length > 0 && (
                <div className="row wrap" style={{ gap: 4, marginTop: 6 }}>
                  {proprietorActions.map((action) => (
                    <button
                      key={`prop:${action.type}:${action.personId ?? ''}`}
                      type="button"
                      className={`btn sm${action.group === 'crime' ? ' danger' : ''}`}
                      disabled={defaultTeamId == null}
                      onClick={() =>
                        w.phase === 'week' && !useGame.getState().organizerOpen
                          ? dispatchBuildingOrderDirect(b.id, defaultTeamId, action)
                          : prepareBuildingOrder(b.id, defaultTeamId, action)
                      }
                    >
                      <Icon name={`orders/${action.type}`} size={14} /> {action.label}
                    </button>
                  ))}
                </div>
              )}
              {selectedStreetActors.length > 0 && ['active', 'beaten'].includes(shopkeeper.status) && (
                <div className="row wrap" style={{ gap: 4, marginTop: 6 }}>
                  <span className="tiny muted" style={{ width: '100%' }}>
                    Selected street hoods ({selectedStreetActors.length}):
                  </span>
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => notify(act((s) => issueStreetOrder(s.world, gang.id, selectedStreetActors, 'tail', shopkeeper.id, null))!)}
                  >
                    Tail now
                  </button>
                  <button
                    type="button"
                    className="btn sm danger"
                    onClick={() => notify(act((s) => issueStreetOrder(s.world, gang.id, selectedStreetActors, 'assault', shopkeeper.id, null))!)}
                  >
                    Assault now
                  </button>
                  <button
                    type="button"
                    className="btn sm danger"
                    onClick={() => notify(act((s) => issueStreetOrder(s.world, gang.id, selectedStreetActors, 'kill', shopkeeper.id, null))!)}
                  >
                    Kill now
                  </button>
                </div>
              )}
            </section>
          )}
          {onStrike && (
            <section className="building-dossier" aria-label="Wildcat strike status" style={{ marginTop: 8 }}>
              <div className="building-section-heading">
                <b>Wildcat strike picket line</b>
                <small>{strikeHoursLeft}h remaining</small>
              </div>
              <div className="note" style={{ color: 'var(--red)', marginBottom: 6 }}>
                <b>ON WILDCAT STRIKE ({strikeHoursLeft}h left)</b>
                {strikeSponsorId != null && (strikeSponsorId === gang.id || knowledge >= 2) && w.gangs[strikeSponsorId]
                  ? ` — called by ${w.gangs[strikeSponsorId].name}'s union delegates.`
                  : ' — union pickets are blocking the gates.'}{' '}
                All profits, daily goods production, and freight dispatches are frozen until the walkout ends.
              </div>
              <div className="row wrap" style={{ gap: 6 }}>
                {(mine || b.protection?.gangId === gang.id) && (
                  <button
                    type="button"
                    className="btn sm brass"
                    disabled={gang.cash < STRIKE_SETTLEMENT_COST}
                    title={`Pay $${STRIKE_SETTLEMENT_COST} to union delegates to end the walkout immediately`}
                    onClick={() => notify(act((s) => settleWildcatStrike(s.world, gang.id, b.id))!)}
                  >
                    Pay Union Settlement ({money(STRIKE_SETTLEMENT_COST)})
                  </button>
                )}
              </div>
              <div className="tiny muted" style={{ marginTop: 5 }}>
                Counterplay: pay the {money(STRIKE_SETTLEMENT_COST)} settlement, or send a crew with <b>Break picket line (Intimidate)</b> / <b>Smash up</b> (or <b>Assault</b> picket walkers on the street) to scatter the strikers by force.
              </div>
            </section>
          )}
          {canCallStrikeHere && (
            <section className="building-dossier" aria-label="Union strike action" style={{ marginTop: 8 }}>
              <div className="building-section-heading">
                <b>Union labor leverage</b>
                <small>{readyPlayerUnion ? 'Delegate ready' : `Cooldown ${minPlayerUnionCooldownHours}h`}</small>
              </div>
              <div className="row wrap" style={{ gap: 6, alignItems: 'center' }}>
                <button
                  type="button"
                  className="btn sm danger"
                  disabled={!readyPlayerUnion || gang.cash < WILDCAT_STRIKE_COST}
                  title={
                    !readyPlayerUnion
                      ? `All controlled Trade Union halls are on strike cooldown (${minPlayerUnionCooldownHours}h left)`
                      : gang.cash < WILDCAT_STRIKE_COST
                        ? `Requires ${money(WILDCAT_STRIKE_COST)} strike fund`
                        : 'Pull the workforce out for 48 hours — zero police heat, halts all profit, production & freight trucks'
                  }
                  onClick={() => notify(act((s) => callWildcatStrike(s.world, gang.id, b.id))!)}
                >
                  Call Wildcat Strike ({money(WILDCAT_STRIKE_COST)} · 48h)
                </button>
                <span className="tiny muted">
                  {readyPlayerUnion
                    ? 'Freezes plant profits, contraband batches & freight trucks for 48h with zero police heat.'
                    : `Union hall strike cooldown: ${minPlayerUnionCooldownHours}h remaining.`}
                </span>
              </div>
            </section>
          )}
          {isUnionHall && (
            <section className="building-dossier" aria-label="Trade Union Labor Hall" style={{ marginTop: 8 }}>
              <div className="building-section-heading">
                <b>Trade Union Labor Hall</b>
                <small>{playerControlsThisUnion ? 'Under your control' : unionCooldownHours > 0 ? `Cooldown ${unionCooldownHours}h` : 'Labor Local'}</small>
              </div>
              <div className="kv">
                <span>Union Boss</span>
                <b>{shopkeeper ? shopkeeper.name : knowledge >= 2 && owner && owner.status !== 'dead' ? owner.name : 'Unidentified (investigate hall)'}</b>
              </div>
              <div className="kv">
                <span>Controlling syndicate</span>
                <b>
                  {playerControlsThisUnion
                    ? `${gang.name} (you)`
                    : unionControllerId != null && (knowledge >= 2 || intel.ownerGangId != null || intel.protectionGangId != null)
                      ? `Controlled by ${w.gangs[unionControllerId]?.name ?? 'rival syndicate'}`
                      : knowledge >= 2
                        ? 'Independent Labor Hall'
                        : 'Unknown affiliation'}
                </b>
              </div>
              <div className="kv">
                <span>Welfare fund skim</span>
                <b>{money(weeklyUnionDuesSkim(w, b))}/wk illegal dues</b>
              </div>
              <div className="kv">
                <span>Syndicate perks</span>
                <b>+18% industrial extortion · +30% Teamsters · veteran dock/union recruits</b>
              </div>
              <div className="kv">
                <span>Wildcat strike call</span>
                <b>{unionCooldownHours > 0 ? `Cooling down (${unionCooldownHours}h left)` : `Ready (${money(WILDCAT_STRIKE_COST)} · 48h walkout)`}</b>
              </div>
              {playerControlsThisUnion ? (
                <>
                  <div style={{ marginTop: 8 }}>
                    <div className="row between wrap tiny" style={{ gap: 6, marginBottom: 4 }}>
                      <b>Waterfront &amp; Rail Export Embargo (35% pier tariff)</b>
                      <span>
                        {b.embargoGangId != null && w.gangs[b.embargoGangId]
                          ? `Embargoing ${w.gangs[b.embargoGangId].name}`
                          : 'No embargo active'}
                      </span>
                    </div>
                    <div className="row wrap" style={{ gap: 5 }}>
                      {Object.values(w.gangs)
                        .filter((g) => g.id !== gang.id && !g.eliminated)
                        .map((rival) => (
                          <button
                            key={rival.id}
                            type="button"
                            className={`btn sm${b.embargoGangId === rival.id ? ' brass' : ''}`}
                            onClick={() =>
                              notify(act((s) => setUnionEmbargo(s.world, gang.id, b.id, rival.id))!)
                            }
                          >
                            Embargo {rival.name}
                          </button>
                        ))}
                      {b.embargoGangId != null && (
                        <button
                          type="button"
                          className="btn sm"
                          onClick={() => notify(act((s) => setUnionEmbargo(s.world, gang.id, b.id, null))!)}
                        >
                          Clear Embargo
                        </button>
                      )}
                    </div>
                  </div>
                  {(() => {
                    const knownTargets = allBuildings(w)
                      .filter(
                        (cand) =>
                          (cand.knowledge[gang.id] ?? 0) >= 2 &&
                          isEligibleWildcatStrikeTarget(w, gang.id, cand) &&
                          cand.cls !== 'illegal',
                      )
                      .sort((a, c) => Number(c.ownerGangId != null) - Number(a.ownerGangId != null) || a.id - c.id)
                      .slice(0, 5);
                    if (!knownTargets.length) return null;
                    return (
                      <div style={{ marginTop: 8 }}>
                        <div className="tiny" style={{ marginBottom: 4 }}>
                          <b>Call 48h Wildcat Strike ({money(WILDCAT_STRIKE_COST)}) on scouted plant:</b>
                        </div>
                        <div className="row wrap" style={{ gap: 5 }}>
                          {knownTargets.map((cand) => (
                            <button
                              key={cand.id}
                              type="button"
                              className="btn sm danger"
                              disabled={unionCooldownHours > 0 || gang.cash < WILDCAT_STRIKE_COST}
                              onClick={() => notify(act((s) => callWildcatStrike(s.world, gang.id, cand.id))!)}
                            >
                              Strike {buildingName(w, cand.id)}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })()}
                </>
              ) : (
                <div className="note" style={{ marginTop: 6 }}>
                  Control this Labor Hall by <b>Extorting</b>, <b>Bribing</b>, or <b>Buying out</b> the Union Boss to skim weekly welfare dues, embargo rival dock/rail shipments (35% tariff), and call 48-hour Wildcat Strikes. Assassinating a rival-backed Union Boss seats a fresh independent leader.
                </div>
              )}
            </section>
          )}
          <BuildingOrders key={id} buildingId={id} />
          {mine && b.fbiClosedWeek!=null && <div className="note">The FBI seized the stock and closed this operation. Shut it down before opening a new business.</div>}
          {mine && b.fbiRaidWeek!=null && <div className="note">The FBI found this operation. A raid is expected from week {b.fbiRaidWeek}; ceasing trade does not erase the discovery.</div>}
          {mine && b.resumeTradingWeek!=null && <div className="note">Trading resumes in week {b.resumeTradingWeek}. There will be no income this week.</div>}
          {mine && b.state==='ceased' && carryingCost>0 && <div className="note">Site costs continue at {money(carryingCost)} a week while ceased, plus the manager's wages.</div>}
          {b.repairCompleteWeek!=null&&<div className="note">Closed for fire repairs. Repairs finish in week {b.repairCompleteWeek}.</div>}
          {protection && (
            <>
              <div className="kv">
                <span>Protection</span>
                <b>
                  {money(protection.weekly)}/wk to {w.gangs[protection.gangId]?.name}
                  {protection.refusing && ' — refusing'}
                </b>
              </div>
              {protSummary.selected && (
                <div className="row wrap" style={{ gap: 6, margin: '5px 0 4px', alignItems: 'center' }}>
                  {protSummary.selected.status === 'paid' ? (
                    <Pill kind="good">Paid this week ✓</Pill>
                  ) : protSummary.selected.status === 'enRoute' ? (
                    <Pill kind="warn">
                      Collection en route ({protSummary.selected.enRouteTeamName ?? 'Crew'})
                    </Pill>
                  ) : protSummary.selected.status === 'refusing' ? (
                    <Pill kind="bad">Refusing payment</Pill>
                  ) : protSummary.selected.uncollectedWeeks >= 2 ? (
                    <Pill kind="bad">
                      {protSummary.selected.uncollectedWeeks} weeks uncollected — risks lapsing at 3 weeks
                    </Pill>
                  ) : protSummary.selected.uncollectedWeeks === 1 ? (
                    <Pill kind="warn">
                      Due this week (${protSummary.selected.weekly}) · 1 week uncollected
                    </Pill>
                  ) : (
                    <Pill kind="warn">Due this week (${protSummary.selected.weekly})</Pill>
                  )}
                  {w.phase === 'week' && protSummary.uncoveredUnpaidIds.length >= 2 && (
                    <button
                      type="button"
                      className="btn sm brass"
                      disabled={defaultTeamId == null}
                      title={`Send a crew to collect all ${protSummary.uncoveredUnpaidIds.length} unpaid protected shops ($${protSummary.uncoveredTotalDue})`}
                      onClick={() => dispatchCollectUnpaidDirect('all', null, defaultTeamId)}
                    >
                      Collect All Unpaid ({protSummary.uncoveredUnpaidIds.length} · ${protSummary.uncoveredTotalDue})
                    </button>
                  )}
                </div>
              )}
            </>
          )}
          {knowledge >= 3 && !mine && t && (
            <div className="kv">
              <span>Trade</span>
              <b>{money(t.profit)}/wk typical</b>
            </div>
          )}

          {b.state === 'destroyed' && (
            <div className="note">Rubble. Nobody can build here until it is cleared — and a ruined block drags the whole neighbourhood down.</div>
          )}
          {b.state === 'damaged' && !mine && b.ownerGangId == null && (
            <div className="note">Distressed sale: the asking price is reduced, but you will still need to pay {money(b.repairCost)} to repair the property after buying it.</div>
          )}
          {knowledge < 2 && !mine && b.cls !== 'residential' && <div className="note">You know little of this place. Extort it, or send a hood to explore.</div>}
          {b.cls === 'residential' && <div className="note">Plain houses: nobody here to extort, and nothing for sale.</div>}
          {b.cls !== 'illegal' && b.cls !== 'empty' && b.cls !== 'municipal' && b.cls !== 'residential' && !protection && !mine && (
            <div className="note">Would pay roughly {money(protectionFee(b))} a week under your protection.</div>
          )}

          {/* ------------------------------------------------ owned */}
          {mine && (
            <>
              {b.state !== 'destroyed' && b.cls !== 'empty' && b.fbiClosedWeek == null && (() => {
                const stationedGuards = assignedGuardsOfBuilding(w, b.id);
                const freeGuards = unassignedGuardRoster(w, gang.id);
                const loadout = allocateGangWeapons(w, gang.id);
                const door = buildingDoor(w, b);
                const chosenGuardId =
                  selectedGuardPick && freeGuards.some((g) => String(g.id) === selectedGuardPick)
                    ? selectedGuardPick
                    : freeGuards[0]
                      ? String(freeGuards[0].id)
                      : '';
                return (
                  <section className="building-dossier" aria-label="Premise Guards" style={{ marginTop: 8, marginBottom: 8 }}>
                    <div className="building-section-heading">
                      <b>Premise Guards ({stationedGuards.length}/{MAX_BUILDING_GUARDS})</b>
                      <small>No crew slot required</small>
                    </div>
                    {stationedGuards.length === 0 ? (
                      <div className="tiny muted" style={{ marginBottom: 6 }}>
                        No dedicated guards stationed here. Assign sentries from your Building Guard Roster to defend against raids, arson, bombings, and drive-bys.
                      </div>
                    ) : (
                      <div style={{ marginBottom: 6 }}>
                        {stationedGuards.map((g) => {
                          const gun = loadout.get(g.id);
                          const onPost = dist(g.pos, door) <= 7.5;
                          return (
                            <div
                              key={g.id}
                              className="row between wrap"
                              style={{ gap: 6, padding: '3px 0', borderBottom: '1px dotted var(--dots)', alignItems: 'center' }}
                            >
                              <span className="tiny">
                                <b>{g.name}</b> · {gun ? WEAPONS[gun].name : 'Unarmed'} ·{' '}
                                <span className="muted">{onPost ? 'On post' : 'Walking to post'}</span>
                              </span>
                              <button
                                type="button"
                                className="btn sm"
                                onClick={() =>
                                  notify(act((s) => unassignGuardFromBuilding(s.world, gang.id, b.id, g.id))!)
                                }
                              >
                                Remove
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <div className="row wrap" style={{ gap: 6, alignItems: 'center', marginBottom: 6 }}>
                      {stationedGuards.length < MAX_BUILDING_GUARDS && freeGuards.length > 0 && (
                        <>
                          <select
                            aria-label="Choose unassigned guard"
                            className="text-input"
                            style={{ padding: '1px 5px', height: 24, fontSize: 11, flex: 1, minWidth: 120 }}
                            value={chosenGuardId}
                            onChange={(e) => setSelectedGuardPick(e.target.value)}
                          >
                            {freeGuards.map((fg) => (
                              <option key={fg.id} value={String(fg.id)}>
                                {fg.name} (Guns {fg.skills.firearms.toFixed(1)}★ · {money(fg.pay)}/wk)
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="btn sm brass"
                            onClick={() =>
                              notify(
                                act((s) =>
                                  assignGuardToBuilding(
                                    s.world,
                                    gang.id,
                                    b.id,
                                    chosenGuardId ? Number(chosenGuardId) : undefined,
                                  ),
                                )!,
                              )
                            }
                          >
                            + Assign Guard
                          </button>
                        </>
                      )}
                      {freeGuards.length === 0 && stationedGuards.length < MAX_BUILDING_GUARDS ? (
                        <button
                          type="button"
                          className="btn sm"
                          title={`Open HQ Recruits / Guard Roster for ${buildingName(w, b.id)}`}
                          onClick={() =>
                            useGame.getState().openArmoryRoster(
                              gang.recruitIds.length > 0 ? 'recruits' : 'guards',
                              { buildingId: b.id },
                            )
                          }
                        >
                          Open Recruits / Guard Roster
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn sm"
                          title={`Open HQ Guard Roster with ${buildingName(w, b.id)} preselected`}
                          onClick={() =>
                            useGame.getState().openArmoryRoster('guards', { buildingId: b.id })
                          }
                        >
                          Guard Roster…
                        </button>
                      )}
                    </div>
                    <div className="row between wrap" style={{ gap: 6, alignItems: 'center' }}>
                      <label className="row tiny" style={{ gap: 5, alignItems: 'center' }}>
                        <span>Guard Weapons:</span>
                        <select
                          aria-label="Building guard weapon policy"
                          className="text-input"
                          style={{ padding: '1px 5px', height: 23, fontSize: 11 }}
                          value={b.guardWeaponPolicy ?? 'auto'}
                          onChange={(e) => {
                            const val = e.target.value as WeaponId | 'auto' | 'unarmed';
                            notify(act((s) => setBuildingGuardPolicy(s.world, gang.id, b.id, { weaponPolicy: val }))!);
                          }}
                        >
                          <option value="auto">Auto (Best in HQ Vault)</option>
                          <option value="unarmed">Unarmed</option>
                          {PERSONAL_FIREARMS.map((wid) => (
                            <option key={wid} value={wid}>
                              {WEAPONS[wid].name} ({gang.weapons[wid] ?? 0} in HQ)
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="row tiny" style={{ gap: 5, alignItems: 'center', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={!!b.autoReplaceGuards}
                          onChange={(e) =>
                            notify(
                              act((s) =>
                                setBuildingGuardPolicy(s.world, gang.id, b.id, { autoReplace: e.target.checked }),
                              )!,
                            )
                          }
                        />
                        <span>Auto-replace fallen guards</span>
                      </label>
                    </div>
                  </section>
                );
              })()}
              <div className="kv">
                <span>Last week</span>
                <b style={{ color: b.lastProfit >= 0 ? 'var(--green)' : 'var(--red)' }}>{money(b.lastProfit)}</b>
              </div>
              {manager && (
                <>
                  <div className="kv">
                    <span>Manager</span>
                    <b>{manager.name}</b>
                  </div>
                  <div className="kv">
                    <span>
                      {b.typeId === 'loanShark'
                        ? 'Ability (Intimidation + Business)'
                        : b.typeId === 'numbersRacket'
                          ? 'Ability (Organization + Business)'
                          : 'Ability'}
                    </span>
                    <b>
                      <Stars
                        value={
                          b.typeId === 'loanShark'
                            ? (manager.skills.intimidation * 0.13 + manager.skills.business * 0.10) / 0.23
                            : b.typeId === 'numbersRacket'
                              ? (manager.skills.organization * 0.13 + manager.skills.business * 0.10) / 0.23
                              : (manager.skills.business + manager.skills.organization) / 2
                        }
                      />
                    </b>
                  </div>
                  <div className="kv">
                    <span>Pay</span>
                    <b>
                      {money(manager.pay)} / wants {money(manager.payDemand)}
                    </b>
                  </div>
                  {mine && (
                    <div className="row" style={{ gap: 6, margin: '4px 0 6px', flexWrap: 'wrap' }}>
                      {manager.pay < manager.payDemand && (
                        <button className="btn sm" title="Pay him what he asks" onClick={() => notify(act((s) => setPay(s.world, manager.id, manager.payDemand))!)}>
                          Pay his demand
                        </button>
                      )}
                      <button className="btn sm" title="Back to the pool; this week's takings go with him" onClick={() => notify(act((s) => recallManager(s.world, gang.id, b.id))!)}>
                        Return to base
                      </button>
                      <button className="btn sm danger" title="Out on the street, and no friend of yours" onClick={() => notify(act((s) => sackManager(s.world, gang.id, b.id))!)}>
                        Sack
                      </button>
                    </div>
                  )}
                </>
              )}
              {!manager && b.cls !== 'empty' && b.fbiClosedWeek == null && (
                <div className="note" style={{ color: 'var(--red)' }}>
                  Nobody is running this place. Give a crew the Run Business order.
                </div>
              )}
              {front && (
                <div className="kv">
                  <span>Fronted by</span>
                  <button type="button" className="btn sm" onClick={() => selectBuilding(front.id)}>
                    {buildingName(w, front.id)} →
                  </button>
                </div>
              )}
              {hides && (
                <div className="kv">
                  <span>Hidden operation</span>
                  <button type="button" className="btn sm brass" onClick={() => selectBuilding(hides.id)}>
                    {buildingName(w, hides.id)} ({Math.round(hides.cover * 100)}%) →
                  </button>
                </div>
              )}
              {b.cls === 'illegal' && (
                <div className="kv">
                  <span>Cover</span>
                  <b>
                    {Math.round(b.cover * 100)}%{b.discovered && ' — DISCOVERED'}
                  </b>
                </div>
              )}
              {(b.stock.liquor > 0 || b.stock.stolen > 0 || b.stock.counterfeit > 0) && (
                <div className="kv">
                  <span>Stock</span>
                  <b>
                    {b.stock.liquor > 0 && (
                      <>
                        <Icon name="goods/liquor" size={13} /> {b.stock.liquor} liquor{' '}
                      </>
                    )}
                    {b.stock.stolen > 0 && (
                      <>
                        <Icon name="goods/stolen" size={13} /> {b.stock.stolen} goods{' '}
                      </>
                    )}
                    {b.stock.counterfeit > 0 && (
                      <>
                        <Icon name="goods/counterfeit" size={13} /> {b.stock.counterfeit} queer
                      </>
                    )}
                  </b>
                </div>
              )}

              {(b.typeId==='warehouse' || b.typeId==='haulageCompany') && <div className="kv"><span>Storage capacity</span><b>300 liquor / stolen cases combined · 15 counterfeit</b></div>}
              {b.typeId==='iceHouse' && <div className="kv"><span>Storage capacity</span><b>450 liquor cases</b></div>}
              {['jazzClub', 'movieTheater', 'theater', 'bookmaker', 'whorehouse', 'casino'].includes(b.typeId) &&
                <div className="kv"><span>Visitors this week</span><b>{b.leisureVisits ?? 0}</b></div>}
              {deliverySummary && <div className="note">{deliverySummary}</div>}
              {['haulageCompany', 'iceHouse', 'warehouse', 'slaughterhouse'].includes(b.typeId) && <>
                <div className="kv"><span>Legal cargo</span><b>{b.legalStock?.meat ?? 0} meat · {b.legalStock?.ice ?? 0} ice</b></div>
                <div className="kv"><span>Shipping</span><b>{1 + (b.freightTrucks ?? 0)} service truck(s)</b></div>
                <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                  {(['fast','cheap','quiet'] as const).map(policy => <button key={policy} className={`btn sm${(b.freightPolicy ?? 'fast') === policy ? ' brass' : ''}`}
                    title={policy === 'fast' ? 'Dispatch immediately; more exposure.' : policy === 'cheap' ? 'Wait for fuller loads and hourly dispatch.' : 'Dispatch after dark; less exposure.'}
                    onClick={() => notify(act(s => setFreightPolicy(s.world,gang.id,b.id,policy))!)}>{policy}</button>)}
                  {b.typeId !== 'slaughterhouse' && <button className="btn sm" disabled={(b.freightTrucks ?? 0) >= 4}
                    onClick={() => notify(act(s => buyFreightTruck(s.world,gang.id,b.id))!)}>Buy truck · $3,000 (+$150/wk)</button>}
                </div>
              </>}
              {t?.produces && b.state==='trading' && b.stock[t.produces.kind]>=(t.produces.kind==='counterfeit'?15:300) && <div className="note">Production is waiting for storage space.</div>}
              <div className="row wrap" style={{ gap: 6, marginTop: 10 }}>
                {b.state === 'trading' && b.fbiClosedWeek == null && (
                  <button className="btn sm" title={`No income for the entire week. Site costs ${money(carryingCost)}/week plus wages still apply.`} onClick={() => notify(act((s) => setTrading(s.world, gang.id, b.id, false))!)}>
                    Cease trading
                  </button>
                )}
                {b.state === 'ceased' && b.fbiClosedWeek == null && (
                  <button className="btn sm" onClick={() => notify(act((s) => setTrading(s.world, gang.id, b.id, true))!)}>
                    {b.resumeTradingWeek != null ? 'Restart scheduled' : 'Commence trading'}
                  </button>
                )}
                {b.resumeTradingWeek != null && <button className="btn sm" onClick={() => notify(act(s => setTrading(s.world,gang.id,b.id,false))!)}>Keep closed</button>}
                {b.state === 'damaged' && b.repairCompleteWeek==null && (
                  <button className="btn sm" onClick={() => notify(act((s) => repairBuilding(s.world, gang.id, b.id))!)}>
                    Repair ({money(b.repairCost)})
                  </button>
                )}
                {!b.isHQ && b.cls !== 'empty' && b.hidesId == null && (
                  <button className="btn sm danger" onClick={() => setConfirmation({kind:'shutdown',id:b.id,name:buildingName(w,b.id)})}>
                    Shut down
                  </button>
                )}
                {!b.isHQ && b.cls !== 'illegal' && b.hidesId == null && (
                  <button className="btn sm" onClick={offerSale}>
                    Sell
                  </button>
                )}
                {b.isHQ && <Pill kind="warn">Headquarters</Pill>}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
    {dispatchOpen && w.phase==='week' && <BuildingDispatch key={id} buildingId={id} onClose={()=>setDispatchOpen(false)}/>}
    {confirmation && confirmation.id===id && <Modal title={confirmation.kind==='sell'?`Sell ${confirmation.name}`:`Shut down ${confirmation.name}?`}
      kicker={confirmation.kind==='sell'?'Offer for your property':'Business order'} onClose={()=>setConfirmation(null)} width={430}
      footer={<><button className="btn danger lg" onClick={accept}>{confirmation.kind==='sell'?'Accept offer':'Yes, shut down'}</button>
        <button className="btn lg" data-autofocus onClick={()=>setConfirmation(null)}>Cancel</button></>}>
      {confirmation.kind==='sell'?<><p>You have been offered:</p><p className="mono" style={{fontSize:30,textAlign:'center'}}>{money(confirmation.price!)}</p>
        <p>Accept to sell this property. Its manager remains on your payroll.</p></>
        :<p>{backRoom
          ? 'Close this illegal operation? Its stock will be lost and its manager will return to the pool. Your front building remains open.'
          : 'Close this business and leave empty land? Its stock will be lost and its manager will return to the pool. The land remains yours.'}</p>}
    </Modal>}
    </>
  );
}
