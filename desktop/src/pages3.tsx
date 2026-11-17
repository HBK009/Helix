import { useCallback, useEffect, useRef, useState } from 'react'
import { hx, type AuditRow, type ProviderId, type ProviderSummary, type ToolInfo } from './bridge'
import { clock, fmtBytes, fmtDuration, useApp, useSystem } from './state'
import { Button, Card, Companion, ConfirmButton, Empty, Icon, Kicker, SettingRow, Toggle } from './ui'

const TRAITS: [string, string][] = [['humor', 'Humor'], ['formality', 'Formality'], ['empathy', 'Empathy'], ['proactiveness', 'Proactiveness'], ['creativity', 'Creativity']]

// ───────── Personality ─────────
export function Personality() {
  const a = useApp()
  const p = a.settings.persona
  const presets = a.options?.personas || {}
  const [custom, setCustom] = useState(p.custom)
  const [traits, setTraits] = useState<Record<string, number>>({})
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => { setCustom(p.custom) }, [p.custom])
  const val = (k: string) => traits[k] ?? (p as any)[k]
  const choose = (id: string) => { setTraits({}); void a.save({ persona: { preset: id, ...presets[id].traits } }) }
  const slide = (k: string, v: number) => {
    setTraits((t) => ({ ...t, [k]: v }))
    clearTimeout(timer.current)
    timer.current = setTimeout(() => void a.save({ persona: { [k]: v } }), 350)
  }
  const preset = presets[p.preset]
  const sample = `Hi${a.settings.userName ? ' ' + a.settings.userName : ''}! I'm ${a.settings.botName}. ${preset ? preset.style.replace(/ \(.*\)$/, '') : ''}`.slice(0, 200)
  return (
    <>
      <Card>
        <Kicker left="Choose a personality" right={`${Object.keys(presets).length} presets`} />
        <div className="personality-grid">
          {Object.entries(presets).map(([id, pr]) => (
            <button key={id} className={`persona ${p.preset === id ? 'selected' : ''}`} onClick={() => choose(id)} title={pr.blurb}><span>{pr.label.slice(0, 1)}</span>{pr.label}</button>
          ))}
        </div>
        {preset && <p className="persona-blurb">{preset.blurb}</p>}
      </Card>
      <Card>
        <Kicker left="Fine-tune the balance" right="Applies to every reply" />
        {TRAITS.map(([k, label]) => (
          <label className="range-row" key={k}><span>{label}<b>{val(k)}%</b></span>
            <input type="range" min={0} max={100} value={val(k)} onChange={(e) => slide(k, Number(e.target.value))} aria-label={label} /></label>
        ))}
        <div className="control-footer"><small>Tone only. Personality never changes permissions or safety rules.</small>
          <Button onClick={() => choose(p.preset)}>Reset to preset</Button></div>
      </Card>
      <Card>
        <Kicker left="Your own style notes" right={`${custom.length}/400`} />
        <textarea className="edit-area" aria-label="Custom style notes" rows={3} maxLength={400} value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="e.g. Call me boss. Keep answers under three sentences. Explain electronics at an engineering level." />
        <div className="control-footer"><small>Plain text about tone and wording.</small>
          <Button primary disabled={custom === p.custom} onClick={() => void a.save({ persona: { custom } }, false)}>Save notes</Button></div>
      </Card>
      <Card>
        <Kicker left="Meet your assistant" right="Preview" />
        <div className="persona-preview"><Companion compact state={a.orb} /><p>“{sample}”</p>
          <Button onClick={() => void a.speak(sample)}><Icon name="Speaker" size={12} /> Preview voice</Button></div>
        <SettingRow title="Companion style" hint="The orb, or your avatar (Bolt / Nova) from Settings">
          <div className="seg">{(['orb', 'avatar'] as const).map((c) => <button key={c} className={a.settings.desktop.companion === c ? 'on' : ''} onClick={() => a.save({ desktop: { companion: c } })}>{c === 'orb' ? 'Orb' : 'Avatar'}</button>)}</div>
        </SettingRow>
        <SettingRow title="Speak replies out loud"><Toggle label="Speak replies" on={a.settings.pet.speakReplies} onChange={(v) => a.save({ pet: { speakReplies: v } })} /></SettingRow>
      </Card>
    </>
  )
}

