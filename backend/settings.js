// Helix - Settings schema
// One place that knows every user-changeable setting, its default, and how to
// validate it. The settings window sends patches; nothing outside this list can be
// changed from the UI, and API keys are never part of it.
const persona = require('./persona');
const AVATARS = ['classic', 'bolt', 'nova'];
const AVATAR_LABELS = { classic: 'Classic', bolt: 'Bolt (robot)', nova: 'Nova (AI core)' };
const KOKORO_VOICES = ['af_heart', 'af_bella', 'af_nicole', 'af_sarah', 'af_sky', 'am_adam', 'am_michael', 'bf_emma', 'bf_isabella', 'bm_george', 'bm_lewis'];
const DEFAULT_WAKE_WORDS = ['wake up helix', 'hi helix', 'hey helix', 'greeting helix'];
const MODEL_RE = /^[A-Za-z0-9._:\/-]{1,80}$/;
// The order users can put the providers in. Kept here so settings, the LLM
// client and the providers page cannot drift apart.
const PROVIDER_IDS = ['mistral', 'openrouter', 'custom', 'composio'];
const PROVIDER_LABELS = { mistral: 'Mistral', openrouter: 'OpenRouter', custom: 'Custom (OpenAI-compatible)', composio: 'Composio (SaaS tools)' };
const MAX_AGENT_STEPS = 40;

// Every choice the avatar's click menu can offer. `id` is what public/pet.js acts on,
// so teaching the pet a new action means adding it here AND handling that id in the
// pet page's handleOption. This is the single catalogue: the pet page renders from it
// and the settings window picks and orders from it, so the two cannot drift.
const PET_MENU = [
  { id: 'desktop',  icon: '🖥️', label: 'Open desktop' },
  { id: 'chat',     icon: '💬', label: 'Quick chat' },
  { id: 'talk',     icon: '🎤', label: 'Talk to me' },
  { id: 'settings', icon: '⚙️', label: 'Settings' },
  { id: 'wander',   icon: '🫧', label: 'Wander' },
  { id: 'avatar',   icon: '🎨', label: 'Change avatar' },
  { id: 'hide',     icon: '🙈', label: 'Hide me' },
  { id: 'quit',     icon: '👋', label: 'Quit' }
];
const PET_MENU_IDS = PET_MENU.map((m) => m.id);
// What the menu offers until the user says otherwise - the short list, because two of
// these (Wander, Change avatar) already live in the tray and duplicating them just
// made the menu longer. They stay AVAILABLE so trimming is the user's choice.
const DEFAULT_PET_MENU = ['desktop', 'chat', 'talk', 'settings', 'hide', 'quit'];

const DEFAULTS = Object.freeze({
  botName: 'Helix',
  avatar: 'bolt',
  model: 'ministral-3b-2512',
  visionModel: 'mistral-small-2603',
  wakeWords: DEFAULT_WAKE_WORDS,
  useLocalLlm: false,
  localModel: '',
  userName: '',
  persona: { preset: 'cute', ...persona.PRESETS.cute.traits, custom: '' },
  // The body Helix wears, and the persona that goes with it. `active` is an entry in
  // the avatar library (backend/avatars.js): a VRM/glTF model or a 2D image. The form
  // has its own name and manner so it can feel like a character without changing who
  // Helix is or what it may do.
  humanoid: {
    enabled: true,
    showInChat: true,
    // Shown on the desktop, as the companion, instead of the little pet face. This is
    // the switch an instruction flips when the user says "go humanoid" (see the
    // show_form tool), so it lives with the rest of the form's own settings.
    onDesktop: false,
    active: 'builtin:riri.vrm',
    name: 'Riri',
    preset: 'samantha',
    custom: 'Bright, warm and a little playful. Talks like a close friend, gets happy about small wins, and likes keeping the user company while they work.'
  },
  // No key fields here: a credential lives in .env and is never part of the settings
  // object (the settings header says so, and read_settings hands this to the model).
  providers: { order: [...PROVIDER_IDS], customBaseUrl: '', customModel: '', customVision: false },
  agent: { maxSteps: 8, persistRuns: true },
  // The camera and ambient awareness are the only permissions that start off: they
  // are the most personal, so each is a deliberate choice. Awareness means reading
  // which window is in front, which is why it is opt-in like the camera.
  permissions: { microphone: true, screen: true, files: true, computer: true, camera: false, awareness: false },
  // How much focus history to keep, and whether any of it is written to disk.
  awareness: { timelineMinutes: 60, persist: false },
  // Whether Helix may speak first, and how often. Off until the user asks for it;
  // the level only decides how talkative it is once it is on.
  proactive: { enabled: false, level: 'chatty', maxPerHour: 6, minGapMinutes: 5, quietHours: { from: '22:00', to: '07:00' }, speak: true },
  privacy: { privateSession: false },
  retention: { logDays: 90 },
  desktop: { companion: 'orb' },
  pet: { speakReplies: true, wanderIdle: true, showMoodLabel: true, menu: [...DEFAULT_PET_MENU] },
  // `cloud` is the online voice (backend/tts.js). Empty provider means Helix never
  // calls a voice API and keeps using the system voice and Kokoro.
  voice: { kokoroVoice: 'af_heart', streamReplies: true, trimSilence: true, cloud: { provider: '', voice: '', model: '', baseUrl: '' } },
  learning: { enabled: true },
  // inPageApprovals: show approval requests inside the Desktop instead of a system dialog (off by default).
  safety: { strict: false, inPageApprovals: false },
  // `hud` turns the chat window into the compact always-on-top read-out (no avatar,
  // no chips) while the conversation carries on unchanged behind it.
  ui: { alwaysOnTop: true, desktopZoom: 1.3, reduceMotion: false, theme: 'dark', onboarded: false, hud: false },
  startup: { launchAtLogin: false, openDesktop: false }
});

