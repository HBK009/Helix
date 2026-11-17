import { useEffect, useRef, useState } from 'react'
import { hx } from './bridge'
import { clock, fmtSpan, toolLabel, useApp, useAwareness, type ChatMsg, type Step } from './state'
import { CameraPane } from './camera'
import { HumanoidPresence } from './humanoid'
import { RichText } from './richtext'
import { Button, Card, Companion, Empty, Icon, Kicker, Waveform } from './ui'

export const personaLabel = (opts: ReturnType<typeof useApp>['options'], id: string) => opts?.personas?.[id]?.label || id

const elapsed = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`)

// A step is now something the user can open: what the tool returned, and how long it
// took, sit behind a Show button instead of being thrown away with the event.
export function StepList({ steps, compact = false }: { steps: Step[]; compact?: boolean }) {
  const [open, setOpen] = useState<string | null>(null)
  return (
    <div className={`step-list ${compact ? 'compact' : ''}`}>
      {steps.map((s) => {
        const expanded = open === s.id
        return (
          <div key={s.id} className={`step step-${s.status} ${s.output ? 'has-output' : ''}`}>
            <span className="step-dot" />
            <b>{s.label}</b>
            <span className="step-detail">{s.detail}</span>
            <small>{s.status === 'waiting' ? 'Waiting for your approval' : s.status === 'running' ? 'Working…' : s.status === 'ok' ? 'Done' : s.status === 'denied' ? 'Not allowed' : 'Failed'}{s.ms != null ? ` · ${elapsed(s.ms)}` : ''}</small>
            {s.output
              ? <button className="step-open" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : s.id)}>{expanded ? 'Hide' : 'Show'}</button>
              : <span />}
            {expanded && s.output && <pre className="step-output">{s.output}</pre>}
          </div>
        )
      })}
    </div>
  )
}

// ───────── Home ─────────
const QUICK: { label: string; prompt?: string; go?: 'Vision' | 'Files' }[] = [
  { label: 'Open Paint', prompt: 'Open Paint' },
  { label: 'Create presentation', prompt: 'Help me plan a short presentation. Ask me what it is about, then outline the slides.' },
  { label: 'Search web', prompt: 'Search the web for today\'s top technology news and give me a short summary.' },
  { label: 'Summarize screen', prompt: 'Look at my screen and summarize what I am working on.' },
  { label: 'Take screenshot', go: 'Vision' },
  { label: 'Organize files', go: 'Files' },
]

// ── What Helix notices ──
// Ambient awareness starts off, so this card does not exist at all until the user
// switches it on: the home page should not advertise something they turned off.
export function AwarenessPulse() {
  const { awareness, proactive } = useAwareness(5000)
  if (!awareness?.enabled) return null
  const s = awareness.situation
  const speaking = !!proactive?.enabled && !proactive.quietNow
  return (
    <Card>
      <Kicker left="What I notice" right={speaking ? 'May speak up' : proactive?.enabled ? 'Quiet hours' : 'Watching only'} rightClass={speaking ? 'cyan' : ''} />
      {s ? (
        <div className="kv">
          <span>In front</span><b>{s.title ? `${s.app} — ${s.title}` : s.app}</b>
          <span>For</span><b>{fmtSpan(s.focusSeconds)}{s.away ? ' · you look away' : ''}</b>
        </div>
      ) : <Empty>{awareness.running ? 'Watching. Nothing seen yet.' : 'The sensor is not running.'}</Empty>}
      {awareness.recent.length > 1 && (
        <div className="chip-row">
          {awareness.recent.slice(-5).reverse().map((e, i) => <span className="chip" key={`${e.since}-${i}`}>{e.app}{e.title ? ` · ${e.title.slice(0, 28)}` : ''}</span>)}
        </div>
      )}
      {proactive?.lastText && <p className="persona-blurb">Last time I spoke first: “{proactive.lastText}”</p>}
    </Card>
  )
}

export function Home() {
  const a = useApp()
  const recent = [...a.sessions].slice(0, 5)
  return (
    <>
      <Card className="welcome-card">
        <div className="welcome-copy">
          <Kicker left="Your workspace" right={a.settings.privacy.privateSession ? 'Private session' : 'Saved on this PC'} />
          <h2>What would you like to do?</h2>
          <p>Ask a question, work through a task, or get help with something on your PC.</p>
          <div className="welcome-actions">
            <Button primary onClick={a.newChat}><Icon name="Plus" size={13} /> Start a new chat</Button>
            <Button onClick={() => a.setPage('Chat')}>Open current chat</Button>
          </div>
        </div>
        <div className="welcome-mark" aria-hidden="true"><Icon name="Chat" size={25} /></div>
      </Card>
      <Card>
        <Kicker left="Recent conversations" right={recent.length ? `${recent.length} recent` : ''} />
        {recent.length === 0 ? <Empty>Your conversations will appear here.</Empty> : <div className="home-sessions">{recent.map((session) => <button key={session.id} className="home-session" onClick={() => void a.loadSession(session.id)}><span className="home-session-icon"><Icon name="Chat" size={15} /></span><span><b>{session.title || session.preview || 'Conversation'}</b><small>{new Date(session.startedAt).toLocaleDateString()} · {session.messageCount} messages</small></span><i aria-hidden="true">›</i></button>)}</div>}
      </Card>
      <Card>
        <Kicker left="Get started" />
        <div className="quick-grid">
          {[['Ask a question', 'What can you help me with?'], ['Set a reminder', 'Remind me to take a short break in 30 minutes.'], ['Get help with this screen', 'Look at my screen and tell me what I am working on.']].map(([label, prompt]) => <button className="quick-action" key={label} onClick={() => { a.setPage('Chat'); void a.send(prompt) }}><Icon name="Spark" size={14} />{label}</button>)}
        </div>
      </Card>
    </>
  )
}

// ───────── Chat ─────────
function Message({ m, isLast, onRegenerate }: { m: ChatMsg; isLast: boolean; onRegenerate: () => void }) {
  const a = useApp()
  const initials = (a.settings.userName || 'You').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()
  if (m.role === 'user') {
    return <div className="message user-message"><span className="avatar">{initials}</span><div><b>{a.settings.userName || 'You'} <small>{clock(m.ts)}</small></b><p>{m.text}</p></div></div>
  }
  return (
    <div className={`message aura-message ${m.error ? 'is-error' : ''}`}>
      <Companion compact state={isLast && a.orb === 'speaking' ? 'speaking' : 'idle'} />
      <div>
        <b>{a.settings.botName} <small>{clock(m.ts)}</small></b>
        {m.steps && <StepList steps={m.steps} compact />}
        <RichText text={m.text} toast={a.toast} />
        {(m.meta?.tools || m.meta?.ms != null) && (
          <div className="turn-meta">
            {[m.meta.tools ? `${m.meta.tools} step${m.meta.tools === 1 ? '' : 's'}` : '', m.meta.ms != null ? elapsed(m.meta.ms) : '', m.meta.firstMs != null && m.meta.firstMs >= 200 ? `${elapsed(m.meta.firstMs)} to first words` : ''].filter(Boolean).join(' · ')}
          </div>
        )}
        <div className="msg-actions">
          <button onClick={() => navigator.clipboard?.writeText(m.text).then(() => a.toast('Copied', 'ok'))}><Icon name="Copy" size={12} /> Copy</button>
          <button onClick={() => void a.speak(m.text)}><Icon name="Speaker" size={12} /> Speak</button>
          {isLast && <button onClick={onRegenerate} disabled={a.running}><Icon name="Refresh" size={12} /> Regenerate</button>}
        </div>
      </div>
    </div>
  )
}

export function Chat() {
  const a = useApp()
  const end = useRef<HTMLDivElement>(null)
  // Follow the conversation only while the user is already at the end. Reading back
  // through the chat keeps its place, and a pill offers the way down.
  const [pinned, setPinned] = useState(true)
  useEffect(() => { if (pinned) end.current?.scrollIntoView({ block: 'end' }) }, [a.messages.length, a.running, a.streaming, pinned])
  const lastUser = [...a.messages].reverse().find((m) => m.role === 'user')
  const title = a.messages.find((m) => m.role === 'user')?.text.slice(0, 48) || 'New conversation'
  const exportChat = () => {
    const md = a.messages.map((m) => `**${m.role === 'user' ? a.settings.userName || 'You' : a.settings.botName}** (${clock(m.ts)})\n\n${m.text}\n`).join('\n---\n\n')
    const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }))
    const link = document.createElement('a'); link.href = url; link.download = 'helix-conversation.md'; link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  // Helix's body, when the user has given it one and asked for it here.
  const showForm = a.settings.humanoid.enabled && a.settings.humanoid.showInChat && !!a.activeAvatar
  const card = (
    <Card className="chat-card chat-live">
      <Kicker left={title} right={a.messages.length ? `${a.messages.length} messages` : 'Private to this device'} rightClass="cyan" />
      <div className="chat-scroll" onScroll={(e) => { const el = e.currentTarget; const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80; if (bottom !== pinned) setPinned(bottom) }}>
        {a.messages.length === 0 && (
          <div className="chat-empty">
            <Companion compact state="idle" />
            <h3>What shall we work on?</h3>
            <p>I can run tasks on this PC, search the web, read your screen, and remember what matters to you.</p>
            <div className="chip-row centered">
              {['What can you do?', 'Show my system status', 'Remind me to stretch in 30 minutes'].map((s) => <button key={s} className="chip" onClick={() => void a.send(s)}>{s}</button>)}
            </div>
          </div>
        )}
        {a.messages.map((m, i) => <Message key={m.id} m={m} isLast={i === a.messages.length - 1 && m.role === 'assistant'} onRegenerate={() => lastUser && void a.send(lastUser.text)} />)}
        {a.running && (
          <div className="message aura-message"><Companion compact state="thinking" /><div><b>{a.settings.botName} <small>working</small></b>
            {a.activity.length > 0 && <StepList steps={a.activity.slice(-3)} compact />}
            {/* The reply appears as it is written, not only when it is finished. */}
            {a.streaming ? <RichText text={a.streaming} toast={a.toast} /> : <p className="typing"><i /><i /><i /></p>}</div></div>
        )}
        <div ref={end} />
      </div>
      <button className="jump-latest" hidden={pinned} onClick={() => { setPinned(true); end.current?.scrollIntoView({ block: 'end' }) }}>↓ Latest</button>
      <div className="approval-strip">
        <span><Icon name="Lock" size={14} /> Risky actions ask you first in a system dialog</span>
        <span className="strip-actions">
          {a.running && <Button danger onClick={a.stop}><Icon name="Stop" size={12} /> Stop</Button>}
          <Button disabled={!a.messages.length} onClick={exportChat}><Icon name="Download" size={12} /> Export</Button>
        </span>
      </div>
    </Card>
  )
  if (!showForm) return card
  return (
    <div className="chat-with-form">
      {card}
      <HumanoidPresence entry={a.activeAvatar} state={a.orb} name={a.settings.humanoid.name || a.settings.botName} />
    </div>
  )
}

// ───────── Voice ─────────
export function Voice() {
  const a = useApp()
  const sys = a.voice
  const heading = a.orb === 'listening' ? `I'm listening${a.settings.userName ? ', ' + a.settings.userName : ''}.` : a.orb === 'thinking' ? 'Thinking it through.' : a.orb === 'speaking' ? 'Here is what I found.' : 'Ready when you are.'
  return (
    <div className="voice-stage">
      <div className="voice-meta">
        <span>Listening<br /><b>{a.settings.permissions.microphone ? (sys.vad || 'Whisper, local') : 'Microphone off'}</b></span>
        <span>Voice<br /><b>{a.settings.voice.kokoroVoice} · {a.settings.pet.speakReplies ? 'spoken replies' : 'silent'}</b></span>
        <span>This session<br /><b>{sys.turns} turn{sys.turns === 1 ? '' : 's'}{sys.transcribeMs ? ` · ${(sys.transcribeMs / 1000).toFixed(1)}s to hear you` : ''}</b></span>
      </div>
      <Companion state={a.orb} />
      <h2>{heading}</h2>
      <p>{sys.active ? sys.status : 'Start a hands-free session. The microphone stays open, Helix hears where each turn ends by itself, and it answers out loud while you can talk straight over it.'}</p>
      {sys.transcript && <div className="transcript voice-transcript"><span>YOU</span> {sys.transcript}</div>}
      {a.streaming && <div className="transcript"><span>{a.settings.botName.toUpperCase()}</span> {a.streaming.slice(-240)}</div>}
      {sys.active && <Waveform level={sys.level} />}
      <button className={`voice-button ${sys.active ? 'active' : ''}`} onClick={() => (sys.active ? a.stopVoice() : a.startVoice())}><Icon name="Voice" size={18} />{sys.active ? 'End voice session' : 'Start voice session'}</button>
      <div className="chip-row centered">
        <button className={`chip ${sys.muted ? 'selected' : ''}`} onClick={a.toggleMute}>{sys.muted ? 'Unmute microphone' : 'Mute microphone'}</button>
        {a.running && <button className="chip" onClick={a.stop}><Icon name="Stop" size={11} /> Interrupt</button>}
        <button className="chip" onClick={() => a.setPage('Settings')}>Voice · {a.settings.voice.kokoroVoice}</button>
        <button className="chip" onClick={() => a.setPage('Personality')}>Personality · {personaLabel(a.options, a.settings.persona.preset)}</button>
      </div>
    </div>
  )
}

