import { useEffect, useRef, useState } from 'react'
import { hx, type AvatarEntry } from './bridge'
import { createBody, type BodyHandle, type MotionChoice } from './body'
import { onGesture } from './gestures'
import { voiceMeter } from './speech'
import type { OrbState } from './state'
import { Icon } from './ui'

// ───────── The humanoid form ─────────
// A VRM/glTF model from the avatar library, or a 2D image, shown as the body Helix
// wears. The model itself is drawn by body.ts, which the desktop companion window
// uses too; this file is the React wrapper: it decides when a body exists and passes
// the current state, clip and mouth to it.

export type { MotionChoice }

const calm = () => typeof document !== 'undefined' && document.documentElement.classList.contains('reduce-motion')

/** A 2D avatar's image, read from the library. Pass null for 3D entries. */
export function useAvatarImage(id: string | null): string {
  const [url, setUrl] = useState('')
  useEffect(() => {
    if (!id) { setUrl(''); return }
    let alive = true
    hx().avatarsRead(id)
      .then((r) => { if (alive && r?.success && r.dataUrl) setUrl(r.dataUrl) })
      .catch(() => { /* the library is not ready */ })
    return () => { alive = false }
  }, [id])
  return url
}

function VrmStage({ id, state, motion, onMotionEnd }: { id: string; state: OrbState; motion?: MotionChoice | null; onMotionEnd?: () => void }) {
  const host = useRef<HTMLDivElement>(null)
  const body = useRef<BodyHandle | null>(null)
  const ended = useRef(onMotionEnd)
  ended.current = onMotionEnd
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const [motionNote, setMotionNote] = useState('')

  useEffect(() => {
    const el = host.current
    if (!el) return
    setStatus('loading'); setError(''); setMotionNote('')
    const handle = createBody({
      host: el,
      id,
      framing: 'portrait',
      readAvatar: (avatarId) => hx().avatarsRead(avatarId),
      readMotion: (motionId) => hx().motionsRead(motionId),
      mouth: voiceMeter,
      calm,
      onStatus: (s) => { setStatus(s.status); if (s.message) setError(s.message) },
      onMotionNote: setMotionNote,
      onMotionEnd: () => ended.current?.()
    })
    body.current = handle
    // A gesture is a channel, not a prop: the model asks for one mid-turn, and the
    // Avatar page's buttons try one. Both are for whatever body is on screen.
    const stop = onGesture((gesture) => { handle.playGesture(gesture.id) })
    return () => {
      stop()
      handle.dispose()
      body.current = null
    }
  }, [id])

  useEffect(() => { body.current?.setState(state) }, [state])

  useEffect(() => {
    body.current?.playMotion(motion ?? null)
  }, [motion?.id, motion?.loop])

  return (
    <div className="humanoid-canvas" ref={host}>
      {status !== 'ready' && (
        <div className={`humanoid-status ${status}`}>
          {status === 'loading' ? <><span className="humanoid-spinner" />Loading the model…</> : <><Icon name="Cube" size={16} />{error || 'This avatar could not be shown.'}</>}
        </div>
      )}
      {status === 'ready' && motionNote && <span className="humanoid-motion-note">{motionNote}</span>}
    </div>
  )
}

function ImageStage({ id, state }: { id: string; state: OrbState }) {
  const url = useAvatarImage(id)
  if (!url) return <div className="humanoid-canvas"><div className="humanoid-status loading"><span className="humanoid-spinner" />Loading the image…</div></div>
  return <div className="humanoid-canvas art"><img className={`humanoid-art art-${state}`} src={url} alt="Helix's current avatar" /></div>
}

/** The body on screen: a 3D model, a 2D image, or an empty slot. */
export function HumanoidStage({ entry, state, motion, onMotionEnd, className = '' }: {
  entry: AvatarEntry | null; state: OrbState; className?: string; motion?: MotionChoice | null; onMotionEnd?: () => void
}) {
  if (!entry) {
    return (
      <div className={`humanoid-stage empty ${className}`}>
        <Icon name="Avatar" size={26} />
        <span>No humanoid form chosen yet</span>
      </div>
    )
  }
  return (
    <div className={`humanoid-stage ${className}`} data-state={state}>
      {entry.kind === '3d'
        ? <VrmStage id={entry.id} state={state} motion={motion} onMotionEnd={onMotionEnd} />
        : <ImageStage id={entry.id} state={state} />}
    </div>
  )
}

/** The smaller presence shown beside the conversation. */
export function HumanoidPresence({ entry, state, name }: { entry: AvatarEntry | null; state: OrbState; name: string }) {
  const label = state === 'listening' ? 'Listening' : state === 'thinking' ? 'Thinking' : state === 'speaking' ? 'Speaking' : 'Here with you'
  return (
    <aside className="humanoid-presence" aria-label={`${name}, ${label.toLowerCase()}`}>
      <HumanoidStage entry={entry} state={state} />
      <div className="humanoid-presence-meta">
        <b>{name}</b>
        <small className={`presence-${state}`}>{label}</small>
      </div>
    </aside>
  )
}
