const test = require('node:test');
const assert = require('node:assert/strict');
const verification = require('../backend/verification');

test('action requests need a successful non-read-only tool as completion evidence', () => {
  assert.equal(verification.summarize('Create a file', []).verified, false);
  assert.equal(verification.summarize('Create a file', [{ name: 'manage_file', args: { operation: 'write' }, result: { success: true } }]).verified, true);
  assert.equal(verification.summarize('Create a file', [{ name: 'web_search', result: { success: true } }]).verified, false);
});

test('plans and file reads are progress evidence, not completion evidence', () => {
  assert.equal(verification.summarize('Create a file', [{ name: 'update_plan', result: { success: true } }]).verified, false);
  assert.equal(verification.summarize('Create a file', [{ name: 'manage_file', args: { operation: 'read' }, result: { success: true } }]).verified, false);
  assert.equal(verification.summarize('Create a file', [{ name: 'manage_file', args: { operation: 'list_dir' }, result: { success: true } }]).verified, false);
});

test('information requests remain answerable without a tool call', () => {
  assert.equal(verification.summarize('Explain what a docker container is', []).verified, true);
});
