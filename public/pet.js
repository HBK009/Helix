// Helix - Desktop pet bubble controller.
// Runs in the small transparent always-on-top window.
//
// Interaction rules the user asked for:
//   - Hovering only makes the avatar react. It never opens a window.
//   - Clicking makes an expression and shows an options menu. It still never
//     opens a window by itself; the user picks what to open from the menu.
//   - The mic makes the avatar chatable by voice: you speak, Helix answers out
//     loud, and a small speech bubble appears ONLY while it is responding.

const $root = document.getElementById('pet-root') || document.querySelector('.pet-root');
const $bubble = document.getElementById('petBubble');
const $face = document.querySelector('.pet-face');
const $eyes = document.querySelector('.eyes');
const $expression = document.getElementById('petExpression');
const $mood = document.getElementById('petMood');

const $speech = document.getElementById('petSpeech');
const $speechText = document.getElementById('petSpeechText');
const $options = document.getElementById('petOptions');
const $settings = document.getElementById('petSettings');
const $mic = document.getElementById('petMic');
const $form = document.getElementById('petForm');

const MOODS = {
  happy: { emoji: '😊', label: 'Ready!' },
  thinking: { emoji: '🤔', label: 'Thinking...' },
  excited: { emoji: '🤩', label: 'Yay!' },
  listening: { emoji: '👂', label: 'Listening' },
  working: { emoji: '⚡', label: 'Working' },
  done: { emoji: '✨', label: 'All done!' },
  confused: { emoji: '❓', label: 'Hmm?' },
  error: { emoji: '😅', label: 'Oops!' },
  sleepy: { emoji: '😴', label: 'Sleepy' }
};

const LOOK_DIRECTIONS = ['looking-left', 'looking-right', 'looking-up', 'looking-down'];

// ─── Local preferences (kept in the pet window, mirrored to config.json) ───
const prefs = {
  speakReplies: true,
  wanderIdle: true,
  showMoodLabel: true
};

// Which choices the click menu offers, and in what order. The catalogue comes from
// the main process (PET_MENU in backend/settings.js) and the user's pick from
// pet.menu, so this page never invents a choice the pet cannot actually perform.
// Until both arrive, the six default buttons written out in pet.html stand.
let menuCatalogue = null;
let menuIds = null;

/**
 * Rebuild the click menu from the user's choice. Rebuilt rather than hidden, so a
 * choice that is switched off cannot be reached by tabbing to it, and the order is
 * the order the user asked for rather than the order the buttons were written in.
 */
function renderMenu() {
  if (!menuCatalogue || !Array.isArray(menuIds) || !menuIds.length) return;
  const byId = new Map(menuCatalogue.map((entry) => [entry.id, entry]));
  $options.textContent = '';
  const title = document.createElement('div');
  title.className = 'pet-options-title';
  title.textContent = 'What should I do?';
  $options.append(title);
  for (const id of menuIds) {
    const entry = byId.get(id);
    if (!entry) continue;   // an id the pet page cannot act on is simply skipped
    const button = document.createElement('button');
    button.id = 'opt' + id.charAt(0).toUpperCase() + id.slice(1);
    button.className = 'pet-option' + (id === 'quit' ? ' danger' : '');
    button.dataset.action = id;
    button.setAttribute('role', 'menuitem');
    const icon = document.createElement('span');
    icon.textContent = entry.icon;
    button.append(icon, document.createTextNode(` ${entry.label}`));
    $options.append(button);
  }
}

let isBusy = false;          // a listen/answer cycle is in flight
let isInteractive = false;   // is the pointer over something clickable
let currentAudio = null;
let lastIdleMood = 'happy';

/**
 * Call a preload bridge function only if it exists, so the page never throws.
 */
function bridge(name, ...args) {
  const fn = window.helix && window.helix[name];
  if (typeof fn !== 'function') return undefined;
  try {
    return fn(...args);
  } catch (err) {
    console.warn(`pet bridge ${name} failed:`, err.message);
    return undefined;
  }
}

