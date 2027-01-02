import { blockDistrictInfo } from '../sim/districts';
import { VEHICLE_ORDER } from '../sim/constants';
import { FULL_DAY_MINUTES } from '../sim/calendar';
import type { Building, GameOptions, WorldState } from '../sim/types';
import { allBuildings, ownedBuildings, protectedBuildings, teamsOf } from '../sim/world';
import { peopleList } from '../sim/entityLists';

/**
 * The four tutorials: each is a quiet city and a checklist of things to do,
 * ticked off by watching the world, as the original's four scripted lessons
 * walked a new boss through the game. Nothing is scripted for you — you do
 * each step yourself, and the card tells you what comes next. A step's test
 * need only hold at the moment it is done: the card keeps it ticked after.
 */
export interface TutorialStep {
  text: string;
  hint: string;
  done: (w: WorldState, gangId: number) => boolean;
  /** Text in the title or label of the on-screen control the underboss points at. */
  target?: string;
}

export interface Tutorial {
  id: number;
  name: string;
  blurb: string;
  steps: TutorialStep[];
  options: Partial<GameOptions>;
}

const VIOLENT_ORDERS = ['smashUp', 'assault', 'torch', 'bomb', 'kill', 'ambush'];

const playerOrders = (w: WorldState, gangId: number) =>
  [...Object.values(w.orders), ...w.lastWeekOrders].filter((o) => o.gangId === gangId);

const hasOrder = (w: WorldState, gangId: number, types: string[]) =>
  playerOrders(w, gangId).some((o) => types.includes(o.type) && o.state !== 'cancelled' && o.state !== 'failed');

const hasCompletedOrder = (w: WorldState, gangId: number, types?: string[]) =>
  playerOrders(w, gangId).some((o) => (!types || types.includes(o.type)) && o.state === 'done');

const hasExecutedExtort = (w: WorldState, gangId: number) =>
  hasCompletedOrder(w, gangId, ['extort']) ||
  playerOrders(w, gangId).some((o) => o.type === 'extort' && o.state === 'failed' && o.results.length > 0);

const startingProtectedCount = (w: WorldState) =>
  Math.max(0, Math.min(10, w.options.startBusinesses) - 1);

/** Lesson 4's violent-order step (index 3) was ticked, whatever became of the order. */
const warDeclared = (w: WorldState) => w.tutorialProgress?.lessonId === 4 && w.tutorialProgress.completed.includes(3);

const isLegalSite = (b: Building) => ['commercial', 'industrial', 'tenement', 'charity'].includes(b.cls) && b.state !== 'destroyed';
const hasSpecialist = (w: WorldState, g: number, role: 'lawyer' | 'accountant') => {
  const id = w.gangs[g]?.[role === 'lawyer' ? 'lawyerId' : 'accountantId'];
  const person = id != null ? w.people[id] : null;
  return !!person && person.gangId === g && person.role === role && person.status === 'active';
};

const QUIET: Partial<GameOptions> = { economy: 'strong', opponents: 'passive', citySize: 10, startMoney: 8000, startHoods: 6, startBusinesses: 3, mode: 'normal' };