// ───────── Providers ─────────
// Every model Helix can talk to, in one card: which provider comes first, which
// ones have a key, and a test button that proves a key works before you rely on
// it. Keys are write-only: they go to .env and are never shown again.
function Providers() {
  const a = useApp()
  const [summary, setSummary] = useState<ProviderSummary | null>(null)
  const [draft, setDraft] = useState<Partial<Record<ProviderId, string>>>({})
  const [baseUrl, setBaseUrl] = useState('')
  const [customModel, setCustomModel] = useState('')
  const [busy, setBusy] = useState('')
  const [results, setResults] = useState<Partial<Record<ProviderId, { ok: boolean; text: string }>>>({})

  const load = useCallback(() => hx().providersStatus().then((r) => { if (r?.success) setSummary(r.summary) }).catch(() => { /* keep the last view */ }), [])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (!summary) return
    setBaseUrl(summary.customBaseUrl)
    setCustomModel(summary.customModel)
  }, [summary?.customBaseUrl, summary?.customModel])

  const saveKey = async (id: ProviderId, value: string) => {
    setBusy(id)
    const r = await hx().providerSetKey(id, value)
    setBusy('')
    if (!r?.success) { a.toast(r?.error || 'Could not save that key', 'error'); return }
    setDraft((d) => ({ ...d, [id]: '' }))
    setResults((prev) => ({ ...prev, [id]: { ok: r.configured ?? false, text: r.configured ? `Saved to ${r.env}` : 'Key removed' } }))
    a.toast(r.configured ? `${id} key saved to .env` : `${id} key removed`, 'ok')
    void load()
  }

  const test = async (id: ProviderId) => {
    setBusy(id)
    setResults((prev) => ({ ...prev, [id]: { ok: true, text: 'Testing…' } }))
    const r = await hx().providerTest(id)
    setBusy('')
    setResults((prev) => ({ ...prev, [id]: r?.success ? { ok: true, text: `Answered in ${r.ms} ms with ${r.model}` } : { ok: false, text: r?.error || 'No answer' } }))
  }

  const move = (id: ProviderId, delta: number) => {
    if (!summary) return
    const order = [...summary.order]
    const at = order.indexOf(id)
    const to = at + delta
    if (at < 0 || to < 0 || to >= order.length) return
    order.splice(to, 0, ...order.splice(at, 1))
    void a.save({ providers: { order } })
    setSummary({ ...summary, order })
  }

  const rows = summary?.providers || []
  return (
    <Card>
      <Kicker left="Providers" right={rows.filter((r) => r.configured).length ? `${rows.filter((r) => r.configured).length} connected` : 'None yet'} rightClass="cyan" />
      <p className="persona-blurb">Helix tries these in order and moves to the next one when a provider is rate-limited or unreachable. The only one with a key that also has the local model switched off is used; the local offline model is the last resort. Keys are written to <code>.env</code> next to Helix.</p>
      {rows.map((p, i) => (
        <div className="setting-row" key={p.id}>
          <div>
            <b>{i + 1}. {p.label} <span className="tag">{p.configured ? 'key set' : 'no key'}</span>{p.visionCapable ? <span className="tag">vision</span> : null}</b>
            <small>{p.id === 'custom' ? (p.usable ? `OpenAI-compatible endpoint · ${p.model || 'set a model'}` : 'Add a base URL below') : p.model || 'default model'}</small>
            <div className="ask-row">
              <input className="field" type="password" autoComplete="off" spellCheck={false} aria-label={`${p.label} key`}
                value={draft[p.id] || ''} placeholder={p.configured ? '•••••••• (saved) — paste a new key to replace' : 'Paste the key'}
                onChange={(e) => setDraft((d) => ({ ...d, [p.id]: e.target.value }))} onKeyDown={(e) => e.key === 'Enter' && void saveKey(p.id, draft[p.id] || '')} />
              <Button primary disabled={busy === p.id || !(draft[p.id] || '').trim()} onClick={() => void saveKey(p.id, draft[p.id] || '')}>Save key</Button>
              <Button disabled={busy === p.id} onClick={() => void test(p.id)}>Test</Button>
              {p.configured && <Button danger disabled={busy === p.id} onClick={() => void saveKey(p.id, '')}>Remove</Button>}
            </div>
            {results[p.id] && <small className={results[p.id]!.ok ? 'ok-text' : 'bad-text'}>{results[p.id]!.text}</small>}
          </div>
          <span className="strip-actions">
            <Button disabled={i === 0} onClick={() => move(p.id, -1)} aria-label={`Move ${p.label} up`}>↑</Button>
            <Button disabled={i === rows.length - 1} onClick={() => move(p.id, 1)} aria-label={`Move ${p.label} down`}>↓</Button>
          </span>
        </div>
      ))}
      <SettingRow title="Custom base URL" hint="Any OpenAI-compatible endpoint, e.g. https://api.example.com/v1">
        <input className="field" aria-label="Custom base URL" value={baseUrl} spellCheck={false} placeholder="https://…/v1"
          onChange={(e) => setBaseUrl(e.target.value)} onBlur={() => baseUrl !== (summary?.customBaseUrl || '') && void a.save({ providers: { customBaseUrl: baseUrl } }, false)} />
      </SettingRow>
      <SettingRow title="Custom model" hint="The model name that endpoint serves">
        <input className="field" aria-label="Custom model" value={customModel} spellCheck={false} placeholder="e.g. llama-3.3-70b"
          onChange={(e) => setCustomModel(e.target.value)} onBlur={() => customModel !== (summary?.customModel || '') && void a.save({ providers: { customModel } }, false)} />
      </SettingRow>
      <SettingRow title="Custom endpoint can read images" hint="Only turn this on when that model accepts image input">
        <Toggle label="Custom vision" on={!!summary?.customVision} onChange={(v) => a.save({ providers: { customVision: v } })} />
      </SettingRow>
    </Card>
  )
}

