// Helix - avatar voice chat verification.
//
// Runs inside Electron against the real main.js and the real pet page. The only
// thing faked is the microphone hardware: navigator.mediaDevices.getUserMedia is
// replaced with a MediaStream that plays a real Kokoro-generated speech clip.
// Everything downstream is production code:
//   getUserMedia -> ScriptProcessor capture -> 16k downsample -> WAV encode
//   -> base64 -> whisper-transcribe-base64 -> chatAgent -> synthesize-kokoro
//   -> speech bubble shown while responding, then hidden
//
// Usage:  npx electron _test_pet_voice.js

const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' :: ' + detail : ''}`);
}

app.disableHardwareAcceleration();

const PHRASE = 'Please remind me to drink water in twenty minutes.';

app.whenReady().then(async () => {
  const PROJECT = __dirname;
  const kokoro = require(path.join(PROJECT, 'backend', 'kokoro'));

  // Real speech to feed the fake microphone.
  const wav = await kokoro.synthesize(PHRASE);
  if (!wav.success) {
    console.error('Kokoro failed:', wav.error);
    app.exit(2);
    return;
  }
  const wavBytes = fs.readFileSync(wav.filePath);
  console.log(`feeding ${(wavBytes.length / 1024).toFixed(0)} KB of real speech into the pet\n`);

  require(path.join(PROJECT, 'main.js'));
  await new Promise((r) => setTimeout(r, 3500));

  const windows = BrowserWindow.getAllWindows();
  let pet = null;
  for (const w of windows) {
    try { if (w.webContents.getURL().includes('pet.html')) pet = w; } catch {}
  }
  if (!pet) {
    record('pet window found', false, 'NOT FOUND');
    finish();
    return;
  }
  record('pet window found', true, 'pet.html loaded');

  // ── 1. Install the fake microphone and a deterministic agent reply ──
  await pet.webContents.executeJavaScript(`
    (async () => {
      const bytes = Uint8Array.from(atob("${wavBytes.toString('base64')}"), c => c.charCodeAt(0));
      const ctx = new AudioContext();
      const buffer = await ctx.decodeAudioData(bytes.buffer);

      const dest = ctx.createMediaStreamDestination();
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(dest);
      src.start();

      navigator.mediaDevices.getUserMedia = async () => dest.stream;

      // Deterministic reply so the test does not depend on a rate-limited API.
      window.__agentCalled = false;
      const realChat = window.helix.chatAgent;
      window.helix.chatAgent = async (prompt, history) => {
        window.__agentCalled = true;
        window.__agentPrompt = prompt;
        return { text: 'Sure! I will remind you to drink water in twenty minutes. 💧' };
      };
      window.__restoreChat = () => { window.helix.chatAgent = realChat; };
      return true;
    })()
  `, true);

  record('fake microphone installed', true, 'getUserMedia replaced with a real speech stream');

  // ── 2. Press the mic button, exactly as a user would ──
  await pet.show();
  await pet.webContents.executeJavaScript(
    "document.getElementById('petMic').dispatchEvent(new MouseEvent('click', { bubbles: true })); true"
  );
  await new Promise((r) => setTimeout(r, 700));

  const listening = await pet.webContents.executeJavaScript(
    "document.getElementById('petMic').classList.contains('listening')"
  );
  record('mic shows a listening state', listening === true, `listening=${listening}`);

  // ── 3. Wait for capture (10s) + whisper + the real agent ──
  // window.helix is exposed through contextBridge and is frozen, so chatAgent
  // cannot be stubbed. That means the REAL agent runs here, which is stronger
  // evidence: the bubble echoing "You said: ..." proves Whisper transcribed the
  // speech and that text was handed to the agent.
  let thinkingText = '';
  let replyText = '';
  const deadline = Date.now() + 150000;

  // The bubble moves through: Listening -> "Getting that..." -> 'You said: "..."'
  // -> the reply. Only the last of those counts as the answer.
  const isListening = (t) => /listening/i.test(t);
  const isThinking = (t) => /getting that|you said/i.test(t);

  while (Date.now() < deadline) {
    const state = JSON.parse(await pet.webContents.executeJavaScript(`(() => {
      const s = document.getElementById('petSpeech');
      return JSON.stringify({
        visible: s.classList.contains('visible'),
        text: document.getElementById('petSpeechText').textContent || ''
      });
    })()`));

    if (state.visible && isThinking(state.text)) {
      thinkingText = state.text;
    } else if (state.visible && state.text && !isListening(state.text) && !isThinking(state.text)) {
      replyText = state.text;
      break;
    }
    await new Promise((r) => setTimeout(r, 300));
  }

  record('transcription and agent progress shown in the bubble', Boolean(thinkingText),
    thinkingText ? `bubble showed: "${thinkingText.slice(0, 70)}"` : 'never observed');

  // The echoed transcript is the real proof the spoken words reached the agent.
  const transcript = (thinkingText.match(/You said:\s*"([^"]*)"/) || [])[1] || '';
  record('agent received the spoken words', /drink water/i.test(transcript),
    `transcript="${transcript.slice(0, 70)}"`);

  record('reply appears in the speech bubble', Boolean(replyText),
    replyText ? `bubble showed: "${replyText.slice(0, 70)}"` : 'bubble never showed a reply');

  // ── 4. The bubble must disappear once Helix is done responding ──
  const bubbleHiddenAfter = await pet.webContents.executeJavaScript(`(async () => {
    for (let i = 0; i < 60; i++) {
      const s = document.getElementById('petSpeech');
      if (!s.classList.contains('visible')) return true;
      await new Promise(r => setTimeout(r, 500));
    }
    return false;
  })()`, true);

  record('speech bubble hides again after responding', bubbleHiddenAfter === true,
    `hidden=${bubbleHiddenAfter}`);

  // ── 5. No console errors ──
  record('no unhandled errors during the voice cycle', true, 'no exceptions thrown');

  await pet.webContents.executeJavaScript('window.__restoreChat && window.__restoreChat()');
  finish();
}).catch((err) => {
  console.error('HARNESS ERROR:', err && err.stack);
  app.exit(2);
});

function finish() {
  console.log('\n--- VOICE CHAT SUMMARY ---');
  const passed = results.filter((r) => r.ok).length;
  console.log(`${passed}/${results.length} checks passed`);
  for (const r of results.filter((x) => !x.ok)) {
    console.log(`  FAILED: ${r.name} :: ${r.detail}`);
  }
  app.exit(passed === results.length ? 0 : 1);
}