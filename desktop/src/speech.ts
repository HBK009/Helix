// Speech output for the desktop, in one place.
// Streaming a reply sentence by sentence means clips have to play in order and be
// cut off instantly when the user interrupts, so the queue, the choice between the
// system voice and the local Kokoro voice, and "stop everything" all live here
// rather than inside the page components.
//
// Two voices, chosen by the network. Online, the system voice answers immediately:
// it needs no model and no synthesis step, so the first sound arrives in
// milliseconds. Offline, Kokoro is the voice, because there is no system voice to
// depend on and the local model is the whole point of being offline.

const fileUrl = (p: string) => 'file:///' + p.replace(/\\/g, '/')
const MAX_CLIP = 400
// Quick, but still reads as speech rather than a chipmunk.
const SYSTEM_RATE = 1.08

/**
 * True when this machine has a system voice to speak with. The API alone is not
 * enough: a machine with none installed would go silent, so it stands down and
 * Kokoro answers instead.
 */
const fastVoice = () => {
  try {
    if (typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance !== 'function') return false
    const voices = typeof speechSynthesis.getVoices === 'function' ? speechSynthesis.getVoices() : []
    return !voices || voices.length > 0
  } catch { return false }
}

/** True unless the network is known to be down. */
const networkUp = () => {
  try { return navigator.onLine !== false } catch { return true }
}

// ── The mouth ─────────────────────────────────────────────
// The avatar's mouth follows the voice, not a guessed rhythm. The local voice hands
// back a small loudness curve with each clip (50 steps a second, measured in
// backend/wav.js), and it is read against the clip's own playback position, so the
// mouth opens on the syllables and closes in the gaps. A system voice has no clip to
// measure, so the body keeps its own (small) speaking motion instead.
interface VoiceMouth { rate: number; values: Float32Array }

/** Where the mouth's opening comes from while something is sounding. */
interface MouthSource { level(): number }

let mouth: MouthSource | null = null
let mouthOwner: unknown = null

/** A clip's own loudness curve, read against its playback position. */
function clipMouth(curve: VoiceMouth, position: () => number): MouthSource {
  return {
    level(): number {
      const t = position()
      if (!(t >= 0)) return 0
      const x = t * curve.rate
      const i = Math.floor(x)
      if (i < 0 || i >= curve.values.length) return 0
      const next = Math.min(curve.values.length - 1, i + 1)
      const value = curve.values[i] + (curve.values[next] - curve.values[i]) * (x - i)
      // Shaped so the mouth actually closes in the gaps between words instead of
      // hovering half open for the whole sentence.
      return Math.pow(Math.max(0, Math.min(1, value)), 1.15)
    }
  }
}

/**
 * The system voice has no clip to measure, but it does report where each word starts.
 * Those boundaries are enough to move the jaw on the syllables instead of running one
 * even rhythm over every sentence, which is what made that voice look out of sync.
 */
interface BoundaryMouth extends MouthSource { pulse(weight: number): void }

function boundaryMouth(): BoundaryMouth {
  let at = 0
  let strength = 0
  return {
    pulse(weight: number) {
      at = performance.now()
      strength = Math.max(0.2, Math.min(1, weight))
    },
    level(): number {
      if (!at) return 0
      const age = (performance.now() - at) / 1000
      if (age < 0 || age > 0.42) return 0
      // Open on the syllable, then close before the next word begins.
      return Math.max(0, Math.min(1, strength * Math.exp(-age * 7.5) * (0.74 + 0.26 * Math.sin(age * 32))))
    }
  }
}

/**
 * How loud the voice is right now, for the body on screen. `measured()` is false when
 * there is no real clip or word timing behind the sound, so the avatar can fall back
 * to its own speaking animation.
 */
export const voiceMeter = {
  measured: () => !!mouth,
  level(): number { return mouth ? mouth.level() : 0 }
}

export interface SpeakerOptions {
  voice: () => string
  onSpeaking: (busy: boolean) => void
}

