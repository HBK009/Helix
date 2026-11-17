import { useMemo, useState, type ReactNode } from 'react'
import { useApp, type OrbState } from './state'

const ICONS: Record<string, ReactNode> = {
  Home: <><path d="m3 10 9-7 9 7" /><path d="M5 9v11h14V9M9 20v-6h6v6" /></>,
  Chat: <><path d="M4 5h16v11H8l-4 4z" /><path d="M8 9h8M8 12h5" /></>,
  Voice: <><rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></>,
  Vision: <><path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12Z" /><circle cx="12" cy="12" r="2.5" /></>,
  'Computer Control': <><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8M12 17v4" /></>,
  Tasks: <path d="M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2" />,
  Memory: <><path d="M9 4.5A3.5 3.5 0 0 1 15.5 6 3 3 0 0 1 18 11a3 3 0 0 1-1 5.5A3.5 3.5 0 0 1 10.5 18 3.5 3.5 0 0 1 6 14.5 3.5 3.5 0 0 1 7 8a3.5 3.5 0 0 1 2-3.5Z" /><path d="M12 5v14M8 9h4M12 14h4" /></>,
  Files: <><path d="M4 4h6l2 3h8v13H4z" /><path d="M4 10h16" /></>,
  Skills: <><path d="M4 5h8l8 8v6H4z" /><path d="M12 5v8h8" /><path d="m7 15 2 2 4-4" /></>,
  Book: <><path d="M5 4h13a1 1 0 0 1 1 1v15H6a2 2 0 0 1-2-2V5a1 1 0 0 1 1-1Z" /><path d="M6 20a2 2 0 0 1 0-4h12" /></>,
  Personality: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
  Avatar: <><circle cx="12" cy="8.5" r="3.5" /><path d="M5.5 20a6.5 6.5 0 0 1 13 0" /><path d="m18.5 3.5 1 2 2 1-2 1-1 2-1-2-2-1 2-1z" /></>,
  Cube: <><path d="M12 2.5 20.5 7v10L12 21.5 3.5 17V7z" /><path d="m3.5 7 8.5 4.5L20.5 7M12 11.5v10" /></>,
  Image: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8.5" cy="9.5" r="1.5" /><path d="m4 17 5-4 3 2 3-3 5 5" /></>,
  System: <><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2" /></>,
  Settings: <><circle cx="12" cy="12" r="3" /><path d="m19 14 2 1-2 4-2-1-2 1-.5 2h-5L9 19l-2-1-2 1-2-4 2-1v-4L3 9l2-4 2 1 2-1 .5-2h5l.5 2 2 1 2-1 2 4-2 1z" /></>,
  Safety: <><path d="M12 3 4 6v6c0 5 3.4 8 8 10 4.6-2 8-5 8-10V6z" /><path d="m8 12 3 3 5-6" /></>,
  Spark: <path d="m12 2 1.8 6.2L20 10l-6.2 1.8L12 18l-1.8-6.2L4 10l6.2-1.8z" />,
  Send: <><path d="m3 4 18 8-18 8 4-8z" /><path d="M7 12h14" /></>,
  Check: <path d="m5 12 4 4L19 6" />,
  Search: <><circle cx="10" cy="10" r="6" /><path d="m15 15 5 5" /></>,
  Lock: <><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>,
  Stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
  Folder: <path d="M3 6h6l2 2h10v11H3z" />,
  File: <><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4" /></>,
  Trash: <><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></>,
  Edit: <><path d="M4 20h4L19 9l-4-4L4 16z" /></>,
  Plus: <path d="M12 5v14M5 12h14" />,
  Refresh: <><path d="M20 11a8 8 0 1 0 1 4" /><path d="M20 4v7h-7" /></>,
  Download: <><path d="M12 3v12M7 11l5 5 5-5M4 20h16" /></>,
  Up: <path d="m6 15 6-6 6 6" />,
  Clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  Copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M4 16V4h12" /></>,
  Speaker: <><path d="M4 9v6h4l5 4V5L8 9z" /><path d="M16 9a4 4 0 0 1 0 6" /></>,
}

export const Icon = ({ name, size = 16 }: { name: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[name] || ICONS.Spark}</svg>
)

