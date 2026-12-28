import * as THREE from 'three';
import { attitudeScore } from '../../sim/attitudes';
import { activeBlocks, blockRect, cityStreetInset } from '../../sim/cityLayout';
import { BLOCK_SIZE, CELL, GANG_COLORS, STREET_WIDTH } from '../../sim/constants';
import { recentEventCounts } from '../../sim/events';
import { knownBlockOwners } from '../../sim/mapIntel';
import type { ID, WorldState } from '../../sim/types';
import { dayPhase, LOT_SIZE } from '../../sim/world';
import { BuildingOutline } from '../buildingOutline';
import { projectedCitySize, projectPoint, projectRect } from '../avenueProjection';
import { InstancePool } from '../pool';
import { KERB_CORNER_RADIUS, RoadSurfaceMaterial } from '../roadSurface';
import { visualBlockSidewalkBounds } from '../streetSurface';
import { drawTerritoryOutline } from '../territoryOutline';
import { clamp, KERB_H, lerp, paveWidth, r01, rint, smoothstep } from '../util';
import {
  avenueRoadway,
  SLAB_HALF,
  TERRITORY_CORNER_STEPS,
  type OverlayKind,
  type TerritoryOutline,
} from './sceneTypes';

/** A raised rounded pavement slab with planar top UVs and continuous kerb UVs. */
export function roundedPavementSlabGeometry(width: number, depth: number, height: number, cornerRadius: number): THREE.ExtrudeGeometry {
  const halfW = width / 2, halfD = depth / 2;
  const radius = Math.min(cornerRadius, halfW, halfD);
  const shape = new THREE.Shape();
  shape.moveTo(-halfW + radius, -halfD);
  shape.lineTo(halfW - radius, -halfD);
  shape.quadraticCurveTo(halfW, -halfD, halfW, -halfD + radius);
  shape.lineTo(halfW, halfD - radius);
  shape.quadraticCurveTo(halfW, halfD, halfW - radius, halfD);
  shape.lineTo(-halfW + radius, halfD);
  shape.quadraticCurveTo(-halfW, halfD, -halfW, halfD - radius);
  shape.lineTo(-halfW, -halfD + radius);
  shape.quadraticCurveTo(-halfW, -halfD, -halfW + radius, -halfD);

  const straightW = width - radius * 2, straightD = depth - radius * 2;
  const quarter = Math.PI * radius / 2;
  const perimeter = straightW * 2 + straightD * 2 + Math.PI * radius * 2;
  const perimeterDistance = (x: number, y: number): number => {
    const epsilon = 1e-4;
    if (y <= -halfD + radius + epsilon && x >= halfW - radius - epsilon) {
      const angle = Math.atan2(y + halfD - radius, x - halfW + radius);
      return straightW + (angle + Math.PI / 2) * radius;
    }
    if (x >= halfW - epsilon) return straightW + quarter + (y + halfD - radius);
    if (y >= halfD - radius - epsilon && x >= halfW - radius - epsilon) {
      const angle = Math.atan2(y - halfD + radius, x - halfW + radius);
      return straightW + quarter + straightD + angle * radius;
    }
    if (y >= halfD - epsilon) return straightW + quarter + straightD + quarter + (halfW - radius - x);
    if (y >= halfD - radius - epsilon && x <= -halfW + radius + epsilon) {
      const angle = Math.atan2(y - halfD + radius, x + halfW - radius);
      return straightW * 2 + straightD + quarter * 2 + (angle - Math.PI / 2) * radius;
    }
    if (x <= -halfW + epsilon) return straightW * 2 + straightD + quarter * 3 + (halfD - radius - y);
    if (y <= -halfD + radius + epsilon && x <= -halfW + radius + epsilon) {
      let angle = Math.atan2(y + halfD - radius, x + halfW - radius);
      if (angle < 0) angle += Math.PI * 2;
      return straightW * 2 + straightD * 2 + quarter * 3 + (angle - Math.PI) * radius;
    }
    return x + halfW - radius;
  };
  const uvAt = (vertices: number[], index: number) => {
    const x = vertices[index * 3], y = vertices[index * 3 + 1], z = vertices[index * 3 + 2];
    return { u: perimeterDistance(x, y) / width, v: 1 - z / height };
  };
  const period = perimeter / width;
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: height,
    steps: 1,
    curveSegments: 6,
    bevelEnabled: false,
    UVGenerator: {
      generateTopUV: (_geometry, vertices, a, b, c) => [a, b, c].map(index =>
        new THREE.Vector2(vertices[index * 3] / width + 0.5, vertices[index * 3 + 1] / depth + 0.5)),
      generateSideWallUV: (_geometry, vertices, a, b, c, d) => {
        const points = [a, b, c, d].map(index => uvAt(vertices, index));
        const values = points.map(point => point.u);
        if (Math.max(...values) - Math.min(...values) > period / 2) {
          for (const point of points) if (point.u < period / 2) point.u += period;
        }
        return points.map(point => new THREE.Vector2(point.u, point.v));
      },
    },
  });
  geometry.rotateX(-Math.PI / 2);
  return geometry;
}