/**
 * The window is bigger than the avatar and mostly transparent. Tell the main
 * process when the pointer is over something clickable so the empty padding
 * never blocks clicks meant for the desktop underneath.
 */
function setInteractive(next) {
  if (next === isInteractive) return;
  isInteractive = next;
  bridge('petSetInteractive', next);
}

/**
 * Tell the main process how big this page really is. On Windows a transparent
 * frameless window reports an inflated size from getBounds()/getSize() that drifts
 * as the window is moved, but the avatar is measured from the window's edges, so
 * main needs the true content size to work out where the avatar is.
 */
function reportSize() {
  bridge('petReportSize', { width: window.innerWidth, height: window.innerHeight });
}

// ─── Drag the avatar around the desktop ─────────────────────────────────
// Press and move past a few pixels to drag; a plain press-and-release is still a
// click. The main process follows the cursor on the screen, so this page only says
// "dragging started" and "dragging ended" (see backend/petdrag.js for why).
const petStage = document.querySelector('.pet-stage') || $root;
const DRAG_THRESHOLD_PX = 5;
let dragState = null;           // { x, y, active }
let suppressClickUntil = 0;     // a drag must not also count as a click

function endDrag() {
  if (!dragState) return;
  const wasDragging = dragState.active;
  dragState = null;
  if (wasDragging) {
    bridge('petDragEnd');
    suppressClickUntil = Date.now() + 250;
    petStage.classList.remove('dragging');
  }
}

if (petStage) {
  petStage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('.pet-options, .pet-settings, .pet-mic, .pet-speech')) return;
    dragState = { x: e.screenX, y: e.screenY, active: false };
    // Keep receiving moves and the release even when the pointer leaves the window.
    try { petStage.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
  });
  petStage.addEventListener('pointermove', (e) => {
    if (!dragState || dragState.active) return;
    if (Math.hypot(e.screenX - dragState.x, e.screenY - dragState.y) < DRAG_THRESHOLD_PX) return;
    dragState.active = true;
    petStage.classList.add('dragging');
    closePanels();
    bridge('petDragStart');
  });
  petStage.addEventListener('pointerup', endDrag);
  petStage.addEventListener('pointercancel', endDrag);
  petStage.addEventListener('lostpointercapture', endDrag);
  window.addEventListener('blur', endDrag);
}

function markInteractiveTargets() {
  document.addEventListener('mousemove', (event) => {
    // While dragging, the main process owns the pointer. The window lags the
    // cursor, so a transient "not over the avatar" reading here would switch
    // desktop click-through back on and swallow the pointerup that ends the drag.
    if (dragState) return;
    const target = event.target;
    const hit = target && target.closest
      ? target.closest('.pet-stage, .pet-options, .pet-settings')
      : null;
    setInteractive(Boolean(hit));
  }, { passive: true });
}

// ─── Expressions ────────────────────────────────────────────────────────────

function setMood(mood) {
  const entry = MOODS[mood] || MOODS.happy;
  $expression.textContent = entry.emoji;
  $mood.textContent = entry.label;

  // Mood classes live on the face so the hover/transform rules stay intact.
  $face.className = 'pet-face';
  // Remove every mood class first, then apply only the active one, otherwise
  // modifiers such as mood-working and mood-error would all apply at once.
  for (const key of Object.keys(MOODS)) {
    $face.classList.remove(`mood-${key}`);
  }
  $face.classList.add(`mood-${mood}`);
  setFormState(mood === 'listening' ? 'listening' : mood === 'thinking' || mood === 'working' ? 'thinking' : 'idle');
}

/**
 * Replay a one-shot animation by forcing a reflow between class swaps.
 */
function playAnimation(className, durationMs) {
  $face.classList.remove(className);
  void $face.offsetHeight;
  $face.classList.add(className);
  setTimeout(() => $face.classList.remove(className), durationMs);
}

// Until this moment the eyes belong to a deliberate look (see look() below) and the
// idle drift must leave them alone.
let lookHoldUntil = 0;
let gazeTimer = null;

// How far the eyes travel, and how much the gaze tips, for a look in one direction.
// Two pixels reads as nothing at all, which is what "look at that" used to be.
const GAZE_PX = 6;
const GAZE_TILT_DEG = 7;

