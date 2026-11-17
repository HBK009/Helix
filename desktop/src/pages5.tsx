import { useCallback, useEffect, useState } from 'react'
import { hx, type LibraryInfo, type PlaybookEntry, type SkillEntry } from './bridge'
import { useApp } from './state'
import { Button, Card, ConfirmButton, Empty, Icon, Kicker } from './ui'

// ───────── Skills & playbooks ─────────
// A skill is a file Helix can call: a .js module that runs, or a .txt of instructions.
// A playbook is a recipe it reads and follows, step by step. Both live on this PC as
// the user's own files, and this page is where they are written. Nothing here runs a
// skill: saving one only puts the file in place, and the first run still asks.

const NAME_RE = /^[a-z][a-z0-9_-]{2,39}$/

const PLAYBOOK_SAMPLE = `# Morning setup

1. Ask me what matters most today.
2. Open the windows that work needs.
3. Read back the reminders due before noon.
`

const SKILL_SAMPLE = `// Tell me what a skill does in this first comment: it becomes the tool description.
const input = process.stdin.read()
process.stdout.write(JSON.stringify({ ok: true, output: String(input).toUpperCase() }))
`

function Pill({ children, tone = '' }: { children: React.ReactNode; tone?: string }) {
  return <span className={`lib-pill ${tone}`}>{children}</span>
}