// ───────── System ─────────
function Meter({ label, value, text, tone = 'ok' }: { label: string; value: number; text: string; tone?: string }) {
  return <Card><strong className={`metric ${tone === 'warn' ? 'warn' : 'cyan'}`}>{text}</strong><span>{label}</span><div className="progress meter"><i style={{ width: `${Math.max(2, Math.min(100, value))}%` }} /></div></Card>
}

export function System() {
  const sys = useSystem(2000)
  const a = useApp()
  if (!sys) return <Card><Empty>Reading system status…</Empty></Card>
  const s = sys.snapshot, v = sys.services
  const memPct = Math.round((s.memory.used / s.memory.total) * 100)
  const diskPct = s.disk ? Math.round((s.disk.used / s.disk.total) * 100) : 0
  const providerText = v.model.useLocal ? 'local model'
    : v.model.provider || (v.model.ready.length ? v.model.ready.join(' → ') : 'no API key')
  const vads = v.voice.vad || { mode: '', detail: '' }
  const rows: { name: string; detail: string; state: 'ok' | 'warn' | 'off' }[] = [
    { name: 'Reasoning core', detail: `${v.model.model || 'model'} · ${providerText}`, state: v.model.ready.length || v.model.useLocal ? 'ok' : 'warn' },
    { name: 'Providers', detail: v.model.providers.map((p) => `${p.label}${p.configured ? ' ✓' : ' —'}`).join(' · '), state: v.model.ready.length ? 'ok' : 'warn' },
    { name: 'Local model', detail: v.local.running ? v.local.detail || 'Running' : 'Not running (optional)', state: v.local.running ? 'ok' : 'off' },
    { name: 'Voice synthesis', detail: v.voice.kokoro ? 'Kokoro ready' : 'Kokoro not installed, using the browser voice', state: v.voice.kokoro ? 'ok' : 'warn' },
    { name: 'Voice activity', detail: `${vads.mode || 'unknown'} · ${vads.detail || ''}`.trim(), state: String(vads.mode).startsWith('silero') ? 'ok' : 'warn' },
    { name: 'Speech recognition', detail: v.speech.whisper ? 'Whisper ready' : 'Whisper not found', state: v.speech.whisper ? 'ok' : 'warn' },
    { name: 'Vision pipeline', detail: !v.vision.allowed ? 'Turned off in Safety' : v.vision.key ? 'Ready' : 'Needs an API key', state: v.vision.allowed && v.vision.key ? 'ok' : v.vision.allowed ? 'warn' : 'off' },
    { name: 'Computer bridge', detail: v.computer.allowed ? `${v.computer.shell} tools allowed` : 'Turned off in Safety', state: v.computer.allowed ? 'ok' : 'off' },
    { name: 'Memory index', detail: `${v.memory.facts} fact${v.memory.facts === 1 ? '' : 's'} · ${v.sessions.count} conversation${v.sessions.count === 1 ? '' : 's'}`, state: 'ok' },
    { name: 'Reminders', detail: `${v.reminders.count} scheduled`, state: 'ok' },
  ]
  const problems = rows.filter((r) => r.state === 'warn').length
  return (
    <>
      <div className="metric-grid four">
        <Meter label="Processor" value={s.cpu} text={`${s.cpu}%`} tone={s.cpu > 85 ? 'warn' : 'ok'} />
        <Meter label={`Memory · ${fmtBytes(s.memory.used)} of ${fmtBytes(s.memory.total)}`} value={memPct} text={`${memPct}%`} tone={memPct > 90 ? 'warn' : 'ok'} />
        <Meter label={s.disk ? `Disk · ${fmtBytes(s.disk.free)} free` : 'Disk'} value={diskPct} text={s.disk ? `${diskPct}%` : 'n/a'} tone={diskPct > 92 ? 'warn' : 'ok'} />
        <Card><strong className="metric cyan">{sys.runtime.lastMs ? `${(sys.runtime.lastMs / 1000).toFixed(1)} s` : '—'}</strong><span>Last reply time</span><small className="metric-sub">{sys.runtime.requests} request{sys.runtime.requests === 1 ? '' : 's'} this run</small></Card>
      </div>
      <Card>
        <Kicker left="Live services" right={problems ? `${problems} need attention` : 'All operational'} rightClass={problems ? '' : 'live'} />
        {rows.map((r) => (
          <div className="service-row" key={r.name}><span className={`status-pulse ${r.state}`} /><b>{r.name}</b><small>{r.detail}</small><span className={`svc-state ${r.state}`}>{r.state === 'ok' ? 'OK' : r.state === 'warn' ? 'Check' : 'Off'}</span></div>
        ))}
        {sys.runtime.lastError && <div className="inline-error">Last error: {sys.runtime.lastError}</div>}
      </Card>
      <Card>
        <Kicker left="This PC" right={s.host} />
        <div className="kv"><span>Processor</span><b>{s.cpuModel} · {s.cpuCount} threads</b><span>System</span><b>{s.platform}</b><span>Uptime</span><b>{fmtDuration(s.uptime)}</b><span>Network</span><b>{s.network ? 'Connected' : 'No connection'}</b><span>Helix memory use</span><b>{fmtBytes(s.appMemory)}</b>{a.about && <><span>Helix</span><b>v{a.about.version}</b></>}</div>
      </Card>
    </>
  )
}

