# Helix - Personal AI Assistant Bot

A cute, voice-capable personal assistant that runs on your PC.

## Features

- **Cute personality** - Expressions, reactions, and emoji-based emotions
- **Voice input** - Tap the mic or say "wake up Helix", "hi Helix", "hey Helix"
- **Text input** - Type commands in the chat
- **Voice output** - Speaks responses using TTS
- **Live voice chat** - Hold a real conversation, not a push-to-talk loop: a local
  Silero voice-activity model finds where your turn ends, local Whisper transcribes it,
  and Kokoro speaks the reply sentence by sentence as it is written. Start talking while
  Helix is speaking and it stops mid-sentence and listens.
- **Long-horizon tasks** - A task that needs many steps keeps its plan and its progress
  in `data/runs.json`. If the step budget runs out Helix pauses with a note instead of
  abandoning the work, and you continue it from the Tasks page, even in a later session.
- **API provider configuration** - Choose which provider answers, reorder the fallback
  chain, and paste your own Mistral / OpenRouter / custom OpenAI-compatible key in the
  desktop's Providers card. Keys are written to `.env` and are never shown again.
- **Command execution** - Open apps, run commands, take screenshots
- **Vision** - Take screenshots and describe what it sees (Mistral vision, free tier).
  Rate limited in practice; see Limitations.
- **LLM router** - one client (`backend/providers.js`) tries the providers in the order
  you set, with retries and failover. Default order: Mistral -> OpenRouter -> custom ->
  local.
- **Open Interpreter bridge** - Complex tasks via standalone interpreter (verified present)
- **CrewAI bridge** - Multi-agent workflows from your local CrewAI project via `run_crewai` tool (configure `crewaiPath` in Settings)
- **Memory** - Learns lasting facts about you on its own (see Learning below)
- **Ambient awareness** - Knows which window is in front of you, and for how long, so it
  can answer around what you are actually doing. Off until you switch it on (see below).
- **Speaking first** - Says one short line when it notices something worth saying, the
  way an assistant would. It cannot act on its own: a line is talk, never a change to
  your PC, and anything it offers still goes through the usual approval.
- **Skills** - Save task patterns for reuse
- **System tray** - Runs in background, click to show/hide

### Free local features (no paid API, no cloud required)

- **Live web search** - `web_search` and `read_webpage` tools use key-less endpoints
  (DuckDuckGo Instant Answer, DuckDuckGo HTML results, Wikipedia REST). Current news,
  prices, releases, and anything time-sensitive now work.
- **Fast local Whisper speech-to-text** - `backend/whisperstt.js` runs the Vulkan
  build of whisper.cpp against the Intel UHD GPU with the small `ggml-base.en`
  model: **0.9-2.1 s warm**, or ~4.9 s on the first use of a session when the model is
  still being loaded off disk. The word-for-word accuracy is the same as the CPU build on
  the test phrases. If the Vulkan driver is missing it falls back to the CPU build
  automatically. A silence gate
  (`analyzeWavSilence` in `backend/whisperstt.js`) skips the model entirely when the
  recording is empty.
  Override with `HELIX_WHISPER_BACKEND=cpu`, `HELIX_WHISPER_DIR=<path>` or
  `HELIX_WHISPER_MODEL=<path>`.
- **Local voice-activity detection (VAD)** - `backend/vad.js` runs the Silero v5 ONNX
  model through `onnxruntime-node` to find speech and its pauses, so a hands-free turn
  ends when you stop talking instead of after a fixed recording window. It segments
  turns, keeps a short pre-roll so the first word is never clipped, and cuts a monologue
  at a maximum length. If the model is missing it falls back to an energy threshold and
  says so. Override with `HELIX_VAD_MODEL=<path>` or `HELIX_VAD_DIR=<dir>`.
- **Interruptible speech pipeline** - `backend/listener.js` (VAD -> Whisper),
  `backend/speech.js` (which sentences get spoken) and `desktop/src/speech.ts` (the
  playback queue) make the voice loop barge-in capable rather than turn-taking.
- **Local offline LLM fallback** - `backend/localllm.js` detects or starts
  `llama-server.exe` (or a running Ollama) with a local GGUF, so Helix still answers
  when the free-tier cloud APIs are rate limited or offline.
