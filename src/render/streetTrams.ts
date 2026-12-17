import * as THREE from 'three';
import { CELL } from '../sim/constants';
import { cityTramLines, tramsAt, TRAM_LENGTH } from '../sim/trams';
import type { WorldState } from '../sim/types';
import { hasAvenueCompression, projectX, projectY } from './avenueProjection';
import type { TramAudioSource } from './cityAudio';
import { useDetailedModels } from './characterPresentation';
import { loadTramModel, type TramModel } from './sculptTram';

/**
 * Street trams on the city's tram lines (`sim/trams.ts`): a single-truck
 * city car in its line's colour, with a cream window band and a pale roof,
 * in the manner of the elevated trains. Where they are is the game clock
 * (minute and fraction) less the minutes each has stood for its riders
 * (`tramsAt`), so they stand still while the game is paused and while a
 * walker comes to board; riders are not drawn. In the original city they run
 * down the raised median of the avenues and cross the side streets at the
 * median's height, coming down to the deck on a bridge.
 *
 * With detailed models on (the `sculptModels` switch), each tram is the Sculpt
 * double-ended streetcar (`sculptTram.ts`), its red livery panels in the line's
 * colour. The boxes below are drawn until it has loaded, and if it cannot be.
 */
const WIDTH = 2.4, FLOOR = .55, BODY_H = 2.3;

export class StreetTrams {
  readonly group = new THREE.Group();
  private readonly parts: THREE.InstancedMesh[];
  /** The instanced meshes being drawn: the procedural boxes, or the model once it has loaded. */
  private drawn: THREE.InstancedMesh[];
  private model?: { meshes: THREE.InstancedMesh[]; source: TramModel };
  private minute = 0;
  private disposed = false;
  private readonly materials: THREE.MeshStandardMaterial[];
  private readonly matrix = new THREE.Matrix4();
  private readonly hidden = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly quat = new THREE.Quaternion();
  private readonly pos = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly one = new THREE.Vector3(1, 1, 1);
  private readonly count: number;
  readonly audioSources: TramAudioSource[] = [];

  constructor(private readonly w: WorldState) {
    this.group.name = 'street-trams';
    this.count = tramsAt(w, 0).length;
    // Body (tinted per line), running gear, cream window band, glazing, roof.
    this.materials = [0xffffff, 0x2a2c2b, 0xd9cfae, 0x1e2426, 0x8a8478].map((color, i) =>
      new THREE.MeshStandardMaterial({ color, roughness: i === 3 ? .35 : .8, metalness: i === 3 ? .2 : i === 1 ? .3 : .1 }));
    const shapes = [
      new THREE.BoxGeometry(WIDTH, BODY_H, TRAM_LENGTH).translate(0, FLOOR + BODY_H / 2, 0),
      new THREE.BoxGeometry(1.7, FLOOR, TRAM_LENGTH - 2.4).translate(0, FLOOR / 2, 0),
      new THREE.BoxGeometry(WIDTH + .04, .95, TRAM_LENGTH - 1.2).translate(0, FLOOR + 1.5, 0),
      new THREE.BoxGeometry(WIDTH + .08, .62, TRAM_LENGTH - 1.8).translate(0, FLOOR + 1.55, 0),
      new THREE.BoxGeometry(WIDTH - .2, .3, TRAM_LENGTH - .6).translate(0, FLOOR + BODY_H + .15, 0),
    ];
    const lines = cityTramLines(w), first = tramsAt(w, 0), tint = new THREE.Color();
    this.parts = shapes.map((g, i) => {
      const mesh = new THREE.InstancedMesh(g, this.materials[i], Math.max(1, this.count));
      mesh.castShadow = i === 0; mesh.frustumCulled = false; this.group.add(mesh);
      if (i === 0) first.forEach((t, k) => mesh.setColorAt(k, tint.set(lines[t.line]?.color ?? '#9b5143')));
      return mesh;
    });
    this.drawn = this.parts;
    this.update(0);
    if (typeof location !== 'undefined' && useDetailedModels(location.search)) void loadTramModel().then(model => this.useModel(model));
  }

  /** Swap the procedural boxes for the loaded model, in the same places and line colours. */
  private useModel(source: TramModel | null): void {
    if (!source) return;
    if (this.disposed) { source.release(); return; }
    const colour = this.parts[0].instanceColor;
    const meshes = source.parts.map(({ geometry, material }, i) => {
      const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, this.count));
      mesh.name = `street-tram-model${i ? `-${i}` : ''}`;
      mesh.castShadow = mesh.receiveShadow = true; mesh.frustumCulled = false; mesh.raycast = () => {};
      if (colour) mesh.instanceColor = new THREE.InstancedBufferAttribute(colour.array.slice(), 3);
      return mesh;
    });
    this.model = { meshes, source };
    for (const mesh of this.parts) mesh.visible = false;
    for (const mesh of meshes) this.group.add(mesh);
    this.drawn = meshes;
    this.update(this.minute);
  }

  /** Flush 1930s street-running streetcar trackbed sits directly at street grade (y = 0). */
  private base(_x: number, _y: number, _alongX: boolean): number {
    return 0;
  }

  /** Place every tram at a moment of the working week (minutes, fractional). */
  update(minute: number): void {
    const safeMinute =
      minute >= this.w.minute && minute <= this.w.minute + 1
        ? this.w.minute + Math.min(0.9999, Math.max(0, minute - this.w.minute))
        : minute;
    this.minute = safeMinute;
    const trams = tramsAt(this.w, safeMinute);
    const compressed = hasAvenueCompression(this.w);
    this.audioSources.length = 0;
    for (let k = 0; k < this.count; k++) {
      const t = trams[k];
      if (!t?.visible) { for (const mesh of this.drawn) mesh.setMatrixAt(k, this.hidden); continue; }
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
      this.quat.setFromAxisAngle(this.up, Math.atan2(t.dx, t.dy));
      // Wheels on the rail heads, which stand about 6 cm proud of the bed.
      this.pos.set(vx, this.base(t.x, t.y, alongX) + .06, vz);
      this.matrix.compose(this.pos, this.quat, this.one);
      for (const mesh of this.drawn) mesh.setMatrixAt(k, this.matrix);
    }
    for (const mesh of this.drawn) mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.disposed = true;
    this.group.removeFromParent();
    if (this.model) { for (const mesh of this.model.meshes) mesh.dispose(); this.model.source.release(); this.model = undefined; }
    for (const mesh of this.parts) { mesh.geometry.dispose(); mesh.dispose(); }
    this.materials.forEach(m => m.dispose());
  }
}
