// Both Windows targets wrap the same win-unpacked application archive.
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const require = createRequire(import.meta.url);
const { extractFile, listPackage } = require('@electron/asar');
const archive = path.join('release', 'win-unpacked', 'resources', 'app.asar');
const source = 'public/audio';
// ASAR 3.x traverses archive paths using the host OS separator.
const archiveEntries = new Set(listPackage(archive).map(entry => entry.replace(/\\/g, '/').replace(/^\//, '')));
const digest = data => createHash('sha256').update(data).digest('hex');
const names = readdirSync(source).filter(name => name.endsWith('.mp3'));
for (const required of ['music-menu.mp3', 'music-planning.mp3', 'music-week.mp3', 'bed-street.mp3', 'bed-street-sidewalk.mp3', 'bed-street-sidewalk-alt.mp3']) {
  if (!names.includes(required)) throw new Error('Missing source recording: ' + required);
}
for (const name of names) {
  const original = readFileSync(path.join(source, name));
  const built = readFileSync(path.join('dist/audio', name));
  const relative = 'dist/audio/' + name;
  if (!archiveEntries.has(relative)) throw new Error('Missing from Windows archive: ' + relative);
  const packed = extractFile(archive, path.join('dist', 'audio', name));
  if (!original.length || digest(original) !== digest(built) || digest(original) !== digest(packed)) {
    throw new Error('Audio file missing or changed during packaging: ' + name);
  }
}
console.log('Verified ' + names.length + ' unchanged MP3s in dist and Windows app.asar.');
