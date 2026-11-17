# Helix code review

Scope: the project after the other agents' refactor (skills, providers, runs, live voice).
Result: the bot answered nothing, the avatar could not be dragged, and the tests were red.
All three are fixed. 167 tests now pass with plain `npm test` (about 7 seconds), and the
tests no longer touch your real `data/` folder.

## Critical

**1. Every message failed with "I could not reach a model: skillToolDefs is not defined"**
`backend/agent.js` declared `const skillToolDefs` inside the tool-call loop but used it
above the loop, when building the model request. That is a ReferenceError on every turn.
A second flaw hid it: the surrounding `catch` reported any exception as a model or network
problem, so a programming bug looked like a bad connection.
Fixed: the tool list is built once per step with `skills.toolDefs()`, outside the `try`, so
real bugs now surface as bugs. Regression tests: `tests/skills.test.js`, `tests/chatwindow.test.js`.

**2. Skills were unsafe and could not actually run**
- Listing skills (`toolDefs`) `require()`d every file in `skills/` on every request: arbitrary
  code ran inside the main process, with your API keys in its environment, once per message.
- Skill names were not validated (`custom_skill_../x`).
- The guard had no branch for skills, so they were denied and never worked.
Fixed in `backend/skills.js` (rewritten) and `backend/skillrunner.js` (new): listing only reads
text; a `.js` skill runs in its own process with no keys, a timeout and an output cap; names are
validated everywhere; the guard asks first, shows the start of the code, and "Always allow" is
tied to the file's hash, so editing a skill asks again. Text skills are instructions only.
Node is not a sandbox, so reading the code before allowing is still the real safeguard.

## High

**3. The draggable avatar never worked**
`pet.js` called `bridge('petMoveBy')`, but `preload.js` never exposed it, so the call silently
did nothing. Behind that: `setPointerCapture` was given the wrong id, deltas were measured inside
a window that moves (which makes it jitter), a drag also counted as a click, the window could be
dragged off-screen, and the wander animation kept fighting the drag.
Fixed: the main process follows the cursor's screen position (`backend/petdrag.js`), the page only
says "drag started / ended", there is a 5 px threshold, no click after a drag, pointer capture,
clamping to the display (it overhangs only by its transparent padding), wander is cancelled, and
the last position is remembered (`data/pet-position.json`, ignored if that monitor is gone).

**4. Retries could end the process**
`providers.js` waited between retries with an unref'd timer. When nothing else keeps the event
loop alive (headless runs, tests) Node exits mid-retry: "Promise resolution is still pending".
That is why ten provider tests failed or were cancelled. Fixed; `HELIX_RETRY_DELAY_MS` shortens it.

**5. Two windows, two conversations**
The chat window and the desktop each kept their own copy of the chat, so a message in one was
invisible in the other and Stop only worked where the run started. Fixed with one shared
conversation in the main process (`backend/hub.js`): messages, live steps, the streaming reply and
Stop are the same everywhere; one turn at a time; reminders and quick commands land in it too.

**6. Secrets in the upload**
`.env` (three API keys) and `config.json` were inside the zip. Rotate the keys, and do not zip
`.env`. `.gitignore` already excludes it; it is only a matter of how the project is shared.

## Medium

- `skill-run`, `skill-save-js`, `skill-save-text` were IPC channels with no bridge and no approval.
  Removed; skills reach the model only through the guarded tool path.
- The chat window showed error replies as ordinary messages and ignored streaming and speech
  events. It now shows errors as errors, streams text live, and speaks sentence by sentence.
- Only the window that asked speaks a reply (before, two open windows would both read it aloud).
- The chat window's Whisper capture recorded a fixed 12 seconds with no end-of-speech detection.
  It now uses the same voice-activity pipeline as live voice.
- Leftover debug files, not touched and not shipped, worth deleting: `backend/_inspect_dispatch.js`,
  `_inspect_skills.js`, `_trace_runner.js`, `backend/_trace_tmp/`, `backend/backend/`,
  `tmp_tools_traced.js`, and the `_bench_*`, `_drive_ui.ps1` scripts in the project root.
  The `_inspect_*` and `_trace_*` ones write probe files into `skills/`.
- `runViaInterpreter` (in `commands.js`) still exists with approvals and sandbox switched off. Nothing
  can reach it now. Delete it.

## Notes

- Skipped tests (2) are the OCR tests that need a Tesseract install.
- Not verified here: the real Electron windows and Windows itself. Pages were loaded in a real
  browser against the real conversation hub, with a fake microphone.