export function roundedCanvasRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radiusX: number,
  radiusY: number,
): void {
  const rx = Math.min(radiusX, width / 2), ry = Math.min(radiusY, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + rx, y);
  ctx.lineTo(x + width - rx, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + ry);
  ctx.lineTo(x + width, y + height - ry);
  ctx.quadraticCurveTo(x + width, y + height, x + width - rx, y + height);
  ctx.lineTo(x + rx, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - ry);
  ctx.lineTo(x, y + ry);
  ctx.quadraticCurveTo(x, y, x + rx, y);
  ctx.fill();
}

export function buildSceneLights(scene: THREE.Scene): {
  hemi: THREE.HemisphereLight;
  sun: THREE.DirectionalLight;
  bounce: THREE.DirectionalLight;
} {
  const hemi = new THREE.HemisphereLight(0x9fb4d2, 0x3b3227, 0.85);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xffe7bd, 2.3);
  sun.position.set(-160, 260, 120);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 1400;
  sun.shadow.bias = -0.00002;
  sun.shadow.normalBias = 0.025;
  scene.add(sun);
  scene.add(sun.target);

  const fillScale = Math.hypot(720, 120, 560) / Math.hypot(180, 120, 140);
  const bounce = new THREE.DirectionalLight(0x8fa8c8, 0.35 * fillScale);
  bounce.position.set(720, 120, 560);
  scene.add(bounce);

  return { hemi, sun, bounce };
}

export function buildSceneSelection(scene: THREE.Scene): {
  selectionRing: THREE.Mesh;
  buildingOutline: BuildingOutline;
  personHalo: THREE.Mesh;
} {
  const geo = new THREE.RingGeometry(LOT_SIZE * 0.5, LOT_SIZE * 0.63, 32);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({
    color: 0xffd479,
    transparent: true,
    opacity: 0.95,
    depthTest: false,
  });
  const selectionRing = new THREE.Mesh(geo, mat);
  selectionRing.visible = false;
  selectionRing.renderOrder = 10;
  scene.add(selectionRing);

  const buildingOutline = new BuildingOutline();

  const personRing = new THREE.RingGeometry(0.55, 0.65, 40);
  personRing.rotateX(-Math.PI / 2);
  const personHalo = new THREE.Mesh(
    personRing,
    new THREE.MeshBasicMaterial({ color: 0xffd16c, depthTest: false, depthWrite: false, toneMapped: false }),
  );
  personHalo.renderOrder = 11;
  personHalo.visible = false;
  scene.add(personHalo);

  return { selectionRing, buildingOutline, personHalo };
}

