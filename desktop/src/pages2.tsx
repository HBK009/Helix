import { useCallback, useEffect, useMemo, useState } from 'react'
import { hx, type Fact, type FileEntry, type ProactiveLevel, type Routine, type SavedTask } from './bridge'
import { StepList } from './pages1'
import { clock, fmtBytes, fmtSpan, useApp, useAwareness } from './state'
import { Button, Card, ConfirmButton, Empty, Icon, Kicker, SettingRow, Toggle } from './ui'

// ───────── What Helix can see, and whether it may speak first ─────────
// Ambient awareness reads the title of the window in front. It is off until the user
// turns it on, and the sensor only runs while it is on. Nothing here can make Helix
// act: a line it says first is talk, and any doing still goes through an approval.
const LEVELS: [ProactiveLevel, string, string][] = [
  ['facts', 'Only facts', 'Just reminders and tasks it can point at. It never comments on your work.'],
  ['balanced', 'Balanced', 'Comments when a new window has been in front for about two minutes.'],
  ['chatty', 'Chatty', 'Speaks sooner and more often, up to the hourly limit.'],
]

function Awareness() {
  const a = useApp()
  const { awareness, proactive } = useAwareness(3000)
  const p = a.settings.proactive
  const pr = a.settings.permissions
  const s = awareness?.situation
  const [hours, setHours] = useState({ from: p.quietHours.from, to: p.quietHours.to })
  useEffect(() => { setHours({ from: p.quietHours.from, to: p.quietHours.to }) }, [p.quietHours.from, p.quietHours.to])
  const whyQuiet = Object.entries(proactive?.skips || {}).sort((x, y) => y[1] - x[1])[0]
  const saveHours = (next: { from: string; to: string }) => { if (next.from !== p.quietHours.from || next.to !== p.quietHours.to) void a.save({ proactive: { quietHours: next } }) }
  return (
    <>
      <Card>
        <Kicker left="What Helix can see" right={awareness?.running ? `Watching · ${awareness.ticks} samples` : pr.awareness ? 'Starting…' : 'Off'} rightClass={awareness?.running ? 'live' : ''} />
        <SettingRow title="Ambient awareness" hint="Reads the title of the window in front, so Helix knows what you are working on. Off until you turn it on">
          <Toggle label="Ambient awareness" on={pr.awareness} onChange={(v) => a.save({ permissions: { awareness: v } })} />
        </SettingRow>
        {pr.awareness && (
          <>
            <div className="kv">
              <span>In front right now</span><b>{s ? (s.title ? `${s.app} — ${s.title}` : s.app) : 'Nothing seen yet'}</b>
              <span>For</span><b>{s ? fmtSpan(s.focusSeconds) : '—'}</b>
              <span>Idle</span><b>{s ? (s.away ? 'Away' : fmtSpan(s.idleSeconds)) : '—'}</b>
              <span>Titles are</span><b>{awareness ? (awareness.persist ? 'written to awareness.log' : 'kept in memory only') : '—'}</b>
            </div>
            {awareness && awareness.recent.length > 0 && (
              <div className="task-list">
                {awareness.recent.slice(-6).reverse().map((e, i) => (
                  <div className="task-row" key={`${e.since}-${i}`}>
                    <span className="task-check"><Icon name="Clock" size={13} /></span>
                    <div className="task-info"><div><b>{e.title || e.app}</b><span>{e.app} · {fmtSpan(e.seconds)} · {clock(e.since)}</span></div></div>
                  </div>
                ))}
              </div>
            )}
            <SettingRow title="Keep this history for" hint="How far back the in-memory timeline reaches. It is dropped when Helix quits">
              <select className="field" aria-label="Timeline length" value={a.settings.awareness.timelineMinutes} onChange={(e) => a.save({ awareness: { timelineMinutes: Number(e.target.value) } })}>
                {[15, 30, 60, 120, 240, 480].map((n) => <option key={n} value={n}>{n} minutes</option>)}
              </select>
            </SettingRow>
            <SettingRow title="Write the timeline to disk" hint="Off keeps it in memory, gone when Helix quits. On writes data/awareness.log, trimmed by the log retention setting">
              <Toggle label="Write the timeline" on={a.settings.awareness.persist} onChange={(v) => a.save({ awareness: { persist: v } })} />
            </SettingRow>
          </>
        )}
        {awareness?.lastError && <div className="inline-error">{awareness.lastError}</div>}
      </Card>
      <Card>
        <Kicker left="Speaking first" right={proactive?.enabled ? (proactive.quietNow ? 'Quiet hours' : `${proactive.spokenLastHour}/${proactive.maxPerHour} this hour`) : 'Off'} rightClass={proactive?.enabled && !proactive.quietNow ? 'cyan' : ''} />
        <SettingRow title="Let Helix speak first" hint="One short line when it notices something worth saying. It cannot act on its own: a line is talk, never a change to your PC">
          <Toggle label="Speak first" on={p.enabled} onChange={(v) => a.save({ proactive: { enabled: v } })} />
        </SettingRow>
        {!pr.awareness && p.enabled && <div className="inline-error">Ambient awareness is off, so there is nothing for it to notice.</div>}
        <SettingRow title="How talkative" hint={LEVELS.find(([id]) => id === p.level)?.[2]}>
          <div className="seg">
            {LEVELS.map(([id, text]) => <button key={id} className={p.level === id ? 'on' : ''} onClick={() => a.save({ proactive: { level: id } })}>{text}</button>)}
          </div>
        </SettingRow>
        <SettingRow title="At most per hour">
          <select className="field" aria-label="Lines per hour" value={p.maxPerHour} onChange={(e) => a.save({ proactive: { maxPerHour: Number(e.target.value) } })}>
            {[1, 2, 3, 6, 12].map((n) => <option key={n} value={n}>{n} an hour</option>)}
          </select>
        </SettingRow>
        <SettingRow title="Wait between lines">
          <select className="field" aria-label="Minimum gap" value={p.minGapMinutes} onChange={(e) => a.save({ proactive: { minGapMinutes: Number(e.target.value) } })}>
            {[1, 5, 15, 30, 60].map((n) => <option key={n} value={n}>{n} minute{n === 1 ? '' : 's'}</option>)}
          </select>
        </SettingRow>
        <SettingRow title="Quiet hours" hint="Silent between these times, 24-hour. Set both the same to switch quiet hours off">
          <span className="chips-inline">
            <input className="field when" aria-label="Quiet from" value={hours.from} spellCheck={false}
              onChange={(e) => setHours((h) => ({ ...h, from: e.target.value }))} onBlur={() => saveHours(hours)} />
            <input className="field when" aria-label="Quiet until" value={hours.to} spellCheck={false}
              onChange={(e) => setHours((h) => ({ ...h, to: e.target.value }))} onBlur={() => saveHours(hours)} />
          </span>
        </SettingRow>
        <SettingRow title="Read it out loud" hint="Spoken in the desktop; otherwise it only appears in the chat">
          <Toggle label="Read lines out loud" on={p.speak} onChange={(v) => a.save({ proactive: { speak: v } })} />
        </SettingRow>
        {proactive?.lastText && <p className="persona-blurb">Last line: “{proactive.lastText}”</p>}
        {proactive?.enabled && whyQuiet && !proactive.quietNow && <div className="safeguards"><Icon name="Lock" size={14} /><span>Staying quiet right now because: {whyQuiet[0]}.</span></div>}
        {proactive?.lastError && <div className="inline-error">{proactive.lastError}</div>}
      </Card>
    </>
  )
}

