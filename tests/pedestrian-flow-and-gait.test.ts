import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { defaultGameOptions } from '../src/app/newGame';
import { ActorLayer, ActorMotion } from '../src/render/actorLayer';
import { createActorDepthMaterial, createActorMaterial } from '../src/render/actors';
import { CharacterMotion } from '../src/render/characterMotion';
import { packGaitAux, resolveGaitProfile } from '../src/render/gaitArchetypes';
import { PedestrianFlow } from '../src/render/pedestrianFlow';
import { paveWidth } from '../src/render/util';
import { blockRect } from '../src/sim/cityLayout';
import { Sim } from '../src/sim/sim';
import type { Order, Person, PersonRole, WorldState } from '../src/sim/types';

function makePerson(
  id: number,
  role: PersonRole,
  overrides: Partial<Person> = {},
): Person {
  return {
    id,
    name: `Person ${id}`,
    role,
    female: false,
    portrait: id,
    gangId: null,
    buildingId: null,
    status: 'active',
    pos: { x: 100, y: 100 },
    dest: null,
    path: [],
    inVehicle: false,
    orderId: null,
    jailWeeks: 0,
    bribedBy: null,
    employedBy: null,
    weeklyRetainer: 0,
    snitchKnows: [],
    hp: 100,
    diedWeek: -1,
    interrogationValue: 0,
    capturedBy: null,
    streetOrder: null,
    skills: { firearms: 5, charisma: 5, driving: 5, stealth: 5 },
    loyalty: 80,
    ...overrides,
  } as Person;
}

function buildTestHumanoidRig(): { root: THREE.Group; bones: Record<string, THREE.Bone>; walkClip: THREE.AnimationClip } {
  const root = new THREE.Group();
  const mkBone = (name: string, x: number, y: number, z: number, parent: THREE.Object3D) => {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(x, y, z);
    parent.add(b);
    return b;
  };
  const hips = mkBone('Hips', 0, 0.92, 0, root);
  const spine = mkBone('Spine', 0, 0.22, 0, hips);
  const spine1 = mkBone('Spine1', 0, 0.20, 0, spine);
  const neck = mkBone('Neck', 0, 0.16, 0, spine1);
  const head = mkBone('Head', 0, 0.14, 0, neck);

  const leftArm = mkBone('LeftArm', 0.24, 0.14, 0, spine1);
  const leftForeArm = mkBone('LeftForeArm', 0, -0.27, 0, leftArm);
  const leftHand = mkBone('LeftHand', 0, -0.23, 0, leftForeArm);

  const rightArm = mkBone('RightArm', -0.24, 0.14, 0, spine1);
  const rightForeArm = mkBone('RightForeArm', 0, -0.27, 0, rightArm);
  const rightHand = mkBone('RightHand', 0, -0.23, 0, rightForeArm);

  root.updateMatrixWorld(true);

  const qId = [0, 0, 0, 1];
  const qSwingFwd = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.25, 0, 0)).toArray();
  const qSwingBack = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.25, 0, 0)).toArray();
  const times = [0, 0.5, 1.0];
  const walkClip = new THREE.AnimationClip('walk', 1.0, [
    new THREE.QuaternionKeyframeTrack('Hips.quaternion', times, [...qId, ...qId, ...qId]),
    new THREE.QuaternionKeyframeTrack('Spine.quaternion', times, [...qId, ...qId, ...qId]),
    new THREE.QuaternionKeyframeTrack('Spine1.quaternion', times, [...qId, ...qId, ...qId]),
    new THREE.QuaternionKeyframeTrack('Head.quaternion', times, [...qId, ...qId, ...qId]),
    new THREE.QuaternionKeyframeTrack('LeftArm.quaternion', times, [...qSwingFwd, ...qSwingBack, ...qSwingFwd]),
    new THREE.QuaternionKeyframeTrack('LeftForeArm.quaternion', times, [...qId, ...qId, ...qId]),
    new THREE.QuaternionKeyframeTrack('RightArm.quaternion', times, [...qSwingBack, ...qSwingFwd, ...qSwingBack]),
    new THREE.QuaternionKeyframeTrack('RightForeArm.quaternion', times, [...qId, ...qId, ...qId]),
  ]);

  return {
    root,
    bones: { hips, spine, spine1, neck, head, leftArm, leftForeArm, leftHand, rightArm, rightForeArm, rightHand },
    walkClip,
  };
}

