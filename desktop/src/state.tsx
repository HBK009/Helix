import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { hx, type About, type AwarenessStatus, type AvatarEntry, type Keys, type Options, type ProactiveStatus, type Settings, type SessionInfo, type SystemInfo } from './bridge'
import { createSpeaker, type Speaker } from './speech'
import { playGesture } from './gestures'
import { streamMicrophone, type MicStream } from './voice'

export type OrbState = 'idle' | 'listening' | 'thinking' | 'speaking'
export const PAGES = ['Home', 'Chat', 'Voice', 'Vision', 'Computer Control', 'Tasks', 'Memory', 'Files', 'Skills', 'Avatar', 'Personality', 'System', 'Settings', 'Safety'] as const
export type Page = (typeof PAGES)[number]

export interface Step { id: string; tool: string; label: string; detail: string; status: 'running' | 'waiting' | 'ok' | 'failed' | 'denied'; ts: number; output?: string; ms?: number }
export interface ChatMsg { id: string; role: 'user' | 'assistant'; text: string; ts: number; steps?: Step[]; error?: boolean; origin?: string; announcement?: boolean; proactive?: boolean; meta?: { ms: number; firstMs: number | null; tools: number } }
export interface Run { id: string; prompt: string; status: 'running' | 'done' | 'stopped' | 'error'; startedAt: number; endedAt?: number; steps: number }
export interface Toast { id: number; text: string; kind: 'info' | 'error' | 'ok' }
export interface VoiceState { active: boolean; muted: boolean; level: number; transcript: string; status: string; vad: string; turns: number; transcribeMs: number }
export interface ApprovalReq { id: string; tool: string; reason: string; summary: string; allowAlways: boolean; expiresInMs: number }
export interface VisionState { image: string | null; text: string; busy: boolean; history: { q: string; a: string; ts: number }[] }

const TOOL_LABELS: Record<string, string> = {
  execute_shell: 'Run command', launch_application: 'Open app', open_url: 'Open link', system_control: 'System control', analyze_screen: 'Look at screen',
  manage_file: 'File', run_python: 'Run Python', web_search: 'Search the web', read_webpage: 'Read page', set_reminder: 'Set reminder',
  list_reminders: 'List reminders', search_history: 'Search history', remember_fact: 'Remember', forget_fact: 'Forget', list_memories: 'List memories',
  create_tool: 'Create tool', delete_tool: 'Delete tool', show_content: 'Show content', hover_and_move: 'Move around',
  express_gesture: 'Gesture',
}
export const toolLabel = (name: string) => (name.startsWith('custom_') ? `Custom tool: ${name.slice(7)}` : TOOL_LABELS[name] || name)

export function describeArgs(tool: string, args: any): string {
  if (!args || typeof args !== 'object') return ''
  const pick = tool === 'execute_shell' ? args.command : tool === 'manage_file' ? `${args.operation || ''} ${args.target_path || ''}` : tool === 'web_search' ? args.query
    : tool === 'launch_application' ? args.app_name : tool === 'open_url' ? args.url : tool === 'read_webpage' ? args.url : tool === 'run_python' ? String(args.code || '').split('\n')[0]
    : tool === 'create_tool' ? args.name : tool === 'set_reminder' ? `${args.task || ''} ${args.when || ''}` : Object.values(args).find((v) => typeof v === 'string')
  return String(pick ?? '').trim().slice(0, 90)
}