// ───────── Computer Control ─────────
export function ComputerControl() {
  const a = useApp()
  const p = a.settings.permissions
  const steps = [...a.activity].reverse().slice(0, 30)
  return (
    <>
      <Card>
        <Kicker left="What Helix may do" right="You decide" />
        <SettingRow title="Computer control" hint="Run commands, open apps and links, use custom tools"><Toggle label="Computer control" on={p.computer} onChange={(v) => a.save({ permissions: { computer: v } })} /></SettingRow>
        <SettingRow title="File access" hint="Read and write files, browse the Files page"><Toggle label="File access" on={p.files} onChange={(v) => a.save({ permissions: { files: v } })} /></SettingRow>
        <SettingRow title="Screen vision" hint="Look at your screen when you ask"><Toggle label="Screen vision" on={p.screen} onChange={(v) => a.save({ permissions: { screen: v } })} /></SettingRow>
        <SettingRow title="Ask before every action" hint="Strict mode: even routine actions need a yes"><Toggle label="Strict mode" on={a.settings.safety.strict} onChange={(v) => a.save({ safety: { strict: v } })} /></SettingRow>
      </Card>
      <Card>
        <Kicker left="Action timeline" right={a.running ? 'Running now' : `${steps.length} recent`} rightClass={a.running ? 'live' : ''} />
        {steps.length === 0 ? <Empty>No actions yet. When Helix uses a tool, every step shows up here as it happens.</Empty> : <StepList steps={steps} />}
        <div className="control-footer">
          <small>Approvals appear as a system dialog, so nothing on this page can approve itself.</small>
          <Button danger disabled={!a.running} onClick={a.stop}><Icon name="Stop" size={12} /> Stop current task</Button>
        </div>
      </Card>
      <Awareness />
    </>
  )
}