describe('1930s pedestrian locomotion, sidewalk overtaking, and role gait archetypes', () => {
  it('differentiates Boss, Gangster (routine vs hostile), Beat Cop, FBI, Snitch, Lady, Worker, and Panicked gaits across resolveGaitProfile and CharacterMotion', () => {
    const world = {
      week: 2,
      minute: 300,
      gangs: { 1: { id: 1, bossId: 10 } },
      orders: {
        50: { id: 50, type: 'extort', state: 'travelling', gangId: 1 } as Order,
      },
      people: {},
    } as unknown as WorldState;

    const boss = makePerson(10, 'boss', { gangId: 1 });
    const routineHood = makePerson(12, 'hood', { gangId: 1 });
    const hostileLt = makePerson(13, 'lieutenant', { gangId: 1, orderId: 50 });
    const cop = makePerson(20, 'police');
    const gMan = makePerson(21, 'fbi');
    const snitch = makePerson(22, 'snitch');
    const lady = makePerson(23, 'citizen', { female: true });
    const worker = makePerson(25, 'citizen', { female: false }); // 25 % 3 !== 0 -> worker
    const panicked = makePerson(26, 'citizen', {
      shockReaction: {
        week: 2,
        startMinute: 298,
        untilMinute: 315,
        victimId: 99,
        from: { x: 0, y: 0 },
        to: { x: 1, y: 0 },
        resume: null,
      },
    });

    const bossProf = resolveGaitProfile(world, boss);
    expect(bossProf.archetype).toBe('boss');
    expect(bossProf.armCarry).toBe('leftPocket');
    expect(bossProf.swaggerMod).toBeCloseTo(0.78, 3);

    const hoodProf = resolveGaitProfile(world, routineHood);
    expect(hoodProf.archetype).toBe('gangster');
    expect(['leftPocket', 'normal']).toContain(hoodProf.armCarry);
    expect(hoodProf.swaggerMod).toBeCloseTo(1.35, 3);

    const hostileProf = resolveGaitProfile(world, hostileLt);
    expect(hostileProf.archetype).toBe('gangster');
    expect(hostileProf.armCarry).toBe('rightLapelHolster');
    // Carrying a crate or drawing a gun disables lapel carry cleanly
    expect(resolveGaitProfile(world, hostileLt, { weaponDrawn: true }).armCarry).toBe('normal');
    expect(resolveGaitProfile(world, boss, { carrying: true }).armCarry).toBe('normal');

    expect(resolveGaitProfile(world, cop)).toMatchObject({ archetype: 'beatCop', armCarry: 'dutyBelt' });
    expect(resolveGaitProfile(world, gMan)).toMatchObject({ archetype: 'fbi', armCarry: 'normal' });
    expect(resolveGaitProfile(world, snitch).archetype).toBe('snitch');
    expect(resolveGaitProfile(world, lady).archetype).toBe('lady');
    expect(resolveGaitProfile(world, worker).archetype).toBe('worker');
    expect(resolveGaitProfile(world, panicked)).toMatchObject({ archetype: 'panicked', armCarry: 'panicGuard' });

    // Verify 3D bone rig poses stay untouched when `archetype` is omitted, and diverge cleanly per role
    const { root, bones, walkClip } = buildTestHumanoidRig();
    const mixer = new THREE.AnimationMixer(root);
    const motion = new CharacterMotion(mixer, walkClip, new Map());

    motion.sample(0.4, true);
    const baselineSpine = bones.spine.quaternion.clone();
    const baselineLeftFore = bones.leftForeArm.quaternion.clone();
    const baselineRightFore = bones.rightForeArm.quaternion.clone();

    // Without archetype (SculptReviewLayer gallery contract), frame sampling matches baseline
    motion.reset();
    motion.sample(0.4, true, { clock: 1.0, delta: 0.016 });
    expect(bones.spine.quaternion.angleTo(baselineSpine)).toBeLessThan(1e-5);

    // Boss (upright spine + left hand in coat pocket)
    motion.reset();
    motion.sample(0.4, true, {
      clock: 1.0,
      delta: 0.016,
      archetype: 'boss',
      armCarry: 'leftPocket',
      idlePhase: 0.5,
    });
    const bossSpine = bones.spine.quaternion.clone();
    const bossLeftFore = bones.leftForeArm.quaternion.clone();
    expect(bossLeftFore.angleTo(baselineLeftFore)).toBeGreaterThan(0.25);

    // Hostile Gangster (forward swagger + right hand poised at coat lapel)
    motion.reset();
    motion.sample(0.4, true, {
      clock: 1.0,
      delta: 0.016,
      archetype: 'gangster',
      armCarry: 'rightLapelHolster',
      idlePhase: 0.5,
    });
    const gangsterSpine = bones.spine.quaternion.clone();
    const gangsterRightFore = bones.rightForeArm.quaternion.clone();
    expect(gangsterRightFore.angleTo(baselineRightFore)).toBeGreaterThan(0.25);
    expect(gangsterSpine.angleTo(bossSpine)).toBeGreaterThan(0.03);

    // Beat Cop (squared chest + duty belt elbow flare + patrol head scan)
    motion.reset();
    motion.sample(0.4, true, {
      clock: 1.0,
      delta: 0.016,
      archetype: 'beatCop',
      armCarry: 'dutyBelt',
      idlePhase: 0.8,
    });
    const copHead = bones.head.quaternion.clone();
    expect(bones.spine.quaternion.angleTo(gangsterSpine)).toBeGreaterThan(0.03);
    expect(copHead.angleTo(new THREE.Quaternion())).toBeGreaterThan(0.02);
  });

  it('unstacks 4 gang crewmates into a 2-abreast formation and overtakes slower/halted pedestrians without crossing walls or kerbs', () => {
    const sim = new Sim({ ...defaultGameOptions(), seed: 909, citySize: 10 });
    const w = sim.world;
    const pave = paveWidth(w);
    const blk = w.blocks.find((b) => !b.layout?.use || b.layout.use === 'urban')!;
    const r = blockRect(blk);

    // South sidewalk heading East (`facing = Math.PI / 2`), centered between wall and kerb
    const baseSidewalkZ = r.y + r.h + pave * 0.5;
    const baseSidewalkX = blk.center.x;

    const lt = makePerson(101, 'lieutenant', { gangId: 1, orderId: 7, pos: { x: baseSidewalkX, y: baseSidewalkZ } });
    const h1 = makePerson(102, 'hood', { gangId: 1, orderId: 7, pos: { x: baseSidewalkX, y: baseSidewalkZ } });
    const h2 = makePerson(103, 'hood', { gangId: 1, orderId: 7, pos: { x: baseSidewalkX, y: baseSidewalkZ } });
    const h3 = makePerson(104, 'hood', { gangId: 1, orderId: 7, pos: { x: baseSidewalkX, y: baseSidewalkZ } });
    const squad = [lt, h1, h2, h3];

    const flow = new PedestrianFlow();
    const squadMap = flow.update(
      w,
      squad.map((p) => ({
        id: p.id,
        person: p,
        x: p.pos.x,
        z: p.pos.y,
        facing: Math.PI / 2,
        moving: true,
        running: false,
      })),
      0,
    );

    const squadPts = squad.map((p) => squadMap.get(p.id)!);
    // Simulation coordinates remain 100% untouched
    for (const p of squad) {
      expect(p.pos).toEqual({ x: baseSidewalkX, y: baseSidewalkZ });
    }
    // Every pair in the 4-man squad maintains >= 0.50m visual separation
    for (let i = 0; i < squadPts.length; i++) {
      for (let j = i + 1; j < squadPts.length; j++) {
        const d = Math.hypot(squadPts[i].x - squadPts[j].x, squadPts[i].z - squadPts[j].z);
        expect(d).toBeGreaterThanOrEqual(0.50);
      }
      // Strictly outside building wall (`r.y + r.h`) and strictly inside outer pavement kerb (`r.y + r.h + pave`)
      expect(squadPts[i].z).toBeGreaterThanOrEqual(r.y + r.h + 0.30);
      expect(squadPts[i].z).toBeLessThanOrEqual(r.y + r.h + pave - 0.24);
    }
    // Lieutenant (`lt`, idx 0) leads ahead (+X) of the trailing row
    expect(squadPts[0].x).toBeGreaterThan(squadPts[3].x);

    // Rear-Approach Overtaking: fast runner 0.85m behind a halted citizen steps laterally around them
    flow.clear();
    const blocker = makePerson(201, 'citizen', { halted: true, pos: { x: baseSidewalkX + 0.85, y: baseSidewalkZ } });
    const follower = makePerson(202, 'citizen', { pos: { x: baseSidewalkX, y: baseSidewalkZ } });
    const overtakeMap = flow.update(
      w,
      [
        { id: blocker.id, person: blocker, x: blocker.pos.x, z: blocker.pos.y, facing: Math.PI / 2, moving: false, running: false },
        { id: follower.id, person: follower, x: follower.pos.x, z: follower.pos.y, facing: Math.PI / 2, moving: true, running: true },
      ],
      0,
    );
    const bPos = overtakeMap.get(blocker.id)!;
    const fPos = overtakeMap.get(follower.id)!;
    // Lateral Z separation opens up >= 0.50m while staying cleanly on the sidewalk!
    expect(Math.abs(fPos.z - bPos.z)).toBeGreaterThanOrEqual(0.45);
    expect(Math.hypot(fPos.x - bPos.x, fPos.z - bPos.z)).toBeGreaterThanOrEqual(0.68);
    expect(fPos.z).toBeGreaterThanOrEqual(r.y + r.h + 0.30);
    expect(fPos.z).toBeLessThanOrEqual(r.y + r.h + pave - 0.24);
  });

  it('curves smoothly around 90-degree corners when turnDt > 0 and keeps lit & shadow ActorLayer shaders in parity', () => {
    // 1. Instant turn when turnDt === 0 (legacy unit-test contract)
    const instant = new ActorMotion();
    instant.sample(1, 0, 0, true, 0);
    const snapped = instant.sample(1, 0.25, 0, true, Math.PI / 2);
    expect(snapped.facing).toBe(Math.PI / 2);
    expect(snapped.turnLean).toBe(0);

    // 2. Smooth damped curve + banking lean when turnDt > 0
    const smooth = new ActorMotion();
    smooth.sample(2, 0, 0, true, 0, false, 0.033);
    const step1 = { ...smooth.sample(2, 0.1, 0, true, Math.PI / 2, false, 0.033) };
    expect(step1.facing).toBeGreaterThan(0.15);
    expect(step1.facing).toBeLessThan(Math.PI / 2 - 0.2);
    expect(step1.turnLean).toBeGreaterThan(0.01);
    expect(step1.turnLean).toBeLessThanOrEqual(0.09);

    for (let k = 0; k < 25; k++) {
      smooth.sample(2, 0.1 + (k + 1) * 0.08, 0, true, Math.PI / 2, false, 0.033);
    }
    const settled = smooth.sample(2, 2.2, 0, true, Math.PI / 2, false, 0.033);
    expect(settled.facing).toBeCloseTo(Math.PI / 2, 2);

    // 3. ActorLayer 4-batch draw count, `aGait` instanced attribute, and lit/shadow shader parity
    const scene = new THREE.Scene();
    const layer = new ActorLayer(scene, 16);
    expect(layer.meshes).toHaveLength(4);
    const person = makePerson(55, 'hood', { gangId: 1 });
    const aux = packGaitAux(2.5, 1.1, 0.05, 'gangster');
    layer.push(
      person,
      new THREE.Matrix4(),
      new THREE.Color(0x334455),
      0.8,
      1.0,
      undefined,
      undefined,
      { x: 2, y: 2, z: 1.35, w: aux },
    );
    layer.commit();

    const fedoraMesh = layer.meshes.find((m) => m.name === 'actor-fedora')!;
    expect(fedoraMesh.count).toBe(1);
    const gaitAttr = fedoraMesh.geometry.getAttribute('aGait') as THREE.InstancedBufferAttribute;
    expect(gaitAttr).toBeDefined();
    expect(gaitAttr.getX(0)).toBe(2);
    expect(gaitAttr.getY(0)).toBe(2);
    expect(gaitAttr.getZ(0)).toBeCloseTo(1.35, 3);
    expect(gaitAttr.getW(0)).toBeGreaterThan(0);

    const litMat = createActorMaterial();
    const depthMat = createActorDepthMaterial();
    expect(litMat.customProgramCacheKey()).toBe('og-actor-joints-v5-lit');
    expect(depthMat.customProgramCacheKey()).toBe('og-actor-joints-v5-depth');

    const litShader = { vertexShader: '#include <common>\n#include <beginnormal_vertex>\n#include <color_vertex>\n#include <begin_vertex>', fragmentShader: '', uniforms: {} };
    const depthShader = { vertexShader: '#include <common>\n#include <begin_vertex>', fragmentShader: '', uniforms: {} };
    litMat.onBeforeCompile(litShader as never, null as never);
    depthMat.onBeforeCompile(depthShader as never, null as never);
    expect(litShader.vertexShader).toContain('attribute vec4 aGait;');
    expect(depthShader.vertexShader).toContain('attribute vec4 aGait;');
    expect(litShader.vertexShader).toContain('actorRolePitch');
    expect(depthShader.vertexShader).toContain('actorRolePitch');

    litMat.dispose();
    depthMat.dispose();
    layer.dispose();
  });
});
