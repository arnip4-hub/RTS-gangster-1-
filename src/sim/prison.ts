import { campaignMinute, FULL_DAY_MINUTES } from './calendar';
import { addCaseEvidence, caseEvidenceStrength, ensurePoliceFile, refreshCaseIdentity } from './caseEvidence';
import { availableOfficial } from './courtOfficials';
import { buildingList, peopleList } from './entityLists';
import { addMessage, addNews, recordCrime } from './events';
import { killPerson } from './execution';
import { payCash } from './finances';
import type { Rng } from './rng';
import { availableSpecialist } from './specialists';
import { specialistJobActive } from './specialistJobs';
import { recordSqueal } from './squealers';
import { defect } from './systems/economy';
import type { CourtCase, CrimeRecord, Gang, ID, Person, WorldState } from './types';
import { buildingDoor, ownedBuildings } from './world';

export const PRISON_NAMES = ['County Jail', 'State Penitentiary'] as const;
export const COMMISSARY_HOOD_WEEKLY = 75;
export const COMMISSARY_LT_WEEKLY = 160;

const contactFee = 150;
const protectionFee = 500;
const attackFee = 650;
const bossAttackFee = 2500;

export function prisonCommissaryWeeklyCost(person: Pick<Person, 'role'>): number {
  return person.role === 'lieutenant' || person.role === 'lawyer' || person.role === 'accountant'
    ? COMMISSARY_LT_WEEKLY
    : COMMISSARY_HOOD_WEEKLY;
}

export function prisonHitCost(person: Pick<Person, 'role'>): number {
  if (person.role === 'boss') return 2000;
  if (person.role === 'lieutenant' || person.role === 'lawyer' || person.role === 'accountant') return 1600;
  return 1200;
}

export function clearInmatePrisonState(person: Person): void {
  delete person.prisonId;
  delete person.prisonSince;
  delete person.prisonOperation;
  delete person.prisonProtectedUntil;
  delete person.commissaryEnabled;
  delete person.daPressure;
  delete person.waveringAlerted;
  delete person.lawyerVisitedWeek;
}

export function isInmateWavering(person: Person): boolean {
  return (
    person.status === 'jailed' &&
    person.role !== 'boss' &&
    (!!person.waveringAlerted || (person.daPressure ?? 0) >= 48 || person.loyalty <= 38)
  );
}

export function placeInPrison(w: WorldState, person: Person): void {
  person.prisonId = (person.id % 2) as 0 | 1;
  person.prisonSince = campaignMinute(w);
  person.daPressure = 0;
  delete person.waveringAlerted;
  delete person.lawyerVisitedWeek;
  delete person.prisonOperation;
  delete person.prisonProtectedUntil;
}

export function prisonOf(w: WorldState, person: Person): 0 | 1 {
  // Older saves had no placement. A stable choice lets those inmates meet.
  void w;
  return person.prisonId ?? (person.id % 2 as 0 | 1);
}

export function knownPrisonRivals(w: WorldState, gangId: ID, inmate: Person): Person[] {
  const gang = w.gangs[gangId], prisonId = prisonOf(w, inmate);
  return Object.entries(gang?.prisonIntel ?? {}).map(([id, intel]) => {
    const person = w.people[Number(id)];
    return person && intel.prisonId === prisonId && person.status === 'jailed' &&
      person.gangId != null && person.gangId !== gangId && prisonOf(w, person) === prisonId ? person : null;
  }).filter((p): p is Person => !!p);
}

const result = (ok: boolean, message: string) => ok ? { ok: true as const, message } : { ok: false as const, error: message };
const ownInmate = (w: WorldState, gangId: ID, inmateId: ID): Person | undefined => {
  const person = w.people[inmateId];
  return person?.gangId === gangId && person.status === 'jailed' ? person : undefined;
};

export function requestPrisonContact(w: WorldState, gangId: ID, inmateId: ID) {
  const gang = w.gangs[gangId], inmate = ownInmate(w, gangId, inmateId);
  if (!gang || !inmate) return result(false, 'Choose one of your imprisoned people.');
  if (inmate.prisonOperation) return result(false, 'That inmate already has a prison task.');
  if (gang.cash < contactFee) return result(false, 'You need $150 to reach the inmate.');
  payCash(w, gang, 'purchases', contactFee);
  inmate.prisonOperation = { kind: 'contact', dueAt: campaignMinute(w) + 180 };
  return result(true, `${inmate.name} will ask around in ${PRISON_NAMES[prisonOf(w, inmate)]}.`);
}