// ───────── Tasks ─────────
const dur = (r: { startedAt: number; endedAt?: number }) => { const s = Math.round(((r.endedAt || Date.now()) - r.startedAt) / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s` }

export function Tasks() {
  const a = useApp()
  const [routines, setRoutines] = useState<Routine[]>([])
  const [task, setTask] = useState('')
  const [when, setWhen] = useState('')
  const load = useCallback(() => hx().routineList().then((r) => r?.success && setRoutines(r.routines)), [])
  useEffect(() => { void load(); const id = setInterval(load, 8000); return () => clearInterval(id) }, [load])
  const add = async () => {
    if (!task.trim() || !when.trim()) { a.toast('Add what to do and when, e.g. "in 10 minutes"', 'error'); return }
    const r = await hx().routineAdd(task.trim(), when.trim())
    if (r?.success) { setTask(''); setWhen(''); a.toast('Reminder set', 'ok'); void load() } else a.toast(r?.error || 'Could not set that reminder', 'error')
  }
  const pending = routines.filter((r) => !r.fired)
  return (
    <>
      <Card>
        <Kicker left="Reminders & routines" right={`${pending.length} scheduled`} rightClass="cyan" />
        <div className="ask-row">
          <input aria-label="Reminder" value={task} onChange={(e) => setTask(e.target.value)} placeholder="Remind me to…" />
          <input aria-label="When" className="when" value={when} onChange={(e) => setWhen(e.target.value)} placeholder="in 10 minutes · at 15:30 · tomorrow at 9am" onKeyDown={(e) => e.key === 'Enter' && void add()} />
          <Button primary onClick={() => void add()}><Icon name="Plus" size={13} /> Add</Button>
        </div>
        <div className="task-list">
          {routines.length === 0 && <Empty>Nothing scheduled. You can also just tell Helix, “remind me in an hour”.</Empty>}
          {routines.map((r) => (
            <div className="task-row" key={r.id}>
              <span className={`task-check ${r.fired ? 'complete' : ''}`}><Icon name={r.fired ? 'Check' : 'Clock'} size={13} /></span>
              <div className="task-info"><div><b>{r.label || r.task}</b><span>{r.fired ? 'Done' : r.fireAtLabel}</span></div></div>
              <button className="icon-btn" aria-label={`Remove ${r.label}`} onClick={async () => { await hx().routineRemove(r.id); void load() }}><Icon name="Trash" size={14} /></button>
            </div>
          ))}
        </div>
      </Card>
      <SavedTasks />
      <Card>
        <Kicker left="Recent runs" right={a.running ? 'Working…' : `${a.runs.length} this session`} rightClass={a.running ? 'live' : ''} />
        <div className="task-list">
          {a.runs.length === 0 && <Empty>Requests you make appear here with their steps and timing.</Empty>}
          {a.runs.map((r) => (
            <div className="task-row" key={r.id}>
              <span className={`task-check ${r.status === 'done' ? 'complete' : r.status === 'error' || r.status === 'stopped' ? 'bad' : ''}`}><Icon name={r.status === 'done' ? 'Check' : r.status === 'running' ? 'Spark' : 'Stop'} size={13} /></span>
              <div className="task-info"><div><b>{r.prompt.slice(0, 70)}</b><span>{r.status === 'running' ? 'In progress' : r.status === 'done' ? 'Complete' : r.status === 'stopped' ? 'Stopped' : 'Failed'} · {r.steps} step{r.steps === 1 ? '' : 's'} · {dur(r)}</span></div>
                <div className={`progress ${r.status === 'running' ? 'indeterminate' : ''}`}><i style={{ width: r.status === 'running' ? '40%' : '100%' }} /></div></div>
              <strong>{clock(r.startedAt)}</strong>
            </div>
          ))}
        </div>
      </Card>
    </>
  )
}

// ───────── Long tasks Helix saved ─────────
// A request that needed more steps than one turn allows is written down with the
// work already done. This is where it comes back to life.
const PLAN_MARK: Record<string, string> = { done: '✓', doing: '▸', blocked: '!', pending: '·' }

function SavedTasks() {
  const a = useApp()
  const [tasks, setTasks] = useState<SavedTask[]>([])
  const [busy, setBusy] = useState('')
  const load = useCallback(() => hx().tasksList().then((r) => r?.success && setTasks(r.tasks)).catch(() => { /* keep the last view */ }), [])
  useEffect(() => { void load(); const id = setInterval(load, 6000); return () => clearInterval(id) }, [load])

  const resume = async (t: SavedTask) => {
    setBusy(t.id)
    const r = await hx().tasksResume(t.id)
    setBusy('')
    void load()
    if (!r?.success) { a.toast(r?.error || 'Could not continue that task', 'error'); return }
    a.setPage('Chat')
    a.toast(r.result?.paused ? 'Still not finished — saved again' : 'Finished it', 'ok')
  }

  const open = tasks.filter((t) => t.resumable)
  if (!tasks.length) {
    return (
      <Card>
        <Kicker left="Saved tasks" right="Long-horizon work" />
        <Empty>Nothing saved. When a request needs more steps than one turn allows, Helix writes down what it has done and the task shows up here to carry on.</Empty>
      </Card>
    )
  }
  return (
    <Card>
      <Kicker left="Saved tasks" right={open.length ? `${open.length} can continue` : 'All finished'} rightClass={open.length ? 'cyan' : ''} />
      <div className="task-list">
        {tasks.map((t) => (
          <div className="task-row" key={t.id}>
            <span className={`task-check ${t.status === 'done' ? 'complete' : t.resumable ? '' : 'bad'}`}><Icon name={t.status === 'done' ? 'Check' : t.resumable ? 'Clock' : 'Stop'} size={13} /></span>
            <div className="task-info">
              <div><b>{t.prompt.slice(0, 80) || 'Task'}</b><span>{t.status === 'paused' ? `Paused after ${t.turns} steps` : t.status === 'running' ? 'Working now' : t.status === 'done' ? 'Complete' : t.status} {t.steps ? `· ${t.steps} tool step${t.steps === 1 ? '' : 's'}` : ''}{t.resumeCount ? ` · continued ${t.resumeCount}×` : ''}</span></div>
              {t.plan && (
                <div className="plan">
                  <small>{t.plan.goal} — {t.plan.done}/{t.plan.total} steps done</small>
                  {t.plan.steps.map((s, i) => <small key={i} className={`plan-step ${s.status}`}>{PLAN_MARK[s.status] || '·'} {s.step}</small>)}
                </div>
              )}
              {t.note && <small>{t.note}</small>}
              {t.text && t.status === 'done' && <small>{t.text.slice(0, 160)}</small>}
              <span className="strip-actions">
                {t.resumable && <Button primary disabled={busy === t.id || a.running} onClick={() => void resume(t)}>{busy === t.id ? 'Working…' : 'Continue'}</Button>}
                {t.resumable && <Button disabled={busy === t.id} onClick={async () => { await hx().tasksCancel(t.id); void load() }}>Mark stopped</Button>}
                <Button danger onClick={async () => { await hx().tasksDelete(t.id); void load() }}>Forget</Button>
              </span>
            </div>
            <strong>{clock(t.updatedAt)}</strong>
          </div>
        ))}
      </div>
      <div className="control-footer"><small>Unfinished tasks keep the conversation they were working from, so continuing picks up mid-task.</small>
        <Button onClick={async () => { const r = await hx().tasksClearFinished(); if (r?.success) { a.toast(`Removed ${r.cleared} finished task${r.cleared === 1 ? '' : 's'}`, 'ok'); void load() } }}>Clear finished</Button></div>
    </Card>
  )
}

// ───────── Memory ─────────
export function Memory() {
  const a = useApp()
  const [facts, setFacts] = useState<Fact[]>([])
  const [q, setQ] = useState('')
  const [cat, setCat] = useState('all')
  const [sel, setSel] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [adding, setAdding] = useState('')
  const load = useCallback(() => hx().memoryList().then(setFacts).catch(() => {}), [])
  useEffect(() => { void load(); const id = setInterval(load, 6000); return () => clearInterval(id) }, [load])
  const cats = useMemo(() => { const m: Record<string, number> = {}; facts.forEach((f) => { m[f.category] = (m[f.category] || 0) + 1 }); return m }, [facts])
  const shown = facts.filter((f) => (cat === 'all' || f.category === cat) && f.fact.toLowerCase().includes(q.toLowerCase()))
  const current = facts.find((f) => f.id === sel) || null
  useEffect(() => { setDraft(current?.fact || '') }, [current?.id, current?.fact])
  const add = async () => { const r = await hx().memoryAdd(adding); if (r?.success) { setAdding(''); a.toast('Remembered', 'ok'); void load() } else a.toast(r?.error || 'Could not save that', 'error') }
  return (
    <>
      <Card>
        <div className="search"><Icon name="Search" size={16} /><input aria-label="Search memories" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search what I remember…" /></div>
        <div className="chip-row">
          <button className={`chip ${cat === 'all' ? 'selected' : ''}`} onClick={() => setCat('all')}>All {facts.length}</button>
          {Object.entries(cats).map(([c, n]) => <button key={c} className={`chip ${cat === c ? 'selected' : ''}`} onClick={() => setCat(c)}>{c[0].toUpperCase() + c.slice(1)} {n}</button>)}
        </div>
        <div className="memory-list">
          {shown.length === 0 && <Empty>{facts.length ? 'Nothing matches.' : 'Nothing remembered yet. Helix learns lasting things as you chat, or tell it “remember that…”.'}</Empty>}
          {shown.map((f) => (
            <div key={f.id} className={`memory-row ${sel === f.id ? 'active' : ''}`} onClick={() => setSel(f.id)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setSel(f.id)}>
              <Icon name="Memory" size={16} /><div><b>{f.fact}</b><small>{f.category} · {f.source === 'explicit' ? 'you asked me to remember this' : f.source === 'auto' ? 'learned automatically' : f.source}{f.seen > 1 ? ` · seen ${f.seen}×` : ''}</small></div>
            </div>
          ))}
        </div>
        <div className="ask-row">
          <input aria-label="Add a memory" value={adding} onChange={(e) => setAdding(e.target.value)} placeholder="Add something for me to remember…" onKeyDown={(e) => e.key === 'Enter' && void add()} />
          <Button primary onClick={() => void add()}><Icon name="Plus" size={13} /> Add</Button>
        </div>
      </Card>
      {current && (
        <Card>
          <Kicker left="Selected memory" right={current.category} />
          <textarea className="edit-area" aria-label="Edit memory" value={draft} onChange={(e) => setDraft(e.target.value)} rows={3} />
          <div className="control-footer">
            <small>Edits and removals take effect immediately.</small>
            <span className="strip-actions">
              <Button disabled={draft.trim() === current.fact} onClick={async () => { const r = await hx().memoryUpdate(current.id, draft); if (r?.success) { a.toast('Updated', 'ok'); void load() } else a.toast(r?.error || 'Could not update', 'error') }}><Icon name="Edit" size={12} /> Save</Button>
              <Button danger onClick={async () => { await hx().memoryForget(current.id); setSel(null); void load() }}><Icon name="Trash" size={12} /> Forget</Button>
            </span>
          </div>
        </Card>
      )}
      <Card>
        <Kicker left="You control the context" right="Privacy" />
        <SettingRow title="Learn about me automatically" hint="Lasting facts only, from what you say, never from web pages"><Toggle label="Learn automatically" on={a.settings.learning.enabled} onChange={(v) => a.save({ learning: { enabled: v } })} /></SettingRow>
        <SettingRow title="Private session" hint="Nothing from this session is saved or learned"><Toggle label="Private session" on={a.settings.privacy.privateSession} onChange={(v) => a.save({ privacy: { privateSession: v } })} /></SettingRow>
        <div className="control-footer">
          <Button onClick={async () => { const r = await hx().memoryExport(); if (r?.success) a.toast(`Exported ${r.count} memories`, 'ok') }}><Icon name="Download" size={12} /> Export</Button>
          <Button danger disabled={!facts.length} onClick={async () => { const r = await hx().memoryClear(); if (r?.success && r.cleared) { a.toast(`Forgot ${r.cleared} things`, 'ok'); setSel(null); void load() } }}>Forget everything</Button>
        </div>
      </Card>
    </>
  )
}

// ───────── Files ─────────
const sep = (p: string) => (p.includes('\\') ? '\\' : '/')
export function Files() {
  const a = useApp()
  const allowed = a.settings.permissions.files
  const [roots, setRoots] = useState<{ id: string; label: string; path: string }[]>([])
  const [dir, setDir] = useState<{ path: string; parent: string | null; entries: FileEntry[]; truncated?: boolean } | null>(null)
  const [error, setError] = useState('')
  const [picked, setPicked] = useState<FileEntry | null>(null)
  const [preview, setPreview] = useState<{ text?: string; previewable?: boolean; note?: string; truncated?: boolean } | null>(null)

  const open = useCallback(async (p: string) => {
    const r = await hx().filesList(p)
    if (r?.success && r.path) { setDir({ path: r.path, parent: r.parent ?? null, entries: r.entries || [], truncated: r.truncated }); setError(''); setPicked(null); setPreview(null) }
    else setError(r?.error || 'Could not open that folder.')
  }, [])
  useEffect(() => {
    if (!allowed) return
    hx().filesRoots().then((r) => { if (r?.success && r.roots) { setRoots(r.roots); if (r.roots[0]) void open(r.roots[0].path) } })
  }, [allowed, open])

  if (!allowed) return <Card><Empty>File access is turned off. You can turn it back on under <button className="link" onClick={() => a.setPage('Safety')}>Safety</button>.</Empty></Card>

  const choose = async (e: FileEntry) => {
    if (e.dir) { void open(e.path); return }
    setPicked(e)
    const r = await hx().filesPreview(e.path)
    setPreview(r?.success ? r : { note: r?.error })
  }
  const crumbs = dir ? dir.path.split(sep(dir.path)).filter(Boolean).slice(-3).join(` ${sep(dir.path)} `) : ''
  return (
    <>
      <Card>
        <Kicker left="Places" right="Browsing is read-only" />
        <div className="chip-row">{roots.map((r) => <button key={r.id} className={`chip ${dir?.path === r.path ? 'selected' : ''}`} onClick={() => void open(r.path)}><Icon name="Folder" size={11} /> {r.label}</button>)}</div>
        {error && <div className="inline-error">{error}</div>}
        {dir && (
          <>
            <div className="crumb"><button className="icon-btn" disabled={!dir.parent} aria-label="Up one folder" onClick={() => dir.parent && void open(dir.parent)}><Icon name="Up" size={14} /></button><span>{crumbs}</span></div>
            <div className="file-list">
              {dir.entries.length === 0 && <Empty>This folder is empty.</Empty>}
              {dir.entries.map((e) => (
                <button key={e.path} className={`file-row ${picked?.path === e.path ? 'active' : ''}`} onClick={() => void choose(e)} onDoubleClick={() => !e.dir && void hx().filesOpen(e.path).then((r) => !r?.success && a.toast(r?.error || 'Could not open it', 'error'))}>
                  <Icon name={e.dir ? 'Folder' : 'File'} size={16} /><b>{e.name}</b><small>{e.dir ? 'Folder' : fmtBytes(e.size)}</small><small>{new Date(e.mtime).toLocaleDateString()}</small>
                </button>
              ))}
              {dir.truncated && <Empty>Showing the first 400 items.</Empty>}
            </div>
          </>
        )}
      </Card>
      {picked && (
        <Card>
          <Kicker left={picked.name} right={fmtBytes(picked.size)} />
          {preview?.previewable ? <pre className="file-preview">{preview.text}{preview.truncated ? '\n…' : ''}</pre> : <Empty>{preview?.note || 'No preview for this file type.'}</Empty>}
          <div className="control-footer">
            <span className="strip-actions">
              <Button onClick={async () => { const r = await hx().filesOpen(picked.path); if (!r?.success) a.toast(r?.error || 'Could not open it', 'error') }}>Open</Button>
              <Button onClick={() => void hx().filesReveal(picked.path)}>Show in folder</Button>
            </span>
            <Button primary onClick={() => { a.setPage('Chat'); void a.send(`Summarize the file at ${picked.path}`) }}><Icon name="Spark" size={12} /> Ask Helix about this</Button>
          </div>
        </Card>
      )}
    </>
  )
}
