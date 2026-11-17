# Helix — Run Instructions (verified on this PC)

Project root: `C:\Users\admin\Helix`
Verified: 2026-10-07 · Windows, cmd.exe

Citations name **functions and files, not line numbers.** The architecture pass moved
code between modules (one owner per concern), so a `file:line` reference ages within a
day while a function name survives the move. Where a path is resolved dynamically,
`node scripts/scripts/_prereq_audit.js` prints the answer instead of this file guessing it.

---

## 1. Launch command

Nothing needs to be started by hand first. The app spawns its own local LLM server on
demand, and every other local tool is called as a one-shot child process.

```cmd
cd /d C:\Users\admin\Helix
npm start
```

Equivalent one-liner from anywhere:

```cmd
npx --prefix C:\Users\admin\Helix electron C:\Users\admin\Helix
```

Or just double-click `C:\Users\admin\Helix\start-helix.bat`. It does
`cd /d "%~dp0"` then `npx electron .`, so it is cwd-safe.

`npm run dev` is **identical** to `npm start`. The `--dev` flag is declared in
`package.json:8` but nothing in the codebase ever reads it — verified by grep, the only
`--dev` hits are inside `node_modules\playwright-core`. Do not expect devtools or any
different behaviour.

### Working directory matters

`electron .` resolves `.` against the current directory, and `main.js` resolves
`config.json`, `preload.js`, `public\index.html` and `public\pet.html` relative to
`__dirname`. If cwd is wrong you get a blank window or a config that silently
regenerates. Always `cd /d C:\Users\admin\Helix` first, or use `start-helix.bat`.

---

## 2. Prerequisite status — all verified on this PC