interface Ctx {
  ready: boolean
  settings: Settings
  /** Every avatar in the library, and the one the current settings point at. */
  avatars: AvatarEntry[]
  activeAvatar: AvatarEntry | null
  refreshAvatars: () => Promise<void>
  options: Options | null
  keys: Keys
  about: About | null
  save: (patch: Record<string, unknown>, quiet?: boolean) => Promise<boolean>
  page: Page
  setPage: (p: Page) => void
  orb: OrbState
  messages: ChatMsg[]
  running: boolean
  send: (text: string, opts?: { awaitSpeech?: boolean }) => Promise<void>
  stop: () => void
  newChat: () => Promise<void>
  loadSession: (id: string) => Promise<void>
  sessions: SessionInfo[]
  refreshSessions: () => Promise<void>
  activity: Step[]
  runs: Run[]
  toast: (text: string, kind?: Toast['kind']) => void
  toasts: Toast[]
  speak: (text: string) => Promise<void>
  stopSpeaking: () => void
  /** Text of the reply as it is being generated, so the UI can show it live. */
  streaming: string
  voice: VoiceState
  startVoice: () => Promise<void>
  stopVoice: () => void
  toggleMute: () => void
  vision: VisionState
  capture: () => Promise<void>
  analyze: (question: string) => Promise<void>
  approvals: ApprovalReq[]
  answerApproval: (id: string, answer: 'once' | 'always' | 'deny') => void
  cameraOn: boolean
  setCameraOn: (on: boolean) => void
}

const DEFAULT_SETTINGS = { botName: 'Helix', avatar: 'bolt', model: '', visionModel: '', wakeWords: [], useLocalLlm: false, userName: '',
  persona: { preset: 'cute', humor: 70, formality: 15, empathy: 80, proactiveness: 65, creativity: 75, custom: '' },
  humanoid: { enabled: true, showInChat: true, onDesktop: false, active: '', name: 'Riri', preset: 'samantha', custom: '' },
  permissions: { microphone: true, screen: true, files: true, computer: true, camera: false, awareness: false },
  awareness: { timelineMinutes: 60, persist: false },
  proactive: { enabled: false, level: 'chatty', maxPerHour: 6, minGapMinutes: 5, quietHours: { from: '22:00', to: '07:00' }, speak: true },
  privacy: { privateSession: false }, retention: { logDays: 90 },
  desktop: { companion: 'orb' }, pet: { speakReplies: true, wanderIdle: true, showMoodLabel: true },
  voice: { kokoroVoice: 'af_heart', streamReplies: true, trimSilence: true },
  providers: { order: ['mistral', 'openrouter', 'custom'], customBaseUrl: '', customModel: '', customVision: false },
  agent: { maxSteps: 8, persistRuns: true },
  learning: { enabled: true }, safety: { strict: false, inPageApprovals: false }, ui: { alwaysOnTop: true, desktopZoom: 1.3, reduceMotion: false, theme: 'dark', onboarded: false }, startup: { launchAtLogin: false, openDesktop: false } } as Settings

const AppCtx = createContext<Ctx | null>(null)
export const useApp = () => {
  const c = useContext(AppCtx)
  if (!c) throw new Error('useApp outside provider')
  return c
}

const uid = () => Math.random().toString(36).slice(2, 10)

