/**
 * Batched 3D architectural relief, modular ornament, and archetype dressing pools
 * for the procedural city renderer. Every pool uses a single InstancedMesh draw call
 * across the entire city and respects CUT_WALL cutaways, night illumination, selection
 * outlines, and battle-damage tinting.
 */

import * as THREE from 'three';
import type { Building } from '../../sim/types';
import { frontOf, type SectionMass } from '../architecture';
import {
  atriumSkylightGeometry,
  bayWindowStackGeometry,
  chamferCornerGeometry,
  copperFlecheGeometry,
  cornerClockBracketGeometry,
  cornerQuoinsGeometry,
  courtyardFenceGateGeometry,
  createDressedStoneTextures,
  entryPortalGeometry,
  GARAGE_GREEN_HEX,
  garageBayGeometry,
  glassRotundaDomeGeometry,
  LOADING_STEEL_HEX,
  newsprintRollStackGeometry,
  parapetEagleGeometry,
  policeLanternGeometry,
  policeLanternGlowGeometry,
  radioMastGeometry,
  rooftopVentGeometry,
  roundedCornerGeometry,
  rusticPlinthGeometry,
  windowTrimBandGeometry,
} from '../buildingDetails';
import { churchBelfryLayout } from '../ornamentLayout';
import { InstancePool } from '../pool';
import type { LotRenderContext, Profile } from '../profile';
import { KERB_H, r01, rint, STOREY_H } from '../util';
import type { SceneBuildingsHost } from './sceneBuildings';

export interface ArchitecturalDetailPools {
  bayWindows?: InstancePool;
  chamferCorners?: InstancePool;
  roundedCorners?: InstancePool;
  quoins?: InstancePool;
  rusticPlinths?: InstancePool;
  windowTrim?: InstancePool;
  courtyardGates?: InstancePool;
  atriumSkylights?: InstancePool;
  glassRotundas?: InstancePool;
  policeLanterns?: InstancePool;
  policeLanternGlow?: InstancePool;
  policeLanternGlowMat?: THREE.MeshBasicMaterial;
  cornerClocks?: InstancePool;
  radioMasts?: InstancePool;
  garageBays?: InstancePool;
  newsprintRolls?: InstancePool;
  copperFleches?: InstancePool;
  parapetEagles?: InstancePool;
  entryPortals?: InstancePool;
  rooftopVents?: InstancePool;
}

const LIMESTONE_LIGHT = new THREE.Color(0xbca989);
const LIMESTONE_WARM = new THREE.Color(0xaa9676);
const GRANITE_DARK = new THREE.Color(0x504e4b);
const BROWNSTONE_TRIM = new THREE.Color(0x704d3e);
const AWNING_GREEN = new THREE.Color(0x214e36);
const AWNING_BURGUNDY = new THREE.Color(0x6c2429);
const GARAGE_GREEN = new THREE.Color(GARAGE_GREEN_HEX);
const LOADING_STEEL = new THREE.Color(LOADING_STEEL_HEX);
const BRICK_FACADES = new Set([0, 1, 2, 8, 12, 13, 15, 17, 19]);

/**
 * Harmonious masonry tints matching each of the 20 1930s facade palettes so projecting
 * 3D bay windows and chamfered corners match the exact brick/stone hue of their parent wing.
 */
const FACADE_MASONRY_TINTS: readonly THREE.Color[] = [
  new THREE.Color(0x8e4c39), // 0: redBrick
  new THREE.Color(0x6f5240), // 1: brownBrick
  new THREE.Color(0xb08f50), // 2: buffBrick
  new THREE.Color(0xbca989), // 3: limestone
  new THREE.Color(0x9e9078), // 4: stucco
  new THREE.Color(0x827d73), // 5: church
  new THREE.Color(0x525150), // 6: darkGranite
  new THREE.Color(0xbe9a76), // 7: terracottaDeco
  new THREE.Color(0x644236), // 8: sootedBrick
  new THREE.Color(0xb7a88d), // 9: paintedClapboard
  new THREE.Color(0xc4b89e), // 10: glazedBrick
  new THREE.Color(0x454947), // 11: castIronLoft
  new THREE.Color(0x8c4d37), // 12: chicagoCommonBrick
  new THREE.Color(0x6b4638), // 13: brownstoneRow
  new THREE.Color(0xb8ab8e), // 14: artDecoLimestone
  new THREE.Color(0x763228), // 15: tapestryBrick
  new THREE.Color(0xc0b396), // 16: creamTerraCotta
  new THREE.Color(0x6a4033), // 17: industrialSteelSash
  new THREE.Color(0xb9ac8f), // 18: beauxArtsAshlar
  new THREE.Color(0x7b4433), // 19: ghostSignBrick
];

function wingMasonryTint(facadeIdx: number): THREE.Color {
  return FACADE_MASONRY_TINTS[facadeIdx] ?? LIMESTONE_WARM;
}