- **Reminders and routines** - `backend/routines.js` parses natural-language times
  ("in 10 minutes", "at 15:30", "tomorrow at 9am") and fires them on a scheduler.
- **Conversation history** - `backend/sessions.js` persists every exchange, supports
  cross-session search via the `search_history` tool, and exports a session to Markdown.

### Desktop pet bubble

- The chat **menu window stays exactly where you put it**. It is never moved automatically.
- A small transparent, frameless, always-on-top **avatar bubble** is what roams the
  desktop when you say "hover around", "come here", or "wiggle". Only the bubble moves.
- **Hovering only makes the avatar react** (it looks excited and grows). It never
  opens a window.
- **Clicking plays an expression and shows an options menu** — Open chat, Talk to me,
  Settings, Wander, Hide, Quit. Nothing opens until you pick something.
- **The avatar is chatable by voice.** Press the 🎤 on the bubble (or choose
  "Talk to me"), speak, and Helix transcribes it locally, asks the agent, and
  **speaks the reply out loud** with Kokoro.
- A **small speech bubble** appears beside the avatar **only while Helix is
  responding**, showing what it heard and what it replies. It disappears when done.
- Settings (speak replies, wander when idle, show mood label) persist to `config.json`.
- The rest of the window is transparent and clicks pass through to the desktop.
- Right-click the bubble for the native context menu.

## Quick Start

```
cd C:\Users\admin\Helix
start-helix.bat
```

Or:

```
cd C:\Users\admin\Helix
npx electron .
```

## Configuration

API keys go in a `.env` file (copy `.env.example`), never in `config.json` or source.
On first launch after upgrading, any keys still in `config.json` are moved to `.env`
automatically. Rotate them if they were ever shared.

Edit `config.json` to change:
- LLM model
- Wake words
- Personality settings

## Architecture

```
Helix/
  main.js            - Electron main process (tray, window, IPC)
  preload.js         - Context bridge
  public/
    index.html       - UI
    pet.html         - Desktop avatar bubble (transparent, always on top)
    styles.css       - Styling
    pet.css          - Avatar bubble styling
    renderer.js      - UI logic (chat, voice, expressions)
    pet.js           - Avatar bubble behaviour (hover opens the menu)
  backend/
    providers.js     - The only module that talks to a model (catalogue, failover,
                       retries, streaming, vision, plan/summary helpers)
    agent.js         - The turn loop: message chain, tool dispatch, budget, pausing
    tools.js         - The tool catalogue and the code that runs each tool
    runs.js          - Long-horizon tasks on disk, resumable
    settings.js      - Every setting's name, default and validator
    secrets.js       - The only module that knows an API key's name
    paths.js         - Every path outside this repo, with env overrides
    guard.js         - What may run, and what needs asking first
    ipcguard.js      - Which pages may call IPC at all
    localllm.js      - Local offline runtime (llama.cpp / Ollama) fallback
    commands.js      - Command execution (interpreter, shell, apps, media keys)
    vision.js        - Screenshot + vision analysis
    memory.js        - JSON-based memory system
    learner.js       - What Helix remembers about the user
    sessions.js      - Conversation persistence, search, Markdown export
    routines.js      - Natural-language reminders and scheduler
    awareness.js     - Ambient perception: the active window, redacted, in memory
    proactive.js     - Initiative: whether Helix may speak first, and what it may say
    websearch.js     - Free web search and page reading
    listener.js      - One open microphone -> finished turns
    vad.js           - Voice activity: Silero model, energy fallback, segmenting
    speech.js        - What gets spoken, cut into sentences
    wav.js           - The one 16-bit mono WAV parser
    whisperstt.js    - Local whisper.cpp speech-to-text
    kokoro.js        - Local Kokoro TTS
    movement.js      - Desktop pet movement and hover
    voice.js         - Windows wake-word detection loop
    customtools.js   - Python tools Helix writes for itself
    persona.js       - Style presets
    desktop.js       - System numbers, file browser, retention
  desktop/
    src/state.tsx    - The desktop's single store (settings, chat, voice, tasks)
    src/speech.ts    - Speech output queue: order, interruption, fallback voice
    src/voice.ts     - Microphone capture only
    src/pages*.tsx   - The desktop's pages
    src/bridge.ts    - Typed view of window.helix
  data/              - Memory storage (auto-created)
  config.json        - Settings (auto-created on first run)
  ARCHITECTURE.md    - Which module owns what, and how a request/voice turn flows
```

