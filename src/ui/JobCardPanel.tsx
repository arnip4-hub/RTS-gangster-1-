import { MapAccess } from './MapAccess';
import { useEffect, useRef, useState } from 'react';
import { act, useGame } from '../app/store';
import { defaultOptions, issueOrder, previewOrder, replaceOrder, validBuildingTarget } from '../sim/api';
import { blockOrderSites, selectableOrderPerson, selectableOrderSite } from '../app/orderSelection';
import { ORDERS, ORDER_GROUPS } from '../sim/constants';
import { BUILDING_BY_ID, ILLEGAL_TYPES, ESTABLISHABLE_TYPES, coverQuality } from '../sim/data/buildings';
import { slumRacketMultiplier } from '../sim/systems/economy';
import { premisesAskingPrice, expandTargets, fitsWeek, weekCharge } from '../sim/execution';
import { SKILLS, SKILL_LABELS } from '../sim/types';
import { donationAmount } from '../sim/charity';
import { crewDriveBySeatCapacity, crewHasFirearm, crewPeople, crewWeaponLoadout, orderStaffing, readyForPlanning } from '../sim/orderStaffing';
import { orderSkill, orderSkillText } from '../sim/orderSkills';
import { buildingName, buildingsOfBlock, money, placeName } from '../sim/world';
import { buildingMapIntel, knownShopkeeper } from '../sim/mapIntel';
import { peopleList } from '../sim/entityLists';
import { formatEstMinutes } from './organizer/LieutenantsTab';
import { Icon, Kicker, Rivets, Stars } from './common';

/** Who a Recruit order can look for, and where each kind is found. */
const RECRUIT_KINDS = [
  { id: 'hood', label: 'Hoods', where: 'Hoods are found at gyms, pool halls, cafes, the docks and the labour exchange.' },
  { id: 'accountant', label: 'Accountants', where: 'Accountants are found at accountancy firms, finance companies and the main bank.' },
  { id: 'lawyer', label: 'Lawyers', where: 'Lawyers are found at law offices and the courthouse.' },
] as const;

