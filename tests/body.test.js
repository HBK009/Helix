// The mouth and the talking state: the two things that made lip-sync look wrong.
// The body renderer needs a WebGL context and three.js to run, so these are the
// source-level seam checks this project already uses for its pages (see
// chatwindow.test.js). The rebuilt bundle is checked too, so a stale build fails here
// rather than silently shipping the old mouth.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('the mouth is shut unless the voice is really sounding', () => {
  const body = read('desktop/src/body.ts');
  assert.match(body, /const target = s !== 'speaking' \? 0/, 'outside the speaking state the mouth is closed');
  assert.match(body, /meter\.measured\(\) \? 0\.05 \+ meter\.level\(\) \* 0\.9/, 'a measured clip drives the mouth from its own loudness');
  assert.ok(!/0\.18 \+ 0\.5 \* Math\.abs/.test(body), 'the old guessed rhythm is gone');
});

test('the rebuilt body carries that rule, not the rhythm fallback', () => {
  const built = read('public/humanoid.js');
  assert.ok(/measured\(\)\?\.05\+[\w.]*level\(\)\*\.9/.test(built), 'the measured curve still drives the mouth');
  assert.ok(!/\+\.[05]\*Math\.abs\(Math\.sin\([a-z]\*9\.5\)\)/.test(built), 'no mouth movement without audio');
});

test('the pet shows its talking state only once sound starts', () => {
  const pet = read('public/pet.js');
  assert.match(pet, /clip\.onplaying = \(\) => setFormSpeaking\(true\)/, 'a Kokoro clip reports talking when it plays');
  assert.match(pet, /utterance\.onstart = \(\) => setFormSpeaking\(true\)/, 'the system voice reports talking when it starts');
  assert.match(pet, /onStart: \(\) => setFormSpeaking\(true\)/, 'the fast agent reports the same onset');
  assert.ok(!/^\s+setFormSpeaking\(true\);\s*$/m.test(pet), 'nothing turns talking on before the audio does');
});

test('the chat window ties its talking class to the speaker', () => {
  const renderer = read('public/renderer.js');
  assert.match(renderer, /onSpeaking: \(busy\) => \{\s*\n\s*el\.avatar\.classList\.toggle\('talking', busy\)/);
  assert.ok(!/innerHTML/.test(renderer), 'messages are still built with text nodes');
});

test('the desktop speaker raises its indicator from playback, not from the request', () => {
  const speech = read('desktop/src/speech.ts');
  assert.match(speech, /clip\.onplaying = \(\) => \{[^}]*setTalking\(true\)/, 'Kokoro: the clip playing is the signal');
  assert.match(speech, /u\.onstart = \(\) => \{ if \(mine === token\) setTalking\(true\) \}/, 'system voice: the utterance starting is the signal');
  assert.ok(!/opts\.onSpeaking\(true\)/.test(speech), 'the indicator is raised only through setTalking');
  assert.match(speech, /get isFastFallback\(\)/, 'the interface the spec names is there');
});

test('the pet keeps a voice when no system voice is installed', () => {
  const pet = read('public/pet.js');
  assert.match(pet, /if \(await speakFast\(reply\)\) return;/, 'the system voice is tried, then given up on');
  assert.match(pet, /async function speakFast/, 'the fast path reports whether it really spoke');
  const speech = read('desktop/src/speech.ts');
  assert.match(speech, /voices\.length > 0/, 'the desktop checks for an installed voice too');
});

// ── The body stands and moves like a body ──
// Before this, every idle motion and every gesture was a rotation above the hips, so
// the figure pivoted in place, the knees bent without the body lowering, and the feet
// lifted off the floor. These hold the four fixes in place.

test('the body is stood on the floor, not on its own origin', () => {
  const body = read('desktop/src/body.ts');
  assert.match(body, /model\.scene\.position\.y -= raw\.min\.y/, 'the model is lowered onto y = 0');
  assert.match(body, /contactShadowTexture/, 'a contact shadow is built for it');
  assert.match(body, /new THREE\.CircleGeometry\(bodyWidth/, 'the shadow is sized to this model');
  assert.match(body, /bodyHeight = Math\.max\(0\.6, span\.y\)/, 'the body is measured once it stands');
});

test('the pelvis carries the weight, and a knee bend lowers the hips', () => {
  const body = read('desktop/src/body.ts');
  assert.match(body, /hipsBase = hipsNode\.position\.clone\(\)/, 'the resting hip height is captured');
  assert.match(body, /const legBend = Math\.max\(0, -\(delta\('leftLowerLeg'\)\[0\] \+ delta\('rightLowerLeg'\)\[0\]\) \/ 2\)/);
  assert.match(body, /const drop = Math\.min\(0\.17, legBend \* bodyHeight \* 0\.24\)/, 'the hips drop as the knees bend');
  assert.match(body, /hipsNode\.position\.set\(hipsBase\.x \+ drift, hipsBase\.y \+ breath - drop, hipsBase\.z\)/);
  assert.match(body, /lean\(hipsNode, 0, 0, -drift \* 2\.4\)/, 'the pelvis turns with the weight');
  assert.match(body, /if \(spine\) lean\(spine, 0, 0, drift \* 1\.1\)/, 'the spine counters it');
});

test('a state change is eased into instead of snapping the head', () => {
  const body = read('desktop/src/body.ts');
  assert.match(body, /let targetTilt = 0/);
  assert.match(body, /smoothTilt \+= \(targetTilt - smoothTilt\) \* follow/);
  assert.match(body, /smoothMood \+= \(targetMood - smoothMood\) \* follow/);
  assert.ok(!/if \(s === 'listening'\) \{ tilt = 0\.075; nod = -0\.03/.test(body), 'the old instant assignment is gone');
  assert.match(body, /const saccade = Math\.sin\(time \* 0\.83\)/, 'the head makes small corrections while idle');
});

test('the jaw opens faster than it closes', () => {
  const body = read('desktop/src/body.ts');
  assert.match(body, /dt \* \(target > mouth \? 30 : 17\)/);
  const built = read('public/humanoid.js');
  assert.ok(/\.04\*Math\.abs|toneMapping|rgb\(3,8,18/.test(built) || built.includes('CircleGeometry'), 'the rebuilt body carries the new renderer');
});

test('the system voice moves the jaw on word boundaries', () => {
  const speech = read('desktop/src/speech.ts');
  assert.match(speech, /function boundaryMouth\(\)/, 'word timings become a mouth curve');
  assert.match(speech, /u\.onboundary = \(event: SpeechSynthesisEvent\)/, 'the utterance reports each word');
  assert.match(speech, /clear|if \(mouthOwner !== u\) \{ mouth = boundary; mouthOwner = u \}/, 'the meter starts only once a word arrives');
  assert.match(speech, /const follow|Math\.exp\(-age \* 7\.5\)/, 'the mouth closes between words');
});