/** Let go of the deliberate look and hand the eyes back to the idle drift. */
function resetGaze() {
  if (gazeTimer) { clearTimeout(gazeTimer); gazeTimer = null; }
  $eyes.style.removeProperty('--gaze-x');
  $eyes.style.removeProperty('--gaze-y');
  $eyes.style.removeProperty('--gaze-tilt');
}

/**
 * Turn the eyes toward something the main process asked for. Main sends a unit vector
 * (see spatial.gazeBetween) so the avatar aims at the real point instead of snapping
 * to one of four words - and a few pixels of travel instead of the two that made the
 * old glance invisible. The direction class is set as well, so a look is still
 * readable as a facing. A bare direction string is accepted too.
 */
function look(payload, holdMs = 6000) {
  const vector = payload && typeof payload === 'object' ? payload : null;
  // The word naming the facing travels with the vector, so a look is readable as a
  // direction as well as a pixel offset.
  const direction = vector ? vector.direction : (typeof payload === 'string' ? payload : null);
  const className = direction ? `looking-${direction}` : null;
  if (className && !LOOK_DIRECTIONS.includes(className)) return;

  LOOK_DIRECTIONS.forEach((c) => $eyes.classList.remove(c));
  if (className) $eyes.classList.add(className);

  if (vector && Number.isFinite(vector.dx) && Number.isFinite(vector.dy)) {
    // Normalise first, so a caller can never fling the eyes off the face.
    const length = Math.hypot(vector.dx, vector.dy) || 1;
    const nx = vector.dx / length;
    const ny = vector.dy / length;
    $eyes.style.setProperty('--gaze-x', `${(nx * GAZE_PX).toFixed(2)}px`);
    $eyes.style.setProperty('--gaze-y', `${(ny * GAZE_PX).toFixed(2)}px`);
    $eyes.style.setProperty('--gaze-tilt', `${(nx * GAZE_TILT_DEG).toFixed(2)}deg`);
    if (gazeTimer) clearTimeout(gazeTimer);
    gazeTimer = setTimeout(() => { gazeTimer = null; resetGaze(); }, holdMs);
  }
  lookHoldUntil = Date.now() + holdMs;
}

/**
 * Occasionally shift the eyes so the pet looks around while idling.
 */
function startIdleLooking() {
  let index = 0;
  setInterval(() => {
    // Skip while hovered or while a mood is animating, to avoid fighting CSS.
    if ($bubble.classList.contains('hovered') || isBusy) return;
    // A deliberate look holds the eyes for a moment.
    if (Date.now() < lookHoldUntil) return;
    LOOK_DIRECTIONS.forEach((c) => $eyes.classList.remove(c));
    $eyes.classList.add(LOOK_DIRECTIONS[index % LOOK_DIRECTIONS.length]);
    index++;
  }, 5200);
}

// ─── Speech bubble ──────────────────────────────────────────────────────────

/**
 * Show the reply in a small bubble. This is the only thing that reveals text,
 * and it is shown only while Helix is actually responding.
 */
function showSpeech(text, { thinking = false, durationMs = 0 } = {}) {
  $speechText.textContent = text;
  $speech.classList.toggle('thinking', thinking);
  $speech.classList.add('visible');
  if (durationMs > 0) {
    setTimeout(hideSpeech, durationMs);
  }
}

function hideSpeech() {
  $speech.classList.remove('visible');
}

function thinkingBubble(text = 'Thinking...') {
  showSpeech(text, { thinking: true });
}

// ─── Options and settings panels ────────────────────────────────────────────

function toggleOptions(force) {
  const show = force !== undefined ? force : !$options.classList.contains('visible');
  $options.classList.toggle('visible', show);
  if (show) $settings.classList.remove('visible');
}

function toggleSettings(force) {
  const show = force !== undefined ? force : !$settings.classList.contains('visible');
  $settings.classList.toggle('visible', show);
  if (show) $options.classList.remove('visible');
}

function closePanels() {
  $options.classList.remove('visible');
  $settings.classList.remove('visible');
}

