// Speech chunking: what gets said out loud, and when a streamed reply is ready
// to be spoken. This is what makes voice mode start talking before the model has
// finished writing.
const test = require('node:test');
const assert = require('node:assert/strict');
const { speakable, splitSentences, SentenceStream } = require('../backend/speech');

test('speakable strips the things nobody wants read aloud', () => {
  assert.equal(speakable('**bold** and `code`'), 'bold and code');
  assert.equal(speakable('See [the docs](https://example.com/x) for more.'), 'See the docs for more.');
  assert.equal(speakable('# Heading\n\nBody text'), 'Heading. Body text', 'a paragraph break is a pause when spoken');
  assert.ok(!speakable('run this:\n```python\nprint(1)\n```\ndone').includes('print(1)'));
  assert.equal(speakable(''), '');
  assert.equal(speakable(null), '');
});

test('splitSentences breaks complete text on sentence ends only', () => {
  assert.deepEqual(splitSentences('The disk is nearly full. You should clear some space!'), ['The disk is nearly full.', 'You should clear some space!']);
  assert.deepEqual(splitSentences('It costs 3.14 dollars, not 2.0'), ['It costs 3.14 dollars, not 2.0'], 'a decimal point is not a sentence end');
  assert.deepEqual(splitSentences('A short one. A much longer second sentence arrives here.'), ['A short one. A much longer second sentence arrives here.'], 'a very short opening sentence rides along with the next one');
  assert.deepEqual(splitSentences(''), []);
});

test('a streamed reply is spoken as it arrives, not at the end', () => {
  const spoken = [];
  const stream = new SentenceStream({ onSentence: (s) => spoken.push(s) });
  assert.deepEqual(stream.push('Let me check'), [], 'a fragment with no end is held');
  assert.deepEqual(stream.push(' your disk. It looks'), ['Let me check your disk.']);
  assert.deepEqual(spoken, ['Let me check your disk.']);
  assert.deepEqual(stream.push(' fine to me.'), []);
  assert.equal(stream.flush(), 'It looks fine to me.');
  assert.deepEqual(spoken, ['Let me check your disk.', 'It looks fine to me.']);
});

test('a short fragment waits for its neighbour instead of becoming its own clip', () => {
  const stream = new SentenceStream({ onSentence: () => {} });
  assert.deepEqual(stream.push('Done. '), [], 'three words are not worth a synthesis call on their own');
  assert.deepEqual(stream.push('The file is now in your documents folder'), [], 'an unfinished sentence is never cut in half');
  assert.deepEqual(stream.push(' for you. '), ['Done. The file is now in your documents folder for you.']);
});

test('one burst never floods the speech queue', () => {
  const stream = new SentenceStream({ onSentence: () => {} });
  const many = 'First sentence here is long enough. Second sentence here is long enough. Third sentence here is long enough. Fourth sentence here is long enough. ';
  assert.equal(stream.push(many).length, 3, 'at most three clips per fragment');
  assert.equal(stream.push('').length, 1, 'the rest follows immediately after');
});

test('flushing an empty buffer says nothing', () => {
  const stream = new SentenceStream({ onSentence: () => {} });
  assert.equal(stream.flush(), '');
  assert.equal(stream.push('').length, 0);
});
