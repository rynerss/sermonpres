# SermonPres

**Live Scripture detection for preaching.** SermonPres listens to a preacher (or accepts typed/pasted text), detects spoken Bible references and topical verse suggestions, and displays the passage in KJV, WEB, NKJV, or your own preferred version — with a synced presenter/projector window.

Everything runs locally in the browser. There is no backend and no account.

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
| **Listen** (`#/`) | Start/stop continuous speech recognition (with a "starting microphone…" state), run a **Mic check** to pick an input and watch a live level meter, see the interim transcript, type or paste text as a fallback, and view the current verse card plus the session's recent verses. Switch translation from the header of the stage. |
| **Presenter** (`#/present`) | A full-screen, large-type projector view opened via **Open Presenter ↗** or `window.open`. Syncs live over `BroadcastChannel`. `Space` blanks the screen, `↑/↓` or `+/-` resize text, `0` resets. |
| **History** (`#/history`) | Timestamped verse detections (spoken references and suggested topics), stored in this browser, with per-item delete and clear all. |
| **Settings** (`#/settings`) | Choose the active translation, connect API.Bible for NKJV/other licensed versions, import a Bible file, and review listening notes. |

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
3. Speak — the meter moves and the status changes to "Sound detected — your microphone is working." If it stays flat, pick another input or check that the mic is not muted/in use by another app.

Notes:

- This confirms the microphone hardware and input level. Speech-to-text is confirmed separately by **Start listening**: the status pill shows "Starting microphone & recognition…" and then "Listening to the preacher", and words appear in the **Heard** box.
- The Web Speech API always captures from the browser's default microphone and does not let a page switch the recognition input directly. Use the Mic check dropdown to find a working device, then set it as the system default input (or choose it in the browser's site microphone settings) if live listening stays silent.
- The chosen test device is remembered in this browser. Errors (permission blocked, no microphone, device busy, disconnected mid-test) are shown inline.

### If "Start listening" does not start

- The status pill goes "Starting microphone & recognition…" first. If the browser's speech engine never responds within 12 seconds, the app stops waiting, cancels the request and explains what to check instead of hanging on "Starting…".
- Other failures are detected automatically: recognition ending without starting (typical of in-app/embedded browsers), microphone permission blocked, no microphone found, and repeated network errors to the speech service (retried with 1s / 2s / 4s back-off, then reported).
- **Settings → Speech diagnostics** shows the browser, whether `SpeechRecognition` and `getUserMedia` exist, microphone permission state, the number of audio inputs, online status, secure-context status and whether the page is inside an iframe. **Run check** refreshes it; **Copy report** puts a plain-text summary on the clipboard for troubleshooting.
- Typical causes and fixes:
  - **Opened inside an in-app preview pane / embedded browser** (chat or IDE preview, WebView): microphone capture is usually blocked there. Open the app directly in desktop Chrome or Edge (`http://localhost:5173/` or the deployed `https://` URL).
  - **Network blocks Google's speech service**: Chrome's online recognition cannot reach its server. Try another network, or use the typed/pasted input on the Listen page, which runs the same detection locally.
  - **Permission prompt waiting**: allow the microphone when Chrome asks, then click Start listening again.
- Chrome and Edge send microphone audio to their speech-recognition service; nothing is stored by SermonPres. The typed/pasted fallback keeps working completely offline.

## Browser support

- **Live microphone:** Web Speech API (`SpeechRecognition`) — best in **Chrome or Edge** on desktop. Chrome sends audio to its speech service, so live listening needs a network connection. Recognition restarts automatically after pauses, reports permission/microphone errors clearly, and uses a 12-second start watchdog so a blocked engine cannot leave the UI stuck on "Starting…". Verified end-to-end in desktop Chrome: a spoken reference was transcribed, detected and displayed as a verse card.
- **Fallback:** In any browser (or offline), type or paste what the preacher said into the box on the Listen page — detection is identical.
- **Mic check:** Needs `navigator.mediaDevices` (Chrome, Edge, Firefox, Safari on `https://` or `localhost`). The level meter measures input locally; no audio is recorded or sent anywhere by the app.
- **Presenter window:** `BroadcastChannel`; works across tabs/windows of the same origin. The presenter sends a sync request on load and on focus, so it catches up to the current verse.
- Speech recognition is English (`en-US`). The detection parser and UI are English.

## Scripts & tests

```bash
npm test           # vitest run — parser, topic matcher, importer
npm run test:watch
npm run bible:index
npm run bible:verify   # structural check of bundled KJV/WEB files
```

- `src/features/detect/referenceParser.test.ts` — 104 cases covering positive phrasings, ranges, multi-reference passages, negatives/false positives, and invalid references.
- `src/features/detect/topicMatcher.test.ts` — validates every curated topic reference and topic detection.
- `src/features/bible/importer.test.ts` — book resolution and JSON/CSV/TSV import formats.
- `src/features/speech/useSpeechRecognition.test.tsx` — 13 jsdom cases with a fake `SpeechRecognition`: start/transcript/stop, interim vs final results, automatic restart after silence, network back-off and give-up, never-starting engine, watchdog timeout, cancel-while-starting, handler exceptions, and unsupported browsers.

## Project layout

```
public/
  favicon.svg
  bibles/kjv.json, web.json        # bundled public-domain texts
scripts/
  build-bible-index.mjs            # regenerates verse-count table
  verify-bible.mjs                 # checks bundled Bibles against 66 books / 1189 chapters / 31102 positions
src/
  main.tsx, App.tsx, App.css       # entry, hash routes, design system
  store.tsx                        # app context: translations meta, active, history
  components/TopBar.tsx
  lib/presenterWindow.ts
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
      topicMatcher.ts              # themed verse suggestions
    speech/
      useSpeechRecognition.ts      # continuous SpeechRecognition hook + watchdog/retries
      useSpeechRecognition.test.tsx  # lifecycle/retry/watchdog tests with a fake engine
      speechDiagnostics.ts         # browser/mic capability snapshot for Settings
      useMicCheck.ts               # device listing + getUserMedia input-level meter
      MicCheck.tsx                 # "Mic check" selector, Test mic button, meter
      ListenView.tsx               # main listen UI + sync broadcaster
    presenter/PresenterView.tsx    # projector window
    history/HistoryView.tsx
    settings/SettingsView.tsx
```

Routes use `HashRouter` so the static build works on any host or subpath without server rewrites.

## Data, storage & licensing

- **KJV** and **WEB** are public domain; bundled JSON adapted from the `thiagobodruk/bible` repository format.
- **NKJV** and other modern translations remain the property of their publishers. SermonPres ships no non-public-domain text. You are responsible for ensuring you have the right to use any translation you connect through API.Bible or upload as a file.
- Stored in `localStorage`: active translation id, translation metadata (including API key if connected), API.Bible key field, and verse history (latest 150 entries). Clear site data to reset.
- Stored in IndexedDB (`sermonpres` / `translations`): cached KJV/WEB data and imported Bible text.
- In memory only: API.Bible passage responses for the current session.
- Audio is handled by the browser's speech recognition; SermonPres itself records nothing and sends nothing to any server.

## Keyboard shortcuts (presenter window)

| Key | Action |
| --- | --- |
| `Space` | Toggle blank screen (also click to resume) |
| `↑` / `+` / `=` | Larger text |
| `↓` / `-` / `_` | Smaller text |
| `0` | Reset text size |
