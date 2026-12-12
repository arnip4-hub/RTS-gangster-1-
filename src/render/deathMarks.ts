import * as THREE from 'three';
import { coronerPickupAt } from '../sim/bodyRecovery';
import { campaignMinute } from '../sim/calendar';
import { peopleList } from '../sim/entityLists';
import type { Person, WorldState } from '../sim/types';
import { streetCorpseStage } from './corpsePresentation';
import { KERB_H } from './util';

const LENGTH = 1.88;
const MAX_WIDTH = 0.82;
type MarkKind = 'sheet' | 'charred';

/**
 * Contoured linen coroner sheet draped over a human figure (head, shoulders,
 * torso, tapered legs, and slight upturned shoe tips) with upward (+Y) CCW
 * triangle winding so PBR sun & hemisphere lighting illuminate the cloth folds.
 */
export function drapedSheetGeometry(): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const rows = 16;
  const cols = 10;
  const halfL = LENGTH / 2;

  for (let r = 0; r <= rows; r++) {
    const t = r / rows; // 0 = head end, 1 = foot end
    const x = -halfL + t * LENGTH;
    // Rounded oval end caps + tapered human width envelope (zero boxy 90-degree corners).
    const endRound = Math.sqrt(Math.max(0.02, Math.sin(t * Math.PI)));
    const bodyWidthScale =
      0.56 +
      0.44 * Math.exp(-Math.pow((t - 0.34) / 0.24, 2)) -
      0.14 * Math.exp(-Math.pow((t - 0.74) / 0.16, 2));
    const localHalfW = (MAX_WIDTH / 2) * endRound * bodyWidthScale;

    // Anatomical height profile along length: head -> neck dip -> chest/torso -> legs -> upturned shoes.
    const headBump = 0.17 * Math.exp(-Math.pow((t - 0.13) / 0.075, 2));
    const torsoBump = 0.23 * Math.exp(-Math.pow((t - 0.38) / 0.19, 2));
    const legBump = 0.12 * Math.exp(-Math.pow((t - 0.68) / 0.17, 2));
    const shoeBump = 0.15 * Math.exp(-Math.pow((t - 0.89) / 0.055, 2));

    for (let c = 0; c <= cols; c++) {
      const s = c / cols;
      const uCentered = (s - 0.5) * 2; // -1 .. +1 across width
      const z = uCentered * localHalfW;
      const crossDome = Math.max(0, 1 - uCentered * uCentered);
      // Twin shoe peaks across width at the foot end; softer central dome elsewhere.
      const twinFeet = 0.68 + 0.42 * Math.exp(-Math.pow((Math.abs(uCentered) - 0.36) / 0.25, 2));
      const foldRipple =
        Math.sin(t * Math.PI * 5 + uCentered * 2.4) * 0.011 * crossDome * Math.sin(t * Math.PI);
      const y =
        0.014 +
        (headBump + torsoBump + legBump) * Math.pow(crossDome, 0.85) +
        shoeBump * crossDome * twinFeet +
        foldRipple;

      positions.push(x, y, z);
      uvs.push(t, s);
    }
  }

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = r * (cols + 1) + c;
      const b = a + 1;
      const d = a + (cols + 1);
      const e = d + 1;
      // CCW winding viewed from +Y above: (b - a) x (d - a) = (+Z) x (+X) = +Y!
      indices.push(a, b, d, b, e, d);
    }
  }

  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function markMaterial(kind: MarkKind): THREE.MeshStandardMaterial {
  if (kind === 'sheet') {
    return new THREE.MeshStandardMaterial({
      color: 0xf2eee6,
      roughness: 0.88,
      metalness: 0.0,
      side: THREE.FrontSide,
    });
  }
  return new THREE.MeshStandardMaterial({
    color: 0x2a2420,
    roughness: 0.96,
    metalness: 0.0,
    side: THREE.FrontSide,
  });
}

/** Covered street bodies: a 3D draped sheet (or charred silhouette). Uncovered
 *  bodies stay as the 3D character; no sheet is drawn until police cover them. */
