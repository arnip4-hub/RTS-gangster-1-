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
  corbelBracketStripGeometry,
  cornerClockBracketGeometry,
  cornerQuoinsGeometry,
  courtyardFenceGateGeometry,
  createDressedStoneTextures,
  entryLanternGlowGeometry,
  entryPortalGeometry,
  GARAGE_GREEN_HEX,
  garageBayGeometry,
  glassRotundaDomeGeometry,
  LOADING_STEEL_HEX,
  newsprintRollStackGeometry,
  parapetEagleGeometry,
  partyWallStarTieGeometry,
  policeLanternGeometry,
  policeLanternGlowGeometry,
  radioMastGeometry,
  rooftopVentGeometry,
  roundedCornerGeometry,
  rusticPlinthGeometry,
  schoolFlagpoleGeometry,
  STOOP_TOP_Y,
  vestibuleBayGeometry,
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
  vestibuleBays?: InstancePool;
  entryLanternGlow?: InstancePool;
  corbelBrackets?: InstancePool;
  starTieRods?: InstancePool;
  flagpoles?: InstancePool;
}

const LIMESTONE_LIGHT = new THREE.Color(0xc2b090);
const LIMESTONE_WARM = new THREE.Color(0xb19d7d);
const PRESSED_TIN_DARK = new THREE.Color(0x4a4f4e);
const GRANITE_DARK = new THREE.Color(0x555350);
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
  new THREE.Color(0x7c3a2b), // 15: tapestryBrick (warm kiln-fired burgundy-russet, zero purple tint)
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
  const vestibuleGeo = vestibuleBayGeometry();
  const entryGlowGeo = entryLanternGlowGeometry();
  const corbelGeo = corbelBracketStripGeometry();
  const starTieGeo = partyWallStarTieGeometry();
  const flagpoleGeo = schoolFlagpoleGeometry();

  host.bayWindows = new InstancePool(bayGeo, reliefMat, nB * 4 + 384, { color: true, castShadow: true, receiveShadow: true });
  host.chamferCorners = new InstancePool(chamferGeo, reliefMat, nB + 256, { color: true, castShadow: true, receiveShadow: true });
  host.roundedCorners = new InstancePool(roundedGeo, reliefMat, 128, { color: true, castShadow: true, receiveShadow: true });
  host.quoins = new InstancePool(quoinGeo, reliefMat, nB * 4 + 512, { color: true, castShadow: true, receiveShadow: true });
  host.rusticPlinths = new InstancePool(plinthGeo, stoneDetailMat, nB * 4 + 512, { color: true, castShadow: true, receiveShadow: true });
  host.windowTrim = new InstancePool(trimGeo, stoneDetailMat, nB * 4 + 512, { color: true, castShadow: true, receiveShadow: true });
  host.courtyardGates = new InstancePool(gateGeo, reliefMat, Math.max(160, Math.ceil(nB * 0.5)), { color: true, castShadow: true, receiveShadow: true });
  host.atriumSkylights = new InstancePool(atriumGeo, glassDetailMat, 128, { color: true, castShadow: true, receiveShadow: true });
  host.glassRotundas = new InstancePool(rotundaGeo, glassDetailMat, 64, { color: true, castShadow: true, receiveShadow: true });
  host.policeLanterns = new InstancePool(lanternGeo, ironDetailMat, 128, { castShadow: true });
  host.policeLanternGlow = new InstancePool(lanternGlowGeo, policeGlowMat, 128, {});
  host.cornerClocks = new InstancePool(clockGeo, reliefMat, 64, { castShadow: true });
  host.radioMasts = new InstancePool(mastGeo, ironDetailMat, 64, { castShadow: true });
  host.garageBays = new InstancePool(garageGeo, reliefMat, Math.max(256, nB), { color: true, castShadow: true, receiveShadow: true });
  host.newsprintRolls = new InstancePool(rollsGeo, reliefMat, 64, { castShadow: true, receiveShadow: true });
  host.copperFleches = new InstancePool(flecheGeo, reliefMat, 64, { castShadow: true, receiveShadow: true });
  host.parapetEagles = new InstancePool(eagleGeo, reliefMat, 16, { color: true, castShadow: true, receiveShadow: true });
  host.entryPortals = new InstancePool(portalGeo, stoneDetailMat, nB * 3 + 384, { color: true, castShadow: true, receiveShadow: true });
  host.rooftopVents = new InstancePool(ventGeo, ironDetailMat, nB * 2 + 256, { castShadow: true, receiveShadow: true });
  host.vestibuleBays = new InstancePool(vestibuleGeo, stoneDetailMat, nB * 3 + 384, { color: true, castShadow: true, receiveShadow: true });
  host.entryLanternGlow = new InstancePool(entryGlowGeo, host.glowMat, nB * 3 + 384, {});
  host.corbelBrackets = new InstancePool(corbelGeo, stoneDetailMat, nB * 5 + 512, { color: true, castShadow: true, receiveShadow: true });
  host.starTieRods = new InstancePool(starTieGeo, ironDetailMat, nB * 2 + 256, {});
  host.flagpoles = new InstancePool(flagpoleGeo, reliefMat, 64, { castShadow: true, receiveShadow: true });

  for (const g of [
    bayGeo, chamferGeo, roundedGeo, quoinGeo, plinthGeo, trimGeo, gateGeo, atriumGeo,
    rotundaGeo, lanternGeo, lanternGlowGeo, clockGeo, mastGeo, garageGeo, rollsGeo, flecheGeo, eagleGeo,
    portalGeo, ventGeo, vestibuleGeo, entryGlowGeo, corbelGeo, starTieGeo, flagpoleGeo,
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
    host.vestibuleBays,
    host.entryLanternGlow,
    host.corbelBrackets,
    host.starTieRods,
    host.flagpoles,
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

  // Helper: place sculpted 1930s corbel bracket cornice strips along street-facing crowns of a capped flat-roof mass
  const addCorbelCorniceOnMass = (
    m: SectionMass,
    tint: THREE.Color,
    sides: readonly ('front' | 'right' | 'left' | 'back')[] = ['front'],
  ) => {
    if (lowered || !host.corbelBrackets || !m.cap || m.h < STOREY_H * 1.85) return;
    const col = setTinted(tint);
    const cy = m.y + m.h - 0.56;
    for (const side of sides) {
      if (side === 'front' && m.w >= 3.2) {
        put(host.corbelBrackets, m.dx, cy, m.dz + m.d * 0.5, m.w + 0.12, 1, 1, 0, col);
      } else if (side === 'back' && m.w >= 3.2) {
        put(host.corbelBrackets, m.dx, cy, m.dz - m.d * 0.5, m.w + 0.12, 1, 1, Math.PI, col);
      } else if (side === 'right' && m.d >= 3.2) {
        put(host.corbelBrackets, m.dx + m.w * 0.5, cy, m.dz, m.d + 0.12, 1, 1, Math.PI / 2, col);
      } else if (side === 'left' && m.d >= 3.2) {
        put(host.corbelBrackets, m.dx - m.w * 0.5, cy, m.dz, m.d + 0.12, 1, 1, -Math.PI / 2, col);
      }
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

  // Helper: place stepped stone stoop + raised double door (at y = STOOP_TOP_Y = 0.52m, NEVER buried in steps!)
  // + full 1-storey dressed stone vestibule bay masking ground-floor window UVs + warm night lanterns.
  const addExtraEntrance = (dx: number, dz: number, extraYaw: number, stoneTint: THREE.Color = LIMESTONE_WARM, withStoop = true) => {
    const doorY = !frontCut && withStoop ? STOOP_TOP_Y : 0;
    const doorPool = frontCut ? host.cutawayDoors : host.entryDoors;
    put(doorPool, dx, doorY, dz, 1.06, 1, 1, extraYaw, wallTint);
    if (!frontCut) {
      if (host.vestibuleBays) {
        put(host.vestibuleBays, dx, 0, dz - Math.cos(extraYaw) * 0.05, 1, 1, 1, extraYaw, setTinted(stoneTint));
      }
      if (host.entryLanternGlow) {
        put(host.entryLanternGlow, dx, 0, dz - Math.cos(extraYaw) * 0.05, 1, 1, 1, extraYaw);
      }
      if (host.entryPortals) {
        put(host.entryPortals, dx, doorY, dz, 1, 0.94, 1, extraYaw, setTinted(stoneTint));
      }
      if (withStoop && host.stoops) {
        const sOff = 0.44;
        put(host.stoops, dx + Math.sin(extraYaw) * sOff, 0, dz + Math.cos(extraYaw) * sOff, 1.04, 1.0, 1.04, extraYaw, setTinted(stoneTint));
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
    // (a) U-Shaped Art-Deco Forecourt Block (aparmentbuilding3.jpeg)
    for (const m of masses) {
      if (m.y === 0) addRusticPlinth(m, LIMESTONE_LIGHT, STOREY_H * 0.94);
    }
    const leftTower = masses[0];
    const rightTower = masses[1];
    const rearCore = masses[2];
    const lobby = masses.find(m => m.role === 'lobby');
    // Wrought-iron forecourt fence + arched double gate spanning between twin 5-storey Art-Deco wings
    if (!frontCut && leftTower && rightTower) {
      const gapW = Math.max(4, (rightTower.dx - rightTower.w * 0.5) - (leftTower.dx + leftTower.w * 0.5));
      put(host.courtyardGates, 0, 0, prof.depth * 0.5 - 0.52, gapW + 0.4, 1, 1, 0, setTinted(LIMESTONE_LIGHT));
    }
    // Lobby vestibule entrance + flanking tower street entrances (m0 primary door dressed below!)
    if (!frontCut && leftTower) {
      const df0 = frontOf(leftTower, 0.06);
      if (host.vestibuleBays) put(host.vestibuleBays, df0.x, 0, df0.z - 0.04, 1, 1, 1, 0, setTinted(LIMESTONE_LIGHT));
      if (host.entryLanternGlow) put(host.entryLanternGlow, df0.x, 0, df0.z - 0.04, 1, 1, 1, 0);
      if (host.entryPortals) put(host.entryPortals, df0.x, STOOP_TOP_Y, df0.z, 1, 0.94, 1, 0, setTinted(LIMESTONE_LIGHT));
    }
    if (lobby) addExtraEntrance(lobby.dx, lobby.dz + lobby.d * 0.5 + 0.08, 0, LIMESTONE_LIGHT);
    if (rightTower) addExtraEntrance(rightTower.dx, rightTower.dz + rightTower.d * 0.5 + 0.08, 0, LIMESTONE_LIGHT);
    if (rightTower) addExtraEntrance(rightTower.dx + rightTower.w * 0.5 + 0.08, rightTower.dz + 1.4, Math.PI / 2, LIMESTONE_LIGHT);
    if (!lowered && leftTower && rightTower) {
      addWindowTrimBands(leftTower, LIMESTONE_LIGHT, ['front', 'left']);
      addWindowTrimBands(rightTower, LIMESTONE_LIGHT, ['front', 'right']);
      addCorbelCorniceOnMass(leftTower, LIMESTONE_LIGHT, ['front', 'left']);
      addCorbelCorniceOnMass(rightTower, LIMESTONE_LIGHT, ['front', 'right']);
      if (rearCore) addCorbelCorniceOnMass(rearCore, LIMESTONE_WARM, ['back', 'left', 'right']);
      // Inner courtyard & street-flank fire escapes matching aparmentbuilding3.jpeg
      if (rearCore) {
        for (let lv = 1; lv <= 3; lv++) {
          put(host.fireEscapes, leftTower.dx + leftTower.w * 0.5 + 0.06, lv * STOREY_H, leftTower.dz - 0.8, 0.88, 1, 1, Math.PI / 2);
          put(host.fireEscapes, rightTower.dx - rightTower.w * 0.5 - 0.06, lv * STOREY_H, rightTower.dz - 0.8, 0.88, 1, 1, -Math.PI / 2);
          put(host.fireEscapes, rightTower.dx + rightTower.w * 0.5 + 0.06, lv * STOREY_H, rightTower.dz - 3.6, 0.88, 1, 1, Math.PI / 2);
        }
      }
    }
    addRichApartmentRoofProps(1);
  } else if (arch === 'aptBeauxArtsStepDown') {
    // (b) Beaux-Arts Corner Tower + Fused Rowhouse Terrace & Side Gate (aparmentbuilding1.jpeg)
    for (const m of masses) addRusticPlinth(m, LIMESTONE_LIGHT, STOREY_H * 0.94);
    const tower = masses[0]; // 5-storey red-brick corner building (+X, +Z)
    const row = masses[1];   // 3-storey fused cream-limestone walk-up rowhouse terrace (-X, +Z)
    const rear = masses[3] ?? masses[2]; // 5-storey rear wing
    if (tower) {
      addChamferOnCorner(tower, 1, 1, LIMESTONE_LIGHT, 0.99);
      addQuoinsOnMass(tower, LIMESTONE_LIGHT, [[-1, 1], [1, -1]]);
      addWindowTrimBands(tower, LIMESTONE_LIGHT, ['front', 'right']);
      addCorbelCorniceOnMass(tower, LIMESTONE_LIGHT, ['front', 'right']);
      if (!frontCut) {
        const df0 = frontOf(tower, 0.06);
        if (host.vestibuleBays) put(host.vestibuleBays, df0.x, 0, df0.z - 0.04, 1, 1, 1, 0, setTinted(LIMESTONE_LIGHT));
        if (host.entryLanternGlow) put(host.entryLanternGlow, df0.x, 0, df0.z - 0.04, 1, 1, 1, 0);
        if (host.entryPortals) put(host.entryPortals, df0.x, STOOP_TOP_Y, df0.z, 1, 0.94, 1, 0, setTinted(LIMESTONE_LIGHT));
      }
      addExtraEntrance(tower.dx + tower.w * 0.5 + 0.08, tower.dz, Math.PI / 2, LIMESTONE_LIGHT);
      if (!lowered) {
        for (let lv = 1; lv <= 3; lv++) {
          put(host.fireEscapes, tower.dx - tower.w * 0.24, lv * STOREY_H, tower.dz + tower.d * 0.5 + 0.06, 0.88, 1, 1, 0);
        }
      }
    }
    // 3 rhythmic projecting 3D bay-window stacks + 2 stoops along the fused 3-storey rowhouse terrace!
    if (row) {
      addCorbelCorniceOnMass(row, LIMESTONE_LIGHT, ['front', 'left']);
      addExtraEntrance(row.dx - row.w * 0.22, row.dz + row.d * 0.5 + 0.08, 0, LIMESTONE_LIGHT);
      addExtraEntrance(row.dx + row.w * 0.22, row.dz + row.d * 0.5 + 0.08, 0, LIMESTONE_LIGHT);
      if (!lowered && host.bayWindows) {
        const bayH = row.h - STOREY_H * 0.95 - 0.35;
        const bayCol = setTinted(wingMasonryTint(row.facade ?? facadeIdx));
        if (bayH > 2.4) {
          for (const bx of [-0.34, 0, 0.34]) {
            put(host.bayWindows, row.dx + row.w * bx, STOREY_H * 0.95, row.dz + row.d * 0.5, 0.96, bayH, 1.0, 0, bayCol);
          }
        }
      }
    }
    // Side-street arched limestone & wrought-iron courtyard gate closing the courtyard between tower & rear wing (+X side, matching aparmentbuilding1.jpeg!)
    if (!frontCut && tower && rear) {
      const towerBackZ = tower.dz - tower.d * 0.5;
      const rearFrontZ = rear.dz + rear.d * 0.5;
      const gapD = Math.max(3.4, towerBackZ - rearFrontZ);
      const midZ = (towerBackZ + rearFrontZ) * 0.5;
      put(host.courtyardGates, prof.width * 0.5 - 0.45, 0, midZ, gapD + 0.5, 1, 1, Math.PI / 2, setTinted(LIMESTONE_LIGHT));
    }
    if (!lowered && rear) {
      addCorbelCorniceOnMass(rear, LIMESTONE_LIGHT, ['back', 'right', 'left']);
      addExtraEntrance(rear.dx + rear.w * 0.5 + 0.08, rear.dz, Math.PI / 2, LIMESTONE_LIGHT);
      for (let lv = 1; lv <= 3; lv++) {
        put(host.fireEscapes, rear.dx + rear.w * 0.5 + 0.06, lv * STOREY_H, rear.dz + 0.6, 0.88, 1, 1, Math.PI / 2);
      }
    }
    addRichApartmentRoofProps(1);
  } else if (arch === 'aptMultiWingBrick') {
    // (c) Multi-Height Fused Brick & Brownstone Block (aparmentbuilding4.jpeg)
    const cornerBuff = masses[0]; // 4-storey buff-brick corner wing (+X, +Z)
    const frontMid = masses[1];   // 4-storey ochre step-wing
    const tallLeft = masses[2];   // 5-storey red-brick left wing (-X)
    const tallRear = masses[3];   // 5-storey red-brick rear wing
    const brownRight = masses[4]; // 3-storey chocolate brownstone bay-window flank (+X, -Z)
    if (cornerBuff) {
      addRusticPlinth(cornerBuff, LIMESTONE_LIGHT, STOREY_H * 0.96);
      addChamferOnCorner(cornerBuff, 1, 1, LIMESTONE_LIGHT, 0.99);
      addWindowTrimBands(cornerBuff, LIMESTONE_LIGHT, ['front', 'right']);
      addCorbelCorniceOnMass(cornerBuff, LIMESTONE_LIGHT, ['front', 'right']);
      if (!frontCut) {
        const df0 = frontOf(cornerBuff, 0.06);
        if (host.vestibuleBays) put(host.vestibuleBays, df0.x, 0, df0.z - 0.04, 1, 1, 1, 0, setTinted(LIMESTONE_LIGHT));
        if (host.entryLanternGlow) put(host.entryLanternGlow, df0.x, 0, df0.z - 0.04, 1, 1, 1, 0);
        if (host.entryPortals) put(host.entryPortals, df0.x, STOOP_TOP_Y, df0.z, 1, 0.94, 1, 0, setTinted(LIMESTONE_LIGHT));
      }
      if (!lowered) {
        for (let lv = 1; lv <= 2; lv++) {
          put(host.fireEscapes, cornerBuff.dx + cornerBuff.w * 0.5 + 0.06, lv * STOREY_H, cornerBuff.dz - 0.6, 0.85, 1, 1, Math.PI / 2);
        }
      }
    }
    if (frontMid) {
      addRusticPlinth(frontMid, LIMESTONE_LIGHT, STOREY_H * 0.94);
      addCorbelCorniceOnMass(frontMid, LIMESTONE_LIGHT, ['front']);
      addExtraEntrance(frontMid.dx, frontMid.dz + frontMid.d * 0.5 + 0.08, 0, LIMESTONE_LIGHT);
    }
    if (tallLeft) {
      addRusticPlinth(tallLeft, BROWNSTONE_TRIM, STOREY_H * 0.92);
      addCorbelCorniceOnMass(tallLeft, PRESSED_TIN_DARK, ['front', 'left']);
      addExtraEntrance(tallLeft.dx, tallLeft.dz + tallLeft.d * 0.5 + 0.08, 0, BROWNSTONE_TRIM);
      if (!lowered) {
        for (let lv = 1; lv <= 3; lv++) {
          put(host.fireEscapes, tallLeft.dx, lv * STOREY_H, tallLeft.dz + tallLeft.d * 0.5 + 0.06, 0.88, 1, 1, 0);
        }
      }
    }
    if (tallRear) {
      addCorbelCorniceOnMass(tallRear, PRESSED_TIN_DARK, ['back']);
    }
    if (brownRight) {
      addRusticPlinth(brownRight, BROWNSTONE_TRIM, STOREY_H * 0.90);
      addCorbelCorniceOnMass(brownRight, BROWNSTONE_TRIM, ['right', 'back']);
      addExtraEntrance(brownRight.dx + brownRight.w * 0.5 + 0.08, brownRight.dz, Math.PI / 2, BROWNSTONE_TRIM);
      if (!lowered && host.bayWindows) {
        const bayH = brownRight.h - STOREY_H * 0.92 - 0.35;
        const bCol = setTinted(BROWNSTONE_TRIM);
        if (bayH > 2.2) {
          put(host.bayWindows, brownRight.dx + brownRight.w * 0.5, STOREY_H * 0.92, brownRight.dz - brownRight.d * 0.24, 1.0, bayH, 1.0, Math.PI / 2, bCol);
          put(host.bayWindows, brownRight.dx + brownRight.w * 0.5, STOREY_H * 0.92, brownRight.dz + brownRight.d * 0.24, 1.0, bayH, 1.0, Math.PI / 2, bCol);
        }
      }
    }
    addRichApartmentRoofProps(2);
  } else if (arch === 'aptTenementBoiler') {
    // (d) Working-Class U-Courtyard Tenement with Attached Boiler House (aparmentbuilding2.jpeg)
    for (const m of masses) {
      if (m.role !== 'annex') addRusticPlinth(m, GRANITE_DARK, STOREY_H * 0.96);
    }
    const rightW = masses[0]; // 4-storey red-brick right wing (+X)
    const leftW = masses[1];  // 4-storey weathered brown/grey-brick left wing (-X)
    const annex = masses.find(m => m.role === 'annex');
    if (rightW) {
      addChamferOnCorner(rightW, 1, 1, GRANITE_DARK, 0.99);
      addCorbelCorniceOnMass(rightW, PRESSED_TIN_DARK, ['front', 'right', 'back']);
      if (!frontCut) {
        const df0 = frontOf(rightW, 0.06);
        if (host.vestibuleBays) put(host.vestibuleBays, df0.x, 0, df0.z - 0.04, 1, 1, 1, 0, setTinted(GRANITE_DARK));
        if (host.entryLanternGlow) put(host.entryLanternGlow, df0.x, 0, df0.z - 0.04, 1, 1, 1, 0);
        if (host.entryPortals) put(host.entryPortals, df0.x, STOOP_TOP_Y, df0.z, 1, 0.94, 1, 0, setTinted(GRANITE_DARK));
      }
      addExtraEntrance(rightW.dx + rightW.w * 0.5 + 0.08, rightW.dz + rightW.d * 0.22, Math.PI / 2, GRANITE_DARK);
      addExtraEntrance(rightW.dx + rightW.w * 0.5 + 0.08, rightW.dz - rightW.d * 0.22, Math.PI / 2, GRANITE_DARK);
      if (!lowered) {
        for (let lv = 1; lv <= 3; lv++) {
          put(host.fireEscapes, rightW.dx, lv * STOREY_H, rightW.dz + rightW.d * 0.5 + 0.06, 0.9, 1, 1, 0);
          put(host.fireEscapes, rightW.dx + rightW.w * 0.5 + 0.06, lv * STOREY_H, rightW.dz - 3.0, 0.9, 1, 1, Math.PI / 2);
        }
      }
    }
    if (leftW) {
      addCorbelCorniceOnMass(leftW, PRESSED_TIN_DARK, ['front', 'left', 'back']);
      addExtraEntrance(leftW.dx, leftW.dz + leftW.d * 0.5 + 0.08, 0, GRANITE_DARK);
      if (!lowered) {
        for (let lv = 1; lv <= 3; lv++) {
          put(host.fireEscapes, leftW.dx, lv * STOREY_H, leftW.dz + leftW.d * 0.5 + 0.06, 0.88, 1, 1, 0);
        }
      }
    }
    if (annex) {
      // Recessed steel coal/boiler service door on the 1-storey attached brick boiler house
      const gScaleY = frontCut ? 0.42 : 0.88;
      put(host.garageBays, annex.dx, 0, annex.dz + annex.d * 0.5 + 0.06, Math.min(3.2, annex.w * 0.54), gScaleY, 1, 0, setTinted(LOADING_STEEL));
      if (!lowered) {
        put(host.chimneys, annex.dx + annex.w * 0.26, annex.h - 0.1, annex.dz - annex.d * 0.18, 0.85, 0.95, 0.85);
      }
    }
    addRichApartmentRoofProps(2);
  } else if (arch === 'aptEnclosedCourtyard') {
    // (e) Classic 4-Wing Enclosed Courtyard Block
    for (const m of masses) {
      addRusticPlinth(m, LIMESTONE_WARM, STOREY_H * 0.94);
    }
    addChamferOnCorner(m0, 1, 1, LIMESTONE_LIGHT, 0.99);
    addChamferOnCorner(m0, -1, 1, LIMESTONE_LIGHT, 0.99);
    addWindowTrimBands(m0, LIMESTONE_LIGHT, ['front']);
    addCorbelCorniceOnMass(m0, LIMESTONE_LIGHT, ['front']);
    if (!frontCut) {
      const df0 = frontOf(m0, 0.06);
      if (host.vestibuleBays) put(host.vestibuleBays, df0.x, 0, df0.z - 0.04, 1, 1, 1, 0, setTinted(LIMESTONE_LIGHT));
      if (host.entryLanternGlow) put(host.entryLanternGlow, df0.x, 0, df0.z - 0.04, 1, 1, 1, 0);
      if (host.entryPortals) put(host.entryPortals, df0.x, STOOP_TOP_Y, df0.z, 1, 0.94, 1, 0, setTinted(LIMESTONE_LIGHT));
    }
    if (masses[1]) addCorbelCorniceOnMass(masses[1], LIMESTONE_WARM, ['back']);
    if (masses[2]) addCorbelCorniceOnMass(masses[2], LIMESTONE_WARM, ['left']);
    if (masses[3]) addCorbelCorniceOnMass(masses[3], LIMESTONE_LIGHT, ['right']);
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
  } else if (arch === 'rowhousePerimeterTerrace') {
    // Connected 1930s brownstone & brick perimeter rowhouse terrace (HQ blocks, mixed blocks & elevated-rail flanks)
    for (let i = 0; i < masses.length; i++) {
      const m = masses[i];
      const trim = m.facade === 13 ? BROWNSTONE_TRIM : LIMESTONE_LIGHT;
      addRusticPlinth(m, trim, STOREY_H * 0.92);
      addCorbelCorniceOnMass(m, trim, ['front']);
      // Primary mass[0] already has its base='entry' door from sceneBuildings; each sibling rowhouse gets its own stoop + portal!
      if (i > 0) {
        addExtraEntrance(m.dx - m.w * 0.18, m.dz + m.d * 0.5 + 0.08, 0, trim);
      } else if (!frontCut) {
        // Upgrade mass[0] entrance with full vestibule surround & lanterns
        const df = frontOf(m, 0.06);
        if (host.vestibuleBays) put(host.vestibuleBays, df.x, 0, df.z - 0.04, 1, 1, 1, 0, setTinted(trim));
        if (host.entryLanternGlow) put(host.entryLanternGlow, df.x, 0, df.z - 0.04, 1, 1, 1, 0);
        if (host.entryPortals) put(host.entryPortals, df.x, STOOP_TOP_Y, df.z, 1, 0.94, 1, 0, setTinted(trim));
      }
      // Projecting 3-sided bay window stack beside each rowhouse entrance!
      if (!lowered && host.bayWindows && m.w >= 6.2) {
        const bayH = m.h - STOREY_H * 0.94 - 0.35;
        if (bayH > 2.2) {
          const bayX = i === 0 ? m.dx + m.w * 0.24 : m.dx + m.w * 0.20;
          put(host.bayWindows, bayX, STOREY_H * 0.94, m.dz + m.d * 0.5, 0.95, bayH, 1.0, 0, setTinted(wingMasonryTint(m.facade ?? facadeIdx)));
        }
      }
    }
  } else if (arch === 'tenementPartyWall') {
    // Single-lot 1930s party-wall apartment / walk-up (matching single_apt1.jpeg & single_apt2.jpeg)
    const isWorkingClass = b.typeId === 'tenementPoor' || facadeIdx === 8;
    const stoneTrim = isWorkingClass ? GRANITE_DARK : LIMESTONE_LIGHT;
    const corniceTrim = isWorkingClass ? PRESSED_TIN_DARK : LIMESTONE_LIGHT;
    addRusticPlinth(m0, stoneTrim, STOREY_H * 0.94);
    addCorbelCorniceOnMass(m0, corniceTrim, renderContext.isCornerLot ? ['front', renderContext.cornerSide === -1 ? 'left' : 'right'] : ['front']);
    addWindowTrimBands(m0, stoneTrim, ['front']);
    if (!frontCut && prof.base === 'entry') {
      const df = frontOf(m0, 0.06);
      if (host.vestibuleBays) put(host.vestibuleBays, df.x, 0, df.z - 0.04, 1, 1, 1, 0, setTinted(stoneTrim));
      if (host.entryLanternGlow) put(host.entryLanternGlow, df.x, 0, df.z - 0.04, 1, 1, 1, 0);
      if (host.entryPortals) put(host.entryPortals, df.x, STOOP_TOP_Y, df.z, 1, 0.94, 1, 0, setTinted(stoneTrim));
    }
    if (!lowered) {
      if (renderContext.isCornerLot && m0.w >= 8 && m0.d >= 8 && r01(b.id, 241) < 0.6) {
        addChamferOnCorner(m0, renderContext.cornerSide === -1 ? -1 : 1, 1, stoneTrim, 0.99);
      } else if (host.bayWindows && m0.w >= 7.5 && m0.h >= STOREY_H * 2.8 && r01(b.id, 242) < 0.72) {
        const bayH = m0.h - STOREY_H * 0.96 - 0.42;
        if (bayH > 2.4) {
          const baySide = prof.base === 'entry' ? (r01(b.id, 248) < 0.5 ? -1 : 1) * Math.min(2.6, m0.w * 0.24) : 0;
          put(host.bayWindows, m0.dx + baySide, STOREY_H * 0.96, m0.dz + m0.d * 0.5, 1.0, bayH, 1.0, 0, setTinted(wingMasonryTint(facadeIdx)));
        }
      }
      // Cast-iron masonry star-washer tie-rods along brick side party walls (matching single_apt1.jpeg!)
      if (host.starTieRods && BRICK_FACADES.has(facadeIdx) && m0.h >= STOREY_H * 2.8) {
        for (const sx of [-1, 1] as const) {
          for (const zFrac of [-0.24, 0.22]) {
            put(host.starTieRods, m0.dx + sx * (m0.w * 0.5 + 0.02), STOREY_H * 0.7, m0.dz + m0.d * zFrac, 1, m0.h - STOREY_H, 1, sx * (Math.PI / 2));
          }
        }
      }
    }
  } else if (arch === 'schoolCollegiateGothic' || arch === 'schoolClassicalRevival') {
    // Authentic 1930s Public School (Collegiate Gothic red-brick & limestone OR Classical Revival):
    // Rusticated limestone base, corner quoins on projecting wings, bracketed stone cornices, grand arched/columned
    // main entrance, wrought-iron forecourt schoolyard fence + gate, schoolyard flagpole, 4-sided clock cupola + skylight!
    const mainHall = masses[0];
    const leftWing = masses[1];
    const rightWing = masses[2];
    const rearGym = masses[3];
    const clockDrum = masses.find(m => m.role === 'tower');
    for (const m of [mainHall, leftWing, rightWing, rearGym]) {
      if (!m) continue;
      addRusticPlinth(m, LIMESTONE_LIGHT, STOREY_H * 0.96);
      addWindowTrimBands(m, LIMESTONE_LIGHT);
    }
    if (leftWing) {
      addQuoinsOnMass(leftWing, LIMESTONE_LIGHT, [[-1, 1], [1, 1], [-1, -1]]);
      addCorbelCorniceOnMass(leftWing, LIMESTONE_LIGHT, ['front', 'left', 'right']);
    }
    if (rightWing) {
      addQuoinsOnMass(rightWing, LIMESTONE_LIGHT, [[-1, 1], [1, 1], [1, -1]]);
      addCorbelCorniceOnMass(rightWing, LIMESTONE_LIGHT, ['front', 'right', 'left']);
    }
    if (mainHall) {
      addCorbelCorniceOnMass(mainHall, LIMESTONE_LIGHT, ['front']);
    }
    if (!frontCut && mainHall) {
      const mf = frontOf(mainHall, 0.06);
      if (host.vestibuleBays) put(host.vestibuleBays, mf.x, 0, mf.z - 0.04, 1.32, 1.04, 1.2, 0, setTinted(LIMESTONE_LIGHT));
      if (host.entryLanternGlow) put(host.entryLanternGlow, mf.x, 0, mf.z - 0.04, 1.32, 1.04, 1.2, 0);
      if (host.stoops) {
        put(host.stoops, mf.x, 0, mf.z + 0.85, 2.2, 1.15, 1.45, 0, setTinted(LIMESTONE_LIGHT));
      }
      // Wrought-iron schoolyard forecourt fence & double gate spanning between the two classroom wings
      if (leftWing && rightWing && host.courtyardGates) {
        const gapW = Math.max(4.5, (rightWing.dx - rightWing.w * 0.5) - (leftWing.dx + leftWing.w * 0.5));
        put(host.courtyardGates, 0, 0, prof.depth * 0.5 - 0.48, gapW + 0.4, 1, 1, 0, setTinted(LIMESTONE_LIGHT));
      }
      // Civic white steel flagpole on carved limestone pedestal inside the paved forecourt
      if (host.flagpoles) {
        put(host.flagpoles, prof.width * 0.12, 0, prof.depth * 0.30, 1, 1, 1, 0, undefined, true);
        extraTop = Math.max(extraTop, 9.2);
      }
    }
    if (!lowered) {
      // 4-sided white schoolhouse clock dials + verdigris-copper belfry cupola crowning the limestone clock drum!
      if (clockDrum) {
        const clockY = clockDrum.y + clockDrum.h * 0.54;
        const rx = clockDrum.w * 0.5 + 0.08;
        const rz = clockDrum.d * 0.5 + 0.08;
        put(host.stationClocks, clockDrum.dx, clockY, clockDrum.dz + rz, 0.96, 0.96, 0.96, 0);
        put(host.stationClocks, clockDrum.dx, clockY, clockDrum.dz - rz, 0.96, 0.96, 0.96, Math.PI);
        put(host.stationClocks, clockDrum.dx + rx, clockY, clockDrum.dz, 0.96, 0.96, 0.96, Math.PI / 2);
        put(host.stationClocks, clockDrum.dx - rx, clockY, clockDrum.dz, 0.96, 0.96, 0.96, -Math.PI / 2);
        const cupolaH = 6.4;
        put(host.copperFleches, clockDrum.dx, clockDrum.y + clockDrum.h - 0.05, clockDrum.dz, 1.45, cupolaH, 1.45, 0, undefined, true);
        extraTop = Math.max(extraTop, clockDrum.y + clockDrum.h + cupolaH);
      }
      // Auditorium / gymnasium hipped glass skylight monitor on rear hall
      if (rearGym && host.atriumSkylights) {
        put(host.atriumSkylights, rearGym.dx, rearGym.y + rearGym.h + 0.04, rearGym.dz, rearGym.w * 0.42, 1.65, rearGym.d * 0.52);
      }
    }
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
  } else if (arch === 'courthouseBeauxArts' || arch === 'cityHallBeauxArts') {
    // Neoclassical Cross-Plan Courthouse / City Hall (courthouse.jpeg):
    // Rusticated limestone base plinth across cross-plan wings, corner quoins, corbel cornices,
    // wide monumental portico staircase, triple entrance portals behind the 6-column colonnade, and wing skylights!
    for (const m of masses) {
      addRusticPlinth(m, LIMESTONE_LIGHT, STOREY_H * 0.98);
      addWindowTrimBands(m, LIMESTONE_LIGHT);
      addCorbelCorniceOnMass(m, LIMESTONE_LIGHT, m.role === 'main' ? ['front', 'left', 'right'] : ['front', 'left', 'right', 'back']);
    }
    for (const wing of masses.filter(m => m.role === 'wing')) {
      addQuoinsOnMass(wing, LIMESTONE_LIGHT);
    }
    // Flanking secondary bronze/oak entrance doors behind the 6-column portico (matching courthouse.jpeg's 3 portal bays!)
    for (const sx of [-3.4, 3.4]) {
      addExtraEntrance(m0.dx + sx, m0.dz + m0.d * 0.5 + 0.08, 0, LIMESTONE_LIGHT, false);
    }
    if (!frontCut) {
      const mf = frontOf(m0, 0.06);
      if (host.vestibuleBays) put(host.vestibuleBays, mf.x, 0, mf.z - 0.04, 1.15, 1, 1, 0, setTinted(LIMESTONE_LIGHT));
      if (host.entryLanternGlow) put(host.entryLanternGlow, mf.x, 0, mf.z - 0.04, 1.15, 1, 1, 0);
      if (host.stoops) {
        // Wide grand neoclassical entrance staircase in front of the 6-column portico
        const sf = frontOf(m0, 1.05);
        put(host.stoops, sf.x, 0, sf.z, Math.min(8.2, m0.w * 0.72), 1.65, 2.3, 0, setTinted(LIMESTONE_LIGHT));
      }
      if (arch === 'cityHallBeauxArts' && host.flagpoles) {
        put(host.flagpoles, m0.dx + m0.w * 0.58, 0, m0.dz + m0.d * 0.36, 1, 1.05, 1, 0, undefined, true);
        extraTop = Math.max(extraTop, 9.7);
      }
    }
    if (!lowered) {
      for (const wing of masses.filter(m => m.role === 'wing')) {
        put(host.skylights, wing.dx, wing.h + 0.06, wing.dz, 1.35, 1.1, 1.35);
      }
    }
  }

  // =========================================================================
  // 6. GENERAL 1930s CITY-WIDE FACADE RELIEF (standard commercial, civic & industrial lots)
  // =========================================================================
  else {
    // (a) Rusticated limestone plinth on municipal, charity & non-shop buildings
    if ((b.cls === 'municipal' || b.cls === 'charity') && !prof.spire) {
      for (const m of masses) addRusticPlinth(m, LIMESTONE_LIGHT, STOREY_H * 0.94);
    }
    // (b) Sculpted 1930s corbel bracket cornice on commercial & civic streetfronts!
    if (!lowered && prof.roof === 'flat' && !prof.sawtooth && !prof.spire && (b.cls === 'commercial' || b.cls === 'municipal' || b.cls === 'charity')) {
      const corniceCol = BRICK_FACADES.has(facadeIdx) && b.cls === 'commercial' && r01(b.id, 249) < 0.32 ? PRESSED_TIN_DARK : LIMESTONE_WARM;
      addCorbelCorniceOnMass(m0, corniceCol, renderContext.isCornerLot ? ['front', renderContext.cornerSide === -1 ? 'left' : 'right'] : ['front']);
    }
    // (c) 45° chamfered corner bays on street-corner commercial lots
    if (
      !lowered &&
      renderContext.isCornerLot &&
      !prof.spire &&
      b.cls === 'commercial' &&
      m0.h >= STOREY_H * 2.4 &&
      m0.w >= 7.5 &&
      m0.d >= 7.5 &&
      r01(b.id, 241) < 0.55
    ) {
      const side: 1 | -1 = renderContext.cornerSide === -1 ? -1 : 1;
      addChamferOnCorner(m0, side, 1, LIMESTONE_WARM, 0.99);
    }
    // (d) Dressed stone vestibule bay + raised portal + lanterns on municipal/charity entrances;
    //     Riveted steel freight/loading bay doors + masonry star tie-rods on 1930s industrial works & warehouses!
    if (!frontCut && prof.base === 'entry' && !prof.spire) {
      if (b.cls === 'industrial') {
        if (host.garageBays && m0.w >= 6.5 && b.typeId !== 'docks' && b.typeId !== 'railroad') {
          const bayX = m0.dx + (m0.w >= 11 ? m0.w * 0.22 : 0);
          put(host.garageBays, bayX, 0, m0.dz + m0.d * 0.5 + 0.05, Math.min(3.8, m0.w * 0.38), 1, 1, 0, setTinted(LOADING_STEEL));
        }
      } else {
        const df = frontOf(m0, 0.06);
        if (host.vestibuleBays) put(host.vestibuleBays, df.x, 0, df.z - 0.04, 1.08, 1, 1, 0, setTinted(LIMESTONE_LIGHT));
        if (host.entryLanternGlow) put(host.entryLanternGlow, df.x, 0, df.z - 0.04, 1.08, 1, 1, 0);
        if (prof.columns === 0 && host.entryPortals) {
          put(host.entryPortals, df.x, STOOP_TOP_Y, df.z, 1, 0.94, 1, 0, setTinted(LIMESTONE_LIGHT));
        }
      }
    }
    if (!lowered && b.cls === 'industrial' && host.starTieRods && BRICK_FACADES.has(facadeIdx) && m0.h >= 7) {
      for (const sx of [-1, 1] as const) {
        put(host.starTieRods, m0.dx + sx * (m0.w * 0.5 + 0.02), 2.0, m0.dz, 1, m0.h - 2.6, 1, sx * (Math.PI / 2));
      }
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
    // (f) Alternating corner quoins on prominent brick commercial & civic facades
    if (
      !lowered &&
      !prof.spire &&
      BRICK_FACADES.has(facadeIdx) &&
      (b.cls === 'commercial' || b.cls === 'municipal' || b.cls === 'charity') &&
      m0.h >= STOREY_H * 2.6 &&
      r01(b.id, 243) < 0.52
    ) {
      addQuoinsOnMass(m0, LIMESTONE_WARM, [[-1, 1], [1, 1]]);
    }
    // (g) Projecting stone sill & lintel bands on tall brick/commercial/civic facades
    if (
      !lowered &&
      !prof.spire &&
      (b.cls === 'commercial' || b.cls === 'municipal' || b.cls === 'charity') &&
      m0.h >= STOREY_H * 2.8 &&
      r01(b.id, 244) < 0.58
    ) {
      addWindowTrimBands(m0, LIMESTONE_WARM, ['front']);
    }
  }

  // Silence unused lint for rint if unused in future tweaks
  void rint;
  return extraTop;
}
