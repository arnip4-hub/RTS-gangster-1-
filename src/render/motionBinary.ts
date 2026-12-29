import type { CombatMotions } from './combatMotions';

const MAGIC = 0x314d474f; // "OGM1" little-endian

export interface MotionBinHeader {
  fps: number;
  trackNames: string[];
  clips: Record<
    string,
    {
      source: string;
      sha256: string;
      duration: number;
      /** style -> array of [trackNameIdx, keyframeCount, stride, floatOffset] */
      styles: Record<string, [number, number, number, number][]>;
    }
  >;
}

/**
 * Decode an `OGM1` binary motion pack into `CombatMotions` using zero-copy `Float32Array` views
 * into the underlying buffer — avoiding multi-megabyte `JSON.parse` stalls on the main thread.
 */
export function decodeMotionBinary(buffer: ArrayBuffer): CombatMotions {
  if (buffer.byteLength < 8) {
    throw new Error('Corrupt motion binary: buffer too short');
  }
  const view = new DataView(buffer);
  const magic = view.getUint32(0, true);
  if (magic !== MAGIC) {
    throw new Error(`Invalid motion binary magic: 0x${magic.toString(16)}`);
  }
  const headerByteLen = view.getUint32(4, true);
  const headerEnd = 8 + headerByteLen;
  if (headerEnd > buffer.byteLength) {
    throw new Error('Corrupt motion binary: header exceeds buffer');
  }
  const headerJson = new TextDecoder().decode(new Uint8Array(buffer, 8, headerByteLen));
  const header = JSON.parse(headerJson) as MotionBinHeader;
  const floatByteOffset = (headerEnd + 3) & ~3;
  const floatCount = Math.floor((buffer.byteLength - floatByteOffset) / 4);
  const floats = new Float32Array(buffer, floatByteOffset, floatCount);

  const clips: Record<string, unknown> = {};
  for (const [clipName, clipMeta] of Object.entries(header.clips)) {
    const styles: Record<string, { tracks: { name: string; times: Float32Array; values: Float32Array }[] }> = {};
    for (const [styleName, entries] of Object.entries(clipMeta.styles)) {
      const tracks = new Array<{ name: string; times: Float32Array; values: Float32Array }>(entries.length);
      for (let i = 0; i < entries.length; i++) {
        const [nameIdx, kfCount, stride, offset] = entries[i];
        const valStart = offset + kfCount;
        tracks[i] = {
          name: header.trackNames[nameIdx],
          times: floats.subarray(offset, valStart),
          values: floats.subarray(valStart, valStart + kfCount * stride),
        };
      }
      styles[styleName] = { tracks };
    }
    clips[clipName] = {
      source: clipMeta.source,
      sha256: clipMeta.sha256,
      duration: clipMeta.duration,
      styles,
    };
  }

  return {
    fps: header.fps,
    clips: clips as CombatMotions['clips'],
  };
}
