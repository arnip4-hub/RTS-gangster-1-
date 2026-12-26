import * as THREE from 'three';
import { CELL } from '../sim/constants';
import { cityTramLines, tramsAt } from '../sim/trams';
import type { WorldState } from '../sim/types';
import { hasAvenueCompression, projectX, projectY } from './avenueProjection';
import type { TramAudioSource } from './cityAudio';
import { sculptStreetcar } from './sculptStreetcar';
import type { TaggedViews } from './taggedView';

/**
 * Street trams on the city's tram lines (`sim/trams.ts`): a double-ended
 * city car in its line's colour, with a cream window band and a pale roof,
 * in the manner of the elevated trains. Where they are is the game clock
 * (minute and fraction) less the minutes each has stood for its riders
 * (`tramsAt`), so they stand still while the game is paused and while a
 * walker comes to board; riders are not drawn. In the original city they run
 * down the raised median of the avenues and cross the side streets at the
 * median's height, coming down to the deck on a bridge.
 *
 * Both viewing distances use the same curved streetcar. Only the line-coloured
 * lower body needs per-instance colour; the other material layers are shared.
 */
const DETAILED_REACH = 64;

export class StreetTrams {
  readonly group = new THREE.Group();
  private readonly parts: THREE.InstancedMesh[];
  private readonly lodParts: THREE.InstancedMesh[];
  private readonly visibleLayers: THREE.InstancedMesh[];
  private readonly lineTints: THREE.Color[];
  private readonly fallbackTint = new THREE.Color(0x9b5143);
  private disposed = false;
  private readonly matrix = new THREE.Matrix4();
  private readonly quat = new THREE.Quaternion();
  private readonly pos = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly one = new THREE.Vector3(1, 1, 1);
  readonly audioSources: TramAudioSource[] = [];

  constructor(private readonly w: WorldState) {
    this.group.name = 'street-trams';
    const count = Math.max(1, tramsAt(w, 0).length);
    this.lineTints = cityTramLines(w).map(line => new THREE.Color(line.color));
    this.parts = this.buildParts('high', count);
    this.lodParts = this.buildParts('lod', count);
    this.visibleLayers = [...this.parts, ...this.lodParts];
    this.update(0);
  }

  private buildParts(detail: 'high' | 'lod', capacity: number): THREE.InstancedMesh[] {
    return sculptStreetcar(detail).map(({ geometry, material }, i) => {
      const mesh = new THREE.InstancedMesh(geometry, material, capacity);
      mesh.name = `streetcar-${detail}-${i}`;
      mesh.castShadow = detail === 'high' && i <= 1;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.raycast = () => {};
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      if (i === 0) {
        mesh.setColorAt(0, this.fallbackTint);
        mesh.instanceColor?.setUsage(THREE.DynamicDrawUsage);
      }
      this.group.add(mesh);
      return mesh;
    });
  }

  /** Place every tram at a moment of the working week (minutes, fractional). */
  update(minute: number, focus?: THREE.Vector3, reach = Infinity, tagged?: Pick<TaggedViews, 'contains'>): void {
    const safeMinute =
      minute >= this.w.minute && minute <= this.w.minute + 1
        ? this.w.minute + Math.min(0.9999, Math.max(0, minute - this.w.minute))
        : minute;
    const trams = tramsAt(this.w, safeMinute);
    const compressed = hasAvenueCompression(this.w);
    this.audioSources.length = 0;
    for (const mesh of this.visibleLayers) mesh.count = 0;
    for (const t of trams) {
      if (!t.visible) continue;
      const alongX = Math.abs(t.dx) >= Math.abs(t.dy);
      let vx = t.x;
      let vz = t.y;
      if (compressed) {
        if (alongX) {
          const aveRow = Math.floor(t.y / CELL);
          const simCenterY = (aveRow + 0.5) * CELL;
          vx = projectX(this.w, t.x);
          vz = projectY(this.w, simCenterY) + (t.y - simCenterY);
        } else {
          const aveCol = Math.floor(t.x / CELL);
          const simCenterX = (aveCol + 0.5) * CELL;
          vx = projectX(this.w, simCenterX) + (t.x - simCenterX);
          vz = projectY(this.w, t.y);
        }
      }
      this.audioSources.push({
        key: `tram:${t.line}:${t.index}`,
        x: vx,
        z: vz,
        dx: t.dx,
        dz: t.dy,
        moving: !t.halted && !t.dwelling,
        stopped: t.halted || t.dwelling,
      });
      const distance = focus ? Math.max(Math.abs(vx - focus.x), Math.abs(vz - focus.z)) : 0;
      const inTaggedView = distance > Math.min(reach, DETAILED_REACH) && tagged?.contains(vx, vz);
      if (distance > reach && !inTaggedView) continue;
      this.quat.setFromAxisAngle(this.up, Math.atan2(t.dx, t.dy));
      // Wheels on the rail heads, which stand about 6 cm proud of the bed.
      this.pos.set(vx, .06, vz);
      this.matrix.compose(this.pos, this.quat, this.one);
      const far = distance > DETAILED_REACH && !inTaggedView;
      const batch = far ? this.lodParts : this.parts;
      batch[0].setColorAt(batch[0].count, this.lineTints[t.line] ?? this.fallbackTint);
      for (const mesh of batch) mesh.setMatrixAt(mesh.count++, this.matrix);
    }
    for (const mesh of this.visibleLayers) {
      mesh.visible = mesh.count > 0;
      if (!mesh.visible) continue;
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16);
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) {
        mesh.instanceColor.clearUpdateRanges();
        mesh.instanceColor.addUpdateRange(0, mesh.count * 3);
        mesh.instanceColor.needsUpdate = true;
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.group.removeFromParent();
    for (const mesh of this.visibleLayers) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
    }
  }
}