function pageFromHash(): Page {
  const h = decodeURIComponent(location.hash.replace('#', ''))
  return (PAGES as readonly string[]).includes(h) ? (h as Page) : 'Home'
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS)
  const [avatars, setAvatars] = useState<AvatarEntry[]>([])
  const [options, setOptions] = useState<Options | null>(null)
  const [keys, setKeys] = useState<Keys>({ mistral: false, openrouter: false, custom: false })
  const [about, setAbout] = useState<About | null>(null)
  const [ready, setReady] = useState(false)
  const [page, setPage] = useState<Page>(pageFromHash())
  const [orb, setOrb] = useState<OrbState>('idle')
  const [messages, setMessages] = useState<ChatMsg[]>([])
  const [running, setRunning] = useState(false)
  const [activity, setActivity] = useState<Step[]>([])
  const [runs, setRuns] = useState<Run[]>([])
  const [sessions, setSessions] = useState<SessionInfo[]>([])
  const [toasts, setToasts] = useState<Toast[]>([])
  const [voice, setVoice] = useState<VoiceState>({ active: false, muted: false, level: 0, transcript: '', status: 'Ready when you are.', vad: '', turns: 0, transcribeMs: 0 })
  const [streaming, setStreaming] = useState('')
  const [vision, setVision] = useState<VisionState>({ image: null, text: '', busy: false, history: [] })
  const [approvals, setApprovals] = useState<ApprovalReq[]>([])
  const [cameraOn, setCameraOn] = useState(false)

  const settingsRef = useRef(settings); settingsRef.current = settings
  const messagesRef = useRef(messages); messagesRef.current = messages
  const runningRef = useRef(false)
  const stepsRef = useRef<Step[]>([])
  const voiceCtl = useRef<{ active: boolean; muted: boolean; abort: AbortController | null; stream: MicStream | null }>({ active: false, muted: false, abort: null, stream: null })
  const spokenRef = useRef(false)   // did streamed speech already say this reply?
  const queuedRef = useRef<string | null>(null)   // typed while Helix was still busy

  const toast = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random()
    setToasts((t) => [...t.slice(-3), { id, text, kind }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4200)
  }, [])

  // ── settings ──
  const save = useCallback(async (patch: Record<string, unknown>, quiet = true) => {
    try {
      const res = await hx().settingsSet(patch)
      setSettings(res.settings)
      const first = Object.entries(res.errors || {})[0]
      if (first) { toast(`${first[0]}: ${first[1]}`, 'error'); return false }
      if (!quiet) toast('Saved', 'ok')
      return true
    } catch (e: any) { toast(e?.message || 'Could not save', 'error'); return false }
  }, [toast])

  // ── speech out ──
  // One queue, owned by the speaker. Sentences stream in as the model writes them
  // and start playing immediately; the user talking over them cuts the clip and
  // the reply behind it.
  const speaker = useMemo<Speaker>(() => createSpeaker({
    voice: () => settingsRef.current.voice.kokoroVoice,
    onSpeaking: (busy) => {
      setOrb((o) => (busy ? 'speaking' : o === 'speaking' ? (voiceCtl.current.active ? 'listening' : 'idle') : o))
      void hx().voiceLiveSpeaking(busy)
    }
  }), [])

  const stopSpeaking = useCallback(() => { speaker.stop() }, [speaker])

  const speak = useCallback(async (text: string) => {
    const s = settingsRef.current
    if (!text.trim() || !s.pet.speakReplies) return
    speaker.stop()
    speaker.say(text)
    await speaker.whenIdle()
  }, [speaker])

  // ── chat ──
  // The conversation lives in the main process and is shared with the chat window.
  // Sending only asks; messages, steps and the reply arrive as events below, for
  // every window at once.
  const send = useCallback(async (text: string, opts?: { awaitSpeech?: boolean }) => {
    const t = text.trim()
    if (!t) return
    if (runningRef.current) { queuedRef.current = t; toast('Queued. I will send it when this reply finishes.', 'info'); return }
    setOrb('thinking')
    try {
      const res = await hx().chatAgent(t)
      if (res && !res.success && res.error) { toast(res.error, 'error'); setOrb(voiceCtl.current.active ? 'listening' : 'idle') }
    } catch (e: any) {
      toast(`I hit a problem: ${e?.message || e}`, 'error')
      setOrb(voiceCtl.current.active ? 'listening' : 'idle')
    }
    if (opts?.awaitSpeech) await speaker.whenIdle()
  }, [speaker, toast])

  // Stop interrupts the reply, not the conversation: a live session keeps the
  // microphone open so the user can simply keep talking.
  const stop = useCallback(() => {
    void hx().agentStop()
    stopSpeaking()
    setOrb(voiceCtl.current.active ? 'listening' : 'idle')
    if (voiceCtl.current.active) setVoice((v) => ({ ...v, status: 'Listening…' }))
  }, [stopSpeaking])

  const newChat = useCallback(async () => { const r = await hx().chatNew(); if (!r?.success) toast('Press Stop first, then start a new conversation.'); setPage('Chat') }, [toast])

  // The avatar library is read once at start and after the page adds or removes one.
  const refreshAvatars = useCallback(async () => {
    try { const r = await hx().avatarsList(); if (r?.success) setAvatars(r.avatars) } catch { /* the library is not available yet */ }
  }, [])

  const refreshSessions = useCallback(async () => {
    try { const r = await hx().sessionList(); if (r?.success) setSessions(r.sessions) } catch { /* history unavailable */ }
  }, [])

  const loadSession = useCallback(async (id: string) => {
    const r = await hx().chatLoad(id)
    if (!r?.success) { toast('Could not open that conversation. Wait for the current reply to finish.', 'error'); return }
    setPage('Chat')
  }, [toast])

  // ── voice session ──
  // A live conversation: the microphone stays open, the main process cuts it into
  // turns with the voice-activity model, transcribes each turn locally, and the
  // reply is spoken sentence by sentence as it is written. Talking over Helix
  // stops the reply instead of queueing behind it.
  const stopVoice = useCallback(() => {
    voiceCtl.current.active = false
    voiceCtl.current.abort?.abort()
    try { voiceCtl.current.stream?.stop() } catch { /* already closed */ }
    voiceCtl.current.stream = null
    speaker.stop()
    void hx().voiceLiveStop()
    setVoice((v) => ({ ...v, active: false, level: 0, status: 'Voice session ended.' }))
    setOrb((o) => (o === 'listening' || o === 'speaking' ? 'idle' : o))
  }, [speaker])

  const startVoice = useCallback(async () => {
    if (!settingsRef.current.permissions.microphone) { toast('The microphone is turned off in Settings, Safety.', 'error'); return }
    if (voiceCtl.current.active) return
    if (!navigator.mediaDevices?.getUserMedia) { toast('No microphone is available on this device.', 'error'); return }
    const started = await hx().voiceLiveStart({ minSilenceMs: 600 })
    if (!started?.success) { toast(started?.error || 'Could not start listening.', 'error'); return }
    voiceCtl.current = { active: true, muted: voiceCtl.current.muted, abort: new AbortController(), stream: null }
    setVoice((v) => ({ ...v, active: true, transcript: '', turns: 0, transcribeMs: 0, vad: started.mode || v.vad, status: 'Listening…' }))
    setOrb('listening')
    try {
      voiceCtl.current.stream = await streamMicrophone({
        signal: voiceCtl.current.abort!.signal,
        onLevel: (level) => setVoice((v) => ({ ...v, level })),
        onFrame: (frames) => { void hx().voiceLivePush(frames) }
      })
    } catch {
      toast('I cannot reach the microphone. Check Windows microphone permissions.', 'error')
      voiceCtl.current.active = false
      void hx().voiceLiveStop()
      setVoice((v) => ({ ...v, active: false, status: 'Microphone unavailable.' }))
      setOrb('idle')
    }
  }, [toast])

  const toggleMute = useCallback(() => {
    voiceCtl.current.muted = !voiceCtl.current.muted
    voiceCtl.current.stream?.setMuted(voiceCtl.current.muted)
    setVoice((v) => ({ ...v, muted: voiceCtl.current.muted, status: voiceCtl.current.muted ? 'Microphone muted.' : 'Listening…' }))
  }, [])

  // ── vision ──
  const capture = useCallback(async () => {
    setVision((v) => ({ ...v, busy: true }))
    const r = await hx().desktopScreenCapture()
    if (r?.success && r.image) setVision((v) => ({ ...v, image: r.image!, busy: false }))
    else { setVision((v) => ({ ...v, busy: false })); toast(r?.error || 'Could not capture the screen', 'error') }
  }, [toast])

  const analyze = useCallback(async (question: string) => {
    setVision((v) => ({ ...v, busy: true }))
    const r = await hx().desktopScreenAnalyze(question)
    if (r?.success) setVision((v) => ({ image: r.image || v.image, text: r.text || '', busy: false, history: [{ q: question || 'Describe my screen', a: r.text || '', ts: Date.now() }, ...v.history].slice(0, 8) }))
    else { setVision((v) => ({ ...v, busy: false })); toast(r?.error || 'Could not analyze the screen', 'error') }
  }, [toast])

  // ── boot + subscriptions ──
  useEffect(() => {
    const h = hx()
    h.settingsGet().then((r) => { setSettings(r.settings); setOptions(r.options); setKeys(r.keys); setAbout(r.about); setReady(true) }).catch(() => setReady(true))
    h.onSettingsChanged((s) => setSettings(s))
    // Approvals shown in this window (only when the user has chosen that in Safety).
    h.onApprovalRequest((r) => setApprovals((q) => (q.some((x) => x.id === r.id) ? q : [...q, r])))
    h.onApprovalClosed((info) => setApprovals((q) => q.filter((x) => x.id !== info.id)))
    h.onDesktopPage((p) => { if ((PAGES as readonly string[]).includes(p)) setPage(p as Page) })
    h.onRoutineFired?.((r) => toast(`Reminder: ${r.label || r.task}`, 'info'))
    // The shared conversation: start from what is already there, then follow events.
    const fromHub = (m: any): ChatMsg => ({
      id: m.id, role: m.role, text: m.text, ts: m.ts, error: m.error, origin: m.origin, announcement: m.announcement, proactive: m.proactive,
      steps: m.steps?.map((st: any) => ({ id: st.id, tool: st.tool, label: toolLabel(st.tool), detail: st.detail, status: st.status, ts: st.ts, output: st.output, ms: st.ms })),
      meta: m.meta
    })
    const loadChat = () => h.chatState().then((snap) => {
      setMessages(snap.messages.map(fromHub))
      setRunning(!!snap.running)
      runningRef.current = !!snap.running
      setStreaming(snap.streaming || '')
      if (snap.running) setOrb((o) => (o === 'idle' ? 'thinking' : o))
      stepsRef.current = (snap.steps || []).map((st: any) => ({ id: st.id, tool: st.tool, label: toolLabel(st.tool), detail: st.detail, status: st.status, ts: st.ts, output: st.output, ms: st.ms }))
    }).catch(() => { /* the conversation is not available yet */ })
    loadChat()
    h.onChatEvent((e) => {
      if (e.type === 'user') {
        setMessages((m) => (m.some((x) => x.id === e.message.id) ? m : [...m, fromHub(e.message)]))
        setRuns((r) => [{ id: e.message.id, prompt: e.message.text, status: 'running' as const, startedAt: e.message.ts, steps: 0 }, ...r].slice(0, 30))
        stepsRef.current = []
      } else if (e.type === 'running') {
        runningRef.current = e.running
        setRunning(e.running)
        if (e.running) setOrb((o) => (o === 'speaking' ? o : 'thinking'))
        // A message typed while Helix was busy goes out now, not into the bin.
        else if (queuedRef.current) { const next = queuedRef.current; queuedRef.current = null; setTimeout(() => void send(next), 350) }
      } else if (e.type === 'assistant') {
        const m = fromHub(e.message)
        setMessages((list) => (list.some((x) => x.id === m.id) ? list : [...list, m]))
        setStreaming('')
        if (!m.announcement) {
          setRuns((r) => r.map((x, i) => (i === 0 && x.status === 'running' ? { ...x, status: m.error ? 'error' as const : e.message.stopped ? 'stopped' as const : 'done' as const, endedAt: Date.now(), steps: m.steps?.length || 0 } : x)))
        }
        // Only the window that asked speaks, so two open windows never read the same reply twice.
        const mine = e.message.origin === 'desktop' && !m.announcement
        const alreadySpoken = spokenRef.current
        spokenRef.current = false
        if (m.error || e.message.stopped) { if (mine) speaker.stop(); setOrb(voiceCtl.current.active ? 'listening' : 'idle') }
        else if (mine && !alreadySpoken && settingsRef.current.pet.speakReplies) { void speak(m.text) }
        else if (!speaker.busy) setOrb(voiceCtl.current.active ? 'listening' : 'idle')
      } else if (e.type === 'reset' || e.type === 'loaded' || e.type === 'edited') {
        void loadChat()
      }
    })
    h.onVoiceLive((p) => {
      if (p.type === 'ended') {
        // Another window took the microphone.
        voiceCtl.current.active = false
        try { voiceCtl.current.stream?.stop() } catch { /* already closed */ }
        voiceCtl.current.stream = null
        speaker.stop()
        setVoice((v) => ({ ...v, active: false, level: 0, status: p.reason || 'Voice session ended.' }))
        setOrb((o) => (o === 'listening' || o === 'speaking' ? 'idle' : o))
      } else if (p.type === 'ready') {
        setVoice((v) => ({ ...v, vad: p.mode === 'silero' ? 'Silero VAD + Whisper' : 'energy VAD + Whisper', status: 'Listening…' }))
      } else if (p.type === 'speech_start') {
        setOrb('listening')
        // Talking over Helix cuts the reply off mid-sentence.
        if (p.bargeIn) speaker.stop()
        setVoice((v) => ({ ...v, status: 'Listening…' }))
      } else if (p.type === 'transcribing') {
        setVoice((v) => ({ ...v, status: 'Transcribing…' }))
      } else if (p.type === 'transcript') {
        setVoice((v) => ({ ...v, transcript: p.text, turns: v.turns + 1, transcribeMs: p.ms || 0, status: 'Thinking…' }))
        setOrb('thinking')
        void send(p.text, { awaitSpeech: true })
      } else if (p.type === 'silence') {
        setVoice((v) => ({ ...v, status: 'Listening…' }))
      } else if (p.type === 'error') {
        toast(p.error || 'Speech recognition failed', 'error')
        setVoice((v) => ({ ...v, status: 'Listening…' }))
      }
    })
    h.onAgentProgress((p) => {
      if (p.type === 'delta') {
        setStreaming((text) => (text + p.text).slice(-800))
      } else if (p.type === 'delta_reset') {
        setStreaming('')
      } else if (p.type === 'speech') {
        // A turn's sentences are spoken only in the window that asked, so two windows
        // never read the same reply twice. A line Helix chose to say first arrives with
        // its own origin and is spoken here, because this is the window that speaks.
        if ((p.origin === 'desktop' || p.origin === 'proactive') && settingsRef.current.pet.speakReplies) {
          if (p.origin === 'desktop') spokenRef.current = true
          speaker.say(p.text)
        }
      } else if (p.type === 'speech_end') {
        setStreaming('')
      } else if (p.type === 'paused') {
        toast(p.note || 'Saved so it can carry on later.', 'info')
      } else if (p.type === 'tool_start') {
        // The body is drawn in this window, so a gesture the model asks for is shown
        // here as the step appears, not when the reply is finished.
        if (p.name === 'express_gesture') playGesture(String(p.args?.gesture || ''))
        const step: Step = { id: uid(), tool: p.name, label: toolLabel(p.name), detail: describeArgs(p.name, p.args), status: 'running', ts: Date.now() }
        stepsRef.current = [...stepsRef.current, step]
        setActivity((a) => [...a, step].slice(-120))
        setRuns((r) => r.map((x, i) => (i === 0 && x.status === 'running' ? { ...x, steps: x.steps + 1 } : x)))
      } else if (p.type === 'approval_wait' || p.type === 'approval_result' || p.type === 'tool_end') {
        const apply = (steps: Step[]) => {
          const i = [...steps].reverse().findIndex((s) => s.tool === p.name || s.tool === p.tool)
          if (i < 0) return steps
          const idx = steps.length - 1 - i
          const cur = steps[idx]
          let status = cur.status
          if (p.type === 'approval_wait') status = 'waiting'
          else if (p.type === 'approval_result') status = p.approved ? 'running' : 'denied'
          else status = p.result?.denied ? 'denied' : p.result?.success === false || p.result?.error ? 'failed' : 'ok'
          // A finished step also carries what it returned and how long it took, which the
          // hub summarises once so both windows show the same text.
          const kept = p.type === 'tool_end' && p.step ? { output: p.step.output, ms: p.step.ms } : {}
          return steps.map((s, j) => (j === idx ? { ...s, status, ...kept } : s))
        }
        stepsRef.current = apply(stepsRef.current)
        setActivity(apply)
      }
    })
    refreshSessions()
    void refreshAvatars()
  }, [toast, refreshSessions, refreshAvatars, send, speaker])

  useEffect(() => { document.documentElement.classList.toggle('reduce-motion', settings.ui.reduceMotion) }, [settings.ui.reduceMotion])

  // Dark, light, or follow Windows (and keep following it if Windows changes while we run).
  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: light)')
    const apply = () => { document.documentElement.dataset.theme = settings.ui.theme === 'light' || (settings.ui.theme === 'auto' && query.matches) ? 'light' : 'dark' }
    apply()
    query.addEventListener('change', apply)
    return () => query.removeEventListener('change', apply)
  }, [settings.ui.theme])

  const answerApproval = useCallback((id: string, answer: 'once' | 'always' | 'deny') => {
    setApprovals((q) => q.filter((x) => x.id !== id))
    void hx().approvalAnswer(id, answer)
  }, [])

  const activeAvatar = useMemo(() => avatars.find((v) => v.id === settings.humanoid.active) || null, [avatars, settings.humanoid.active])
  const value = useMemo<Ctx>(() => ({ ready, settings, avatars, activeAvatar, refreshAvatars, options, keys, about, save, page, setPage, orb, messages, running, send, stop, newChat, loadSession, sessions, refreshSessions, activity, runs, toast, toasts, speak, stopSpeaking, streaming, voice, startVoice, stopVoice, toggleMute, vision, capture, analyze, approvals, answerApproval, cameraOn, setCameraOn }),
    [ready, settings, avatars, activeAvatar, refreshAvatars, options, keys, about, save, page, orb, messages, running, send, stop, newChat, loadSession, sessions, refreshSessions, activity, runs, toast, toasts, speak, stopSpeaking, streaming, voice, startVoice, stopVoice, toggleMute, vision, capture, analyze, approvals, answerApproval, cameraOn])
  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>
}