export function SkillsPage() {
  const a = useApp()
  const [tab, setTab] = useState<'skills' | 'playbooks'>('skills')
  const [library, setLibrary] = useState<LibraryInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [kind, setKind] = useState<'text' | 'js'>('text')
  const [body, setBody] = useState('')

  const refresh = useCallback(async () => {
    try { const r = await hx().libraryList(); if (r) setLibrary(r) } catch { /* the folder is not ready */ }
  }, [])
  useEffect(() => { void refresh() }, [refresh])

  const reset = () => { setEditing(null); setName(''); setKind('text'); setBody('') }

  const switchTab = (next: 'skills' | 'playbooks') => { setTab(next); reset() }

  const save = async () => {
    const clean = name.trim().toLowerCase().replace(/\s+/g, tab === 'skills' ? '_' : '-')
    if (!NAME_RE.test(clean)) { a.toast('A name is 3-40 characters: a letter first, then letters, digits, - and _', 'error'); return }
    setBusy(true)
    const r = tab === 'skills' ? await hx().skillSave(clean, kind, body) : await hx().playbookSave(clean, body)
    setBusy(false)
    if (!r?.success) { a.toast(r?.error || 'Could not save it', 'error'); return }
    a.toast(`${tab === 'skills' ? 'Skill' : 'Playbook'} saved`, 'ok')
    reset()
    await refresh()
  }

  const editSkill = async (entry: SkillEntry) => {
    const r = await hx().skillGet(entry.name)
    if (!r?.success) { a.toast(r?.error || 'Could not read that skill', 'error'); return }
    setTab('skills')
    setEditing(entry.name)
    setName(entry.name)
    setKind(r.kind === 'js' ? 'js' : 'text')
    setBody(r.text || '')
  }

  const editPlaybook = async (entry: PlaybookEntry) => {
    const r = await hx().playbookGet(entry.name)
    if (!r?.success) { a.toast(r?.error || 'Could not read that playbook', 'error'); return }
    setTab('playbooks')
    setEditing(entry.name)
    setName(entry.name)
    setBody(r.text || '')
  }

  const remove = async (target: string) => {
    const r = tab === 'skills' ? await hx().skillRemove(target) : await hx().playbookRemove(target)
    if (!r?.success) { if (!r?.cancelled) a.toast(r?.error || 'Could not delete it', 'error'); return }
    a.toast('Deleted', 'ok')
    if (editing === target) reset()
    await refresh()
  }

  const skills = library?.skills || []
  const playbooks = library?.playbooks || []
  const isNew = !editing

  return (
    <>
      <Card>
        <Kicker left="What Helix can use" right={`${skills.length} skill${skills.length === 1 ? '' : 's'} · ${playbooks.length} playbook${playbooks.length === 1 ? '' : 's'}`} />
        <div className="lib-tabs" role="tablist" aria-label="Skills and playbooks">
          <button role="tab" aria-selected={tab === 'skills'} className={tab === 'skills' ? 'on' : ''} onClick={() => switchTab('skills')}>
            <Icon name="Skills" size={14} /> Skills
          </button>
          <button role="tab" aria-selected={tab === 'playbooks'} className={tab === 'playbooks' ? 'on' : ''} onClick={() => switchTab('playbooks')}>
            <Icon name="Book" size={14} /> Playbooks
          </button>
        </div>
        <p className="lib-note">
          {tab === 'skills'
            ? 'A skill is a file Helix can call: plain instructions (.txt), or code that runs in its own process (.js). Saving one does not run it — the first call still asks you first.'
            : 'A playbook is your own recipe for something you do repeatedly. Helix reads it and follows the steps instead of inventing its own.'}
        </p>
      </Card>

      <Card>
        <Kicker left={editing ? `Editing ${editing}` : (tab === 'skills' ? 'New skill' : 'New playbook')} right={isNew ? undefined : <button className="link-btn" onClick={reset}>Start a different one</button>} />
        <div className="lib-form">
          <label className="lib-field"><span>Name</span>
            <input value={name} disabled={!!editing} placeholder={tab === 'skills' ? 'summarise_folder' : 'morning-setup'} onChange={(e) => setName(e.target.value)} spellCheck={false} />
          </label>
          {tab === 'skills' && (
            <label className="lib-field"><span>Kind</span>
              <select value={kind} disabled={!!editing} onChange={(e) => setKind(e.target.value === 'js' ? 'js' : 'text')}>
                <option value="text">Instructions (.txt)</option>
                <option value="js">JavaScript (.js)</option>
              </select>
            </label>
          )}
          <label className="lib-field wide"><span>{tab === 'skills' ? (kind === 'js' ? 'Code' : 'Instructions') : 'Playbook'}</span>
            <textarea
              className="edit-area"
              rows={tab === 'skills' && kind === 'js' ? 12 : 8}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              spellCheck={false}
              placeholder={tab === 'skills' ? (kind === 'js' ? SKILL_SAMPLE : 'Describe what to do, and how. Helix reads this whenever it uses the skill.') : PLAYBOOK_SAMPLE}
            />
          </label>
          <div className="lib-actions">
            <Button primary disabled={busy || !body.trim()} onClick={save}>{busy ? 'Saving…' : (editing ? 'Save changes' : 'Save')}</Button>
            {editing && <Button onClick={reset}>Cancel</Button>}
          </div>
        </div>
      </Card>

      <Card>
        <Kicker left={tab === 'skills' ? 'Skills' : 'Playbooks'} right={<Button onClick={() => void refresh()}>Refresh</Button>} />
        {tab === 'skills' && (skills.length === 0
          ? <Empty>No skills yet. Write one above, or put a .js or .txt file in the skills folder.</Empty>
          : skills.map((s) => (
            <div className="lib-row" key={s.name}>
              <div className="lib-main">
                <b>{s.name}</b>
                <small>{s.description || 'No description yet.'}</small>
                <div className="lib-tags">
                  <Pill tone="kind">{s.kind === 'js' ? 'JavaScript' : 'Instructions'}</Pill>
                  <Pill tone={s.kind === 'text' || s.trusted ? 'ok' : 'warn'}>{s.kind === 'text' ? 'nothing runs' : s.trusted ? 'runs without asking' : 'asks first'}</Pill>
                  <Pill>{Math.max(1, Math.round(s.chars / 1024))} KB</Pill>
                </div>
              </div>
              <div className="lib-row-actions">
                <Button onClick={() => void editSkill(s)}>Edit</Button>
                <ConfirmButton label="Delete" onConfirm={() => void remove(s.name)} />
              </div>
            </div>
          )))}
        {tab === 'playbooks' && (playbooks.length === 0
          ? <Empty>No playbooks yet. Write one above and Helix can follow it when you ask.</Empty>
          : playbooks.map((p) => (
            <div className="lib-row" key={p.name}>
              <div className="lib-main">
                <b>{p.name}</b>
                <small>{p.description || 'No description yet.'}</small>
                <div className="lib-tags">
                  <Pill tone="kind">{p.steps} step{p.steps === 1 ? '' : 's'}</Pill>
                  <Pill>{Math.max(1, Math.round(p.chars / 1024))} KB</Pill>
                </div>
              </div>
              <div className="lib-row-actions">
                <Button onClick={() => void editPlaybook(p)}>Edit</Button>
                <ConfirmButton label="Delete" onConfirm={() => void remove(p.name)} />
              </div>
            </div>
          )))}
      </Card>
    </>
  )
}