export interface GroundOverlayHost {
  world: WorldState;
  groundCanvas: HTMLCanvasElement;
  groundCtx: CanvasRenderingContext2D;
  groundTexture: THREE.CanvasTexture;
  groundBase: HTMLCanvasElement | null;
  overlays: OverlayKind[];
  overlayGang: ID | null;
  overlayTeamBlocks: ID[];
  territoryLines?: InstancePool;
  territorySegments: TerritoryOutline[];
  territoryLaidPx: number;
  zoom: number;
  height: number;
  recentEventsKey: string;
  recentEventsCache: Map<ID, number>;
  drawGroundBase(ctx: CanvasRenderingContext2D): void;
  overlayColor(blockId: ID): string | null;
  blockOwners(blockId: ID): ID[];
  layTerritoryLines(): void;
}

export function drawSceneGroundBase(host: GroundOverlayHost, ctx: CanvasRenderingContext2D): void {
  const w = host.world;
  const cw = host.groundCanvas.width;
  const ch = host.groundCanvas.height;
  const { width: cityW, height: cityH } = projectedCitySize(w);
  const sx = cw / cityW;
  const sy = ch / cityH;
  const s = (sx + sy) / 2;

  for (const blk of activeBlocks(w)) {
    if (avenueRoadway(blk) || blk.layout?.use === 'water' || blk.layout?.use === 'avenue') continue;
    const sb = visualBlockSidewalkBounds(w, blk);
    const pave = paveWidth(w);
    const inset = pave * 0.15;
    const ox = (sb.x + inset) * sx, oy = (sb.y + inset) * sy;
    ctx.fillStyle = '#26262a';
    roundedCanvasRect(
      ctx,
      ox,
      oy,
      (sb.w - 2 * inset) * sx,
      (sb.h - 2 * inset) * sy,
      Math.max(0.2, KERB_CORNER_RADIUS * sb.w / (SLAB_HALF * 2) - inset) * sx,
      Math.max(0.2, KERB_CORNER_RADIUS * sb.h / (SLAB_HALF * 2) - inset) * sy,
    );
  }

  const slabHalf = BLOCK_SIZE / 2 + paveWidth(w);
  for (const blk of activeBlocks(w)) {
    const n = rint(blk.id, 61, 3);
    for (let k = 0; k < n; k++) {
      const simX = blk.gx * CELL + r01(blk.id, 70 + k) * CELL;
      const simY = blk.gy * CELL + r01(blk.id, 90 + k) * CELL;
      const lx = simX - blk.gx * CELL;
      const ly = simY - blk.gy * CELL;
      const inSlab =
        lx > CELL / 2 - slabHalf && lx < CELL / 2 + slabHalf && ly > CELL / 2 - slabHalf && ly < CELL / 2 + slabHalf;
      if (inSlab && blk.layout?.use !== 'avenue') continue;
      const vp = projectPoint(w, { x: simX, y: simY });
      ctx.beginPath();
      ctx.arc(vp.x * sx, vp.y * sy, 0.85 * s, 0, Math.PI * 2);
      ctx.fillStyle = k === 0 ? 'rgba(70,68,62,0.85)' : 'rgba(120,126,132,0.1)';
      ctx.fill();
    }
  }
}

