import * as THREE from 'three';
import type { Person } from '../sim/types';
import { characterStyle } from './characterPresentation';
import type {CharacterAction} from './characterActions';
import { ACTOR_STYLES, ACTOR_STRIDE_METRES, actorGeometry, createActorMaterial, createActorDepthMaterial, type ActorStyle } from './actors';
import type { CharacterWardrobe } from './characterWardrobe';

interface Batch {
  mesh: THREE.InstancedMesh;
  walk: THREE.InstancedBufferAttribute;
  skin: THREE.InstancedBufferAttribute;
  gait: THREE.InstancedBufferAttribute;
  count: number;
}

export interface ActorGaitVector {
  x: number;
  y: number;
  z: number;
  w: number;
}

const SKIN = [0xe7b38f, 0xca956f, 0xb67b55, 0x966244, 0x72472e, 0xd6a07c, 0xbb8868, 0xe1bda1];

export function actorStyleFor(person: Pick<Person, 'female' | 'role' | 'gangId' | 'id'>): ActorStyle {
  return characterStyle(person);
}

function wrapPi(angle: number): number {
  let a = (angle + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}

/** Rendering-only gait history. Monotone travelled distance avoids reversing the gait on west/north routes. */
export class ActorMotion {
  private samples = new Map<number, { x: number; z: number; phase: number; facing: number; turnLean: number }>();

  clear(): void { this.samples.clear(); }

  sample(
    id: number,
    x: number,
    z: number,
    moving: boolean,
    facing: number,
    running = false,
    turnDt = 0,
    strideScale = 1,
  ): { phase: number; facing: number; turnLean: number } {
    let previous = this.samples.get(id);
    if (!previous) {
      previous = { x, z, phase: ((id * 1.37) % (Math.PI * 2)), facing, turnLean: 0 };
      this.samples.set(id, previous);
    } else {
      const travelled = Math.hypot(x - previous.x, z - previous.z);
      const stride = (running ? ACTOR_STRIDE_METRES * 0.86 : ACTOR_STRIDE_METRES) * strideScale;
      // Camera culling, save restore or teleport must not animate a long unseen journey.
      if (moving && travelled < 12) previous.phase = (previous.phase + travelled * Math.PI * 2 / stride) % (Math.PI * 2);
      if (moving) {
        if (turnDt > 0 && travelled < 12) {
          const deltaAngle = wrapPi(facing - previous.facing);
          const rate = running ? 15.0 : 10.5;
          const step = deltaAngle * (1 - Math.exp(-rate * turnDt));
          previous.facing = wrapPi(previous.facing + step);
          const angularVel = step / Math.max(turnDt, 1e-4);
          previous.turnLean = Math.max(-0.09, Math.min(0.09, angularVel * 0.018));
        } else {
          previous.facing = facing;
          previous.turnLean = 0;
        }
      } else if (turnDt > 0) {
        previous.turnLean *= Math.exp(-12 * turnDt);
        if (Math.abs(previous.turnLean) < 1e-4) previous.turnLean = 0;
      }
      previous.x = x;
      previous.z = z;
    }
    return previous;
  }

  retain(ids: Set<number>): void {
    for (const id of this.samples.keys()) if (!ids.has(id)) this.samples.delete(id);
  }
}

/** Four geometry batches retain small draw-call counts while clothing and role silhouettes differ. */
export class ActorLayer {
  readonly meshes: THREE.InstancedMesh[] = [];
  private batches = new Map<ActorStyle, Batch>();
  private skinColor = new THREE.Color();
  private actionMatrix = new THREE.Matrix4();
  private fallRotation = new THREE.Matrix4();
  private wardrobeMatrix = new THREE.Matrix4();
  private wardrobeScale = new THREE.Matrix4();
  private wardrobeCoat = new THREE.Color();
  private disposed = false;

  constructor(scene: THREE.Scene, capacity: number) {
    for (const style of ACTOR_STYLES) {
      const geometry = actorGeometry(style);
      const walk = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2), 2);
      const skin = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
      const gait = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
      walk.setUsage(THREE.DynamicDrawUsage);
      skin.setUsage(THREE.DynamicDrawUsage);
      gait.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('aWalk', walk);
      geometry.setAttribute('aSkinColor', skin);
      geometry.setAttribute('aGait', gait);
      const mesh = new THREE.InstancedMesh(geometry, createActorMaterial(), capacity);
      mesh.name = `actor-${style}`;
      mesh.userData.actorStyle = style;
      mesh.userData.actorSkinColor = new THREE.Color(SKIN[0]).toArray();
      mesh.customDepthMaterial = createActorDepthMaterial();
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.setColorAt(0, new THREE.Color(1, 1, 1));
      mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.raycast = () => {};
      this.meshes.push(mesh);
      this.batches.set(style, { mesh, walk, skin, gait, count: 0 });
      scene.add(mesh);
    }
  }

  reset(): void { for (const batch of this.batches.values()) batch.count = 0; }

  push(person: Person, matrix: THREE.Matrix4, coat: THREE.Color, phase: number, amplitude: number, action?:CharacterAction,
    wardrobe?: CharacterWardrobe, gaitVec?: ActorGaitVector): void {
    const style = wardrobe?.body.sex === 'female' ? 'woman' : actorStyleFor(person);
    const batch = this.batches.get(style)!;
    if (batch.count >= batch.mesh.instanceMatrix.count) return;
    if (wardrobe) {
      // Distant figures remain one instanced draw per body style, while
      // keeping the same identity's height, build, skin and coat palette.
      this.wardrobeScale.makeScale(wardrobe.body.widthScale, wardrobe.heightScale * .94, wardrobe.body.depthScale);
      this.wardrobeMatrix.copy(matrix).multiply(this.wardrobeScale);
      matrix = this.wardrobeMatrix;
      coat = this.wardrobeCoat.setHex(wardrobe.outfit.coatColor);
    }
    const i = batch.count++;
    if(action?.kind==='death'||action?.kind==='burnDeath'){
      // The distant instanced body must also fall, including before HD loads.
      const amount=THREE.MathUtils.smoothstep(action.time,.22,action.kind==='burnDeath'?3:1.2);
      this.fallRotation.makeRotationX(-Math.PI/2*amount);
      this.fallRotation.setPosition(0,.19*amount,0);
      this.actionMatrix.copy(matrix).multiply(this.fallRotation);
      batch.mesh.setMatrixAt(i,this.actionMatrix);amplitude=0;
    }else batch.mesh.setMatrixAt(i, matrix);
    batch.mesh.setColorAt(i, coat);
    batch.walk.setXY(i, phase, amplitude);
    if (gaitVec && amplitude >= 0) {
      batch.gait.setXYZW(i, gaitVec.x, gaitVec.y, gaitVec.z, gaitVec.w);
    } else {
      batch.gait.setXYZW(i, 0, 0, 1, 0);
    }
    this.skinColor.setHex(wardrobe?.skinColor ?? SKIN[Math.abs(person.portrait | 0) % SKIN.length]);
    if(action?.kind==='burnDeath')this.skinColor.setHex(0x24211d);
    batch.skin.setXYZ(i, this.skinColor.r, this.skinColor.g, this.skinColor.b);
  }

  private upload(attribute: THREE.InstancedBufferAttribute, count: number): void {
    attribute.clearUpdateRanges();
    attribute.addUpdateRange(0, count * attribute.itemSize);
    attribute.needsUpdate = true;
  }

  commit(): void {
    for (const batch of this.batches.values()) {
      batch.mesh.count = batch.count;
      if (!batch.count) continue;
      this.upload(batch.mesh.instanceMatrix, batch.count);
      this.upload(batch.mesh.instanceColor!, batch.count);
      this.upload(batch.walk, batch.count);
      this.upload(batch.skin, batch.count);
      this.upload(batch.gait, batch.count);
    }
  }

  setVisible(visible: boolean): void {
    for (const mesh of this.meshes) mesh.visible = visible;
    if (!visible) { this.reset(); this.commit(); }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const mesh of this.meshes) {
      mesh.removeFromParent();
      mesh.dispose();
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      mesh.customDepthMaterial?.dispose();
    }
    this.batches.clear();
  }
}