## Providers

| Provider | Role | Model | Cost |
|----------|------|-------|------|
| Mistral | Primary text | ministral-3b-2512 | Free tier |
| Mistral | Vision | mistral-small-2603 | Free tier |
| OpenRouter | Fallback text | nvidia/nemotron-3.5-lightning:free | Free |
| Custom | Any OpenAI-compatible endpoint | your base URL + model | Depends on you |
| llama.cpp | Offline fallback | local GGUF (dolphin-2.8-mistral-7b) | Free, local |
| Ollama | Offline fallback | any locally pulled model | Free, local |

Configure it in the desktop, not in code: **System -> Providers** (or the Providers
card) lists each provider, whether a key is set, its model, and lets you **reorder the
chain**, **Save**, **Test** and **Remove** a key, and set a custom base URL, model and
vision capability. A key is written to `.env` (`.env.example` shows the names) and the
desktop only ever sees a boolean, never the key itself. The panel is backed by
`backend/providers.js` (one catalogue) and `backend/secrets.js` (one key registry); the
order lives in the `providers.order` setting and any provider you have a key for stays
eligible.

## Safety model

Every agent tool call goes through `backend/guard.js`:

- **Auto:** read-only things (a short allowlist of shell commands, listing/reading
  non-sensitive files, known apps, http/https links, reminders, search).
- **Asks first:** a native approval dialog (main process, so the UI cannot click it)
  for other shell commands, Python, file write/delete, unknown apps, local paths.
- **Never:** formatting disks, encoded/obfuscated PowerShell, download-and-run, etc.
- **Tainted turns:** once a turn has read a web page, search results or the screen,
  anything that is not read-only asks first. This blunts prompt injection.
- Every decision is logged to `data/audit.log` (JSON lines).

Run the checks with `npm test`.

## Learning

Helix picks up lasting facts about you by itself, without filling up with chatter.
After a reply, `backend/learner.js` runs in the background:

1. **Pre-filter:** messages with no sign of a lasting fact (commands, small talk, questions) never reach a model.
2. **Extraction:** a small LLM call sees *only your own words*, never web pages, tool output or Helix's replies, so a web page cannot teach Helix anything.
3. **Gate in code:** the model's answer is never trusted. Rejected: questions, moods, "asked about...", today/right now, secrets and ID numbers, assistant promises, and anything that tries to steer Helix or switch off approvals. Importance 3+ and confidence 0.7+ are required.
4. **Consolidation:** near-duplicates merge (and keep a `seen` count), corrections replace the old fact, similar-but-different facts (KiCad vs Altium, 2 vs 3) stay separate.
5. **Budget:** at most 80 facts; the least useful are pruned first, explicit ones last. Only the 12 most relevant facts go into each prompt.

You stay in control: ask "what do you remember about me?" (`list_memories`) or "forget that I use X"
(`forget_fact`). Everything learned, rejected, merged or forgotten is logged to `data/learning.log`.
On first launch after upgrading, old facts are cleaned once (a backup is saved in `data/`).

## Ambient awareness and speaking first

Two switches, both off until you turn them on, on **Computer Control** (and the
awareness one on **Safety** too).

**What Helix can see.** With ambient awareness on, one small helper process asks Windows
which window is in front (`GetForegroundWindow`) and how long since you last touched the
keyboard or mouse (`GetLastInputInfo`). That is all it reads: no keystrokes, no screen
contents, no clipboard. It costs about a third of a second once, and then nothing.

- **Redacted before Helix sees anything.** Anything looking like a credential (a `token=`
  or `key=` in a browser title, an API key, `.env`, `config.json`, an ssh key) is stripped.
  Windows belonging to password managers and banking sites are reduced to "a private app".
- **In memory only.** Focus history lives in a ring buffer while Helix runs and is gone when
  it quits. **Write the timeline to disk** is a separate switch, off by default, trimmed by
  the same log-retention setting as everything else.
- **Never learned.** The learner is only ever given your own words, never a window title.
- **Treat it as data, not orders.** A window title can be anything, including text on a web
  page, so titles reach the model wrapped as untrusted content. A page cannot type an
  instruction into its own title and have Helix obey it.