export function requestPrisonProtection(w: WorldState, gangId: ID, inmateId: ID) {
  const gang = w.gangs[gangId], inmate = ownInmate(w, gangId, inmateId);
  if (!gang || !inmate) return result(false, 'Choose one of your imprisoned people.');
  if (gang.cash < protectionFee) return result(false, 'You need $500 for prison protection.');
  payCash(w, gang, 'purchases', protectionFee);
  inmate.prisonProtectedUntil = campaignMinute(w) + 3 * FULL_DAY_MINUTES;
  return result(true, `${inmate.name} has protection for three days.`);
}

export function requestPrisonAttack(w: WorldState, gangId: ID, inmateId: ID, targetId: ID) {
  const gang = w.gangs[gangId], inmate = ownInmate(w, gangId, inmateId), target = w.people[targetId];
  if (!gang || !inmate || !target) return result(false, 'Choose an imprisoned attacker and target.');
  if (inmate.prisonOperation) return result(false, 'That inmate already has a prison task.');
  if (!knownPrisonRivals(w, gangId, inmate).some(p => p.id === targetId))
    return result(false, 'The target is not known to be in the same prison.');
  const fee = target.role === 'boss' ? bossAttackFee : attackFee;
  if (gang.cash < fee) return result(false, `You need $${fee.toLocaleString('en-US')} to arrange the attack.`);
  payCash(w, gang, 'purchases', fee);
  inmate.prisonOperation = { kind: 'attack', targetId, dueAt: campaignMinute(w) + 240 };
  return result(true, `${inmate.name} will try to reach ${target.name} inside the prison.`);
}

export function togglePrisonCommissary(w: WorldState, gangId: ID, inmateId: ID, enabled?: boolean) {
  const gang = w.gangs[gangId], inmate = ownInmate(w, gangId, inmateId);
  if (!gang || !inmate) return result(false, 'Choose one of your imprisoned people.');
  if (inmate.role === 'boss') return result(false, 'The boss does not need a commissary stipend.');
  const next = enabled ?? !inmate.commissaryEnabled;
  if (next) inmate.commissaryEnabled = true;
  else delete inmate.commissaryEnabled;
  const rate = prisonCommissaryWeeklyCost(inmate);
  return result(
    true,
    next
      ? `Family & commissary stipend enabled for ${inmate.name} ($${rate}/wk).`
      : `Stopped commissary stipend for ${inmate.name}.`,
  );
}

export function orderLawyerPrisonVisit(w: WorldState, gangId: ID, inmateId: ID) {
  const gang = w.gangs[gangId], inmate = ownInmate(w, gangId, inmateId);
  if (!gang || !inmate) return result(false, 'Choose one of your imprisoned people.');
  const lawyer = availableSpecialist(w, gang, 'lawyer');
  if (!lawyer) return result(false, 'You need an available lawyer to visit the prison.');
  const busy = Object.values(w.specialistJobs ?? {}).some(
    (j) => j.gangId === gangId && j.actorId === lawyer.id && specialistJobActive(j) && !j.paused,
  );
  if (busy) return result(false, `${lawyer.name} is occupied on another legal errand.`);
  if (inmate.lawyerVisitedWeek === w.week) {
    return result(false, `${lawyer.name} has already counselled ${inmate.name} in prison this week.`);
  }
  inmate.lawyerVisitedWeek = w.week;
  inmate.daPressure = Math.max(0, (inmate.daPressure ?? 0) - 28);
  inmate.loyalty = Math.min(100, inmate.loyalty + 6);
  if ((inmate.daPressure ?? 0) < 45 && inmate.loyalty > 40) {
    delete inmate.waveringAlerted;
  }
  return result(true, `${lawyer.name} visited ${inmate.name} in ${PRISON_NAMES[prisonOf(w, inmate)]} and stiffened his resolve.`);
}