// ───────── Vision ─────────
function ScreenPane() {
  const a = useApp()
  const v = a.vision
  const [q, setQ] = useState('')
  const allowed = a.settings.permissions.screen
  return (
    <>
      <Card className="vision-main">
        <Kicker left="Live canvas" right={allowed ? 'Screen vision allowed' : 'Screen vision off'} rightClass={allowed ? 'live' : ''} />
        <div className="camera-view real-capture">
          {v.busy && <div className="scan-line" />}
          {v.image ? <img src={v.image} alt="Latest screen capture" /> : (
            <div className="camera-copy"><span>NO CAPTURE YET</span><h2>{allowed ? 'Show me your screen.' : 'Screen vision is off.'}</h2><p>{allowed ? 'Capture the screen, then ask what is on it.' : 'Turn it on under Safety to use this page.'}</p></div>
          )}
          <div className="focus-corner a" /><div className="focus-corner b" /><div className="focus-corner c" /><div className="focus-corner d" />
        </div>
        <div className="ask-row">
          <input aria-label="Question about the screen" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask about the screen, e.g. what error is this?" onKeyDown={(e) => e.key === 'Enter' && allowed && void a.analyze(q)} />
          <Button disabled={!allowed || v.busy} onClick={() => void a.capture()}><Icon name="Vision" size={13} /> Capture</Button>
          <Button primary disabled={!allowed || v.busy} onClick={() => void a.analyze(q)}>{v.busy ? 'Looking…' : 'Analyze'}</Button>
        </div>
        <div className="detected"><span>{allowed ? 'Captures stay on this PC. Analysis sends one image to your vision model.' : 'Turned off in Settings → Safety.'}</span></div>
      </Card>
      <Card>
        <Kicker left="What I saw" right={v.history.length ? `${v.history.length} analyses` : ''} />
        {v.history.length === 0 ? <Empty>Nothing analyzed yet.</Empty> : v.history.map((h) => (
          <div key={h.ts} className="vision-result"><small>{clock(h.ts)} · {h.q}</small><p>{h.a}</p></div>
        ))}
      </Card>
    </>
  )
}

export { hx }

export function Vision() {
  const [mode, setMode] = useState<'screen' | 'camera'>('screen')
  return (
    <>
      <div className="seg vision-modes" role="tablist" aria-label="What to look at">
        <button role="tab" aria-selected={mode === 'screen'} className={mode === 'screen' ? 'on' : ''} onClick={() => setMode('screen')}>Screen</button>
        <button role="tab" aria-selected={mode === 'camera'} className={mode === 'camera' ? 'on' : ''} onClick={() => setMode('camera')}>Camera</button>
      </div>
      {mode === 'screen' ? <ScreenPane /> : <CameraPane />}
    </>
  )
}
