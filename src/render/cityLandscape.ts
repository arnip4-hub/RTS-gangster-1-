import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { activeBlocks, blockRect, cityStreetInset } from '../sim/cityLayout';
import { CELL } from '../sim/constants';
import { BUILDING_BY_ID } from '../sim/data/buildings';
import { BLOCK_MODULE_BY_ID, modulePoint, moduleRect } from '../sim/blockModules';
import { cityTramLines } from '../sim/trams';
import type { Block, WorldState } from '../sim/types';
import { cityZones } from '../sim/zones';
import { ElevatedTrains } from './elevatedTrains';
import { PondWaterMaterial } from './pondWater';
import { lotFacing, profileForLot } from './profile';
import { riverBank, riverCrossing } from './riverBanks';
import { TREE_KINDS, type TreePlacement } from './sculptTrees';
import { StreetTrams } from './streetTrams';
import { makeHeadlessCanvas } from './textures';
import { KERB_H, paveWidth, r01 } from './util';

/** Width of the planted or paved boulevard strip down the middle of an avenue, in metres. */
export const AVENUE_MEDIAN = 14;

/** Orientation of an avenue cell in the original city layout. */
export function avenueAxes(b: Block): ('x' | 'z')[] {
  const content = b.original?.content;
  return content === 36 ? ['x', 'z'] : content === 35 ? ['z'] : ['x'];
}

function createSurfaceTexture(
  size: number,
  paint: (ctx: CanvasRenderingContext2D, size: number) => void,
): THREE.Texture {
  let tex: THREE.Texture;
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d');
    if (ctx) {
      paint(ctx, size);
      tex = new THREE.CanvasTexture(c);
    } else {
      const h = makeHeadlessCanvas(size, size);
      paint(h.ctx, size);
      tex = new THREE.DataTexture(h.canvas.data as unknown as BufferSource, size, size, THREE.RGBAFormat);
      tex.needsUpdate = true;
    }
  } else {
    const h = makeHeadlessCanvas(size, size);
    paint(h.ctx, size);
    tex = new THREE.DataTexture(h.canvas.data as unknown as BufferSource, size, size, THREE.RGBAFormat);
    tex.needsUpdate = true;
  }
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

/** Static, batched municipal plazas, gritty courtyards, parks, and inset tram rails. */
export class CityLandscape {
  readonly group = new THREE.Group();
  readonly trees: TreePlacement[] = [];
  private materials: THREE.MeshStandardMaterial[] = [];
  private textures: THREE.Texture[] = [];
  private water?: PondWaterMaterial;
  private river?: PondWaterMaterial;
  private trains?: ElevatedTrains;
  private trams?: StreetTrams;

  constructor(w: WorldState, detailedTrees = false) {
    this.group.name = 'parks-civic-grounds-and-tramways';
    if (!w.cityLayout) return;
    // 0: park lawn, 1: gravel walk, 2: pond water, 9: Belgian cobble/alley brick,
    // 12: river, 13: elevated iron, 14: dressed civic plaza stone, 18: dark coal-cinder yard.
    const materials = [
      0x7f9067, 0xb9b29b, 0x416b69, 0x414c43, 0x695847, 0x394b35, 0x526347, 0x7e817a, 0x414c43,
      0x7c746b, 0x75695b, 0xaaa18d, 0x416b69, 0x2c302d, 0xb8b2a2, 0x594536, 0x77736a, 0x343b3b, 0x42403d,
      0x3e5c3e,
    ].map((color, i) =>
      i === 2
        ? new PondWaterMaterial()
        : i === 12
          ? new PondWaterMaterial(true)
          : new THREE.MeshStandardMaterial({
              color,
              roughness: i === 13 || i === 17 ? 0.7 : i === 9 ? 0.88 : 0.93,
              metalness: i === 7 ? 0.35 : i === 13 || i === 17 ? 0.3 : 0,
            }),
    );
    this.materials = materials;
    this.water = materials[2] as PondWaterMaterial;
    this.river = materials[12] as PondWaterMaterial;
    const batches = materials.map(() => [] as THREE.BufferGeometry[]);
    const add = (g: THREE.BufferGeometry, kind: number, x: number, y: number, z: number, angle = 0) => {
      if (g.index) { const source = g; g = source.toNonIndexed(); source.dispose(); }
      g.rotateY(angle); g.translate(x, y, z); batches[kind].push(g);
    };
    const box = (kind: number, x: number, y: number, z: number, width: number, height: number, depth: number, angle = 0) =>
      add(new THREE.BoxGeometry(width, height, depth), kind, x, y, z, angle);
    const line = (kind: number, ax: number, az: number, bx: number, bz: number, y: number, width: number, height: number) => {
      const length = Math.hypot(bx - ax, bz - az);
      if (length < 0.001) return;
      box(kind, (ax + bx) / 2, y, (az + bz) / 2, width, height, length, Math.atan2(bx - ax, bz - az));
    };

    // 0: Park turf (strictly for genuine parks & residential medians — NEVER under civic buildings)
    const grassMap = createSurfaceTexture(256, (ctx) => {
      ctx.fillStyle = '#c3c8ab';
      ctx.fillRect(0, 0, 256, 256);
      for (let i = 0; i < 90; i++) {
        const x = r01(i, 923) * 256, y = r01(i, 924) * 256, radius = 8 + r01(i, 925) * 35;
        for (const dx of [-256, 0, 256]) for (const dy of [-256, 0, 256]) {
          const gradient = ctx.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, radius);
          gradient.addColorStop(0, i % 3 ? 'rgba(83,97,60,0.15)' : 'rgba(209,189,142,0.18)');
          gradient.addColorStop(1, 'transparent');
          ctx.fillStyle = gradient;
          ctx.fillRect(x + dx - radius, y + dy - radius, radius * 2, radius * 2);
        }
      }
      for (let i = 0; i < 6000; i++) {
        const shade = Math.floor(155 + r01(i, 823) * 60);
        ctx.fillStyle = `rgba(${shade},${shade + 8},${shade - 14},0.35)`;
        ctx.fillRect(r01(i, 811) * 256, r01(i, 819) * 256, 1, 2);
      }
    });
    materials[0].map = grassMap;
    materials[19].map = grassMap;
    this.textures.push(grassMap);

