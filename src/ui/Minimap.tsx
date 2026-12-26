import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  act,
  liveSpatialAlerts,
  resolveAlertTarget,
  useGame,
} from '../app/store';
import {
  projectedCitySize,
  projectPoint,
  projectRect,
  unprojectPoint,
} from '../render/avenueProjection';
import { bossInsideOffice, streetPersonVisible, workingInside } from '../render/characterPresentation';
import { previewStreetPosition } from '../render/previewActorMotion';
import { computeCameraGroundFootprint } from '../render/scene/sceneCamera';
import { issueStreetOrder } from '../sim/api';
import { activeBlocks, blockRect } from '../sim/cityLayout';
import { GANG_COLORS } from '../sim/constants';
import { buildingList, peopleList } from '../sim/entityLists';
import { buildingMapIntel, knownBlockOwners } from '../sim/mapIntel';
import { cityTramLines } from '../sim/trams';
import type { Block, Building, ID, Person, SimMessage, Vec2, WorldState } from '../sim/types';
import { pavementBeside, roadPosition } from '../sim/vehicleNavigation';
import { buildingDoor } from '../sim/world';
import { cameraApi } from './CityView';

export type MinimapZoom = 1 | 2;

export interface MinimapViewport {
  width: number;
  height: number;
  zoom: MinimapZoom;
  /** Optional world-space focus center used in `2×` local radar mode (and `2×` rotated mode). */
  centerSim?: Vec2 | null;
  /** When true, rotates the minimap by +45° (or -135° when `flipped`) so screen Up/Right match 3D Up/Right. */
  rotated?: boolean;
  /** True when the 3D camera is in `Reverse` (`flipView()`) orientation. */
  flipped?: boolean;
}

interface MinimapTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
  pivotX: number;
  pivotY: number;
  angle: number;
  rotated: boolean;
  cityW: number;
  cityH: number;
}

const DISTRICT_INK: Partial<Record<string, string>> = {
  downtown: '#bba789',
  commercial: '#ac987b',
  industrial: '#6e7b82',
  residential: '#988871',
  civic: '#c6b89d',
};

const RADAR_PULSE_TTL_MS = 15_000;
const SEEN_NEAR_OWN_METRES = 85;

let currentMinimapZoom: MinimapZoom = 1;
const zoomListeners = new Set<(z: MinimapZoom) => void>();

export function getMinimapZoom(): MinimapZoom {
  return currentMinimapZoom;
}

export function setMinimapZoom(next: MinimapZoom): MinimapZoom {
  currentMinimapZoom = next;
  for (const fn of zoomListeners) fn(next);
  return currentMinimapZoom;
}

export function toggleMinimapZoom(): MinimapZoom {
  return setMinimapZoom(currentMinimapZoom === 1 ? 2 : 1);
}

/** Canvas rotation angle in radians when Isometric-Rotated minimap mode is active. */
export function minimapRotationAngle(rotated = false, flipped = false): number {
  if (!rotated) return 0;
  return flipped ? (-3 * Math.PI) / 4 : Math.PI / 4;
}

