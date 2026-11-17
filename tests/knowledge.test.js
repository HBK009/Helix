const test = require('node:test');
const assert = require('node:assert/strict');
const knowledge = require('../backend/knowledge');

test('knowledge: research is reserved for public information questions', () => {
  assert.equal(knowledge.needsResearch('What is the latest stable Node.js release?'), true);
  assert.equal(knowledge.needsResearch('How do I configure the CrewAI API?'), true);
  assert.equal(knowledge.needsResearch('Open Notepad'), false);
  assert.equal(knowledge.needsResearch('What are your current settings?'), false);
  assert.equal(knowledge.needsResearch('How much disk space is on my computer?'), false);
});

test('knowledge: a brief keeps source URLs and limits untrusted text', () => {
  const text = knowledge.compact({
    answer: 'A concise overview.', source: 'Example',
    results: [{ title: 'Official documentation', url: 'https://example.test/docs', snippet: 'Reference material.' }]
  });
  assert.match(text, /https:\/\/example\.test\/docs/);
  assert.match(text, /Official documentation/);
  assert.ok(text.length < 4000);
});