// How much Helix may say unprompted once the user has switched it on.
const PROACTIVE_LEVELS = ['facts', 'balanced', 'chatty'];

const bool = (v) => (typeof v === 'boolean' ? v : undefined);

const boolRule = (v) => { if (typeof v !== 'boolean') throw new Error('must be on or off'); return v; };
const intRange = (lo, hi) => (v) => { const n = Number(v); if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`whole number ${lo}-${hi}`); return n; };
// "22:00" style, 24-hour. Used for quiet hours.
const clockRule = (v) => {
  const s = String(v).trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) throw new Error('a 24-hour time like 22:00');
  return s;
};

// Each rule returns the cleaned value, or throws a short message.
const RULES = Object.assign(Object.create(null), {
  botName: (v) => { const s = String(v).trim(); if (!s || s.length > 24 || /[<>&"'`]/.test(s)) throw new Error('1-24 characters, no < > & quotes'); return s; },
  avatar: (v) => { if (!AVATARS.includes(v)) throw new Error('unknown avatar'); return v; },
  model: (v) => { if (!MODEL_RE.test(String(v))) throw new Error('letters, digits and . _ : / - only'); return String(v); },
  visionModel: (v) => { if (!MODEL_RE.test(String(v))) throw new Error('letters, digits and . _ : / - only'); return String(v); },
  wakeWords: (v) => {
    if (!Array.isArray(v)) throw new Error('must be a list');
    const out = [...new Set(v.map((w) => String(w).trim().toLowerCase()).filter(Boolean))];
    if (!out.length || out.length > 8) throw new Error('1-8 phrases');
    if (out.some((w) => w.length > 40 || !/^[a-z0-9' ]+$/.test(w))) throw new Error('letters, digits, apostrophes and spaces only (max 40)');
    return out;
  },
  useLocalLlm: (v) => { if (bool(v) === undefined) throw new Error('must be on or off'); return v; },
  localModel: (v) => { const s = String(v).trim(); if (!s) return ''; if (!MODEL_RE.test(s)) throw new Error('letters, digits and . _ : / - only'); return s; },
  'pet.speakReplies': (v) => { if (bool(v) === undefined) throw new Error('must be on or off'); return v; },
  'pet.wanderIdle': (v) => { if (bool(v) === undefined) throw new Error('must be on or off'); return v; },
  'pet.showMoodLabel': (v) => { if (bool(v) === undefined) throw new Error('must be on or off'); return v; },
  // Which choices the click menu shows, and in what order. Unlike providers.order this
  // IS a filter: anything left out is not shown, which is the whole point. An unknown
  // name is refused rather than dropped, so a typo cannot silently delete a choice,
  // and at least one must stay or the avatar would have nothing to offer when clicked.
  'pet.menu': (v) => {
    if (!Array.isArray(v)) throw new Error('must be a list');
    const out = [...new Set(v.map((x) => String(x).trim()).filter(Boolean))];
    const unknown = out.filter((x) => !PET_MENU_IDS.includes(x));
    if (unknown.length) throw new Error(`unknown choice: ${unknown.join(', ')}`);
    if (!out.length) throw new Error('keep at least one choice');
    return out;
  },
  'voice.kokoroVoice': (v) => { if (!KOKORO_VOICES.includes(v)) throw new Error('unknown voice'); return v; },
  'voice.streamReplies': boolRule,
  'voice.trimSilence': boolRule,
  // The online voice. Blank provider = off, so a half-filled section never makes
  // Helix start calling a voice API.
  'voice.cloud.provider': (v) => {
    const s = String(v == null ? '' : v).trim().toLowerCase();
    if (s && !['fish', 'groq', 'openai', 'custom'].includes(s)) throw new Error('fish, groq, openai, custom, or blank for off');
    return s;
  },
  'voice.cloud.voice': (v) => {
    const s = String(v == null ? '' : v).trim();
    if (s.length > 80 || !/^[\p{L}\p{N} .:/@_-]*$/u.test(s)) throw new Error('up to 80 letters, digits, . : / @ - spaces');
    return s;
  },
  'voice.cloud.model': (v) => { const s = String(v == null ? '' : v).trim(); if (!s) return ''; if (!MODEL_RE.test(s)) throw new Error('letters, digits and . _ : / - only'); return s; },
  'voice.cloud.baseUrl': (v) => {
    const s = String(v == null ? '' : v).trim();
    if (!s) return '';
    if (!/^https?:\/\/[^\s]{3,180}$/.test(s)) throw new Error('http(s) base URL, e.g. https://host/v1');
    return s.replace(/\/+$/, '');
  },
  'ui.hud': boolRule,
  'agent.maxSteps': (v) => { const n = intRange(1, MAX_AGENT_STEPS)(v); return n; },
  'agent.persistRuns': boolRule,
  // The order is a priority list, not a filter: any provider with a key stays
  // eligible, so adding a key can never silently do nothing. Names that are not in
  // the catalogue are refused rather than ignored.
  'providers.order': (v) => {
    if (!Array.isArray(v)) throw new Error('must be a list of providers');
    const out = [...new Set(v.map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
    const unknown = out.filter((x) => !PROVIDER_IDS.includes(x));
    if (unknown.length) throw new Error(`unknown provider: ${unknown.join(', ')}`);
    return [...out, ...PROVIDER_IDS.filter((x) => !out.includes(x))];
  },
  'providers.customBaseUrl': (v) => {
    const s = String(v).trim();
    if (!s) return '';
    if (!/^https?:\/\/[^\s]{3,180}$/.test(s)) throw new Error('http(s) base URL, e.g. https://api.example.com/v1');
    return s.replace(/\/+$/, '');
  },
  'providers.customModel': (v) => { const s = String(v).trim(); if (!s) return ''; if (!MODEL_RE.test(s)) throw new Error('letters, digits and . _ : / - only'); return s; },
  'providers.customVision': boolRule,
  'learning.enabled': (v) => { if (bool(v) === undefined) throw new Error('must be on or off'); return v; },
  'safety.strict': (v) => { if (bool(v) === undefined) throw new Error('must be on or off'); return v; },
  'ui.alwaysOnTop': (v) => { if (bool(v) === undefined) throw new Error('must be on or off'); return v; },
  'startup.launchAtLogin': (v) => { if (bool(v) === undefined) throw new Error('must be on or off'); return v; },
  'startup.openDesktop': (v) => { if (bool(v) === undefined) throw new Error('must be on or off'); return v; },
  userName: (v) => { const s = String(v).trim(); if (s.length > 40 || !/^[\p{L}\p{N} .'\u2019-]*$/u.test(s)) throw new Error('up to 40 letters, digits, spaces . \' -'); return s; },
  'persona.preset': (v) => { if (!persona.PRESET_IDS.includes(v)) throw new Error('unknown personality'); return v; },
  'persona.humor': intRange(0, 100), 'persona.formality': intRange(0, 100), 'persona.empathy': intRange(0, 100),
  'persona.proactiveness': intRange(0, 100), 'persona.creativity': intRange(0, 100),
  'persona.custom': (v) => { const s = String(v); if (s.length > 400 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s)) throw new Error('up to 400 characters of plain text'); return s.trim(); },
  // The humanoid form. The id is an avatar library entry (<builtin|user>:<file>),
  // never a path, and an empty id means no form is worn at all.
  'humanoid.enabled': boolRule,
  'humanoid.showInChat': boolRule,
  'humanoid.onDesktop': boolRule,
  'humanoid.active': (v) => {
    const s = String(v || '').trim();
    if (!s) return '';
    if (!/^(builtin|user):[A-Za-z0-9][A-Za-z0-9 ._-]{0,80}$/.test(s)) throw new Error('unknown avatar');
    return s;
  },
  'humanoid.name': (v) => { const s = String(v).trim(); if (!s || s.length > 24 || /[<>&"'`]/.test(s)) throw new Error('1-24 characters, no < > & quotes'); return s; },
  'humanoid.preset': (v) => { if (!persona.PRESET_IDS.includes(v)) throw new Error('unknown personality'); return v; },
  'humanoid.custom': (v) => { const s = String(v); if (s.length > 400 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s)) throw new Error('up to 400 characters of plain text'); return s.trim(); },
  'permissions.microphone': boolRule, 'permissions.screen': boolRule, 'permissions.files': boolRule, 'permissions.computer': boolRule,
  // Deliberately kept out of CHANGEABLE below: reading the active window is a
  // privacy switch, so only the user turns it on, never an instruction.
  'permissions.awareness': boolRule,
  'awareness.timelineMinutes': intRange(5, 480),
  'awareness.persist': boolRule,
  'proactive.enabled': boolRule,
  'proactive.level': (v) => { if (!PROACTIVE_LEVELS.includes(v)) throw new Error(`one of ${PROACTIVE_LEVELS.join(', ')}`); return v; },
  'proactive.maxPerHour': intRange(1, 12),
  'proactive.minGapMinutes': intRange(1, 120),
  // Two equal times mean no quiet hours at all, which is the only way to switch
  // them off without inventing a third state.
  'proactive.quietHours.from': clockRule,
  'proactive.quietHours.to': clockRule,
  'proactive.speak': boolRule,
  'privacy.privateSession': boolRule,
  'retention.logDays': (v) => { if (![0, 7, 30, 90].includes(Number(v))) throw new Error('0, 7, 30 or 90 days'); return Number(v); },
  'desktop.companion': (v) => { if (!['orb', 'avatar'].includes(v)) throw new Error('orb or avatar'); return v; },
  'ui.desktopZoom': (v) => { const n = Number(v); if (!(n >= 0.9 && n <= 1.8)) throw new Error('between 0.9 and 1.8'); return Math.round(n * 100) / 100; },
  'ui.reduceMotion': boolRule,
  'ui.theme': (v) => { if (!['dark', 'light', 'auto'].includes(v)) throw new Error('dark, light or auto'); return v; },
  'ui.onboarded': boolRule,
  'permissions.camera': boolRule,
  'safety.inPageApprovals': boolRule
});

function flatten(patch, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(patch || {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}

function getPath(obj, p) { return p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj); }
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function setPath(obj, p, val) {
  const keys = p.split('.');
  if (keys.some((k) => UNSAFE_KEYS.has(k))) throw new Error('unsafe setting path');
  let o = obj;
  for (const k of keys.slice(0, -1)) { if (!o[k] || typeof o[k] !== 'object') o[k] = {}; o = o[k]; }
  o[keys[keys.length - 1]] = val;
}

// The settings the UI sees: defaults filled in, bad stored values replaced.
function normalize(config = {}) {
  const out = JSON.parse(JSON.stringify(DEFAULTS));
  for (const key of Object.keys(RULES)) {
    const stored = getPath(config, key);
    if (stored === undefined) continue;
    try { setPath(out, key, RULES[key](stored)); } catch { /* keep default */ }
  }
  return out;
}

// Validate a patch against the whitelist. Returns { config, changed, errors }.
function applyPatch(config, patch) {
  const next = JSON.parse(JSON.stringify(config || {}));
  const errors = {};
  const changed = [];
  for (const [key, value] of Object.entries(flatten(patch))) {
    if (!Object.prototype.hasOwnProperty.call(RULES, key)) { errors[key] = 'not a setting'; continue; }
    try {
      const clean = RULES[key](value);
      if (JSON.stringify(getPath(next, key)) !== JSON.stringify(clean)) { setPath(next, key, clean); changed.push(key); }
    } catch (err) { errors[key] = err.message; }
  }
  return { config: next, changed, errors };
}

// The settings an instruction may change, and how to say each one. This is only how
// they are described to the agent: RULES above stays the single authority on what
// is valid, so nothing here can widen what is accepted.
const CHANGEABLE = [
  ['botName', 'what Helix is called'],
  ['userName', 'what Helix calls you'],
  ['avatar', `the pet avatar (${AVATARS.join(', ')})`],
  ['persona.preset', `personality (${persona.PRESET_IDS.join(', ')})`],
  ['humanoid.active', 'which avatar body is worn (an id from the avatar library, or empty)'],
  ['humanoid.onDesktop', 'show the humanoid form on the desktop, as the companion, instead of the pet face'],
  ['humanoid.name', 'the humanoid form\'s name'],
  ['humanoid.preset', `the humanoid form's manner (${persona.PRESET_IDS.join(', ')})`],
  ['persona.humor', 'humour, 0-100'], ['persona.formality', 'formality, 0-100'],
  ['persona.empathy', 'empathy, 0-100'], ['persona.proactiveness', 'proactiveness, 0-100'],
  ['persona.creativity', 'creativity, 0-100'],
  ['pet.speakReplies', 'speak replies out loud'],
  ['pet.wanderIdle', 'wander the desktop when idle'],
  ['pet.showMoodLabel', 'show the mood label'],
  ['pet.menu', `which choices the avatar menu offers and their order (${PET_MENU_IDS.join(', ')})`],
  ['ui.reduceMotion', 'reduce animation'],
  ['ui.desktopZoom', 'desktop zoom, 0.9-1.8'],
  ['ui.theme', 'colour theme (dark, light, auto)'],
  ['desktop.companion', 'desktop companion (orb or avatar)'],
  ['voice.kokoroVoice', 'which voice reads replies'],
  ['voice.streamReplies', 'start speaking before the reply is finished'],
  ['voice.trimSilence', 'trim silence from speech'],
  ['learning.enabled', 'learn about the user automatically'],
  ['wakeWords', 'wake phrases, 1-8 of them'],
  ['safety.strict', 'strict mode: ask before every action'],
  ['privacy.privateSession', 'private session: nothing saved'],
  ['permissions.microphone', 'microphone'], ['permissions.screen', 'screen vision'],
  ['permissions.files', 'file access'], ['permissions.computer', 'computer control'],
  ['retention.logDays', 'how long logs are kept (0, 7, 30 or 90)'],
  ['startup.launchAtLogin', 'start Helix with Windows'],
  ['startup.openDesktop', 'open the desktop window on start']
];

/** A compact read-out of what every changeable setting is right now. */
function snapshot(prefs) {
  return CHANGEABLE
    .map(([key]) => `${key}=${JSON.stringify(getPath(prefs || {}, key))}`)
    .join(', ');
}

/**
 * The current value of each named setting. This is how a caller confirms a change
 * actually landed instead of trusting that it asked for one.
 */
function values(prefs, keys) {
  const out = {};
  for (const key of keys || []) out[key] = getPath(prefs || {}, key);
  return out;
}

// Radio items for the tray and pet context menus.
function avatarMenuTemplate(current, onSelect) {
  return AVATARS.map((id) => ({ label: AVATAR_LABELS[id], type: 'radio', checked: id === current, click: () => onSelect(id) }));
}

module.exports = { PERSONA_PRESETS: persona.PRESETS, DEFAULTS, AVATARS, AVATAR_LABELS, KOKORO_VOICES, DEFAULT_WAKE_WORDS, PROVIDER_IDS, PROVIDER_LABELS, PET_MENU, PET_MENU_IDS, DEFAULT_PET_MENU, MAX_AGENT_STEPS, MODEL_RE, PROACTIVE_LEVELS, CHANGEABLE, normalize, applyPatch, snapshot, values, avatarMenuTemplate };
