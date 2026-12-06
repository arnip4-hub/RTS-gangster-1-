import { useState } from 'react';
import { act, useGame } from '../../app/store';
import { selectableOrderPerson } from '../../app/orderSelection';
import {
  activeSitDownsForGang,
  ambushSitDown,
  buySnitchInfo,
  canHoldSitDown,
  proposePaidTruce,
  proposeSitDown,
  quoteTruceTerms,
  respondDiplomacyOffer,
  setDiplomacy,
  snitchPrice,
} from '../../sim/api';
import {
  activeVendettas,
  describeDiplomacyBlock,
  hasActiveTruce,
  pendingOffersForGang,
  truceRemainingMinutes,
  vendettaLabel,
} from '../../sim/ai/diplomacyWarfare';
import { rivalDoctrineDisplay, rivalTemperamentDisplay } from '../../sim/ai/memory';
import { safeHouseKnownToGang } from '../../sim/ai/hostageWarfare';
import { campaignMinute, FULL_DAY_MINUTES } from '../../sim/calendar';
import { GANG_COLORS } from '../../sim/constants';
import { DIPLOMACY_ORDER, type DiplomacyLevel, type ID, type OrderType } from '../../sim/types';
import { gangAssets, gangManpower, money, placeName, powerRating, territoryCount } from '../../sim/world';
import { crestUrl } from '../art';
import { Empty, Hint, Icon, Panel, Pill } from '../common';

function formatCountdown(minutes: number): string {
  const clamped = Math.max(1, Math.ceil(minutes));
  if (clamped >= FULL_DAY_MINUTES) {
    const days = Math.floor(clamped / FULL_DAY_MINUTES);
    const hours = Math.floor((clamped % FULL_DAY_MINUTES) / 60);
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }
  if (clamped >= 60) {
    return `${Math.ceil(clamped / 60)}h`;
  }
  return `${clamped}m`;
}

const LEVEL_LABEL: Record<DiplomacyLevel, string> = {
  alliance: 'Alliance',
  peace: 'Peace',
  ceasefire: 'Cease-Fire',
  aggression: 'Aggression',
  war: 'Gang Warfare',
};

const LEVEL_DESC: Record<DiplomacyLevel, string> = {
  alliance: 'Free passage through each other\'s streets. Delicate, and easily broken.',
  peace: 'Stable, but it cannot last once the others are gone.',
  ceasefire: 'Leave each other alone — but intruders on your patch are fair game.',
  aggression: 'Attack on sight. No deliberate plotting, but no consideration either.',
  war: 'Hits planned against each other\'s people and places. Territory means nothing now.',
};

