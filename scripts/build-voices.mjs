// Generates the street voice barks with Gemini TTS, politely waiting out the
// free-tier rate limit (HTTP 429) and skipping lines already on disk.
// Usage (PowerShell):  $env:GEMINI_API_KEY = '...'; node scripts/build-voices.mjs [--force]
// The key is read from the environment only and never written to disk.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const key = process.env.GEMINI_API_KEY;
if (!key) throw new Error('Set GEMINI_API_KEY first.');
const MODEL = 'gemini-2.5-flash-preview-tts';
const OUT = join(process.cwd(), 'public', 'audio', 'voice');
mkdirSync(OUT, { recursive: true });
const force = process.argv.includes('--force');

// Keep in step with VOICE_BANKS in src/audio/voice.ts.
const CAST = {
  hood1: {
    voice: 'Charon',
    direction: 'a weathered, gravel-voiced 1930s Chicago mobster in his fifties, unhurried and dry',
    select: ['Yeah, boss?', 'What do you need?', "I'm listening.", 'Talk to me.'],
    order: ['Consider it done.', "We'll take care of it.", 'On it, boss.', "Sure thing. It's as good as done."],
    fire: ["They're shooting at us!", 'Get down! Return fire!', 'We got company!'],
  },
  hood2: {
    voice: 'Fenrir',
    direction: 'a young, cocky, fast-talking 1930s New York street tough, eager and excitable',
    select: ['Yeah? Whaddaya need?', 'Ready when you are, boss!', "Let's do somethin'!", 'Say the word.'],
    order: ["Let's go, boys!", "You got it, boss!", "Heh. They won't know what hit 'em.", 'Right away!'],
    fire: ["We're under fire! Get down!", "They're everywhere!", 'Give it to \'em!'],
  },
  hood3: {
    voice: 'Algenib',
    direction: 'a cold, quiet, menacing 1930s hitman who speaks calmly and softly',
    select: ['Boss.', 'Go ahead.', 'Who is it this time?', "I'm here."],
    order: ["It's handled.", 'On my way.', 'Quietly. Like always.', 'Leave it to me.'],
    fire: ['Shooters. Take cover.', 'Keep your heads down.', 'Drop them.'],
  },
  cop: {
    voice: 'Orus',
    direction: 'a stern, booming 1930s Irish-American beat cop with a thick brogue',
    arrest: ["Freeze! Police!", "You're under arrest, pal!", 'Hands where I can see them!', "Alright, you're coming downtown."],
    alarm: ['Officer down! Send help!', 'Shots fired! Shots fired!', "Call the wagon, we've got a riot!"],
  },
  news: {
    voice: 'Puck',
    direction: 'an excited, fast-talking 1930s newsreel radio announcer with old-time transatlantic diction',
    extra: [
      'Extra, extra! Read all about it!',
      'Gang war erupts on the city streets!',
      'Police baffled as mob violence spreads!',
      "Racketeer indicted! Read all about it!",
      'Business booming in the speakeasies, say the papers!',
    ],
  },
};

function wav(pcm, rate = 24000) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function speak(voice, prompt) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
        },
      }),
    });
    if (res.status === 429 || res.status >= 500) {
      const body = await res.text();
      if (/per ?day|PerDay/i.test(body)) throw new Error('Daily quota reached. Run again tomorrow; finished lines are kept.');
      const hinted = Number(/retry in ([\d.]+)s/i.exec(body)?.[1]);
      const wait = Number.isFinite(hinted) ? hinted * 1000 + 1500 : 30000;
      console.log(`  ... ${res.status}, waiting ${Math.round(wait / 1000)}s`);
      await sleep(wait);
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
    const json = await res.json();
    const data = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData)?.inlineData?.data;
    if (data) return Buffer.from(data, 'base64');
    console.log('  ... no audio returned, retrying');
    await sleep(3000);
  }
  throw new Error('Gave up after repeated failures.');
}

/**
 * Splits one long take into phrases at the silent gaps between them.
 * Returns null if the number of phrases does not match what was asked for.
 */
function splitOnSilence(pcm, want, rate = 24000) {
  const samples = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 2));
  const win = Math.round(rate * 0.02);
  const loud = [];
  for (let i = 0; i < samples.length; i += win) {
    let sum = 0;
    const end = Math.min(samples.length, i + win);
    for (let j = i; j < end; j++) sum += samples[j] * samples[j];
    loud.push(Math.sqrt(sum / (end - i)) > 500);
  }
  // Phrases = runs of sound separated by >= minGap of quiet; try longer gaps first.
  for (const gapSec of [0.9, 0.75, 0.6, 0.5, 0.4]) {
    const minGap = Math.round(gapSec / 0.02);
    const spans = [];
    let start = -1, quiet = 0;
    loud.forEach((on, k) => {
      if (on) { if (start < 0) start = k; quiet = 0; }
      else if (start >= 0 && ++quiet >= minGap) { spans.push([start, k - quiet + 1]); start = -1; quiet = 0; }
    });
    if (start >= 0) spans.push([start, loud.length]);
    const real = spans.filter(([a, b]) => b - a >= 8); // drop clicks shorter than 160 ms
    if (real.length === want) {
      const pad = 6; // 120 ms of air either side
      return real.map(([a, b]) => {
        const s = Math.max(0, (a - pad) * win), e = Math.min(samples.length, (b + pad) * win);
        return Buffer.from(samples.slice(s, e).buffer);
      });
    }
  }
  return null;
}

// The free tier allows only ~10 TTS requests a day, so each character records
// all of their lines in one take which is then cut apart at the pauses.
let made = 0, kept = 0;
for (const [who, spec] of Object.entries(CAST)) {
  const todo = [];
  for (const [kind, lines] of Object.entries(spec)) {
    if (!Array.isArray(lines)) continue;
    lines.forEach((text, i) => {
      const name = `${who}-${kind}-${i}`;
      if (!force && existsSync(join(OUT, `${name}.wav`))) kept++;
      else todo.push({ name, text });
    });
  }
  if (!todo.length) continue;
  const script = todo.map((t, i) => `${i + 1}. ${t.text}`).join('\n');
  const prompt = `You are ${spec.direction}. Read each numbered line below as a separate, self-contained line of dialogue, ` +
    `in character. Do NOT say the numbers. Leave a clear silent pause of about two seconds between lines.\n\n${script}`;
  let parts = null;
  for (let take = 0; take < 2 && !parts; take++) {
    parts = splitOnSilence(await speak(spec.voice, prompt), todo.length);
    if (!parts) console.log(`  ${who}: take ${take + 1} did not split into ${todo.length} lines, retrying`);
  }
  if (!parts) { console.log(`${who}: could not split cleanly, skipped`); process.exitCode = 1; continue; }
  parts.forEach((pcm, i) => { writeFileSync(join(OUT, `${todo[i].name}.wav`), wav(pcm)); made++; console.log(`${todo[i].name}: OK`); });
}
console.log(`Done: ${made} new, ${kept} already present.`);