export const TUTORIALS: Tutorial[] = [
  {
    id: 1,
    name: 'The Organizer',
    blurb: 'Where the week is planned: your lieutenants, their orders, and the clock.',
    options: { ...QUIET, seed: 101 },
    steps: [
      { text: 'Open the Lieutenants page and look at your crew', hint: 'Press Book [O] or F1 to open the Organizer on the Lieutenants page. The dial beside the lieutenant fills as you give him work.', done: (w) => !!w.tutorialActions?.lieutenantsViewed },
      { text: 'Give the crew an Extort order on a nearby block', hint: 'Select your crew and use Extort in the bottom command bar. Work in bite-sized groups during business hours so you can deal with refusers before moving on.', done: (w, g) => hasOrder(w, g, ['extort']) },
      { text: 'Return to the streets and watch your crew set out', hint: 'Click Back to the City or press Esc / [O] to watch the live street view. Speed the clock with > and slow it with <.', done: (w, g) => hasOrder(w, g, ['extort']) && (w.phase === 'week' || w.week > 1) },
      { text: 'Carry out the Extort order on the streets', hint: 'Watch your crew visit open businesses in real time (use > to speed the clock; if night falls after closing time, they wait until morning opening). Once the route finishes, open Book [O] to check the report.', done: (w, g) => hasExecutedExtort(w, g) || protectedBuildings(w, g).length > startingProtectedCount(w) || w.week > 1 },
      { text: 'Read the results on the Reports panel', hint: 'Open Book [O] → Lieutenants → Reports. Pacing one block at a time lets you answer refusers right away — send Intimidate (even to their home at night) or Smash Up / Torch after hours before expanding to the next block.', done: (w) => !!w.tutorialActions?.reportsViewed },
    ],
  },
  {
    id: 2,
    name: 'Business',
    blurb: 'Premises, fronts and the illegal trade behind them.',
    options: { ...QUIET, seed: 202, startMoney: 12_000 },
    steps: [
      { text: 'Buy premises within two blocks of your territory', hint: 'Select an unowned site and use Buy Premises in the bottom command bar.', done: (w, g) => hasOrder(w, g, ['buyPremises']) },
      { text: 'Own a second legal site', hint: 'The purchase completes during the week. Your sites are listed under Businesses [B].', done: (w, g) => ownedBuildings(w, g).filter((b) => isLegalSite(b)).length >= 2 },
      { text: 'Have a trading legal building ready for a back-room racket', hint: 'Any owned trading business or apartment block can host an illegal operation directly inside it.', done: (w, g) => ownedBuildings(w, g).some((b) => !b.isHQ && isLegalSite(b) && b.state === 'trading' && b.fbiClosedWeek == null && (b.hidesId == null || (w.buildings[b.hidesId]?.cls === 'illegal' && w.buildings[b.hidesId]?.typeId !== 'office'))) },
      { text: 'Set up an illegal business inside a legal front', hint: 'Select your owned building and choose Set Up Business → Illegal Operation. The closer the front matches, the better the cover.', done: (w, g) => allBuildings(w).some((b) => {
        const front = b.frontId != null ? w.buildings[b.frontId] : null;
        return b.ownerGangId === g && b.cls === 'illegal' && b.typeId !== 'office' && b.state === 'trading' &&
          !!front && front.ownerGangId === g && front.blockId === b.blockId && isLegalSite(front) && front.state === 'trading' && front.hidesId === b.id;
      }) },
      { text: 'Send a hood to collect protection', hint: 'Select your crew and use Collect Unpaid in the bottom command bar. For a standing collection route, use Repeat on the order card.', done: (w, g) => hasOrder(w, g, ['collectProtection']) },
    ],
  },
  {
    id: 3,
    name: 'The Law',
    blurb: 'The lawyer, the accountant, and keeping your people out of court.',
    options: { ...QUIET, seed: 303, startMoney: 12_000 },
    steps: [
      { text: 'Recruit a lawyer', hint: 'Use Recruit at a law office or courthouse, then hire a lawyer from Armory & Roster [I].', done: (w, g) => hasSpecialist(w, g, 'lawyer') },
      { text: 'Bribe an official', hint: 'Lawyer page → Bribe Officials. A friendly judge throws cases out.', done: (w, g) => peopleList(w).some((p) => p.bribedBy === g && p.status !== 'dead' && ['police', 'policeChief', 'judge', 'da', 'mayor'].includes(p.role)) },
      { text: 'Put an officer on the payroll', hint: 'Lawyer page → Employ Police, by name or by marking an area for him to tour.', done: (w, g) => (w.gangs[g]?.employedPoliceIds ?? []).some(id => { const p = w.people[id]; return p?.role === 'police' && p.status === 'active' && p.employedBy === g; }) },
      { text: 'Recruit an accountant', hint: 'Personnel → Recruit at an accountancy or the main bank.', done: (w, g) => hasSpecialist(w, g, 'accountant') },
      { text: 'Turn on Evade Tax', hint: 'Accountant page. He hides what he can; what he cannot becomes risky money.', done: (w, g) => !!w.gangs[g]?.evadingTax && hasSpecialist(w, g, 'accountant') },
    ],
  },
  {
    id: 4,
    name: 'War',
    blurb: 'Arms, intelligence and violence — when talking stops.',
    options: { ...QUIET, seed: 404, opponents: 'normal', startMoney: 12_000 },
    steps: [
      { text: 'Buy a weapon from the black market', hint: 'Open Armory & Roster [I], choose your crew and buy a pistol from the Weapons tab.', done: (w, g) => !!w.gangs[g]?.isPlayer && !!w.tutorialActions?.weaponBought },
      { text: 'Give an Explore order on a rival block', hint: 'Personnel → Explore on a block containing a rival-owned or protected business. Check the site’s details to see who holds it. Stealth keeps the scout unseen.', done: (w, g) => !!w.gangs[g]?.isPlayer && !!w.tutorialActions?.rivalExplorationOrdered },
      { text: 'Offer a rival Aggression or Gang Warfare', hint: 'Diplomacy page (F4). They learn your stance a week late.', done: (w, g) => Object.entries(w.gangs[g]?.offered ?? {}).some(([id, d]) => Number(id) !== g && !!w.gangs[Number(id)] && !w.gangs[Number(id)].eliminated && (d === 'aggression' || d === 'war')) },
      { text: 'Give a violent order', hint: 'Violent Crimes: Smash Up a rival site, or Ambush their streets. Priority hoods avoid the police.', done: (w, g) => hasOrder(w, g, ['smashUp', 'assault', 'torch', 'bomb', 'kill', 'ambush']) },
      // Through live war: a violent order executed, a full day survived on the
      // street, or week 2 reached while the boss remains alive.
      { text: 'Execute the attack or come through a day of war alive', hint: 'Watch the Combat message box. The Wire tells you who got hurt.', done: (w, g) => {
        const boss = w.people[w.gangs[g]?.bossId ?? -1];
        const violentStarted = hasOrder(w, g, VIOLENT_ORDERS) || warDeclared(w);
        const survivedDay = w.week > 1 || (w.phase === 'week' && w.minute >= 8 * 60 + FULL_DAY_MINUTES);
        return violentStarted && (hasCompletedOrder(w, g, VIOLENT_ORDERS) || survivedDay) && !!boss && boss.status !== 'dead' && w.phase !== 'gameOver';
      } },
    ],
  },
];