// Live system numbers, refreshed while a page is open.
export function useSystem(intervalMs = 2500): SystemInfo | null {
  const [info, setInfo] = useState<SystemInfo | null>(null)
  useEffect(() => {
    let alive = true
    const tick = () => hx().desktopSystem().then((r) => { if (alive) setInfo(r) }).catch(() => { /* keep the last reading */ })
    tick()
    const id = setInterval(tick, intervalMs)
    return () => { alive = false; clearInterval(id) }
  }, [intervalMs])
  return info
}

// Live awareness and initiative status, refreshed while a page is open.
export function useAwareness(intervalMs = 4000): { awareness: AwarenessStatus | null; proactive: ProactiveStatus | null } {
  const [awareness, setAwareness] = useState<AwarenessStatus | null>(null)
  const [proactive, setProactive] = useState<ProactiveStatus | null>(null)
  useEffect(() => {
    let alive = true
    const tick = () => {
      hx().awarenessStatus().then((r) => { if (alive) setAwareness(r) }).catch(() => { /* keep the last reading */ })
      hx().proactiveStatus().then((r) => { if (alive) setProactive(r) }).catch(() => { /* keep the last reading */ })
    }
    tick()
    const id = setInterval(tick, intervalMs)
    return () => { alive = false; clearInterval(id) }
  }, [intervalMs])
  return { awareness, proactive }
}

// How long something was in front, in the smallest useful unit.
export const fmtSpan = (sec: number) => { const s = Math.max(0, Math.round(sec || 0)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` }

export const fmtBytes = (n: number) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`)
export const fmtDuration = (s: number) => { const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m` }
export const clock = (ts: number | string) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
