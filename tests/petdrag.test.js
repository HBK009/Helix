const test = require('node:test');
const assert = require('node:assert/strict');
const { avatarRect, windowPosForAvatar, grabOffset, clampToArea, nextPosition, isVisible } = require('../backend/petdrag');

const area = { x: 0, y: 0, width: 1920, height: 1040 };
const size = { width: 340, height: 360 };

// The avatar sits 204px from the window's left and 224px from its top.
const AVATAR_LEFT = 204;
const AVATAR_TOP = 224;

test('the avatar stays under the cursor: the grab offset is kept for the whole drag', () => {
  const off = grabOffset({ x: 500, y: 600 }, { x: 400, y: 450 });
  assert.deepEqual(off, { dx: 100, dy: 150 });
  assert.deepEqual(nextPosition({ x: 800, y: 700 }, off, size, area), { x: 700, y: 550 });
});

test('moving the window never changes where the screen cursor is (no feedback jitter)', () => {
  // The position computed from screen coordinates depends only on the cursor, so
  // repeating a sample gives the same answer no matter where the window currently is.
  const off = { dx: 120, dy: 140 };
  const path = [{ x: 600, y: 500 }, { x: 650, y: 520 }, { x: 650, y: 520 }, { x: 700, y: 540 }];
  const out = path.map((c) => nextPosition(c, off, size, area));
  assert.deepEqual(out[1], out[2]);
  assert.deepEqual(out.map((p) => p.x), [480, 530, 530, 580]);
});

test('the avatar can be dragged flush against every screen edge', () => {
  // Regression: clamping the WINDOW with a symmetric margin stopped the avatar
  // ~110px short of the left/top while letting it hang off the right/bottom. The
  // avatar rect, not the window rect, is what must land on screen.
  const topLeft = clampToArea({ x: -5000, y: -5000 }, size, area);
  assert.deepEqual(topLeft, { x: area.x - AVATAR_LEFT, y: area.y - AVATAR_TOP });
  assert.deepEqual(avatarRect(topLeft, size), { x: 0, y: 0, width: 130, height: 130 });

  const bottomRight = clampToArea({ x: 5000, y: 5000 }, size, area);
  const br = avatarRect(bottomRight, size);
  assert.equal(br.x + br.width, area.width, 'flush against the right edge');
  assert.equal(br.y + br.height, area.height, 'flush against the bottom edge');
});

test('the window padding is allowed to overhang, so the avatar may go flush', () => {
  const topLeft = clampToArea({ x: -5000, y: -5000 }, size, area);
  assert.ok(topLeft.x < 0 && topLeft.y < 0, 'the transparent padding leaves the screen');
});

test('an interior position is left untouched', () => {
  assert.deepEqual(clampToArea({ x: 300, y: 200 }, size, area), { x: 300, y: 200 });
});

test('offset work areas (taskbar on the left, second monitor) are respected', () => {
  const second = { x: 1920, y: 0, width: 1280, height: 1024 };
  assert.deepEqual(clampToArea({ x: 1000, y: 10 }, size, second), { x: 1920 - AVATAR_LEFT, y: 10 });
  const tiny = { x: 0, y: 0, width: 100, height: 100 };
  const p = clampToArea({ x: 999, y: 999 }, size, tiny);
  assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), 'a work area smaller than the avatar still gives a position');
});

test('placing the avatar and reading it back agree, and the drag clamp leaves it alone', () => {
  // One conversion owns avatar <-> window. A spot resolved for the avatar has to
  // survive the trip and then need no clamping, or placing it would drift.
  for (const spot of [{ x: 0, y: 0 }, { x: area.width - 130, y: area.height - 130 }, { x: 700, y: 300 }]) {
    const windowPos = windowPosForAvatar(spot, size);
    assert.deepEqual(avatarRect(windowPos, size), { ...spot, width: 130, height: 130 });
    assert.deepEqual(clampToArea(windowPos, size, area), windowPos,
      `a legal avatar spot at ${JSON.stringify(spot)} needed clamping`);
  }
});

