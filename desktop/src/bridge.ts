// Types for the preload bridge (window.helix) and the settings the main process validates.
export type AvatarId = 'classic' | 'bolt' | 'nova'

export type AvatarKind = '3d' | '2d'
/** One character in the avatar library: a VRM/glTF model or a 2D image. */
export interface AvatarEntry { id: string; name: string; kind: AvatarKind; ext: string; size: number; builtin: boolean; addedAt?: number }
export interface AvatarData { success: boolean; avatar?: AvatarEntry; bytes?: Uint8Array; dataUrl?: string; error?: string; cancelled?: boolean }

/** One animation clip in the motion library: a Mixamo FBX or a glTF/GLB animation. */
export interface MotionEntry { id: string; name: string; ext: string; size: number; builtin: boolean; addedAt?: number }
export interface MotionData { success: boolean; motion?: MotionEntry; bytes?: Uint8Array; error?: string; cancelled?: boolean }
export interface MotionImport { success: boolean; motions?: MotionEntry[]; errors?: string[]; cancelled?: boolean; error?: string }

export interface Settings {
  botName: string
  avatar: AvatarId
  model: string
  visionModel: string
  wakeWords: string[]
  useLocalLlm: boolean
  userName: string
  persona: { preset: string; humor: number; formality: number; empathy: number; proactiveness: number; creativity: number; custom: string }
  humanoid: { enabled: boolean; showInChat: boolean; onDesktop: boolean; active: string; name: string; preset: string; custom: string }
  permissions: { microphone: boolean; screen: boolean; files: boolean; computer: boolean; camera: boolean; awareness: boolean }
  awareness: { timelineMinutes: number; persist: boolean }
  proactive: { enabled: boolean; level: ProactiveLevel; maxPerHour: number; minGapMinutes: number; quietHours: { from: string; to: string }; speak: boolean }
  privacy: { privateSession: boolean }
  retention: { logDays: number }
  desktop: { companion: 'orb' | 'avatar' }
  pet: { speakReplies: boolean; wanderIdle: boolean; showMoodLabel: boolean }
  voice: { kokoroVoice: string; streamReplies: boolean; trimSilence: boolean }
  providers: { order: ProviderId[]; customBaseUrl: string; customModel: string; customVision: boolean }
  agent: { maxSteps: number; persistRuns: boolean }
  learning: { enabled: boolean }
  safety: { strict: boolean; inPageApprovals: boolean }
  ui: { alwaysOnTop: boolean; desktopZoom: number; reduceMotion: boolean; theme: 'dark' | 'light' | 'auto'; onboarded: boolean }
  startup: { launchAtLogin: boolean; openDesktop: boolean }
}

export interface PersonaPreset { label: string; blurb: string; traits: Record<string, number>; style: string }
export type ProviderId = 'mistral' | 'openrouter' | 'custom'
export interface Options { avatars: AvatarId[]; avatarLabels: Record<string, string>; voices: string[]; personas: Record<string, PersonaPreset>; providers: ProviderId[]; providerLabels: Record<string, string> }
export interface Keys { mistral: boolean; openrouter: boolean; custom: boolean }
export interface About { version: string; platform: string; dataDir: string; envPath: string }
export interface ProviderInfo { id: ProviderId; label: string; model: string; visionCapable: boolean; docsUrl: string; configured: boolean; usable: boolean }
export interface ProviderSummary { order: ProviderId[]; customBaseUrl: string; customModel: string; customVision: boolean; providers: ProviderInfo[] }
export interface TaskPlanStep { step: string; status: 'pending' | 'doing' | 'done' | 'blocked' }
export interface SavedTask {
  id: string; prompt: string; status: 'running' | 'paused' | 'done' | 'stopped' | 'error' | 'cancelled';
  note: string; text: string; error: string; turns: number; steps: number; tools: string[]
  plan: { goal: string; note: string; total: number; done: number; steps: TaskPlanStep[] } | null
  startedAt: string; updatedAt: string; endedAt: string | null; resumable: boolean; resumeCount: number
}

export type ProactiveLevel = 'facts' | 'balanced' | 'chatty'
/** What the user is doing right now, read from the window in front of them. */
export interface Situation { app: string; title: string; focusSeconds: number; appSeconds: number; idleSeconds: number; away: boolean }
export interface FocusEpisode { app: string; title: string; seconds: number; since: string }
export interface AwarenessStatus {
  success: boolean; enabled: boolean; running: boolean; ticks: number; lastError: string | null
  persist: boolean; timelineMinutes: number; situation: Situation | null; recent: FocusEpisode[]
}
export interface ProactiveStatus {
  success: boolean; running: boolean; enabled: boolean; level: ProactiveLevel; canSee: boolean
  lastSpokenAt: number | null; lastText: string | null; lastError: string | null
  spokenLastHour: number; maxPerHour: number; quietNow: boolean; skips: Record<string, number>
}