/** Initialize all batched procedural 3D detail pools and return them for `host.decor`. */
export function buildArchitecturalDetailPools(host: SceneBuildingsHost, nB: number): InstancePool[] {
  const dressedStone = createDressedStoneTextures();
  const stoneAlbedo = host.ownedTextures.own(dressedStone.albedo);
  const stoneBump = host.ownedTextures.own(dressedStone.bump);

  const stoneDetailMat = new THREE.MeshStandardMaterial({
    map: stoneAlbedo,
    bumpMap: stoneBump,
    bumpScale: 0.028,
    roughness: 0.90,
    metalness: 0.03,
    vertexColors: true,
  });
  const reliefMat = new THREE.MeshStandardMaterial({
    map: stoneAlbedo,
    bumpMap: stoneBump,
    bumpScale: 0.024,
    roughness: 0.88,
    metalness: 0.04,
    vertexColors: true,
  });
  const ironDetailMat = new THREE.MeshStandardMaterial({
    roughness: 0.58,
    metalness: 0.38,
    vertexColors: true,
  });
  const glassDetailMat = host.skylightMat ?? new THREE.MeshStandardMaterial({
    roughness: 0.36,
    metalness: 0.22,
    vertexColors: true,
    emissive: new THREE.Color(0xffc978),
    emissiveIntensity: 0.04,
  });
  const policeGlowMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0x2d8cff),
    transparent: true,
    opacity: 0.88,
  });
  host.policeLanternGlowMat = policeGlowMat;

  const bayGeo = bayWindowStackGeometry();
  const chamferGeo = chamferCornerGeometry();
  const roundedGeo = roundedCornerGeometry();
  const quoinGeo = cornerQuoinsGeometry();
  const plinthGeo = rusticPlinthGeometry();
  const trimGeo = windowTrimBandGeometry();
  const gateGeo = courtyardFenceGateGeometry();
  const atriumGeo = atriumSkylightGeometry();
  const rotundaGeo = glassRotundaDomeGeometry();
  const lanternGeo = policeLanternGeometry();
  const lanternGlowGeo = policeLanternGlowGeometry();
  const clockGeo = cornerClockBracketGeometry();
  const mastGeo = radioMastGeometry();
  const garageGeo = garageBayGeometry();
  const rollsGeo = newsprintRollStackGeometry();
  const flecheGeo = copperFlecheGeometry();
  const eagleGeo = parapetEagleGeometry();
  const portalGeo = entryPortalGeometry();
  const ventGeo = rooftopVentGeometry();

  host.bayWindows = new InstancePool(bayGeo, reliefMat, nB * 3 + 256, { color: true, castShadow: true, receiveShadow: true });
  host.chamferCorners = new InstancePool(chamferGeo, reliefMat, nB + 256, { color: true, castShadow: true, receiveShadow: true });
  host.roundedCorners = new InstancePool(roundedGeo, reliefMat, 128, { color: true, castShadow: true, receiveShadow: true });
  host.quoins = new InstancePool(quoinGeo, reliefMat, nB * 4 + 512, { color: true, castShadow: true, receiveShadow: true });
  host.rusticPlinths = new InstancePool(plinthGeo, stoneDetailMat, nB * 3 + 512, { color: true, castShadow: true, receiveShadow: true });
  host.windowTrim = new InstancePool(trimGeo, stoneDetailMat, nB * 4 + 512, { color: true, castShadow: true, receiveShadow: true });
  host.courtyardGates = new InstancePool(gateGeo, reliefMat, Math.max(128, Math.ceil(nB * 0.5)), { color: true, castShadow: true, receiveShadow: true });
  host.atriumSkylights = new InstancePool(atriumGeo, glassDetailMat, 128, { color: true, castShadow: true, receiveShadow: true });
  host.glassRotundas = new InstancePool(rotundaGeo, glassDetailMat, 64, { color: true, castShadow: true, receiveShadow: true });
  host.policeLanterns = new InstancePool(lanternGeo, ironDetailMat, 128, { castShadow: true });
  host.policeLanternGlow = new InstancePool(lanternGlowGeo, policeGlowMat, 128, {});
  host.cornerClocks = new InstancePool(clockGeo, reliefMat, 64, { castShadow: true });
  host.radioMasts = new InstancePool(mastGeo, ironDetailMat, 64, { castShadow: true });
  host.garageBays = new InstancePool(garageGeo, reliefMat, 128, { color: true, castShadow: true, receiveShadow: true });
  host.newsprintRolls = new InstancePool(rollsGeo, reliefMat, 64, { castShadow: true, receiveShadow: true });
  host.copperFleches = new InstancePool(flecheGeo, reliefMat, 32, { castShadow: true, receiveShadow: true });
  host.parapetEagles = new InstancePool(eagleGeo, reliefMat, 16, { color: true, castShadow: true, receiveShadow: true });
  host.entryPortals = new InstancePool(portalGeo, stoneDetailMat, nB * 2 + 256, { color: true, castShadow: true, receiveShadow: true });
  host.rooftopVents = new InstancePool(ventGeo, ironDetailMat, nB * 2 + 256, { castShadow: true, receiveShadow: true });

  for (const g of [
    bayGeo, chamferGeo, roundedGeo, quoinGeo, plinthGeo, trimGeo, gateGeo, atriumGeo,
    rotundaGeo, lanternGeo, lanternGlowGeo, clockGeo, mastGeo, garageGeo, rollsGeo, flecheGeo, eagleGeo,
    portalGeo, ventGeo,
  ]) {
    g.dispose();
  }

  return [
    host.bayWindows,
    host.chamferCorners,
    host.roundedCorners,
    host.quoins,
    host.rusticPlinths,
    host.windowTrim,
    host.courtyardGates,
    host.atriumSkylights,
    host.glassRotundas,
    host.policeLanterns,
    host.policeLanternGlow,
    host.cornerClocks,
    host.radioMasts,
    host.garageBays,
    host.newsprintRolls,
    host.copperFleches,
    host.parapetEagles,
    host.entryPortals,
    host.rooftopVents,
  ];
}

export interface PlaceDetailsParams {
  host: SceneBuildingsHost;
  b: Building;
  prof: Profile;
  masses: SectionMass[];
  facadeIdx: number;
  yaw: number;
  lowered: boolean;
  frontCut: boolean;
  fireStage: string | null;
  renderContext: LotRenderContext;
  local: (dx: number, dz: number) => [number, number];
}

/**
 * Populate batched 3D architectural relief, archetype signatures, courtyard gates,
 * bay windows, chamfer/rounded corners, quoins, skylights, police lanterns, radio masts,
 * clocks, and extra rooftop density for one building.
 */
