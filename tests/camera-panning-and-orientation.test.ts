import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultGameOptions } from '../src/app/newGame';
import { useGame } from '../src/app/store';
import {
  computeCameraGroundFootprint,
  computeKeyboardPanDelta,
  KEYBOARD_FAST_MULTIPLIER,
  SCREEN_VERTICAL_GROUND_RATIO,
} from '../src/render/scene/sceneCamera';
import { CompassBadge } from '../src/ui/CityView';
import {
  minimapCanvasToWorld,
  minimapWorldToCanvas,
  type MinimapViewport,
} from '../src/ui/Minimap';
import {
  clearHeldNavKeys,
  getHeldNavKeys,
  handleGameKeyDown,
  handleGameKeyUp,
  stepHeldCameraPan,
} from '../src/ui/useGameKeyboard';

const initialStore = { ...useGame.getState() };

afterEach(() => {
  clearHeldNavKeys();
  Object.assign(useGame.getInitialState(), initialStore);
  useGame.setState(initialStore, true);
});

function startCity() {
  useGame.getState().startGame({
    ...defaultGameOptions(),
    citySize: 10,
    seed: 901,
  });
  return useGame.getState().sim!;
}

describe('Calibrated 3D keyboard panning: grid mode, screen diagonals, vertical ratio & blur reset', () => {
  it('moves along pure N/S/E/W street axes in grid mode', () => {
    const dt = 0.05;
    const zoom = 2;

    const right = computeKeyboardPanDelta(1, 0, dt, zoom, false, 'grid');
    expect(right.dx).toBeGreaterThan(0);
    expect(right.dz).toBe(0);

    const left = computeKeyboardPanDelta(-1, 0, dt, zoom, false, 'grid');
    expect(left.dx).toBeCloseTo(-right.dx, 8);
    expect(left.dz).toBe(0);

    const up = computeKeyboardPanDelta(0, -1, dt, zoom, false, 'grid');
    expect(up.dx).toBe(0);
    expect(up.dz).toBeCloseTo(-right.dx, 8);

    const down = computeKeyboardPanDelta(0, 1, dt, zoom, false, 'grid');
    expect(down.dx).toBe(0);
    expect(down.dz).toBeCloseTo(right.dx, 8);

    // Diagonal grid pan normalizes speed instead of moving √2× faster
    const ne = computeKeyboardPanDelta(1, -1, dt, zoom, false, 'grid');
    expect(Math.hypot(ne.dx, ne.dz)).toBeCloseTo(right.dx, 8);
  });

  it('eliminates 2× vertical skew in screen mode and tracks pure street axes when two keys are held simultaneously', () => {
    const dt = 0.05;
    const zoom = 3;

    const horiz = computeKeyboardPanDelta(1, 0, dt, zoom, false, 'screen');
    const vert = computeKeyboardPanDelta(0, -1, dt, zoom, false, 'screen');
    const horizDist = Math.hypot(horiz.dx, horiz.dz);
    const vertDist = Math.hypot(vert.dx, vert.dz);

    // Balanced vertical ground speed (< 1.4× instead of the old 2.0× 1/sin(30°) skew)
    expect(vertDist / horizDist).toBeCloseTo(SCREEN_VERTICAL_GROUND_RATIO, 6);
    expect(vertDist / horizDist).toBeLessThan(1.4);

    // Simultaneous two-key diagonal `ArrowUp + ArrowRight` (`W + D`) aligns along pure `-Z` street/avenue axis!
    const upRight = computeKeyboardPanDelta(1, -1, dt, zoom, false, 'screen');
    expect(Math.abs(upRight.dx)).toBeLessThan(1e-9);
    expect(upRight.dz).toBeCloseTo(-horizDist, 8);

    // Simultaneous `ArrowDown + ArrowRight` (`S + D`) aligns along pure `+X` street axis!
    const downRight = computeKeyboardPanDelta(1, 1, dt, zoom, false, 'screen');
    expect(downRight.dx).toBeCloseTo(horizDist, 8);
    expect(Math.abs(downRight.dz)).toBeLessThan(1e-9);

    // Reversed view (`flipped = true`) flips 180° cleanly, and Shift boosts speed by 1.85×
    const upRightFlipped = computeKeyboardPanDelta(1, -1, dt, zoom, true, 'screen');
    expect(Math.abs(upRightFlipped.dx)).toBeLessThan(1e-9);
    expect(upRightFlipped.dz).toBeCloseTo(horizDist, 8);

    const fastRight = computeKeyboardPanDelta(1, 0, dt, zoom, false, 'screen', true);
    expect(Math.hypot(fastRight.dx, fastRight.dz)).toBeCloseTo(
      horizDist * KEYBOARD_FAST_MULTIPLIER,
      8,
    );
  });

  it('accumulates multi-key held state across keydown/keyup and clears immediately on blur or editable focus', () => {
    startCity();
    useGame.getState().setKeyboardPanMode('screen');

    const target = { x: 250, z: 250 };
    const panKeyboard = vi.fn(
      (nx: number, ny: number, dt: number, mode = 'screen', fast = false) => {
        const d = computeKeyboardPanDelta(nx, ny, dt, 2.5, false, mode, fast);
        target.x += d.dx;
        target.z += d.dz;
      },
    );

    // Press and hold ArrowUp + ArrowRight simultaneously
    expect(handleGameKeyDown({ key: 'ArrowUp' })).toBe(true);
    expect(handleGameKeyDown({ key: 'ArrowRight' })).toBe(true);
    expect([...getHeldNavKeys()].sort()).toEqual(['right', 'up']);

    expect(stepHeldCameraPan(1 / 60, { camera3d: { panKeyboard } })).toBe(true);
    expect(panKeyboard).toHaveBeenCalledWith(1, -1, 1 / 60, 'screen', false);
    expect(target.x).toBeCloseTo(250, 8);
    expect(target.z).toBeLessThan(250);

    // Releasing ArrowUp leaves ArrowRight active
    expect(handleGameKeyUp({ key: 'ArrowUp' })).toBe(true);
    expect([...getHeldNavKeys()]).toEqual(['right']);

    // Typing into an INPUT or window blur clears all held keys immediately
    handleGameKeyDown({ key: 'w' }, { tagName: 'INPUT' } as unknown as Element);
    expect(getHeldNavKeys().size).toBe(0);

    handleGameKeyDown({ key: 'a' });
    handleGameKeyDown({ key: 's' });
    expect(getHeldNavKeys().size).toBe(2);
    clearHeldNavKeys(); // invoked by window 'blur' / 'visibilitychange'
    expect(getHeldNavKeys().size).toBe(0);
    expect(stepHeldCameraPan(1 / 60, { camera3d: { panKeyboard } })).toBe(false);
  });
});