    // 9: Dark 1930s wet alley-brick / Belgian cobblestone for commercial & harbor service courts
    const cobbleMap = createSurfaceTexture(128, (ctx) => {
      ctx.fillStyle = '#48433e';
      ctx.fillRect(0, 0, 128, 128);
      const cw = 16, ch = 10;
      for (let y = 0, row = 0; y < 128; y += ch, row++) {
        const off = (row % 2) * (cw / 2);
        for (let x = -cw; x < 128 + cw; x += cw) {
          const v = Math.floor(92 + r01(row * 31 + x, 1490) * 42);
          const warm = Math.floor(r01(row * 17 + x, 1491) * 14);
          ctx.fillStyle = `rgb(${v + warm},${v},${v - 4})`;
          ctx.fillRect(x + off + 1, y + 1, cw - 2, ch - 2);
        }
      }
    });
    materials[9].map = cobbleMap;
    this.textures.push(cobbleMap);

    // 14: Dressed Civic Plaza Limestone Ashlar
    const civicStoneMap = createSurfaceTexture(256, (ctx) => {
      ctx.fillStyle = '#9a9588';
      ctx.fillRect(0, 0, 256, 256);
      const sw = 64, sh = 64;
      for (let y = 0, row = 0; y < 256; y += sh, row++) {
        const off = (row % 2) * (sw / 2);
        for (let x = -sw; x < 256 + sw; x += sw) {
          const v = Math.floor(172 + r01(row * 19 + x, 1510) * 24);
          ctx.fillStyle = `rgb(${v},${v - 3},${v - 11})`;
          ctx.fillRect(x + off + 1, y + 1, sw - 2, sh - 2);
        }
      }
    });
    materials[14].map = civicStoneMap;
    this.textures.push(civicStoneMap);

    // 18: Packed dark coal-cinder industrial service yard
    const cinderMap = createSurfaceTexture(128, (ctx) => {
      ctx.fillStyle = '#5c5854';
      ctx.fillRect(0, 0, 128, 128);
      for (let i = 0; i < 4500; i++) {
        const shade = Math.floor(58 + r01(i, 1610) * 56);
        ctx.fillStyle = `rgb(${shade},${shade - 1},${shade - 3})`;
        ctx.fillRect(r01(i, 1611) * 128, r01(i, 1612) * 128, 1.5, 1.5);
      }
    });
    materials[18].map = cinderMap;
    this.textures.push(cinderMap);

    const zones = cityZones(w);

