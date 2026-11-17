# Helix — structure

One page on what lives where, so the next change lands in the right file instead of
the nearest one. Written after the architecture pass that unified the LLM clients,
extracted the tool layer, added the live voice pipeline, the task store and the
provider registry.

## The layers

```
main.js                     Electron main process: windows, tray, approvals, IPC.
  backend/settings.js       what the user may change, its default and its validator
  backend/secrets.js        the only module that knows a key's name
  backend/ipcguard.js       which pages may call IPC at all
  backend/paths.js          every path outside this repo, with env overrides

engine (no Electron, no UI)
  backend/agent.js          the turn loop: message chain, tool dispatch, budget, pausing
  backend/tools.js          the tool catalogue and the code that runs each tool
  backend/providers.js      the only module that talks to a model
  backend/guard.js          what may run, and what needs asking first
  backend/awareness.js      ambient perception: the active window, in memory only
  backend/proactive.js      initiative: whether Helix may speak first, and what it may say
  backend/learner.js        what Helix remembers about the user
  backend/memory.js         the fact store
  backend/runs.js           long-horizon tasks, on disk, resumable
  backend/sessions.js       conversation history
  backend/routines.js       reminders and their scheduler
  backend/listener.js       one open microphone -> finished turns
  backend/vad.js            voice activity: Silero model, energy fallback, segmenting
  backend/whisperstt.js     local speech to text
  backend/kokoro.js         local speech synthesis
  backend/speech.js         what gets spoken, cut into sentences
  backend/wav.js            the one 16-bit mono WAV parser
  backend/vision.js         screenshot -> description
  backend/customtools.js    Python tools Helix writes for itself
  backend/localllm.js       offline runtime (llama.cpp / Ollama)
  backend/commands.js       apps, shell, media keys
  backend/websearch.js      key-less web search and page reading
  backend/movement.js       moving the avatar window
  backend/persona.js        style presets, and the persona of the humanoid form
  backend/avatars.js        the bodies Helix can wear: 3D models and 2D art
  backend/motions.js        animation clips the humanoid can play (Mixamo FBX, glTF)
  backend/desktop.js        system numbers, file browser, retention

interface
  preload.js                window.helix: the whole IPC surface
  public/                   quick chat window, pet bubble, quick settings (vanilla JS)
  desktop/src/state.tsx     the desktop's single store: settings, chat, voice, tasks
  desktop/src/speech.ts     speech output queue: order, interruption, fallback voice
  desktop/src/voice.ts      microphone capture only
  desktop/src/pages*.tsx    the desktop's pages
  desktop/src/body.ts       the body on screen: VRM loading, framing, gaze, blinking,
                            gestures, clips and the mouth. Framework-free, so the
                            desktop window and the desktop companion share one renderer
  desktop/src/humanoid.tsx  the desktop's React wrapper around that body
  desktop/src/pet-form.ts   the companion's side of it, built into public/humanoid.js
  desktop/src/motion.ts     retargets an imported clip onto the VRM's own bones
  desktop/src/gestures.ts   keyframed gestures (wave, bow, curtsey) layered over the body
  desktop/src/bridge.ts     typed view of window.helix
```

## Who owns what

| State / policy | Owner |
| --- | --- |
| Which model answers, in what order, with what retries | `backend/providers.js` |
| Which key belongs to which provider | `backend/secrets.js` (`PROVIDER_KEYS`) |
| What a setting is called, its default and its rule | `backend/settings.js` (`DEFAULTS`, `RULES`) |
| What a tool is and what it does | `backend/tools.js` |
| Where a turn starts and ends (speaking) | `backend/vad.js` |
| How a turn becomes text | `backend/listener.js` + `backend/whisperstt.js` |
| What is said out loud, and when | `backend/speech.js` (text) + `desktop/src/speech.ts` (playback) |
| Whether a task survives the turn | `backend/runs.js` |
| Whether an action needs approval | `backend/guard.js` |
| What the user is doing right now | `backend/awareness.js` |
| Whether Helix may speak first, and what it may say | `backend/proactive.js` |
| Where a binary or model lives | `backend/paths.js` |
| Which character Helix wears, and the persona of that form | `backend/avatars.js` (the files) + `humanoid.*` settings (which one, its manner, and whether it is on the desktop) |
| How big the companion is, and where its body sits in its window | `backend/petdrag.js` (`FORMS`: the pet face and the humanoid body) |
| Which animation clips exist, and how a file becomes motion on this body | `backend/motions.js` (the files) + `desktop/src/motion.ts` (the retarget) |
| Which page may call IPC | `backend/ipcguard.js` |
| The desktop's own state | `desktop/src/state.tsx` |

There is exactly one owner per row. If a change needs a second one, the change is
probably in the wrong layer.

## How a request flows

```
window -> chat-agent (main.js) -> agent.runAgent
                                   |-- provider.chat()  (failover, retry, stream)
                                   |-- guard.run -> tools.executeTool
                                   |-- runs.* (save, pause, resume)
                                   \-- progress events -> the window
                                        (tool_start, delta, speech, plan, paused)
```

Voice is the same path with a different front door:

