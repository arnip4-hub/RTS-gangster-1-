import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { useGame } from '../src/app/store';
import { Sim } from '../src/sim/sim';
import type { CourtCase, CrimeRecord, Person, PoliceFile, WorldState } from '../src/sim/types';
import { registerDialogHost, unregisterDialogHost } from '../src/ui/DialogFrame';
import { HitPlanModal } from '../src/ui/HitPlanModal';
import { LawyerTab } from '../src/ui/organizer/LawyerTab';
import { CourtCaseWitnessSection, PoliceCaseFiles } from '../src/ui/PoliceCasePanel';
import {
  activeWarrants,
  lawDeadline,
  personWantedLabel,
  policeCaseView,
  policeFileDisclosed,
  witnessTestimonyStatus,
} from '../src/ui/policeCaseView';

function fixture() {
  const person = (id: number, name: string, role: Person['role'], gangId: number | null) =>
    ({ id, name, role, gangId, status: 'active', wanted: 0, employedBy: null, bribedBy: null } as Person);
  const file: PoliceFile = { agency: 'police', stage: 'investigating', openedAt: 500,
    pos: { x: 20, y: 30 }, identityConfidence: 0, nextReviewAt: 630, lastLeadAt: 550,
    statements: [{ witnessId: 4, observation: 'description', confidence: 45, reliability: 70,
      observedAt: 500, reportedAt: 510, description: 'A tall figure in a dark coat.' }],
    evidence: [{ kind: 'scene', strength: 10, collectedAt: 550, note: 'Recovered cartridge at the scene.' }],
  };
  const crime: CrimeRecord = { id: 1, week: 1, gangId: 1, perpetratorId: 1, kind: 'kill',
    buildingId: null, victimId: null, witnesses: [4], arrestRisk: .8, reported: true, reportedAt: 510,
    investigatorId: 3, police: file };
  const w = { options: { continuousTime: true }, week: 1, minute: 600, crimes: [crime], cases: {},
    people: { 1: person(1, 'Actual culprit', 'hood', 1), 2: person(2, 'Named suspect', 'hood', 1),
      3: person(3, 'Assigned officer', 'police', null), 4: person(4, 'Hidden witness', 'citizen', null),
      5: person(5, 'District attorney', 'da', null), 6: person(6, 'Other officer', 'police', null) },
  } as unknown as WorldState;
  return { w, crime, file };
}
function render(w: WorldState, crime: CrimeRecord) {
  return renderToStaticMarkup(createElement(PoliceCaseFiles, { world: w, viewer: 1, crimes: [crime], canInquire: true,
    canHit: true, investigationStatus: () => null, onInquiry() {}, onBribeOfficer() {}, onPlanHit() {} }));
}

