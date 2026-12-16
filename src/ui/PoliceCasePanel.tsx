import { useState, type ReactNode } from 'react';
import { BUILDING_BY_ID } from '../sim/data/buildings';
import { campaignMinute } from '../sim/calendar';
import { isDisclosedActionableWitness } from '../sim/caseEvidence';
import type { CourtCase, CrimeRecord, ID, Person, WitnessStatement, WorldState } from '../sim/types';
import { bribePrice } from '../sim/api';
import { buildingMapIntel, knownShopkeeper } from '../sim/mapIntel';
import { buildingName, money, placeName } from '../sim/world';
import { Empty, Hint, Modal, Panel, Pill } from './common';
import { hitLocationPill } from './HitPlanModal';
import {
  activeWarrants,
  formatWitnessTally,
  lawDeadline,
  OBSERVATION_LABELS,
  policeCaseView,
  policeFileDisclosed,
  summarizeWitnessStatuses,
  witnessTestimonyStatus,
  type WitnessTestimonyStatus,
} from './policeCaseView';

const WITNESS_ROLE_LABELS: Partial<Record<Person['role'], string>> = {
  citizen: 'Citizen',
  owner: 'Shopkeeper',
  police: 'Police officer',
  policeChief: 'Police Chief',
  fbi: 'FBI agent',
  fbiHead: 'Bureau Director',
  reporter: 'Reporter',
  clergy: 'Clergy',
  snitch: 'Informant',
  hood: 'Syndicate member',
  lieutenant: 'Lieutenant',
  accountant: 'Accountant',
  lawyer: 'Lawyer',
  judge: 'Judge',
  da: 'Prosecutor',
  mayor: 'Mayor',
};

export function WitnessStatusBadge({ status }: { status: WitnessTestimonyStatus }) {
  return (
    <span className={`pill witness-status-pill is-${status.kind}`}>
      {status.label}
    </span>
  );
}

interface Props {
  world: WorldState;
  viewer: ID;
  crimes: CrimeRecord[];
  canInquire: boolean;
  canHit: boolean;
  investigationStatus: (crimeId: ID) => string | null;
  onInquiry: (crimeId: ID) => void;
  onBribeOfficer: (personId: ID) => void;
  onPlanHit: (personId: ID) => void;
  onBribeCitizen?: (personId: ID) => void;
  onPressureCitizen?: (personId: ID) => void;
  onIntimidateSite?: (buildingId: ID) => void;
  onViewSite?: (buildingId: ID) => void;
}