export function Orb({ state = 'idle', compact = false }: { state?: OrbState; compact?: boolean }) {
  return (
    <div
      className={`orb-wrap ${compact ? 'orb-compact' : ''} orb-${state}`}
      aria-label={`Helix is ${state}`}
      role="img"
      onPointerMove={(e) => {
        const b = e.currentTarget.getBoundingClientRect()
        const x = (e.clientX - b.left) / b.width - 0.5
        const y = (e.clientY - b.top) / b.height - 0.5
        const st = e.currentTarget.style
        st.setProperty('--orb-ry', `${x * 22}deg`); st.setProperty('--orb-rx', `${y * -22}deg`)
        st.setProperty('--light-x', `${50 + x * 38}%`); st.setProperty('--light-y', `${42 + y * 30}%`)
      }}
      onPointerLeave={(e) => {
        const st = e.currentTarget.style
        st.setProperty('--orb-ry', '0deg'); st.setProperty('--orb-rx', '0deg'); st.setProperty('--light-x', '66%'); st.setProperty('--light-y', '24%')
      }}
    >
      <div className="orb-tilt">
        <div className="orb-shadow" />
        <div className="orbit orbit-one" />
        <div className="orbit orbit-two" />
        <div className="orb"><div className="orb-depth" /><div className="orb-glint" /><div className="orb-wave" /></div>
        <span className="orb-dot" />
      </div>
    </div>
  )
}

// The companion is either the AURA orb or the user's chosen avatar (Bolt / Nova) driven by the same states.
export function Companion({ state, compact = false }: { state: OrbState; compact?: boolean }) {
  const { settings } = useApp()
  const useAvatar = settings.desktop.companion === 'avatar' && settings.avatar !== 'classic' && !!window.Avatars
  const svg = useMemo(() => (useAvatar ? window.Avatars!.render(settings.avatar) : ''), [useAvatar, settings.avatar])
  if (!useAvatar) return <Orb state={state} compact={compact} />
  const mood = state === 'listening' ? 'listening' : state === 'thinking' ? 'thinking' : 'happy'
  return (
    <div className={`companion-avatar ${compact ? 'compact' : ''}`}>
      <div data-avatar-art="" data-mood={mood} data-talking={state === 'speaking' ? '1' : '0'} dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  )
}

export function Button({ children, primary = false, danger = false, disabled = false, onClick, className = '', title, autoFocus = false }: {
  children: ReactNode; primary?: boolean; danger?: boolean; disabled?: boolean; onClick?: () => void; className?: string; title?: string; autoFocus?: boolean
}) {
  return <button className={`btn ${primary ? 'btn-primary' : ''} ${danger ? 'btn-danger' : ''} ${className}`} disabled={disabled} onClick={onClick} title={title} autoFocus={autoFocus}>{children}</button>
}

export function Toggle({ on, onChange, label, disabled = false }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return <button role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={`toggle ${on ? 'on' : ''}`} onClick={() => onChange(!on)}><span /></button>
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`card ${className}`}>{children}</div>
}

export function Kicker({ left, right, rightClass = '' }: { left: ReactNode; right?: ReactNode; rightClass?: string }) {
  return <div className="section-kicker"><span>{left}</span>{right !== undefined && <span className={rightClass}>{right}</span>}</div>
}

export function SettingRow({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return <div className="setting-row"><div><b>{title}</b>{hint && <small>{hint}</small>}</div>{children}</div>
}

export function Waveform({ level = -1 }: { level?: number }) {
  return (
    <div className="waveform" aria-hidden="true" style={level >= 0 ? ({ ['--lvl' as string]: String(0.25 + level * 1.6) } as React.CSSProperties) : undefined}>
      {Array.from({ length: 24 }, (_, i) => <i key={i} style={{ height: `${6 + ((i * 17) % 19)}px`, animationDelay: `${i * -55}ms` }} />)}
    </div>
  )
}

export function Toasts() {
  const { toasts } = useApp()
  return <div className="toasts" role="status" aria-live="polite">{toasts.map((t) => <div key={t.id} className={`toast-item ${t.kind}`}>{t.text}</div>)}</div>
}

export function Empty({ children }: { children: ReactNode }) { return <div className="empty-note">{children}</div> }

// Two-click confirmation for destructive buttons that do not use a native dialog.
export function ConfirmButton({ label, confirmLabel = 'Click again to confirm', onConfirm, danger = true }: { label: string; confirmLabel?: string; onConfirm: () => void; danger?: boolean }) {
  const [armed, setArmed] = useState(false)
  return <Button danger={danger} onClick={() => { if (armed) { setArmed(false); onConfirm() } else { setArmed(true); setTimeout(() => setArmed(false), 3000) } }}>{armed ? confirmLabel : label}</Button>
}
