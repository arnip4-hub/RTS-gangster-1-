import { useState } from 'react';
import { act, useGame } from '../app/store';
import { buildingName, dist, typeOf } from '../sim/world';
import { nearestOffice } from '../sim/execution';
import { CELL, ORDERS } from '../sim/constants';
import { issueOrder, replaceOrder, siteAlreadyOrdered } from '../sim/api';
import { donationAmount } from '../sim/charity';
import { buildingMapIntel, isConcealedFromGang, personMapPosition } from '../sim/mapIntel';
import { siteBuilding } from '../sim/premises';
import { Modal } from './common';
import { handleMapHit } from './mapClick';
import { activeBlocks, cityBlockAt } from '../sim/cityLayout';
import { blockOrderSites, orderPersonAtSite, selectableOrderPerson, selectableOrderSite, selectedOrderSites } from '../app/orderSelection';
import type { PickResult } from '../render/scene';
import { specialistPeopleBySite } from '../app/specialistSelection';
import { specialistTargetEligible } from '../sim/specialistJobs';
import { lieutenantAreaChoices } from '../sim/lieutenantAreas';
import type { Building, ID, Person } from '../sim/types';
import { peopleList, buildingList } from '../sim/entityLists';

function personOrderSite(
  w: ReturnType<typeof useGame.getState>['sim'] extends infer S ? (S extends { world: infer W } ? W : never) : never,
  gangId: ID,
  p: Person,
): Building | null {
  if (p.gangId != null && p.gangId !== gangId && isConcealedFromGang(w, gangId, p)) return null;
  if (p.buildingId != null && w.buildings[p.buildingId]) {
    const raw = w.buildings[p.buildingId];
    return typeOf(raw)?.recruit ? raw : siteBuilding(w, raw);
  }
  const owned = buildingList(w).find((b) => b.ownerPersonId === p.id || b.managerId === p.id);
  return owned ? siteBuilding(w, owned) : null;
}

/** Keyboard alternative to canvas picking, using the same action handler. */
export function MapAccess({ className = 'btn sm', label = 'Choose on map' }: { className?: string; label?: string }) {
  const [open, setOpen] = useState(false);
  return <><button className={className} onClick={() => setOpen(true)}>{label}</button>{open && <MapChooser onClose={() => setOpen(false)} />}</>;
}

interface ChooserRow {
  id: ID;
  label: string;
  hit: PickResult;
  siteId?: ID | null;
  canTickSite?: boolean;
  recruitRole?: 'hood' | 'accountant' | 'lawyer';
}

