/** Shared painterly materials for the illustrated street-corner review. */
import sharp from 'sharp';
import { existsSync, copyFileSync } from 'node:fs';
import { buildLightMask } from './city-light-mask.mjs';

const source = 'art-source/illustrated/corner';
const target = 'public/art/city';
const exts = ['.webp', '.jpg', '.jpeg', '.png'];

function findStem(name) {
  for (const ext of exts) {
    const path = `${source}/${name}${ext}`;
    if (existsSync(path)) return path;
  }
  return null;
}

/** Replaced orthographic 4x4 facade stems: always rebuild albedo + night mask and bypass stale authored-lights. */
const ORTHO_REPLACED = new Set([
  'red-brick',
  'brown-brick',
  'buff-brick',
  'sooted-brick',
  'limestone',
  'terracotta-deco',
  'art-deco',
]);

const jobs = [
  ['red-brick', 'illustrated-facade-red-brick.jpg', 1024, 1024, 'facade'],
  ['brown-brick', 'illustrated-facade-brown-brick.jpg', 1024, 1024, 'facade'],
  ['buff-brick', 'illustrated-facade-buff-brick.jpg', 1024, 1024, 'facade'],
  ['limestone', 'illustrated-facade-limestone.jpg', 1024, 1024, 'facade'],
  ['stucco', 'illustrated-facade-stucco.jpg', 512, 512, 'facade'],
  ['dark-granite', 'illustrated-facade-dark-granite.jpg', 512, 512, 'facade'],
  ['terracotta-deco', 'illustrated-facade-terracotta-deco.jpg', 1024, 1024, 'facade'],
  ['sooted-brick', 'illustrated-facade-sooted-brick.jpg', 1024, 1024, 'facade'],
  ['painted-clapboard', 'illustrated-facade-painted-clapboard.jpg', 512, 512, 'facade'],
  ['cast-iron', 'illustrated-facade-cast-iron.jpg', 512, 512, 'facade'],
  ['art-deco', 'illustrated-facade-art-deco.jpg', 1024, 1024, 'facade'],
  ['plinth-limestone', 'illustrated-plinth-limestone.jpg', 512, 512, 'other'],
  ['storefront', 'illustrated-storefront.jpg', 1024, 512, 'storefront'],
  ['storefront-market', 'illustrated-storefront-market.jpg', 1024, 512, 'storefront'],
  ['storefront-deco', 'illustrated-storefront-deco.jpg', 1024, 512, 'storefront'],
  ['storefront-cafe', 'illustrated-storefront-cafe.jpg', 1024, 512, 'storefront'],
  ['storefront-nightlife', 'illustrated-storefront-nightlife.jpg', 1024, 512, 'storefront'],
  ['storefront-financial', 'illustrated-storefront-financial.jpg', 1024, 512, 'storefront'],
  ['storefront-service', 'illustrated-storefront-service.jpg', 1024, 512, 'storefront'],
  ['storefront-pawnshop', 'illustrated-storefront-pawnshop.jpg', 1024, 512, 'storefront'],
  ['storefront-apothecary', 'illustrated-storefront-apothecary.jpg', 1024, 512, 'storefront'],
  ['storefront-boutique', 'illustrated-storefront-boutique.jpg', 1024, 512, 'storefront'],
  ['storefront-poolhall', 'illustrated-storefront-poolhall.jpg', 1024, 512, 'storefront'],
  ['storefront-firehouse', 'illustrated-storefront-firehouse.jpg', 1024, 512, 'storefront'],
  ['storefront-hotel', 'illustrated-storefront-hotel.jpg', 1024, 512, 'storefront'],
  ['asphalt', 'illustrated-road-asphalt.jpg', 512, 512, 'other'],
  ['pavement', 'illustrated-pavement.jpg', 512, 512, 'other'],
];

/** Subtle tonal brick variations derived from the new orthographic red-brick / brown-brick sheets. */
const brickVariants = [
  { name: 'chicago-brick', base: 'red-brick', mod: { brightness: 1.03, saturation: 0.78, hue: 14 } },
  { name: 'tapestry-brick', base: 'brown-brick', mod: { brightness: 0.96, saturation: 1.16, hue: -8 } },
  { name: 'amber-brick', base: 'red-brick', mod: { brightness: 1.05, saturation: 0.9, hue: 22 } },
];

const missing = [];
for (const [name, output, width, height, kind] of jobs) {
  // Keep all 13 existing ground-floor storefronts completely untouched.
  if (kind === 'storefront' && existsSync(`${target}/${output}`)) continue;

  const path = findStem(name);
  if (!path) { missing.push(name); continue; }

  const litName = output.replace('.jpg', '-lit.png').replace('illustrated-facade-', 'facade-').replace('illustrated-storefront', 'storefront');
  const authored = `${source}/authored-lights/${litName}`;
  const bypassAuthored = ORTHO_REPLACED.has(name);

  if (bypassAuthored || !existsSync(authored) || !existsSync(`${target}/${output}`)) {
    const resized = await sharp(path).resize(width, height, { fit: 'fill', kernel: sharp.kernel.lanczos3 }).png().toBuffer();
    let img = sharp(resized);
    if (!bypassAuthored && name.includes('-') && kind !== 'other' && !existsSync(authored)) {
      const cw = Math.floor(width * 0.06), ch = Math.floor(height * 0.08);
      const patch = await sharp(resized).extract({ left: 0, top: height - ch, width: cw, height: ch }).flop().toBuffer();
      img = sharp(resized).composite([{ input: patch, left: width - cw, top: height - ch }]);
    }
    await img.jpeg({ quality: 88, mozjpeg: true }).toFile(`${target}/${output}`);
  }

  if (kind === 'facade' || kind === 'storefront') {
    const litW = kind === 'storefront' ? 1024 : width;
    const litH = kind === 'storefront' ? 512 : height;
    if (!bypassAuthored && existsSync(authored)) {
      copyFileSync(authored, `${target}/${litName}`);
      continue;
    }
    const { data } = await sharp(`${target}/${output}`).resize(litW, litH)
      .toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const out = buildLightMask(data, litW, litH, kind, name);
    await sharp(out, { raw: { width: litW, height: litH, channels: 3 } })
      .png().toFile(`${target}/${litName}`);
  }
}

for (const v of brickVariants) {
  const basePath = findStem(v.base);
  if (!basePath) { missing.push(v.name); continue; }
  const outJpg = `${target}/illustrated-facade-${v.name}.jpg`;
  const outLit = `${target}/facade-${v.name}-lit.png`;
  await sharp(basePath)
    .resize(1024, 1024, { fit: 'fill', kernel: sharp.kernel.lanczos3 })
    .modulate(v.mod)
    .jpeg({ quality: 88, mozjpeg: true })
    .toFile(outJpg);
  const { data } = await sharp(outJpg).resize(1024, 1024)
    .toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const out = buildLightMask(data, 1024, 1024, 'facade', v.name);
  await sharp(out, { raw: { width: 1024, height: 1024, channels: 3 } })
    .png().toFile(outLit);
}

console.log(`Illustrated corner: ${jobs.length + brickVariants.length - missing.length} materials built`);
if (missing.length) console.log(`Skipped (absent): ${missing.join(', ')}`);