export function tutorialById(id: number | undefined): Tutorial | null {
  return TUTORIALS.find((t) => t.id === id) ?? null;
}

/** Latch observed steps into this world's snapshot, including while folded. */
export function captureTutorialProgress(w: WorldState): number[] {
  const tutorial = tutorialById(w.options.tutorialId);
  const gang = Object.values(w.gangs).find(g => g.isPlayer);
  if (!tutorial || !gang) return [];
  const completed = w.tutorialProgress?.lessonId === tutorial.id
    ? w.tutorialProgress.completed.filter(i => Number.isInteger(i) && i >= 0 && i < tutorial.steps.length)
    : [];
  tutorial.steps.forEach((step, i) => {
    if (!completed.includes(i) && step.done(w, gang.id)) completed.push(i);
  });
  w.tutorialProgress = { lessonId: tutorial.id, completed };
  return completed;
}

/** The player's identity kept, the lesson's quiet city set. */
export function applyTutorial(base: GameOptions, tutorial: Tutorial): GameOptions {
  return { ...base, ...tutorial.options, continuousTime: true, cityHeight: tutorial.options.cityHeight,
    metropolisLayout: tutorial.options.metropolisLayout,
    tutorialId: tutorial.id, scenarioId: undefined };
}


/** The opening brief reads milestones from normal campaign state. */
export const OPENING_BRIEF: readonly TutorialStep[] = [
  {
    text: 'Collect Street Tribute',
    target: 'collect all',
    hint: 'Select your crew and click Collect Unpaid in the bottom command bar, or set a Repeat route.',
    done: (w, g) => protectedBuildings(w, g).some((b) => b.protection?.collectedWeek === w.week),
  },
  {
    text: 'Claim Your Home Block',
    target: 'Extort',
    hint: 'Use Extort on two open shops near headquarters during business hours.',
    done: (w, g) => {
      const hq = ownedBuildings(w, g).find((b) => b.isHQ);
      const home = hq && w.blocks[hq.blockId];
      if (!home) return false;
      const won = new Set<number>();
      for (const order of playerOrders(w, g)) {
        if (order.type !== 'extort' || order.completedTargets === 0) continue;
        for (const id of order.targetBuildingIds) {
          const site = w.buildings[id];
          if (site?.protection?.gangId !== g) continue;
          const block = w.blocks[site.blockId];
          if (block && Math.abs(block.gx - home.gx) + Math.abs(block.gy - home.gy) <= 2) won.add(id);
        }
      }
      return won.size >= 2;
    },
  },
  {
    text: 'Motorize & Arm the Crew',
    target: 'Armory',
    hint: 'Open Armory & Roster [I] to issue or buy firearms. Assign a Coupe, Panel Van, or Touring Sedan to your crew.',
    done: (w, g) => teamsOf(w, w.gangs[g]).some((team) =>
      VEHICLE_ORDER.some((kind) => (team.vehicles[kind] ?? 0) > 0) &&
      Object.entries(team.weapons).some(([kind, count]) => kind !== 'explosives' && count > 0)),
  },
  {
    text: 'Open a Back-Lot Racket',
    target: 'Set Up Business',
    hint: 'Buy Premises on a legal shop or apartment block, then select it and use Set Up Business to open an illegal operation inside.',
    done: (w, g) => ownedBuildings(w, g).some((b) => b.cls === 'illegal' && !b.isHQ && b.typeId !== 'office' &&
      b.state === 'trading' && b.frontId != null && w.buildings[b.frontId]?.ownerGangId === g),
  },
  {
    text: 'Line Up Legal Cover',
    target: 'Lawyer',
    hint: 'Explore a civic block or recruit a Lawyer before your first case reaches court.',
    done: (w, g) => hasSpecialist(w, g, 'lawyer') || playerOrders(w, g).some((order) =>
      order.type === 'explore' && order.completedTargets > 0 &&
      [...order.targetBlockIds, ...order.targetBuildingIds.map((id) => w.buildings[id]?.blockId)]
        .some((id) => id != null && (w.blocks[id]?.district === 'civic' || blockDistrictInfo(w, id).tag === 'Civic'))),
  },
];
