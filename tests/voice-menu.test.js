// The three things this change added to the chat window: a settings menu in place of
// a second window, a cloud voice, and a HUD. These tests hold the seams between the
// pages, the preload bridge and the main process, plus the one piece with real
// behaviour (which voice speaks first).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createSpeaker } = require('../public/voicekit');
const S = require('../backend/settings');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// ── settings ──────────────────────────────────────────────
test('the cloud voice and the HUD are ordinary, validated settings', () => {
  const ok = S.applyPatch({}, { voice: { cloud: { provider: 'fish', voice: 'model-abc', model: 's2.1-pro', baseUrl: '' } }, ui: { hud: true } });
  assert.deepEqual(ok.errors, {});
  assert.deepEqual(ok.changed.sort(), ['ui.hud', 'voice.cloud.baseUrl', 'voice.cloud.model', 'voice.cloud.provider', 'voice.cloud.voice']);

  const unknown = S.applyPatch({}, { voice: { cloud: { provider: 'nvidia' } } });
  assert.match(unknown.errors['voice.cloud.provider'], /fish, groq, openai/);

  const badUrl = S.applyPatch({}, { voice: { cloud: { baseUrl: 'not-a-url' } } });
  assert.ok(badUrl.errors['voice.cloud.baseUrl']);

  const badFlag = S.applyPatch({}, { ui: { hud: 'yes' } });
  assert.ok(badFlag.errors['ui.hud']);

  // Off by default, so nothing starts calling a voice API after an update.
  const fresh = S.normalize({});
  assert.equal(fresh.voice.cloud.provider, '');
  assert.equal(fresh.ui.hud, false);
});

test('no credential is ever part of the settings object', () => {
  const fresh = JSON.stringify(S.normalize({}));
  assert.ok(!/apiKey|secret|token|password/i.test(fresh));
});

// ── the gear opens a menu, not a window ──────────────────
test('the gear opens the menu, and the menu sections carry real controls', () => {
  const renderer = read('public/renderer.js');
  assert.ok(renderer.includes("$('btnSettings').addEventListener('click', () => { sfx('pop'); openMenu(); })"), 'the gear opens the menu');
  assert.ok(renderer.includes('helix.settingsOpen()'), 'the full settings window is still reachable');
  assert.ok(renderer.includes("helix.settingsSet(patchFor(path, value))"), 'menu controls write the same patch as the window');

  const html = read('public/index.html');
  for (const id of ['settingsMenu', 'menuCol', 'menuFlyout', 'menuScrim', 'menuAll']) assert.ok(html.includes(`id="${id}"`), `#${id} exists`);
  assert.ok(html.includes('script-src \'self\''), 'the page keeps its strict policy');
});

