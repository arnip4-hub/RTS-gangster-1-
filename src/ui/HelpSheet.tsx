import { LAKEHAVEN } from '../sim/types';
import { TUTORIALS } from '../app/tutorials';
import { Modal } from './common';

/** The short briefing from the main menu, also opened in the game with `?`. */
export function HelpSheet({ city = LAKEHAVEN, onClose, onStartLesson }: { city?: string; onClose: () => void; onStartLesson?: (id: number) => void }) {
  return (
    <Modal title="How to Play" kicker="A short briefing · four pages" onClose={onClose} width={900}>
      <p style={{ fontSize: 15, margin: '0 0 16px', lineHeight: 1.5 }}>
        You run one of four gangs in {city}. New campaigns drop straight onto the live streets outside your headquarters.
      </p>
      <p>Use Tab and Shift+Tab to move between controls, Enter or Space to activate them,
        and the arrow keys to change Organizer tabs. Choose on map lets you search for
        people, sites and blocks to select targets without using the canvas. Dialogs keep
        keyboard focus inside them; Escape closes them and returns to the previous control.</p>
      <div className="help-grid">
        <div>
          <h4>The Gang Organizer</h4>
          <p>
            Open the Organizer whenever you need it. Organise crews, buy weapons and premises, bribe officials,
            and dispatch each lieutenant on live orders — check the readiness badge beside their name to see who is available.
          </p>
        </div>
        <div>
          <h4>The Working Week</h4>
          <p>
            New campaigns play through Monday to Sunday, including the night. Weekly accounts settle while
            people, vehicles and active orders stay in the city. Your hoods carry out their orders while the police, the FBI
            and three rival gangs go about their business. You can speed time up, follow anyone, and give live
            orders on the street — kill, assault, tail or go to. Select a person to open a Tagged Window:
            it follows them while you explore elsewhere. Its Street/Rooftop toggle is independent of the main
            view; Center View brings the main camera back to them. Roofs open automatically in Street View.
            Use Remove buildings (Shift+B) to expose all the pavements. Press B to open Businesses, or I for HQ Armory &amp; Roster. The top bar selects crews (1–8), HQ Pool, or Guards (G); T pins or unpins a Tagged Watch Window.
            The clock and its speed controls are at the bottom right. Use &lt; and &gt; to change speed.
            P pauses time. W/A/S/D or the arrow keys pan the map. Message buttons (F5–F8) open reports;
            the separate filters inside the Message Box control which reports slow accelerated time.
          </p>
        </div>
        <div>
          <h4>Winning</h4>
          <p>
            Eliminate every rival gang, get yourself elected Mayor, or accumulate $250,000 in clean assets and go
            straight. Lose by being killed, convicted, bankrupted, or beaten to the mayoralty.
          </p>
        </div>
        <div>
          <h4>The one rule that matters</h4>
          <p>
            Illegal businesses earn far more than legal ones. Buy any legal shop or apartment block, then use
            Set Up Business directly on it to open an illegal operation inside — the closer the front matches
            the trade, the longer the FBI takes to find it. Money you cannot explain is what puts you in prison.
          </p>
        </div>
      </div>
      {onStartLesson && (
        <div className="help-lessons">
          <h4>Four lessons</h4>
          <p className="muted">Each starts a quiet city with a card of things to do, ticked off as you do them.</p>
          <div className="row wrap" style={{ gap: 6 }}>
            {TUTORIALS.map((t) => (
              <button key={t.id} className="btn" title={t.blurb} onClick={() => onStartLesson(t.id)}>
                {t.id}. {t.name}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="help-keys">
        <h4>Keys</h4>
        <p>
          <b>Organizer:</b> O open/close Book · F1–F8 sections · 1–8 lieutenants · C clipboard · H hoods · V vehicles · W weapons ·
          Enter confirms a job card · Esc cancels · Ctrl+S save · Ctrl+L load · Ctrl+Q quit · ? this sheet
        </p>
        <p>
          <b>City:</b> P pause · W/A/S/D or arrows pan (Shift faster) · M or Insert City Plan · Home Rooftop · Page Up Street · Tab toggles Street
          and Rooftop · Space jumps/cycles live alerts · 1–8 select crews (double-tap centers) · G guards · T pin watch · R run mode · &lt; &gt; time ·
          B Businesses · I HQ Armory &amp; Roster · Shift+B Hide / Remove buildings · F Find · Shift+F Flip / Reverse camera · F1–F4 street orders
          (Kill, Assault, Tail, Go To) · F5–F8 message boxes (F5 Combat, F6 Police, F7 Failed, F8 Waiting) · Esc cancel · Ctrl+Q quit
        </p>
      </div>
    </Modal>
  );
}