export class DeathMarks {
  readonly group = new THREE.Group();
  private readonly geometry = drapedSheetGeometry();
  private readonly marks: Record<MarkKind, THREE.InstancedMesh>;
  private signature = '';
  private readonly matrix = new THREE.Matrix4();
  private readonly rotation = new THREE.Quaternion();
  private readonly up = new THREE.Vector3(0, 1, 0);

  constructor(private readonly capacity = 256) {
    this.group.name = 'death-scenes';
    const make = (kind: MarkKind) => {
      const material = markMaterial(kind);
      const mesh = new THREE.InstancedMesh(this.geometry, material, capacity);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = kind === 'sheet';
      mesh.receiveShadow = true;
      this.group.add(mesh);
      return mesh;
    };
    this.marks = { sheet: make('sheet'), charred: make('charred') };
  }

  update(
    w: WorldState,
    groundY: (x: number, y: number) => number = () => KERB_H,
    at: (p: Person) => { x: number; y: number } = (p) => p.pos,
    subMinute = 0,
    projectWorldPoint?: (pt: { x: number; y: number }) => { x: number; y: number },
    corpseFacingOf?: (p: Person) => number | undefined,
  ): void {
    const now = campaignMinute(w, w.minute + subMinute);
    const dead = peopleList(w)
      .filter((p) => {
        const stage = streetCorpseStage(p, w, subMinute);
        return stage === 'sheet' || (stage != null && p.burningEscape?.fatal);
      })
      .sort((a, b) => (b.diedAt ?? 0) - (a.diedAt ?? 0) || b.id - a.id)
      .slice(0, this.capacity);

    let anyActiveCarry = false;
    const signature = dead
      .map((p) => {
        const stage = streetCorpseStage(p, w, subMinute);
        const pickup = stage === 'sheet' ? coronerPickupAt(p, now) : null;
        if (pickup) anyActiveCarry = true;
        return `${p.id}:${stage}:${pickup ? `${pickup.sheetLoaded ? 'L' : Math.round(pickup.sheetPos.x * 50)},${Math.round(pickup.sheetPos.y * 50)},${Math.round(pickup.sheetLiftY * 100)}` : 'g'}`;
      })
      .join('|');
    if (!anyActiveCarry && signature === this.signature) return;
    this.signature = signature;

    const counts: Record<MarkKind, number> = { sheet: 0, charred: 0 };
    for (const p of dead) {
      const stage = streetCorpseStage(p, w, subMinute);
      const kind: MarkKind = stage === 'sheet' ? 'sheet' : 'charred';
      const pickup = kind === 'sheet' ? coronerPickupAt(p, now) : null;
      if (pickup?.sheetLoaded) continue;

      const defaultAngle = (((p.id * 2654435761) >>> 0) / 0x100000000) * Math.PI * 2;
      const savedFacing = corpseFacingOf?.(p);
      const angle =
        pickup?.sheetYaw != null
          ? pickup.sheetYaw
          : savedFacing != null
            ? savedFacing - Math.PI / 2
            : defaultAngle;
      this.rotation.setFromAxisAngle(this.up, angle);

      const pos =
        pickup && pickup.sheetLiftY > 0
          ? projectWorldPoint
            ? projectWorldPoint(pickup.sheetPos)
            : pickup.sheetPos
          : at(p);
      const lift = pickup ? pickup.sheetLiftY : 0;
      this.matrix.compose(
        new THREE.Vector3(pos.x, groundY(pos.x, pos.y) + 0.012 + lift, pos.y),
        this.rotation,
        new THREE.Vector3(1, 1, 1),
      );
      const mesh = this.marks[kind];
      mesh.setMatrixAt(counts[kind]++, this.matrix);
    }
    for (const kind of ['sheet', 'charred'] as const) {
      const mesh = this.marks[kind];
      mesh.count = counts[kind];
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const mesh of Object.values(this.marks)) {
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
    }
    this.geometry.dispose();
  }
}
