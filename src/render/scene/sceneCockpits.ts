import * as THREE from 'three';
import { InstancePool } from '../pool';
import { sculptSeatedFirefighterGeometry, sculptSeatedOccupantGeometry } from '../sculptSeatedOccupants';

type SeatPose = 0 | 1;

function seatedMaterial(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ roughness: 0.79, metalness: 0.02, vertexColors: true });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aTint;
        attribute float aSeatPose;
        attribute vec3 aSeatPosition;
        attribute vec3 aSeatNormal;`)
      .replace('#include <color_vertex>', `#include <color_vertex>
        #if defined(USE_COLOR) && defined(USE_INSTANCING_COLOR)
          vColor.xyz = color.xyz * mix(vec3(1.0), instanceColor, aTint);
        #endif`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        objectNormal = mix(objectNormal, aSeatNormal, aSeatPose);`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        transformed = mix(transformed, aSeatPosition, aSeatPose);`);
  };
  material.customProgramCacheKey = () => 'seated-cockpit-v1';
  return material;
}

/** Both poses have the same topology and colors. An instance selects which pose to draw. */
class SeatedBatch {
  readonly instances: InstancePool;
  private readonly poses: THREE.InstancedBufferAttribute;
  readonly byPose: readonly [number[], number[]] = [[], []];

  constructor(scene: THREE.Scene, name: string, base: THREE.BufferGeometry, alternate: THREE.BufferGeometry, capacity: number) {
    base.setAttribute('aSeatPosition', alternate.getAttribute('position'));
    base.setAttribute('aSeatNormal', alternate.getAttribute('normal'));
    alternate.dispose();
    this.poses = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
    this.poses.setUsage(THREE.DynamicDrawUsage);
    base.setAttribute('aSeatPose', this.poses);
    this.instances = new InstancePool(base, seatedMaterial(), capacity, { color: true, dynamic: true });
    this.instances.mesh.name = name;
    this.instances.mesh.visible = false;
    scene.add(this.instances.mesh);
  }

  reset(): void {
    this.instances.reset();
    this.byPose[0].length = 0;
    this.byPose[1].length = 0;
  }

  push(matrix: THREE.Matrix4, color: THREE.Color, pose: SeatPose): void {
    const slot = this.instances.push(matrix, color);
    if (slot < 0) return;
    this.poses.setX(slot, pose);
    this.byPose[pose].push(slot);
  }

  commit(open: boolean): void {
    const { mesh, count } = this.instances;
    mesh.visible = open && count > 0;
    if (!mesh.visible) {
      mesh.count = 0;
      return;
    }
    const attributes = [mesh.instanceMatrix, mesh.instanceColor!, this.poses];
    for (const attr of attributes) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, count * attr.itemSize);
    }
    this.instances.commit();
    this.poses.needsUpdate = true;
  }
}

/** A view of the relevant seat instances without another mesh or render pass. */
export class SeatedOccupantInstances {
  constructor(private readonly batch: SeatedBatch, private readonly pose?: SeatPose) {}

  get mesh(): THREE.InstancedMesh {
    return this.batch.instances.mesh;
  }

  get count(): number {
    return this.pose == null ? this.batch.instances.count : this.batch.byPose[this.pose].length;
  }

  getMatrixAt(index: number, target: THREE.Matrix4): void {
    this.mesh.getMatrixAt(this.pose == null ? index : this.batch.byPose[this.pose][index], target);
  }

  getColorAt(index: number, target: THREE.Color): void {
    this.mesh.getColorAt(this.pose == null ? index : this.batch.byPose[this.pose][index], target);
  }

  reset(): void {
    this.batch.reset();
  }

  push(matrix: THREE.Matrix4, color: THREE.Color, pose: SeatPose = this.pose ?? 0): void {
    this.batch.push(matrix, color, pose);
  }

  commit(open: boolean): void {
    this.batch.commit(open);
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.batch.instances.dispose();
  }
}

export function buildCockpitOccupants(scene: THREE.Scene, roadsterCapacity: number, fireCapacity: number) {
  const roadster = new SeatedBatch(scene, 'speedster-cockpit-occupants',
    sculptSeatedOccupantGeometry('driver', 'high'), sculptSeatedOccupantGeometry('passenger', 'high'), roadsterCapacity);
  const fire = new SeatedBatch(scene, 'fire-engine-cab-crew',
    sculptSeatedFirefighterGeometry('driver', 'high'), sculptSeatedFirefighterGeometry('officer', 'high'), fireCapacity);
  return {
    openCarDrivers: new SeatedOccupantInstances(roadster, 0),
    openCarPassengers: new SeatedOccupantInstances(roadster, 1),
    fireCabCrew: new SeatedOccupantInstances(fire),
  };
}