async function persistPrefs() {
  const config = await bridge('getConfig');
  if (!config) return;
  try {
    config.pet = { ...(config.pet || {}), ...prefs };
    await bridge('saveConfig', config);
  } catch (err) {
    console.warn('could not save pet prefs:', err.message);
  }
}

let kokoroVoice = 'af_heart';

function applySettings(settings) {
  if (!settings) return;
  const saved = settings.pet || {};
  prefs.speakReplies = saved.speakReplies !== false;
  prefs.wanderIdle = saved.wanderIdle !== false;
  prefs.showMoodLabel = saved.showMoodLabel !== false;
  menuIds = Array.isArray(saved.menu) && saved.menu.length ? saved.menu : null;
  renderMenu();
  if (settings.voice && settings.voice.kokoroVoice) kokoroVoice = settings.voice.kokoroVoice;
  if (window.Avatars) window.Avatars.apply(settings.avatar);
  // The body reads reduced motion from the document, like every other animation here.
  document.documentElement.classList.toggle('reduce-motion', !!(settings.ui && settings.ui.reduceMotion));
  applyPrefs();
  applyForm(settings);
}

async function loadPrefs() {
  const res = await bridge('settingsGet');
  if (res && res.options && Array.isArray(res.options.petMenu)) menuCatalogue = res.options.petMenu;
  applySettings(res && res.settings);
}

function applyPrefs() {
  if ($root) $root.classList.toggle('no-mood-label', !prefs.showMoodLabel);
  const setSpeak = document.getElementById('setSpeak');
  const setWander = document.getElementById('setWander');
  const setLabel = document.getElementById('setMoodLabel');
  if (setSpeak) setSpeak.checked = prefs.speakReplies;
  if (setWander) setWander.checked = prefs.wanderIdle;
  if (setLabel) setLabel.checked = prefs.showMoodLabel;
}

// ─── The humanoid form ──────────────────────────────────────────────────────
// Helix can wear its humanoid body here instead of the pet face. Which one is on
// screen is a setting (humanoid.onDesktop), so an instruction can switch it and the
// Avatar page can too; nothing about this window is special-cased for the chat.
//
// The body itself is built into public/humanoid.js and only added to the page when it
// is actually wanted, so a companion showing the pet face never loads a 3D renderer.
let formMode = 'pet';
let formId = '';        // the avatar the page is trying to show
let formAsset = '';     // what is actually mounted ('body:<id>' or 'art:<id>')
let formBundle = null;
let formSpeaking = false;

function loadFormBundle() {
  if (window.HelixForm) return Promise.resolve(window.HelixForm);
  if (formBundle) return formBundle;
  formBundle = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'humanoid.js';
    script.onload = () => (window.HelixForm ? resolve(window.HelixForm) : reject(new Error('the 3D view did not start')));
    script.onerror = () => reject(new Error('public/humanoid.js is missing. Run "npm run desktop:build" once.'));
    document.head.appendChild(script);
  });
  return formBundle;
}

function setFormState(state) {
  if (window.HelixForm) window.HelixForm.setState(formSpeaking ? 'speaking' : state);
}

/** Talking is the one state both the face and the body have to agree on. */
function setFormSpeaking(on) {
  formSpeaking = on;
  $face.classList.toggle('talking', on);
  setFormState(on ? 'speaking' : 'idle');
}

function clearForm() {
  formAsset = '';
  if (window.HelixForm) window.HelixForm.unmount();
  $form.textContent = '';
}

/** Show one avatar in the stage: a 3D model through the body renderer, or a picture. */
async function mountForm(id) {
  const res = await bridge('avatarsRead', id);
  if (formId !== id || formMode !== 'humanoid') return;   // switched away meanwhile
  if (!res || !res.success) {
    clearForm();
    showSpeech(res && res.error ? `I can't put that body on: ${res.error}` : "I can't open that body of mine.", { durationMs: 5500 });
    return;
  }
  if (res.dataUrl) {
    clearForm();
    const art = document.createElement('img');
    art.className = 'pet-form-art';
    art.alt = 'Helix';
    art.src = res.dataUrl;
    $form.appendChild(art);
    formAsset = 'art:' + id;
    return;
  }
  try {
    const api = await loadFormBundle();
    if (formId !== id || formMode !== 'humanoid') return;
    clearForm();
    api.mount($form, id);
    formAsset = 'body:' + id;
  } catch (err) {
    clearForm();
    showSpeech(`I can't show my body: ${err.message}`, { durationMs: 6500 });
  }
}