export function placeBuildingDetails(params: PlaceDetailsParams): number {
  const { host, b, prof, masses, facadeIdx, yaw, lowered, frontCut, fireStage, renderContext, local } = params;
  if (prof.ruin || masses.length === 0) return 0;

  let extraTop = 0;
  const arch = prof.archetype;
  const wallTint = host.colorScratch;
  const workColor = host.tintScratch;

  const setTinted = (base: THREE.Color) => {
    workColor.copy(base).multiply(wallTint);
    if (fireStage) workColor.multiplyScalar(0.32);
    return workColor;
  };

  const put = (
    pool: InstancePool | undefined,
    dx: number,
    y: number,
    dz: number,
    sx: number,
    sy: number,
    sz: number,
    extraYaw = 0,
    color?: THREE.Color,
    includePick = false,
  ) => {
    if (!pool) return;
    const [wx, wz] = local(dx, dz);
    host.dummy.position.set(wx, KERB_H + y, wz);
    host.dummy.rotation.set(0, yaw + extraYaw, 0);
    host.dummy.scale.set(sx, sy, sz);
    host.dummy.updateMatrix();
    const idx = color ? pool.push(host.dummy.matrix, color) : pool.push(host.dummy.matrix);
    if (includePick && idx >= 0) {
      host.buildingPickBounds.include(pool.mesh.geometry, host.dummy.matrix);
    }
  };

  // Helper: place corner quoins on 1..4 corners of a ground mass (hidden in cutaway!)
  const addQuoinsOnMass = (m: SectionMass, tint: THREE.Color, corners: readonly [number, number][] = [[1, 1], [-1, 1], [1, -1], [-1, -1]]) => {
    if (lowered || !host.quoins || m.h < STOREY_H * 1.8) return;
    const col = setTinted(tint);
    const baseY = m.y === 0 ? Math.min(STOREY_H * 0.95, m.h * 0.28) : m.y;
    const qH = m.y + m.h - baseY - 0.35;
    if (qH < 2.4) return;
    for (const [cx, cz] of corners) {
      const qYaw = cx > 0 && cz > 0 ? 0 : cx < 0 && cz > 0 ? -Math.PI / 2 : cx < 0 && cz < 0 ? Math.PI : Math.PI / 2;
      put(host.quoins, m.dx + cx * (m.w * 0.5), baseY, m.dz + cz * (m.d * 0.5), 1, qH, 1, qYaw, col);
    }
  };

  // Helper: place 45° chamfered corner bay matched to the wing's masonry palette (hidden in cutaway!)
  const addChamferOnCorner = (m: SectionMass, cx: 1 | -1, cz: 1 | -1, _tint: THREE.Color, heightScale = 1.0) => {
    if (lowered || !host.chamferCorners || m.h < STOREY_H * 1.8) return;
    const col = setTinted(wingMasonryTint(m.facade ?? facadeIdx));
    const cYaw = cx > 0 && cz > 0 ? 0 : cx < 0 && cz > 0 ? -Math.PI / 2 : cx < 0 && cz < 0 ? Math.PI : Math.PI / 2;
    put(host.chamferCorners, m.dx + cx * (m.w * 0.5), m.y, m.dz + cz * (m.d * 0.5), 1, m.h * heightScale, 1, cYaw, col);
  };

  // Helper: place rusticated stone plinth base course (0..1.18m, keeping ground-floor windows & night lights clear!)
  // plus a crisp projecting 1st-storey limestone belt-course entablature at y = heightMetres.
  const addRusticPlinth = (m: SectionMass, tint: THREE.Color, heightMetres = STOREY_H * 0.96) => {
    if (!host.rusticPlinths || m.y > 0.01) return;
    const baseH = Math.min(1.18, m.h - 0.12);
    if (baseH < 0.5) return;
    const col = setTinted(tint);
    put(host.rusticPlinths, m.dx, 0, m.dz, m.w + 0.16, baseH, m.d + 0.16, 0, col);
    // Projecting stone belt course crowning the 1st storey above ground-floor windows (hidden in cutaway!)
    if (!frontCut && m.h > heightMetres + 0.5) {
      put(host.rusticPlinths, m.dx, heightMetres - 0.12, m.dz, m.w + 0.22, 0.20, m.d + 0.22, 0, col);
    }
  };

  // Helper: place sleek continuous 4-sided stone stringcourses between upper storeys (hidden in cutaway!)
  const addWindowTrimBands = (m: SectionMass, tint: THREE.Color, _sides?: readonly ('front' | 'right' | 'left' | 'back')[]) => {
    if (lowered || !host.windowTrim || m.h < STOREY_H * 2.8) return;
    const col = setTinted(tint);
    const storeys = Math.round(m.h / STOREY_H);
    // Place an architectural upper attic belt-course below the top storey (classic 1930s tripartite facade division!)
    if (storeys >= 4) {
      const atticY = m.y + (storeys - 1) * STOREY_H - 0.10;
      put(host.windowTrim, m.dx, atticY, m.dz, m.w + 0.22, 0.19, m.d + 0.22, 0, col);
    }
    if (storeys >= 6) {
      const midY = m.y + 2 * STOREY_H - 0.10;
      put(host.windowTrim, m.dx, midY, m.dz, m.w + 0.20, 0.17, m.d + 0.20, 0, col);
    }
  };

  // Helper: place pair of glowing cobalt-blue precinct police lanterns flanking a doorway
  const addPoliceLanternPair = (cx: number, cz: number, extraYaw = 0, halfSpread = 1.45) => {
    if (frontCut) return;
    const cosA = Math.cos(extraYaw);
    const sinA = Math.sin(extraYaw);
    for (const s of [-1, 1] as const) {
      const lx = cx + s * halfSpread * cosA;
      const lz = cz - s * halfSpread * sinA;
      put(host.policeLanterns, lx, 2.35, lz, 1, 1, 1, extraYaw);
      put(host.policeLanternGlow, lx, 2.35, lz, 1, 1, 1, extraYaw);
    }
  };

  // Helper: place multi-stoop entrance + door + carved stone portal surround on a street-facing wing
  const addExtraEntrance = (dx: number, dz: number, extraYaw: number) => {
    const doorPool = frontCut ? host.cutawayDoors : host.entryDoors;
    put(doorPool, dx, 0, dz, 1.05, 1, 1, extraYaw, wallTint);
    if (!frontCut) {
      if (host.entryPortals) {
        put(host.entryPortals, dx, 0, dz, 1, 1, 1, extraYaw, setTinted(LIMESTONE_WARM));
      }
      if (host.stoops) {
        const sOff = 0.42;
        put(host.stoops, dx + Math.sin(extraYaw) * sOff, 0, dz + Math.cos(extraYaw) * sOff, 1.05, 1.0, 1.05, extraYaw, setTinted(LIMESTONE_WARM));
      }
    }
  };

  // Helper: add extra rooftop props on unified full-block apartments & large landmarks
  const addRichApartmentRoofProps = (extraTanks = 1) => {
    if (lowered) return;
    const roofMasses = masses.filter(m => m.cap && m.h >= STOREY_H * 2.5);
    for (let i = 0; i < roofMasses.length; i++) {
      const m = roofMasses[i];
      const ry = m.y + m.h - 0.08;
      // Bulkhead on secondary wings
      if (i > 0 && i <= 2 && m.w >= 5 && m.d >= 5) {
        put(host.bulkheads, m.dx + (i % 2 === 0 ? -m.w * 0.16 : m.w * 0.16), ry - 0.12, m.dz, 1, 1, 1);
      }
      // Skylights along wings
      if (m.w >= 6 && m.d >= 6) {
        put(host.skylights, m.dx, ry + 0.12, m.dz + (i % 2 === 0 ? m.d * 0.14 : -m.d * 0.14), 1.15, 1.05, 1.15);
      }
      // Galvanized rooftop ventilator & exhaust duct cluster
      if (m.w >= 5.5 && m.d >= 5.5 && host.rooftopVents) {
        put(host.rooftopVents, m.dx - m.w * 0.24, ry + 0.06, m.dz + m.d * 0.22, 1, 1, 1, i * 1.1);
      }
      // Brick chimneys with clay flue pots along outer parapet edge
      if (i < 3) {
        put(host.chimneys, m.dx + m.w * 0.34, ry - 0.16, m.dz - m.d * 0.26, 0.72, 0.56 + (i % 2) * 0.14, 0.72);
      }
    }
    if (extraTanks > 0 && roofMasses.length > 1) {
      const mTank = roofMasses[1];
      put(host.tanks, mTank.dx - mTank.w * 0.18, mTank.y + mTank.h - 0.14, mTank.dz + mTank.d * 0.14, 0.86, 0.86, 0.86, 0.5);
    }
  };

  const m0 = masses[0];

  // =========================================================================
  // 1. PURE APARTMENT BLOCK ARCHETYPES (5 distinct unified full-block designs)
  // =========================================================================
  if (arch === 'aptArtDecoForecourt') {
    // (a) U-Shaped Art-Deco Forecourt Block (apt3.jpg)
    for (const m of masses) {
      if (m.role === 'tower' || m.role === 'lobby') addRusticPlinth(m, LIMESTONE_LIGHT, STOREY_H * 0.94);
    }
    const leftTower = masses[0];
    const rightTower = masses[1];
    const rearCore = masses[2];
    const lobby = masses.find(m => m.role === 'lobby');
    // Wrought-iron forecourt fence + arched double gate spanning between twin 6-storey towers
    if (!frontCut && leftTower && rightTower) {
      const gapW = Math.max(4, (rightTower.dx - rightTower.w * 0.5) - (leftTower.dx + leftTower.w * 0.5));
      put(host.courtyardGates, 0, 0, prof.depth * 0.5 - 0.55, gapW + 0.4, 1, 1, 0, setTinted(LIMESTONE_LIGHT));
    }
    // Lobby vestibule entrance + flanking tower entrances
    if (lobby) addExtraEntrance(lobby.dx, lobby.dz + lobby.d * 0.5 + 0.08, 0);
    if (rightTower) addExtraEntrance(rightTower.dx, rightTower.dz + rightTower.d * 0.5 + 0.08, 0);
    if (rightTower) addExtraEntrance(rightTower.dx + rightTower.w * 0.5 + 0.08, rightTower.dz, Math.PI / 2);
    // Art-Deco vertical limestone pilasters on twin towers + inner courtyard fire escapes
    if (!lowered && leftTower && rightTower) {
      addWindowTrimBands(leftTower, LIMESTONE_LIGHT, ['front', 'left']);
      addWindowTrimBands(rightTower, LIMESTONE_LIGHT, ['front', 'right']);
      // Inner courtyard fire escapes on rear core & tower cheeks
      if (rearCore) {
        for (let lv = 1; lv <= 4; lv++) {
          put(host.fireEscapes, rearCore.dx, lv * STOREY_H, rearCore.dz + rearCore.d * 0.5 + 0.06, 0.95, 1, 1, 0);
          put(host.fireEscapes, rightTower.dx - rightTower.w * 0.5 - 0.06, lv * STOREY_H, rightTower.dz - 1.2, 0.85, 1, 1, -Math.PI / 2);
        }
      }
    }
    addRichApartmentRoofProps(1);
  } else if (arch === 'aptBeauxArtsStepDown') {
    // (b) Beaux-Arts Corner Tower + Rowhouse Step-Down (apt1.jpg)
    for (const m of masses) addRusticPlinth(m, LIMESTONE_LIGHT, STOREY_H * 0.94);
    const tower = masses[0]; // 6-storey burgundy corner tower (+X, +Z)
    const rear = masses[1];  // 5-storey rear wing
    const row = masses[2];   // 3-storey cream limestone walk-up wing (-X, +Z)
    // 45° chamfered corner bay + quoins on the tall burgundy corner tower
    if (tower) {
      addChamferOnCorner(tower, 1, 1, LIMESTONE_WARM, 0.99);
      addQuoinsOnMass(tower, LIMESTONE_LIGHT, [[-1, 1], [1, -1]]);
      addWindowTrimBands(tower, LIMESTONE_LIGHT, ['front', 'right']);
      addExtraEntrance(tower.dx + tower.w * 0.5 + 0.08, tower.dz, Math.PI / 2);
    }
    // Projecting 3-sided 3D bay window stacks along the 3-storey cream limestone row wing!
    if (!lowered && row && host.bayWindows) {
      const bayH = row.h - STOREY_H * 0.95 - 0.35;
      const bayCol = setTinted(wingMasonryTint(row.facade ?? facadeIdx));
      if (bayH > 2.5) {
        put(host.bayWindows, row.dx - row.w * 0.24, STOREY_H * 0.95, row.dz + row.d * 0.5, 1.05, bayH, 1.05, 0, bayCol);
        put(host.bayWindows, row.dx + row.w * 0.24, STOREY_H * 0.95, row.dz + row.d * 0.5, 1.05, bayH, 1.05, 0, bayCol);
        put(host.bayWindows, row.dx - row.w * 0.5, STOREY_H * 0.95, row.dz - row.d * 0.16, 1.05, bayH, 1.05, -Math.PI / 2, bayCol);
      }
    }
    if (row) addExtraEntrance(row.dx, row.dz + row.d * 0.5 + 0.08, 0);
    // Arched stone & iron courtyard gate enclosing the courtyard recess between row wing & tower
    if (!frontCut && tower && row) {
      const gapW = Math.max(3.6, (tower.dx - tower.w * 0.5) - (row.dx + row.w * 0.5));
      const midX = ((row.dx + row.w * 0.5) + (tower.dx - tower.w * 0.5)) * 0.5;
      put(host.courtyardGates, midX, 0, prof.depth * 0.5 - 0.5, gapW + 0.3, 1, 1, 0, setTinted(LIMESTONE_LIGHT));
    }
    if (!lowered && rear) {
      for (let lv = 1; lv <= 3; lv++) {
        put(host.fireEscapes, rear.dx - 1.5, lv * STOREY_H, rear.dz + rear.d * 0.5 + 0.06, 0.9, 1, 1, 0);
      }
    }
    addRichApartmentRoofProps(1);
  } else if (arch === 'aptMultiWingBrick') {
    // (c) Asymmetric Multi-Wing Brick Block (apt4.jpg)
    const ochre = masses[0]; // 4-storey golden ochre corner wing (-X, +Z)
    const russet = masses[1]; // 6-storey russet rear wing
    const brownstone = masses[2]; // 3-storey dark brownstone wing (+X, +Z)
    if (ochre) {
      addRusticPlinth(ochre, LIMESTONE_LIGHT, STOREY_H * 0.96);
      addChamferOnCorner(ochre, -1, 1, LIMESTONE_WARM, 0.99);
      addQuoinsOnMass(ochre, LIMESTONE_LIGHT, [[1, 1]]);
      addWindowTrimBands(ochre, LIMESTONE_WARM, ['front', 'left']);
    }
    if (russet) {
      addRusticPlinth(russet, BROWNSTONE_TRIM, STOREY_H * 0.92);
      addQuoinsOnMass(russet, LIMESTONE_WARM, [[-1, -1], [1, -1]]);
      if (!lowered) {
        for (let lv = 1; lv <= 4; lv++) {
          put(host.fireEscapes, russet.dx, lv * STOREY_H, russet.dz + russet.d * 0.5 + 0.06, 0.95, 1, 1, 0);
        }
      }
    }
    if (brownstone) {
      addRusticPlinth(brownstone, BROWNSTONE_TRIM, STOREY_H * 0.90);
      addExtraEntrance(brownstone.dx, brownstone.dz + brownstone.d * 0.5 + 0.08, 0);
      if (!lowered && host.bayWindows) {
        const bayH = brownstone.h - STOREY_H * 0.92 - 0.35;
        const bCol = setTinted(BROWNSTONE_TRIM);
        if (bayH > 2.2) {
          put(host.bayWindows, brownstone.dx - brownstone.w * 0.24, STOREY_H * 0.92, brownstone.dz + brownstone.d * 0.5, 1.0, bayH, 1.0, 0, bCol);
          put(host.bayWindows, brownstone.dx + brownstone.w * 0.24, STOREY_H * 0.92, brownstone.dz + brownstone.d * 0.5, 1.0, bayH, 1.0, 0, bCol);
          put(host.bayWindows, brownstone.dx + brownstone.w * 0.5, STOREY_H * 0.92, brownstone.dz, 1.0, bayH, 1.0, Math.PI / 2, bCol);
        }
      }
    }
    addRichApartmentRoofProps(2);
  } else if (arch === 'aptTenementBoiler') {
    // (d) Working-Class Tenement with Boiler Annex (apt2.jpg)
    for (const m of masses) {
      if (m.role !== 'annex') addRusticPlinth(m, GRANITE_DARK, STOREY_H * 0.94);
    }
    const leftW = masses[0];
    const rightW = masses[1];
    const annex = masses.find(m => m.role === 'annex');
    if (leftW) {
      addChamferOnCorner(leftW, -1, 1, GRANITE_DARK, 0.99);
      addExtraEntrance(leftW.dx, leftW.dz + leftW.d * 0.5 + 0.08, 0);
    }
    if (rightW) {
      addChamferOnCorner(rightW, 1, 1, GRANITE_DARK, 0.99);
      addExtraEntrance(rightW.dx, rightW.dz + rightW.d * 0.5 + 0.08, 0);
      if (!lowered) {
        // Inner courtyard & street-side iron fire escapes
        for (let lv = 1; lv <= 3; lv++) {
          put(host.fireEscapes, rightW.dx - rightW.w * 0.5 - 0.06, lv * STOREY_H, rightW.dz + 2.0, 0.9, 1, 1, -Math.PI / 2);
          put(host.fireEscapes, rightW.dx + rightW.w * 0.5 + 0.06, lv * STOREY_H, rightW.dz - 1.0, 0.9, 1, 1, Math.PI / 2);
        }
      }
    }
    if (!lowered && annex) {
      // Boiler chimney stack rising off the 1-storey courtyard boiler annex
      put(host.chimneys, annex.dx + annex.w * 0.25, annex.h - 0.1, annex.dz - annex.d * 0.15, 0.85, 0.95, 0.85);
    }
    addRichApartmentRoofProps(2);
  } else if (arch === 'aptEnclosedCourtyard') {
    // (e) Classic Enclosed Courtyard Block
    for (const m of masses) addRusticPlinth(m, LIMESTONE_WARM, STOREY_H * 0.94);
    addChamferOnCorner(m0, 1, 1, LIMESTONE_LIGHT, 0.99);
    addChamferOnCorner(m0, -1, 1, LIMESTONE_LIGHT, 0.99);
    addWindowTrimBands(m0, LIMESTONE_LIGHT, ['front']);
    addExtraEntrance(m0.dx - m0.w * 0.28, m0.dz + m0.d * 0.5 + 0.08, 0);
    addExtraEntrance(m0.dx + m0.w * 0.28, m0.dz + m0.d * 0.5 + 0.08, 0);
    if (!lowered && host.bayWindows) {
      const bayH = m0.h - STOREY_H * 0.96 - 0.4;
      const bCol = setTinted(wingMasonryTint(m0.facade ?? facadeIdx));
      if (bayH > 3) {
        put(host.bayWindows, m0.dx - m0.w * 0.14, STOREY_H * 0.96, m0.dz + m0.d * 0.5, 1.05, bayH, 1.05, 0, bCol);
        put(host.bayWindows, m0.dx + m0.w * 0.14, STOREY_H * 0.96, m0.dz + m0.d * 0.5, 1.05, bayH, 1.05, 0, bCol);
      }
    }
    addRichApartmentRoofProps(1);
  }

  // =========================================================================
  // 2. CHURCH ARCHETYPES (4 distinct variations)
  // =========================================================================
  else if (arch === 'churchTwinSpireCathedral') {
    // (d) Monumental Twin-Spire Limestone Cathedral (church4.jpg):
    // Second matching front spire + slender oxidized verdigris-copper crossing fleche!
    if (!lowered) {
      const secondTower = masses.find((m, idx) => idx > 1 && m.role === 'tower');
      if (secondTower) {
        const layout = churchBelfryLayout(secondTower);
        put(host.spires, layout.x, layout.baseY, layout.z, layout.scaleXZ, layout.scaleY, layout.scaleXZ, 0, wallTint, true);
        extraTop = Math.max(extraTop, layout.top);
      }
      // Slender green-copper Gothic crossing fleche over the nave/transept crossing
      const trans = masses.find(m => m.role === 'transept');
      const crossingY = m0.h + prof.roofHeight * 0.85;
      const flecheH = 11.5;
      put(host.copperFleches, 0, crossingY, trans ? trans.dz : -prof.depth * 0.08, 1.35, flecheH, 1.35, 0, undefined, true);
      extraTop = Math.max(extraTop, crossingY + flecheH);
    }
  } else if (arch === 'churchGeorgianSteeple') {
    // (c) Georgian Revival Steeple Church: red brick with crisp cream limestone corner quoins + clock dial on steeple!
    addQuoinsOnMass(m0, LIMESTONE_LIGHT);
    for (const m of masses) {
      if (m.role === 'wing') addQuoinsOnMass(m, LIMESTONE_LIGHT);
    }
    if (!lowered && masses[1]) {
      const steeple = masses[1];
      const clockY = steeple.h * 0.82;
      const rOff = steeple.d * 0.5 + 0.08;
      // 4-sided Georgian steeple clock dials readable from every isometric camera angle
      put(host.stationClocks, steeple.dx, clockY, steeple.dz + rOff, 1.12, 1.12, 1.12, 0);
      put(host.stationClocks, steeple.dx, clockY, steeple.dz - rOff, 1.12, 1.12, 1.12, Math.PI);
      put(host.stationClocks, steeple.dx + steeple.w * 0.5 + 0.08, clockY, steeple.dz, 1.12, 1.12, 1.12, Math.PI / 2);
      put(host.stationClocks, steeple.dx - steeple.w * 0.5 - 0.08, clockY, steeple.dz, 1.12, 1.12, 1.12, -Math.PI / 2);
    }
  } else if (arch === 'churchRedBrickCloister') {
    // (b) Red-Brick Parish & Cloister Complex (church2.jpg): stone corner quoins on brick nave & tower
    addQuoinsOnMass(m0, LIMESTONE_WARM);
    if (masses[1]) addQuoinsOnMass(masses[1], LIMESTONE_WARM);
  }

  // =========================================================================
  // 3. POLICE STATIONS (3 variations) + POLICE HQ + FBI HQ
  // =========================================================================
  else if (arch === 'policeClassical') {
    // (a) Classical Precinct: rusticated limestone base, corner quoins, twin blue globe lanterns, rooftop radio mast
    for (const m of masses) addRusticPlinth(m, LIMESTONE_LIGHT, STOREY_H * 0.96);
    addQuoinsOnMass(m0, LIMESTONE_LIGHT);
    addWindowTrimBands(m0, LIMESTONE_LIGHT, ['front']);
    addPoliceLanternPair(m0.dx, m0.dz + m0.d * 0.5 + 0.05, 0, 1.5);
    if (!lowered) {
      const mastH = 9.5;
      put(host.radioMasts, m0.dx + m0.w * 0.22, m0.h - 0.1, m0.dz - m0.d * 0.22, 0.85, mastH, 0.85, 0, undefined, true);
      extraTop = Math.max(extraTop, m0.h + mastH);
    }
  } else if (arch === 'policeCornerGarage') {
    // (b) Corner Precinct with Paddy-Wagon Garage (police1.jpg):
    // Heavy limestone plinth, chamfered corner entrance + blue lanterns, dark-green double garage bay, radio mast!
    for (const m of masses) addRusticPlinth(m, LIMESTONE_WARM, STOREY_H * 0.98);
    addChamferOnCorner(m0, 1, 1, LIMESTONE_LIGHT, 0.99);
    addQuoinsOnMass(m0, LIMESTONE_LIGHT, [[-1, 1]]);
    addWindowTrimBands(m0, LIMESTONE_LIGHT, ['front']);
    addPoliceLanternPair(m0.dx + m0.w * 0.5 - 0.7, m0.dz + m0.d * 0.5 - 0.7, Math.PI / 4, 1.35);
    addPoliceLanternPair(m0.dx, m0.dz + m0.d * 0.5 + 0.05, 0, 1.5);
    // Dark-green double paddy-wagon garage door on right flank street
    const rightWing = masses[3] ?? m0;
    const gScaleY = frontCut ? 0.42 : 1.0;
    put(host.garageBays, rightWing.dx + rightWing.w * 0.5 + 0.06, 0, rightWing.dz - 1.5, 4.4, gScaleY, 1, Math.PI / 2, setTinted(GARAGE_GREEN));
    if (!lowered) {
      const mastH = 11.0;
      put(host.radioMasts, m0.dx - m0.w * 0.24, m0.h - 0.1, m0.dz, 0.9, mastH, 0.9, 0, undefined, true);
      put(host.skylights, m0.dx + m0.w * 0.16, m0.h + 0.08, m0.dz, 1.25, 1.1, 1.25);
      extraTop = Math.max(extraTop, m0.h + mastH);
    }
  } else if (arch === 'policeArtDeco') {
    // (c) Art-Deco Precinct: bronze canopy marquee, blue lanterns, recessed garage bay, rooftop radio mast
    addRusticPlinth(m0, LIMESTONE_LIGHT, STOREY_H * 0.94);
    addWindowTrimBands(m0, LIMESTONE_LIGHT, ['front', 'right', 'left']);
    if (!frontCut && host.marquees) {
      put(host.marquees, m0.dx, STOREY_H * 0.96, m0.dz + m0.d * 0.5 + 0.04, Math.min(5.2, m0.w * 0.42), 1, 1);
    }
    addPoliceLanternPair(m0.dx, m0.dz + m0.d * 0.5 + 0.05, 0, 2.2);
    const gScaleY = frontCut ? 0.42 : 1.0;
    put(host.garageBays, m0.dx + m0.w * 0.5 + 0.06, 0, m0.dz - 0.8, 4.2, gScaleY, 1, Math.PI / 2, setTinted(GARAGE_GREEN));
    if (!lowered) {
      const topM = masses[masses.length - 1];
      const mastH = 11.5;
      put(host.radioMasts, topM.dx, topM.y + topM.h - 0.1, topM.dz, 0.9, mastH, 0.9, 0, undefined, true);
      extraTop = Math.max(extraTop, topM.y + topM.h + mastH);
    }
  } else if (arch === 'policeHQBeauxArts') {
    // Monumental Beaux-Arts Police HQ (policeHQ.jpg):
    // Rusticated granite/limestone base, recessed mansard slate strips inside parapet, blue lanterns, tall radio mast!
    for (const m of masses) addRusticPlinth(m, LIMESTONE_WARM, STOREY_H * 1.02);
    addPoliceLanternPair(m0.dx, m0.dz + m0.d * 0.5 + 0.10, 0, 2.8);
    addPoliceLanternPair(m0.dx, m0.dz + m0.d * 0.5 + 0.10, 0, 5.2);
    if (!lowered) {
      // Recessed slate mansard slopes behind the rooftop parapet on the 4 perimeter wings (keeps prof.roof='flat')
      const slateTint = setTinted(new THREE.Color(0x555b62));
      for (const m of masses) {
        if (m.role === 'main' || m.role === 'wing') {
          put(host.mansardRoofs, m.dx, m.h + 0.02, m.dz, m.w * 0.90, 2.1, m.d * 0.84, 0, slateTint);
        }
      }
      // Tall steel lattice radio tower on rear wing
      const rearW = masses[1] ?? m0;
      const mastH = 14.5;
      put(host.radioMasts, rearW.dx, rearW.h - 0.1, rearW.dz, 1.15, mastH, 1.15, 0, undefined, true);
      extraTop = Math.max(extraTop, rearW.h + mastH);
      // Rooftop skylight monitor
      put(host.atriumSkylights, rearW.dx + rearW.w * 0.22, rearW.h + 0.05, rearW.dz, 5.2, 1.8, 3.4);
    }
  } else if (arch === 'fbiHQFortress') {
    // Stripped-Classical FBI HQ (fbiHQ.jpg):
    // Fortress 1.3-storey rusticated base, colossal colonnade on side flanks, parapet eagle crest, twin radio masts!
    for (const m of masses) addRusticPlinth(m, LIMESTONE_WARM, STOREY_H * 1.25);
    addWindowTrimBands(m0, LIMESTONE_LIGHT, ['front']);
    // Colossal side-street colonnades matching the front portico
    if (!frontCut && host.columns) {
      const colTint = setTinted(new THREE.Color(0xb8a98b));
      const colH = m0.h * 0.56;
      const colY = STOREY_H * 1.22;
      const leftW = masses[2];
      const rightW = masses[3];
      for (const sideM of [leftW, rightW]) {
        if (!sideM) continue;
        const sx = sideM === rightW ? 1 : -1;
        for (let k = 0; k < 6; k++) {
          const z = -prof.depth * 0.30 + (prof.depth * 0.60 * k) / 5;
          put(host.columns, sx * (prof.width * 0.5 + 0.35), colY, z, 0.85, colH, 0.85, 0, colTint);
        }
      }
    }
    // Triple street entrance doors
    addExtraEntrance(m0.dx - 4.2, m0.dz + m0.d * 0.5 + 0.08, 0);
    addExtraEntrance(m0.dx + 4.2, m0.dz + m0.d * 0.5 + 0.08, 0);
    if (!lowered) {
      // Sculpted limestone parapet eagle relief crest crowning front center
      put(host.parapetEagles, 0, m0.h + 0.20, m0.dz + m0.d * 0.5 - 0.16, 1.25, 1.25, 1.25, 0, setTinted(LIMESTONE_LIGHT));
      // Twin rooftop steel lattice radio masts!
      const mastH = 12.5;
      for (const sx of [-1, 1] as const) {
        put(host.radioMasts, sx * prof.width * 0.28, m0.h - 0.1, -prof.depth * 0.24, 0.95, mastH, 0.95, 0, undefined, true);
      }
      extraTop = Math.max(extraTop, m0.h + mastH);
    }
  }

  // =========================================================================
  // 4. NEWSPAPER ARCHETYPES (3 distinct variations)
  // =========================================================================
  else if (arch === 'newspaperArtDecoTower') {
    // (a) Stepped Art-Deco Press Tower: round clock over main portal + 3 steel roll-up truck loading bays!
    addRusticPlinth(m0, LIMESTONE_LIGHT, STOREY_H * 0.96);
    addWindowTrimBands(m0, LIMESTONE_LIGHT, ['front', 'right', 'left']);
    if (!frontCut) {
      // Round clock centered over the main entrance portal
      put(host.stationClocks, m0.dx, STOREY_H * 1.25, m0.dz + m0.d * 0.5 + 0.14, 1.35, 1.35, 1.35);
    }
    // 3 recessed steel roll-up truck loading bays along the right street flank
    const gScaleY = frontCut ? 0.42 : 1.0;
    for (const zOff of [-5.2, 0, 5.2]) {
      put(host.garageBays, m0.dx + m0.w * 0.5 + 0.06, 0, m0.dz + zOff, 3.6, gScaleY, 1, Math.PI / 2, setTinted(LOADING_STEEL));
    }
  } else if (arch === 'newspaperBeauxArtsCorner') {
    // (b) Beaux-Arts Corner Publishing House (news1.jpg):
    // Rusticated limestone arcade plinth, 45° chamfered corner, projecting street clock bracket, oxidized-copper corner dome!
    for (const m of masses) {
      if (m.y === 0) addRusticPlinth(m, LIMESTONE_LIGHT, STOREY_H * 1.0);
    }
    addChamferOnCorner(m0, 1, 1, LIMESTONE_LIGHT, 0.99);
    addQuoinsOnMass(m0, LIMESTONE_LIGHT, [[-1, 1]]);
    addWindowTrimBands(m0, LIMESTONE_LIGHT, ['front']);
    if (!frontCut) {
      // Projecting ornate wrought-iron corner clock bracket facing 45° street intersection
      put(host.cornerClocks, m0.dx + m0.w * 0.5 - 0.15, STOREY_H * 1.45, m0.dz + m0.d * 0.5 - 0.15, 1.25, 1.25, 1.25, Math.PI / 4);
    }
    if (!lowered) {
      // Oxidized verdigris-copper corner cupola dome atop the corner stone drum!
      const drum = masses.find(m => m.role === 'tower');
      if (drum) {
        const domeScaleXZ = Math.min(drum.w, drum.d) * 0.44;
        const domeScaleY = domeScaleXZ * 0.92;
        put(host.domes, drum.dx, drum.y + drum.h - 0.05, drum.dz, domeScaleXZ, domeScaleY, domeScaleXZ, 0, wallTint, true);
        extraTop = Math.max(extraTop, drum.y + drum.h + domeScaleY * 1.85);
      }
      for (let lv = 1; lv <= 3; lv++) {
        put(host.fireEscapes, m0.dx - m0.w * 0.25, lv * STOREY_H, m0.dz + m0.d * 0.5 + 0.06, 0.9, 1, 1, 0);
      }
    }
  } else if (arch === 'newspaperPrintingPlant') {
    // (c) Industrial Printing Plant: steel roll-up loading bays + white cylindrical newsprint rolls + rooftop skylights!
    const gScaleY = frontCut ? 0.42 : 1.0;
    for (const zOff of [-3.6, 1.4]) {
      put(host.garageBays, m0.dx + m0.w * 0.5 + 0.06, 0, m0.dz + zOff, 3.8, gScaleY, 1, Math.PI / 2, setTinted(LOADING_STEEL));
    }
    if (!frontCut) {
      // Cylindrical white newsprint paper rolls stacked beside the side loading dock!
      put(host.newsprintRolls, m0.dx + m0.w * 0.5 + 1.05, 0, m0.dz - 1.2, 1.05, 1.05, 1.05, Math.PI / 2);
      put(host.newsprintRolls, m0.dx + m0.w * 0.5 + 1.05, 0, m0.dz + 3.8, 1.0, 1.0, 1.0, Math.PI / 2);
    }
    if (!lowered) {
      const mon = masses[masses.length - 1];
      put(host.atriumSkylights, mon.dx, mon.y + mon.h + 0.04, mon.dz, mon.w * 0.72, 1.7, mon.d * 0.68);
    }
  }

  // =========================================================================
  // 5. DEPARTMENT STORES (4 variations) & NEOCLASSICAL COURTHOUSE
  // =========================================================================
  else if (arch === 'deptArtDecoStepped') {
    // (a) Art-Deco Stepped Emporium (dept1.jpg):
    // Chamfered corner entrances, brass marquees, alternating green/burgundy awnings, grand central pyramid glass skylight!
    addChamferOnCorner(m0, 1, 1, LIMESTONE_LIGHT, 0.99);
    addChamferOnCorner(m0, -1, 1, LIMESTONE_LIGHT, 0.99);
    addWindowTrimBands(m0, LIMESTONE_LIGHT, ['front', 'right', 'left']);
    if (!frontCut) {
      // Brass entrance marquees on front & right street facades
      put(host.marquees, 0, STOREY_H * 0.96, prof.depth * 0.5 + 0.04, Math.min(6.4, prof.width * 0.24), 1, 1, 0);
      put(host.marquees, prof.width * 0.5 + 0.04, STOREY_H * 0.96, 0, Math.min(6.4, prof.depth * 0.24), 1, 1, Math.PI / 2);
      // Alternating green & burgundy storefront awnings wrapping front and right flanks
      const bayOffsets = [-0.32, -0.16, 0.16, 0.32];
      for (let i = 0; i < bayOffsets.length; i++) {
        const awCol = i % 2 === 0 ? AWNING_GREEN : AWNING_BURGUNDY;
        put(host.awnings, bayOffsets[i] * prof.width, STOREY_H * 0.88, prof.depth * 0.5 + 0.05, prof.width * 0.13, 0.82, 1.25, 0, awCol);
        put(host.awnings, prof.width * 0.5 + 0.05, STOREY_H * 0.88, bayOffsets[i] * prof.depth, prof.depth * 0.13, 0.82, 1.25, Math.PI / 2, awCol);
      }
    }
    if (!lowered) {
      const setback = masses.find(m => m.role === 'setback') ?? m0;
      const skyY = setback.y + setback.h;
      const skyH = 3.2;
      put(host.atriumSkylights, 0, skyY, 0, setback.w * 0.54, skyH, setback.d * 0.54, 0, undefined, true);
      extraTop = Math.max(extraTop, skyY + skyH);
    }
  } else if (arch === 'deptBeauxArtsGrand') {
    // (b) Beaux-Arts Grand Emporium (dept2.jpg):
    // 4 oxidized verdigris-copper corner domes + massive circular central glass rotunda dome + bronze marquees + side columns!
    for (const m of masses) {
      if (m.y === 0) addRusticPlinth(m, LIMESTONE_LIGHT, STOREY_H * 0.96);
    }
    if (!frontCut) {
      put(host.marquees, 0, STOREY_H * 0.96, prof.depth * 0.5 + 0.04, 6.2, 1, 1, 0);
      put(host.marquees, prof.width * 0.5 + 0.04, STOREY_H * 0.96, 0, 6.2, 1, 1, Math.PI / 2);
      // Flank colossal columns matching front colonnade
      const colTint = setTinted(new THREE.Color(0xb8a98b));
      const colH = m0.h * 0.58;
      for (let k = 0; k < 5; k++) {
        const z = -prof.depth * 0.24 + (prof.depth * 0.48 * k) / 4;
        put(host.columns, prof.width * 0.5 + 0.42, STOREY_H * 0.96, z, 0.85, colH, 0.85, 0, colTint);
        put(host.columns, -prof.width * 0.5 - 0.42, STOREY_H * 0.96, z, 0.85, colH, 0.85, 0, colTint);
      }
    }
    if (!lowered) {
      // 4 oxidized-copper corner domes crowning the 4 corner pavilions
      for (const pav of masses.filter(m => m.role === 'tower')) {
        const dScale = Math.min(pav.w, pav.d) * 0.38;
        put(host.domes, pav.dx, pav.y + pav.h - 0.04, pav.dz, dScale, dScale * 0.95, dScale, 0, wallTint, true);
        extraTop = Math.max(extraTop, pav.y + pav.h + dScale * 1.75);
      }
      // Large circular central glass rotunda dome in the courtyard roof!
      const rotR = Math.min(prof.width, prof.depth) * 0.23;
      const rotH = rotR * 0.92;
      put(host.glassRotundas, 0, m0.h - 0.8, 0, rotR, rotH, rotR, 0, undefined, true);
      extraTop = Math.max(extraTop, m0.h - 0.8 + rotH);
    }
  } else if (arch === 'deptClassicBrick') {
    // (c) Classic Brick & Limestone Emporium (Deparmentstore3.jpeg):
    // Cream limestone plinth, corner quoins, alternating green/red awnings, rectangular glass atrium skylight!
    for (const m of masses) addRusticPlinth(m, LIMESTONE_LIGHT, STOREY_H * 0.98);
    addQuoinsOnMass(m0, LIMESTONE_LIGHT);
    addWindowTrimBands(m0, LIMESTONE_LIGHT, ['front', 'right', 'left']);
    if (!frontCut) {
      const bayOffsets = [-0.34, -0.17, 0, 0.17, 0.34];
      for (let i = 0; i < bayOffsets.length; i++) {
        const awCol = i % 2 === 0 ? AWNING_GREEN : AWNING_BURGUNDY;
        put(host.awnings, bayOffsets[i] * prof.width, STOREY_H * 0.88, prof.depth * 0.5 + 0.05, prof.width * 0.14, 0.82, 1.25, 0, awCol);
        put(host.awnings, prof.width * 0.5 + 0.05, STOREY_H * 0.88, bayOffsets[i] * prof.depth, prof.depth * 0.14, 0.82, 1.25, Math.PI / 2, awCol);
      }
    }
    if (!lowered) {
      const skyH = 2.8;
      put(host.atriumSkylights, 0, m0.h - 0.6, 0, prof.width * 0.38, skyH, prof.depth * 0.28, 0, undefined, true);
      extraTop = Math.max(extraTop, m0.h - 0.6 + skyH);
    }
  } else if (arch === 'deptStreamlineModerne') {
    // (d) Streamline Moderne Rounded-Corner Store (dept4.jpg):
    // 4 curved rounded corner window bays + wrap-around bronze canopies + horizontal limestone speed banding + pyramid skylight!
    if (!lowered && host.roundedCorners) {
      const col = setTinted(LIMESTONE_LIGHT);
      const corners: [number, number, number][] = [
        [1, 1, 0],
        [-1, 1, -Math.PI / 2],
        [-1, -1, Math.PI],
        [1, -1, Math.PI / 2],
      ];
      for (const [cx, cz, cYaw] of corners) {
        put(host.roundedCorners, m0.dx + cx * (m0.w * 0.5), 0, m0.dz + cz * (m0.d * 0.5), 1.25, m0.h, 1.25, cYaw, col);
      }
    }
    addWindowTrimBands(m0, LIMESTONE_LIGHT, ['front', 'right', 'left', 'back']);
    if (!frontCut) {
      // Wrap-around bronze entrance marquees & canopies
      put(host.marquees, 0, STOREY_H * 0.96, prof.depth * 0.5 + 0.04, Math.min(7.2, prof.width * 0.28), 1, 1, 0);
      put(host.marquees, prof.width * 0.5 + 0.04, STOREY_H * 0.96, 0, Math.min(7.2, prof.depth * 0.28), 1, 1, Math.PI / 2);
      put(host.marquees, -prof.width * 0.5 - 0.04, STOREY_H * 0.96, 0, Math.min(7.2, prof.depth * 0.28), 1, 1, -Math.PI / 2);
    }
    if (!lowered) {
      const setback = masses.find(m => m.role === 'setback') ?? m0;
      const skyY = setback.y + setback.h;
      const skyH = 3.0;
      put(host.atriumSkylights, 0, skyY, 0, setback.w * 0.52, skyH, setback.d * 0.52, 0, undefined, true);
      extraTop = Math.max(extraTop, skyY + skyH);
    }
  } else if (arch === 'courthouseBeauxArts') {
    // Neoclassical Courthouse (courthouse.jpg):
    // Rusticated limestone base plinth, wide monumental stone steps, rooftop skylight monitors!
    for (const m of masses) addRusticPlinth(m, LIMESTONE_LIGHT, STOREY_H * 0.98);
    addWindowTrimBands(m0, LIMESTONE_LIGHT, ['front', 'right', 'left']);
    if (!frontCut && host.stoops) {
      // Wide grand neoclassical entrance staircase in front of the 6-column portico
      const sf = frontOf(m0, 0.95);
      put(host.stoops, sf.x, 0, sf.z, Math.min(7.5, m0.w * 0.42), 2.4, 2.2, 0, setTinted(LIMESTONE_LIGHT));
    }
    if (!lowered) {
      for (const wing of masses.filter(m => m.role === 'wing')) {
        put(host.skylights, wing.dx, wing.h + 0.06, wing.dz, 1.35, 1.1, 1.35);
      }
    }
  }

  // =========================================================================
  // 6. GENERAL 1930s CITY-WIDE FACADE RELIEF (standard commercial, civic & residential lots)
  // =========================================================================
  else {
    // (a) Rusticated limestone plinth on municipal, charity & non-shop residential buildings
    if ((b.cls === 'municipal' || b.cls === 'charity' || (b.cls === 'tenement' && prof.base !== 'shop')) && !prof.spire) {
      addRusticPlinth(m0, b.cls === 'tenement' ? LIMESTONE_WARM : LIMESTONE_LIGHT, STOREY_H * 0.92);
    }
    // (b) 45° chamfered corner bays on street-corner commercial & tenement lots
    if (
      !lowered &&
      renderContext.isCornerLot &&
      !prof.spire &&
      (b.cls === 'commercial' || b.cls === 'tenement') &&
      m0.h >= STOREY_H * 2.4 &&
      m0.w >= 7.5 &&
      m0.d >= 7.5 &&
      r01(b.id, 241) < 0.55
    ) {
      const side: 1 | -1 = renderContext.cornerSide === -1 ? -1 : 1;
      addChamferOnCorner(m0, side, 1, LIMESTONE_WARM, 0.99);
    }
    // (c) Projecting 3D bay window stacks on standard residential / tenement walk-ups (matched to wall masonry!)
    if (
      !lowered &&
      (b.cls === 'tenement' || b.cls === 'residential') &&
      m0.h >= STOREY_H * 2.8 &&
      m0.w >= 6.5 &&
      host.bayWindows &&
      r01(b.id, 242) < 0.62
    ) {
      const bayH = m0.h - STOREY_H * 0.96 - 0.35;
      const bCol = setTinted(wingMasonryTint(facadeIdx));
      if (bayH > 2.4) {
        if (m0.w >= 11.5) {
          put(host.bayWindows, m0.dx - m0.w * 0.25, STOREY_H * 0.96, m0.dz + m0.d * 0.5, 1.0, bayH, 1.0, 0, bCol);
          put(host.bayWindows, m0.dx + m0.w * 0.25, STOREY_H * 0.96, m0.dz + m0.d * 0.5, 1.0, bayH, 1.0, 0, bCol);
        } else {
          put(host.bayWindows, m0.dx, STOREY_H * 0.96, m0.dz + m0.d * 0.5, 1.0, bayH, 1.0, 0, bCol);
        }
      }
    }
    // (d) Carved stone portal hood on primary entry doors of tenements & municipal buildings
    if (!frontCut && prof.base === 'entry' && !prof.spire && prof.columns === 0 && host.entryPortals && r01(b.id, 245) < 0.72) {
      const df = frontOf(m0, 0.06);
      put(host.entryPortals, df.x, 0, df.z, 1, 1, 1, 0, setTinted(LIMESTONE_WARM));
    }
    // (e) Galvanized rooftop ventilators on commercial, industrial & tenement flat roofs
    if (
      !lowered &&
      prof.roof === 'flat' &&
      !prof.sawtooth &&
      !prof.spire &&
      host.rooftopVents &&
      (b.cls === 'commercial' || b.cls === 'industrial' || b.cls === 'tenement') &&
      r01(b.id, 246) < 0.52
    ) {
      const topM = masses[masses.length - 1];
      if (topM.w >= 5 && topM.d >= 5) {
        put(host.rooftopVents, topM.dx + topM.w * 0.18, topM.y + topM.h + 0.04, topM.dz - topM.d * 0.20, 1, 1, 1, r01(b.id, 247) * Math.PI);
      }
    }
    // (d) Alternating corner quoins on prominent brick commercial & civic facades
    if (
      !lowered &&
      !prof.spire &&
      BRICK_FACADES.has(facadeIdx) &&
      (b.cls === 'commercial' || b.cls === 'municipal' || b.cls === 'charity') &&
      m0.h >= STOREY_H * 2.6 &&
      r01(b.id, 243) < 0.42
    ) {
      addQuoinsOnMass(m0, LIMESTONE_WARM, [[-1, 1], [1, 1]]);
    }
    // (e) Projecting stone sill & lintel bands on tall brick/commercial facades
    if (
      !lowered &&
      !prof.spire &&
      (b.cls === 'commercial' || b.cls === 'municipal') &&
      m0.h >= STOREY_H * 3.0 &&
      r01(b.id, 244) < 0.48
    ) {
      addWindowTrimBands(m0, LIMESTONE_WARM, ['front']);
    }
  }

  // Silence unused lint for rint if unused in future tweaks
  void rint;
  return extraTop;
}
