import { useEffect } from 'react';
import { useGame } from '../app/store';
import type { KeyboardPanMode } from '../render/scene/sceneCamera';
import { VIEW_ZOOM, viewForZoom } from '../render/viewModes';
import type { MessageCategory } from '../sim/types';
import { blueprintApi } from './Blueprint';
import { cameraApi } from './CityView';
import {
  selectCrewByNumber,
  selectCrewTab,
  toggleSelectedPersonWatch,
} from './HoodsCommandBar';
import {
  closeBusinessOverview,
  closeLiveBook,
  openLiveBook,
  openWeekSection,
} from './weekQuickNavigation';

export type PannableCamera = Pick<NonNullable<typeof cameraApi.ref>, 'panBy'>;
export type KeyboardPannableCamera = {
  panKeyboard?: (
    nx: number,
    ny: number,
    dtSeconds: number,
    mode?: KeyboardPanMode,
    fast?: boolean,
  ) => void;
  panBy?: (dx: number, dy: number) => void;
};

export type NavDirection = 'up' | 'down' | 'left' | 'right';

/** Direction the player wants to travel on screen (retained for single-step `panMapWithKeys` callers & tests). */
const MAP_PAN_KEYS: Record<string, readonly [number, number]> = {
  w: [0, -52],
  ArrowUp: [0, -52],
  a: [-52, 0],
  ArrowLeft: [-52, 0],
  s: [0, 52],
  ArrowDown: [0, 52],
  d: [52, 0],
  ArrowRight: [52, 0],
};

export const CREW_DOUBLE_TAP_MS = 400;
let lastCrewKeyTap: { key: string; at: number } | null = null;

const heldNavKeys = new Set<NavDirection>();
let shiftBoostHeld = false;
let panRafId = 0;
let lastPanFrameMs = 0;

export function resetCrewHotkeyState(): void {
  lastCrewKeyTap = null;
}

export function normalizeNavKey(key: string): NavDirection | null {
  switch (key) {
    case 'w':
    case 'W':
    case 'ArrowUp':
      return 'up';
    case 's':
    case 'S':
    case 'ArrowDown':
      return 'down';
    case 'a':
    case 'A':
    case 'ArrowLeft':
      return 'left';
    case 'd':
    case 'D':
    case 'ArrowRight':
      return 'right';
    default:
      return null;
  }
}

export function heldNavVector(held: ReadonlySet<NavDirection> = heldNavKeys): {
  nx: number;
  ny: number;
} {
  return {
    nx: (held.has('right') ? 1 : 0) - (held.has('left') ? 1 : 0),
    ny: (held.has('down') ? 1 : 0) - (held.has('up') ? 1 : 0),
  };
}

export function getHeldNavKeys(): ReadonlySet<NavDirection> {
  return heldNavKeys;
}

function stopPanLoop(): void {
  if (panRafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
    window.cancelAnimationFrame(panRafId);
  }
  panRafId = 0;
  lastPanFrameMs = 0;
}

export function clearHeldNavKeys(): void {
  heldNavKeys.clear();
  shiftBoostHeld = false;
  stopPanLoop();
}

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  return (
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    (el as HTMLElement).isContentEditable
  );
}

function isTypingOrModalActive(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.querySelector('[aria-modal="true"]')) return true;
  return isEditableElement(document.activeElement);
}

/**
 * Advance one frame of smooth held-key camera panning across 3D CityView or 2D CityPlan.
 * Automatically clears held keys if a modal or text input took focus.
 */