/**
 * Put the companion in the form the settings ask for. Called on load and on every
 * settings change, so a switch made by an instruction and one made in Settings land
 * in exactly the same place.
 */
function applyForm(settings) {
  const humanoid = (settings && settings.humanoid) || {};
  const want = humanoid.onDesktop && humanoid.enabled && humanoid.active ? 'humanoid' : 'pet';
  formMode = want;
  document.documentElement.dataset.form = want;
  if (want === 'pet') {
    if (formAsset) clearForm();
    return;
  }
  const wanted = humanoid.active;
  if (wanted === formId && formAsset) return;   // already wearing it
  formId = wanted;
  void mountForm(wanted);
}

// What the body is doing, and when it cannot be shown at all.
window.addEventListener('helix-form-status', (event) => {
  const detail = event.detail || {};
  if (detail.status === 'error') {
    setMood('error');
    showSpeech(detail.message || "I can't show that body of mine.", { durationMs: 6500 });
  } else if (detail.status === 'loading' && formMode === 'humanoid') {
    thinkingBubble('Getting into my body…');
  } else if (detail.status === 'ready') {
    hideSpeech();
  }
});

/**
 * How much of its window the visible companion may use. The main process owns the
 * window size (it resizes it for the taller body), so it is also the one that says
 * where the body sits inside it.
 */
function applyFormBox(box) {
  if (!box) return;
  const style = document.documentElement.style;
  if (Number.isFinite(box.width)) style.setProperty('--form-w', `${Math.round(box.width)}px`);
  if (Number.isFinite(box.height)) style.setProperty('--form-h', `${Math.round(box.height)}px`);
  if (Number.isFinite(box.right)) style.setProperty('--form-right', `${Math.round(box.right)}px`);
  if (Number.isFinite(box.bottom)) style.setProperty('--form-bottom', `${Math.round(box.bottom)}px`);
}

// ─── Voice: capture, transcribe, answer ─────────────────────────────────────

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function downsampleTo16k(input, inputRate) {
  if (!inputRate || inputRate === 16000) return input;
  const ratio = inputRate / 16000;
  const length = Math.round(input.length / ratio);
  const output = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const position = i * ratio;
    const index = Math.floor(position);
    const weight = position - index;
    const a = input[index] || 0;
    const b = input[index + 1] || 0;
    output[i] = a * (1 - weight) + b * weight;
  }
  return output;
}

function encodeWavFromFloat32(samples, sampleRate) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeString = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeString(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    let s = samples[i];
    if (!Number.isFinite(s)) s = 0;
    s = Math.max(-1, Math.min(1, s));
    view.setInt16(offset, Math.round(s * 32767), true);
    offset += 2;
  }
  return buffer;
}

function stopCurrentAudio() {
  // The system voice is cut off in the same breath as a Kokoro clip.
  if (voiceAgent) voiceAgent.stop();
  if (currentAudio) {
    try { currentAudio.pause(); } catch {}
    currentAudio = null;
  }
  if (window.HelixForm) window.HelixForm.clearVoice();
  try { if ('speechSynthesis' in window) speechSynthesis.cancel(); } catch {}
}

/**
 * Record from the microphone, transcribe locally, ask the agent, then speak
 * the reply while showing it in the bubble.
 */
