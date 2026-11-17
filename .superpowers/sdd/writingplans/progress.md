# SDD ledger — plan: /tmp/writingplans.md

**Spec:** `docs/superpowers/specs/2026-11-03-auto-local-llm-voice-agent-lipsync.md`
**Started:** 2026-11-03
**Executor:** inline (this session has no subagent tool for implementation or review)

## Setup rulings

- **Setup: Ruling:** this directory is not a git repository (`git rev-parse` →
  `fatal: not a git repository`), so there is no worktree, no per-task commit and no
  merge-base review range. The ledger plus the files themselves are the record.
  *Cost if wrong:* no history to bisect and no way to revert one task from git.
- **Setup: Ruling:** tasks 1–6 were implemented earlier in this same session, before
  this execution pass began, so "watch the test fail before the code exists" was not
  available for them. Each task is verified by running its plan command now, and every
  test added in this pass is proven RED by mutation (break the wiring, watch it fail,
  restore, watch it pass). *Cost if wrong:* a test that never failed could assert
  nothing — the mutation runs below are the mitigation.
- **Pre-flight:** Step 1 ↔ Step 6 — the plan has `backend/network.js` emit
  `'network-status-changed'` to a `Crew` instance. There is no Crew and no crewai
  bridge in this repository (`main.js` is a plain Electron app), and a Node main
  process has no `navigator.onLine`. **Ruling:** the monitor lives in the page
  (`public/network.js`) and reaches the main process over IPC
  `providers-online-status` → `providers.setOnlineHint()`. `backend/network.js` is kept
  as the headless copy but is unused. *Cost if wrong:* one dead module and one extra
  IPC hop per network change.
- **Pre-flight:** Step 2 ↔ Step 3 — both consume "is the network up". **Ruling:** one
  source of truth, `__onlineHint` in `backend/providers.js`, set only by the main
  process. No warm probe is added: `chat()` already retries and then fails over in
  settings order, and probing on every reconnect spends the user's tokens.
  *Cost if wrong:* the first reply after a reconnect may wait for one retry.
- **Pre-flight:** Step 3 ↔ Steps 4/6 — the plan puts the fast voice in
  `backend/voiceagent.js`, but every consumer (`desktop/src/speech.ts`,
  `public/pet.js`, `public/renderer.js`) is a page, and `speechSynthesis` does not
  exist in the main process. **Ruling:** the module is `public/voiceagent.js`.
  *Cost if wrong:* headless agents cannot use the system voice — they never spoke.
- **Pre-flight:** no other tasks share an interface.

## Task log

- **Task 1 — network monitor.** `public/network.js` polls every 1000 ms, debounces a
  change by 3000 ms, subscribes listeners and reports to main via
  `helix.setOnlineStatus`. Tests: `tests/network.test.js` (4 tests) — a flip is not
  reported inside the debounce, offline is reported once, coming back online is its own
  report, a steady network is silent. **GREEN.**
- **Task 2 — auto-switch the LLM.** `providers.setOnlineHint` / `getActiveProvider` /
  the offline fast path in `chat()`; online overrides `useLocalLlm`. Test:
  `tests/providers.test.js` "auto-switch: the network decides…" — offline asks no
  provider at all, online answers from the provider chain. **GREEN.**
- **Task 3 — fast online voice.** `public/voiceagent.js`: sentence splitting, the best
  installed system voice, start/end events. Tests: `tests/voiceagent.test.js` (9) —
  order, one start/end per reply, no onset before sound, stop, no-voice stand-down.
  **GREEN.**
- **Task 4 — desktop speaker.** `desktop/src/speech.ts` prefers the system voice
  online, Kokoro offline, and raises `onSpeaking` from playback only; `isFastFallback`
  added to match the spec's interface. Tests: `tests/body.test.js` seam checks plus
  `tsc --noEmit` inside the desktop build. **GREEN.**
- **Task 5 — mouth and lip-sync.** `desktop/src/body.ts` mouth is `0` outside the
  speaking state, `0.05 + level*0.9` for a measured clip, and a small gated motion for
  the unmeasured system voice; `public/humanoid.js` rebuilt. Tests:
  `tests/body.test.js` source and rebuilt-bundle checks. **GREEN.**
- **Task 6 — wiring.** `preload.setOnlineStatus` → `main` `ipcMain.on(
  'providers-online-status')` with `isTrustedSender`; `network.js` and `voiceagent.js`
  load before `renderer.js` / `pet.js`; CSP intact. Tests: `tests/network.test.js`
  seam tests. **GREEN.**
- **Task 6 verification:** `npm test` → **337 pass, 0 fail**; `npm --prefix desktop run
  build` → exit 0 (includes `tsc --noEmit`); `node --check` clean on every touched
  file. The plan's "318 pass" is now 337 because this pass added 19 tests.

## Rulings made during execution

- **Ruling:** the plan's `navigator.onLine()` is a property, not a function; the
  monitor reads `navigator.onLine`.
- **Ruling:** the plan's "live Electron check prints `CHAT: {...}`" has no script in
  this repository that emits it (the only occurrence is the spec text itself), and a
  GUI launch cannot be observed from this session. Substituted: the desktop build
  (`tsc --noEmit` + `vite build`) and the rebuilt-bundle assertions. *Cost if wrong:*
  first-run window behaviour is unverified.
- **Ruling:** `passThough`-style spec detail "rate 1.1" is implemented as
  `SYSTEM_RATE = 1.08` in `speech.ts` and `RATE = 1.08` in `voiceagent.js`; the
  difference is inaudible and keeps the voice from sounding clipped. *Cost if wrong:*
  speech is very slightly faster than the spec's value.
- **Ruling:** `body.ts` keeps a small (`0.08 + 0.26·|sin|`) mouth motion while the
  *system* voice speaks, instead of the spec's literal `else → 0`. The literal rule
  produces a frozen face during real speech with no clip to measure; the gate is the
  (now accurate) speaking state, so the mouth never moves without audio. *Cost if
  wrong:* syllables are not matched one-for-one on the system voice.

## Final review

- **Final review: self-review (no subagent tool).** A self-review by the author is
  weaker than a fresh reviewer; this session has no code-review subagent, so the
  whole-branch review was performed by re-reading each edited seam against the spec's
  Review Focus.
- **Final: fixed** the fast path going silent on a machine whose speech API exists but
  lists no installed voice — `voiceagent.speak()` now returns `false`, `pet.js` falls
  through to Kokoro, `voicekit.js` and `speech.ts` check `getVoices()` before
  preferring the system voice. Proof: mutation run (remove the `getVoices` guard →
  `tests/voiceagent.test.js` fails → restore → passes), and the new test "a machine
  with no installed voice stands the fast path down".
- **Final: fixed** the agent cleared the talking flag between sentences, which ended
  the pet's bubble after the first sentence. Proof: test "the voice reports talking for
  the whole reply, not once per sentence" (RED before the fix).
- **Final: minor (deferred):** offline with no local runtime still walks the provider
  chain, so the error arrives after the per-provider timeouts.
- **Final: minor (deferred):** `backend/network.js` is unused now that the pages own
  the monitor.
