const test = require('node:test');
const assert = require('node:assert/strict');
const { createSpeaker, downsampleTo16k } = require('../public/voicekit');

function rig(options = {}) {
  const log = [];
  const played = [];
  class FakeAudio {
    constructor(url) { this.url = url; played.push(url); log.push('audio:' + url); }
    play() { setTimeout(() => this.onended && this.onended(), options.clipMs ?? 5); return Promise.resolve(); }
    pause() { log.push('pause:' + this.url); }
  }
  const spoken = [];
  const speaker = createSpeaker({
    voice: () => 'af_heart',
    onSpeaking: (b) => log.push(b ? 'speaking' : 'quiet'),
    env: {
      synthesize: async (text, voice) => { spoken.push([text, voice]); return options.fail ? { success: false } : { success: true, filePath: `C:\\tmp\\${spoken.length}.wav` }; },
      Audio: FakeAudio,
      speech: options.noBrowser ? null : { speak: (u) => { log.push('browser:' + u.text); setTimeout(() => u.onend && u.onend(), 2); }, cancel: () => log.push('cancel') },
      Utterance: class { constructor(t) { this.text = t; } }
    }
  });
  return { speaker, log, played, spoken };
}

test('sentences play in the order they arrive, using the chosen voice', async () => {
  const { speaker, played, spoken } = rig();
  speaker.say('First.'); speaker.say('Second.'); speaker.say('Third.');
  await speaker.whenIdle();
  assert.deepEqual(spoken.map((s) => s[0]), ['First.', 'Second.', 'Third.']);
  assert.ok(spoken.every((s) => s[1] === 'af_heart'));
  assert.deepEqual(played.map((u) => u.slice(-5)), ['1.wav', '2.wav', '3.wav']);
  assert.equal(played[0].startsWith('file:///C:/tmp/'), true, 'windows paths become file URLs');
});

test('stop cuts the current clip and drops everything queued behind it', async () => {
  const { speaker, log, spoken } = rig({ clipMs: 40 });
  speaker.say('One.'); speaker.say('Two.'); speaker.say('Three.');
  await new Promise((r) => setTimeout(r, 15));
  speaker.stop();
  await speaker.whenIdle();
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(log.some((l) => l.startsWith('pause:')), 'the playing clip is paused');
  assert.ok(spoken.length <= 1, 'queued sentences never get synthesised');
  assert.equal(speaker.busy, false);
  speaker.say('Fresh start.');
  await speaker.whenIdle();
  assert.equal(spoken[spoken.length - 1][0], 'Fresh start.', 'the speaker works again after a stop');
});

test('the speaking indicator goes on once and off once per burst', async () => {
  const { speaker, log } = rig();
  speaker.say('A.'); speaker.say('B.');
  await speaker.whenIdle();
  assert.deepEqual(log.filter((l) => l === 'speaking' || l === 'quiet'), ['speaking', 'quiet']);
});

test('no local voice: the browser voice takes over, and silence is handled', async () => {
  const a = rig({ fail: true });
  a.speaker.say('Hello.');
  await a.speaker.whenIdle();
  assert.ok(a.log.includes('browser:Hello.'));
  const b = rig({ fail: true, noBrowser: true });
  b.speaker.say('Nobody hears this.');
  await b.speaker.whenIdle();
  assert.equal(b.speaker.busy, false);
  a.speaker.say('   ');
  assert.equal(a.speaker.busy, false, 'blank text is ignored');
});

test('whenIdle resolves immediately when nothing is playing', async () => {
  const { speaker } = rig();
  await speaker.whenIdle();
  assert.equal(speaker.busy, false);
});

test('downsampling gives 16 kHz audio of the right length', () => {
  const input = new Float32Array(48000).map((_, i) => Math.sin(i / 10));
  const out = downsampleTo16k(input, 48000);
  assert.equal(out.length, 16000);
  assert.equal(downsampleTo16k(input, 16000), input);
  assert.ok(out.every(Number.isFinite));
});
