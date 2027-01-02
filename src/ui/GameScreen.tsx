import { lazy, Suspense, useEffect } from 'react';
import { useGame } from '../app/store';
import { audio } from '../audio/audio';
import { useVoiceDirector } from '../audio/voice';
import { UnderbossDesk } from './UnderbossDesk';
import { cityDisplayName } from '../sim/types';
import { ORDERS } from '../sim/constants';
import { ArmoryRosterModal } from './ArmoryRosterModal';
import { AttractMode } from './AttractMode';
import { Blueprint } from './Blueprint';
import { BuildingPanel } from './BuildingPanel';
import { CityView } from './CityView';
import { ConfirmDialog } from './common';
import { HelpSheet } from './HelpSheet';
import { WeekHud } from './WeekHud';
import { useGameKeyboard } from './useGameKeyboard';
import { preloadLoadingArt } from './StreetLoading';

const Organizer = lazy(() => import('./organizer/Organizer').then((m) => ({ default: m.Organizer })));

export function GameScreen() {
  const sim = useGame((s) => s.sim);
  const jobCard = useGame((s) => s.jobCard);
  const staff = useGame(s => s.specialistCard);
  const pickMode = useGame((s) => s.pickMode);
  const planningView = useGame((s) => s.planningView);
  const weekPlanOpen = useGame((s) => s.weekPlanOpen);
  const organizerOpen = useGame((s) => s.organizerOpen);
  const armoryRosterOpen = useGame((s) => s.armoryRosterOpen);
  const helpOpen = useGame((s) => s.helpOpen);
  const setHelpOpen = useGame((s) => s.setHelpOpen);
  const quitPrompt = useGame((s) => s.quitPrompt);
  const savingToQuit = useGame((s) => s.savingToQuit);
  const savingSnapshot = useGame((s) => s.savingSnapshot);
  const streetLoading = useGame((s) => s.streetLoading);
  const setQuitPrompt = useGame((s) => s.setQuitPrompt);
  const saveAndQuit = useGame((s) => s.saveAndQuit);
  useGame((s) => s.version);
  const attract = useGame((s) => s.attract);

  const phase = useGame((s) => s.sim?.world.phase);
  useEffect(() => {
    audio.startMusic(phase === 'planning' ? 'planning' : 'week');
    preloadLoadingArt();
    return () => audio.stopMusic();
  }, []);
  // The score follows the phase: live RTS street play rotates through the noir jazz playlist.
  useEffect(() => { if (phase === 'week') audio.music('week'); else if (phase === 'planning') audio.music('planning'); }, [phase]);

  useGameKeyboard();
  useVoiceDirector();

  if (!sim) return null;
  const planning = sim.world.phase === 'planning';
  const planShown = planning ? planningView === 'plan' : weekPlanOpen;
  // A normal week boundary is saved and relaunched immediately for RTS play.
  // Do not flash the planning book during that short hand-off; it remains
  // available at any other time with O / the Book button.
  const organizerVisible = (planning && !streetLoading) || organizerOpen;
  if (attract) return <div className="game-shell working-interface attract-shell"><CityView /><AttractMode /></div>;

  const hint = (() => {
    if (jobCard) {
      const target = ORDERS[jobCard.type].target;
      if (target === 'area') return 'Click or drag to select; repeat over a selected area to clear · Shift-click a single site · Esc cancels';
      if (target === 'building') return 'Click the site on the map · Esc cancels the job card';
      if (target === 'person') return 'Pick the person from the Clipboard · Esc cancels the job card';
      if (target === 'point') return 'Click where they should go · Esc cancels the job card';
      return 'Confirm the order on the card · Esc cancels';
    }
    if (pickMode?.kind === 'lieutenantArea') return 'Click a block to give it to this crew, again to take it back · Esc when done';
    if (pickMode?.kind === 'policeArea') return 'Click the blocks the lawyer should tour, again to drop one · confirm on the Lawyer page · Esc when done';
    if (pickMode?.kind === 'specialist') return 'Choose a highlighted person or premises, or use the Clipboard · Esc cancels';
    if (pickMode?.kind === 'streetOrder')
      return pickMode.orderType === 'enterBuilding' ? 'Click one of your gang\'s buildings to enter and stay inside · Esc cancels'
        : ['goTo', 'guard', 'patrol'].includes(pickMode.orderType)
        ? pickMode.orderType === 'patrol' ? 'Click the other end of the patrol route · Esc cancels'
          : pickMode.orderType === 'guard' ? 'Click where they should hold position · Esc cancels'
          : 'Click where they should go · Esc cancels'
        : 'Click the person to target · Esc cancels';
    return null;
  })();

  return (
    <div className={`game-shell ${planning?'planning-interface':organizerOpen?'working-interface live-organizer-interface':'working-interface'}${!planning && weekPlanOpen ? ' week-plan-interface' : ''}`} onPointerDown={() => audio.ensure()}>
      <CityView />
      {planShown && <Blueprint />}

      {!planning && <WeekHud />}
      {organizerVisible && (
        <Suspense fallback={null}>
          <Organizer />
        </Suspense>
      )}
      {planning && !jobCard && !staff && <BuildingPanel />}
      {!planning && <BuildingPanel />}

      {(savingToQuit || savingSnapshot) && !streetLoading && <div className="modal-back" role="status"><div className="paper sheet">Saving your city…</div></div>}
      {hint && !jobCard && !staff && !(planShown && pickMode?.kind === 'lieutenantArea') && <div className="paper hint-pill">{hint}</div>}
      {helpOpen && <HelpSheet city={cityDisplayName(sim.world)} onClose={() => setHelpOpen(false)} />}
      {armoryRosterOpen && <ArmoryRosterModal />}
      {!streetLoading && <UnderbossDesk />}
      {quitPrompt && (
        <ConfirmDialog
          text="Leave this city and go back to the desk? The Autosave slot will keep your place."
          onYes={() => { void saveAndQuit(); }}
          onNo={() => setQuitPrompt(false)}
        />
      )}
    </div>
  );
}