/** The lawyer's view of a file, rather than the simulation's incident record. */
export function PoliceCaseFiles({ world: w, viewer, crimes, canInquire, canHit,
  investigationStatus, onInquiry, onBribeOfficer, onPlanHit, onBribeCitizen, onPressureCitizen, onIntimidateSite, onViewSite }: Props) {
  const [openId, setOpenId] = useState<ID | null>(null);
  const [picked, setPicked] = useState<ID | null>(null);
  const open = openId == null ? undefined : crimes.find(c => c.id === openId);
  return <Panel title="Police and Bureau files">
    {!crimes.length ? <Empty>No reported police files against your gang.</Empty> : crimes.slice(-16).map(crime => {
      const view = policeCaseView(w, crime, viewer), file = crime.police;
      const officer = crime.investigatorId == null ? undefined : w.people[crime.investigatorId];
      const status = investigationStatus(crime.id), reviewing = status != null;
      const site = crime.buildingId != null ? w.buildings?.[crime.buildingId] : undefined;
      const knownSite = site && buildingMapIntel(site, viewer).siteKnown ? site : undefined;
      const siteLabel = knownSite
        ? (w.lots?.[knownSite.lotId] && w.blocks?.[knownSite.blockId] ? buildingName(w, knownSite.id) : knownSite.typeId)
        : null;
      const shopkeeper = knownSite ? knownShopkeeper(w, knownSite, viewer) : null;
      return <article key={crime.id} className="police-file police-file-open" aria-label={`Case file ${crime.id}`}
        onClick={() => { setOpenId(crime.id); setPicked(null); }}>
        <div className="row between tiny">
          <b>#{crime.id} · {view.title}</b>
          <Pill kind={view.disclosed && file?.stage === 'closed' ? 'good' : 'warn'}>{view.disclosed || view.suspectName
            ? file?.agency === 'fbi' ? 'FBI' : 'Police' : 'Authorities'}</Pill>
        </div>
        <div className="tiny">{view.status}</div>
        {knownSite && siteLabel && (
          <div className="row wrap tiny" style={{ gap: 5, marginTop: 3 }} onClick={e => e.stopPropagation()}>
            <span style={{ flex: 1 }}>
              Site: <b>{siteLabel}</b>
              {shopkeeper ? (
                <>
                  {' · Owner: '}
                  <b className={shopkeeper.status === 'dead' ? 'witness-name-deceased' : undefined}>
                    {shopkeeper.name}
                  </b>
                  {shopkeeper.status === 'dead' ? ' (deceased)' : ''}
                </>
              ) : null}
            </span>
            {onViewSite && (
              <button type="button" className="btn sm" onClick={() => onViewSite(knownSite.id)}>
                View site
              </button>
            )}
            {shopkeeper && shopkeeper.status === 'active' && onBribeCitizen && (
              <button type="button" className="btn sm" disabled={!canHit} onClick={() => onBribeCitizen(shopkeeper.id)}>
                Bribe owner
              </button>
            )}
            {shopkeeper && shopkeeper.status === 'active' && onIntimidateSite && (
              (knownSite.protection?.gangId === viewer && knownSite.protection.refusing) ||
              !!knownSite.extortRefusedBy?.includes(viewer)
            ) && (
              <button type="button" className="btn sm" disabled={!canHit} onClick={() => onIntimidateSite(knownSite.id)}>
                Intimidate
              </button>
            )}
            {shopkeeper && shopkeeper.status === 'active' && (
              <button type="button" className="btn sm danger" disabled={!canHit} onClick={() => onPlanHit(shopkeeper.id)}>
                Plan hit
              </button>
            )}
          </div>
        )}
        {view.disclosed && view.witnessSummary.length > 0 && (
          <div className="tiny witness-tally">
            Witnesses: {formatWitnessTally(view.witnessCounts)}
          </div>
        )}
        {view.reason && <div className="muted tiny">{view.reason}</div>}
        <div className="muted tiny">{view.suspectName ? `Named suspect: ${view.suspectName}`
          : view.disclosed ? 'No offender has been identified.' : 'Suspect details require a file inquiry.'}</div>
        {view.disclosed && officer ? <div className="row wrap tiny" style={{ gap: 5, marginTop: 4 }}>
          <span style={{ flex: 1 }}>Lead officer: {officer.name}{officer.employedBy === viewer ? ' · on your payroll' : ''}</span>
          {officer.role === 'police' && <button className="btn sm" disabled={!canInquire}
            onClick={e => { e.stopPropagation(); onBribeOfficer(officer.id); }}>Bribe</button>}
          <button className="btn sm danger" disabled={!canHit} onClick={e => { e.stopPropagation(); onPlanHit(officer.id); }}>Plan hit</button>
        </div> : <div className="row wrap tiny" style={{ gap: 5, marginTop: 4 }}>
          <span style={{ flex: 1 }}>{view.disclosed ? 'An investigator has not been assigned.' : 'File contents not disclosed.'}</span>
          {!view.disclosed && <button className="btn sm" disabled={!canInquire || reviewing}
            onClick={e => { e.stopPropagation(); onInquiry(crime.id); }}>{reviewing ? 'Investigation in progress' : 'Ask lawyer to investigate'}</button>}
        </div>}
        {reviewing && <div className="muted tiny" style={{ marginTop: 4 }}>{status}</div>}
        {view.disclosed && <>
          {officer?.publicService && <div className="muted tiny">Investigator record: {officer.publicService.casesHandled} case(s), {officer.publicService.mistakes} recorded error(s), integrity {officer.publicService.integrity}/100.</div>}
          <dl className="police-file-facts tiny">
            {file?.suspectId != null && <><dt>Identification</dt><dd>{Math.round(file.identityConfidence)}% confidence</dd></>}
            {file?.warrantAt != null && <><dt>Warrant</dt><dd>{file.suspectId != null && activeWarrants(w, file.suspectId).some(c => c.id === crime.id)
              ? file.warrantExpiresAt != null ? `Expires: ${lawDeadline(w, file.warrantExpiresAt)}` : 'Outstanding until served or withdrawn'
              : 'No active warrant'}</dd></>}
            {view.prosecutorId != null && <><dt>Prosecutor</dt><dd>{w.people[view.prosecutorId]?.name ?? 'Assignment pending'}</dd></>}
            {view.prosecutorDecision && <><dt>Charging review</dt><dd>{({ pending: 'Decision pending', investigate: 'Further investigation requested',
              charge: 'Proceed with charges', decline: 'Charges declined' })[view.prosecutorDecision]}</dd></>}
            {file?.reviewDueAt != null && file.prosecutorDecision === 'pending' && <><dt>Decision due</dt><dd>{lawDeadline(w, file.reviewDueAt)}</dd></>}
            {file?.proceduralError && <><dt>Investigative error</dt><dd>{file.proceduralError.correctedAt == null
              ? 'Early scene handling error; independent review pending'
              : `Corrected by ${w.people[file.proceduralError.correctedBy ?? -1]?.name ?? 'a supervisor'}`}</dd></>}
            {file?.politicalPressure && <><dt>Political pressure</dt><dd>{w.people[file.politicalPressure.sourceId]?.name ?? 'An official'} delayed the review until {lawDeadline(w, file.politicalPressure.until)}</dd></>}
            {file?.interrogation && <><dt>Detention interview</dt><dd>{w.people[file.interrogation.interviewerId]?.name ?? 'Investigator'} · {{
              'no-comment': 'declined to answer', inconsistent: 'account changed', 'new-lead': 'gave a lead for follow-up',
            }[file.interrogation.outcome]} · {file.interrogation.reliability}% reliability</dd></>}
          </dl>
          <details className="police-file-details" open={view.statements.length > 0} onClick={e => e.stopPropagation()}>
            <summary className="tiny">Statements ({view.statements.length}) · Evidence ({view.evidence.length})</summary>
            {view.statements.length === 0 && <p className="tiny muted">No statements on file.</p>}
            {view.statements.map((statement, i) => {
              const witness = w.people[statement.witnessId];
              const wStatus = witnessTestimonyStatus(w, viewer, statement.witnessId, {
                crime,
                court: view.court,
                statement,
              });
              const isDisclosedCivilian =
                (view.disclosed || view.court?.knowsWitnesses) &&
                !!witness &&
                !['police', 'fbi'].includes(witness.role);
              const canActOnWitness = isDisclosedCivilian && wStatus.kind === 'testifying';
              const showLocationOnly =
                isDisclosedCivilian &&
                witness.status === 'active' &&
                (wStatus.kind === 'changed' || wStatus.kind === 'withdrawn');
              return <div className="police-statement tiny" key={`${statement.witnessId}-${i}`}>
                <div className="row wrap" style={{ gap: 6, alignItems: 'center' }}>
                  <b className={wStatus.kind === 'deceased' ? 'witness-name-deceased' : undefined}>
                    {view.disclosed || view.court?.knowsWitnesses ? witness?.name ?? `Witness ${i + 1}` : `Statement ${i + 1}`}
                  </b>
                  <WitnessStatusBadge status={wStatus} />
                </div>
                <div>
                  {OBSERVATION_LABELS[statement.observation]} · {Math.round(statement.confidence)}% confidence
                  {statement.interviewedAt == null && <span> · interview pending</span>}
                </div>
                {statement.description && <div className="muted">{statement.description}</div>}
                {canActOnWitness && witness && (
                  <div className="row wrap" style={{ gap: 4, marginTop: 3 }}>
                    {onBribeCitizen && (
                      <button type="button" className="btn sm" disabled={!canHit} onClick={() => onBribeCitizen(witness.id)}>
                        Bribe
                      </button>
                    )}
                    {onPressureCitizen && (
                      <button type="button" className="btn sm" disabled={!canHit} onClick={() => onPressureCitizen(witness.id)}>
                        Pressure
                      </button>
                    )}
                    <span className="pill tiny" data-testid="witness-location">{hitLocationPill(w, witness.id)}</span>
                    <button type="button" className="btn sm danger" disabled={!canHit} onClick={() => onPlanHit(witness.id)}>
                      Plan hit
                    </button>
                  </div>
                )}
                {showLocationOnly && witness && (
                  <div className="row wrap" style={{ gap: 4, marginTop: 3 }}>
                    <span className="pill tiny" data-testid="witness-location">{hitLocationPill(w, witness.id)}</span>
                  </div>
                )}
              </div>;
            })}
            {view.evidence.map((evidence, i) => <div className="police-statement tiny" key={`${evidence.kind}-${i}`}>
              <b>{evidence.kind}</b> · {evidence.note}
            </div>)}
          </details>
        </>}
      </article>;
    })}
    <Hint>Click a file to choose an officer, a prosecutor or a juror. The lawyer buys officials; a crew buys or silences jurors.</Hint>
    {open && <CaseDesk world={w} viewer={viewer} crime={open} canInquire={canInquire} canHit={canHit}
      picked={picked} onPick={setPicked} onClose={() => setOpenId(null)}
      onInquiry={onInquiry} onBribeOfficer={onBribeOfficer} onPlanHit={onPlanHit}
      onBribeCitizen={onBribeCitizen} onPressureCitizen={onPressureCitizen} onViewSite={onViewSite} />}
  </Panel>;
}