| # | Prerequisite | Status | Required? |
|---|---|---|---|
| 1 | Node.js + npm | **OK** — v24.15.0 / npm 12.0.2 | **REQUIRED** |
| 2 | Electron binary | **OK** — v33.4.11 | **REQUIRED** |
| 3 | npm deps (express, ws, screenshot-desktop, playwright) | **OK** — 146 packages | **REQUIRED** |
| 4 | `whisper-cli.exe` | **OK** — present in cpu + vulkan | Optional (voice only) |
| 5 | `ggml-base.en.bin` | **OK** — 141 MB | Optional (voice only) |
| 6 | `llama-server.exe` | **OK** — present in cpu + vulkan | Optional (offline chat) |
| 7 | Dolphin GGUF | **OK** — `dolphin-2.8-mistral-7b-v02-Q4_K_M.gguf` | Optional (offline chat) |
| 8 | Qwen3 GGUF (fallback model) | **OK** — `Qwen3-0.6B-Q4_0.gguf` | Optional |
| 9 | `koko.exe` (Kokoro TTS) | **OK** | Optional (speech out) |
| 10 | Kokoro ONNX model + voices | **OK** — both present | Optional (speech out) |
| 11 | Ollama | **Installed, NOT RUNNING** — client v0.35.1 | **Optional** |
| 12 | PowerShell (wake word STT) | **OK** — `C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe` | Optional |
| 13 | `silero_vad_v5.onnx` (voice activity) | **OK** — `~\.cache\helix\vad\`, 2.2 MB | Optional (falls back to energy) |

**Nothing is missing.** Electron + Node are the only hard requirements. Everything else
degrades one feature at a time and never blocks launch.

### Copy-pasteable verification

```cmd
node -v & npm -v
```

```cmd
if exist "C:\Users\admin\Helix\node_modules\electron\dist\electron.exe" ("C:\Users\admin\Helix\node_modules\electron\dist\electron.exe" --version) else (echo MISSING electron)
```

```cmd
dir /b "C:\Users\admin\.cache\lemonade\bin\whispercpp\vulkan\whisper-cli.exe"
dir /b "C:\Users\admin\.cache\huggingface\hub\models--ggerganov--whisper.cpp\snapshots\5359861c739e955e79d9a303bcbc70fb988958b1\ggml-base.en.bin"
dir /b "C:\Users\admin\.cache\helix\vad\silero_vad_v5.onnx"
```

One command prints every path Helix actually resolved, because
`backend\paths.js` owns them and `scripts/_prereq_audit.js` asks it rather than repeating them:

```cmd
node scripts/scripts/_prereq_audit.js
```

```cmd
dir /b "C:\Users\admin\.cache\lemonade\bin\llamacpp\cpu\llama-server.exe"
dir /b "C:\Users\admin\.cache\huggingface\hub\models--lmstudio-community--dolphin-2.8-mistral-7b-v02-GGUF\snapshots\5c9e6a3a006e9facc8f0895d89ea8bff3cff622d\*.gguf"
```

```cmd
dir /b "C:\Users\admin\.cache\lemonade\bin\kokoro\cpu\koko.exe"
dir /b "C:\Users\admin\.cache\huggingface\hub\models--mikkoph--kokoro-onnx\snapshots\abf6e2a176872a599e992bd9cf38b370d0eea9e3"
```

```cmd
where ollama & curl -s --max-time 5 http://127.0.0.1:11434/api/tags
```

---

## 3. Why each optional component is optional

These are the exact failure behaviours, so you know what you lose rather than guessing.

**Whisper (`backend\whisperstt.js`) — optional.** The `require` near the top of `main.js`
is wrapped in `try/catch`, so a missing module sets `whisperstt = null`. The
`whisper-status` IPC handler returns `{ available: false }`, and `voice-live-start`
reports "Local speech recognition is not ready." Voice input silently no-ops. The pet,
chat and bubble are unaffected.

Note the `try/catch` only covers the *require*. If the module loads but the binary or
model is missing, `isAvailable()` returns false — still non-fatal.

**llama-server + Dolphin GGUF (`backend\localllm.js`) — optional, auto-started.**
`desktop-system` calls `detectRuntime({ autoStart: false })`, so nothing is spawned at
boot. `startLlamaServer()` spawns on demand via the `local-llm-start` IPC and waits up to
90 s for `/health` on port **8077**. If the exe or model is missing it throws, which is
caught and returned as `{ success: false }`.

`backend\providers.js` also calls `detectRuntime({ autoStart: true, waitMs: 20000 })` as
a last-resort rescue when every cloud provider fails, and with `useLocalLlm: true` it
prefers the local runtime only when it is already running.

The exact command the app runs, if you ever want to start it by hand:

```cmd
"C:\Users\admin\.cache\lemonade\bin\llamacpp\cpu\llama-server.exe" -m "C:\Users\admin\.cache\huggingface\hub\models--lmstudio-community--dolphin-2.8-mistral-7b-v02-GGUF\snapshots\5c9e6a3a006e9facc8f0895d89ea8bff3cff622d\dolphin-2.8-mistral-7b-v02-Q4_K_M.gguf" --port 8077 -c 4096 -t 6 --host 127.0.0.1 -np 1
```

**Ollama — optional, and it is a *fallback*, not a prerequisite.** It is only consulted
if llama-server on 8077 is not already up (`isOllamaRunning()` in `localllm.js`), and it
is probed with a 2.5 s timeout so a dead Ollama costs nothing. On this PC Ollama is installed
(`C:\Users\admin\AppData\Local\Programs\Ollama\ollama.exe`, v0.35.1) but **not running** —
`curl` to 11434 fails with connection refused. That is the expected, healthy state and
needs no action.

If you ever want it, start it first in its own window:

```cmd
ollama serve
```

**Kokoro TTS (`backend\kokoro.js`) — optional.** `isAvailable` is computed in the
constructor and `synthesize()` early-returns
`{ success: false, error: 'Kokoro not installed' }`. No throw, no crash — the pet just
speaks silently.

**Voice activity (`backend\vad.js`) — optional within an optional feature.** It loads the
Silero v5 ONNX model through `onnxruntime-node`; if the model or the runtime is missing,
`status()` reports `energy` and the detector falls back to an amplitude threshold, which
still works but needs you to actually stop talking rather than merely pause. The System
page shows which one is live.

**PowerShell wake word (`backend\voice.js`) — optional.** Spawned as a child PowerShell
process on a timer. Failures emit an `error` event which the main process forwards to the
renderer as a `voice-status`. Non-fatal.

**Cloud API keys — required only for cloud chat.** Keys live in `.env` (copy
`.env.example`), never in source or `config.json`. `backend\secrets.js` is the only module
that knows their names, and on first launch after upgrading any key still in
`config.json` is moved to `.env` by `secrets.migrateKeysOutOfConfig`. The desktop's
**Providers** card writes them there too and never reads a value back — a window only ever
sees `set` / `missing`. The order the providers are tried is the `providers.order`
setting, so chat works offline only if the local runtime is running.

---

## 4. Pet bubble start behaviour — the important gotcha

Helix opens **two** windows:

| Window | File | Size | Role |
|---|---|---|---|
| Chat menu | `public\index.html` | 420×640 | The full assistant UI |
| **Pet bubble** | `public/pet.html` | 130×130 | The desktop avatar |

Both are created in `app.whenReady()`: `createWindow()`, `createTray()`,
`createPetWindow()`.

`createPetWindow()` options: `frame: false`, `transparent: true`,
`backgroundColor: '#00000000'`, `skipTaskbar: true`, `alwaysOnTop: true`,
`focusable: false`, `resizable: false`, docked bottom-right at
`workAreaSize.width - 170`, `workAreaSize.height - 170`.

### The bubble does NOT appear at launch. This is intended.

```js
petWindow.once('ready-to-show', () => {
  if (!mainWindow || !mainWindow.isVisible()) petWindow.show();   // bubble stays hidden
});
```

`createWindow()` runs first and shows the chat menu, so `mainWindow.isVisible()` is true
and the bubble stays hidden. The comment in `createPetWindow()` says it outright:
the menu is already open, so tuck the bubble away.

**Correct way to reveal the bubble — close or minimize the chat menu:**

- Click the `–` (minimize) button → `windowClose()` in `renderer.js`
- Click the `×` (close) button → `windowClose()` in `renderer.js`
- Or click the tray icon while the menu is visible

All three route to `ipcMain.handle('window-close')` → `hideMenu()`, and `hideMenu()` is
what calls `petWindow.show()`.

Neither button quits the app. `mainWindow.on('close')` calls `preventDefault()` and
hides, so the app keeps running in the tray. Same guard on the bubble window.

### Bubble interactions

- **Hover** → `pet-hovered` → `showMenu()`, which opens the chat window *and hides the
  bubble* so it never covers the chat.
- **Click** → `pet-clicked` → `showMenu()`.
- **Double-click** → wiggle in place.
- **Right-click** → context menu: Open Helix / Start listening / Wander the desktop /
  Hide to tray / Quit Helix.
- Wandering only ever moves the **bubble**, never the menu (`getPetTarget`).

So the intended loop is: menu opens at launch → you close it → bubble appears → hover or
click the bubble → menu reopens and bubble hides again.

### Success signal

A 130×130 transparent avatar in the bottom-right corner showing `😊` with the label
`Ready!` (`setMood('happy')` in `pet.js`). No taskbar entry, always on top, visible on
all workspaces including fullscreen. The eyes drift every 5.2 s while idle.

### Wrong ways to start it

- **Opening `public\pet.html` in Chrome/Edge** — `window.helix` is undefined. `pet.js`
  does not crash; its `bridge()` helper no-ops on every call. You get a
  static dead avatar with no IPC: hover/click do nothing, mood never changes.
- **`npx electron public\pet.html`** — loads the page but skips `main.js` entirely, so no
  `ipcMain` handlers are registered. Same dead avatar, and no chat window.
- **Running `npx electron .` from the wrong cwd** — blank window or a regenerated
  `config.json`.

Always start through `npm start` / `start-helix.bat` from the project root.

---

## 5. What breaks if the project folder moves

Short answer: **moving `C:\Users\admin\Helix` is safe. Moving it to a different user
account or a different machine is not.**

Every internal path uses `__dirname`, so the folder is self-contained: `config.json` and
`preload.js` and `public\` are resolved by `main.js` from `__dirname`; `memory.js`,
`sessions.js` and `routines.js` all read their directory from `paths.dataDir`.

Every *external* tool and model path is resolved by one module, `backend\paths.js`, from
`HELIX_HOME` (or the user profile) plus a `.cache` layout, which is completely
independent of where Helix lives:

- `paths.js` — whisper dirs + model, llama.cpp dirs + GGUF, `koko.exe` +
  `kokoro-v1.0.onnx` + `voices-v1.0.bin`, the Silero VAD model, the Python venv
- `config.json` — `interpreterPath`, `crewaiPath`
- `node scripts/scripts/_prereq_audit.js` prints every resolved path (`paths.report()` is the same list
  the app logs at startup), and each `HELIX_*` override is documented in `paths.js`

So after a move, check only these:

| Risk | Severity | Fix |
|---|---|---|
| `node_modules` not moved with the folder | **Breaks launch** | `npm install` in the new location |
| Launching from wrong cwd | **Breaks launch** | `cd /d <new path>` or use `start-helix.bat` |
| `data\*.json` (memory, routines, sessions) | Cosmetic | Travels with the folder automatically |

Things that break only if you change the **user account or machine**, not the folder:

- All `.cache\lemonade` binaries and `.cache\huggingface` models, plus the Silero VAD
  model in `.cache\helix\vad`
- `HELIX_HOME` and the per-tool `HELIX_*` overrides in `backend\paths.js`, if you would
  rather point Helix at a copy than move anything
- `config.json` `interpreterPath` → `C:\Users\admin\.openinterpreter\...`
- `config.json` `crewaiPath` → `C:\Users\admin\crewai-projects\demo_crew`
- `backend\tools.js` (the `manage_file` tool) — Desktop/Documents OneDrive redirection,
  built from `paths.HOME`
- `backend\paths.js` `venvPython` — `.venv\Scripts\python.exe`, overridable with
  `HELIX_PYTHON`
- `backend\commands.js` — the VS Code path

---

## 6. Cold start order

There is no required order. If you want everything local and offline:

1. `npm start` from the project root — app launches, chat window opens.
2. Close the chat window — the pet bubble appears.
3. For offline chat, the app spawns llama-server itself on first use. Or start it
   manually with the command in §3.
4. Ollama is never needed. Leave it stopped.

---

## 7. Quit

Closing a window does **not** quit — both close handlers prevent default and hide.
Use the tray icon → `Exit Helix`, or right-click the bubble → `Quit Helix`. Both set
`app.isQuitting = true` first so the close handlers let the process through.

`window-all-closed` calls `app.quit()` on Windows, so if you force
`Ctrl+Shift+Esc` you will need to relaunch.