// ───────── Settings ─────────
export function SettingsPage() {
  const a = useApp()
  const s = a.settings
  const [model, setModel] = useState(s.model)
  const [vision, setVision] = useState(s.visionModel)
  const [name, setName] = useState(s.userName)
  const [bot, setBot] = useState(s.botName)
  const [sizes, setSizes] = useState<Record<string, number>>({})
  const [zoom, setZoom] = useState(s.ui.desktopZoom)
  useEffect(() => { setModel(s.model); setVision(s.visionModel); setName(s.userName); setBot(s.botName) }, [s.model, s.visionModel, s.userName, s.botName])
  const loadSizes = useCallback(() => hx().desktopStorage().then((r) => r?.success && setSizes(r.sizes)), [])
  useEffect(() => { void loadSizes() }, [loadSizes])
  const blur = (key: string, value: string, current: string) => { if (value !== current) void a.save({ [key]: value }, false) }
  return (
    <div className="settings-grid two">
      <Card>
        <Kicker left="Model & connection" right={s.useLocalLlm ? 'Local' : 'Cloud'} />
        <SettingRow title="Chat model" hint="Used for answers and tool calls"><input className="field" aria-label="Chat model" value={model} onChange={(e) => setModel(e.target.value)} onBlur={() => blur('model', model, s.model)} spellCheck={false} /></SettingRow>
        <SettingRow title="Vision model" hint="Used when Helix looks at your screen"><input className="field" aria-label="Vision model" value={vision} onChange={(e) => setVision(e.target.value)} onBlur={() => blur('visionModel', vision, s.visionModel)} spellCheck={false} /></SettingRow>
        <SettingRow title="Use the local model" hint="Prefer the offline llama.cpp model; the cloud providers stay as backup"><Toggle label="Use local model" on={s.useLocalLlm} onChange={(v) => a.save({ useLocalLlm: v })} /></SettingRow>
        <SettingRow title="Keys" hint="Set and test them in the Providers card below"><span className="keys">{(['mistral', 'openrouter', 'custom'] as ProviderId[]).map((id) => <span key={id} className={`pill ${a.keys[id] ? 'ok' : 'bad'}`}>{a.options?.providerLabels?.[id] || id} {a.keys[id] ? 'set' : 'missing'}</span>)}</span></SettingRow>
      </Card>
      <Providers />
      <Card>
        <Kicker left="Long tasks" right="How far Helix keeps going" />
        <SettingRow title="Steps per task" hint="How many tool steps one request may take before the task is saved and paused">
          <select className="field" aria-label="Steps per task" value={s.agent.maxSteps} onChange={(e) => a.save({ agent: { maxSteps: Number(e.target.value) } })}>
            {[8, 12, 20, 30, 40].map((n) => <option key={n} value={n}>{n} steps</option>)}
          </select>
        </SettingRow>
        <SettingRow title="Save unfinished tasks" hint="Keep the work so it can carry on later, from the Tasks page"><Toggle label="Save unfinished tasks" on={s.agent.persistRuns} onChange={(v) => a.save({ agent: { persistRuns: v } })} /></SettingRow>
        <SettingRow title="Speak replies as they are written" hint="Streaming: the first sentence is spoken while the rest is still being generated"><Toggle label="Stream replies" on={s.voice.streamReplies} onChange={(v) => a.save({ voice: { streamReplies: v } })} /></SettingRow>
        <SettingRow title="Trim silence from speech" hint="Cut the quiet lead-in and tail from each spoken clip"><Toggle label="Trim silence" on={s.voice.trimSilence} onChange={(v) => a.save({ voice: { trimSilence: v } })} /></SettingRow>
      </Card>
      <Card>
        <Kicker left="Voice & appearance" right="Live" />
        <SettingRow title="Speaking voice"><select className="field" aria-label="Speaking voice" value={s.voice.kokoroVoice} onChange={(e) => a.save({ voice: { kokoroVoice: e.target.value } })}>{(a.options?.voices || []).map((v) => <option key={v}>{v}</option>)}</select></SettingRow>
        <SettingRow title="Spoken responses"><Toggle label="Spoken responses" on={s.pet.speakReplies} onChange={(v) => a.save({ pet: { speakReplies: v } })} /></SettingRow>
        <SettingRow title="Avatar" hint="Also used by the desktop bot"><select className="field" aria-label="Avatar" value={s.avatar} onChange={(e) => a.save({ avatar: e.target.value })}>{(a.options?.avatars || []).map((v) => <option key={v} value={v}>{a.options?.avatarLabels?.[v] || v}</option>)}</select></SettingRow>
        <SettingRow title="Interface size" hint={`${Math.round(zoom * 100)}%`}><input type="range" min={0.9} max={1.8} step={0.05} value={zoom} aria-label="Interface size" onChange={(e) => setZoom(Number(e.target.value))} onMouseUp={() => void a.save({ ui: { desktopZoom: zoom } })} onKeyUp={() => void a.save({ ui: { desktopZoom: zoom } })} /></SettingRow>
        <SettingRow title="Reduce motion" hint="Calmer animation"><Toggle label="Reduce motion" on={s.ui.reduceMotion} onChange={(v) => a.save({ ui: { reduceMotion: v } })} /></SettingRow>
        <SettingRow title="Theme" hint="Light, dark, or follow Windows"><select className="field" aria-label="Theme" value={s.ui.theme} onChange={(e) => a.save({ ui: { theme: e.target.value } })}><option value="dark">Dark</option><option value="light">Light</option><option value="auto">Match Windows</option></select></SettingRow>
        <SettingRow title="Try a mood on the desktop bot" hint="Shows the expression on the small avatar for a moment"><span className="chips-inline">{['happy', 'thinking', 'excited', 'listening', 'working', 'done', 'confused', 'error', 'sleepy'].map((m) => <button className="chip" key={m} onClick={() => void hx().petPreview(m)}>{m}</button>)}</span></SettingRow>
        <SettingRow title="Welcome tour" hint="Run the first-time setup again"><Button onClick={() => void a.save({ ui: { onboarded: false } })}>Run setup</Button></SettingRow>
      </Card>
      <Card>
        <Kicker left="Profile & startup" right="This PC" />
        <SettingRow title="Your name" hint="How Helix greets you"><input className="field" aria-label="Your name" value={name} placeholder="Optional" onChange={(e) => setName(e.target.value)} onBlur={() => blur('userName', name, s.userName)} /></SettingRow>
        <SettingRow title="Assistant name"><input className="field" aria-label="Assistant name" value={bot} onChange={(e) => setBot(e.target.value)} onBlur={() => blur('botName', bot, s.botName)} /></SettingRow>
        <SettingRow title="Open this desktop when Helix starts"><Toggle label="Open desktop on start" on={s.startup.openDesktop} onChange={(v) => a.save({ startup: { openDesktop: v } })} /></SettingRow>
        <SettingRow title="Start Helix when I sign in" hint="Windows only"><Toggle label="Launch at login" on={s.startup.launchAtLogin} onChange={(v) => a.save({ startup: { launchAtLogin: v } })} /></SettingRow>
        <SettingRow title="Keep the quick chat on top"><Toggle label="Quick chat always on top" on={s.ui.alwaysOnTop} onChange={(v) => a.save({ ui: { alwaysOnTop: v } })} /></SettingRow>
      </Card>
      <Card>
        <Kicker left="Storage & retention" right={fmtBytes(sizes.total || 0)} />
        <div className="kv"><span>Conversations</span><b>{fmtBytes(sizes.sessions || 0)}</b><span>Memory</span><b>{fmtBytes(sizes.memory || 0)}</b><span>Activity logs</span><b>{fmtBytes(sizes.logs || 0)}</b><span>Custom tools</span><b>{fmtBytes(sizes.tools || 0)}</b></div>
        <SettingRow title="Keep activity logs for" hint="Older entries are removed automatically">
          <select className="field" aria-label="Log retention" value={s.retention.logDays} onChange={(e) => a.save({ retention: { logDays: Number(e.target.value) } })}>
            <option value={7}>7 days</option><option value={30}>30 days</option><option value={90}>90 days</option><option value={0}>Forever</option>
          </select>
        </SettingRow>
        <div className="control-footer"><Button onClick={async () => { const r = await hx().desktopStorageClear('sessions'); if (r?.success) { a.toast('Conversations cleared', 'ok'); void loadSizes(); void a.refreshSessions() } }}>Clear conversations</Button>
          <Button onClick={async () => { const r = await hx().desktopStorageClear('logs'); if (r?.success) { a.toast('Logs cleared', 'ok'); void loadSizes() } }}>Clear logs</Button>
          <Button onClick={() => void hx().openDataFolder()}>Open data folder</Button></div>
      </Card>
    </div>
  )
}

