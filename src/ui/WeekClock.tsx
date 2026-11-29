import { useGame } from '../app/store';
import { SPEED_STAGES } from '../app/speed';
import { DAY_START_HOUR } from '../sim/constants';
import { dayDuration } from '../sim/calendar';
import { dayIndex } from '../sim/world';

export const WEEK_DAYS=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
/** The classic clock stops on Friday afternoon; the RTS clock uses whole days. */
export function minuteOfDay(minute:number, continuous=false) {
  return minute-dayIndex(minute, continuous)*dayDuration(continuous);
}
export function weekTime(minute:number, continuous=false) {
  const within=minuteOfDay(minute,continuous), h=((continuous?0:DAY_START_HOUR)+Math.floor(within/60))%24, m=within%60;
  return `${((h+11)%12)+1}:${String(m).padStart(2,'0')} ${h<12?'am':'pm'}`;
}

/** The live digital clock shares the original calendar and accelerator. */
export function weekTime24(minute: number, continuous = false) {
  const within = minuteOfDay(minute, continuous);
  const h = ((continuous ? 0 : DAY_START_HOUR) + Math.floor(within / 60)) % 24;
  return `${String(h).padStart(2,'0')}:${String(within % 60).padStart(2,'0')}`;
}

export function WeekClock() {
  const { speed, paused, finishingWeek, setPaused, setSpeed, cancelFinishWeek } = useGame();
  return <div className="rts-speed" role="group" aria-label="Game speed">
    <button title={paused ? 'Resume (P)' : 'Pause (P)'} aria-label={paused ? 'Resume' : 'Pause'} aria-pressed={paused && !finishingWeek}
      onClick={() => finishingWeek ? cancelFinishWeek() : setPaused(!paused)}>{paused ? '▶' : 'Ⅱ'}</button>
    {SPEED_STAGES.map(stage => <button key={stage} title={stage === 10 ? 'Maximum speed' : `${stage}× speed`}
      aria-label={stage === 10 ? 'Maximum speed' : `${stage}x`} aria-pressed={speed === stage && !paused && !finishingWeek}
      onClick={() => { if (finishingWeek) cancelFinishWeek(); setSpeed(stage); setPaused(false); }}>{stage === 10 ? 'Max' : stage + 'x'}</button>)}
  </div>;
}
