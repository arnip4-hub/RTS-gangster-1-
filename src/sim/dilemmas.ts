// The underboss's dilemmas: now and then he brings the boss a decision with
// consequences. Live 7×24 clock only; raised from Sim.tickOnce, answered from
// the UI through resolveDilemma(). No random stream is consumed, so adding or
// answering a dilemma never shifts the simulation's RNG.
import { campaignMinute, FULL_DAY_MINUTES } from './calendar';
import { establishTruce, hasActiveTruce } from './ai/diplomacyWarfare';
import type { Gang, ID, UnderbossFamily, UnderbossState, WorldState } from './types';
import { gangMembers } from './world';

export interface DilemmaEffects {
  cash?: number;
  /** FBI interest, 0..100. */
  suspicion?: number;
  /** Standing in the neighbourhood (charity, quiet streets). */
  goodwill?: number;
  /** Standing with the electorate, -100..100. */
  popularity?: number;
  /** Added to every man's loyalty, 0..100. */
  loyalty?: number;
  /** Days of truce with the rival named by the dilemma. */
  truceDays?: number;
}

export interface DilemmaChoice {
  label: string;
  detail: string;
  effects: DilemmaEffects;
  /** The underboss's answer when this is chosen (shown, not voiced). */
  reply: string;
}

export interface DilemmaDef {
  id: string;
  title: string;
  /** What the underboss says; {child}, {spouse}, {rival} are filled in for the text. */
  text: string;
  /** Voice file under public/audio/voice/ (spoken without names). */
  voice: string;
  /** Earliest campaign day it may appear. */
  minDay?: number;
  needsRival?: boolean;
  needsChild?: 'female' | 'male' | 'any';
  eligible?: (w: WorldState, gang: Gang) => boolean;
  choices: DilemmaChoice[];
}