describe('Rotated 45° Minimap alignment, 3D camera ground footprint & CompassBadge', () => {
  it('aligns 3D Screen Right/Up to straight horizontal/vertical Minimap axes when rotated and flips 180° on Reverse', () => {
    const sim = startCity();
    const w = sim.world;
    const center = { x: 240, y: 240 };
    const vpRot: MinimapViewport = {
      width: 174,
      height: 162,
      zoom: 2,
      centerSim: center,
      rotated: true,
      flipped: false,
    };

    const c0 = minimapWorldToCanvas(w, center, vpRot);
    // Moving toward 3D Screen Right (+X, -Y) moves straight RIGHT (+X, ΔY ≈ 0) on the rotated minimap!
    const screenRightWorld = { x: center.x + 20, y: center.y - 20 };
    const cRight = minimapWorldToCanvas(w, screenRightWorld, vpRot);
    expect(cRight.x).toBeGreaterThan(c0.x + 4);
    expect(cRight.y).toBeCloseTo(c0.y, 5);

    // Moving toward 3D Screen Up (-X, -Y) moves straight UP (ΔX ≈ 0, -Y) on the rotated minimap!
    const screenUpWorld = { x: center.x - 20, y: center.y - 20 };
    const cUp = minimapWorldToCanvas(w, screenUpWorld, vpRot);
    expect(cUp.x).toBeCloseTo(c0.x, 5);
    expect(cUp.y).toBeLessThan(c0.y - 4);

    // Exact inverse round-trip for rotated minimap clicks (both normal & flipped)
    const roundTrip = minimapCanvasToWorld(w, cRight.x, cRight.y, vpRot);
    expect(roundTrip.x).toBeCloseTo(screenRightWorld.x, 3);
    expect(roundTrip.y).toBeCloseTo(screenRightWorld.y, 3);

    const vpFlipped: MinimapViewport = { ...vpRot, flipped: true };
    const cFlipped = minimapWorldToCanvas(w, screenRightWorld, vpFlipped);
    const roundTripFlipped = minimapCanvasToWorld(w, cFlipped.x, cFlipped.y, vpFlipped);
    expect(roundTripFlipped.x).toBeCloseTo(screenRightWorld.x, 3);
    expect(roundTripFlipped.y).toBeCloseTo(screenRightWorld.y, 3);

    // 3D Camera ground footprint rotates 180° when flipped, and CompassBadge reflects 45° vs 225°
    const fpNormal = computeCameraGroundFootprint({ x: 300, y: 300 }, 3, 16 / 9, false);
    const fpFlipped = computeCameraGroundFootprint({ x: 300, y: 300 }, 3, 16 / 9, true);
    expect(fpNormal.lookDir.x).toBeCloseTo(-Math.SQRT1_2, 6);
    expect(fpNormal.lookDir.y).toBeCloseTo(-Math.SQRT1_2, 6);
    expect(fpFlipped.lookDir.x).toBeCloseTo(Math.SQRT1_2, 6);
    expect(fpFlipped.lookDir.y).toBeCloseTo(Math.SQRT1_2, 6);

    const compassNormalHtml = renderToStaticMarkup(
      createElement(CompassBadge, { flipped: false, onToggleFlip: () => {} }),
    );
    const compassFlippedHtml = renderToStaticMarkup(
      createElement(CompassBadge, { flipped: true, onToggleFlip: () => {} }),
    );
    expect(compassNormalHtml).toContain('rotate(45deg)');
    expect(compassFlippedHtml).toContain('rotate(225deg)');
  });
});