export function stepHeldCameraPan(
  dtSeconds: number,
  overrides: {
    mode?: KeyboardPanMode;
    view?: 'city' | 'plan';
    camera3d?: KeyboardPannableCamera | null;
    planCamera?: PannableCamera | null;
    fast?: boolean;
  } = {},
): boolean {
  if (!heldNavKeys.size) return false;
  if (isTypingOrModalActive()) {
    clearHeldNavKeys();
    return false;
  }
  const s = useGame.getState();
  if (
    !s.sim ||
    s.businessOverviewOpen ||
    s.savingToQuit ||
    s.savingSnapshot
  ) {
    clearHeldNavKeys();
    return false;
  }
  const { nx, ny } = heldNavVector(heldNavKeys);
  if (nx === 0 && ny === 0) return false;
  if (!(dtSeconds > 0) || !Number.isFinite(dtSeconds)) return false;

  const dt = Math.min(0.1, dtSeconds);
  const planning = s.sim.world.phase === 'planning';
  const view =
    overrides.view ?? (planning ? s.planningView : s.weekPlanOpen ? 'plan' : 'city');
  const fast = overrides.fast ?? shiftBoostHeld;
  const mode = overrides.mode ?? s.keyboardPanMode;

  if (view === 'plan') {
    const planCam = overrides.planCamera !== undefined ? overrides.planCamera : blueprintApi.ref;
    if (!planCam) return false;
    const len = Math.hypot(nx, ny) || 1;
    const pxSpeed = 520 * (fast ? 1.85 : 1);
    planCam.panBy((nx / len) * pxSpeed * dt, (ny / len) * pxSpeed * dt);
    return true;
  }

  const cam3d = overrides.camera3d !== undefined ? overrides.camera3d : cameraApi.ref;
  if (!cam3d) return false;
  if (cam3d.panKeyboard) {
    cam3d.panKeyboard(nx, ny, dt, mode, fast);
    return true;
  }
  if (cam3d.panBy) {
    const len = Math.hypot(nx, ny) || 1;
    const pxSpeed = 420 * (fast ? 1.85 : 1);
    cam3d.panBy((-nx / len) * pxSpeed * dt, (-ny / len) * pxSpeed * dt);
    return true;
  }
  return false;
}

function ensurePanLoop(): void {
  if (
    panRafId ||
    !heldNavKeys.size ||
    typeof window === 'undefined' ||
    typeof window.requestAnimationFrame !== 'function'
  ) {
    return;
  }
  lastPanFrameMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const tick = (now: number) => {
    panRafId = 0;
    if (!heldNavKeys.size) {
      lastPanFrameMs = 0;
      return;
    }
    const elapsedSec = Math.max(0.001, Math.min(0.1, (now - lastPanFrameMs) / 1000));
    lastPanFrameMs = now;
    stepHeldCameraPan(elapsedSec);
    if (heldNavKeys.size) {
      panRafId = window.requestAnimationFrame(tick);
    }
  };
  panRafId = window.requestAnimationFrame(tick);
}

/** Handle one discrete RTS map-navigation key step (preserved for existing unit tests). */
export function panMapWithKeys(
  key: string,
  camera: PannableCamera | null = cameraApi.ref,
  view: 'city' | 'plan' = 'city',
): boolean {
  const delta = MAP_PAN_KEYS[key.length === 1 ? key.toLowerCase() : key];
  if (!delta) return false;
  const direction = view === 'city' ? -1 : 1;
  camera?.panBy(delta[0] * direction, delta[1] * direction);
  return true;
}

export interface GameKeyEventLike {
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
  preventDefault?: () => void;
}

export function handleGameKeyUp(e: Pick<GameKeyEventLike, 'key' | 'shiftKey'>): boolean {
  if (e.key === 'Shift') {
    shiftBoostHeld = false;
    return false;
  }
  if (e.shiftKey !== undefined) shiftBoostHeld = !!e.shiftKey;
  const dir = normalizeNavKey(e.key);
  if (!dir) return false;
  const removed = heldNavKeys.delete(dir);
  if (!heldNavKeys.size) stopPanLoop();
  return removed;
}

/**
 * Pure keyboard dispatcher shared by `useGameKeyboard` and unit tests.
 * Returns `true` when the key was handled by the game HUD.
 */