export const DILEMMAS: readonly DilemmaDef[] = [
  {
    id: 'daughterWedding', title: "Your Daughter's Wedding", voice: 'dilemma-daughterWedding', needsChild: 'female', minDay: 2,
    text: "Boss, your daughter {child} is getting married Saturday. The whole neighborhood is watching. How do you want to play it?",
    choices: [
      { label: 'A grand reception at the hotel', detail: '−$4,000 · big goodwill · the Bureau photographs the guests', reply: "The whole city will talk about it for a month.",
        effects: { cash: -4000, goodwill: 15, popularity: 6, suspicion: 6, loyalty: 4 } },
      { label: 'A modest family wedding', detail: '−$800', reply: 'Quiet and dignified. Your wife will be pleased.',
        effects: { cash: -800, goodwill: 3 } },
      { label: 'Invite {rival} as a peace gesture', detail: '−$1,500 · a week of truce with {rival}', reply: "He came, he ate, he shook your hand. We'll see how long it lasts.",
        effects: { cash: -1500, goodwill: 5, truceDays: 7 } },
    ],
  },
  {
    id: 'sonWantsIn', title: 'Your Son Wants In', voice: 'dilemma-sonWantsIn', needsChild: 'male', minDay: 3,
    text: "Your boy {child} came to see me. He wants to join the outfit, boss. He's got your temper. What do I tell him?",
    choices: [
      { label: 'Bring him into the family business', detail: 'Crew loyalty rises · more heat', reply: "I'll keep an eye on him. He'll learn.",
        effects: { loyalty: 6, suspicion: 4 } },
      { label: 'Send him to college', detail: '−$2,500 · goodwill', reply: 'A lawyer in the family. Could come in handy one day.',
        effects: { cash: -2500, goodwill: 6, popularity: 3 } },
    ],
  },
  {
    id: 'chiefRaise', title: 'The Chief Wants More', voice: 'dilemma-chiefRaise', minDay: 4,
    text: "The police captain sent word. Prices went up, he says. He wants a bigger envelope, or his boys stop looking the other way.",
    choices: [
      { label: 'Pay him', detail: '−$2,000 · the Bureau cools off', reply: "Money well spent. He'll stay sweet for a while.",
        effects: { cash: -2000, suspicion: -10 } },
      { label: 'Tell him to go to hell', detail: 'More heat', reply: "He won't like that. Expect some raids.",
        effects: { suspicion: 12 } },
    ],
  },
  {
    id: 'orphanageAppeal', title: "The Father's Appeal", voice: 'dilemma-orphanageAppeal', minDay: 2,
    text: "Father O'Malley came by. The orphanage roof is falling in, and the winter's coming. He asked if you could help.",
    choices: [
      { label: 'Pay for the whole roof', detail: '−$1,500 · big goodwill and votes', reply: "They'll light candles for you, boss.",
        effects: { cash: -1500, goodwill: 14, popularity: 8 } },
      { label: 'Give a token donation', detail: '−$200 · a little goodwill', reply: 'Better than nothing.',
        effects: { cash: -200, goodwill: 3 } },
      { label: 'Not our problem', detail: 'The neighborhood notices', reply: "People have long memories about that sort of thing.",
        effects: { goodwill: -6, popularity: -3 } },
    ],
  },
  {
    id: 'reporterInterview', title: 'A Reporter Calls', voice: 'dilemma-reporterInterview', minDay: 3,
    text: "A reporter from the Chronicle wants an interview. He says he'll write the story with or without you.",
    choices: [
      { label: 'Charm him over dinner', detail: 'Votes · a little heat', reply: "You read well in print, boss. Businessman, family man.",
        effects: { popularity: 8, suspicion: 3 } },
      { label: 'Slip him an envelope', detail: '−$800 · the story goes away', reply: 'No story. Nice and quiet.',
        effects: { cash: -800, suspicion: -4 } },
      { label: 'Have the boys lean on him', detail: 'He writes a nasty piece', reply: "He'll write it anyway now. And he'll make it ugly.",
        effects: { popularity: -8, suspicion: 8 } },
    ],
  },
  {
    id: 'widowPension', title: "A Widow's Visit", voice: 'dilemma-widowPension', minDay: 5,
    eligible: (w) => (w.underboss?.history?.length ?? 0) >= 1,
    text: "The widow of one of our boys came to the office. She's got three kids and no rent money.",
    choices: [
      { label: 'Pay her a monthly pension', detail: '−$1,200 · the crew sees we look after our own', reply: "The boys noticed. That's worth more than the money.",
        effects: { cash: -1200, loyalty: 10, goodwill: 4 } },
      { label: 'Send her away', detail: 'Loyalty falls', reply: "Word gets around, boss.",
        effects: { loyalty: -8 } },
    ],
  },
  {
    id: 'unionStrike', title: 'Trouble at the Docks', voice: 'dilemma-unionStrike', minDay: 4,
    text: "The dock workers are threatening to strike. The union boss says for the right price his men could work for us instead.",
    choices: [
      { label: 'Buy the union boss', detail: '−$3,000 · loyalty and muscle', reply: 'The docks are ours now. Anything comes off a boat, we know about it.',
        effects: { cash: -3000, loyalty: 4, popularity: 4 } },
      { label: 'Stay out of it', detail: 'Nothing happens', reply: 'Fair enough. Not our fight.',
        effects: {} },
    ],
  },
  {
    id: 'rivalSitDown', title: 'A Message from {rival}', voice: 'dilemma-rivalSitDown', needsRival: true, minDay: 3,
    text: "{rival} sent a man. He wants a sit-down on neutral ground. Could be a peace offer. Could be a setup.",
    choices: [
      { label: 'Go to the sit-down', detail: 'Two weeks of truce with {rival} · a little heat', reply: "It went well. Handshakes all round. For now.",
        effects: { truceDays: 14, suspicion: 2 } },
      { label: 'Send a wreath instead', detail: 'The crew likes the show of strength', reply: "The message is clear. Keep the boys sharp.",
        effects: { loyalty: 5 } },
    ],
  },
  {
    id: 'moonshineDeal', title: 'A Bootlegger Offer', voice: 'dilemma-moonshineDeal', minDay: 3,
    text: "A bootlegger from across the river has a truck full of Canadian whisky. Cheap. Too cheap, maybe.",
    choices: [
      { label: 'Buy the whole truck', detail: '+$2,500 profit · more heat', reply: "Sold by morning. Nice profit, boss.",
        effects: { cash: 2500, suspicion: 8 } },
      { label: 'Pass', detail: 'Nothing happens', reply: 'Better safe. Could have been the feds.',
        effects: {} },
    ],
  },
  {
    id: 'anniversary', title: 'Your Anniversary', voice: 'dilemma-anniversary', minDay: 6,
    text: "Boss, it's your wedding anniversary tomorrow. Your wife, {spouse}, asked me if you'd remembered.",
    choices: [
      { label: 'Dinner and a mink coat', detail: '−$1,000', reply: "She was delighted. A happy home is a quiet home.",
        effects: { cash: -1000, goodwill: 2, loyalty: 2 } },
      { label: 'Too busy, business first', detail: 'Crew notices who comes first', reply: "I'll tell her something came up.",
        effects: { loyalty: 2, goodwill: -2 } },
    ],
  },
  {
    id: 'judgeFavor', title: 'The Judge Owes Money', voice: 'dilemma-judgeFavor', minDay: 7,
    text: "Judge Harlan lost big at the card tables. He's in deep. We could buy his debt, and own him.",
    choices: [
      { label: 'Buy his debt', detail: '−$3,500 · the court goes easier', reply: "His honor is in our pocket now.",
        effects: { cash: -3500, suspicion: -12 } },
      { label: 'Leave him be', detail: 'Nothing happens', reply: 'Maybe someone else will pick him up.',
        effects: {} },
    ],
  },
  {
    id: 'newRestaurant', title: 'The Cook Wants a Partner', voice: 'dilemma-newRestaurant', minDay: 4,
    text: "The cook at our restaurant wants to open a second place uptown, if we put up the money.",
    choices: [
      { label: 'Back him', detail: '−$2,000 now · goodwill, a clean name', reply: "Good food, clean books. The kind of business the papers like.",
        effects: { cash: -2000, goodwill: 6, popularity: 4, suspicion: -3 } },
      { label: 'Keep the money', detail: 'Nothing happens', reply: "Alright. He'll get over it.",
        effects: {} },
    ],
  },
];