function MapChooser({ onClose }: { onClose: () => void }) {
  const sim = useGame(s => s.sim)!;
  const mode = useGame(s => s.pickMode);
  const card = useGame(s => s.jobCard);
  const staff = useGame(s => s.specialistCard);
  const policeBlocks = useGame(s => s.policeAreaBlockIds);
  useGame(s => s.version);
  const [query, setQuery] = useState('');
  const [pickedPeopleIds, setPickedPeopleIds] = useState<ID[]>([]);
  const streetPeople = mode?.kind === 'streetOrder' && mode.orderType !== 'goTo';
  const areaMode = mode?.kind === 'policeArea' || mode?.kind === 'lieutenantArea';
  const [kind, setKind] = useState<'buildings' | 'people' | 'blocks'>(
    areaMode ? 'blocks' : staff || streetPeople || (card && (ORDERS[card.type].target === 'person' || card.type === 'recruit')) ? 'people' : 'buildings',
  );
  const [x, setX] = useState(0), [y, setY] = useState(0);
  const w = sim.world, gang = sim.playerGang;
  const lieutenant = mode?.kind === 'lieutenantArea' ? lieutenantAreaChoices(w, gang.id, mode.teamId) : null;
  const picking = mode?.kind === 'order' && card != null;
  const isRecruitCard = picking && card.type === 'recruit';
  const selected = new Set(card ? selectedOrderSites(w, gang.id, card) : []);
  const staffSites = staff ? specialistPeopleBySite(w, gang.id, staff.type) : new Map<number, number>();
  // An area order takes as many places as you like: the list stays open while they are ticked.
  const several = picking && ORDERS[card.type].target === 'area';
  // Block controls only apply to actions which can actually accept a block.
  const takesBlock = areaMode || (picking && ['area', 'point'].includes(ORDERS[card.type].target)) || (mode?.kind === 'streetOrder' && mode.orderType === 'goTo');

  // How far each place is from the headquarters, nearest first.
  const office = nearestOffice(w, gang.id, w.blocks[0].center);
  const hq = office ? w.lots[office.lotId].center : null;
  const away = (p: { x: number; y: number }) => (hq ? dist(hq, p) : 0);
  const far = (p: { x: number; y: number }) => (hq ? ` · ${(away(p) / CELL).toFixed(1)} blocks from HQ` : '');

  const select = (row: ChooserRow) => {
    if (several && kind === 'people' && row.canTickSite && row.siteId != null) {
      const state = useGame.getState();
      if (isRecruitCard && row.recruitRole && (state.jobCard?.opts.recruitKind ?? 'hood') !== row.recruitRole) {
        state.updateJobOpts({ recruitKind: row.recruitRole });
      }
      const latestCard = useGame.getState().jobCard;
      const latestSelected = new Set(latestCard ? selectedOrderSites(w, gang.id, latestCard) : []);
      const siteSelected = latestSelected.has(row.siteId);
      const othersAtSameSite = pickedPeopleIds.filter((pid) => {
        if (pid === row.id) return false;
        const other = w.people[pid];
        return !!other && personOrderSite(w, gang.id, other)?.id === row.siteId;
      });
      const personExplicitlyPicked = pickedPeopleIds.includes(row.id);

      if (!siteSelected) {
        useGame.getState().toggleJobTargetBuilding(row.siteId);
        setPickedPeopleIds((prev) => (prev.includes(row.id) ? prev : [...prev, row.id]));
      } else if (personExplicitlyPicked) {
        setPickedPeopleIds((prev) => prev.filter((pid) => pid !== row.id));
        if (othersAtSameSite.length === 0) {
          useGame.getState().toggleJobTargetBuilding(row.siteId);
        }
      } else if (othersAtSameSite.length > 0) {
        // Another person at the same haunt is already ticked — tick this person too without unticking the building!
        setPickedPeopleIds((prev) => [...prev, row.id]);
      } else {
        // Site was selected via map or Buildings tab — toggle it off cleanly.
        useGame.getState().toggleJobTargetBuilding(row.siteId);
      }

      const site = w.buildings[row.siteId];
      if (site) {
        const center = w.lots[site.lotId].center;
        useGame.getState().requestCamera({ x: center.x, y: center.y });
      }
      return;
    }

    handleMapHit(row.hit, { site: kind === 'buildings' || !!row.canTickSite });
    // A list choice should be visible immediately, using only known locations.
    // Street orders keep the camera on the crew rather than their destination.
    const person = row.hit.personId != null ? w.people[row.hit.personId] : null;
    const at = person ? personMapPosition(w, gang.id, person) : row.hit.point;
    if (at && mode?.kind !== 'streetOrder') useGame.getState().requestCamera({ x: at.x, y: at.y });
    if (!(mode?.kind === 'lieutenantArea' || mode?.kind === 'policeArea' || (mode?.kind === 'order' && kind === 'blocks') || (several && kind === 'buildings'))) {
      onClose();
    }
  };

  const confirmFromModal = () => {
    const state = useGame.getState();
    const jc = state.jobCard;
    if (!jc) return;
    const land = jc.buildingIds[0] != null ? w.buildings[jc.buildingIds[0]] : null;
    const previous = jc.editingOrderId == null ? null : w.orders[jc.editingOrderId];
    const opts = jc.type === 'donate' && land && previous?.targetBuildingIds[0] !== land.id
      ? { ...jc.opts, amount: donationAmount(w, land) }
      : jc.opts;
    const res = act((s) => {
      let nextBuildingIds = jc.buildingIds;
      if (jc.type === 'collectProtection') {
        nextBuildingIds = jc.buildingIds.filter((id) => {
          const b = s.world.buildings[id];
          return !!b && selectableOrderSite(s.world, s.playerGang.id, jc, b);
        });
        const hasBlockTargets = jc.blockIds.some(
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
        blockIds: jc.blockIds,
        personId: jc.personId,
        pos: jc.pos,
        opts,
      };
      return jc.editingOrderId != null
        ? replaceOrder(s.world, s.playerGang.id, jc.editingOrderId, input)
        : issueOrder(s.world, s.playerGang.id, input);
    });
    if (!res) return;
    if (!res.ok && res.suggestion) {
      state.updateJobCard({ buildingIds: res.suggestion.buildingIds, blockIds: [] });
      state.notify({ ok: false, error: `Trimmed to the ${res.suggestion.count} sites this crew can cover — review and confirm on the Job Card.` });
      onClose();
      return;
    }
    state.notify(res);
    if (res.ok) {
      state.cancelJobCard();
      onClose();
    }
  };

  const choosingPersonTarget = picking && (ORDERS[card.type].target === 'person' || card.type === 'driveBy');
  const trimmedQuery = query.trim();
  const people = peopleList(w).filter((p) => {
    if (staff) return specialistTargetEligible(w, gang.id, staff.type, p);
    if (choosingPersonTarget) return selectableOrderPerson(w, gang.id, card.type, p);
    if (isRecruitCard) {
      if (p.gangId != null || p.status !== 'active') return false;
      if (p.role !== 'hood' && p.role !== 'accountant' && p.role !== 'lawyer') return false;
      if (!trimmedQuery && p.role !== (card.opts.recruitKind ?? 'hood')) return false;
      const site = personOrderSite(w, gang.id, p);
      if (!site || site.state === 'destroyed' || !buildingMapIntel(site, gang.id).siteKnown) return false;
      if (typeOf(site)?.recruit !== p.role) return false;
      if (siteAlreadyOrdered(w, gang.id, 'recruit', site.id, card.editingOrderId)) return false;
      return true;
    }
    return (
      p.status !== 'dead' &&
      (p.gangId === gang.id || p.gangId == null || gang.knownPeople.includes(p.id)) &&
      (!streetPeople || (!['dead', 'jailed', 'kidnapped'].includes(p.status) && !mode.personIds.includes(p.id)))
    );
  });

  const needle = query.toLowerCase();
  const rows: ChooserRow[] = kind === 'people'
    ? [...people]
        .sort((a, b) => {
          if (!isRecruitCard) return 0;
          const sa = personOrderSite(w, gang.id, a), sb = personOrderSite(w, gang.id, b);
          return (sa ? away(w.lots[sa.lotId].center) : 0) - (sb ? away(w.lots[sb.lotId].center) : 0);
        })
        .map((p) => {
          const site = personOrderSite(w, gang.id, p);
          const recruitRole = p.role === 'hood' || p.role === 'accountant' || p.role === 'lawyer' ? p.role : undefined;
          const canTickSite =
            !!picking &&
            !!site &&
            (isRecruitCard
              ? !!recruitRole && typeOf(site)?.recruit === recruitRole
              : (ORDERS[card.type].target === 'area' || ORDERS[card.type].target === 'building') &&
                selectableOrderSite(w, gang.id, card, site));
          const siteCenter = site ? w.lots[site.lotId].center : p.pos;
          const siteExtra =
            site && isRecruitCard
              ? ` · ${buildingName(w, site.id)} · block ${w.blocks[site.blockId].gx},${w.blocks[site.blockId].gy}${far(siteCenter)}`
              : site
                ? ` · ${buildingName(w, site.id)}`
                : '';
          return {
            id: p.id,
            label: `${p.name} · ${p.role}${siteExtra}`,
            siteId: site?.id ?? null,
            canTickSite,
            recruitRole,
            hit: {
              personId: p.id,
              buildingId: canTickSite && site ? site.id : null,
              blockId: canTickSite && site ? site.blockId : null,
              point: siteCenter,
            },
          };
        })
    : kind === 'blocks'
      ? activeBlocks(w)
          .filter(
            (b) =>
              (!lieutenant || lieutenant.available.has(b.id)) &&
              (!picking || ORDERS[card.type].target === 'point' || blockOrderSites(w, gang.id, card, b.id).length > 0),
          )
          .map((b) => ({
            id: b.id,
            label: `Block ${b.gx},${b.gy}`,
            hit: { personId: null, buildingId: null, blockId: b.id, point: b.center },
          }))
      : buildingList(w)
          .filter(
            (b) =>
              (!staff || staffSites.has(b.id)) &&
              buildingMapIntel(b, gang.id).siteKnown &&
              (!picking ||
                ORDERS[card.type].target === 'point' ||
                (ORDERS[card.type].target === 'person'
                  ? orderPersonAtSite(w, gang.id, card.type, b) != null
                  : selectableOrderSite(w, gang.id, card, b))),
          )
          .sort((a, b) => away(w.lots[a.lotId].center) - away(w.lots[b.lotId].center))
          .map((b) => ({
            id: b.id,
            label: `${buildingName(w, b.id)} · block ${w.blocks[b.blockId].gx},${w.blocks[b.blockId].gy} · site ${w.lots[b.lotId].index + 1}${far(w.lots[b.lotId].center)}`,
            siteId: b.id,
            canTickSite: true,
            hit: { personId: null, buildingId: b.id, blockId: b.blockId, point: w.lots[b.lotId].center },
          }));

  const filtered = rows.filter((r) => r.label.toLowerCase().includes(needle));
  const block = cityBlockAt(w, x, y);
  const blockAvailable =
    block &&
    (!lieutenant || lieutenant.available.has(block.id)) &&
    (!picking || ORDERS[card.type].target === 'point' || blockOrderSites(w, gang.id, card, block.id).length > 0);

  const canSendDirect =
    picking &&
    card != null &&
    card.type !== 'setUpBusiness' &&
    ((ORDERS[card.type].target === 'area' && selected.size > 0) ||
      (ORDERS[card.type].target === 'building' && card.buildingIds.length > 0) ||
      (ORDERS[card.type].target === 'person' && card.personId != null));

  const isRowChosen = (r: ChooserRow): boolean => {
    if (kind === 'blocks') {
      return lieutenant
        ? lieutenant.selected.has(r.id)
        : mode?.kind === 'policeArea'
          ? policeBlocks.includes(r.id)
          : !!card?.blockIds.includes(r.id);
    }
    if (kind === 'buildings') return selected.has(r.id);
    if (several && r.canTickSite && r.siteId != null) {
      if (!selected.has(r.siteId)) return false;
      const anyExplicitAtSite = pickedPeopleIds.some((pid) => {
        const other = w.people[pid];
        return !!other && personOrderSite(w, gang.id, other)?.id === r.siteId;
      });
      return anyExplicitAtSite ? pickedPeopleIds.includes(r.id) : true;
    }
    return (staff ?? card)?.personId === r.id;
  };

  return (
    <Modal
      title="Choose on map"
      onClose={onClose}
      footer={
        <>
          {canSendDirect && (
            <button className="btn brass" onClick={confirmFromModal}>
              Confirm order ({selected.size || 1})
            </button>
          )}
          <button className="btn" onClick={onClose}>
            {several && selected.size > 0 ? 'Done' : 'Close'}
          </button>
        </>
      }
    >
      <p>
        {lieutenant
          ? 'Choose your territory to allocate it, or select an assigned block again to remove it. Another lieutenant must release their area before you can take it.'
          : isRecruitCard && kind === 'people'
            ? 'Tick any person you want to recruit (☑) to add their haunt to this order, then click Confirm order to send your crew straight there.'
            : several && kind === 'people'
              ? 'Tick a person (☑) to include their premises in this order, or click anyone else to centre the map on them.'
              : several
                ? 'Type a name (pool hall, cafe…) and tick every place you want: the list stays open, nearest your headquarters first. Click a ticked place again to drop it, then confirm or close.'
                : 'Select a person, site or block to perform the current map action. Area selections can include several blocks.'}
      </p>
      <label>
        Find <input className="text-input" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      <div className="row wrap">
        {(['buildings', 'people', 'blocks'] as const)
          .filter((k) => (areaMode ? k === 'blocks' : k !== 'blocks' || takesBlock))
          .map((k) => (
            <button
              className={`btn${kind === k ? ' on' : ''}`}
              key={k}
              aria-pressed={kind === k}
              onClick={() => setKind(k)}
            >
              {k[0].toUpperCase() + k.slice(1)}
            </button>
          ))}
      </div>
      {takesBlock && (
        <div className="row wrap">
          <label>
            Block column{' '}
            <input type="number" min={0} max={w.gridW - 1} value={x} onChange={(e) => setX(Number(e.target.value))} />
          </label>
          <label>
            Block row{' '}
            <input type="number" min={0} max={w.gridH - 1} value={y} onChange={(e) => setY(Number(e.target.value))} />
          </label>
          <button
            className="btn"
            disabled={!blockAvailable}
            onClick={() =>
              block &&
              select({
                id: block.id,
                label: `Block ${block.gx},${block.gy}`,
                hit: { buildingId: null, personId: null, blockId: block.id, point: block.center },
              })
            }
          >
            Choose block centre
          </button>
        </div>
      )}
      <p role="status">
        {filtered.length} matches{filtered.length > 50 ? ' · first 50 shown; refine your search' : ''}
      </p>
      <div className="scroll-list">
        {filtered.slice(0, 50).map((r) => {
          const chosen = isRowChosen(r);
          const showTick = several && (kind === 'buildings' || (kind === 'people' && !!r.canTickSite));
          return (
            <button
              className={`list-row${chosen ? ' on' : ''}`}
              key={r.id}
              aria-pressed={chosen}
              onClick={() => select(r)}
            >
              {showTick ? (chosen ? '☑ ' : '☐ ') : ''}
              {r.label}
            </button>
          );
        })}
      </div>
      {several && (kind === 'buildings' || kind === 'people') && (
        <p role="status" className="muted">
          {selected.size} place{selected.size === 1 ? '' : 's'} chosen for this order.
        </p>
      )}
    </Modal>
  );
}