// ───────── Safety ─────────
export function Safety() {
  const a = useApp()
  const p = a.settings.permissions
  const [audit, setAudit] = useState<AuditRow[]>([])
  const [tools, setTools] = useState<ToolInfo[]>([])
  const load = useCallback(() => { hx().auditRecent().then(setAudit).catch(() => {}); hx().toolsList().then(setTools).catch(() => {}) }, [])
  useEffect(() => { load(); const id = setInterval(load, 5000); return () => clearInterval(id) }, [load])
  const outcome = (r: AuditRow) => (r.decision === 'deny' ? ['deny', 'Blocked'] : r.decision === 'confirm' ? (r.approved ? ['allow', r.always ? 'You allowed (always)' : 'You allowed'] : ['deny', 'You declined']) : ['allow', 'Ran automatically'])
  return (
    <div className="settings-grid two">
      <Card>
        <Kicker left="Permissions" right="Protected" />
        <SettingRow title="Microphone" hint="Voice sessions and the wake phrase"><Toggle label="Microphone" on={p.microphone} onChange={(v) => a.save({ permissions: { microphone: v } })} /></SettingRow>
        <SettingRow title="Screen vision" hint="Capture and analyze your screen"><Toggle label="Screen vision" on={p.screen} onChange={(v) => a.save({ permissions: { screen: v } })} /></SettingRow>
        <SettingRow title="Camera" hint="Only when you press Start on the Vision page. Off until you allow it"><Toggle label="Camera" on={p.camera} onChange={(v) => a.save({ permissions: { camera: v } })} /></SettingRow>
        <SettingRow title="Ambient awareness" hint="Which window is in front, and for how long, so Helix knows what you are working on. Off until you allow it"><Toggle label="Ambient awareness" on={p.awareness} onChange={(v) => a.save({ permissions: { awareness: v } })} /></SettingRow>
        <SettingRow title="File access" hint="Read or write files, browse files"><Toggle label="File access" on={p.files} onChange={(v) => a.save({ permissions: { files: v } })} /></SettingRow>
        <SettingRow title="Computer control" hint="Commands, apps, links, custom tools"><Toggle label="Computer control" on={p.computer} onChange={(v) => a.save({ permissions: { computer: v } })} /></SettingRow>
      </Card>
      <Card>
        <Kicker left="Safeguards" right="Always on" />
        <SettingRow title="Ask before every action" hint="Strict mode"><Toggle label="Strict mode" on={a.settings.safety.strict} onChange={(v) => a.save({ safety: { strict: v } })} /></SettingRow>
        <SettingRow title="Private session" hint="Nothing saved or learned"><Toggle label="Private session" on={a.settings.privacy.privateSession} onChange={(v) => a.save({ privacy: { privateSession: v } })} /></SettingRow>
        <SettingRow title="Show approvals inside this window" hint="Instead of a system dialog. The system dialog is the stronger choice, because nothing in a page can click it. Requests from other windows still use it"><Toggle label="Show approvals inside this window" on={a.settings.safety.inPageApprovals} onChange={(v) => a.save({ safety: { inPageApprovals: v } })} /></SettingRow>
        <div className="safeguards"><Icon name="Lock" size={14} /><span>Helix always asks before changing files, running code or unknown apps. Web pages and screen text can never give it orders. Disk formatting, obfuscated commands and download-and-run are blocked outright. Window titles are read only while ambient awareness is on, anything looking like a password or a key is stripped before Helix sees it, and the history stays in memory unless you ask for it to be written down.</span></div>
        <div className="control-footer"><small>If anything looks wrong:</small><Button danger onClick={a.stop}><Icon name="Stop" size={12} /> Stop everything now</Button></div>
      </Card>
      <Card className="wide">
        <Kicker left="Custom tools Helix made" right={`${tools.length}`} />
        {tools.length === 0 ? <Empty>None yet. If Helix writes a tool, you read and approve the code first.</Empty> : tools.map((t) => (
          <div className="setting-row" key={t.name}><div><b>{t.name} <span className="tag">{t.trusted ? 'runs without asking' : 'asks first'}</span></b><small>{t.description}</small></div>
            <span className="strip-actions">{t.trusted && <Button onClick={async () => { await hx().toolsUntrust(t.name); load() }}>Ask each time</Button>}
              <Button danger onClick={async () => { const r = await hx().toolsDelete(t.name); if (r?.success) { a.toast('Tool deleted', 'ok'); load() } }}>Delete</Button></span></div>
        ))}
      </Card>
      <Card className="wide">
        <Kicker left="Every consequential action" right="Newest first" />
        {audit.length === 0 ? <Empty>No actions recorded yet.</Empty> : audit.slice(0, 40).map((r, i) => {
          const [kind, label] = outcome(r)
          return <div className="audit-row" key={i}><span className={`dot ${kind}`} /><div><b>{r.tool}</b><small>{(r.args || '').slice(0, 120)}</small></div><span className={`audit-state ${kind}`}>{label}</span><small>{clock(r.ts)}</small></div>
        })}
      </Card>
    </div>
  )
}
