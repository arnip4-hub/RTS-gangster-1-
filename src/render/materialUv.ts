import type { Material } from 'three';

/** Pavement top, where walls meet the ground, and 2.0m coal-soot foot shading. */
const KERB_TOP = .34, CONTACT_SHADE = .52;

/** One photographic flat-roof tile covers the same six metres on every mass. */
export const FLAT_ROOF_TILE_METRES = 6;

/** Keep window bays at the same world width on front and side elevations. */
export function patchInstancedUv(mat: Material, facade = false): void {
  mat.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aUvXform;' + (facade ? '\nvarying float vWallHeight;' : ''))
      .replace('#include <uv_vertex>', `#include <uv_vertex>
        vec2 instanceUvScale = aUvXform.xy;
        ${facade ? `
        #ifdef USE_INSTANCING
          // X-facing shell walls run along local Z. Snap side-wall horizontal UVs
          // to whole window bays (BAY_W = 3.0m, TILE_BAYS = 4.0) so windows are never sliced at corners.
          float sideWidth = length(instanceMatrix[2].xyz);
          float sideBays = max(1.0, floor(sideWidth / 3.0 + 0.5));
          instanceUvScale.x = mix(instanceUvScale.x, sideBays / 4.0, step(0.5, abs(normal.x)));
        #endif` : ''}
        #ifdef USE_MAP
          vMapUv = vMapUv * instanceUvScale + aUvXform.zw;
        #endif
        #ifdef USE_EMISSIVEMAP
          vEmissiveMapUv = vEmissiveMapUv * instanceUvScale + aUvXform.zw;
        #endif
        #ifdef USE_BUMPMAP
          vBumpMapUv = vBumpMapUv * instanceUvScale + aUvXform.zw;
        #endif
        #ifdef USE_ROUGHNESSMAP
          vRoughnessMapUv = vRoughnessMapUv * instanceUvScale + aUvXform.zw;
        #endif`);
    if (facade) {
      // Ground contact: 1930s coal-smoke & street splash darkens the lowest 2.0m of masonry.
      shader.vertexShader = shader.vertexShader.replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
        vec4 wallWorld = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          wallWorld = instanceMatrix * wallWorld;
        #endif
        vWallHeight = (modelMatrix * wallWorld).y;`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vWallHeight;')
        .replace('#include <map_fragment>', `#include <map_fragment>
          float baseAo = mix(${CONTACT_SHADE.toFixed(2)}, 1.0, smoothstep(${KERB_TOP.toFixed(2)}, ${(KERB_TOP + 2.35).toFixed(2)}, vWallHeight));
          float skyLift = mix(0.97, 1.045, smoothstep(3.0, 22.0, vWallHeight));
          diffuseColor.rgb *= baseAo * skyLift;`);
    }
  };
  mat.customProgramCacheKey = () => `og-instanced-uv-v5-${facade ? 'facade' : 'frontage'}`;
}

/** Unit shell-roof UVs become metre-based rather than repeating per building. */
export function patchRoofUv(mat: Material): void {
  mat.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aUvXform;\nvarying vec4 vRoofFace;\nvarying float vRoofTone;')
      .replace('#include <uv_vertex>', `#include <uv_vertex>
        #if defined(USE_MAP) && defined(USE_INSTANCING)
          vec2 roofSize = vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[2].xyz));
          vRoofFace = vec4(vMapUv, roofSize);
          vRoofTone = 0.78 + 0.18 * fract(sin(aUvXform.z * 91.7 + 17.3) * 43758.5453);
          vMapUv = vMapUv * roofSize / ${FLAT_ROOF_TILE_METRES.toFixed(1)} + aUvXform.zw;
        #else
          vRoofFace = vec4(0.5, 0.5, 100.0, 100.0);
          vRoofTone = 0.88;
        #endif`);
    // Flat tar-and-gravel roofs darken toward the tarred parapet flashing and
    // vary per building (0.78..0.96 charcoal-slate & weathered gravel), never glowing white at the rim.
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec4 vRoofFace;\nvarying float vRoofTone;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        vec2 roofAt = vRoofFace.xy * vRoofFace.zw;
        vec2 toEdge = min(roofAt, vRoofFace.zw - roofAt);
        float edge = min(toEdge.x, toEdge.y);
        float gutter = mix(0.72, 1.0, smoothstep(0.35, 2.2, edge));
        float flashing = mix(0.68, 1.0, smoothstep(0.06, 0.40, edge));
        vec2 patchCell = floor(roofAt / vec2(3.7, 2.9));
        float patchTone = fract(sin(dot(patchCell, vec2(12.9898, 78.233))) * 43758.5453);
        diffuseColor.rgb *= vRoofTone * gutter * flashing * (0.93 + 0.12 * patchTone);`);
  };
  mat.customProgramCacheKey = () => 'og-roof-world-uv-v3';
}

/** World-space planar XZ UVs so arbitrary scaled horizontal slabs tile uniformly without stretching. */
export function patchWorldPlanarUv(mat: Material, tileMetres = 3): void {
  mat.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace('#include <uv_vertex>', `#include <uv_vertex>
      #ifdef USE_MAP
        vec4 planarWorld = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          planarWorld = instanceMatrix * planarWorld;
        #endif
        planarWorld = modelMatrix * planarWorld;
        vMapUv = planarWorld.xz / ${tileMetres.toFixed(2)};
      #endif`);
  };
  mat.customProgramCacheKey = () => `og-world-planar-uv-v1-${tileMetres.toFixed(2)}`;
}