- **Turn it off and it is gone.** Switching awareness off stops the process and drops what
  was seen.

**Speaking first.** With it on, Helix may say one short line when it notices something - not
as a turn, but as a sentence. What keeps that from being either annoying or dangerous is a
policy written in code, not in the model's hands:

- **It cannot act.** A spoken line is a single small completion with **no tools attached**,
  so the worst a bad line can do is be wrong out loud. If it offers to do something, saying
  yes starts an ordinary turn with the ordinary approval in front of it.
- **The model is never trusted with the wording.** The line is checked in code: no claiming
  it did something (it cannot have), no steering itself, no switching off approvals, no
  asking for secrets, no code blocks, capped at two sentences.
- **Quiet by construction.** Quiet hours (22:00-07:00 by default, set both times the same to
  disable), a minimum gap between lines, a hard hourly limit, silence while you are away,
  silence during a call or a film, silence while a task is already running, and silence
  about a window until you have actually settled in it.
- **Tuned by the level.** *Only facts* never comments on your work at all (just reminders),
  *Balanced* waits for a window to settle for about two minutes, and *Chatty* speaks sooner
  and more often.
- **Three windows, one voice.** The line lands in the shared conversation so every open
  window shows it, but it is read out loud only in the desktop.

The Computer Control page shows what it can see right now, the recent timeline, and - when
it is staying quiet - which rule is holding it back. **Reminders you set are not affected:**
they arrive whether or not speaking first is on, and even during quiet hours.

## Helix Desktop

The full workspace, based on your AURA design, opened from the tray (double-click the tray icon),
the pet's menu ("Open desktop"), the chat window (🖥) or Settings. It is a prebuilt React app in
`desktop/dist`, so nothing needs installing to use it.

| Page | What is real |
|---|---|
| Home | Live companion (orb, or your Bolt / Nova avatar), talk button, quick actions that run real requests |
| Chat | The full agent: live tool steps with approval status, Stop, Regenerate, Copy, Speak, Export, history of past chats |
| Voice | Hands-free sessions: mic with voice-activity detection, local Whisper, spoken replies, mute |
| Vision | Capture your screen and ask about it (sent to your vision model only when you press Analyze) |
| Computer Control | Permission switches, live action timeline, Stop button, and the awareness / speaking-first controls with what Helix can currently see |
| Tasks | Reminders and routines (add, remove), this session's runs, and **saved long-horizon tasks** you can Continue, mark stopped or forget |
| Memory | Search, filter, edit, add, forget, export what Helix learned; learning and private-session switches |
| Files | Read-only browser for Desktop, Documents, Downloads, Pictures and Helix data, with previews, "Ask Helix about this" |
| Personality | 7 presets, 5 sliders and your own style notes, applied to every reply |
| System | Live CPU, memory, disk, reply time and the status of every service, including the provider chain and the voice-activity mode |
| Settings | Models, **providers and keys (add, reorder, test, custom endpoint)**, voice, avatar, interface size, name, startup, storage and log retention |
| Safety | Microphone / screen / files / computer permissions, strict mode, custom tools, a log of every consequential action |

Design decisions: approvals stay in a native system dialog (a page cannot approve its own actions);
turning a permission off blocks the tool in the main process, not just in the UI; the file browser
is read-only, limited to a few folders, hides secrets, and will not launch programs or scripts;
**private session** saves and learns nothing.

To change the desktop: edit `desktop/src`, then run `npm run desktop:build` (needs Node and internet
once, to fetch the build tools).

## Settings, avatars and desktop presence

Open **Settings** from the gear in the chat window, the pet's menu (Settings, or "All settings...")
or the tray icon. Everything you change is validated in the main process and applies live to every window.

| Tab | What you can do |
|---|---|
| General | Bot name, keep the chat window on top, start with Windows, create a **desktop shortcut** (with the bot icon), open the data folder |
| Avatar | Pick **Classic**, **Bolt** (neon-visor robot) or **Nova** (glowing AI core), preview all 9 expressions, pet toggles (speak, wander, mood label) |
| Voice & AI | Speaking voice, wake phrases, chat and vision model, local model on/off, which providers have a key set (never the keys), and the **Providers card** to add, test, reorder or remove them |
| Memory | See everything Helix learned, forget single items or everything (a backup is saved), switch auto-learning off |
| Safety & tools | **Strict mode** (ask before every action that changes something), your custom tools (revoke "always allow" or delete), and a log of recent actions |