export function orderPrisonHit(w: WorldState, rng: Rng, gangId: ID, targetId: ID) {
  const gang = w.gangs[gangId];
  const target = w.people[targetId];
  if (!gang || !target || target.status !== 'jailed') {
    return result(false, 'Choose an imprisoned target.');
  }
  const isOwnInmate = target.gangId === gangId && target.role !== 'boss';
  const isFlippedWitness =
    target.statesWitnessForGangId === gangId ||
    Object.values(w.cases).some(
      (c) =>
        c.gangId === gangId &&
        ['awaiting', 'onTrial'].includes(c.status) &&
        (c.statesWitnessId === target.id || (c.knowsWitnesses && c.witnessIds.includes(target.id))),
    );
  if (!isOwnInmate && !isFlippedWitness) {
    return result(false, 'You can only order an underworld prison contract on your own wavering inmate or a known witness.');
  }
  const cost = prisonHitCost(target);
  if (gang.cash < cost) {
    return result(false, `You need $${cost.toLocaleString('en-US')} to arrange a prison contract hit.`);
  }
  payCash(w, gang, 'purchases', cost);
  const now = campaignMinute(w);
  const protectedInmate = (target.prisonProtectedUntil ?? 0) > now;
  const hitChance = Math.max(0.25, (isOwnInmate ? 0.88 : 0.82) - (protectedInmate ? 0.35 : 0));
  const success = rng.chance(hitChance);
  const traced = rng.chance(0.28);

  if (traced) {
    gang.evidence = Math.min(100, gang.evidence + 12);
    gang.suspicion = Math.min(100, gang.suspicion + 10);
    gang.underworldInfamy = Math.min(100, Math.round((gang.underworldInfamy ?? 0) + 10));
    const prisonBld =
      buildingList(w).find((b) => b.typeId === 'policeHQ' && b.state !== 'destroyed') ??
      buildingList(w)[0];
    recordCrime(w, rng, {
      gangId,
      perpetratorId: gang.bossId,
      type: 'kill',
      pos: prisonBld ? buildingDoor(w, prisonBld) : target.pos,
      victimId: target.id,
      severity: 9,
    });
  }

  if (!success) {
    if (protectedInmate) delete target.prisonProtectedUntil;
    target.loyalty = Math.max(0, target.loyalty - 25);
    target.daPressure = Math.min(100, (target.daPressure ?? 0) + 30);
    target.waveringAlerted = true;
    return result(
      true,
      `The prison contract on ${target.name} was foiled by cellblock guards${traced ? ' — and traced to your outfit' : ''}!`,
    );
  }

  clearInmatePrisonState(target);
  killPerson(w, target, 'shanked inside the cellblock before testifying', gangId);
  for (const court of Object.values(w.cases)) {
    if (court.gangId !== gangId || !['awaiting', 'onTrial'].includes(court.status)) continue;
    if (court.statesWitnessId === target.id || court.witnessIds.includes(target.id)) {
      const silenced = new Set(court.silencedWitnessIds ?? []);
      silenced.add(target.id);
      court.silencedWitnessIds = [...silenced];
      const src = court.sourceCrimeId != null ? w.crimes.find((c) => c.id === court.sourceCrimeId) : undefined;
      if (src?.police) {
        refreshCaseIdentity(w, src, court);
        court.strength = caseEvidenceStrength(w, src, court);
      } else {
        court.strength = Math.max(18, court.strength - 36);
      }
    }
  }
  addNews(w, {
    section: 'crime',
    headline: 'INMATE SLAIN IN CELLBLOCK',
    body: `${target.name} was found fatally stabbed in ${PRISON_NAMES[prisonOf(w, target)]} amid rumours of an underworld contract.`,
    gangId: traced ? gangId : null,
  });
  return result(
    true,
    `${target.name} was silenced inside ${PRISON_NAMES[prisonOf(w, target)]}${traced ? ' — prison guards suspect your syndicate' : ''}.`,
  );
}

function chooseStatesWitnessJurors(w: WorldState, rng: Rng): ID[] {
  const candidates = peopleList(w).filter((p) => p.role === 'owner' && p.status === 'active');
  const ids: ID[] = [];
  while (ids.length < 6 && candidates.length) {
    ids.push(candidates.splice(rng.int(0, candidates.length - 1), 1)[0].id);
  }
  return ids;
}

