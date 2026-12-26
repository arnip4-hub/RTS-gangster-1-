import { blockRect, cityBlockAt } from '../sim/cityLayout';
import { CELL } from '../sim/constants';
import type { ID, Person, WorldState } from '../sim/types';
import { projectPoint, projectRect, unprojectX, unprojectY } from './avenueProjection';
import { clamp, paveWidth } from './util';

export interface PedestrianFlowInput {
  id: ID;
  person: Person;
  /** Simulation / preview street coordinates BEFORE visual flow offset. */
  x: number;
  z: number;
  facing: number;
  moving: boolean;
  running: boolean;
  /** Skip displacement for vehicles, corpses, burning escapes, shuttles, or active close combat. */
  exempt?: boolean;
}

export interface FlowPosition {
  x: number;
  z: number;
  offsetX: number;
  offsetZ: number;
}

export interface FlowVehicleObstacle {
  x: number;
  z: number;
  facing: number;
  halfL: number;
  halfW: number;
}

interface AgentWork {
  input: PedestrianFlowInput;
  tx: number;
  tz: number;
  inFormation: boolean;
  priority: number;
}

const GRID_CELL = 2.0;
const MIN_SEPARATION = 0.68;
const OVERTAKE_CONE_FWD = 1.65;
const OVERTAKE_CONE_LAT = 0.62;
const MAX_NORMAL_OFFSET = 0.72;
const MAX_SQUAD_OFFSET = 0.88;
const WALL_CLEARANCE = 0.32;
const KERB_MARGIN = 0.26;

function wrapAngle(a: number): number {
  let r = (a + Math.PI) % (Math.PI * 2);
  if (r < 0) r += Math.PI * 2;
  return r - Math.PI;
}

function roleRank(p: Person): number {
  if (p.role === 'boss') return 0;
  if (p.role === 'lieutenant' || p.role === 'policeChief' || p.role === 'fbiHead') return 1;
  if (p.role === 'police' || p.role === 'fbi') return 2;
  if (p.gangId != null) return 3;
  return 4;
}

function sameSquadKey(p: Person): string | null {
  if (p.gangId == null) return null;
  if (p.orderId != null) return `ord:${p.gangId}:${p.orderId}`;
  if (p.streetOrder) return `so:${p.gangId}:${p.streetOrder.type}`;
  return `gang:${p.gangId}`;
}

/**
 * Purely visual $O(N)$ sidewalk flow, rear-approach overtaking, kerb-queue staggering,
 * and 1930s two-abreast gang squad unstacking. Never mutates simulation coordinates.
 */
export class PedestrianFlow {
  private smoothed = new Map<ID, { ox: number; oz: number }>();
  private grid = new Map<number, AgentWork[]>();
  private bucketPool: AgentWork[][] = [];
  private activeBuf: AgentWork[] = [];
  private clustered = new Set<ID>();
  private haltedVisited = new Set<ID>();
  private neighborBuf: AgentWork[] = [];
  private vehiclePrep: { x: number; z: number; fx: number; fz: number; rx: number; rz: number; padL: number; padW: number }[] = [];
  private clampOut = { x: 0, z: 0 };

  clear(): void {
    this.smoothed.clear();
  }

  getOffset(id: ID): { ox: number; oz: number } | undefined {
    return this.smoothed.get(id);
  }

  retain(activeIds: ReadonlySet<ID>): void {
    for (const id of this.smoothed.keys()) {
      if (!activeIds.has(id)) this.smoothed.delete(id);
    }
  }