export function drawSceneGround(host: GroundOverlayHost): void {
  const w = host.world, ctx = host.groundCtx;
  const cw = host.groundCanvas.width, ch = host.groundCanvas.height;
  const { width: cityW, height: cityH } = projectedCitySize(w);
  const sx = cw / cityW, sy = ch / cityH, s = (sx + sy) / 2;
  if (!host.groundBase) {
    const base = document.createElement('canvas');
    base.width = cw;
    base.height = ch;
    const baseCtx = base.getContext('2d', { willReadFrequently: true });
    if (!baseCtx) throw new Error('2D context unavailable for the road markings');
    host.drawGroundBase(baseCtx);
    host.groundBase = base;
  }
  ctx.clearRect(0, 0, cw, ch);
  ctx.drawImage(host.groundBase, 0, 0);

  for (const blk of activeBlocks(w)) {
    const tint = host.overlayColor(blk.id);
    if (!tint) continue;
    ctx.fillStyle = tint;
    const rect = blockRect(blk);
    const cellRect = projectRect(w, {
      x: blk.gx * CELL,
      y: blk.gy * CELL,
      w: rect.w + STREET_WIDTH + cityStreetInset(w) * 2,
      h: rect.h + STREET_WIDTH + cityStreetInset(w) * 2,
    });
    ctx.fillRect(
      cellRect.x * sx,
      cellRect.y * sy,
      cellRect.w * sx,
      cellRect.h * sy,
    );
  }

  const territory: TerritoryOutline[] = [];
  if (host.overlays.includes('territory')) {
    for (const blk of activeBlocks(w)) {
      const colors = host.blockOwners(blk.id).map(id => GANG_COLORS[w.gangs[id].color].hex);
      if (!colors.length) continue;
      const sb = visualBlockSidewalkBounds(w, blk);
      for (const [inset, inner] of [[0.3, false], [0.75, true]] as [number, boolean][]) {
        territory.push({
          x: sb.cx,
          z: sb.cz,
          halfW: sb.w / 2 - inset,
          halfD: sb.h / 2 - inset,
          radiusX: Math.max(0.3, KERB_CORNER_RADIUS * sb.w / (SLAB_HALF * 2) - inset),
          radiusZ: Math.max(0.3, KERB_CORNER_RADIUS * sb.h / (SLAB_HALF * 2) - inset),
          colors,
          inner,
        });
      }
    }
  }

  if (host.overlays.includes('lieutenant') && host.overlayGang != null && w.gangs[host.overlayGang]) {
    const gang = w.gangs[host.overlayGang], mine = new Set(host.overlayTeamBlocks);
    const others = new Set(
      gang.teamIds
        .flatMap(id => w.teams[id]?.allocatedBlockIds ?? [])
        .map(id => w.blocks[id]?.layout?.mergedInto ?? id)
        .filter(id => !mine.has(id)),
    );
    for (const blk of activeBlocks(w)) {
      const color = mine.has(blk.id) ? '#ffffff' : others.has(blk.id) ? GANG_COLORS[gang.color].hex : null;
      if (!color) continue;
      const rect = projectRect(w, blockRect(blk)), pave = paveWidth(w) * 0.55;
      ctx.globalAlpha = 0.95;
      drawTerritoryOutline(
        ctx,
        (rect.x - pave) * sx,
        (rect.y - pave) * sy,
        (rect.w + 2 * pave) * sx,
        (rect.h + 2 * pave) * sy,
        [color],
        Math.max(2, 1.3 * s),
      );
      ctx.globalAlpha = 1;
    }
  }

  host.groundTexture.needsUpdate = true;
  host.territorySegments = territory;
  host.territoryLaidPx = -1;
  if (typeof host.layTerritoryLines === 'function') host.layTerritoryLines();
}