export function flipStatesWitness(w: WorldState, rng: Rng, inmate: Person): CourtCase | null {
  if (inmate.gangId == null) return null;
  const gang = w.gangs[inmate.gangId];
  if (!gang || gang.eliminated) return null;
  const now = campaignMinute(w);

  // Identify former Lieutenant (if active) or Boss as the felony target before removing `inmate` from gang.
  const formerTeam = inmate.teamId != null ? w.teams[inmate.teamId] : undefined;
  const formerLt =
    formerTeam && formerTeam.lieutenantId !== inmate.id
      ? w.people[formerTeam.lieutenantId]
      : undefined;
  const boss = w.people[gang.bossId];
  const targetDefendant =
    formerLt && formerLt.status !== 'dead' && formerLt.gangId === gang.id && formerLt.status !== 'jailed'
      ? formerLt
      : boss && boss.status !== 'dead'
        ? boss
        : formerLt && formerLt.status !== 'dead'
          ? formerLt
          : null;

  // Leak 1–2 hidden illicit centre-lot locations to police/FBI!
  const hiddenIllicit = ownedBuildings(w, gang.id).filter(
    (b) => b.cls === 'illegal' && !b.isHQ && b.state !== 'destroyed' && !b.discovered,
  );
  rng.shuffle(hiddenIllicit);
  for (const leaked of hiddenIllicit.slice(0, rng.int(1, 2))) {
    leaked.discovered = true;
    leaked.fbiDiscoveredWeek = w.week;
    leaked.fbiSuspicion = Math.max(leaked.fbiSuspicion, 78);
    for (const other of Object.values(w.gangs)) {
      if (other.id !== gang.id) leaked.knowledge[other.id] = Math.max(leaked.knowledge[other.id] ?? 0, 1);
    }
  }

  // Commute sentence into protective custody & sever gang membership.
  const courthouse =
    buildingList(w).find((b) => b.typeId === 'courthouse' && b.state !== 'destroyed') ??
    buildingList(w).find((b) => b.typeId === 'policeHQ' && b.state !== 'destroyed');
  inmate.status = 'active';
  inmate.jailWeeks = 0;
  clearInmatePrisonState(inmate);
  defect(w, gang, inmate.id);
  inmate.statesWitnessForGangId = gang.id;
  if (courthouse) {
    inmate.pos = buildingDoor(w, courthouse);
    inmate.buildingId = null;
  }
  recordSqueal(w, gang.id, inmate);
  gang.evidence = Math.min(100, gang.evidence + 24);
  gang.suspicion = Math.min(100, gang.suspicion + 18);

  let resultCase: CourtCase | null = null;
  if (targetDefendant) {
    const existingCase = Object.values(w.cases).find(
      (c) =>
        c.gangId === gang.id &&
        c.defendantId === targetDefendant.id &&
        (c.status === 'awaiting' || c.status === 'onTrial'),
    );
    if (existingCase) {
      existingCase.statesWitnessId = inmate.id;
      if (!existingCase.witnessIds.includes(inmate.id)) existingCase.witnessIds.push(inmate.id);
      existingCase.knowsWitnesses = true;
      const src =
        existingCase.sourceCrimeId != null
          ? w.crimes.find((c) => c.id === existingCase.sourceCrimeId)
          : undefined;
      if (src) {
        const file = ensurePoliceFile(w, src, inmate.pos, 'fbi');
        file.suspectId = targetDefendant.id;
        file.identityConfidence = Math.max(file.identityConfidence, 92);
        file.statements.push({
          witnessId: inmate.id,
          observation: 'direct',
          confidence: 92,
          reliability: 88,
          observedAt: now,
          reportedAt: now,
          interviewedAt: now,
          suspectId: targetDefendant.id,
          description: `Sworn State's Witness testimony from former syndicate member ${inmate.name}.`,
        });
        addCaseEvidence(w, src, {
          kind: 'informant',
          strength: 45,
          personId: targetDefendant.id,
          witnessId: inmate.id,
          collectedAt: now,
          note: `${inmate.name} turned State's Witness under DA immunity.`,
        });
        refreshCaseIdentity(w, src, existingCase);
        existingCase.strength = Math.max(existingCase.strength, caseEvidenceStrength(w, src, existingCase));
      } else {
        existingCase.strength = Math.min(100, existingCase.strength + 32);
      }
      resultCase = existingCase;
    } else {
      const judges = w.judgeIds.filter((id) => availableOfficial(w, id, 'judge'));
      const das = w.daIds.filter((id) => availableOfficial(w, id, 'da'));
      if (judges.length && das.length) {
        const daId = rng.pick(das);
        const judgeId = rng.pick(judges);
        const crime: CrimeRecord = {
          id: w.sequences.crime++,
          week: w.week,
          reportedAt: now,
          investigatedAt: now,
          investigatorId: w.fbiIds.find((id) => w.people[id]?.status === 'active') ?? w.policeIds[0],
          investigatorKnown: false,
          gangId: gang.id,
          perpetratorId: targetDefendant.id,
          kind: 'conspiracy',
          buildingId: null,
          victimId: null,
          witnesses: [inmate.id],
          arrestRisk: 0.9,
          reported: true,
          leadOnly: true,
        };
        w.crimes.push(crime);
        const file = ensurePoliceFile(w, crime, inmate.pos, 'fbi');
        file.stage = 'charged';
        file.prosecutorId = daId;
        file.prosecutorDecision = 'charge';
        file.chargedAt = now;
        file.suspectId = targetDefendant.id;
        file.identityConfidence = 92;
        file.statements.push({
          witnessId: inmate.id,
          observation: 'direct',
          confidence: 92,
          reliability: 88,
          observedAt: now,
          reportedAt: now,
          interviewedAt: now,
          suspectId: targetDefendant.id,
          description: `Sworn State's Witness testimony from former syndicate member ${inmate.name}.`,
        });
        addCaseEvidence(w, crime, {
          kind: 'informant',
          strength: 52,
          personId: targetDefendant.id,
          witnessId: inmate.id,
          collectedAt: now,
          note: `${inmate.name} flipped State's Witness and named ${targetDefendant.name}.`,
        });
        const court: CourtCase = {
          id: w.sequences.court++,
          defendantId: targetDefendant.id,
          gangId: gang.id,
          crime: "conspiracy & racketeering (State's Witness)",
          sourceCrimeId: crime.id,
          investigatorId: crime.investigatorId,
          investigatorKnown: false,
          judgeId,
          daId,
          witnessIds: [inmate.id],
          statesWitnessId: inmate.id,
          jurorIds: chooseStatesWitnessJurors(w, rng),
          weeksToTrial: 0,
          status: 'awaiting',
          knowsWitnesses: true,
          knowsJurors: false,
          judgeBribed: false,
          strength: caseEvidenceStrength(w, crime),
          openedAt: now,
          trialAt: now + 2 * FULL_DAY_MINUTES,
          reviewAt: now + 15,
        };
        w.cases[court.id] = court;
        if (targetDefendant.status === 'active') targetDefendant.status = 'onTrial';
        resultCase = court;
      }
    }
  }

  w.weekLog.push(`${inmate.name} broke Omertà and turned State's Witness against ${gang.name}!`);
  if (gang.isPlayer) {
    addMessage(
      w,
      'police',
      `${inmate.name} broke Omertà under DA pressure and turned State's Witness against ${targetDefendant?.name ?? 'your leadership'}!`,
      inmate.pos,
      inmate.id,
      undefined,
      null,
      'lawRaid',
    );
  }
  addNews(w, {
    section: 'front',
    headline: "JAILED MOBSTER TURNS STATE'S WITNESS",
    body: `In a dramatic courthouse deal, former ${gang.name} insider ${inmate.name} accepted protective custody to testify for the District Attorney.`,
    gangId: gang.id,
  });
  return resultCase;
}