export function handleGameKeyDown(
  e: GameKeyEventLike,
  target: Element | null = null,
  nowMs?: number,
): boolean {
  if (e.defaultPrevented) {
    clearHeldNavKeys();
    return false;
  }
  const prevent = () => e.preventDefault?.();
  const s0 = useGame.getState();
  const activeEl =
    target ?? (typeof document !== 'undefined' ? document.activeElement : null);
  if (!isEditableElement(activeEl) && !s0.quitPrompt && !e.ctrlKey && !e.altKey && !e.metaKey) {
    if (!e.shiftKey && e.key.toLowerCase() === 'i' && s0.armoryRosterOpen) {
      clearHeldNavKeys();
      prevent();
      if (!e.repeat) s0.closeArmoryRoster();
      return true;
    }
    if (e.key === '?' && s0.helpOpen) {
      clearHeldNavKeys();
      prevent();
      if (!e.repeat) s0.setHelpOpen(false);
      return true;
    }
    if (e.key === 'Escape' && (s0.helpOpen || s0.armoryRosterOpen)) {
      clearHeldNavKeys();
      prevent();
      if (s0.helpOpen) s0.setHelpOpen(false);
      else s0.closeArmoryRoster();
      return true;
    }
  }
  if (typeof document !== 'undefined' && document.querySelector('[aria-modal="true"]')) {
    clearHeldNavKeys();
    return false;
  }

  if (useGame.getState().businessOverviewOpen && e.key === 'Escape') {
    prevent();
    closeLiveBook();
    useGame.getState().setPlanningView('city');
    return true;
  }
  if (target?.closest?.('button, [role=tab]') && (e.key === ' ' || e.key === 'Enter')) {
    return false;
  }
  if (isEditableElement(target)) {
    clearHeldNavKeys();
    return false;
  }

  const s = useGame.getState();
  if (s.savingToQuit || s.savingSnapshot) {
    clearHeldNavKeys();
    prevent();
    return true;
  }
  const world = s.sim?.world;
  if (!world) return false;

  if (e.key === 'Shift' && heldNavKeys.size > 0) {
    shiftBoostHeld = true;
  }

  // Space in live RTS play ONLY jumps/cycles active spatial alerts at street zoom —
  // NEVER falls through to pop the camera out into roof zoom when zero unread alerts remain!
  if (
    world.phase !== 'planning' &&
    e.key === ' ' &&
    !e.ctrlKey &&
    !e.altKey &&
    !e.metaKey &&
    !(target && (target.tagName === 'BUTTON' || target.tagName === 'A'))
  ) {
    prevent();
    if (s.jumpToLatestAlert()) {
      cameraApi.ref?.setZoom(VIEW_ZOOM.street);
    }
    return true;
  }

  // Businesses uses [B] exclusively so F7 remains free for Failed Order messages!
  if (s.businessOverviewOpen) {
    if (!e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'b') {
      prevent();
      closeBusinessOverview();
    }
    return true;
  }
  if (!e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'i') {
    prevent();
    if (!e.repeat) {
      if (s.armoryRosterOpen) s.closeArmoryRoster();
      else s.openArmoryRoster();
    }
    return true;
  }
  if (!e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'b') {
    prevent();
    if (!e.repeat) openWeekSection('businesses');
    return true;
  }

  const planning = world.phase === 'planning';
  const gang = s.sim!.playerGang;
  const organizerTabs: Record<string, Parameters<typeof s.setTab>[0]> = {
    F1: 'lieutenants',
    F2: 'accountant',
    F3: 'lawyer',
    F4: 'diplomacy',
    F5: 'newspaper',
    F6: 'graphs',
    F8: 'options',
  };

  if (e.ctrlKey && (e.key === 's' || e.key === 'S')) {
    prevent();
    if (!e.repeat) void s.autosave();
    return true;
  }
  if (e.ctrlKey && (e.key === 'l' || e.key === 'L')) {
    prevent();
    if (planning) s.setTab('options');
    return true;
  }
  if (e.ctrlKey && (e.key === 'q' || e.key === 'Q')) {
    prevent();
    s.setQuitPrompt(true);
    return true;
  }
  if (e.key === '?') {
    s.setHelpOpen(!s.helpOpen);
    return true;
  }
  if (!planning && !e.ctrlKey && !e.altKey && (e.key === 'o' || e.key === 'O')) {
    prevent();
    if (s.organizerOpen) closeLiveBook();
    else openLiveBook();
    return true;
  }
  if (!planning && !e.ctrlKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === 'm') {
    prevent();
    if (s.organizerOpen) closeLiveBook();
    else {
      s.setWeekPlanOpen(!s.weekPlanOpen);
      cameraApi.ref?.setZoom(s.weekPlanOpen ? VIEW_ZOOM.street : VIEW_ZOOM.plan);
    }
    return true;
  }

  // In Organizer (both planning and live Book), C/H/V open their resource sheets directly.
  if (
    (planning || s.organizerOpen) &&
    !s.jobCard &&
    !s.specialistCard &&
    !e.ctrlKey &&
    !e.altKey &&
    !e.metaKey &&
    !e.shiftKey
  ) {
    const letter = e.key.toLowerCase();
    if (letter === 'c') {
      prevent();
      s.setTab('lieutenants');
      s.setSheet({ kind: 'clipboard' });
      return true;
    }
    if (letter === 'h') {
      prevent();
      s.setTab('lieutenants');
      s.setSheet({ kind: 'hoods' });
      return true;
    }
    if (letter === 'v') {
      prevent();
      s.setTab('lieutenants');
      s.setSheet({ kind: 'vehicles' });
      return true;
    }
  }
  if (planning && !e.ctrlKey && !e.altKey) {
    const letter = e.key.toLowerCase();
    if (letter === 'w' && s.organizerOpen) {
      s.setTab('lieutenants');
      s.setSheet({ kind: 'weapons' });
      return true;
    }
    if (e.key === 'Enter' && s.jobCard && typeof document !== 'undefined') {
      (document.querySelector('.jobcard .foot button.brass') as HTMLButtonElement | null)?.click();
      return true;
    }
  }

  // Smooth 60 FPS multi-key camera panning (W/A/S/D and Arrow keys; Shift boosts 1.85×)
  if (!e.ctrlKey && !e.altKey && !e.metaKey) {
    const navDir = normalizeNavKey(e.key);
    if (navDir) {
      prevent();
      shiftBoostHeld = !!e.shiftKey;
      heldNavKeys.add(navDir);
      ensurePanLoop();
      return true;
    }
  }

  if (!planning) {
    if (
      !s.organizerOpen &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey &&
      !e.shiftKey &&
      e.key.toLowerCase() === 'r'
    ) {
      prevent();
      if (!e.repeat) s.toggleSelectedRunMode();
      return true;
    }
    if (
      !s.organizerOpen &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey &&
      !e.shiftKey &&
      e.key.toLowerCase() === 't'
    ) {
      prevent();
      if (!e.repeat) toggleSelectedPersonWatch();
      return true;
    }
    if (
      !s.organizerOpen &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey &&
      !e.shiftKey &&
      e.key.toLowerCase() === 'g' &&
      Array.isArray(gang.guardPoolIds)
    ) {
      prevent();
      if (!e.repeat) selectCrewTab('guards');
      return true;
    }
    if (s.organizerOpen && organizerTabs[e.key]) {
      prevent();
      if (e.key === 'F7' && e.shiftKey) s.setTab('maps');
      else s.setTab(organizerTabs[e.key]);
      return true;
    }
    if (s.organizerOpen && e.key === 'F7' && e.shiftKey) {
      prevent();
      s.setTab('maps');
      return true;
    }

    const streetKeys: Record<string, 'kill' | 'assault' | 'tail' | 'goTo'> = {
      F1: 'kill',
      F2: 'assault',
      F3: 'tail',
      F4: 'goTo',
    };
    const kind = streetKeys[e.key];
    if (kind) {
      prevent();
      const ids = (
        s.selectedPersonIds.length
          ? s.selectedPersonIds
          : s.selectedPersonId != null
            ? [s.selectedPersonId]
            : []
      ).filter((id) => world.people[id]?.status === 'active');
      if (ids.length && ids.every((id) => world.people[id]?.gangId === gang.id)) {
        if (kind !== 'goTo' && s.weekPlanOpen) {
          s.setWeekPlanOpen(false);
          cameraApi.ref?.setZoom(VIEW_ZOOM.roof);
        }
        s.setPickMode({ kind: 'streetOrder', orderType: kind, personIds: ids });
        s.notify(kind === 'goTo' ? 'Click where they should go.' : 'Click the person to target.');
      } else {
        s.notify('Pick one of your own people first.');
      }
      return true;
    }

    const boxKeys: Record<string, MessageCategory> = {
      F5: 'combat',
      F6: 'police',
      F7: 'failed',
      F8: 'waiting',
    };
    const box = boxKeys[e.key];
    if (box) {
      prevent();
      s.setMessageBox(s.messageBox === box ? null : box);
      return true;
    }

    if (e.key >= '1' && e.key <= '8' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      prevent();
      if (e.repeat) return true;
      const idx = Number(e.key);
      if (s.organizerOpen) {
        const teamId = gang.teamIds[idx - 1];
        if (teamId != null) {
          s.selectTeam(teamId);
          s.setTab('lieutenants');
          s.bump();
        }
        return true;
      }
      const now = nowMs ?? Date.now();
      const doubleTap =
        lastCrewKeyTap != null &&
        lastCrewKeyTap.key === e.key &&
        now - lastCrewKeyTap.at >= 0 &&
        now - lastCrewKeyTap.at <= CREW_DOUBLE_TAP_MS;
      lastCrewKeyTap = doubleTap ? null : { key: e.key, at: now };
      selectCrewByNumber(idx, { centerCamera: doubleTap });
      return true;
    }
  }

  switch (e.key) {
    case 'F1':
      if (planning) {
        s.setTab('lieutenants');
        return true;
      }
      break;
    case 'F2':
      if (planning) {
        s.setTab('accountant');
        return true;
      }
      break;
    case 'F3':
      if (planning) {
        s.setTab('lawyer');
        return true;
      }
      break;
    case 'F4':
      if (planning) {
        s.setTab('diplomacy');
        return true;
      }
      break;
    case 'F5':
      if (planning) {
        s.setTab('newspaper');
        return true;
      }
      break;
    case 'F6':
      if (planning) {
        s.setTab('graphs');
        return true;
      }
      break;
    case 'F7':
      if (planning && e.shiftKey) {
        s.setTab('maps');
        return true;
      }
      break;
    case 'F8':
      if (planning) {
        s.setTab('options');
        return true;
      }
      break;
    case 'p':
    case 'P':
      if (!planning) {
        s.setPaused(!s.paused);
        return true;
      }
      break;
    case '>':
    case '.':
      s.speedUp();
      return true;
    case '<':
    case ',':
      s.speedDown();
      return true;
    case 'Insert':
      if (planning) s.setPlanningView('plan');
      else s.setWeekPlanOpen(true);
      cameraApi.ref?.setZoom(VIEW_ZOOM.plan);
      return true;
    case 'Home':
    case 'PageDown':
      if (planning) s.setPlanningView('city');
      else s.setWeekPlanOpen(false);
      cameraApi.ref?.setZoom(VIEW_ZOOM.roof);
      return true;
    case 'PageUp':
      if (planning) s.setPlanningView('city');
      else s.setWeekPlanOpen(false);
      cameraApi.ref?.setZoom(VIEW_ZOOM.street);
      return true;
    case 'Tab': {
      if (!planning && !s.organizerOpen && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const z = cameraApi.ref?.getZoom() ?? VIEW_ZOOM.street;
        s.setWeekPlanOpen(false);
        cameraApi.ref?.setZoom(
          viewForZoom(z) === 'street' ? VIEW_ZOOM.roof : VIEW_ZOOM.street,
        );
        prevent();
        return true;
      }
      break;
    }
    case 'b':
    case 'B':
      if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
        prevent();
        cameraApi.ref?.toggleBuildingsRemoved();
        return true;
      }
      break;
    case 'f':
    case 'F':
      if (!e.ctrlKey && !e.altKey && !e.metaKey) {
        if (e.shiftKey) {
          prevent();
          cameraApi.ref?.flipView();
          return true;
        }
        if (typeof document !== 'undefined') {
          const btn = (document.querySelector('.rts-find') ??
            document.querySelector('.map-access-floating')) as HTMLButtonElement | null;
          btn?.click();
        }
        prevent();
        return true;
      }
      break;
    case 'Escape':
      if (s.sheet) s.setSheet(null);
      else if (s.jobCard) s.cancelJobCard();
      else if (s.specialistCard) s.cancelSpecialistCard();
      else if (s.pickMode) s.setPickMode(null);
      else if (!planning && s.organizerOpen) closeLiveBook();
      else if (s.messageBox) s.setMessageBox(null);
      else if (!planning && s.weekPlanOpen) {
        s.setWeekPlanOpen(false);
        cameraApi.ref?.setZoom(VIEW_ZOOM.street);
      } else if (s.selectedBuildingId != null) {
        s.selectBuilding(null);
      } else if (!planning && (s.selectedPersonIds.length > 0 || s.selectedPersonId != null)) {
        s.selectPeople([]);
      }
      return true;
    default:
      break;
  }

  if (e.key >= '1' && e.key <= '8' && planning) {
    const teamId = gang.teamIds[Number(e.key) - 1];
    if (teamId != null) {
      s.selectTeam(teamId);
      s.setTab('lieutenants');
      s.bump();
      return true;
    }
  }
  return false;
}

/** Shared production keyboard controls for the organizer and working week. */
export function useGameKeyboard() {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      handleGameKeyDown(e, target);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      handleGameKeyUp(e);
    };
    const onBlur = () => {
      clearHeldNavKeys();
    };
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        clearHeldNavKeys();
      }
    };
    const onFocusIn = (e: FocusEvent) => {
      if (isEditableElement(e.target instanceof Element ? e.target : null)) {
        clearHeldNavKeys();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      clearHeldNavKeys();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, []);
}
