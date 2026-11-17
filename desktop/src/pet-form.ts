// Helix - the humanoid form in the desktop companion window
//
// The companion window can show Helix's body instead of the small pet face. This file
// is the page-side controller: it mounts the shared renderer from body.ts into the
// companion's stage, feeds it the current mood, the gestures the model asks for and
// the loudness of the reply being spoken, and reports back what it is doing.
//
// It is built on its own (see desktop/vite.pet.config.ts) into public/humanoid.js as a
// plain script, because public/pet.html is not a bundled page. The page talks to it
// through window.HelixForm; nothing here knows about React or the desktop window.
import { createBody, type BodyHandle, type BodyState } from './body'
// Types only: the bridge declares window.helix, which this page reads like any other.
import type { Helix } from './bridge'

/** The one call the body needs from the bridge. */
type ReadAvatar = Helix['avatarsRead']


/** A reply clip's loudness curve, and where the clip is now (seconds). */
interface VoiceCurve { rate: number; values: ArrayLike<number> }

interface FormApi {
  /** Show the body in `host`. Replaces any body already there. */
  mount(host: HTMLElement, id: string): void
  unmount(): void
  setState(state: BodyState): void
  /** Play a keyframed gesture. False for a name the body does not know. */
  gesture(name: string): boolean
  /** Let the mouth follow the clip that is playing. */
  voice(curve: VoiceCurve | null, position: () => number): void
  clearVoice(): void
}

declare global {
  interface Window {
    HelixForm?: FormApi
  }
}

let body: BodyHandle | null = null
let speaking: { curve: VoiceCurve; at: () => number } | null = null

// The mouth follows the voice, not a guessed rhythm: the clip arrives with a small
// loudness curve (50 steps a second, measured in backend/wav.js) and is read against
// the clip's own playback position, so it opens on the syllables and closes in the
// gaps. The shaping matches speech.ts, so the same voice moves both windows alike.
const meter = {
  measured: () => !!speaking,
  level(): number {
    if (!speaking) return 0
    const t = speaking.at()
    if (!(t >= 0)) return 0
    const x = t * speaking.curve.rate
    const i = Math.floor(x)
    if (i < 0 || i >= speaking.curve.values.length) return 0
    const next = Math.min(speaking.curve.values.length - 1, i + 1)
    const value = speaking.curve.values[i] + (speaking.curve.values[next] - speaking.curve.values[i]) * (x - i)
    return Math.pow(Math.max(0, Math.min(1, value)), 1.15)
  }
}

const calm = () => document.documentElement.classList.contains('reduce-motion')

function report(status: 'loading' | 'ready' | 'error', message?: string) {
  window.dispatchEvent(new CustomEvent('helix-form-status', { detail: { status, message: message || '' } }))
}

const api: FormApi = {
  mount(host, id) {
    api.unmount()
    const read: ReadAvatar | undefined = window.helix && window.helix.avatarsRead
    if (typeof read !== 'function') { report('error', 'The avatar library is not available.'); return }
    body = createBody({
      host,
      id,
      framing: 'full',
      readAvatar: (avatarId) => read(avatarId),
      mouth: meter,
      calm,
      onStatus: (s) => report(s.status, s.message)
    })
    body.setState('idle')
  },
  unmount() {
    body?.dispose()
    body = null
    speaking = null
  },
  setState(state) { body?.setState(state) },
  gesture(name) { return body ? body.playGesture(name) : false },
  voice(curve, position) {
    speaking = curve && curve.values.length ? { curve, at: position } : null
  },
  clearVoice() { speaking = null }
}

window.HelixForm = api