/** The job card occupies the journal page, leaving the map available for targets. */
export function JobCardPanel() {
  const sim = useGame((s) => s.sim)!;
  const jc = useGame((s) => s.jobCard);
  const [offer, setOffer] = useState<{ count: number; total: number; original: { buildingIds: number[]; blockIds: number[] } } | null>(null);
  const [directSetupMode, setDirectSetupMode] = useState<'illegal' | 'legal'>('illegal');
  const update = useGame(s => s.updateJobCard);
  const updateOpts = useGame((s) => s.updateJobOpts);
  const cancel = useGame((s) => s.cancelJobCard);
  const notify = useGame((s) => s.notify);
  const setSheet = useGame((s) => s.setSheet);
  const sheet = useGame((s) => s.sheet);
  const setCollapsed = useGame((s) => s.setOrganizerCollapsed);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { panel.current?.focus(); }, []);
  useGame((s) => s.version);

  if (!jc) return null;
  const w = sim.world;
  const gang = sim.playerGang;
  const def = ORDERS[jc.type];
  const groupName = ORDER_GROUPS.find((g) => g.id === def.group)?.name ?? '';
  const team = w.teams[jc.teamId];
  const lt = team ? w.people[team.lieutenantId] : null;
  const people = team ? crewPeople(w, team) : [];
  const staffing = team ? orderStaffing(w, team, jc, true) : null;
  const crewIndex = team ? gang.teamIds.indexOf(team.id) + 1 : 0;

  const rawExpanded = expandTargets(w, gang.id, jc.type, jc.blockIds, jc.buildingIds, jc.opts);
  const expanded =
    jc.type === 'collectProtection' || jc.type === 'extort'
      ? rawExpanded.filter((id) => {
          const site = w.buildings[id];
          return !!site && selectableOrderSite(w, gang.id, jc, site);
        })
      : rawExpanded;
  // Keep explicitly chosen sites visible if their availability changes while the editor is open.
  const listedSites = [...new Set([...expanded, ...jc.buildingIds])];
  const targetCount = def.target === 'area' ? expanded.length : jc.buildingIds.length;
  const person = jc.personId != null ? w.people[jc.personId] : null;

  const prompt = (() => {
    if (jc.type === 'driveBy') {
      if (person) return `Street Drive-By Target: ${person.name}`;
      if (jc.buildingIds.length) return `Storefront Target: ${buildingName(w, jc.buildingIds[0])}`;
      return 'Click a rival storefront OR an outdoor rival character on the map or Clipboard.';
    }
    switch (def.target) {
      case 'person':
        return person ? `Target: ${person.name}` : 'Click their highlighted building, or choose a person from the Clipboard.';
      case 'building':
        return jc.buildingIds.length ? `Target: ${buildingName(w, jc.buildingIds[0])}` : 'Click a site on the map.';
      case 'area':
        return targetCount ? `${targetCount} valid target${targetCount === 1 ? '' : 's'} selected` : 'Click blocks or drag an area; shift-click picks a single site. Repeat over a selected area to clear it.';
      case 'point':
        return jc.pos ? 'Position chosen' : 'Click where you want them to go.';
      default:
        return 'No target needed.';
    }
  })();

  // Set Up Business: illegal operations can be opened directly inside any owned trading legal building
  // (or on a legacy centre lot behind a front on the same block).
  const landId = jc.buildingIds[0];
  const land = landId != null ? w.buildings[landId] : null;
  const isCentreLot = land ? w.lots[land.lotId].index === 4 : false;
  const canHostDirectIllegal =
    !!land &&
    !isCentreLot &&
    land.state === 'trading' &&
    land.fbiClosedWeek == null &&
    land.hidesId == null &&
    ['commercial', 'industrial', 'tenement', 'charity'].includes(land.cls);
  const chosenType = jc.opts.businessTypeId ? BUILDING_BY_ID[jc.opts.businessTypeId] : null;
  const illegalMode = isCentreLot || (canHostDirectIllegal && (chosenType ? chosenType.cls === 'illegal' : directSetupMode === 'illegal'));
  // Only fronts the order would accept (for legacy centre-lot placement).
  const blockFronts =
    land && isCentreLot
      ? buildingsOfBlock(w, w.blocks[land.blockId]).filter((b) => b.ownerGangId === gang.id && b.cls !== 'illegal' && b.cls !== 'empty' &&
        validBuildingTarget(w, gang.id, 'setUpBusiness', land, defaultOptions({ ...jc.opts, businessTypeId: jc.opts.businessTypeId ?? ILLEGAL_TYPES.find(t => t.id !== 'office')?.id, frontBuildingId: b.id })))
      : [];
  const chosenFront = jc.opts.frontBuildingId != null ? w.buildings[jc.opts.frontBuildingId] : null;
  const effectiveFront = isCentreLot ? chosenFront : (illegalMode && land ? land : null);

  // What the order will cost when the crew gets there, shown before it is sent.
  const price = jc.type === 'buyPremises' && land ? premisesAskingPrice(w, land)
    : jc.type === 'setUpBusiness' && chosenType ? chosenType.cost : null;
  const shortBy = price != null ? Math.max(0, Math.round(price - gang.cash)) : 0;

  // The people best suited to the job first, with the skills it calls on.
  const armedCrew = crewHasFirearm(team);
  const crewLoadout = team ? crewWeaponLoadout(w, team) : new Map();
  const relevantSkills = [...new Set([...def.skills, ...(def.armedSkills ?? [])])];
  const suited = (p: (typeof people)[number]) => (def.skills.length ? orderSkill(p, def, crewLoadout.has(p.id)) : 0);
  const ranked = [...people].sort((a, b) => Number(readyForPlanning(w, b)) - Number(readyForPlanning(w, a)) || suited(b) - suited(a));
  const skillNote = (p: (typeof people)[number]) => [...new Set([...def.skills, ...(def.armedSkills ?? [])])]
    .map((k) => `${SKILL_LABELS[k]} ${p.skills[k]}★`).join(' · ');

  const driveBySeats = team ? crewDriveBySeatCapacity(team) : 0;
  const driveByIssue = jc.type === 'driveBy'
    ? driveBySeats <= 0
      ? 'Allocate a Coupe, Speedster, Touring Sedan, or Armored Limousine to this crew before ordering a Drive-By.'
      : !armedCrew
        ? 'Arm this crew with firearms before ordering a Drive-By.'
        : (jc.opts.manpower ?? 1) > driveBySeats
          ? `This crew's cars only seat ${driveBySeats} shooter${driveBySeats === 1 ? '' : 's'}.`
          : null
    : null;

  const canConfirm = (() => {
    if (!team || staffing?.reason || driveByIssue) return false;
    if (shortBy > 0) return false;
    if(jc.type==='export'&&!team?.vehicles.truck&&!team?.vehicles.panelVan)return false;
    if (jc.type === 'driveBy') {
      if (person != null) return selectableOrderPerson(w, gang.id, 'driveBy', person);
      return !!land && selectableOrderSite(w, gang.id, jc, land);
    }
    if (def.target === 'person') return person != null && selectableOrderPerson(w, gang.id, jc.type, person);
    if (def.target === 'building') return !!land && selectableOrderSite(w, gang.id, jc, land) &&
      (jc.type !== 'setUpBusiness' || !!chosenType && (!isCentreLot || !!chosenFront) &&
        // The order's own test: the right kind of business for the lot, a front on this block.
        validBuildingTarget(w, gang.id, jc.type, land, defaultOptions(jc.opts)));
    if (def.target === 'point') return jc.pos != null;
    if (def.target === 'area') return targetCount > 0;
    return true;
  })();

  // Retain an accepted quote while editing the same site. A different charity
  // receives a fresh quote; old saves' explicit donations remain honoured.
  const previous = jc.editingOrderId == null ? null : w.orders[jc.editingOrderId];
  const opts = jc.type === 'donate' && land && previous?.targetBuildingIds[0] !== land.id
    ? { ...jc.opts, amount: donationAmount(w, land) } : jc.opts;
  const draft = previewOrder(w, gang.id, { ...jc, opts });
  const dispatchIssue = staffing?.reason ?? driveByIssue ?? (jc.type==='export'&&!team?.vehicles.truck&&!team?.vehicles.panelVan ? 'Allocate a Truck or Panel Van to this crew to export goods.' : null);
  const estDuration = draft ? formatEstMinutes(draft.estimatedMinutes) : null;
  const committed = Math.max(0, (team?.timeUsed ?? 0) - (team && previous ? weekCharge(w, team, previous) : 0));
  const exceedsBudget = !!team && !!draft && !fitsWeek(w, team, draft, committed);

  const send = (buildingIds: number[], blockIds: number[]) => {
    const res = act((s) => {
      let nextBuildingIds = buildingIds;
      if (jc.type === 'collectProtection') {
        nextBuildingIds = buildingIds.filter((id) => {
          const b = s.world.buildings[id];
          return !!b && selectableOrderSite(s.world, s.playerGang.id, jc, b);
        });
        const hasBlockTargets = blockIds.some(
          (id) => blockOrderSites(s.world, s.playerGang.id, jc, id).length > 0,
        );
        if (!nextBuildingIds.length && !hasBlockTargets) {
          return {
            ok: false as const,
            error: 'Every selected business has already paid or already has a Collect Protection order.',
          };
        }
      }
      const input = {
        teamId: jc.teamId,
        type: jc.type,
        buildingIds: nextBuildingIds,
        blockIds,
        personId: jc.personId,
        pos: jc.pos,
        opts,
      };
      return jc.editingOrderId != null ? replaceOrder(s.world, s.playerGang.id, jc.editingOrderId, input)
        : issueOrder(s.world, s.playerGang.id, input);
    });
    if (res) {
      // Undermanned for the whole area, the lieutenant offers the part he can do.
      if (!res.ok && res.suggestion) {
        setOffer({ ...res.suggestion, original: { buildingIds: [...buildingIds], blockIds: [...blockIds] } });
        update({ buildingIds: res.suggestion.buildingIds, blockIds: [] });
        return;
      }
      notify(res);
      if (res.ok) cancel();
    }
  };
  const confirm = () => send(jc.buildingIds, jc.blockIds);

  return (
    <div ref={panel} tabIndex={-1} className="brass jobcard" role="region" aria-label="Job card">
      <div className="paper">
        <Rivets />
        <div className="brass-face head">
          <div className="row" style={{ gap: 12 }}>
            <Icon name={`orders/${jc.type}`} size={34} />
            <div>
              <Kicker className="dark">Job card · {groupName.replace(' Orders', '')}</Kicker>
              <h4>{def.name}</h4>
            </div>
          </div>
          <button className="sheet-close" onClick={cancel} aria-label="Cancel">
            ×
          </button>
        </div>

        <div className="body">
          {offer && <div className="target-box" role="status">
            The original {offer.total} sites exceed the remaining week. The {offer.count} sites this crew can cover are now selected in red.
            <p>Confirm this area, change it on the map, or restore the original area and increase manpower.</p>
            <button className="btn sm" onClick={() => { update(offer.original); setOffer(null); }}>Restore original area</button>
          </div>}
          {!offer && jc.trimmed && <div className="target-box" role="status">
            {lt?.name ?? 'The lieutenant'} has not got the time for all {jc.trimmed.total} sites: the {jc.trimmed.dropped} farthest
            {jc.trimmed.dropped === 1 ? ' was' : ' were'} left off. Add manpower or reduce other orders to take more.
          </div>}
          <div className="muted" style={{ lineHeight: 1.45 }}>
            {def.desc}
          </div>
          <div className="row between" style={{ fontSize: 12.5 }}>
            <span>
              <b style={{ fontWeight: 500 }}>
                Crew {crewIndex} · {lt?.name ?? team?.name ?? 'Crew'}
              </b>
            </span>
            <span className="muted tiny">{orderSkillText(def) ? `Skill used: ${orderSkillText(def)}` : 'no skill needed'}</span>
          </div>

          {team && (
            <details className="job-crew-reference">
              <summary>
                <span>Crew skills &amp; members</span>
                <span className="muted tiny">{people.length} people · {staffing?.available ?? 0} available</span>
              </summary>
              <div className="muted tiny crew-reference-note">
                {def.skills.length
                  ? <>Skills highlighted in gold matter for this job: <b>{orderSkillText(def)}</b>.</>
                  : 'This job has no preferred skill; availability and manpower still matter.'}
              </div>
              <div className="crew-skill-scroll" tabIndex={0} role="region" aria-label="Crew member skill comparison">
                <table className="crew-skill-table">
                  <thead>
                    <tr>
                      <th scope="col">Person</th>
                      {SKILLS.map(k => <th key={k} scope="col" className={relevantSkills.includes(k) ? 'needed' : ''} title={SKILL_LABELS[k]}>
                        <Icon name={`skills/${k}`} size={14} />
                        <span className="sr-only">{SKILL_LABELS[k]}</span>
                      </th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {people.map(p => {
                      const available = readyForPlanning(w, p);
                      return <tr key={p.id} className={available ? '' : 'unavailable'}>
                        <th scope="row">
                          <span>{p.name}</span>
                          <small>{p.id === team.lieutenantId ? 'Lieutenant' : available ? 'Hood' : p.status}</small>
                        </th>
                        {SKILLS.map(k => <td key={k} className={relevantSkills.includes(k) ? 'needed' : ''} title={`${SKILL_LABELS[k]} ${p.skills[k]} stars`}>
                          {p.skills[k]}<span aria-hidden="true">★</span>
                        </td>)}
                      </tr>;
                    })}
                  </tbody>
                </table>
              </div>
            </details>
          )}

          <div className="target-box">
            <b>{prompt}</b>
            <div className="row wrap job-target-actions">
              {def.target !== 'none' &&
                <button className="btn sm" onClick={() => setCollapsed(true)}>Pick on map</button>}
              <MapAccess label="Find by name" />
              {(jc.blockIds.length > 0 || jc.buildingIds.length > 0 || jc.personId != null || jc.pos != null) &&
                <button className="btn sm" onClick={() => { update({ blockIds: [], buildingIds: [], personId: null, pos: null }); setOffer(null); }}>Clear selection</button>}
            </div>
            {def.target === 'area' && (jc.blockIds.length > 0 || jc.buildingIds.length > 0) && (
              <div className="sub">
                {jc.blockIds.length > 0 && `${jc.blockIds.length} block${jc.blockIds.length === 1 ? '' : 's'}`}
                {jc.blockIds.length > 0 && jc.buildingIds.length > 0 && ' and '}
                {jc.buildingIds.length > 0 && `${jc.buildingIds.length} single site${jc.buildingIds.length === 1 ? '' : 's'}`}
                {' chosen. Click again to remove; shift-click picks one site.'}
              </div>
            )}
            {/* Which places, and whose: a count alone left the player guessing what was picked. */}
            {(def.target === 'area' || def.target === 'building') && listedSites.length > 0 && (
              <ul className="job-sites" aria-label="Chosen sites">
                {listedSites.slice(0, 8).map((id) => {
                  const b = w.buildings[id];
                  if (!b) return null;
                  const intel = buildingMapIntel(b, gang.id);
                  const holder = intel.ownerGangId != null ? (intel.ownerGangId === gang.id ? 'yours' : w.gangs[intel.ownerGangId]?.name)
                    : intel.protectionGangId != null ? `pays ${intel.protectionGangId === gang.id ? 'you' : w.gangs[intel.protectionGangId]?.name}` : null;
                  const manager = intel.ownerGangId === gang.id && b.managerId != null ? w.people[b.managerId] : null;
                  const recruitNames =
                    jc.type === 'recruit'
                      ? peopleList(w)
                          .filter(
                            (p) =>
                              p.gangId == null &&
                              p.status === 'active' &&
                              p.buildingId === b.id &&
                              p.role === (jc.opts.recruitKind ?? 'hood'),
                          )
                          .slice(0, 3)
                          .map((p) => p.name)
                          .join(', ') || null
                      : null;
                  const owner = recruitNames ?? (manager ? `run by ${manager.name}` : knownShopkeeper(w, b, gang.id)?.name ?? null);
                  return <li key={id}>
                    <button className="order-target-link" title="Show on the map" onClick={() => useGame.getState().requestCamera({ ...w.lots[b.lotId].center })}>{placeName(w, b)}</button>
                    {(holder || owner) && <span className="muted"> · {[holder, owner].filter(Boolean).join(' · ')}</span>}
                  </li>;
                })}
                {listedSites.length > 8 && <li className="muted">…and {listedSites.length - 8} more</li>}
              </ul>
            )}
            {def.target === 'person' && (
              <div className="sub">
                {!person && 'Buildings containing an available target are highlighted in blue. '}
                If you do not know where they are, your hoods will ask around the pool halls and gyms until they find them.
                <div style={{ marginTop: 6 }}>
                  <button className={`btn sm${sheet?.kind === 'clipboard' ? ' on' : ''}`} onClick={() => setSheet({ kind: 'clipboard' })}>
                    Open the clipboard
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* ---- Recruit: who to look for */}
          {jc.type === 'recruit' && (
            <div>
              <Kicker style={{ marginBottom: 6 }}>Recruit</Kicker>
              <div className="opt-row" role="group" aria-label="Kind of recruit">
                {RECRUIT_KINDS.map((k) => (
                  <button key={k.id} aria-pressed={(jc.opts.recruitKind ?? 'hood') === k.id} className={`chip${(jc.opts.recruitKind ?? 'hood') === k.id ? ' on' : ''}`}
                    title={k.where} onClick={() => updateOpts({ recruitKind: k.id })}>
                    {k.label}
                  </button>
                ))}
              </div>
              <div className="muted tiny" style={{ marginTop: 4 }}>
                {RECRUIT_KINDS.find((k) => k.id === (jc.opts.recruitKind ?? 'hood'))!.where} Only those places are highlighted.
              </div>
            </div>
          )}

          {/* ---- Set Up Business */}
          {jc.type === 'setUpBusiness' && land && (
            <div>
              {canHostDirectIllegal && (
                <div className="row" style={{ gap: 6, marginBottom: 8 }}>
                  <button
                    type="button"
                    className={`btn sm${illegalMode ? ' brass' : ''}`}
                    onClick={() => {
                      setDirectSetupMode('illegal');
                      if (chosenType && chosenType.cls !== 'illegal') updateOpts({ businessTypeId: undefined, frontBuildingId: undefined });
                    }}
                  >
                    Illegal Operation
                  </button>
                  <button
                    type="button"
                    className={`btn sm${!illegalMode ? ' brass' : ''}`}
                    onClick={() => {
                      setDirectSetupMode('legal');
                      if (chosenType && chosenType.cls === 'illegal') updateOpts({ businessTypeId: undefined, frontBuildingId: undefined });
                    }}
                  >
                    Replace Legal Site
                  </button>
                </div>
              )}
              <Kicker style={{ marginBottom: 6 }}>
                {isCentreLot
                  ? 'Illegal business · centre lot'
                  : illegalMode
                    ? `Illegal operation inside ${buildingName(w, land.id)}`
                    : 'Legal business'}
              </Kicker>
              {!isCentreLot && land.hidesId != null && (
                <div className="tiny muted" style={{ marginBottom: 6 }}>
                  This building already hosts a hidden <b>{buildingName(w, land.hidesId)}</b>. Shut it down first to change the illegal operation.
                </div>
              )}
              <select
                aria-label="Business type"
                className="text-input"
                value={jc.opts.businessTypeId ?? ''}
                onChange={(e) => {
                  const nextId = e.target.value || undefined;
                  updateOpts({
                    businessTypeId: nextId,
                    ...(canHostDirectIllegal && illegalMode ? { frontBuildingId: land.id } : {}),
                  });
                }}
              >
                <option value="">Choose a business…</option>
                {(illegalMode
                  ? [...ILLEGAL_TYPES.filter((t) => t.id !== 'office')].sort(
                      (a, b) =>
                        (effectiveFront ? coverQuality(b.id, effectiveFront.typeId) - coverQuality(a.id, effectiveFront.typeId) : 0) ||
                        a.cost - b.cost,
                    )
                  : ESTABLISHABLE_TYPES
                ).map((t) => {
                  const coverSuffix =
                    illegalMode && !isCentreLot && effectiveFront
                      ? ` · ${Math.round(coverQuality(t.id, effectiveFront.typeId) * 100)}% cover`
                      : '';
                  const fitSuffix =
                    illegalMode && (t.id === 'numbersRacket' || t.id === 'loanShark')
                      ? (() => {
                          const d = Math.round((slumRacketMultiplier(w, land, t.id).mult - 1) * 100);
                          return ` (${d >= 0 ? `+${d}%` : `${d}%`} turf)`;
                        })()
                      : '';
                  return (
                    <option key={t.id} value={t.id}>
                      {t.name} — {money(t.cost)}{coverSuffix}{fitSuffix}
                    </option>
                  );
                })}
              </select>
              {illegalMode && chosenType && (chosenType.id === 'numbersRacket' || chosenType.id === 'loanShark') && (
                <div className="tiny muted" style={{ marginTop: 5 }}>
                  <b>{slumRacketMultiplier(w, land, chosenType.id).label}</b>
                  {chosenType.id === 'loanShark'
                    ? ' · Assign a high-Intimidation hood as manager to boost weekly vig.'
                    : ' · Assign a high-Organization hood as manager to expand policy runners.'}
                </div>
              )}
              {isCentreLot && (
                <div style={{ marginTop: 8 }}>
                  <div className="muted tiny" style={{ marginBottom: 4 }}>
                    Choose the front it hides behind. The better the match, the longer the Bureau takes to find it.
                  </div>
                  {blockFronts.length === 0 ? (
                    <div className="tiny" style={{ color: 'var(--red)' }}>
                      You own no legal business on this block. Buy one first.
                    </div>
                  ) : (
                    blockFronts.map((f) => {
                      const q = chosenType ? coverQuality(chosenType.id, f.typeId) : 0;
                      return (
                        <button
                          key={f.id}
                          className={`list-row${jc.opts.frontBuildingId === f.id ? ' on' : ''}`}
                          onClick={() => updateOpts({ frontBuildingId: f.id })}
                          disabled={f.hidesId != null && f.hidesId !== land.id}
                        >
                          <span className="name">{buildingName(w, f.id)}</span>
                          {chosenType && <Stars value={q * 5} />}
                          {f.hidesId != null && <span className="muted tiny">in use</span>}
                        </button>
                      );
                    })
                  )}
                </div>
              )}
              {chosenType && effectiveFront && (
                <div className="tiny" style={{ marginTop: 6 }}>
                  Cover quality: <b>{Math.round(coverQuality(chosenType.id, effectiveFront.typeId) * 100)}%</b>
                </div>
              )}
            </div>
          )}

          {/* ---- Adjust Protection */}
          {jc.type === 'adjustProtection' && (
            <div className="field">
              <label htmlFor="JobCardPanel-field-1">
                Rate<span className="value">{Math.round((jc.opts.protectionLevel ?? 1) * 100)}% of normal</span>
              </label>
              <input id="JobCardPanel-field-1" type="range" min={0} max={2} step={0.1} value={jc.opts.protectionLevel ?? 1} onChange={(e) => updateOpts({ protectionLevel: Number(e.target.value) })} />
              <div className="muted tiny">Anything above the going rate breeds refusals — and refusers talk to the police.</div>
            </div>
          )}

          {/* ---- what it costs */}
          {(jc.type === 'buyPremises' || jc.type === 'setUpBusiness') && (
            <div className="field" aria-label={jc.type === 'buyPremises' ? 'Asking price' : 'Fit-out cost'}>
              <Kicker>{jc.type === 'buyPremises' ? 'Asking price' : 'Fit-out cost'}</Kicker>
              {price != null ? <>
                <strong>{money(price)}</strong>
                <p className={shortBy > 0 ? 'tiny job-short' : 'muted'} role={shortBy > 0 ? 'status' : undefined}>
                  {shortBy > 0
                    ? `You have ${money(gang.cash)} in the safe: ${money(shortBy)} short.`
                    : `Paid when the crew gets there. You have ${money(gang.cash)} in the safe.`}
                </p>
              </> : <p className="muted">{jc.type === 'buyPremises' ? 'Choose a site to see what it costs.' : 'Choose a business to see what it costs.'}</p>}
            </div>
          )}

          {jc.type === 'donate' && (
            <div className="field" aria-label="Donation amount">
              <Kicker>Donation</Kicker>
              {land ? <><strong>{money(draft?.opts.amount ?? donationAmount(w, land))}</strong>
                <p className="muted">Calculated for this charity’s local poverty.</p></>
                : <p className="muted">Choose a church or orphanage to see the donation.</p>}
            </div>
          )}
          {/* ---- Bribe amount */}
          {jc.type === 'bribe' && (
            <div className="field">
              <label htmlFor="JobCardPanel-field-2">
                Amount<span className="value">{money(jc.opts.amount ?? 1000)}</span>
              </label>
              <input id="JobCardPanel-field-2" type="range" min={200} max={Math.max(1000, Math.min(25000, gang.cash))} step={100} value={jc.opts.amount ?? 1000} onChange={(e) => updateOpts({ amount: Number(e.target.value) })} />
            </div>
          )}

          {/* ---- shared options */}
          <div>
            <Kicker style={{ marginBottom: 6 }}>Options</Kicker>
            <div className="opt-row">
              <button aria-pressed={!!jc.opts.priority} className={`chip${jc.opts.priority ? ' on' : ''}`} title="Priority orders avoid combat and ignore the police to get the job done." onClick={() => updateOpts({ priority: !jc.opts.priority })}>
                Priority
              </button>
              <button aria-pressed={!!jc.opts.wait} className={`chip${jc.opts.wait ? ' on' : ''}`} title="They will hold in position until you tell them to continue." onClick={() => updateOpts({ wait: !jc.opts.wait })}>
                Wait
              </button>
              {def.supportsRepeat && (
                <button aria-pressed={!!jc.opts.repeat} className={`chip${jc.opts.repeat ? ' on' : ''}`} title="Reissue this order automatically every week." onClick={() => updateOpts({ repeat: !jc.opts.repeat })}>
                  Repeat
                </button>
              )}
              {def.supportsPublic && (
                <button aria-pressed={!!jc.opts.isPublic} className={`chip${jc.opts.isPublic ? ' on' : ''}`} title="A public job frightens a wider area — and leaves more witnesses." onClick={() => updateOpts({ isPublic: !jc.opts.isPublic })}>
                  {jc.opts.isPublic ? 'Public' : 'Private'}
                </button>
              )}
            </div>
          </div>

          <div className="row between">
            <Kicker>Manpower</Kicker>
            <div className="stepper">
              <button aria-label="Decrease manpower" className="btn sm" onClick={() => updateOpts({ manpower: Math.max(1, jc.opts.manpower - 1) })}>
                −
              </button>
              <span className="n">{jc.opts.manpower}</span>
              <button aria-label="Increase manpower" className="btn sm" onClick={() => updateOpts({ manpower: Math.min((team?.memberIds.length ?? 0) + 1, def.maxManpower, jc.opts.manpower + 1) })}>
                +
              </button>
            </div>
          </div>

          {team && (
            <div className="row between tiny muted" style={{ borderTop: '1px dotted var(--dots)', paddingTop: 8 }}>
              <span>
                Available now: <b>{staffing?.available ?? 0} / {people.length} crew</b>
              </span>
              <span>
                {!dispatchIssue && estDuration
                  ? `Est. time: ${estDuration}${exceedsBudget ? ' · large multi-day sweep' : ''}`
                  : estDuration
                    ? `Est. time: ${estDuration}`
                    : 'Choose targets for time estimate'}
              </span>
            </div>
          )}

          {dispatchIssue && <p className="tiny" role="status">{dispatchIssue}</p>}

          {jc.type === 'extort' && (jc.blockIds.length >= 2 || targetCount >= 6) && (
            <p className="tiny muted" role="note" data-testid="extort-pacing-tip">
              Tip: Large extortion sweeps take multiple days of open shop hours. Taking 1 block (or a few shops) at a time finishes faster and leaves your crew free to Intimidate or Smash Up refusers.
            </p>
          )}

          {team && (
            <div>
              <Kicker style={{ marginBottom: 6 }}>Send somebody in particular?</Kicker>
              <select aria-label="Preferred crew member" className="text-input" value={jc.opts.preferredHoodId ?? ''} onChange={(e) => updateOpts({ preferredHoodId: e.target.value ? Number(e.target.value) : null })}>
                <option value="">Let the lieutenant choose{def.skills.length ? ' (the best suited go)' : ''}</option>
                {ranked
                  .map((p) => (
                    <option key={p.id} value={p.id} disabled={!readyForPlanning(w, p)}>
                      {p.name}{p.id === team.lieutenantId ? ' (lieutenant)' : ''}{def.skills.length ? ` — ${skillNote(p)}` : ''}{!readyForPlanning(w, p) ? ' — unavailable' : ''}
                    </option>
                  ))}
              </select>
              {def.skills.length > 0 && <div className="muted tiny" style={{ marginTop: 4 }}>
                Listed best first for this job: {orderSkillText(def).toLowerCase()}.{def.armedSkills && !armedCrew ? ' This crew has no firearms.' : ''}
              </div>}
            </div>
          )}
        </div>

        <div className="foot">
          <button className="btn brass lg" style={{ flex: 1 }} disabled={!canConfirm} onClick={confirm}>
            Confirm order
          </button>
          <button className="btn lg" onClick={cancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
