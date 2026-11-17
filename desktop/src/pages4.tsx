import { useCallback, useEffect, useState } from 'react'
import { hx, type AvatarEntry, type MotionEntry } from './bridge'
import { GESTURES, GESTURE_IDS, playGesture } from './gestures'
import { HumanoidStage, useAvatarImage, type MotionChoice } from './humanoid'
import { fmtBytes, useApp } from './state'
import { Button, Card, ConfirmButton, Empty, Icon, Kicker, SettingRow, Toggle } from './ui'

// ───────── Avatar ─────────
// The bodies Helix can wear. The library holds 3D models (VRM/glTF) and 2D art; the
// chosen one is shown here, beside the conversation, and is described in the prompt
// by its own persona (backend/persona.js, buildHumanoidPrompt).

function Thumb({ entry, selected }: { entry: AvatarEntry; selected: boolean }) {
  const url = useAvatarImage(entry.kind === '2d' ? entry.id : null)
  return (
    <div className={`avatar-thumb ${selected ? 'selected' : ''}`}>
      {entry.kind === '2d'
        ? (url ? <img src={url} alt="" /> : <span className="avatar-thumb-loading" />)
        : <span className="avatar-thumb-3d"><Icon name="Cube" size={22} /><small>3D</small></span>}
    </div>
  )
}