export function DiplomacyTab() {
  const sim = useGame((s) => s.sim)!;
  const notify = useGame((s) => s.notify);
  const centreOnPerson = useGame((s) => s.centreOnPerson);
  const setTab = useGame((s) => s.setTab);
  const beginOrder = useGame((s) => s.beginOrder);
  const updateJobCard = useGame((s) => s.updateJobCard);
  const setOrganizerOpen = useGame((s) => s.setOrganizerOpen);
  const requestCamera = useGame((s) => s.requestCamera);
  const selectBuilding = useGame((s) => s.selectBuilding);
  useGame((s) => s.version);
  const [snitchTargets, setSnitchTargets] = useState<ID[]>([]);
  const [viewGang, setViewGang] = useState<ID | null>(null);

  const w = sim.world;
  const gang = sim.playerGang;
  const nowMin = campaignMinute(w);
  const rivals = Object.values(w.gangs).filter((g) => g.id !== gang.id);
  const activeSnitchRivals = rivals.filter((r) => !r.eliminated);
  const activeSnitchTargets = snitchTargets.filter(
    (id) => id === 0 || (w.gangs[id] && !w.gangs[id].eliminated),
  );
  const pendingOffers = pendingOffersForGang(w, gang.id);
  const scheduledSitDowns = activeSitDownsForGang(w, gang.id);
  const snitches = w.snitchIds.map((id) => w.people[id]).filter(Boolean);
  const usedThisWeek = gang.snitchUsedWeek === w.week;
  const price = activeSnitchTargets.length ? snitchPrice(w, gang.id, activeSnitchTargets) : 0;

  const viewed = viewGang != null ? w.gangs[viewGang] : null;
  const knownOfViewed =
    viewed != null
      ? gang.knownPeople
          .map((id) => w.people[id])
          .filter((p) => p && p.gangId === viewed.id && p.status !== 'dead')
      : [];

  const planAgainst = (type: OrderType, personId: ID) => {
    const teamId = gang.teamIds[0];
    if (teamId == null) return;
    setTab('lieutenants');
    beginOrder(type, teamId);
    updateJobCard({ personId });
    setOrganizerOpen(true);
  };

  const planRescueRaid = (officeId: ID) => {
    const teamId = gang.teamIds[0];
    if (teamId == null) {
      notify('Promote a lieutenant before preparing a rescue raid.');
      return;
    }
    setTab('lieutenants');
    beginOrder('raid', teamId);
    updateJobCard({ buildingIds: [officeId] });
    setOrganizerOpen(true);
  };

  return (
    <div>
      {scheduledSitDowns.length > 0 && (
        <Panel title="Scheduled Neutral-Venue Sit-Downs">
          {scheduledSitDowns.map((sd) => {
            const otherId = sd.fromGangId === gang.id ? sd.toGangId : sd.fromGangId;
            const other = w.gangs[otherId];
            if (!other) return null;
            const venue = sd.venueBuildingId != null ? w.buildings[sd.venueBuildingId] : undefined;
            const minsUntil = Math.max(0, (sd.sitDownAt ?? sd.expiresAt) - nowMin);
            const playerArmedAmbush = !!sd.ambushByGangIds?.includes(gang.id);
            return (
              <div
                key={sd.id}
                style={{
                  border: `1px solid ${playerArmedAmbush ? '#9c3a2d' : '#8a7242'}`,
                  background: playerArmedAmbush ? 'rgba(130, 34, 24, 0.14)' : 'rgba(110, 88, 38, 0.12)',
                  borderRadius: 4,
                  padding: '8px 10px',
                  marginBottom: 8,
                }}
              >
                <div className="row between wrap" style={{ gap: 6, marginBottom: 4 }}>
                  <div className="row wrap" style={{ gap: 7 }}>
                    <img className="crest" src={crestUrl(other.color)} alt="" draggable={false} />
                    <b>{other.name}</b>
                    <Pill kind={playerArmedAmbush ? 'bad' : 'good'}>
                      {playerArmedAmbush ? 'Sit-Down Ambush Armed' : 'Scheduled Sit-Down'}
                    </Pill>
                  </div>
                  <span className="tiny mono">
                    <b>Meets in {formatCountdown(minsUntil)}</b>
                  </span>
                </div>
                <div className="tiny" style={{ marginBottom: 6 }}>
                  Neutral venue: <b>{venue ? placeName(w, venue) : 'Neutral Restaurant'}</b>
                  {venue ? ` (${describeDiplomacyBlock(w, venue.blockId)})` : ''} · Peaceful summit establishes a{' '}
                  <b>14-Day Peace &amp; Turf Pact</b>.
                </div>
                <div className="row wrap" style={{ gap: 6 }}>
                  {venue && (
                    <button
                      className="btn sm"
                      onClick={() => {
                        selectBuilding(venue.id);
                        requestCamera({
                          x: w.lots[venue.lotId].center.x,
                          y: w.lots[venue.lotId].center.y,
                        });
                      }}
                    >
                      Locate Venue
                    </button>
                  )}
                  {!playerArmedAmbush && minsUntil > 0 && (
                    <button
                      className="btn sm danger"
                      title="WARNING: Gun down their envoy at the table! Spikes your Underworld Infamy to 100/100 and permanently bars every family in the city from ever sitting down with you again."
                      onClick={() =>
                        notify(act((s) => ambushSitDown(s.world, s.rng, gang.id, sd.id))!)
                      }
                    >
                      Turn Sit-Down Into Ambush
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </Panel>
      )}

      {pendingOffers.length > 0 && (
        <Panel title="Pending Ultimatums, Ransom Demands, Truce Offers & Sit-Downs">
          {pendingOffers.map((offer) => {
            const sender = w.gangs[offer.fromGangId];
            if (!sender) return null;
            const remainingMin = Math.max(0, offer.expiresAt - nowMin);
            const isUltimatum = offer.kind === 'ultimatum';
            const isRansom = offer.kind === 'ransomDemand';
            const isSitDown = offer.kind === 'sitDown';
            const isHostileDemand = isUltimatum || isRansom;
            const canAfford = !isHostileDemand || gang.cash >= offer.cashDemand;
            const sitDownVenue =
              isSitDown && offer.venueBuildingId != null ? w.buildings[offer.venueBuildingId] : undefined;
            const captive =
              isRansom && offer.captivePersonId != null ? w.people[offer.captivePersonId] : undefined;
            const knownSafeHouse =
              captive?.captivity?.stage === 'held' &&
              safeHouseKnownToGang(w, gang.id, captive.captivity.officeId, captive)
                ? w.buildings[captive.captivity.officeId]
                : undefined;
            return (
              <div
                key={offer.id}
                style={{
                  border: `1px solid ${isHostileDemand ? '#9c3a2d' : '#8a7242'}`,
                  background: isHostileDemand ? 'rgba(130, 34, 24, 0.14)' : 'rgba(110, 88, 38, 0.12)',
                  borderRadius: 4,
                  padding: '8px 10px',
                  marginBottom: 8,
                }}
              >
                <div className="row between wrap" style={{ gap: 6, marginBottom: 5 }}>
                  <div className="row wrap" style={{ gap: 7 }}>
                    <img className="crest" src={crestUrl(sender.color)} alt="" draggable={false} />
                    <b>{sender.name}</b>
                    <Pill kind={isHostileDemand ? 'bad' : 'good'}>
                      {isUltimatum
                        ? '24h Ultimatum'
                        : isRansom
                          ? 'Ransom Demand'
                          : isSitDown
                            ? 'Sit-Down Invitation'
                            : '7-Day Truce Offer'}
                    </Pill>
                  </div>
                  <span className="tiny mono">
                    <b>{formatCountdown(remainingMin)} remaining</b>
                  </span>
                </div>
                <div className="tiny" style={{ marginBottom: 7 }}>
                  {isUltimatum ? (
                    <>
                      Pay <b>{money(offer.cashDemand)}</b> tribute
                      {offer.contestedBlockId != null ? (
                        <>
                          {' '}
                          and pull protection rackets out of{' '}
                          <b>{describeDiplomacyBlock(w, offer.contestedBlockId)}</b>
                        </>
                      ) : null}{' '}
                      for a 4-day non-aggression truce — or face immediate <b>Gang Warfare</b> when time expires.
                    </>
                  ) : isRansom ? (
                    <>
                      <div>
                        Holding <b>{captive?.name ?? 'your member'}</b> ({captive?.role ?? 'member'}) for{' '}
                        <b>{money(offer.cashDemand)}</b> ransom.
                      </div>
                      <div className="muted" style={{ marginTop: 3 }}>
                        {knownSafeHouse
                          ? `Safe house located: ${placeName(w, knownSafeHouse)} (${describeDiplomacyBlock(w, knownSafeHouse.blockId)})`
                          : 'Safe house unknown — scout rival turf or buy snitch intel'}
                      </div>
                    </>
                  ) : isSitDown ? (
                    <>
                      <b>{sender.name}</b> invites your envoy to a neutral-ground Sit-Down at{' '}
                      <b>{sitDownVenue ? placeName(w, sitDownVenue) : 'a neutral restaurant'}</b> to negotiate a{' '}
                      <b>14-day Peace &amp; Turf Pact</b> (watch out for treacherous blood-feud rivals!).
                    </>
                  ) : (
                    <>
                      <b>{sender.name}</b> offers to pay you <b>{money(offer.cashDemand)}</b> in exchange for a
                      binding <b>7-day non-aggression truce</b>.
                    </>
                  )}
                </div>
                <div className="row wrap" style={{ gap: 6 }}>
                  <button
                    className="btn sm"
                    disabled={!canAfford}
                    title={!canAfford ? `You need ${money(offer.cashDemand)} in cash.` : undefined}
                    onClick={() =>
                      notify(act((s) => respondDiplomacyOffer(s.world, gang.id, offer.id, true, s.rng))!)
                    }
                  >
                    {isRansom
                      ? `Pay Ransom (${money(offer.cashDemand)})`
                      : isUltimatum
                        ? `Accept (${money(offer.cashDemand)})`
                        : isSitDown
                          ? 'Accept Sit-Down'
                          : `Accept (+${money(offer.cashDemand)})`}
                  </button>
                  <button
                    className={`btn sm${isHostileDemand ? ' danger' : ''}`}
                    onClick={() =>
                      notify(act((s) => respondDiplomacyOffer(s.world, gang.id, offer.id, false, s.rng))!)
                    }
                  >
                    {isUltimatum ? 'Refuse (Go to War)' : isSitDown ? 'Decline' : 'Refuse'}
                  </button>
                  {isSitDown && (
                    <button
                      className="btn sm danger"
                      title="WARNING: Accept the Sit-Down and gun down their envoy! Permanently marks you a Sit-Down traitor across the entire city."
                      onClick={() =>
                        notify(act((s) => ambushSitDown(s.world, s.rng, gang.id, offer.id))!)
                      }
                    >
                      Accept &amp; Ambush
                    </button>
                  )}
                  {isRansom && knownSafeHouse && (
                    <>
                      <button
                        className="btn sm"
                        onClick={() => {
                          selectBuilding(knownSafeHouse.id);
                          requestCamera({
                            x: w.lots[knownSafeHouse.lotId].center.x,
                            y: w.lots[knownSafeHouse.lotId].center.y,
                          });
                        }}
                      >
                        Locate Safe House
                      </button>
                      <button
                        className="btn sm"
                        disabled={!gang.teamIds.length}
                        onClick={() => planRescueRaid(knownSafeHouse.id)}
                      >
                        Prepare Rescue Raid
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </Panel>
      )}

      {rivals.map((r) => {
        const mine = gang.offered[r.id] ?? 'peace';
        const theirs = gang.known[r.id] ?? 'peace';
        const agreed = mine === theirs;
        const docInfo = rivalDoctrineDisplay(w, gang.id, r.id);
        const tempInfo = rivalTemperamentDisplay(w, gang.id, r.id);
        const inTruce = !r.eliminated && hasActiveTruce(w, gang.id, r.id);
        const truceLeft = inTruce ? truceRemainingMinutes(w, gang.id, r.id) : 0;
        const rivalGrudges = !r.eliminated ? activeVendettas(w, r, gang.id) : [];
        const atHostility =
          !r.eliminated &&
          !inTruce &&
          (mine === 'war' ||
            mine === 'aggression' ||
            theirs === 'war' ||
            theirs === 'aggression' ||
            r.offered[gang.id] === 'war' ||
            r.offered[gang.id] === 'aggression');
        const truceQuote = atHostility ? quoteTruceTerms(w, gang.id, r.id) : null;
        const sitDownCheck = !r.eliminated && !inTruce ? canHoldSitDown(w, gang.id, r.id) : null;
        return (
          <Panel key={r.id}>
            <div className="row between wrap" style={{ marginBottom: 7, gap: 6 }}>
              <div className="row wrap" style={{ gap: 8 }}>
                <img className="crest" src={crestUrl(r.color)} alt="" draggable={false} />
                <b>{r.name}</b>
                <span title={docInfo.summary}>
                  <Pill>{docInfo.label}</Pill>
                </span>
                {tempInfo.revealed && tempInfo.label === 'Word-Breaker' && (
                  <span title={tempInfo.summary}>
                    <Pill kind="bad">Word-Breaker</Pill>
                  </span>
                )}
                {inTruce && <Pill kind="good">Truce · {formatCountdown(truceLeft)} left</Pill>}
                {rivalGrudges.map((g, gi) => (
                  <Pill key={`${g.reason}-${gi}`} kind="bad">
                    {vendettaLabel(w, g)}
                  </Pill>
                ))}
                {r.eliminated && <Pill kind="bad">wiped out</Pill>}
              </div>
              <div className="row" style={{ gap: 6 }}>
                <span className="muted tiny">power {powerRating(w, r)}</span>
                <button className="btn sm" onClick={() => setViewGang(viewGang === r.id ? null : r.id)}>
                  Details
                </button>
              </div>
            </div>

            {!r.eliminated && (
              <>
                <div className="row" style={{ gap: 3 }}>
                  {DIPLOMACY_ORDER.map((lvl) => (
                    <button
                      key={lvl}
                      className={`btn sm${mine === lvl ? ' on' : ''}`}
                      style={{ flex: 1, fontSize: 10, padding: '4px 2px' }}
                      onClick={() => notify(act((s) => setDiplomacy(s.world, gang.id, r.id, lvl))!)}
                      title={LEVEL_DESC[lvl]}
                    >
                      <Icon name={`diplomacy/${lvl}`} size={12} /> {LEVEL_LABEL[lvl]}
                    </button>
                  ))}
                </div>
                <div className="row between wrap tiny" style={{ marginTop: 5, gap: 6 }}>
                  <span className="muted">
                    You offer <b>{LEVEL_LABEL[mine]}</b>
                  </span>
                  <span className="muted">
                    They last offered <b style={{ color: GANG_COLORS[r.color].light }}>{LEVEL_LABEL[theirs]}</b>
                  </span>
                </div>
                {truceQuote && (
                  <div className="row between wrap" style={{ marginTop: 6, gap: 6 }}>
                    <span className="muted tiny">{truceQuote.reason}</span>
                    <button
                      className="btn sm"
                      disabled={!truceQuote.accepted || gang.cash < truceQuote.cost}
                      title={
                        !truceQuote.accepted
                          ? truceQuote.reason
                          : gang.cash < truceQuote.cost
                            ? `You need ${money(truceQuote.cost)} in cash (${truceQuote.reason})`
                            : truceQuote.reason
                      }
                      onClick={() =>
                        notify(act((s) => proposePaidTruce(s.world, gang.id, r.id))!)
                      }
                    >
                      {truceQuote.accepted
                        ? `Buy 7-Day Truce (${money(truceQuote.cost)})`
                        : 'Buy 7-Day Truce (Refused)'}
                    </button>
                  </div>
                )}
                {sitDownCheck && (
                  <div className="row between wrap" style={{ marginTop: 6, gap: 6 }}>
                    <span className="muted tiny">{sitDownCheck.reason}</span>
                    <button
                      className="btn sm"
                      disabled={!sitDownCheck.ok}
                      title={sitDownCheck.reason}
                      onClick={() =>
                        notify(act((s) => proposeSitDown(s.world, s.rng, gang.id, r.id))!)
                      }
                    >
                      Request Sit-Down (14d Pact)
                    </button>
                  </div>
                )}
                {!agreed && !inTruce && (
                  <div className="muted tiny" style={{ marginTop: 3 }}>
                    You are not in agreement. Their view of you always runs a week behind the street.
                  </div>
                )}
              </>
            )}
          </Panel>
        );
      })}

      {viewed && (
        <Panel
          title={`${viewed.name} — What You Know`}
          right={
            <button className="btn sm" onClick={() => setViewGang(null)}>
              ×
            </button>
          }
        >
          <div className="kv">
            <span>Territory</span>
            <b>{territoryCount(w, viewed.id)} blocks</b>
          </div>
          <div className="kv">
            <span>Manpower</span>
            <b>{gangManpower(w, viewed)}</b>
          </div>
          <div className="kv">
            <span>Estimated assets</span>
            <b>{money(gangAssets(w, viewed))}</b>
          </div>
          {(() => {
            const viewedDoc = rivalDoctrineDisplay(w, gang.id, viewed.id);
            const viewedTemp = rivalTemperamentDisplay(w, gang.id, viewed.id);
            const infamy = viewed.underworldInfamy ?? 0;
            return (
              <>
                <div className="kv">
                  <span>Operations</span>
                  <b title={viewedDoc.summary}>{viewedDoc.label}</b>
                </div>
                <div className="kv">
                  <span>Reputation</span>
                  <b title={viewedTemp.summary}>{viewedTemp.label}</b>
                </div>
                {infamy > 0 && (
                  <div className="kv">
                    <span>Underworld infamy</span>
                    <b>{infamy} / 100</b>
                  </div>
                )}
              </>
            );
          })()}
          <div style={{ marginTop: 8 }}>
            <b className="tiny">Key staff</b>
            <div className="tiny muted" style={{ margin: '3px 0 6px' }}>
              A snitch or an interrogated rival may identify these people. Once identified, they can be selected for an order.
            </div>
            {([
              ['accountant', viewed.accountantId],
              ['lawyer', viewed.lawyerId],
            ] as const).map(([role, id]) => {
              const person = id == null || !gang.knownPeople.includes(id) ? null : w.people[id];
              return (
                <div key={role} className="row between wrap" style={{ padding: '3px 0', gap: 5 }}>
                  <span>{role[0].toUpperCase() + role.slice(1)}: {person ? (person.status === 'dead' ? `${person.name} · dead` : person.name) : 'Unknown'}</span>
                  {person && person.status !== 'dead' && (
                    <div className="row wrap" style={{ gap: 3 }}>
                      {(['assault', 'kidnap', 'kill'] as const).map((type) => (
                        <button key={type} className={`btn sm${type === 'kill' ? ' danger' : ''}`}
                          disabled={!gang.teamIds.length || !selectableOrderPerson(w, gang.id, type, person)}
                          onClick={() => planAgainst(type, person.id)}>
                          {type === 'assault' ? 'Beat' : type === 'kidnap' ? 'Kidnap' : 'Kill'}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div style={{ marginTop: 8 }}>
            <b className="tiny">People you have identified ({knownOfViewed.length})</b>
            {knownOfViewed.length === 0 ? (
              <Empty>None. Explore their streets, take a prisoner, or buy from a snitch.</Empty>
            ) : (
              <div className="scroll-list" style={{ maxHeight: 160 }}>
                {knownOfViewed.map((p) => (
                  <button
                    key={p.id}
                    className="list-row"
                    onClick={() => centreOnPerson(p.id)}
                  >
                    <span className="name tiny">{p.name}</span>
                    <span className="muted tiny">{p.role}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </Panel>
      )}

      <Panel title="Snitches">
        <Hint>
          A snitch sells you the names of people you have not identified — and unlocks a rival outfit's street
          operations and boss reputation dossier. Named people appear on the Clipboard
          and can be made the target of an order. When you ask about one gang, its accountant and lawyer are
          named before ordinary members if either is still unknown. Choose whose names you want, then the snitch
          to buy them from: the price is for the names asked for, whichever snitch you use. One purchase a week.
        </Hint>
        <div className="row wrap" style={{ gap: 4, marginBottom: 8 }}>
          {activeSnitchRivals.map((r) => (
            <button
              key={r.id}
              className={`btn sm${activeSnitchTargets.includes(r.id) ? ' on' : ''}`}
              aria-pressed={activeSnitchTargets.includes(r.id)}
              title={`Names of ${r.name} members you have not identified`}
              style={{ borderBottom: `3px solid ${GANG_COLORS[r.color].hex}` }}
              onClick={() =>
                setSnitchTargets(
                  activeSnitchTargets.includes(r.id)
                    ? activeSnitchTargets.filter((x) => x !== r.id)
                    : [...activeSnitchTargets, r.id],
                )
              }
            >
              {r.name}
            </button>
          ))}
          <button
            className={`btn sm${activeSnitchTargets.includes(0) ? ' on' : ''}`}
            aria-pressed={activeSnitchTargets.includes(0)}
            title="Names of hoods who work for nobody: the people a Recruit order can bring in"
            onClick={() =>
              setSnitchTargets(
                activeSnitchTargets.includes(0)
                  ? activeSnitchTargets.filter((x) => x !== 0)
                  : [...activeSnitchTargets, 0],
              )
            }
          >
            Unaffiliated
          </button>
        </div>
        {activeSnitchTargets.length > 0 ? (
          <div className="row between tiny" style={{ marginBottom: 6 }}>
            <span className="muted">Asking price{price > gang.cash ? ' — more than you have' : ''}</span>
            <b className="mono">{money(price)}</b>
          </div>
        ) : (
          <div className="muted tiny" style={{ marginBottom: 6 }}>Choose at least one gang above, or Unaffiliated, to get a price.</div>
        )}
        {snitches.map((s) => (
          <div key={s.id} className="row between" style={{ padding: '3px 0' }}>
            <span className="tiny">{s.name}</span>
            <button
              className="btn sm"
              disabled={usedThisWeek || activeSnitchTargets.length === 0}
              onClick={() =>
                notify(act((sm) => buySnitchInfo(sm.world, sm.rng, gang.id, s.id, activeSnitchTargets))!)
              }
            >
              {usedThisWeek ? 'Used this week' : 'Buy'}
            </button>
          </div>
        ))}
      </Panel>
    </div>
  );
}