test('the avatar keeps room for its own speech bubble, and pet.css still agrees', () => {
  // These are derived from where .pet-speech sits in pet.css. If either file moves
  // without the other, a "top" place starts clipping the avatar's own reply.
  const { AVATAR_ROOM } = require('../backend/petdrag');
  const css = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'pet.css'), 'utf8');
  assert.match(css, /\.pet-speech\s*\{[^}]*right:\s*10px/, 'the bubble anchoring moved');
  assert.match(css, /\.pet-speech\s*\{[^}]*bottom:\s*150px/, 'the bubble anchoring moved');
  assert.match(css, /\.pet-speech-text\s*\{[^}]*max-height:\s*84px/, 'the bubble height cap moved');

  // 118 = the 14px gap above the avatar plus a 104px bubble; 110 = how far the 236px
  // bubble reaches past the avatar's left edge.
  assert.deepEqual(AVATAR_ROOM, { above: 118, left: 110 });
});

test('a saved position is only reused when the avatar is still visible', () => {
  const rect = (x, y) => ({ x, y, width: 130, height: 130 });
  assert.equal(isVisible(rect(100, 100), [area]), true);
  assert.equal(isVisible(rect(5000, 100), [area]), false, 'that monitor was unplugged');
  assert.equal(isVisible(rect(1880, 100), [area]), false, 'only 40px would show');
  assert.equal(isVisible(rect(1880, 100), [area, { x: 1920, y: 0, width: 1280, height: 1024 }]), true);
  assert.equal(isVisible(null, [area]), false);
  assert.equal(isVisible({ x: NaN, y: 1, width: 1, height: 1 }, [area]), false);
});

// ── The humanoid form ──
// The companion can wear Helix's body instead of the pet face. It is a different
// shape, so the window it lives in has to be big enough for the body, its speech
// bubble above and its options menu beside, and the drag maths has to understand a
// body that is not square.
const { FORMS, dims } = require('../backend/petdrag');

test('the humanoid form has room for the whole figure, its bubble and its menu', () => {
  const pet = FORMS.pet;
  const human = FORMS.humanoid;
  assert.deepEqual(dims(human.avatar), { width: 260, height: 400 }, 'a figure, not a face');
  assert.deepEqual(dims(pet.avatar), { width: 130, height: 130 }, 'the pet face is still one square number');
  assert.ok(human.box.width > pet.box.width && human.box.height > pet.box.height);

  // The body sits inside its own window, with the bubble's room above it and the menu
  // beside it: a window smaller than this would clip the body or its own reply.
  assert.ok(human.inset.right + human.avatar.width + 12 + 178 <= human.box.width);
  assert.ok(human.inset.bottom + human.avatar.height + human.room.above <= human.box.height);
  assert.equal(human.room.above, 12 + 104, 'the gap above the figure plus the tallest bubble');
});

test('a saved drag position round-trips for the humanoid body too', () => {
  const form = FORMS.humanoid;
  const pos = { x: 300, y: 200 };
  const rect = avatarRect(pos, form.box, form.avatar, form.inset);
  assert.deepEqual(rect, {
    x: 300 + form.box.width - form.inset.right - form.avatar.width,
    y: 200 + form.box.height - form.inset.bottom - form.avatar.height,
    width: 260,
    height: 400
  });
  assert.deepEqual(windowPosForAvatar(rect, form.box, form.avatar, form.inset), pos);

  // Dragged far off the top-left, the whole body still lands on screen.
  const far = clampToArea({ x: -9999, y: -9999 }, form.box, area, form.avatar, form.inset);
  const visible = avatarRect(far, form.box, form.avatar, form.inset);
  assert.equal(visible.x, 0);
  assert.equal(visible.y, 0);
});