async function voiceChat() {
  if (isBusy) return;
  isBusy = true;
  closePanels();
  stopCurrentAudio();

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    isBusy = false;
    setMood('error');
    showSpeech("I can't reach your microphone. Check permissions 😅", { durationMs: 4000 });
    return;
  }

  $mic.classList.add('listening');
  setMood('listening');
  showSpeech('Listening... speak now! 🎤');

  const MAX_MS = 10000;
  let samples;
  let sampleRate;

  try {
    const audioContext = new (window.AudioContext || window.webkitAudioContext)();
    const input = audioContext.createMediaStreamSource(stream);
    const processor = audioContext.createScriptProcessor(4096, 1, 1);
    const chunks = [];
    let stopped = false;

    processor.onaudioprocess = (event) => {
      if (stopped) return;
      chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
    };
    processor.connect(audioContext.destination);
    input.connect(processor);

    sampleRate = audioContext.sampleRate;
    const startedAt = Date.now();
    while (!stopped && Date.now() - startedAt < MAX_MS) {
      await new Promise((r) => setTimeout(r, 150));
    }
    stopped = true;

    try { processor.disconnect(); } catch {}
    try { input.disconnect(); } catch {}
    try { await audioContext.close(); } catch {}

    const total = chunks.reduce((sum, c) => sum + c.length, 0);
    samples = new Float32Array(total);
    let offset = 0;
    for (const c of chunks) {
      samples.set(c, offset);
      offset += c.length;
    }
  } finally {
    stream.getTracks().forEach((t) => t.stop());
    $mic.classList.remove('listening');
  }

  if (!samples || !samples.length) {
    isBusy = false;
    setMood('confused');
    showSpeech("I didn't hear anything 🤔", { durationMs: 3000 });
    return;
  }

  // ─── Transcribe ───
  setMood('working');
  thinkingBubble('Getting that... 🧠');

  const wav = encodeWavFromFloat32(downsampleTo16k(samples, sampleRate), 16000);
  const base64 = bytesToBase64(new Uint8Array(wav));

  let transcript;
  try {
    const result = await bridge('whisperTranscribeBase64', base64);
    transcript = result && result.success ? (result.text || '').trim() : '';
    if (!transcript) {
      isBusy = false;
      setMood('confused');
      showSpeech(
        result && result.silent ? "I didn't catch that. Try again! 😊" : "I couldn't understand that 😅",
        { durationMs: 3500 }
      );
      return;
    }
  } catch (err) {
    isBusy = false;
    setMood('error');
    showSpeech('Speech recognition failed 😅', { durationMs: 3500 });
    return;
  }

  // ─── Ask the agent ───
  thinkingBubble(`You said: "${transcript}"`);

  let reply = '';
  try {
    const res = await bridge('chatAgent', transcript, []);
    // chat-agent wraps the agent result: { success, result: { text, toolsUsed } }.
    const payload = (res && res.result) || res || {};
    reply = payload.text || payload.reply || payload.message || '';
    if (!reply && res && res.error) {
      isBusy = false;
      setMood('error');
      showSpeech(`I hit a problem: ${res.error}`, { durationMs: 4000 });
      return;
    }
  } catch (err) {
    reply = '';
  }

  if (!reply) {
    isBusy = false;
    setMood('error');
    showSpeech("I couldn't think of a reply 😅", { durationMs: 3500 });
    return;
  }

  // ─── Answer: speak it, and show it only while responding ───
  setMood('excited');
  showSpeech(reply);

  // Online the system voice answers at once; Kokoro is the voice that always exists
  // here, so it answers when no system voice turns out to be installed.
  if (prefs.speakReplies && fastVoiceReady()) {
    if (await speakFast(reply)) return;
  }

  if (prefs.speakReplies) {
    try {
      const tts = await bridge('synthesizeKokoro', reply.slice(0, 250), kokoroVoice);
      if (tts && tts.success && tts.filePath) {
        const url = 'file:///' + tts.filePath.replace(/\\/g, '/');
        const clip = new Audio(url);
        currentAudio = clip;
        // The clip carries a small loudness curve from the main process. Handing it
        // and the clip's own clock to the body is what makes the mouth follow the
        // words instead of flapping on a timer.
        if (window.HelixForm) {
          if (tts.mouth && tts.mouth.values && tts.mouth.values.length) window.HelixForm.voice(tts.mouth, () => clip.currentTime);
          else window.HelixForm.clearVoice();
        }
        // The mouth opens when the sound does, not while the clip is being prepared.
        clip.onplaying = () => setFormSpeaking(true);
        clip.onended = () => {
          if (window.HelixForm) window.HelixForm.clearVoice();
          setFormSpeaking(false);
          finishSpeaking();
        };
        clip.onerror = () => {
          if (window.HelixForm) window.HelixForm.clearVoice();
          setFormSpeaking(false);
          fallbackSpeak(reply);
        };
        await clip.play();
        return;
      }
    } catch (err) {
      // fall through to the browser voice
    }
  }
  fallbackSpeak(reply);
}

