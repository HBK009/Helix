import { useEffect, useState } from 'react'
import { toolLabel, useApp } from './state'
import { Button, Icon, Toggle } from './ui'

// ───────── In-window approvals (only shown when "Show approvals inside this window" is on) ─────────
export function ApprovalModal() {
  const a = useApp()
  const req = a.approvals[0]
  const id = req?.id
  const total = req?.expiresInMs ?? 1
  const [left, setLeft] = useState(total)
  useEffect(() => {
    if (!req) return
    const end = Date.now() + req.expiresInMs
    setLeft(req.expiresInMs)
    const t = setInterval(() => setLeft(Math.max(0, end - Date.now())), 250)
    return () => clearInterval(t)
  }, [id])
  useEffect(() => {
    if (!id) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') a.answerApproval(id, 'deny') }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [id])
  if (!req) return null
  const more = a.approvals.length - 1
  return (
    <div className="modal-backdrop">
      <div className="modal approval" role="alertdialog" aria-modal="true" aria-labelledby="ap-title" aria-describedby="ap-why">
        <div className="modal-kicker"><Icon name="Lock" size={12} /> Approval needed{more > 0 ? ` · ${more} more waiting` : ''}</div>
        <h2 id="ap-title">{toolLabel(req.tool)}</h2>
        <p id="ap-why">{req.reason}.</p>
        {req.summary && <pre className="modal-pre" tabIndex={0}>{req.summary}</pre>}
        <div className="approval-timer" aria-hidden="true"><i style={{ width: `${(left / total) * 100}%` }} /></div>
        <div className="modal-actions">
          <Button autoFocus danger onClick={() => a.answerApproval(req.id, 'deny')}>Deny</Button>
          <Button onClick={() => a.answerApproval(req.id, 'once')}>Allow once</Button>
          {req.allowAlways && <Button primary onClick={() => a.answerApproval(req.id, 'always')}>Always allow this</Button>}
        </div>
        <small>If you do nothing, Helix says no in {Math.ceil(left / 1000)} s. Press Esc to deny.</small>
      </div>
    </div>
  )
}

// ───────── First-run welcome ─────────
const PERMS: { key: 'microphone' | 'screen' | 'files' | 'computer' | 'camera'; title: string; hint: string }[] = [
  { key: 'microphone', title: 'Microphone', hint: 'To talk to Helix. Audio is turned into text on this PC.' },
  { key: 'screen', title: 'Screen vision', hint: 'Lets Helix look at your screen when you ask.' },
  { key: 'files', title: 'Files', hint: 'Lets Helix read and write files and browse your folders.' },
  { key: 'computer', title: 'Computer control', hint: 'Lets Helix run commands and open apps. It still asks before anything risky.' },
  { key: 'camera', title: 'Camera', hint: 'Off unless you turn it on. Only used when you press the button.' },
]

export function Onboarding() {
  const a = useApp()
  const s = a.settings
  const [step, setStep] = useState(0)
  const [name, setName] = useState(s.userName)
  const steps = ['Welcome', 'Look', 'Voice', 'Privacy', 'Ready']
  const personas = a.options?.personas || {}
  const finish = () => { void a.save({ ui: { onboarded: true } }); a.setPage('Home') }
  if (!a.ready || s.ui.onboarded) return null
  return (
    <div className="modal-backdrop">
      <div className="modal onboarding" role="dialog" aria-modal="true" aria-labelledby="ob-title">
        <div className="ob-dots" aria-label={`Step ${step + 1} of ${steps.length}`}>{steps.map((n, i) => <i key={n} className={i === step ? 'on' : i < step ? 'done' : ''} />)}</div>

        {step === 0 && (<>
          <h2 id="ob-title">Hi, I'm {s.botName}.</h2>
          <p>A few quick choices and I'm yours. Everything here can be changed later in Settings.</p>
          <label className="ob-field"><span>What should I call you?</span>
            <input className="field wide-field" autoFocus value={name} maxLength={40} placeholder="Your name (optional)" onChange={(e) => { setName(e.target.value); void a.save({ userName: e.target.value }) }} /></label>
        </>)}

        {step === 1 && (<>
          <h2 id="ob-title">How should I look?</h2>
          <div className="ob-choices">
            {(a.options?.avatars || []).map((id) => (
              <button key={id} className={`persona ${s.avatar === id ? 'selected' : ''}`} onClick={() => void a.save({ avatar: id })}>
                <span>{id === 'bolt' ? '🤖' : id === 'nova' ? '🔮' : '😊'}</span>{a.options?.avatarLabels?.[id] || id}
              </button>
            ))}
          </div>
          <div className="ob-row"><span>On this screen</span>
            <div className="seg">{(['orb', 'avatar'] as const).map((c) => <button key={c} className={s.desktop.companion === c ? 'on' : ''} onClick={() => void a.save({ desktop: { companion: c } })}>{c === 'orb' ? 'Orb' : 'My avatar'}</button>)}</div></div>
          <div className="ob-row"><span>Theme</span>
            <div className="seg">{([['dark', 'Dark'], ['light', 'Light'], ['auto', 'Match Windows']] as const).map(([v, label]) => <button key={v} className={s.ui.theme === v ? 'on' : ''} onClick={() => void a.save({ ui: { theme: v } })}>{label}</button>)}</div></div>
        </>)}

        {step === 2 && (<>
          <h2 id="ob-title">How should I sound?</h2>
          <div className="ob-choices">
            {Object.entries(personas).map(([id, p]) => (
              <button key={id} className={`persona ${s.persona.preset === id ? 'selected' : ''}`} title={p.blurb} onClick={() => void a.save({ persona: { preset: id, ...p.traits } })}><span>{p.label.slice(0, 1)}</span>{p.label}</button>
            ))}
          </div>
          <div className="ob-row"><span>Speak replies out loud</span><Toggle label="Speak replies" on={s.pet.speakReplies} onChange={(v) => void a.save({ pet: { speakReplies: v } })} /></div>
          <div className="ob-row"><span>Voice</span>
            <span className="strip-actions">
              <select className="field" aria-label="Speaking voice" value={s.voice.kokoroVoice} onChange={(e) => void a.save({ voice: { kokoroVoice: e.target.value } })}>{(a.options?.voices || []).map((v) => <option key={v}>{v}</option>)}</select>
              <Button onClick={() => void a.speak(`Hi${s.userName ? ' ' + s.userName : ''}! This is how I sound.`)}><Icon name="Speaker" size={12} /> Preview</Button>
            </span></div>
        </>)}

        {step === 3 && (<>
          <h2 id="ob-title">You decide what I can touch.</h2>
          <p>Switch off anything you don't want. Risky actions always ask first, whatever you choose here.</p>
          {PERMS.map((p) => (
            <div className="ob-row perm" key={p.key}><div><b>{p.title}</b><small>{p.hint}</small></div>
              <Toggle label={p.title} on={s.permissions[p.key]} onChange={(v) => void a.save({ permissions: { [p.key]: v } })} /></div>
          ))}
        </>)}

        {step === 4 && (<>
          <h2 id="ob-title">You're all set{s.userName ? `, ${s.userName}` : ''}.</h2>
          <p>Ask me anything in the box at the bottom, press Talk to speak, or open Chat. You can find every choice again under Settings and Safety.</p>
        </>)}

        <div className="modal-actions spread">
          <button className="link" onClick={finish}>{step === steps.length - 1 ? '' : 'Skip setup'}</button>
          <span className="strip-actions">
            {step > 0 && <Button onClick={() => setStep(step - 1)}>Back</Button>}
            {step < steps.length - 1 ? <Button primary onClick={() => setStep(step + 1)}>Next</Button> : <Button primary onClick={finish}>Start using {s.botName}</Button>}
          </span>
        </div>
      </div>
    </div>
  )
}
