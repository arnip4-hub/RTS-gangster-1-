// Generates the Underboss Brief voice lines with Gemini TTS.
// Usage (PowerShell):  $env:GEMINI_API_KEY = '...'; node scripts/build-underboss-voice.mjs
// The key is read from the environment only and never written to disk.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const key = process.env.GEMINI_API_KEY;
if (!key) throw new Error('Set GEMINI_API_KEY first.');
const MODEL = 'gemini-2.5-flash-preview-tts';
const VOICE = process.env.UNDERBOSS_VOICE ?? 'Charon';
const OUT = join(process.cwd(), 'public', 'audio', 'voice');
mkdirSync(OUT, { recursive: true });

const DIRECTION =
  'You are the Underboss of a 1930s Chicago crime outfit, a seasoned, warm but shrewd Italian-American consigliere ' +
  'in his late forties, speaking low and unhurried to his boss in a smoky backroom, with a slight knowing smile. Say:';

export const LINES = {
  'underboss-intro': "Welcome to the city, boss. It's ours for the taking, but nobody hands it over. Here's how we start.",
  'underboss-step-0': 'First things first. Send the boys round to collect the street tribute. The shopkeepers expect it.',
  'underboss-step-1': 'Now, the home block. Lean on two shops near headquarters while they are open. Politely, if you can.',
  'underboss-step-2': "A crew on foot with bare knuckles won't last. Get them some iron and a set of wheels.",
  'underboss-step-3': 'Time to make real money. Buy a storefront, and open a little something in the back room.',
  'underboss-step-4': 'And the law will come knocking. Find us a good lawyer before our first case hits the courthouse.',
  'underboss-done': "That's a foothold, boss. The city's starting to know your name.",
};

function wav(pcm, rate = 24000) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

const force = process.argv.includes('--force');
for (const [name, text] of Object.entries(LINES)) {
  if (!force && existsSync(join(OUT, `${name}.wav`))) { console.log(`${name}: exists`); continue; }
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{ parts: [{ text: `${DIRECTION} ${text}` }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE } } },
      },
    }),
  });
  if (!res.ok) { console.error(`${name}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`); process.exitCode = 1; continue; }
  const json = await res.json();
  const data = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData)?.inlineData?.data;
  if (!data) { console.error(`${name}: no audio returned`); process.exitCode = 1; continue; }
  writeFileSync(join(OUT, `${name}.wav`), wav(Buffer.from(data, 'base64')));
  console.log(`${name}: OK`);
}