export function laySceneTerritoryLines(host: GroundOverlayHost): void {
  if (!host.territoryLines) return;
  const metresPerPixel = (240 / host.zoom) / Math.max(1, host.height);
  const px = Math.round(metresPerPixel * 1000);
  if (px === host.territoryLaidPx) return;
  host.territoryLaidPx = px;
  const pool = host.territoryLines, color = new THREE.Color(), m = new THREE.Matrix4();
  const q = new THREE.Quaternion(), scale = new THREE.Vector3(), pos = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  pool.reset();
  const laySegment = (ax: number, az: number, bx: number, bz: number, hex: string, inner: boolean) => {
    const length = Math.hypot(bx - ax, bz - az);
    if (length < 0.001) return;
    const width = Math.max(inner ? 0.1 : 0.26, metresPerPixel * (inner ? 1.2 : 2.2));
    pos.set((ax + bx) / 2, KERB_H + 0.004, (az + bz) / 2);
    q.setFromAxisAngle(up, -Math.atan2(bz - az, bx - ax));
    scale.set(length + width, 0.012, width);
    m.compose(pos, q, scale);
    color.set(hex);
    pool.push(m, color);
  };
  for (const outline of host.territorySegments) {
    if (!outline.colors.length) continue;
    const radiusX = Math.min(outline.radiusX, outline.halfW);
    const radiusZ = Math.min(outline.radiusZ, outline.halfD);
    const x0 = outline.x - outline.halfW, x1 = outline.x + outline.halfW;
    const z0 = outline.z - outline.halfD, z1 = outline.z + outline.halfD;
    const sides: [number, number, number, number][] = [
      [x0 + radiusX, z0, x1 - radiusX, z0],
      [x1, z0 + radiusZ, x1, z1 - radiusZ],
      [x1 - radiusX, z1, x0 + radiusX, z1],
      [x0, z1 - radiusZ, x0, z0 + radiusZ],
    ];
    for (const [ax, az, bx, bz] of sides) outline.colors.forEach((hex, index) => {
      const t0 = index / outline.colors.length, t1 = (index + 1) / outline.colors.length;
      laySegment(ax + (bx - ax) * t0, az + (bz - az) * t0, ax + (bx - ax) * t1, az + (bz - az) * t1, hex, outline.inner);
    });
    const corners: [number, number, number][] = [
      [x1 - radiusX, z0 + radiusZ, -Math.PI / 2],
      [x1 - radiusX, z1 - radiusZ, 0],
      [x0 + radiusX, z1 - radiusZ, Math.PI / 2],
      [x0 + radiusX, z0 + radiusZ, Math.PI],
    ];
    for (const [cx, cz, start] of corners) for (let step = 0; step < TERRITORY_CORNER_STEPS; step++) {
      const a0 = start + step * Math.PI / (TERRITORY_CORNER_STEPS * 2);
      const a1 = start + (step + 1) * Math.PI / (TERRITORY_CORNER_STEPS * 2);
      const hex = outline.colors[Math.min(outline.colors.length - 1, Math.floor((step + 0.5) * outline.colors.length / TERRITORY_CORNER_STEPS))];
      laySegment(cx + Math.cos(a0) * radiusX, cz + Math.sin(a0) * radiusZ, cx + Math.cos(a1) * radiusX, cz + Math.sin(a1) * radiusZ, hex, outline.inner);
    }
  }
  pool.commit();
}

export function computeGroundSignature(host: GroundOverlayHost): number {
  const w = host.world;
  const territory = host.overlays.includes('territory');
  let h = (Math.imul(w.gridW, 73856093) ^ w.gridH) >>> 0;
  const mix = (v: number) => { h = (Math.imul(h ^ v, 16777619) + 0x9e3779b9) >>> 0; };
  for (const blk of activeBlocks(w)) {
    mix(blk.id); mix(blk.gx); mix(blk.gy);
    const color = host.overlayColor(blk.id);
    if (color) for (let i = 0; i < color.length; i++) mix(color.charCodeAt(i)); else mix(-1);
    if (territory) for (const id of host.blockOwners(blk.id)) {
      mix(id + 7919);
      const light = GANG_COLORS[w.gangs[id].color].light;
      for (let i = 1; i < light.length; i++) mix(light.charCodeAt(i));
    }
    mix(-2);
  }
  return h;
}

export function computeBlockOwners(w: WorldState, blockId: ID, overlayGang: ID | null): ID[] {
  const blk = w.blocks[blockId];
  return blk ? knownBlockOwners(w, blk, overlayGang) : [];
}