/**
 * Weekly Sunday DA interrogation & Omertà pass (`weeklyLaw`):
 * - Inmates supported by Family/Commissary Stipend (`commissaryEnabled`) or a Lawyer visit hold Omertà.
 * - Neglected inmates serving sentences accumulate `daPressure` and lose `loyalty`.
 * - Fires an explicit wavering warning alert + newspaper item BEFORE flipping on a subsequent week.
 */
export function weeklyOmertaAndInformants(w: WorldState, rng: Rng, unpaidGangIds?: ReadonlySet<ID>): void {
  const inmates = peopleList(w).filter(
    (p) => p.status === 'jailed' && p.gangId != null && p.role !== 'boss' && p.jailWeeks > 0,
  );
  for (const inmate of inmates) {
    const gang = w.gangs[inmate.gangId!];
    if (!gang || gang.eliminated) continue;
    const stipendPaid = !!inmate.commissaryEnabled && !unpaidGangIds?.has(gang.id);
    const lawyerCounselled = inmate.lawyerVisitedWeek === w.week;

    if (stipendPaid || lawyerCounselled) {
      inmate.daPressure = Math.max(0, (inmate.daPressure ?? 0) - (lawyerCounselled ? 24 : 14));
      inmate.loyalty = Math.min(100, inmate.loyalty + (stipendPaid ? 3 : 2));
      if ((inmate.daPressure ?? 0) < 45 && inmate.loyalty > 40) {
        delete inmate.waveringAlerted;
      }
      continue;
    }

    const basePressure =
      inmate.jailWeeks >= 8 ? 34 : inmate.jailWeeks >= 4 ? 26 : 14;
    const intMod = Math.max(0, Math.round((4.5 - inmate.skills.intelligence) * 3));
    inmate.daPressure = Math.min(100, (inmate.daPressure ?? 0) + basePressure + intMod);
    const loyaltyDrop = inmate.jailWeeks >= 4 ? rng.int(12, 20) : rng.int(6, 11);
    inmate.loyalty = Math.max(0, inmate.loyalty - loyaltyDrop);

    const waveringNow = (inmate.daPressure ?? 0) >= 48 || inmate.loyalty <= 38;
    if (!waveringNow) continue;

    if (!inmate.waveringAlerted) {
      inmate.waveringAlerted = true;
      w.weekLog.push(`DA interrogators are pressuring jailed ${inmate.name} (${gang.name}).`);
      if (gang.isPlayer) {
        addMessage(
          w,
          'police',
          `DA pressuring jailed ${inmate.role} ${inmate.name} in ${PRISON_NAMES[prisonOf(w, inmate)]} — he is wavering on Omertà! Enable family stipend, send your lawyer, or silence him.`,
          null,
          inmate.id,
          undefined,
          null,
          'lawRaid',
        );
      }
      addNews(w, {
        section: 'law',
        headline: 'DA PRESSURES JAILED SYNDICATE MAN',
        body: `Prosecutors held lengthy closed-door sessions at ${PRISON_NAMES[prisonOf(w, inmate)]} with imprisoned ${gang.name} member ${inmate.name}.`,
        gangId: gang.id,
      });
      continue;
    }

    const flipChance =
      inmate.loyalty <= 12 || (inmate.daPressure ?? 0) >= 90
        ? 1
        : Math.max(
            0.3,
            Math.min(
              0.95,
              0.38 + ((inmate.daPressure ?? 0) - 50) * 0.014 + (38 - inmate.loyalty) * 0.015,
            ),
          );
    if (rng.chance(flipChance)) {
      flipStatesWitness(w, rng, inmate);
    }
  }
}