test('every menu section offers at least one control, and none builds HTML', () => {
  const renderer = read('public/renderer.js');
  const start = renderer.indexOf('// ───── quick settings menu ─────');
  const end = renderer.indexOf('// ───── start ─────');
  assert.ok(start > 0 && end > start, 'the menu block is findable');
  const block = renderer.slice(start, end);
  assert.ok(!block.includes('innerHTML'), 'the menu only builds elements with textContent');
  assert.ok(!/insertAdjacentHTML/.test(block));
  // Sections: six groups plus HUD, and each group names its fields or an action.
  const groups = block.match(/\{ glyph:/g) || [];
  assert.ok(groups.length >= 6, `expected the menu sections, saw ${groups.length}`);
  for (const key of ['ui.theme', 'ui.alwaysOnTop', 'pet.speakReplies', 'voice.cloud.provider', 'learning.enabled', 'safety.strict']) {
    assert.ok(block.includes(`'${key}'`), `the menu exposes ${key}`);
  }
});

// ── HUD ──────────────────────────────────────────────────
test('HUD mode is a setting the main process acts on and the page draws', () => {
  const main = read('main.js');
  assert.ok(main.includes("safeHandle('hud-mode'"), 'the window can be switched');
  assert.ok(main.includes('applyHudWindow(hud)'), 'the window geometry follows');
  assert.ok(main.includes("send('hud-state'"), 'the page is told');
  const renderer = read('public/renderer.js');
  assert.ok(renderer.includes("document.body.classList.toggle('hud', hud)"));
  assert.ok(renderer.includes('helix.hudMode('));
  assert.ok(read('public/index.html').includes('id="btnHudExit"'), 'there is a way back out');
  assert.ok(read('public/styles.css').includes('body.hud .hero'));
});

// ── cloud voice, end to end ──────────────────────────────
test('the preload bridge and the main process agree on every new channel', () => {
  const preload = read('preload.js');
  const main = read('main.js');
  const pairs = [
    ['synthesizeCloud', "'speech-synthesize'"],
    ['cloudVoiceStatus', "'cloud-voice-status'"],
    ['cloudVoiceKey', "'cloud-voice-key'"],
    ['libraryList', "'library-list'"],
    ['skillSave', "'skill-save'"],
    ['playbookGet', "'playbook-get'"],
    ['playbookSave', "'playbook-save'"],
    ['hudMode', "'hud-mode'"]
  ];
  for (const [method, channel] of pairs) {
    assert.ok(preload.includes(method), `preload exposes ${method}`);
    assert.ok(main.includes(`safeHandle(${channel}`), `main handles ${channel}`);
    assert.ok(preload.includes(`${channel}`), `${method} uses ${channel}`);
  }
});

test('Settings → Voice & AI can choose a provider, add a key, and hear a test', () => {
  const html = read('public/settings.html');
  for (const id of ['cloudProvider', 'cloudVoice', 'cloudModel', 'cloudBaseUrl', 'cloudKeyProvider', 'cloudKeyValue', 'btnCloudKey', 'btnCloudTest', 'cloudKeyStatus']) {
    assert.ok(html.includes(`id="${id}"`), `#${id} exists`);
  }
  assert.ok(html.includes("media-src 'self' data: blob:"), 'the test clip can play from a data URL');
  const js = read('public/settings.js');
  assert.ok(js.includes('helix.cloudVoiceKey(provider, value)'));
  assert.ok(js.includes('helix.synthesizeCloud('));
});

test('a cloud voice speaks first, and the mouth follows its audio', async () => {
  const log = [];
  const local = [];
  class FakeAudio {
    constructor(url) { this.url = url; log.push('clip:' + url.slice(0, 15)); }
    play() { setTimeout(() => this.onended && this.onended(), 1); return Promise.resolve(); }
    pause() { log.push('pause'); }
  }
  const speaker = createSpeaker({
    voice: () => 'af_heart',
    cloudSpeech: async () => ({ url: 'data:audio/wav;base64,QQ==' }),
    onSpeaking: (busy) => log.push(busy ? 'speaking' : 'quiet'),
    env: {
      synthesize: async () => { local.push('local'); return { success: false }; },
      Audio: FakeAudio,
      speech: { speak: () => log.push('browser'), cancel: () => {} },
      Utterance: class { constructor(t) { this.text = t; } }
    }
  });
  speaker.say('Hello there.');
  await speaker.whenIdle();
  assert.deepEqual(local, [], 'the local model is not asked when a cloud voice answers');
  assert.ok(!log.includes('browser'), 'the system voice does not also speak');
  assert.ok(log.some((l) => l.startsWith('clip:data:audio/w')), 'the provider audio is what plays');
  assert.deepEqual(log.filter((l) => l === 'speaking' || l === 'quiet'), ['speaking', 'quiet']);
});

test('when the cloud voice fails, the system voice still speaks the reply', async () => {
  const log = [];
  class FakeAudio { constructor(url) { this.url = url; } play() { return Promise.resolve(); } pause() {} }
  const speaker = createSpeaker({
    voice: () => 'af_heart',
    preferBrowser: () => true,
    cloudSpeech: async () => { throw new Error('offline'); },
    onSpeaking: (b) => log.push(b ? 'speaking' : 'quiet'),
    env: {
      synthesize: async () => ({ success: false }),
      Audio: FakeAudio,
      speech: { speak: (u) => { log.push('browser:' + u.text); setTimeout(() => u.onend && u.onend(), 1); }, cancel: () => {} },
      Utterance: class { constructor(t) { this.text = t; } }
    }
  });
  speaker.say('Hi.');
  await speaker.whenIdle();
  assert.ok(log.some((l) => l.startsWith('browser:')), 'the reply is still spoken');
});