export function computeOverlayColor(host: GroundOverlayHost, blockId: ID): string | null {
  const blk = host.world.blocks[blockId];
  if (!blk) return null;

  if (host.overlays.includes('lieutenant')) {
    if (host.overlayTeamBlocks.includes(blockId)) return 'rgba(255,255,255,0.34)';
    const gang = host.overlayGang == null ? null : host.world.gangs[host.overlayGang];
    if (gang?.teamIds.some(id => host.world.teams[id]?.allocatedBlockIds.some(area =>
      (host.world.blocks[area]?.layout?.mergedInto ?? area) === blockId))) return `${GANG_COLORS[gang.color].hex}55`;
  }
  if (host.overlays.includes('landValue')) {
    const t = blk.landValue / 100;
    return `rgba(${Math.round(70 + t * 40)}, ${Math.round(160 + t * 60)}, ${Math.round(120 - t * 40)}, 0.34)`;
  }
  if (host.overlays.includes('crime')) {
    const t = Math.min(1, blk.crimeHeat / 60);
    if (t < 0.03) return null;
    return `rgba(220, ${Math.round(150 - t * 130)}, 40, ${0.15 + t * 0.4})`;
  }
  if (host.overlays.includes('security')) {
    const t = Math.min(1, blk.policePresence / 6);
    if (t < 0.05) return null;
    return `rgba(90, 150, 235, ${0.12 + t * 0.35})`;
  }
  if (host.overlays.includes('hostility') && host.overlayGang != null) {
    let total = 0;
    let n = 0;
    for (const lotId of blk.lotIds) {
      const b = host.world.buildings[host.world.lots[lotId].buildingId];
      if (!b?.ownerPersonId) continue;
      const p = host.world.people[b.ownerPersonId];
      if (!p) continue;
      total += attitudeScore(host.world, p, host.overlayGang);
      n++;
    }
    if (!n) return null;
    const avg = total / n;
    return avg >= 0
      ? `rgba(90, 200, 120, ${Math.min(0.45, (avg / 100) * 0.6 + 0.08)})`
      : `rgba(230, 90, 70, ${Math.min(0.45, (-avg / 100) * 0.6 + 0.08)})`;
  }
  if (host.overlays.includes('events')) {
    const w = host.world;
    const key = `${w.week}:${w.crimes.length}:${w.crimes.at(-1)?.id ?? -1}`;
    if (key !== host.recentEventsKey) {
      host.recentEventsKey = key;
      host.recentEventsCache = recentEventCounts(w);
    }
    const t = Math.min(1, (host.recentEventsCache.get(blockId) ?? 0) / 4);
    if (!t) return null;
    return `rgba(255, 220, 120, ${0.12 + t * 0.33})`;
  }
  return null;
}

export interface TimeOfDayHost {
  world: WorldState;
  flipped: boolean;
  target: THREE.Vector3;
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  bounce: THREE.DirectionalLight;
  scene: THREE.Scene;
  facadeMats: THREE.MeshStandardMaterial[];
  churchMats?: THREE.MeshStandardMaterial[];
  shopMats: Partial<Record<string, THREE.MeshStandardMaterial>>;
  bladeSignMat?: THREE.MeshStandardMaterial;
  skylightMat?: THREE.MeshStandardMaterial;
  sawMat?: THREE.MeshStandardMaterial;
  policeLanternGlowMat?: THREE.MeshBasicMaterial;
  atriumSkylights?: { mesh: { material: THREE.Material | THREE.Material[] } };
  glowMat: THREE.MeshBasicMaterial;
  headlampMat: THREE.MeshBasicMaterial;
  taillightMat: THREE.MeshBasicMaterial;
  lampGlow: { mesh: { visible: boolean } };
  landscape?: { updateTimeOfDay?(dusk: number, lightUp?: number): void };
  groundMat: RoadSurfaceMaterial;
}