function CaseDesk({ world: w, viewer, crime, canInquire, canHit, picked, onPick, onClose,
  onInquiry, onBribeOfficer, onPlanHit, onBribeCitizen, onPressureCitizen, onViewSite }: {
  world: WorldState; viewer: ID; crime: CrimeRecord; canInquire: boolean; canHit: boolean;
  picked: ID | null; onPick: (id: ID) => void; onClose: () => void;
  onInquiry: (crimeId: ID) => void; onBribeOfficer: (personId: ID) => void;
  onPlanHit: (personId: ID) => void; onBribeCitizen?: (personId: ID) => void;
  onPressureCitizen?: (personId: ID) => void; onViewSite?: (buildingId: ID) => void;
}) {
  const view = policeCaseView(w, crime, viewer);
  const file = crime.police;
  const court = view.court;
  const lead = view.disclosed && crime.investigatorId != null ? w.people[crime.investigatorId] : undefined;
  const assignedDa = view.disclosed && view.prosecutorId != null ? w.people[view.prosecutorId] : undefined;
  const assignedJudge = court ? w.people[court.judgeId] : undefined;
  const jurorsKnown = !!court?.knowsJurors;
  const jurors = jurorsKnown ? court!.jurorIds.map(id => w.people[id]).filter((p): p is Person => !!p) : [];
  const chosen = picked == null ? undefined : w.people[picked];
  const official = chosen && ['police', 'da', 'judge', 'policeChief', 'mayor'].includes(chosen.role);
  const charging = file?.prosecutorDecision ? ({ pending: 'Decision pending', investigate: 'Further investigation requested',
    charge: 'Proceed with charges', decline: 'Charges declined' })[file.prosecutorDecision] : undefined;
  const charged = file?.prosecutorDecision === 'charge' || !!court;
  const bribeEffect = !chosen ? ''
    : chosen.role === 'da' && !charged ? 'He will sit on this case and your man will be released.'
    : chosen.role === 'da' && court && !court.knowsWitnesses ? 'He will name the witnesses. A second bribe names the jurors.'
    : chosen.role === 'da' && court && !court.knowsJurors ? 'He will name the jurors.'
    : chosen.role === 'da' ? 'He has already opened the lists. This bribe buys nothing more.'
    : chosen.role === 'judge' && court ? 'He will hear this case, and the prosecution will be weakened.'
    : chosen.role === 'police' ? 'A bought lead officer weakens the prosecution.'
    : 'A crew bribe. A bought juror helps the defence.';
  const site = crime.buildingId != null ? w.buildings?.[crime.buildingId] : undefined;
  const knownSite = site && buildingMapIntel(site, viewer).siteKnown ? site : undefined;
  const siteLabel = knownSite
    ? (w.lots?.[knownSite.lotId] && w.blocks?.[knownSite.blockId] ? buildingName(w, knownSite.id) : knownSite.typeId)
    : null;
  const shopkeeper = knownSite ? knownShopkeeper(w, knownSite, viewer) : null;
  return <Modal title={`#${crime.id} · ${view.title}`} kicker="Case desk" onClose={onClose} width={640}
    footer={<button className="btn" onClick={onClose}>Close</button>}>
    <dl className="police-file-facts tiny">
      <dt>Where it stands</dt><dd>{view.status}</dd>
      {knownSite && siteLabel && <>
        <dt>Premises</dt>
        <dd>
          {siteLabel}{shopkeeper ? ` · Proprietor: ${shopkeeper.name}` : ''}
          {onViewSite && <> · <button type="button" className="btn sm" onClick={() => { onClose(); onViewSite(knownSite.id); }}>View site</button></>}
        </dd>
      </>}
      {view.suspectName && <><dt>Named suspect</dt><dd>{view.suspectName}</dd></>}
      {charging && <><dt>Charging</dt><dd>{charging}</dd></>}
      {court && <><dt>Court</dt><dd>{{ awaiting: 'Awaiting hearing', onTrial: 'Hearing in progress', appealing: 'Appeal pending',
        acquitted: 'Acquitted', convicted: 'Convicted', dismissed: 'Dismissed' }[court.status]}{court.trialAt != null && ['awaiting', 'onTrial'].includes(court.status) ? ` · hearing ${lawDeadline(w, court.trialAt)}` : ''}</dd></>}
      {file?.reviewDueAt != null && file.prosecutorDecision === 'pending' && <><dt>Decision due</dt><dd>{lawDeadline(w, file.reviewDueAt)}</dd></>}
      {file?.warrantAt != null && <><dt>Warrant</dt><dd>{file.suspectId != null && activeWarrants(w, file.suspectId).some(c => c.id === crime.id) ? 'Outstanding' : 'None active'}</dd></>}
    </dl>
    {view.reason && <div className="muted tiny" style={{ marginBottom: 8 }}>{view.reason}</div>}
    {!view.disclosed && <button className="btn sm" disabled={!canInquire} onClick={() => onInquiry(crime.id)}>Ask lawyer to investigate</button>}

    <h4 className="tiny" style={{ margin: '12px 0 4px' }}>Police</h4>
    <Slot person={lead} empty={view.disclosed ? 'No lead officer assigned.' : '—  The lawyer has not opened this file.'}
      picked={picked} onPick={onPick} tag={lead?.bribedBy === viewer ? 'bought' : lead?.employedBy === viewer ? 'on payroll' : ''} />

    <h4 className="tiny" style={{ margin: '12px 0 4px' }}>Prosecutor</h4>
    <Slot person={assignedDa} empty="—  No prosecutor assigned."
      picked={picked} onPick={onPick} tag={assignedDa?.bribedBy === viewer ? 'bought' : ''} />

    <h4 className="tiny" style={{ margin: '12px 0 4px' }}>Judge</h4>
    <Slot person={court ? assignedJudge : undefined} empty="—  No judge until charges are filed."
      picked={picked} onPick={onPick} tag={court?.judgeBribed ? 'bought' : ''} />

    <h4 className="tiny" style={{ margin: '12px 0 4px' }}>Witnesses</h4>
    {!view.disclosed && !court?.knowsWitnesses ? <Slot empty="—  Names come with the file." />
      : view.statements.length === 0 ? <Slot empty="—  No witnesses on file." />
      : <div className="case-slots">{view.statements.map((s, i) => {
          const person = w.people[s.witnessId];
          const wStatus = witnessTestimonyStatus(w, viewer, s.witnessId, { crime, court, statement: s });
          return <Slot key={`${s.witnessId}-${i}`} person={person} picked={picked} onPick={onPick}
            deceased={wStatus.kind === 'deceased'}
            badge={<WitnessStatusBadge status={wStatus} />} />;
        })}</div>}

    <h4 className="tiny" style={{ margin: '12px 0 4px' }}>Jury</h4>
    {!court ? <Slot empty="—  No jury until charges are filed." />
      : !jurorsKnown ? <div className="case-slots">{Array.from({ length: 6 }, (_, i) =>
          <Slot key={i} empty="—  Not disclosed." />)}</div>
      : <div className="case-slots">{jurors.map(p => <Slot key={p.id} person={p} picked={picked} onPick={onPick}
          deceased={p.status === 'dead'}
          tag={court.bribedJurorIds?.includes(p.id) ? 'Bought / Friendly' : ''} />)}</div>}

    {chosen && (() => {
      const chosenIsJuror = !!court?.jurorIds.includes(chosen.id);
      const chosenStatements = view.statements.filter(s => s.witnessId === chosen.id);
      const chosenIsWitness = !official && !chosenIsJuror && (chosenStatements.length > 0 || !!court?.witnessIds.includes(chosen.id));
      const chosenWitnessStatus = chosenIsWitness
        ? witnessTestimonyStatus(w, viewer, chosen.id, {
            crime,
            court,
            statement: chosenStatements.find(s => !s.withdrawn) ?? chosenStatements[chosenStatements.length - 1],
          })
        : null;
      return <div style={{ marginTop: 12 }}>
        <div className="muted tiny" style={{ marginBottom: 6 }}>{bribeEffect}</div>
        <div className="row wrap tiny" style={{ gap: 6, alignItems: 'center' }}>
          <b className={chosen.status === 'dead' ? 'witness-name-deceased' : undefined} style={{ flex: 1 }}>
            {chosen.name}{official ? ` · ${money(bribePrice(w, chosen, viewer))}` : ''}
          </b>
          {chosenWitnessStatus && <WitnessStatusBadge status={chosenWitnessStatus} />}
          {chosen.status === 'dead' ? null : official ? (
            <>
              <button className="btn sm" disabled={!canInquire} onClick={() => { onClose(); onBribeOfficer(chosen.id); }}>Bribe</button>
              <button className="btn sm danger" disabled={!canHit} onClick={() => { onClose(); onPlanHit(chosen.id); }}>Plan hit</button>
            </>
          ) : chosenWitnessStatus && chosenWitnessStatus.kind !== 'testifying' ? null : (
            <>
              <button className="btn sm" disabled={!canHit || !onBribeCitizen} onClick={() => { onClose(); onBribeCitizen?.(chosen.id); }}>Bribe</button>
              {onPressureCitizen && isDisclosedActionableWitness(w, viewer, chosen.id) && (
                <button className="btn sm" disabled={!canHit} onClick={() => { onClose(); onPressureCitizen(chosen.id); }}>Pressure</button>
              )}
              <button className="btn sm danger" disabled={!canHit} onClick={() => { onClose(); onPlanHit(chosen.id); }}>Plan hit</button>
            </>
          )}
        </div>
      </div>;
    })()}
  </Modal>;
}