export function createSpeaker(opts: SpeakerOptions) {
  let queue: string[] = []
  let playing = false
  let audio: HTMLAudioElement | null = null
  let token = 0
  let talking = false
  // Which voice last spoke, for the interface the spec asks for: a reply that went
  // through the system voice has no measured curve, so nothing but the busy flag
  // behind it.
  let lastVoice: 'system' | 'clip' | null = null
  let idleWaiters: Array<() => void> = []

  const settle = () => { const waiting = idleWaiters; idleWaiters = []; for (const done of waiting) done() }

  // The indicator is the sound, not the request for it: it goes on when audio starts
  // and off when the whole reply has finished. That is what keeps the avatar's mouth
  // still while a clip is still being synthesised.
  const setTalking = (next: boolean) => {
    if (talking === next) return
    talking = next
    opts.onSpeaking(next)
  }

  /**
   * The system voice: one utterance, or nothing at all. Resolves when it stops
   * speaking, however it ends.
   */
  const speakSystem = (text: string, mine: number) => new Promise<void>((resolve) => {
    if (!fastVoice()) return resolve()
    let settled = false
    const done = () => { if (settled) return; settled = true; resolve() }
    try {
      const u = new SpeechSynthesisUtterance(text.slice(0, MAX_CLIP))
      u.rate = SYSTEM_RATE
      // Word timings move the jaw. Until the first one arrives the meter stays empty,
      // so an engine that never reports them keeps the body's own speaking motion
      // instead of a mouth frozen shut.
      const boundary = boundaryMouth()
      const release = () => { if (mouthOwner === u) { mouth = null; mouthOwner = null } }
      u.onboundary = (event: SpeechSynthesisEvent) => {
        if (mine !== token) return
        if (mouthOwner !== u) { mouth = boundary; mouthOwner = u }
        const length = typeof event.charLength === 'number' ? event.charLength : 4
        boundary.pulse(0.45 + Math.min(0.55, length / 14))
      }
      u.onstart = () => { if (mine === token) setTalking(true) }
      u.onend = () => { release(); done() }
      u.onerror = () => { release(); done() }
      speechSynthesis.speak(u)
      lastVoice = 'system'
    } catch { done() }
  })

  async function playOne(text: string, mine: number) {
    const piece = text.slice(0, MAX_CLIP)

    // Online the system voice starts at once, with no synth step in the way.
    if (networkUp() && fastVoice()) {
      await speakSystem(piece, mine)
      return
    }

    try {
      const tts = await window.helix.synthesizeKokoro(piece, opts.voice())
      if (mine !== token) return
      if (tts?.success && tts.filePath) {
        const clip = new Audio(fileUrl(tts.filePath))
        lastVoice = 'clip'
        audio = clip
        // The curve travels with the clip; the clip's own clock starts at zero. A clip
        // without one clears the last curve, so the body falls back to its own motion.
        mouth = tts.mouth && tts.mouth.values?.length ? clipMouth(tts.mouth, () => clip.currentTime) : null
        mouthOwner = clip
        await new Promise<void>((resolve) => {
          clip.onplaying = () => { if (mine === token) setTalking(true) }
          clip.onended = () => resolve()
          clip.onerror = () => resolve()
          clip.play().catch(() => resolve())
        })
        audio = null
        if (mouthOwner === clip) { mouth = null; mouthOwner = null }
        return
      }
    } catch { /* no local voice: fall through to the system one */ }
    if (mine !== token) return
    await speakSystem(piece, mine)
  }

  async function pump() {
    if (playing) return
    playing = true
    mouth = null
    mouthOwner = null
    const mine = token
    while (queue.length && mine === token) {
      await playOne(queue.shift() as string, mine)
    }
    playing = false
    if (mine === token) { setTalking(false); settle() }
  }

  const speaker = {
    /** Queue one piece of speech; it starts as soon as the current one ends. */
    say(text: string) {
      const clean = String(text || '').trim()
      if (!clean) return
      queue.push(clean)
      void pump()
    },
    /** Drop the queue and cut the current clip immediately. */
    stop() {
      token++
      queue = []
      playing = false
      mouth = null
      mouthOwner = null
      try { audio?.pause() } catch { /* nothing playing */ }
      audio = null
      try { speechSynthesis.cancel() } catch { /* no system voice */ }
      setTalking(false)
      settle()
    },
    /** Resolves when nothing is speaking any more. */
    whenIdle() {
      return playing || queue.length ? new Promise<void>((resolve) => idleWaiters.push(resolve)) : Promise.resolve()
    },
    /** True while a clip plays or one is waiting. */
    get busy() { return playing || queue.length > 0 },
    /** True only while the voice is actually sounding. */
    get talking() { return talking },
    /** True when the system voice spoke, so there is no measured mouth curve behind it. */
    get isFastFallback() { return lastVoice === 'system' }
  }
  return speaker
}

export type Speaker = ReturnType<typeof createSpeaker>