function computeMinimapTransform(w: WorldState, vp: MinimapViewport): MinimapTransform {
  const { width: cityW, height: cityH } = projectedCitySize(w);
  const baseScale = Math.min(vp.width / Math.max(1, cityW), vp.height / Math.max(1, cityH));
  const rotated = !!vp.rotated;
  const angle = minimapRotationAngle(rotated, !!vp.flipped);

  if (!rotated) {
    const scale = baseScale * vp.zoom;
    if (vp.zoom === 1) {
      return {
        scale,
        offsetX: (vp.width - cityW * scale) * 0.5,
        offsetY: (vp.height - cityH * scale) * 0.5,
        pivotX: cityW * 0.5,
        pivotY: cityH * 0.5,
        angle: 0,
        rotated: false,
        cityW,
        cityH,
      };
    }
    const fallbackSim =
      cameraApi.ref?.getTarget() ??
      useGame.getState().cameraRequest ??
      { x: cityW * 0.5, y: cityH * 0.5 };
    const centerProj = projectPoint(w, vp.centerSim ?? fallbackSim);
    const halfViewW = vp.width / (2 * scale);
    const halfViewH = vp.height / (2 * scale);
    const clampedCx =
      cityW <= halfViewW * 2
        ? cityW * 0.5
        : Math.max(halfViewW, Math.min(cityW - halfViewW, centerProj.x));
    const clampedCy =
      cityH <= halfViewH * 2
        ? cityH * 0.5
        : Math.max(halfViewH, Math.min(cityH - halfViewH, centerProj.y));
    return {
      scale,
      offsetX: vp.width * 0.5 - clampedCx * scale,
      offsetY: vp.height * 0.5 - clampedCy * scale,
      pivotX: clampedCx,
      pivotY: clampedCy,
      angle: 0,
      rotated: false,
      cityW,
      cityH,
    };
  }

  // Isometric-rotated mode (+45° or -135°): fits rotated diamond at 1×, centers on camera at 2×
  const diagSpan = Math.max(1, (cityW + cityH) * Math.SQRT1_2);
  const rotFitScale = Math.min(vp.width, vp.height) / diagSpan;
  const scale = vp.zoom === 1 ? rotFitScale * 0.98 : baseScale * 2;
  const fallbackSim =
    cameraApi.ref?.getTarget() ??
    useGame.getState().cameraRequest ??
    { x: cityW * 0.5, y: cityH * 0.5 };
  const centerProj =
    vp.zoom === 1
      ? { x: cityW * 0.5, y: cityH * 0.5 }
      : projectPoint(w, vp.centerSim ?? fallbackSim);

  return {
    scale,
    offsetX: vp.width * 0.5,
    offsetY: vp.height * 0.5,
    pivotX: Math.max(0, Math.min(cityW, centerProj.x)),
    pivotY: Math.max(0, Math.min(cityH, centerProj.y)),
    angle,
    rotated: true,
    cityW,
    cityH,
  };
}

function projectToCanvasWithTransform(proj: Vec2, tf: MinimapTransform): Vec2 {
  if (!tf.rotated) {
    return {
      x: proj.x * tf.scale + tf.offsetX,
      y: proj.y * tf.scale + tf.offsetY,
    };
  }
  const dx = (proj.x - tf.pivotX) * tf.scale;
  const dy = (proj.y - tf.pivotY) * tf.scale;
  const cos = Math.cos(tf.angle);
  const sin = Math.sin(tf.angle);
  return {
    x: tf.offsetX + dx * cos - dy * sin,
    y: tf.offsetY + dx * sin + dy * cos,
  };
}

export function minimapWorldToCanvas(
  w: WorldState,
  simPos: Vec2,
  vp: MinimapViewport,
): Vec2 {
  const tf = computeMinimapTransform(w, vp);
  const proj = projectPoint(w, simPos);
  return projectToCanvasWithTransform(proj, tf);
}

export function minimapCanvasToWorld(
  w: WorldState,
  localX: number,
  localY: number,
  vp: MinimapViewport,
): Vec2 {
  const tf = computeMinimapTransform(w, vp);
  if (!tf.rotated) {
    const px = Math.max(0, Math.min(tf.cityW, (localX - tf.offsetX) / tf.scale));
    const py = Math.max(0, Math.min(tf.cityH, (localY - tf.offsetY) / tf.scale));
    return unprojectPoint(w, { x: px, y: py });
  }
  const rx = localX - tf.offsetX;
  const ry = localY - tf.offsetY;
  const cos = Math.cos(tf.angle);
  const sin = Math.sin(tf.angle);
  const px = Math.max(0, Math.min(tf.cityW, tf.pivotX + (rx * cos + ry * sin) / tf.scale));
  const py = Math.max(0, Math.min(tf.cityH, tf.pivotY + (-rx * sin + ry * cos) / tf.scale));
  return unprojectPoint(w, { x: px, y: py });
}

/** Left-click / left-drag camera scrub on the tactical minimap. */
export function panCameraFromMinimapPoint(
  localX: number,
  localY: number,
  vp: MinimapViewport,
): Vec2 | null {
  const state = useGame.getState();
  const sim = state.sim;
  if (!sim) return null;
  const target = minimapCanvasToWorld(sim.world, localX, localY, vp);
  state.requestCamera(target);
  return target;
}

