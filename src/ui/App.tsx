import { lazy, Suspense, useState } from 'react';
import { useGame } from '../app/store';
import { installDeskTextures } from './desk/textures';
import { MainMenu } from './MainMenu';
import { Toast } from './Toast';
import { DialogFrame } from './DialogFrame';
import { TitleSequence } from './TitleSequence';

const GameScreen = lazy(() => import('./GameScreen').then((m) => ({ default: m.GameScreen })));
const NewGameScreen = lazy(() => import('./NewGameScreen').then((m) => ({ default: m.NewGameScreen })));
const GameOverScreen = lazy(() => import('./GameOverScreen').then((m) => ({ default: m.GameOverScreen })));

/** The title plays once a session, and not under automated checks (?audit). */
function titleWanted(): boolean {
  if (typeof window === 'undefined' || /[?&](audit|notitle)/.test(window.location.search) || navigator.webdriver) return false;
  try { return sessionStorage.getItem('og.titleSeen') !== '1'; } catch { return true; }
}

// The desk's wood and paper are painted once, before anything is drawn on them.
installDeskTextures();

export function App() {
  const [title, setTitle] = useState(titleWanted);
  const done = () => { try { sessionStorage.setItem('og.titleSeen', '1'); } catch { /* session only */ } setTitle(false); };
  return <><ScreenContent />{title && <TitleSequence onDone={done} />}<Toast /><LoadingSave /><VersionStamp /></>;
}

/** The release version in the corner of every screen (menu, planning, the
 * working week, dialogs), so a screenshot in a bug report says what it shows. */
function VersionStamp() {
  return <div className="version-stamp" aria-label={`Version ${__APP_VERSION__}`}>v{__APP_VERSION__}</div>;
}

function LoadingSave() {
  const name = useGame(s => s.loadingSave);
  const cancel = useGame(s => s.cancelLoad);
  if (name == null) return null;
  return <DialogFrame title="Opening saved city" onClose={cancel} width={420}>
    <div className="paper sheet">
      <div className="body" role="status"><h2>Opening your city…</h2><p>{name}</p></div>
      <div className="foot"><button className="btn" onClick={cancel}>Cancel</button></div>
    </div>
  </DialogFrame>;
}

function ScreenContent() {
  const screen = useGame((s) => s.screen);
  const worldSession = useGame((s) => s.worldSession);

  switch (screen) {
    case 'newGame':
      return (
        <Suspense fallback={null}>
          <NewGameScreen />
        </Suspense>
      );
    case 'game':
      return (
        <Suspense fallback={null}>
          <GameScreen key={worldSession} />
        </Suspense>
      );
    case 'gameOver':
      return (
        <Suspense fallback={null}>
          <GameOverScreen key={worldSession} />
        </Suspense>
      );
    default:
      return <MainMenu />;
  }
}
