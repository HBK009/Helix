import { useState } from 'react'
import { AppProvider, useApp, useSystem, fmtBytes, type Page } from './state'
import { ComputerControl, Files, Memory, Tasks } from './pages2'
import { Chat, Home, Vision, Voice } from './pages1'
import { Personality, Safety, SettingsPage, System } from './pages3'
import { AvatarPage } from './pages4'
import { SkillsPage } from './pages5'
import { PageBoundary } from './boundary'
import { ApprovalModal, Onboarding } from './overlays'
import { RightPanel } from './panel'
import { Button, Icon, Toasts } from './ui'

const COPY = (name: string, user: string): Record<Page, [string, string]> => {
  const h = new Date().getHours()
  const part = h < 5 ? 'Still up' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
  return {
    Home: [`${part}${user ? ', ' + user : ''}.`, 'Your workspace is ready. What shall we accomplish today?'],
    Chat: ["Let's make progress.", 'Ask for anything. I can act on this PC, with your approval.'],
    Voice: ['Voice mode', 'A hands-free space to think, ask, and create.'],
    Vision: ['See what I see.', `Share your screen and let ${name} understand it.`],
    'Computer Control': ['Your computer. Your call.', `${name} acts on your behalf, only with the permissions you set.`],
    Tasks: ['Momentum, made visible.', 'Schedule reminders and watch the work in progress.'],
    Memory: ['A little context. A lot more you.', `Everything ${name} remembers is visible, editable, and yours to remove.`],
    Files: ['Everything, within reach.', 'Browse your folders and ask about any file.'],
    Skills: ['Your own tools, on tap.', 'Write a skill Helix can call, or a playbook it follows step by step.'],
    Avatar: ['A body for my mind.', 'Give the form you see its own look, name and manner.'],
    Personality: ['A mind that matches yours.', `Shape how ${name} thinks, speaks, and shows up for you.`],
    System: ['All systems, in sync.', 'Live model, device, and service health at a glance.'],
    Settings: ['Built around your boundaries.', 'Configure your assistant, connections, and what stays private.'],
    Safety: ['Control without compromise.', 'Review permissions, safeguards, and every consequential action.'],
  }
}

function Content({ page }: { page: Page }) {
  switch (page) {
    case 'Home': return <Home />
    case 'Chat': return <Chat />
    case 'Voice': return <Voice />
    case 'Vision': return <Vision />
    case 'Computer Control': return <ComputerControl />
    case 'Tasks': return <Tasks />
    case 'Memory': return <Memory />
    case 'Files': return <Files />
    case 'Skills': return <SkillsPage />
    case 'Avatar': return <AvatarPage />
    case 'Personality': return <Personality />
    case 'System': return <System />
    case 'Settings': return <SettingsPage />
    default: return <Safety />
  }
}

