// Optimize oversized embedded textures in character, weapon, tree, and rubble GLBs
// while leaving 100% of mesh vertices, normals, UVs, bones, skin weights, and animations
// untouched and keeping core glTF 2.0 compatibility (zero extensionsRequired).
import { readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);

const TARGETS = [
  // 11 character rigs (Skip already-optimized < 1.2 MB vehicle GLBs in root)
  { dir: 'public/art/city/sculpt', minBytes: 1_500_000, maxDim: 1024, quality: 88 },
  // 7 tiny handheld weapon/prop GLBs (~8-15 px on screen)
  { dir: 'public/art/city/sculpt/weapons', minBytes: 250_000, maxDim: 512, quality: 86 },
  // Street & park trees
  { dir: 'public/art/city/sculpt/trees', minBytes: 500_000, maxDim: 1024, quality: 86 },
  // Ruin rubble piles
  { dir: 'public/art/city/sculpt/rubble', minBytes: 500_000, maxDim: 1024, quality: 86 },
];

let totalBefore = 0;
let totalAfter = 0;

for (const target of TARGETS) {
  const entries = await readdir(target.dir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.glb')) continue;
    const file = path.join(target.dir, entry.name);
    const st = await stat(file);
    if (st.size < target.minBytes) continue;

    const doc = await io.read(file);
    const root = doc.getRoot();
    const needsAlpha = new Set();
    for (const mat of root.listMaterials()) {
      if (mat.getAlphaMode() !== 'OPAQUE') {
        const base = mat.getBaseColorTexture();
        if (base) needsAlpha.add(base);
      }
    }

    let changed = false;
    for (const tex of root.listTextures()) {
      const raw = tex.getImage();
      if (!raw) continue;
      const buf = Buffer.from(raw);
      const img = sharp(buf);
      const meta = await img.metadata();
      const w = meta.width ?? target.maxDim;
      const h = meta.height ?? target.maxDim;
      const resized =
        Math.max(w, h) > target.maxDim
          ? img.resize({ width: target.maxDim, height: target.maxDim, fit: 'inside', withoutEnlargement: true })
          : img;

      let encoded;
      let mime;
      if (needsAlpha.has(tex)) {
        encoded = await resized.png({ compressionLevel: 9, palette: true, quality: target.quality }).toBuffer();
        mime = 'image/png';
      } else {
        encoded = await resized.jpeg({ quality: target.quality, mozjpeg: true }).toBuffer();
        mime = 'image/jpeg';
      }

      if (encoded.length < buf.length) {
        tex.setImage(new Uint8Array(encoded)).setMimeType(mime);
        const uri = tex.getURI();
        if (uri) tex.setURI(uri.replace(/\.(png|jpe?g|webp)$/i, mime === 'image/png' ? '.png' : '.jpg'));
        changed = true;
      }
    }

    const outBytes = changed ? await io.writeBinary(doc) : null;
    if (outBytes && outBytes.length < st.size) {
      await writeFile(file, outBytes);
      totalBefore += st.size;
      totalAfter += outBytes.length;
      console.log(
        `${(st.size / 1048576).toFixed(2).padStart(6)} -> ${(outBytes.length / 1048576).toFixed(2).padStart(6)} MB  ${file.replace(/\\/g, '/')}`,
      );
    } else {
      totalBefore += st.size;
      totalAfter += st.size;
    }
  }
}

console.log(
  `GLB total: ${(totalBefore / 1048576).toFixed(2)} MB -> ${(totalAfter / 1048576).toFixed(2)} MB (saved ${((totalBefore - totalAfter) / 1048576).toFixed(2)} MB)`,
);