    // Unmoduled urban industrial, harbor, commercial & downtown blocks receive gritty Belgian cobbles or coal-cinders.
    for (const b of activeBlocks(w)) {
      if (b.layout?.module || ['water', 'avenue', 'park', 'civic', 'plaza'].includes(b.layout?.use ?? 'urban')) continue;
      const isInd = zones.industrialBeltBlocks.has(b.id) || b.district === 'industrial';
      const isHarborOrDense = zones.harborBlocks.has(b.id) || b.district === 'commercial' || b.district === 'downtown';
      if (!isInd && !isHarborOrDense) continue;
      const r = blockRect(b), g = new THREE.PlaneGeometry(r.w - 0.8, r.h - 0.8).rotateX(-Math.PI / 2);
      const pos = g.getAttribute('position'), uv = g.getAttribute('uv');
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, (pos.getX(i) + r.x + r.w / 2) / 2.5, (pos.getZ(i) + r.y + r.h / 2) / 2.5);
      }
      add(g, isInd && !zones.harborBlocks.has(b.id) ? 18 : 9, r.x + r.w / 2, KERB_H + 0.016, r.y + r.h / 2);
    }

    for (const b of activeBlocks(w)) {
      const placement = b.layout?.module, module = placement && BLOCK_MODULE_BY_ID[placement.id];
      if (!placement || !module) continue;
      const origin = blockRect(b), ground = KERB_H + 0.018;
      for (const [i, patch] of module.grounds.entries()) {
        const r = moduleRect(module, placement.turn, patch), x = origin.x + r.x, z = origin.y + r.y;
        const g = new THREE.PlaneGeometry(r.w, r.h).rotateX(-Math.PI / 2);
        const pos = g.getAttribute('position'), uv = g.getAttribute('uv'), scale = patch.surface === 'lawn' ? 9 : 2.4;
        for (let n = 0; n < uv.count; n++) {
          uv.setXY(n, (pos.getX(n) + x + r.w / 2) / scale, (pos.getZ(n) + z + r.h / 2) / scale);
        }
        add(g, patch.surface === 'lawn' ? 0 : patch.surface === 'cinder' ? 18 : 9,
          x + r.w / 2, ground + i * 0.0005, z + r.h / 2);
      }
      for (const wall of module.walls) {
        const a = modulePoint(module, placement.turn, wall.ax, wall.ay), e = modulePoint(module, placement.turn, wall.bx, wall.by);
        line(10, origin.x + a.x, origin.y + a.y, origin.x + e.x, origin.y + e.y, ground + 0.32, 0.18, 0.64);
        line(11, origin.x + a.x, origin.y + a.y, origin.x + e.x, origin.y + e.y, ground + 0.66, 0.24, 0.08);
      }
      for (const [i, tree] of module.trees.entries()) {
        const p = modulePoint(module, placement.turn, tree.x, tree.y), x = origin.x + p.x, z = origin.y + p.y;
        const height = 5.1 + r01(b.id, i + 187) * 0.8;
        this.trees.push({ kind: TREE_KINDS[(b.id + i) % TREE_KINDS.length], x, y: ground, z, height,
          angle: r01(b.id, i + 188) * Math.PI * 2 });
        if (!detailedTrees) {
          add(new THREE.CylinderGeometry(0.10, 0.19, height * 0.6, 6), 4, x, ground + height * 0.3, z);
          const crown = new THREE.IcosahedronGeometry(1.7, 2); crown.scale(1, 1.35, 1);
          add(crown, 5, x, ground + height * 0.7, z);
        }
      }
      if (zones.industrialBeltBlocks.has(b.id) && (module.id === 'harbor-wharf-v1' || module.id === 'heavy-foundry-v1')) {
        const cargo = module.id === 'harbor-wharf-v1';
        for (let i = 0; i < 3; i++) {
          const p = modulePoint(module, placement.turn, 23 + i * 3.2, 17);
          if (cargo) {
            box(15, origin.x + p.x, ground + 0.55, origin.y + p.y, 2.2, 1.1 + (i & 1) * 0.35, 1.6,
              placement.turn * Math.PI / 2);
            box(10, origin.x + p.x, ground + 1.2, origin.y + p.y, 2.3, 0.09, 1.7,
              placement.turn * Math.PI / 2);
          } else {
            const tank = new THREE.CylinderGeometry(0.75, 0.78, 2.2 + i * 0.35, 12);
            add(tank, i === 2 ? 17 : 7, origin.x + p.x, ground + 1.1 + i * 0.175, origin.y + p.y);
          }
        }
      }
    }

    const riverRects: { x: number; y: number; w: number; h: number }[] = [];
    for (const b of activeBlocks(w)) {
      if (!b.layout || b.layout.use === 'urban') continue;
      const r = blockRect(b), cx = b.center.x, cz = b.center.y, ground = KERB_H + 0.02;
      const park = b.layout.use === 'park';
      const yard = b.layout.landmark === 'railroad' || b.layout.landmark === 'docks';
      const civic = b.layout.use === 'civic' && !yard;
      const crossing = riverCrossing(b);
      const avenue = b.layout.use === 'avenue' && !crossing;
      const water = b.layout.use === 'water' || crossing;
      const plaza = b.layout.use === 'plaza';
      const open = avenue || water;

      if (avenue) {
        const axes = avenueAxes(b), single = axes.length === 1;
        const content = b.original?.content;
        const railX = content === 41 && w.cityLayout?.original?.railColumn != null
          ? (w.cityLayout.original.railColumn + 0.5) * CELL : null;
        const clearOfRail = (x: number) => railX == null || Math.abs(x - railX) > 6;
        const tramBed = cityTramLines(w).length > 0, bed = tramBed ? 5.6 : 3;
        const stoneMedian = b.district === 'downtown' || b.district === 'commercial' || b.district === 'industrial';
        for (const axis of axes) {
          const alongX = axis === 'x', length = alongX ? r.w : r.h;
          if (single) {
            const lw = length - 1, ld = AVENUE_MEDIAN - 1.6;
            const strip = new THREE.PlaneGeometry(alongX ? lw : ld, alongX ? ld : lw).rotateX(-Math.PI / 2);
            const positions = strip.getAttribute('position'), uv = strip.getAttribute('uv');
            const uvScale = stoneMedian ? 4.5 : 9;
            for (let i = 0; i < uv.count; i++) {
              uv.setXY(i, (positions.getX(i) + cx) / uvScale, -(positions.getZ(i) + cz) / uvScale);
            }
            add(strip, stoneMedian ? 14 : 0, cx, ground, cz);
          }
          if ((single || tramBed) && alongX && (railX == null || tramBed)) box(1, cx, ground + 0.012, cz, r.w - 1, 0.025, bed);
          else if ((single || tramBed) && alongX) {
            for (const [from, to] of [[r.x + 0.5, railX! - 6], [railX! + 6, r.x + r.w - 0.5]]) {
              if (to - from > 1) box(1, (from + to) / 2, ground + 0.012, cz, to - from, 0.025, bed);
            }
          } else if (single || tramBed) box(1, cx, ground + 0.012, cz, bed, 0.025, r.h - 1);
          if (!single || b.district === 'industrial') continue;
          const count = Math.max(2, Math.floor((length - 8) / 9));
          for (let i = 0; i <= count; i++) for (const side of [-1, 1]) {
            const along = -length / 2 + 4 + i * (length - 8) / count, off = side * (AVENUE_MEDIAN / 2 - 2.2);
            const x = alongX ? cx + along : cx + off, z = alongX ? cz + off : cz + along;
            if (!clearOfRail(x)) continue;
            if (tramBed && content === 36 && (Math.abs(x - cx) < 5 || Math.abs(z - cz) < 5)) continue;
            const height = 4.8 + r01(b.id * 13 + i, side + 3) * 1.6;
            this.trees.push({ kind: TREE_KINDS[(b.id + i) % TREE_KINDS.length], x, y: ground, z,
              height: height + 2.2, angle: r01(b.id, i * 2 + side + 70) * Math.PI * 2 });
            if (detailedTrees) continue;
            add(new THREE.CylinderGeometry(0.12, 0.22, height, 6), 4, x, ground + height / 2, z);
            const crown = new THREE.IcosahedronGeometry(2.1, 2); crown.scale(1, 1.25, 1);
            add(crown, 5, x, ground + height + 0.6, z);
          }
        }
        continue;
      }

      if (water) {
        const { water: wr, railings, quays } = riverBank(w, b);
        const sheet = new THREE.PlaneGeometry(wr.w, wr.h).rotateX(-Math.PI / 2);
        add(sheet, 12, wr.x + wr.w / 2, 0.03, wr.y + wr.h / 2);
        riverRects.push(wr);
        for (const rl of railings) {
          const length = Math.hypot(rl.x1 - rl.x0, rl.y1 - rl.y0);
          for (let at = 0; at <= length; at += 3) {
            const t = length ? at / length : 0;
            box(3, rl.x0 + (rl.x1 - rl.x0) * t, KERB_H + 0.55, rl.y0 + (rl.y1 - rl.y0) * t, 0.12, 1.1, 0.12);
          }
          line(3, rl.x0, rl.y0, rl.x1, rl.y1, KERB_H + 1.05, 0.08, 0.08);
          line(3, rl.x0, rl.y0, rl.x1, rl.y1, KERB_H + 0.5, 0.07, 0.07);
        }
        for (const wharf of quays) {
          const q = wharf.quay;
          box(16, q.x + q.w / 2, KERB_H * 0.58, q.y + q.h / 2, q.w, KERB_H * 1.16, q.h);
          for (const pier of wharf.piers) {
            box(15, pier.x + pier.w / 2, 0.20, pier.y + pier.h / 2, pier.w, 0.34, pier.h);
            const horizontal = pier.w > pier.h, length = horizontal ? pier.w : pier.h;
            for (let along = 1; along < length; along += 3.5) for (const side of [-1, 1]) {
              const x = horizontal ? pier.x + along : pier.x + pier.w / 2 + side * (pier.w / 2 - 0.25);
              const z = horizontal ? pier.y + pier.h / 2 + side * (pier.h / 2 - 0.25) : pier.y + along;
              box(15, x, -0.18, z, 0.22, 1.05, 0.22);
            }
          }
          const edge = wharf.edge, horizontal = edge === 'N' || edge === 'S';
          const bx = horizontal ? q.x + q.w * 0.52 : q.x + q.w / 2;
          const bz = horizontal ? q.y + q.h / 2 : q.y + q.h * 0.52;
          const dx = edge === 'W' ? 1 : edge === 'E' ? -1 : 0;
          const dz = edge === 'N' ? 1 : edge === 'S' ? -1 : 0;
          box(16, bx, KERB_H + 0.18, bz, 1.8, 0.36, 1.8);
          box(17, bx, 3.9, bz, 0.34, 7.1, 0.34);
          line(17, bx - dx * 2.2, bz - dz * 2.2, bx + dx * 8.2, bz + dz * 8.2, 7.35, 0.28, 0.3);
          box(17, bx - dx * 2.1, 7.05, bz - dz * 2.1, 1.1, 1.05, 1.1);
          box(17, bx + dx * 7.8, 4.85, bz + dz * 7.8, 0.22, 4.8, 0.22);
        }
        continue;
      }

      // Compute occupied building envelopes on civic/plaza blocks for strict >= 2.8m tree clearance
      const occupiedBoxes: { x0: number; z0: number; x1: number; z1: number }[] = [];
      let hasNewspaper = b.layout.landmark === 'newspaper';
      let churchSite: {
        id: number;
        centerX: number;
        centerZ: number;
        facing: 'north' | 'south' | 'east' | 'west';
        env: { x0: number; z0: number; x1: number; z1: number };
      } | null = null;
      for (const lotId of b.lotIds) {
        const lot = w.lots[lotId];
        if (!lot) continue;
        const bld = w.buildings[lot.buildingId];
        if (bld?.typeId === 'newspaper') hasNewspaper = true;
        if (lot.bounds) {
          occupiedBoxes.push({
            x0: lot.bounds.x - 2.8,
            z0: lot.bounds.y - 2.8,
            x1: lot.bounds.x + lot.bounds.w + 2.8,
            z1: lot.bounds.y + lot.bounds.h + 2.8,
          });
        }
        if (bld && bld.cls !== 'empty') {
          const facing = lotFacing(lot, b.center, bld.id);
          const prof = profileForLot(bld, BUILDING_BY_ID[bld.typeId], lot, facing);
          const turned = facing === 'east' || facing === 'west';
          const rawHalfX = (turned ? prof.depth : prof.width) / 2;
          const rawHalfZ = (turned ? prof.width : prof.depth) / 2;
          const hx = rawHalfX + 2.8;
          const hz = rawHalfZ + 2.8;
          occupiedBoxes.push({
            x0: lot.center.x - hx,
            z0: lot.center.y - hz,
            x1: lot.center.x + hx,
            z1: lot.center.y + hz,
          });
          if (!park && !yard && bld.typeId === 'church' && !churchSite) {
            churchSite = {
              id: bld.id,
              centerX: lot.center.x,
              centerZ: lot.center.y,
              facing,
              env: {
                x0: Math.min(lot.bounds ? lot.bounds.x : Infinity, lot.center.x - rawHalfX),
                z0: Math.min(lot.bounds ? lot.bounds.y : Infinity, lot.center.y - rawHalfZ),
                x1: Math.max(lot.bounds ? lot.bounds.x + lot.bounds.w : -Infinity, lot.center.x + rawHalfX),
                z1: Math.max(lot.bounds ? lot.bounds.y + lot.bounds.h : -Infinity, lot.center.y + rawHalfZ),
              },
            };
          }
        }
      }
      const clearOfBuildings = (x: number, z: number) =>
        occupiedBoxes.every(ob => x < ob.x0 || x > ob.x1 || z < ob.z0 || z > ob.z1);

      // Surface material:
      // - `park`: lush lawn (`0`)
      // - `yard` (railroad / docks): dark packed coal-cinder (`18`)
      // - `civic` or `plaza`: Dressed Civic Plaza Stone (`14`) — NEVER green park grass under buildings!
      const surfaceGeo = park ? parkLawn(r.w, r.h) : new THREE.PlaneGeometry(r.w - 0.6, r.h - 0.6).rotateX(-Math.PI / 2);
      const positions = surfaceGeo.getAttribute('position'), uv = surfaceGeo.getAttribute('uv');
      const tileScale = park ? 9 : yard ? 3 : 4.5;
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(
          i,
          (positions.getX(i) / Math.max(1, r.w - 1) + 0.5) * r.w / tileScale,
          (0.5 - positions.getZ(i) / Math.max(1, r.h - 1)) * r.h / tileScale,
        );
      }
      add(surfaceGeo, park ? 0 : yard ? 18 : 14, cx, ground, cz);

      if (park) {
        if (r.w > 70 && r.h > 70) {
          const bank = new THREE.RingGeometry(8.25, 9.2, 48); bank.rotateX(-Math.PI / 2); bank.scale(1, 1, 0.76);
          add(bank, 1, r.x + r.w * 0.3, ground + 0.065, r.y + r.h * 0.3, -0.3);
          const pond = new THREE.CircleGeometry(8.5, 96); pond.rotateX(-Math.PI / 2); pond.scale(1, 1, 0.76);
          add(pond, 2, r.x + r.w * 0.3, ground + 0.05, r.y + r.h * 0.3, -0.3);
        }
        // Iron park boundary railings & park benches belong ONLY on actual `park` blocks!
        for (let edge = 0; edge < 4; edge++) {
          const horizontal = edge % 2 === 0, length = horizontal ? r.w : r.h;
          const point = (at: number) => horizontal ? [r.x + at, edge === 0 ? r.y : r.y + r.h] : [edge === 1 ? r.x + r.w : r.x, r.y + at];
          for (let at = 1; at < length; at += 4) {
            if (Math.abs(at - length / 2) < 3) continue;
            const [x, z] = point(at); box(3, x, ground + 0.65, z, 0.12, 1.3, 0.12);
          }
          for (const [a, e] of [[1, length / 2 - 3.2], [length / 2 + 3.2, length - 1]]) {
            const [ax, az] = point(a), [bx, bz] = point(e);
            line(3, ax, az, bx, bz, ground + 0.5, 0.07, 0.08);
            line(3, ax, az, bx, bz, ground + 1.15, 0.07, 0.08);
          }
        }
        for (let i = 0; i < 4; i++) {
          const x = cx + (i % 2 ? 1 : -1) * 3.5, z = cz + (Math.floor(i / 2) ? 1 : -1) * r.h * 0.28;
          box(4, x, ground + 0.52, z, 0.7, 0.12, 2.6);
          box(4, x + (i % 2 ? 0.32 : -0.32), ground + 0.9, z, 0.1, 0.6, 2.6);
          for (const dz of [-0.95, 0.95]) box(3, x, ground + 0.25, z + dz, 0.5, 0.5, 0.12);
        }
      } else if (churchSite) {
        // 1930s Urban Neo-Gothic Landscaped Churchyard Forecourt:
        // - Dressed stone sanctuary apron (>= 3.30m clear around church envelope) + central flagged processional walkway
        // - Trimmed dark-emerald churchyard lawn panels (mat 19) strictly >= 3.30m outside lot.bounds / church walls
        // - Low dressed-stone kerb & wrought-iron perimeter fence (>= 3.25m clear) with carved limestone front gate piers
        // - Symmetrical perimeter shade trees strictly >= 3.90m clear of church walls
        const { env, facing, centerX, centerZ } = churchSite;
        const apronPad = 3.45;
        const ax0 = env.x0 - apronPad;
        const ax1 = env.x1 + apronPad;
        const az0 = env.z0 - apronPad;
        const az1 = env.z1 + apronPad;

        // Raised dressed-stone sanctuary apron kerb around the church
        const clampApronX0 = Math.max(r.x + 0.65, ax0);
        const clampApronX1 = Math.min(r.x + r.w - 0.65, ax1);
        const clampApronZ0 = Math.max(r.y + 0.65, az0);
        const clampApronZ1 = Math.min(r.y + r.h - 0.65, az1);
        if (clampApronX1 > clampApronX0 + 2 && clampApronZ1 > clampApronZ0 + 2) {
          box(
            11,
            (clampApronX0 + clampApronX1) / 2,
            ground + 0.014,
            (clampApronZ0 + clampApronZ1) / 2,
            clampApronX1 - clampApronX0,
            0.028,
            clampApronZ1 - clampApronZ0,
          );
        }

        // Flagged stone processional walkway border kerbs from front apron to street sidewalk
        const procHalf = 3.2;
        const crossHalf = 1.85;
        if (facing === 'south' && r.y + r.h - 0.7 > clampApronZ1 + 0.8) {
          for (const side of [-1, 1]) {
            line(11, centerX + side * procHalf, clampApronZ1, centerX + side * procHalf, r.y + r.h - 0.7, ground + 0.025, 0.22, 0.05);
          }
        } else if (facing === 'north' && clampApronZ0 - 0.8 > r.y + 0.7) {
          for (const side of [-1, 1]) {
            line(11, centerX + side * procHalf, r.y + 0.7, centerX + side * procHalf, clampApronZ0, ground + 0.025, 0.22, 0.05);
          }
        } else if (facing === 'east' && r.x + r.w - 0.7 > clampApronX1 + 0.8) {
          for (const side of [-1, 1]) {
            line(11, clampApronX1, centerZ + side * procHalf, r.x + r.w - 0.7, centerZ + side * procHalf, ground + 0.025, 0.22, 0.05);
          }
        } else if (facing === 'west' && clampApronX0 - 0.8 > r.x + 0.7) {
          for (const side of [-1, 1]) {
            line(11, r.x + 0.7, centerZ + side * procHalf, clampApronX0, centerZ + side * procHalf, ground + 0.025, 0.22, 0.05);
          }
        }

        const yardX0 = r.x + 1.25;
        const yardX1 = r.x + r.w - 1.25;
        const yardZ0 = r.y + 1.25;
        const yardZ1 = r.y + r.h - 1.25;
        const lawnPanels: { x0: number; z0: number; x1: number; z1: number }[] = [];
        const addLawnPanel = (x0: number, z0: number, x1: number, z1: number) => {
          const w0 = x1 - x0;
          const d0 = z1 - z0;
          if (w0 < 1.5 || d0 < 1.5) return;
          const px = (x0 + x1) / 2;
          const pz = (z0 + z1) / 2;
          const lg = new THREE.PlaneGeometry(w0, d0).rotateX(-Math.PI / 2);
          const lPos = lg.getAttribute('position');
          const lUv = lg.getAttribute('uv');
          for (let k = 0; k < lUv.count; k++) {
            lUv.setXY(k, (lPos.getX(k) + px) / 7.5, (lPos.getZ(k) + pz) / 7.5);
          }
          add(lg, 19, px, ground + 0.015, pz);
          // Dressed limestone lawn edging kerb
          line(11, x0, z0, x1, z0, ground + 0.03, 0.16, 0.055);
          line(11, x0, z1, x1, z1, ground + 0.03, 0.16, 0.055);
          line(11, x0, z0, x0, z1, ground + 0.03, 0.16, 0.055);
          line(11, x1, z0, x1, z1, ground + 0.03, 0.16, 0.055);
          lawnPanels.push({ x0, z0, x1, z1 });
        };

        // Left & right churchyard flank bands (strictly outside [ax0..ax1]), split by side walkway/processional axis
        const zGapHalf = facing === 'east' || facing === 'west' ? procHalf + 0.2 : crossHalf;
        const xGapHalf = facing === 'north' || facing === 'south' ? procHalf + 0.2 : crossHalf;
        for (const [lx0, lx1, isFrontBand] of [
          [yardX0, Math.min(yardX1, ax0), facing === 'west'],
          [Math.max(yardX0, ax1), yardX1, facing === 'east'],
        ] as const) {
          if (lx1 - lx0 >= 1.5) {
            const gap = isFrontBand ? procHalf + 0.2 : zGapHalf;
            addLawnPanel(lx0, yardZ0, lx1, Math.min(yardZ1, centerZ - gap));
            addLawnPanel(lx0, Math.max(yardZ0, centerZ + gap), lx1, yardZ1);
          }
        }
        // Central north & south forecourt/rear lawn bands between [ax0..ax1] (strictly outside [az0..az1])
        const midX0 = Math.max(yardX0, ax0 + 0.25);
        const midX1 = Math.min(yardX1, ax1 - 0.25);
        for (const [lz0, lz1, isFrontBand] of [
          [yardZ0, Math.min(yardZ1, az0), facing === 'north'],
          [Math.max(yardZ0, az1), yardZ1, facing === 'south'],
        ] as const) {
          if (lz1 - lz0 >= 1.5 && midX1 - midX0 >= 1.5) {
            const gap = isFrontBand ? procHalf + 0.2 : xGapHalf;
            addLawnPanel(midX0, lz0, Math.min(midX1, centerX - gap), lz1);
            addLawnPanel(Math.max(midX0, centerX + gap), lz0, midX1, lz1);
          }
        }

        // Low dressed-stone plinth & wrought-iron churchyard perimeter railings (strictly >= 3.25m outside env)
        const fenceInset = 0.78;
        const fx0 = r.x + fenceInset;
        const fx1 = r.x + r.w - fenceInset;
        const fz0 = r.y + fenceInset;
        const fz1 = r.y + r.h - fenceInset;
        const addFenceRun = (ax: number, az: number, bx: number, bz: number) => {
          const segLen = Math.hypot(bx - ax, bz - az);
          if (segLen < 1.4) return;
          line(10, ax, az, bx, bz, ground + 0.13, 0.22, 0.26);
          line(11, ax, az, bx, bz, ground + 0.28, 0.28, 0.06);
          line(3, ax, az, bx, bz, ground + 0.54, 0.06, 0.065);
          line(3, ax, az, bx, bz, ground + 1.04, 0.06, 0.065);
          const steps = Math.max(1, Math.round(segLen / 3.2));
          for (let s = 0; s <= steps; s++) {
            const t = s / steps;
            box(3, ax + (bx - ax) * t, ground + 0.62, az + (bz - az) * t, 0.11, 1.18, 0.11);
          }
        };
        const addGatePier = (px: number, pz: number) => {
          box(10, px, ground + 0.68, pz, 0.54, 1.36, 0.54);
          box(11, px, ground + 1.41, pz, 0.66, 0.12, 0.66);
          box(11, px, ground + 0.12, pz, 0.64, 0.24, 0.64);
        };

        // North edge (z = fz0)
        if (fz0 <= env.z0 - 3.6) {
          const isFront = facing === 'north';
          const gHalf = isFront ? procHalf + 0.35 : crossHalf + 0.25;
          addFenceRun(fx0, fz0, Math.min(fx1, centerX - gHalf), fz0);
          addFenceRun(Math.max(fx0, centerX + gHalf), fz0, fx1, fz0);
          if (isFront && centerX - gHalf > fx0 + 0.8 && centerX + gHalf < fx1 - 0.8) {
            addGatePier(centerX - gHalf, fz0);
            addGatePier(centerX + gHalf, fz0);
          }
        }
        // South edge (z = fz1)
        if (fz1 >= env.z1 + 3.6) {
          const isFront = facing === 'south';
          const gHalf = isFront ? procHalf + 0.35 : crossHalf + 0.25;
          addFenceRun(fx0, fz1, Math.min(fx1, centerX - gHalf), fz1);
          addFenceRun(Math.max(fx0, centerX + gHalf), fz1, fx1, fz1);
          if (isFront && centerX - gHalf > fx0 + 0.8 && centerX + gHalf < fx1 - 0.8) {
            addGatePier(centerX - gHalf, fz1);
            addGatePier(centerX + gHalf, fz1);
          }
        }
        // West edge (x = fx0)
        if (fx0 <= env.x0 - 3.6) {
          const isFront = facing === 'west';
          const gHalf = isFront ? procHalf + 0.35 : crossHalf + 0.25;
          addFenceRun(fx0, fz0, fx0, Math.min(fz1, centerZ - gHalf));
          addFenceRun(fx0, Math.max(fz0, centerZ + gHalf), fx0, fz1);
          if (isFront && centerZ - gHalf > fz0 + 0.8 && centerZ + gHalf < fz1 - 0.8) {
            addGatePier(fx0, centerZ - gHalf);
            addGatePier(fx0, centerZ + gHalf);
          }
        }
        // East edge (x = fx1)
        if (fx1 >= env.x1 + 3.6) {
          const isFront = facing === 'east';
          const gHalf = isFront ? procHalf + 0.35 : crossHalf + 0.25;
          addFenceRun(fx1, fz0, fx1, Math.min(fz1, centerZ - gHalf));
          addFenceRun(fx1, Math.max(fz0, centerZ + gHalf), fx1, fz1);
          if (isFront && centerZ - gHalf > fz0 + 0.8 && centerZ + gHalf < fz1 - 0.8) {
            addGatePier(fx1, centerZ - gHalf);
            addGatePier(fx1, centerZ + gHalf);
          }
        }

        // Symmetrical perimeter churchyard shade trees strictly >= 3.9m clear of church walls
        const treeClear = 3.95;
        const clearOfChurch = (tx: number, tz: number) => {
          const cxOut = Math.max(env.x0 - tx, tx - env.x1);
          const czOut = Math.max(env.z0 - tz, tz - env.z1);
          return Math.max(cxOut, czOut) >= treeClear && clearOfBuildings(tx, tz);
        };
        const candidateTrees: [number, number][] = [];
        for (const panel of lawnPanels) {
          if (panel.x1 - panel.x0 < 2.2 || panel.z1 - panel.z0 < 2.2) continue;
          const tx = panel.x0 + (panel.x1 - panel.x0) * (panel.x0 < centerX ? 0.34 : 0.66);
          const tz = panel.z0 + (panel.z1 - panel.z0) * (panel.z0 < centerZ ? 0.34 : 0.66);
          if (clearOfChurch(tx, tz)) candidateTrees.push([tx, tz]);
        }
        for (const [idx, [tx, tz]] of candidateTrees.slice(0, 6).entries()) {
          const height = 4.9 + r01(b.id, idx + 133) * 1.8;
          this.trees.push({
            kind: TREE_KINDS[(b.id + idx) % TREE_KINDS.length],
            x: tx,
            y: ground,
            z: tz,
            height: height + 2.2,
            angle: r01(b.id, idx + 173) * Math.PI * 2,
          });
          if (!detailedTrees) {
            add(new THREE.CylinderGeometry(0.12, 0.22, height, 6), 4, tx, ground + height / 2, tz);
            for (let j = 0; j < 5; j++) {
              const crown = new THREE.IcosahedronGeometry(1.65 + r01(idx, j + 90) * 0.6, 2);
              crown.scale(1, 1.25, 1);
              add(crown, 5 + (j % 2), tx + (r01(idx, j + 12) - 0.5) * 2.2, ground + height + r01(idx, j + 20), tz + (r01(idx, j + 45) - 0.5) * 2.2);
            }
          }
        }
      } else if (civic) {
        // Raised dressed-stone podium apron around the civic landmark
        const lot = w.lots[b.lotIds[0]], bounds = lot?.bounds;
        if (bounds) box(11, cx, ground + 0.02, cz, Math.min(r.w - 0.8, bounds.w + 3.2), 0.035, Math.min(r.h - 0.8, bounds.h + 3.2));
      }

      const n = yard || open || hasNewspaper || churchSite ? 0 : park ? Math.round((r.w + r.h) / 9) : plaza || civic ? 4 : 0;
      for (let i = 0; i < n; i++) {
        const vertical = i % 2 === 0, side = i % 4 < 2 ? 0.07 : 0.93;
        const along = 0.08 + r01(b.id * 41 + i, 517) * 0.84;
        if (Math.abs(along - 0.5) < 0.08) continue;
        const x = r.x + r.w * (vertical ? side : along), z = r.y + r.h * (vertical ? along : side);
        if (!park && !clearOfBuildings(x, z)) continue;
        const height = 4.5 + r01(b.id, i + 33) * 2.6;
        this.trees.push({ kind: TREE_KINDS[(b.id + i) % TREE_KINDS.length], x, y: ground, z,
          height: height + 2.2, angle: r01(b.id, i + 73) * Math.PI * 2 });
        if (detailedTrees) continue;
        add(new THREE.CylinderGeometry(0.12, 0.22, height, 6), 4, x, ground + height / 2, z);
        for (let j = 0; j < 5; j++) {
          const crown = new THREE.IcosahedronGeometry(1.7 + r01(i, j + 90) * 0.7, 2);
          crown.scale(1, 1.25, 1);
          add(crown, 5 + j % 2, x + (r01(i, j + 12) - 0.5) * 2.5, ground + height + r01(i, j + 20), z + (r01(i, j + 45) - 0.5) * 2.5);
        }
      }
    }

    // Elevated railway
    const rail = w.cityLayout?.original;
    if (rail?.railColumn != null) {
      const cx = (rail.railColumn + 0.5) * CELL, deckY = 9, length = w.gridH * CELL;
      box(13, cx, deckY, length / 2, 5.6, 0.8, length);
      for (const side of [-1, 1]) {
        line(13, cx + side * 2.75, 0, cx + side * 2.75, length, deckY + 0.9, 0.18, 1);
        line(13, cx + side * 2.8, 0, cx + side * 2.8, length, deckY + 1.42, 0.3, 0.1);
        for (let z = 1.35; z < length; z += 2.7) box(13, cx + side * 2.86, deckY + 0.9, z, 0.08, 1.05, 0.14);
        for (const gauge of [-0.72, 0.72]) line(3, cx + side * 1.4 + gauge, 0, cx + side * 1.4 + gauge, length, deckY + 0.5, 0.1, 0.12);
      }
      this.trains = new ElevatedTrains(cx, deckY, length, rail.station ? (rail.station.y + 0.5) * CELL : null);
      this.group.add(this.trains.group);
      for (let gy = 0; gy < w.gridH; gy++) {
        const c = w.blocks[gy * w.gridW + rail.railColumn]?.original?.content;
        if (c !== 38 && c !== 39) continue;
        for (const along of [16, 38]) {
          const z = gy * CELL + along;
          for (const side of [-1, 1]) box(13, cx + side * 2.4, deckY / 2, z, 0.45, deckY, 0.45);
          box(13, cx, deckY - 0.6, z, 5.4, 0.5, 0.5);
          const span = 4.8, rise = deckY * 0.5, angle = Math.atan2(rise, span);
          for (const dir of [-1, 1]) add(new THREE.BoxGeometry(Math.hypot(span, rise), 0.14, 0.12).rotateZ(dir * angle), 13, cx, deckY * 0.5, z);
        }
      }
      if (rail.station) {
        const z = (rail.station.y + 0.5) * CELL;
        for (const side of [-1, 1]) {
          box(1, cx + side * 4.2, deckY + 0.35, z, 2.8, 0.3, 30);
          box(3, cx + side * 4.2, deckY + 3.2, z, 3.2, 0.15, 26);
          for (const along of [-11, 0, 11]) box(3, cx + side * 5.2, deckY + 1.8, z + along, 0.15, 2.8, 0.15);
        }
      }
    }

    // Tram tracks
    const railEdges = new Set<string>();
    const gauges = [-2.2675, -0.8325, 0.8325, 2.2675];
    const rails = (ax: number, az: number, bx: number, bz: number, base: number) => {
      line(8, ax, az, bx, bz, base + 0.018, 0.26, 0.02);
      line(7, ax, az, bx, bz, base + 0.065, 0.14, 0.03);
    };
    for (const route of cityTramLines(w)) {
      const pts = route.points;
      if (w.cityLayout.original && pts.length === 2 && (pts[0].x === pts[1].x || pts[0].y === pts[1].y)) {
        const alongX = pts[0].y === pts[1].y, fixed = alongX ? pts[0].y : pts[0].x;
        const g = Math.floor(fixed / CELL), n = alongX ? w.gridW : w.gridH, pieces: [number, number, number][] = [];
        const piece = (from: number, to: number, base: number) => {
          const last = pieces[pieces.length - 1];
          if (last && last[2] === base && Math.abs(last[1] - from) < 0.001) last[1] = to; else pieces.push([from, to, base]);
        };
        for (let k = 0; k < n; k++) {
          const b = w.blocks[alongX ? g * w.gridW + k : k * w.gridW + g];
          const r = blockRect(b), half = (alongX ? r.w : r.h) / 2 + paveWidth(w), mid = (k + 0.5) * CELL;
          const raised = b.layout?.use === 'avenue' && b.original?.content !== 37 ? KERB_H + 0.045 : 0;
          piece(k * CELL, mid - half, 0); piece(mid - half, mid + half, raised); piece(mid + half, (k + 1) * CELL, 0);
        }
        for (const [from, to, base] of pieces) for (const offset of gauges) {
          if (alongX) rails(from, fixed + offset, to, fixed + offset, base);
          else rails(fixed + offset, from, fixed + offset, to, base);
        }
        continue;
      }
      const path = new THREE.Path();
      path.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length - 1; i++) {
        const a = pts[i - 1], b = pts[i], c = pts[i + 1];
        const incoming = new THREE.Vector2(b.x - a.x, b.y - a.y).normalize();
        const outgoing = new THREE.Vector2(c.x - b.x, c.y - b.y).normalize();
        path.lineTo(b.x - incoming.x * 6, b.y - incoming.y * 6);
        path.quadraticCurveTo(b.x, b.y, b.x + outgoing.x * 6, b.y + outgoing.y * 6);
      }
      path.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
      const samples = path.getPoints(5);
      for (const offset of [-2.2675, -0.8325, 0.8325, 2.2675]) {
        const rail = samples.map((p, i) => {
          const a = samples[Math.max(0, i - 1)], b = samples[Math.min(samples.length - 1, i + 1)];
          const n = new THREE.Vector2(-(b.y - a.y), b.x - a.x).normalize(); return p.clone().addScaledVector(n, offset);
        });
        for (let i = 1; i < rail.length; i++) {
          const a = rail[i - 1], b = rail[i];
          const key = [a, b].map(p => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).sort().join(':');
          if (railEdges.has(key)) continue; railEdges.add(key);
          line(8, a.x, a.y, b.x, b.y, 0.018, 0.26, 0.02);
          line(7, a.x, a.y, b.x, b.y, 0.065, 0.14, 0.03);
        }
      }
      for (const stop of route.stops) {
        const i = pts.findIndex(p => p.x === stop.pos.x && p.y === stop.pos.y), before = pts[Math.max(0, i - 1)];
        const d = new THREE.Vector2(stop.pos.x - before.x, stop.pos.y - before.y).normalize();
        const offset = 5.3 + cityStreetInset(w);
        const x = stop.pos.x - d.x * 11 - d.y * offset, z = stop.pos.y - d.y * 11 + d.x * offset;
        box(3, x, KERB_H + 1.7, z, 0.1, 3.4, 0.1);
        box(1, x, KERB_H + 3.1, z, 0.8, 0.7, 0.16, Math.atan2(d.x, d.y));
        box(7, x, KERB_H + 3.1, z, 0.58, 0.38, 0.18, Math.atan2(d.x, d.y));
      }
    }

    this.river?.setRiverMask(riverRects, w.gridW * CELL, w.gridH * CELL);
    batches.forEach((batch, i) => {
      if (!batch.length) return;
      const geometry = mergeGeometries(batch); batch.forEach(g => g.dispose());
      if (!geometry) throw Error('Invalid landscape geometry');
      const mesh = new THREE.Mesh(geometry, materials[i]); mesh.receiveShadow = true;
      mesh.castShadow = [3, 4, 5, 6, 10, 11, 13, 15, 16, 17].includes(i); this.group.add(mesh);
    });
    if (cityTramLines(w).length) { this.trams = new StreetTrams(w); this.group.add(this.trams.group); }
  }

  updateWater(seconds: number): void {
    if (this.water) this.water.waterTime.value = seconds;
    if (this.river) this.river.waterTime.value = seconds;
  }

  updateTrams(minute: number): void {
    this.trams?.update(minute);
  }

  get audioTrams() {
    return this.trams?.audioSources;
  }

  updateTrains(simSeconds: number): void {
    this.trains?.update(simSeconds);
  }

  dispose(): void {
    this.trains?.dispose(); this.trains = undefined;
    this.trams?.dispose(); this.trams = undefined;
    this.group.removeFromParent();
    for (const child of this.group.children) (child as THREE.Mesh).geometry.dispose();
    this.materials.forEach(m => m.dispose()); this.textures.forEach(t => t.dispose()); this.group.clear();
  }
}