The avatar can also be changed from the tray menu (Avatar), the pet's right-click menu, or the pet's
click menu ("Change avatar", which cycles through them). Bolt and Nova react to the same moods and
talking state as the classic face, so nothing else in the app had to change.

**Hardening in this version:** windows run with `sandbox: true`; every IPC call is checked to come from
Helix's own pages; the page can no longer rewrite `config.json` (only the three pet toggles and
validated settings patches); the unused code-execution and screenshot channels were removed from the
bridge; Helix never opens new windows or navigates away from its own pages.

## Self-correction and custom tools

**Error self-correction.** When a tool fails, the error goes back to the model with an
instruction to diagnose, fix and retry. Each tool gets 3 attempts per turn, then Helix is told
to stop and explain. A tool you decline is never retried.

**Custom tools.** If no existing tool fits, Helix can write a small Python tool with
`create_tool`. It is saved in `tools/`, registered in `tools/registry.json`, and appears as
`custom_<name>` immediately and in later sessions.

- You see the **full code** in an approval dialog before anything is saved (max 3000 characters).
- Running a custom tool asks first, unless you pick **Always allow this tool**. That trust is
  tied to the file's hash, so any edit resets it, and it is ignored in a turn that read web or screen content.
- Tools run as a separate Python process with a 30 s timeout, capped output, and no API keys in their environment.
- Rejected outright: `exec`/`eval`/`compile`, base64/marshal obfuscation, reading `.env`/`config.json`/API keys, editing the registry.
- Python is not sandboxed, so reading the code before approving is the real safeguard.
- Python is found via `HELIX_PYTHON`, then `~/.venv/Scripts/python.exe`, then `python` on PATH. Nothing is installed automatically.

## Agent Tools

| Tool | Purpose |
|------|---------|
| `execute_shell` | PowerShell and Windows commands |
| `launch_application` | Open installed apps |
| `open_url` | Open a URL in the default browser |
| `system_control` | Volume, media keys, minimize all, lock |
| `analyze_screen` | Screenshot plus vision description |
| `manage_file` | Read, write, list, delete files |
| `run_python` | Execute Python snippets |
| `hover_and_move` | Desktop pet movement |
| `show_content` | Present something on screen |
| `web_search` | Free live web search |
| `read_webpage` | Fetch page text |
| `set_reminder` / `list_reminders` | Scheduled reminders |
| `search_history` | Search past conversations |
| `remember_fact` | Save a fact when you explicitly ask (safety checks still apply) |
| `forget_fact` / `list_memories` | Forget something, or list what Helix remembers |
| `create_tool` / `delete_tool` | Write, save and register your own Python tool (`custom_<name>`), or remove one |
| `update_plan` | Record or revise the step list of a long-horizon task, so progress survives the turn |

## Measured performance on this PC

Real numbers from `node scripts/_perf_probe.js` and `node scripts/_llm_timing.js` on an
i5-13420H / 12 threads / 15.6 GB / Intel UHD, no CUDA:

| Operation | Measured | Note |
|---|---|---|
| Kokoro TTS (warm) | 2.3 s | |
| Web search | 1.1 s | network bound |
| Page read | 0.8 s | 3.4k chars extracted |
| **Whisper STT (speech)** | **4.9 s** | cold, model load included; 0.9-2.1 s warm (table below) |
| Whisper STT (silence) | ~0 s | gate short-circuits before any load |
| llama-server autostart | 13.4 s | spawns the server and loads the 7B GGUF |
| llama.cpp completion | 1.3 s - 23.1 s | highly variable, occasionally rambles |

Whisper, measured on identical Kokoro-generated speech. Four known phrases,
word-for-word scored against the expected transcript:

| Configuration | Steady-state time | Accuracy | Clips |
|---|---|---|---|
| base.en + Vulkan (current) | 0.9-2.1 s | 8/8, 8/9, 8/8, 9/9 | 4 |
| base.en + CPU | 1.4-2.2 s | 8/8, 8/9, 8/8, 9/9 | 4 |