```
microphone -> voice.ts (16 kHz frames) -> voice-live-push (main.js)
   -> listener -> vad (turn boundaries) -> whisperstt (text)
   -> agent.runAgent (streaming) -> speech events
   -> desktop speech queue -> kokoro -> the speaker
```

Talking over the reply sends `speech_start` with `bargeIn: true`; the main process
cancels the run and the queue drops the clip, so a conversation is interruptible
rather than turn-taking.

## Speaking first (ambient awareness and initiative)

A third front door, this one opened by Helix rather than the user:

```
Windows active window -> awareness.js  (one long-lived PowerShell sensor,
                                        user32 P/Invoke, ~2 s ticks, free)
    redact() -> in-memory ring buffer of focus episodes  ──┬──> promptBlock() -> agent.js
                                                           │      (every turn, wrapped as data)
                                                           └──> get_context tool
       ↓ reads the same ring buffer
   proactive.js  policy IN CODE: quiet hours, minimum gap, hourly budget,
                 away / call / film / mid-turn suppression, settle time
       ↓ only once the policy allows it
   providers.complete()   <- ONE completion, no tools, no approvals
       ↓
   acceptLine()           <- the model is never trusted with the wording
       ↓
   hub.initiate()  -> every window sees it; the desktop speaks it once
```

`awareness.js` decides nothing and says nothing. `proactive.js` talks and can never
act: it is handed no tools, so the worst a bad line can do is be wrong out loud. When
the user answers, that is an ordinary turn with the ordinary guard in front of it.

## Rules that keep it that way

- **New provider**: add one row to `CATALOG` in `backend/providers.js` and one to
  `PROVIDER_KEYS` in `backend/secrets.js`. Nothing else names a provider.
- **New setting**: `DEFAULTS` + a `RULES` entry in `backend/settings.js`. The desktop
  sees it through `settingsGet()`; an unvalidated setting does not exist.
- **New tool**: one entry in `TOOLS` plus one `case` in `executeTool` (`backend/tools.js`).
  Anything from outside this PC goes through `wrapUntrusted`.
- **New IPC channel**: `safeHandle` in `main.js` and a method in `preload.js`; the
  desktop needs it in `bridge.ts` too. `npm test` checks all three line up.
- **New window or HTML page**: add it to `isTrustedUrl` in `backend/ipcguard.js`, or
  its IPC calls are refused.
- **New perception**: `awareness.js` may only observe. It must never require `proactive`
  or `agent`, and `proactive.js` must never require `tools.js`. That direction is what
  keeps "watches and talks" from becoming "watches and acts".
- **New spoken-first line**: it goes through `proactive.acceptLine`, never straight to
  `hub`. Quiet hours, the gap and the budget live in the policy, not in the caller.
- **New path outside the repo**: `backend/paths.js`, never inline.
- Thin files: `ipcguard.js`, `persona.js`, `speech.js`, `wav.js` and `paths.js` exist
  because one concern needed one owner, not because modules are good.

## Verification

`npm test` (303 tests: safety, agent loop, memory, tools, settings, desktop seams,
providers, runs, speech, WAV, VAD, listener, awareness, initiative, avatars, motions,
forms) plus the Electron harnesses:
`npx electron _test_ipc.js` for the IPC surface and `node _test_free_features.js` for
the offline feature set. `npm run verify` runs the harness.

## Shared conversation (added in the review)

`backend/hub.js` holds the one conversation that every window shares: the chat window, the
desktop and the pet. Windows do not keep their own copy of the chat. They ask (`chat-agent`), and
they render what the hub says: `chat-event` carries messages and the running flag, `agent-progress`
carries live steps, streamed text and spoken sentences, each tagged with the `origin` window.
Only the origin window speaks a reply. One turn runs at a time; `agent-stop` stops it from any window.
`chat-state` gives a window the current snapshot when it opens; `chat-new` and `chat-load` change
the shared conversation for everyone.

The pet drag is the main process following the cursor (`backend/petdrag.js`), not pointer deltas.

## The companion's two forms (added with the humanoid desktop)

Helix can put its own body on the desktop instead of the small pet face, and talk from
there. It is one setting and one renderer, not a second avatar system:

```
show_form tool (humanoid | pet)
  -> change_settings path: humanoid.onDesktop
  -> main.js applySideEffects -> applyCompanionForm
       - backend/petdrag.js FORMS says how big the body is and where it sits
       - movement.resize (the one place a window's size may change) + place
       - pet-form-box tells the page how much of its window the body may use
  -> settings-changed -> public/pet.js applyForm
       - adds public/humanoid.js on demand (built by desktop/vite.pet.config.ts)
       - desktop/src/body.ts draws the body in the same stage the face used
```

Everything else in the companion is untouched by the switch: the same window, the same
click menu, the same microphone, the same shared conversation. Speech reaches the body
as the clip's loudness curve (the mouth) and as `express_gesture` tool events (the
gestures), so a reply is spoken and acted by the character while the chat carries on.
A form that is turned off, or whose avatar was removed, falls back to the pet face
(`companionMode()`), and its window shrinks back with it.

The same switch is in the companion's own right-click menu (`petContextMenu`), so an
instruction is not the only way to ask for the body: the item writes
`humanoid.onDesktop` through `saveAndApply`, exactly as the tool and Settings do, and
is ticked from `companionMode()` rather than from the raw setting.
