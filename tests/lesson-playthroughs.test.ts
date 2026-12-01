import { describe, expect, it } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { applyTutorial, captureTutorialProgress, TUTORIALS } from '../src/app/tutorials';
import { useGame } from '../src/app/store';
import { Sim } from '../src/sim/sim';
import { playLesson } from './helpers/lesson-player';

describe('complete lessons through public game actions', () => {
  it.each(TUTORIALS)('completes $name with a mid-lesson save/load', async tutorial => {
    useGame.getState().startGame(applyTutorial(defaultGameOptions(), tutorial));
    const result = await playLesson({
      sim: () => useGame.getState().sim!,
      changed: async () => { useGame.getState().bump(); },
      visit: async view => { useGame.getState().recordTutorialVisit(view); },
      week: async () => {
        const s = useGame.getState().sim!;
        s.launchWeek(); useGame.getState().bump();
        const startWeek = s.world.week;
        const targetMinute = s.world.minute + 24 * 60 + 60;
        // Advance ~one RTS day per round (finishing any active settlement) so
        // live multi-step lessons issue follow-up orders without idling 7 days.
        while (s.world.phase === 'week') {
          s.finishWeekSlice();
          const done = captureTutorialProgress(s.world);
          if (done.length === 5 || (tutorial.id === 1 && done.includes(3))) break;
          if (s.world.settlementStage == null && (s.world.week > startWeek || s.world.minute >= targetMinute)) break;
        }
        useGame.getState().bump();
      },
      checkpoint: async () => {
        const sim = useGame.getState().sim!;
        const restored = Sim.fromSave(JSON.parse(JSON.stringify(sim.world)));
        useGame.setState({ sim: restored });
      },
    });
    expect(result.completed.slice().sort()).toEqual([0, 1, 2, 3, 4]);
    expect(result.checkpointed).toBe(true);
  }, 180000);
});