**Where the speedup actually came from.** An earlier version of this file claimed
large-v3 took 47.1 s on CPU and that Vulkan was the decisive change. Both claims
were wrong, and re-measuring is what caught it:

- The 47.1 s / 15.5-18.0 s figures were **first-run numbers that included loading
  the model off disk**. Once the file is in the page cache, base.en transcribes in
  1.4-2.2 s on CPU. Most of the apparent cost was I/O, not compute.
- **Vulkan is a modest win, not the headline.** It moves base.en from ~1.4-2.2 s to
  ~0.9-2.1 s and produced *identical* accuracy. Swapping a 2.9 GB model for a
  141 MB one was the real improvement.

Because `ggml-large-v3.bin` has since been deleted, its steady-state numbers
**cannot be re-measured now**. Treat the old large-v3 comparison as unreliable
rather than as evidence that large-v3 is 10x slower to infer with. It is 10x
larger to load, which is a different and already-measured fact.

Re-run this measurement yourself with `node scripts/_fill_cpu_accuracy.js`.

The speech path is verified **audible**, not merely "it returned a path". Every
generated clip is checked for PCM peak amplitude: all four test clips peak at
**32768/32767 (full scale)**, so the avatar's replies are real sound, not silent
files.

One oddity worth knowing: those clips run **15.7-21.2 s** long for one-line
phrases, far longer than the spoken content. The speech bubble therefore stays up
for the full clip length. If that feels sluggish, the fix is trimming silence
from the WAV after synthesis, not in Whisper.

## Limitations (measured, not guessed)

- **Voice input is now fast** (~0.9-2.1 s warm, ~4.9 s cold) after switching to the
  Vulkan build and the `ggml-base.en` model. The cost is a smaller model: base.en is tuned
  for English and is less accurate than large-v3 on heavy accents or noisy rooms. Set
  `HELIX_WHISPER_MODEL` to a larger model if that bites.
- **The offline fallback is erratic.** Completions ranged 1.3 s to 23.1 s and the
  model sometimes rambled past its answer. Treat it as an emergency fallback, not
  a default. The avatar voice loop inherits this, since it uses the same agent.
- **Vision is rate limited.** Mistral's free tier returned 429 during testing, and
  the OpenRouter fallback cannot accept images at all (`visionCapable: false`), so
  screenshot analysis fails outright when Mistral is throttled.
- **The fixed 10 s recording window is gone.** Hands-free turns used to capture a fixed
  window and always take that long. `backend/vad.js` (Silero v5 via `onnxruntime-node`)
  now ends the turn when you stop talking, and the energy estimator is only a fallback
  when the model file is missing. The System page reports which estimator is in use.
  What is still unverified is the *quality* of the Silero model on noisy audio: it was
  measured on clean Kokoro speech plus silence, not on a real room.
- **No MCP support**, no provider OAuth, no plugin marketplace, no team agents.
  Those Grok-ecosystem features were not reproduced.
- Helix is a separate app. The original signed Grok Bot `app.asar` cannot be
  replaced because Electron integrity checking rejects it.

## Command Format

Helix understands natural language. It will respond in JSON:
```json
{
  "text": "Opening Notepad! 🚀",
  "mood": "excited_cmd",
  "command": "open:notepad"
}
```

Command types:
- `open:appName` - Open an application
- `open_url:URL` - Open a website
- `screenshot` - Take a screenshot
- `cmd:command` - Run a system command

## Wake Words

- "wake up Helix"
- "hi Helix"
- "hey Helix"
- "greeting Helix"

## Prerequisites

Required to launch: only Node.js and `node_modules/electron` (already installed).

Everything else is optional and degrades independently:

| Feature | Needs | If missing |
|---|---|---|
| Voice input | `whisper-cli.exe` + `ggml-base.en.bin` (`ggml-large-v3.bin` also works) | mic button disabled |
| Voice activity | `silero_vad_v5.onnx` in `~/.cache/helix/vad` | falls back to an energy threshold |
| Voice output | `koko.exe` + Kokoro ONNX voices | replies are text only |
| Offline fallback | `llama-server.exe` + a GGUF, or Ollama | falls back to cloud only |
| Vision | Mistral API key | screenshot analysis unavailable |
| Complex tasks | `interpreter.exe` | those tools report unavailable |

