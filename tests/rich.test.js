// The shared reply parser both chat surfaces render through.
const test = require('node:test');
const assert = require('node:assert/strict');
const rich = require('../public/rich');

const first = (text) => rich.blocks(text)[0];
const flat = (spans) => rich.flat(spans);

test('a fenced block stays whole, keeps its language, and its asterisks are not italics', () => {
  const block = first('```powershell\nGet-ChildItem *.txt | Where-Object { $_.Length -gt 0 }\n```');
  assert.equal(block.type, 'code');
  assert.equal(block.lang, 'powershell');
  assert.match(block.text, /Where-Object/);
  assert.equal(rich.blocks('```js\nlet a = 1 * 2 * 3;\n```')[0].text, 'let a = 1 * 2 * 3;');
  assert.equal(rich.blocks('```\nplain\n```')[0].lang, '');
});

test('an unclosed fence still renders while the reply streams in', () => {
  const block = first('Here:\n\n```js\nconst x = 1');
  assert.deepEqual(rich.blocks('Here:\n\n```js\nconst x = 1').map((b) => b.type), ['p', 'code']);
  assert.equal(rich.blocks('Here:\n\n```js\nconst x = 1')[1].text, 'const x = 1');
  assert.equal(block.type, 'p');
});

test('lists keep their kind and their items', () => {
  const bullets = first('- one\n- two\n- three');
  assert.equal(bullets.type, 'list');
  assert.equal(bullets.ordered, false);
  assert.deepEqual(bullets.items.map(flat), ['one', 'two', 'three']);

  const numbers = first('1. first\n2. second');
  assert.equal(numbers.ordered, true);
  assert.deepEqual(numbers.items.map(flat), ['first', 'second']);

  const wrapped = first('- a long item\n  that continues here\n- next');
  assert.deepEqual(wrapped.items.map(flat), ['a long item that continues here', 'next']);
});

test('headings, quotes and rules are their own blocks', () => {
  const blocks = rich.blocks('## Plan\n\n> keep it short\n\n---\n');
  assert.deepEqual(blocks.map((b) => b.type), ['h', 'quote', 'rule']);
  assert.equal(blocks[0].level, 2);
  assert.equal(flat(blocks[1].spans), 'keep it short');
  assert.equal(first('####### seven').type, 'p', 'seven hashes is not a heading');
});

test('inline markup becomes spans, and nothing else is touched', () => {
  const spans = first('Try **bold** and `npm test` and [docs](https://example.com/a?b=1).').spans;
  assert.equal(spans.some((s) => s.t === 'strong' && flat(s.c) === 'bold'), true);
  assert.equal(spans.some((s) => s.t === 'code' && s.text === 'npm test'), true);
  const link = spans.find((s) => s.t === 'link');
  assert.equal(link.href, 'https://example.com/a?b=1');
  assert.equal(link.text, 'docs');

  const italics = first('a *soft* word').spans.find((s) => s.t === 'em');
  assert.equal(flat(italics.c), 'soft');
});

test('urls and Windows paths are recognised without swallowing the sentence', () => {
  const url = first('See https://example.com/x.').spans.find((s) => s.t === 'link');
  assert.equal(url.href, 'https://example.com/x');

  const path = first('Open C:\\Users\\admin\\Helix\\main.js, then stop.').spans.find((s) => s.t === 'path');
  assert.equal(path.text, 'C:\\Users\\admin\\Helix\\main.js');

  const unc = first('Read \\\\server\\share\\notes.txt').spans.find((s) => s.t === 'path');
  assert.ok(unc, 'a UNC path is a path');
});

test('a reply is never interpreted as HTML, and only http(s) becomes a link', () => {
  const raw = '<img src=x onerror=alert(1)> & <b>hi</b>';
  assert.equal(flat(first(raw).spans), raw);
  assert.equal(rich.blocks('javascript:alert(1)')[0].spans.some((s) => s.t === 'link'), false);
  assert.equal(rich.blocks('[x](javascript:alert(1))')[0].spans.some((s) => s.t === 'link'), false);
});

test('a table needs its separator row to be a table', () => {
  const table = first('| Tool | What |\n| --- | --- |\n| shell | runs |');
  assert.equal(table.type, 'table');
  assert.deepEqual(table.head.map(flat), ['Tool', 'What']);
  assert.deepEqual(table.rows.map((r) => r.map(flat)), [['shell', 'runs']]);
  assert.equal(first('a | b').type, 'p', 'pipes alone are just text');
});

test('plain() is the same reply for speech and copying', () => {
  const text = rich.plain('# Done\n\n- wrote `a.txt`\n- ran **tests**\n\n```\nnpm test\n```');
  assert.match(text, /Done/);
  assert.match(text, /- wrote a\.txt/);
  assert.match(text, /- ran tests/);
  assert.match(text, /npm test/);
  assert.equal(rich.plain(''), '');
});

test('odd input never throws', () => {
  for (const value of [undefined, null, '', '   ', '**unclosed', '`', '|', '>', '```js', '1.']) {
    assert.doesNotThrow(() => rich.blocks(value));
    assert.doesNotThrow(() => rich.plain(value));
  }
});
