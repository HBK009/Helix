# Helix: what is useless, and what is left for you to do

## 1. Useless or leftover parts

Nothing here is needed to run Helix. Everything was checked by following what `main.js` and
`preload.js` actually load, and by searching for names nothing else uses.

### Safe to delete now
| What | Size | Why |
|---|---|---|
| `helix-review-patch.zip` and the empty `helix-review-patch/` folder | 183 KB | An old patch that ended up inside the project |
| `.freebuff/` | 76 B | Leftover from an agent tool |
| `backend/test.js` | 2 KB | A script that calls the live API. It is not a test and nothing runs it |
| `backend/ocr.test.js` | 5 KB | A test file sitting in `backend/`. `npm test` never runs it. Move it to `tests/` or delete it |
| `express`, `ws`, `playwright`, `screenshot-desktop` in `package.json` | big | No app code uses them (`screenshot-desktop` is only used by `_vision_probe.js`). Run `npm uninstall express ws playwright screenshot-desktop`. Playwright alone is a large download |
| `data/helix-memory.backup-*.json` | 2 KB | An old backup from the memory cleanup |

### Benchmarks and probes (keep only if you still run them)
- **39 files in the project root, 135 KB**: `_bench_*.js`, `_test_*.js`, `_*.ps1`, `_r1.json`, `_r2.json`,
  `_r3.json`, `_vulkan_bench.js`, `_whisper_bench.js`, and others. They were used to measure speed.
  **Keep `scripts/_prereq_audit.js`**: it tells you what is missing on a PC.
- **`bench-fixtures/`, 5.8 MB**: audio samples used only by those benchmarks.
- `PERFORMANCE-REPORT.md` is the write-up of those benchmarks. Keep it as a record or delete it.
- `graphify-out/`, 2.9 MB: a code map for the graphify tool only.

### Dead code (nothing calls it)
- `runViaInterpreter` in `backend/commands.js`, and `interpreterExe` in `backend/paths.js`. This starts Open
  Interpreter with its approvals and sandbox switched off. Nothing can reach it any more, so delete it.
- `backend/memory.js`: `addConversation`, `getHistory`, `setPreference`, `getPreference`, `addSkill`,
  `getSkills`, `getRoutines`. This is the old chat-history storage, replaced by `sessions.js`, the learner
  and the `skills/` folder.
- `backend/skills.js`: `saveJs` and `saveText`. Skills are only ever loaded from the folder, so nothing creates them.
- A few exports that only tests or nothing use, such as `vision.analyzeImage`, `screen.thumbnailFromDesktopCapturer`
  and some helpers in `routines.js`, `sessions.js`, `localllm.js` and `websearch.js`. Harmless.

### Documents that overlap
`README.md` (26 KB), `RUN-INSTRUCTIONS.md` (14 KB), `ARCHITECTURE.md`, `PERFORMANCE-REPORT.md` and `REVIEW.md`
repeat each other in places. Merging them into README plus ARCHITECTURE would be easier to keep correct.

### Data that grows
`data/sessions.json` (253 KB), `data/runs.json` (48 KB) and `data/audit.log` (73 KB). Logs trim themselves
(Settings, Storage). Conversations can be cleared in Settings.

## 2. What you need to do

1. **Rotate your API keys.** `.env` (Mistral, OpenRouter, custom) was inside the zip you uploaded. Never zip `.env`.
   `config.json` holds no keys, which is good.
2. **Unzip the patch over your `Helix` folder.** It replaces only the files I changed. It does not touch
   `data/`, `.env`, `config.json` or `node_modules`.
3. **Run `npm test`.** Expect everything green. Two tests that need real Whisper and the voice model were skipped in
   my test environment because it has neither; they run on your PC.
4. **Start Helix and open the Desktop.** The welcome tour appears once (you can skip it).
5. **To use the camera:** Windows Settings → Privacy & security → Camera → allow desktop apps. Then in Helix,
   Safety → Camera (it is off by default), then Vision → Camera.
6. **Try these on your PC, because I could not run Electron or Windows:** the real windows and tray, the camera
   with your webcam, the light theme with "Match Windows", the mood chips on the small avatar, and in-window
   approvals (Safety → "Show approvals inside this window").

## 3. What you do NOT need to install

Nothing new. Your own audit (`RUN-INSTRUCTIONS.md`, verified 2026-10-07) found Node, Electron, Whisper, the voice
model, Kokoro and llama.cpp already present, and none of the new features adds a dependency. The desktop is
shipped already built, so you only need `npm run desktop:build` (Node and internet) if you edit `desktop/src`.
Ollama is installed but not running; it is only a fallback and can stay off.
