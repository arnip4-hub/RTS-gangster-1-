# Voice lines (Gemini TTS)

All spoken lines in the game are **pre-recorded audio files** shipped with the game in
`public/audio/voice/`. The game never calls Google at runtime: no API key, no network,
works offline. Text-to-speech is only used once, at build time, to create the files.

## Files

| Path | Purpose |
| --- | --- |
| `public/audio/voice/*.mp3` | The recorded lines (24 kHz mono 64 kbps MP3, compressed via `ffmpeg-static`). |
| `scripts/build-underboss-voice.mjs` | Generates the Underboss Brief lines (`underboss-*.wav`). |
| `scripts/build-voices.mjs` | Generates the street barks (`hood1..3-*`, `cop-*`, `news-*`). |
| `src/ui/UnderbossPortrait.tsx` | Talking Underboss bust in the Week 1 brief (lip-flap from audio loudness). |
| `src/audio/voice.ts` | `useVoiceDirector()` + `bark()`: plays barks on select / order / under fire / arrest / new edition. `VOICE_BANKS` lists line counts. |
| `public/art/portraits/underboss/{neutral,smile,talk}.webp` | Underboss portrait frames. |

Missing files are silently skipped, so the game runs fine before lines exist.

## Generating lines

1. Get a Gemini API key from https://aistudio.google.com/apikey
2. In PowerShell from the repo root:

```powershell
$env:GEMINI_API_KEY = '<your key>'
node scripts/build-underboss-voice.mjs   # Underboss brief
node scripts/build-voices.mjs            # Street barks
```

- The key is read from the environment only; never commit it.
- Existing files are skipped. Use `--force` to re-record everything.
- Model: `gemini-2.5-flash-preview-tts`. Voices used: Charon (underboss, hood1),
  Fenrir (hood2), Algenib (hood3), Orus (cop), Puck (newsreel).

## Free-tier quota

The free tier allows **only 10 TTS requests per day** for `gemini-2.5-flash-tts`.
`build-voices.mjs` therefore records **all lines of one character in a single take**
(5 requests total) and cuts the take apart at the silent pauses. If a take does not split
into the expected number of lines it retries once, then skips that character.
On HTTP 429 it waits per the server hint; on the daily limit it stops (rerun the next day,
finished lines are kept). Enabling billing in AI Studio removes the limit (cost is tiny).

## Adding or changing lines

1. Edit the text in `CAST` (`build-voices.mjs`) or `LINES` (`build-underboss-voice.mjs`).
   The delivery is steered by the `direction` prompt per character.
2. If you change how many lines a bank has, update `VOICE_BANKS` in `src/audio/voice.ts`.
3. Delete the affected `.wav` files (or use `--force`) and rerun the script.
4. Underboss steps map to `OPENING_BRIEF` in `src/app/tutorials.ts` by index
   (`underboss-step-<n>`), plus `underboss-intro` and `underboss-done`.

## Status / TODO

- [x] Underboss: 7 lines recorded.
- [x] Street barks, rivals, underboss welcome, dilemmas and diplomacy advice: 74 lines recorded (billing enabled, about $0.13; `MAX_USD` caps each run, default $2).
- [x] Compressed all 81 voice lines from WAV (12.11 MB) to MP3 (2.07 MB) via `ffmpeg-static` and updated `voice.ts` / `UnderbossPortrait.tsx`.