function Shell() {
  const a = useApp()
  const sys = useSystem(4000)
  const [command, setCommand] = useState('')
  const name = a.settings.botName
  const copy = COPY(name, a.settings.userName)[a.page]
  const online = a.settings.useLocalLlm || a.keys.mistral || a.keys.openrouter
  const wide = a.page === 'Chat' || a.page === 'Safety' || a.page === 'Settings' || a.page === 'Voice' || a.page === 'System' || a.page === 'Avatar' || a.page === 'Skills'
  const initials = (a.settings.userName || name).split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()

  const submit = () => {
    const text = command.trim()
    if (!text) return
    setCommand('')
    if (a.page !== 'Home' && a.page !== 'Chat') a.setPage('Chat')
    void a.send(text)
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand"><span className="brand-mark"><Icon name="Spark" size={14} /></span><b>{name.toUpperCase()}</b><small>DESKTOP</small></div>
        <div className="top-status">
          <span className={online ? 'live' : 'offline'}>{online ? (a.settings.useLocalLlm ? 'Local model ready' : 'AI connected') : 'AI not connected'}</span>
          {a.settings.model && <span className="top-model">{a.settings.model}</span>}
        </div>
        <div className="top-actions">
          {a.cameraOn && <span className="cam-on" role="status"><i /> Camera on</span>}
          <span className="secure"><Icon name="Lock" size={12} /> {a.settings.privacy.privateSession ? 'Private session' : 'On this PC'}</span>
        </div>
      </header>
      <aside className="sidebar">
        <input className="sidebar-toggle" id="sidebar-toggle" type="checkbox" defaultChecked aria-label="Expand or close navigation" />
        <label className="sidebar-collapse-control" htmlFor="sidebar-toggle" title="Expand or close navigation"><span aria-hidden="true" /></label>
        <div className="workspace-label"><span>Workspace</span><b>Personal</b></div>
        <nav aria-label="Pages" className="primary-nav">
          {(['Home', 'Chat', 'Tasks', 'Memory'] as Page[]).map((item) => <button key={item} className={a.page === item ? 'active' : ''} aria-current={a.page === item ? 'page' : undefined} onClick={() => a.setPage(item)}><Icon name={item} /><span>{item === 'Home' ? 'Overview' : item}</span></button>)}
          <details className="nav-group" open={(['Skills', 'Avatar', 'Voice', 'Vision', 'Computer Control', 'Files', 'Personality', 'System'] as Page[]).includes(a.page)}>
            <summary><Icon name="Folder" /><span>Tools</span><i aria-hidden="true">⌄</i></summary>
            <div className="nav-group-items">{(['Skills', 'Avatar', 'Voice', 'Vision', 'Computer Control', 'Files', 'Personality', 'System'] as Page[]).map((item) => <button key={item} className={a.page === item ? 'active' : ''} aria-current={a.page === item ? 'page' : undefined} onClick={() => a.setPage(item)}><Icon name={item} /><span>{item}</span></button>)}</div>
          </details>
          <div className="nav-separator" />
          {(['Safety', 'Settings'] as Page[]).map((item) => <button key={item} className={a.page === item ? 'active' : ''} aria-current={a.page === item ? 'page' : undefined} onClick={() => a.setPage(item)}><Icon name={item} /><span>{item}</span></button>)}
        </nav>
        <div className="sidebar-bottom">
          <div className="health"><span className="status-pulse" />{online ? 'All systems operational' : 'Needs an API key'}<small>Local tools · {a.settings.useLocalLlm ? 'Local' : 'Cloud'} reasoning</small></div>
          <button className="profile" onClick={() => a.setPage('Settings')}><span>{initials}</span><div><b>{a.settings.userName || 'You'}</b><small>Personal workspace</small></div><i>›</i></button>
        </div>
      </aside>
      <main className={`main ${a.page === 'Voice' ? 'voice-page' : ''}`}>
        <div className="page-head"><div><h1>{copy[0]}</h1><p>{copy[1]}</p></div><span className="session-label">{a.running ? 'Working…' : a.settings.safety.strict ? 'Strict mode' : 'Session · secure'}</span></div>
        <div className={`workspace ${wide ? 'no-panel' : ''}`}>
          <section key={a.page} className="content"><PageBoundary resetKey={a.page}><Content page={a.page} /></PageBoundary></section>
          {!wide && <RightPanel />}
        </div>
      </main>
      <footer className="command-dock">
        {!a.running && (
          <div className="suggest-row" aria-label="Suggestions">
            {[['Plan my morning', 'Help me plan my morning. Check my reminders first, then ask what matters most today.'], ["What's on my screen?", 'Look at my screen and tell me what I am working on.'], ['Show system status', 'How is my PC doing right now? Check CPU, memory and disk.']].map(([label, prompt]) => (
              <button key={label} onClick={() => { if (a.page !== 'Home' && a.page !== 'Chat') a.setPage('Chat'); void a.send(prompt) }}>{label}</button>
            ))}
          </div>
        )}
        <span className="command-spark"><Icon name="Spark" size={16} /></span>
        <input value={command} onChange={(e) => setCommand(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} placeholder={`Ask ${name} anything, or tell me what to do…`} aria-label={`Command ${name}`} />
        {a.running && <Button danger onClick={a.stop} title="Stop"><Icon name="Stop" size={12} /></Button>}
        <button className={`mic ${a.voice.active ? 'active' : ''}`} onClick={() => (a.voice.active ? a.stopVoice() : a.startVoice())} aria-label="Toggle voice"><Icon name="Voice" size={16} /></button>
        <button className="send" onClick={submit} aria-label="Send command"><Icon name="Send" size={15} /></button>
      </footer>
      <Toasts />
      <ApprovalModal />
      <Onboarding />
    </div>
  )
}

export default function App() { return <AppProvider><Shell /></AppProvider> }