export function AvatarPage() {
  const a = useApp()
  const h = a.settings.humanoid
  const [busy, setBusy] = useState('')
  const [name, setName] = useState(h.name)
  const [notes, setNotes] = useState(h.custom)
  useEffect(() => { setName(h.name); setNotes(h.custom) }, [h.name, h.custom])

  // The animation library and the clip this body is playing. The clip is page state,
  // not a setting: swapping the body or leaving the page puts the pose back.
  const [motions, setMotions] = useState<MotionEntry[]>([])
  const [motion, setMotion] = useState<MotionChoice | null>(null)
  const [loop, setLoop] = useState(true)
  const refreshMotions = useCallback(async () => {
    try { const r = await hx().motionsList(); if (r?.success) setMotions(r.motions) } catch { /* the library is not ready */ }
  }, [])
  useEffect(() => { void refreshMotions() }, [refreshMotions])
  useEffect(() => { setMotion(null) }, [h.active])

  const active = a.activeAvatar
  const presets = a.options?.personas || {}
  const preset = presets[h.preset]

  const choose = useCallback(async (entry: AvatarEntry) => {
    setBusy(entry.id)
    await a.save({ humanoid: { active: entry.id, enabled: true } })
    setBusy('')
  }, [a])

  const add = async () => {
    setBusy('import')
    const r = await hx().avatarsImport()
    setBusy('')
    if (!r || r.cancelled) return
    if (!r.success) { a.toast(r.error || 'Could not add that avatar', 'error'); return }
    await a.refreshAvatars()
    if (r.avatar) {
      await a.save({ humanoid: { active: r.avatar.id, enabled: true } })
      a.toast(`${r.avatar.name} is now available`, 'ok')
    }
  }

  const remove = async (entry: AvatarEntry) => {
    setBusy(entry.id)
    const r = await hx().avatarsRemove(entry.id)
    setBusy('')
    if (!r?.success) { a.toast(r?.error || 'Could not remove that avatar', 'error'); return }
    if (h.active === entry.id) await a.save({ humanoid: { active: '' } })
    await a.refreshAvatars()
    a.toast(`${entry.name} removed`, 'ok')
  }

  const addMotion = async () => {
    setBusy('motions')
    const r = await hx().motionsImport()
    setBusy('')
    if (!r || r.cancelled) return
    if (!r.success && !r.motions?.length) { a.toast(r.error || r.errors?.[0] || 'Could not add that animation', 'error'); return }
    await refreshMotions()
    const added = r.motions || []
    if (added.length === 1) a.toast(`${added[0].name} added`, 'ok')
    else if (added.length) a.toast(`${added.length} animations added`, 'ok')
    if (r.errors?.length) a.toast(r.errors[0], 'error')
  }

  const removeMotion = async (entry: MotionEntry) => {
    setBusy(entry.id)
    const r = await hx().motionsRemove(entry.id)
    setBusy('')
    if (!r?.success) { a.toast(r?.error || 'Could not remove that animation', 'error'); return }
    if (motion?.id === entry.id) setMotion(null)
    await refreshMotions()
    a.toast(`${entry.name} removed`, 'ok')
  }

  const toggleMotion = (entry: MotionEntry) => {
    setMotion((now) => (now?.id === entry.id ? null : { id: entry.id, loop }))
  }

  const shape = active ? (active.kind === '3d' ? '3D model' : '2D image') : 'none'

  return (
    <>
      <Card className="humanoid-hero">
        <Kicker left="The body on screen" right={shape} rightClass="cyan" />
        <div className="humanoid-layout">
          <HumanoidStage entry={active} state={a.orb} className="large" motion={motion} onMotionEnd={() => setMotion(null)} />
          <div className="humanoid-side">
            <h3>{h.name || 'No name yet'}</h3>
            <p>{active
              ? `${h.name} is how ${a.settings.botName} appears on this PC. ${preset ? preset.blurb : ''}`
              : 'Choose a model or an image from the library below. Helix keeps the same mind; this is only the body you see.'}</p>
            <div className="humanoid-badges">
              <span className={`tag ${h.enabled ? 'ok' : ''}`}>{h.enabled ? 'Form on' : 'Form off'}</span>
              {active?.builtin && <span className="tag">ships with Helix</span>}
              {!active && h.active && <span className="tag">missing file</span>}
            </div>
            {active?.kind === '3d' && (
              <div className="gesture-row">
                <span className="gesture-label">Try a gesture</span>
                {GESTURE_IDS.map((id) => (
                  <button key={id} className="chip" onClick={() => playGesture(id)} title={GESTURES[id].hint}>{GESTURES[id].label}</button>
                ))}
              </div>
            )}
            <SettingRow title="Show the humanoid form" hint="Off keeps the orb and hides the body">
              <Toggle label="Show the humanoid form" on={h.enabled} onChange={(v) => a.save({ humanoid: { enabled: v } })} />
            </SettingRow>
            <SettingRow title="Beside the conversation" hint="A small presence on the Chat page">
              <Toggle label="Show beside the conversation" on={h.showInChat} onChange={(v) => a.save({ humanoid: { showInChat: v } })} />
            </SettingRow>
            <SettingRow title="On the desktop" hint="Wear this body as your desktop companion instead of the pet face">
              <Toggle label="Show on the desktop" on={h.onDesktop} onChange={(v) => a.save({ humanoid: { onDesktop: v } })} />
            </SettingRow>
            <div className="control-footer">
              <Button primary onClick={() => void add()} disabled={busy === 'import'}><Icon name="Plus" size={12} /> Add avatar</Button>
              <Button onClick={() => a.setPage('Chat')} disabled={!active || !h.enabled}>Open chat</Button>
            </div>
          </div>
        </div>
      </Card>

      <Card>
        <Kicker left="Avatar library" right={`${a.avatars.length} available`} />
        {a.avatars.length === 0 ? <Empty>Add a .vrm or .glb model, or a 2D image, to give Helix a body.</Empty> : (
          <div className="avatar-grid">
            {a.avatars.map((entry) => (
              <div key={entry.id} className={`avatar-card ${h.active === entry.id ? 'active' : ''}`}>
                <Thumb entry={entry} selected={h.active === entry.id} />
                <div className="avatar-card-body">
                  <b title={entry.name}>{entry.name}</b>
                  <small>{entry.kind === '3d' ? '3D model' : '2D image'} · {fmtBytes(entry.size)}</small>
                  <div className="avatar-card-actions">
                    <Button primary disabled={busy === entry.id || h.active === entry.id} onClick={() => void choose(entry)}>{h.active === entry.id ? 'In use' : 'Use'}</Button>
                    {!entry.builtin && <ConfirmButton label="Remove" confirmLabel="Remove?" onConfirm={() => void remove(entry)} />}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
        <p className="persona-blurb">Models and images you add are copied into Helix's own data folder. VRM models keep their expressions, so the face reacts while Helix listens, thinks and speaks.</p>
      </Card>

      <Card>
        <Kicker left="Motions" right={active?.kind === '3d' ? `${motions.length} in the library` : 'needs a 3D body'} />
        {active?.kind !== '3d' ? (
          <Empty>Choose a 3D body above and animations can move it. A 2D image has no skeleton to bend.</Empty>
        ) : motions.length === 0 ? (
          <Empty>Bring in a Mixamo animation (.fbx) or a .glb animation and play it on this body.</Empty>
        ) : (
          <div className="motion-list">
            {motions.map((entry) => {
              const on = motion?.id === entry.id
              return (
                <div key={entry.id} className={`motion-row ${on ? 'playing' : ''}`}>
                  <span className="motion-mark"><Icon name={on ? 'Spark' : 'Cube'} size={14} /></span>
                  <div className="motion-info">
                    <b title={entry.name}>{entry.name}</b>
                    <small>{entry.ext.replace('.', '').toUpperCase()} · {fmtBytes(entry.size)}{entry.builtin ? ' · ships with Helix' : ''}</small>
                  </div>
                  <div className="motion-actions">
                    <Button disabled={busy === entry.id} onClick={() => toggleMotion(entry)}>{on ? <><Icon name="Stop" size={11} /> Stop</> : 'Play'}</Button>
                    {!entry.builtin && <ConfirmButton label="Remove" confirmLabel="Remove?" onConfirm={() => void removeMotion(entry)} />}
                  </div>
                </div>
              )
            })}
          </div>
        )}
        <div className="control-footer">
          <Button primary onClick={() => void addMotion()} disabled={busy === 'motions'}><Icon name="Plus" size={12} /> Add animation</Button>
          <Toggle label="Loop the motion" on={loop} onChange={(v) => { setLoop(v); setMotion((now) => (now ? { ...now, loop: v } : now)) }} />
        </div>
        <p className="persona-blurb">From Mixamo: download the animation with “FBX Binary”, skin “Without Skin”, 30 fps — or a glTF/GLB. Only bone rotations are used, so root movement (walking away, stepping forward) is ignored and the body stays in frame. A glTF that points at a separate .bin file cannot be read from one file; use the .glb export instead.</p>
      </Card>

      <div className="settings-grid two">
        <Card>
          <Kicker left="Persona of the form" right={`${Object.keys(presets).length} presets`} />
          <SettingRow title="Name" hint="What the body is called on screen">
            <input className="field" aria-label="Humanoid name" value={name} maxLength={24}
              onChange={(e) => setName(e.target.value)} onBlur={() => name !== h.name && void a.save({ humanoid: { name } }, false)} />
          </SettingRow>
          <div className="personality-grid">
            {Object.entries(presets).map(([id, pr]) => (
              <button key={id} className={`persona ${h.preset === id ? 'selected' : ''}`} onClick={() => void a.save({ humanoid: { preset: id } })} title={pr.blurb}>
                <span>{pr.label.slice(0, 1)}</span>{pr.label}
              </button>
            ))}
          </div>
          {preset && <p className="persona-blurb">{preset.blurb}</p>}
          <div className="control-footer"><small>Tone only. This form never changes what Helix may do.</small></div>
        </Card>

        <Card>
          <Kicker left="How the form behaves" right={`${notes.length}/400`} />
          <textarea className="edit-area" aria-label="Humanoid persona notes" rows={5} maxLength={400} value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g. Bright and a little shy. Talks softly, celebrates small wins, and likes keeping me company while I work." />
          <div className="control-footer">
            <small>Shared with Helix as the manner of this body.</small>
            <Button primary disabled={notes === h.custom} onClick={() => void a.save({ humanoid: { custom: notes } }, false)}>Save notes</Button>
          </div>
        </Card>
      </div>

      <Card>
        <Kicker left="Preview" right="Live" rightClass="cyan" />
        <div className="persona-preview">
          <p>“I’m here. {a.settings.userName ? `${a.settings.userName}, ` : ''}what are we working on?”</p>
          <Button onClick={() => void a.speak(`Hi${a.settings.userName ? ' ' + a.settings.userName : ''}. I'm ${h.name || a.settings.botName}. What are we working on?`)}>
            <Icon name="Speaker" size={12} /> Hear the voice
          </Button>
        </div>
      </Card>
    </>
  )
}