/** Right-click tactical move (`goTo`) on the minimap (`Shift` = sprint!). */
export function orderMoveFromMinimapRightClick(
  localX: number,
  localY: number,
  vp: MinimapViewport,
  opts: { shiftKey?: boolean } = {},
): Vec2 | null {
  const state = useGame.getState();
  const sim = state.sim;
  if (!sim || sim.world.phase !== 'week') return null;
  const w = sim.world;
  const gang = sim.playerGang;
  const rawIds = state.selectedPersonIds.length
    ? state.selectedPersonIds
    : state.selectedPersonId != null
      ? [state.selectedPersonId]
      : [];
  const activeIds = [...new Set(rawIds)].filter(
    (id) => w.people[id]?.gangId === gang.id && w.people[id]?.status === 'active',
  );
  if (!activeIds.length) return null;

  const rawWorld = minimapCanvasToWorld(w, localX, localY, vp);
  const allDriving = activeIds.every((id) => !!w.people[id]?.inVehicle);
  const roadSpot = roadPosition(w, rawWorld);
  const dest = allDriving ? roadSpot : pavementBeside(w, roadSpot);

  const res = act((s) =>
    issueStreetOrder(
      s.world,
      s.playerGang.id,
      activeIds,
      'goTo',
      null,
      dest,
      null,
      opts.shiftKey ? { running: true } : undefined,
    ),
  );
  if (!res) return null;
  if (!res.ok) {
    state.notify(res);
    return null;
  }
  return dest;
}

function drawStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
): void {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function alertPulseColor(m: SimMessage): string {
  if (m.alertKind === 'lawRaid' || m.category === 'police') return '#60a5fa';
  if (m.alertKind === 'buildingAttack' || m.alertKind === 'hijack' || m.alertKind === 'skimming') {
    return '#f59e0b';
  }
  return '#ef4444';
}

export function Minimap({
  width = 176,
  height = 164,
  size,
  onToggleMap,
}: {
  width?: number;
  height?: number;
  size?: number;
  onToggleMap?: () => void;
}) {
  const mapW = size ?? width;
  const mapH = size ? Math.round(size * 0.92) : height;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scrubbingRef = useRef(false);
  const movePingRef = useRef<{ pos: Vec2; at: number; sprint: boolean } | null>(null);
  const alertSeenRef = useRef<Map<ID, number>>(new Map());
  const bootMessageIdRef = useRef<number>(
    useGame.getState().sim?.world.messages.at(-1)?.id ?? 0,
  );
  const [zoom, setZoomState] = useState<MinimapZoom>(currentMinimapZoom);
  const sim = useGame((s) => s.sim);
  const minimapRotated = useGame((s) => s.minimapRotated);
  const keyboardPanMode = useGame((s) => s.keyboardPanMode);
  const setMinimapRotated = useGame((s) => s.setMinimapRotated);
  const setKeyboardPanMode = useGame((s) => s.setKeyboardPanMode);

  useEffect(() => {
    const onZoom = (z: MinimapZoom) => setZoomState(z);
    zoomListeners.add(onZoom);
    return () => {
      zoomListeners.delete(onZoom);
    };
  }, []);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !sim) return;
    const w = sim.world;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(mapW * dpr);
    cv.height = Math.round(mapH * dpr);
    const ctx = cv.getContext('2d');
    if (!ctx) return;

    const { width: cityW, height: cityH } = projectedCitySize(w);
    const baseScale = Math.min(mapW / Math.max(1, cityW), mapH / Math.max(1, cityH));
    const cacheScale = baseScale * 2 * dpr;
    const cacheW = Math.max(1, Math.ceil(cityW * cacheScale));
    const cacheH = Math.max(1, Math.ceil(cityH * cacheScale));
    const terrain = document.createElement('canvas');
    terrain.width = cacheW;
    terrain.height = cacheH;
    const terrainCtx = terrain.getContext('2d');
    const base = document.createElement('canvas');
    base.width = cacheW;
    base.height = cacheH;
    const baseCtx = base.getContext('2d');

    // Pre-compute immutable terrain, tram lines, and claimable block rects once per world/size.
    const claimableBlocks: { blk: Block; rx: number; ry: number; rw: number; rh: number }[] = [];
    if (terrainCtx) {
      const s = cacheScale;
      terrainCtx.setTransform(1, 0, 0, 1, 0, 0);
      terrainCtx.fillStyle = '#1b2027';
      terrainCtx.fillRect(0, 0, cacheW, cacheH);

      for (const blk of activeBlocks(w)) {
        const r = projectRect(w, blockRect(blk));
        const use = blk.layout?.use;
        const isBridge = blk.original?.content === 37;
        if (use === 'water') {
          terrainCtx.fillStyle = '#20455a';
          terrainCtx.fillRect(r.x * s, r.y * s, r.w * s, r.h * s);
          terrainCtx.strokeStyle = 'rgba(126, 189, 217, 0.25)';
          terrainCtx.lineWidth = 1;
          terrainCtx.strokeRect(
            r.x * s + 0.5,
            r.y * s + 0.5,
            Math.max(0, r.w * s - 1),
            Math.max(0, r.h * s - 1),
          );
          continue;
        }
        if (isBridge) {
          terrainCtx.fillStyle = '#7e735f';
          terrainCtx.fillRect(r.x * s, r.y * s, r.w * s, r.h * s);
          continue;
        }
        if (use === 'avenue') {
          terrainCtx.fillStyle = '#282f38';
          terrainCtx.fillRect(r.x * s, r.y * s, r.w * s, r.h * s);
          continue;
        }
        terrainCtx.fillStyle =
          use === 'park' ? '#58784e' : DISTRICT_INK[blk.district] ?? '#ac987b';
        terrainCtx.fillRect(r.x * s, r.y * s, r.w * s, r.h * s);
        claimableBlocks.push({ blk, rx: r.x, ry: r.y, rw: r.w, rh: r.h });
      }

      for (const line of cityTramLines(w)) {
        terrainCtx.strokeStyle = 'rgba(222, 189, 118, 0.42)';
        terrainCtx.lineWidth = Math.max(1, 0.9 * dpr);
        terrainCtx.beginPath();
        line.points.forEach((p, i) => {
          const vp = projectPoint(w, p);
          if (i) terrainCtx.lineTo(vp.x * s, vp.y * s);
          else terrainCtx.moveTo(vp.x * s, vp.y * s);
        });
        terrainCtx.stroke();
      }
    }

    let landmarkBuildings: Building[] = [];
    let baseBuilt = false;
    let lastBaseWeek = -1;
    let lastBasePhase = '';
    let lastBaseVersion = -1;
    let lastBaseAt = 0;

    const refreshTerritoryAndLandmarks = (bctx: CanvasRenderingContext2D) => {
      const s = cacheScale;
      bctx.setTransform(1, 0, 0, 1, 0, 0);
      bctx.drawImage(terrain, 0, 0);

      const player = sim.playerGang;
      for (let i = 0; i < claimableBlocks.length; i++) {
        const { blk, rx, ry, rw, rh } = claimableBlocks[i];
        const owners = knownBlockOwners(w, blk, player.id);
        if (owners.length === 0) continue;
        owners.forEach((gid, idx) => {
          const g = w.gangs[gid];
          if (!g) return;
          const hex = GANG_COLORS[g.color]?.hex ?? '#c0392b';
          const sliceX = (rx + (rw * idx) / owners.length) * s;
          const sliceW = (rw * s) / owners.length;
          bctx.globalAlpha = gid === player.id ? 0.52 : 0.44;
          bctx.fillStyle = hex;
          bctx.fillRect(sliceX, ry * s, sliceW, rh * s);
        });
        bctx.globalAlpha = 0.85;
        bctx.strokeStyle = GANG_COLORS[w.gangs[owners[0]]?.color]?.light ?? '#f0d489';
        bctx.lineWidth = Math.max(1, 0.9 * dpr);
        bctx.strokeRect(
          rx * s + 0.5,
          ry * s + 0.5,
          Math.max(0, rw * s - 1),
          Math.max(0, rh * s - 1),
        );
        bctx.globalAlpha = 1;
      }

      const nextLandmarks: Building[] = [];
      for (const b of buildingList(w)) {
        if (b.state === 'destroyed') continue;
        if (
          b.typeId === 'policeHQ' ||
          b.typeId === 'policeStation' ||
          b.typeId === 'courthouse' ||
          b.typeId === 'cityHall' ||
          b.typeId === 'docks' ||
          b.typeId === 'railroad' ||
          b.isHQ
        ) {
          nextLandmarks.push(b);
        }
      }
      landmarkBuildings = nextLandmarks;
    };

    const previewScratch: Vec2 = { x: 0, y: 0 };
    const seenNearSq = SEEN_NEAR_OWN_METRES * SEEN_NEAR_OWN_METRES;
    const policeSeenSq = 130 * 130;

    const draw = () => {
      const state = useGame.getState();
      const nowMs = Date.now();
      const staticDirty =
        !baseBuilt ||
        w.week !== lastBaseWeek ||
        w.phase !== lastBasePhase ||
        ((state.paused || w.phase !== 'week') && state.version !== lastBaseVersion) ||
        nowMs - lastBaseAt >= 1200;
      if (baseCtx && staticDirty) {
        baseBuilt = true;
        lastBaseWeek = w.week;
        lastBasePhase = w.phase;
        lastBaseVersion = state.version;
        lastBaseAt = nowMs;
        refreshTerritoryAndLandmarks(baseCtx);
      }

      const cam = cameraApi.ref;
      const flipped = cam?.isFlipped() ?? false;
      const camTarget = cam?.getTarget() ?? state.cameraRequest ?? null;
      const vp: MinimapViewport = {
        width: mapW,
        height: mapH,
        zoom: currentMinimapZoom,
        centerSim: camTarget,
        rotated: state.minimapRotated,
        flipped,
      };
      const tf = computeMinimapTransform(w, vp);

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#14181e';
      ctx.fillRect(0, 0, mapW, mapH);

      if (baseCtx) {
        if (!tf.rotated) {
          ctx.drawImage(
            base,
            0,
            0,
            base.width,
            base.height,
            tf.offsetX,
            tf.offsetY,
            tf.cityW * tf.scale,
            tf.cityH * tf.scale,
          );
        } else {
          ctx.save();
          ctx.translate(tf.offsetX, tf.offsetY);
          ctx.rotate(tf.angle);
          ctx.drawImage(
            base,
            0,
            0,
            base.width,
            base.height,
            -tf.pivotX * tf.scale,
            -tf.pivotY * tf.scale,
            tf.cityW * tf.scale,
            tf.cityH * tf.scale,
          );
          ctx.restore();
        }
      }

      const toCv = (simPt: Vec2): Vec2 =>
        projectToCanvasWithTransform(projectPoint(w, simPt), tf);

      const player = sim.playerGang;
      // Landmarks (pre-filtered from ~2,000 buildings down to ~15–20 civic/HQ sites)
      for (const b of landmarkBuildings) {
        if (b.state === 'destroyed') continue;
        const intel = buildingMapIntel(b, player.id);
        const lot = w.lots[b.lotId];
        if (!lot) continue;

        if (b.typeId === 'policeHQ' || b.typeId === 'policeStation') {
          const pt = toCv(lot.center);
          const r = b.typeId === 'policeHQ' ? 3.6 : 2.8;
          ctx.fillStyle = '#3b82f6';
          ctx.strokeStyle = '#dbeafe';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          continue;
        }
        if (b.typeId === 'courthouse' || b.typeId === 'cityHall') {
          const pt = toCv(lot.center);
          ctx.fillStyle = '#f5e7c4';
          ctx.strokeStyle = '#4a3519';
          ctx.lineWidth = 1;
          ctx.fillRect(pt.x - 2.6, pt.y - 2.6, 5.2, 5.2);
          ctx.strokeRect(pt.x - 2.6, pt.y - 2.6, 5.2, 5.2);
          continue;
        }
        if (b.typeId === 'docks' || b.typeId === 'railroad') {
          const pt = toCv(lot.center);
          ctx.fillStyle = '#93c5fd';
          ctx.strokeStyle = '#1e293b';
          ctx.lineWidth = 1;
          ctx.fillRect(pt.x - 2.3, pt.y - 2.3, 4.6, 4.6);
          ctx.strokeRect(pt.x - 2.3, pt.y - 2.3, 4.6, 4.6);
          continue;
        }
        if (intel.isHQ && intel.ownerGangId != null) {
          const pt = toCv(lot.center);
          const g = w.gangs[intel.ownerGangId];
          if (g?.id === player.id) {
            drawStar(ctx, pt.x, pt.y, 5.4, 2.4);
            ctx.fillStyle = '#ffd978';
            ctx.strokeStyle = '#251508';
            ctx.lineWidth = 1.1;
            ctx.fill();
            ctx.stroke();
          } else if (g) {
            drawStar(ctx, pt.x, pt.y, 4.4, 2.0);
            ctx.fillStyle = GANG_COLORS[g.color]?.light ?? '#ef4444';
            ctx.strokeStyle = '#111827';
            ctx.lineWidth = 1;
            ctx.fill();
            ctx.stroke();
          }
        }
      }

      // Live Units
      if (w.phase === 'week') {
        const sub = sim.subMinute ?? 0;
        const people = peopleList(w);
        const onStreet = (p: Person) =>
          p.status === 'active' &&
          streetPersonVisible(p, null) &&
          !bossInsideOffice(p) &&
          !workingInside(w, p);
        const knownSet = new Set(player.knownPeople ?? []);
        const selectedSet = new Set(
          state.selectedPersonIds.length
            ? state.selectedPersonIds
            : state.selectedPersonId != null
              ? [state.selectedPersonId]
              : [],
        );
        const ownOutdoor: Person[] = [];
        const ownActive: Person[] = [];
        const rivalOutdoor: Person[] = [];
        for (let i = 0; i < people.length; i++) {
          const p = people[i];
          if (p.gangId == null || p.status !== 'active') continue;
          if (p.gangId === player.id) {
            ownActive.push(p);
            if (onStreet(p)) ownOutdoor.push(p);
          } else if (knownSet.has(p.id) && onStreet(p)) {
            rivalOutdoor.push(p);
          }
        }
        const nearOwn = (x: number, y: number, radiusSq: number) => {
          for (let i = 0; i < ownOutdoor.length; i++) {
            const dx = ownOutdoor[i].pos.x - x;
            const dy = ownOutdoor[i].pos.y - y;
            if (dx * dx + dy * dy <= radiusSq) return true;
          }
          return false;
        };

        for (const car of Object.values(w.policeFleet ?? {})) {
          const driver = car.driverId == null ? undefined : w.people[car.driverId];
          const moving = driver != null && driver.status === 'active' && driver.inVehicle;
          const worldPos = moving
            ? previewStreetPosition(driver, w, sub, previewScratch)
            : car.pos;
          if (!moving && !nearOwn(worldPos.x, worldPos.y, policeSeenSq)) {
            continue;
          }
          const pt = toCv(worldPos);
          ctx.fillStyle = '#5698f5';
          ctx.fillRect(pt.x - 1.8, pt.y - 1.8, 3.6, 3.6);
        }

        for (const d of Object.values(w.goodsDeliveries ?? {})) {
          const isOwn = d.gangId === player.id;
          if (!isOwn && !nearOwn(d.pos.x, d.pos.y, seenNearSq)) {
            continue;
          }
          const g = w.gangs[d.gangId];
          if (!g) continue;
          const pt = toCv(d.pos);
          ctx.fillStyle = GANG_COLORS[g.color]?.light ?? '#f59e0b';
          ctx.strokeStyle = '#111827';
          ctx.lineWidth = 0.9;
          ctx.fillRect(pt.x - 2.3, pt.y - 2.3, 4.6, 4.6);
          ctx.strokeRect(pt.x - 2.3, pt.y - 2.3, 4.6, 4.6);
        }

        for (let i = 0; i < rivalOutdoor.length; i++) {
          const p = rivalOutdoor[i];
          if (!nearOwn(p.pos.x, p.pos.y, seenNearSq)) continue;
          const g = w.gangs[p.gangId!];
          if (!g) continue;
          const worldPos = previewStreetPosition(p, w, sub, previewScratch);
          const pt = toCv(worldPos);
          ctx.fillStyle = GANG_COLORS[g.color]?.light ?? '#ef4444';
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 2.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }

        const playerColor = GANG_COLORS[player.color]?.light ?? '#f87171';
        for (const car of Object.values(w.vehicleFleet ?? {})) {
          if (car.gangId !== player.id) continue;
          const driver = car.driverId != null ? w.people[car.driverId] : null;
          if (driver?.inVehicle) continue;
          const pt = toCv(car.pos);
          ctx.fillStyle = playerColor;
          ctx.strokeStyle = '#111827';
          ctx.lineWidth = 0.8;
          ctx.fillRect(pt.x - 2, pt.y - 1.5, 4, 3);
          ctx.strokeRect(pt.x - 2, pt.y - 1.5, 4, 3);
        }

        const drawnCars = new Set<string>();
        for (let i = 0; i < ownActive.length; i++) {
          const p = ownActive[i];
          const isSel = selectedSet.has(p.id);
          const visibleOutdoors = onStreet(p);
          if (!visibleOutdoors && !isSel) continue;
          if (p.inVehicle && p.vehicleKey) {
            if (!isSel && drawnCars.has(p.vehicleKey)) continue;
            drawnCars.add(p.vehicleKey);
          }
          const worldPos = visibleOutdoors
            ? previewStreetPosition(p, w, sub, previewScratch)
            : p.buildingId != null && w.buildings[p.buildingId]
              ? w.lots[w.buildings[p.buildingId].lotId]?.center ?? p.pos
              : p.pos;
          const pt = toCv(worldPos);
          if (isSel) {
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 4.6, 0, Math.PI * 2);
            ctx.stroke();
          }
          ctx.fillStyle = playerColor;
          ctx.strokeStyle = '#111827';
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, isSel ? 2.9 : 2.4, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }

      // Radar Incident Pulses
      const latestMsgId = w.messages.at(-1)?.id ?? 0;
      if (latestMsgId < bootMessageIdRef.current) {
        bootMessageIdRef.current = 0;
        alertSeenRef.current.clear();
      }
      const alerts = liveSpatialAlerts(w, state.dismissedAlertIds).filter(
        (m) => m.id > bootMessageIdRef.current,
      );
      for (const m of alerts.slice(0, 6)) {
        if (!alertSeenRef.current.has(m.id)) alertSeenRef.current.set(m.id, nowMs);
        const age = nowMs - (alertSeenRef.current.get(m.id) ?? nowMs);
        if (age > RADAR_PULSE_TTL_MS) continue;
        const target = resolveAlertTarget(w, m);
        if (!target) continue;
        const pt = toCv(target);
        const phase = (nowMs % 1500) / 1500;
        const color = alertPulseColor(m);
        ctx.save();
        ctx.strokeStyle = color;
        ctx.globalAlpha = Math.max(0.15, (1 - phase) * 0.95);
        ctx.lineWidth = 1.7;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 3 + phase * 14, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 0.9;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 2.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      const ping = movePingRef.current;
      if (ping) {
        const age = nowMs - ping.at;
        if (age >= 1800) {
          movePingRef.current = null;
        } else {
          const t = age / 1800;
          const pt = toCv(ping.pos);
          ctx.save();
          ctx.strokeStyle = ping.sprint ? '#fbbf24' : '#4ade80';
          ctx.globalAlpha = 1 - t;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 2.5 + t * 9, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }

      // Exact 45°-Rotated 3D Camera Ground Footprint Polygon + Directional Look Arrow
      if (cam) {
        const tProj = projectPoint(w, cam.getTarget());
        const aspect = window.innerWidth / Math.max(1, window.innerHeight);
        const fp = computeCameraGroundFootprint(tProj, cam.getZoom(), aspect, flipped);
        const cvCorners = fp.corners.map((c) => projectToCanvasWithTransform(c, tf));

        ctx.save();
        ctx.beginPath();
        cvCorners.forEach((pt, i) => {
          if (i === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        });
        ctx.closePath();
        ctx.strokeStyle = 'rgba(12, 15, 20, 0.88)';
        ctx.lineWidth = 2.6;
        ctx.stroke();
        ctx.strokeStyle = '#f5d487';
        ctx.lineWidth = 1.4;
        ctx.stroke();

        // Directional "look arrow" on the top edge showing the 3D camera's gaze vector
        const topLeft = cvCorners[0];
        const topRight = cvCorners[1];
        const midX = (topLeft.x + topRight.x) * 0.5;
        const midY = (topLeft.y + topRight.y) * 0.5;
        const edgeDx = topRight.x - topLeft.x;
        const edgeDy = topRight.y - topLeft.y;
        const edgeLen = Math.hypot(edgeDx, edgeDy) || 1;
        // Outward normal of top edge (points along lookDir)
        const centerCv = projectToCanvasWithTransform(tProj, tf);
        let nx = edgeDy / edgeLen;
        let ny = -edgeDx / edgeLen;
        if (nx * (midX - centerCv.x) + ny * (midY - centerCv.y) < 0) {
          nx = -nx;
          ny = -ny;
        }
        const tipX = midX + nx * 6.5;
        const tipY = midY + ny * 6.5;
        const wingX = (edgeDx / edgeLen) * 4.2;
        const wingY = (edgeDy / edgeLen) * 4.2;
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(midX + wingX, midY + wingY);
        ctx.lineTo(midX - wingX, midY - wingY);
        ctx.closePath();
        ctx.fillStyle = '#ffe08a';
        ctx.strokeStyle = '#18130d';
        ctx.lineWidth = 1;
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      // Mini Corner North Compass Pip on Minimap Canvas
      ctx.save();
      const compX = mapW - 13;
      const compY = 13;
      ctx.fillStyle = 'rgba(18, 20, 26, 0.78)';
      ctx.strokeStyle = 'rgba(218, 178, 104, 0.75)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(compX, compY, 9.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // North direction in canvas coordinates: (0, -1) rotated by tf.angle
      ctx.translate(compX, compY);
      ctx.rotate(tf.angle);
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.moveTo(0, -7);
      ctx.lineTo(2.6, 0.5);
      ctx.lineTo(-2.6, 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#e5dcc8';
      ctx.beginPath();
      ctx.moveTo(0, 6.5);
      ctx.lineTo(2.2, 0.5);
      ctx.lineTo(-2.2, 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };

    draw();
    const timer = window.setInterval(draw, 140);
    return () => {
      window.clearInterval(timer);
      terrain.width = 0;
      terrain.height = 0;
      base.width = 0;
      base.height = 0;
    };
  }, [sim, mapW, mapH, zoom, minimapRotated]);

  const localCoords = (
    e: { clientX: number; clientY: number; currentTarget: HTMLCanvasElement },
  ): { x: number; y: number; vp: MinimapViewport } => {
    const rect = e.currentTarget.getBoundingClientRect();
    const scaleX = rect.width > 0 ? mapW / rect.width : 1;
    const scaleY = rect.height > 0 ? mapH / rect.height : 1;
    const state = useGame.getState();
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
      vp: {
        width: mapW,
        height: mapH,
        zoom,
        centerSim: cameraApi.ref?.getTarget() ?? state.cameraRequest ?? null,
        rotated: state.minimapRotated,
        flipped: cameraApi.ref?.isFlipped() ?? false,
      },
    };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    scrubbingRef.current = true;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic test event without capture */
    }
    const { x, y, vp } = localCoords(e);
    panCameraFromMinimapPoint(x, y, vp);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!scrubbingRef.current) return;
    const { x, y, vp } = localCoords(e);
    panCameraFromMinimapPoint(x, y, vp);
  };

  const endScrub = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!scrubbingRef.current) return;
    scrubbingRef.current = false;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      /* already released */
    }
  };

  const onContextMenu = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const { x, y, vp } = localCoords(e);
    const dest = orderMoveFromMinimapRightClick(x, y, vp, { shiftKey: e.shiftKey });
    if (dest) {
      movePingRef.current = { pos: dest, at: Date.now(), sprint: !!e.shiftKey };
    } else {
      panCameraFromMinimapPoint(x, y, vp);
    }
  };

  const snapToHq = () => {
    if (!sim) return;
    const w = sim.world;
    const gang = sim.playerGang;
    const hq =
      buildingList(w).find((b) => b.ownerGangId === gang.id && b.isHQ && b.state !== 'destroyed') ??
      buildingList(w).find((b) => b.ownerGangId === gang.id && b.state !== 'destroyed');
    if (hq) {
      useGame.getState().requestCamera(buildingDoor(w, hq));
    }
  };

  return (
    <div className="rts-minimap-shell" aria-label="Tactical city minimap">
      <div className="rts-minimap-header">
        <button
          type="button"
          className="rts-minimap-btn"
          title="Snap 3D camera to Headquarters"
          onClick={snapToHq}
        >
          HQ
        </button>
        <button
          type="button"
          className="rts-minimap-btn"
          aria-pressed={zoom === 2}
          title="Toggle 1× full-city overview / 2× local neighborhood radar"
          onClick={() => toggleMinimapZoom()}
        >
          {zoom}×
        </button>
        <button
          type="button"
          className="rts-minimap-btn"
          aria-pressed={minimapRotated}
          title={
            minimapRotated
              ? 'Camera-aligned 45° minimap active (click for North-up)'
              : 'Rotate minimap 45° to match the 3D camera angle'
          }
          onClick={() => setMinimapRotated(!minimapRotated)}
        >
          Rot
        </button>
        <button
          type="button"
          className="rts-minimap-btn"
          aria-pressed={keyboardPanMode === 'grid'}
          title={
            keyboardPanMode === 'grid'
              ? 'Arrow/WASD keys follow Street Grid (N/S/E/W) — click for Screen-aligned'
              : 'Arrow/WASD keys follow 3D Screen (hold 2 keys to glide along streets) — click for Street Grid (N/S/E/W)'
          }
          onClick={() => setKeyboardPanMode(keyboardPanMode === 'grid' ? 'screen' : 'grid')}
        >
          {keyboardPanMode === 'grid' ? 'Grid' : 'Scrn'}
        </button>
        {onToggleMap && (
          <button
            type="button"
            className="rts-minimap-btn"
            title="Open full 2D City Plan [M]"
            onClick={onToggleMap}
          >
            Map
          </button>
        )}
      </div>
      <canvas
        ref={canvasRef}
        className="minimap"
        style={{ width: mapW, height: mapH, display: 'block', cursor: 'crosshair', touchAction: 'none' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endScrub}
        onPointerCancel={endScrub}
        onContextMenu={onContextMenu}
        title="Left-click or drag to pan camera · Right-click to move selected hoods (Shift+Right-click to sprint)"
      />
    </div>
  );
}
