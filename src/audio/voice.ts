import { useEffect } from 'react';
import { useGame } from '../app/store';
import type { ID, WorldState } from '../sim/types';
import { audio } from './audio';

/** Line counts per bank; keep in step with CAST in scripts/build-voices.mjs. */
export const VOICE_BANKS = {
  'hood1-select': 4, 'hood1-order': 4, 'hood1-fire': 3,
  'hood2-select': 4, 'hood2-order': 4, 'hood2-fire': 3,
  'hood3-select': 4, 'hood3-order': 4, 'hood3-fire': 3,
  'cop-arrest': 4, 'cop-alarm': 3,
  'news-extra': 5,
  'rival1-ultimatum': 1, 'rival1-truceOffer': 1, 'rival1-ransomDemand': 1, 'rival1-sitDown': 1,
  'rival2-ultimatum': 1, 'rival2-truceOffer': 1, 'rival2-ransomDemand': 1, 'rival2-sitDown': 1,
  'rival3-ultimatum': 1, 'rival3-truceOffer': 1, 'rival3-ransomDemand': 1, 'rival3-sitDown': 1,
} as const;
export type VoiceBank = keyof typeof VOICE_BANKS;

const BASE = import.meta.env.BASE_URL;
const buffers = new Map<string, Promise<AudioBuffer | null>>();
function load(ctx: AudioContext, name: string): Promise<AudioBuffer | null> {
  let hit = buffers.get(name);
  if (!hit) {
    // A line that was never recorded simply stays silent.
    hit = fetch(`${BASE}audio/voice/${name}.wav`)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
      .then((d) => ctx.decodeAudioData(d))
      .catch(() => null);
    buffers.set(name, hit);
  }
  return hit;
}

let speakingUntil = 0;
const lastPick = new Map<VoiceBank, number>();
const bankCooldown = new Map<VoiceBank, number>();

/** Plays one random line from a bank, never over another voice line; `then` plays a named line right after. */
export function bark(bank: VoiceBank, cooldownMs = 0, then?: string): void {
  const now = performance.now();
  if (now < speakingUntil || now < (bankCooldown.get(bank) ?? 0)) return;
  const bus = audio.bus();
  if (!bus) return;
  const count = VOICE_BANKS[bank];
  let i = Math.floor(Math.random() * count);
  if (count > 1 && i === lastPick.get(bank)) i = (i + 1) % count;
  lastPick.set(bank, i);
  speakingUntil = now + 400; // held until the buffer tells us its real length
  bankCooldown.set(bank, now + cooldownMs);
  void load(bus.ctx, `${bank}-${i}`).then((buf) => {
    if (!buf) { speakingUntil = 0; return; }
    const src = bus.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(bus.out);
    speakingUntil = performance.now() + buf.duration * 1000 + 250;
    src.start();
    if (then) src.onended = () => playNamed(then);
  });
}

/** A single named line (e.g. the underboss's advice), played through the same voice bus. */
function playNamed(name: string): void {
  const bus = audio.bus();
  if (!bus) return;
  void load(bus.ctx, name).then((buf) => {
    if (!buf) return;
    const src = bus.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(bus.out);
    speakingUntil = performance.now() + buf.duration * 1000 + 250;
    src.start();
  });
}

/** Each hood keeps the same one of the three voices for the whole game. */
function hoodVoice(id: ID): 'hood1' | 'hood2' | 'hood3' {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) | 0;
  return (['hood1', 'hood2', 'hood3'] as const)[Math.abs(h) % 3];
}

interface Seen {
  world: WorldState | null;
  selection: string;
  orders: Set<ID>;
  streetOrders: Map<ID, unknown>;
  underFire: Set<ID>;
  arrested: Set<ID>;
  news: number;
  offers: Set<ID>;
}

/**
 * Listens to the game and lets the player's men, the police and the
 * newsboys speak: on selection, on a new order, under fire, at an arrest
 * and when a fresh edition hits the street.
 */