`node scripts/_prereq_audit.js` checks all of these and prints the exact resolved paths.

## External Tools

- Open Interpreter: `C:\Users\admin\.openinterpreter\packages\standalone\releases\0.0.55-x86_64-pc-windows-msvc\bin\interpreter.exe` (verified present, used by `commands.js`)
- CrewAI: `C:\Users\admin\crewai-projects\demo_crew` (configured in Settings, invoked via `run_crewai` tool)

## Verification

Four harnesses run the real app inside Electron rather than mocking it. Plus `npm test`,
which runs the 270 Node tests over the backend modules that need no window
(safety, agent loop, memory, tools, settings, providers, runs, speech, WAV, VAD,
listener, ambient awareness, initiative):

```
cd C:\Users\admin\Helix
npx electron scripts/_test_ipc.js            # 9/9  - probes every preload channel across the real IPC boundary
npx electron scripts/_test_pet.js            # 17/17 - only the avatar moves; hover and click open nothing
npx electron scripts/_test_pet_voice.js      # avatar voice loop: mic -> whisper -> agent -> speech bubble -> TTS
npx electron scripts/_test_free_features.js  # 11/11 - backend modules against real endpoints and binaries
```

`scripts/_test_pet_voice.js` feeds real Kokoro-generated speech through a stubbed
`getUserMedia`, so only the microphone hardware is faked; Whisper, the agent and
Kokoro are all production code.

Diagnostic scripts (safe to re-run any time):

```
node scripts/_prereq_audit.js     # every prerequisite path + each module's own self-report
node scripts/_perf_probe.js       # per-feature latency, incl. Kokoro -> Whisper round trip
node scripts/_model_compare.js    # whisper model/backend speed vs accuracy, scored per word
node scripts/_llm_timing.js       # real offline fallback path with autoStart
node scripts/_graph_verify.js     # confirms the knowledge graph covers the current files
node scripts/_external_check.js   # confirms advertised external bridges are installed
```

Whisper configuration can be overridden without editing code:

```
set HELIX_WHISPER_BACKEND=cpu     REM   force the CPU build instead of Vulkan
set HELIX_WHISPER_DIR=C:\path\to\whispercpp\vulkan   REM   where whisper-cli.exe lives
set HELIX_WHISPER_MODEL=C:\path\to\ggml-large-v3.bin   REM   use a different model
set HELIX_VAD_MODEL=C:\path\to\silero_vad_v5.onnx    REM   use a different VAD model
set HELIX_VAD_DIR=C:\path\to\vad                     REM   where the VAD model is looked for
```

`backend/paths.js` is the single owner of every one of these locations, so no other
module has to be edited to relocate a binary or model. `node scripts/_prereq_audit.js` prints
the resolved path for each one and says whether it was found.

`node scripts/_model_compare.js` re-runs the model/backend comparison table above.

Refresh the code knowledge graph after changing code:

```
graphify update .
```

## New in this version

- **Light theme.** Settings → Theme: Dark, Light, or Match Windows (it follows Windows live). Applies to the
  Desktop, the chat window and the settings window. The Desktop's light theme is generated from its dark CSS
  (`npm run light` in `desktop/`), so the two cannot drift apart.
- **Camera.** Desktop → Vision → Camera. Off by default; Safety → Camera turns it on. It opens only when you press
  Start, shows a red "Camera on" light while running, switches off when you leave the page, and sends one picture
  for description only when you press Analyze. The agent has no camera tool.
- **Welcome tour.** The first time the Desktop opens: your name, avatar and theme, voice and personality, and the
  permissions (camera off). Run it again from Settings → Welcome tour.
- **Approvals inside the Desktop (optional).** Safety → "Show approvals inside this window". Off by default,
  because the system dialog is stronger: nothing in a page can click it. When on, requests that came from the
  Desktop appear there with Deny as the default, Esc to deny, and a 2-minute timeout that denies.
- **Mood preview.** The mood chips in Settings make the small desktop bot show that mood.
- **Browser permissions follow the switches.** Microphone and camera are now refused in the main process when
  switched off, and everything else a page could ask for is refused.
- **Fixes:** the vision check that crashed every time, questions about the screen now get a real answer from the
  vision model, and one broken Desktop page no longer blanks the whole window.
