import { describe, expect, it } from 'vitest';
import { newKingsboroughCampaignOptions } from '../src/app/newGame';
import { campaignMinute, FULL_DAY_MINUTES } from '../src/sim/calendar';
import { DILEMMAS, dilemmaById, dilemmaText, ensureFamily, resolveDilemma, tickDilemmas, underbossHoldsClock } from '../src/sim/dilemmas';
import { validateSaveWorld } from '../src/sim/saveSchema';
import { Sim } from '../src/sim/sim';
import type { WorldState } from '../src/sim/types';

function world(guidance?: 'ask' | 'full' | 'events' | 'off'): { sim: Sim; w: WorldState } {
  const sim = new Sim({ ...newKingsboroughCampaignOptions(), citySize: 12, cityHeight: undefined, cityLayout: 'varied', metropolisLayout: undefined, seed: 4242, underbossGuidance: guidance });
  sim.world.phase = 'week';
  return { sim, w: sim.world };
}

/** Runs the hourly check across `days` game days without advancing the whole sim. */
function runDays(w: WorldState, days: number): void {
  for (let h = 0; h < days * 24; h++) {
    w.minute = (w.minute - (w.minute % 60)) + 60;
    tickDilemmas(w, false);
    if (w.underboss?.pending) return;
  }
}

describe('Underboss dilemmas', () => {
  it('defines a dozen dilemmas, each with two or three choices and a voice line', () => {
    expect(DILEMMAS.length).toBeGreaterThanOrEqual(12);
    for (const d of DILEMMAS) {
      expect(d.choices.length).toBeGreaterThanOrEqual(2);
      expect(d.choices.length).toBeLessThanOrEqual(3);
      expect(d.voice).toMatch(/^dilemma-/);
    }
  });

  it('gives the boss a stable family with a daughter and a son', () => {
    const a = ensureFamily(world('events').w);
    const b = ensureFamily(world('events').w);
    expect(a).toEqual(b);
    expect(a.children.some((c) => c.female)).toBe(true);
    expect(a.children.some((c) => !c.female)).toBe(true);
  });

  it('stays silent without guidance, when off, and under autopilot', () => {
    for (const g of [undefined, 'off'] as const) {
      const { w } = world(g);
      runDays(w, 10);
      expect(w.underboss?.pending).toBeUndefined();
    }
    const { w } = world('events');
    for (let h = 0; h < 240; h++) { w.minute += 60; tickDilemmas(w, true); }
    expect(w.underboss?.pending).toBeUndefined();
  });

  it('raises a dilemma after a few days, holds the clock, and applies the chosen effects', () => {
    const { sim, w } = world('events');
    const start = campaignMinute(w);
    runDays(w, 8);
    const pending = w.underboss?.pending;
    expect(pending).toBeDefined();
    expect(pending!.raisedAt - start).toBeGreaterThanOrEqual(2 * FULL_DAY_MINUTES);
    expect(underbossHoldsClock(w)).toBe(true);

    const def = dilemmaById(pending!.id)!;
    expect(dilemmaText(w, def.text, def)).not.toMatch(/\{(child|spouse|rival)\}/);
    const gang = sim.playerGang;
    gang.cash = 100_000;
    const choice = def.choices.findIndex((c) => (c.effects.cash ?? 0) !== 0);
    const pick = choice >= 0 ? choice : 0;
    const before = gang.cash;
    const r = resolveDilemma(w, gang.id, pick);
    expect(r.ok).toBe(true);
    expect(gang.cash).toBe(before + (def.choices[pick].effects.cash ?? 0));
    expect(w.underboss?.pending).toBeUndefined();
    expect(w.underboss?.history?.at(-1)).toMatchObject({ id: def.id, choice: pick });
    expect(underbossHoldsClock(w)).toBe(false);
    expect(() => validateSaveWorld(JSON.parse(JSON.stringify(w)))).not.toThrow();
  });

  it('refuses a choice the boss cannot afford and never repeats a dilemma', () => {
    const { sim, w } = world('events');
    const seen: string[] = [];
    for (let i = 0; i < 6; i++) {
      runDays(w, 10);
      const p = w.underboss?.pending;
      if (!p) break;
      const def = dilemmaById(p.id)!;
      const costly = def.choices.findIndex((c) => (c.effects.cash ?? 0) < 0);
      if (costly >= 0) {
        sim.playerGang.cash = 0;
        expect(resolveDilemma(w, sim.playerGang.id, costly).ok).toBe(false);
      }
      sim.playerGang.cash = 100_000;
      expect(resolveDilemma(w, sim.playerGang.id, def.choices.length - 1).ok).toBe(true);
      seen.push(def.id);
    }
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("waits on the opening question when guidance is 'ask'", () => {
    const { w } = world('ask');
    expect(underbossHoldsClock(w)).toBe(true);
  });
});