function Slot({ person, empty, picked, onPick, tag, badge, deceased }: {
  person?: Person; empty?: string; picked?: ID | null; onPick?: (id: ID) => void; tag?: string; badge?: ReactNode; deceased?: boolean;
}) {
  if (!person) return <div className="case-slot empty">{empty ?? '—'}</div>;
  return <button type="button" className={`case-slot${picked === person.id ? ' selected' : ''}`}
    aria-pressed={picked === person.id} onClick={() => onPick?.(person.id)}>
    <span className={deceased ? 'witness-name-deceased' : undefined}>{person.name}</span>
    {badge ?? (tag && <span className="muted">{tag}</span>)}
  </button>;
}

export function CourtCaseWitnessSection({
  world: w,
  viewer,
  court,
  canHit,
  canBribeOfficial = false,
  onBribeCitizen,
  onPressureCitizen,
  onBribeOfficial,
  onPlanHit,
  onViewSite,
}: {
  world: WorldState;
  viewer: ID;
  court: CourtCase;
  canHit: boolean;
  canBribeOfficial?: boolean;
  onBribeCitizen: (personId: ID) => void;
  onPressureCitizen: (personId: ID) => void;
  onBribeOfficial?: (personId: ID) => void;
  onPlanHit: (personId: ID) => void;
  onViewSite?: (buildingId: ID) => void;
}) {
  const sourceCrime =
    court.sourceCrimeId != null ? (w.crimes ?? []).find(cr => cr.id === court.sourceCrimeId) : undefined;
  const companionCrimes = (court.companionCrimeIds ?? [])
    .map(cid => (w.crimes ?? []).find(cr => cr.id === cid))
    .filter((cr): cr is CrimeRecord => !!cr);
  const linkedCrimes = [sourceCrime, ...companionCrimes].filter((cr): cr is CrimeRecord => !!cr);
  const disclosedCrimes = linkedCrimes.filter(cr => policeFileDisclosed(w, cr, viewer));
  if (!court.knowsWitnesses && disclosedCrimes.length === 0) return null;

  const now = campaignMinute(w);
  const visibleCrimes = court.knowsWitnesses ? linkedCrimes : disclosedCrimes;
  const seen = new Set<ID>();
  const witnessIds: ID[] = [];
  const pushId = (id: ID | undefined) => {
    if (id == null || seen.has(id)) return;
    seen.add(id);
    witnessIds.push(id);
  };

  if (court.knowsWitnesses) {
    for (const id of court.witnessIds) pushId(id);
    for (const id of court.bribedWitnessIds ?? []) pushId(id);
    for (const id of court.silencedWitnessIds ?? []) pushId(id);
    pushId(court.statesWitnessId);
  }
  for (const cr of visibleCrimes) {
    for (const s of cr.police?.statements ?? []) {
      if (s.reportedAt != null && s.reportedAt <= now) {
        pushId(s.witnessId);
      }
    }
  }

  const allSites = Object.values(w.buildings ?? {});
  const rows = witnessIds.map(wid => {
    let matchedCrime: CrimeRecord | undefined;
    const ws: WitnessStatement[] = [];
    for (const cr of visibleCrimes) {
      for (const s of cr.police?.statements ?? []) {
        if (s.witnessId === wid && s.reportedAt != null && s.reportedAt <= now) {
          if (!matchedCrime) matchedCrime = cr;
          ws.push(s);
        }
      }
    }
    const repStatement = ws.find(s => !s.withdrawn) ?? ws[ws.length - 1];
    const status = witnessTestimonyStatus(w, viewer, wid, {
      crime: matchedCrime ?? sourceCrime,
      court,
      statement: repStatement,
    });
    const person = w.people?.[wid];
    const shop = allSites.find(b => b.ownerPersonId === wid && b.state !== 'destroyed');
    const knownShop = shop && buildingMapIntel(shop, viewer).siteKnown ? shop : undefined;
    const roleLabel =
      court.statesWitnessId === wid
        ? "State's Witness"
        : knownShop
          ? w.lots?.[knownShop.lotId] && w.blocks?.[knownShop.blockId]
            ? placeName(w, knownShop)
            : BUILDING_BY_ID[knownShop.typeId]?.name ?? knownShop.typeId
          : person
            ? WITNESS_ROLE_LABELS[person.role] ?? person.role
            : 'Witness';
    return {
      witnessId: wid,
      person,
      name: person?.name ?? `Witness #${wid}`,
      role: person?.role ?? 'citizen',
      roleLabel,
      knownShopId: knownShop?.id ?? null,
      status,
    };
  });

  const counts = summarizeWitnessStatuses(rows);

  return (
    <div className="tiny" style={{ marginTop: 5 }}>
      <div className="row between wrap" style={{ gap: 6 }}>
        <b>Witnesses ({rows.length === 0 ? 'none on file' : formatWitnessTally(counts)})</b>
      </div>
      {rows.map(row => {
        const isOfficialOfficer = row.role === 'police' || row.role === 'fbi';
        const showActions =
          row.status.kind === 'testifying' && ['awaiting', 'onTrial'].includes(court.status);
        return (
          <div
            key={row.witnessId}
            className="row wrap"
            style={{ gap: 5, marginTop: 4, alignItems: 'center' }}
          >
            <span style={{ flex: 1, minWidth: 150 }}>
              <b className={row.status.kind === 'deceased' ? 'witness-name-deceased' : undefined}>
                {row.name}
              </b>
              {' · '}
              {row.knownShopId != null && onViewSite ? (
                <button
                  type="button"
                  className="name tiny"
                  onClick={() => onViewSite(row.knownShopId!)}
                  title="Inspect witness premises on street map"
                >
                  {row.roleLabel}
                </button>
              ) : (
                <span className="muted">{row.roleLabel}</span>
              )}
            </span>
            <WitnessStatusBadge status={row.status} />
            {showActions && !isOfficialOfficer && (
              <>
                <button
                  type="button"
                  className="btn sm"
                  disabled={!canHit}
                  onClick={() => onBribeCitizen(row.witnessId)}
                >
                  Bribe
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled={!canHit}
                  onClick={() => onPressureCitizen(row.witnessId)}
                >
                  Pressure
                </button>
                <button
                  type="button"
                  className="btn sm danger"
                  disabled={!canHit}
                  onClick={() => onPlanHit(row.witnessId)}
                >
                  Plan hit
                </button>
              </>
            )}
            {showActions && isOfficialOfficer && (
              <>
                {row.role === 'police' && onBribeOfficial && (
                  <button
                    type="button"
                    className="btn sm"
                    disabled={!canBribeOfficial}
                    onClick={() => onBribeOfficial(row.witnessId)}
                  >
                    Bribe
                  </button>
                )}
                <button
                  type="button"
                  className="btn sm danger"
                  disabled={!canHit}
                  onClick={() => onPlanHit(row.witnessId)}
                >
                  Plan hit
                </button>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
