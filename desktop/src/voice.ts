// Microphone capture for the desktop.
// The microphone stays open and audio is forwarded in small 16 kHz frames; the
// main process decides where each turn begins and ends with a real voice-activity
// model and does the transcribing (see backend/vad.js and backend/listener.js).
// This module only captures and resamples, so voice handling has a single owner.

export interface MicStream {
  stop: () => void
  setMuted: (muted: boolean) => void
  get muted(): boolean
}

const FRAME_MS = 128   // how much audio each live frame carries to the main process

export function downsampleTo16k(input: Float32Array, inputRate: number): Float32Array {
  if (!inputRate || inputRate === 16000) return input
  const ratio = inputRate / 16000
  const length = Math.round(input.length / ratio)
  const out = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const pos = i * ratio
    const idx = Math.floor(pos)
    const w = pos - idx
    out[i] = (input[idx] || 0) * (1 - w) + (input[idx + 1] || 0) * w
  }
  return out
}

export async function streamMicrophone(opts: {
  onFrame: (frames: Float32Array) => void
  onLevel?: (level: number) => void
  signal?: AbortSignal
}): Promise<MicStream> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const ctx = new (window.AudioContext || (window as any).webkitAudioContext)()
  const source = ctx.createMediaStreamSource(stream)
  const processor = ctx.createScriptProcessor(4096, 1, 1)
  const perFrame = Math.round((FRAME_MS / 1000) * ctx.sampleRate)
  let pending = new Float32Array(0)
  let muted = false
  let closed = false

  processor.onaudioprocess = (e) => {
    if (closed) return
    const data = new Float32Array(e.inputBuffer.getChannelData(0))
    if (opts.onLevel) {
      let sum = 0
      for (let i = 0; i < data.length; i++) sum += data[i] * data[i]
      opts.onLevel(Math.min(1, Math.sqrt(sum / data.length) * 8))
    }
    if (muted) return
    const merged = new Float32Array(pending.length + data.length)
    merged.set(pending, 0)
    merged.set(data, pending.length)
    pending = merged
    while (pending.length >= perFrame) {
      const chunk = pending.slice(0, perFrame)
      pending = pending.slice(perFrame)
      try { opts.onFrame(downsampleTo16k(chunk, ctx.sampleRate)) } catch { /* the session ended */ }
    }
  }
  processor.connect(ctx.destination)
  source.connect(processor)

  const close = () => {
    if (closed) return
    closed = true
    try { processor.disconnect() } catch { /* already disconnected */ }
    try { source.disconnect() } catch { /* already disconnected */ }
    stream.getTracks().forEach((t) => t.stop())
    try { void ctx.close() } catch { /* already closed */ }
    opts.onLevel?.(0)
  }
  opts.signal?.addEventListener('abort', close, { once: true })

  return {
    stop: close,
    setMuted: (value: boolean) => { muted = !!value },
    get muted() { return muted }
  }
}