const BY_ID = new Map(DILEMMAS.map((d) => [d.id, d]));
export const dilemmaById = (id: string | undefined): DilemmaDef | undefined => (id ? BY_ID.get(id) : undefined);

/** A stable number from the seed and a salt; never touches the game RNG. */
function hash(seed: number, salt: string): number {
  let h = (seed ^ 0x9e3779b9) >>> 0;
  for (let i = 0; i < salt.length; i++) h = Math.imul(h ^ salt.charCodeAt(i), 16777619) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d) >>> 0; h ^= h >>> 12;
  return h >>> 0;
}

const SPOUSES = ['Rosa', 'Maria', 'Teresa', 'Margaret', 'Helen', 'Anna', 'Lucia', 'Catherine'];
const HUSBANDS = ['Frank', 'Vincent', 'Thomas', 'Joseph', 'Michael', 'Anthony'];
const DAUGHTERS = ['Maria', 'Angela', 'Sophia', 'Lucia', 'Carmela', 'Rose', 'Eleanor', 'Grace'];
const SONS = ['Michael', 'Tony', 'Sonny', 'Vincent', 'Johnny', 'Joey', 'Frankie', 'Sal'];

/** The boss's family, made once per campaign from the seed. */
export function ensureFamily(w: WorldState): UnderbossFamily {
  const ub = (w.underboss ??= {});
  if (ub.family) return ub.family;
  const seed = w.options.seed >>> 0;
  const pick = <T,>(list: readonly T[], salt: string) => list[hash(seed, salt) % list.length];
  // Always one daughter and one son, so the family dilemmas can happen; maybe a third child.
  const children = [
    { name: pick(DAUGHTERS, 'd1'), female: true },
    { name: pick(SONS, 's1'), female: false },
  ];
  if (hash(seed, 'third') % 2 === 0) children.push({ name: pick(DAUGHTERS.filter((n) => n !== children[0].name), 'd2'), female: true });
  ub.family = { spouse: w.options.playerFemale ? pick(HUSBANDS, 'sp') : pick(SPOUSES, 'sp'), children };
  return ub.family;
}

function rivals(w: WorldState, gang: Gang): Gang[] {
  return Object.values(w.gangs).filter((g) => g.id !== gang.id && !g.eliminated);
}

/** Whether the underboss brings dilemmas in this game. */
export function dilemmasEnabled(w: WorldState): boolean {
  const o = w.options;
  return (o.underbossGuidance === 'full' || o.underbossGuidance === 'events') && o.tutorialId == null && o.scenarioId == null;
}

/** The clock stands still while the underboss waits for an answer (his opening question or a dilemma). */
export function underbossHoldsClock(w: WorldState): boolean {
  return w.phase === 'week' && (w.options.underbossGuidance === 'ask' || w.underboss?.pending != null);
}

/** Days between dilemmas: a random 3 to 6 game days, so they never come too often. */
const GAP_MIN_DAYS = 3;
const GAP_SPAN_DAYS = 3;