/**
 * Browser speech synthesis, used when Kokoro is unavailable or the machine is online.
 * It starts in milliseconds, so it is the fast path; the avatar only shows its
 * talking state from the moment the voice actually sounds.
 */
function fallbackSpeak(text) {
  try {
    if ('speechSynthesis' in window) {
      const clean = text.slice(0, 250);
      const utterance = new SpeechSynthesisUtterance(clean);
      // No clip to measure, so the body keeps its own (small) speaking motion.
      if (window.HelixForm) window.HelixForm.clearVoice();
      utterance.onstart = () => setFormSpeaking(true);
      utterance.onend = finishSpeaking;
      utterance.onerror = finishSpeaking;
      speechSynthesis.speak(utterance);
      return;
    }
  } catch (err) {
    // ignore
  }
  finishSpeaking();
}

// ─── The voice agent ────────────────────────────────────────
// public/voiceagent.js speaks with the operating system's own voice, sentence by
// sentence, so there is no model to load and no clip to synthesise first. It is used
// whenever the network is up; Kokoro takes over offline, where a local model is the
// only voice there is.
let voiceAgent = null;

function networkOnline() {
  try {
    if (window.NetworkState) return window.NetworkState.isOnline();
    return navigator.onLine !== false;
  } catch (err) { return true; }
}

function fastVoiceReady() {
  return !!window.VoiceAgent && window.VoiceAgent.supportsFastVoice() && networkOnline();
}

async function speakFast(text) {
  try {
    if (!voiceAgent) {
      voiceAgent = window.VoiceAgent.createAgent({
        onStart: () => setFormSpeaking(true),
        onEnd: () => finishSpeaking()
      });
    }
    // false means there is no installed system voice after all; the caller then lets
    // Kokoro answer instead of going silent.
    return await voiceAgent.speak(text);
  } catch (err) {
    return false;
  }
}

/**
 * Response finished: hide the bubble again so it only shows while responding.
 */
function finishSpeaking() {
  isBusy = false;
  currentAudio = null;
  setFormSpeaking(false);
  setMood('done');
  hideSpeech();
  setTimeout(() => {
    if (!isBusy) setMood(lastIdleMood);
  }, 1600);
}

// ─── Wiring ─────────────────────────────────────────────────────────────────

function handleOption(action) {
  switch (action) {
    case 'desktop':
      closePanels();
      bridge('desktopOpen');
      break;
    case 'chat':
      closePanels();
      bridge('petOpenMenu');
      break;
    case 'talk':
      closePanels();
      voiceChat();
      break;
    case 'settings':
      toggleSettings(true);
      break;
    // "Change avatar" and "Wander" ARE here again now that the menu is the user's to
    // choose: they only left because they duplicated the tray, and whether that is a
    // cost worth paying is now theirs to decide rather than ours. Right-clicking the
    // avatar still offers the full set.
    case 'wander':
      closePanels();
      bridge('floatAround', 3);
      break;
    case 'avatar':
      closePanels();
      bridge('settingsOpen', 'avatar');
      break;
    case 'hide':
      closePanels();
      bridge('petHide');
      break;
    case 'quit':
      closePanels();
      bridge('petQuit');
      break;
    default:
      break;
  }
}

