import { useState } from 'react'
import { hx } from './bridge'
import { StepList } from './pages1'
import { clock, useApp, useSystem, fmtBytes } from './state'
import { Button, Empty, Icon } from './ui'

const TABS = ['Vision', 'Tasks', 'Log', 'System', 'Chats'] as const
type Tab = (typeof TABS)[number]

export function RightPanel() {
  const a = useApp()
  const [tab, setTab] = useState<Tab>('Vision')
  const sys = useSystem(3000)
  const lastRun = a.runs[0]
  return (
    <aside className="right-panel">
      <div className="panel-tabs five" role="tablist">{TABS.map((t) => <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{t}</button>)}</div>
      <div key={tab} className="tab-content">
        {tab === 'Vision' && (
          <>
            <div className="mini-preview">{a.vision.busy && <div className="scan-line" />}
              {a.vision.image ? <img src={a.vision.image} alt="Latest capture" /> : <span><Icon name="Vision" size={22} /> {a.settings.permissions.screen ? 'No capture yet' : 'Screen vision is off'}</span>}</div>
            <p className="caption">{a.vision.text ? (a.vision.text.length > 140 ? a.vision.text.slice(0, 140).replace(/\s+\S*$/, '') + '…' : a.vision.text) : 'Capture your screen and ask me about it.'}</p>
            <div className="panel-actions"><Button disabled={!a.settings.permissions.screen || a.vision.busy} onClick={() => void a.capture()}>Capture now</Button><Button onClick={() => a.setPage('Vision')}>Open Vision</Button></div>
          </>
        )}
        {tab === 'Tasks' && (
          <>
            <div className="panel-title">{a.running ? 'Working on it' : lastRun ? 'Last request' : 'Idle'}<span>{a.running ? 'running' : lastRun ? lastRun.status : ''}</span></div>
            <div className={`progress large ${a.running ? 'indeterminate' : ''}`}><i style={{ width: a.running ? '40%' : lastRun ? '100%' : '0%' }} /></div>
            {lastRun && <p className="caption">{lastRun.prompt.slice(0, 120)}</p>}
            {a.running && a.activity.length > 0 && <StepList steps={a.activity.slice(-4)} compact />}
            {a.running ? <Button danger onClick={a.stop}><Icon name="Stop" size={12} /> Stop</Button> : !lastRun && <Empty>Ask me something and the steps appear here.</Empty>}
          </>
        )}
        {tab === 'Log' && (a.activity.length === 0 ? <Empty>No actions yet this session.</Empty> : (
          <div className="log-list">{[...a.activity].reverse().slice(0, 9).map((s) => <div key={s.id}><span className={s.status === 'failed' || s.status === 'denied' ? 'warn' : ''} /><b>{s.label}{s.detail ? ` · ${s.detail.slice(0, 28)}` : ''}</b><small>{clock(s.ts)}</small></div>)}</div>
        ))}
        {tab === 'System' && (
          <div className="system-panel">
            <h3>{a.settings.botName} is {sys ? 'running' : 'starting'}</h3>
            {sys && [`CPU ${sys.snapshot.cpu}%`, `RAM ${fmtBytes(sys.snapshot.memory.used)}`, sys.snapshot.network ? 'Network connected' : 'No network', `${sys.services.memory.facts} memories`].map((x) => <div key={x}><span className="status-pulse" />{x}</div>)}
          </div>
        )}
        {tab === 'Chats' && (
          <>
            <div className="panel-actions"><Button primary onClick={a.newChat}><Icon name="Plus" size={12} /> New conversation</Button></div>
            {a.sessions.length === 0 ? <Empty>Past conversations appear here.</Empty> : (
              <div className="session-list">{a.sessions.slice(0, 12).map((s) => (
                <div key={s.id} className="session-row"><button onClick={() => void a.loadSession(s.id)}><b>{s.title || s.preview || 'Conversation'}</b><small>{new Date(s.startedAt).toLocaleDateString()} · {s.messageCount} messages</small></button>
                  <button className="icon-btn" aria-label="Delete conversation" onClick={async () => { await hx().sessionDelete(s.id); void a.refreshSessions() }}><Icon name="Trash" size={13} /></button></div>
              ))}</div>
            )}
          </>
        )}
      </div>
    </aside>
  )
}