/** Once a game hour: raise the next dilemma when it is due. */
export function tickDilemmas(w: WorldState, autopilot: boolean): void {
  if (autopilot || w.phase !== 'week' || w.minute % 60 !== 0 || !dilemmasEnabled(w)) return;
  const gang = Object.values(w.gangs).find((g) => g.isPlayer && !g.eliminated);
  if (!gang) return;
  const ub = (w.underboss ??= {});
  const now = campaignMinute(w);
  if (ub.pending) return;
  if (ub.nextAt == null) { ub.nextAt = now + 2 * FULL_DAY_MINUTES; return; }
  if (now < ub.nextAt) return;
  const day = Math.floor(now / FULL_DAY_MINUTES);
  const seen = new Set((ub.history ?? []).map((h) => h.id));
  const family = ensureFamily(w);
  const foes = rivals(w, gang);
  const open = DILEMMAS.filter((d) => !seen.has(d.id) && day >= (d.minDay ?? 0) &&
    (!d.needsRival || foes.length > 0) &&
    (!d.needsChild || family.children.some((c) => d.needsChild === 'any' || c.female === (d.needsChild === 'female'))) &&
    (!d.eligible || d.eligible(w, gang)));
  const salt = `day${day}`;
  ub.nextAt = now + (GAP_MIN_DAYS + (hash(w.options.seed, salt) % (GAP_SPAN_DAYS + 1))) * FULL_DAY_MINUTES;
  if (!open.length) return;
  const def = open[hash(w.options.seed, `pick${day}`) % open.length];
  const needsRival = def.needsRival || def.choices.some((c) => c.effects.truceDays);
  const rival = needsRival && foes.length ? foes[hash(w.options.seed, `rival${day}`) % foes.length] : undefined;
  ub.pending = { id: def.id, raisedAt: now, ...(rival ? { rivalGangId: rival.id } : {}) };
}

/** Fills the family and rival names into a dilemma line. */
export function dilemmaText(w: WorldState, text: string, def?: DilemmaDef): string {
  const family = w.underboss?.family ?? ensureFamily(w);
  const rival = w.underboss?.pending?.rivalGangId != null ? w.gangs[w.underboss.pending.rivalGangId] : undefined;
  const want = def?.needsChild;
  const child = family.children.find((c) => !want || want === 'any' || c.female === (want === 'female'));
  return text
    .replace(/\{child\}/g, child?.name ?? 'the kid')
    .replace(/\{spouse\}/g, family.spouse)
    .replace(/\{rival\}/g, rival?.name ?? 'a rival boss');
}

export type DilemmaResult = { ok: true; reply: string } | { ok: false; error: string };

/** The boss's answer to the pending dilemma. */
export function resolveDilemma(w: WorldState, gangId: ID, choiceIndex: number): DilemmaResult {
  const ub: UnderbossState | undefined = w.underboss;
  const def = dilemmaById(ub?.pending?.id);
  const gang = w.gangs[gangId];
  if (!ub?.pending || !def || !gang?.isPlayer) return { ok: false, error: 'There is nothing to decide.' };
  const choice = def.choices[choiceIndex];
  if (!choice) return { ok: false, error: 'That is not one of the choices.' };
  const fx = choice.effects;
  if ((fx.cash ?? 0) < 0 && gang.cash < -(fx.cash ?? 0)) return { ok: false, error: 'You cannot afford that.' };
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  if (fx.cash) gang.cash += fx.cash;
  if (fx.suspicion) gang.suspicion = clamp(gang.suspicion + fx.suspicion, 0, 100);
  if (fx.goodwill) gang.goodwill = Math.max(0, gang.goodwill + fx.goodwill);
  if (fx.popularity) gang.popularity = clamp(gang.popularity + fx.popularity, -100, 100);
  if (fx.loyalty) for (const p of gangMembers(w, gang)) p.loyalty = clamp(p.loyalty + fx.loyalty, 0, 100);
  const rivalId = ub.pending.rivalGangId;
  if (fx.truceDays && rivalId != null && w.gangs[rivalId] && !w.gangs[rivalId].eliminated && !hasActiveTruce(w, gangId, rivalId)) {
    establishTruce(w, gangId, rivalId, fx.truceDays * FULL_DAY_MINUTES);
  }
  (ub.history ??= []).push({ id: def.id, choice: choiceIndex, at: campaignMinute(w) });
  const reply = dilemmaText(w, choice.reply, def);
  delete ub.pending;
  return { ok: true, reply };
}