export interface Fact { id: string; fact: string; category: string; importance: number; seen: number; source: string; updatedAt: string }
export interface AuditRow { ts: string; tool: string; decision: string; approved?: boolean; always?: boolean; reason?: string; args?: string }
export interface ToolInfo { name: string; description: string; parameters: string[]; trusted: boolean; updatedAt: string }

/** A file Helix can call: instructions (.txt) or code that runs in its own process (.js). */
export interface SkillEntry { name: string; title: string; kind: 'js' | 'text'; description: string; trusted: boolean; chars: number; updatedAt: string | null }
/** A recipe Helix reads and follows. Nothing in it is executed. */
export interface PlaybookEntry { name: string; title: string; description: string; steps: number; chars: number; updatedAt: string | null }
export interface LibraryInfo { success: boolean; skills: SkillEntry[]; playbooks: PlaybookEntry[] }
export interface TextFile { success: boolean; name?: string; kind?: string; text?: string; error?: string }
export interface Routine { id: string; task: string; label: string; when: string; fireAt: string; fireAtLabel: string; fired: boolean }
export interface SessionInfo { id: string; title: string; startedAt: string; messageCount: number; preview: string }
export interface FileEntry { name: string; path: string; dir: boolean; size: number; mtime: number; ext: string }

export interface SystemInfo {
  snapshot: { cpu: number; cpuCount: number; cpuModel: string; memory: { total: number; used: number }; appMemory: number; disk: { total: number; free: number; used: number } | null; network: boolean; uptime: number; host: string; platform: string }
  runtime: { lastProvider: string | null; lastMs: number | null; lastError: string | null; requests: number }
  services: {
    model: {
      model: string; provider: string | null; useLocal: boolean
      providers: { id: ProviderId; label: string; configured: boolean; usable: boolean }[]
      order: ProviderId[]; ready: ProviderId[]; customModel: string
    }
    local: { running: boolean; detail?: string | null }
    voice: { kokoro: boolean; vad: { mode: string; model: string; detail: string }; live: { state: string; mode: string } | null }
    speech: { whisper: boolean }
    vision: { key: boolean; allowed: boolean }
    computer: { shell: string; allowed: boolean }
    memory: { facts: number }
    reminders: { count: number }
    sessions: { count: number }
  }
}

