import { useEffect, useState } from 'react';
import { useGame } from '../app/store';
import { OPENING_BRIEF, tutorialById } from '../app/tutorials';
import { cityDisplayName, type WorldState } from '../sim/types';
import { Kicker, Rivets } from './common';
import { UnderbossPortrait } from './UnderbossPortrait';
import { TutorialPointer } from './TutorialPointer';

const dismissedCards = new WeakSet<WorldState>();
const openingProgress = new WeakMap<WorldState, boolean[]>();

/** Lessons use their saved checklist. The campaign brief belongs to the current UI session. */
export function TutorialPanel({ showOpening = false }: { showOpening?: boolean }) {
  const sim = useGame((s) => s.sim);
  const attract = useGame((s) => s.attract);
  useGame((s) => s.version);
  const [dismissed, setDismissed] = useState<WorldState | null>(null);
  const [folded, setFolded] = useState<WorldState | null>(null);
  const world = sim?.world;
  const tutorial = tutorialById(world?.options.tutorialId);
  const opening = showOpening && !attract && world?.phase === 'week' && world.options.underbossGuidance === 'full' &&
    world.options.tutorialId == null && world.options.scenarioId == null;
  const steps = tutorial?.steps ?? (opening ? OPENING_BRIEF : []);
  const ticked = world?.tutorialProgress?.lessonId === tutorial?.id ? world?.tutorialProgress?.completed : [];
  const previous = opening && world ? openingProgress.get(world) : undefined;
  const done = steps.map((step, i) => !!(previous?.[i] || ticked?.includes(i) ||
    (world && sim && step.done(world, sim.playerGang.id))));

  useEffect(() => {
    if (opening && world && done.some((checked, i) => checked && !previous?.[i])) {
      openingProgress.set(world, done);
    }
  });

  if (!world || !steps.length) return null;
  if (dismissed === world || dismissedCards.has(world)) {
    if (!opening) return null;
    const reopen = () => {
      dismissedCards.delete(world);
      setDismissed(null);
      setFolded(null);
    };
    return (
      <button
        type="button"
        className="brass tutorial-card underboss-reopen"
        onClick={reopen}
        title="Reopen your Underboss"
        aria-label="Reopen your Underboss"
      >
        <img
          src={`${import.meta.env.BASE_URL}art/portraits/underboss/smile.webp`}
          alt=""
          aria-hidden="true"
          draggable={false}
        />
        <span>Underboss</span>
      </button>
    );
  }
  const isFolded = folded === world;
  const city = cityDisplayName(world);
  const title = tutorial?.name ?? `Establishing the Outfit in ${city}`;
  const kicker = tutorial ? `Lesson ${tutorial.id} of 4` : 'Your Underboss';
  const next = done.indexOf(false);
  // He greets first, then speaks to whichever job is up next.
  const voiceLine = !opening ? null : next === -1 ? 'underboss-done'
    : next === 0 && !done.some(Boolean) ? 'underboss-intro' : `underboss-step-${next}`;

  return (
    <div className={`brass tutorial-card${opening ? ' opening-brief' : ''}`} role="region" aria-label={`${kicker} · ${title}`}>
      {opening && !isFolded && <TutorialPointer target={next >= 0 ? steps[next]?.target : undefined} />}
      <div className="paper">
        <Rivets />
        <div className="head">
          {opening && <UnderbossPortrait line={voiceLine} />}
          <div className="head-title">
            <Kicker>{kicker}</Kicker>
            <h4>{title}</h4>
          </div>
          <div className="row" style={{ gap: 4 }}>
            <button className="btn sm" onClick={() => setFolded(isFolded ? null : world)} aria-expanded={!isFolded}
              aria-label={isFolded ? 'Open the card' : 'Fold the card'}>
              {isFolded ? '▾' : '▴'}
            </button>
            <button className="close" onClick={() => { dismissedCards.add(world); setDismissed(world); }} aria-label="Close">
              ×
            </button>
          </div>
        </div>
        {!isFolded && (
          <ol className="steps">
            {steps.map((step, i) => (
              <li key={step.text} className={done[i] ? 'done' : i === next ? 'now' : ''}>
                <span className="tick">{done[i] ? '✓' : i === next ? '▸' : ''}</span>
                <div>
                  <div className="step-text">{step.text}</div>
                  {i === next && <div className="hint">{step.hint}</div>}
                </div>
              </li>
            ))}
          </ol>
        )}
        {next === -1 && !isFolded && (
          <div className="foot-note">{tutorial ? 'That is the lesson. Play on, or start the next one from the main menu.' : 'Your outfit has a foothold in the city.'}</div>
        )}
      </div>
    </div>
  );
}
