const test = require('node:test');
const assert = require('node:assert/strict');
const { smoothMove, cancel, hold, release, isHeld, place } = require('../backend/movement');

function fakeWindow(x = 0, y = 0, width = 340, height = 360) {
  return {
    x, y, width, height,
    destroyed: false,
    getPosition() { return [this.x, this.y]; },
    setPosition(x, y) { this.x = x; this.y = y; },
    getBounds() { return { x: this.x, y: this.y, width: this.width, height: this.height }; },
    setBounds(b) { this.x = b.x; this.y = b.y; this.width = b.width; this.height = b.height; },
    isDestroyed() { return this.destroyed; }
  };
}

test('moving a window holds its size, because a bare move inflates it on Windows', { timeout: 2000 }, async () => {
  // A transparent frameless window on Windows grows a pixel or two every time it is
  // moved with a bare setPosition, and a glide is hundreds of steps, so the window
  // balloons and the avatar (pinned to its corner) drifts off its place. Model that
  // growth and prove every move in this module re-states the size instead.
  const win = fakeWindow(0, 0, 340, 360);
  win.setPosition = () => { throw new Error('a bare setPosition inflates the window'); };

  await smoothMove(win, 150, 150, 60);
  assert.deepEqual([win.x, win.y], [150, 150]);
  assert.equal(win.width, 340, 'the glide inflated the window');
  assert.equal(win.height, 360);

  // The size is captured once and pinned, not re-read from an already-grown window.
  for (let i = 0; i < 50; i++) place(win, 100 + (i % 10), 100 + (i % 7));
  assert.equal(win.width, 340);
  assert.equal(win.height, 360);
});

test('a glide reaches its target and then resolves', async () => {
  const win = fakeWindow(0, 0);
  await smoothMove(win, 120, 240, 60);
  assert.deepEqual([win.x, win.y], [120, 240]);
});

test('a glide to a destroyed window resolves immediately', async () => {
  const win = fakeWindow();
  win.destroyed = true;
  await smoothMove(win, 10, 10, 5000); // would hang for 5s if it started a timer
});

test('cancelling a glide resolves it instead of leaving it pending', { timeout: 2000 }, async () => {
  // This is the drag path: grabbing the avatar calls cancel(). If the promise
  // stayed pending, every `await` above it - including floatAround's loop - would
  // hang forever.
  const win = fakeWindow();
  const pending = smoothMove(win, 900, 900, 30000);
  cancel();
  await pending;
});

test('a newer glide resolves the one it supersedes', { timeout: 2000 }, async () => {
  const win = fakeWindow();
  const superseded = smoothMove(win, 900, 900, 30000);
  const latest = smoothMove(win, 30, 40, 40);
  await superseded;
  await latest;
  assert.deepEqual([win.x, win.y], [30, 40], 'the newest glide owns the window');
});

test('cancelling before a glide starts still lets the next one run', { timeout: 2000 }, async () => {
  const win = fakeWindow();
  cancel();
  await smoothMove(win, 50, 60, 40);
  assert.deepEqual([win.x, win.y], [50, 60]);
});

test('while the user holds the avatar nothing else may move it', { timeout: 2000 }, async () => {
  // The drag outranks the agent: hold() is what pet-drag-start calls.
  const win = fakeWindow(500, 500);
  try {
    hold();
    assert.equal(isHeld(), true);
    await smoothMove(win, 10, 20, 40);
    assert.deepEqual([win.x, win.y], [500, 500], 'a held avatar did not stay put');
  } finally {
    release();
  }
  assert.equal(isHeld(), false);
  await smoothMove(win, 10, 20, 40);
  assert.deepEqual([win.x, win.y], [10, 20], 'released the avatar should move again');
});