  update(
    world: WorldState,
    inputs: readonly PedestrianFlowInput[],
    dt: number,
    vehicles?: readonly FlowVehicleObstacle[],
  ): Map<ID, FlowPosition> {
    const out = new Map<ID, FlowPosition>();
    if (inputs.length === 0) return out;

    const active = this.activeBuf;
    active.length = 0;

    for (let i = 0; i < inputs.length; i++) {
      const inp = inputs[i];
      if (inp.exempt) {
        this.smoothed.delete(inp.id);
        out.set(inp.id, { x: inp.x, z: inp.z, offsetX: 0, offsetZ: 0 });
        continue;
      }
      const rank = roleRank(inp.person);
      const priority = !inp.moving ? 0.72 : rank <= 1 ? 0.65 : 0.45;
      active.push({
        input: inp,
        tx: 0,
        tz: 0,
        inFormation: false,
        priority,
      });
    }

    if (active.length === 0) return out;

    // Build 2.0m spatial hash grid over base positions, reusing buckets across frames
    const grid = this.grid;
    for (const bucket of grid.values()) {
      bucket.length = 0;
      this.bucketPool.push(bucket);
    }
    grid.clear();
    const cellKey = (cx: number, cz: number) => ((cx + 32768) << 16) ^ ((cz + 32768) & 0xffff);
    for (let i = 0; i < active.length; i++) {
      const w = active[i];
      const gx = Math.floor(w.input.x / GRID_CELL);
      const gz = Math.floor(w.input.z / GRID_CELL);
      const key = cellKey(gx, gz);
      let bucket = grid.get(key);
      if (!bucket) {
        bucket = this.bucketPool.pop() ?? [];
        grid.set(key, bucket);
      }
      bucket.push(w);
    }

    const neighborBuf = this.neighborBuf;
    const gatherNeighbors = (x: number, z: number, radius: number, excludeId: ID): AgentWork[] => {
      const r2 = radius * radius;
      const gx0 = Math.floor((x - radius) / GRID_CELL);
      const gx1 = Math.floor((x + radius) / GRID_CELL);
      const gz0 = Math.floor((z - radius) / GRID_CELL);
      const gz1 = Math.floor((z + radius) / GRID_CELL);
      neighborBuf.length = 0;
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const bucket = grid.get(cellKey(gx, gz));
          if (!bucket) continue;
          for (let j = 0; j < bucket.length; j++) {
            const other = bucket[j];
            if (other.input.id === excludeId) continue;
            const dx = other.input.x - x;
            const dz = other.input.z - z;
            if (dx * dx + dz * dz <= r2) neighborBuf.push(other);
          }
        }
      }
      return neighborBuf;
    };

    // -------------------------------------------------------------------------
    // A. 1930s Gang Crew Two-Abreast / Bodyguard Formation Unstacking
    // -------------------------------------------------------------------------
    const clustered = this.clustered;
    clustered.clear();
    for (const w of active) {
      if (clustered.has(w.input.id)) continue;
      const key = sameSquadKey(w.input.person);
      if (!key) continue;

      const nearby = gatherNeighbors(w.input.x, w.input.z, 0.78, w.input.id).filter((n) => {
        if (clustered.has(n.input.id)) return false;
        const nKey = sameSquadKey(n.input.person);
        if (nKey !== key) return false;
        const dist = Math.hypot(n.input.x - w.input.x, n.input.z - w.input.z);
        if (dist < 0.38) return true;
        if (w.input.moving && n.input.moving && Math.abs(wrapAngle(n.input.facing - w.input.facing)) < 0.55) {
          return dist < 0.72;
        }
        return false;
      });

      if (nearby.length === 0) continue;

      const squad = [w, ...nearby].slice(0, 6);
      squad.sort((a, b) => roleRank(a.input.person) - roleRank(b.input.person) || a.input.id - b.input.id);
      for (const member of squad) clustered.add(member.input.id);

      const lead = squad[0].input;
      const heading = lead.moving
        ? lead.facing
        : squad.find((m) => m.input.moving)?.input.facing ?? lead.facing;
      const fwdX = Math.sin(heading);
      const fwdZ = Math.cos(heading);
      const rightX = Math.cos(heading);
      const rightZ = -Math.sin(heading);

      const hasLeaderAhead = roleRank(lead.person) <= 1 && squad.length >= 3;
      const totalRows = hasLeaderAhead
        ? 1 + Math.ceil((squad.length - 1) / 2)
        : Math.ceil(squad.length / 2);
      const centerShift = ((totalRows - 1) * 0.52) * 0.5;

      squad.forEach((member, idx) => {
        let lat: number;
        let lon: number;
        if (hasLeaderAhead) {
          if (idx === 0) {
            lat = 0;
            lon = centerShift;
          } else {
            const row = Math.floor((idx + 1) / 2);
            const side = idx % 2 === 1 ? -1 : 1;
            lat = side * 0.34;
            lon = centerShift - row * 0.52;
          }
        } else {
          const row = Math.floor(idx / 2);
          const side = idx % 2 === 0 ? -1 : 1;
          const rankLead = idx === 0 && roleRank(member.input.person) <= 1 ? 0.14 : 0;
          lat = squad.length === 1 ? 0 : side * 0.32;
          lon = centerShift - row * 0.52 + rankLead;
        }
        member.tx += rightX * lat + fwdX * lon;
        member.tz += rightZ * lat + fwdZ * lon;
        member.inFormation = true;
      });
    }

    // -------------------------------------------------------------------------
    // B. Halted Kerb-Crossing Queue Staggering
    // -------------------------------------------------------------------------
    const haltedVisited = this.haltedVisited;
    haltedVisited.clear();
    for (const w of active) {
      if (w.input.moving || !w.input.person.halted || haltedVisited.has(w.input.id) || w.inFormation) continue;
      const haltedGroup = [
        w,
        ...gatherNeighbors(w.input.x, w.input.z, 0.72, w.input.id).filter(
          (n) => !n.input.moving && n.input.person.halted && !haltedVisited.has(n.input.id) && !n.inFormation,
        ),
      ].slice(0, 6);
      if (haltedGroup.length < 2) continue;
      haltedGroup.sort((a, b) => a.input.id - b.input.id);
      const heading = w.input.facing;
      const fwdX = Math.sin(heading);
      const fwdZ = Math.cos(heading);
      const rightX = Math.cos(heading);
      const rightZ = -Math.sin(heading);
      haltedGroup.forEach((m, idx) => {
        haltedVisited.add(m.input.id);
        const col = idx % 2 === 0 ? -1 : 1;
        const row = Math.floor(idx / 2);
        m.tx += rightX * (col * 0.34) - fwdX * (row * 0.58);
        m.tz += rightZ * (col * 0.34) - fwdZ * (row * 0.58);
      });
    }

    // -------------------------------------------------------------------------
    // C. Keep-Right Sidewalk Bias, Rear-Approach Overtaking & Lamp Avoidance
    // -------------------------------------------------------------------------
    const pave = paveWidth(world);
    for (const w of active) {
      const { x, z, facing, moving, running } = w.input;
      const fwdX = Math.sin(facing);
      const fwdZ = Math.cos(facing);
      const rightX = Math.cos(facing);
      const rightZ = -Math.sin(facing);

      // Keep-Right sidewalk lane bias when moving on pavement
      if (moving && this.isOnSidewalk(world, x, z, pave)) {
        const laneBias = w.inFormation ? 0.08 : 0.24;
        w.tx += rightX * laneBias;
        w.tz += rightZ * laneBias;
      }

      // Rear-approach overtaking around halted or slower same-direction pedestrians ahead
      if (moving) {
        const ahead = gatherNeighbors(x, z, OVERTAKE_CONE_FWD, w.input.id);
        let overtakeLat = 0;
        for (const other of ahead) {
          if (w.inFormation && other.inFormation && sameSquadKey(w.input.person) === sameSquadKey(other.input.person)) {
            continue;
          }
          const ox = (other.input.x + other.tx) - (x + w.tx);
          const oz = (other.input.z + other.tz) - (z + w.tz);
          const fwdDist = ox * fwdX + oz * fwdZ;
          if (fwdDist <= 0.02 || fwdDist >= OVERTAKE_CONE_FWD) continue;
          const latDist = ox * rightX + oz * rightZ;
          if (Math.abs(latDist) >= OVERTAKE_CONE_LAT) continue;

          const sameDir = Math.cos(other.input.facing - facing) > 0.55;
          const fasterOrBlocked =
            !other.input.moving ||
            (running && !other.input.running) ||
            (sameDir && fwdDist < 1.18);
          if (!fasterOrBlocked) continue;

          const leftRoom = this.measureSideClearance(world, x, z, -rightX, -rightZ, pave);
          const rightRoom = this.measureSideClearance(world, x, z, rightX, rightZ, pave);
          // Prefer passing on the side away from `other`, provided sidewalk clearance permits
          let passSign: -1 | 1;
          if (Math.abs(latDist) > 0.08) {
            const naturalSign: -1 | 1 = latDist > 0 ? -1 : 1;
            const naturalRoom = naturalSign < 0 ? leftRoom : rightRoom;
            const altRoom = naturalSign < 0 ? rightRoom : leftRoom;
            passSign = naturalRoom >= 0.42 || naturalRoom >= altRoom ? naturalSign : (-naturalSign as -1 | 1);
          } else {
            passSign = leftRoom > rightRoom + 0.05 ? -1 : 1;
          }

          const urgency = (1 - fwdDist / OVERTAKE_CONE_FWD) * (1 - Math.abs(latDist) / OVERTAKE_CONE_LAT);
          const push = passSign * (0.48 + 0.22 * urgency);
          if (Math.abs(push) > Math.abs(overtakeLat)) overtakeLat = push;
        }
        if (overtakeLat !== 0) {
          w.tx += rightX * overtakeLat;
          w.tz += rightZ * overtakeLat;
        }
      }

      // Corner cast-iron lamppost sidestep
      this.applyLampSidestep(world, w, pave);
    }

    // -------------------------------------------------------------------------
    // D. Pairwise Personal-Space Relaxation (`minSeparation = 0.68m`)
    // -------------------------------------------------------------------------
    for (let pass = 0; pass < 2; pass++) {
      for (const a of active) {
        const neighbors = gatherNeighbors(a.input.x, a.input.z, MIN_SEPARATION + 1.2, a.input.id);
        for (const b of neighbors) {
          if (a.input.id >= b.input.id) continue;
          const ax = a.input.x + a.tx;
          const az = a.input.z + a.tz;
          const bx = b.input.x + b.tx;
          const bz = b.input.z + b.tz;
          let dx = bx - ax;
          let dz = bz - az;
          let d = Math.hypot(dx, dz);
          if (d >= MIN_SEPARATION) continue;
          if (d < 1e-4) {
            // Deterministic perpendicular tie-breaker so identical coordinates separate cleanly
            const h = a.input.moving ? a.input.facing : b.input.facing;
            dx = Math.cos(h);
            dz = -Math.sin(h);
            d = 1;
          } else {
            dx /= d;
            dz /= d;
          }
          const overlap = MIN_SEPARATION - d;
          const totalPrio = a.priority + b.priority;
          const shareA = b.priority / totalPrio;
          const shareB = a.priority / totalPrio;
          a.tx -= dx * overlap * shareA;
          a.tz -= dz * overlap * shareA;
          b.tx += dx * overlap * shareB;
          b.tz += dz * overlap * shareB;
        }
      }
    }

    // -------------------------------------------------------------------------
    // D2. Vehicle Body Anti-Clipping (walkers step clear of parked/standing cars)
    // -------------------------------------------------------------------------
    if (vehicles && vehicles.length > 0) {
      const prep = this.vehiclePrep;
      prep.length = 0;
      for (let i = 0; i < vehicles.length; i++) {
        const v = vehicles[i];
        const fx = Math.sin(v.facing);
        const fz = Math.cos(v.facing);
        prep.push({
          x: v.x,
          z: v.z,
          fx,
          fz,
          rx: fz,
          rz: -fx,
          padL: v.halfL + 0.36,
          padW: v.halfW + 0.38,
        });
      }
      for (let i = 0; i < active.length; i++) {
        const a = active[i];
        const ax = a.input.x + a.tx;
        const az = a.input.z + a.tz;
        for (let j = 0; j < prep.length; j++) {
          const v = prep[j];
          const dx = ax - v.x;
          const dz = az - v.z;
          if (Math.abs(dx) > 5.0 || Math.abs(dz) > 5.0) continue;
          const along = dx * v.fx + dz * v.fz;
          const across = dx * v.rx + dz * v.rz;
          if (Math.abs(along) >= v.padL || Math.abs(across) >= v.padW) continue;
          const pushLat = v.padW - Math.abs(across);
          const pushFwd = v.padL - Math.abs(along);
          if (pushLat <= pushFwd + 0.35) {
            const sign = across >= 0 ? 1 : -1;
            a.tx += v.rx * sign * pushLat;
            a.tz += v.rz * sign * pushLat;
          } else {
            const sign = along >= 0 ? 1 : -1;
            a.tx += v.fx * sign * pushFwd;
            a.tz += v.fz * sign * pushFwd;
          }
        }
      }
    }

    // -------------------------------------------------------------------------
    // E. Sidewalk / Building-Wall / Roadway Clamp & Smooth Exponential Damping
    // -------------------------------------------------------------------------
    const dampAlpha = dt > 0 ? 1 - Math.exp(-dt * 9.0) : 0;

    for (let i = 0; i < active.length; i++) {
      const w = active[i];
      const maxMag = w.inFormation ? MAX_SQUAD_OFFSET : MAX_NORMAL_OFFSET;
      const mag = Math.hypot(w.tx, w.tz);
      if (mag > maxMag) {
        const s = maxMag / mag;
        w.tx *= s;
        w.tz *= s;
      }

      this.clampToSafeWalkway(
        world,
        w.input.x,
        w.input.z,
        w.input.x + w.tx,
        w.input.z + w.tz,
        pave,
        this.clampOut,
      );
      const targetOx = this.clampOut.x - w.input.x;
      const targetOz = this.clampOut.z - w.input.z;

      let state = this.smoothed.get(w.input.id);
      if (!state) {
        state = { ox: targetOx, oz: targetOz };
        this.smoothed.set(w.input.id, state);
      } else if (dt > 0) {
        state.ox += (targetOx - state.ox) * dampAlpha;
        state.oz += (targetOz - state.oz) * dampAlpha;
      }

      out.set(w.input.id, {
        x: w.input.x + state.ox,
        z: w.input.z + state.oz,
        offsetX: state.ox,
        offsetZ: state.oz,
      });
    }

    return out;
  }

  private isOnSidewalk(world: WorldState, x: number, z: number, pave: number): boolean {
    if (!world.cityLayout) return true;
    const sx = unprojectX(world, x);
    const sz = unprojectY(world, z);
    const blk = cityBlockAt(world, Math.floor(sx / CELL), Math.floor(sz / CELL));
    if (!blk || blk.layout?.use === 'water' || blk.layout?.use === 'avenue') return false;
    const r = projectRect(world, blockRect(blk));
    const insideSlab =
      x >= r.x - pave + 0.12 &&
      x <= r.x + r.w + pave - 0.12 &&
      z >= r.y - pave + 0.12 &&
      z <= r.y + r.h + pave - 0.12;
    const outsideWalls =
      x <= r.x + 0.08 || x >= r.x + r.w - 0.08 || z <= r.y + 0.08 || z >= r.y + r.h - 0.08;
    return insideSlab && outsideWalls;
  }

  private measureSideClearance(
    world: WorldState,
    x: number,
    z: number,
    dirX: number,
    dirZ: number,
    pave: number,
  ): number {
    for (const d of [0.75, 0.55, 0.38, 0.22]) {
      const tx = x + dirX * d;
      const tz = z + dirZ * d;
      this.clampToSafeWalkway(world, x, z, tx, tz, pave, this.clampOut);
      if (Math.hypot(this.clampOut.x - tx, this.clampOut.z - tz) < 0.04) return d;
    }
    return 0.1;
  }

  private applyLampSidestep(world: WorldState, w: AgentWork, pave: number): void {
    if (!world.cityLayout) return;
    const { x, z } = w.input;
    const sx = unprojectX(world, x);
    const sz = unprojectY(world, z);
    const blk = cityBlockAt(world, Math.floor(sx / CELL), Math.floor(sz / CELL));
    if (!blk || blk.layout?.use === 'water' || blk.layout?.use === 'avenue') return;
    const r = projectRect(world, blockRect(blk));
    const vc = projectPoint(world, blk.center);
    const cx = vc.x;
    const cz = vc.y;
    const cornerX = r.w / 2 + pave - 1.5;
    const cornerZ = r.h / 2 + pave - 1.5;
    for (let k = 0; k < 4; k++) {
      const lx = cx + (k & 1 ? cornerX : -cornerX);
      const lz = cz + (k & 2 ? cornerZ : -cornerZ);
      const dx = (x + w.tx) - lx;
      const dz = (z + w.tz) - lz;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.001 && dist < 0.54) {
        const push = (0.54 - dist) * 0.85;
        w.tx += (dx / dist) * push;
        w.tz += (dz / dist) * push;
      }
    }
  }

  private clampToSafeWalkway(
    world: WorldState,
    baseX: number,
    baseZ: number,
    nx: number,
    nz: number,
    pave: number,
    out: { x: number; z: number },
  ): void {
    if (!world.cityLayout) {
      out.x = nx;
      out.z = nz;
      return;
    }
    const sBaseX = unprojectX(world, baseX);
    const sBaseZ = unprojectY(world, baseZ);
    const blk = cityBlockAt(world, Math.floor(sBaseX / CELL), Math.floor(sBaseZ / CELL));
    if (!blk || blk.layout?.use === 'water' || blk.layout?.use === 'avenue') {
      out.x = clamp(nx, baseX - 0.42, baseX + 0.42);
      out.z = clamp(nz, baseZ - 0.42, baseZ + 0.42);
      return;
    }

    const r = projectRect(world, blockRect(blk));
    const slabMinX = r.x - pave + KERB_MARGIN;
    const slabMaxX = r.x + r.w + pave - KERB_MARGIN;
    const slabMinZ = r.y - pave + KERB_MARGIN;
    const slabMaxZ = r.y + r.h + pave - KERB_MARGIN;

    // 1. If the base actor is on the block's raised pavement slab, never push them off the kerb into traffic!
    const baseOnSlab =
      baseX >= r.x - pave + 0.14 &&
      baseX <= r.x + r.w + pave - 0.14 &&
      baseZ >= r.y - pave + 0.14 &&
      baseZ <= r.y + r.h + pave - 0.14;
    if (baseOnSlab) {
      nx = clamp(nx, slabMinX, slabMaxX);
      nz = clamp(nz, slabMinZ, slabMaxZ);
    } else {
      // Crossing roadway: keep offset gentle so crossers stay inside the crosswalk
      nx = clamp(nx, baseX - 0.36, baseX + 0.36);
      nz = clamp(nz, baseZ - 0.36, baseZ + 0.36);
    }

    // 2. Never push an exterior sidewalk actor into the block's building-wall envelope (`r` + WALL_CLEARANCE)
    const isParkOrPlaza = blk.layout?.use === 'park' || blk.layout?.use === 'plaza';
    if (!isParkOrPlaza) {
      const wallMinX = r.x - WALL_CLEARANCE;
      const wallMaxX = r.x + r.w + WALL_CLEARANCE;
      const wallMinZ = r.y - WALL_CLEARANCE;
      const wallMaxZ = r.y + r.h + WALL_CLEARANCE;

      const wasOutsideWest = baseX <= r.x + 0.06;
      const wasOutsideEast = baseX >= r.x + r.w - 0.06;
      const wasOutsideNorth = baseZ <= r.y + 0.06;
      const wasOutsideSouth = baseZ >= r.y + r.h - 0.06;

      if (wasOutsideWest && !wasOutsideNorth && !wasOutsideSouth) {
        nx = Math.min(nx, wallMinX);
      } else if (wasOutsideEast && !wasOutsideNorth && !wasOutsideSouth) {
        nx = Math.max(nx, wallMaxX);
      } else if (wasOutsideNorth && !wasOutsideWest && !wasOutsideEast) {
        nz = Math.min(nz, wallMinZ);
      } else if (wasOutsideSouth && !wasOutsideWest && !wasOutsideEast) {
        nz = Math.max(nz, wallMaxZ);
      } else if (nx > wallMinX && nx < wallMaxX && nz > wallMinZ && nz < wallMaxZ) {
        // Corner sidewalk wrap: push out of whichever corner edge is closest
        const dWest = Math.abs(nx - wallMinX);
        const dEast = Math.abs(wallMaxX - nx);
        const dNorth = Math.abs(nz - wallMinZ);
        const dSouth = Math.abs(wallMaxZ - nz);
        const minD = Math.min(dWest, dEast, dNorth, dSouth);
        if (minD === dWest) nx = wallMinX;
        else if (minD === dEast) nx = wallMaxX;
        else if (minD === dNorth) nz = wallMinZ;
        else nz = wallMaxZ;
      }
    }

    out.x = nx;
    out.z = nz;
  }
}