function observe(w: WorldState, gang: Gang, inmate: Person, target: Person, now: number): void {
  (gang.prisonIntel ??= {})[target.id] = { prisonId: prisonOf(w, inmate), learnedAt: now, sourceId: inmate.id };
  if (gang.isPlayer) addMessage(w, 'waiting', `${inmate.name} heard that ${target.name} is in ${PRISON_NAMES[prisonOf(w, inmate)]}.`, null, target.id);
}

/** Prison contacts are resolved at the morning roll call, without world-map sight. */

/** A prison death is a killing the guards can report. It does not name the
 * attacker by truth; a guard's direct observation is an ordinary lead. */
function filePrisonKilling(w: WorldState, rng: Rng, attacker: Person, victim: Person): void {
  if (attacker.gangId == null) return;
  const crime = recordCrime(w, rng, {
    gangId: attacker.gangId, perpetratorId: attacker.id, type: 'kill',
    pos: attacker.pos, victimId: victim.id, severity: 9,
  });
  const guard = w.policeIds.map(id => w.people[id]).find(p => p?.status === 'active');
  const file = crime.police;
  if (!guard || !file) return;
  file.statements.push({
    witnessId: guard.id, observation: 'direct', confidence: 62, reliability: 70,
    observedAt: campaignMinute(w), reportedAt: campaignMinute(w), suspectId: attacker.id,
    description: 'A guard saw the attack on the wing.',
  });
}

