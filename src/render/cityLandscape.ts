import { elevatedRailEnd } from '../sim/cityLayout';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { activeBlocks, blockRect, cityBlockAt, cityStreetInset, hasFootway } from '../sim/cityLayout';
import { CELL, STREET_WIDTH } from '../sim/constants';
import { BUILDING_BY_ID } from '../sim/data/buildings';
import { BLOCK_MODULE_BY_ID, modulePoint, moduleRect } from '../sim/blockModules';
import { cityTramLines } from '../sim/trams';
import type { Block, WorldState } from '../sim/types';
import { cityZones } from '../sim/zones';
import {
  hasAvenueCompression,
  projectedAvenueCenter,
  projectedCitySize,
  projectPoint,
  projectRect,
  projectX,
  projectY,
} from './avenueProjection';
import { ElevatedTrains } from './elevatedTrains';
import { PondWaterMaterial } from './pondWater';
import { lotFacing, profileForLot } from './profile';
import { riverBank, riverCrossing } from './riverBanks';
import { TREE_KINDS, type TreePlacement } from './sculptTrees';
import { StreetTrams } from './streetTrams';
import type { TaggedViews } from './taggedView';
import { makeHeadlessCanvas } from './textures';
import { KERB_H, r01 } from './util';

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
  private boulevardGlassMat?: THREE.MeshStandardMaterial;
  private boulevardGlowMat?: THREE.MeshBasicMaterial;
  private boulevardGlowMesh?: THREE.Mesh;
  private boulevardPoolMat?: THREE.MeshBasicMaterial;
  private boulevardPoolMesh?: THREE.Mesh;
  private water?: PondWaterMaterial;
  private river?: PondWaterMaterial;
  private trains?: ElevatedTrains;
  private trams?: StreetTrams;

  constructor(w: WorldState, detailedTrees = false) {
    this.group.name = 'parks-civic-grounds-and-tramways';
    if (!w.cityLayout) return;
    // 0: park lawn, 1: gravel walk, 2: pond water, 9: Belgian cobble/alley brick,
    // 12: river, 13: elevated/trolley iron, 14: dressed civic plaza stone, 18: dark coal-cinder yard,
    // 19: churchyard emerald lawn, 20: subtle dark soot-grey (#2b2a28) Belgian-block granite tramway setts,
    // 21: warm frosted milk-glass boulevard streetlamp globes.
    const materials = [
      0x7f9067, 0xb9b29b, 0x416b69, 0x414c43, 0x695847, 0x394b35, 0x526347, 0x484b49, 0x242625,
      0x7c746b, 0x75695b, 0xaaa18d, 0x416b69, 0x2c302d, 0xb8b2a2, 0x594536, 0x77736a, 0x343b3b, 0x42403d,
      0x3e5c3e, 0x565450, 0xd8ceb4,
    ].map((color, i) =>
      i === 2
        ? new PondWaterMaterial()
        : i === 12
          ? new PondWaterMaterial(true)
          : new THREE.MeshStandardMaterial({
              color,
              roughness: i === 21 ? 0.32 : i === 13 || i === 17 ? 0.7 : i === 7 ? 0.55 : i === 20 ? 0.94 : i === 9 ? 0.88 : 0.93,
              metalness: i === 21 ? 0.04 : i === 7 ? 0.45 : i === 13 || i === 17 ? 0.3 : 0,
              ...(i === 21 ? { emissive: new THREE.Color(0xffcf86), emissiveIntensity: 0 } : {}),
            }),
    );
    this.materials = materials;
    this.boulevardGlassMat = materials[21] as THREE.MeshStandardMaterial;
    this.water = materials[2] as PondWaterMaterial;
    this.river = materials[12] as PondWaterMaterial;
    const batches = materials.map(() => [] as THREE.BufferGeometry[]);
    const boulevardGlowBatches: THREE.BufferGeometry[] = [];
    const boulevardPoolBatches: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, kind: number, x: number, y: number, z: number, angle = 0) => {
      if (g.index) { const source = g; g = source.toNonIndexed(); source.dispose(); }
      g.rotateY(angle); g.translate(x, y, z); batches[kind].push(g);
    };
    const addBoulevardGlow = (g: THREE.BufferGeometry, x: number, y: number, z: number) => {
      if (g.index) { const source = g; g = source.toNonIndexed(); source.dispose(); }
      g.translate(x, y, z); boulevardGlowBatches.push(g);
    };
    const addBoulevardPool = (x: number, y: number, z: number, pw: number, pd: number) => {
      const g = new THREE.PlaneGeometry(pw, pd).rotateX(-Math.PI / 2);
      const nonIdx = g.index ? g.toNonIndexed() : g;
      if (g.index) g.dispose();
      nonIdx.translate(x, y, z);
      boulevardPoolBatches.push(nonIdx);
    };
    const strut = (
      kind: number,
      ax: number,
      ay: number,
      az: number,
      bx: number,
      by: number,
      bz: number,
      thickness: number,
    ) => {
      const dx = bx - ax, dy = by - ay, dz = bz - az;
      const len = Math.hypot(dx, dy, dz);
      if (len < 0.001) return;
      const horiz = Math.hypot(dx, dz);
      const g = new THREE.BoxGeometry(thickness, thickness, len);
      const nonIdx = g.index ? g.toNonIndexed() : g;
      if (g.index) g.dispose();
      nonIdx.rotateX(-Math.atan2(dy, horiz));
      nonIdx.rotateY(Math.atan2(dx, dz));
      nonIdx.translate((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
      batches[kind].push(nonIdx);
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

    // 20: Subtle dark soot-grey (#2b2a28) weathered Belgian-block granite trackbed (barely distinct from #222325 asphalt)
    const graniteSettMap = createSurfaceTexture(128, (ctx) => {
      ctx.fillStyle = '#474542';
      ctx.fillRect(0, 0, 128, 128);
      const sw = 16, sh = 8;
      for (let y = 0, row = 0; y < 128; y += sh, row++) {
        const off = (row % 2) * (sw / 2);
        for (let x = -sw; x < 128 + sw; x += sw) {
          const v = Math.floor(74 + r01(row * 29 + x, 1720) * 18);
          const warm = Math.floor(r01(row * 13 + x, 1721) * 4);
          ctx.fillStyle = `rgb(${v + warm},${v + 1},${v - 1})`;
          ctx.fillRect(x + off + 1, y + 1, sw - 2, sh - 2);
        }
      }
    });
    materials[20].map = graniteSettMap;
    this.textures.push(graniteSettMap);

    const zones = cityZones(w);
    const compressed = hasAvenueCompression(w);
    const { width: projCityW, height: projCityH } = projectedCitySize(w);

    // Unmoduled urban industrial, riverfront, harbor, commercial & downtown blocks receive gritty Belgian cobbles or coal-cinders,
    // plus period 1930s cargo crates, banded oak barrels, and rusted oil drums in open industrial/riverfront freight yards.
    const barrelGeo = new THREE.CylinderGeometry(0.34, 0.36, 0.96, 10);
    const barrelHoopGeo = new THREE.CylinderGeometry(0.37, 0.37, 0.08, 10);
    const oilDrumGeo = new THREE.CylinderGeometry(0.31, 0.31, 0.92, 10);
    for (const b of activeBlocks(w)) {
      if (b.layout?.module || ['water', 'avenue', 'park', 'civic', 'plaza'].includes(b.layout?.use ?? 'urban')) continue;
      const isRiverInd = zones.riverfrontBlocks.has(b.id);
      const isInd = isRiverInd || zones.industrialBeltBlocks.has(b.id) || b.district === 'industrial';
      const isHarborOrDense = zones.harborBlocks.has(b.id) || b.district === 'commercial' || b.district === 'downtown';
      if (!isInd && !isHarborOrDense) continue;
      const r = blockRect(b);
      const vc = projectPoint(w, { x: r.x + r.w / 2, y: r.y + r.h / 2 });
      const g = new THREE.PlaneGeometry(r.w - 0.8, r.h - 0.8).rotateX(-Math.PI / 2);
      const pos = g.getAttribute('position'), uv = g.getAttribute('uv');
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, (pos.getX(i) + vc.x) / 2.5, (pos.getZ(i) + vc.y) / 2.5);
      }
      const useCobbleApron = zones.harborBlocks.has(b.id) || (isRiverInd && (b.id & 1) === 0) || (!isInd && isHarborOrDense);
      const yardGround = KERB_H + 0.016;
      add(g, useCobbleApron ? 9 : 18, vc.x, yardGround, vc.y);

      if (isInd) {
        // Dress open emptyLand freight-yard parcels (and quayside setbacks) with stacked wooden crates, oak barrels & oil drums.
        const vr = projectRect(w, r);
        const minSafeX = vr.x + 1.8, maxSafeX = vr.x + vr.w - 1.8;
        const minSafeZ = vr.y + 1.8, maxSafeZ = vr.y + vr.h - 1.8;
        for (const lotId of b.lotIds) {
          const lot = w.lots[lotId];
          if (!lot?.bounds) continue;
          const bld = w.buildings[lot.buildingId];
          if (!bld || bld.cls !== 'empty' || bld.state === 'destroyed') continue;
          // Keep centre lot clearer (only peripheral cluster) so back-yard sightlines stay tidy
          if (lot.index === 4 && r01(b.id, lot.id + 301) > 0.45) continue;
          const lb = projectRect(w, lot.bounds);
          const cx0 = Math.max(minSafeX, lb.x + 1.4);
          const cx1 = Math.min(maxSafeX, lb.x + lb.w - 1.4);
          const cz0 = Math.max(minSafeZ, lb.y + 1.4);
          const cz1 = Math.min(maxSafeZ, lb.y + lb.h - 1.4);
          if (cx1 - cx0 < 2.2 || cz1 - cz0 < 2.2) continue;

          const px = cx0 + (cx1 - cx0) * (0.28 + r01(lot.id, 311) * 0.44);
          const pz = cz0 + (cz1 - cz0) * (0.28 + r01(lot.id, 312) * 0.44);
          const yaw = (r01(lot.id, 313) - 0.5) * 0.45;
          const kindRoll = r01(lot.id, 314);
          if (kindRoll < 0.45) {
            // Stacked wooden shipping crates with slat battens
            box(15, px, yardGround + 0.52, pz, 1.85, 1.04, 1.35, yaw);
            box(10, px, yardGround + 1.06, pz, 1.92, 0.07, 1.42, yaw);
            box(4, px + 1.25, yardGround + 0.44, pz - 0.35, 1.30, 0.88, 1.15, yaw + 0.18);
            if (r01(lot.id, 315) < 0.65) {
              box(10, px - 0.18, yardGround + 1.46, pz + 0.06, 1.22, 0.76, 0.98, yaw - 0.12);
            }
          } else if (kindRoll < 0.76) {
            // Cluster of iron-hooped oak barrels + small crate
            for (const [ j, [ox, oz] ] of [[0, 0], [0.76, 0.14], [0.36, 0.72]].entries()) {
              add(barrelGeo.clone(), 4, px + ox - 0.35, yardGround + 0.48, pz + oz - 0.3, yaw + j * 0.3);
              add(barrelHoopGeo.clone(), 3, px + ox - 0.35, yardGround + 0.72, pz + oz - 0.3);
              add(barrelHoopGeo.clone(), 3, px + ox - 0.35, yardGround + 0.24, pz + oz - 0.3);
            }
            box(15, px - 1.1, yardGround + 0.42, pz + 0.2, 1.25, 0.84, 1.05, yaw);
          } else {
            // Rusted steel oil drums + heavy crate
            for (const [ j, [ox, oz] ] of [[0, 0], [0.70, -0.10], [0.32, 0.64], [1.02, 0.54]].entries()) {
              add(oilDrumGeo.clone(), j % 2 === 0 ? 17 : 7, px + ox - 0.45, yardGround + 0.46, pz + oz - 0.25);
            }
          }
        }
      }
    }
    barrelGeo.dispose();
    barrelHoopGeo.dispose();
    oilDrumGeo.dispose();

    for (const b of activeBlocks(w)) {
      const placement = b.layout?.module, module = placement && BLOCK_MODULE_BY_ID[placement.id];
      if (!placement || !module) continue;
      const simOrigin = blockRect(b);
      const vOrigin = projectPoint(w, { x: simOrigin.x, y: simOrigin.y });
      const ground = KERB_H + 0.018;
      for (const [i, patch] of module.grounds.entries()) {
        const r = moduleRect(module, placement.turn, patch), x = vOrigin.x + r.x, z = vOrigin.y + r.y;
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
        line(10, vOrigin.x + a.x, vOrigin.y + a.y, vOrigin.x + e.x, vOrigin.y + e.y, ground + 0.32, 0.18, 0.64);
        line(11, vOrigin.x + a.x, vOrigin.y + a.y, vOrigin.x + e.x, vOrigin.y + e.y, ground + 0.66, 0.24, 0.08);
      }
      for (const [i, tree] of module.trees.entries()) {
        const p = modulePoint(module, placement.turn, tree.x, tree.y), x = vOrigin.x + p.x, z = vOrigin.y + p.y;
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
            box(15, vOrigin.x + p.x, ground + 0.55, vOrigin.y + p.y, 2.2, 1.1 + (i & 1) * 0.35, 1.6,
              placement.turn * Math.PI / 2);
            box(10, vOrigin.x + p.x, ground + 1.2, vOrigin.y + p.y, 2.3, 0.09, 1.7,
              placement.turn * Math.PI / 2);
          } else {
            const tank = new THREE.CylinderGeometry(0.75, 0.78, 2.2 + i * 0.35, 12);
            add(tank, i === 2 ? 17 : 7, vOrigin.x + p.x, ground + 1.1 + i * 0.175, vOrigin.y + p.y);
          }
        }
      }
    }

    const addSettPlane = (px: number, pz: number, pw: number, pd: number, yLevel = 0.004, angle = 0, uvScale = 2.0) => {
      if (pw <= 0.1 || pd <= 0.1) return;
      const g = new THREE.PlaneGeometry(pw, pd).rotateX(-Math.PI / 2);
      const pos = g.getAttribute('position'), uv = g.getAttribute('uv');
      const ca = Math.cos(angle), sa = Math.sin(angle);
      for (let i = 0; i < uv.count; i++) {
        const lx = pos.getX(i), lz = pos.getZ(i);
        const wx = px + lx * ca + lz * sa;
        const wz = pz - lx * sa + lz * ca;
        uv.setXY(i, wx / uvScale, wz / uvScale);
      }
      add(g, 20, px, yLevel, pz, angle);
    };

    // 1930s Chicago / New York combination trolley & twin-pendant boulevard mast-arm streetlamp standard
    const addBoulevardLampPole = (
      px: number,
      pz: number,
      roadDirX: number,
      roadDirZ: number,
      hasSidewalkArm = true,
    ) => {
      // Stepped cast-iron plinth, tapered 5.8m shaft, bracket collars, and acorn finial
      add(new THREE.CylinderGeometry(0.155, 0.205, 0.24, 8), 13, px, KERB_H + 0.12, pz);
      add(new THREE.CylinderGeometry(0.118, 0.155, 0.34, 8), 13, px, KERB_H + 0.41, pz);
      add(new THREE.CylinderGeometry(0.062, 0.108, 5.46, 8), 13, px, KERB_H + 3.28, pz);
      add(new THREE.CylinderGeometry(0.105, 0.105, 0.12, 8), 13, px, KERB_H + 4.72, pz);
      add(new THREE.CylinderGeometry(0.116, 0.116, 0.14, 8), 13, px, KERB_H + 5.48, pz);
      add(new THREE.SphereGeometry(0.068, 8, 6), 13, px, KERB_H + 6.02, pz);
      add(new THREE.CylinderGeometry(0.022, 0.072, 0.34, 8), 13, px, KERB_H + 6.18, pz);

      // Primary overhanging street-side mast arm (+1.06m over the avenue kerb/roadway) + diagonal scroll brace
      const armReach = 1.12;
      const lampReach = 1.05;
      const sx = px + roadDirX * lampReach;
      const sz = pz + roadDirZ * lampReach;
      line(13, px, pz, px + roadDirX * armReach, pz + roadDirZ * armReach, KERB_H + 5.48, 0.065, 0.065);
      strut(
        13,
        px + roadDirX * 0.08,
        KERB_H + 4.74,
        pz + roadDirZ * 0.08,
        px + roadDirX * 0.78,
        KERB_H + 5.45,
        pz + roadDirZ * 0.78,
        0.048,
      );
      add(new THREE.CylinderGeometry(0.032, 0.032, 0.16, 6), 13, sx, KERB_H + 5.40, sz);
      add(new THREE.CylinderGeometry(0.08, 0.27, 0.16, 10), 13, sx, KERB_H + 5.26, sz);
      const streetGlobe = new THREE.SphereGeometry(0.20, 12, 10);
      streetGlobe.scale(1, 1.24, 1);
      add(streetGlobe, 21, sx, KERB_H + 5.02, sz);
      const streetGlow = new THREE.SphereGeometry(0.225, 12, 10);
      streetGlow.scale(1, 1.24, 1);
      addBoulevardGlow(streetGlow, sx, KERB_H + 5.02, sz);

      // Flush warm golden night light pool on the avenue asphalt beneath the overhanging streetlamp
      const acrossRoad = Math.abs(roadDirX) > 0.5;
      addBoulevardPool(
        px + roadDirX * 2.95,
        0.007,
        pz + roadDirZ * 2.95,
        acrossRoad ? 4.3 : 5.4,
        acrossRoad ? 5.4 : 4.3,
      );

      // Companion sidewalk-side luminaire bracket (-0.66m over the avenue pavement)
      if (hasSidewalkArm) {
        const walkArm = 0.72;
        const walkLamp = 0.66;
        const wx = px - roadDirX * walkLamp;
        const wz = pz - roadDirZ * walkLamp;
        line(13, px, pz, px - roadDirX * walkArm, pz - roadDirZ * walkArm, KERB_H + 5.22, 0.058, 0.058);
        strut(
          13,
          px - roadDirX * 0.07,
          KERB_H + 4.70,
          pz - roadDirZ * 0.07,
          px - roadDirX * 0.50,
          KERB_H + 5.19,
          pz - roadDirZ * 0.50,
          0.044,
        );
        add(new THREE.CylinderGeometry(0.028, 0.028, 0.14, 6), 13, wx, KERB_H + 5.15, wz);
        add(new THREE.CylinderGeometry(0.07, 0.23, 0.14, 10), 13, wx, KERB_H + 5.03, wz);
        const walkGlobe = new THREE.SphereGeometry(0.175, 12, 10);
        walkGlobe.scale(1, 1.22, 1);
        add(walkGlobe, 21, wx, KERB_H + 4.82, wz);
        const walkGlow = new THREE.SphereGeometry(0.198, 12, 10);
        walkGlow.scale(1, 1.22, 1);
        addBoulevardGlow(walkGlow, wx, KERB_H + 4.82, wz);

        addBoulevardPool(
          px - roadDirX * 1.65,
          KERB_H + 0.006,
          pz - roadDirZ * 1.65,
          acrossRoad ? 3.0 : 4.4,
          acrossRoad ? 4.4 : 3.0,
        );
      }
    };

    const riverRects: { x: number; y: number; w: number; h: number }[] = [];
    for (const b of activeBlocks(w)) {
      if (!b.layout || b.layout.use === 'urban') continue;
      const simR = blockRect(b);
      const r = projectRect(w, simR);
      const vc = projectPoint(w, b.center);
      const cx = vc.x, cz = vc.y, ground = KERB_H + 0.02;
      const park = b.layout.use === 'park';
      const yard = b.layout.landmark === 'railroad' || b.layout.landmark === 'docks';
      const civic = b.layout.use === 'civic' && !yard;
      const crossing = riverCrossing(b);
      const avenue = b.layout.use === 'avenue' && !crossing;
      const water = b.layout.use === 'water' || crossing;
      const plaza = b.layout.use === 'plaza';
      const open = avenue || water;

      if (avenue) {
        // Clean, dark 1930s street-running streetcar thoroughfare:
        // ZERO white/ochre safety-zone outlines, ZERO crosswalk wireframe boxes, ZERO raised medians.
        // Only a subtle dark soot-grey (#2b2a28) Belgian-block trackbed strip (~6.4m wide, y = 0.004)
        // and outer-kerb cast-iron trolley poles on neighboring building sidewalks.
        const axes = avenueAxes(b), single = axes.length === 1;
        const content = b.original?.content;
        const railX = content === 41 && w.cityLayout?.original?.railColumn != null
          ? projectX(w, (w.cityLayout.original.railColumn + 0.5) * CELL) : null;
        const trackBedW = 6.4;
        const cellProj = projectRect(w, { x: b.gx * CELL, y: b.gy * CELL, w: CELL, h: CELL });
        const aveCenterX = projectedAvenueCenter(w, 'x', b.gx);
        const aveCenterZ = projectedAvenueCenter(w, 'y', b.gy);

        if (!single) {
          const sq = 6.8;
          addSettPlane(aveCenterX, aveCenterZ, sq, sq, 0.0044);
          const westLen = Math.max(0, (aveCenterX - sq / 2) - cellProj.x);
          const eastLen = Math.max(0, (cellProj.x + cellProj.w) - (aveCenterX + sq / 2));
          const northLen = Math.max(0, (aveCenterZ - sq / 2) - cellProj.y);
          const southLen = Math.max(0, (cellProj.y + cellProj.h) - (aveCenterZ + sq / 2));
          if (westLen > 0.1) addSettPlane(cellProj.x + westLen / 2, aveCenterZ, westLen, trackBedW, 0.004);
          if (eastLen > 0.1) addSettPlane(aveCenterX + sq / 2 + eastLen / 2, aveCenterZ, eastLen, trackBedW, 0.004);
          if (northLen > 0.1) addSettPlane(aveCenterX, cellProj.y + northLen / 2, trackBedW, northLen, 0.004);
          if (southLen > 0.1) addSettPlane(aveCenterX, aveCenterZ + sq / 2 + southLen / 2, trackBedW, southLen, 0.004);
        } else {
          const alongX = axes[0] === 'x';
          if (alongX) {
            addSettPlane(cellProj.x + cellProj.w / 2, aveCenterZ, cellProj.w, trackBedW, 0.004);
          } else {
            addSettPlane(aveCenterX, cellProj.y + cellProj.h / 2, trackBedW, cellProj.h, 0.004);
          }

          const hasFootwayAt = (gx: number, gy: number) => {
            const nb = cityBlockAt(w, gx, gy);
            return !!nb && hasFootway(nb);
          };
          // 1930s cast-iron boulevard mast-arm streetlamp & trolley standards strictly on outer building sidewalks (behind ±11.8m kerb)
          const poleDist = compressed ? 12.45 : CELL / 2 + 4.52;
          if (alongX) {
            for (const [sideSign, ngy] of [[-1, b.gy - 1], [1, b.gy + 1]] as const) {
              if (!hasFootwayAt(b.gx, ngy)) continue;
              const pz = aveCenterZ + sideSign * poleDist;
              for (const alongSign of [-1, 1] as const) {
                const px = cx + alongSign * (r.w * 0.36);
                if (railX != null && Math.abs(px - railX) < 6) continue;
                addBoulevardLampPole(px, pz, 0, -sideSign, true);
              }
            }
          } else {
            for (const [sideSign, ngx] of [[-1, b.gx - 1], [1, b.gx + 1]] as const) {
              if (!hasFootwayAt(ngx, b.gy)) continue;
              const px = aveCenterX + sideSign * poleDist;
              for (const alongSign of [-1, 1] as const) {
                addBoulevardLampPole(px, cz + alongSign * (r.h * 0.36), -sideSign, 0, true);
              }
            }
          }
        }
        continue;
      }

      if (water) {
        const { water: rawWr, waterRects, railings, quays, canalWharves, corners } = riverBank(w, b);
        const wr = projectRect(w, rawWr);
        if (crossing) {
          // Compressed 25m avenue river bridge (content === 37):
          // Keep the full avenue bridge carriageway dry so trams & 4 car lanes cross cleanly at y = 0,
          // lay the continuous dark Belgian-block tramway strip across the bridge, and frame both sides
          // with dressed stone bridge kerbs & iron parapet railings at ±11.9m!
          const cellProj = projectRect(w, { x: b.gx * CELL, y: b.gy * CELL, w: CELL, h: CELL });
          const aveCenterX = projectedAvenueCenter(w, 'x', b.gx);
          addSettPlane(aveCenterX, cellProj.y + cellProj.h / 2, 6.4, cellProj.h, 0.004);
          const bridgeHalf = compressed ? 11.9 : CELL / 2 - 3.8;
          for (const side of [-1, 1] as const) {
            const px = aveCenterX + side * bridgeHalf;
            const z0 = wr.y, z1 = wr.y + wr.h;
            box(16, px + side * 0.45, KERB_H * 0.55, (z0 + z1) / 2, 0.9, KERB_H * 1.1, wr.h);
            const length = Math.max(0.1, z1 - z0);
            const steps = Math.max(1, Math.round(length / 3));
            for (let s = 0; s <= steps; s++) {
              const t = s / steps;
              box(3, px, KERB_H + 0.55, z0 + (z1 - z0) * t, 0.14, 1.1, 0.14);
            }
            line(3, px, z0, px, z1, KERB_H + 1.05, 0.09, 0.09);
            line(3, px, z0, px, z1, KERB_H + 0.5, 0.08, 0.08);
            for (const alongSign of [-1, 1] as const) {
              addBoulevardLampPole(px + side * 0.32, (z0 + z1) / 2 + alongSign * (wr.h * 0.30), -side, 0, false);
            }
          }
          continue;
        }

        // Open river block: render each notched water sub-rectangle (so convex 90-degree corners never poke into street intersections)
        // and extend only the under-bridge channel band seamlessly up to any adjacent compressed avenue bridge!
        const plot = STREET_WIDTH / 2 + cityStreetInset(w);
        const bridgeY0 = b.gy * CELL + plot;
        const bridgeY1 = (b.gy + 1) * CELL - plot;
        const westBridge = compressed && riverCrossing(cityBlockAt(w, b.gx - 1, b.gy));
        const eastBridge = compressed && riverCrossing(cityBlockAt(w, b.gx + 1, b.gy));
        const westBridgeEdgeX = westBridge ? Math.min(wr.x, projectedAvenueCenter(w, 'x', b.gx - 1) + 11.9) : wr.x;
        const eastBridgeEdgeX = eastBridge ? Math.max(wr.x + wr.w, projectedAvenueCenter(w, 'x', b.gx + 1) - 11.9) : wr.x + wr.w;
        const adjWr = { x: westBridgeEdgeX, y: wr.y, w: Math.max(0.2, eastBridgeEdgeX - westBridgeEdgeX), h: wr.h };

        for (const rawSub of waterRects) {
          const pr = projectRect(w, rawSub);
          const inBridgeChannel = rawSub.y >= bridgeY0 - 0.1 && rawSub.y + rawSub.h <= bridgeY1 + 0.1;
          let sx0 = pr.x;
          let sx1 = pr.x + pr.w;
          if (westBridge && inBridgeChannel && Math.abs(rawSub.x - rawWr.x) < 0.5) sx0 = Math.min(sx0, westBridgeEdgeX);
          if (eastBridge && inBridgeChannel && Math.abs(rawSub.x + rawSub.w - (rawWr.x + rawWr.w)) < 0.5) sx1 = Math.max(sx1, eastBridgeEdgeX);
          const adjSub = { x: sx0, y: pr.y, w: Math.max(0.2, sx1 - sx0), h: pr.h };
          const sheet = new THREE.PlaneGeometry(adjSub.w, adjSub.h).rotateX(-Math.PI / 2);
          add(sheet, 12, adjSub.x + adjSub.w / 2, 0.03, adjSub.y + adjSub.h / 2);
          riverRects.push(adjSub);
        }

        for (const rl of railings) {
          // Skip vertical cross-parapets facing an adjacent bridge channel (the bridge itself owns the ±11.9m parapets)
          const isVertical = Math.abs(rl.x1 - rl.x0) < 0.05;
          const inBridgeSpanY = Math.min(rl.y0, rl.y1) >= bridgeY0 - 0.1 && Math.max(rl.y0, rl.y1) <= bridgeY1 + 0.1;
          if (isVertical && inBridgeSpanY && westBridge && Math.abs(rl.x0 - rawWr.x) < 0.5) continue;
          if (isVertical && inBridgeSpanY && eastBridge && Math.abs(rl.x0 - (rawWr.x + rawWr.w)) < 0.5) continue;
          const p0 = projectPoint(w, { x: rl.x0, y: rl.y0 });
          const p1 = projectPoint(w, { x: rl.x1, y: rl.y1 });
          if (!isVertical) {
            const minSimX = Math.min(rl.x0, rl.x1);
            const maxSimX = Math.max(rl.x0, rl.x1);
            if (westBridge && (Math.abs(minSimX - rawWr.x) < 0.5 || Math.abs(minSimX - b.gx * CELL) < 0.5)) {
              if (p0.x <= p1.x) p0.x = westBridgeEdgeX; else p1.x = westBridgeEdgeX;
            }
            if (eastBridge && (Math.abs(maxSimX - (rawWr.x + rawWr.w)) < 0.5 || Math.abs(maxSimX - (b.gx + 1) * CELL) < 0.5)) {
              if (p1.x >= p0.x) p1.x = eastBridgeEdgeX; else p0.x = eastBridgeEdgeX;
            }
          }
          const length = Math.hypot(p1.x - p0.x, p1.y - p0.y);
          const steps = Math.max(1, Math.round(length / 3));
          for (let s = 0; s <= steps; s++) {
            const t = s / steps;
            box(3, p0.x + (p1.x - p0.x) * t, KERB_H + 0.55, p0.y + (p1.y - p0.y) * t, 0.12, 1.1, 0.12);
          }
          line(3, p0.x, p0.y, p1.x, p1.y, KERB_H + 1.05, 0.08, 0.08);
          line(3, p0.x, p0.y, p1.x, p1.y, KERB_H + 0.5, 0.07, 0.07);
        }
        for (const wharf of quays) {
          const q = projectRect(w, wharf.quay);
          if (wharf.edge === 'N' || wharf.edge === 'S') {
            if (westBridge && Math.abs(wharf.quay.x - rawWr.x) < 0.5) {
              const right = q.x + q.w;
              q.x = adjWr.x;
              q.w = Math.max(0.2, right - adjWr.x);
            }
            if (eastBridge && Math.abs(wharf.quay.x + wharf.quay.w - (rawWr.x + rawWr.w)) < 0.5) {
              q.w = Math.max(0.2, adjWr.x + adjWr.w - q.x);
            }
          }
          box(16, q.x + q.w / 2, KERB_H * 0.58, q.y + q.h / 2, q.w, KERB_H * 1.16, q.h);
          for (const rawPier of wharf.piers) {
            const pier = projectRect(w, rawPier);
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
        // Continuous working canal bulkheads, timber fender pilings, mooring bollards & barge tie-up aprons along the industrial river belt
        for (const cw of canalWharves) {
          const bh = projectRect(w, cw.bulkhead);
          const ap = projectRect(w, cw.apron);
          const edge = cw.edge;
          const horizontal = edge === 'N' || edge === 'S';
          if (horizontal) {
            if (westBridge && Math.abs(cw.bulkhead.x - rawWr.x) < 0.5) {
              const right = bh.x + bh.w;
              bh.x = adjWr.x;
              bh.w = Math.max(0.2, right - adjWr.x);
            }
            if (eastBridge && Math.abs(cw.bulkhead.x + cw.bulkhead.w - (rawWr.x + rawWr.w)) < 0.5) {
              bh.w = Math.max(0.2, adjWr.x + adjWr.w - bh.x);
            }
          }
          // Heavy dressed-stone canal bulkhead wall + granite coping cap
          box(16, bh.x + bh.w / 2, KERB_H * 0.54, bh.y + bh.h / 2, bh.w, KERB_H * 1.18, bh.h);
          box(11, bh.x + bh.w / 2, KERB_H * 1.14, bh.y + bh.h / 2, bh.w, 0.08, bh.h);

          // Flush creosote-timber freight-barge tie-up apron
          if (ap.w > 1.2 && ap.h > 1.2) {
            box(15, ap.x + ap.w / 2, 0.14, ap.y + ap.h / 2, ap.w, 0.24, ap.h);
          }

          // Water-face line for timber rubbing strake, vertical fender pilings & cast-iron mooring bollards
          const waterLineZ = edge === 'N' ? bh.y + bh.h : edge === 'S' ? bh.y : bh.y + bh.h / 2;
          const waterLineX = edge === 'W' ? bh.x + bh.w : edge === 'E' ? bh.x : bh.x + bh.w / 2;
          const intoWaterX = edge === 'W' ? 1 : edge === 'E' ? -1 : 0;
          const intoWaterZ = edge === 'N' ? 1 : edge === 'S' ? -1 : 0;
          const span = horizontal ? bh.w : bh.h;

          // Heavy horizontal creosote rubbing strake beam along the full canal face (zero end gap across block seams)
          if (horizontal) {
            box(15, bh.x + bh.w / 2, 0.16, waterLineZ + intoWaterZ * 0.14, Math.max(0.4, bh.w), 0.22, 0.24);
          } else {
            box(15, waterLineX + intoWaterX * 0.14, 0.16, bh.y + bh.h / 2, 0.24, 0.22, Math.max(0.4, bh.h));
          }

          // Driven creosote-timber fender pilings every ~3.8m
          for (let along = 1.6; along < span - 1.2; along += 3.8) {
            const px = horizontal ? bh.x + along : waterLineX + intoWaterX * 0.22;
            const pz = horizontal ? waterLineZ + intoWaterZ * 0.22 : bh.y + along;
            box(15, px, 0.14, pz, 0.26, 1.22, 0.26);
          }

          // Cast-iron mooring bollards every ~7.4m along the stone bulkhead cap
          for (let along = 3.2; along < span - 2.4; along += 7.4) {
            const bx = horizontal ? bh.x + along : waterLineX - intoWaterX * 0.55;
            const bz = horizontal ? waterLineZ - intoWaterZ * 0.55 : bh.y + along;
            box(13, bx, KERB_H + 0.10, bz, 0.52, 0.12, 0.52);
            add(new THREE.CylinderGeometry(0.15, 0.19, 0.44, 8), 13, bx, KERB_H + 0.34, bz);
            add(new THREE.CylinderGeometry(0.22, 0.17, 0.10, 8), 13, bx, KERB_H + 0.58, bz);
          }

          // Occasional quayside stacked freight crates / barrels on the bulkhead apron (clear of streets)
          if (span >= 14 && r01(b.id, edge.charCodeAt(0) + 401) < 0.62) {
            const off = span * (0.28 + r01(b.id, edge.charCodeAt(0) + 402) * 0.44);
            const qx = horizontal ? bh.x + off : waterLineX - intoWaterX * 1.05;
            const qz = horizontal ? waterLineZ - intoWaterZ * 1.05 : bh.y + off;
            box(15, qx, KERB_H + 0.44, qz, 1.35, 0.80, 0.96, 0.08);
            box(10, qx, KERB_H + 0.86, qz, 1.40, 0.06, 1.02, 0.08);
          }
        }
        // Seamless 90-degree convex corner embankments matching adjacent harbor quays or industrial canal wharves
        const addMooringBollard = (bx: number, bz: number) => {
          box(13, bx, KERB_H + 0.10, bz, 0.52, 0.12, 0.52);
          add(new THREE.CylinderGeometry(0.15, 0.19, 0.44, 8), 13, bx, KERB_H + 0.34, bz);
          add(new THREE.CylinderGeometry(0.22, 0.17, 0.10, 8), 13, bx, KERB_H + 0.58, bz);
        };
        for (const cInfo of corners) {
          if (cInfo.kind === 'railing') continue;
          const vCell = projectPoint(w, { x: cInfo.cellX, y: cInfo.cellY });
          const vApex = projectPoint(w, { x: cInfo.apexX, y: cInfo.apexY });
          if (westBridge && Math.abs(cInfo.cellX - b.gx * CELL) < 0.5) vCell.x = Math.min(vCell.x, westBridgeEdgeX);
          if (eastBridge && Math.abs(cInfo.cellX - (b.gx + 1) * CELL) < 0.5) vCell.x = Math.max(vCell.x, eastBridgeEdgeX);
          const intoWaterX = cInfo.apexX > cInfo.cellX ? 1 : -1;
          const intoWaterZ = cInfo.apexY > cInfo.cellY ? 1 : -1;

          for (const rawCb of cInfo.bulkheads) {
            const cb = projectRect(w, rawCb);
            if (westBridge && Math.abs(rawCb.x - b.gx * CELL) < 0.5) {
              const right = cb.x + cb.w;
              cb.x = Math.min(cb.x, westBridgeEdgeX);
              cb.w = Math.max(0.2, right - cb.x);
            }
            if (eastBridge && Math.abs(rawCb.x + rawCb.w - (b.gx + 1) * CELL) < 0.5) {
              cb.w = Math.max(0.2, Math.max(cb.x + cb.w, eastBridgeEdgeX) - cb.x);
            }
            if (cInfo.kind === 'harbor') {
              box(16, cb.x + cb.w / 2, KERB_H * 0.58, cb.y + cb.h / 2, cb.w, KERB_H * 1.16, cb.h);
            } else {
              box(16, cb.x + cb.w / 2, KERB_H * 0.54, cb.y + cb.h / 2, cb.w, KERB_H * 1.18, cb.h);
              box(11, cb.x + cb.w / 2, KERB_H * 1.14, cb.y + cb.h / 2, cb.w, 0.08, cb.h);
            }
          }

          if (cInfo.kind === 'canal') {
            // Mitered L-shaped creosote rubbing strake beams wrapping around both water faces of the 90-degree bend
            const hx0 = Math.min(vCell.x, vApex.x + (intoWaterX > 0 ? 0.26 : 0));
            const hx1 = Math.max(vCell.x, vApex.x + (intoWaterX > 0 ? 0.26 : -0.26));
            const hMin = Math.min(vCell.x, vApex.x), hMax = Math.max(vCell.x, vApex.x);
            const hStart = intoWaterX < 0 ? hMin - 0.26 : hMin;
            const hEnd = intoWaterX > 0 ? hMax + 0.26 : hMax;
            void hx0; void hx1;
            box(15, (hStart + hEnd) / 2, 0.16, vApex.y + intoWaterZ * 0.14, Math.max(0.4, hEnd - hStart), 0.22, 0.24);

            const zMin = Math.min(vCell.y, vApex.y), zMax = Math.max(vCell.y, vApex.y);
            const zStart = intoWaterZ < 0 ? zMin - 0.26 : zMin;
            const zEnd = intoWaterZ > 0 ? zMax + 0.26 : zMax;
            box(15, vApex.x + intoWaterX * 0.14, 0.16, (zStart + zEnd) / 2, 0.24, 0.22, Math.max(0.4, zEnd - zStart));

            // Corner apex & intermediate creosote fender pilings
            box(15, vApex.x + intoWaterX * 0.22, 0.14, vApex.y + intoWaterZ * 0.22, 0.28, 1.24, 0.28);
            for (const frac of [0.35, 0.70]) {
              box(15, vCell.x + (vApex.x - vCell.x) * frac, 0.14, vApex.y + intoWaterZ * 0.22, 0.26, 1.22, 0.26);
              box(15, vApex.x + intoWaterX * 0.22, 0.14, vCell.y + (vApex.y - vCell.y) * frac, 0.26, 1.22, 0.26);
            }

            // Corner & mid-arm cast-iron mooring bollards on the tan granite coping
            addMooringBollard(vApex.x - intoWaterX * 0.62, vApex.y - intoWaterZ * 0.62);
            addMooringBollard((vCell.x + vApex.x) * 0.5 - intoWaterX * 0.15, vApex.y - intoWaterZ * 0.55);
            addMooringBollard(vApex.x - intoWaterX * 0.55, (vCell.y + vApex.y) * 0.5 - intoWaterZ * 0.15);
          } else {
            addMooringBollard(vApex.x - intoWaterX * 0.78, vApex.y - intoWaterZ * 0.78);
          }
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
        const vLotCenter = projectPoint(w, lot.center);
        const vLotBounds = lot.bounds ? projectRect(w, lot.bounds) : null;
        if (vLotBounds) {
          occupiedBoxes.push({
            x0: vLotBounds.x - 2.8,
            z0: vLotBounds.y - 2.8,
            x1: vLotBounds.x + vLotBounds.w + 2.8,
            z1: vLotBounds.y + vLotBounds.h + 2.8,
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
            x0: vLotCenter.x - hx,
            z0: vLotCenter.y - hz,
            x1: vLotCenter.x + hx,
            z1: vLotCenter.y + hz,
          });
          if (!park && !yard && bld.typeId === 'church' && !churchSite) {
            churchSite = {
              id: bld.id,
              centerX: vLotCenter.x,
              centerZ: vLotCenter.y,
              facing,
              env: {
                x0: Math.min(vLotBounds ? vLotBounds.x : Infinity, vLotCenter.x - rawHalfX),
                z0: Math.min(vLotBounds ? vLotBounds.y : Infinity, vLotCenter.y - rawHalfZ),
                x1: Math.max(vLotBounds ? vLotBounds.x + vLotBounds.w : -Infinity, vLotCenter.x + rawHalfX),
                z1: Math.max(vLotBounds ? vLotBounds.y + vLotBounds.h : -Infinity, vLotCenter.y + rawHalfZ),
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
        const lot = w.lots[b.lotIds[0]], bounds = lot?.bounds ? projectRect(w, lot.bounds) : null;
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

    // Elevated railway (projected across compressed E-W avenues cleanly with 1:1 rigid girder width)
    const rail = w.cityLayout?.original;
    if (rail?.railColumn != null) {
      const cx = projectX(w, (rail.railColumn + 0.5) * CELL), deckY = 9, length = projectY(w, elevatedRailEnd(w));
      box(13, cx, deckY, length / 2, 5.6, 0.8, length);
      for (const side of [-1, 1]) {
        line(13, cx + side * 2.75, 0, cx + side * 2.75, length, deckY + 0.9, 0.18, 1);
        line(13, cx + side * 2.8, 0, cx + side * 2.8, length, deckY + 1.42, 0.3, 0.1);
        for (let z = 1.35; z < length; z += 2.7) box(13, cx + side * 2.86, deckY + 0.9, z, 0.08, 1.05, 0.14);
        for (const gauge of [-0.72, 0.72]) line(3, cx + side * 1.4 + gauge, 0, cx + side * 1.4 + gauge, length, deckY + 0.5, 0.1, 0.12);
      }
      const stationZ = rail.station ? projectY(w, (rail.station.y + 0.5) * CELL) : null;
      this.trains = new ElevatedTrains(cx, deckY, length, stationZ);
      this.group.add(this.trains.group);
      for (let gy = 0; gy < w.gridH; gy++) {
        const c = w.blocks[gy * w.gridW + rail.railColumn]?.original?.content;
        if (c !== 38 && c !== 39) continue;
        for (const along of [16, 38]) {
          const z = projectY(w, gy * CELL + along);
          for (const side of [-1, 1]) box(13, cx + side * 2.4, deckY / 2, z, 0.45, deckY, 0.45);
          box(13, cx, deckY - 0.6, z, 5.4, 0.5, 0.5);
          const span = 4.8, rise = deckY * 0.5, angle = Math.atan2(rise, span);
          for (const dir of [-1, 1]) add(new THREE.BoxGeometry(Math.hypot(span, rise), 0.14, 0.12).rotateZ(dir * angle), 13, cx, deckY * 0.5, z);
        }
      }
      if (stationZ != null) {
        for (const side of [-1, 1]) {
          box(1, cx + side * 4.2, deckY + 0.35, stationZ, 2.8, 0.3, 30);
          box(3, cx + side * 4.2, deckY + 3.2, stationZ, 3.2, 0.15, 26);
          for (const along of [-11, 0, 11]) box(3, cx + side * 5.2, deckY + 1.8, stationZ + along, 0.15, 2.8, 0.15);
        }
      }
    }

    // Tram tracks — 4 dark steel grooved girder rails at projectedAvenueCenter ± 1.55m ± gaugeHalf (y = 0.015)
    const railEdges = new Set<string>();
    const gauges = [-2.2675, -0.8325, 0.8325, 2.2675];
    const rails = (ax: number, az: number, bx: number, bz: number) => {
      line(8, ax, az, bx, bz, 0.009, 0.22, 0.007);
      line(7, ax, az, bx, bz, 0.015, 0.11, 0.012);
    };
    for (const route of cityTramLines(w)) {
      const pts = route.points;
      if (w.cityLayout.original && pts.length === 2 && (pts[0].x === pts[1].x || pts[0].y === pts[1].y)) {
        const alongX = pts[0].y === pts[1].y;
        const fixed = alongX ? projectY(w, pts[0].y) : projectX(w, pts[0].x);
        const project = alongX ? projectX : projectY;
        const spanStart = project(w, alongX ? pts[0].x : pts[0].y);
        const spanEnd = project(w, alongX ? pts[1].x : pts[1].y);
        for (const offset of gauges) {
          if (alongX) rails(spanStart, fixed + offset, spanEnd, fixed + offset);
          else rails(fixed + offset, spanStart, fixed + offset, spanEnd);
        }
        continue;
      }
      const projPts = pts.map((p) => projectPoint(w, p));
      const path = new THREE.Path();
      path.moveTo(projPts[0].x, projPts[0].y);
      for (let i = 1; i < projPts.length - 1; i++) {
        const a = projPts[i - 1], b = projPts[i], c = projPts[i + 1];
        const incoming = new THREE.Vector2(b.x - a.x, b.y - a.y).normalize();
        const outgoing = new THREE.Vector2(c.x - b.x, c.y - b.y).normalize();
        path.lineTo(b.x - incoming.x * 6, b.y - incoming.y * 6);
        path.quadraticCurveTo(b.x, b.y, b.x + outgoing.x * 6, b.y + outgoing.y * 6);
      }
      path.lineTo(projPts[projPts.length - 1].x, projPts[projPts.length - 1].y);
      const samples = path.getPoints(5);
      for (const offset of gauges) {
        const rail = samples.map((p, i) => {
          const a = samples[Math.max(0, i - 1)], b = samples[Math.min(samples.length - 1, i + 1)];
          const n = new THREE.Vector2(-(b.y - a.y), b.x - a.x).normalize(); return p.clone().addScaledVector(n, offset);
        });
        for (let i = 1; i < rail.length; i++) {
          const a = rail[i - 1], b = rail[i];
          const key = [a, b].map(p => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).sort().join(':');
          if (railEdges.has(key)) continue; railEdges.add(key);
          rails(a.x, a.y, b.x, b.y);
        }
      }
      for (const stop of route.stops) {
        const i = pts.findIndex(p => p.x === stop.pos.x && p.y === stop.pos.y), before = pts[Math.max(0, i - 1)];
        const vStop = projectPoint(w, stop.pos), vBefore = projectPoint(w, before);
        const d = new THREE.Vector2(vStop.x - vBefore.x, vStop.y - vBefore.y).normalize();
        const offset = 5.3 + cityStreetInset(w);
        const x = vStop.x - d.x * 11 - d.y * offset, z = vStop.y - d.y * 11 + d.x * offset;
        box(3, x, KERB_H + 1.7, z, 0.1, 3.4, 0.1);
        box(1, x, KERB_H + 3.1, z, 0.8, 0.7, 0.16, Math.atan2(d.x, d.y));
        box(7, x, KERB_H + 3.1, z, 0.58, 0.38, 0.18, Math.atan2(d.x, d.y));
      }
    }

    const coast = w.cityLayout.original?.metropolisLayout === 'harbor';
    if (coast) {
      const sea = { x: -480, y: projCityH, w: projCityW + 960, h: 520 };
      add(new THREE.PlaneGeometry(sea.w, sea.h).rotateX(-Math.PI / 2),
        12, projCityW / 2, 0.03, projCityH + sea.h / 2);
      riverRects.push(sea);
    }
    this.river?.setRiverMask(riverRects, projCityW, projCityH, coast);
    batches.forEach((batch, i) => {
      if (!batch.length) return;
      const geometry = mergeGeometries(batch); batch.forEach(g => g.dispose());
      if (!geometry) throw Error('Invalid landscape geometry');
      const mesh = new THREE.Mesh(geometry, materials[i]); mesh.receiveShadow = true;
      mesh.castShadow = [3, 4, 5, 6, 10, 11, 13, 15, 16, 17].includes(i); this.group.add(mesh);
    });
    if (boulevardGlowBatches.length) {
      const glowGeo = mergeGeometries(boulevardGlowBatches);
      boulevardGlowBatches.forEach(g => g.dispose());
      if (glowGeo) {
        this.boulevardGlowMat = new THREE.MeshBasicMaterial({
          color: 0xffdf9e,
          transparent: true,
          opacity: 0,
        });
        this.boulevardGlowMesh = new THREE.Mesh(glowGeo, this.boulevardGlowMat);
        this.boulevardGlowMesh.visible = false;
        this.group.add(this.boulevardGlowMesh);
      }
    }
    if (boulevardPoolBatches.length) {
      const poolGeo = mergeGeometries(boulevardPoolBatches);
      boulevardPoolBatches.forEach(g => g.dispose());
      if (poolGeo) {
        const poolTex = createSurfaceTexture(128, (ctx, sz) => {
          const half = sz / 2;
          ctx.clearRect(0, 0, sz, sz);
          const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
          grad.addColorStop(0, 'rgba(255, 224, 156, 0.92)');
          grad.addColorStop(0.38, 'rgba(255, 200, 116, 0.44)');
          grad.addColorStop(0.72, 'rgba(255, 180, 92, 0.12)');
          grad.addColorStop(1, 'rgba(255, 170, 80, 0)');
          ctx.fillStyle = grad;
          ctx.fillRect(0, 0, sz, sz);
        });
        poolTex.wrapS = poolTex.wrapT = THREE.ClampToEdgeWrapping;
        this.textures.push(poolTex);
        this.boulevardPoolMat = new THREE.MeshBasicMaterial({
          map: poolTex,
          color: 0xffd28a,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        });
        this.boulevardPoolMesh = new THREE.Mesh(poolGeo, this.boulevardPoolMat);
        this.boulevardPoolMesh.visible = false;
        this.boulevardPoolMesh.renderOrder = 2;
        this.group.add(this.boulevardPoolMesh);
      }
    }
    if (cityTramLines(w).length) { this.trams = new StreetTrams(w); this.group.add(this.trams.group); }
  }

  updateTimeOfDay(dusk: number, lightUp = dusk): void {
    if (this.boulevardGlassMat) {
      this.boulevardGlassMat.emissiveIntensity = lightUp * 1.35;
    }
    const lit = dusk > 0.02;
    if (this.boulevardGlowMat) this.boulevardGlowMat.opacity = dusk * 0.96;
    if (this.boulevardGlowMesh) this.boulevardGlowMesh.visible = lit;
    if (this.boulevardPoolMat) this.boulevardPoolMat.opacity = dusk * 0.28;
    if (this.boulevardPoolMesh) this.boulevardPoolMesh.visible = lit;
  }

  updateWater(seconds: number): void {
    if (this.water) this.water.waterTime.value = seconds;
    if (this.river) this.river.waterTime.value = seconds;
  }

  updateTrams(minute: number, focus?: THREE.Vector3, reach?: number, tagged?: Pick<TaggedViews, 'contains'>): void {
    this.trams?.update(minute, focus, reach, tagged);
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
    this.materials.forEach(m => m.dispose());
    this.boulevardGlowMat?.dispose(); this.boulevardGlowMat = undefined; this.boulevardGlowMesh = undefined;
    this.boulevardPoolMat?.dispose(); this.boulevardPoolMat = undefined; this.boulevardPoolMesh = undefined;
    this.boulevardGlassMat = undefined;
    this.textures.forEach(t => t.dispose()); this.group.clear();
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
