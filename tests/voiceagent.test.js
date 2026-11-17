// The fast online voice (public/voiceagent.js) and the page-side network monitor
// (public/network.js). These two are what decide how quickly a reply is heard, and
// when the avatar is allowed to look like it is talking.
const test = require('node:test');
const assert = require('node:assert/strict');
const { supportsFastVoice, splitSentences, createAgent, MAX_PIECE } = require('../public/voiceagent');
const network = require('../public/network');

function rig(behaviour) {
  const log = [];
  const said = [];
  const agent = createAgent({
    onStart: () => log.push('start'),
    onEnd: () => log.push('end'),
    env: {
      Utterance: class { constructor(t) { this.text = t } },
      speech: {
        speak(u) {
          said.push(u.text);
          behaviour(u);
        },
        cancel() { log.push('cancel') }
      }
    }
  });
  return { agent, log, said };
}

test('a reply is cut into sentences so the first one is spoken without waiting', () => {
  assert.deepEqual(splitSentences('One thing. Another thing! A third?'), ['One thing.', 'Another thing!', 'A third?']);
  assert.deepEqual(splitSentences(''), []);
  assert.deepEqual(splitSentences(null), []);
  const long = 'word '.repeat(120).trim();
  const pieces = splitSentences(long);
  assert.ok(pieces.length > 1, 'a very long sentence is cut instead of held back');
  assert.ok(pieces.every((p) => p.length <= MAX_PIECE), 'no piece exceeds one utterance');
  assert.equal(pieces.join(' '), long, 'nothing is lost when a sentence is cut');
});

test('a machine without a system voice says so instead of pretending', async () => {
  assert.equal(supportsFastVoice(), false, 'node has no speechSynthesis');
  const agent = createAgent({ env: { speech: null, Utterance: null } });
  assert.equal(await agent.speak('Nobody hears this.'), false);
  assert.equal(agent.busy, false);
  assert.equal(agent.talking, false);
});

test('the voice reports talking for the whole reply, not once per sentence', async () => {
  const { agent, log, said } = rig((u) => {
    setTimeout(() => { if (u.onstart) u.onstart(); setTimeout(() => { if (u.onend) u.onend(); }, 2); }, 1);
  });
  assert.equal(agent.talking, false, 'silent before anything is asked for');
  await agent.speak('First one. Second one.');
  assert.deepEqual(said, ['First one.', 'Second one.']);
  assert.deepEqual(log.filter((l) => l === 'start' || l === 'end'), ['start', 'end'], 'one start and one end');
  assert.equal(agent.talking, false);
  assert.equal(agent.busy, false);
});

test('the mouth only opens when the sound does, never while waiting for it', async () => {
  const { agent, log } = rig((u) => { setTimeout(() => { if (u.onend) u.onend(); }, 5); });
  const running = agent.speak('A sentence that starts late.');
  await new Promise((r) => setTimeout(r, 1));
  assert.equal(agent.talking, false, 'nothing sounding yet: the avatar must stay still');
  await running;
  assert.deepEqual(log.filter((l) => l !== 'cancel'), [], 'no start and no end: nothing ever sounded, so nothing is shown');
});

test('stop cuts the voice off and says so', async () => {
  const { agent, log } = rig((u) => { setTimeout(() => { if (u.onstart) u.onstart(); }, 1); });
  const running = agent.speak('One long sentence that never ends.');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(agent.talking, true);
  agent.stop();
  assert.deepEqual(log.filter((l) => l !== 'cancel'), ['start', 'end']);
  assert.equal(log.filter((l) => l === 'cancel').length, 2, 'the queue is cleared before speaking and again on stop');
  assert.equal(agent.talking, false);
  assert.equal(agent.busy, false);
  void running;   // the utterance never ends, which is the point of stopping
});

test('the page monitor has a state, a debounce and subscribable listeners', () => {
  assert.equal(typeof network.isOnline(), 'boolean');
  assert.equal(network.NET_DEBOUNCE_MS, 3000, 'a flapping network is not believed at once');
  assert.equal(network.NET_POLL_MS, 1000);
  const seen = [];
  const off = network.onStatus((v) => seen.push(v));
  network.sample();
  off();
  assert.deepEqual(seen, [], 'a steady network is not a change');
});

test('a page with a system voice reports that it can speak fast', () => {
  globalThis.speechSynthesis = { speak() {}, cancel() {}, getVoices: () => [{ name: 'Microsoft Aria', lang: 'en-US', localService: true }] };
  globalThis.SpeechSynthesisUtterance = class { constructor(t) { this.text = t } };
  try {
    assert.equal(supportsFastVoice(), true);
  } finally {
    delete globalThis.speechSynthesis;
    delete globalThis.SpeechSynthesisUtterance;
  }
  assert.equal(supportsFastVoice(), false, 'and honest again when the voice is gone');
});

test('a machine with no installed voice stands the fast path down', async () => {
  const agent = createAgent({
    env: {
      Utterance: class { constructor(t) { this.text = t } },
      speech: { speak() { throw new Error('must not try to speak with no voice'); }, cancel() {}, getVoices: () => [] }
    }
  });
  assert.equal(await agent.speak('Nobody would hear this.'), false, 'false lets Kokoro answer instead');
  assert.equal(agent.talking, false);
});