export function useVoiceDirector(): void {
  useEffect(() => {
    const seen: Seen = { world: null, selection: '', orders: new Set(), streetOrders: new Map(), underFire: new Set(), arrested: new Set(), news: 0, offers: new Set() };
    let last = 0;

    const scan = () => {
      const s = useGame.getState();
      const sim = s.sim;
      if (!sim || s.attract) return;
      const w = sim.world;
      const gangId = sim.playerGang.id;
      const fresh = seen.world !== w;

      // Who he is: the first chosen man speaks for the group.
      const picked = s.selectedPersonIds.length ? s.selectedPersonIds
        : s.selectedTeamId ? (w.teams?.[s.selectedTeamId]?.memberIds ?? []) : [];
      const mine = picked.filter((id) => w.people[id]?.gangId === gangId);
      const selection = mine.join(',');
      if (!fresh && selection && selection !== seen.selection) bark(`${hoodVoice(mine[0])}-select`);
      seen.selection = selection;

      let voice: 'hood1' | 'hood2' | 'hood3' | null = null;
      const orders = new Set<ID>();
      for (const o of Object.values(w.orders)) {
        if (o.gangId !== gangId || o.state === 'done' || o.state === 'failed' || o.state === 'cancelled') continue;
        orders.add(o.id);
        if (!fresh && !seen.orders.has(o.id) && o.assignedIds.length) voice ??= hoodVoice(o.assignedIds[0]);
      }
      seen.orders = orders;

      const streetOrders = new Map<ID, unknown>();
      const underFire = new Set<ID>();
      const arrested = new Set<ID>();
      let shot: ID | null = null;
      let cuffed = false;
      for (const p of Object.values(w.people)) {
        if (p.gangId !== gangId) continue;
        if (p.streetOrder) {
          streetOrders.set(p.id, p.streetOrder);
          if (!fresh && seen.streetOrders.get(p.id) !== p.streetOrder && mine.includes(p.id)) voice ??= hoodVoice(p.id);
        }
        if ((p.underFireUntil ?? -1) > w.minute) {
          underFire.add(p.id);
          if (!fresh && !seen.underFire.has(p.id)) shot ??= p.id;
        }
        if (p.status === 'arrested') {
          arrested.add(p.id);
          if (!fresh && !seen.arrested.has(p.id)) cuffed = true;
        }
      }
      seen.streetOrders = streetOrders;
      seen.underFire = underFire;
      seen.arrested = arrested;

      const news = w.news.length;
      const edition = !fresh && news > seen.news;
      seen.news = news;

      // A rival's envoy speaks for his boss; the underboss adds his read of it.
      const rivalIds = Object.values(w.gangs).filter((g) => !g.isPlayer).map((g) => g.id);
      const offers = new Set<ID>();
      let offer: { kind: string; from: ID } | null = null;
      for (const o of w.diplomacyOffers ?? []) {
        if (o.toGangId !== gangId) continue;
        offers.add(o.id);
        if (!fresh && !seen.offers.has(o.id)) offer ??= { kind: o.kind, from: o.fromGangId };
      }
      seen.offers = offers;
      seen.world = w;

      if (offer) {
        const n = (Math.max(0, rivalIds.indexOf(offer.from)) % 3) + 1;
        speakingUntil = 0; // a rival's message outranks chatter
        bark(`rival${n}-${offer.kind}` as VoiceBank, 0, `underboss-advice-${offer.kind}`);
        return;
      }

      // Most urgent first; bark() itself refuses to talk over a line.
      if (shot) bark(`${hoodVoice(shot)}-fire`, 15000);
      else if (cuffed) bark('cop-arrest', 8000);
      else if (voice) bark(`${voice}-order`);
      else if (edition) bark('news-extra', 90000);
    };

    return useGame.subscribe(() => {
      const now = performance.now();
      if (now - last < 150) return;
      last = now;
      scan();
    });
  }, []);
}