// Every call returns a promise; results are plain objects the main process built.
type Fn<A extends unknown[] = [], R = any> = (...args: A) => Promise<R>
export interface Helix {
  settingsGet: Fn<[], { settings: Settings; options: Options; keys: Keys; about: About }>
  settingsSet: Fn<[Record<string, unknown>], { success: boolean; errors: Record<string, string>; settings: Settings }>
  onSettingsChanged: (cb: (s: Settings) => void) => void
  onDesktopPage: (cb: (page: string) => void) => void
  onAgentProgress: (cb: (p: any) => void) => void
  onRoutineFired: (cb: (r: Routine) => void) => void
  chatState: Fn<[], { messages: any[]; running: { origin: string; startedAt: number; prompt: string } | null; streaming: string; steps: any[] }>
  chatNew: Fn<[], { success: boolean }>
  chatLoad: Fn<[string], { success: boolean; error?: string }>
  onChatEvent: (cb: (e: any) => void) => void
  chatAgent: Fn<[string], { success: boolean; result?: { text: string; toolsUsed: unknown[]; stopped?: boolean; paused?: boolean; runId?: string; note?: string }; error?: string }>
  agentStop: Fn
  // Live voice: frames of 16 kHz audio up, finished turns and streamed speech back.
  voiceLiveStart: Fn<[Record<string, unknown>?], { success: boolean; mode?: string; error?: string }>
  voiceLivePush: Fn<[Float32Array], { success: boolean; text?: string; error?: string }>
  voiceLiveStop: Fn
  voiceLiveSpeaking: Fn<[boolean]>
  voiceLiveStatus: Fn
  onVoiceLive: (cb: (p: any) => void) => void
  // API providers: status is booleans, keys are write-only.
  providersStatus: Fn<[], { success: boolean; summary: ProviderSummary; keys: Keys; envPath: string }>
  providerSetKey: Fn<[ProviderId, string], { success: boolean; configured?: boolean; env?: string; error?: string }>
  providerTest: Fn<[ProviderId], { success: boolean; provider?: string; model?: string; ms?: number; reply?: string; error?: string }>
  // Long tasks Helix saved to carry on later.
  tasksList: Fn<[], { success: boolean; tasks: SavedTask[] }>
  tasksGet: Fn<[string], { success: boolean; task?: SavedTask; error?: string }>
  tasksResume: Fn<[string], { success: boolean; result?: { text: string; paused?: boolean; runId?: string; note?: string }; error?: string }>
  tasksCancel: Fn<[string], { success: boolean }>
  tasksDelete: Fn<[string], { success: boolean }>
  tasksClearFinished: Fn<[], { success: boolean; cleared: number }>
  whisperTranscribeBase64: Fn<[string], { success: boolean; text?: string; silent?: boolean; error?: string }>
  synthesizeKokoro: Fn<[string, string], { success: boolean; filePath?: string; trimmedMs?: number; mouth?: { rate: number; values: Float32Array }; error?: string }>
  desktopOpen: Fn<[string?]>
  desktopSystem: Fn<[], SystemInfo>
  desktopScreenCapture: Fn<[], { success: boolean; image?: string; error?: string }>
  desktopScreenAnalyze: Fn<[string?], { success: boolean; text?: string; image?: string; error?: string }>
  desktopImageAnalyze: Fn<[string, string?], { success: boolean; text?: string; error?: string }>
  petPreview: Fn<[string], boolean>
  approvalAnswer: Fn<[string, 'once' | 'always' | 'deny'], { success: boolean; error?: string }>
  onApprovalRequest: (cb: (r: { id: string; tool: string; reason: string; summary: string; allowAlways: boolean; expiresInMs: number }) => void) => void
  onApprovalClosed: (cb: (info: { id: string; reason: string }) => void) => void
  desktopStorage: Fn<[], { success: boolean; sizes: Record<string, number> }>
  desktopStorageClear: Fn<[string], { success: boolean; cancelled?: boolean; error?: string }>
  memoryList: Fn<[], Fact[]>
  memoryAdd: Fn<[string], { success: boolean; error?: string; remembered?: string }>
  memoryUpdate: Fn<[string, string], { success: boolean; error?: string }>
  memoryForget: Fn<[string], { success: boolean; error?: string }>
  memoryClear: Fn<[], { success: boolean; cleared?: number; cancelled?: boolean }>
  memoryExport: Fn<[], { success: boolean; path?: string; count?: number; cancelled?: boolean }>
  libraryList: Fn<[], LibraryInfo>
  skillGet: Fn<[string], TextFile>
  skillSave: Fn<[string, 'js' | 'text', string], { success: boolean; error?: string }>
  skillRemove: Fn<[string], { success: boolean; cancelled?: boolean; error?: string }>
  playbookGet: Fn<[string], TextFile>
  playbookSave: Fn<[string, string], { success: boolean; error?: string }>
  playbookRemove: Fn<[string], { success: boolean; cancelled?: boolean; error?: string }>
  toolsList: Fn<[], ToolInfo[]>
  toolsUntrust: Fn<[string]>
  toolsDelete: Fn<[string], { success: boolean; cancelled?: boolean }>
  auditRecent: Fn<[], AuditRow[]>
  routineAdd: Fn<[string, string, string?], { success: boolean; error?: string }>
  routineList: Fn<[], { success: boolean; routines: Routine[] }>
  routineRemove: Fn<[string], { success: boolean }>
  sessionList: Fn<[], { success: boolean; sessions: SessionInfo[] }>
  sessionGet: Fn<[string], { success: boolean; session?: { id: string; title: string; messages: { role: string; content: string }[] } }>
  sessionDelete: Fn<[string], { success: boolean }>
  sessionExportMarkdown: Fn<[string], { success: boolean; markdown?: string; error?: string }>
  filesRoots: Fn<[], { success: boolean; roots?: { id: string; label: string; path: string }[]; error?: string }>
  filesList: Fn<[string], { success: boolean; path?: string; parent?: string | null; entries?: FileEntry[]; truncated?: boolean; error?: string }>
  filesPreview: Fn<[string], { success: boolean; previewable?: boolean; text?: string; truncated?: boolean; size?: number; note?: string; error?: string }>
  filesOpen: Fn<[string], { success: boolean; error?: string }>
  filesReveal: Fn<[string], { success: boolean; error?: string }>
  // The avatar library: 3D models are read as bytes, 2D art as a data URL.
  avatarsList: Fn<[], { success: boolean; avatars: AvatarEntry[] }>
  avatarsRead: Fn<[string], AvatarData>
  avatarsImport: Fn<[], AvatarData>
  avatarsRemove: Fn<[string], { success: boolean; error?: string }>
  // The motion library: clips retargeted onto the humanoid's own skeleton.
  motionsList: Fn<[], { success: boolean; motions: MotionEntry[] }>
  motionsRead: Fn<[string], MotionData>
  motionsImport: Fn<[], MotionImport>
  motionsRemove: Fn<[string], { success: boolean; error?: string }>
  openDataFolder: Fn
  localLlmStatus: Fn
  awarenessStatus: Fn<[], AwarenessStatus>
  proactiveStatus: Fn<[], ProactiveStatus>
  windowClose: Fn
}

declare global {
  interface Window {
    helix: Helix
    Avatars?: { render: (id: string) => string; ids: () => string[] }
  }
}

export const hx = (): Helix => window.helix