describe('RTS police file presentation', () => {
  it('does not turn the actual culprit into a named suspect, even after a file inquiry', () => {
    const { w, crime, file } = fixture();
    expect(policeCaseView(w, crime, 1).suspectName).toBeNull();
    expect(render(w, crime)).not.toContain('Actual culprit');
    file.disclosureKnown = true;
    const view = policeCaseView(w, crime, 1);
    expect(view.status).toContain('offender unidentified');
    expect(view.suspectName).toBeNull();
    expect(render(w, crime)).not.toContain('Actual culprit');
  });

  it('discloses the police identification rather than silently substituting ground truth', () => {
    const { w, crime, file } = fixture();
    file.suspectId = 2; file.identityConfidence = 65;
    file.prosecutorId = 5; file.prosecutorDecision = 'investigate';
    expect(render(w, crime)).not.toContain('Named suspect');
    expect(render(w, crime)).not.toContain('Recovered cartridge');
    expect(render(w, crime)).not.toContain('Assigned officer');
    expect(render(w, crime)).not.toContain('District attorney');
    expect(render(w, crime)).not.toContain('Hidden witness');
    file.disclosureKnown = true;
    const html = render(w, crime);
    expect(html).toContain('Named suspect');
    expect(html).not.toContain('Actual culprit');
    expect(html).toContain('Assigned officer');
    expect(html).toContain('Recovered cartridge');
    expect(html).toContain('Further investigation requested');
    // A lawyer who opened the police file learns the source of a reported statement.
    expect(html).toContain('Hidden witness');
  });

  it('does not reveal future reports or observations before police receive them', () => {
    const { w, crime, file } = fixture(); file.disclosureKnown = true;
    file.statements[0].reportedAt = 700;
    file.evidence[0].collectedAt = 700;
    expect(policeCaseView(w, crime, 1).statements).toEqual([]);
    expect(policeCaseView(w, crime, 1).evidence).toEqual([]);
    w.minute = 700;
    expect(policeCaseView(w, crime, 1).statements).toHaveLength(1);
    expect(policeCaseView(w, crime, 1).evidence).toHaveLength(1);
  });

  it('only a paid officer assigned to the file grants access', () => {
    const { w, crime } = fixture(); w.people[6].employedBy = 1;
    expect(policeFileDisclosed(w, crime, 1)).toBe(false);
    w.people[3].employedBy = 1;
    expect(policeFileDisclosed(w, crime, 1)).toBe(true);
    expect(policeFileDisclosed(w, crime, 2)).toBe(false);
  });

  it('does not let an unreceived statement change the known description or incident title', () => {
    const { w, crime, file } = fixture(); file.disclosureKnown = true; file.evidence = [];
    file.statements[0].observation = 'sound';
    file.statements.push({ witnessId: 4, observation: 'face', confidence: 80, reliability: 80,
      observedAt: 500, reportedAt: 700 });
    expect(policeCaseView(w, crime, 1).title).toBe('Reported disturbance');
    expect(policeCaseView(w, crime, 1).status).toBe('Offender unidentified');
    w.minute = 700;
    expect(policeCaseView(w, crime, 1).title).toBe('kill');
    expect(policeCaseView(w, crime, 1).status).toContain('Description only');
  });

  it('shows a public warrant without exposing statements or officer identities', () => {
    const { w, crime, file } = fixture();
    file.suspectId = 2; file.stage = 'wanted'; file.warrantAt = 590;
    const html = render(w, crime);
    expect(html).toContain('Named suspect');
    expect(html).toContain('Arrest warrant');
    expect(html).not.toContain('Hidden witness');
    expect(html).not.toContain('Assigned officer');
    expect(html).not.toContain('Recovered cartridge');
  });

  it('uses actual active warrants rather than stale numerical heat in RTS mode', () => {
    const { w, file } = fixture(); w.people[1].wanted = 100;
    expect(personWantedLabel(w, w.people[1])).toBe('No active warrant');
    file.suspectId = 2; file.stage = 'wanted'; file.warrantAt = 590; file.warrantExpiresAt = 650;
    expect(personWantedLabel(w, w.people[2])).toBe('Arrest warrant');
    expect(activeWarrants(w, 1)).toEqual([]);
    w.minute = 651;
    expect(personWantedLabel(w, w.people[2])).toBe('No active warrant');
    w.options.continuousTime = false;
    expect(personWantedLabel(w, w.people[1])).toBe('Wanted 100');
  });

  it('shows the known defendant after charging without exposing undisclosed evidence', () => {
    const { w, crime } = fixture();
    w.cases[7] = { id: 7, sourceCrimeId: 1, defendantId: 2, gangId: 1, daId: 5, status: 'awaiting' } as CourtCase;
    const view = policeCaseView(w, crime, 1);
    expect(view.suspectName).toBe('Named suspect');
    expect(view.prosecutorId).toBe(5);
    expect(view.disclosed).toBe(false);
    expect(view.evidence).toEqual([]);
  });

  it('formats deadlines in the seven-day 24-hour calendar across a week boundary', () => {
    const { w } = fixture(); w.minute = 10050;
    expect(lawDeadline(w, 10140)).toBe('Mon 01:00 · in 1h 30m');
    w.week = 2; w.minute = 60;
    expect(lawDeadline(w, 10140)).toBe('due now');
  });

  it('shows known site and proprietor actions on building cases while respecting owner privacy', () => {
    const { w, crime, file } = fixture();
    w.people[7] = { id: 7, name: 'Shop Proprietor', role: 'owner', gangId: null, status: 'active', wanted: 0, employedBy: null, bribedBy: null } as Person;
    (w as { buildings?: Record<number, unknown> }).buildings = {
      10: {
        id: 10,
        typeId: 'bakery',
        cls: 'commercial',
        state: 'trading',
        ownerGangId: null,
        ownerPersonId: 7,
        knowledge: { 1: 1 },
        protection: { gangId: 1, weekly: 80, base: 80, refusing: true, grievance: 0 },
      },
    };
    crime.kind = 'extort';
    crime.buildingId = 10;

    const renderRich = () => renderToStaticMarkup(createElement(PoliceCaseFiles, {
      world: w,
      viewer: 1,
      crimes: [crime],
      canInquire: true,
      canHit: true,
      investigationStatus: () => null,
      onInquiry() {},
      onBribeOfficer() {},
      onPlanHit() {},
      onBribeCitizen() {},
      onPressureCitizen() {},
      onIntimidateSite() {},
      onViewSite() {},
    }));

    // Knowledge < 2: site shown, proprietor name kept private.
    expect(renderRich()).toContain('View site');
    expect(renderRich()).not.toContain('Shop Proprietor');

    // Knowledge >= 2: proprietor and owner actions shown; witness actions appear once disclosed.
    (w.buildings[10].knowledge as Record<number, number>)[1] = 2;
    expect(renderRich()).toContain('Shop Proprietor');
    expect(renderRich()).toContain('Bribe owner');
    expect(renderRich()).toContain('Intimidate');
    expect(renderRich()).not.toContain('Pressure');

    file.disclosureKnown = true;
    expect(renderRich()).toContain('Hidden witness');
    expect(renderRich()).toContain('Pressure');
  });

  it('never leaves #root inert when CaseDesk and HitPlanModal unmount in tree order, and renders HitPlanModal safely on witnesses', () => {
    const root = { inert: false } as unknown as HTMLElement;
    const caseDeskHost = { inert: false } as unknown as HTMLElement;
    const hitPlanHost = { inert: false } as unknown as HTMLElement;

    // 1. Open CaseDesk modal -> #root becomes inert.
    registerDialogHost(caseDeskHost, [root, caseDeskHost]);
    expect(root.inert).toBe(true);
    expect(caseDeskHost.inert).toBe(false);

    // 2. Open HitPlanModal over CaseDesk -> CaseDesk becomes inert, HitPlanModal is active.
    registerDialogHost(hitPlanHost, [root, caseDeskHost, hitPlanHost]);
    expect(root.inert).toBe(true);
    expect(caseDeskHost.inert).toBe(true);
    expect(hitPlanHost.inert).toBe(false);

    // 3. Switching Lawyer -> Lieutenants unmounts CaseDesk FIRST and HitPlanModal SECOND in JSX tree order.
    unregisterDialogHost(caseDeskHost, [root, hitPlanHost]);
    expect(root.inert).toBe(true);
    expect(hitPlanHost.inert).toBe(false);

    unregisterDialogHost(hitPlanHost, [root]);
    expect(root.inert).toBe(false);

    // 4. HitPlanModal renders cleanly for a witness even on partial world state.
    const { w } = fixture();
    (w as unknown as { gangs: Record<number, unknown>; teams: Record<number, unknown>; orders: Record<number, unknown>; buildings: Record<number, unknown> }).gangs = {
      1: { id: 1, teamIds: [10] },
    };
    (w as unknown as { teams: Record<number, unknown> }).teams = {
      10: { id: 10, gangId: 1, name: 'Crew 1', lieutenantId: 1, memberIds: [2], vehicles: {}, weapons: { pistol: 1 } },
    };
    (w as unknown as { orders: Record<number, unknown> }).orders = {};
    (w as unknown as { buildings: Record<number, unknown> }).buildings = {
      99: { id: 99, typeId: 'policeHQ', state: 'trading', lotId: 500 },
    };
    const modalHtml = renderToStaticMarkup(
      createElement(HitPlanModal, {
        world: w,
        gangId: 1,
        targetId: 4,
        onClose() {},
        onChoose() {},
      }),
    );
    expect(modalHtml).toContain('Hit Plan');
    expect(modalHtml).toContain('Hidden witness');
    expect(modalHtml).toContain('Dispatch Hit');
  });

  it('keeps witness names and testimony statuses strictly hidden on undisclosed files and sealed court cases', () => {
    const { w, crime, file } = fixture();
    w.people[8] = {
      id: 8,
      name: 'Second Secret Witness',
      role: 'citizen',
      gangId: null,
      status: 'dead',
      wanted: 0,
      employedBy: null,
      bribedBy: null,
    } as Person;
    file.statements.push({
      witnessId: 8,
      observation: 'face',
      confidence: 85,
      reliability: 80,
      observedAt: 500,
      reportedAt: 515,
    });
    const court: CourtCase = {
      id: 21,
      sourceCrimeId: 1,
      defendantId: 2,
      gangId: 1,
      crime: 'Homicide',
      judgeId: 5,
      daId: 5,
      witnessIds: [4],
      silencedWitnessIds: [8],
      jurorIds: [],
      weeksToTrial: 1,
      status: 'awaiting',
      knowsWitnesses: false,
      knowsJurors: false,
      judgeBribed: false,
      strength: 70,
    };
    w.cases[21] = court;

    const undisclosedView = policeCaseView(w, crime, 1);
    expect(undisclosedView.disclosed).toBe(false);
    expect(undisclosedView.statements).toEqual([]);
    expect(undisclosedView.witnessSummary).toEqual([]);

    const policeHtml = render(w, crime);
    expect(policeHtml).not.toContain('Hidden witness');
    expect(policeHtml).not.toContain('Second Secret Witness');
    expect(policeHtml).not.toContain('Deceased — cannot testify');
    expect(policeHtml).not.toContain('Testifying');

    const courtHtml = renderToStaticMarkup(
      createElement(CourtCaseWitnessSection, {
        world: w,
        viewer: 1,
        court,
        canHit: true,
        onBribeCitizen() {},
        onPressureCitizen() {},
        onPlanHit() {},
      }),
    );
    expect(courtHtml).toBe('');
  });

  it('renders Deceased, Changed testimony, Testimony withdrawn, Missing, and Testifying badges across PoliceCaseFiles and LawyerTab', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 404, citySize: 10, cityLayout: 'classic' });
    const w = sim.world;
    const gang = sim.playerGang;
    const citizens = Object.values(w.people).filter(
      p => p.gangId == null && (p.role === 'citizen' || p.role === 'owner') && p.status === 'active',
    );
    const [wActive, wDead, wBribed, wWithdrawn, wMissing, jurorBought] = citizens;
    wActive.name = 'Arthur ActiveWitness';
    wDead.name = 'Doris DeceasedWitness';
    wDead.status = 'dead';
    wBribed.name = 'Benny BribedWitness';
    wBribed.bribedBy = gang.id;
    wWithdrawn.name = 'Walter WithdrawnWitness';
    wMissing.name = 'Mona MissingWitness';
    wMissing.status = 'kidnapped';
    jurorBought.name = 'Jerome BoughtJuror';

    const defendantId = w.teams[gang.teamIds[0]].lieutenantId;
    const file: PoliceFile = {
      agency: 'police',
      stage: 'charged',
      openedAt: 100,
      pos: { x: 40, y: 40 },
      suspectId: defendantId,
      identityConfidence: 90,
      disclosureKnown: true,
      nextReviewAt: 300,
      lastLeadAt: 150,
      statements: [
        { witnessId: wActive.id, observation: 'face', confidence: 82, reliability: 75, observedAt: 100, reportedAt: 110 },
        { witnessId: wDead.id, observation: 'direct', confidence: 90, reliability: 80, observedAt: 100, reportedAt: 112, withdrawn: true },
        { witnessId: wBribed.id, observation: 'description', confidence: 65, reliability: 70, observedAt: 100, reportedAt: 115 },
        { witnessId: wWithdrawn.id, observation: 'face', confidence: 78, reliability: 72, observedAt: 100, reportedAt: 118, withdrawn: true },
        { witnessId: wMissing.id, observation: 'vehicle', confidence: 60, reliability: 68, observedAt: 100, reportedAt: 120 },
      ],
      evidence: [],
    };
    const crime: CrimeRecord = {
      id: 901,
      week: w.week,
      gangId: gang.id,
      perpetratorId: defendantId,
      kind: 'extort',
      buildingId: null,
      victimId: null,
      witnesses: [wActive.id, wDead.id, wBribed.id, wWithdrawn.id, wMissing.id],
      arrestRisk: 0.7,
      reported: true,
      reportedAt: 110,
      investigatorId: w.policeIds[0],
      police: file,
    };
    w.crimes.push(crime);
    w.minute = Math.max(w.minute, 200);

    const court: CourtCase = {
      id: 501,
      defendantId,
      gangId: gang.id,
      crime: 'Extortion',
      sourceCrimeId: crime.id,
      judgeId: w.judgeIds[0],
      daId: w.daIds[0],
      // Note: killPerson removes dead witnesses from court.witnessIds into silencedWitnessIds;
      // LawyerTab must still display them from sourceCrime / silencedWitnessIds as Deceased!
      witnessIds: [wActive.id, wBribed.id, wMissing.id],
      bribedWitnessIds: [wBribed.id],
      silencedWitnessIds: [wDead.id, wWithdrawn.id],
      jurorIds: [jurorBought.id],
      bribedJurorIds: [jurorBought.id],
      weeksToTrial: 1,
      status: 'awaiting',
      knowsWitnesses: true,
      knowsJurors: true,
      judgeBribed: false,
      strength: 62,
      trialAt: w.minute + 4320,
    };
    w.cases[court.id] = court;

    expect(witnessTestimonyStatus(w, gang.id, wDead.id, { crime, court }).kind).toBe('deceased');
    expect(witnessTestimonyStatus(w, gang.id, wBribed.id, { crime, court }).kind).toBe('changed');
    expect(witnessTestimonyStatus(w, gang.id, wWithdrawn.id, { crime, court }).kind).toBe('withdrawn');
    expect(witnessTestimonyStatus(w, gang.id, wMissing.id, { crime, court }).kind).toBe('missing');
    expect(witnessTestimonyStatus(w, gang.id, wActive.id, { crime, court }).kind).toBe('testifying');

    // 1. Verify PoliceCaseFiles markup & single-active-witness action button counts
    const policeMarkup = renderToStaticMarkup(
      createElement(PoliceCaseFiles, {
        world: w,
        viewer: gang.id,
        crimes: [crime],
        canInquire: true,
        canHit: true,
        investigationStatus: () => null,
        onInquiry() {},
        onBribeOfficer() {},
        onPlanHit() {},
        onBribeCitizen() {},
        onPressureCitizen() {},
      }),
    );
    expect(policeMarkup).toContain('Deceased — cannot testify');
    expect(policeMarkup).toContain('Changed testimony (bribed)');
    expect(policeMarkup).toContain('Testimony withdrawn');
    expect(policeMarkup).toContain('Missing — held captive');
    expect(policeMarkup).toContain('Testifying');
    expect(policeMarkup).toContain('1 testifying · 1 deceased · 1 changed testimony · 1 testimony withdrawn · 1 missing');

    // Only the 1 still-testifying witness row gets a Pressure button (neutralized/deceased witnesses omit it)
    const policePressureButtons = policeMarkup.match(/>Pressure<\/button>/g) ?? [];
    expect(policePressureButtons).toHaveLength(1);

    // Verify deceased-only file has zero Pressure / Plan hit buttons on witness rows
    const deadOnlyCrime: CrimeRecord = {
      ...crime,
      id: 902,
      investigatorId: undefined,
      police: {
        ...file,
        statements: [
          { witnessId: wDead.id, observation: 'direct', confidence: 90, reliability: 80, observedAt: 100, reportedAt: 112 },
        ],
      },
    };
    const deadOnlyMarkup = renderToStaticMarkup(
      createElement(PoliceCaseFiles, {
        world: w,
        viewer: gang.id,
        crimes: [deadOnlyCrime],
        canInquire: true,
        canHit: true,
        investigationStatus: () => null,
        onInquiry() {},
        onBribeOfficer() {},
        onPlanHit() {},
        onBribeCitizen() {},
        onPressureCitizen() {},
      }),
    );
    expect(deadOnlyMarkup).toContain('Doris DeceasedWitness');
    expect(deadOnlyMarkup).toContain('Deceased — cannot testify');
    expect(deadOnlyMarkup).not.toContain('>Pressure</button>');
    expect(deadOnlyMarkup).not.toContain('>Plan hit</button>');

    // 2. Verify full LawyerTab markup (Legal Proceedings trial card + Juror Bought / Friendly pill)
    const prevInitialSim = useGame.getInitialState().sim;
    const prevSim = useGame.getState().sim;
    useGame.setState({ sim });
    Object.assign(useGame.getInitialState(), useGame.getState());
    try {
      const lawyerMarkup = renderToStaticMarkup(createElement(LawyerTab));
      expect(lawyerMarkup).toContain('Arthur ActiveWitness');
      expect(lawyerMarkup).toContain('Doris DeceasedWitness');
      expect(lawyerMarkup).toContain('Benny BribedWitness');
      expect(lawyerMarkup).toContain('Walter WithdrawnWitness');
      expect(lawyerMarkup).toContain('Mona MissingWitness');
      expect(lawyerMarkup).toContain('Deceased — cannot testify');
      expect(lawyerMarkup).toContain('Changed testimony (bribed)');
      expect(lawyerMarkup).toContain('Testimony withdrawn');
      expect(lawyerMarkup).toContain('Missing — held captive');
      expect(lawyerMarkup).toContain('Witnesses (1 testifying · 1 deceased · 1 changed testimony · 1 testimony withdrawn · 1 missing)');
      expect(lawyerMarkup).toContain('Bought / Friendly');
    } finally {
      useGame.setState({ sim: prevSim });
      useGame.getInitialState().sim = prevInitialSim;
    }
  });

  it('defines framed 32px/34px primary close buttons and 26-28px secondary HUD close buttons in CSS', () => {
    const stylesBarrel = readFileSync('src/styles.css', 'utf8');
    const stylesCss = stylesBarrel.replace(/@import\s+['"]([^'"]+)['"]\s*;/g, (_m, sub) =>
      readFileSync(`src/${sub.replace(/^\.\//, '')}`, 'utf8'),
    );
    const interfaceCss = readFileSync('src/ui/interface.css', 'utf8');
    expect(stylesCss).toContain('.jobcard .head .sheet-close');
    expect(stylesCss).toContain('.right-sheet .rs-head .sheet-close');
    expect(stylesCss).toContain('width: 32px;');
    expect(stylesCss).toContain('width: 34px;');
    expect(stylesCss).toContain('.order-list .x');
    expect(stylesCss).toContain('width: 26px;');
    expect(interfaceCss).toContain('.building-dispatch-close');
    expect(interfaceCss).toContain('width: 28px;');
    expect(interfaceCss).toContain('width:22px;');
  });
});
