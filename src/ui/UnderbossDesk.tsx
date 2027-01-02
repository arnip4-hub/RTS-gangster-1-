import { useEffect, useState } from 'react';
import { act, useGame } from '../app/store';
import { resolveDilemma } from '../sim/api';
import { dilemmaById, dilemmaText, ensureFamily } from '../sim/dilemmas';
import { cityDisplayName, type GameOptions } from '../sim/types';
import { money } from '../sim/world';
import { audio } from '../audio/audio';
import { UnderbossPortrait } from './UnderbossPortrait';
import { Kicker } from './common';

type Guidance = NonNullable<GameOptions['underbossGuidance']>;

/**
 * The underboss's desk: his opening question (teach the ropes or not) and
 * the dilemmas he brings. The clock stands still while either is open.
 */
export function UnderbossDesk() {
  const sim = useGame((s) => s.sim);
  const attract = useGame((s) => s.attract);
  const notify = useGame((s) => s.notify);
  useGame((s) => s.version);
  const [reply, setReply] = useState<{ title: string; text: string } | null>(null);

  const w = sim?.world;
  const asking = !!w && !attract && w.phase === 'week' && w.options.underbossGuidance === 'ask';
  const pending = !attract && w?.phase === 'week' ? w.underboss?.pending : undefined;
  const def = dilemmaById(pending?.id);
  const open = asking || !!def || !!reply;

  useEffect(() => { if (open) audio.pageTurn(); }, [open, def?.id]);

  if (!w || !sim || !open) return null;
  const gang = sim.playerGang;

  const choose = (guidance: Guidance) => {
    audio.plaque();
    act((s) => { s.world.options.underbossGuidance = guidance; if (guidance !== 'off') ensureFamily(s.world); });
    // Remember the choice for the next new game too.
    useGame.getState().setOptions({ underbossGuidance: guidance });
  };

  if (asking) {
    const city = cityDisplayName(w);
    return (
      <div className="underboss-desk-backdrop" role="dialog" aria-modal="true" aria-label="Your underboss">
        <div className="brass underboss-desk">
          <div className="paper">
            <div className="underboss-desk-head">
              <UnderbossPortrait line="underboss-welcome" size="lg" />
              <div>
                <Kicker>Your Underboss</Kicker>
                <h3>Welcome to {city}, boss.</h3>
                <p>
                  I've run the streets of {city} for twenty years. Want me to walk you through how things work
                  around here, or do you already know the ropes?
                </p>
              </div>
            </div>
            <div className="underboss-choices">
              <button type="button" className="underboss-choice btn brass" onClick={() => choose('full')}>
                <b>Show me the ropes</b><span>Step-by-step lessons as you play, plus my advice and decisions along the way.</span>
              </button>
              <button type="button" className="underboss-choice btn" onClick={() => choose('events')}>
                <b>I know the ropes</b><span>No lessons. I'll still bring you the decisions only the boss can make.</span>
              </button>
              <button type="button" className="underboss-choice btn" onClick={() => choose('off')}>
                <b>Leave me be</b><span>No lessons and no interruptions.</span>
              </button>
            </div>
            <p className="underboss-foot muted tiny">You can set this for new games under Game Options.</p>
          </div>
        </div>
      </div>
    );
  }

  if (reply) {
    return (
      <div className="underboss-desk-backdrop" role="dialog" aria-modal="true" aria-label={reply.title}>
        <div className="brass underboss-desk">
          <div className="paper">
            <div className="underboss-desk-head">
              <UnderbossPortrait line={null} size="lg" />
              <div>
                <Kicker>Your Underboss</Kicker>
                <h3>{reply.title}</h3>
                <p>{reply.text}</p>
              </div>
            </div>
            <div className="underboss-choices single">
              <button type="button" className="btn brass" autoFocus onClick={() => { audio.plaque(); setReply(null); }}>Back to business</button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!def || !pending) return null;
  const title = dilemmaText(w, def.title, def);
  return (
    <div className="underboss-desk-backdrop" role="dialog" aria-modal="true" aria-label={title}>
      <div className="brass underboss-desk">
        <div className="paper">
          <div className="underboss-desk-head">
            <UnderbossPortrait line={def.voice} size="lg" />
            <div>
              <Kicker>A Matter for the Boss · game paused</Kicker>
              <h3>{title}</h3>
              <p>{dilemmaText(w, def.text, def)}</p>
            </div>
          </div>
          <div className="underboss-choices">
            {def.choices.map((c, i) => {
              const cost = c.effects.cash ?? 0;
              const short = cost < 0 && gang.cash < -cost;
              return (
                <button key={i} type="button" className={`underboss-choice btn${i === 0 ? ' brass' : ''}`} disabled={short}
                  title={short ? `You have ${money(gang.cash)}` : undefined}
                  onClick={() => {
                    audio.plaque();
                    const r = act((s) => resolveDilemma(s.world, gang.id, i));
                    if (!r) return;
                    if (!r.ok) { notify({ ok: false, error: r.error }); return; }
                    setReply({ title, text: r.reply });
                  }}>
                  <b>{dilemmaText(w, c.label, def)}</b>
                  <span>{dilemmaText(w, c.detail, def)}{short ? ' · not enough cash' : ''}</span>
                </button>
              );
            })}
          </div>
          <dl className="underboss-info">
            <div><dt>Cash</dt><dd>{money(gang.cash)}</dd></div>
            <div><dt>FBI interest</dt><dd>{Math.round(gang.suspicion)}%</dd></div>
            <div><dt>Goodwill</dt><dd>{Math.round(gang.goodwill)}</dd></div>
            <div><dt>Popularity</dt><dd>{Math.round(gang.popularity)}</dd></div>
          </dl>
        </div>
      </div>
    </div>
  );
}