export function applySceneTimeOfDay(host: TimeOfDayHost): number {
  const continuous = host.world.phase === 'week' && !!host.world.options?.continuousTime;
  const phase = host.world.phase === 'week' ? dayPhase(host.world.minute, continuous) : 0.36;
  const hour = phase * 24;
  const noon = continuous
    ? Math.max(0, Math.sin(Math.PI * (hour - 6) / 14))
    : Math.sin(Math.PI * clamp(0.28 + 0.44 * phase, 0, 1));
  const dusk = continuous
    ? 1 - smoothstep(5.5, 7, hour) * (1 - smoothstep(18, 20, hour))
    : smoothstep(0.74, 1.0, phase);

  const side = host.flipped ? -1 : 1;
  const elev = (continuous ? 0.18 : 0.35) + noon * 0.95;
  const across = new THREE.Vector2(side * 0.35, side * 1.0).normalize().multiplyScalar(280);
  host.sun.position.copy(host.target).add(new THREE.Vector3(across.x, elev * 300, across.y));
  host.sun.target.position.copy(host.target);
  host.sun.target.updateMatrixWorld();

  host.sun.intensity = continuous ? 0.25 + noon * 2.48 : 1.95 + noon * 0.85;
  host.sun.color.setRGB(1, lerp(0.80, 0.90, noon), lerp(0.58, 0.71, noon));
  host.hemi.intensity = continuous ? 0.52 + noon * 0.44 : 0.55 + noon * 0.38;
  host.hemi.color.setRGB(lerp(0.55, 0.63, noon), lerp(0.60, 0.71, noon), lerp(0.79, 0.87, noon));
  host.bounce.intensity = (continuous ? 0.12 + noon * 0.23 : 0.15 + noon * 0.2) *
    (Math.hypot(720, 120, 560) / Math.hypot(180, 120, 140));

  const sky = new THREE.Color().setRGB(
    continuous ? lerp(0.025, 0.42, noon) : lerp(0.1, 0.42, noon) + dusk * 0.16,
    continuous ? lerp(0.035, 0.48, noon) : lerp(0.1, 0.48, noon) - dusk * 0.03,
    continuous ? lerp(0.065, 0.56, noon) : lerp(0.15, 0.56, noon) - dusk * 0.08,
  );
  (host.scene.background as THREE.Color).copy(sky);
  if (host.scene.fog) (host.scene.fog as THREE.Fog).color.copy(sky);

  const lightUp = continuous ? dusk : smoothstep(0.66, 1.0, phase);
  for (const m of host.facadeMats) m.emissiveIntensity = lightUp * 1.1;
  if (host.churchMats) {
    for (const cm of host.churchMats) cm.emissiveIntensity = 0.08 + lightUp * 1.15;
  }
  for (const mat of Object.values(host.shopMats)) if (mat) mat.emissiveIntensity = lightUp * 0.9;
  if (host.bladeSignMat) host.bladeSignMat.emissiveIntensity = 0.28 + lightUp * 1.15;
  if (host.skylightMat) host.skylightMat.emissiveIntensity = 0.05 + lightUp * 0.85;
  if (host.sawMat && host.sawMat.emissiveMap) host.sawMat.emissiveIntensity = 0.04 + lightUp * 0.80;
  if (host.atriumSkylights) {
    const atriumMat = host.atriumSkylights.mesh.material;
    if (atriumMat instanceof THREE.MeshStandardMaterial) {
      atriumMat.emissiveIntensity = 0.03 + lightUp * 0.24;
    }
  }
  if (host.policeLanternGlowMat) {
    host.policeLanternGlowMat.opacity = 0.72 + dusk * 0.28;
    host.policeLanternGlowMat.color.setRGB(0.14 + dusk * 0.14, 0.48 + dusk * 0.26, 0.96 + dusk * 0.04);
  }
  host.glowMat.opacity = dusk * 0.95;
  host.headlampMat.opacity = dusk * 0.9;
  host.taillightMat.opacity = dusk * 0.75;
  host.lampGlow.mesh.visible = dusk > 0.02;
  host.landscape?.updateTimeOfDay?.(dusk, lightUp);

  host.groundMat.roughness = 0.93 - dusk * 0.3;
  host.groundMat.metalness = 0.02 + dusk * 0.16;
  return dusk;
}