function parkLawn(width: number, depth: number): THREE.BufferGeometry {
  const halfX = (width - 1) / 2, halfZ = (depth - 1) / 2;
  const walks = [
    { x0: -1.6, x1: 1.6, z0: -halfZ, z1: halfZ },
    { x0: -halfX, x1: halfX, z0: -1.6, z1: 1.6 },
  ];
  for (const side of [-1, 1]) {
    walks.push({ x0: side * width * 0.33 - 1, x1: side * width * 0.33 + 1, z0: -depth * 0.33, z1: depth * 0.33 });
    walks.push({ x0: -width * 0.33, x1: width * 0.33, z0: side * depth * 0.33 - 1, z1: side * depth * 0.33 + 1 });
  }
  const xs = [...new Set([-halfX, halfX, ...walks.flatMap(p => [p.x0, p.x1])])].sort((a, b) => a - b);
  const zs = [...new Set([-halfZ, halfZ, ...walks.flatMap(p => [p.z0, p.z1])])].sort((a, b) => a - b);
  const patches: THREE.BufferGeometry[] = [];
  for (let x = 1; x < xs.length; x++) for (let z = 1; z < zs.length; z++) {
    const cx = (xs[x - 1] + xs[x]) / 2, cz = (zs[z - 1] + zs[z]) / 2;
    if (walks.some(p => cx > p.x0 && cx < p.x1 && cz > p.z0 && cz < p.z1)) continue;
    patches.push(new THREE.PlaneGeometry(xs[x] - xs[x - 1], zs[z] - zs[z - 1])
      .rotateX(-Math.PI / 2).translate(cx, 0, cz));
  }
  const lawn = mergeGeometries(patches)!;
  patches.forEach(p => p.dispose());
  return lawn;
}