function init() {
  setMood('happy');
  reportSize();
  window.addEventListener('resize', reportSize);
  markInteractiveTargets();
  loadPrefs();

  // Hover only reacts. It must never open a window.
  $bubble.addEventListener('mouseenter', () => {
    $bubble.classList.add('hovered');
    bridge('petHovered');
    if (!isBusy) {
      setMood('excited');
      setTimeout(() => {
        if (!isBusy) setMood(lastIdleMood);
      }, 1200);
    }
  });

  $bubble.addEventListener('mouseleave', () => {
    $bubble.classList.remove('hovered');
    LOOK_DIRECTIONS.forEach((c) => $eyes.classList.remove(c));
    if (!isBusy) setMood(lastIdleMood);
  });

  // Click reacts and offers options. It does not open anything by itself.
  $bubble.addEventListener('click', (event) => {
    event.stopPropagation();
    if (Date.now() < suppressClickUntil) return;   // that was the end of a drag
    if (isBusy) return;
    bridge('petClicked');
    playAnimation('bouncing', 600);
    setMood('excited');
    // Always show rather than toggle. A click event can be delivered twice
    // (for example when a synthetic event bubbles), and toggling would open the
    // menu and immediately close it again. Dismissing happens by clicking empty
    // space or by picking an option.
    toggleOptions(true);
    setTimeout(() => {
      if (!isBusy) setMood(lastIdleMood);
    }, 1400);
  });

  $bubble.addEventListener('dblclick', (event) => {
    event.stopPropagation();
    bridge('petDoubleClicked');
  });

  $bubble.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    bridge('petRightClicked');
  });

  // The mic lives inside .pet-stage, so stop its clicks reaching the avatar.
  $mic.addEventListener('click', (event) => {
    event.stopPropagation();
    voiceChat();
  });

  $options.addEventListener('click', (event) => {
    const button = event.target.closest('.pet-option');
    if (!button) return;
    event.stopPropagation();
    handleOption(button.dataset.action);
  });

  $settings.addEventListener('click', (event) => {
    event.stopPropagation();
    const id = event.target.id;
    if (id === 'setSpeak') prefs.speakReplies = event.target.checked;
    if (id === 'setWander') prefs.wanderIdle = event.target.checked;
    if (id === 'setMoodLabel') prefs.showMoodLabel = event.target.checked;
    applyPrefs();
    persistPrefs();
  });

  document.getElementById('setAll').addEventListener('click', (event) => {
    event.stopPropagation();
    toggleSettings(false);
    bridge('settingsOpen');
  });

  if (window.helix && typeof window.helix.onSettingsChanged === 'function') {
    window.helix.onSettingsChanged(applySettings);
  }

  document.getElementById('setClose').addEventListener('click', (event) => {
    event.stopPropagation();
    toggleSettings(false);
  });

  // Clicking empty space dismisses the panels.
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.pet-options, .pet-settings, .pet-stage')) closePanels();
  });

  // The main process can push mood changes (for example when a reminder fires).
  if (window.helix && typeof window.helix.onSetPetMood === 'function') {
    window.helix.onSetPetMood((mood) => {
      setMood(mood);
      playAnimation('bouncing', 600);
      setTimeout(() => setMood(lastIdleMood), 1800);
    });
  }

  // ...and it can point the eyes at something on the desktop.
  if (window.helix && typeof window.helix.onPetLook === 'function') {
    window.helix.onPetLook((payload) => look(payload));
  }

  // How much of the window the companion may use. Main resizes the window for the
  // taller body, so it also says where the body sits inside it.
  if (window.helix && typeof window.helix.onPetFormBox === 'function') {
    window.helix.onPetFormBox(applyFormBox);
  }

  // A gesture the model asks for, in the same turn, while it is talking to the user.
  // In the humanoid form the on-screen body plays it; the pet face has nothing to
  // gesture with, so there it stays a beat of expression instead.
  if (window.helix && typeof window.helix.onAgentProgress === 'function') {
    window.helix.onAgentProgress((progress) => {
      if (!progress || progress.type !== 'tool_start' || progress.name !== 'express_gesture') return;
      const gesture = String((progress.args && progress.args.gesture) || '');
      if (formMode === 'humanoid' && window.HelixForm) {
        window.HelixForm.gesture(gesture);
      } else {
        playAnimation('bouncing', 600);
      }
    });
  }

  startIdleLooking();
}

init();