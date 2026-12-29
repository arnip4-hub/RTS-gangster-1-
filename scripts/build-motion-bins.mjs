// Convert the 4 heavy runtime motion JSON packs (combat, burning, daily, close)
// into compact OGM1 Float32Array binary packs with tight linear/nlerp keyframe pruning,
// eliminating ~24 MB of runtime JSON parsing.
import fs from 'node:fs';
import path from 'node:path';

const MAGIC = 0x314d474f; // "OGM1"
const DIR = 'public/art/city/sculpt';
const PACKS = ['combat-motions', 'burning-motions', 'daily-motions', 'close-motions'];
const TOL = 1.2e-4; // < 0.007 deg angular tolerance — visually lossless

function pruneTrack(times, values, stride, isQuat) {
  const n = times.length;
  if (n <= 2) return { times, values };

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;

  // Iterative Douglas-Peucker on keyframe series
  const stack = [[0, n - 1]];
  while (stack.length > 0) {
    const [i0, i1] = stack.pop();
    if (i1 - i0 <= 1) continue;
    const t0 = times[i0];
    const t1 = times[i1];
    const dt = Math.max(1e-9, t1 - t0);

    // Ensure quaternion hemisphere sign alignment between endpoints
    let flipEnd = 1;
    if (isQuat) {
      let dot = 0;
      for (let c = 0; c < 4; c++) dot += values[i0 * 4 + c] * values[i1 * 4 + c];
      if (dot < 0) flipEnd = -1;
    }

    let maxErr = -1;
    let maxIdx = -1;
    for (let k = i0 + 1; k < i1; k++) {
      const alpha = (times[k] - t0) / dt;
      let err = 0;
      if (isQuat) {
        let qx = values[i0 * 4] * (1 - alpha) + values[i1 * 4] * flipEnd * alpha;
        let qy = values[i0 * 4 + 1] * (1 - alpha) + values[i1 * 4 + 1] * flipEnd * alpha;
        let qz = values[i0 * 4 + 2] * (1 - alpha) + values[i1 * 4 + 2] * flipEnd * alpha;
        let qw = values[i0 * 4 + 3] * (1 - alpha) + values[i1 * 4 + 3] * flipEnd * alpha;
        const inv = 1 / (Math.hypot(qx, qy, qz, qw) || 1);
        qx *= inv; qy *= inv; qz *= inv; qw *= inv;
        const dot = Math.abs(
          qx * values[k * 4] +
          qy * values[k * 4 + 1] +
          qz * values[k * 4 + 2] +
          qw * values[k * 4 + 3],
        );
        err = 1 - Math.min(1, dot);
      } else {
        for (let c = 0; c < stride; c++) {
          const interp = values[i0 * stride + c] * (1 - alpha) + values[i1 * stride + c] * alpha;
          const diff = Math.abs(interp - values[k * stride + c]);
          if (diff > err) err = diff;
        }
      }
      if (err > maxErr) {
        maxErr = err;
        maxIdx = k;
      }
    }

    if (maxErr > (isQuat ? TOL * 0.25 : TOL)) {
      keep[maxIdx] = 1;
      stack.push([i0, maxIdx], [maxIdx, i1]);
    }
  }

  let keptCount = 0;
  for (let i = 0; i < n; i++) if (keep[i]) keptCount++;
  const outTimes = new Float32Array(keptCount);
  const outVals = new Float32Array(keptCount * stride);
  let cursor = 0;
  for (let i = 0; i < n; i++) {
    if (!keep[i]) continue;
    outTimes[cursor] = times[i];
    for (let c = 0; c < stride; c++) {
      outVals[cursor * stride + c] = values[i * stride + c];
    }
    cursor++;
  }
  return { times: outTimes, values: outVals };
}

let totalJsonBytes = 0;
let totalBinBytes = 0;

for (const name of PACKS) {
  const jsonPath = path.join(DIR, `${name}.json`);
  const binPath = path.join(DIR, `${name}.bin`);
  if (!fs.existsSync(jsonPath)) {
    console.warn(`Skipping ${jsonPath} (already converted)`);
    continue;
  }
  const raw = fs.readFileSync(jsonPath);
  totalJsonBytes += raw.length;
  const data = JSON.parse(raw.toString('utf8'));

  const trackNameMap = new Map();
  const trackNames = [];
  const floatChunks = [];
  let floatCursor = 0;

  const clipsHeader = {};
  for (const [clipName, clip] of Object.entries(data.clips)) {
    const stylesHeader = {};
    for (const [styleName, styleObj] of Object.entries(clip.styles)) {
      const entries = [];
      for (const track of styleObj.tracks) {
        let nameIdx = trackNameMap.get(track.name);
        if (nameIdx == null) {
          nameIdx = trackNames.length;
          trackNameMap.set(track.name, nameIdx);
          trackNames.push(track.name);
        }
        const isQuat = track.name.endsWith('.quaternion');
        const stride = isQuat ? 4 : Math.round(track.values.length / Math.max(1, track.times.length));
        const pruned = pruneTrack(track.times, track.values, stride, isQuat);
        const kfCount = pruned.times.length;
        const offset = floatCursor;
        floatChunks.push(pruned.times, pruned.values);
        floatCursor += kfCount + kfCount * stride;
        entries.push([nameIdx, kfCount, stride, offset]);
      }
      stylesHeader[styleName] = entries;
    }
    clipsHeader[clipName] = {
      source: clip.source,
      sha256: clip.sha256,
      duration: clip.duration,
      styles: stylesHeader,
    };
  }

  const headerBuf = Buffer.from(JSON.stringify({ fps: data.fps, trackNames, clips: clipsHeader }), 'utf8');
  const floatByteOffset = (8 + headerBuf.length + 3) & ~3;
  const totalBytes = floatByteOffset + floatCursor * 4;
  const outBuf = Buffer.alloc(totalBytes);
  outBuf.writeUInt32LE(MAGIC, 0);
  outBuf.writeUInt32LE(headerBuf.length, 4);
  headerBuf.copy(outBuf, 8);

  const outFloats = new Float32Array(outBuf.buffer, outBuf.byteOffset + floatByteOffset, floatCursor);
  let writePos = 0;
  for (const chunk of floatChunks) {
    outFloats.set(chunk, writePos);
    writePos += chunk.length;
  }

  fs.writeFileSync(binPath, outBuf);
  fs.unlinkSync(jsonPath);
  totalBinBytes += outBuf.length;
  console.log(
    `${name}: ${(raw.length / 1048576).toFixed(2)} MB (.json) -> ${(outBuf.length / 1048576).toFixed(2)} MB (.bin)`,
  );
}

console.log(
  `Motion packs total: ${(totalJsonBytes / 1048576).toFixed(2)} MB -> ${(totalBinBytes / 1048576).toFixed(2)} MB (saved ${((totalJsonBytes - totalBinBytes) / 1048576).toFixed(2)} MB)`,
);
