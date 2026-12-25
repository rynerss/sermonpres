# SermonPres

**Live Scripture detection for preaching.** SermonPres listens to a preacher (or accepts typed/pasted text), detects spoken Bible references and topical verse suggestions, and displays the passage in KJV, WEB, NKJV, or your own preferred version — with a synced presenter/projector window.

Reference detection, Bible lookup, history and presenter sync all run locally in the browser. There is no app backend and no account. Speech recognition can run **on-device with Vosk (offline)**, **on-device with Whisper local (offline)** via Transformers.js + ONNX Runtime Web, or **in the cloud with Groq Whisper large-v3** using your own API key.

## Quick start

```bash
npm install
npm run dev        # http://localhost:5173
```

Production build:

```bash
npm run build      # tsc + vite build → dist/
npm run preview
```

`dist/` is fully static and can be hosted on any static host, or opened from a local server. (A plain `file://` open won't work because the app fetches the bundled Bible JSON files.)

## Features

| Area | What it does |
| --- | --- |
| **Listen** (`#/`) | Pick the speech engine (**Offline — Vosk**, **Whisper local — Offline** or **Groq — Whisper large-v3**), start/stop continuous listening with explicit starting/transcribing states, run a **Mic check** to choose an input and watch a live level meter, see the transcript under "Heard", type or paste text as a fallback, and view the current verse card plus the session's recent verses. Switch translation from the header of the stage. |
| **Presenter** (`#/present`) | A full-screen, large-type projector view opened via **Open Presenter ↗** or `window.open`. Syncs live over `BroadcastChannel`. `Space` blanks the screen, `↑/↓` or `+/-` resize text, `0` resets. Appearance (background, text/accent colors, font size) is configurable in Settings and updates live. |
| **History** (`#/history`) | Timestamped verse detections (spoken references and suggested topics), stored in this browser, with per-item delete and clear all. |
| **Settings** (`#/settings`) | Choose the active translation, add a Groq API key and Whisper model, connect API.Bible for NKJV/other licensed versions, import a Bible file, configure presenter appearance, and review speech diagnostics and listening notes. |

### Speech recognition engines

Pick the engine at the top of the Listen page. The choice is remembered in this browser. If no engine choice has been saved yet, **Whisper local** is selected automatically once its model is downloaded for this browser; otherwise Groq when a Groq API key exists; otherwise Offline (Vosk) is used. Switching engines stops whichever engine was running. A manual choice always wins — Whisper local never silently switches away from Vosk or Groq.

**Whisper local — Offline**

- Runs OpenAI's Whisper (Base English or Small English) entirely on-device through Transformers.js + ONNX Runtime Web — WebGPU when the browser offers it, WebAssembly otherwise. No audio leaves the browser; nothing is uploaded; no internet or API key is needed while listening.
- The model downloads once from Hugging Face into this browser's Cache Storage (**Base English ~168 MB WebGPU / ~80 MB WebAssembly; Small English ~412 MB WebGPU / ~252 MB WebAssembly**) and stays until you remove it in **Settings → Offline Whisper**. A paused download resumes from finished files, and progress is shown while downloading.
- Use **Settings → Offline Whisper** to pick the model, check/download status, optionally download the WebAssembly fallback (for WebGPU browsers), or remove the model. Diagnostics show the active backend (WebGPU/WebAssembly), WASM thread count and whether cross-origin isolation headers are present (they are on production via `vercel.json`).
- Chunks wait a little longer for silence than Groq so "John chapter 3 … verse 16" spoken with a short pause stays in one clip. Whisper isn't streaming, so expect a few seconds of delay after a phrase; while a clip is transcribing, the status pill shows "Listening — transcribing…".
- Needs a secure context (`https://` or `localhost`), microphone permission, WebAssembly and Web Audio. The WebAssembly build runs single-threaded unless the app is served with cross-origin isolation headers.
- **Accuracy:** transcribed and verified on standard phrasing ("John three sixteen", "Turn with me to John chapter 3 verse 16"), hard book names (Habakkuk, Deuteronomy, Ecclesiastes, 1 Corinthians), multi-reference sentences, noisy variants and a no-reference control clip. Base English is the default; Small English is selectable in Settings for harder book names and background noise but needs a fast GPU to keep up in real time.
- **Failures are explicit:** model load and each clip have watchdogs (~2 minutes and ~75 s), every failure gives a clear message pointing at Settings or Vosk, **Stop listening** cancels an in-flight load or returns to idle immediately, and typed input always works regardless of engine state.
- WebGPU → WebAssembly fallback: if WebGPU fails at load or mid-transcription, Whisper retries once on the quantised WebAssembly build if it's downloaded (add it under Settings → Offline Whisper).

**Offline — Vosk**

- Runs English speech recognition on-device in a Web Worker using WebAssembly and the bundled model `public/models/vosk-model-small-en-us-0.15.tar.gz` (about 41 MB, downloaded once per page load and reused while the page stays open; normal browser caching can avoid repeat downloads).
- Audio never leaves the browser, and recognition works without an internet connection once the app and model files are available locally.
- Words appear under "Heard" as interim text while you speak; each completed phrase is finalized and passed to reference detection.
- Needs a secure context (`https://` or `localhost`), microphone permission, Web Workers, WebAssembly and Web Audio.

**Groq — Whisper large-v3 (cloud)**

- Uses Groq's OpenAI-compatible transcription API (`https://api.groq.com/openai/v1/audio/transcriptions`) with `whisper-large-v3` by default, or optionally `whisper-large-v3-turbo` (choose the model in Settings).
- Audio is captured in the browser, resampled to 16 kHz mono and encoded as WAV. An energy VAD keeps ~0.4 s of pre-roll, uploads only speech chunks (never silence), flushes after ~0.9 s of silence or ~10 s of continuous speech, and repeats a ~1 s overlap at long-speech boundaries. Uploads run one at a time; repeated words at chunk boundaries are removed before text reaches reference detection.
- Whisper is not a streaming API, so expect a few seconds of delay after a phrase. While a clip is uploading, the status pill shows "Listening — transcribing…".
- Needs internet access and your own Groq API key. Add it in **Settings → Groq Whisper transcription**: the field is password-style with **Show/Hide**, **Save key** stores it, **Test key** validates it against `GET https://api.groq.com/openai/v1/models` without spending transcription quota, and **Remove key** deletes it. The key and model are stored only in this browser (`localStorage`).
- **Pricing and limits** (as listed by Groq in December 2026 — check your Groq console for current terms): Whisper Large v3 is about **$0.111 per audio hour**, Whisper Large v3 Turbo about **$0.04 per audio hour**, with a **10-second minimum billed per request**. Free accounts are rate-limited; Groq's documented free-tier limits have been 10 requests/minute, 100 requests/day and 1,800 audio-seconds/hour. For long services, use Offline (Vosk) or a paid Groq plan.
- **Privacy:** while Groq is selected, short speech clips are sent from this device to Groq for transcription. SermonPres has no backend, stores no audio or transcripts, and sends nothing else to Groq. Use Offline (Vosk) when audio must stay on the device.
- **Failures are explicit:** starting without a key or while offline explains the problem immediately. HTTP 401/403 stops listening with a "key rejected" message; HTTP 429 honors a short `Retry-After` (up to 12 s) or stops with the wait time and rate-limit advice; network errors, request timeouts (30 s) and 5xx responses retry twice with backoff and then stop with a clear message; 400/413 report the problem. **Stop listening** cancels any in-flight request and returns to idle. The typed/pasted input always works regardless of engine state.

### Reference detection ("get the Bible verse accurately first")

The parser handles natural spoken forms, not just tidy citations. Examples it detects:

- `Genesis 1:1`, `Genesis 1.1`, `Genesis 1 verse 1`, `Genesis chapter 1 verse 1`
- `Genesis chapter 1 and verse 1`, `the book of Genesis, chapter one, verse one`
- `John three sixteen`, `Romans eight twenty-eight`, `Genesis one one`
- `First Corinthians thirteen four through seven`, `1 Cor 13:4-7`, `1Corinthians 13:4–7`
- `the twenty-third Psalm`, `Psalm twenty three`, `Psalms 23:1-3`, `Psalm 119`
- Ranges and multi-reference passages: `John 3:16-18`, `Ephesians chapter 2 verses 8 and 9`, `John 3:16; Romans 8:28`
- Numbered books and aliases: `1 John`, `I John`, `First John`, `2 Kings`, `III John`
- `Revelations 21:4`, `Song of Songs 2:1`, `Song of Solomon`, `Canticles`
- `Ephesians chapter 2 verses 8 and 9`, `verse 16 of John chapter 3`

And it deliberately rejects false positives and invalid references:

- Ordinary speech such as "mark my words", "the numbers are in", "read a good book", "job opening", "acts of kindness", "judges ruled", "let us pray" when no chapter/verse cue or valid structure is present
- Out-of-range references: `Genesis 1:32`, `Psalm 23:7`, `Psalm 151`, `John 3:99`, `Jude 1:26`, `Revelation 22:22`
- Book-name-only mentions that are too ambiguous without chapter/verse structure (e.g. `Numbers`, `Job`, `Mark`, `John` on their own)

Detection runs locally on every finalized speech chunk over a rolling transcript window, with a per-reference cooldown (~20s) to avoid duplicate slides.

### Topical suggestions

When no explicit reference is spoken, a rolling window of the transcript is matched against a curated set of common sermon themes (grace, faith, love, hope, salvation, forgiveness, prayer, peace, strength, wisdom, resurrection, repentance, joy, generosity, humility, comfort, healing, mission, scripture, temptation). The best theme suggests a valid passage (e.g. *grace → Ephesians 2:8-9*) with a longer cooldown (~75s) and a **Suggested topic** badge. Suggestions still display in the active translation.

## Translations

### Bundled and offline

| Version | Abbreviation | Notes |
| --- | --- | --- |
| King James Version | KJV | Public domain. Bundled at `public/bibles/kjv.json` — verified complete: 66 books, 1,189 chapters, 31,102 verses. |
| World English Bible | WEB | Public domain. Bundled at `public/bibles/web.json` — 66 books, 1,189 chapters; 4 verses absent from the WEB (Luke 17:36; Acts 8:37; Acts 15:34; Acts 24:7) are stored as empty placeholders so verse numbers stay aligned; such references show as not included in WEB. |

Both are loaded lazily, cached in memory and in IndexedDB, and need no network after first load. `npm run bible:index` regenerates the verse-count table used to validate references from the bundled files, and `npm run bible:verify` checks both bundled files against the canonical chapter/verse positions (66 books, 1,189 chapters, 31,102 positions). Cached IndexedDB copies carry a revision number, so updated bundled data replaces stale copies automatically.

### NKJV via API.Bible

NKJV is copyrighted and **cannot be bundled or scraped**. SermonPres supports it through the official [API.Bible](https://scripture.api.bible/) service using a key you supply:

1. Create a free API.Bible account and copy your API key.
2. In **Settings → Connect API.Bible**, paste the key and choose **Find Bibles**.
3. Enable the NKJV (or another Bible available on your plan) for your key, filter for it, and click **Connect**.

Notes and constraints:

- The free Starter plan currently allows up to **3 licensed Bibles** for non-commercial use and around 5,000 requests/month. API.Bible also requires its fair-use analytics for web apps — review their terms before deploying publicly.
- Only the passages actually displayed are fetched. Licensed text is kept in an **in-memory session cache only** and never written to localStorage or IndexedDB.
- Your API key is stored only in this browser (`localStorage`) and sent only to `api.scripture.api.bible`.
- If a fetch fails (bad key, not enabled on your plan, rate limit, offline), the card falls back to KJV and shows a short notice explaining why.
- The app strips footnotes and requests plain text without verse numbers or headings; a chapter-only reference displays as one block.

### Import your own preferred version

In **Settings → Import your preferred version**, upload a Bible text file you have the rights to use. It is parsed in the browser, stored in IndexedDB, and never uploaded anywhere. The preview shows verse/chapter/book counts and warnings before you confirm; you can name it and choose a 1–8 character abbreviation.

Supported formats (auto-detected):

- **JSON**
  - Canonical: `{ name, abbreviation, language, books: [{ book, chapters: [[...verses]] }] }`
  - Flat verses: `[{ book, chapter, verse, text }]`
  - thiagobodruk-style: `[{ name, abbrev, chapters: [[...verses]] }]` (the format of the bundled files)
- **CSV / TSV**
  - `Book,Chapter,Verse,Text` (header optional; CSV quoting supported)
  - `Reference<TAB>Text`, e.g. `John 3:16<TAB>For God so loved...`
- **Zefania XML** — `BIBLEBOOK` → `CHAPTER` → `VERS`
- **OSIS XML** — `<verse osisID="Gen.1.1">`

Book names/abbreviations/codes are mapped to the 66-book canon (`Genesis`, `Gen`, `GEN`, `1 Corinthians`, `1Cor`, `I Cor`, etc.). Missing books are allowed; references to them show as "not included in this translation" on the card. Imported translations can be deleted from Settings, which also removes them from IndexedDB.

### Confirming your microphone

The Listen panel includes a **Mic check** control:

1. Open the **Microphone to test** dropdown (defaults to the system default microphone) and pick an input. The list fills in with device names once the browser has microphone permission.
2. Click **Test mic**. The browser asks for microphone permission the first time; a level meter and status line appear.
3. Speak — the meter moves and the status changes to "Sound detected — your microphone is working." If it stays flat, pick another input or check that the mic is not muted or in use by another app.

Notes:

- This confirms the microphone hardware and input level. Speech-to-text is confirmed separately by **Start listening**: the status pill shows the startup state ("Loading offline speech model…" / "Opening microphone…") and then "Listening to the preacher" (or "Listening — transcribing…" for Groq), and words appear in the **Heard** box.
- Both speech engines capture from the microphone selected in **Mic check** (remembered in this browser as a device id), with a fallback to the default input if that device is unplugged. There is no need to change the system default input for recognition.
- Errors (permission blocked, no microphone, device busy, disconnected mid-session) are shown inline rather than leaving the UI stuck.

### If listening does not start

- **Offline (Vosk):** the status shows "Loading offline speech model… n%" while the 41 MB model downloads and initializes, then "Opening microphone…" and "Listening to the preacher". Loading has a 45-second watchdog and can be cancelled with **Cancel loading…**. A missing model file, unsupported browser, blocked microphone, missing/busy device and mid-session disconnect are each reported with an explanation.
- **Whisper local:** if its model isn't downloaded yet, a note on the Listen page links to Settings → Offline Whisper; click Download there (the download can be cancelled and resumed). Model load and each transcription clip each have a watchdog with a clear message pointing at Settings or Vosk.
- **Groq (Whisper):** if no key is saved, a note on the Listen page links to Settings and clicking Start explains the missing key. Offline state is checked before starting. Network errors, timeouts and 5xx responses retry twice and then report clearly; a rejected key (401/403) stops listening immediately.
- **Settings → Speech diagnostics** shows the browser, whether the Vosk offline engine is supported and its model file is reachable, whether a Groq key is saved and which model is selected, whether `api.groq.com` is reachable, microphone permission state, the number of audio inputs, online status, secure-context status and whether the page is inside an iframe. **Run diagnostics** refreshes it; **Copy report** puts a plain-text summary on the clipboard for troubleshooting.
- Typical causes and fixes:
  - **Opened inside an in-app preview pane / embedded browser** (chat or IDE preview, WebView): microphone capture is often blocked there. Open the app directly in desktop Chrome or Edge (`http://localhost:5173/` or the deployed `https://` URL).
  - **`api.groq.com` unreachable or blocked** by a network, firewall or content blocker: allow it, or switch to Offline (Vosk).
  - **Permission prompt waiting:** allow the microphone when prompted, then click Start listening again.
  - **No microphone, busy device or unplugged device:** pick another input under Mic check, close the app using the microphone, or reconnect it.
  - **Typed or pasted input** on the Listen page uses the same local detection and keeps working when speech recognition cannot start.

## Browser support

- **Live microphone:** verified end-to-end in desktop Chrome (159) on `localhost` with a TTS audio clip fed through a fake microphone. Vosk transcribed and displayed John 3:16 on-device; Whisper local transcribed "John chapter 3 verse 16" and hard-book clips ("Habakkuk chapter 2 verse 4", "Deuteronomy chapter 6 verse 5") on-device (WebGPU) with base.en; Groq Whisper large-v3 transcribed two phrases ("Turn with me to John chapter 3 verse 16" and "And then Romans chapter 8 verse 28") and displayed both verse cards. All engines need `https://` or `localhost`, `getUserMedia` and Web Audio; Whisper local additionally needs WebAssembly and Cache Storage; Vosk additionally needs Web Workers and WebAssembly; Groq needs `fetch` and FormData.
- **Fallback:** In any browser (or offline), type or paste what the preacher said into the box on the Listen page — detection is identical.
- **Mic check:** Needs `navigator.mediaDevices` (Chrome, Edge, Firefox, Safari on `https://` or `localhost`). The level meter measures input locally; the test clip is not recorded or sent anywhere.
- **Presenter window:** `BroadcastChannel`; works across tabs/windows of the same origin. The presenter sends a sync request on load and on focus, so it catches up to the current verse.
- Speech recognition is English (`language=en` for Groq; English model for Vosk). The detection parser and UI are English.

## Scripts & tests

```bash
npm test               # vitest run — ~197 tests across 13 files
npm run test:watch
npm run build          # tsc + vite build
npm run bible:index
npm run bible:verify   # structural check of bundled KJV/WEB files
```

- `src/features/detect/referenceParser.test.ts` — 104 cases covering positive phrasings, ranges, multi-reference passages, negatives/false positives, and invalid references.
- `src/features/detect/topicMatcher.test.ts` — 6 tests validating every curated topic reference and topic detection.
- `src/features/bible/importer.test.ts` — 12 tests covering book resolution and JSON/CSV/TSV import formats.
- `src/features/detect/referenceSelection.test.ts` — 5 tests covering newest-reference priority and cooldown fall-through when a sliding transcript window contains several references.
- `src/features/speech/audioUtils.test.ts` — 6 tests for 16-bit mono WAV encoding, clamping and resampling.
- `src/features/speech/speechChunker.test.ts` — 7 tests for VAD chunking: silence is never emitted, pre-roll and pause flush, short clicks are discarded, max-length splits carry overlap tails, overlap expiry and uneven input slices.
- `src/features/speech/transcriptText.test.ts` — 5 tests for boundary overlap deduplication.
- `src/features/speech/groqConfig.test.ts` — 9 tests for stored config parsing, model labels and prompt construction under the character cap.
- `src/features/speech/groqClient.test.ts` — 11 tests for multipart transcription requests, API error details, `Retry-After`, key verification, retryability and user-facing error messages.
- `src/features/speech/whisperLocalConfig.test.ts` — 8 tests for pinned model definitions, file URLs and sizes, localStorage model/ready-hint choices.
- `src/features/speech/whisperLocalModels.test.ts` — 10 tests for cache status, resume after interruption, abort without partials, size validation, network/HTTP/storage errors, download and removal of all model files.
- `src/features/speech/whisperLocalText.test.ts` — 6 tests for Whisper annotation cleanup, missing-model messages and error explanations.
- `src/features/speech/speechEngines.test.ts` — 8 tests for engine validation/labeling and auto-select precedence (ready Whisper model → Groq key → Vosk).

## Project layout

```
public/
  favicon.svg
  bibles/kjv.json, web.json        # bundled public-domain texts
  models/vosk-model-small-en-us-0.15.tar.gz  # bundled offline Vosk model (~41 MB)
scripts/
  build-bible-index.mjs            # regenerates verse-count table
  verify-bible.mjs                 # checks bundled Bibles against 66 books / 1189 chapters / 31102 positions
src/
  main.tsx, App.tsx, App.css       # entry, hash routes, design system
  store.tsx                        # app context: translations meta, active, history
  components/TopBar.tsx
  lib/presenterWindow.ts, presenterPrefs.ts
  features/
    bible/
      types.ts, books.ts           # Reference/Verse/Passage types; 66 books + aliases
      bookCounts.generated.ts      # verse counts per chapter
      reference.ts                 # validation, formatting, expansion
      bundled.ts, db.ts            # KJV/WEB loader; IndexedDB wrapper
      apiBible.ts, resolver.ts     # API.Bible fetch + unified resolver
      importer.ts                  # JSON/CSV/TSV/XML import parser
    detect/
      tokenizer.ts                 # number-word and text tokenizer
      referenceParser.ts           # reference detection engine
      referenceSelection.ts        # ranks candidates / falls through on cooldown
      topicMatcher.ts              # themed verse suggestions
    speech/
      ListenView.tsx               # main listen UI, engine picker, sync broadcaster
      speechEngines.ts             # persisted engine choice ('vosk' | 'groq')
      micConfig.ts                 # persisted microphone device id
      audioUtils.ts                # mic opening, error text, resampling, WAV encoding
      useMicCheck.ts, MicCheck.tsx # mic selector, Test mic button, live level meter
      voskConfig.ts                # Vosk URLs/capability checks
      useVoskRecognition.ts        # offline Vosk hook (model load, worker, recognition)
      groqConfig.ts                # Groq endpoints/models, localStorage config, prompt builder
      groqClient.ts                # transcription request, key test, error mapping
      speechChunker.ts             # energy VAD -> speech-only WAV chunks with overlap
      transcriptText.ts            # overlap deduplication between chunks
      useGroqRecognition.ts        # Groq capture/upload queue/retries/teardown hook
      speechDiagnostics.ts         # browser/mic/Vosk/Groq diagnostics for Settings
    presenter/PresenterView.tsx    # projector window
    history/HistoryView.tsx
    settings/SettingsView.tsx
```

Routes use `HashRouter` so the static build works on any host or subpath without server rewrites.

## Data, storage & licensing

- **KJV** and **WEB** are public domain; bundled JSON adapted from the `thiagobodruk/bible` repository format.
- **NKJV** and other modern translations remain the property of their publishers. SermonPres ships no non-public-domain text. You are responsible for ensuring you have the right to use any translation you connect through API.Bible or upload as a file.
- Stored in `localStorage`: active translation id, translation metadata (including API key if connected), API.Bible key field, Groq API key and selected Whisper model (`sermonpres.groq.v1`), speech engine choice (`sermonpres.speechEngine.v1`), chosen microphone device id, presenter appearance preferences, and verse history (latest 150 entries). Clear site data to reset. The Groq key is never part of the repository or build; each user supplies their own.
- Stored in IndexedDB (`sermonpres` / `translations`): cached KJV/WEB data and imported Bible text.
- In memory only: API.Bible passage responses and the loaded Vosk model for the current page session.
- Audio: with **Offline (Vosk)** and **Mic check**, audio stays in the browser. With **Groq (Whisper large-v3)**, short speech-only WAV clips are sent from the browser to `https://api.groq.com/openai/v1/audio/transcriptions` with your key while listening. SermonPres has no server and stores no audio or transcripts; detected reference history is kept only in this browser.

## Keyboard shortcuts (presenter window)

| Key | Action |
| --- | --- |
| `Space` | Toggle blank screen (also click to resume) |
| `↑` / `+` / `=` | Larger text |
| `↓` / `-` / `_` | Smaller text |
| `0` | Reset text size |