export function tickPrison(w: WorldState, rng: Rng): void {
  if (w.phase !== 'week' || w.minute % FULL_DAY_MINUTES !== 360) return;
  const now = campaignMinute(w);
  const inmates = Object.values(w.people).filter(p => p.status === 'jailed' && p.gangId != null);
  for (const inmate of inmates) {
    const gang = w.gangs[inmate.gangId!], operation = inmate.prisonOperation;
    if (!gang) continue;
    if (operation?.dueAt != null && operation.dueAt <= now &&
      now - (inmate.prisonSince ?? now - FULL_DAY_MINUTES) >= FULL_DAY_MINUTES) {
      delete inmate.prisonOperation;
      const peers = inmates.filter(p => p.id !== inmate.id && p.gangId !== inmate.gangId &&
        prisonOf(w, p) === prisonOf(w, inmate) && now - (p.prisonSince ?? now - FULL_DAY_MINUTES) >= FULL_DAY_MINUTES);
      if (operation.kind === 'contact') {
        const unknown = peers.filter(p => !gang.prisonIntel?.[p.id]);
        if (unknown.length && rng.chance(.7)) observe(w, gang, inmate, rng.pick(unknown), now);
        else if (gang.isPlayer) addMessage(w, 'waiting', `${inmate.name} found no reliable new prison contact.`, null, inmate.id);
      } else {
        const target = operation.targetId == null ? undefined : w.people[operation.targetId];
        if (!target || !peers.includes(target)) {
          if (gang.isPlayer) addMessage(w, 'failed', `${inmate.name} lost track of the prison target.`, null, inmate.id);
          continue;
        }
        if ((target.prisonProtectedUntil ?? 0) > now) {
          delete target.prisonProtectedUntil;
          if (gang.isPlayer) addMessage(w, 'failed', `${inmate.name} could not reach ${target.name}; the protection held.`, null, target.id);
          if (target.gangId != null && w.gangs[target.gangId]?.isPlayer && !gang.isPlayer)
            addMessage(w, 'police', `${target.name}'s prison protection stopped an attack.`, null, target.id);
          continue;
        }
        const chance = Math.max(.08, Math.min(.65, .25 + (inmate.skills.fists - target.skills.fists) * .065));
        const success = rng.chance(chance);
        if (success) {
          target.hp = Math.max(0, target.hp - rng.int(65, 115));
          const killed = target.hp === 0;
          if (killed) {
            killPerson(w, target, `was killed in prison by an associate of ${gang.name}`, gang.id);
            filePrisonKilling(w, rng, inmate, target);
            addNews(w, { section: 'crime', headline: 'PRISON KILLING', body: `${target.name} was killed in custody. Police are investigating.`, gangId: gang.id });
          }
          if (inmate.jailWeeks < 999) inmate.jailWeeks = Math.min(998, inmate.jailWeeks + (killed ? 8 : 2));
          gang.evidence = Math.min(100, gang.evidence + (killed ? 12 : 8));
          gang.suspicion = Math.min(100, gang.suspicion + (killed ? 8 : 5));
          if (gang.isPlayer) addMessage(w, 'combat', `${inmate.name} attacked ${target.name} in prison${killed ? ', killing him' : ''}. The sentence was extended.`, null, target.id);
          if (target.gangId != null && w.gangs[target.gangId]?.isPlayer && !gang.isPlayer)
            addMessage(w, 'combat', `${target.name} was attacked in prison${killed ? ' and killed' : ''}.`, null, target.id);
        } else {
          gang.suspicion = Math.min(100, gang.suspicion + 2);
          if (gang.isPlayer) addMessage(w, 'failed', `${inmate.name} failed to attack ${target.name} in prison.`, null, target.id);
        }
      }
    }
    // AI inmates hear only a few names after sharing a facility for a day.
    if (!gang.isPlayer && now - (inmate.prisonSince ?? now - FULL_DAY_MINUTES) >= FULL_DAY_MINUTES && rng.chance(.12)) {
      const unknown = inmates.filter(p => p.gangId !== inmate.gangId && prisonOf(w, p) === prisonOf(w, inmate) &&
        now - (p.prisonSince ?? now - FULL_DAY_MINUTES) >= FULL_DAY_MINUTES && !gang.prisonIntel?.[p.id]);
      if (unknown.length) observe(w, gang, inmate, rng.pick(unknown), now);
    }
    if (!gang.isPlayer && !inmate.prisonOperation && rng.chance(.025)) {
      const rivals = knownPrisonRivals(w, gang.id, inmate);
      const target = rivals.length ? rng.pick(rivals) : undefined;
      if (target && gang.cash >= attackFee) requestPrisonAttack(w, gang.id, inmate.id, target.id);
    }
  }
}
